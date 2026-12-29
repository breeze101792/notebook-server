# Feature: List categories — section titles inside a list

**Date:** 2026-12-29
**Status:** Pre-implementation product definition (design handoff). Phase 1: **no
colour** — the title band is neutral; colour is deliberately deferred.
**Normative inputs:** [`../../architecture/list-categories.md`](../../architecture/list-categories.md)
(syntax, DOM, render pass, hybrid round-trip, list-editor model),
[`../../ui/list-categories.md`](../../ui/list-categories.md) (reader band, list-editor
row and Category picker, tokens, accessibility). Where this document and those
disagree, the architecture and UI documents own the mechanism and the pixels; this
document owns what the feature must do.

---

## 0. One-line definition

A **bullet-list** item whose whole content is a bold `**-- Title --**` run is a
**category**: a section title inside the list, not a task. It heads the following
sibling items at that level until the next category. The syntax is ordinary Markdown
and is the convention already used in
`notebook/computer/projects/webapp/notebook.md` and `dashboard.md`
(`**-- ARCH --**`, `**-- Bug --**`, `**-- Features --**`, `**-- Improvement --**`,
`**-- Done --**`), so those notes work with no migration.

**Phase 1 has no colour.** The category title is styled as a section heading (weight,
band, neutral border); colour coding by title is a later phase and is out of scope here.

---

## 1. Goals

| ID | Goal | Why |
|---|---|---|
| **G1** | **Turn the existing `**-- Title --**` convention into a real section header inside the list.** No checkbox, no bullet, a title look, not counted as a task. | The notes group a 100-item TODO list with bold pseudo-headers marked `[ ]`; categories are currently tasks. |
| **G2** | **Stay standard Markdown.** The syntax is bold text; other renderers show `**-- Title --**` as bold; no new punctuation, no metadata, no migration. Plain lists, task lists, links and wikilinks are unchanged. | Notes stay portable `.md`; existing notes gain the feature without edits. |
| **G3** | **Manage categories in the list editor.** Category rows are headers; edit the title, convert a row to/from a category, and keep sections intact for sort and done-to-bottom. | "also need to update it on list editor." |
| **G4** | **No configuration, metadata, or colour.** Title only; no colour in the note, no Settings entry. | Phase 1; colour is a separate later decision. |

---

## 2. Syntax (normative)

```text
category item := bullet marker [task checkbox] W? "**-- " title " --**" W?
title         := 1–60 characters, single line, no "--", trimmed at both ends
```

| Rule | Detail |
|---|---|
| Bullet lists only | A category is a direct child of a `ul`. In an `ol`, or outside a list, `**-- Title --**` stays ordinary bold text. |
| Whole item | The bold run must be the item's **entire** own content (ignoring an optional leading GFM checkbox, ASCII/NBSP whitespace and a U+200B empty-item placeholder). `- **-- Bug --** fix login` is a normal item with bold text. |
| Bold only | The DOM shape is one `<strong>`/`<b>` whose text is `-- Title --`; no other inline element inside it and no sibling text. |
| Checkbox accepted | `- [ ] **-- Bug --**` and `- [x] **-- Done --**` are categories for compatibility with existing notes (including the U+00A0 between checkbox and bold in `notebook.md`). The checkbox is not a task state: it is removed from the rendered DOM and on canonical save (`- **-- Bug --**`). |
| Escaped dashes | `**\-- Bugs --**` unescapes to `-- Bugs --` in the DOM and is recognised; canonical save `**-- Bugs --**`. |
| Title | Trimmed; 1–60 characters; single line; may not contain `--`. Markdown inline punctuation in the title is escaped on save so the bold run round-trips as one text node. |
| Frozen raw HTML | Items inside a `[data-hybrid-raw-html]` block are never converted, styled or rewritten. |
| Other renderers | `**-- Title --**` is standard bold text. Existing notes keep working everywhere. |

### 2.1 Sections

A category row heads the following **sibling** `li` items of its `ul` until the next
category row or the end of that list. Items before the first category are
uncategorised. Nested items under a section item are part of that item; a nested
category heads its own following siblings at its level. Sections are positional
(no DOM marker, no tint in phase 1).

A category row is not a task: no bullet, no checkbox, not counted by done,
done-to-bottom or mark-done. It is selectable, movable, indentable (within a `ul`) and
deletable like a row.

---

## 3. Scope

| Must have | Should have | Out of scope (phase 1) |
|---|---|---|
| Recognise `**-- Title --**` in a `ul` item as a category in view, live preview, hybrid and export, including the checkbox form. | Typing or pasting the source form in hybrid creates a category and round-trips. | Colour of any kind (title-derived or chosen); Settings; `config.json` keys. |
| Category row renders as a neutral title band (no bullet/checkbox); section items are untouched. | Neutral band carried in the exported standalone HTML/PDF stylesheet. | Collapsible sections; moving a category as a whole block. |
| Plain Markdown, task lists, links, wikilinks and existing notes unchanged; no migration required. | Copy/paste of a category row keeps it a category. | Labels/tags per item; category filter/search; sidebar view; graph. |
| List editor: category rows shown as headers, title edit (F2 and picker), convert row to/from category, section-aware sort and done-to-bottom, not a task. | Category-aware status strings and picker validation copy. | Backend, API, config, database changes. |
| Accessibility: category title is real text; picker is keyboard operable. | Category title in the list-drag chip summary. | Direct browser print of the page (export PDF is the print path). |

---

## 4. Flows

### F1 — Existing note opens

1. `notebook.md` opens; `- [ ] **-- ARCH --**`, `- [x] **-- Done --**`, `- [ ]  **\-- Bug --**` (with U+00A0) render as category bands, no checkbox, not tasks.
2. Following items are untouched; items before the first category stay normal.
3. Saving without edits writes nothing; the file bytes stay as they are.

### F2 — Author in source mode

1. The user types `- **-- Bug --**` and the items below it.
2. The preview shows the category band; the following items remain normal list items.
3. Saving writes `**-- Bug --**` unchanged (checkboxes on old category lines are dropped only when that list block is re-serialised by an edit).

### F3 — Author in hybrid mode

1. In a bullet list item whose own content is empty (an empty item's `\u200B` placeholder is ignored), the user types `**-- Bug --**` (the existing bold rule makes the strong run).
2. The item becomes the category title `Bug`; the `**-- --**` markers are not shown; caret sits at the end of the title; the next line is a normal item in the section.
3. Saving writes `**-- Bug --**` unescaped. Pasting the same text or a copied category row follows the same rule.

### F4 — Manage in the list editor

1. **Edit list…** opens; category rows show a neutral section mark and the title, with no checkbox/ordinal.
2. With one target row (focused row, or one selected root) → **Category** opens the picker.
3. The picker has a Title field and **Apply**; editing an existing category renames it, otherwise it converts the row into a category. **Remove category** turns a category row into a normal item with the same title text.
4. F2 on a category row edits its title directly; clearing or invalidating the title removes the category and leaves a normal item with that text.
5. Apply writes the category change with the other edits in one step; Cancel discards it.

### F5 — Section behaviour

- **Sort A→Z / Z→A:** sorts items within each section at the focused row's level; category rows stay where they are. Disabled when no section has two items to sort.
- **Done to bottom:** moves done items to the end of their own section at every level; category rows stay.
- **Mark done/open:** skips category rows; counts and messages count only non-category task rows.
- **Move / indent / outdent / drag:** moves the row; moving a category changes which following siblings it heads; moving an item across a category changes its section.
- **Delete a category:** removes the title row; its following sibling items join the preceding section (or stay uncategorised if it was first). Its nested child items are deleted with it, like any row's children.
- **Merge barriers:** a category is never merged with an adjacent row (Delete at the end of the row before it / Backspace at the start of the row after it are no-ops); Backspace at the start of a category title demotes it to a normal item in place instead of lifting the list item.

### F6 — Export

Exported HTML and PDF show the neutral category band with no checkbox, including
section-scoped export.

---

## 5. Edge cases

| Case | Required behaviour |
|---|---|
| `- [ ] **-- Bug --**` / `- [x] **-- Done --**` | Category; checkbox removed from rendered DOM; canonical save writes `- **-- Bug --**` when that list block is edited. |
| `- [ ] \u00A0**\-- Bug --**` (from `notebook.md`) | Category `Bug`; NBSP and checkbox removed; canonical `**-- Bug --**`. |
| `- **\-- Bugs --**` | Category `Bugs`; canonical `**-- Bugs --**`. |
| `- **-- Bug --** fix login` | Normal item with bold text, not a category. |
| Two bold runs / inline element inside strong / extra text after | Not a category. |
| Title containing `--`, > 60 chars, empty `**--  --**` | Not a valid category; plain bold item. |
| `**-- Bug --**` paragraph or item in an `ol` | Unchanged bold text, not a category. |
| Empty bullet item with `\u200B` placeholder | Whole-content check ignores and removes the placeholder; typing `**-- Bug --**` makes a category. |
| First item in a list has no category | Unchanged. |
| Category with nested children / nested list under a section item | Children stay with their item; nested category heads its own level. |
| Two adjacent categories | Second starts a new section; the first has an empty section. |
| Moving a category | Title row moves alone; following siblings at its new level belong to it. |
| Deleting a category | Following sibling items are not deleted (sections merge per F5); nested child items are deleted as for any row. |
| Sort / done to bottom | Within sections only; category rows never move. |
| Ordered list | No category recognition; a picker Category action on an `ol` row is refused. |
| Backspace at start of a category title | Demotes to a normal list item in place; does not lift the item out of the list; one undo restores. |
| Merge from the row before/after a category | Refused (no content moves into the category). |
| Edit-bar Task/paragraph on a category | Refused; the category stays a bullet-list item without a checkbox. |
| Enter on a category row | Never splits the title. In a list that contains task items (checkboxes), it inserts a new empty task item (with checkbox) below the category; in a plain bullet list it inserts a plain item below. The category stays intact. |
| Typing after the title span | Deferred reconcile demotes the category to a normal item with the typed text. |
| List editor F2 on category | Title only; empty/invalid demotes to a normal item with that text; one history step. |
| List editor category picker | Requires one target row (not locked; at most one selection root; wrapper `ul`); disabled with reason otherwise. |
| Frozen raw-HTML list | Never converted/styled; **Edit list…** hidden and `open()` refuses the container. |
| Existing note with `**-- Title --**` | Renders as category; saving without edits writes nothing. |
| Other Markdown viewer | Shows `**-- Title --**` as bold; no category styling. |

---

## 6. Acceptance criteria

Verifiers: `dom` = `tests/dom/test_dom.js`; `syntax` =
`tests/browser/test_reader_syntax_browser.js`; `hybrid` =
`tests/browser/test_hybrid_browser.js`; `list` =
`tests/browser/test_list_editor_browser.js`; `export` = the export suite.

| ID | Criterion | Verifier |
|---|---|---|
| **AC1** | A `ul` item whose whole own content is one bold `-- Title --` run (after an optional checkbox and ASCII/NBSP/ZWS whitespace) renders as a category: no bullet, no checkbox, title text, neutral band; the checkbox and whitespace are removed. | dom, syntax |
| **AC2** | Non-matches stay normal: trailing text, multiple runs, inline content, invalid/empty/too-long title, title with `--`, `ol` items, paragraphs, frozen raw HTML. | dom, syntax |
| **AC3** | Section membership is positional; section items have no category attributes and their pixels are unchanged. | syntax, dom |
| **AC4** | The note stores only the title; a no-edit hybrid enter/exit issues no write and leaves bytes unchanged; a legacy checkbox form is canonicalised for the whole list block when that block is edited. | dom, hybrid |
| **AC5** | Typing or pasting `**-- Title --**` as an item's whole content in hybrid (ignoring/removing the ZWS placeholder) creates the category DOM with caret at the title end, and saves `**-- Title --**` unescaped; copied category rows paste back as categories. | hybrid, dom |
| **AC6** | Editing a category title in hybrid updates the row; extra own content, empty or invalid title demotes to a normal item and restores the caret; final trim on save keeps I10 equal; undo restores. | hybrid |
| **AC7** | View, live preview, hybrid, saved-render comparison and export produce the same category DOM with fixed attribute order; I10 passes after typing, promotion, demotion and list-editor changes. | dom, hybrid |
| **AC8** | Category rows are merge barriers, refuse Task/paragraph conversion and are demoted (not lifted) by Backspace at the title start; Enter inserts a new task item below when the list contains task items (plain item in a plain list) without splitting the title; indent/move/paste/delete never corrupt a category. | hybrid |
| **AC9** | Exported HTML/PDF carry self-contained neutral category styling, including section-scoped export. | export |
| **AC10** | List editor shows category rows as headers (no checkbox/ordinal, neutral mark, title weight 600 at the standard text edge), treats them as non-tasks for counts/mark-done/done-to-bottom, and F2 edits the title via the category branch (demoting on empty/invalid). | list, dom |
| **AC11** | The Category picker converts the single target row to a category (valid title), renames an existing category, refuses invalid/empty titles with the documented copy, and Remove category converts it to a normal item with the same text; disabled with the documented reasons for locked focus, multi-root selection or an `ol` row. | list, dom |
| **AC12** | Category changes are in plan/signature/history, undo/redo as one step, discarded by Cancel, committed before done/prose/moves in Apply, and an unchanged window stays a no-op; converting a task clears its done state and pending prose edit. | list, dom |
| **AC13** | Sort computes a complete level order per section (category rows stay, no row dropped); done-to-bottom moves done items within their section; mark-done skips categories; counts/type badge exclude them; move/indent/delete follow §4 F5. | list, dom |
| **AC14** | Category picker is a non-modal popover inside the modal (not clipped by the toolbar): focus to title field, Tab walks controls and leaving closes, Enter applies valid title, Esc closes only the picker and returns focus; Ctrl/Cmd+Z in the field is native; window ignores keys inside; stale-while-open closes and focuses Cancel. | list |
| **AC15** | Accessibility: category title is text; no colour-only meaning; picker has labelled field/buttons and inline error; focus and forced-colours rules hold. | syntax, list |
| **AC16** | No backend/API/config/search/graph change; search matches the `**-- Title --**` source; list-drag summary shows the category title. | dom, backend |
| **AC17** | Plain Markdown, task lists, links, wikilinks and existing uncategorised lists are unchanged; the reader list rhythm keeps indent/pitch outside category rows; baseline and list-editor suites updated and green. | syntax, list |
| **AC18** | Frozen raw-HTML lists are never converted or edited: `apply`/`set`/`promote`/`reconcile` skip them; the list editor refuses them and the hybrid **Edit list…** entry is hidden there. | dom, list |
