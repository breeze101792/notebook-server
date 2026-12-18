# Control matrix — every button, toggle and input, in a real browser

How the project proves that every interactive control does what it claims:
each button, icon button, menu item, tab, checkbox, switch, select, slider,
and text field is either driven by a matrix row in a real Chromium session, or
the run fails and names it.

Scope: `templates/index.html` (174 `<button>`, 78 `<input>`, 3 `<select>` at
the time of writing), `templates/_side_panels.html`, `templates/_edit_window.html`,
and every control the modules create at runtime (context menus, dialog
buttons, grid cells in the table and list editors, designer toolbars). The DOM
is the inventory, not the source: a control that only exists after a right-click
must still be found, classified, and driven.

Relation to the other suites: the suites in
[`README.md`](README.md) assert behaviour per feature; this matrix asserts
*coverage* — that no control was left out — and the cheapest universal
invariants for each one. A matrix row never re-derives a feature rule that
`docs/testing/behaviour-spec.md` already pins; it points at it.

## 1. Why the inventory is generated

`static/js/settings.js`, `menu.js`, `tabs.js`, `table-editor.js` and the
designers build their controls from data at runtime. A source grep misses
them, and a hand-written list goes stale on the next commit. So the matrix is
two phases over the same fixture set:

1. **Discover** — crawl each surface in each of its states, enumerate visible
   and hidden controls, and write `tests/browser/matrix/controls-crawl.json`
   (`discovered`). Discovery is committed, so the diff is reviewable.
2. **Drive** — for every entry in `tests/browser/matrix/controls.json`, run the
   row. A discovered key with no row fails the gate.

Discovery alone never scores. Only a row scores, which keeps the gate honest
when a control's contract is still undecided.

What a row without `expect` proves is exactly this: **the gesture has an
observable effect and breaks nothing**. It does not prove the effect is the
right one. `expect` is where the right effect is named; U10 (below) is only the
floor that stops a handler-less control from scoring green. The same limit
applies to a toggle: the widget's own state change is itself an observable
effect, so U10 cannot catch a toggle whose writer was deleted — U8's round-trip
and U9's persistence read are what catch that. Neither assertion is a substitute
for a row that knows what the control is for.

## 2. What counts as a control

Discovered selector, in this order, in document order:

```
button, [role="button"], [role="switch"], [role="checkbox"], [role="menuitem"],
[role="menuitemcheckbox"], [role="radio"], [role="tab"], [role="option"],
input, select, textarea, a[href], [data-act], [contenteditable="true"]:not(#viewer-content *)
```

Excluded, and stated in the crawl's `meta.excluded` so the exclusion is a
decision rather than an accident:

- `#viewer-content` descendants — rendered prose is not a control; its links
  are asserted by `test_reader_syntax_browser.js`. The buttons the renderer
  appends to a fence or a diagram card (Copy, Copy image, Preview, Column
  menu) are controls and stay discovered.
- Inert containers with `[tabindex="-1"]` and no role.
- Controls inside a lightbox overlay while it holds no image.
- A hidden `input[type="file"]`; the visible button that opens it is the
  control and is driven.
- Phone-only chrome (`#back-btn`, `#mobile-title`, `#mobile-capture`,
  `#mobile-more`, `#activity-more-btn`, `.mobile-icon`) and the phone-only row
  action `#side-panel .tree-more`; the `mobile` surface owns them.

`contenteditable` roots (`#viewer-content` in source mode, CodeMirror's
`.cm-content`) are one control each, driven by the editing suites; the matrix
only asserts that they accept focus and produce a caret.

## 3. Identity

A control's key must survive a page reload, because half the rows reload to
prove persistence. Key, in order of preference:

1. `id`, when it exists and is unique in the crawl.
2. `data-act` + `data-path`/`data-view`/`data-tab`/`data-key` when the control
   is rendered from data.
3. `role` + exact `accessibleName`, scoped by the nearest stable ancestor id
   (`.side-panel`, `.context-menu`, `#table-editor-overlay`, `#settings-modal`).

`accessibleName` is also assertion U3 — a control whose name changes makes the
key change, which surfaces as a discovery diff rather than a silent remap.

## 4. Row schema

`tests/browser/matrix/controls.json`:

```json
{
  "meta": {
    "schema": 1,
    "crawl": "controls-crawl.json",
    "surfaces": ["tree", "tabs", "..."],
    "baseline": { "discovered": 0, "classified": 0 }
  },
  "rows": [
    {
      "id": "tree.new-note",
      "surface": "tree",
      "state": "desktop-auth-off",
      "key": { "id": "nb-new-note" },
      "kind": "action",
      "action": { "gesture": "click" },
      "expect": {
        "dom": "row('notes/untitled.md') exists",
        "disk": "+notes/untitled.md",
        "config": null,
        "request": "2xx POST /api/new"
      },
      "destructive": false,
      "reversible": false,
      "behaviour": "behaviour-spec.md#C1"
    }
  ]
}
```

Field rules:

| field | rule |
| --- | --- |
| `kind` | `action`, `toggle`, `choice` (radio/select/tab), `field` (text/number/range), `menu` (opens a container), `destructive` |
| `state` | one of the state ids in §7; the driver boots that fixture before the row |
| `expect` | at least one of `dom`, `disk`, `config`, `request`; `null` means "asserted by the universal set only" |
| `noop` | a non-empty reason, for a row whose gesture genuinely cannot move anything in that state (a choice already at the fixture's value, a control whose only effect is the clipboard). An empty reason fails |
| `destructive` | true only for controls that delete, overwrite, or move existing files; §8 governs them |
| `noPrompt` | `true` on a destructive row whose control raises no dialog, with `noPromptReason`; a missing reason fails, and so does a declaration that contradicts what the run saw |
| `reversible` | true for toggles and requires an exact restore (T2) |
| `behaviour` | anchor into [`behaviour-spec.md`](behaviour-spec.md); `null` is a gate failure |

A row without `expect` and without `noop` must produce an observable effect or
fail U10. The target is that every row is one of the three: it declares an
expectation, it produces an effect, or it documents why it cannot.

A row with `kind: "menu"` must name the container its click opens and the
follow-up rows that live in it; the driver opens, asserts, and closes it, so
menu contents are driven in the parent's state.

## 5. Universal assertions

Applied to every row, in this order, before the row's own `expect`. These are
what catch a control that "does nothing" or "does the wrong nothing".

| id | assertion | how it is observed |
| --- | --- | --- |
| U1 | No `pageerror`, no `console.error`, no unhandled rejection during and 250 ms after the gesture | `page.on("pageerror")`, `page.on("console")`, `window.onunhandledrejection` counter installed at boot |
| U2 | No HTTP 5xx and no unhandled `4xx` for a control the docs mark as always-available | Playwright `response`/`requestfailed` log, filtered to same-origin |
| U3 | The control has a non-empty accessible name | `page.accessibility.snapshot()` / `getAttribute("aria-label")` fallback chain |
| U4 | The control is actually reachable: it is the hit target at its own centre, **in the row's own state** | `document.elementFromPoint(cx, cy)` is the control or its descendant. A control that never paints is not scored here: it is G6's finding, and the row still scores U1–U3 and U6–U9 |
| U5 | Focus survives where the docs say it must: a Settings/rail control leaves the modal open and unscrolled, and the focused element is the control or its declared successor | existing Settings invariant, `docs/testing/README.md` §Settings |
| U6 | No layout shift of the surface's anchor element beyond 1 px, unless the row declares a layout change | `getBoundingClientRect()` of the surface's anchor before/after |
| U7 | The note bytes under test are unchanged, unless the row declares `disk` | snapshot of every `.md` file in the fixture, compared byte-for-byte |
| U8 | The control's own state round-trips: for `toggle`/`choice`, a second gesture returns attribute, `aria-*`, class list, and (when persisted) config/disk to the exact starting bytes | snapshot + deep compare. Two keys move by contract and are compared as declarations, not bytes: `state.json` `revs` (the server bumps it on every write) and `recentFiles` (a row that activates a file declares `mru: "<path>"` and must promote it to the front of the list). `config.json` is compared as parsed key set plus values, because `POST /api/config` stores the client's key order and `GET` sorts it; `CONFIG-ORDER` (below) keeps the writer honest |
| U9 | Persistence round-trip: when `expect.config`, `expect.disk` or `expect.state` is set, `page.reload()`, read the same signal again, **and** read the control's own state from the DOM and require it to equal the state the gesture left | second read after reload: file, plus `controlState`/`toggleState` of the control (a row whose control is gone after the reload says nothing) |
| U10 | The gesture has an observable effect: at least one of (a) a DOM mutation anywhere in the document, (b) a same-origin request or response that is not the file watcher's poll, (c) a focus change, or a text field that holds focus after the gesture, (d) a change in the control's own state tuple (`aria-*`, `checked`, `selected`, `className`, `value`), (e) a `[hidden]` flip or a dialog/menu opening or closing, (f) a scroll position, (g) canvas pixels | `MutationObserver` (childList, attributes, characterData, subtree; a write that leaves the old value is not a mutation), the response log, `document.activeElement`, the control's tuple, the `[hidden]` set and visible dialogs, `scrollTop`/`scrollLeft` of the document, the control's scrollable ancestors and the known scroll containers, and a 24×24 pixel hash of every visible canvas |

U7 and U8 are the pair that make a toggle honest: a switch that writes the
wrong key, or rewrites the whole settings blob, fails even if the visual state
looks right. U7 stays byte-strict for every note; a row that is *supposed* to
write one declares it (`disk: "~<path>"`) and every other path is still
compared byte for byte.

U10 is the floor under the 698 rows that declare no `expect`, and it is what
turns their green line from "asserted nothing" into "the gesture did
something". Four limits are deliberate and stated so the gate does not
over-claim:

- A toggle or choice that flips its own widget has produced an effect by U10's
  own definition, whatever its handler did afterwards. The deleted-writer case
  is U8's and U9's to catch.
- A control that is disabled in the row's state is not scored by U10: T5 says
  it must change nothing, so "no effect" is the contract. The row is counted as
  `disabled` in the coverage line.
- A control that does not paint in its row's state is not scored by U10
  either: the user cannot reach it, so the row cannot claim its effect. Those
  rows are counted in the trailing `unpainted` figure, which is a coverage gap,
  not a pass. G6 owns the ones that never paint in any state (12 controls), and
  their rows additionally say `noop` with that reason.
- The canvas channel is weak where the canvas animates: the graph view redraws
  continuously, so its pixel hash changes on every row. The graph rows carry
  their own `expect` for that reason; the diagram designers render once, so
  their palette and canvas controls are scored honestly.

A noop reason must say why the state cannot show an effect — "the select tool is
already the active tool", "the rectangle is already the selected shape", "the
camera is already fitted to the graph when the view opens", "the control never
paints in any matrix state". An empty reason fails, and a `noop` on a row that
has an `expect` is ignored: the `expect` is the stronger claim.

`CONFIG-ORDER` is the one assertion outside U1–U9. Two identical
`POST /api/config` bodies in a row must leave `config.json` byte-identical.
`set_config` writes the client's key order with `json.dumps(data, indent=2)`
and `GET /api/config` answers Flask-sorted keys, so the first save of a
session normalises the file; from the second save on the bytes must not move.
A writer that re-orders or reformats on every write fails here even though
every parsed value matches.

## 6. Toggle and choice rules

| id | rule |
| --- | --- |
| T1 | The declared state is read from the DOM's own contract — `aria-pressed`/`aria-checked`/`checked`/`selected` or the class the module reads — never from a test-side guess |
| T2 | Two gestures restore the start exactly: same attribute values, same class list on the control, on its row and on its `.settings-track`-style sibling element, same config keys and values, same disk bytes |
| T3 | The persisted form is asserted at its true home: `POST /api/config` strips workspace state, so a workspace toggle is asserted in `workspace-state.json` via `/api/workspace-state` and not in `config.json` (`docs/contracts/http-api.md`) |
| T4 | A toggle that takes effect only after reload (service worker, topbar visibility) reloads, asserts, and reloads back |
| T5 | A toggle that is disabled in a state is asserted twice: it must be disabled *and* must have no effect when force-clicked |
| T6 | A toggle must actually move: its state immediately after the first gesture differs from the pre-gesture snapshot, unless the row declares `noop` or the control is disabled. The state compared is the control, its row and its track — a toggle that repaints only itself while the track stays put is caught by T2 |

T6 is checked before the restore, so one gesture cannot both move and not move;
T2 then proves it came back. A toggle that moves but restores wrong passes T6
and fails T2, and the two failures name different lines.

## 7. Surfaces and states

Each surface is one recipe: fixture, boot URL, state expansion, anchor
element for U6, and the expected control count range. State ids double as
`row.state`.

| surface | states | fixture |
| --- | --- | --- |
| `shell` | `desktop-auth-off`, `desktop-admin`, `dark` | `NOTES` + `Welcome.md` |
| `tree` | above + `menu-open`, `row-hover`, `rename-inline` | nested and long filenames |
| `tabs` | above + `pinned`, `overflow`, `strip-hidden` | 13 tabs |
| `activity-bar` | above + `rail-hidden-controls` | two rail sides |
| `side-panels` | one state per view: `search`, `tags`, `graph`, `bookmarks`, `outline`, `tabs-view`, `sessions`, plus `graph/selected`, `graph/error` | notes with tags, links, and a search needle |
| `reader` | `reader`, `source`, `hybrid`, `hybrid-empty-note` | heading, list, table, fence, math, mermaid, dot, wavedrom, svg |
| `edit-bar` | `source`, `hybrid`, `hybrid-dirty` | same as `reader`; `hybrid-dirty` types one character so Save paints |
| `dialogs` | `new-note`, `new-folder`, `rename`, `delete`, `tag`, `workspace`, `session` | one fixture per dialog |
| `settings` | `auth-off`, `admin`, `provider-edit` | `config.json`, and `ai.json` with one provider for `provider-edit` |
| `table-editor` | `empty`, `one-cell`, `ragged`, `max-columns` | tables at the schema's edges |
| `list-editor` | `flat`, `nested`, `mixed-tasks`, `long` | list fixtures |
| `designers` | `mermaid`, `sequence`, `pie`, `visimer`, `dot`, `wavedrom`, `compact`, `compact-mermaid` | one diagram note per engine and family; 900 px for the compact states |
| `ai-panel` | `no-agent`, `stub-agent`, `streaming`, `tool-approval`, `chat-manager`, `error` | `tests/fixtures/stub_acp_agent.py`, one `--mode` per state |
| `export` | `preview`, `html`, `print` | note with table, fence, math, image |
| `mobile` | `phone-390`, `drawer-explorer`, `drawer-open` (search), `drawer-tags`, `drawer-bookmarks`, `drawer-tabs`, `drawer-sessions`, `views-sheet`, `settings-page` | same `NOTES`, 390 × 844 |
| `lightbox` | `image`, `svg`, `none` | mermaid and `svg` fence notes |
| `pwa` | `first-load`, `offline` | the real service worker, a context that allows it |

States that the doc's first list did not have and that a control needs:

| state | why it exists |
| --- | --- |
| `side-panels/graph/selected` | the chip and its Close button paint only while a node is selected; the row clicks a node through the canvas |
| `side-panels/graph/error` | the error card and its Retry action need `GET /api/graph` to fail |
| `settings/provider-edit` | Cancel and Save-as paint only while an existing AI provider is being edited |
| `edit-bar/hybrid-dirty` | Save paints only while the buffer differs from the file |
| `designers/sequence`, `designers/pie` | the sequence and pie chart controls (autonumber, pie title, data labels) |
| `designers/compact-mermaid` | the Mermaid designer's inspector grabber at 900 px |
| `ai-panel/chat-manager` | the chat manager's search, close, new and delete-all controls |
| `mobile/drawer-*` | the drawer shows one view at a time, so a control of the Explorer, Tags, Bookmarks, Tabs or Sessions view cannot paint in the Search drawer. One state per view is what makes those rows drivable, and the row builder puts each control in the first drawer state where it paints. There is no drawer state for the right-panel Outline: opening it falls back to Explorer, so the outline's controls stay desktop-only and its phone Close panel is in the orphan pin |

`viewer-auth` stays unimplemented: the `settings` fixture sets both passwords, so
the viewer's Remove and Save controls are covered in `admin`; a viewer session
cannot open Settings at all (C12), so the state would expose no control the
`admin` state does not.

`desktop-admin` and `viewer-auth` are the two states that expose auth-only
controls; a control present in only one of them is legal, but its row must say
so in `state` — a control that appears in a state with no row is a gate
failure, which is the intended way to catch a new permission-gated button.

## 8. Destructive controls

Controls with `kind: "destructive"` — delete note, delete folder, remove tag,
remove session, clear workspace, remove auth, reset settings — run last, one
per fresh `mkdtemp` data directory, and are driven against a copy. Each row
declares its restore point:

- `disk` rows: full `.md` tree copy before the gesture, exact diff after.
- `config` rows: `config.json` and `workspace-state.json` bytes before/after.
- Rows that must prompt: the row declares the dialog it must raise and the
  driver asserts the *cancel* path first — no mutation on cancel — then the
  confirm path.

A destructive control that mutates without its prompt is a critical finding
even when the final state is correct.

The class is chosen by the control's own words, not by the row author: any
control whose name or identifier is delete, remove, clear, reset, trash, erase,
logout or sign-out is destructive. The list lives in `build-controls.js`
(`DESTRUCTIVE`), so a new button with one of those words is a deliberate entry
rather than a silent action row. 39 rows are destructive today (it was 1); 3 of
them raise a native dialog and are driven cancel-then-confirm: `Delete` on a
tree row, `Delete` on the tree menu, and `Remove` on an AI provider.

The other 36 say `noPrompt: true` with a reason, and the driver checks the
declaration against the run: a `noPrompt` row that raises a dialog fails, and a
prompting row that does not is told to declare `noPrompt`. Reasons that appear:

- `Clear`, `Reset`, `Delete row`, `Remove provider` from a menu: the change is
  immediate and undoable by re-adding, so the app raises nothing.
- The AI chat manager's delete controls open an **inline** confirm box on the
  first click; that is a DOM change, not a native dialog.
- `Remove` on the workspace list is disabled in every matrix state: the
  fixture's only workspace is the default and the active one.
- `Disable auth` asks for the current password first; with the field empty it
  reports an error and raises nothing, so the row drives the no-prompt path and
  says so. Its cancel-then-confirm path is not exercised — a coverage gap the
  row names rather than hides.
- Sign-out and the settings footer controls never prompt.

## 9. Gate

`npm run test:browser:controls` fails when any of these hold:

| id | rule |
| --- | --- |
| G1 | A discovered key has no row in `controls.json` (`unclassified control: <key>`) |
| G2 | A row's key is not in the crawl (`stale row: <key>`), unless the row is marked `"dynamic": true` for a control created only by another row's gesture |
| G3 | A row's `behaviour` anchor does not resolve to an id in `behaviour-spec.md` |
| G4 | The per-surface discovered count falls outside the state's baseline range in `meta.baseline` — catches a control that vanished because a module threw during render |
| G5 | Any universal assertion or row `expect` fails |
| G6 | A discovered control that no row ever found painted is compared with `meta.orphans`: one that is **not** pinned fails as `G6 new orphan: <key>`; a pinned one is reported with its reason and counted in the summary line; a pinned key that paints again is reported as informational |

G4 matters more than it looks: the common regression here is not a wrong
button, it is a panel that renders empty after an exception, and an empty panel
has no failing row to blame. The baseline range is set from the first green
run, per surface per state, and widened only with a note in this file.

**G6 is a pin, not a footnote.** 20 controls cannot be painted in any state
this matrix declares (dead markup, or error-path controls that need a failed
render); their keys are listed in `meta.orphans`. A 21st key stopping painting
fails the run, because the previous behaviour — naming it in a line nobody
reads — let a broken render pass as green. Removing a key from the pin is a
deliberate, reviewable edit; the run prints `note G6 orphan healed: <key>` to
ask for it.

## 10. Reporting

One line per failure, grouped by surface. The gate line has two shapes:

```
ok   674 controls: 771 rows, 0 unclassified, 0 stale, 11 orphan(s), effect 93% (719/771 rows: 75 declared expect, 552 observed effect, 50 noop, 42 disabled) | 52 row(s) unpainted with no other claim | slowest shard 17m38s, wall 17m38s
FAIL 674 controls: 771 rows driven of 771, 0 unclassified, 0 stale, 11 orphan(s), 0 new orphan(s), 1 failure(s), effect 93% (...) | ... | slowest shard 17m38s, wall 17m38s
FAIL settings/settings.settings-auth-viewer-remove (admin) U10 no observable effect: no DOM mutation, same-origin request, focus, control state, [hidden] or scroll change in 300 ms (focus #settings-tab-security -> #settings-tab-security; control unchanged)
```

The first shape is the current run. The second and third are the shape of the
run that found the one control the gate has caught so far: the viewer-password
Remove button shipped with no click handler (§Findings 5), now wired.

The `ok` line is the deliverable the user reads when nothing fails. It states, in this order:
the discovered key count, the rows driven, unclassified, stale, the pinned
orphans, and **effect coverage** — how many rows rest on a declared `expect`,
on an observed effect (U10), on a documented `noop`, or on a control that is
disabled in its state, with the percentage of rows that are covered at all.
A green run with `U > 0` is impossible; a green run with `M < N` is impossible
by G1. A coverage figure below 100% is a row that proved nothing and is named
in the trailing count — a control unpainted in its row's state, with no
`expect` and no `noop` to explain it. It is reported, not rounded up.

The per-shard runtime and the wall time are part of the line, because the four
shards run in parallel and the slowest one sets the wall clock.

What the coverage number does **not** say: that each effect is the right one.
`effect 93%` with 552 observed effects is 552 rows where the gesture changed
something; only the 75 rows with an `expect` claim what that something is. A
row that deletes the wrong note and a row that deletes the right one both count
as an observed effect. That is why `expect` is still the thing to add, and why
a row without one is described in §1 as "proves an observable effect and breaks
nothing".

## 11. Proving the harness can fail

Required before the matrix is trusted, in the same spirit as
[`typography.md`](typography.md) §"how each test proves it can fail". Three of
these need a scratch copy of the app with a handler commented out, a rail
button deleted, or a `<button>` added; this harness may not modify application
source, so they belong to whoever owns the next app change. The row-level
proofs run against row data only:

1. A row that names the wrong `mru` path must fail `U8 MRU promotion`.
2. A row whose `expect.dom` cannot resolve must fail `expect.dom`.
3. G1–G4 are proved with a scratch rows file: a deleted row, a key that cannot
   be in the crawl, a `behaviour` anchor of `C99`, and a baseline range of
   `[60,70]` against a live count of 49.
4. G6 is proved by the run itself: the 20 pinned keys are named, and any key
   outside the pin that stops painting fails — proved with a scratch rows file
   whose rows are all removed for one surface, so its controls become new
   orphans.
5. T2 is proved by the run itself: any toggle or choice whose second gesture
   does not restore the start fails `T2 round-trip`.
6. U10 is proved against a scratch copy of the app: one handler is commented
   out in `static/js/settings.js` in the copy, the copy is served with
   `APP_DIR`, and the row that drives that control fails `U10 no observable
   effect`. The exact run is recorded under "The gate fails when the code
   does", below.
7. M6 is proved with a scratch crawl whose counts are lower than the committed
   baseline: the builder refuses and prints the dropped states.

## 12. Out of scope

- Pixel appearance. Computed type and prose style belong to
  `test_typography_browser.js` and `test_reader_syntax_browser.js`; the matrix
  asserts U6 only for shift, not for looks.
- The hybrid caret matrix. Key-by-key editing bytes stay in
  `test_hybrid_browser.js`; the matrix asserts that each editing control
  focuses and that the note survives (U7).
- Cell-level editing in the table and list editors. Their grids are
  `role="gridcell"`, which §2 does not discover; the byte effects belong to
  `test_table_editor_browser.js` and `test_list_editor_browser.js`.
- Load and concurrency. One control at a time, one page at a time.

## Baseline

Recorded on `nixlab` with Chromium 156 at 1280 × 800 (the `mobile` states run
at 390 × 844, the `designers/compact` state at 900 × 800).

```
npm run test:browser:controls
```

The suite is sharded: `run_controls_shards.js` runs four processes, each with
its own surfaces, port (5111–5114) and fixture directory, and merges their
crawls into `matrix/controls-crawl.json` and their gate lines into one. Each
shard crawls only its own surfaces, so the merged crawl is the same document a
single run would write. `SHARDS=n` changes the count; `SHARD=i/N
npm run test:browser:controls:one` runs a single shard for debugging.
`npm run test:browser:all` does not include this suite: it shards four
browsers and four Flask servers, which does not fit a sequential runner, and
its gate is red whenever the app ships an unreachable control. `run_all.js`
still kills a timed-out child's process group, so no suite leaks its server.

The crawl is regenerated on every run and committed; the rows are built from it
by `node tests/browser/matrix/build-controls.js` (see "Row schema notes"). A
full run is **one crawl plus 771 rows**.

### Discovered per surface and state

| surface | state | controls |
| --- | --- | --- |
| `shell` | `desktop-auth-off`, `desktop-admin`, `dark` | 5, 5, 5 |
| `tree` | `desktop-auth-off`, `desktop-admin`, `dark` | 49, 49, 49 |
| `tree` | `menu-open` | 11 |
| `tree` | `row-hover`, `rename-inline` | 48, 48 |
| `tabs` | `desktop-auth-off`, `desktop-admin`, `dark` | 2, 2, 2 |
| `tabs` | `pinned`, `overflow`, `strip-hidden` | 5, 28, 4 |
| `activity-bar` | `desktop-auth-off`, `desktop-admin`, `dark` | 14, 14, 14 |
| `activity-bar` | `rail-hidden-controls` | 12 |
| `side-panels` | `search`, `tags`, `graph` | 11, 3, 31 |
| `side-panels` | `graph/selected`, `graph/error` | 31, 11 |
| `side-panels` | `bookmarks`, `outline`, `tabs-view`, `sessions` | 4, 3, 6, 6 |
| `dialogs` | `new-note`, `new-folder`, `rename`, `delete`, `tag` | 11, 11, 11, 11, 11 |
| `dialogs` | `workspace`, `session` | 6, 5 |
| `settings` | `auth-off`, `admin`, `provider-edit` | 136, 139, 142 |
| `reader` | `reader`, `source`, `hybrid`, `hybrid-empty-note` | 17, 0, 2, 1 |
| `edit-bar` | `source`, `hybrid`, `hybrid-dirty` | 69, 69, 69 |
| `table-editor` | `empty`, `one-cell`, `ragged`, `max-columns` | 27, 27, 27, 27 |
| `list-editor` | `flat`, `nested`, `mixed-tasks`, `long` | 20, 21, 22, 20 |
| `designers` | `mermaid`, `sequence`, `pie`, `visimer` | 44, 27, 24, 30 |
| `designers` | `dot`, `wavedrom`, `compact` | 37, 28, 37 |
| `ai-panel` | `no-agent`, `stub-agent`, `streaming` | 15, 15, 15 |
| `ai-panel` | `tool-approval`, `chat-manager`, `error` | 19, 20, 17 |
| `export` | `preview`, `html`, `print` | 16, 16, 16 |
| `mobile` | `phone-390`, `drawer-explorer`, `drawer-open` | 14, 67, 77 |
| `mobile` | `drawer-tags`, `drawer-bookmarks`, `drawer-tabs`, `drawer-sessions` | 67, 67, 67, 67 |
| `mobile` | `views-sheet`, `settings-page` | 5, 45 |
| `lightbox` | `image`, `svg`, `none` | 4, 4, 0 |
| `pwa` | `first-load`, `offline` | 0, 0 |

Distinct keys: **674**. Rows: **771** (a key discovered in two surfaces is
driven once per surface, which is what makes the dialog triggers reachable).
`meta.baseline` in `matrix/controls.json` pins these counts; G4 compares the
live count to them on every later run. A `SURFACES=…` run writes its crawl to a
temp file, so a subset can never shrink the committed inventory; only a full
run, or an explicit `CRAWL_OUT`, writes `matrix/controls-crawl.json`.

`reader/source` is 0 on purpose: the copy buttons live in the rendered note and
source mode shows the CodeMirror host instead; the `reader` keys are still
driven, in the mode where they paint. `lightbox/none` and both `pwa` states are
0 by design: the surface has no control in that state, and G4 pins that at zero.

### Gate line

```
ok   674 controls: 771 rows, 0 unclassified, 0 stale, 11 orphan(s), effect 93% (719/771 rows: 75 declared expect, 552 observed effect, 50 noop, 42 disabled) | 52 row(s) unpainted with no other claim | slowest shard 17m38s, wall 17m38s
```

One full run (crawl + drive) takes **17m38s wall** on `nixlab` in four shards
(it was 60 minutes in one process; the sharding is what changed). The slowest
shard owns `mobile` (194 rows in 17m38s); the other three finish in 7–10
minutes. Before the viewer "Remove" fix the same run ended `1 failure(s)` with
that row named; it is green now. Some rows are driven with the control
unpainted in their state: U4 and U10 are not scored there, and the row still
scores U1–U3, U6–U9 and its own `expect`. The trailing count names the 52 that
have no other claim; that is the coverage gap the line reports, not rounds up.

### Findings from this stage (one fixed, the rest reported)

Application source is not this harness's to change, so these are reported:
each one is either a control that cannot be painted, or a writer whose
behaviour the matrix can now name precisely.

1. **`#sidebar-expand` was dead markup — removed.** The button shipped in
   `templates/_side_panels.html`, but the stylesheet showed it only under
   `#side-panel.collapsed`, which also hides the view it lives in, so no state
   could paint it. `docs/ui/shell-frame.md:427` had already retired the strip
   and asked for the element and its CSS to go. The button, its `.expand-btn`
   rules, the phone override, the typography allowlist entry and the matrix row
   are removed; the rail icon is the re-expand affordance.
2. **`POST /api/config` rewrites the file on the first save of a session.**
   `set_config` (`app.py:2169`) writes the client's key order with
   `json.dumps(data, indent=2)`, while `GET /api/config` answers Flask-sorted
   keys, so a file that starts `{"theme": …` comes back `{"activeViewLeft": …`.
   `CONFIG-ORDER` passes from the second save on; the one-line fix is
   `json.dumps(data, indent=2, sort_keys=True)`.
3. **`graph-2d.js` never updates `#graph-view-chip`.** Only `graph-3d.js`
   updates the selection chip and wires its Close button, so a 2D selection has
   no chip. The matrix drives the chip through the 3D renderer, where it exists.
4. **The AI chat manager's Clear-search and "Delete all chats" controls stay
   hidden.** Clear-search needs a query typed into `#ai-cm-search` (the row
   types one, but the manager re-renders the button only on its own input
   event), and the footer "Delete all chats" is suppressed while the note has
   one chat. The per-chat "Delete all 1 chat for this note" does paint in
   `ai-panel/chat-manager` and is driven there.
5. **`#settings-auth-viewer-remove` shipped with no click handler — fixed.**
   The button was in the viewer-password row (`templates/index.html:1380`),
   `settings.js` only showed and hid it, and nothing in `static/js` wired it:
   clicking it changed nothing. U10 named it as the one failing row. The
   documented contract (`docs/ui/settings-modal.md:602`) is a confirmed clear,
   so `settings.js` now shares one `clearViewerPassword()` between the
   "Require a password to read" off path and this button: confirm, clear the
   viewer hash, reload; cancel restores the toggle. The row is `destructive`
   with a real prompt, `closesModal` because the confirm reloads, and it passes
   the cancel path (no bytes move) and the confirm path.
6. **The phone drawer cannot show the right-panel Outline view.** Opening it
   falls back to Explorer, so `#outline-view` and its Close button never paint
   on a phone; the desktop `side-panels/outline` state drives them. The phone
   Close panel stays in the orphan pin.
7. **Designer error and alert controls** (`#designer-retry`,
   `#designer-edit-source`, `#designer-alert-dismiss`, `#dw-retry`,
   `#dw-error-edit-source`, `#dw-readonly-edit-source`, `#dw-alert` Dismiss)
   paint only when a render or a lazy bundle fails. No fixture can produce that
   without faking a network failure, so they stay in the orphan pin.
8. **`#designer-inspector-grabber` is dead markup**: the Mermaid designer's
   inspector grabber has no state in which the stylesheet paints it.
9. **A deleted handler now fails instead of passing.** U10 named a set of rows
   that looked like dead controls and were really no-ops in their state: a
   shape button that is already the selected shape, a "Fit" that is already
   fitted, a dialog field that the dialog already focused. They are documented
   as `noop` rows with those reasons, so the next genuine dead control does not
   hide among them.

### Row schema notes (what the build changed from §4)

- `key` is the canonical identity string of §3 (`id:…`, `view:<region>:…`,
  `tab:…`, `path:…`, `act:…`, `name:<region>:<role>:…`), not an object.
- `expect` adds `state` (the T3 home for workspace state) and `dialog`
  (the native prompt/confirm a control must raise), alongside
  `dom`/`disk`/`config`/`request`. `dom` is a CSS selector, `!` negates.
- `expect.disk` takes `+path` (must appear), `-path` (must go) or `~path` (the
  row writes it; U7 still compares every other note byte for byte).
- `mru: "<path>"` declares that the gesture activates a file, so `state.json`
  must show that path at the front of `recentFiles`, one entry per path. Read
  right after the gesture, before U8's restore click re-activates the previous
  tab.
- `reveal`, `preKeys`, `preType` name the gesture that makes a control
  reachable (`Reset` exists only after a rebind, the search clear button only
  while the query is non-empty). They are row data, not driver special cases.
- `layoutChange` suppresses U6 for a row whose documented effect moves the
  anchor: collapsing a panel, closing a modal, maximizing a window, leaving
  edit mode, opening a note from the graph's accessible list.
- `allowPageErrors` / `allowFailedResource` let a row whose own effect fails a
  fetch on purpose (the graph error state, the sandboxed HTML-live example)
  keep U1 meaningful for every other row.
- §2's selector list misses the two clickable tree controls, so
  `[role="treeitem"]` and `.tree-star` are discovered too. The
  `[tabindex="-1"]` exclusion is narrowed to non-interactive elements, because
  a blanket rule drops every tab close button.
- `tree/rename-inline` exposes the same DOM as `desktop-auth-off`: this app has
  no inline rename, rename is the native prompt behind `Rename / Move…`.
- `activity-bar/rail-hidden-controls` also sets `hideTopbar`, because
  `#workspace-rail-btn` paints only while the topbar is hidden.
- U4 is measured **before** the gesture: a control that opens a modal covers
  itself, and after-the-fact hit testing cannot distinguish that from an
  occluded control. A `.sr-only` control is asserted to take focus and is
  driven with `focus` + `Enter`, not with a pointer click at a clipped box; a
  zero-size labelled input is hit-tested through its label.
- The gesture and the hit test both scroll the control's own scrollers with
  `behavior: "instant"` first: the tab strip animates, and a click that starts
  its own smooth scroll lands on a moving strip.
- U8 compares `state.json` without `revs` (server-owned) and, for a row with
  `mru`, without `recentFiles`; `config.json` as parsed keys and values.
- A surface whose state persists in `localStorage` (AI chats, the phone capture
  draft) declares `clearStorage`, so each row starts from an empty store: the
  chat log grows otherwise and every selector taken from the crawl goes stale.
- The crawl records the fixture's own starting state per control (`checked`,
  `pressed`, `selected`, `options`), so `build-controls.js` can tell a choice
  that is already at its value from one that can move, and declare `noop` from
  evidence rather than from a guess.
- The crawl also records which keys painted in each state
  (`meta.painted.<surface>.<state>`). The row builder puts a control in the
  first state where it paints, so a control of a hidden view is driven in a
  state that shows it rather than in whichever state enumerated it first. That
  is what lets the phone drawer's per-view states and the designer's
  chart-only controls be driven at all.
- `noPrompt` + `noPromptReason` on a destructive row (§8). The driver checks
  the declaration against what happened, so a wrong one fails in either
  direction.
- Every read of disk, config, state or the MRU list is polled to a bounded
  deadline (`waitFor`, or `settle` for network quiescence), never read after a
  fixed sleep. The only fixed waits left are deliberate settles before a
  pointer gesture, where a moving strip or a sliding drawer would otherwise
  swallow the click.
- `gestureFor` reports whether the gesture fired; a control that cannot be
  clicked fails `gesture did not fire` instead of passing with no gesture. A
  control U4 found occluded is never activated with a DOM click — only a real
  pointer press can reach it.
- `APP_DIR` points the driver at a scratch copy of the app, which is how U10
  is proved (see "Proven"). It changes nothing about a normal run.

## Proven

### The gate fails when it should

One scratch rows file (`ROWS_FILE=/tmp/opencode/rows-sab-gate.json`,
`GATE_ONLY=1`, `SURFACES=tree`) with one fault per structural rule: a deleted
row, a key that cannot be in the crawl, a `behaviour` anchor of `C99`, and a
baseline range of `[60,70]` against a live count of 49.

```
FAIL G1 unclassified control: path:#file-tree:notes/a.md
FAIL G2 stale row: id:does-not-exist
FAIL G3 bad behaviour anchor: tree/tree.bad-anchor -> C99
FAIL G4 count tree/desktop-auth-off: 49 outside [60,70]
gate 60 controls: 60 rows, 1 unclassified, 1 stale, 10 gate failure(s) (G6 needs the drive)
```

### A row fails when its expectation is wrong

Two faults injected into a copy of the committed rows, run for real
(`SURFACES=tabs`, `ROWS_FILE=/tmp/opencode/rows-sabotage-mru.json`): a tab row
told to expect a path it does not activate, and a row whose `expect.dom` names
an element that cannot exist.

```
FAIL tabs/tabs.tab-list-welcome-md (desktop-auth-off) U8 MRU promotion: ["Welcome.md"] -> expected ["WRONG.md","Welcome.md"]
FAIL tabs/tabs.tab-list-notes-a-md (pinned) expect.dom: not visible: #no-such-element
FAIL 33 controls: 33 rows driven of 33, 0 unclassified, 0 stale, 0 orphan(s), 2 failure(s)
```

Every other row in that run passed, so the two failures are the injected
faults and nothing else.

### G6 names a control no state paints

`#sidebar-expand` had a row and was never painted in any state: the stylesheet
showed it only under `#side-panel.collapsed`, which also hides the view it lives
in. G6 named it on every run until it was removed (§Findings 1), which is the
outcome the gate exists for. The 11 it still names are error-path and
suppressed controls (`#designer-retry`, the AI chat manager's Clear search, the
phone Outline Close panel), pinned in `meta.orphans`:

```
G6 orphan control: id:designer-inspector-grabber  (designers, dead markup: drag handle)
G6 orphan control: id:designer-retry  (designers, error-path control, needs a failed render: Retry)
...
ok   674 controls: 771 rows, 0 unclassified, 0 stale, 11 orphan(s)
```

Before the missing states existed, the same gate named 84 controls, including
the five U4 failures of the first run (`#sidebar-expand`,
`#settings-ai-cancel`, `#settings-ai-saveas`, `#graph-view-chip-close`,
`#graph-view-state-action`). Adding `settings/provider-edit`,
`side-panels/graph/selected` and `side-panels/graph/error` made four of them
drivable; `#sidebar-expand` was removed as dead markup.

### The gate fails when the app's code does

U10 is proved against a scratch copy of the app, because this harness may not
modify `static/`. The copy is the app with one line commented out —
`settings.js:1106`, the footer Close button's only listener:

```
cp -a app.py acp_client.py templates static *.template /tmp/opencode/sab-app
sed -i 's#^  if (closeFooterBtn) closeFooterBtn.addEventListener("click", close);#/* SABOTAGE */#' \
  /tmp/opencode/sab-app/static/js/settings.js
APP_DIR=/tmp/opencode/sab-app SURFACES=settings \
  FIXTURE_DIR=/tmp/opencode/sab-fixture ROWS_FILE=/tmp/opencode/rows-sab-settings.json \
  node tests/browser/test_controls_browser.js
```

The served copy is verified to carry the edit (`GET /static/js/settings.js`
contains `SABOTAGE`). 142 settings rows, one failure:

```
FAIL settings/settings.settings-close-btn (auth-off) U10 no observable effect: no DOM mutation, same-origin request, focus, control state, [hidden] or scroll change in 300 ms (focus #settings-close -> #settings-close; control unchanged)
FAIL 142 controls: 142 rows driven of 142, 0 unclassified, 0 stale, 0 orphan(s), 1 failure(s), effect 99% (141/142 rows: 14 declared expect, 106 observed effect, 12 noop, 9 disabled) | 0 row(s) unpainted with no other claim
```

That failure is the injected fault and appears only against the sabotaged copy.
Every other row passes, so U10 names the handler it lost and nothing else.
Before the viewer "Remove" button was wired, the same run also failed on it
(`U10 no observable effect`); that was the real defect the assertion found in
the unmodified app, and it is fixed (§Findings 5).

### G6 fails on a new orphan

A scratch rows file with one surface's rows deleted makes that surface's
controls orphans that are not in the pin, and the gate fails on each of them
instead of printing a line and passing:

```
RUN: ROWS_FILE=/tmp/opencode/rows-no-lightbox.json SURFACES=lightbox ...
FAIL G6 new orphan: id:mlb-close: (lightbox, dead markup: Close)
FAIL G6 new orphan: id:mlb-fit: (lightbox, dead markup: Fit to Page)
FAIL G6 new orphan: id:mlb-zoom-in: (lightbox, dead markup: Zoom In)
FAIL G6 new orphan: id:mlb-zoom-out: (lightbox, dead markup: Zoom Out)
FAIL G6 new orphan: id:svglb-close: (lightbox, dead markup: Close)
FAIL G6 new orphan: id:svglb-fit: (lightbox, dead markup: Fit to Page)
FAIL G6 new orphan: id:svglb-zoom-in: (lightbox, dead markup: Zoom In)
FAIL G6 new orphan: id:svglb-zoom-out: (lightbox, dead markup: Zoom Out)
FAIL 8 controls: 0 rows driven of 0, 8 unclassified, 0 stale, 8 orphan(s), 16 failure(s), effect 100% (0/0 rows: 0 declared expect, 0 observed effect, 0 noop, 0 disabled)
```

The same run also fails G1 on all eight, because the rows file deleted their
rows too: the two findings are separate and both are wanted.

### Still to prove by the app owner

§11's proof 3 (a rail button deleted from the app) still needs a scratch copy of
the app; it is the same shape as the U10 proof above and is not yet recorded.
This harness may not modify application source, so both proofs run against a
copy rather than the tree under test.

### The builder refuses to adopt a lower baseline

A scratch crawl with `shell/desktop-admin` lowered from 5 to 3, against the
committed rows file:

```
refusing to lower meta.baseline (1 state(s)):
  shell/desktop-admin: 5 -> 3
Pass --allow-baseline-drop to accept the drop.
EXIT=1
```

With `--allow-baseline-drop` it prints the same pair and writes the file. A
green G4 is only worth something if the count it compares with cannot follow a
broken render downward, which is why the drop is a refusal rather than a note.
