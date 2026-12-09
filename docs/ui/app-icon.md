# App icon — the Home Screen tile

Status: Current spec — variant **B** chosen 2026-12-09, shipped 2026-12-09. A and C are rejected
and kept for the record.

Mockup: [`app-icon-mockup.html`](app-icon-mockup.html) — open it in a browser. It renders every
variant at the true Home Screen size with the iOS corner mask.

Normative source: this document owns the icon art, the icon file set, and the icon links.
It reads [`foundations.md`](foundations.md) §3 for the palette values; it defines no token.

---

## 1. The reported defect

On iOS the installed icon shows a near-black band on all four sides. The cause is the
asset, not iOS: the shipped PNG paints the tile colour across the whole square and insets
the notebook instead of bleeding it.

| File | Tile | Art margin per side | Alpha |
|---|---|---|---|
| `static/icons/apple-touch-icon-v2.png` (180) | `#22232a`, opaque | 14 px — **7.8%** | no |
| `static/icons/icon-1024-v2.png`, `-512-v2`, `-192-v2` | `#22232a`, opaque | 7.6–7.8% | no |
| `static/icons/icon-180.png`, `icon-512.png`, `apple-touch-icon.png` | transparent | 7.8% | **yes** |

iOS masks the whole 180 px tile and neither crops nor scales the art, so the 7.8% inset
reaches the screen as a frame. The transparent files are worse: iOS paints transparency
black, so they show the same frame in pure black.

## 2. What iOS does that the design must respect

| Behavior | Consequence for the art |
|---|---|
| One square 180 px file is used for the Home Screen | Art is authored square and full-bleed; no rounding, no bevel, no shadow in the file. |
| The tile is masked to a continuous rounded rectangle, radius ≈ 22.37% of the side | Anything in the outer corner triangle is removed. Content that must survive stays inside the inscribed area; an edge can sit on the edge. |
| Transparency is painted black | The file is RGB with no alpha channel. Nothing relies on the wallpaper showing through. |
| The art is never scaled or re-fitted | The composition must hold at 29 px, not just at 1024 px. |
| The icon is cached by URL | A changed file at an unchanged path is not refetched. A version suffix is the only reliable bust. |

## 3. The geometry

Chosen: **B**. It fills the tile with the page and puts the folded corner on the real
top-right corner, where the mask rounds it instead of cutting it away. Coordinates are
0–100 of the tile, so the same numbers hold from 29 px to 1024 px.

| Element | Geometry | Colour |
|---|---|---|
| Tile | full square | `#f7f3e8` (paper) |
| Spine | `x 0–14.5`, full height | `#4a6fa5` |
| Spine inner edge | `x 14.5–16.5`, 50% | `#3b5a8c` |
| Text lines | `x 27→77` at `y 31, 43, 67`; `x 27→68` at `y 55`; stroke 2.8, round caps | `#7d7568` |
| Folded corner | triangle `(70,0) (100,0) (100,30)` | `#e07050` |
| Fold crease | line `(100,30)→(70,0)`, stroke 1.6 | `#c0553a` |

| Rejected variant | Why |
|---|---|
| **A** — fold moved 12% in, to `(74,12) (88,12) (88,26)` | Clear of the mask, but at 60 px the accent shrinks to a 5 px triangle and floats off the corner. |
| **C** — keep the `#22232a` tile, page inset to `x 11.5` | The paper stops owning the shape, and the corners the mask removes leave a black notch on a light wallpaper. |

The page's own edges are the tile's edges. There is no border, no inset, and no dark
pixel anywhere in variant B.

## 4. The file set

| File | Size | Use |
|---|---|---|
| `static/icons/icon-1024-v3.png` | 1024 | manifest, stores, docs |
| `static/icons/icon-512-v3.png` | 512 | manifest, Android |
| `static/icons/icon-192-v3.png` | 192 | manifest, Android, favicon fallback |
| `static/icons/apple-touch-icon-v3.png` | 180 | iOS Home Screen, the routes |

All four are RGB, no alpha, generated from the same geometry. Keep the `-v2` files on disk
until the next release has shipped: a device that cached the old URL still asks for them.

## 5. Wiring to change

| File | Change |
|---|---|
| `templates/index.html:28–31` | Point the apple-touch-icon links at `apple-touch-icon-v3.png`; drop the 167 and 152 links that serve a 180 file under a false size. |
| `templates/index.html:27` | The PNG favicon link moves to `icon-192-v3.png`. |
| `static/manifest.json:16–20` | The three icons move to `-v3`; add `"purpose": "maskable"` alongside `"any"` so Android crops from the same full-bleed art. |
| `app.py:1371–1378` | The two iOS probe routes serve `apple-touch-icon-v3.png`. |
| `static/sw.js:99` | The precache entry moves to `apple-touch-icon-v3.png`; bump `CACHE` at line 86. |
| `tests/test_app.py:799–818` | The expected file names move to `-v3`. |

Nothing else in the app reads the icon paths. `static/favicon.svg` stays as it is: it is the
browser-tab icon, not the Home Screen tile, and a tab is drawn unmasked, so its margin is
deliberate.

## 6. Reinstalling on the phone

Changing the file name is necessary but not sufficient: the installed web clip keeps the
icon it captured at install time. After the server restarts, delete the icon from the Home
Screen and add it again from Safari's Share sheet. Confirm at 60 px in the dock, not in the
Settings list.

## 7. Acceptance criteria

| # | Criterion | Where |
|---|---|---|
| AC1 | No pixel of the Home Screen icon is the tile background `#22232a`, and no pixel is between the paper edge and the tile edge | the 180 file, measured |
| AC2 | All four files are RGB with no alpha channel | `static/icons/*-v3.png` |
| AC3 | The folder corner is present and unclipped at 60 px | mockup, Home Screen board |
| AC4 | The four text lines are legible at 29 px — no line merges with its neighbour | mockup, size ladder |
| AC5 | Every icon reference in the app points at a `-v3` file, and no reference 404s | `index.html`, `manifest.json`, `app.py`, `sw.js` |
| AC6 | The manifest declares `any` for 192, 512 and 1024, and `maskable` for 192 and 512 | `static/manifest.json` |
| AC7 | `/apple-touch-icon.png` and `/apple-touch-icon-precomposed.png` return the v3 file as `image/png` | `tests/test_app.py` |
| AC8 | The icon at `/` is served with the cache-busting name, so an install after the change does not reuse the old capture | manual, one device |

## 8. What not to build

- Rounded corners, bevels, inner borders, or drop shadows baked into the file — the mask
  and the wallpaper supply the shape.
- An alpha channel, or a "transparent margin so it looks like an app icon".
- A separate iPad or watch set: this app ships one iPhone-facing manifest and one tile.
- Any change to `favicon.svg` or to the in-app `.brand` mark.
