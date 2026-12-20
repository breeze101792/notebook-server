# Phone boot paint — hold Home until the first note is ready

Status: Shipped — implemented in `static/js/mobile.js`, `static/js/app.js`, `static/css/style.css`, `templates/index.html`. AC1–AC17 verified as noted in §9.

Reference mockup: [`mobile-boot-paint-mockup.html`](mobile-boot-paint-mockup.html) — the current paint
order, the new hold, the failure card over it, and the state model, dark and light at 390 × 844.

**Normative source.** This document owns: the phone's boot paint, the waiting card, and the
open/close contract of the hold. It reads [`mobile-shell.md`](mobile-shell.md) §5 for Home's rows,
[`foundations.md`](foundations.md) for tokens, [`typography.md`](typography.md) §2 for the **meta**
role, and [`../architecture/boot-pipeline.md`](../architecture/boot-pipeline.md) for the request order
the hold covers. It does **not** own: Home's row set, the topbar and rail, the failure card, or the
boot restore.

**Prerequisite.** None. No new dependency and no server change; no new token (the card reads
existing ones).

---

## 1. The defect (current build)

On a phone, the no-note screen paints before the app knows whether a note is coming.

| # | Step | Source | On screen |
|---|---|---|---|
| 1 | HTML first paint | `index.html` | topbar (site title) + rail; content area empty |
| 2 | `mobile.js` `boot()` runs at DOMContentLoaded | `mobile.js:2003-2011` | `updateHome()` sees `active === null` and paints **Home** |
| 3 | `GET /api/config` | `app.js:1908` | Home |
| 4 | `sidebar.refresh()` (tree) | `app.js:1989` | Home |
| 5 | `tabs.restore()` → the note fetch → first `file:open` | `app.js:2036`, `viewer.js:865-890`, `mobile.js:1848` | **the note**; Home hides |

Step 2 is the bug. `updateHome()` (`mobile.js:653-666`) tests only `isOn() && !authLocked && !active`;
"no tab open yet" and "no note exists" are different facts, and only the second one means Home.

`updateHome()` is the **only** writer that unhides Home (`mobile.js:658`); the other four writers only
hide it (`:1640`, `:1823`, `:1839`, `:1874`). Home also ships `hidden` in the markup
(`index.html:590`), so no Home paints before script runs.

The wrong screen is on screen for the whole restore: config, tree, and the note body. On a phone on
cellular that is long enough to read and to tap.

Nothing else flashes. `#welcome` is `display: none` on the phone (`style.css:8769`), and note content
is never embedded in the HTML (`frontend.md` §2), so no note can paint before step 5.

Steps 3 to 5 are also three round trips where two would do, on both shells. The request order is
owned by [`../architecture/boot-pipeline.md`](../architecture/boot-pipeline.md): config, tree and — when
the note path is already known at first byte — the note go out together, so the wait this card covers
becomes the slowest of them instead of their sum. The card stays either way: a note body over a network
always takes a moment.

---

## 2. The decision: a boot hold

From the first paint until the boot restore settles, the phone's content area shows a waiting card.
Home keeps its meaning: *the phone settled on no note.*

The hold opens with the page and closes in `endBoot()` (`mobile.js:1743-1748`), which `app.js` must
reach on every path. It has one failure exit: if the boot has not settled in `BOOT_HOLD_MAX_MS`
(8000 ms), the hold closes and the failure card takes the screen, because a stalled request in this
app never rejects on its own (`api.js:44-63` has no timeout).

| Option | Verdict |
|---|---|
| **Hold with a waiting card** (this doc) | Chosen. One screen change, in one module, no new data. |
| Hold on a blank content area | Considered, not chosen. Honest on a slow load, but on a phone a blank column is indistinguishable from a broken page; one muted line answers "is it working?" at no cost. Drawn as the second board pair in the mockup. |
| Paint the last note from cache | Rejected. Needs a content cache and an invalidation rule; a changed note would flash stale then correct. |
| Server-render the resume note | Rejected. The resume path is device-local (`nb:mobileResume`, `mobile.js:24`) and the tree is not embedded (`frontend.md` §2), so the server cannot know it without a new endpoint or cookie — a boundary change for one paint. |
| Keep Home, fade it out | Rejected. A cross-fade draws attention to a screen that should never have been shown. |
| Show Home after a delay (e.g. 400 ms) | Rejected. A *minimum* delay restores the flash on exactly the slow networks where it hurts. The maximum (§5) is the opposite bound and is required. |

---

## 3. State model

The content area shows **one** of these. `mobile.js` decides it in one place.

| State | Condition | What paints |
|---|---|---|
| **Hold** | `isOn() && bootHold && !active && !authLocked` | waiting card (`#mobile-loading`) |
| **Note** | `active` set | reader (`#viewer-scroll`) |
| **Home** | `isOn() && !bootHold && !active && !authLocked` | Home (`#mobile-home`) |
| **Error** | `#mobile-state` shown | failure / not-found card, opaque, above the hold |
| **Auth** | `authLocked` | sign-in only; topbar dimmed (`style.css:8750-8755`) |
| **Desktop** | `!isOn()` | no phone layer displays; desktop is unchanged |

Home is not a loading state: it is the answer to "no note", and a boot that has not settled has not
asked the question. It also offers actions (Continue, Settings) that belong to a settled shell. The
rail stays live during the hold — that is existing behaviour and this change does not narrow it; see
§6 for the one race it leaves open.

---

## 4. The waiting card

| Property | Value | Source |
|---|---|---|
| Node | `#mobile-loading`, body level beside `#mobile-state`; `role="status"`, `aria-live="polite"` | `index.html:2231` |
| Markup default | **visible**, no `hidden` attribute: the card is the phone's first paint, so the column is never blank | this doc |
| Desktop | `#mobile-loading { display: none }`, outside the phone query | added beside `#mobile-home[hidden]`, `style.css:8641` |
| Phone | `#mobile-loading { display: flex }` and `#mobile-loading[hidden] { display: none }` — both as **id** selectors. The desktop rule is an id selector too, so a class rule would lose to it and the card would never paint on a phone. The author `display` also beats the UA `[hidden]` rule, so the reset is mandatory | inside the query, by `.mobile-home`, `style.css:9284-9300` |
| Box | `position: fixed`; top `var(--topbar-h)`; bottom `calc(var(--m-rail-h) + env(safe-area-inset-bottom))`; left/right 0 | mirrors `#mobile-state`, `style.css:9283-9290` |
| Layout | `display: flex`, centred both axes, `background: var(--bg)` (opaque, so nothing paints through it) | — |
| Z-order | `var(--z-chrome)` (100): above the content, below `#mobile-state` (`:9289`, literal 120), the rail (`--z-rail` 150), the drawer (410) and the sheets (600) | `style.css:279-290` |
| Text | `Loading…` (`U+2026`), the **meta** role: `var(--text-sm)`, weight 400, `var(--lh-snug)`, colour `var(--text-muted)` | `typography.md` §2 |
| Rendered size | 10.1 / 11.2 / 12.9 / 14.6 px at S / M / L / XL | 14 px root × .8rem, `typography.md` §1 |
| Actions, glyph, title | none | — |
| Motion | **none.** No spinner, no pulse, no fade in or out | — |
| Auth-locked | `body.auth-locked #mobile-loading { display: none }`, beside the Home rule | `style.css:8755` |
| Theme | inherits; no new token | — |

**Why no spinner.** The hold is one to three round trips. A moving element makes its own removal the
most visible event on the screen, which is the jank this change removes. The single ellipsis matches
the app's other busy label (`Sending…`, `mobile.js:463`).

**Why fixed and opaque.** The note, `#welcome`, Home and `#mobile-state` already all occupy the column
between the topbar and the rail. A fixed card with the same edges needs no layout participation and
covers a half-painted reader on a resize into phone mode.

**Screen readers.** `role="status"` plus an explicit `aria-live="polite"`, the same pairing the capture
status line uses (`index.html:2219`): a static status text that a script unhides is announced by some
readers and not others (**unverified**). No `aria-busy` on a content host — the rail and topbar stay
usable, and a region-level busy flag would claim them too.

---

## 5. The hold contract

| Rule | Detail |
|---|---|
| Owner | `mobile.js`. Module state `bootHold`, initial value `true` — the hold is on from the first script execution |
| Open | `beginBoot()` (`mobile.js:2048`) sets `bootHold = true`; idempotent, so the load-time default and `app.js`'s call agree |
| Close | `endBoot()` (`mobile.js:1743-1748`) clears `bootHold` **and** cancels the bound **as its first two statements, before the `isOn()` guard**; the guard protects only `seedPhoneHistory()`. Clearing after the guard leaves a permanent card on a page booted on a desktop and rotated later — `mobile.js:119-120` exists for exactly that path |
| Repaint | The close ends with `updateHome()`. `file:open` (`:1848`) and `tabs:changed` (`:1865`) repaint too; `seedPhoneHistory()` still runs at the end of `endBoot()` |
| Guaranteed close | `app.js` wraps the **whole** boot body in `try/finally` — from `booted = true` (`app.js:1899-1901`) through the restore — with `endBoot()` in the `finally`. Today the `finally` opens only at `app.js:2079`, after `sidebar.refresh()` (`:1989`), so a thrown tree fetch never reaches it |
| Bound | `mobile.js` arms `BOOT_HOLD_MAX_MS = 8000` when it first paints the hold, on a phone only. On expiry with the hold still open: clear the hold, cancel, `showUnreachable()`. `endBoot()` cancels it. A note that arrives after the bound still wins: `file:open` calls `hideState()` (`:1850`) and paints the reader |
| Mode flip | `bootHold` is owned only by `beginBoot()`, `endBoot()` and `releaseBootHold()`; `syncChrome()` never clears it. Leaving the phone cancels the bound and hides the card (the desktop rule hides it anyway); entering the phone with the hold still open re-arms the bound (`mobile.js:1704`), so a desktop boot rotated to phone before it settles shows the card, not Home |
| Single painter | `updateHome()` (`mobile.js:653-666`) computes Note / Home / Hold and toggles both nodes. The card is also hidden by `syncChrome()` when the mode leaves the phone |
| Idempotence | `endBoot()` twice is harmless: `seedPhoneHistory()` early-returns when the entry already names the note (`:1690-1693`) |
| URL on an unsettled boot | With no active note, `seedPhoneHistory()` calls `replaceWithHome()` and drops `?file=`. Guard: when the URL names a file and no note is active, leave the address alone — a deep link that failed keeps it (the not-found card already returns early at `:1677-1681`) |
| No minimum | Nothing waits for a clock before showing the note. The note paints the moment it is ready |

---

## 6. Edge cases

| Case | Result |
|---|---|
| Empty session, no resume note | Hold → Home, one transition, after the restore |
| Resume note (`nb:mobileResume`) | Hold → reader, at the offset stored for that tab in `nb:readpos` ([`../architecture/read-position.md`](../architecture/read-position.md)); the path comes from `nb:mobileResume` (`mobile.js:1837-1846`) |
| `?file=` deep link | Hold → reader; a bad target paints the not-found card over the hold |
| Not-found card's **Home** action during the hold | The action releases the hold (`releaseBootHold()`), then paints Home. If the restore opens a note afterwards, the note wins — the same as any boot |
| Deleted resume target | Restore opens the shared active tab or nothing; the Continue-row fallback is unchanged and only runs after boot |
| Auth on, no session | `auth.js` shows sign-in and sets `body.auth-locked`; Home and the card both hide (`style.css:8755`) |
| Network failure during boot | `api:network-error` → `showUnreachable()` paints the failure card above the hold |
| Hung request, no error | At 8 s the hold closes and the failure card shows, with Retry. Today the same hang leaves Home; a frozen `Loading…` with a dead back button would be worse than the bug |
| Note opened from the rail during the hold | The resume override (`app.js:2041`) may replace it. Unchanged from today and out of scope; the hold narrows the window rather than widening it |
| Rotate desktop → phone mid-boot | `refreshMode()` → `syncChrome()` → the hold is still open, so the card shows, not Home |
| Rotate phone → desktop mid-hold | `syncChrome()`'s `!on` branch clears the hold and hides the card |
| Boot throws | The whole-body `finally` closes the hold; Home paints. A network throw already puts the failure card up, so `?file=` survives |
| Boot throws with no failure card (a script fault) | The hold closes, history seeds from no note, `?file=` is dropped. Accepted: the app is already broken on that path |
| bfcache restore | `boot()` does not re-run, so the hold stays closed and the painted view is kept |
| Scripts never load | The card stays up on the phone; desktop is unaffected. No worse than today's blank column |

---

## 7. Implementation map

| File | Change | Anchor |
|---|---|---|
| `static/js/mobile.js` | `bootHold` + `BOOT_HOLD_MAX_MS` + timer; gate `updateHome()`; `releaseBootHold()`; clear first in `endBoot()` before the guard; cancel in the `!on` branch of `syncChrome()`; hide the card there too; `beginBoot()` opens the hold; the `?file=` guard in `seedPhoneHistory()`; `showNotFound`'s Home action releases the hold | `:43-51`, `:653-666`, `:734-739`, `:1609-1641`, `:1683-1686`, `:1743-1748`, `:2048` |
| `static/js/app.js` | One `try/finally` around the whole boot body, `endBoot()` in the `finally` | `:1899-2085` |
| `templates/index.html` | Add `#mobile-loading` beside `#mobile-state`, visible, `role="status"`, `aria-live="polite"` | `:2231` |
| `static/css/style.css` | Desktop `display: none`; the phone card; `[hidden]` reset; the auth-locked rule | `:8641`, `:8755`, `:9228-9300` |
| `static/sw.js` | Bump `CACHE`: the `/` shell now ships a node the worker must not serve stale | `:91` |
| `tests/dom/test_dom.js` | Add `#mobile-loading` to the fixture — without it `shell.loading` is `null` in every run | `:1882-1896` |
| `docs/ui/mobile-shell.md` | §5 paint invariant, §9 Booting row — **done in this change** | `:103`, `:186` |
| `docs/architecture/frontend.md` | §2 boot-window paragraph — **done in this change** | `:92-112` |
| `docs/product/mobile.md` | M2 gains one acceptance bullet once build lands | `:72-74` |

---

## 8. Acceptance criteria

| AC | Statement | Files |
|---|---|---|
| AC1 | On a phone, `#mobile-home` never becomes visible between the first paint and `endBoot()`; the only screen before the note is the waiting card | `mobile.js` |
| AC2 | While the hold is open with no note, `#mobile-loading` is visible and its text is exactly `Loading…` | `mobile.js`, `index.html` |
| AC3 | A hold that closes on a note hides the card and shows the reader, with no Home paint between them | `mobile.js`, `viewer.js` |
| AC4 | A hold that closes with no note paints Home exactly once | `mobile.js` |
| AC5 | `endBoot()` runs on every boot path, including a thrown tree fetch, and the hold closes and paints in the same tick | `app.js`, `mobile.js` |
| AC6 | Desktop never displays the card, before or after boot; the phone does from first paint | `style.css` |
| AC7 | `#mobile-loading[hidden]` computes to `display: none` on the phone, so the card cannot cover the reader | `style.css` |
| AC8 | The failure card (`#mobile-state`) paints above the hold and the hold is not visible through it | `style.css` |
| AC9 | Auth-locked hides the card | `style.css` |
| AC10 | A boot still unsettled at `BOOT_HOLD_MAX_MS` shows the failure card; a note that arrives later still shows | `mobile.js` |
| AC11 | A hold closes on the first statement of `endBoot()`, before the `isOn()` guard; a rotate into phone after a desktop boot shows no card | `mobile.js` |
| AC12 | A settled boot with no note and a `?file=` address keeps the address | `mobile.js` |
| AC13 | The card carries `role="status"` and `aria-live="polite"`, has no interactive child, and the rail and topbar stay operable while it is up | `index.html` |
| AC14 | Nothing on the card moves: no animation, no transition | `style.css` |
| AC15 | The card uses existing tokens only, and no `font-size` literal (`var(--text-sm)`), so the typography ledger and its baseline are untouched | `style.css`, `foundations.md`, `typography.md` |
| AC16 | The service worker cache version is bumped in the same change | `sw.js` |
| AC17 | Settled phone behaviour is unchanged: back from the resume note reaches Home, a deep link opens its note, Home's rows and order are untouched | `mobile.js` |

---

## 9. Verification

Three harnesses, because each can only prove part of this.

| Proof | Harness | Covers |
|---|---|---|
| Gate behaviour by hand: `NB.mobile.beginBoot()`, `clearAll()`, then `endBoot()`; assert the card and Home flags and the card's copy, role and aria-live | jsdom, existing document (`tests/dom/test_dom.js`, mobile block from `:47486`) | AC2, AC4, AC11 (flag ordering via two calls), AC13 |
| The real flash: a Playwright poller installed by `page.addInitScript` records whether `#mobile-home` ever became visible, with `/api/file/**` delayed 1.5 s; the record must stay empty and the reader must paint. The same file checks `body.auth-locked` and the rotate-mid-boot case | Playwright, `tests/browser/test_mobile_browser.js` | AC1, AC3, AC11 |
| Computed style: `display`, the documented box, `z-index` below `#mobile-state`, `[hidden]` reset, auth-locked, no animation or transition, desktop `display:none` | Playwright, `tests/browser/test_mobile_browser.js` | AC6, AC7, AC8, AC9, AC10, AC14 |
| Source checks: no `animation`/`transition` on the card; no `font-size` literal; `CACHE` bumped | `tests/static/test_typography.js` plus the existing static checks | AC14, AC15, AC16 |
| Regression: the existing phone suites pass unchanged | `tests/dom/test_dom.js:47501`, `:47915`, `:48857`; `tests/browser/test_mobile_browser.js:2036-2104` | AC17 |

Commands: `npm test` and `npm run test:browser:mobile` (set `CHROMIUM_PATH` when no bundled Playwright
browser is installed). As built: jsdom 6337 ok, mobile browser 289 ok, core 250 ok, auth 117 ok, the
Python suite 627 ok, typography and spellcheck clean. AC5 is proven structurally (a source assertion on
the `try/finally`) plus the pipeline's lock tests, not by a boot that throws; AC10's 8 s expiry has no
harness. No on-target work — this change has no firmware or hardware surface.

---

## 10. What not to build

- No spinner, skeleton, progress bar, or fade on the card. No new `@keyframes`.
- No minimum hold time and no retry timer below `BOOT_HOLD_MAX_MS`.
- No note cache, no server-rendered note, no new endpoint.
- No change to Home's rows, order, copy, or to the topbar title during the hold.
- No change to the desktop boot path or to the desktop welcome.
- No `aria-busy` on `#layout`, `#edit-split`, or the document.
- No gating of the rail, the capture sheet, or `tabs.open` while the hold is open.
