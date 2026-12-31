# Todos view — the marker list

Status: Current spec — shipped.

Reference mockup: [`todos-view-mockup.html`](todos-view-mockup.html) — dark and light boards: open
items grouped by note, Show done on, the two empty states, the scan error, the timeout notice, the
stale-rescan status line, read-only, the row/checkbox state strip, the 140 px floor, and the 390
phone drawer.

**Normative source.** This document owns the `todos` activity view: host, header, note groups, rows,
the checkbox, states, keyboard and ARIA, read-only, and the phone use of the same view. The marker
syntax, the `GET /api/todos` and `POST /api/todos/state` wire, the refresh protocol, and the
open-and-jump hook are [`../architecture/todo-markers.md`](../architecture/todo-markers.md); the
cache and list-row rules are [`guidelines.md`](guidelines.md) §2.1; the shared view conventions are
[`side-panel-views.md`](side-panel-views.md); the header frame is [`shell-frame.md`](shell-frame.md)
§4.2; the phone drawer is [`mobile-shell.md`](mobile-shell.md) [§4] and
[`mobile-more-sheet.md`](mobile-more-sheet.md). The view adds no marker grammar, no API field, and
no second list style. Every claim about existing code cites `file:line`.

**Prerequisite.** One item already exists and three are owned elsewhere; none is built here.

| # | Item | Owner |
|---|---|---|
| 1 | `#nb-icon-task` symbol, 16-box, 1.5 stroke, `currentColor` — already in the sprite | `templates/index.html:289-293`; no change |
| 2 | `GET /api/todos` returns `{items:[{file,line,col,state:"todo"\|"done",text,occurrence}], timedOut}`; `POST /api/todos/state` changes one marker's state; the response and error codes (including 409 and 404) | `../architecture/todo-markers.md` |
| 3 | The refresh protocol (when the view rescans) and the open-and-jump hook that lands on the inline marker | `../architecture/todo-markers.md` |
| 4 | `todosShowDone` boolean, default `false`, an ordinary persisted config key (`app.js` `DEFAULTS`; [`../contracts/configuration.md`](../contracts/configuration.md)) | `static/js/app.js`, server stores it verbatim |

---

## 1. What this view is

One list of every todo marker in every note, read from one response. It shows **open** items by
default, grouped by note; a `Show done` toggle reveals the done items from the same response. There
is no create control, no edit control, and no delete control.

| Job | Door |
|---|---|
| See every open todo in the workspace | the list, grouped by note |
| Go to the marker in its note | click the row text (not the checkbox); the note opens and scrolls to the marker |
| Mark a todo done — "remove it from the list" | the row's checkbox; it becomes a `done` marker in the note |
| Bring a done todo back | `Show done`, then the done row's checkbox; it becomes `todo` again |
| Remove a todo entirely | not here: remove the marker from the note (`../architecture/todo-markers.md`) |

**The marker stays in the note.** Marking done writes the marker's state, never deletes the marker.
Setting `done` is the only "remove from the list" action, and the done row is still readable under
`Show done`. Removing the marker text in the note removes it from the view on the next scan.

---

## 2. Placement

| Thing | Rule | Source |
|---|---|---|
| Activity view | `todos`; one rail entry on both shells — a rail icon on desktop, a More row on the phone — placed by the saved bar order | `activity-bar-order.md` §1; `mobile-more-sheet.md` §1.2 |
| Registration | `register({ id: "todos", icon: "nb-icon-task", label: "Todos" })`, between `tags` and `outline`: the eleventh view and the tenth left-rail icon in the default order | `static/js/activity.js:1995` (`tags`), `:2000` (`outline`) |
| Server view set | `"todos"` joins `_ACTIVE_VIEWS` in the same slot, so `activeViewLeft/Right`, `sidebarSide`, the saved bar order and the hidden-view list accept it; an older build ignores an unknown id | `app.py:1458-1459` |
| Host | `#todos-view`, a `.side-panel-view`, ships empty **after `#tags-view`**, so the template's `data-view` order matches the registration order (a shipped test asserts one host per id) | `templates/_side_panels.html:49`; `tests/dom/test_dom.js:47876-47879` |
| Build at load | `todos-view.js` builds the header, status line, list and state block at load, the `tags-view.js` / `bookmarks.js` pattern: the host stays in the DOM and `[hidden]` swaps visibility, so `Show done` and scroll survive a view switch | `side-panel-views.md` §1.1; `tags-view.md` §2 |
| Scope | every marker the response returns — all notes, both states — in one `GET /api/todos` read per scan | `../architecture/todo-markers.md` |
| Phone | not in the default five rail slots; a **More** row in the sheet's `Views` group after `Tags`, and the view opens in the drawer | `mobile-more-sheet.md` §1.2, §1.3 |

With the default order the desktop left rail is `explorer, sessions, pinned, bookmarks, recent,
search, ai, tabs, tags, todos` (ten icons) and the right rail is `outline`. The phone's five slots
are unchanged, so `todos` slices into More with `Search`, `Tabs` and `Tags`. No migration writes a
default slot: a user with a saved bar order sees Todos appended after the named entries, before the
right-homed Outline (`activity.js:109-122`).

The view is one list for the current workspace. It does not know which note is open and it is not a
second note list.

---

## 3. Header

| Part | Value | Source |
|---|---|---|
| Header | `.panel-header`, `min-height: calc(34px * var(--font-scale))`, `padding: 0 var(--space-3)`, gap `--space-2` | `style.css:840-856`; `shell-frame.md` §4.2 |
| Title | `<h2 class="panel-title">Todos</h2>`: `--text-xs`, 400, `--tracking-label`, uppercase, `--text-muted`, ellipsis | `style.css:857-869`; `shell-frame.md` §4.2 |
| Count | `.panel-heading` > `.session-total.todos-total`: the shipped count chip (`.72rem` 600, `--fg-muted`, tabular, `min-width: 20px`, `height: 18px`, `padding: 0 5px`, `1px solid var(--border)`, `border-radius: 5px`), value = **open** items only, `.sr-only` unit ` open todos`; `.todos-total` is the view hook only, the `.tabs-total` pattern | `side-panel-views.md` §1.2, §9.3; `style.css:11433-11438` (`.panel-heading`), `:11440-11455` (`.session-total`), `:11753-11755` (hook pattern); `tabs-view.md` §3 |
| `Show done` | `#todos-show-done.todos-toggle`, `aria-pressed`, a ghost text toggle: 24 high, `--text-ui`/`--lh-flat`, `padding: 0 var(--space-1)`, `--radius-xs`, transparent face, `--text-muted`; hover and pressed: `--accent-soft` face + `--text-primary`; plus a `#nb-icon-check` glyph shown only at the narrow/phone rules (§10.2) | `controls.md` §2.1; `search-view.md` §7.3 (the 24 px text disclosure is the closest text control) |
| Refresh | `#todos-refresh`, 24 × 24 icon button, `#nb-icon-refresh` at `--icon-md`; `aria-label` and `title` `Reload todos from disk`; hover `--accent-soft` + `--text-primary`; `aria-busy="true"` and one glyph rotation while any scan is in flight (busy ownership across host, list and button: §6.2, §8.1) | `controls.md` §2.2; `side-panel-views.md` §2.2, §2.4 |
| Collapse | `makeCollapseBtn("todos")`, last action, 24 × 24, the frame's control (`Collapse panel` / phone `Close panel`) | `activity.js:682`; `shell-frame.md` §4.2 |

```
#todos-view                                    .side-panel-view[data-view="todos"]
├── .panel-header                         min-height 34 * --font-scale
│   ├── .panel-heading
│   │   ├── h2.panel-title          "Todos"
│   │   └── span.session-total.todos-total   "5" + .sr-only " open todos"
│   └── .panel-header-actions             gap --space-hair
│       ├── button#todos-show-done.todos-toggle   aria-pressed
│       ├── button#todos-refresh                  24, #nb-icon-refresh
│       └── button.collapse-btn                   24, #nb-icon-chevron-left
├── p.todos-status                  role="status", hidden while empty     (§6.2)
├── div.todos-list                  the only scroller                       (§4)
│   └── section.todo-group          aria-labelledby
│       ├── h3.todo-group-head      basename + (parent), title = full path
│       └── ul.todo-items
│           └── li.todo-row
│               ├── label.todo-check-wrap
│               │   └── input.todo-check[type=checkbox]
│               └── button.todo-open
└── div.todos-empty                 role=status / role=alert               (§6)
```

Two actions before the collapse control is the frame's maximum (`shell-frame.md` §4.2), with the
count in `.panel-heading` — the Explorer header is the same shape. The collapse control stays the
last child of `.panel-header-actions`, the node the phone drawer's `focusDrawer()` selects
(`mobile.js:416-423`).

**Count rules.**

- It counts **open** items only — `items.filter(i => i.state === "todo").length` — and never changes
  when `Show done` is pressed. `5 open todos` is five items the user can still act on.
- It is `hidden` until the first successful response and while the error state shows; an actual `0`
  is shown as `0` (the empty state, not a blank header).
- The numeral is visible and the unit is `.sr-only`, the `side-panel-views.md` §1.2 pattern; the chip
  is not a live region. The count is not rendered anywhere else.

**`Show done` rules.**

- Pressing it flips `aria-pressed` and filters the cached response: open rows only, or open rows plus
  done rows. **No request** and no rescan — the scan already returned both states. The preference is
  written to `todosShowDone` through the ordinary debounced config save; a missing or non-boolean
  stored value reads as `false`.
- The toggle is never disabled: it works for a viewer, while a scan is in flight, and on an empty
  list (an empty done list is simply still empty).
- On the phone and at the ≤199 px container the label is hidden and the `#nb-icon-check` glyph shows
  in a 24 × 24 / 44 × 44 box; `aria-label="Show done"` supplies the name, so the visible label and
  the accessible name agree when the label is visible (`controls.md` §6.2).

**Refresh rules.**

- Pressing `#todos-refresh` asks the architecture's scan path for a fresh `GET /api/todos`. While a
  request is in flight the button carries `aria-busy="true"` and the glyph spins once
  (`refresh-glyph`, `sidebar-refresh-spin`, `style.css:889-903`, keyed to `--dur-4`; `animation:
  none` under reduced motion). The previous rows stay on screen and clickable; layout does not move.
  The list also carries `aria-busy="true"` for the scan's duration and the view host only during the
  first scan; §6.2 and §8.1 name the element for each state.
- A first load (no response yet) is the scanning state in §6.

---

## 4. Note groups

A group is one note with at least one visible item. Groups are `<section>` elements with a heading;
the list is not a tree and has no selection.

| Part | Value | Source |
|---|---|---|
| Group order | the order the response lists the notes in; nothing sorts them. The view never reorders files or re-sorts items | `../architecture/todo-markers.md` (order of `items`) |
| Group heading | `<h3 class="todo-group-head" id="todo-group-{i}" title="{full path}">`, label role: `--text-xs`, 600, `--line-height: --lh-tight`, `--text-muted`, `margin: 0`, one line, ellipsis; text is `{basename}` + ` ({parent folder})`, the parent text at 400. A root-level note has no parent text. Full path in `title` | typography role `label` (`typography.md` §2, §3 rule 7); path split `activity.js:135`; dir format `search-view.md` §4.3 |
| Group heading padding | `3px 6px 2px`, so the basename's left edge lines up with the row's text column start (list padding 6 + padding 6) and sits 3 px above the first row | `.pinned-header` padding `0 6px 2px` (`style.css:3861-3866`), snapped to the row's 3 px vertical rhythm |
| Name split | `basename` = the last path segment; `parent` = everything before the last `/`; a slash-less path has no parent; the full relative path is the heading's `title` | `activity.js:135`, `search-view.md` §4.3 |
| Heading type case | **case is preserved** (`pinout.md`, not uppercase). The label role's uppercase is for word labels; a file name is not a word label, and upper-casing would misreport the path | §16 C2 |
| Group spacing | `.todos-list` gap `--space-2` (8) between groups | §10.2 |
| Items | `<ul class="todo-items">`, `list-style: none`, gap `--space-hair` (2) | `.tabs-list` gap `style.css:11758-11771` |
| Group semantics | `<section aria-labelledby="todo-group-{i}">`; the heading is a real `<h3>` so heading navigation reaches each note | `controls.md` §6.2; ARIA headings |

Long paths: the heading is one line with ellipsis; the `title` carries the full path and the
rendered basename/parent preserve case. At 140 px the heading ellipsizes before anything else (the
name shrinks first inside the one-line box).

---

## 5. Rows and the checkbox

### 5.1 Anatomy

```
li.todo-row                             [.is-done]  [aria-busy while posting]
├── label.todo-check-wrap               title = disabled reason, when disabled
│   └── input.todo-check[type="checkbox"]  aria-label "Mark done: {text}" / "Reopen: {text}"
└── button.todo-open                    title = {text}; text = {text}
```

The checkbox and the open button are **siblings**, never nested: a button cannot contain a checkbox,
and the checkbox click must not open the note. The row's click handler does not exist; only
`.todo-open` opens a note, only the checkbox posts a state. `.todo-check-wrap` is a `<label>` whose
only control is the checkbox, so clicking anywhere in its 24 × 24 box toggles the checkbox and
nothing else (`event.target.closest(".todo-open")` is null).

### 5.2 Geometry — the list-row contract, unchanged

| Property | Value | Token / source |
|---|---|---|
| Row box | flex, `align-items: center`, gap `var(--space-1)` (4), `padding: 3px 6px`, `border-radius: var(--radius-xs)` (4) | `guidelines.md` §2.1; `.tab-item`'s box (`style.css:11790-11811`) except the height, below |
| Row height | line box + 6 = **27** at the 1.0 root, 30 at 1.15, 32.9 at 1.3 | `guidelines.md` §2.1 (`--text-body` × `--lh-normal` + 6) |
| Row text | `.todo-open`: `--text-body` / `--lh-normal`, 400, `--text-primary`, one line, `min-width: 0`, ellipsis, `title` = full text | `guidelines.md` §2.1; `typography.md` §2 row role |
| Hover | `.todo-row:hover { background: var(--accent-soft) }` — one wash for the whole row, checkbox included | `guidelines.md` §2.1 |
| Focus-visible (row text) | inset ring, `outline: var(--focus-ring); outline-offset: var(--focus-offset-inset)` (−2) | `guidelines.md` §2.1; `style.css:11824` |
| Focus-visible (checkbox) | `outline: var(--focus-ring); outline-offset: var(--focus-offset)` (+2), drawn inside the 24 px hit box | `controls.md` §2.7; `foundations.md` §10.2 |
| Checkbox hit | `.todo-check-wrap`: 24 × 24 (`--control-h-sm`), centred 16 px box; `margin-block: calc(-1 * var(--space-1))` lets it sit inside the 27 px row without growing it | `foundations.md` §10.4 desktop 24 floor; `side-panel-views.md` §2.8 (negative-margin hit growth) |
| Checkbox box | 16 × 16 (`--icon-md`), `appearance: none`, `1px solid var(--border-strong)`, `--radius-xs` (4), transparent; checked: `border-color` and `background` `--accent`, tick `--text-on-accent` (two borders rotated 45°, 2 px) | the reader task-list glyph `style.css:4302-4341`; `foundations.md` §3.5 (`--border-strong` for an unchecked box), §3.3; `controls.md` §2.7 |
| List | `.todos-list`: the `.tags-list` scroller — `flex: 1 1 auto; min-height: 0`, column, `gap: var(--space-2)`, `margin-right: var(--space-2)`, `padding: 6px 6px 10px`, `overflow-y: auto`, `overflow-x: hidden`, `scrollbar-gutter: stable` | `style.css:11955-11970`; `guidelines.md` §1 / `side-panel-views.md` §1.3 |

The row is 27 px, not 30: it carries no disclosure or action columns, so it takes the row contract's
own height rather than `.tab-item`'s 30 px (`tags-view.md` E1 exists because the tag row *is*
`.tab-item`). The 24 px checkbox hit is centred inside the 27 px box by its negative block margin;
it never touches a neighbouring row (`--space-hair` gap between rows). Nothing in this table is a
new value.

**Checkbox rendering vs. the reader.** The glyph copies the reader's task-list checkbox
(`appearance: none`, drawn box, accent fill, rotated-border tick) so a marker looks the same in the
list and in the note. Because this is chrome, not content, it reads chart tokens: unchecked border
`--border-strong` (`foundations.md` §3.5; the reader's `--fg-muted` is a content choice), checked
`--accent` with the tick in `--text-on-accent`, `--radius-xs`. It stays a native
`<input type="checkbox">` so Space/Enter, the checked state and screen-reader semantics are free
(`controls.md` §2.7).

### 5.3 Row and checkbox states

| State | Face | Checkbox | Text | Notes |
|---|---|---|---|---|
| Rest — open | transparent | empty box, `--border-strong` | `--text-primary` | `aria-label="Mark done: {text}"` |
| Hover | `--accent-soft` | unchanged | unchanged | also over the checkbox hit |
| Focus-visible | — | +2 ring inside the 24 px hit | inset ring on the button | one ring per focus target |
| Done (visible under `Show done`) | transparent | checked: `--accent` fill + `--text-on-accent` tick | `--text-muted`, `line-through` | `aria-label="Reopen: {text}"`; row carries `.is-done` |
| Busy (state POST in flight) | unchanged | `disabled`; row `aria-busy="true"`; `cursor: progress` | unchanged | a second click cannot post twice |
| Unsaved edits in that note (`isDirty(file)`, or active hybrid session + `NB.hybrid.isDirty()`) | unchanged | `disabled`, `--opacity-disabled`; label `title="Save or discard edits first."` | unchanged | the row still opens the note |
| Read-only role | unchanged | `disabled`, `--opacity-disabled`; label `title="Read-only: todos can’t be changed."` | unchanged | the row still opens the note |
| Toggle failure | unchanged | back to its previous checked state, re-enabled | unchanged | status line (§6.2) |
| Long text | unchanged | unchanged | one line, ellipsis, `title` = full text | never wraps |
| Narrow / phone | see §10.2 | 44 px hit on phone | unchanged | text ellipsizes |

**Disabled titles live on the label, not the input.** A `disabled` `<input>` does not reliably show
a native tooltip in every browser; `.todo-check-wrap` carries the `title` while the input carries
`disabled` and keeps its `aria-label`. The `aria-label` is the accessible name; the title is the
sighted reason. Read-only wins over unsaved if both apply.

**Unsaved edits.** A note with unsaved edits cannot be re-read or rewritten safely, so its rows'
checkboxes are disabled while `NB.viewer.isDirty(file)` is true (`viewer.js:1759`; a stashed buffer
counts as dirty, `viewer.js:1762`), or while that note is the active hybrid session and
`NB.hybrid.isDirty()` is true (the `tabs.js:297-306` rule). The view re-evaluates this on
`viewer:dirty-changed` (`viewer.js:1822`), so saving or discarding re-enables the boxes without a
rescan. Other notes' rows are unaffected.

**Opening.** Clicking anywhere on `.todo-open` calls the architecture's open-and-jump path: the note
opens through the existing `NB.tabs.open(file)` and then the view calls
`NB.viewer.jumpToTodo(item)`, the hook `NB.viewer.jumpToTodo({ line, col, text, occurrence })` that
lands on the marker (`../architecture/todo-markers.md` §6; `text` selects the rendered span,
`occurrence` picks among equal texts, `line` + `col` select the source-mode range). On a phone the drawer closes
after the open resolves (`sessions.js:843` pattern, used by `tags-view.md` §9). A failed open is the
architecture's failure contract; the view adds no alert.

**Busy and the response.** A checkbox click posts the target state once and disables that row's
checkbox until the call settles. On success the item's state is updated in the view's copy of the
response and the list repaints under the current `Show done` filter — with Show done off, a newly
done row leaves the list; with Show done on it stays and turns struck-through. On a 409 or 404 the
view runs the stale path (§6.2). On any other failure it restores the previous checked state and
shows the failure line (§6.2). No page reload, no toast, no row-level error markup.

**Focus after a row leaves.** With `Show done` off, marking done removes the focused row. Focus
moves to the **next** row's checkbox in DOM order, else the **previous** row's checkbox, else
`#todos-show-done` — the control that brings the done row back. A rescan that removes rows while
focus is inside the view moves focus the same way; a rescan that keeps the focused row leaves focus
on it (same kind, same `file`/`line`/`col`).

---

## 6. States, empty, loading, error

### 6.1 State block and status line

Two separate surfaces, both `flex: 0 0 auto`, above/below the scroller:

- `.todos-status` sits directly under the header, `role="status"`, one line: an 8 px dot plus
  `--text-sm` muted text (`controls.md` §2.14 status line; colour is never the only signal). It is
  `[hidden]` when there is no message. Geometry: `padding: var(--space-1) var(--space-3)`, gap
  `--space-2`.
- `.todos-empty` is the **sibling** of `.todos-list` below it (a status is not a permitted child of a
  list, `side-panel-views.md` §1.5), with that block's geometry: `padding: var(--space-6)
  var(--space-4)`, max measure `calc(60 * var(--space-2))`, `--text-ui`, `--text-muted`, no italics.
  `role="status"` for the loading/empty states, `role="alert"` for the error. The scroller is
  `[hidden]` while the block shows (`side-panel-views.md` §1.5; `.tags-empty` is the precedent,
  `style.css:12069-12075`).

### 6.2 States

| State | When | Header | Status line | Body | ARIA |
|---|---|---|---|---|---|
| **Scanning (first load)** | no response yet, first `GET /api/todos` in flight | count `hidden`; toggle and refresh usable | hidden | `.todos-empty`: `Scanning notes…`; list hidden | `role="status"`; `#todos-view` `aria-busy="true"` and `#todos-refresh` `aria-busy="true"` while the request runs; list hidden (no list busy); no spinner (`side-panel-views.md` §2.11) |
| **Open list** | ≥1 open item, Show done off or on | count = open items | hidden | groups of visible items | host not busy; `.todos-list` `aria-busy="true"` while a scan is in flight (removed when the response lands); `#todos-refresh` `aria-busy="true"` while any scan runs |
| **Done visible** | Show done pressed | count unchanged (open only) | hidden unless timed out | open + done items in response order; done struck through | toggle `aria-pressed="true"` |
| **Empty** | response has no items at all | count `0` | hidden | `No open todos. Add {{TODO: text}} to a note to list it here.` | `role="status"` |
| **All done, Show done off** | zero open, ≥1 done, toggle off | count `0` | hidden | `No open todos. Turn on Show done to see {n} done.` | `role="status"` |
| **All done, Show done on** | zero open, ≥1 done, toggle on | count `0` | hidden | the done rows only | list, not the block |
| **Partial scan** | response has `timedOut: true` | as normal | dot `--warn`; `Scan stopped early — the list may be incomplete.` | whichever list/empty state applies | `role="status"` |
| **Scan error** | `GET /api/todos` fails (non-2xx or transport), first load or refresh | count `hidden` | hidden | `.todos-empty.is-error`, `role="alert"`: `Couldn’t load todos.` in `--danger` + `Retry` button (`sm`, secondary) | `role="alert"`; host not busy; list hidden; `#todos-refresh` busy ends with the response; Retry focus rule in §6.3 |
| **Stale response (409 / 404)** | a state POST answers 409 or 404 | old count stays until the rescan lands | dot `--warn`; `This list changed on disk — rescanning…` | previous rows stay until the rescan replaces them | `role="status"`; `.todos-list` and `#todos-refresh` `aria-busy="true"` while the rescan runs |
| **Refresh failure with rows** | a later scan fails | count hidden | hidden | the error block replaces the list (same as scan error) | `role="alert"`; host not busy; list hidden |
| **Toggle failure (other)** | a state POST fails with anything but 409/404 | unchanged | dot `--danger`; `Couldn’t update this todo. Try again.` | the row is restored to its previous state | `role="status"` |
| **Read-only** | `NB.pageRole() !== "admin"` | count, toggle, refresh work | as normal | checkboxes disabled with title (`§8.2`); rows open normally | — |
| **Unsaved note** | `NB.viewer.isDirty(file)`, or the file is the active hybrid session and `NB.hybrid.isDirty()` | as normal | as normal | that note's checkboxes disabled with title (§5.3) | — |
| **Long text** | item text wider than the row | — | — | one line, ellipsis, `title` carries the full text | — |
| **Narrow (≤199 container, 140 floor)** | panel dragged narrow | count clipped to sr-only; toggle icon-only | wraps as needed | groups and rows ellipsize | §10.2 |
| **Phone** | phone shell | drawer header 52; 44 px controls | as desktop | 44 px rows and targets | §9 |

**One transient message at a time.** The stale line and the failure line replace each other and
replace the timeout caveat while they show; when the transient clears, the `timedOut` caveat returns
if the last response still carries it. The timeout caveat is never a toast and never a modal.

**A stale response triggers a rescan, not an error.** A 409 or 404 means the marker moved, was
removed, or changed since the scan; the view starts one scan (coalesced if one is already running),
shows the status line, and replaces the list from the new response. A row that no longer exists
simply disappears; a row whose `line`/`col` shifted is keyed by the new response. The reading of the
codes and the rescan trigger are `../architecture/todo-markers.md`.

### 6.3 The Retry button

`Retry` is a secondary `sm` button (`--control-h-sm` 24, `padding: 0 var(--space-2)`,
`--surface-raised`, `1px var(--border-strong)`, `--radius-sm`, `--text-ui`, `--text-primary`;
hover `--accent-soft` + `--accent` border; focus ring +2), the `.search-panel-retry` precedent
(`style.css:5477-5487`). It re-runs the scan; it does not reload the page
(`side-panel-views.md` §2.11). Focus stays on Retry while the request runs; `#todos-refresh`
carries `aria-busy="true"` for the request and the host stays not busy (the error block is not the
first scan); the list is hidden, so it carries no `aria-busy` (§8.1). When a successful scan removes the
focused Retry button, focus moves to the first row's **checkbox**, else `#todos-refresh`. A failed
retry keeps focus on Retry.

### 6.4 Empty copy and the marker hint

The empty block always names the next action in words:

| Case | Copy |
|---|---|
| No markers in the workspace | `No open todos. Add {{TODO: text}} to a note to list it here.` — `{{TODO: text}}` is rendered in a `<code>` element (monospace, `--font-mono`, inherited size) |
| Done exist, none open, Show done off | `No open todos. Turn on Show done to see {n} done.` (`1 done` / `3 done`) |

The empty state names `Show done`, which is on screen; it names no other control. Read-only copy is
identical.

---

## 7. Copy

Exact strings. Curly apostrophes are U+2019 (`can’t`, `Couldn’t`); the em dash is U+2014.

| Context | String |
|---|---|
| Panel title | `Todos` |
| Header count unit (`.sr-only`) | ` open todos` (always plural) |
| `Show done` toggle — label, `aria-label` | `Show done` |
| Refresh — `aria-label`, `title` | `Reload todos from disk` |
| Collapse control (desktop / phone) | `Collapse panel` / `Close panel` (frame-owned) |
| Checkbox name, open item | `Mark done: {text}` |
| Checkbox name, done item | `Reopen: {text}` |
| Disabled checkbox title, read-only | `Read-only: todos can’t be changed.` |
| Disabled checkbox title, unsaved note | `Save or discard edits first.` |
| Busy row | `aria-busy="true"` on `.todo-row`; checkbox `disabled` (no title needed) |
| Scanning | `Scanning notes…` |
| Empty, no markers | `No open todos. Add {{TODO: text}} to a note to list it here.` |
| Empty, all done, Show done off | `No open todos. Turn on Show done to see {n} done.` |
| Scan error | `Couldn’t load todos.` |
| Retry button | `Retry` |
| Partial scan line | `Scan stopped early — the list may be incomplete.` |
| Stale rescan line | `This list changed on disk — rescanning…` |
| Toggle failure line | `Couldn’t update this todo. Try again.` |
| Group heading | `{basename} ({parent})`; root note: `{basename}`; `title` = `{full path}` |
| Row open `title` | the full item text |

These three failure statuses are the view's full set and are fixed copy: the stale rescan line, the
generic toggle failure line, and the scan error `Couldn’t load todos.` with `Retry` (covers a failed
rescan). The view never renders a server error string — no `e.message`, no response `error` or
`code` field — on any of the three paths; `../architecture/todo-markers.md` §7.2 refers here for the
wording.

---

## 8. Keyboard, ARIA and read-only

### 8.1 Keyboard and ARIA

A list of native controls, not a tree, not a listbox, no roving tabindex and no arrow keys — the
Bookmarks/Tabs/Tags rule (`side-panel-views.md` §4.5; `tabs-view.md` §7; `tags-view.md` §8.1). Every
row is two Tab stops: its checkbox, then its open button.

| Where | Key | Action |
|---|---|---|
| Header | `Tab` | `Show done` → refresh → collapse → the first row's checkbox |
| Row checkbox | `Space` | toggle the state (native checkbox) |
| Row checkbox | `Enter` | native checkbox behaviour: does not submit; no form is involved |
| Row open button | `Enter` / `Space` | open the note and scroll to the marker (native button) |
| Row | `Tab` | checkbox → that row's text → the next row's checkbox, in DOM order |
| List | `Tab` | leaves the view after the last row |
| Anywhere | `Esc` | not handled here; phone shell closes the drawer (`mobile.js:2038`) |

| Element | Attributes |
|---|---|
| View host | `#todos-view.side-panel-view[data-view="todos"]`; `aria-busy="true"` only while the first scan runs (no response yet), removed after (`side-panel-views.md` §1.1) |
| List | `<div class="todos-list">`; `aria-busy="true"` while a scan is in flight with rows on screen (manual refresh or triggered rescan), removed when the response lands; no role, not a Tab stop, not focusable |
| Group | `<section class="todo-group" aria-labelledby="todo-group-{i}">` |
| Group heading | `<h3 class="todo-group-head" id="todo-group-{i}" title="{full path}">`; heading navigation walks the notes |
| Items | `<ul class="todo-items">` |
| Row | `<li class="todo-row" [class="is-done"] [aria-busy="true"]>`; `is-done` mirrors `state === "done"` |
| Checkbox wrapper | `<label class="todo-check-wrap" [title="{disabled reason}"]>` |
| Checkbox | `<input type="checkbox" class="todo-check" [checked] [disabled] aria-label="Mark done: {text} \| Reopen: {text}">`; no `aria-pressed` on a checkbox |
| Open button | `<button type="button" class="todo-open" title="{text}">`; visible text is the accessible name |
| `Show done` | `<button id="todos-show-done" type="button" class="todos-toggle" aria-pressed="true \| false" aria-label="Show done">`; inner glyph `aria-hidden="true" focusable="false"` |
| Refresh | `<button id="todos-refresh" type="button" class="todos-refresh" aria-label="Reload todos from disk" title="Reload todos from disk" [aria-busy="true"]>`; `aria-busy` while any scan is in flight (first scan, refresh, rescan, Retry); glyph `aria-hidden` |
| Status line | `<p class="todos-status" role="status">` + dot `aria-hidden="true"` + text |
| State block | `<div class="todos-empty" role="status">` (scanning/empty) or `role="alert"` (error); Retry is a native button |

Group ids are index-based and re-emitted on every render, the `tag-notes-{i}` / `recent-option-{i}`
precedent (`tags-view.md` §8.1). Rows carry no `id`; the view identifies them across a rescan by
`file` + `line` + `col` (`../architecture/todo-markers.md`).

**A re-render never steals focus.** Rendering (a `Show done` press, a rescan, a dirty-state update)
does not move focus unless the focused control disappears; when focus is outside the view it stays
where it is. When focus is on a control that still exists — the checkbox or the open button of a
row that survives — it is restored to that same control.

### 8.2 Read-only

The gate is `NB.pageRole() !== "admin"`, the shipped role check (`tags-view.md` §8.2;
`tabs.js:1828-1831`). A viewer:

| Part | State |
|---|---|
| Count, `Show done`, refresh, collapse | enabled, identical to an admin |
| Row open button | enabled; opens the note and jumps to the marker |
| Row checkbox | `disabled` with `--opacity-disabled` and the wrapper `title="Read-only: todos can’t be changed."` |
| List, groups | unchanged |

A disabled checkbox keeps its box and its checked state visible, so a viewer can still read which
items are done under `Show done`. There is no other write control on the surface. The API is the
backstop: a viewer's `POST /api/todos/state` is refused by the server (`../architecture/todo-markers.md`).

---

## 9. Phone

The view is hosted in the drawer (`mobile-shell.md` §4; `mobile-more-sheet.md` §1.2). Nothing is
built twice; the same DOM, the same handlers.

| Part | Rule |
|---|---|
| Rail | not in the default five slots; a More row in the `Views` group after `Tags` (`mobile-more-sheet.md` §1.2, §1.3) |
| Header | the drawer header, 52 high, a 44 px close; the same `.panel-header` inside the view, its actions 44 × 44 (the tags-view rule, `style.css:12226-12231`) |
| `Show done` | 44 × 44, label hidden, `#nb-icon-check` shown, `aria-pressed`; the pressed face is `--accent-soft` with an `--accent` glyph (`controls.md` §2.2 toggle-icon rule; contrast 4.39 dark / 4.53 light, `foundations.md` §3.3) |
| Refresh, close | 44 × 44 each |
| Rows | `min-height: var(--m-hit)` 44, `padding: 0 var(--space-2) 0 var(--space-3)`, the checkbox hit 44 × 44; no negative margin |
| Checkbox box | stays 16 × 16 (`--icon-md`): the box is a mark, the hit is 44 |
| Group heading | `padding: var(--space-2) var(--space-2) var(--space-1)`, same label role and case |
| List | `padding: var(--space-2) var(--space-2) var(--space-3)`, `margin-right: 0` (no resize handle) |
| Open a row | opens the note and jumps, then closes the drawer once the open resolves (`sessions.js:843`) |
| Toggle the checkbox | does not close the drawer |
| Show done | filters in place; no request; the drawer stays open |
| Read-only | identical to desktop: checkboxes disabled with their title; rows open |

Every interactive target on the phone is 44 × 44 (`foundations.md` §10.4). The drawer keeps the
horizontal scroll out of the header: at 320 px the drawer is 275 px, three 44 px actions plus the
title fit without wrapping (`mobile-more-sheet.md` §1.1).

---

## 10. Tokens, CSS and the JS surface

### 10.1 Reuse

No token, no colour and no component shape is added. The header is `.panel-header`, `.panel-heading`,
`.panel-title`, `.panel-header-actions`, `.session-total` (the shipped chip, with `.todos-total` as
the view hook, the `.tabs-total` precedent `style.css:11753-11755`), `.sr-only`, `.collapse-btn`.
The scroller copies
`.tags-list` / `.tabs-list`. The status line and the state block are `controls.md` §2.14 / §2.15
with `.tags-empty`'s exact block geometry (`style.css:12069-12075`). The checkbox reads the reader's
task-list glyph tokens with chrome boundaries (§5.2). The icon is the shipped `#nb-icon-task` in the
rail, `#nb-icon-check` on the toggle, `#nb-icon-refresh` on refresh, `#nb-icon-chevron-left` on
collapse. `.refresh-glyph` and `sidebar-refresh-spin` (`style.css:889-903`) are reused for the scan
rotation.

### 10.2 Target rules

```css
/* The host is a size container so the header can shed the count and the toggle's
 * label at the 140 px floor (tabs-view.md §10.2; style.css:11916; Sessions style.css:11660). */
.side-panel-view[data-view="todos"] { container-type: inline-size; }

/* The scroller: .tabs-list / .tags-list values (style.css:11758-11771, 11955-11970). */
.todos-list {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);            /* between note groups */
  margin-right: var(--space-2);
  padding: 6px 6px 10px;
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-gutter: stable;
}
.todos-list[hidden] { display: none; }

/* Show done: a ghost text toggle (controls.md §2.1), 24 high in the header. */
.todos-toggle {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  height: var(--control-h-sm);
  padding: 0 var(--space-1);
  border: 0;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--text-muted);
  font: var(--fw-medium) var(--text-ui)/var(--lh-flat) var(--font-ui);
  cursor: pointer;
  transition: background var(--dur-1) var(--ease-out),
    color var(--dur-1) var(--ease-out);
}
.todos-toggle:hover { background: var(--accent-soft); color: var(--text-primary); }
.todos-toggle[aria-pressed="true"] { background: var(--accent-soft); color: var(--text-primary); }
.todos-toggle:focus-visible { outline: var(--focus-ring); outline-offset: var(--focus-offset); }
.todos-toggle-icon { display: none; }
.todos-toggle-icon svg { display: block; width: var(--icon-sm); height: var(--icon-sm); }

/* Refresh: 24 px header icon button with the Explorer refresh's one-shot spin. */
.todos-refresh {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--control-h-sm);
  height: var(--control-h-sm);
  padding: 0;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}
.todos-refresh:hover { background: var(--accent-soft); color: var(--text-primary); }
.todos-refresh:focus-visible { outline: var(--focus-ring); outline-offset: var(--focus-offset); }
.todos-refresh[aria-busy="true"] { cursor: progress; }
.todos-refresh svg { display: block; width: var(--icon-md); height: var(--icon-md); }
.todos-refresh.spinning .refresh-glyph {
  animation: sidebar-refresh-spin var(--dur-4) var(--ease-out);
}

/* The status line (controls.md §2.14). */
.todos-status {
  flex: 0 0 auto;
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  padding: var(--space-1) var(--space-3);
  color: var(--text-muted);
  font-size: var(--text-sm);
  line-height: var(--lh-snug);
}
.todos-status[hidden] { display: none; }
.todos-status-dot {
  flex: 0 0 var(--space-2);
  width: var(--space-2);
  height: var(--space-2);
  margin-top: calc((var(--text-sm) * var(--lh-snug) - var(--space-2)) / 2);
  border-radius: var(--radius-circle);
  background: var(--warn);
}
.todos-status.is-error .todos-status-dot { background: var(--danger); }

/* The note group: heading (label role, case preserved) + items (row contract). */
.todo-group { flex: 0 0 auto; min-width: 0; }
.todo-group-head {
  margin: 0;
  padding: 3px 6px 2px;
  color: var(--text-muted);
  font: var(--fw-semibold) var(--text-xs)/var(--lh-tight) var(--font-ui);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.todo-group-dir { font-weight: var(--fw-regular); }
.todo-items {
  display: flex;
  flex-direction: column;
  gap: var(--space-hair);
  margin: 0;
  padding: 0;
  list-style: none;
}

/* A row: the list-row contract (guidelines.md §2.1). */
.todo-row {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  padding: 3px 6px;
  border-radius: var(--radius-xs);
  min-width: 0;
}
.todo-row:hover { background: var(--accent-soft); }
.todo-row[aria-busy="true"] { cursor: progress; }

/* The checkbox: 24 hit around a 16 drawn box, the reader's task-list glyph. */
.todo-check-wrap {
  flex: 0 0 var(--control-h-sm);
  display: grid;
  place-items: center;
  width: var(--control-h-sm);
  height: var(--control-h-sm);
  margin-block: calc(-1 * var(--space-1));
  cursor: pointer;
}
.todo-check-wrap:has(.todo-check:disabled) { cursor: not-allowed; }
.todo-check {
  appearance: none;
  -webkit-appearance: none;
  position: relative;
  width: var(--icon-md);
  height: var(--icon-md);
  margin: 0;
  border: var(--stroke-1) solid var(--border-strong);
  border-radius: var(--radius-xs);
  background: transparent;
  cursor: pointer;
}
.todo-check:checked { border-color: var(--accent); background: var(--accent); }
.todo-check:checked::after {
  content: "";
  position: absolute;
  left: 32%;
  top: 8%;
  width: 30%;
  height: 55%;
  border: solid var(--text-on-accent);
  border-width: 0 2px 2px 0;
  transform: rotate(45deg);
}
.todo-check:focus-visible { outline: var(--focus-ring); outline-offset: var(--focus-offset); }
.todo-check:disabled { opacity: var(--opacity-disabled); cursor: not-allowed; }

/* The open control: the row's text, one line, ellipsis, full text in title. */
.todo-open {
  flex: 1 1 auto;
  min-width: 0;
  padding: 0;
  border: 0;
  background: none;
  color: var(--text-primary);
  font: var(--fw-regular) var(--text-body)/var(--lh-normal) var(--font-ui);
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}
.todo-open:focus-visible { outline: var(--focus-ring); outline-offset: var(--focus-offset-inset); }
.todo-row.is-done .todo-open { color: var(--text-muted); text-decoration: line-through; }

/* The empty / loading / error block (side-panel-views.md §1.5; .tags-empty). */
.todos-empty {
  padding: var(--space-6) var(--space-4);
  max-width: calc(60 * var(--space-2));
  color: var(--text-muted);
  font-size: var(--text-ui);
  line-height: var(--lh-snug);
}
.todos-empty[hidden] { display: none; }
.todos-empty p { margin: 0 0 var(--space-2); }
.todos-empty code { font-family: var(--font-mono); font-size: inherit; }
.todos-empty.is-error p { color: var(--danger); }
.todos-retry {
  min-height: var(--control-h-sm);
  padding: 0 var(--space-2);
  border: var(--stroke-1) solid var(--border-strong);
  border-radius: var(--radius-sm);
  background: var(--surface-raised);
  color: var(--text-primary);
  font: var(--fw-medium) var(--text-ui)/var(--lh-flat) var(--font-ui);
  cursor: pointer;
}
.todos-retry:hover { background: var(--accent-soft); border-color: var(--accent); }
.todos-retry:focus-visible { outline: var(--focus-ring); outline-offset: var(--focus-offset); }

/* 140 px floor: the count leaves the line, the toggle becomes its glyph. */
@container (max-width: 199px) {
  .side-panel-view[data-view="todos"] > .panel-header {
    padding: 0 var(--space-2);
    gap: var(--space-1);
  }
  .side-panel-view[data-view="todos"] .todos-total {
    position: absolute;
    min-width: 0;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
  }
  .todos-toggle { width: var(--control-h-sm); padding: 0; justify-content: center; }
  .todos-toggle-label { display: none; }
  .todos-toggle-icon { display: grid; place-items: center; }
  .todos-toggle[aria-pressed="true"] { color: var(--accent); }
  .todos-toggle:hover { color: var(--accent); } /* icon-only: the glyph carries state */
}

/* phone: the drawer is the host; every target reaches the 44 px floor
 * (the tags-view phone rule, style.css:12226-12231). */
@media (max-width: 860px), ((pointer: coarse) and (max-width: 1023px)) {
  .todos-list { padding: var(--space-2) var(--space-2) var(--space-3); margin-right: 0; }
  .todo-group-head { padding: var(--space-2) var(--space-2) var(--space-1); }
  .todo-row { min-height: var(--m-hit); padding: 0 var(--space-2) 0 var(--space-3); }
  .todo-check-wrap {
    flex-basis: var(--m-hit);
    width: var(--m-hit);
    height: var(--m-hit);
    margin-block: 0;
  }
  .todos-toggle { padding: 0; justify-content: center; border-radius: var(--radius-md); }
  .todos-toggle-label { display: none; }
  .todos-toggle-icon { display: grid; place-items: center; }
  .todos-toggle[aria-pressed="true"] { color: var(--accent); }
  .todos-toggle:hover { color: var(--accent); }
  #todos-view .panel-header-actions button { width: var(--m-hit); height: var(--m-hit); }
}

@media (prefers-reduced-motion: reduce) {
  .todos-toggle { transition: none; }
  .todos-refresh.spinning .refresh-glyph { animation: none; }
}
```

`--m-hit` is declared inside the phone mode query (`style.css:9702`), which is why the desktop rule
carries no `--m-hit`; the phone block references it directly, as the tags/tabs blocks do.

### 10.3 The JS surface

| File | Change |
|---|---|
| `templates/index.html` | `<script src="/static/js/todos-view.js">` after `tags-view.js` (`:2711`) and before `tabs-view.js` (`:2712`); `#nb-icon-task` already exists (`:289-293`) |
| `templates/_side_panels.html` | `#todos-view` host after `#tags-view` (`:49`), rendered exactly once for the parity test |
| `app.py` | `"todos"` in `_ACTIVE_VIEWS`, between `tags` and `outline` (`:1458-1459`) |
| `static/js/activity.js` | `register({ id: "todos", icon: "nb-icon-task", label: "Todos" })` between `tags` (`:1995`) and `outline` (`:2000`) |
| `static/js/todos-view.js` (new) | header, count, `Show done` toggle and its persisted key, refresh, status line, group/row rendering, checkbox busy + optimistic-free state update, stale rescan, disabled reasons, focus restore, phone drawer close. Builds at load; guards every `NB.todos` / API call the way `tabs.js:127-130` does |
| `static/css/style.css` | §10.2 |
| `static/sw.js` | cache bump and a `PRECACHE` entry for `todos-view.js` (the tags-view precedent, `sw.js:196`) |

Subscriptions, and the one the view must not own:

| Event | Effect |
|---|---|
| the refresh event `../architecture/todo-markers.md` names | re-render from the new response; a scan in flight sets `aria-busy` on the refresh control and on `.todos-list` (§8.1) |
| `viewer:dirty-changed` (`viewer.js:1822`) | re-evaluate the disabled-unsaved state of that note's checkboxes |
| a workspace switch | arrives through the refresh path; the view performs one scan when activated/built |

The view owns no marker parsing, no file write, no `NB.tabTags`-style state, and no API call beyond
the two endpoints the architecture doc defines.

---

## 11. States matrix

| State | What shows |
|---|---|
| First load | `Scanning notes…` in the state block; count hidden; header controls usable |
| Open items, 2 notes | one group per note; rows with empty checkboxes; count = open |
| One open item | one row; count `1`; checkbox toggles it |
| Show done on | toggle pressed; done rows checked, muted and struck through under their note |
| Marking done (Show done off) | the row leaves the list; count drops; focus goes next → previous → `#todos-show-done` |
| Marking done (Show done on) | the row stays, struck through; count drops |
| Reopening a done row | the row returns to unstruck; count rises |
| Row busy | `aria-busy="true"` on the row; checkbox disabled; `cursor: progress` |
| Empty workspace | `No open todos. Add {{TODO: text}} to a note to list it here.`; count `0` |
| All done, Show done off | `No open todos. Turn on Show done to see 3 done.`; count `0` |
| All done, Show done on | done rows; count `0` |
| Partial scan | `Scan stopped early — the list may be incomplete.` above the list or empty block |
| Scan error | `role="alert"` block: `Couldn’t load todos.` + `Retry`; count hidden |
| Stale 409 / 404 | status line `This list changed on disk — rescanning…`; one rescan; rows replaced |
| Toggle failure (other) | status line `Couldn’t update this todo. Try again.`; row restored |
| Read-only | checkboxes disabled with `Read-only: todos can’t be changed.`; rows open |
| Unsaved note | that note's checkboxes disabled with `Save or discard edits first.` (`isDirty(file)` or active hybrid session + `NB.hybrid.isDirty()`) |
| Long text | one line, ellipsis, `title` = full text |
| 140 px floor | count clipped, toggle icon-only, text ellipsized, title whole |
| Phone | More row → drawer; 44 px rows and targets; tap open closes the drawer |
| Note deleted on disk | its group leaves the list on the next scan |
| Marker line removed in the note | its row leaves the list on the next scan |
| Marker text edited in the note | the row shows the new text on the next scan (keyed by file + line + col) |

---

## 12. Exceptions

**None.** Every pixel, colour, type role and spacing value is inherited from an existing token or
class with no delta: the header pattern (34 px, `--space-3` padding, 24 px actions), the `.tags-list`
scroller, the list-row contract (27 px, `3px 6px`, `--radius-xs`, `--accent-soft` hover, inset ring),
the `.tags-empty` block, the `controls.md` §2.14 status line, the `controls.md` §2.15 error block
and Retry, the reader's task-list checkbox glyph, and the phone 44 px floor. The checkbox's 3 px
reader radius is `--radius-xs` (4) here because chrome reads tokens; that is a different surface's
value, not a change to a shipped one.

| # | Change | Why | Delta |
|---|---|---|---|
| — | none | — | — |

---

## 13. Proposals, not applied

| # | Proposal | Why | Cost |
|---|---|---|---|
| P1 | A per-note count on the group heading (`3 open`) | Shows how much each note carries without expanding | The row contract's trailing meta column, and a second count beside the header count |
| P2 | A `Create todo` control in the empty state | One click from empty to a marker | Needs an editor to pick the note; the marker lives in a note and typing `{{TODO: text}}` is the existing path (`../architecture/todo-markers.md`) |
| P3 | Sticky group headings while the list scrolls | Keeps the note name visible on long lists | A second scroll behaviour; `position: sticky` inside the scroller with the header's z band |
| P4 | Undo toast after marking done | A safety net for an accidental click | A toast the view does not own, and `Show done` → reopen already is the undo |
| P5 | Filter by note or by state chip row | Narrow long lists | A filter model and chrome; Search already searches text |
| P6 | Group headings as `.pinned-title` with uppercase | One existing label class | Uppercases a file name, misreporting the path (E/C2) |

---

## 14. Acceptance criteria

| # | Criterion | File | Observable |
|---|---|---|---|
| **AC1** | `todos` is the eleventh view, between `tags` and `outline`, in the client registry and the server's `_ACTIVE_VIEWS`, with `nb-icon-task` and label `Todos`; at 1280 the left rail carries ten icons and `outline` stays right | `static/js/activity.js`, `app.py` | `NB.activity.views()` joins to `explorer,sessions,pinned,bookmarks,recent,search,ai,tabs,tags,todos,outline`; `"todos"` sits between `tags` and `outline` in `_ACTIVE_VIEWS`; `tests/dom/test_dom.js`, `tests/browser/test_mobile_browser.js` |
| **AC2** | One `#todos-view` host ships after `#tags-view`, and the template carries exactly one host per registered id | `templates/_side_panels.html` | `tplIds` matches `views()` one-for-one in `tests/dom/test_dom.js`; `tests/test_app.py` view-host test passes with the new id |
| **AC3** | The header is title `Todos`, the count chip (`.session-total.todos-total`) with `.sr-only` ` open todos`, `#todos-show-done`, `#todos-refresh`, and the collapse control last, with nothing else | `static/js/todos-view.js` | `.panel-title` text `Todos`; `#todos-view .panel-header-actions` children in that order; collapse is `.collapse-btn:last-child`; `tests/dom/test_dom.js` |
| **AC4** | The count is the number of open items (`state === "todo"`), does not change when `Show done` is pressed, is hidden until the first response and on error, and shows `0` when the list is empty | `static/js/todos-view.js` | Count text for a fixture with 2 open + 1 done reads `2` before and after pressing `Show done`; hidden during scanning and on error; `0` on an empty response; `tests/dom/test_dom.js` |
| **AC5** | `Show done` is `aria-pressed`, filters done rows from the cached response with no request, and persists `todosShowDone` | `static/js/todos-view.js`, `static/js/app.js` | `aria-pressed` flips; no extra `GET /api/todos`; a config post carries `todosShowDone: true`; a missing or non-boolean stored value starts false; `tests/dom/test_dom.js` |
| **AC6** | Items are grouped by note with the group order and item order of the response; the heading shows `basename` + ` (parent)` (no parent for a root note), preserves case, and its `title` is the full path | `static/js/todos-view.js` | `notes/hw/pinout.md` → `pinout.md (notes/hw)` with `title="notes/hw/pinout.md"`; `inbox.md` → `inbox.md`; two items in one note under one `<section aria-labelledby>`; `tests/dom/test_dom.js` |
| **AC7** | A row is a checkbox plus an open button; clicking the checkbox posts once to `/api/todos/state` and does **not** open the note; clicking the text opens the note and jumps to the marker | `static/js/todos-view.js` | Checkbox click: one POST, no tab change; text click: the note is open and `NB.viewer.jumpToTodo` is called with `{ line, col, text, occurrence }`; checkbox `aria-label` is `Mark done: {text}` / `Reopen: {text}`; `tests/dom/test_dom.js`, `tests/browser/test_todos_view_browser.js` |
| **AC8** | A done row is checked, muted and struck through, listed only under `Show done`, and its checkbox posts `todo` and returns it to the open list | `static/js/todos-view.js`, `static/css/style.css` | `.todo-row.is-done .todo-open` has `text-decoration: line-through` and `--text-muted`; reopen POSTs `todo`; with Show done off the reopened row is listed again; `tests/dom/test_dom.js`, `tests/browser/test_todos_view_browser.js` |
| **AC9** | Row geometry follows `guidelines.md` §2.1 unchanged: 27 px at 1.0, `3px 6px` padding, `--radius-xs`, hover `--accent-soft`, inset focus ring, one-line ellipsis with `title`; the checkbox is a 16 px box in a 24 × 24 hit | `static/css/style.css` | Measured at 240 / 1.0: row height 27, padding `3px 6px`, radius 4; checkbox box 16, wrapper 24 × 24; hover wash `--accent-soft`; `tests/browser/test_todos_view_browser.js` |
| **AC10** | First load shows `Scanning notes…` in the state block with `role="status"` and the host `aria-busy="true"`; the count is hidden; no spinner | `static/js/todos-view.js` | Before the response resolves: `.todos-empty` holds the text and the role, `.todos-list` is hidden, host `aria-busy="true"`; `tests/dom/test_dom.js` |
| **AC11** | The empty state is one block and a sibling of the scroller: no-marker copy carries the `{{TODO: text}}` hint in `<code>`; all-done with Show done off says `Turn on Show done to see {n} done.`; count `0` | `static/js/todos-view.js` | `.todos-empty` and `.todos-list` are siblings; copy matches §7; the list is `[hidden]`; `tests/dom/test_dom.js` |
| **AC12** | A scan failure shows `role="alert"` with `Couldn’t load todos.` (`--danger`) and a `Retry` button that re-runs the scan without reloading; success then shows the list | `static/js/todos-view.js`, `static/css/style.css` | Role `alert`; Retry click triggers a second `GET /api/todos`; `.todos-empty.is-error` text colour `--danger`; `tests/dom/test_dom.js` |
| **AC13** | `timedOut: true` shows the warn status line `Scan stopped early — the list may be incomplete.` while the items stay listed; it clears when a response is not timed out | `static/js/todos-view.js` | `.todos-status` with `role="status"`, dot `--warn`, exact text; rows still present; `tests/dom/test_dom.js` |
| **AC14** | A 409 or 404 on a state POST triggers an automatic rescan and shows `This list changed on disk — rescanning…`; one rescan only; a vanished marker disappears; no toast | `static/js/todos-view.js` | A 409 fixture causes exactly one follow-up `GET /api/todos`; the status line shows, then clears; `tests/dom/test_dom.js` |
| **AC15** | A reader/viewer role disables every checkbox with the wrapper `title="Read-only: todos can’t be changed."`; rows still open; count/`Show done`/refresh work | `static/js/todos-view.js` | Every `.todo-check` has `disabled` and its label has the title; a row text click still opens the note; `tests/dom/test_dom.js` |
| **AC16** | A note with unsaved edits (`NB.viewer.isDirty(file)` or the active hybrid session with `NB.hybrid.isDirty()`) has its checkboxes disabled with `title="Save or discard edits first."`; saving or discarding re-enables them via `viewer:dirty-changed`; other notes are unaffected | `static/js/todos-view.js` | Dirty fixture: that note's boxes disabled + title, other rows enabled; after the dirty event clears they are enabled; `tests/dom/test_dom.js` |
| **AC17** | While a state POST is in flight the row is `aria-busy="true"` and its checkbox is disabled; a second click posts nothing; failure restores the checkbox and shows `Couldn’t update this todo. Try again.` | `static/js/todos-view.js` | One POST for two rapid clicks; on a 500 the checked state returns and the status line carries the exact text with a `--danger` dot; `tests/dom/test_dom.js` |
| **AC18** | After a mark-done removes the focused row, focus lands on the next row's checkbox, else the previous row's checkbox, else `#todos-show-done`; a rescan leaves focus on a surviving row | `static/js/todos-view.js` | Three fixtures (middle row, last row, only row) assert `document.activeElement`; `tests/dom/test_dom.js` |
| **AC19** | At the 140 px floor the container query clips the count to screen-reader-only, hides the toggle label (glyph shown) and keeps the title, toggle, refresh and collapse without horizontal overflow | `static/css/style.css` | At 140: `.todos-total` clip box 1 px; `.todos-toggle-label` `display: none`; `.todos-toggle-icon` visible; `scrollWidth <= clientWidth`; header fits one line; `tests/browser/test_todos_view_browser.js` |
| **AC20** | On a phone the view is a More row after `Tags`, opens in the drawer, and every target is 44 × 44 (rows, checkbox hit, toggle, refresh, close); a row tap opens the note and closes the drawer; the checkbox tap leaves it open | `static/js/todos-view.js`, `static/css/style.css`, `static/js/activity.js` | `tests/browser/test_mobile_browser.js` |
| **AC21** | Keyboard: Tab order is the header controls then each row's checkbox then its open button; Space toggles a checkbox; Enter/Space opens a row; no roving tabindex and no arrow handler on the list | `static/js/todos-view.js` | `tests/dom/test_dom.js` |
| **AC22** | Refresh reports `aria-busy="true"` while in flight, spins the glyph once, keeps the rows on screen, and does not spin under reduced motion | `static/js/todos-view.js`, `static/css/style.css` | Second click during flight triggers no third request; reduced-motion rule `animation: none`; `tests/dom/test_dom.js` |
| **AC23** | Every token in §10.2 resolves; no token is added; no literal px font-size or colour is introduced | `static/css/style.css` | The token/contrast checks and the typography ratchet pass with the new rules |
| **AC24** | The mockup is self-contained | `docs/ui/todos-view-mockup.html` | Opens offline, dark and light, zero network requests, zero console errors |
| **AC25** | The new script is registered in the template, the cache and the harness | `templates/index.html`, `static/sw.js`, `tests/dom/test_dom.js` | `todos-view.js` in `PRECACHE` (cache bumped); the DOM harness loads it after `tags-view.js`; the fixture ships a `#todos-view` host |

### 14.1 Shipped assertions this change must update

Every list of visible views gains `todos` before `outline`; every phone rail/More list gains
`todos` after `tags`; the view count goes from ten to eleven.

| Test | Asserts | Change |
|---|---|---|
| `tests/dom/test_dom.js:30137-30141` | Settings lists ten activity rows in order | eleven; string gains `,todos` before `,outline` |
| `tests/dom/test_dom.js:30174-30176` | moving Outline left is announced `Outline moved to the left rail, position 10 of 10.` | `position 11 of 11.` |
| `tests/dom/test_dom.js:36655-36657`, `:36682-36689` | Hide removes Explorer from the bar; Unhide restores the bar string and the left-rail icon count | `,todos` after `,tags`; icon count 9 → 10 |
| `tests/dom/test_dom.js:36728-36730`, `:36733-36735`, `:36796-36797` | `barItems()` strings for the unnamed-follow-prefix, empty-order and drag cases | `,todos` before `,outline` |
| `tests/dom/test_dom.js:36798-36801` | a drag is announced `Explorer moved to position 3 of 9 on the left rail.` | `position 3 of 10` |
| `tests/dom/test_dom.js:47868-47872` | `views()` lists the ten ids in registration order | eleven ids, `todos` before `outline` |
| `tests/dom/test_dom.js:54163-54172`, `:54376-54379` | phone Rail panel holds the settings list; eight visible rows in order | nine rows; `,todos` after `,tags` |
| `tests/dom/test_dom.js:54385-54391`, `:54401-54404` | divider follows the fifth visible row; `railList().children.length === 9`; restore string | `children.length === 10`; restore string gains `,todos` after `tags` |
| `tests/dom/test_dom.js:54394-54399` | hiding `search,tabs,tags` leaves five visible rows (six with `todos`) and no divider | hide `todos` too (or rework the case); hidden list becomes `search,tabs,tags,todos` |
| `tests/dom/test_dom.js:54534-54540` | `offRailViews()` after a Show | `search,tabs,tags,todos` |
| `tests/dom/test_dom.js:55042-55047` | the demo-view registration and off-rail list | `search,tabs,tags,todos,demo` |
| `tests/dom/test_dom.js:55058-55066` | the More sheet row labels | `Search|Tabs|Tags|Todos|Demo|Settings` |
| `tests/dom/test_dom.js:55101-55107` | reordered bar's first five and off-rail list | off-rail gains `todos` (`demo,pinned,tabs,tags,todos`) |
| `tests/browser/test_mobile_browser.js:274-275`, `:282-283` | desktop left rail string `…,tabs,tags` and `railViews === 9` | gains `,todos`; `10` |
| `tests/browser/test_mobile_browser.js:1938-1950` | phone Settings rail rows / divider string | add `todos` after `tags` |
| `tests/browser/test_mobile_browser.js:2727-2728`, `:2756-2757` | desktop order list "ten rows"; moving Search announces `position 1 of 9 on the left rail.` | eleven rows; `position 1 of 10` |
| `tests/browser/test_mobile_browser.js:2702-2703`, `:2801-2802` | `setSidebarOrder([...])` fixtures | add `"todos"` before `"outline"` |

These change with no edit, because they read the registry: `tests/dom/test_dom.js:30145` onward
(side-control assertions) and `tests/test_app.py` `test_view_sides_match_activity_registry`
(`app.py` and `activity.js` must agree). The phone five-slot rail is unchanged
(`tests/dom/test_dom.js:55026-55031`).

---

## 15. What not to build

- No delete control, no per-row remove, no bulk clear. Setting `done` is the only removal-from-list
  action; the marker stays in the note, and removing the marker text in the note is the way to
  remove it.
- No create or edit control in the view: no input, no composer, no "New todo" button, no editor for
  the item text. The marker lives in a note.
- No separate endpoint or call for done items: done rows come from the same `GET /api/todos`
  response.
- No client-side marker parsing and no file write. One `GET` and the one state `POST`.
- No second status/semantic colour, no custom checkbox, no icon font, no second list style.
- No toast, no modal, no undo snackbar.
- No grouping toggle, no sort control, no note filter, no text search, no paging, no virtual list:
  the response is the list and the scroller is the overflow.
- No drag reorder, no context menu, no row menu: a row has exactly two controls.
- No `role="tree"`, no `role="listbox"`, no roving tabindex, no arrow-key cursor.
- No separate phone list, no phone-only behaviour beyond the 44 px targets and the drawer close; no
  editing from the view on any shell.
- No changes to the marker syntax, the response shape, the 409/404 rescan rule, or the jump target —
  all `../architecture/todo-markers.md`.
- No header count of done items, no per-note counts (P1), no sticky headings (P3).

---

## 16. Decisions and conflicts with upstream documents

Places where two rules met and this document picked one.

| # | Where | What the sources say | What this document does |
|---|---|---|---|
| C1 | Row hover | `guidelines.md` §2.1 says `--accent-soft` and calls the row one click target; `controls.md` §2.16 gives list rows `--surface-raised` (the Sessions view); the shipped Tabs and Tags rows use `--accent-soft` (`style.css:11809`, `:11977`) | `guidelines.md` §2.1 wins: `--accent-soft`. The guideline is the rulebook and the two shipped list views that carry the same row box agree |
| C2 | Group heading | The only existing section labels in a side panel are `.pinned-title` (`style.css:3867-3872`, uppercase `.72rem`) and the phone More sheet's group label (uppercase, `--text-xs` 600); Search has no group header and renders the file line as `.sp-file` + `.sp-dir`; Tabs and Tags have no groups | A new `h3.todo-group-head` takes the label role (`--text-xs`, 600, `--text-muted`, `--lh-tight`) with the parent text at 400 and parentheses, reuses `.pinned-header`'s padding rhythm, and **preserves case** because the string is a file name. Uppercasing would misreport the path; the `title` always holds the exact path |
| C3 | Row height | `guidelines.md` §2.1: line box + 6 = 27 at 1.0. `tags-view.md` E1 / `tabs-view.md` E2 ship 30 on `.tab-item` | 27. This row is not `.tab-item`: it has no mark, count, chevron or close column, so it takes the contract's own height. The 24 px checkbox hit is centred inside 27 by a negative block margin, so the hit floor is met without growing the row |
| C4 | Container query | `foundations.md` §8.2 rule 3 says "no new container-query layout may be added while the shells are viewport-driven" and counts three; Sessions (`style.css:11660`) and Tabs (`:11916`) already ship container queries for the 140 px floor, and the panel width is a CSS variable no media query can see | Follow the shipped Tabs precedent: `#todos-view` is `container-type: inline-size` and one `@container (max-width: 199px)` rule hides the count and the toggle label. `foundations.md` §8.2 rule 3 is the line that should catch up |
| C5 | Count class | `.session-total` is the shipped box (`style.css:11440-11455`); `side-panel-views.md` §1.2 / §9.3 draw a `.panel-count` class that does not ship in `style.css`; `tabs-view.md` §3 reuses `.session-total` verbatim with `.tabs-total` as the hook (`style.css:11753-11755`) | Use the shipped `.session-total` with `.todos-total` as the view hook, the Tabs precedent; no new count component is added |
| C6 | The group header's second line shape | The brief says "basename + parent folder as the secondary part"; Search renders the parent as `" (" + dir + ")"` in muted text (`search-view.md` §4.3) | Use the Search line verbatim: `pinout.md (hardware)`, parent omitted for a root note, full path in `title` |
| C7 | `Show done` toggle label at 140 px and on phone | No header text toggle exists to copy; the Search `Advanced` disclosure is a 24 px text button (`search-view.md` §3.5); icon buttons are 24/44 | A 24 high ghost text button at wide widths; at ≤199 px container and on the phone the label hides and `#nb-icon-check` shows with `aria-label="Show done"` — the same button, one name, pressed face `--accent-soft` + `--text-primary` (text) / `--accent` (icon) |
| C8 | More sheet rows | `mobile-more-sheet.md` §1.3 says the default `Views` group holds `Search`, `Tabs` and `Tags` | Four rows once `todos` registers after `tags`. That document's default-order sentence gains `Todos`; the rules themselves are unchanged |
| C9 | Reading the `state` endpoint | The brief names `POST /api/todos/state`; the request body and 409/404 handling live in the architecture document, which is written beside this one | This doc specifies only what the view sends it conceptually (the item identity and the target state), what it does on 409/404 (one rescan + status line), and the click/disabled rules. It names no payload field of its own |
