# Edit bar — the tab bar's row, one row wide

Status: Current spec — **implemented: D-34, one row at 1280 px and wider**. Chosen by the
user on 2026-12-20; supersedes D-36 (36 px controls in a 45 px row). D-44 and D-36 are kept
for the record, not for choice.

Reference mockup: [`edit-bar-density-mockup.html`](edit-bar-density-mockup.html) — the
shipped D-36 bar, the chosen D-34 bar with the Heading and More menus, the narrow fallback,
the phone strip unchanged, and the light pair. Standalone, no network assets, `html` root
14 px so the boards draw the product's real type.

**Normative source.** This document owns the markdown edit bar's desktop geometry,
control grouping, and menus. It amends `guidelines.md` §2 and §5; `controls.md` §1.3,
§2.3, AC26; `source-editor.md` §1.5, §2.2, §2.3, §7, E11 (superseded by E12), AC19;
`hybrid-mode.md` §1.2, §1.3, E11 (superseded by E12), AC3;
`hybrid-markdown-debug-pane.md` §2 and AC1; `docs/ui/BUILD.md`; the three mockups that
draw the bar; `tests/browser/test_hybrid_browser.js`; `test_mobile_browser.js`; and
`docs/testing/hybrid-regression-checklist.md` B11. It does not change the phone strip, the
coarse-pointer target, the Markdown write path, or the popover menu row height.

Every claim about current code cites `file:line` as of this change.

---

## 1. The report, and the hypothesis

2026-12-20, second report after D-36 shipped: *"i think that it should match the size of the
tab bar. that way we should keep the consistency of our ui"* and *"that mostly not only the
icon size. it also depends on the height of the edit bar."*

D-36 put the controls on the 36 px `lg` rung in a 45 px line (`f7b767e`). Two things are
still true on a fine-pointer desktop:

- **The row is 11 px taller than the tab bar.** Tab bar 34 px (`style.css:838`), edit bar
  45 px one row at 1920. They stack directly on top of each other (`style.css` markup order
  in `index.html:420-441`).
- **The bar is still two or more rows at ordinary widths.** The 27 controls total about
  1 190 px; the bar wraps (`flex-wrap: wrap`, `style.css:922`). Measured on `f7b767e`:

| Window | Editor pane | Rows | Bar height | Tab bar |
|---|---|---|---|---|
| 1920 | 1344 | 1 | 45 | 34 |
| 1440 | 864 | 2 | 85 | 34 |
| 1280 | 704 | 2 | 85 | 34 |
| 1100 | 524 | 3 | 125 | 34 |
| 861 | 393 | 4 | 165 | 34 |

The hypothesis this document tests: **height, not only control size, is the complaint.**
A smaller control alone cannot fix it — 32 px controls in a 41 px row would still be 77 px
at two rows, and a 34 px row that wraps to two rows is 65 px, not 34. So the decision has
two halves:

1. **Height:** the row is the tab bar's row — 34 px at `--font-scale: 1`
   (`calc(34px * var(--font-scale))`), controls on the `--control-h-md` 30 px rung.
2. **Width:** the desktop bar is one row from 1280 px up, by grouping the controls it has
   today into a Heading menu and a More menu — no control is removed, every `data-act` key
   stays.

Constraints kept from earlier decisions (`edit-bar-density.md` history):

| Constraint | Why | Source |
|---|---|---|
| The phone strip is unchanged: 52 px bar, 44 px controls, 24 px separators, sticky actions, sideways scroll | Fingertip floor; phone is one fixed row | `style.css:8807-8857`; `source-editor.md` E10, AC21 |
| A coarse pointer keeps 44 px at 1024 px and wider | A touch tablet that wide takes the desktop shell | `@media (pointer: coarse) and (min-width: 1024px)` (`style.css:970-975`); `guidelines.md` P3 |
| `flex: 0 0 auto` stays on `#edit-bar` | Stops a short column collapsing the phone strip | `style.css:927`; `source-editor.md` E10 |
| `fitPopoverToBar()` stays | Menus anchor to triggers at either end of the bar | `editbar.js:47-59`; `source-editor.md` E9 |
| The +1 px focus offset stays | Rows sit 2 px apart; the shared 2 px ring would reach the next row | `style.css:11360-11362`; `guidelines.md` §6 |
| The 28 px menu row stays | `.eb-menu .eb` is its own geometry | `style.css:995-999`; `controls.md` §2.3 |

---

## 2. The sizes

| | D-44 (history) | D-36 (history) | **D-34 (chosen)** |
|---|---|---|---|
| Control box | 44 × 44 | 36 × 36 | **30 × 30** |
| Token | `--control-h-touch` | `--control-h-lg` | **`--control-h-md`** |
| Control padding-x | 8 | 8 | **6** |
| `--edit-bar-pad-y` | 6 | 4 | **1** |
| Bar gap / row gap | 4 / 4 | 4 / 4 | **2 / 2** (`--space-hair`, matches the tab bar's 2 px tab gap) |
| Separator | 24, margin 4 | 20, margin 4 | **20, margin 2** |
| Actions gap | 4 | 4 | **2** |
| Row height (1 row) | 57 | 45 | **34 = the tab bar** |
| Rows at 1920 / 1440 / 1280 | 1 / 2 / 2 | 1 / 2 / 2 | **1 / 1 / 1** |
| Bar height at 1920 / 1440 / 1280 | 57 / 105 / 105 | 45 / 85 / 85 | **34 / 34 / 34** |
| Rows / height at 1100 / 861 | 3 / 4 → 153 / 201 | 3 / 4 → 125 / 165 | **2 / 2 → 65 / 65** |
| Box ÷ 13 px glyph | 3.4 | 2.8 | **2.3** |

Height formula on a fine pointer, `--font-scale: 1` (the tab-bar floor wins at one row):

```
bar height = max(34, 2·padY + seam + rows·30 + (rows−1)·2)
           = 34 at 1 row, 65 at 2, 97 at 3, 129 at 4
```

At another font scale the tab-bar term is `34px * var(--font-scale)`: at medium (1.0), large
(1.15) and xlarge (1.3) one row equals the tab bar. At **small (0.9)** the tab bar is 30.6 px
but the 30 px control plus 1 px padding and 1 px seam cannot shrink below 33 px, so the bar
is **33 px**, 2.4 px taller — the ladder has no smaller rung that fits a 30.6 px row; accepted
and recorded as an exception (§6.1). The controls stay 30 px (text is `.93rem`, ≤ 17 px at
XL, still clear of the 30 px box).

Measured in a browser on the proposed CSS and markup (Playwright, Chromium, fine pointer,
`--font-scale: 1`):

| Window | Editor pane | Rows | Bar height | Tab bar |
|---|---|---|---|---|
| 1920 | 1344 | 1 | 34 | 34 |
| 1440 | 864 | 1 | 34 | 34 |
| 1280 | 704 | 1 | 34 | 34 |
| 1100 | 524 | 2 | 65 | 34 |
| 861 | 393 | 2 | 65 | 34 |

Both modes: hybrid and source draw the same `#edit-bar` element (`viewer.js:543-547`).

**The one-row claim is bounded by the layout:** default panes (editor column 704 px or
wider) and `--font-scale: 1`. At xlarge (1.3) the text-bearing labels (Heading, `</>`, Save,
Close) grow ≈ 25–30 px in total, which exceeds the ≈ 18 px slack in the source-dirty bar at
704 px, so it wraps to two rows; widening a side panel shrinks the column and does the same.
That is the same wrap fallback (§6.3), not clipping. AC2, AC3 and AC12 name the scale and
pane.

Below 1280 the bar still wraps to its fallback rows; 65 px at two rows is the new floor
there (down from 165 px at 861). No fourth overflow mechanism is added: the grouped menus
are the bar's control layout, not an overflow model, and `flex-wrap: wrap` remains the
narrow-width fallback.

---

## 3. The decision

**Chosen 2026-12-20: D-34 and the grouped single row.** Alternatives, for the record:

| Candidate | Verdict |
|---|---|
| D-36 as shipped | 45 px row does not match the 34 px tab bar; 85 px at 1440/1280 is the complaint. Superseded. |
| 32 px controls only (D-32) | 41 px row, still 0.7× the wrong shape; 77 px at two rows. Not a match to the tab bar and still wraps. Rejected. |
| 34 px row with wrap, no grouping | One row matches; two rows are 65 px at 1440/1280, so the common laptop width still does not match. Rejected. |
| Horizontal scroll on desktop | Always 34 px, but hides ~40 % of the controls at 704 px with no affordance; the phone is the only scrolling surface by canon. Rejected. |
| **D-34 + Heading / More menus** | **Chosen. 30 px controls in the tab bar's 34 px row, one row from 1280 to 1920 in both modes, phone and coarse pointer untouched.** |

Cost, stated plainly: heading levels become two clicks (`Heading ▾` → level), and the
low-frequency controls (code block, examples, table, rule, clear, list move, Markdown
source) move behind `⋯ More`. Frequent formatting (undo/redo, bold/italic/strike/code,
lists, quote, link, image, emoji) stays one click. Every `data-act` key and id is unchanged.

Width budget at the 704 px column (1280 window, both panels open; measured):

| Mode | Controls total | Fits 688 px inner width? |
|---|---|---|
| Hybrid (clean) | ≈ 570 px + `#revert-edit-btn` 30 px + 2 px gap = ≈ 602 px (derived; unmeasured) | yes, ≈ 86 px slack |
| Source, dirty (Preview icon, Save + Close labels) | ≈ 670 px | yes, ≈ 18 px slack; Revert is hidden in source mode |
| Coarse pointer ≥ 1024 | 44 px controls | wraps; accepted touch first (`guidelines.md` §5) |

The `#revert-edit-btn` control ([`edit-exit-dialog.md`](edit-exit-dialog.md) §4.4) joins the
action group in hybrid only: a 30 px `.eb` (`--control-h-md`) plus the group's 2 px gap, so the
hybrid row grows by 32 px — the clean figure moves from ≈ 118 px to ≈ 86 px of slack at the
704 px column. Both numbers are derived from the measured 570 px row, not re-measured; verify
at 1280 when landing (AC16). Source mode, coarse pointer and phone are unchanged in height;
the phone's sticky action group widens by one button (unmeasured; the strip scrolls).

---

## 4. The layout, and the markup

### 4.1 One row, left to right

```
[undo] [redo] | [Heading ▾] | [B] [I] [S] [</>] | [•] [1.] [task] [>] |
[link] [image] [emoji] | [⋯ More]                                   [actions]
```

| Group | Controls | Notes |
|---|---|---|
| History | Undo, Redo | unchanged |
| Heading | one trigger `H ▾` → H1–H6 | replaces six buttons; each row keeps `data-act="h1"…"h6"` |
| Inline | B, I, S, `</>` | unchanged |
| Lists | `•`, `1.`, task, quote, list actions `☰` | `•` and `1.` are glyph-only 30 px buttons with `aria-label` `Bulleted list` / `Numbered list`; the list actions trigger (`list-menu`) carries Move item up/down in its own small menu (both disabled off a list line) |
| Insert | link, image, emoji | emoji panel unchanged |
| More | `⋯` trigger → overflow menu | hidden when empty; shown only when inline controls do not fit (§4.2) |
| Actions | Preview, Save, Revert, Close | Preview becomes the 30 px `#nb-icon-eye` button with `aria-label="Preview"` (keeps `#preview-btn`, adds live `aria-pressed`, `.editing`); in source mode Save and Close keep their text labels; hybrid keeps its existing `✕` Close icon and floppy Save icon and gains `#revert-edit-btn` between Save and Close (30 px icon `#nb-icon-refresh`, visible whenever hybrid is active, clean or dirty, hidden in source mode and preview; phone text `Revert`; [`edit-exit-dialog.md`](edit-exit-dialog.md) §4.4) |

**Overflow candidates.** After the emoji group sit seven controls in DOM order: List actions (`☰`, its Move up/down flyout), Code block, Examples ▾, Horizontal rule, Table, Clear formatting, and the hybrid-only Markdown source (`#hybrid-debug-btn`). Each is inline by default; none is removed.

### 4.2 Menus: Heading, List actions, More overflow

All reuse the shipped menu pattern: wrapper `.eb-overflow`, trigger `.eb` with
`aria-haspopup="true" aria-expanded="false"`, panel `.eb-menu` with `hidden`, rows `.eb`
(28 px full width), wired by `wireBarMenu()` (roles, Arrow/Home/End, Esc, Tab) and
clamped inside the bar by `fitPopoverToBar()` (translate shift; see §4.5).

**Heading menu** — trigger `data-act="heading-menu"`, label `H ▾`; panel
`.eb-heading-menu`, opens down from the trigger's left edge (`min-width: 140px`); six rows
H1–H6.

**List menu** — trigger `data-act="list-menu"`, `☰` inline (icon) / label `List actions`
in More; panel `.eb-list-menu`, two rows Move item up, Move item down, both
`disabled` + `aria-disabled` unless the caret is on a list line (decided when the menu
opens).

**More menu (`⋯`)** — the **overflow menu**, not a permanent home. Its panel
`.eb-more-menu` starts empty. On every layout pass (show, resize, Save appearing, font
change) `reflowOverflow()` resets the seven overflow candidates inline and moves the
rightmost visible ones into More, one at a time, until the bar is one row on desktop (or
a phone strip fits its width without sideways scroll). When nothing is in More the trigger
and its separator are `hidden`; on a 1920 / 1440 window with default panes all controls
fit inline and More is absent. At 1280 (704 px pane) the tail overflows: in hybrid the
Example/Table/Clear/debug rows move, in dirty source the List actions row moves too.

Rows inside More keep DOM order and keep their single node (`data-overflow` candidates:
the inline glyph/icon and the More text are two spans, `.eb-ov-ico` and `.eb-ov-lbl`,
swapped by CSS; the debug row keeps `#hybrid-debug-btn`, `role="menuitemcheckbox"` and
`aria-checked`; the List actions / Examples / Table rows become right-side flyouts inside
More).

| Row (inside More) | `data-act` / id | Kind |
|---|---|---|
| List actions | `list-menu` | submenu row → Move item up/down |
| Code block | `codeblock` | action |
| Examples | `example-menu` | submenu row — flat right flyout of the shared example blocks (Mermaid's eight charts inline, registry order) |
| Horizontal rule | `hr` | action |
| Table | `table-menu` | submenu row — flat right flyout with the 14 table actions |
| Clear formatting | `clear` | action |
| Markdown source | `#hybrid-debug-btn` | toggle row, hybrid only, `aria-checked`, hidden below 1140 px |

### 4.3 Markup sketch (`templates/index.html:441-540`)

```html
<div id="edit-bar" class="edit-bar" hidden>
  undo redo | [H ▾ -> .eb-heading-menu: H1..H6]
  B I S </> | • 1. task > [☰ -> .eb-list-menu: Move item up/down]
  link image emoji | sep
  <span class="eb-extra">                    <!-- overflow candidates, in order -->
    <span class="eb-overflow eb-list"> ☰ / List actions + .eb-list-menu </span>
    <button data-act="codeblock"><span class="eb-ov-ico">{}</span><span class="eb-ov-lbl">Code block</span></button>
    <span class="eb-overflow eb-example"> Examples ▾ + .eb-example-menu (built at load) </span>
    <button data-act="hr"><span class="eb-ov-ico">──</span><span class="eb-ov-lbl">Horizontal rule</span></button>
    <span class="eb-overflow eb-table"> ▦ / Table + .eb-table-menu (14 items) </span>
    <button data-act="clear"><span class="eb-ov-ico">Tx</span><span class="eb-ov-lbl">Clear formatting</span></button>
    <button id="hybrid-debug-btn" role="menuitemcheckbox" aria-checked="false" hidden>
      <span class="eb-ov-ico">split icon</span><span class="eb-ov-lbl">Markdown source</span></button>
  </span>
  <span class="eb-sep" id="edit-bar-more-sep"></span>
  <span class="eb-overflow eb-more">
    <button data-act="more-menu">⋯</button>
    <div class="eb-menu eb-more-menu" role="menu" hidden></div>  <!-- filled by reflowOverflow -->
  </span>
  <span class="eb-actions"> layout Preview (eye) Save #revert-edit-btn (hybrid only) Close </span>
</div>
```

The list-actions wrapper's original next sibling is remembered so `reflowOverflow()` can
put it back in its inline spot; the other six candidates return to `.eb-extra` in order
(`display: contents` keeps them flex items of the bar). `#hybrid-debug-btn` is hidden
(`hidden` attribute) outside hybrid and by CSS below 1140 px.

### 4.4 CSS (`static/css/style.css`)

```css
#edit-bar {
  --edit-bar-pad-y: 1px;                       /* was 4px */
  min-height: calc(34px * var(--font-scale));  /* the tab bar's height, :838 */
  gap: var(--space-hair);                      /* was 4px; tab bar uses 2 */
  ...
}
#edit-bar .eb {
  min-width: var(--control-h-md);              /* was --control-h-lg */
  height: var(--control-h-md);
  padding: 0 6px;                              /* was 0 var(--space-2) */
  ...
}
#edit-bar .eb-sep {
  height: var(--space-5);                      /* stays 20 */
  margin: 0 var(--space-hair);                 /* was 0 var(--space-1) */
}
#edit-bar .eb-actions { gap: var(--space-hair); }   /* was 4px */

/* Overflow: one node per control; inline shows the glyph, inside More the
 * text row. More and its separator hide when nothing overflowed. */
#edit-bar .eb-extra { display: contents; }
#edit-bar .eb-ov-ico { display: inline-flex; align-items: center; }
#edit-bar .eb-ov-lbl { display: none; }
#edit-bar .eb-menu .eb-ov-ico { display: none; }
#edit-bar .eb-menu .eb-ov-lbl { display: inline; }
#edit-bar .eb-sep[hidden], #edit-bar .eb-more[hidden] { display: none; }

/* Panel anchors: inline menus open down left; More opens right; when an
 * overflow wrapper lands in More its panel becomes a right-side flyout. */
#edit-bar .eb-heading .eb-heading-menu { left: 0; right: auto; min-width: 140px; }
#edit-bar .eb-example .eb-example-menu, #edit-bar .eb-table .eb-table-menu,
#edit-bar .eb-list .eb-list-menu { left: 0; right: auto; min-width: 170px; }
#edit-bar .eb-more .eb-more-menu { right: 0; left: auto; min-width: 190px; }
#edit-bar .eb-more-menu .eb-overflow { position: relative; }
#edit-bar .eb-more-menu .eb-overflow > .eb { width: 100%; justify-content: flex-start; height: 28px; }
#edit-bar .eb-more-menu .eb-overflow > .eb-menu {
  top: 0; left: calc(100% - var(--space-1)); right: auto; margin: 0; min-width: 150px;
}

/* Disabled menu rows (Move item up/down off a list): visible, no hover wash. */
#edit-bar .eb-menu .eb:disabled { opacity: var(--opacity-disabled); cursor: not-allowed; }
#edit-bar .eb-menu .eb:disabled:hover { background: transparent; color: var(--text-muted); }

/* Inside the existing phone query (style.css:8807-8857): only these phone
 * overrides change; everything else there stays. */
#edit-bar .eb-actions { gap: var(--space-1); }      /* phone keeps its 4 px */
#edit-bar .eb-emoji-wrap, #edit-bar .eb-list,
#edit-bar .eb-more .eb-overflow { display: none; }  /* no side flyout on touch */
#edit-bar .eb-menu { position: fixed; margin-top: 0; }  /* JS writes left/top */
```

Nothing else in the desktop rules changes: `flex-wrap: wrap`, padding x `--space-2`, seam,
face, radius 6, `.93rem` type, colours, the +1 px focus offset and `.eb-menu .eb` 28 px stay.
The coarse-pointer block (`style.css:970-975`) still raises `.eb` to 44 px; the 34 px
`min-height` does not shrink it. At 1200 px with default panes the 44 px controls wrap to
two rows (47 px one row, 93 px two rows: 2·1 + 1 + rows·44 + (rows−1)·2).

### 4.5 Behaviour contract (`editbar.js`, `hybrid.js`, `viewer.js`)

| Rule | Detail |
|---|---|
| Menu ownership | `editbar.js` owns every bar menu's open/close/focus state in both modes — Heading, List, More, the Examples/Table flyouts, the emoji panel. `hybrid.js` owns none: `heading-menu`, `list-menu`, `more-menu`, `example-menu`, `table-menu` leave `EDIT_BAR_HYBRID_ACTS` so its capture listener lets a trigger click reach `editbar.js`; hybrid keeps only its action acts (`h1`…`h6`, `bold`, `codeblock`, `hr`, `clear`, `table-*`, `list-move-*`, `example-block`, …). |
| Overflow reflow | `reflowOverflow()` runs on show/refresh, window resize, and when Save appears/disappears (`viewer.js` / `hybrid.js` call `NB.editbar.reflow()`). It closes open menus, restores all seven overflow candidates inline in DOM order, hides More and its separator, then moves the rightmost visible candidate into More until the bar is one row (desktop) or `scrollWidth <= clientWidth` (phone). Desktop measures row centres (separators are shorter than buttons); empty More stays hidden. `syncMenuRoles()` re-assigns menu roles after each move. |
| Closing before an action | `editbar.js` adds a capture-phase `click` listener on `#edit-bar`. A listener on the same node still runs when hybrid calls `stopPropagation` (which only stops other nodes), so this listener closes the open menu and flyout whenever the click lands on any menu button (including `#hybrid-debug-btn`) or any other bar control, before the action runs. `onEditBarClick` / the `data-act` router then acts as before. `refresh()` and `hide()` close Heading, More, both flyouts and the emoji panel. |
| Open and state | Opening one menu closes every other menu, flyout and the emoji panel. The trigger carries `aria-haspopup="true"` and `aria-expanded="true"|"false"`; the panel uses `hidden`. The old `example-menu` / `table-menu` top-level toggles are removed from both files; their rows now open submenu flyouts. |
| Keyboard and focus | A shared `wireBarMenu(panel)` replaces `wireMenu()` for these panels (`editbar.js:1113-1140`): `role="menu"` on the panel, `role="menuitem"` on its **direct** visible rows only (`:scope >` or a `closest("[hidden]")` filter so nested flyout rows are excluded from the parent's walk), `role="menuitemcheckbox"` on `#hybrid-debug-btn`. On open, focus moves to the first enabled row; ArrowUp/Down/Home/End move among direct enabled rows; ArrowRight or Enter on a submenu row opens its flyout and focuses its first row; ArrowLeft/Esc in the flyout closes it and focuses its row; Esc in a panel closes it and focuses the trigger; Tab closes all. Hybrid's `onEditBarMouseDown` `preventDefault()` (`hybrid.js:7341-7346`) keeps the content selection in `savedToolbarRange`; moving focus into the panel does not lose it, and the action paths call `ensureEditorSelection()` as today. |
| Outside click | A document click outside the open menu's `.eb-overflow` wrapper (or `.eb-emoji-wrap`) closes the open menu, flyout or emoji panel. A click elsewhere inside the bar is covered by the capture listener above, even in hybrid. |
| Fit and anchoring | `fitPopoverToBar(panel)` changes from overwriting `left`/`right` to clamping by shift: clear `transform`, measure the panel's natural rect and the bar's inner box, and set `transform: translateX(dx)` so the rect sits 4 px inside the bar edge. It never rewrites `left`/`right`, so the More panel's `right: 0` anchor and a flyout's `left: calc(100% - 4px)` anchor survive. Called on open and on resize. |
| List-move disabled state | Computed each time the List menu opens, after the caret/selection is available: source uses `parseListLine(currentLine().text)`; hybrid supplies its `caretListItem()` result through `NB.hybrid.isCaretInList()`, because `currentLine()` reads CM6 which is not the editor in hybrid. Rows get `disabled` + `aria-disabled="true"` and the disabled face in §4.4. |
| Examples / Table / List flyouts | Inline wrappers open their panel down-left like any bar menu; when `reflowOverflow()` moves the wrapper into More, the same panel becomes a right-side flyout (`.eb-more-menu .eb-overflow > .eb-menu`), one at a time. The example list is flattened: Mermaid's eight charts are rows in the same flyout in registry order. Hybrid's old menu-trigger cases are removed; `example-block`, `table-*` and `list-move-*` still arrive at hybrid's action switch. |
| Hybrid debug toggle | The More row keeps `id="hybrid-debug-btn"`, `type="button"`, `aria-controls="hybrid-debug-pane"`, `title`, and uses `role="menuitemcheckbox"` with `aria-checked` (not `aria-pressed`); CSS becomes `#edit-bar #hybrid-debug-btn[aria-checked="true"]`. Its click closes More via the capture listener and toggles the pane as today (`hybrid.js:8824-8828`); shown only in hybrid and at 1140 px+ (`hybrid.js:8896`, `:8989`). |
| Source Preview | `#preview-btn` keeps its click handler and `.editing` class; the template carries `aria-pressed="false"`, and `viewer.js` sets `aria-pressed` beside every `.editing` toggle (`viewer.js:962`, `:1619-1621`). The eye icon is 16 px, `aria-label="Preview"`, title unchanged. |
| Hybrid Revert | `#revert-edit-btn` is owned by `hybrid.js`: `data-act="revert"` in `EDIT_BAR_HYBRID_ACTS` (`hybrid.js:8393-8405`), routed by `onEditBarClick` to `NB.hybrid.revert()`; `hidden` in the template, shown in `enter()` and hidden in `exit()`; the phone flip relabels it with Save/Done (`mobile.js:127-138`). It is never an overflow candidate, so `reflowOverflow()` never moves it into More. |
| Removed | Nothing from the user-facing control set: every pre-D-34 control remains, inline when it fits and in More when it does not. |
| Phone | Geometry stays 52 / 44 / 24 with sticky actions, `flex: 0 0 auto` and the 4 px actions gap. `reflowOverflow()` moves overflow candidates into More until the strip fits; emoji, List actions and the Examples/Table flyout rows are hidden by the phone query (as before), leaving Code block / Horizontal rule / Clear formatting as fixed-menu rows. Because `overflow-x: auto` clips absolute descendants, `.eb-menu` is `position: fixed` on phone and `positionPanel()` writes `left`/`top` from the trigger rect, clamped to the viewport and flipping above near the bottom; it clears inline offsets before every layout so a phone-to-desktop resize returns to CSS anchors. H1–H6 and overflowed controls become menu rows on phone — recorded in AC4. |

---

## 5. The touch floor at 1024 and wider

Unchanged from D-36. The phone query is `(max-width: 860px), ((pointer: coarse) and
(max-width: 1023px))`. A coarse pointer at 1024 px and wider takes the desktop shell and
the `@media (pointer: coarse) and (min-width: 1024px)` block, so every `.eb` is 44 px
(`--control-h-touch`) inside the 47 px row; the bar is 47 px at one row and wraps at narrow columns (two rows = 93 px). Touch first,
density second (`guidelines.md` §5).

A hybrid laptop whose *primary* pointer is a mouse keeps the 30 px desktop size.

---

## 6. Why these values

### 6.1 Why the row is the tab bar's 34 px

The two strips stack with no gap (`index.html:420-441`): topbar 46, tab bar 34, edit bar.
The user's rule is consistency: when both bars are one row they read as one stack of
same-height strips. 34 is the app's existing row height (`style.css:838`), not a new
number, and `calc(34px * var(--font-scale))` is how the tab bar already follows text size
(`style.css:838`). A 30 px control (`--control-h-md`, the secondary-button rung,
`style.css:303`) is the tallest ladder rung that fits inside 34 px with a 1 px seam and
1 px padding; the next rung down (24) would be the off-tone chip size the earlier reports
called cramped. At `--font-scale: 0.9` the tab bar is 30.6 px and the bar's floor is 33 px
(30 control + 2 padding + 1 seam): a 2.4 px difference, recorded as an exception in
`guidelines.md` §6 because the ladder has no smaller rung that fits.

### 6.2 Why 30 px controls are still comfortable for a mouse

WCAG 2.5.8 (AA) floors a pointer target at 24 × 24 CSS px; 30 exceeds it, and the ladder's
`md` rung is the app's standard secondary button (`guidelines.md` §2, §5). Touch keeps 44.
The 13 px glyph fills 2.3× its box — the densest the bar has shipped.

### 6.3 Why wrap stays, below 1280

The bar's desktop overflow has been `flex-wrap: wrap` since the toolbar existed
(`controls.md` §2.3, which forbids a fourth overflow model). At 1100 (pane 524) and 861
(pane 393) the grouped row still does not fit, so it wraps to two rows — 65 px, already
less than the old four-row 165 px. Below 1280 a second row is accepted; the user's target
is the desktop widths where the bar sits under the tab bar. Making those widths one row
too would need either dropping controls or a scrolling toolbar, both rejected in §3.

### 6.4 Why the focus offset stays 1 px

The rows sit 2 px apart and the bar's padding is 1 px, so the shared 2 px outset ring
would still reach the neighbouring row. It is already an exception in `guidelines.md` §6
and does not move with the geometry. The ring paints 1 px outside the 34 px row's top and
bottom edge; the bar does not clip (`overflow: visible` on desktop), so the ring stays
whole. Verify on the 34 px board.

---

## 7. What does not change

| Thing | Value stays | Source |
|---|---|---|
| Phone strip | 52 px bar, 44 px controls, 24 px separators, 4 px actions gap, `nowrap`, sticky actions (Save, Revert, Done in hybrid — Revert is text there, 44 px), sideways scroll; emoji and the More flyout rows hidden; Heading/More menus open as fixed overlays (one visible phone change: controls become menu rows) | `style.css:9799-9820`; §4.5; `edit-exit-dialog.md` §6 |
| Coarse-pointer target | 44 px at 1024 px and wider; wraps at narrow columns (47 px one row, 93 px two rows) | `style.css:970-975` |
| `flex: 0 0 auto` | bar never shrinks in a short column | `style.css:927` |
| Coarse/narrow overflow | `flex-wrap: wrap` | `controls.md` §2.3 |
| Menu rows | `.eb-menu .eb` 28 px, full width | `style.css:995-999` |
| Emoji panel | 268 × 284, 8 × 30 cells | `style.css:1040-1108` |
| Type | `.93rem` rem-based; follows `--font-scale` | `source-editor.md` §7 |
| Colours, radius, focus ring | tokens, `--radius-sm` 6, +1 px offset | `guidelines.md` §6 |
| Ids and `data-act` keys | all kept (no retired act). `#hybrid-debug-btn` switches from `aria-pressed` to `role=menuitemcheckbox` + `aria-checked`; `#preview-btn` gains a live `aria-pressed` | §4.5 |
| Debug toggle breakpoint | hidden below 1140 viewport; visible only inside More | `style.css:11593-11599` |
| `.edit-bar` (the modal bar) | 57 px bar, 32 px tools — a different surface | `edit-window.md` §2 |
| Markdown write path, save, conflict | untouched | — |

---

## 8. Acceptance criteria

| # | Criterion | How it is verified |
|---|---|---|
| **AC1** | On a fine pointer, in **hybrid and source mode**, every inline `#edit-bar .eb` (outside `.eb-menu`) is the 30 px `md` tier | At 1280 × 800 every inline `#edit-bar .eb` computes `height: 30px`, `border-radius: 6px`, `min-width ≥ 30`; menu rows stay 28 px: `tests/browser/test_hybrid_browser.js` `editBarGeometry()` reads `--control-h-md` and filters `:scope` rows; repeat in source mode |
| **AC2** | At default panes and `--font-scale: 1`, the bar's one row equals the tab bar's height | At 1920, 1440 and 1280 × 800 (editor pane 1344 / 864 / 704) the bar is 1 row, `#edit-bar` height equals `#tab-bar` height (34 px), and equals `max(34, 2·padY + seam + rows·30 + (rows−1)·2)`; no control leaves the bar; `#viewer-content` top == bar bottom. In hybrid and source |
| **AC3** | The fallback below 1280 is two rows | At 1100 and 861 × 800, scale 1, the bar is 2 rows and 65 px (hybrid and source); no clipping; the page starts at the bar. At xlarge (1.3) or with a widened side panel the bar may wrap to two rows; no clipping and the page still starts at the bar |
| **AC4** | The phone strip keeps its geometry and its controls stay reachable | 390 × 844 and 844 × 390: 52 px bar, 44 px controls, 24 px separators, 4 px actions gap, sticky actions left — Save 💾, Revert (text), Done in hybrid; opening Heading and More shows fixed-position panels inside the viewport (unclipped, `left`/`top` from the trigger, flips above near the bottom), H1–H6 and the More rows can be activated; emoji and the two flyout rows are hidden (`test_mobile_browser.js`) |
| **AC5** | A coarse pointer gets 44 px at 1024 and wider | At 1200 × 800 with `isMobile: true, hasTouch: true`, `(pointer: coarse)` matches and every inline `.eb` is 44 px; the bar's height follows the formula (47 px one row, 93 px two rows — default panes wrap to two) with no clipping (`test_mobile_browser.js`) |
| **AC6** | Every control survives, once, and More is overflow-only | Heading rows H1–H6 open from `heading-menu`; List menu holds move-up/down; the seven overflow candidates (List actions, codeblock, examples, hr, table, clear, debug) are inline when they fit and move into More only until the bar fits; at 1920 / 1440 default panes More is hidden and all candidates inline; every pre-change `data-act` appears exactly once, plus `#revert-edit-btn` (`data-act="revert"`, hybrid only, never in More) as the fourth visible control of `.eb-actions` with Layout, Save and Close (Preview is hidden in hybrid) |
| **AC7** | Menus follow the bar-menu contract | `role="menu"` per panel with `role="menuitem"` on direct visible rows only (`menuitemcheckbox` + `aria-checked` on the debug row); focus moves to the first enabled row on open; Arrow/Home/End walk direct rows and skip CSS-hidden rows on phone; ArrowRight/Enter opens a flyout, ArrowLeft/Esc returns; Esc closes and returns focus to the trigger; Tab closes all; outside click closes; one menu/flyout/emoji open at a time; `aria-expanded` tracks state; `fitPopoverToBar` shifts by `translateX` and keeps the anchors inside the bar |
| **AC8** | An item click closes its menu before acting, in both modes | In hybrid, clicking `H2` inside Heading applies the heading, closes the menu, keeps the caret; clicking an example or table row in a More flyout applies it and closes both levels; clicking a non-menu bar control (bold, undo) while a menu is open closes it in both modes; hiding the bar closes every menu |
| **AC9** | List move rows are disabled off a list, visibly | Opening More with the caret in a paragraph sets `disabled` + `aria-disabled="true"` and paints opacity .45, `cursor: not-allowed`, no hover wash; on a list item both enabled; clicking moves the item in both modes; in hybrid the state comes from `caretListItem()` |
| **AC10** | No type, colour, or radius change beyond the disabled paint | `.93rem` glyphs, token colours, 6 px radius unchanged; `foundations.md` pairs untouched; the one added paint is the disabled menu row using `--opacity-disabled` |
| **AC11** | Focus ring stays whole on the 34 px row | Tabbing to a bar control paints the 2 px `--focus-ring` at 1 px offset, not clipped; menu rows keep their own focus/hover state |
| **AC12** | Source mode fits one row clean and dirty at scale 1, 704 px | At 1280 × 800 source clean: one row 34 px; with a dirty `#save-btn` visible: one row 34 px (≈ 670 px used of 688 px inner) |
| **AC13** | Markdown debug toggle still drives the pane | Its inline icon / More row carries `role=menuitemcheckbox` + `aria-checked`, toggles `#hybrid-debug-pane` and `.hybrid-debug`, closes More on click when overflowed, returns focus to the page, and is hidden outside hybrid and below 1140 px |
| **AC14** | `Preview` exposes its state | The source-mode eye button's `aria-pressed` matches the split state after each toggle (`viewer.js`), starting `false` |
| **AC15** | At small font scale the bar's floor is stated, not hidden | At `--font-scale: 0.9` one row is 33 px against a 30.6 px tab bar (exception `guidelines.md` §6); no clipping |
| **AC16** | The hybrid bar stays one row at 1280 with `#revert-edit-btn` in the action group | At 1280 × 800, `--font-scale: 1`, default panes: hybrid clean is one 34 px row with Revert shown and `#save-btn` hidden, the hybrid row ≈ 602 px of the 688 px inner width (unmeasured; verify — AC6 of `edit-exit-dialog.md`); a dirty hybrid row (Save + Revert + Close) still fits one row; Revert never appears in More or in source mode |

---

## 9. Canon updated with the code

| File | Anchor | Change applied |
|---|---|---|
| `guidelines.md` | §2 toolbar-size rule | Rewrite: the markdown bar shares the tab bar's 34 px line (`calc(34px * --font-scale)`), 30 px `--control-h-md` controls; one row from 1280 up by grouping; coarse 44; phone 52/44/24 |
| `guidelines.md` | §5 geometry canon, "Markdown edit bar" row | `34 px line = tab bar height, 30 px controls; 1 row 34 px at 1920–1280, wraps to 2 rows 65 px at 1100/861; coarse 44 in 47` |
| `guidelines.md` | §6 exception, "Markdown edit bar" | Rows sit 2 px apart (was 4) |
| `controls.md` | §1.3 inventory, `#edit-bar .eb` | `30 × 30`, target `Toolbar button, md` |
| `controls.md` | §2.3 anatomy `Height` row, separator, overflow table | 34 px line, 30 px controls, 2 px gap, 20 px separator with 2 px margins; one row via Heading/More menus, wrap below 1280 |
| `controls.md` | §3.1 focus table, "36 px markdown bar" | `34 px markdown bar` |
| `controls.md` | AC26 | Restate at 30 px / 34 px with the formula and the two breakpoints |
| `source-editor.md` | §1.5 measured bar heights | 34 / 34 / 34 / 65 / 65 px at 1 row / 1 / 1 / 2 / 2 rows; text updated |
| `source-editor.md` | §2.2 geometry table and measured paragraph | padding 1, gap 2, button 30, padding-x 6, separator margin 2, actions gap 2, Preview eye icon; measured 34/65 |
| `source-editor.md` | §2.3 wrapping, overflow, scroll | Menus carry the width; wrap is the below-1280 fallback |
| `source-editor.md` | §7 table | rows at 1280 and 861: 1 and 2 |
| `source-editor.md` | E11, AC19, AC5, AC20, §2.4, §2.6 phone strip, §2.3 disabled, §7, §8.1, P15 | E11 marked **superseded by E12**; E12 added; AC19/AC5/AC20 restated; phone strip text updated for menu rows; disabled paint recorded; P15 resolved by E12; the old "26 px button" paragraph and padding/gap token row corrected |
| `hybrid-mode.md` | §1.2 "Edit bar" row, §1.3 rows, §9 table | 34 px single row 1280+; 65 px at 1100/861; 30 px controls; Preview hidden, More carries Markdown source |
| `hybrid-mode.md` | §1.3 block-offset sentence | first block moves down by bar + 4: 38 px at 1280+; 69 at 1100/861 |
| `hybrid-mode.md` | E11, AC3 | E11 marked **superseded by E12**; add **E12**; AC3 restated (1 row 34 at 1280/1440/1920, 2 rows 65 at 1100/861; never scrolls horizontally) |
| `hybrid-markdown-debug-pane.md` | §2.1 toggle anatomy, §2.2 placement, §2.4 symbol, §8 exception, AC1, §6 ARIA | Toggle is a More menu row (`.eb-menu .eb`, 28 px, full width), label `Markdown source`, `role=menuitemcheckbox` + `aria-checked`, `title` kept, no split icon, visible only while More is open; the pane's Tab reachability follows the menu |
| `docs/ui/BUILD.md` | Known exceptions | Markdown edit bar: 30 px controls in the 34 px tab-bar row, 44 px coarse, +1 px focus offset |
| `docs/ui/README.md` | `edit-bar-density` rows | Current spec — implemented: D-34, grouped one row |
| `edit-bar-density-mockup.html` | whole file | Boards redrawn for D-34: chosen bar with Heading/More, 36 px before, 393 fallback, phone, light |
| `hybrid-mode-mockup.html` | `.editbar`/`.eb` CSS and every bar | 30/34 geometry and the grouped row |
| `source-editor-mockup.html` | desktop `.edit-bar`/`.eb` rules and the desktop bars | 30/34 geometry and the grouped row; phone `.strip` stays 44 |
| `hybrid-markdown-debug-pane-mockup.html` | `.editbar`/`.eb` rules and the toggle markup/boards | 30/34 geometry; the toggle drawn as a More row |
| `tests/browser/test_hybrid_browser.js` | `editBarGeometry()` `:90-132`, tier check `:640-651`, source repeat `:663-674`, wrap sweep `:694-722`, and existing clicks on `[data-act="h1"]` `:3637`, `hr` `:2853`, `#hybrid-debug-btn` `:2314`, `:5805`, `:5902`, `:5929` | helper reads `--control-h-md` and filters out menu rows; expected height uses the tab-bar floor; assert 1 row at 1280/1440/1920 and 2 rows at 1100/861; menu checks for AC6–AC9, AC12–AC15; existing clicks open the holding menu first |
| `tests/dom/test_dom.js` | duplicate `#edit-bar` fixture `:361-434`, "no More overflow button" `:8421-8423`, menu assertions `:8665-8667`, `list-menu` blocks `:8804-8826`, `:23232-23258` | fixture and assertions updated to the Heading/List/More markup, overflow candidates, new menu/ARIA checks |
| `tests/browser/test_mobile_browser.js` | compact 36 px comment/check `:2916-2926`; phone bar checks | base 30 px; coarse 44 px; phone geometry plus fixed-overlay menu reachability and 4 px actions gap (AC4) |
| `viewer.js`, `hybrid.js`, `editbar.js` | preview-toggle class writes (`viewer.js:962`, `:1619-1621`); `EDIT_BAR_HYBRID_ACTS`, menu cases and capture listener (`hybrid.js:7306-7324`, `:7360-7500`, `:8824-8828`, `:8974`); `fitPopoverToBar`, `wireMenu`, `refresh` (`editbar.js:47-59`, `:1027-1036`, `:1085-1096`, `:1113-1140`) | `aria-pressed` on Preview; menu state moves to `editbar.js`, `hybrid.js` stops claiming triggers and owns no menu state; capture close; shift-clamp fit; phone fixed-menu coordinates; close menus in `refresh` |
| `docs/testing/hybrid-regression-checklist.md` | B11 | Restate: 30 px controls in the 34 px tab-bar row; one row 1280+; 2 rows 65 below; phone geometry unchanged with fixed-overlay menus |
| `edit-exit-dialog.md` | §4.4 Revert control, §6 phone, §9 AC15 | Adds `#revert-edit-btn` between `#save-btn` and `#close-edit-btn` (30 px icon desktop, `Revert` 44 px phone, hybrid only); §3 budget and AC16 here record the 32 px growth |
| `hybrid-mode.md` | §1.2 Revert row, §8 Revert row, §9 edit-bar row | Revert listed in the action group; Save/Done/Revert sticky on the phone |
| `tests/browser/matrix/controls*.json` | enumerate the bar's buttons | regenerate after `#revert-edit-btn` lands |

Not in scope: the modal `.edit-bar` (`edit-window.md`); `archive/` is frozen.
`tests/browser/matrix/controls.json` enumerates the bar's buttons and must be regenerated
with its generator after the markup change; `tests/browser/matrix/build-controls.js` carries
the `edit-bar` expectations that go with it.

---

## 10. Handoff

One landing change, in order:

1. **Markup** — `templates/index.html:441-519` per §4.3 (Heading menu, More menu, glyph-only
   lists, Preview eye icon + `aria-pressed="false"`, debug row as `menuitemcheckbox`).
2. **CSS** — `static/css/style.css` per §4.4: the row/control/separator/gap values, the two
   panel-anchor rules, the disabled-row paint, the phone-query overrides (4 px actions gap,
   hide the phone flyout rows and List trigger, fixed `.eb-menu`), the overflow
   `.eb-extra` / `.eb-ov-ico` / `.eb-ov-lbl` rules and the debug selector
   `[aria-checked="true"]`.
3. **JS** —
   - `editbar.js`: own every bar menu (Heading, List, More, Examples/Table flyouts, emoji)
     in both modes; `wireBarMenu()` with the focus/keyboard/ARIA contract; capture-phase
     close-before-action listener; shift-clamp `fitPopoverToBar()`; flattened Examples list;
     phone fixed-overlay coordinates with inline offset reset; close all menus in
     `refresh()`/`hide()`; `reflowOverflow()` + `reflow` exported for Save/visibility
     changes, and `syncMenuRoles()`; List-menu open hook for the move-row disabled state.
   - `hybrid.js`: drop menu triggers from `EDIT_BAR_HYBRID_ACTS` and delete its
     `example-menu`/`table-menu`/`list-menu` cases; keep action acts; expose
     `isCaretInList()`; `#hybrid-debug-btn` uses `aria-checked`; call `NB.editbar.reflow()`
     after bar label/debug changes; onDebugToggle still runs.
   - `viewer.js`: set `aria-pressed` beside every `#preview-btn.editing` toggle; call
     `NB.editbar.reflow()` when Save appears/disappears.
4. **Tests** — update the existing suite first: `tests/dom/test_dom.js` fixture and
   assertions; `tests/browser/test_hybrid_browser.js` helper + menu-aware click paths;
   `test_mobile_browser.js`; regenerate `tests/browser/matrix/controls.json`. Then add
   AC6–AC9 and AC12–AC15 checks. Run the hybrid, mobile, DOM and controls suites.
5. **Canon and mockups** — the §9 rows and the four mockups.

Measured target at landing (default panes, `--font-scale: 1`): hybrid and source at 1920 /
1440 / 1280 = one 34 px row equal to the tab bar; 1100 / 861 = 65 px (two rows); coarse 1200
= 44 px controls (two rows at default panes); phone 52 / 44 / 24 with fixed-overlay menus
unclipped. At xlarge or a widened side panel the bar may wrap to two rows; no clipping.

Not scheduled: a 3-row or smaller control; a scrolling desktop bar.
