# Theme and accent colour

Status: Current spec — pre-implementation.
Reference mockup: [`themes-mockup.html`](themes-mockup.html).

**Prerequisite.** [`foundations.md`](foundations.md) §2–§3 token tiers and the existing
dark/light blocks in `static/css/style.css`. This document adds one user setting; it
does not re-tier a token.

**Normative source.** This document owns the `accent` config key, the eight accent
palettes for dark and light, the resolved `body[data-accent]` attribute, the surfaces
that follow the accent, and the Settings rows. `theme` itself (auto/dark/light) is
unchanged and remains owned by [`contracts/configuration.md`](../contracts/configuration.md)
and [`settings-modal.md`](settings-modal.md). `style.css` = `static/css/style.css`;
`app.js` = `static/js/app.js`; `index.html` = `templates/index.html`.

**Decision.** The user wants the theme colour to be picked from the rainbow. The base
theme stays Auto/Dark/Light; the user picks the accent colour from eight rainbow hues in
Settings. Surfaces and text stay neutral so notes stay readable; only accent-carrying
chrome changes colour. The graph canvas and content blocks keep their own colours.

---

## 1. The accent setting

| Config `accent` | Label | Swatch order | Default |
|---|---|---|---|
| `blue` | Blue | 1 | yes (current look, values unchanged except the dark switch knob, §3) |
| `red` | Red | 2 | |
| `orange` | Orange | 3 | |
| `yellow` | Yellow | 4 | |
| `green` | Green | 5 | |
| `teal` | Teal | 6 | |
| `violet` | Violet | 7 | |
| `pink` | Pink | 8 | |

Rules:

1. **One key, eight values.** New config key `accent`; ids match the table above.
   `DEFAULTS.accent = "blue"` (`app.js:107` area). `applyAccent` normalises:
   `cfg.accent = ACCENTS.includes(pref) ? pref : "blue"`. `boot_state` (`app.py:1596`
   area) validates with `_choice("accent", _ACCENTS, "blue")` and embeds `"accent"` in
   the boot state, alongside `"theme"` at `app.py:1736`.
2. **Independent of `theme`.** Any accent pairs with `auto` (either resolved theme),
   `dark` and `light`. `auto` still follows `prefers-color-scheme`; the accent does not
   change when the system flips. The CSS switches to the light palette block for the
   same id automatically (§2).
3. **Applied as an attribute.** `applyAccent(pref)` sets `body.dataset.accent = id`.
   No inline style is written; every token resolves from
   `body[data-accent]` (dark) and `body[data-theme="light"][data-accent]` (light).
   `blue` reproduces the current values.
4. **First paint and load.**
   - The inline boot script (`index.html:41`) sets
     `document.body.dataset.accent` from the boot state beside `data-theme`, so the
     first frame has the saved accent (no blue flash).
   - `applyConfig` (`app.js:762-780`) calls `applyAccent(cfg.accent || "blue")` next to
     `applyTheme` so a load or reload normalises `cfg.accent` and the settings sync
     sees a valid value.
   - The failed-fetch restore path (`app.js:2081-2114`) re-applies the shell-painted
     accent the way it re-applies the site icon.
   - Login screen: `_render_index`'s login branch (`app.py:1786`) passes
     `{"theme": …, "accent": cfg.get("accent", "blue")}` to `boot_state`, so the login
     screen paints the saved accent (neither value is a secret).
5. **Apply path.** `setAccent(pref)` (`app.js`, next to `setTheme` at `:2412`) →
   `applyAccent` sets `cfg.accent` and `body.dataset.accent`, then
   `persistConfig(["accent"])` → `POST /api/config`. Live, no reload, no draft.
   `settings.js` adds an `accentRadios` group to `syncRadios()` (`:212-231`) and a
   change listener beside the theme one (`:306`).
6. **No geometry changes outside the two Settings rows.** Every accent rule changes
   colour only; box sizes, font, radii and spacing are identical across accents and
   themes (`foundations.md` P4). The new Accent row is the only added height (§5).

---

## 2. Accent palettes

Each accent block overrides the accent-family tokens and repeats the semantic aliases
that read them (foundations §2.4). Place the 8 dark blocks after the light block and
before the primitives `:root` (`style.css:214-219`), then the 8 light blocks with
`body[data-theme="light"][data-accent="…"]`, which outranks the dark block on
specificity. `blue` repeats the current dark and light values exactly.

Per block: `--accent`, `--accent-soft`, `--outline-active` (= accent), `--selection`,
`--accent-fg` (`#14151a` dark, `#ffffff` light), `--focus-ring-color: var(--accent)`,
`--focus-ring: 2px solid var(--focus-ring-color)`, `--selection-bg: var(--selection)`,
`--text-on-accent: var(--accent-fg)`, `--te-sel-fill` (`rgba(accent, .10)` dark /
`.08` light), `--designer-grid` (`rgba(accent, .12)` dark / `.14` light).

### 2.1 Dark-theme accents (`body[data-accent="…"]`)

| Id | `--accent` | `--accent-soft` | `--selection` | on `--bg-elev` | accent on soft | `#14151a` on accent |
|---|---|---|---|---|---|---|
| `blue` | `#7c9cff` | `rgba(124, 156, 255, .18)` | `rgba(124, 156, 255, .28)` | 5.39:1 | 3.96:1 | 6.99:1 |
| `red` | `#f47b8f` | `rgba(244, 123, 143, .18)` | `rgba(244, 123, 143, .28)` | 5.41:1 | 4.05:1 | 7.01:1 |
| `orange` | `#ee862b` | `rgba(238, 134, 43, .18)` | `rgba(238, 134, 43, .28)` | 5.41:1 | 4.07:1 | 7.01:1 |
| `yellow` | `#eebd2b` | `rgba(238, 189, 43, .18)` | `rgba(238, 189, 43, .28)` | 8.00:1 | 5.40:1 | 10.37:1 |
| `green` | `#2bee7c` | `rgba(43, 238, 124, .18)` | `rgba(43, 238, 124, .28)` | 9.12:1 | 6.02:1 | 11.83:1 |
| `teal` | `#2beede` | `rgba(43, 238, 222, .18)` | `rgba(43, 238, 222, .28)` | 9.63:1 | 6.22:1 | 12.49:1 |
| `violet` | `#b98ef6` | `rgba(185, 142, 246, .18)` | `rgba(185, 142, 246, .28)` | 5.53:1 | 4.03:1 | 7.17:1 |
| `pink` | `#f36dd2` | `rgba(243, 109, 210, .18)` | `rgba(243, 109, 210, .28)` | 5.31:1 | 3.99:1 | 6.88:1 |

### 2.2 Light-theme accents (`body[data-theme="light"][data-accent="…"]`)

| Id | `--accent` | `--accent-soft` | `--selection` | on `--bg-elev` | accent on soft | `#ffffff` on accent |
|---|---|---|---|---|---|---|
| `blue` | `#2f5fd0` | `rgba(47, 95, 208, .12)` | `rgba(47, 95, 208, .16)` | 4.93:1 | 4.20:1 | 5.72:1 |
| `red` | `#c31835` | `rgba(195, 24, 53, .12)` | `rgba(195, 24, 53, .16)` | 5.16:1 | 4.24:1 | 6.00:1 |
| `orange` | `#9a5213` | `rgba(154, 82, 19, .12)` | `rgba(154, 82, 19, .16)` | 5.04:1 | 4.27:1 | 5.85:1 |
| `yellow` | `#7b600f` | `rgba(123, 96, 15, .12)` | `rgba(123, 96, 15, .16)` | 5.13:1 | 4.38:1 | 5.96:1 |
| `green` | `#0e7137` | `rgba(14, 113, 55, .12)` | `rgba(14, 113, 55, .16)` | 5.26:1 | 4.45:1 | 6.11:1 |
| `teal` | `#0e7169` | `rgba(14, 113, 105, .12)` | `rgba(14, 113, 105, .16)` | 5.04:1 | 4.29:1 | 5.86:1 |
| `violet` | `#8037e6` | `rgba(128, 55, 230, .12)` | `rgba(128, 55, 230, .16)` | 5.01:1 | 4.22:1 | 5.82:1 |
| `pink` | `#b6168e` | `rgba(182, 22, 142, .12)` | `rgba(182, 22, 142, .16)` | 5.17:1 | 4.27:1 | 6.01:1 |

Constraints every accent satisfies (binding: `--bg-elev`, the lightest dark / nearest
light surface; `accent on soft` = accent text on `--accent-soft` composited over
`--bg-elev`):

- Accent as text/icon on `--bg-elev`: ≥ 4.5:1 (minimum 4.75:1 blue dark; 4.93:1 blue
  light).
- On-accent text (`--accent-fg`) on the accent: ≥ 4.5:1 (minimum 5.72:1).
- Accent text on `--accent-soft`: **no worse than today's `blue`** (≥ 3.96:1 dark,
  ≥ 4.20:1 light). Today's checked chip, `.stg-status--accent` and badge rules put
  `--accent` on `--accent-soft` (`style.css:2086-2088`, `:2257`, `:10517`, `:2201`)
  and blue already measures 3.96:1 dark; raising every accent above that baseline is
  this change's bar. Moving that checked-label text to `--fg` is recorded as a
  proposal in §9, not applied here.
- Light-theme hues are deeper than dark-theme ones because bright yellow/green/teal
  cannot clear these ratios on white.

`--ok`, `--warn`, `--danger` and the `--tag-*` palette do not change with the accent.

---

## 3. What follows the accent, and one base fix

Anything that reads the tokens below follows the accent automatically; no per-accent
rules are needed.

| Surface | Token | Source |
|---|---|---|
| Focus rings | `--focus-ring` / `--focus-ring-color` | semantic alias, repeated |
| Selection wash | `--selection-bg` / `--selection` | semantic alias, repeated |
| Links, heading accents, active row text | `--accent` | reader/prose rules |
| Current rows in the side-panel lists (Tabs, Sessions, Bookmarks, Tags note rows, Outline) | `--accent` / `--accent-soft` | `.tab-item[aria-current="true"]`, `.session-row[aria-current="true"]`, `.outline-item.active` |
| Primary buttons, checked switch track, active tab edge, active markers, drag handles | `--accent` / `--accent-soft` | existing component rules |
| Text/icon on accent fills | `--text-on-accent` / `--accent-fg` | semantic alias, repeated |
| Outline active marker, tab active border | `--outline-active` | base token |
| Table-editor selection wash, designer grid | `--te-sel-fill`, `--designer-grid` | per-accent override |
| Mermaid designer and tag dialog reads | computed `--accent` / `--accent-soft` (`mermaid-designer.js:431`, `tag-dialog.js:213`) | automatic |

One base rule changes, for every accent including blue:

- **Checked-switch knob.** The tracked knob is `background: var(--stg-switch-knob)`
  (`style.css:2033-2037`), which in dark is `--fg` `#e6e6ea` (`:1849-1851`). A light
  knob on the accent track measures 1.17:1 (teal) to 2.45:1 (pink) — below the 3:1
  non-text minimum and invisible on yellow/green/teal. Add a theme-independent rule
  `#settings-overlay input[type="checkbox"]:checked::after { background: var(--accent-fg); }`
  so the **checked** knob uses `#14151a` dark / `#ffffff` light (ratios 5.98–12.49
  dark, 5.72–6.11 light). The off knob keeps `--fg`; `--stg-switch-knob` is not
  overridden. This is the one visible change to `blue` in dark.

Unchanged: `--bg*`, `--fg*`, `--border*`, `--danger*`, `--ok`, `--warn`, `--scrim`,
`--diff-*`, `--shadow-*`, `--tag-*`, `--ws-*`, and every `--graph-*` token. Mermaid,
highlight.js, WaveDrom, Graphviz, the graph canvas (its `--graph-*-rgb` tokens stay the
theme's blue-ish accents, `style.css:50-61`, `:160-172`), the export themes and print
are accent-free. No inline style is written anywhere.

---

## 4. Not affected

The graph view, content blocks, tags, wallpaper and export do not follow the accent.
Tests that pin the graph triples (`tests/browser/test_core_ui_browser.js:1496-1509`,
`tests/dom/test_dom.js:29471-29480`) and the login-screen theme behaviour
(`tests/test_app.py:398-430`) stay valid; the latter gains an accent assertion (§6).

---

## 5. Settings surfaces

### 5.1 Desktop Settings → Appearance → Accent

Add a row under the Theme row (`index.html:1227-1234`), following the `.settings-row`
contract (`settings-modal.md` §3): label `Accent`, control a swatch group.

```html
<div class="settings-control accent-options" role="radiogroup" aria-label="Accent colour">
  <label title="Blue"><input type="radio" name="accent" value="blue">
    <span class="accent-swatch" data-swatch="blue" aria-hidden="true"></span>
    <span class="sr-only">Blue</span></label>
  … eight, in §1 order …
</div>
```

- **CSS wiring.** Add `.accent-options` to all six explicit selector lists the chip
  system uses (`style.css:2048-2103`: flex wrap, label box, hover, checked,
  focus-visible, hidden absolute input). The comment there says the groups are named
  explicitly; the accent group joins that list. Without the hidden-input rule, focusing
  a swatch scrolls the overflow-hidden modal (`:2074-2078`).
- **Chip box.** Same box as a Theme chip at the current font scale — the label keeps
  the chip padding (`var(--space-1) var(--space-3)` is for text; the swatch chip uses
  `padding: var(--space-1)` all round so its height is `18px swatch + 2×padding +
  2×border`, matching the Theme chips at scale 1 and XL). Do not hard-code 30 px. The
  swatch inside is 18 × 18 px, `--radius-pill`, `display: inline-block`.
- **Swatch colour.** The accent resolved for the current base theme: per-id rules
  `body[data-theme="light"] .accent-swatch[data-swatch="green"] { background: #0e7137 }`
  and the dark default `background: #2bee7c`; eight rules per theme from §2. In light
  theme the Yellow swatch is the deeper `#7b600f` — the swatch must look like the colour
  it applies.
- **States.** Rest: swatch only, chip border `--border-strong`. Hover: chip border
  `--accent`. Checked: chip border `--accent` **and** a check glyph centred on the
  swatch (10 px `✓` in `--accent-fg`, drawn with a `::after` mask or an inline SVG
  `<use>`) so selection is not carried by colour alone (WCAG 1.4.11); no coloured
  ring. Focus-visible: standard `--focus-ring` at `--focus-offset`.
- **Accessibility.** Each radio's accessible name is the `.sr-only` text ("Blue"…
  "Pink"); `title` gives the hover tooltip; the swatch is `aria-hidden`. Native radio
  arrow-key order follows §1. The inputs stay visually hidden like the theme chips
  (`style.css:2101-2103`).
- **Tests.** `tests/dom/test_dom.js` fixture (`:780-783`) adds the accent group and its
  8 radios; `tests/browser/matrix/controls.json` gains the 8 radios.

### 5.2 Phone Settings → Appearance → Accent

`mobile.js` Appearance panel (`:903-916`), after the Theme row: a new row `Accent`,
control a group of eight swatch buttons.

- **Layout.** The control sits in the existing `--m-control-col` 198 px column, so its
  x and width match every other Appearance control. Eight 44 px touch targets cannot
  fit one line in 198 px, so the group wraps: **two rows of four** (4 × 44 + 3 × 4 gap
  = 188 px ≤ 198 px). The row is taller than a single-line row by design; this is the
  one layout exception (E1 in §8).
- **ARIA.** Use `role="group"` + `aria-label="Accent colour"` with eight `<button>`
  elements carrying `aria-pressed` and an accessible name from §1 — the same contract
  as the existing Theme segmented control (`mobile.js:806-815`). Not `radiogroup` with
  pressed buttons.
- **State.** Selected swatch gets the same check glyph as desktop; each button is
  44 px with a 22 px swatch inside. Write gate: `canWrite()` (admin only) like Theme;
  a viewer sees `Admin only`.
- **Tests.** `tests/browser/test_mobile_browser.js:1803-1807` updates its Appearance
  control count from 2 to 3 (the accent group keeps the same x and 198 px width).

### 5.3 Apply path

See §1 rules 4–5. `settings.js` syncs the checked swatch from `cfg.accent` on open and
writes live on change; phone writes through `NB.app.setAccent(v)`.

---

## 6. Edge cases

| Case | Behaviour |
|---|---|
| Hand-edited config `accent` is unknown | first paint `blue`; client normalises `cfg.accent` to `blue` on load (`applyAccent`) and checks the Blue swatch |
| `auto` theme flips dark↔light | accent persists; CSS switches to the light palette block for the same id |
| Saved accent, reload | boot script sets `data-accent` before first paint; `applyConfig` normalises; no flash |
| Login screen | paints the saved theme and accent (login branch passes both to `boot_state`) |
| Accent changed while graph view is open | no change; graph keeps its per-theme tokens |
| Accent changed while Mermaid / code blocks / tags are visible | no change; they are accent-free |
| Export dialog | unchanged (Light / Dark only) |
| Wallpaper pattern | unchanged; its presets are its own `wallpaperColor` values |
| `prefers-reduced-motion` | no motion is added by this feature |

---

## 7. Acceptance criteria

| ID | Criterion | Observable / test |
|---|---|---|
| AC1 | `accent` has 8 values, default `blue`; unknown normalises to `blue` | `tests/test_app.py`: boot_state keeps each id and maps an unknown to `"blue"`; `applyAccent` normalises `cfg.accent` |
| AC2 | First paint sets `body[data-accent]` from the boot state, authenticated and login | `tests/test_app.py`: index response with saved accent embeds it in both branches; inline script sets the attribute |
| AC3 | Settings Appearance has the Accent group with 8 radios named Blue…Pink | `tests/dom/test_dom.js`: fixture has `role="radiogroup" aria-label="Accent colour"` and 8 radios; selecting Green sets `body.dataset.accent === "green"` immediately and calls `setAccent("green")`; the group is in the chip selector lists (focus does not scroll the modal) |
| AC4 | Palettes and contrast match §2 | Browser: with each accent in dark and light, read `--accent`, `--accent-soft`, `--selection-bg`, `--focus-ring-color`, `--text-on-accent`; all non-empty; accent vs `--bg-elev` ≥ 4.5:1, `--accent-fg` vs accent ≥ 4.5:1, accent vs accent-soft over `--bg-elev` ≥ 3.96 dark / ≥ 4.20 light, and values equal §2 |
| AC5 | `blue` keeps the current tokens and look, except the dark checked-switch knob | Compare computed tokens for `blue` against current values; the only visual diff in either theme is the checked-switch knob in dark becoming `#14151a` |
| AC6 | Only accent-family tokens move; checked-switch knob fix holds | With each accent in both themes, `--bg*`, `--fg*`, `--border*`, `--danger*`, `--ok`, `--warn`, `--tag-*`, `--graph-*` are unchanged; checked knob background is `--accent-fg`; off knob stays `--fg` |
| AC7 | `accent` is independent of `theme` | With `theme = auto` and `accent = green`, flipping `prefers-color-scheme` changes surfaces and the light/dark green values while `data-accent` stays `green` |
| AC8 | Phone Appearance has the Accent group and the admin gate | DOM/browser at 390: 8 swatch buttons in 2 rows of 4 within the 198 px column, `role="group"` + `aria-pressed`; tap applies and persists `accent`; viewer sees `Admin only`; the Appearance control count test reads 3 |
| AC9 | Geometry outside the new row is unchanged | Desktop: the Accent row adds one row under Theme; swatch chips match the Theme chip height at scale 1 and XL; shell and other Settings rows do not move. Phone: only the added accent row height differs |
| AC10 | Load, reload and failed-fetch restore apply the accent | Browser: reload with `accent=green` keeps green from first paint; simulated 401 restore returns the shell-painted accent |
| AC11 | Mockup is self-contained | `themes-mockup.html` opens offline with zero network requests |

---

## 8. Exceptions

| ID | Change | Reason |
|---|---|---|
| E1 | Phone Appearance gains one taller row; its control wraps to 2 × 4 swatches inside the 198 px column | Eight 44 px targets cannot share one 198 px line |
| E2 | `#settings-overlay input[type="checkbox"]:checked::after` background becomes `--accent-fg` (blue dark: `#e6e6ea` → `#14151a`) | Light knob on accent track measures 1.17–2.45:1, below the 3:1 non-text minimum |

---

## 9. Proposals (not applied)

| ID | Proposal | Why |
|---|---|---|
| P1 | Move the checked chip label text from `--accent` to `--fg` | Accent on accent-soft measures 3.96–6.22 dark and 4.20–4.45 light; `--fg` would clear 4.5:1 for every accent and fix the pre-existing blue gap |

---

## 10. What not to build

- No free colour picker, hex input or custom accent; eight fixed hues only.
- No rainbow gradient accents, animated gradients or per-surface colour choice.
- No accent change to surfaces, text, borders, tags, graph canvas, diagrams or the
  export modal.
- No new endpoint; `accent` rides on `POST /api/config` like `theme`.
- No change to the `theme` key's three values.
- No inline style for accent tokens.
