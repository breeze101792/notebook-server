# UI design — index

Design handoffs, their reference mockups, and the build guides for this app's web
interfaces. One table, one status per document; open the mockup file directly in a
browser — none needs a server or assets.

**Status key.** *Current spec* — describes the pattern to build from and is kept in
sync. *Design record* — shipped; preserves the reasoning and is not updated line by
line. *Mockup* — the visual reference; the doc beside it is normative.

| File | Status | What it is |
| --- | --- | --- |
| [`README.md`](README.md) | Index — current | This file: the folder map, the status key, and the reading order. |
| [`guidelines.md`](guidelines.md) | Current spec — the rulebook | The shared build style: document format, control ladder, token scoping, surface ownership, geometry canon, the exception registry, mockup rules and the review checklist. **Read before writing or reviewing a surface.** |
| [`foundations.md`](foundations.md) | Current spec — foundation (pre-implementation) | The token layer every screen design references: principles, three-tier tokens, colour with contrast ratios, type, space, shape, elevation, z-bands, motion, breakpoints, iconography, accessibility baseline, implementation contract. **Start here.** |
| [`foundations-mockup.html`](foundations-mockup.html) | Mockup — **open this** | Dark and light side by side: swatches with ratios, type specimen, spacing, radii, elevation, icons, focus, motion, breakpoint ruler. |
| [`typography.md`](typography.md) | Current spec — the type contract | The eight type roles and the token each binds to, the px at S/M/L/XL, the rule for choosing a role, the retired literal sizes, how fixed heights hold the text at XL, the correct and wrong pairings, AC1–AC11. **Read before writing any `font-size`.** |
| [`controls.md`](controls.md) | Current spec — foundation (pre-implementation) | The component layer: inventory and verdict, 16 components with anatomy, states, markup, ARIA and keyboard contract, the consolidation decision, a state matrix, phone rules, AC1–AC25, and the migration order. |
| [`controls-mockup.html`](controls-mockup.html) | Mockup — **open this** | Every component in every state, dark and light, the eight real app contexts, and a 390 px phone board. |
| [`app-icon.md`](app-icon.md) | Current spec — v4, the brand mark on paper | The Home Screen tile: why the installed icon showed a dark frame on all four sides, why the old PNG art was the wrong drawing, the four file sets, the mark's geometry and placement at 88% of the tile, the file set, the wiring, AC1–AC8. |
| [`site-icon.md`](site-icon.md) | Current spec — shipped | The site icon: fourteen built-in marks (eight symbols plus six book-family marks), the `siteIcon` config key, first-paint and live apply for the browser tab and top-bar brand, the Settings → General → Site picker, AC1–AC15. The Home Screen tile is unchanged. |
| [`site-icon-mockup.html`](site-icon-mockup.html) | Mockup — **open this** | The fourteen options at 64 / 32 / 16 px on dark and light, the Settings picker with its tile states, and the top-bar/tab preview. |
| [`app-icon-mockup.html`](app-icon-mockup.html) | Mockup — **open this** | The four file sets at 180 px and down to 29 px, on Home Screen boards and on white, black and a checkerboard. |
| [`shell-frame.md`](shell-frame.md) | Current spec — pre-implementation | The shell frame: grid, topbar, activity rail, side-panel frame, outline pane, phone conversion, keyboard and ARIA, tokens, AC1–AC22, and the CSS landing order. The outline's tree guides are §5.3. §1, §3, §5 and the outline ACs are superseded by `secondary-sidebar.md`. |
| [`outline-guides-mockup.html`](outline-guides-mockup.html) | Mockup — **open this** | The outline's tree-style guide lines: dark and light, one row's anatomy, before/after, the 140 px floor and a level jump. Supports `shell-frame.md` §5.3. |
| [`shell-frame-mockup.html`](shell-frame-mockup.html) | Mockup — **open this** | Nine boards: expanded, collapsed panel, collapsed outline, hidden topbar, the 860 boundary, and the 390 phone with drawer and rail. |
| [`secondary-sidebar.md`](secondary-sidebar.md) | Current spec — pre-implementation | Two rails, two panels both open at once, a per-view `Left \| Right` home chosen in Settings, and the Outline as a right-homed side-panel view. Five-column grid and budget, side model, config keys and migration, phone rule, implementation map, AC1–AC20. |
| [`secondary-sidebar-mockup.html`](secondary-sidebar-mockup.html) | Mockup — **open this** | Ten boards: both panels open dark and light, either panel collapsed, both collapsed, Explorer homed right, no views on the right, the 861 boundary, the 390 phone, and the Settings rows with the side control. |
| [`tab-bar.md`](tab-bar.md) | Current spec — pre-implementation | The file tab strip: structure, anatomy, equal-width algorithm, overflow, every tab state, drag, close animation, ARIA, phone, the tag mark and its `Tag ▸` menu, AC1–AC34, exceptions E1–E6, proposals P1–P4, and conflicts C1–C12. |
| [`tab-bar-mockup.html`](tab-bar-mockup.html) | Mockup — **open this** | Thirteen boards: one tab, mixed states, pinned, overflow, drag, ghost close, menu, the tag band with its `Tag ▸` flyout, the twelve-swatch step, 861 and 390. |
| [`side-panel-views.md`](side-panel-views.md) | Current spec — pre-implementation | Explorer, Pinned, Bookmarks, Recent, and the conventions they share: headers, rows, top-section modes and the splitter that sizes them, context menus, empty and error states, phone, AC1–AC19. |
| [`sessions.md`](sessions.md) | Current spec — pre-implementation | The Sessions view: header, rows, counts, dirty dot, row menu, cap, read-only, keyboard and phone. AC1–AC12. |
| [`sessions-mockup.html`](sessions-mockup.html) | Mockup — **open this** | Normal, menu, cap, read-only and 140 px, dark and light. |
| [`panel-unification.md`](panel-unification.md) | Current spec — pre-implementation | The six panel scrollers, five empty blocks and four row boxes in one place, the three shared classes, and the per-view migration order. AC1–AC9. |
| [`tabs-view.md`](tabs-view.md) | Current spec — shipped | The Tabs side-panel view: why it exists, host and placement, the five-box row with its tag dot, drag reorder with the pinned clamp, empty state, keyboard and ARIA, the phone drawer, and the hidden top strip. AC1–AC22, exceptions E1–E8. |
| [`tabs-view-mockup.html`](tabs-view-mockup.html) | Mockup — **open this** | Normal, row anatomy, the state strip, tag dots, empty, the 140 px floor, the 390 phone drawer, and the shell with the strip visible and hidden, dark and light. |
| [`tag-dialog.md`](tag-dialog.md) | Current spec — shipped | The shared new/edit tag dialog: frame, name field, twelve colour radios, inline copy, the window chrome it inherits, keyboard, phone, and the three callers. AC1–AC15. |
| [`tag-dialog-mockup.html`](tag-dialog-mockup.html) | Mockup — **open this** | A live board (new, edit, a refused submit), the same refusal in dark and light, and the 390 phone sheet. |
| [`tag-colours.md`](tag-colours.md) | Design record — shipped | Tag colours: one value per id for both themes, the per-tag custom colour, the `Custom…` control in the dialog and flyout, the state contract and AC1–AC15. No Settings change. |
| [`tag-colours-mockup.html`](tag-colours-mockup.html) | Mockup — **open this** | Dark and light palette boards, in-place marks, before/after, the custom dialog and the colour flyout. |
| [`tags-view.md`](tags-view.md) | Current spec — shipped | The Tags side-panel view, the tag manager: why it exists, placement as the tenth view, the header's `+`, the tag row with its swatch, name, note count and disclosure, the expanded notes list, the row menu with `Rename…` / `Colour ▸` / `Delete`, the two-step create, read-only, keyboard and ARIA, the phone drawer, AC1–AC28, exceptions E1–E9. |
| [`tags-view-mockup.html`](tags-view-mockup.html) | Mockup — **open this** | Three tags with one expanded, the row menu with the colour flyout, the twelve-swatch step, empty, read-only, the 140 px floor, 24 tags, and the 390 phone drawer, dark and light. |
| [`side-panel-views-mockup.html`](side-panel-views-mockup.html) | Mockup — **open this** | Every list view, the top-section splitter (auto, dragged, bar states), its empty state, the 140 px panel and the phone drawer. |
| [`search-view.md`](search-view.md) | Current spec — pre-implementation | Search: query row, options, Advanced, results listbox, states, copy, keyboard, phone, AC1–AC30. |
| [`search-view-mockup.html`](search-view-mockup.html) | Mockup — **open this** | Twelve boards from idle to timeout, Advanced open, 140 px and phone. |
| [`ai-panel.md`](ai-panel.md) | Current spec — pre-implementation | AI panel: header, provider, messages, the token-rate line, tool trace, edit cards, composer, attachments, states, AC1–AC30. |
| [`ai-panel-mockup.html`](ai-panel-mockup.html) | Mockup — **open this** | Seven boards: no provider, a conversation with the estimated rate line, streaming with the live rate, provider-exact numbers, error, ACP and 140 px. |
| [`ai-chat-manager.md`](ai-chat-manager.md) | Current spec — bar and manager shipped, Clear's move targeted | The AI view's chat bar and chat manager: the chat picker and Clear with their states, grouping and row order, inline rename, the delete confirm, the storage line and its warning, the panel's empty states, copy, keyboard, CSS, AC1–AC26 and the Clear handoff. |
| [`ai-chat-manager-mockup.html`](ai-chat-manager-mockup.html) | Mockup — **open this** | Forty-six boards: the bar at 240 and 140 with its three actions, its four states, Clear enabled, disabled and live while locked, the flag wrap at 140, the panel header before and after Clear moved, the manager with chats, empty, renaming, confirming a delete and over budget, dark and light. |
| [`reader.md`](reader.md) | Current spec — pre-implementation | The reading surface: page, type scale, block rhythm, inline elements, selection, states, accessibility, phone and print. AC1–AC15. |
| [`reader-mockup.html`](reader-mockup.html) | Mockup — **open this** | One note at 1280, 861 and 390, plus XL and print boards. |
| [`heading-level-options.md`](heading-level-options.md) | Design record — V6 chosen and applied | Four ways to make the heading level visible in a rendered note, and the chosen result: a typography ladder plus a `Hn` label in the gutter while editing, in hybrid mode only. CSS only; names the `reader.md` and `hybrid-mode.md` amendments it made. |
| [`heading-level-options-mockup.html`](heading-level-options-mockup.html) | Mockup — **open this** | Five columns over identical sample content; the ramp change appears in V4 and V6 only, V6 marking the chosen design, dark and light. |
| [`content-blocks.md`](content-blocks.md) | Current spec — pre-implementation | Code fences, tables, figures, math, diagram cards and html-live: anatomy, states, actions, tokens and proposals. AC1–AC23. |
| [`content-blocks-mockup.html`](content-blocks-mockup.html) | Mockup — **open this** | Every block in ready, loading, error and narrow states, dark and light. |
| [`edit-window.md`](edit-window.md) | Current spec — pre-implementation | The shared edit-window chrome: header, action bar, footer, geometry, maximize, history, focus, responsive. AC1–AC16. |
| [`edit-window-mockup.html`](edit-window-mockup.html) | Mockup — **open this** | Twelve boards: the three windows, maximized, narrow, phone, applying, error, blocked. |
| [`table-editor.md`](table-editor.md) | Current spec — pre-implementation | The table editor: grid, selection, clipboard, toolbar, blocked state, history, Apply, keyboard, phone. AC1–AC21. |
| [`table-editor-mockup.html`](table-editor-mockup.html) | Mockup — **open this** | Grid, editing, selection, clipboard, sort, blocked, narrow and phone boards. |
| [`list-editor.md`](list-editor.md) | Current spec — pre-implementation | The list editor: entry and scope, the treegrid and row anatomy, selection and roots, the five toolbar groups, sort and done-to-bottom rules, history, Apply, keyboard/ARIA, phone. AC1–AC22. |
| [`list-editor-mockup.html`](list-editor-mockup.html) | Mockup — **open this** | Eleven boards: default open, collapsed parent, stale, empty, phone, row anatomy, a mixed-level selection with a locked descendant, 720, single item, failed restore and a 120-row list, dark and light. |
| [`layout-editor.md`](layout-editor.md) | Current spec — pre-implementation | The layout editor: two entries and open state, the flat block listbox with type label and one-line summary, the four move tools, one-row drag, stale state, Apply/Cancel/focus, in-window history, keyboard/ARIA and phone. AC1–AC18. |
| [`layout-editor-mockup.html`](layout-editor-mockup.html) | Mockup — **open this** | Ten boards: open dark and light on a 10-block note, a row being dragged, row anatomy, stale notice, empty-note refusal, single block, 120-row list, 720 and 390 phone. |
| [`diagram-designers.md`](diagram-designers.md) | Current spec — pre-implementation | The Mermaid and Graphviz/WaveDrom designers: stage, sidebar, inspector, states, Apply, keyboard, phone. AC1–AC18. |
| [`diagram-designers-mockup.html`](diagram-designers-mockup.html) | Mockup — **open this** | Eight boards across both designer families, including compact and phone. |
| [`themes.md`](themes.md) | Current spec — pre-implementation | Theme accent colour: the `accent` config key, eight rainbow hues with dark and light palettes, contrast table, what follows the accent, graph mapping, the Settings Accent row and phone swatches, AC1–AC11. |
| [`themes-mockup.html`](themes-mockup.html) | Mockup — **open this** | Green and yellow accents on the dark shell, the Settings Accent swatch row in dark and light, the eight palettes with contrast ratios, and the 390 phone Appearance panel. |
| [`settings-modal.md`](settings-modal.md) | Current spec — pre-implementation | Settings and its seven tabs: nav, rows, forms, lists, the font-size preview tiles, auth states, keyboard, phone. AC1–AC28. |
| [`settings-modal-mockup.html`](settings-modal-mockup.html) | Mockup — **open this** | Every tab, validation, admin/viewer and narrow boards, dark and light. |
| [`activity-bar-order.md`](activity-bar-order.md) | Current spec — shipped control | The Settings → Appearance activity-bar list: grip drag, the `Hide` / `Unhide` toggle, hidden rows, the per-row view icon, the drop line, auto-scroll, focus and announcements, token mapping, conflicts C1–C11 and their resolution, AC1–AC15. |
| [`dialogs.md`](dialogs.md) | Current spec — pre-implementation | Auth, workspace, session, export and the shared dialog frame, with validation, states and phone. AC1–AC14. |
| [`dialogs-mockup.html`](dialogs-mockup.html) | Mockup — **open this** | Fifteen boards from sign-in to export progress, plus the toast. |
| [`lightboxes.md`](lightboxes.md) | Current spec — pre-implementation | The four full-screen viewers: open/close, controls, gestures, states, keyboard and phone. AC1–AC18. |
| [`lightboxes-mockup.html`](lightboxes-mockup.html) | Mockup — **open this** | Every viewer at fit and zoom, states, focus and phone. |
| [`source-editor.md`](source-editor.md) | Current spec — pre-implementation | Markdown source mode: edit bar, CodeMirror surface, split preview, save/dirty, draft bar, phone. AC1–AC18. |
| [`source-editor-mockup.html`](source-editor-mockup.html) | Mockup — **open this** | Source-only, split, dirty, menus, draft bar, narrow and phone. |
| [`hybrid-mode.md`](hybrid-mode.md) | Current spec — pre-implementation | WYSIWYG mode: page state, block chrome, grips, table/list overlays, code chip, save and conflict. AC1–AC19. |
| [`hybrid-mode-mockup.html`](hybrid-mode-mockup.html) | Mockup — **open this** | Idle, hover, focus, drag, table/list overlay, code chip, dirty, conflict and phone. |
| [`hybrid-rule-line.md`](hybrid-rule-line.md) | Current spec — shipped | The horizontal rule as an atomic character with two caret ends (`\|---` / `---\|`): the hybrid-only transparent caret line, the wrapper's serializer contract, the typing/deletion sides, AC1–AC12 and the T-RULE test plan. Reads `hybrid-mode.md`; the architecture rule section (§4.11) is amended in the same change. |
| [`hybrid-rule-line-mockup.html`](hybrid-rule-line-mockup.html) | Mockup / explainer — **open this** | Interactive: switch *Before: jumps* against *Rule as a character*, click the rule's left end (`\|---`) or right end (`---\|`), type `# Title`, Enter, delete it, use ↑/↓. Shows the wrapper, what the serializer sees, the file bytes and the test plan, dark and light. |
| [`hybrid-markdown-debug-pane.md`](hybrid-markdown-debug-pane.md) | Current spec — pre-implementation | The hybrid split-view toggle and the read-only Markdown column: anatomy, tokens, states, the 1140 px breakpoint, accessibility, proposals and AC1–AC21. |
| [`hybrid-markdown-debug-pane-mockup.html`](hybrid-markdown-debug-pane-mockup.html) | Mockup — **open this** | Six boards: closed, open dark and light, 900 px, the phone strip, and the empty/failed/focused pane states. |
| [`edit-bar-density.md`](edit-bar-density.md) | Current spec — **implemented: D-34, one 34 px row** | The markdown edit bar matched to the tab bar: 30 px controls in a 34 px row, one row at 1280–1920 with the More menu as overflow only (inline when it fits, hidden when empty), wraps to 65 px below, why the phone keeps 44, the CSS, markup, menu contract, AC1–AC15 and the canon updates. D-44 and D-36 are kept as history. |
| [`edit-bar-density-mockup.html`](edit-bar-density-mockup.html) | Mockup — **open this** | Six boards: the chosen 34 px row with Heading and More menus at a 704 px column, D-36 before it, the 393 px fallback, the phone strip (same geometry, fixed-overlay menus), the light pair, and the More menu open. |
| [`graph-view.md`](graph-view.md) | Current spec — pre-implementation | The `§graph` tab: header, controls, canvases, gestures, states, keyboard and phone. AC1–AC11. |
| [`graph-view-mockup.html`](graph-view-mockup.html) | Mockup — **open this** | 3D loading and ready, 2D, empty, error, large graph, 720, dark and light. |
| [`sessions-page.md`](sessions-page.md) | Current spec — pre-implementation | The `§sessions` content page: entry from the Sessions header, header and selection chip, card grid, card and tab-row anatomy, multi-select, the drag and row menu that move tabs between sessions, states, keyboard and ARIA, and the `moveSessionTabs` handoff. AC1–AC19. |
| [`sessions-page-mockup.html`](sessions-page-mockup.html) | Mockup — **open this** | The shell at 1280, the page at its two tracks (740 → two columns, 960 → three), the selection with its chip, a two-tab drag onto a marked card, read-only, dark and light. |
| [`mobile-shell.md`](mobile-shell.md) | Current spec — pre-implementation | The phone shell: mode, topbar, rail, drawer, Home, capture, Settings page, history, states. AC1–AC14. |
| [`mobile-shell-mockup.html`](mobile-shell-mockup.html) | Mockup — **open this** | 26 boards at 390 × 844: reader, drawer, Home, capture states, settings, auth-locked and offline, the rail with More, the More sheet dark and light, and one frame of the sheet mid-drag. |
| [`mobile-boot-paint.md`](mobile-boot-paint.md) | Current spec — shipped | The phone's boot paint: why Home flashed ahead of the note, the boot hold that replaces it, the waiting card (`#mobile-loading`), the state model, the open/close contract, edge cases, the implementation map, the 8 s bound, AC1–AC17. |
| [`mobile-boot-paint-mockup.html`](mobile-boot-paint-mockup.html) | Mockup — **open this** | The current flash and the new hold, dark and light at 390 × 844, the considered blank hold, the state model and the token table. |
| [`mobile-more-sheet.md`](mobile-more-sheet.md) | Current spec — shipped | The phone rail's view set (`PHONE_RAIL_SLOTS` / `PHONE_OFF_VIEWS`) and the More sheet that carries every remaining sidebar item: model, anatomy, states, behaviour, the grabber drag, ARIA, tokens, AC1–AC18. |
| [`mobile-settings.md`](mobile-settings.md) | Current spec — phone page | Settings as a full page in four segments — Appearance, Rail, Wallpaper, Server: the rail editor (↑/↓ order, Hide/Show, the rail/More divider, the Hidden group), the wallpaper group with a native colour select, the tablist contract, focus rules, copy and AC1–AC23. Theme, text size, server and Sign out ship; the rest is the handoff. |
| [`welcome.md`](welcome.md) | Current spec — pre-implementation | Welcome, no tabs, empty/no workspace, load failure, offline and first run. AC1–AC10. |
| [`welcome-mockup.html`](welcome-mockup.html) | Mockup — **open this** | Seven boards, dark and light, including the phone Home reference. |

Old design records (the shared edit window, the code-fence header, Sessions, the top-bar
session picker, the workspace picker, and their mockups) are frozen under
[`../archive/ui/`](../archive/ui/). They are history, not current specs.

## Reading order

| Job | Read |
| --- | --- |
| Write or review a design doc | [`guidelines.md`](guidelines.md) first — format, control ladder, ownership, exceptions, checklist. |
| Design any new screen or component | [`foundations.md`](foundations.md) first — tokens, type tokens, icons, focus, breakpoints — then [`typography.md`](typography.md) for the role each piece of text takes, then the matching surface doc. |
| Design or restyle a control | [`controls.md`](controls.md) after the foundations: anatomy, states, markup, ARIA, and the state matrix. |
| Choose a text size, or replace a `font-size` literal | [`typography.md`](typography.md): the role table, choosing a role, the retired literals and their deltas. |
| Build the app shell | [`shell-frame.md`](shell-frame.md): grid, topbar, rail, panel frame, outline, phone. Then [`tab-bar.md`](tab-bar.md) for the strip. |
| Build or change a side-panel view | [`side-panel-views.md`](side-panel-views.md) for Explorer, Pinned, Bookmarks and Recent; [`tabs-view.md`](tabs-view.md) for Tabs; [`tags-view.md`](tags-view.md) for Tags; [`sessions.md`](sessions.md) for Sessions; [`search-view.md`](search-view.md) for Search; [`ai-panel.md`](ai-panel.md) for AI. |
| Build or change a content-area page | [`graph-view.md`](graph-view.md) for the `§graph` pattern; [`sessions-page.md`](sessions-page.md) for the `§sessions` card grid and its drag. |
| Build or extend an edit window | [`edit-window.md`](edit-window.md) for the shared chrome, then [`table-editor.md`](table-editor.md), [`list-editor.md`](list-editor.md), [`layout-editor.md`](layout-editor.md) or [`diagram-designers.md`](diagram-designers.md) for the body. |
| Match a shipped surface that has no new spec | Use the frozen record under [`../archive/`](../archive/README.md) as source material, then write the new spec. |
| Change a shipped surface | Write the new spec first, then implement. Do not revive an archived doc as current. |
