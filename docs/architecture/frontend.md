# Frontend architecture

## 1. Overview

The frontend is a single-page app with no build step at runtime. There is
no bundler, no transpiler, and no framework. `templates/index.html` loads
vendored libraries and app modules as plain `<script>` tags.

The two offline-built exceptions are the vendored bundles:
`static/vendor/codemirror.bundle.js` (from `codemirror.entry.js`) and the
Mermaid designer's `static/vendor/visimer.bundle.js` (from
`visimer.entry.js`, via the `vendor:visimer` npm script). Their build is
documented in [`../operations/build.md`](../operations/build.md). For
every other module, the served file is the source file.

Every app module is an IIFE that extends the shared `window.NB` namespace.
`templates/index.html` is 2338 lines; the 53 modules today (three eager, 50
deferred) live under `static/js/`, and this design adds
`layout-editor.js` as the 54th (51 deferred).
Siblings: [backend.md](backend.md) for the server side,
[markdown.md](markdown.md) for the render pipeline, and
[hybrid-editing.md](hybrid-editing.md) for the WYSIWYG write-back
contract. How to run the test suites is in
[`../testing/README.md`](../testing/README.md); the repo-level layout and
checklists are in [`../operations/development.md`](../operations/development.md).

### Script load order

`templates/index.html` loads scripts in three groups:

1. **Eager, non-`defer`**: `api.js`, `dialog.js`, then `auth.js`, so the
   login prompt can appear before the heavy assets load and the shared
   dialog helper exists before `auth.js` boots.
2. **Deferred vendored libraries**: `marked.min.js`, `highlight.min.js`,
   `purify.min.js`, `turndown.browser.js`, `turndown-plugin-gfm.browser.js`.
3. **Deferred app modules in dependency order**, after the vendored
   libraries.

Deferred scripts run in document order after parsing, so the dependency
order is load-bearing: each module expects the ones before it to have
registered already.

```
cm-bridge → lightbox → blocks → menu → spellcheck → spelling-review → mermaid → wavedrom → katex →
viz → htmlpreview → svg → copy-image → todo-markers → viewer → editbar → hybrid → table-edit →
list-edit → table-view → table-select → edit-window → table-editor → list-editor →
layout-editor → watcher → outline → sidebar →
graph-2d → graph-3d → graph → tags → link-dialog → edit-exit-dialog → tabs → windows → settings → export → mermaid-designer →
designer-shell → dot-designer → wavedrom-designer → vimnav → ai → activity →
bookmarks → sessions → tags-view → todos-view → tab-dialog → tabs-view → sessions-page → shortcuts → mobile → workspaces → app
```

Renderer registration order (mermaid, wavedrom, katex, viz, htmlpreview,
svg) equals script order equals render order. `blocks.js` loads before the
renderers, and every renderer before `viewer.js`.

## 2. Boot sequence

### `auth.js` — eager boot

`auth.js` runs at script parse time (the comment at `auth.js`, the boot
call at `auth.js`). It calls `GET /api/auth`. If auth is enabled and
no role is present, it shows the login modal and dims the UI with
`body.auth-locked`. A successful login calls `window.location.reload()`
so every other module boots with a known-good session. It wires the
top-bar logout button.

`api.js` emits `NB.evt("auth:required")` on any 401 (`api.js`,
`api.js`) so a session that expires mid-use re-shows the modal.

### First-paint boot state

`boot_state()` (`app.py`) renders a sanitized config subset into the
HTML shell before any script runs, avoiding a visible reflow once the
async `GET /api/config` lands. The values become an inline style on
`<html>` (`index.html`), classes on `<body>`/`#viewer-content`, the
`hidden` attribute on every `.side-panel-view` host except each side's active
view, and the host's position inside the panel its side names.
The wallpaper classes are painted on `#viewer-content` (the page); `app.js`
moves them to `#viewer-scroll` when the fixed mode is active.

Only chrome values are embedded: theme, site title, font scale, pane
widths, collapse state, each side's active view, the view-to-side map, the
activity-bar icon order, and wallpaper classes.
Notebook content (`recentFiles`, `openFiles`, `bookmarks`) is never embedded,
because the page is served before auth (`app.py`). When auth is on
and no session exists, only the theme is embedded and everything else falls
back to defaults (`app.py`). Alongside the chrome, `<html>` carries `data-role`
(the session role) and `data-auth` (`on` / `off`) — the client's first-byte answer to
"may I fetch anything". `/api/auth` stays authoritative; the two attributes only
let the boot start without a round trip. See [`boot-pipeline.md`](boot-pipeline.md) §3.
The embedded defaults must stay in sync
with `DEFAULTS` in `app.js`. `_ACTIVE_VIEWS`
(`app.py`) must equal the views `activity.js` registers and the
`data-view` hosts in `index.html`; `tests/test_app.py` enforces the sync.

### `app.js` — the orchestrator

The request order is specified in [`boot-pipeline.md`](boot-pipeline.md): an auth gate, then config,
tree and the candidate note in flight together, then the settle steps below in the order they appear.
The tree is fetched without painting and rendered after config (`sidebar.paintTree()`), so a star or a
pin never renders against an empty bookmark model.

`app.js` registers a `DOMContentLoaded` listener (its `boot()` at
`app.js`). `boot()` wires DOM handlers, applies the server
config over `DEFAULTS`, refreshes the sidebar tree, normalises the workspace's sessions, restores the
active session's tabs (filtered to existing files) with the other sessions
stored, and opens any deep link, then strips the URL with
`history.replaceState` when the link opened (`app.js`). A file that is already
open in another session is opened in the active session; a note may be open in
several sessions at once ([`sessions.md`](sessions.md) §8). A deep link past
the session's 40-tab cap closes the active tab when it has no unsaved edits,
so the requested note still opens; if it cannot (a dirty tab), boot leaves the
`?file=` URL in place and the user can close a tab and refresh.

`boot()` does not paint either panel's active view: the shell already
rendered it and `activity.js` adopts it at load (`adoptShellView`, per side). Boot
reconciles only if a successful `GET /api/config` names a different view
and the user has not switched since (`resolveBootView`). On a failed fetch
it restores the shell-painted panels (`shellPanelState`) instead of
repainting `DEFAULTS`.

### The phone boot window

([`mobile-boot-paint.md`](../ui/mobile-boot-paint.md))

`mobile.js` paints the phone's no-note screen, and it runs before `boot()` finishes. The phone
therefore opens a **boot hold** with the page: the content area shows the waiting card instead of
Home until `boot()` settles. `boot()` calls `NB.mobile.beginBoot()` before the restore and
`NB.mobile.endBoot()` in a `finally` that wraps its whole body — config, tree, restore and deep link
— so a thrown step can never leave the card up. `endBoot()` decides the settled screen: the note, or
Home when the restore opened none. A stalled boot is bounded at 8 s and closes onto the failure card.

### Service worker

`index.html` registers `/sw.js` with scope `/` at the end of the body.
The worker must live at the root: a script served from `/static/sw.js` can
only control `/static/`, so it could never serve the app shell offline
(`app.py` serves `/sw.js` from `static/sw.js`).

## 3. Module inventory

The app modules (including `todo-markers.js` and `todos-view.js`), in script
load order. Namespace and purpose are as implemented today.

| File | Lines | Namespace | Purpose |
| --- | --- | --- | --- |
| `api.js` | 305 | `NB.api`, `NB.lazyload`, `NB.evt` | Fetch wrappers for every `/api` route (`credentials: same-origin`), on-demand vendor loader, tiny pub/sub. Emits `auth:required` on 401. |
| `dialog.js` | 122 | `NB.dialog` | Shared containment for the body-level modal overlays: `open()` makes every other direct body child inert, focuses the requested control (default: the dialog container), and wraps Tab/Shift+Tab so the container counts as both ends of the cycle. `close()` clears the inert flags and restores focus to the opener, then the caller's `fallbackFocus`. Each surface keeps its own Esc and backdrop handling. |
| `auth.js` | 238 | `NB.auth` | Login modal. Boots immediately, dims the UI with `body.auth-locked`, reloads the page on login, wires logout. |
| `cm-bridge.js` | 611 | `NB.cmEditor` | Thin CodeMirror 6 wrapper. Lazy view creation, stable API, `setVimMode`, `compileVimrc`. |
| `lightbox.js` | 311 | `NB.lightbox` | Factory shared by mermaid/wavedrom/viz. Zoom/pan overlay, 0.25–5×, Esc and Ctrl+±. |
| `blocks.js` | 1007 | `NB.blocks` | The one authoritative code-block renderer registry: `renderAll`, `restoreForMarkdown`, `pluginTypes`, `forLang`, `forElement`, `selectorFor`, `sourceOf`. |
| `menu.js` | 233 | `NB.menu` | Shared right-click context-menu module. One singleton `#nb-menu` on `document.body`, descriptor-driven rendering, measured four-edge positioning, one close dispatcher (outside click, outside-scope right-click, Esc), an optional `onClose(reason)` callback, and keyboard nav. Surfaces decide *when* a menu opens and *what* its items are; the module owns *how*. |
| `spellcheck.js` | 626 | `NB.spellcheck` | The app's en_US spelling: lazily loaded typo-js plus its dictionary, the word predicate, the `::highlight(nb-spelling)` underline, and the Spelling menu descriptors. Never writes prose; the correction write stays in hybrid. See [spellcheck.md](spellcheck.md). |
| `spelling-review.js` | — | `NB.spellingReview` | The misspelled-words review window (`#spelling-review-overlay`), a shared edit window (prefix `spelling-review`): opens from the hybrid context menu's last item, shows a staged four-column table (check, word, actions, candidates) with in-window history, Apply writes the checked rows' chosen candidates through `NB.hybrid.applySpellingFixes` in one undo step, Add/Ignore act at once, and a note rebuild makes it stale. See [spelling-review.md](spelling-review.md). |
| `mermaid.js` | 361 | `NB.mermaid` | ` ```mermaid ` renderer, `securityLevel: "strict"`. |
| `wavedrom.js` | 298 | `NB.wavedrom` | ` ```wavedrom ` renderer. Lenient JSON (unquoted keys). |
| `katex.js` | 200 | `NB.katex` | ` ```math ` / ` ```katex ` renderer (KaTeX display mode). |
| `viz.js` | 217 | `NB.viz` | ` ```dot ` / ` ```graphviz ` renderer via WASM `Viz.renderString`. |
| `htmlpreview.js` | 304 | `NB.htmlpreview` | ` ```html-live ` renderer into a sandboxed iframe `srcdoc` (`allow-scripts`, no `allow-same-origin`). |
| `svg.js` | 157 | `NB.svg` | ` ```svg ` renderer. Parses the fence as SVG XML, strips script / `foreignObject` / `on*` / external refs, inlines the result, and opens it in the shared lightbox on click. |
| `copy-image.js` | 1241 | `NB.copyButton` | One owner of the Copy affordances, exposed through one `attachBlockActions(host)` entry point driven by the `BLOCK_KINDS` registry: every fence and card gets Copy text (the authored source, read from the card's dataset at click time) and Copy image (PNG of the rendered block); the math card is text-only because its PNG would need webfonts. Also owns the preview table-view's Copy image and the clipboard fallback. When a caller omits the height, the rasterizer measures the snapshot's rendered layout in a hidden same-origin iframe, so the PNG frame always equals the drawn content. An SVG that contains `<foreignObject>` (Mermaid flowcharts and class diagrams) is loaded from a `data:` URL, because Chromium and WebKit taint a canvas for a `blob:`-loaded foreignObject; plain SVG still uses a blob URL, and a failed load retries once with the other form. |
| `list-categories.js` | — (new) | `NB.listCategories` | List categories: recognises the whole-item `**-- Title --**` form in a `ul`, converts it to a neutral category row, and keeps the DOM valid across viewer, hybrid, live preview and export. No marked tokenizer, no colour and no `NB.blocks` entry. See [list-categories.md](list-categories.md). |
| `viewer.js` | 1610 | `NB.viewer`, `NB.slugify` | Markdown render pipeline (marked + highlight.js), per-file content/edit cache, edit/view toggle, wikilink extension, and the stashed-draft Recover/Discard bar. |
| `editbar.js` | 1073 | `NB.editbar` | Formatting toolbar in edit mode. Talks only to `NB.cmEditor`. Table insert/edit ops. |
| `hybrid.js` | 9089 | `NB.hybrid` | WYSIWYG ("hybrid") edit mode. The largest module. `contentEditable` viewer, Turndown round-trip back to Markdown, the in-place fence editor, undo snapshots, raw-HTML preservation, table mutation API, and draft stash/recover. See [hybrid-editing.md](hybrid-editing.md). |
| `table-edit.js` | 214 | `NB.tableEdit` | Hybrid-mode "Edit table" control: one 24px button in the active table's left gutter, outside the table's content box and `contentEditable` subtree. Picks the table from the pointer or the caret; opens `table-editor.js`. It owns no table operation. |
| `list-edit.js` | 649 | `NB.listEdit` | Hybrid-mode list-item drag handles and reorder overlay (Pointer Events, outside the contentEditable subtree). |
| `table-view.js` | 1639 | `NB.tableView` | Preview-only table controls: hide rows/columns, single-column sort, Copy, and Copy image. The hover icon in the left gutter opens a vertical toolbar (`Copy`, `Copy image`, `Rows`, `Columns`, `Reset`) that floats under the icon without moving it; it opens above the icon near the bottom of the pane. A title click toggles the sort; the per-header menu icon opens the column menu. Copy writes the visible table as TSV plus an HTML `<table>`; Copy image rasterizes it to a PNG through `copy-image.js`; the clone keeps the header menu slots as invisible spacers so the image keeps the live column widths, and its height is measured rather than derived from the live table. Persisted in `localStorage` under `nb:tableView` (schema v2). An entry applies only when header, full-cell hash and same-header ordinal all match; otherwise it is ignored. Tears down before hybrid edit. |
| `table-select.js` | 433 | `NB.tableSelect` | Ctrl+drag (Cmd on macOS) over table cells paints a rectangle; Ctrl+C copies it as TSV (`text/plain`) plus an HTML `<table>` (`text/html`). One engine for preview and hybrid edit. The selection classes are transient chrome, stripped before serialization and undo snapshots. |
| `edit-window.js` | 334 | `NB.editWindow` | Shared history controller for the five hybrid edit windows. Stack mode (`snapshot`/`restore`) for the table, the list and the Graphviz/WaveDrom windows, delegate mode for Mermaid/Visimer. 100-snapshot and 4 M-character caps, 350 ms text coalescing, snapshot dedupe, redo truncation, async restore with index rollback; binds the bar's Undo/Redo pair and the Ctrl/Cmd+Z / Shift+Z / Y chords with a per-window `ownsKey`; toggles the bar overflow fade. |
| `table-editor.js` | 2234 | `NB.tableEditor` | Hybrid-only "Edit table" modal (`#table-editor-overlay`, a static `.settings-overlay`): spreadsheet grid over a snapshot of the table's cell HTML and per-cell alignment. Uses the shared edit-window shell (header, action bar, commit footer); the bar's Undo/Redo run a modal-local stack (deduplicated snapshots, coalesced text steps, 100-snapshot and 4 M-character caps). Apply rebuilds one GFM table, flushes the pending undo snapshot first, replaces the source node, and calls `onContentChange()`; an unchanged table closes without a write. Merged-cell tables open read-only with a notice. |
| `list-editor.js` | — (new) | `NB.listEditor` | Hybrid-only "Edit list" modal (`#list-editor-overlay`, a static `.settings-overlay`): a treegrid over one list container, holding the live `<li>` nodes plus depth, done state and category. Multi-select, block move, indent/outdent, section-aware sort and done-to-bottom, mark done/open, category picker and delete. Apply flushes the pending snapshot, moves the live rows into the reassembled wrappers (the original `<ul>/<ol>` nodes are reused, so `start`/`reversed`/`type` survive), calls `onContentChange()`, and closes; the same structural signature writes nothing. A `hybrid:rerendered` invalidation turns the window read-only instead of writing to detached nodes. See [list-editor.md](list-editor.md) and [list-categories.md](list-categories.md). |
| `layout-editor.js` | — (new) | `NB.layoutEditor` | Hybrid-only "Edit layout" modal (`#layout-editor-overlay`, a static `.settings-overlay`): a single-select listbox over the note's top-level blocks with move up/down/top/bottom, one-row pointer drag, modal-local stack history, and stale detection. Apply moves the live top-level nodes in place, reassigns heading ids, rebuilds the outline, calls `onContentChange()`, and closes; an unchanged order writes nothing. Entry: the hybrid right-click `Edit layout…` item and the hybrid-only `#layout-editor-btn` in the edit bar. The save path gains a top-level permutation branch that keeps every block's source bytes and verifies the candidate render before writing. See [layout-editor.md](layout-editor.md). |
| `watcher.js` | 337 | `NB.watcher` | External-change detection. File System Observer API when granted, else a 5s poll that re-checks the tree via `/api/tree` (refresh on a JSON diff) and open files via `/api/file?ifModifiedSince=`. Pauses when the tab is hidden; a window `focus` event forces an immediate tree check. The first tick runs on a macrotask so `NB.sidebar` exists (deferred load order puts watcher.js before sidebar.js). |
| `outline.js` | 176 | `NB.outline` | The Outline view's H1–H6 list with scroll-spy and click-to-jump. Homed in the right panel by default. |
| `sidebar.js` | 1739 | `NB.sidebar` | File tree, pinned folders, bookmarks, and the item sets for the tree-row, folder, bookmark, and root menus (new, rename/move, copy, delete, Export…, copy path/link). Ctrl/Cmd+click toggles a row and Shift+click selects the visible range; a multi-selection moves together via the row menu's "Move N items to…" or a multi-item drag (the Pinned section has no multi-select). The Explorer header carries a ↻ button that re-fetches `/api/tree` on demand (bypassing the watcher's JSON-diff short-circuit) with a one-shot spin animation. |
| `graph-2d.js` | 1138 | `NB.graph2d` | Original 2D neural renderer: force layout, pan/zoom, hover/selection, particles, edge pulses, glow. |
| `graph-3d.js` | 2523 | `NB.graph3d` | 3D renderer: perspective orbit camera, canvas-2D projection, force physics, depth spread, hover/selection/filter states, loading/empty/error layers, optional particles. |
| `graph.js` | 276 | `NB.graph` | `§graph` facade: tab/activity wiring, shared header chrome, 2D/3D mode switch, persisted `graphMode`, and the compatibility surface that delegates to the active renderer. |
| `edit-exit-dialog.js` | — (new) | `NB.editExitDialog` | The hybrid exit dialog (`#edit-exit-dialog`, a static `.settings-overlay` after `#link-dialog`): one body overlay with three modes — `exit` (Save and exit / Discard and revert / Keep editing), `failure` (serialization reason shown, Save unavailable), `revert` (opened by the edit bar's `#revert-edit-btn`). `open({mode, path, reason, onResult})` calls `onResult` once with `"save" \| "discard" \| "cancel"`; `close(silent)` is the teardown. Owns no decision: hybrid runs the flow. Mechanism: [hybrid-editing.md](hybrid-editing.md) §5.6.1; surface: [ui/edit-exit-dialog.md](../ui/edit-exit-dialog.md). |
| `tabs.js` | 2283 | `NB.tabs` | Top-bar file tabs, drag-reorder, pinning, bulk close, special-tab registry, and the **session model** (named tab groups sharing the workspace's pins). A dirty switch stashes the buffer instead of prompting. Owns the two-region split (`#tab-pinned` + `#tab-list`) and the width-freeze / release / ghost-close machinery (see [design/tab-equalization.md](../archive/architecture-design/tab-equalization.md), [design/tab-close-animation.md](../archive/architecture-design/tab-close-animation.md), and [sessions.md](sessions.md)). |
| `sessions.js` | 1258 | `NB.sessions` | Sessions side-panel view: header, row list, row menu, New/Rename dialog, the `Move to session` submenu's handlers, and the `#sessions-page-btn` that opens the `§sessions` page. No tab data: reads `NB.tabs.getSessionList()` and writes only through `NB.tabs.*` (see [sessions.md](sessions.md) §12 and [ui/sessions.md](../archive/ui/sessions.md)). |
| `sessions-page.js` | 940 | `§sessions` | The `§sessions` content page: one card per session with its tabs, the multi-select, the drag and the row menu that move tabs between sessions (`NB.tabs.moveSessionTabs`), and the jump that switches session and opens a tab. Builds `#sessions-page` at load; see [ui/sessions-page.md](../ui/sessions-page.md). |
| `tabs-view.js` | 654 | `NB` (no global) | The Tabs side-panel view: the active session's open files as rows with their tag dot, row state, drag-reorder into the strip's order, and the phone drawer's close-on-activate. Reads `NB.tabs.getOpen()`; see [ui/tabs-view.md](../ui/tabs-view.md). |
| `tag-dialog.js` | 137 | `NB.tagDialog` | The one create/edit tag form: `#tag-dialog` with a name field, six colour radios and an inline error; opened by the tab menu's `New tag…`, the Tags view's `+` and its `Rename…`. See [ui/tag-dialog.md](../ui/tag-dialog.md). |
| `tags-view.js` | new | `NB` (no global) | The Tags side-panel view: header `+`, one row per tag with its swatch, name and note count, single-row expansion to the tagged notes, and the `Rename…` / `Colour ▸` / `Delete` row menu. Reads `NB.tags.entries(known)`, writes only through `NB.tags`. See [ui/tags-view.md](../ui/tags-view.md). |
| `todo-markers.js` | new | `NB.todoMarkers` | Pure string code for the inline todo marker feature: `scan`, the match helper and the text escapes (`[architecture/todo-markers.md](todo-markers.md)` §1). Loaded before `viewer.js`; no DOM, no fetch. |
| `todos-view.js` | new | `NB` (no global) | The Todos side-panel view: header count, `Show done`, refresh, note groups and rows with checkbox + open button, the scan/toggle/refresh protocol, and jump-to-marker through `NB.viewer.jumpToTodo` (row identity file+line+col). See [ui/todos-view.md](../ui/todos-view.md). |
| `windows.js` | 284 | `NB.windows` | Makes each settings modal a draggable/resizable floating window with a shared maximize/restore control (double-click the header, or the injected `.win-max` button; see [window-maximize.md](window-maximize.md)). Geometry in `localStorage` under `nb:windowGeometry`; the maximized state is a transient class, never persisted. |
| `settings.js` | 1760 | `NB.settings` | Settings modal with seven tabs: General, Workspaces (rendered only when `boot.workspace_id` is set), Appearance, Shortcuts, Security, AI, About. Draft-then-commit for live fields. |
| `export.js` | 1086 | `NB.export` | Export modal. PDF via vendored Paged.js in a hidden same-origin iframe plus `window.print()`; HTML via `Blob`. Options: format, width (fit/80%/full), colors (light/dark), table of contents, scope (current file / section). Reachable from the file-tree, bookmark, and tab right-click menus. There is no top-bar Export button. |
| `mermaid-designer.js` | 3886 | `NB.mermaidDesign` | Visual Mermaid editor modal; lazy-loads Visimer and writes Mermaid back through the hybrid path. Uses the shared edit-window shell; the bar's history delegates to Visimer, Ctrl/Cmd+Y is claimed, and the canvas keeps vendor-owned Ctrl/Cmd+Z. |
| `designer-shell.js` | 740 | `NB.designerShell` | Shared lifecycle for the Graphviz and WaveDrom design windows: overlay, dirty guard, target re-resolution, Apply order, and the bar's action chips. History is delegated to `NB.editWindow`. Focus containment is delegated to `NB.dialog`. |
| `dot-designer.js` | 2184 | `NB.dotDesign` | Graphviz design window over a line-local single-graph subset; untouched lines stay byte-identical. |
| `wavedrom-designer.js` | 1588 | `NB.wavedromDesign` | WaveDrom design window; the parsed object is the model and Apply writes strict JSON. |
| `vimnav.js` | 533 | `NB.vimnav` | Shell-level vim keymap. Sidebar, editor, and outline act as three windows; Ctrl+W cycles, j/k/gg/G navigate. Vim only — there is no Emacs mode. |
| `ai.js` | 4246 | `NB.ai` | Agentic assistant. SSE chat; six tools (`list`/`read`/`write`/`patch`/`fetch`/`search`) as ` ```nb-tool ` JSON blocks; legacy ` ```nb-edit ` cards; per-file chats in a versioned store at `localStorage["nb:aiChats"]` with a bar and a manager in the panel; `MAX_TOOL_ROUNDS = 5`. See [ai-assistant.md](ai-assistant.md). |
| `activity.js` | 1371 | `NB.activity` | Two activity rails and their panels: registers eleven views (Explorer, Sessions, Pinned, Bookmarks, Recent, Search, AI, Tabs, Tags, Todos, Outline), routes each activation to the view's side, and moves a view's host when its side changes. The Search view has a clear × inside the query field (hidden for an empty/whitespace query); match case, target, grouping, and sort live in the Advanced disclosure. `openSearch()` activates Search on its home side, expands that panel or phone drawer, and focuses the query. Boots each side into whichever `.side-panel-view` host the server rendered visible (`adoptShellView`). Exposes `barItems()`, `phoneBarItems()` and `railSlotLimit` so the desktop and phone order editors render from one model. |
| `bookmarks.js` | 453 | `NB.bookmarks` | Bookmarks side-panel view: ordered list, star toggle, drag reorder, context menu, auto-prune, rename re-key. |
| `tags.js` | new | `NB.tags` | Tab tags: the three shared maps (`tabTags`, `tagColors`, `tagCustom`), the twelve-colour palette and the per-tag custom colour, the caps, sanitise/set, boot prune, rename re-key, and the one painter `paint(el, spec)`. Persists through `NB.app.setTabTags`; loaded before `tabs.js`, which paints the mark. See [tab-tags.md](tab-tags.md) and [tag-colours.md](../ui/tag-colours.md). |
| `shortcuts.js` | 411 | `NB.shortcuts` | Configurable keymap: save `Mod+S`, openSearch `/`, tabPrev `Alt+H`, tabNext `Alt+L`, toggleEdit (Source (Vim)) `Mod+Shift+E`, toggleSourcePlain `""` (unbound), toggleHybrid `Mod+E`, windowCycle `Mod+W`, toggleTopbar `Mod+Shift+T`, toggleTabbar `Mod+Shift+B`, openSettings `Mod+comma`. See [ui/edit-modes.md](../ui/edit-modes.md) §6.3. |
| `mobile.js` | 1253 | `NB.mobile` | Phone shell: mode mirror, drawer, Home list, quick capture, the Settings page (appearance, wallpaper, activity-bar editor). |
| `workspaces.js` | 1111 | `NB.workspaces` | Workspace picker (topbar chip and activity-bar glyph, one shared popover), the add/rename workspace dialog (`#workspace-dialog`), and the Settings → Workspaces list. Rows come from `GET /api/workspaces`; the active row is `aria-current="page"`. |
| `app.js` | 1399 | `NB.app` | Bootstrap: `DEFAULTS` config schema, config load/merge, theme/font/wallpaper/topbar, pane resize/collapse, deep links, toast, debounced `persistConfig`, and the activity-bar mutations `setSidebarOrder` / `setSidebarHidden` / `moveSidebarView` / `toggleSidebarHidden` shared by both order editors. |

## 4. Code-block renderer pipeline

### The registry

`blocks.js` owns the one authoritative renderer list. Each renderer module
calls `NB.blocks.register(desc)` at load (`register()` at `blocks.js`,
exported at `blocks.js`). Registration order is script order, which is
also render order.

A registered descriptor carries the module name, container class, fence
name, the language aliases, a selector, and the module's `renderAll`
function (fields documented at `blocks.js`). The registry
(`const registry` at `blocks.js`, exported at `blocks.js`) is
the single source for three consumers:

- `renderAll(container)` (`blocks.js`) runs every registered
  renderer's `renderAll` concurrently.
- `restoreForMarkdown(clone)` (`blocks.js`) replaces each rendered
  container or error box with its fenced source. This is the hybrid Save
  round-trip: it runs for every registered type, so a new renderer cannot
  be silently dropped by Turndown.
- `pluginTypes()` (`blocks.js`) derives the hybrid click-to-edit type
  table, replacing the hard-coded list hybrid.js used to carry.

The note viewer, the hybrid editor, the exporter, and the AI panel
(`ai.js`, per assistant reply) all run `renderAll` on their own render
root. Figure sizing is host-local: each card measures its nearest
scrolling ancestor, so an AI reply fits the chat log and a note fits
`#viewer-scroll` (the note's scroll container) in the same pass.

### The six renderers

| Fence | Library | Notes |
| --- | --- | --- |
| ` ```mermaid ` | Mermaid 12.3 | `securityLevel: "strict"` disables interactive click/link directives. |
| ` ```wavedrom ` | WaveDrom 3.3 | Body is WaveDrom JSON; unquoted keys are allowed. |
| ` ```math ` / ` ```katex ` | KaTeX 0.16 | Display mode. Only KaTeX-supported commands. |
| ` ```dot ` / ` ```graphviz ` | Graphviz 2.40.1 / Viz.js 2.1.2 | Older Graphviz; avoid syntax newer than 2.40. |
| ` ```html-live ` | sandboxed iframe | `allow-scripts` without `allow-same-origin`. Opaque origin. |
| ` ```svg ` | none (native XML parser) | Parsed as SVG XML and sanitized: no `<script>`, `<foreignObject>`, `on*`, or external refs. |

Each renderer owns its own `renderOne` and lazy-load gate. The library
glue is genuinely different per renderer, so only the plumbing is shared
through the registry.

### The `html-live` sandbox

The iframe has an opaque origin. Scripts run, but cookies, `localStorage`,
`sessionStorage`, the parent DOM, `/api/*`, same-origin fetch, form
submission, `window.open`, file downloads, `alert`/`confirm`/`prompt`, and
top-level navigation are all blocked. External fetch is subject to CORS.

### The doc-sync rule

The fence languages, library versions, and constraints are documented for
two audiences that must stay in sync: the assistant's system prompt
(`ai.js` `systemPrompt()`) and `/agent.md`. Tests assert the versions appear in
both, so changing a fence name, a vendored version, or a constraint means
updating both files in the same change. See
[markdown.md](markdown.md) for the full renderer contract.

## 5. Persistence

There is no IndexedDB and no `sessionStorage` anywhere in the frontend.

### `config/config.json` — server-persisted UI preferences

The server stores this file verbatim with no validation. The authoritative
schema is `DEFAULTS` in `app.js`:

| Key | Default | Notes |
| --- | --- | --- |
| `theme` | `"auto"` | `auto` / `light` / `dark` |
| `fontSize` | `"medium"` | `small` / `medium` / `large` / `xlarge` |
| `wallpaper` | `"none"` | none / lines / grid |
| `wallpaperColor` | `"neutral"` | neutral / blue / green / purple / amber |
| `wallpaperIntensity` | `"subtle"` | subtle / medium / bold |
| `wallpaperScroll` | `"scroll"` | scroll / fixed |
| `activeViewLeft` | `"explorer"` | Left panel's active view (explorer / sessions / pinned / bookmarks / recent / search / tabs / ai) |
| `activeViewRight` | `"outline"` | Right panel's active view, validated against the views homed right |
| `activeView` | `"explorer"` | Legacy; read once as the `activeViewLeft` fallback |
| `sidebarSide` | `{}` | Which rail hosts each view: `{viewId: "left" \| "right"}`. A missing entry uses the registration default (`outline`: right, all others: left) |
| `sidebarOrder` | `[]` | Activity-bar icon order across both rails (view ids); unnamed views follow in registration order. Validated into the shell for first paint. |
| `sidebarHidden` | `[]` | Activity-bar views whose icons are hidden (view ids). Validated into the shell for first paint; Settings still lists them for unhide. |
| `sidebarWidth` | `240` | Left panel width |
| `auxPanelWidth` | `240` | Right panel width; falls back to the legacy `outlineWidth` |
| `sidebarCollapsed` | `false` | Left panel collapsed |
| `auxPanelCollapsed` | `false` | Right panel collapsed; falls back to the legacy `outlineCollapsed` |
| `searchCaseSensitive` | `false` | Read by the side-panel Search view |
| `searchUnique` | `true` | Side-panel Search: one row per note (`unique=1`) |
| `searchSort` | `"path"` | Side-panel Search order: `path` / `mtime` / `count` |
| `searchTarget` | `"content"` | Side-panel Search target: `content` searches note bodies, `name` matches the basename |
| `graphParticles` | `false` | |
| `graphMode` | `"3d"` | Graph renderer: `"2d"` / `"3d"` |
| `hideTopbar` | `false` | |
| `siteTitle` | `"Notebook"` | |
| `explorerTop` | `"pinned"` | Which section fills the Explorer view's top slot: `pinned` / `bookmarks` / `none` |
| `explorerTopHeight` | *unset* | Pixels of the Explorer's top section after the splitter is dragged; unset means content height capped at 30 vh. Validated into the shell for first paint when present. |
| `vimrc` | `""` | VIM initial script, plain string; applies in `source-vim` |
| `settingsModalWidth` | `"medium"` | compact / medium / wide |
| `settingsModalHeight` | `"medium"` | compact / medium / wide |
| `defaultEditMode` | `"hybrid"` | `"hybrid"` \| `"source-vim"` \| `"source-plain"`; mode the single top-bar edit button opens (`../ui/edit-modes.md`) |
| `vimMode` | — | **Legacy.** Read once to migrate into `defaultEditMode` (`true` → `source-vim`), deleted on load and retired on the next desktop write |
| `autosave` | `true` | Hybrid mode only. When on, a tab switch saves silently; when off, a dirty switch stashes a recoverable draft. |
| `autosaveDelay` | `5` | Seconds of idle before an autosave (1–300, clamped by `clampAutosaveDelay`). |
| `shortcuts` | `{}` | Per-action chord overrides; missing keys fall back to `shortcuts.js` defaults |

`persistConfig(keys)` is debounced 250 ms. On a workspace page it read-merge-writes: the named
keys are merged over a fresh `GET /api/config` so one device cannot drop another's change, and a
key that is named but absent from `cfg` is deleted. That is how a reset (the Explorer splitter's
`Enter`, a retired legacy key) removes a stored preference; a keyless save merges every key `cfg`
currently holds and cannot delete.

The workspace-scoped keys (declared in `WORKSPACE_STATE_KEYS`,
`app.js`) live in `config/state.json` under `states.<workspace id>` on a
workspace page and are written through `POST /api/workspace-state`, not the
whole-blob config POST. The boot payload still carries them under the
historical `workspaceState` / `workspaceStateRev` keys: `GET /api/config`
splices `states` and `revs` in from that file, always as objects (`{}` when
nothing is saved), so `app.js` boots from one response. The scoped keys:

| Key | Default | Notes |
| --- | --- | --- |
| `lastFile` | `null` | The recents / "where I was" pointer |
| `recentFiles` | `[]` | |
| `openFiles` | `[]` | Mirror of the active session's strip |
| `activeFile` | `null` | Mirror of the active session's tab |
| `pinnedFiles` | `[]` | Workspace-global; shared by every session |
| `pinnedFolders` | `[]` | Ordered folder paths pinned to the top of the Explorer view |
| `bookmarks` | `[]` | Ordered file paths |
| `sessions` | absent | Named tab groups; absent is migrated to one "Main" session. See [sessions.md](sessions.md) |
| `activeSessionId` | absent | The session on screen; absent follows the first session |

`app.js` writes this through a debounced `persistConfig()`
(`app.js`).

**Cross-device sync.** The sync extension
([`sessions.md`](sessions.md) §17) reads this state while the page is open, not
only at boot. The split is:

| Set | Keys | Read back by a poll |
| --- | --- | --- |
| Shared | `sessions` (ids, names, order, `openFiles`), `pinnedFiles`, `bookmarks`, `recentFiles`, `pinnedFolders`, `tabTags`, `tagColors`, `tagCustom` | yes |
| Hints | `activeFile`, `openFiles`, `lastFile`, `activeSessionId`, `sessions[].activeFile` | never — written for the ACP preamble and for a first load |
| Device-local | the active session and active tab | held in `localStorage` (§ below) |

Two consequences for anyone touching this state:

- `POST /api/config` no longer carries it. The server strips `workspaceState`,
  `workspaceStateRev` and every scoped key from a whole-blob POST and never
  opens `state.json`, so `/api/workspace-state` is the only writer.
- A poll that changes nothing in the shared projection must not touch `cfg`,
  emit `config:changed`, or write. `activeFile`-only traffic is the common case:
  every tab click on a peer changes it.

### `localStorage`

Eight keys, all namespaced:

| Key | Owner | Contents |
| --- | --- | --- |
| `nb:windowGeometry` | `windows.js` | Per-modal position and size for the floating settings windows. The maximized state is a transient class and is never stored. |
| `nb:tableView` | `table-view.js` | Per-file, per-table view state, schema v2. An entry stores the header signature (`sig`), a hash of every cell (`bodySig`), and the table's ordinal among tables with the same header; it applies only when all three match, so a shifted table fails closed. Caps: `MAX_FILES = 50`, `MAX_TABLES = 20`, `MAX_BYTES = 100000`. |
| `nb:aiChats` | `ai.js` | Versioned per-file AI chats: `{v, activeId, chats[]}`, each chat carrying its file, title, timestamps, conversation, parallel tool flags and newest prompt. Over-size image data URLs are replaced by a placeholder; deleting the last chat removes the key, **Clear** only empties the active chat. The pre-chats `nb:aiChat` key is migrated once and removed. Both keys are removed on sign-out. |
| `nb:mobileResume` | `mobile.js` | Last file for the phone Home screen, schema v2: `{v, path}`. The scroll offset lives in `nb:readpos`. |
| `nb:captureDraft` | `mobile.js` | Quick-capture draft, kept across a 401. |
| `nb:activeSession` | `app.js` | **Planned** (sync §17.8). The session this device last had on screen. Written from the `tabs:changed` listener, skipped while a remote state is being applied. |
| `nb:activeFile` | `app.js` | **Planned** (sync §17.8). The active tab this device last had in that session. Same write rule. |
| `nb:readpos` | `viewer.js` | Per-tab reading offset, schema v1: `{v, e: {"<scope>": {t, u}}}`, where `scope` is `p:<path>` for a pinned tab or `s:<sessionId>:<path>` for an unpinned one and `t` is the offset in CSS pixels. Caps 120 entries and 32 KiB, LRU by `u`. See [read-position.md](read-position.md). |

Six of the keys are workspace-scoped with the `nb:<ws>:<base>` prefix:
`nb:tableView`, `nb:mobileResume`, `nb:captureDraft`, `nb:activeSession`,
`nb:activeFile` and `nb:readpos` keep the legacy unprefixed name on the default
workspace (and on a page without one) and become `nb:<workspace id>:<base>` on
every other workspace, so per-device state does not leak between roots
(`table-view.js` `storageKey()`, `mobile.js` `workspaceKey()`). Sign-out clears
every variant, not just the current workspace's (`auth.js`
`clearDeviceLocalState()`, whose `DEVICE_LOCAL_KEY_RE` names each
workspace-scoped key here, plus the two AI chat keys). `nb:windowGeometry` is
not purged: a modal's size carries nothing private.

`nb:tableView` data never reaches the note, the server, or an export.

### AI chats

Chats are not in-memory only: `persistHistory()` writes a versioned
`localStorage["nb:aiChats"]` store after every mutation and
`restoreHistory()` rebuilds the active chat and the chat bar on mount. A
chat is bound to the file it was started from, and the store also keeps the
last active id, so a reload restores that chat whatever file it belongs to;
opening another file then switches to that file's newest chat.
The **Clear** button in the chat bar empties the active chat's
conversation and keeps the chat; deleting the last chat removes the key.
The legacy single-transcript `nb:aiChat` key is migrated once into one chat
and then removed.

## 6. PWA and offline

`static/manifest.json` declares `display: "standalone"`, name
`"Notebook"`, `start_url` `/`, and the icon set (192, 512, 1024, all opaque
PNG of the brand mark on paper, declared `any` and `maskable`). The phone Home
Screen icon is `/static/icons/apple-touch-icon-v4.png` (180 px); the root
`/apple-touch-icon.png` and
`/apple-touch-icon-precomposed.png` routes serve the same file because iOS
probes those paths. Without them the SPA catch-all answered with HTML and iOS
cached a broken icon.

`static/sw.js` uses cache version `notebook-v55` (`sw.js:114`), bumped from
`v53` when `edit-exit-dialog.js` joined the precache. Three
strategies:

- **Pages and static assets**: network-first. A successful response is
  mirrored into the cache; the cache is used only when offline
  (`networkFirst`, `sw.js`). This trades a cheap LAN request per
  asset for always-fresh code.
- **`/api/*`**: network-only. Data is never cached. Offline returns an
  explicit 503 JSON error (`networkOnly`, `sw.js`).
- **Non-GET requests**: passed through untouched (`sw.js`).

`install` precaches the list and calls `skipWaiting`; `activate` deletes
every cache whose name differs from the current one. The precache list has
95 entries: `/`, the manifest, the favicon, the three-icon set, both
stylesheets, the five vendored base libraries (marked, highlight, purify,
turndown, turndown-plugin-gfm), and all 57 app modules (including
`edit-exit-dialog.js`, listed beside `link-dialog.js`).

The heavy renderer bundles (mermaid, graphviz, CodeMirror, KaTeX,
WaveDrom, Paged.js) are deliberately **not** precached. Precaching them
would add megabytes to the first load. They are fetched on first use and
mirror into the cache through the network-first handler, so offline works
once a note has used that renderer.

Change any precached asset and bump `CACHE` in `sw.js`. Bumping the
name makes every installed worker re-run install and activate, refreshing
the assets and deleting the old cache. Without the bump, a network-first
asset still updates, but the install-time copy stays stale. The DOM suite
asserts a **floor** on the cache number at three places — `>= notebook-v26`
(`test_dom.js:12405-12406`), `>= notebook-v23` (`:22779`), `>= notebook-v23`
(`:42387`) — so a bump never breaks them; only a new assertion that pins the
current number would, and none does.

## 7. UI surfaces

### Activity bar views

`NB.activity` registers eleven side-panel views (`activity.js`) across two rails and two panels
([`ui/secondary-sidebar.md`](../ui/secondary-sidebar.md)):

| View | What it shows |
| --- | --- |
| Explorer | File tree, the inline pinned/bookmark section, and the tree menu |
| Sessions | The workspace's tab groups: rows switch, `+` creates, row menu renames/deletes ([sessions.md](sessions.md), [ui/sessions.md](../archive/ui/sessions.md)) |
| Pinned | Pinned folder list |
| Bookmarks | Bookmark list |
| Recent | Fuzzy quick-open over recent files |
| Search | Side-panel search input and results |
| AI | Assistant chat panel |
| Tabs | The active session's open files as rows ([ui/tabs-view.md](../ui/tabs-view.md)) |
| Tags | The tag manager: create, rename, recolour and delete tags, with their note counts ([ui/tags-view.md](../ui/tags-view.md)) |
| Todos | Every `[TODO: …]` marker across the workspace, grouped by note; toggle done, optional done list, open at the marker ([ui/todos-view.md](../ui/todos-view.md), [todo-markers.md](todo-markers.md)) |
| Outline | H1–H6 table of contents with scroll-spy and click-to-jump; homed right by default ([ui/secondary-sidebar.md](../ui/secondary-sidebar.md) §5) |

Registration order is rail order. Mounts are lazy: a view's host stays empty
until the first activation. Sessions is on the phone rail and its list is the
shared workspace state ([ui/mobile-more-sheet.md](../ui/mobile-more-sheet.md)).

### Tab bar

`#tab-bar` holds three children in order (`index.html`) and is
unchanged by sessions:

| Child | Role |
| --- | --- | --- |
| `#tab-pinned` (`.tab-pinned`) | Pinned tabs, shared by every session. A fixed region (`flex: 0 0 auto`), capped at half the bar and scrolling internally, so a long pinned set cannot squeeze the scroller out; hidden while nothing is pinned. Pinned tabs rest at their natural width (`.tab-pinned .tab { flex: 0 0 auto; max-width: none; }`, `style.css`). |
| `#tab-list` (`.tab-list`) | The active session's unpinned tabs. The only part of the row that scrolls (`overflow-x: auto`). |

`tabs.js` toggles the pinned region's `hidden` attribute through
`syncPinnedRegion()` (`tabs.js`): `#tab-pinned` is hidden while
nothing is pinned and no pinned ghost is in flight. There is no separator
between the regions; the bar's own `2px` gap is the spacing. Sessions change
which paths are in `#tab-list`, never the bar's structure.

`NB.tabs` owns the width-freeze / release / ghost-close machinery described
in [`design/tab-equalization.md`](../archive/architecture-design/tab-equalization.md) and
[`design/tab-close-animation.md`](../archive/architecture-design/tab-close-animation.md). Two points
matter for the bar's structure: `realTabs()` is **bar-scoped**
(`tabs.js`), so every width measurement spans both regions; and
the release class lives on `#tab-bar` (`.tab-bar.nb-tab-equalizing .tab`,
`style.css`), not on the scroller, so it reaches a `.tab` in either
region.

Scroll ownership is also in `tabs.js`. `render()` reads `#tab-list`'s and
`#tab-pinned`'s `scrollLeft` before clearing their children and restores both
after `applyFrozenWidths()`, the last layout-mutating step. A rebuild caused
by a dirty marker, conflict badge, watcher tick, ghost close, pin, or reorder
therefore keeps the user's scroll position. `activate()` reveals the active
tab on every call, including re-activating the tab that is already active
(a sidebar click can land there after the strip was scrolled away): after
`render()` it clamps `#tab-list.scrollLeft` against the tab's and the strip's
`getBoundingClientRect()` edges, moving only far enough to show the tab in
full. It never calls `scrollIntoView()` (which would also move the window and
every scrollable ancestor). A pinned active tab and a hidden strip
(`clientWidth === 0`) are no-ops. The strip keeps its hidden scrollbar; there
is no fade or chevron affordance.

A wheel over either region is translated onto that region's `scrollLeft`
(`onTabWheel`): a plain vertical wheel would otherwise do nothing, because
browsers scroll the axis the wheel delta names and the regions scroll on X
only. The mapping applies only while the region under the pointer genuinely
overflows, so a fitting strip leaves the event to the browser, and a
`ctrl+wheel` is skipped so pinch-zoom over the bar still reaches the page.
`deltaMode` is honored: a line-based wheel (`WHEEL_DELTA_LINE`) is scaled by
`WHEEL_LINE_PX`, and a page-based one (`WHEEL_DELTA_PAGE`) by the region's
`clientWidth`. The scroll is issued as `behavior: "instant"` to override the
strip's CSS `scroll-behavior: smooth`, which would otherwise restart a smooth
animation on every notch; the pinned region has no smooth behavior and takes
the same call.

### Special tabs

Tabs whose id starts with `§` open a non-file view instead of a note
(`tabs.js` `isSpecial()`). Each registers through `NB.tabs.registerSpecial`
(`tabs.js`). Two exist:

- `§graph` (`graph.js`) — the 2D/3D wikilink graph.
- `§sessions` (`sessions-page.js`) — every session as a card, with the drag
  and row menu that move tabs between sessions.

### Graph view

`graph.js` is a thin facade over two renderers: `graph-2d.js` (`NB.graph2d`)
and `graph-3d.js` (`NB.graph3d`). The header's 2D/3D segmented control
(`#graph-view-mode-2d`/`-3d`) picks the active one; default **3D**. Only the
active canvas is visible, and only the active renderer draws or listens.
`GET /api/graph` still supplies `{nodes, edges}`; the view is read-only.

- **Facade.** Owns the `§graph` tab, activity button, shared header controls,
  mode UI, and `NB.graph`. `NB.graph` delegates `nodes`/`edges`/`selectedId`/
  `scale`/`pan`/`width`/`height`/`running` to the active renderer, forwards
  `setParticleField` to both, and exposes `setMode`/`getMode`.
- **Persistence.** `graphMode` (`"2d"`/`"3d"`, default `"3d"`) is written
  through `NB.app.setGraphMode()` → `persistConfig(["graphMode"])`. A saved
  `§graph` in `openFiles` reopens the graph in the last mode.
- **3D.** Perspective orbit camera (`yaw`, `pitch`, `dist`, `target`, 50° FOV)
  projected onto `#graph-view-canvas` with painter ordering. Left-drag empty
  space orbits, left-drag a node pins it on a camera-facing plane, right/
  middle/Shift+left-drag pans, wheel/pinch dollies with cursor bias. Depth is
  carried by perspective size, fog, draw order, edge weight and label
  attenuation, never hue. Depth spread (`#graph-view-depth`, 0% flat),
  auto-orbit (`#graph-view-rotate`, off by default, disabled under reduced
  motion), fit, zoom, refresh, hover/selection heat-map, chip, and
  loading/empty/error layers. Keyboard map on the focusable host; SR-only note
  list. Tiers: full ≤300 nodes, reduced 301–800, lite 801–1500; above 1500 a
  flat layout with a notice.
- **2D.** Original neural renderer (`#graph-view-canvas-2d`): force layout,
  pan/zoom, hover/selection, optional particles, edge pulses, glow, warm
  active-file fill. `fit` re-centers; depth and auto-orbit are hidden in this
  mode.
- **Phone.** The graph stays desktop/tablet-only; the existing phone query
  hides `#activity-graph-btn`.

### Draft recovery on tab switch

`viewer.commitForTabSwitch()` does not prompt on a normal dirty switch. With
autosave off and a dirty source or hybrid session, it stores `{content, mode}`
on the file's cache entry, leaves the tab marked dirty, and switches; the
preview shows the saved bytes. A hybrid serialization throw opens the exit
dialog's `failure` mode: Discard and revert discards unsaved edits, reverts to
the saved note, and proceeds; Keep editing aborts the switch. On return,
`#draft-bar` offers **Recover** and **Discard**.
Source recovery loads the saved document first and applies the draft as one
CodeMirror transaction, so Ctrl+Z returns to saved (Ctrl+Shift+Z re-applies);
hybrid recovery enters on the saved baseline, swaps in the draft and records
an undo snapshot. Discard deletes the draft and reloads saved bytes. Autosave
on keeps the silent-save behavior. Closing a tab still warns: a source buffer
through the tab's own confirm (`tabs.js:1043`), a dirty hybrid session through
the exit dialog's `exit` mode ([hybrid-editing.md](hybrid-editing.md) §5.6.1).

### Settings modal tabs

Seven tabs (`index.html`): General, Workspaces, Appearance,
Shortcuts, Security, AI, About. The Workspaces tab is rendered only when
`boot.workspace_id` is set — a page without a workspace never shows it.

- Appearance and General are live. Editing a field mutates an in-memory
  draft; an Apply / Save / Cancel footer commits or reverts it.
- Workspaces lists the registered roots and is the admin's add/rename
  surface (`workspaces.js`).
- Security holds the admin/viewer passwords and the API tokens list, with
  its own per-section Save/Remove buttons and a page reload on success.
- AI edits provider profiles against `GET/POST /api/ai/config`. Editing
  an existing profile never re-sends its key; a blank `apiKey` with
  `replaceSecret: true` carries the stored key over server-side. The same
  tab edits the ACP profiles (add a detected agent, edit its model, remove
  it, set the default); they travel as the `acp` field of the same POST,
  and a file-owned `command` entry is read-only there. The Web search field
  sets the SearXNG URL and has its own Save button.
- About shows version and project information.

### Hybrid mode

Hybrid mode makes `#viewer-content` `contentEditable` (`enter()` at
`hybrid.js` sets the attribute at `hybrid.js`). Saving runs the
Turndown round-trip: `restoreForMarkdown` swaps every rendered block back
to its fenced source so the diagram survives. `table-view.js` tears down
its view state at `hybrid:will-enter`, the last synchronous moment before
the snapshot. Exiting with unsaved changes asks in the body dialog
`#edit-exit-dialog` (`edit-exit-dialog.js`, `NB.editExitDialog`) — `exit`,
`failure` and `revert` modes, plus the always-visible edit-bar
`#revert-edit-btn` — never `window.confirm()`; the autosave-suspension and
single-flight rules that make an async dialog safe are
[hybrid-editing.md](hybrid-editing.md) §5.6.1. The full contract is
[hybrid-editing.md](hybrid-editing.md).

### Layout editor

`layout-editor.js` (`NB.layoutEditor`) is the hybrid-only **Edit layout**
modal: one row per top-level block of the open note, reordered by four move
verbs or a one-row drag, applied in place as one note undo step. Entry is
the hybrid right-click `Edit layout…` item and the hybrid-only
`#layout-editor-btn` in the edit bar (the phone and no-context-menu path).
Its Apply calls the hybrid top-level permutation write path, so unchanged
blocks keep their source bytes. See [layout-editor.md](layout-editor.md) and
[ui/layout-editor.md](../ui/layout-editor.md).

### Table view and table edit

Table view adds hover/focus controls over a GFM table in preview: hide
rows, hide columns, single-column sort. Clicking a column title toggles
the sort (none/descending -> ascending, ascending -> descending); the one
icon at the right of the title opens the column menu (sort
ascending/descending, clear sort, hide column) and doubles as the sort
indicator (up/down glyph, accent-coloured). Hiding is class-based;
sorting moves `<tr>` nodes. Table edit (`table-edit.js`) overlaid one
"Edit table" control outside the `contentEditable` subtree, in the table's
left gutter; it opens the modal spreadsheet editor (`table-editor.js`) that
owns every structural operation (row and column move, insert, delete, add,
alignment, sort, transpose, delete table) and writes one table back as one
undoable GFM replacement. Hybrid's Table submenu is gone: the context menu
carries a single top-level `Edit table…` item.
Table select (`table-select.js`) adds rectangular cell selection in both
preview and hybrid edit: a platform modifier + drag over an eligible table
paints an inclusive rectangle, and Ctrl+C copies it as TSV plus an HTML
table. It never touches the note — the classes are gesture chrome and are
stripped before any save or undo snapshot.

### Bookmarks, wallpaper, floating modals

The sidebar keeps an ordered `bookmarks` array, reordered by drag-and-drop
and pruned silently on the next tree refresh. The Appearance tab sets the
wallpaper pattern, color, intensity, and scroll mode; the server paints
the resulting classes on first load through `boot_state()`. The pattern is
painted on `#viewer-content` (the page) for `scroll` and on `#viewer-scroll`
(the scrollport) for `fixed`, so the elastic overscroll moves the words and
the pattern together in the first mode and leaves the pattern stationary in
the second. `windows.js`
makes each settings modal a draggable, resizable, maximizable window
whose geometry persists per modal under `nb:windowGeometry`
([window-maximize.md](window-maximize.md)).

## 8. Adding a module or renderer

### Adding an app module

1. Create `static/js/<name>.js` as an IIFE extending `window.NB`.
2. Add the `<script defer>` tag in `index.html` at the correct dependency
   position.
3. Add the path to the `PRECACHE` list in `sw.js`.
4. If the module needs to boot on load, register its own
   `DOMContentLoaded` handler or listen for the relevant `NB.evt` event.

### Adding a code-block renderer

1. Create the renderer module.
2. Call `NB.blocks.register({ mod, containerClass, fence, langs,
   selector, renderAll })` at load.
3. Add the `<script defer>` tag after `blocks.js` and before `viewer.js`.
4. Add the path to `sw.js` `PRECACHE`.
5. Document the fence, library version, and constraints in **both**
   `ai.js`'s `systemPrompt()` and `agent.md`.
6. Bump the service-worker cache version.

The registry-completeness test (the `== blocks registry ==` block at
`tests/dom/test_dom.js`) enforces steps 3, 4, and 5.