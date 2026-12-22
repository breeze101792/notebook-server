/* vimnav.js -- shell-level VIM keymap for the Markdown notebook app.
 *
 * Two layers of VIM in this app:
 *   1. App shell (this module): the left panel, the editor and the right
 *      panel act as three vim "windows". Ctrl+W cycles focus. j/k/gg/G
 *      navigate within the active window. Ctrl+Shift+E enters/exits edit
 *      mode. Alt+H/L cycle to the previous/next tab. o/r/d mutate the file
 *      tree. / opens the Search panel.
 *   2. Editor textarea (CodeMirror 6 + @replit/codemirror-vim):
 *      real VIM inside the raw editor (dd/dw/cw/:/etc.). The bridge
 *      (cm-bridge.js) registers the high-priority Ctrl+B / Ctrl+I
 *      bindings (bold/italic over the vim keymap); everything else
 *      is CM6's vim keymap, including Esc (insert -> normal mode)
 *      and `/` (search within the note).
 *
 * The two layers hand off cleanly: when CodeMirror has focus, this
 * module only handles the global modifier bindings (Ctrl+Shift+E exit
 * edit, Alt+H/L switch tabs, Ctrl+S save, Ctrl+/ disable VIM,
 * Ctrl+W cycle window). Esc and `/` are NOT intercepted while CM
 * has focus -- they belong to the VIM keymap. Esc's *default* is
 * still claimed whenever VIM mode is on (bubble phase, after CM runs
 * its own handlers) so the OS cannot treat an unclaimed Escape as a
 * command; see onKeyDownClaimEsc. Otherwise (anywhere else in the
 * app), this module is the sole owner of the keymap.
 *
 * Activation: session state owned by Source (Vim) mode (edit-modes.md).
 * The viewer enables this layer and cm-bridge's vim keymap together when
 * a source-vim session starts and disables both on every exit; Source
 * (plain) and Hybrid keep it off. When OFF, the global keymap is inert.
 *
 * Public surface: NB.vimnav = { isEnabled, setEnabled, getWindow,
 *   setWindow, isInEditable, openHelp, closeHelp }
 */
(function () {
  "use strict";
  window.NB = window.NB || {};

  /* --- state ------------------------------------------------------- */
  let enabled = false;
  let activeWindow = "editor";   // "sidebar" | "editor" | "outline"
  // Two-key chord state (e.g. gg). Set on first key, consumed on second.
  let chord = null;              // { key, t }
  const CHORD_MS = 800;
  // Set on Esc keydown when CM has focus; consumed on the matching
  // keyup. See onKeyUp for why.
  let pendingEscRestore = false;
  // Cached at load: note content is rendered later and can carry the same
  // ids, so a lazy getElementById would resolve to the note's element.
  let helpEl = null;

  /* --- modal detection -------------------------------------------- */
  /* The shell keymap yields whenever an overlay is up (Settings,
   * auth, this module's :help). */
  function modalIsOpen() {
    return !!document.querySelector(
      "body > .settings-overlay:not([hidden]), body > #auth-overlay:not([hidden])");
  }
  function ourHelpIsOpen() {
    return helpEl && !helpEl.hidden;
  }

  /* --- focus detection -------------------------------------------- */
  /* CodeMirror's contentDOM is the actual editable element. When it
   * has focus, CM6's vim keymap owns all keys (Esc, i, a, o, :, etc.).
   * The only app-level keys that still work are the global Ctrl+?
   * bindings handled in handleKey above (Ctrl+Shift+E to exit edit, Ctrl+H/L
   * to switch tabs, etc.). */
  function cmHasFocus() {
    const v = NB.cmEditor && NB.cmEditor.view && NB.cmEditor.view();
    return !!(v && v.hasFocus);
  }
  /* Plain text inputs (Search panel, settings inputs). We yield to
   * them (Esc blurs, but we don't override other keys). */
  function inEditable() {
    const a = document.activeElement;
    if (!a) return false;
    if (cmHasFocus()) return true;
    const tag = a.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    if (a.isContentEditable) return true;
    return false;
  }

  /* --- window + cursor helpers ------------------------------------ */
  /* The three windows are positional, not per-view: the left panel, the
   * editor and the right panel. A panel can host any view, so a panel whose
   * active view has no keys simply answers fewer keys, which is what the
   * editor window has always done. The internal names stay "sidebar" /
   * "editor" / "outline" so the state machine is unchanged. */
  function setActiveWindow(w) {
    if (!["sidebar", "editor", "outline"].includes(w)) return;
    activeWindow = w;
    document.querySelectorAll(".vim-window").forEach(el => {
      el.classList.toggle("vim-active", el.dataset.vimWindow === w);
    });
  }
  function getActiveWindow() { return activeWindow; }
  function cycleWindow() {
    const order = ["sidebar", "editor", "outline"];
    const idx = order.indexOf(activeWindow);
    setActiveWindow(order[(idx + 1) % order.length]);
  }
  // Cycle to prev / next tab. If we're in edit mode with unsaved
  // changes, prompt the user to save first; a failed save aborts
  // the cycle (stays in edit mode). Clean edit sessions just exit
  // edit mode and switch.
  async function cycleTabWithCommit(direction) {
    if (!NB.tabs) return;
    if (NB.viewer && NB.viewer.commitForTabSwitch) {
      const ok = await NB.viewer.commitForTabSwitch();
      if (!ok) return;
    }
    if (direction === "prev" && NB.tabs.prev) await NB.tabs.prev();
    else if (direction === "next" && NB.tabs.next) await NB.tabs.next();
  }

  /* --- keymap ----------------------------------------------------- */
  /* For each active window, the keymap is a flat object:
   *   key (in our normalized form, lowercase letter) -> handler.
   * Modifier keys (Ctrl/Alt/Meta) we own are handled separately. */
  function isOwnerModifier(e) {
    // We only own Ctrl+/ (disable VIM). All other modifier combos
    // (Ctrl+Shift+E, Ctrl+S, Ctrl+W, Alt+H/L) are in shortcuts.js and
    // customizable.
    if ((e.ctrlKey || e.metaKey) && e.key === "/") return true;
    return false;
  }
  function isChordable(k) {
    // Keys that participate in two-key chords (gg). We don't make
    // every key chordable -- that would slow typing. g and d (line
    // mutation) are the canonical chord starts; in our app the line
    // mutations go through the editbar so we only chord on g.
    return k === "g";
  }

  /* True when the CodeMirror editor is mounted and visible (i.e. the
   * user is in edit mode). The shell VIM keymap only owns the keyboard
   * while editing; outside edit mode it stays inert so browser keys
   * (F5, Ctrl+L, Ctrl+F, …) pass through untouched. */
  function inEditMode() {
    const host = document.getElementById("cm-host");
    return !!(host && !host.hidden);
  }

  function handleKey(e) {
    if (!enabled) return;
    if (!inEditMode()) return;
    if (modalIsOpen() && !ourHelpIsOpen()) return;
    if (ourHelpIsOpen()) {
      if (e.key === "Escape" || e.key === "?") {
        e.preventDefault();
        closeHelp();
      }
      e.__vimnavHandled = true;
      return;
    }
    // --- global app-level bindings ---
    // Ctrl+Shift+E (toggleEdit), Ctrl+S (save), Alt+H/L (tabPrev/Next),
    // Ctrl+W (cycleWindow) are now in shortcuts.js and customizable.
    // Only Ctrl+/ (switch to Source (plain)) remains here — it's vim-specific.
    if ((e.ctrlKey || e.metaKey) && e.key === "/") {
      e.preventDefault();
      e.stopImmediatePropagation();
      e.__vimnavHandled = true;
      if (NB.viewer && NB.viewer.switchSourceVariant) {
        NB.viewer.switchSourceVariant("source-plain");
      } else {
        setEnabled(false);
      }
      return;
    }
    if (cmHasFocus()) {
      // CodeMirror has focus -- in edit mode. CM6's vim keymap owns
      // all keys now (Esc switches insert->normal mode, i/a/o enter
      // insert, :w saves, etc.). The only app-level keys are handled
      // in the global Ctrl+? block above (Ctrl+Shift+E to exit edit, Ctrl+H/L
      // to switch tabs).
      //
      // We also stash "had focus at keydown" for the keyup handler
      // below -- see onKeyUp for why.
      pendingEscRestore = (e.key === "Escape");
      return;
    }
    if (inEditable()) {
      // Text input has focus (e.g. Search panel, settings field).
      // Only Esc blurs the input.
      if (e.key === "Escape") {
        e.preventDefault();
        document.activeElement.blur();
      }
      return;
    }
    // Paste (Cmd+V on Mac, Ctrl+V on Linux/Win) is the browser's job.
    // We don't have a handler for it, and the blanket preventDefault
    // below would otherwise swallow it. Let it through so the user's
    // paste works in preview/sidebar/outline. In CodeMirror (edit mode)
    // the cmHasFocus() check above already returned; in an <input> the
    // inEditable() check above already returned.
    if ((e.metaKey || e.ctrlKey) && e.key && e.key.toLowerCase() === "v"
        && !e.altKey && !e.shiftKey) {
      return;
    }
    // From here on, we own the key. Block browser defaults for the
    // modifiers we own.
    if (e.ctrlKey || e.metaKey) e.preventDefault();
    else e.preventDefault();

    // --- owner-modifier keys ---
    // (Ctrl+W/S/E// and Alt+H/L are handled above, before the
    // cmHasFocus early return, so they work even when the editor is
    // focused.)
    if (e.key === "Escape") {
      // Shell-level Esc: close help if open, else clear chord, else
      // no-op (CM6's Esc is its own thing).
      chord = null;
      if (ourHelpIsOpen()) closeHelp();
      e.__vimnavHandled = true;
      return;
    }

    // --- single-letter keys ---
    const k = e.key;  // preserve case for Shift+ variants
    if (k === "Enter") {
      // Treat Enter as a single-letter key in the active window so
      // sidebar/outline "open file" / "jump to heading" still work.
    } else if (e.shiftKey && k.length === 1) {
      // Capital letters (G, H, L, I, etc.) reach here. Pass to the
      // window's handler.
    } else if (k.length === 1) {
      // Lowercase letters + digits + punctuation. We dispatch on the
      // raw key string (e.g. "j", "k", "g", "?").
    } else {
      return;  // F-keys, arrows, etc. ignored
    }

    // `/` in preview mode (not in an input, not in CM edit mode) is
    // VIM-style search: focus the search input. CM6's vim keymap owns
    // `/` in edit mode, so this is only reached when cmHasFocus() is
    // false (the cmHasFocus early return above caught that case).
    // The search input is an <input> so inEditable() returns true and
    // yields to it on subsequent keystrokes.
    if (k === "/") {
      if (NB.activity && NB.activity.openSearch) NB.activity.openSearch();
      e.__vimnavHandled = true;
      return;
    }

    // --- chord handling ---
    if (chord && chord.key === k && Date.now() - chord.t < CHORD_MS) {
      // Second key of a chord. Consume and run with prefix.
      const prefix = chord.key;
      chord = null;
      runChord(prefix, k);
      e.__vimnavHandled = true;
      return;
    }
    if (isChordable(k) && !e.shiftKey) {
      // Start a chord.
      chord = { key: k, t: Date.now() };
      return;
    }

    // --- dispatch by window ---
    dispatchKey(activeWindow, k, e);
  }

  function runChord(prefix, k) {
    if (prefix === "g") {
      if (k === "g") {
        // gg: top
        if (activeWindow === "sidebar" && viewVisible("explorer")) scrollSidebarToEdge("top");
        else if (activeWindow === "outline" && viewVisible("outline")) outlineJump("top");
        else if (activeWindow === "editor") editorJump("top");
      }
    }
  }
  function scrollSidebarToEdge(where) {
    const el = document.getElementById("file-tree");
    if (el) el.scrollTop = (where === "top") ? 0 : el.scrollHeight;
  }
  function outlineJump(where) {
    const list = document.querySelectorAll("#outline .outline-item");
    if (!list.length) return;
    const target = (where === "top") ? list[0] : list[list.length - 1];
    if (target && NB.outline.setVimCursor) NB.outline.setVimCursor(target.dataset.id);
  }
  function editorJump(where) {
    const vc = document.getElementById("viewer-scroll");
    if (!vc) return;
    if (NB.viewer && NB.viewer.cancelReadPosRestore) NB.viewer.cancelReadPosRestore();
    if (where === "top") vc.scrollTop = 0;
    else vc.scrollTop = vc.scrollHeight;
  }

  function dispatchKey(win, k, e) {
    if (win === "sidebar") return dispatchSidebar(k, e);
    if (win === "outline") return dispatchOutline(k, e);
    if (win === "editor") return dispatchEditor(k, e);
  }

  /* Is a view the one on screen? The shells' registry answers it; before
   * activity.js has loaded there is nothing to ask, and no panel to key. */
  function viewVisible(id) {
    if (!NB.activity || !NB.activity.isViewVisible) return false;
    return !!NB.activity.isViewVisible(id);
  }

  function dispatchSidebar(k, e) {
    // A separator inside the panel owns its own keys (the Explorer's
    // top-section splitter, docs/ui/side-panel-views.md §2.13). Otherwise
    // Enter would reset the split and open the focused file in one stroke.
    if (e && e.target && e.target.closest &&
        e.target.closest('[role="separator"]')) return;
    // The window is the left panel; its keys are the tree's only while the
    // Explorer is the view it shows.
    if (!viewVisible("explorer")) return;
    const s = NB.sidebar;
    if (!s) return;
    if (k === "j" || k === "ArrowDown") { s.vimCursorNext(); return; }
    if (k === "k" || k === "ArrowUp")   { s.vimCursorPrev(); return; }
    if (k === "l" || k === "Enter")     { s.vimCursorOpen(); return; }
    if (k === "h" || k === "ArrowLeft") { s.vimCursorCollapse(); return; }
    if (k === "G")                     { scrollSidebarToEdge("bottom"); return; }
    if (k === "o")                     { if (NB.app && NB.app.openNewFile) NB.app.openNewFile(); return; }
    // r/d mutations: defer to sidebar's right-click flow. (We don't
    // implement custom prompts; the right-click context menu is the
    // one and only entry point, so a vim shortcut that doesn't
    // exist there is just a no-op.)
  }

  function dispatchOutline(k, e) {
    // The window is the right panel; its keys are the outline's only while
    // the Outline is the view it shows (and its panel is open).
    if (!viewVisible("outline")) return;
    const o = NB.outline;
    if (!o) return;
    if (k === "j" || k === "ArrowDown") { o.vimCursorNext(); return; }
    if (k === "k" || k === "ArrowUp")   { o.vimCursorPrev(); return; }
    if (k === "l" || k === "Enter")     { o.vimCursorScrollTo(); return; }
    if (k === "h" || k === "ArrowLeft") { setActiveWindow("editor"); return; }
    if (k === "G")                     { outlineJump("bottom"); return; }
  }

  function dispatchEditor(k, e) {
    const v = NB.viewer;
    if (!v) return;
    // (i / e used to enter edit mode; that's now Ctrl+Shift+E in the
    // shell, so Esc stays free for VIM's mode switch. See
    // isOwnerModifier + the Ctrl+Shift+E branch in handleKey.)
    if (k === "j" || k === "ArrowDown") { scrollEditor("down"); return; }
    if (k === "k" || k === "ArrowUp")   { scrollEditor("up"); return; }
    if (k === "G")                      { editorJump("bottom"); return; }
    if (k === "h") {
      // h in the editor window: scroll half-page up (vim's H/L would
      // be top/bottom of screen; Ctrl+H/L are reserved for tab nav).
      scrollEditorHalf("up");
      return;
    }
    if (k === "l") {
      scrollEditorHalf("down");
      return;
    }
    if (k === "t") {
      // New note.
      if (NB.sidebar && NB.sidebar.createAtRoot) NB.sidebar.createAtRoot("file");
      return;
    }
    if (k === "T") {
      // Open search.
      if (NB.activity && NB.activity.openSearch) NB.activity.openSearch();
      return;
    }
    if (k === "?") { openHelp(); return; }
  }
  function scrollEditor(direction) {
    const vc = document.getElementById("viewer-scroll");
    if (!vc) return;
    if (NB.viewer && NB.viewer.cancelReadPosRestore) NB.viewer.cancelReadPosRestore();
    const lineH = 24;
    vc.scrollTop += (direction === "down" ? 1 : -1) * lineH;
  }
  function scrollEditorHalf(direction) {
    const vc = document.getElementById("viewer-scroll");
    if (!vc) return;
    if (NB.viewer && NB.viewer.cancelReadPosRestore) NB.viewer.cancelReadPosRestore();
    const half = vc.clientHeight / 2;
    vc.scrollTop += (direction === "down" ? 1 : -1) * half;
  }

  /* --- :help overlay ---------------------------------------------- */
  function ensureHelpEl() {
    if (helpEl) return helpEl;
    const el = document.createElement("div");
    el.id = "vimnav-help";
    el.className = "settings-overlay";
    el.hidden = true;
    el.innerHTML = `
      <div class="settings-modal vimnav-help" role="dialog" aria-modal="true" aria-labelledby="vimnav-help-title">
        <div class="settings-header">
          <h2 id="vimnav-help-title">:help -- VIM keymap</h2>
          <button class="icon-btn" data-vimnav-close title="Close" aria-label="Close">×</button>
        </div>
        <div class="vimnav-help-body">
          <h3>App shell</h3>
          <table>
            <tr><th><kbd>Ctrl</kbd>+<kbd>W</kbd></th><td>Cycle window: left panel → editor → right panel</td></tr>
            <tr><th><kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>E</kbd></th><td>Toggle Source (Vim) mode</td></tr>
            <tr><th><kbd>Ctrl</kbd>+<kbd>E</kbd></th><td>Switch to Hybrid (WYSIWYG) mode</td></tr>
            <tr><th><kbd>Alt</kbd>+<kbd>H</kbd> / <kbd>Alt</kbd>+<kbd>L</kbd></th><td>Previous / next tab (prompts to save if dirty in edit mode)</td></tr>
            <tr><th><kbd>Esc</kbd></th><td>Close this help, blur any input (in edit mode, Esc is VIM's insert → normal switch and stays in edit mode)</td></tr>
            <tr><th><kbd>?</kbd></th><td>Show this :help</td></tr>
            <tr><th><kbd>Ctrl</kbd>+<kbd>/</kbd></th><td>Switch this session to Source (plain) mode in place</td></tr>
            <tr><th><kbd>Ctrl</kbd>+<kbd>S</kbd></th><td>Save</td></tr>
          </table>
          <h3>Left panel (Explorer)</h3>
          <table>
            <tr><th><kbd>j</kbd> / <kbd>k</kbd></th><td>Move cursor down / up</td></tr>
            <tr><th><kbd>l</kbd> / <kbd>Enter</kbd></th><td>Open file or expand folder</td></tr>
            <tr><th><kbd>h</kbd></th><td>Collapse folder / move to parent</td></tr>
            <tr><th><kbd>gg</kbd> / <kbd>G</kbd></th><td>Jump to top / bottom of the tree</td></tr>
            <tr><th><kbd>o</kbd></th><td>New note (same as right-click → New file)</td></tr>
          </table>
          <h3>Right panel (Outline)</h3>
          <table>
            <tr><th><kbd>j</kbd> / <kbd>k</kbd></th><td>Move cursor down / up</td></tr>
            <tr><th><kbd>l</kbd> / <kbd>Enter</kbd></th><td>Scroll the editor to that heading</td></tr>
            <tr><th><kbd>h</kbd></th><td>Back to the editor window</td></tr>
            <tr><th><kbd>gg</kbd> / <kbd>G</kbd></th><td>Jump to top / bottom of the outline</td></tr>
          </table>
          <h3>Editor window (preview)</h3>
          <table>
            <tr><th><kbd>j</kbd> / <kbd>k</kbd></th><td>Scroll one line down / up</td></tr>
            <tr><th><kbd>l</kbd> / <kbd>h</kbd></th><td>Scroll half-page down / up</td></tr>
            <tr><th><kbd>gg</kbd> / <kbd>G</kbd></th><td>Scroll to top / bottom</td></tr>
            <tr><th><kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>E</kbd></th><td>Enter Source (Vim) mode (full VIM via CodeMirror)</td></tr>
            <tr><th><kbd>/</kbd></th><td>Open the Search panel and focus its input. <kbd>Enter</kbd> hands focus to the results list.</td></tr>
            <tr><th><kbd>t</kbd></th><td>New note</td></tr>
          </table>
          <h3>Search panel results</h3>
          <table>
            <tr><th><kbd>j</kbd> / <kbd>k</kbd> / <kbd>↓</kbd> / <kbd>↑</kbd></th><td>Next / previous match</td></tr>
            <tr><th><kbd>Home</kbd> / <kbd>End</kbd></th><td>First / last match</td></tr>
            <tr><th><kbd>Enter</kbd> / <kbd>Space</kbd></th><td>Open the active match</td></tr>
            <tr><th><kbd>Esc</kbd></th><td>Back to the search input. <kbd>Esc</kbd> from the input clears the query.</td></tr>
          </table>
          <h3>Editor (in edit mode -- CodeMirror VIM)</h3>
          <table>
            <tr><th>Standard VIM</th><td>i / a / o for insert, <kbd>Esc</kbd> for normal mode, dd / dw / cw, gg / G / 0 / $, <kbd>:</kbd> for the command line</td></tr>
            <tr><th><kbd>:w</kbd></th><td>Save</td></tr>
            <tr><th><kbd>:q</kbd></th><td>Exit edit mode (back to preview)</td></tr>
            <tr><th><kbd>:wq</kbd></th><td>Save and exit edit mode</td></tr>
            <tr><th><kbd>/foo</kbd></th><td>Search within the note</td></tr>
            <tr><th><kbd>Mod-b</kbd> / <kbd>Mod-i</kbd></th><td>Bold / italic (work in normal + insert mode)</td></tr>
            <tr><th><kbd>Ctrl</kbd>+<kbd>E</kbd></th><td>Switch to Hybrid (WYSIWYG) mode</td></tr>
          </table>
        </div>
        <div class="vimnav-help-footer">Press <kbd>Esc</kbd> or <kbd>?</kbd> to close.</div>
      </div>`;
    document.body.appendChild(el);
    el.addEventListener("click", (e) => {
      // Backdrop click closes.
      if (e.target === el) closeHelp();
      const close = e.target.closest("[data-vimnav-close]");
      if (close) closeHelp();
    });
    helpEl = el;
    return el;
  }
  function openHelp() {
    const el = ensureHelpEl();
    el.hidden = false;
  }
  function closeHelp() {
    if (helpEl) helpEl.hidden = true;
  }

  /* --- enable / disable ------------------------------------------- */
  function onVimWindowMouseDown(e) {
    if (!enabled) return;
    const el = e.currentTarget;
    if (!el || !el.dataset.vimWindow) return;
    setActiveWindow(el.dataset.vimWindow);
  }
  function setEnabled(on) {
    const next = !!on;
    enabled = next;
    if (enabled) {
      document.body.classList.add("vim-enabled");
      // Tag the three positional windows so the css can show the focus ring:
      // left panel, editor, right panel. Every view host lives inside one of
      // the panels, so a view moved between sides is still covered.
      document.querySelectorAll("#side-panel, #editor-pane, #aux-panel")
        .forEach(el => {
          el.classList.add("vim-window");
          if (el.id === "side-panel") el.dataset.vimWindow = "sidebar";
          else if (el.id === "editor-pane") el.dataset.vimWindow = "editor";
          else if (el.id === "aux-panel") el.dataset.vimWindow = "outline";
        });
      setActiveWindow(activeWindow || "editor");
      // Wire click handlers so clicking a window gives it focus. Remove the
      // shared handler first so repeated enable calls cannot stack listeners.
      document.querySelectorAll(".vim-window").forEach(el => {
        el.removeEventListener("mousedown", onVimWindowMouseDown);
        el.addEventListener("mousedown", onVimWindowMouseDown);
      });
      // Seed the sidebar cursor on the currently-open file.
      if (NB.tabs && NB.tabs.getActive && NB.sidebar && NB.sidebar.setVimCursor) {
        const active = NB.tabs.getActive();
        if (active) NB.sidebar.setVimCursor(active);
      }
    } else {
      document.body.classList.remove("vim-enabled");
      document.querySelectorAll(".vim-window").forEach(el => {
        el.removeEventListener("mousedown", onVimWindowMouseDown);
        el.classList.remove("vim-active", "vim-window");
        delete el.dataset.vimWindow;
      });
      closeHelp();
    }
  }
  function isEnabled() { return enabled; }

  /* --- listener attachment ---------------------------------------- */
  /* An Escape that no handler claimed is an OS/browser command -- on macOS
   * it exits window fullscreen. Vim claims insert/visual Esc in cm-bridge;
   * normal-mode Esc is claimed by nobody, so claim it here whenever VIM
   * mode is on. Bubble phase: in the normal path CodeMirror has already
   * acted on the key, and a capture-phase preventDefault would make CM's
   * handler chain bail on event.defaultPrevented before vim sees it. */
  function onKeyDownClaimEsc(e) {
    if (!enabled) return;
    if (e.key !== "Escape") return;
    // Composition owns the keyboard; canceling its keydown corrupts the
    // insert (same guard as cm-bridge).
    if (e.isComposing) return;
    e.preventDefault();
  }
  function onKeyDown(e) { handleKey(e); }
  function onKeyUp(e) {
    if (!enabled) return;
    // Esc on a contentEditable element has a browser-default side
    // effect: the editor blurs on keyup. CM6 still receives the
    // keydown and switches insert->normal mode, but the contentDOM
    // loses focus before the next keystroke (j/k) so the shell
    // keymap takes over -- j scrolls the page instead of moving
    // the cursor in CM6's normal mode. The user reported this as:
    // "i lose focus on vim window" / "i don't even use keyboard to
    // control it". We re-focus CM on the Esc keyup when CM had
    // focus at keydown time. (Keyup fires AFTER the browser's
    // default blur, so we put focus back here.)
    if (e.key === "Escape" && pendingEscRestore && NB.cmEditor) {
      pendingEscRestore = false;
      // Guard: only restore if we're still in edit mode (cm-host
      // is shown). If the user pressed Ctrl+Shift+E to exit edit mode
      // in the meantime, we shouldn't yank focus back into CM.
      const cmHost = document.getElementById("cm-host");
      if (cmHost && !cmHost.hidden) {
        NB.cmEditor.focus();
        // Race guard: the vendored vim plugin drops an Esc that arrives
        // in the same input batch as fast typing, leaving the editor in
        // insert mode (then the next j/k gets typed as text). Esc must
        // always switch insert->normal, so re-assert it on keyup: the
        // plugin already consumed the keydown if it worked, and this is
        // a no-op in normal mode (Vim.handleKey only acts on insert).
        const cm5 = window.CM6 && window.CM6.getCM &&
          window.CM6.getCM(NB.cmEditor.view());
        if (cm5 && cm5.state && cm5.state.vim && cm5.state.vim.insertMode) {
          try { window.CM6.Vim.handleKey(cm5, "<Esc>", "user"); }
          catch (_) { /* leave the plugin's own state alone on error */ }
        }
      }
    }
  }
  function attach() {
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("keydown", onKeyDownClaimEsc);
    document.addEventListener("keyup", onKeyUp, true);
  }
  function detach() {
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("keydown", onKeyDownClaimEsc);
    document.removeEventListener("keyup", onKeyUp, true);
  }
  // We attach the listener once on module load, and `enabled` gates
  // whether it acts on events. This way we don't have to add/remove
  // listeners on toggle.
  attach();

  /* --- public API ------------------------------------------------- */
  NB.vimnav = {
    isEnabled, setEnabled, getWindow: getActiveWindow, setWindow: setActiveWindow,
    openHelp, closeHelp, cycleWindow, cycleTabWithCommit,
  };
})();
