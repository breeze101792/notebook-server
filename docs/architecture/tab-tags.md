# Tab tags — shared per-file colour labels

Status: design — pre-implementation. This document owns the **tag model**:
the two shared maps, their caps, the client module `NB.tags`, the adopt-path
fix, the server merge rule, and the maintenance hooks that keep the maps in
step with renames and deletes. It reads
[`sessions.md`](sessions.md) §17 for the workspace-state sync loop,
[`frontend.md`](frontend.md) §3 for the module table, and
[`ui/tab-bar.md`](../ui/tab-bar.md), [`ui/tabs-view.md`](../ui/tabs-view.md)
and [`ui/foundations.md`](../ui/foundations.md) for every pixel and token.
Where this file and a UI doc disagree about a value, the UI doc wins; where
they disagree about the data shape or the merge, this file wins.

Every claim about current code cites `file:line`.

---

## 0. One-line definition

A note can carry one tag — a name plus one of twelve palette colours or a
custom colour pair — chosen from the tab's right-click menu. The colour marks the tab in the strip and
the row in the Tabs view, and the assignment follows the file across devices
and across an in-app rename or move.

---

## 1. Decisions

| ID | Decision | Why | Rejected alternative |
| --- | --- | --- | --- |
| D1 | **The tag is keyed by file path, not by tab slot.** `tabTags["notes/ledger.md"] = "finance"`. | `tabs.js:36-41` guarantees a path sits in exactly one place (pinned, the live strip, or one stored session), so a path key matches the model. The same note open in two sessions shows one colour, and pinned tabs need no special case. | Per-session tags (a second merge dimension, one more key per session record, no user-visible gain). |
| D2 | **Three shared keys in workspace state**, next to `bookmarks`: `tabTags` (path → name), `tagColors` (name → colour id), and `tagCustom` (name → `#rrggbb`). | Shares the existing sync loop, the same lock, the same revision map. The pair lives in its own map so a 12-id client that never sends the key cannot delete it (`_merge_map` keeps an absent key whole). | A third file, `tags.json`; a per-file sidecar; YAML front matter in the note (there is no front-matter support today, and it would change every rendered note); a free hex inside `tagColors`, which an old client would drop. |
| D3 | **A tag is created once and reused.** Colour is a property of the name, so re-colouring is one edit for every note that carries it. | Tags that only meant "a colour" would not group notes, which is the point of tagging related notes. | Twelve bare colour assignments with no name. |
| D4 | **A closed palette of twelve ids, plus one custom colour per tag.** Each id has one value, used in both themes; a custom colour is one hex the user picks, stored as a string. | A tag's colour is a property of the tag, not of the theme: the earlier per-theme values made the same tag look like two different colours. The value is validated for format only (`ui/tag-colours.md` §2). | A per-theme pair; a solver that derives one value from the other; a free hex inside `tagColors`. |
| D5 | **Prune only against an authoritative tree**: boot normalise and the explicit `file:deleted` event. Not on every sidebar refresh. | `sidebar.js:1453` `refresh()` is not serialised, and the watcher fires `refreshTreeSoon` for the same move (`watcher.js:158-165`). An older tree can resolve last, prune a path that was just re-keyed, and the 250 ms write then publishes the loss (`app.js:54`). Bookmarks prune on every refresh because a lost row is visible and cheap to restore; a lost colour is invisible. | Copying `bookmarks.js:254`'s prune-on-refresh. |
| D6 | **Special tabs can never carry a tag.** `§graph`, `§sessions`, `§search` and any future `§` id are refused by the module and hidden from the menu. | `known` accepts `§` ids everywhere (`app.js:1090`, `app.js:1915`), so the prune would never see them as unknown; a tag would outlive the tab and reappear on reopen. | Relying on the menu not being opened on a special tab. |
| D7 | **The maps are bounded at the edge**, and a tag can be deleted outright. | `WORKSPACE_STATE_MAX_BYTES` is 256 KiB (`app.py:130`) and an over-cap state 400s forever (`app.py:2260-2287`). Without a delete, `tagColors` is append-only and nothing can shrink it. | Relying on the byte cap as the only bound. |
| D8 | **The merge is per path, with a stated rule for a missing key.** | `_merge_workspace_state` starts `out = dict(current)` then `out.update(incoming)` (`app.py:1842-1843`); a map loop that starts from `out` loses `current`'s paths, and a loop that iterates `base ∪ incoming` deletes a peer's tags when an old client sends no key. Both are silent data loss. | Last-writer-wins for the whole map (two devices tagging different files clobber each other). |

---

## 2. Data shape

```json
{
  "tabTags":   { "notes/ledger.md": "finance", "inbox/idea.md": "someday" },
  "tagColors": { "finance": "green", "someday": "purple" },
  "tagCustom": { "hardware": "#5ad0ff:#00639b" }
}
```

| Rule | Value |
| --- | --- |
| Key of `tabTags` | A note path relative to the workspace root, exactly as the tab strip holds it |
| Value of `tabTags` | A tag name present in `tagColors` or `tagCustom` |
| Key of `tagColors` | The tag name, trimmed |
| Value of `tagColors` | One of `red`, `orange`, `amber`, `yellow`, `green`, `teal`, `blue`, `indigo`, `purple`, `pink`, `brown`, `slate` |
| Key of `tagCustom` | The tag name, trimmed |
| Value of `tagCustom` | `#rrggbb`, lowercase; a stored `#dark:#light` pair migrates to its first value |

A name present in both colour maps is custom; the `tagColors` entry is stale and
the next new-client write removes it (`ui/tag-colours.md` §2 rule 1).

An assignment whose name has no definition is dropped on read: both keys
travel in one state object, so a definition cannot arrive later.

**Name identity.** A tag name is unique case-insensitively. `create("Finance", …)`
when `finance` exists returns the existing tag and its stored colour instead of
adding a second key; `assign` and `setColor` resolve the name the same way. The
stored spelling is the first one created and is never rewritten by a later
lookup. Without this rule `Finance` and `finance` would be two entries in
`tagColors` that paint identically and cannot be merged.

Limits, as named constants in `static/js/tags.js`:

| Constant | Value | Enforced by |
| --- | --- | --- |
| `TAG_NAME_MAX` | 24 characters | `create()` truncates a longer paste, never rejects it (the `cleanSessionName` rule, `tabs.js:155`) |
| `TAG_MAX_COUNT` | 24 names across both colour maps | `create()` refuses with a notice; `set()` keeps the first 24 in stored order |
| `TAG_ASSIGN_MAX` | 500 paths | `assign()` refuses with a notice; `set()` truncates |
| `TAG_STATE_MAX` | 12 KiB of `JSON.stringify({tabTags, tagColors, tagCustom})` | `create()`, `setColor()` and `assign()` refuse a change that would exceed it; `set()` drops the newest stored entries until it fits |
| `TAG_COLOR_IDS` | the twelve ids above | `create()` rejects any other id; `set()` drops the entry |

`TAG_STATE_MAX` is the binding cap, not the counts. The server measures the
workspace state with `json.dumps`, whose default `ensure_ascii=True` spends six
bytes on every non-ASCII character, so a character budget is the only
predictable one: 12 KiB of JSON is at most 72 KiB on the wire. `sessions.md` §3
budgets ~100 KiB for sessions, so sessions + tags leave more than 80 KiB of the
256 KiB cap for bookmarks and the remaining keys. Paths are not otherwise
length-capped; the byte budget bounds them. `tags.js` must not raise these caps
without updating that budget.

---

## 3. The client module — `static/js/tags.js`

Modeled on `static/js/bookmarks.js`: it owns the in-memory maps, persists
through `app.js`, and reads nothing from the DOM.

```js
NB.tags = {
  colorOf(path) -> spec | null        // never throws; null for an untagged path
  specOf(name)  -> spec | null        // {kind:"preset", id} | {kind:"custom", color}
  specKey(spec) -> "green" | "custom:#aabbcc:#ddeeff" | ""  // signatures and dedupe
  paint(el, spec)                     // data-tag-color + the two custom properties
  defs()        -> [{ name, spec }]   // both maps, stored order, custom precedence
  tagOf(path)   -> "finance" | ""
  colorIds()    -> ["red", …]          // for the menu and the dialog
  create(name, spec) -> { ok, code, name, created }  // created:false when the name exists
  setColor(name, spec) -> { ok, code, name } // re-colours; clears the other map; assignments untouched
  renameTag(oldName, newName) -> { ok, code, name } // atomic; retargets every assignment
  assign(path, tagName) -> { ok, code, name }   // refuses a special path and the caps
  clear(path) -> boolean
  deleteTag(tagName) -> boolean        // drops the definition and every assignment
  entries(known) -> [{ name, spec, paths }]   // stored order; paths filtered by known
  get()         -> { tabTags, tagColors, tagCustom }   // deep copy, insertion order preserved
  set(state)                           // sanitise + deep-copy + install + emit, no persist
  prune(known)                         // known(path) predicate; drops unknown paths
  rekey(from, to)                      // prefix re-key, the bookmarks.js:441 rule
}
```

| Rule | Where it lands |
| --- | --- |
| Every mutation emits `NB.evt.emit("tags:changed")`; `tabs.js` and `tabs-view.js` re-render on it. | `tabs.js` render listener; `tabs-view.js` render listener |
| A refusal emits `NB.evt.emit("tags:notice", message)`; the message names the limit (`"24 tags is the limit. Delete one first."`, the `SESSION_FULL_MESSAGE` shape at `tabs.js:48`). `NB.tags` stays DOM-free; `tabs.js` shows the message with `NB.app.notify`. | `tags.js`, `tabs.js` |
| The result object is `{ok, code, name}`, like `validateSessionName` (`tabs.js:172`). Codes: `""`, `"name_empty"`, `"name_taken"`, `"tag_full"`, `"assign_full"`, `"state_full"`, `"special_path"`, `"missing_tag"`, `"read_only"`. `name` is the resolved stored spelling, so a case-insensitive reuse returns the existing one. `"name_taken"` carries the message `That tag already exists.`; it is the only rename-specific refusal. | `tags.js` |
| `renameTag(oldName, newName)` is one atomic mutation: it rewrites the key in `tagColors` **in place** (position and colour preserved) and every `tagTags` value that matches the old name case-insensitively, then commits once, so one write reaches the wire. Validation is create's: trim, `TAG_NAME_MAX`, non-empty, case-insensitive uniqueness against every other tag. A name differing only in case is a legal rename and rewrites the stored spelling. Renaming a tag to its own name is an `ok` no-op; renaming to an unknown tag is `"missing_tag"`; the `TAG_STATE_MAX` check applies because a longer name grows the state. | `tags.js` |
| `create()` reports `created: false` when the name already resolves. The two surfaces use that differently: the strip's `New tag…` reuses the existing tag and assigns it to the note; the Tags view's `+` treats it as `"name_taken"` (`That tag already exists.`) and stops before the colour step, because a manager's "new tag" that silently does nothing is a dead control. | `tags.js`, `tabs.js`, `tags-view.js` |
| `entries(known)` returns `[{ name, spec, paths }]` in `defs()`' stored order — `tagColors` order, then `tagCustom`-only names — with every path the predicate rejects dropped and `paths` in `tabTags`' stored order. The view passes the same tree predicate the boot prune uses, so a note deleted outside the app stops being listed (and counted) before the next boot; an empty tree means "not loaded", so nothing is filtered. The view sorts `paths` by base name for display; `entries()` does not sort. | `tags.js`, `tags-view.js` |
| `messageFor(code)` returns the same sentence the `tags:notice` path emits for a refusal code, so a dialog can show it inline without a second copy. `""` means no message. | `tags.js` |
| User mutations persist via `NB.app.setTabTags({ tabTags, tagColors, tagCustom })`, which mirrors into `cfg` and calls `persistConfig()` — the `setBookmarks` shape (`app.js:2294`). | `app.js` |
| `set()` is the boot/remote path and does **not** persist. `applyConfig` calls it with the loaded `cfg` next to the bookmarks seed (`app.js:705-712`), so tags render before the first poll and the boot prune sees them. | `app.js` |
| `set()` sanitises: string keys and values only, `§` keys dropped, unknown colour ids and malformed pairs dropped (a valid preset for the same name survives), assignments to undefined tags dropped, the 24 cap applied to the union, stored order preserved. It installs a deep copy, so `cfg`, `lastServerState` and the module never share an object. | `tags.js` |
| Order is preserved as stored. `stateKey` is `JSON.stringify` and therefore order-sensitive (`app.js:1030`); sorting the maps would make every adopt look dirty and bump a revision. | `tags.js`, `app.js` |
| `setColor` is one write: a preset replaces one value in `tagColors` and deletes any custom value for the name; a custom pick deletes the preset entry and stores the hex. It emits once, no assignment changes, and every note carrying the tag repaints on the same render. | `tags.js` |

An untagged path is simply absent. There is no `"none"` value.

---

## 4. The adopt-path fix (blocking)

`app.js:1072-1074` copies every shared key with

```js
cfg[key] = Array.isArray(next[key]) ? next[key] : [];
```

`tabTags` and `tagColors` are objects, so they would become `[]`, `NB.tags`
would be wiped, and the wipe would be republished: `lastAckKey` is recomputed
from the wiped snapshot at `app.js:1079` before `scheduleWorkspaceState()`,
so no immediate write corrects it, and the next unrelated local change sends
the empty map with the server's real map still as `base`. The server then
takes the incoming map (`app.py:1842-1847`) and every device loses every tag.
The `base == stored` verbatim store (`app.py:2285`) cannot help: it is the
normal single-writer case, and it bypasses the merge entirely, so §5.1 removes
it.

The adopt loop splits by key kind:

| Key kind | Keys | Copy rule |
| --- | --- | --- |
| Lists | `pinnedFiles`, `bookmarks`, `recentFiles`, `pinnedFolders` | `Array.isArray(v) ? v : []` (unchanged) |
| Map | `tabTags`, `tagColors`, `tagCustom` | `v && typeof v === "object" && !Array.isArray(v) ? v : {}` |

After the copy, and before the session rebuild, `app.js` calls
`NB.tags.set({ tabTags: cfg.tabTags, tagColors: cfg.tagColors, tagCustom: cfg.tagCustom })`.

`app.js:1098-1102` rebuilds `cfg.sessions` and `cfg.pinnedFiles` from the
model after an adopt. It must **not** rebuild `cfg.tabTags` / `cfg.tagColors` /
`cfg.tagCustom` from `NB.tags`: `set()` installs the server's order unchanged, a rebuild could
reorder it, and `stateKey` would then report a diff on every adopt.

`syncProjection` (`app.js:1039-1049`) includes all three maps, or a peer's
tag-only change would be swallowed by the "nothing changed" early return
(`app.js:1068`). They are also added to `WORKSPACE_STATE_KEYS` and
`WORKSPACE_SHARED_KEYS` (`app.js:24-32`).

**`stateKey` materialises defaults.** `stateKey` (`app.js:1030-1034`) copies
each key as-is, so a stored state that predates the maps yields `undefined`
where the live snapshot yields `{}`. The two differ, and boot schedules a write
on the first load after this change even though nothing happened. `stateKey`
must substitute the default for a missing key (`{}` for the two maps, `[]` for
the list keys, `null` for the scalar hints), so a reload with no user action
writes nothing and AC26 holds on the upgrade boot too.

`applyConfig` overlays `workspaceState` on `cfg` with no type guard
(`app.js:630-637`); the two map keys take the same `plainObject` guard there as
on the adopt path, or a hand-edited `"tabTags": []` would reach `cfg` and then
the wire.

---

## 5. The server merge rule

### 5.1 The verbatim fast path is removed

`app.py:2285` stores `state` unchanged when `base == stored`. That path is the
normal single-writer case, and it makes the old-writer rule below dead code:
a page loaded before this change keeps `base = lastServerState`, which the
poll fills with the whole server state including the maps
(`app.js:1068-1075`), while its `state = workspaceStateSnapshot()` carries no
map at all. When no peer has written since, `base == stored` holds, the server
stores the snapshot verbatim, and every tag is deleted for every device.

The route therefore always calls `_merge_workspace_state(stored, base, state)`.
For every shared field the client actually sent, the merge is an identity when
`base == stored`, so the stored result is unchanged; the differences appear
only where the client omitted a key (the server's copy is kept) or sent a hint
(`activeFile`, written by `out.update` and never applied to a peer). This also means the
`state_too_large` check at
`app.py:2287` now runs on the merged result instead of the raw body — the same
bound, applied to what is actually stored.

### 5.2 `_merge_map`

One helper, `_merge_map(current, base, incoming)`, called with the three
lookups and assigned onto `out` (which `app.py:1843` has already overwritten
with `incoming`, so the helper must not read `out`). Non-dict `current` reads
as `{}`; non-dict `base` reads as absent (unknown provenance, so the union
applies); non-dict `incoming` reads as absent, which **keeps `current` whole**
rather than deleting every path — a malformed writer must not be able to wipe
the maps. Values are kept only when both key and value are strings.

Let `ABSENT` be a sentinel distinct from every JSON value.

| Case | Condition | Result |
| --- | --- | --- |
| Old writer | the key is missing from `incoming` | keep `current` unchanged |
| Upgrade / unknown provenance | the key is missing from `base` but present in `incoming` | `dict(current)`, then every valid `incoming` entry overwrites its path; **nothing is deleted** |
| Known base | the key is in both | per path: let `c`, `b`, `i` be the three lookups with `ABSENT` for missing. If `i == b`, keep `c` (and drop the path when `c` is `ABSENT`). Otherwise take `i`; `i == ABSENT` deletes the path. |

**Iteration order.** Walk `list(current)` first, then the `incoming` keys that
are not in `current`, then the `base`-only keys (which only ever delete). Python
dicts preserve insertion order, so the stored order survives and the client's
order-sensitive `stateKey` does not see a reshuffle.

### 5.3 Post-merge reconciliation

The maps merge independently, so a delete on one device and an assignment on
another can produce `tabTags[Q] = "finance"` with no definition, or the same
name can arrive as a preset on one device and a pair on another.
`_reconcile_tags(state)` runs once after the merges: it builds one definition
set from `tagColors` ∪ `tagCustom` with custom precedence, keeps only names
that carry a valid id or a valid `#rrggbb` colour, drops a malformed value
while keeping a valid preset for the same name, removes the stale preset entry
for a custom name, and collapses names that differ only in case — the first
spelling in stored order wins and assignments are retargeted onto it. The
server never returns or stores a dangling assignment, two spellings of one tag,
or a name in both colour maps, so the client's "dropped on read" rule and the
server agree, and a later `create("finance", …)` cannot silently re-tag the
note or address the wrong definition.

`_reconcile_tags` is also the only reason a hand-edited non-object map cannot
reach the client: `_merge_map`'s guard already keeps `current` on a non-dict
`incoming`, and a non-dict `current` reads as `{}`.

### 5.4 Tests

| Merge test case (pytest) | Expected |
| --- | --- |
| `base == stored`, incoming omits the maps | maps kept (the route's merged path, not verbatim) |
| key missing from `incoming` | `current` untouched |
| key missing from `base`, present in `incoming` with one path | current's paths kept, the new path added |
| peer added a path, client did not touch the map | peer's path kept |
| peer deleted a path the client did not touch | path gone |
| both changed the same path differently | incoming wins |
| client deleted a path | path gone |
| a non-string key or value on either side | ignored, never stored |
| a non-dict `incoming` map | `current` kept whole; the write succeeds |
| a non-dict `base` map | union: current kept, incoming added, nothing deleted |
| delete of a tag on one side, assignment to it on the other | reconciled: no dangling assignment survives |
| merged result over `WORKSPACE_STATE_MAX_BYTES` | 400 `state_too_large` (unchanged) |
| stored order after a merge | `current` order, then new `incoming` keys, insertion order preserved |

---

## 6. Maintenance hooks

| Event | Handler | Rule |
| --- | --- | --- |
| `file:moved` (`{from, to}`) | `tags.js` `rekey` | `p === from → to`; `p.startsWith(from + "/") → to + suffix`. Identical to `bookmarks.js:441-446` and `watcher.js:32`; the same handler serves a file rename, a folder rename and each item of a multi-item move (`sidebar.js:1330`, `:1377`, `:1527`). |
| `file:deleted` (`path`) | `tags.js` `prune` | Drop the path and every path under `path + "/"`, the `tabs.js:2235` rule. |
| Boot, after the tree is loaded | `tags.js` `prune(known)` | Same predicate the session normaliser gets (`app.js:1915`). Call it only when the tree is non-empty: an empty tree means "not loaded", and pruning against it would delete every tag and publish the erasure (`app.js:1087-1091`, `sessions.md` §17.5 step 2). |
| Sidebar tree refresh | none | D5. The boot prune and the delete event cover the authoritative cases; an external delete leaves an invisible entry until the next boot. |
| Tag deleted by the user | `deleteTag(name)` | Removes the definition and every assignment, persists once. Required by D7 so `tagColors` can shrink. |

Neither hook runs while an adopt is being applied for a reason other than a
tag change; both persist through the ordinary debounced path, so a burst of
moves produces one write.

---

## 7. Rendering and interaction

Pixels, tokens, the tab mark and the menu layout are owned by
[`ui/tab-bar.md`](../ui/tab-bar.md) and [`ui/tabs-view.md`](../ui/tabs-view.md).
This document owns only the mechanism:

| Surface | Mechanism |
| --- | --- |
| Tab node | `tabs.js` `render()` (`tabs.js:652`) calls `NB.tags.paint(tab, colorOf(path))`, which sets `data-tag-color="<id>"` (or `"custom"` plus the inline `--tag-custom`), and sets `data-tag="<name>"` for tests. Absent attribute means untagged. |
| Special tabs | Never set: D6. |
| Tab menu | `tabMenuItems` (`tabs.js:1705`) gains one `Tag ▸` submenu after Pin/Unpin, for file tabs only. Its rows: the tag list, `Tag colour ▸` (re-colour the current tag, `setColor`), `New tag…`, `Clear tag`, and `Delete tag ▸` — a second flyout listing **every** defined tag, so a tag no note carries can still be deleted (D7). `NB.menu` already supports `item.submenu` (`menu.js:163`, `:187`, `:211`). |
| Read-only pages | The whole `Tag ▸` item is `disabled` with `title: "Read-only: tags can’t be changed."` when `NB.pageRole() !== "admin"`, the `Move to session` precedent (`tabs.js:1693-1698`). `tags.js` also refuses a mutation in that state, so a viewer cannot apply a tag that the next poll would revert. |
| Phone | The tab menu's item is omitted entirely when `NB.mobile.isOn()`, including from the Tabs-view row menu, which is the same `tabMenuItems` list through `NB.tabs.openTabMenu` (`tabs-view.js:496-507`): a phone cannot assign a tag to a note. The **Tags view** (§7.1) is available on the phone through the More sheet and can manage the set, because it has a kebab control and does not depend on `contextmenu`. |
| Tabs view | `tabs-view.js` paints the same `data-tag-color` on the row from `NB.tags.colorOf(row.path)`. |
| Tags view | The tenth activity-bar view, id `tags`, left rail, label `Tags`, icon `nb-icon-tag`. `tags-view.js` owns the header, the rows and the expansion; every mutation goes through `NB.tags`, so it persists and re-renders exactly like the strip. Pixels are owned by [`ui/tags-view.md`](../ui/tags-view.md). |
| Menu swatch | `menu.js` `buildButton` (`menu.js:192-207`) gains an optional `item.swatch`, a colour spec, painted with `NB.tags.paint` before the label; `rainbowSwatch: true` draws the `Custom…` ring. This is the only change to the shared menu module and is documented in `context-menus.md`. |
| Tag dialog | `#tag-dialog` + `static/js/tag-dialog.js` (`NB.tagDialog.open({mode, name, color, onPick})`) is the one create/edit form, opened by the tab menu's `New tag…`, the view's `+` and the view's `Rename…`. `color` and `onPick` carry the same spec: `{kind:"preset", id}` or `{kind:"custom", color}`. It owns no tag state; it calls `NB.tags` and shows the result inline. Pixels and ARIA are owned by [`ui/tag-dialog.md`](../ui/tag-dialog.md). |

The submenu's contents are specified in `ui/tab-bar.md` §5.5; the state it
needs is `tagOf(path)`, `specOf(name)`, `colorIds()` and the tag list.

The Sessions page (`sessions-page.js`) and the Search results do not show
tags. Out of scope, §10.

### 7.1 The Tags view

A manager for the tag set, added because the strip menu cannot rename a tag,
cannot re-colour one without opening a tagged note, and cannot show what tags
exist or how many notes carry each.

| Part | Mechanism |
| --- | --- |
| Registration | id `tags` in `app.py` `_ACTIVE_VIEWS` and an `{% elif vid == 'tags' %}` host in `templates/_side_panels.html`, which must render `#tags-view` exactly once (the parity test counts it); `activity.js` `register({ id: "tags", icon: "nb-icon-tag", label: "Tags" })`; the module script before `tabs-view.js`; `sw.js` precache |
| State | None of its own. It reads `NB.tags.entries(known)` and writes through `NB.tags`, so a rename here repaints every tab and Tabs row with no extra wiring |
| Rows | One per defined tag, `tagColors`' stored order, including a tag with no note. Count is `paths.length` after the `known` filter, so a note deleted outside the app drops out of the count and the list before the next boot |
| Expansion | One row at a time; the notes are `entries()`' paths for that tag, in `tabTags`' stored order, and a click opens the note through `NB.tabs.open` |
| Header `+` | The same two-step create as the strip (name, then colour) with no assignment: a tag may exist before any note carries it |
| Row menu | `Rename…` (`renameTag`), `Colour ▸` (`setColor`), `Delete` (`deleteTag`). The pick is the confirmation, the shipped rule |
| Read-only | The `+` is hidden and the mutating rows are disabled with the reason; expansion still works. `tags.js` refuses the mutation anyway |
| Phone | Tenth registration, so it lands in the More sheet, not one of the five rail slots (`activity.js:96`). Rows expand on tap; the row menu opens from a kebab button, not `contextmenu` |
| Config | `tags` is a view id like any other: it flows through `activeViewLeft/Right`, `sidebarSide`, `activity-bar-order` and the hidden-view list. An older build ignores an unknown id, so there is no migration |

The view adds no server route, no state key and no cap. Pixels, row anatomy and
accessibility are owned by [`ui/tags-view.md`](../ui/tags-view.md); the flows
and acceptance criteria are in
[`requirements/features/tab-tags.md`](../requirements/features/tab-tags.md)
§4.12-§4.19.

---

## 8. Failure modes

| Situation | Behaviour |
| --- | --- |
| Second device polls mid-edit | Tags arrive on the next poll; the strip repaints; the open tab keeps its selection and scroll. |
| Two devices tag the same path differently | Last writer wins per path, the same rule as one session's tab list (`sessions.md` §17.11). |
| A tag arrives with no definition | Dropped on `set()` and by the server's reconciliation (§5.3). |
| A stored map is hand-edited to a non-object | Treated as `{}` by `_merge_map` on the next server write and by `plainObject` on the client, never thrown on. |
| The tag flyout is taller than the window | It is capped and scrolls: every flyout is `position: fixed`, so the panel's scroll box cannot clip the nested `Tag colour ▸`/`Delete tag ▸` (`context-menus.md` §5.3). The 24-tag cap (`TAG_MAX_COUNT`) still bounds the list |
| A viewer applies a tag | The rows are disabled and the module refuses; nothing is applied and nothing is silently reverted (§7). |
| The workspace state is at the cap | The write is refused, exactly as today; tags are not exempt and do not retry separately. |
| `tags.js` is missing from the cache (old service worker) | `tabs.js` must guard every `NB.tags` call (`NB.tags && NB.tags.colorOf`) so a stale precache degrades to uncoloured tabs rather than a boot failure. `sw.js` is bumped in the same change (`sw.js:80`) — `sw.js:18` records this exact bug for `bookmarks.js`. |
| A file is renamed outside the app | No event exists (`watcher.js:150`); `/api/tree` carries names only (`app.py:4328`). The tag is pruned at the next boot and the note returns untagged. Accepted, D5. |
| A phone is the only client | The strip and the Tabs-view row menu omit every tag action because `NB.mobile.isOn()` (§7), so a phone cannot assign a tag. The Tags view (§7.1) is reachable from the More sheet and can create, rename, re-colour and delete tags; those mutations are the same module calls the desktop makes. Phone mode also matches coarse-pointer tablets, so the gate is the mode, not the OS. |
| A rename and an assignment race | Device A renames `finance` → `money` while device B assigns a note to `finance`. The maps merge per key, so both definitions can survive and the assignments stay split between them. Nothing is lost and the state converges; the user renames again or deletes one. A server-side rename detection would need a third map and is not worth it. |

---

## 9. Verification

| Layer | Test | Asserts |
| --- | --- | --- |
| pytest (`tests/test_app.py`, next to the existing merge cases at `:8255`) | the eleven rows in §5.4 | merge shape, ordering, reconciliation, the removed fast path |
| DOM (`tests/dom/test_dom.js`) | boot seed | `applyConfig` seeds `NB.tags` from `workspaceState`, so a reloaded page paints the stored tags before the first poll |
| DOM (`tests/dom/test_dom.js`) | adopt with tags | a peer's `tabTags` survives an adopt and is not republished (regression for §4) |
| DOM | render | `data-tag-color` present for a tagged path, absent for untagged and for `§graph` |
| DOM | `assign` | a `§` path is refused; the 25th tag and the state-budget overflow are refused with `tags:notice` |
| DOM | delete | a tag no note carries is deletable from `Delete tag ▸`; the definition and every assignment go |
| DOM | `file:moved` | a file and a folder prefix both re-key; the map keeps its insertion order |
| DOM | `file:deleted` | the path and its children are pruned |
| DOM | `set` | a non-object, a non-string value, and an unknown colour id are dropped; the input is copied, not aliased |
| DOM | read-only | with a non-admin role the `Tag ▸` item is disabled and `assign` is refused |
| DOM | the Tags view | every tag listed with its count, a zero-count tag included; one row expands; a note click opens it; the peer cases re-render |
| DOM | rename | assignments retargeted, position and colour kept, one write; a collision is refused with `name_taken`; a case-only rename rewrites the spelling; the same name is a no-op |
| DOM | phone | the view's kebab opens the row menu and the strip's `Tag ▸` is still absent |
| pytest | view registration | `tags` is in `_ACTIVE_VIEWS`, hosted exactly once, and `_VIEW_SIDES` matches the registry (the shipped parity tests) |
| Browser (`tests/browser/test_tabs_view_browser.js`) | the Tags view | open it, rename a tag, expand it, delete it, and see the strip and Tabs row repaint |
| Browser (`tests/browser/test_tabs_view_browser.js`) | the `Tag ▸` submenu on a real tab | the submenu opens, a tag applies, the dot appears in the Tabs view |

The DOM harness must load `tags.js` by hand (`tests/dom/test_dom.js:2942`
`evalIn` list) and the registration assertion at `:4246` must cover the new
script tag and the `PRECACHE` entry.

---

## 10. What not to build

- No tag hierarchy, tag search, tag editor page, or tag list panel.
- No tag on a special tab, a session, a folder, or a search result.
- No per-session tag, and no tag-based bulk close.
- No thirteenth id and no free hex in `tagColors`; a per-tag custom colour lives in `tagCustom`.
  Settings still owns no tag state and gains no colour input (`ui/tag-colours.md`).
- No tag action in the tab strip or the Tabs-view row menu on a phone; the Tags view is the phone's management surface (§7.1).
- No tag on the Sessions page cards.
- No front matter, sidecar file, or per-file metadata in the note itself.
- One dialog for tag creation and edit: `#tag-dialog` (`../ui/tag-dialog.md`).
  The name and the colour are one form, the refusal is inline, and the typed
  name survives a failed submit. `prompt()` and the second `NB.menu` step are
  retired.

---

## 11. Files touched

| File | Change |
| --- | --- |
| `static/js/tags.js` | new — the model, the two colour maps, `defs`/`specOf`/`paint`, caps, sanitise, prune, rekey |
| `static/js/tag-dialog.js` | new — the shared create/edit form (`#tag-dialog`, `NB.tagDialog`) |
| `static/js/tags-view.js` | new — the Tags view: header, rows, counts, expansion, row menu, kebab on the phone |
| `static/js/activity.js` | register the tenth view (`tags`) |
| `templates/_side_panels.html` | the `#tags-view` host, rendered once |
| `templates/index.html` | the `nb-icon-tag` symbol, the `tags-view.js` script, and the `tags.js` script before `tabs.js` |
| `app.py` | `_ACTIVE_VIEWS` gains `tags` |
| `static/js/app.js` | `DEFAULTS`, `WORKSPACE_STATE_KEYS`, `WORKSPACE_SHARED_KEYS`, `WORKSPACE_MAP_KEYS` (all three maps), `syncProjection`, `stateKey` default materialisation, the adopt copy rule, the `applyConfig` boot seed, `setTabTags`, the boot prune call |
| `static/js/tabs.js` | `data-tag-color` in `render()`, the `Tag ▸` submenu (including `Delete tag ▸`), the read-only and phone gates, the `tags:changed` and `tags:notice` listeners, guards for a missing module |
| `static/js/tabs-view.js` | row colour dot |
| `static/js/menu.js` | optional `item.swatch` (a colour spec) and `rainbowSwatch` |
| `static/css/style.css` | the twelve palette tokens per theme, the id and `custom` mark rules (values from `ui/foundations.md`), the picker's panel and ring, and the flyout's `max-height`/`overflow-y` |
| `templates/index.html` | `<script src="/static/js/tags.js">` before `tabs.js` |
| `static/sw.js` | `CACHE` bump and `PRECACHE` entry |
| `app.py` | `_merge_map`, `_reconcile_tags` (the union, custom precedence, pair format), the three keys in `_merge_workspace_state`, the removed verbatim fast path, and all three in `_WORKSPACE_SCOPED_CONFIG_KEYS` (`app.py:152-156`) so a whole-blob `POST /api/config` strips them |
| `tests/test_app.py` | the §5.4 table |
| `tests/dom/test_dom.js` | harness registration and the DOM rows in §9 |
| `tests/browser/test_tabs_view_browser.js` | the submenu run |
| `docs/` | this file, `requirements/features/tab-tags.md`, `sessions.md` §17.1/§17.5/§17.10/§17.11, `frontend.md` §3, `contracts/configuration.md` §`config/state.json`, `ui/tab-bar.md`, `ui/tabs-view.md`, `ui/tags-view.md`, `ui/foundations.md`, `architecture/context-menus.md`, `ui/README.md`, `README.md` |

---

## 12. Order of work

1. `app.py` merge + pytest, so the wire contract is stable.
2. `tags.js` + `app.js` adopt and persistence, with the DOM rows.
3. `tabs.js` render, menu, `tabs-view.js`, CSS, `index.html`, `sw.js`.
4. Browser test, then the docs sweep in the same change.
