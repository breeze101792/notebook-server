# Layout editor — the `Edit layout` window

Status: Current spec — pre-implementation (new surface; nothing shipped yet).

Reference mockup: [`layout-editor-mockup.html`](layout-editor-mockup.html) — dark and light,
ten boards: the window open on a 10-block note, the same note in light, a heading row being
dragged with the drop line and pointer chip, the row anatomy with labelled geometry, the stale
read-only notice, the empty-note refusal, a single-block note, a 120-row list scrolled mid-way,
the 720 wrap, and the 390 phone. Board 1 carries the contracted ids.

Scope: the content of `#layout-editor-overlay` and the two entries that open it — one row per
**top-level block** in document order, single current row, four move verbs, one-row drag
reordering, the stale notice, Apply / Cancel, in-window history, keyboard and ARIA, and the
phone layout. The shared window chrome — header, action bar frame, footer frame, drag, resize,
maximize, focus containment, geometry persistence — is **not** redesigned here. It is owned by
[`edit-window.md`](edit-window.md) and its markup is `templates/_edit_window.html`
(`static/css/style.css:11129-11154`). A block's rendered visuals in the note are owned by
[`reader.md`](reader.md) and [`content-blocks.md`](content-blocks.md); this document only reads
the block's element, type and source text.

**Normative source.** This document is the single source of truth for this window's body and
for the entry/open behaviour of `#layout-editor-overlay` (including the hybrid-only `#edit-bar`
button and the context-menu item). It reads [`foundations.md`](foundations.md) for every token,
[`controls.md`](controls.md) for control anatomy, states and ARIA, [`typography.md`](typography.md)
§2 for the row role, [`guidelines.md`](guidelines.md) §2.1 for the list-row contract,
[`edit-window.md`](edit-window.md) for the chrome, and [`list-editor.md`](list-editor.md) as the
sibling body whose structure this document mirrors. It does **not** own: the shell chrome, the
history engine, the focus trap, the window geometry, the hybrid context menu's renderer, or the
note-level write path — the observable contract for Apply is §6.1, and the mechanism is the
architecture document's ([`../architecture/layout-editor.md`](../architecture/layout-editor.md)).

**Prior art.** The drag and keyboard model follows the hybrid list drag and the list editor:
a 4 px drag threshold, a pointer proxy chip and a 2 px drop line (the shipped
`.nb-drag-proxy` / `.nb-drop-line`, `static/css/style.css:1158-1193`; `static/js/list-edit.js:379-389`),
`Alt+↑/↓` for move up/down, `Alt+Shift+↑/↓` for the edges (the WAI-ARIA APG's rearrangeable
listbox convention, adopted by `list-editor.md` §3.2, §4.2), and Escape / `Ctrl/Cmd+Z` cancelling
a live drag (`static/js/list-edit.js:508-510`).

**Prerequisite.** Three things must land or exist before this window can:

1. The shared shell token block must list this overlay. Today it is scoped to the four
   shipped overlays (`static/css/style.css:11134-11154`); `#layout-editor-overlay` is added to
   that selector list with every value unchanged (§10.2 step 1). Without it the header, bar
   and footer read undefined sizes.
2. The overlay is authored directly after `#list-editor-overlay` (`templates/index.html:1795-1912`),
   copying its structure: overlay → `.settings-modal` → `edit_header` → `edit_bar` (caller) →
   body → `edit_footer`, with the prefix `layout-editor`. The macros are
   `templates/_edit_window.html:13-21`, `:23-49`, `:51-61`. `windows.js` wires every
   `.settings-modal` at boot (`static/js/windows.js:245`), so no windows.js change is needed.
3. The two entries need two existing seams, not new machinery: `buildItems` in
   `static/js/hybrid.js:11333` (the `Edit list…` item at `:11388-11398` is the precedent) and
   the shared `#edit-bar` (`templates/index.html:441-533`; the hybrid-only
   `#hybrid-debug-btn` at `:516` is the hidden-until-hybrid precedent, toggled at
   `static/js/hybrid.js:9043`, `:9138`).

Every claim about current code cites `file:line`; line numbers were verified against the
working tree on 2026-12-20.

---

## 1. Entry and open state

### 1.1 Two entries

| Entry | Surface | Label and attributes | Position | Source |
|---|---|---|---|---|
| (a) Context menu | Hybrid (WYSIWYG) mode only; the hybrid context menu is wired only while `active` (`static/js/hybrid.js:11644-11648`; `openMenu` guards on `active` at `:11614-11616`) | `Edit layout…` — a **top-level** item, never a submenu. Handler `NB.layoutEditor.open({ from: "menu" })`. Disabled item carries `title` = the reason and `aria-disabled="true"` (the menu descriptor `{ label, disabled, title }` the designer's render-only entry already uses) | Pushed immediately after `Edit table…` and before the code-block separator, so the block-local items (`Edit list…`, `Edit table…`) stay nearest the pointer (`buildItems`, `hybrid.js:11333`; list at `:11396`, table at `:11405-11407`) | new |
| (b) Edit-bar button | Shared `#edit-bar`, hybrid only. `#layout-editor-btn`, `class="eb"`, `type="button"`, `data-act="layout"`, `aria-label="Edit layout"`, `title="Edit layout"`. Icon `#nb-icon-layout` at `.icon` (`--icon-md` 16) | First child of `.eb-actions`, before `#preview-btn` (`templates/index.html:526-531`). The actions cluster is at the bar's right on desktop and **sticky at the left on the phone** (`static/css/style.css:8854-8865`), and every `.eb` there is 44 px on the phone (`:8844-8850`): this is the phone path and the no-context-menu path | new; `hybrid.js` claims `data-act="layout"` in `EDIT_BAR_HYBRID_ACTS` (`hybrid.js:7439-7451`) and dispatches it in `onEditBarClick` (`:7526` switch) |

`#layout-editor-btn` carries the `hidden` attribute in markup. In hybrid enter it is shown
(the same place `debugBtn.hidden = false` runs, `hybrid.js:9043`), and in exit it is hidden
(the same place `debugBtn.hidden = true` runs, `hybrid.js:9138`). Its click opens
`NB.layoutEditor.open({ from: "bar" })` (`onEditBarClick`, hybrid's capture handler). It is **also** hidden when
`NB.auth.canWrite()` is false (`hybrid.js:11700-11701` is the `hybridBtn` precedent: default-deny
until `/api/auth` answers). Its disabled state refreshes after every note change (hybrid calls `NB.layoutEditor.syncEntry()`
after a rebase and on a content change), so the reason stays current. Source mode never
shows it, so the source bar's width budget
(`edit-bar-density.md` §3) is unchanged. In hybrid, one 30 px icon button joins `.eb-actions`:
the clean hybrid bar was ≈ 570 px of a 688 px inner width at 1280 (`edit-bar-density.md` §3),
so ≈ 602 px still fits and no overflow candidate moves. The button is not an `eb-extra`
overflow candidate and does not enter `More`.

**Why a second entry.** The right-click menu needs a pointer (or `Shift+F10` / the Menu key on
a focused block, `hybrid.js:11621-11634`); the edit bar is always visible in hybrid, stays
pinned on the phone, and is the only path on a touch device without a context menu. Both call
the same `open()`; there is no second window and no second model.

**Role gate.** Both entries are absent for a role that cannot write: `NB.auth.canWrite()`
(`static/js/auth.js:243-246`) is false until the auth status resolves. The context item is
pushed conditionally with the same expression as `Edit list…` (`hybrid.js:11394-11398`), and
`open()` re-checks it (§1.2). A viewer never sees a hidden, disabled or blocked window.

### 1.2 The block model and the alignment test

**Block.** One **top-level block** is one direct element child of `#viewer-content` that is
block content. Text and comment nodes between blocks are ignored and never moved. Two
zero-byte artifacts are not blocks: an empty caret placeholder carrying `data-hybrid-caret`
(`hybrid.js:85-86`) and an empty zero-byte `<p>`/`<div>` (`isZeroByteTopBlock`,
`hybrid.js:9366-9375`). They hold no text and write no bytes; they are ignored while the
window is open, never moved, removed by a changed Apply, and left untouched by Cancel.
Everything the reader renders at top level is a block: headings, paragraphs, lists, code
fences, tables, quotes, rules, figures, images, and every rendered plugin card or error box.
Nested content (list items, table cells, blocks inside a quote, the contents of a card) is
**never** a row.

**Aligned.** The window reads `#viewer-content` only when it is the live hybrid surface of the
open note:

| Test | Why |
|---|---|
| `NB.hybrid.isActive()` is true (`hybrid.js:578`, exported at `:11819`) | Hybrid mode is the only mode whose DOM is the editable note |
| `#viewer-content` has `contenteditable="true"` | The surface is the editing root, not a preview render |
| `NB.viewer.getPath()` (`static/js/viewer.js:1295`) is non-empty and is the path captured at open | The viewer is showing the note the rows were read from; a tab switch exits hybrid (`hybrid:exited`, `hybrid.js:9270`) and this is the belt |

**Open sequence** (the order is load-bearing and mirrors `list-editor.js:2902-2937`):

1. Require `NB.auth.canWrite()`; return `false` when not. Require hybrid active and aligned;
   return `false` when not. Require a source shape the write path can reorder (no top-level
   link-reference definition or HTML comment, no multi-element raw HTML token, no aux drift);
   return `false` when not (§1.2 refusals, §5.2).
2. Read the top-level blocks in document order (caret placeholders and zero-byte blocks
   excluded, §1.2). Zero blocks → return `false` (the empty-note refusal, §5.2). Unsaved
   edits, a just-added block or a just-deleted block are tolerated: the row simply has no
   saved source token and is serialized on Apply.
3. Build the model: one row per block, holding the live element, its type label and its
   summary (§2.3, §2.4). Capture `path = NB.viewer.getPath()`.
4. Title `Edit layout`; no badge (§1.4).
5. Reset the shared history and seed it with the opening order snapshot, **after** the model
   is built (§7.1).
6. Unhide `#layout-editor-overlay`, render the list, sync the toolbar and write the opening
   status `10 blocks · Block 1 of 10`; the first row is the current row.
7. `NB.dialog.open(overlayEl, { initialFocus: firstRow, fallbackFocus: viewerContentEl })`
   (`static/js/dialog.js:78-116`).
8. Focus the first row; it is the list's single tab stop.

**Idempotent.** If the window is already open, `open()` focuses the existing window (the
current row, or Cancel when stale) and returns `true`. It never rebuilds the model, never
re-seeds the history, and never resets the scroll position.

**Refusals at open.** No window opens; the entry state carries the copy:

| Refusal | Entry state | Copy (exact) |
|---|---|---|
| No write role | Entries hidden or absent; `open()` returns `false` | — |
| Empty note — zero block rows (or only zero-byte artifacts) | Both entries present and disabled (`aria-disabled="true"`; the button keeps its tab stop; the menu item is skipped by the roving walk) | `The note has no blocks to reorder.` |
| Unsupported layout — the saved source has a top-level link-reference definition or HTML comment, a multi-element raw HTML token, aux drift, or duplicate-key blocks that cannot be paired by identity | Both entries disabled; `open()` returns `false`; nothing is written or dropped | `This note can't be reordered safely.` |
| Not active — hybrid inactive, not the live surface, or the note path changed | Both entries disabled while visible; `open()` returns `false` | `The note is not ready to edit.` |

An unsaved edit, a newly added or deleted block, a caret placeholder or a zero-byte block is
**not** a refusal: the window opens and Apply writes the reordered note with the edit kept.

The bar button's accessible name is `Edit layout. ` + reason and its `title` is
`Edit layout — ` + reason (the list-editor §4.3 / table-editor E3 disabled-name pattern). The
menu item's `title` is the reason. Activating a disabled entry opens nothing and writes
nothing.

### 1.3 What is read

| Model field | Read from | Rule |
|---|---|---|
| Block node | `#viewer-content` direct element children | document order; live node identity |
| Type label | the element's tag, plugin descriptor, or raw-HTML marker (§2.3) | first match wins; computed once per open |
| Summary | the block's own text, first source line, or alt/caption (§2.4) | computed once per open, at `--text-body`; never re-read from the live note while open |
| Source text for a plugin | `NB.blocks.sourceOf(desc, el)` (`static/js/blocks.js:206-218`) | the original fence source; never the rendered SVG or KaTeX text |

The window works on the live block nodes in its own view: opening reads the block list into
the model, and nothing in the note moves until Apply (§6.1). There is no cross-window content
signature: the stale test is the node sequence plus each node's content key captured at open
(§5.3), so a re-render or an async diagram renderer that swaps a node is detected, while an
unchanged plugin card's own re-render does not look like an edit.

### 1.4 Title and badge

Title: `Edit layout`, an `<h2>` from `edit_header` (`templates/_edit_window.html:16`,
`"layout-editor-title"`).

There is **no badge**: `edit_header("layout-editor", "Edit layout")` passes no `badge_id`, and
`.edit-badge:empty { display: none }` collapses the slot (`edit-window.md` §2.2). The window
reports no container type the way the list editor does; the block count is a fact but it
already lives in the footer status, and the badge is capped at 120 px. The header stays
`Edit layout` alone.

---

## 2. The list body

### 2.1 Element and roles

| Part | Markup | Rule |
|---|---|---|
| List | `<div id="ly-list" class="ly-list" role="listbox" aria-label="Top-level blocks">` | one column, flat, document order; single selection — no `aria-multiselectable` |
| Row | `<div class="ly-row" role="option" aria-selected="true\|false" aria-posinset="1" aria-setsize="10" tabindex="0\|-1">` | every row is a sibling in the DOM; `aria-posinset` is the 1-based position and `aria-setsize` the block count, rewritten on every order change |
| Read-only (stale) | `aria-readonly="true"` on the list; the current row's `tabindex="0"` is kept | §5.3 |
| Current row | `aria-selected="true"`, class `is-current`, `tabindex="0"`, inset accent bar | exactly one at all times while the window is open |
| Focusable row | `:focus-visible` draws the inset ring on the row | the list is one tab stop; focus and selection move together |

Single selection is the whole model: the current row is the keyboard target, the toolbar target
and the drag row. There is no anchor, no range, no locked descendant, no `Ctrl/Cmd+A`.

### 2.2 Row anatomy

Left to right, every row:

```
[grip 18] [type label — auto] [summary … 1fr, ellipsis]
```

| # | Part | Class | Geometry | Owner |
|---|---|---|---|---|
| 1 | Drag grip | `.ly-grip` | 18 × 18 cell (`--ly-hit`), glyph `#nb-icon-grip` (`templates/index.html:159`) at `--icon-md` 16, `--text-muted`, `cursor: grab`, `aria-hidden="true"`, `touch-action: none`; hidden at ≤520 | this document; drag in §4 |
| 2 | Block-type label | `.ly-type` | `--text-sm` / `--text-muted`, `flex: 0 0 auto`, `white-space: nowrap`; gap `--space-1` (4) from the grip | §2.3 |
| 3 | One-line summary | `.ly-summary` | row role: `--text-body` / `--lh-normal` / 400; `flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap`; `title` = the full summary; extra `margin-left: var(--space-1)` so the label-to-summary gap is `--space-2` (8) | §2.4 |

Row box: padding `3px 6px` (`--ly-row-pad-block` / `--ly-row-pad-inline`), radius `--radius-xs`
(4), transparent at rest. Nothing in the row is taller than the 21 px line box — the grip cell
is 18 — so the row measures **27 px at the 1.0 root and 30 px at 1.15**, the list-row contract
unchanged (`guidelines.md` §2.1). The row is never given a fixed height; it grows with the line
box at XL.

| State | Paint | Source |
|---|---|---|
| Rest | transparent over `--surface-panel` | §2.1 |
| Hover | `--accent-soft` face; grip `--text-primary` | §2.1 |
| Current | `--accent-soft` face + `box-shadow: inset var(--stroke-2) 0 0 var(--accent)`; text stays `--text-primary`, weight 400 | list-row contract; typography §2 (a row never changes weight) |
| Focused | inset ring `var(--focus-ring)` at `var(--focus-offset-inset)` on the row | foundations §10.2 rule 4 (the scroller clips) |
| Dragging | `opacity: var(--opacity-drag)` (0.4) on the dragged row | §4 |
| Read-only (stale) | hover draws no face; the current row keeps its wash and bar; grip `cursor: default` | §5.3 |

The whole row is the pointer target for **selecting** it; only the grip starts a drag. The
grip is a mark, not a control: there is no button inside a row, so the option contains no
interactive descendant.

### 2.3 Type label

Detection runs in this order; the first match wins. Labels are plain text.

| # | Block | Detection | Label |
|---|---|---|---|
| 1 | Plugin / diagram | `NB.blocks.forElement(el)` returns a descriptor (`static/js/blocks.js:176-183`; the selector is built from the registry at `hybrid.js:333-340`) | mapped from the descriptor (registry `name`s are `mermaid`, `math`, `HTML preview`, `Graphviz`, `WaveDrom`, `SVG` — `mermaid.js:350`, `katex.js:188`, `htmlpreview.js:293`): `Mermaid`; `Math`; `Graphviz`; `WaveDrom`; `SVG`; `Live HTML`. Success and error boxes share the label (`.mermaid-container` / `.mermaid-error`, etc.) |
| 2 | Heading 1–6 | `<h1>`…`<h6>` | `Heading 1` … `Heading 6` |
| 3 | Image | `<p>` whose only element content is one `<img>` and whose text is empty, or a top-level `<img>` | `Image` |
| 4 | Paragraph | any other `<p>` | `Paragraph` |
| 5 | Task list | `<ul>` with an `input[type=checkbox]` in any **direct** `<li>` (the hybrid task checkbox, `hybrid.js:3619`) | `Task list` |
| 6 | Bulleted list | any other `<ul>` | `Bulleted list` |
| 7 | Numbered list | `<ol>` | `Numbered list` |
| 8 | Code block | `<pre>` (not inside a plugin card; plugin boxes are matched at 1) | `Code block · <lang>` when the `data-fence-lang` attribute is non-empty (`viewer.js:481`), else `Code block` |
| 9 | Table | `<table>` | `Table` |
| 10 | Quote | `<blockquote>` | `Quote` |
| 11 | Rule | `<hr>` | `Rule` |
| 12 | Figure | `<figure>` | `Figure` |
| 13 | Raw HTML | element with `data-hybrid-raw-html="1"` (`hybrid.js:139`, marked at `:2319-2331`) not matched above | `Raw HTML` |
| 14 | Unknown block | anything else (e.g. `<div>`, `<dl>`, `<details>`) | `Block` |

A top-level list is **one** block. Its nested lists are not rows and are not expanded; they
keep their own `Edit list` window (`list-editor.md`).

### 2.4 Summary

One line of plain text. The summary is computed from the block itself, never from a rendered
plugin surface, and every string is written with `textContent` only — the window never assigns
row content with `innerHTML`, so a raw-HTML block or a fence source can never parse, style or
execute in the dialog. `title` carries the full summary; display truncates with an ellipsis.

**Own-text strip** (prose blocks: heading, paragraph, quote, list item): clone the node's own
content, remove every nested `ul`/`ol`, every `input`, every `[contenteditable="false"]` node
(rendered plugin cards and wrappers), every `.code-copy-btn` and `.hybrid-lang-pill`; replace
each `<br>` with one space; collapse whitespace runs; drop `\u200B`; trim. This is the
`list-editor.md` §2.4 own-text rule.

| Block | Summary | Muted placeholder when empty |
|---|---|---|
| Heading n | own text, collapsed | `Empty heading` |
| Paragraph | own text, collapsed | `Empty paragraph` |
| Quote | the quote's text, collapsed (descendants included, chrome stripped) | `Empty quote` |
| Bulleted / Numbered / Task list | first direct `<li>` that has own text, its own text collapsed (nested lists and checkboxes stripped) | `Empty list` |
| Code block | first non-empty line of the `<code>` text (`textContent`), whitespace collapsed | `Empty code block` |
| Table | first row's cell texts joined with ` · `, collapsed | `Empty table` |
| Rule | never has text | `No text` |
| Image | `alt` text, collapsed | `No alt text` |
| Figure | `figcaption` text, collapsed | `No caption` |
| Mermaid, Math, Graphviz, WaveDrom, SVG, Live HTML | first non-empty line of the original fence source via `NB.blocks.sourceOf(desc, el)`, collapsed. **Never** the rendered SVG, diagram text or KaTeX output | `No source` |
| Raw HTML | first non-empty line of `el.outerHTML`, whitespace collapsed — the source, not its rendered text | `No source` |
| Block (unknown) | own text, collapsed | `Empty` |

A muted placeholder uses class `is-empty` and `--text-muted`. Examples: `Heading 2` /
`Zephyr sensor node — bring-up`; `Code block · c` / `static int ds18b20_read(…)`;
`Mermaid` / `flowchart TD`. The type label is adjacent to the summary, so the placeholder never
repeats the label with a colon.

### 2.5 Scrolling and row budget

`.ly-scroll` is the only scroller: `overflow: auto`, `overscroll-behavior: contain`,
`--surface-panel`, padding `var(--space-2) var(--space-4) var(--space-3)`. The toolbar is in
the shared bar above it and never scrolls with it; the header, bar and footer are fixed.

Nothing is virtualised. **100 rows is the comfortable budget**; **1000 is not supported** — every
verb, repaint and snapshot is O(n) over the model. There is no hard cap: a longer note still
opens. The mockup draws 120 rows.

### 2.6 No empty body and no inline edit

There is no empty body state inside the window: the window has no delete and no insert, so the
row count cannot reach zero while it is open; a note whose blocks disappear externally is the
stale state (§5.3). There is no in-place prose edit, no rename, no formatting and no second
scrolling or editing surface — reordering is the whole job.

---

## 3. Toolbar

### 3.1 Anatomy and geometry

The toolbar lives in the shared bar's actions slot, never in the body
(`templates/_edit_window.html:47`; `edit-window.md` §3.1). It is **one node**, `#ly-toolbar`,
with `class="edit-bar-toolbar"`, `role="toolbar"`, `aria-label="Layout tools"`; inside it one
`.edit-bar-group` (`role="group"`, `aria-label="Move"`) and four `.ly-tool` buttons. No
separator and no second group.

| Property | Value |
|---|---|
| Size | 32 × 32 desktop (`--control-h-body`), radius `--radius-sm`, transparent, `--text-muted`, 16 px 16-grid glyphs; 44 × 44 at ≤520 (E1, §10.5) |
| Hover | `--accent-soft` face, `--text-primary` glyph |
| Focus | 2 px `--accent`, offset 1 — the bar's ring (`edit-window.md` §3.7) |
| Disabled | `aria-disabled="true"`, `--opacity-disabled`, no hover response, **stays focusable** |
| Overflow | the bar scrolls behind its 22 px mask; no second row (`edit-window.md` §3.4) |
| Width | 4 × 32 + 3 × 2 = 134 px desktop; 4 × 44 + 3 × 2 = 182 px phone — it fits the slot at every width (the 390 slot is ≈ 253 px), so the bar's own fade stays off |

### 3.2 Shipped order

Left to right, with ids, names, chords:

| # | Control | id | Accessible name | Chord | `aria-keyshortcuts` |
|---|---|---|---|---|---|
| 1 | Move up | `ly-move-up` | `Move up` | `Alt+↑` | `Alt+ArrowUp` |
| 2 | Move down | `ly-move-down` | `Move down` | `Alt+↓` | `Alt+ArrowDown` |
| 3 | To top | `ly-move-top` | `To top` | `Alt+Shift+↑` | `Alt+Shift+ArrowUp` |
| 4 | To bottom | `ly-move-bottom` | `To bottom` | `Alt+Shift+↓` | `Alt+Shift+ArrowDown` |

The icons are the list editor's four move glyphs, copied verbatim from
`templates/index.html:1802-1821` (16 grid, 1.5 stroke, `currentColor`, `aria-hidden`). Every
control carries `title` = base name + ` (chord)` + optional ` — ` + reason, and
`aria-keyshortcuts` with the chord above. No other verb exists: no Select, no Level, no Sort,
no State, no Delete.

### 3.3 Enablement and reasons

Disabled controls use `aria-disabled="true"`, keep their tab stop, keep their chord, and gain
the cause — `aria-label` = base name + `. ` + reason, `title` = base name + ` (chord)` + ` — ` +
reason, `aria-keyshortcuts` unchanged. Activating a disabled control writes the same sentence to
the status and changes nothing (the list-editor §4.3 pattern). The target is always the single
current row.

| Control | Disabled when | Reason (exact) |
|---|---|---|
| Move up | the current row is index 0 | `This block is already first.` |
| Move down | the current row is the last row | `This block is already last.` |
| To top | the current row is index 0 | `This block is already at the top.` |
| To bottom | the current row is the last row | `This block is already at the bottom.` |
| All four | the window is stale | `This note changed outside the window.` |

A single-block note is both edges: `Move up` and `To top` carry the top pair, `Move down` and
`To bottom` the bottom pair. A control is disabled only when the verb could not change
anything; a move of one slot is always possible otherwise.

### 3.4 Move semantics

Move up / Move down move the current row one slot; To top / To bottom move it to index 0 /
index n−1. The row stays the current row and keeps focus if the activation came from the row or
the toolbar. Each change is one in-window history step (§7) and never touches the note. After a
move the order is re-rendered (the row node moves in the list), `aria-posinset` is rewritten for
every row, the toolbar is re-synced for the new index, and the status reads the counts plus
` — Block moved to position N`. A verb on a disabled control writes the reason (§3.3).

### 3.5 Status line

`#layout-editor-status` is the shell's `role="status" aria-live="polite" aria-atomic="true"`
region (`templates/_edit_window.html:53-54`), styled by the shared footer rule
(`edit-window.md` §4.2): `.82rem` / 1.3, `--text-muted`, one line with a tail ellipsis above 720
and a wrapped full row at 720 and below. It is the window's **only** live region.

Format: `<N> block(s) · Block <i> of <N>`, then ` — `, then the last result. The counts always
describe the current position of the current row. Singular nouns follow the count: `1 block`,
`Block 1 of 1`.

| Event | Exact string |
|---|---|
| Open | `10 blocks · Block 1 of 10` |
| Selection change (click, arrow, Home/End) | counts only, result cleared |
| Move up / down / to top / to bottom | `10 blocks · Block 4 of 10 — Block moved to position 4` |
| Drag drop | `10 blocks · Block 8 of 10 — Block moved to position 8` |
| Drag no-op, cancelled drag | nothing — counts and the last result stay as they were |
| Refusal (any disabled verb) | `10 blocks · Block 1 of 10 — This block is already first.` |
| Stale | `This note changed outside the window. Nothing was applied.` |
| History restore failure | `The saved state could not be restored` |
| Apply unchanged | nothing — the window closes |
| Apply failure | `Could not apply — the note was not changed` |

No message names a block or quotes its text: one message per action, never one per row.

---

## 4. Drag reordering

### 4.1 Rules

A drag moves **one row**: the dragged block line and nothing else. Dragging a heading moves the
heading only, never its section; the blocks that followed it stay in place. A list or table
block moves as its whole element (its own content travels inside it). No multi-select exists,
so there is no block drag and no span.

| Rule | Detail |
|---|---|
| Start | `pointerdown` on the row's `.ly-grip` only, primary button, `pointerType !== "touch"`, window not stale. The press selects that row as the current row (and focuses it) before the threshold |
| Threshold | 4 px of travel (`DRAG_THRESHOLD`, the list drag's value, `list-editor.js:79`); below it the release is a plain click on the row |
| Capture | `setPointerCapture` on `.ly-scroll` (the persistent ancestor), not on the grip; `pointermove`, `pointerup`, `pointercancel` and `lostpointercapture` are bound to that **same** `.ly-scroll` element — capture retargets events to it, so listeners on `#ly-list` never see them |
| Live state | dragged row `.is-dragging` (`--opacity-drag` 0.4); `.ly-body.is-dragging` and `body.nb-ly-drag` give `user-select: none` and a `grabbing` cursor |
| Slot | the pointer's Y against the midpoint of each **remaining** row (the dragged row excluded); the insertion index is 0…n−1 among the remaining rows. The insertion index that reproduces the dragged row's current position is the no-op slot: no line, and a release there changes nothing |
| Drop line | one 2 px `--accent` line (`--stroke-2`) with a `0 0 0 1px var(--accent-soft)` ring, radius 1 px, spanning the list content width (`left`/`right: var(--space-4)`), inside `.ly-scroll` so it scrolls with the rows. Not drawn over a no-op slot or outside the list |
| Proxy chip | `.ly-proxy` follows the pointer, offset 8 px right and down, clamped inside `.ly-body` (the `.nb-drag-proxy` geometry and tokens, `style.css:1178-1193`): max 220 px, padding `3px 8px`, `--text-sm`, `--surface-raised` face, `--text-primary`, 1 px `--border`, `--radius-sm`, `--shadow-pop`, `pointer-events: none`, `z-index: var(--z-inline)` (2). Text = the dragged row's summary, or its type label when the summary is a muted placeholder |
| Auto-scroll | when the pointer is within 24 px of `.ly-scroll`'s top or bottom edge while the scroller overflows, scroll 8 px per animation frame in that direction and re-resolve the slot and line on each scroll (`AUTOSCROLL_EDGE` / `AUTOSCROLL_STEP`, the list editor's constants, `list-editor.js:80-81`). Stops on drop, cancel, pointer leaving the zone, or the scroller reaching its end |
| Drop | valid, changed: splice the row in the view model; one history step (`structural`); re-render order and `aria-posinset`; the dragged row stays current and focused; status `… — Block moved to position N`; the live note is untouched until Apply |
| No-op drop | release on the current slot, or outside the list: nothing moves, no history step, no status write; drag chrome is removed |
| Cancel | `Esc` or `Ctrl/Cmd+Z` during a live drag cancels it: no order change, no history step, no message, the window stays open. `pointercancel` and `lostpointercapture` cancel the same way |
| Touch | never drags: a touch pointer starts no drag and draws nothing; the toolbar is the phone reorder path (the list-editor §3.2 stance). At ≤520 the grip is hidden (E2) |
| Stale | no drag starts and no line is drawn (§5.3) |

No HTML5 drag-and-drop: no `draggable` attribute, no `dragstart`/`dragover`/`drop` listeners;
Pointer Events only.

### 4.2 Announcement and keys while dragging

The drop is announced once through the footer status (the only live region): after a changed
drop it reads `10 blocks · Block 8 of 10 — Block moved to position 8`. A drag start and a
cancel write nothing. While a drag is live, the history chords do not undo (`ownsKey` is false,
§7.3) — `Ctrl/Cmd+Z` cancels the drag — and the toolbar verbs and move chords are inert until
the drop or cancel, so nothing can mutate the model under the pointer.

### 4.3 Why a proxy chip here when the list editor has none

The list editor drags rows in place and draws no chip (`list-editor.md` §13). A top-level block
row in this window is one line with no subtree, and the drag can carry it past the visible
edge of a long list; the chip names what is being moved while the row itself is dimmed in the
list. It reuses the shipped `.nb-drag-proxy` recipe (`style.css:1178-1193`) and the shipped
`--shadow-pop` / `--surface-raised` / `--text-sm` tokens; there is no new colour or shadow.

---

## 5. States

### 5.1 The state matrix

| State | Header | Bar | Footer | Body |
|---|---|---|---|---|
| **Default** | `Edit layout`, no badge | history dead; Move up and To top disabled (`This block is already first.` / `already at the top.`); Move down and To bottom live | `10 blocks · Block 1 of 10`, no result; Apply enabled | one row per block; row 1 current and focused |
| **Current row in the middle** | unchanged | all four tools live | counts name the position | that row washed and barred |
| **Single block** | unchanged | all four tools `aria-disabled` with their edge reasons | `1 block · Block 1 of 1` | one row; a drag can never find another slot, so no line is drawn |
| **Dragging** | unchanged | unchanged | counts unchanged, no result while the drag is live | dragged row dimmed, proxy chip, 2 px accent line at the slot, `body.nb-ly-drag` |
| **Empty note (refused)** | no window | `#layout-editor-btn` disabled with `The note has no blocks to reorder.`; the menu item disabled with the same reason | — | `open()` returns `false`; nothing opens |
| **Unsupported layout (refused)** | no window | button and menu item disabled with `This note can't be reordered safely.` | — | `open()` returns `false`; nothing opens or is dropped |
| **Not active (refused)** | no window | button and menu item disabled with `The note is not ready to edit.` | — | `open()` returns `false`; nothing opens |
| **Stale (read-only)** | unchanged | every tool `aria-disabled` with the stale cause; history dead | stale sentence; Apply visible and disabled; Cancel enabled and focused | notice strip + rows with `aria-readonly="true"`; verbs and drag do nothing |
| **Failed restore** | unchanged | history re-enabled where the stack allows | `The saved state could not be restored` | order unchanged, focus unchanged |
| **Applying** | — | — | — | **not reachable**: Apply is synchronous (§5.5) |
| **Long list (120 rows)** | unchanged | unchanged | unchanged | every row rendered; `.ly-scroll` scrolls; no virtualisation |
| **Long summary** | unchanged | unchanged | unchanged | one ellipsized line, `title` = the full summary |
| **Narrow 720** | unchanged | tools fit, no scroll | wraps: status on its own row, then hint, Cancel, Apply | rows unchanged; the summary ellipsizes earlier |
| **Phone (390)** | unchanged | 44 px tools | wrapped; hint hidden | full screen, 44 px rows, grip hidden |

There is **one** in-window read-only state, the stale state. An unopenable target — a viewer,
an empty note, an unsupported layout, an inactive surface — never opens a window and has no
body state; the entry carries the copy (§1.2, §5.2).

### 5.2 Open refusals

`open()` returns `false` and no window is created. The entries stay visible with the exact copy
of §1.2 (`The note has no blocks to reorder.` / `This note can't be reordered safely.` /
`The note is not ready to edit.`), so the user learns why from the disabled control's name and
title. The mockup's board 6 draws the no-blocks and unsupported-layout entries in that state.
There is no in-window "empty" board because no such window exists.

### 5.3 Stale — the read-only state

The window shows a block list that no longer matches the live note. Detection has one rule
with four triggers:

| When it is tested | Why it fires |
|---|---|
| `hybrid:rerendered` (`static/js/hybrid.js:2419`) | an external change, an AI patch, draft recovery or a re-render replaced `#viewer-content`'s children |
| a top-level node is replaced, added or removed while open (a MutationObserver on `#viewer-content`, `childList`) | an async diagram renderer swaps its own node, or another surface renders |
| every verb, on drag start, and at Apply | the belt: a verb that cannot prove the blocks are live refuses |
| `NB.viewer.getPath()` differs from the captured path | the viewer switched notes |

The test has two parts: the filtered block-node sequence is still the exact sequence captured
at open (no detached, replaced, added or removed block), **and** each row's content key still
equals the key captured at open (so a change inside a row that kept its node is caught). A
re-render replaces the children, so the identity half alone catches it; a rendered plugin
card is keyed by its fence source, so a renderer's own repaint does not read as a content
change, but a renderer swapping its top-level node does fail the identity half.

**Leaving hybrid is not stale.** `hybrid:exited` (`hybrid.js:9270`) closes the window cleanly
without writing (the list editor's rule) and focuses `#viewer-content`; there is no live
surface left to keep a modal over.

| Part | State |
|---|---|
| Notice strip | `#layout-editor-notice.ly-notice-strip`, visible directly under the bar (a banner, `controls.md` §2.14): `--surface-raised` face, 1 px bottom `--border`, padding `var(--space-2) var(--space-3)`, gap `var(--space-2)`, a 16-grid warning glyph in `--warn` |
| Strip line 1 | `This note changed outside the window.` — `--text-ui`, `--text-primary` |
| Strip line 2 | `Nothing was applied. Cancel closes the window.` — `--text-sm`, `--text-muted` |
| List | `aria-readonly="true"`; the current row keeps its tab stop and the arrow keys still move the current row while in-window history is dead, so the order is still readable; clicks select only; the verbs, the chords and the drag do nothing |
| Toolbar | every tool `aria-disabled="true"`; its accessible name appends `This note changed outside the window.` as its cause — the §3.3 edge reasons would be false while the list is readable |
| Footer | status `This note changed outside the window. Nothing was applied.`; **Apply visible and disabled**; Cancel enabled |
| Focus | moves to `#layout-editor-cancel` |
| Exit | Cancel, Esc, ×, backdrop — no write |

Apply is disabled, not hidden: a hidden control makes the footer jump (`edit-window.md` §4.5).
The strip is **static text**, not a second live region: the footer is the window's only live
region (`edit-window.md` §4.2), which also avoids the duplicate-announcement problem.

Cancel from the stale state does not try to restore a caret into a block that is gone: it places
the caret at the start of the **first block in the re-rendered content**, else focuses
`#viewer-content`. It never leaves focus on `<body>`, because note-level `Ctrl+Z` is
unreachable from there.

### 5.4 Error — a restore that cannot run

A history snapshot that does not parse or a restore that throws: the engine's index is reverted,
the model and current row are unchanged, focus does not move, and the status reads
`The saved state could not be restored` (`edit-window.md` §6.4; `list-editor.md` §5.4). It looks
like a position message: `.82rem`, `--text-muted`, no icon, no `role="alert"`.

**A move that throws** while applying: the original HTML is restored (`innerHTML`, so every
node is new), heading ids and the outline are rebuilt, the window goes **stale** (read-only,
Apply visible and disabled, Cancel focused, status `This note changed outside the window.
Nothing was applied.`), and no write is scheduled. The preflight refusal before any move is
the other failure path: the window stays live, nothing has moved, and the status reads
`Could not apply — the note was not changed`.

### 5.5 Applying

There is no applying state. Apply reorders the live block nodes and schedules the write in one
task, exactly like the table and list editors (`list-editor.js:2870-2888`): no spinner, no
`aria-busy`, no disabled Apply, no `Applying…` label. The mockup draws no applying board
because the state does not exist.

---

## 6. Apply, Cancel, and caret

### 6.1 Apply — what the user can observe

The mechanism is the architecture document's; this section owns the contract:

1. **Apply is enabled whenever the window is open and not stale**, including a clean open.
2. **An unchanged order closes without writing.** Compare the model order with the opening order
   (node identity in order). Equal: close, write nothing, no dirty mark, no note-level undo
   step, no POST.
3. **A changed order moves the live blocks in place.** The captured block elements are the
   note's blocks; Apply first drops any empty caret placeholder or zero-byte empty block (they
   write no bytes), then moves those existing nodes into the new order inside `#viewer-content`
   (no clone, no `replaceWith`, no `innerHTML` rewrite). Nothing else in the note is touched:
   a heading that moved leaves its following blocks exactly where they were, and every block's
   inner markup is unchanged.
4. **Flush, then move, then save, then close.** Clear the hybrid selection, flush the pending
   hybrid snapshot (`NB.hybrid.flushPendingSnapshot()`, `hybrid.js:11871`), move the nodes,
   reassign heading ids in the new order and rebuild the outline, call
   `NB.hybrid.onContentChange()` (`hybrid.js:11870`) once, then close. The write is
   asynchronous; the window does not wait for it. Every unchanged block keeps its exact saved
   source bytes; a block that was edited before the window opened is written with its live
   text; a just-deleted block is gone.
5. **One Apply is exactly one note-level undo step**, however many moves the window recorded.
6. **No window chrome reaches the note.** No `ly-*` class, no `aria-*`, no proxy, no drop line,
   no notice strip is written into `#viewer-content`.
7. **Close, then focus the page** (§6.3).

### 6.2 Cancel

Cancel, Esc, the header × and a backdrop click are one action: discard the working model, write
nothing, add no history entry, and leave any existing dirty mark alone. There is no discard
confirm. Cancel is never disabled at rest; it is disabled only during the unreachable applying
step.

### 6.3 Where focus and the caret land

Focus on `<body>` makes note-level `Ctrl+Z` unreachable, so it is never an acceptable resting
place.

| Close | Focus / caret |
|---|---|
| Apply (changed or unchanged) | The page: caret at the start of the block that held the current row in its new position (`NB.hybrid.focusBlockStart(el)`, `hybrid.js:10960-10968`, added to the `NB.hybrid` exports); when that block cannot hold a caret (a rule, table, image, figure or plugin card), focus `#viewer-content` |
| Cancel, ×, backdrop — opened from `#layout-editor-btn` (`open({from:"bar"})`) | The button `#layout-editor-btn`, focused explicitly — hybrid's edit-bar `mousedown` `preventDefault` (`hybrid.js:7470-7474`) means `NB.dialog`'s invoker is not the button |
| Cancel, ×, backdrop — opened from the context menu (`open({from:"menu"})`) | `#viewer-content` — the menu item is hidden by the time the window closes |
| Cancel from the stale state | The start of the first block in the re-rendered content, else `#viewer-content` (§5.3) |

Apply always lands focus in the page, even when the window was opened from the edit-bar button,
so `Ctrl+Z` reaches the hybrid dispatcher.

### 6.4 Footer

Order, geometry and the live region are the shell's (`edit-window.md` §4): status, hint
`Esc cancels` (`aria-hidden`), Cancel, Apply (primary), 44 px actions, wrap at 720. The hint is
the macro's `.te-hint` class (`templates/_edit_window.html:55`), styled under
`.layout-editor-modal` here because the shipped `.te-hint` rule is scoped to the table, and is
hidden at ≤520 like the table's and the list editor's. `Esc` closes the window on one press;
it first cancels a live drag (§4.1).

---

## 7. In-window history

### 7.1 Stack, limits, seed

The window's history is modal-local, never a note write. It is the shared `NB.editWindow`
stack (`static/js/edit-window.js`; `edit-window.md` §6) attached once in `wire()` in stack mode
with `isOpen: isOpen` (mandatory: the engine's default is `() => true`, `edit-window.js:64`,
which would intercept every note-level `Ctrl/Cmd+Z` after load), `ownsKey: () => !drag`, and
`enabled: () => !!state && !stale && !state.applying && !drag` (the list editor's attach is
`list-editor.js:3089-3100`).

| Property | Value |
|---|---|
| Mode | stack — this module snapshots, the shared module owns the index |
| Cap | 100 snapshots including the opening one; 4 M characters (`edit-window.md` §6.4; `edit-window.js:20-22`) |
| Coalescing | none — every step is structural, and structural steps never coalesce (`edit-window.md` §6.4) |
| Snapshot | the row order (the block nodes, in order) and the current row |
| Seed | the opening order and first row, after the model is built |
| Cleared | on close, by Apply, Cancel, Esc, × or a backdrop click |

### 7.2 Undoable

| Undoable | One step per |
|---|---|
| Move up, Move down, To top, To bottom | activation |
| A drag drop | one drop |

### 7.3 Not undoable

- Selection changes and focus: the current row rides in the snapshot as data; a restore brings
  back the row that belonged to the restored state.
- A drag no-op and a cancelled drag: nothing changed, so nothing is captured.
- Opening and closing.
- Apply and Cancel; their undo is the note's own.

**Chords and ownership.** `Ctrl/Cmd+Z`, `Ctrl/Cmd+Shift+Z`, `Ctrl/Cmd+Y` are the window's
while it is open (`edit-window.js:297-308`), except during a live drag, where `ownsKey` is false
and `Ctrl/Cmd+Z` cancels the drag instead (§4.1). There is no editable field in this window, so
the engine's `isEditable` guard never has to yield a chord to a native control.

**Buttons.** The shared bar's pinned undo/redo pair (`#layout-editor-undo` / `#layout-editor-redo`,
`templates/_edit_window.html:26-44`): native `disabled` when the stack cannot undo/redo,
disabled on stale and while a drag is live (`edit-window.md` §6.2). Both are dead on a clean
open; one move enables Undo; Apply clears the stack on close.

**Restore.** A restore reorders the view rows from the snapshot, restores the current row if it
still exists (else the nearest preceding row, else the first), rewrites `aria-posinset`, syncs
the toolbar, and writes the counts with no result phrase. A restore that cannot run writes the
§5.4 message. A no-op change never adds a step.

---

## 8. Keyboard and ARIA

### 8.1 Focus order

DOM order, no positive `tabindex`:

`[maximize] → [close] → [undo] → [redo] → Move up → Move down → To top → To bottom → the current row → Cancel → Apply`

Undo/redo are skipped while disabled. The list is **one** Tab stop: the current row has
`tabindex="0"`, every other row `-1`. `Tab` on the current row moves to Cancel (there is no Tab
verb); `Shift+Tab` moves to the last bar control. Initial focus is the first row (the current
row); in the stale state it is Cancel. `NB.dialog.open()` traps `Tab` at the window's ends and
returns focus per §6.3 (`static/js/dialog.js:61-116`).

### 8.2 Keys

| Key | Action | Result string |
|---|---|---|
| `↑` / `↓` | previous / next row; the row becomes current and focus moves to it | counts only |
| `Home` / `End` | first / last row; current and focused | counts only |
| `Space`, `Enter` | no-op — the current row is already selected, and there is no action to activate | none |
| `Alt+↑` / `Alt+↓` | Move up / Move down | §3.5 |
| `Alt+Shift+↑` / `Alt+Shift+↓` | To top / To bottom | §3.5 |
| `Ctrl/Cmd+Z`, `Ctrl/Cmd+Shift+Z`, `Ctrl/Cmd+Y` | undo / redo; during a live drag `Ctrl/Cmd+Z` cancels the drag | §7 |
| `Esc` | cancel a live drag; else close the window (discard the model) | — |
| `Tab` / `Shift+Tab` | native focus move; leaves the list at its edges | — |

No other key is bound: no `Delete`, no `Ctrl/Cmd+A`, no `Tab` indent, no letter keys.
The move chords are handled on the overlay, so they work whenever focus is inside the window
(including on a toolbar button). Activating a disabled verb through its chord writes its reason.

### 8.3 Roles and attributes

| Element | Contract |
|---|---|
| Overlay | no role; `[hidden]` when closed; `.settings-overlay` so `NB.dialog` owns containment |
| Modal | `role="dialog" aria-modal="true" aria-labelledby="layout-editor-title" tabindex="-1"` |
| List | `role="listbox" aria-label="Top-level blocks"`; `aria-readonly="true"` only when stale |
| Row | `role="option"`, `aria-selected`, `aria-posinset`, `aria-setsize`, roving `tabindex`; class `is-current` carries the paint |
| Grip | `aria-hidden="true"` — a decorative mark; the row is the option, the toolbar is the keyboard path |
| Drag proxy, drop line | `aria-hidden="true"` |
| Toolbar | `role="toolbar" aria-label="Layout tools"`; group `role="group" aria-label="Move"`; buttons native `<button type="button">` with `aria-label`, `title`, `aria-keyshortcuts`; disabled `aria-disabled="true"` and focusable |
| Notice | static text, no role, not live; glyph `aria-hidden` |
| Status | the shell's `role="status" aria-live="polite" aria-atomic="true"` — the only live region |
| Cancel | `aria-keyshortcuts="Escape"` |

### 8.4 What a screen reader hears

The dialog name `Edit layout`, then the toolbar `Layout tools` with the group `Move` and each
button's name, chord and — when disabled — its reason. Then the list `Top-level blocks`, a
listbox; each option announces its content and position: `Heading 2, Zephyr sensor node —
bring-up, 1 of 10`, with `selected` on the current row. Moving announces once through the
footer status: `10 blocks · Block 4 of 10 — Block moved to position 4`. A selection change
updates the counts only. A drag in progress is not announced; the drop announces through the
same status. The stale strip is static and does not re-announce what the status says. On close
focus lands in the page per §6.3, and the caret position speaks for itself.

---

## 9. Responsive and phone

### 9.1 Widths

| Viewport | Window | Bar | Footer | Body |
|---|---|---|---|---|
| ≥1375 | 1320 × 85vh | four tools fit | one row, 69 | rows unchanged |
| 1280 | 1229 | fits | one row | rows unchanged |
| 1000 | 960 | fits | one row | rows unchanged |
| 861 | 827 | fits | one row | rows unchanged |
| 720 | 691 | fits, no scroll | **wraps**: status own row, then hint, Cancel, Apply | rows unchanged; a long summary ellipsizes earlier |
| 520 | full screen, radius 0 | 44 px tools, fits | wrapped; hint hidden | 44 px rows; grip hidden |
| 390 × 844 | full screen | 44 px tools, fits | wrapped; hint hidden | 44 px rows; grip hidden |

No new breakpoint. The only queries are the existing 720 footer wrap (`edit-window.md` §4.7)
and the 520 full-screen rule (`foundations.md` §8.2).

### 9.2 The phone rule

At 390 × 844 the window is full screen: 390 × 844 px, square corners. The 520 block copies the list editor's (`style.css:7805-7842`), including the parts that defeat
saved geometry:

```css
@media (max-width: 520px) {
  .layout-editor-modal {
    width: 100vw !important;
    height: 100vh !important;   /* fallback */
    height: 100dvh !important;  /* the visible viewport */
    max-width: 100vw; max-height: 100vh;
    left: 0 !important; top: 0 !important;
    border-radius: 0; transform: none !important;
  }
}
```

`left`/`top`/`transform` are in the shipped table rule (`style.css:7409-7423`), so a window that
has been dragged still covers the phone. The drag is pointer-only anyway (§4.1) and the grip is
hidden on the phone (E2); the toolbar is the reorder path, at 44 px. The four phone tools need
182 px and the actions slot has ≈ 253 px at 390, so the toolbar fits with no scroll; the shared
actions slot still keeps its horizontal scroll and 22 px mask as the fallback whenever a future
window action overflows, and it never wraps (`edit-window.md` §3.4).

### 9.3 Targets

| Control | Desktop | Phone |
|---|---|---|
| Header close, maximize | 44 × 44 | 44 × 44 |
| Undo / redo | 44 × 44 | 44 × 44 |
| Bar tool | 32 × 32 | **44 × 44** (E1) |
| Row | **27** (30 at 1.15) | **44 high** (E2) |
| Grip | 18 × 18 cell, 16 glyph | hidden (E2) |
| Cancel / Apply | 44 high | 44 high |

The row is the touch target; the grip is a desktop pointer mark inside it. Eight 44 px marks
would eat most of a 358 px measure, which is why the row carries the target (the list editor's
stance, §9.3 there).

---

## 10. Tokens and CSS target

### 10.1 Reuse first

Every rule reads a foundation token. Nothing new is a colour, shadow, font or breakpoint.

| Need | Token |
|---|---|
| Row type, line box | `--text-body`, `--lh-normal`, `--fw-regular` |
| Row padding | `--ly-row-pad-block` 3, `--ly-row-pad-inline` 6 (the §2.1 rhythm, named) |
| Row radius | `--radius-xs` |
| Grip cell | `--ly-hit` 18; glyph `--icon-md` 16 |
| Type label | `--text-sm`, `--text-muted` |
| Gaps | `--space-1` (4) icon-to-label; `--space-2` (8) label-to-summary via the summary's extra `--space-1` |
| Phone row / bar tool | `--control-h-touch` 44; desktop bar tool `--control-h-body` 32 |
| Hairlines, ring | `--stroke-1`, `--stroke-2`, `--focus-ring`, `--focus-offset-inset` |
| Faces | `--surface-panel`, `--surface-raised`, `--accent-soft`, `--accent`, `--bg-elev` (alias of `--surface-raised`) |
| Text | `--text-primary`, `--text-muted` |
| Disabled / drag | `--opacity-disabled` .45, `--opacity-drag` .4 (`style.css:325`) |
| Warning, danger | `--warn`, `--danger` (the stale glyph; no danger text in this window) |
| Space | `--space-hair`, `--space-1`, `--space-2`, `--space-3`, `--space-4` |
| Drag chip | `--shadow-pop`, `--text-sm`, `--radius-sm`, `--z-inline` (2, local stack) |
| Shell sizes | the `--edit-*` family (§10.2 step 1) |

Three component tokens, all numbers, none an alias:

```css
#layout-editor-overlay {
  --ly-row-pad-block: 3px;
  --ly-row-pad-inline: 6px;
  --ly-hit: 18px;
}
```

Declared on the overlay, not the body, because the body's rules and the footer's hint both read
them (guidelines §3 rule 1).

The literals the rules keep, each with a source: the proxy's `max-width: 220px`, `padding: 3px
8px` and the drop line's `border-radius: 1px` are the shipped `.nb-drag-proxy` / `.nb-drop-line`
values (`static/css/style.css:1158-1193`); the proxy's 8 px pointer offset is `list-edit.js:51`;
the 4 px drag threshold, 24 px auto-scroll edge and 8 px auto-scroll step are the list editor's
constants (`list-editor.js:79-81`).

**Class names are part of the contract.** The body uses exactly:
`layout-editor-modal`, `ly-body`, `ly-scroll`, `ly-list`, `ly-row`, `ly-grip`, `ly-type`,
`ly-summary`, `ly-notice-strip`, `ly-notice-glyph`, `ly-tool`, `ly-drop-line`, `ly-proxy`,
`ly-footer`, plus the state classes `is-current`, `is-dragging` and `is-empty`, and
`body.nb-ly-drag` (`is-focus` appears in the mockup only, as static focus paint).
The toolbar is `#ly-toolbar.edit-bar-toolbar`; the list is `#ly-list`. An implementation that
invents `ly-cell`, `ly-drag-handle`, `ly-chip` or `ly-bar` is not this design.

### 10.2 Rules, in landing order

**1. Shell tokens — add the id, change no value** (`style.css:11134-11154`):

```css
#table-editor-overlay,
#designer-overlay,
#dw-designer-overlay,
#list-editor-overlay,
#layout-editor-overlay {
  /* every value unchanged: --edit-head-h 65px … --edit-badge-max 120px */
}
```

**2. Tokens and box:**

```css
#layout-editor-overlay {
  --ly-row-pad-block: 3px;
  --ly-row-pad-inline: 6px;
  --ly-hit: 18px;
}

/* The box reads the designer tokens so the edit windows cannot drift. */
.layout-editor-modal {
  width: min(var(--designer-modal-w), 96vw);
  height: min(var(--designer-modal-h), 92vh);
  max-width: 96vw;
  max-height: 92vh;
}

.layout-editor-modal .ly-body {
  position: relative;            /* the proxy chip's containing block */
  display: flex; flex-direction: column;
  flex: 1 1 auto; min-height: 0; min-width: 0; padding: 0;
}
```

**3. Stale notice (banner shape):**

```css
.layout-editor-modal .ly-notice-strip {
  display: flex; align-items: flex-start; gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  background: var(--surface-raised);
  border-bottom: var(--stroke-1) solid var(--border);
  flex: 0 0 auto;
}
.layout-editor-modal .ly-notice-strip[hidden] { display: none; }
.layout-editor-modal .ly-notice-glyph { flex: 0 0 auto; color: var(--warn); }
.layout-editor-modal .ly-notice-glyph .icon {
  width: var(--icon-md); height: var(--icon-md);
}
.layout-editor-modal .ly-notice-strip p {
  margin: 0; font-size: var(--text-ui); color: var(--text-primary);
}
.layout-editor-modal .ly-notice-strip p + p {
  margin-top: var(--space-hair); font-size: var(--text-sm); color: var(--text-muted);
}
```

**4. Scroller, list, row, grip, type, summary:**

```css
.layout-editor-modal .ly-scroll {
  position: relative;            /* the drop line's containing block */
  flex: 1 1 auto; min-height: 0; overflow: auto;
  overscroll-behavior: contain;
  background: var(--surface-panel);
  padding: var(--space-2) var(--space-4) var(--space-3);
}
.layout-editor-modal .ly-list { display: flex; flex-direction: column; }

.layout-editor-modal .ly-row {
  display: flex; align-items: center; gap: var(--space-1);
  padding: var(--ly-row-pad-block) var(--ly-row-pad-inline);
  border-radius: var(--radius-xs);
  font-size: var(--text-body); line-height: var(--lh-normal);
  font-weight: var(--fw-regular); color: var(--text-primary);
  cursor: pointer;
}
.layout-editor-modal .ly-row:hover { background: var(--accent-soft); }
.layout-editor-modal .ly-row.is-current {
  background: var(--accent-soft);
  box-shadow: inset var(--stroke-2) 0 0 var(--accent);
}
.layout-editor-modal .ly-row:focus { outline: none; }
.layout-editor-modal .ly-row:focus-visible {
  outline: var(--focus-ring); outline-offset: var(--focus-offset-inset);
}

.layout-editor-modal .ly-grip {
  flex: 0 0 auto;
  width: var(--ly-hit); height: var(--ly-hit);
  display: inline-flex; align-items: center; justify-content: center;
  color: var(--text-muted);
  cursor: grab;
  touch-action: none;
}
.layout-editor-modal .ly-grip .icon {
  width: var(--icon-md); height: var(--icon-md); display: block;
}
.layout-editor-modal .ly-row:hover .ly-grip,
.layout-editor-modal .ly-row.is-current .ly-grip { color: var(--text-primary); }

.layout-editor-modal .ly-type {
  flex: 0 0 auto;
  font-size: var(--text-sm); line-height: var(--lh-normal);
  color: var(--text-muted);
  white-space: nowrap;
}
.layout-editor-modal .ly-summary {
  flex: 1 1 auto; min-width: 0;
  margin-left: var(--space-1);   /* 4 gap + 4 = the 8 px meta gap */
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.layout-editor-modal .ly-summary.is-empty { color: var(--text-muted); }
```

The row's content never exceeds the 21 px line box (the grip cell is 18), so
`padding-block: 3px` yields the 27 px row of `guidelines.md` §2.1. No rule sets a row height.

**5. Read-only, drag chrome:**

```css
.layout-editor-modal .ly-list[aria-readonly="true"] .ly-row { cursor: default; }
.layout-editor-modal .ly-list[aria-readonly="true"] .ly-grip { cursor: default; }
.layout-editor-modal .ly-list[aria-readonly="true"] .ly-row:hover { background: transparent; }
.layout-editor-modal .ly-list[aria-readonly="true"] .ly-row.is-current {
  background: var(--accent-soft);
}

/* Drag state: the one row dims, the page grabs, the note's own bar is the line. */
.layout-editor-modal .ly-row.is-dragging { opacity: var(--opacity-drag); }
.layout-editor-modal .ly-body.is-dragging { user-select: none; }
body.nb-ly-drag { cursor: grabbing; user-select: none; }

/* .nb-drop-line owns the bar (style.css:1158-1166); this is the modal-scoped twin. */
.layout-editor-modal .ly-drop-line {
  position: absolute; left: var(--space-4); right: var(--space-4);
  height: var(--stroke-2);
  background: var(--accent);
  box-shadow: 0 0 0 var(--stroke-1) var(--accent-soft);
  border-radius: 1px;
  pointer-events: none;
}

/* The shipped .nb-drag-proxy recipe (style.css:1178-1193), placed in the body. */
.layout-editor-modal .ly-proxy {
  position: absolute;
  max-width: 220px; overflow: hidden;
  padding: 3px 8px;
  text-overflow: ellipsis; white-space: nowrap;
  font-size: var(--text-sm);
  background: var(--surface-raised); color: var(--text-primary);
  border: var(--stroke-1) solid var(--border);
  border-radius: var(--radius-sm);
  box-shadow: var(--shadow-pop);
  pointer-events: none;
  z-index: var(--z-inline);
}
```

No transition is added anywhere in this window, so there is no reduced-motion addition.

**6. Footer hint:**

```css
.layout-editor-modal .ly-footer { align-items: center; }
.layout-editor-modal .ly-footer > .te-hint {
  margin-left: var(--space-2); flex: 0 0 auto;
  font-size: var(--text-sm); color: var(--text-muted); white-space: nowrap;
}
```

**7. Bar tools:**

```css
.layout-editor-modal .ly-tool {
  display: inline-flex; align-items: center; justify-content: center;
  width: var(--control-h-body); height: var(--control-h-body);
  padding: 0; border: var(--stroke-1) solid transparent;
  border-radius: var(--radius-sm); background: transparent;
  color: var(--text-muted); font-family: inherit; cursor: pointer;
  flex: 0 0 auto;
}
.layout-editor-modal .ly-tool:hover {
  background: var(--accent-soft); color: var(--text-primary);
}
.layout-editor-modal .ly-tool:focus-visible {
  outline: var(--focus-ring); outline-offset: var(--stroke-1);
}
.layout-editor-modal .ly-tool[aria-disabled="true"] {
  opacity: var(--opacity-disabled); cursor: default;
}
.layout-editor-modal .ly-tool[aria-disabled="true"]:hover {
  background: transparent; color: var(--text-muted);
}
.layout-editor-modal .ly-tool svg {
  width: var(--icon-md); height: var(--icon-md); display: block;
}
```

**8. Phone (E1, E2):**

```css
@media (max-width: 520px) {
  .layout-editor-modal {
    width: 100vw !important;
    height: 100vh !important;
    height: 100dvh !important;
    max-width: 100vw; max-height: 100vh;
    left: 0 !important; top: 0 !important;
    border-radius: 0; transform: none !important;
  }
  .layout-editor-modal .edit-bar .ly-tool {
    width: var(--control-h-touch); height: var(--control-h-touch);
  }
  .layout-editor-modal .ly-row {
    min-height: var(--control-h-touch); padding-block: 0;
  }
  .layout-editor-modal .ly-grip { display: none; }
  .layout-editor-modal .ly-footer > .te-hint { display: none; }
}
```

**9. Edit-bar entry (markup and sprite, no new CSS):** the `#layout-editor-btn` is a plain
`.eb`; the `.eb` row, focus ring and phone 44 px size already cover it (`style.css:8844-8850`;
`edit-bar-density.md` §4.4). The sprite adds one symbol after `nb-icon-split`
(`templates/index.html:298-302`), on the 16 grid, 1.5 stroke, `currentColor`:

```svg
<symbol id="nb-icon-layout" viewBox="0 0 16 16">
  <path d="M2.5 4h7M2.5 8h5M2.5 12h7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
  <path d="M12.5 2.8v10.4M10.5 4.8l2-2 2 2M10.5 11.2l2 2 2-2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
</symbol>
```

### 10.3 Rules that must not move

- The body never holds the toolbar, and the bar never holds Cancel or Apply.
- Never two scrollers: `.ly-scroll` is the only one.
- Never a second live region: the footer status is the only one.
- Never a fixed row height, and no in-row mark taller than the line box (`--ly-hit` is 18).
- Never a per-row tab stop beyond the current row; never a button inside a row.
- Never a text colour on `--accent-soft` other than `--text-primary` or the muted type label
  (`typography.md` §7.2); the current row keeps `--text-primary` and weight 400.
- Never a clone or an `innerHTML` rewrite in the Apply path; the existing block nodes move.
- Never an in-page block grip or a change to the hybrid surface (§13).
- Never a new colour, font, shadow, radius, spacing rung, z-index, breakpoint or dependency.

### 10.4 Values re-checked

| Anchor | Verified | Source |
|---|---|---|
| Shell rows | 65 / 57 / 69; 44 px controls; 32 px bar tools | `style.css:11134-11154` (tokens); `edit-window.md` §2–§4 |
| Shell token list | four ids today; this overlay adds the fifth | `style.css:11134-11154` |
| Box | `min(1320, 96vw) × min(85vh, 92vh)` | `style.css:70-71` (`--designer-modal-w/h`), list at `:7441-7446` |
| 720 wrap | status full row, then the actions | `edit-window.md` §4.7 |
| 520 full screen | `100vw × 100dvh` with `left/top/transform` forced | `style.css:7805-7842`; table `:7409-7423` |
| Notice strip precedent | `--surface-raised`/`--bg-elev`, glyph `--warn`, padding 8/12 | `style.css:7459-7483` |
| Bar tool precedent | 32 × 32, radius 6, focus offset 1 | `style.css:7762-7801` |
| Drag proxy | 220 px, `3px 8px`, `--surface-raised`, `--shadow-pop`, z 2 | `style.css:1178-1193`; `list-edit.js:51` |
| Drop line | 2 px accent + 1 px wash ring, radius 1 | `style.css:1158-1166` |
| Row height | 21 px line box + 6 = 27; 30 at 1.15; 44 at ≤520 | `guidelines.md` §2.1 |
| Edit-bar actions cluster | sticky left on phone; `.eb` 44 px on phone | `style.css:8854-8865`, `:8844-8850` |

---

## 11. Exceptions, proposals, conflicts

### 11.1 Exceptions applied

Two, both phone-only; each is a coarse-pointer floor carried by the list editor's precedent.
Desktop rest state is untouched.

| # | Exception | Why | Implementation | Tests |
|---|---|---|---|---|
| **E1** | At ≤520 the bar tools are 44 × 44 instead of 32 | `foundations.md` §10.4's 44 px coarse-pointer floor; `list-editor.md` E1 | step 8 in §10.2; the bar stays 57 = 6 + 44 + 6 + 1 | `tests/browser/test_layout_editor_browser.js` at 390 |
| **E2** | At ≤520 the row is 44 px high and the grip is hidden | The row is the touch target (the list editor's E2); touch never drags, so a visible grip would promise a dead gesture, and the toolbar is the phone reorder path | `min-height: var(--control-h-touch)` on `.ly-row`; `.ly-grip { display: none }` in the same 520 block | `tests/browser/test_layout_editor_browser.js` at 390 |

No contrast fix is needed: every colour is a foundation token at its passing value. Missing
ARIA and keyboard are in the body (§8), not exceptions.

### 11.2 Proposals, not applied

| # | Proposal | Why | Cost |
|---|---|---|---|
| **P1** | A trailing position number per row (`3`) | A long list is easier to scan with its numbers | A fourth row part; `aria-posinset` and the status already carry it |
| **P2** | Touch drag on the phone, with the grip as a 44 px target | Drag is natural for reordering | Conflicts with the list editor's "touch never drags" stance; a 44 px grip eats row width |
| **P3** | A chord to open the window (e.g. `Alt+Shift+L`) | The bar opens by click or Tab | Needs an entry in the shared shortcut table and a chord the app has not chosen |
| **P4** | A group bracket under a heading showing its section | Would show which blocks a heading introduces | It would promise section moves, which §13 forbids |

### 11.3 Conflicts found

| # | Conflict | Evidence | Position |
|---|---|---|---|
| **C1** | `edit-window.md` §1.1 and `guidelines.md` §4 listed four edit windows (table, list, designer, dw); this is a fifth body | `edit-window.md` §1.1; `guidelines.md` §4 | Resolved 2026-12-20: both owners now list the layout editor as the fifth body; this document uses the shared chrome without change |
| **C2** | `hybrid-mode.md` §3 says "There is no generic block chrome. No block hover outline, no block-level drag handle, no per-block menu" | `hybrid-mode.md` §3 | Not violated: this window is a modal, adds no in-page grip, outline or menu, and leaves the hybrid surface untouched (`hybrid.js` gains only an entry) |
| **C3** | `list-editor.md`'s cited line numbers predate the current tree (e.g. it cites `buildItems` at `hybrid.js:10216` and `NB.auth.canWrite()` at `auth.js:226`; today they are `hybrid.js:11333` and `auth.js:243`) | working tree | This document cites today's lines; `list-editor.md` is its owner's to refresh |
| **C4** | `list-editor.md` §13 refuses a proxy chip; the hybrid list drag ships one (`.nb-drag-proxy`, `style.css:1178-1193`; `list-edit.js:380`) | `list-editor.md:1933`, `:1983` | No conflict in this document: the list editor draws no chip; this window does, styled with the shipped proxy recipe (§4.3) |

---

## 12. Acceptance criteria

Each names a file and an observable result.

| # | Criterion | Where | Observable |
|---|---|---|---|
| AC1 | Two entries exist, both hybrid-only and write-gated | `static/js/hybrid.js`, `templates/index.html`, `static/js/layout-editor.js` | The hybrid context menu shows a top-level `Edit layout…` immediately after `Edit table…` and before any separator; the `#edit-bar` actions cluster holds `#layout-editor-btn` hidden in source mode, shown in hybrid via `data-act="layout"`; with `NB.auth.canWrite()` false the item is absent and the button hidden; `open()` returns `false`. `tests/dom/test_dom.js` |
| AC2 | The window is the shared chrome with this body, and every contracted id exists | `templates/index.html`, `templates/_edit_window.html` | Header 65 / bar 57 / footer 69 at 1280; DOM order header → `.edit-bar` → `.ly-body` → `.edit-footer`; ids `layout-editor-overlay`, `layout-editor-title`, `layout-editor-close`, `layout-editor-undo`, `layout-editor-redo`, `layout-editor-notice`, `ly-list`, `layout-editor-status`, `layout-editor-cancel`, `layout-editor-apply`, `ly-toolbar`, `ly-move-up`, `ly-move-down`, `ly-move-top`, `ly-move-bottom`; the shell token selector in `static/css/style.css` includes `#layout-editor-overlay` and every value is unchanged. `tests/dom/test_dom.js` |
| AC3 | One row per top-level block, with the right type label and summary | `static/js/layout-editor.js` | A 10-block note yields 10 `role="option"` rows in document order; a heading inside a list or quote is not a row; the type table of §2.3 matches every row; a Mermaid card labels `Mermaid` with its first source line (`flowchart TD`) and never the rendered SVG text; a `$` math card labels `Math` with its source; a `<pre>` with `data-fence-lang="c"` labels `Code block · c`; empty blocks show the muted placeholder. `tests/dom/test_dom.js` |
| AC4 | Row content is text only | `static/js/layout-editor.js` | Row type, summary, `title` and proxy text are assigned through `textContent`; a raw-HTML block or a fence source containing `<img onerror=…>` creates no element inside the list. `tests/dom/test_dom.js` |
| AC5 | The row is the list-row contract | `static/css/style.css` | At M a row measures 27 high, padding 3 / 6, radius 4, text `--text-body` / `--lh-normal` / 400; the grip cell is 18 with a 16 glyph; the label is `--text-sm` / `--text-muted`; a long summary is one ellipsized line with `title` = the full text; at L the row measures 30 and nothing clips; at ≤520 the row is 44 and the grip is hidden (E2). `tests/browser/test_layout_editor_browser.js` |
| AC6 | Single selection, roving tabindex, position attributes | `static/js/layout-editor.js` | Exactly one row has `tabindex="0"`, `aria-selected="true"` and `is-current`; every row carries `aria-posinset` and `aria-setsize`; `↑`/`↓`/`Home`/`End` and a click move the current row and rewrite the counts; `Space` and `Enter` change nothing. `tests/dom/test_dom.js` |
| AC7 | The toolbar has four verbs, the exact chords and the exact reasons | `templates/index.html`, `static/js/layout-editor.js` | Each `.ly-tool` has `aria-label`, `title` and `aria-keyshortcuts` (`Alt+ArrowUp`, `Alt+ArrowDown`, `Alt+Shift+ArrowUp`, `Alt+Shift+ArrowDown`); on row 1 `Move up` and `To top` are `aria-disabled="true"` with `This block is already first.` / `This block is already at the top.`; on the last row `Move down` / `To bottom` carry `This block is already last.` / `This block is already at the bottom.`; activating a disabled tool writes the reason and changes nothing; a single-block note disables all four with those reasons. `tests/dom/test_dom.js` |
| AC8 | Drag moves one row, via the grip, with the proxy and the line | `static/js/layout-editor.js`, `static/css/style.css` | Pointer: `pointerdown` on a row outside `.ly-grip` starts no drag; 4 px of travel on the grip dims that row, shows `.ly-proxy` and `.ly-drop-line`, and sets `body.nb-ly-drag`; drop above another row moves only that block — a dragged heading leaves its following section blocks in place — and adds one history step; the status ends `— Block moved to position N`; a drop on the current slot or outside the list changes nothing and writes nothing; `Esc` and `Ctrl/Cmd+Z` cancel a live drag; auto-scroll runs within 24 px of the scroller edges; a touch `pointerType` starts no drag; a stale window starts no drag. `tests/browser/test_layout_editor_browser.js` |
| AC9 | Model moves are pure and keyboard-reachable | `static/js/layout-editor.js` | `Alt+↑`, `Alt+↓`, `Alt+Shift+↑`, `Alt+Shift+↓` move the current row one slot / to the edge from anywhere in the window; each move adds one history step; a move followed by its reverse is two steps and leaves the order equal to the opening order. `tests/dom/test_dom.js` |
| AC10 | Apply moves the live blocks once, or writes nothing | `static/js/layout-editor.js` | Apply leaves exactly one note-level undo step; the live block elements are reordered in place with their inner markup unchanged and no clone; an untouched order, or a move then undo, closes with no POST, no dirty mark and no note undo entry; Apply after a stale event refuses and leaves the note unchanged; focus lands in the page (caret at the current block's start), never on `<body>`. `tests/browser/test_layout_editor_browser.js` |
| AC11 | Cancel writes nothing and returns focus | `static/js/layout-editor.js` | Cancel / Esc / × / backdrop all close with the note and its dirty mark unchanged; opened from the edit-bar button (`from:"bar"`), focus returns to `#layout-editor-btn`; opened from the context menu (`from:"menu"`), focus lands in `#viewer-content`; leaving hybrid closes the window cleanly without writing; the header ×, backdrop and Esc write no history entry. `tests/browser/test_layout_editor_browser.js` |
| AC12 | History is per window and restores the current row | `static/js/layout-editor.js`, `static/js/edit-window.js` | Undo is dead at open; one move enables it; ten moves need ten undos; a no-op drop adds no step; a restore reorders the rows, restores the current row (else the nearest preceding, else the first) and writes the counts with no result phrase; `ownsKey` is false during a live drag; the cap is 100; a restore failure writes `The saved state could not be restored` and leaves the order and focus unchanged. `tests/dom/test_dom.js` |
| AC13 | Stale goes read-only with the exact copy | `static/js/layout-editor.js` | After `hybrid:rerendered`, a path change, a replaced/added/removed top-level block or a content-key change in a row, the strip shows `This note changed outside the window.` and `Nothing was applied. Cancel closes the window.`; every tool is `aria-disabled` with the stale cause; history is dead; Apply is disabled and visible; Cancel is focused; the status reads `This note changed outside the window. Nothing was applied.`; Cancel puts the caret at the start of the first block of the new content, else `#viewer-content`. `hybrid:exited` closes the window cleanly without writing (it is not stale). A thrown move restores the HTML and goes stale. `tests/dom/test_dom.js` |
| AC14 | Empty, unsupported and inactive notes refuse honestly | `static/js/layout-editor.js`, `static/js/hybrid.js` | On a note with zero block rows both entries are disabled with `The note has no blocks to reorder.` and `open()` returns `false`; a top-level link-reference definition, HTML comment, multi-element raw-HTML token, or duplicate-key blocks with no identity tie-break disables both entries with `This note can't be reordered safely.` and `open()` returns `false` without dropping anything; when hybrid is inactive or `#viewer-content` is not the live surface the reason is `The note is not ready to edit.` and `open()` returns `false`; an unsaved edit, a newly added/deleted block, a caret placeholder or a zero-byte block still opens; `open()` twice while open focuses the existing window and resets nothing. `tests/dom/test_dom.js` |
| AC15 | Keyboard containment and ARIA are complete | `templates/index.html`, `static/js/layout-editor.js`, `static/js/dialog.js` | Focus order `[maximize] → [close] → [undo] → [redo] → the four tools → current row → Cancel → Apply`; `Tab` on the current row lands on Cancel; `Shift+Tab` lands on To bottom; Tab wraps at the window's ends and the background is inert; the list is `role="listbox"` with `aria-label="Top-level blocks"`, rows `role="option"`; the overlay holds exactly one `[role="status"]`; the notice is not live. `tests/dom/test_dom.js` |
| AC16 | Responsive truth | `static/css/style.css` | At 1280 and 861 all four tools fit with the bar fade off; at 720 the footer wraps (status own row, then hint, Cancel, Apply) and the tools still fit; at ≤520 the window is full screen even with saved geometry (`style.css:7805-7842`), tools and rows are 44, the grip and hint are hidden; no new breakpoint. `tests/browser/test_layout_editor_browser.js` |
| AC17 | No new colour, font family, shadow, z-band, breakpoint or dependency | `static/css/style.css` | The diff adds no hex, no font family, no shadow and no breakpoint; the only new tokens are the three numbers in §10.1; the new sprite symbol is 1.5 stroke on the 16 grid. `tests/dom/test_dom.js` (static check) |
| AC18 | The mockup is self-contained and draws the ten named boards | `docs/ui/layout-editor-mockup.html` | Opens offline with zero network requests; scripting off still shows every board; the toggle re-colours every theme-following board and board 2 stays light; strings present verbatim: `Edit layout`, `Edit layout…`, `The note has no blocks to reorder.`, `This note can't be reordered safely.`, `10 blocks · Block 1 of 10`, `10 blocks · Block 3 of 10`, `10 blocks · Block 8 of 10 — Block moved to position 8`, `1 block · Block 1 of 1`, `120 blocks · Block 58 of 120`, `This block is already first.`, `This block is already last.`, `This block is already at the top.`, `This block is already at the bottom.`, `This note changed outside the window.`, `Nothing was applied. Cancel closes the window.`, `This note changed outside the window. Nothing was applied.`, `Esc cancels` |

Existing tests that constrain the shared chrome and must stay green:
`tests/browser/test_table_editor_browser.js` (bar/history/overflow), `tests/browser/test_list_editor_browser.js`
(the sibling shell), `tests/browser/test_designer_browser.js` (history), and `tests/dom/test_dom.js`.

---

## 13. What not to build

- **No multi-select.** One current row; no checkboxes, no `Ctrl/Cmd`+click, no `Shift`+click, no
  `Ctrl/Cmd+A`, no block drag, no span.
- **No delete and no insert.** The window never creates or deletes a content block (a changed Apply drops only empty zero-byte artifacts, which write no bytes).
- **No indent, outdent, level change or re-parenting.** Blocks are top-level siblings, flat.
- **No section grouping.** Dragging a heading moves the heading line only, never the blocks
  that follow it; no bracket, no collapse, no "section" unit.
- **No nested blocks.** A list, quote or table is one block; its items and cells are not rows.
  Nested lists keep their own `Edit list` window.
- **No in-page block grips, no outline drag, no second editing surface.** The hybrid surface
  keeps its shipped chrome (`hybrid-mode.md` §3); no grip, menu, outline or hover highlight is
  added to the page. No prose edit, rename, formatting or Markdown source in the window.
- **No second scroller, no toolbar in the body, no second toolbar, no per-row menu.**
- **No second live region, no toast, no confirmation dialog.** One status line and the note-level
  undo.
- **No applying state, no spinner, no `aria-busy`.** Apply is synchronous.
- **No clone, no `replaceWith`, no `innerHTML` rewrite** in the Apply path (§6.1), and no
  `innerHTML` for row content (§2.4).
- **No touch drag**; the toolbar is the phone reorder path.
- **No custom tooltip.** `aria-label` + native `title` are the contract (`controls.md` §2.10).
- **No HTML5 drag-and-drop.**
- **No new colour, font, shadow, radius, spacing rung, z-index, breakpoint or dependency**, and
  no `filter: brightness()`.
- **No writing before Apply.** Cancel, Esc, ×, the backdrop, selection and a no-op drop never
  touch the note.

---

## 14. Settled points

| # | Point | Settled as |
|---|---|---|
| U1 | Unit | One **top-level block** = one direct element child of `#viewer-content` that is not an empty caret placeholder or a zero-byte empty block, in document order; nested content is never a row; a heading is one row and dragging it moves the heading line only (§1.2, §2.1) |
| U2 | Selection | Single current row (`role="option"`, `aria-selected="true"`, roving `tabindex="0"`), which is the keyboard, toolbar and drag target; no multi-select (§2.1) |
| U3 | Type and summary | The §2.3 / §2.4 tables; plugin and diagram blocks show the type and their first source line via `NB.blocks.sourceOf`, never rendered SVG or KaTeX text; every string is `textContent` only (§2.3, §2.4) |
| U4 | Row | 27 px at M, 30 at 1.15, 44 at ≤520; padding 3/6; radius 4; grip cell 18; type `--text-sm` muted; summary row role, ellipsis, `title`; current row wash + inset 2 px accent bar, weight 400 (§2.2, §10.1) |
| U5 | Toolbar | Four verbs only — Move up, Move down, To top, To bottom — with the list editor's icons and chords, `aria-disabled` with the exact reasons of §3.3 (§3) |
| U6 | Drag | Grip-only pointer drag, 4 px threshold, one row, proxy chip, 2 px accent line, auto-scroll, `Esc`/`Ctrl/Cmd+Z` cancel, no-op drop adds nothing, touch never drags (§4) |
| U7 | Refusals | Empty note (`The note has no blocks to reorder.`), unsupported layout (`This note can't be reordered safely.`) and inactive surface (`The note is not ready to edit.`) open no window; entries are disabled with the copy; `open()` returns `false`; idempotent while open. Unsaved edits, added/deleted blocks, caret placeholders and zero-byte blocks still open (§1.2, §5.2) |
| U8 | Stale | One in-window read-only state: stale on `hybrid:rerendered`, a path change, a replaced/added/removed block or a row content-key change; notice strip, every tool disabled with the stale cause, Apply visible and disabled, Cancel focused. `hybrid:exited` closes cleanly; a thrown move restores the HTML and goes stale (§5.3) |
| U9 | Apply | Moves the live block nodes in place, one note-level undo step; an unchanged order closes without writing; failure keeps the window open with `Could not apply — the note was not changed` (§6.1) |
| U10 | Cancel and focus | Cancel / Esc / × / backdrop write nothing; Apply lands focus in the page at the current block's start (else `#viewer-content`); Cancel focuses `#layout-editor-btn` when opened from the bar (`from:"bar"`) and `#viewer-content` when opened from the menu (`from:"menu"`) (§6.3) |
| U11 | History | Modal-local stack, snapshot = order + current row, no coalescing, no-op adds no step, `ownsKey: () => !drag`, cleared on close (§7) |
| U12 | Names | Overlay `#layout-editor-overlay`, modal `.layout-editor-modal`, body prefix `ly-*`; ids as AC2; edit-bar button `#layout-editor-btn`; list `#ly-list`; toolbar `#ly-toolbar.edit-bar-toolbar` (§10.1) |
| U13 | Phone | The 520 full-screen rule of the list editor; 44 px tools and rows; grip and hint hidden; footer wraps; toolbar is the reorder path (§9) |

Cross-doc notes: `edit-window.md` §1.1 and `guidelines.md` §4 now list the fifth body and its
ownership row; `list-editor.md`'s cited line numbers remain stale against the current tree
(§11.3 C3).
