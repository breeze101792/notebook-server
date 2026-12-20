# Reading position — per-tab scroll memory

Status: Implemented. This document is the implementation contract for the code in
`static/js/viewer.js`, `tabs.js`, `mobile.js`, `auth.js` and `sw.js`.

**Requirement, in the owner's words:** "when open a new file, default go to the
beginning of the page, unless we have the last read pos. if we have the last read
pos, restore it. if that is the opened page, just restore where it left. multiple
tab with the same file could have different pos." Stored in browser storage only;
nothing on the server.

**No visual change.** No new control, no new state, no copy. The reader surface is
[`../ui/reader.md`](../ui/reader.md); this document owns only the scroll offset.

---

## 1. What it does

Each open file **tab** remembers one vertical offset in `localStorage`. Activating
that tab writes the offset back to `#viewer-scroll`. A tab with nothing stored
opens at the top. Nothing is sent to the server, and no server file changes.

## 2. Why browser storage

| Option | Why not |
| --- | --- |
| `config/state.json` (`activeFile`-style workspace state) | Device-specific: a desktop offset means nothing on a phone. The workspace blob is shared, merged across devices, and written to the server ([`frontend.md`](frontend.md), the scoped-key table). The owner excluded the server. |
| `sessionStorage` | Dies with the tab, so a reload — the common case — loses it. |
| An in-memory map | Dies on reload. `scrollPositions` (`viewer.js`:612) already exists and is exactly this; it is written and never read. |
| `localStorage`, namespaced per workspace | The convention the app already uses for device-local state (`app.js`:1378-1396). |

The precedent is the phone's `nb:mobileResume`, which already stores one note's
offset, and `nb:tableView`, which stores per-file view state. This extends the same
pattern to every tab.

## 3. The two defects this fixes

Both are shipped behaviour today.

| Defect | Cause | Evidence |
| --- | --- | --- |
| A note opens mid-page instead of at the top | Nothing writes `scrollTop = 0` on activation. `render()` replaces `#viewer-content`'s children, `showViewer()` never touches the scroller, so the incoming note inherits the outgoing note's offset, clamped to its own height. Equal-length notes inherit the full offset. | `viewer.js`:448-461, `:624-649`, `:909-949`; no `scrollTop` reset outside `vimnav.js` |
| The phone lands at a wrong offset, sometimes mid-page, at random | The shell restores `nb:mobileResume.scroll` **once**, in a double `requestAnimationFrame`, before diagrams, math and images have laid out. The document is short at that instant, the write clamps, and it never retries. | `mobile.js`:1918-1931; async plugin heights at `blocks.js`:889-902 |

Safari additionally restores an inner scroller's offset on reload and on
back/forward navigation; Chrome does not. That is why the second defect reads as
iPhone-only. Writing the offset on every activation fixes it in the same stroke,
because the explicit write replaces whatever the browser restored.

## 4. Storage

### 4.1 Key and namespace

`nb:readpos` on the default workspace and on a page without one;
`nb:<workspace id>:readpos` otherwise — the `deviceLocalKey` convention
(`app.js`:1378-1396, `table-view.js`:113-124).

Add `readpos` to `DEVICE_LOCAL_KEY_RE` (`auth.js`:47-60) so sign-out clears every
workspace variant. The stored keys contain note paths, exactly like
`nb:activeFile`; leaving them behind on logout would leak the tree.

### 4.2 Scope: one entry per tab, not per file

Within one session a path appears at most once (`tabs.js`:411-419), so a tab is
identified by its session and path. A pinned tab is one tab shared by every session
(`tabs.js`:1147-1163), so it holds one entry regardless of session.

```
scope = "p:" + path                     a pinned tab
      = "s:" + sessionId + ":" + path   an unpinned tab
```

Special tabs (id starts with `§`) never scroll `#viewer-scroll` and are excluded.

### 4.3 Blob

```json
{ "v": 1,
  "e": { "s:main:notes/timing.md": { "t": 1840, "u": 1766000000000 },
         "p:Clipboard.md":         { "t": 0,    "u": 1765990000000 } } }
```

`t` is `scrollTop` in CSS pixels, an integer in `0..MAX_OFFSET`, where
`MAX_OFFSET = 1000000`. The value is clamped on load and on save: a hand-edited
blob must not drive a huge write. `u` is the last write time in epoch
milliseconds, used only for eviction.

Caps, applied together until both hold (a path can be long, so an entry count alone
does not bound the bytes): `MAX_ENTRIES = 120`, `MAX_BYTES = 32768`, measured in
UTF-8 bytes, evicting the lowest `u` first. Prune on load and on write. A
workspace with more live tabs than the cap keeps the ones touched most recently
and re-learns the rest.

Failure handling follows `table-view.js`: a parse error, a wrong `v`, or a
non-object discards the blob and starts empty; a `setItem` throwing (quota, private
mode) is swallowed, and the session continues with positions not persisted. No
error surface — a lost offset is not worth a message.

## 5. Lifecycle

### 5.1 Save

One function reads `active` and the current scope and writes only when the integer
differs from `lastSaved` for that scope (a dirty check; a rubber-band overscroll
writes nothing). It writes **only while the reader is the visible surface**:
`#viewer` is `display:none` for a special tab and for a collapsed preview, and
`scrollTop` reads `0` there, so an unguarded save would wipe a good entry with a
value indistinguishable from a legitimate `0`. Call sites:

| Call site | Why |
| --- | --- |
| `#viewer-scroll` scroll listener, debounced 250 ms | Normal reading. The debounce matches `persistConfig`; a per-frame `JSON.stringify` of the blob is not acceptable. |
| `activate()`, in the pre-switch branch, before `render()` | The outgoing tab's exact offset, captured before the DOM is replaced. |
| `showSpecial()` before it hides `#viewer` | A scroll whose 250 ms debounce is still armed must not be dropped because a special tab took the content area. |
| `flushReadPos()`, called by `tabs.swapTo()` before `activeSessionId` changes | Otherwise the outgoing note is saved under the **new** session's scope: `swapTo` assigns `activeSessionId` (`tabs.js`:871-899) before `activate()` runs, and scope resolution reads it. It forces the write when the reader is visible and is a no-op when hidden or when a restore is settling. |
| `pagehide` and `visibilitychange → hidden` | The last offset of a page being closed or backgrounded. |

The saver never runs while a restore is settling (§5.3), so a clamped intermediate
value cannot overwrite a good one. The checks run before the debounce timer is
cleared, so a suppressed save does not silently drop a pending write.

### 5.2 Restore

`restore(path)` runs at the end of `viewer.activate()` for a file tab, after the
content is in the DOM and before `file:open`, and again where the reader becomes
visible without an activation:

| Entry point | Source |
| --- | --- |
| `activate()` → `showViewer(); render();` | `viewer.js`:909-949 |
| `activate()` → `showEditor()` for a tab whose `editMode` is set | same; hybrid and source share the note's scroll intent |
| `endEdit()` → `showViewer(); render();` | `viewer.js`:1064-1072 — the reader was hidden (source mode with the preview collapsed), so its offset is restored. When the preview was visible the reader never left: its live offset is saved instead, or the last stored value would snap the reader backwards. |

The write is **unconditional**: the stored offset, or `0` when there is no entry.
Writing `0` is what makes "a note with nothing saved opens at the top" true and
what overwrites Safari's own restoration. No loop starts while the reader is
hidden, and `viewer.close(path)` cancels a pending restore for the path it closes.

### 5.3 Settle loop

The first write happens in a `requestAnimationFrame` after the render. Content is
still growing at that point — `blocks.js` renders Mermaid, WaveDrom, KaTeX,
highlights and table views without awaiting and only debounces a relayout
(`blocks.js`:889-902) — so the write may clamp.

Then: re-apply while `scrollTop < target`, one attempt per frame, at most 120
frames, exiting early when the offset is reached. The predicate is deliberately
one-sided: an overshoot cannot come from our own write (the browser clamps it), and
every other writer cancels the loop (§5.4). The loop also stops the moment the
reader stops being the visible surface. No wall-clock deadline: a cold cache on a
slow link may legitimately need a second or two.

The saver is suspended from the render until the loop exits.

### 5.4 Cancel rules

A pending restore must never win a race against a deliberate jump. Two rules:

1. **User input cancels**: `wheel`, `pointerdown`, `touchstart`, `touchmove`,
   `keydown` on the scroller. Input events, not `scroll` — a programmatic write
   fires `scroll` too, so `scroll` cannot distinguish the user, and a touch drag
   missing from the list would be snapped back every frame.
2. **Every other programmatic scroll writer cancels** by calling
   `NB.viewer.cancelReadPosRestore()` before it writes:

| Writer | Trigger | Source |
| --- | --- | --- |
| `scrollToHeading` | deep link `?file=…&heading=…`, in-page anchor | `viewer.js`:1262; `app.js`:1852 |
| `jumpToMatch` | search result click | `viewer.js`:1272 |
| `applyNavEntry`, `applyForwardTarget` | Back and Forward | `viewer.js`:1719-1741, `:1814` |
| `scrollViewerBy` | Page/Arrow keys in the reader | `viewer.js`:1647 |
| `editorJump`, `scrollEditor` | vim `gg`/`G`/`j`/`k`/`Ctrl-d` | `vimnav.js`:286-287, `:374-380` |
| outline row | outline click and outline vim cursor | `outline.js`:65, `:162` |
| split-pane sync | editor scroll drives the preview | `viewer.js`:591-593 |
| `debugSyncScroll` | hybrid debug pane drag drives the preview | `hybrid.js`:8573 |
| `rebuildFromSaved` | hybrid rebuild restores its own offset | `hybrid.js`:9084 |
| `viewer.close(path)` | the tab closes; a pending restore for it is dropped | `viewer.js` |

Cancelling does not clear the stored entry: the next activation still restores the
note's own position.

### 5.5 Phone

`nb:mobileResume` keeps its **path** — Home's Continue row reads it
(`mobile.js`:597-646) — and stops carrying scroll:

- drop the `scroll` field and the 200 ms scroll saver (`mobile.js`:208-220),
  the second `#viewer-scroll` listener (`:2043-2055`), and the one-shot
  double-rAF restore (`:1918-1931`);
- keep `saveResumeNow()` on `file:open`, `pagehide` and `visibilitychange`;
- bump the schema to `{v:2, path}` and read a `v:1` entry as `{v:2, path}` — the
  installed PWA keeps its Continue row across the upgrade.

One owner of scroll, on every device.

## 6. Edge cases

| Case | Behaviour |
| --- | --- |
| New note, never scrolled | No entry, write `0`, top of page. |
| Note shorter than the stored offset | The restore clamps to the note's maximum and the entry keeps its old value, so the note reopens where it did once it grows. A user scroll while it is that short stores the clamped offset. |
| Same note open in two sessions | Two entries, two positions. |
| Same note pinned | One entry (`p:`), shared across sessions. Pin and unpin move the entry both ways (`tabs.js`:1147-1163), so the offset follows the tab. |
| Rename or folder move | The entry is re-keyed for every scope holding that path (`viewer.rename`, called once per pair from `tabs.js`:1103-1141). A session list, a pin and three stored sessions are covered by one scan. |
| Delete a note | The entry stays until LRU eviction. Harmless; a new file at that path inherits the offset, which matches a reopen. |
| Session deleted | Its entries stay until eviction. No hook needed. |
| Workspace switch | Separate key per workspace. No entry carries across roots. |
| Deep link with a heading | `scrollToHeading` cancels the restore; the heading wins. |
| Back / Forward | `applyNavEntry` cancels the restore and writes the history entry's own offset. |
| Search result click | `jumpToMatch` cancels; the match is centred. |
| Source mode → reader | `endEdit()` restores the note's offset when the preview was collapsed; when it was visible the live offset is kept and saved instead, so the reader does not jump. |
| A special tab or a collapsed preview owns the content area | The save is skipped while the reader is hidden, so the note keeps its stored offset. A scroll in the last 250 ms before `showSpecial()` is flushed first. |
| Hand-edited blob, `t` absurd | Clamped to `MAX_OFFSET` on load and on save; the loop settles in one frame. |
| Reader → hybrid → save | Same element scrolls, so hybrid keeps the position; a save does not move it (`hybrid.js`:9080-9083 already saves and restores around a rebuild). |
| Font scale or rotation changes the layout | The pixel offset points at a slightly different line. Accepted; the same class of imprecision `nb:tableView` accepts. |
| Two browser windows on one workspace | One entry per scope; last write wins and neither is live-updated. Accepted — the store has no `storage` listener. |
| Storage disabled or full | Positions stop persisting; opening a note still lands at the top. |

## 7. What does not change

No server route, no `config/state.json` key, no HTTP body, no cross-device sync.
`POST /api/config` and `POST /api/workspace-state` are untouched. `scrollPositions`
(`viewer.js`:612), which is written and never read, is deleted; its comment is the
only thing that claims per-file memory exists today.

## 8. Acceptance criteria

| # | Criterion | Proved by |
| --- | --- | --- |
| AC1 | A note with no stored position opens at `scrollTop === 0`, whatever was shown before, including after a longer note. | browser |
| AC2 | Switch away from a note and back: the offset is restored within ±2 px. | browser |
| AC3 | The same note open in two sessions keeps two offsets. | browser |
| AC4 | Pinned: one offset across sessions; pin and unpin preserve it. | jsdom |
| AC5 | Reload: the active tab returns to its stored offset. | browser |
| AC6 | A deep link with `heading=` lands on the heading, not on the stored offset. | browser |
| AC7 | Back and Forward land on their history offset, never on the stored one. | jsdom |
| AC8 | A cold render whose content is short at first still ends at the stored offset once the content grows. | browser, real iPhone |
| AC9 | Source mode → reader restores the offset instead of inheriting the previous note's. | browser |
| AC10 | A user scroll during the settle window wins; the loop stops and nothing snaps back. | browser, real iPhone (touch) |
| AC11 | Rename and move re-key every scope's entry; no orphan is left. | jsdom |
| AC12 | The blob never exceeds 120 entries or 32 KiB; the least recently written entries are the ones evicted. | jsdom |
| AC13 | Sign-out removes `nb:readpos` and every `nb:<ws>:readpos`. | jsdom |
| AC14 | Nothing is sent to the server: no request is issued by any of this. | browser network log |

## 9. Verification

| Suite | What changes |
| --- | --- |
| `tests/dom/test_dom.js` | New block `== read position ==`: scope derivation, the dirty check, restore on `activate` and `endEdit` (jsdom has no clamping, so assert the value written and the target), rename and pin re-keying, both caps and eviction order, tolerant parse, the auth purge. Fake `scrollTop`/`scrollHeight` with `Object.defineProperty`, as the scroll-sync block already does (`tests/dom/test_dom.js`:9066-9092). |
| `tests/browser/test_core_ui_browser.js` | AC1, AC2, AC3, AC5, AC6, AC9, AC10, AC14 against real Chromium, in a new `== reading position ==` block. Template: the mobile resume test (`tests/browser/test_mobile_browser.js`:2540-2566), which seeds `localStorage`, reloads and compares `scrollTop` with a 2 px tolerance. |
| `tests/browser/test_mobile_browser.js` | Rewrite the resume test: seed `nb:readpos`, assert the offset after reload; assert `nb:mobileResume` is `{v:2, path}` with no `scroll`. |
| Manual, real iPhone (standalone) | AC8 on a diagram-heavy note over a slow link; AC10 by dragging during the settle window; rotation keeps the position. |
| Server suite | Unaffected — no `app.py` change. |

## 10. Build steps

Ordered; each step is small and independently checkable.

1. `app.js`: expose `deviceLocalKey` as `NB.deviceKey(base)` for `viewer.js`. No
   other module is refactored — the copies in `mobile.js` and `table-view.js` stay.
2. `viewer.js`: delete `scrollPositions` and its comment. Add the store (load,
   prune, save with dirty check, tolerant parse), `restore`, `cancel`, and
   `flushReadPos`; export the last two on `NB.viewer`. The comment at
   `tests/dom/test_dom.js:34679` that describes the map as live is stale once it
   goes; fix it with the deletion.
3. `viewer.js`: restore in `activate()` (both branches) and `endEdit()`; save in
   the pre-switch branch; wire `pagehide` and `visibilitychange`.
4. `viewer.js`: cancel calls in the seven writers of §5.4.
5. `tabs.js`: `swapTo()` calls `NB.viewer.flushReadPos()` after the guard and
   before `storeOutgoing()`; `rename()` (via the existing `viewer.rename` call)
   re-keys the store; `togglePin()` moves the entry both ways.
6. `mobile.js`: resume becomes path-only (§5.5); delete the scroll listener, the
   debounce and the one-shot restore.
7. `auth.js`: add `readpos` to `DEVICE_LOCAL_KEY_RE`.
8. `sw.js`: bump `CACHE` — `viewer.js`, `tabs.js`, `mobile.js` and `auth.js` are
   all precached.
9. Tests per §9.

No new source file: the scroller, its listener, `activate`, `endEdit` and
`rename` all live in `viewer.js`, so a new module would add a script tag, a
precache entry and a cross-module cancel API for no gain.

## 11. Documents this change updates

- [`../ui/reader.md`](../ui/reader.md) §1.3 — the tab-switch and phone rows; §10
  gains AC16-AC17.
- [`frontend.md`](frontend.md) — the `localStorage` table (eight keys, six
  workspace-scoped).
- [`../contracts/configuration.md`](../contracts/configuration.md) — the Browser
  storage table.
- [`mobile.md`](mobile.md) — the resume paragraph.
- [`../testing/behaviour-spec.md`](../testing/behaviour-spec.md) — new row C18;
  U3 (scroll tolerance) is answered here as ±2 px.
- [`../testing/frontend.md`](../testing/frontend.md) — the mobile block's resume
  sentence, and the new DOM and browser coverage.
- [`../ui/mobile-boot-paint.md`](../ui/mobile-boot-paint.md) — the Resume row now
  names the offset's owner.
