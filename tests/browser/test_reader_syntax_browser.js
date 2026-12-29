/* Real-browser style audit of every Markdown construct the note viewer
 * renders -- the reader-prose counterpart to the chrome typography audit.
 *
 * docs/ui/reader.md owns #viewer-scroll, #viewer-content, .markdown-body and
 * every prose element rendered into it; docs/architecture/markdown.md owns
 * the supported syntax list and the six special fenced blocks. This suite
 * seeds one fixture note holding one block per construct, each with a unique
 * SYN-* marker so a measurement can never land on the wrong element, opens it
 * in the real app at 1280x800 and --font-scale 1, and asserts:
 *
 *   SPEC        the values reader.md §2.2 (element table + prose), §2.3,
 *               §2.4, §3, AC1, AC4, AC8 and AC9 state, at 0.3 px tolerance.
 *               The heading ramp (h1 26.6, h2 21, h3 17.5, h4 14.7, h5 13.3,
 *               h6 12.6 px), the 1.25 line, weight 650, the 1.4em/.5em
 *               margins and the 1 px h1-only bottom rule are pinned; the
 *               heading level badge must be hidden in read mode. These are
 *               the checks that would have caught the shipped h2
 *               border-bottom regression:
 *                 h1: 1 px bottom rule
 *                 h2: no bottom rule
 *                 h2: no bottom padding
 *                 h3..h6: no bottom rule
 *
 *   SNAPSHOT    the computed-style set below, per syntax, compared against
 *               reader-syntax-baseline.json. It samples the element AND its
 *               ::before / ::after (content, display, visibility, bottom
 *               border), so a rule that paints through a pseudo-element
 *               cannot slip through. A property that appears, vanishes or
 *               changes value fails with the syntax, the selector, the
 *               property, the expected value and the actual one. The
 *               baseline is only ever written by `--update`, and only from a
 *               complete capture.
 *
 *   LAYOUT      #viewer-content is display:block and never scrolls (AC1),
 *               #viewer-scroll does, h1 sits 16 px below the scroller top
 *               (AC4), and three real gaps prove margin collapsing still
 *               happens (p->h2, h2->p, table/hr/paragraph).
 *
 *   SCALE 1.3   a second pass at --font-scale 1.3 asserts the doc's @1.3
 *               column for a handful of rows (h1 34.58, h2 27.3, p 18.2,
 *               nested list 2.73, quote padding 3.64, list indent 29.12,
 *               hr 27.3, inline code 16.38) and that the task box stays at
 *               the UA 13.33 px. Only the 1.0 pass is snapshotted.
 *
 * Every check name starts with the syntax it covers. The run ends with a
 * per-syntax PASS/FAIL table plus the global (non-syntax) counts.
 *
 * UA-dependent values: the only ones in the suite are the 13.33 px
 * form-control default (four checks: the unchecked box at 1.0 and 1.3, the
 * checked box, and the checked box's accent face) and 2-dp LayoutUnit
 * rounding on em lengths (tolerance 0.3 px absorbs it). A Chromium bump can
 * change those without any app change; everything else is specified CSS.
 *
 * Skipped by construction:
 *   - phone rules (§7.2): the viewport stays 1280, so the single mode query
 *     never matches.
 *   - the five error boxes (mermaid/wavedrom/dot/katex/svg): they need a
 *     deliberately malformed fence plus a toast and belong to
 *     test_figure_sizing_browser.js.
 *   - the lightbox, the table-view and list-drag controls, the copy
 *     affordances and the hybrid-mode chrome: interaction or hover-only
 *     surfaces, covered by the table/list-editor and hybrid suites.
 *   - library-generated SVG internals and the html-live frame interior
 *     (cross-origin sandbox): the card is measured, the inside is not.
 *   - footnote `[^1]`: not supported (GFM without the extension, reader.md
 *     §3), so there is no element to measure.
 *   - raw inline HTML beyond `mark`/`kbd`/`abbr`/`u`/`sub`/`sup` (reader.md
 *     §3 documents them as browser defaults); the raw HTML block is covered.
 *   - `$$...$$`: the app has display math only, as a ```math fence
 *     (content-blocks.md P5). It renders as literal paragraph text; the suite
 *     pins that instead of pretending it is math.
 *
 * Run:  node tests/browser/test_reader_syntax_browser.js
 *       node tests/browser/test_reader_syntax_browser.js --update
 * Env:  PORT (default 5077), CHROMIUM_PATH.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const playwright = require("playwright");

const PROJ = path.resolve(__dirname, "..", "..");
const PY = path.join(PROJ, ".venv_" + os.hostname(), "bin", "python");
const PORT = Number(process.env.PORT || 5077);
const BASE = "http://127.0.0.1:" + PORT;
const { findChromium } = require("./chromium");
const CHROMIUM_PATH = process.env.CHROMIUM_PATH || findChromium();
const VIEW = { width: 1280, height: 800 };
const BASELINE_FILE = path.join(__dirname, "reader-syntax-baseline.json");
const UPDATE = process.argv.includes("--update");
const TOLERANCE = 0.3;
const GAP_TOLERANCE = 1;

/* Colours below are the dark-theme token values the fixture selects; the
 * baseline records what ships, the SPEC asserts only values reader.md names. */
const BORDER = "rgb(56, 58, 69)";        /* --border #383a45 */
const MUTED = "rgb(151, 153, 164)";      /* --text-muted #9799a4 */
const ACCENT = "rgb(124, 156, 255)";     /* --accent #7c9cff */
const CODE_BG = "rgb(20, 21, 26)";       /* --code-bg #14151a */
const PANEL_BG = "rgb(34, 35, 42)";      /* --bg-panel #22232a */
const MONO = "SFMono-Regular, Menlo, Consolas, monospace";
const HLJS_KEYWORD = "rgb(255, 123, 114)";
const HLJS_STRING = "rgb(165, 214, 255)";

/* ---- fixture ------------------------------------------------------- */

const IMAGE_URI = "data:image/svg+xml;base64," +
  "PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI0MCIg" +
  "aGVpZ2h0PSIyMCI+PHJlY3Qgd2lkdGg9IjQwIiBoZWlnaHQ9IjIwIiBmaWxsPSIjODg4Ii8+PC9zdmc+";

const BODY = [
  "# ATX H1 SYN-H1",
  "",
  "Paragraph SYN-P with **bold SYN-STRONG** and *italic SYN-EM* and " +
    "~~struck SYN-DEL~~ and `inline SYN-INLINE-CODE` and a " +
    "[link SYN-LINK](https://example.com/syn-link) and an autolink " +
    "<https://example.com/syn-autolink> and a wikilink " +
    "[[notes/target|wikilink SYN-WIKILINK]].",
  "",
  "> Quote SYN-QUOTE-1LINE line.",
  "",
  "Two-paragraph quote follows SYN-QUOTE-LEAD.",
  "",
  "> Quote first paragraph SYN-QUOTE-P1",
  ">",
  "> Quote second paragraph SYN-QUOTE-P2",
  "",
  "Quoted heading follows SYN-QUOTE-H-LEAD.",
  "",
  "> ### Quoted heading SYN-QUOTE-H3",
  ">",
  "> Quote heading body.",
  "",
  "- tight one SYN-UL-TIGHT",
  "- tight two",
  "",
  "Loose list follows SYN-LOOSE-LEAD.",
  "",
  "- loose one SYN-UL-LOOSE",
  "",
  "- loose two",
  "",
  "1. first SYN-OL",
  "2. second",
  "",
  "- parent SYN-NEST-PARENT",
  "  - child SYN-NEST-CHILD",
  "",
  "Task list follows SYN-TASK-LEAD.",
  "",
  "- [ ] todo SYN-TASK-UNCHECKED",
  "- [x] done SYN-TASK-CHECKED",
  "",
  "List category follows SYN-CATEGORY-LEAD.",
  "",
  "- **-- Bug SYN-CATEGORY --**",
  "- section item SYN-CATEGORY-ITEM",
  "",
  "Two-paragraph item follows SYN-LI-2P-LEAD.",
  "",
  "- one SYN-LI-2P1",
  "",
  "  two SYN-LI-2P2",
  "",
  "Heading in list follows SYN-LIST-H-LEAD.",
  "",
  "- item text SYN-LIST-H-ITEM",
  "",
  "  ### Listed heading SYN-LIST-H3",
  "",
  "Before H2 SYN-BEFORE-H2",
  "",
  "## H2 SYN-H2",
  "",
  "After H2 SYN-AFTER-H2",
  "",
  "### H3 SYN-H3",
  "",
  "#### H4 SYN-H4",
  "",
  "##### H5 SYN-H5",
  "",
  "###### H6 SYN-H6",
  "",
  "```js",
  'const fenced = "SYN-FENCE";',
  "```",
  "",
  "    indented SYN-INDENT",
  "",
  "| Left SYN-TABLE | Right | Center |",
  "| :--- | ---: | :---: |",
  "| a SYN-TD | b | c |",
  "",
  "---",
  "",
  "![alt SYN-IMAGE](" + IMAGE_URI + ")",
  "",
  "Setext H1 SYN-SETEXT-H1",
  "=======================",
  "",
  "Setext H2 SYN-SETEXT-H2",
  "-----------------------",
  "",
  "$$SYN-DOLLAR-MATH$$",
  "",
  "```mermaid",
  "graph TD; A-->B;",
  "```",
  "",
  "```wavedrom",
  "{signal: [{name: 'clk', wave: 'p.....'}]}",
  "```",
  "",
  "```dot",
  "digraph G { rankdir=LR; a -> b; }",
  "```",
  "",
  "```math",
  "\\int_0^1 x\\,dx",
  "```",
  "",
  "```html-live",
  "<div>SYN-HTML-LIVE</div>",
  "```",
  "",
  "```svg",
  '<svg viewBox="0 0 120 40" xmlns="http://www.w3.org/2000/svg">',
  '  <rect x="1" y="1" width="118" height="38" rx="6" fill="none" stroke="currentColor"/>',
  "</svg>",
  "```",
  "",
  '<p class="syn-raw">Raw HTML SYN-RAW-HTML paragraph.</p>',
  "",
  "<dl>",
  "<dt>Term SYN-DT</dt>",
  "<dd>Definition SYN-DD</dd>",
  "</dl>",
  "",
  "<details>",
  "<summary>Summary SYN-SUMMARY</summary>",
  "<p>Details body SYN-DETAILS</p>",
  "</details>",
  "",
  "<figure>",
  "<p>Figure body SYN-FIGURE</p>",
  "<figcaption>Caption SYN-FIGCAPTION</figcaption>",
  "</figure>",
  "",
].join("\n");

function seedFixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nb-reader-syntax-"));
  const data = path.join(tmp, "notebook");
  const config = path.join(tmp, "config");
  fs.mkdirSync(data, { recursive: true });
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(path.join(data, "Syntax.md"), BODY);
  fs.mkdirSync(path.join(data, "notes"), { recursive: true });
  fs.writeFileSync(path.join(data, "notes/target.md"), "# Target\n\nWikilink target.\n");
  fs.writeFileSync(path.join(config, "config.json"), JSON.stringify({
    fontSize: "medium",
    theme: "dark",
  }, null, 2));
  return { tmp, data, config };
}

/* ---- the syntax table ---------------------------------------------- *
 *
 * sel     the element whose own computed style is measured
 * marker  a unique string that must appear in that element's text; it pins
 *         which rendered node is measured, so a construct that stops
 *         rendering can never be satisfied by a neighbour
 * unique  exactly one match must exist (elements with no text: hr, image,
 *         checkbox, first hljs token)
 * spec    the reader.md assertions; numbers compare at 0.3 px, strings
 *         exactly. Keys resolve against the computed style (including the
 *         `::before.` / `::after.` pseudo entries), then the extra probe
 *         fields (maxWidth, whiteSpace, textUnderlineOffset, ...).
 */
const SYNTAXES = [
  {
    id: "h1", label: "h1 (atx)", sel: "#viewer-content > h1", marker: "SYN-H1",
    spec: [
      { name: "font-size 1.9em → 26.6 px", fontSize: 26.6 },
      { name: "line-height 1.25 → 33.25 px", lineHeight: 33.25 },
      { name: "font-weight 650", fontWeight: "650" },
      { name: "no top margin as the first block (AC4)", marginTop: 0 },
      { name: "bottom margin .5em → 13.3 px", marginBottom: 13.3 },
      { name: "1 px bottom rule", borderBottomWidth: 1, borderBottomStyle: "solid", borderBottomColor: BORDER },
      { name: "bottom padding .2em → 5.32 px", paddingBottom: 5.32 },
      { name: "level badge hidden in read mode", "::before.visibility": "hidden" },
    ],
  },
  {
    id: "h2", label: "h2 (atx)", sel: "#viewer-content > h2", marker: "SYN-H2",
    spec: [
      { name: "font-size 1.5em → 21 px", fontSize: 21 },
      { name: "line-height 1.25 → 26.25 px", lineHeight: 26.25 },
      { name: "font-weight 650", fontWeight: "650" },
      { name: "margins 1.4em / .5em → 29.4 / 10.5 px", marginTop: 29.4, marginBottom: 10.5 },
      { name: "no bottom rule", borderBottomWidth: 0, borderBottomStyle: "none" },
      { name: "no bottom padding", paddingBottom: 0 },
      { name: "level badge hidden in read mode", "::before.visibility": "hidden" },
    ],
  },
  {
    id: "h3", label: "h3 (atx)", sel: "#viewer-content > h3", marker: "SYN-H3",
    spec: [
      { name: "font-size 1.25em → 17.5 px", fontSize: 17.5 },
      { name: "line-height 1.25 → 21.875 px", lineHeight: 21.875 },
      { name: "font-weight 650", fontWeight: "650" },
      { name: "margins 1.4em / .5em → 24.5 / 8.75 px", marginTop: 24.5, marginBottom: 8.75 },
      { name: "no bottom rule", borderBottomWidth: 0, borderBottomStyle: "none" },
      { name: "level badge hidden in read mode", "::before.visibility": "hidden" },
    ],
  },
  {
    id: "h4", label: "h4 (atx)", sel: "#viewer-content > h4", marker: "SYN-H4",
    spec: [
      { name: "font-size 1.05em → 14.7 px", fontSize: 14.7 },
      { name: "line-height 1.25 → 18.375 px", lineHeight: 18.375 },
      { name: "font-weight 650", fontWeight: "650" },
      { name: "margins 1.4em / .5em → 20.58 / 7.35 px", marginTop: 20.58, marginBottom: 7.35 },
      { name: "no bottom rule", borderBottomWidth: 0, borderBottomStyle: "none" },
      { name: "level badge hidden in read mode", "::before.visibility": "hidden" },
    ],
  },
  {
    id: "h5", label: "h5 (atx)", sel: "#viewer-content > h5", marker: "SYN-H5",
    spec: [
      { name: "font-size .95em → 13.3 px", fontSize: 13.3 },
      { name: "line-height 1.25 → 16.625 px", lineHeight: 16.625 },
      { name: "font-weight 650", fontWeight: "650" },
      { name: "margins 1.4em / .5em → 18.62 / 6.65 px", marginTop: 18.62, marginBottom: 6.65 },
      { name: "uppercase and tracked (.08em → 1.064 px)", textTransform: "uppercase", letterSpacing: 1.064 },
      { name: "no bottom rule", borderBottomWidth: 0, borderBottomStyle: "none" },
      { name: "level badge hidden in read mode", "::before.visibility": "hidden" },
    ],
  },
  {
    id: "h6", label: "h6 (atx)", sel: "#viewer-content > h6", marker: "SYN-H6",
    spec: [
      { name: "font-size .9em → 12.6 px", fontSize: 12.6 },
      { name: "line-height 1.25 → 15.75 px", lineHeight: 15.75 },
      { name: "font-weight 650", fontWeight: "650" },
      { name: "margins 1.4em / .5em → 17.64 / 6.3 px", marginTop: 17.64, marginBottom: 6.3 },
      { name: "muted colour (--text-muted)", color: MUTED },
      { name: "no bottom rule", borderBottomWidth: 0, borderBottomStyle: "none" },
      { name: "level badge hidden in read mode", "::before.visibility": "hidden" },
    ],
  },
  {
    id: "paragraph", label: "paragraph", sel: "#viewer-content > p", marker: "SYN-P",
    spec: [
      { name: "1rem → 14 px", fontSize: 14 },
      { name: "line-height 1.5 → 21 px", lineHeight: 21 },
      { name: "font-weight 400", fontWeight: "400" },
      { name: "margins .7em → 9.8 px", marginTop: 9.8, marginBottom: 9.8 },
      { name: "not justified (reader.md §11)", textAlign: "start" },
    ],
  },
  {
    id: "strong", label: "strong", sel: "strong", marker: "SYN-STRONG",
    spec: [{ name: "UA bold weight 700", fontWeight: "700" }],
  },
  {
    id: "em", label: "em", sel: "em", marker: "SYN-EM",
    spec: [{ name: "UA italic", fontStyle: "italic" }],
  },
  {
    id: "del", label: "del (strikethrough)", sel: "del", marker: "SYN-DEL",
    spec: [{ name: "UA line-through", textDecorationLine: "line-through" }],
  },
  {
    id: "inline code", label: "inline code", sel: "p > code", marker: "SYN-INLINE-CODE",
    spec: [
      { name: ".9em → 12.6 px", fontSize: 12.6 },
      { name: "line box 1.5 → 18.9 px", lineHeight: 18.9 },
      { name: "padding .12em / .4em → 1.512 / 5.04 px", paddingTop: 1.512, paddingLeft: 5.04 },
      { name: "4 px radius and --code-bg face", borderRadius: 4, backgroundColor: CODE_BG },
      { name: "mono stack", fontFamily: MONO },
    ],
  },
  {
    id: "link", label: "link", sel: "p > a:not([data-wikilink])", marker: "SYN-LINK",
    spec: [
      { name: "--accent colour", color: ACCENT },
      { name: "UA underline kept", textDecorationLine: "underline" },
    ],
  },
  {
    id: "autolink", label: "autolink", sel: "p > a:not([data-wikilink])", marker: "syn-autolink",
    spec: [
      { name: "--accent colour", color: ACCENT },
      { name: "UA underline kept", textDecorationLine: "underline" },
    ],
  },
  {
    id: "wikilink", label: "wikilink", sel: "a[data-wikilink]", marker: "SYN-WIKILINK",
    spec: [
      { name: "--accent colour", color: ACCENT },
      { name: "underline", textDecorationLine: "underline" },
      { name: "2 px underline offset (AC9)", textUnderlineOffset: 2 },
    ],
  },
  {
    id: "blockquote", label: "blockquote (one line)", sel: "blockquote", marker: "SYN-QUOTE-1LINE",
    spec: [
      { name: "margins .7em → 9.8 px", marginTop: 9.8, marginBottom: 9.8 },
      { name: "padding .2em / 1em → 2.8 / 14 px", paddingTop: 2.8, paddingBottom: 2.8, paddingLeft: 14, paddingRight: 14 },
      { name: "3 px accent rail", borderLeftWidth: 3, borderLeftStyle: "solid", borderLeftColor: ACCENT },
      { name: "muted text on --accent-soft", color: MUTED, backgroundColor: "rgba(124, 156, 255, 0.18)" },
    ],
  },
  {
    id: "quote paragraph first", label: "quote p (first)", sel: "blockquote p", marker: "SYN-QUOTE-P1",
    spec: [
      { name: "first paragraph loses its top margin only", marginTop: 0, marginBottom: 9.8 },
    ],
  },
  {
    id: "quote paragraph last", label: "quote p (last)", sel: "blockquote p", marker: "SYN-QUOTE-P2",
    spec: [
      { name: "last paragraph loses its bottom margin only", marginTop: 9.8, marginBottom: 0 },
    ],
  },
  {
    id: "quote heading", label: "h3 inside a quote", sel: "blockquote h3", marker: "SYN-QUOTE-H3",
    spec: [
      { name: "same 1.25em ramp inside a quote", fontSize: 17.5, lineHeight: 21.875, fontWeight: "650" },
      { name: "no bottom rule", borderBottomWidth: 0, borderBottomStyle: "none" },
      { name: "no level badge inside a quote (reader.md §2.5)", "::before.display": "none" },
    ],
  },
  {
    id: "ul tight", label: "ul (tight)", sel: "#viewer-content > ul", marker: "SYN-UL-TIGHT",
    spec: [
      { name: "margins .7em → 9.8 px", marginTop: 9.8, marginBottom: 9.8 },
      { name: "padding-left 1.6em → 22.4 px", paddingLeft: 22.4 },
      { name: "1rem / 1.5 prose type", fontSize: 14, lineHeight: 21 },
      { name: "UA disc marker at level 1", listStyleType: "disc" },
    ],
  },
  {
    id: "ul loose", label: "ul (loose)", sel: "#viewer-content > ul", marker: "SYN-UL-LOOSE",
    spec: [
      { name: "same .7em block margins as a tight list", marginTop: 9.8, marginBottom: 9.8 },
      { name: "same 1.6em indent", paddingLeft: 22.4 },
    ],
  },
  {
    id: "list item", label: "li", sel: "#viewer-content > ul > li", marker: "SYN-UL-TIGHT",
    spec: [
      { name: "no per-item margin (tight item)", marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0 },
      { name: "1rem / 1.5", fontSize: 14, lineHeight: 21 },
    ],
  },
  {
    id: "loose item", label: "loose li > p", sel: "#viewer-content > ul > li > p", marker: "SYN-UL-LOOSE",
    spec: [
      { name: "a one-paragraph loose item collapses both edges", marginTop: 0, marginBottom: 0 },
    ],
  },
  {
    id: "list item paragraph first", label: "li > p (first)", sel: "li > p", marker: "SYN-LI-2P1",
    spec: [
      { name: "a two-paragraph item keeps its top edge collapsed only", marginTop: 0, marginBottom: 9.8 },
    ],
  },
  {
    id: "list item paragraph last", label: "li > p (last)", sel: "li > p", marker: "SYN-LI-2P2",
    spec: [
      { name: "a two-paragraph item keeps its internal break", marginTop: 9.8, marginBottom: 0 },
    ],
  },
  {
    id: "list heading", label: "h3 inside a list item", sel: "li h3", marker: "SYN-LIST-H3",
    spec: [
      { name: "same 1.25em ramp inside a list item", fontSize: 17.5, lineHeight: 21.875, fontWeight: "650" },
      { name: "no bottom rule", borderBottomWidth: 0, borderBottomStyle: "none" },
      { name: "no level badge inside a list item (reader.md §2.5)", "::before.display": "none" },
    ],
  },
  {
    id: "ol", label: "ol", sel: "#viewer-content > ol", marker: "SYN-OL",
    spec: [
      { name: "margins .7em → 9.8 px", marginTop: 9.8, marginBottom: 9.8 },
      { name: "padding-left 1.6em → 22.4 px", paddingLeft: 22.4 },
      { name: "decimal marker", listStyleType: "decimal" },
    ],
  },
  {
    id: "nested list", label: "nested list", sel: "#viewer-content ul ul", marker: "SYN-NEST-CHILD",
    spec: [
      { name: "margin-top .15em → 2.1 px, bottom 0", marginTop: 2.1, marginBottom: 0 },
      { name: "another 1.6em indent", paddingLeft: 22.4 },
      { name: "UA circle marker at level 2", listStyleType: "circle" },
    ],
  },
  {
    id: "task list unchecked", label: "task list (unchecked)",
    sel: 'input[type="checkbox"]:not(:checked)', unique: true,
    spec: [
      { name: "1em box at the UA 13.33 px (does not scale)", width: 13.33, height: 13.33 },
      { name: "1 px border, 3 px radius, transparent face",
        borderTopWidth: 1, borderTopStyle: "solid", borderRadius: 3, backgroundColor: "rgba(0, 0, 0, 0)" },
      { name: "hangs into the marker column (.53em / -1.53em → 7.07 / -20.4 px)",
        marginRight: 7.07, marginLeft: -20.4 },
      { name: "vertically centred on the line", verticalAlign: "middle" },
    ],
  },
  {
    id: "task list checked", label: "task list (checked)",
    sel: 'input[type="checkbox"]:checked', unique: true,
    spec: [
      { name: "accent face and border", backgroundColor: ACCENT, borderTopColor: ACCENT },
      { name: "same 1em box", width: 13.33, height: 13.33 },
    ],
  },
  {
    id: "task list item", label: "task list item", sel: '#viewer-content li:has(> input[type="checkbox"])',
    marker: "SYN-TASK-UNCHECKED",
    spec: [{ name: "no bullet (list-style none)", listStyleType: "none" }],
  },
  {
    id: "fenced code", label: "fenced code", sel: "#viewer-content > pre", marker: "SYN-FENCE",
    spec: [
      { name: "margins .7em → 9.8 px", marginTop: 9.8, marginBottom: 9.8 },
      { name: "padding 14 / 16 px, 8 px radius", paddingTop: 14, paddingRight: 16, paddingBottom: 14, paddingLeft: 16, borderRadius: 8 },
      { name: "1 px border on --code-bg", borderTopWidth: 1, borderTopStyle: "solid", backgroundColor: CODE_BG },
      { name: "wraps instead of scrolling (no inner scrollbar)", overflowX: "clip", whiteSpace: "pre-wrap" },
      { name: "the language label paints through ::after", "::after.content": "\"js\"", "::after.display": "block" },
    ],
  },
  {
    id: "hljs keyword", label: "hljs keyword token", sel: "pre code.hljs .hljs-keyword", unique: true,
    spec: [
      { name: "theme keyword colour", color: HLJS_KEYWORD },
      { name: "mono stack", fontFamily: MONO },
    ],
  },
  {
    id: "hljs string", label: "hljs string token", sel: "pre code.hljs .hljs-string", marker: "SYN-FENCE",
    spec: [{ name: "theme string colour", color: HLJS_STRING }],
  },
  {
    id: "indented code", label: "indented code", sel: "#viewer-content > pre", marker: "SYN-INDENT",
    spec: [
      { name: "same .7em block margin as a fence", marginTop: 9.8, marginBottom: 9.8 },
      { name: "same card: 14/16 padding, 8 px radius, --code-bg", paddingTop: 14, borderRadius: 8, backgroundColor: CODE_BG },
      { name: "wraps instead of scrolling", overflowX: "clip", whiteSpace: "pre-wrap" },
    ],
  },
  {
    id: "table", label: "table", sel: "#viewer-content > table", marker: "SYN-TABLE",
    spec: [
      { name: "margins .7em → 9.8 px", marginTop: 9.8, marginBottom: 9.8 },
      { name: "keeps its own horizontal box", overflowX: "auto" },
    ],
  },
  {
    id: "table th", label: "table th", sel: "thead th", marker: "Left SYN-TABLE",
    spec: [
      { name: "cell padding 6 / 10 px", paddingTop: 6, paddingBottom: 6, paddingLeft: 10, paddingRight: 10 },
      { name: "1 px --border cell rule", borderTopWidth: 1, borderTopStyle: "solid", borderTopColor: BORDER },
      { name: "alignment is the author's, not a text-align rule", textAlign: "left" },
    ],
  },
  {
    id: "table td", label: "table td", sel: "tbody td", marker: "SYN-TD",
    spec: [
      { name: "cell padding 6 / 10 px", paddingTop: 6, paddingBottom: 6, paddingLeft: 10, paddingRight: 10 },
      { name: "1 px --border cell rule", borderTopWidth: 1, borderTopStyle: "solid", borderTopColor: BORDER },
    ],
  },
  {
    id: "hr", label: "hr", sel: "#viewer-content > hr", unique: true,
    spec: [
      { name: "margins 1.5em → 21 px", marginTop: 21, marginBottom: 21 },
      { name: "1 px --border top rule and no other border",
        borderTopWidth: 1, borderTopStyle: "solid", borderTopColor: BORDER, borderBottomWidth: 0, borderLeftWidth: 0, borderRightWidth: 0 },
    ],
  },
  {
    id: "image", label: "image", sel: "#viewer-content img", unique: true,
    spec: [{ name: "max-width 100% is the only size rule", maxWidth: "100%" }],
  },
  {
    id: "setext h1", label: "setext h1", sel: "#viewer-content > h1", marker: "SYN-SETEXT-H1",
    spec: [
      { name: "same 1.9em ramp as an atx h1", fontSize: 26.6, lineHeight: 33.25, fontWeight: "650" },
      { name: "margins 1.4em / .5em → 37.24 / 13.3 px", marginTop: 37.24, marginBottom: 13.3 },
      { name: "carries the same 1 px rule and .2em padding", borderBottomWidth: 1, paddingBottom: 5.32 },
      { name: "level badge hidden in read mode", "::before.visibility": "hidden" },
    ],
  },
  {
    id: "setext h2", label: "setext h2", sel: "#viewer-content > h2", marker: "SYN-SETEXT-H2",
    spec: [
      { name: "same 1.5em ramp as an atx h2", fontSize: 21, lineHeight: 26.25, fontWeight: "650" },
      { name: "margins 1.4em / .5em → 29.4 / 10.5 px", marginTop: 29.4, marginBottom: 10.5 },
      { name: "no bottom rule", borderBottomWidth: 0, borderBottomStyle: "none" },
      { name: "level badge hidden in read mode", "::before.visibility": "hidden" },
    ],
  },
  {
    id: "math $$", label: "$$ math (unsupported)", sel: "#viewer-content > p", marker: "SYN-DOLLAR-MATH",
    spec: [
      { name: "stays literal prose (display math is a ```math fence only)", fontSize: 14, lineHeight: 21 },
    ],
  },
  {
    id: "mermaid", label: "mermaid", sel: ".mermaid-container",
    spec: [
      { name: "card .7em margin and 14/16 padding", marginTop: 9.8, marginBottom: 9.8, paddingTop: 14, paddingLeft: 16 },
      { name: "1 px border, 8 px radius, --bg-panel face", borderTopWidth: 1, borderTopStyle: "solid", borderRadius: 8, backgroundColor: PANEL_BG },
      { name: "never scrolls internally", overflowX: "hidden" },
    ],
  },
  {
    id: "wavedrom", label: "wavedrom", sel: ".wavedrom-container",
    spec: [
      { name: "card .7em margin and 14/16 padding", marginTop: 9.8, marginBottom: 9.8, paddingTop: 14, paddingLeft: 16 },
      { name: "1 px border, 8 px radius", borderTopWidth: 1, borderTopStyle: "solid", borderRadius: 8 },
      { name: "never scrolls internally", overflowX: "hidden" },
    ],
  },
  {
    id: "dot", label: "dot (graphviz)", sel: ".viz-container",
    spec: [
      { name: "card .7em margin and 14/16 padding", marginTop: 9.8, marginBottom: 9.8, paddingTop: 14, paddingLeft: 16 },
      { name: "1 px border, 8 px radius, --bg-panel face", borderTopWidth: 1, borderTopStyle: "solid", borderRadius: 8, backgroundColor: PANEL_BG },
      { name: "never scrolls internally", overflowX: "hidden" },
    ],
  },
  {
    id: "katex", label: "math fence (katex)", sel: ".katex-container",
    spec: [
      { name: "card .7em margin and 14/16 padding", marginTop: 9.8, marginBottom: 9.8, paddingTop: 14, paddingLeft: 16 },
      { name: "1 px border, 8 px radius, --bg-panel face", borderTopWidth: 1, borderTopStyle: "solid", borderRadius: 8, backgroundColor: PANEL_BG },
      { name: "never scrolls internally", overflowX: "hidden" },
    ],
  },
  {
    id: "html-live", label: "html-live", sel: ".htmlpreview-card",
    spec: [
      { name: "card .7em margin", marginTop: 9.8, marginBottom: 9.8 },
      { name: "1 px border, 8 px radius, --bg-panel face", borderTopWidth: 1, borderTopStyle: "solid", borderRadius: 8, backgroundColor: PANEL_BG },
      { name: "frame owns the interior: no card padding", paddingTop: 0, paddingLeft: 0 },
      { name: "clips the frame", overflowX: "hidden" },
    ],
  },
  {
    id: "svg", label: "svg", sel: ".svg-container",
    spec: [
      { name: "card .7em margin and 14/16 padding", marginTop: 9.8, marginBottom: 9.8, paddingTop: 14, paddingLeft: 16 },
      { name: "1 px border, 8 px radius, --bg-panel face", borderTopWidth: 1, borderTopStyle: "solid", borderRadius: 8, backgroundColor: PANEL_BG },
      { name: "never scrolls internally", overflowX: "hidden" },
    ],
  },
  {
    id: "raw html", label: "raw HTML paragraph", sel: "p.syn-raw", marker: "SYN-RAW-HTML",
    spec: [
      { name: "raw HTML keeps the paragraph rhythm", marginTop: 9.8, marginBottom: 9.8, fontSize: 14 },
    ],
  },
  {
    id: "dl", label: "dl", sel: "#viewer-content dl", marker: "SYN-DT",
    spec: [{ name: ".7em block margin (markdown.md §List spacing)", marginTop: 9.8, marginBottom: 9.8 }],
  },
  {
    id: "details", label: "details", sel: "#viewer-content details", marker: "SYN-SUMMARY",
    spec: [{ name: ".7em block margin (markdown.md §List spacing)", marginTop: 9.8, marginBottom: 9.8 }],
  },
  {
    id: "figure", label: "figure", sel: "#viewer-content figure", marker: "SYN-FIGURE",
    spec: [{ name: ".7em block margin (markdown.md §List spacing)", marginTop: 9.8, marginBottom: 9.8 }],
  },
  {
    id: "figcaption", label: "figcaption", sel: "#viewer-content figcaption", marker: "SYN-FIGCAPTION",
    spec: [
      { name: "inherits prose type; no app rule adds a margin", fontSize: 14, marginTop: 0, marginBottom: 0 },
    ],
  },
];

/* ---- snapshot property set ----------------------------------------- *
 *
 * Every value is normalised: px lengths become numbers rounded to 2
 * decimals, keywords stay strings, colours stay the computed rgb()/rgba()
 * string, text-align drops Chromium's -webkit- prefix. The pseudo-element
 * block is sampled from getComputedStyle(el, "::before" | "::after") so a
 * rule that paints through a pseudo-element (the h2::after regression) is
 * caught too.
 */
const ELEMENT_PROPS = [
  "fontFamily", "fontSize", "lineHeight", "fontWeight", "fontStyle", "textTransform", "letterSpacing",
  "color", "backgroundColor", "backgroundImage", "textDecorationLine",
  "marginTop", "marginRight", "marginBottom", "marginLeft",
  "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
  "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth",
  "borderTopStyle", "borderRightStyle", "borderBottomStyle", "borderLeftStyle",
  "borderTopColor", "borderRightColor", "borderBottomColor", "borderLeftColor",
  "borderRadius", "boxShadow", "outlineWidth", "outlineStyle",
  "listStyleType", "verticalAlign", "overflowX", "textAlign",
];

const PSEUDO_PROPS = [
  "content", "display", "visibility",
  "borderBottomWidth", "borderBottomStyle", "borderBottomColor",
];

const PSEUDO_TAGS = ["::before", "::after"];

const SNAPSHOT_PROPS = ELEMENT_PROPS.concat(
  PSEUDO_TAGS.flatMap((tag) => PSEUDO_PROPS.map((p) => tag + "." + p)));

const SNAPSHOT_GROUPS = [
  { name: "type", props: ["fontFamily", "fontSize", "lineHeight", "fontWeight", "fontStyle", "textTransform", "letterSpacing"] },
  { name: "face", props: ["color", "backgroundColor", "backgroundImage", "textDecorationLine"] },
  { name: "box", props: ["marginTop", "marginRight", "marginBottom", "marginLeft",
    "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
    "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth",
    "borderTopStyle", "borderRightStyle", "borderBottomStyle", "borderLeftStyle",
    "borderTopColor", "borderRightColor", "borderBottomColor", "borderLeftColor",
    "borderRadius", "boxShadow", "outlineWidth", "outlineStyle"] },
  { name: "layout", props: ["listStyleType", "verticalAlign", "overflowX", "textAlign"] },
  { name: "pseudo", props: PSEUDO_TAGS.flatMap((tag) => PSEUDO_PROPS.map((p) => tag + "." + p)) },
];

/* Extra probe fields a few SPEC checks read. They are measured per element
 * but never snapshotted (layout sizes are not portable across machines). */
const EXTRA_PROPS = ["maxWidth", "whiteSpace", "textUnderlineOffset", "width", "height"];

/* ---- harness ------------------------------------------------------- */

let passed = 0;
let failed = 0;
let globalOk = 0;
let globalFail = 0;
const perSyntax = new Map();
for (const syn of SYNTAXES) perSyntax.set(syn.id, { label: syn.label, ok: 0, fail: 0 });

function check(name, cond, detail, syntaxId) {
  const bucket = syntaxId ? perSyntax.get(syntaxId) : null;
  if (cond) {
    passed++;
    if (bucket) bucket.ok++;
    else globalOk++;
    console.log("  ok   " + name);
  } else {
    failed++;
    if (bucket) bucket.fail++;
    else globalFail++;
    console.log("  FAIL " + name + (detail ? "\n         " +
      String(detail).split("\n").join("\n         ") : ""));
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(pred, timeout, interval) {
  const deadline = Date.now() + (timeout || 5000);
  while (Date.now() < deadline) {
    try { if (await pred()) return true; } catch (_) { /* not ready */ }
    await sleep(interval || 80);
  }
  return false;
}

async function serverAnswers() {
  try {
    const r = await fetch(BASE + "/api/auth");
    return r.ok || r.status === 401;
  } catch (_) {
    return false;
  }
}

async function waitForServer(child) {
  let exited = false;
  child.once("exit", () => { exited = true; });
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (exited) throw new Error("app.py exited before it served");
    if (await serverAnswers()) return;
    await sleep(250);
  }
  throw new Error("server did not start");
}

/* Two animation frames: layout and the computed-style flush are done. */
const nextFrame = (page) => page.evaluate(() => new Promise((resolve) =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));

/* ---- measurement --------------------------------------------------- */

/* Runs in the page. Pure measurement: reads computed styles, writes nothing
 * to the document. */
async function measure(page) {
  return page.evaluate(({ list, elementProps, pseudoProps, pseudoTags, extraProps }) => {
    const root = document.getElementById("viewer-content");
    if (!root) return { missingRoot: true, entries: {} };

    const round2 = (n) => Math.round(n * 100) / 100;
    const normalise = (prop, v) => {
      if (typeof v !== "string") return v;
      if (prop === "textAlign") return v.replace(/^-webkit-/, "");
      const m = /^(-?[\d.]+)px$/.exec(v);
      return m ? round2(parseFloat(m[1])) : v;
    };
    const styleOf = (el) => {
      const cs = getComputedStyle(el);
      const out = {};
      for (const p of elementProps) out[p] = normalise(p, cs[p]);
      for (const tag of pseudoTags) {
        const ps = getComputedStyle(el, tag);
        for (const p of pseudoProps) out[tag + "." + p] = normalise(p, ps[p]);
      }
      return out;
    };
    const extraOf = (el) => {
      const cs = getComputedStyle(el);
      const out = {};
      for (const p of extraProps) out[p] = normalise(p, cs[p]);
      return out;
    };
    const entries = {};
    for (const syn of list) {
      const nodes = Array.from(root.querySelectorAll(syn.sel));
      let el = null;
      if (syn.unique) {
        el = nodes.length === 1 ? nodes[0] : null;
      } else if (syn.marker) {
        el = nodes.find((n) => (n.textContent || "").includes(syn.marker)) || null;
      } else {
        el = nodes[0] || null;
      }
      entries[syn.id] = el ? {
        found: true,
        count: nodes.length,
        tag: el.tagName.toLowerCase(),
        style: styleOf(el),
        extra: extraOf(el),
      } : {
        found: false,
        count: nodes.length,
      };
    }

    /* Extra probes that need more than one element. */
    const table = root.querySelector("#viewer-content > table");
    const dollar = Array.from(root.querySelectorAll("#viewer-content > p"))
      .find((p) => (p.textContent || "").includes("SYN-DOLLAR-MATH"));
    return {
      missingRoot: false,
      rootFontSize: normalise("fontSize", getComputedStyle(document.documentElement).fontSize),
      fontScale: getComputedStyle(document.documentElement).getPropertyValue("--font-scale").trim(),
      hrCount: root.querySelectorAll(":scope > hr").length,
      imgCount: root.querySelectorAll("img").length,
      thAligns: table ? Array.from(table.querySelectorAll("thead th"))
        .map((el) => getComputedStyle(el).textAlign.replace(/^-webkit-/, "")) : [],
      tdAligns: table ? Array.from(table.querySelectorAll("tbody td"))
        .map((el) => getComputedStyle(el).textAlign.replace(/^-webkit-/, "")) : [],
      dollarText: dollar ? (dollar.textContent || "").trim() : null,
      dollarHasKatex: dollar ? !!dollar.querySelector(".katex") : false,
      katexBlocks: root.querySelectorAll(".katex-container .katex").length,
      entries,
    };
  }, {
    list: SYNTAXES.map((s) => ({ id: s.id, sel: s.sel, marker: s.marker, unique: !!s.unique })),
    elementProps: ELEMENT_PROPS,
    pseudoProps: PSEUDO_PROPS,
    pseudoTags: PSEUDO_TAGS,
    extraProps: EXTRA_PROPS,
  });
}

async function waitForBlocks(page) {
  const ready = await waitFor(() => page.evaluate(() => {
    const q = (s) => !!document.querySelector("#viewer-content " + s);
    return q(".mermaid-container .nb-figure-viewport svg") &&
      q(".wavedrom-container .nb-figure-viewport svg") &&
      q(".viz-container .nb-figure-viewport svg") &&
      q(".katex-container .katex") &&
      q(".htmlpreview-card iframe") &&
      q(".svg-container .nb-figure-viewport svg");
  }), 90000, 200);
  await page.evaluate(() => (document.fonts ? document.fonts.ready : Promise.resolve()));
  await nextFrame(page);
  await nextFrame(page);
  return ready;
}

/* Container shape and the geometry that proves margin collapsing still
 * happens. Runs at --font-scale 1. */
async function probeLayout(page) {
  return page.evaluate(() => {
    const root = document.getElementById("viewer-content");
    const scroll = document.getElementById("viewer-scroll");
    const pick = (sel, marker) => Array.from(root.querySelectorAll(sel))
      .find((el) => (el.textContent || "").includes(marker));
    const rect = (el) => el.getBoundingClientRect();
    const round2 = (n) => Math.round(n * 100) / 100;
    const gap = (a, b) => (a && b) ? round2(rect(b).top - rect(a).bottom) : null;
    const h1 = pick("#viewer-content > h1", "SYN-H1");
    const before = pick("#viewer-content > p", "SYN-BEFORE-H2");
    const h2 = pick("#viewer-content > h2", "SYN-H2");
    const after = pick("#viewer-content > p", "SYN-AFTER-H2");
    const table = pick("#viewer-content > table", "SYN-TABLE");
    const hr = root.querySelector(":scope > hr");
    const imgP = Array.from(root.querySelectorAll("#viewer-content > p"))
      .find((p) => p.querySelector("img"));
    const cs = (el) => el ? getComputedStyle(el) : {};
    return {
      viewerDisplay: cs(root).display || null,
      viewerOverflowY: cs(root).overflowY || null,
      scrollOverflowY: cs(scroll).overflowY || null,
      h1TopMinusScrollTop: (h1 && scroll) ? round2(rect(h1).top - rect(scroll).top) : null,
      gapParagraphToH2: gap(before, h2),
      gapH2ToParagraph: gap(h2, after),
      gapTableToHr: gap(table, hr),
      gapHrToParagraph: gap(hr, imgP),
    };
  });
}

/* ---- baseline ------------------------------------------------------ */

function baselineDoc(measurement) {
  const syntaxes = {};
  for (const syn of SYNTAXES) {
    const entry = measurement.entries[syn.id];
    syntaxes[syn.id] = {
      label: syn.label,
      selector: syn.sel,
      marker: syn.marker || null,
      style: entry && entry.found ? entry.style : null,
    };
  }
  return {
    version: 1,
    generatedBy: "tests/browser/test_reader_syntax_browser.js --update",
    viewport: VIEW,
    theme: "dark",
    fontScale: 1,
    rootFontSize: measurement.rootFontSize,
    note: "Golden computed styles for every supported Markdown construct in the note viewer, " +
      "including its ::before/::after. Regenerate with --update from a complete capture; " +
      "a normal run must never write this file.",
    syntaxes,
  };
}

function loadBaseline() {
  let raw;
  try {
    raw = fs.readFileSync(BASELINE_FILE, "utf8");
  } catch (_) {
    return { missing: true };
  }
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch (err) {
    return { malformed: String((err && err.message) || err) };
  }
  if (!doc || typeof doc !== "object" || !doc.syntaxes || typeof doc.syntaxes !== "object") {
    return { malformed: "the file is not a baseline document (no syntaxes object)" };
  }
  return { doc };
}

function headerProblems(baseline, measurement) {
  const problems = [];
  if (baseline.version !== 1) problems.push("version " + JSON.stringify(baseline.version) + ", expected 1");
  const vp = baseline.viewport || {};
  if (vp.width !== VIEW.width || vp.height !== VIEW.height) {
    problems.push("viewport " + JSON.stringify(vp) + ", expected " + JSON.stringify(VIEW));
  }
  if (baseline.theme !== "dark") problems.push("theme " + JSON.stringify(baseline.theme) + ", expected \"dark\"");
  if (baseline.fontScale !== 1) problems.push("fontScale " + JSON.stringify(baseline.fontScale) + ", expected 1");
  if (typeof baseline.rootFontSize !== "number" ||
      Math.abs(baseline.rootFontSize - measurement.rootFontSize) > TOLERANCE) {
    problems.push("rootFontSize " + JSON.stringify(baseline.rootFontSize) +
      ", measured " + measurement.rootFontSize);
  }
  return problems;
}

function baselineDiff(oldDoc, newDoc) {
  const out = [];
  const ids = new Set([...Object.keys(oldDoc.syntaxes || {}), ...Object.keys(newDoc.syntaxes)]);
  for (const id of Array.from(ids).sort()) {
    const a = (oldDoc.syntaxes || {})[id];
    const b = newDoc.syntaxes[id];
    if (!a) { out.push({ kind: "added", id }); continue; }
    if (!b) { out.push({ kind: "removed", id }); continue; }
    if (!a.style || !b.style) {
      if (!!a.style !== !!b.style) out.push({ kind: "changed", id, prop: "(captured)", was: !!a.style, now: !!b.style });
      continue;
    }
    const props = new Set([...Object.keys(a.style), ...Object.keys(b.style)]);
    for (const prop of Array.from(props).sort()) {
      if (a.style[prop] !== b.style[prop]) {
        out.push({ kind: "changed", id, prop, was: a.style[prop], now: b.style[prop] });
      }
    }
  }
  return out;
}

function printChanges(changes) {
  for (const c of changes) {
    if (c.kind === "changed") {
      console.log("    " + c.id + " · " + c.prop + ": " + fmt(c.was) + " → " + fmt(c.now));
    } else {
      console.log("    " + c.id + " · " + c.kind);
    }
  }
}

/* ---- comparison ---------------------------------------------------- */

function fmt(v) {
  return v === undefined ? "(missing)" : (typeof v === "string" ? JSON.stringify(v) : String(v));
}

function assertProps(syntaxId, name, entry, props) {
  const fails = [];
  for (const [prop, want] of Object.entries(props)) {
    const pool = (entry && entry.style) || {};
    const got = Object.prototype.hasOwnProperty.call(pool, prop)
      ? pool[prop]
      : ((entry && entry.extra) || {})[prop];
    const ok = typeof want === "number"
      ? (typeof got === "number" && Math.abs(got - want) <= TOLERANCE)
      : got === want;
    if (!ok) fails.push(prop + ": expected " + fmt(want) + ", got " + fmt(got));
  }
  check(syntaxId + ": " + name, fails.length === 0, fails.join("; "), syntaxId);
}

function compareSpec(syn, entry) {
  for (const row of syn.spec) {
    const props = {};
    for (const [k, v] of Object.entries(row)) {
      if (k !== "name") props[k] = v;
    }
    assertProps(syn.id, row.name, entry, props);
  }
}

function compareSnapshot(syn, entry, baseline) {
  const base = baseline ? baseline.syntaxes[syn.id] : null;
  if (!entry || !entry.found) {
    for (const group of SNAPSHOT_GROUPS) {
      check(syn.id + ": snapshot " + group.name, false,
        "not captured: " + syn.sel +
        (syn.marker ? " containing " + syn.marker : "") +
        " matched " + (entry ? entry.count : 0) + " nodes — the fixture did not render this syntax", syn.id);
    }
    return;
  }
  if (!base) {
    for (const group of SNAPSHOT_GROUPS) {
      check(syn.id + ": snapshot " + group.name, false,
        "the baseline has no entry for " + syn.id +
        "; run --update from a clean capture", syn.id);
    }
    return;
  }
  if (!base.style) {
    for (const group of SNAPSHOT_GROUPS) {
      check(syn.id + ": snapshot " + group.name, false,
        "the baseline records no captured style for " + syn.id +
        " — it was written while this syntax did not render; run --update from a clean capture", syn.id);
    }
    return;
  }
  for (const group of SNAPSHOT_GROUPS) {
    const fails = [];
    for (const prop of group.props) {
      const want = base.style[prop];
      const got = entry.style[prop];
      if (want !== got) {
        fails.push(prop + ": expected " + fmt(want) + ", got " + fmt(got));
      }
    }
    check(syn.id + ": snapshot " + group.name, fails.length === 0,
      "selector " + syn.sel + (syn.marker ? " (marker " + syn.marker + ")" : "") + "\n" + fails.join("\n"),
      syn.id);
  }
}

/* The doc's @1.3 column (reader.md §2.2, §2.3, §2.4, §6.4). Runs on a second
 * measurement pass; nothing here is snapshotted. */
const SCALE_13 = [
  { id: "h1", name: "font-size 1.9em → 34.58 px / 43.225 line", props: { fontSize: 34.58, lineHeight: 43.225 } },
  { id: "h2", name: "font-size 1.5em → 27.3 px", props: { fontSize: 27.3 } },
  { id: "h3", name: "font-size 1.25em → 22.75 px", props: { fontSize: 22.75 } },
  { id: "paragraph", name: "1rem → 18.2 px / 27.3 line", props: { fontSize: 18.2, lineHeight: 27.3 } },
  { id: "nested list", name: "margin-top .15em → 2.73 px", props: { marginTop: 2.73 } },
  { id: "blockquote", name: "padding .2em / 1em → 3.64 / 18.2 px", props: { paddingTop: 3.64, paddingLeft: 18.2 } },
  { id: "ul tight", name: "padding-left 1.6em → 29.12 px", props: { paddingLeft: 29.12 } },
  { id: "hr", name: "margin 1.5em → 27.3 px", props: { marginTop: 27.3 } },
  { id: "inline code", name: ".9em → 16.38 px", props: { fontSize: 16.38 } },
  { id: "task list unchecked", name: "the UA 13.33 px box does not scale", props: { width: 13.33, height: 13.33 } },
];

/* ---- main ---------------------------------------------------------- */

async function main() {
  if (await serverAnswers()) {
    console.error("port " + PORT + " is already in use; stop that process and re-run.");
    process.exit(2);
  }
  if (!CHROMIUM_PATH) {
    console.error("No Chromium found. Set CHROMIUM_PATH to a working binary.");
    process.exit(2);
  }

  let exitCode = 0;
  let fixture = null;
  let child = null;
  let browser = null;
  let serverLog = "";
  const pageErrors = [];

  try {
    /* The snapshot table must stay in sync with itself: every grouped
     * property is snapshotted and every snapshotted property is grouped. */
    const grouped = SNAPSHOT_GROUPS.flatMap((g) => g.props);
    const missingFromGroups = SNAPSHOT_PROPS.filter((p) => !grouped.includes(p));
    const unlisted = grouped.filter((p) => !SNAPSHOT_PROPS.includes(p));
    const duplicated = grouped.filter((p, i) => grouped.indexOf(p) !== i);
    check("suite: SNAPSHOT_GROUPS covers exactly SNAPSHOT_PROPS", missingFromGroups.length === 0 &&
      unlisted.length === 0 && duplicated.length === 0,
      "ungrouped: " + missingFromGroups.join(", ") +
      "\nnot snapshotted: " + unlisted.join(", ") +
      "\nduplicated: " + duplicated.join(", "));

    fixture = seedFixture();
    child = spawn(PY, ["app.py", "--host", "127.0.0.1", "--port", String(PORT)], {
      cwd: PROJ,
      env: Object.assign({}, process.env, {
        NOTEBOOK_DATA_DIR: fixture.data,
        NOTEBOOK_CONFIG_DIR: fixture.config,
      }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (d) => { serverLog += d; });
    child.stderr.on("data", (d) => { serverLog += d; });

    await waitForServer(child);
    try {
      browser = await playwright.chromium.launch({
        headless: true,
        executablePath: CHROMIUM_PATH,
        args: ["--no-sandbox", "--disable-dev-shm-usage"],
      });
    } catch (err) {
      console.error("cannot launch chromium: " + String(err).split("\n")[0]);
      console.error("Set CHROMIUM_PATH to a working binary.");
      exitCode = 2;
      return;
    }

    const ctx = await browser.newContext({ viewport: VIEW, serviceWorkers: "block" });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => pageErrors.push(String((e && e.stack) || e)));

    await page.goto(BASE + "/?file=Syntax.md");
    await page.waitForFunction(
      () => window.NB && NB.viewer && NB.blocks && NB.app &&
        document.querySelectorAll("#file-tree .tree-row").length > 0,
      null, { timeout: 30000 });
    await page.waitForSelector("#viewer-content h1", { timeout: 30000 });

    console.log("\n== boot ==");
    const blocksReady = await waitForBlocks(page);
    const pre = await page.evaluate(() => ({
      scale: getComputedStyle(document.documentElement).getPropertyValue("--font-scale").trim(),
      root: getComputedStyle(document.documentElement).fontSize,
    }));
    check("suite: the run measures at --font-scale 1 and a 14 px root",
      pre.scale === "1" && Math.abs(parseFloat(pre.root) - 14) <= TOLERANCE,
      "scale " + pre.scale + ", root " + pre.root);
    check("suite: every special block finished its async render", blocksReady,
      "one of mermaid / wavedrom / dot / katex / html-live / svg never produced its output");
    for (const [id, sel] of [
      ["mermaid", ".mermaid-container .nb-figure-viewport svg"],
      ["wavedrom", ".wavedrom-container .nb-figure-viewport svg"],
      ["dot", ".viz-container .nb-figure-viewport svg"],
      ["katex", ".katex-container .katex"],
      ["html-live", ".htmlpreview-card iframe"],
      ["svg", ".svg-container .nb-figure-viewport svg"],
    ]) {
      const present = await page.evaluate((s) =>
        !!document.querySelector("#viewer-content " + s), sel);
      check(id + ": block rendered", present, "no " + sel + " inside #viewer-content", id);
    }

    const measurement = await measure(page);

    /* ---- structural + geometry probes ------------------------------- */
    console.log("\n== container and geometry ==");
    const layout = await probeLayout(page);
    check("container: #viewer-content is display:block (AC1)", layout.viewerDisplay === "block",
      "display " + fmt(layout.viewerDisplay));
    check("container: #viewer-content never scrolls (overflow-y visible, AC1)",
      layout.viewerOverflowY === "visible", "overflow-y " + fmt(layout.viewerOverflowY));
    check("container: #viewer-scroll owns the scroll (overflow-y auto, AC1)",
      layout.scrollOverflowY === "auto", "overflow-y " + fmt(layout.scrollOverflowY));
    check("h1: starts 16 px below the scroller top (AC4)",
      layout.h1TopMinusScrollTop !== null &&
      Math.abs(layout.h1TopMinusScrollTop - 16) <= GAP_TOLERANCE,
      "h1.top - #viewer-scroll.top = " + fmt(layout.h1TopMinusScrollTop) + ", expected 16", "h1");
    check("paragraph: p → h2 gap collapses to 29.4 px",
      layout.gapParagraphToH2 !== null &&
      Math.abs(layout.gapParagraphToH2 - 29.4) <= GAP_TOLERANCE,
      "gap " + fmt(layout.gapParagraphToH2) + ", expected 29.4 (max of 9.8 and 29.4)", "paragraph");
    check("h2: h2 → p gap collapses to 10.5 px",
      layout.gapH2ToParagraph !== null &&
      Math.abs(layout.gapH2ToParagraph - 10.5) <= GAP_TOLERANCE,
      "gap " + fmt(layout.gapH2ToParagraph) + ", expected 10.5 (max of 10.5 and 9.8)", "h2");
    check("hr: 21 px above and below (margins collapse)",
      layout.gapTableToHr !== null && layout.gapHrToParagraph !== null &&
      Math.abs(layout.gapTableToHr - 21) <= GAP_TOLERANCE &&
      Math.abs(layout.gapHrToParagraph - 21) <= GAP_TOLERANCE,
      "table→hr " + fmt(layout.gapTableToHr) + ", hr→p " + fmt(layout.gapHrToParagraph) +
      "; expected 21 each", "hr");

    console.log("\n== structural probes ==");
    check("table: the three header cells carry left / right / center alignment",
      measurement.thAligns.join(",") === "left,right,center",
      "th text-align " + JSON.stringify(measurement.thAligns), "table");
    check("table: the body cells keep the same alignment",
      measurement.tdAligns.join(",") === "left,right,center",
      "td text-align " + JSON.stringify(measurement.tdAligns), "table");
    check("hr: exactly one rule element", measurement.hrCount === 1,
      "found " + measurement.hrCount, "hr");
    check("image: exactly one image element", measurement.imgCount === 1,
      "found " + measurement.imgCount, "image");
    check("math $$: the token stays literal text (no KaTeX)",
      measurement.dollarText === "$$SYN-DOLLAR-MATH$$" && !measurement.dollarHasKatex,
      "text " + JSON.stringify(measurement.dollarText) +
      ", katex inside: " + measurement.dollarHasKatex, "math $$");
    check("katex: the ```math fence typeset one display equation",
      measurement.katexBlocks === 1, "found " + measurement.katexBlocks + " .katex blocks", "katex");

    /* ---- SPEC layer -------------------------------------------------- */
    console.log("\n== spec (docs/ui/reader.md §2.2-2.4, §3, AC1, AC4, AC8, AC9) ==");
    for (const syn of SYNTAXES) {
      const entry = measurement.entries[syn.id];
      if (!entry || !entry.found) {
        check(syn.id + ": element rendered", false,
          "not captured: " + syn.sel + (syn.marker ? " containing " + syn.marker : "") +
          " matched " + (entry ? entry.count : 0) + " nodes — the fixture did not render this syntax", syn.id);
        continue;
      }
      check(syn.id + ": element rendered", true, null, syn.id);
      compareSpec(syn, entry);
    }

    /* ---- list categories (docs/ui/list-categories.md §1) ------------- */
    console.log("\n== list categories ==");
    {
      const cat = await page.evaluate(() => {
        const li = Array.from(document.querySelectorAll("#viewer-content li"))
          .find((el) => el.hasAttribute("data-nb-category") &&
            /SYN-CATEGORY/.test(el.textContent));
        if (!li) return null;
        const span = li.querySelector(":scope > span.nb-list-category-title");
        const item = Array.from(li.parentElement.children)
          .find((el) => el !== li && /SYN-CATEGORY-ITEM/.test(el.textContent));
        const cs = getComputedStyle(li);
        const ss = span ? getComputedStyle(span) : null;
        return {
          hasAttr: li.hasAttribute("data-nb-category"),
          marker: span && span.getAttribute("data-nb-list-category"),
          text: span && span.textContent,
          hasBox: !!li.querySelector("input"),
          titleWeight: ss && ss.fontWeight,
          titleColor: ss && ss.color,
          titleDisplay: ss && ss.display,
          titleBorderLeft: ss && ss.borderLeftWidth + " " + ss.borderLeftColor,
          titleBg: ss && ss.backgroundColor,
          titleShadow: ss && ss.boxShadow,
          rowListStyle: cs.listStyleType,
          rowMargin: cs.marginTop + " " + cs.marginBottom,
          itemAttr: !!item && item.getAttributeNames().length,
          itemColor: item && getComputedStyle(item).color,
          forced: Array.from(document.styleSheets).some((sheet) => {
            try {
              return Array.from(sheet.cssRules).some((r) =>
                r.conditionText && /forced-colors/.test(r.conditionText) &&
                /nb-list-category-title/.test(r.cssText));
            } catch (_) { return false; }
          }),
        };
      });
      check("list categories: the fixture renders a category row", !!cat,
        cat ? JSON.stringify(cat) : "not found", "list categories");
      if (cat) {
        check("list categories: DOM shape has the marker, title span and no checkbox",
          cat.hasAttr && cat.marker === "1" && cat.text === "Bug SYN-CATEGORY" &&
          !cat.hasBox, JSON.stringify(cat), "list categories");
        check("list categories: neutral band tokens and weight 650",
          cat.titleWeight === "650" && cat.titleDisplay === "flex" &&
          cat.titleColor === "rgb(230, 230, 234)" &&
          cat.titleBorderLeft === "3px rgb(123, 129, 148)" &&
          cat.titleBg === CODE_BG &&
          /inset/.test(cat.titleShadow) && cat.titleShadow.indexOf(BORDER) !== -1,
          JSON.stringify(cat), "list categories");
        check("list categories: row has no bullet and the documented margins",
          cat.rowListStyle === "none" &&
          cat.rowMargin === "8px 4px", JSON.stringify(cat), "list categories");
        check("list categories: section item is untouched and no colour is added",
          cat.itemAttr === 0 && cat.itemColor === "rgb(230, 230, 234)",
          JSON.stringify(cat), "list categories");
        check("list categories: forced-colors block present",
          cat.forced, JSON.stringify(cat), "list categories");
      }
    }

    /* ---- SNAPSHOT layer --------------------------------------------- */
    console.log("\n== snapshot (reader-syntax-baseline.json) ==");
    const newDoc = baselineDoc(measurement);
    let loaded = loadBaseline();
    let oldDoc = loaded.doc || null;
    let abortUpdate = false;

    if (UPDATE) {
      const changes = oldDoc ? baselineDiff(oldDoc, newDoc) : [];
      const unresolved = SYNTAXES
        .filter((s) => !(measurement.entries[s.id] || {}).found)
        .map((s) => s.id);
      const problems = [];
      if (!blocksReady) problems.push("a special block never finished rendering");
      if (unresolved.length) problems.push("unresolved syntaxes: " + unresolved.join(", "));
      if (failed) problems.push(failed + " check(s) failed before the update");
      if (loaded.malformed) problems.push("the existing baseline is malformed: " + loaded.malformed);
      if (problems.length) {
        console.log("  baseline NOT written: the capture is incomplete");
        for (const p of problems) console.log("    - " + p);
        if (changes.length) {
          console.log("  the would-be diff (" + changes.length + "):");
          printChanges(changes);
        }
        check("baseline: --update refused to write an incomplete capture", false,
          problems.join("\n"));
        abortUpdate = true;
        exitCode = 2;
      } else {
        fs.writeFileSync(BASELINE_FILE, JSON.stringify(newDoc, null, 2) + "\n");
        console.log("  baseline written: " + path.relative(PROJ, BASELINE_FILE));
        console.log("  entries: " + Object.keys(newDoc.syntaxes).length +
          ", properties per entry: " + SNAPSHOT_PROPS.length);
        if (!oldDoc) {
          console.log("  (first run: every entry is new)");
        } else if (!changes.length) {
          console.log("  no changes against the previous baseline");
        } else {
          console.log("  changed entries (" + changes.length + "):");
          printChanges(changes);
        }
        oldDoc = newDoc;
        loaded = { doc: newDoc };
      }
    }

    if (loaded.missing) {
      check("baseline: reader-syntax-baseline.json exists", false,
        "no baseline; run node tests/browser/test_reader_syntax_browser.js --update");
    } else if (loaded.malformed) {
      check("baseline: reader-syntax-baseline.json parses", false, loaded.malformed);
    } else if (!abortUpdate) {
      const baseline = UPDATE ? newDoc : oldDoc;
      const problems = headerProblems(baseline, measurement);
      check("baseline: header matches the live run", problems.length === 0, problems.join("\n"));

      const keyProblems = [];
      for (const [id, entry] of Object.entries(baseline.syntaxes)) {
        if (!entry.style) continue;
        const keys = Object.keys(entry.style);
        const missing = SNAPSHOT_PROPS.filter((p) => !keys.includes(p));
        const extra = keys.filter((p) => !SNAPSHOT_PROPS.includes(p));
        if (missing.length || extra.length) {
          keyProblems.push(id + ": missing [" + missing.join(", ") + "], extra [" + extra.join(", ") + "]");
        }
      }
      check("baseline: every entry records exactly the snapshotted properties",
        keyProblems.length === 0, keyProblems.join("\n"));

      if (problems.length === 0) {
        for (const syn of SYNTAXES) {
          compareSnapshot(syn, measurement.entries[syn.id], baseline);
        }
        const known = new Set(SYNTAXES.map((s) => s.id));
        const stale = Object.keys(baseline.syntaxes).filter((id) => !known.has(id));
        check("baseline: no entry names a syntax this suite does not measure", stale.length === 0,
          stale.join(", "));
      } else {
        console.log("  snapshot comparison skipped: the baseline header does not match this run");
      }
    }

    /* ---- SCALE 1.3 pass ---------------------------------------------- */
    console.log("\n== scale 1.3 (reader.md @1.3 column) ==");
    await page.evaluate(() => NB.app.setFontSize("xlarge"));
    await nextFrame(page);
    await nextFrame(page);
    const at13 = await measure(page);
    const scaleOk = at13.fontScale === "1.3" &&
      Math.abs(at13.rootFontSize - 18.2) <= TOLERANCE;
    check("suite: the second pass measures at --font-scale 1.3 and an 18.2 px root",
      scaleOk, "scale " + at13.fontScale + ", root " + at13.rootFontSize);
    if (scaleOk) {
      for (const row of SCALE_13) {
        const entry = at13.entries[row.id];
        if (!entry || !entry.found) {
          check(row.id + " (1.3): element rendered", false,
            "not captured at 1.3: " + row.id, row.id);
          continue;
        }
        assertProps(row.id, "(1.3) " + row.name, entry, row.props);
      }
    }

    /* The html-live frame is sandboxed without allow-same-origin, so its
     * serviceWorker access throws one specific SecurityError inside the
     * frame. That is the sandbox working, not a page fault. */
    const sandboxErrors = pageErrors.filter((e) =>
      /Service worker is disabled because the context is sandboxed/.test(e));
    const realErrors = pageErrors.filter((e) =>
      !/Service worker is disabled because the context is sandboxed/.test(e));
    check("suite: no page errors outside the sandboxed html-live frame",
      realErrors.length === 0,
      realErrors.slice(0, 3).join("\n") +
      (realErrors.length ? "" : "\n(ignored " + sandboxErrors.length + " sandboxed serviceWorker error(s))"));

    /* ---- per-syntax table ------------------------------------------- */
    console.log("\n" + "=".repeat(66));
    console.log("per-syntax summary");
    console.log("=".repeat(66));
    let failingSyntaxes = 0;
    for (const syn of SYNTAXES) {
      const row = perSyntax.get(syn.id);
      const total = row.ok + row.fail;
      if (row.fail) failingSyntaxes++;
      const status = row.fail ? "FAIL" : (total ? "PASS" : "----");
      const detail = row.fail
        ? row.fail + " of " + total + " failed"
        : total + " checks";
      console.log("  " + status + "  " + (syn.label + " ").padEnd(30, ".") + " " + detail);
    }
    console.log("  " + SYNTAXES.length + " syntaxes, " +
      (SYNTAXES.length - failingSyntaxes) + " clean");
    console.log("  global (container, boot, baseline): " + globalOk + " ok, " + globalFail + " failed");
    console.log("  total: " + passed + " ok, " + failed + " failed");

    if (failed && serverLog) console.log(serverLog.slice(-3000));
  } catch (err) {
    failed++;
    console.log("  FAIL suite crashed: " + String((err && err.stack) || err));
  } finally {
    if (browser) await browser.close();
    if (child) {
      child.kill("SIGTERM");
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 3000);
        child.once("exit", () => { clearTimeout(timer); resolve(); });
        if (child.exitCode !== null) { clearTimeout(timer); resolve(); }
      });
    }
    if (fixture) {
      try { fs.rmSync(fixture.tmp, { recursive: true, force: true }); } catch (_) { /* best effort */ }
    }
  }

  console.log("\n" + "=".repeat(60));
  if (failed) {
    console.log("RESULT: FAIL  (" + passed + " ok, " + failed + " failed)");
    process.exit(exitCode || 1);
  }
  if (exitCode) {
    console.log("RESULT: SETUP FAILED  (" + passed + " ok, no checks failed)");
    process.exit(exitCode);
  }
  console.log("RESULT: PASS  (" + passed + " ok, 0 failed)");
  process.exit(0);
}

main();
