# iOS Home‑Screen web app vs Safari: does the same page render differently?

**Status:** research complete, 2026‑12‑09. Sources read directly; every claim dated.
**Scope:** iPhone/iPad, iOS/iPadOS 27.2.x, Safari 27.x, a page installed to the Home Screen (`display: standalone` / `apple-mobile-web-app-capable`) compared with the same page in a Safari tab.

---

## 1. Question

Does an installed Home‑Screen web app render differently from the same page in Safari, and specifically:

1. viewport height (`100vh`, `dvh`, `svh`, `lvh`, status bar, home indicator, dynamic toolbar);
2. safe‑area insets (`env(safe-area-inset-*)`) and the correct `viewport-fit=cover` setup;
3. `position: fixed; inset: 0` full‑screen layers;
4. native `<select>`;
5. `window.innerHeight` / `visualViewport` and keyboard‑inset maths;
6. everything else commonly reported: status‑bar style, home‑indicator overlap, first‑launch white flash, launch jump, `navigator.standalone`.

Why it matters here: this project ships exactly that configuration, so any layout or keyboard calculation that assumes the standalone viewport behaves like the Safari viewport is a live risk.

---

## 2. What is actually installed in this project

Read from the working tree on 2026‑12‑09:

| Fact | Location |
|---|---|
| Manifest declares `"display": "standalone"`, `display_override: ["standalone","minimal-ui"]` | `static/manifest.json:10-11` |
| `background_color` `#1a1b1f`, `theme_color` `#22232a` | `static/manifest.json:13-14` |
| `<meta name="viewport" ... viewport-fit=cover, interactive-widget=resizes-content>` | `templates/index.html:6` |
| `<meta name="apple-mobile-web-app-capable" content="yes">` | `templates/index.html:7` |
| `<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">` | `templates/index.html:8` |
| Keyboard inset computed as `innerHeight - visualViewport.height - visualViewport.offsetTop` | `static/js/mobile.js:448-453` |
| Shell height `100dvh` on `html`, `body`, `#app` | `static/css/style.css:8663,8670` |
| Top bar height includes `env(safe-area-inset-top)` | `static/css/style.css:8660,8685` |

Two of those lines (`black-translucent`, the `visualViewport` formula) are directly implicated by the findings below. The `interactive-widget=resizes-content` declaration is also relevant (see §7.6).

**Versions in force.** iOS/iPadOS 27.2.1 was released **2026‑11‑09** ([Apple security note 149715](https://support.apple.com/en-us/149715), published 2026‑11‑09). Safari 27.0 shipped **2026‑09‑17** ([WebKit blog, Safari 27.0](https://webkit.org/blog/18325/webkit-features-for-safari-27-0/), dated 2026‑09‑17); bug reports below reference Safari 27.2 on iOS 27.2.1. I found no later iOS release note than 27.2.1 at the time of writing.

---

## 3. Finding (short)

**Yes, the installed app renders differently — but not because a different engine is used.** Safari and a Home‑Screen web app both run the same WKWebView. The differences come from four things:

1. **No dynamic browser toolbar exists in standalone**, so `dvh`/`svh`/`lvh`/`100vh` lose the toolbar‑driven variation that the units were invented for.
2. **The status bar is part of the page in standalone.** Apple reports its height through `env(safe-area-inset-top)`, whereas in a Safari portrait tab the top inset is `0` because the browser chrome already insets the page.
3. **iOS 26/27 introduced a family of standalone‑only geometry regressions** (status‑bar band, rotation desync, post‑keyboard `visualViewport` corruption) that are still open in WebKit Bugzilla as of 2026‑11‑28.
4. **`apple-mobile-web-app-status-bar-style: black-translucent` is deprecated.** An Apple/WebKit engineer said so on the record on 2026‑06‑16 and asked authors to remove the key.

The single most important concrete finding for this project: **`visualViewport` is the least reliable API in standalone mode**, and it is the API this project's keyboard inset depends on.

---

## 4. Question 1 — viewport height

### 4.1 What the spec says

- `vh` and `lvh` are 1 % of the **large viewport size**: the viewport with all dynamically retractable UA interfaces retracted.
- `svh` is 1 % of the **small viewport size**: all such interfaces expanded.
- `dvh` is 1 % of the **dynamic viewport size**, which changes as those interfaces expand and retract.
  — CSS Values and Units Level 4, §6.1.2.1 “The Large, Small, and Dynamic Viewport Sizes” ([drafts.csswg.org/css-values-4](https://drafts.csswg.org/css-values-4/#viewport-relative-lengths), editor's draft read 2026‑12‑09). The three units shipped in Safari 15.4, confirmed by Jen Simmons in [Bug 141832 comment 38](https://bugs.webkit.org/show_bug.cgi?id=141832) (2022‑04‑26); WebKit then closed the old `100vh` bug as “matches the current CSS specifications”.
- `viewport-fit` is **not** listed among the recognised properties in the CSS Viewport editor's draft §3.1 (width, height, initial-scale, minimum-scale, maximum-scale, user-scalable, interactive-widget). The 2017 WebKit post that introduced it links its definition to `css-round-display-1` (see §5.1).

**Inference:** in a standalone app there is no retractable toolbar, so by definition `svh` = `dvh` = `lvh` = the one viewport size. Any difference between them in standalone is a bug, not a feature.

### 4.2 What iOS actually does

Measured on iOS 27 in a standalone app (iPhone, 430 × 932 CSS px, `env(safe-area-inset-top)` 59, `env(safe-area-inset-bottom)` 34):

| reading | healthy standalone | after first keyboard open/dismiss |
|---|---|---|
| `window.innerHeight` | 932 | 932 |
| `documentElement.clientHeight` | 873 (= 932 − 59) | 873 |
| `100dvh` | 932 | 932 |
| `100lvh` | 932 | 932 |
| `visualViewport.height` | 932 | **864** |
| `visualViewport.offsetTop` | 0 | **68** |

Source: [Bug 322900](https://bugs.webkit.org/show_bug.cgi?id=322900), NEW, reported 2026‑08‑29, last modified 2026‑09‑03 (reporter's device table; reporter, not Apple).

**Observed:** in the healthy state `dvh` = `lvh` = `innerHeight` = the full 932 px screen. That means a `100dvh` element extends under the status bar **and** under the home indicator. `documentElement.clientHeight` does not: it is short by the top inset (59).

**Observed, and still open:** [Bug 254868](https://bugs.webkit.org/show_bug.cgi?id=254868) — “Incorrect height values when viewport-fit=cover is set for installed web apps”, NEW, reported 2023‑04‑01, last modified 2026‑06‑07 — states that in installed apps with `viewport-fit=cover`, `100svh`, `-webkit-fill-available` and `visualViewport.height` all report the available height **minus** the safe‑area insets, and recommends `vh` as a workaround in standalone. It was last confirmed against iOS 18.3.1 in a comment dated 2025‑04‑02; no later confirmation. This conflicts with the 2026‑08‑29 iOS 27 measurements above (where `visualViewport.height` equals the full height). **The two reports cannot both describe the same configuration.** Not resolved by any source I read.

**Open browser‑side bug, for contrast:** [Bug 315945](https://bugs.webkit.org/show_bug.cgi?id=315945) — “Incorrect 100vh and -lvh when viewport-fit = cover”, NEW, reported 2026‑05‑31, modified 2026‑06‑07. In **Safari** with tabs positioned at the top, `100vh`/`100lvh` are too large when `viewport-fit=cover` is set, and `safe-area-inset-top/bottom` stay `0px`, so the author cannot compensate; `100svh` is correct. Apple's engineer added `<rdar://178930203>` on 2026‑06‑07. Still open, priority P2.

**Regression history in standalone** (all from [Bug 301994](https://bugs.webkit.org/show_bug.cgi?id=301994), REOPENED, reported 2025‑11‑04, last modified 2026‑11‑28):

- iOS 26.1: content no longer reached behind the status bar; `env(safe-area-inset-top)` returned `0` where it had been ~44 pt (reporter, 2025‑11‑07).
- iOS 26.2: fixed (two confirmations, 2025‑12‑13/14).
- iOS 26.5.2: reproduced again (2026‑07‑20).
- iOS 27 beta: reproduced; reopened by Marcos Caceres (WebKit) on 2026‑08‑04.
- iOS 27.2 / 27.2.1: a translucent/frosted system bar still overlays the top of standalone content (comments 2026‑11‑10 → 2026‑11‑28).

In the 26.1 state a reporter measured `svh` and `dvh` equal to the area below the status‑bar band, while `vh` and `lvh` equal to the full physical screen — i.e. the units disagreed with each other ([Bug 301994 comment 6](https://bugs.webkit.org/show_bug.cgi?id=301994), 2025‑11‑17, reporter measurement, not Apple).

### 4.3 Is `100vh` “still broken” in standalone?

**No in the pre‑iOS‑15 sense, yes in the practical sense.**

- `100vh` = `100lvh` = the large viewport, which under `viewport-fit=cover` is the **physical screen**, including the status‑bar and home‑indicator bands. That is spec‑consistent (Values 4 §6.1.2.1) and confirmed by the iOS 27 measurement (Bug 322900).
- So a `100vh` fixed layer is **obscured at the top by the status bar and at the bottom by the home indicator** unless the author pads with `env()`. The project's `style.css:8663` uses `100dvh` as the shell height, which on the measurement above has the same property.
- Independently, there are **open states where vh/lvh and the drawable area disagree**: Bug 301994 (status‑bar band on 26.1/26.5.2/27.2), Bug 322083 (rotation, see §6), Bug 254868 (svh/visualViewport short by the insets, still listed NEW).

**Not established:** which of 254868 and 322900 reflects iOS 27.2.1 in this project's exact configuration (manifest `display: standalone` *and* `apple-mobile-web-app-status-bar-style: black-translucent`). The two reports differ and neither is an Apple statement.

---

## 5. Question 2 — safe‑area insets

### 5.1 What the spec says

- `safe-area-inset-top/right/bottom/left` are UA‑defined environment variables “that define a rectangle by its top, right, bottom, and left insets from the edge of the viewport. For rectangular displays, these must all be zero, but for nonrectangular displays they must form a rectangle … such that all content inside the rectangle is visible”.
  — CSS Environment Variables Level 1, §2.1 ([drafts.csswg.org/css-env](https://drafts.csswg.org/css-env/#safe-area-insets), editor's draft dated 2026‑11‑03).
- MDN adds the operational clause: the values “are `0` if the viewport is a rectangle and no features — such as toolbars or dynamic keyboards — are occupying viewport space; otherwise it is a `px` value greater than `0`” ([MDN `env()`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/env), last modified 2026‑11‑10).
- `viewport-fit=cover` is an Apple extension: default `auto` insets the page automatically; `cover` lays the page out to the full screen and exposes the unsafe regions through `env()` ([WebKit blog “Designing Websites for iPhone X”](https://webkit.org/blog/7929/designing-websites-for-iphone-x/), 2017‑09‑22, updated 2017‑10‑31).

**Note (inference):** Apple reports a non‑zero bottom inset (~34 px) on phones whose screen is rectangular, for the home indicator. That goes beyond the letter of “for rectangular displays, these must all be zero”; the spec text predates the home indicator. Treat the spec as defining the mechanism, not Apple's exact values.

### 5.2 What iOS actually does — yes, it differs from Safari

| context | `safe-area-inset-top` | `safe-area-inset-bottom` |
|---|---|---|
| Safari, tabs on top, portrait, `viewport-fit=cover` | `0` (chrome already insets the page) | `0` |
| Standalone, `viewport-fit=cover` | status‑bar height — 59 / 62 pt measured | home‑indicator height — 34 pt measured |
| Standalone, landscape | `0` | `34` (home indicator) |

Sources: Safari zeros — [Bug 315945](https://bugs.webkit.org/show_bug.cgi?id=315945) (2026‑05‑31: “the safe-area-inset values remain `0px`” in Safari with tabs on top and `viewport-fit=cover`). Standalone values — [Bug 322900](https://bugs.webkit.org/show_bug.cgi?id=322900) (2026‑08‑29: top 59, bottom 34), [Bug 313800](https://bugs.webkit.org/show_bug.cgi?id=313800) (2026‑04‑30: top 62, bottom 34, iPhone 16 Pro, iOS 26.3.1), [Bug 322083 comment 2](https://bugs.webkit.org/show_bug.cgi?id=322083) (2026‑11‑23, iOS 27.2.1: landscape `0 0 34 0`).

So the answer to “is `env()` reported differently in standalone” is **yes, by design**: in standalone the page owns the status‑bar band, so the UA reports it as an inset; in a Safari portrait tab the browser has already inset the page.

### 5.3 The setup for a fixed full‑screen layer

What Apple/WebKit actually documents (not a recommendation, a statement of the supported contract):

- `viewport-fit=cover` + `env(safe-area-inset-*)` padding is the supported way to go edge‑to‑edge. The 2017 post shows exactly `padding-left: env(safe-area-inset-left)` etc. and calls the bottom inset the “indicator for accessing the Home screen” ([WebKit blog, 2017‑09‑22](https://webkit.org/blog/7929/designing-websites-for-iphone-x/)).
- `apple-mobile-web-app-status-bar-style` values: `default` and `black` put web content **below** the status bar; `black-translucent` puts content **on the entire screen, partially obscured by the status bar** ([Apple archived “Supported Meta Tags”, updated 2014‑07‑15](https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/SafariHTMLRef/Articles/MetaTags.html)).
- **But**: on 2026‑06‑16, Luming Yin (Apple/WebKit) wrote on [Bug 317153](https://bugs.webkit.org/show_bug.cgi?id=317153): *“The status bar behavior has not changed between iOS 26 and iOS 27. The black-translucent status bar mode has been deprecated for multiple releases because it semantically can’t work with dark mode and across different webpage styles. Please remove this key, and the status bar should automatically appear in the same color as the webpage. Home Screen web apps does not support drawing arbitrary content below the status bar.”*

That is the most authoritative current statement I found, and it is in tension with the bug reports that show `viewport-fit=cover` producing true edge‑to‑edge layout in 26.0 and 26.2 ([Bug 301994](https://bugs.webkit.org/show_bug.cgi?id=301994), [Bug 322083](https://bugs.webkit.org/show_bug.cgi?id=322083)). Another commenter pushed back in the same bug (“Home Screen web apps should keep supporting the standard `viewport-fit=cover`”, 2026‑06‑19). **Not settled by the sources.**

### 5.4 Open defects in the standalone insets

- [Bug 301994](https://bugs.webkit.org/show_bug.cgi?id=301994) — top inset `0` in standalone on 26.1; status‑bar band returns on 26.5.2/27.2. REOPENED, last modified 2026‑11‑28.
- [Bug 313800](https://bugs.webkit.org/show_bug.cgi?id=313800) — standalone `visualViewport` 62 px shorter than `screen.height` while `env(safe-area-inset-top)` *also* reports 62 px, i.e. a double inset. NEW, 2026‑04‑30, last modified 2026‑07‑10; reproduced on iOS 27 beta 2.
- [Bug 317153](https://bugs.webkit.org/show_bug.cgi?id=317153) — install‑time letterboxing on the iOS 27 betas; the reported geometry depended on **when the icon was added** (icons added on beta 2 got a double inset, icons added on beta 3 got `env()=0`). RESOLVED FIXED 2026‑10‑09 after the reporter confirmed beta 4 was clean (2026‑07‑23).
- [Bug 301172 comment 8](https://bugs.webkit.org/show_bug.cgi?id=301172) (2025‑11‑04) — in 26.1, “safe-area-inset within a PWA with `display: standalone` appears to account for browser controls which aren't rendered”. WebKit asked for a separate bug; I found no follow‑up ID.

---

## 6. Question 3 — `position: fixed; inset: 0`

### 6.1 What the spec says

- Fixed positioning “absolutely positions the box and affixes it to the viewport or page frame so that it is always visible” (CSS Positioned Layout Level 3, §1, [drafts.csswg.org/css-position-3](https://drafts.csswg.org/css-position-3/) — read 2026‑12‑09). A fixed box is therefore sized/positioned against the viewport, not against the document, and does not move when the document scrolls.
- The visual viewport is separately defined as “the portion of the layout viewport that is currently visible”, and `visualViewport.pageTop`/`offsetTop` report “the offset of the top edge of the visual viewport from the top edge of the initial containing block” (CSSOM View, [drafts.csswg.org/cssom-view](https://drafts.csswg.org/cssom-view/)). Nothing in the spec makes a fixed box follow the visual viewport.

**Inference:** if a fixed `inset: 0` layer is offset or scrolls in standalone, that is an implementation defect, because the spec pins it to the viewport.

### 6.2 What iOS actually does — a real, open, standalone‑only family

I found **no single bug titled “fixed inset:0 is offset in standalone”**, but four open bugs together describe exactly that behaviour:

1. **[Bug 322083](https://bugs.webkit.org/show_bug.cgi?id=322083)** — “Standalone PWA rotating portrait → landscape desyncs viewport size and breaks static fixed elements”. NEW, reported 2026‑08‑18, last modified 2026‑11‑24. Reproduced on **iOS 27.2.1** (Safari 27.2), iPhone Duo inner display. After portrait→landscape:
   - `innerWidth × innerHeight` 867 × 669 (correct),
   - `documentElement.clientHeight` **587** (= 669 − 82),
   - `scrollY` **−82**, `visualViewport.offsetTop` **−82**,
   - `body.getBoundingClientRect()` y = 82,
   - `env(safe-area-inset-*)` still `0 0 34 0`.
   The user sees an empty 82 pt band above the page, taps land in the wrong place, and a `position: fixed; inset: 0` body was tried as a workaround — the band remained. 5 out of 5 rotations reproduced it. Reporter also found the bad state disappears when the app launches with no status bar at all (2026‑11‑24) — a pointer, not proof.
2. **[Bug 322900](https://bugs.webkit.org/show_bug.cgi?id=322900)** — after the first keyboard open/dismiss in standalone, `visualViewport.height` is permanently 68 px short and a `position: fixed; bottom: 0` bar renders **68 px above** the screen bottom, with an unreachable band below. iOS 27, NEW, 2026‑08‑29. `100dvh`, `100lvh`, `innerHeight` stay correct.
3. **[Bug 323322](https://bugs.webkit.org/show_bug.cgi?id=323322)** — standalone app resumes from background with a phantom keyboard‑sized `visualViewport` inset (956 → 606 measured) while nothing is focused; the first scroll pans `visualViewport.offsetTop` (77 … 367 px) and `position: fixed; bottom: 0` chrome leaves the screen. Persists across a full navigation. iOS 26.6.1, NEW, 2026‑09‑03, last modified 2026‑11‑20.
4. **[Bug 218983](https://bugs.webkit.org/show_bug.cgi?id=218983)** — “iOS: visualViewport.height unreliable in standalone PWA mode”. NEW, 2020‑11‑16, last modified 2023‑07‑18. Keyboard + rotation leaves the visual viewport too small; a fixed bottom footer moves up and hides content. Multiple devices, iPadOS 15.1/iOS 12.5.5/15.1.

Related, but **not** standalone‑only:

- [Bug 301172](https://bugs.webkit.org/show_bug.cgi?id=301172) — fixed/sticky elements drifted while scrolling in a standalone PWA on iOS 26.0.1. The reporter later found it reproduced on a normal page; WebKit could not reproduce on a newer build; mostly resolved in 26.1, with new safe‑area artefacts left over.
- [Bug 297779](https://bugs.webkit.org/show_bug.cgi?id=297779) — fixed elements moved with scroll direction in iOS 26 Safari. Fixed in 26.1, reappeared in iOS 27 and fixed again in 27 beta 4 (per [Bug 317153 comment 6](https://bugs.webkit.org/show_bug.cgi?id=317153), 2026‑07‑23). In this bug Simon Fraser (WebKit) states the design intent for Safari: *“it's pretty common for pages to have interactive controls at the bottom of a `position:fixed; inset: 0` which is why we chose to have `bottom:0` be above the controls”* (2025‑10‑01) — i.e. in Safari, `bottom: 0` deliberately resolves above the floating toolbar.

### 6.3 Relationship to `documentElement` height and overscroll

- In standalone, `documentElement.clientHeight` is **short by the top inset even in the healthy state** — 873 vs `innerHeight` 932 on the Bug 322900 device. So `html`/`body` at `height: 100dvh` is 59 px taller than `clientHeight`. That mismatch is the substrate for the bugs above.
- `overflow: hidden` on `<body>` does not reliably stop the document from scrolling when the visual viewport is smaller than the layout viewport: [Bug 240860](https://bugs.webkit.org/show_bug.cgi?id=240860), NEW, last modified **2026‑11‑19**. The older, broader bug [153852](https://bugs.webkit.org/show_bug.cgi?id=153852) was closed FIXED in 2019, but a comment in it (2019‑09‑21) already reported that standalone mode was the case where `<body>` still scrolled; Simon Fraser asked for a new bug rather than reopening. I did not find a WebKit confirmation that the standalone case is now fixed.
- **Inference:** a fixed full‑viewport layer will not itself scroll, but the document behind it can still rubber‑band, and the fixed layer's bottom edge tracks `visualViewport`, not `documentElement`, in the defect states above.

---

## 7. Question 4 — native `<select>`

### 7.1 What the spec says

`<select>` rendering is UA‑defined. The `appearance` property chooses between OS‑native rendering (`auto`) and a primitive, stylable rendering (`none`), and `base-select` (Safari 27) opts a `<select>` and its `::picker(select)` into fully stylable UA defaults ([MDN `appearance`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/appearance), last modified 2026‑10‑07; [WebKit blog Safari 27.0, “Customizable Select”](https://webkit.org/blog/18325/webkit-features-for-safari-27-0/), 2026‑09‑17).

### 7.2 What iOS actually does

**Not established: I found no primary source for a standalone‑specific difference in the `<select>` picker or its rendered box.**

- Safari and a Home‑Screen web app both use WKWebView and the same UIKit form‑control path; the standalone shell removes browser chrome, not the form control.
- A Bugzilla quicksearch for summaries containing both “standalone” and “select” returned no matching bug (searched 2026‑12‑09). Absence of a bug is not proof of identical behaviour, but there is no tracker evidence of a difference.
- The commonly reported “styled select loses its native arrow on iOS” is caused by `appearance: none` / `-webkit-appearance: none`, which by definition removes native styling ([MDN `appearance`, values `none` vs `auto`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/appearance), 2026‑10‑07). It is not a standalone behaviour.
- iOS 26's Liquid Glass redesign changed the picker's look system‑wide; that affects Safari and standalone alike. Safari 27 additionally changed the **default UA styles only for authors who opt in** with `appearance: base-select` ([WebKit blog, 2026‑09‑17](https://webkit.org/blog/18325/webkit-features-for-safari-27-0/)).

**What does differ, indirectly:** the picker's presentation is a UIKit sheet anchored to the bottom of the window. In standalone the window extends under the home indicator, so a bottom sheet sits over the indicator area unless the system handles it; and any fixed element positioned relative to the visual viewport (see §6, §8) can shift while the picker is open. I did not find a bug that isolates this for `<select>`.

---

## 8. Question 5 — `window.innerHeight` / `visualViewport`

### 8.1 What the spec says

- `visualViewport` exposes the visual viewport (the visible portion of the layout viewport) and its offset (`pageTop`, `offsetTop`) from the layout viewport / initial containing block (CSSOM View, [drafts.csswg.org/cssom-view](https://drafts.csswg.org/cssom-view/)).
- `interactive-widget` in the viewport meta chooses whether the virtual keyboard overlays content (`overlays-content`), resizes the initial viewport (`resizes-content`), or resizes only the visual viewport (`resizes-visual`, the default) (CSS Viewport Level 1, §3.4, editor's draft dated 2026‑08‑29, [drafts.csswg.org/css-viewport](https://drafts.csswg.org/css-viewport/#interactive-widget-section)).
- On iOS the keyboard has historically **not** shrunk `innerHeight`; it overlays, and only the visual viewport changes. That is why `innerHeight − visualViewport.height − visualViewport.offsetTop` is the conventional inset formula.

### 8.2 What iOS actually does

**Yes — this is where standalone breaks most.**

- [Bug 322900](https://bugs.webkit.org/show_bug.cgi?id=322900) (2026‑08‑29, iOS 27): after the first keyboard show/dismiss, `visualViewport.height` stays 68 px short **for the lifetime of the app**; only force‑quit clears it. `innerHeight` and `100dvh` remain correct. A fixed `bottom: 0` bar rises by the deficit.
- [Bug 323322](https://bugs.webkit.org/show_bug.cgi?id=323322) (2026‑09‑03, iOS 26.6.1): on resume from background, `visualViewport.height` drops by a keyboard's height (956 → 606) with **nothing focused and the page never having raised a keyboard**; it survives re‑launches of the document and pans fixed chrome off screen.
- [Bug 218983](https://bugs.webkit.org/show_bug.cgi?id=218983) (2020 → 2023): after keyboard use and rotation, `visualViewport.height` is wrong and fixed footers move.
- [Bug 254868](https://bugs.webkit.org/show_bug.cgi?id=254868) (2023 → 2026): in installed apps with `viewport-fit=cover`, `visualViewport.height` is reported as the available height minus the safe‑area insets (conflicts with 322900; see §4.2).
- [Bug 313800](https://bugs.webkit.org/show_bug.cgi?id=313800) (2026‑04‑30): `visualViewport.height` = 812 vs `screen.height` = 874 on an iPhone 16 Pro, with `env(safe-area-inset-top)` = 62 — the status‑bar delta is missing from the viewport and *also* reported as an inset.
- **[Bug 217754](https://bugs.webkit.org/show_bug.cgi?id=217754)** — “Safe-area-inset-bottom still set when keyboard appears”. NEW since 2020‑10‑15, last modified **2026‑12‑06**, when a WebKit contributor opened [PR #83599](https://github.com/WebKit/WebKit/pull/83599). Still unfixed at the time of writing. With the keyboard up, `env(safe-area-inset-bottom)` does not drop to 0, so a bottom bar padded with it leaves a gap above the keyboard.
- Browser‑side, for contrast: [Bug 300523](https://bugs.webkit.org/show_bug.cgi?id=300523) — “REGRESSION (iOS 26): Safari on iPhones with Dynamic Island shifts the viewport upward when scrolling or closing the keyboard”, NEW, last modified 2026‑10‑01.

**Direct consequence for this project:** `static/js/mobile.js:448-453` computes the keyboard inset from `innerHeight`, `visualViewport.height` and `visualViewport.offsetTop`. On the evidence above, in standalone that formula can read a 68 px permanent deficit (322900), a 350–367 px phantom inset (323322), or a status‑bar‑sized delta (313800, 254868). `innerHeight` itself is not the failing term in those reports; `visualViewport` is.

---

## 9. Question 6 — everything else reported as “looks different when installed”

### 9.1 Status‑bar style

- The archived Apple docs define three values: `default` (normal), `black` (black background, content below the bar), `black-translucent` (black and translucent, **content on the entire screen, partially obscured by the status bar**) ([Supported Meta Tags](https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/SafariHTMLRef/Articles/MetaTags.html), updated 2014‑07‑15).
- **Current status:** `black-translucent` is deprecated per Apple/WebKit (2026‑06‑16, [Bug 317153](https://bugs.webkit.org/show_bug.cgi?id=317153)). The current engine behaviour is that the status bar is tinted from the page (`theme-color` / page background) and does **not** guarantee a transparent, content‑underneath bar. Residual defects on iOS 27.2/27.2.1: a translucent frosted bar that overlays content below the safe area ([Bug 301994](https://bugs.webkit.org/show_bug.cgi?id=301994) comments 2026‑11‑10 → 2026‑11‑28), and a blur that extends ~67 CSS px down the page while the same page is sharp in Safari ([Bug 301994 comment 20](https://bugs.webkit.org/show_bug.cgi?id=301994), 2026‑11‑28, iOS 27.2.1, minimal repro with `viewport-fit=cover` + `black-translucent`, no filters, no fixed elements).
- The colour of the bottom system bar in standalone is cached from the page background and only updates on relaunch, not on a live theme change ([Bug 301994 comment 12](https://bugs.webkit.org/show_bug.cgi?id=301994), 2026‑07‑20, iOS 26.5.2).

### 9.2 Home indicator overlapping bottom bars

- Expected by design: the bottom safe‑area inset is the home‑indicator band, 34 pt on the devices measured in Bugs 322900 and 322083. Content padded with `env(safe-area-inset-bottom)` clears it; content sized with `100vh`/`100dvh` extends under it.
- The defect variant is when a fixed bottom bar is pushed **above** the bottom edge and leaves an unreachable band (322900: 68 px) or pans off screen (323322: up to 367 px). Both are standalone‑only and still open.

### 9.3 First‑launch white flash

- **Confirmed open bug:** [Bug 311569](https://bugs.webkit.org/show_bug.cgi?id=311569) — “White brief full-screen flash after cold start, despite dark `background_color` / early document background”. NEW, reported 2026‑04‑06, last modified 2026‑04‑22. Sequence: dark splash → one or a few white frames → first dark paint. Reproduced on iOS 26 and iOS 17; not on Android installed PWA. The reporter states that manifest `background_color`, inline `html`/`body` background, critical CSS and `color-scheme: dark` all failed to remove it.
- Apple's archived docs describe the launch image mechanism: by default a screenshot of the last launch is used; `apple-touch-startup-image` overrides it ([Configuring Web Applications](https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/SafariWebContent/ConfiguringWebApplications/ConfiguringWebApplications.html), updated 2016‑12‑12). They do not mention `background_color` interacting with the launch frame.

### 9.4 “100vh jump on launch”

**Not established as a distinct, tracked defect.** I found no bug titled or described as a `100vh` jump specifically at launch. The closest primary evidence is that standalone viewport geometry is not stable around launch/resume:

- Bug 322083: the bad rotation state settles ~1 s after the rotation (repairer measurement, 2026‑11‑23).
- Bug 323322: on resume, the inset can appear 824 ms after `visibilitychange` with the page already foregrounded.
- Bug 313800: a fresh install on the iOS 27 betas launched with the whole web view inset by the status bar (comment 2026‑07‑10).

Treat “the page renders at one height and then settles” as **observed in the launch/resume/rotation bugs above**, not as an independently confirmed launch‑only defect.

### 9.5 `navigator.standalone`

- Apple documents `window.navigator.standalone` as the “read‑only Boolean JavaScript property” that tells a page it is in standalone mode ([Configuring Web Applications](https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/SafariWebContent/ConfiguringWebApplications/ConfiguringWebApplications.html), 2016‑12‑12), and marks `apple-mobile-web-app-capable` as an **Apple extension** ([Supported Meta Tags](https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/SafariHTMLRef/Articles/MetaTags.html), 2014‑07‑15). The standards‑tracked way to test the mode is the `display-mode` media feature (`@media (display-mode: standalone)`, MDN, last modified 2026‑04‑20).
- I found no evidence that `navigator.standalone` has been removed in iOS 27. Its value is `true` in the Home‑Screen app in the measurements quoted above (Bug 323322 logs `standalone: true`).
- Adjacent gap: WebKit still does not implement the `application` value of `display-mode` ([Bug 314609](https://bugs.webkit.org/show_bug.cgi?id=314609), NEW, 2026‑10‑08).

---

## 10. Observed vs inferred

**Observed (read directly in a primary source):**

- Spec definitions of `vh`/`svh`/`lvh`/`dvh`, `env()`, fixed positioning, `visualViewport`, `interactive-widget`.
- Apple/WebKit statements: `black-translucent` deprecated and “Home Screen web apps does not support drawing arbitrary content below the status bar” (2026‑06‑16); `100vh`/`lvh` wrong in Safari with tabs on top + `viewport-fit=cover` (315945); `svh/dvh/lvh` shipped in 15.4 (141832); Safari’s `bottom: 0` deliberately above the floating toolbar (297779).
- Bug statuses and dates: 254868 NEW, 301172 NEW, 301994 REOPENED, 311569 NEW, 313800 NEW, 315945 NEW, 317153 FIXED, 218983 NEW, 322083 NEW, 322900 NEW, 323322 NEW, 217754 NEW, 240860 NEW, 332686 NEW.
- Project configuration (manifest, meta tags, `mobile.js`, `style.css`).
- Release dates: iOS 27.2.1 on 2026‑11‑09; Safari 27.0 on 2026‑09‑17.

**Inferred (my conclusion from the above, not stated by Apple):**

- That `svh` = `dvh` = `lvh` must hold in standalone because there is no retractable toolbar.
- That Safari and standalone share one engine and therefore any `<select>` difference would have to come from viewport geometry, not the control.
- That `documentElement.clientHeight` being short by the top inset (873 vs 932) is the substrate for the fixed‑element bugs.
- That the 254868 and 322900 measurements describe different configurations or different OS versions, since they contradict.

**Assumed (flagged, not verified):**

- That the project's exact combination (`display: standalone` + `black-translucent` + `viewport-fit=cover` + `interactive-widget=resizes-content`) behaves like the reporters' configurations. None of the reports I read measured this exact page.

---

## 11. Open / conflicting

| Item | State | What would settle it |
|---|---|---|
| `svh`/`visualViewport` short by the safe‑area insets in installed apps (254868) vs full height (322900) | **Conflicting.** 254868 NEW since 2023, last confirmed 2025‑04‑02; 322900 measures the opposite on iOS 27 (2026‑08‑29) | A measurement on iOS 27.2.1 with and without `black-translucent`, and without `interactive-widget`, posting all of `innerHeight`, `clientHeight`, `100svh/dvh/lvh`, `env()` and `visualViewport` |
| Whether `black-translucent` still produces edge‑to‑edge in standalone | **Conflicting.** Apple says the key is deprecated and the status bar is not drawable; bug reports show edge‑to‑edge working in 26.0 and 26.2 and a band in 26.1 / 26.5.2 / 27.2 | An Apple statement on `viewport-fit=cover` in standalone after the deprecation, or a fix landing in 301994 |
| `interactive-widget` support on iOS | **Conflicting.** WebKit has layout tests for `resizes-content` (Bugs 322305, 325812), but a reporter found both values behave like the default in standalone (322900), and [Bug 332686](https://bugs.webkit.org/show_bug.cgi?id=332686) (NEW, 2026‑11‑28) reports `resizes-content` sliding/jumping the page | A WebKit feature‑status entry or a passing WPT result for iOS |
| A standalone‑only `<select>` difference | **Not established.** No bug, no Apple statement | A reduced repro measured on device in both modes |
| A distinct “`100vh` jump on launch” | **Not established.** No bug with that shape | A measured timeline of `innerHeight`/`dvh` from icon tap to first paint |
| `<body>` scroll lock in standalone (153852 closed 2019; 240860 open 2026) | **Unclear whether the standalone case was ever fixed** | A current on‑device test of `body { overflow: hidden }` in an installed app |

---

## 12. Implication for the decision at hand

These are facts, not a proposed fix:

1. **The installed app is not the same viewport as Safari, and Apple says so in bug comments.** The difference is the status‑bar band and the absence of dynamic toolbar chrome, not a different renderer. Any layout that is validated only in a Safari tab has not been validated in the mode this project ships (`display: standalone`, `static/manifest.json:10`).
2. **`100dvh` in standalone currently equals the full physical screen** on the one iOS 27 measurement available ([Bug 322900](https://bugs.webkit.org/show_bug.cgi?id=322900)), so a full‑height layer without `env()` padding is obscured top and bottom. The project already pads the top bar (`style.css:8660`) but sets `html, body, #app` to `100dvh` (`style.css:8663,8670`) — those two facts together are consistent with the edge‑to‑edge design, and both depend on `env()` being reported correctly.
3. **`apple-mobile-web-app-status-bar-style: black-translucent` (`templates/index.html:8`) is the one declaration Apple has explicitly asked authors to remove** (2026‑06‑16). Whether removing it changes the standalone geometry is not established; the bug reports around 301994 show the status‑bar band behaving differently across 26.0, 26.1 and 26.2/27.2.
4. **The project's keyboard inset (`mobile.js:448-453`) reads `visualViewport`, the API with the largest set of open standalone‑only defects** (322900, 323322, 218983, 313800). `innerHeight` is not the failing term in those reports.
5. **The `interactive-widget=resizes-content` declaration (`templates/index.html:6`) has no confirmed effect on iOS**; the only recent WebKit bug on it (332686, 2026‑11‑28) reports that it misbehaves.
6. **A fixed `inset: 0` layer is spec‑pinned to the viewport, but iOS currently breaks that pin in three specific standalone states** — rotation (322083, iOS 27.2.1), after the first keyboard (322900), and on resume (323322). All three are open.

---

## 13. Source list (all read directly)

**Apple / WebKit primary**

1. WebKit Bug 315945 — Incorrect 100vh and -lvh when viewport-fit = cover. NEW, 2026‑05‑31 → 2026‑06‑07. https://bugs.webkit.org/show_bug.cgi?id=315945
2. WebKit Bug 254868 — Incorrect height values when viewport-fit=cover is set for installed web apps. NEW, 2023‑04‑01 → 2026‑06‑07. https://bugs.webkit.org/show_bug.cgi?id=254868
3. WebKit Bug 313800 — iOS standalone PWA: visualViewport shorter than screen by full status-bar delta. NEW, 2026‑04‑30 → 2026‑07‑10. https://bugs.webkit.org/show_bug.cgi?id=313800
4. WebKit Bug 317153 — REGRESSION (iOS 27.0): Status bar remains visible in fullscreen mode in Home Screen Web apps. RESOLVED FIXED 2026‑10‑09. https://bugs.webkit.org/show_bug.cgi?id=317153
5. WebKit Bug 301994 — REGRESSION (iOS 26.1): Status bar remains visible in fullscreen mode in Home Screen Web apps. REOPENED, 2025‑11‑04 → 2026‑11‑28. https://bugs.webkit.org/show_bug.cgi?id=301994
6. WebKit Bug 300445 — REGRESSION (iOS 26.1 beta): Web apps do not cover edge to edge. RESOLVED MOVED, 2025‑10‑09. https://bugs.webkit.org/show_bug.cgi?id=300445
7. WebKit Bug 322083 — Standalone PWA rotating portrait → landscape desyncs viewport size and breaks static fixed elements. NEW, 2026‑08‑18 → 2026‑11‑24. https://bugs.webkit.org/show_bug.cgi?id=322083
8. WebKit Bug 322900 — visualViewport.height is permanently ~68px shorter … standalone. NEW, 2026‑08‑29 → 2026‑09‑03. https://bugs.webkit.org/show_bug.cgi?id=322900
9. WebKit Bug 323322 — Standalone web app resumes with a phantom keyboard-sized visualViewport inset. NEW, 2026‑09‑03 → 2026‑11‑20. https://bugs.webkit.org/show_bug.cgi?id=323322
10. WebKit Bug 218983 — iOS: visualViewport.height unreliable in standalone PWA mode. NEW, 2020‑11‑16 → 2023‑07‑18. https://bugs.webkit.org/show_bug.cgi?id=218983
11. WebKit Bug 301172 — Fixed and sticky elements do not render in correct position while scrolling in PWA. NEW, 2025‑10‑21 → 2025‑11‑04. https://bugs.webkit.org/show_bug.cgi?id=301172
12. WebKit Bug 297779 — [ios26 Beta 7] Fixed elements move up and down when the scroll direction changes. RESOLVED MOVED, 2025‑08‑22 → 2026‑10‑01. https://bugs.webkit.org/show_bug.cgi?id=297779
13. WebKit Bug 311569 — White brief full-screen flash after cold start. NEW, 2026‑04‑06 → 2026‑04‑22. https://bugs.webkit.org/show_bug.cgi?id=311569
14. WebKit Bug 217754 — Safe-area-inset-bottom still set when keyboard appears. NEW, 2020‑10‑15 → 2026‑12‑06. https://bugs.webkit.org/show_bug.cgi?id=217754
15. WebKit Bug 240860 — `<body>` with overflow: hidden CSS is scrollable when the visual viewport is smaller than the layout viewport. NEW, last modified 2026‑11‑19. https://bugs.webkit.org/show_bug.cgi?id=240860
16. WebKit Bug 332686 — [interactive-widget] resizes-content: page slides, jumps, and resizes incorrectly when keyboard opens. NEW, 2026‑11‑28. https://bugs.webkit.org/show_bug.cgi?id=332686
17. WebKit Bug 314609 — Implement the `application` value of the `display-mode` media feature. NEW, 2026‑10‑08. https://bugs.webkit.org/show_bug.cgi?id=314609
18. WebKit Bug 141832 — Viewport height is taller than the visible part of the document. RESOLVED CONFIGURATION CHANGED; closing comments 2022‑04‑26 and 2025‑04‑23. https://bugs.webkit.org/show_bug.cgi?id=141832
19. WebKit Blog — Designing Websites for iPhone X. 2017‑09‑22, updated 2017‑10‑31. https://webkit.org/blog/7929/designing-websites-for-iphone-x/
20. WebKit Blog — WebKit Features for Safari 27.0. 2026‑09‑17. https://webkit.org/blog/18325/webkit-features-for-safari-27-0/
21. Apple — Configuring Web Applications (Safari Web Content Guide, archived). Updated 2016‑12‑12. https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/SafariWebContent/ConfiguringWebApplications/ConfiguringWebApplications.html
22. Apple — Supported Meta Tags (Safari HTML Reference, archived). Updated 2014‑07‑15. https://developer.apple.com/library/archive/documentation/AppleApplications/Reference/SafariHTMLRef/Articles/MetaTags.html
23. Apple — About the security content of iOS 27.2.1 and iPadOS 27.2.1. Released 2026‑11‑09. https://support.apple.com/en-us/149715

**Standards and MDN**

24. CSS Values and Units Level 4, §6.1.2.1 (large/small/dynamic viewport sizes). Editor's draft read 2026‑12‑09. https://drafts.csswg.org/css-values-4/#viewport-relative-lengths
25. CSS Environment Variables Level 1, §2.1 (safe area inset variables). Editor's draft dated 2026‑11‑03. https://drafts.csswg.org/css-env/#safe-area-insets
26. CSS Viewport Level 1, §3.1 and §3.4 (`interactive-widget`). Editor's draft dated 2026‑08‑29. https://drafts.csswg.org/css-viewport/
27. CSS Positioned Layout Level 3, §1 (fixed positioning). https://drafts.csswg.org/css-position-3/
28. CSSOM View (visual viewport, `pageTop`/`offsetTop`). https://drafts.csswg.org/cssom-view/
29. MDN — `env()`. Last modified 2026‑11‑10. https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/env
30. MDN — `appearance`. Last modified 2026‑10‑07. https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/appearance
31. MDN — `display-mode`. Last modified 2026‑04‑20. https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@media/display-mode

**Secondary (blogs/forum), used only to corroborate, never as the sole basis**

32. DEV — “Fixing the iOS standalone PWA keyboard bug that shrinks your viewport for good” (iOS 17/18), cited in Bug 323322. https://dev.to/cederhook/fixing-the-ios-standalone-pwa-keyboard-bug-that-shrinks-your-viewport-for-good-63d
33. Apple Developer Forums thread 694577 (2021, standalone viewport not restored after the keyboard), cited in Bug 323322. https://developer.apple.com/forums/thread/694577
