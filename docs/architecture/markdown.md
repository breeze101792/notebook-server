# Markdown rendering

## Overview

How a notebook note becomes the rendered page. Everything in this document
describes the client-side pipeline; the server stores note bodies as plain
text and never renders Markdown itself. Siblings: [frontend.md](frontend.md)
for the module inventory and boot sequence,
[hybrid-editing.md](hybrid-editing.md) for the WYSIWYG write-back contract.

The viewer renders with marked v12.0.2 in GFM mode and `breaks` off
(`viewer.js` `render()`):

```js
marked.parse(src, { gfm: true, breaks: false });
```

After marked returns HTML it is assigned to `#viewer-content.innerHTML`,
then the post-processing runs in order:

1. Every `h1`–`h6` gets a stable, deduplicated `id` (the heading pass in
   `viewer.js` `render()`; `slugify` is `viewer.js slugify()`). The outline
   tracks those ids, and `?file=…&heading=…` deep links scroll to them
   (`NB.app.parseDeepLink`, `NB.viewer.scrollToHeading`).
2. highlight.js highlights every `pre code` (`viewer.js` `render()`).
3. `NB.blocks.renderAll()` runs the six special block renderers (the call
   in `viewer.js` `render()`, registry at `static/js/blocks.js`).

The AI panel runs the same parser and the same block registry on every
assistant reply (`ai.js` `renderMarkdown` + `enrichBlocks`), so a fence the
model writes renders as it would in a note. A streaming reply rebuilds its
prose on every delta, so the block pass is debounced, skipped while a fence
is still open, and run immediately when the turn ends. The reply is model
output, so the pass asks for `renderAll(container, { untrusted: true })`,
which skips a descriptor marked `untrustedSafe: false` (today `wavedrom`,
whose parser evals unquoted keys); its fence stays a code block in the
panel.

Markdown is rendered **un-sanitized** for notes. The notes are the user's
own files, so there is no third-party content in that render path (the
module header comment in `viewer.js`). The one untrusted render path is the AI panel: an
assistant reply is model output and its marked HTML is sanitized with the
vendored DOMPurify 3.4.12 (`static/js/ai.js` `AI_SANITIZE_CONFIG`) before it
enters the panel. That config keeps headings, tables, task lists, code
fences, and the wikilink anchors and `data-*` attributes; it drops script,
styles, frames, forms, event handlers, and `javascript:` URLs. Without the
bundle the reply is shown as plain text (fail closed). Model-authored
```svg / ```dot output is sanitized after the renderer swaps it in
(`AI_SANITIZE_SVG_CONFIG`): the drawing and its `data-*` survive, SMIL
animation, CSS, `foreignObject`, and script do not.

Because `breaks` is off, a single newline does not start a new paragraph.
There is no emoji shortcode plugin, so `:smile:` stays literal text.

## Supported syntax

marked's GFM mode covers standard Markdown plus:

- Tables (with the preview-only table view in `static/js/table-view.js` and
  rectangular cell copy in `static/js/table-select.js`).
- Task lists (`- [ ]` / `- [x]`); Turndown emits them back as task items.
- Fenced and indented code blocks (highlighted; Copy button).
- Autolinks and raw HTML (authored raw HTML blocks round-trip in hybrid).
- Strikethrough.

Notebook-specific syntax:

- Wikilinks: `[[Target]]`, `[[Target|label]]`, `[[Target#Heading]]` — see
  [Wikilinks](#wikilinks).
- Todo markers: inline `{{TODO: text}}` / `{{DONE: text}}` — see
  [Todo markers](#todo-markers).
- List categories: a bullet-list item whose whole content is
  `- **-- Title --**` — see [List categories](#list-categories).
- Six special fenced blocks: `mermaid`, `wavedrom`, `math`/`katex`,
  `dot`/`graphviz`, `svg`, `html-live` — see
  [Special fenced blocks](#special-fenced-blocks).

`notebook.template/Syntax.md` is the live demo of all of this (standard,
proprietary and fenced syntax); the assistant prompt (`static/js/ai.js`) and
`agent.md` document the same set for writing agents.

Atx headings (`#` through `######`) become the outline and get anchor ids.
Setext headings (`===` / `---` underlines) also render, but the outline is
built from `<h1>`–`<h6>` elements, so they are anchored the same way.

## List spacing

List spacing is unified so that toggling a line between a paragraph and a
list, or between tight and loose, never changes the vertical rhythm. Two
separate mismatches caused visibly different spacing.

### Block margins: paragraph vs list, quote, code

A paragraph carries `.7em` top/bottom (`.markdown-body p`).
`<ul>`/`<ol>` had no margin rule, so they fell back to the browser default
`1em`; `blockquote` used `.8em`; `<pre>` also fell back to `1em`. The gap
around a line therefore changed the moment the line was toggled into any of
those blocks — the neighbours moved even though the line itself did not
grow. Giving lists, quotes, and code blocks `margin: .7em 0` (the
`.markdown-body ul/ol`, `blockquote`, and `pre` rules in `style.css`) puts
every block-level construct on the
same vertical grid, so a toolbar toggle (paragraph ↔ list / quote /
codeblock) never shifts the surrounding blocks.

The same audit covered every other block-level construct marked or raw
HTML can emit. They now all carry `.7em`:

- The six plugin cards (`.mermaid-container`, `.wavedrom-container`,
  `.katex-container`, `.viz-container`, `.htmlpreview-card`,
  `.svg-container`) and their five error boxes used `12px`, which sat
  off the rhythm.
- `figure`, `dl`, and `details` had no rule and fell back to the `1em`
  browser default.
- `table` had no margin at all.
- A `blockquote`'s content is wrapped in paragraphs, whose `.7em` margins
  leaked out and made a one-line quote ~2.2x the height of a paragraph.
  Collapsing the edge paragraphs (`.markdown-body blockquote > :first-child`
  / `:last-child`) fixes it and keeps a
  multi-paragraph quote's internal breaks, the same edge-collapse pattern
  used for list items.

The only block margins intentionally off `.7em` are the separator `hr`
(`1.5em`) and the headings (`1.4em` top, `.5em` bottom).

The AI assistant panel uses its own tighter scale (paragraph/list `.45em`).
Its `blockquote` used `.55em` and leaked its inner-paragraph margin the
same way; both are now `.45em` with edge-collapse (the `.ai-prose-span`
rules in `style.css`).

### Item shape: tight vs loose

A list item is one of two DOM shapes, and marked picks the shape from the
source alone:

- **Tight** — `<li>text</li>`. The text sits directly in the `<li>`.
- **Loose** — `<li><p>text</p></li>`. The content is wrapped in a `<p>`.

marked makes the list loose when any item in it is separated by a blank
line, and then every item in that list becomes loose. Without a rule, the
generic `p` margin gives each loose item 9.8px top and bottom while tight
items get none, so items in two otherwise-identical lists are spaced 30.8px
vs 21px apart.

The item rules collapse the `p` margin only at the item's own edges
(the `.markdown-body li > p` rules in `style.css`):

```css
.markdown-body li > p:first-child { margin-top: 0; }
.markdown-body li > p:last-child { margin-bottom: 0; }
.markdown-body li > ul, .markdown-body li > ol { margin-top: .15em; margin-bottom: 0; }
```

Both shapes then occupy the same height, and a nested list tucks under its
parent with a small gap rather than a paragraph-sized one.

Collapsing the edge margins rather than the whole `p` margin matters: a
**multi-paragraph item** (`<li><p>one</p><p>two</p></li>`) must keep the
break between its paragraphs. A blanket `.markdown-body li > p { margin: 0 }`
erased that break, collapsing the two paragraphs into one block. Because
`:first-child` / `:last-child` skip a middle paragraph, the internal break
survives.

The export stylesheet in `export.js` mirrors all of these rules
(`export.js` `exportCss()`) so a downloaded HTML or PDF note has the same
spacing as the on-screen render. Any change to the list or list-item rules
must be made in both places. The screen adds no per-item margin, and the
export deliberately does not either: an early version of the export gave
every `li` a `.15em` margin, which spaced exported items 23px apart on
screen's 21px grid.

The export also styles the **plugin cards**. The export renders the same
`.mermaid-container` / `.wavedrom-container` / `.katex-container` /
`.viz-container` / `.htmlpreview-card` / `.svg-container` elements and
their error boxes the
viewer does, but `exportCss` originally carried no rules for them, so a
diagram exported as bare content with no card. The export now mirrors the
container chrome (border, panel background, padding, and the `.7em` rhythm),
using `panelBg` / `warn` entries in its light/dark palette. A test asserts
the card rules are present in the exported blob. It also mirrors the
rendered-figure tokens and the `.nb-figure-viewport` sizing model below;
the print-only page cap lives in `printRules()`, never in the shared
screen CSS.

## Rendered-block sizing

Mermaid, WaveDrom, Graphviz, and inline SVG share one sizing model in
`static/js/blocks.js`: the renderers hand their SVG to
`NB.blocks.prepareSvg()`, which wraps it in a `.nb-figure-viewport` and
records a unitless natural-size factor. The reference is the prose font at
the card — `1rem` on desktop, `calc(16px * var(--font-scale))` on the
phone (`--nb-ref-size`) — so a diagram keeps its medium size and follows
the 0.9 / 1.15 / 1.3 text setting. Library diagrams store their natural
pixel width/height divided by 14; Graphviz converts its `pt` width/height
to CSS px first; an inline SVG's explicit physical `width` / `height`
wins. A viewBox-only or percentage-dimension SVG is font-sized at its
viewBox dimensions — the viewBox is the design size, not permission to
stretch the drawing's internal text to the reading column. Unknown sizes
stay on the safe intrinsic-CSS fallback.

The layout scale is measured at layout time from the card's content width
and, on library diagrams in the note, from the diagram's own rendered label
size. The nearest scrolling host is found by shape: `#viewer-scroll` for a
note, `.ai-chat-log` for an AI reply.

**Note host (`#viewer-scroll`).** Width is the only cap and there is no
height shrink, so a tall diagram keeps its width-fitted size and the note
page scrolls. The card grows; `#viewer-scroll` is the only scroller. There
is no nested diagram scroller, no bounded wrapper height, and no
scroll-specific focus/tab/ARIA state. `data-nb-mode` is `normal` when the
fitted height is at most 70% of the host height and `tall` otherwise; the
label is informational and no longer changes the scale.

- **Width fit** — `widthScale = min(1, contentW / naturalW)`. A diagram
  wider than the card is scaled down to the card; it is never wider than
  the page.
- **Font floor (mermaid, Graphviz, WaveDrom only)** — after that width fit
  the rendered label size is compared with the card's prose size (`refPx`).
  When the labels render smaller than the prose, the scale is raised to
  `fontTarget = refPx / labelPxAtScale1`, capped by `contentW / naturalW`.
  So a diagram grows until its labels match the prose font or the card hits
  page width, whichever comes first. The final scale is
  `min(contentW / naturalW, max(1, fontTarget))`. A diagram whose labels
  are already at or above the prose size is not upscaled, and a diagram
  already at page width cannot grow. Inline ` ```svg ` is excluded: its
  viewBox stays the authored design size.

Label size measurement is scale-independent and transform-safe: for every
visible leaf text element inside the SVG (the element that directly owns a
non-whitespace text node, so a `<tspan>` or a mermaid `foreignObject`
`.nodeLabel` counts once and wrapper `div`s do not), take
`getComputedStyle(el).fontSize` multiplied by the user-to-CSS-px scale of
`el.getScreenCTM()` (HTML elements inside a `foreignObject` have no CTM, so
they use the nearest SVG viewport's rendered width / viewBox width), divided
by the SVG's current fitted scale, and use the median. The sample is capped
at 200 elements. Elements with no client rects
(`<defs>`, `display:none`), a zero/non-finite size, or `font-size: 0` are
skipped. When nothing is measurable (no text, jsdom, detached SVG, text
drawn as outlines) the floor is off (`fontTarget = 1`) and only the width
fit applies. The measurement is not cached across layout passes.

**AI chat host (`.ai-chat-log`).** Model output stays height-capped: the
old three-mode matrix applies unchanged (`normal`, `tall` up to three
viewports, `fit` above that scaled down to 70% of the host height, never
upscaled). No font floor there.

`#viewer-scroll` and `.ai-chat-log` carry `scrollbar-gutter: stable`, so a
taller card that makes the scrollbar appear does not change the card width
and re-trigger the fit in a loop.

The card itself stays at the reading measure; `width: fit-content` is not
used because it collapses a viewBox-only SVG or live HTML. The
`.nb-figure-viewport` wrapper only sizes and centres the SVG; it never
sets a height cap or `overflow`. Layout recomputes after each render and
on window resize, a guarded `ResizeObserver` on each figure host (the
viewer and the AI chat log: sidebar/outline/panel drags and split-pane
changes), font-size changes, the phone/desktop flip, and a `<details>`
open. The HTML export and PDF print use the natural size only (the exported
CSS width is `--nb-w × --nb-ref-size`, capped by `max-width: 100%`, and
print adds its 180mm page cap), so the font floor is an on-screen behavior
and the lightbox Preview opens at the natural size. The exported HTML carries the
same wrapper and tokens (its body prose is 16px, so that is its
reference); on screen a tall figure grows the exported page, and in print
a 180mm page cap scales the whole figure to fit. KaTeX fits a wide
equation by reducing the display font-size (`katex.js` `fitOne`), so it
never scrolls or clips; live HTML keeps its content-height iframe and
sandbox, with only a print-time one-page cap.

### Implementation contract (`blocks.js`)

- `LIBRARY_MODS = ["mermaid", "viz", "wavedrom"]` — the only mods eligible
  for the font floor (`svg` is excluded).
- `NOTE_HOST_ID = "viewer-scroll"`; `isNoteHost(host)` is true for
  `host.id === NOTE_HOST_ID` or any host inside `#viewer-scroll`
  (`host.closest("#viewer-scroll")`).
- `elementUserScale(el)` → CSS px per user unit: `Math.hypot(ctm.a, ctm.b)`
  from `getScreenCTM()`, or the nearest SVG viewport's
  `rect.width / viewBox.w` for HTML inside a `foreignObject`.
- `measureLabelPx(svg)` → median rendered CSS px, 0 when unmeasurable.
  Collects the elements that own a direct non-whitespace text node
  (`ownsText`), samples every `ceil(n / LABEL_SAMPLE_MAX)`-th
  (`LABEL_SAMPLE_MAX = 200`, so measurement work is bounded), keeps one
  with `getClientRects().length > 0` and a finite
  `getComputedStyle(el).fontSize > 0`, and records
  `fontSize * elementUserScale(el)`.
- `fontTarget(svg, naturalW, refPx, metrics)` → `refPx / labelPxAtScale1`,
  or 1 when the label size cannot be established. `labelPxAtScale1` is
  `measureLabelPx(svg) / currentScale`, where
  `currentScale = svg.getBoundingClientRect().width / natural.w` (skip when
  not `> 0`); the seam `metrics.labelPx` supplies it directly.
- `planFigure(naturalW, naturalH, { contentW, viewportH, capHeight, fontTarget })`:
  - `capHeight` true (AI host): the existing width/height matrix, plus the
    existing `normal` / `tall` / `fit` mode.
  - `capHeight` false (note host):
    `scale = Math.min(contentW / naturalW, Math.max(1, fontTarget || 1))`;
    `height = naturalH * scale`; mode `height <= viewportH ? "normal" : "tall"`
    (`viewportH <= 0` reports `normal`).
  - Invalid inputs keep returning `{ mode: "fallback", scale: 1, width: 0,
    height: 0 }`.
- `layoutFigure(card, metrics)` test seam:
  `{ contentW, ref, viewportH, remPx, emPx, labelPx, host, capHeight }`.
  `metrics.labelPx` (scale-1 label px) replaces the DOM measurement;
  `metrics.host` / `metrics.capHeight` pin the host choice. `layoutAll`
  passes `host` and `capHeight: !isNoteHost(host)`; `viewportH` stays for
  the mode label and the AI cap. `measureViewportH`, `VIEWPORT_RATIO`,
  `TALL_MAX_VIEWS` stay for the AI host.
- `style.css`: add `scrollbar-gutter: stable` to `#viewer-scroll` and
  `.ai-chat-log`; update the sizing comments at `:4726-4760` and `:10278`
  (width no longer only shrinks in a note).
- Tests: `tests/dom/test_dom.js` pure `planFigure` cases (no height shrink,
  font floor upscale, width cap, `capHeight` keeps `fit`) plus
  `layoutFigure` with `metrics.labelPx` and the two CSS gutter rules;
  `tests/browser/test_figure_sizing_browser.js` real Chromium cases
  (small-label synthetic mermaid card upscales to prose capped at width;
  tall note diagram is not shrunk; AI chat host still caps; the two hosts
  reserve the scrollbar gutter; `notebook/Syntax.md` 420px regression
  unchanged).

### No inner scrollbars

Code blocks and rendered-block error source panes wrap long lines:
`white-space: pre-wrap; overflow-wrap: anywhere; overflow-x: clip`. The
app rule `.markdown-body pre code.hljs` / `.ai-prose-span pre code.hljs`
overrides the vendored highlight.js `pre code.hljs { overflow-x: auto }`.
The desktop and phone rules both wrap; the hybrid Firefox caret override
still drops any remaining inner scroller. Diagram cards already grow with
the page. KaTeX display math is centred with no `overflow-x`; its
`fitOne`/`fitAll` hooks reset to the inherited prose size, then shrink
the display font-size in at most two passes until `.katex` fits the card
content width. The shared relayout pass calls `fitAll` even for notes with
no SVG figures, so resize, font-size, sidebar, and `<details>` changes
recompute. Tables and the lightbox keep their own scrolling; live HTML's
authored overflow is untouched. The exported HTML mirrors the wrap and
fit CSS and embeds a small inline `__nbFitMath` script for the downloaded
page and the Paged.js/PDF iframe.

The same tight/loose mismatch existed in a second place: the AI assistant
panel renders its replies through the same marked pipeline under
`.ai-prose-span` (the `.ai-prose-span` block in `style.css`). Its paragraph margin made loose
items taller than tight ones. It now uses the same edge-collapse rule.

## Special fenced blocks

Six fence languages render specially rather than as highlighted source.
Each is a fixed vendored version, so only syntax that version supports
works. The renderers are modules that register a descriptor with
`NB.blocks` (`register()` in `static/js/blocks.js`). Registration order
is render order.

### `mermaid` — Mermaid 12.3

Flowcharts, sequence diagrams, class diagrams, state diagrams, ER diagrams,
gantt charts, and the other Mermaid diagram types.

````markdown
```mermaid
flowchart LR
  boot --> parse
  parse --> render
```
````

Mermaid is initialized with `securityLevel: "strict"` and
`startOnLoad: false` (`mermaid.js` `ensureInitialized()`).
Strict mode disables interactive click and link directives, so a click on
a diagram node cannot navigate. Click a rendered SVG to open the
full-size lightbox (`mermaid.js` `renderOne()`). A syntax error replaces the block
with an in-place `.mermaid-error` box and raises a toast
(`mermaid.js` `renderOne()`). Rendering is asynchronous; the original fence stays in
the note, and the rendered container keeps the source in a dataset for the
hybrid round-trip (`mermaid.js` `renderOne()`). The ~5.3 MB bundle is fetched on
demand, only when a note contains a mermaid block (`mermaid.js` `ensureInitialized()`
lazy-load gate).

### `wavedrom` — WaveDrom 3.3

Digital timing and waveform diagrams. The body is WaveDrom JSON.

````markdown
```wavedrom
{signal: [
  {name: 'clk', wave: 'p.....'},
  {name: 'dat', wave: 'x.345x', data: ['head', 'body', 'tail']}
]}
```
````

The parser tries strict `JSON.parse` first and falls back to a lenient
`eval` so unquoted (JS-style) keys are accepted, matching the official
WaveDrom editor (`wavedrom.js` `parseSource()`). Malformed blocks fall back to an inline
`.wavedrom-error` box plus a toast (`wavedrom.js` `renderOne()`). Click a rendered
waveform to open the lightbox (`wavedrom.js` `renderOne()`).

### `math` / `katex` — KaTeX 0.16

Display-mode LaTeX. `math` and `katex` are aliases; the hybrid round-trip
always writes the fence back as `math` (the descriptor's `fence: "math"`
in `katex.js`).

````markdown
```math
\int_0^\infty e^{-x^2}\,dx = \frac{\sqrt{\pi}}{2}
```
````

Only KaTeX-supported LaTeX commands work. There are no full TeX macros.
`displayMode: true` and `throwOnError: false` (`katex.js` `renderOne()`); a bad
expression renders the raw source in place rather than throwing. A wide
equation is centred and fitted by reducing the display font-size; it has
no horizontal scrollbar. The exported document embeds the same fit step.

### `dot` / `graphviz` — Graphviz 2.40.1

Graphviz diagrams, rendered by Viz.js 2.1.2 compiled to WASM. The two
vendor bundles are `viz.js` and `viz.full.js`. Both fences are aliases;
the round-trip writes `dot` (the descriptor's `fence: "dot"` in `viz.js`).

````markdown
```dot
digraph G {
  rankdir=LR;
  a -> b -> c;
}
```
````

This is an old Graphviz. Avoid syntax newer than 2.40. The ~2 MB WASM
bundles load on demand (`viz.js` `renderOne()` lazy-load gate). Click a rendered graph to open the
lightbox.

### `html-live`

A sandboxed iframe that runs the markup. Plain `html` (without `-live`)
still shows highlighted source (the `htmlpreview.js` module header).

````markdown
```html-live
<!-- height: 480 -->
<button onclick="this.textContent='clicked'">Click me</button>
```
````

An optional comment line `<!-- height: 480 -->` sets a minimum height
(`parseHeight` in `htmlpreview.js`). The parser scans the whole block,
so the hint may sit anywhere. The frame still grows to fit taller
content; the hint is a floor, not a fixed size. It accepts `height: N` or
`height=N`, optionally prefixed by `//`, `<!--`, or `#`.

### `svg`

An inline SVG, kept in the note as source. No image file is involved, so
there is nothing to copy, move, or lose. The block is parsed as XML
rather than HTML: malformed markup falls back to an inline `.svg-error`
box that keeps the source visible (`svg.js`). A well-formed block is
sanitized — `<script>`, `<foreignObject>`, every `on*` attribute, and any
`href` / `xlink:href` that is not a fragment (`#id`) or a `data:` URI are
removed — and inlined into a `.svg-container`. A viewBox-only SVG (or one
with a percentage dimension) is font-sized at its viewBox dimensions: it
keeps the drawing's internal text legible and scales with the prose font,
rather than stretching to the card. An explicit physical `width` /
`height` from the author wins; CSS units are converted to px, then the
shared width/height matrix may fit or shrink it. Clicking the
card opens it in the shared lightbox (`static/js/lightbox.js`) with zoom,
fit, and Escape-to-close, exactly like the other diagram renderers. The
original source stays in `dataset.svgSource` for the hybrid round-trip.

````markdown
```svg
<svg viewBox="0 0 120 40" xmlns="http://www.w3.org/2000/svg">
  <rect x="1" y="1" width="118" height="38" rx="6"
    fill="none" stroke="currentColor"/>
  <text x="60" y="25" text-anchor="middle"
    fill="currentColor">inline SVG</text>
</svg>
```
````

## `html-live` sandbox

The iframe is built with `sandbox="allow-scripts"` and deliberately
**without** `allow-same-origin` (`buildFrame` in `htmlpreview.js`).
Scripts run, but the document gets an opaque origin. The following are blocked:

- Cookies.
- `localStorage` and `sessionStorage` (an opaque origin throws).
- The parent page's DOM.
- The notebook API (`/api/*`).
- Same-origin `fetch`.
- Form submission.
- `window.open` and popups.
- File downloads.
- `alert`, `confirm`, and `prompt`.
- Top-level navigation.

External `fetch` is subject to CORS. Use `html-live` only for
self-contained, offline demos. This list must stay in sync with the
assistant's system prompt (`ai.js` `systemPrompt()`) and the `/agent.md`
guide (its `html-live` section);
`TestAgentGuide.test_serves_markdown_with_key_sections`
(`tests/test_app.py`) asserts the restrictions appear on `/agent.md`.

## Wikilinks

Obsidian-style `[[Target]]` links are tokenized by a marked inline
extension registered once at module load (`registerWikilinkExtension` in
`static/js/viewer.js`). The resolver is `resolveNoteTarget` in
`viewer.js`, mirrored by `_normalise_link` in `app.py`:

- The target is a path to a note. A leading `/` means the notebook root
  (`[[/notes/b]]`); anything else is relative to the current note's
  folder (`[[b]]`, `[[./b]]`, `[[../sub/b]]`).
- The `.md` extension is optional, and `.` / `..` segments are
  normalized. A target that climbs above the notebook root never
  resolves.
- A bare name never searches the notebook: `[[b]]` in `notes/a.md` is
  `notes/b.md` only, even when `other/b.md` exists. Name the other note
  with a path (`[[/other/b]]`).
- `[[Target#anchor]]` deep-links to the heading with that slug.
- `[[Target|label]]` sets the link text, and the graph edge points at
  `Target`.

An unresolvable target renders as plain text, never a dead link (the
gate in the wikilink extension's tokenizer, in `viewer.js`). Clicking a
resolved wikilink opens the target in place through the SPA; there is no
page reload, and the back button restores the source note and scroll
position (the content click handler and its `pushNav` branch in
`viewer.js`).

## Todo markers

A todo is an inline marker anywhere in ordinary inline text:
`{{TODO: text}}` or `{{DONE: text}}` (grammar, escapes and the shared line
scanner: [`todo-markers.md`](todo-markers.md) §0–§1).

Rendering is one marked **inline** extension registered once at load in
`viewer.js` next to the wikilink extension. It tokenizes `{{TODO: …}}` /
`{{DONE: …}}` and emits
`<span class="nb-todo" data-nb-todo-state="todo|done">text</span>` with the text
HTML-escaped. Because it lives on the shared `window.marked`, viewer preview,
hybrid editing, HTML/PDF export and AI replies all render it; marked itself
protects inline code spans, raw HTML tags, link destinations and image alt
text. There is no source preprocessor and no block token.

In hybrid editing the span is an app-owned inline editable element: the
raw-HTML/chrome classifiers skip it (`markRawHtmlBlocks`,
`isAuthoredRawElement`, `chromeNodeKind`, `canonicalSubtree`,
`stripHybridChrome`), and a Turndown rule writes it back as the inline marker
(escapes `\`, `}` and `|`; empty text drops the span). `escapeRawHtmlEntities`
copies marker ranges verbatim so tag-like item text is not rewritten into
entities on save. The hybrid edit bar's **TODO** button (and right-click
`Inline ▸ Todo`, and the source edit bar's `todo` action) creates, wraps or
removes a marker; see [todo-markers.md](todo-markers.md) §5. `.nb-todo` inline
styles live in `style.css` and are mirrored in `export.js` `exportCss`.

## Hybrid editing and the write-back contract

Hybrid (WYSIWYG) mode edits the rendered DOM in place. On save it converts
the DOM back to Markdown with Turndown plus the GFM plugin
(`ensureTurndown` in `static/js/hybrid.js`). A wikilink added to the DOM round-trips through a
custom Turndown rule so it is written back as `[[Target]]`
(the wikilink Turndown rules in `hybrid.js`, resolved and unresolved
forms).

Turndown strips unknown markup to text. That would destroy rendered
diagrams, so `NB.blocks.restoreForMarkdown()` runs first on a cloned DOM
(from `prepareTurndownClone` in `hybrid.js`). It replaces every rendered
container and error box with a fenced block holding the original
source, using each descriptor's `fence` language
(`blocks.js` `restoreForMarkdown()`). This is the data-loss-critical step: it is why a new
renderer must register with `NB.blocks` and expose its source, either as
a dataset key on the container or as a `.sourceClass` child inside the
error box.

The registry also owns the hybrid click-to-edit type table
(`blocks.js` `pluginTypes()`), so a registered renderer is automatically
click-to-editable and round-trippable.

The full construct-by-construct contract — every syntax construct at
every caret position, the invariants, and the open questions — is
[hybrid-editing.md](hybrid-editing.md). Three rules from it matter here:

- A save that changes nothing writes nothing. Entering hybrid mode and
  saving without typing issues no `POST /api/file` at all: the saved form
  of the entered DOM is captured at `enter()` and compared before every
  write, in `save`, `onClose`, `commitForTabSwitch`,
  `flushAutosave`, and `exit(true)` (`isNoOpMarkdown`, in `hybrid.js`).
  This matters because a whole-DOM serialization canonicalizes some
  constructs (a trailing blank line, a `*` bullet to `-`); regenerating
  them on an untouched note would silently rewrite the file.
- Two constructs cannot survive a plain Turndown pass and are carried
  through on a clone instead, then restored: an **empty heading**
  (`###` with no text) keeps its marker; an **empty list item** (`-` or
  `1.` with nothing after it) keeps its marker. A **whitespace-only
  inline code run** (`` ### `   ` ``) is preserved by swapping each space
  for a NUL-prefixed sentinel before Turndown runs (its
  `collapseWhitespace` deletes whitespace-only text nodes before any
  rule) and restoring it after. A NUL-prefixed token is used rather than a
  private-use character because private-use characters occur in real
  notes.
- Tables are always emitted as GFM, never as raw `<table>`:
  `normalizeTablesForGfm` (in `hybrid.js`) rebuilds every table in
  the clone into the exact shape Turndown's GFM rule accepts (an
  all-`<th>` first row inside a leading `<thead>`), keeping inline markup
  intact, folding a `<caption>` into a paragraph, dropping `<colgroup>`,
  and removing a row-less table. Without it, a raw `<table>` from the
  source whose first row is not a heading row is kept verbatim as HTML.
  A `|` inside a cell is escaped as `\|`; an unescaped pipe changes the
  row's column count on the next render (Q20 in
  [hybrid-editing.md](hybrid-editing.md)).
- **The saved render equals the view (I10).** The app compares its render of the
  written bytes against the live DOM after every write, and on an explicit save
  or exit even when nothing was written. On a mismatch with no keystroke since
  the capture, the surface is rebuilt from the file, the undo history is reset,
  and the user is told; a mismatch with newer keystrokes is deferred so nothing
  typed is lost. Authored inline and nested raw HTML is re-emitted as HTML
  rather than unwrapped, and editor chrome is stripped on a clone before the
  write. [hybrid-editing.md](hybrid-editing.md) §5.7 owns the rule.

## Adding or changing a renderer

A renderer module registers a descriptor with `NB.blocks.register()` at
load (`blocks.js` `register()`). The descriptor names the module, the claimed fence
languages, the round-trip fence, the selector, the container class, and
the dataset key or source class.

Adding or changing a renderer touches five places that a test keeps in
sync:

1. The module file itself, loaded by `templates/index.html`.
2. `static/sw.js` `PRECACHE`, so the service worker caches it.
3. The assistant's system prompt in `static/js/ai.js`
   (`ai.js` `systemPrompt()`).
4. The `/agent.md` guide (its fenced-languages section).
5. The starter demo `notebook.template/Syntax.md` (a live example of the
   fence plus its section).

The registry-completeness guard (the `== blocks registry ==` block in
`tests/dom/test_dom.js`)
asserts every registered module appears in the first two and every fence
is documented in `ai.js`, `agent.md`, and `notebook.template/Syntax.md`.
The same guard and the docs-sync block check the proprietary inline
syntax tokens (`[[Target]]`, `{{TODO: text}}`, `{{DONE: text}}`,
`**-- Title --**`, `- [ ]`) across `ai.js`, `agent.md`,
`notebook.template/Syntax.md` and this document.
`TestAgentGuide.test_serves_markdown_with_key_sections`
(`tests/test_app.py`) asserts the fence languages, the fixed
versions, the `html-live` restrictions and the proprietary inline tokens
appear on `/agent.md`.
Whenever a fence name, a vendored version, a sandbox restriction, or an
inline syntax rule changes, update `ai.js`, `agent.md`,
`notebook.template/Syntax.md` and this document in the same change or the
suite fails.

## List categories

A bullet-list item whose whole content is one bold `**-- Title --**` run is a
**category**: a section title inside the list, not a task. It heads the following
sibling items at that level until the next category. The syntax is standard Markdown
(the notes' existing convention), so existing notes work with no migration and other
renderers show bold text; no colour or metadata is stored (phase 1 has no colour). The
legacy checkbox form `- [ ] **-- Title --**` is recognised and its checkbox is removed
on canonical save. Ordered lists and plain lists/tasks/links/wikilinks are unchanged.
The full contract is [`list-categories.md`](list-categories.md); the UI spec is
[`../ui/list-categories.md`](../ui/list-categories.md). The shared pass is
`NB.listCategories` in `static/js/list-categories.js`.