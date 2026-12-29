/* mobile.js -- phone shell: mode mirror, drawer, Home, quick capture.
 *
 * The mode is decided by CSS (`--ui-mode` inside the phone media query in
 * style.css). This module reads that token, mirrors it to
 * `html[data-ui-mode]`, and owns the phone-only layers over the reader:
 * the side-panel drawer, the Home list, the capture sheet, and the mobile
 * settings sheet. Desktop never activates any of it.
 */
(function () {
  "use strict";
  window.NB = window.NB || {};

  // Device-local state that belongs to one workspace: the resume note and
  // the quick-capture draft must not leak between roots. The default
  // workspace (and a page without one) keeps the original keys
  // (`nb:mobileResume`, `nb:captureDraft`) so an upgrade keeps its resume
  // note and draft; only other workspaces are namespaced.
  const DEFAULT_WORKSPACE_ID = "default";
  function workspaceKey(base) {
    const id = (NB.workspaceId && NB.workspaceId()) || "";
    return (id && id !== DEFAULT_WORKSPACE_ID)
      ? "nb:" + id + ":" + base : "nb:" + base;
  }
  const resumeKey = () => workspaceKey("mobileResume");
  const draftKey  = () => workspaceKey("captureDraft");
  // v2 dropped `scroll`: the reading offset's only owner is nb:readpos
  // (viewer.js). A v1 entry is still read, so an installed PWA keeps its
  // Continue row across the upgrade.
  const RESUME_SCHEMA_VERSION = 2;
  const CAPTURE_PATH = "Inbox.md";
  const CAPTURE_BLOCK = "\n\n";
  const MENU_WIDTH = 196;
  const SVG_NS = "http://www.w3.org/2000/svg";
  // More-sheet drag to dismiss (docs/ui/mobile-more-sheet.md 4.1). A release
  // past a quarter of the sheet's height, or the 72 px floor for a short
  // sheet, closes it; slop is how far a pointer must move before the gesture
  // counts as a drag rather than a tap.
  const SHEET_DRAG_RATIO = 0.25;
  const SHEET_DRAG_MIN_PX = 72;
  const SHEET_DRAG_SLOP_PX = 8;
  // A boot that never settles (api.js has no request timeout) closes its hold
  // here and shows the failure card instead of a frozen card.
  const BOOT_HOLD_MAX_MS = 8000;

  // "drawer" | "capture" | "settings" | "views" | "edit" while a phone layer
  // is open.
  let layer = null;
  let layerHistory = false;
  let suppressHistory = false;
  let bootHistory = true;
  // The boot hold: from the first script execution until the restore settles,
  // the content column shows the waiting card instead of Home.
  let bootHold = true;
  let bootHoldTimer = 0;
  let sending = false;
  let sendFailed = false;
  let captureDirty = false;
  let draftTimer = 0;
  let booted = false;
  let bootDone = false;
  let lastMode = null;
  let syncedMode = null;
  let resizeTimer = 0;
  let serverOnline = true;
  let authLocked = false;
  let signingOut = false;
  // The element that opened the settings sheet, so focus returns to the
  // rail More button or the top-bar menu and never to a MouseEvent.
  let settingsOpener = null;
  // The live More-sheet drag, or null. One pointer at a time, and the
  // release's synthesised click is swallowed once after a real drag.
  let sheetDrag = null;
  let sheetDragBound = false;
  let swallowSheetClick = false;

  // Static shell nodes are captured once at load: notes render into the
  // viewer before these ids in document order, so a lazy getElementById can
  // return a note's element with the same id.
  const shell = {
    title: document.getElementById("mobile-title"),
    viewerContent: document.getElementById("viewer-content"),
    viewerScroll: document.getElementById("viewer-scroll"),
    captureInput: document.getElementById("capture-input"),
    captureSend: document.getElementById("capture-send"),
    captureStatus: document.getElementById("capture-status"),
    captureSheet: document.getElementById("capture-sheet"),
    captureClose: document.getElementById("capture-close"),
    scrim: document.getElementById("mobile-scrim"),
    home: document.getElementById("mobile-home"),
    loading: document.getElementById("mobile-loading"),
    state: document.getElementById("mobile-state"),
    settings: document.getElementById("mobile-settings"),
    viewsSheet: document.getElementById("mobile-views-sheet"),
    more: document.getElementById("mobile-more"),
    moreBtn: document.getElementById("activity-more-btn"),
    captureBtn: document.getElementById("mobile-capture"),
    backBtn: document.getElementById("back-btn"),
    sidePanel: document.getElementById("side-panel"),
    menu: document.getElementById("nb-menu"),
  };
  let drawerStatusEl = null;

  /* --- mode ---------------------------------------------------------- */
  function readMode() {
    try {
      const token = getComputedStyle(document.documentElement)
        .getPropertyValue("--ui-mode").trim();
      if (token) return token;
    } catch (_) { /* jsdom / no stylesheet: fall through */ }
    return document.documentElement.dataset.uiMode || "desktop";
  }

  function isOn() { return readMode() === "phone"; }

  function refreshMode() {
    const mode = readMode();
    const previousMode = lastMode;
    lastMode = mode;
    const root = document.documentElement;
    const changed = root.dataset.uiMode !== mode;
    root.dataset.uiMode = mode;
    const status = (NB.auth && NB.auth.status) ? NB.auth.status() : null;
    authLocked = !!(status && status.enabled && !status.role);
    if (changed) NB.evt.emit("mobile:mode", { mode });
    syncChrome();
    // Desktop boot -> phone shell later (resize/rotation): seed history
    // for the visible note or Home. Idempotent when already seeded.
    if (mode === "phone" && previousMode && previousMode !== "phone" && bootDone) {
      seedPhoneHistory();
      // A desktop WYSIWYG session that rotates into the phone shell needs
      // its back layer (syncChrome relabels the action group).
      if (NB.hybrid && NB.hybrid.isActive && NB.hybrid.isActive()) {
        setLayer("edit");
      }
    }
    return mode;
  }

  function onResize() {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(refreshMode, 150);
  }

  /* --- small helpers ------------------------------------------------- */
  function basename(path) {
    if (!path) return "";
    const i = path.lastIndexOf("/");
    return i < 0 ? path : path.slice(i + 1);
  }

  function lsGet(key) {
    try { return localStorage.getItem(key); } catch (_) { return null; }
  }
  function lsSet(key, value) {
    try { localStorage.setItem(key, value); } catch (_) { /* quota/private */ }
  }
  function lsRemove(key) {
    try { localStorage.removeItem(key); } catch (_) { /* ignore */ }
  }

  function treeHas(tree, path) {
    for (const node of tree || []) {
      if (node.path === path) return true;
      if (node.children && treeHas(node.children, path)) return true;
    }
    return false;
  }

  function notify(message, cls) {
    if (NB.app && NB.app.notify) NB.app.notify(message, 2400, cls);
  }

  // A denied write is the default: with auth.js missing, nobody can write.
  function canWrite() {
    return !!(NB.auth && NB.auth.canWrite && NB.auth.canWrite());
  }

  /* --- title --------------------------------------------------------- */
  function setTitle(path) {
    const el = shell.title;
    if (!el) return;
    const site = (NB.app && NB.app.getSiteTitle) ? NB.app.getSiteTitle() : "Notebook";
    el.textContent = path ? basename(path) : site;
    el.title = path || "";
    el.setAttribute("aria-label", path
      ? "Note " + basename(path) + " — browse notes"
      : "Browse notes");
  }

  /* --- resume + draft storage ---------------------------------------- */
  function readResume() {
    const raw = lsGet(resumeKey());
    if (!raw) return null;
    try {
      const v = JSON.parse(raw);
      if (!v || typeof v.path !== "string" || !v.path) return null;
      // v1 stored `scroll` beside the path; only the path is read now.
      if (v.v !== RESUME_SCHEMA_VERSION && v.v !== 1) return null;
      return { path: v.path };
    } catch (_) { return null; }
  }

  function activePath() {
    return (NB.tabs && NB.tabs.getActive) ? NB.tabs.getActive() : null;
  }

  function saveResumeNow() {
    const path = activePath();
    if (!path) return;
    lsSet(resumeKey(), JSON.stringify({ v: RESUME_SCHEMA_VERSION, path }));
  }

  function saveDraftNow() {
    // Never touch storage on a fresh load: an empty, unopened textarea must
    // not wipe a draft saved by an earlier visit.
    if (layer !== "capture" && !captureDirty) return;
    const input = shell.captureInput;
    if (!input) return;
    const v = input.value;
    if (v) lsSet(draftKey(), v);
    else lsRemove(draftKey());
  }

  function scheduleDraft() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(saveDraftNow, 300);
  }

  /* --- layers (drawer / capture / settings) -------------------------- */
  function updateScrim() {
    const scrim = shell.scrim;
    // Edit mode is a history layer but not a modal: the note stays live
    // underneath, so it gets no scrim.
    if (scrim) scrim.hidden = !layer || layer === "edit";
  }

  function showLayerUi(kind) {
    document.body.classList.toggle("drawer-open", kind === "drawer");
    if (kind === "drawer" && shell.sidePanel) {
      shell.sidePanel.setAttribute("role", "dialog");
      shell.sidePanel.setAttribute("aria-modal", "true");
      shell.sidePanel.setAttribute("aria-label", "Side panel");
    }
    document.body.classList.toggle("capture-open", kind === "capture");
    document.body.classList.toggle("settings-open", kind === "settings");
    document.body.classList.toggle("views-open", kind === "views");
    document.body.classList.toggle("edit-open", kind === "edit");
    if (kind === "edit" && window.NB && NB.editbar && NB.editbar.reflow) {
      NB.editbar.reflow();
    }
    // The More button advertises its own sheet; this function is the one
    // owner of every layer transition, so the attribute cannot go stale.
    if (shell.moreBtn) {
      shell.moreBtn.setAttribute("aria-expanded",
        kind === "views" ? "true" : "false");
    }
    if (kind === "capture") {
      const sheet = shell.captureSheet;
      if (sheet) sheet.hidden = false;
    } else if (kind === "settings") {
      const sheet = shell.settings;
      if (sheet) sheet.hidden = false;
    } else if (kind === "views") {
      const sheet = shell.viewsSheet;
      // A closed sheet must open at rest, never with a gesture's offset left
      // on it.
      if (sheet) {
        sheet.style.removeProperty("transform");
        sheet.hidden = false;
      }
    }
    updateScrim();
  }

  function hideLayerUi(kind) {
    document.body.classList.remove(
      "drawer-open", "capture-open", "settings-open", "views-open", "edit-open");
    delete document.body.dataset.drawerView;
    if (shell.moreBtn) shell.moreBtn.setAttribute("aria-expanded", "false");
    if (shell.sidePanel) {
      shell.sidePanel.removeAttribute("role");
      shell.sidePanel.removeAttribute("aria-modal");
      shell.sidePanel.removeAttribute("aria-label");
    }
    if (kind === "capture") {
      const sheet = shell.captureSheet;
      if (sheet) sheet.hidden = true;
    } else if (kind === "settings") {
      const sheet = shell.settings;
      // The page is rebuilt on every open, so nothing phone-only may survive
      // a close -- a mode flip to desktop would leave the nodes in the DOM.
      if (sheet) { sheet.hidden = true; sheet.innerHTML = ""; }
    } else if (kind === "views") {
      // The drag owns the sheet's inline transform and its window listeners;
      // this is the one teardown every close path reaches, so a scrim tap, a
      // row, auth, a mode flip or a hardware back can never leave either.
      resetSheetDrag();
      swallowSheetClick = false;
      const sheet = shell.viewsSheet;
      if (sheet) sheet.hidden = true;
    }
    updateScrim();
  }

  function focusOpener(kind) {
    const el = kind === "capture" ? shell.captureBtn
      : kind === "views" ? shell.moreBtn
      : kind === "settings" ? (settingsOpener || shell.more)
      : kind === "edit" ? shell.more
      : shell.title;
    if (el && !el.hidden) { try { el.focus({ preventScroll: true }); } catch (_) {} }
  }

  function setLayer(kind) {
    if (!isOn()) return;
    if (layer && layer !== kind) hideLayerUi(layer);
    layer = kind;
    if (!layerHistory) {
      try {
        history.pushState({ nbLayer: kind }, "", location.href);
        layerHistory = true;
      } catch (_) { layerHistory = false; }
    }
    showLayerUi(kind);
    // The back button is enabled while a layer is open, even with no note.
    updateHome();
  }

  function closeLayerNow(restoreFocus, opts) {
    const kind = layer;
    if (!kind) return;
    if (kind === "capture" && !(opts && opts.skipDraft)) saveDraftNow();
    layer = null;
    layerHistory = false;
    hideLayerUi(kind);
    if (kind === "capture" || kind === "settings") updateKeyboardInset();
    if (kind === "edit") exitEditSession();
    if (restoreFocus !== false) focusOpener(kind);
    updateHome();
  }

  // Leave WYSIWYG mode through the same save path a tab switch uses: an
  // autosave flush when autosave is on, otherwise a stashed draft with the
  // Recover bar, so a phone back gesture never discards typed text. A 401
  // or a desktop mode flip skips the write.
  function exitEditSession() {
    if (!isOn()) return;
    if (!(NB.hybrid && NB.hybrid.isActive && NB.hybrid.isActive())) return;
    if (NB.auth && NB.auth.isLocked && NB.auth.isLocked()) {
      NB.hybrid.exit(false);
      return;
    }
    const done = NB.hybrid.commitForTabSwitch();
    Promise.resolve(done).then((ok) => {
      // A failed save keeps the session open; restore its layer so the
      // phone toolbar and the back step come back instead of leaving a
      // half-torn-down editor.
      if (ok === false && isOn() && layer !== "edit") setLayer("edit");
    }).catch(() => {});
  }

  // Close through the history entry so browser/hardware back and the UI
  // controls (scrim, ×, Esc) all take the same path.
  function requestCloseLayer() {
    if (!layer) return false;
    if (layer === "capture") saveDraftNow();
    let state = null;
    try { state = history.state; } catch (_) {}
    // A note open or Home rewrote the entry out from under the layer (an
    // empty session switch does this); there is no layer entry left to pop.
    if (layerHistory && state && state.nbLayer) {
      try { history.back(); return true; }
      catch (_) { /* fall through to a direct close */ }
    }
    closeLayerNow();
    return true;
  }

  function closeTopLayer() {
    const menu = shell.menu;
    if (menu && !menu.hidden) { NB.menu.close(); return true; }
    return requestCloseLayer();
  }

  // The top-bar back control on a phone: close the top layer, then use
  // the viewer's visit stack, then fall back to browser history (previous
  // note / Home).
  function back() {
    // Browser history is the only navigator on a phone. A layer consumes
    // its own entry; everything else is one history.back() and is handled
    // in popstate.
    if (closeTopLayer()) return true;
    try { history.back(); return true; }
    catch (_) { return false; }
  }

  /* --- drawer -------------------------------------------------------- */
  /* The drawer's view hosts. The status row (#mobile-drawer-status) is a
   * plain child of #side-panel, not a view, so every lookup here filters to
   * .side-panel-view rather than taking the first or last child. */
  function drawerViews() {
    const panel = shell.sidePanel;
    if (!panel) return [];
    return Array.prototype.filter.call(panel.children, (el) =>
      el.classList && el.classList.contains("side-panel-view"));
  }

  function drawerView() {
    const views = drawerViews();
    for (const view of views) {
      if (!view.hidden) return view;
    }
    return views.length ? views[0] : null;
  }

  function focusDrawer() {
    const view = drawerView();
    if (!view) return;
    if (view.dataset.view === "search") {
      const input = view.querySelector(".search-panel-input");
      if (input) { try { input.focus({ preventScroll: true }); } catch (_) {} return; }
    }
    const btns = view.querySelectorAll(".collapse-btn");
    const close = view.querySelector("#sidebar-collapse") || btns[btns.length - 1];
    if (close) { try { close.focus({ preventScroll: true }); } catch (_) {} }
  }

  function openDrawer(viewId) {
    if (!isOn()) return;
    if (viewId && NB.activity && NB.activity.activate) {
      const ok = NB.activity.activate(viewId, false);
      if (!ok && NB.activity.visible) {
        const firstVisible = NB.activity.visible()[0];
        if (firstVisible) NB.activity.activate(firstVisible, false);
      }
    }
    const active = (NB.activity && NB.activity.getActive) ? NB.activity.getActive() : null;
    if (!active) return;
    setLayer("drawer");
    // After setLayer: entering from another layer runs hideLayerUi first,
    // which clears the attribute.
    document.body.dataset.drawerView = active;
    checkServer();
    // The shared sessions and bookmarks may have changed on another device
    // while this page was open. One conditional read refreshes the drawer;
    // the phone runs no timer (AC73).
    if (NB.sync && NB.sync.resume) NB.sync.resume();
    setTimeout(focusDrawer, 220);
  }

  function closeDrawer() {
    if (layer === "drawer") requestCloseLayer();
  }

  function isDrawerOpen() {
    return layer === "drawer";
  }

  /* --- capture ------------------------------------------------------- */
  function updateSend() {
    const send = shell.captureSend;
    const input = shell.captureInput;
    if (!send || !input) return;
    if (sending) {
      send.disabled = true;
      send.textContent = "Sending\u2026";
      return;
    }
    send.disabled = !input.value.trim();
    send.textContent = sendFailed ? "Retry" : "Send";
  }

  function updateKeyboardInset() {
    const vv = window.visualViewport;
    let inset = 0;
    if (isOn() && vv) {
      inset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    }
    document.documentElement.style.setProperty("--m-kb", inset + "px");
  }

  function openCapture() {
    if (!isOn()) return;
    if (NB.auth && NB.auth.canWrite && !NB.auth.canWrite()) {
      notify("Not allowed for this role", "warn");
      return;
    }
    const input = shell.captureInput;
    if (input) {
      const draft = lsGet(draftKey());
      if (draft !== null && draft !== "") input.value = draft;
    }
    sendFailed = false;
    captureDirty = false;
    setLayer("capture");
    updateSend();
    updateKeyboardInset();
    setTimeout(() => {
      if (input) { try { input.focus({ preventScroll: true }); } catch (_) {} }
      updateKeyboardInset();
    }, 80);
  }

  function captureErrorText(e) {
    const msg = (e && e.message) || "Send failed";
    return /forbidden/i.test(msg) ? "Not allowed for this role" : msg;
  }

  async function sendCapture() {
    if (sending) return;
    const input = shell.captureInput;
    const status = shell.captureStatus;
    if (!input) return;
    const text = input.value.trim();
    if (!text) return;
    if (NB.auth && NB.auth.canWrite && !NB.auth.canWrite()) {
      if (status) status.textContent = "Not allowed for this role";
      notify("Not allowed for this role", "warn");
      return;
    }
    sending = true;
    sendFailed = false;
    input.readOnly = true;
    if (status) status.textContent = "";
    updateSend();
    try {
      await NB.api.appendFile(CAPTURE_PATH, CAPTURE_BLOCK + text + "\n", true);
      lsRemove(draftKey());
      input.value = "";
      sending = false;
      sendFailed = false;
      captureDirty = false;
      input.readOnly = false;
      updateSend();
      requestCloseLayer();
      notify("Saved to " + CAPTURE_PATH);
      if (NB.sidebar && NB.sidebar.refresh) NB.sidebar.refresh();
    } catch (e) {
      sending = false;
      sendFailed = true;
      input.readOnly = false;
      updateSend();
      if (status) status.textContent = captureErrorText(e);
    }
  }

  /* --- Home ---------------------------------------------------------- */
  // One glyph builder for Home and the More sheet, mirroring renderBar(): an
  // nb-icon-* id becomes an <svg><use> sprite, any other icon is the
  // registered text glyph. A view has one icon on the rail, Home and More.
  function glyphEl(icon, cls) {
    if (typeof icon === "string" && icon.indexOf("nb-icon-") === 0) {
      const svg = document.createElementNS(SVG_NS, "svg");
      svg.setAttribute("class", cls);
      svg.setAttribute("aria-hidden", "true");
      svg.setAttribute("focusable", "false");
      const use = document.createElementNS(SVG_NS, "use");
      use.setAttribute("href", "#" + icon);
      svg.appendChild(use);
      return svg;
    }
    const span = document.createElement("span");
    span.className = cls;
    span.setAttribute("aria-hidden", "true");
    span.textContent = icon || "?";
    return span;
  }

  function homeRow(icon, label, meta, handler) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "mobile-home-row";
    const i = document.createElement("span");
    i.className = "mhr-icon";
    i.setAttribute("aria-hidden", "true");
    i.appendChild(glyphEl(icon, "icon"));
    const l = document.createElement("span");
    l.className = "mhr-label";
    l.textContent = label;
    btn.append(i, l);
    if (meta) {
      const m = document.createElement("span");
      m.className = "mhr-meta";
      m.textContent = meta;
      btn.appendChild(m);
    }
    btn.addEventListener("click", handler);
    return btn;
  }

  function openResume() {
    const resume = readResume();
    if (!resume) return;
    const tree = (NB.sidebar && NB.sidebar.getTree) ? NB.sidebar.getTree() : [];
    if (!treeHas(tree, resume.path)) {
      // M7.4: a deleted Continue target lands on Home with a one-line
      // notice, not the full not-found screen.
      lsRemove(resumeKey());
      hideState();
      renderHome();
      notify("That note is no longer available.");
      return;
    }
    NB.evt.emit("file:open-request", resume.path);
  }

  // M10.7: Home names the session it is showing. Read-only, from the live
  // model; no new state and no stored key.
  function homeSubtitle() {
    let name = "";
    if (NB.tabs && NB.tabs.getSessionList && NB.tabs.getActiveSessionId) {
      const id = NB.tabs.getActiveSessionId();
      const list = NB.tabs.getSessionList() || [];
      const session = list.find((s) => s && s.id === id);
      name = (session && session.name) || "";
    }
    return name
      ? name + " \u00B7 Read or capture a note."
      : "Read or capture a note.";
  }

  function renderHome() {
    const home = shell.home;
    if (!home) return;
    home.innerHTML = "";
    const site = (NB.app && NB.app.getSiteTitle) ? NB.app.getSiteTitle() : "Notebook";
    const title = document.createElement("h1");
    title.className = "mobile-home-title";
    title.textContent = site;
    const sub = document.createElement("p");
    sub.className = "mobile-home-sub";
    sub.textContent = homeSubtitle();
    home.append(title, sub);

    const list = document.createElement("div");
    list.className = "mobile-home-list";
    list.appendChild(homeRow("nb-icon-search", "Search", "", () => openDrawer("search")));

    const resume = readResume();
    if (resume) {
      list.appendChild(homeRow("nb-icon-file", "Continue", basename(resume.path), openResume));
    }
    list.appendChild(homeRow("nb-icon-bookmark", "Bookmarks", "", () => openDrawer("bookmarks")));
    list.appendChild(homeRow("nb-icon-clock", "Recent", "", () => openDrawer("recent")));
    list.appendChild(homeRow("nb-icon-explorer", "Browse", "", () => openDrawer("explorer")));
    home.appendChild(list);

    const sep = document.createElement("div");
    sep.className = "mobile-home-sep";
    home.appendChild(sep);
    // A wrapper, not the bare function: the handler is called with a
    // MouseEvent, which must never be recorded as the focus opener.
    home.appendChild(homeRow("nb-icon-settings", "Settings", "", () => openSettings()));
  }

  function updateHome() {
    const home = shell.home;
    if (!home) return;
    const active = activePath();
    // "No tab open yet" is not "no note": until the boot settles, the content
    // column is still waiting for the restore's note. Home is the answer to
    // "no note", so it paints only after the hold closes.
    const settled = isOn() && !authLocked && !active;
    const show = settled && !bootHold;
    home.hidden = !show;
    const loading = shell.loading;
    if (loading) loading.hidden = !(settled && bootHold);
    if (isOn()) {
      const back = shell.backBtn;
      // A layer is closable too: More is reachable from Home, and back is
      // the only close control there besides the scrim.
      if (back) back.disabled = !active && !layer;
    }
    if (show) renderHome();
  }

  function clearBootHoldTimer() {
    clearTimeout(bootHoldTimer);
    bootHoldTimer = 0;
  }

  /* Open the hold and bound it. Idempotent: a second call replaces the timer
   * rather than stacking one, so every hold open gets a full bound (a hold
   * re-opened by beginBoot() must not inherit the first one's remainder). The
   * bound is the phone's alone: the desktop has no card to unstick, and the
   * flag it sets is what a rotation into the phone shell shows. */
  function armBootHold() {
    bootHold = true;
    if (!isOn()) return;
    clearBootHoldTimer();
    bootHoldTimer = setTimeout(() => {
      releaseBootHold();
      showUnreachable();
    }, BOOT_HOLD_MAX_MS);
  }

  function releaseBootHold() {
    bootHold = false;
    clearBootHoldTimer();
    updateHome();
  }

  /* --- failure / not-found state ------------------------------------- */
  function showState(opts) {
    const host = shell.state;
    if (!host) return;
    host.innerHTML = "";
    const glyph = document.createElement("div");
    glyph.className = "mobile-state-glyph";
    glyph.setAttribute("aria-hidden", "true");
    glyph.textContent = "\u26A0";
    const title = document.createElement("h2");
    title.className = "mobile-state-title";
    title.textContent = opts.title || "Can't reach the server";
    host.append(glyph, title);
    if (opts.path) {
      const p = document.createElement("code");
      p.className = "mobile-state-path";
      p.textContent = opts.path;
      host.appendChild(p);
    }
    if (opts.message) {
      const msg = document.createElement("p");
      msg.className = "mobile-state-msg";
      msg.textContent = opts.message;
      host.appendChild(msg);
    }
    if (opts.actions && opts.actions.length) {
      const row = document.createElement("div");
      row.className = "mobile-state-actions";
      for (const action of opts.actions) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "mobile-state-btn" + (action.secondary ? " secondary" : "");
        btn.textContent = action.label;
        btn.addEventListener("click", action.handler);
        row.appendChild(btn);
      }
      host.appendChild(row);
    }
    host.hidden = false;
    if (opts.retry) host.dataset.retry = "1";
  }

  function hideState() {
    const host = shell.state;
    if (host) host.hidden = true;
  }

  // M8: a transport failure is never a note or a sign-in prompt. Say there
  // is no cache and offer one retry of the page.
  function showUnreachable() {
    showState({
      title: "Can't reach the server",
      message: "Nothing is cached on this phone. Check the server, then retry.",
      actions: [{ label: "Retry", handler: () => {
        try { window.location.reload(); } catch (_) {}
      } }],
    });
  }

  function showNotFound(path) {
    showState({
      title: "Note not found",
      path,
      message: "This note is not in the notebook.",
      actions: [
        { label: "Browse", handler: () => { hideState(); openDrawer("explorer"); } },
        { label: "Home", secondary: true, handler: () => {
          hideState();
          if (NB.tabs && NB.tabs.clearAll) NB.tabs.clearAll();
          releaseBootHold();
          replaceWithHome();
          updateHome();
        } },
      ],
    });
  }

  /* --- mobile settings ----------------------------------------------- */
  function serverLabel() {
    return serverOnline ? "Online" : "Offline";
  }

  function statusDot(extraClass) {
    const dot = document.createElement("span");
    dot.className = "status-dot" + (serverOnline ? "" : " offline") + (extraClass ? " " + extraClass : "");
    dot.setAttribute("aria-hidden", "true");
    return dot;
  }

  // The four segments, in tab order. Each id names its tab and panel.
  const SETTINGS_TABS = [
    { id: "appearance", label: "Appearance" },
    { id: "rail", label: "Rail" },
    { id: "wallpaper", label: "Wallpaper" },
    { id: "server", label: "Server" },
  ];
  // The selected segment outlives a close, so reopening within the page lands
  // where the user left off. A reload rebuilds this module and resets it.
  let settingsTab = "appearance";

  // Accent colour options, in the desktop swatch order (themes.md §1).
  const ACCENT_OPTIONS = [
    { label: "Blue", value: "blue" },
    { label: "Red", value: "red" },
    { label: "Orange", value: "orange" },
    { label: "Yellow", value: "yellow" },
    { label: "Green", value: "green" },
    { label: "Teal", value: "teal" },
    { label: "Violet", value: "violet" },
    { label: "Pink", value: "pink" },
  ];

  function accentSwatches(current, onPick) {
    const wrap = document.createElement("div");
    wrap.className = "mobile-accent-options";
    wrap.setAttribute("role", "group");
    wrap.setAttribute("aria-label", "Accent colour");
    for (const opt of ACCENT_OPTIONS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mobile-accent-swatch";
      btn.dataset.swatch = opt.value;
      btn.setAttribute("aria-label", opt.label);
      btn.setAttribute("title", opt.label);
      const on = opt.value === current;
      btn.classList.toggle("on", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
      const dot = document.createElement("span");
      dot.className = "mobile-accent-dot";
      dot.dataset.swatch = opt.value;
      dot.setAttribute("aria-hidden", "true");
      btn.appendChild(dot);
      btn.addEventListener("click", () => {
        wrap.querySelectorAll("button").forEach((b) => {
          b.classList.remove("on");
          b.setAttribute("aria-pressed", "false");
        });
        btn.classList.add("on");
        btn.setAttribute("aria-pressed", "true");
        onPick(opt.value);
      });
      wrap.appendChild(btn);
    }
    return wrap;
  }

  function segmented(label, options, current, onPick) {
    const wrap = document.createElement("div");
    wrap.className = "mobile-settings-seg";
    wrap.setAttribute("role", "group");
    wrap.setAttribute("aria-label", label);
    for (const opt of options) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = opt.label;
      btn.classList.toggle("on", opt.value === current);
      btn.setAttribute("aria-pressed", opt.value === current ? "true" : "false");
      btn.addEventListener("click", () => {
        wrap.querySelectorAll("button").forEach(b => {
          b.classList.remove("on");
          b.setAttribute("aria-pressed", "false");
        });
        btn.classList.add("on");
        btn.setAttribute("aria-pressed", "true");
        onPick(opt.value);
      });
      wrap.appendChild(btn);
    }
    return wrap;
  }

  function adminOnly() {
    const el = document.createElement("span");
    el.className = "mobile-settings-admin";
    el.textContent = "Admin only";
    return el;
  }

  // The grabber and the head every bottom sheet shares: a drag hint, the
  // title, and the 44 px close. Only the head class, title and close label
  // differ between the sheets. The settings page is not a sheet, so it omits
  // the grabber with `{ grabber: false }`.
  function sheetHead(headClass, titleText, titleId, closeLabel, opts) {
    const nodes = [];
    if (!(opts && opts.grabber === false)) {
      const grab = document.createElement("div");
      grab.className = "capture-grabber";
      grab.setAttribute("aria-hidden", "true");
      nodes.push(grab);
    }
    const head = document.createElement("div");
    head.className = headClass;
    const h = document.createElement("h2");
    h.id = titleId;
    h.textContent = titleText;
    const close = document.createElement("button");
    close.type = "button";
    close.className = "mobile-sheet-close";
    close.setAttribute("aria-label", closeLabel);
    close.textContent = "\u00D7";
    close.addEventListener("click", requestCloseLayer);
    head.append(h, close);
    nodes.push(head);
    return nodes;
  }

  function settingsRow(labelText) {
    const row = document.createElement("div");
    row.className = "mobile-settings-row";
    const label = document.createElement("span");
    label.className = "mobile-settings-label";
    label.textContent = labelText;
    row.appendChild(label);
    return row;
  }

  // A row whose control occupies the fixed right column, so every strip and
  // the select share one left edge and one width.
  function controlRow(labelText) {
    const row = settingsRow(labelText);
    row.classList.add("is-control");
    return row;
  }

  function settingsPanel(name) {
    const panel = document.createElement("div");
    panel.id = "mobile-panel-" + name;
    panel.className = "mobile-settings-body";
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", "mobile-tab-" + name);
    panel.tabIndex = 0;
    return panel;
  }

  // Read an NB.app getter that may not exist yet (mobile.js loads before
  // app.js); the caller supplies the same default the getter uses.
  function appGetter(name, fallback) {
    return (NB.app && NB.app[name]) ? NB.app[name]() : fallback;
  }

  function appearancePanel() {
    const panel = settingsPanel("appearance");
    const cfg = appGetter("getCfg", {});
    const theme = controlRow("Theme");
    theme.appendChild(canWrite() ? segmented("Theme", [
      { label: "Auto", value: "auto" },
      { label: "Dark", value: "dark" },
      { label: "Light", value: "light" },
    ], cfg.theme || "auto", (v) => NB.app.setTheme(v)) : adminOnly());
    const accent = controlRow("Accent");
    accent.classList.add("is-accent");
    accent.appendChild(canWrite() ? accentSwatches(
      cfg.accent || "blue", (v) => NB.app.setAccent(v)) : adminOnly());
    const size = controlRow("Text size");
    size.appendChild(canWrite() ? segmented("Text size", [
      { label: "S", value: "small" },
      { label: "M", value: "medium" },
      { label: "L", value: "large" },
      { label: "XL", value: "xlarge" },
    ], cfg.fontSize || "medium", (v) => NB.app.setFontSize(v)) : adminOnly());
    panel.append(theme, accent, size);
    return panel;
  }

  function wallpaperPanel() {
    const panel = settingsPanel("wallpaper");
    const group = document.createElement("div");
    group.className = "mobile-settings-group";
    group.textContent = "Wallpaper";
    panel.appendChild(group);
    if (!canWrite()) {
      for (const label of ["Pattern", "Colour", "Intensity", "Scroll"]) {
        const row = controlRow(label);
        row.appendChild(adminOnly());
        panel.appendChild(row);
      }
      return panel;
    }
    const pattern = controlRow("Pattern");
    pattern.appendChild(segmented("Wallpaper pattern", [
      { label: "None", value: "none" },
      { label: "Lines", value: "lines" },
      { label: "Grid", value: "grid" },
    ], appGetter("getWallpaper", "none"), (v) => NB.app.setWallpaper(v)));
    panel.appendChild(pattern);

    // A native select, not a five-option strip: five options need more width
    // than the body has at 320 and 375.
    const colour = document.createElement("div");
    colour.className = "mobile-settings-row is-control";
    const colourLabel = document.createElement("label");
    colourLabel.className = "mobile-settings-label";
    colourLabel.setAttribute("for", "mobile-wallpaper-colour");
    colourLabel.textContent = "Colour";
    const select = document.createElement("select");
    select.id = "mobile-wallpaper-colour";
    select.className = "mobile-settings-select";
    select.setAttribute("aria-label", "Wallpaper colour");
    const currentColour = appGetter("getWallpaperColor", "neutral");
    for (const opt of [
      { label: "Neutral", value: "neutral" },
      { label: "Blue", value: "blue" },
      { label: "Green", value: "green" },
      { label: "Purple", value: "purple" },
      { label: "Amber", value: "amber" },
    ]) {
      const option = document.createElement("option");
      option.value = opt.value;
      option.textContent = opt.label;
      if (opt.value === currentColour) option.selected = true;
      select.appendChild(option);
    }
    select.addEventListener("change", () => NB.app.setWallpaperColor(select.value));
    colour.append(colourLabel, select);
    panel.appendChild(colour);

    const intensity = controlRow("Intensity");
    intensity.appendChild(segmented("Wallpaper intensity", [
      { label: "Subtle", value: "subtle" },
      { label: "Medium", value: "medium" },
      { label: "Bold", value: "bold" },
    ], appGetter("getWallpaperIntensity", "subtle"), (v) => NB.app.setWallpaperIntensity(v)));
    panel.appendChild(intensity);

    const scroll = controlRow("Scroll");
    scroll.appendChild(segmented("Wallpaper scroll", [
      { label: "Scroll", value: "scroll" },
      { label: "Fixed", value: "fixed" },
    ], appGetter("getWallpaperScroll", "scroll"), (v) => NB.app.setWallpaperScroll(v)));
    panel.appendChild(scroll);
    return panel;
  }

  function serverPanel() {
    const panel = settingsPanel("server");
    const row = settingsRow("Server");
    const wrap = document.createElement("span");
    wrap.className = "mobile-settings-server";
    wrap.append(statusDot());
    const word = document.createElement("span");
    word.className = "server-word";
    word.textContent = location.host + " \u00B7 " + serverLabel();
    wrap.appendChild(word);
    row.appendChild(wrap);
    panel.appendChild(row);

    const note = document.createElement("p");
    note.className = "mobile-settings-note";
    note.textContent =
      "Appearance and rail settings are saved on this server and apply to every device.";
    panel.appendChild(note);

    const auth = (NB.auth && NB.auth.status) ? NB.auth.status() : null;
    if (auth && auth.enabled) {
      const out = document.createElement("button");
      out.type = "button";
      out.className = "mobile-signout";
      out.textContent = "Sign out";
      out.addEventListener("click", () => {
        requestCloseLayer();
        if (NB.auth && NB.auth.logout) NB.auth.logout();
      });
      panel.appendChild(out);
    }
    return panel;
  }

  /* --- the rail editor ----------------------------------------------- */
  function railItems() {
    return (NB.activity && NB.activity.phoneBarItems) ? NB.activity.phoneBarItems() : [];
  }

  function railSlots() {
    return (NB.activity && NB.activity.railSlotLimit) || 5;
  }

  function railSection() {
    return shell.settings
      ? shell.settings.querySelector(".mobile-rail-section") : null;
  }

  // Where a hidden view would land if shown, recomputed on every rebuild so a
  // move across it corrects the line.
  function railDestination(items, item, slots) {
    let before = 0;
    for (const other of items) {
      if (other.id === item.id) break;
      if (!other.hidden) before++;
    }
    return before < slots ? "Shows on the rail" : "Shows in More";
  }

  function railButton(act, name, text, handler, disabled) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "mobile-rail-btn";
    btn.dataset.act = act;
    btn.setAttribute("aria-label", name);
    btn.title = name;
    btn.disabled = !!disabled;
    if (text) btn.textContent = text;
    else btn.appendChild(glyphEl("nb-icon-arrow-" + act, "mobile-rail-glyph"));
    btn.addEventListener("click", handler);
    return btn;
  }

  function railSeparator() {
    const sep = document.createElement("div");
    sep.className = "mobile-rail-sep";
    sep.setAttribute("role", "separator");
    sep.setAttribute("aria-label", "Rail ends here; the rest are in More");
    const word = document.createElement("span");
    word.setAttribute("aria-hidden", "true");
    word.textContent = "More";
    sep.appendChild(word);
    return sep;
  }

  function railRow(item, visible, index, items, slots) {
    const label = item.label || item.id;
    const row = document.createElement("div");
    row.className = "mobile-settings-row mobile-rail-row";
    row.dataset.view = item.id;
    row.appendChild(glyphEl(item.icon, "mobile-more-icon"));
    const name = document.createElement("span");
    name.className = "mobile-settings-label mobile-more-label";
    const actions = document.createElement("span");
    actions.className = "mobile-rail-actions";
    if (item.hidden) {
      row.classList.add("is-hidden");
      const text = document.createElement("span");
      text.className = "mobile-rail-name";
      text.textContent = label;
      const destination = document.createElement("span");
      destination.className = "mobile-rail-dest";
      destination.textContent = railDestination(items, item, slots);
      name.append(text, destination);
      actions.appendChild(railButton("show", "Show " + label, "Show",
        () => toggleRailView(item.id)));
    } else {
      name.textContent = label;
      const up = () => {
        const target = visible[index - 1];
        if (target) moveRailView(item.id, target.id, true, "up");
      };
      const down = () => {
        const target = visible[index + 1];
        if (target) moveRailView(item.id, target.id, false, "down");
      };
      actions.append(
        railButton("up", "Move " + label + " up", "", up, index === 0),
        railButton("down", "Move " + label + " down", "", down,
          index === visible.length - 1),
        railButton("hide", "Hide " + label, "Hide", () => toggleRailView(item.id))
      );
    }
    row.append(name, actions);
    return row;
  }

  // Rebuilds the list, the divider and the Hidden group in place. The panel
  // around it, its scroll position and #mobile-rail-status are untouched.
  function renderRailSection() {
    const section = railSection();
    if (!section) return;
    const items = railItems();
    const visible = items.filter(entry => !entry.hidden);
    const slots = railSlots();
    section.innerHTML = "";

    const list = document.createElement("div");
    list.className = "mobile-rail-list";
    list.setAttribute("role", "group");
    list.setAttribute("aria-label", "Activity bar");
    visible.forEach((item, index) => {
      if (index === slots) list.appendChild(railSeparator());
      list.appendChild(railRow(item, visible, index, items, slots));
    });
    section.appendChild(list);

    const hidden = items.filter(entry => entry.hidden);
    if (!hidden.length) return;
    const group = document.createElement("div");
    group.className = "mobile-settings-group is-sub";
    group.textContent = "Hidden";
    section.appendChild(group);
    for (const item of hidden) {
      section.appendChild(railRow(item, visible, -1, items, slots));
    }
  }

  // A disabled arrow takes no focus: a no-op focus() drops the ring to <body>
  // and the next Tab leaves the modal.
  function focusRailControl(viewId, act) {
    const section = railSection();
    const btn = section ? section.querySelector(
      '.mobile-rail-row[data-view="' + viewId + '"] [data-act="' + act + '"]') : null;
    if (!btn || btn.disabled) return false;
    try { btn.focus({ preventScroll: true }); } catch (_) { return false; }
    return true;
  }

  function writeRailStatus(text) {
    const el = shell.settings
      ? shell.settings.querySelector("#mobile-rail-status") : null;
    if (el) el.textContent = text;
  }

  function moveRailView(viewId, targetId, before, dir) {
    if (!(NB.app && NB.app.moveSidebarView)) return;
    const item = railItems().find(entry => entry.id === viewId);
    if (!item) return;
    if (!NB.app.moveSidebarView(viewId, targetId, before)) return;
    renderRailSection();
    const after = railItems().filter(entry => !entry.hidden);
    const index = after.findIndex(entry => entry.id === viewId);
    if (!focusRailControl(viewId, dir)) {
      if (!focusRailControl(viewId, dir === "up" ? "down" : "up")) {
        focusRailControl(viewId, "hide");
      }
    }
    writeRailStatus((item.label || viewId) + " moved to position " +
      (index + 1) + " of " + after.length + ", " +
      (index >= 0 && index < railSlots() ? "on the rail" : "in More") + ".");
  }

  function toggleRailView(viewId) {
    if (!(NB.app && NB.app.toggleSidebarHidden)) return;
    const items = railItems();
    const item = items.find(entry => entry.id === viewId);
    if (!item) return;
    const slots = railSlots();
    const visible = items.filter(entry => !entry.hidden);
    const index = visible.findIndex(entry => entry.id === viewId);
    const hiding = !item.hidden;
    if (!NB.app.toggleSidebarHidden(viewId)) return;
    renderRailSection();
    focusRailControl(viewId, hiding ? "show" : "hide");
    const label = item.label || viewId;
    if (!hiding) {
      const after = railItems().filter(entry => !entry.hidden);
      const at = after.findIndex(entry => entry.id === viewId);
      writeRailStatus(label + " shown, " +
        (at >= 0 && at < slots ? "on the rail." : "in More."));
      return;
    }
    let message = label + " hidden.";
    // The freed slot promotes the first view below the rail, when there is one.
    if (index >= 0 && index < slots) {
      const after = railItems().filter(entry => !entry.hidden);
      const promoted = after[slots - 1];
      const previous = visible[slots - 1];
      if (promoted && (!previous || promoted.id !== previous.id)) {
        message += " " + (promoted.label || promoted.id) + " is now on the rail.";
      }
    }
    writeRailStatus(message);
  }

  function railPanel() {
    const panel = settingsPanel("rail");
    const note = document.createElement("p");
    note.className = "mobile-settings-note";
    note.textContent = "The first five are on the rail; the rest are in More.";
    panel.appendChild(note);
    if (!canWrite()) {
      const row = settingsRow("Rail");
      row.appendChild(adminOnly());
      panel.appendChild(row);
      return panel;
    }
    const section = document.createElement("div");
    section.className = "mobile-rail-section";
    panel.appendChild(section);
    return panel;
  }

  /* --- settings segments --------------------------------------------- */
  function settingsTabButtons() {
    return shell.settings
      ? Array.from(shell.settings.querySelectorAll(".mobile-settings-tab")) : [];
  }

  function selectSettingsTab(name, opts) {
    settingsTab = name;
    const tabs = settingsTabButtons();
    for (const tab of tabs) {
      const on = tab.dataset.tab === name;
      tab.classList.toggle("on", on);
      tab.setAttribute("aria-selected", on ? "true" : "false");
      tab.tabIndex = on ? 0 : -1;
      const panel = shell.settings.querySelector(
        "#" + tab.getAttribute("aria-controls"));
      if (panel) panel.hidden = !on;
    }
    if (!(opts && opts.focus)) return;
    const tab = tabs.find(entry => entry.dataset.tab === name);
    if (tab) { try { tab.focus({ preventScroll: true }); } catch (_) {} }
  }

  function onSettingsTabKey(e) {
    const tab = (e.target && e.target.closest)
      ? e.target.closest(".mobile-settings-tab") : null;
    if (!tab) return;
    const tabs = settingsTabButtons();
    const from = tabs.indexOf(tab);
    if (from < 0) return;
    let to = from;
    if (e.key === "ArrowRight") to = (from + 1) % tabs.length;
    else if (e.key === "ArrowLeft") to = (from - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") to = 0;
    else if (e.key === "End") to = tabs.length - 1;
    else return;
    e.preventDefault();
    selectSettingsTab(tabs[to].dataset.tab, { focus: true });
  }

  function buildSettings() {
    const sheet = shell.settings;
    if (!sheet) return;
    sheet.innerHTML = "";

    const tabs = document.createElement("div");
    tabs.className = "mobile-settings-tabs";
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", "Settings sections");
    tabs.addEventListener("keydown", onSettingsTabKey);
    for (const seg of SETTINGS_TABS) {
      const tab = document.createElement("button");
      tab.type = "button";
      tab.className = "mobile-settings-tab";
      tab.id = "mobile-tab-" + seg.id;
      tab.dataset.tab = seg.id;
      tab.textContent = seg.label;
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-label", seg.label);
      tab.setAttribute("aria-controls", "mobile-panel-" + seg.id);
      tab.addEventListener("click", () => selectSettingsTab(seg.id));
      tabs.appendChild(tab);
    }

    // Outside every panel, so a hidden panel can never swallow a rail
    // announcement.
    const status = document.createElement("p");
    status.id = "mobile-rail-status";
    status.className = "sr-only";
    status.setAttribute("role", "status");

    sheet.append(
      ...sheetHead("mobile-settings-head", "Settings",
        "mobile-settings-title", "Close settings", { grabber: false }),
      tabs, status,
      appearancePanel(),
      railPanel(),
      wallpaperPanel(),
      serverPanel()
    );
    selectSettingsTab(settingsTab);
    if (canWrite()) renderRailSection();
  }

  function openSettings(opener) {
    if (!isOn()) return;
    // Record the opener as an element; the Home row passes a wrapper, and a
    // MouseEvent can never become the focus target.
    settingsOpener = (opener && typeof opener.focus === "function")
      ? opener : shell.more;
    buildSettings();
    setLayer("settings");
    checkServer();
    setTimeout(() => {
      // A pick or a tap in this window already owns focus; only an untouched
      // open lands on the close button.
      if (layer !== "settings" || !shell.settings) return;
      const active = document.activeElement;
      if (active && active !== document.body && shell.settings.contains(active)) return;
      const close = shell.settings.querySelector(".mobile-sheet-close");
      if (close) { try { close.focus({ preventScroll: true }); } catch (_) {} }
    }, 220);
  }

  /* --- More sheet: the views the rail cannot hold --------------------- */
  function moreGroup(label) {
    const el = document.createElement("div");
    el.className = "mobile-more-group";
    el.textContent = label;
    return el;
  }

  function moreRow(opts) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "mobile-settings-row mobile-more-row" +
      (opts.danger ? " is-danger" : "");
    if (opts.current) btn.setAttribute("aria-current", "true");
    btn.appendChild(glyphEl(opts.icon, "mobile-more-icon"));
    const label = document.createElement("span");
    label.className = "mobile-settings-label mobile-more-label";
    label.textContent = opts.label;
    btn.appendChild(label);
    if (opts.current) btn.appendChild(glyphEl("nb-icon-check", "mobile-more-check"));
    btn.addEventListener("click", opts.handler);
    return btn;
  }

  // Rebuilt on every open from the live bar, so a hide, an unhide or a
  // reorder never leaves a stale row behind.
  function buildViews() {
    const sheet = shell.viewsSheet;
    if (!sheet) return;
    sheet.innerHTML = "";
    const headNodes = sheetHead(
      "mobile-more-head", "More", "mobile-views-title", "Close");
    const body = document.createElement("div");
    body.className = "mobile-more-body";

    const views = (NB.activity && NB.activity.offRailViews)
      ? NB.activity.offRailViews() : [];
    const current = (NB.activity && NB.activity.getActive)
      ? NB.activity.getActive() : null;
    if (views.length) {
      body.appendChild(moreGroup("Views"));
      for (const v of views) {
        body.appendChild(moreRow({
          icon: v.icon,
          label: v.label || v.id,
          current: v.id === current,
          handler: () => openDrawer(v.id),
        }));
      }
    }

    body.appendChild(moreGroup("App"));
    body.appendChild(moreRow({
      icon: "nb-icon-settings",
      label: "Settings",
      handler: () => openSettings(shell.moreBtn),
    }));
    const auth = (NB.auth && NB.auth.status) ? NB.auth.status() : null;
    if (auth && auth.enabled) {
      body.appendChild(moreRow({
        icon: "nb-icon-logout",
        label: "Sign out",
        danger: true,
        handler: () => {
          requestCloseLayer();
          if (NB.auth && NB.auth.logout) NB.auth.logout();
        },
      }));
    }

    sheet.append(...headNodes, body);
  }

  function openViews() {
    if (!isOn()) return;
    buildViews();
    bindSheetDrag();
    setLayer("views");
    setTimeout(() => {
      // The layer may already have become the drawer or closed.
      if (layer !== "views") return;
      const first = shell.viewsSheet
        ? shell.viewsSheet.querySelector(".mobile-more-row") : null;
      if (first) { try { first.focus({ preventScroll: true }); } catch (_) {} }
    }, 220);
  }

  /* --- More sheet: drag to dismiss ---------------------------------- */
  // The grabber and the head are the handle; the body keeps its scroll. The
  // sheet follows the pointer through an inline transform, and the release
  // either clears it or closes the layer. There is no close animation: every
  // phone close is display:none, and a deferred close would outlive the
  // layer's single history entry (onPopState closes whatever `layer` is).
  function sheetOffset(sheet) {
    try {
      const tf = getComputedStyle(sheet).transform;
      if (tf && tf !== "none" && window.DOMMatrixReadOnly) {
        return new window.DOMMatrixReadOnly(tf).m42 || 0;
      }
    } catch (_) { /* no layout (jsdom): start from rest */ }
    return 0;
  }

  function sheetDragThreshold(sheet) {
    const height = sheet.getBoundingClientRect().height || 0;
    return Math.max(height * SHEET_DRAG_RATIO, SHEET_DRAG_MIN_PX);
  }

  function resetSheetDrag() {
    sheetDrag = null;
    window.removeEventListener("pointermove", moveSheetDrag);
    window.removeEventListener("pointerup", endSheetDrag);
    window.removeEventListener("pointercancel", cancelSheetDrag);
    const sheet = shell.viewsSheet;
    if (!sheet) return;
    sheet.classList.remove("is-dragging");
    sheet.style.removeProperty("transform");
  }

  function startSheetDrag(e) {
    const sheet = shell.viewsSheet;
    if (!sheet || layer !== "views") return;
    if (typeof e.button === "number" && e.button !== 0) return;
    const target = e.target;
    if (!target || !target.closest) return;
    if (!target.closest(".capture-grabber, .mobile-more-head")) return;
    // The close button keeps its own tap: the head is a handle, not the ×.
    if (target.closest(".mobile-sheet-close")) return;
    if (sheetDrag) {
      // The same pointer down twice is a duplicate; a different one means the
      // previous release was lost, so this grab takes over instead of wedging.
      if (e.pointerId !== undefined && sheetDrag.id === e.pointerId) return;
      resetSheetDrag();
    }
    const base = sheetOffset(sheet);
    // Write the origin in the same recalc that drops the transition. Adding
    // .is-dragging alone cancels an open or snap-back slide, and a cancelled
    // transform snaps to the rule's `none` -- the sheet would jump to rest
    // before the first move.
    sheet.style.transform = "translateY(" + base + "px)";
    e.preventDefault();
    sheetDrag = {
      id: e.pointerId,
      y: e.clientY,
      base: base,
      dy: 0,
      moved: false,
    };
    sheet.classList.add("is-dragging");
    window.addEventListener("pointermove", moveSheetDrag);
    window.addEventListener("pointerup", endSheetDrag);
    window.addEventListener("pointercancel", cancelSheetDrag);
  }

  function moveSheetDrag(e) {
    const sheet = shell.viewsSheet;
    if (!sheetDrag || !sheet || layer !== "views") return;
    if (sheetDrag.id !== undefined && e.pointerId !== undefined &&
        e.pointerId !== sheetDrag.id) return;
    // A mouse released outside the window never delivers pointerup; the next
    // move with no button held ends the gesture instead of stranding it.
    if (e.pointerType === "mouse" && e.buttons === 0) {
      endSheetDrag(e);
      return;
    }
    if (e.cancelable) e.preventDefault();
    const dy = Math.max(0, e.clientY - sheetDrag.y);
    sheetDrag.dy = dy;
    if (dy > SHEET_DRAG_SLOP_PX) sheetDrag.moved = true;
    sheet.style.transform = "translateY(" + (sheetDrag.base + dy) + "px)";
  }

  function endSheetDrag(e) {
    if (!sheetDrag) return;
    if (sheetDrag.id !== undefined && e && e.pointerId !== undefined &&
        e.pointerId !== sheetDrag.id) return;
    // The layer closed under the finger (a second pointer on the × or the
    // scrim): throw the drag away instead of closing something else.
    if (layer !== "views") { resetSheetDrag(); return; }
    const drag = sheetDrag;
    const sheet = shell.viewsSheet;
    const closes = !!sheet && drag.dy >= sheetDragThreshold(sheet);
    // The release still synthesises a click on whatever sits under the
    // pointer; a drag must never open the row it ended on.
    if (drag.moved) swallowSheetClick = true;
    resetSheetDrag();
    if (closes) requestCloseLayer();
  }

  function cancelSheetDrag() {
    if (!sheetDrag) return;
    resetSheetDrag();
  }

  function onSheetClick(e) {
    if (!swallowSheetClick) return;
    swallowSheetClick = false;
    e.preventDefault();
    e.stopPropagation();
  }

  function clearSheetClickGuard() {
    swallowSheetClick = false;
  }

  // Bound once per page, on the static host: a per-open bind would stack a
  // listener on every tap of More.
  function bindSheetDrag() {
    if (sheetDragBound) return;
    const sheet = shell.viewsSheet;
    if (!sheet) return;
    sheetDragBound = true;
    sheet.addEventListener("pointerdown", startSheetDrag);
    sheet.addEventListener("click", onSheetClick, true);
    // The guard exists only for the click a release synthesises. A new
    // pointer or a key press means that click never landed, so it must not
    // swallow a later, legitimate one.
    document.addEventListener("pointerdown", clearSheetClickGuard, true);
    document.addEventListener("keydown", clearSheetClickGuard, true);
  }

  /* --- note menu ----------------------------------------------------- */
  function openMore() {
    if (!isOn()) return;
    const path = activePath();
    if (!path) { openSettings(); return; }
    const more = shell.more;
    const rect = more ? more.getBoundingClientRect() : { left: 10, right: 10, bottom: 60 };
    const closeMenu = () => {
      if (more) more.setAttribute("aria-expanded", "false");
    };
    const items = [];
    if (canWrite() && NB.hybrid && NB.hybrid.enter) {
      items.push({ label: "Edit note", handler: () => {
        closeMenu();
        NB.hybrid.enter();
      } });
    }
    items.push(
      { label: "Reload", handler: () => { closeMenu(); NB.viewer.reload(); } },
      { label: "Copy link", handler: () => { closeMenu(); NB.app.copyLink(path); } },
      { label: "Show in Browse", handler: () => {
        closeMenu();
        openDrawer("explorer");
        if (NB.sidebar && NB.sidebar.revealFile) NB.sidebar.revealFile(path);
      } });
    NB.menu.open({
      owner: "mobile",
      x: rect.right - MENU_WIDTH,
      y: rect.bottom + 4,
      scope: document.getElementById("topbar"),
      items,
      focusFirst: false,
    });
    if (more) more.setAttribute("aria-expanded", "true");
  }

  /* --- server status ------------------------------------------------- */
  /* The boot's own reading: the status /api/auth already answered, with no
     request of its own (boot-pipeline.md §3.3, one auth request per boot). */
  async function checkServerAtBoot() {
    if (!isOn() || !NB.auth || !NB.auth.ready) return;
    setServerOnline(!!(await NB.auth.ready()));
  }

  /* A user-opened surface re-probes: the drawer and the Settings sheet are
     the only places the Online / Offline label is read, so each open asks
     the server again rather than replaying the boot's answer. */
  async function checkServer() {
    if (!isOn() || !NB.api || !NB.api.getAuthStatus) return;
    try {
      await NB.api.getAuthStatus();
      setServerOnline(true);
    } catch (_) {
      setServerOnline(false);
    }
  }

  function setServerOnline(ok) {
    serverOnline = !!ok;
    if (drawerStatusEl) {
      const dot = drawerStatusEl.querySelector(".status-dot");
      if (dot) dot.classList.toggle("offline", !serverOnline);
      const word = drawerStatusEl.querySelector(".status-word");
      if (word) word.textContent = serverLabel();
    }
    const row = shell.settings
      ? shell.settings.querySelector(".mobile-settings-server") : null;
    if (row) {
      const dot = row.querySelector(".status-dot");
      if (dot) dot.classList.toggle("offline", !serverOnline);
      const word = row.querySelector(".server-word");
      if (word) word.textContent = location.host + " \u00B7 " + serverLabel();
    }
  }

  function buildDrawerStatus() {
    const panel = shell.sidePanel;
    if (!panel || drawerStatusEl) return;
    const foot = document.createElement("div");
    foot.id = "mobile-drawer-status";
    foot.hidden = true;
    foot.append(statusDot());
    const text = document.createElement("span");
    text.className = "status-word";
    text.textContent = serverLabel();
    const origin = document.createElement("span");
    origin.className = "status-origin";
    origin.textContent = location.host + " \u00B7 ";
    foot.append(origin, text);
    drawerStatusEl = foot;
    panel.appendChild(foot);
  }

  /* --- chrome sync --------------------------------------------------- */
  function updateCaptureButton() {
    const btn = shell.captureBtn;
    if (!btn) return;
    btn.hidden = !canWrite();
  }

  function syncChrome() {
    const on = isOn();
    const modeChanged = syncedMode !== on;
    syncedMode = on;
    if (modeChanged && NB.hybrid && NB.hybrid.isActive && NB.hybrid.isActive() &&
        NB.hybrid.refreshActionLabels) {
      NB.hybrid.refreshActionLabels();
    }
    setTitle(activePath());
    updateCaptureButton();
    const status = drawerStatusEl;
    if (status) status.hidden = !on;
    document.querySelectorAll("#side-panel .collapse-btn").forEach((btn) => {
      // The Explorer top-section toggle only borrows the collapse-btn
      // styling; its glyph and label are owned by sidebar.js.
      if (btn.id === "sidebar-refresh" || btn.id === "explorer-top-toggle" ||
          btn.querySelector(".refresh-glyph")) return;
      // A [data-collapse-view] button belongs to activity.js, which draws the
      // glyph for its panel's side (chevron-left, chevron-right, or the
      // drawer's close cross) and re-titles it on every side or mode change.
      // Rewriting it here would clobber "Collapse outline" back to "Collapse
      // panel" on a phone -> desktop flip.
      if (btn.hasAttribute("data-collapse-view")) return;
      // Keep the sprite, not a text glyph: a "\u2039" inherits the panel font
      // size and stops matching the 16 px icon buttons beside it.
      btn.innerHTML = '<svg class="icon" aria-hidden="true" focusable="false"><use href="#' +
        (on ? "nb-icon-close" : "nb-icon-chevron-left") + '"/></svg>';
      btn.title = on ? "Close panel" : "Collapse panel";
      btn.setAttribute("aria-label", on ? "Close panel" : "Collapse panel");
    });
    if (!on) {
      // Clear the layer entry before the close path resets layerHistory,
      // otherwise repeated mode flips leave dead {nbLayer} entries.
      removeHistoryLayerEntry();
      if (layer) closeLayerNow(false);
      document.documentElement.style.setProperty("--m-kb", "0px");
      const home = shell.home;
      if (home) home.hidden = true;
      // The hold stays open. A desktop boot rotated into the phone shell
      // before the restore settles must show the card, not Home, so the flag
      // survives the flip; the card itself is hidden off-phone by CSS. The
      // timer is cancelled here and re-armed by the phone branch on the way
      // back, so a phone-only failure card cannot fire at the desktop.
      clearBootHoldTimer();
      const loading = shell.loading;
      if (loading) loading.hidden = true;
      hideState();
    } else {
      // A rotation into the phone shell during an open hold: the desktop
      // branch cancelled the bound, so give the card one again.
      if (bootHold && !bootHoldTimer) armBootHold();
      updateHome();
      updateKeyboardInset();
    }
  }

  // Mode flips back to desktop mid-session: rewrite the layer entry to the
  // current navigation state so no dead {nbLayer} entry survives.
  function removeHistoryLayerEntry() {
    if (!layerHistory) return;
    const path = activePath();
    try {
      history.replaceState(
        path ? { nbFile: path } : { nbHome: true },
        "",
        path ? noteUrl(path) : location.pathname);
    } catch (_) {}
    layerHistory = false;
  }

  /* --- history ------------------------------------------------------- */
  function noteUrl(path) {
    return location.pathname + "?file=" + encodeURIComponent(path);
  }

  // Every Home path uses this: no stale ?file= survives, and reload lands
  // back on Home.
  function replaceWithHome() {
    try { history.replaceState({ nbHome: true }, "", location.pathname); }
    catch (_) {}
  }

  // Make the current entry name the visible state. When a note is visible,
  // keep a Home entry below it so the first back is Home. Idempotent: an
  // entry already naming the note/URL is not duplicated.
  function seedPhoneHistory() {
    // A bad deep link deliberately keeps its address while its not-found
    // screen is up, even when a shared session tab is restored behind it.
    const stateHost = shell.state;
    if (stateHost && !stateHost.hidden) return;
    const path = activePath();
    if (!path) {
      // A failed deep link keeps its address, so ?file= survives for a retry.
      if (new URLSearchParams(location.search).has("file")) return;
      replaceWithHome();
      return;
    }
    const url = noteUrl(path);
    let state = null;
    try { state = history.state; } catch (_) {}
    if (state && state.nbFile === path &&
        location.pathname + location.search === url) {
      return;
    }
    replaceWithHome();
    try { history.pushState({ nbFile: path }, "", url); } catch (_) {}
  }

  function pushNoteHistory(path) {
    if (bootHistory || suppressHistory || !isOn() || !path) return;
    const url = noteUrl(path);
    // A file chosen from an open drawer or sheet replaces that entry with
    // the note entry, so back does not land on a dead layer. This runs
    // before the already-current check: picking the note that is already
    // open must still close the layer that picked it.
    if (layer) {
      layerHistory = false;
      closeLayerNow();
      try { history.replaceState({ nbFile: path }, "", url); } catch (_) {}
      return;
    }
    let state = null;
    try { state = history.state; } catch (_) {}
    if (state && state.nbFile === path) return;
    try { history.pushState({ nbFile: path }, "", url); } catch (_) {}
  }

  // An in-page anchor jump keeps the same note identity in the address bar
  // and in the history entry, so back can restore scroll instead of
  // navigating to a different note.
  function noteInPage(path) {
    if (!isOn() || !path) return;
    try { history.pushState({ nbFile: path, inPage: true }, "", location.href); }
    catch (_) {}
  }

  async function navigateToHistoryFile(path) {
    suppressHistory = true;
    try {
      if (path && NB.tabs && NB.tabs.open) {
        await NB.tabs.open(path);
      } else if (!path && NB.tabs && NB.tabs.clearAll) {
        NB.tabs.clearAll();
        replaceWithHome();
        updateHome();
      }
    } catch (_) { /* the tab layer already cleared on failure */ }
    finally { suppressHistory = false; }
  }

  // The boot window ends after app.js has restored the resume/deep-link
  // note. Seed history so the first back always lands on Home, then the
  // note is one more entry above it.
  function endBoot() {
    bootHold = false;
    clearBootHoldTimer();
    bootHistory = false;
    bootDone = true;
    if (!isOn()) return;
    updateHome();
    seedPhoneHistory();
  }

  async function popViewerHistory() {
    suppressHistory = true;
    try { await NB.viewer.goBack(); }
    catch (_) { /* the viewer keeps the current note on failure */ }
    finally { suppressHistory = false; }
  }

  async function onPopState(e) {
    if (!isOn()) return;
    // A body-level dialog owns the back step while it is up: the entry under
    // it must survive, so close the dialog and put the layer entry back.
    if (NB.dialog && NB.dialog.isOpen && NB.dialog.isOpen() &&
        NB.dialog.requestClose && NB.dialog.requestClose()) {
      if (layer) {
        try { history.pushState({ nbLayer: layer }, "", location.href); } catch (_) {}
      }
      return;
    }
    if (layer) { closeLayerNow(); return; }
    const state = e && e.state;
    const current = activePath();
    if (state && state.nbLayer) return;   // stale layer entry; ignore
    // Home entries (and legacy null states) clear the reader and the URL.
    if (!state || state.nbHome) {
      await navigateToHistoryFile(null);
      return;
    }
    // The navStack only belongs to the note the browser entry names.
    // A different note means navigate history instead of popping it.
    if (state.nbFile && state.nbFile !== current) {
      await navigateToHistoryFile(state.nbFile);
      return;
    }
    if (state.nbFile && state.nbFile === current &&
        NB.viewer && NB.viewer.canGoBack && NB.viewer.canGoBack()) {
      await popViewerHistory();
    }
  }

  /* --- auth ---------------------------------------------------------- */
  function onAuthRequired() {
    if (!isOn()) return;
    // Close before clearing: the capture close path may persist the
    // still-present text. The lock that follows skips its own write.
    if (layer === "capture" || layer === "settings") closeLayerNow(false);
    const input = shell.captureInput;
    if (input) { input.value = ""; input.readOnly = false; }
    captureDirty = false;
    sending = false;
    sendFailed = false;
    updateSend();
    updateCaptureButton();
  }

  function onAuthLocked() {
    authLocked = true;
    const input = shell.captureInput;
    // Preserve a still-open draft across a 401, but never let the close
    // save an empty field. Explicit sign-out has already removed the keys
    // and must not resurrect them here.
    if (!signingOut && input && input.value) lsSet(draftKey(), input.value);
    if (layer) closeLayerNow(false, { skipDraft: true });
    if (input) { input.value = ""; input.readOnly = false; }
    captureDirty = false;
    sending = false;
    sendFailed = false;
    updateSend();
    const title = shell.title;
    if (title) {
      title.textContent = "";
      title.setAttribute("aria-label", "Browse notes");
    }
    const home = shell.home;
    if (home) home.hidden = true;
    signingOut = false;
    updateCaptureButton();
  }

  function onSignOut() {
    signingOut = true;
    lsRemove(draftKey());
    lsRemove(resumeKey());
  }

  function onAuthStatus(status) {
    authLocked = !!(status && status.enabled && !status.role);
    updateCaptureButton();
    if (authLocked) {
      const home = shell.home;
      if (home) home.hidden = true;
    } else {
      setTitle(activePath());
      updateHome();
    }
  }

  /* --- events -------------------------------------------------------- */
  function wireEvents() {
    NB.evt.on("file:open", (path) => {
      if (!isOn()) return;
      hideState();
      setTitle(path);
      updateHome();
      saveResumeNow();
      pushNoteHistory(path);
    });

    NB.evt.on("tabs:changed", ({ activeFile }) => {
      if (!isOn()) return;
      if (authLocked) {
        const title = shell.title;
        if (title) title.textContent = "";
        const home = shell.home;
        if (home) home.hidden = true;
        return;
      }
      setTitle(activeFile || null);
      if (!activeFile && !bootHistory) replaceWithHome();
      updateHome();
    });

    NB.evt.on("auth:status", onAuthStatus);
    NB.evt.on("auth:required", onAuthRequired);
    NB.evt.on("auth:locked", onAuthLocked);

    // Transport failures only (api.js does not emit for HTTP errors).
    NB.evt.on("api:network-error", (info) => {
      if (!isOn() || authLocked) return;
      // Capture owns its own inline Retry; do not cover the sheet.
      if (layer === "capture" && info && /\/api\/file\/append/.test(info.url || "")) {
        return;
      }
      showUnreachable();
    });
    NB.evt.on("mobile:mode", () => {
      updateHome();
    });

    // WYSIWYG mode rides the same history layer as the drawer and the
    // sheets: browser/hardware back and Esc leave edit mode before they
    // navigate. Entering from the top-bar pencil lands here too.
    NB.evt.on("hybrid:entered", () => {
      if (isOn()) setLayer("edit");
    });
    NB.evt.on("hybrid:exited", () => {
      // Pop the layer entry through history so no dead back step remains.
      if (layer === "edit") requestCloseLayer();
    });
  }

  function onKeydown(e) {
    if (!isOn()) return;
    if (e.key === "Tab" && layer && layer !== "edit") {
      const box = layer === "drawer" ? shell.sidePanel
        : layer === "capture" ? shell.captureSheet
        : layer === "views" ? shell.viewsSheet
        : shell.settings;
      if (!box) return;
      const items = Array.from(box.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )).filter((el) => el.offsetParent !== null);
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault(); last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault(); first.focus();
      }
      return;
    }
    if (e.key !== "Escape") return;
    const menu = shell.menu;
    if (menu && !menu.hidden) return;   // menu.js owns Esc for its own menu
    if (document.querySelector("#edit-bar .eb-menu:not([hidden])")) return; // editbar menus own Esc
    // A body dialog (link dialog, edit windows) closes itself on Esc; the
    // capture handler must not also start a history back that exits the layer.
    if (NB.dialog && NB.dialog.isOpen && NB.dialog.isOpen()) return;
    closeTopLayer();
  }

  function wireUi() {
    const title = shell.title;
    if (title) title.addEventListener("click", () => {
      // Browsing away mid-edit would stack a second layer over the edit
      // session; finish editing first (Done / back) to open the drawer.
      if (NB.hybrid && NB.hybrid.isActive && NB.hybrid.isActive()) return;
      openDrawer();
    });
    const capture = shell.captureBtn;
    if (capture) capture.addEventListener("click", openCapture);
    const more = shell.more;
    if (more) more.addEventListener("click", (e) => { e.stopPropagation(); openMore(); });
    const moreBtn = shell.moreBtn;
    if (moreBtn) moreBtn.addEventListener("click", openViews);
    if (more) {
      document.addEventListener("click", () => {
        const menu = shell.menu;
        if (menu && menu.hidden) more.setAttribute("aria-expanded", "false");
      });
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") more.setAttribute("aria-expanded", "false");
      }, true);
    }
    const scrim = shell.scrim;
    if (scrim) scrim.addEventListener("click", closeTopLayer);

    const close = shell.captureClose;
    if (close) close.addEventListener("click", requestCloseLayer);
    const send = shell.captureSend;
    if (send) send.addEventListener("click", sendCapture);
    const input = shell.captureInput;
    if (input) {
      input.addEventListener("input", () => {
        sendFailed = false;
        captureDirty = true;
        updateSend();
        scheduleDraft();
      });
    }

    window.addEventListener("resize", onResize);
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", updateKeyboardInset);
      window.visualViewport.addEventListener("scroll", updateKeyboardInset);
    }
    window.addEventListener("popstate", onPopState);
    document.addEventListener("keydown", onKeydown, true);
    document.addEventListener("visibilitychange", () => {
      updateKeyboardInset();
      if (document.visibilityState === "hidden") { saveDraftNow(); saveResumeNow(); }
    });
    window.addEventListener("pagehide", () => { saveDraftNow(); saveResumeNow(); });
  }

  function boot() {
    if (booted) return;
    booted = true;
    buildDrawerStatus();
    wireUi();
    refreshMode();
    updateHome();
    updateCaptureButton();
    armBootHold();
    checkServerAtBoot();
  }

  // Wire events at load: mobile.js runs before app.js, so the listeners are
  // in place before the boot restore emits its first file:open.
  wireEvents();
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }

  NB.mobile = {
    isOn,
    mode: readMode,
    refreshMode,
    openDrawer,
    closeDrawer,
    isDrawerOpen,
    openCapture,
    closeCapture: requestCloseLayer,
    openSettings,
    closeTopLayer,
    back,
    setTitle,
    resumePath: () => {
      const r = readResume();
      return r ? r.path : null;
    },
    clearResume: () => lsRemove(resumeKey()),
    showState,
    hideState,
    showNotFound,
    showUnreachable,
    onAuthRequired,
    onSignOut,
    beginBoot: () => { bootHistory = true; armBootHold(); },
    endBoot,
    noteInPage,
  };
})();
