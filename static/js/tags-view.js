/* tags-view.js -- the Tags side-panel view (the tag manager).
 *
 * One row per defined tag: the swatch, the name, the count of tree-known
 * notes that carry it, and a disclosure that expands one row at a time into
 * those notes. The row menu renames, re-colours and deletes through NB.tags,
 * so every mutation persists and repaints the strip and the Tabs view on the
 * one `tags:changed` the model emits; this module owns no state beyond which
 * row is expanded. The `+` creates a definition with no note attached.
 *
 * The host (#tags-view) ships empty in the template; this module builds the
 * header, the list and the empty block at load, the bookmarks.js pattern, so
 * expansion and scroll survive every view switch (activity.js only toggles
 * [hidden]). Spec: docs/ui/tags-view.md, docs/architecture/tab-tags.md §7.1.
 */
(function () {
  "use strict";
  window.NB = window.NB || {};

  const VIEW_ID = "tags-view";
  const VIEW_KEY = "tags";
  const OWNER = "tags-view";
  const TITLE = "Tags";

  const LIST_CLASS = "tags-list";
  const GROUP_CLASS = "tag-group";
  const WRAP_CLASS = "tab-item-wrap";
  const ROW_CLASS = "tab-item";
  const ROW_HOOK = "tag-row";
  const NOTE_CLASS = "tag-note";
  const MORE_CLASS = "tag-more";
  const NOTES_CLASS = "tag-notes";
  const NOTE_EMPTY_CLASS = "tag-note-empty";
  const COUNT_CLASS = "tag-count";
  const CHEVRON_CLASS = "tag-chevron";
  const ADD_CLASS = "tags-add";
  const EMPTY_CLASS = "tags-empty";

  const GROUP_SELECTOR = "." + GROUP_CLASS;
  const ROW_SELECTOR = "." + ROW_CLASS;
  const MORE_SELECTOR = "." + MORE_CLASS;
  const NOTES_ID_PREFIX = "tag-notes-";

  const ADD_LABEL = "New tag";
  const MENU_LABEL_SUFFIX = " actions";
  const MENU_RENAME = "Rename…";
  const MENU_COLOUR = "Colour";
  const MENU_DELETE = "Delete";
  const CURRENT_LABEL = "Current";
  // The reason a viewer sees on each disabled row: tags.js owns the same
  // string for the refusal it emits, and neither may drift.
  const READ_ONLY_TITLE = "Read-only: tags can’t be changed.";
  const EMPTY_ADMIN = "No tags yet. Create one with +.";
  const EMPTY_PLAIN = "No tags yet.";
  const EMPTY_NOTES = "No notes carry this tag.";
  const COUNT_UNIT = " notes";
  const COUNT_UNIT_ONE = " note";
  const KEBAB_GLYPH = "⋯";
  const MENU_GAP = 2;

  const PLUS_ICON = '<svg class="icon" aria-hidden="true" focusable="false">' +
    '<use href="#nb-icon-plus"/></svg>';
  const CHEVRON_ICON = '<svg aria-hidden="true" focusable="false">' +
    '<use href="#nb-icon-chevron-right"/></svg>';

  const viewEl = document.getElementById(VIEW_ID);
  // A shell without the host (an old cached index.html) gets no Tags view.
  if (!viewEl) return;

  let listEl = null;
  let emptyEl = null;
  let addBtn = null;
  // The stored spelling of the one expanded tag; "" means every row is
  // collapsed. Session state, never stored: it resets on reload.
  let expandedName = "";
  // The tag whose row menu is open, so a re-render keeps the kebab's
  // aria-expanded on the new row.
  let menuName = null;

  /* --- helpers --------------------------------------------------------- */
  function isPhone() {
    return !!(window.NB && NB.mobile && NB.mobile.isOn && NB.mobile.isOn());
  }

  // Only an admin changes tags; tags.js refuses a mutation anyway.
  function canMutate() {
    return NB.pageRole ? NB.pageRole() === "admin" : true;
  }

  function model() {
    return (NB.tags && typeof NB.tags.entries === "function") ? NB.tags : null;
  }

  function baseName(path) {
    const p = String(path == null ? "" : path);
    const i = p.lastIndexOf("/");
    return i < 0 ? p : p.slice(i + 1);
  }

  function colorLabel(id) {
    return id.charAt(0).toUpperCase() + id.slice(1);
  }

  /* --- the tree predicate ---------------------------------------------- */
  /* An empty tree means "not loaded", so nothing is filtered until the tree
   * arrives: filtering against it would empty every row on a cold boot
   * (tab-tags.md §3). */
  function knownPredicate(tree) {
    if (!Array.isArray(tree) || !tree.length) return () => true;
    return (path) => treeHas(tree, path);
  }

  function treeHas(nodes, path) {
    for (const node of nodes) {
      if (node.path === path) return true;
      if (node.children && treeHas(node.children, path)) return true;
    }
    return false;
  }

  function currentTree() {
    return (NB.sidebar && typeof NB.sidebar.getTree === "function")
      ? NB.sidebar.getTree() : null;
  }

  /* One model read per render: the count and the expanded list of a row both
   * come from this array, so the two can never disagree. */
  function readEntries(tree) {
    const tags = model();
    if (!tags) return [];
    const rows = tags.entries(knownPredicate(tree === undefined ? currentTree() : tree));
    return Array.isArray(rows) ? rows : [];
  }

  /* --- view construction ------------------------------------------------ */
  function buildView() {
    viewEl.textContent = "";

    const header = document.createElement("div");
    header.className = "panel-header";
    const title = document.createElement("span");
    title.className = "panel-title";
    title.textContent = TITLE;
    header.appendChild(title);

    const actions = document.createElement("div");
    actions.className = "panel-header-actions";
    // A viewer gets no `+` at all: a hidden button would still advertise a
    // create that cannot happen, and the row menu carries the reason (§8.2).
    if (canMutate() && model()) {
      addBtn = document.createElement("button");
      addBtn.type = "button";
      addBtn.className = ADD_CLASS;
      addBtn.id = "tags-add";
      addBtn.title = ADD_LABEL;
      addBtn.setAttribute("aria-label", ADD_LABEL);
      addBtn.innerHTML = PLUS_ICON;
      // The prompt blocks inside this click; without stopping the event here
      // the document-level close handler runs after it and shuts the colour
      // step the click just opened.
      addBtn.addEventListener("click", (e) => { e.stopPropagation(); startCreate(); });
      actions.appendChild(addBtn);
    }
    if (NB.activity && NB.activity.makeCollapseBtn) {
      actions.appendChild(NB.activity.makeCollapseBtn(VIEW_KEY));
    }
    header.appendChild(actions);
    viewEl.appendChild(header);

    listEl = document.createElement("div");
    listEl.className = LIST_CLASS;
    // The focus fallback of the restore chain: focusable by script only,
    // never a Tab stop (§8.1).
    listEl.tabIndex = -1;
    listEl.setAttribute("aria-label", TITLE);
    viewEl.appendChild(listEl);

    emptyEl = document.createElement("p");
    emptyEl.className = EMPTY_CLASS;
    emptyEl.setAttribute("role", "status");
    emptyEl.hidden = true;
    viewEl.appendChild(emptyEl);
  }

  /* --- render ----------------------------------------------------------- */
  function render(tree) {
    if (!listEl) return;
    const keep = focusedControl();
    const scrollTop = listEl.scrollTop;
    const rows = readEntries(tree);

    // A peer's rename or delete leaves a key nothing matches, and nothing is
    // expanded until the user opens a row again (§5).
    if (expandedName && !rows.some((row) => row.name === expandedName)) {
      expandedName = "";
    }

    listEl.textContent = "";
    rows.forEach((row, i) => { listEl.appendChild(buildGroup(row, i)); });

    const empty = rows.length === 0;
    listEl.hidden = empty;
    emptyEl.hidden = !empty;
    // The copy names the `+` only when the `+` is on screen (§7).
    emptyEl.textContent = addBtn ? EMPTY_ADMIN : EMPTY_PLAIN;
    listEl.scrollTop = scrollTop;
    restoreFocus(keep);
  }

  function buildGroup(entry, index) {
    const group = document.createElement("div");
    group.className = GROUP_CLASS;
    group.dataset.tag = entry.name;

    const wrap = document.createElement("div");
    wrap.className = WRAP_CLASS;

    const notesId = NOTES_ID_PREFIX + index;
    const expanded = entry.name === expandedName;

    const row = document.createElement("button");
    row.type = "button";
    row.className = ROW_CLASS + " " + ROW_HOOK;
    // The swatch inherits --tag-color from the row, so one painter marks the
    // row and its dot (tag-colours.md §5).
    if (NB.tags && NB.tags.paint) NB.tags.paint(row, entry.spec);
    row.setAttribute("aria-expanded", expanded ? "true" : "false");
    row.setAttribute("aria-controls", notesId);
    // The right-click menu hangs off the row on desktop; a phone opens it
    // from the kebab, so the row does not advertise one there (§8.1).
    if (!isPhone()) row.setAttribute("aria-haspopup", "menu");
    row.addEventListener("click", () => toggleExpanded(entry.name));
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      openRowMenu(entry.name, row, e.clientX, e.clientY, null);
    });
    row.addEventListener("keydown", (e) => {
      if (e.key !== "ContextMenu" && !(e.shiftKey && e.key === "F10")) return;
      e.preventDefault();
      const rect = row.getBoundingClientRect();
      openRowMenu(entry.name, row, rect.left, rect.bottom + MENU_GAP, null);
    });

    const swatch = document.createElement("span");
    swatch.className = "tab-item-tag";
    swatch.setAttribute("aria-hidden", "true");
    const name = document.createElement("span");
    name.className = "tab-item-name";
    name.textContent = entry.name;
    name.title = entry.name;
    // The row's accessible name is its own text: "finance 3 notes". The unit
    // lives in the count, so the reader hears what the number means.
    const count = document.createElement("span");
    count.className = COUNT_CLASS;
    count.textContent = String(entry.paths.length);
    const unit = document.createElement("span");
    unit.className = "sr-only";
    unit.textContent = entry.paths.length === 1 ? COUNT_UNIT_ONE : COUNT_UNIT;
    count.appendChild(unit);
    const chevron = document.createElement("span");
    chevron.className = CHEVRON_CLASS;
    chevron.setAttribute("aria-hidden", "true");
    chevron.innerHTML = CHEVRON_ICON;
    row.append(swatch, name, count, chevron);

    wrap.appendChild(row);

    // Present in the DOM and CSS-hidden on desktop, so a mode flip needs no
    // re-render and a desktop shell has no dead control in its tab order (§9).
    const more = document.createElement("button");
    more.type = "button";
    more.className = MORE_CLASS;
    more.textContent = KEBAB_GLYPH;
    more.title = entry.name + MENU_LABEL_SUFFIX;
    more.setAttribute("aria-label", entry.name + MENU_LABEL_SUFFIX);
    more.setAttribute("aria-haspopup", "menu");
    if (menuName === entry.name) more.setAttribute("aria-expanded", "true");
    more.addEventListener("click", (e) => {
      // The document-level close handler would otherwise shut the menu this
      // click is about to open (the sessions.js kebab rule).
      e.stopPropagation();
      if (more.getAttribute("aria-expanded") === "true") {
        NB.menu.close(OWNER);
        return;
      }
      const rect = more.getBoundingClientRect();
      openRowMenu(entry.name, more, rect.left, rect.bottom + MENU_GAP, more);
    });
    wrap.appendChild(more);

    group.appendChild(wrap);
    group.appendChild(buildNotes(entry, notesId, expanded));
    return group;
  }

  function buildNotes(entry, notesId, expanded) {
    const list = document.createElement("ul");
    list.className = NOTES_CLASS;
    list.id = notesId;
    list.hidden = !expanded;
    if (!entry.paths.length) {
      const empty = document.createElement("li");
      empty.className = NOTE_EMPTY_CLASS;
      empty.textContent = EMPTY_NOTES;
      list.appendChild(empty);
      return list;
    }
    // The model returns stored order; the view sorts for display by base
    // name, case-insensitively, ties by full path (§5).
    const paths = entry.paths.slice().sort(comparePaths);
    for (const path of paths) {
      const item = document.createElement("li");
      const note = document.createElement("button");
      note.type = "button";
      note.className = ROW_CLASS + " " + NOTE_CLASS;
      note.dataset.path = path;
      if (path === activePath()) note.setAttribute("aria-current", "true");
      note.textContent = baseName(path);
      note.title = path;
      note.addEventListener("click", () => openNote(path));
      item.appendChild(note);
      list.appendChild(item);
    }
    return list;
  }

  function activePath() {
    return (NB.tabs && typeof NB.tabs.getActive === "function")
      ? NB.tabs.getActive() : null;
  }

  function syncCurrent(path) {
    if (!listEl) return;
    const current = path || null;
    listEl.querySelectorAll("." + NOTE_CLASS).forEach((btn) => {
      if (current && btn.dataset.path === current) btn.setAttribute("aria-current", "true");
      else btn.removeAttribute("aria-current");
    });
  }

  function comparePaths(a, b) {
    const an = baseName(a).toLowerCase();
    const bn = baseName(b).toLowerCase();
    if (an !== bn) return an < bn ? -1 : 1;
    if (a === b) return 0;
    return a < b ? -1 : 1;
  }

  function toggleExpanded(name) {
    expandedName = expandedName === name ? "" : name;
    render();
  }

  /* --- focus across a rebuild ------------------------------------------ */
  /* Only a control inside this view is a restore target; focus elsewhere
   * (the reader, the editor) is left where the user put it. The row's index
   * is captured too: it is the only way to find "the next row" once the row
   * itself is gone. */
  function focusedControl() {
    const active = document.activeElement;
    if (!active || !viewEl.contains(active)) return null;
    if (listEl && active === listEl) return { kind: "list", index: -1 };
    if (addBtn && active === addBtn) return { kind: "add", index: -1 };
    const group = active.closest ? active.closest(GROUP_SELECTOR) : null;
    if (!group || !group.dataset.tag) return null;
    const keep = {
      kind: "row",
      name: group.dataset.tag,
      index: groupEls().indexOf(group),
    };
    if (active.classList.contains(NOTE_CLASS)) {
      keep.kind = "note";
      keep.path = active.dataset.path || "";
    } else if (active.classList.contains(MORE_CLASS)) {
      keep.kind = "more";
    }
    return keep;
  }

  function restoreFocus(keep) {
    if (!keep) return;
    const target = targetFor(keep) || neighbourFor(keep.index);
    if (target) target.focus({ preventScroll: true });
  }

  function targetFor(keep) {
    if (keep.kind === "list") return listEl;
    if (keep.kind === "add") return addBtn;
    const group = groupByName(keep.name);
    if (!group) return null;
    if (keep.kind === "more") return group.querySelector(MORE_SELECTOR);
    if (keep.kind === "note") {
      const note = keep.path ? noteByPath(group, keep.path) : null;
      return note || group.querySelector(ROW_SELECTOR);
    }
    return group.querySelector(ROW_SELECTOR);
  }

  function noteByPath(group, path) {
    const notes = Array.from(group.querySelectorAll("." + NOTE_CLASS));
    return notes.find((note) => note.dataset.path === path) || null;
  }

  /* The tag whose control held focus is gone: the row that took its place,
   * else the one before it, else the `+`, else the list container (§8.1). */
  function neighbourFor(index) {
    if (index < 0) return null;
    const groups = groupEls();
    const group = groups[index] || groups[index - 1] || null;
    const row = group ? group.querySelector(ROW_SELECTOR) : null;
    return row || addBtn || listEl;
  }

  function groupEls() {
    if (!listEl) return [];
    return Array.from(listEl.querySelectorAll(GROUP_SELECTOR));
  }

  function groupByName(name) {
    return groupEls().find((group) => group.dataset.tag === name) || null;
  }

  /* --- actions ---------------------------------------------------------- */
  function openNote(path) {
    if (!path || !NB.tabs || typeof NB.tabs.open !== "function") return;
    const done = settle(NB.tabs.open(path));
    Promise.resolve(done).then(() => {
      const active = NB.tabs && NB.tabs.getActive ? NB.tabs.getActive() : null;
      if (active !== path) return;
      if (NB.mobile && NB.mobile.isDrawerOpen && NB.mobile.isDrawerOpen()) {
        NB.mobile.closeDrawer();
      }
    }).catch(() => {});
    return done;
  }

  // A refused model call changes nothing; it must not surface on the console.
  function settle(promise) {
    if (promise && typeof promise.catch === "function") promise.catch(() => {});
    return promise;
  }

  /* --- the row menu ------------------------------------------------------ */
  function openRowMenu(name, anchor, x, y, trigger) {
    if (!NB.menu || !NB.tags) return;
    const writable = canMutate();
    const items = [
      {
        label: MENU_RENAME,
        disabled: !writable,
        title: writable ? undefined : READ_ONLY_TITLE,
        handler: () => startRename(name),
      },
      {
        label: MENU_COLOUR,
        submenu: colourRows(name),
        disabled: !writable,
        title: writable ? undefined : READ_ONLY_TITLE,
      },
      { separator: true },
      {
        label: MENU_DELETE,
        danger: true,
        disabled: !writable,
        title: writable ? undefined : READ_ONLY_TITLE,
        handler: () => { if (NB.tags.deleteTag) NB.tags.deleteTag(name); },
      },
    ];
    NB.menu.open({
      owner: OWNER,
      x: x,
      y: y,
      scope: anchor || viewEl,
      label: name + MENU_LABEL_SUFFIX,
      focusFirst: true,
      items: items,
      onClose: (reason) => {
        if (menuName === name) menuName = null;
        if (trigger) {
          trigger.setAttribute("aria-expanded", "false");
          // Escape hides the item, so focus would otherwise fall to <body>.
          if (reason === "esc" && trigger.isConnected) {
            trigger.focus({ preventScroll: true });
          }
        }
      },
    });
    // After open(): open() closes any previous menu first, and that close
    // fires the previous trigger's onClose, which would clear this flag.
    menuName = name;
    if (trigger) trigger.setAttribute("aria-expanded", "true");
  }

  /* The twelve-swatch step of both flows plus the Custom… row: the pick is
   * the confirmation, and Custom… reopens the dialog because the menu hosts
   * no form (tag-colours.md §4.2). */
  function colourRows(name) {
    const spec = (NB.tags && NB.tags.specOf) ? NB.tags.specOf(name) : null;
    const current = (NB.tags && NB.tags.specKey) ? NB.tags.specKey(spec) : "";
    const rows = NB.tags.colorIds().map((id) => {
      const row = {
        label: colorLabel(id),
        swatch: { kind: "preset", id: id },
        handler: () => {
          if (NB.tags.setColor) NB.tags.setColor(name, { kind: "preset", id: id });
        },
      };
      if (id === current) row.kbd = CURRENT_LABEL;
      return row;
    });
    rows.push({ separator: true });
    const customRow = {
      label: "Custom…",
      rainbowSwatch: true,
      handler: () => startRename(name),
    };
    if (spec && spec.kind === "custom") customRow.kbd = CURRENT_LABEL;
    rows.push(customRow);
    return rows;
  }

  /* The stored spelling of a tag that matches `name` case-insensitively,
   * ignoring `except` (the tag being renamed). "" when the name is free. The
   * dialog names the collision and does not write, so the check runs here
   * before the model call and the refusal is one message, not a toast plus an
   * error line. */
  function existingTag(name, except) {
    if (!NB.tags || !NB.tags.defs) return "";
    const lower = String(name).toLowerCase();
    for (const def of NB.tags.defs()) {
      if (def.name === except) continue;
      if (def.name.toLowerCase() === lower) return def.name;
    }
    return "";
  }

  function focusRow(name) {
    const group = groupByName(name);
    const row = group ? group.querySelector(ROW_SELECTOR) : null;
    if (row) row.focus({ preventScroll: true });
  }

  /* Rename… opens the dialog in edit mode with the current spelling and
   * colour. Saving writes the name first, then the spec, and the row keeps
   * its position and expansion (ui/tag-dialog.md §1). */
  function startRename(name) {
    if (!canMutate() || !NB.tagDialog || !NB.tags || !NB.tags.renameTag) return;
    const current = NB.tags.specOf(name);
    NB.tagDialog.open({
      mode: "edit",
      name: name,
      spec: current,
      fallbackFocus: groupByName(name),
      onPick: (next, nextSpec) => {
        const clash = existingTag(next, name);
        if (clash) return { ok: false, code: "name_taken", name: clash };
        let result = { ok: true, code: "", name: name };
        if (next !== name) result = NB.tags.renameTag(name, next);
        if (!result.ok) return result;
        // Compare by value: an untouched dialog hands back the same pair.
        if (NB.tags.specKey(current) !== NB.tags.specKey(nextSpec)) {
          result = NB.tags.setColor(result.name, nextSpec);
        }
        if (!result.ok) return result;
        return { ok: true, code: "", name: result.name };
      },
      onSaved: (finalName) => {
        expandedName = finalName;
        render();
        focusRow(finalName);
      },
    });
  }

  /* + opens the dialog in create mode. The view makes a definition, not an
   * assignment, so the tag exists with zero notes until a note is tagged from
   * its own `Tag ▸` menu; a colliding name is refused before any write. */
  function startCreate() {
    if (!canMutate() || !NB.tagDialog || !NB.tags || !NB.tags.create) return;
    NB.tagDialog.open({
      mode: "create",
      fallbackFocus: addBtn,
      onPick: (name, spec) => {
        const clash = existingTag(name, "");
        if (clash) return { ok: false, code: "name_taken", name: clash };
        return NB.tags.create(name, spec);
      },
      onSaved: (name) => {
        expandedName = name;
        render();
        focusRow(name);
      },
    });
  }

  /* --- wiring ------------------------------------------------------------ */
  buildView();
  render();

  // A peer's change and this view's own mutations both arrive here; a tree
  // refresh only filters for display and never prunes (tab-tags.md D5).
  NB.evt.on("tags:changed", () => { render(); });
  NB.evt.on("tree:refreshed", (tree) => { render(tree); });
  NB.evt.on("file:open", (path) => { syncCurrent(path); });
  NB.evt.on("tabs:changed", (info) => { syncCurrent(info && info.activeFile); });
})();
