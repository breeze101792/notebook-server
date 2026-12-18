# Boot pipeline — auth gate, parallel fetch, one paint

Status: Shipped — implemented in `app.py`, `templates/index.html`, `static/js/{auth,app,viewer,sidebar,watcher,mobile}.js`. AC1–AC16 verified as noted in §11.

**Normative source.** This document owns: the order of the client's boot requests, the first-byte
auth hint, the note prefetch, and the rules that keep notebook data off the wire until the session is
known. It reads [`frontend.md`](frontend.md) §2 for the shell and script order and
[`sessions.md`](sessions.md) for the session model it must not change. The phone's waiting card is
[`../ui/mobile-boot-paint.md`](../ui/mobile-boot-paint.md) — this document shortens the wait it covers.

**Prerequisite.** None. No new endpoint and no wire format change: one attribute on the HTML shell, one
field in the boot payload.

---

## 1. The problem

The boot is a serial chain. Every step awaits the one before it, on both shells:

| # | Request | Line | Blocks |
|---|---|---|---|
| 1 | `GET /api/auth` (auth.js, at parse time) | `auth.js:192` | nothing today — it runs in parallel with script load |
| 2 | `GET /api/config` | `app.js:1908` | everything |
| 3 | `GET /api/tree` (`sidebar.refresh`) | `app.js:1989` | the note |
| 4 | `GET /api/file/<note>` (`tabs.restore` → `viewer.activate`) | `app.js:2036`, `viewer.js:871` | the paint |
| 5 | `GET /api/tree` (watcher poller, 5 s) | `watcher.js:239` | nothing — it auto-starts at module load |

Requests 2, 3 and 4 are the wait: three round trips where two would do. Request 5 fires **before** the
client knows whether it is signed in, and every unauthenticated boot pays for 2–5 as 401s.

The note path is already known before request 2 leaves on a repeat visit: the deep link, or
`localActiveFile()` (`app.js:1369-1378` — `nb:activeFile` on both shells, with the phone's
`nb:mobileResume` as its fallback). Request 4 therefore does not need request 3; the tree is only the
"does this file still exist" predicate.

On a LAN each round trip is ~1 ms and none of this shows. On mobile data it is 50–150 ms per hop:
~300 ms of idle before the note starts loading, which is the `Loading…` the phone shows.

---

## 2. The target

Three stages. One code path for both shells; the only shell-aware input is `localActiveFile()`, which
already exists.

| Stage | What runs | Waits for |
|---|---|---|
| **1. Gate** | the first-byte auth hint; `NB.auth.ready()` only when the hint is silent | the auth answer |
| **2a. Fetch** | `GET /api/config` ∥ `GET /api/tree` ∥ prefetch of the candidate known at first byte | nothing |
| **2b. Fetch** | prefetch of the candidate only config can name (see §4), if 2a had none | config |
| **3. Settle** | apply config → install sessions → `restore()` → activate the note from the warm cache → deep link → `endBoot()` → arm the watcher → `sync.start()` | config, tree, prefetch |

**What the paint actually waits for** — two cases, not one:

| First byte knows the note | Wait |
|---|---|
| yes (deep link, or `nb:activeFile`) | `max(config, tree, note)` — one hop |
| no (first visit, migration, or a config-only session) | `config + max(tree, note)` — two hops |

Today is `config + tree + note` — three hops — in both cases. The design never makes it worse, and the
common repeat visit drops to one hop.

```
today   |-- auth/scripts --|-- config --|-- tree --|-- note --| paint
target  |-- auth/scripts --|-- config ------------|          (path known: tree ∥ note)
                          |-- tree   ------------|
                          |-- note   ------------| paint
```

The phone's waiting card is still required — there is always latency — but it now covers one hop
instead of three.

---

## 3. The auth gate

**Rule: no gated read leaves the client before the auth answer is known.** The HTML shell itself is
still served before auth (`app.py:1753-1772`); that is what lets the sign-in screen render, and it
carries chrome defaults only.

### 3.1 First-byte hint

`boot_state()` (`app.py:1578`) already emits `role`. Add `auth_enabled` to the payload and render both
as attributes on `<html>` (`index.html:2`), beside the existing `data-role`:

| Attribute | Value | Meaning |
|---|---|---|
| `data-auth` | `on` / `off` | `auth_enabled()` from the server |
| `data-role` | `admin` / `viewer` / `""` | the session role, as today |

Why the server: the answer is already known at render time, and asking again costs a round trip before
the boot can start. `/api/auth` stays authoritative — a 401 still locks the shell through `api.js` →
`auth:required` → `auth.js:167-182`, and the attribute is only a hint, never the enforcement: every
gated read is refused server-side without a role.

One caveat: `no-store` (`app.py:258-266`) does not stop the service worker, which mirrors `/` at
install and replays it on an offline navigation (`sw.js:100-101`, `:208-224`). An offline phone can
therefore hold a stale `data-role`, and the hint will say "signed in" while the server is unreachable —
no data follows, because every gated read is answered by the worker with a 503 while offline
(`sw.js:194-203`). Stale hint, no leak; the server still decides.

### 3.2 Decision table

| Hint | `ready()` result | Action |
|---|---|---|
| `data-auth="off"` | — | start stage 2 |
| `data-auth="on"`, `data-role` non-empty | — | start stage 2 |
| `data-auth="on"`, `data-role` empty | `{enabled:true, role:null}` | **stop**: sign-in only |
| `data-auth="on"`, `data-role` empty | `{enabled:false}` (auth was turned off after the render) | start stage 2 |
| absent (an older shell, or a harness document) | `{enabled:false}` or a role | start stage 2 |
| absent | `{enabled:true, role:null}` | stop |
| any | `null` (the server is unreachable) | start stage 2 — fail open. The server enforces auth anyway, and a fail-closed boot would replace the real network error with a blank screen |

A stopped boot issues nothing, starts no watcher, and still calls `endBoot()` so the phone hold cannot
outlive it. The sign-in modal is `auth.js`'s; a successful login reloads the page (`auth.js:132`), so
the boot runs again with a role.

The gate must resolve in the DOM harness, whose document has no `data-*` attributes and whose fake
`/api/auth` reports `enabled:false` (`tests/dom/test_dom.js:272`, `:2822-2830`). That is the
"absent hint, auth off" row: start. Without it the largest suite deadlocks.

### 3.3 `NB.auth.ready()`

| Field | Content |
|---|---|
| Signature | `NB.auth.ready(): Promise<Status \| null>` |
| Resolves | after the first `GET /api/auth` settles — the object `NB.auth.status()` returns, or `null` if the request failed. Resolved in a `finally`, so a thrown parse cannot leave it pending |
| Rejects | never |
| Idempotent | yes; one promise for the life of the page |

`mobile.js`'s `checkServer()` (`:1556-1561`, called at `:2012` and on every drawer/settings open) must
read `NB.auth.status()` instead of issuing its own `GET /api/auth`. One boot, one auth request.

---

## 4. The candidate note

Two groups, because config is a request away:

**Known at first byte** (stage 2a), first non-empty wins:

| # | Candidate | Source |
|---|---|---|
| 1 | the deep-link file | `parseDeepLink()` (`app.js`) |
| 2 | this device's active file | `localActiveFile()` (`app.js:1369-1378`) — `nb:activeFile` on both shells, the phone's resume fallback included |

**Known only after config** (stage 2b, one hop later):

| # | Candidate | Source |
|---|---|---|
| 3 | the active session's active tab | the device-local session id (`nb:activeSession`) if it names one, else `cfg.activeSessionId` |
| 4 | `cfg.lastFile` | the desktop migration path; one wasted fetch at worst |

A special tab (`§…`) is never a candidate, and stage 2b does nothing when stage 2a already started a
prefetch for the same path. No candidate at all means no prefetch: a first visit or an empty session
boots as today.

The candidate is a *guess*. Stage 3 still normalises the sessions and still calls `restore()`,
unchanged; if the guess was pruned, the prefetched body is dropped with the tab.

Candidate 1 bypasses `openDeepLink`'s tree guard: `?file=<anything>` becomes a `GET /api/file` before
the tree answers. Accepted — the server validates the path, and a bad one costs one 404 that the
prefetch swallows.

---

## 5. `viewer.prefetch(path)`

Prefetch is the **network half** of `activate()`: the same request, the same cache entry, the same
watcher baseline, without the paint.

| Field | Content |
|---|---|
| Signature | `NB.viewer.prefetch(path): Promise<boolean>` |
| Purpose | fetch a note body and warm the viewer cache so the boot's `activate()` paints without a request |
| Side effects | on success, `cache.set(path, {content, editMode:false, savedContent:content, mtime})` — the shape `activate()` builds on a miss (`viewer.js:877-883`) — **and** `watcher.noteOpened(path, mtime)`, exactly as that miss does (`viewer.js:884`) |
| Why the watcher call | it is the only place the mtime baseline is seeded (`viewer.js:884`). Without it the booted note is never watched: `watcher.js:202-207` skips every path without a baseline, so an external edit would go unnoticed — the one note the user is looking at |
| Must not | set `active`, emit `file:open`, render, or touch the tab model |
| Returns | `true` when the cache is warm (including an already-cached path), `false` on any error or non-200. **Never rejects** |
| Preconditions | the auth gate passed and the shell is not locked; otherwise resolves `false` without a request |
| Concurrency | one fetch per path in flight; `activate()` on the same path awaits the same promise instead of issuing a second request |
| Failure | the boot settles on the serial path: `restore()` → `activate()` fetches as today |

The in-flight map dedupes *network work only*. A `false` result is never handed to `activateBody` as an
exception — `activate()` waits for it, then takes the ordinary cache-miss path and issues its own
request. That keeps a failed prefetch from dropping the tab through `tabs.js:969-976`.

---

## 6. What stays serial, and why

| Step | Why it cannot move |
|---|---|
| config before the session model | `cfg` carries `sessions`, `activeSessionId`, `openFiles`, `lastFile` |
| tree before `normaliseSessions` | the normaliser prunes paths that no longer exist (`app.js:2004-2015`); an optimistically installed strip would flicker stale tabs |
| sessions installed before `restore()` | the strip must be consistent before a tab can be active |
| deep link after `restore()` | a link must win over the restored tab, and restore must not rewrite the URL |
| `sync.start()` last | a poll applied under a half-installed model would republish the peer's state |
| the watcher after config | `watchEnabled` decides whether it runs at all (`app.js:1951-1953`) |
| no config write before the first config read | `sidebar.refresh()` prunes bookmarks and pins and can persist (`sidebar.js:1466-1468`). Running it before `applyConfig` would write a blob built on defaults. `app.js` gains a guard: `persistConfig` is a no-op until the first `GET /api/config` has settled |

The note body is the only request that moves.

---

## 7. Failures and fallbacks

| Case | Result |
|---|---|
| Locked (auth on, no role) | Sign-in only; zero gated reads; the phone hold closes |
| `/api/auth` unreachable | Gate fails open; the boot's own requests surface the error (phone failure card, desktop console) |
| Session expires mid-boot | 401 → `auth:required` → lock, content wiped. The boot **aborts stage 3** before `restore()`, and `viewer.activate()` refuses to paint while `body.auth-locked` — otherwise a prefetched body would repaint over the wipe |
| Auth toggled on between render and request | The hint said `off`, stage 2 runs, the 401 path above applies |
| Tree fetch fails | `sidebar.refresh()` returns `false`; the boot uses a permissive `known` predicate for that one run, so the note still opens and the prefetched body is not thrown away. Tabs are not pruned retroactively; a stale tab 404s and drops on click. The next successful refresh (watcher, focus) restores the strict predicate for later decisions |
| Prefetch 404 (deleted) | `false`; `restore()` prunes the tab on the tree's evidence, or `activate()` drops it as today (`tabs.js:969-976`) |
| Prefetch network error | `false`; `activate()` retries through the normal path, and a genuine failure there drops the tab as today |
| Prefetch succeeds, tree prunes the path | The body stays in `viewer`'s `cache` but no tab references it; the next open of that path is a cache hit, which is how tab re-activation already behaves |
| Config fetch fails | Today's fallback path (shell-painted panels restored, defaults applied) |
| Deep link to a missing note | Unchanged: the phone keeps the address and shows "Note not found"; desktop shows the viewer error |
| Auth off | No extra hop: stage 2 starts from the first-byte hint, not from `/api/auth` |

---

## 8. Invariants

1. No gated read before the gate passes. The gate covers `_GATED_READ_PATHS` (`app.py:238-241`):
   `/api/config`, `/api/tree`, `/api/ls`, `/api/file` (including the conditional
   `?ifModifiedSince=` form), `/api/search`, `/api/info`, `/api/workspaces`, `/api/graph`,
   `/api/workspace-state`. There is no `/api/watch` endpoint.
   Exactly one `GET /api/auth` per boot (§3.3). A live probe when the user opens the drawer or
   Settings is not a boot request and does not count.
2. `viewer` never paints while `body.auth-locked` holds.
3. Every boot path calls `NB.mobile.endBoot()` exactly once, whether it proceeds or is gated out.
4. `restore()`, `normaliseSessions()`, the tab strip's render and the deep-link ordering are unchanged;
   this document changes only what runs in parallel with them.
5. The prefetched body reaches the screen only through `activate()`, so every paint state
   (`file:open`, dirty flags, drafts, hybrid, the phone title and Home) comes from the existing path.
6. Both shells issue the same requests for the same workspace state, in the same stage.
7. The paint waits `max(config, tree, note)` when the note was known at first byte, and
   `config + max(tree, note)` otherwise — never `config + tree + note`.
8. No config write before the first config read has settled.
9. One `GET /api/auth` per boot.

---

## 9. Implementation map

| File | Change | Anchor |
|---|---|---|
| `app.py` | `boot_state()` emits `auth_enabled` (a server fact, not a config value) | `:1578`, `:1745-1750` |
| `templates/index.html` | `<html data-auth="on\|off">` beside `data-role` | `:2` |
| `static/js/auth.js` | `ready()` promise resolved in `finally`; export it | `:186-230` |
| `static/js/app.js` | Stage 1 gate; stage 2a config ∥ tree ∥ prefetch; stage 2b the config candidate; stage 3 in the documented order; abort stage 3 on `auth:locked`; `persistConfig` guard; `NB.watcher.arm()` | `:1899-2085`, `:1023` |
| `static/js/viewer.js` | `prefetch(path)` + the in-flight map shared with `activate()`; the lock guard in `activate()` | `:862-893` |
| `static/js/sidebar.js` | `refresh()` returns `true` when the tree loaded, `false` when the fetch failed | `:1453-1484` |
| `static/js/watcher.js` | remove the module-load `startPolling()`; `arm()` sets a flag that the focus handler and `refreshTree` require; the first poll is one `POLL_MS` after arming | `:239`, `:279-282`, tail |
| `static/js/mobile.js` | `checkServerAtBoot()` uses `ready()` once at boot; `checkServer()` stays a live probe for user-opened surfaces | `:1599-1611` |
| `static/js/sidebar.js` | `refresh()` returns `loaded` and takes `{ paint: false }`; `paintTree()` and `pruneTree()` are the boot's render step after config | `:1453-1505`, `:1704` |
| `static/js/app.js` (as built) | `authLocked()` re-checks `NB.auth.isLocked()` at each checkpoint, not a latched flag; `settleConfigRead()` replays queued writes; the prefetched paths that never became tabs are closed after stage 3 | `:376`, `:1043-1056`, `:1962-1974`, `:2133`, `:2225` |
| `static/js/viewer.js` (as built) | `prefetchedOnly` tracks warmed-but-untabbed paths; `auth:locked` drops them; the locked branch of `activate()` returns `""` | `:41`, `:940-960`, `:1629` |
| `static/js/watcher.js` (as built) | `auth:locked` clears `armed` and `disable()`s the poller, so a mid-session lock stops every poll | `:348` |
| `docs/architecture/frontend.md` | §2 points here; the first-paint payload gains `data-auth` | `:56-113` |
| `docs/ui/mobile-boot-paint.md` | §1 points here; the hold now covers one hop | `:19-42` |
| `tests/test_app.py` | the boot-payload assertions gain `auth_enabled`; the locked render still withholds chrome | — |

---

## 10. Acceptance criteria

| AC | Statement | Files |
|---|---|---|
| AC1 | With auth on and no session, the client issues **no** gated read (invariant 1's list) while the sign-in modal is up | `app.js`, `auth.js`, `watcher.js` |
| AC2 | With a note known at first byte, `/api/config`, `/api/tree` and `/api/file/<note>` are all in flight together, and the note **body** lands before the tree response. The paint itself still follows the tree (§6), so a delayed tree delays the paint, never the fetch | `app.js` |
| AC3 | With no note known at first byte, the prefetch starts when config lands, not after the tree | `app.js` |
| AC4 | The boot paints the note with one `GET /api/file` for that path; `activate()` does not refetch it | `app.js`, `viewer.js` |
| AC5 | A prefetch that fails after stage 3 began does not drop the tab; the note opens on `activate()`'s own request | `viewer.js`, `tabs.js` |
| AC6 | A failed tree fetch still opens the prefetched note (permissive `known` for that run) | `sidebar.js`, `app.js` |
| AC7 | The gate's decision follows §3.2, including the auth-off-after-render, absent-hint and unreachable-auth rows | `app.js`, `auth.js` |
| AC8 | `endBoot()` runs on the gated-out path, so the phone's waiting card cannot outlive it | `app.js`, `mobile.js` |
| AC9 | The candidate follows §4's order and stages; a special tab is never prefetched | `app.js` |
| AC10 | Prefetch seeds the cache **and** the watcher baseline: an external edit to the booted note still raises the change prompt | `viewer.js` |
| AC11 | A 401 during the boot aborts stage 3 and nothing repaints the wiped content | `app.js`, `viewer.js`, `auth.js` |
| AC12 | The watcher issues no request before the gate, and its first poll follows the boot by `POLL_MS` | `watcher.js`, `app.js` |
| AC13 | No `POST /api/config` before the first `GET /api/config` settles | `app.js` |
| AC14 | One `GET /api/auth` per boot, on both shells | `auth.js`, `mobile.js` |
| AC15 | Both shells issue the same request set for the same state (no shell branch in the pipeline) | `app.js` |
| AC16 | Sessions, deep links and the phone's resume override behave as before: the existing suites pass unchanged, including the DOM harness with no `data-*` attributes | `tabs.js`, `app.js` |

---

## 11. Verification

| Proof | Harness | Covers |
|---|---|---|
| Locked boot: zero gated reads in the request log, with `serviceWorkers: "block"` so the log is truthful; after login the boot runs normally | `tests/browser/test_auth_export_browser.js` | AC1, AC7, AC11 |
| Note known at first byte: `page.route` delays `/api/tree` by 1.5 s; assert the note paints before the tree response, and that the file request started with config | `tests/browser/test_mobile_browser.js`, `test_core_ui_browser.js` | AC2 |
| No note known: config-only state; assert the file request starts on the config response, not on the tree | same files | AC3 |
| One file GET per boot and no refetch on activate | request log (count per path) | AC4, AC14 |
| Prefetch fails after stage 3 began: delay the file route, answer 500; the note opens, the tab is not dropped | `tests/browser/test_core_ui_browser.js` | AC5 |
| Failed tree: `page.route` aborts `/api/tree`; the note still opens | same file | AC6 |
| Gate table: a second JSDOM with its own module eval (precedent `tests/dom/test_dom.js:42009`), driven by stubbed `dataset` and `NB.auth` | jsdom, new document | AC7, AC8, AC9 |
| Prefetch seam: cache warm, `active` untouched, no `file:open`, `knownMtime` seeded | `tests/dom/test_dom.js` | AC10 |
| 401 mid-boot: emit `auth:required` between config and restore; nothing repaints | `tests/dom/test_dom.js` | AC11 |
| Watcher: no poll before the gate; first poll one interval after the boot | `tests/dom/test_dom.js` fetch log | AC12 |
| No config write before the first config read: fetch log has no `POST /api/config` before the `GET` settles | `tests/dom/test_dom.js` | AC13 |
| Both shells: the same fetch log shape for an equivalent state, phone and desktop | `tests/dom/test_dom.js` (two modes, one document) | AC15 |
| Regression: phone, sessions, core and auth suites pass | `npm test`, `npm run test:browser:mobile`, `test:browser:core`, `test:browser:auth` | AC16 |

Commands: `npm test`, `npm run test:browser:mobile`, `npm run test:browser:core`,
`npm run test:browser:auth` (set `CHROMIUM_PATH` when no bundled Playwright browser is installed),
plus `.venv_nixlab/bin/python -m unittest discover -s tests` for the payload change.

As built: jsdom 6337 ok, mobile 289 ok, core 250 ok, auth 117 ok, Python 627 ok, typography and
spellcheck clean. AC13 is proven as a boot-log shape (no `POST /api/config` before the first `GET`
settles) — no test drives an actual pre-config write attempt; the queue path is covered by the
`settleConfigRead()` replay, not by a hung config fetch.

---

## 12. Known limitations

- The gate is enforced in `settleBoot()` and by `viewer`'s lock guard, not at the sink: `NB.api` has no
  gate of its own, so a future module-load caller could issue a gated read before the gate. Every
  call site was checked when this shipped; a new one must be too.
- A warmed body for a path that never became a tab is dropped on `auth:locked` and closed after stage 3,
  but until then it sits in `viewer`'s in-memory cache with no tab referencing it.

---

## 13. What not to build

- No new endpoint, no merged config+tree response, no request batching.
- No paint before the tree (the session model stays tree-gated; only the note body moves).
- No note cache beyond `viewer`'s in-memory `cache` — no IndexedDB, no service-worker note storage.
- No prefetch of more than one note per boot.
- No shell-specific branch in the pipeline; `localActiveFile()` is the only shell-aware input and it
  already exists.
- No speculative prefetch on hover, search results, or the sidebar.
- No retroactive pruning of tabs after a failed tree fetch.
- No change to `?file=` URL handling, history seeding, or `sync.start()` ordering.
