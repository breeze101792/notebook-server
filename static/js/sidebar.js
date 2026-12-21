/* sidebar.js -- left file tree + context-menu file operations
 * (open, new file, new folder, rename/move, copy, delete).
 * Bookmark state and UI live in bookmarks.js (NB.bookmarks); this module
 * keeps only the tree's inline ⭐ and reads NB.bookmarks for its state.
 */
(function () {
  "use strict";
  window.NB = window.NB || {};

  const treeEl = document.getElementById("file-tree");
  if (treeEl) {
    treeEl.setAttribute("role", "tree");
    treeEl.setAttribute("aria-label", "Files");
    treeEl.setAttribute("aria-multiselectable", "true");
  }
  const sidebarEl = document.getElementById("sidebar");
  const SVG_NS = "http://www.w3.org/2000/svg";
  // Tree icons are inline SVGs referencing the hidden <symbol> sprite in
  // index.html (id "nb-icon-<name>"). Inline SVG renders in colour on every
  // platform and does not depend on a colour-emoji font being installed.
  const DIR_ICON = "folder";
  const DIR_ICON_OPEN = "folder-open";
  const FILE_ICON = "file";
  const PIN_ICON = "pin";
  const STAR_ON = "nb-icon-star";
  const STAR_OFF = "nb-icon-star-outline";
  // Tri-state top section in the Explorer view: Pinned folders, inline
  // Bookmarks, or nothing. Persisted as cfg.explorerTop.
  const EXPLORER_TOP_LABELS = {
    pinned: { icon: "nb-icon-pin", current: "Pinned folders", next: "Bookmarks" },
    bookmarks: { icon: "nb-icon-bookmark", current: "Bookmarks", next: "None" },
    none: { icon: "nb-icon-section-none", current: "None", next: "Pinned folders" },
  };
  const EXPLORER_TOP_MODES = Object.keys(EXPLORER_TOP_LABELS);
  const EXPLORER_TOP_DEFAULT = "pinned";
  // Well-known note names get a distinct icon. Keyed by the basename stem
  // (extension stripped, lowercased); any other file falls back to
  // FILE_ICON.
  const FILE_ICON_MAP = {
    readme: "readme",
    claude: "claude",
    agents: "claude",
    gemini: "claude",
    copilot: "claude",
    instructions: "claude",
    license: "license",
    licence: "license",
    copying: "license",
    roadmap: "roadmap",
  };

  const collapsed = new Set();      // collapsed dir paths (relative)
  // Pinned folders: an ordered list of folder paths pinned to the top of
  // the Explorer view. Each pin expands in place to show its subtree,
  // independently of the main tree (pinExpanded is a separate set). Source
  // of truth on disk is config.json (pinnedFolders); this is the in-memory
  // view.
  let pinnedFolders = [];
  // Folder paths expanded inside the Pinned section. Deliberately NOT the
  // main tree's `collapsed` set -- the Pinned area's expand state is its
  // own concern and must never affect the tree.
  const pinExpanded = new Set();
  // The pin row being dragged (only one at a time). Module scope so the
  // list-level dragover handler sees it without a closure.
  let draggingPin = null;
  // Top-header manual reload button. A user-driven refresh bypasses the
  // watcher's cheap JSON compare so the button always re-fetches.
  const refreshBtn = document.getElementById("sidebar-refresh");
  // menu.js creates the singleton at load, before this module: cache it so
  // a note element carrying the same id cannot shadow it later.
  const menuEl = document.getElementById("nb-menu");
  // The Pinned section host, above the tree. Built by renderPins().
  const pinsEl = document.getElementById("pinned-folders");
  // The tri-state top-section toggle in the Explorer header. (The inline
  // bookmark host next to #pinned-folders is owned by bookmarks.js.)
  const explorerTopBtn = document.getElementById("explorer-top-toggle");
  // The Pinned folder view mounted lazily by activity.js, plus its
  // scrolling list. Both are null until the view is first activated.
  let pinnedViewEl = null;
  let pinnedViewListEl = null;
  // Set of containers whose pin drag handlers are already wired, so a
  // remount never adds duplicate listeners.
  const pinDnDWired = new WeakSet();
  let explorerTop = EXPLORER_TOP_DEFAULT;
  let selectedPath = null;
  // Multi-selection of tree rows (main tree only, never the Pinned
  // section). selectionAnchor is the last plain/ctrl-clicked row and
  // anchors Shift+click ranges. draggingNodes is the set currently being
  // dragged -- one entry normally, the whole top-level selection for a
  // multi-item drag.
  const selectedPaths = new Set();
  let selectionAnchor = null;
  let draggingNodes = [];

  function isPhone() {
    return !!(window.NB && NB.mobile && NB.mobile.isOn && NB.mobile.isOn());
  }

  /* --- render -------------------------------------------------------- */
  function render(tree) {
    treeEl.innerHTML = "";
    if (!tree.length) {
      const empty = document.createElement("div");
      empty.className = "tree-empty";
      empty.textContent = isPhone() ? "No files yet." : "No files yet. Right-click here to create one.";
      treeEl.appendChild(empty);
      treeEl.appendChild(buildNewRow());
      return;
    }
    tree.forEach((node, i) => {
      treeEl.appendChild(renderNode(node, i === tree.length - 1, [], true));
    });
    treeEl.appendChild(buildNewRow());
  }

  /* Build the leading "tree-command" guide for a row: one 18px cell per
   * ancestor level (drawing a vertical pipe when that level keeps
   * branching below) plus one last cell with the row's own corner
   * ("├──" branch / "└── end). The verticals are CSS-drawn 1px lines
   * that overlap rows' padding, so consecutive rows read as one
   * unbroken stroke (text glyphs like │ leave a gap between them).
   * ancestors[] holds one boolean per ancestor level, set true when the
   * pipe must continue past this row. Shared by the main tree and the
   * Pinned section so both read identically. */
  function renderGuide(ancestors, isLast, isRoot) {
    const guide = document.createElement("span");
    guide.className = "tree-guide";
    for (const pipe of ancestors) {
      const cell = document.createElement("span");
      cell.className = "tcell" + (pipe ? " vert" : "");
      guide.appendChild(cell);
    }
    // Root-level rows are flat -- no corner cell, no branch above them.
    if (!isRoot) {
      const corner = document.createElement("span");
      corner.className = "tcell" + (isLast ? " cnr-last" : " cnr");
      guide.appendChild(corner);
    }
    return guide;
  }

  function renderNode(node, isLast, ancestors, isRoot) {
    const wrap = document.createElement("div");
    const row = document.createElement("div");
    row.className = "tree-row";
    row.dataset.path = node.path;
    row.draggable = !isPhone();
    row.setAttribute("role", "treeitem");
    row.setAttribute("aria-level", String(isRoot ? 1 : ancestors.length + 2));
    if (node.type === "dir") {
      row.setAttribute("aria-expanded", String(!collapsed.has(node.path)));
    }
    if (selectedPaths.has(node.path) || node.path === selectedPath) {
      row.setAttribute("aria-selected", "true");
    } else {
      row.setAttribute("aria-selected", "false");
    }
    if (selectedPaths.has(node.path)) row.classList.add("multi-selected");
    row.appendChild(renderGuide(ancestors, isLast, isRoot));
    // Phone-only row action button (CSS-hidden on desktop). It reuses the
    // shared menu module; stopPropagation + preventDefault keeps the row's
    // own open/toggle click and drag from firing.
    function appendMore() {
      const more = document.createElement("button");
      more.type = "button";
      more.className = "tree-more";
      more.textContent = "\u22EF";
      more.title = node.name + " actions";
      more.setAttribute("aria-label", node.name + " actions");
      more.addEventListener("click", (e) => {
        e.stopPropagation();
        e.preventDefault();
        openRowMenu(more, node);
      });
      more.addEventListener("mousedown", (e) => e.stopPropagation());
      more.addEventListener("dragstart", (e) => e.preventDefault());
      row.appendChild(more);
    }
    if (node.type === "dir") {
      const isCollapsed = collapsed.has(node.path);
      if (isCollapsed) row.classList.add("collapsed");
      const icon = iconEl(isCollapsed ? DIR_ICON : DIR_ICON_OPEN);
      const name = document.createElement("span");
      name.className = "tree-name";
      name.textContent = node.name;
      // Inline pin toggle, mirroring the file row's ⭐. Hidden by default
      // (CSS); shown on row hover, always shown (lit) when the folder is
      // pinned. Click toggles the pin and stops propagation so the row's
      // own expand/collapse click doesn't also fire.
      const isPinned = hasPin(node.path);
      const pin = document.createElement("span");
      pin.className = "tree-pin" + (isPinned ? " is-pinned" : "");
      pin.title = isPinned ? "Unpin folder" : "Pin folder";
      pin.appendChild(iconEl(PIN_ICON));
      pin.addEventListener("click", (e) => {
        e.stopPropagation();
        togglePin(node.path);
      });
      pin.addEventListener("mousedown", (e) => e.stopPropagation());
      pin.addEventListener("dragstart", (e) => e.preventDefault());
      row.append(icon, name, pin);
      appendMore();
      row.addEventListener("click", (e) => handleRowClick(e, node));
      row.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        if (isPhone()) return;   // the phone uses the … button only
        openMenu(e, node);
      });
      wrap.appendChild(row);
      const childWrap = document.createElement("div");
      childWrap.className = "tree-children";
      if (node.children) {
        // Root rows are flat, so they contribute no ancestor column --
        // their children start at their own corner. Every deeper level
        // adds one pipe cell that tracks whether the branch continues.
        const childAncestors = isRoot ? [] : ancestors.concat(!isLast);
        node.children.forEach((c, i) => {
          childWrap.appendChild(renderNode(c, i === node.children.length - 1, childAncestors, false));
        });
      }
      wrap.appendChild(childWrap);
      if (isCollapsed) childWrap.style.display = "none";
    } else {
      const icon = iconEl(fileIconId(node.name));
      const name = document.createElement("span");
      name.className = "tree-name";
      name.textContent = node.name;
      // Inline ⭐ toggle. Hidden by default (CSS); shown on row hover, and
      // always shown (in the "is-bookmarked" color) when the file is
      // already pinned. Click toggles bookmark state and updates both the
      // list and the tree row's class. Click handler stops propagation
      // so the row's own openFile click doesn't also fire.
      const pinned = NB.bookmarks && NB.bookmarks.has(node.path);
      const star = document.createElement("span");
      star.className = "tree-star" + (pinned ? " is-bookmarked" : "");
      star.innerHTML = '<svg class="icon" aria-hidden="true" focusable="false"><use href="#' + (pinned ? STAR_ON : STAR_OFF) + '"/></svg>';
      star.title = pinned ? "Remove bookmark" : "Add bookmark";
      star.addEventListener("click", (e) => {
        e.stopPropagation();
        if (NB.bookmarks) NB.bookmarks.toggle(node.path);
      });
      star.addEventListener("mousedown", (e) => e.stopPropagation());
      star.addEventListener("dragstart", (e) => e.preventDefault());
      row.append(icon, name, star);
      appendMore();
      if (node.path === selectedPath) row.classList.add("selected");
      row.addEventListener("click", (e) => handleRowClick(e, node));
      row.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        if (isPhone()) return;
        openMenu(e, node);
      });
      wrap.appendChild(row);
    }
    return wrap;
  }

  function toggleDir(node) {
    if (collapsed.has(node.path)) {
      collapsed.delete(node.path);
      // Expanding a folder shows just one level down; everything beneath
      // the newly-revealed subfolders stays closed, so the tree looks fresh
      // instead of replaying whatever sub-state lingered before the parent
      // was collapsed.
      collapseUnder(node);
    } else {
      collapsed.add(node.path);
      // Closing a folder also closes every subfolder underneath it.
      collapseUnder(node);
    }
    refresh();
  }

  /* Collapse all subfolders nested under `node` (recursively). */
  function collapseUnder(node) {
    if (!node.children) return;
    for (const c of node.children) {
      if (c.type !== "dir") continue;
      collapsed.add(c.path);
      collapseUnder(c);
    }
  }

  /* Collapse every folder in the tree. Backs the "Collapse all folders"
   * context-menu item; reuses the same `collapsed` set that manual
   * toggles populate, so a later refresh() keeps the tree collapsed. */
  function collapseAll() {
    markAllCollapsed(treeCache);
    render(treeCache);
  }

  /* Add every folder in `nodes` to the `collapsed` set (recursive). */
  function markAllCollapsed(nodes) {
    for (const n of nodes || []) {
      if (n.type === "dir") {
        collapsed.add(n.path);
        markAllCollapsed(n.children);
      }
    }
  }

  /* True when the tree contains at least one folder (root-level or
   * nested) -- gates the "Collapse all folders" menu item so the
   * no-op action doesn't show on a file-only / empty tree. */
  function treeHasDir(tree) {
    for (const n of tree) {
      if (n.type === "dir") return true;
      if (n.children && treeHasDir(n.children)) return true;
    }
    return false;
  }

  /* Keep a single tree row's star class in sync without a full re-render.
   * The bookmarks module fires bookmarks:changed from toggle(); this
   * redraws one row's star rather than re-walking the whole tree. */
  function updateTreeStar(path) {
    const row = treeEl.querySelector(
      '.tree-row[data-path="' + cssEscape(path) + '"]');
    if (!row) return;
    const star = row.querySelector(".tree-star");
    if (!star) return;
    const isOn = NB.bookmarks && NB.bookmarks.has(path);
    star.innerHTML = '<svg class="icon" aria-hidden="true" focusable="false"><use href="#' + (isOn ? STAR_ON : STAR_OFF) + '"/></svg>';
    star.title = isOn ? "Remove bookmark" : "Add bookmark";
    star.classList.toggle("is-bookmarked", isOn);
  }

  /* Keep a single folder row's pin indicator in sync without a full
   * re-render (mirrors updateTreeStar). The pin span's state is the
   * .is-pinned class plus its title -- no text swap is needed. */
  function updateTreePin(path) {
    const row = treeEl.querySelector(
      '.tree-row[data-path="' + cssEscape(path) + '"]');
    if (!row) return;
    const pin = row.querySelector(".tree-pin");
    if (!pin) return;
    const isOn = hasPin(path);
    pin.title = isOn ? "Unpin folder" : "Pin folder";
    pin.classList.toggle("is-pinned", isOn);
  }

  /* --- multi-selection ------------------------------------------------ */
  /* Repaint the .multi-selected class on every visible row from the set.
   * Selection changes never re-render the tree; renderNode reads the same
   * set so a full render (refresh) reproduces the state. */
  function syncSelectionClasses() {
    treeEl.querySelectorAll(".tree-row").forEach((row) => {
      row.classList.toggle("multi-selected", selectedPaths.has(row.dataset.path));
    });
  }

  /* Drop the multi-selection but keep the range anchor (a plain click
   * keeps the row as the anchor for a following Shift+click). */
  function clearMultiSelection() {
    if (!selectedPaths.size) return;
    selectedPaths.clear();
    syncSelectionClasses();
  }

  /* Drop the multi-selection and the anchor (empty-area click, Esc). */
  function clearSelection() {
    selectedPaths.clear();
    selectionAnchor = null;
    syncSelectionClasses();
  }

  function toggleSelection(path) {
    if (selectedPaths.has(path)) selectedPaths.delete(path);
    else selectedPaths.add(path);
    selectionAnchor = path;
    syncSelectionClasses();
  }

  /* Visible tree rows in DOM order. A collapsed folder keeps its subtree in
   * the DOM; renderNode hides it with an inline display:none on its
   * .tree-children wrapper. */
  function visibleTreeRows() {
    return Array.from(treeEl.querySelectorAll(".tree-row")).filter((row) => {
      for (let el = row.parentElement; el && el !== treeEl; el = el.parentElement) {
        if (el.classList.contains("tree-children") && el.style.display === "none") {
          return false;
        }
      }
      return true;
    });
  }

  /* Replace the selection with the inclusive range of visible rows between
   * the anchor and `path`, in DOM order. Missing anchor or row falls back to
   * the ctrl-click behavior. */
  function selectRangeTo(path) {
    const rows = visibleTreeRows();
    const anchorIdx = rows.findIndex(r => r.dataset.path === selectionAnchor);
    const clickedIdx = rows.findIndex(r => r.dataset.path === path);
    if (anchorIdx < 0 || clickedIdx < 0) {
      toggleSelection(path);
      return;
    }
    selectedPaths.clear();
    const start = Math.min(anchorIdx, clickedIdx);
    const end = Math.max(anchorIdx, clickedIdx);
    for (let i = start; i <= end; i++) selectedPaths.add(rows[i].dataset.path);
    syncSelectionClasses();
  }

  function handleRowClick(e, node) {
    // The phone shell has no multi-selection; taps stay plain clicks.
    if (!isPhone() && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      toggleSelection(node.path);
      return;
    }
    if (!isPhone() && e.shiftKey) {
      e.preventDefault();
      // No anchor yet: Shift behaves like a plain ctrl-click.
      if (selectionAnchor) selectRangeTo(node.path);
      else toggleSelection(node.path);
      return;
    }
    // Plain click: normal open/toggle, and it starts a fresh selection
    // anchored on this row.
    clearMultiSelection();
    selectionAnchor = node.path;
    if (node.type === "dir") toggleDir(node);
    else openFile(node.path);
  }

  /* Keep only paths whose ancestor isn't also selected, so a folder and a
   * child inside it move once (as the folder). */
  function topLevelSelectedPaths(paths) {
    return paths.filter(p => !paths.some(q => q !== p && isAncestorOrSelf(q, p)));
  }

  function setSelected(path) {
    selectedPath = path;
    // The active-file highlight and a multi-selection must not compete.
    clearMultiSelection();
    // The newly active note is the natural next Shift+click anchor.
    selectionAnchor = path;
    treeEl.querySelectorAll(".tree-row.selected")
      .forEach(r => r.classList.remove("selected"));
    const row = treeEl.querySelector('.tree-row[data-path="' +
      cssEscape(path) + '"]');
    if (row) row.classList.add("selected");
    syncTreeAria();
  }

  /* Keep one roving Tab stop in the tree and mirror the active row. */
  function syncTreeAria() {
    if (!treeEl) return;
    const rows = Array.from(treeEl.querySelectorAll(".tree-row"));
    rows.forEach((r) => {
      r.setAttribute("aria-selected",
        String(r.classList.contains("selected") || r.classList.contains("multi-selected")));
    });
    if (!rows.length) return;
    const target = rows.find((r) => r.dataset.path === selectedPath) || rows[0];
    rows.forEach((r) => { r.tabIndex = r === target ? 0 : -1; });
  }

  // Clicking the empty tree area (not a row or its guide) drops the
  // selection. Esc does the same without disturbing menu.js's own handler.
  treeEl.addEventListener("click", (e) => {
    if (e.target.closest && e.target.closest(".tree-row")) return;
    clearSelection();
  });
  // Capture phase: run before menu.js's bubble-phase Esc handler closes the
  // menu, so the gate below still sees it open.
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !selectedPaths.size) return;
    // Esc while the context menu is open dismisses the menu only; menu.js
    // handles that, and the selection must survive.
    if (menuEl && !menuEl.hidden) return;
    // A text context owns Esc (caret/selection); never drop the tree
    // selection from inside an input or editor.
    if (e.target.closest &&
        e.target.closest("input, textarea, [contenteditable]")) return;
    clearSelection();
  }, true);

  /* --- pinned folders ------------------------------------------------- */
  /* The Pinned section sits above the tree inside the Explorer view. A
   * pinned folder is a folder path; clicking its row expands it in place
   * to show its subtree (and collapses it again), independently of the
   * main tree. State is persisted as cfg.pinnedFolders (see app.js). */
  function setPinnedFolders(list) {
    pinnedFolders = Array.isArray(list) ? list.slice() : [];
    renderPins();
  }

  function getPinnedFolders() { return pinnedFolders.slice(); }

  function hasPin(path) { return pinnedFolders.includes(path); }

  /* Drop any pinExpanded entry that is no longer a pinned folder or a
   * descendant of one (a removed pin, or a folder moved away). */
  function prunePinExpanded() {
    for (const p of [...pinExpanded]) {
      if (!pinnedFolders.some(pin => p === pin || p.startsWith(pin + "/"))) {
        pinExpanded.delete(p);
      }
    }
  }

  /* Add or remove a folder pin. The mutation -- render pins + persist --
   * stays in one place so the tree's inline pin, the context menu, the
   * pin-row menu, and prune are all consistent. The main tree is updated
   * in place (updateTreePin), never re-rendered. */
  function togglePin(path) {
    if (!path) return;
    const i = pinnedFolders.indexOf(path);
    if (i >= 0) {
      pinnedFolders.splice(i, 1);
      pinExpanded.delete(path);
    } else {
      pinnedFolders.push(path);
    }
    prunePinExpanded();
    renderPins();
    updateTreePin(path);
    persistPins();
  }

  function persistPins() {
    if (NB.app && NB.app.setPinnedFolders) NB.app.setPinnedFolders(getPinnedFolders());
  }

  /* --- tri-state top section ----------------------------------------- */
  /* The Explorer header's toggle cycles Pinned folders -> Bookmarks ->
   * None. The mode is validated here so a hand-edited config.json can
   * never leave the panel in an unknown state. */
  function normalizeExplorerTop(mode) {
    return EXPLORER_TOP_MODES.includes(mode) ? mode : EXPLORER_TOP_DEFAULT;
  }

  /* Config-load path: set the mode without persisting (app.js owns the
   * loaded value and calls this from applyConfig). */
  function setExplorerTop(mode) {
    explorerTop = normalizeExplorerTop(mode);
    applyExplorerTop();
  }

  function getExplorerTop() { return explorerTop; }

  function nextExplorerTop(mode) {
    if (mode === "pinned") return "bookmarks";
    if (mode === "bookmarks") return "none";
    return "pinned";
  }

  function updateTopToggle() {
    if (!explorerTopBtn) return;
    const info = EXPLORER_TOP_LABELS[explorerTop];
    explorerTopBtn.dataset.mode = explorerTop;
    explorerTopBtn.innerHTML = '<svg class="icon" aria-hidden="true" focusable="false"><use href="#' +
      info.icon + '"/></svg>';
    explorerTopBtn.title =
      "Top section: " + info.current + ". Click to show " + info.next + ".";
    explorerTopBtn.setAttribute("aria-label", explorerTopBtn.title);
  }

  function applyExplorerTop() {
    updateTopToggle();
    renderPinsInline();
    // Tell bookmarks.js whether its inline section is the active one; it
    // keeps the host hidden when the list itself is empty.
    if (NB.bookmarks && NB.bookmarks.setExplorerVisible) {
      NB.bookmarks.setExplorerVisible(explorerTop === "bookmarks");
    }
  }

  /* Rebuild both Pinned surfaces from scratch. Call this after every pin
   * mutation so the inline Explorer section and the activity-bar view
   * never drift apart. */
  function renderPins() {
    renderPinsInline();
    renderPinnedView();
  }

  /* Inline section: hidden unless the top section is "pinned" and there
   * is at least one pin. A header row ("Pinned") is followed by one
   * expandable row per pin, each showing its subtree when expanded. */
  function renderPinsInline() {
    if (!pinsEl) return;
    pinsEl.innerHTML = "";
    const visible = explorerTop === "pinned" && pinnedFolders.length > 0;
    pinsEl.hidden = !visible;
    if (!visible) return;
    const header = document.createElement("div");
    header.className = "pinned-header";
    const title = document.createElement("span");
    title.className = "pinned-title";
    title.textContent = "Pinned";
    header.appendChild(title);
    pinsEl.appendChild(header);
    appendPinRows(pinsEl, sidebarEl);
  }

  /* Append the shared pin rows (and any expanded subtrees) to a
   * container. `scope` is the element the row context menu belongs to:
   * the Explorer view for the inline section, the Pinned view host for
   * the activity-bar view. */
  function appendPinRows(container, scope) {
    for (const path of pinnedFolders) {
      container.appendChild(renderPinRow(path, scope));
      if (pinExpanded.has(path)) {
        const node = findNode(treeCache, path);
        // A pin whose folder vanished simply renders no children until the
        // next prune removes it.
        if (node && node.children) {
          node.children.forEach((child, i) => {
            for (const el of renderPinChild(child, i === node.children.length - 1, [], scope)) {
              container.appendChild(el);
            }
          });
        }
      }
    }
  }

  /* Activity-bar Pinned view: a standard panel header plus a scrolling
   * list. Unlike the inline section it never disappears -- with no pins
   * it shows an empty hint so the view is not a blank pane. */
  function mountPinnedView(host) {
    if (!host) return;
    pinnedViewEl = host;
    host.innerHTML = "";
    const header = document.createElement("div");
    header.className = "panel-header";
    const title = document.createElement("span");
    title.className = "panel-title";
    title.textContent = "Pinned";
    header.appendChild(title);
    if (NB.activity && NB.activity.makeCollapseBtn) {
      header.appendChild(NB.activity.makeCollapseBtn("pinned"));
    }
    host.appendChild(header);

    const list = document.createElement("div");
    list.className = "pinned-view-list";
    list.setAttribute("role", "tree");
    list.setAttribute("aria-label", "Pinned folders");
    host.appendChild(list);
    pinnedViewListEl = list;

    wirePinsDnD(list);
    list.addEventListener("contextmenu", (e) => {
      if (e.target.closest && e.target.closest(".pin-row,.pin-child")) return;
      e.preventDefault();
      if (isPhone()) return;
      openPinsRootMenu(e, host);
    });
    renderPinnedView();
  }

  function renderPinnedView() {
    if (!pinnedViewListEl) return;
    pinnedViewListEl.innerHTML = "";
    if (!pinnedFolders.length) {
      const empty = document.createElement("div");
      empty.className = "pinned-view-empty";
      empty.textContent = "No pinned folders. Pin one from a folder's menu.";
      pinnedViewListEl.appendChild(empty);
      return;
    }
    appendPinRows(pinnedViewListEl, pinnedViewEl);
  }

  /* A pinned root row, drawn exactly like a tree root row: flat (no guide
   * cells), folder icon flipping open/closed with expansion, name. The lit
   * pin at the right matches a pinned folder's tree row and unpins on click. */
  function renderPinRow(path, scope) {
    const row = document.createElement("div");
    row.className = "pin-row";
    row.dataset.path = path;
    row.draggable = true;
    row.setAttribute("role", "treeitem");
    row.setAttribute("aria-level", "1");
    row.setAttribute("aria-expanded", String(pinExpanded.has(path)));
    row.tabIndex = 0;
    row.appendChild(renderGuide([], true, true));
    const icon = iconEl(pinExpanded.has(path) ? DIR_ICON_OPEN : DIR_ICON);
    const name = document.createElement("span");
    name.className = "tree-name";
    // Show just the base name; the full path is recoverable from data-path.
    name.textContent = baseName(path);
    name.title = path;
    const pin = document.createElement("span");
    pin.className = "tree-pin is-pinned";
    pin.title = "Unpin folder";
    pin.appendChild(iconEl(PIN_ICON));
    pin.addEventListener("click", (e) => {
      e.stopPropagation();
      togglePin(path);
    });
    pin.addEventListener("mousedown", (e) => e.stopPropagation());
    pin.addEventListener("dragstart", (e) => e.preventDefault());
    const more = document.createElement("button");
    more.type = "button";
    more.className = "tree-more";
    more.textContent = "\u22EF";
    more.title = baseName(path) + " actions";
    more.setAttribute("aria-label", baseName(path) + " actions");
    more.addEventListener("click", (e) => {
      e.stopPropagation();
      e.preventDefault();
      openPinRowMenu(more, path, { path: path, type: "dir", name: baseName(path) }, scope);
    });
    more.addEventListener("mousedown", (e) => e.stopPropagation());
    row.append(icon, name, pin, more);
    row.addEventListener("click", () => togglePinExpand(path));
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        togglePinExpand(path);
      }
    });
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      if (isPhone()) return;
      openPinMenu(e, path, scope);
    });
    return row;
  }

  /* Toggle one folder's expansion inside the Pinned section. Only the
   * pins area re-renders -- the main tree is never touched. */
  function togglePinExpand(path) {
    if (pinExpanded.has(path)) pinExpanded.delete(path);
    else pinExpanded.add(path);
    renderPins();
  }

  /* Fold every expanded pin back to a single row. Backs the Pinned area's
   * "Collapse all pinned folders" menu item; only the pins area re-renders. */
  function collapseAllPins() {
    if (!pinExpanded.size) return;
    pinExpanded.clear();
    renderPins();
  }

  /* A descendant row inside an expanded pin, drawn exactly like a tree row
   * (guide cells + icon + name). Returns the row plus any expanded
   * descendants so the caller can append them linearly. Uses .pin-child
   * (never .pin-row / .tree-row) so the pin-reorder drag handlers, the
   * main-tree drag handlers, and the vim cursor ignore it. */
  function renderPinChild(node, isLast, ancestors, scope) {
    const row = document.createElement("div");
    row.className = "pin-child";
    row.dataset.path = node.path;
    row.setAttribute("role", "treeitem");
    row.setAttribute("aria-level", String(ancestors.length + 2));
    if (node.type === "dir") {
      row.setAttribute("aria-expanded", String(pinExpanded.has(node.path)));
    }
    row.tabIndex = 0;
    row.appendChild(renderGuide(ancestors, isLast, false));
    if (node.type === "dir") {
      const expanded = pinExpanded.has(node.path);
      const icon = iconEl(expanded ? DIR_ICON_OPEN : DIR_ICON);
      const name = document.createElement("span");
      name.className = "tree-name";
      name.textContent = node.name;
      name.title = node.path;
      row.append(icon, name);
      row.addEventListener("click", () => togglePinExpand(node.path));
      row.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          togglePinExpand(node.path);
        }
      });
    } else {
      const icon = iconEl(fileIconId(node.name));
      const name = document.createElement("span");
      name.className = "tree-name";
      name.textContent = node.name;
      name.title = node.path;
      row.append(icon, name);
      if (node.path === selectedPath) row.classList.add("selected");
      row.addEventListener("click", () => openFile(node.path));
      row.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openFile(node.path);
        }
      });
    }
    const more = document.createElement("button");
    more.type = "button";
    more.className = "tree-more";
    more.textContent = "\u22EF";
    more.title = node.name + " actions";
    more.setAttribute("aria-label", node.name + " actions");
    more.addEventListener("click", (e) => {
      e.stopPropagation();
      e.preventDefault();
      openPinRowMenu(more, node.path, node, scope);
    });
    more.addEventListener("mousedown", (e) => e.stopPropagation());
    more.addEventListener("dragstart", (e) => e.preventDefault());
    row.appendChild(more);
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      if (isPhone()) return;
      openMenu(e, node, scope);
    });
    if (node.type === "dir" && pinExpanded.has(node.path) && node.children) {
      const out = [row];
      const childAncestors = ancestors.concat(!isLast);
      node.children.forEach((child, i) => {
        for (const el of renderPinChild(child, i === node.children.length - 1, childAncestors, scope)) {
          out.push(el);
        }
      });
      return out;
    }
    return [row];
  }

  /* A pinned row's context menu groups the pin-specific actions together at
   * the top (expand/collapse, collapse all, unpin), then shows the SAME menu
   * the file browser shows for a folder row minus its redundant pin toggle. */
  function pinMenuItems(path) {
    const node = findNode(treeCache, path) || { path, type: "dir", name: baseName(path) };
    return [
      {
        label: pinExpanded.has(path) ? "Collapse" : "Expand",
        handler: () => togglePinExpand(path),
      },
      { label: "Collapse all pinned folders", handler: collapseAllPins },
      { label: "Unpin folder", handler: () => togglePin(path) },
      { separator: true },
    ].concat(treeFolderMenuItems(node, { skipPin: true }));
  }

  function openPinMenu(e, path, scope) {
    NB.menu.open({
      owner: "sidebar", x: e.clientX, y: e.clientY, scope: scope || sidebarEl,
      items: pinMenuItems(path), focusFirst: true,
    });
  }

  /* Phone row menu for a pinned root or descendant row (sidebar.js). */
  function openPinRowMenu(button, path, node, scope) {
    const rect = button.getBoundingClientRect();
    const items = path === node.path && node.type === "dir"
      ? pinMenuItems(path)
      : (node.type === "dir" ? treeFolderMenuItems(node, { skipPin: false }) : treeFileMenuItems(node));
    openAnchoredMenu(button, items, scope || sidebarEl);
  }

  /* Right-clicking the empty Pinned area offers the pinned-section
   * counterpart of the tree's "Collapse all folders": one item that folds
   * every expanded pin. Disabled while nothing is expanded. */
  function openPinsRootMenu(e, scope) {
    NB.menu.open({
      owner: "sidebar", x: e.clientX, y: e.clientY, scope: scope || sidebarEl,
      items: [
        {
          label: "Collapse all pinned folders",
          handler: collapseAllPins,
          disabled: pinExpanded.size === 0,
        },
      ],
      focusFirst: true,
    });
  }

  /* Drop any pin whose folder isn't in the current tree (delete / rename).
   * Persists only if something changed. */
  function prunePins(tree) {
    if (!pinnedFolders.length) return;
    const before = pinnedFolders.length;
    pinnedFolders = pinnedFolders.filter(p => treeHasPath(tree, p));
    if (pinnedFolders.length !== before) {
      prunePinExpanded();
      renderPins();
      persistPins();
    }
  }

  function treeHasPath(tree, path) { return !!findNode(tree, path); }

  /* --- pin drag-to-reorder -------------------------------------------- */
  /* Mirror the bookmarks list: handlers live on the section element so the
   * empty area still accepts a drop (which lands the row at the end). The
   * same wiring serves the inline Pinned section and the activity-bar
   * Pinned view; both mutate the one `pinnedFolders` order. */
  function pinDnDContainers() {
    return [pinsEl, pinnedViewListEl].filter(Boolean);
  }

  function wirePinsDnD(container) {
    if (!container || pinDnDWired.has(container)) return;
    pinDnDWired.add(container);
    container.addEventListener("dragstart", (e) => {
      const row = e.target.closest && e.target.closest(".pin-row");
      if (!row || !row.dataset.path) { e.preventDefault(); return; }
      draggingPin = row.dataset.path;
      row.classList.add("dragging");
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        try { e.dataTransfer.setData("text/plain", "pin:" + row.dataset.path); }
        catch (_) {}
      }
    });
    container.addEventListener("dragover", (e) => {
      if (!draggingPin) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      clearPinDropMarks();
      const row = e.target.closest && e.target.closest(".pin-row");
      if (!row || row.dataset.path === draggingPin) {
        container.classList.add("drop-empty");
        return;
      }
      const rect = row.getBoundingClientRect();
      const before = e.clientY < rect.top + rect.height / 2;
      row.classList.add(before ? "drop-before" : "drop-after");
    });
    container.addEventListener("drop", (e) => {
      if (!draggingPin) return;
      e.preventDefault();
      const row = e.target.closest && e.target.closest(".pin-row");
      // Dropping a row on itself is a no-op (not an append-to-end).
      if (row && row.dataset.path === draggingPin) { clearPinDragging(); return; }
      let targetPath = null, before = true;
      if (row && row.dataset.path && row.dataset.path !== draggingPin) {
        const rect = row.getBoundingClientRect();
        targetPath = row.dataset.path;
        before = e.clientY < rect.top + rect.height / 2;
      }
      const from = draggingPin;
      clearPinDragging();
      try { reorderPin(from, targetPath, before); }
      catch (err) { console.error("pin reorder failed", err); }
    });
    container.addEventListener("dragend", clearPinDragging);
  }

  function reorderPin(fromPath, toPath, before) {
    const fromIdx = pinnedFolders.indexOf(fromPath);
    if (fromIdx < 0) return;
    const [moved] = pinnedFolders.splice(fromIdx, 1);
    if (!toPath) {
      pinnedFolders.push(moved);
    } else {
      const toIdx = pinnedFolders.indexOf(toPath);
      if (toIdx < 0) {
        pinnedFolders.push(moved);
      } else {
        pinnedFolders.splice(before ? toIdx : toIdx + 1, 0, moved);
      }
    }
    renderPins();
    persistPins();
  }

  function clearPinDropMarks() {
    for (const el of pinDnDContainers()) {
      el.querySelectorAll(".drop-before,.drop-after")
        .forEach(r => r.classList.remove("drop-before", "drop-after"));
      el.classList.remove("drop-empty");
    }
  }
  function clearPinDragging() {
    draggingPin = null;
    for (const el of pinDnDContainers()) {
      el.querySelectorAll(".dragging")
        .forEach(r => r.classList.remove("dragging"));
    }
    clearPinDropMarks();
  }

  /* --- vim-mode cursor (NB.vimnav drives this) ------------------- */
  /* A separate highlight from .selected (the active file). The vim
   * cursor is what j/k moves; Enter/l opens. We track it as a path
   * and re-render its highlight on every move. */
  let vimCursorPath = null;
  function vimCursorRows() {
    // Only the rows that are currently visible in the DOM (we don't
    // walk the tree model -- the rendered order is what j/k follows,
    // matching the user's mental model of the tree). Bookmarks are a
    // separate side-panel view now, so vim j/k navigates the tree only.
    // Scoped to #file-tree: a note can carry a stray .tree-row.
    return Array.from(treeEl.querySelectorAll(".tree-row"));
  }
  function setVimCursor(path) {
    vimCursorPath = path;
    treeEl.querySelectorAll(".tree-row.vim-cursor")
      .forEach(r => r.classList.remove("vim-cursor"));
    if (!path) return;
    const row = treeEl.querySelector('.tree-row[data-path="' +
      cssEscape(path) + '"]');
    if (row) row.classList.add("vim-cursor");
  }
  function getVimCursor() { return vimCursorPath; }
  function vimCursorNext() {
    const rows = vimCursorRows();
    if (rows.length === 0) return null;
    const idx = vimCursorPath
      ? rows.findIndex(r => r.dataset.path === vimCursorPath)
      : -1;
    const next = rows[Math.min(rows.length - 1, idx + 1)] || rows[0];
    if (next) setVimCursor(next.dataset.path);
    return next ? next.dataset.path : null;
  }
  function vimCursorPrev() {
    const rows = vimCursorRows();
    if (rows.length === 0) return null;
    const idx = vimCursorPath
      ? rows.findIndex(r => r.dataset.path === vimCursorPath)
      : rows.length;
    const prev = rows[Math.max(0, idx - 1)] || rows[0];
    if (prev) setVimCursor(prev.dataset.path);
    return prev ? prev.dataset.path : null;
  }
  function vimCursorOpen() {
    if (!vimCursorPath) return;
    const row = treeEl.querySelector('.tree-row[data-path="' +
      cssEscape(vimCursorPath) + '"]');
    if (!row) return;
    if (row.classList.contains("collapsed")) {
      // Expand a folder.
      collapsed.delete(vimCursorPath);
      row.classList.remove("collapsed");
      // The children appear in the DOM; the cursor stays on the
      // folder. (NB.vimnav's "h" handles collapse.)
    } else {
      openFile(vimCursorPath);
    }
  }
  function vimCursorCollapse() {
    if (!vimCursorPath) return;
    const row = treeEl.querySelector('.tree-row[data-path="' +
      cssEscape(vimCursorPath) + '"]');
    if (!row) return;
    if (row.classList.contains("dir")) {
      collapsed.add(vimCursorPath);
      row.classList.add("collapsed");
    } else {
      // File: move cursor to its parent directory, if any.
      const path = vimCursorPath;
      const lastSlash = path.lastIndexOf("/");
      if (lastSlash > 0) {
        const parent = path.slice(0, lastSlash);
        setVimCursor(parent);
      }
    }
  }
  function openFile(path) {
    setSelected(path);
    NB.evt.emit("file:open-request", path);
  }

  /* Reveal a file in the sidebar tree: expand every ancestor folder on
   * the path and highlight the file's row. Backs the "Show in file
   * sidebar" item on the tab and bookmark menus. Any folder that's
   * collapsed along the path is opened so the file's location is visible.
   *
   * Both callers open while some side-panel view is active -- the bookmark
   * menu while Bookmarks is showing, the tab menu perhaps while Search or
   * AI is. Bring the Explorer view forward (and expand the panel if it was
   * collapsed) so the revealed tree is actually on screen. */
  function revealFile(path) {
    if (!path) return;
    // "Show in file sidebar" is meaningless with Explorer hidden, so unhide
    // it first (this is the one path that may restore its icon).
    if (NB.app && NB.app.getSidebarHidden && NB.app.setSidebarHidden &&
        NB.app.getSidebarHidden().indexOf("explorer") >= 0) {
      NB.app.setSidebarHidden(
        NB.app.getSidebarHidden().filter(id => id !== "explorer"));
    }
    if (NB.activity && NB.activity.activate) {
      const ok = NB.activity.activate("explorer", false);
      // Explorer's home side is whatever sidebarSide says; "Show in file
      // sidebar" must expand that side, not always the left one.
      const side = (NB.activity.sideOf && NB.activity.sideOf("explorer")) || "left";
      if (ok && NB.activity.isCollapsed && NB.activity.isCollapsed(side)) {
        NB.activity.expand(side);
      }
    }
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      collapsed.delete(parts.slice(0, i).join("/"));
    }
    selectedPath = path;
    clearMultiSelection();
    // The revealed row is the new Shift+click anchor; a stale anchor would
    // range from an unrelated old row.
    selectionAnchor = path;
    refresh();
  }

  /* --- context menu --------------------------------------------------- */
  /* Tree file row: Open | Create | Organize | View | Terminal. */
  function treeFileMenuItems(node) {
    const items = [
      { label: "Open", handler: () => openFile(node.path) },
      { separator: true },
      { label: "New file…", handler: () => doNewFile(node, false) },
      { label: "New folder…", handler: () => doNewFolder(node, false) },
      { separator: true },
      { label: "Export…", handler: () => doExport(node.path) },
      { label: "Rename / Move…", handler: () => doRename(node) },
      { label: "Copy…", handler: () => doCopy(node) },
      { label: "Copy path", handler: () => NB.app.copyPath(node.path) },
      { label: "Copy link", handler: () => NB.app.copyLink(node.path) },
      // Bookmark toggle for files only (folders can't be opened as a
      // single document, and a "bookmark" on a folder is ambiguous --
      // does it pin the folder itself or every file inside?). The label
      // flips based on the current state so the user always sees the
      // action that the click will perform.
      {
        label: (NB.bookmarks && NB.bookmarks.has(node.path))
          ? "Remove bookmark" : "Add bookmark",
        handler: () => { if (NB.bookmarks) NB.bookmarks.toggle(node.path); },
      },
    ];
    return withCollapseAndDelete(items, node);
  }

  /* Tree folder row: Create | Organize | View | Terminal. No Open, no
   * Export, no bookmark toggle (guarded to files). `opts.skipPin` drops the
   * Pin/Unpin item when the caller renders the pin-specific actions itself
   * (the pinned row's menu groups them at the top). */
  function treeFolderMenuItems(node, opts) {
    const items = [
      { label: "New file…", handler: () => doNewFile(node, true) },
      { label: "New folder…", handler: () => doNewFolder(node, true) },
      { separator: true },
      { label: "Rename / Move…", handler: () => doRename(node) },
      { label: "Copy…", handler: () => doCopy(node) },
    ];
    if (!(opts && opts.skipPin)) {
      // Pin toggle for folders. The label flips on the current state so
      // the user always sees the action that the click will perform.
      items.push({
        label: hasPin(node.path) ? "Unpin folder" : "Pin folder",
        handler: () => togglePin(node.path),
      });
    }
    return withCollapseAndDelete(items, node);
  }

  /* Append the View category (Collapse all folders, only when the tree has
   * a folder) and the Terminal category (Delete), each separated from the
   * group before it. */
  function withCollapseAndDelete(items, node) {
    if (treeHasDir(treeCache)) {
      items.push({ separator: true });
      items.push({ label: "Collapse all folders", handler: () => collapseAll() });
    }
    items.push({ separator: true });
    items.push({ label: "Delete", danger: true, handler: () => doDelete(node) });
    return items;
  }

  function openMenu(e, node, scope) {
    const menuScope = scope || sidebarEl;
    // Right-clicking inside a real multi-selection acts on the whole
    // selection; any other row (including every Pinned-section row, which
    // is not a .tree-row) drops it and shows the normal row menu.
    const fromMainTree = !!(e.target.closest && e.target.closest(".tree-row"));
    if (fromMainTree && selectedPaths.has(node.path) && selectedPaths.size >= 2) {
      const n = topLevelSelectedPaths(Array.from(selectedPaths)).length;
      if (n > 0) {
        NB.menu.open({
          owner: "sidebar", x: e.clientX, y: e.clientY, scope: menuScope,
          items: [{
            label: "Move " + n + " " + itemWord(n) + " to…",
            handler: () => { doMoveSelected(); },
          }],
          focusFirst: true,
        });
        return;
      }
    }
    clearSelection();
    const items = node.type === "dir" ? treeFolderMenuItems(node) : treeFileMenuItems(node);
    NB.menu.open({
      owner: "sidebar", x: e.clientX, y: e.clientY, scope: menuScope,
      items, focusFirst: true,
    });
  }

  /* Phone row menu: the same item list the desktop right-click opens,
   * anchored to the row's `…` button. menu.js clamps to the viewport. */
  function openRowMenu(button, node) {
    const items = node.type === "dir" ? treeFolderMenuItems(node) : treeFileMenuItems(node);
    openAnchoredMenu(button, items, sidebarEl);
  }

  /* Open a sidebar menu anchored under `button`; focus returns to the
   * button when the menu closes. */
  function openAnchoredMenu(button, items, scope) {
    const rect = button.getBoundingClientRect();
    NB.menu.open({
      owner: "sidebar", x: rect.right, y: rect.bottom + 4, scope: scope,
      items: items, focusFirst: true,
      onClose: () => {
        if (!button.isConnected) return;
        try { button.focus({ preventScroll: true }); } catch (_) {}
      },
    });
  }

  /* Right-clicking the empty sidebar area (or an empty folder region)
   * offers root-level New file / New folder, so there's always a way to
   * create the first file without top-bar buttons. */
  function rootMenuItems() {
    const items = [
      { label: "New file…", handler: () => createAtRoot("file") },
      { label: "New folder…", handler: () => createAtRoot("dir") },
    ];
    if (treeHasDir(treeCache)) {
      items.push({ separator: true });
      items.push({ label: "Collapse all folders", handler: () => collapseAll() });
    }
    return items;
  }

  function openRootMenu(e) {
    NB.menu.open({
      owner: "sidebar", x: e.clientX, y: e.clientY, scope: sidebarEl,
      items: rootMenuItems(), focusFirst: true,
    });
  }

  /* Phone-only trailing tree row: the root menu's entry on touch. */
  function buildNewRow() {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "tree-new-row";
    row.setAttribute("aria-label", "New file or folder");
    row.textContent = "\uFF0B New\u2026";
    row.addEventListener("click", (e) => {
      e.stopPropagation();
      openAnchoredMenu(row, rootMenuItems(), sidebarEl);
    });
    return row;
  }
  treeEl.addEventListener("contextmenu", (e) => {
    if (e.target.closest(".tree-row")) return;   // a file/folder row handles itself
    e.preventDefault();
    if (isPhone()) return;
    openRootMenu(e);
  });

  /* --- operations ----------------------------------------------------- */
  function parentOf(path) {
    const i = path.lastIndexOf("/");
    return i < 0 ? "" : path.slice(0, i);
  }
  function baseName(path) {
    const i = path.lastIndexOf("/");
    return i < 0 ? path : path.slice(i + 1);
  }

  function itemWord(n) { return n === 1 ? "item" : "items"; }

  /* Map a path equal to `from` or inside it to its new location; null when
   * the path is unrelated to the move. */
  function remapPath(path, from, to) {
    if (!path || !from || !to || from === to) return null;
    if (path === from) return to;
    if (path.startsWith(from + "/")) return to + path.slice(from.length);
    return null;
  }

  /* Follow the active tree selection across one or more moves. */
  function remapSelectedPath(pairs) {
    for (const p of pairs) {
      const mapped = remapPath(selectedPath, p.from, p.to);
      if (mapped !== null) { selectedPath = mapped; return; }
    }
  }

  // A tree icon: a 16x16 <svg> that pulls its shape from the hidden
  // <symbol> sprite in index.html via <use>. `data-icon` carries the icon
  // name so tests and CSS can identify it without resolving the sprite.
  function iconEl(id) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "tree-icon");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    svg.dataset.icon = id;
    const use = document.createElementNS(SVG_NS, "use");
    use.setAttribute("href", "#nb-icon-" + id);
    svg.appendChild(use);
    return svg;
  }

  // Icon id for a file row: the well-known-name lookup, else the generic
  // file icon. Matching is on the stem with its extension stripped,
  // case-folded ("README.md" and "readme.markdown" both map to readme).
  function fileIconId(name) {
    const dot = name.lastIndexOf(".");
    const stem = (dot > 0 ? name.slice(0, dot) : name).toLowerCase();
    return FILE_ICON_MAP[stem] || FILE_ICON;
  }

  function dirForNew(node, isDir) {
    // For a dir node, create inside it; for a file, create beside it.
    return isDir ? node.path : parentOf(node.path);
  }

  // Notes are always Markdown. Force the .md extension on the basename
  // (a dot in a parent folder like "v1.0/notes" must not be mistaken
  // for an extension), so the user never picks an unsupported type.
  function withMdExtension(name) {
    const i = name.lastIndexOf("/");
    const dir = i < 0 ? "" : name.slice(0, i + 1);
    const base = i < 0 ? name : name.slice(i + 1);
    const dot = base.lastIndexOf(".");
    const stem = dot > 0 ? base.slice(0, dot) : base;
    return dir + stem + ".md";
  }

  /* The destination the server will store: outer whitespace and slashes go,
   * "." segments and doubled slashes collapse, and ".." resolves lexically.
   * A path that climbs above the root keeps its leading ".." so the server
   * still refuses it. Without this the tab would be keyed to a spelling the
   * tree never shows, and the next boot would drop it. */
  function normaliseMovePath(path) {
    const parts = [];
    for (const segment of String(path).trim().split("/")) {
      if (!segment || segment === ".") continue;
      if (segment === ".." && parts.length && parts[parts.length - 1] !== "..") {
        parts.pop();
        continue;
      }
      parts.push(segment);
    }
    return parts.join("/");
  }

  async function doNewFile(node, isDir) {
    const dir = dirForNew(node, isDir);
    const raw = prompt("New file name:", "untitled");
    if (!raw) return;
    const name = normaliseMovePath(raw);
    if (!name) return;
    const file = withMdExtension(name);
    const path = dir ? dir + "/" + file : file;
    try {
      await NB.api.createItem(path, "file");
      await refresh();
      openFile(path);
    } catch (e) { alert("Create failed: " + e.message); }
  }

  async function doNewFolder(node, isDir) {
    const dir = dirForNew(node, isDir);
    const raw = prompt("New folder name:", "new-folder");
    if (!raw) return;
    const name = normaliseMovePath(raw);
    if (!name) return;
    const path = dir ? dir + "/" + name : name;
    try {
      await NB.api.createItem(path, "dir");
      collapsed.delete(path);
      await refresh();
    } catch (e) { alert("Create failed: " + e.message); }
  }

  async function doRename(node) {
    const to = prompt("Move / rename to (path relative to data/):", node.path);
    if (!to) return;
    let dest = normaliseMovePath(to);
    if (!dest) return;
    // A file keeps the note type the tree lists. A folder keeps its name.
    if (node.type === "file") dest = withMdExtension(dest);
    if (dest === node.path) return;
    try {
      await NB.api.moveItem(node.path, dest);
      NB.evt.emit("file:moved", { from: node.path, to: dest });
      await refresh();
    } catch (e) { alert("Move failed: " + e.message); }
  }

  async function doCopy(node) {
    const dot = baseName(node.path).lastIndexOf(".");
    const stem = dot > 0 ? baseName(node.path).slice(0, dot) : baseName(node.path);
    const ext = dot > 0 ? baseName(node.path).slice(dot) : "";
    const suggested = parentOf(node.path)
      ? parentOf(node.path) + "/" + stem + "-copy" + ext
      : stem + "-copy" + ext;
    const raw = prompt("Copy to (path relative to data/):", suggested);
    if (!raw) return;
    let dest = normaliseMovePath(raw);
    if (!dest) return;
    // A copied file is still a note; a folder keeps its name.
    if (node.type === "file") dest = withMdExtension(dest);
    if (dest === node.path) return;
    try {
      await NB.api.copyItem(node.path, dest);
      await refresh();
    } catch (e) { alert("Copy failed: " + e.message); }
  }

  /* Move every path in `sources` into `dest` ("" = root) one at a time.
   * /api/move handles a single item per call; failures are collected so
   * one conflict does not abort the rest. Shared by the "Move N items"
   * menu item and the multi-item drag path. */
  async function movePathsInto(sources, dest) {
    const failures = [];
    const moved = [];
    let movedCount = 0;
    let attempted = 0;
    for (const src of sources) {
      if (parentOf(src) === dest) continue;   // already in the destination
      attempted++;
      const node = findNode(treeCache, src);
      if (node && node.type === "dir" && dest && isAncestorOrSelf(src, dest)) {
        failures.push(src + ": cannot move into itself");
        continue;
      }
      const to = dest ? dest + "/" + baseName(src) : baseName(src);
      try {
        await NB.api.moveItem(src, to);
        movedCount++;
        moved.push({ from: src, to });
        NB.evt.emit("file:moved", { from: src, to });
      } catch (e) {
        failures.push(src + ": " + e.message);
      }
    }
    if (failures.length) {
      alert("Moved " + movedCount + " of " + attempted + " " +
        itemWord(attempted) + ".\n\nFailed:\n" + failures.join("\n"));
    }
    clearSelection();
    // Follow the active file if it was one of the moved paths (or lived
    // inside a moved folder).
    remapSelectedPath(moved);
    await refresh();
  }

  async function doMoveSelected() {
    const sources = topLevelSelectedPaths(Array.from(selectedPaths));
    if (!sources.length) return;
    const parents = new Set(sources.map(parentOf));
    const defaultDest = parents.size === 1 ? Array.from(parents)[0] : "";
    const answer = prompt(
      "Move " + sources.length + " " + itemWord(sources.length) +
        " to (folder path relative to notebook root, empty for root):",
      defaultDest);
    if (answer === null) return;
    const dest = normaliseMovePath(answer);
    if (dest) {
      const target = findNode(treeCache, dest);
      if (!target || target.type !== "dir") {
        alert("Destination folder not found: " + dest);
        return;
      }
    }
    const remaining = sources.filter(src => parentOf(src) !== dest);
    if (!remaining.length) {
      alert("All selected items are already in " +
        (dest || "the notebook root") + ".");
      return;   // keep the selection; nothing moved, so no refresh
    }
    await movePathsInto(remaining, dest);
  }

  function doExport(path) {
    if (NB.export && NB.export.open) NB.export.open(path);
  }

  async function doDelete(node) {
    const kind = node.type === "dir" ? "folder and all its contents" : "file";
    if (!confirm("Delete " + kind + ":\n" + node.path + "\nThis cannot be undone.")) return;
    try {
      await NB.api.deleteItem(node.path);
      if (selectedPath === node.path) selectedPath = null;
      await refresh();
      NB.evt.emit("file:deleted", node.path);
    } catch (e) { alert("Delete failed: " + e.message); }
  }

  /* --- root-level shortcuts (top bar) -------------------------------- */
  async function createAtRoot(type) {
    const raw = prompt(type === "dir" ? "New folder name:" : "New file name:", type === "dir" ? "new-folder" : "untitled");
    if (!raw) return;
    let name = normaliseMovePath(raw);
    if (!name) return;
    if (type === "file") name = withMdExtension(name);
    try {
      await NB.api.createItem(name, type);
      if (type === "dir") collapsed.delete(name);
      await refresh();
      if (type === "file") openFile(name);
    } catch (e) { alert("Create failed: " + e.message); }
  }

  /* --- helpers -------------------------------------------------------- */
  let treeCache = [];
  let didInitialCollapse = false;   // collapse every folder on first load
  /* Reload the tree from the server.
   *
   * `opts.paint === false` fetches and stores the tree without painting it:
   * the boot does that alongside /api/config, because the rows read the
   * bookmark and pin lists that only the config carries. A row painted
   * against an empty model shows "Add bookmark" / "Pin folder" for a path
   * that is already bookmarked or pinned, and the click that follows removes
   * it. Every other caller paints, as before.
   *
   * Returns true when the tree data arrived: that is what the boot's strict
   * "does this file still exist" predicate is keyed on. False means the fetch
   * failed, and the boot treats every saved path as existing for that run. */
  async function refresh(opts) {
    const paint = !(opts && opts.paint === false);
    let loaded = false;
    try {
      treeCache = await NB.api.getTree();
      loaded = true;
      // On the first load of the session the tree starts fully collapsed:
      // every folder closed, so a page reload lands on a tidy sidebar
      // instead of replaying every expansion. Only the first fetch -- the
      // user's manual expands/collapses drive the state from then on.
      if (!didInitialCollapse) {
        didInitialCollapse = true;
        markAllCollapsed(treeCache);
      }
      if (paint) paintTree();
    } catch (e) { console.error("tree fetch failed", e); }
    return loaded;
  }

  /* Paint the stored tree: drop the rows whose path left it, then render the
   * tree, the Pinned section and the selection. refresh() calls it for every
   * user- or watcher-driven load; the boot calls it once /api/config has
   * loaded the bookmark and pin lists, so no row is ever painted against an
   * empty model. */
  function paintTree() {
    pruneTree(treeCache);
    render(treeCache);
    syncTreeAria();
    // The Pinned section lives above the tree; refresh it after render
    // so its rows reflect the tree we just built.
    renderPins();
    NB.evt.emit("tree:refreshed", treeCache);
  }

  /* Drop bookmarks, pins and selections whose path left `tree`, BEFORE a
   * render paints them. */
  function pruneTree(tree) {
    // Prune any bookmarks whose file vanished (delete, rename) BEFORE
    // render so the row never appears against a missing file.
    if (NB.bookmarks) NB.bookmarks.prune(tree);
    // Same for pinned folders, so a pin never points at a missing folder.
    prunePins(tree);
    // Drop selected paths that vanished (delete / move / rename) so the
    // set never holds a row the tree can no longer render.
    for (const p of Array.from(selectedPaths)) {
      if (!findNode(tree, p)) selectedPaths.delete(p);
    }
    if (selectionAnchor && !findNode(tree, selectionAnchor)) {
      selectionAnchor = null;
    }
  }
  function getTree() { return treeCache; }

  function cssEscape(s) {
    if (window.CSS && CSS.escape) return CSS.escape(s);
    return String(s).replace(/["\\]/g, "\\$&");
  }

  /* --- drag-and-drop move ------------------------------------------- */
  /* Files and folders can be dragged onto a folder row (lands inside it) or
   * onto a file row (lands beside it in the same parent). Dropping on the
   * empty tree area moves to the root. */
  function findNode(tree, path) {
    for (const n of tree) {
      if (n.path === path) return n;
      if (n.children) { const r = findNode(n.children, path); if (r) return r; }
    }
    return null;
  }

  function isAncestorOrSelf(ancestor, descendant) {
    if (ancestor === descendant) return true;
    if (!descendant.startsWith(ancestor + "/")) return false;
    return true;
  }

  function resolveDropTarget(targetRow) {
    if (!targetRow) return { dir: "" };
    const node = findNode(treeCache, targetRow.dataset.path);
    if (node && node.type === "dir") {
      return { dir: node.path };
    }
    // A file row means its parent folder. The tree has no manual order, so
    // a drop above or below a row cannot reorder anything.
    return { dir: parentOf(targetRow.dataset.path) };
  }

  async function performMove(from, target) {
    if (isPhone()) return;   // phone Browse is read-only
    const name = baseName(from);
    const to = target.dir ? target.dir + "/" + name : name;
    if (to === from) return;
    await NB.api.moveItem(from, to);
    NB.evt.emit("file:moved", { from, to });
    await refresh();
  }

  treeEl.addEventListener("dragstart", (e) => {
    if (isPhone()) { e.preventDefault(); return; }
    const row = e.target.closest && e.target.closest(".tree-row");
    if (!row || !row.dataset.path) {
      e.preventDefault();
      return;
    }
    const node = findNode(treeCache, row.dataset.path);
    if (!node) {
      e.preventDefault();
      return;
    }
    // A row inside a multi-selection drags the whole top-level selection;
    // any other row drags alone (the existing single-item behavior).
    if (selectedPaths.has(node.path) && selectedPaths.size >= 2) {
      draggingNodes = topLevelSelectedPaths(Array.from(selectedPaths))
        .map(p => findNode(treeCache, p) || { path: p, type: "file" });
    } else {
      draggingNodes = [{ path: node.path, type: node.type }];
    }
    for (const dn of draggingNodes) {
      const r = treeEl.querySelector('.tree-row[data-path="' +
        cssEscape(dn.path) + '"]');
      if (r) r.classList.add("dragging");
    }
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      try {
        e.dataTransfer.setData("text/plain",
          draggingNodes.map(d => d.path).join("\n"));
      } catch (_) {}
    }
  });

  treeEl.addEventListener("dragover", (e) => {
    if (isPhone() || !draggingNodes.length) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    clearDropMarks();
    const row = e.target.closest && e.target.closest(".tree-row");
    if (!row) {
      // over the empty tree area: mark the whole pane for "move to root"
      treeEl.classList.add("drop-empty");
      return;
    }
    // Dropping on any dragged row (not just the one under the cursor) is a no-op.
    if (draggingNodes.some(dn => dn.path === row.dataset.path)) return;
    const node = findNode(treeCache, row.dataset.path);
    if (!node) return;
    // A folder can't land inside itself or any of its descendants. Check
    // every dragged folder, so a mixed selection is blocked too.
    const insideDraggedFolder = (path) => draggingNodes.some(dn =>
      dn.type === "dir" && isAncestorOrSelf(dn.path, path));
    if (node.type === "dir") {
      if (insideDraggedFolder(node.path)) return;
      row.classList.add("drop-folder-target");
      return;
    }
    // A file row means its parent folder. The tree order is alphabetical, so
    // there is no insert position to show: mark the folder for every drop,
    // single or multi. A root-level file row marks the whole tree.
    const parent = parentOf(row.dataset.path);
    if (!parent) {
      treeEl.classList.add("drop-empty");
      return;
    }
    if (insideDraggedFolder(parent)) return;
    const parentRow = treeEl.querySelector('.tree-row[data-path="' +
      cssEscape(parent) + '"]');
    if (parentRow) parentRow.classList.add("drop-folder-target");
  });

  treeEl.addEventListener("drop", async (e) => {
    if (isPhone() || !draggingNodes.length) return;
    e.preventDefault();
    const row = e.target.closest && e.target.closest(".tree-row");
    const target = row ? resolveDropTarget(row) : { dir: "" };
    if (draggingNodes.length === 1) {
      const dragged = draggingNodes[0];
      // Final guard: a folder can't move into itself or a descendant. We
      // check this BEFORE clearing state so the guard has the data it needs.
      if (dragged.type === "dir" && target.dir &&
          isAncestorOrSelf(dragged.path, target.dir)) {
        clearDragging();
        alert("Cannot move a folder into itself or one of its subfolders.");
        return;
      }
      const from = dragged.path;
      clearDragging();
      try { await performMove(from, target); }
      catch (err) { alert("Move failed: " + err.message); await refresh(); }
      return;
    }
    // Multi-item drop: every item moves into the resolved target folder.
    // Reject the whole drop before moving anything if it targets a dragged
    // row or would put a dragged folder inside itself.
    if (row && draggingNodes.some(dn => dn.path === row.dataset.path)) {
      clearDragging();
      return;
    }
    if (target.dir && draggingNodes.some(dn =>
        dn.type === "dir" && isAncestorOrSelf(dn.path, target.dir))) {
      clearDragging();
      alert("Cannot move a folder into itself or one of its subfolders.");
      return;
    }
    const sources = topLevelSelectedPaths(draggingNodes.map(d => d.path));
    const dest = target.dir;
    clearDragging();
    await movePathsInto(sources, dest);
  });

  treeEl.addEventListener("dragend", clearDragging);

  function clearDropMarks() {
    treeEl.querySelectorAll(".drop-before,.drop-after,.drop-folder-target")
      .forEach(r => r.classList.remove("drop-before", "drop-after", "drop-folder-target"));
    treeEl.classList.remove("drop-empty");
  }
  function clearDragging() {
    draggingNodes = [];
    treeEl.querySelectorAll(".dragging").forEach(r => r.classList.remove("dragging"));
    clearDropMarks();
  }

  /* --- manual reload -------------------------------------------------- */
  /* The header's ↻ button. A direct user action, so it refreshes
   * unconditionally (no cheap JSON compare -- the user asked for a
   * fetch). Animated spin gives feedback that the click registered. */
  async function manualReload() {
    if (refreshBtn) {
      refreshBtn.classList.remove("spinning");
      void refreshBtn.offsetWidth;   // restart the animation on repeated clicks
      refreshBtn.classList.add("spinning");
      refreshBtn.addEventListener("animationend",
        () => refreshBtn.classList.remove("spinning"), { once: true });
    }
    await refresh();
  }
  if (refreshBtn) {
    refreshBtn.addEventListener("click", manualReload);
  }

  NB.sidebar = {
    refresh, render, openFile, createAtRoot, getTree, paintTree,
    collapseAll, revealFile,
    setVimCursor, getVimCursor, vimCursorNext, vimCursorPrev,
    vimCursorOpen, vimCursorCollapse,
    // Thin back-compat façade over the bookmarks module (NB.bookmarks
    // owns the state and UI now). tabs.js and app.js call these.
    setBookmarks: (list) => { if (NB.bookmarks) NB.bookmarks.set(list); },
    getBookmarks: () => (NB.bookmarks ? NB.bookmarks.get() : []),
    toggleBookmark: (path) => { if (NB.bookmarks) NB.bookmarks.toggle(path); },
    // Pinned folders: the inline section above the tree and the dedicated
    // activity-bar view both render from this module's state.
    setPinnedFolders, getPinnedFolders, togglePin, hasPin,
    mountPinnedView,
    // Explorer top-section tri-state (Pinned folders / Bookmarks / None).
    setExplorerTop, getExplorerTop,
    // File-operation façade. The tab menu runs the same rename / copy /
    // delete actions the tree and bookmark menus run, for the same path.
    renameFile: (path) => doRename({ path, type: "file" }),
    copyFile: (path) => doCopy({ path, type: "file" }),
    deleteFile: (path) => doDelete({ path, type: "file" }),
    // The path a new note must use: normalised like a move destination and
    // carrying the .md the tree lists. The AI's write tool shares it.
    normaliseNotePath: (path) => {
      const base = normaliseMovePath(path);
      return base ? withMdExtension(base) : "";
    },
  };

  // Wire the pin list's drag-to-reorder + paint the (initially empty)
  // section. setPinnedFolders() re-renders it again once config loads.
  wirePinsDnD(pinsEl);
  applyExplorerTop();
  renderPins();

  // Cycle the Explorer top section through Pinned -> Bookmarks -> None.
  // NB.app owns the cfg value + debounced persistence; the fallback keeps
  // the button working if app.js has not booted yet.
  if (explorerTopBtn) {
    explorerTopBtn.addEventListener("click", () => {
      const next = nextExplorerTop(explorerTop);
      if (NB.app && NB.app.setExplorerTop) NB.app.setExplorerTop(next);
      else setExplorerTop(next);
    });
  }

  // Right-clicking the empty Pinned area (not a pin row) opens the
  // pinned-section menu; rows handle their own contextmenu.
  if (pinsEl) {
    pinsEl.addEventListener("contextmenu", (e) => {
      if (e.target.closest && e.target.closest(".pin-row,.pin-child")) return;
      e.preventDefault();
      if (isPhone()) return;
      openPinsRootMenu(e, sidebarEl);
    });
  }

  // Keep the tree highlight in sync whenever a file is shown, regardless
  // of how it was opened (tab click, search result, boot). Mirror the
  // active file into the Pinned section's child rows too, so their
  // .selected never goes stale. Both pin surfaces repaint from the same
  // state, so both are updated here.
  NB.evt.on("file:open", (path) => {
    if (path) setSelected(path);
    for (const container of pinDnDContainers()) {
      container.querySelectorAll(".pin-child.selected")
        .forEach(r => r.classList.remove("selected"));
      if (!path) continue;
      const row = container.querySelector('.pin-child[data-path="' +
        cssEscape(path) + '"]');
      if (row) row.classList.add("selected");
    }
  });

  // Bookmark list changes -> refresh that file's inline tree star. The
  // bookmarks module fires this from toggle(); prune re-renders and
  // persists directly and the next tree refresh redraws the stars.
  NB.evt.on("bookmarks:changed", ({ path }) => updateTreeStar(path));

  // Mode flips must update already-rendered rows: draggable=false on
  // phone, and restored for a phone->desktop flip without a reload.
  NB.evt.on("mobile:mode", () => {
    const draggable = !isPhone();
    treeEl.querySelectorAll(".tree-row").forEach((r) => {
      r.draggable = draggable;
    });
    // The phone shell has no multi-select; a mode flip drops any desktop
    // selection instead of leaving highlights behind.
    if (!draggable) clearSelection();
  });

  // A rename / move re-keys pinned folders, the collapse state, the vim
  // cursor and the active tree selection whose path IS the moved folder or
  // lives inside it (prefix form -- moving a parent renames descendants).
  // Expanded pins follow the same remap so they stay open across a move.
  NB.evt.on("file:moved", ({ from, to }) => {
    if (!from || !to || from === to) return;
    const rekey = (p) => remapPath(p, from, to);
    // A moved folder/subfolder keeps its collapse state; stale old paths
    // must not linger in the set.
    for (const p of Array.from(collapsed)) {
      const mapped = rekey(p);
      if (mapped === null) continue;
      collapsed.delete(p);
      collapsed.add(mapped);
    }
    const vimMapped = rekey(vimCursorPath);
    if (vimMapped !== null) vimCursorPath = vimMapped;
    const selectedMapped = rekey(selectedPath);
    if (selectedMapped !== null) selectedPath = selectedMapped;

    let changed = false;
    pinnedFolders = pinnedFolders.map(p => {
      const mapped = rekey(p);
      if (mapped !== null) { changed = true; return mapped; }
      return p;
    });
    const remappedExpanded = [];
    for (const p of pinExpanded) {
      const mapped = rekey(p);
      remappedExpanded.push(mapped !== null ? mapped : p);
    }
    pinExpanded.clear();
    for (const p of remappedExpanded) pinExpanded.add(p);
    if (!changed) return;
    prunePinExpanded();
    renderPins();
    persistPins();
  });
})();