# Mobile row menus

**Status:** current spec — handoff for `build`
**Supersedes:** the "read-only on phone" rule for Explorer, Pinned, Bookmarks, Tabs view and the
Sessions page; the phone note in [`../architecture/mobile.md`](../architecture/mobile.md) §6;
the phone rows of [`side-panel-views.md`](side-panel-views.md) §7, [`tabs-view.md`](tabs-view.md) §8
and [`sessions-page.md`](sessions-page.md) §14. Tags view and Sessions view already carry a phone
menu; they are unchanged.

## 1. Decision

On phone the desktop right-click menu is reached through a per-row `…` button. Tapping it opens
the **same item list** the desktop right-click opens, built by the same per-surface function. No
long-press: iOS does not fire `contextmenu` on touch and the docs reject it everywhere
(`mobile-more-sheet.md` §11 P6, `tabs-view.md` §8). The `…` button is the one entry, as in the
shipped tree ([`../architecture/mobile.md`](../architecture/mobile.md) §6).

No new menu module and no server change. `NB.menu` gains one phone presentation mode for
submenus (§4); every surface gains or widens its `…` trigger (§3).

## 2. Trigger contract

- Every phone-trigger that opens a menu is a `<button type="button">` with glyph `⋯`
  (U+22EF), a visible or `aria-label` name `<row name> actions`, and a hit box ≥ 44 × 44. It sits
  at the row's trailing edge, replacing the star, pin and drag handles that the phone hides.
- Shown only in the phone arm (`style.css` phone media query). Desktop keeps right-click and its
  unchanged layout.
- The click handler calls `preventDefault()` and `stopPropagation()` before opening the menu, so
  the row's own click does not fire and `NB.menu`'s document click dispatcher does not close the
  menu it just opened (`sidebar.js:169-176`). `dragstart` is prevented.
- The menu is anchored to the button: `x = rect.right - panelWidth` (or `rect.left` when it fits),
  `y = rect.bottom + 4`, clamped by `NB.menu`. On close via `onClose`, focus returns to the
  button (the existing `MutationObserver` hack in `sidebar.js:1164-1176` is replaced by
  `onClose`).
- The surface keeps its `isPhone()` gate on `contextmenu`. Android long-press therefore stays
  inert and the button is the only entry.
- Write actions keep the write gate the desktop menu already applies (`canWrite()`). A viewer
  sees the same items the desktop shows a viewer; a disabled item keeps its `title` reason.
- When the menu item removes or hides the row (delete, unpin, remove bookmark, close tab), the
  menu closes first (`NB.menu` already closes on pick) and the next row takes focus.

## 3. Surfaces and items

Items are the existing builders; no new labels.

| Surface | File | Trigger | Item list (phone = desktop) |
|---|---|---|---|
| Tree file row | `sidebar.js` | `.tree-more` (shipped) | `treeFileMenuItems` + collapse/delete (`sidebar.js:1058-1118`) |
| Tree folder row | `sidebar.js` | `.tree-more` (shipped) | `treeFolderMenuItems` (`sidebar.js:1088-1105`) |
| Tree root ("New…") | `sidebar.js` | new phone-only trailing row in `#file-tree`, label `New…`, opens `openRootMenu` items | `New file…`, `New folder…`, `Collapse all folders` (`sidebar.js:1182-1195`) |
| Pinned row / pinned folder | `sidebar.js` | new `.tree-more` on `.pin-row` and `.pin-child` | `openPinMenu` items (`sidebar.js:796-811`) |
| Pinned section empty area | `sidebar.js` | the same "New…" row when the inline Pinned section is showing | `Collapse all pinned folders` (`sidebar.js:816-828`) |
| Bookmark row (Explorer top and Bookmarks view) | `bookmarks.js` | new `.bookmark-more` per `.bookmark-row` | `bookmarkMenuItems` (`bookmarks.js:373-388`); the list-end add button stays as shipped |
| Bookmark star toggle | `bookmarks.js:221` | remove the phone refusal | same state write as desktop, gated by `canWrite()` |
| Tabs view row | `tabs-view.js` | new `.tabs-view-more` per row | `NB.tabs.openTabMenu(path, {x, y, anchor, scope, onClose})` (`tabs.js:2373`) so `Tag ▸`, `Move to session ▸`, pin, close and delete all appear |
| Tabs view tag submenu | `tabs.js:1828` | drop the `isPhone()` omission of `Tag ▸` | swatches + `Custom…`; a phone can change a tab's tag |
| Sessions page tab row | `sessions-page.js` | new `.session-card-more` per tab row inside a card | `Move to session ▸` (`sessions-page.js:741-802`) |
| Note body (`#viewer-content`) | `hybrid.js` | unchanged | desktop-only; the phone keeps the browser long-press menu (`spellcheck.md`) |

The multi-selection item (`Move N items to…`) stays desktop-only; phone has no multi-select and
none is added.

## 4. Phone presentation of `NB.menu`

The desktop floating panel stays as shipped (`../architecture/context-menus.md` §2–§5). In the
phone arm (`NB.mobile.isOn()` or the same media query — pick one check in `menu.js`, state it):

- Panel width `min(280px, 100vw - 16px)`, items 44 px minimum, type 15 px, padding 12 px, the
  existing `.context-menu` colours and radius. Long lists scroll inside the panel
  (`max-height: 100dvh - 16px`); the panel is anchored at the `…` button and clamped.
- **Submenu = drill-in, not flyout.** A submenu item shows `›`; tapping it replaces the panel
  content with the child level and adds a first row `‹ <parent label>` that returns to the parent
  level with focus on the item that opened it. The panel keeps the same box and anchor; no
  side-by-side flyout, no hover grace on phone. Two levels (`Tag ▸` has only one child level;
  `Move to session ▸` one) may nest; Back unwinds one level at a time.
- Outside tap, back gesture via `NB.mobile` layer order (menu still closes first,
  `mobile.js:382-386`), and `Esc` close the whole menu from any level.
- ARIA: the drill-in panel keeps `role="menu"`; the Back row is a normal button
  `aria-label="Back to <parent label>"` first in the panel.

## 5. States

- **Viewer (read-only):** write items are disabled with the desktop title reason, or hidden where
  the desktop already hides them; read items (Open, Copy path, Copy link, Show in file sidebar,
  Expand/Collapse) still work.
- **Row removed by another client:** the menu opens as empty of that path and the item fails the
  usual way; no special state.
- **No folders in tree:** `Collapse all folders` remains omitted, as desktop.
- **Menu open while the drawer closes or the layout switches to desktop:** `NB.menu.close()` is
  called by the existing drawer-close path; desktop layout closes the menu on resize placement
  re-run only if it no longer fits — no new rule.

## 6. Acceptance criteria

| # | Criterion | Check |
|---|---|---|
| AC1 | At 390 px width every row in Explorer (file, folder, pinned), Bookmarks, Tabs view and Sessions page shows a visible `…` button ≥ 44 × 44 | phone browser suite measures |
| AC2 | Tapping `…` on a tree file row opens a menu whose enabled labels equal the desktop right-click list for the same row | jsdom DOM test |
| AC3 | Tapping `…` on a tree folder row offers `Pin folder` / `Unpin folder`, `New file…`, `New folder…`, `Rename / Move…`, `Copy…`, `Delete` (per state) | jsdom |
| AC4 | `Pin folder` and `Add bookmark` from the phone update the shared state the desktop reads (config `pinnedFolders` / bookmarks), same as desktop | jsdom |
| AC5 | Bookmarks view row `…` offers the bookmark menu and remove/add bookmark works on phone from any menu when `canWrite()` | jsdom |
| AC6 | Tabs view row `…` opens the full tab menu including `Tag ▸` and `Move to session ▸` | jsdom |
| AC7 | In phone presentation a submenu replaces the panel, has a Back row, and Back restores the parent with focus on the opener item | jsdom + 390 px browser |
| AC8 | The "New…" trailing tree row opens root items `New file…`, `New folder…`, `Collapse all folders` | jsdom |
| AC9 | Android/desktop `contextmenu` on phone rows still does nothing; no long-press listener exists | jsdom + browser touch test |
| AC10 | Desktop layout and desktop menus are unchanged at ≥ 1280 px | browser desktop suite |
| AC11 | A viewer's menu disables or hides write actions; read actions still work | jsdom with read-only role |
| AC12 | Existing phone tests are updated: the tree `…` label list is no longer exactly `Open / Copy link / Copy path` (`tests/dom/test_dom.js:51117`) | `npm test` |

## 7. Implementation map

- `static/js/menu.js`: phone mode detection, drill-in submenu with Back row and focus restore,
  `onClose` already exists (`menu.js:72`).
- `static/js/sidebar.js`: `openRowMenu` uses the desktop builders; add `…` to pin rows; add the
  phone "New…" row; replace the `MutationObserver` focus return with `onClose`.
- `static/js/bookmarks.js`: row `…`, phone toggle.
- `static/js/tabs-view.js`: row `…`; `tabs.js`: drop the phone omission of `Tag ▸`.
- `static/js/sessions-page.js`: card `…`.
- `static/css/style.css`, phone arm: `.tree-more`, `.bookmark-more`, `.tabs-view-more`,
  `.session-card-more`, menu and drill-in rules.
- `tests/dom/test_dom.js` (mobile block) and `tests/browser/test_mobile_browser.js`: AC1–AC12.

No change to `app.py`, no new API, no config key. No hardware verification: all checks run on the
host (`npm test`, `npm run test:browser:mobile`).
