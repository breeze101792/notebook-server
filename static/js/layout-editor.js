/* layout-editor.js -- the Edit layout window: one row per top-level block
 * of a hybrid (WYSIWYG) note, reordered by four move verbs, the keyboard
 * chords, or a one-row pointer drag.
 *
 * Two invariants surprise:
 *   - A no-op Apply writes nothing. The check is the opening row-id
 *     sequence compared with the current one; the opening order is seeded
 *     once, so a move followed by its reverse closes without a write.
 *   - Apply moves the live top-level block nodes in place: commitPlan()
 *     drops only empty zero-byte artifacts and reorders the existing nodes
 *     with insertBefore. No innerHTML rewrite on success, so node identity,
 *     scroll and the note's undo chain are preserved.
 *
 * Stale is the one read-only state: the note changed outside the window
 * (a re-render, an async renderer node swap, a path change, or a content
 * change inside a row). The window keeps its rows, shows the notice strip,
 * disables every verb and Apply, and writes nothing.
 *
 * The overlay is static markup in index.html and carries .settings-overlay,
 * so NB.dialog owns focus containment and NB.windows owns drag/resize. The
 * history is the shared NB.editWindow stack (window-local, never a note
 * write). Entries: the hybrid context menu's "Edit layout…" item and the
 * hybrid-only #layout-editor-btn in the shared edit bar.
 */
(function () {
  "use strict";
  window.NB = window.NB || {};

  const DRAG_THRESHOLD = 4;    // px of travel before a press becomes a drag
  const AUTOSCROLL_EDGE = 24;  // px from the scroller's edge that scrolls
  const AUTOSCROLL_STEP = 8;   // px scrolled per animation frame
  const PROXY_OFFSET = 8;      // px from the pointer to the proxy chip

  const STALE_STATUS =
    "This note changed outside the window. Nothing was applied.";
  const STALE_CAUSE = "This note changed outside the window.";
  const NOT_RESTORED = "The saved state could not be restored";
  const APPLY_FAILED = "Could not apply — the note was not changed";

  const ENTRY_COPY = {
    "no-blocks": "The note has no blocks to reorder.",
    "source-shape": "This note can't be reordered safely.",
    "not-active": "The note is not ready to edit.",
  };

  const REASON = {
    up: "This block is already first.",
    down: "This block is already last.",
    top: "This block is already at the top.",
    bottom: "This block is already at the bottom.",
  };

  // id, accessible base name and chord, in the shipped toolbar order.
  const TOOLS = [
    { id: "ly-move-up", name: "Move up", chord: "Alt+↑" },
    { id: "ly-move-down", name: "Move down", chord: "Alt+↓" },
    { id: "ly-move-top", name: "To top", chord: "Alt+Shift+↑" },
    { id: "ly-move-bottom", name: "To bottom", chord: "Alt+Shift+↓" },
  ];

  let overlayEl = null;
  let bodyEl = null;
  let scrollEl = null;
  let listEl = null;
  let noticeEl = null;
  let statusEl = null;
  let applyBtn = null;
  let cancelBtn = null;
  let closeBtn = null;
  let toolbarEl = null;
  let entryBtn = null;
  let viewerContentEl = null;
  let viewerScrollEl = null;
  let hist = null;

  let state = null;
  let drag = null;       // the live drag, null when there is none
  let pending = null;    // a press that has not yet crossed the threshold
  let swallowClick = false;
  const rowEls = new Map();

  /* --- DOM helpers -------------------------------------------------- */

  function byId(id) { return document.getElementById(id); }

  function el(tag, cls) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    return node;
  }

  function count(n, noun) { return n + " " + noun + (n === 1 ? "" : "s"); }

  function focusEl(node) {
    if (!node || typeof node.focus !== "function") return;
    try { node.focus({ preventScroll: true }); }
    catch (_) { try { node.focus(); } catch (_) {} }
  }

  function focusViewerContent() {
    if (!viewerContentEl) viewerContentEl = byId("viewer-content");
    if (!viewerContentEl) return;
    focusEl(viewerContentEl);
    if (document.activeElement === viewerContentEl) return;
    // After hybrid exits, #viewer-content has no contenteditable and no
    // tabindex; give it a programmatic focus target for the moment so the
    // caret returns to the page instead of a hidden modal button.
    const hadTabIndex = viewerContentEl.hasAttribute("tabindex");
    if (!hadTabIndex) viewerContentEl.setAttribute("tabindex", "-1");
    focusEl(viewerContentEl);
    if (!hadTabIndex) viewerContentEl.removeAttribute("tabindex");
  }

  function indexOfId(id) {
    if (!state) return -1;
    for (let i = 0; i < state.rows.length; i++) {
      if (state.rows[i].id === id) return i;
    }
    return -1;
  }

  function rowElOf(id) { return rowEls.get(id) || null; }

  function focusRow(id) {
    const node = rowElOf(id);
    if (node) focusEl(node);
  }

  /* --- row DOM ------------------------------------------------------ */

  function gripIcon() {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("class", "icon");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const use = document.createElementNS(ns, "use");
    use.setAttribute("href", "#nb-icon-grip");
    svg.appendChild(use);
    return svg;
  }

  function buildRowEl(row) {
    const rowEl = el("div", "ly-row");
    rowEl.setAttribute("role", "option");
    rowEl.setAttribute("aria-selected", "false");
    rowEl.setAttribute("data-row-id", String(row.id));
    rowEl.tabIndex = -1;

    const grip = el("span", "ly-grip");
    grip.setAttribute("aria-hidden", "true");
    grip.appendChild(gripIcon());

    const type = el("span", "ly-type");
    type.textContent = row.typeLabel || "";

    const summary = el("span", "ly-summary");
    if (row.summaryEmpty) summary.classList.add("is-empty");
    summary.textContent = row.summary || "";
    summary.title = row.summary || "";

    rowEl.appendChild(grip);
    rowEl.appendChild(type);
    rowEl.appendChild(summary);
    return rowEl;
  }

  function buildRowElements() {
    if (listEl) listEl.textContent = "";
    rowEls.clear();
    if (!state) return;
    state.rows.forEach((row) => {
      const node = buildRowEl(row);
      rowEls.set(row.id, node);
      if (listEl) listEl.appendChild(node);
    });
  }

  function renderOrder() {
    if (!state || !listEl) return;
    state.rows.forEach((row) => {
      const node = rowElOf(row.id);
      if (node) listEl.appendChild(node);
    });
    paintRows();
  }

  function paintRows() {
    if (!state) return;
    const n = state.rows.length;
    state.rows.forEach((row, i) => {
      const node = rowElOf(row.id);
      if (!node) return;
      const current = row.id === state.focusId;
      node.setAttribute("aria-posinset", String(i + 1));
      node.setAttribute("aria-setsize", String(n));
      node.setAttribute("aria-selected", current ? "true" : "false");
      node.tabIndex = current ? 0 : -1;
      node.classList.toggle("is-current", current);
    });
  }

  /* --- status and toolbar ------------------------------------------ */

  function countsText() {
    if (!state) return "";
    const n = state.rows.length;
    const i = indexOfId(state.focusId) + 1;
    return count(n, "block") + " · Block " + i + " of " + n;
  }

  function showStatus(result) {
    if (!statusEl) return;
    const counts = countsText();
    statusEl.textContent = result ? counts + " — " + result : counts;
  }

  function showRaw(text) {
    if (statusEl) statusEl.textContent = text;
  }

  function toolReasons() {
    const reasons = {};
    if (!state) return reasons;
    const n = state.rows.length;
    const idx = indexOfId(state.focusId);
    if (idx <= 0) {
      reasons["ly-move-up"] = REASON.up;
      reasons["ly-move-top"] = REASON.top;
    }
    if (idx < 0 || idx >= n - 1) {
      reasons["ly-move-down"] = REASON.down;
      reasons["ly-move-bottom"] = REASON.bottom;
    }
    return reasons;
  }

  function syncToolbar() {
    if (!overlayEl) return;
    const reasons = state && !state.stale ? toolReasons() : {};
    TOOLS.forEach((tool) => {
      const node = byId(tool.id);
      if (!node) return;
      const reason = state && state.stale ? STALE_CAUSE : (reasons[tool.id] || "");
      if (reason) node.setAttribute("aria-disabled", "true");
      else node.removeAttribute("aria-disabled");
      node.setAttribute("aria-label",
        reason ? tool.name + ". " + reason : tool.name);
      node.title = tool.name + " (" + tool.chord + ")" +
        (reason ? " — " + reason : "");
    });
  }

  function onToolClick(id) {
    if (!state || drag) return;
    if (state.stale) { showRaw(STALE_CAUSE); return; }
    if (!isLive()) { goStale(); return; }
    const reason = toolReasons()[id];
    if (reason) { showStatus(reason); return; }
    switch (id) {
      case "ly-move-up": moveRows("up"); break;
      case "ly-move-down": moveRows("down"); break;
      case "ly-move-top": moveRowsToEdge("top"); break;
      case "ly-move-bottom": moveRowsToEdge("bottom"); break;
      default: break;
    }
  }

  /* --- model -------------------------------------------------------- */

  function selectRow(id, opts) {
    if (!state) return false;
    const row = state.byId[id];
    if (!row) return false;
    state.focusId = row.id;
    paintRows();
    syncToolbar();
    if (!state.stale) showStatus("");
    if (opts && opts.focus) focusRow(row.id);
    return true;
  }

  function select(id) {
    return selectRow(Number(id), { focus: true });
  }

  function rebuildPlan() {
    if (!state) return null;
    const order = state.rows.map((row) => row.id);
    const nodes = state.rows.map((row) => row.node);
    const signature = order.join(",");
    return {
      order,
      nodes,
      signature,
      changed: signature !== state.openSignature,
    };
  }

  function currentSignature() {
    return state ? state.rows.map((row) => row.id).join(",") : "";
  }

  function afterMove(result) {
    if (!state) return;
    const keepFocus = !!(listEl && (listEl.contains(document.activeElement) ||
      (toolbarEl && toolbarEl.contains(document.activeElement))));
    renderOrder();
    paintRows();
    syncToolbar();
    showStatus(result);
    if (keepFocus) focusRow(state.focusId);
    if (hist) hist.capture("structural");
  }

  function moveRows(dir) {
    if (!state || state.stale || drag) return false;
    if (!isLive()) { goStale(); return false; }
    if (dir !== "up" && dir !== "down") return false;
    const idx = indexOfId(state.focusId);
    if (idx < 0) return false;
    const sign = dir === "up" ? -1 : 1;
    if (sign < 0 && idx === 0) { showStatus(REASON.up); return false; }
    if (sign > 0 && idx === state.rows.length - 1) {
      showStatus(REASON.down);
      return false;
    }
    const row = state.rows[idx];
    const target = idx + sign;
    state.rows.splice(idx, 1);
    state.rows.splice(target, 0, row);
    afterMove("Block moved to position " + (target + 1));
    return true;
  }

  function moveRowsToEdge(edge) {
    if (!state || state.stale || drag) return false;
    if (!isLive()) { goStale(); return false; }
    if (edge !== "top" && edge !== "bottom") return false;
    const idx = indexOfId(state.focusId);
    if (idx < 0) return false;
    const n = state.rows.length;
    if (edge === "top" && idx === 0) { showStatus(REASON.top); return false; }
    if (edge === "bottom" && idx === n - 1) {
      showStatus(REASON.bottom);
      return false;
    }
    const row = state.rows[idx];
    const target = edge === "top" ? 0 : n - 1;
    state.rows.splice(idx, 1);
    state.rows.splice(target, 0, row);
    afterMove("Block moved to position " + (target + 1));
    return true;
  }

  function moveBlock(from, before) {
    if (!state || state.stale || drag) return false;
    if (!isLive()) { goStale(); return false; }
    const fromId = Number(from);
    const fromRow = state.byId[fromId];
    if (!fromRow) return false;
    const beforeId = (before === null || before === undefined)
      ? null : Number(before);
    if (beforeId !== null) {
      if (beforeId === fromId) return false;
      if (!state.byId[beforeId]) return false;
    }
    const idx = indexOfId(fromId);
    if (idx < 0) return false;
    const rest = state.rows.filter((row) => row.id !== fromId);
    let at;
    if (beforeId === null) {
      at = rest.length;
    } else {
      at = rest.findIndex((row) => row.id === beforeId);
      if (at < 0) return false;
    }
    if (at === idx) return false;
    rest.splice(at, 0, fromRow);
    state.rows = rest;
    state.focusId = fromId;
    afterMove("Block moved to position " + (at + 1));
    return true;
  }

  /* --- liveness and stale ------------------------------------------- */

  function hybridActive() {
    return !!(NB.hybrid && NB.hybrid.isActive && NB.hybrid.isActive());
  }

  function isLive() {
    if (!state) return false;
    if (!hybridActive()) return false;
    if (!viewerContentEl) viewerContentEl = byId("viewer-content");
    if (!viewerContentEl ||
        viewerContentEl.getAttribute("contenteditable") !== "true") return false;
    const path = (NB.viewer && NB.viewer.getPath) ? NB.viewer.getPath() : "";
    if (!path || path !== state.path) return false;
    if (!NB.hybrid.layoutBaseline) return false;
    let base;
    try {
      base = NB.hybrid.layoutBaselineState
        ? NB.hybrid.layoutBaselineState({ liveness: true })
        : NB.hybrid.layoutBaseline({ rows: false, liveness: true });
    } catch (_) { return false; }
    if (!base || !base.ok) return false;
    const liveNodes = base.nodes ||
      (Array.isArray(base.rows) ? base.rows.map((row) => row.node) : null);
    const liveKeys = base.openKeys ||
      (Array.isArray(base.rows) ? base.rows.map((row) => row.openKey) : null);
    if (!Array.isArray(liveNodes) || !Array.isArray(liveKeys)) return false;
    if (liveNodes.length !== state.openNodes.length) return false;
    if (base.count != null && base.count !== liveNodes.length) return false;
    for (let i = 0; i < liveNodes.length; i++) {
      const openRow = state.byId[i];
      if (!openRow || liveNodes[i] !== state.openNodes[i] ||
          liveNodes[i] !== openRow.node) return false;
      if (liveKeys[i] !== openRow.openKey) return false;
    }
    return true;
  }

  function startObserver() {
    stopObserver();
    if (!state || !viewerContentEl ||
        typeof window.MutationObserver !== "function") return;
    state.observer = new window.MutationObserver(() => {
      if (!state || state.stale || state.applying) return;
      if (!hybridActive()) return;
      if (!isLive()) goStale();
    });
    state.observer.observe(viewerContentEl, { childList: true });
  }

  function stopObserver() {
    if (state && state.observer) {
      try { state.observer.disconnect(); } catch (_) {}
      state.observer = null;
    }
  }

  function goStale() {
    if (!state || state.stale) return;
    state.stale = true;
    abortDrag();
    stopObserver();
    if (noticeEl) noticeEl.hidden = false;
    if (listEl) listEl.setAttribute("aria-readonly", "true");
    if (applyBtn) {
      applyBtn.hidden = false;
      applyBtn.disabled = true;
    }
    if (cancelBtn) cancelBtn.disabled = false;
    syncToolbar();
    if (hist) hist.sync();
    showRaw(STALE_STATUS);
    if (cancelBtn) focusEl(cancelBtn);
  }

  /* --- focus return ------------------------------------------------- */

  function canHoldCaret(row, node) {
    if (row) {
      if (row.plugin) return false;
      if (row.kind === "rule" || row.kind === "table" ||
          row.kind === "figure" || row.kind === "plugin") return false;
      if (row.typeLabel === "Image") return false;
      return true;
    }
    if (!node) return false;
    const tag = node.tagName;
    if (tag === "HR" || tag === "TABLE" || tag === "FIGURE" || tag === "IMG") {
      return false;
    }
    if (node.matches && node.matches(".nb-rule")) return false;
    if (NB.blocks && NB.blocks.forElement && NB.blocks.forElement(node)) {
      return false;
    }
    return true;
  }

  function focusStaleBlock() {
    if (!viewerContentEl) viewerContentEl = byId("viewer-content");
    if (!viewerContentEl) return;
    let row = null;
    if (NB.hybrid && NB.hybrid.layoutBaseline) {
      try {
        const base = NB.hybrid.layoutBaseline();
        if (base && base.ok && base.rows && base.rows.length) row = base.rows[0];
      } catch (_) { /* fall through to the first element */ }
    }
    if (!row) {
      const node = viewerContentEl.firstElementChild;
      if (node) row = { node: node, kind: "other", typeLabel: "Block", plugin: null };
    }
    if (row && row.node && viewerContentEl.contains(row.node) &&
        canHoldCaret(row, row.node) && NB.hybrid && NB.hybrid.focusBlockStart) {
      try {
        NB.hybrid.focusBlockStart(row.node);
        return;
      } catch (_) { /* fall through to the root */ }
    }
    focusViewerContent();
  }

  function focusAfterApply(row) {
    if (!row || !row.node) return false;
    if (!viewerContentEl) viewerContentEl = byId("viewer-content");
    if (!viewerContentEl || !viewerContentEl.contains(row.node)) return false;
    if (NB.hybrid && NB.hybrid.focusBlockStart &&
        canHoldCaret(row, row.node)) {
      try {
        NB.hybrid.focusBlockStart(row.node);
        return true;
      } catch (_) { return false; }
    }
    return false;
  }

  /* --- commit / apply ----------------------------------------------- */

  function commitPlan(plan) {
    if (!plan || !viewerContentEl) return;
    const keep = new Set(plan.nodes);
    // Anything else at top level is a zero-byte artifact (caret placeholder
    // or empty paragraph/div). A changed Apply removes it.
    Array.from(viewerContentEl.children).forEach((child) => {
      if (!keep.has(child)) child.remove();
    });
    const marker = document.createComment("nb-layout-marker");
    viewerContentEl.appendChild(marker);
    plan.nodes.forEach((node) => {
      viewerContentEl.insertBefore(node, marker);
    });
    marker.remove();
  }

  function apply() {
    if (!state) return;
    if (state.stale) return;
    if (!isLive()) { goStale(); return; }
    const plan = rebuildPlan();
    if (!plan) return;
    const focusRowObj = state.byId[state.focusId] || state.rows[0] || null;
    if (plan.signature === state.openSignature) {
      closeWindow({ apply: true, focusRow: focusRowObj });
      return;
    }
    if (!NB.hybrid || !NB.hybrid.layoutPreflight) {
      showRaw(APPLY_FAILED);
      return;
    }
    let pre;
    try { pre = NB.hybrid.layoutPreflight(plan.nodes); }
    catch (_) { pre = { ok: false }; }
    if (!pre || !pre.ok) {
      showRaw(APPLY_FAILED);
      return;
    }
    if (NB.hybrid.clearSelection) NB.hybrid.clearSelection();
    if (NB.hybrid.flushPendingSnapshot) NB.hybrid.flushPendingSnapshot();
    const scrollTop = viewerScrollEl ? viewerScrollEl.scrollTop : 0;
    state.scrollTop = scrollTop;
    const savedHtml = viewerContentEl.innerHTML;
    state.applying = true;
    try {
      commitPlan(plan);
      if (NB.reassignHeadingIds) NB.reassignHeadingIds(viewerContentEl);
      if (NB.outline) {
        NB.outline.build(viewerContentEl);
        if (viewerScrollEl) NB.outline.startWatching(viewerScrollEl);
      }
      if (viewerScrollEl) viewerScrollEl.scrollTop = scrollTop;
      if (NB.hybrid.onContentChange) NB.hybrid.onContentChange();
    } catch (_) {
      viewerContentEl.innerHTML = savedHtml;
      if (NB.reassignHeadingIds) NB.reassignHeadingIds(viewerContentEl);
      if (NB.outline) NB.outline.build(viewerContentEl);
      // The rollback reparsed savedHtml, collapsing adjacent root text nodes.
      if (NB.hybrid && NB.hybrid.rebaseRootAux) NB.hybrid.rebaseRootAux();
      state.applying = false;
      goStale();
      return;
    }
    state.applying = false;
    closeWindow({ apply: true, focusRow: focusRowObj });
    if (viewerScrollEl) viewerScrollEl.scrollTop = scrollTop;
    if (!document.activeElement || document.activeElement === document.body) {
      focusViewerContent();
    }
  }

  function cancel() { closeWindow(); }

  /* --- history ------------------------------------------------------ */

  function snapshotState() {
    if (!state) return "";
    return JSON.stringify({
      order: state.rows.map((row) => row.id),
      focus: state.focusId,
    });
  }

  function restoreSnapshot(json) {
    if (!state || state.stale) return false;
    let snap;
    try { snap = JSON.parse(json); } catch (_) { return false; }
    if (!snap || !Array.isArray(snap.order)) return false;
    if (snap.order.length !== state.rows.length) return false;
    const seen = new Set();
    const rows = [];
    for (let i = 0; i < snap.order.length; i++) {
      const id = Number(snap.order[i]);
      if (!Number.isInteger(id) || seen.has(id)) return false;
      const row = state.byId[id];
      if (!row) return false;
      seen.add(id);
      rows.push(row);
    }
    state.rows = rows;
    let focusId = Number(snap.focus);
    if (!seen.has(focusId)) {
      const pos = snap.order.map(Number).indexOf(focusId);
      if (pos > 0 && rows[pos - 1]) focusId = rows[pos - 1].id;
      else if (rows.length) focusId = rows[0].id;
    }
    if (!seen.has(focusId) && rows.length) focusId = rows[0].id;
    state.focusId = focusId;
    const hadFocus = !!(listEl && listEl.contains(document.activeElement));
    renderOrder();
    paintRows();
    syncToolbar();
    showStatus("");
    if (rows.length && hadFocus) focusRow(state.focusId);
    return true;
  }

  /* --- open / close ------------------------------------------------- */

  function isOpen() { return !!overlayEl && !overlayEl.hidden; }

  function isStale() { return isOpen() && !!state && state.stale; }

  function open(opts) {
    const options = opts || {};
    if (!overlayEl) return false;
    if (isOpen()) {
      if (state && state.stale) {
        if (cancelBtn) focusEl(cancelBtn);
      } else if (state) {
        focusRow(state.focusId);
      }
      return true;
    }
    if (NB.auth && NB.auth.canWrite && !NB.auth.canWrite()) return false;
    if (!NB.hybrid || !NB.hybrid.isActive || !NB.hybrid.isActive()) return false;
    if (!viewerContentEl) viewerContentEl = byId("viewer-content");
    if (!viewerContentEl) return false;
    if (viewerContentEl.getAttribute("contenteditable") !== "true") {
      return false;
    }
    const path = (NB.viewer && NB.viewer.getPath) ? NB.viewer.getPath() : "";
    if (!path) return false;
    if (!NB.hybrid.layoutBaseline) return false;
    const base = NB.hybrid.layoutBaseline();
    if (!base || !base.ok || !base.rows || !base.rows.length) return false;

    abortDrag();
    disarmClickGuard();
    const rows = base.rows.map((r, i) => ({
      node: r.node,
      id: i,
      tokenIndex: r.tokenIndex != null ? r.tokenIndex : null,
      savedKey: r.savedKey != null ? r.savedKey : null,
      openKey: r.openKey,
      sourceRaw: r.sourceRaw != null ? r.sourceRaw : null,
      plugin: r.plugin || null,
      kind: r.kind,
      level: r.level,
      typeLabel: r.typeLabel,
      summary: r.summary,
      summaryEmpty: !!r.summaryEmpty,
    }));
    const byIdArr = [];
    rows.forEach((row) => { byIdArr[row.id] = row; });
    state = {
      rows: rows,
      byId: byIdArr,
      focusId: rows[0].id,
      openOrder: rows.map((row) => row.id),
      openSignature: rows.map((row) => row.id).join(","),
      openNodes: rows.map((row) => row.node),
      stale: false,
      applying: false,
      from: options.from === "bar" ? "bar" : "menu",
      observer: null,
      scrollTop: 0,
      path: path,
    };
    if (noticeEl) noticeEl.hidden = true;
    if (listEl) listEl.removeAttribute("aria-readonly");
    if (applyBtn) {
      applyBtn.hidden = false;
      applyBtn.disabled = false;
    }
    if (cancelBtn) cancelBtn.disabled = false;
    buildRowElements();
    if (hist) hist.reset();
    overlayEl.hidden = false;
    renderOrder();
    paintRows();
    syncToolbar();
    showStatus("");
    if (scrollEl) scrollEl.scrollTop = 0;
    const firstRow = rowElOf(state.focusId) || null;
    if (NB.dialog) {
      NB.dialog.open(overlayEl, {
        initialFocus: firstRow,
        fallbackFocus: viewerContentEl,
      });
    }
    focusRow(state.focusId);
    startObserver();
    return true;
  }

  function closeWindow(opts) {
    const options = opts || {};
    if (!overlayEl || !isOpen()) return false;
    const prev = state;
    abortDrag();
    disarmClickGuard();
    stopObserver();
    overlayEl.hidden = true;
    if (NB.dialog) NB.dialog.close(overlayEl);
    state = null;
    if (listEl) {
      listEl.textContent = "";
      listEl.removeAttribute("aria-readonly");
    }
    rowEls.clear();
    if (noticeEl) noticeEl.hidden = true;
    if (applyBtn) {
      applyBtn.hidden = false;
      applyBtn.disabled = false;
    }
    if (cancelBtn) cancelBtn.disabled = false;
    if (statusEl) statusEl.textContent = "";
    if (bodyEl) bodyEl.classList.remove("is-dragging");
    if (hist) hist.clear();

    if (options.clean) {
      focusViewerContent();
      return true;
    }
    if (options.apply) {
      if (!focusAfterApply(options.focusRow)) focusViewerContent();
      return true;
    }
    const wasStale = !!(prev && prev.stale);
    const from = options.from || (prev && prev.from) || "menu";
    if (wasStale) {
      focusStaleBlock();
    } else if (from === "bar") {
      const btn = entryBtn || (entryBtn = byId("layout-editor-btn"));
      if (btn) focusEl(btn);
      else focusViewerContent();
    } else {
      focusViewerContent();
    }
    return true;
  }

  /* --- drag --------------------------------------------------------- */

  function armClickGuard() {
    swallowClick = true;
    if (overlayEl) overlayEl.addEventListener("click", onGuardedClick, true);
  }

  function disarmClickGuard() {
    swallowClick = false;
    if (overlayEl) overlayEl.removeEventListener("click", onGuardedClick, true);
  }

  function onGuardedClick(e) {
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    disarmClickGuard();
  }

  function onWindowPointerDown() {
    if (swallowClick) disarmClickGuard();
  }

  function onListClick(e) {
    if (!state || swallowClick) return;
    const target = e.target;
    const rowEl = target && target.closest ? target.closest(".ly-row") : null;
    if (!rowEl || !listEl || !listEl.contains(rowEl)) return;
    const id = Number(rowEl.getAttribute("data-row-id"));
    if (!state.byId[id]) return;
    selectRow(id, { focus: true });
  }

  function onListPointerDown(e) {
    if (!state || drag) return;
    if (e.button !== undefined && e.button !== 0) return;
    const target = e.target;
    if (!target || !target.closest) return;
    const grip = target.closest(".ly-grip");
    if (!grip) return;
    const rowEl = grip.closest(".ly-row");
    if (!rowEl || !listEl || !listEl.contains(rowEl)) return;
    if (e.pointerType === "touch") return;
    if (state.stale) return;
    if (!isLive()) { goStale(); return; }
    const rowId = Number(rowEl.getAttribute("data-row-id"));
    if (!state.byId[rowId]) return;
    state.focusId = rowId;
    paintRows();
    syncToolbar();
    focusRow(rowId);
    pending = {
      pointerId: e.pointerId,
      rowId: rowId,
      x: e.clientX,
      y: e.clientY,
    };
    if (e.preventDefault) e.preventDefault();
  }

  function moveProxy(x, y) {
    if (!drag || !drag.proxy || !bodyEl) return;
    const bodyRect = bodyEl.getBoundingClientRect();
    const pw = drag.proxy.offsetWidth || 0;
    const ph = drag.proxy.offsetHeight || 0;
    let left = x - bodyRect.left + PROXY_OFFSET;
    let top = y - bodyRect.top + PROXY_OFFSET;
    const maxLeft = Math.max(0, bodyRect.width - pw);
    const maxTop = Math.max(0, bodyRect.height - ph);
    left = Math.min(Math.max(0, left), maxLeft);
    top = Math.min(Math.max(0, top), maxTop);
    drag.proxy.style.left = Math.round(left) + "px";
    drag.proxy.style.top = Math.round(top) + "px";
  }

  function slotAt(x, y) {
    if (!state || !listEl || !scrollEl || !drag) return null;
    const scrollRect = scrollEl.getBoundingClientRect();
    if (scrollRect.width > 0 && scrollRect.height > 0 &&
        (x < scrollRect.left || x > scrollRect.right ||
         y < scrollRect.top || y > scrollRect.bottom)) {
      return null;
    }
    const remaining = state.rows.filter((row) => row.id !== drag.rowId);
    let index = remaining.length;
    for (let i = 0; i < remaining.length; i++) {
      const node = rowElOf(remaining[i].id);
      if (!node) continue;
      const rect = node.getBoundingClientRect();
      if (!rect.height) continue;
      if (y < rect.top + rect.height / 2) { index = i; break; }
    }
    const beforeRow = remaining[index] || null;
    return {
      index: index,
      beforeId: beforeRow ? beforeRow.id : null,
      noop: index === drag.fromIndex,
      beforeRow: beforeRow,
      afterRow: index > 0 ? remaining[index - 1] : null,
    };
  }

  function drawLine(slot) {
    if (!drag || !drag.line) return;
    if (!slot || slot.noop) {
      drag.line.style.display = "none";
      return;
    }
    let topClient = null;
    if (slot.beforeRow) {
      const node = rowElOf(slot.beforeRow.id);
      if (node) {
        const rect = node.getBoundingClientRect();
        if (rect.height) topClient = rect.top;
      }
    } else if (slot.afterRow) {
      const node = rowElOf(slot.afterRow.id);
      if (node) {
        const rect = node.getBoundingClientRect();
        if (rect.height) topClient = rect.bottom;
      }
    }
    if (topClient === null || !scrollEl) {
      drag.line.style.display = "none";
      return;
    }
    const scrollRect = scrollEl.getBoundingClientRect();
    const top = topClient - scrollRect.top + scrollEl.scrollTop;
    drag.line.style.display = "";
    drag.line.style.top = Math.round(top - 1) + "px";
  }

  function updateDrag(x, y) {
    if (!drag) return;
    drag.lastX = x;
    drag.lastY = y;
    moveProxy(x, y);
    const slot = slotAt(x, y);
    drag.slot = slot;
    drag.valid = !!slot && !slot.noop;
    drag.beforeId = drag.valid ? slot.beforeId : null;
    drag.noop = !drag.valid;
    drawLine(slot);
  }

  function beginDrag(e, press) {
    if (!state || state.stale || drag) return;
    if (!isLive()) { goStale(); return; }
    const row = state.byId[press.rowId];
    if (!row) return;
    const rowEl = rowElOf(row.id);
    const line = el("div", "ly-drop-line");
    line.setAttribute("aria-hidden", "true");
    line.style.display = "none";
    if (scrollEl) scrollEl.appendChild(line);
    const proxy = el("div", "ly-proxy");
    proxy.setAttribute("aria-hidden", "true");
    proxy.textContent = row.summaryEmpty ? row.typeLabel : row.summary;
    if (bodyEl) bodyEl.appendChild(proxy);
    drag = {
      pointerId: e.pointerId,
      rowId: row.id,
      fromIndex: indexOfId(row.id),
      lastX: e.clientX,
      lastY: e.clientY,
      line: line,
      proxy: proxy,
      slot: null,
      valid: false,
      beforeId: null,
      noop: true,
      raf: null,
    };
    if (scrollEl) {
      try { scrollEl.setPointerCapture(e.pointerId); } catch (_) {}
    }
    if (rowEl) rowEl.classList.add("is-dragging");
    if (bodyEl) bodyEl.classList.add("is-dragging");
    if (document.body) document.body.classList.add("nb-ly-drag");
    updateDrag(e.clientX, e.clientY);
  }

  function endDrag(commit) {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (d.raf && window.cancelAnimationFrame) {
      try { window.cancelAnimationFrame(d.raf); } catch (_) {}
    }
    if (scrollEl) {
      try {
        if (scrollEl.releasePointerCapture) {
          scrollEl.releasePointerCapture(d.pointerId);
        }
      } catch (_) {}
    }
    if (d.line && d.line.parentNode) d.line.remove();
    if (d.proxy && d.proxy.parentNode) d.proxy.remove();
    const rowEl = rowElOf(d.rowId);
    if (rowEl) rowEl.classList.remove("is-dragging");
    if (bodyEl) bodyEl.classList.remove("is-dragging");
    if (document.body) document.body.classList.remove("nb-ly-drag");
    if (commit) armClickGuard();
    if (!commit || !state || state.stale) return;
    if (!d.valid) return;
    moveBlock(d.rowId, d.beforeId);
  }

  function abortDrag() {
    pending = null;
    if (drag) endDrag(false);
  }

  function stepScroll() {
    if (!drag) return;
    drag.raf = null;
    if (!scrollEl) return;
    const box = scrollEl.getBoundingClientRect();
    const y = drag.lastY;
    let delta = 0;
    if (y < box.top + AUTOSCROLL_EDGE) delta = -AUTOSCROLL_STEP;
    else if (y > box.bottom - AUTOSCROLL_EDGE) delta = AUTOSCROLL_STEP;
    if (!delta) return;
    if (scrollEl.scrollHeight <= scrollEl.clientHeight) return;
    const before = scrollEl.scrollTop;
    scrollEl.scrollTop = before + delta;
    if (scrollEl.scrollTop === before) return;
    updateDrag(drag.lastX, drag.lastY);
    scheduleScrollFrame();
  }

  function scheduleScrollFrame() {
    if (!drag || drag.raf) return;
    if (typeof window.requestAnimationFrame !== "function") return;
    drag.raf = window.requestAnimationFrame(stepScroll);
  }

  function autoScroll() {
    if (!drag || drag.raf || !scrollEl) return;
    if (scrollEl.scrollHeight <= scrollEl.clientHeight) return;
    const box = scrollEl.getBoundingClientRect();
    const y = drag.lastY;
    if (y >= box.top + AUTOSCROLL_EDGE && y <= box.bottom - AUTOSCROLL_EDGE) {
      return;
    }
    scheduleScrollFrame();
  }

  function onScrollPointerMove(e) {
    if (drag) {
      if (e.pointerId !== drag.pointerId) return;
      updateDrag(e.clientX, e.clientY);
      autoScroll();
      return;
    }
    if (!pending || e.pointerId !== pending.pointerId) return;
    if (e.buttons === 0) { pending = null; return; }
    const dx = e.clientX - pending.x;
    const dy = e.clientY - pending.y;
    if (Math.sqrt(dx * dx + dy * dy) < DRAG_THRESHOLD) return;
    const press = pending;
    pending = null;
    beginDrag(e, press);
  }

  function onScrollPointerUp(e) {
    if (pending && e.pointerId === pending.pointerId) pending = null;
    if (!drag || e.pointerId !== drag.pointerId) return;
    updateDrag(e.clientX, e.clientY);
    endDrag(true);
  }

  function onScrollPointerCancel(e) {
    if (pending && e.pointerId === pending.pointerId) pending = null;
    if (!drag || e.pointerId !== drag.pointerId) return;
    endDrag(false);
  }

  function onScrollCaptureLost(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    endDrag(false);
  }

  function onWindowPointerUp(e) {
    if (pending && e.pointerId === pending.pointerId) pending = null;
    if (!drag || e.pointerId !== drag.pointerId) return;
    updateDrag(e.clientX, e.clientY);
    endDrag(true);
  }

  function onWindowPointerCancel(e) {
    if (pending && e.pointerId === pending.pointerId) pending = null;
    if (!drag || e.pointerId !== drag.pointerId) return;
    endDrag(false);
  }

  /* --- keyboard ----------------------------------------------------- */

  function onOverlayKeydown(e) {
    if (!state) return;
    const key = e.key || "";
    if (drag) {
      if (key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        endDrag(false);
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.shiftKey && key.toLowerCase() === "z") {
        e.preventDefault();
        e.stopPropagation();
        endDrag(false);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancel();
      return;
    }
    if (e.altKey && (key === "ArrowUp" || key === "ArrowDown")) {
      e.preventDefault();
      e.stopPropagation();
      if (state.stale) { showRaw(STALE_CAUSE); return; }
      if (!isLive()) { goStale(); return; }
      const shift = e.shiftKey;
      if (key === "ArrowUp") {
        if (shift) moveRowsToEdge("top");
        else moveRows("up");
      } else {
        if (shift) moveRowsToEdge("bottom");
        else moveRows("down");
      }
      return;
    }
    if (key === "ArrowUp" || key === "ArrowDown" ||
        key === "Home" || key === "End") {
      const active = document.activeElement;
      if (!listEl || !(listEl.contains(active) || active === listEl)) return;
      e.preventDefault();
      e.stopPropagation();
      const idx = indexOfId(state.focusId);
      let next = idx;
      if (key === "ArrowUp") next = Math.max(0, idx - 1);
      else if (key === "ArrowDown") next = Math.min(state.rows.length - 1, idx + 1);
      else if (key === "Home") next = 0;
      else next = state.rows.length - 1;
      if (next >= 0 && state.rows[next]) {
        selectRow(state.rows[next].id, { focus: true });
      }
      return;
    }
    if (key === " " || key === "Enter" || key === "Spacebar") {
      const active = document.activeElement;
      if (listEl && (listEl.contains(active) || active === listEl)) {
        e.preventDefault();
        e.stopPropagation();
      }
      return;
    }
  }

  /* --- entry state -------------------------------------------------- */

  function entryReason() {
    if (!NB.hybrid || !NB.hybrid.layoutBaseline) return "";
    let base;
    try {
      base = NB.hybrid.layoutBaselineState
        ? NB.hybrid.layoutBaselineState()
        : NB.hybrid.layoutBaseline({ rows: false });
    } catch (_) { return ENTRY_COPY["not-active"]; }
    if (!base || !base.ok) {
      const reason = base && base.reason;
      return ENTRY_COPY[reason] || "";
    }
    return "";
  }

  function syncEntry() {
    if (!entryBtn) entryBtn = byId("layout-editor-btn");
    const btn = entryBtn;
    if (!btn) return;
    const reason = entryReason();
    if (reason) {
      btn.setAttribute("aria-disabled", "true");
      btn.setAttribute("aria-label", "Edit layout. " + reason);
      btn.title = "Edit layout — " + reason;
    } else {
      btn.removeAttribute("aria-disabled");
      btn.setAttribute("aria-label", "Edit layout");
      btn.title = "Edit layout";
    }
  }

  /* --- wiring ------------------------------------------------------- */

  function wire() {
    overlayEl = byId("layout-editor-overlay");
    if (!overlayEl) return;
    bodyEl = overlayEl.querySelector(".ly-body");
    scrollEl = overlayEl.querySelector(".ly-scroll");
    listEl = byId("ly-list");
    noticeEl = byId("layout-editor-notice");
    statusEl = byId("layout-editor-status");
    applyBtn = byId("layout-editor-apply");
    cancelBtn = byId("layout-editor-cancel");
    closeBtn = byId("layout-editor-close");
    toolbarEl = byId("ly-toolbar");
    entryBtn = byId("layout-editor-btn");
    viewerContentEl = byId("viewer-content");
    viewerScrollEl = byId("viewer-scroll");

    if (NB.editWindow) {
      hist = NB.editWindow.attach({
        overlay: overlayEl,
        prefix: "layout-editor",
        isOpen: isOpen,
        enabled: () => !!state && !state.stale && !state.applying && !drag,
        ownsKey: () => !drag,
        snapshot: snapshotState,
        restore: restoreSnapshot,
        onError: (msg) => showRaw(msg || NOT_RESTORED),
      });
    }

    overlayEl.addEventListener("keydown", onOverlayKeydown);
    overlayEl.addEventListener("click", (e) => {
      if (e.target === overlayEl) cancel();
    });
    if (closeBtn) closeBtn.addEventListener("click", cancel);
    if (cancelBtn) cancelBtn.addEventListener("click", cancel);
    if (applyBtn) applyBtn.addEventListener("click", apply);

    TOOLS.forEach((tool) => {
      const node = byId(tool.id);
      if (node) node.addEventListener("click", () => onToolClick(tool.id));
    });

    if (listEl) {
      listEl.addEventListener("click", onListClick);
      listEl.addEventListener("pointerdown", onListPointerDown);
    }
    if (scrollEl) {
      scrollEl.addEventListener("pointermove", onScrollPointerMove);
      scrollEl.addEventListener("pointerup", onScrollPointerUp);
      scrollEl.addEventListener("pointercancel", onScrollPointerCancel);
      scrollEl.addEventListener("lostpointercapture", onScrollCaptureLost);
    }
    window.addEventListener("pointerdown", onWindowPointerDown, true);
    window.addEventListener("pointerup", onWindowPointerUp);
    window.addEventListener("pointercancel", onWindowPointerCancel);
  }

  wire();

  if (NB.evt && NB.evt.on) {
    NB.evt.on("hybrid:rerendered", () => {
      if (!isOpen() || !state) return;
      if (!hybridActive()) return;
      if (!isLive()) goStale();
    });
    NB.evt.on("hybrid:exited", () => {
      if (!isOpen()) return;
      closeWindow({ clean: true });
    });
  }

  NB.layoutEditor = {
    open,
    close(opts) { return closeWindow(opts || {}); },
    isOpen,
    isStale,
    apply,
    cancel,
    _apply: apply,
    _cancel: cancel,
    moveRows,
    moveRowsToEdge,
    _moveBlock: moveBlock,
    getState() { return state; },
    rebuildPlan,
    _signature() {
      return {
        open: state ? state.openSignature : null,
        current: currentSignature(),
      };
    },
    _select: select,
    overlayEl() { return overlayEl; },
    _undo() { return hist ? hist.undo() : null; },
    _redo() { return hist ? hist.redo() : null; },
    _history() {
      return hist ? hist.info()
        : { mode: "stack", depth: 0, index: -1, canUndo: false, canRedo: false };
    },
    entryReason,
    syncEntry,
  };
})();
