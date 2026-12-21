# Phone settings — a full page, four segments, the activity-bar editor and wallpaper

Status: Current spec. Theme, text size, server status and Sign out ship today, inside a bottom sheet;
this document hands off the full-page surface, the segmented header, the wallpaper rows and the
activity-bar editor.

Mockup: [`mobile-shell-mockup.html`](mobile-shell-mockup.html) — board 5a (Appearance), 5b (Rail, with
the `More` divider and the `Hidden` group), 5c (Wallpaper) and 5d (Server + a viewer), dark and light.

Surface: `#mobile-settings`, a full-page surface built by `mobile.js` on every open. It is not the
desktop Settings modal (`settings-modal.md` §9.3).

Normative sources: [`mobile-shell.md`](mobile-shell.md) owns the page frame, header and the mode
switch; [`guidelines.md`](guidelines.md) is the rulebook; [`foundations.md`](foundations.md) owns every
token; [`controls.md`](controls.md) owns control states, the select, tabs and ARIA; [`activity-bar-order.md`](activity-bar-order.md)
owns the desktop control over the same two config keys; [`mobile-more-sheet.md`](mobile-more-sheet.md)
owns the rail slot budget the editor edits and the More sheet the overflow lands in.

Abbreviations: `style.css` = `static/css/style.css`; `mobile.js` = `static/js/mobile.js`;
`activity.js` = `static/js/activity.js`; `settings.js` = `static/js/settings.js`; `app.js` =
`static/js/app.js`; `index.html` = `templates/index.html`.

---

## 1. What the page is for

One full page holds the phone's preferences. It writes **server-wide** config: a change on the phone
applies to every device using this server, and a viewer can change none of it.

Four segments, one visible at a time, so nothing is two screens down:

| Segment | Contents | Writes | Source |
|---|---|---|---|
| **Appearance** | Theme (Auto / Dark / Light), Accent (8 rainbow swatches), Text size (S / M / L / XL) | `theme`, `accent`, `fontSize` | `mobile.js:791-821`; `app.js:2215-2216`; Accent: [`themes.md`](themes.md) §5.2 |
| **Rail** | the phone rail: order and visibility | `sidebarOrder`, `sidebarHidden` | `activity.js:844-851`; `app.js:2241-2268` |
| **Wallpaper** | Pattern (None / Lines / Grid), Colour (select), Intensity (Subtle / Medium / Bold), Scroll (Scroll / Fixed) | `wallpaper`, `wallpaperColor`, `wallpaperIntensity`, `wallpaperScroll` | `app.js:599-616`, `:2284-2290` |
| **Server** | origin · Online / Offline, the server-wide note, Sign out (auth only) | none | `mobile.js:999-1025`, `:837-854` |

Rules:

1. **One writer gate.** `canWrite()` (`!authStatus.enabled || role === "admin"`, `auth.js:225-228`)
   decides every control. `POST /api/config` is `@admin_required` (`app.py:2164-2166`), so an
   ungated control would apply locally, be refused with a 403 that only `console.warn`s
   (`app.js:1433`), and revert on reload. A viewer sees `Admin only` in the row, as theme and text
   size already do (`mobile.js:797-821`).
2. **Every write is a named key.** The phone persist path is a read-merge-write of the named keys
   only (`app.js:1418-1436`); a keyless `persistConfig()` writes nothing on a phone. The four
   wallpaper setters are keyless today (`app.js:2284-2290`) and must be keyed. `sidebarOrder` and
   `sidebarHidden` already are (`app.js:2253`, `:2267`). No key is in `WORKSPACE_STATE_KEYS`
   (`app.js:36-40`), so none needs the workspace-state route and none is embedded for first paint.
3. **A full page, four segments.** The surface covers the viewport, so its height never depends on the
   panel: the header and the 44 px tab strip sit still, and only the panel below them scrolls. The
   Rail panel is a first-class destination, one tap from opening Settings, and it fits without
   scrolling at 390. Four segments is the whole set; there is no fifth.
4. **No new page, no new layer.** Every control is built by `buildSettings()` (`mobile.js:780-857`)
   inside the existing surface. A nested layer for any segment would inherit the Settings history
   entry, cost the trap/`focusOpener`/auth-close branches, and leave back landing on the note.
5. **A tap changes something visible.** No control requires a drag, a hover, a long-press or a
   keyboard. Every target is at least 44 × 44 (`--m-hit`).

### 1.1 Wallpaper

The rows offer the desktop's choices in the desktop's order (`index.html:1081-1179`), driven through
`NB.app.setWallpaper*` so a change applies immediately.

- The pattern is painted on the wallpaper host: `#viewer-content`, or `#viewer-scroll` when Scroll is
  Fixed (`app.js:567-586`; `style.css:3030-3070`). The phone reader is that element; the phone arm
  does not override the pattern.
- **Colour is a native select, not a five-option strip.** Five options with the shipped strip's 12 px
  padding need ~326–358 px; the body is 358 at 390, 343 on a 375 phone and 288 at 320, so the strip
  would clip or force a sideways scroll. The select mirrors the shipped select face
  (`.search-panel-select`, `style.css:4984-5005`) — `--surface-well`, `1px --border-strong`, the native
  arrow with 24 px right padding — with the phone's `--m-hit` height, `--radius-sm` and a full-column
  width. `controls.md` §2.5 owns the select; a native one is the contract, a custom one is not.
- **Stated limitation, not a defect:** the page covers the viewport, so the reader is never visible
  while a wallpaper control is in reach. The pattern is judged after closing Settings. Do not add a
  live preview, a split view or a detent that leaves a strip of reader; that is a different surface,
  not a settings page.

### 1.2 The activity-bar editor

The phone rail is the first five **visible** views of the saved order, then More
(`activity.js:96`, `:241-252`). The editor edits that projection directly, which is why it has value
on the phone at all: the order decides what is one tap away.

---

## 2. Anatomy

```
#mobile-settings                      full page: inset 0, height 100dvh, no grabber
├── .mobile-settings-head             Settings + ×  (52 high, close 44, safe-area top)
├── .mobile-settings-tabs             role="tablist" aria-label="Settings sections", 44 high
│   ├── button[role=tab] "Appearance"  aria-controls the panel, roving tabindex
│   ├── button[role=tab] "Rail"
│   ├── button[role=tab] "Wallpaper"
│   └── button[role=tab] "Server"
├── p.sr-only#mobile-rail-status      role="status" — outside every panel, never rebuilt
└── .mobile-settings-body             the active role="tabpanel", scrolls
    ├── #mobile-panel-appearance      Theme [Auto|Dark|Light] · Accent (8 swatches) · Text size [S|M|L|XL]
    ├── #mobile-panel-rail            note + .mobile-rail-section
    │   ├── .mobile-rail-list
    │   │   ├── .mobile-rail-row[data-view]      icon · label · ↑ · ↓ · Hide   × 1..n
    │   │   ├── .mobile-rail-sep[role=separator] "More"  after the 5th visible row, when n > 5
    │   │   └── .mobile-rail-row[data-view]      × the remaining visible rows
    │   ├── .mobile-settings-group.is-sub        "Hidden"                 only when a view is hidden
    │   └── .mobile-rail-row.is-hidden[data-view]  icon · label + destination · Show
    ├── #mobile-panel-wallpaper       group label "Wallpaper" + 4 rows
    │   └── Pattern · Colour (select) · Intensity · Scroll   — labels short, controls in one column
    └── #mobile-panel-server          Server row, the server-wide note, Sign out
```

| Part | Value | Token / source |
|---|---|---|
| Surface | `position: fixed; inset: 0`, `height: 100dvh`, radius 0, `--surface-panel`, z 600; `padding-top: env(safe-area-inset-top)`, left/right insets on the head and body; no grabber (the shared scrim still paints behind the opaque page and is invisible) | `--z-sheet`, `--surface-panel` |
| Tab strip | 44 high, `--surface-panel`, 1 px bottom `--border`, four equal `flex: 1 1 0` buttons, gap 0; label `--text-ui`, `--text-muted`; selected: `--text-primary`, 600, and a 2 px `--accent` underline on the bottom edge | `.mobile-settings-tabs`; `--m-hit`, `--text-ui`, `--accent` |
| Panel body | `padding: 0 16px calc(8px + env(safe-area-inset-bottom))`, `overflow-y: auto`, `overscroll-behavior: contain`; only the active panel is visible | `.mobile-settings-body`, `style.css:9421-9426` |
| Group label | `.mobile-settings-group`: `padding: 12px 0 4px` (the body already insets 16), `--text-xs`, 600, `.08em`, uppercase, `--fg-muted`; `.is-sub` adds `padding-left: 12px` | `--text-xs`; a raw `12px` would raise the typography ratchet |
| Settings row | `min-height: 52px`, gap 12, 1 px bottom border, label 15 px, `flex: 1 1 auto`, `white-space: nowrap` | `.mobile-settings-row` / `.mobile-settings-label`, `style.css:9427-9435` |
| Control column | every Appearance and Wallpaper row is `display: grid; grid-template-columns: minmax(0, 1fr) 198px; column-gap: 12px`; the control fills the second column, so all of them share one left edge and one width. 198 is the widest natural control (Intensity, three options) | this document |
| Segmented strip | inline flex, 1 px border, radius 8, each button `--m-hit` high, 13 px, `--accent` on; in the control column the strip is `width: 100%` and its buttons `flex: 1 1 0` with `padding: 0 4px` — the shipped 12 px would make `Medium` need 76 px inside a 66 px button; `role="group"` **with an `aria-label`** naming the setting | `.mobile-settings-seg`, `style.css:9437-9454`; `mobile.js:727-749` |
| Select | `width: 100%` of the 198 column, 44 high, `--surface-well`, `1px --border-strong`, `--radius-sm`, `--text-ui`, native arrow, 24 px right padding; a real `<label for>` names it | `.search-panel-select` face, `style.css:4984-5005` |
| Rail row | `.mobile-settings-row.mobile-rail-row`: 52 min-height, `flex-wrap: nowrap` | this document |
| Rail row icon | 24 × 17 box, sprite, `--fg-muted`, `aria-hidden` | `.mobile-more-icon`, `style.css:9511-9519` |
| Rail row label | 15 px, `flex: 1 1 auto`, `min-width: 0`, `nowrap` + ellipsis | `.mobile-more-label`'s declarations, `style.css:9521-9527` |
| Action cluster | right-aligned, three 44 × 44 buttons with 4 px gaps (140 wide); ↑ and ↓ icon buttons, Hide a text button | `--m-hit` |
| Control order | `↑`, `↓`, `Hide` — the order controls sit before the destructive one, so a right-handed thumb does not graze Hide reaching for ↓ | this document |
| Divider | 28 high (8 / 8 pad, a 1 px `--border` line either side of the word `More`), `--text-xs` on `--fg-muted`, `role="separator"`, `aria-label="Rail ends here; the rest are in More"` | `--border`, `--text-xs` |
| Hidden row | 52; two lines: name 15 / 1.3, then the destination at `--text-xs` on `--fg-muted`; one `Show` button | `--text-xs`, `--fg-muted` |
| Rail status | `.sr-only`, `role="status"`, one text node replaced; outside every panel and never rebuilt | `style.css:4772-4781` |
| Note paragraph | 12 px, muted, `margin: 10px 0 14px` (allowlisted literal) | `.mobile-settings-note`, `style.css:9455` |
| Sign out | full width, 44 high, transparent, `--danger` border and text | `.mobile-signout`, `style.css:9408-9415`, `:9467-9472` |

At 390 the panel content is 358. The page is fixed: 844 − 52 (head) − 44 (tabs) = a 748 body, so the
Rail panel (502) fits with 246 px to spare and no panel scrolls at 390. A safe-area top subtracts 1:1
from the body. On a 320 × 568 phone the body is 472 and the Rail panel scrolls by ~43.

The control column is 198: at 390 it runs x 176 → 374 with a 148 px label column; at 320 it runs
106 → 304 with a 78 px label column. The four row labels are short by construction — `Pattern` (52),
`Colour` (50), `Intensity` (55), `Scroll` (45) — so every row stays on one line at 320 and neither
panel grows: Appearance 104, Wallpaper 236. The group label `Wallpaper` above them supplies the context
the row label drops; each control's `aria-label` still carries the full name (`Wallpaper colour`), so
the accessible name is unambiguous and contains the visible word.

At the XL text size the fixed 66 px button ellipsizes `Medium` (it measures 67.6). That is the same
fallback the tab strip uses; the control keeps its accessible name.

The four tab labels are `Appearance` (longest), `Rail`, `Wallpaper`, `Server`. In a 97.5 px column at
390 they clear by at least 12 px a side; at 320 (80 px columns) `Appearance` clears by ~4 px, which is
why the label is `--text-ui` and not 13 px. At the XL text size the root scale grows 1.3× and
`Appearance` no longer fits: the label ellipsizes, and the tab keeps its full `aria-label` so the
accessible name never shortens.

The rail row spends 24 (icon) + 24 (two 12 px gaps) + 140 (actions) = 188, leaving **170** for the
label; `Pinned folders` measures ~95. At 320 (288) the label shrinks and ellipsizes.

**The control column replaces the flex row** for Appearance and Wallpaper: those rows are a two-column
grid, the label in the first column and the control in the second, so every strip and the select share
one left edge and one width. The rail row keeps the shipped flex layout (icon · label · actions) and
opts out of wrapping, because its actions must not leave the label's side. No row wraps at any width
from 320 up; below 320 the page is not a supported target.

**No new foundation token and no new literal.** The surface adds three classes — `.mobile-settings-group`, `.mobile-settings-tabs`, `.mobile-settings-row.is-control` — and one component variable, `--m-control-col: 198px`, which is the widest natural control (Intensity, three options). It reuses `.mobile-settings-row`, `.mobile-more-icon`, `.mobile-more-label`,
`.mobile-settings-seg`, `.mobile-settings-note`, `.mobile-settings-admin` and `.mobile-signout`. The
typography ratchet (`tests/static/test_typography.js`) sees no new `font-size`.

The group label repeating the first row's name — `Wallpaper` over `Wallpaper` — is the desktop's own
pattern for this group (`index.html:1141-1152`) and stays: the label names the section, the row names
the control.

---

## 3. The rail editor's model

The page renders from one accessor, so `mobile.js` never carries a copy of the phone's exclusions.

| Value | Definition | Source |
|---|---|---|
| `items` | `NB.activity.phoneBarItems()` — every registered view except `PHONE_OFF_VIEWS` (`ai`, `outline`), in bar order, in the `barItems()` shape (`id`, `label`, `icon`, `hidden`, `side`) | new; `activity.js:101`, `:844-851` |
| visible | `items.filter(i => !i.hidden)` — exactly the phone rail followed by More | `activity.js:241-252` |
| hidden | `items.filter(i => i.hidden)` | `activity.js:255-266` |
| `slots` | `NB.activity.railSlotLimit` — 5 | `activity.js:96` |
| rail ids | `NB.activity.railViews()` | `activity.js:241-244` |

The registration order behind the default bar is Explorer, Sessions, Pinned folders, Bookmarks,
Recent files, Search, AI Assistant, Tabs, Tags, Outline (`activity.js:1918-1990`). AI and Outline are
the two the phone excludes, so the default phone list is eight: Explorer, Sessions, Pinned folders,
Bookmarks, Recent files, Search, Tabs, Tags.

Rules:

1. **The order is the order.** Upstream, hidden views keep their saved position
   (`activity-bar-order.md` §1 rule 5). The phone list shows the visible subsequence in bar order, so
   moving a row moves it relative to the other visible views. A hidden view, or a phone-off view,
   between the two rows also changes its relative position — the desktop drag does the same and
   nothing on the phone shows it.
2. **The divider is a count, not a fixed row.** It sits after the `slots`-th visible row and only
   exists when `visible.length > slots`. Hide and Show move it, by design.
3. **No side control.** The phone has one rail; `sidebarSide` is a desktop setting and is not written
   from here.
4. **No drag.** Touch drags are off in the phone shell (`architecture/mobile.md` §4); the two arrows
   are the only reorder control and they are ordinary buttons.
5. **No AI, no Outline.** `PHONE_OFF_VIEWS` has no phone surface (`activity.js:101`, `:444`, `:558`),
   so neither the list nor the `Hidden` group can show one. One of them hidden from the desktop can
   only be restored there.

---

## 4. Behaviour

### 4.0 Segments

| Step | What happens |
|---|---|
| Open Settings | `Appearance` is selected; the module keeps `settingsTab` so reopening within the page returns to the last segment, as the desktop modal does with `activeTab` (`settings.js:158`, `:164-175`). A reload resets to `Appearance`; there is no new storage |
| Tap a tab | that panel unhides, the others get `hidden`; `aria-selected` and the roving `tabindex` follow; focus stays on the tapped tab |
| ← / → / Home / End on a tab | move the selection and focus, wrapping at the ends (`settings.js:178-191` is the desktop precedent) |
| Panels | all four are built when the page opens; only one is visible. Switching segments never rebuilds a panel, so a half-finished list edit survives a look at Wallpaper |
| Close | the page closes; the selected segment is remembered for the next open in this page |

### 4.1 Move up / down (Rail)

| Step | What happens |
|---|---|
| Tap ↑ on row *i* (i > 0) | `NB.app.moveSidebarView(id, visible[i-1].id, /* before */ true)` |
| Tap ↓ on row *i* (i < n-1) | `NB.app.moveSidebarView(id, visible[i+1].id, false)` |
| Write | `setSidebarOrder` normalises the full id list, calls `NB.activity.setBarOrder()` (the rail re-renders live), and persists `["sidebarOrder"]` with a keyed write (`app.js:2241-2253`) |
| No-op | `moveSidebarView` returns `false` when the resolved order is unchanged; the caller then rebuilds nothing, focuses nothing and announces nothing (the desktop drop guard, `activity-bar-order.md` §5) |
| Re-render | only `.mobile-rail-section` — the list, the divider **and** the `Hidden` group, because a move can change a hidden view's destination line (§4.3). The panel's `scrollTop` and `#mobile-rail-status` are untouched |
| Focus | the moved row's same-direction button when it is still enabled; otherwise its opposite arrow; if both are disabled (a one-row list), its `Hide` button. `preventScroll` |
| Announce | `<View> moved to position <n> of <m>, on the rail.` or `…, in More.`, n/m counted on the visible list after the move |
| Ends | ↑ disabled on the first visible row, ↓ on the last (native `disabled`); a disabled button leaves the tab order |

The move is a full-list splice, so it is the same operation the desktop drag performs
(`settings.js:619-634`). Because the source lands adjacent to the neighbour the phone passed, its
position in the visible subsequence is always exactly one step either side of it, whatever sits
between them in the full order.

**Focus must never land on a disabled button.** The move that takes a row to the top disables that
row's ↑; a `focus()` on it is a no-op, `activeElement` falls to `<body>`, and the next Tab leaves the
`aria-modal` surface. The fallback in the table above is the rule, not a nicety.

### 4.2 Hide

| Step | What happens |
|---|---|
| Tap Hide on a visible row | `NB.app.toggleSidebarHidden(id)` adds the id to `sidebarHidden` and persists `["sidebarHidden"]` (`app.js:2255-2267`) |
| Re-render | `.mobile-rail-section`: the row leaves the visible list and appears in the `Hidden` group with `Show`; the divider moves up one row |
| Rail | the icon leaves the bar. If the view was in the first `slots`, the next visible view takes the slot — that is the promotion, not a bug |
| Active view | if it was the active view, `activity.js` activates the first visible view **the phone can host** (see the reconcile fix below); if none is left on that side, the shipped empty-side path runs and the drawer closes |
| Focus | the moved row's `Show` button in `Hidden` |
| Announce | `<View> hidden.` plus ` <Next> is now on the rail.` when the hide promoted a view into the rail |

**The reconcile fix.** `activity.js`'s `reconcileHiddenActiveSide` picks the first visible view on the
side (`activity.js:279-300`). On the phone that can be `ai` or `outline`, which `activate()` refuses
(`activity.js:444`), leaving no active view while the drawer still shows the hidden one. The reconcile
must skip `PHONE_OFF_VIEWS` when `isPhone()` — one predicate — so hiding the active view always lands
on a view the phone can show, or on the empty side.

### 4.3 Show

| Step | What happens |
|---|---|
| Tap Show in the `Hidden` group | the id leaves `sidebarHidden`; the view returns at its saved position |
| Destination | the second label line states it before the tap: `Shows on the rail` when its count of visible predecessors is below `slots`, otherwise `Shows in More`. Recomputed on every rebuild, so a move that crosses the hidden view corrects it |
| Eviction | a view that shows into the rail pushes the last rail view into More. The destination line is the warning; no confirmation dialog |
| Focus | that row's `Hide` button in the visible list |
| Announce | `<View> shown, on the rail.` or `<View> shown, in More.` |

The `Hidden` group is empty and absent when nothing is hidden. It is the only place a hidden view can
be restored on the phone; the desktop list restores it at the same saved position
(`activity-bar-order.md` §6).

### 4.4 Viewer

| Segment | Viewer |
|---|---|
| Appearance | two rows, each label + `Admin only` (shipped) |
| Rail | one row, label `Rail`, `Admin only`; the hint stays, because it explains the rail; no list, no status write |
| Wallpaper | four rows, each label + `Admin only` |
| Server | unchanged — status, note, Sign out |

`Admin only` is a `<span class="mobile-settings-admin">`, not a button: there is nothing to press
(`mobile.js:751-756`).

---

## 5. Focus, keyboard, screen readers

| Requirement | Contract |
|---|---|
| Tab strip | `role="tablist"`, `aria-label="Settings sections"`; each tab `role="tab"`, `aria-selected`, `aria-controls` its panel, roving `tabindex` (0 on the selected tab, `-1` on the rest); ←/→/Home/End move and select, wrapping (`settings.js:178-191`); each tab keeps an `aria-label` with its full word, so an ellipsized label at the XL text size still reads correctly |
| Panel | `role="tabpanel"`, `aria-labelledby` its tab, `tabindex="0"` so a keyboard user can scroll it |
| Every control is a button, except the colour select | ↑, ↓, Hide, Show and the segmented options are native `<button>`s; the colour value is a native `<select>` |
| Accessible names — rail | `Move <view> up`, `Move <view> down`, `Hide <view>`, `Show <view>`; the visible glyph or word alone is ambiguous across rows |
| Accessible names — settings | every strip carries `role="group"` **and** an `aria-label` with the full setting name — `Theme`, `Text size`, `Wallpaper pattern`, `Wallpaper colour`, `Wallpaper intensity`, `Wallpaper scroll` — even though the visible row label is the short word; the select is named `Wallpaper colour`. The visible label is contained in the accessible name (WCAG 2.5.3). The Appearance panel has no group label — the tab names the section (`mobile.js:727-730` sets the role and no name today) |
| Position | each rail button's name carries the view, so one stop is self-describing; the index comes from the live region after a move, not from `aria-posinset`. The desktop list keeps `aria-posinset` for its ten rows (`activity-bar-order.md` §7) |
| Disabled | the first ↑ and the last ↓ are `disabled`; a disabled button leaves the tab order, and no focus rule may target one (§4.1) |
| Focus after a move | the same-direction arrow if enabled, else the opposite arrow, else `Hide` |
| Focus after Hide | the row's `Show` button in `Hidden` |
| Focus after Show | the row's `Hide` button in the visible list |
| Focus after a strip pick | the picked button keeps focus; a pick only toggles the strip in place (`mobile.js:737-745`) |
| Focus paint | the strips and rail actions take the 2 px ring at a negative offset; the select takes `--accent` border + a 3 px `--accent-soft` halo, the shipped field idiom (`style.css:5001-5005`). Two idioms, one control layer — do not "unify" them |
| Live region | `#mobile-rail-status`, `role="status"`, `.sr-only`, outside every panel so a hidden panel can never swallow an announcement; every move, hide and show writes one sentence |
| Instructions | the note at the top of the Rail panel is read once: the first five are on the rail, the rest are in More |
| Sheet trap | unchanged: the existing phone trap covers `settings` and now includes the tab strip (`mobile.js:1357-1374`) |
| Close | the close button returns focus to the opener the surface recorded (`mobile.js:273-280`) |

---

## 6. Copy

| Where | Text |
|---|---|
| Tabs | `Appearance`, `Rail`, `Wallpaper`, `Server`; tablist `aria-label`: `Settings sections` |
| Rail note | `The first five are on the rail; the rest are in More.` |
| Divider | `More`; `aria-label="Rail ends here; the rest are in More"` |
| Row controls | `↑`, `↓`, `Hide`, `Show`; `aria-label` / `title` as in §5 |
| Destination line | `Shows on the rail`, `Shows in More` |
| Wallpaper rows | group label `Wallpaper`; rows `Pattern`, `Colour`, `Intensity`, `Scroll`; accessible names `Wallpaper pattern`, `Wallpaper colour`, `Wallpaper intensity`, `Wallpaper scroll` |
| Server-wide note | `Appearance and rail settings are saved on this server and apply to every device.` |
| Viewer | `Admin only` |
| Announcements | `<View> moved to position <n> of <m>, on the rail.` · `<View> moved to position <n> of <m>, in More.` · `<View> hidden.` · `<Next> is now on the rail.` · `<View> shown, on the rail.` · `<View> shown, in More.` |

`Hide` removes a view from the bar; it does not delete the view or its position. Do not write
"remove" or "delete" for it. `Rail` is the phone's word for the activity bar; the desktop keeps
`Activity bar` (`activity-bar-order.md` §10).

---

## 7. Implementation map

| File | Change |
|---|---|
| `activity.js` | add `phoneBarItems()` (barItems minus `PHONE_OFF_VIEWS`) and `railSlotLimit` to `NB.activity` (`:844-865`); make `reconcileHiddenActiveSide` skip `PHONE_OFF_VIEWS` when `isPhone()` (§4.2) |
| `app.js` | add `NB.app.moveSidebarView(viewId, targetId, before)` → `true` when it wrote, `false` when unchanged, and `NB.app.toggleSidebarHidden(viewId)`, next to `setSidebarOrder` (`:2241-2268`), moved from `settings.js:619-657`; key the four wallpaper setters (`:2284-2290`); keep `getWallpaperScroll` beside the other three getters |
| `settings.js` | `moveSidebarViewTo` and `toggleSidebarHidden` become calls to the two `NB.app` functions; the existing re-render, focus and announcement run **only when the call reports a change** (`:619-657`) |
| `mobile.js` | `buildSettings()` builds the tab strip, the four panels and the module-level `settingsTab`; `sheetHead()` gains a no-grabber option for this surface (`:761-778`); add `renderRailSection()` (rebuilds `.mobile-rail-section` only), `moveRailView()`, `toggleRailView()` and the status write; `segmented(options, current, onPick)` gains a first `label` argument for the group's `aria-label` (`:727-749`); read the wallpaper values through `getWallpaper*` (`:780-857`) |
| `index.html` | add `#nb-icon-arrow-up` and `#nb-icon-arrow-down` beside `#nb-icon-chevron-left` (`:222-227`); no chevron symbol is needed for the select |
| `style.css` | inside the phone arm only: `#mobile-settings` becomes `inset: 0; height: 100dvh; border-radius: 0; max-height: none; padding-top: env(safe-area-inset-top)` (the shared sheet rule keeps the other two sheets); then `.mobile-settings-tabs`, `.mobile-settings-group` (+ `.is-sub`), `.mobile-rail-row` (`nowrap`), `.mobile-rail-btn` (44 × 44), `.mobile-rail-sep`, the hidden destination line, `white-space: nowrap` on `.mobile-settings-label`; every value an existing token |
| `tests/dom/test_dom.js` | the phone-settings block (`:47880-47935`) gains the cases in §8 |
| `tests/browser/test_mobile_browser.js` | the 390 × 844 pass switches segments, moves a row, hides and shows it; the 320 pass asserts no horizontal overflow in any panel |

Desktop is untouched outside `app.js` and `settings.js`, whose behaviour is identical after the move.
No server change; no config key is added.

---

## 8. Acceptance criteria

| # | Criterion | Files | Observable |
|---|---|---|---|
| AC1 | Four segments, one panel at a time | `mobile.js` | `Appearance`, `Rail`, `Wallpaper`, `Server`; exactly one `[role=tabpanel]` visible; each panel holds the rows in §1 |
| AC2 | The Rail panel fits without scrolling at 390 | `mobile.js`, `style.css` | The page is `100dvh`; the body is 748 and the Rail panel 502, 246 px spare; at 320 × 568 the body is 472 and only the panel scrolls |
| AC3 | Tabs are a real tablist | `mobile.js` | `role=tablist`/`tab`/`tabpanel`, `aria-selected`, roving `tabindex`, `aria-controls`/`aria-labelledby`; ←/→/Home/End select and wrap; focus stays on the tab |
| AC4 | The segment survives a reopen in the page | `mobile.js` | Close on Rail, reopen: Rail is selected; reload: Appearance |
| AC5 | Wallpaper applies and persists | `mobile.js`, `app.js` | Picking `Grid` puts `.wallpaper-grid` on the wallpaper host (`#viewer-content`, or `#viewer-scroll` when Scroll is Fixed); the next flush POSTs `wallpaper: "grid"` in a complete merged blob; the desktop keys survive |
| AC6 | A named key is written, never a keyless save | `app.js` | On the phone, a wallpaper pick issues exactly one read-merge-write naming `wallpaper` (or `wallpaperColor`, …); no keyless POST |
| AC7 | Colour is a select in the same column | `mobile.js`, `style.css` | The row is one 44 px `<select>` filling the 198 px control column, named `Wallpaper colour`; at 320 and 390 no panel has horizontal overflow |
| AC8 | Every control is gated | `mobile.js` | With auth on and role `viewer`, the Appearance, Rail and Wallpaper segments read `Admin only` and no control is a button |
| AC9 | The list is the phone's views | `mobile.js`, `activity.js` | Eight rows in the registration order; AI and Outline appear in neither the list nor `Hidden` |
| AC10 | The divider is after the fifth visible row | `mobile.js` | With eight visible views the divider follows row 5; with five or fewer it is absent; hiding a rail view moves it up |
| AC11 | ↑/↓ move one visible row and persist | `mobile.js`, `app.js` | Tapping ↓ on row 1 swaps it with row 2, the rail re-renders in the new order, and `sidebarOrder` is posted; a hidden or phone-off view between them never absorbs the tap |
| AC12 | Ends are disabled and focus never lands on one | `mobile.js` | ↑ on row 1 and ↓ on the last row are `disabled`; after ↑ on row 2, focus is on that row's ↓, not `<body>`; the trap holds on the next Tab |
| AC13 | Hide and Show are live and recoverable | `mobile.js`, `activity.js` | Hide removes the icon and the row reappears under `Hidden`; Show restores the icon at its saved position |
| AC14 | Hiding the active view lands on a phone view | `activity.js` | With Search active and every earlier view hidden, the active view becomes Tabs, not AI; no drawer opens onto a view with no rail icon |
| AC15 | Show states its destination and may evict | `mobile.js` | A hidden view whose visible index is below 5 reads `Shows on the rail`; showing it moves the 5th rail view into More; a move across it corrects the line |
| AC16 | Focus and scroll survive a rebuild | `mobile.js` | After ↓, `document.activeElement` is the moved row's ↓; after Hide it is its `Show`; the panel's `scrollTop` is unchanged |
| AC17 | Every result is announced | `mobile.js` | `#mobile-rail-status` holds the sentence from §6 and is replaced by nothing; the hide announcement names the promoted view |
| AC18 | Every control has a name | `mobile.js` | Each strip is `role="group"` with its setting's `aria-label`; the select is named by a `<label for>`; each rail button reads `Move <view> up` / `down` / `Hide <view>` / `Show <view>` |
| AC19 | Targets are 44 px and the column is one column | `style.css` | Each tab is 44 high; each rail control ≥44 × 44; the select is 44 high; every Appearance and Wallpaper control starts at the same x and is 198 wide; a tab label ellipsizes at XL without losing its `aria-label` |
| AC20 | Tokens only | `style.css` | The block adds no hex, no px radius, no literal duration, no new `font-size` |
| AC21 | The page is one layer | `mobile.js` | The page covers the viewport; opening it adds one history entry; no tab opens a second surface; back closes it |
| AC22 | Desktop is unchanged | `settings.js`, `activity.js` | The desktop order list still drags, hides and announces as before; a no-op drop stays silent and writes nothing; no `mobile-rail-*` or `.mobile-settings-tabs` element exists above the breakpoint |
| AC23 | The mockup is self-contained | `mobile-shell-mockup.html` | Opens offline, dark and light, at 390 × 844 |

---

## 9. What not to build

| Rejected | Reason |
|---|---|
| One scrolling list instead of segments | It measured 1038 px against a 479 px body; the Rail editor started ~440 px down, and Sign out was two screens away |
| A content-sized bottom sheet with detents | It keeps the reader visible behind short panels, but the tab strip jumps ~190 px between segments and the Rail panel still needs the tallest detent; the full page fixes the frame and gives every panel the viewport |
| Pull-to-expand from the sheet | A second detent needs a drag gesture on the grabber, overscroll handling and its own tests; the grabber is decorative here (the More sheet's grabber dismisses — [`mobile-more-sheet.md`](mobile-more-sheet.md) §4.1 — and this page has none) |
| A second page or a nested layer for any segment | It would inherit the Settings history entry and need the trap, `focusOpener`, auth-close and scrim branches; back would land on the note (§1 rule 4) |
| A fifth segment | Four is the whole set; anything else belongs to a view, not to preferences |
| Remembering the segment across reloads | The desktop modal resets to its first tab; a phone that opens on `Server` after a reload hides the setting the user came for |
| A five-option segmented strip for wallpaper colour | 326–358 px of strip against a 288–343 px body on a 320/375 phone; it clips or scrolls sideways (§1.1) |
| A drag gesture on the rail rows | Touch drags are off in the phone shell; the arrows are the control |
| A `Left` / `Right` control | One rail on the phone; `sidebarSide` is a desktop setting (§3 rule 3) |
| Listing AI or Outline | No phone surface; a row that cannot change anything on this device is dead UI (§3 rule 5) |
| A confirmation dialog for Hide, Show or an eviction | The change is visible, reversible and announced; a dialog on a 52 px row is worse than the mistake |
| A pinned footer holding Sign out | It would take a third band of the page; the `Server` segment is one tap instead |
| A preview pane for wallpaper | The page covers the viewport by contract; judge the pattern after closing it (§1.1) |
| Filtering hidden views out of the editor | They could never be restored on the phone (§4.3) |
| A toast per tap | The row and the rail are the feedback; the status region carries the words (§5) |

---

## 10. Proposals, not applied

| # | Proposal | Why | Cost |
|---|---|---|---|
| P1 | A configurable rail slot count | Six is a fixed budget a user might want to change | A key, a row and a re-render path (`mobile-more-sheet.md` P3) |
| P2 | Unhiding places the view at the end of the phone order | One predictable destination, never an eviction | It rewrites the desktop order as a side effect of a phone tap |
| P3 | A count on the `Hidden` label, `2 hidden` | The group is easy to miss below a long list | One line of copy |
| P4 | Rebuild the page on `auth:status` | An admin can see `Admin only` until Settings is reopened, because the gate is read at build time (`mobile.js:783`) | One listener and a scroll-preserving rebuild; it affects the shipped theme/text-size rows too |
