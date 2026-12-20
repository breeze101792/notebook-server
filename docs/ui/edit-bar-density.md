# Edit bar density — how big the markdown toolbar is

Status: Current spec — **implemented: D-36**. Chosen by the user on 2026-12-20; the CSS, the
tests and the canon updates in §9 landed together. D-32 is kept for the record, not for choice.

Reference mockup: [`edit-bar-density-mockup.html`](edit-bar-density-mockup.html) — the same
shell and note drawn at D-44 (shipped), D-36 (recommended) and D-32, in a 704 px and a 393 px
editor column, the light pair, and the phone strip with its size marked unchanged.
Standalone, no network assets, `html` root 14 px so the boards draw the product's real type.

**Normative source.** This document owns the markdown edit bar's control size on a fine
pointer. It amends `source-editor.md` §1.5, §2.2, §7, E8 and AC19; `guidelines.md` §2 and §5;
`controls.md` §2.3 and AC26; `hybrid-mode.md` §1.2–§1.3, E11 and AC3;
`hybrid-markdown-debug-pane.md` §2 and AC1; `docs/ui/BUILD.md`; and the three mockups that draw
the bar. It does not touch the markup, the JS, the Markdown write path, or any phone value: the
change is three declarations, one added declaration in the phone rule, and one media block in
`style.css`. §6 answers the two size questions this decision raised: why the phone strip keeps
44 px (§6.1), and why the row is 45 px rather than the tab bar's 34 (§6.2).

Every claim about current code cites `file:line`.

---

## 1. The report, and the hypothesis

2026-12-20: *"in hybrid edit mode the edit bar icon is way too big."*

The bar shipped 44 px controls in a 56 px line (`source-editor.md` E8, commit `dceac96`). Its
one row is taller than the tab strip above it (34 px, `style.css:838`) and than the topbar's
≈30 px buttons (`style.css:412-421`; `controls.md` §1.3), and at the 704 px editor column it
takes three rows — 153 px of a 720 px window (`source-editor.md` §7). Its glyphs are `.93rem`,
which is **13 px**, not 15: the root is `calc(14px * var(--font-scale, 1))`
(`style.css:355-359`, `:947`). So each button draws a 44 px box around a 13 px mark.

**The hypothesis:** the box is what reads big, not the mark. It is a hypothesis, not a
measurement — the only instrument that tests it is the mockup, which draws the product's real
type. If the user means the mark, none of these options answers it: the glyphs stay 13 px in
all three, and the next step would be a glyph change, which this document does not make.

History, from `source-editor.md` E8: 26 px (off-ladder, read cramped) → 44 px (this report).
32 px was tried on 2026-12-18, rejected as too small, and never shipped; it is kept here as
D-32 because the row that judgement was made in is not recorded.

Constraints:

| Constraint | Why | Source |
|---|---|---|
| The phone strip renders exactly as today | 52 px bar, 44 px controls, 24 px separators, sticky actions, sideways scroll | `style.css:8807-8843`; `source-editor.md` E10, AC21; checklist K5 |
| A coarse pointer keeps 44 px at 1024 and wider | The phone query stops at 1023 px, so a bigger tablet inherits the desktop rule | `guidelines.md` P3; §5 below |
| `flex: 0 0 auto` stays on `#edit-bar` | It is what stops a short column collapsing the phone strip to 23 px | `style.css:927`; E10 |
| `flex-wrap: wrap` stays the desktop overflow | No fourth overflow model | `controls.md` §2.3 |
| `fitPopoverToBar()` stays | A narrower bar moves a trigger, it does not remove the overhang | `static/js/editbar.js`; E9 |
| The +1 px focus offset stays | The rows stay 4 px apart | `style.css:11347-11349`; `guidelines.md` §6 |

---

## 2. The three sizes

| | D-44 (shipped) | D-36 (chosen) | D-32 (rejected) |
|---|---|---|---|
| Control box | 44 × 44 | **36 × 36** | 32 × 32 |
| Token | `--control-h-touch` | **`--control-h-lg`** | `--control-h-body` |
| `--edit-bar-pad-y` | 6 px | **4 px** | 4 px |
| Separator | `--space-6` 24 | **`--space-5` 20** | `--space-5` 20 |
| Bar, 1 row | 57 | **45** | 41 |
| Bar at 2 / 3 / 4 rows | 105 / 153 / 201 | **85 / 125 / 165** | 77 / 113 / 149 |
| Box ÷ 13 px glyph | 3.4 | **2.8** | 2.5 |
| Radius, type, colours | `--radius-sm` 6, `.93rem`, token-only | identical | identical |

Bar height is `2·padY + 1 + rows·box + (rows−1)·4`. Measured on the shipped CSS, hybrid, fine
pointer, `--font-scale: 1`:

| Window | Editor pane | Rows | Bar |
|---|---|---|---|
| 1920 | 1344 | 1 | 45 px |
| 1440 | 864 | 2 | 85 px |
| 1280 | 704 | 2 | 85 px |
| 1100 | 524 | 3 | 125 px |
| 861 | 393 | 4 | 165 px |

The five widths are asserted for the formula, for clipping and for the page starting at the bar
(`tests/browser/test_hybrid_browser.js`, the wrap sweep). The row counts themselves are
measured, printed by that sweep on every run, and recorded here as a snapshot: a platform with a
different font stack can wrap differently, so the count is deliberately not asserted.
`source-editor.md` §1.5 and §7 carry the same table.

Below 32 the ladder's next rung is 24 (`--control-h-sm`), not 26: an off-ladder number is
exactly what E8 removed.

---

## 3. The decision

**Chosen 2026-12-20: D-36.** The alternatives, for the record:

| Candidate | Verdict |
|---|---|
| 26 (pre-E8) | Off the 24 / 30 / 32 / 36 / 44 ladder, and the report that started E8 was that it read cramped. No. |
| 32 | Tried on 2026-12-18, rejected as too small, never shipped. Rejected here: 45 px is already a visible reduction, and one step further trades density for a chip row. |
| **36** | **Chosen. On the ladder (`.activity-btn`, 36 × 36 at `style.css:498-500`; token `--control-h-lg` at `:305`), 8 px below today, a visible reduction without going back to the strip that read cramped. Box ÷ glyph 2.8 — the densest the bar has shipped.** |
| 44 (today) | This report. |

36 also keeps the shell's vertical rhythm readable: tab strip 34 + bar 45 reads as a toolbar
under a tab strip.

---

## 4. The change

Three value replacements, one added declaration, one media block — all in `style.css`:

```css
#edit-bar {
  --edit-bar-pad-y: 4px;           /* was 6px, style.css:917 */
  ...
}

#edit-bar .eb {
  ...
  min-width: var(--control-h-lg);  /* was var(--control-h-touch), :936 */
  height: var(--control-h-lg);     /* was var(--control-h-touch), :937 */
  ...
}

#edit-bar .eb-sep {
  ...
  height: var(--space-5);          /* was var(--space-6), :960 */
  ...
}

/* Inside the phone query (style.css:8672): the strip's separators keep
 * their 24 px. The base rule above is the only place their height is
 * declared, so this has to be restated or the phone shrinks. */
#edit-bar .eb-sep {
  flex: 0 0 1px;
  height: var(--space-6);          /* added at :8833 */
  margin: 0 2px;
}

/* A coarse pointer keeps the touch target at 1024 and wider: the compact
 * row above is the fine-pointer size, and a tablet that wide does not
 * take the phone query. Qualified like the two existing tablet blocks
 * (style.css:5793, :11870) so it can never reach inside the phone query. */
@media (pointer: coarse) and (min-width: 1024px) {
  #edit-bar .eb {
    min-width: var(--control-h-touch);
    height: var(--control-h-touch);
  }
}
```

Nothing else in the stylesheet changes. For D-32 the two `.eb` values read
`var(--control-h-body)` and the bar is 41 px.

The block's own comment (`style.css:909-917`) stated the 44 px tier and the 57 px line; it was
rewritten with the new numbers as part of the change.

**One bar, two modes.** `#edit-bar` is the same element in source mode and in hybrid
(`static/js/viewer.js:543-547`; `tests/browser/matrix/controls.json` lists the bar's `source`,
`hybrid` and `hybrid-dirty` states). The change therefore resizes the source editor's toolbar
too, identically. That is deliberate — one toolbar, one size — and both modes are in AC1.

---

## 5. The touch floor at 1024 and wider

The phone query is `(max-width: 860px), ((pointer: coarse) and (max-width: 1023px))`
(`style.css:8672`). A coarse pointer above 1023 px takes the desktop shell and, with only the
base rule, the compact bar — 36 px targets on a touch screen. The block in §4 prevents that:
every coarse pointer at 1024 and wider keeps 44 px.

The qualified query is not decoration. A bare `@media (pointer: coarse)` also matches inside
the phone query, where `#edit-bar .eb` is already 44 (`:8824-8830`) at the same specificity, so
the phone's size would then depend on source order. `(pointer: coarse) and (min-width: 1024px)`
cannot reach it, and it matches the codebase's two existing tablet blocks.

A wide touch tablet keeps the 44 px box with the 13 px glyph — the "empty box" this change
exists to fix. That is the accepted trade: touch first, density second. Its row is 53 px
(44 + 4 + 4 + 1) and its separators stay 20 px; only the phone strip keeps 52 / 24.

A hybrid laptop whose *primary* pointer is a mouse keeps 36 even though it has a touchscreen.
That is how the rest of the app sizes touch affordances: `(pointer: coarse)` means the primary
pointer, and the two existing tablet blocks use the same test.

---

## 6. Why the sizes differ

### 6.1 Why the phone strip is not the same size

The bar is one component in both places. Its size follows the **input device**, not the
surface. Three reasons, and they hold for every control in the app, not just this one.

1. **The floor belongs to the finger, not the row.** A fingertip needs 44 × 44 CSS px to land
   reliably (Apple HIG 44 pt; WCAG 2.5.5, AAA, 44 × 44 — the AA floor in 2.5.8 is 24 × 24). A
   mouse hits 24 comfortably. At 36 the phone strip would put every control under the floor the
   rest of the phone shell meets (`guidelines.md` §5 "Phone targets 44 × 44", AC19).
2. **The same number costs the two surfaces differently.** On the phone the bar is one fixed
   row — `calc(var(--m-hit) + 8px)` = 52 px (`style.css:8811`) — that scrolls sideways: its
   height is paid once. On the desktop it wraps, so the control height multiplies by rows: 44
   is three rows and 153 px at the 704 px column, and 201 px at 393. Twelve pixels off the
   control buys 12 px per row on the phone and 36 px on a three-row desktop bar.
3. **It is already the app's rule.** The topbar is 46 px with ≈30 px buttons on desktop and
   52 px with 44 px targets on a phone (`guidelines.md` §5); a tree row is 22 px and 44–48 on a
   phone; and two existing blocks raise targets to 44 for a coarse pointer at any width
   (`style.css:5793`, `:11870`). The bar follows the same rule rather than inventing one, which
   is why §4 adds a third coarse-pointer block instead of a special case.

One number everywhere was considered and rejected at both ends: 36 everywhere drops the phone
under its floor, and 44 everywhere is the report that opened this document. There is no middle
value that satisfies both, because the constraints do not overlap — a mouse wants small, a
fingertip wants large.

### 6.2 Why the row is 45 px and not the tab bar's 34 px

Asked on 2026-12-20, because the two strips stack on desktop. They do not match, on purpose:

- **A 34 px row cannot hold a 36 px control.** Equal rows therefore means the control drops to
  32 with no vertical padding (32 + the 1 px seam = 33): D-32, in the cramped line E8 was
  written to remove. The choice is 36 px controls in a 45 px row, or equal rows with smaller
  buttons — not both.
- **Growing the tab bar to 45 is the worse trade.** The tab strip exists in read mode; the edit
  bar exists only while editing. `tab-bar.md` owns its 34 px and its own ACs, and resizing the
  more common surface to match the rarer one is backwards.
- **The app's consistency axis is the control ladder, not equal row boxes.** The shell already
  ships 46 (topbar), 48 (rail), 34 (tab bar) and now 45 (edit bar); every row is its tallest
  control plus its own padding, and every control sits on 24 / 30 / 32 / 36 / 44. Two rows read
  as one system when their controls and faces match, which they do: the same
  `--surface-panel` face, the same `--border` seam, the same 6 px radius.
- **On the phone the question does not arise.** The tab bar is hidden while editing
  (`style.css:8791`), so the strip sits directly under the 52 px top bar.

If the 11 px step ever reads as a band rather than a stack, the knob is `--edit-bar-pad-y: 2px`
— a 41 px row, the control unchanged. It is not applied: 4 px either side is what keeps the
wrapped rows distinct from each other.

---

## 7. What does not change

| Thing | Value stays | Source |
|---|---|---|
| Phone strip | 52 px bar, 44 px controls, `nowrap`, sticky actions, hidden flyout groups | `style.css:8807-8843` |
| Phone separators | 24 px — restated in the phone rule, see §4 | `style.css:8833` |
| `flex: 0 0 auto` | the bar never shrinks in a short column | `style.css:927` |
| Desktop overflow | `flex-wrap: wrap`, 4 px row gap | `controls.md` §2.3 |
| Markup, `data-act`, ids | untouched — no `index.html` edit | `index.html:441-535` |
| Type | `.93rem`, rem-based, so `--font-scale` XL still grows the row count | `source-editor.md` §7 |
| Glyphs | text characters plus 16 px `.icon` SVGs | `foundations.md` §9.1 |
| Colours, radius, focus ring | `--radius-sm` 6, token colours, `--focus-offset` +1 px | `guidelines.md` §6 |
| Menu and popover rows | `.eb-menu .eb` stays 28 px; the emoji panel is untouched | `style.css:995-999`, `:1040-1108` |
| Debug toggle visibility | hidden below a 1140 px viewport | `style.css:11594-11595` |
| `.edit-bar` (the modal bar) | 57 px bar, 32 px tools — a different surface | `edit-window.md` §2 |

---

## 8. Acceptance criteria

| # | Criterion | How it is verified |
|---|---|---|
| **AC1** | On a fine pointer, in **hybrid and source mode**, every visible `#edit-bar .eb` is the `lg` tier | At 1280 × 800 every `#edit-bar .eb` computes `height: 36px` and `border-radius: 6px`, and `min-width ≥ 36`: `tests/browser/test_hybrid_browser.js:589-640`, reading `--control-h-lg` instead of `--control-h-touch` at `:592`; repeat once in source mode |
| **AC2** | The bar's height is still its row | `2·padY + seam + rows·36 + (rows−1)·4` ± 0.5, `rows ≥ 1`, no control's box leaves the bar's box, `#viewer-content` top == bar bottom — the existing three checks, unchanged in form |
| **AC3** | The phone strip is unchanged | 390 × 844: 52 px bar, 44 px controls, 24 px separators. 844 × 390 with `--m-kb: 250px`: bar 52, every control 44 and unclipped, page starts at the bar (`test_mobile_browser.js`; checklist K5) |
| **AC4** | A coarse pointer gets 44 px at 1024 and wider | At 1200 × 800 in a context with `isMobile: true, hasTouch: true` (the method `foundations.md` AC13 prescribes, already used at `test_mobile_browser.js:525-527`), `(pointer: coarse)` matches and every `#edit-bar .eb` is 44 px. Required, not skippable |
| **AC5** | No type change | A text button and `.eb b` compute `0.93 ×` the `html` font-size — 13.02 px at scale 1 — and the value stays rem-based, so `--font-scale` XL still grows it. Asserted as a ratio against `getComputedStyle(document.documentElement).fontSize`, never a px literal |
| **AC6** | No glyph change | `.eb > .icon` is 16 × 16 in every control; the icons shrink only because the box does |
| **AC7** | No visual change beyond geometry | The diff adds no hex, no token, and no rule outside §4; dark and light differ from today only in height, padding and separator length |
| **AC8** | The exception registry grows by nothing | The +1 px focus offset is unchanged and still correct: the row gap stays `--space-1` |

---

## 9. Canon updated with the code

| File | Anchor | Change applied |
|---|---|---|
| `guidelines.md` | §2, "The markdown toolbar uses the touch target on every surface" (L87-90) | Rewrite as the two-rung rule: **fine pointer** `--control-h-lg` 36 in a 45 px line; **coarse pointer** `--control-h-touch` 44 in a 53 px row at every width; the phone strip stays 52 / 44 / 24. The wrapping sentence and the +1 px note stay |
| `guidelines.md` | §5 geometry canon, "Markdown edit bar" row (L204) | `36 px controls in a 45 px line; 45 / 85 / 125 / 165 px at 1 / 2 / 3 / 4 rows, wrapping` |
| `guidelines.md` | §6 exception "Markdown edit bar \| +1 px focus offset" (L229) | Unchanged; confirm the wording still says the rows are 4 px apart |
| `controls.md` | §2.3 anatomy (L241-242) | The separator is `1 × 20 px` in the markdown bar; the phone strip keeps 24 |
| `controls.md` | §2.3 anatomy, `Height` row (L246) | Desktop markdown bar: 45 px line, 36 px controls (`--control-h-lg`), 45 / 85 / 125 / 165 px at 1–4 rows |
| `controls.md` | §1.3 inventory, `#edit-bar .eb` (L80) | `36 × 36`, target component `Toolbar button, lg` |
| `controls.md` | AC26 (L1137) | Restate at 36 px: computed height 36, radius `--radius-sm`, the formula above, no box leaves the bar |
| `source-editor.md` | §1.5 (L111-129) | Measured heights and rows for 36; the sentence that 57 px is also the edit-window bar is unaffected |
| `source-editor.md` | §2.2 (L173-197) | Button box, separator `--space-5`, the measured paragraph |
| `source-editor.md` | §7 table (L604-614) | The rows each column takes at 1280 and 861 |
| `source-editor.md` | E8 (L688) | Mark it superseded; add **E11** in this document's own numbering (`hybrid-mode.md` has a separate E11 on the same subject, amended two rows below) recording the 2026-12-20 report, the 36 px target and the coarse-pointer block |
| `source-editor.md` | AC19 (L742) | 36 px tier and the new formula |
| `source-editor.md` | P12 (L772), P14 (L774) | P12 resolved by E8, amended by the new E11; P14 notes the reduced cost and stays unapplied |
| `hybrid-mode.md` | §1.2 "Edit bar" row, §1.3 two rows, §1.3 block-offset sentence (L88) | 45 / 85 / 125 / 165 px, 36 px controls; the first block moves down by 45 + 4 px, not 57 + 4 |
| `hybrid-mode.md` | E11 (L781) | The bar's controls take the `lg` target on a fine pointer, 4 px bar padding, 4 px gap, radius 6, separator 20; the phone keeps 44 / 24 |
| `hybrid-mode.md` | AC3 (L808) | the layout delta is the bar at 45 / 85 / 125 / 165 by rows |
| `hybrid-markdown-debug-pane.md` | §2 box and icon rows (L50-51), AC1 (L391) | 36 px box, 16 px icon |
| `docs/ui/BUILD.md` | L71 | The new geometry line |
| `hybrid-mode-mockup.html` | L157-170 | `--tool: 36`, pad-y 4, separator 20 |
| `source-editor-mockup.html` | the desktop `.eb` at L255-271 and `.eb-sep` at L279-285 | 36 / 20; the `.strip` block at L566-588 is the phone preview and stays 44 / 24 |
| `hybrid-markdown-debug-pane-mockup.html` | the bar at L125-139 and `.ebsep` at L146 | 36 / 20; the phone `.eb` at L207 stays 44 |
| `tests/browser/test_hybrid_browser.js` | the `editBarGeometry` helper at `:90-132` (token read at `:94`), the hybrid tier check at `:641-645`, the source-mode repeat at `:664-674`, the wrap sweep at `:694-722` | `--control-h-lg` in the helper, the two new blocks, and the comment's 36 / 45 wording |
| `docs/testing/hybrid-regression-checklist.md` | after B10 (L143) | **B11** — the desktop bar is the `lg` rung: 36 px controls, bar is its rows, page starts at the bar; `AUTO-br`, the AC1 check |

Not in scope: `tests/browser/matrix/controls.json` carries no geometry; `docs/ui/controls-mockup.html`
draws the phone bar only; `archive/` is frozen.

---

## 10. Handoff

Landed in one commit: §4, AC1–AC8, the §9 table, the measured table in §2, and checklist row
B11. The phone separator declaration and AC3's 24 px check landed with the size change — the
base rule is the only place that height is declared.

Suites at the landing: `test_hybrid_browser.js` 607 ok / 0 failed (including the source-mode
repeat and the five-width sweep over three runs); `test_typography.js` 10 ok / 0 failed;
`test_dom.js` 6417 ok. `test_mobile_browser.js` passes every check this change adds — the 52 px
row, the 24 px separators and the 1200 px coarse pointer — but its pre-existing `a toolbar tap
formats the selection` check is flaky on this machine: it times out or reads the wrong state in
roughly half of all runs, on the old stylesheet as well as the new one (verified by reverting
`style.css` alone), at 390×844 and at 932×430. It is not this change's, and it is not fixed here.

Not scheduled: D-32. If 45 px ever reads too tall, it is two values in `.eb` and the heights in
§2; nothing else in §4 moves. If the row ever needs to lose its 11 px step above the tab bar,
the knob is `--edit-bar-pad-y: 2px` (§6.2).
