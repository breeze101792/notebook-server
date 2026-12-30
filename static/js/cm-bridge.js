/* cm-bridge.js -- thin wrapper around CodeMirror 6.
 *
 * Why a bridge: the rest of the app shouldn't need to know about CM6
 * internals. The bridge exposes a small, stable surface
 * (`NB.cmEditor.getValue / setValue / getSelection / setSelection /
 * replaceSelection / focus / blur / onChange`) so editbar.js,
 * viewer.js, and tests can talk to the editor without depending on
 * @codemirror/* directly.
 *
 * View creation is **lazy**: the view is created on the first
 * `ensureView()` call. We don't create it on boot because (a) CM6
 * does layout work the user doesn't see, and (b) tests can mount
 * and tear it down between scenarios.
 *
 * The bridge also wires the editor's ex-commands (`:w` save, `:q`
 * exit, `:wq` save+exit) and the high-priority keymap (`Mod-b`,
 * `Mod-i` for bold/italic, `Escape` to exit edit mode) so the rest
 * of the app just calls NB.editbar.bold() / italic() and the rest
 * of the CM6 pipeline takes care of it.
 *
 * CM6 is loaded from /static/vendor/codemirror.bundle.js, which
 * exposes `window.CM6` with the named exports we use.
 */
(function () {
  "use strict";
  window.NB = window.NB || {};

  let view = null;
  const onChangeHandlers = [];
  // The 738KB CodeMirror bundle is pulled on demand the first time edit
  // mode opens (see ensureView), so a reader who never edits never pays
  // to download + parse it. `loadPromise` memoizes the fetch.
  const VENDOR_SRC = "/static/vendor/codemirror.bundle.js";
  let loadPromise = null;
  // The vim extension lives in a Compartment so the source-vim session
  // (and its in-place switch to source-plain) can turn the editor's vim
  // keymap on/off at runtime. Vim is session state, never a config flag:
  // `vimOn` starts false and only setVimMode() changes it.
  let vimCompartment = null;
  let vimOn = false;
  // True when the file currently loaded in the buffer ended with a
  // newline. setValue strips that final "\n" (so the vim line model
  // matches terminal vim) and getValue re-appends it. See setValue.
  let trailingNewline = false;
  // True when the loaded file was exactly "\n": the buffer strips to ""
  // but the newline must survive a getValue. See getValue.
  let newlineOnly = false;

  function getCm() {
    if (!window.CM6) {
      throw new Error("cm-bridge: CM6 bundle not loaded");
    }
    return window.CM6;
  }

  /* Visual-line cursor fix (@replit/codemirror-vim).
   *
   * Stock behavior: pressing V renders the selection with the head
   * pinned at end-of-line (makeCmSelection 'line' mode), so the fat
   * cursor teleports to the last character of the line even though
   * vim.sel keeps the entry column internally. That jump is what the
   * user sees as "shift+v moves the cursor to the last word".
   *
   * The fix wraps the CM5 adapter's setSelections: whenever vim is in
   * visual-LINE mode and the call is the plugin's linewise *render*
   * (single range, anchor at line start / head at line end, lines
   * matching vim.sel), we put the head back at vim.sel.head's column
   * so the cursor stays where the user put it. Linewise OPERATORS
   * (yank/delete) pass a range whose head is the NEXT line's column 0,
   * which fails the render-shape check, so dd-style operations on the
   * visual selection are unaffected (verified: Vy pastes the full
   * line, Vd deletes the full line). If the entry column is 0 the
   * rewrite would collapse the range (losing the line highlight), so
   * we keep the plugin's render in that case. */
  function patchVisualLineCursor(cm5) {
    if (cm5.__vlCursorPatched) return;   // idempotent
    cm5.__vlCursorPatched = true;
    const orig = cm5.setSelections.bind(cm5);
    cm5.setSelections = function (ranges, primIndex) {
      const vim = cm5.state && cm5.state.vim;
      if (vim && vim.visualMode && vim.visualLine && vim.sel &&
          ranges && ranges.length === 1) {
        const r = ranges[0];
        if (r.head.line === vim.sel.head.line &&
            r.anchor.line === vim.sel.anchor.line) {
          const headTxt = cm5.getLine(r.head.line) || "";
          const anchorTxt = cm5.getLine(r.anchor.line) || "";
          const fwd = r.anchor.ch === 0 && r.head.ch === headTxt.length;
          const bwd = r.head.ch === 0 && r.anchor.ch === anchorTxt.length &&
                      headTxt.length > 0;
          const wantCh = Math.max(0, Math.min(vim.sel.head.ch, headTxt.length));
          const collapses =
            r.anchor.line === r.head.line && r.anchor.ch === wantCh;
          if ((fwd || bwd) && !collapses && wantCh !== r.head.ch) {
            ranges = [{ anchor: r.anchor, head: { line: r.head.line, ch: wantCh } }];
          }
        }
      }
      return orig(ranges, primIndex);
    };
  }

  /* Fetch the CodeMirror bundle if it isn't in the page yet. Resolves
   * once window.CM6 is available; rejects on a network/script error. */
  function loadCm() {
    if (window.CM6) return Promise.resolve();
    if (!loadPromise) {
      const p = NB.lazyload.script(VENDOR_SRC);
      // Drop the memo on failure so a later edit attempt can retry
      // instead of being permanently poisoned by one failed fetch.
      loadPromise = p.catch((e) => { loadPromise = null; throw e; });
    }
    return loadPromise;
  }

  /* Async entry point for edit mode: awaits the bundle, then builds the
   * view. The rest of the API can stay synchronous because it only runs
   * after this has resolved once. */
  async function ensure() {
    if (view) return view;
    await loadCm();
    return ensureView();
  }

  /* Backspace deletes one character, not one Markdown unit.
   *
   * @codemirror/lang-markdown binds Backspace at Prec.high to
   * deleteMarkupBackward, which deletes a whole marker unit: at the end of
   * "- [ ] " one press empties the line instead of removing the trailing
   * space. Run the default character delete ahead of it. Vim's normal mode
   * keeps its own Backspace (<BS> moves left, like h); insert mode falls
   * through to the same character delete. */
  function backspaceBinding(cm) {
    const plain = cm.defaultKeymap.find((b) => b.key === "Backspace" && b.run);
    return {
      key: "Backspace",
      run: (v) => {
        const cm5 = cm.getCM(v);
        const vim = cm5 && cm5.state && cm5.state.vim;
        if (vim && !vim.insertMode) {
          cm.Vim.handleKey(cm5, "h", "user");
          return true;
        }
        return plain ? plain.run(v) : false;
      },
    };
  }

  function ensureView() {
    if (view) return view;
    const cm = getCm();
    const host = document.getElementById("cm-host");
    if (!host) throw new Error("cm-bridge: #cm-host not in DOM");
    vimCompartment = new cm.Compartment();
    const startState = cm.EditorState.create({
      doc: "",
      extensions: [
        // basicSetup provides line numbers, history, foldGutter, etc.
        // We strip a few that don't fit (drawSelection is fine but
        // search panel is opt-in; we expose our own shortcut).
        cm.basicSetup,
        cm.markdown(),
        // Wrap long lines instead of overflowing horizontally. This
        // is a markdown notebook -- prose lines are long and wrapping
        // is what the preview does too, so the two panes stay
        // visually consistent.
        cm.EditorView.lineWrapping,
        cm.EditorView.contentAttributes.of({ "aria-label": "Markdown source" }),
        // Vim keymap -- only while a source-vim session is active. The
        // Compartment lets setVimMode() flip this live.
        vimCompartment.of(vimOn ? cm.vim() : []),
        // Use the high-priority Prec.high for our
        // own bindings so they win over the vim keymap (otherwise
        // `Mod-b` would insert "b" in insert mode if vim's bindings
        // didn't already claim it -- they do, but we want to be
        // explicit about the bold/italic on `Mod-b`/`Mod-i`).
        cm.Prec.high(cm.keymap.of([
          // Bold / italic are app-level toolbar actions, so we bind
          // them at Prec.high over the vim keymap (Mod-b / Mod-i
          // aren't vim bindings, but we keep the explicit priority so
          // they can't drift later). Escape is NOT bound here -- it's
          // a VIM key (insert -> normal mode). Exiting edit mode is
          // Ctrl+Shift+E, handled in the shell (shortcuts.js).
          { key: "Mod-b", run: () => { if (NB.editbar && NB.editbar.actions) NB.editbar.actions.bold(); return true; } },
          { key: "Mod-i", run: () => { if (NB.editbar && NB.editbar.actions) NB.editbar.actions.italic(); return true; } },
        ])),
        // Character Backspace wins over the markdown language keymap's
        // Prec.high marker delete (see backspaceBinding).
        cm.Prec.highest(cm.keymap.of([backspaceBinding(cm)])),
        // updateListener fires on every doc change; route to the
        // onChange handlers. viewer.js hooks this for dirty tracking
        // + live preview, just like the textarea's `input` event.
        cm.EditorView.updateListener.of((u) => {
          if (u.docChanged) onChangeHandlers.forEach((fn) => fn());
        }),
      ],
    });
    view = new cm.EditorView({ state: startState, parent: host });
    // Register ex-commands (vim's : line). Idempotent.
    try {
      cm.Vim.defineEx("write", "w", () => { if (NB.viewer) NB.viewer.save(); });
      // :q exits edit mode, but a dirty buffer prompts first (the app's
      // unsaved-changes guard). :q! is vim's force form: discard and exit
      // without asking. The bang arrives as params.args[0] === "!"
      // (parseCommandArgs_ stores the arg string verbatim).
      cm.Vim.defineEx("quit", "q", (_cm, params) => {
        if (!NB.viewer) return;
        const bang = !!(params && params.args && params.args[0] === "!");
        if (bang && NB.viewer.forceCloseEdit) NB.viewer.forceCloseEdit();
        else NB.viewer.closeEdit();
      });
      cm.Vim.defineEx("wq", "wq", async () => {
        if (NB.viewer) {
          await NB.viewer.save();
          NB.viewer.closeEdit();
        }
      });
    } catch (_) { /* already registered -- fine */ }
    // Apply the user's vimrc (cfg.vimrc) now that the vim plugin
    // is live. Reading from cfg at view-creation time means a
    // boot-time vimrc is applied before the first keystroke. The
    // Settings modal re-applies on save so edits to the vimrc take
    // effect immediately without recreating the view.
    if (NB.app && NB.app.getCfg) {
      const cfg = NB.app.getCfg();
      if (cfg && typeof cfg.vimrc === "string" && cfg.vimrc.length > 0) {
        try { compileVimrc(cfg.vimrc); }
        catch (_) { /* compile errors are surfaced via applyVimrc, not here */ }
      }
    }
    // Keep the cursor at its column in visual-line mode (see the long
    // comment on patchVisualLineCursor). getCM returns null when the
    // vim plugin isn't active, so only patch when vim is on.
    if (vimOn) patchVimAdapter();
    return view;
  }

   /* No-op scroll fix (@replit/codemirror-vim).
    *
    * Stock behavior: every vim command runs inside cm5.operation(), which
    * stamps curOp.isVimOp and, when the operation ends with cursorActivity
    * set, calls the adapter's no-arg scrollIntoView() to reveal the cursor.
    * That is right for a motion that moved to another line, but vim also
    * raises cursorActivity for commands that do not move the cursor at
    * all: entering visual mode (v / V / Ctrl+V, which only re-renders the
    * selection) and a no-op motion (j on the last line). Those calls
    * scroll the cursor back into view, so a reader who scrolled away and
    * pressed Ctrl+V sees the page jump to the cursor. Real vim only
    * scrolls when the command genuinely moved the cursor.
    *
    * Fix, part 1: snapshot the cursor line when the outermost vim
    * operation starts and skip the end-of-operation reveal when it did
    * not change. With EditorView.lineWrapping on (see ensureView), long
    * lines wrap instead of scrolling horizontally, so a vertical
    * line-change is the only reveal that matters; within-line motions
    * need no scroll. An explicit scrollIntoView(pos) (a genuine reveal,
    * e.g. zz) always passes through.
    *
    * Part 2 guards the same leak at the view.dispatch level (the vim
    * adapter posts {selection} and {scrollIntoView} in separate dispatch
    * args, which part 1 never sees): exitVisualMode / exitInsertMode
    * call setCursor from OUTSIDE any vim operation, so the adapter's
    * {scrollIntoView: !curOp} flag was true even for same-line cursor
    * sets. The dispatch wrapper below drops the flag when a transaction
    * keeps the cursor on its current line. Line changes (real motions:
    * j/k/G/gg) and explicit EditorView.scrollIntoView effects (zz)
    * always pass through.
    *
    * Both parts are idempotent: part 1 lives on the CM5 adapter (a new
    * adapter is created on every vim toggle), part 2 on the view. */
  function patchVimNoopScroll(cm5) {
    if (cm5.__noopScrollPatched) return;   // idempotent
    cm5.__noopScrollPatched = true;
    const origScrollIntoView = cm5.scrollIntoView.bind(cm5);
    const origOperation = cm5.operation.bind(cm5);
    let startLine = null;
    let opDepth = 0;
    cm5.operation = function () {
      if (opDepth === 0) startLine = cm5.getCursor("head").line;
      opDepth++;
      try {
        return origOperation.apply(null, arguments);
      } finally {
        opDepth--;
        if (opDepth === 0) startLine = null;
      }
    };
    cm5.scrollIntoView = function (pos) {
      if (pos != null) return origScrollIntoView.apply(null, arguments);
      if (startLine !== null && cm5.getCursor("head").line === startLine) {
        return;   // command stayed on the same line -- leave the scroll alone
      }
      return origScrollIntoView.apply(null, arguments);
    };
    /* lineOf(sel) -> line number of the spec's selection head, or null
     * when the spec carries no selection. Accepts both the plain
     * {anchor, head} form (the {anchor}-only setCursor spec puts the
     * cursor at the anchor) and an EditorSelection instance (the
     * dispatch flag must match CM6's own scroll target, which reads
     * selection.main). */
    const view6 = view;
    if (view6.__noopScrollDispatchPatched) return;   // view-level idempotence
    view6.__noopScrollDispatchPatched = true;
    const origDispatch = view6.dispatch.bind(view6);
    const lineOf = (sel) => {
      try {
        if (!sel) return null;
        const main = (sel.main !== undefined) ? sel.main : sel;
        const head = (main && main.head !== undefined) ? main.head
          : (main && main.anchor !== undefined) ? main.anchor : null;
        if (head === null) return null;
        return view6.state.doc.lineAt(head).number;
      } catch (_) {
        return null;
      }
    };
    view6.dispatch = function () {
      const args = Array.prototype.slice.call(arguments);
      // A transaction spec may be split across several args (the vim
      // adapter posts {selection} and {scrollIntoView} separately), so
      // decide once for the whole call: strip the flag only when every
      // selection-bearing arg keeps the cursor on its current line.
      const curLine = view6.state.doc.lineAt(
        view6.state.selection.main.head).number;
      const lines = args.map((a) => a && a.selection
        ? lineOf(a.selection) : null);
      const hasSel = lines.some((l) => l !== null);
      const allSameLine = hasSel && lines.every((l) => l === null || l === curLine);
      const patched = args.map((a) => {
        if (a && typeof a === "object" && a.scrollIntoView && !a.effects
            && allSameLine) {
          const copy = Object.assign({}, a);
          delete copy.scrollIntoView;
          return copy;
        }
        return a;
      });
      return origDispatch.apply(null, patched);
    };
  }

  /* Escape ownership fix (@replit/codemirror-vim + basicSetup).
   *
   * basicSetup installs @codemirror/commands' defaultKeymap, which binds
   * Escape -> simplifySelection. Keymap handlers run before the vim
   * plugin's DOM keydown handler, so once a visual selection exists
   * (v / V / Ctrl+V), the NEXT Escape is stolen by simplifySelection:
   * it collapses the selection and dispatches with scrollIntoView:true,
   * so the viewport jumps to the cursor -- and the vim state machine
   * never sees the key, leaving it stuck in visual mode. Terminal vim
   * owns Escape: visual -> normal, insert -> normal, always.
   *
    * Fix: intercept Escape at the DOM level (capture phase, before CM's
    * keymap facet can run its handlers) whenever the vim plugin is live,
    * and route it to Vim.handleKey. Any other key passes through
    * untouched, and so do Escapes during an active IME composition
    * (CM6's own event pipeline drops those; this must too). The
    * listener is installed once per view and stays inert when vim is
    * off (the getCM() null check) -- plain CM6 keeps its Escape
    * behavior. */
  function patchVimEscape(view6) {
    if (view6.__vimEscapePatched) return;   // idempotent
    view6.__vimEscapePatched = true;
    view6.contentDOM.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      // IME composition owns the keyboard: CM6 drops keydowns during
      // composition, and canceling one mid-composition would corrupt
      // the insert. Let the composition path finish.
      if (e.isComposing || view6.composing) return;
      const cm5 = getCm().getCM(view6);
      const vim = cm5 && cm5.state && cm5.state.vim;
      if (!vim) return;
      // Route the key to vim's own key dispatcher. handleKey returns
      // true when vim consumed it (visual -> normal, insert -> normal);
      // unhandled Escapes (e.g. normal mode with nothing to exit, or
      // clearing search highlighting) fall through to CM6 and the
      // plugin's regular keydown handler.
      let handled = false;
      try { handled = getCm().Vim.handleKey(cm5, "<Esc>", "user"); }
      catch (_) { return; }
      if (handled) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    }, true);
  }

  /* Patch the live CM5 adapter + view (if the vim plugin is active) with
   * the cursor + scroll + Escape fixes. Safe to call repeatedly. */
  function patchVimAdapter() {
    if (!view) return;
    const cm5 = getCm().getCM(view);
    if (!cm5) return;
    patchVisualLineCursor(cm5);
    patchVimNoopScroll(cm5);
    patchVimEscape(view);
  }

  /* --- custom VIM initial script (vimrc) --------------------------- */
  /* The vendored @replit/codemirror-vim exposes a small vimscript-
   * shaped API: Vim.map / Vim.unmap / Vim.defineEx. The user's
   * "initial script" (a Settings-modal textarea persisted as
   * cfg.vimrc) is parsed here line-by-line and compiled into calls
   * against that API. We support the common subset of the vimrc
   * mapping commands (map / nmap / imap / vmap / noremap + the
   * nnoremap/inoremap/vnoremap variants / unmap + the nunmap/iunmap/
   * vunmap variants) -- enough for "remap j to gj", "map <leader>w
   * :w<CR>", and similar everyday tweaks. Ex-command definitions
   * (`:command`) are intentionally not exposed: the browser host has
   * no general-purpose vimscript engine, so a custom :foo command
   * would have nowhere to dispatch to. The parser is permissive on
   * comments and blank lines so users can annotate their config. */
  //
  // Map-command table. Each entry: [parser-token, vim-mode-arg-to-Vim.map].
  // The `noremap` variants use the same backing call as `map` because
  // the lib's Vim.map is already non-recursive (Vim.map = Vim.noremap
  // in this plugin's API). Documenting both names keeps the user's
  // muscle memory intact.
  const MAP_CMDS = {
    map:      "normal",
    nmap:     "normal",
    noremap:  "normal",
    nnoremap: "normal",
    imap:     "insert",
    inoremap: "insert",
    vmap:     "visual",
    vnoremap: "visual",
  };
  const UNMAP_CMDS = {
    unmap:  null,   // null = all modes
    nunmap: "normal",
    iunmap: "insert",
    vunmap: "visual",
  };

  /* compileVimrc(text) -> { ok, count, errors }
   *   Parses the user's vimrc and applies each line. Idempotent in
   *   the sense that it can be called repeatedly with the same text
   *   (the lib's map/unmap are no-ops on a duplicate lhs). Returns
   *   a count of bindings applied + any per-line errors so the
   *   Settings modal can surface them inline. */
  function compileVimrc(text) {
    const result = { ok: true, count: 0, errors: [] };
    if (text == null || text === "") return result;
    const lines = String(text).split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      // Strip comments (# or ") and trim. Real vim also recognises
      // `"` as a comment introducer; supporting both means a user
      // can paste an example from either a shell-script or a vim
      // tutorial without translating it.
      const raw = lines[i];
      const stripped = raw.replace(/(?:#|").*$/, "").trim();
      if (stripped === "") continue;
      const parts = stripped.split(/\s+/);
      const cmd = parts[0].toLowerCase();
      try {
        if (MAP_CMDS.hasOwnProperty(cmd)) {
          // map / nmap / imap / vmap / noremap / nnoremap /
          // inoremap / vnoremap: <lhs> <rhs>
          if (parts.length < 3) {
            throw new Error("expected <lhs> <rhs>");
          }
          const lhs = parts[1];
          const rhs = parts.slice(2).join(" ");
          const mode = MAP_CMDS[cmd];
          getCm().Vim.map(lhs, rhs, mode);
          result.count++;
        } else if (UNMAP_CMDS.hasOwnProperty(cmd)) {
          // unmap / nunmap / iunmap / vunmap: <lhs>
          if (parts.length < 2) {
            throw new Error("expected <lhs>");
          }
          const lhs = parts[1];
          const mode = UNMAP_CMDS[cmd];   // may be null (= all modes)
          getCm().Vim.unmap(lhs, mode);
          // unmap doesn't add a binding, but we count it as a
          // "handled line" so the success metric reflects that the
          // user provided a complete, parseable script.
          result.count++;
        } else {
          throw new Error(`unknown command: ${parts[0]}`);
        }
      } catch (e) {
        result.ok = false;
        // Use the line number the user sees (1-based). We point
        // at the original line text too so the error message is
        // self-contained when the modal renders it.
        result.errors.push({
          line: i + 1,
          text: raw,
          message: (e && e.message) || String(e),
        });
      }
    }
    return result;
  }

  /* Public API. All read-only methods are safe to call when the
   * view hasn't been created yet (they return empty values). The
   * write methods create the view on demand. */
  NB.cmEditor = {
    /** Load the CM6 bundle and create the view if needed. Edit mode must
     *  await this before touching the view; it is a no-op after the first
     *  resolution. */
    load() { return ensure(); },
    /** True once the bundle is in the page (the view may still be
     *  unmounted). Edit mode uses this to avoid awaiting a no-op. */
    isReady() { return !!window.CM6; },
    /** Return the current document as a string. Re-appends the final
     *  newline stripped by setValue (see there), so a clean buffer reads
     *  back with the exact bytes it was loaded from -- dirty-tracking
     *  compares the two. A buffer the user emptied stays empty (vim
     *  writes nothing for zero lines), and the "\n"-only file keeps its
     *  newline. */
    getValue() {
      if (!view) return "";
      const s = view.state.doc.toString();
      if (!trailingNewline) return s;
      if (s === "") return newlineOnly ? "\n" : "";
      return s + "\n";
    },
    /** Replace the entire document with `text`.
     *
     *  Terminal-vim line model: a file's final "\n" is a line terminator,
     *  not the start of an empty line. CodeMirror (and its vim plugin)
     *  count it as an empty final line, so `G` / `$` / `dd` at EOF land
     *  one line past real vim. Keep the buffer vim-shaped (strip the one
     *  trailing newline) and re-append it in getValue, so the bytes
     *  written back to disk are unchanged. */
    setValue(text, opts) {
      const v = ensureView();
      const s = String(text || "");
      trailingNewline = s.endsWith("\n");
      newlineOnly = s === "\n";
      const body = trailingNewline ? s.slice(0, -1) : s;
      const spec = {
        changes: { from: 0, to: v.state.doc.length, insert: body },
      };
      // A non-joinable userEvent keeps the change in its own undo group, so
      // Recover's saved→draft replace is undone in one step to the saved bytes.
      if (opts && opts.userEvent) spec.userEvent = opts.userEvent;
      v.dispatch(spec);
    },
    /** Return the current primary selection: { from, to, text }. */
    getSelection() {
      if (!view) return { from: 0, to: 0, text: "" };
      const s = view.state.selection.main;
      return {
        from: s.from,
        to: s.to,
        text: view.state.doc.sliceString(s.from, s.to),
      };
    },
    /** Set the primary selection and focus. */
    setSelection(from, to) {
      const v = ensureView();
      v.dispatch({ selection: { anchor: from, head: to } });
      v.focus();
    },
    /** Select [from, to), scroll it into view, and focus. Used by the
     *  todo jump in source-edit mode. */
    revealRange(from, to) {
      const v = ensureView();
      v.dispatch({
        selection: { anchor: from, head: to },
        scrollIntoView: true,
      });
      v.focus();
    },
    /** Replace the current selection with `text`. `mode`:
     *   "select" -- select the inserted text (default)
     *   "caret"  -- put the cursor right after the inserted text
     *   "end"    -- like caret but selection extends to the
     *               original end (rare; for hr/table inserts)
     *   null     -- leave the selection alone
     */
    replaceSelection(text, mode) {
      const v = ensureView();
      const { from, to } = v.state.selection.main;
      const insert = String(text || "");
      let sel;
      if (mode === "caret") {
        sel = { anchor: from + insert.length };
      } else if (mode === "end") {
        sel = { anchor: from, head: from + insert.length };
      } else if (mode === "select") {
        sel = { anchor: from, head: from + insert.length };
      } else {
        sel = undefined;
      }
      v.dispatch({ changes: { from, to, insert }, selection: sel });
      v.focus();
    },
    /** Register a change handler. Called once per transaction. */
    onChange(fn) { onChangeHandlers.push(fn); },
    /** Enable/disable the editor's vim keymap (source-vim session).
     *  Idempotent and safe before the view exists: the flag is stored and
     *  applied at creation; otherwise the vim Compartment is reconfigured
     *  live (turning vim on mid-edit drops the user into normal mode, off
     *  restores the plain CM6 keymap). */
    setVimMode(on) {
      const next = !!on;
      if (next === vimOn) return;
      vimOn = next;
      if (view && vimCompartment) {
        const cm = getCm();
        view.dispatch({
          effects: vimCompartment.reconfigure(vimOn ? cm.vim() : []),
        });
        // The vim plugin (and its CM5 adapter) is (re)created by the
        // reconfigure above, so (re)apply the visual-line cursor fix
        // and re-apply the user's vimrc (the new plugin instance
        // starts with no user bindings).
        if (vimOn) {
          patchVimAdapter();
          if (NB.app && NB.app.getCfg) {
            const cfg = NB.app.getCfg();
            if (cfg && typeof cfg.vimrc === "string" && cfg.vimrc.length > 0) {
              try { compileVimrc(cfg.vimrc); }
              catch (_) { /* see applyVimrc */ }
            }
          }
        }
      }
    },
    /** Focus the editor. Creates the view on first call. */
    focus() { ensureView().focus(); },
    /** Blur the editor. */
    blur() { if (view) view.contentDOM.blur(); },
    /** Whether the editor has focus. */
    hasFocus() { return !!view && view.hasFocus; },
    /** Return the underlying view (for tests + scroll listeners). */
    view() { return view; },
    /** Return the editor's scroll container (the .cm-scroller el). */
    scrollDOM() { return view ? view.scrollDOM : null; },
    /** Parse + apply a user-supplied vimrc. Returns
     *  { ok, count, errors } so the caller can show the result. */
    applyVimrc(text) { return compileVimrc(text); },
    /** Test-only: tear down and re-create. Resets the host element
     *  + the onChange registry. The next access will re-create. */
    _reset() {
      const host = document.getElementById("cm-host");
      if (host) host.innerHTML = "";
      view = null;
      trailingNewline = false;
      newlineOnly = false;
      onChangeHandlers.length = 0;
    },
  };
})();
