# List categories — the reader section band and the list-editor category control

Status: Current spec — pre-implementation (new surface, 2026-12-29). **Phase 1: no
colour.**
Reference mockup: [`list-categories-mockup.html`](list-categories-mockup.html) — dark and
light boards for the reader category (the notes' TODO list), the list-editor category
row and Category picker (valid, invalid, disabled trigger), and the 390 phone. The
mockup is illustrative; this document is normative.

**Normative source.** This document owns the category band, its list-editor row and the
Category picker. It reads [`foundations.md`](foundations.md) (tokens),
[`typography.md`](typography.md), [`controls.md`](controls.md) (field/button ladder,
menu box), [`guidelines.md`](guidelines.md), [`reader.md`](reader.md) §2.4 (list
rhythm), [`list-editor.md`](list-editor.md) (window chrome, row, selection, toolbar).
Mechanism: [`../architecture/list-categories.md`](../architecture/list-categories.md);
feature: [`../requirements/features/list-categories.md`](../requirements/features/list-categories.md).
Where this file and a surface doc disagree on a category pixel, this file wins and that
surface doc is amended (§7).

---

## 0. DOM contract

```html
<!-- category row (source: - **-- Bug --**, or legacy - [ ] **-- Bug --**) -->
<li data-nb-category="1">
  <span class="nb-list-category-title" data-nb-list-category="1">Bug</span>
</li>
<!-- following sibling items: no attribute, no DOM change -->
<li>Login fails when the password is empty</li>
```

| Node / attribute | Rule |
|---|---|
| `li[data-nb-category]` | Category row; no checkbox survives; `list-style: none`. |
| `span.nb-list-category-title` | One text node holding the title; editable in hybrid; own-content host child (first `<p>` for loose items). |
| `data-nb-list-category` | Marker flag for serializer/chrome exclusions. |
| Other items | No category attribute, no colour/tone attribute, no class. |

No colour, tone, palette attribute or colour token is part of phase 1.

---

## 1. Reader category band

A category row replaces a normal bullet/task line with one neutral title band. Items
in its section are untouched.

| Property | Value | Source / token |
|---|---|---|
| Marker column | `li[data-nb-category]` has `list-style: none` and no checkbox; `li[data-nb-category]::before` draws a **solid rectangle** in the marker column at the same offset as a task checkbox: `position: absolute; left: -1.53em; top: 50%; transform: translateY(-50%); width: 1em; height: .4em; border-radius: var(--radius-xs); background: var(--text-muted)` (the `li` is `position: relative`) | replaces the empty marker slot; no checkbox, no glyph inside the title, pointer-events none |
| Row box | `margin: var(--space-2) 0 var(--space-1)` (8 px top, 4 px bottom) — the only list item with a margin; recorded in the reader amendment | separation for the header; other items keep the zero per-item margin |
| Title element | block-level `display: flex; align-items: center; gap: var(--space-2)` (8 px), fills the list content width, starts at the item-text edge | — |
| Padding | `3px var(--space-2)` | band height |
| Radius | `0 var(--radius-sm) var(--radius-sm) 0` with a 3 px left bar | section-header shape |
| Bar | 3 px `var(--border-strong)` on the left edge | neutral structural mark; no colour coding |
| Face | `var(--surface-well)` (or the neutral panel surface token on the reader background) | static neutral wash; no `color-mix` needed |
| Boundary | `box-shadow: inset 0 0 0 1px var(--border)` on the other three edges | hairline |
| Title text | the title as typed; `font-size: 1em` (prose size), weight `--fw-heading` 650, line-height `--lh-tight` 1.2, `color: var(--text-primary)`, `white-space: normal` (wraps); no glyph inside the title | title |
| Section items | unchanged: bullets, numbers, checkboxes, margins, colours | no tint in phase 1 |
| Plain item before first category | unchanged | — |
| Forced colors | `@media (forced-colors: active) { .nb-list-category-title { background: Canvas; box-shadow: inset 0 0 0 1px CanvasText; border-left-color: CanvasText } li[data-nb-category]::before { background: CanvasText } }` | §5 |
| Export / PDF | the export's self-contained stylesheet carries the same neutral rules with its own literals (`base.fg`, `base.border`, `base.panelBg`, `print-color-adjust: exact`) | architecture §5; direct page print is outside the reader contract (`reader.md` §8.1) |

### 1.1 States

| State | Appearance |
|---|---|
| Default | Neutral band, as above. |
| Legacy checkbox source (`- [ ] **-- Bug --**`, U+00A0) | Rendered identically: no checkbox; saved as `- **-- Bug --**` when that list block is edited. |
| No category | Existing list row, pixel-identical to today. |
| Section with no items | Band alone. |
| Adjacent categories | Each band; the second starts a new section. |
| Long title (60 chars) | Wraps inside the band; band grows in height; no horizontal overflow. |
| Hybrid editing | Title text editable in place; extra content, empty or invalid title removes the band and leaves a normal item; no hover/focus chrome of its own. |
| Phone (390) | Band wraps its title; no horizontal scroll. |
| Export HTML / PDF | Same neutral styling from the export's self-contained CSS. |
| Reduced motion / high contrast | No animation; forced-colors fallback above. |

### 1.2 Do not

- Do not add colour, a palette attribute, a tone, or a colour picker in phase 1.
- Do not give a category row a checkbox, bullet, ordinal or collapse control in the reader; the solid rectangle in the marker column is the only marker.
- Do not add a glyph or `#` inside the title or the band.
- Do not change margins/indent/pitch/style of non-category items.
- Do not use a title-derived colour or `color-mix` as a state.

---

## 2. List-editor category row

| Property | Value |
|---|---|
| Slots | canonical `.le-cell`: `.le-select` (18 px), `.le-mark`, `.le-indent`, `.le-text`, `.le-meta` |
| Mark | in `.le-mark`: a solid rectangle (`::before`, `width: var(--space-2)` (8 px), `height: var(--space-1)` (4 px), `border-radius: 1px`, `background: var(--text-muted)`; same slot width as an ordinal/bullet; no checkbox, no done toggle) |
| Title | `.le-text` holds the title; weight `--fw-semibold` 600, `--text-body` (row role); same left edge as other rows |
| Row background | unchanged: only the selection/hover washes |
| Unlabelled row | unchanged |
| Selected / locked | existing row selection and locked styles |
| F2 | edit field holds the title only; commit validates → update; empty or invalid → demote to a normal item with that text (one history step); no `**-- --**` shown |
| Stale | category rows are part of the stale read-only view |
| Drag | dragging a category moves the header row (and thus its section); the drag summary shows the title |

No new column, no title-edge shift exception.

---

## 3. Category picker (list editor)

### 3.1 Trigger

- Sixth toolbar group **Category**, between Select and State: one button
  `#le-category`, `.le-tool` (32 px desktop, 44 px at ≤520), `#nb-icon-category`
  glyph (16 grid, 1.5 stroke), accessible name and tooltip **Category**, no chord (no
  `aria-keyshortcuts`), `aria-expanded` reflecting open state.
- Disabled when the window is stale; when more than one selection root is selected or
  the focused row is locked (`Select one row to set a category.`); or when the target
  row's wrapper is `<ol>` (`Categories are for bullet lists.`). Enabled with no
  selection (focused row, unlocked) or exactly one selected root whose focused row is
  not locked; the target is that row.
- Opens a **non-modal anchored popover** under the button, a child of the modal (not
  the toolbar; the toolbar clips overflow), positioned by measurement.

### 3.2 Panel

| Property | Value |
|---|---|
| Element | `#list-editor-category-picker`, child of the list-editor modal, absolute under `#le-category` measured from its rect |
| Box | `width: 300px`, `max-width: calc(100% - 2 * var(--space-3))`, `--surface-raised`, `1px var(--border)`, `--radius-md` (8), `--shadow-pop`, `--z-popover` (1000), padding `var(--space-3)` — existing picker box (controls §2.9) |
| Role | `role="dialog"` without `aria-modal`, `aria-label="Set category"` |
| Scope line | `.le-category-scope`, `--text-xs`, `--text-muted`: `Current row` |
| Field | `.le-category-field`, single-line at `--control-h-lg` 36 (44 + 16 px font at ≤520), face `--surface-well`, border `--border-strong`, radius `--radius-sm`, `maxlength="60"`, `autocomplete="off"`, `spellcheck="false"`, `aria-label="Category title"`, `aria-describedby="le-category-hint"`, placeholder `Category title`; focus accent border + 3 px `--accent-soft` halo, hover accent border (controls §2.4). Prefill: current category title, else the row's text when `parseTitle` accepts it, else empty; selected on open |
| Buttons | **Apply** (primary, `--control-h-md` 30 / 44 at ≤520): enabled only when the title is valid and (the row is not a category) or (the title differs from the current category); **Remove category** (secondary): enabled only when the target row is a category |
| Hint | `.le-category-hint`, `id="le-category-hint"`, `--text-xs`, `min-height: 1em`, `aria-live="polite"`; normal copy `Saved as **-- Title --**. Up to 60 characters.`; invalid `Use 1–60 characters on one line, without --.` with `role="alert"` and `--danger`; blank while valid (line height kept) |
| Focus | field on open; Tab / Shift+Tab walk field → Apply → Remove category; focus leaving the picker closes it without change; Esc closes and returns focus to `#le-category`; outside pointer closes |
| Window keys | while open, the window ignores keys originating inside the picker and `NB.editWindow` `ownsKey` is false so Ctrl/Cmd+Z is the field's native undo; Enter in the field applies a valid title |
| Stale while open | close the picker and move focus to `#list-editor-cancel` |

### 3.3 Behaviour and copy

| Action | Result |
|---|---|
| Open on a normal row | field prefilled with its valid text (else empty); Apply converts it to a category; Remove disabled |
| Open on a category | field prefilled with its title selected; Apply renames; Remove enabled |
| Valid Apply | `setCategory(title)` for the target row (model only), close, grid updates, footer status; focus returns to `#le-category` |
| Remove category | `clearCategory()` for the target row (normal item with same title text, no checkbox), close, focus returns to trigger |
| Empty / invalid field | Apply disabled, hint error; Enter does nothing; no model change |
| Esc / outside / focus leave | close without change; Esc returns focus to trigger |
| Apply in the list editor | commits category changes first with the other edits in one step; Cancel discards |

Copy (normative):

| State | Text |
|---|---|
| Hint normal | `Saved as **-- Title --**. Up to 60 characters.` |
| Hint valid non-empty | blank (line height kept) |
| Hint invalid | `Use 1–60 characters on one line, without --.` |
| Scope | `Current row` |
| Disabled trigger | `Select one row to set a category.` / `Categories are for bullet lists.` |
| Trigger | accessible name and tooltip `Category` |
| Field | placeholder and accessible name `Category title` |

`setCategory` targets the single target row. A title equal to the current category is a
no-op; Apply closes without change.

### 3.4 Do not

- Do not let the picker write to the note; it edits the window model only.
- Do not add a colour picker, tone preview or colour token; phase 1 has no colour.
- Do not add a chord or a Settings entry.
- Do not trap Tab or nest `NB.dialog`; it is a non-modal popover.
- Do not apply Category to a multi-row selection or a locked focused row.

---

## 4. Tokens

No new colour token and no palette use: phase 1 uses existing neutral tokens only —
`--text-primary`, `--text-muted`, `--text-xs`, `--text-body`, `--danger`,
`--fw-semibold`, `--fw-heading`, `--lh-tight`, `--lh-normal`, `--radius-sm`,
`--radius-md`, `--space-1/2/3`, `--control-h-md/lg/touch`, `--surface-raised`,
`--surface-well`, `--border`, `--border-strong`, `--shadow-pop`, `--z-popover`,
`--accent`, `--accent-soft`.

---

## 5. Accessibility

| Rule | Detail |
|---|---|
| Title is text | The category title is real text in the list item; no `aria-label` or pseudo-element carries it. |
| Structure | The category remains a list item; no heading role is forced on it (the list stays one list). Reading order is the title then its section items. |
| Editing | In hybrid the title is ordinary editable text; no marker island. Extra content/empty/invalid demotes with the caret restored. |
| Picker | Trigger `<button>` with `aria-expanded`; named non-modal `dialog`; field labelled + `aria-describedby`; hint `aria-live="polite"` and `role="alert"` on invalid; Apply/Remove labelled; focus returns to trigger. |
| Focus | Shared field focus (accent border + 3 px wash); window focus ring on buttons; non-modal so Tab always leaves the picker. |
| Touch | 44 px trigger, field, Apply and Remove at ≤520; field 16 px; picker fits the 390 sheet without horizontal scroll. |
| Forced colors | band background Canvas, boundary CanvasText, marker rectangle CanvasText. |
| Export | self-contained export CSS carries the same rules; direct page print outside the reader contract. |

---

## 6. Acceptance criteria (UI)

| ID | Criterion | Verifier |
|---|---|---|
| **U-AC1** | A category row renders as the neutral title band (3 px neutral bar, neutral face, 1 px hairline, weight 650 `--text-primary` title) with a solid rectangle in the marker column at the checkbox offset, no bullet/checkbox, documented margins; non-category rows pixel-identical to before. | `test_reader_syntax_browser.js`; baseline |
| **U-AC2** | No colour, palette attribute or tone is applied to a category row or its section items in any theme. | `syntax`; `dom` |
| **U-AC3** | Category title is editable in hybrid; extra content, empty or invalid title demotes with caret restored; no `contenteditable="false"` island. | `test_hybrid_browser.js` |
| **U-AC4** | Band wraps at 60 chars and 390 px with no horizontal overflow; forced-colors block present; export CSS self-contained. | `syntax`; export suite |
| **U-AC5** | List-editor category rows show the solid rectangle in the mark slot, no checkbox/done, title weight 600 at the standard text edge; F2 edits the title only and demotes on empty/invalid. | `test_list_editor_browser.js` |
| **U-AC6** | Category toolbar group exists between Select and State with one `.le-tool` `#le-category` (32 px / 44 px at ≤520); disabled with the documented reasons; picker is a child of the modal (not clipped), opens under the button, `aria-expanded`, closes on Esc/outside/focus-leave without closing the window; Esc returns focus. | `list` |
| **U-AC7** | Picker copy, validation, disabled Apply/Remove, prefill (category, valid normal row, invalid normal row → empty), no-change Apply match §3.3. | `list` |
| **U-AC8** | Window ignores keys originating in the picker and `ownsKey` is false while open (Ctrl/Cmd+Z is native); focus order/return match §3.2/§5; stale-while-open closes and focuses `#list-editor-cancel`. | `list` |
| **U-AC9** | At ≤520 picker controls are 44 px, field 16 px, fits the sheet; no horizontal scroll. | `list` phone board |
| **U-AC10** | Export HTML/PDF carry the neutral category band; section-scoped export includes it. | export suite |

---

## 7. Amendments to existing surface docs

| Doc | Amendment |
|---|---|
| [`guidelines.md`](guidelines.md) §6 | No list-row exception: category rows use the existing `.le-mark` slot. |
| [`reader.md`](reader.md) §2.4 | Category row: no marker/checkbox, neutral band per §1, 8 px top / 4 px bottom margins, 3 px neutral bar, neutral face, hairline, weight 650 title; section items unchanged; legacy checkbox removed. Pixel change for category rows only. |
| [`list-editor.md`](list-editor.md) §2, §3, §4, §8, §10 | Category row anatomy (neutral mark in mark slot, no checkbox, title weight 600), sixth toolbar group **Category**, picker per §3, `setCategory`/`clearCategory`, section-aware sort and done-to-bottom, mark-done skip, F2 category branch, counts/type badge, focus/ARIA/classes, sprite `nb-icon-category`, width/fit table, `ownsKey`/Esc/stale. |
| [`edit-window.md`](edit-window.md) §3.3, §8.4, §8.7 | Group count five → six (Category between Select and State); non-modal picker Esc precedence and key ownership; stale-while-open focus. |
| [`ui/README.md`](README.md) | Index this spec and its mockup. |

## 8. What not to build

No colour/tone/palette, no colour picker/Settings/config key, no collapsible sections,
no moving a section as a block, no per-item labels, no category sidebar/search/filter,
no chord, no nested dialog, no mobile-only layout, no backend change.
