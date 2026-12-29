# List categories — syntax, render pass, hybrid round-trip, list-editor model

Status: Pre-implementation design (2026-12-29, revised after challenger review; **phase 1
= no colour**).
Requirements: [`../requirements/features/list-categories.md`](../requirements/features/list-categories.md).
UI spec: [`../ui/list-categories.md`](../ui/list-categories.md).
Related: [`markdown.md`](markdown.md), [`hybrid-editing.md`](hybrid-editing.md),
[`list-editor.md`](list-editor.md), [`../ui/list-editor.md`](../ui/list-editor.md).

---

## 0. Decision

The category syntax is the notes' existing bold-dash convention inside a **bullet**
list:

```markdown
- **-- Bug --**
- [ ] **-- ARCH --**
```

A `ul` item whose whole own content is one `<strong>`/`<b>` containing `-- Title --`
becomes a **category row**: no bullet, no checkbox, a neutral title band. The
following sibling items at that level are its **section** for list-editor
sort/done-to-bottom; their DOM is untouched. A checkbox form
(`- [ ] **-- Bug --**`) is accepted and removed from the rendered DOM. Title text is
normal editable text in hybrid. Ordered lists (`ol`) never create categories (this
avoids list-counter gaps and ordinal drift).

**No colour in phase 1.** The band uses neutral UI tokens only (no tag palette, no
derived tone, no colour in the note or config). The DOM leaves a clean place to add
colour later; that is a separate decision.

Rejected alternatives:

| Alternative | Why rejected |
|---|---|
| Tinting section markers / title by a tone now | Colour is deferred; a stored per-item tint also goes stale on every structural edit and breaks I10. |
| A new punctuation marker | The notes already use `**-- Title --**`; zero migration and standard Markdown everywhere. |
| Headings inside list items (`- ### Title`) | A heading is a block child; the hybrid caret and list-editor prose run cannot treat it as one editable run. |
| Categories in ordered lists | Native `<ol>` counters count a marker-less item, leaving a numbering gap; `ul` only keeps this simple. |

---

## 1. Module `static/js/list-categories.js` (`NB.listCategories`)

One new module, IIFE, loaded before `viewer.js`. Registered in
`templates/index.html` (before `viewer.js`), `static/sw.js` `PRECACHE` + `CACHE`
bump, the jsdom harness list before `viewer.js`, and the frontend module table. Not a
`NB.blocks` renderer.

### 1.1 PROVIDES

```text
parseTitle(text) -> string|null
apply(root) -> number
read(li) -> { title }|null
set(li, title|null) -> boolean
promote(li) -> boolean
reconcile(li, opts?) -> boolean
```

| Function | Contract |
|---|---|
| `parseTitle(text)` | Trim; valid = 1–60 chars, single line, no `--` substring. Returns trimmed title or `null`. One rule for render, hybrid, picker and F2. |
| `apply(root)` | Idempotent pass (§2, §3): skip `[data-hybrid-raw-html]`; recognise `ul` category items (ignoring a leading checkbox and whitespace/U+00A0/U+200B placeholders); convert; normalise existing category rows; demote invalid/empty/extra-content rows. Returns number converted. |
| `read(li)` | The title from the item's **own-content** category title span, or `null`. Own-content host: first `<p>` for a loose item, else the `li`. Never a nested item's title. |
| `set(li, title\|null)` | Live DOM mutation for the list editor/hybrid. Refuses on `[data-hybrid-raw-html]`. With valid `title`: remove direct checkbox and **all** whitespace/NBSP/ZWS prefix text, remove existing category markers/strong/title spans, insert one title span via the shared builder into the own-content host (**first `<p>` for a loose item**, else the `li`), set `data-nb-category="1"`. With `null`: remove `data-nb-category` and unwrap the title span to plain text (normal item with the same text; a source checkbox stays removed). Invalid title returns `false`. Returns `true` only when DOM changed. Nested lists untouched. |
| `promote(li)` | Hybrid input/paste: refuse `[data-hybrid-raw-html]`; if the item is a `ul` child with no category and its own content (after optional checkbox, whitespace/NBSP and `\u200B` placeholders) is one strong/b matching `parseTitle`, convert through the shared builder, remove the placeholder/checkbox, return `true`. |
| `reconcile(li)` | Deferred post-input pass and pre-serialization. If a category title span exists and extra own content appeared, or the trimmed title is empty/invalid, demote: remove `data-nb-category` and unwrap the span to plain text, restoring the caret offset. When `opts.final` (pre-serialization/snapshot), trim the span's leading/trailing whitespace and clamp the caret; during typing it does not trim so `Bug fix` can be typed. Returns changed. |

**Shared builder** (`buildTitle(li, title)`): remove existing `data-nb-category`
first (fixed attribute order for `canonicalSubtree`), then set
`li.setAttribute("data-nb-category","1")`, create/replace the span with
`className="nb-list-category-title"`, `setAttribute("data-nb-list-category","1")`, one
text node. `apply`, `promote`, `set`, `reconcile` all use it.

### 1.2 REQUIRES

None (DOM only).

### 1.3 OWNS

The regex/title grammar, DOM shape, checkbox/placeholder removal, builder.

---

## 2. DOM contract

### 2.1 Recognising a category

Only direct children of a `ul` (parent tag `UL`; not `ol`). Own-content start: after
an optional direct checkbox (in the `li` or first `<p>`), skip text nodes that are
only ASCII whitespace, U+00A0 (the notes have `- [ ] \u00A0**-- Bug --**`) or U+200B
(the empty-item placeholder). The **entire** remaining own content of the host must be
one `<strong>` or `<b>` with no other element/text (nested `ul` are separate children
and do not disqualify) whose text matches the `-- Title --` wrapper and a valid
`parseTitle`. Trailing text or another inline element disqualifies.

On match: remove the checkbox and the whitespace/NBSP/ZWS text between it and the
strong; replace the strong with the title span via the builder. If an existing title
span's row has extra own content or an invalid/empty title, demote (remove
`data-nb-category`, unwrap span to text). Frozen raw HTML (`[data-hybrid-raw-html]`
ancestor) is skipped.

### 2.2 Rendered shape

```html
<li data-nb-category="1">
  <span class="nb-list-category-title" data-nb-list-category="1">Bug</span>
</li>
<li>Login fails when the password is empty</li>
<li>Add retry to the file upload</li>
```

| Node / attribute | Rule |
|---|---|
| `li[data-nb-category]` | Category row only; `list-style: none`; no checkbox; not a task. |
| `span.nb-list-category-title` | Own-content host child (first `<p>` for loose items); one text node; editable in hybrid (no `contenteditable="false"`). |
| `data-nb-list-category` | Marker flag for serializer and chrome exclusions. |
| Section items | **No attribute and no DOM change.** Section membership is positional and only the list editor derives it for sort/done-to-bottom. |
| `data-hybrid-authored` | Never on the title span; `markRawHtmlBlocks` excludes `[data-nb-list-category]`. |
| Colour | None in phase 1: no `data-tag-color`, no tone attribute, no palette class. |

### 2.3 Sections

A section is the following sibling `li`s of a `ul` after a category row until the next
category row or the end of that list, plus their descendants (nested lists under
them). Items before the first category are uncategorised.

---

## 3. Render pipeline

`NB.hybrid.markRawBlockProvenance(root)` (exported from `hybrid.js`, guarded with
`NB.hybrid &&` because viewer loads first) marks authored raw block elements.
`markRawHtmlBlocks` calls it and skips `[data-nb-list-category]` spans. Viewer and
export strip the block marker after the pass.

| Path | Order |
|---|---|
| `viewer.js` `render()` | parse → provenance mark → `stripTaskItemSpaces` → `NB.listCategories.apply(viewerContentEl)` → strip marker |
| `hybrid.js` `enter()` | preview DOM reused (categories already converted); no upgrade needed; if source-form strongs remain, `apply` runs before `active`/baseline |
| `hybrid.js` `renderMarkdown()` | parse → `markRawHtmlBlocks` → `stripTaskItemSpaces` → `apply(viewerContentEl)` |
| `hybrid.js` `normalizeForComparison(root)` | `markRawHtmlBlocks` → `stripTaskItemSpaces` → `apply(root)` |
| `export.js` `renderInto(host)` | parse → provenance → `stripTaskItemSpaces` → `apply(host)` → strip marker |

`ai.js`, `app.py`, search, graph and `/agent.md` do not change.

### 3.1 Hybrid editing rules

**Title editing.** The title span is ordinary editable inline text. The deferred
post-input pass (same `setTimeout(0)` path as inline rules, never synchronously inside
`input`) calls `NB.listCategories.reconcile(caret li)`:

- valid title → no structural change; nothing to tone;
- extra own content outside the span (typing/paste after the title), invalid title
  (`--`), empty → demote (remove marker attrs, unwrap span to plain text, restore caret
  to the same offset);
- before serialization/snapshot (`domToMarkdown`/save check) call `reconcile(li,
  {final:true})` for every category row to trim leading/trailing title whitespace and
  clamp the caret; saved render's `apply` also trims, so I10 compares equal.

**Typing/pasting a category.** The existing bold input rule produces
`<strong>-- Title --</strong>`; after input `promote(caret li)` converts when it is the
whole own content (placeholder U+200B/NBSP/checkbox removed). Plain-text paste into an
item runs `promote`. HTML-list paste: `sanitizePastedNode` must **not** unwrap a category
title span — add a special case preserving `span[data-nb-list-category]` and its text
inside a pasted `li`, then run `apply` over the pasted items; a pasted
`<strong>-- Title --</strong>` converts too. Copy/cut of a category row pastes back as a
category.

**Guards for existing hybrid mutations (category rows are structural).**

| Path | Rule |
|---|---|
| Merge across a boundary (`taskItemForDeleteKey`, `mergeTaskItemAtEdge`, `joinListItemInto`, list-item merge/delete handlers) | A category row is a **merge barrier**: Delete at the end of a row before a category and Backspace at the start of a row after a category are no-ops (no content moved into/out of a category, no checkbox removed). |
| Backspace at the start of a category title / marker strip (`blockMarkerStripTarget`, `stripBlockMarker`, `stripListItemToParagraph`) | Never lift a category out of the list (that would move the span into a `<p>`). Instead demote it to a normal list item in place (one undo step); a second Backspace follows normal item behavior. `stripListItemToParagraph` also refuses a category row by other paths. |
| Edit-bar list-type (`setListItemType`, `listItemToParagraph`) | On a category row, Task and paragraph/list-removal conversions are refused (no-op); Bullet/Number keep the category. Category rows never gain a checkbox. |
| Typing/paste adding content after the title span | Deferred reconcile demotes. |
| Enter / split (`insertEmptyListItemAbove`, native split) | Enter on a category row never splits the title: it inserts a new empty sibling **below** the category. If any sibling item in the containing `ul` is a task (has a checkbox), the new item is a task item (`insertEmptyTaskItem`); otherwise it is a plain bullet item. The category stays intact above it. |
| Indent/outdent/move/paste/delete | Categories are normal rows for structure; nothing to recompute (no tint). Deleting a category row deletes its nested children as any row delete does; its following sibling items are **not** deleted (they join the preceding section or become uncategorised). |
| Empty-item placeholder | A category row is never empty (invalid/empty demotes). New empty items keep the existing ZWS placeholder, which the whole-content check ignores and removes on promotion. |

**Splice granularity.** Hybrid saves per top-level element; a whole `<ul>` is one
element. Editing any item in a list block re-serialises the whole block, so every
legacy `- [ ] **-- Bug --**` category in that block loses its checkbox at once (a
one-time canonicalisation on the first edit of that list). A no-edit enter/exit writes
nothing.

### 3.2 Serializer / write-back

- `markRawHtmlBlocks` / `isAuthoredRawElement` / `chromeNodeKind`: exclude
  `[data-nb-list-category]` spans (never marked authored, never unwrapped).
- Turndown rule `list-category`: span → `"**-- " + escape(title) + " --**"` raw;
  escape `\ * _ ` [ ] < >` in title so the bold run round-trips as one text node;
  title cannot contain `--`.
- `li` `data-nb-category` is ignored by Turndown's list rule. No checkbox survives on
  a category row.
- `normalizeForComparison` applies categories; builder removes/sets `data-nb-category`
  in fixed order; no section attributes; I10 holds after typing, promotion, demotion,
  title edit, list-editor changes and list-block canonicalisation.
- Typing `**-- Title --**` as literal text is promoted before snapshot; the serializer
  does not rewrite arbitrary text.

---

## 4. List editor (`static/js/list-editor.js`)

### 4.1 Model/planner

- `buildModel`: `row.category = NB.listCategories.read(node)?.title ?? null`;
  category rows have `done = null` (not tasks).
- `rebuildPlan`: `categories: {}` map over rowOrder (`string|null`); wrappers/order/depth
  unchanged.
- `signatureOf` includes `categories`; history snapshot includes `category`.
- `ownText`/`labelTextOf`: category row title = `row.category`; live ownText reads the
  title span text (span kept).
- Counts/type badge: category rows are excluded from task/`N items` counts and from
  `typeBadge`'s task-list classification (`every(done !== null)` must skip them);
  status strings for sort/done count only non-category rows.

### 4.2 Verbs and sections

- `setCategory(title)` / `clearCategory()` target **the focused row only when it is
  not locked and the selection has at most one root**; disabled otherwise with
  `Select one row to set a category.` (`focusId` on a locked descendant disables).
  Refused on a row in an `<ol>` (disabled with `Categories are for bullet lists.`).
  `setCategory` validates, sets `row.category=title`, sets `row.done=null`, and clears
  any pending `state.edits` for that row. `clearCategory` sets `row.category=null`,
  clears pending edits (the title text remains via DOM unwrap), `done` stays null.
  Neither touches the live `<li>` until Apply.
- F2 on a category row is a **category edit branch**, not `runCapture`/`writeRun`:
  `editRow` detects `row.category !== null` before the sanitized-run guard, opens the
  field with plain title text; `onEditPaste` inserts plain text; commit parses:
  - valid changed title → `row.category=title`; delete `state.edits` entry;
  - empty or invalid → `row.category=null` and `state.edits.set(id, escapedPlainText)`
    (empty string for empty) so Apply writes the text as a normal item after the marker
    is removed. One history step.
  Picker Apply still refuses invalid titles; F2 demotes.
- Sections in sort/done-to-bottom: derive from row order at the focused level (leading
  uncategorised section + runs after each category). `sortRows` computes a **complete
  new level order** (each section sorted independently, category rows at their
  positions, descendants with their parents) and feeds the full order to the reorder
  machinery — never call `reorderLevel` with a partial list (it drops omitted rows). No
  change → false/no history step; `toolReasons` enables sort only when some section has
  ≥2 non-category rows; status count = non-category rows moved. `doneToBottom` moves
  done items to the end of their own section at every level with the existing
  block-walk (descendants move with them), category rows stay; unchanged → no step.
  `markDone` skips category rows and counts non-category task rows only. Move/indent/
  outdent/drag/delete keep existing rules; category row has no tint to recompute.
- `commitPlan` order: category changes first (`set(node, cat)` or `set(node, null)`),
  then done (category rows null skipped), then prose writes (edits cleared for
  converted rows), moves/wrappers, `onContentChange()`. A category-only plan writes;
  unchanged window no-op. `set(node,null)` unwraps to old title; a demote edit's
  `writeRun` replaces that run with the new plain text.
- `open()` refuses a container inside `[data-hybrid-raw-html]`; hybrid **Edit list…**
  hidden for such an item.

### 4.3 UI wiring and key handling

- Toolbar group **Category** between Select and State, one `#le-category` button;
  picker `#list-editor-category-picker` is a **child of `.settings-modal`** (not the
  toolbar; `.edit-bar-actions` clips overflow) positioned by measured
  `getBoundingClientRect()` under `#le-category`; 300 px, existing menu box tokens.
- `TOOLS` entry `{id:"le-category", name:"Category", chord:null}`; `syncToolbar` must
  not append `(undefined)` and must omit `aria-keyshortcuts`; click opens picker before
  `dispatchTool`; `toolReasons` includes disabled/stale/multi-root/ordered reasons.
- `NB.editWindow` `ownsKey` predicate becomes `() => !drag && !editing && !pickerOpen`
  so Ctrl/Cmd+Z in the title input is native; `onOverlayKeydown` lets the picker consume
  Esc/keys first (target inside picker → picker handles; Esc closes picker, second Esc
  reaches the window). Stale while open closes picker and focuses
  `#list-editor-cancel`. Focus per UI spec.
- `docs/ui/list-editor.md` / `edit-window.md` amendments cover group count, picker,
  key handling, model, section verbs, counts/type badge, classes and `nb-icon-category`.

---

## 5. CSS landing

`style.css` beside list/task rules; self-contained copy in `exportCss` (its own
literals: `base.fg`, `base.border`, `base.panelBg`, etc. — no app CSS variables):

- Category row: `li[data-nb-category] { list-style:none; position:relative; }`; a
  solid rectangle in the marker column (`li[data-nb-category]::before`, same -1.53em
  hang as the task checkbox: `width:1em; height:.4em; background:--text-muted;
  pointer-events:none`); title band with neutral tokens (3 px `--border-strong` left
  bar, `--surface-well`/neutral wash, 1 px `--border` hairline, weight 650
  `--text-primary` title, no glyph inside the band) per UI spec; category row margins
  per UI spec. The list-editor mark slot uses the same solid rectangle (8×4 px).
- No other item changes; no tag palette, no colour token, no marker tint.
- Forced-colors block restores Canvas/CanvasText.

---

## 6. Verification map

| Requirement | Verifier / pin |
|---|---|
| AC1, AC2 (recognition/non-matches/ol/raw/NBSP/ZWS) | `test_dom.js` fixtures incl. NBSP/U+200B, `ol` plain, frozen raw HTML; `syntax` |
| AC3 (sections positional, no DOM change on items) | `dom`; `syntax` unchanged item pixels |
| AC4 (no note metadata, no-op, block splice) | `test_dom.js` hybrid round-trip; block canonicalisation |
| AC5/AC6/AC7 (hybrid flows, I10, builder order) | `test_hybrid_browser.js`; `test_dom.js` typed/pasted, demote/caret, final trim, copy/paste category |
| AC8 (mutation guards) | `test_hybrid_browser.js`: merge barrier, Backspace demote, list-type refusal, split/indent/move/delete |
| AC9 export | export suite standalone neutral band + PDF rules |
| AC10–AC14 list editor | `test_list_editor_browser.js`; `test_dom.js` model/plan/signature/commit, F2 branch, full-order sort, done-to-bottom, counts |
| AC15 a11y | keyboard path; forced-colors presence |
| AC16 no backend | diff; drag summary |
| AC17 compat/baseline | reader baseline; existing list/task fixtures |
| AC18 raw HTML | apply/set/promote/reconcile no-op; open refuses; menu hides |

Additional pins: jsdom module list; sw CACHE bump; picker inside modal + `ownsKey`;
locked/multi-root/ordered disable; category copy/paste fixture.

## 7. Files the implementation touches

| File | Change |
|---|---|
| `static/js/list-categories.js` | new module (§1) |
| `templates/index.html` | script before `viewer.js`; Category toolbar group; picker inside `.settings-modal`; `nb-icon-category` sprite |
| `static/sw.js` | `PRECACHE` + `CACHE` bump |
| `static/js/viewer.js` | provenance mark → `apply` → strip in `render()` |
| `static/js/hybrid.js` | export `markRawBlockProvenance`; render/enter/normalize/apply calls; chrome/raw exclusions; input/paste promote; sanitizer category preserve; deferred reconcile + final trim; merge barriers, Backspace demote, list-type/paragraph guards; Turndown rule |
| `static/js/export.js` | `apply` + marker strip; self-contained category CSS |
| `static/js/list-editor.js` | category row/plan/signature/history/commit; `setCategory`/`clearCategory` (done/edits clearing, ol refuse); F2 category branch; full-order section sort + done-to-bottom; counts/typeBadge; picker/TOOLS/click/stale; `ownsKey`; raw open guard |
| `static/js/list-edit.js` | drag summary: category title text works; no change otherwise |
| `static/css/style.css` | neutral category band rules, forced-colors; no marker tint |
| `tests/dom/test_dom.js`, browser suites, baseline | §6 |

`CLAUDE.md` updated by `build`; no AI prompt/`agent.md` fence entry.
