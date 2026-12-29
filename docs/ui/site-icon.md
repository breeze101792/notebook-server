# Site icon — the mark on the tab and the top-bar brand

Status: Current spec — shipped. Decided 2026-12-21 from the user request: add several
icons and let the user pick the site icon in Settings → General → Site; then add six book-themed
options in the same picker. Revised 2026-12-29 from the user request: add laboratory icons and
other notebook-kind icons. The picker was grouped by family in between and the user rejected
that, so the shipped picker is ONE flat grid of all twenty-six options.

Mockup: [`site-icon-mockup.html`](site-icon-mockup.html) — open it in a browser. It shows the
twenty-six icon options at 64, 32 and 16 px on dark and light, the flat Settings picker in its
selected, hover and focus states, and the top-bar/ tab preview.

Normative source: this document owns the site icon set, the twenty-five SVG files, the
`siteIcon` config key, the `site_icon` / `site_icon_url` first-paint fields, the dynamic favicon and
brand apply path, and the `Site icon` row in Settings → General. It reads
[`foundations.md`](foundations.md) for colour, space, radius, motion and focus tokens,
[`controls.md`](controls.md) for control states and ARIA, [`settings-modal.md`](settings-modal.md)
for the General tab and the live-save model, [`app-icon.md`](app-icon.md) for the Home Screen tile
boundary, and [`configuration.md`](../contracts/configuration.md) for the config contract. The
default option is `static/favicon.svg`, unchanged.

Prerequisite: none. Every token used here already ships in `static/css/style.css`.

Abbreviations: `style.css` = `static/css/style.css`; `index.html` = `templates/index.html`;
`settings.js` = `static/js/settings.js`; `app.js` = `static/js/app.js`; `app.py` = `app.py`.

---

## 1. What it is

The site icon is a server-wide mark shown in two places:

| Where | Element | Source |
|---|---|---|
| Browser tab | `<link rel="icon" type="image/svg+xml" id="site-favicon">` | `index.html:26` |
| Top-bar brand | `<img class="brand-icon" src="…">` inside `#brand` | `index.html:313`; `style.css:606-622` |

The user picks one of twenty-six built-in icons in **Settings → General → Site**, directly under
the **Site title** row, in one flat grid inside a single radio group. The choice saves live to
`config.json` as `siteIcon` and applies on every device and in every browser tab on reload.

**Out of scope — the Home Screen tile.** The manifest PNGs and the two `apple-touch-icon` links stay
on the v4 set owned by [`app-icon.md`](app-icon.md). iOS snapshots the PNG at install time and the
selected SVG cannot be rasterised for the manifest without a server render step; the installed
Home Screen icon therefore stays the Notebook mark whichever site icon is selected. The manifest,
the apple-touch links and the two iOS probe routes in `app.py:1386-1391` do not change.

**Out of scope — the phone Settings page.** The phone surface (`mobile-settings.md`) has no Site
title and gets no Site icon row. The selected icon still applies to the phone's shell through the
same boot and apply path when that shell shows the brand.

---

## 2. Icon set

Twenty-six options in one flat grid, in this order: the original fourteen first (book-family then
symbol options), then the twelve new options (laboratory then notebook-kind icons). Ids are the
config values and the file names. The picker renders them in exactly this order.

| # | Family (descriptive) | Id | Name | Art source | Look |
|---|---|---|---|---|---|
| 1 | Books | `notebook` | Notebook | `static/favicon.svg` (existing, unchanged) | The brand mark: paper cover, blue spine, coral ribbon |
| 2 | Books | `open-book` | Open Book | `static/icons/site/open-book.svg` | Blue cover, two paper pages, centre crease and text lines |
| 3 | Books | `books` | Books | `static/icons/site/books.svg` | Stack of three closed books (green, coral, blue) with cream page edges |
| 4 | Books | `library` | Library | `static/icons/site/library.svg` | Four upright books on a shelf, one amber book leaning |
| 5 | Books | `journal` | Journal | `static/icons/site/journal.svg` | Blue hardcover with a cream label and coral elastic band |
| 6 | Books | `notebook-pen` | Notebook & Pen | `static/icons/site/notebook-pen.svg` | Paper notebook with a coral pen laid diagonally across it |
| 7 | Books | `tome` | Tome | `static/icons/site/tome.svg` | Brown hardcover with gold spine bands, amber emblem, cream page block |
| 8 | Symbols | `compass` | Compass | `static/icons/site/compass.svg` | Paper dial, coral north needle, blue south needle |
| 9 | Symbols | `moon` | Moon | `static/icons/site/moon.svg` | Blue crescent with a coral four-point star |
| 10 | Symbols | `sun` | Sun | `static/icons/site/sun.svg` | Amber disc with eight coral rays |
| 11 | Symbols | `leaf` | Leaf | `static/icons/site/leaf.svg` | Green leaf with a dark midrib |
| 12 | Symbols | `star` | Star | `static/icons/site/star.svg` | Amber five-point star |
| 13 | Symbols | `flame` | Flame | `static/icons/site/flame.svg` | Coral flame with an amber core |
| 14 | Symbols | `rocket` | Rocket | `static/icons/site/rocket.svg` | Paper rocket, blue window, coral fins, amber exhaust |
| 15 | Laboratory | `flask` | Flask | `static/icons/site/flask.svg` | Erlenmeyer flask: paper glass, blue rim, amber liquid with two light bubbles |
| 16 | Laboratory | `test-tubes` | Test Tubes | `static/icons/site/test-tubes.svg` | Two glass test tubes (coral and blue liquid) in a brown rack |
| 17 | Laboratory | `microscope` | Microscope | `static/icons/site/microscope.svg` | Paper body tube with blue eyepiece on a grey arm, coral stage, blue base |
| 18 | Laboratory | `atom` | Atom | `static/icons/site/atom.svg` | Three blue orbit rings around a coral nucleus with one amber electron |
| 19 | Laboratory | `dna` | DNA | `static/icons/site/dna.svg` | Blue and coral strands crossing twice with four ink rungs |
| 20 | Laboratory | `petri-dish` | Petri Dish | `static/icons/site/petri-dish.svg` | Ink-ringed dish, amber agar, four coloured colonies, grey highlight arc |
| 21 | Notebook kinds | `chip` | Chip | `static/icons/site/chip.svg` | Blue IC with three ink pins per side and an amber die in the centre |
| 22 | Notebook kinds | `terminal` | Terminal | `static/icons/site/terminal.svg` | Blue screen with a paper `>` prompt and an amber cursor |
| 23 | Notebook kinds | `telescope` | Telescope | `static/icons/site/telescope.svg` | Blue tube on a grey tripod, coral objective end, amber band |
| 24 | Notebook kinds | `mountains` | Mountains | `static/icons/site/mountains.svg` | Blue peak with a paper snow cap, brown front peak, amber sun |
| 25 | Notebook kinds | `sigma` | Sigma | `static/icons/site/sigma.svg` | Blue Σ drawn as one round 6.5-unit stroke |
| 26 | Notebook kinds | `music` | Music | `static/icons/site/music.svg` | Two coral note heads on blue stems joined by a blue beam |

Rules for the art:

- Every file is a standalone SVG: `xmlns="http://www.w3.org/2000/svg"`, `viewBox="0 0 64 64"`, no
  `width`/`height`, no `<script>`, no external reference, no `id` attributes (several icons can be
  inlined in the same mockup and must not collide).
- Palette is the existing mark's palette plus the established tag colours: paper `#f7f3e8`, ink
  `#555555`, blue `#4a6fa5` / stroke `#3b5a8c`, coral `#e07050` / stroke `#c0553a`, light coral
  `#f7c15c`, amber `#ffb300` / stroke `#8a5a0b`, green `#43a047` / stroke `#2f6b34`, brown
  `#8d6e63` / dark `#6b5148` / stroke `#5d463e`.
- Flat fills with 1.5–2 unit strokes, rounded joins, transparent background. No tile or rounded
  square behind the art, so the icon sits on any browser tab colour the way the default mark does.
- Each silhouette stays legible at 16 px: no line thinner than 1.2 units and no detail smaller than
  the 32 px picker preview can show. (The unchanged `static/favicon.svg` keeps its 1-unit coral
  bookmark accent; the floor applies to the 25 files under `static/icons/site/`.)

The exact sources for the twenty-five files are in §9 (the original book and symbol set) and §10
(the laboratory and notebook-kind set). `notebook` has no new file; the picker, the favicon and the
brand all read `static/favicon.svg` so the brand mark stays single-sourced.

The Family column groups the art by theme for the reader only. The picker shows no group headings,
captions, or fieldsets: it is one grid of 26 tiles, and `siteIcon` stores only the option id (no
family name exists in config, the server allowlist, or the URL map).

URL map (server and client must agree):

| Id | URL |
|---|---|
| `notebook` | `/static/favicon.svg` |
| every other id | `/static/icons/site/<id>.svg` |

---

## 3. Config contract

| Key | Type | Values | Default | Effect |
|---|---|---|---|---|
| `siteIcon` | string | `notebook`, `open-book`, `books`, `library`, `journal`, `notebook-pen`, `tome`, `compass`, `moon`, `sun`, `leaf`, `star`, `flame`, `rocket`, `flask`, `test-tubes`, `microscope`, `atom`, `dna`, `petri-dish`, `chip`, `terminal`, `telescope`, `mountains`, `sigma`, `music` | `"notebook"` | The site icon id. Browser tab and top-bar brand (`app.py`, `app.js`) |

- `config/config.json` stores the raw string through the existing whole-blob `POST /api/config`
  (`app.py:2244`). No new route and no server-owned key.
- `app.py` adds the 26 ids to `_SITE_ICONS` and their URLs to `_SITE_ICON_URLS` beside
  `_WALLPAPERS` (`app.py:1438-1448`). `boot_state()` reads `cfg.get("siteIcon", "notebook")` and maps any
  missing, non-string or unknown value to `"notebook"` before it reaches the template
  (same rule as `site_title`, `app.py:1654-1657`; `site_icon` at `:1659`).
- `boot_state()` returns two new fields: `site_icon` (the validated id) and `site_icon_url` (the
  mapped URL). They join the first-paint subset in `configuration.md`.
- The locked/login render (`_render_index` with the empty config) gets `notebook` and
  `/static/favicon.svg`.
- `DEFAULTS` in `app.js` gains `siteIcon: "notebook"`. A hand-edited unknown id is normalised to
  `notebook` by `applySiteIcon` on config load, so the next save writes the valid value.

---

## 4. First paint and live apply

### 4.1 Template

`index.html`:

1. The favicon links at `index.html:26-29` are:

   ```html
   <link rel="icon" type="image/png" sizes="192x192" id="site-favicon-png" href="/static/icons/icon-192-v4.png">
   <link rel="icon" type="image/svg+xml" sizes="any" id="site-favicon" href="{{ boot.site_icon_url }}">
   <link rel="apple-touch-icon" href="/static/icons/apple-touch-icon-v4.png">
   <link rel="apple-touch-icon-precomposed" href="/static/icons/apple-touch-icon-v4.png">
   ```

   The PNG fallback stays **unconditional**. Browsers that support SVG favicons (Chrome, Firefox,
   Safari 26+) pick the SVG link; browsers that cannot render SVG (Safari ≤ 18.7) drop the
   `image/svg+xml` candidate and use the PNG link — omitting it would leave those browsers with no
   tab icon, because `/favicon.ico` is answered by the SPA catch-all (`app.py:5601`), not an image.
   Stated limitation: on a browser without SVG favicon support the tab keeps the Notebook PNG while
   the top-bar brand shows the chosen icon.

2. The brand image at `index.html:313` is
   `<img class="brand-icon" src="{{ boot.site_icon_url }}" alt="" aria-hidden="true">`.

3. `<html>` gets `data-site-icon="{{ boot.site_icon }}"` beside the existing `data-role` attribute.
   It is the offline restore source in §4.2.

4. The `Site icon` row sits directly after the site-title row (`index.html:1059-1063`); the
   element and the restructured markup are in §5.2.

### 4.2 Client apply

`app.js` adds, beside the site-title code (`applySiteTitle` `app.js:725-735`, `applyConfig` call
`:830`, `setSiteTitle`/`getSiteTitle` `:2624-2625`):

| Piece | Contract |
|---|---|
| `SITE_ICON_IDS` | The twenty-six ids in §2, in order. Must equal `app.py`'s `_SITE_ICONS` (a static test asserts it). |
| `SITE_ICON_URLS` | The §2 URL map. Must equal `app.py`'s `_SITE_ICON_URLS`. |
| `applySiteIcon(id)` | Resolve `id` through `SITE_ICON_IDS`; unknown → `"notebook"`. Store `cfg.siteIcon`. Set `#site-favicon`'s `href` to the mapped URL. Set `#brand .brand-icon`'s `src` to the mapped URL. The `#site-favicon-png` link is left alone. |
| `applyConfig()` | Calls `applySiteIcon(cfg.siteIcon || "notebook")` beside `applySiteTitle` (`app.js:830`). |
| Failed config fetch | The boot failure path (`app.js:2163-2167`) restores the shell-painted panels after `applyConfig({}, false)`. It also reads `document.documentElement.dataset.siteIcon` and calls `applySiteIcon` with it, so an offline reload keeps the server-painted icon instead of reverting to Notebook. |
| `NB.app.setSiteIcon(id)` | `applySiteIcon(id); persistConfig(["siteIcon"]);` — live and keyed, like the wallpaper setters, so a phone's keyed-write gate is respected. |
| `NB.app.getSiteIcon()` | Returns `cfg.siteIcon \|\| "notebook"`. |

**What the browser does with the live change.** Changing the `href` of the live `<link rel="icon">`
updates the tab icon immediately in Chrome and Firefox. WebKit blocks scripted favicons, so Safari
keeps the icon it captured at load until the next full page load; the top-bar brand still updates
immediately. The page reload always serves the chosen icon because the server renders
`boot.site_icon_url`. State this split; a browser test can only assert the DOM `href` change and
the reload result. No cache-busting query is needed because each id is a distinct URL. The `href`
update happens on every apply, including back to `notebook`.

The icon must not leak into the title: `applySiteTitle` rebuilds `#brand` text and re-prepends the
existing `.brand-icon` node (`app.js:729-731`). `applySiteIcon` only sets that image's `src`, so the
two apply functions compose in either order.

### 4.3 Service worker

`static/sw.js`:

- Add the twelve new `/static/icons/site/*.svg` files from §10 (`flask`, `test-tubes`,
  `microscope`, `atom`, `dna`, `petri-dish`, `chip`, `terminal`, `telescope`, `mountains`, `sigma`,
  `music`) to `PRECACHE` beside `/static/favicon.svg` and the thirteen existing site SVGs
  (`sw.js:108-130`), so all twenty-five site SVGs are precached. They are small files; without them
  an installed PWA loses the chosen favicon and brand icon offline.
- Bump `CACHE` from `notebook-v52` to `notebook-v53` and add the one-line bump comment in the
  file's existing style. The app shell, `settings.js`, `app.js` and `style.css` change together, so
  one bump covers all of them.

Offline, `/api/config` is network-only and fails, so the SVG files alone do not keep the icon: the
server-rendered shell already carries the selected `href`, `brand-icon` src and `data-site-icon`,
and the failed-fetch restore in §4.2 re-applies that id after `applyConfig({}, false)`.

---

## 5. Settings → General → Site

### 5.1 Placement and geometry

The row sits between **Site title** and the `File watching` heading. It is a column row
(`settings-row settings-row-column`: label above, control below), not a label-in-gutter row,
because the control is a multi-row tile grid.

The control is **one grid of all 26 tiles inside one radio group** (see §5.2 and §5.4): no group
headings, no fieldsets. The grid uses `auto-fill` with a minimum track of `min(88px, 100%)`, so
every column has the same width and a column narrower than one tile clamps to the column instead
of overflowing (the 320 px modal floor).

| Part | Value | Source / delta |
|---|---|---|
| Row | `#settings-overlay .settings-row settings-row-column` — `padding: var(--stg-space-2) 0` (6 px × 2 = 12 px vertical) | existing scoped rule, `style.css:2112-2116` |
| Label | `Site icon`, `--fg-muted`, `.93rem`, `margin-bottom: var(--stg-space-1)` | same as existing column rows |
| Grid | `.site-icon-options`: full-width grid, `repeat(auto-fill, minmax(min(88px, 100%), 1fr))`, `gap: var(--space-2)` (8 px) | shipped grid rule, now with `auto-fill` and the `min(…, 100%)` clamp |
| Tile | `1fr` track wide (≥ 88 px; 99 px at 7 columns in the ≈743 px content width) × 64 px; `--surface-raised`, `1px --border-strong`, `--radius-md` | unchanged from the 14-option picker |
| Art | 32 × 32 px, centred, `display: block` | readable preview; the same art is 1.1em (≈17 px) in the brand |
| Name | `--text-2xs`, `--text-muted`, one line, centred, no ellipsis needed (longest: `Notebook & Pen`) | unchanged |
| Grid height | 1280 (7 columns, 4 rows): `4 × 64 + 3 × 8 = 280 px`; 1024 (5 columns, 6 rows): `6 × 64 + 5 × 8 = 424 px` | 26 tiles in 7 + 7 + 7 + 5 at 1280, 5 + 5 + 5 + 5 + 5 + 1 at 1024 |
| Row height | label ≈18 + 4 + grid + row padding 12 = **314 px** at 1280, **458 px** at 1024 | the General tab grows; it already scrolls (`settings-modal.md` §2) |

At the default 1280 preset the content column is ≈743 px: seven tracks fit (7 × 88 + 6 × 8 = 664 px)
and stretch to 99 px each; the 26 tiles fill 7 + 7 + 7 + 5, the last row's two remaining tracks
empty. At 1024 the content column is ≈552 px: five tracks fit (5 × 88 + 4 × 8 = 472 px), stretched
to ≈104 px, giving 5 + 5 + 5 + 5 + 5 + 1. The Settings modal is user-resizable (`windows.js`
`MIN_W = 320`) and the `compact` preset is `60vw`, so the content column can be narrower:
`auto-fill` drops to 4, 3, 2 or 1 column and the tiles keep the full column width. At the 320 px
modal floor the content column is ≈102 px (≈85–87 px with a classic scrollbar): `min(88px, 100%)`
clamps the track to 100%, so the grid shows one column of full-width tiles and the control never
causes a horizontal scrollbar.

### 5.2 Markup

The shipped row (`templates/index.html:1064-1225`) is one radiogroup whose `.site-icon-options`
grid holds the 26 tile labels directly in §2 order. The first tile and the shape:

```html
<div class="settings-row settings-row-column" id="settings-site-icon-row">
  <span class="settings-label" id="settings-site-icon-label">Site icon</span>
  <div class="settings-control site-icon-options" role="radiogroup"
       aria-labelledby="settings-site-icon-label">
    <label class="site-icon-tile">
      <input type="radio" name="siteIcon" value="notebook" aria-label="Notebook">
      <img class="site-icon-art" src="/static/favicon.svg" alt="" aria-hidden="true">
      <span class="site-icon-name">Notebook</span>
      <span class="site-icon-check" aria-hidden="true"><svg viewBox="0 0 12 12"><path d="M2.5 6.2 5 8.6 9.5 3.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
    </label>
    <!-- 25 more labels: open-book … music in §2 order; img src = the §2 URL, aria-label = the name -->
  </div>
</div>
```

There are no `<fieldset>`, `<legend>`, or group captions in the row, and no wrapper between the
radiogroup and the tiles. Every radio keeps `name="siteIcon"`, so the 26 inputs are one native
radio group; the tile order is exactly the §2 order (notebook … music).

The `aria-label` is needed on each radio because the visible name lives in a sibling `<span>` and
the `img` is decorative (`alt=""`). The input is visually hidden the same way the font-size radios
are (`position: absolute; width: 1px; height: 1px; opacity: 0; margin: 0`), and the `<label>` is
the click target and focus owner.

### 5.3 States

| State | Face | Border | Text / art | Mark |
|---|---|---|---|---|
| Rest | `--surface-raised` | `1px --border-strong` | `--text-muted` name; full-colour art | none |
| Hover | `--accent-soft` | `--accent` | `--text-primary` name | none |
| Selected (`:has(input:checked)`) | `--accent-soft` | `--accent` | `--text-primary` name | `.site-icon-check` visible: 14 × 14 circle, `--accent` fill, `--text-on-accent` check, 4 px inset from the top-right corner |
| Focus-visible (`:has(input:focus-visible)` on the label) | unchanged | unchanged | unchanged | `outline: var(--focus-ring); outline-offset: var(--focus-offset)` |
| Disabled | `opacity: var(--opacity-disabled)` | unchanged | unchanged | none |

Selection is never colour alone: the border/face change is paired with the check badge. Transitions
use `--dur-1` / `--ease-out` on background, border-color and color; under
`prefers-reduced-motion: reduce` the transition is `none` (same rule as the font-size tiles).
There are no group states.

`style.css` holds one grid rule plus the unchanged tile rules (`style.css:2448-2497`), scoped to
`#settings-overlay`:

```css
#settings-overlay { --stg-si-tile-min: 88px; --stg-si-tile-h: 64px; }
#settings-overlay .settings-control.site-icon-options {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(var(--stg-si-tile-min), 100%), 1fr));
  gap: var(--space-2);
}
#settings-overlay .site-icon-tile {
  position: relative;
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: var(--space-1);
  width: 100%; height: var(--stg-si-tile-h);
  padding: var(--space-1);
  background: var(--surface-raised);
  border: var(--stroke-1) solid var(--border-strong);
  border-radius: var(--radius-md);
  color: var(--text-muted);
  font-size: var(--text-2xs);
  line-height: var(--lh-tight);
  cursor: pointer;
  transition: background var(--dur-1) var(--ease-out),
              border-color var(--dur-1) var(--ease-out),
              color var(--dur-1) var(--ease-out);
}
#settings-overlay .site-icon-options input {
  position: absolute; width: 1px; height: 1px; opacity: 0; margin: 0;
}
#settings-overlay .site-icon-art { width: 32px; height: 32px; display: block; }
#settings-overlay .site-icon-name { white-space: nowrap; }
#settings-overlay .site-icon-check {
  position: absolute; top: 4px; right: 4px;
  display: none; align-items: center; justify-content: center;
  width: 14px; height: 14px;
  background: var(--accent); color: var(--text-on-accent);
  border-radius: var(--radius-pill);
}
#settings-overlay .site-icon-check svg { width: 8px; height: 8px; display: block; }
#settings-overlay .site-icon-tile:hover {
  background: var(--accent-soft); border-color: var(--accent); color: var(--text-primary);
}
#settings-overlay .site-icon-tile:has(input:checked) {
  background: var(--accent-soft); border-color: var(--accent); color: var(--text-primary);
}
#settings-overlay .site-icon-tile:has(input:checked) .site-icon-check { display: flex; }
#settings-overlay .site-icon-tile:has(input:focus-visible) {
  outline: var(--focus-ring); outline-offset: var(--focus-offset);
}
@media (prefers-reduced-motion: reduce) {
  #settings-overlay .site-icon-tile { transition: none; }
}
```

The only change to the shipped site-icon CSS is the grid line: `auto-fit` becomes `auto-fill` with
the `min(…, 100%)` track clamp, so every row shares one column width and a column narrower than one
tile clamps to the column instead of overflowing. The tile, input, art, name, check, hover,
checked, focus and reduced-motion rules are unchanged, and `.site-icon-options input` /
`.site-icon-tile` still match the tiles directly. The rule's comment (`style.css:2448-2450`)
describes the auto-fill grid.

### 5.4 Behaviour and accessibility

- **Live save.** A radio `change` calls `NB.app.setSiteIcon(value)`. The icon changes immediately
  in the brand and the tab, and the 250 ms debounced whole-blob write persists `siteIcon`
  (`settings-modal.md` §3.7). No Apply button, no reload.
- **Sync on open.** `settings.js` adds `syncSiteIcon()` and calls it from `open()` beside
  `syncAppearanceText()`. It checks the radio whose `value === NB.app.getSiteIcon()` (or
  `notebook` when the hook is absent).
- **Keyboard.** Native radio semantics over all 26 tiles: Tab enters the radio group on the checked
  tile, Left/Up and Right/Down move and select through all 26 tiles in DOM order, and Space
  selects. No custom key handling.
- **Screen reader.** The `.site-icon-options` grid is one `role="radiogroup"` named by the visible
  `Site icon` label; each radio has `aria-label` = its option name (`Notebook`, `Flask`, `Chip`, …).
  The check badge and the art are `aria-hidden`. There are no group captions or fieldsets: the
  families in §2 are documentation only.
- **Viewer.** Same behaviour as Site title: the change applies in the session, then
  `POST /api/config` is refused for a viewer and the value reverts on reload. This is the existing
  General-tab gap recorded in `settings-modal.md` P11; the new row does not add a separate gate.
- **Unknown stored id.** The picker marks `notebook` checked because `getSiteIcon()` normalises the
  unknown value to `notebook`.

---

## 6. Files and wiring

| File | Change |
|---|---|
| `static/icons/site/open-book.svg` … `rocket.svg` | **Existing.** The thirteen book and symbol SVGs from §9. |
| `static/icons/site/flask.svg`, `test-tubes.svg`, `microscope.svg`, `atom.svg`, `dna.svg`, `petri-dish.svg`, `chip.svg`, `terminal.svg`, `telescope.svg`, `mountains.svg`, `sigma.svg`, `music.svg` | **New.** Twelve standalone SVGs from §10. |
| `static/favicon.svg` | **Unchanged.** The `notebook` option's art. |
| `app.py` | `_SITE_ICONS` (26 ids in §2 order), `_SITE_ICON_URLS`; validate `siteIcon` in `boot_state()`; return `site_icon` and `site_icon_url`. |
| `templates/index.html` | The Site icon row (§5.2): one `role="radiogroup"` whose `.site-icon-options` grid holds the 26 tile labels directly, in §2 order; no fieldset, legend, or group wrapper. Favicon links and `brand-icon` are unchanged. |
| `static/js/app.js` | `SITE_ICON_IDS` (26), `SITE_ICON_URLS`; `applySiteIcon`; call from `applyConfig`; `setSiteIcon` / `getSiteIcon` on `NB.app`. |
| `static/js/settings.js` | `siteIconRadios` (unchanged query `input[name="siteIcon"]` now returns 26); `syncSiteIcon()` on open; `change` listener calling `NB.app.setSiteIcon`. No change needed beyond the list growth. |
| `static/css/style.css` | The `.site-icon-options` grid rule from §5.3 (`auto-fill` with the `min(…, 100%)` track clamp); tile rules unchanged; no group rules. |
| `static/sw.js` | Twelve new site SVGs in `PRECACHE` (PRECACHE 83 → 95 entries, 25 site SVGs total); `CACHE` `notebook-v52` → `notebook-v53`. |
| `tests/test_app.py` | `test_site_icon_files_and_client_allowlist` already loops over `_SITE_ICONS` and checks `_SITE_ICON_URLS` against `app.js`, so it covers the 12 new files once the lists grow. **Add** to it: no `href`/`xlink:href`/`url(` external reference in any site SVG (AC2), and for every URL in `_SITE_ICON_URLS` its `/static/icons/site/…svg` path is in `static/sw.js` `PRECACHE`, and `sw.js` `CACHE` equals `"notebook-v53"` (AC11). Keep the boot-render (`rocket`) and unknown-id cases. |
| `tests/dom/test_dom.js` | Grow the fixture at `tests/dom/test_dom.js:722-738` to 26 radios inside the flat `.site-icon-options` radiogroup; change the count assertion at `:35684` to `26`; add: no fieldset/legend in the row, `SITE_ICON_IDS` has the same 26 ids in DOM order, every radio has `value` and `aria-label`. Keep the brand-mockup, allowlist/URL sync, apply and click tests. |
| `tests/browser/test_settings_browser.js` | Pick a tile from the new icons (`flask`) in the real Settings modal: brand and `#site-favicon` href update, `siteIcon` persists, reload keeps it; `ArrowRight` from `rocket` moves to `flask`. |
| `tests/browser/matrix/controls-crawl.json`, `tests/browser/matrix/controls.json` | **Regenerate, do not hand-edit.** The crawl keys the 14 shipped radios by accessible name (`:852-865`) and its selector list encodes the nth-of-type tile order (`:9843-9844`); both change with 26 tiles. Re-run the controls crawl (`tests/browser/test_controls_browser.js` / `run_controls_shards.js`), then `node tests/browser/matrix/build-controls.js` so the 12 new radios have rows (same `kind: "choice"`, `behaviour: "C13"` as the 14). |
| `tests/browser/matrix/controls.json` `meta.baseline.settings` | `auth-off` 160 → 172, `admin` 163 → 175, `provider-edit` 166 → 178 (+12 radios per state); without this **G4** fails (`docs/testing/control-matrix.md:316`). |
| `docs/contracts/configuration.md` | `siteIcon` row: 26 allowed values. |
| `docs/ui/settings-modal.md` | General row 2a: flat 26-tile radio grid. |
| `docs/testing/control-matrix.md` | Update the settings surface count/row-count statements that change with 26 radios (e.g. the settings state counts around `:450-470`), if it states them. |
| `docs/operations/build.md` | `CACHE` → `notebook-v53`; `PRECACHE` → 95 entries with twenty-five site-icon SVGs; fix the stale "45 `static/js/` modules" to 57 (the list is 83 before the 12 icons). |
| `docs/ui/site-icon-mockup.html` | Regenerated for the flat 26-tile grid: one 64 px sheet and one 32/16 row per theme, a flat picker card, working `#ck` check badge, and both browser tabs carrying the selected icon. |

Gate check: `npm run test:browser:controls` must be green after the matrix regeneration (G1, G4).

No change: `static/manifest.json`, the apple-touch links, `app.py:1386-1391`, the v4 PNG files,
`mobile-settings.md`, `agent.md`, the HTTP API routes.

---

## 7. Acceptance criteria

| # | Criterion | Where |
|---|---|---|
| AC1 | Twenty-six options appear in Settings → General → Site as one flat grid of tiles, in this order: Notebook, Open Book, Books, Library, Journal, Notebook & Pen, Tome, Compass, Moon, Sun, Leaf, Star, Flame, Rocket, Flask, Test Tubes, Microscope, Atom, DNA, Petri Dish, Chip, Terminal, Telescope, Mountains, Sigma, Music; no group headings, fieldsets, or legends | `index.html`; DOM test |
| AC2 | `static/icons/site/` holds the twenty-five SVGs from §9 and §10; each parses as XML, has `viewBox="0 0 64 64"`, no `width`/`height`, no `<script>`, no external reference (`href`, `xlink:href`, `url(`), no `id`, and no `stroke-width` below 1.2 (`static/favicon.svg` is outside this check) | `tests/test_app.py` (extend the existing check) |
| AC3 | Every option renders in the picker at 32 px, in the brand at 1.1em, and as a favicon at 16 px; all twenty-six are distinguishable at 16 px in the mockup's 16 px row | mockup + manual check |
| AC4 | Default (`siteIcon` absent or `"notebook"`) renders `#site-favicon` href `/static/favicon.svg`, keeps `#site-favicon-png` before it, and shows the Notebook mark in the brand | `templates/index.html`; backend render test |
| AC5 | With `siteIcon: "rocket"` in config, the first HTML already has `#site-favicon` href `/static/icons/site/rocket.svg`, brand img src `/static/icons/site/rocket.svg`, `data-site-icon="rocket"` on `<html>`, and keeps `#site-favicon-png` | `tests/test_app.py` |
| AC6 | An unknown `siteIcon` value (e.g. `"banana"` or a number) falls back to `notebook` in the boot fields and in the picker | `tests/test_app.py`; DOM test |
| AC7 | Clicking a tile updates `#site-favicon`'s href and the brand img src immediately, persists `siteIcon`, and a reload shows the chosen icon; the top-bar brand updates on every browser, the tab icon live in Chrome/Firefox (Safari may wait for reload) | browser test (Chromium); manual Safari check |
| AC8 | Selecting Notebook after another option restores the `/static/favicon.svg` href and brand src; `#site-favicon-png` stays present throughout | browser test |
| AC9 | The picker is one `role="radiogroup"` with the visible label `Site icon` holding the 26 tiles directly; every radio has `name="siteIcon"` and `aria-label` = its option name; Tab enters on the checked tile, arrow keys move and select through all 26 tiles in DOM order, Space selects; focus-visible draws the 2 px accent ring on the tile; the selected tile shows the check badge | DOM test; browser test; mockup |
| AC10 | `SITE_ICON_IDS` and `SITE_ICON_URLS` in `app.js` equal `_SITE_ICONS` and `_SITE_ICON_URLS` in `app.py` (26 ids, same order); every URL's file exists under `static/` | static test |
| AC11 | All twenty-five site SVGs are in `sw.js` `PRECACHE` and `CACHE` equals `notebook-v53` | `tests/test_app.py` (new assertion reading `static/sw.js`) |
| AC12 | The manifest and apple-touch links remain v4, and `/apple-touch-icon.png` still serves the v4 PNG | `tests/test_app.py:819-845` |
| AC13 | General tab at 1280 shows the grid with 7 equal-width tracks (99 px) across the full content width, rows 7 + 7 + 7 + 5, and at 1024 with 5 equal-width tracks (≈104 px), rows 5 + 5 + 5 + 5 + 5 + 1, with no horizontal scroll; in the compact preset and in the modal resized to 320 px the grid wraps to fewer columns at full column width (at 320 px: one column, tiles clamped to the column by `min(88px, 100%)`) with no horizontal scroll; the selected state is visible in dark and light | mockup; browser check |
| AC14 | A viewer's click changes the icon for the session and reloads back to the stored value (same as Site title) | browser test / known P11 |
| AC15 | With `/api/config` failing after a shell that painted `siteIcon: "rocket"`, boot restores `cfg.siteIcon = "rocket"` and keeps the rocket favicon and brand instead of reverting to Notebook | DOM/boot test |
| AC16 | Selecting a tile from the new icons (e.g. `flask`) in the real Settings modal updates the favicon href and brand src, persists `siteIcon: "flask"`, and a reload paints the Flask first; `ArrowRight` from `rocket` selects `flask` (next radio) | `tests/browser/test_settings_browser.js` |
| AC17 | The control-coverage matrix passes for the settings surface: crawl and rows regenerated, `meta.baseline.settings` counts updated (172 / 175 / 178), `npm run test:browser:controls` green (no G1, no G4) | `tests/browser/matrix/*`; `docs/testing/control-matrix.md` |

---

## 8. What not to build

- A custom upload path or arbitrary URL for the site icon. The server renders the favicon link from
  an allowlist; an uploaded SVG could carry script or an external reference.
- Rasterising site icons into new manifest / apple-touch PNGs. That is a separate pass against
  `app-icon.md`; the Home Screen tile stays v4.
- A site icon picker on the phone Settings page. The phone surface has no Site title row; this
  feature is desktop Settings only.
- A theme-coloured or `currentColor` favicon. The favicon has no page CSS context and must carry its
  own colours.
- A second copy of the Notebook mark at `static/icons/site/notebook.svg`. That would let the brand
  mark drift from `static/favicon.svg` and the app-icon source.
- A picker in the top bar, a right-click menu, or a per-tab/per-workspace override. `siteIcon` is
  server-wide, like `siteTitle`.
- A live preview strip outside the Settings row, or a "random icon" button.
- Grouping the picker (group headings, `<fieldset>` clusters, or per-group rows). The families in
  §2 are documentation only; the shipped picker is one flat grid.
- A group filter/search box, a favourites row, or a "recently used" row. Twenty-six options in one
  grid do not need a filter.

---

## 9. SVG sources — book and symbol set (existing thirteen)

Each block is the complete file content. The six book-family sources come first, then the seven
symbol sources, matching picker order. The twelve new laboratory and notebook-kind sources follow
in §10.

### `static/icons/site/open-book.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <path d="M6 18L30 22L32 24L34 22L58 18L58 46L34 50L32 52L30 50L6 46Z" fill="#4a6fa5" stroke="#3b5a8c" stroke-width="2" stroke-linejoin="round"/>
  <path d="M9 16C17 14 26 15 32 20L32 48C26 44 17 43 9 45Z" fill="#f7f3e8" stroke="#555555" stroke-width="1.5" stroke-linejoin="round"/>
  <path d="M55 16C47 14 38 15 32 20L32 48C38 44 47 43 55 45Z" fill="#f7f3e8" stroke="#555555" stroke-width="1.5" stroke-linejoin="round"/>
  <path d="M15 24H27M15 31H25M37 24H49M39 31H49" fill="none" stroke="#999999" stroke-width="1.5" stroke-linecap="round"/>
</svg>
```

### `static/icons/site/books.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect x="46" y="43" width="10" height="7" rx="1" fill="#f7f3e8" stroke="#555555" stroke-width="1.5"/>
  <rect x="6" y="41" width="42" height="11" rx="2" fill="#4a6fa5" stroke="#3b5a8c" stroke-width="2"/>
  <rect x="49" y="28" width="8" height="7" rx="1" fill="#f7f3e8" stroke="#555555" stroke-width="1.5"/>
  <rect x="11" y="26" width="40" height="11" rx="2" fill="#e07050" stroke="#c0553a" stroke-width="2"/>
  <rect x="46" y="13" width="10" height="7" rx="1" fill="#f7f3e8" stroke="#555555" stroke-width="1.5"/>
  <rect x="8" y="11" width="40" height="11" rx="2" fill="#43a047" stroke="#2f6b34" stroke-width="2"/>
</svg>
```

### `static/icons/site/library.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect x="10" y="12" width="12" height="38" rx="1.5" fill="#4a6fa5" stroke="#3b5a8c" stroke-width="2"/>
  <rect x="24" y="8" width="12" height="42" rx="1.5" fill="#e07050" stroke="#c0553a" stroke-width="2"/>
  <rect x="38" y="16" width="11" height="34" rx="1.5" fill="#43a047" stroke="#2f6b34" stroke-width="2"/>
  <rect x="48" y="18" width="9" height="34" rx="1.5" fill="#ffb300" stroke="#8a5a0b" stroke-width="2" transform="rotate(12 52 36)"/>
  <rect x="6" y="50" width="52" height="5" rx="2" fill="#8d6e63" stroke="#5d463e" stroke-width="1.5"/>
</svg>
```

### `static/icons/site/journal.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect x="14" y="6" width="36" height="52" rx="4" fill="#4a6fa5" stroke="#3b5a8c" stroke-width="2"/>
  <line x1="20" y1="10" x2="20" y2="54" stroke="#3b5a8c" stroke-width="2" stroke-linecap="round"/>
  <rect x="25" y="16" width="17" height="12" rx="2" fill="#f7f3e8" stroke="#555555" stroke-width="1.5"/>
  <rect x="42" y="8" width="5" height="48" rx="1" fill="#e07050" stroke="#c0553a" stroke-width="1.5"/>
</svg>
```

### `static/icons/site/notebook-pen.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect x="10" y="10" width="32" height="44" rx="3" fill="#f7f3e8" stroke="#555555" stroke-width="2"/>
  <rect x="10" y="10" width="6" height="44" rx="2" fill="#4a6fa5" stroke="#3b5a8c" stroke-width="1.5"/>
  <path d="M22 20H36M22 28H36M22 36H32" fill="none" stroke="#999999" stroke-width="1.5" stroke-linecap="round"/>
  <g transform="rotate(30 45 34)">
    <rect x="41" y="11" width="9" height="7" rx="2" fill="#4a6fa5" stroke="#3b5a8c" stroke-width="1.5"/>
    <rect x="41" y="16" width="9" height="35" rx="2" fill="#e07050" stroke="#c0553a" stroke-width="1.5"/>
    <polygon points="41,50 50,50 45.5,59" fill="#f7c15c" stroke="#c0553a" stroke-width="1.5" stroke-linejoin="round"/>
  </g>
</svg>
```

### `static/icons/site/tome.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect x="48" y="12" width="9" height="40" rx="1" fill="#f7f3e8" stroke="#555555" stroke-width="1.5"/>
  <rect x="12" y="8" width="38" height="48" rx="3" fill="#8d6e63" stroke="#5d463e" stroke-width="2"/>
  <rect x="12" y="8" width="9" height="48" rx="2" fill="#6b5148" stroke="#5d463e" stroke-width="1.5"/>
  <rect x="13.5" y="16" width="6" height="2.5" rx="1" fill="#ffb300"/>
  <rect x="13.5" y="44" width="6" height="2.5" rx="1" fill="#ffb300"/>
  <polygon points="32,23 37,32 32,41 27,32" fill="#ffb300" stroke="#8a5a0b" stroke-width="1.5" stroke-linejoin="round"/>
</svg>
```

### `static/icons/site/compass.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <circle cx="32" cy="32" r="23" fill="#f7f3e8" stroke="#555555" stroke-width="2"/>
  <polygon points="32,12 40,32 24,32" fill="#e07050" stroke="#c0553a" stroke-width="1.5" stroke-linejoin="round"/>
  <polygon points="32,52 40,32 24,32" fill="#4a6fa5" stroke="#3b5a8c" stroke-width="1.5" stroke-linejoin="round"/>
  <circle cx="32" cy="32" r="2.5" fill="#f7f3e8" stroke="#555555" stroke-width="1.5"/>
</svg>
```

### `static/icons/site/moon.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <path d="M44 8C31 11 21 21 21 34C21 45 29 53 41 54C34 48 31 42 32 34C33 24 37 15 44 8Z" fill="#4a6fa5" stroke="#3b5a8c" stroke-width="2" stroke-linejoin="round"/>
  <polygon points="47,12 50,18 56,21 50,24 47,30 44,24 38,21 44,18" fill="#e07050" stroke="#c0553a" stroke-width="1.2" stroke-linejoin="round"/>
</svg>
```

### `static/icons/site/sun.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <g stroke="#e07050" stroke-width="4" stroke-linecap="round">
    <line x1="32" y1="6" x2="32" y2="13"/>
    <line x1="32" y1="51" x2="32" y2="58"/>
    <line x1="6" y1="32" x2="13" y2="32"/>
    <line x1="51" y1="32" x2="58" y2="32"/>
    <line x1="18" y1="18" x2="13.5" y2="13.5"/>
    <line x1="46" y1="18" x2="50.5" y2="13.5"/>
    <line x1="46" y1="46" x2="50.5" y2="50.5"/>
    <line x1="18" y1="46" x2="13.5" y2="50.5"/>
  </g>
  <circle cx="32" cy="32" r="13" fill="#ffb300" stroke="#8a5a0b" stroke-width="2"/>
</svg>
```

### `static/icons/site/leaf.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <path d="M50 12C30 12 14 26 14 44C14 48 16 51 19 52C38 56 52 38 50 12Z" fill="#43a047" stroke="#2f6b34" stroke-width="2" stroke-linejoin="round"/>
  <path d="M20 48C27 38 35 28 44 20" fill="none" stroke="#2f6b34" stroke-width="2.5" stroke-linecap="round"/>
</svg>
```

### `static/icons/site/star.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <polygon points="32,7 38.2,23.5 55.8,24.3 42,35.2 46.7,52.2 32,42.5 17.3,52.2 22,35.2 8.2,24.3 25.8,23.5" fill="#ffb300" stroke="#8a5a0b" stroke-width="2" stroke-linejoin="round"/>
</svg>
```

### `static/icons/site/flame.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <path d="M33 5C36 15 45 20 45 33C45 45 39 58 32 58C25 58 19 48 19 38C19 32 22 28 25 25C26 30 28 32 30 32C29 23 30 13 33 5Z" fill="#e07050" stroke="#c0553a" stroke-width="2" stroke-linejoin="round"/>
  <path d="M32 34C35 38 37 41 37 45C37 50 35 53 32 53C29 53 27 50 27 45C27 41 30 38 32 34Z" fill="#f7c15c"/>
</svg>
```

### `static/icons/site/rocket.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <path d="M22 32L13 43L22 45Z" fill="#e07050" stroke="#c0553a" stroke-width="1.5" stroke-linejoin="round"/>
  <path d="M42 32L51 43L42 45Z" fill="#e07050" stroke="#c0553a" stroke-width="1.5" stroke-linejoin="round"/>
  <path d="M32 6C41 14 44 24 42 40L22 40C20 24 23 14 32 6Z" fill="#f7f3e8" stroke="#555555" stroke-width="2" stroke-linejoin="round"/>
  <circle cx="32" cy="23" r="5" fill="#4a6fa5" stroke="#3b5a8c" stroke-width="1.5"/>
  <path d="M26 40H38L32 60Z" fill="#ffb300" stroke="#8a5a0b" stroke-width="1.5" stroke-linejoin="round"/>
</svg>
```

---

## 10. SVG sources — laboratory and notebook-kind set (new twelve)

Each block is the complete file content, in picker order. Same art rules as §2.

### `static/icons/site/flask.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <path d="M25 10H39V26L54 50Q57 55 52 55H12Q7 55 10 50L25 26Z" fill="#f7f3e8" stroke="#3b5a8c" stroke-width="2" stroke-linejoin="round"/>
  <path d="M16 39L11.5 46.5Q9.5 52 14 52H50Q54.5 52 52.5 46.5L48 39Q32 35 16 39Z" fill="#ffb300" stroke="#8a5a0b" stroke-width="1.5" stroke-linejoin="round"/>
  <circle cx="27" cy="45" r="2.5" fill="#f7c15c"/>
  <circle cx="37" cy="47" r="2" fill="#f7c15c"/>
  <rect x="22" y="6" width="20" height="6" rx="2.5" fill="#4a6fa5" stroke="#3b5a8c" stroke-width="1.5"/>
</svg>
```

### `static/icons/site/test-tubes.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect x="13" y="6" width="16" height="5" rx="2" fill="#4a6fa5" stroke="#3b5a8c" stroke-width="1.2"/>
  <path d="M15 10H27V46A6 6 0 0 1 15 46Z" fill="#f7f3e8" stroke="#555555" stroke-width="2" stroke-linejoin="round"/>
  <path d="M15 30H27V46A6 6 0 0 1 15 46Z" fill="#e07050" stroke="#c0553a" stroke-width="1.5" stroke-linejoin="round"/>
  <rect x="35" y="6" width="16" height="5" rx="2" fill="#4a6fa5" stroke="#3b5a8c" stroke-width="1.2"/>
  <path d="M37 10H49V46A6 6 0 0 1 37 46Z" fill="#f7f3e8" stroke="#555555" stroke-width="2" stroke-linejoin="round"/>
  <path d="M37 24H49V46A6 6 0 0 1 37 46Z" fill="#4a6fa5" stroke="#3b5a8c" stroke-width="1.5" stroke-linejoin="round"/>
  <rect x="8" y="26" width="48" height="9" rx="3" fill="#8d6e63" stroke="#5d463e" stroke-width="2"/>
</svg>
```

### `static/icons/site/microscope.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <path d="M44 12Q54 22 54 34V48" fill="none" stroke="#555555" stroke-width="5" stroke-linecap="round"/>
  <rect x="18" y="30" width="28" height="6" rx="2" fill="#e07050" stroke="#c0553a" stroke-width="1.5"/>
  <g transform="rotate(35 36 24)">
    <rect x="29" y="6" width="14" height="30" rx="4" fill="#f7f3e8" stroke="#555555" stroke-width="2"/>
    <rect x="31" y="2" width="10" height="8" rx="2" fill="#4a6fa5" stroke="#3b5a8c" stroke-width="1.5"/>
    <rect x="31" y="33" width="10" height="6" rx="2" fill="#3b5a8c"/>
  </g>
  <rect x="10" y="48" width="44" height="9" rx="4" fill="#4a6fa5" stroke="#3b5a8c" stroke-width="2"/>
</svg>
```

### `static/icons/site/atom.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <ellipse cx="32" cy="32" rx="27" ry="10" fill="none" stroke="#4a6fa5" stroke-width="3"/>
  <ellipse cx="32" cy="32" rx="27" ry="10" fill="none" stroke="#4a6fa5" stroke-width="3" transform="rotate(60 32 32)"/>
  <ellipse cx="32" cy="32" rx="27" ry="10" fill="none" stroke="#4a6fa5" stroke-width="3" transform="rotate(120 32 32)"/>
  <circle cx="32" cy="32" r="6" fill="#e07050" stroke="#c0553a" stroke-width="1.5"/>
  <circle cx="55" cy="48" r="4" fill="#ffb300" stroke="#8a5a0b" stroke-width="1.2"/>
</svg>
```

### `static/icons/site/dna.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <path d="M20 6C40 12 40 26 32 32C24 38 24 52 44 58" fill="none" stroke="#4a6fa5" stroke-width="4" stroke-linecap="round"/>
  <path d="M44 6C24 12 24 26 32 32C40 38 40 52 20 58" fill="none" stroke="#e07050" stroke-width="4" stroke-linecap="round"/>
  <path d="M27 9H37M27 20H37M27 44H37M27 55H37" fill="none" stroke="#555555" stroke-width="2.5" stroke-linecap="round"/>
</svg>
```

### `static/icons/site/petri-dish.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <circle cx="32" cy="33" r="25" fill="#f7f3e8" stroke="#555555" stroke-width="3"/>
  <circle cx="32" cy="33" r="18" fill="#f7c15c" stroke="#8a5a0b" stroke-width="1.5"/>
  <circle cx="25" cy="27" r="3.5" fill="#43a047" stroke="#2f6b34" stroke-width="1.2"/>
  <circle cx="38" cy="29" r="2.5" fill="#e07050" stroke="#c0553a" stroke-width="1.2"/>
  <circle cx="39" cy="40" r="3.5" fill="#4a6fa5" stroke="#3b5a8c" stroke-width="1.2"/>
  <circle cx="26" cy="40" r="2.5" fill="#ffb300" stroke="#8a5a0b" stroke-width="1.2"/>
  <path d="M14 21Q19 11 31 8" fill="none" stroke="#999999" stroke-width="2" stroke-linecap="round"/>
</svg>
```

### `static/icons/site/chip.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <path d="M21 6V16M32 6V16M43 6V16M21 48V58M32 48V58M43 48V58M6 21H16M6 32H16M6 43H16M48 21H58M48 32H58M48 43H58" fill="none" stroke="#555555" stroke-width="3" stroke-linecap="round"/>
  <rect x="14" y="14" width="36" height="36" rx="5" fill="#4a6fa5" stroke="#3b5a8c" stroke-width="2"/>
  <rect x="24" y="24" width="16" height="16" rx="2" fill="#f7c15c" stroke="#8a5a0b" stroke-width="1.5"/>
</svg>
```

### `static/icons/site/terminal.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect x="5" y="11" width="54" height="42" rx="5" fill="#4a6fa5" stroke="#3b5a8c" stroke-width="2"/>
  <path d="M16 23L26 32L16 41" fill="none" stroke="#f7f3e8" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M31 41H46" fill="none" stroke="#f7c15c" stroke-width="5" stroke-linecap="round"/>
</svg>
```

### `static/icons/site/telescope.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <path d="M32 38V46M32 46L18 58M32 46L46 58M32 46V58" fill="none" stroke="#555555" stroke-width="4" stroke-linecap="round"/>
  <g transform="rotate(-35 32 28)">
    <rect x="8" y="19" width="44" height="18" rx="5" fill="#4a6fa5" stroke="#3b5a8c" stroke-width="2"/>
    <rect x="44" y="17" width="12" height="22" rx="3" fill="#e07050" stroke="#c0553a" stroke-width="1.5"/>
    <rect x="20" y="18" width="6" height="20" fill="#f7c15c" stroke="#8a5a0b" stroke-width="1.5"/>
  </g>
</svg>
```

### `static/icons/site/mountains.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <circle cx="47" cy="16" r="8" fill="#ffb300" stroke="#8a5a0b" stroke-width="1.5"/>
  <path d="M37 54L47 36L59 54Z" fill="#8d6e63" stroke="#5d463e" stroke-width="2" stroke-linejoin="round"/>
  <path d="M5 54L24 18L43 54Z" fill="#4a6fa5" stroke="#3b5a8c" stroke-width="2" stroke-linejoin="round"/>
  <path d="M16 32L24 18L32 32L27 29L24 33L21 29Z" fill="#f7f3e8" stroke="#3b5a8c" stroke-width="1.2" stroke-linejoin="round"/>
</svg>
```

### `static/icons/site/sigma.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <path d="M48 12H18L34 32L18 52H48" fill="none" stroke="#4a6fa5" stroke-width="6.5" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
```

### `static/icons/site/music.svg`

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <path d="M24 46V16L50 10V40" fill="none" stroke="#3b5a8c" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/>
  <path d="M24 16L50 10V20L24 26Z" fill="#4a6fa5" stroke="#3b5a8c" stroke-width="2" stroke-linejoin="round"/>
  <ellipse cx="17" cy="47" rx="8" ry="6" fill="#e07050" stroke="#c0553a" stroke-width="1.5"/>
  <ellipse cx="43" cy="41" rx="8" ry="6" fill="#e07050" stroke="#c0553a" stroke-width="1.5"/>
</svg>
```
