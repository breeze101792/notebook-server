/* viewer.js -- render Markdown client-side with marked.js + highlight.js.
 * Owns a per-file content/edit cache; the active file is driven by NB.tabs.
 * Also owns the edit/view toggle and the search "jump to match" helper.
 *
 * NOTE: notebooks are the user's own files in data/, so we render them
 * un-sanitized. If untrusted content is ever introduced, add DOMPurify
 * (vendored) and sanitize before setting innerHTML.
 */
(function () {
  "use strict";
  window.NB = window.NB || {};

  // #viewer is the non-scrolling shell; #viewer-scroll is the only scroll
  // container; #viewer-content is the page that holds the rendered markdown
  // (and, in "scroll" mode, the wallpaper). Scroll state and scroll
  // listeners target viewerScrollEl; render and query operations target
  // viewerContentEl; visibility toggles target viewerEl (the shell) so the
  // whole pane disappears at once.
  const viewerEl        = document.getElementById("viewer");
  const viewerScrollEl  = document.getElementById("viewer-scroll");
  const viewerContentEl = document.getElementById("viewer-content");
  const welcomeEl       = document.getElementById("welcome");
  // #cm-host is the CodeMirror 6 mount point. We no longer talk
  // to a <textarea> directly; cm-bridge.js owns the view and
  // exposes a small API at NB.cmEditor.
  const cmHostEl  = document.getElementById("cm-host");
  const editSplit = document.getElementById("edit-split");
  const topbar     = document.getElementById("topbar");
  const editBtn    = document.getElementById("edit-toggle");
  const previewBtn = document.getElementById("preview-btn");
  const saveBtn    = document.getElementById("save-btn");
  const closeEditBtn = document.getElementById("close-edit-btn");

  // Edit-mode ids owned by this module (edit-modes.md §1). A source cache
  // entry's `editMode` holds one of the two source ids or null; hybrid mode
  // is tracked by hybrid.js's active flag.
  const EDIT_MODE_HYBRID = "hybrid";
  const EDIT_MODE_SOURCE_VIM = "source-vim";
  const EDIT_MODE_SOURCE_PLAIN = "source-plain";
  const EDIT_MODES = [EDIT_MODE_HYBRID, EDIT_MODE_SOURCE_VIM, EDIT_MODE_SOURCE_PLAIN];
  const DEFAULT_MODE_NAMES = {
    [EDIT_MODE_HYBRID]: "WYSIWYG edit mode",
    [EDIT_MODE_SOURCE_VIM]: "Edit Markdown source (Vim)",
    [EDIT_MODE_SOURCE_PLAIN]: "Edit Markdown source (plain)",
  };
  const DEFAULT_MODE_TITLES = {
    [EDIT_MODE_HYBRID]: "WYSIWYG edit mode (Ctrl/Cmd+E)",
    [EDIT_MODE_SOURCE_VIM]: "Edit Markdown source (Vim) (Ctrl/Cmd+Shift+E)",
    [EDIT_MODE_SOURCE_PLAIN]: "Edit Markdown source (plain)",
  };
  const DEFAULT_MODE_ACTIONS = {
    [EDIT_MODE_HYBRID]: "toggleHybrid",
    [EDIT_MODE_SOURCE_VIM]: "toggleEdit",
    [EDIT_MODE_SOURCE_PLAIN]: "toggleSourcePlain",
  };
  const EXIT_EDIT_LABEL = "Exit edit mode";
  // The transient jump highlight on a rendered todo row (§4.2 / §6): 1600 ms.
  const TODO_FLASH_CLASS = "nb-todo-flash";
  const TODO_FLASH_MS = 1600;

  // path -> { content, editMode, savedContent }
  const cache = new Map();
  // path -> in-flight prefetch, so a boot prefetch and the restore's
  // activate() make one request between them (boot-pipeline.md §5).
  const prefetching = new Map();
  // Paths whose only warm copy came from prefetch(): a lock drops them, since
  // no tab owns them.
  const prefetchedOnly = new Set();
  let active = null;   // path currently displayed
  // Guards viewer.activate against overlapping async activations: each
  // call increments the token; a call whose fetch resolves after a NEWER
  // activate() started is stale and must not touch the display.
  let activateToken = 0;
  let showPreview = true;  // preview pane visible in edit mode
  let liveTimer = null;    // debounce timer for live preview
  // The row currently painted with the todo jump highlight, and its timer.
  let todoFlashEl = null;
  let todoFlashTimer = null;
  // The source editor's explicit save while its POST is in flight. The
  // Close button awaits it before deciding whether the buffer is dirty:
  // savedContent is only updated when the write resolves, so without this
  // a Save-then-Close sequence prompted to discard the bytes the user had
  // just saved and reverted the buffer under the write.
  let pendingSave = null;
  // Auto-exit edit mode: the idle timer and the input events that reset it.
  // The timer only runs while the open note is clean (see editingClean), so
  // unsaved bytes never leave edit mode on a timer. Config lives in app.js
  // (Settings -> General).
  const IDLE_EXIT_ACTIVITY_EVENTS = [
    "keydown", "mousedown", "pointerdown", "mousemove",
    "wheel", "touchstart", "touchmove", "scroll",
  ];
  // Only used when cfg provides no delay; app.js owns the real default.
  const IDLE_EXIT_DELAY_FALLBACK_MIN = 5;
  let idleExitTimer = null;

  function cur() { return active ? cache.get(active) : null; }

  const draftBar = document.getElementById("draft-bar");
  const draftMsg = document.getElementById("draft-bar-msg");
  const draftRecoverBtn = document.getElementById("draft-recover");
  const draftDiscardBtn = document.getElementById("draft-discard");
  let draftPath = null;

  function hideDraftBar() {
    draftPath = null;
    if (draftBar) draftBar.hidden = true;
  }

  /* Show the bar only for a preview of a file that has a stashed buffer.
   * Editing or hybrid mode already shows the live content, so the bar has
   * nothing to recover there. */
  function updateDraftBar() {
    if (!draftBar) return;
    const t = cur();
    const hybridOn = !!(NB.hybrid && NB.hybrid.isActive && NB.hybrid.isActive());
    const show = !!(t && t.draft && active && !t.editMode && !hybridOn);
    if (!show) { hideDraftBar(); return; }
    draftPath = active;
    const name = active.split("/").pop();
    draftMsg.textContent = 'Unsaved changes in "' + name + '" from before the switch.';
    draftBar.hidden = false;
  }

  /* Put the stashed buffer back. Source mode loads the saved document
   * first and then applies the draft as one CodeMirror transaction, so
   * Ctrl+Z returns to the saved bytes. Hybrid mode enters on the saved
   * content and swaps in the draft, which is recorded in the hybrid
   * history for the same undo. */
  function isValidEditMode(mode) {
    return EDIT_MODES.indexOf(mode) >= 0;
  }

  function isSourceMode(mode) {
    return mode === EDIT_MODE_SOURCE_VIM || mode === EDIT_MODE_SOURCE_PLAIN;
  }

  function normalizeDraftMode(mode) {
    if (mode === EDIT_MODE_HYBRID) return EDIT_MODE_HYBRID;
    if (mode === EDIT_MODE_SOURCE_VIM) return EDIT_MODE_SOURCE_VIM;
    if (mode === EDIT_MODE_SOURCE_PLAIN || mode === "source") {
      return EDIT_MODE_SOURCE_PLAIN;
    }
    return EDIT_MODE_SOURCE_PLAIN;
  }

  /* The active tab is owned by tabs.js; fall back to the viewer's path only
   * when tabs.js is absent (a partial harness). */
  function activeTabPath() {
    if (NB.tabs && NB.tabs.getActive) return NB.tabs.getActive();
    return active;
  }

  // True while a special tab (§graph/§search) owns the editor surface.
  // showSpecial() sets it; showViewer()/showEditor()/showWelcome() clear it.
  // A stale viewer.active note behind a special view must not take the
  // same-note activate early return or let a hybrid exit unhide the reader.
  let specialActive = false;

  function canWriteActive() {
    return !!(NB.auth && NB.auth.canWrite && NB.auth.canWrite());
  }

  function clearVimLayers() {
    if (NB.cmEditor && NB.cmEditor.setVimMode) NB.cmEditor.setVimMode(false);
    if (NB.vimnav && NB.vimnav.setEnabled) NB.vimnav.setEnabled(false);
    if (NB.editbar && NB.editbar.refresh) NB.editbar.refresh();
  }

  function setVimLayersForMode(mode) {
    const vim = mode === EDIT_MODE_SOURCE_VIM;
    if (NB.cmEditor && NB.cmEditor.setVimMode) NB.cmEditor.setVimMode(vim);
    if (NB.vimnav && NB.vimnav.setEnabled) NB.vimnav.setEnabled(vim);
    if (NB.editbar && NB.editbar.refresh) NB.editbar.refresh();
  }

  function clearSourceMode() {
    const t = cur();
    if (t && t.editMode) t.editMode = null;
    clearVimLayers();
  }

  function currentEditMode() {
    const path = activeTabPath();
    if (!path || isSpecialPath(path)) return null;
    if (NB.hybrid && typeof NB.hybrid.isActive === "function" &&
        NB.hybrid.isActive()) {
      return EDIT_MODE_HYBRID;
    }
    const t = cache.get(path);
    if (!t || !t.editMode) return null;
    return isSourceMode(t.editMode) ? t.editMode : null;
  }

  /* Put the stashed buffer back. A mode argument (not an event) chooses the
   * requested mode; otherwise the draft's stored mode is used. The draft is
   * removed only after the surface accepts it; any failure restores it. */
  async function recoverDraft(modeArg) {
    const t = cur();
    if (!t || !t.draft) { hideDraftBar(); return false; }
    const requested = isValidEditMode(modeArg) ? modeArg : null;
    const d = t.draft;
    const mode = requested || normalizeDraftMode(d.mode);
    t.content = t.savedContent;
    t.editMode = null;
    delete t.draft;
    hideDraftBar();
    let entered = false;
    try {
      if (mode === EDIT_MODE_HYBRID) {
        render();
        entered = await viewer.enterEditMode(EDIT_MODE_HYBRID);
        if (!entered) { t.draft = d; t.content = t.savedContent; updateDraftBar(); return false; }
        if (NB.hybrid && NB.hybrid.recoverDraft) {
          await Promise.resolve(NB.hybrid.recoverDraft(d.content));
        }
        refreshTopbar();
        return true;
      }
      entered = await viewer.enterEditMode(mode);
      if (!entered) { t.draft = d; t.content = t.savedContent; updateDraftBar(); return false; }
      t.content = d.content;
      NB.cmEditor.setValue(d.content, { userEvent: "recover.draft" });
      NB.evt.emit("viewer:dirty-changed", { path: active, dirty: true });
      refreshTopbar();
      return true;
    } catch (e) {
      t.draft = d;
      t.content = t.savedContent;
      updateDraftBar();
      if (entered) {
        if (mode === EDIT_MODE_HYBRID && NB.hybrid && NB.hybrid.exit) {
          void NB.hybrid.exit(false);
        } else {
          viewer.forceCloseEdit();
        }
      }
      if (NB.app && NB.app.notify) NB.app.notify("Recover failed: " + e.message);
      return false;
    }
  }

  function discardDraft() {
    const t = cur();
    if (!t || !t.draft) { hideDraftBar(); return; }
    delete t.draft;
    hideDraftBar();
    t.content = t.savedContent;
    t.editMode = null;
    render();
    NB.evt.emit("viewer:dirty-changed", { path: active, dirty: false });
  }

  /* --- slug + dedup for heading ids ----------------------------------- */
  /* A heading id must be unique in the DOCUMENT, not just within the note:
   * the app shell styles its own elements by id (#app, #viewer, #topbar,
   * ...), so a note heading "## App" slugging to "app" would inherit the
   * shell's #app flex/height rules and render as a huge empty box below
   * the text. reserveIds() collects every id outside the rendered root;
   * slugify() skips those and keeps the un-deduped base slug on the
   * element (data-nb-slug) so links to "#app" still resolve. */
  let seenIds = {};
  let reservedIds = new Set();
  const RAW_ID_ATTR = "data-nb-id";
  const SLUG_ATTR = "data-nb-slug";
  const HEADING_TAG_RE = /^H[1-6]$/;
  // Authored ids (for restoring them on save) and nodes this module has
  // already renamed (so a note-authored data-nb-id cannot opt out).
  let authoredIds = new WeakMap();
  let renamedRawIds = new WeakSet();
  let processedIds = new WeakSet();
  let assignedHeadings = new WeakSet();

  function baseSlug(text) {
    return String(text)
      .replace(/<[^>]+>/g, "")      // strip any inline html
      .replace(/[^\w\s-]/g, "")      // drop punctuation
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "-") || "heading";
  }

  function dedupeSlug(base) {
    let id = base, n = 2;
    while (seenIds[id] || reservedIds.has(id)) { id = base + "-" + (n++); }
    seenIds[id] = true;
    return id;
  }

  function slugify(text) {
    return dedupeSlug(baseSlug(text));
  }

  /* Start a fresh render: reset the per-render dedup set and re-reserve
   * every id the shell owns (everything outside `root`). `reserveShell`
   * is false for a standalone export document, which has no app shell. */
  function resetHeadingIds(root, reserveShell) {
    seenIds = {};
    reservedIds = new Set();
    if (reserveShell === false) return;
    document.querySelectorAll("[id]").forEach((el) => {
      if (root && root.contains(el)) return;
      reservedIds.add(el.id);
    });
  }

  /* The rendered plugin containers and error boxes, from the registry:
   * renderer-owned subtrees whose ids and markers must never be touched
   * by the note's id passes. */
  function pluginOutputSelector() {
    if (!NB.blocks || !NB.blocks.all || !NB.blocks.selectorFor) return "";
    const parts = [];
    for (const d of NB.blocks.all()) {
      const sel = NB.blocks.selectorFor(d);
      if (sel) parts.push(sel);
    }
    return parts.join(",");
  }

  function insidePluginOutput(el, selector) {
    return !!(selector && el && el.closest && el.closest(selector));
  }

  function scopedElements(root, selector, pluginSel) {
    if (!root || !root.querySelectorAll) return [];
    const out = [];
    root.querySelectorAll(selector).forEach((el) => {
      if (insidePluginOutput(el, pluginSel)) return;
      out.push(el);
    });
    return out;
  }

  /* Rename raw ids that collide with the shell or an earlier note element,
   * keeping the authored value on data-nb-id. Re-running is a no-op. With
   * `opts.skipPlugins`, renderer-owned subtrees are left untouched (the
   * reassign pass after a layout reorder). */
  function dedupeRawIds(root, opts) {
    if (!root) return;
    const skipPlugins = !!(opts && opts.skipPlugins);
    const pluginSel = skipPlugins ? pluginOutputSelector() : "";
    const scoped = (selector) => skipPlugins
      ? scopedElements(root, selector, pluginSel)
      : Array.from(root.querySelectorAll(selector));
    // Only this module's markers count: a note may author data-nb-id, and
    // honouring it would let the note opt out of the rename.
    scoped("[" + RAW_ID_ATTR + "]").forEach((el) => {
      if (!renamedRawIds.has(el) && !assignedHeadings.has(el)) {
        el.removeAttribute(RAW_ID_ATTR);
      }
    });
    scoped("[id]").forEach((el) => {
      const id = el.id;
      if (!id) return;
      if (processedIds.has(el) || assignedHeadings.has(el)) return;
      processedIds.add(el);
      authoredIds.set(el, id);
      if (seenIds[id] || reservedIds.has(id)) {
        el.setAttribute(RAW_ID_ATTR, id);
        el.id = dedupeSlug(id);
        renamedRawIds.add(el);
      } else {
        seenIds[id] = true;
      }
    });
  }

  /* Recompute raw-id dedupe and heading ids in the current document order
   * after top-level nodes were moved (layout editor Apply). Authored ids
   * are preserved on data-nb-id, the base slug on data-nb-slug, and the
   * per-render tracking collections are replaced so the passes run fresh.
   * Renderer-owned plugin subtrees are skipped; shell ids are reserved
   * from outside `root` except the open settings overlays. */
  function reassignHeadingIds(root) {
    if (!root) return;
    const pluginSel = pluginOutputSelector();
    const scoped = (selector) => scopedElements(root, selector, pluginSel);

    // 1. Snapshot authored ids before clearing the viewer's markers.
    const snapshot = new Map();
    scoped("*").forEach((el) => {
      if (el.hasAttribute(RAW_ID_ATTR)) {
        snapshot.set(el, el.getAttribute(RAW_ID_ATTR));
      } else if (el.hasAttribute("id") && el.id !== "") {
        const minted = HEADING_TAG_RE.test(el.tagName) &&
          el.hasAttribute(SLUG_ATTR);
        if (!minted) snapshot.set(el, el.id);
      }
    });
    scoped("*").forEach((el) => {
      const authored = snapshot.get(el);
      if (authored !== undefined) {
        el.id = authored;
        el.removeAttribute(RAW_ID_ATTR);
      }
      if (HEADING_TAG_RE.test(el.tagName)) {
        el.removeAttribute(SLUG_ATTR);
        if (authored === undefined) el.removeAttribute("id");
      }
    });

    // 2. Reset per-render tracking and reserve shell ids outside `root`,
    // excluding any open settings overlay's own ids.
    seenIds = {};
    reservedIds = new Set();
    document.querySelectorAll("[id]").forEach((el) => {
      if (root.contains(el)) return;
      reservedIds.add(el.id);
    });
    authoredIds = new WeakMap();
    renamedRawIds = new WeakSet();
    processedIds = new WeakSet();
    assignedHeadings = new WeakSet();

    // 3. Same two passes as a fresh render, in document order.
    dedupeRawIds(root, { skipPlugins: true });
    scoped("h1,h2,h3,h4,h5,h6").forEach((h) => {
      assignHeadingId(h);
    });
  }

  /* Assign a heading its id plus, unless `withSlug` is false, the base
   * slug anchor resolution uses. An authored id is preserved on
   * data-nb-id so serialization can restore it. */
  function assignHeadingId(h, withSlug) {
    if (assignedHeadings.has(h)) return h.id;
    const base = baseSlug(h.textContent);
    const authored = authoredIds.get(h);
    if (authored !== undefined) h.setAttribute(RAW_ID_ATTR, authored);
    h.id = dedupeSlug(base);
    assignedHeadings.add(h);
    if (withSlug !== false) h.dataset.nbSlug = base;
  }

  /* Resolve a slug to a rendered heading or a renamed raw element.
   * Scoped to the viewer so a shell element that owns the same id (e.g.
   * the #app root) can never be the target. Matches the deduped id
   * first, then the base slug so a link written as "#app" still reaches
   * a heading rendered as "app-2", then the authored id kept on
   * data-nb-id for a renamed raw element. */
  function headingForSlug(slug) {
    // Document order decides, so the first element an anchor names wins.
    for (const el of viewerContentEl.querySelectorAll("[id]")) {
      if (el.id === slug) return el;
    }
    for (const h of viewerContentEl.querySelectorAll("h1,h2,h3,h4,h5,h6")) {
      if (h.dataset.nbSlug === slug) return h;
    }
    for (const el of viewerContentEl.querySelectorAll("[" + RAW_ID_ATTR + "]")) {
      if (el.getAttribute(RAW_ID_ATTR) === slug) return el;
    }
    return null;
  }

  /* --- wikilinks: [[Target]] internal note links --------------------- */
  /* Obsidian-style internal links. A `[[Target]]` (or `[[Target|label]]`)
   * in a note renders as an in-app link to another note. The target is
   * resolved the same way the backend's graph view does (see
   * _normalise_link in app.py):
   *   - the target is a path to a note: a leading "/" means the notebook
   *     root, anything else is relative to the current note's folder, so
   *     `[[./b]]` and `[[/notes/b]]` both name a note;
   *   - the .md extension is optional in every form;
   *   - a trailing #anchor is kept as a heading deep-link.
   * Unresolvable targets render as plain text (no dead link), matching
   * the graph view's "no ghost nodes" rule.
   *
   * We register a marked inline extension so `[[...]]` is tokenised
   * before marked's default link handling. The extension emits an <a>
   * with a data-wikilink attribute; the click handler below routes it
   * through the same in-app navigation as a normal cross-note link. */
  function registerWikilinkExtension() {
    if (!window.marked || window.marked.__nbWikilink) return;
    window.marked.__nbWikilink = true;
    window.marked.use({
      extensions: [{
        name: "wikilink",
        level: "inline",
        start(src) { return src.indexOf("[["); },
        tokenizer(src) {
          const m = /^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/.exec(src);
          if (!m) return undefined;
          return {
            type: "wikilink",
            raw: m[0],
            target: m[1].trim(),
            text: (m[2] || "").trim() || m[1].trim(),
          };
        },
        renderer(token) {
          // Only emit a link when the target resolves to a known note
          // (matching the graph view's "no ghost nodes" rule); otherwise
          // render the raw [[...]] as plain text so there's no dead
          // link. resolveWikilink reads the current note + tree.
          const resolved = resolveWikilink(token.target);
          if (!resolved) {
            // Mark the literal so the hybrid serializer emits it verbatim:
            // turndown's text escaper would otherwise turn it into
            // "\[\[...\]\]" and change the note's bytes. The span carries
            // no styling; it exists only for the round-trip.
            return '<span data-wikilink-raw="1">' + token.raw + "</span>";
          }
          // Escape the href so a target with quotes/spaces can't break
          // out of the attribute. The text is the note's own content
          // (rendered unsanitised anyway), so we pass it through.
          const href = String(token.target).replace(/"/g, "&quot;");
          return '<a href="' + href + '" data-wikilink="1">' + token.text + "</a>";
        },
      }],
      renderer: {
        // A GFM table cell is a single line. Do not interpret a <br>
        // inside one as HTML: show the tag as literal text, so the row
        // stays valid and nothing the source contains is silently
        // turned into a line break the table cannot represent.
        tablecell(content, flags) {
          const escaped = content.replace(/<br(?:\s[^>]*)?\/?>/gi, (tag) =>
            tag.replace(/</g, "&lt;").replace(/>/g, "&gt;"));
          const name = flags.header ? "th" : "td";
          const open = flags.align
            ? "<" + name + ' align="' + flags.align + '">'
            : "<" + name + ">";
          return open + escaped + "</" + name + ">\n";
        },
      },
    });
  }

  /* Escape the marker's displayed text for the rendered span (the same
   * characters the source preprocessor used to escape). */
  function escapeTodoHtml(text) {
    return String(text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  /* Register the inline todo marker extension once at load, next to the
   * wikilink extension. It lives on the shared global marked, so preview,
   * hybrid, export and AI replies all render the span. */
  function registerTodoExtension() {
    if (!window.marked || window.marked.__nbTodoInline) return;
    window.marked.__nbTodoInline = true;
    window.marked.use({
      extensions: [{
        name: "todo-inline",
        level: "inline",
        start(src) { return src.indexOf("{{"); },
        tokenizer(src) {
          if (!NB.todoMarkers || !NB.todoMarkers.matchAt) return undefined;
          const m = NB.todoMarkers.matchAt(src, 0);
          if (!m) return undefined;
          return {
            type: "todo-inline",
            raw: m.raw,
            state: m.state,
            text: m.text,
          };
        },
        renderer(token) {
          const state = token.state === "done" ? "done" : "todo";
          return '<span class="nb-todo" data-nb-todo-state="' + state +
            '"><span class="nb-todo-box" contenteditable="false" ' +
            'aria-hidden="true"></span>' +
            escapeTodoHtml(token.text) + "</span>";
        },
      }],
    });
  }

  /* normaliseRelPath(baseDir, target) -> string | null. Join a link
   * target onto a folder and resolve "." / ".." segments. Returns null
   * when the path leaves the notebook (a leading ".."). */
  function normaliseRelPath(baseDir, target) {
    const parts = [];
    for (const seg of ((baseDir ? baseDir + "/" : "") + target).split("/")) {
      if (seg === "" || seg === ".") continue;
      if (seg === "..") {
        if (!parts.length) return null;
        parts.pop();
        continue;
      }
      parts.push(seg);
    }
    return parts.length ? parts.join("/") : null;
  }

  /* notePathFor(baseDir, target) -> string | null. A link target turned
   * into a note path; the .md extension is optional, so `b`, `./b`,
   * `b.md` and `../sub/b.md` all name a note. */
  function notePathFor(baseDir, target) {
    const path = normaliseRelPath(baseDir, target);
    if (!path) return null;
    return path.toLowerCase().endsWith(".md") ? path : path + ".md";
  }

  function currentDirOf(path) {
    const p = (path || "").replace(/^\/+/, "");
    return p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
  }

  /* treeHasFile(tree, path) -> true when `path` is a file node. A link
   * target is always a note: a folder node carries a `path` too, and
   * would otherwise match (e.g. "./#anchor" resolving to the note's own
   * folder). */
  function treeHasFile(tree, path) {
    for (const n of tree) {
      if (n.type === "file" && n.path === path) return true;
      if (n.children && treeHasFile(n.children, path)) return true;
    }
    return false;
  }

  /* resolveNoteTarget(target, currentPath) -> path | null. The path rule
   * shared by [[wikilinks]] and relative Markdown links, mirroring the
   * backend's _normalise_link. The target is a path to a note: a leading
   * "/" means the notebook root ("/notes/b"), anything else is relative
   * to the current note's folder ("b", "./b", "../sub/b"). The .md
   * extension is optional. A target that climbs above the root never
   * resolves, and so does one that names no note. */
  function resolveNoteTarget(target, currentPath) {
    if (!target) return null;
    const tree = (NB.sidebar && NB.sidebar.getTree) ? NB.sidebar.getTree() : [];
    const path = target.startsWith("/")
      ? notePathFor("", target.replace(/^\/+/, ""))
      : notePathFor(currentDirOf(currentPath), target);
    if (path && treeHasFile(tree, path)) return path;
    return null;
  }

  /* resolveWikilink(target) -> { path, heading } | null. Resolves a
   * [[target]] against the current note + the file tree. See
   * resolveNoteTarget for the path rule; the .md extension is optional.
   * Returns null when the target can't be resolved to a known note. */
  function resolveWikilink(target) {
    // Split off a #heading anchor.
    let heading = null;
    let t = target;
    if (t.includes("#")) {
      const i = t.indexOf("#");
      heading = t.slice(i + 1);
      t = t.slice(0, i);
    }
    const path = resolveNoteTarget(t.trim(), active);
    if (!path) return null;
    return { path, heading };
  }

  /* --- copy button on code blocks ----------------------------------- */
  /* attachCopyButton(pre) delegates to NB.copyButton.attachBlockActions, the
   * single owner of the copy-action pair (copy-image.js): the text "Copy"
   * (raw source: textContent, not the highlighted innerHTML, flipping to
   * "Copied!" briefly with a toast) and the PNG "Copy code as image" next to
   * it. Synchronous, so the buttons exist the moment a render completes;
   * guarded so a missing copy-image.js degrades to no button. */
  function attachCopyButton(pre) {
    if (NB.copyButton && NB.copyButton.attachBlockActions) {
      NB.copyButton.attachBlockActions(pre);
    }
  }
  NB.slugify = slugify; // exposed for potential reuse
  NB.resetHeadingIds = resetHeadingIds;
  NB.dedupeRawIds = dedupeRawIds;
  NB.assignHeadingId = assignHeadingId;
  NB.reassignHeadingIds = reassignHeadingIds;
  NB.rawIdAttr = RAW_ID_ATTR;
  NB.slugAttr = SLUG_ATTR;

  /* --- render --------------------------------------------------------- */
  /* marked keeps the GFM task marker's separator space in the item text:
   * "- [ ] first" renders as "<input> first", with a leading space before
   * the text. That space pushes the task text one space right of a plain
   * item's text, and when the caret sits at the item's start the space
   * ends up inside the text after typing ("X first" instead of "Xfirst").
   * Drop exactly that one leading space; turndown's gfm taskListItems rule
   * puts the separator back on save ("- [ ] first"), so the round-trip is
   * unchanged. A tight item holds the checkbox as a direct <li> child, a
   * loose one inside its <p>; both are covered. Shared with the hybrid
   * editor and the exporter through NB.viewer. */
  function stripTaskItemSpaces(root) {
    root.querySelectorAll('li > input[type="checkbox"], li > p > input[type="checkbox"]')
      .forEach((cb) => {
        const next = cb.nextSibling;
        if (next && next.nodeType === 3 && next.nodeValue.charAt(0) === " ") {
          next.nodeValue = next.nodeValue.slice(1);
        }
      });
  }

  /* We let marked render with its defaults, then post-process the DOM:
   *   - assign ids to headings (for the outline + click-to-scroll)
   *   - run highlight.js on code blocks
   * This avoids marked's custom-renderer `this.parser` binding, which is
   * unreliable across marked versions.
   *
   * When `content` is passed (live preview), use it directly instead of
   * reading from the cache. The outline is NOT rebuilt during live preview
   * (it would flicker on every keystroke). */
  function render(content) {
    const src = content !== undefined ? content : (cur() ? cur().content : null);
    if (src == null) {
      viewerContentEl.innerHTML = "";
      NB.evt.emit("viewer:rendered", { path: active, live: false });
      return;
    }
    resetHeadingIds(viewerContentEl);
    if (window.marked) {
      // Todo markers render through the shared marked inline extension.
      viewerContentEl.innerHTML = marked.parse(src, { gfm: true, breaks: false });
      // Mark authored raw blocks before the category pass so a raw-HTML
      // list stays frozen; the category pass skips the marker, then the
      // marker is stripped so the reader DOM carries no hybrid bookkeeping.
      if (NB.hybrid && NB.hybrid.markRawBlockProvenance) {
        NB.hybrid.markRawBlockProvenance(viewerContentEl);
      }
      stripTaskItemSpaces(viewerContentEl);
      if (NB.listCategories) NB.listCategories.apply(viewerContentEl);
      viewerContentEl.querySelectorAll("[data-hybrid-raw-html]")
        .forEach((el) => el.removeAttribute("data-hybrid-raw-html"));
    } else {
      viewerContentEl.innerHTML = "<p>marked.js failed to load.</p>";
      NB.evt.emit("viewer:rendered", { path: active, live: false });
      return;
    }

    // Heading ids (deduped against the shell's ids). Raw ids are handled
    // first so a note <div id="app"> cannot inherit the shell's #app box.
    dedupeRawIds(viewerContentEl);
    viewerContentEl.querySelectorAll("h1,h2,h3,h4,h5,h6").forEach(h => {
      assignHeadingId(h);
    });

    // Record the AUTHORED fence language before highlight.js runs. On a
    // bare fence hljs appends the language it guessed, and the fence's
    // header band would then show a language the note never had. marked's
    // class is the first token; a leading `hljs` means "bare". Mirrors
    // hybrid's captureFenceLanguages. Runs in view mode and in the split
    // preview alike: the band is drawn from the shared stylesheet in both.
    viewerContentEl.querySelectorAll("pre > code").forEach((code) => {
      const first = (code.className || "").trim().split(/\s+/)[0] || "";
      const m = first.match(/^language-([\w+-]+)$/);
      if (m) code.parentElement.setAttribute("data-fence-lang", m[1]);
    });

    // Syntax highlighting via highlight.js (vendored). Highlight
    // FIRST so the <code> elements get their hljs classes; the
    // mermaid pass below looks for `code.language-mermaid` and
    // skips non-mermaid blocks (so the order is fine -- hljs
    // doesn't touch language-mermaid blocks meaningfully, they
    // are still rendered as code).
    if (window.hljs) {
      viewerContentEl.querySelectorAll("pre code").forEach(el => {
        try { hljs.highlightElement(el); }
        catch (e) { /* fall back to plain text already in place */ }
      });
    }

    // Render every registered plugin block (mermaid / wavedrom / katex /
    // graphviz / html-live) through the shared blocks registry. Each
    // renderer owns its own lazy-load gate (a diagram-free note never
    // fetches the heavy bundles) and renders its blocks sequentially;
    // the driver runs the modules concurrently, matching the previous
    // fire-and-forget calls. Runs in BOTH view mode and live preview.
    if (NB.blocks && NB.blocks.renderAll) {
      NB.blocks.renderAll(viewerContentEl);
    }

    // Copy buttons on code blocks. Only in view mode (content is
    // undefined); the live preview during editing gets the same
    // highlight but no button so the right pane stays focused on
    // the text. The button is positioned absolutely in the top-right
    // of the <pre> wrapper and is shown on hover (CSS). It copies
    // the RAW source text (pre-hljs), not the post-highlight HTML,
    // so the user pastes real code, not markup.
    if (content === undefined) {
      viewerContentEl.querySelectorAll("pre").forEach(attachCopyButton);
    }

    // Only rebuild the outline for the "real" render (not live preview).
    if (content === undefined && NB.outline) {
      NB.outline.build(viewerContentEl);
      NB.outline.startWatching(viewerScrollEl);
    }

    // Render-complete signal. `live` is true for the editing live
    // preview (content was passed in), which must show the original
    // table: listeners drop any view state and never rebuild, because
    // the textarea -- not the DOM -- is the source of truth there.
    NB.evt.emit("viewer:rendered", { path: active, live: content !== undefined });
    updateDraftBar();
  }

  /* Debounced live preview: re-render the viewer from the textarea content.
   * Called on every keystroke; the actual render fires ~150ms after the
   * user stops typing. */
  function scheduleLivePreview() {
    clearTimeout(liveTimer);
    liveTimer = setTimeout(() => {
      if (!active || !showPreview) return;
      render(NB.cmEditor.getValue());
    }, 150);
  }

  /* --- top-bar / edit-bar mode ------------------------------------ */
  /* Preview mode: the top bar shows [Edit] in the default color.
   * Edit mode: the Edit button stays visible but gets an accent color
   * to indicate we're editing; the top bar also gets a tint. The edit
   * bar appears under the tabs, and the main area splits into editor
   * (left) + live preview (right). */
  function defaultEditMode() {
    const mode = (NB.app && NB.app.getDefaultEditMode)
      ? NB.app.getDefaultEditMode() : EDIT_MODE_HYBRID;
    return isValidEditMode(mode) ? mode : EDIT_MODE_HYBRID;
  }

  /* WAI aria-keyshortcuts notation for a stored chord: "Mod" expands to both
   * the Control and Meta alternatives ("Control+E Meta+E"). */
  function ariaKeyShortcut(chord) {
    if (!chord) return "";
    const tokens = String(chord).split("+");
    const key = tokens[tokens.length - 1];
    const mods = tokens.slice(0, -1);
    const keyName = key.length === 1
      ? key.toUpperCase()
      : key.charAt(0).toUpperCase() + key.slice(1);
    const expand = (primary) => {
      const out = [];
      for (const m of mods) {
        const low = m.toLowerCase();
        if (low === "mod") out.push(primary);
        else if (low === "ctrl") out.push("Control");
        else if (low === "alt") out.push("Alt");
        else if (low === "shift") out.push("Shift");
      }
      const unique = out.filter((v, i) => out.indexOf(v) === i);
      unique.push(keyName);
      return unique.join("+");
    };
    const hasMod = mods.some((m) => m.toLowerCase() === "mod");
    return hasMod ? expand("Control") + " " + expand("Meta") : expand("Control");
  }

  function refreshTopbar() {
    const path = activeTabPath();
    const special = !!path && isSpecialPath(path);
    const hasNote = !!path && !special;
    const mode = currentEditMode();
    const inEdit = !!mode;
    const visible = hasNote && canWriteActive();
    if (editBtn) {
      editBtn.hidden = !visible;
      editBtn.classList.toggle("editing", inEdit);
      editBtn.setAttribute("aria-pressed", inEdit ? "true" : "false");
      const def = defaultEditMode();
      if (inEdit) {
        editBtn.title = EXIT_EDIT_LABEL;
        editBtn.setAttribute("aria-label", EXIT_EDIT_LABEL);
      } else {
        editBtn.title = DEFAULT_MODE_TITLES[def];
        editBtn.setAttribute("aria-label", DEFAULT_MODE_NAMES[def]);
      }
      const action = DEFAULT_MODE_ACTIONS[def];
      const chord = (NB.shortcuts && NB.shortcuts.getBinding)
        ? NB.shortcuts.getBinding(action) : "";
      const aria = ariaKeyShortcut(chord);
      if (aria) editBtn.setAttribute("aria-keyshortcuts", aria);
      else editBtn.removeAttribute("aria-keyshortcuts");
    }
    if (topbar) topbar.classList.toggle("editing", inEdit);
    if (inEdit && isSourceMode(mode)) {
      if (saveBtn) saveBtn.hidden = !viewer.isDirty(active);
      if (NB.editbar && NB.editbar.reflow) NB.editbar.reflow();
      if (closeEditBtn) closeEditBtn.classList.toggle("unsaved", viewer.isDirty(active));
    }
  }

  /* --- scroll sync -------------------------------------------------- */
  /* While the split pane is visible, scrolling one side proportionally
   * scrolls the other so the user can see the same spot in both. A guard
   * flag prevents the scroll event we fire from re-triggering the sync. */
  let syncing = false;

  function syncScroll(source, target) {
    if (syncing) return;
    const srcMax = source.scrollHeight - source.clientHeight;
    const tgtMax = target.scrollHeight - target.clientHeight;
    if (srcMax <= 0 || tgtMax <= 0) return;
    const pct = source.scrollTop / srcMax;
    syncing = true;
    if (target === viewerScrollEl) cancelReadPosRestore();
    target.scrollTop = pct * tgtMax;
    requestAnimationFrame(() => { syncing = false; });
  }

  function onEditorScroll() {
    const scroller = NB.cmEditor.scrollDOM();
    if (scroller) syncScroll(scroller, viewerScrollEl);
  }
  function onViewerScroll() {
    const scroller = NB.cmEditor.scrollDOM();
    if (scroller) syncScroll(viewerScrollEl, scroller);
  }

  /* --- reading position --------------------------------------------- */
  /* One stored vertical offset per tab, device-local: `p:<path>` for a
   * pinned tab (one tab shared by every session) or
   * `s:<sessionId>:<path>` for an unpinned one. Blob:
   * {v:1, e:{"<scope>":{t,u}}}. Spec:
   * docs/architecture/read-position.md.
   *
   * The store is loaded on first use, never at module scope: viewer.js is
   * evaluated before app.js and tabs.js, so NB.deviceKey and NB.tabs do not
   * exist yet. */
  const READPOS_SCHEMA_VERSION = 1;
  const READPOS_MAX_ENTRIES = 120;
  const READPOS_MAX_BYTES = 32768;
  const READPOS_MAX_OFFSET = 1000000;  // px; a hand-edited blob can hold 1e300
  const READPOS_PIN_SCOPE = "p:";
  const READPOS_SESSION_SCOPE = "s:";
  const READPOS_SAVE_DELAY_MS = 250;
  const READPOS_SETTLE_FRAMES = 120;   // one re-apply per frame, then give up
  const READPOS_CANCEL_EVENTS = ["wheel", "pointerdown", "touchstart",
                                 "touchmove", "keydown"];

  let readPosStore = null;        // the blob, loaded lazily
  let readPosSaveTimer = null;    // debounce for the scroll listener
  let readPosRestoring = false;   // a settle loop owns the scroller
  let readPosTarget = 0;          // offset the loop is aiming at
  let readPosRestorePath = null;  // the path the loop is restoring
  let readPosFrames = 0;
  let readPosFrameId = 0;

  function readPosKey() {
    return (NB.deviceKey) ? NB.deviceKey("readpos") : "";
  }

  /* A special tab (id starts with §) never scrolls #viewer-scroll, so it
   * owns no entry. tabs.js is the owner of that rule; the local test keeps
   * this module working when tabs.js is absent. */
  function readPosSpecial(path) {
    if (NB.tabs && NB.tabs.isSpecial) return NB.tabs.isSpecial(path);
    return typeof path === "string" && path.startsWith("§");
  }

  /* True while #viewer-scroll is a surface the user is looking at: a file
   * tab is active and #viewer is shown. A special tab and a collapsed
   * preview both hide #viewer, where scrollTop always reads 0 -- writing
   * that 0 would wipe a good entry. */
  function readPosVisible() {
    return !!active && !viewerEl.hidden;
  }

  function clampReadPosOffset(value) {
    const t = Math.round(Number(value));
    if (!Number.isFinite(t)) return 0;
    return Math.min(Math.max(t, 0), READPOS_MAX_OFFSET);
  }

  /* The entry key for `path`, or "" for a path this store does not track. */
  function readPosScope(path) {
    if (typeof path !== "string" || !path || readPosSpecial(path)) return "";
    if (NB.tabs && NB.tabs.isPinned && NB.tabs.isPinned(path)) {
      return READPOS_PIN_SCOPE + path;
    }
    return READPOS_SESSION_SCOPE + readPosSessionId() + ":" + path;
  }

  function readPosSessionId() {
    return (NB.tabs && NB.tabs.getActiveSessionId && NB.tabs.getActiveSessionId()) || "";
  }

  /* The path a scope names, or null when the scope is malformed. The
   * session id is everything between the session prefix and the next
   * colon. */
  function readPosPathIn(scope) {
    if (scope.startsWith(READPOS_PIN_SCOPE)) {
      return scope.slice(READPOS_PIN_SCOPE.length);
    }
    if (!scope.startsWith(READPOS_SESSION_SCOPE)) return null;
    const i = scope.indexOf(":", READPOS_SESSION_SCOPE.length);
    return (i < 0) ? null : scope.slice(i + 1);
  }

  /* The blob's size in bytes, which is what the quota counts; a UTF-16
   * fallback keeps the cap working where Blob is unavailable. */
  function readPosByteLength(json) {
    try { return new Blob([json]).size; } catch (_) { return json.length; }
  }

  /* Evict the least recently written entries until the blob holds at most
   * MAX_ENTRIES and MAX_BYTES, both at once: a path may be long, so the
   * entry count alone does not bound the size. A loaded offset is clamped
   * here, so a hand-edited blob cannot aim the settle loop off the page. */
  function pruneReadPos(store) {
    const entries = store.e;
    for (const scope of Object.keys(entries)) {
      const rec = entries[scope];
      if (!rec || typeof rec !== "object" ||
          !Number.isFinite(rec.t) || !Number.isFinite(rec.u)) {
        delete entries[scope];
        continue;
      }
      rec.t = clampReadPosOffset(rec.t);
    }
    for (;;) {
      const scopes = Object.keys(entries);
      if (!scopes.length) return;
      if (scopes.length <= READPOS_MAX_ENTRIES &&
          readPosByteLength(JSON.stringify(store)) <= READPOS_MAX_BYTES) return;
      scopes.sort((a, b) => entries[a].u - entries[b].u);
      delete entries[scopes[0]];
    }
  }

  /* Tolerant load: bad JSON, a wrong version or a non-object blob starts
   * empty. Never throws, so a corrupt blob cannot break an activation. */
  function loadReadPos() {
    if (readPosStore) return readPosStore;
    readPosStore = { v: READPOS_SCHEMA_VERSION, e: {} };
    const key = readPosKey();
    if (key) {
      try {
        const raw = localStorage.getItem(key);
        const blob = raw ? JSON.parse(raw) : null;
        if (blob && typeof blob === "object" && !Array.isArray(blob) &&
            blob.v === READPOS_SCHEMA_VERSION && blob.e &&
            typeof blob.e === "object" && !Array.isArray(blob.e)) {
          readPosStore = { v: READPOS_SCHEMA_VERSION, e: blob.e };
        }
      } catch (_) { /* unreadable or malformed: start empty */ }
    }
    pruneReadPos(readPosStore);
    return readPosStore;
  }

  function writeReadPos() {
    const key = readPosKey();
    if (!key) return;
    try {
      localStorage.setItem(key, JSON.stringify(readPosStore));
    } catch (_) { /* quota or private mode: offsets just stop persisting */ }
  }

  /* Write the active tab's offset when it changed. */
  function writeActiveReadPos() {
    const scope = readPosScope(active);
    if (!scope) return;
    const store = loadReadPos();
    const t = clampReadPosOffset(viewerScrollEl.scrollTop);
    const prev = store.e[scope];
    if (prev && prev.t === t) return;
    store.e[scope] = { t, u: Date.now() };
    pruneReadPos(store);
    writeReadPos();
  }

  /* Write the active tab's offset when it changed. No-op while the reader
   * is hidden or a restore settles, so a 0 or a clamped intermediate
   * value cannot overwrite the stored one. The debounce is cleared only
   * once the write is certain: an early return must not drop it. */
  function saveReadPos() {
    if (!readPosVisible() || readPosRestoring) return;
    clearTimeout(readPosSaveTimer);
    readPosSaveTimer = null;
    writeActiveReadPos();
  }

  /* tabs.swapTo() runs this before the active session changes, so the
   * outgoing note is filed under the session that was reading it. Forced,
   * because the debounce may still be armed. */
  function flushReadPos() {
    if (!readPosVisible() || readPosRestoring) return;
    clearTimeout(readPosSaveTimer);
    readPosSaveTimer = null;
    writeActiveReadPos();
  }

  function scheduleReadPosSave() {
    clearTimeout(readPosSaveTimer);
    readPosSaveTimer = setTimeout(saveReadPos, READPOS_SAVE_DELAY_MS);
  }

  /* The scroll listener feeds the saver. A programmatic write during a
   * settle is not a reading position, so it is skipped. */
  function onViewerScrollTrack() {
    if (readPosRestoring) return;
    scheduleReadPosSave();
  }
  viewerScrollEl.addEventListener("scroll", onViewerScrollTrack, { passive: true });

  /* A pending restore must never win a race against a deliberate jump:
   * user input on the scroller stands the loop down. Input events, not
   * `scroll` -- our own writes fire `scroll` too. */
  for (const type of READPOS_CANCEL_EVENTS) {
    viewerScrollEl.addEventListener(type, () => cancelReadPosRestore(), { passive: true });
  }

  function cancelReadPosRestore() {
    readPosRestoring = false;
    readPosTarget = 0;
    readPosRestorePath = null;
    readPosFrames = 0;
    if (readPosFrameId) {
      cancelAnimationFrame(readPosFrameId);
      readPosFrameId = 0;
    }
  }

  /* One attempt per frame until the offset is reached: content (diagrams,
   * math, images) is still growing when the first write lands, so it can
   * clamp. One-sided on purpose -- an overshoot cannot come from our own
   * write, and every other writer cancels the loop. */
  function settleReadPos() {
    readPosFrameId = 0;
    if (!readPosRestoring) return;
    // A hidden reader cannot show the offset and always reads 0, so there
    // is nothing left to aim at.
    if (!readPosVisible()) { cancelReadPosRestore(); return; }
    const first = readPosFrames === 0;
    readPosFrames++;
    if (first || viewerScrollEl.scrollTop < readPosTarget) {
      viewerScrollEl.scrollTop = readPosTarget;
    }
    if (viewerScrollEl.scrollTop >= readPosTarget ||
        readPosFrames >= READPOS_SETTLE_FRAMES) {
      readPosRestoring = false;
      return;
    }
    readPosFrameId = requestAnimationFrame(settleReadPos);
  }

  /* Move `path`'s offset between the pinned and session scopes so it
   * follows the tab across a pin change. */
  function pinReadPos(path, pinnedNow) {
    if (typeof path !== "string" || !path || readPosSpecial(path)) return;
    const store = loadReadPos();
    const sessionScope = READPOS_SESSION_SCOPE + readPosSessionId() + ":" + path;
    const pinScope = READPOS_PIN_SCOPE + path;
    const from = pinnedNow ? sessionScope : pinScope;
    const to = pinnedNow ? pinScope : sessionScope;
    const rec = store.e[from];
    if (!rec) return;
    delete store.e[from];
    store.e[to] = rec;
    pruneReadPos(store);
    writeReadPos();
  }

  /* Re-key every entry whose path is `from` or below it. Called once per
   * pair by tabs.js, so a session list, a pin and three stored sessions are
   * covered by one scan. */
  function renameReadPos(from, to) {
    if (!from || !to || from === to) return;
    const store = loadReadPos();
    const prefix = from + "/";
    let touched = false;
    for (const scope of Object.keys(store.e)) {
      const tail = readPosPathIn(scope);
      if (tail === null) continue;
      const mapped = (tail === from) ? to
        : (tail.startsWith(prefix) ? to + tail.slice(from.length) : null);
      if (mapped === null) continue;
      store.e[scope.slice(0, scope.length - tail.length) + mapped] = store.e[scope];
      delete store.e[scope];
      touched = true;
    }
    if (!touched) return;
    pruneReadPos(store);
    writeReadPos();
  }

  /* Write the tab's offset unconditionally in the next frame (the stored
   * one, else 0), then re-apply while the content grows. Writing 0 is what
   * makes a note with nothing stored open at the top and what replaces an
   * offset Safari restored itself. */
  function restoreReadPos(path) {
    cancelReadPosRestore();
    if (!readPosVisible()) return;
    const scope = readPosScope(path);
    if (!scope) return;
    const rec = loadReadPos().e[scope];
    readPosTarget = (rec && rec.t > 0) ? rec.t : 0;
    readPosRestorePath = path;
    readPosRestoring = true;
    readPosFrameId = requestAnimationFrame(settleReadPos);
  }

  /* The last offset of a page being closed or backgrounded. */
  window.addEventListener("pagehide", () => { saveReadPos(); });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") saveReadPos();
  });

  function showViewer() {
    specialActive = false;
    clearTimeout(liveTimer);
    cancelIdleExit();
    editSplit.classList.remove("split");
    if (cmHostEl) cmHostEl.hidden = true;
    // Drop CM focus before hiding the host. Otherwise the contentDOM
    // stays the document.activeElement, and CM6's view.hasFocus keeps
    // returning true -- which makes the shell keymap (vimnav) keep
    // yielding to "CM has focus" even after edit mode is gone. jsdom
    // doesn't auto-blur hidden elements, so we do it explicitly.
    if (NB.cmEditor) NB.cmEditor.blur();
    viewerEl.hidden = false;
    // The welcome page is the empty-state sibling of #viewer; hide it
    // whenever a file is actually shown, so it doesn't stack on top
    // of the markdown content visually.
    if (welcomeEl) welcomeEl.hidden = true;
    const scroller = NB.cmEditor.scrollDOM();
    if (scroller) scroller.removeEventListener("scroll", onEditorScroll);
    viewerScrollEl.removeEventListener("scroll", onViewerScroll);
    refreshTopbar();
    if (NB.editbar) NB.editbar.hide();
    // Hide any special-tab content containers that live as siblings of
    // #viewer inside #edit-split (graph, search-as-tab, etc.). Each
    // special view also listens for file:open to hide itself, but this
    // covers the case where a file tab is activated without the special
    // view being a party to the switch (e.g. restore-on-boot).
    hideSpecialContainers();
  }
  /* Hide every element inside #edit-split that carries the
   * .special-tab-view class. Called when a file tab activates so a
   * previously-active special tab's content disappears. Each special
   * view owns its own visibility via its onActivate handler; this is
   * the belt-and-suspenders fallback. */
  function hideSpecialContainers() {
    if (!editSplit) return;
    editSplit.querySelectorAll(".special-tab-view").forEach(el => { el.hidden = true; });
  }
  /* Called by tabs.js when the graph special tab (§graph) becomes
   * active. Hides the viewer + welcome + editor so the special view's
   * container (a .special-tab-view sibling inside #edit-split) is the
   * only visible child. The special view's onActivate handler shows
   * its own container. */
  function showSpecial() {
    // A special tab has no edit mode: drop any active source session and
    // its Vim layers, and tear down hybrid if a direct caller left it live,
    // before the view steps aside.
    specialActive = true;
    clearSourceMode();
    if (NB.hybrid && NB.hybrid.isActive && NB.hybrid.isActive() &&
        NB.hybrid.exit) {
      void NB.hybrid.exit(false);
    }
    // The reader goes away here, so its offset is saved while it is still
    // the visible surface: a pending debounce would find a hidden scroller
    // afterwards and drop the write.
    saveReadPos();
    if (cmHostEl) cmHostEl.hidden = true;
    viewerEl.hidden = true;
    if (welcomeEl) welcomeEl.hidden = true;
    // Remove the edit-mode split class so #edit-split reverts to a
    // simple column layout. If the user was in edit mode (split =
    // editor + preview side by side) before opening a special tab
    // (graph / search), the .split class would otherwise persist and
    // make #edit-split a flex row, which can confuse the layout of
    // the special-tab-view container.
    editSplit.classList.remove("split");
    hideSpecialContainers();
    refreshTopbar();
    if (NB.editbar) NB.editbar.hide();
  }
  function showEditor() {
    specialActive = false;
    if (cmHostEl) cmHostEl.hidden = false;
    viewerEl.hidden = !showPreview;
    if (welcomeEl) welcomeEl.hidden = true;
    previewBtn.classList.toggle("editing", showPreview);
    previewBtn.setAttribute("aria-pressed", String(showPreview));
    if (showPreview) {
      editSplit.classList.add("split");
      render(NB.cmEditor.getValue());
      const scroller = NB.cmEditor.scrollDOM();
      if (scroller) scroller.addEventListener("scroll", onEditorScroll, { passive: true });
      viewerScrollEl.addEventListener("scroll", onViewerScroll, { passive: true });
    } else {
      editSplit.classList.remove("split");
      const scroller = NB.cmEditor.scrollDOM();
      if (scroller) scroller.removeEventListener("scroll", onEditorScroll);
      viewerScrollEl.removeEventListener("scroll", onViewerScroll);
    }
    refreshTopbar();
    NB.cmEditor.focus();
    if (NB.editbar) NB.editbar.show("source");
    armIdleExit();
  }

  /* --- empty state: welcome page ------------------------------------ */
  /* The welcome page is shown whenever there are no open tabs. The
   * "New note" button delegates to NB.sidebar.createAtRoot("file") so
   * the user gets the same prompt + create + open flow as the sidebar's
   * right-click "New file…" action. The "Open Welcome.md" button only
   * appears when the file actually exists in the tree (a power user
   * who deleted the starter notebook doesn't see a dead link). */
  function findInTree(tree, basename) {
    for (const n of tree) {
      if (n.type === "file" && n.name === basename) return n;
      if (n.children && findInTree(n.children, basename)) return n;
    }
    return null;
  }
  function showWelcome(opts) {
    specialActive = false;
    clearSourceMode();
    active = null;
    // A session swap lands on an empty target while other sessions keep their
    // stashed drafts, so the empty state can keep the cache.
    if (!(opts && opts.keepCache)) cache.clear();
    clearTimeout(liveTimer);
    editSplit.classList.remove("split");
    const scroller = NB.cmEditor.scrollDOM();
    if (scroller) scroller.removeEventListener("scroll", onEditorScroll);
    viewerScrollEl.removeEventListener("scroll", onViewerScroll);
    if (cmHostEl) cmHostEl.hidden = true;
    viewerEl.hidden = true;
    welcomeEl.hidden = false;
    // No activate() follows a pinned-only or empty strip, so a special tab's
    // container would otherwise stay on top of the welcome page.
    hideSpecialContainers();
    hideDraftBar();
    // Clear the previous file's rendered markdown from #viewer-content
    // (and drop the per-render heading-id dedup state via seenIds).
    // Without this, the old HTML stays in the DOM inside the now-hidden
    // #viewer and resurfaces whenever something briefly un-hides it
    // (a CSS transition, a tab switch mid-fade, devtools, etc.). It
    // also means the next file's outline.build() starts from a clean
    // slate -- no leftover heading ids to collide with.
    viewerContentEl.innerHTML = "";
    seenIds = {};
    // Reveal "Open Welcome.md" iff Welcome.md is in the current tree.
    const openWelcomeBtn = welcomeEl.querySelector('[data-act="open-welcome"]');
    if (openWelcomeBtn) {
      const tree = (NB.sidebar && NB.sidebar.getTree) ? NB.sidebar.getTree() : [];
      openWelcomeBtn.hidden = !findInTree(tree, "Welcome.md");
    }
    // The outline still watches viewerContentEl (which is hidden but
    // present); rebuild it so the right-pane shows "No headings" rather
    // than stale entries from the last opened file.
    if (NB.outline) NB.outline.build(viewerContentEl);
    refreshTopbar();
    if (NB.editbar) NB.editbar.hide();
  }

  /* Write the source editor's buffer for tab `t` and refresh the cache.
   * `path` is captured before the first await so a tab switch mid-write
   * cannot save this buffer to a different file. */
  async function writeSourceSave(t) {
    const path = active;
    const content = NB.cmEditor.getValue();
    // Open the self-save window before the write: the server changes the
    // file while the POST is in flight, and a watcher tick that lands in
    // that gap would report our own bytes as an external change (and
    // prompt to discard the buffer the user just saved).
    if (NB.watcher) NB.watcher.noteSelfSave(path);
    await NB.api.saveFile(path, content);
    t.content = content;
    t.savedContent = content;
    delete t.draft;
    hideDraftBar();
    // Stay in edit mode after save — the user might still be editing.
    // Just refresh the toolbar (Save button hides because no longer dirty).
    refreshTopbar();
    // Re-fetch to pick up the new mtime the server stamped on the file.
    try {
      const data = await NB.api.getFile(path);
      if (data && data.mtime != null) {
        t.mtime = data.mtime;
        if (NB.watcher) NB.watcher.noteOpened(path, data.mtime);
      }
    } catch (_) { /* non-fatal; the file did save */ }
    // The live buffer may have changed during the POST; report the truth
    // rather than a blanket "clean".
    NB.evt.emit("viewer:dirty-changed",
      { path: path, dirty: viewer.isDirty(path) });
    NB.evt.emit("file:saved", path);
  }

  /* --- auto-exit edit mode ------------------------------------------
   * Leave source or WYSIWYG edit mode after cfg.autoExitEditDelay minutes
   * without keyboard/pointer/scroll activity. The timer is armed only while
   * the open note is clean: a dirty buffer clears it, and the save that
   * makes the note clean arms it again. This keeps an unsaved edit from
   * ever disappearing on a timer while still returning a forgotten,
   * already-saved session to preview. */
  function editingNow() {
    return currentEditMode() !== null;
  }

  function editingClean() {
    if (NB.hybrid && NB.hybrid.isActive && NB.hybrid.isActive()) {
      return !(NB.hybrid.isDirty && NB.hybrid.isDirty());
    }
    return !!active && !viewer.isDirty(active);
  }

  function idleExitEnabled() {
    return !!(NB.app && NB.app.getAutoExitEdit && NB.app.getAutoExitEdit());
  }

  function idleExitDelayMs() {
    const minutes = (NB.app && NB.app.getAutoExitEditDelay)
      ? NB.app.getAutoExitEditDelay() : IDLE_EXIT_DELAY_FALLBACK_MIN;
    return minutes * 60 * 1000;
  }

  function cancelIdleExit() {
    if (!idleExitTimer) return;
    clearTimeout(idleExitTimer);
    idleExitTimer = null;
  }

  function armIdleExit() {
    cancelIdleExit();
    if (!idleExitEnabled() || !editingNow() || !editingClean()) return;
    idleExitTimer = setTimeout(fireIdleExit, idleExitDelayMs());
  }

  function fireIdleExit() {
    idleExitTimer = null;
    if (!idleExitEnabled() || !editingNow() || !editingClean()) return;
    void viewer.exitEditMode();
  }

  /* --- prefetch -------------------------------------------------------- */
  // A locked shell has had its note and tab strip wiped; nothing may paint
  // and no gated read is worth making (boot-pipeline.md §7, invariant 2).
  function locked() { return document.body.classList.contains("auth-locked"); }

  function isSpecialPath(path) {
    return !!(NB.tabs && NB.tabs.isSpecial && NB.tabs.isSpecial(path));
  }

  /* Cache entry for a loaded body: the same shape activate()'s cache-miss
   * path builds, plus the watcher baseline that only a real open used to
   * seed (boot-pipeline.md §5). */
  function warmEntry(path, data) {
    const content = (data && data.content) || "";
    const entry = { content, editMode: null, savedContent: content,
                    mtime: (data && data.mtime) || null };
    cache.set(path, entry);
    // Without this baseline the note the boot prefetched is never watched:
    // watcher.js skips every path that has no mtime.
    if (NB.watcher) NB.watcher.noteOpened(path, entry.mtime);
    return entry;
  }

  /* One GET /api/file per path. A second prefetch() or activate() for the
   * same path while one is in flight joins it instead of issuing another.
   * Never rejects: resolves the cache entry, or null when the request failed
   * or answered something that is not a body. */
  function fetchInto(path) {
    const pending = prefetching.get(path);
    if (pending) return pending;
    const p = NB.api.getFile(path)
      .then((data) => (data && typeof data === "object" ? warmEntry(path, data) : null))
      .catch(() => null)
      .then((entry) => {
        if (prefetching.get(path) === p) prefetching.delete(path);
        return entry;
      });
    prefetching.set(path, p);
    return p;
  }

  function beginSourceSession(t, mode, path) {
    if (!t || cur() !== t) return false;
    if (active !== path || activeTabPath() !== path || isSpecialPath(path)) {
      return false;
    }
    t.editMode = mode;
    showPreview = true;  // always start with the preview pane visible
    setVimLayersForMode(mode);
    NB.cmEditor.setValue(t.content);
    showEditor();
    refreshTopbar();
    return true;
  }

  async function startSourceMode(t, mode) {
    if (!t) return false;
    const path = active;
    // The CodeMirror bundle is fetched on demand: a reader who never edits
    // never downloads it.
    if (NB.cmEditor.isReady && !NB.cmEditor.isReady()) {
      try { await NB.cmEditor.load(); } catch (_) { /* entered anyway */ }
      // The user may have opened a special tab or another note while the
      // bundle loaded; never mount the editor over it.
      if (cur() !== t || active !== path || activeTabPath() !== path ||
          isSpecialPath(path)) {
        return false;
      }
    }
    return beginSourceSession(t, mode, path);
  }

  async function enterHybridMode(t, baseline, carried) {
    if (!NB.hybrid || !NB.hybrid.enter) return false;
    const path = active;
    const opts = (baseline !== null && baseline !== undefined)
      ? { baseline: baseline, carriedSource: carried } : undefined;
    await NB.hybrid.enter(path, opts);
    if (cur() !== t || active !== path || activeTabPath() !== path) return false;
    if (!(NB.hybrid.isActive && NB.hybrid.isActive())) return false;
    refreshTopbar();
    return true;
  }

  /* --- public API ----------------------------------------------------- */
  const viewer = {
    // Shared with hybrid.js and export.js: drop marked's task-item
    // separator space after rendering (see stripTaskItemSpaces).
    stripTaskItemSpaces,
    /* Abandon an in-flight activate(): bump the token so a pending fetch
     * seeds the cache and returns without touching `active`, the DOM, or
     * emitting file:open. Called by tabs.js before a session swap. */
    cancelActivation() {
      activateToken++;
    },
    /* Load `path` into the cache (fetch on miss) and show it. Emits
     * file:open so the sidebar highlight and recent list stay in sync.
     * Copies the editor value into the tab being left's cache entry as a
     * safety net, though tabs.js already committed (or the user chose to
     * stay) via commitForTabSwitch before reaching here.
     *
     * A monotonically increasing activation token guards the async
     * fetch: if the user clicks another tab while this activate's
     * getFile is still in flight, the later call bumps the token and
     * this one becomes stale -- it must NOT touch `active`, the DOM, or
     * emit file:open, or the slow earlier fetch would overwrite the
     * later click's content (and flip the tab bar back). The cache
     * entry is still populated; only the UI switch is abandoned. */
    async activate(path, opts) {
      const force = !!(opts && opts.force);
      const tabPath = activeTabPath();
      const onThisNote = tabPath === path && !isSpecialPath(path) && !specialActive;
      // A note already displayed keeps its live editor buffer: a sidebar,
      // bookmark or deep-link activation of the open note must not replace
      // unsaved CM6 content with the stale cached copy. A special tab active
      // over the same note must not take this branch: the reader is hidden
      // and needs showViewer()/file:open.
      if (path === active && !force && onThisNote) {
        // A session swap keeps the same path but changes the read-position
        // scope, so restore the offset for the new scope on request.
        if (opts && opts.restoreReadPos) restoreReadPos(path);
        return true;
      }
      const token = ++activateToken;
      const isStale = () => token !== activateToken;
      if (active && active !== path) {
        const prev = cache.get(active);
        if (prev && prev.editMode) {
          prev.content = NB.cmEditor.getValue();
          prev.editMode = null;
          clearVimLayers();
        }
        // The outgoing tab's exact offset, captured before the render
        // replaces the content (read-position.md §5.1).
        saveReadPos();
      }
      let t = cache.get(path);
      if (!t) {
        // A boot prefetch may already own this request. Wait for it instead
        // of issuing a second GET, then fall through to the cache-miss path
        // below when it failed: a prefetch's failure must not drop the tab,
        // this activate's own must (tabs.js drops it on a throw).
        const pending = prefetching.get(path);
        if (pending) await pending;
        t = cache.get(path);
        if (isStale()) return false;
      }
      if (!t) {
        const data = await NB.api.getFile(path);
        if (isStale()) {
          // A newer activate() took over mid-fetch. Still seed the
          // cache (so the file is warm for its next activation) but
          // leave the display to the newer call.
          warmEntry(path, data);
          return false;
        }
        t = warmEntry(path, data);
      }
      // Never paint over a wiped shell: a 401 mid-boot locks and clears the
      // viewer, and a body that lands afterwards must not refill it -- not
      // even as a return value a caller could render.
      if (locked()) return false;
      prefetchedOnly.delete(path);
      active = path;
      if (t.editMode) {
        NB.cmEditor.setValue(t.content);
        setVimLayersForMode(t.editMode);
        showEditor();
      } else {
        showViewer();
        render();
      }
      restoreReadPos(path);
      updateDraftBar();
      NB.evt.emit("file:open", path);
      if (NB.mobile && NB.mobile.setTitle) NB.mobile.setTitle(path);
      return true;
    },

    /* Fetch `path` and warm the cache for it without painting: the network
     * half of activate(), the same request and the same cache entry, plus
     * the watcher baseline a real open seeds (boot-pipeline.md §5). Never
     * sets active, renders, or emits file:open. Resolves false without a
     * request when the shell is locked, and on any failure. */
    async prefetch(path) {
      if (!path || isSpecialPath(path) || locked()) return false;
      if (cache.get(path)) return true;
      const entry = await fetchInto(path);
      if (entry) prefetchedOnly.add(path);
      return !!entry;
    },

    /* Drop the cache for a closed tab. */
    close(path) {
      const t = cache.get(path);
      if (active === path && t && t.editMode) clearSourceMode();
      cache.delete(path);
      if (NB.watcher) NB.watcher.forget(path);
      if (readPosRestorePath === path) cancelReadPosRestore();
      if (active === path) { active = null; }
      if (draftPath === path) hideDraftBar();
    },

    /* Re-key a tab when its file is moved/renamed; unsaved edits travel. */
    rename(from, to) {
      const t = cache.get(from);
      if (t) { cache.delete(from); cache.set(to, t); }
      if (active === from) active = to;
      if (draftPath === from) draftPath = to;
      else if (draftPath && draftPath.startsWith(from + "/")) {
        draftPath = to + draftPath.slice(from.length);
      }
      renameReadPos(from, to);
    },

    /* No tabs open: show the welcome page. The page is a sibling of
     * #viewer inside #edit-split, with a small "New note" /
     * "Open Welcome.md" action panel. The Open-Welcome button is only
     * revealed when Welcome.md actually exists in the tree, so a power
     * user who deleted it doesn't see a dead link. */
    clear() {
      showWelcome();
      hideDraftBar();
      if (NB.mobile && NB.mobile.setTitle) NB.mobile.setTitle(null);
    },
    /* The active session's strip is empty: show the welcome page (or the
     * session's pinned active tab) without destroying another session's
     * stashed draft. */
    showSessionEmpty() {
      showWelcome({ keepCache: true });
      if (NB.mobile && NB.mobile.setTitle) NB.mobile.setTitle(null);
    },
    /* Re-enter the empty state (e.g. after a test close). Alias for
     * clear(); exposed under its own name so callers (and tests) can
     * be explicit about intent. */
    showWelcome() { showWelcome(); },
    /* Hide the viewer + welcome + editor so a special tab's content
     * container (a .special-tab-view sibling in #edit-split) becomes
     * the only visible child. Called by tabs.js when the graph special
     * tab (§graph) is activated. */
    showSpecial() { hideDraftBar(); showSpecial(); },
    refreshTopbar,
    isSpecialActive() { return specialActive; },
    getEditMode() { return currentEditMode(); },
    /* The single entry for the top-bar button, shortcuts and the tab menu.
     * Same mode exits; another source variant switches in place; a switch
     * involving hybrid goes through the safe exit/fold transitions. */
    async toggleEditMode(mode) {
      if (!isValidEditMode(mode)) return false;
      if (!canWriteActive()) return false;
      const path = activeTabPath();
      if (!path || isSpecialPath(path)) return false;
      if (currentEditMode() === mode) return await viewer.exitEditMode();
      return await viewer.enterEditMode(mode);
    },
    /* Enter or switch to `mode` without the same-mode exit branch. */
    async enterEditMode(mode) {
      if (!isValidEditMode(mode)) return false;
      if (!canWriteActive()) return false;
      const path = activeTabPath();
      if (!path || isSpecialPath(path)) return false;
      if (path !== active) return false;
      const t = cache.get(path);
      if (!t) return false;
      const current = currentEditMode();
      if (current === mode) return true;
      const draft = t.draft || null;
      if (mode === EDIT_MODE_HYBRID) {
        let baseline = null;
        let carried = null;
        if (current && isSourceMode(current)) {
          const saved = t.savedContent;
          carried = NB.cmEditor.getValue();
          if (carried !== saved) baseline = saved;
          else carried = null;
          viewer.endEdit();
          if (cur() !== t || active !== path) return false;
          // Keep the cache on the saved baseline while hybrid carries the
          // folded buffer in the DOM: a discard (Close Cancel) then renders
          // the saved bytes instead of the carried buffer.
          if (baseline !== null) t.content = saved;
        } else if (draft) {
          t.content = t.savedContent;
        }
        if (draft) hideDraftBar();
        if (current === null && draft) { showViewer(); render(); }
        const entered = await enterHybridMode(t, baseline, carried);
        if (!entered) {
          if (draft) { t.draft = draft; updateDraftBar(); }
          // A source-to-hybrid switch folded the dirty source buffer out of
          // t.editMode; keep it recoverable instead of dropping it.
          if (carried !== null && current && isSourceMode(current)) {
            viewer.setDraft(path, { content: carried, mode: current });
            updateDraftBar();
          }
          return false;
        }
        if (draft) {
          try {
            if (NB.hybrid && NB.hybrid.recoverDraft) {
              await Promise.resolve(NB.hybrid.recoverDraft(draft.content));
            }
            delete t.draft;
            hideDraftBar();
          } catch (e) {
            t.draft = draft;
            updateDraftBar();
            if (NB.hybrid && NB.hybrid.exit) void NB.hybrid.exit(false);
            if (NB.app && NB.app.notify) NB.app.notify("Recover failed: " + e.message);
            return false;
          }
          refreshTopbar();
        }
        return true;
      }
      if (current && isSourceMode(current)) {
        return viewer.switchSourceVariant(mode);
      }
      if (current === EDIT_MODE_HYBRID) {
        if (!NB.hybrid || !NB.hybrid.exitForModeChange) return false;
        const exited = await NB.hybrid.exitForModeChange();
        if (!exited) return false;
        if (!canWriteActive() || activeTabPath() !== path || active !== path) return false;
        if (NB.hybrid.isActive && NB.hybrid.isActive()) return false;
      }
      if (draft) t.content = t.savedContent;
      const started = await startSourceMode(t, mode);
      if (!started) {
        if (draft) { t.draft = draft; updateDraftBar(); }
        return false;
      }
      if (draft) {
        try {
          t.content = draft.content;
          NB.cmEditor.setValue(draft.content, { userEvent: "recover.draft" });
          delete t.draft;
          hideDraftBar();
          NB.evt.emit("viewer:dirty-changed", { path: path, dirty: true });
          refreshTopbar();
        } catch (e) {
          t.draft = draft;
          t.content = t.savedContent;
          updateDraftBar();
          viewer.forceCloseEdit();
          if (NB.app && NB.app.notify) NB.app.notify("Recover failed: " + e.message);
          return false;
        }
      }
      return true;
    },
    /* Exit whichever mode is active. Resolves false if the user cancels or
     * a save fails (source Close keeps its discard prompt). */
    async exitEditMode() {
      const mode = currentEditMode();
      if (!mode) return false;
      if (mode === EDIT_MODE_HYBRID) {
        if (!NB.hybrid || !NB.hybrid.exitForModeChange) return false;
        return await NB.hybrid.exitForModeChange();
      }
      return await viewer.closeEdit();
    },
    /* In-place switch between source-vim and source-plain: no write, no
     * prompt, no document reset. */
    switchSourceVariant(variant) {
      if (!isSourceMode(variant)) return false;
      const t = cur();
      if (!t) return false;
      const current = currentEditMode();
      if (!isSourceMode(current)) return false;
      if (current === variant) return true;
      t.editMode = variant;
      setVimLayersForMode(variant);
      refreshTopbar();
      return true;
    },

    getPath() { return active; },
    getContent() { const t = cur(); return t ? (t.editMode ? NB.cmEditor.getValue() : t.content) : ""; },
    /* Resolve a [[wikilink]] target the same way the renderer does.
     * Exposed so hybrid's live [[ ]] input rule can produce the identical
     * <a data-wikilink> shape (and a plain-text fallback for an
     * unresolved target), keeping the round-trip in sync with render. */
    resolveWikilink,
    isDirty(path) {
      const t = cache.get(path);
      if (!t) return false;
      // A stashed buffer counts as unsaved: the tab dot stays on and a
      // close still warns, even though the preview shows the saved bytes.
      if (t.draft) return true;
      const current = (path === active && t.editMode) ? NB.cmEditor.getValue() : t.content;
      return current !== t.savedContent;
    },

    /* Stash an unsaved buffer for `path` (hybrid uses this before a tab
     * switch). The preview keeps showing savedContent; the tab dot and
     * the draft bar surface the buffer. */
    setDraft(path, draft) {
      const t = cache.get(path);
      if (!t || !draft) return false;
      t.draft = {
        content: String(draft.content == null ? "" : draft.content),
        mode: normalizeDraftMode(draft.mode),
      };
      NB.evt.emit("viewer:dirty-changed", { path, dirty: true });
      if (path === active) updateDraftBar();
      return true;
    },
    getDraft(path) {
      const t = cache.get(path);
      return t && t.draft ? { content: t.draft.content, mode: t.draft.mode } : null;
    },
    recoverDraft,
    discardDraft,

    startEdit(mode) {
      const m = isSourceMode(mode) ? mode : EDIT_MODE_SOURCE_PLAIN;
      const t = cur(); if (!t) return false;
      const path = active;
      // The CodeMirror bundle is fetched on demand. If it isn't in the
      // page yet, load it first, then enter edit mode; otherwise this
      // stays synchronous (a reader who never edits never downloads it).
      if (NB.cmEditor.isReady && !NB.cmEditor.isReady()) {
        return Promise.resolve(NB.cmEditor.load())
          .catch(() => {})
          .then(() => beginSourceSession(t, m, path));
      }
      return beginSourceSession(t, m, path);
    },
    /* End edit mode and render the saved content. */
    endEdit() {
      const t = cur(); if (!t) return;
      t.content = NB.cmEditor.getValue();
      t.editMode = null;
      showPreview = true;  // reset for next edit session
      clearVimLayers();
      // The split preview is the reader's live surface: its offset is the
      // one to keep, and this must be read before the render can clamp it.
      // A collapsed preview never showed the reader, so it gets the stored
      // offset instead; that write needs #viewer shown, hence the branch
      // on both sides of showViewer().
      const readerWasVisible = readPosVisible();
      if (readerWasVisible) saveReadPos();
      showViewer();
      render();
      if (!readerWasVisible) restoreReadPos(active);
      refreshTopbar();
      NB.evt.emit("viewer:dirty-changed", { path: active, dirty: viewer.isDirty(active) });
    },
    /* Close button: exit edit mode, but prompt before discarding unsaved
     * edits. Returns true if the user chose to proceed, false if they
     * stayed in edit mode. A Save click that is still in flight is
     * awaited first: savedContent is only updated when the write lands,
     * so without it the prompt fired for bytes the user had just saved
     * and accepting reverted the buffer under the write. */
    async closeEdit() {
      const t = cur(); if (!t) return false;
      if (!t.editMode) return false;
      await viewer.flushPendingSave();
      if (viewer.isDirty(active)) {
        const ok = confirm('You have unsaved changes in "' + active + '".\n\n' +
          'Discard them and exit edit mode?');
        if (!ok) return false;
        // Revert the editor to the last saved content so the next edit
        // session starts clean (Save button hidden until they type).
        NB.cmEditor.setValue(t.savedContent);
      }
      viewer.endEdit();
      return true;
    },
    /* Compatibility alias: the old source-edit toggle now opens Source
     * (Vim). The top-bar button, shortcuts and tab menu call
     * toggleEditMode directly. */
    async toggleEdit() {
      return await viewer.toggleEditMode(EDIT_MODE_SOURCE_VIM);
    },

    /* Vim's :q! -- exit edit mode discarding unsaved edits without the
     * confirm prompt. Mirrors terminal vim's force-quit; the editor is
     * reverted to the last saved content so the next session starts
     * clean. Returns true if edit mode was left. */
    forceCloseEdit() {
      const t = cur(); if (!t || !t.editMode) return false;
      if (viewer.isDirty(active)) NB.cmEditor.setValue(t.savedContent);
      viewer.endEdit();
      return true;
    },

    /* Auto-exit idle timer. Exposed so tests can drive the state machine
     * without waiting the configured minutes; the UI never calls this. */
    idleExit: {
      arm: armIdleExit,
      cancel: cancelIdleExit,
      fire: fireIdleExit,
      isPending: () => !!idleExitTimer,
    },

    /* Manually re-fetch the active file from disk and re-render, so the
     * user can force a refresh without waiting for the watcher. Prompts
     * before discarding unsaved edits (same guard as the external-change
     * handler). In hybrid mode the reload runs the hybrid exit flow first
     * and reloads from its onClosed (clean exits synchronously; dirty opens
     * the exit dialog). Returns true if the reload happened, false if the
     * user cancelled or there was nothing to reload. */
    async reload() {
      const path = active;
      const t = cache.get(path);
      if (!path || !t) return false;
      const reloadFromDisk = async () => {
        const entry = cache.get(path);
        if (!entry) return false;
        try {
          const fresh = await NB.api.getFile(path);
          if (!fresh) return false;
          entry.content = fresh.content;
          entry.savedContent = fresh.content;
          entry.mtime = fresh.mtime != null ? fresh.mtime : entry.mtime;
          if (entry.editMode) { entry.editMode = null; clearVimLayers(); }
          showPreview = true;
          if (NB.watcher) NB.watcher.noteOpened(path, entry.mtime);
          showViewer();
          if (NB.cmEditor) NB.cmEditor.setValue(entry.content);
          render();
          refreshTopbar();
          NB.evt.emit("viewer:dirty-changed", { path, dirty: false });
          NB.evt.emit("viewer:conflict", { path, conflict: false });
          return true;
        } catch (e) {
          return false;
        }
      };
      if (NB.hybrid && NB.hybrid.isActive && NB.hybrid.isActive()) {
        let reloadPromise = null;
        NB.hybrid.requestExit({
          silent: false,
          onClosed: () => { reloadPromise = reloadFromDisk(); },
        });
        // Clean: the synchronous exit already ran onClosed, so wait for the
        // read and render. Dirty/refused: the dialog waits; return at once.
        return reloadPromise ? await reloadPromise : false;
      }
      if (viewer.isDirty(path)) {
        const ok = confirm('"' + path + '" has unsaved edits.\n\n' +
          'Discard them and reload from disk?');
        if (!ok) return false;
      }
      return await reloadFromDisk();
    },

    /* Commit before navigating away (tab switch via Alt+H/L or the
     * browser back button). A clean edit session just exits edit mode,
     * no prompt. A dirty one prompts to save:
     *   - clean: exit edit mode and proceed.
     *   - dirty + OK: save, then exit edit mode and proceed (a failed
     *     save stays in edit mode).
     *   - dirty + Cancel: abort and stay in edit mode with the edits.
     * Also delegates to NB.hybrid.commitForTabSwitch when hybrid mode
     * is active (the hybrid module owns its own dirty + exit logic).
     * Returns true if the caller may proceed with the nav, false if
     * the user (or a failed save) wants to stay. */
    async commitForTabSwitch() {
      // Hybrid mode takes priority -- it sits on top of preview mode,
      // so editMode is false while hybrid is active. It stashes its own
      // serialized buffer.
      if (NB.hybrid && typeof NB.hybrid.isActive === "function" &&
          NB.hybrid.isActive()) {
        return await NB.hybrid.commitForTabSwitch();
      }
      const t = cur(); if (!t) return true;
      if (!t.editMode) return true;
      const mode = isSourceMode(t.editMode) ? t.editMode : EDIT_MODE_SOURCE_PLAIN;
      if (!viewer.isDirty(active)) {
        viewer.endEdit();
        return true;
      }
      // Keep the dirty buffer and switch. A prompt here forced a save or
      // lost the edit; the tab now shows a dot and a Recover bar when
      // opened again. Source mode restores the saved document before the
      // draft is applied, so Ctrl+Z after Recover returns to saved bytes.
      t.draft = { content: NB.cmEditor.getValue(), mode: mode };
      NB.cmEditor.setValue(t.savedContent);
      t.content = t.savedContent;
      viewer.endEdit();
      NB.evt.emit("viewer:dirty-changed", { path: active, dirty: true });
      return true;
    },

    /* In-app nav API. The back button (and the H/L vim keys via
     * vimnav.js) call these. goBack() returns true on success.
     * goForward() re-applies the last goBack(). */
    async goBack() { return goBack(); },
    async goForward() { return goForward(); },
    canGoBack() { return navStack.length > 0; },
    canGoForward() { return redoStack.length > 0; },

    async save() {
      // Hybrid (WYSIWYG) mode sits on top of preview mode, so editMode
      // is false while it's active. Let the hybrid module own the save
      // (it converts the DOM back to Markdown). The keyboard shortcut
      // (Ctrl+S / vim s / :w) routes here, so this delegation is what
      // makes the shortcut save while hybrid-editing.
      if (NB.hybrid && NB.hybrid.isActive && NB.hybrid.isActive()) {
        return NB.hybrid.save();
      }
      const t = cur();
      if (!t) { alert("No file open."); return; }
      if (!t.editMode) return;                 // no toolbar in preview mode
      pendingSave = writeSourceSave(t);
      try {
        await pendingSave;
      } finally {
        pendingSave = null;
      }
    },

    /* Await an explicit source save that is still in flight. closeEdit()
     * calls this so a Close click cannot prompt to discard bytes that are
     * already being written. Rejections are surfaced by save() itself. */
    async flushPendingSave() {
      if (!pendingSave) return;
      try { await pendingSave; } catch (_) { /* reported by save() */ }
    },

    /* Another module (the AI assistant, or hybrid/WYSIWYG mode) wrote
     * the file and wants the viewer's cache refreshed so the next render
     * shows the fresh content. Mirrors the ai:applied event handler but
     * takes the already-converted content instead of an async refetch,
     * so hybrid save -> exit re-renders the saved bytes, not the stale
     * cache. Also marks the write as a self-save so the watcher swallows
     * its echo. */
    noteSaved(path, content) {
      const t = cache.get(path);
      if (!t) return;
      t.content = content;
      t.savedContent = content;
      delete t.draft;
      if (path === active) hideDraftBar();
      if (NB.watcher) NB.watcher.noteSelfSave(path);
      NB.evt.emit("viewer:dirty-changed", { path, dirty: false });
    },

    /* The saved bytes known for `path`, or null when the path is not
     * cached. Hybrid's revert path falls back to this when a fresh read of
     * the file fails. */
    getSavedContent(path) {
      const t = cache.get(path);
      return t ? t.savedContent : null;
    },

    /* Re-seat a cache entry on freshly read saved bytes without claiming a
     * write (unlike noteSaved): no self-save window, just the baseline, the
     * watcher's mtime, and a clean dirty state. */
    setSavedBaseline(path, content, mtime) {
      const t = cache.get(path);
      if (!t) return false;
      t.content = content;
      t.savedContent = content;
      if (mtime != null) t.mtime = mtime;
      delete t.draft;
      if (path === active) hideDraftBar();
      if (NB.watcher && mtime != null) NB.watcher.noteOpened(path, mtime);
      NB.evt.emit("viewer:dirty-changed", { path, dirty: false });
      NB.evt.emit("viewer:conflict", { path, conflict: false });
      return true;
    },

    /* Reading position, for tabs.js. flushReadPos() forces the active tab's
     * offset now, which it must do before the active session changes: the
     * scope is resolved from that session. cancelReadPosRestore() stands a
     * pending restore down so it cannot win a race against a deliberate
     * jump. */
    flushReadPos,
    cancelReadPosRestore,
    /* Move the tab's offset between the pinned and session scopes. */
    pinReadPos,

    /* Scroll the rendered viewer to a heading by its slug.
     * The slug is the base string slugify() derives from the heading
     * text (e.g. "## Core rules" -> "core-rules"), whether or not the
     * assigned id had to be deduped against a shell id. Used by
     * NB.app.openDeepLink() to honor a `?file=...&heading=...` URL.
     * Returns true on hit, false on miss (missing heading or empty
     * slug). */
    scrollToHeading(slug) {
      if (!slug) return false;
      const el = headingForSlug(slug);
      if (!el) return false;
      cancelReadPosRestore();
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      return true;
    },

    /* Jump to the first occurrence of `term` in the rendered DOM and
     * scroll it into view. Used by the Search panel on result click. */
    jumpToMatch(term, caseSensitive) {
      if (!term) return;
      cancelReadPosRestore();
      const flags = caseSensitive ? "" : "i";
      const re = new RegExp(escapeRegex(term), flags);
      const walker = document.createTreeWalker(
        viewerContentEl, NodeFilter.SHOW_TEXT, null);
      let node;
      while ((node = walker.nextNode())) {
        const txt = node.nodeValue;
        const m = re.exec(txt);
        if (m) {
          const range = document.createRange();
          range.setStart(node, m.index);
          range.setEnd(node, m.index + m[0].length);
          const mark = document.createElement("mark");
          mark.className = "search-highlight";
          range.surroundContents(mark);
          mark.scrollIntoView({ behavior: "smooth", block: "center" });
          return true;
        }
      }
      return false;
    },

    /* Jump to a todo marker in the page (docs/architecture/todo-markers.md
     * §6). Reader/hybrid: match the `.nb-todo` spans by trimmed text, pick
     * the occurrence-th (else the first), flash and scroll it. Source-edit
     * mode when clean: select the marker's `{{...}}` range from line and
     * code-point col and reveal it. Dirty source or no target returns false. */
    jumpToTodo(item) {
      if (!item) return false;
      const t = cur();
      if (!t) return false;
      const text = String(item.text == null ? "" : item.text);
      cancelReadPosRestore();
      if (t.editMode && isSourceMode(t.editMode)) {
        if (viewer.isDirty(active)) return false;
        if (!NB.cmEditor || !NB.cmEditor.getValue || !NB.cmEditor.revealRange) {
          return false;
        }
        const source = NB.cmEditor.getValue();
        const start = offsetForLineCol(source, item.line, item.col);
        if (start == null) return false;
        let match = null;
        if (NB.todoMarkers && NB.todoMarkers.matchAt) {
          match = NB.todoMarkers.matchAt(source, start);
        }
        if (!match) return false;
        if (item.text != null && String(item.text) !== match.text) return false;
        NB.cmEditor.revealRange(start, start + match.raw.length);
        return true;
      }
      const matches = Array.from(
        viewerContentEl.querySelectorAll(".nb-todo"))
        .filter((el) => (el.textContent || "").trim() === text);
      if (!matches.length) return false;
      const occurrence = (Number.isInteger(item.occurrence) &&
        item.occurrence >= 0) ? item.occurrence : 0;
      const target = occurrence < matches.length ? matches[occurrence] : matches[0];
      clearTodoFlash();
      target.classList.add(TODO_FLASH_CLASS);
      todoFlashEl = target;
      todoFlashTimer = setTimeout(() => {
        todoFlashTimer = null;
        if (todoFlashEl) {
          todoFlashEl.classList.remove(TODO_FLASH_CLASS);
          todoFlashEl = null;
        }
      }, TODO_FLASH_MS);
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      return true;
    },
  };

  function escapeRegex(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

  /* Remove the transient todo jump highlight (and its pending timer). */
  function clearTodoFlash() {
    if (todoFlashTimer) {
      clearTimeout(todoFlashTimer);
      todoFlashTimer = null;
    }
    if (todoFlashEl) {
      todoFlashEl.classList.remove(TODO_FLASH_CLASS);
      todoFlashEl = null;
    }
    if (viewerContentEl) {
      viewerContentEl.querySelectorAll("." + TODO_FLASH_CLASS)
        .forEach((el) => el.classList.remove(TODO_FLASH_CLASS));
    }
  }

  /* Character range [from, to) of 1-based line `lineNo` in `text`,
   * splitting only on CRLF, CR and LF (the todo scanner's terminators).
   * Returns null when the line does not exist. */
  function lineRangeInText(text, lineNo) {
    if (!Number.isInteger(lineNo) || lineNo < 1) return null;
    const s = String(text == null ? "" : text);
    let pos = 0;
    let current = 1;
    while (pos < s.length) {
      let j = pos;
      while (j < s.length) {
        const c = s.charCodeAt(j);
        if (c === 13 || c === 10) break;
        j++;
      }
      if (current === lineNo) return { from: pos, to: j };
      if (j >= s.length) break;
      let next = j + 1;
      if (s.charCodeAt(j) === 13 && s.charCodeAt(next) === 10) next++;
      current++;
      pos = next;
    }
    return null;
  }

  /* Source offset of a 1-based line plus 1-based code-point column:
   * converts the code-point prefix to UTF-16 length so JS string offsets
   * match the Python scanner's columns. Returns null when out of range. */
  function offsetForLineCol(text, lineNo, col) {
    if (!Number.isInteger(col) || col < 1) return null;
    const range = lineRangeInText(text, lineNo);
    if (!range) return null;
    const lineText = text.slice(range.from, range.to);
    let utf16 = 0;
    let cp = 1;
    while (cp < col && utf16 < lineText.length) {
      const code = lineText.codePointAt(utf16);
      utf16 += code > 0xffff ? 2 : 1;
      cp++;
    }
    if (cp < col) return null;
    return range.from + utf16;
  }

  /* Live dirty dot + live preview: while editing, report changed-dirty
   * so the tab bar can mark the active file's tab without a full
   * re-render, keep the Save button in sync, and re-render the preview
   * pane (debounced) so the user sees their Markdown in real time.
   *
   * The CM6 updateListener fires on every doc transaction; the
   * cm-bridge's onChange() relays those events. */
  NB.cmEditor.onChange(() => {
    if (!active) return;
    refreshTopbar();
    NB.evt.emit("viewer:dirty-changed", { path: active, dirty: viewer.isDirty(active) });
    if (showPreview) scheduleLivePreview();
  });

  /* Edit-mode toolbar buttons. Preview toggles the live-preview pane;
   * Close exits edit mode (prompting on unsaved changes); Save is gated
   * by refreshTopbar() based on the dirty flag. */
  previewBtn.addEventListener("click", () => {
    showPreview = !showPreview;
    previewBtn.classList.toggle("editing", showPreview);
    previewBtn.setAttribute("aria-pressed", String(showPreview));
    const scroller = NB.cmEditor.scrollDOM();
    if (showPreview) {
      viewerEl.hidden = false;
      editSplit.classList.add("split");
      render(NB.cmEditor.getValue());
      if (scroller) scroller.addEventListener("scroll", onEditorScroll, { passive: true });
      viewerScrollEl.addEventListener("scroll", onViewerScroll, { passive: true });
    } else {
      viewerEl.hidden = true;
      editSplit.classList.remove("split");
      if (scroller) scroller.removeEventListener("scroll", onEditorScroll);
      viewerScrollEl.removeEventListener("scroll", onViewerScroll);
    }
  });
  if (draftRecoverBtn) draftRecoverBtn.addEventListener("click", () => recoverDraft());
  if (draftDiscardBtn) draftDiscardBtn.addEventListener("click", discardDraft);
  saveBtn.addEventListener("click", () => {
    // Hybrid wires its own Save listener on this button; one click must not
    // run both save paths (and show two prompts on a serialization failure).
    if (NB.hybrid && typeof NB.hybrid.isActive === "function" &&
        NB.hybrid.isActive()) return;
    Promise.resolve(NB.viewer.save()).catch((err) => {
      // A read-only viewer role makes POST /api/file reject; without this
      // catch the toolbar click left an unhandled rejection and no
      // feedback.
      const msg = "Save failed: " + (err && err.message ? err.message : err);
      if (NB.app && NB.app.notify) NB.app.notify(msg);
      else alert(msg);
    });
  });
  closeEditBtn.addEventListener("click", () => NB.viewer.closeEdit());

  /* Welcome page action buttons. "New note" -> sidebar's create-at-root
   * flow (same path the right-click context menu uses). "Open
   * Welcome.md" -> tabs.open() with the standard bootstrap path. */
  welcomeEl.addEventListener("click", (e) => {
    const btn = e.target.closest(".welcome-action");
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === "new") {
      if (NB.sidebar && NB.sidebar.createAtRoot) NB.sidebar.createAtRoot("file");
    } else if (act === "open-welcome") {
      if (NB.tabs) NB.tabs.open("Welcome.md");
    }
  });

  /* External file change (watcher or poll). Refetch the file. If the user
   * has unsaved edits, prompt; if they say no, mark the tab as a conflict
   * and keep their version. */
  NB.evt.on("file:external-change", async ({ path, data }) => {
    const t = cache.get(path);
    if (!t) return;          // never opened -> the next activate will refetch
    let fresh = data;
    if (!fresh) {
      try { fresh = await NB.api.getFile(path); }
      catch (e) { return; } // file gone or unreadable; let the sidebar handle it
    }
    if (fresh.mtime != null) t.mtime = fresh.mtime;
    // A conditional-GET poll can race our own save: it may read the file
    // after the write but reach the client after the self-save window
    // (watcher.js) has expired. The bytes are then identical to what we
    // already saved, so reloading would only tear down the current
    // session. Treat it as the echo it is and reseed the mtime baseline.
    if (fresh.content === t.savedContent) {
      if (NB.watcher && fresh.mtime != null) {
        NB.watcher.noteOpened(path, fresh.mtime);
      }
      return;
    }
    // WYSIWYG mode owns the editable DOM and the edit bar. Update the
    // cache (so a later exit renders the fresh bytes) but skip
    // showViewer()/render() here: hybrid.js re-renders the
    // contenteditable in place, and showViewer() would hide the edit bar
    // under the still-active session.
    if (NB.hybrid && typeof NB.hybrid.isActive === "function" &&
        NB.hybrid.isActive() && path === active) {
      // A dirty WYSIWYG session owns the conflict prompt (hybrid.js asks
      // before reloading). Do not move the cache baseline under it: on
      // Cancel the user keeps a buffer built on the saved bytes, and the
      // next exit must not re-render the external content over it.
      if (NB.hybrid.isDirty && NB.hybrid.isDirty()) return;
      t.content = fresh.content;
      t.savedContent = fresh.content;
      return;
    }
    const wasActive = (active === path);
    // isOpen is active-session-only, which is exactly the "can the user see
    // this note?" test. A hidden session's dirty file must not raise a modal;
    // the conflict badge appears when the session is shown. Guarded for the
    // harness, where the event handler can be registered before tabs.js.
    const live = !NB.tabs || !NB.tabs.isOpen || NB.tabs.isOpen(path);
    if (viewer.isDirty(path)) {
      if (!live) {
        NB.evt.emit("viewer:conflict", { path, conflict: true });
        return;
      }
      const ok = confirm('"' + path + '" changed on disk.\n\n' +
        'Discard your unsaved edits and reload from disk?\n' +
        '(Cancel keeps your edits and marks the tab as a conflict.)');
      if (!ok) {
        NB.evt.emit("viewer:conflict", { path, conflict: true });
        return;
      }
    }
    t.content = fresh.content;
    t.savedContent = fresh.content;
    const wasEditing = t.editMode;
    if (wasActive && wasEditing) {
      // A source-edit session owns the edit bar. Reload the buffer in
      // place and stay in edit mode: showViewer() would hide the bar and
      // drop the user back to the preview. This also covers the watcher
      // catching a write (an AI apply, another agent) before its
      // ai:applied/self-save bookkeeping lands.
      if (NB.cmEditor && window.CM6 && t.content !== undefined) {
        try { NB.cmEditor.setValue(t.content); } catch (_) {}
      }
      if (showPreview) render(t.content);
      refreshTopbar();
    } else if (wasActive) {
      t.editMode = null;
      clearVimLayers();
      showPreview = true;  // reset for next edit session
      showViewer();
      render();
    } else {
      t.editMode = null;
    }
    refreshTopbar();
    NB.evt.emit("viewer:dirty-changed", { path, dirty: false });
    NB.evt.emit("viewer:conflict", { path, conflict: false });
  });

  /* One applier for a server-side write that handed the viewer fresh bytes:
   * the AI patch flow (ai:applied) and the Todos view state toggle
   * (todos:applied, docs/architecture/todo-markers.md §7.3). A clean note
   * updates its cache and live surface in place; with `guardDirty` a dirty
   * note keeps its buffer and goes through the normal external-change
   * conflict prompt instead of being overwritten. */
  function applyAppliedContent(path, data, opts) {
    const t = cache.get(path);
    if (!t) return;
    const guardDirty = !!(opts && opts.guardDirty);
    const hybridOn = NB.hybrid && typeof NB.hybrid.isActive === "function" &&
      NB.hybrid.isActive();
    if (guardDirty) {
      const dirty = viewer.isDirty(path) ||
        (path === active && hybridOn && NB.hybrid.isDirty &&
          NB.hybrid.isDirty());
      if (dirty) {
        NB.evt.emit("file:external-change", { path, data });
        return;
      }
    }
    if (NB.watcher) NB.watcher.noteSelfSave(path);
    if (!data) return;
    // A later write's response must never be replaced by an earlier one
    // that arrives out of order (two toggles in one note, or an AI patch
    // racing a toggle). mtime is the server's post-write stamp.
    if (typeof data.mtime === "number" && typeof t.mtime === "number" &&
        data.mtime < t.mtime) {
      return;
    }
    t.content = data.content;
    t.savedContent = data.content;
    t.mtime = data.mtime;
    if (NB.watcher) NB.watcher.noteOpened(path, data.mtime);
    const wasActive = (active === path);
    // An edit session owns the edit bar. Refreshing through the view-mode
    // path (showViewer + render) would hide the bar under the open editor
    // and drop the user back to the preview. Load the patched bytes into
    // the surface that is already open instead; its own change plumbing
    // refreshes the toolbar and the live preview.
    if (wasActive && t.editMode) {
      try { NB.cmEditor.setValue(data.content); } catch (_) {}
    } else if (wasActive && hybridOn) {
      if (NB.hybrid.refreshFromContent) {
        NB.hybrid.refreshFromContent(path, data.content);
      }
    } else if (wasActive) {
      showViewer();
      render();
    }
    NB.evt.emit("viewer:dirty-changed", { path, dirty: false });
  }

  /* AI proposal applied (ai.js wrote via POST /api/edit and the watcher
   * is about to fire file:external-change for the same path). Bypass the
   * "changed on disk" confirm -- the user just clicked Apply on this
   * very change. Fresh data arrives in the event payload. */
  NB.evt.on("ai:applied", ({ path, data }) => {
    applyAppliedContent(path, data, { guardDirty: false });
  });

  /* A todo toggle wrote the note through POST /api/todos/state and hands
   * the viewer the fresh bytes. A clean note refreshes in place; a dirty
   * one keeps the user's buffer and gets the normal conflict prompt. */
  NB.evt.on("todos:applied", ({ path, data }) => {
    applyAppliedContent(path, data, { guardDirty: true });
  });

  /* In-app link interception. A Markdown link like
   * `[b](notes/b.md#intro)` resolves to a same-origin <a> inside the
   * rendered viewer. Without interception, clicking it triggers a
   * full page navigation (slow, drops unsaved edits, resets scroll
   * position on the new file). With interception, the click is
   * routed through NB.app.openDeepLink -- the SPA stays mounted and
   * the target tab opens in place.
   *
   * An external http(s) link opens in a new tab instead, so the SPA
   * never navigates away from the note.
   *
   * For the back button, we also record the source position in a
   * module-local `navStack` (defined in the back-button section at
   * the bottom of this IIFE). Two entry shapes:
   *   cross-note  -- different file. pushNav({type:"cross-note",
   *                  fromFile, fromScroll}). The back button pops
   *                  and restores: activate the source tab + restore
   *                  its scroll.
   *   in-page     -- same file, a #anchor. pushNav({type:"in-page",
   *                  file, scroll}). Back restores the pre-click
   *                  scroll position.
   *
   * We don't use history.pushState for the in-app nav (the
   * popstate handler fires on the entry being *entered*, which is
   * the prior entry, not the one we're leaving -- the wrong place
   * to store source-side info). The navStack is the source of truth
   * for restore; the browser's popstate is just one signal that
   * pops from the stack. */
  viewerContentEl.addEventListener("click", (e) => {
    const a = e.target.closest && e.target.closest("a[href]");
    if (!a) return;
    // Respect modifier keys + non-primary buttons: the user's intent
    // (open in new tab, etc.) goes through the browser's default.
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (e.button !== 0) return;
    // Wikilink: [[Target]] rendered as <a data-wikilink>. Resolve the
    // target against the current note + tree and route through the same
    // in-app navigation as a cross-note link (push a navStack entry so
    // back can return, then openDeepLink).
    if (a.getAttribute("data-wikilink") === "1") {
      e.preventDefault();
      const resolved = resolveWikilink(a.getAttribute("href") || "");
      if (!resolved) return; // unresolvable -> nothing to do
      const currentPath = (NB.viewer.getPath() || "").replace(/^\/+/, "");
      const fromFile = currentPath || null;
      const fromScroll = viewerScrollEl.scrollTop;
      pushNav({ type: "cross-note", fromFile, fromScroll });
      NB.app.openDeepLink({ file: resolved.path, heading: resolved.heading });
      return;
    }
    // new URL(broken) throws -- bail on bad input.
    let url;
    try { url = new URL(a.getAttribute("href"), window.location.href); }
    catch (_) { return; }
    // External web link: open a new tab instead of navigating the SPA
    // away from the note. Other schemes (mailto:, etc.) keep the
    // browser default.
    if (url.protocol === "http:" || url.protocol === "https:") {
      if (url.origin !== window.location.origin) {
        e.preventDefault();
        window.open(url.href, "_blank", "noopener,noreferrer");
        return;
      }
    } else {
      return;
    }
    // The boot path replaces the URL with `/`, so the current "active
    // note" for routing purposes is NB.viewer.getPath() (the file
    // actually shown in the viewer), not window.location.pathname
    // (which is always `/` after the first replaceState).
    const currentPath = (NB.viewer.getPath() || "").replace(/^\/+/, "");
    let linkPath = url.pathname.replace(/^\/+/, "");
    // A relative Markdown link is written relative to the note that
    // holds it: [b](b.md) in notes/a.md means notes/b.md, matching the
    // graph rule (_normalise_link in app.py). The page URL is always
    // "/", so the URL constructor cannot do this for us. Only rewrite
    // when the target is a known note; anything else (an attachment, a
    // path outside the notebook) keeps the browser-resolved path.
    const rawHref = a.getAttribute("href") || "";
    const isRelative = rawHref !== "" && !rawHref.startsWith("/")
      && !rawHref.startsWith("#") && !/^[a-z][a-z0-9+.-]*:/i.test(rawHref);
    if (isRelative && currentPath) {
      let target = rawHref.split("#")[0];
      try { target = decodeURIComponent(target); } catch (_) { /* keep raw */ }
      const fromNote = resolveNoteTarget(target, currentPath);
      if (fromNote) linkPath = fromNote;
    }
    // In-page anchor: a same-file link with a #fragment. The href
    // may be a bare "#slug" (resolves to pathname = "/" via the URL
    // constructor) or "./#slug" (also resolves to the current
    // pathname). Both should hit this branch when we're viewing
    // currentPath. Detecting by the resolved pathname matching the
    // active note (since window.location.pathname is always `/` after
    // the boot replaceState, we can't compare against that).
    if (url.hash && (linkPath === "" || linkPath === currentPath) && currentPath) {
      // Same-file in-page anchor. We own the scroll so we can also
      // record a navStack entry the back button can pop.
      e.preventDefault();
      const preScroll = viewerScrollEl.scrollTop;
      const slug = decodeURIComponent(url.hash.replace(/^#/, ""));
      pushNav({ type: "in-page", file: currentPath, scroll: preScroll });
      if (NB.mobile && NB.mobile.noteInPage) NB.mobile.noteInPage(currentPath);
      NB.viewer.scrollToHeading(slug);
      return;
    }
    if (linkPath === currentPath) {
      // A link to the note that is already open: an explicit notebook
      // path (`[self](notes/a.md)`, `[self](/notes/a.md)`) or a relative
      // href the rewrite above resolved to the current note. A reload
      // would only drop unsaved edits, so swallow the click.
      e.preventDefault();
      return;
    }
    // Cross-note deep link: prevent the full navigation, push a
    // navStack entry capturing where we are (so back can return),
    // then route through openDeepLink. `linkPath` is the notebook path
    // the relative-href rewrite above settled on (the raw href resolved
    // against "/" would lose the current note's folder).
    e.preventDefault();
    const heading = url.hash ? decodeURIComponent(url.hash.replace(/^#/, "")) : null;
    const fromFile = currentPath || null;
    const fromScroll = viewerScrollEl.scrollTop;
    pushNav({ type: "cross-note", fromFile, fromScroll });
    NB.app.openDeepLink({ file: linkPath, heading });
  });

  /* `pushNav` is defined at the bottom of this IIFE -- it appends to
   * the navStack and updates the back button's disabled state. The
   * handler above calls it as a forward declaration; function
   * declarations are hoisted within the IIFE, so the forward
   * reference resolves at call time. */

  NB.viewer = viewer;

  /* Auto-exit idle timer wiring. Any input restarts the countdown; a save
   * (clean dirty-changed) arms it, a dirty change clears it, and entering or
   * leaving WYSIWYG starts or stops it. config:changed re-arms so a setting
   * change applies without a reload. */
  for (const type of IDLE_EXIT_ACTIVITY_EVENTS) {
    document.addEventListener(type, armIdleExit, { passive: true, capture: true });
  }
  NB.evt.on("viewer:dirty-changed", (evt) => {
    if (evt && evt.path === active) armIdleExit();
    refreshTopbar();
  });
  NB.evt.on("hybrid:entered", () => { armIdleExit(); refreshTopbar(); });
  NB.evt.on("hybrid:exited", () => { cancelIdleExit(); refreshTopbar(); });
  NB.evt.on("config:changed", () => { armIdleExit(); refreshTopbar(); });
  NB.evt.on("file:open", refreshTopbar);
  NB.evt.on("tabs:changed", refreshTopbar);
  NB.evt.on("auth:status", refreshTopbar);
  // A lock wipes the shell, so a body only a prefetch warmed must not stay in
  // memory: no tab owns it, and the tab model is cleared by the same event.
  NB.evt.on("auth:locked", () => {
    clearSourceMode();
    refreshTopbar();
    for (const path of prefetchedOnly) cache.delete(path);
    prefetchedOnly.clear();
  });
  // Seed the button (hidden until a writable note is active and auth answers).
  refreshTopbar();

  /* --- keyboard scrolling ------------------------------------------- */
  /* Arrow Up/Down and Page Up/Down scroll the markdown content when the
   * viewer is visible and the user isn't typing in a field. This is the
   * natural "read the note" scroll: the browser's default for these keys
   * scrolls the whole page, but the app's content lives in an inner
   * scroller (#viewer-content), so we route the keys to it. We yield
   * when an input/textarea has focus (typing), when the editor is up
   * (CM owns the keys), or when a special tab (graph/search) is active.
   * VIM mode's shell keymap already handles arrows in edit mode; this
   * handler only fires in preview. */
  const SCROLL_LINE = 48;   // px per Arrow Up/Down press
  function scrollViewerBy(dy) {
    if (!viewerContentEl) return;
    cancelReadPosRestore();
    viewerScrollEl.scrollTop += dy;
  }
  function viewerScrollTargetHasFocus() {
    const a = document.activeElement;
    if (!a || a === document.body) return false;
    if (a.isContentEditable) return true;
    // The hybrid debug pane is a read-only scroll region: it owns the
    // arrow/Page keys, not the note (docs/ui/hybrid-markdown-debug-pane.md).
    if (a.closest && a.closest("#hybrid-debug-pane")) return true;
    const tag = a.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
  }
  function viewerIsScrollable() {
    // The viewer must be the visible content: a file is active, the
    // viewer shell is shown, and we're not in edit mode (cm-host up)
    // or on a special tab.
    if (!active) return false;
    if (viewerEl.hidden) return false;
    if (cmHostEl && !cmHostEl.hidden) return false;
    return true;
  }
  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (viewerScrollTargetHasFocus()) return;
    if (!viewerIsScrollable()) return;
    let dy = 0;
    if (e.key === "ArrowUp") dy = -SCROLL_LINE;
    else if (e.key === "ArrowDown") dy = SCROLL_LINE;
    else if (e.key === "PageUp") dy = -(viewerScrollEl.clientHeight || 0);
    else if (e.key === "PageDown") dy = (viewerScrollEl.clientHeight || 0);
    else return;
    e.preventDefault();
    scrollViewerBy(dy);
  });

  // Register the [[wikilink]] marked extension once at module load so
  // every render (viewer + hybrid) tokenises [[...]] into in-app links.
  registerWikilinkExtension();
  // Register the inline todo marker extension beside it.
  registerTodoExtension();

  /* --- back button + navStack popstate handler --------------------- */
  /* The back button (#back-btn) in the topbar pops the top of
   * navStack and applies it. The popstate handler does the same
   * (popping the stack) when the browser fires back, so Alt+Left /
   * browser back button / history.back() all reach the same code
   * path.
   *
   * navStack is the source of truth for restoration; the browser's
   * history is just a back-signal. We don't push to history from the
   * in-app link click handler because (a) the boot path's
   * replaceState leaves a state-less entry at the bottom of the
   * stack and (b) popstate fires on the entry being entered (the
   * prior entry), not the one we're leaving. The cleanest separation
   * is a local stack: every in-app nav pushes a restore recipe;
   * back pops it. The boot path leaves navStack empty so canGoBack
   * is false until the first push. */
  const navStack = [];
  const backBtn = document.getElementById("back-btn");
  function setHasNavHistory(has) {
    if (backBtn) backBtn.disabled = !has;
  }
  function pushNav(entry) {
    navStack.push(entry);
    if (navStack.length > 100) navStack.shift();   // hard cap
    clearRedo();
    setHasNavHistory(true);
  }
  function popNav() {
    const e = navStack.pop();
    setHasNavHistory(navStack.length > 0);
    return e;
  }

  async function applyNavEntry(entry) {
    if (!entry) return;
    // The history entry wins over the tab's stored offset. Cancelled again
    // inside the frame below, because activate() starts a fresh restore.
    cancelReadPosRestore();
    if (entry.type === "cross-note") {
      if (!entry.fromFile) return;
      try {
        if (NB.tabs.isOpen(entry.fromFile)) {
          await NB.tabs.activate(entry.fromFile);
        } else {
          await NB.tabs.open(entry.fromFile);
        }
        // requestAnimationFrame waits one frame for the render
        // (activate -> viewer.activate -> render) to settle; setting
        // scrollTop before then would race the layout.
        requestAnimationFrame(() => {
          cancelReadPosRestore();
          viewerScrollEl.scrollTop = entry.fromScroll || 0;
        });
      } catch (err) {
        console.warn("back cross-note restore failed", err);
      }
    } else if (entry.type === "in-page") {
      // Same file -- just restore the scroll. No tab swap.
      requestAnimationFrame(() => {
        cancelReadPosRestore();
        viewerScrollEl.scrollTop = entry.scroll || 0;
      });
    }
  }

  if (backBtn) {
    backBtn.addEventListener("click", () => {
      if (NB.mobile && NB.mobile.isOn && NB.mobile.isOn() &&
          NB.mobile.back) {
        NB.mobile.back();
        return;
      }
      goBack();
    });
  }

  // The brand doubles as the manual reload control (the reload button was
  // removed to declutter the top bar).
  const brandBtn = document.getElementById("brand");
  if (brandBtn) {
    brandBtn.addEventListener("click", () => NB.viewer.reload());
  }

  // A redo stack: H/L in vim navigate in-app history back/forward.
  // We track a separate stack so "L" (forward) replays the entries
  // we just popped. Cleared on every push (forward invalidates).
  const redoStack = [];
  function clearRedo() { redoStack.length = 0; }

  // Public nav API (used by vimnav.js for H/L).
  async function goBack() {
    if (navStack.length === 0) return false;
    const entry = popNav();
    // Remember where we are *now* (the destination of the back is
    // entry.fromFile, so by symmetry the destination of a future
    // forward is the file we're leaving from). Capture it on the
    // entry before mirroring it onto the redo stack.
    const curFile = (NB.viewer.getPath() || "").replace(/^\/+/, "") || null;
    const curScroll = viewerScrollEl.scrollTop;
    entry._forwardTarget = { file: curFile, scroll: curScroll };
    // Mirror onto the redo stack so goForward can re-apply it.
    redoStack.push(entry);
    await applyNavEntry(entry);
    // Update the forward button if there is one (currently there
    // isn't, but the symmetry is here for vimnav's H/L).
    return true;
  }
  async function goForward() {
    if (redoStack.length === 0) return false;
    const entry = redoStack.pop();
    // Re-push onto the back stack so the user can undo a forward.
    navStack.push(entry);
    setHasNavHistory(true);
    // If this entry was a cross-note back, the forward target is the
    // file we left from at goBack time (stored in _forwardTarget).
    // applyNavEntry handles the cross-note case using that field.
    if (entry._forwardTarget) {
      await applyForwardTarget(entry);
    } else {
      await applyNavEntry(entry);
    }
    return true;
  }
  async function applyForwardTarget(entry) {
    const t = entry._forwardTarget;
    if (!t || !t.file) return;
    cancelReadPosRestore();
    try {
      if (NB.tabs.isOpen(t.file)) {
        await NB.tabs.activate(t.file);
      } else {
        await NB.tabs.open(t.file);
      }
      requestAnimationFrame(() => {
        cancelReadPosRestore();
        viewerScrollEl.scrollTop = t.scroll || 0;
      });
    } catch (err) {
      console.warn("forward cross-note restore failed", err);
    }
  }

  // Browser back (Alt+Left, history.back(), swipe). The browser
  // changes history.state; we treat that as a back signal and pop
  // our stack. If the stack is empty (e.g. browser back after a
  // reload that started with a clean state), this listener is a
  // no-op and the browser handles the nav as it normally would.
  window.addEventListener("popstate", () => {
    // Phone mode owns history layering in mobile.js (drawer/sheet first,
    // then viewer.goBack); this handler must not double-pop navStack.
    if (NB.mobile && NB.mobile.isOn && NB.mobile.isOn()) return;
    if (navStack.length === 0) return;
    const entry = popNav();
    applyNavEntry(entry);
  });
})();