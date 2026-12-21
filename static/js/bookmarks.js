/* bookmarks.js -- the Bookmarks side-panel view (NB.bookmarks).
 *
 * Owns all bookmark state and UI: the ordered list of pinned file paths,
 * the list rendering, the ★ add button, drag-to-reorder, the bookmark
 * context menu, and the auto-prune when a file vanishes from the tree.
 * Extracted from sidebar.js so bookmarks live in their own activity-bar
 * view instead of a section above the file tree.
 *
 * The activity host (#bookmarks-view) ships empty in index.html; this
 * module populates it at load with a standard .panel-header + the list.
 * One section builder also renders the Explorer's inline top section
 * (#explorer-bookmarks) when sidebar.js' tri-state header selects it, so
 * both lists share one state and one set of handlers. Hosts stay in the
 * DOM so list state survives view switches (activity.js only toggles
 * [hidden]) and tests stay simple.
 */
(function () {
  "use strict";
  window.NB = window.NB || {};

  const viewEl = document.getElementById("bookmarks-view");
  const explorerEl = document.getElementById("explorer-bookmarks");
  const STAR_ON = "nb-icon-star";
  // Bookmarks: an ordered list of file paths. The source of truth on disk
  // is config.json; this list is the in-memory view. Insertion order:
  // toggle() appends; reordering is via drag.
  let bookmarks = [];
  // The bookmark row currently being dragged (only one at a time). Module
  // scope so the list-level dragover handler sees it without a closure.
  let draggingBookmark = null;
  // Tracks the active file so the ★ button shows only when there's a file
  // to bookmark (and it isn't already bookmarked).
  let activeFile = null;
  // True while sidebar.js' tri-state Explorer header is showing the inline
  // bookmark section. The host still hides itself when the list is empty.
  let explorerVisible = false;

  // One entry per mounted list. Both the activity-bar view and the inline
  // Explorer section render from this same state and share this renderer.
  const sections = [];

  // DOM refs, filled by buildView(). Null when the host is missing, so
  // every use is guarded.
  let addBtn = null;

  function isPhone() {
    return !!(window.NB && NB.mobile && NB.mobile.isOn && NB.mobile.isOn());
  }

  /* --- view construction --------------------------------------------- */
  /* Build the activity-bar view header + list once, at load. The host
   * stays in the DOM across view switches, so the list state survives. */
  function buildView() {
    if (!viewEl) return;
    viewEl.innerHTML = "";

    const header = document.createElement("div");
    header.className = "panel-header";
    const title = document.createElement("span");
    title.className = "panel-title";
    title.textContent = "Bookmarks";
    header.appendChild(title);

    const actions = document.createElement("div");
    actions.className = "panel-header-actions";
    addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "bookmarks-add";
    addBtn.id = "bookmarks-add";
    addBtn.title = "Bookmark the active file";
    addBtn.setAttribute("aria-label", "Bookmark the active file");
    addBtn.innerHTML = '<svg class="icon" aria-hidden="true" focusable="false"><use href="#' + STAR_ON + '"/></svg>';
    addBtn.hidden = true;
    addBtn.addEventListener("click", () => {
      if (activeFile && !bookmarks.includes(activeFile)) toggle(activeFile);
    });
    actions.appendChild(addBtn);
    if (NB.activity && NB.activity.makeCollapseBtn) {
      actions.appendChild(NB.activity.makeCollapseBtn("bookmarks"));
    }
    header.appendChild(actions);
    viewEl.appendChild(header);

    buildSection(viewEl, {
      id: "bookmarks-list",
      emptyText: "No bookmarks yet. Add them from a desktop browser.",
    });
  }

  /* Build one list section inside `host`. The activity-bar view passes no
   * heading (its .panel-header already names it); the Explorer inline
   * section passes "Bookmarks" so it can sit above the tree like the
   * Pinned section. */
  function buildSection(host, opts) {
    if (!host) return null;
    if (opts.heading) {
      const header = document.createElement("div");
      header.className = "pinned-header";
      const title = document.createElement("span");
      title.className = "pinned-title";
      title.textContent = opts.heading;
      header.appendChild(title);
      host.appendChild(header);
    }
    const listEl = document.createElement("div");
    listEl.id = opts.id;
    listEl.className = "bookmarks-list";
    host.appendChild(listEl);
    const section = {
      host,
      listEl,
      emptyText: opts.emptyText || "",
    };
    sections.push(section);
    wireListDnD(section);
    return section;
  }

  function buildExplorerSection() {
    if (!explorerEl) return;
    explorerEl.innerHTML = "";
    buildSection(explorerEl, {
      id: "explorer-bookmarks-list",
      emptyText: "",
      heading: "Bookmarks",
    });
    syncExplorerVisibility();
  }

  /* Hide the inline Explorer section whenever the tri-state header is not
   * showing bookmarks, or when there are no bookmarks to show. sidebar.js
   * calls setExplorerVisible() when the mode changes. */
  function setExplorerVisible(on) {
    explorerVisible = !!on;
    syncExplorerVisibility();
  }

  function syncExplorerVisibility() {
    if (!explorerEl) return;
    explorerEl.hidden = !explorerVisible || !bookmarks.length;
  }

  /* --- render --------------------------------------------------------- */
  /* Every mounted list is rebuilt from scratch on every render --
   * bookmarks are a small set, so the cost is negligible and the code
   * stays uniform across the activity view and the inline section. */
  function renderAll() {
    for (const section of sections) renderSection(section);
    syncExplorerVisibility();
  }

  function renderSection(section) {
    const listEl = section.listEl;
    if (!listEl) return;
    listEl.innerHTML = "";
    if (!bookmarks.length) {
      if (section.emptyText) {
        const empty = document.createElement("div");
        empty.className = "bookmarks-empty";
        empty.textContent = section.emptyText;
        listEl.appendChild(empty);
      }
      return;
    }
    for (const path of bookmarks) {
      listEl.appendChild(renderRow(section, path));
    }
  }

  function renderRow(section, path) {
    const row = document.createElement("div");
    row.className = "bookmark-row";
    row.dataset.path = path;
    row.draggable = !isPhone();
    row.setAttribute("role", "button");
    row.tabIndex = 0;
    row.setAttribute("aria-current", path === activeFile ? "true" : "false");
    // The leading ⭐ reserves the same width the tree uses for its icon so
    // the file name aligns across the two lists.
    const pin = document.createElement("span");
    pin.className = "bookmark-pin";
    pin.innerHTML = '<svg class="icon" aria-hidden="true" focusable="false"><use href="#' + STAR_ON + '"/></svg>';
    const name = document.createElement("span");
    name.className = "bookmark-name";
    // Show just the base name; the full path is recoverable from data-path.
    name.textContent = baseName(path);
    name.title = path;
    row.append(pin, name);
    if (isPhone()) {
      const more = document.createElement("button");
      more.type = "button";
      more.className = "bookmark-more";
      more.textContent = "\u22EF";
      more.title = baseName(path) + " actions";
      more.setAttribute("aria-label", baseName(path) + " actions");
      more.addEventListener("click", (e) => {
        e.stopPropagation();
        e.preventDefault();
        openBookmarkMenuFromButton(more, path, section);
      });
      row.appendChild(more);
    }
    if (path === activeFile) row.classList.add("selected");
    row.addEventListener("click", () => NB.evt.emit("file:open-request", path));
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        NB.evt.emit("file:open-request", path);
      }
    });
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      if (isPhone()) return;   // read-only on the phone
      openBookmarkMenu(e, path, section);
    });
    return row;
  }

  /* --- public state --------------------------------------------------- */
  /* Config-load path: store + render, but do NOT persist (the caller --
   * app.js -- already owns the loaded value). */
  function set(list) {
    bookmarks = Array.isArray(list) ? list.slice() : [];
    renderAll();
    updateAddBtn();
  }
  function get() { return bookmarks.slice(); }
  function has(path) { return bookmarks.includes(path); }

  /* Add or remove a path. The mutation -- render, persist, and the
   * bookmarks:changed notification the tree listens to -- stays in one
   * place so every call site (star click, context-menu item, + button,
   * drag-reorder drop, prune) is consistent. */
  function toggle(path) {
    if (!path) return;

    const i = bookmarks.indexOf(path);
    if (i >= 0) {
      bookmarks.splice(i, 1);
    } else {
      bookmarks.push(path);
    }
    renderAll();
    updateAddBtn();
    persist();
    NB.evt.emit("bookmarks:changed", { path });
  }

  /* The ★ button's hidden state depends on whether the active file is
   * bookmarked; re-evaluate it whenever the list or the active file
   * changes. */
  function updateAddBtn() {
    if (!addBtn) return;
    const show = !isPhone() && activeFile && !bookmarks.includes(activeFile);
    addBtn.hidden = !show;
  }

  /* Persist through the same cfg write path the rest of the UI uses.
   * NB.app.setBookmarks() is the central mutation point: it mutates
   * cfg.bookmarks, persists, and emits config:changed. */
  function persist() {
    if (NB.app && NB.app.setBookmarks) NB.app.setBookmarks(get());
  }

  /* Drop any bookmark whose path isn't in the current tree. Called by the
   * sidebar after every tree refresh so a deleted / renamed file doesn't
   * leave a dangling row. Persists only if something was pruned. */
  function prune(tree) {
    if (!bookmarks.length) return;
    const before = bookmarks.length;
    bookmarks = bookmarks.filter(p => treeHasPath(tree, p));
    if (bookmarks.length !== before) {
      renderAll();
      persist();
      // The active file may have been the pruned one; re-evaluate the ★.
      updateAddBtn();
    }
  }

  function treeHasPath(tree, path) {
    for (const n of tree) {
      if (n.path === path) return true;
      if (n.children && treeHasPath(n.children, path)) return true;
    }
    return false;
  }

  /* --- drag-to-reorder ------------------------------------------------ */
  /* The handlers live on the list element so the empty area still accepts
   * a drop (which lands the row at the end). Reordering is purely a UI
   * concern: we mutate the list and persist -- no API call, no tree change. */
  function wireListDnD(section) {
    const listEl = section.listEl;
    if (!listEl) return;
    listEl.addEventListener("dragstart", (e) => {
      if (isPhone()) { e.preventDefault(); return; }
      const row = e.target.closest && e.target.closest(".bookmark-row");
      if (!row || !row.dataset.path) { e.preventDefault(); return; }
      draggingBookmark = row.dataset.path;
      row.classList.add("dragging");
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        try { e.dataTransfer.setData("text/plain", "bookmark:" + row.dataset.path); }
        catch (_) {}
      }
    });
    listEl.addEventListener("dragover", (e) => {
      if (isPhone() || !draggingBookmark) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      clearBookmarkDropMarks();
      const row = e.target.closest && e.target.closest(".bookmark-row");
      if (!row || row.dataset.path === draggingBookmark) {
        // Over the empty area below the last row, OR over the row being
        // dragged itself: mark the whole list.
        listEl.classList.add("drop-empty");
        return;
      }
      const rect = row.getBoundingClientRect();
      const before = e.clientY < rect.top + rect.height / 2;
      row.classList.add(before ? "drop-before" : "drop-after");
    });
    listEl.addEventListener("drop", (e) => {
      if (isPhone() || !draggingBookmark) return;
      e.preventDefault();
      const row = e.target.closest && e.target.closest(".bookmark-row");
      let targetPath = null, before = true;
      if (row && row.dataset.path && row.dataset.path !== draggingBookmark) {
        const rect = row.getBoundingClientRect();
        targetPath = row.dataset.path;
        before = e.clientY < rect.top + rect.height / 2;
      }
      const from = draggingBookmark;
      clearBookmarkDragging();
      try { reorderBookmark(from, targetPath, before); }
      catch (err) { console.error("bookmark reorder failed", err); }
    });
    listEl.addEventListener("dragend", clearBookmarkDragging);
  }

  function reorderBookmark(fromPath, toPath, before) {
    const fromIdx = bookmarks.indexOf(fromPath);
    if (fromIdx < 0) return;
    const [moved] = bookmarks.splice(fromIdx, 1);
    if (!toPath) {
      // Drop on the empty area: append at the end.
      bookmarks.push(moved);
    } else {
      const toIdx = bookmarks.indexOf(toPath);
      if (toIdx < 0) {
        // Target vanished mid-drag (defensive): re-append.
        bookmarks.push(moved);
      } else {
        bookmarks.splice(before ? toIdx : toIdx + 1, 0, moved);
      }
    }
    renderAll();
    persist();
  }

  function clearBookmarkDropMarks() {
    for (const section of sections) {
      const listEl = section.listEl;
      if (!listEl) continue;
      listEl.querySelectorAll(".drop-before,.drop-after")
        .forEach(r => r.classList.remove("drop-before", "drop-after"));
      listEl.classList.remove("drop-empty");
    }
  }
  function clearBookmarkDragging() {
    draggingBookmark = null;
    for (const section of sections) {
      const listEl = section.listEl;
      if (!listEl) continue;
      listEl.querySelectorAll(".dragging")
        .forEach(r => r.classList.remove("dragging"));
    }
    clearBookmarkDropMarks();
  }

  /* --- context menu --------------------------------------------------- */
  /* The canonical category order (Open | Create | Organize | View |
   * Terminal) minus Create -- a bookmark references an existing file. The
   * View group's "Show in file sidebar" reveals the file in the Explorer
   * tree. The façade functions are the ones the tree and tab menus also
   * use, so all three stay in step. */
  function bookmarkMenuItems(path) {
    return [
      { label: "Open", handler: () => NB.evt.emit("file:open-request", path) },
      { separator: true },
      { label: "Export…", handler: () => { if (NB.export && NB.export.open) NB.export.open(path); } },
      { label: "Rename / Move…", handler: () => sidebarOp("renameFile", path) },
      { label: "Copy…", handler: () => sidebarOp("copyFile", path) },
      { label: "Copy path", handler: () => NB.app.copyPath(path) },
      { label: "Copy link", handler: () => NB.app.copyLink(path) },
      { label: "Remove bookmark", handler: () => toggle(path) },
      { separator: true },
      { label: "Show in file sidebar", handler: () => sidebarOp("revealFile", path) },
      { separator: true },
      { label: "Delete", danger: true, handler: () => sidebarOp("deleteFile", path) },
    ];
  }

  function sidebarOp(name, path) {
    if (NB.sidebar && typeof NB.sidebar[name] === "function") NB.sidebar[name](path);
  }

  function openBookmarkMenu(e, path, section) {
    if (isPhone()) return;
    NB.menu.open({
      owner: "bookmarks", x: e.clientX, y: e.clientY, scope: section.host,
      items: bookmarkMenuItems(path), focusFirst: true,
    });
  }

  function openBookmarkMenuFromButton(button, path, section) {
    const rect = button.getBoundingClientRect();
    NB.menu.open({
      owner: "bookmarks", x: rect.right, y: rect.bottom + 4, scope: section.host,
      items: bookmarkMenuItems(path), focusFirst: true,
      onClose: () => {
        if (button.isConnected) button.focus({ preventScroll: true });
      },
    });
  }

  /* --- helpers -------------------------------------------------------- */
  function baseName(path) {
    const i = path.lastIndexOf("/");
    return i < 0 ? path : path.slice(i + 1);
  }
  function cssEscape(s) {
    if (window.CSS && CSS.escape) return CSS.escape(s);
    return String(s).replace(/["\\]/g, "\\$&");
  }

  NB.evt.on("mobile:mode", () => { renderAll(); updateAddBtn(); });

  NB.bookmarks = { set, get, has, toggle, prune, setExplorerVisible };

  // Keep the + button + row highlight in step with the active file,
  // however it was opened (tab click, search result, bookmark click, boot).
  NB.evt.on("file:open", (path) => {
    activeFile = path || null;
    for (const section of sections) {
      const listEl = section.listEl;
      if (!listEl) continue;
      listEl.querySelectorAll(".bookmark-row").forEach((r) => {
        r.classList.remove("selected");
        r.setAttribute("aria-current", "false");
      });
      if (activeFile && bookmarks.includes(activeFile)) {
        const row = listEl.querySelector('.bookmark-row[data-path="' +
          cssEscape(activeFile) + '"]');
        if (row) {
          row.classList.add("selected");
          row.setAttribute("aria-current", "true");
        }
      }
    }
    updateAddBtn();
  });

  // A rename / move re-keys every bookmark at or below the old path, so the
  // rows follow the files instead of being pruned on the next refresh.
  NB.evt.on("file:moved", ({ from, to }) => {
    if (!from || !to) return;
    const prefix = from + "/";
    const remap = (p) => p === from
      ? to
      : (p.startsWith(prefix) ? to + p.slice(from.length) : null);
    let changed = false;
    bookmarks = bookmarks.map((p) => {
      const mapped = remap(p);
      if (mapped === null) return p;
      changed = true;
      return mapped;
    });
    if (activeFile) {
      const mapped = remap(activeFile);
      if (mapped !== null) { activeFile = mapped; changed = true; }
    }
    if (!changed) return;
    renderAll();
    persist();
    updateAddBtn();
  });

  buildView();
  buildExplorerSection();
  renderAll();
})();
