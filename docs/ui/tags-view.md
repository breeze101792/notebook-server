# Tags view — the tag manager

Status: Current spec — shipped (new view).

Reference mockup: [`tags-view-mockup.html`](tags-view-mockup.html) — dark and light boards: three
tags with one expanded, the row menu, the twelve-swatch step, the empty state, read-only, the 140 px
floor, 24 tags, and the 390 phone drawer.

**Normative source.** This document owns the `tags` activity view: host, header, rows, the expanded
notes list, the row menu, the create flow, states, keyboard and ARIA, and the phone use of the same
view. The tag model — the two maps, the caps, the merge and the maintenance hooks — is
[`../architecture/tab-tags.md`](../architecture/tab-tags.md) and `static/js/tags.js`; the tab mark
and the `Tag ▸` tab menu are [`tab-bar.md`](tab-bar.md) §5.5; the frame is
[`shell-frame.md`](shell-frame.md); the shared view conventions are
[`side-panel-views.md`](side-panel-views.md); the row contract is [`guidelines.md`](guidelines.md)
§2.1. This view adds no tag model, no colour and no second mark. Every claim cites `file:line`.

**Prerequisite.** Three things, all outside this document:

| # | Item | Owner |
|---|---|---|
| 1 | `#nb-icon-tag` in the sprite, 16-box, 1.5 stroke, `currentColor` (`foundations.md` §9.1) | `templates/index.html` sprite (`:51-109`), same change as this view |
| 2 | `NB.tags.renameTag(old, new) -> { ok, code, name }` — one atomic mutation: the `tagColors` key is rewritten **in place** (position and colour kept) and every `tagTags` value matching the old name is retargeted; a case-only change rewrites the stored spelling; the same name is an `ok` no-op; a case-insensitive collision is `name_taken`; an unknown tag is `missing_tag`; `TAG_STATE_MAX` applies | [`../architecture/tab-tags.md`](../architecture/tab-tags.md) §3 |
| 3 | `NB.tags.entries(known) -> [{ name, color, paths }]` — every defined tag in `tagColors`' stored order, every path the predicate rejects dropped, `paths` in `tabTags`' stored order | [`../architecture/tab-tags.md`](../architecture/tab-tags.md) §3 |

Neither method exists yet: `NB.tags` exposes `colorOf, tagOf, colorIds, create, setColor, assign,
clear, deleteTag, get, set, prune, rekey` (`tags.js:324-328`), and a stored spelling is "never
rewritten by a later lookup" (`tags.js:69-78`), so a case-only change has no path at all today. Both
methods land with this view; the view consumes them and implements neither.

---

## 1. Why this view exists

The tag feature shipped with one surface: the tab's `Tag ▸` menu (`tabs.js:1704-1833`). It can
create, re-colour and delete, and nothing else. Four jobs have no door:

| Job | Today | With this view |
|---|---|---|
| Rename a tag | no path anywhere; `create()` reuses the stored spelling (`tags.js:137`) and `setColor()` touches colour only (`tags.js:156-171`) | `Rename…` in the row menu, through `NB.tags.renameTag` |
| See what tags exist | only inside the `Tag ▸` flyout, which exists only while a file tab's menu is open (`tabs.js:1806-1815`) | one row per tag, always |
| See how many notes carry a tag | nowhere; the flyout lists names only | the count, per row |
| Delete a tag no note carries | only through `Delete tag ▸`, a second flyout inside the tab menu (`tabs.js:1742-1752`) | `Delete` on the tag's own row |

The fifth job is the one the other four make possible: a tag with **zero** notes is a first-class
row, because it is the one a delete has to reach. A manager that hides what it manages is not a
manager.

---

## 2. Placement

| Thing | Rule | Source |
|---|---|---|
| Activity view | `tags`; one rail entry on both shells — an icon on desktop, a More row on the phone — placed by the saved bar order | `activity.js:152-158` (saved order), `:241-252` (the rail slice); [`activity-bar-order.md`](activity-bar-order.md) §1 |
| Registration | between `tabs` and `outline`, so with an empty `sidebarOrder` it is the tenth view and the ninth left-rail icon | `activity.js:1972`, `:1977-1983` |
| Server view set | `tags` joins `_ACTIVE_VIEWS` in the same slot, so `activeViewLeft/Right`, `sidebarSide`, the saved bar order and the hidden-view list all accept it; an older build ignores an unknown id, so there is no migration | `app.py:1430-1431`, `:1644-1669`; `tab-tags.md` §7.1 |
| Host | `#tags-view`, a `.side-panel-view`, ships empty **after `#tabs-view`**, so the template's `data-view` order matches the registration order (a shipped test asserts equality) | `templates/_side_panels.html:47-48`; `tests/dom/test_dom.js:40907-40911` |
| Build at load | `tags-view.js` builds the header and list at load, the `bookmarks.js:53-88` pattern: the host stays in the DOM and `[hidden]` swaps visibility only, so expansion and scroll survive every view switch | `bookmarks.js:53-88`; `side-panel-views.md` §1.1 |
| Scope | every defined tag in `tagColors`, in stored order, with the assignments the tree still knows — one `NB.tags.entries(known)` read per render | §5 |
| Header count | none (§3) | — |
| Phone | not in the default six; a **More** row in the sheet's `Views` group, and the view opens in the drawer | `mobile-more-sheet.md` §1.2; `activity.js:1972` |

With the default order the phone's rail slots are Explorer, Sessions, Pinned, Bookmarks and Recent, so
`tags` slices past slot 5 into the More sheet — exactly as `tabs` does
(`mobile-more-sheet.md` §1.2). No migration writes a default slot: a user with a saved bar order
sees Tags appended after the named entries, like every view added later.

The view is one list of tags for the current workspace. It is not a second tab list, and it does not
know which note is open.

---

## 3. Header

| Part | Value | Source |
|---|---|---|
| Header | `.panel-header`, 34 px, `padding: 0 var(--space-3)`, gap `--space-2` | `style.css:609-625`; `shell-frame.md` §4.2 |
| Title | `Tags`, `.panel-title`: `--text-xs`, 400, `--tracking-label`, uppercase, `--text-muted` | `style.css:626-635` |
| Count | **none** — the list is capped at 24 (`tags.js:20`) and every row states its own count; a tag total answers nothing the rows do not | E7 |
| `+` | `New tag`, 24 × 24, `--control-h-sm`, `--text-muted`; glyph `#nb-icon-plus`; hover `--accent-soft` + `--text-primary` | `sessions.js:164-172` |
| Collapse | `makeCollapseBtn("tags")`, the frame's control | `bookmarks.js:78-80` |

```
#tags-view                                   .side-panel-view
├── .panel-header                     34 px
│   ├── .panel-title            "Tags"
│   └── .panel-header-actions
│       ├── #tags-add              24, "+"
│       └── .collapse-btn          24
├── .tags-list                       the scroller (§4)
└── .tags-empty                      sibling of the scroller, role="status" (§7)
```

**`+` states.**

| State | Treatment |
|---|---|
| Default | enabled; `title` and `aria-label` `New tag` |
| 24 tags | **stays enabled.** `tags.js` refuses and emits its `tag_full` notice (`tags.js:140-143`), and the notice is what explains the refusal — the shipped rule for the same cap in the tab menu (`tab-bar.md` §5.5.1, "No cap is re-stated here") |
| Read-only role | **hidden**, not disabled (§8.2) |
| No `NB.tags` (stale cache) | hidden; the empty state shows (§7) |

The view adds no second cap constant: `TAG_MAX_COUNT` is `tags.js`'s (`tags.js:20`) and stays there.

---

## 4. Rows

One row is one tag. A row is a wrapper plus one button; a button cannot contain the menu control.

### 4.1 Anatomy

```
.tag-group[data-tag="finance"]
├── .tab-item-wrap                      layout only (gap --space-hair)
│   ├── button.tab-item.tag-row         data-tag-color, aria-expanded, aria-controls
│   │   ├── span.tab-item-tag           the 8 px swatch, aria-hidden
│   │   ├── span.tab-item-name          "finance", title = the name
│   │   ├── span.tag-count              "3" + .sr-only " notes"
│   │   └── span.tag-chevron            #nb-icon-chevron-right, aria-hidden
│   └── button.tag-more                 "⋯", phone only (§9)
└── ul.tag-notes[id="tag-notes-0"]      hidden while collapsed (§5)
```

**The rows come from the model, filtered once.** One `NB.tags.entries(known)` read per render gives
every tag, its colour and its tree-known paths; the count and the expanded list are both read from
that array (§5), so a count always matches its list.

The wrapper is `.tab-item-wrap` and the row is `.tab-item`, both shipped
(`style.css:10318-10354`): the tag row **is** the Tabs view's row with the mark column in its
leading slot and the pin, state and close columns absent. No box is re-declared, so the two lists
cannot drift (the reason `guidelines.md` §2.1 exists).

### 4.2 Geometry — every value reused

| Property | Value | Token / source |
|---|---|---|
| Row height | 30 at 1.0 | `--control-h-md`; `style.css:10342`; E1 |
| Row padding | `3px 6px 3px 10px` | `style.css:10343`, reused unchanged; E2 |
| Row radius | 4 | `--radius-xs`; `style.css:10346`; `guidelines.md` §2.1 |
| Row type | `--text-body` / `--lh-normal`, 400 | `style.css:10349-10350` |
| Wrapper gap | 2 | `--space-hair`; `style.css:10322` |
| Swatch | 8 × 8, `--radius-circle`, `background: var(--tag-color)`, `margin-right: --space-hair` | `.tab-item-tag`, `style.css:10375-10382` |
| Swatch-to-name gap | 8 = the swatch's `margin-right: var(--space-2)`. The bookmark row's rhythm is the reason: a 16 px icon column plus its 4 px gap leaves an 8 px glyph 8 px from the name (`style.css:3575`, `:3588`) | `guidelines.md` §2.1 "icon to name" |
| Name | flexes, one line, ellipsis, `title` = the full name | `.tab-item-name`, `style.css:10427` |
| Count | the tag's tree-known note count (`paths.length`, §5): `flex: 0 0 auto`, `--text-sm`, `--text-muted`, `font-variant-numeric: tabular-nums`, `min-width: 2ch`, right-aligned | `guidelines.md` §2.1 trailing meta; E3 |
| Chevron | 14 × 14 box, `--icon-sm`, `--text-muted` | §4.4; E4 |
| List | `flex: 1 1 auto`, column, gap `--space-hair`, `padding: 6px 6px 10px`, `margin-right: var(--space-2)`, `overflow-y: auto`, `scrollbar-gutter: stable` | `.tabs-list`, `style.css:10304-10315` |

The name's left edge is 32 px from the view's inner edge: list padding 6 + row padding-left 10 +
swatch 8 + its 8 px gap. Nothing here is a new number — the row box, the swatch and the gap are the
shipped ones (the gap is the bookmark row's rhythm, not a literal).

`--tag-color` is inherited from the row's `data-tag-color` (`foundations.md` §3.7), so one attribute
paints one row and the swatch never carries state of its own. That is the same mechanism the strip
and the Tabs view use (`tab-tags.md` §7; `tabs-view.js:296`).

### 4.3 Row states

| State | Face | Name | Swatch | Count | Chevron |
|---|---|---|---|---|---|
| Rest | transparent | `--text-primary` | the tag's colour | `--text-muted` | `--text-muted`, right |
| Hover | `--accent-soft` | unchanged | unchanged | unchanged | unchanged |
| Focus-visible | — | — | — | — | ring at `--focus-offset-inset` (`--focus-ring`) |
| Expanded | unchanged | unchanged | unchanged | unchanged | rotated 90° (`--dur-1 var(--ease-out)`) |
| Zero notes | unchanged | unchanged | unchanged | `0` | present; the row still expands |
| Long name | … | ellipsis, `title` = the full name | — | — | — |
| Read-only | unchanged | unchanged | unchanged | unchanged | unchanged — the row still expands (§8.2) |
| A note deleted outside the app | unchanged | unchanged | unchanged | drops by one on the next `tree:refreshed` render | unchanged — the row stays while the tag does |

**Expanded changes no face.** The list below the row is the signal; a wash here would read as
"selected", and a tag is never selected. There is no `aria-current` on a tag row: nothing is
current.

### 4.4 The chevron

`#nb-icon-chevron-right` in a 14 px box, `aria-hidden="true"`, `--text-muted`, rotated 90° with
`transform` and `transition: transform var(--dur-1) var(--ease-out)` while
`[aria-expanded="true"]`; no transition under `prefers-reduced-motion` (`foundations.md` §7.3).
It is present on every row, so it reserves no column (`guidelines.md` §2.1) and a row's name edge
never moves.

A row that expands with no visible control is a row nobody expands. The glyph is the door; the whole
row is the hit area.

---

## 5. The expanded notes list

| Rule | Value |
|---|---|
| Element | `<ul class="tag-notes" id="tag-notes-{i}">`, one per row, always in the DOM, `hidden` while collapsed |
| Contents | the tag's `paths` from `NB.tags.entries(known)`: one `<li>` per path, each a `<button class="tab-item tag-note">` whose text is the **base name**, `title` = the full path (`bookmarks.js:183-187`) |
| Known paths only | `known(path)` is true when the path is in the current tree. A note deleted outside the app is not listed and not counted from the next render on, and `§` ids never reach `tabTags` (`tags.js:261`), so the predicate needs no special case. The reference walk is `app.js:2064-2070`; it is module-local, so `tags-view.js` carries its own six-line copy rather than importing it |
| An unloaded tree | an empty tree means "not loaded": the view passes a predicate that accepts everything, so a boot with no tree yet lists and counts every stored path instead of emptying every row (`tab-tags.md` §3, the boot-prune rule at `app.js:1975-1978`) |
| Order | base name, case-insensitive, ties by full path — a **view** sort over the array `entries()` returned. Nothing sorts the maps, so the stored order `stateKey` depends on never moves (`tab-tags.md` §3, `app.js:1030`) |
| Indent | `padding: 0 0 var(--space-1) calc(var(--space-2) + var(--space-1))` — 12 px, the swatch column plus its two gaps, so a note's name lands on the tag name's left edge (28 px) |
| Note row box | `.tab-item`: 30 px, `--radius-xs`, `--text-body`/`--lh-normal`, no swatch, no count |
| Note hover | `--accent-soft` (the sidebar hover wash) |
| Note current | the open note's row carries `aria-current="true"` and inherits `.tab-item[aria-current="true"]`: `--accent-soft` face plus the 2 px `--accent` marker bar (`style.css:11337-11346`); updated live on `file:open` / `tabs:changed` |
| Zero notes | one non-interactive line, `No notes carry this tag.`, `--text-sm`, `--text-muted`, italic, at the note indent |
| Activation | `NB.tabs.open(path)` (`tabs.js:2275`); on a phone, `NB.mobile.closeDrawer()` after it resolves (`sessions.js:843` pattern, `mobile.js:1473`) |
| A path that no longer exists | never listed and never counted (§4.3). The map keeps the entry until the boot prune (`tab-tags.md` §6, D5); this view only filters it out, and writes nothing |

**One expansion at a time.** `expandedName` is one string in the view module. Expanding a second tag
collapses the first; expanding the open one collapses it. Reason: 24 tags × up to 500 assignments
(`tags.js:21`) is an unbounded list in one scroller, and a manager is read by scanning tags, not by
reading every note at once. The state is session state, never stored: it survives a view switch (the
host stays mounted, `side-panel-views.md` §1.1) and resets on reload.

The expansion is keyed by the tag's stored **name**. A rename performed in this view updates the key
to the returned spelling, so the list stays open; a rename or delete that arrives from elsewhere
leaves a key that no longer matches, and nothing is expanded.

`hidden` needs its own rule, because `display: flex` would beat the attribute: `.tag-notes[hidden] { display: none }`, the `.tabs-list[hidden]` precedent (`style.css:10316`).

---

## 6. Menus and the create flow

`NB.menu` owns the menu box, clamping, `Esc`, the arrow walk and focus return
(`menu.js:184-209`); this document owns the item lists.

### 6.1 The row menu

`Rename…` · `Colour ▸` · — · `Delete`

| Item | Enabled when | Behaviour |
|---|---|---|
| `Rename…` | admin | `prompt("Rename tag:", name)` — the current name pre-filled, so a case-only change is one edit. Cancelled or blank ends the flow. The pick calls `NB.tags.renameTag(name, typed)`; every refusal is the module's (§6.2, §6.5) |
| `Colour ▸` | admin | the colour flyout (§6.3): `NB.tags.colorIds()` order, `{ label, swatch: spec, handler: setColor(name, spec) }`, `kbd: "Current"` on the stored colour, then a separator and `Custom…`, which reopens the dialog ([`tag-colours.md`](tag-colours.md) §4.2) |
| `Delete` | admin | `NB.tags.deleteTag(name)` — the definition **and every assignment** (`tags.js:210-220`). No confirm: the pick is the confirmation, the shipped rule for `Delete tag ▸` (`tab-bar.md` §5.5.1). There is no undo |

The menu is unnamed by default in Sessions; here it carries `label: "{name} actions"`, the same
string as the kebab's own name, so the two read as one control (`menu.js:60-64`).

**No confirm, and the cost stated.** Deleting `finance` untags its 3 notes. The row states that
number before the menu is opened; the danger colour marks the action; nothing else does.

No `Open`, no `Copy`, no `New tag…`, no "clear from all notes", no bulk: the row is one tag, and
every other tag action belongs to a note's `Tag ▸` menu (`tab-tags.md` §7).

### 6.2 Rename

**Amended by [`tag-dialog.md`](tag-dialog.md).** `Rename…` opens `#tag-dialog` in edit mode with
the name and the current colour. The name is edited in a text field, not `prompt()`; the saved
mode calls `renameTag` and then `setColor` when the colour changed. The case table below is the
model's behaviour, unchanged.

| Case | Result |
|---|---|
| New name, no collision | the definition keeps its stored position and its colour; every `tabTags` value that carried the old name is retargeted, so no assignment is added, dropped or re-pointed; the state holds the same number of assignments before and after |
| Same name, different case | allowed; the stored spelling is rewritten (`Finance` → `finance`); the definition keeps its position |
| Identical spelling | `ok` no-op; no write, so `stateKey` does not move (`app.js:1030`) |
| Collides case-insensitively with another tag | `name_taken`, notice `That tag already exists.`; nothing changes |
| The tag no longer exists (a peer deleted it) | `missing_tag`, a notice, nothing written; the row is gone on the next render |
| A name that grows the state past `TAG_STATE_MAX` | `state_full`, a notice, nothing changes; a rename that shrinks the state still succeeds |
| Longer than 24 | truncated by the module before the comparison (`tags.js:80-82`), never rejected |
| Blank, or cancelled | the view ends the flow before the call: nothing happens |
| Read-only | `Rename…` is disabled with its title, and the module answers `read_only` |

One call, one `tags:changed`, one debounced write (`tab-tags.md` §3, §7.1). The view composes no
refusal copy: the module owns every message (§6.5).

### 6.3 The colour step

The second half of the create flow, and the `Colour ▸` flyout. Ten rows, `NB.tags.colorIds()` order,
each `{ label, swatch: "<id>" }`:

| Row | `label` | `swatch` |
|---|---|---|
| 1 | `Red` | `red` |
| 2 | `Orange` | `orange` |
| 3 | `Amber` | `amber` |
| 4 | `Yellow` | `yellow` |
| 5 | `Green` | `green` |
| 6 | `Teal` | `teal` |
| 7 | `Blue` | `blue` |
| 8 | `Indigo` | `indigo` |
| 9 | `Purple` | `purple` |
| 10 | `Pink` | `pink` |
| 11 | `Brown` | `brown` |
| 12 | `Slate` | `slate` |

Labels are the id's capitalised spelling (`tabs.js:1717-1719`); the swatch is the shared
`menu-swatch` dot (`menu.js:211-219`; `style.css:3672-3680`), painted from `specOf(name)`. A separator
and one `Custom…` row follow the twelve, which reopens the dialog; a custom tag marks that row
`Current`, not a standard one ([`tag-colours.md`](tag-colours.md) §4.2). No thirteenth id, no free hex
in `tagColors` (`tab-tags.md` D4, §10).

**The step has no visible heading.** `NB.menu`'s `label` is the menu's `aria-label`, not a painted
title (`menu.js:60-64`), so the step is twelve rows under a name the screen reader hears and the eye
does not. That is the shipped behaviour of the same step in the tab menu (`tabs.js:1779`) and is not
changed here; P4 records what a heading would cost.

### 6.4 `+` — create

**Amended by [`tag-dialog.md`](tag-dialog.md).** `+` opens `#tag-dialog` in create mode. The
name and the colour are one form; a colliding name is refused inline with `That tag already
exists.` and the colour stays as chosen. On save the view calls `NB.tags.create(name, colour)` with
no assignment — a definition, not an assignment. The table below records the retired two-step
flow and its rules; the cap and budget outcomes are unchanged.

| Step | What happens |
|---|---|
| 1. Name | `prompt()` with the shipped string `New tag name:` (`tabs.js:1712`). Cancelled or blank ends the flow |
| 2. Collision | a name that matches an existing tag, in any case, ends the flow here: `name_taken`, notice `That tag already exists.`, and **no colour step opens**. There is no note to apply the existing tag to, so reuse is not an outcome on this surface (`tab-tags.md` §7.1; the `Tag ▸` reuse rule at `tabs.js:1762-1767` is unchanged) |
| 3. Colour | `NB.menu.open` anchored to the `+`'s rect's bottom-left, `label: 'Colour for "<name>"'`, `focusFirst: true`, the twelve rows of §6.3 |
| 4. Create | `NB.tags.create(name, id)`. No `assign`: the view makes a **definition**, not an assignment, so the tag exists with zero notes until a note is tagged from its `Tag ▸` menu |
| Cap or budget | the create is where the cap lands: at 24 definitions the pick is refused `tag_full` (`tags.js:140-143`), and a pick that would pass `TAG_STATE_MAX` is refused `state_full` (`tags.js:145-149`); the `+` stays enabled (§3) so the notice is what explains the refusal |

Anchor and menu geometry are `NB.menu`'s (`menu.js:53-57`). There is no modal, no dialog and no
inline field (`tab-tags.md` §10).

### 6.5 Refusals — codes, messages, and who shows them

The view has no copy of its own for a refusal. `NB.tags` emits `tags:notice` with the message, and
`tabs.js:2433` shows it through `NB.app.notify`; this view does not subscribe (§10.3), so one refusal
is one toast.

| Code | Message | Raised by |
|---|---|---|
| `name_taken` | `That tag already exists.` | the `+` collision (§6.4) and `renameTag` (§6.2) |
| `missing_tag` | the module's own; the view never composes it | `renameTag` or `deleteTag` on a tag a peer already deleted (`tab-tags.md` §3, §8) |
| `tag_full` | `24 tags is the limit. Delete one first.` (`tags.js:26-27`) | `create` at the cap |
| `state_full` | `Tags are at their 12 KiB limit. Delete one first.` (`tags.js:30-31`) | `create`, `renameTag`, `setColor` |
| `read_only` | `Read-only: tags can’t be changed.` (`tags.js:32`) | every mutation, behind the disabled rows (§8.2) |

---

## 7. Empty, loading, failure

| State | What shows |
|---|---|
| Empty, admin | `.tags-empty` below the header: `No tags yet. Create one with +.` |
| Empty, read-only | `No tags yet.` — the empty state never names a control that is not on screen |
| Empty, no `NB.tags` | `No tags yet.` |
| Loading | none. The view reads `NB.tags` and renders synchronously (`tags.js:121-125`); it fetches nothing |
| Load failure | none, for the same reason. A failed **write** is app-level feedback and is out of scope |
| Expanded, zero notes | `No notes carry this tag.` at the note indent (§5) |

Geometry: `padding: var(--space-6) var(--space-4)`, maximum measure `calc(60 * var(--space-2))`,
`--text-ui`, `--text-muted`, no italics — the `side-panel-views.md` §1.5 block, with
`.tags-empty` as this view's hook (`.bookmarks-empty`'s role, `style.css:3561-3566`).

The block is a **sibling of the scroller**, not a child of it, and `role="status"`
(`side-panel-views.md` §1.5): a status is not a permitted child of a list. The scroller is `[hidden]`
while the block shows, with `.tags-list[hidden] { display: none }`.

---

## 8. Keyboard, ARIA and read-only

### 8.1 Keyboard and ARIA

The panel is a list of tags, not a tree and not a tab widget. Every row is a native button in DOM
order — no roving tabindex, no arrow keys, the Bookmarks and Tabs-view rule
(`side-panel-views.md` §4.5; `tabs-view.md` §7).

| Where | Key | Action |
|---|---|---|
| Header | `Tab` | `+` → collapse → the first row |
| Row | `Enter` / `Space` | toggle this tag's notes list (native button) |
| Row | `Tab` | next row, then that row's notes if expanded, in DOM order |
| Note | `Enter` / `Space` | open the note (native button) |
| Any row | `Shift+F10` / Menu | open the row menu at the row's rect; `Esc` returns focus to the row |
| Row menu | `Up` / `Down`, `Home` / `End`, `Esc` | `NB.menu`'s own walk and close (`menu.js`) |

| Element | Attributes |
|---|---|
| Row button | `aria-expanded="true" \| "false"`; `aria-controls="tag-notes-{i}"`; `aria-haspopup="menu"` on desktop, where the right-click menu hangs off the row (§6.1) |
| Row accessible name | the tag name plus the count, from the row's own text: `finance 3 notes` — the swatch and the chevron are `aria-hidden="true"`, so no colour is announced |
| Notes list | `<ul>` — real list semantics, `id="tag-notes-{i}"`, present but `hidden` while collapsed |
| Note button | `title` = the full path; the base name is the visible and the accessible name (`bookmarks.js:183-187`) |
| `+` | `title` and `aria-label` `New tag` |
| Kebab | `title` and `aria-label` `{name} actions`, `aria-haspopup="menu"`, `aria-expanded` while its menu is open; phone only (§9) |
| List | `tabindex="-1"`, `aria-label="Tags"` — the focus fallback of the chain above, never a Tab stop |

Column ids are index-based (`tag-notes-0`), re-emitted with every render; `recent-option-{i}` sets the
precedent (`side-panel-views.md` §5.4).

**Re-render and focus.** `tags:changed` fires for every change, including a peer's
(`tags.js:92-95`). A re-render records a restore target **only while `document.activeElement` is
inside the view**, and restores that control by tag name plus kind — `row`, `more`, or the note's
path (`sessions.js:440-459`). With focus elsewhere it re-renders silently (`tabs-view.md` §7).

**When the control is gone.** A peer can delete the tag whose row holds focus, including the expanded
one. The restore target then no longer exists, and focus moves in this order:

1. the **next** row in stored order;
2. else the **previous** row;
3. else the header `+`, when it is present — an admin on a page whose tag list has just emptied;
4. else the **list container**, which is `tabindex="-1"` and named `Tags` so the fallback is not a
   focus drop to `<body>`.

Steps 1 and 2 are the announce-on-close shape (`tabs-view.md` §7); steps 3 and 4 exist because this
list can lose its last row, which a tab list cannot. On a read-only page the `+` is absent and the
chain lands on the container.

`requirements/features/tab-tags.md` §4.19 names the **collapse control** as the third fallback. This
document takes the `+` and then the container instead: after the last tag has gone, focus belongs on
the control that makes the next tag, not on the one that closes the panel. The requirements row is
the one that should follow; see §16.

### 8.2 Read-only

The gate is `NB.pageRole() !== "admin"`, the shipped role check
(`tabs.js:1828-1831`; `tags.js:61-63`). A viewer:

| Part | State |
|---|---|
| `+` | **hidden** (a disabled `+` would advertise a create that cannot happen) |
| Row | enabled; expands and collapses |
| Note button | enabled; opens the note |
| Row menu | opens; `Rename…`, `Colour ▸` and `Delete` are `disabled` with `title: "Read-only: tags can’t be changed."` (`tags.js:32`, the same string the tab menu uses) |

The menu still opens so the reason is reachable: on this surface the menu is the row's only command
path, so hiding it would hide the explanation too. `tags.js` refuses every mutation in that state as
the backstop (`tags.js:135`, `:158`, `:175`, `:211`).

---

## 9. Phone

The view is hosted in the drawer (`mobile-shell.md` §4). Nothing is built twice.

**The split is the rule.** On a phone the tab strip and the Tabs-view row menu omit every tag action
(`tabs.js:1803`; `tab-tags.md` §7, §8) — a note cannot be tagged there. The Tags view is the one
exception: it is reachable from the More sheet and it **creates, renames, re-colours and deletes**
tags, because managing the set needs no `contextmenu` and no per-note gesture
(`tab-tags.md` §7.1, §8). So the phone can manage the tag set while no note's tag can be changed.
That is deliberate, not a gap: the set is a workspace-shaped object, a note's tag is a note-shaped
one.

| Part | Rule |
|---|---|
| Rail | not in the default six; a More row (`mobile-more-sheet.md` §1.2) |
| Header | the drawer header, 52 high, a 44 px close (`mobile-shell.md` §4); the `+` is present and 44 × 44 — the create path is live here (§6.4) |
| Rows | 44 high (`--m-hit`), `padding: 0 var(--space-2) 0 var(--space-3)`; the note rows 44 too |
| Swatch | keeps its 8 px: it is a mark, not a target, so `--m-hit` does not apply |
| Expand | a tap on the row toggles; the drawer stays open |
| Row menu | a `⋯` control, 44 × 44, `--radius-md`, always visible, opening the same three rows as desktop: `Rename…`, `Colour ▸`, `Delete`. `contextmenu` is never the only path, and iOS never fires it (`bookmarks.js:197-201` is desktop-only for that reason) |
| Note | a tap opens the note and closes the drawer, the `sessions.js:843` pattern, so an empty file does not leave the drawer up |
| Read-only page | identical to desktop: no `+`, the three menu rows disabled with their title (§8.2) |
| List | `padding: var(--space-2) var(--space-2) var(--space-3)`, `margin-right: 0` — no resize handle to inset |

**The kebab is always in the DOM** and hidden on desktop with `display: none`, so a mode flip needs
no re-render and a desktop shell has no dead control in its tab order. The same button serves the
phone's menu; there is no second menu and no second item list.

---

## 10. Tokens, CSS and the JS surface

### 10.1 Reuse

No token, no colour and no component shape is added. The swatch is `.tab-item-tag`
(`style.css:10375-10382`), the row and note boxes are `.tab-item` (`:10336-10354`), the name is
`.tab-item-name` (`:10427`), the wrapper is `.tab-item-wrap` (`:10318-10325`), the scroller is
`.tabs-list`'s declaration (`:10304-10315`), the menu is `NB.menu`'s, and the swatch dot inside it is
`menu-swatch` (`:3672-3680`). The icon is the new `#nb-icon-tag` in the rail and the shipped
`#nb-icon-chevron-right` in the row.

### 10.2 Target rules

```css
/* The scroller: .tabs-list's values (style.css:10304-10315), named per view the
 * way .sessions-list, .bookmarks-list and .recent-list already are. */
.tags-list {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-hair);
  margin-right: var(--space-2);
  padding: 6px 6px 10px;
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-gutter: stable;
}
.tags-list[hidden] { display: none; }
/* The focus fallback (8.1): programmatically focused, never a Tab stop. */
.tags-list:focus-visible { outline: var(--focus-ring); outline-offset: var(--focus-offset-inset); }

.tag-group { flex: 0 0 auto; min-width: 0; }

/* Hover, the Tabs view's rule scoped to this view (style.css:10355-10357), plus
 * the note rows, which sit outside a .tab-item-wrap. */
.side-panel-view[data-view="tags"] .tab-item-wrap:hover .tag-row,
.tags-list .tag-note:hover:not([aria-current="true"]) {
  background: var(--accent-soft);
}

/* The trailing meta cell (guidelines.md §2.1). */
.tag-count {
  flex: 0 0 auto;
  min-width: 2ch;
  margin-left: var(--space-2);
  color: var(--text-muted);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
  text-align: right;
}

/* The disclosure glyph (4.4): a 14 px box on every row, so no name edge moves. */
.tag-chevron {
  flex: 0 0 var(--icon-sm);
  display: grid;
  place-items: center;
  width: var(--icon-sm);
  height: var(--icon-sm);
  margin-left: var(--space-1);
  color: var(--text-muted);
  transition: transform var(--dur-1) var(--ease-out);
}
.tag-chevron svg { display: block; width: var(--icon-sm); height: var(--icon-sm); }
.tag-row[aria-expanded="true"] .tag-chevron { transform: rotate(90deg); }

/* The expanded list (5): indented by the swatch column and its two 2 px gaps,
 * so a note's name lands on the tag name's left edge. */
.tag-notes {
  display: flex;
  flex-direction: column;
  gap: var(--space-hair);
  margin: 0;
  padding: 0 0 var(--space-1) calc(var(--space-2) + var(--space-1));
  list-style: none;
}
.tag-notes[hidden] { display: none; }
.tag-note-empty {
  padding: 3px 6px 3px 10px;
  color: var(--text-muted);
  font-size: var(--text-sm);
  font-style: italic;
}

/* The row menu's control: present in the DOM, desktop-hidden (9). */
.tag-more {
  display: none;
  flex: 0 0 var(--m-hit, 44px);
  width: var(--m-hit, 44px);
  height: var(--m-hit, 44px);
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: var(--radius-md);
  background: none;
  color: var(--text-muted);
  cursor: pointer;
}
.tag-more:focus-visible { outline: var(--focus-ring); outline-offset: var(--focus-offset-inset); }

.tags-empty {
  padding: var(--space-6) var(--space-4);
  max-width: calc(60 * var(--space-2));
  color: var(--text-muted);
  font-size: var(--text-ui);
}

@media (prefers-reduced-motion: reduce) {
  .tag-chevron { transition: none; }
}

/* phone: the drawer is the host; every target reaches the 44 px floor */
@media (max-width: 860px), ((pointer: coarse) and (max-width: 1023px)) {
  .tag-more { display: flex; }
  .tag-row, .tag-note { min-height: var(--m-hit); padding: 0 var(--space-2) 0 var(--space-3); }
  .tag-notes { padding-bottom: 0; }
  .tags-list { padding: var(--space-2) var(--space-2) var(--space-3); margin-right: 0; }
  #tags-view .panel-header-actions button { width: var(--m-hit); height: var(--m-hit); }
}
```

`--m-hit` is declared inside the phone mode query (`style.css:8576`), which is why the desktop rule
carries the `44px` fallback: `guidelines.md` §3 rule 5 allows a documented fallback for a
component-local name.

### 10.3 The JS surface

| File | Change |
|---|---|
| `templates/index.html` | `#nb-icon-tag` symbol in the sprite (prerequisite 1); `<script src="/static/js/tags-view.js">` before `tabs-view.js` (`tab-tags.md` §7.1) |
| `templates/_side_panels.html` | `#tags-view` host after `#tabs-view` (`:47-48`), rendered exactly once for the parity test |
| `app.py` | `"tags"` in `_ACTIVE_VIEWS`, between `tabs` and `outline` (`:1430-1431`), so the id is a view for the four config keys that name one |
| `static/js/tags-view.js` (new) | header, list, rows, expansion, the row menu and the create flow, focus restore and the fallback chain (§8.1), phone drawer close. Guards every `NB.tags` call the way `tabs.js:127-130` does |
| `static/js/activity.js` | `register({ id: "tags", icon: "nb-icon-tag", label: "Tags" })` between `tabs` (`:1972`) and `outline` (`:1977`) |
| `static/js/tags.js` | `renameTag` and `entries` (prerequisites 2 and 3), with `name_taken` and its message |
| `static/css/style.css` | §10.2 |
| `static/sw.js` | `CACHE` bump and a `PRECACHE` entry for `tags-view.js`, the `tags.js` precedent (`tests/dom/test_dom.js:4256-4257`) |

Subscriptions, and the one it must not make:

| Event | Effect |
|---|---|
| `tags:changed` | re-render (`tabs.js:2432`, `tabs-view.js:686`) |
| `tree:refreshed` | re-render with the tree the event carries (`sidebar.js:1482`), so a note deleted outside the app leaves the count and the list on the next refresh. It **filters for display only and never prunes**: the map keeps the entry until the boot prune (`tab-tags.md` §6, D5) |
| `tags:notice` | **not subscribed.** `tabs.js:2433` already shows every notice through `NB.app.notify`; a second listener would double the toast (§6.5) |
| `mobile:mode` | not needed: the kebab is CSS-hidden, and the row heights are a media query (`activity.js:1911-1913` exists but this view does not use it) |
| a workspace switch | arrives as `tags:changed` from `NB.tags.set` (`app.js:748-749`, `:1132-1133`) |

`known(path)` is built per render from the current tree — `NB.sidebar.getTree()` (`sidebar.js:1485`) or
the `tree:refreshed` payload — and is `() => true` while that tree is empty (§5).

---

## 11. States matrix

| State | What shows |
|---|---|
| Empty | `No tags yet. Create one with +.`; no rows; the `+` enabled |
| One tag | one row; Delete enabled (a tag is never the "only" anything) |
| Three tags, one expanded | the expanded row's chevron rotated, its notes below at the note indent, every other row collapsed |
| Zero-count tag | a row with `0`; expands to `No notes carry this tag.` |
| A tag whose last note was cleared or deleted in the app | same row, count `0`, at its stored position (`tags:changed` re-render) |
| A note deleted outside the app | the row stays, the count loses that note and the expanded list loses that line on the next `tree:refreshed`; the map keeps the entry until the boot prune |
| A peer deletes the expanded tag | the row and its list leave the view; focus moves next → previous → `+` → the list container (§8.1) |
| A peer renames a tag | same row, same position, same colour and count, new spelling; its expansion closes because the key it held no longer matches |
| 24 tags | 24 rows in one scroller; `+` enabled; the 25th create is refused at the colour pick with `tag_full` |
| Expanded, six notes | the notes in base-name order; each row opens its note |
| Renaming | the native prompt; the list unchanged behind it |
| Read-only | `+` hidden; the menu opens with three disabled rows and their title |
| Long name (24 chars) | ellipsis, `title` = the name; the count and the chevron keep their boxes |
| 140 px floor | name ellipsizes first; swatch, count and chevron keep their boxes; title stays |
| Phone | drawer host; rows 44; kebab 44; `+` 44 with the create path live; a note tap opens the note and closes the drawer; no note can be tagged there (§9) |
| Stale `tags.js` | the empty state; no console error (`tabs.js:127-130` guard) |

---

## 12. Exceptions

| # | Change | Why | Delta |
|---|---|---|---|
| E1 | Row height 30 via `--control-h-md`, not `guidelines.md` §2.1's 27 | The row *is* `.tab-item`; a second row box is the drift §2.1 exists to stop, and the Tabs view already ships 30 (`tabs-view.md` E2) | +3 px per row |
| E2 | List inset 6 px and row padding-left 10 px, not `side-panel-views.md` §1.4's 4 / 8 | `.tab-item`'s shipped box (`style.css:10343`), reused unchanged; a 240 px panel loses 4 px of name width | +4 px on the leading edge; name truncation 4 px earlier |
| E3 | Count at `--text-sm`, not Sessions' `.76rem` literal | `guidelines.md` §2.1's trailing-meta rule; the literal is retired by `typography.md` | +0.6 px at 1.0 |
| E4 | A 14 px chevron column plus a 4 px gap on every row | Nothing else says a row expands; a mark that appears on some rows only would shift every name (`guidelines.md` §2.1) | +18 px of the row's width; at 140 px the name keeps ≈31 px |
| E5 | Phone rows 44, `+` 44, kebab 44 | Coarse-pointer floor (`foundations.md` §10.4) | row +14, controls +20 |
| E6 | The expanded list is indented by `calc(var(--space-2) + var(--space-1))` | The indent is the swatch column plus its gaps, so a note's name lands on the tag name's edge; it is computed from two tokens, not declared as a new one | 12 px of left inset |
| E7 | No header count chip, unlike Sessions, Bookmarks and Tabs | 24 is the cap (`tags.js:20`) and every row states its own count; the chip would repeat `24` and say nothing. `side-panel-views.md` §1.2 already allows `—` for a view that has no count | −20 px of header width used |
| E8 | Read-only hides the `+` instead of disabling it | A disabled `+` advertises a create that cannot happen; the row menu carries the reason instead (`sessions.md` E3 covers the other choice, for a cap that can lift) | −24 px of header actions |
| E9 | The phone row carries a 44 × 44 kebab, so the phone can mutate tags while no note's tag can be changed there | `tab-tags.md` §7.1, §8: the set is workspace-shaped and needs no `contextmenu`, a note's tag needs a note | +1 control per row on the phone |

---

## 13. Proposals, not applied

| # | Proposal | Why | Cost |
|---|---|---|---|
| P1 | A persistent `⋯` on desktop rows | On desktop the menu is right-click or `Shift+F10` only (`bookmarks.js:197-201` is the same shape), so a pointer user may never find `Rename…` | +24 px per row, and a second control per row the Sessions view already pays for |
| P2 | A header count chip (`.session-total`) | The tag total at a glance | Repeats `24` at the cap; E7 |
| P3 | Dim a zero-count tag's name | Spot the empty tags faster | Colour is not a state signal and the `0` already says it |
| P4 | A visible heading in the twelve-swatch step | The step is twelve swatches under an `aria-label` nobody sees (§6.3) | A `NB.menu` header row: `menu.js`, `context-menus.md` and the tab menu's same step |
| P5 | Fold the five per-view scrollers into one `.panel-list` | Five copies of one declaration (`style.css:3553`, `:10040`, `:10304`, and this view) | Four shipped docs and their ACs |
| P6 | Mark a note row whose file no longer exists | A stale path can survive until the next boot (`tab-tags.md` D5) | A new row state, and `/api/tree` has no per-path existence check to read |
| P7 | Sort the tag list alphabetically, or by count | 24 rows is long enough to want an order | The stored order is the user's shared order and `stateKey` is order-sensitive (`app.js:1030`); a sort control is a second model |
| P8 | Drag a note row onto a tag row to assign it | One gesture instead of two menus | Explicitly out of scope; `tab-tags.md` §10 forbids drag-to-tag |

---

## 14. Acceptance criteria

| # | Criterion | File | Observable |
|---|---|---|---|
| **AC1** | `tags` is the tenth view, between `tabs` and `outline`, in the client registry and in the server's view set, with the icon `nb-icon-tag` and the label `Tags` | `static/js/activity.js`, `app.py` | `NB.activity.views()` joins to `explorer,sessions,pinned,bookmarks,recent,search,ai,tabs,tags,outline`; `"tags"` sits between `tabs` and `outline` in `_ACTIVE_VIEWS`; the rail draws nine left icons; `tests/dom/test_dom.js:40901` |
| **AC2** | One `#tags-view` host ships after `#tabs-view` and the template carries exactly one host per registered id | `templates/_side_panels.html` | `tplIds` matches `views()` one-for-one; `tests/dom/test_dom.js:40907-40911` |
| **AC3** | The header is the title, the `+` and the collapse control, with no count | `static/js/tags-view.js` | `.panel-title` text `Tags`; exactly one `#tags-add`; no `.session-total` in the header |
| **AC4** | One row per defined tag, in `tagColors`' stored order, with the swatch, the name, the count and the chevron, all read from one `NB.tags.entries(known)` call per render | `static/js/tags-view.js` | Row count equals `entries(known).length`; expanding then re-rendering does not read the model twice; the order matches `Object.keys(NB.tags.get().tagColors)` |
| **AC5** | A path the tree does not know is never listed and never counted | `static/js/tags-view.js`, `static/js/tags.js` | Delete a tagged note from disk, fire `tree:refreshed`: the count drops by one and, when that note was the only one, the expanded list shows `No notes carry this tag.` — with no reload and no boot prune (`NB.tags.get().tabTags` still holds the entry); with an empty tree every stored path is counted |
| **AC6** | The swatch is the shipped 8 px mark, painted from the row's `data-tag-color`, and each of the twelve ids resolves to its token | `static/js/tags-view.js`, `static/css/style.css` | `getComputedStyle(swatch).width === "8px"`; `data-tag-color="purple"` → `--tag-color` = `--tag-purple`; the swatch is `aria-hidden` |
| **AC7** | A row is a button with `aria-expanded` and `aria-controls`, and only one tag is expanded at a time | `static/js/tags-view.js` | Expanding a second row sets the first back to `false` and hides its list; the `aria-controls` id exists on the page while collapsed |
| **AC8** | The expanded list holds one button per `paths` entry of that tag, base name only, full path in `title`, sorted case-insensitively | `static/js/tags-view.js` | The line count equals the row's count; `ledger.md` with `title="notes/ledger.md"`; the order matches a case-insensitive sort of the base names; `tests/dom/test_dom.js` |
| **AC9** | A note button opens the note through `NB.tabs.open` | `static/js/tags-view.js` | A click leaves the path in `NB.tabs.getOpen()`; on a phone `NB.mobile.closeDrawer` is called after it resolves; `tests/browser/test_tabs_view_browser.js` |
| **AC10** | A zero-count tag shows `0`, expands, and says `No notes carry this tag.` | `static/js/tags-view.js` | The count cell reads `0`; the expanded list holds one non-interactive line |
| **AC11** | `+` runs `prompt()` then the colour step and creates a definition with no assignment | `static/js/tags-view.js` | After the pick, `tagColors` has the name and `tagTags` is byte-identical; the menu's `aria-label` is `Colour for "<name>"`; `tests/dom/test_dom.js` |
| **AC12** | A colliding name is refused before the colour step, with the module's own notice | `static/js/tags-view.js`, `static/js/tags.js` | No colour menu opens; exactly one toast reading `That tag already exists.`, emitted by `NB.tags` and shown once by the `tabs.js:2433` listener; nothing is created and no write follows |
| **AC13** | The row menu is `Rename…`, `Colour ▸`, a separator, `Delete` | `static/js/tags-view.js` | The labels in that order; `Colour ▸` holds twelve rows in `colorIds()` order with the stored colour marked `Current`; `tests/dom/test_dom.js` |
| **AC14** | `Colour ▸` re-colours one `tagColors` value and repaints every row carrying it | `static/js/tags-view.js`, `static/js/tags.js` | `setColor` called once; two tags can be recoloured independently; `tags:changed` fires once |
| **AC15** | `Rename…` pre-fills the current name and calls `NB.tags.renameTag`; a collision, a missing tag and a state-budget overflow are each the module's refusal | `static/js/tags-view.js`, `static/js/tags.js` | `prompt` called with `("Rename tag:", name)`; `Finance`→`finance` keeps the colour, the position and every assignment; an identical name posts no config write; each refusal changes neither map |
| **AC16** | `Delete` removes the definition and every assignment with no confirm dialog | `static/js/tags-view.js`, `static/js/tags.js` | `window.confirm` is never called; after the pick, no `tagColors` key and no `tabTags` value reference the name; the row disappears; `tests/dom/test_dom.js` |
| **AC17** | A read-only role hides the `+`, disables the three menu rows with their title, and leaves expansion and note opening working | `static/js/tags-view.js` | No `#tags-add`; three `[disabled]` rows with `title="Read-only: tags can’t be changed."`; a row still expands; `tests/dom/test_dom.js` |
| **AC18** | The empty state is one status block outside the scroller, and its copy matches whether the `+` exists | `static/js/tags-view.js` | `role="status"` and `.tags-empty` are siblings of `.tags-list`; `No tags yet. Create one with +.` as an admin, `No tags yet.` as a viewer; the list is hidden |
| **AC19** | 24 tags fill one scroller and the `+` stays enabled | `static/js/tags-view.js`, `static/js/tags.js` | 24 rows scroll; the 25th create is refused at the colour pick with `24 tags is the limit. Delete one first.` and nothing is created; `tests/dom/test_dom.js` |
| **AC20** | At the 140 px floor the name ellipsizes and the swatch, count and chevron keep their boxes | `static/css/style.css` | Measured at 140: the swatch stays 8, the count 2ch, the chevron 14; every name is clipped, none wraps; `tests/browser/test_tabs_view_browser.js` |
| **AC21** | A re-render never steals focus and restores the same control | `static/js/tags-view.js` | A peer's `tags:changed` while focus is in the reader leaves it there; with focus on a row it returns to that row, and with focus on a note button to that note |
| **AC22** | When a peer deletes the tag that held focus, focus lands on the next row, else the previous, else the `+`, else the list container | `static/js/tags-view.js` | Delete the focused tag from a peer: focus is the next row; delete the last row's tag: focus is the previous row; delete the only tag as an admin: focus is `#tags-add`; as a viewer: focus is `.tags-list` (`tabindex="-1"`), never `<body>` |
| **AC23** | Keyboard: `Enter`/`Space` toggles, `Tab` walks row → its notes → next row, `Shift+F10` opens the menu and `Esc` returns focus to the row | `static/js/tags-view.js` | The tab order matches DOM order; after `Esc` `document.activeElement` is the row; no roving tabindex and no arrow handling outside the menu; `.tags-list` is never a Tab stop |
| **AC24** | On a phone the view is a More row, opens in the drawer, and every control reaches 44 px | `static/js/activity.js`, `static/css/style.css` | on the phone `railViews()` stops at the five slots and `offRailViews()` carries `tags`; a tap on the More row opens `#tags-view` in the drawer; row 44, kebab 44 × 44, `+` 44 × 44; `tests/browser/test_mobile_browser.js` |
| **AC25** | On a phone the manager mutates and a note's tag still cannot change | `static/js/tags-view.js`, `static/js/tabs.js` | The kebab opens `#nb-menu` with three live rows; a create, a rename, a re-colour and a delete each land in `NB.tags.get()`; a note tap puts the file behind a closed drawer; the tab menu and the Tabs-view row menu carry no `Tag ▸` on the same build; `tests/browser/test_tabs_view_browser.js` |
| **AC26** | The view never subscribes to `tags:notice` | `static/js/tags-view.js` | One refusal produces exactly one toast; `NB.evt` listeners for `tags:notice` are the shipped one at `tabs.js:2433` and no other |
| **AC27** | The mockup is self-contained | `docs/ui/tags-view-mockup.html` | Opens offline, dark and light, zero network requests |
| **AC28** | The new script is registered in the harness and the cache | `static/sw.js`, `tests/dom/test_dom.js` | `tags-view.js` in `PRECACHE`; the DOM harness loads it by hand (`tests/dom/test_dom.js:2931` list) |

### 14.1 Shipped assertions this change must update

| Test | Asserts | Change |
|---|---|---|
| `tests/dom/test_dom.js:40901` | `views()` is exactly the nine ids: `explorer,sessions,pinned,bookmarks,recent,search,ai,tabs,outline` | `tags` inserted between `tabs` and `outline` |
| `tests/browser/test_mobile_browser.js:268-272` | the desktop left rail is `explorer,sessions,pinned,bookmarks,recent,search,ai,tabs` | the string gains `,tags` |
| `tests/browser/test_mobile_browser.js:276-280` | `railViews() === 8` on the desktop shell | `9` |
| `tests/browser/test_mobile_browser.js:1075-1076` | the More sheet's rows | `Tags` must appear in the Views group, and the Outline must still not |
| `tests/dom/test_dom.js:4252-4257` | the tag module's script tag and its `PRECACHE` entry | the same pair for `tags-view.js`, which the harness must also load by hand (`:2931`) |

These change with no edit, because they read the registry: `tests/dom/test_dom.js:31007` (the Settings
order list length) and `:31011` (the default order matches registration).

---

## 15. What not to build

- No drag-to-tag, and no drag of a note row into a tag row. Assignment stays in a note's `Tag ▸`
  menu (`tab-tags.md` §10).
- No tag search, no tag filter in Search, no tag-based note list, no per-tag page.
- No bulk action: no "delete empty tags", no multi-select rows, no "clear tag everywhere".
- No second dialog and no inline field: the one `tag-dialog.md` form serves create and edit, and
  `prompt()` and the two-step colour menu are retired (`tab-tags.md` §10).
- No thirteenth id and no free hex in `tagColors`; the tag's one custom pair lives in `tagCustom`
  and is edited in the dialog ([`tag-colours.md`](tag-colours.md) §2).
- No tag hierarchy, no tag on a folder, a session or a search result.
- No `Tag ▸` on a phone, here or in the strip: the Tags view manages the set there, and that split is
  the rule (`tab-tags.md` §7, §7.1, §8), not a temporary gap.
- No pruning from this view. A path the tree does not know is filtered out of one render and stays in
  the map until the boot prune (`tab-tags.md` D5).
- No second row box, no second swatch rule, no second twelve-swatch step.
- No rename from a note row, no note delete from here.
- No `role="tree"` and no roving tabindex: the panel is a list of buttons.
- No stored expansion. It is session state.
- No "current tag" concept. A tag is never selected.

---

## 16. Conflicts with the architecture and requirements documents

Four places where this document and the two documents above it do not yet say the same thing. The
mechanism belongs to [`../architecture/tab-tags.md`](../architecture/tab-tags.md) and the flows to
[`../requirements/features/tab-tags.md`](../requirements/features/tab-tags.md); this list is what
`build` needs resolved before the view can meet its ACs.

| # | Where | What each says | What the view needs |
|---|---|---|---|
| C1 | `create()` and the `+` collision | `tab-tags.md` §3 keeps `create(name, colorId)` reusing an existing name (its code block still shows `// reuses an existing name (any case)`), and calls `name_taken` "the only rename-specific refusal". `requirements` §4.16(4) requires the `+` to refuse a colliding name with a notice and no colour step | One of: `create()` refusing when there is no path to apply the tag to, or a definition-only create that answers `name_taken`. Without it AC12 cannot be met without the view composing copy, which it must not do |
| C2 | The order of `paths` | `tab-tags.md` §7.1 says the expanded list is "`entries()`' paths for that tag, in `tabTags`' stored order". `requirements` §4.17(2) says "ordered by that name case-insensitively with ties broken by full path" | This doc paints base-name order (§5) and reads the stored order as the return shape only. One of the two sentences should say "the model returns stored order; the view sorts for display" |
| C3 | Focus after a peer deletes the tag | `requirements` §4.19 falls back to the view's collapse control; this doc falls back to the `+`, then the list container (§8.1) | §8.1's chain is the applied one: it keeps focus inside the list, and the `+` is the only control that rebuilds what was lost |
| C4 | The collision message | `requirements` §4.13(4) and §4.16(4) say the notice names the other tag's stored spelling. `tab-tags.md` §3 fixes the sentence at `That tag already exists.` | The fixed sentence is used here (§6.5): it is one string from one owner, and a message that names a tag the user cannot act on is longer for no gain |
