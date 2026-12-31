/* todos-view.js -- the Todos side-panel view (the workspace marker list).
 *
 * One list of every todo marker in every note, read from GET /api/todos.
 * Open items show by default, grouped by note; the Show done toggle reveals
 * done items from the same cached response with no request. A row's checkbox
 * posts POST /api/todos/state; the row text opens the note and jumps to the
 * marker through NB.viewer.jumpToTodo. There is no create, edit or delete
 * control: the marker lives in the note.
 *
 * The host (#todos-view) ships empty in the template; this module builds the
 * header, status line, list and empty block at load, the tags-view.js
 * pattern, so Show done and scroll survive every view switch (activity.js
 * only toggles [hidden]).
 *
 * Spec: docs/ui/todos-view.md, docs/architecture/todo-markers.md §6-§8.
 */
(function () {
  "use strict";
  window.NB = window.NB || {};

  const VIEW_ID = "todos-view";
  const VIEW_KEY = "todos";
  const TITLE = "Todos";

  const LIST_CLASS = "todos-list";
  const GROUP_CLASS = "todo-group";
  const GROUP_HEAD_CLASS = "todo-group-head";
  const GROUP_DIR_CLASS = "todo-group-dir";
  const ITEMS_CLASS = "todo-items";
  const ROW_CLASS = "todo-row";
  const CHECK_WRAP_CLASS = "todo-check-wrap";
  const CHECK_CLASS = "todo-check";
  const OPEN_CLASS = "todo-open";
  const TOGGLE_CLASS = "todos-toggle";
  const TOGGLE_LABEL_CLASS = "todos-toggle-label";
  const TOGGLE_ICON_CLASS = "todos-toggle-icon";
  const REFRESH_CLASS = "todos-refresh";
  const STATUS_CLASS = "todos-status";
  const STATUS_DOT_CLASS = "todos-status-dot";
  const STATUS_TEXT_CLASS = "todos-status-text";
  const EMPTY_CLASS = "todos-empty";
  const ERROR_CLASS = "is-error";
  const RETRY_CLASS = "todos-retry";
  const DONE_CLASS = "is-done";
  const SPIN_CLASS = "spinning";

  const ROW_SELECTOR = "." + ROW_CLASS;
  const CHECK_SELECTOR = "." + CHECK_CLASS;
  const OPEN_SELECTOR = "." + OPEN_CLASS;
  const RETRY_SELECTOR = "." + RETRY_CLASS;
  const GROUP_ID_PREFIX = "todo-group-";

  const COUNT_UNIT = " open todos";
  const SHOW_DONE_LABEL = "Show done";
  const REFRESH_LABEL = "Reload todos from disk";
  const CHECK_OPEN_PREFIX = "Mark done: ";
  const CHECK_DONE_PREFIX = "Reopen: ";
  const READ_ONLY_TITLE = "Read-only: todos can’t be changed.";
  const UNSAVED_TITLE = "Save or discard edits first.";
  const STATUS_PARTIAL = "Scan stopped early — the list may be incomplete.";
  const STATUS_STALE = "This list changed on disk — rescanning…";
  const STATUS_TOGGLE_FAIL = "Couldn’t update this todo. Try again.";
  const EMPTY_SCANNING = "Scanning notes…";
  const EMPTY_PREFIX = "No open todos. Add ";
  const EMPTY_CODE = "{{TODO: text}}";
  const EMPTY_SUFFIX = " to a note to list it here.";
  const EMPTY_ALL_DONE_PREFIX = "No open todos. Turn on Show done to see ";
  const EMPTY_ALL_DONE_SUFFIX = " done.";
  const ERROR_TEXT = "Couldn’t load todos.";
  const RETRY_TEXT = "Retry";
  const RESCAN_DEBOUNCE_MS = 300;

  const CHECK_ICON = '<svg class="icon" aria-hidden="true" focusable="false">' +
    '<use href="#nb-icon-check"/></svg>';
  const REFRESH_ICON = '<svg class="icon refresh-glyph" aria-hidden="true" ' +
    'focusable="false"><use href="#nb-icon-refresh"/></svg>';

  const viewEl = document.getElementById(VIEW_ID);
  // A shell without the host (an old cached index.html) gets no Todos view.
  if (!viewEl) return;

  const RESCAN_EVENTS = [
    "tree:refreshed",
    "file:saved",
    "ai:applied",
    "file:external-change",
    "file:deleted",
    "file:moved",
  ];

  let listEl = null;
  let emptyEl = null;
  let statusEl = null;
  let statusTextEl = null;
  let totalEl = null;
  let totalNumEl = null;
  let showDoneBtn = null;
  let refreshBtn = null;

  // The last successful response, kept verbatim (response order is display
  // order). hasResponse separates "never loaded" from "loaded empty".
  let items = [];
  let hasResponse = false;
  let timedOut = false;
  let scanError = false;
  let scanning = false;
  let stale = false;
  let rescanQueued = false;
  let scanTimer = null;
  let showDone = false;

  // Newest issued GET sequence. A successful POST also increments it so a
  // GET that read the file before the toggle cannot overwrite the result.
  let reqSeq = 0;
  // One transient status message at a time: "stale" or "toggle-fail".
  let transient = null;
  // Rows whose state POST is in flight, keyed by file + line + col.
  const busy = new Set();
  // Per-file promise chain: toggles in one note run one at a time so two
  // responses (each carrying the whole file) can never land out of order
  // and roll the viewer cache back to an older write.
  const fileQueues = new Map();

  function queueFileOp(file, fn) {
    const prev = fileQueues.get(file) || Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    fileQueues.set(file, next);
    const settle = () => {
      if (fileQueues.get(file) === next) fileQueues.delete(file);
    };
    next.then(settle, settle);
    return next;
  }

  /* --- helpers --------------------------------------------------------- */
  function canMutate() {
    return NB.pageRole ? NB.pageRole() === "admin" : true;
  }

  function readShowDonePref() {
    return (NB.app && typeof NB.app.getTodosShowDone === "function")
      ? !!NB.app.getTodosShowDone() : false;
  }

  function isViewVisible() {
    if (NB.activity && typeof NB.activity.isViewVisible === "function") {
      return NB.activity.isViewVisible(VIEW_KEY);
    }
    return !viewEl.hidden;
  }

  function rowKey(item) {
    return item.file + "\u0000" + item.line + "\u0000" + item.col;
  }

  function isNoteDirty(file) {
    if (NB.viewer && typeof NB.viewer.isDirty === "function" &&
        NB.viewer.isDirty(file)) {
      return true;
    }
    if (NB.viewer && typeof NB.viewer.getPath === "function" &&
        NB.viewer.getPath() === file &&
        NB.hybrid && typeof NB.hybrid.isDirty === "function" &&
        NB.hybrid.isDirty()) {
      return true;
    }
    return false;
  }

  function disabledReason(file) {
    if (!canMutate()) return READ_ONLY_TITLE;
    if (isNoteDirty(file)) return UNSAVED_TITLE;
    return "";
  }

  function baseName(path) {
    const p = String(path == null ? "" : path);
    const i = p.lastIndexOf("/");
    return i < 0 ? p : p.slice(i + 1);
  }

  function parentOf(path) {
    const p = String(path == null ? "" : path);
    const i = p.lastIndexOf("/");
    return i < 0 ? "" : p.slice(0, i);
  }

  function safeFocus(el) {
    if (!el || typeof el.focus !== "function") return;
    try { el.focus({ preventScroll: true }); }
    catch (_) { try { el.focus(); } catch (__) {} }
  }

  /* --- view construction ----------------------------------------------- */
  function buildView() {
    viewEl.textContent = "";

    const header = document.createElement("div");
    header.className = "panel-header";
    const heading = document.createElement("div");
    heading.className = "panel-heading";
    const title = document.createElement("h2");
    title.className = "panel-title";
    title.textContent = TITLE;
    heading.appendChild(title);
    totalEl = document.createElement("span");
    totalEl.className = "session-total todos-total";
    totalEl.hidden = true;
    totalNumEl = document.createElement("span");
    totalNumEl.className = "todos-total-n";
    totalNumEl.textContent = "0";
    totalEl.appendChild(totalNumEl);
    const unit = document.createElement("span");
    unit.className = "sr-only";
    unit.textContent = COUNT_UNIT;
    totalEl.appendChild(unit);
    heading.appendChild(totalEl);
    header.appendChild(heading);

    const actions = document.createElement("div");
    actions.className = "panel-header-actions";

    showDoneBtn = document.createElement("button");
    showDoneBtn.type = "button";
    showDoneBtn.id = "todos-show-done";
    showDoneBtn.className = TOGGLE_CLASS;
    showDoneBtn.setAttribute("aria-label", SHOW_DONE_LABEL);
    showDoneBtn.setAttribute("aria-pressed", "false");
    const toggleLabel = document.createElement("span");
    toggleLabel.className = TOGGLE_LABEL_CLASS;
    toggleLabel.textContent = SHOW_DONE_LABEL;
    showDoneBtn.appendChild(toggleLabel);
    const toggleIcon = document.createElement("span");
    toggleIcon.className = TOGGLE_ICON_CLASS;
    toggleIcon.setAttribute("aria-hidden", "true");
    toggleIcon.innerHTML = CHECK_ICON;
    showDoneBtn.appendChild(toggleIcon);
    showDoneBtn.addEventListener("click", toggleShowDone);
    actions.appendChild(showDoneBtn);

    refreshBtn = document.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.id = "todos-refresh";
    refreshBtn.className = REFRESH_CLASS;
    refreshBtn.setAttribute("aria-label", REFRESH_LABEL);
    refreshBtn.title = REFRESH_LABEL;
    refreshBtn.innerHTML = REFRESH_ICON;
    refreshBtn.addEventListener("click", () => scanNow());
    actions.appendChild(refreshBtn);

    if (NB.activity && NB.activity.makeCollapseBtn) {
      actions.appendChild(NB.activity.makeCollapseBtn(VIEW_KEY));
    }
    header.appendChild(actions);
    viewEl.appendChild(header);

    statusEl = document.createElement("p");
    statusEl.className = STATUS_CLASS;
    statusEl.setAttribute("role", "status");
    statusEl.hidden = true;
    const dot = document.createElement("span");
    dot.className = STATUS_DOT_CLASS;
    dot.setAttribute("aria-hidden", "true");
    statusEl.appendChild(dot);
    statusTextEl = document.createElement("span");
    statusTextEl.className = STATUS_TEXT_CLASS;
    statusEl.appendChild(statusTextEl);
    viewEl.appendChild(statusEl);

    listEl = document.createElement("div");
    listEl.className = LIST_CLASS;
    listEl.hidden = true;
    viewEl.appendChild(listEl);

    emptyEl = document.createElement("div");
    emptyEl.className = EMPTY_CLASS;
    emptyEl.setAttribute("role", "status");
    emptyEl.hidden = true;
    viewEl.appendChild(emptyEl);
  }

  /* --- busy chrome ----------------------------------------------------- */
  function syncBusyChrome() {
    if (refreshBtn) {
      if (scanning) {
        refreshBtn.setAttribute("aria-busy", "true");
        refreshBtn.classList.add(SPIN_CLASS);
      } else {
        refreshBtn.removeAttribute("aria-busy");
        refreshBtn.classList.remove(SPIN_CLASS);
      }
    }
    if (scanning && !hasResponse && !scanError) {
      viewEl.setAttribute("aria-busy", "true");
    } else {
      viewEl.removeAttribute("aria-busy");
    }
    if (!listEl) return;
    const listBusy = scanning && hasResponse && !scanError && !listEl.hidden;
    if (listBusy) listEl.setAttribute("aria-busy", "true");
    else listEl.removeAttribute("aria-busy");
  }

  /* --- the response states --------------------------------------------- */
  function renderHeader() {
    if (showDoneBtn) {
      showDoneBtn.setAttribute("aria-pressed", showDone ? "true" : "false");
    }
    if (!totalEl) return;
    if (!hasResponse || scanError) {
      totalEl.hidden = true;
      return;
    }
    totalEl.hidden = false;
    let open = 0;
    for (const item of items) if (item.state === "todo") open++;
    if (totalNumEl) totalNumEl.textContent = String(open);
  }

  function renderStatus() {
    if (!statusEl || !statusTextEl) return;
    let text = "";
    let isError = false;
    if (!scanError) {
      if (transient === "stale") text = STATUS_STALE;
      else if (transient === "toggle-fail") {
        text = STATUS_TOGGLE_FAIL;
        isError = true;
      } else if (timedOut && hasResponse) {
        text = STATUS_PARTIAL;
      }
    }
    statusEl.hidden = !text;
    statusEl.classList.toggle(ERROR_CLASS, isError);
    statusTextEl.textContent = text;
  }

  /* --- building the list ----------------------------------------------- */
  function buildRow(item) {
    const row = document.createElement("li");
    row.className = ROW_CLASS + (item.state === "done" ? " " + DONE_CLASS : "");
    row.dataset.file = item.file;
    row.dataset.line = String(item.line);
    row.dataset.col = String(item.col);

    const key = rowKey(item);
    const isBusy = busy.has(key);
    if (isBusy) row.setAttribute("aria-busy", "true");

    const wrap = document.createElement("label");
    wrap.className = CHECK_WRAP_CLASS;
    const reason = disabledReason(item.file);
    if (reason) wrap.title = reason;

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.className = CHECK_CLASS;
    cb.checked = item.state === "done";
    cb.disabled = !!reason || isBusy;
    cb.setAttribute("aria-label",
      (item.state === "done" ? CHECK_DONE_PREFIX : CHECK_OPEN_PREFIX) + item.text);
    cb.addEventListener("change", () => onToggle(item, cb, row));
    wrap.appendChild(cb);

    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = OPEN_CLASS;
    openBtn.title = item.text;
    openBtn.textContent = item.text;
    openBtn.addEventListener("click", () => openItem(item));

    row.appendChild(wrap);
    row.appendChild(openBtn);
    return row;
  }

  function buildGroup(file, groupItems, index) {
    const section = document.createElement("section");
    section.className = GROUP_CLASS;
    const headId = GROUP_ID_PREFIX + index;
    section.setAttribute("aria-labelledby", headId);

    const head = document.createElement("h3");
    head.className = GROUP_HEAD_CLASS;
    head.id = headId;
    head.title = file;
    head.appendChild(document.createTextNode(baseName(file)));
    const parent = parentOf(file);
    if (parent) {
      const dir = document.createElement("span");
      dir.className = GROUP_DIR_CLASS;
      dir.textContent = " (" + parent + ")";
      head.appendChild(dir);
    }
    section.appendChild(head);

    const ul = document.createElement("ul");
    ul.className = ITEMS_CLASS;
    for (const item of groupItems) ul.appendChild(buildRow(item));
    section.appendChild(ul);
    return section;
  }

  function visibleItems() {
    if (showDone) return items.slice();
    return items.filter((item) => item.state === "todo");
  }

  function showEmptyBlock(kind, count) {
    if (!emptyEl) return;
    emptyEl.className = EMPTY_CLASS + (kind === "error" ? " " + ERROR_CLASS : "");
    emptyEl.setAttribute("role", kind === "error" ? "alert" : "status");
    emptyEl.textContent = "";
    const p = document.createElement("p");
    if (kind === "error") {
      p.textContent = ERROR_TEXT;
      emptyEl.appendChild(p);
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = RETRY_CLASS;
      retry.textContent = RETRY_TEXT;
      retry.addEventListener("click", () => scanNow());
      emptyEl.appendChild(retry);
    } else if (kind === "scanning") {
      p.textContent = EMPTY_SCANNING;
      emptyEl.appendChild(p);
    } else if (kind === "all-done") {
      p.textContent = EMPTY_ALL_DONE_PREFIX + count + EMPTY_ALL_DONE_SUFFIX;
      emptyEl.appendChild(p);
    } else {
      p.appendChild(document.createTextNode(EMPTY_PREFIX));
      const code = document.createElement("code");
      code.textContent = EMPTY_CODE;
      p.appendChild(code);
      p.appendChild(document.createTextNode(EMPTY_SUFFIX));
      emptyEl.appendChild(p);
    }
    emptyEl.hidden = false;
  }

  /* --- focus across a rebuild ------------------------------------------ */
  function rowEls() {
    if (!listEl) return [];
    return Array.from(listEl.querySelectorAll(ROW_SELECTOR));
  }

  function rowDescriptor(row, kind) {
    if (!row) return null;
    return {
      kind: kind,
      index: rowEls().indexOf(row),
      file: row.dataset.file || "",
      line: row.dataset.line || "",
      col: row.dataset.col || "",
    };
  }

  function captureFocus() {
    const active = document.activeElement;
    if (!active) return null;
    if (emptyEl && emptyEl.contains(active)) {
      if (active.classList && active.classList.contains(RETRY_CLASS)) {
        return { kind: "retry" };
      }
      return null;
    }
    if (!listEl || !listEl.contains(active)) return null;
    const row = active.closest ? active.closest(ROW_SELECTOR) : null;
    if (!row || !listEl.contains(row)) return null;
    const kind = active.classList && active.classList.contains(OPEN_CLASS)
      ? "open" : "check";
    return rowDescriptor(row, kind);
  }

  function restoreFocus(keep) {
    if (!keep) return;
    if (keep.kind === "retry") {
      if (scanError) {
        const retry = emptyEl ? emptyEl.querySelector(RETRY_SELECTOR) : null;
        safeFocus(retry);
        return;
      }
      const first = listEl && !listEl.hidden
        ? listEl.querySelector(ROW_SELECTOR + " " + CHECK_SELECTOR) : null;
      if (first) { safeFocus(first); return; }
      safeFocus(refreshBtn);
      return;
    }
    const rows = rowEls();
    let same = null;
    for (const row of rows) {
      if (row.dataset.file === keep.file &&
          row.dataset.line === keep.line &&
          row.dataset.col === keep.col) {
        same = row;
        break;
      }
    }
    if (same) {
      const sel = keep.kind === "open" ? OPEN_SELECTOR : CHECK_SELECTOR;
      safeFocus(same.querySelector(sel));
      return;
    }
    // The focused row left: the next row's checkbox, else the previous
    // row's checkbox, else the control that brings the row back.
    let target = null;
    if (keep.index >= 0) {
      if (rows[keep.index]) target = rows[keep.index].querySelector(CHECK_SELECTOR);
      else if (keep.index > 0 && rows[keep.index - 1]) {
        target = rows[keep.index - 1].querySelector(CHECK_SELECTOR);
      }
    }
    if (target) safeFocus(target);
    else safeFocus(showDoneBtn);
  }

  /* --- render ---------------------------------------------------------- */
  function render(keepOverride) {
    if (!listEl) return;
    const keep = keepOverride !== undefined ? keepOverride : captureFocus();
    const scrollTop = listEl.scrollTop;

    renderHeader();
    renderStatus();

    listEl.textContent = "";
    if (scanError) {
      listEl.hidden = true;
      showEmptyBlock("error");
    } else if (!hasResponse) {
      listEl.hidden = true;
      showEmptyBlock("scanning");
    } else {
      const visible = visibleItems();
      if (!visible.length) {
        listEl.hidden = true;
        if (!items.length) showEmptyBlock("empty");
        else showEmptyBlock("all-done", items.length);
      } else {
        listEl.hidden = false;
        if (emptyEl) {
          emptyEl.hidden = true;
          emptyEl.textContent = "";
        }
        const groups = new Map();
        for (const item of visible) {
          let list = groups.get(item.file);
          if (!list) { list = []; groups.set(item.file, list); }
          list.push(item);
        }
        let index = 0;
        for (const [file, groupItems] of groups) {
          listEl.appendChild(buildGroup(file, groupItems, index++));
        }
      }
    }

    syncBusyChrome();
    listEl.scrollTop = scrollTop;
    restoreFocus(keep);
  }

  /* Keep the per-note disabled state in step without rescanning or
   * rebuilding rows (viewer:dirty-changed fires per keystroke). */
  function syncDisabled() {
    if (!listEl) return;
    listEl.querySelectorAll(ROW_SELECTOR).forEach((row) => {
      const wrap = row.querySelector("." + CHECK_WRAP_CLASS);
      const cb = row.querySelector(CHECK_SELECTOR);
      if (!wrap || !cb) return;
      const file = row.dataset.file || "";
      const reason = disabledReason(file);
      if (reason) wrap.title = reason;
      else wrap.removeAttribute("title");
      const item = items.find((it) =>
        it.file === file &&
        String(it.line) === row.dataset.line &&
        String(it.col) === row.dataset.col);
      const isBusy = item ? busy.has(rowKey(item)) : false;
      cb.disabled = !!reason || isBusy;
    });
  }

  /* --- scanning -------------------------------------------------------- */
  function applyResponse(data) {
    const list = data && Array.isArray(data.items) ? data.items : [];
    items = list.filter((it) => it && typeof it.file === "string");
    timedOut = !!(data && data.timedOut);
    hasResponse = true;
    scanError = false;
    stale = false;
    transient = null;
  }

  function applyScanError() {
    scanError = true;
    transient = null;
    stale = false;
  }

  function endScan() {
    scanning = false;
    syncBusyChrome();
  }

  function scanNow() {
    if (scanning) return;
    scanning = true;
    const mySeq = ++reqSeq;
    syncBusyChrome();
    let p;
    try {
      p = NB.api && typeof NB.api.getTodos === "function"
        ? NB.api.getTodos()
        : Promise.reject(new Error("getTodos unavailable"));
    } catch (e) {
      p = Promise.reject(e);
    }
    Promise.resolve(p).then((data) => {
      const dropped = mySeq !== reqSeq;
      endScan();
      if (!dropped) {
        applyResponse(data);
        render();
      }
      drainRescanQueue();
    }, () => {
      const dropped = mySeq !== reqSeq;
      endScan();
      if (!dropped) {
        applyScanError();
        render();
      }
      drainRescanQueue();
    });
  }

  function drainRescanQueue() {
    if (!rescanQueued) return;
    rescanQueued = false;
    scanNow();
  }

  // A rescan that must not be lost: if a scan is already in flight, run
  // once more after it settles (stale POST, debounced events).
  function requestRescan() {
    if (scanning) { rescanQueued = true; return; }
    scanNow();
  }

  function scheduleRescan() {
    if (!isViewVisible()) { stale = true; return; }
    if (scanTimer) clearTimeout(scanTimer);
    scanTimer = setTimeout(() => {
      scanTimer = null;
      if (!isViewVisible()) { stale = true; return; }
      requestRescan();
    }, RESCAN_DEBOUNCE_MS);
  }

  /* --- Show done ------------------------------------------------------- */
  function toggleShowDone() {
    showDone = !showDone;
    if (NB.app && typeof NB.app.setTodosShowDone === "function") {
      NB.app.setTodosShowDone(showDone);
    }
    render();
  }

  /* --- open and jump --------------------------------------------------- */
  async function openItem(item) {
    if (!item || !item.file) return;
    const file = item.file;
    const wasOpen = !!(NB.tabs && NB.tabs.isOpen && NB.tabs.isOpen(file));
    let failed = false;
    let err = null;
    try {
      if (NB.tabs && typeof NB.tabs.open === "function") {
        await NB.tabs.open(file);
      } else if (NB.viewer && typeof NB.viewer.activate === "function") {
        await NB.viewer.activate(file);
      } else {
        failed = true;
      }
    } catch (e) {
      failed = true;
      err = e;
    }
    if (!failed) {
      const active = NB.tabs && NB.tabs.getActive ? NB.tabs.getActive() : null;
      const isOpen = NB.tabs && NB.tabs.isOpen ? NB.tabs.isOpen(file) : false;
      if (active !== file || !isOpen) failed = true;
    }
    if (failed) {
      // Mirror the Search view's rollback: tabs.open can swallow a failed
      // read and drop the new tab, or drop a prior tab on failure.
      if (!wasOpen && NB.tabs && NB.tabs.isOpen && NB.tabs.isOpen(file) &&
          NB.tabs.close) {
        try { NB.tabs.close(file, { force: true }); } catch (_) {}
      }
      if (wasOpen && NB.tabs && NB.tabs.isOpen && !NB.tabs.isOpen(file) &&
          NB.tabs.open) {
        try { await NB.tabs.open(file, { activate: false }); } catch (_) {}
      }
      if (NB.app && typeof NB.app.reportOpenError === "function") {
        NB.app.reportOpenError(file, err);
      }
      return;
    }
    if (NB.mobile && NB.mobile.isDrawerOpen && NB.mobile.isDrawerOpen() &&
        NB.mobile.closeDrawer) {
      NB.mobile.closeDrawer();
    }
    requestAnimationFrame(() => {
      if (NB.viewer && typeof NB.viewer.jumpToTodo === "function") {
        NB.viewer.jumpToTodo(item);
      }
    });
  }

  /* --- toggle ---------------------------------------------------------- */
  function applyToggleResult(item, data) {
    const next = data && data.item;
    if (next && typeof next === "object") {
      let idx = items.findIndex((it) =>
        it.file === item.file && it.line === item.line && it.col === item.col);
      if (idx < 0) {
        idx = items.findIndex((it) =>
          it.file === item.file && it.line === item.line &&
          it.text === item.text);
      }
      if (idx < 0) {
        idx = items.findIndex((it) =>
          it.file === item.file && it.line === item.line &&
          it.occurrence === item.occurrence);
      }
      if (idx >= 0) items[idx] = next;
    }
    transient = null;
    if (item.file && NB.tabs && typeof NB.tabs.isOpen === "function" &&
        NB.tabs.isOpen(item.file)) {
      NB.evt.emit("todos:applied", {
        path: (data && data.path) || item.file,
        data: {
          content: data && data.content,
          size: data && data.size,
          mtime: data && data.mtime,
        },
      });
    }
  }

  function onToggle(item, input, row) {
    if (!item) return;
    const key = rowKey(item);
    if (busy.has(key)) return;
    if (disabledReason(item.file)) return;

    const active = document.activeElement;
    const rowHadFocus = !!(active && row && row.contains(active));
    const keep = rowHadFocus ? rowDescriptor(row, "check") : undefined;

    busy.add(key);
    row.setAttribute("aria-busy", "true");
    if (input) input.disabled = true;
    if (transient === "toggle-fail") {
      transient = null;
      renderStatus();
    }

    const targetState = item.state === "done" ? "todo" : "done";
    const payload = {
      path: item.file,
      line: item.line,
      col: item.col,
      text: item.text,
      expectState: item.state,
      state: targetState,
    };
    const run = () => {
      let armed = false;
      let prevSelf;
      if (item.file && NB.tabs && typeof NB.tabs.isOpen === "function" &&
          NB.tabs.isOpen(item.file) &&
          NB.watcher && typeof NB.watcher.noteSelfSave === "function") {
        prevSelf = NB.watcher.noteSelfSave(item.file);
        armed = true;
      }
      let p;
      try {
        p = NB.api && typeof NB.api.setTodoState === "function"
          ? NB.api.setTodoState(payload)
          : Promise.reject(new Error("setTodoState unavailable"));
      } catch (e) {
        p = Promise.reject(e);
      }
      return Promise.resolve(p).catch((err) => {
        // A definite HTTP refusal wrote nothing; put the watcher's
        // self-save window back so a real external change in it is not
        // swallowed. A transport error may have written (server ran,
        // response lost), so its window stays.
        if (armed && NB.watcher.restoreSelfSave &&
            err && typeof err.status === "number" && err.status > 0) {
          NB.watcher.restoreSelfSave(item.file, prevSelf);
        }
        throw err;
      });
    };
    queueFileOp(item.file || "", run).then((data) => {
      // A GET already in flight read the file before this toggle. If it
      // was a stale-failure rescan, queue one more scan so the dropped GET
      // cannot leave the list stale or hide a queued rescan.
      reqSeq++;
      if (scanning) rescanQueued = true;
      busy.delete(key);
      applyToggleResult(item, data);
      render(keep);
    }, (err) => {
      busy.delete(key);
      const status = err && err.status;
      if (status === 409 || status === 404) {
        transient = "stale";
        render(keep);
        requestRescan();
      } else {
        transient = "toggle-fail";
        render(keep);
      }
    });
  }

  /* --- wiring ---------------------------------------------------------- */
  showDone = readShowDonePref();

  buildView();
  render();
  scanNow();

  NB.evt.on("activity:changed", (evt) => {
    if (!evt || evt.id !== VIEW_KEY) return;
    stale = false;
    if (scanTimer) { clearTimeout(scanTimer); scanTimer = null; }
    // An in-flight scan may predate the file change that triggered this
    // activation, so queue a fresh one instead of dropping the request.
    requestRescan();
  });

  for (const name of RESCAN_EVENTS) {
    NB.evt.on(name, () => { scheduleRescan(); });
  }

  // Dirty, tab and open changes alter the checkbox disabled reasons only.
  NB.evt.on("viewer:dirty-changed", () => { syncDisabled(); });
  NB.evt.on("tabs:changed", () => { syncDisabled(); });
  NB.evt.on("file:open", () => { syncDisabled(); });

  NB.evt.on("config:changed", () => {
    const next = readShowDonePref();
    if (next !== showDone) {
      showDone = next;
      render();
    }
  });
})();
