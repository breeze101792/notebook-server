# Mobile More sheet — the sidebar items the phone rail cannot hold

Status: Current spec — shipped.

Reference mockup: [`mobile-shell-mockup.html`](mobile-shell-mockup.html) — the rail with five views and
More, the More sheet open over a note, dark and light (board 8), and one frame of the sheet mid-drag
(board 8a).

**Normative source.** This document owns two things: how many activity-bar views the phone rail carries
and which ones, and the **More sheet** that lists the rest. The rail's box, height, glyph size and
active indicator stay owned by [`mobile-shell.md`](mobile-shell.md) §3; this file only changes *what
the rail carries*. The bar's order and per-view visibility are owned by
[`activity-bar-order.md`](activity-bar-order.md) for the desktop and [`mobile-settings.md`](mobile-settings.md)
§3 for the phone. Sessions row anatomy is owned by
[`sessions.md`](sessions.md). Every claim cites `file:line`.

**The rule this surface exists for.** On a phone nothing hides an activity-bar item with no way back.
Every view that has a phone surface is either a rail button or a More row, and the two rail actions
(Settings, Sign out) are More rows.

---

## 1. Model

### 1.1 The rail budget and the one rule

The phone rail is one row of equal columns with a 12 px gutter inside the safe area at each end. The
44 px coarse-pointer floor (`foundations.md` §10.4), a 320 px viewport and that gutter cap the row at
**five view slots plus More**: 5 × 44 + 44 + 24 = 288.

| Slot | Contents |
|---|---|
| 1–5 | the **first five visible views in the user's saved bar order** |
| 6 | **More** — fixed, last, never moves |

**The rule: the rail shows the first five, in the order the user set.** There is no allow-list of
"mobile views" and no view is demoted by taste. Reorder the bar on desktop and the phone rail follows
it; push a view past slot 5 and it moves to More. The default order puts Sessions second, so Sessions
gets a rail slot without anyone ranking views.

Why five and not six: six view slots plus More span the full width, so the outer icons sit at the
screen edge where the display's rounded corners clip them. Five slots buy the 12 px gutter (the first
glyph starts 35 px in at 390) and still clear 44 px at 320 (50.4 per slot). The cost is that Search —
the phone's main find path (`product/mobile.md` M4) — moves into More, one tap. That trade was taken
on 2026-12-09; the previous six-slot rail kept Search but could not afford the gutter.

### 1.2 The two constants

```js
// activity.js
const PHONE_RAIL_SLOTS = 5;
// Views with no phone surface at all. They take neither a slot nor a More row,
// because a row that opens an empty drawer is worse than no row.
const PHONE_OFF_VIEWS = ["ai", "outline"];

function railViews() {
  if (!isPhone()) return visibleViews();
  return visibleViews()
    .filter(v => PHONE_OFF_VIEWS.indexOf(v.id) < 0)
    .slice(0, PHONE_RAIL_SLOTS);
}

function offRailViews() {
  if (!isPhone()) return [];
  return visibleViews()
    .filter(v => PHONE_OFF_VIEWS.indexOf(v.id) < 0)
    .slice(PHONE_RAIL_SLOTS);
}
```

| View | Default place | Why |
|---|---|---|
| Explorer | rail 1 | the only tree; no substitute |
| Sessions | rail 2 | the default bar order puts it second; the item this surface was built for |
| Pinned folders | rail 3 | stays exactly where the shipped phone rail had it |
| Bookmarks | rail 4 | a saved list with no other door |
| Recent files | rail 5 | jump back without typing |
| Search | More | the phone's main find path; the price of the corner gutter |
| Tabs | More | until the user promotes it |
| AI Assistant | **off** | rejected for the phone on 2026-11-09 (`ai-panel.md` §9.2); no rail slot and no More row |
| Outline | **off** | a desktop-only view: it lives in the right panel, which does not exist on a phone (`secondary-sidebar.md` §9) |
| Graph | not a view | a full-screen canvas with its own gestures, deliberately desktop-only (`graph-view.md` §7); proposed for the phone in §11 P1, not built |

A view added to the bar later takes the sixth position in More until the user moves it up. A view
registered but not yet in the saved order lands after the known ones (`activity.js:109-122`) and
follows the same rule.

The phone ignores a view's side entirely: every host is moved into the drawer, so a view the user
homed right on the desktop still opens here (`secondary-sidebar.md` §9).

### 1.3 What the sheet lists

| Group | Rows | Rule |
|---|---|---|
| `Views` | every **visible** view after the first five, in bar order, excluding `PHONE_OFF_VIEWS` | empty by default, and an empty group is not rendered |
| `App` | `Settings`; `Sign out` | Settings always; Sign out only when `NB.auth.status().enabled` |

With the default order the `Views` group holds `Search`, `Tabs` and `Tags` — the sixth, seventh and
eighth phone views — and More is a five-row sheet. It grows only when the user pushes another view
past slot 5, which is the point: the sheet is the overflow, not a second nav.

A view hidden in Settings → Appearance → Activity bar (`sidebarHidden`) is in neither the rail nor
More; hidden is the user's own choice and desktop behaves the same (`activity-bar-order.md` §6).

**The cost, now closed.** The phone Settings page carries an activity-bar editor
([`mobile-settings.md`](mobile-settings.md) §3), so a view can be moved between the rail and More, and a
hidden view can be restored, without a desktop. `activate()` still refuses a hidden view
(`activity-bar-order.md` §7), so the drawer cannot reach one; the editor's `Show` is the door.

The sheet is rebuilt on every open, so it never shows a stale set after a hide, an unhide, or a
reorder.

---

## 2. Anatomy

```
#activity-more-btn            phone only, last rail slot
  └── svg #nb-icon-menu       --icon-lg 17 px, centred

#mobile-views-sheet            joins the existing sheet selector list (see 8.2)
├── .capture-grabber          36 × 4, shared — the drag handle
├── .mobile-more-head         52 high: h2 "More" + .mobile-sheet-close (44 × 44, ×)
└── .mobile-more-body
    ├── .mobile-more-group    "Views"       12 / 600, .08em, uppercase, --fg-muted
    ├── .mobile-settings-row.mobile-more-row   icon + label, 52 high
    ├── .mobile-more-group    "App"
    ├── .mobile-settings-row.mobile-more-row   Settings
    └── .mobile-settings-row.mobile-more-row   Sign out, --danger, auth only
```

There is no `.mobile-sheet` class in the code. Sheets are the selector list
`#capture-sheet, #mobile-settings` (`style.css:8480-8499`); this host joins that list and the three
groups that go with it: the open rule (`style.css:8501-8505`), the `[hidden]` rule
(`style.css:8507-8508`), and the reduced-motion block (`style.css:8654-8658`). Rows reuse
`.mobile-settings-row` (`style.css:8584-8592`); `.mobile-more-row` adds only the icon, the label span
and the check.

| Part | Value | Token |
|---|---|---|
| Sheet | `position: fixed`, `bottom: var(--m-kb, 0px)`, `max-height: min(72dvh, 560px)`, radius 16 top, z 600 | the `#capture-sheet` block, `style.css:8480-8499` |
| Header | 52 high, padding `0 6px 0 16px`, title 16 / 600 | `.mobile-settings-head`, `style.css:8518-8526` |
| Close | 44 × 44, `×`, `aria-label="Close"` | `--m-hit`, `.mobile-sheet-close`, `style.css:9389-9403` |
| Drag handle | `.capture-grabber` plus `.mobile-more-head`, minus `.mobile-sheet-close`; `touch-action: none` on both, so the phone never claims the vertical gesture for scroll or refresh. The `×` still taps | §4.1 |
| Body | `padding: 0`, `overflow-y: auto` — the host already owns `calc(12px + safe-area-inset-bottom)`, so a body inset would double it | the `#capture-sheet` block, `style.css:8480-8499` |
| Group label | `--text-xs` (0.72 rem → 10.1 px at the 14 px root) / 600, tracking `.08em`, uppercase, `--fg-muted`, padding `12px 16px 4px` | `--text-xs`; a raw `12px` would raise the typography ratchet count (`tests/static/test_typography.js`) |
| Row | 52 min-height, flex, gap 12, padding `0 16px`, full width | `.mobile-settings-row`, `style.css:8584-8592` |
| Row icon | 24 wide × 17 high box holding a 17 px `nb-icon-*` sprite, `--fg-muted` | `--icon-lg` |
| Row label | 15 / 1.3, `--fg`, flexes | `.mobile-settings-label` is 15 px (`style.css:8592`); not `--text-ui-lg`, which is 13 px |
| Current-view mark | 16 px `#nb-icon-check`, `--accent`, right-aligned | `--icon-sm` |
| Sign out row | label and icon `--danger` | `--danger` |
| Row separator | 1 px `--border` bottom, dropped on the sheet's last row | `--border` |

The row carries a sprite icon, not an emoji: the sheet mirrors the bar, and the bar's icons are the
`nb-icon-*` symbols (`activity.js:200-208`). Home rows and the rail use the same symbols
(`mobile-shell.md` §5), so one view has one glyph everywhere on the phone.

---

## 3. States

| State | Rail More | Sheet |
|---|---|---|
| Rest, sheet closed | `--fg-muted`, `aria-expanded="false"` | `hidden` |
| Open | `aria-expanded="true"` only — the sheet and the scrim cover the rail, so a paint on the button would never be seen | visible, scrim `.45` |
| Row rest | — | `--fg` label, `--fg-muted` icon |
| Row pressed | — | `--accent-soft` face |
| Row focus-visible | — | `--focus-ring`, offset −2 |
| No off-rail view | — | `Views` group not rendered; `App` starts at the top |
| No auth | — | Sign out row absent (not disabled) |
| Drag | `aria-expanded="true"`, unchanged | host carries `.is-dragging`; translated downward under the pointer, never above rest; scrim unchanged |
| Viewer | — | Sign out present; Settings opens the gated sheet, and a More view row still opens its drawer |
| Auth locked | whole app inert (`style.css:2700-2709`) | unreachable |
| Edit mode | rail hidden (`style.css:8014-8016`) | unreachable |

`aria-expanded` is the More button's state; there is no `aria-pressed`, because More is not a view and
never becomes the current view. The attribute is written by `showLayerUi`/`hideLayerUi`
(`mobile.js:213-250`), the one owner of every layer transition, so it cannot go stale when the drawer
takes over, when auth locks the app, or when the mode flips.

---

## 4. Behaviour

| Step | What happens |
|---|---|
| Tap More | `buildViews()` renders the groups from the live bar, stores `layer = "views"`, pushes **one** history entry, unhides the sheet, paints the scrim, sets `aria-expanded="true"`, focuses the first row |
| Tap a view row | `NB.mobile.openDrawer(id)` — the sheet's UI closes, the drawer takes over **without a second history entry** (`setLayer("drawer")` reuses the open layer), `aria-expanded="false"` |
| Tap Settings | the sheet's UI closes, `openSettings(opener)` runs with `#activity-more-btn` as the opener for focus return |
| Tap Sign out | close the layer, then `NB.auth.logout()` |
| Tap the scrim, tap `×`, press Esc, hardware back | close the sheet, pop the one entry, focus returns to `#activity-more-btn` |
| Bar changes while the sheet is open | not live — the sheet is a snapshot rebuilt on open; it is never open while Settings is |
| Mode flips to desktop | the layer closes (`mobile:mode` → `closeLayerNow`); the desktop rail shows every view again |

`openSettings(opener)` takes an **element**, and the Home row passes a wrapper, not the function, so a
`MouseEvent` can never be recorded as the opener. The recorder accepts it only when it has a `focus`
method; otherwise the opener falls back to `#mobile-more`.

`focusOpener` currently hardcodes `shell.more` for the Settings page (`mobile.js:252-258`); the
recorded opener replaces that constant, so the rail path returns focus to the rail and the Home path
still returns to the topbar `…`.

The sheet never switches the note, never writes config, and never changes the active view by itself.
Only the row the user taps acts, and a view row's action is the drawer.

### 4.1 Drag to dismiss

The grabber is drawn as a handle, so it is one. A downward drag on the grabber or the head closes the
sheet; nothing else about the surface changes, and every existing close path stays. It is additive:
`×`, the scrim, Esc and back still close, so `foundations.md` §10.5 rule 4 holds — no action exists
only as a drag.

| Step | What happens |
|---|---|
| Pointer down on `.capture-grabber` or `.mobile-more-head`, not on `.mobile-sheet-close` | record `clientY` and the sheet's current computed `translateY`; add `pointermove`/`pointerup`/`pointercancel` on `window` and the `.is-dragging` class; no pointer capture (`windows.js:143` is the in-repo pattern) |
| Pointer move | `dy = max(0, clientY - startY)`; the sheet carries an inline `translateY(startTranslate + dy)` with no transition, so its edge stays under the finger and never rises above rest |
| Release past the threshold | teardown, then `requestCloseLayer()` — the same single history step as `×`, the scrim, Esc and hardware back |
| Release under the threshold | the same teardown; the sheet glides back to rest over the open rule's 220 ms and stays open |
| `pointercancel` | the same teardown; the sheet stays open |
| A second pointer down mid-drag | ignored: the gesture tracks its first pointer and does not restart |
| Any other close arriving mid-drag (scrim, `×`, Esc, back, a view row, auth lock, mode flip) | `hideLayerUi("views")` runs the teardown, so no offset, class or listener outlives the layer |
| Tap on the grabber or the head | under `SHEET_DRAG_SLOP_PX` nothing moves and nothing closes; a tap on `×` closes as before |

**Threshold and constants.** `dy >= max(sheetHeight × SHEET_DRAG_RATIO, SHEET_DRAG_MIN_PX)`, with
`SHEET_DRAG_RATIO = 0.25`, `SHEET_DRAG_MIN_PX = 72`, `SHEET_DRAG_SLOP_PX = 8` in `mobile.js`'s
declaration block, beside the other module constants (`mobile.js:30-36`). The floor matters: the sheet
caps at `min(72dvh, 560px)`, so a five-row sheet is ~470 px at 390 and a quarter of it is ~118 px,
while a sheet with no Views group and no Sign out row is ~180 px and the floor decides instead.

**The origin is read and written, not assumed.** At pointer down the drag reads the sheet's current
computed `translateY`, writes it back as an inline transform, and only then adds `.is-dragging`. Both
land in one style recalc. Adding the class alone would cancel the running slide — the open is 220 ms
(`style.css:9349-9355`) — and a cancelled transform snaps to the open rule's `none`, so the sheet would
jump to rest before the first move. The inline transform is also what makes a re-grab during the
snap-back glide continuous.

**The close does not animate.** Every phone close is `hidden = true`, i.e. `display: none`
(`hideLayerUi`, `mobile.js:255-277`), and a layer owns exactly one history entry. A close that waits
for a `transitionend` would fire after the layer has become the drawer or a reopened sheet, and
`onPopState` closes whatever `layer` is at that moment (`mobile.js:1600-1611`). The gesture therefore
does not own the inline transform past the drag: `hideLayerUi` clears the transform and `.is-dragging`,
so the next open paints the sheet at rest.

**A drag is not a click.** Once the pointer passes `SHEET_DRAG_SLOP_PX`, the next click on the sheet is
swallowed in the capture phase. Without it, a snap-back that ends over a row opens that view. The
pointerdown is `preventDefault`ed so the drag cannot select the `More` heading.

**Distance only.** There is no velocity rule: a fast 40 px flick does not close, a slow 120 px drag
does. It is one predicate, and jsdom dispatches pointer events with no elapsed time, so a velocity rule
could not be asserted on the host.

**One sheet.** Capture keeps its non-interactive grabber (§11 P8); Settings has no grabber and no
gesture. The handler is attached once to the static `#mobile-views-sheet` node (`shell.viewsSheet`,
`mobile.js:72`) behind a flag, never per open. Board 8a of the mockup freezes one frame of the follow.

---

## 5. What changing the order does

| Change | Result |
|---|---|
| A view moves up into the first five | it takes that rail slot; the view it displaced becomes a `Views` row |
| A view moves down past slot 5 | it leaves the rail and appears in More |
| A sixth view takes a slot | one of the five moves to More in the same change, or the 44 px floor breaks at 320 px (6 × 44 + 24 = 288) |
| `sidebarHidden` hides a view | it leaves the rail, and it is not a More row either |
| A new view registers | it joins the end of the order; if the rail is full it appears in More until the user moves it up |

The user's order is set on either device: the desktop Settings list
(`activity-bar-order.md`) or the phone Settings page's rail editor
([`mobile-settings.md`](mobile-settings.md) §3). Both write `sidebarOrder` and `sidebarHidden`; the
rail and this sheet obey the result. The phone editor never drags.

---

## 6. Keyboard and ARIA

| Element | Contract |
|---|---|
| More button | native `<button>`, `aria-haspopup="dialog"`, `aria-expanded`, `aria-label="More views"`, `title="More views"` |
| Sheet | `role="dialog"`, `aria-modal="true"`, `aria-labelledby` the header `h2` |
| Rows | native `<button>`; one tab stop each; Enter and Space activate |
| Current view | `aria-current="true"` on that row; the check glyph is `aria-hidden` |
| Sign out | `aria-label="Sign out"` from the visible label; no extra warning (the Settings page owns the confirm-free sign-out today) |
| Focus on open | first row; no field exists to focus |
| Focus trap | the existing phone trap covers `drawer`, `capture`, `settings`; `views` joins that branch (`mobile.js:1152-1175`) |
| Esc | closes the sheet before any other layer (`closeTopLayer`) |
| Back | consumes the sheet's own entry. The back button is enabled while a layer is open even with no note; `updateHome` currently disables it on `!active` (`mobile.js:545-547`) and must include `layer` |
| Focus on close | `#activity-more-btn`; the Settings path returns to it too, through the recorded opener |
| Drag | no ARIA and no new control: the gesture is additive, and the `×` (`aria-label="Close"`) is still the announced close. A drag never moves focus |

---

## 7. Motion

| Property | Value |
|---|---|
| Sheet slide | 220 ms `cubic-bezier(.2, .8, .2, 1)`, the `#capture-sheet` motion (`style.css:9346-9355`) |
| Drag follow | none — an inline transform per `pointermove` with `transition: none` while `.is-dragging`. Direct manipulation, not a transition |
| Drag release, short | the open rule's 220 ms glide back to rest; a re-grab stops it mid-way and continues from there |
| Drag release, past the threshold | none — the sheet closes on `display: none`, like every other close |
| Scrim | opacity `.16s ease`, shared |
| Row press | none — `:active` face only |
| Reduced motion | the host id joins the existing block (`style.css:9756-9765`); the open slide becomes instant, and the gesture animates nothing to suppress, so no new rule |

---

## 8. Tokens and the CSS target

### 8.1 Reuse

No new token. The rail keeps `--m-rail-h`, `--m-hit`, `--icon-lg`; the sheet keeps `--m-sheet-radius`,
`--z-sheet`, `--m-scrim`.

### 8.2 Target rules

Five shipped selector lists gain this host. Extend them; do not copy them, or the sheet will render
without position, motion or reduced-motion handling.

| Existing rule | Add |
|---|---|
| sheet geometry, `style.css:8480-8499` | `#mobile-views-sheet` to the `#capture-sheet, #mobile-settings` list |
| open, `style.css:8501-8505` | `body.views-open #mobile-views-sheet` to the group |
| hidden, `style.css:8507-8508` | `#mobile-views-sheet[hidden]` |
| reduced motion, `style.css:8654-8658` | `#mobile-views-sheet` |
| header, `style.css:8541-8546` | `.mobile-more-head` in the `.capture-head, .mobile-settings-head` list, rather than a copy |
| scrim, `style.css:8109-8111` | `body.views-open` in the `body.drawer-open, body.capture-open, body.settings-open` group |

```css
@media (max-width: 860px), ((pointer: coarse) and (max-width: 1023px)) {
  #activity-more-btn { display: flex; flex: 0 0 var(--m-hit); }
  .mobile-more-body { padding: 0; overflow-y: auto; overscroll-behavior: contain; }
  .mobile-more-group { padding: 12px 16px 4px; color: var(--fg-muted);
    font-size: var(--text-xs); font-weight: 600; letter-spacing: .08em; text-transform: uppercase; }
  .mobile-more-row { text-align: left; }
  .mobile-more-row:active { background: var(--accent-soft); }
  .mobile-more-icon { flex: 0 0 24px; width: 24px; height: var(--icon-lg); color: var(--fg-muted); }
  .mobile-more-label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mobile-more-check { flex: 0 0 16px; width: 16px; height: 16px; color: var(--accent); }
  .mobile-more-row.is-danger, .mobile-more-row.is-danger .mobile-more-icon { color: var(--danger); }
  .mobile-more-body > .mobile-settings-row:last-child { border-bottom: 0; }
  #mobile-views-sheet .capture-grabber,
  #mobile-views-sheet .mobile-more-head { touch-action: none; }
  body.views-open #mobile-views-sheet.is-dragging { transition: none; user-select: none; }
}
```

`touch-action` is scoped to the two drag strips, never to the sheet: `.mobile-more-body` keeps its
native scroll and `overscroll-behavior: contain`. The `.is-dragging` rule is scoped to
`body.views-open` because the open rule (`style.css:9351-9355`) outranks a bare id + class, and the
drag would otherwise inherit the 220 ms slide. It is removed on every release, cancel and close.

`.mobile-more-row` adds no geometry: the row is `.mobile-settings-row` (52 high, gap 12,
`padding: 0 16px`, 1 px `--border`), and only the sheet's last row drops its border. Desktop carries
`#activity-more-btn { display: none; }` outside the query, next to the other phone-only chrome.

### 8.3 Geometry

Rail: five view slots + More, 48 high + bottom inset, 44 minimum width each. Sheet: header 52, row 52,
group label 12, icon 24 wide × 17 high, check 16, cap `min(72dvh, 560px)`.

---

## 9. Exceptions

| # | Change | Why | Pixel delta |
|---|---|---|---|
| E1 | Sessions joins the phone rail | It had no phone door at all; the default bar order places it second | +1 slot |
| E2 | The rail is the first five of the user's order, plus More | The old rail was a hardcoded five, unrelated to the user's order; the count returns to five to fund the corner gutter | 5 + 1 controls |
| E3 | A More slot and sheet are added | Settings and Sign out stay reachable while a note is open, and any view past slot 5 stays reachable at all | +1 control |
| E4 | `role="dialog"`, trap, focus return for the sheet | It is modal and was not in the tree | none |
| E5 | `aria-expanded` on More | The button opens a modal and nothing said so | none |
| E6 | Sprite icons in the rows | The sheet mirrors the bar, whose icons are sprites | none |
| E7 | Row label 15 px, group label `--text-xs` (10.1 px at the 14 px root) | `.mobile-settings-label` is the phone's 15 px label; `--text-ui-lg` is 13 px and `--text-xs` is the smallest legal role for the group label | none |
| E8 | The scrim and the reduced-motion rule are extended, not copied | A copied sheet has no position or motion | none |
| E9 | The grabber drags the sheet closed | It is drawn as a handle and did nothing; a handle that lies is worse than no handle | none |

At 320 px, five view slots plus More with the 12 px gutters measure 50.4 each — above the 44 floor.
Six view slots would break it (42.3).

---

## 10. Acceptance criteria

| # | Criterion | Files | Observable |
|---|---|---|---|
| AC1 | The phone rail has five view buttons and More | `activity.js`, `style.css` | At 390 in the default order: Explorer, Sessions, Pinned folders, Bookmarks, Recent files, More |
| AC2 | The rail is the first five in the user's order | `activity.js` | `PHONE_RAIL_SLOTS` is the only slice; reorder the bar on desktop and the phone rail follows after reload |
| AC3 | AI and Outline take neither a slot nor a More row | `activity.js` | `PHONE_OFF_VIEWS = ["ai", "outline"]`; `railViews()` and `offRailViews()` both exclude them; a right-homed view still opens in the drawer |
| AC4 | Every view with a phone surface is reachable | `activity.js`, `mobile.js` | Each visible view is either a rail button or a More row, and choosing the row opens it in the drawer |
| AC5 | The More sheet lists the views past slot 5 plus Settings and Sign out | `mobile.js` | Default order: `Views` = Search, Tabs, Tags; `App` = Settings, plus Sign out with auth; no duplicate of a rail view |
| AC6 | A hidden view appears in neither place | `mobile.js` | Hiding a view on desktop removes its button and leaves no More row |
| AC7 | Sign out is absent without auth | `mobile.js` | No row when `/api/auth` reports `enabled: false`; with auth on it renders in `--danger` and calls `logout()` |
| AC8 | Choosing a view opens the drawer on it | `mobile.js` | More → a view row → drawer shows that header; one back step returns to the note |
| AC9 | Settings opens the Settings page and returns focus to More | `mobile.js` | The gated sheet appears; closing it focuses `#activity-more-btn` |
| AC10 | The sheet is a modal dialog | `mobile.js`, `index.html` | `role="dialog"`, `aria-modal`, trap, Esc closes, scrim tap closes, focus returns |
| AC11 | Targets are 44 px or larger | `style.css` | Rail buttons ≥44 × 56; rows 52 with full-width hit area; close 44 |
| AC12 | No new token and no raw duration | `style.css` | The block adds no hex, no px radius, no literal ms |
| AC13 | Desktop is unchanged | `style.css`, `activity.js` | At 1280 each rail renders every visible view assigned to it (eight left, one right by default), with no More button, and the five-slot slice is not applied |
| AC14 | The mockup is self-contained | `mobile-shell-mockup.html` | Opens offline, dark and light |
| AC15 | The grabber closes the sheet | `mobile.js`, `style.css` | A downward drag of at least `max(25 % of the sheet height, 72 px)` from `.capture-grabber` or `.mobile-more-head` ends with the sheet hidden, `body.views-open` gone, one history entry popped, and focus on `#activity-more-btn` |
| AC16 | The sheet is never left displaced | `mobile.js` | After a below-threshold drag, a `pointercancel`, and a close that lands mid-drag (scrim, `×`, back, a view row, auth lock, mode flip): `style.transform` is empty, `.is-dragging` is absent, no `pointermove` listener remains, and the next open draws the sheet at rest |
| AC17 | The gesture is dismiss-only, additive and touch-safe | `mobile.js`, `style.css` | A drag that ends over a row opens nothing; `.mobile-more-body` still scrolls natively; `touch-action: none` covers only the grabber and the head; `×`, scrim, Esc and back still close; the Capture sheet and the Settings page are unchanged |
| AC18 | Desktop is unchanged | `mobile.js`, `style.css` | Above the breakpoint `openViews` returns at its phone gate (`mobile.js:1349-1351`), no drag listener is attached, and `.is-dragging` matches no element |

---

## 11. Proposals, not applied

| # | Proposal | Why | Cost |
|---|---|---|---|
| P1 | Graph on the phone | It is the one rail item with no phone door; this design excludes it | A touch canvas surface, gestures, and a 3D budget on a phone — a surface of its own |
| P2 | ~~Set the phone order, and unhide views, from the phone~~ — **applied** | It shipped as the phone Settings page's rail editor ([`mobile-settings.md`](mobile-settings.md) §3) | — |
| P3 | Make the slot count configurable | Six is a fixed budget a user might want to spend differently | A config key, a phone settings row, and a re-render path |
| P4 | A session chip on the note (topbar subtitle, or a line under the title) | The active session is named only inside the Sessions list (§1.3), so a reader cannot tell which one they are in without opening it | A third line of chrome in a 52 px bar; the desktop session bar has no phone home |
| P5 | Show a count badge on Sessions | Shows that other sessions have work open | A live count and a second active-state signal |
| P6 | A long-press on a rail icon to jump to its More row | Fewer taps | Invisible gesture; conflicts with text selection |
| P7 | Merge More into the topbar `…` menu on Home | One fewer rail slot | The topbar menu is per-note; the rail is global |
| P8 | The same drag on the Capture sheet | Its grabber is then the only decorative one left, and one gesture across both sheets is easier to learn than one each | One call to the shared attach from `openCapture` plus a test; deferred because Capture saves a draft on close (`mobile.js:339-352`) and needs its own close-order assertion |

---

## 12. What not to build

- A per-view CSS hide rule for the phone. The order and the slot count decide; CSS only boxes the slots.
- A hardcoded "mobile views" allow-list. If a view should leave the rail, the user moves it down.
- A second Sessions list, a Sessions modal, or a phone-only session picker in the topbar.
- More rows for AI or Graph. Neither has a phone surface today; a row that opens nothing is worse than no row. Adding one means building the surface first (P1).
- More rows for actions already on Home (Capture, Continue, Browse). Home is the no-note screen; the rail is global, and the sheet lists only what the rail cannot carry.
- A sheet that also mirrors the five rail views. The rail already shows them, one tap closer.
- Drag reorder inside the More sheet. The order is edited in the phone Settings page with buttons ([`mobile-settings.md`](mobile-settings.md) §4.1); More only shows the result. The grabber drag dismisses only — it never reorders and never pulls a second detent.
- A close animation for the sheet. Every phone close is `display: none`; a close that waits on a transition outlives its own history entry and can dismiss the surface that replaced it (§4.1).
- A velocity or flick rule on the drag. One distance predicate is testable on the host; velocity is not (§4.1).
