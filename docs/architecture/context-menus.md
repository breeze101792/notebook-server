# Context menus — shared-menu blueprint

Status: shipped. `NB.menu` (`static/js/menu.js`) is the one menu module;
the three per-surface implementations that §1 inventories are gone from
the tree. §1 is the pre-migration record — its file:line anchors are the
design-time snapshot and are not re-anchored — and §2 onward is the
shipped contract, amended where the build differed (the `onClose`
callback; see §2.2 and §3.3). §4.5 is a later, unbuilt amendment: the hybrid
prose menu. §2.2.1 and §5.2 are a later, unbuilt amendment: the optional
`swatch` item field, added for tab tags. §5.3 is a later amendment, shipped
2026-12-04: viewport boundary placement for the panel and every flyout.

Three independent right-click menus existed before the migration: the
sidebar's (`sidebar.js`, serving tree rows, bookmark rows, and the tree
root), the tab bar's (`tabs.js`), and hybrid mode's formatting menu
(`hybrid.js`, the only one with separators, submenus, keyboard hints, and
keyboard navigation). All three rendered into a `<div class="context-menu">`
styled by one shared CSS block, and all three hand-rolled the same
plumbing: build items, position at the pointer, close on outside click.
The plumbing had already drifted — three different `addMenuItem`
signatures, three different "what counts as outside" scopes, five copies
of the positioning math with two different magic numbers.

The module: `static/js/menu.js` (`NB.menu`). One singleton menu element,
data-driven item descriptors, one document-level close dispatcher.
Surfaces keep what is genuinely theirs — *when* the menu opens, *what*
the items are, and the element that counts as "inside" — and stop
re-implementing *how* a menu works.

Sibling docs: [frontend.md](frontend.md) for the module inventory and
load order, [hybrid-editing.md](hybrid-editing.md) for the hybrid mode
this menu lives in, [table-select.md](table-select.md) for the style of
this document. Load-order and PRECACHE facts cited below were verified
against the templates and harness as of the design date.

---

## 1. Pre-migration state assessment (historical)

### 1.1 Three implementations of one widget

| Concern | sidebar.js | tabs.js | hybrid.js |
| --- | --- | --- | --- |
| Host `<div>` | `#context-menu` (lookup `sidebar.js`) | `#tab-context-menu` (`tabs.js`) | `#hybrid-context-menu` (`hybrid.js`) |
| Open entry | `openMenu` :601, `openBookmarkMenu` :447, `openRootMenu` :664 | `openMenu` :752 | `openMenu` :5695 → `buildMenu` :5540 |
| Item builder | `addMenuItem(label, handler, danger)` :637 | `addMenuItem(label, handler, opts)` :778 | `addMenuItem(label, handler, danger, opts)` :4570 |
| Separators | raw `menuEl.appendChild(document.createElement("hr"))` (×4 in :609-627) | raw `<hr>` :768 | `addMenuSep` :4588 |
| Submenus | — | — | `addSubmenu` :4596, `addSubItem` :4620 (kbd hints) |
| Positioning | inline ×3 (:468-471, :631-634, :674-677) | `positionMenu` :788 | inline :5718-5721 |
| Close | `hideMenu` :645 | `hideMenu` :795 | `hideMenu` :4638 (also clears `.submenu.open`) |
| Close-on-click listener | any click :649 | any click :796 | click outside menu :5747-5749 |
| Close-on-right-click listener | outside `#sidebar` :650-658 | outside `#tab-bar` :797-800 | outside `#viewer-content`, **capture** :5780-5782 |
| Esc | — | — | :5750-5752 |
| Keyboard nav | — | — | Arrow/Enter/Space :5757-5777; Shift+F10 anchor :5704-5717; focus first item :5726-5727 |
| Disabled items | — | `{disabled}` :783 (`btn.disabled` only) | `{disabled, title}` :4574-4583 (also `aria-disabled`) |
| "What was open for" state | `menuCtx` :25 | `menuPath` :750 | — |

### 1.2 Signature drift is real, not hypothetical

The three `addMenuItem` variants cannot be swapped: sidebar takes a bare
`danger` boolean (:637), tabs takes an options object with
`{danger, disabled}` (:778), hybrid takes both a positional `danger`
*and* an options object `{disabled, title}` (:4570). A fourth right-click
menu would have to pick a style and copy a fourth plumbing set. Only
hybrid can express separators, submenus, disabled-with-reason, and
keyboard hints — those features are trapped inside the largest module.

### 1.3 Positioning copy-pasted five times with drifting constants

The clamp `x = Math.min(e.clientX, window.innerWidth − W)` appears five
times: `sidebar.js`, `:631`, `:674` with **W = 190**, and
`tabs.js`, `hybrid.js` with **W = 200**. W is a *guess at the
menu's width*, not a measurement — a menu wider than the guess (long
labels, kbd hints) overflows the viewport's right edge. The y-clamp
(`window.innerHeight − menuEl.offsetHeight − 10`) is correct because it
measures, and it too is copied five times.

### 1.4 Three close scopes, eight document listeners

Each module carries its own global listeners to close *its* menu:
sidebar 2 (:649, :650), tabs 2 (:796, :797), hybrid 4 (:5747, :5750,
:5757, :5780) — eight in total, all firing on every click in the app.
Cross-menu closing works only because every module re-implements the
outside-right-click rule with its own scope: right-clicking the sidebar
while the hybrid menu is open closes the hybrid menu (:5780-5782), and
vice versa (:650-658). Remove any one listener and a menu lingers.

The scopes are also an ordering hazard. The tree-row handler
(`sidebar.js`, :137-139) opens a menu during bubbling; the
document-level `contextmenu` handler then fires with the same target.
It must recognize the target as *inside the sidebar* and not close the
menu the row handler just opened. This exact bug shipped once — the
regression guard at `tests/dom/test_dom.js` asserts the
bookmark menu is **visible** (not merely present) after a row
right-click, with a comment describing the history.

### 1.5 Dead state

`menuCtx` (`sidebar.js`, written :448, :602, :665, cleared :647) and
`menuPath` (`tabs.js`, written :753, cleared :795) are **never
read**. The handlers already capture their target in closures. This is
state that suggests a "menu knows what it was opened for" contract that
does not exist — and that a future maintainer might start relying on
without anyone keeping it correct.

### 1.6 Risk summary

| Risk | Bug class it enables |
| --- | --- |
| Five copies of positioning math | right-edge overflow on wide menus (already latent via W-guesses) |
| Three `addMenuItem` dialects | every new menu copies a fourth dialect; features stay siloed |
| Eight global close listeners, three scopes | menus lingering open; re-introducing the :13217 ordering bug |
| Dead `menuCtx`/`menuPath` | future code reading stale state that nothing maintains |
| Hybrid-only a11y (Esc, nav, `aria-disabled`) | the other menus are permanently keyboard-inaccessible without re-copying |

---

## 2. Proposed abstraction — `NB.menu`

### 2.1 Decisions

- **One module, one element.** `static/js/menu.js` (IIFE, `NB.menu`)
  creates a single host `<div id="nb-menu" class="context-menu" hidden>`
  appended to `document.body` at load. The three per-surface divs in
  `templates/index.html` are deleted. One element makes "two
  menus open at once" *structurally impossible* instead of merely
  forbidden, and deletes an axis of state ("which host is open").
- **The class `.context-menu` is the compatibility contract.** All
  existing CSS (`style.css`) and
  `mermaid-designer.js`'s `closest(".context-menu, …")` keep working
  unchanged. The element is **hidden, never removed** — the designer's
  invoker check relies on the clicked menu button staying connected to
  a `.context-menu` ancestor (see §4.4).
- **Surfaces decide *when* and *what*; the module decides *how*.**
  Triggers (`contextmenu` listeners on rows/tabs/viewer-content),
  `preventDefault` policy, item lists, and the close scope stay at the
  surfaces. Building, positioning, closing, keyboard handling, and the
  outside-close dispatcher move into the module.
- **Data-driven items.** Surfaces pass a plain array of descriptors;
  the module renders DOM. This kills the three imperative builder
  dialects and makes item lists testable as data.

### 2.2 Public API

```js
NB.menu.open({
  owner: "sidebar",          // required string — who opened it (see close())
  x: e.clientX, y: e.clientY, // required anchor point; the module clamps
  scope: sidebarEl,          // required element — "inside" for close-on-right-click
  items: [ /* descriptors, below */ ],
  focusFirst: true,          // optional (hybrid only today): focus first enabled
                              // item so arrows/Enter work without a pointer
  onClose: function (reason) {}, // optional: called with why the menu closed —
                              // "outside" (outside click / right-click, the
                              // default), "esc" (Escape), or "pick" (an item
                              // was chosen). Stored at menu.js, invoked at
                              // menu.js.
});

NB.menu.close();      // close whatever is open (idempotent)
NB.menu.close("hybrid"); // close only if the open menu's owner === "hybrid"
```

Two functions; nothing else. `isOpen` and an `.el` accessor are not
needed — tests select `#nb-menu` and read `.hidden`, exactly as they do
today.

**Item descriptor schema** (one schema, recursive for submenus):

```js
{ label: "Delete",            // string, required (except separators)
  handler: fn,                // runs AFTER the menu closes (order preserved)
  danger: true,               // red text (.danger, style.css)
  disabled: true,             // btn.disabled + aria-disabled + title, no click listener
  title: "No visual editor…", // tooltip / disabled reason
  kbd: "Alt+Up",              // right-aligned <kbd class="context-menu-kbd"> hint
  swatch: "green",            // palette id; an 8 px dot before the label (§2.2.1)
  submenu: [ …descriptors ] } // one flyout level; items recurse
{ separator: true }
```

Every field, as a reference:

| Field | Renders as | Keyboard meaning |
|---|---|---|
| `label` | the button's text | the accessible name, read together with any `kbd` text |
| `handler` | called after the menu closes | `Enter` / `Space` on the row |
| `danger` | `.danger`, red text | none |
| `disabled` | `disabled` + `aria-disabled` + `title`, no listener attached | removed from the arrow walk |
| `title` | the `title` attribute | the disabled reason; a tooltip, not a name |
| `kbd` | a `<kbd class="context-menu-kbd">` **inside the button**, right-aligned | binds nothing, but it **is** part of the computed name |
| `submenu` | `button.submenu` wrapping a nested `.context-menu` | `ArrowRight` and a click open it; `ArrowLeft` closes it |
| `swatch` | `<span class="menu-swatch" data-tag-color="<id>">` before the label | **none** |
| `separator` | `<hr>` | skipped by the arrow walk |

**The accessible name is the button's text content, not `label` alone.** `appendKbd` inserts the
`<kbd>` as a child of the button (`menu.js:269-275`), so a row with a hint computes to
`"label hint"`; no row sets `aria-label`, so nothing overrides it. Two consequences:

- A keyboard hint is announced with the row. That is acceptable — "Copy link Alt+C" reads fine — and
  a surface must not put text in `kbd` that it would not want read aloud.
- A surface that needs a state word in the name can put it there. The tab menu does exactly that:
  its current tag carries `kbd: "Current"`, so the row's computed name is `finance Current`, and a
  DOM test asserts it (`../ui/tab-bar.md` §5.5.1, AC34).

- `icon` is **not** in the schema: no current menu uses icons. Add the
  key when one does; unknown keys are ignored, so the schema extends
  without a migration.
- **Validation at `open()`**: every item must be a separator, a submenu
  parent, disabled, or carry a function `handler` — otherwise
  `open()` throws a `TypeError`. Item lists are static literals per
  surface, so a typo (`hanlder`) fails at the first right-click in dev
  instead of rendering a silently dead button.
- `disabled` renders exactly as hybrid does today (`hybrid.js`):
  `btn.disabled = true`, `aria-disabled="true"`, `title` carried, and
  **no click listener attached**. The designer test at
  `tests/dom/test_dom.js` asserts all three attributes —
  this contract is load-bearing.

### 2.2.1 The `swatch` field (amendment, 2026-11-29)

Added for tab tags: the tab menu's `Tag ▸` flyout and its colour step put a colour dot before
the name ([`../ui/tab-bar.md`](../ui/tab-bar.md) §5.5). Status: **shipped 2026-12-12**.

| Concern | Contract |
|---|---|
| Value | A colour spec: `{kind:"preset", id}` with an id from `TAG_COLOR_IDS` (`static/js/tags.js`), or `{kind:"custom", color}` with a stored hex ([`../ui/tag-colours.md`](../ui/tag-colours.md) §5). A bare id is still accepted as a preset. `rainbowSwatch: true` draws the picker's ring instead |
| Markup | `buildButton` (`menu.js:192-207`) clears the button, appends `<span class="menu-swatch" aria-hidden="true">`, paints it with `NB.tags.paint` (the id, or `custom` plus the two inline properties), then appends the label as a text node. `button.textContent` is still exactly the label, which keeps the existing `textContent` assertions readable |
| Order | The dot is the first child, so it sits at the row's left edge before the label. `kbd` stays last (`appendKbd`, `menu.js:269-275`) |
| Accessible name | The span is empty and `aria-hidden="true"`, so it contributes nothing; the item's name is its label and the colour id is never read aloud |
| Keyboard | **None.** The field adds no stop, no key, no focus target and no `aria-checked`; the row behaves as any other button. It states a colour, it does not report a selection — the current tag is marked with `kbd: "Current"` instead (`../ui/tab-bar.md` §5.5.1) |
| Unknown id | An id with no `--tag-*` token, or a malformed pair, paints `--tag-slate`; the label and the click still work. Same rule as `icon`: unknown keys are ignored, never thrown on |
| Scope | Presentation only. Never on a `submenu` parent, and never the sole carrier of a fact the label does not also state |

### 2.3 Rendering rules (DOM contract preserved)

The module produces byte-identical DOM to today's menus so the CSS block
(`style.css`) and the flyout rules (`:2587-2614`, which key off
`.submenu > .context-menu`) need no changes beyond §5.1:

- plain item → `<button>label</button>`; click = `NB.menu.close(); handler()`
  (close-then-run, as in all three modules today — `sidebar.js`,
  `tabs.js`, `hybrid.js`).
- separator → `<hr>`.
- submenu → `<button class="submenu">label<div class="context-menu">…</div></button>`;
  click on the parent `stopPropagation`s, closes sibling `.submenu.open`,
  and toggles `.open` (ported from `hybrid.js`); hover opens the flyout
  through `.open` with a close grace (§5.1). Flyout items recurse; separators inside flyouts work (hybrid's
  List flyout has one, `hybrid.js`).
- `kbd` → `<kbd class="context-menu-kbd">` appended inside the button —
  styled by `style.css`, available at top level and in
  submenus alike (the rule is class-based).
- `swatch` → an empty `<span class="menu-swatch" data-tag-color="<id>" aria-hidden="true">`
  before the label, so `textContent` is unchanged. It is not an `icon`:
  it carries a palette id, not a glyph, and it has no keyboard meaning
  (§2.2.1).
- `role="menu"` is set on the host at every open (today only hybrid
  does, `hybrid.js`). Aria-only; invisible to behavior; sidebar and
  tabs gain it for free.

### 2.4 Positioning, centralized (amended 2026-12-04)

Every panel the module shows — the top-level menu and every flyout at every
depth — is `position: fixed` and placed in viewport coordinates, so nothing it
shows can leave the drawing area. §5.3 is the full contract, the constants and
the verification; this section is the summary.

| Panel | Rule |
|---|---|
| Size | `max-width` / `max-height` = viewport − 2 × `VIEWPORT_EDGE` (10 px); a flyout's width is capped at its shipped 260 px or that, whichever is smaller. A panel longer than the viewport scrolls vertically; no item is unreachable |
| Top-level position | `left`/`top` = the anchor. When the panel does not fit on the anchor's right/bottom, it opens left/up, so the anchor sits on its bottom-right corner; it is clamped into `[10, viewport − size − 10]` only when neither side fits. The anchor is the pointer, or the surface's computed point for a keyboard invocation |
| Flyout side | the side away from the panel that owns it — right of a top-level item, and the parent flyout's own side for a nested one — with the 4 px seam; it flips when that side does not fit, and clamps into the viewport when neither does |
| Flyout vertical | top = item's top − 5 px, clamped into `[10, viewport − height − 10]`; a flyout taller than the viewport is capped and scrolls |
| Re-place | `resize` re-runs placement from the panel's stored anchor and re-places open flyouts; a scroll inside a panel re-places that panel's open flyouts and closes one whose item left the panel's box |

Build → unhide → set the max size → measure → clamp → set `left`/`top`; the
flyout path does the same when `.open` is set. `VIEWPORT_EDGE = 10` keeps
today's margin on all four edges. Every panel flips: right/down when it fits the
anchor's side, left/up when it does not, and clamps only when neither side fits
(an oversized panel). A flyout flips rather than clamps because a clamped flyout
would land on top of the menu that owns it.

### 2.5 Keyboard handling

- **Esc**: one document `keydown` listener in the module closes any open
  menu (no `preventDefault`, no `stopPropagation` — identical to
  `hybrid.js`, so other Esc consumers are unaffected). Now
  universal, free.
- **Arrow/Enter/Space navigation**: ported from
  `hybrid.js` into the module. Gated on "a menu is open **and**
  focus is inside it", `preventDefault` only inside that guard. Since
  arrows only act once focus is in the menu, this costs sidebar/tabs
  nothing until they opt in.
- **Keyboard invocation (Shift+F10 / Menu key)** stays at the surface.
  Only hybrid has focusable blocks (`mermaid.js` sets `tabIndex = 0`
  exactly for this, comment `mermaid.js`). Hybrid keeps its
  detection — a `contextmenu` event with `clientX/Y === 0` anchored to
  the focused `.mermaid-container`/`.mermaid-error` rect + 8 px
  (`hybrid.js`) — and passes the computed `x`/`y` to
  `NB.menu.open`. The module takes coordinates only; no `anchor`
  element option (one caller, no second use in sight).
- **`focusFirst: true`** (hybrid passes it): focus the first
  non-disabled button (`hybrid.js`). Default false, so
  sidebar/tabs keep their pointer-only behavior. Making it universal is
  a separate decision (§8).

### 2.6 What stays out: the edit-bar dropdowns and table-view popovers

**Out of the abstraction — deliberately.**

- The edit-bar dropdowns (`.eb-menu`, `.eb-table-menu`, `.eb-list-menu`;
  markup `templates/index.html`, wiring `editbar.js`,
  close rules `:911-932`) are **left-click** menus on anchored buttons
  inside the bar: persistent DOM authored once in markup, positioned by
  CSS containment (no fixed-position viewport math), items are
  `button[data-act]` handled by one delegated action map
  (`editbar.js`), and the close scope is each menu's own anchor
  wrapper (`.eb-overflow`, `.eb-list`, …).
- The table-view popovers (`.nb-tv-pop`, `table-view.js`) are
  anchored absolutely to a header cell inside a positioned overlay and
  contain **live-applied widgets** — radio sort actions that update in
  place and checkbox rows that apply on change without closing
  (`table-view.js`, `:764-783`).

What these share with context menus is only the "transient popup closes
on outside click" idiom. Their contracts differ in every load-bearing
way: trigger (left vs. right click), lifecycle (persistent vs.
rebuild-per-open), positioning (anchored vs. viewport-fixed), items
(widgets vs. close-on-act commands). Unifying them would need an option
for every difference — a framework inside the module, one implementation
wearing three shapes. If a future dropdown needs *rebuild-per-open
descriptors + fixed positioning + close-on-act*, it should use
`NB.menu`; widget popovers stay custom.

---

## 3. Close / ownership model

### 3.1 One dispatcher, registered once

`menu.js` registers exactly **three** document listeners at load,
permanently; each is a cheap no-op whenever no menu is open (one
`hidden` check). This replaces today's eight:

```mermaid
flowchart TD
    S["surface listener\n(row / tab / viewer-content contextmenu)"] -->|"preventDefault +\ncompute x,y + build items"| O["NB.menu.open({owner, x, y, scope, items})"]
    O --> M["#nb-menu visible\nstate = {owner, scope}"]

    D1["document click (bubble)\ntarget outside #nb-menu → close"] -.-> M
    D2["document contextmenu (capture)\ntarget outside scope → close"] -.-> M
    D3["document keydown\nEsc → close\nArrow/Enter/Space when focus is inside → navigate"] -.-> M
    I["item click"] -->|"NB.menu.close() then handler()"| M
```

- **Click (bubble)**: outside the menu element → close. Clicks *inside*
  the menu never close via the dispatcher — items close themselves,
  submenu toggles `stopPropagation`. Accepted micro-delta: today
  sidebar/tabs close on a click anywhere *including* menu padding
  (`sidebar.js`, `tabs.js`); after, a padding click leaves the
  menu open (hybrid's rule, `hybrid.js`, becomes the single
  rule).
- **Contextmenu (capture)**: target outside the open menu's `scope` →
  close. Capture phase so the dispatcher runs *before* surface handlers
  and regardless of `stopPropagation` — hybrid already chose capture
  (`hybrid.js`), and capture also makes the §1.4 ordering hazard
  impossible by construction: the dispatcher decides close/no-close
  *first*, then the surface's row handler calls `open()`, which replaces
  content. A right-click inside the scope never closes — the row's own
  handler is about to open a menu for the new target anyway. A
  right-click **on the open menu itself** is outside every scope (menus
  live at body level), so it closes — same as today for all three.
- **Keydown**: Esc closes (§2.5).

### 3.2 Single-open policy

Structural: one host element, `open()` clears and rebuilds it, so at
most one menu exists. No cross-menu close logic anywhere — opening
surface B's menu while surface A's is showing is just an `open()` that
happens to reuse the element. The per-surface "close everyone else's
menu" listeners are deleted, not ported.

### 3.3 Ownership

`open()` records `{owner, scope, onClose}`; `close(owner)` closes only on a
match. The one real caller is hybrid's teardown — `exit()` currently
calls `hideMenu()` at `hybrid.js` — which becomes
`NB.menu.close("hybrid")`: leaving hybrid mode retires its menu without
assuming nothing else could be open (they can't, but the call states
intent and stays correct through the per-surface migration steps).

**`onClose` shipped** (the one amendment to the original "no callbacks"
stance): a consumer did appear — a surface needed to clear state it had
set on its trigger when the menu closes for any other reason. `open()`
accepts `opts.onClose(reason)` (stored at `menu.js`); the close
dispatcher invokes it with the reason — `"outside"` for an outside click
or right-click (the default), `"esc"` for Escape, `"pick"` for a picked
item (`menu.js`). Items run *after* the callback, in the established
close-then-run order.

No `NB.evt` events and no `isOpen()`: still no consumer exists for
either. Add them when one does.

---

## 4. Integration

### 4.1 `sidebar.js` — three open paths, flat items

The row/root/bookmark listeners stay: `:95-97` (dirs), `:137-139`
(files), `:243-246` (bookmarks), `:679-683` (tree root) — all keep their
`preventDefault`. Each open function becomes *build a descriptor array,
then one call*:

- `openMenu` (`:601-635`) → items: `Open` (files), `New file
  here…/beside…`, `New folder here…`, sep, `Export…` (files),
  `Rename / Move…`, `Copy…`, bookmark toggle with state-dependent label
  (`:618-622`), optional sep + `Collapse all folders` when
  `treeHasDir(treeCache)`, sep, `Delete` (`danger`).
- `openBookmarkMenu` (`:447-472`) and `openRootMenu` (`:664-678`) →
  same shape.
- All three call `NB.menu.open({ owner: "sidebar", x: e.clientX,
  y: e.clientY, scope: sidebarEl, items })`. Hoist `sidebarEl` to a
  module const (`document.getElementById("sidebar")`) — today it is
  re-derived per event at `:657`.
- Delete: `addMenuItem` (`:637`), `hideMenu` (`:645`), the two document
  listeners (`:649-658`), the inline positioning (`:468`, `:631`,
  `:674`), and the dead `menuCtx` (`:25`).

### 4.2 `tabs.js` — flat items with disabled states

- `openMenu` (`:752-776`) → items: `Pin`/`Unpin`, `Show in file
  sidebar`, `Export…`, sep, `Close` (`danger`), `Close others`
  (`disabled: !others.length`), `Close to the right`, `Close to the
  left` — then `NB.menu.open({ owner: "tabs", scope: barEl, … })`.
- Delete: `addMenuItem` (`:778`), `positionMenu` (`:788`), `hideMenu`
  (`:795`), the document listeners (`:796-800`), dead `menuPath`
  (`:750`). The tab-row listener (`tabs.js`) keeps its
  `preventDefault`.

### 4.3 `hybrid.js` — submenus, focus, keyboard anchor

- `buildMenu` (`:5540-5672`) becomes `buildItems(e)` returning the
  descriptor array, preserving every conditional: the `Table` submenu
  only when the click is inside a table (`:5587-5590`); `Design
  diagram…` disabled with `title` for render-only types (`:5610-5614`)
  vs. enabled (`:5616`); `Edit <plugin> source` vs. `Edit code block`
  (`:5619-5623`); List-flyout `Move item up/down` with `kbd: "Alt+Up" /
  "Alt+Down"` only when the caret is in a list (`:5578-5583`).
- `openMenu` (`:5695-5728`) keeps the hybrid-specific gates and becomes:
  guard on `active`; `e.preventDefault()` (`:5697`); capture
  `savedRange` (`:5701`, restored by paste, `:3878-3880` — stays in
  hybrid); resolve the anchor — pointer coords, or the focused block's
  rect + 8 px when `clientX/Y` are 0 (`:5704-5717`); then
  `NB.menu.open({ owner: "hybrid", x: anchorX, y: anchorY, scope:
  viewerContentEl, items: buildItems(e), focusFirst: true })`.
- The `viewerContentEl` `contextmenu` listener (`:5733-5739`) keeps the
  native-menu escape hatch: `if (active && isPlainTextTarget(e)) {
  NB.menu.close(); return; }` (no `preventDefault`, so spellcheck
  suggestions show). `isPlainTextTarget` and
  `NATIVE_MENU_BLOCKED_SELECTOR` (`:155-158`) stay in hybrid — they are
  editing-policy, not menu mechanics. **Amended 2026-11-20: the escape is
  now conditional. See §4.5.**
- `exit()` (`:4330`) → `NB.menu.close("hybrid")`.
- Delete: `addMenuItem`/`addMenuSep`/`addSubmenu`/`addSubItem`
  (`:4570-4636`), `hideMenu` (`:4638`), the four document listeners
  (`:5747-5782`), the `menuEl` lookup (`:45`).

**Amendment 2026-11-21 — the list editor's entry.** `buildItems` gains one
top-level descriptor, `{ label: "Edit list…", handler }`, placed immediately
before the conditional `Edit table…` item. Its target is the pointer's item,
`e.target.closest("li")`, falling back to the caret's item (`caretListItem()`,
`hybrid.js:2708`) for the whitespace gap between items and for a keyboard
`contextmenu`; the entry appears only when that target is inside
`viewerContentEl`. It never opens another menu and adds no submenu, so §3.2's
single-open policy and §2.3's rendering rules are unchanged. The handler is
`NB.listEditor.open(li)`. Body design: [`../ui/list-editor.md`](../ui/list-editor.md);
mechanism: [`list-editor.md`](list-editor.md).

**Amendment 2026-12-20 — the layout editor's entry.** `buildItems` gains one
top-level descriptor `{ label: "Edit layout…", handler }`, placed immediately
after the conditional `Edit table…` item and before the code-block separator.
It takes no target: the modal edits the whole note's top-level blocks. It is
pushed only when the right-click is inside `viewerContentEl` and
`NB.auth.canWrite()` holds, the same gate as `Edit list…`. When
`NB.layoutEditor.entryReason()` is non-empty (an empty note, or a baseline
that is not exactly reorderable) the descriptor carries `disabled: true` and
`title: reason`, the `{ disabled, title }` shape the designer's render-only
entry already uses, so the item is skipped and explained; activating it opens
nothing. The handler is `NB.layoutEditor.open()`. It never opens another menu
and adds no submenu, so §3.2's single-open policy and §2.3's rendering rules
are unchanged. The second entry — the hybrid-only `#layout-editor-btn` in the
shared `#edit-bar`, `data-act="layout"` — is not a menu. Body design:
[`../ui/layout-editor.md`](../ui/layout-editor.md); mechanism:
[`layout-editor.md`](layout-editor.md).

### 4.4 Shared files

- `templates/index.html`: add `<script src="/static/js/menu.js" defer></script>`
  **after `blocks.js`** (`index.html`, before `mermaid.js` at
  `:1106`). The earliest consumer in load order is `hybrid.js` at
  `:1113`; `sidebar.js` (`:1120`) and `tabs.js` (`:1123`) load later.
  Grouping it with `blocks.js` keeps the "shared infra first" pattern.
  Delete the three menu divs (`:343-350`).
- `static/sw.js`: add `"/static/js/menu.js"` to `PRECACHE` after
  `blocks.js` (`sw.js`) — an app module missing from the precache
  breaks offline, which is the point of the list.
- `static/js/mermaid-designer.js`: `:477`
  `el.closest(".context-menu, #hybrid-context-menu")` →
  `el.closest(".context-menu")`. The singleton carries the class, so
  the first half already matches; the ID half is dead after migration.
  Same change, behavior identical: the designer's `restoreFocus`
  detects that its invoker was a menu button (the menu hides on item
  click *before* `designMod.open` runs) and falls back to the diagram
  block. The menu element being persistent-and-hidden — never removed —
  is what keeps the invoker `isConnected` and `closest`-matching.

### 4.5 Amendment — the hybrid prose menu (2026-11-20)

Status: shipped (2026-11-20). Full contract:
[spellcheck.md](spellcheck.md); visual spec: [`../ui/spellcheck.md`](../ui/spellcheck.md).

The native-menu escape on prose stops being unconditional. The app owns en_US
spelling (a bundled dictionary, its own underline), so the app menu can carry the
corrections the native menu used to be the only route to.

| Surface / state | Prose right-click | Structural right-click |
|---|---|---|
| Desktop hybrid, switch on, load not failed | `preventDefault`; `NB.menu` opens. The Spelling block is built only when the pointer (or the caret) is on a misspelled word | unchanged: `NB.menu` |
| Desktop hybrid, pointer `Shift`+right-click (`e.button === 2 && e.shiftKey && (e.clientX \\|\\| e.clientY)`) | return **before** `preventDefault`; the browser's menu shows. Firefox does not fire `contextmenu` for the gesture, so it shows by itself | unchanged |
| Desktop hybrid, switch off | no `preventDefault`; the browser's menu (its spellcheck stays off — off means off, `spellcheck.md` §3.1) | unchanged: `NB.menu` |
| Desktop hybrid, load failed / no highlight API | no `preventDefault`; the browser's menu and the browser's spellcheck | unchanged: `NB.menu` |
| Phone | no `preventDefault`; the long-press menu | unchanged |

What moves and what stays:

- The right-click branch is a **state test**, not a word test: desktop, switch on,
  highlight API present, `NB.spellcheck.state() !== "failed"` → the app menu for
  anything under `#viewer-content` that is not a blocked target. `wordAtPoint` /
  `wordAtCaret` only decide whether the Spelling block is built, so whitespace
  between two words still opens the app menu, with no block.
- `isPlainTextTarget` (`hybrid.js:10355-10370`) survives only for the branch where
  the app does **not** own spelling (switch off, load failed, no highlight API,
  phone): there it still sends prose to the browser's menu and keeps the app menu
  on structural targets, with `NATIVE_MENU_BLOCKED_SELECTOR` (`hybrid.js:307-310`).
  When the app owns the surface it is not consulted at all. The spelling predicate
  has its own, narrower exclusion list.
- `buildItems` (`hybrid.js:12350`) gains the Spelling descriptors at the top; the
  items themselves come from `NB.spellcheck.menuItems(hit, {pick, done})`. It also
  gains one always-present item, `Review spelling…`, at the top of every hybrid menu
  while the app owns spelling and the dictionary is ready — after the Spelling block
  when it shows, the first item otherwise
  ([spelling-review.md](spelling-review.md) §5); the block's head, every other group,
  and `History` / `Save` are unchanged.
- `NB.menu` gains one option, `label`, so this surface can name its menu without
  renaming the tree and tab menus. Nothing else in the module changes.

---

## 5. Style unification

**The migration required no CSS changes** (amended by §5.1, which adds one CSS rule and one `menu.js` behaviour, and by §5.3, which adds viewport boundary placement). All per-menu styling is already shared
through the one `.context-menu` block (`style.css`), and every
feature the module renders has class-based rules: hover/danger
(`:2574-2575`), separators (`:2576-2580`), the submenu flyout geometry
(`:2587-2614`, keyed off `.submenu` and a nested `.context-menu`, not
IDs), kbd hints (`:1166-1167`), and disabled items (`:1335-1337`). The
`z-index: 1000` (`:2554`) and the layering comment at `:719` are
unaffected.

The drift that exists is in JS, not CSS, and §2 collapses it:

| Drift | Today | After |
| --- | --- | --- |
| Viewport clamp constant | 190 (sidebar ×3) vs. 200 (tabs, hybrid) | measured `offsetWidth`, one `VIEWPORT_EDGE` |
| Disabled rendering | tabs: `btn.disabled` only (`tabs.js`) | `disabled` + `aria-disabled` + `title`, one renderer (hybrid's, `:4574-4583`) |
| `role="menu"` | hybrid only (`:5725`) | every open |

One optional cleanup while touching nothing else: the
`.context-menu-kbd` rules at `style.css` live far from the
menu block; moving them next to `:2552` groups the menu's styles.
Cosmetic; do it or don't.

### 5.1 Amendment — flyout seam and close grace (2026-11-20)

Status: **shipped 2026-11-21.** `style.css:3504`/`:884` carry Rule 1 and `menu.js` carries
Rule 2. Fixes "the submenu disappears while I move into it".

**Two defects, one reported symptom.**

*The seam.* A `.submenu` item is `width: 100%` of the panel's content box, so its right edge
sits 4 px padding + 1 px border inside the panel's outer edge (`style.css:3450-3460`). The
flyout was `left: 100%; margin-left: 2px` (`style.css:3504-3510`): its left edge landed
**2 px past the item's right edge**. Visibility was `:hover` on the item
(`style.css:3512-3515`) and the flyout is the item's child, so the two hit boxes left a
2 px wide, item-tall strip belonging to neither. Measured on the running app, tab menu:
item right `567`, flyout left `569`. A 1 px-step move across the strip ended with
`display: none`. The same 2 px read as a seam, because the hover highlight stopped short of
the flyout's left border.

*The wedge.* Geometry alone does not keep a flyout open. The item is one row tall (29 px
desktop) and the flyout sits beside it, so a pointer drifting down-right leaves the item's
**bottom** edge while still far left of the flyout's **left** edge, and that wedge belongs
to neither box. Measured with the seam fix applied, on a 6-row flyout: travel to row 1 keeps
the flyout, travel to rows 2-6 hides it — identical before and after. The arithmetic is
scale-independent: any flyout row below the first is unreachable by a diagonal path. No
rectangle fixes this without covering the menu the flyout belongs to, and `display: none`
cannot be transitioned, so the fix has to be state in `menu.js`.

**Rule 1 — the seam (CSS, two sites).** Every flyout overlaps its parent item by
`--space-1` (4 px):

| Site | Before | After |
|---|---|---|
| `body > #nb-menu .submenu > .context-menu` (`style.css:3504`) | `left: 100%; margin-left: 2px` | `left: calc(100% - var(--space-1)); margin-left: 0` |
| `#edit-bar .eb-submenu .eb-submenu-menu` (`style.css:884`) | `left: 100%; margin: 0 0 0 2px` | `left: calc(100% - var(--space-1)); margin: 0` |

`#nb-menu`, panel outer right edge `R`: item right edge `R − 5`, flyout left edge `R − 9`.
The flyout covers the panel's 4 px padding, its 1 px border, and 4 px of the item; the `▸`
marker ends 10 px inside the item, so it stays visible. The edit-bar pair measures the same
4 px because `.eb-submenu` (a `<span>`, `style.css:876`) is the containing block and has no
padding or border, so its padding box equals the button's border box (measured: wrapper
right `213` = button right `213`, flyout left `215` before / `209` after). `.eb`'s own 1 px
transparent border does not enter the arithmetic; the **wrapper's** padding or border would,
so a future padding on `.eb-submenu` eats the overlap.

**Rule 2 — the wedge (JS, `menu.js`).**

| Concern | Contract |
|---|---|
| Arm | `pointerleave` on an enabled submenu item — **not `mouseleave`** — records the exit point `P` and the flyout's border box `F` (`getBoundingClientRect()`). Skip `pointerType === "touch"`: no travel to protect |
| Grace area | the triangle `P`, `(F.left, F.top)`, `(F.left, F.bottom)` — the wedge between the item and the flyout's near edge |
| While inside | one `pointermove` listener tests the point; the flyout stays open, with no timeout |
| Retire | entering the flyout ends the grace. The first `pointermove` outside the triangle clears `.open`. Nothing happens without motion — a pointer parked in the wedge keeps the flyout until it moves again. The listener is attached only while a grace is armed and removed when it retires |
| Per level | one grace per submenu item, keyed by the element. A grace armed on a deeper level must not retire the outer level's. `pointerleave` of an ancestor clears its descendants' `.open` as well |
| Cancel | `mouseenter` on the item, `close()`, and `open()` retire that item's grace |
| Show | `mouseenter` on an enabled submenu item → `openOnly(item)`; `.submenu:hover` (kept, `style.css:3512`) displays the flyout immediately (display rule superseded by §5.3) |
| Click / touch | the parent item's click becomes `openOnly(item)`, not a toggle (`menu.js:153-157`). `.open` is already set by `mouseenter`, so a toggle would close the flyout on the first click, and phones dispatch `mouseenter` before `click`, so a tap would open and close it in one gesture. `openOnly` reproduces today's touch outcome, where `:hover` kept the flyout displayed after a second tap cleared `.open` |
| Keyboard | `ArrowRight`/`ArrowLeft` unchanged. `Enter`/`Space` on a parent now open instead of toggling (`menu.js:206-208` dispatches `click`) |
| Unchanged | `focusFirst`, disabled parents (`:9556`), single-open policy, `stopPropagation` on the parent |

**Why `pointerleave`.** `MouseEvent.clientX/clientY` are integers; `PointerEvent` coordinates
are fractional. The triangle's apex has zero width, so with integer coordinates the first
`pointermove` after the arm lands 0-1 px from the apex and rounding decides whether it is
inside — measured: identical code and path passed or died run to run, and switching only the
arm event to `pointerleave` took 72 of 72 cells from mixed to pass.

**No close timer.** A fixed delay cannot cover this wedge: measured on the app, reaching the
last row of a 6-row flyout is a 100-145 px run, which 300 ms covers at 500 px/s and not at
150 px/s, and a delay long enough for a slow pointer (>1 s) lingers over the menu after the
pointer has chosen another row. The grace is positional, so it is speed-independent.
Measured across 1-, 2- and 6-row flyouts at 150, 300 and 800 px/s from three exit points,
every path kept the flyout. The triangle's slope follows the flyout's height: shallow for a
tall flyout, ending at the flyout's own bottom for a one-row flyout, and straight down from
the item is outside it, so the next `pointermove` toward another row retires the flyout.

**Invariants to keep.**

1. No positive `margin-left` on a flyout.
2. `.open` must be set on hover, not only on click: `:hover` alone dies in the wedge.
   Removing the `mouseenter` listener restores the reported bug even with Rule 1 in place.
3. Clicking a submenu parent opens; it never toggles closed. Anything else makes one click
   close what hover just opened.
4. `openOnly` must close **siblings in the same panel**, never an ancestor. The hybrid prose
   menu is two levels deep — `Insert › Mermaid › charts` (`hybrid.js:9822-9831`,
   `hybrid.js:10340`) — and `openOnly`'s current `el.querySelectorAll(".submenu.open")`
   (`menu.js:163`) would clear `Insert.open` when `Mermaid` opens, leaving the outer flyout
   with no grace. Scope the query to `wrap.parentElement`'s direct children.
5. One grace per submenu item, positional only. No timers, no pointer-speed heuristics, and
   no single global grace slot: arming on a deeper level must not evict the outer level's,
   or the pointer moving through the inner flyout retires the outer one and leaves it stuck
   open on the next hover.
6. Adding padding or a border to a flyout's containing-block wrapper eats the 4 px.

**Scope.** `#nb-menu` serves every right-click menu in the app — tree rows and root,
bookmarks, pins, tabs, the sessions list and page, hybrid prose and table menus, the phone
note menu — so the two rules fix all of them. The edit-bar Example → Mermaid flyout
(`editbar.js:336-375`) is the second, independent implementation: it opens on click, so it
has neither defect, but it takes Rule 1 so the two nested menus measure alike and Rule 2 does
not apply to it. Single-level surfaces are untouched, because their gaps separate a trigger
from a panel and are closed by an outside click: the session and workspace pickers
(`POP_GAP = 6`, `sessions.js:44`, `workspaces.js:45`), the table-view popover
(`POP_GAP = 4`), the emoji panel, the list and table dropdowns, the phone sheet.

**Not changed.** The edit-bar Example → Mermaid flyout keeps Rule 1 only (§5.3 out of scope).
Flyout viewport flipping and clamping were added 2026-12-04 as §5.3.

**Verification.**

- jsdom, `== menu module ==` block (`test_dom.js:3895-3930`): jsdom has no layout, so stub
  the flyout's `getBoundingClientRect()` (the block already stubs offsets for the clamp).
  1. arm: `pointerleave` on the item at a point left of the flyout, then `pointermove` along
     the triangle toward `(F.left, F.top + 4)` in several steps — `.open` must stay set;
  2. escape: `pointermove` straight down from the exit point — `.open` cleared on the first
     point outside the triangle;
  3. return: `pointerleave`, then `mouseenter` on the item — the grace is retired and `.open`
     is set;
  4. click the parent twice — `.open` stays set (invariant 3);
  5. nested: open `Insert`, open `Mermaid`, then arm a grace on `Mermaid` and assert
     `Insert`'s button still carries `.open` (invariants 4 and 5).
- Browser, `test_core_ui_browser.js` menu block: open `NB.menu` with a synthetic 6-item
  submenu via `page.evaluate`, then
  1. assert `flyout.left <= item.right` and `flyout.left >= item.right - 8`;
  2. `page.mouse.move` to the item's centre, assert the flyout is rendered;
  3. `page.mouse.move` to the **last** row's centre with `{ steps: 20 }`, assert `.submenu`
     still has `.open` and the flyout is not `display: none`. This is the regression Rule 1
     alone does not fix, and the positional grace makes it deterministic — a timer-based
     fix fails this step on a slow machine;
  4. re-open, then `page.mouse.move` straight down two rows **with `{ steps: 8 }`**, and
     assert `.open` is cleared. A single jump does not test this: the arm happens at the
     destination, no `pointermove` follows, and the flyout correctly stays open until the
     pointer's next move.

  `page.mouse.move(x, y, { steps })` is available (`test_core_ui_browser.js:937`) and
  delivers one `pointermove` per step (measured 20 for `{ steps: 20 }`). No surface-level
  suite names a submenu today, so the synthetic menu is the only reachable fixture; the tab
  menu's "Move to session" (`tabs.js:1701`) is the surface case if a real one is wanted.
- Mockups: [`../ui/source-editor-mockup.html`](../ui/source-editor-mockup.html) draws the
  edit-bar flyout to Rule 1's geometry; [`../ui/controls-mockup.html`](../ui/controls-mockup.html)
  §9 states it.

### 5.2 Amendment — the swatch rule (2026-11-29)

Status: **unbuilt.** Two CSS rules and one optional field, for tab tags (§2.2.1). Nothing else in
the menu changes: the item is still a block-level `<button>` (`style.css:3602-3613`), so the dot is
`inline-block` and the label stays one text run on the same line.

```css
/* The menu swatch (context-menus.md §2.2.1): an inline dot before the label.
 * --tag-color comes from data-tag-color (foundations.md §3.7). */
body > #nb-menu button .menu-swatch {
  display: inline-block;
  width: var(--space-2);
  height: var(--space-2);
  margin-right: var(--space-2);
  border-radius: var(--radius-circle);
  background: var(--tag-color);
  vertical-align: middle;
}
```

| Concern | Rule |
|---|---|
| Size and colour | 8 × 8, `--radius-circle`, `--tag-color` — the same dot as the Tabs row (`../ui/tabs-view.md` §9.2) |
| Gap | `--space-2` to the label, the same gap the row uses before a trailing count |
| Theme | No override: `--tag-color` is inherited from the element the attribute sits on, so both themes work from one rule |
| Disabled row | Inherits the button's `color`/opacity treatment where a surface sets one; the dot's background is not dimmed by `button:disabled`, which is deliberate — the colour is the fact being shown |
| Submenu parent | Not applicable. A `.submenu` parent is `display:flex` (`style.css:3635-3640`), so a swatch on one would become a flex item and fight the `▸` marker; §2.2.1 refuses the field there |
| Phone | `#nb-menu button { min-height: 48px }` (`style.css:9425`) already covers the row; the dot stays 8 px |

Verification: in the `== menu module ==` block, open a menu whose single item carries
`swatch: "green"`, then assert the span is the button's first child, carries
`data-tag-color="green"`, has `aria-hidden="true"` and an empty `textContent`, that
`button.textContent` is still the label, and that the arrow walk visits the same stops as the same
menu without the swatch.

**The flyout's height — withdrawn 2026-12-04.** This block stated "no flyout scrolls" and
"bound: none" because a flyout was absolutely positioned inside the menu's own scroll box.
§5.3 makes every flyout `position: fixed`, so it escapes that box and the limit is gone. The
nested `Tag ▸ › Delete tag ▸` and `Insert ▸ › Mermaid ▸ example` cases are the reason §5.3
keeps flyouts out of the panel's scroll box instead.

### 5.3 Amendment — viewport boundary (2026-12-04)

Status: **shipped 2026-12-04.** Fixes "a menu — or a submenu — opens partly outside the window".
Every right-click surface is affected, because all of them use `NB.menu` (§4).

**Two defects, one report.**

*The panel.* `menu.js:54-57` measures the panel and clamps `left`/`top`, but the clamp assumes
the panel is smaller than the viewport. When it is not, the floor wins:
`maxLeft = winW − width − 10` goes negative, `Math.min(x, maxLeft)` returns it, and
`Math.max(10, …)` pins the panel to 10 px while its far edge stays off-screen by
`width + 20 − winW`. Height has no cap at all, so a menu taller than the window loses its
bottom items with no way to reach them. Reachable today: the hybrid prose menu is ~20 rows,
the tab menu plus `Move to session` reaches 19 rows.

*The flyout.* A flyout had no viewport math: the shipped rule pinned it at
`left: calc(100% - var(--space-1))`, so any submenu on a menu that sits near the right edge was
clipped by the window, and a flyout taller than the window ran past the bottom. §8 risk 2 and
§5.1 "Not changed" recorded this; §5.2 recorded the height half as an accepted limit. Both
limits are withdrawn here.

**Rule.**

| Concern | Rule |
|---|---|
| Panel size | `max-width` and `max-height` = viewport − 2 × `VIEWPORT_EDGE`; `overflow-y: auto` |
| Panel position | right/down from the anchor when it fits, left/up when it does not, so the anchor sits on the panel's bottom-right corner; clamped into `[VIEWPORT_EDGE, viewport − size − VIEWPORT_EDGE]` only when neither side fits |
| Flyout box | `position: fixed`, so the panel's `overflow` cannot clip it; `max-height` = viewport − 20 and scrolls; `max-width` = `min(FLYOUT_MAX_WIDTH, viewport − 20)` — 260 px, the shipped cap (`style.css:10273`) |
| Flyout side | the side away from the panel that owns it: right of a top-level item, and the parent flyout's own side for a nested item. It opens there at the 4 px seam; if that side does not fit, it flips. If neither fits (a 260 px flyout beside an item mid-phone), the roomier side wins and the flyout is clamped into the viewport; the seam is lost only in that case |
| Flyout top | `item.top − FLYOUT_TOP`, clamped into `[VIEWPORT_EDGE, viewport − height − VIEWPORT_EDGE]` |
| Depth | the same math at every level; a level measures its own item. Inheriting the side means a right cascade keeps opening right and a flipped one keeps opening left, with no zig-zag |
| Re-place | `resize` re-runs placement from the stored anchor, then re-places open flyouts; a `scroll` inside any panel re-places that panel's open flyouts |

**Constants and code.** Four named constants, all in `menu.js`:

```js
const VIEWPORT_EDGE = 10;      // px kept between any panel and the viewport
const FLYOUT_SEAM = 4;         // = --space-1; the flyout/item overlap (§5.1, controls.md §2.9.1)
const FLYOUT_TOP = 5;          // the shipped -5px offset of a flyout from its item
const FLYOUT_MAX_WIDTH = 260;  // = style.css:10273; labels clip rather than wrap

function placePanel(panel, x, y) {
  const vw = window.innerWidth, vh = window.innerHeight;
  panel.style.maxWidth = (vw - 2 * VIEWPORT_EDGE) + "px";
  panel.style.maxHeight = (vh - 2 * VIEWPORT_EDGE) + "px";
  const w = panel.offsetWidth, h = panel.offsetHeight;
  // Right/down when the anchor's side fits; otherwise left/up, so the anchor
  // sits on the panel's bottom-right corner. Clamp only when neither fits.
  const left = (w <= vw - VIEWPORT_EDGE - x) ? x : x - w;
  const top  = (h <= vh - VIEWPORT_EDGE - y) ? y : y - h;
  panel.style.left = Math.max(VIEWPORT_EDGE, Math.min(left, vw - w - VIEWPORT_EDGE)) + "px";
  panel.style.top  = Math.max(VIEWPORT_EDGE, Math.min(top, vh - h - VIEWPORT_EDGE)) + "px";
}

function placeFlyout(wrap) {
  const fly = wrap.querySelector(":scope > ." + MENU_CLASS);
  const vw = window.innerWidth, vh = window.innerHeight;
  fly.style.maxWidth = Math.min(FLYOUT_MAX_WIDTH, vw - 2 * VIEWPORT_EDGE) + "px";
  fly.style.maxHeight = (vh - 2 * VIEWPORT_EDGE) + "px";
  // No scrollTop reset here: a re-place must not undo a scroll (invariant 8).
  // Measure at the natural size, before any position is applied.
  const w = fly.offsetWidth, h = fly.offsetHeight;
  const item = wrap.getBoundingClientRect();
  const rightSide = item.right - FLYOUT_SEAM;       // left edge, opening right
  const leftSide = item.left + FLYOUT_SEAM;         // right edge, opening left
  const rightFits = rightSide + w <= vw - VIEWPORT_EDGE;
  const leftFits = leftSide - w >= VIEWPORT_EDGE;
  const preferLeft = wrap.parentElement.classList.contains("flip");
  let flip;
  if (rightFits && leftFits) flip = preferLeft;     // both fit: keep the cascade
  else flip = leftFits || (!rightFits && !leftFits && item.left > vw - item.right);
  // The item carries the marker state; the flyout carries the cascade state
  // its own nested items read.
  wrap.classList.toggle("flip", flip);
  fly.classList.toggle("flip", flip);
  fly.style.left = Math.max(VIEWPORT_EDGE, Math.min(
    flip ? leftSide - w : rightSide, vw - w - VIEWPORT_EDGE)) + "px";
  fly.style.top = Math.max(VIEWPORT_EDGE,
    Math.min(item.top - FLYOUT_TOP, vh - h - VIEWPORT_EDGE)) + "px";
}
```

Order matters: build → unhide → `el.scrollTop = 0` → set the max size → measure → clamp → set
`left`/`top`. `openOnly` resets the flyout's `scrollTop` to 0, adds `.open`, then calls
`placeFlyout` in the same task, before the browser can paint — or `offsetWidth` is 0 and every
coordinate is wrong. Re-place paths (resize/scroll) call `placeFlyout` alone.

**CSS.** The flyout rule keeps its `display: none`, moves to fixed, and the hover display
selector goes:

```css
body > #nb-menu,
body > #nb-menu .context-menu {
  /* the base rule already says position: fixed; the panels gain scroll */
  overflow-y: auto;
  overscroll-behavior: contain;   /* a flyout's wheel never scrolls its panel */
}
body > #nb-menu .submenu > .context-menu {
  position: fixed;   /* escapes the panel's scroll box; menu.js sets left/top */
  left: 0; top: 0;   /* replaced inline before the first paint */
  display: none;     /* keep: a closed flyout is never painted */
  min-width: 150px;
  margin-left: 0;
}
body > #nb-menu .submenu.open > .context-menu { display: block; }
/* a flipped flyout's affordance points the way it opens */
body > #nb-menu .submenu.flip::after { content: "◂"; }
```

`display` for a flyout becomes `.submenu.open` only; the removal of
`body > #nb-menu .submenu:hover > .context-menu` from the shipped display selector is the
one behavioural CSS change. A fixed flyout must never be painted before JS gives it
coordinates, and `:hover` can be true without a `mouseenter` when the menu opens under a
stationary pointer. That case is handled in `open()`: after the panel is placed, a
`button.submenu:hover` is promoted to `.open`, placed, and only then can it paint; if the
browser has not yet recomputed `:hover` under the still pointer, the flyout opens on the
first 1 px of movement. The hover *fill* on the item
(`body > #nb-menu .submenu:hover`) is unchanged, and the `::after` glyph change is the only
visual delta on a flipped item.

Why fixed, not absolute: the panel is now a scroll container, and a scroll container clips
its absolutely positioned descendants. The flyout is still a DOM child of its item (the close,
focus and grace models all depend on that); only its containing block changes.

**Phone:** from [`../ui/mobile-row-menus.md`](../ui/mobile-row-menus.md) §4 onward, phone menus are
driven by the per-row `…` button and a submenu replaces the panel as a drill-in level with a Back
row, instead of opening a flyout. The clamp description below remains the desktop rule.

On a phone-width viewport the 170 px panel and a 260 px flyout cannot both fit beside a
mid-panel item, so the clamp path covers part of the panel. That is the intended fallback:
the flyout is the result of the tap that opened it, an outside tap closes the menu, and no
pointer travel is needed to reach it.

**The grace area mirrors.** Three functions assume the flyout is on the right: `armGrace`
skips arming when `F.left <= clientX`, `inGrace` builds the triangle on
`F.left`, and `trackGrace` retires the grace as soon as
`clientX >= F.left`. A flipped flyout sits on the left, so its near edge is
`F.right`: the triangle is `P, (F.right, F.top), (F.right, F.bottom)`, arming is skipped when
`F.right >= clientX` (the pointer is already in its column), and `trackGrace` treats
`clientX <= F.right` as reached. Store `near` and `flipped` with the grace. The rest — the
per-level map, the single `pointermove` listener, no timer — is unchanged. Missing
`trackGrace` reintroduces §5.1's "submenu disappears while I move into it" for every
left-flipped flyout, because the wedge is on the other side of the near edge.

**Re-place on resize and scroll.** `open()` stores `anchorX`/`anchorY` in `state`. Both
listeners return immediately while `el.hidden` or `state` is null, so the module is still a
no-op when closed. One `window` `resize` listener re-runs placement from that anchor (not
from the current pointer), then re-places open flyouts level by level — the panel's direct
`.submenu.open` children first, then the open children of each placed flyout — so an outer
flyout is final before an inner one measures its item. One `scroll` listener, capture
phase on `el`, runs the same pass; capture catches the panel's own scroll and every flyout's,
and the handler ignores a target that is not a `.context-menu`. The pass also closes a flyout
(and its open descendants) whose item is no longer vertically inside its parent panel's box
(`item.top < panel.bottom && item.bottom > panel.top`), so no scroll can leave a fixed flyout
floating with its anchor out of view. `overscroll-behavior: contain` keeps a wheel over a
flyout from scrolling the panel at all. §3.1's "three document listeners" stays true: these
are one `window` listener and one on the host.

**Invariants.**

1. `max-width`/`max-height` are set **before** the size is measured; otherwise the clamp uses
   the pre-cap size.
2. A flyout is never displayed without inline `left`/`top`: its base rule is `display: none`,
   and `openOnly` adds `.open` and calls `placeFlyout` in the same task. `placeFlyout` also
   resets `fly.scrollTop = 0` on every open, because the flyout element outlives its content.
3. The seam stays 4 px on both sides. A positive gap opens a dead strip; an overlap larger
   than the item's own padding hides the marker. `FLYOUT_SEAM` must equal `--space-1`.
4. Every panel flips: right/down when the anchor's side fits, left/up when it does not, and
   clamps only when neither side fits. Flyouts flip horizontally and inherit their side from
   the owning panel.
5. No flyout may be absolutely positioned inside a scroll container. If a future panel gains
   `overflow`, its flyouts are still fixed.
6. `position: fixed` is relative to the viewport only while no ancestor sets `transform`,
   `filter`, `backdrop-filter`, `perspective`, `contain` or `will-change`. `#nb-menu` is a
   child of `body`; none of those applies there today (`style.css:344-358`). Adding one to
   `body` or `#nb-menu` would silently move every menu.
7. Focus stays visible in a scrolled panel. Every focus move (`focusFirst`, the arrow walk,
   `ArrowRight`'s first flyout item, `ArrowLeft`) keeps `preventScroll: true` and then calls a
   `revealInPanel(node)` helper that adjusts the nearest `.context-menu` ancestor's
   `scrollTop` by `offsetTop`/`offsetHeight`. **Not `scrollIntoView`**: a focused row inside a
   fixed flyout is a DOM descendant of the panel, so `scrollIntoView` would scroll the panel
   and detach the flyout. The helper is a no-op when `clientHeight` is 0 (jsdom). Closing a
   flyout whose row holds focus returns focus to the owning item, or the keyboard would drop
   to `<body>` when the flyout hides.
8. Re-place never resets a flyout's `scrollTop`; only `openOnly` does. The scroll listener
   re-places on every scroll inside the menu, so a reset there would undo wheel scrolling and
   `revealInPanel` in the same task, and a tall flyout would never scroll at all.

**Verification.**

- jsdom, `== menu module ==` block (`test_dom.js`), stubbing `innerWidth/innerHeight`, the
  flyout's `offsetWidth/offsetHeight`, and the **item's** `getBoundingClientRect()` (the grace
  block already stubs the item; `placeFlyout` reads the item's rect, not the flyout's):
  1. panel near the right edge — `left` = anchor − width, so the right edge is the anchor, not
     the clamp; near the bottom, `top` = anchor − height, so the bottom edge is the anchor;
  2. panel larger than the viewport — `maxWidth`/`maxHeight` are `viewport − 20`, and with
     those caps it opens right/down like any other panel;
  3. neither side fits (jsdom stubs do not re-lay-out, so the stubbed size can exceed the cap)
     — `left`/`top` are 10;
  4. flyout fits right — `left` = `item.right − 4`, top = `item.top − 5`, no `.flip`;
  5. flyout crosses the right edge — `.flip` set, right edge = `item.left + 4`;
  6. flyout crosses the bottom — top = `viewport − height − 10`, and `maxHeight` is
     `viewport − 20`;
  7. nested flyout — its coordinates come from its own item's rect, and it inherits the
     parent flyout's side when both fit; opening a sibling submenu closes the whole nested
     branch;
  8. `resize` — change the stubbed `innerWidth`, dispatch `resize`, assert the panel
     re-places from its open anchor and a stub-moved item re-places its flyout;
  9. `scroll` on `el` — same re-place assertion, with the flyout's `scrollTop` unchanged; a
     scroll that puts the item outside the panel's box closes the flyout;
  10. grace on a flipped flyout — the mirrored triangle keeps `.open`, a point outside it
     clears it, and the first move into the wedge is not treated as "reached" by `trackGrace`.
- Browser, `test_core_ui_browser.js` menu block (Playwright, real layout):
  1. open at `(innerWidth − 2, innerHeight − 2)` — `rect.right <= innerWidth − 10` and
     `rect.bottom <= innerHeight − 10`;
  2. the panel flip — open with the anchor 60 px from the right edge and 60 px from the
     bottom: `rect.right` equals the anchor x and `rect.bottom` equals the anchor y (±1), so
     the panel opened up-left and the pointer sits on its bottom-right corner;
  3. a 30-row menu at the default viewport — panel `rect` fits, `scrollHeight > clientHeight`,
     scrolling the panel to the end leaves the last row's rect inside the panel's;
  4. a submenu anchored near the right edge — flyout `rect.right <= innerWidth − 10` and
     `flyout.right` within 8 px of `item.left` (the flipped seam); its marker is `◂`;
  5. the same 30-row flyout at `page.setViewportSize({ width: 900, height: 500 })` —
     `flyout.bottom <= innerHeight − 10`, `scrollHeight > clientHeight`, and the nested
     `Tag ▸ › Delete tag ▸` case is visible, not clipped;
  6. after a `resize`, no panel or flyout edge is outside the viewport;
  7. keyboard in a scrolled menu — focus the first row, `ArrowDown` to the last, and assert
     the focused row's rect is inside the panel's rect (invariant 7);
  8. a flyout that has never been opened computes to `display: none` right after `open()`,
     and opening a sibling submenu leaves it hidden: an unplaced fixed flyout is never
     painted (the CRITICAL case the rect checks miss);
  9. hit test — with a flyout row outside the panel's own rect, `document.elementFromPoint`
     at that row's centre returns the row, proving `position: fixed` escapes the panel's
     scroll box rather than being clipped;
  10. scroll the panel until the open flyout's item leaves the panel — the flyout is hidden.

**Out of scope.** The edit-bar More → Examples / Table flyouts (`editbar.js`, see
`docs/ui/edit-bar-density.md` §4.2) are left-click menus anchored with CSS containment; they
keep §5.1 Rule 1 only, and Examples is a flat list (no nested Mermaid flyout). Safe-area insets
(the phone notch) and pinch-zoom (`visualViewport`) are not modelled: the app's own chrome
keeps phone menus clear of the notch, and the menu never coexists with a zoom gesture.
`innerWidth/innerHeight` is the layout viewport; the desktop shell has no body scrollbar
(`#app { overflow: hidden }`, `style.css:355-358`), so it equals the drawing area.

---

## 6. Test impact

### 6.1 Existing blocks that select menu DOM (all need selector updates)

Every test below selects by the old host IDs; each becomes
`$("nb-menu")` / `#nb-menu`. Verified in `tests/dom/test_dom.js`:

| Block | Lines | What it asserts (must keep passing) |
| --- | --- | --- |
| Harness HTML | :320-322 | the three divs — **delete**; the module creates `#nb-menu` itself |
| Hybrid menu structure | :6425-6530 | top-level groups + nested `.context-menu` flyouts; the flyout queries (`:6472`, `:6490`, `:6502`, `:6522`) match by **class** and keep working unchanged |
| Table submenu guard | :7750-7788 | "Toggle header row" reachable + refuses demotion |
| List submenu reorder | :10925-10956 | Move item down via the List flyout + live announcement |
| Empty-tree root menu | :12124-12139 | root menu on empty-area right-click, New file flow |
| Collapse-all menus | :13005-13049 | root/row menus offer Collapse all folders |
| Bookmark menus | :13172-13280 | Add/Remove bookmark labels; **visibility regression guard :13217-13223** (keep verbatim — it now guards the dispatcher's in-scope rule); Rename/Move re-keying |
| Tab menu | :13709-13843 | Pin/Unpin ordering, Close others/right/left enabled matrix, hides on outside click (:13816-13818) |
| Export entry points | :16629-16678 | tree-row and tab menus open the modal targeting that file |
| Designer matrix | :22099-22157 | item shown for admin, absent for viewer; render-only type `disabled` + `aria-disabled` + `title` (:22148-22155) |

Browser suites: `tests/browser/test_hybrid_browser.js`, `:1814` and
`tests/browser/test_designer_browser.js` select
`#hybrid-context-menu` (and `:not([hidden])`) — update to `#nb-menu`.

### 6.2 New `== menu module ==` block

Add a unit-style block right after the module loads (next to the other
early blocks, load list at `test_dom.js`), driving `NB.menu`
directly:

- render: item order, `<hr>` for separators, `.danger`, `disabled` +
  `aria-disabled` + `title` + inert on click, `kbd` hint.
- item click closes the menu **then** runs the handler (order assert:
  handler observes `hidden === true`).
- `open()` throws on an item with no `handler`/`submenu`/`disabled`.
- placement: jsdom has no layout, so stub `innerWidth/innerHeight` and
  `offsetWidth/offsetHeight`, then assert the measured-size formula instead of
  the 190/200 magic numbers. §5.3 changes the shipped expectation: the 190 px
  case becomes 150 px (the flip), and the corner case stays 10 px.
- boundary (§5.3): panel max size and floor, flyout right/flip/bottom
  placement, nested placement, resize and panel-scroll re-place, and the
  mirrored grace on a flipped flyout. §5.3's verification list is the
  case list.
- close paths: outside click; Esc; right-click outside `scope`; **not**
  closed by a right-click inside `scope` (module-level twin of the
  :13217 guard); `close(owner)` leaves other owners alone.
- submenu: `button.submenu > div.context-menu` shape, click **opens** `.open` (it does not
  toggle, §5.1 invariant 3) and closes siblings in the same panel, flyout item click closes
  the whole menu.
- `swatch`: the span is the button's first child, empty, `aria-hidden`, and
  `button.textContent` is still the label (§5.2).
- focusFirst: first non-disabled button focused when `true`, untouched
  when absent.

### 6.3 The registry-completeness question

**No renderer-style registry.** `blocks.js` has a registry because each
renderer drags four artifacts that must stay in sync (`index.html`,
`sw.js`, the `ai.js` prompt, `agent.md`) and the completeness test
enforces it. Menu surfaces have no per-surface artifact and no external
documentation — a "surface registry" would be a list with no consumer.
The useful slice of the pattern is two structural checks, in the
completeness style, added to the module block:

- `read("templates/index.html")` contains the `menu.js` script tag
  **before** the `hybrid.js` tag (load order is load-bearing).
- `read("static/sw.js")` PRECACHE includes `menu.js`.

---

## 7. Migration order

Each step lands green; every step is one surface plus its own tests.

1. **Land `menu.js` inert.** Module + singleton host + `index.html`
   script tag + `sw.js` PRECACHE + harness `evalIn` (after `blocks.js`,
   `test_dom.js`) + the new `== menu module ==` block. Nothing
   consumes `NB.menu` yet; the three legacy menus coexist with the
   unused singleton. Suite green.
2. **Migrate `tabs.js`** (smallest: flat items, one open path). Update
   the tab-menu selectors (:13709-13843); delete `#tab-context-menu`
   from `index.html` and the harness. Green.
3. **Migrate `sidebar.js`** (three open paths, flat items). Update
   :12124-12139, :13005-13049, :13172-13280, :16629-16658; delete
   `#context-menu` divs. Green.
4. **Migrate `hybrid.js`** (submenus, `focusFirst`, keyboard anchor,
   `isPlainTextTarget`, `exit` close). Update :6425-6530, :7750-7788,
   :10925-10956, :22099-22157 and both browser suites; delete
   `#hybrid-context-menu` divs; simplify `mermaid-designer.js`.
   Green.
5. **Update the docs.** `frontend.md` module inventory gains the
   `menu.js` row and drops "right-click menus" from the sidebar/tabs
   descriptions; this doc becomes the reference.

During steps 2-4 the not-yet-migrated surfaces keep their own
listeners; they operate on different elements than `#nb-menu`, so no
step interferes with its neighbors.

### Non-goals

- No generic popup framework: edit-bar dropdowns and table-view
  popovers stay as-is (§2.6).
- No icons, checked/radio items, or a third flyout level. Two levels ship today
  (`Insert › Mermaid › …`, `hybrid.js:9822-9831`, `:10340`); Rule 2's grace must stay
  per-level for both. `swatch` (§2.2.1) is neither an icon nor a checked item: it is a palette
  id painted as a dot, and it reports nothing.
- No focus trap; `focusFirst` stays opt-in (§8).
- No viewport flipping for the edit-bar Example flyout (§5.3 out of scope). Right-click menus
  and their flyouts are clamped, and flyouts flip, per §2.4/§5.3.
- No server, `agent.md`, or config changes — menus are pure UI;
  `agent.md` documents the HTTP API.
- No new consumers forced: `vimnav`, `windows`, `activity` do not open
  menus today and are untouched.

---

## 8. Risks & open questions

1. **jsdom has no layout.** `offsetWidth/offsetHeight` are 0, so clamp
   assertions must stub dimensions; real-browser positioning is covered
   only by the two browser suites. Same situation as today's
   `offsetHeight` y-clamp, so no regression — but the unit test must
   stub, not skip.
2. **Submenu flyouts can overflow the right edge** near the viewport
   border. Resolved 2026-12-04 by §5.3: flyouts are `position: fixed`,
   flip left when they would cross the right edge, and are capped and
   scrolled when taller than the viewport. The same amendment caps and
   scrolls oversized panels.
3. **Esc is not consumed.** With a menu open, Esc also reaches other
   Esc handlers, exactly as today (`hybrid.js` has no
   `stopPropagation`). If the menu should claim Esc when open, that is a
   deliberate behavior change to decide separately.
4. **`focusFirst` universality.** Sidebar/tabs keep pointer-only menus
   for now; enabling keyboard-first focus there is one flag each (the
   nav code is already shared and focus-gated). Do it when someone asks
   for keyboard-driven file-tree menus.
5. **Old IDs disappear.** Anything outside the repo selecting
   `#context-menu`/`#tab-context-menu`/`#hybrid-context-menu` breaks.
   Single-user app; the in-repo consumers (mermaid-designer, both test
   suites) are handled in §4.4/§6.1.
6. **`open()` throws on malformed descriptors.** A shipped surface bug
   would break that surface's right-click loudly. Accepted: descriptors
   are static literals, the module block tests validation, and silent
   dead buttons are the alternative this rule exists to kill.
7. **One element, one dispatcher, forever.** The three document
   listeners run on every click/contextmenu/keydown for the life of the
   page, gated by a `hidden` check — strictly cheaper than today's
   eight, and no new listener is added per surface.