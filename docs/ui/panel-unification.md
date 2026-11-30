# Side-panel unification — one list, one empty block, one row

Status: Current spec — pre-implementation.

**Normative source.** This document owns the shared **scroller**, **empty block** and **row box**
for the side-panel views, and the order they land in. It reads
[`side-panel-views.md`](side-panel-views.md) §1.4-§1.5 (the geometry it enforces),
[`guidelines.md`](guidelines.md) §2.1 (the row contract) and each view's own doc for what stays
local. Where a surface doc and this file disagree about a value, the surface doc wins and this
file is wrong.

**Why.** The views grew one at a time; the specs now describe one list and one empty block, while
`style.css` holds six scrollers in three shapes and five empty blocks in two. The Tags row already
proves the way out: it reuses `.tab-item`, so it cannot drift from the Tabs row.

---

## 1. What the code has today

| # | Finding | Evidence |
|---|---|---|
| 1 | Six scrollers, three shapes: `.pinned-view-list` and `.bookmarks-list` `padding: 0 4px 6px`; `.recent-list` `0 6px 8px` with `overflow: auto`; `.sessions-list`, `.tabs-list`, `.tags-list` `display:flex; gap: 2px; padding: 6px 6px 10px`. Only the last two set `scrollbar-gutter` | `style.css:3519`, `:3553`, `:4556`, `:10040`, `:10304`, `:10500` |
| 2 | Four identical drop outlines, one per draggable list | `:3503`, `:3592`, `:10179`, `:10335` |
| 3 | Five empty blocks, two designs: Pinned, Bookmarks and Recent use `10px 12px / .86rem / italic`; Search and Tags use `--space-6 --space-4 / --text-ui` | `:3527`, `:3561`, `:4585` vs `:5009`, `:10610` |
| 4 | Four row boxes: `.bookmark-row` (`gap:4; 3px 6px`), `.recent-row` (baseline), `.session-row`, `.tab-item` (`min-height:30; 3px 6px 3px 10px`) | `:3572`, `:4563`, `:10063`, `:10336` |
| 5 | Helpers re-implemented per module: `baseName` ×7, `cssEscape` ×4, `treeHas`/`treeHasPath` ×7, `isPhone` ×6 | `activity.js:988`, `bookmarks.js:403`, `sessions-page.js:156`, `sidebar.js:1208`, `tabs.js:120`, `tabs-view.js:540`, `tags-view.js:97`, and the four `cssEscape` copies |
| 6 | Token literals in view CSS: 12 `.86rem`, 43 `2px solid var(--accent)`, 11 `margin-right: 8px` | whole file |

Already shared and not in scope: `.panel-header`, `.panel-title`, `.panel-header-actions`
(`:609`), `NB.menu`, `NB.dialog`, and `.tab-item` itself.

---

## 2. The target

| Piece | Class | Owner |
|---|---|---|
| Scroller | `.panel-list` — `flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden; margin-right: var(--space-2); scrollbar-gutter: stable` | this doc |
| Column stack | `.panel-stack` modifier — `display: flex; flex-direction: column; gap: var(--space-hair)` | this doc |
| Drag target | `.panel-list.drop-empty` — the one outline rule | this doc |
| Empty block | `.panel-empty` — `padding: var(--space-6) var(--space-4); max-width: calc(60 * var(--space-2)); color: var(--text-muted); font-size: var(--text-ui)`, `role="status"` | this doc |
| Row box | `.panel-row` — the `.tab-item` box: `min-height: var(--control-h-md); padding: 3px 6px 3px 10px; border-radius: var(--radius-xs); font-size: var(--text-body); line-height: var(--lh-normal)` | this doc |

Per view, only the deltas stay: its padding inside `.panel-list` if it needs one, its row modifiers
(close button, count, drag marker), and its empty copy.

`--tag-color`-style inherited attributes are unchanged.

### 2.1 Row box migration

`.panel-row` **is** `.tab-item`'s declaration, so the Tabs and Tags rows are already the target.
The other three migrate one view per change, in this order: Bookmarks, Recent, Sessions. Each
migration is its own commit with its own browser run; no view changes in the same step as another.

| View | What changes | What must not change |
|---|---|---|
| Bookmarks | row height 27→30, padding-left 8→10, type to `--text-body` | the ⭐ column, drag markers, inline Explorer use (`.explorer-bookmarks .bookmarks-list` keeps its non-scrolling override) |
| Recent | height 27→30, padding-left 8→10 | the trailing directory cell and its 40 % cap |
| Sessions | height/padding to the box | the ⋯ control, the count, the `aria-current` bar, the drag markers |

The Explorer tree is not a row list and does not migrate.

---

## 3. Order of work

| Step | Change | Verification |
|---|---|---|
| 1 | `.panel-list` / `.panel-stack` / `.drop-empty` / `.panel-empty`; the six scrollers and five empty blocks compose them; per-view padding deltas kept | `npm test`, `test:browser:tabs`, `test:browser:mobile` — the suites measure row geometry and the 140 px floor |
| 2 | `.panel-row` + Bookmarks | browser run of the core suite; the Explorer's inline bookmark section unchanged |
| 3 | `.panel-row` + Recent | core suite |
| 4 | `.panel-row` + Sessions | core and mobile suites; the session drag and `aria-current` markers |
| 5 | `NB.util` (`baseName`, `cssEscape`, `treeHas`, `isPhone`) in `api.js`, migrated per file as touched — never as a sweep | `npm test`; the `CSS.escape` fallback exercised by the existing tab tests |
| 6 | Token literals per view (`.86rem` → `--text-sm`, `2px solid var(--accent)` → `--focus-ring`, `8px` → `--space-2`) | `test_typography.js` (already in `npm test`) |

Steps 1–2 are safe to land together. 3–4 each touch a view's visible box, so their surface docs
gain an exception entry in the same change.

---

## 4. What not to unify

- **Search and AI** are not list-and-detail; they keep their own structure.
- **Behaviour attached to a row** — the Session `⋯`, the Tabs close, drag markers, the
  `aria-current` bar — stays with its view. `.panel-row` owns the box only.
- **The Explorer tree**: roles, indent guides and drop targets are a tree, not a row list.
- **Per-view copy and empty-state wording**: only the block is shared.

---

## 5. Acceptance criteria

| # | Criterion | Observable |
|---|---|---|
| AC1 | One scroller declaration: every panel list resolves to the `.panel-list` values | `getComputedStyle` equal on all six; `style.css` holds one box declaration |
| AC2 | One drop outline: `.panel-list.drop-empty` is the only rule | A drag over an empty Bookmarks, Sessions or Tabs list paints the same outline |
| AC3 | One empty block, one design: Pinned, Bookmarks, Recent, Search and Tags share `.panel-empty` geometry | Padding `var(--space-6) var(--space-4)`, `--text-ui`, no italic |
| AC4 | Each view keeps its own scroller padding where the spec says so | Tags 6/6/10; Bookmarks 0/4/6 |
| AC5 | The Tabs and Tags rows are unchanged by step 1 | The tabs-view browser suite's label-edge checks pass |
| AC6 | After step 2-4 the three migrated rows share the `.tab-item` box | Row height 30, padding-left 10, measured in the core browser suite |
| AC7 | The Explorer's inline bookmark section still does not scroll twice | `.explorer-bookmarks .bookmarks-list` keeps `overflow: visible` |
| AC8 | `NB.util` exists and the first migrated module uses it | One `baseName` implementation reachable from two modules |
| AC9 | No view's behaviour changes in step 1 | `npm test` and both browser suites pass with only CSS changed |

---

## 6. Files touched

| Step | Files |
|---|---|
| 1 | `static/css/style.css` (the only file) |
| 2-4 | `static/css/style.css`, the view's module (`className`/markup if needed), its UI doc |
| 5 | `static/js/api.js`, then each module as it is touched |
| 6 | `static/css/style.css` per view |
