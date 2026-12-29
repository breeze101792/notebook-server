# Layout editor modal (hybrid mode) — implementation blueprint

Status: blueprint (pre-implementation, 2026-12-20). Siblings:
[table-editor.md](table-editor.md), [list-editor.md](list-editor.md), the
shared shell contract [../ui/edit-window.md](../ui/edit-window.md), and the
hybrid write rules [hybrid-editing.md](hybrid-editing.md) §4.7.2, §5.5–5.7.
One new file (`static/js/layout-editor.js`) plus small edits, no frameworks,
no new deps. Every `file:line` below was verified at this revision.

Feature (settled): a hybrid-only **Edit layout** modal on the shared
edit-window shell that reorders the note's **top-level blocks** only. One row
is one top-level block; a heading is one block, so dragging a heading moves
only the heading line, never its section. No in-place page grips, no outline
drag, no multi-select, no indent/outdent, no delete, no insert. Verbs: move up,
move down, to top, to bottom, drag reorder. Apply writes; Cancel writes
nothing; Apply with unchanged order writes nothing. One Apply = one note undo
step. Entry: the hybrid right-click menu item **"Edit layout…"** and a
hybrid-only button in the shared `#edit-bar`.

The write path is the load-bearing part. The existing `spliceSave`
(`hybrid.js:1958`) re-serializes by **position**, and `structuralSplice`
(`hybrid.js:2064`) re-serializes the changed middle; neither is safe for a
permutation. A top-level reorder needs its own branch that keeps every
unchanged block's source bytes and emits safe separators, and an Apply-time
preflight that refuses rather than falling back to whole-DOM canonicalization.

```mermaid
flow LR
  M[hybrid.js context menu<br/>Edit layout…] --> O[NB.layoutEditor.open()]
  E[edit-bar button<br/>data-act="layout" hidden in source] --> O
  O --> B[NB.hybrid.layoutBaseline()<br/>blockHashes ↔ source token pairing]
  B --> R[row model: one row per top-level block<br/>labels from source/fence descriptors]
  R --> V[verbs: up / down / top / bottom / drag<br/>single focused row]
  V --> P[rebuildPlan — pure<br/>row order + signature]
  P -->|unchanged| C[close, nothing written]
  P -->|Apply| F[NB.hybrid.layoutPreflight(orderedNodes)<br/>candidate + verifySavedRender]
  F -->|refuse| S[status line, stay open,<br/>nothing written]
  F -->|ok| G[clearSelection / flushPendingSnapshot<br/>move live nodes -> reassignHeadingIds<br/>onContentChange -> outline -> close]
  G --> W[save path: permutationSplice()<br/>core bytes + blank-line separators]
```

## 0. Corrections to the brief (verified against the code)

The mechanisms in the brief are right; several citations are off by a block
or point at the wrong helper. The design below uses the verified lines.

1. **Line numbers moved.** `spliceSave` starts at `hybrid.js:1958` (the
   position-loop is `:1972-2032`); `structuralSplice` starts at `:2064`.
   `topLevelElements` is `hybrid.js:1505`, `pluginBlockInfo` `:1790`,
   `buildAlignment` `:1878` (the multi-element refusal is `:1893`),
   `rebaseSegments` `:1911`.
2. **`clearSelection` / `flushPendingSnapshot` are already exported, at new
   lines.** `flushPendingSnapshot` is `hybrid.js:10415`, `clearSelection`
   `:10478`, `onContentChange` `:8235`; all three are already in the
   `NB.hybrid` export object (`hybrid.js:11869-11871`, object `:11813`). No
   new export is needed for the Apply order; `focusBlockStart`
   (`hybrid.js:10960-10968`) is private today and **is** added to `NB.hybrid`
   for the Apply caret return (§7). They moved from the brief's
   `~:10409-10410` / list-editor doc's older numbers.
3. **`EDIT_BAR_HYBRID_ACTS` is `hybrid.js:7439-7451`**, and the act switch is
   inside `onEditBarClick` (`:7496-7526`), not around `:7432`. The capture
   listener is registered in `enter()` (`hybrid.js:9123`) and removed in
   `exit()` (`:9185`).
4. **The context-menu gate is `hybrid.js:11647-11663`.** `appOwnsSpellcheck`
   is `:11520`; `isPlainTextTarget` `:11597`. The app menu opens only when
   the app owns spelling or the target is structural; prose right-click on a
   phone/with spellcheck off goes to the browser. That is why the edit-bar
   button is mandatory, not optional.
5. **The event channels are exact.** `hybrid:rerendered` is emitted only at
   the end of `renderMarkdown` (`hybrid.js:2419`); `hybrid:exited` is emitted
   at `hybrid.js:9270` (the exit/tab-switch `viewer.activate` path is
   `:9258-9259`). `restoreSnapshot` rewrites `viewerContentEl.innerHTML` at
   `hybrid.js:8336`; `viewer.js`'s `seenIds` resets in `resetHeadingIds`
   (`viewer.js:178`), while `assignedHeadings`/`processedIds`/`renamedRawIds`
   are WeakSets that are never cleared (`viewer.js:150-153`).
6. **The renderer registry is the single source for plugin names.** The six
   registered containers are `.mermaid-container` (`mermaid.js:353`),
   `.wavedrom-container` (`wavedrom.js:284`), `.katex-container`
   (`katex.js:191`), `.viz-container` (`viz.js:208`),
   `.svg-container` (`svg.js:149`), and `.htmlpreview-card`
   (`htmlpreview.js:296`) — note **`htmlpreview-card`**, not
   `.htmlpreview-container`. Error boxes are covered by the same descriptors
   (`NB.blocks.forElement` walks `selectorFor(d)`, `blocks.js:176-185`).
7. **The shared edit-window token selector is `style.css:11134-11137`**
   exactly as the brief says; `.list-editor-modal`'s box rule is
   `style.css:7441`; the list phone block (with `100dvh`) is `:7805-7842`.
   The `CACHE` is `notebook-v47` at `sw.js:97`; `list-editor.js` is precached
   at `sw.js:142`; the script tags are `templates/index.html:2302-2306`.
8. **The list-editor entry and fixture anchors moved.** Edit-list is
   `hybrid.js:11388-11398`, Edit-table `:11400-11407`, `buildItems` starts
   `:11333`. The jsdom overlay fixture starts at `tests/dom/test_dom.js:1319`
   and ends at `:1467`; the bar-anatomy array is `:43431-43432`; the list
   suite is `:22136` onward and the `evalIn` load lines are `:3018-3027`.
   The cache-floor checks are `:13112`, `:25363`, `:46748` (floors, not
   pins; a bump needs no edit there).
9. **Port 5093 is used by the list-editor suite** (`run_all.js:29`). A free
   port in the 5076-5099 range is **5090** (verified unused in
   `tests/browser/*.js`). Use it for the new browser suite.
10. **The control matrix is not automatic.** It has an explicit `SURFACES`
    list (`build-controls.js:28-31`), a `behaviourFor` switch (`:89-92`), a
    `SURFACE_ORDER` (`run_controls_shards.js:36-38`), an `ALL_SURFACES` list
    and a recipe in `test_controls_browser.js` (`:83-87`, list recipe
    `:819-834`), and a committed crawl/rows pair. All five must be updated.

Also recorded: `docs/architecture/context-menus.md` §4.3 carries the
2026-11-21 **Edit list…** amendment (`:469-478`); the matching **Edit
layout…** amendment is owed to the doc owner. `docs/testing/behaviour-spec.md`
C5 covers the list editor (`:83`); C19 covers the layout editor.

## 1. Module and public surface

`static/js/layout-editor.js`, IIFE, `NB.layoutEditor`, wired from static
markup in `templates/index.html` (§7). Same lazy-deref discipline as the
table/list windows: callers write `NB.layoutEditor && NB.layoutEditor.open()`
inside handlers, so load order cannot break either side.

- `open(opts)` — opens for the whole note (no target; rows are the note's
  top-level blocks). `opts.from` is `"bar"` or `"menu"` (default) and only
  decides where Cancel/×/Esc return focus (§5). Returns `false` and creates
  no window when the window cannot open at all: `!overlayEl`, not hybrid
  (`NB.hybrid.isActive()`, `hybrid.js:578`), no write permission
  (`NB.auth.canWrite()`, `auth.js:243-246`; default-deny until `/api/auth`
  answers), no `#viewer-content`, no block rows (`no-blocks`, an empty
  note), or a source shape the permutation branch cannot safely write
  (`source-shape` — `sourceBlocks` null, a top-level `def` or zero-element
  `html` token, a token that does not parse to exactly one element, or aux
  drift; §2.1, §3.1). Empty caret placeholders, zero-byte blocks and
  unsaved edits are **not** refusals: they are tolerated (§2.1). The two
  entries carry the refusal in their disabled name and `title` (§6;
  `../ui/layout-editor.md` §1.2, §5.2). Idempotent: while the window is
  already open, `open()` focuses the current row (or Cancel when stale) and
  returns `true`; it never rebuilds the model, re-seeds history, or resets
  the scroll position. There is no blocked/read-only open for role reasons;
  those return `false` (hybrid is itself unreachable for a viewer:
  `hybrid.js:11700-11701` hides the WYSIWYG button).
- `entryReason()` — the **note-content** refusal: `""` when the note itself
  is openable (the write role and missing markup are entry-hiding /
  `open()` conditions, not reasons), else the sentence the entries show as a
  disabled reason: `The note has no blocks to reorder.` for `no-blocks`,
  `This note can't be reordered safely.` for `source-shape`, and `The note
  is not ready to edit.` for `not-active` (`../ui/layout-editor.md` §1.2). `syncEntry()` writes that state onto `#layout-editor-btn`
  (`aria-disabled`, `aria-label`, `title`). Hybrid calls `syncEntry()` at
  the end of `rebaseSession()` (so it runs after enter, every save, an
  external-change reload and an AI refresh, when the source shape and the
  live blocks are both settled) and from `onContentChange()`.
- `close(opts)` — Cancel semantics: discard the model, disconnect the
  observer, hide the overlay, `NB.dialog.close`, clear history. Idempotent.
  Focus return: `opts.from === "bar"` focuses `#layout-editor-btn` (an
  explicit focus — hybrid's edit-bar `mousedown` `preventDefault`
  (`hybrid.js:7470-7474`) means `NB.dialog`'s invoker is not the button);
  anything else focuses `#viewer-content` (§5).
- `isOpen()`, `isStale()` — mirrors `list-editor.js:2981` and
  `list-editor.js:2983`: stale is the read-only state caused by outside drift
  (§5). Refusal is not stale; there is no `isBlocked()`.
- `apply`, `cancel` — public names on the same functions exported as
  `_apply` / `_cancel` (the harness names; one function, two names).
- Model verbs (toolbar + test seams; all operate on the single focused row
  and return `boolean` = a change happened):
  - `moveRows(dir)` — `dir` is `"up"` or `"down"`.
  - `moveRowsToEdge(edge)` — `edge` is `"top"` or `"bottom"`.
  - `_moveBlock(from, before)` — the drag's model step: row id `from` moves
    before row id `before` (`null` = end). Returns `boolean`. Drag preview
    never mutates the model; release calls this once and captures one history
    step. A no-op (same slot) returns `false` and adds no step.
- Test seams, mirroring the list editor (`list-editor.js:3160-3210`):
  - `getState()` — the live model (§2).
  - `rebuildPlan()` — pure; returns
    `{ order: [rowIds], nodes: [row nodes], signature, changed }` and never
    mutates.
  - `_signature()` → `{ open, current }` (§5 no-op proof).
  - `_select(id)` — set the focused row directly (single-select; jsdom has no
    pointer).
  - `overlayEl()` → the overlay element.
  - `_undo()`, `_redo()` → the `NB.editWindow` promise/boolean; `_history()`
    → `{ mode: "stack", depth, index, canUndo, canRedo }`.
- History attaches once in `wire()` through `NB.editWindow.attach`
  (`edit-window.js:48-66`) in stack mode: `prefix: "layout-editor"`,
  **`isOpen: isOpen`** (without it the engine's document-level key listener
  defaults `isOpen` to `() => true` (`edit-window.js:64`) and swallows every
  note-level `Ctrl/Cmd+Z` after the module loads — the list-editor bug
  guard, `list-editor.js:3092`), `ownsKey: () => !drag`, and
  `enabled: () => !!state && !stale && !state.applying && !drag` (mirrors
  the list/table attach shape, `table-editor.js:2119-2128`). One verb = one
  history entry; no coalescing.

The module header states the two invariants that surprise: a no-op Apply
writes nothing (the order signature, not a `changed` flag), and Apply mutates
the live top-level nodes in place — no `innerHTML` rewrite on success, so node
identity, scroll, and the note's undo chain are preserved.
The window owns only `#layout-editor-overlay`; it never touches `NB.listEdit`,
`NB.tableEditor`, or the designer overlays, and `NB.dialog` inerts the rest
of the page while it is open.

## 2. Data model

Built in `open()` from the live note and the hybrid baseline. Rows are never
copied; no note DOM is touched from `open()` until `commitPlan()` at Apply.
The modal owns its own list DOM (`#ly-list`); the note nodes are
referenced by id only.

### 2.1 Row set and source pairing

**Rows are the live note blocks, not the saved baseline.** A row is one live
direct element child of `#viewer-content` except the two zero-byte artifacts
below. Empty caret placeholders and zero-byte blocks are **ignored**, never
refused, and never break the baseline:

| Top-level node | Row? | Rule |
| --- | --- | --- |
| `<p data-hybrid-caret="1">` that is empty (`isEmptyCaretParagraph`, `hybrid.js:1576-1578`; `chromeNodeKind` returns `CHROME_REMOVE`, `:1558-1560`) | **Never** | Transient caret placeholder. Not a row; not moved; ignored by the pairing and the candidate. A **changed** Apply removes it before moving rows (it writes no bytes); Cancel leaves it untouched. |
| Zero-byte empty `<p>` / `<div>` (`isZeroByteTopBlock`, `hybrid.js:9366-9375`) | **Never** | Browser Enter artifact; writes no bytes. Ignored like the caret placeholder; a changed Apply removes it; Cancel leaves it. |
| `.nb-rule` wrapper (`RULE_WRAPPER_CLASS`, `hybrid.js:272-273`) | **Yes — "Rule"** | It is the rendered `hr`; its inner `<hr>` is the content identity; fill/end/start spans are chrome (`chromeNodeKind` unwraps the wrapper, removes the fills, `hybrid.js:1552-1557`). A bare `<hr>` (if it ever sits at top level) is also a Rule row. |
| `.code-copy-btn`, `.hybrid-lang-pill`, hljs spans | **Never** | UI injected inside blocks, not top-level rows; `CHROME_NODE_SELECTOR` `hybrid.js:310`. |
| Plugin card / error box (`.mermaid-container`, `.wavedrom-container`, `.katex-container`, `.viz-container`, `.svg-container`, `.htmlpreview-card`, and their `*-error` boxes) | **Yes** | One row, labelled from `pluginBlockInfo` (`hybrid.js:1790-1805`) / the renderer registry (`NB.blocks.forElement`, `forLang`, `blocks.js:160-185`, `sourceOf` `:206-218`), never from rendered SVG/KaTeX/textContent. |
| `pre > code.language-X` for a registered fence | **Yes** | Plugin block in raw-fence form; same descriptor label path (`pluginBlockInfo`'s `PRE` branch, `hybrid.js:1796-1802`). |
| Unmarked `<div>` | **Yes — Paragraph** | Matches the serializer's unmarked-div-as-`p` rule (`hybrid.js:1741-1744`). |
| Everything else (`h1`–`h6`, `p`, `ul`, `ol`, `blockquote`, `table`, plain `pre`, raw-HTML element) | **Yes** | One row per top-level element. |

**Source pairing.** The baseline is the saved source (`sourceBlocks` from
`topLevelBlocks(sessionSource)`, `hybrid.js:1414`), not the live order. A row
is paired to a baseline element token by the same matcher the write path
uses (§3.2): unique keys pair by key; duplicate keys pair by node identity
from `blockHashes` when it is non-null (`blockHashes[i].el === node`), else
ambiguous; an unmatched live row is a new or edited block and carries no
token. The saved key of each element token is derived from its own raw bytes
by parsing the token raw with marked in a detached root, applying
`normalizeForComparison` + `normalizePluginForCompare`, and keying its single
element with the same key functions the render uses (`savedElementKey`/
`liveElementKey`, `hybrid.js:9376-9435`) — the exact path
`savedRenderSignature` takes. **Consequence:** the row count need not equal
the source token count. A caret placeholder, a zero-byte block, a just-added
block, a just-deleted block or an unsaved edit does not block the window; it
only means that row has no token (it is serialized on Apply) or that token
has no row (it is dropped on Apply), and the candidate is verified against
the intended live order before anything is written.

```js
row = {
  node,         // the live top-level element; moved by commitPlan, never copied
  id,           // integer in document order at open; WeakMap node -> id
  tokenIndex,   // matched sourceBlocks token index, or null (new/edited)
  savedKey,     // key of the token's saved block, or null
  openKey,      // changeKeyForElement(node) at open (stale + unchanged test)
  sourceRaw,    // sourceBlocks[tokenIndex].raw (diagnostic; exact saved bytes)
  plugin,       // { fence, source } | null from the descriptor registry
  kind,         // "heading"|"paragraph"|"list"|"quote"|"table"|"code"|
                // "rule"|"plugin"|"raw-html"|"figure"|"other"
  level,        // 1..6 for a heading, else 0
  typeLabel,    // the type-label table below
  summary,      // one-line summary text (§2.2)
  summaryEmpty, // true when the placeholder is shown (`is-empty`)
}
```

`NB.hybrid.layoutBaseline()` (§7) builds the rows and is the one gate for
both `open()` and the Apply preflight. It returns `{ ok: true, rows }` or
`{ ok: false, reason }`:

| Reason | Condition | Entry copy |
| --- | --- | --- |
| `not-active` | hybrid inactive (`NB.hybrid.isActive()` false), `#viewer-content` not `contenteditable="true"`, or the viewer path is empty/changed | `The note is not ready to edit.` |
| `no-blocks` | zero block rows (empty note, or only zero-byte artifacts) | `The note has no blocks to reorder.` |
| `source-shape` | `sourceBlocks` null, or any token is a `def` token (`hybrid.js:1436`), a zero-element or multi-element `html` token (`tokenElementCount !== 1`), or an element token whose raw does not parse to exactly one element; or `rootAuxCount() !== rootAuxBaseline`; or duplicate-key blocks exist whose pairing cannot be resolved by node identity (e.g. `blockHashes` null or stale — the window would otherwise open onto an Apply that can never pass) | `This note can't be reordered safely.` |

`blockHashes` being null is **not** a refusal reason: it only costs the
duplicate-key identity tie-break, and if the note actually contains
duplicate-key blocks with no identity the pairing is ambiguous (`source-shape`).
A non-`ok` result is the entry refusal, not a window state: `open()` returns `false` with no window, both entries are
disabled with the copy above, and nothing is written
(`../ui/layout-editor.md` §1.2, §5.2).

### 2.2 Type labels and summaries

The row renders `typeLabel` + one-line `summary`, exactly the two tables in
`../ui/layout-editor.md` §2.3–§2.4; both are assigned with `textContent`
only. Plugin labels map the registry descriptors (`mermaid.js:350` `"mermaid"`,
`katex.js:188` `"math"`, `htmlpreview.js:293` `"HTML preview"`; the other
three use their module names) to the display labels of that table; the
summary is the first non-empty line of the fence source via
`NB.blocks.sourceOf(desc, el)` (`blocks.js:206-218`), **never** rendered SVG,
KaTeX, WaveDrom or iframe text. Store the full collapsed summary (no
character cap — `../ui/layout-editor.md` §2.4/AC5 puts the full text in
`title`; CSS ellipsizes the display), strip the `\u200B` placeholder
(`hybrid.js:207`) and chrome nodes, and set `summaryEmpty` for the muted
placeholder rows of the UI table (`Empty heading`, `Empty paragraph`,
`No text`, `No source`, …).

### 2.3 Session state

```js
state = {
  rows,             // row objects in MODEL order (the target order)
  byId,             // id -> row
  focusId,          // the one selected/focused row (single-select)
  openOrder,        // [row ids] in document order at open
  openSignature,    // openOrder.join(",")
  stale,            // outside drift: read-only (only read-only state)
  applying,         // guard across commit + observer
  from,             // "bar" | "menu": where Cancel/×/Esc return focus (§5)
  observer,         // MutationObserver while open
  scrollTop,        // captured before commitPlan
}
```

- Ids are WeakMap integers assigned in document order at open. Ids, never
  node references, go in history snapshots (the engine compares strings,
  `edit-window.js:145`, and `sizeOf` counts strings, `:112-114`).
- The model order is `state.rows`; `openOrder` is captured once. The no-op
  signature is the id sequence: because ids are stable for the session, a
  move-down then move-up restores the exact id sequence and equals the opening
  signature. No `changed` flag exists.
- Invariants: rows are a permutation of the opening rows (no delete/insert);
  every `row.node` is a direct child of `#viewer-content` in the modal's
  live-order list until Apply; `label` is captured at open and never changes.

## 3. Write-back: the permutation branch

This is the core change. The existing save path has one job today: align
current top-level elements with baseline tokens by position, re-serialize
changed positions, and keep untouched raw tokens verbatim (`spliceSave`
`hybrid.js:1958-2032`; `structuralSplice` `hybrid.js:2064-2203`). A
permutation breaks its premise: block 0's source would be written into block
1's slot, canonicalizing every block (`*` bullets, setext headings, indented
code, reference-style links) and risking a merge through a single-newline
separator. The new branch is separate and is the **only** path allowed to
write a reordered document.

### 3.1 Baseline shape and candidate assembly

The branch gates on **source shape**, never on the live DOM matching the
baseline in order or count. `isReorderableSource()` (the same check
`layoutBaseline()` uses, §2.1) requires:

- `active`; `sourceBlocks` non-null; `rootAuxCount() === rootAuxBaseline`
  (the aux guard `spliceSave` already starts with, `hybrid.js:1962-1963`).
- Every `sourceBlocks` token is either an element token with
  `tokenElementCount === 1`, or a `space` token. **Any `def` token (link
  reference definition) or zero-element `html` token (HTML comment) makes the
  note non-reorderable**, as does a multi-element raw-HTML token
  (`hybrid.js:1888-1901`) — `source-shape`. The branch never guesses where a
  definition/comment should travel and never drops it. (Definitions inside a
  block's own raw are part of that block's bytes and travel with it; this
  rule is about top-level zero-element tokens.)
- **`blockHashes` may be null and the live order/count may differ.** A save
  taken while an empty caret block was present leaves `blockHashes` null; a
  reorder must still write then. `blockHashes`, when non-null, is used only
  as the node-identity tie-break for duplicate keys.

The baseline is split once:

- For every baseline element token `i`: `core_i` = its `raw` with the
  trailing newline run stripped (`/\n+$/`), `tail_i` = that run, and
  `savedKey_i` = the key of the block that raw parses to (marked parse in a
  detached root, `normalizeForComparison` + `normalizePluginForCompare`,
  keyed like the render — §2.1). `core_i` is the block's exact content
  bytes — bullets, setext underline, indented code, link labels, HTML, fence
  info all untouched.
- `leadingGap` = exact concatenation of `sourceBlocks` before the first
  element token (all `space` tokens). `eofSuffix` = the `tail` of the last
  baseline element token + the raw of every token after it (kept even when
  that last block is deleted, so the file's EOF shape does not change).
  Concatenating `leadingGap`, the `core_i` in baseline order and `eofSuffix`
  reproduces `sessionSource` byte-for-byte.
- Internal gaps and internal trailing newline runs are separators, not block
  content; they are recomputed for the new adjacency.

`permutationCandidate(orderedEls)` for the ordered **filtered** live blocks
(zero-byte and caret-placeholder blocks removed — they serialize to nothing):

1. Match the filtered live elements to baseline tokens with `matchBlocks`
   (§3.2), keyed by `savedKey_i` / `changeKeyForElement(el)`.
2. For each live element in order:
   - If matched to baseline `i` **and** its current key equals `savedKey_i`
     (unchanged) → emit `core_i` verbatim.
   - Otherwise (edited, moved-and-edited, or new) → emit
     `serializeEditedElement(el).replace(BLANK_LINE_TRIM_RE, "")` (the same
     one-block serializer the splice path uses, `hybrid.js:1356-1368`) — the
     **current** live content is what gets written, never the stale baseline
     text.
3. Join the emitted pieces with **one blank line** (`SEGMENT_SEPARATOR =
   "\n\n"`, `hybrid.js:203`). This is the separator-safety rule: a blank line
   is the only separator that cannot merge paragraph↔list, paragraph↔setext
   underline, paragraph↔blockquote/table/raw-HTML in CommonMark/GFM. The
   join is uniform for every adjacency, so a moved block's bytes never sit
   next to a neighbour with a mergeable single newline.
4. Prefix `leadingGap`, suffix `eofSuffix`. The saved file's leading whitespace
   and EOF shape (final newline or not, trailing blank-line run) match the
   baseline source exactly, regardless of which block lands first or last.
   A block's own trailing newline run is a separator, not part of `core_i`,
   so moving a block from the middle to EOF does not add a final newline the
   file never had.

**Verification before accepting the candidate (never skip):**

```js
const intended = orderedEls
  .filter((el) => !isZeroByteTopBlock(el) && !isEmptyCaretBlock(el))
  .map(liveElementKey);                  // key order of the intended live DOM
const check = verifySavedRender(md, intended);  // hybrid.js:9415
if (!check.match) return { ok: false, reason: "render-mismatch" };
```

`verifySavedRender` parses the candidate with marked, applies
`normalizeForComparison` + `normalizePluginForCompare`, and keys each element
like the live DOM (`savedRenderSignature`, `hybrid.js:9400-9408`); a merge or
split shows up as a length/key mismatch. `check.match` plus the construction
of `leadingGap`/`eofSuffix` is the whole guarantee: unchanged blocks keep
bytes, edited blocks write their live text, no two blocks merge on reload,
and the reloaded render equals the intended order.

**Refusal instead of fallback.** If the candidate fails verification or the
source is not reorderable, the permutation branch returns a refusal. It
does **not** return `null` into `domToMarkdown()`'s whole-DOM fallback
(`hybrid.js:1382-1385`): the modal's Apply preflight refuses before any DOM
move; and if any later serialize detects a permutation whose candidate cannot
be verified, `domToMarkdown()` raises a typed `TopLevelReorderError`. Every
explicit save/exit caller treats it as a failed serialize and routes it to
`handleSerializeFailure()` (`hybrid.js:10801-10811`), which opens the body
dialog `#edit-exit-dialog` (`static/js/edit-exit-dialog.js`, `NB.editExitDialog`)
in its `failure` mode: the refusal reason (e.g. `Top-level reorder refused: …`)
is shown, Save is unavailable, and the user gets Discard and revert or Keep
editing. Mechanism: [hybrid-editing.md](hybrid-editing.md) §5.6.1; surface and
copy: [`../ui/edit-exit-dialog.md`](../ui/edit-exit-dialog.md).

Discard and revert runs `discardAndExit()` (`hybrid.js:10758-10795`) with no
serialization and no POST: it cancels pending timers, awaits an in-flight
autosave, GETs the current file bytes (falling back to the viewer's cached
`savedContent`, then the session baseline), closes the table editor, sets the
viewer baseline without a watcher self-save window, clears the exit render
notice, and calls `exit(false)`. Autosaved edits remain; only unsaved edits
are discarded. Keep editing closes the dialog and returns focus and the saved
caret range to `#viewer-content`, so the Ctrl/Cmd+Z the copy names is live
(hybrid's undo listener is the note's keydown, `hybrid.js:10182`).

| Caller that routes the throw | Site |
| --- | --- |
| `save()` (`onSave` at `:10813-10821`) | `hybrid.js:10852` |
| Close/Done `closeSession()` | `:10913`, `:10942` |
| `exit()` save path | `:10241` |
| mode change `exitForModeChange()` | `:10978`, `:11004` |
| `commitForTabSwitch()` | `:11039-11040` |

Two invariants the dialog depends on ([hybrid-editing.md](hybrid-editing.md)
§5.6.1):

- **Autosave suspension.** While the failure dialog is open,
  `autosaveSuspended` is true: `armAutosave()` (`hybrid.js:9466`) and
  `flushAutosave()` (`:9479`) return at their first guard, so no autosave fires
  while the dialog waits and **no `doSave` starts between the throw and the
  answer**. Without it an autosave would write the poisoned DOM's bytes and
  `discardAndExit()` would then GET back whatever landed.
- **Single flight.** `exitFlow` is held from the flow's entry until it finishes,
  so a second Close, Save, mode switch, tab switch or `revert()` returns its
  declined value without serializing, POSTing or opening a second dialog.

`flushAutosave()` (`hybrid.js:9477-9518`) warns, leaves dirty, does not re-arm
a timer, and shows one toast `Autosave paused — this change can't be saved. Use
Revert to discard it.` (`:9433-9434`, `:9488-9491`) per poisoned state; the debug pane
shows `⚠ Serialization failed: ...`. `rebaseSession` runs only when the live DOM
and the source it is handed describe the same document, so it never raises. No
POST and no canonicalized write can happen from a refused reorder.

### 3.2 Detection and matching (identity tie-break, ambiguity refuses)

`spliceSave` calls the permutation branch first, after its aux guard and only
when `isReorderableSource()` is true, before the count branch at
`hybrid.js:1969`:

```js
const perm = permutationCandidate(topLevelElements());
if (perm.status === "reorder") {
  if (!perm.ok) throw new TopLevelReorderError(perm.reason);
  return perm.markdown;
}
// existing: count-change -> structuralSplice; same-count position loop
```

`matchBlocks(baseEntries, curEls)` — each baseline entry is
`{ key: savedKey_i, el: blockHashes[i].el or null }`:

1. Group keys present exactly once on each side: pair by key.
2. For duplicate keys, pair by **node identity** when `blockHashes` is
   non-null (`baseEls[i] === curEls[j]`; the same tie-break `structuralSplice`
   uses at `hybrid.js:2082-2084`). If a duplicate-key group cannot be resolved
   uniquely by identity (for example after an `innerHTML` restore, where every
   node is new, or when `blockHashes` is null), the whole permutation is
   **ambiguous → refuse** (`reason: "duplicate-ambiguous"`).
3. A live element that shares a node with an unmatched baseline element
   (possible only when `blockHashes` is non-null) is that block with an edit:
   its token index still counts for `moved`, and the element is serialized
   because its current key differs from `savedKey_i`.
4. Unmatched baseline tokens are deletions; unmatched live elements are
   new/edited blocks (serialized).

`moved` is true when the sequence of paired baseline indices, in current
order, has an inversion (not strictly increasing). If `moved` is false, the
branch returns `{ status: "none" }` and **all existing behavior is
unchanged**: the same-count position loop and `structuralSplice` run exactly
as today for typing, block add/delete, and non-reorder structural edits.
Count-change + reorder also goes through this branch (general permutation)
rather than `structuralSplice`; a pure insert/delete keeps the old path.

Why this covers undo/redo, unsaved edits and order+edit:

- **Undo/redo via `innerHTML`** (`restoreSnapshot`, `hybrid.js:8336`): node
  identity is gone, but keys survive. Unique keys match by key and each
  unchanged block emits its `core_i`; a changed block is serialized. If the
  baseline has duplicate keys, identity is unavailable and the match refuses
  rather than pairing the wrong twin.
- **Unsaved edit, new block or deleted block before Apply**: an edited or new
  live block is unmatched and serialized with its live content; a deleted
  baseline token has no live element and is dropped; the unchanged neighbours
  still match by key and keep their bytes; `moved` is read from the paired
  indices; the candidate verifies against the intended live order. A caret
  placeholder or zero-byte block is filtered out of the candidate and the
  intended signature; Apply removes those nodes before moving rows.
- **Order change plus content edit**: the edited block serializes; its
  unchanged neighbours keep their bytes; `moved` detects the permutation from
  the paired sequence (with `blockHashes` the edited block's node identity
  supplies its token index; see below); verification matches the intended
  live order.

**When is it a reorder?** `moved` is true when the sequence of paired
baseline indices has an inversion, **or** when `blockHashes` is null and the
filtered live key sequence differs from the baseline token key sequence
positionally (an edited or new block cannot be proven order-preserving
without identity; sending that case to the candidate path preserves untouched
bytes where the old path would have canonicalized). Before any matching runs,
if the filtered live keys equal the baseline token keys at every position
(same length), the branch returns `{ status: "none" }` — a non-reorder save
with duplicate-key blocks (for example after an `innerHTML` undo/redo) falls
through to the existing paths and never throws. Ambiguity refuses only when
a reorder is actually detected; a non-reorder duplicate edit keeps the old
behavior.

### 3.3 What the existing paths keep doing

- `spliceSave`'s same-count, same-order loop (`hybrid.js:1972-2032`) is
  unchanged for every non-reorder edit.
- `structuralSplice` (`hybrid.js:2064-2203`) is unchanged for every
  non-reorder count change.
- `domToMarkdown`'s whole-DOM fallback (`hybrid.js:1382-1385`) still exists
  for non-reorder cases where alignment is unavailable; a layout reorder can
  never reach it because the entry refuses a non-reorderable source shape and
  Apply preflight re-verifies before moving any node.

## 4. Verbs, drag, and modal UI (brief)

The modal is the shared edit-window shell; the body is a single-select list
(`.ly-body > .ly-scroll > #ly-list.ly-list`, `role="listbox"
aria-label="Top-level blocks"`; rows `role="option"`, `.ly-row`, roving
tabindex, `aria-selected` on the current row, `aria-posinset`/`aria-setsize`
rewritten on every order change). The exact classes, ids, geometry and copy
are `../ui/layout-editor.md`'s; this section is the mechanism summary. No
multi-select, no indent/outdent, no delete/insert. A heading row is just its
heading block; moving it leaves every following block in place (no section
grouping).

- **Selection/focus.** One current row. `open()` focuses the first row
  (`initialFocus` for `NB.dialog.open`). Click, `↑`/`↓` and `Home`/`End`
  change the current row; a verb acts on it and keeps it focused at its new
  position.
- **Toolbar** in the bar's caller slot (`#ly-toolbar`, `.edit-bar-toolbar`
  with one `.edit-bar-group`, matching `#le-toolbar`): Move group with
  `#ly-move-up`, `#ly-move-down`, `#ly-move-top`, `#ly-move-bottom`. Disabled
  at boundaries with the exact reasons `../ui/layout-editor.md` §3.3 fixes
  (`aria-disabled`, still focusable); the history pair is the shell macro's
  pinned pair. The footer is `edit_footer("layout-editor", "ly-footer",
  "ly-status", hint="Esc cancels")`: status / hint / Cancel / Apply.
- **Keyboard.** Plain Up/Down/Home/End moves the current row (listbox);
  `Alt+↑`/`Alt+↓` and `Alt+Shift+↑`/`Alt+Shift+↓` are the move chords from
  anywhere in the window; `Ctrl+Z`/`Ctrl+Shift+Z`/`Ctrl+Y` are owned by the
  shared history engine when the window is not stale and not dragging; those
  chords are also the toolbar buttons' access keys. Esc cancels a live drag,
  else closes the window; Enter never applies (the shell's convention).
- **Drag.** Pointer Events with `setPointerCapture` on `.ly-scroll`, never
  HTML5 DnD (the `list-edit.js`/`table-edit.js` precedent). The
  `pointermove`/`pointerup`/`pointercancel`/`lostpointercapture` listeners
  are attached to **the same element** that holds the capture (`.ly-scroll`,
  the persistent ancestor), never to `#ly-list` (capture retargets events to
  the capture element; `list-editor.js:2525`, `:3117-3120`). Only a press on
  `.ly-grip` starts a drag; 4 px of travel (`DRAG_THRESHOLD`) dims the row,
  shows `.ly-proxy` and `.ly-drop-line` in the modal body (never in the note
  DOM); the pointer's Y against the midpoint of each remaining row resolves
  the insertion index; auto-scroll runs within 24 px of the scroller edges.
  Pointerup calls `_moveBlock(from, before)` once, repaints, and captures one
  history step. Esc, `Ctrl/Cmd+Z`, `pointercancel` or `lostpointercapture`
  drops the drag with no model change and no history step. Touch
  (`pointerType === "touch"`) never drags; the Move buttons are the phone and
  keyboard path.
- **Row markup** carries a grip cell (`.ly-grip`, `aria-hidden`), the
  block-type label (`.ly-type`, `--text-sm` `--text-muted`), and the
  one-line summary (`.ly-summary`, ellipsized, `title` = the full summary;
  `is-empty` when the muted placeholder is shown); the row is not
  contenteditable, contains no interactive descendant, and never contains a
  clone of the note node.

## 5. Apply, Cancel, stale, invalidation

```
apply():
  1  if (!state) return;
  2  if (state.stale) return;
  3  // liveness: the filtered live block sequence is the open row-node
     // sequence and every row's change key still equals row.openKey;
     // layoutBaseline() is ok with the same source pairing.
     if (!isLive(state)) { goStale(); return; }
  4  plan = rebuildPlan();                       // pure; order, nodes, signature
  5  if (plan.signature === state.openSignature)
       return close({ focusViewer: true });       // no-op: nothing written
  6  pre = NB.hybrid.layoutPreflight(plan.nodes); // pure candidate + verify
     if (!pre.ok) {
       setStatus("Could not apply — the note was not changed");
       return;                                    // stay open, nothing moved
     }
  7  NB.hybrid.clearSelection();                 // hybrid.js:10478
  8  NB.hybrid.flushPendingSnapshot();           // hybrid.js:10415
  9  savedHtml = viewerContentEl.innerHTML;      // rollback only
  10 savedScroll = viewerScrollEl.scrollTop;
  11 state.applying = true;
     try {
       commitPlan(plan);                         // drop caret/zero-byte nodes,
                                                 // move existing row nodes only
       if (NB.reassignHeadingIds) NB.reassignHeadingIds(viewerContentEl);
       NB.hybrid.onContentChange();              // hybrid.js:8235
       if (NB.outline) {
         NB.outline.build(viewerContentEl);
         if (viewerScrollEl) NB.outline.startWatching(viewerScrollEl);
       }
       if (viewerScrollEl) viewerScrollEl.scrollTop = savedScroll;
     } catch {
       viewerContentEl.innerHTML = savedHtml;    // rollback replaces nodes
       if (NB.reassignHeadingIds) NB.reassignHeadingIds(viewerContentEl);
       if (NB.outline) NB.outline.build(viewerContentEl);
       state.applying = false;
       goStale();                                // stale: read-only, Cancel
       return;
     }
     state.applying = false;
  12 focusTarget = currentRowNode(plan);         // the moved current block
  13 close({ focusViewer: true });
     if (viewerScrollEl) viewerScrollEl.scrollTop = savedScroll;
     if (!focusAfterApply(focusTarget)) viewerContentEl.focus();
```

- **Ordering is load-bearing**: `clearSelection` and `flushPendingSnapshot`
  strictly before the first move (steps 7–8), `onContentChange` strictly
  after the move and the heading-id reassign (step 11), so the pre-Apply
  state is its own note undo step and the post-Apply DOM is the one debounced
  snapshot. `flushPendingSnapshot` commits any pending typing snapshot before
  the move; `onContentChange` schedules the post-move snapshot. Note-level
  `undo()` flushes the pending timer first (`hybrid.js:8393-8400`), so one
  Ctrl+Z reverts the whole Apply as one step. No extra `pushSnapshot` — the
  ordering is `table-editor.js:1984-1991` / `list-editor.js:2874-2886`.
- **No innerHTML rewrite on success.** `commitPlan` first removes empty caret
  placeholders and zero-byte top-level `<p>`/`<div>` nodes (they hold no
  content and write no bytes; a Cancel never removes them), then moves the
  existing row nodes in place (`viewerContentEl.insertBefore(node, marker)`
  in target order, then removes the temporary marker). It never clones or
  replaces a block, so node identity, `data-hybrid-*` markers, event wiring,
  plugin containers and authored attributes survive. `savedHtml` is a
  rollback buffer only; the rollback path replaces nodes and therefore goes
  stale (the window cannot remain over detached nodes).
- **Scroll.** `#viewer-scroll`'s `scrollTop` is captured before the move and
  restored after the outline update and close (`dialog.js`'s focus uses
  `preventScroll`, `dialog.js:21-24`).
- **Focus return.** `open()` passes `fallbackFocus: viewerContentEl` to
  `NB.dialog.open(overlayEl, { initialFocus: firstRow, fallbackFocus:
  viewerContentEl })` (the `list-editor.js:2933` shape). `commitPlan`
  records the moved current row's node before the move; after close,
  `focusAfterApply(node)` calls the newly exported
  `NB.hybrid.focusBlockStart(node)` (`hybrid.js:10960-10968`) when the
  block can hold a caret (not a rule/table/image/figure/plugin card), else
  returns false and `#viewer-content` takes focus. After Apply this keeps
  note-level Ctrl+Z reachable.
- **Cancel** discards the model, disconnects the observer, hides the overlay,
  calls `NB.dialog.close(overlayEl)` and clears history. It writes nothing
  even when the note changed under it. Focus return uses `state.from`:
  `"bar"` focuses `#layout-editor-btn` explicitly (hybrid's edit-bar
  `mousedown` `preventDefault`, `hybrid.js:7470-7474`, means `NB.dialog`'s
  invoker is not the button); `"menu"` focuses `#viewer-content`. A stale
  Cancel focuses the first block of the re-rendered content, else
  `#viewer-content`; never a dead row node.
- **No-op Apply.** The opening signature is `openOrder.join(",")`. Every
  verb changes the id sequence; move-down then move-up restores it. A
  reorder of a single row (1 row) or a move with no effect is refused by the
  verb and adds no history. When signatures are equal, Apply closes without
  `clearSelection`, `flushPendingSnapshot`, mutation, `onContentChange`, or a
  history entry — no POST and no note undo step.

### Stale — the one read-only state (three channels)

External changes, tab switches, and async plugin renderers can replace the
top-level nodes while the window is open. `hybrid:rerendered` is emitted only
by `renderMarkdown` (`hybrid.js:2419`); the exit/tab-switch path re-renders
through `viewer.activate` (`hybrid.js:9258-9259`) and emits only
`hybrid:exited` (`:9270`); the async renderers replace their top-level node
with `pre.replaceWith(container)` (`mermaid.js:223/262`, `katex.js:135/156`,
`wavedrom.js:177/195`, `viz.js:130/148`, `svg.js:86/101`,
`htmlpreview.js:265`) and emit no event.

- **(a) MutationObserver** on `#viewer-content` with `{ childList: true }`
  while the window is open. Any direct-child list change (async renderer
  replacement, a stray external render, a node added/removed) runs the
  liveness check; drift → `goStale()`. The observer is disconnected on close
  and ignores its own commit via `state.applying`.
- **(b) Existing events**: subscribe to `hybrid:rerendered` and
  `hybrid:exited` (the pair `list-editor.js:3149-3158` uses). On
  `hybrid:rerendered`: if open and liveness fails → `goStale()`. On
  `hybrid:exited`: **close clean** — the same close the list editor does
  (`list-editor.js:3152-3155`: hide, `NB.dialog.close`, no write) and focus
  `#viewer-content`; hybrid is gone, so stale/read-only would leave a dead
  modal open.
- **(c) Liveness guard** (`isLive(state)`) at open, before every verb, on
  drag start, and at Apply step 3: the **filtered** live top-level block
  sequence (non-chrome rows; §2.1) is the same node sequence as the rows
  captured at open — no node detached, replaced, added or removed — each
  row's current `changeKeyForElement(node)` equals `row.openKey`, and
  `NB.hybrid.layoutBaseline()` still reports `ok`. **`tokenIndex`/`savedKey`
  are not compared**: an autosave that completes while the window is open
  re-seats the source baseline (an edited row gains a token) without the
  note having changed underneath the window; the window's Apply preflight
  re-derives from the current source anyway. Any failure turns the window
  read-only stale (or refuses the verb); the module never mutates a detached
  node. The key check catches a
  change inside a row that kept its node and the observer's childList
  channel would miss (e.g. an async renderer mutating inside a plugin
  container; for plugin blocks the key is the fence source, so a renderer
  swapping its own node is caught by the identity check rather than a false
  key change).

`goStale()` mirrors `list-editor.js:2831-2847`: keep the rows drawn, show
the notice strip, `aria-readonly="true"` on the list, `aria-disabled` on
every verb, kill history, disable and keep visible the Apply button, focus
Cancel, and write
`This note changed outside the window. Nothing was applied.` The notice
strip is static text with no `role`; the footer status is the only live
region (`templates/_edit_window.html:51-54`).

### Heading ids and outline

`viewer.js` assigns heading ids in document order with `-2`/`-3` dedupe and a
`reservedIds` set for shell ids (`viewer.js:143-153`, `:155-173`, `:178-226`).
`assignedHeadings` (`:153`), `processedIds` (`:152`), `renamedRawIds`
(`:151`) and `authoredIds` (`:150`) are Weak collections; `resetHeadingIds`
only resets `seenIds`/`reservedIds`, so re-running `assignHeadingId` is
blocked by `assignedHeadings.has(h)` (`:219`). After moving top-level blocks,
the heading ids would still reflect the old document order and the outline
would be in the old order.

**Add `NB.reassignHeadingIds(root)` in `viewer.js`** (export near
`viewer.js:411-416`, alongside `resetHeadingIds`/`dedupeRawIds`/
`assignHeadingId`). It recomputes raw-id dedupe and heading slugs in the
**new document order** while preserving authored ids on `data-nb-id`:

0. **Scope the walk to note-content elements, skipping rendered plugin
   output.** A fresh render runs `dedupeRawIds(viewerContentEl)` *before*
   `NB.blocks.renderAll(viewerContentEl)` (`viewer.js:467`, `:503-504`), so
   renderer-owned ids inside `.mermaid-container`/`.katex-container`/SVG/
   live-HTML output are never touched. `reassignHeadingIds` must reproduce
   that: skip every descendant of a rendered plugin card or error box (the
   registry selectors `NB.blocks.forElement`/`selectorFor` cover,
   `blocks.js:176-192`) in both the snapshot and both passes, and never
   attach `data-nb-id` inside one.
1. Snapshot authored ids from the scoped live DOM before touching markers:
   for every element with `data-nb-id`, its authored id is that attribute;
   for every non-minted element with an `id` (a heading is minted when
   `HEADING_TAG_RE` and it has `data-nb-slug` with no `data-nb-id`), its
   authored id is `el.id`. Clear viewer markers: set `el.id = authored` and
   remove `data-nb-id` where present; remove `data-nb-slug` and the
   viewer-minted `id` from headings without an authored id.
2. Reset per-render module state: replace the `let` WeakMap/WeakSets
   (`authoredIds`, `renamedRawIds`, `processedIds`, `assignedHeadings`) with
   fresh collections, and reset `seenIds`/`reservedIds` by re-reserving
   **every `[id]` outside `root`**, exactly as `resetHeadingIds` does. The
   hidden edit-window overlays are static DOM and are reserved on a fresh
   render too; excluding them would hand a heading `layout-editor-title` (or
   `ly-list`, …), duplicating a document id and diverging from the id the
   next reload mints. The reassigned ids must equal a fresh render's ids.
3. Run the same two passes as a fresh render, in document order, scoped as
   in step 0: `dedupeRawIds(root)` then `assignHeadingId(h)` for every
   `h1`–`h6` in `root` (`viewer.js:467-470`, `hybrid.js:2375-2382`). The raw
   pass keeps an authored id in `data-nb-id` when it must rename for a
   collision; the heading pass preserves `authoredIds.get(h)` on
   `data-nb-id` (`viewer.js:221-223`) and keeps the base slug on
   `data-nb-slug` (`:225`), so `headingForSlug` (`:234-245`) and
   serialization restore (`stripHybridChrome`, `hybrid.js:842-857`) behave
   as after a fresh render. These markers are chrome to the hybrid change
   keys (`isChromeAttr`, `hybrid.js:1520-1541`), so re-running the pass
   cannot make the next save see a false edit.

Call it **after the DOM move and before `onContentChange`** (Apply step 11).
Then rebuild the outline: `NB.outline.build(viewerContentEl)` re-queries
headings in new order and rebuilds the list (`outline.js:16-24`) but does
**not** bind scroll watching. `startWatching(viewerScrollEl)` stops the
previous listeners, binds scroll/resize and calls `computeActive()`
(`outline.js:205-219`), and is idempotent; call it after `build` as well (the
viewer render does the same pair at `viewer.js:519-521`). The `outline`
module is `NB.outline` (`outline.js:221-225`).

### History

`NB.editWindow.attach` stack mode; snapshot is a JSON string:

```js
JSON.stringify({ order: state.rows.map(r => r.id), focus: state.focusId })
```

No content is in the snapshot (the modal never edits block content); rows
are restored by id from `byId`. Every committed verb and every drag drop
captures kind `"structural"` after the model mutation; a refused verb/no-op
drop/collapsed selection change captures nothing; no coalescing. Undo/redo
restores order and focus, repaints, and never captures itself. History is
modal-local; Apply remains one note-level step. The attach passes
`isOpen: isOpen` (without it the engine's document chord listener defaults
to always-open, `edit-window.js:64`, and steals every note-level
Ctrl/Cmd+Z); `ownsKey: () => !drag`; `enabled: () => !!state && !stale &&
!state.applying && !drag`.

## 6. Entry points

### 6.1 Hybrid context menu

Add one top-level descriptor in `buildItems(e)` (`hybrid.js:11333`) after the
Edit-table push (`hybrid.js:11400-11407`) or immediately beside Edit list:

```js
if (viewerContentEl.contains(e && e.target) &&
    (!NB.auth || !NB.auth.canWrite || NB.auth.canWrite())) {
  const reason = NB.layoutEditor ? NB.layoutEditor.entryReason() : "";
  items.push({ label: "Edit layout…", disabled: !!reason, title: reason || undefined,
    handler: () => NB.layoutEditor && NB.layoutEditor.open({ from: "menu" }) });
}
```

It takes no target: the modal edits the whole note's top-level blocks. The
item is pushed with `disabled: !!reason, title: reason` when
`NB.layoutEditor.entryReason()` is non-empty (an empty note or a
non-reorderable baseline), so an unusable note explains itself on the menu
item instead of opening a dead window; activating it opens nothing. This is
the path that works on desktop when the app owns the app menu; it is **not**
sufficient alone because `viewerContentEl`'s `contextmenu` handler only opens
the app menu when `appOwnsSpellcheck()` is true or the target is structural
(`hybrid.js:11647-11663`). On the phone and with spellcheck off, prose
right-click shows the browser menu, so §6.2 is the mandatory phone/fallback
entry.

### 6.2 Edit-bar button

In `templates/index.html`'s `#edit-bar` `.eb-actions` (`index.html:526-531`),
as its **first child** before `#preview-btn`, add a static button that is
**`hidden` initially**:

```html
<button id="layout-editor-btn" class="eb" type="button" data-act="layout"
        aria-label="Edit layout" title="Edit layout" hidden>
  <svg class="icon" aria-hidden="true" focusable="false"><use href="#nb-icon-layout"/></svg>
</button>
```

A new sprite symbol `#nb-icon-layout` (16 grid, 1.5 stroke, `currentColor`)
is added after `#nb-icon-split` (`templates/index.html:298-302`); its exact
path is `../ui/layout-editor.md` §10.2 step 9.

Why it must be hidden in source/preview: in source mode the bar is visible
(`editbar.js:1167-1168`, `viewer.js:979`) and `editbar.js`'s click handler
looks up `actions[act]` (`editbar.js:1216-1232`); there is intentionally
**no** `"layout"` action in `editbar.js`'s CM6 action table, so a stray click
can never route to CodeMirror. `.eb-actions` children are not part of
`extraNodes` (`editbar.js:40-44` captures `.eb-extra` and `.eb-list` only),
so `reflowOverflow` (`:209-253`) never moves the button into More, and the
actions cluster stays pinned at the right on desktop and sticky at the left
on the phone (`style.css:8854-8865`; 44 px `.eb` on the phone,
`:8844-8850`) — the phone path and the no-context-menu path in one place.

The button is shown/hidden by hybrid only: `hybrid.js` caches
`layoutBtn = document.getElementById("layout-editor-btn")` beside `debugBtn`
(`hybrid.js:48`), sets `layoutBtn.hidden = false` in `enter()` next to
`debugBtn.hidden = false` (`:9038-9044`), and sets `layoutBtn.hidden = true`
in `exit()` (`:9137-9138`). `updateButtonVisibility()` (`hybrid.js:11696-11701`)
keeps it hidden whenever `canWrite` turns false. When the note is empty or
its source shape is not reorderable, `syncEntry()` leaves the button visible
but `aria-disabled="true"` with `aria-label` = `Edit layout. ` + reason and
`title` = `Edit layout — ` + reason (the entry refusal, §1). `syncEntry()`
runs at the **end of `rebaseSession()`** (which `enter()` calls after its
normalization at `hybrid.js:9097`, every save calls through `doSave`'s
baseline assignment, the external-change handler after
`rebaseSession(fresh.content)` at `hybrid.js:11787`, and the AI refresh at
`:11806`) and from `onContentChange()`. Calling it earlier in `enter()` would
read the previous/null baseline; calling it after a rebase is what makes a
re-render or a save update the disabled reason.

Hybrid claims the act in `EDIT_BAR_HYBRID_ACTS` (`hybrid.js:7439-7451`) by
adding `"layout"`, and handles it in the `onEditBarClick` switch
(`hybrid.js:7526` onward):

```js
case "layout":
  if (NB.layoutEditor) NB.layoutEditor.open({ from: "bar" });
  break;
```

The capture listener is installed only in hybrid `enter()` (`hybrid.js:9123`)
and removed in `exit()` (`:9185`), so source/preview mode has neither a
visible button nor a hybrid claim. `NB.auth.canWrite()` is already implied by
hybrid being reachable (`hybrid.js:11700-11701`), and `open()` re-checks it
as the belt.

## 7. Integration edits, in order

1. **New `static/js/layout-editor.js`** (§1–§6). No other file's behavior
   changes because of it: callers deref lazily.
2. **`static/js/viewer.js`** — heading reassignment:
   - Change the four per-render node-tracking declarations
     `authoredIds`/`renamedRawIds`/`processedIds`/`assignedHeadings`
     (`viewer.js:150-153`) from `const` to `let` (or give the module a reset
     helper) so `reassignHeadingIds` can replace them; add
     `reassignHeadingIds(root)` that **skips rendered plugin containers and
     error boxes** (step 0, §5), snapshots authored ids, clears viewer
     markers, resets tracking, reserves shell ids **excluding
     `.settings-overlay` subtrees**, and runs `dedupeRawIds` → `assignHeadingId`
     in new document order.
   - Export `NB.reassignHeadingIds = reassignHeadingIds` beside
     `NB.assignHeadingId` (`viewer.js:411-416`). Existing `render()` behavior
     is unchanged.
3. **`static/js/hybrid.js`** — write path, menu, edit-bar, exports:
   - Add the permutation machinery (`isReorderableSource`,
     `savedBlockKey` from a token raw, `matchBlocks`, `permutationCandidate`,
     `layoutBaseline`, `layoutPreflight`, `TopLevelReorderError`) and call
     the candidate from `spliceSave` at `hybrid.js:1962-1971`, before the
     count branch; it gates only on `isReorderableSource()` (never on
     `blockHashes` being non-null or the live order matching the baseline)
     and returns `"none"` to leave every existing path unchanged (§3).
   - Export the preflight seams in the `NB.hybrid` object (`hybrid.js:11813`):
     `layoutBaseline`, `layoutPreflight` (the module and tests call these; the
     save path calls the same internal functions, so preflight and write
     cannot drift). `clearSelection`, `onContentChange`,
     `flushPendingSnapshot` are already exported (`:11869-11871`); do not
     duplicate them.
   - Add `"layout"` to `EDIT_BAR_HYBRID_ACTS` (`:7439-7451`), add the case in
     `onEditBarClick` (`:7526`), cache `layoutBtn`
     (`document.getElementById("layout-editor-btn")`) (`:48`), show it in
     `enter()` beside `debugBtn.hidden = false` (`:9038-9044`), hide it in
     `exit()` (`:9137-9138`), and extend `updateButtonVisibility()`
     (`:11696-11701`) so the button also hides when `canWrite` goes false.
     Call `NB.layoutEditor.syncEntry()` at the end of `rebaseSession()` and
     from `onContentChange()` so its disabled reason is computed after the
     baseline exists and stays current. Add `focusBlockStart` to the
     `NB.hybrid` export object (`hybrid.js:11813`) for the Apply caret.
   - Add the **"Edit layout…"** item in `buildItems(e)` after the Edit-table
     push (`:11400-11407`), for any right-click inside `viewerContentEl`
     with `canWrite`; carry `disabled`/`title` from
     `NB.layoutEditor.entryReason()` (§6.1).
   - Export `layoutBaseline` and `layoutPreflight`; export `entryReason`/
     `syncEntry` from `NB.layoutEditor` (§1).
   - No event edits: `hybrid:rerendered` (`:2419`) and `hybrid:exited`
     (`:9270`) already exist; async renderers are covered by the observer.
4. **`static/js/editbar.js`** — **no edit**. The button is a static child of
   `.eb-actions` before `editbar.js` boots; `.eb-actions` children are not
   overflow candidates (`extraNodes` captures `.eb-extra` only,
   `editbar.js:40-44`); the click handler looks up `actions[act]`
   (`:1216-1232`) and deliberately has no `"layout"` action, so the CM6 path
   can never receive it. The hybrid capture listener claims the act and calls
   `NB.layoutEditor.open()` (§6.2).
5. **`templates/index.html`** — three anchors:
   - Overlay markup **after `#list-editor-overlay`** (which ends at
     `templates/index.html:1912`), before the Mermaid designer comment
     (`:1914`): a direct body child `<div id="layout-editor-overlay"
     class="settings-overlay" hidden>` wrapping
     `<div class="settings-modal layout-editor-modal" role="dialog"
     aria-modal="true" aria-labelledby="layout-editor-title"
     tabindex="-1">` (the table/list shape, `:1651-1653`, `:1795-1797`).
     Header via `edit_header("layout-editor", "Edit layout")` — **no badge**
     (`templates/_edit_window.html:13`); bar via
     `{% call edit_bar("layout-editor") %}` with `#ly-toolbar`
     (`.edit-bar-toolbar`, one `.edit-bar-group` Move with the four
     `ly-move-*` `.ly-tool` buttons, icons copied from `#le-toolbar`,
     `templates/index.html:1802-1821`) and `{% endcall %}`; body `.ly-body`
     with `#layout-editor-notice` (`class="ly-notice-strip"`, **no role**)
     over `.ly-scroll > #ly-list` (`role="listbox"`,
     `aria-label="Top-level blocks"`); footer via
     `edit_footer("layout-editor", "ly-footer", "ly-status",
     hint="Esc cancels")` (`templates/_edit_window.html:51-61`). Static, not
     module-built, for the same three reasons as the table/list windows:
     `windows.js` wires every `.settings-modal` at boot and persists geometry
     per overlay id (`windows.js:231-245`), the keyboard guards match
     `body > .settings-overlay:not([hidden])` (`shortcuts.js:262`,
     `vimnav.js:56`), and `dialog.js` inerting needs a direct body child.
   - Add the hidden `#layout-editor-btn` as the first child of `.eb-actions`
     (`templates/index.html:526-531`, before `#preview-btn`) per §6.2, and
     the `#nb-icon-layout` sprite symbol after `#nb-icon-split`
     (`templates/index.html:298-302`, path in `../ui/layout-editor.md` §10.2
     step 9).
   - Script tag **after `list-editor.js`** (`templates/index.html:2304`),
     before `watcher.js` (`:2305`) and `outline.js` (`:2306`):
     `<script src="/static/js/layout-editor.js?v={{ asset_v }}" defer>`.
6. **`static/sw.js`** — add `"/static/js/layout-editor.js"` to `PRECACHE`
   after `list-editor.js` (`sw.js:142`, before `watcher.js` `:143`), and bump
   `CACHE` at `sw.js:97` (`notebook-v47` → `notebook-v48`) with the
   customary comment line (the `:72-96` pattern). The DOM cache-floor checks
   (`test_dom.js:13112`, `:25363`, `:46748`) are floors and need no edit.
7. **`static/css/style.css`** — three edits, anti-duplication by selector
   join:
   - Add `#layout-editor-overlay` to the shared edit-window token selector
     at `style.css:11134-11137` (one line). Do not repeat the `--edit-*`
     values.
   - Join `.layout-editor-modal` to the `.list-editor-modal` box rule at
     `style.css:7441` (or add an identical box rule using the same
     `--designer-modal-w/h` tokens).
   - Add the `.ly-*` block after the list editor's 520px media query (after
     `style.css:7842`, before the Mermaid designer block at `:7844`):
     `.ly-body`, `.ly-scroll`, `.ly-list`, the row `.ly-row` with
     `.ly-grip`/`.ly-type`/`.ly-summary`, `.ly-drop-line`, `.ly-proxy`,
     `.ly-tool` (32px desktop, 44px phone), the stale notice strip and
     `.ly-footer > .te-hint`, using the existing `.edit-bar-toolbar`/
     `.edit-bar-group`/`.edit-bar-sep`/`.settings-action` chrome. The exact
     declarations and order are `../ui/layout-editor.md` §10.2. The ≤520px
     rule mirrors `style.css:7805-7842`: full-screen with `!important` (wins
     over `windows.js` saved inline geometry), `height: 100dvh !important`
     after a `100vh` fallback, 44px tools and rows, hidden grip and hint.
8. **`tests/dom/test_dom.js`** — three edits (plus the new block, §8):
   - `evalIn(read("static/js/layout-editor.js"))` after `list-editor.js` at
     `test_dom.js:3025`.
   - Duplicate the overlay fixture after the list-editor fixture (which ends
     at `tests/dom/test_dom.js:1467`), before the Mermaid designer copy
     (`:1468`), complete with header/bar/history pair/notice/list/footer
     (the notice copy carries no `role`). Add `"#layout-editor-overlay"` to
     the shared bar-anatomy array at `test_dom.js:43431-43432`.
   - New `== layout editor ==` block after the list editor block; wiring
     guard mirrors `test_dom.js:22191-22209`: module loaded, index loads
     `layout-editor.js` after `list-editor.js` and before `outline.js`,
     sw.js precaches it, contracted ids exist, notice has no role.
9. **`tests/browser/test_layout_editor_browser.js`** — new file (§8), plus:
   - `tests/browser/run_all.js` `SUITES` (`:15-40`): add
     `{ name: "layout editor", file: "test_layout_editor_browser.js", port: 5090 }`
     (5090 verified unused; 5093 is the list suite).
   - `package.json` scripts (`:20-30`):
     `"test:browser:layout-editor": "node tests/browser/test_layout_editor_browser.js"`.
10. **Control matrix registrations**:
   - `tests/browser/matrix/build-controls.js`: append `"layout-editor"` to
     `SURFACES` (`:28-31`, after `"list-editor"`); add
     `if (surface === "layout-editor") return "C19";` in `behaviourFor`
     (`:89-92`) — C19 is the layout-editor row in
     `docs/testing/behaviour-spec.md`. Add `ROW_OVERRIDES` entries analogous
     to the list block (`:368-371`): `layout-editor|id:layout-editor-close/
     cancel/apply` `{ closesModal: true, expect: { dom:
     "!#layout-editor-overlay" } }` and
     `layout-editor|name:#layout-editor-overlay:button:"Maximize"`
     `{ layoutChange: true }`; add the
     `edit-bar|act:#edit-bar:layout` row (opening the modal,
     `expect: { dom: "#layout-editor-overlay:not([hidden])" }`).
   - `tests/browser/run_controls_shards.js`: append `"layout-editor"` to
     `SURFACE_ORDER` (`:36-38`) after `"list-editor"`.
   - `tests/browser/test_controls_browser.js` (required companion): append
     `"layout-editor"` to `ALL_SURFACES` (`:83-87`), add the recipe
     `"layout-editor": { anchor: ".layout-editor-modal", states: [...] }`
     mirroring the list recipe (`:819-834`) with an
     `openLayoutEditor(page)` helper (`:1303` shape) that enters hybrid and
     calls `NB.layoutEditor.open()`, and a fixture note with headings,
     paragraph, list, setext heading, rule and a plugin fence so every row
     kind is painted. Regenerate `matrix/controls-crawl.json` and
     `matrix/controls.json` with the matrix runner; do not hand-edit them.

Nothing else. `windows.js` (`:231-245`), `dialog.js`, `edit-window.js`, and
`list-edit.js` need no edits — the modal reaches them through existing
exports. `editbar.js` needs no action addition (deliberate: hybrid owns the
act) and needs no reflow change: the button lives in `.eb-actions`, which is
not an overflow candidate.

## 8. Test seams and test plan

**jsdom** (`tests/dom/test_dom.js`, new `== layout editor ==` block after the
list-editor block; drive `NB.layoutEditor` directly, with the existing
`enter`/`leave` and `postFile` helpers from the list block, `:22144-22165`):

- *Module load + open*: wiring guards (§7.8); `open()` returns false outside
  hybrid, for a viewer role (`NB.auth.canWrite` stubbed false), and for a
  note with no row elements; returns true and opens with the window's shell
  (title with no badge, history pair, listbox, footer, contracted ids);
  `isOpen()`; `isStale()` false at open.
- *Row model + source pairing*: `getState().rows` is one row per filtered
  top-level block in document order; paired rows carry `tokenIndex`,
  `savedKey` and `sourceRaw`; unpaired new/edited rows carry null token;
  heading/paragraph/list/quote/table/code/rule/raw-HTML/figure/plugin kinds
  with the split `typeLabel` + `summary` fields of `../ui/layout-editor.md`
  §2.3–2.4 (e.g. type `Mermaid`, summary `flowchart TD`; type
  `Code block · c`, summary the first code line); a plugin card labels from
  fence/source and never contains rendered SVG/KaTeX text; a `*.error`
  plugin box labels the same way; `.nb-rule` labels type `Rule` with summary
  `No text`; unmarked `<div>` labels `Paragraph`; plugin
  `pre > code.language-*` labels by descriptor.
- *Transient chrome*: an empty `<p data-hybrid-caret="1">` and a zero-byte
  top `<p>`/`<div>` are **not rows** and do **not** refuse: `open()` succeeds,
  the rows are the remaining blocks, and `layoutBaseline()` still returns
  `ok`. A changed Apply removes those nodes from `#viewer-content` and the
  saved bytes are unchanged except for the order; Cancel leaves them in
  place. A note holding only zero-byte artifacts is `no-blocks`.
- *Tolerated drift*: after adding a block, deleting a block or editing a
  block's text (without saving), `open()` still succeeds; the new/edited row
  has no token, the deleted block has no row, and Apply writes the reordered
  note with the edit kept and the deleted block gone. `blockHashes` null
  (a baseline save taken with a caret placeholder present) does not refuse
  and the reorder still writes through the permutation branch.
- *Entry refusals (no window, nothing written)*:
  - Multi-element raw-HTML token (`<div>a</div><div>b</div>` in one `html`
    token) → `source-shape`; `open()` returns false, both entries report
    `This note can't be reordered safely.` (the context-menu descriptor
    carries `disabled: true` and the reason in `title`; `#layout-editor-btn`
    carries `aria-disabled="true"` and the reason in `aria-label`/`title`),
    note clean, no POST.
  - Link-reference definition (`[ref]: url` at top level) and standalone
    HTML comment token → same `source-shape` entry refusal; the definition
    or comment is never dropped.
  - Empty note → `open()` returns false and the entries read `The note has no
    blocks to reorder.`; `open()` while already open focuses the existing
    window and resets nothing.
  - `not-active` (hybrid inactive / not the live surface) → `The note is not
    ready to edit.`
  - Duplicate-key ambiguity after `innerHTML` restore (new nodes, or
    `blockHashes` null) → save preflight/`domToMarkdown` refuses
    (`TopLevelReorderError`), no write; the layout Apply preflight with live
    node identity allows duplicate blocks and keeps each twin's bytes (§8
    write cases).
- *Verbs*: single focused row; `moveRows("up"/"down")` by one, refused at
  boundaries; `moveRowsToEdge("top"/"bottom")`; `_moveBlock(from, before)` and
  `before: null`; a heading move moves only the heading row (following
  blocks stay); no multi-select/delete/insert seams exist; each verb adds
  exactly one `_history()` entry, a no-op adds none; `_undo()`/`_redo()`
  restore order/focus; `_history()` reports `mode:"stack"`.
- *No-op Apply*: open; move down then move up → `_signature().current ===
  _signature().open`; `_apply()` closes, `NB.hybrid.isDirty()` is false, no
  POST, no note undo step, `_history()` unchanged; in-window undo back to
  open then Apply is the same no-op.
- *Cancel*: verbs/drag change the modal order, `_cancel()`/Esc/backdrop/×
  hides the overlay and writes nothing (note bytes and undo depth unchanged);
  reopen builds fresh rows in live order.
- *Planner purity*: `rebuildPlan()` twice returns equal order/signature and
  leaves every top-level node's identity and order unchanged.
- *Apply identity + one undo step*: real reorder → Apply moves the same
  nodes (identity asserted), `#viewer-content` children are the moved nodes,
  no `innerHTML` rewrite, heading ids reassigned, outline rebuilt in new
  order; one note undo step: `_signature`/note undo depth shows exactly one
  added entry; a test calls note-level undo and asserts the pre-Apply order
  is restored; a test does Apply then immediate undo and sees one step
  (`flushPendingSnapshot` before move + `onContentChange` after).
- *Write-path cases (drive `NB.hybrid.domToMarkdown()`/save after Apply,
  asserting exact bytes and `savedRenderSignature`)*:
  - **single-newline adjacency**: source with heading+paragraph and
    paragraph+list adjacency; reorder so paragraph lands next to list/setext;
    saved Markdown has a blank-line separator, reloads to the intended
    element order, and no two blocks merge; `*` bullets, setext headings,
    indented code and reference-style links inside blocks are byte-identical.
  - **setext**: `Title\n=====` stays setext (not ATX), moves intact.
  - **link-reference definition**: refusal case above, plus a definition
    inside a block (e.g. a fenced/raw block's own bytes) travels with that
    block untouched.
  - **EOF without newline**: source ending without `\n`; after reorder the
    saved bytes still end without `\n`; source ending with one/two newlines
    keeps that exact trailing shape; leading blank lines kept.
  - **rule wrapper**: `---` row labelled "Rule"; Apply moves the `.nb-rule`
    node; saved bytes keep the exact `---`; reload renders the rule in the
    new position.
  - **plugin card**: Mermaid/KaTeX/WaveDrom/viz/svg/html-live cards (and
    error boxes) move as nodes; saved bytes keep the exact fence source;
    labels never read rendered SVG/KaTeX text.
  - **duplicate identical blocks**: `* a` and `- a` (same canonical key,
    different source) reordered; identity tie-break maps each to its own
    source bytes; reload order matches.
  - **undo restore then save**: Apply reorder; simulate note-level undo by
    `restoreSnapshot`/innerHTML (identity lost, unique keys); redo or
    re-apply order; `domToMarkdown()` matches unique keys, keeps bytes,
    returns the reordered Markdown; duplicate-key variant refuses rather
    than mispairing.
  - **order change plus edit**: reorder then edit one block's DOM text and
    `onContentChange`; save; moved unchanged blocks keep exact bytes, the
    edited block is re-serialized, order is preserved, verification matches
    the live signature.
- *Heading reassign*: note with duplicate heading text (`## Notes` twice),
  a shell-id collision (`## App`) and a rendered plugin card whose own SVG
  carries an `id` equal to a heading slug; Apply reorder → first heading
  gets `notes`, the later `notes-2` in the **new** document order; `## App`
  keeps the same deduped id a fresh render would give it even while
  `#layout-editor-overlay` is open (its ids are not reserved); the plugin
  card's internal `id` and its subtree are untouched and gain no
  `data-nb-id`; `data-nb-id` authored ids preserved; `data-nb-slug` base
  slugs stay; `headingForSlug` resolves the first in new order; the hybrid
  change keys are unchanged by the pass (next save sees no false edit).
- *Outline*: after Apply, `#outline` items are in the new heading order and
  each `a[href]`/`data-id` matches the reassigned heading id;
  `NB.outline.startWatching` bound to `#viewer-scroll` (spy/call shape).
- *Stale channels*: with the window open, replace a top-level node with
  `.mermaid-container` (async renderer replacement; no event) → observer
  turns stale (rows kept, verbs refuse, Apply visible+disabled, Cancel
  focused); `_apply()` writes nothing. Emit `hybrid:rerendered` after
  replacing `#viewer-content.innerHTML` → stale. Emit/call `hybrid:exited`
  (or exit hybrid) → **clean close** (overlay hidden, `NB.dialog` closed, no
  write, focus `#viewer-content`), never stale. Drift check: mutate a row's
  content key without replacing the node → stale at next guard/Apply. A
  plugin card whose renderer swaps its own `<pre>` for the container while
  the window is open → stale on node identity.
- *Entry*: hybrid right-click inside `#viewer-content` offers
  "Edit layout…" and it calls `open({from:"menu"})`; without `canWrite` no
  item; on an empty note the item is `disabled` with `The note has no blocks
  to reorder.` in `title`; edit-bar button `#layout-editor-btn` exists, is
  `hidden` before hybrid, shown on hybrid enter, hidden on exit, has no
  `editbar.js` CM6 action entry, and hybrid's capture claims `"layout"` to
  open the overlay with `{from:"bar"}`. `syncEntry()` runs after
  `rebaseSession()` (enter, save, external reload, AI refresh) and from
  `onContentChange()`, so the button's disabled reason reflects the settled
  baseline. Source/preview mode leaves the button hidden and no overlay
  opens.
- *Containment/focus*: `NB.dialog.open`/`close` called with `initialFocus`
  = the first row and `fallbackFocus` = `#viewer-content`; overlay is a
  direct body child; Esc/backdrop/× cancel; `windows.js` maximize works via
  the shared `.settings-modal` class. Apply focuses the moved current
  block's start via `NB.hybrid.focusBlockStart` (or `#viewer-content` for a
  block that cannot hold a caret); Cancel from `{from:"bar"}` focuses
  `#layout-editor-btn`; Cancel from `{from:"menu"}` focuses
  `#viewer-content`; a history attach with `isOpen` false does not claim a
  document `Ctrl/Cmd+Z` (note-level undo still runs after the window
  closes); list/table overlays are untouched.

**Playwright** (`tests/browser/test_layout_editor_browser.js`, new file;
`test_list_editor_browser.js:196-298` is the structural precedent):

- Entry: context-menu "Edit layout…" on desktop with the app menu; the
  edit-bar `#layout-editor-btn` on desktop and at phone width (pinned in the
  actions cluster) and with the app right-click menu unavailable;
  source/preview mode shows no button.
- Shell: open/close/Cancel/×/Esc/backdrop; focus trap; maximize/restore and
  saved geometry; modal geometry at 520px is full screen with `100dvh` even
  after a drag (the list 520 rule); Apply footer/status.
- Verbs and drag: keyboard/button up/down/top/bottom; real pointer drag of a
  row (ghost, drop line, drop before/after, a heading moved alone, no section
  moved, a drop on itself is a no-op, Esc mid-drag no change); in-window
  undo/redo buttons and Ctrl+Z/Ctrl+Shift+Z/Ctrl+Y; no multi-select.
- Apply round-trip on disk: reorder a note with headings, a setext heading,
  `*` bullets, a code fence and a rule → Apply → read file: block bytes exact
  except separators; reload/parse shows new order; one note-level Ctrl+Z
  restores pre-Apply order as one step; no-op Apply produces no `POST
  /api/file` and no dirty mark; Cancel writes nothing; a refused baseline
  (link reference definition, multi-element raw HTML) leaves both entries
  disabled with the reason and opens no window, and nothing is written.
- Stale: external file change / watcher re-render, tab switch (`hybrid:exited`)
  and an async Mermaid replacement with the modal open each turn stale or
  close clean; Cancel focuses `#viewer-content`; no write.
- Phone presentation: full-screen 100dvh, 44px controls and rows, grip and
  hint hidden, wrapped footer, `#layout-editor-btn` pinned in the actions
  cluster.

**Control matrix** (§7.10): new `layout-editor` surface rows for close /
cancel / apply / maximize and the `edit-bar` `layout` act; C19 behaviour
anchor; crawl and rows regenerated. No existing surface rows change except
the edit-bar crawl gains the hidden-until-hybrid button (declared in the
hybrid state; the source state must not paint it — the `hidden` attribute is
the guarantee).

## 9. Risks and limits

Ranked; each names its mitigation, which is a mechanism above, not new work.

1. **Reorder written through the old position splice or whole-DOM fallback**
   (CRITICAL — canonicalizes every block and can merge paragraph/list,
   paragraph/setext, quote/table/raw-HTML through a single newline). Mitigated
   by the separate permutation branch (§3), the Apply preflight
   (`layoutPreflight` refuses before any DOM move), the `verifySavedRender`
   check against the intended live signature, and a typed refusal in the save
   path instead of fallback. Pinned by the jsdom write-path cases and the
   browser on-disk round-trip.
2. **Detached-node mutation / async renderer replacement** (CRITICAL). The
   async renderers replace top-level nodes with no event
   (`mermaid.js:223/262`, `katex.js:135/156`, `wavedrom.js:177/195`,
   `viz.js:130/148`, `svg.js:86/101`, `htmlpreview.js:265`);
   `hybrid:rerendered` is only `renderMarkdown` (`hybrid.js:2419`);
   exit/tab-switch only emits `hybrid:exited` (`:9270`). Mitigated by the
   MutationObserver + event pair + liveness guard (node identity, open key,
   baseline pairing) and the stale read-only state (§5). Pinned by jsdom
   stale cases and the browser async-renderer case.
3. **Heading ids and outline diverge after a reorder** (MAJOR). Viewer's
   `assignedHeadings`/`processedIds` WeakSets block re-running
   `assignHeadingId` (`viewer.js:150-153`, `:219`). Mitigated by
   `NB.reassignHeadingIds` (authored ids preserved on `data-nb-id`, raw-id
   dedupe and heading order recomputed in new document order) and the
   `outline.build` + `startWatching` pair (§5). Pinned by the duplicate-slug
   and outline-order tests. Note-level undo/redo after Apply restores
   `innerHTML` (`hybrid.js:8336`) and does not itself re-run heading ids or
   outline rebuild; the bytes are safe (permutation branch), and the heading
   id/outline UI catches up on the next render — an adjacent follow-up if the
   owner wants undo to refresh anchors immediately.
4. **Unsupported source shapes silently canonicalized or dropped** (MAJOR).
   `sourceBlocks` null, multi-element raw-HTML tokens, top-level
   link-reference definitions, standalone HTML comments, duplicate-key
   ambiguity after `innerHTML` restore. Mitigated by refusing at open (entry
   disabled with `This note can't be reordered safely.`, no window) and at
   Apply preflight (status `Could not apply — the note was not changed`,
   stay open, nothing moved or written); definitions and comments are never
   dropped (§2.1, §3.1, §3.2). A caret placeholder, a zero-byte block, an
   unsaved edit or a stale `blockHashes` is **not** refused (§2.1).
   Pinned by the refusal and tolerated-drift tests.
5. **Undo/redo innerHTML loses node identity** (MAJOR). `restoreSnapshot`
   replaces every node (`hybrid.js:8336`); the matcher must rely on keys and
   use identity only as a duplicate tie-break. Unique keys are safe; duplicate
   keys without identity refuse rather than pair the wrong twin (§3.2).
   Pinned by the undo-restore-then-save test.
6. **Block-separator normalization is deliberate** (MAJOR). Unchanged block
   *content* bytes are exact (`core_i`), but blank-line runs between moved
   blocks are normalized to one blank line (`SEGMENT_SEPARATOR`) and a
   block's trailing newline run is treated as a separator; leading/trailing
   EOF shape is preserved from the baseline. This is what makes separator
   safety total across every adjacency; it is a documented behavior of the
   reorder write, not a silent canonicalization of block text. Pinned by the
   single-newline/EOF tests.
7. **One Apply = one note undo step ordering** (MAJOR). `clearSelection` and
   `flushPendingSnapshot` must precede the move; `onContentChange` must
   follow it; no extra `pushSnapshot` (`hybrid.js:8393-8400` flushes on undo).
   Pinned by the one-step undo test and the browser Ctrl+Z case.
8. **Entry unreachable on phone / spellcheck-off prose** (MAJOR). The
   contextmenu handler only opens the app menu when `appOwnsSpellcheck()` or
   the target is structural (`hybrid.js:11647-11663`). Mitigated by the
   mandatory `#edit-bar` button, shown only in hybrid, hidden in source/preview
   so `editbar.js` never moves/routes it to CM6, and claimed in
   `EDIT_BAR_HYBRID_ACTS` (`hybrid.js:7439`). Pinned by the entry and phone
   tests.
9. **Modal containment / geometry** (MINOR). Static overlay + shared macros
   buys `windows.js` maximize/drag/resize, `dialog.js` inerting/focus trap,
   and the keyboard guards; the 520px rule with `100dvh !important` wins over
   saved geometry. The overlay must be a direct body child after
   `#list-editor-overlay` (`index.html:1912`). Pinned by the shell tests.
10. **Duplicate test harness / control matrix drift** (MINOR). The jsdom
    overlay fixture is a hand copy (`test_dom.js:1319-1467` precedent); the
    bar-anatomy array (`:43431-43432`) must include the new overlay. The
    control matrix needs five registration points (§0.10, §7.10); without the
    `test_controls_browser.js` recipe/crawl the new surface is unreachable
    and without the `SURFACE_ORDER` entry the shard merge drops it.
11. **Doc drift** (MINOR). The owning docs are updated with this design:
    `docs/architecture/context-menus.md` §4.3 (the Edit-layout amendment),
    `docs/testing/behaviour-spec.md` C19 (the layout-editor row),
    `docs/architecture/frontend.md` (module inventory/load order),
    `docs/ui/edit-window.md` and `docs/ui/guidelines.md` (the fifth window),
    and `docs/ui/hybrid-mode.md` §12 (P2 stays unapplied; reordering ships as
    this modal). The `list-editor.md` line numbers remain its owner's to
    refresh.

## 10. What is not built

No in-place grip, outline drag, multi-select, indent/outdent, delete, insert,
or content edit in this window; no delta/block-level source spans; no new
server route and no `/api/edit` change. No second serializer: the permutation
branch is the one write path for top-level reorders; the table, list and
designer windows stay on their own modules.
