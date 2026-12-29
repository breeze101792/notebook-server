# Spelling review window (hybrid mode) — implementation blueprint

Status: blueprint (pre-implementation, 2026-12-29, revised after adversarial
review). The sibling blueprint is [list-editor.md](list-editor.md) (shipped);
the shared chrome contract is [../ui/edit-window.md](../ui/edit-window.md); the
visual spec is [../ui/spelling-review.md](../ui/spelling-review.md). One new
file (`static/js/spelling-review.js`), small edits to `spellcheck.js`,
`hybrid.js`, `index.html`, `style.css`, `sw.js`, plus the scan and write
helpers specified below. No server change, no new config key, no new vendored
asset. Every `file:line` was verified against the working tree on 2026-12-29.

Feature (settled): the hybrid context menu's `Review spelling…` item, at the top of every
hybrid menu (after the Spelling block when it shows, first item otherwise),
opens an edit window that lists every unique misspelled spelling in the note as
a four-column table — **check · word · actions · candidates**. The window works
on a staged model: a candidate click picks that correction for the row and
checks it, the checkbox selects the row, the head checkbox selects or clears all
rows with candidates. **Apply** writes every checked row's chosen candidate to
the note (all occurrences of each spelling, in one undo step); **Cancel** writes
nothing. `Add to dictionary` and `Ignore` act immediately on the personal list
and the session ignore set. The window uses the shared edit-window chrome
(header, bar with the in-window history pair, body, footer with status, hint,
Cancel, Apply) exactly like the table, list and layout editors.

```mermaid
flow LR
  H[hybrid.js context menu<br/>Review spelling...] --> M[NB.spellingReview.open]
  M --> S[misspellings scan<br/>rows: key, word, count, candidates]
  S --> T[#spelling-review table<br/>checkbox · word · actions · candidates]
  T -->|candidate click / checkbox / head box| W[staged model + in-window history]
  W -->|Apply| F[applySpellingFixes<br/>fresh hitsFor(keys), one undo step]
  F --> C[onContentChange snapshotNow<br/>refresh immediate]
  C --> X[close + caret back to the note]
  T -->|Add / Ignore| D[config / session set, rescan, history reset]
```

## 0. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | Rows group by **exact spelling** (case-sensitive; curly apostrophe folded to `'`), never lower-cased | typo-js's `suggest()` mirrors the input's casing (`static/vendor/typo.js:1717-1727`); a lower-cased key would write `the` over `Teh` at a sentence start. `Teh` and `teh` are two rows |
| D2 | The window **stages** choices; Apply writes them all in one undo step; Cancel writes nothing | the edit-window template (`edit-window.md` §4.5, §6): one Apply is one note-level undo step, Cancel discards |
| D3 | A candidate click picks that candidate for its row and checks the row; the checkbox only selects; the head checkbox selects or clears every row that has candidates | the user's layout and words: select the words to fix, apply one at a time or all at once |
| D4 | The scan lives in `NB.spellcheck`; `NB.hybrid` never re-tokenises or re-folds | one predicate for the underline, the menu and the window (`spellcheck.md` §4); `fold` stays module-private |
| D5 | A hit inside `a[data-wikilink]`, `[data-wikilink-raw]`, or raw HTML (`style`, `script`, `template`, `noscript`) is **not replaceable**: excluded from the scan rows, refused by `fixWord`, no Spelling block in the menu | replacing anchor text serializes `[[Recieve]]` as `[[Recieve\|Receive]]` (`hybrid.js:517-523`); replacing the raw `[[Recieve]]` text rewrites the target; raw HTML in those tags is not prose |
| D6 | A row's **count** is the number of occurrences the row will replace (replaceable hits only) | the count, the status and the underline agree: a word with two wikilink hits and one prose hit shows `1×` and replaces 1 |
| D7 | The window follows the edit-window lifecycle: a note rebuild or a lost spellcheck state makes it **stale** (notice strip, read-only table, Apply disabled, focus Cancel), never a silent close | the list editor's stale state (`list-editor.md` §5.3) is the template's answer to a replaced DOM; nothing can be written into a DOM the user has not seen |
| D8 | `Add to dictionary` and `Ignore` act immediately, outside the note and outside the window history; they rescan the rows and reset the in-window history | they write the personal list (config) and the session ignore set, not the note; the note's Apply/Cancel contract does not cover them |
| D9 | Entry is one menu item at the **top of every hybrid menu** while the app owns spelling and the dictionary is ready: after the Spelling block when it shows, the first item otherwise; no edit-bar button, no shortcut | always reachable from any right-click; spelling stays one kind (the per-word block and the note-wide review together); the block's head and `History`/`Save` are unchanged; the shipped `Copy`-first assertions on a correct word move to `Review spelling…` then `Copy` (`../ui/spelling-review.md` §1.2) |
| D10 | Desktop hybrid only | the phone never enters the spellcheck (`spellcheck.md` D7); source mode has no menu surface |

Not in scope: editing a wikilink target, languages other than en_US, the window
in source or preview mode, on the phone, a keyboard shortcut.

---

## 1. Module and public surface

`static/js/spelling-review.js`, IIFE, publishes `NB.spellingReview`. Deferred
script after `spellcheck.js` and before the renderers (`templates/index.html:2489`
is `spellcheck.js`). Every function dereferences `NB.spellcheck`, `NB.hybrid`,
`NB.dialog`, `NB.editWindow` and `#viewer-content` at call time.

### 1.1 PROVIDES

```js
NB.spellingReview.open(opts)   // opts = { onClose?: fn }, returns boolean
NB.spellingReview.close()      // cancel path; returns boolean
NB.spellingReview.isOpen()     // -> boolean
```

| Field | Content |
| --- | --- |
| Purpose | open the review window on the active hybrid note |
| Parameters | `opts.onClose` — hybrid's `restoreCaretPlusFocus` (`hybrid.js:12585`); optional |
| Returns | `false` when a precondition fails or the window is already open; `true` when it opened |
| Preconditions | `NB.hybrid.isActive()`; `NB.spellcheck.state() === "ready"`; `NB.spellcheck.enabled()` |
| Postconditions | overlay shown, rows scanned, model staged with nothing checked, history seeded, focus on the first control |
| Side effects | one `NB.spellcheck.misspellings()` scan; `NB.dialog.open`; four lifecycle listeners bound once |
| Context | browser main thread, synchronous |
| Timing | one walk over the note's prose (bounded by word count, as the underline pass) |

`close()` is the Cancel path (`true` when it closed an open window, `false` when
already closed): it discards the staged model, writes nothing, closes the
dialog and calls `opts.onClose()` once. The stale state's Cancel and the
window's `×` / `Esc` / backdrop go through the same path. `NB.dialog.requestClose()`
needs the boolean `true` (`dialog.js:138-141`).

### 1.2 REQUIRES

- `NB.spellcheck`: `state()`, `enabled()`, `misspellings()`, `hitsFor(keys)`,
  `suggest()`, `addToDictionary()`, `ignoreWord()` (new exports in §2).
- `NB.hybrid`: `isActive()`, `applySpellingFixes(fixes)`, and the `onClose`
  callback passed in.
- `NB.dialog.open` / `close`; `NB.editWindow.attach` (stack mode); `NB.windows`
  geometry; `NB.auth.canWrite()` (hybrid entry already requires it).
- `NB.evt`: `hybrid:rerendered`, `hybrid:exited`, `spellcheck:state`,
  `config:changed`.
- The shared shell token block (`style.css:12050-12055`) carries
  `#spelling-review-overlay`; `templates/index.html` builds the overlay from
  the `templates/_edit_window.html` macros with the prefix `spelling-review`.

### 1.3 OWNS

The overlay `#spelling-review-overlay` and its DOM; the staged model
`{ rows, checked: Set<key>, choice: Map<key, index> }`; the in-window history
snapshot `{ checked: key[], choice: { key: index } }`; the stale flag; the four
lifecycle listeners; the status line.

### 1.4 INVARIANTS

1. The window holds no note node reference across Apply: the write re-scans
   fresh hits by key inside `applySpellingFixes`.
2. **One Apply = at most one note undo step.** An Apply with no checked row, or
   whose rows have no live hit, writes nothing, marks nothing dirty and adds no
   note undo step.
3. Cancel, `×`, `Esc` and backdrop never write the note and never touch its
   dirty mark.
4. The window never writes after it is stale.
5. `fold` and the predicate stay in `NB.spellcheck`; `NB.hybrid` matches hits by
   the folded `key` the scan returned.
6. Every model change leaves focus on a control inside the window, or the
   window closes.
7. `Add to dictionary` and `Ignore` are the only actions that change state
   outside the window's staged model before Apply.

### 1.5 ERRORS

| Condition | Detection | Behaviour |
| --- | --- | --- |
| Dictionary loading / failed / switch off / phone | `open()` preconditions | returns `false`; the menu item is absent (§5) |
| Note replaced while open | `hybrid:rerendered` / `hybrid:exited` / containment | stale state (§4) |
| Switch turned off while open | `config:changed` | stale state (§4) |
| Apply with zero live hits | `applySpellingFixes` returns 0 | window closes, no write, no note undo step |
| `Add to dictionary` config POST fails | `app.js` save catch (`app.js:1048`) | word still applies for this page; row disappears; status as normal |
| Add at the 1,000 cap | list length before the add | oldest word dropped; status says so |
| A restore that cannot parse | snapshot parse | index reverted, model unchanged, status `The saved state could not be restored` (`edit-window.md` §6.4) |

---

## 2. The scan — `NB.spellcheck` additions

```js
NB.spellcheck.misspellings()
// -> [{ key, word, count, hits: [{ node, start, end, word, key, replaceable: true }] }]

NB.spellcheck.hitsFor(keys)
// keys: string[] -> [{ node, start, end, word, key, replaceable: true }]
```

| Rule | Contract |
|---|---|
| Predicate | The same walk and the same `isKnownWord` / `touchesJoin` / `EXCLUSION_SELECTOR` / `collectCodeVocab` rules as `paint()` (`spellcheck.js:391-429`); one extractor serves the underline and the scan |
| Grouping | `key = fold(word)` (curly apostrophe → `'`, case preserved), computed inside `spellcheck.js`; rows in document order of first hit; `word` = first-seen spelling; `count` = replaceable hits with that key |
| `replaceable` | `true` unless the hit is inside `a[data-wikilink]`, `[data-wikilink-raw]` (`viewer.js:495-502`), or `style`, `script`, `template`, `noscript` (D5) |
| List visibility | rows only when a replaceable hit exists; `count`/`hits` cover replaceable hits only (D6) |
| `hitsFor(keys)` | fresh walk, hits whose `key` is in `keys`, replaceable and valid (connected node, substring still equals `word`), document order |
| Degraded | `[]` when `state() !== "ready"`, no session, or the switch is off |

`NB.spellcheck` exports three existing functions: `enabled()` (the switch,
`spellcheck.js:89-92`), `addToDictionary(word, cb)` and `ignoreWord(word, cb)`
(`spellcheck.js:557-577`). `EXCLUSION_SELECTOR` (`spellcheck.js:53-55`) gains
`style, script, template, noscript`; recorded consequence: tokens inside an
inline `<style>`/`<script>`/`<noscript>` also join the note's code vocabulary
through `collectCodeVocab` (`spellcheck.js:356-369`) and are accepted in prose.

Every hit carries `replaceable: boolean`. `menuItems(hit, cb)` returns `[]` when
`hit.replaceable === false` (no Spelling block: no suggestions, no Add/Ignore).
`fixWord` (`hybrid.js:12594`) gains `if (hit.replaceable === false) return;`.

---

## 3. The window — open, model, history, table

### 3.1 Open

1. `open(opts)` checks §1.1; on failure or already open returns `false`.
2. Unhide `#spelling-review-overlay`; clear the staged model and the stale flag.
3. Scan `NB.spellcheck.misspellings()`; build rows
   `{ key, word, count, candidates: suggest(word, 5) }`.
4. Render the table (§3.4), sync the bar and the footer, seed the history.
5. `NB.dialog.open(overlay, { fallbackFocus: firstControl })` — the first row's
   checkbox, else its first candidate chip, else its first action button, else
   `#spelling-review-cancel` when the table is empty. `onCloseRequest: close`.
6. Bind the §4 listeners once.
7. Status: `N words` plus ` · K with no suggestions` when K > 0.

### 3.2 Staged model and history

| State | Type | Lifetime |
|---|---|---|
| `rows` | `[{ key, word, count, candidates }]` | one open |
| `checked` | `Set<string>` of keys | one open |
| `choice` | `Map<key, index>` | one open; default 0 when absent |
| `stale` | boolean | one open |
| history snapshot | `{ checked: key[], choice: { key: index } }` | one open |

History: the shared `NB.editWindow` **stack** mode (`edit-window.md` §6),
attached once in `wire()` with `ownsKey: () => true` (no editable field in the
window, so the table's mode applies). Cap 100 snapshots / 4 M characters; no
coalescing (every step is one discrete activation); seed = the opening model
after the scan; cleared on close. Undoable: a checkbox toggle, the head
checkbox, a candidate click (one step each). Not undoable: selection-free view
state, the status line, Add/Ignore (they rescan and reset the history seed —
`editWindow.reset` with the current model), stale, open/close, Apply/Cancel
(the note's own undo is theirs).

`Ctrl/Cmd+Z`, `Ctrl/Cmd+Shift+Z`, `Ctrl/Cmd+Y` belong to the window; a restore
re-renders the table from the (unchanged) rows, restores `checked` and
`choice` from the snapshot, re-syncs the head checkbox / footer / status and
keeps focus on the control that had it when that control still exists, else
the first row's checkbox, else `Apply`/`Cancel`.

### 3.3 Actions

| Action | Model change | Note write |
|---|---|---|
| Row checkbox | toggle `key` in `checked` | none |
| Head checkbox | checked when every row with candidates is checked, else checks all of them; a full set clears | none |
| Candidate chip for row `{key, candidates[i]}` | `choice.set(key, i)`, `checked.add(key)` | none |
| `Add to dictionary` | `NB.spellcheck.addToDictionary(word)`; rescan rows, drop the key, reset history | none (config) |
| `Ignore` | `NB.spellcheck.ignoreWord(word)`; rescan rows, drop the key, reset history | none (session set) |
| `Apply` | see §3.5 | one batch write |
| `Cancel`, `×`, `Esc`, backdrop | discard | none |

A row with no candidate has a disabled checkbox and no chips; it cannot be
checked, so Apply never touches it. `Add to dictionary` and `Ignore` stay
enabled on such a row.

### 3.4 Table render

Static `<thead>` with `<th scope="col">` for Check (the head checkbox,
`#spelling-review-check-all`), Word, Actions, Candidates; `<tbody>` rebuilt on
every scan or history restore. Row: checkbox (`aria-label="Select <word>"`,
disabled with no candidate), word + count (`3×` `aria-hidden` plus a visually
hidden `3 occurrences`), `Add to dictionary` / `Ignore` ghost buttons
(`aria-label` carries the word), candidate chips (`aria-label="Replace <word>
with <candidate>"`; the chosen one is `aria-pressed="true"` and class
`is-chosen`). Head checkbox: `checked` when every candidate row is checked (and
there is at least one), `indeterminate` when some are, unchecked otherwise.
Empty scan: table hidden, `#spelling-review-empty` shown (`No misspellings
found.`), Apply still enabled (it closes as a no-op).

### 3.5 Apply

```
Apply:
  1. if (stale || !NB.hybrid.isActive()) refuse — Apply is disabled in the stale state
  2. entries = rows.filter(r => checked.has(r.key) && r.candidates.length)
                  .map(r => ({ key: r.key, replacement: r.candidates[choice.get(r.key) || 0] }))
  3. if (entries.length === 0) { close with no write; return; }
  4. n = NB.hybrid.applySpellingFixes(entries)
  5. close with no further write (applySpellingFixes already scheduled the save)
```

`applySpellingFixes(fixes)` on `NB.hybrid` (`hybrid.js:12806` export object)
walks §5 of `spellcheck.md` once per call:

| # | Step | Why |
|---|---|---|
| 1 | Guards: `active`, root present, `state() === "ready"`, `enabled()`, `fixes` non-empty; else return 0 | never write to a preview DOM or with the switch off |
| 2 | `hits = NB.spellcheck.hitsFor(fixes.map(f => f.key))`; map `key → replacement`; keep only connected hits still holding the word | fresh hits; the scan owns the predicate; hybrid never folds |
| 3 | **If `hits.length === 0`, return 0 before any history or `onContentChange`** | an unchanged note must not go dirty, arm autosave or push two snapshots |
| 4 | Flush a pending history timer exactly as `fixWord` does: `if (historyTimer) { clearTimeout(historyTimer); historyTimer = null; pushSnapshot(); }` | the pre-fix DOM is its own undo step |
| 5 | Group hits by text node, sort each node **descending by `start`**, replace with a `Range` delete + `insertNode(textNode(replacement))`; nodes in reverse document order | descending offsets keep earlier hits valid; a per-key pass over one hit list would write at shifted offsets |
| 6 | `onContentChange({ snapshotNow: true })` once | one undo step for the whole Apply; dirty, autosave, debug pane, underline |
| 7 | `NB.spellcheck.refresh({ immediate: true })` | the underline clears before the next paint |
| 8 | Return `hits.length` | — |

No caret move and no `viewerContentEl.focus()` inside the batch (the editor is
inert while the dialog is open, `dialog.js:36-42, 92`); the caret lands on
close (§3.6).

### 3.6 Close and caret

| Close | Caret and focus |
|---|---|
| Apply | `NB.dialog.close`, then `opts.onClose()` — hybrid's `restoreCaretPlusFocus` (`hybrid.js:12585`) restores the caret saved at menu-open and focuses `#viewer-content`, so the next keystroke and the note's `Ctrl+Z` work |
| Cancel, `×`, `Esc`, backdrop (live) | the same path; nothing written |
| Cancel, `×`, `Esc`, backdrop (stale) | `NB.dialog.close`; `opts.onClose()` only when `NB.hybrid.isActive()` is still true (a replaced-but-active note); after `hybrid:exited` nothing is focused by the window, because the surface that now owns the note has focus |

The context-menu item that opened the window is already hidden when the click
runs, so `NB.dialog.close` has no usable invoker to restore and the `onClose`
callback is the only return path (`table-editor.js:2084-2092`).

---

## 4. Stale state and lifecycle

| Event | Source | Effect |
|---|---|---|
| `hybrid:rerendered` | `renderMarkdown` (`hybrid.js:3055`) — external change, AI patch, `rebuildFromSaved`, draft recovery | enter stale (§4.1) |
| `hybrid:exited` | `hybrid.js:10129` | enter stale |
| `spellcheck:state` | `NB.spellcheck` | state ≠ `"ready"` → stale |
| `config:changed` | `app.js` | `!enabled()` or state ≠ ready → stale; else rescan rows, keep `checked`/`choice` for keys still present, drop gone keys; reset the history seed only when the scanned key list actually changed (the window's own Add/Ignore save leaves the history and the Add/Ignore status message intact); re-render and keep focus on the same control when it exists (including unchanged chrome such as the bar buttons) |

### 4.1 Stale

The list editor's read-only state applied to this window
(`../ui/spelling-review.md` §5.4):

- `#spelling-review-notice` strip under the bar: line 1 `This note changed
  outside the window.`; line 2 `Nothing was applied. Cancel closes the window.`
- the table is `aria-readonly="true"`; checkboxes, chips and row actions are
  disabled; the bar history pair and any window action are `aria-disabled`;
  the head checkbox is disabled;
- the footer status reads `This note changed outside the window. Nothing was
  applied.`; **Apply is visible and disabled**; Cancel is enabled and focused;
- Apply refuses even if reached (`!NB.hybrid.isActive()` or `stale`, §3.5 step 1);
- a live state event never leaves stale.

Stale is terminal for the window (only Cancel/close leaves it), matching the
list editor.

---

## 5. The menu item

`buildItems(e)` in `hybrid.js` (`hybrid.js:12350`) builds the Spelling block first from
`NB.spellcheck.menuItems(hit, cb)` (`12354-12362`); `menuItems` returns `[...suggestions,
separator, Add to dictionary, Ignore, separator]` or `[]`. Hybrid then **always** appends the
review entry and one separator before the clipboard group while the app owns spelling:

```js
const spelling = (hit && NB.spellcheck) ? NB.spellcheck.menuItems(hit, { … }) : [];
const review = (NB.spellingReview && NB.spellcheck &&
  NB.spellcheck.state() === "ready" && appOwnsSpellcheck()) ? [
  { label: "Review spelling…",
    handler: () => NB.spellingReview.open({ onClose: restoreCaretPlusFocus }) },
  { separator: true },
] : [];
const items = [ ...spelling, ...review, { label: "Copy", … }, … ];
```

- Misspelled, replaceable word under the pointer or caret: suggestions (≤5, or the disabled
  `No spelling suggestions`) → separator → `Add to dictionary` → `Ignore` → separator →
  `Review spelling…` → separator → `Copy`.
- Any other target (correct word, whitespace, table cell, code block): `Review spelling…` →
  separator → `Copy` → the rest unchanged.

| Rule | Value |
|---|---|
| Visible when | every hybrid menu on desktop while the app owns spelling and the dictionary is `ready` (`appOwnsSpellcheck()`, `hybrid.js:12551-12556`), and the module is loaded — whatever the target |
| Hidden when | dictionary loading/failed; switch off; phone; source/preview; module not loaded |
| Position | top of the menu, immediately before the separator that precedes `Copy`: the last item of the Spelling block when it shows, the first item when it does not; menu order table in `../ui/spelling-review.md` §1.2 |
| Replaces nothing | the block's head (suggestions → Add → Ignore) and every other group are unchanged; `History` / `Save` stay last |
| Tests | the shipped `Copy`-first assertions on a correct word / structural target (`test_hybrid_browser.js:4531, 5047, 5401-5413, 6210`) now expect `Review spelling…`, separator, `Copy` (T-SPELL-21) |
| Keyboard | `Shift+F10` / the Menu key reaches the same menu (`hybrid.js:12678`) |
| Opening | the handler runs after `NB.menu` closed the menu (`menu.js:398`) |
| Target | any hybrid right-click, prose or structural |

---

## 6. Failure matrix

| Condition | Window | Note |
|---|---|---|
| Loading / failed / switch off / phone | item absent; `open()` returns `false` | unchanged underline per `spellcheck.md` §8 |
| Note replaced or exited while open | stale: read-only, Apply disabled, focus Cancel | D7 |
| Switch off remotely | stale | §4 |
| Apply with nothing checked | closes, no write | D2, §3.5 step 3 |
| Apply with no live hits | closes, no write, no note undo step | §3.5 step 3 |
| Add to dictionary POST fails | word applies for this page (`app.js:1048`); row gone; status normal | `spellcheck.md` §7 |
| Add at the 1,000 cap | oldest dropped; status says so | §3.3 |
| Wikilink (resolved or raw) / raw-HTML-only misspelling | not listed; still underlined; no Spelling block | D5 |
| Restore that cannot parse | index reverted, status `The saved state could not be restored` | `edit-window.md` §6.4 |

---

## 7. Integration edits (files and order)

1. `static/js/spellcheck.js`: `style, script, template, noscript` in
   `EXCLUSION_SELECTOR`; `replaceable` on every hit; `key` on scan hits;
   `misspellings()`, `hitsFor()`; export `enabled`, `addToDictionary`,
   `ignoreWord`; `menuItems` returns `[]` when `hit.replaceable === false`.
2. `static/js/hybrid.js`: `applySpellingFixes`; `fixWord` guard; the menu item
   in `buildItems`; export `applySpellingFixes`.
3. `static/js/spelling-review.js` (new): §3, §4.
4. `templates/index.html`: the overlay after `#list-editor-overlay`, built on
   the `templates/_edit_window.html` macros with prefix `spelling-review`
   (header without a badge, bar with an empty actions slot, footer with the
   hint `Esc cancels`); the deferred
   `<script src="/static/js/spelling-review.js?v={{ asset_v }}" defer>` after
   `spellcheck.js` (`index.html:2489`).
5. `static/css/style.css`: `#spelling-review-overlay` added to the shared shell
   token selector block (`style.css:12050-12055`); `.spelling-review-modal`
   reuses the `.table-editor-modal` box metrics (`style.css:5812-5817`); the
   table, notice strip, row and chip rules scoped under `.spelling-review-modal`.
6. `static/sw.js`: `"/static/js/spelling-review.js"` in `PRECACHE`; `CACHE`
   bumped `notebook-v50` → `notebook-v51` with the reason comment.
7. `tests/dom/test_dom.js`: module list and fixture DOM for the overlay and the
   menu item; `tests/static/test_spellcheck.js`: scan unit tests;
   `tests/browser/test_hybrid_browser.js`: the rows below.
8. Docs: this file; `spellcheck.md` §1, §2.1, §2.4, §4, §5, §10; `frontend.md`
   chain and inventory; `context-menus.md` §4.5; `testing/frontend.md`;
   `testing/README.md`; `../ui/spelling-review.md`; `../ui/edit-window.md` §1,
   §3.3, §4.2, §4.4, §4.5, §5.1, §5.5, §6.1, §7.1, §8.3 (register the sixth window);
   `../ui/spellcheck.md` §2.1; `../ui/README.md`; `../ui/guidelines.md` §4;
   `../requirements/features/spellcheck.md` §F8; `../README.md` indexes.

No change to `app.py`, `config/config.json` keys, `agent.md`, or the AI prompt.

---

## 8. Verification

| Clause | Proof | Test |
|---|---|---|
| §2 scan: exact-spelling grouping, folded `key`, document order, `count` = replaceable hits; parity with the underline pass; curly apostrophe folded for the key; `hitsFor(keys)` matches by `key` | host unit (`tests/static/test_spellcheck.js`) | T-SPELL-20 |
| §5 menu item: shown on every hybrid menu while `appOwnsSpellcheck()` and ready — last item of the Spelling block on a misspelled, replaceable hit (suggestions → Add → Ignore → `Review spelling…` → separator → `Copy`), first item otherwise (`Review spelling…` → separator → `Copy` → …); absent on phone, switch off, failed load, preview/source, module absent; `History` / `Save` stay last | browser + jsdom | T-SPELL-21 |
| §3.1/§3.4 open and render: four-column table (`<th scope="col">` Check/Word/Actions/Candidates), row per unique spelling, count, ≤5 candidate chips, `No suggestions` row with a disabled checkbox, empty state, initial focus, per-word accessible names, count named `N occurrences`, status counts | browser | T-SPELL-22 |
| §3.2/§3.3 staged model: checkbox toggle, head checkbox unchecked/indeterminate/checked and toggles every candidate row, candidate click picks and checks, nothing written to the note until Apply; in-window Undo/Redo restore the model; `Ctrl+Z` inside the window never touches the note | browser | T-SPELL-23 |
| §3.5 Apply: one undo step for all checked rows; each row uses its chosen candidate (default first); no-candidate rows untouched; one `Ctrl+Z` after close reverts the whole Apply; a word with mixed prose and wikilink hits replaces only its prose hits | browser | T-SPELL-24 |
| §3.5 step 3: Apply with nothing checked or with no live hit closes with no write, no dirty mark, no note undo step | browser + host unit (`test_dom.js` stub) | T-SPELL-25 |
| §3.3 Add and Ignore: Add persists to `spellcheckWords` and survives reload; Ignore removes the row and returns after re-entry; cap-drop status at 1,000; both reset the window history | browser | T-SPELL-26 |
| D1 casing: `Teh` and `teh` are two rows; Apply with `The` writes `The`, with `the` writes `the` | browser | T-SPELL-27 |
| D5: a misspelling only inside a resolved wikilink, an unresolved `[[…]]` or a `style` block is not listed and the prose menu offers no Spelling block; `fixWord` refuses a non-replaceable hit; neither wikilink form is ever rewritten | browser + host unit | T-SPELL-28 |
| D7: `hybrid:rerendered`, `hybrid:exited`, a failed dictionary state and a remote switch-off enter the stale state (notice, read-only table, Apply visible and disabled, focus Cancel) and write nothing; Cancel from stale returns the caret only while hybrid is active | browser | T-SPELL-29 |
| Close paths: Apply and live Cancel restore the pre-open caret and focus `#viewer-content`; in-window history restores the model; a `config:changed` rescan keeps checks/choices for surviving keys and preserves focus | browser | T-SPELL-30 |

Unverified at design time: none specific to this feature; the dictionary and
suggestion ranking inherit the caveats of `spellcheck.md` §10.

## 9. Risks

| # | Risk | Mitigation |
|---|---|---|
| R1 | a bulk replace over a large note is slower than one word | one walk over prose, then one `Range` per hit; bounded by note word count |
| R2 | Apply writes a wrong first candidate in bulk for an unchecked-by-mistake row | the first undo step reverts the whole Apply; a row with other candidates is picked by clicking that chip; Apply with nothing checked writes nothing |
| R3 | rows and underline disagree after Add/Ignore | both read the same `isKnownWord`; Add/Ignore call `refresh({immediate:true})` and the window rescans from the same `misspellings()` |
| R4 | stale window on a replaced DOM | D7: stale state; Apply refuses; no node reference survives |
| R5 | the inline `<style>`/`<script>` tokens join the note's code vocabulary | recorded consequence, §2; accepted |

Open questions: none blocking.
