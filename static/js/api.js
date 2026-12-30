/* api.js -- fetch wrappers + tiny pub/sub for the notebook app.
 * Modules share the global window.NB namespace. */
(function () {
  "use strict";

  window.NB = window.NB || {};

  /* The active workspace id is painted on <html data-workspace> by the
   * template, so it is available before any module runs and never changes
   * without a reload. Empty when the page has no workspace feature. */
  function workspaceId() {
    return document.documentElement.dataset.workspace || "";
  }

  /* The role the shell paints on <html data-role> is "admin", "viewer", or
   * empty (the unauthenticated login shell). With auth off there is no
   * session role either, so the server marks a full-access install with the
   * workspace list it embeds in the shell; that list is withheld only from
   * an unauthenticated visitor while auth is on. An absent attribute means
   * a shell that predates the role, which keeps full access. */
  const FULL_ACCESS = "admin";
  const VIEW_ONLY = "viewer";
  const NO_ROLE = "";

  function pageRole() {
    const role = document.documentElement.dataset.role;
    if (role === undefined) return FULL_ACCESS;
    if (role === FULL_ACCESS || role === VIEW_ONLY) return role;
    const bar = document.getElementById("workspace-bar");
    const embedsList = !!(bar && bar.dataset.workspaces !== undefined);
    return embedsList ? FULL_ACCESS : NO_ROLE;
  }

  // Every request names its workspace so the server resolves relative paths
  // against the root the page is actually showing.
  function workspaceHeaders() {
    const id = workspaceId();
    return id ? { "X-Notebook-Workspace": id } : {};
  }

  // `options.notModified` is returned verbatim for an HTTP 304. A
  // conditional GET is a success with no body, so it must not reach the
  // JSON parser (an empty body would otherwise parse as null).
  async function request(method, url, body, options) {
    const opts = {
      method,
      headers: workspaceHeaders(),
      // Always send the session cookie so the server can identify the user
      // (same-origin so the cookie is included on both same-port and
      // cross-port LAN connections to the same host).
      credentials: "same-origin",
    };
    if (body !== undefined) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
    let resp;
    try {
      resp = await fetch(url, opts);
    } catch (e) {
      // Only a transport failure (fetch rejected) is "unreachable"; HTTP
      // error statuses below stay ordinary request errors.
      NB.evt.emit("api:network-error", { url, message: e && e.message });
      throw new Error("Network error: " + e.message);
    }
    if (resp.status === 304 && options && options.notModified !== undefined) {
      return options.notModified;
    }
    let data = null;
    const text = await resp.text();
    if (text) {
      try { data = JSON.parse(text); }
      catch (e) { throw new Error("Bad JSON from server"); }
    }
    // 401 from any gated endpoint means the session expired or the user
    // logged out in another tab. Surface it as a pub/sub event so the
    // auth module can show the login modal again, and the rest of the UI
    // can pause until a fresh login completes.
    if (resp.status === 401) {
      NB.evt.emit("auth:required");
    }
    if (!resp.ok) {
      const msg = (data && data.error) || resp.statusText || "Request failed";
      const error = new Error(msg);
      // Workspace-route errors name the condition in `code`; callers key
      // their field/message mapping on it instead of matching the prose.
      if (data && typeof data.code === "string" && data.code) {
        error.code = data.code;
      }
      error.status = resp.status;
      // The parsed body travels with the error, so a caller can read a
      // refusal detail from it without re-reading the response.
      error.body = data;
      throw error;
    }
    return data;
  }

  const api = {
    getTree:       () => request("GET",  "/api/tree").then(r => r.tree),
    getFile:       (path)     => request("GET",  "/api/file?path=" + encodeURIComponent(path)),
    // Conditional GET for the change watcher: resolves to
    // {notModified:true} when the file is unchanged, otherwise the same
    // {path, content, size, mtime} object getFile returns.
    getFileMeta:   (path, since) => request("GET",
      "/api/file?path=" + encodeURIComponent(path) +
      "&ifModifiedSince=" + encodeURIComponent(String(since)),
      undefined, { notModified: { notModified: true } }),
    saveFile:      (path, content) => request("POST", "/api/file", { path, content }),
    appendFile:    (path, content, create) =>
      request("POST", "/api/file/append", { path, content, create: !!create }),
    createItem:    (path, type, content) =>
      request("POST", "/api/create", Object.assign(
        { path, type }, content !== undefined ? { content } : {})),
    moveItem:      (from, to)   => request("POST", "/api/move",  { from, to }),
    copyItem:      (from, to)   => request("POST", "/api/copy",  { from, to }),
    deleteItem:    (path)      => request("POST", "/api/delete", { path }),
    // opts = {caseSensitive, unique, order, desc}. A boolean second arg is
    // accepted as shorthand for {caseSensitive}.
    search:        (q, opts) => {
      const o = (opts && typeof opts === "object")
        ? opts : { caseSensitive: !!opts };
      const p = new URLSearchParams({
        q: String(q == null ? "" : q),
        case: o.caseSensitive ? "1" : "0",
      });
      if (o.unique) p.set("unique", "1");
      if (o.name) p.set("name", "1");
      if (o.order) p.set("order", o.order);
      if (o.desc) p.set("desc", "1");
      return request("GET", "/api/search?" + p.toString());
    },
    getGraph:      () => request("GET",  "/api/graph"),
    // Global todo markers across notes (docs/architecture/todo-markers.md).
    getTodos:      () => request("GET",  "/api/todos"),
    setTodoState:  (payload) => request("POST", "/api/todos/state", payload),
    getConfig:     () => request("GET",  "/api/config"),
    saveConfig:    (cfg)       => request("POST", "/api/config", cfg),
    getInfo:       () => request("GET",  "/api/info"),
    // ---- workspaces (named notebook roots)
    listWorkspaces: () => request("GET", "/api/workspaces"),
    createWorkspace: (name, path) => request("POST", "/api/workspaces", { name, path }),
    renameWorkspace: (id, name) =>
      request("PATCH", "/api/workspaces/" + encodeURIComponent(id), { name }),
    deleteWorkspace: (id) =>
      request("DELETE", "/api/workspaces/" + encodeURIComponent(id)),
    setActiveWorkspace: (id) => request("POST", "/api/workspaces/active", { id }),
    // Versioned workspace state. The `rev` query parameter is the
    // conditional: an equal rev answers 304 with no body, matching the
    // ifModifiedSince style above instead of an ETag.
    getWorkspaceState: (id, rev) => {
      let url = "/api/workspace-state?id=" + encodeURIComponent(id);
      if (Number.isInteger(rev)) url += "&rev=" + encodeURIComponent(String(rev));
      return request("GET", url, undefined, { notModified: { notModified: true } });
    },
    // `base` is the state this client started from; the server merges a
    // stale write against it and answers with the state it now holds.
    saveWorkspaceState: (id, state, base) =>
      request("POST", "/api/workspace-state", { id, state, base }),
    getAuthStatus: () => request("GET",  "/api/auth"),
    login:         (password)  => request("POST", "/api/login",  { password }),
    logout:        () => request("POST", "/api/logout"),
    // Save the admin and/or viewer password. Pass null for a field to
    // leave it unchanged; pass "" to clear it (clearing the admin
    // password disables auth and also drops the viewer hash and tokens).
    // When changing or clearing the admin password, adminCurrentPassword
    // is required and verified server-side.
    saveAuthPasswords: (adminPassword, adminCurrentPassword, viewerPassword) =>
      request("POST", "/api/auth/passwords", {
        admin_password: adminPassword,
        admin_current_password: adminCurrentPassword,
        viewer_password: viewerPassword,
      }),
    // Named API tokens (bearer credentials for agents/scripts). The full
    // token string is only ever returned by createAuthToken; list and
    // delete never see it.
    listAuthTokens:  () => request("GET", "/api/auth/tokens"),
    createAuthToken: (name, role) => request("POST", "/api/auth/tokens", { name, role }),
    deleteAuthToken: (name) => request("DELETE", "/api/auth/tokens/" + encodeURIComponent(name)),
    // Partial patch batch (all-or-nothing): ops follow /api/edit's schema.
    applyEdits: (path, edits) => request("POST", "/api/edit", { path, edits }),
    // ---- AI assistant (OpenAI-compatible proxy; secrets stay server-side)
    aiGetConfig: () => request("GET", "/api/ai/config"),
    // customPrompt is the global assistant instruction text; pass
    // undefined to let the server preserve whatever is stored.
    // searxngUrl is the optional SearXNG instance for the search tool;
    // pass undefined to preserve, "" to clear.
    // acp is the browser-owned ACP profile list (name/agent/model); pass
    // undefined to leave the stored profiles untouched, or the complete
    // list to replace them.
    aiSaveConfig: (servers, dflt, customPrompt, searxngUrl, acp) =>
      request("POST", "/api/ai/config", Object.assign(
        { servers, default: dflt },
        customPrompt !== undefined ? { customPrompt } : {},
        searxngUrl !== undefined ? { searxngUrl } : {},
        acp !== undefined ? { acp } : {})),
    aiProbe: (name) => request("GET", "/api/ai/probe?server=" + encodeURIComponent(name)),
    // AI agent tools: server-side fetch (CORS) and SearXNG search.
    aiFetch: (url) => request("POST", "/api/ai/fetch", { url }),
    aiSearch: (q) => request("POST", "/api/ai/search", { q }),
    // SSE relay. Does NOT use request(): the response is a text/event-stream,
    // not JSON -- we parse OpenAI-style deltas and invoke onDelta per token.
    aiChat: async (body, onDelta, signal, onEvent) => {
      const resp = await fetch("/api/ai/chat", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...workspaceHeaders(),
        },
        body: JSON.stringify(body),
        signal,
      });
      if (resp.status === 401) NB.evt.emit("auth:required");
      if (!resp.ok || !resp.body) {
        let msg = resp.statusText || "AI request failed";
        try {
          const data = await resp.json();
          if (data && data.error) msg = data.error;
        } catch (_) { /* non-JSON error body */ }
        // Mirror the in-band SSE error path: callers key the vision hint
        // and other recoveries off err.status.
        const e = new Error(msg);
        e.status = resp.status;
        throw e;
      }
      // SSE framing: messages arrive as "data: <one line>\n\n" records.
      // Line-oriented on purpose -- a chunk boundary may split a record,
      // so bytes buffer until the framing newline closes it.
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, idx).replace(/\r$/, "");
          buf = buf.slice(idx + 1);
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (payload === "[DONE]") return;
          let obj;
          try { obj = JSON.parse(payload); } catch (_) { continue; }
          // ACP agent activity frames ("acp": "<kind>") are side-channel
          // events, not deltas; hand them to onEvent and do not fall
          // through to the OpenAI delta extraction below. Inert for every
          // OpenAI provider, which never emits them.
          if (obj && typeof obj.acp === "string" && obj.acp) {
            if (onEvent) onEvent(obj);
            continue;
          }
          // Provider-supplied token counts and timings (llama.cpp, an
          // OpenAI-compatible relay) ride the final chunk; forward them
          // as-is -- this reader measures nothing.
          if (obj && (obj.usage || obj.timings)) {
            if (onEvent) onEvent({
              usage: obj.usage || null,
              timings: obj.timings || null,
            });
          }
          // The relay maps upstream HTTP failures onto an SSE error event
          // (the browser can't read the status of a streaming response
          // once it started), so an in-band {error:true} fails the call.
          if (obj && obj.error) {
            const err = new Error(obj.message ||
              "Upstream error " + (obj.status || ""));
            // Surface the upstream HTTP status so callers can tell a
            // provider rejection (>= 400) from a network/abort failure.
            err.status = obj.status;
            throw err;
          }
          const delta = obj.choices &&
                        obj.choices[0] &&
                        obj.choices[0].delta &&
                        obj.choices[0].delta.content;
          if (delta) onDelta(delta);
        }
      }
    },
  };

  /* --- on-demand vendor loading --------------------------------------
   * The heavy renderers (mermaid, graphviz, CodeMirror, KaTeX, WaveDrom)
   * are only needed once a note actually contains a diagram / the user
   * enters edit mode. Eager-loading them blocks first paint for several
   * seconds, so the renderer modules pull their bundle through here the
   * first time it is required. Scripts already in the page (or already
   * requested) resolve immediately.
   *
   * `async = false` keeps dynamically inserted scripts in insertion
   * order, which matters for bundles with an internal dependency
   * (viz.js must define window.Viz before viz.full.js augments it). */
  const scriptLoads = {};
  function loadScript(src) {
    if (scriptLoads[src]) return scriptLoads[src];
    const p = new Promise((resolve, reject) => {
      const el = document.createElement("script");
      el.src = src;
      el.async = false;
      el.onload = () => resolve(src);
      el.onerror = () => reject(new Error("Failed to load " + src));
      document.head.appendChild(el);
    });
    // Drop the memo on failure so a later render can retry (offline blip,
    // transient 5xx) instead of being permanently poisoned.
    scriptLoads[src] = p.catch((e) => { delete scriptLoads[src]; throw e; });
    return scriptLoads[src];
  }
  async function loadScripts(srcs) {
    const out = [];
    for (const s of srcs) out.push(await loadScript(s));
    return out;
  }

  /* Tiny pub/sub so modules decouple. */
  const listeners = {};
  const evt = {
    on(name, fn)  { (listeners[name] = listeners[name] || []).push(fn); },
    off(name, fn) {
      if (!listeners[name]) return;
      listeners[name] = listeners[name].filter(f => f !== fn);
    },
    emit(name, ...args) {
      (listeners[name] || []).forEach(fn => { try { fn(...args); } catch (e) { console.error(e); } });
    },
  };

  window.NB.api = api;
  window.NB.workspaceId = workspaceId;
  window.NB.pageRole = pageRole;
  window.NB.lazyload = { script: loadScript, scripts: loadScripts };
  window.NB.evt = evt;
})();