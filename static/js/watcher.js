/* watcher.js -- detect external file changes (e.g. edits made in another
 * app) for files the editor already has cached. Uses the File System
 * Observer API (Chrome/Edge 133+) for push-style notifications when the
 * user has granted a handle on the notebook/ folder; falls back to a 5s
 * conditional-GET poll against /api/file?ifModifiedSince= on browsers
 * that don't have it.
 *
 * The polling fallback starts automatically on app load so external
 * changes are detected by default. Each tick first checks whether the
 * file tree changed (new / renamed / deleted notes) and refreshes the
 * sidebar when it did, then re-checks any open file's mtime via a
 * conditional GET -- a notebook with nothing open costs just one small
 * tree fetch per tick. Polling (and the native observer) pause while
 * the tab is hidden and resume with an immediate check when the user
 * returns, so the page never pulls data nobody is looking at. The
 * native observer is still opt-in: enabling it asks for folder access
 * via showDirectoryPicker(), which only fires from a user gesture, so
 * upgrading to native mode is a one-click action in Settings. */
(function () {
  "use strict";
  window.NB = window.NB || {};

  const POLL_MS = 5000;
  const SELF_SAVE_WINDOW_MS = 1500;     // ignore our own writes within this window

  // path -> last seen mtime
  const knownMtime = new Map();
  // path -> until-ts: changes within this window are our own save's echo
  const selfSaveUntil = new Map();

  /* Move a map entry (and every descendant entry) to the new path. */
  function rekeyPathMap(map, from, to) {
    const prefix = from + "/";
    for (const key of Array.from(map.keys())) {
      const mapped = key === from ? to
        : (key.startsWith(prefix) ? to + key.slice(from.length) : null);
      if (mapped === null) continue;
      const value = map.get(key);
      map.delete(key);
      map.set(mapped, value);
    }
  }

// Native observer state
  let observer = null;
  let watching = false;                  // true iff an observer is active
  let pollTimer = null;                 // active when native isn't available
  let watchedRoot = null;              // user-visible label, for the UI button
  let nativeHandle = null;             // the directory handle we're observing
  // Set by arm() once the boot has settled. Nothing polls, and nothing
  // refreshes the tree on focus, before it: a poll is a gated read, so the
  // boot's auth gate and config have to answer first (boot-pipeline.md §3).
  let armed = false;

  /* --- public API ----------------------------------------------------- */

  const watcher = {
    /* Set the mtime baseline for a file we just loaded ourselves. Skips
     * the next "change" we see for this file so opening doesn't trigger
     * a phantom reload. */
    noteOpened(path, mtime) {
      if (mtime == null) return;
      knownMtime.set(path, mtime);
    },

    /* Forget a file we no longer care about (closed tab, dropped cache). */
    forget(path) { knownMtime.delete(path); selfSaveUntil.delete(path); },

    /* True if the native observer is active. */
    isWatching() { return watching; },

    /* True if any change-detection mechanism is running (native observer
     * or polling fallback). Use this to decide the on/off label. */
    isActive() { return watching || !!pollTimer; },

    /* Coarse state for the UI: "off" | "polling" | "watching".
     * "polling" is the auto-started fallback that ships enabled;
     * "watching" is the native observer the user opted into. */
    state() {
      if (watching) return "watching";
      if (pollTimer) return "polling";
      return "off";
    },

    /* UI label: "Watching <folder>" / "Polling (5s)" / "Watching off". */
    describe() {
      if (watching) return "Watching " + (watchedRoot || "folder");
      if (pollTimer) return "Polling (5s)";
      return "Watching off";
    },

    /* User clicked the toggle (in Settings). Try the native observer
     * first (which prompts for folder access); if the browser doesn't
     * support it, or the user cancels, fall back to polling so the
     * toggle still does something. */
    async enable() {
      if (watching || pollTimer) return;
      if (window.FileSystemObserver && window.showDirectoryPicker) {
        try {
          const handle = await window.showDirectoryPicker({ mode: "read" });
          await startObserver(handle);
          return;
        } catch (e) {
          // User cancelled the picker, or revoked permission. Fall
          // through to the polling fallback so the click wasn't wasted.
          if (e && e.name === "AbortError") return;
        }
      }
      startPolling_(true);
    },

    /* Start just the polling fallback -- no permission prompt, no
     * native observer. A no-op if anything is already running. */
    startPolling() {
      if (watching || pollTimer) return;
      startPolling_(true);
    },

    /* Mark the boot settled and start change detection. Nothing polls and
     * nothing refreshes the tree on focus before this, because both are
     * gated reads and the boot's gate and config have to answer first. The
     * first poll is one POLL_MS later, so it cannot race the boot's own
     * requests. app.js disables the poller directly after arming when the
     * user saved watching off; `armed` stays set, so the focus catch-up
     * keeps working for that user too. */
    arm() {
      if (armed) return;
      armed = true;
      if (watching || pollTimer) return;
      startPolling_(false);
    },

    disable() {
      if (observer) { try { observer.disconnect(); } catch (_) {} observer = null; }
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      watching = false;
      watchedRoot = null;
      nativeHandle = null;
      suspendedMode = null;   // a hidden-tab resume must not restart it
    },

    /* Called by viewer.save() so the observer can swallow the echo.
     * Returns the previous deadline so a caller whose write was refused
     * (an HTTP error means nothing was written) can put it back. */
    noteSelfSave(path) {
      const prev = selfSaveUntil.get(path);
      selfSaveUntil.set(path, Date.now() + SELF_SAVE_WINDOW_MS);
      return prev;
    },
    restoreSelfSave(path, prev) {
      if (prev == null) selfSaveUntil.delete(path);
      else selfSaveUntil.set(path, prev);
    },

    /* Re-check the file tree and refresh the sidebar if it changed.
     * Public so callers (and tests) can trigger a sync on demand. */
    refreshTree,
  };

  /* --- native observer ------------------------------------------------ */
  async function startObserver(handle) {
    // Walk the handle we were granted and pre-seed mtimes for any file we
    // already have cached. We don't recursively walk the whole tree --
    // the observer fires for any change inside, and we only care about
    // paths in `knownMtime`.
    observer = new FileSystemObserver((records) => {
      for (const r of records) {
        handleExternalRecord(r);
      }
    });
    await observer.observe(handle, { recursive: true });
    watching = true;
    nativeHandle = handle;
    watchedRoot = handle.name || "folder";
  }

  function handleExternalRecord(r) {
    if (!r || r.type === "errored" || r.type === "unknown") return;
    // FileSystemObserver gives us a FileSystemHandle and a path inside it.
    // The path is an array of names from the watched root; join it.
    const rel = (r.changedHandle && relativePathOf(r.changedHandle, r.relativePathComponents))
             || (Array.isArray(r.relativePathComponents)
                  ? r.relativePathComponents.join("/")
                  : null);
    if (!rel) return;
    // Only react to .md files (the rest of the app ignores non-md anyway).
    if (!rel.toLowerCase().endsWith(".md")) return;
    if (r.type === "disappeared") {
      // The viewer's tabs.js already listens for the explicit file:deleted
      // event from the sidebar; we don't want to double-fire here. But the
      // row should still vanish from the tree.
      refreshTreeSoon();
      return;
    }
    // Structural changes (a note created, or moved/renamed) belong in the
    // file sidebar too; content edits go through the viewer reload below.
    if (r.type === "appeared" || r.type === "moved") refreshTreeSoon();
    notifyChange(rel);
  }

  function relativePathOf(handle, components) {
    if (Array.isArray(components) && components.length) return components.join("/");
    return handle && handle.name;
  }

  /* --- polling fallback ---------------------------------------------- */
  function startPolling_(immediate) {
    pollTimer = setInterval(pollOnce, POLL_MS);
    watching = false;
    watchedRoot = null;
    // An explicit start (the Settings toggle, a resume after a hidden tab)
    // also ticks once on a macrotask so the UI feels alive. watcher.js is
    // deferred and loads *before* sidebar.js (which creates NB.sidebar), so
    // a synchronous pollOnce() here has refreshTree() bail on the missing
    // NB.sidebar and drops the first tree check. A setTimeout(0) runs after
    // every deferred script has evaluated, so the sidebar exists by then.
    // arm() passes false: its first tick is the interval's own.
    if (immediate) setTimeout(pollOnce, 0);
  }

  async function pollOnce() {
    // First, detect structural changes (new / renamed / deleted files and
    // folders) and refresh the sidebar tree when they happen. This is what
    // makes externally-created notes show up in the file list without a
    // page reload. The JSON comparison inside refreshTree() keeps it a
    // cheap no-op (aside from the fetch itself) when nothing changed.
    await refreshTree();
    // Then re-check any open file's mtime via a conditional GET. Gated on
    // the viewer having something cached -- no open files, no work.
    if (!knownMtime.size) return;
    for (const [path, mtime] of knownMtime) {
      // No baseline mtime (never opened cleanly, or a response came
      // back without one) -- we'd treat every poll as a "change" and
      // thrash the cache. Skip until noteOpened() seeds a real value.
      if (mtime == null) continue;
      try {
        const data = await NB.api.getFileMeta(path, mtime);
        if (data && data.notModified) continue;
        if (!data) { knownMtime.delete(path); continue; }
        if (data.mtime != null) knownMtime.set(path, data.mtime);
        if (isSelfSave(path)) continue;
        notifyChange(path, data);
      } catch (e) {
        // A transport blip keeps the baseline for the next tick; an HTTP
        // refusal (deleted file, lost permission) drops it so a dead path
        // is not re-polled forever.
        if (e && e.status) knownMtime.delete(path);
      }
    }
  }

  /* --- sidebar tree sync ---------------------------------------------- */
  /* External file operations (creating / renaming / deleting a note in
   * another app, or on the server machine) shouldn't need a page reload
   * to show up in the file sidebar. Both detection paths funnel into
   * refreshTree(): the polling fallback calls it every tick (cheap -- the
   * fetched tree is JSON-compared against the one the sidebar last
   * rendered, so a no-op when nothing structural changed), and the native
   * observer calls refreshTreeSoon(), a debounced wrapper so a burst of
   * records (e.g. a git checkout creating many files at once) coalesces
   * into a single fetch. */
  async function refreshTree() {
    if (!armed) return;                  // no read before the boot arms it
    if (!NB.sidebar || typeof NB.sidebar.getTree !== "function" ||
        typeof NB.sidebar.refresh !== "function") return;
    let fresh;
    try {
      fresh = (await NB.api.getTree()) || [];
    } catch (e) { /* network blip; try again next tick */ return; }
    // The tree only encodes structure (names / paths / folders), so a
    // content-only edit of an open file compares equal and skips the
    // re-render. Deferring the render to the sidebar's own refresh()
    // keeps bookmark pruning and the row re-build in one place.
    if (JSON.stringify(fresh) === JSON.stringify(NB.sidebar.getTree())) return;
    await NB.sidebar.refresh();
  }

  let treeRefreshTimer = null;
  function refreshTreeSoon() {
    if (treeRefreshTimer) return;
    treeRefreshTimer = setTimeout(() => {
      treeRefreshTimer = null;
      refreshTree();
    }, 300);
  }

  /* --- shared notify path -------------------------------------------- */
  function notifyChange(path, freshData) {
    if (isSelfSave(path)) return;
    NB.evt.emit("file:external-change", { path, data: freshData || null });
  }

  function isSelfSave(path) {
    const until = selfSaveUntil.get(path);
    if (!until) return false;
    if (Date.now() > until) { selfSaveUntil.delete(path); return false; }
    return true;
  }

  /* --- refresh when the window regains focus -------------------------
   * The common case for an external change is the user editing a note in
   * another app, then clicking back into the browser. The 5s poll would
   * otherwise make the sidebar feel stale for up to a tick; an immediate
   * tree check on focus (the same cheap JSON compare) makes a file
   * created or renamed on disk show up the moment the user looks. No
   * listener while native observing -- the observer is already push-based
   * and refreshTreeSoon() fires on its records. Nor before boot has armed
   * change detection: that catch-up is a gated read too. */
  window.addEventListener("focus", () => {
    if (!armed || watching) return;
    refreshTree();
  });

  /* --- pause while hidden, resume when visible -----------------------
   * When the tab is hidden there's nothing on screen to repaint, so
   * the 5s poll (and the native observer) would be pure waste -- network
   * requests and observer work for a page nobody is looking at. On hide
   * we tear down whichever mechanism is running and remember which one
   * it was; on return we restart it with an immediate check so any
   * changes that happened while the user was away are picked up the
   * moment they look at the page again. */
  let suspendedMode = null;             // "watching" | "polling" | null
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      suspendedMode = watching ? "watching"
                    : pollTimer ? "polling"
                    : null;
      if (observer) { try { observer.disconnect(); } catch (_) {} }
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      return;
    }
    if (!suspendedMode) return;
    const mode = suspendedMode;
    suspendedMode = null;
    if (mode === "watching" && observer && nativeHandle) {
      // Re-observe the same handle we disconnected on hide. If the
      // permission was revoked while hidden, fall back to polling so
      // change detection keeps working.
      Promise.resolve(observer.observe(nativeHandle, { recursive: true }))
        .catch(() => { watching = false; startPolling_(true); });
    } else if (mode === "polling") {
      startPolling_(true);   // immediate first tick covers time spent away
    }
  });

  // Keep the mtime baseline and self-save window attached to a note after
  // its file or a parent folder is moved.
  NB.evt.on("file:moved", ({ from, to }) => {
    if (!from || !to || from === to) return;
    rekeyPathMap(knownMtime, from, to);
    rekeyPathMap(selfSaveUntil, from, to);
  });

  // A 401 (or an explicit sign-out) wipes the shell: stop polling at once, or
  // every tick keeps asking gated reads behind the sign-in modal. `armed` goes
  // with it, so the focus catch-up stays quiet too; a fresh login reloads the
  // page, which arms the watcher again.
  NB.evt.on("auth:locked", () => {
    armed = false;
    watcher.disable();
  });

  NB.watcher = watcher;

  /* Change detection starts when app.js arms it, not here: every tick is a
   * gated read, so nothing may poll before the boot's auth gate has passed
   * and the saved `watchEnabled` choice is known (boot-pipeline.md §2, §3).
   * External file-change detection is still on by default: every 5s we check
   * whether the file tree changed (refreshing the sidebar when a note was
   * added / renamed / deleted elsewhere) and re-check any file in the
   * viewer's cache via a conditional GET -- that's what lets a new note
   * appear in the sidebar without a page reload. Users who want push-style
   * native notifications (no polling, no network) can grant folder access via
   * the "Enable" button in Settings -- that upgrades them to the
   * FileSystemObserver path and tears down the poller. */
})();