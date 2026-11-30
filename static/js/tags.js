/* tags.js -- per-file colour labels (NB.tags).
 *
 * Two shared maps, both in workspace state: `tabTags` (path -> tag name) and
 * `tagColors` (name -> one of six palette ids). A tag is keyed by path, so a
 * note open in two sessions shows one colour and a pinned tab needs no special
 * case; the colour is a property of the name, so re-colouring is one edit for
 * every note that carries it. This module owns the maps, the caps and the
 * maintenance hooks that keep them in step with renames and deletes. It
 * persists through app.js and reads nothing from the DOM.
 *
 * Every mutation emits `tags:changed`; every {ok, code} refusal emits
 * `tags:notice` with the message the surfaces show. Spec:
 * docs/architecture/tab-tags.md.
 */
(function () {
  "use strict";
  window.NB = window.NB || {};

  const TAG_NAME_MAX = 24;             // characters, after trimming
  const TAG_MAX_COUNT = 24;            // tags per workspace
  const TAG_ASSIGN_MAX = 500;          // tagged paths per workspace
  const TAG_STATE_MAX = 12 * 1024;     // JSON.stringify({tabTags, tagColors}) bytes
  const TAG_COLOR_IDS = ["red", "amber", "green", "blue", "purple", "slate"];
  const SPECIAL_PREFIX = "§";

  const TAG_FULL_MESSAGE =
    TAG_MAX_COUNT + " tags is the limit. Delete one first.";
  const TAG_ASSIGN_FULL_MESSAGE =
    TAG_ASSIGN_MAX + " tagged files is the limit. Clear one first.";
  const TAG_STATE_FULL_MESSAGE = "Tags are at their " + (TAG_STATE_MAX / 1024) +
    " KiB limit. Delete one first.";
  const TAG_READ_ONLY_MESSAGE = "Read-only: tags can’t be changed.";
  const TAG_TAKEN_MESSAGE = "That tag already exists.";
  const TAG_GONE_MESSAGE = "That tag no longer exists.";
  const TAG_EMPTY_MESSAGE = "Give the tag a name.";

  /* The refusal sentences, by code. The dialog shows them inline; tabs.js
   * shows the emitted `tags:notice` as a toast. One copy of each. */
  const TAG_MESSAGES = {
    name_empty: TAG_EMPTY_MESSAGE,
    name_taken: TAG_TAKEN_MESSAGE,
    tag_full: TAG_FULL_MESSAGE,
    assign_full: TAG_ASSIGN_FULL_MESSAGE,
    state_full: TAG_STATE_FULL_MESSAGE,
    read_only: TAG_READ_ONLY_MESSAGE,
    missing_tag: TAG_GONE_MESSAGE,
  };

  /* Both maps in stored order. `tagColors`' key order is the menu's order and
   * is never sorted: stateKey is order-sensitive, so a sort would make every
   * adopt look dirty and bump a revision. */
  let tabTags = {};
  let tagColors = {};

  /* --- helpers -------------------------------------------------------- */
  function owns(map, key) {
    return Object.prototype.hasOwnProperty.call(map, key);
  }

  function copy(map) {
    return Object.assign({}, map);
  }

  function plainMap(value) {
    return (value && typeof value === "object" && !Array.isArray(value))
      ? value : {};
  }

  function specialPath(path) {
    return typeof path === "string" && path.indexOf(SPECIAL_PREFIX) === 0;
  }

  /* Only an admin changes tags. A viewer's menus are disabled as well, so this
   * is the backstop that keeps a tag from being applied and then reverted by
   * the next poll. */
  function readOnly() {
    return !!(NB.pageRole && NB.pageRole() !== "admin");
  }

  function stateSize(tags, colors) {
    return JSON.stringify({ tabTags: tags, tagColors: colors }).length;
  }

  /* A tag name is unique case-insensitively; the stored spelling is the first
   * one created and is never rewritten by a later lookup. */
  function resolve(colors, rawName) {
    const name = String(rawName == null ? "" : rawName).trim().toLowerCase();
    if (!name) return "";
    for (const key of Object.keys(colors)) {
      if (key.toLowerCase() === name) return key;
    }
    return "";
  }

  function cleanName(rawName) {
    return String(rawName == null ? "" : rawName).trim().slice(0, TAG_NAME_MAX);
  }

  function notice(message) {
    NB.evt.emit("tags:notice", message);
  }

  function messageFor(code) {
    return TAG_MESSAGES[code] || "";
  }

  function persist() {
    if (NB.app && NB.app.setTabTags) NB.app.setTabTags(get());
  }

  function commit() {
    NB.evt.emit("tags:changed");
    persist();
  }

  function ok(name) {
    return { ok: true, code: "", name: name };
  }

  function refuse(code, name) {
    return { ok: false, code: code, name: name };
  }

  /* --- reads ---------------------------------------------------------- */
  function tagOf(path) {
    if (typeof path !== "string") return "";
    const name = tabTags[path];
    return (typeof name === "string" && owns(tagColors, name)) ? name : "";
  }

  function colorOf(path) {
    const name = tagOf(path);
    return name ? tagColors[name] : "";
  }

  function colorIds() {
    return TAG_COLOR_IDS.slice();
  }

  /* Every defined tag in `tagColors`' stored order, each with the paths that
   * carry it in `tabTags`' stored order and that `known` accepts. An absent
   * predicate filters nothing; the view folds "the tree is not loaded" into a
   * predicate that accepts everything (tab-tags.md §3). */
  function entries(known) {
    const test = typeof known === "function" ? known : null;
    const out = [];
    for (const name of Object.keys(tagColors)) {
      const paths = [];
      for (const path of Object.keys(tabTags)) {
        if (tabTags[path] !== name) continue;
        if (test && !test(path)) continue;
        paths.push(path);
      }
      out.push({ name: name, color: tagColors[name], paths: paths });
    }
    return out;
  }

  /* Deep copy: the caller (cfg, lastServerState, a test) never shares an
   * object with this module. */
  function get() {
    return { tabTags: copy(tabTags), tagColors: copy(tagColors) };
  }

  /* --- mutations ------------------------------------------------------ */
  /* Creating a name that already exists returns the existing tag, stored
   * spelling and colour, and writes nothing: creation assigns, it never
   * re-colours. `created` is true only for a fresh definition, so a caller
   * can undo a refused follow-up write without deleting a peer's tag.
   *
   * `opts.definitionOnly` is the Tags view's `+`, which has no note to apply
   * a reused tag to: an existing name is `name_taken` there, not a reuse, and
   * a call with no colour is the name check that runs before the colour step
   * opens. */
  function create(rawName, colorId, opts) {
    const definitionOnly = !!(opts && opts.definitionOnly);
    const name = cleanName(rawName);
    const existing = resolve(tagColors, name);
    if (readOnly()) return refuse("read_only", existing || name);
    if (!name) return refuse("name_empty", "");
    if (existing) {
      if (!definitionOnly) return Object.assign(ok(existing), { created: false });
      notice(TAG_TAKEN_MESSAGE);
      return refuse("name_taken", existing);
    }
    if (definitionOnly && colorId === undefined) return ok(name);
    // An id outside the closed set has no definition to store.
    if (TAG_COLOR_IDS.indexOf(colorId) < 0) return refuse("missing_tag", name);
    if (Object.keys(tagColors).length >= TAG_MAX_COUNT) {
      notice(TAG_FULL_MESSAGE);
      return refuse("tag_full", name);
    }
    tagColors[name] = colorId;
    if (stateSize(tabTags, tagColors) > TAG_STATE_MAX) {
      delete tagColors[name];
      notice(TAG_STATE_FULL_MESSAGE);
      return refuse("state_full", name);
    }
    commit();
    return Object.assign(ok(name), { created: true });
  }

  /* One value changes, no assignment does, and every note carrying the tag
   * repaints on the single render the emit causes. */
  function setColor(rawName, colorId) {
    const name = resolve(tagColors, rawName);
    if (readOnly()) return refuse("read_only", name || cleanName(rawName));
    if (!name) return refuse("missing_tag", cleanName(rawName));
    if (TAG_COLOR_IDS.indexOf(colorId) < 0) return refuse("missing_tag", name);
    if (tagColors[name] === colorId) return ok(name);
    const before = tagColors[name];
    tagColors[name] = colorId;
    if (stateSize(tabTags, tagColors) > TAG_STATE_MAX) {
      tagColors[name] = before;
      notice(TAG_STATE_FULL_MESSAGE);
      return refuse("state_full", name);
    }
    commit();
    return ok(name);
  }

  /* One atomic mutation: the definition keeps its stored position and its
   * colour, and every assignment that carried the old spelling follows, so
   * no entry is added, dropped or re-pointed. The budget check runs on the
   * candidate maps, so a refusal leaves both installed maps untouched. */
  function renameTag(rawOld, rawNew) {
    const from = resolve(tagColors, rawOld);
    const name = cleanName(rawNew);
    if (readOnly()) return refuse("read_only", from || name);
    if (!from) {
      notice(TAG_GONE_MESSAGE);
      return refuse("missing_tag", name);
    }
    if (!name) return refuse("name_empty", from);
    // The same spelling is a no-op: nothing changes, so nothing is written.
    if (name === from) return ok(from);
    const clash = resolve(tagColors, name);
    if (clash && clash !== from) {
      notice(TAG_TAKEN_MESSAGE);
      return refuse("name_taken", clash);
    }
    const colors = {};
    for (const key of Object.keys(tagColors)) {
      colors[key === from ? name : key] = tagColors[key];
    }
    const old = from.toLowerCase();
    const tags = {};
    for (const path of Object.keys(tabTags)) {
      const value = tabTags[path];
      tags[path] = value.toLowerCase() === old ? name : value;
    }
    if (stateSize(tags, colors) > TAG_STATE_MAX) {
      notice(TAG_STATE_FULL_MESSAGE);
      return refuse("state_full", name);
    }
    tabTags = tags;
    tagColors = colors;
    commit();
    return ok(name);
  }

  function assign(path, rawName) {
    const name = resolve(tagColors, rawName);
    if (readOnly()) return refuse("read_only", name || cleanName(rawName));
    if (typeof path !== "string" || !path || specialPath(path)) {
      return refuse("special_path", name);
    }
    if (!name) return refuse("missing_tag", cleanName(rawName));
    if (tabTags[path] === name) return ok(name);
    // The assignment cap bounds the map's size, so re-tagging an existing path
    // still works at it.
    if (!owns(tabTags, path) && Object.keys(tabTags).length >= TAG_ASSIGN_MAX) {
      notice(TAG_ASSIGN_FULL_MESSAGE);
      return refuse("assign_full", name);
    }
    const before = tabTags[path];
    const had = owns(tabTags, path);
    tabTags[path] = name;
    if (stateSize(tabTags, tagColors) > TAG_STATE_MAX) {
      if (had) tabTags[path] = before;
      else delete tabTags[path];
      notice(TAG_STATE_FULL_MESSAGE);
      return refuse("state_full", name);
    }
    commit();
    return ok(name);
  }

  function clear(path) {
    if (readOnly()) return false;
    if (typeof path !== "string" || !owns(tabTags, path)) return false;
    delete tabTags[path];
    commit();
    return true;
  }

  /* Deleting a definition drops every assignment that carries it, so
   * `tagColors` can shrink (D7). */
  function deleteTag(rawName) {
    if (readOnly()) return false;
    const name = resolve(tagColors, rawName);
    if (!name) {
      notice(TAG_GONE_MESSAGE);
      return false;
    }
    delete tagColors[name];
    for (const path of Object.keys(tabTags)) {
      if (tabTags[path] === name) delete tabTags[path];
    }
    commit();
    return true;
  }

  /* --- boot and remote path ------------------------------------------- */
  /* Sanitise, copy and install, then emit. Never persists: the caller owns the
   * value it just loaded, exactly like NB.bookmarks.set. */
  function set(state) {
    const src = plainMap(state);
    const colors = sanitiseColors(src.tagColors);
    tagColors = colors;
    tabTags = fitBudget(sanitiseTags(src.tabTags, colors), colors);
    NB.evt.emit("tags:changed");
  }

  function sanitiseColors(src) {
    const out = {};
    const map = plainMap(src);
    let count = 0;
    for (const key of Object.keys(map)) {
      if (count >= TAG_MAX_COUNT) break;
      const name = key.trim();
      const color = map[key];
      if (!name || typeof color !== "string") continue;
      if (TAG_COLOR_IDS.indexOf(color) < 0) continue;
      // A later spelling that differs only in case is the same tag: the first
      // stored spelling wins, so resolve() has exactly one entry to address.
      if (resolve(out, name)) continue;
      out[name] = color;
      count++;
    }
    return out;
  }

  /* An assignment whose name has no definition is dropped, and the stored
   * spelling wins so "Finance" and "finance" can never become two entries. */
  function sanitiseTags(src, colors) {
    const out = {};
    const map = plainMap(src);
    let count = 0;
    for (const path of Object.keys(map)) {
      if (count >= TAG_ASSIGN_MAX) break;
      const value = map[path];
      if (typeof value !== "string" || !path || specialPath(path)) continue;
      const name = resolve(colors, value);
      if (!name) continue;
      out[path] = name;
      count++;
    }
    return out;
  }

  /* Drop the newest stored entries until the state fits, so a hand-edited
   * state cannot 400 every write forever. */
  function fitBudget(tags, colors) {
    const paths = Object.keys(tags);
    while (paths.length && stateSize(tags, colors) > TAG_STATE_MAX) {
      delete tags[paths.pop()];
    }
    const names = Object.keys(colors);
    while (names.length && stateSize(tags, colors) > TAG_STATE_MAX) {
      const name = names.pop();
      delete colors[name];
      for (const path of Object.keys(tags)) {
        if (tags[path] === name) delete tags[path];
      }
    }
    return tags;
  }

  /* --- maintenance ---------------------------------------------------- */
  /* `known(path)` says whether the path still exists; an untagged path is
   * simply absent. Called at boot with the tree predicate and by the delete
   * handler with its complement, never on a sidebar refresh (D5). */
  function prune(known) {
    if (typeof known !== "function") return;
    let dropped = false;
    for (const path of Object.keys(tabTags)) {
      if (known(path)) continue;
      delete tabTags[path];
      dropped = true;
    }
    if (dropped) commit();
  }

  /* A file, a folder or one item of a multi-item move: the path itself and
   * everything under it, keeping each entry's stored position. */
  function rekey(from, to) {
    if (typeof from !== "string" || typeof to !== "string" || !from || !to) return;
    if (from === to) return;
    const prefix = from + "/";
    const next = {};
    let moved = false;
    for (const path of Object.keys(tabTags)) {
      let key = path;
      if (path === from) key = to;
      else if (path.indexOf(prefix) === 0) key = to + path.slice(from.length);
      if (key !== path) moved = true;
      next[key] = tabTags[path];
    }
    if (!moved) return;
    tabTags = next;
    fitBudget(tabTags, tagColors);
    commit();
  }

  NB.tags = {
    colorOf, tagOf, colorIds, entries, messageFor,
    create, setColor, renameTag, assign, clear, deleteTag,
    get, set, prune, rekey,
  };

  NB.evt.on("file:moved", ({ from, to }) => rekey(from, to));
  NB.evt.on("file:deleted", (path) => {
    if (typeof path !== "string" || !path) return;
    const prefix = path + "/";
    prune((p) => p !== path && p.indexOf(prefix) !== 0);
  });
})();
