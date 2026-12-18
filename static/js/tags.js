/* tags.js -- per-file colour labels (NB.tags).
 *
 * Three shared maps, all in workspace state: `tabTags` (path -> tag name),
 * `tagColors` (name -> one of twelve palette ids) and `tagCustom` (name ->
 * "#rrggbb:#rrggbb", dark first). A tag is keyed by path, so a note open in
 * two sessions shows one colour and a pinned tab needs no special case; the
 * colour is a property of the name, so re-colouring is one edit for every
 * note that carries it. One definition per name across both colour maps, and
 * a custom pair wins over a preset. This module owns the maps, the caps, the
 * resolver, the painter and the maintenance hooks that keep them in step with
 * renames and deletes. It persists through app.js and reads nothing from the
 * DOM. Spec: docs/architecture/tab-tags.md, docs/ui/tag-colours.md.
 *
 * Every mutation emits `tags:changed`; every {ok, code} refusal emits
 * `tags:notice` with the message the surfaces show.
 */
(function () {
  "use strict";
  window.NB = window.NB || {};

  const TAG_NAME_MAX = 24;             // characters, after trimming
  const TAG_MAX_COUNT = 24;            // tags per workspace, both maps together
  const TAG_ASSIGN_MAX = 500;          // tagged paths per workspace
  // JSON.stringify({tabTags, tagColors, tagCustom}) bytes
  const TAG_STATE_MAX = 12 * 1024;
  const TAG_COLOR_IDS = [
    "red", "orange", "amber", "yellow", "green", "teal",
    "blue", "indigo", "purple", "pink", "brown", "slate",
  ];
  const SPECIAL_PREFIX = "§";
  // paint()'s data-tag-color for a stored pair; the pair rides in the two
  // custom properties and CSS picks one by theme.
  const TAG_CUSTOM = "custom";
  const HEX_COLOR = /^#[0-9a-f]{6}$/;
  const HEX_PAIR = /^#[0-9a-f]{6}:#[0-9a-f]{6}$/;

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

  /* The maps in stored order. `tagColors`' key order is the menu's order and
   * is never sorted: stateKey is order-sensitive, so a sort would make every
   * adopt look dirty and bump a revision. */
  let tabTags = {};
  let tagColors = {};
  let tagCustom = {};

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

  function stateSize(tags, colors, custom) {
    return JSON.stringify({
      tabTags: tags, tagColors: colors, tagCustom: custom,
    }).length;
  }

  /* A tag name is unique case-insensitively; the stored spelling is the first
   * one created and is never rewritten by a later lookup. The preset map is
   * searched first so its spelling is the one a name held in both maps keeps. */
  function lookup(colors, custom, rawName) {
    const name = String(rawName == null ? "" : rawName).trim().toLowerCase();
    if (!name) return "";
    for (const key of Object.keys(colors)) {
      if (key.toLowerCase() === name) return key;
    }
    for (const key of Object.keys(custom)) {
      if (key.toLowerCase() === name) return key;
    }
    return "";
  }

  function resolve(rawName) {
    return lookup(tagColors, tagCustom, rawName);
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

  /* --- specs ---------------------------------------------------------- */
  /* A colour is a discriminated value, never a bare id: `{kind:"preset", id}`
   * or `{kind:"custom", dark, light}`. A pair is one string, so the map merge
   * and the state cap need no second pipeline. */
  /* One colour per tag, the same in both themes. A pair written by the
   * earlier build (`#dark:#light`) migrates to its first value on read. */
  function customColor(value) {
    if (typeof value !== "string") return "";
    if (HEX_COLOR.test(value)) return value;
    if (HEX_PAIR.test(value)) return value.split(":")[0];
    return "";
  }

  /* Normalise anything a caller may hand us: a spec, or the bare palette id an
   * older caller still passes. Null when neither form is valid. */
  function shapeSpec(value) {
    if (typeof value === "string") {
      return TAG_COLOR_IDS.indexOf(value) >= 0
        ? { kind: "preset", id: value } : null;
    }
    if (!value || typeof value !== "object") return null;
    if (value.kind === "custom") {
      const color = String(value.color || value.dark || "").toLowerCase();
      if (!HEX_COLOR.test(color)) return null;
      return { kind: "custom", color: color };
    }
    return TAG_COLOR_IDS.indexOf(value.id) >= 0
      ? { kind: "preset", id: value.id } : null;
  }

  function customSpec(name) {
    const color = customColor(tagCustom[name]);
    return color ? { kind: "custom", color: color } : null;
  }

  function specOf(rawName) {
    const name = resolve(rawName);
    if (!name) return null;
    const custom = customSpec(name);
    if (custom) return custom;
    const id = tagColors[name];
    return TAG_COLOR_IDS.indexOf(id) >= 0 ? { kind: "preset", id: id } : null;
  }

  function specKey(spec) {
    if (!spec) return "";
    if (spec.kind === "custom") return TAG_CUSTOM + ":" + spec.color;
    return spec.id || "";
  }

  /* The one painter. A null spec leaves no mark; a malformed one falls back
   * to slate, so a mark never renders transparent. */
  function paint(el, spec) {
    if (!el || !el.dataset) return;
    el.style.removeProperty("--tag-custom");
    if (!spec) {
      delete el.dataset.tagColor;
      return;
    }
    const normal = shapeSpec(spec);
    if (!normal) {
      el.dataset.tagColor = "slate";
      return;
    }
    if (normal.kind === "custom") {
      el.dataset.tagColor = TAG_CUSTOM;
      el.style.setProperty("--tag-custom", normal.color);
      return;
    }
    el.dataset.tagColor = normal.id;
  }

  /* Drop every spelling of a name, since a hand-edited state can hold
   * `Finance` beside `finance` and the stale key would shadow the write. */
  function dropName(map, name) {
    const folded = name.toLowerCase();
    for (const key of Object.keys(map)) {
      if (key.toLowerCase() === folded) delete map[key];
    }
  }

  /* The target map keeps the exact key so a re-colour does not move the tag
   * in the stored order; only a differently-cased duplicate goes. */
  function dropOtherSpellings(map, name) {
    const folded = name.toLowerCase();
    for (const key of Object.keys(map)) {
      if (key !== name && key.toLowerCase() === folded) delete map[key];
    }
  }

  /* A definition writes one map and clears the other, so no new-client write
   * leaves a name in both and a standard swatch is never dead on a custom tag. */
  function writeDef(colors, custom, name, spec) {
    if (spec.kind === "custom") {
      dropName(colors, name);
      dropOtherSpellings(custom, name);
      custom[name] = spec.color;
    } else {
      dropName(custom, name);
      dropOtherSpellings(colors, name);
      colors[name] = spec.id;
    }
  }

  /* --- reads ---------------------------------------------------------- */
  function tagOf(path) {
    if (typeof path !== "string") return "";
    const name = tabTags[path];
    if (typeof name !== "string" || !name) return "";
    return specOf(name) ? name : "";
  }

  function colorOf(path) {
    const name = tagOf(path);
    return name ? specOf(name) : null;
  }

  function colorIds() {
    return TAG_COLOR_IDS.slice();
  }

  /* Every defined tag in stored order: the preset map's order first, then a
   * custom-only name. A name in both maps is custom; the preset entry is the
   * stale one. A custom-only tag is a definition with zero assignments. */
  function defs() {
    const out = [];
    const seen = {};
    for (const name of Object.keys(tagColors)) {
      const key = name.toLowerCase();
      if (seen[key]) continue;
      const custom = customSpec(name);
      const spec = custom ||
        (TAG_COLOR_IDS.indexOf(tagColors[name]) >= 0
          ? { kind: "preset", id: tagColors[name] } : null);
      if (!spec) continue;
      seen[key] = true;
      out.push({ name: name, spec: spec });
    }
    for (const name of Object.keys(tagCustom)) {
      const key = name.toLowerCase();
      if (seen[key]) continue;
      const spec = customSpec(name);
      if (!spec) continue;
      seen[key] = true;
      out.push({ name: name, spec: spec });
    }
    return out;
  }

  /* Every defined tag in `defs()`' order, each with the paths that carry it in
   * `tabTags`' stored order and that `known` accepts. An absent predicate
   * filters nothing; the view folds "the tree is not loaded" into a predicate
   * that accepts everything (tab-tags.md §3). */
  function entries(known) {
    const test = typeof known === "function" ? known : null;
    const out = [];
    for (const def of defs()) {
      const paths = [];
      for (const path of Object.keys(tabTags)) {
        if (tabTags[path] !== def.name) continue;
        if (test && !test(path)) continue;
        paths.push(path);
      }
      out.push({ name: def.name, spec: def.spec, paths: paths });
    }
    return out;
  }

  /* Deep copy: the caller (cfg, lastServerState, a test) never shares an
   * object with this module. */
  function get() {
    return {
      tabTags: copy(tabTags),
      tagColors: copy(tagColors),
      tagCustom: copy(tagCustom),
    };
  }

  /* --- mutations ------------------------------------------------------ */
  /* Creating a name that already exists returns the existing tag, stored
   * spelling and colour, and writes nothing: creation assigns, it never
   * re-colours. `created` is true only for a fresh definition, so a caller
   * can undo a refused follow-up write without deleting a peer's tag.
   *
   * `opts.definitionOnly` is the Tags view's `+`, which has no note to apply
   * a reused tag to: an existing name is `name_taken` there, not a reuse, and
   * a call with no spec is the name check that runs before the colour step
   * opens. */
  function create(rawName, spec, opts) {
    const definitionOnly = !!(opts && opts.definitionOnly);
    const name = cleanName(rawName);
    const existing = resolve(name);
    if (readOnly()) return refuse("read_only", existing || name);
    if (!name) return refuse("name_empty", "");
    if (existing) {
      if (!definitionOnly) return Object.assign(ok(existing), { created: false });
      notice(TAG_TAKEN_MESSAGE);
      return refuse("name_taken", existing);
    }
    if (definitionOnly && spec === undefined) return ok(name);
    // A spec outside the two forms has no definition to store.
    const normal = shapeSpec(spec);
    if (!normal) return refuse("missing_tag", name);
    if (defs().length >= TAG_MAX_COUNT) {
      notice(TAG_FULL_MESSAGE);
      return refuse("tag_full", name);
    }
    const colors = copy(tagColors);
    const custom = copy(tagCustom);
    writeDef(colors, custom, name, normal);
    if (stateSize(tabTags, colors, custom) > TAG_STATE_MAX) {
      notice(TAG_STATE_FULL_MESSAGE);
      return refuse("state_full", name);
    }
    tagColors = colors;
    tagCustom = custom;
    commit();
    return Object.assign(ok(name), { created: true });
  }

  /* One value changes, no assignment does, and every note carrying the tag
   * repaints on the single render the emit causes. */
  function setColor(rawName, spec) {
    const name = resolve(rawName);
    if (readOnly()) return refuse("read_only", name || cleanName(rawName));
    if (!name) return refuse("missing_tag", cleanName(rawName));
    const normal = shapeSpec(spec);
    if (!normal) return refuse("missing_tag", name);
    if (specKey(specOf(name)) === specKey(normal)) return ok(name);
    const colors = copy(tagColors);
    const custom = copy(tagCustom);
    writeDef(colors, custom, name, normal);
    if (stateSize(tabTags, colors, custom) > TAG_STATE_MAX) {
      notice(TAG_STATE_FULL_MESSAGE);
      return refuse("state_full", name);
    }
    tagColors = colors;
    tagCustom = custom;
    commit();
    return ok(name);
  }

  /* One atomic mutation: the definition keeps its stored position and its
   * colour, and every assignment that carried the old spelling follows, so
   * no entry is added, dropped or re-pointed. The budget check runs on the
   * candidate maps, so a refusal leaves every installed map untouched. */
  function renameTag(rawOld, rawNew) {
    const from = resolve(rawOld);
    const name = cleanName(rawNew);
    if (readOnly()) return refuse("read_only", from || name);
    if (!from) {
      notice(TAG_GONE_MESSAGE);
      return refuse("missing_tag", name);
    }
    if (!name) return refuse("name_empty", from);
    // The same spelling is a no-op: nothing changes, so nothing is written.
    if (name === from) return ok(from);
    const clash = resolve(name);
    if (clash && clash !== from) {
      notice(TAG_TAKEN_MESSAGE);
      return refuse("name_taken", clash);
    }
    const colors = {};
    for (const key of Object.keys(tagColors)) {
      colors[key === from ? name : key] = tagColors[key];
    }
    const custom = {};
    for (const key of Object.keys(tagCustom)) {
      custom[key === from ? name : key] = tagCustom[key];
    }
    const old = from.toLowerCase();
    const tags = {};
    for (const path of Object.keys(tabTags)) {
      const value = tabTags[path];
      tags[path] = value.toLowerCase() === old ? name : value;
    }
    if (stateSize(tags, colors, custom) > TAG_STATE_MAX) {
      notice(TAG_STATE_FULL_MESSAGE);
      return refuse("state_full", name);
    }
    tabTags = tags;
    tagColors = colors;
    tagCustom = custom;
    commit();
    return ok(name);
  }

  function assign(path, rawName) {
    const name = resolve(rawName);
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
    if (stateSize(tabTags, tagColors, tagCustom) > TAG_STATE_MAX) {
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

  /* Deleting a definition drops every assignment that carries it, so either
   * colour map can shrink (D7). */
  function deleteTag(rawName) {
    if (readOnly()) return false;
    const name = resolve(rawName);
    if (!name) {
      notice(TAG_GONE_MESSAGE);
      return false;
    }
    delete tagColors[name];
    delete tagCustom[name];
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
    const merged = sanitiseDefs(src.tagColors, src.tagCustom);
    tagColors = merged.colors;
    tagCustom = merged.custom;
    tabTags = fitBudget(
      sanitiseTags(src.tabTags, tagColors, tagCustom), tagColors, tagCustom);
    NB.evt.emit("tags:changed");
  }

  /* The union of both maps, case-insensitively deduped, custom winning. A
   * name whose only entry is malformed is dropped; a name with a valid preset
   * survives even when its pair is malformed. The cap counts the union. */
  function sanitiseDefs(srcColors, srcCustom) {
    const records = [];
    const index = {};
    const colors = {};
    const custom = {};
    const presetMap = plainMap(srcColors);
    for (const key of Object.keys(presetMap)) {
      if (records.length >= TAG_MAX_COUNT) break;
      const name = key.trim();
      const id = presetMap[key];
      if (!name || typeof id !== "string") continue;
      if (TAG_COLOR_IDS.indexOf(id) < 0) continue;
      // A later spelling that differs only in case is the same tag: the first
      // stored spelling wins, so resolve() has exactly one entry to address.
      const lower = name.toLowerCase();
      if (index[lower]) continue;
      const record = { name: name, id: id, pair: "" };
      index[lower] = record;
      records.push(record);
    }
    const customMap = plainMap(srcCustom);
    for (const key of Object.keys(customMap)) {
      if (records.length >= TAG_MAX_COUNT) break;
      const name = key.trim();
      const pair = customMap[key];
      const color = customColor(pair);
      if (!name || !color) continue;
      const lower = name.toLowerCase();
      const held = index[lower];
      // Custom precedence: the colour replaces the preset, and the surviving
      // spelling stays the one the preset map supplied. A later duplicate is
      // the same tag, so its colour is ignored.
      if (held) {
        if (!held.pair) held.pair = color;
        continue;
      }
      const record = { name: name, id: "", pair: color };
      index[lower] = record;
      records.push(record);
    }
    for (const record of records) {
      if (record.pair) custom[record.name] = record.pair;
      else colors[record.name] = record.id;
    }
    return { colors: colors, custom: custom };
  }

  /* An assignment whose name has no definition is dropped, and the stored
   * spelling wins so "Finance" and "finance" can never become two entries. */
  function sanitiseTags(src, colors, custom) {
    const out = {};
    const map = plainMap(src);
    let count = 0;
    for (const path of Object.keys(map)) {
      if (count >= TAG_ASSIGN_MAX) break;
      const value = map[path];
      if (typeof value !== "string" || !path || specialPath(path)) continue;
      const name = lookup(colors, custom, value);
      if (!name) continue;
      out[path] = name;
      count++;
    }
    return out;
  }

  /* Drop the newest stored entries until the state fits, so a hand-edited
   * state cannot 400 every write forever. Custom definitions go first, then
   * presets, then bare assignments. */
  function fitBudget(tags, colors, custom) {
    const customNames = Object.keys(custom);
    while (customNames.length && stateSize(tags, colors, custom) > TAG_STATE_MAX) {
      const name = customNames.pop();
      delete custom[name];
      for (const path of Object.keys(tags)) {
        if (tags[path] === name) delete tags[path];
      }
    }
    const names = Object.keys(colors);
    while (names.length && stateSize(tags, colors, custom) > TAG_STATE_MAX) {
      const name = names.pop();
      delete colors[name];
      for (const path of Object.keys(tags)) {
        if (tags[path] === name) delete tags[path];
      }
    }
    const paths = Object.keys(tags);
    while (paths.length && stateSize(tags, colors, custom) > TAG_STATE_MAX) {
      delete tags[paths.pop()];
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
    fitBudget(tabTags, tagColors, tagCustom);
    commit();
  }

  NB.tags = {
    colorOf, tagOf, colorIds, defs, entries, specOf, specKey, paint, messageFor,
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
