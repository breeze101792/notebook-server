/* Build matrix/controls.json from matrix/controls-crawl.json.
 *
 * One row per (surface, key) pair: a control discovered in two surfaces (a tree
 * menu item is also the trigger of a dialog) is driven once per surface, in
 * that surface's state. Every field that is not mechanical is a decision this
 * file makes explicit:
 *
 *   kind        from the DOM type, with the overrides below
 *   state       the surface state the control first appears in, with overrides
 *   behaviour   the behaviour-spec.md anchor the control serves
 *   expect      a real observable for the rows that have one; null otherwise,
 *               which means "the universal set U1-U9 is the whole assertion"
 *   reveal      a control that must be clicked first so the row is reachable
 *
 * Run: node tests/browser/matrix/build-controls.js
 */
const fs = require("fs");
const path = require("path");

const DIR = __dirname;
const CRAWL = process.env.CRAWL_IN || path.join(DIR, "controls-crawl.json");
const OUT = process.env.ROWS_OUT || path.join(DIR, "controls.json");

const crawl = JSON.parse(fs.readFileSync(CRAWL, "utf8"));

/* Every surface the crawl carries gets rows; the driver and this file are one
 * pair, so a surface with a recipe has rows by construction. */
const SURFACES = ["shell", "tree", "tabs", "activity-bar", "side-panels",
  "dialogs", "settings",
  "reader", "edit-bar", "table-editor", "list-editor", "layout-editor",
  "designers", "ai-panel",
  "export", "mobile", "lightbox", "pwa"];

/* M4: the orphans the gate already knows about, pinned by key. A discovered
 * control that stops painting and is not in this set fails G6; one that leaves
 * the set is reported as healed. Every one of these is a control the app
 * cannot paint in any state the matrix declares. */
const ORPHANS = [
  "id:designer-alert-dismiss",
  "id:designer-edit-source",
  "id:designer-inspector-grabber",
  "id:designer-retry",
  "id:dw-error-edit-source",
  "id:dw-readonly-edit-source",
  "id:dw-retry",
  'name:#ai-chat-manager:button:"Clear search"',
  'name:#ai-chat-manager:button:"Delete all chats"',
  'name:#dw-alert:button:"Dismiss error"',
  'name:#outline-view:button:"Close panel"',
];

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-")
  .replace(/^-+|-+$/g, "").slice(0, 60);

/* ------------------------------------------------------------- behaviour */

function behaviourFor(surface, key) {
  const k = key;
  if (k.includes("settings-auth-") || k.includes("settings-tokens-")
      || k === "id:sessions-page-btn" || k === "id:logout-btn") return "C12";
  if (k.includes("settings-ai-") || k.includes(":button:\"Add agent\"")) return "C6";
  if (k.includes("settings-watch-toggle")) return "C16";
  if (surface === "settings") return "C13";
  if (surface === "side-panels") {
    if (k.includes("search")) return "C7";
    if (k.includes("tags")) return "C8";
    if (k.includes("bookmarks")) return "C9";
    if (k.includes("graph")) return "C10";
    if (k.includes("tabs-view") || k.includes("#tabs-view") ||
        k.includes(".tab-item-wrap")) return "C2";
    if (k.includes("#sessions")) return "C2";
    if (k.includes("#outline")) return "C1";
    return "C1";
  }
  if (surface === "dialogs") {
    if (k.includes("#tag-dialog") || k.includes("#tag-form")) return "C8";
    if (k.includes("#workspace-dialog") || k.includes("#ws-")) return "C13";
    if (k.includes("#session-dialog") || k.includes("#session-")) return "C2";
    if (k.includes("#nb-menu")) return "C1";
    return "C1";
  }
  if (surface === "tabs") return "C2";
  if (surface === "activity-bar") {
    if (k === "id:activity-graph-btn" || k.includes("activity-graph")) return "C10";
    if (k === "id:activity-settings-btn" || k === "id:workspace-rail-btn") return "C13";
    if (k === "id:logout-btn") return "C12";
    if (k === "id:activity-more-btn") return "C14";
    return "C1";
  }
  if (surface === "reader" || surface === "edit-bar") return "C3";
  if (surface === "table-editor") return "C4";
  if (surface === "list-editor") return "C5";
  if (surface === "layout-editor") return "C19";
  if (surface === "designers") return "C15";
  if (surface === "ai-panel") return "C6";
  if (surface === "export") return "C11";
  if (surface === "mobile") return "C14";
  if (surface === "lightbox") return "C3";
  if (surface === "pwa") return "C17";
  if (surface === "shell") {
    if (k === "id:brand" || k === "id:workspace-switch" ||
        k === "id:workspace-rail-btn") return "C1";
    if (k === "id:session-switch") return "C2";
    if (k === "id:back-btn") return "C14";
    if (k === "id:edit-toggle") return "C3";
    if (k === "id:logout-btn") return "C12";
    return "C13";
  }
  return "C1";
}

/* ------------------------------------------------------------- overrides */

/* Keyed by "surface|key". Only the fields present override the defaults. */
const ROW_OVERRIDES = {
  /* --- tree: the row itself opens the note / toggles the folder --------- */
  "tree|path:#file-tree:notes/a.md": {
    expect: { dom: '.tab[data-path="notes/a.md"]' },
  },
  "tree|path:#file-tree:notes": {
    /* Every boot expands the fixture folders, so the row's click is the
     * collapse half of the toggle. */
    expect: { dom: '#file-tree .tree-row[data-path="notes"][aria-expanded="false"]' },
  },
  "tree|path:#file-tree:Welcome.md": {
    expect: { dom: '#viewer-content h1' },
  },
  "tree|id:sidebar-refresh": {
    expect: { request: "2xx GET /api/tree" },
  },
  "tree|id:brand": {
    expect: { request: "2xx GET /api/tree" },
  },
  "tree|id:sidebar-collapse": {
    layoutChange: true,
    expect: { dom: "!#file-tree" },
  },
  "settings|id:settings-auth-viewer-remove": {
    /* Confirm clears the viewer password and reloads the app. */
    kind: "destructive",
    closesModal: true,
  },  "tree|id:explorer-top-toggle": {
    expect: { dom: '#explorer-top-toggle[data-mode="bookmarks"]' },
  },
  "tree|name:.tree-row[data-path=\"notes/a.md\"]:generic:\"Add bookmark\"": {
    expect: { state: { bookmarks: ["notes/a.md"] } },
  },
  "tree|name:#nb-menu:button:\"Add bookmark\"": {
    expect: { state: { bookmarks: ["notes/a.md"] } },
  },
  "tree|name:#nb-menu:button:\"Open\"": {
    expect: { dom: '.tab[data-path="notes/a.md"]' },
  },
  "tree|name:#nb-menu:button:\"Copy path\"": { expect: null },
  "tree|name:#nb-menu:button:\"Delete\"": {
    expect: { dialog: { type: "confirm", message: "cannot be undone" },
      disk: "-notes/a.md" },
  },
  "tree|name:#nb-menu:button:\"Collapse all folders\"": {
    expect: { dom: '#file-tree .tree-row[data-path="notes"]' },
  },

  /* --- tabs ------------------------------------------------------------- */
  "tabs|path:#tab-list:Welcome.md": {
    expect: { dom: '.tab.active[data-path="Welcome.md"]' },
  },
  "tabs|path:#tab-pinned:Welcome.md": {
    expect: { dom: '.tab.active[data-path="Welcome.md"]' },
  },
  "tabs|name:.tab[data-path=\"Welcome.md\"]:button:\"Close Welcome.md\"": {
    expect: { dom: "!.tab[data-path=\"Welcome.md\"]" },
  },

  /* --- activity bar ----------------------------------------------------- */
  "activity-bar|view:#activity-bar:search": {
    expect: { dom: '[data-view="search"]' },
  },
  "activity-bar|view:#activity-bar:tags": {
    expect: { dom: '[data-view="tags"]' },
  },
  "activity-bar|id:activity-settings-btn": {
    opens: "#settings-overlay",
    expect: { dom: "#settings-overlay" },
  },
  "activity-bar|id:activity-graph-btn": {
    opens: "#graph-view",
    expect: { dom: "#graph-view" },
  },
  "activity-bar|id:workspace-rail-btn": {
    opens: "#workspace-menu",
    expect: { dom: "#workspace-menu" },
  },
  "activity-bar|id:logout-btn": { expect: { dom: "#auth-overlay" }, allow4xx: true },

  /* --- side panels ------------------------------------------------------ */

  "side-panels|name:#search-view:button:\"Advanced\"": {
    expect: { dom: "#search-panel-advanced" },
  },
  "side-panels|name:#search-view:button:\"Clear search\"": {
    /* The clear button exists only while the query is non-empty. */
    preType: [{ selector: "#search-view .search-panel-input", text: "needle" }],
  },
  "side-panels|name:#tabs-view:button:\"Collapse Tabs\"": { expect: null },
  "side-panels|name:#sessions-view:button:\"New session\"": {
    opens: "#session-dialog",
    expect: { dom: "#session-dialog" },
  },
  "side-panels|name:#sessions-view:button:\"Collapse Sessions\"": { expect: null },
  "side-panels|path:#bookmarks-list:notes/a.md": {
    expect: { dom: '.tab[data-path="notes/a.md"]' },
  },
  "side-panels|id:bookmarks-add": {
    expect: { state: { bookmarks: ["notes/a.md", "Welcome.md"] } },
  },
  /* The error card's state fails GET /api/graph on purpose, so the browser's
   * own "Failed to load resource" line is the fixture, not a defect. */
  "side-panels|id:graph-view-state-action": { allowFailedResource: true },
  /* The camera is fitted when the graph opens; the button re-fits it to the
   * same framing. */
  "side-panels|id:graph-view-fit": {
    noop: "the camera is already fitted to the graph when the view opens",
  },
  "side-panels|id:graph-view-mode-2d": {
    expect: { config: { graphMode: "2d" }, dom: '#graph-view-mode-2d[aria-pressed="true"]' },
  },
  "side-panels|id:graph-view-mode-3d": {
    expect: { config: { graphMode: "3d" }, dom: '#graph-view-mode-3d[aria-pressed="true"]' },
  },
  "side-panels|name:#tags-view:button:\"Collapse Tags\"": { expect: null },
  "side-panels|name:#outline-view:button:\"Collapse outline\"": { layoutChange: true },
  /* The only outline entry points at the heading already in view. */
  "side-panels|name:#outline:link:\"Welcome\"": {
    noop: "the note is already scrolled to the heading this entry targets",
  },
  /* The fixture has one session and it is the active one. */
  "side-panels|name:#sessions-list:button:\"Main1 tab\"":
    { noop: "the session is already the active one" },
  "mobile|name:#sessions-list:button:\"Main1 tab\"":
    { noop: "the session is already the active one" },
  "side-panels|view:#activity-bar-right:outline": { layoutChange: true },

  /* --- dialogs ---------------------------------------------------------- */
  "dialogs|name:#nb-menu:button:\"New file…\"": {
    expect: { dialog: { type: "prompt", message: "New file name" } },
  },
  "dialogs|name:#nb-menu:button:\"New folder…\"": {
    expect: { dialog: { type: "prompt", message: "New folder name" } },
  },
  "dialogs|name:#nb-menu:button:\"Rename / Move…\"": {
    expect: { dialog: { type: "prompt", message: "Rename|Move" } },
  },
  "dialogs|name:#nb-menu:button:\"Delete\"": {
    kind: "destructive",
    expect: { dialog: { type: "confirm", message: "cannot be undone" },
      disk: "-notes/a.md" },
  },
  "dialogs|name:#nb-menu:button:\"Export…\"": {
    expect: { dom: "#export-overlay" },
  },
  "dialogs|id:tag-submit": { expect: null },

  "dialogs|id:tags-add": { opens: "#tag-dialog" },
  "dialogs|id:ws-submit": { expect: null },
  "dialogs|id:session-submit": { expect: null },

  /* --- settings --------------------------------------------------------- */
  "settings|id:settings-close": {
    closesModal: true,
    expect: { dom: "!#settings-overlay" },
  },
  "settings|id:settings-close-btn": { closesModal: true },
  "settings|id:settings-hide-tabbar": {
    expect: { config: { hideTabBar: true } },
  },
  "settings|id:settings-hide-topbar": {
    expect: { config: { hideTopbar: true } },
  },
  "settings|id:settings-autosave-toggle": {
    expect: { config: { autosave: false } },
  },
  "settings|name:#settings-section-appearance:radio:\"Dark\"": {
    expect: { config: { theme: "dark" } },
  },
  "settings|name:#settings-section-appearance:radio:\"Light\"": {
    expect: { config: { theme: "light" } },
  },
  "settings|id:settings-tab-appearance": {
    expect: { dom: "#settings-section-appearance" },
  },
  "settings|id:settings-tab-security": {
    expect: { dom: "#settings-section-security" },
  },
  "settings|id:settings-tab-about": {
    expect: { dom: "#settings-section-about" },
  },
  "settings|id:settings-workspace-add": {
    opens: "#workspace-dialog",
    expect: { dom: "#workspace-dialog" },
  },
  /* Rename opens the workspace dialog on the existing workspace. */
  "settings|name:#settings-workspace-list:button:\"Rename\"": {
    expect: { dom: "#workspace-dialog" },
  },
  /* The active workspace's row is not a picker: workspaces.js only wires the
   * click on a row that is neither active nor missing. */
  "settings|name:#settings-workspace-list:button:\"NotebookActiveDefault<tmp>/notebook\"": {
    noop: "the row of the active workspace is not clickable",
  },
  "settings|id:settings-auth-admin-remove-btn": {
    expect: { dom: "#settings-auth-admin-remove" },
  },
  "settings|id:settings-ai-add": {
    expect: { dom: "#settings-ai-name" },
  },

  "settings|id:settings-ai-cancel": { expect: { dom: "!#settings-ai-cancel" } },
  /* The change-password form is always shown and starts empty; Cancel only
   * clears the fields, so on a pristine form it changes nothing. */
  "settings|id:settings-auth-admin-cancel": {
    noop: "the change-password form starts empty; Cancel clears fields that are already empty",
  },
  "settings|id:settings-ai-saveas": { expect: null },

  /* --- reader: the buttons the renderer adds to a fence ----- ----------- */
  "reader|name:#viewer-content:button:\"Column menu\"": { expect: null },
  "reader|name:#viewer-content:button:\"Copy code to clipboard\"": { expect: null },
  "reader|name:#viewer-content:button:\"Copy image\"": { expect: null },
  "reader|name:#viewer-content:button:\"Copy code as image\"": { expect: null },
  "reader|id:viewer-content": { expect: null },

  /* --- edit bar: the mode exits, the submenu openers and the debug pane
   * all have one observable the docs pin (C3). -------------------------- */
  "edit-bar|id:close-edit-btn": { expect: { dom: "!#edit-bar" } },
  "edit-bar|id:save-btn": {
    expect: { disk: "~rich.md", request: "2xx POST /api/file" },
  },
  /* Revert on a clean session exits edit mode with no dialog, exactly like
   * Close; on a dirty one it opens the revert dialog (edit-exit-dialog.md). */
  "edit-bar|id:revert-edit-btn": { expect: { dom: "!#edit-bar" } },
  "edit-bar|id:hybrid-debug-btn": { expect: { dom: "#hybrid-debug-pane" } },
  "edit-bar|id:preview-btn": { expect: null },
  "edit-bar|act:#edit-bar:emoji": { expect: { dom: ".eb-emoji-panel" } },
  "edit-bar|act:#edit-bar:heading-menu": { expect: { dom: ".eb-heading-menu" } },
  "edit-bar|act:#edit-bar:list-menu": { expect: { dom: ".eb-list-menu" } },
  "edit-bar|act:#edit-bar:more-menu": { expect: { dom: ".eb-more-menu" } },
  "edit-bar|act:#edit-bar:table-menu": { expect: { dom: ".eb-table-menu" } },
  "edit-bar|act:#edit-bar:example-menu": { expect: { dom: ".eb-example-menu" } },
  "edit-bar|act:#edit-bar:layout": {
    expect: { dom: "#layout-editor-overlay:not([hidden])" },
  },

  /* The HTML-live example's own demo calls navigator.serviceWorker, which the
   * preview sandbox blocks by design; the pageerror is the example's. */
  "edit-bar|act:#edit-bar:example-block~12": { allowPageErrors: true },
  /* Image and Link ask for a URL with a native prompt, then insert. */
  "edit-bar|act:#edit-bar:image": {
    expect: { dialog: { type: "prompt", message: "Image URL" } },
  },
  "edit-bar|act:#edit-bar:link": {
    expect: { dialog: { type: "prompt", message: "Link URL" } },
  },
  /* Nothing has been typed, so there is nothing to redo. */
  "edit-bar|act:#edit-bar:redo": {
    noop: "the editor holds no undone edit to redo",
  },

  /* --- table editor: Cancel and Close write nothing, Apply writes only
   * what the window changed (a no-op Apply writes nothing, C4). ---------- */
  "table-editor|id:table-editor-close": { closesModal: true, expect: { dom: "!#table-editor-overlay" } },
  "table-editor|id:table-editor-cancel": { closesModal: true, expect: { dom: "!#table-editor-overlay" } },
  "table-editor|id:table-editor-apply": { closesModal: true, expect: { dom: "!#table-editor-overlay" } },
  "table-editor|name:#table-editor-overlay:button:\"Maximize\"": { layoutChange: true },

  /* --- list editor: same shell contract (C5). --------------------------- */
  "list-editor|id:list-editor-close": { closesModal: true, expect: { dom: "!#list-editor-overlay" } },
  "list-editor|id:list-editor-cancel": { closesModal: true, expect: { dom: "!#list-editor-overlay" } },
  "list-editor|id:list-editor-apply": { closesModal: true, expect: { dom: "!#list-editor-overlay" } },
  "list-editor|name:#list-editor-overlay:button:\"Maximize\"": { layoutChange: true },

  /* --- layout editor: same shell contract (C19). ------------------------- */
  "layout-editor|id:layout-editor-close": { closesModal: true, expect: { dom: "!#layout-editor-overlay" } },
  "layout-editor|id:layout-editor-cancel": { closesModal: true, expect: { dom: "!#layout-editor-overlay" } },
  "layout-editor|id:layout-editor-apply": { closesModal: true, expect: { dom: "!#layout-editor-overlay" } },
  "layout-editor|name:#layout-editor-overlay:button:\"Maximize\"": { layoutChange: true },

  /* --- designers: Apply is the only write; with no gesture it is a no-op
   * that still closes the window (C15). --------------------------------- */
  "designers|id:designer-close": { closesModal: true, expect: { dom: "!#designer-overlay" } },
  "designers|id:designer-cancel": { closesModal: true, expect: { dom: "!#designer-overlay" } },
  "designers|id:designer-apply": { closesModal: true, expect: { dom: "!#designer-overlay" } },
  "designers|id:dw-close": { closesModal: true, expect: { dom: "!#dw-designer-overlay" } },
  "designers|id:dw-cancel": { closesModal: true, expect: { dom: "!#dw-designer-overlay" } },
  "designers|id:dw-apply": { closesModal: true, expect: { dom: "!#dw-designer-overlay" } },
  /* The select tool is the active tool (aria-pressed="true" in the markup). */
  "designers|id:designer-tool-select": {
    noop: "the select tool is already the active tool",
  },
  /* A shape button that is already pressed selects the shape it names. */
  "designers|name:#designer-add-fields:button:\"Add rectangle node\"": {
    noop: "the rectangle is already the selected shape",
  },
  "designers|name:#dw-add-fields:button:\"Box\"": {
    noop: "the box is already the selected shape",
  },
  /* The diagram is fitted to the canvas when the designer opens. */
  "designers|name:#designer-canvas:button:\"Fit diagram\"": {
    noop: "the diagram already fits the canvas when the designer opens",
  },

  /* --- AI panel: Reject leaves the note alone; Apply is the one card that
   * writes, through /api/edit (C6). ------------------------------------- */
  "ai-panel|name:#ai-chat-log:button:\"Reject\"": { expect: null },
  "ai-panel|name:#ai-chat-log:button:\"Apply\"": {
    expect: { disk: "~notes/a.md", request: "2xx POST /api/edit" },
  },
  "ai-panel|id:ai-input": { expect: null },
  "ai-panel|name:#ai-chat-manager:button:\"Delete all chats\"": { expect: null },

  /* --- export: the two cancel paths close the dialog (C11). ------------- */
  "export|id:export-close": { closesModal: true, expect: { dom: "!#export-overlay" } },
  "export|id:export-close-btn": { closesModal: true, expect: { dom: "!#export-overlay" } },
  "export|id:export-preview": { expect: null },
  "export|id:export-run": { expect: null },

  /* --- mobile: the two sheets open from their rail controls (C14). ------ */
  "mobile|id:activity-more-btn": { expect: { dom: "#mobile-views-sheet" } },
  "mobile|id:mobile-more": { expect: { dom: "#mobile-views-sheet" } },

  /* --- lightbox: Close hides its own overlay. --------------------------- */
  "lightbox|id:mlb-close": { closesModal: true, expect: { dom: "!#mermaid-lightbox" } },
  "lightbox|id:svglb-close": { closesModal: true, expect: { dom: "!#svg-lightbox" } },
};

/* ------------------------------------------------- destructive (M5) ------ */

/* Every control whose name or identifier is delete/remove/clear/reset/trash/
 * erase/logout/sign-out. The list is explicit, so a new button with one of
 * those words is a deliberate decision here rather than a silent action row.
 * A value of "" means the control prompts; a string means it does not, and the
 * string is the reason the row records. */
const DESTRUCTIVE = {
  'tree|name:#nb-menu:button:"Delete"': "",
  'dialogs|name:#nb-menu:button:"Delete"': "",
  'activity-bar|id:logout-btn': "signs out at once; auth.js raises no dialog",
  'mobile|id:logout-btn': "signs out at once; auth.js raises no dialog",
  'side-panels|name:#search-view:button:\"Clear search\"':
    "clears the search box it sits in; there is nothing to confirm",
  'mobile|name:#search-view:button:\"Clear search\"':
    "clears the search box it sits in; there is nothing to confirm",
  'settings|id:settings-auth-viewer-remove': "",
  'settings|id:settings-auth-admin-remove-btn':
    "opens the disable-auth form; it removes nothing itself",
  'settings|id:settings-auth-admin-remove-confirm':
    "needs the current admin password typed first; with the field empty it reports an error and raises no dialog",
  'settings|id:settings-auth-admin-remove-current':
    "a password field inside the disable-auth form; it removes nothing",
  'settings|id:settings-shortcuts-reset-all':
    "restores the default key bindings; no dialog",
  'settings|name:#settings-shortcuts-list:button:"Reset"':
    "restores one default binding; no dialog",
  'settings|name:#settings-shortcuts-list:button:"Reset"~2':
    "restores one default binding; no dialog",
  'settings|name:#settings-shortcuts-list:button:"Reset"~3':
    "restores one default binding; no dialog",
  'settings|name:#settings-shortcuts-list:button:"Reset"~4':
    "restores one default binding; no dialog",
  'settings|name:#settings-shortcuts-list:button:"Reset"~5':
    "restores one default binding; no dialog",
  'settings|name:#settings-shortcuts-list:button:"Reset"~6':
    "restores one default binding; no dialog",
  'settings|name:#settings-shortcuts-list:button:"Reset"~7':
    "restores one default binding; no dialog",
  'settings|name:#settings-shortcuts-list:button:"Reset"~8':
    "restores one default binding; no dialog",
  'settings|name:#settings-shortcuts-list:button:"Reset"~9':
    "restores one default binding; no dialog",
  'settings|name:#settings-shortcuts-list:button:"Reset"~10':
    "restores one default binding; no dialog",
  'settings|name:#settings-ai-list:button:"Remove"': "",
  'settings|name:#settings-workspace-list:button:"Remove"':
    "disabled in every matrix state: the fixture's only workspace is the default and the active one, so it cannot be removed (T5)",
  'edit-bar|act:#edit-bar:clear':
    "clears the selection's formatting; no dialog",
  'edit-bar|act:#edit-bar:table-col-delete': "deletes a table column; no dialog",
  'edit-bar|act:#edit-bar:table-delete': "deletes the table; no dialog",
  'edit-bar|act:#edit-bar:table-row-delete': "deletes a table row; no dialog",
  'table-editor|id:te-clear': "clears the selected cells; no dialog",
  'table-editor|id:te-delete-col': "deletes a table column; no dialog",
  'table-editor|id:te-delete-row': "deletes a table row; no dialog",
  'table-editor|id:te-delete-table': "deletes the table; no dialog",
  'list-editor|id:le-delete': "deletes the selected list item; no dialog",
  'designers|id:designer-inspector-clear':
    "clears the inspector fields; no dialog",
  'designers|id:dw-inspector-clear':
    "clears the inspector fields; no dialog",
  'ai-panel|name:#ai-chat-manager:button:"Clear search"':
    "clears the chat-manager search box; no dialog",
  'ai-panel|name:#ai-chat-manager:button:"Delete all 1 chat for this note"':
    "opens an inline confirm box on the first click; the native dialog is never used",
  'ai-panel|name:#ai-chat-manager:button:"Delete all chats"':
    "opens an inline confirm box on the first click; the native dialog is never used",
  'ai-panel|name:#ai-chat-manager:button:"Delete \u201chello\u201d"':
    "opens an inline confirm box on the first click; the native dialog is never used",
  'ai-panel|name:#ai-view:button:"Clear conversation"':
    "clears the open conversation; no dialog",
};

/* A choice already at the fixture's value is a genuine no-op: the gesture
 * cannot move a radio that is already selected, and pretending otherwise makes
 * U10 meaningless. Declared here, in the data, so the row says why. */
const NOOP_ALREADY =
  "already at the fixture's value: a choice cannot move off itself";

/* ------------------------------------------------------ baseline guard (M6) */

/* Controls whose state must not be the surface's first state. */
const STATE_OVERRIDES = {
  /* The rail's workspace mount paints only while the topbar is hidden. */
  "activity-bar|id:workspace-rail-btn": "rail-hidden-controls",
  "settings|id:settings-auth-admin-new": "auth-off",
  "settings|id:settings-auth-admin-confirm": "auth-off",
  "settings|id:settings-auth-admin-save": "auth-off",
  "settings|id:settings-auth-admin-current": "admin",
  "settings|id:settings-auth-admin-new2": "admin",
  "settings|id:settings-auth-admin-confirm2": "admin",
  "settings|id:settings-auth-admin-save2": "admin",
  "settings|id:settings-auth-admin-cancel": "admin",
  "settings|id:settings-auth-admin-remove-btn": "admin",
  "settings|id:settings-auth-admin-remove-current": "admin",
  "settings|id:settings-auth-admin-remove-confirm": "admin",
  "settings|id:settings-auth-viewer-pw": "admin",
  "settings|id:settings-auth-viewer-confirm": "admin",
  "settings|id:settings-auth-viewer-save": "admin",
  "settings|id:settings-auth-viewer-remove": "admin",
  "settings|id:settings-tokens-name": "admin",
  "settings|id:settings-tokens-role": "admin",
  "settings|id:settings-tokens-create": "admin",
  /* Stage-2 states that expose a control its first state cannot paint. */
  "settings|id:settings-ai-cancel": "provider-edit",
  "settings|id:settings-ai-saveas": "provider-edit",
  "side-panels|id:graph-view-chip-close": "graph/selected",
  "side-panels|id:graph-view-state-action": "graph/error",
  "edit-bar|id:save-btn": "hybrid-dirty",
  /* The debug pane only exists in hybrid mode, so the toggle is driven there. */
  "edit-bar|id:hybrid-debug-btn": "hybrid",
  "ai-panel|name:#ai-view:button:\"Stop generating\"": "streaming",
};

/* State rules for controls whose first state cannot paint or drive them.
 * Keyed by the discovered key, the same way the overrides above are. */
const STATE_RULES = [
  /* The compact window's canvas controls sit under the build sheet there. */
  [/^designers\|name:#dw-overlay-layer:/, "dot"],
  /* The chat manager replaces the chat group, so a turn control only lives in
   * a state that has a finished turn. */
  [/^ai-panel\|name:#ai-chat-log:/, "tool-approval"],
];

/* Kind rules: a listbox option that selects a slice is navigation, not a
 * choice that must round-trip (§6 T2 applies to toggles and choices). */
const KIND_RULES = [
  [/^designers\|name:#dw-slice-ruler:option:/, "action"],
];

/* Controls whose click is documented to change the layout, so U6 is not
 * scored: collapsing a panel and closing a modal both move the anchor. */
function isLayoutChange(surface, key) {
  return /button:"Collapse/.test(key) || /collapse-view/.test(key) ||
    /button:"(Maximize|Restore)"/.test(key) ||
    /* a phone sheet row closes the sheet it was opened from */
    /name:#mobile-views-sheet:/.test(key) ||
    /button:"Close settings"/.test(key) ||
    /* deleting the last table takes the editor window with it */
    /id:te-delete-table$/.test(key) ||
    /* the accessible graph list opens a note, which leaves the graph tab */
    /#graph-view-sr-list:/.test(key) ||
    /* leaving edit mode hides the bar that is the anchor */
    /id:(close|revert)-edit-btn$/.test(key);
}

/* A hidden settings sub-form has no aria-controls wiring; the row names the
 * control that opens it. */
const REVEALS = [
  [/^settings\|id:settings-auth-viewer-(pw|confirm|save|remove)$/,
    ["#settings-auth-viewer-toggle"]],
  [/^settings\|id:settings-auth-admin-remove-(current|confirm)$/,
    ["#settings-auth-admin-remove-btn"]],
];

function classify(surface, key, c) {
  const o = ROW_OVERRIDES[surface + "|" + key] || {};
  let kind = o.kind || c.kind;
  /* A left-click on the row's inline ⋯ opens the same context menu a
   * right-click does, so that row is the menu's opener. */
  if (!o.kind && c.cls === "tree-more") kind = "menu";
  if (!o.kind && c.cls === "tree-star") kind = "toggle";
  if (!o.kind && (c.name === "Enable" || c.name === "Disable")) kind = "action";
  if (!o.kind && (key === "id:explorer-top-toggle" || key === "id:settings-watch-toggle")) {
    kind = "action";
  }
  for (const [re, forced] of KIND_RULES) {
    if (!o.kind && re.test(surface + "|" + key)) kind = forced;
  }
  if (!o.opens) {
    if (c.cls === "tree-more") o.opens = "#nb-menu";
    else if (c.cls === "session-add") o.opens = "#session-dialog";
    else if (c.cls === "settings-nav-item") o.opens = null;
  }
  return { kind, o };
}

/* A control whose row can activate a file moves that path to the front of the
 * MRU list (app.js updateRecent), so the row expects the promotion instead of
 * the old bytes. Keyed by the discovered key: a `path:` key that names a note
 * is that note's opener, whatever region renders it. */
function mruPathOf(key) {
  const m = /^path:[^:]+:(.+\.md)$/.exec(key);
  return m ? m[1] : null;
}

function build() {
  const rows = [];
  const baseline = {};
  const seen = new Set();
  const surfaces = crawl.meta.surfaces.filter((s) => SURFACES.includes(s));

  for (const surface of surfaces) {
    baseline[surface] = {};
    for (const [state, n] of Object.entries(crawl.meta.counts[surface] || {})) {
      baseline[surface][state] = { min: n, max: n };
    }
    const keys = new Set();
    for (const list of Object.values(crawl.discovered[surface] || {})) {
      for (const k of list) keys.add(k);
    }
    for (const key of Array.from(keys).sort()) {
      const c = crawl.controls[key];
      if (!c) continue;
      /* A row's default state is the first one the surface declares, not the
       * alphabetically first one: a phone row belongs in `phone-390`, never in
       * a drawer that happens to sort earlier. */
      const declared = (crawl.meta.states || {})[surface] || [];
      const states = c.states
        .filter((s) => s.startsWith(surface + "/"))
        .map((s) => s.slice(surface.length + 1))
        .sort((a, b) => {
          const ia = declared.indexOf(a), ib = declared.indexOf(b);
          return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
        });
      const idKey = surface + "|" + key;
      let state = STATE_OVERRIDES[idKey] || null;
      if (!state) {
        for (const [re, target] of STATE_RULES) {
          if (re.test(idKey) && states.includes(target)) { state = target; break; }
        }
      }
      /* Prefer a state the control actually paints in: an enumerated control
       * inside a hidden view cannot show an effect there. */
      if (!state) {
        const painted = ((crawl.meta || {}).painted || {})[surface] || {};
        state = states.find((st) => (painted[st] || []).includes(key)) || states[0];
      }
      if (!states.includes(state)) state = states[0];
      const { kind: baseKind, o } = classify(surface, key, c);
      let kind = baseKind;
      /* M5: a destructive word in the name or the identifier makes the row
       * destructive, whether or not the control prompts. */
      const destructiveKey = surface + "|" + key;
      const destructive = Object.prototype.hasOwnProperty.call(DESTRUCTIVE, destructiveKey);
      if (destructive) kind = "destructive";
      let id = surface + "." + slug(key.replace(/^[a-z]+:/, ""));
      while (seen.has(id)) id += "-x";
      seen.add(id);

      let expect = Object.prototype.hasOwnProperty.call(o, "expect")
        ? o.expect : null;
      /* A phone settings tab names its own panel through aria-controls. */
      if (expect === null && c.controls && /^id:mobile-tab-/.test(key)) {
        expect = { dom: "#" + c.controls };
      }
      let reveal = o.reveal || [];
      if (!reveal.length) {
        for (const [re, list] of REVEALS) {
          if (re.test(idKey)) { reveal = list; break; }
        }
      }
      /* The phone settings page is tabbed: a control's hidden ancestor names
       * the tab that shows it (aria-controls -> #mobile-panel-<id>). */
      if (!reveal.length && c.hiddenBy &&
          c.hiddenBy.indexOf("#mobile-panel-") === 0) {
        reveal = ["#mobile-tab-" + c.hiddenBy.slice("#mobile-panel-".length)];
      }
      const row = {
        id,
        surface,
        state,
        key,
        kind,
        action: { gesture: kind === "menu" ? "click" : "click" },
        expect,
        destructive: kind === "destructive",
        reversible: kind === "toggle",
        behaviour: behaviourFor(surface, key),
      };
      const mru = mruPathOf(key);
      if (mru && kind !== "menu") row.mru = mru;
      if (kind === "menu") row.opens = o.opens || null;
      if (reveal.length) row.reveal = reveal;
      /* A Reset button only exists once its row has a non-default binding, so
       * the row rebinds first through the real capture flow and restores the
       * default with the click it drives. */
      if (/:button:"Reset"(~\d+)?$/.test(key)) {
        const changeKey = key.replace(/:button:"Reset"/, ':button:"Change…"');
        const change = crawl.controls[changeKey];
        if (change) {
          row.reveal = [change.selector].concat(row.reveal || []);
          row.preKeys = ["F9"];
        }
      }
      if (o.preType) row.preType = o.preType;
      if (o.closesModal) row.closesModal = true;
      if (o.allow4xx) row.allow4xx = true;
      if (o.layoutChange || isLayoutChange(surface, key)) row.layoutChange = true;
      if (o.allowPageErrors) row.allowPageErrors = true;
      if (o.allowFailedResource) row.allowFailedResource = true;
      if (destructive) {
        if (DESTRUCTIVE[destructiveKey]) {
          row.noPrompt = true;
          row.noPromptReason = DESTRUCTIVE[destructiveKey];
        }
      }
      if (typeof o.noop === "string") row.noop = o.noop;
      /* U10: a control the app never paints in any declared state cannot show
       * an effect when the harness clicks it. G6 still names it every run. */
      if (!row.expect && !row.noop && ORPHANS.includes(key)) {
        row.noop = "the control never paints in any matrix state (G6 orphan)";
      }
      /* U10: a choice that is already selected cannot move. The crawl records
       * the fixture's own state, so this is read, not guessed. */
      if (!row.expect && !row.noop && kind === "choice" &&
          (c.checked === true || c.selected === "true")) {
        row.noop = NOOP_ALREADY;
      }
      /* A select with no other option cannot move either. */
      if (!row.expect && !row.noop && kind === "choice" && c.tag === "select" &&
          typeof c.options === "number" && c.options < 2) {
        row.noop = "the select offers no other value in this state";
      }
      rows.push(row);
    }
  }

  const doc = {
    meta: {
      schema: 1,
      crawl: "controls-crawl.json",
      surfaces,
      baseline,
      orphans: ORPHANS,
      built: new Date().toISOString().slice(0, 10),
    },
    rows,
  };

  /* M6: the baseline is the count the crawl this file guards produced. It may
   * rise (a new control) on a rebuild, but never fall silently: a drop means a
   * surface rendered fewer controls, which is exactly the regression G4
   * exists to catch, and adopting the lower count would hide it. */
  const previous = fs.existsSync(OUT)
    ? JSON.parse(fs.readFileSync(OUT, "utf8")) : null;
  const oldBaseline = (previous && previous.meta && previous.meta.baseline) || {};
  const drops = [];
  for (const surface of Object.keys(baseline)) {
    for (const [state, range] of Object.entries(baseline[surface])) {
      const old = (oldBaseline[surface] || {})[state];
      if (!old) continue;
      if (range.min < old.min) {
        drops.push(surface + "/" + state + ": " + old.min + " -> " + range.min);
      }
    }
  }
  if (drops.length && !process.argv.includes("--allow-baseline-drop")) {
    console.error("refusing to lower meta.baseline (" + drops.length + " state(s)):");
    for (const d of drops) console.error("  " + d);
    console.error("Pass --allow-baseline-drop to accept the drop.");
    process.exit(1);
  }
  if (drops.length) {
    console.log("accepted baseline drop (--allow-baseline-drop):");
    for (const d of drops) console.log("  " + d);
  }

  fs.writeFileSync(OUT, JSON.stringify(doc, null, 1) + "\n");
  console.log("wrote " + path.relative(process.cwd(), OUT) + ": " +
    rows.length + " rows, " + Object.keys(baseline).length + " surfaces");
  const byKind = {};
  for (const r of rows) byKind[r.kind] = (byKind[r.kind] || 0) + 1;
  console.log("kinds: " + JSON.stringify(byKind));
  const withExpect = rows.filter((r) => r.expect).length;
  const withNoop = rows.filter((r) => r.noop).length;
  console.log("rows with a declared expect: " + withExpect +
    ", with a documented noop: " + withNoop);
}

build();
