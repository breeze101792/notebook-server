# App icon — the Home Screen tile

Status: Current spec — **v4**, the brand mark on a paper tile. Decided 2026-12-09. Supersedes v3
(variant B), which shipped earlier the same day and was withdrawn, and the v1/v2 file sets, which
carried a different drawing.

Mockup: [`app-icon-mockup.html`](app-icon-mockup.html) — open it in a browser. It renders each
file set at the true Home Screen size with the iOS corner mask applied.

Normative source: this document owns the icon art, the icon file set, and the icon links. It
reads [`foundations.md`](foundations.md) §3 for the palette values; it defines no token.

---

## 1. What went wrong, twice over

| Set | Art | Tile | Result on iOS |
|---|---|---|---|
| v1 (Jul) | old notebook PNG, transparent margin | transparent | the margin, painted black — a band on four sides |
| v2 (Oct) | same PNG, inset 7.8% | opaque `#22232a` | the same band, in tile colour |
| v3 (today) | full-bleed redraw | paper | no band, but a third drawing |
| v4 | **the brand mark**, on paper | paper | the mark the app shows in its header, full tile |

Two defects, not one. The band is the margin: iOS masks the whole square and paints
transparency black, so a margin always reaches the screen. The second defect is the drawing
itself. Every PNG file set carries a four-line notebook with a folded-corner stripe, while the
mark in front of the title — `static/favicon.svg` — has **five lines and a V-notch ribbon**. So
each fix kept a notebook that was not the app's mark.

v4 takes the mark as the art. That also settles the bookmark: the ribbon sits at the middle of
the cover's top edge, well clear of the corner, so the mask cannot reach it.

## 2. What iOS does that the design must respect

| Behavior | Consequence for the art |
|---|---|
| One square 180 px file is used for the Home Screen | Art is authored square, in a square file; no rounding, no bevel, no shadow baked in. |
| The tile is masked to a continuous rounded rectangle, radius ≈ 22.37% of the side | At 45° the mask reaches 6.55% in from the corner. Everything that must survive stays inside that boundary. |
| Transparency is painted black | The file is RGB with no alpha channel. Nothing relies on the wallpaper showing through. |
| The art is never scaled or re-fitted | The composition must hold at 60 px, not just at 1024 px. |
| The icon is cached by URL | A changed file at an unchanged path is not refetched. A version suffix is the only reliable bust. |

## 3. The art — the brand mark, enlarged

The art is `static/favicon.svg`, the mark the shell renders in front of the title. It is drawn in
a 64-unit viewBox; the table below is that file, unchanged.

| Element | Geometry (0–64 units) | Colour |
|---|---|---|
| Cover | `rect x 12 y 4 w 44 h 56`, `rx 3`, stroke 2 | fill `#f7f3e8`, stroke `#555555` |
| Spine | `rect x 10 y 4 w 6 h 56`, `rx 2`, stroke 1.5 | fill `#4a6fa5`, stroke `#3b5a8c` |
| Text lines | 5 lines from `x 22` to 48 / 48 / 42 / 48 / 38 at `y` 16 / 24 / 32 / 40 / 48, stroke 1.5, round caps | `#999999` |
| Bookmark ribbon | `polygon (44,4) (44,14) (38,9) (32,14) (32,4)`, stroke 1 | fill `#e07050`, stroke `#c0553a` |

The mark's ink bounding box, strokes included, is `47.75 × 58` units. It is placed at **92% of
the tile height and centred**, which is a uniform scale of `92 / 58 = 1.5862`:

| | Value |
|---|---|
| Transform | `translate(-2.54 -0.76) scale(1.5862)` |
| Mark box on the tile | `x 12.13–87.87`, `y 4–96` |
| Ribbon on the tile | `x 48.2–67.3`, `y 5.6–21.5` |

The tile is the mark's own paper under it, so the cover needs no separate fill edge:

```svg
<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180" viewBox="0 0 100 100">
  <rect width="100" height="100" fill="#f7f3e8"/>
  <g transform="translate(-2.54 -0.76) scale(1.5862)">
    <!-- the contents of static/favicon.svg, its outer <svg> tag removed -->
  </g>
</svg>
```

Why 92%: the mark is portrait, so it cannot fill a square tile without pushing its own outline
into the mask. At 92% the outline's drawn corner sits 4.0% inside the mask at 45° — enough that
the rounded corner survives — and the ribbon ends at `x 67.3`, inside the flat part of the top
edge (the corner arc starts at `x 77.6`), so the mask cannot reach it at all. The cover's grey
outline stays whole, which is what makes it read as the mark and not as a clipped rectangle.
Past about 94% the outline starts to crowd the corner; the only way larger is to drop the
outline, which is a different mark.

## 4. The file set

| File | Size | Use |
|---|---|---|
| `static/icons/icon-1024-v4.png` | 1024 | manifest, stores, docs |
| `static/icons/icon-512-v4.png` | 512 | manifest, Android |
| `static/icons/icon-192-v4.png` | 192 | manifest, Android, favicon fallback |
| `static/icons/apple-touch-icon-v4.png` | 180 | iOS Home Screen, the routes |

All four are RGB with no alpha, rasterised from the tile SVG in §3 at each target size, on an
opaque paper background. The art is vector, so every size is rendered at its own resolution —
there is no upscale and no downscale step. The rasteriser is the browser already in
`devDependencies` (Playwright) or any equivalent SVG renderer; the SVG is the source of truth.

If `static/favicon.svg` changes, regenerate these four files and bump the suffix again: the icon
is the mark, and a stale copy would show the app two different marks.

Keep the `-v2` and `-v3` files on disk until the next release: a device that cached the old URL
still asks for it.

## 5. Wiring to change

| File | Change |
|---|---|
| `templates/index.html:27–29` | The PNG favicon link and the two apple-touch links point at the `-v4` files. |
| `static/manifest.json:16–20` | The three icons move to `-v4`; `purpose` stays `any` plus `maskable`. |
| `app.py:1376–1381` | The two iOS probe routes serve `apple-touch-icon-v4.png`. |
| `static/sw.js:86` and `100–102` | The three precache entries move to `-v4`; bump `CACHE`. |
| `tests/test_app.py:807–834` | The expected file names move to `-v4`. |
| `CLAUDE.md:658` | The icon path moves to `-v4`. Root file — build edits it, not this document. |
| `docs/operations/build.md:169`, `docs/README.md:156`, `docs/ui/README.md:20` | The `-v3` names move to `-v4`. |

Nothing else in the app reads the icon paths. `static/favicon.svg` stays as it is: it is the
tab and header mark, and it is now the icon's source, not a copy of it.

The `maskable` entries cost 2.2% of the art on each edge on Android, because a maskable icon is
cropped to its central 80%; the mark sits inside that, so nothing at all is lost. Keep
`maskable` — `any` alone makes Android draw the icon small on a white card.

## 6. Reinstalling on the phone

Changing the file name is necessary but not sufficient: an installed web clip keeps the icon it
captured at install time. After the server restarts, delete the icon from the Home Screen and
add it again from Safari's Share sheet. Confirm at 60 px in the dock, not in the Settings list.

## 7. Acceptance criteria

| # | Criterion | Where |
|---|---|---|
| AC1 | The 180 file has no transparent pixel and no alpha channel; the tile is paper edge to edge | the 180 file, measured |
| AC2 | The tile shows the brand mark: five lines, the V-notch ribbon on the cover's top edge, the spine's dark inner stroke, the cover's grey outline | mockup, 180 px |
| AC3 | The ribbon and the outline's four corners survive the iOS mask; no part of the mark is cut | mockup, Home Screen board |
| AC4 | The five ink lines read as five lines on the Home Screen — 4.3 device px at 180 | mockup, Home Screen board |
| AC5 | Every icon reference in the app points at a `-v4` file, and no reference 404s | `index.html`, `manifest.json`, `app.py`, `sw.js` |
| AC6 | The manifest declares `any` for 192, 512 and 1024, and `maskable` for 192 and 512 | `static/manifest.json` |
| AC7 | `/apple-touch-icon.png` and `/apple-touch-icon-precomposed.png` return the v4 file as `image/png` | `tests/test_app.py` |
| AC8 | The installed icon shows no band on any side, and matches the header mark after a delete and re-add | manual, one device |

## 8. What not to build

- Any file set built from `static/icons/icon-512.png` or its `-v2` variant. It is a different
  drawing, which is why it keeps reading as the wrong icon.
- A full-bleed crop, a margin in any colour, or a dark tile — that is the band.
- A redraw of the mark "for small sizes". v3 is the counter-example: same palette, different
  drawing.
- An alpha channel, rounded corners, bevels, or drop shadows baked into the file.
- A separate iPad or watch set: this app ships one iPhone-facing manifest and one tile.
