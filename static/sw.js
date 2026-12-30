/* Service worker for the notebook PWA.
 *
 * STRATEGY: network-first for pages and static assets, cache fallback
 * only when offline; /api/ is always network-only (data must be live,
 * never cached). The earlier cache-first strategy froze every precached
 * file at install time -- style.css changes never reached browsers that
 * had an older install, which made in-flight CSS bugfixes look like they
 * "didn't work". Network-first trades a (cheap, LAN-local) request per
 * asset for always-fresh code; the cache is still populated (precached
 * at install + updated on every successful fetch) so offline launches
 * keep working.
 *
 * CACHE is versioned: bumping the name makes every installed worker
 * re-run install (re-precache the current assets) and activate (delete
 * the old cache). */
/* Bumped v7 -> v8: the newly precached copy-image.js must reach already
 * installed workers, which only re-run install when CACHE changes. */
/* Bumped v8 -> v9: the newly precached bookmarks.js must reach already installed workers. */
/* Bumped v9 -> v10: mobile.js joins the precache. */
/* Bumped v10 -> v11: the opaque v2 icon set replaces the transparent icons. */
/* Bumped v11 -> v12: the Graphviz / WaveDrom designer modules join the precache. */
/* Bumped v12 -> v13: navigation requests fall back to the cached app shell. */
/* Bumped v13 -> v14: the phone WYSIWYG edit surface (CSS + JS) must reach
 * already installed workers. */
/* Bumped v14 -> v15: the shared dialog helper must reach already installed
 * workers. */
/* Bumped v15 -> v16: the top-bar search module is gone; the side-panel
 * Search is the only search surface. */
/* Bumped v16 -> v17: the graph split into graph-2d.js + graph-3d.js, so
 * already installed workers must re-precache the new renderer modules. */
/* Bumped v17 -> v18: the new table-editor.js must reach already installed workers. */
/* Bumped v18 -> v19: the vendored DOMPurify bundle (AI reply sanitizer) joins
 * the precache. */
/* Bumped v19 -> v20: the new workspaces.js must reach already installed
 * workers. */
/* Bumped v20 -> v21: the workspace switcher moved to the topbar chip and
 * the activity-bar glyph, so the shell and workspaces.js must refresh. */
/* Bumped v21 -> v22: the new sessions.js joins the precache, and the shell
 * carries the Sessions view host. */
/* Bumped v23 -> v24: the viewer split into #viewer-scroll (the scroller) and
 * #viewer-content (the page). The shell and viewer.js must refresh together,
 * so an installed worker must re-precache both. */
/* Bumped v24 -> v25: the top-bar session label became a picker, so the shell,
 * style.css and sessions.js must refresh together. */
/* Bumped v25 -> v26: the shared edit-window history module joins the precache. */
/* Bumped v26 -> v27: the tab strip scrolls on a plain mouse wheel, so tabs.js
 * (and its CSS comment) must reach already installed workers. */
/* Bumped v27 -> v28: cross-device session sync adds the /api/workspace-state
 * read and the client loop, so api.js and app.js must reach already installed
 * workers. */
/* Bumped v28 -> v29: session rows are drag-reorderable and a sync response can
 * no longer overwrite a newer local change, so sessions.js, tabs.js, app.js
 * and style.css must reach already installed workers. */
/* Bumped v29 -> v30: the phone rail is six views plus More, the More sheet is
 * new, and Sessions is reachable on a phone, so the shell, style.css,
 * activity.js, mobile.js, sessions.js and dialog.js must refresh together. */
/* Bumped v30 -> v31: the §sessions page joins the shell, so the shell,
 * style.css, tabs.js, sessions.js and the new sessions-page.js must refresh
 * together. sessions-page.js is precached: it registers the special tab
 * before app.js restores a saved §sessions, and a missing registration would
 * drop that tab from the state. */
/* Bumped v31 -> v32: a resumed phone makes one catch-up read of the shared
 * workspace state, so app.js and mobile.js must reach already installed
 * workers. */
/* Bumped v32 -> v33: ACP profiles are editable from Settings -> AI, so
 * settings.js and ai.js must reach already installed workers (api.js carries
 * the save call, style.css the row layout). */
/* Bumped v34 -> v35: spellcheck.js gained the note's code vocabulary, the
 * inflection matcher and the software-terms list, so installed workers must
 * refresh it. typo.js and the dictionaries/word list are fetched on demand
 * (below). */
/* Bumped v35 -> v36: the hybrid menu gained "Edit list…" and
 * list-editor.js ships with its own overlay, so installed workers must
 * refresh hybrid.js, list-editor.js, index.html and style.css. */
/* Bumped v36 -> v37: hybrid.js changed the saved-render key so a block
 * ending in a space no longer rebuilds the view on autosave, so installed
 * workers must refresh hybrid.js. */
/* Bumped v37 -> v38: the Explorer's top section gained a splitter, so the
 * shell, style.css, app.js and vimnav.js must refresh together. */
/* Bumped v38 -> v39: the new tags.js joins the precache, so already installed
 * workers re-run install and refresh the shell that loads it. */
/* Bumped v39 -> v40: the Tags view (tags-view.js) joins the precache, so the
 * shell that registers the view and the module itself refresh together. */
/* Bumped v41 -> v42: the tag dialog joins the precache, so an installed
 * worker refreshes the shell that opens it. */
/* Bumped v42 -> v43: the phone Settings sheet is now a full page, and the
 * rail is five views plus More with a side gutter, so the shell, style.css,
 * mobile.js, activity.js and the status-bar meta must refresh together. */
/* Bumped v43 -> v44: the app icon is the brand mark on a paper tile now, so
 * the three precached icon files change name. */
/* Bumped v45 -> v46: the "/" shell now ships the phone's boot-hold card, so a
 * stale shell would boot without one. */
/* Bumped v46 -> v47: each tab remembers its reading position (viewer.js,
 * tabs.js) and the phone resume carries only the path (mobile.js), so all
 * three must reach already installed workers, as must the sign-out purge of
 * the new key (auth.js). */
/* Bumped v47 -> v48: the layout editor window joins the precache, so installed workers must refresh layout-editor.js, hybrid.js, viewer.js, index.html and style.css. */
/* Bumped v48 -> v49: the site icon picker adds thirteen site-icon SVGs, so installed workers must refresh the shell, settings.js, app.js, style.css and the icon files. */
/* Bumped v49 -> v50: the hybrid link dialog joins the precache, so an
 * installed worker refreshes the shell, link-dialog.js, hybrid.js and style.css. */
/* Bumped v50 -> v51: the Spelling review window joins the precache, so an
 * installed worker refreshes the shell, spelling-review.js, spellcheck.js,
 * hybrid.js and style.css. */
/* Bumped v51 -> v52: list categories join the precedence load before
 * viewer.js, so installed workers must refresh list-categories.js, viewer.js,
 * hybrid.js, export.js, list-editor.js, index.html and style.css. */
/* Bumped v52 -> v53: the site icon picker is grouped and adds twelve site-icon SVGs, so installed workers must refresh index.html, settings.js, app.js, style.css and the icon files. */
/* Bumped v53 -> v54: the hybrid edit-exit dialog joins the precache, so an
 * installed worker refreshes the shell, edit-exit-dialog.js, dialog.js,
 * hybrid.js, tabs.js, viewer.js, mobile.js and style.css. */
/* Bumped v54 -> v55: the Spelling review window shows row context and a custom
 * replacement field, so an installed worker refreshes the shell, spellcheck.js,
 * spelling-review.js and style.css. */
/* Bumped v55 -> v56: the Todos view (todos-view.js) and the shared marker
 * scanner (todo-markers.js) join the precache. */
const CACHE = "notebook-v56";
// Only the assets needed to boot are precached. The heavy on-demand
// renderer bundles (mermaid, graphviz, CodeMirror, KaTeX, WaveDrom) are
// deliberately NOT listed: precaching 6.8MB at install would make the
// first page load slow again. They are fetched on first use and mirror
// into the cache through the network-first handler like any other asset,
// so offline still works once a note has used that renderer.
const PRECACHE = [
  "/",
  "/static/manifest.json",
  "/static/favicon.svg",
  "/static/icons/site/open-book.svg",
  "/static/icons/site/books.svg",
  "/static/icons/site/library.svg",
  "/static/icons/site/journal.svg",
  "/static/icons/site/notebook-pen.svg",
  "/static/icons/site/tome.svg",
  "/static/icons/site/compass.svg",
  "/static/icons/site/moon.svg",
  "/static/icons/site/sun.svg",
  "/static/icons/site/leaf.svg",
  "/static/icons/site/star.svg",
  "/static/icons/site/flame.svg",
  "/static/icons/site/rocket.svg",
  "/static/icons/site/flask.svg",
  "/static/icons/site/test-tubes.svg",
  "/static/icons/site/microscope.svg",
  "/static/icons/site/atom.svg",
  "/static/icons/site/dna.svg",
  "/static/icons/site/petri-dish.svg",
  "/static/icons/site/chip.svg",
  "/static/icons/site/terminal.svg",
  "/static/icons/site/telescope.svg",
  "/static/icons/site/mountains.svg",
  "/static/icons/site/sigma.svg",
  "/static/icons/site/music.svg",
  "/static/icons/icon-192-v4.png",
  "/static/icons/icon-512-v4.png",
  "/static/icons/apple-touch-icon-v4.png",
  "/static/css/style.css",
  "/static/css/vimnav.css",
  "/static/vendor/marked.min.js",
  "/static/vendor/highlight.min.js",
  "/static/vendor/purify.min.js",
  "/static/vendor/turndown.browser.js",
  "/static/vendor/turndown-plugin-gfm.browser.js",
  "/static/js/api.js",
  "/static/js/dialog.js",
  "/static/js/auth.js",
  "/static/js/cm-bridge.js",
  "/static/js/lightbox.js",
  "/static/js/blocks.js",
  "/static/js/menu.js",
  "/static/js/spellcheck.js",
  "/static/js/spelling-review.js",
  "/static/js/mermaid.js",
  "/static/js/wavedrom.js",
  "/static/js/katex.js",
  "/static/js/viz.js",
  "/static/js/htmlpreview.js",
  "/static/js/svg.js",
  "/static/js/copy-image.js",
  "/static/js/list-categories.js",
  "/static/js/todo-markers.js",
  "/static/js/viewer.js",
  "/static/js/editbar.js",
  "/static/js/hybrid.js",
  "/static/js/table-edit.js",
  "/static/js/list-edit.js",
  "/static/js/table-view.js",
  "/static/js/table-select.js",
  "/static/js/edit-window.js",
  "/static/js/table-editor.js",
  "/static/js/list-editor.js",
  "/static/js/layout-editor.js",
  "/static/js/watcher.js",
  "/static/js/outline.js",
  "/static/js/sidebar.js",
  "/static/js/tags.js",
  "/static/js/tag-dialog.js",
  "/static/js/link-dialog.js",
  "/static/js/edit-exit-dialog.js",
  "/static/js/tabs-view.js",
  "/static/js/tags-view.js",
  "/static/js/todos-view.js",
  "/static/js/tabs.js",
  "/static/js/windows.js",
  "/static/js/settings.js",
  "/static/js/export.js",
  "/static/js/mermaid-designer.js",
  "/static/js/designer-shell.js",
  "/static/js/dot-designer.js",
  "/static/js/wavedrom-designer.js",
  "/static/js/ai.js",
  "/static/js/activity.js",
  "/static/js/bookmarks.js",
  "/static/js/sessions.js",
  "/static/js/sessions-page.js",
  "/static/js/mobile.js",
  "/static/js/workspaces.js",
  "/static/js/graph-2d.js",
  "/static/js/graph-3d.js",
  "/static/js/graph.js",
  "/static/js/vimnav.js",
  "/static/js/shortcuts.js",
  "/static/js/app.js",
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  if (e.request.url.startsWith(self.location.origin + "/api/")) {
    e.respondWith(networkOnly(e.request));
    return;
  }
  e.respondWith(networkFirst(e.request));
});

/* Live data: never serve from cache, never store. Offline surfaces an
 * explicit 503 JSON error the app can show. */
async function networkOnly(req) {
  try {
    return await fetch(req);
  } catch {
    return new Response(JSON.stringify({ error: "Offline" }), {
      status: 503,
      headers: { "Content-Type": "application/json" },
    });
  }
}

/* Pages + static assets: hit the network first so every deploy is picked
 * up immediately; mirror successful responses into the cache so the
 * offline copy stays current; fall back to the cache when offline. */
async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  try {
    const fresh = await fetch(req);
    if (fresh && fresh.ok) {
      cache.put(req, fresh.clone());
    }
    return fresh;
  } catch {
    let cached = await cache.match(req);
    // Any in-app URL (a deep link, or a reload that kept ?file=...) is
    // served by the same SPA shell. Only "/" is precached, so a navigation
    // needs that fallback to boot offline.
    if (!cached && req.mode === "navigate") cached = await cache.match("/");
    if (cached) return cached;
    return new Response("Offline", { status: 503 });
  }
}
