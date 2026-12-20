/* Control matrix: every control in the app, in a real browser.
 *
 * Two phases over one server and one page:
 *
 *   discover -- crawl each surface in each of its states, enumerate every
 *               control in document order, and write matrix/controls-crawl.json.
 *   drive    -- for every row in matrix/controls.json, boot the row's state,
 *               run the universal assertions U1-U9, then the row's own
 *               expect, and report one line per failure.
 *
 * The gate fails on an unclassified discovered key (G1), a stale row (G2), a
 * behaviour anchor that does not resolve (G3), a per-state count outside the
 * baseline (G4), or any assertion failure (G5). G6 names a discovered control
 * that is hidden in every state and that no row's reveal reaches: dead markup,
 * reported as a finding and never counted as a failure on its own.
 *
 * Run:  npm run test:browser:controls           (4 shards through run_controls_shards.js)
 *       SHARD=2/4 npm run test:browser:controls:one
 * Env:  PORT (default 5099, or 5110+N when SHARD is set), CHROMIUM_PATH,
 *       SURFACES (comma-separated allow-list), SHARD=i/N, FIXTURE_DIR, APP_DIR
 *       (a scratch app copy, for the sabotage proof), PORT_BASE (the shard
 *       runner's first port).
 * Debug: CRAWL_ONLY=1 prints the crawl and stops; GATE_ONLY=1 stops after the
 *        gate; CRAWL_OUT / ROWS_FILE point at a scratch pair so a subset run
 *        does not rewrite the committed files.
 *
 * SHARD=i/N splits the surfaces across N processes, by row count, with a port
 * and a fixture directory of its own. Each shard crawls only its own surfaces
 * and writes matrix/controls-crawl.shard<i>.json; run_controls_shards.js merges
 * the shard crawls and the gate lines back into one.
 *
 * The crawl is regenerated on every run and committed, so a discovery diff is
 * reviewable. The rows are read, never written, here.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const playwright = require("playwright");
const { findChromium } = require("./chromium");

const PROJ = path.resolve(__dirname, "..", "..");
/* The app under test. APP_DIR names a scratch copy: the sabotage proof in
 * docs/testing/control-matrix.md comments out one handler in a copy of
 * static/js/settings.js and drives that copy. */
const APP_DIR = process.env.APP_DIR ? path.resolve(process.env.APP_DIR) : PROJ;
const PY = path.join(PROJ, ".venv_" + os.hostname(), "bin", "python");

/* SHARD=i/N runs the i-th of N surface shards. A shard owns a port and a
 * fixture directory; two shards that shared either would fight. */
const SHARD_SPEC = (process.env.SHARD || "").trim();
const SHARD = (() => {
  const m = /^(\d+)\s*\/\s*(\d+)$/.exec(SHARD_SPEC);
  if (!m) return null;
  return { index: Number(m[1]), count: Number(m[2]) };
})();
if (SHARD && (SHARD.index < 1 || SHARD.index > SHARD.count)) {
  console.error("SHARD must be i/N with 1 <= i <= N: " + SHARD_SPEC);
  process.exit(2);
}
const PORT = Number(process.env.PORT || (SHARD ? 5110 + SHARD.index : 5099));
const BASE = "http://127.0.0.1:" + PORT;
const CHROMIUM_PATH = process.env.CHROMIUM_PATH || findChromium();
const VIEW = { width: 1280, height: 800 };

const MATRIX_DIR = path.join(__dirname, "matrix");
/* A subset run must not overwrite the committed inventory: only a full run
 * (or an explicit CRAWL_OUT) writes matrix/controls-crawl.json. */
const SUBSET = !!String(process.env.SURFACES || "").trim();
const CRAWL_SHARDED = !!(SHARD && SHARD.count > 1);
const CRAWL_TO_TMP = CRAWL_SHARDED || SUBSET;
const CRAWL_FILE = process.env.CRAWL_OUT || path.join(
  CRAWL_TO_TMP ? os.tmpdir() : MATRIX_DIR,
  CRAWL_SHARDED ? "nb-controls-crawl-shard" + SHARD.index + ".json"
    : SUBSET ? "nb-controls-crawl-subset-" + process.pid + ".json"
      : "controls-crawl.json");
const ROWS_FILE = process.env.ROWS_FILE || path.join(MATRIX_DIR, "controls.json");
const SPEC_FILE = path.join(PROJ, "docs", "testing", "behaviour-spec.md");

/* Every surface in docs/testing/control-matrix.md §7, in the order the doc
 * lists them. A surface without a recipe is a hard error, so a typo in
 * SURFACES can never silently run nothing. */
const ALL_SURFACES = [
  "shell", "tree", "tabs", "activity-bar", "side-panels", "dialogs", "settings",
  "reader", "edit-bar", "table-editor", "list-editor", "layout-editor",
  "designers", "ai-panel", "export", "mobile", "lightbox", "pwa",
];
/* Every surface with a recipe. A subset run names SURFACES. */
const DEFAULT_SURFACES = ALL_SURFACES.slice();
/* The stage-1 surfaces boot with ?file=Welcome.md and let the saved
 * workspace state add its tabs; their discovered counts are pinned to that.
 * A stage-2 state boots straight at its own active file, so the note the
 * state is about is the note on screen. */
const STAGE1_SURFACES = ["shell", "tree", "tabs", "activity-bar", "side-panels",
  "dialogs", "settings"];

/* The discovered selector, in the order docs/testing/control-matrix.md §2
 * lists it, plus the two element kinds this app makes clickable without any of
 * those attributes: tree rows ([role=treeitem]) and the inline bookmark star
 * (.tree-star). Both are declared in the crawl's meta.selectors. */
const DISCOVER_SELECTORS = [
  "button", '[role="button"]', '[role="switch"]', '[role="checkbox"]',
  '[role="menuitem"]', '[role="menuitemcheckbox"]', '[role="radio"]',
  '[role="tab"]', '[role="option"]', "input", "select", "textarea",
  "a[href]", "[data-act]", '[contenteditable="true"]',
  '[role="treeitem"]', ".tree-star",
];

/* Exclusions, stated in meta.excluded so each one is a decision.
 *
 * `but` re-includes a control from inside an excluded subtree: rendered prose
 * is not a control, but the Copy / Copy-image buttons the renderer appends to
 * a fence are, and they must not be lost to a blanket rule. */
const EXCLUSIONS = [
  { selector: "#viewer-content *",
    but: "button, [role=\"button\"], [data-act], input, select, textarea",
    reason: "rendered prose is not a control; test_reader_syntax_browser.js owns its links. The buttons the renderer adds to a fence stay discovered" },
  { selector: '[tabindex="-1"]:not([role]):not(button):not(a):not(input):not(select):not(textarea):not([data-act])',
    reason: "inert focus containers; a tabindex=-1 button (the tab close button) is still a control" },
  { selector: "#lightbox *", reason: "the lightbox surface owns its own overlays" },
  { selector: ".mobile-icon, #mobile-title, #mobile-capture, #mobile-more, #mobile-home, #back-btn, #activity-more-btn",
    reason: "phone chrome; the mobile surface owns these" },
  { selector: "#side-panel .tree-more",
    reason: "phone-only row action (style.css hides it on desktop); right-click opens the desktop menu" },
  { selector: 'input[type="file"]',
    reason: "a file input is never painted; its visible button (#ai-attach) is the control and is driven" },
  { selector: "#auth-overlay *", reason: "the auth surface owns its own overlay" },
];

/* ---------------------------------------------------------------- fixture */

const NOTES = {
  "Welcome.md": "# Welcome\n\nRoot note with a needle line.\n",
  "Inbox.md": "# Inbox\n\nCapture target.\n",
  "notes/a.md": "# Note A\n\nAn alpha needle line in a subfolder.\n",
  "notes/b.md": "# Note B\n\nA beta needle line with #tag here.\n",
  "notes/deep/another-note.md": "# Another\n\nDeep note.\n",
  "long/this-is-a-very-long-file-name-that-must-survive-in-the-tree.md":
    "# Long name\n\nBody.\n",
  "tags/tagged.md": "# Tagged\n\n#alpha #beta\n",
};
for (let i = 1; i <= 13; i++) {
  NOTES["many/" + String(i).padStart(2, "0") + ".md"] =
    "# Tab " + i + "\n\nBody " + i + ".\n";
}
const TREE_FOLDERS = ["many", "notes", "notes/deep", "long", "tags"];
const MANY_TABS = Object.keys(NOTES).filter((p) => p.startsWith("many/"));

/* Stage-2 fixtures. They are per-state `notes` entries, never added to NOTES:
 * the stage-1 surfaces' discovered counts are pinned to those bytes. */
const RICH = "rich.md";
const RICH_SRC = [
  "# Rich note",
  "",
  "A paragraph with **bold** and `code`.",
  "",
  "- one",
  "- two",
  "",
  "| a | b |",
  "| --- | --- |",
  "| 1 | 2 |",
  "",
  "```js",
  "const x = 1;",
  "```",
  "",
  "```math",
  "x^2 + y^2",
  "```",
  "",
  "```mermaid",
  "flowchart LR",
  "  A[Note] --> B[Render]",
  "```",
  "",
  "```dot",
  "digraph G {",
  "  A -> B;",
  "}",
  "```",
  "",
  "```wavedrom",
  "{signal: [{name: 'clk', wave: 'p...'}]}",
  "```",
  "",
  "```svg",
  "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 20 20\"><circle cx=\"10\" cy=\"10\" r=\"8\"/></svg>",
  "```",
  "",
].join("\n");

const MERMAID_SRC = "# Mermaid\n\n" + noteFence("mermaid",
  "flowchart LR\n  A[Note] --> B[Render]");
const MERMAID_CLASS_SRC = "# Class\n\n" + noteFence("mermaid",
  "classDiagram\n  class Note {\n    +String path\n  }\n  Note --> Renderer");
const DOT_SRC = "# Graph\n\n" + noteFence("dot",
  "digraph G {\n  rankdir=LR;\n  A [label=\"Note\"];\n  A -> B [label=\"renders\"];\n}");
const WAVEDROM_SRC = "# Timing\n\n" + noteFence("wavedrom",
  "{signal: [{name: 'clk', wave: 'p.....'}, {name: 'data', wave: 'x.345x'}]}");
const MERMAID_SEQ_SRC = "# Sequence\n\n" + noteFence("mermaid",
  "sequenceDiagram\n  participant U as User\n  U->>U: hello");
const MERMAID_PIE_SRC = "# Pie\n\n" + noteFence("mermaid",
  "pie title Notes\n  \"Ideas\" : 40\n  \"Tasks\" : 60");
const SVG_NOTE_SRC = "# SVG\n\n" + noteFence("svg",
  "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 20 20\"><circle cx=\"10\" cy=\"10\" r=\"8\"/></svg>");

/* Tables at the schema's edges. */
const TABLE_EMPTY_SRC = "# Empty table\n\n| a | b |\n| --- | --- |\n|  |  |\n";
const TABLE_ONE_SRC = "# One cell\n\n| x |\n| --- |\n| 1 |\n";
const TABLE_RAGGED_SRC = "# Ragged\n\n| a | b | c |\n| --- | --- | --- |\n| 1 |\n| 1 | 2 | 3 |\n";
const TABLE_WIDE_SRC = "# Wide\n\n|" +
  Array.from({ length: 12 }, (_, i) => " c" + (i + 1) + " |").join("") + "\n|" +
  Array.from({ length: 12 }, () => " --- |").join("") + "\n|" +
  Array.from({ length: 12 }, (_, i) => " " + (i + 1) + " |").join("") + "\n";

/* Lists at the shapes the editor names. */
const LIST_FLAT_SRC = "# Flat\n\n- alpha\n- beta\n- gamma\n";
const LIST_NESTED_SRC = "# Nested\n\n- alpha\n  - alpha one\n  - alpha two\n- beta\n";
const LIST_MIXED_SRC = "# Mixed\n\n- [ ] open task\n- [x] done task\n- plain item\n";
const LIST_LONG_SRC = "# Long\n\n" +
  Array.from({ length: 30 }, (_, i) => "- item " + (i + 1)).join("\n") + "\n";

/* Layout-editor notes: every row kind, and a long block list. */
const LAYOUT_MIXED_SRC = [
  "# Heading",
  "",
  "Intro paragraph.",
  "",
  "Setext heading",
  "==============",
  "",
  "* one",
  "* two",
  "",
  "---",
  "",
  "```mermaid",
  "flowchart TD",
  "  A-->B",
  "```",
  "",
  "Final paragraph.",
].join("\n") + "\n";
const LAYOUT_LONG_SRC = "# Long layout\n\n" +
  Array.from({ length: 30 }, (_, i) => "Paragraph " + (i + 1) + ".").join("\n\n") +
  "\n";
const LAYOUT_NESTED_SRC = "# Nested\n\n" +
  "- item one\n" +
  "  - child one\n" +
  "- item two\n\n" +
  "> quoted block\n\n" +
  "```c\nint x;\n```\n";


function writeTree(root, files) {
  fs.mkdirSync(root, { recursive: true });
  for (const [rel, body] of Object.entries(files)) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
  }
}

/* A fixed path, not mkdtemp: the workspace row's accessible name contains the
 * data directory, and a random component would churn the committed crawl.
 * FIXTURE_DIR names another one, so a sabotage run or a shard can go beside a
 * full run; a shard always gets its own, or two shards would rewrite each
 * other's files. */
const tmp = process.env.FIXTURE_DIR || path.join(os.tmpdir(),
  "nb-controls-matrix" + (SHARD ? "-s" + SHARD.index : ""));
const DATA = path.join(tmp, "notebook");
const CONFIG = path.join(tmp, "config");
const ADMIN_PW = "matrix-admin-pw";
/* The admin fixture also carries a viewer password, so the Security tab's
 * viewer Remove/Save controls exist in that state (§7 has no viewer-auth
 * state for this surface). */
const VIEWER_PW = "matrix-viewer-pw";

function writeFixtureFiles(entry) {
  fs.rmSync(tmp, { recursive: true, force: true });
  writeTree(DATA, Object.assign({}, NOTES, entry.notes || {}));
  fs.mkdirSync(CONFIG, { recursive: true });
  fs.writeFileSync(path.join(CONFIG, "config.json"),
    JSON.stringify(Object.assign({}, entry.config || {}), null, 2) + "\n");
  const wsState = Object.assign({
    openFiles: ["Welcome.md"],
    activeFile: "Welcome.md",
  }, entry.workspaceState || {});
  fs.writeFileSync(path.join(CONFIG, "state.json"), JSON.stringify({
    version: 1,
    states: { default: wsState },
    revs: { default: 1 },
  }, null, 2) + "\n");
  /* config/ai.json exists only when a state declares one. It carries the
   * agent profile (or provider list) that state's controls are built from. */
  if (entry.aiConfig) {
    fs.writeFileSync(path.join(CONFIG, "ai.json"),
      JSON.stringify(entry.aiConfig, null, 2) + "\n");
  }
}

/* A debounced POST from the page that was just navigated away can still land
 * after the rewrite above. Write, wait, and rewrite once more if the server
 * touched either file; the row then starts from a fixture it owns. */
async function resetFixture(entry) {
  const cfgFile = path.join(CONFIG, "config.json");
  const stateFile = path.join(CONFIG, "state.json");
  const authFile = path.join(CONFIG, "auth.json");
  for (let attempt = 0; attempt < 2; attempt++) {
    writeFixtureFiles(entry);
    const cfg = fileBytes(cfgFile);
    const state = fileBytes(stateFile);
    await sleep(80);
    if (fileBytes(cfgFile) === cfg && fileBytes(stateFile) === state &&
        !fs.existsSync(authFile)) return;
  }
  writeFixtureFiles(entry);
}

/* --------------------------------------------------------- page-side code */

/* Installed with addInitScript so the rejection counter exists before any
 * module runs. U1 reads this counter per row. */
function initScript() {
  window.__nbMatrix = { rejections: 0, reset() { this.rejections = 0; } };
  window.addEventListener("unhandledrejection", () => {
    window.__nbMatrix.rejections++;
  });
  /* Teardown guard. A page that is about to be replaced must not start an API
   * write: the app debounces config and workspace-state saves, and a save that
   * fires during the next fixture rewrite would repaint the next row (or the
   * next state) with the previous one's settings. Marking the page as leaving
   * before the navigation makes every later API call a no-op. */
  window.__nbMatrixLeaving = false;
  const nativeFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    const url = typeof input === "string" ? input : (input && input.url) || "";
    if (window.__nbMatrixLeaving && url.indexOf("/api/") !== -1) {
      return Promise.reject(new Error("controls-matrix teardown"));
    }
    return nativeFetch(input, init);
  };
}

/* One crawl call. Identity, accessible name, reachability data and a stable
 * CSS selector all come from the live DOM. */
function pageCrawl({ rootSel, selectors, exclusions, tmpPrefix }) {
  const SEL = selectors.join(",");
  const firstClass = (el) => {
    const c = el.className;
    return typeof c === "string" && c.trim() ? c.trim().split(/\s+/)[0] : el.tagName.toLowerCase();
  };
  const roleOf = (el) => {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit.trim();
    const tag = el.tagName.toLowerCase();
    if (tag === "button") return "button";
    if (tag === "a") return "link";
    if (tag === "select") return "combobox";
    if (tag === "textarea") return "textbox";
    if (tag === "input") {
      const t = (el.type || "text").toLowerCase();
      if (t === "checkbox") return "checkbox";
      if (t === "radio") return "radio";
      if (t === "range") return "slider";
      if (t === "number") return "spinbutton";
      if (t === "file") return "button";
      return "textbox";
    }
    return "generic";
  };
  const nameOf = (el) => {
    /* The workspace row's name carries the data directory; keep it out of the
     * key so the committed crawl does not depend on where the fixture lives. */
    const clean = (t) => (tmpPrefix ? t.split(tmpPrefix).join("<tmp>") : t);
    const label = el.getAttribute("aria-label");
    if (label && label.trim()) return clean(label.trim());
    const by = el.getAttribute("aria-labelledby");
    if (by) {
      const t = by.split(/\s+/).map((id) => {
        const n = document.getElementById(id);
        return n ? n.textContent : "";
      }).join(" ").replace(/\s+/g, " ").trim();
      if (t) return t;
    }
    if (el.labels && el.labels.length) {
      const t = Array.from(el.labels).map((l) => l.textContent)
        .join(" ").replace(/\s+/g, " ").trim();
      if (t) return t;
    }
    const text = clean((el.textContent || "").replace(/\s+/g, " ").trim());
    if (text) return text;
    const ph = el.getAttribute("placeholder");
    if (ph && ph.trim()) return ph.trim();
    const title = el.getAttribute("title");
    if (title && title.trim()) return title.trim();
    if (el.value && String(el.value).trim()) return String(el.value).trim();
    return "";
  };
  const regionOf = (el) => {
    let a = el.parentElement;
    while (a && a !== document.documentElement) {
      if (a.id && a.id !== "app") return "#" + a.id;
      if (a.dataset && a.dataset.path) {
        return "." + firstClass(a) + '[data-path="' + a.dataset.path + '"]';
      }
      if (a.dataset && a.dataset.view) return '[data-view="' + a.dataset.view + '"]';
      if (a.classList && a.classList.contains("side-panel")) return "#side-panel";
      a = a.parentElement;
    }
    return "body";
  };
  const cssPath = (el) => {
    const parts = [];
    let n = el;
    while (n && n.nodeType === 1 && n !== document.documentElement) {
      if (n.id) { parts.unshift("#" + CSS.escape(n.id)); break; }
      let sel = n.tagName.toLowerCase();
      const d = n.dataset || {};
      if (d.path) sel += '[data-path="' + d.path.replace(/["\\]/g, "\\$&") + '"]';
      else if (d.act) sel += '[data-act="' + d.act.replace(/["\\]/g, "\\$&") + '"]';
      else if (d.view) sel += '[data-view="' + d.view.replace(/["\\]/g, "\\$&") + '"]';
      else if (d.tab) sel += '[data-tab="' + d.tab.replace(/["\\]/g, "\\$&") + '"]';
      const parent = n.parentElement;
      if (parent) {
        const same = Array.from(parent.children).filter((c) => c.tagName === n.tagName);
        if (same.length > 1) sel += ":nth-of-type(" + (same.indexOf(n) + 1) + ")";
      }
      parts.unshift(sel);
      n = n.parentElement;
    }
    return parts.join(" > ");
  };
  const visibleOf = (el) => {
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") return false;
    return el.getClientRects().length > 0;
  };
  const hiddenByOf = (el) => {
    let a = el.parentElement;
    while (a && a !== document.documentElement) {
      if (a.hidden) return a.id ? "#" + a.id : "." + firstClass(a);
      const cs = getComputedStyle(a);
      if (cs.display === "none") return a.id ? "#" + a.id : "." + firstClass(a);
      a = a.parentElement;
    }
    return null;
  };
  const sectionOf = (el) => {
    const s = el.closest(".settings-section");
    return s ? s.dataset.section : null;
  };

  const roots = rootSel ? Array.from(document.querySelectorAll(rootSel)) : [];
  if (rootSel && roots.length === 0) {
    return { error: "root not found: " + rootSel, controls: [] };
  }
  const excluded = (el) => {
    for (const ex of exclusions) {
      try {
        if ((el.matches(ex.sel) || el.closest(ex.sel)) &&
            !(ex.but && el.matches(ex.but))) return ex;
      } catch (_) { /* invalid selector in the table: skip */ }
    }
    return null;
  };
  const used = new Set();
  const controls = [];
  for (const el of document.querySelectorAll(SEL)) {
    if (roots.length && !roots.some((r) => r === el || r.contains(el))) continue;
    if (excluded(el)) continue;
    const tag = el.tagName.toLowerCase();
    const role = roleOf(el);
    const name = nameOf(el);
    const region = regionOf(el);
    let key;
    if (el.id && !used.has("id:" + el.id)) key = "id:" + el.id;
    else if (el.dataset && el.dataset.act) {
      key = "act:" + region + ":" + el.dataset.act +
        (el.dataset.path ? ":" + el.dataset.path : "") +
        (el.dataset.view ? ":" + el.dataset.view : "");
    } else if (el.dataset && el.dataset.view) key = "view:" + region + ":" + el.dataset.view;
    else if (el.dataset && el.dataset.tab) key = "tab:" + region + ":" + el.dataset.tab;
    else if (el.dataset && el.dataset.path) key = "path:" + region + ":" + el.dataset.path;
    else key = "name:" + region + ":" + role + ":" + JSON.stringify(name);
    if (used.has(key)) {
      let n = 2;
      while (used.has(key + "~" + n)) n++;
      key = key + "~" + n;
    }
    used.add(key);
    let kind = "action";
    const type = (el.type || "").toLowerCase();
    if (role === "switch" || role === "checkbox" || (tag === "input" && type === "checkbox")) {
      kind = "toggle";
    } else if (role === "radio" || role === "tab" || role === "option" || tag === "select") {
      kind = "choice";
    } else if (tag === "textarea" || tag === "input" || el.isContentEditable ||
               el.getAttribute("contenteditable") === "true") {
      kind = "field";
    }
    controls.push({
      key, selector: cssPath(el), tag, role, name, region, kind,
      cls: firstClass(el),
      controls: el.getAttribute("aria-controls"),
      visible: visibleOf(el),
      disabled: !!el.disabled || el.getAttribute("aria-disabled") === "true" ||
        !!el.closest("[disabled]"),
      hiddenBy: hiddenByOf(el),
      section: sectionOf(el),
      /* The state the fixture starts the control in. A choice already at its
       * value is a genuine no-op, and the row says so instead of pretending
       * the gesture proved something (U10). */
      checked: typeof el.checked === "boolean" ? el.checked : null,
      pressed: el.getAttribute("aria-pressed"),
      selected: el.getAttribute("aria-selected"),
      options: tag === "select" ? el.options.length : null,
    });
  }
  return { error: null, controls };
}

/* ------------------------------------------------------- effect probe (U10) */

/* Everything U10 compares around a gesture, read in one page call. A control
 * whose handler was deleted changes nothing here and nothing in the mutation
 * or request log, so the row fails instead of passing on an `expect: null`. */
function effectSnapshot(sel) {
  const pathOf = (n) => {
    if (!n || n.nodeType !== 1) return null;
    if (n.id) return "#" + n.id;
    const parts = [];
    let a = n;
    let depth = 0;
    while (a && a.nodeType === 1 && a !== document.documentElement && depth++ < 8) {
      const cls = typeof a.className === "string" && a.className.trim()
        ? "." + a.className.trim().split(/\s+/).slice(0, 2).join(".") : "";
      parts.unshift(a.tagName.toLowerCase() + cls);
      a = a.parentElement;
    }
    return parts.join(">");
  };
  const el = document.querySelector(sel);
  let control = null;
  if (el) {
    const attrs = [];
    for (const a of el.attributes) {
      if (/^aria-/.test(a.name) ||
          /^(checked|selected|value|class|data-state|data-mode|data-act|data-view|data-tab|data-path|data-tag|data-tag-color|title)$/.test(a.name)) {
        attrs.push(a.name + "=" + a.value);
      }
    }
    control = {
      attrs: attrs.sort().join("|"),
      checked: typeof el.checked === "boolean" ? el.checked : null,
      value: typeof el.value === "string" ? el.value : null,
    };
  }
  const hidden = [];
  for (const n of document.querySelectorAll("[hidden]")) {
    hidden.push(n.id || (typeof n.className === "string"
      ? String(n.className).trim().split(/\s+/)[0] : "") || n.tagName);
  }
  hidden.sort();
  const dialogs = Array.from(document.querySelectorAll(
    '[role="dialog"], [role="menu"], .settings-modal, .table-editor-modal, ' +
    '.list-editor-modal, .export-modal, .context-menu'))
    .filter((n) => !n.hidden && n.getClientRects().length)
    .map(pathOf).sort();
  const scroll = {};
  const addBox = (n) => {
    if (!n) return;
    const key = n.id ? "#" + n.id
      : "." + (String(n.className).trim().split(/\s+/)[0] || n.tagName);
    scroll[key] = n.scrollTop + "," + n.scrollLeft;
  };
  addBox(document.scrollingElement);
  for (const s of ["#sidebar", "#file-tree", "#tab-list", "#viewer",
    "#viewer-content", "#ai-chat-log", "#side-panel", ".settings-body",
    ".table-editor-modal", ".list-editor-modal", ".export-modal"]) {
    addBox(document.querySelector(s));
  }
  if (el) {
    let a = el.parentElement;
    let depth = 0;
    while (a && a !== document.documentElement && depth++ < 12) {
      const cs = getComputedStyle(a);
      if (/(auto|scroll)/.test(cs.overflowX) || /(auto|scroll)/.test(cs.overflowY)) {
        addBox(a);
      }
      a = a.parentElement;
    }
  }
  /* A canvas draws without touching the DOM: the graph view and the diagram
   * designers are canvas apps, so their zoom, fit and tool controls would have
   * no channel at all. A 24x24 downscale is hashed per visible canvas. */
  const canvases = [];
  for (const c of document.querySelectorAll("canvas")) {
    if (!c.getClientRects().length) continue;
    try {
      const off = document.createElement("canvas");
      off.width = 24; off.height = 24;
      const g = off.getContext("2d");
      g.drawImage(c, 0, 0, 24, 24);
      const d = g.getImageData(0, 0, 24, 24).data;
      let hash = 0;
      for (let i = 0; i < d.length; i += 3) {
        hash = (hash * 31 + d[i] + d[i + 1] + d[i + 2]) | 0;
      }
      canvases.push((c.id || c.className) + "=" + hash + "@" + c.width + "x" + c.height);
    } catch (_) {
      canvases.push((c.id || c.className) + "=unreadable");
    }
  }
  const ae = document.activeElement;
  return {
    control, hidden: hidden.join(","), dialogs: dialogs.join(","), scroll,
    canvas: canvases.sort().join("|"),
    focus: pathOf(ae), focusSelf: !!el && ae === el,
  };
}

/* The mutation half of U10, armed just before the gesture and stopped after
 * the observation window.
 *
 * A write that changes nothing is not an effect: the app has document-level
 * click handlers that re-set an attribute to the value it already had (the
 * phone chrome sets `aria-expanded="false"` on every click), and counting those
 * would make every row's mutation channel green. The observer compares the old
 * value, so a redundant write is dropped. */
function armMutationProbe() {
  const prev = window.__nbEffect;
  if (prev && prev.obs) prev.obs.disconnect();
  const st = { count: 0, samples: [], obs: null };
  window.__nbEffect = st;
  st.obs = new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === "attributes") {
        if (m.attributeNamespace) continue;
        const now = m.target.getAttribute(m.attributeName);
        if (now === m.oldValue) continue;
      } else if (m.type === "characterData") {
        if (m.target.data === m.oldValue) continue;
      }
      st.count++;
      if (st.samples.length < 4) {
        const t = m.target;
        st.samples.push(m.type + ":" + (t && t.nodeType === 1
          ? (t.id ? "#" + t.id : t.tagName.toLowerCase()) : "text"));
      }
    }
  });
  st.obs.observe(document, {
    childList: true, attributes: true, attributeOldValue: true,
    characterData: true, characterDataOldValue: true, subtree: true,
  });
}

function stopMutationProbe() {
  const st = window.__nbEffect || { count: 0, samples: [], obs: null };
  if (st.obs) st.obs.disconnect();
  return { count: st.count, samples: st.samples };
}



/* One recipe per surface: the anchor U6 watches, and the states §7 names.
 * A state is a fixture (config / workspace state), an optional setup gesture,
 * and the crawl root. `setup` runs after the page is ready. */
const SURFACE_RECIPES = {
  shell: {
    anchor: "#topbar",
    states: [
      { id: "desktop-auth-off", root: "#topbar" },
      { id: "desktop-admin", root: "#topbar", admin: true },
      { id: "dark", root: "#topbar", config: { theme: "dark" } },
    ],
  },
  tree: {
    anchor: "#sidebar",
    states: [
      { id: "desktop-auth-off", root: "#sidebar" },
      { id: "desktop-admin", root: "#sidebar", admin: true },
      { id: "dark", root: "#sidebar", config: { theme: "dark" } },
      { id: "menu-open", root: "#nb-menu", setup: (page) => openTreeMenu(page, "notes/a.md") },
      { id: "row-hover", root: "#sidebar", setup: (page) => hoverTreeRow(page, "notes/a.md") },
      /* §7 names rename-inline. This app has no inline rename: rename is the
       * native prompt behind Rename / Move…, so the state exposes the same DOM
       * as desktop-auth-off. Declared here rather than dropped. */
      { id: "rename-inline", root: "#sidebar" },
    ],
  },
  tabs: {
    anchor: "#tab-bar",
    states: [
      { id: "desktop-auth-off", root: "#tab-bar" },
      { id: "desktop-admin", root: "#tab-bar", admin: true },
      { id: "dark", root: "#tab-bar", config: { theme: "dark" } },
      { id: "pinned", root: "#tab-bar",
        workspaceState: { openFiles: ["Welcome.md", "notes/a.md", "Inbox.md"],
          pinnedFiles: ["Welcome.md"], activeFile: "notes/a.md" } },
      { id: "overflow", root: "#tab-bar",
        workspaceState: { openFiles: MANY_TABS.concat(["Welcome.md"]),
          pinnedFiles: [], activeFile: MANY_TABS[MANY_TABS.length - 1] } },
      { id: "strip-hidden", root: "#tab-bar", config: { hideTabBar: true },
        workspaceState: { openFiles: ["Welcome.md", "notes/a.md"], activeFile: "Welcome.md" } },
    ],
  },
  "activity-bar": {
    anchor: "#activity-bar",
    states: [
      { id: "desktop-auth-off", root: "#activity-bar, #activity-bar-right" },
      { id: "desktop-admin", root: "#activity-bar, #activity-bar-right", admin: true },
      { id: "dark", root: "#activity-bar, #activity-bar-right", config: { theme: "dark" } },
      /* hideTopbar is part of this fixture so the rail's second workspace
       * mount (#workspace-rail-btn, shown only while the topbar is hidden) is
       * reachable; §7's state list has no separate topbar-hidden state. */
      { id: "rail-hidden-controls", root: "#activity-bar, #activity-bar-right",
        config: { sidebarHidden: ["tags", "recent"], hideTopbar: true } },
    ],
  },
  "side-panels": {
    anchor: ".side-panel-view:not([hidden])",
    states: [
      { id: "search", root: '[data-view="search"]', anchor: '[data-view="search"]',
        setup: (page) => openView(page, "search") },
      { id: "tags", root: '[data-view="tags"]', anchor: '[data-view="tags"]',
        setup: (page) => openView(page, "tags") },
      { id: "graph", root: "#graph-view", anchor: "#graph-view",
        setup: (page) => openGraph(page) },
      /* The chip (with its Close button) paints only while a node is
       * selected; §7 declares no state for it, so this one clicks a node. */
      { id: "graph/selected", root: "#graph-view", anchor: "#graph-view",
        setup: (page) => selectGraphNode(page) },
      /* The error card, with its Retry action, needs the fetch to fail. */
      { id: "graph/error", root: "#graph-view", anchor: "#graph-view",
        failRoutes: ["**/api/graph*"], setup: (page) => openGraph(page) },
      { id: "bookmarks", root: '[data-view="bookmarks"]', anchor: '[data-view="bookmarks"]',
        workspaceState: { openFiles: ["Welcome.md", "notes/a.md"],
          bookmarks: ["notes/a.md"], activeFile: "Welcome.md" },
        setup: (page) => openView(page, "bookmarks") },
      { id: "outline", root: '[data-view="outline"]', anchor: '[data-view="outline"]',
        setup: (page) => openView(page, "outline") },
      { id: "tabs-view", root: '[data-view="tabs"]', anchor: '[data-view="tabs"]',
        workspaceState: { openFiles: ["Welcome.md", "notes/a.md"], activeFile: "notes/a.md" },
        setup: (page) => openView(page, "tabs") },
      { id: "sessions", root: '[data-view="sessions"]', anchor: '[data-view="sessions"]',
        setup: (page) => openView(page, "sessions") },
    ],
  },
  dialogs: {
    anchor: "#editor-pane",
    states: [
      { id: "new-note", root: "#nb-menu", setup: (page) => openTreeMenu(page, "notes/a.md") },
      { id: "new-folder", root: "#nb-menu", setup: (page) => openTreeMenu(page, "notes/a.md") },
      { id: "rename", root: "#nb-menu", setup: (page) => openTreeMenu(page, "notes/a.md") },
      { id: "delete", root: "#nb-menu", setup: (page) => openTreeMenu(page, "notes/a.md") },
      { id: "tag", root: "#tag-dialog",
        setup: async (page) => {
          await openView(page, "tags");
          await page.click("#tags-add");
          await page.waitForSelector("#tag-dialog:not([hidden])", { timeout: 5000 });
        } },
      { id: "workspace", root: "#workspace-dialog",
        setup: async (page) => {
          await openSettings(page);
          await page.click('.settings-nav-item[data-tab="workspaces"]');
          await page.click("#settings-workspace-add");
          await page.waitForSelector("#workspace-dialog:not([hidden])", { timeout: 5000 });
        } },
      { id: "session", root: "#session-dialog",
        setup: async (page) => {
          await openView(page, "sessions");
          await page.click(".session-add");
          await page.waitForSelector("#session-dialog:not([hidden])", { timeout: 5000 });
        } },
    ],
  },
  settings: {
    anchor: ".settings-modal",
    states: [
      { id: "auth-off", root: "#settings-overlay", setup: (page) => openSettings(page) },
      { id: "admin", root: "#settings-overlay", admin: true,
        setup: (page) => openSettings(page) },
      /* An existing AI provider open for edit: Cancel and Save-as paint only
       * while aiEditingName is set (§7 declares no such state). */
      { id: "provider-edit", root: "#settings-overlay", admin: true,
        aiConfig: { servers: [{ name: "local", base_url: "http://127.0.0.1:9", model: "stub" }],
          default: "local" },
        setup: async (page) => {
          await openSettings(page);
          await settingsTab(page, "ai");
          const edit = page.locator(".settings-ai-edit");
          if (await edit.count() === 0) throw new Error("no AI provider row to edit");
          await tap(edit.first());
          await page.waitForSelector("#settings-ai-cancel:not([hidden])", { timeout: 5000 });
        } },
    ],
  },

  /* ------------------------------------------------------------- stage 2 */

  reader: {
    anchor: "#viewer",
    notes: { [RICH]: RICH_SRC },
    workspaceState: { openFiles: [RICH], activeFile: RICH },
    states: [
      { id: "reader", root: "#viewer-content" },
      { id: "source", root: "#viewer-content", setup: (page) => enterSource(page) },
      { id: "hybrid", root: "#viewer-content", setup: (page) => enterHybrid(page) },
      /* A note with no bytes: hybrid on an empty document. */
      { id: "hybrid-empty-note", root: "#viewer-content",
        notes: { "empty.md": "" },
        workspaceState: { openFiles: ["empty.md"], activeFile: "empty.md" },
        setup: (page) => enterHybrid(page) },
    ],
  },
  "edit-bar": {
    anchor: "#edit-bar",
    notes: { [RICH]: RICH_SRC },
    workspaceState: { openFiles: [RICH], activeFile: RICH },
    states: [
      { id: "source", root: "#edit-bar, #cm-host", setup: (page) => enterSource(page) },
      { id: "hybrid", root: "#edit-bar", setup: (page) => enterHybrid(page) },
      /* Save is hidden until the buffer differs from the file. */
      { id: "hybrid-dirty", root: "#edit-bar",
        setup: async (page) => { await enterHybrid(page); await typeIntoHybrid(page); } },
    ],
  },
  "table-editor": {
    anchor: ".table-editor-modal",
    states: [
      { id: "empty", root: "#table-editor-overlay", notes: { "t.md": TABLE_EMPTY_SRC },
        workspaceState: { openFiles: ["t.md"], activeFile: "t.md" },
        setup: async (page) => { await enterHybrid(page); await openTableEditor(page); } },
      { id: "one-cell", root: "#table-editor-overlay", notes: { "t.md": TABLE_ONE_SRC },
        workspaceState: { openFiles: ["t.md"], activeFile: "t.md" },
        setup: async (page) => { await enterHybrid(page); await openTableEditor(page); } },
      { id: "ragged", root: "#table-editor-overlay", notes: { "t.md": TABLE_RAGGED_SRC },
        workspaceState: { openFiles: ["t.md"], activeFile: "t.md" },
        setup: async (page) => { await enterHybrid(page); await openTableEditor(page); } },
      /* No fixed column limit exists (table-editor-selection.md AC40), so the
       * edge is a table wide enough to scroll the grid. */
      { id: "max-columns", root: "#table-editor-overlay", notes: { "t.md": TABLE_WIDE_SRC },
        workspaceState: { openFiles: ["t.md"], activeFile: "t.md" },
        setup: async (page) => { await enterHybrid(page); await openTableEditor(page); } },
    ],
  },
  "list-editor": {
    anchor: ".list-editor-modal",
    states: [
      { id: "flat", root: "#list-editor-overlay", notes: { "l.md": LIST_FLAT_SRC },
        workspaceState: { openFiles: ["l.md"], activeFile: "l.md" },
        setup: async (page) => { await enterHybrid(page); await openListEditor(page); } },
      { id: "nested", root: "#list-editor-overlay", notes: { "l.md": LIST_NESTED_SRC },
        workspaceState: { openFiles: ["l.md"], activeFile: "l.md" },
        setup: async (page) => { await enterHybrid(page); await openListEditor(page); } },
      { id: "mixed-tasks", root: "#list-editor-overlay", notes: { "l.md": LIST_MIXED_SRC },
        workspaceState: { openFiles: ["l.md"], activeFile: "l.md" },
        setup: async (page) => { await enterHybrid(page); await openListEditor(page); } },
      { id: "long", root: "#list-editor-overlay", notes: { "l.md": LIST_LONG_SRC },
        workspaceState: { openFiles: ["l.md"], activeFile: "l.md" },
        setup: async (page) => { await enterHybrid(page); await openListEditor(page); } },
    ],
  },
  "layout-editor": {
    anchor: ".layout-editor-modal",
    states: [
      { id: "mixed", root: "#layout-editor-overlay",
        notes: { "ly.md": LAYOUT_MIXED_SRC },
        workspaceState: { openFiles: ["ly.md"], activeFile: "ly.md" },
        setup: async (page) => { await enterHybrid(page); await openLayoutEditor(page); } },
      { id: "nested", root: "#layout-editor-overlay",
        notes: { "ly.md": LAYOUT_NESTED_SRC },
        workspaceState: { openFiles: ["ly.md"], activeFile: "ly.md" },
        setup: async (page) => { await enterHybrid(page); await openLayoutEditor(page); } },
      { id: "long", root: "#layout-editor-overlay",
        notes: { "ly.md": LAYOUT_LONG_SRC },
        workspaceState: { openFiles: ["ly.md"], activeFile: "ly.md" },
        setup: async (page) => { await enterHybrid(page); await openLayoutEditor(page); } },
    ],
  },
  designers: {
    anchor: "#designer-overlay, #dw-designer-overlay",
    states: [
      { id: "mermaid", root: "#designer-overlay", notes: { "d.md": MERMAID_SRC },
        workspaceState: { openFiles: ["d.md"], activeFile: "d.md" },
        setup: async (page) => {
          await enterHybrid(page);
          await openDesigner(page, ".mermaid-container", /Design diagram/,
            "#designer-overlay", "#designer-apply");
        } },
      { id: "dot", root: "#dw-designer-overlay", notes: { "d.md": DOT_SRC },
        workspaceState: { openFiles: ["d.md"], activeFile: "d.md" },
        setup: async (page) => {
          await enterHybrid(page);
          await openDesigner(page, ".viz-container", /Design graph/,
            "#dw-designer-overlay", "#dw-apply");
        } },
      { id: "wavedrom", root: "#dw-designer-overlay", notes: { "d.md": WAVEDROM_SRC },
        workspaceState: { openFiles: ["d.md"], activeFile: "d.md" },
        setup: async (page) => {
          await enterHybrid(page);
          await openDesigner(page, ".wavedrom-container", /Design timing/,
            "#dw-designer-overlay", "#dw-apply");
        } },
      /* A Mermaid family the scoped add form does not cover: the palette path
       * through Visimer, and preview-only when the family has no model. */
      { id: "visimer", root: "#designer-overlay", notes: { "d.md": MERMAID_CLASS_SRC },
        workspaceState: { openFiles: ["d.md"], activeFile: "d.md" },
        setup: async (page) => {
          await enterHybrid(page);
          await openDesigner(page, ".mermaid-container", /Design diagram/,
            "#designer-overlay", "#designer-apply");
        } },
      /* The sequence and pie families carry chart controls the flowchart
       * form does not (autonumber, pie title and data labels). */
      { id: "sequence", root: "#designer-overlay", notes: { "d.md": MERMAID_SEQ_SRC },
        workspaceState: { openFiles: ["d.md"], activeFile: "d.md" },
        setup: async (page) => {
          await enterHybrid(page);
          await openDesigner(page, ".mermaid-container", /Design diagram/,
            "#designer-overlay", "#designer-apply");
        } },
      { id: "pie", root: "#designer-overlay", notes: { "d.md": MERMAID_PIE_SRC },
        workspaceState: { openFiles: ["d.md"], activeFile: "d.md" },
        setup: async (page) => {
          await enterHybrid(page);
          await openDesigner(page, ".mermaid-container", /Design diagram/,
            "#designer-overlay", "#designer-apply");
        } },
      /* A narrow window: the sidebar folds into the build sheet. */
      { id: "compact", root: "#dw-designer-overlay", viewport: { width: 900, height: 800 },
        notes: { "d.md": DOT_SRC }, workspaceState: { openFiles: ["d.md"], activeFile: "d.md" },
        setup: async (page) => {
          await enterHybrid(page);
          await openDesigner(page, ".viz-container", /Design graph/,
            "#dw-designer-overlay", "#dw-apply");
          const add = page.locator('#dw-designer-overlay [data-compact="add"]');
          if (await add.count() > 0) { await tap(add.first()); await page.waitForTimeout(300); }
        } },
    ],
  },
  "ai-panel": {
    anchor: "#ai-view",
    aiConfig: null,
    clearStorage: true,
    states: [
      { id: "no-agent", root: "#ai-view", setup: (page) => openView(page, "ai") },
      { id: "stub-agent", root: "#ai-view", aiConfig: ACP_AI_CONFIG("normal"),
        setup: (page) => openView(page, "ai") },
      { id: "streaming", root: "#ai-view", aiConfig: ACP_AI_CONFIG("hang"),
        setup: async (page) => {
          await openView(page, "ai");
          await sendAi(page, "hello", ".ai-stop:not([hidden])");
        } },
      /* The ACP stub echoes the prompt, so a tool fence in the prompt comes
       * back as an assistant tool block and raises the permission card. */
      { id: "tool-approval", root: "#ai-view", aiConfig: ACP_AI_CONFIG("echo"),
        setup: async (page) => {
          await openView(page, "ai");
          await sendAi(page, "please edit\n\n" + noteFence("nb-tool",
            JSON.stringify({ tool: "patch", path: "notes/a.md",
              edits: [{ op: "find_replace", find: "alpha", replace_with: "omega" }] })),
          ".ai-apply");
          /* The card and the turn controls are rendered in two passes; a
           * selector taken before the second one is stale. */
          await page.waitForSelector(".ai-regenerate", { timeout: 15000 }).catch(() => {});
          await page.waitForTimeout(400);
        } },
      /* The chat manager replaces the chat group: its search, close, new,
       * delete-all and per-chat rows paint only here. */
      { id: "chat-manager", root: "#ai-view", aiConfig: ACP_AI_CONFIG("normal"),
        setup: async (page) => {
          await openView(page, "ai");
          /* One finished turn, so the manager has a chat row to rename and
           * delete in place. */
          await sendAi(page, "hello", ".ai-regenerate");
          const manage = page.locator('#ai-view [aria-label="Manage chats"]');
          await tap(manage.first());
          await page.waitForSelector("#ai-chat-manager:not([hidden])", { timeout: 6000 });
          await page.waitForTimeout(300);
        } },
      { id: "error", root: "#ai-view", aiConfig: ACP_AI_CONFIG("crash"),
        setup: async (page) => {
          await openView(page, "ai");
          await sendAi(page, "hello", ".ai-error");
        } },
    ],
  },
  export: {
    anchor: ".export-modal",
    states: [
      { id: "preview", root: "#export-overlay", needTree: true,
        setup: async (page) => {
          await openExport(page);
          const section = page.locator('.export-scope-options input[value="section"]');
          if (await section.count() > 0) {
            await tap(section.first());
            await page.waitForSelector("#export-section-select:not([hidden])", { timeout: 4000 })
              .catch(() => {});
          }
        } },
      { id: "html", root: "#export-overlay", needTree: true,
        setup: (page) => openExport(page) },
      { id: "print", root: "#export-overlay", needTree: true,
        setup: async (page) => {
          await openExport(page);
          const pdf = page.locator('.export-format-options input[value="pdf"]');
          if (await pdf.count() > 0) await tap(pdf.first());
          await page.waitForTimeout(200);
        } },
    ],
  },
  mobile: {
    anchor: "#topbar",
    clearStorage: true,
    /* Seed the preferences the phone controls write at the app's documented
     * defaults (app.js DEFAULTS). A control that persists a value writes the
     * value it uses rather than deleting the key, so a state that starts with
     * the key absent can never round-trip to the same bytes. */
    config: {
      theme: "auto", fontSize: "medium",
      wallpaper: "none", wallpaperColor: "neutral",
      wallpaperIntensity: "subtle", wallpaperScroll: "scroll",
      searchCaseSensitive: false, searchUnique: true, searchSort: "path",
      searchTarget: "content",
      sidebarOrder: [], sidebarHidden: [], sidebarCollapsed: false,
      activeViewLeft: "explorer", activeViewRight: "outline",
      hideTopbar: false, hideTabBar: false, graphParticles: false, graphMode: "3d",
      siteTitle: "Notebook",
    },
    states: [
      { id: "phone-390", root: "#topbar, #activity-bar", viewport: { width: 390, height: 844 } },
      /* Explorer first: a control that paints only on hover (the tree star) is
       * never "visible" at crawl time, so it falls back to the first state,
       * and the first state must render the tree. */
      { id: "drawer-explorer", root: "#topbar, #side-panel",
        viewport: { width: 390, height: 844 },
        setup: (page) => openPhoneDrawer(page, "explorer") },
      { id: "drawer-open", root: "#topbar, #side-panel",
        viewport: { width: 390, height: 844 },
        setup: (page) => openPhoneDrawer(page, "search") },
      /* The drawer shows one view at a time, so a control of any other view
       * cannot paint in `drawer-open`. One state per view is what makes its
       * rows drivable (§7's "a control that needs a state gets one"). */
      { id: "drawer-tags", root: "#topbar, #side-panel",
        viewport: { width: 390, height: 844 },
        setup: (page) => openPhoneDrawer(page, "tags") },
      { id: "drawer-bookmarks", root: "#topbar, #side-panel",
        viewport: { width: 390, height: 844 },
        setup: (page) => openPhoneDrawer(page, "bookmarks") },
      /* No drawer state for the right-panel Outline view: the phone drawer
       * shows the left panel, and opening "outline" falls back to Explorer.
       * The outline's controls are covered by the desktop side-panels/outline
       * state; on the phone they are unreachable and stay in the orphan pin. */
      { id: "drawer-tabs", root: "#topbar, #side-panel",
        viewport: { width: 390, height: 844 },
        setup: (page) => openPhoneDrawer(page, "tabs") },
      { id: "drawer-sessions", root: "#topbar, #side-panel",
        viewport: { width: 390, height: 844 },
        setup: (page) => openPhoneDrawer(page, "sessions") },
      { id: "views-sheet", root: "#mobile-views-sheet", anchor: ".mobile-views-sheet",
        viewport: { width: 390, height: 844 },
        setup: async (page) => {
          await page.click("#activity-more-btn");
          await page.waitForSelector("#mobile-views-sheet:not([hidden])", { timeout: 6000 });
          await page.waitForTimeout(350);
        } },
      { id: "settings-page", root: "#mobile-settings", anchor: ".nb-settings-sheet",
        viewport: { width: 390, height: 844 },
        setup: async (page) => {
          await page.evaluate(() => NB.mobile.openSettings());
          await page.waitForSelector("#mobile-settings:not([hidden])", { timeout: 6000 });
          await page.waitForTimeout(350);
        } },
    ],
  },
  lightbox: {
    anchor: ".mermaid-lightbox-overlay, .mermaid-lightbox-overlay #mermaid-lightbox-body",
    states: [
      { id: "image", root: "#mermaid-lightbox", notes: { "d.md": MERMAID_SRC },
        workspaceState: { openFiles: ["d.md"], activeFile: "d.md" },
        setup: async (page) => {
          /* The renderer appends the button after the diagram renders; in a
           * shard it is slower, so wait for it instead of sampling once. */
          await page.waitForSelector(
            "#viewer-content .mermaid-container .nb-preview-btn", { timeout: 20000 })
            .catch(() => {});
          const btn = page.locator("#viewer-content .mermaid-container .nb-preview-btn");
          if (await btn.count() === 0) throw new Error("no Preview button on the mermaid block");
          await tap(btn.first());
          await page.waitForSelector("#mermaid-lightbox:not([hidden])", { timeout: 6000 });
          await page.waitForTimeout(300);
        } },
      { id: "svg", root: "#svg-lightbox", notes: { "s.md": SVG_NOTE_SRC },
        workspaceState: { openFiles: ["s.md"], activeFile: "s.md" },
        setup: async (page) => {
          await page.waitForSelector(
            "#viewer-content .svg-container .nb-preview-btn", { timeout: 20000 })
            .catch(() => {});
          const btn = page.locator("#viewer-content .svg-container .nb-preview-btn");
          if (await btn.count() === 0) throw new Error("no Preview button on the svg block");
          await tap(btn.first());
          await page.waitForSelector("#svg-lightbox:not([hidden])", { timeout: 6000 });
          await page.waitForTimeout(300);
        } },
      /* No lightbox open: the overlays hold no image, so §2 excludes their
       * controls. The state proves the exclusion and has no control of its
       * own, which G4 pins at zero. */
      { id: "none", root: "#mobile-state", anchor: "#topbar" },
    ],
  },
  pwa: {
    anchor: "#topbar",
    serviceWorkers: true,
    /* The offline chrome has no control of its own; the states prove the
     * shell boots from the worker's cache. G4 pins both at zero controls. */
    states: [
      { id: "first-load", root: "#mobile-state", anchor: "#topbar",
        assert: async (page) => page.evaluate(async () => {
          const reg = await navigator.serviceWorker.getRegistration();
          return !!reg && !!navigator.serviceWorker.controller;
        }), assertLabel: "service worker registered and controlling" },
      { id: "offline", root: "#mobile-state", anchor: "#topbar",
        pwaOffline: true,
        assert: async (page) => page.evaluate(() => {
          const bar = document.getElementById("topbar");
          return !!bar && !!bar.getClientRects().length &&
            !!document.getElementById("file-tree");
        }), assertLabel: "shell painted from the service-worker cache" },
    ],
  },
};

/* The ACP profile every ai-panel state names. `command`/`args` make it a
 * server-local (editable:false) profile, which is exactly what the stub is. */
function ACP_AI_CONFIG(mode) {
  return {
    servers: [],
    default: "acpstub",
    acp: [{
      name: "acpstub",
      command: PY,
      args: [path.join(PROJ, "tests", "fixtures", "stub_acp_agent.py"),
        "--mode", mode],
      cwd: DATA,
      default: true,
      timeout: 30,
    }],
  };
}

/* -------------------------------------------------------------- gestures */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* A click that cannot hang the run: a disabled or hidden control still gets a
 * forced click (T5 needs the no-effect proof), and a control Playwright refuses
 * to click gets a DOM click so the row fails on its assertions, not on a
 * 30-second actionability wait. */
async function tap(locator, opts) {
  const o = Object.assign({ timeout: 4000, force: true }, opts || {});
  try { await locator.click(o); return true; }
  catch (_) {
    try { await locator.evaluate((el) => el.click()); return true; }
    catch (_) { return false; }
  }
}

async function waitFor(pred, timeout, interval) {
  const deadline = Date.now() + (timeout || 5000);
  while (Date.now() < deadline) {
    try { if (await pred()) return true; } catch (_) {}
    await sleep(interval || 100);
  }
  return false;
}

/* The bounded replacement for a fixed wait before a disk/config/state read
 * (M7): return once the page has no request in flight for `quietMs`, or when
 * the deadline expires. A false return is not a failure; the read that follows
 * polls with its own deadline. */
async function settle(p, quietMs, deadlineMs) {
  const start = Date.now();
  let quietSince = Date.now();
  let last = inflight.get(p) || 0;
  while (Date.now() - start < (deadlineMs || 5000)) {
    await sleep(50);
    const now = inflight.get(p) || 0;
    if (now !== last || now > 0) quietSince = Date.now();
    last = now;
    if (now === 0 && Date.now() - quietSince >= (quietMs || 200)) return true;
  }
  return false;
}

async function openView(page, id) {
  await page.evaluate((v) => NB.activity.activate(v, false), id);
  await waitFor(() => page.evaluate((v) => !!document.querySelector(
    '[data-view="' + v + '"]'),
  id), 5000);
  await page.waitForTimeout(120);
}

async function openGraph(page) {
  await page.click("#activity-graph-btn");
  await page.waitForSelector("#graph-view:not([hidden])", { timeout: 8000 });
  /* The nodes arrive from /api/graph a beat after the tab opens; the sr-only
   * node links and the canvas both need them. */
  await page.waitForFunction(() => !!(window.NB && NB.graph &&
    NB.graph.nodes && NB.graph.nodes.length > 0), null, { timeout: 15000 })
    .catch(() => {});
  await page.waitForTimeout(250);
}

async function openSettings(page) {
  await page.click("#activity-settings-btn");
  await page.waitForSelector("#settings-overlay:not([hidden])", { timeout: 5000 });
  await page.waitForTimeout(150);
}

async function settingsTab(page, tab) {
  const item = page.locator('.settings-nav-item[data-tab="' + tab + '"]');
  if (await item.count() > 0) { await tap(item.first()); await page.waitForTimeout(200); }
}

/* --- editor modes ------------------------------------------------------ */

/* Source mode through the real button; the edit bar and CodeMirror both have
 * to exist before a row can drive them. */
async function enterSource(page) {
  if (!(await isShown("#edit-bar"))) {
    await page.click("#edit-toggle");
    await page.waitForSelector("#edit-bar:not([hidden])", { timeout: 10000 });
  }
  await page.waitForSelector("#cm-host:not([hidden])", { timeout: 15000 });
  await page.waitForTimeout(300);
}

/* Hybrid mode through the real button: #viewer-content becomes editable. */
async function enterHybrid(page) {
  if (!(await page.evaluate(() => !!(NB.hybrid && NB.hybrid.isActive && NB.hybrid.isActive())))) {
    await page.click("#hybrid-toggle");
  }
  await page.waitForFunction(() => document.getElementById("viewer-content")
    .getAttribute("contenteditable") === "true", null, { timeout: 15000 });
  await page.waitForSelector("#edit-bar:not([hidden])", { timeout: 10000 });
  await page.waitForTimeout(300);
}

/* Hybrid with unsaved bytes: Save is hidden until the buffer differs. */
async function typeIntoHybrid(page) {
  await page.evaluate(() => {
    const vc = document.getElementById("viewer-content");
    vc.focus();
    const sel = window.getSelection();
    const r = document.createRange();
    r.selectNodeContents(vc);
    r.collapse(false);
    sel.removeAllRanges();
    sel.addRange(r);
  });
  await page.keyboard.type(" ");
  await page.waitForTimeout(400);
}

/* --- graph ------------------------------------------------------------- */

/* Select a node by clicking it. The renderer draws to a canvas, so the node's
 * screen position is recomputed from the camera basis the renderer itself uses
 * (graph-3d.js computeBasis/projectPoint, same constants). The chip is a 3D
 * affordance: graph-2d.js never updates it. */
async function selectGraphNode(page) {
  await openGraph(page);
  await page.waitForFunction(() => NB.graph3d && NB.graph3d.nodes.length > 0,
    null, { timeout: 15000 });
  let chosen = null;
  for (let attempt = 0; attempt < 12 && !chosen; attempt++) {
    await page.waitForTimeout(250);
    const pt = await page.evaluate(() => {
      const g = NB.graph3d;
      const cam = g && g.getCamera ? g.getCamera() : null;
      const host = document.getElementById("graph-view-canvas-host");
      if (!cam || !host || !g.nodes.length) return null;
      const rect = host.getBoundingClientRect();
      const width = g.width, height = g.height;
      const focal = (Math.min(width, height) / 2) / Math.tan(cam.fov / 2);
      const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
      const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
      const dir = { x: cp * sy, y: sp, z: cp * cy };
      const pos = { x: cam.target.x + dir.x * cam.dist,
        y: cam.target.y + dir.y * cam.dist, z: cam.target.z + dir.z * cam.dist };
      const fwd = { x: -dir.x, y: -dir.y, z: -dir.z };
      let rx = -fwd.z, rz = fwd.x;
      const rl = Math.hypot(rx, rz) || 1;
      rx /= rl; rz /= rl;
      const right = { x: rx, y: 0, z: rz };
      const up = {
        x: right.y * fwd.z - right.z * fwd.y,
        y: right.z * fwd.x - right.x * fwd.z,
        z: right.x * fwd.y - right.y * fwd.x,
      };
      const spread = g.getDepthSpread ? g.getDepthSpread() : 1;
      const sorted = g.nodes.slice().sort((a, b) => b.degree - a.degree);
      for (const n of sorted) {
        const rel = { x: n.x - pos.x, y: n.y - pos.y, z: n.z * spread - pos.z };
        const depth = rel.x * fwd.x + rel.y * fwd.y + rel.z * fwd.z;
        if (depth <= 12) continue;
        const cx = rel.x * right.x + rel.y * right.y + rel.z * right.z;
        const cyy = rel.x * up.x + rel.y * up.y + rel.z * up.z;
        const sx = width / 2 + (cx / depth) * focal;
        const syy = height / 2 - (cyy / depth) * focal;
        if (sx < 24 || sx > width - 24 || syy < 24 || syy > height - 24) continue;
        return { x: rect.left + sx, y: rect.top + syy };
      }
      return null;
    });
    if (!pt) { await page.waitForTimeout(400); continue; }
    await page.mouse.click(pt.x, pt.y);
    chosen = await page.evaluate(() => NB.graph.selectedId);
  }
  if (!chosen) throw new Error("graph: no node could be clicked");
  await page.waitForSelector("#graph-view-chip:not([hidden])", { timeout: 5000 });
  await page.waitForTimeout(150);
}

/* --- table and list editors -------------------------------------------- */

function noteFence(lang, body) {
  return "```" + lang + "\n" + body + "\n```\n";
}

async function openTableEditor(page) {
  const ok = await page.evaluate(() => {
    const t = document.querySelector("#viewer-content table");
    return !!(t && NB.tableEditor && NB.tableEditor.open(t));
  });
  if (!ok) throw new Error("table editor did not open");
  await page.waitForSelector("#table-editor-overlay:not([hidden])", { timeout: 8000 });
  await page.waitForTimeout(250);
}

async function openListEditor(page) {
  const ok = await page.evaluate(() => {
    const li = document.querySelector("#viewer-content li");
    return !!(li && NB.listEditor && NB.listEditor.open(li));
  });
  if (!ok) throw new Error("list editor did not open");
  await page.waitForSelector("#list-editor-overlay:not([hidden])", { timeout: 8000 });
  await page.waitForTimeout(250);
}

async function openLayoutEditor(page) {
  const ok = await page.evaluate(() => {
    return !!(NB.layoutEditor && NB.layoutEditor.open({ from: "menu" }));
  });
  if (!ok) throw new Error("layout editor did not open");
  await page.waitForSelector("#layout-editor-overlay:not([hidden])", { timeout: 8000 });
  await page.waitForTimeout(250);
}

/* --- designers ---------------------------------------------------------- */

/* The menu item is the only door into a designer, so the state opens it the
 * way a user does: right-click the rendered block, pick the entry. */
async function openDesigner(page, containerSel, itemRe, overlaySel, applySel) {
  await page.locator("#viewer-content " + containerSel).first()
    .click({ button: "right" });
  await page.waitForSelector("#nb-menu:not([hidden])", { timeout: 5000 });
  const item = page.locator("#nb-menu button", { hasText: itemRe }).first();
  if (await item.count() === 0) throw new Error("designer menu item missing: " + itemRe);
  await item.click();
  await page.waitForFunction((sel) => {
    const o = document.querySelector(sel);
    return o && !o.hidden;
  }, overlaySel, { timeout: 20000 });
  /* Ready is the library mounted and the first render done, which is exactly
   * when Apply stops being disabled (the lazy bundle may still be loading). */
  await page.waitForFunction((sel) => {
    const b = document.querySelector(sel);
    return !!b && !b.disabled;
  }, applySel, { timeout: 60000 });
  await page.waitForTimeout(400);
}

/* --- export ------------------------------------------------------------- */

async function openExport(page) {
  await openTreeMenu(page, "notes/a.md");
  const item = page.locator("#nb-menu button", { hasText: "Export" }).first();
  await item.click();
  await page.waitForSelector("#export-overlay:not([hidden])", { timeout: 8000 });
  await page.waitForTimeout(250);
}

/* --- ai panel ----------------------------------------------------------- */

async function sendAi(page, text, waitSel) {
  await page.fill("#ai-input", text);
  await page.press("#ai-input", "Enter");
  if (waitSel) await page.waitForSelector(waitSel, { timeout: 25000 });
  await page.waitForTimeout(300);
}

async function expandTree(page) {
  const shown = await waitFor(() => page.evaluate(() => {
    const sb = document.getElementById("sidebar");
    return !!sb && !sb.hidden && !!sb.getClientRects().length;
  }), 4000, 100);
  if (!shown) return;
  for (const folder of TREE_FOLDERS) {
    const row = page.locator('#file-tree .tree-row[data-path="' + folder + '"]');
    if (await row.count() === 0) continue;
    const expanded = await row.first().getAttribute("aria-expanded");
    if (expanded === "false" || expanded === null) {
      await row.first().click();
      await page.waitForTimeout(80);
    }
  }
  await page.waitForTimeout(120);
}

/* The phone drawer, settled: it slides in, and a click measured mid-transition
 * lands off the viewport (x < 0) and hits nothing. */
async function openPhoneDrawer(page, view) {
  await page.evaluate((v) => NB.mobile.openDrawer(v), view);
  await page.waitForFunction(() => document.body.classList.contains("drawer-open"),
    null, { timeout: 6000 });
  await page.waitForFunction(() => {
    const p = document.getElementById("side-panel");
    if (!p) return false;
    const r = p.getBoundingClientRect();
    return r.width > 0 && r.left >= -1;
  }, null, { timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(350);
}

async function hoverTreeRow(page, p) {
  await page.locator('#file-tree .tree-row[data-path="' + p + '"]').first().hover();
  await page.waitForTimeout(120);
}

async function openTreeMenu(page, p) {
  await page.locator('#file-tree .tree-row[data-path="' + p + '"]').first()
    .click({ button: "right" });
  await page.waitForSelector("#nb-menu:not([hidden])", { timeout: 5000 });
  await page.waitForTimeout(100);
}

/* --------------------------------------------------------------- harness */

let passed = 0;
let failed = 0;
const findings = [];
/* Rows whose control never paints in their own state: U4 is not scored for
 * them (see §5 note and gate G6). */
const hiddenRows = [];
/* Keys whose control painted in at least one row's state. G6 is the
 * complement: discovered, rowed, never painted anywhere. */
const paintedKeys = new Set();
const orphans = [];
/* M1: what each row's effect coverage rests on. A row is covered by a
 * declared `expect`, by an observed effect, or by a documented `noop`. */
const effectStats = { expect: 0, effect: 0, noop: 0, disabled: 0, unpainted: 0, none: 0 };
const STARTED = Date.now();
function check(ok, label, detail) {
  if (ok) { passed++; return true; }
  failed++;
  const line = "FAIL " + label + (detail ? ": " + detail : "");
  findings.push(line);
  console.log(line);
  return false;
}

let server;
let browser;
let context;
let page;
let booted = null;
let crawlIndex = new Map(); // state id -> Map(key -> crawl descriptor)
const responses = [];
let dialogLog = [];
let dialogPlan = null;
let consoleErrors = [];
/* Requests this page still has in flight. M7 reads a file or the DOM only
 * after this reaches zero, with a bounded deadline, instead of after a fixed
 * wait. */
const inflight = new Map();

/* Both pages share these logs, so every entry carries the page it came from:
 * the service-worker page keeps polling while the desktop page is driven, and
 * its offline 503s must never be scored against a desktop row. */
function pageOf(obj) {
  try {
    if (obj.frame) return obj.frame().page();
    return obj.page ? obj.page() : null;
  } catch (_) { return null; }
}

function recordResponse(r) {
  if (!r.url().startsWith(BASE)) return;
  responses.push({ status: r.status(), method: r.request().method(), url: r.url(),
    page: pageOf(r) });
}

function consoleFor(entry, p) {
  return entry.page === (p || page);
}

/* Every page the matrix drives gets the same instrumentation: U1's console
 * and pageerror log, U2's response log, and the dialog plan. */
function attachPageListeners(p) {
  p.on("pageerror", (e) => consoleErrors.push({
    page: p, msg: "pageerror: " + String((e && e.message) || e).slice(0, 200),
  }));
  p.on("console", (m) => {
    if (m.type() === "error") {
      consoleErrors.push({ page: p, msg: "console.error: " + m.text().slice(0, 200) });
    }
  });
  p.on("response", recordResponse);
  p.on("request", () => { inflight.set(p, (inflight.get(p) || 0) + 1); });
  const done = () => { inflight.set(p, Math.max(0, (inflight.get(p) || 1) - 1)); };
  p.on("requestfinished", done);
  p.on("requestfailed", done);
  p.on("dialog", async (d) => {
    dialogLog.push({ type: d.type(), message: d.message(),
      defaultValue: d.defaultValue() });
    const plan = dialogPlan;
    dialogPlan = null;
    try {
      if (plan && plan.action === "accept") await d.accept(plan.value || "");
      else await d.dismiss();
    } catch (_) { /* already handled */ }
  });
}

async function startServer() {
  /* The fixture lives at a fixed path, so two harness instances would rewrite
   * each other's files. A second instance is refused here, loudly — after
   * giving a previous run's server a moment to finish exiting. */
  for (let attempt = 0; attempt < 40; attempt++) {
    let busy = false;
    try {
      const r = await fetch(BASE + "/api/auth");
      busy = r.ok || r.status === 401;
    } catch (_) { busy = false; }
    if (!busy) break;
    if (attempt === 39) {
      throw new Error("port " + PORT + " already answers; another controls run " +
        "or a leftover server owns the fixture");
    }
    await sleep(500);
  }
  server = spawn(PY, [path.join(APP_DIR, "app.py"), "--host", "127.0.0.1", "--port", String(PORT)], {
    cwd: APP_DIR,
    env: Object.assign({}, process.env, {
      NOTEBOOK_DATA_DIR: DATA,
      NOTEBOOK_CONFIG_DIR: CONFIG,
    }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  let exited = false;
  server.stdout.on("data", (d) => { log += d; });
  server.stderr.on("data", (d) => { log += d; });
  server.on("exit", () => { exited = true; });
  const up = await waitFor(async () => {
    if (exited) return true;
    try {
      const r = await fetch(BASE + "/api/auth");
      return r.ok || r.status === 401;
    } catch (_) { return false; }
  }, 30000, 250);
  if (!up) throw new Error("server did not start:\n" + log.slice(-1200));
  /* Another suite or a leftover process on this port would answer /api/auth
   * too, and every row would then run against the wrong fixture. */
  if (exited) throw new Error("port " + PORT + " is already in use:\n" + log.slice(-600));
}

async function enableAdmin() {
  const authFile = path.join(CONFIG, "auth.json");
  let set = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    /* A late /api/auth/passwords from the previous page can recreate the file
     * after the fixture rewrite; a 401 here means exactly that, so clear it and
     * try again rather than failing the row. */
    fs.rmSync(authFile, { force: true });
    set = await fetch(BASE + "/api/auth/passwords", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ admin_password: ADMIN_PW, viewer_password: VIEWER_PW }),
    });
    if (set.ok || set.status !== 401) break;
    await sleep(250);
  }
  if (!set || !set.ok) {
    throw new Error("could not set the admin password: " + (set && set.status) + " " +
      (set ? (await set.text()).slice(0, 300) : ""));
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const login = await context.request.post(BASE + "/api/login", {
      data: { password: ADMIN_PW },
    });
    if (!login.ok()) throw new Error("admin login failed: " + login.status());
    const status = await context.request.get(BASE + "/api/auth");
    const body = await status.json().catch(() => ({}));
    if (body.role === "admin") return;
  }
  throw new Error("admin login did not grant the admin role");
}

/* A state entry inherits the surface's fixture unless it declares its own. */
function resolveEntry(surface, stateId) {
  const recipe = SURFACE_RECIPES[surface] || { states: [] };
  const entry = recipe.states.find((s) => s.id === stateId);
  if (!entry) return null;
  const out = Object.assign({}, entry);
  out.notes = entry.notes || recipe.notes || null;
  out.workspaceState = entry.workspaceState || recipe.workspaceState || null;
  out.config = entry.config || recipe.config || null;
  out.aiConfig = entry.aiConfig === undefined ? (recipe.aiConfig || null) : entry.aiConfig;
  out.anchor = entry.anchor || recipe.anchor || null;
  out.needTree = entry.needTree !== undefined ? entry.needTree
    : (recipe.needTree !== undefined ? recipe.needTree : null);
  out.surface = surface;
  out.serviceWorkers = entry.serviceWorkers !== undefined
    ? entry.serviceWorkers : !!recipe.serviceWorkers;
  out.clearStorage = entry.clearStorage !== undefined
    ? entry.clearStorage : !!recipe.clearStorage;
  out.bootFile = entry.bootFile ||
    (STAGE1_SURFACES.includes(surface) ? "Welcome.md"
      : ((out.workspaceState && out.workspaceState.activeFile) || "Welcome.md"));
  return out;
}

function needTreeFor(surface, entry) {
  if (entry && entry.needTree !== null && entry.needTree !== undefined) return entry.needTree;
  return surface === "tree" || surface === "dialogs";
}

/* The service-worker surface needs a context that allows the worker; every
 * other state keeps it blocked so a cached body can never boot the next
 * fixture. */
let swContext = null;
let swPage = null;
let desktopPage = null;

async function activePage(entry) {
  if (!entry.serviceWorkers) {
    page = desktopPage;
    return desktopPage;
  }
  if (!swContext) {
    swContext = await browser.newContext({
      viewport: VIEW, serviceWorkers: "allow",
      permissions: ["clipboard-read", "clipboard-write"],
    });
    swPage = await swContext.newPage();
    attachPageListeners(swPage);
    await swPage.addInitScript(initScript);
  }
  page = swPage;
  return swPage;
}

async function bootState(stateId, entry, needTree) {
  const p = await activePage(entry);
  /* Stop the old page's writes before the fixture is rewritten, then navigate
   * straight on: the init script's leaving flag turns every later API call on
   * that document into a no-op, so no debounced save can repaint the next
   * state with the last one's settings. */
  await p.evaluate(() => { window.__nbMatrixLeaving = true; }).catch(() => {});
  await resetFixture(entry);
  if (entry.admin) await enableAdmin();
  await p.unrouteAll({ behavior: "ignoreErrors" }).catch(() => {});
  if (Array.isArray(entry.failRoutes)) {
    for (const pattern of entry.failRoutes) await p.route(pattern, (r) => r.abort());
  }
  await p.context().setOffline(false).catch(() => {});
  await p.setViewportSize(entry.viewport || VIEW);
  const url = BASE + "/?file=" + encodeURIComponent(entry.bootFile || "Welcome.md");
  await p.goto(url, { waitUntil: "domcontentloaded" });
  /* A surface whose controls persist in localStorage (AI chats, the phone
   * capture draft) needs a storage as fresh as its files: the page must read
   * an empty store, so clear and load again. */
  if (entry.clearStorage) {
    await p.evaluate(() => { try { localStorage.clear(); } catch (_) {} }).catch(() => {});
    await p.goto(url, { waitUntil: "domcontentloaded" });
  }
  await p.waitForFunction(() => window.NB && NB.tabs &&
    document.querySelectorAll("#file-tree .tree-row").length > 0,
  null, { timeout: 25000 });
  /* The boot URL opens Welcome.md; a state that declares its own active file
   * is restored from workspace state a beat later. Wait for that tab, or the
   * crawl would enumerate the boot note instead of the fixture's. */
  const wantFile = entry.bootFile || "Welcome.md";
  await p.waitForFunction((want) => {
    const tab = Array.from(document.querySelectorAll(".tab.active"))
      .find((t) => t.dataset.path === want);
    if (!tab) return false;
    const vc = document.getElementById("viewer-content");
    return !!vc && (vc.children.length > 0 || want.endsWith("empty.md"));
  }, wantFile, { timeout: 20000 }).catch(() => {});
  await p.waitForSelector("#viewer-content h1", { timeout: 20000 }).catch(() => {});
  await p.waitForFunction(() =>
    !!document.querySelector(".side-panel-view:not([hidden])") &&
    !!document.querySelector("#tab-bar, #tab-bar[hidden]"), null, { timeout: 10000 });
  /* No animated scrolling: a control measured and clicked inside a strip that
   * is still gliding lands on its neighbour. The app's smooth scroll is a
   * reading nicety, not the behaviour any row asserts. */
  await p.addStyleTag({ content: "*,*::before,*::after{scroll-behavior:auto !important}" })
    .catch(() => {});
  await p.waitForTimeout(350);
  await p.evaluate(() => { if (window.__nbMatrix) window.__nbMatrix.reset(); });
  if (needTree) await expandTree(p);
  /* The offline state is reached the way a user reaches it: the context is
   * cut off and the page reloaded, so the shell can only come from the
   * worker's cache. Runs before setup, which would otherwise need network. */
  if (entry.serviceWorkers) {
    /* The worker installs, activates and claims this page; nothing is cached
     * for a reload until it does. */
    await p.waitForFunction(() => !!(navigator.serviceWorker &&
      navigator.serviceWorker.controller), null, { timeout: 30000 }).catch(() => {});
  }
  if (entry.pwaOffline) {
    await p.context().setOffline(true);
    await p.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    await p.waitForFunction(() => !!document.getElementById("topbar"),
      null, { timeout: 20000 }).catch(() => {});
    await p.waitForTimeout(800);
  } else if (entry.setup) {
    await entry.setup(p);
  }
  booted = stateId;
  await p.waitForTimeout(120);
}

/* CONFIG-ORDER, the one global assertion the matrix adds on top of U1-U9.
 *
 * POST /api/config writes the client's key order with json.dumps(data, indent=2)
 * and GET /api/config answers Flask-sorted keys, so the first save of a session
 * normalises the file. Two identical saves in a row must then leave the file
 * byte-identical: a writer that re-orders keys on every write, or one that
 * reformats, fails here even though every parsed value matches.
 *
 * Runs once, before the crawl, while auth is off and the fixture is empty. */
async function assertConfigOrder() {
  const file = path.join(CONFIG, "config.json");
  writeFixtureFiles({});
  const before = fileBytes(file);
  const body = {
    theme: "light", fontFamily: "sans", fontSize: 14,
    activeViewLeft: "explorer", activeViewRight: "outline", markdownBreaks: false,
  };
  const save = () => context.request.post(BASE + "/api/config", { data: body });
  let r1 = null, r2 = null;
  try { r1 = await save(); } catch (_) { r1 = null; }
  const first = fileBytes(file);
  try { r2 = await save(); } catch (_) { r2 = null; }
  const second = fileBytes(file);
  check(!!r1 && r1.ok() && !!r2 && r2.ok(), "CONFIG-ORDER save",
    "POST /api/config answered " + (r1 && r1.status()) + " then " + (r2 && r2.status()));
  check(first === second, "CONFIG-ORDER byte-identical",
    "two identical saves differ: " + blobDiff(first, second, "config.json"));
  if (before !== first) {
    findings.push("finding CONFIG-ORDER first save rewrites config.json " +
      "(key order; server fix: json.dumps(data, indent=2, sort_keys=True) in " +
      "set_config, app.py:2169): " + blobDiff(before, first, "config.json"));
  }
}

/* The crawl of one surface state, keeping the key -> descriptor index that the
 * row driver uses to resolve a row's key. */
async function crawlState(surface, stateId, entry) {
  await bootState(stateId, entry, needTreeFor(surface, entry));
  if (typeof entry.assert === "function") {
    let ok = false;
    try { ok = !!(await entry.assert(page)); } catch (_) { ok = false; }
    check(ok, surface + "/" + stateId + " boot",
      entry.assertLabel || "the state did not reach its declared condition");
  }
  const out = await page.evaluate(pageCrawl, {
    rootSel: entry.root,
    selectors: DISCOVER_SELECTORS,
    exclusions: EXCLUSIONS.map((e) => ({ sel: e.selector, but: e.but || null })),
    tmpPrefix: tmp,
  });
  if (out.error) return { error: out.error, controls: [] };
  let idx = crawlIndex.get(stateId);
  if (!idx) { idx = new Map(); crawlIndex.set(stateId, idx); }
  for (const c of out.controls) if (!idx.has(c.key)) idx.set(c.key, c);
  return out;
}

/* ------------------------------------------------------------ assertions */

function mdSnapshot() {
  const out = {};
  const walk = (dir, rel) => {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      const r = rel ? rel + "/" + name : name;
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p, r);
      else if (name.endsWith(".md")) out[r] = fs.readFileSync(p).toString("base64");
    }
  };
  walk(DATA, "");
  return out;
}

function fileBytes(p) {
  try { return fs.readFileSync(p).toString("base64"); } catch (_) { return null; }
}

/* state.json with the server-owned `revs` map removed. Every write bumps a
 * revision by contract, so the raw bytes can never match. */
function stateDoc() {
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(CONFIG, "state.json"), "utf8"));
    delete doc.revs;
    return doc;
  } catch (_) { return null; }
}

function configDoc() {
  try { return JSON.parse(fs.readFileSync(path.join(CONFIG, "config.json"), "utf8")); }
  catch (_) { return null; }
}

/* Key-order-insensitive JSON: two documents compare equal when their keys and
 * values match, whatever order the writer used. POST /api/config stores the
 * client's key order, GET sorts them, so byte order is not a contract. */
function stable(v) {
  if (Array.isArray(v)) return "[" + v.map(stable).join(",") + "]";
  if (v && typeof v === "object") {
    return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + stable(v[k]))
      .join(",") + "}";
  }
  return JSON.stringify(v);
}

function jsonDiff(a, b, name) {
  if (stable(a) === stable(b)) return "";
  const changes = [];
  const walk = (x, y, p) => {
    if (stable(x) === stable(y)) return;
    const xo = x && typeof x === "object", yo = y && typeof y === "object";
    if (xo && yo) {
      for (const k of new Set(Object.keys(x).concat(Object.keys(y)))) {
        walk(x[k], y[k], p ? p + "." + k : k);
      }
      return;
    }
    changes.push(p + " " + JSON.stringify(x) + " -> " + JSON.stringify(y));
  };
  walk(a, b, "");
  return name + ": " + (changes.join(", ") || "values differ");
}

/* recentFiles is the MRU list: activating a file promotes it to the front by
 * contract (app.js updateRecent), so the expectation is the exact list, not
 * the bytes. */
function mruExpectation(before, path, limit) {
  const list = (before || []).filter((x) => x !== path);
  return [path].concat(list).slice(0, limit || 20);
}

/* A byte mismatch on a JSON file, named by the keys that differ: "the file
 * bytes changed" alone does not tell a reader whether a value changed or the
 * whole blob was rewritten with the same values. */
function blobDiff(beforeB64, afterB64, name) {
  if (beforeB64 === afterB64) return "";
  let a, b;
  try {
    a = JSON.parse(Buffer.from(beforeB64 || "", "base64").toString("utf8"));
    b = JSON.parse(Buffer.from(afterB64 || "", "base64").toString("utf8"));
  } catch (_) { return name + " bytes differ and do not parse"; }
  const changes = [];
  const walk = (x, y, p) => {
    if (JSON.stringify(x) === JSON.stringify(y)) return;
    const xo = x && typeof x === "object", yo = y && typeof y === "object";
    if (xo && yo) {
      for (const k of new Set(Object.keys(x).concat(Object.keys(y)))) {
        walk(x[k], y[k], p ? p + "." + k : k);
      }
      return;
    }
    changes.push(p + " " + JSON.stringify(x) + " -> " + JSON.stringify(y));
  };
  walk(a, b, "");
  if (changes.length) return changes.join(", ") + " (bytes differ)";
  const ta = Buffer.from(beforeB64 || "", "base64").toString("utf8");
  const tb = Buffer.from(afterB64 || "", "base64").toString("utf8");
  let i = 0;
  while (i < ta.length && i < tb.length && ta[i] === tb[i]) i++;
  return "values equal, bytes differ at char " + i + ": " +
    JSON.stringify(ta.slice(Math.max(0, i - 20), i + 20)) + " -> " +
    JSON.stringify(tb.slice(Math.max(0, i - 20), i + 20));
}

function diffMd(before, after) {
  const out = [];
  for (const k of Object.keys(before)) {
    if (!(k in after)) out.push("-" + k);
    else if (before[k] !== after[k]) out.push("~" + k);
  }
  for (const k of Object.keys(after)) if (!(k in before)) out.push("+" + k);
  return out;
}

/* A declared disk effect, read to a bounded deadline. `~path` is a write: the
 * bytes must differ from the snapshot the row took before its gesture. */
async function diskExpectation(exp, snap) {
  const m = /^([+~-])(.+)$/.exec(String(exp || ""));
  if (!m) return false;
  const target = m[2].trim();
  if (m[1] === "~") {
    return waitFor(() => {
      const now = mdSnapshot()[target];
      return snap && snap.md[target] !== undefined && now !== snap.md[target];
    }, 5000);
  }
  const want = m[1] === "+";
  return waitFor(() => fs.existsSync(path.join(DATA, target)) === want, 5000);
}

async function elementState(stateId, key) {
  const desc = descFor(stateId, key);
  if (!desc) return null;
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const row = el.closest(".settings-row") || el.parentElement;
    return {
      attrs: Object.fromEntries(["aria-pressed", "aria-checked", "aria-selected",
        "aria-expanded", "disabled", "checked", "value", "data-tag-color", "data-tag"]
        .map((a) => [a, el.getAttribute(a)])),
      className: String(el.className),
      rowClassName: row ? String(row.className) : "",
    };
  }, desc.selector);
}

async function controlState(stateId, key) {
  const desc = descFor(stateId, key);
  if (!desc) return null;
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    return {
      checked: typeof el.checked === "boolean" ? el.checked : null,
      value: typeof el.value === "string" ? el.value : null,
      ariaChecked: el.getAttribute("aria-checked"),
      ariaPressed: el.getAttribute("aria-pressed"),
      ariaSelected: el.getAttribute("aria-selected"),
      className: String(el.className),
    };
  }, desc.selector);
}

/* M2: a toggle's whole state — the control, the row it sits in and the
 * `.settings-track`-style element beside it. A toggle that only flips its own
 * class while the track stays put fails the restore comparison. */
async function toggleState(stateId, key) {
  const desc = descFor(stateId, key);
  if (!desc) return null;
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const attrs = {};
    for (const a of el.attributes) {
      if (/^aria-/.test(a.name) ||
          /^(checked|selected|value|class|data-state|data-mode|data-act|data-view|data-tab|data-path|data-tag|data-tag-color|title)$/.test(a.name)) {
        attrs[a.name] = a.value;
      }
    }
    const row = el.closest(".settings-row") || el.parentElement;
    const track = [];
    const collect = (root) => {
      if (!root) return;
      for (const n of root.querySelectorAll("[class]")) {
        if (n === el) continue;
        const cls = String(n.className);
        if (!/(track|switch|toggle|slider|thumb|knob)/i.test(cls)) continue;
        const aria = ["aria-checked", "aria-pressed", "aria-selected"]
          .map((a) => a + "=" + n.getAttribute(a)).join(",");
        track.push((n.id || n.tagName.toLowerCase()) + "." + cls + "[" + aria + "]");
      }
    };
    collect(row);
    if (el.parentElement && el.parentElement !== row) collect(el.parentElement);
    return {
      attrs,
      className: String(el.className),
      rowClass: row ? String(row.className) : "",
      track: track.sort(),
      checked: typeof el.checked === "boolean" ? el.checked : null,
    };
  }, desc.selector);
}

/* U10's other half: what changed between the two snapshots, from the
 * mutation counter and the same-origin response log. */
function effectResponsesSince(mark) {
  return responses.slice(mark).filter((r) => {
    if (r.page !== page || !r.status) return false;
    /* The file watcher polls the tree and each open note's mtime every 5 s.
     * Those reads belong to the harness's own background, not to a gesture. */
    const u = r.url.startsWith(BASE) ? r.url.slice(BASE.length) : r.url;
    if (r.method === "GET" && /^\/api\/(tree|file-meta)\b/.test(u)) return false;
    return true;
  });
}

function effectChannels(armed, after, muts, reqs, row, isField) {
  const out = [];
  if (muts && muts.count > 0) {
    out.push("dom " + muts.count + " mutation(s) " +
      (muts.samples.length ? "(" + muts.samples.slice(0, 2).join(", ") + ")" : ""));
  }
  if (reqs.length) {
    out.push("request " + reqs[0].method + " " +
      reqs[0].url.slice(BASE.length) + " " + reqs[0].status);
  }
  if (!armed || !after) return out;
  if (JSON.stringify(armed.control) !== JSON.stringify(after.control)) {
    out.push("control state");
  }
  if (armed.hidden !== after.hidden) out.push("[hidden] flip");
  if (armed.dialogs !== after.dialogs) out.push("dialog/menu opened or closed");
  if (JSON.stringify(armed.scroll) !== JSON.stringify(after.scroll)) {
    out.push("scroll position");
  }
  if (armed.canvas !== after.canvas) out.push("canvas pixels");
  if (armed.focus !== after.focus) {
    /* A click on a button focuses it; that is the click, not the control's
     * effect. A text field that takes focus is the exception: focus is its
     * job, whatever kind the row was classified as. */
    const selfOnly = after.focusSelf && !armed.focusSelf;
    if (!selfOnly || isField) out.push("focus " + armed.focus + " -> " + after.focus);
  } else if (isField && after.focusSelf) {
    /* The field already held focus when the gesture armed (a dialog focuses
     * its first field when it opens). A field that holds focus has met its
     * contract; a field that does not is still caught. */
    out.push("field holds focus");
  }
  return out;
}

async function collectEffect(armed, row, mark) {
  const desc = descFor(row.state, row.key);
  const after = desc ? await page.evaluate(effectSnapshot, desc.selector) : null;
  const muts = await page.evaluate(stopMutationProbe).catch(() => ({ count: 0, samples: [] }));
  /* The crawl's kind is the DOM's own classification (text input, textarea,
   * contenteditable); a row promoted to destructive keeps it. */
  const isField = !!desc && (row.kind === "field" || desc.kind === "field" ||
    desc.tag === "textarea");
  const channels = effectChannels(armed, after, muts, effectResponsesSince(mark),
    row, isField);
  /* Named in the failure, so "nothing changed" says what stayed put. */
  const detail = armed && after
    ? "focus " + (armed.focus || "(none)") + " -> " + (after.focus || "(none)") +
      "; control " + (JSON.stringify(armed.control) === JSON.stringify(after.control)
        ? "unchanged" : "changed")
    : "no snapshot";
  return { channels, detail };
}

/* The element T2/U8 restores to: for a radio, option or tab the previously
 * selected sibling in its own group; for a select, its previous value. */
async function restoreTarget(stateId, key) {
  const desc = descFor(stateId, key);
  if (!desc) return null;
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const pathOf = (node) => {
      const parts = [];
      let n = node;
      while (n && n.nodeType === 1 && n !== document.documentElement) {
        if (n.id) { parts.unshift("#" + CSS.escape(n.id)); break; }
        let s = n.tagName.toLowerCase();
        const d = n.dataset || {};
        if (d.path) s += '[data-path="' + d.path.replace(/["\\]/g, "\\$&") + '"]';
        else if (d.tab) s += '[data-tab="' + d.tab.replace(/["\\]/g, "\\$&") + '"]';
        else if (d.view) s += '[data-view="' + d.view.replace(/["\\]/g, "\\$&") + '"]';
        const parent = n.parentElement;
        if (parent) {
          const same = Array.from(parent.children).filter((c) => c.tagName === n.tagName);
          if (same.length > 1) s += ":nth-of-type(" + (same.indexOf(n) + 1) + ")";
        }
        parts.unshift(s);
        n = n.parentElement;
      }
      return parts.join(" > ");
    };
    if (el.tagName.toLowerCase() === "select") return { value: el.value };
    if (el.type === "radio" && el.name) {
      const prior = Array.from(document.querySelectorAll(
        'input[type="radio"][name="' + CSS.escape(el.name) + '"]:checked'))
        .find((n) => n !== el) || null;
      return prior ? { selector: pathOf(prior) } : null;
    }
    if (el.getAttribute("role") === "tab") {
      /* The active tab of this tablist; if the list holds none (the active tab
       * is pinned and this one is not), the document's one active tab. This
       * keeps the Settings nav's tabs from restoring onto a file tab. */
      const list = el.closest('[role="tablist"]');
      let active = list ? list.querySelector('[role="tab"][aria-selected="true"]') : null;
      if (!active) active = document.querySelector('[role="tab"][aria-selected="true"]');
      return active && active !== el ? { selector: pathOf(active) } : null;
    }
    const group = el.closest('[role="radiogroup"], [role="listbox"]') || el.parentElement;
    if (!group) return null;
    const prior = Array.from(group.querySelectorAll(
      'input:checked, [aria-checked="true"], [aria-selected="true"]'))
      .find((n) => n !== el) || null;
    return prior ? { selector: pathOf(prior) } : null;
  }, desc.selector);
}

/* A tab strip or a modal body scrolls its own axis; scrollIntoView with smooth
 * behaviour settles a frame later, so scroll with no animation, wait, then
 * measure or click. Shared by the hit test and the gesture: a click that starts
 * its own smooth scroll lands on a moving strip. */
async function scrollIntoViewInstant(selector) {
  await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return;
    let a = el.parentElement;
    while (a) {
      const cs = getComputedStyle(a);
      const box = a.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      let left = a.scrollLeft, top = a.scrollTop;
      if (/(auto|scroll)/.test(cs.overflowX) && a.scrollWidth > a.clientWidth) {
        left += (r.left - box.left) - (a.clientWidth - r.width) / 2;
      }
      if (/(auto|scroll)/.test(cs.overflowY) && a.scrollHeight > a.clientHeight) {
        top += (r.top - box.top) - (a.clientHeight - r.height) / 2;
      }
      a.scrollTo({ left, top, behavior: "instant" });
      a = a.parentElement;
    }
    el.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, selector).catch(() => {});
}

async function hitTarget(stateId, key) {
  const desc = descFor(stateId, key);
  if (!desc) return { found: false };
  await scrollIntoViewInstant(desc.selector);
  await page.waitForTimeout(150);
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return { found: false };
    /* A visually-hidden control (sr-only link list) is reachable by focus, not
     * by pointer: U4 becomes "takes focus". */
    if (el.closest(".sr-only")) {
      el.focus();
      return { found: true, visible: true, x: 0, y: 0,
        hit: document.activeElement === el, hitTag: "focus" };
    }
    /* A styled checkbox/radio is a zero-size input under a visible label: the
     * label is the hit target the user clicks. */
    const labels = el.labels && el.labels.length ? el.labels[0] : null;
    const own = el.getBoundingClientRect();
    const target = (!own.width || !own.height) && labels ? labels : el;
    const r = target.getBoundingClientRect();
    if (!r.width || !r.height) {
      const cs = getComputedStyle(el);
      let why = el.tagName.toLowerCase() + "." + String(el.className) + " " +
        cs.display + "/" + cs.visibility + " " + Math.round(r.width) + "x" +
        Math.round(r.height);
      let a = el.parentElement;
      let n = 0;
      while (a && n++ < 6) {
        const acs = getComputedStyle(a);
        why += " < " + a.tagName.toLowerCase() + (a.id ? "#" + a.id : "") +
          (a.hidden ? "[hidden]" : "") + " " + acs.display;
        a = a.parentElement;
      }
      return { found: true, visible: false, why };
    }
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    const ok = hit === el || el.contains(hit) || hit === target ||
      target.contains(hit) || (hit && hit.contains(el)) ||
      (labels && (hit === labels || labels.contains(hit)));
    return {
      found: true, visible: true, x, y, hit: ok,
      hitTag: hit ? hit.tagName.toLowerCase() + "." + String(hit.className).slice(0, 40) : "null",
    };
  }, desc.selector);
}

async function reveal(stateId, key) {
  const desc = descFor(stateId, key);
  if (!desc) return false;
  for (let round = 0; round < 6; round++) {
    if (await isShown(desc.selector)) return true;
    /* The settings section is the outermost hidden container a row meets, and
     * its own tab is the opener; do that before any inner form. */
    const section = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const sec = el.closest(".settings-section");
      if (!sec || !sec.hidden) return null;
      return sec.dataset.section || null;
    }, desc.selector);
    if (section) {
      const tab = page.locator('.settings-nav-item[data-tab="' + section + '"]');
      if (await tab.count() > 0) { await tap(tab.first()); await page.waitForTimeout(180); continue; }
    }
    /* Then the nearest hidden ancestor that names an opener through
     * aria-controls (settings sub-forms, search advanced, menus). */
    const opened = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      let a = el && el.parentElement;
      const hidden = [];
      while (a) {
        if (a.hidden && a.id) hidden.push(a.id);
        a = a.parentElement;
      }
      for (const id of hidden) {
        const opener = Array.from(document.querySelectorAll("[aria-controls]"))
          .find((n) => (n.getAttribute("aria-controls") || "")
            .split(/\s+/).includes(id));
        if (opener) { opener.click(); return id; }
      }
      return null;
    }, desc.selector);
    if (opened) { await page.waitForTimeout(180); continue; }
    /* The edit bar's popovers are plain divs with no aria wiring: the button
     * beside them is their opener, and the example menu builds its items when
     * it opens. */
    const opened2 = await page.evaluate(([sel, table]) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      for (const row of table) {
        const panel = el.closest(row.hidden);
        if (!panel) continue;
        if (!panel.hidden) continue;
        const opener = document.querySelector(row.opener);
        if (opener) { opener.click(); return row.opener; }
      }
      return null;
    }, [desc.selector, REVEAL_OPENERS]);
    if (opened2) { await page.waitForTimeout(200); continue; }
    /* Hidden without a hidden ancestor: the row's own hover reveals its inline
     * actions (tree more/star, tab close). */
    const hostSel = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      const host = el && el.closest(
        ".tree-row, .tab, .bookmark-row, .tab-item, .recent-row, .tag-row, .session-row");
      if (!host) return null;
      const d = host.dataset.path;
      if (d) return "." + host.classList[0] + '[data-path="' + d + '"]';
      return "." + String(host.className).trim().split(/\s+/).join(".");
    }, desc.selector);
    if (hostSel && await page.locator(hostSel).count() > 0) {
      /* A hidden host cannot be hovered into view: a tree row inside a panel
       * the phone drawer is not showing would burn the hover timeout once per
       * round for nothing. */
      if (!(await isShown(hostSel))) return false;
      try { await page.locator(hostSel).first().hover({ timeout: 1000 }); }
      catch (_) { return false; }
      await page.waitForTimeout(150);
      continue;
    }
    return false;
  }
  return isShown(desc.selector);
}

async function isShown(selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return false;
    const cs = getComputedStyle(el);
    return cs.display !== "none" && cs.visibility !== "hidden" && !!el.getClientRects().length;
  }, selector).catch(() => false);
}

/* A popover with no aria wiring: the button beside it is its opener. The
 * example menu builds its items on first open, so the reveal must click the
 * opener, not just unhide a container. */
const REVEAL_OPENERS = [
  { hidden: ".eb-emoji-panel", opener: '.eb[data-act="emoji"]' },
  { hidden: ".eb-heading-menu", opener: '.eb[data-act="heading-menu"]' },
  { hidden: ".eb-list-menu", opener: '.eb[data-act="list-menu"]' },
  { hidden: ".eb-more-menu", opener: '.eb[data-act="more-menu"]' },
  { hidden: ".eb-table-menu", opener: '.eb[data-act="table-menu"]' },
  { hidden: ".eb-example-menu", opener: '.eb[data-act="example-menu"]' },
];

/* The descriptor for a key in the state the row boots. */
function descFor(stateId, key) {
  const idx = crawlIndex.get(stateId);
  const d = idx && idx.get(key);
  if (d) return d;
  for (const m of crawlIndex.values()) if (m.has(key)) return m.get(key);
  return null;
}

function markResponses() { return responses.length; }
function rowResponsesSince(mark) {
  return responses.slice(mark).filter((r) => r.page === page);
}

/* The console log holds both pages; only this page's entries are scored. */
function takeConsoleErrors() {
  const mine = consoleErrors.filter((e) => consoleFor(e));
  const rest = consoleErrors.filter((e) => !consoleFor(e));
  consoleErrors.length = 0;
  consoleErrors.push.apply(consoleErrors, rest);
  return mine.map((e) => e.msg);
}

/* U1-U6 are the same for every kind. U7-U9 depend on the row's declarations
 * and the snapshot the driver takes around the gesture. */
async function universal(row, mark, snap, key) {
  const label = row.surface + "/" + row.id + " (" + row.state + ")";
  /* U1 */
  const rejections = await page.evaluate(() => window.__nbMatrix
    ? window.__nbMatrix.rejections : 0);
  check(rejections === 0, label + " U1 unhandled rejection",
    rejections + " rejection(s) during the gesture");
  const cErrs = takeConsoleErrors();
  const cErrs2 = row.allowFailedResource
    ? cErrs.filter((m) => !/Failed to load resource/.test(m)) : cErrs;
  if (row.allowPageErrors) {
    /* The row inserts an example whose own previewed code calls an API the
     * sandbox blocks on purpose (html-live: no service worker, no storage).
     * The error belongs to the example, not to the app under test. */
    check(cErrs2.every((m) => /^pageerror:/.test(m)), label + " U1 console.error",
      cErrs2.filter((m) => !/^pageerror:/.test(m)).slice(0, 2).join(" | "));
  } else {
    check(cErrs2.length === 0, label + " U1 console.error",
      cErrs2.slice(0, 2).join(" | "));
  }
  /* U2 */
  const reqs = rowResponsesSince(mark);
  const http5 = reqs.filter((r) => r.status >= 500);
  let swNote = "";
  if (http5.length) {
    /* A 5xx with no status text is the signature of a worker answering from
     * its own fallback, so name the worker state in the message. */
    swNote = " [" + await page.evaluate(() => {
      const sw = navigator.serviceWorker;
      return sw && sw.controller ? "controlled by " + (sw.controller.scriptURL || "?")
        : "no service worker";
    }).catch(() => "worker state unknown") + "]";
  }
  check(http5.length === 0, label + " U2 HTTP 5xx",
    http5.map((r) => r.status + " " + r.method + " " + r.url).join(" | ") + swNote);
  if (row.allow4xx !== true) {
    const http4 = reqs.filter((r) => r.status >= 400 && r.status < 500 &&
      !(row.expect && row.expect.request &&
        new RegExp(row.expect.request.replace(/^2xx /, "")).test(r.method + " " + r.url)));
    check(http4.length === 0, label + " U2 HTTP 4xx",
      http4.map((r) => r.status + " " + r.method + " " + r.url).join(" | "));
  }
  /* U3 */
  const desc = descFor(row.state, key);
  check(!!desc && !!desc.name, label + " U3 accessible name",
    "the control has no accessible name");
  /* U5: a Settings control leaves the modal open (the close button excepted)
   * and unscrolled. */
  const inSettings = desc && (desc.selector.includes("#settings") ||
    desc.region.startsWith("#settings"));
  if (inSettings || (desc && (desc.region === "#activity-bar" ||
      desc.region === "#activity-bar-right"))) {
    const modal = await page.evaluate(() => {
      const ov = document.getElementById("settings-overlay");
      if (!ov || ov.hidden) return { open: false, scrollTop: 0 };
      const body = ov.querySelector(".settings-body") || ov;
      return { open: true, scrollTop: body.scrollTop };
    });
    if (inSettings && !row.closesModal) {
      check(modal.open, label + " U5 settings modal closed",
        "the control closed #settings-overlay");
    }
    if (modal.open) {
      check(Math.abs((modal.scrollTop || 0) - (snap.settingsScroll || 0)) <= 1,
        label + " U5 settings scroll",
        "scrollTop " + (snap.settingsScroll || 0) + " -> " + modal.scrollTop);
    }
  }
  /* U6: anchor shift, unless the row declares a layout change. A row that
   * closes its modal removes the anchor by design. A row whose control never
   * painted is not a user gesture, so its layout effect is not scored either. */
  if (!row.layoutChange && !row.closesModal && !row.unpainted && snap.anchor) {
    const after = await anchorRect(row.surface, row.state);
    if (after && snap.anchor) {
      const shift = Math.max(Math.abs(after.x - snap.anchor.x),
        Math.abs(after.y - snap.anchor.y),
        Math.abs(after.w - snap.anchor.w),
        Math.abs(after.h - snap.anchor.h));
      check(shift <= 1, label + " U6 layout shift", "anchor moved " + shift.toFixed(1) + "px");
    }
  }
}

async function anchorRect(surface, stateId) {
  const entry = resolveEntry(surface, stateId);
  const recipe = SURFACE_RECIPES[surface] || {};
  const sel = (entry && entry.anchor) || recipe.anchor;
  if (!sel) return null;
  return page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }, sel);
}

/* Drive one gesture and report whether it fired. `hit` is U4's result: a
 * control U4 found occluded is never activated with a DOM click, because that
 * click bypasses the occlusion the user would meet. */
async function gestureFor(row, key, dialogAction, hit) {
  const desc = descFor(row.state, key);
  if (!desc) return { error: "key not in the crawl of this state" };
  await reveal(row.state, key);
  const loc = page.locator(desc.selector);
  if (await loc.count() === 0) return { error: "control not found: " + desc.selector };
  await scrollIntoViewInstant(desc.selector);
  await page.waitForTimeout(80);
  const pre = await page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return null;
    return {
      visible: !!el.getClientRects().length && getComputedStyle(el).visibility !== "hidden",
      disabled: el.disabled === true || el.getAttribute("aria-disabled") === "true",
    };
  }, desc.selector);
  if (!pre) return { error: "control detached: " + desc.selector };
  dialogPlan = dialogAction || null;

  /* U10's two snapshots are taken around the action itself, after the
   * harness's own reveal and scroll, so the harness's scrolling is not
   * mistaken for the control's effect. */
  const probe = await page.evaluate(effectSnapshot, desc.selector);
  await page.evaluate(armMutationProbe);

  let fired = false;
  const occluded = !!(hit && hit.visible && hit.hit === false);
  if (row.action && row.action.gesture === "hover") {
    fired = await loc.first().hover().then(() => true).catch(() => false);
  } else if (row.kind === "choice" && desc.tag === "select") {
    const values = await page.evaluate((s) => {
      const el = document.querySelector(s);
      return Array.from(el.options).map((o) => o.value);
    }, desc.selector);
    const current = await page.evaluate((s) => document.querySelector(s).value, desc.selector);
    const target = values.find((v) => v !== current);
    if (pre.disabled) {
      /* T5 owns a disabled control: it must not change. */
      fired = true;
    } else if (target === undefined) {
      /* A select with no other value offers nothing to choose. The row still
       * runs: U10 then decides whether the empty control is a documented noop
       * or a finding. */
      fired = true;
    } else {
      fired = await loc.first().selectOption(target, { timeout: 4000 })
        .then(() => true).catch(() => false);
    }
  } else if (await page.evaluate((s) => {
    const el = document.querySelector(s);
    return !!el && !!el.closest(".sr-only");
  }, desc.selector)) {
    /* A visually-hidden control is driven the way a screen reader drives it:
     * activate the focused element. A pointer click at a clipped 1×1 box is not
     * a user gesture; a key press can be lost when the list re-renders and
     * drops focus, so the activation goes through DOM click. */
    await loc.first().focus().catch(() => {});
    fired = await loc.first().evaluate((el) => el.click())
      .then(() => true).catch(() => false);
  } else if (await page.evaluate((s) => {
    const el = document.querySelector(s);
    return !!el && ((el.labels && el.labels.length) ||
      !el.getBoundingClientRect().width);
  }, desc.selector)) {
    fired = await tap(loc.first());
  } else if (occluded) {
    /* U4 named an occluder: only a real pointer press can show whether the
     * control is reachable, and a press that lands elsewhere is a failure. */
    fired = await loc.first().click({ timeout: 4000 }).then(() => true).catch(() => false);
  } else if (row.kind === "field") {
    /* A text field's effect is the focus it takes, so it is driven with a
     * pointer press rather than a DOM click. */
    fired = await loc.first().click({ timeout: 4000 }).then(() => true)
      .catch(async () => loc.first().evaluate((el) => { el.focus(); }).then(() => true).catch(() => false));
  } else if (pre.visible && !pre.disabled) {
    /* U4 has already proved this control is the hit target at its own centre,
     * so the activation goes through the element's own click. A pointer press
     * re-scrolls and can land on a neighbour when the tree, the tab strip or
     * the graph list re-renders between the measurement and the press; an
     * element click cannot miss. */
    fired = await loc.first().evaluate((el) => { el.click(); })
      .then(() => true)
      .catch(() => loc.first().click({ timeout: 4000 }).then(() => true).catch(() => false));
  } else {
    fired = await tap(loc.first());
  }
  return {
    error: null, fired, probe,
    visibleAtStart: pre.visible, disabled: pre.disabled, occluded,
  };
}

/* ------------------------------------------------------------ expect read */

async function readExpect(row) {
  const label = row.surface + "/" + row.id + " (" + row.state + ")";
  const exp = row.expect || {};
  if (exp.dom) {
    const want = exp.dom;
    const negate = want.startsWith("!");
    const sel = negate ? want.slice(1) : want;
    const ok = await waitFor(() => page.evaluate(([s, n]) => {
      const el = document.querySelector(s);
      if (!el) return n;
      const cs = getComputedStyle(el);
      const shown = cs.display !== "none" && cs.visibility !== "hidden" && !!el.getClientRects().length;
      return n ? !shown : shown;
    }, [sel, negate]), 4000);
    check(ok, label + " expect.dom", (negate ? "still visible: " : "not visible: ") + sel);
  }
  if (exp.disk) {
    const m = /^([+-])(.+)$/.exec(exp.disk);
    if (m) {
      const want = m[1] === "+";
      const target = m[2].trim();
      const ok = await waitFor(() => fs.existsSync(path.join(DATA, target)) === want, 5000);
      check(ok, label + " expect.disk", (want ? "missing " : "still present ") + target);
    }
  }
  if (exp.config) {
    const ok = await waitFor(() => {
      try {
        const cfg = JSON.parse(fs.readFileSync(path.join(CONFIG, "config.json"), "utf8"));
        return Object.entries(exp.config).every(([k, v]) =>
          JSON.stringify(cfg[k]) === JSON.stringify(v));
      } catch (_) { return false; }
    }, 5000);
    check(ok, label + " expect.config", JSON.stringify(exp.config));
  }
  if (exp.state) {
    const ok = await waitFor(() => {
      try {
        const doc = JSON.parse(fs.readFileSync(path.join(CONFIG, "state.json"), "utf8"));
        const st = (doc.states || {}).default || {};
        return Object.entries(exp.state).every(([k, v]) =>
          JSON.stringify(st[k]) === JSON.stringify(v));
      } catch (_) { return false; }
    }, 5000);
    check(ok, label + " expect.state", JSON.stringify(exp.state));
  }
  if (exp.request) {
    const m = /^(2xx|4xx|5xx|\d{3})\s+(GET|POST|PUT|DELETE|PATCH)\s+(\S+)$/
      .exec(exp.request);
    if (!m) {
      check(false, label + " expect.request", "unparsable: " + exp.request);
    } else {
      const ok = responses.filter((r) => r.page === page).some((r) => {
        const cls = m[1];
        const pass = cls === "2xx" ? r.status >= 200 && r.status < 300
          : cls === "4xx" ? r.status >= 400 && r.status < 500
            : cls === "5xx" ? r.status >= 500 : r.status === Number(cls);
        return pass && r.method === m[2] &&
          (r.url === BASE + m[3] || r.url.startsWith(BASE + m[3] + "?"));
      });
      check(ok, label + " expect.request", exp.request);
    }
  }
  if (exp.dialog) {
    const ok = await waitFor(() => dialogLog.some((d) =>
      d.type === exp.dialog.type &&
      (!exp.dialog.message || new RegExp(exp.dialog.message).test(d.message))), 3000);
    check(ok, label + " expect.dialog",
      "no " + exp.dialog.type + " matching " + exp.dialog.message +
      "; saw " + JSON.stringify(dialogLog.slice(-2)));
  }
}

/* --------------------------------------------------------------- driving */

async function driveRow(row) {
  const entry = resolveEntry(row.surface, row.state);
  if (!entry) {
    check(false, row.surface + "/" + row.id + " (" + row.state + ") G5",
      "no such state for this surface");
    return;
  }
  const label = row.surface + "/" + row.id + " (" + row.state + ")";

  await bootState(row.state, entry, needTreeFor(row.surface, entry));
  if (row.reveal) {
    for (const sel of row.reveal) {
      const loc = page.locator(sel);
      if (await loc.count() > 0) {
        await tap(loc.first());
        await page.waitForTimeout(200);
      }
    }
  }
  if (Array.isArray(row.preType)) {
    for (const step of row.preType) {
      const all = page.locator(step.selector);
      let loc = null;
      for (let i = 0; i < await all.count(); i++) {
        if (await all.nth(i).isVisible()) { loc = all.nth(i); break; }
      }
      if (loc) {
        await tap(loc);
        await loc.fill(step.text);
        if (step.enter !== false) await page.keyboard.press("Enter");
        await page.waitForTimeout(900);
      }
    }
  }
  if (Array.isArray(row.preKeys)) {
    for (const k of row.preKeys) {
      await page.keyboard.press(k);
      await page.waitForTimeout(150);
    }
  }
  await reveal(row.state, row.key);

  /* U4 is a precondition: the control must be the hit target at its own
   * centre before the gesture, because the gesture may legitimately cover it
   * with a modal. */
  const hit = await hitTarget(row.state, row.key);
  if (!hit.found) {
    check(false, label + " U4 reachable", "the control is not in the DOM");
    return;
  }
  if (hit.visible) {
    paintedKeys.add(row.key);
    check(hit.hit, label + " U4 reachable",
      "elementFromPoint(" + Math.round(hit.x) + "," + Math.round(hit.y) + ") hit " + hit.hitTag);
  } else {
    /* U4 is scored only where the control paints in the row's own state
     * (§5 note). A control hidden in every state is G6's finding, not this
     * row's failure: the row still drives it and scores U1/U2/U3/U6/U7. */
    hiddenRows.push(row.surface + "/" + row.id + " (" + row.state + ")");
    row.unpainted = true;
  }

  const takeSnap = async () => ({
    md: mdSnapshot(),
    config: configDoc(),
    state: stateDoc(),
    anchor: await anchorRect(row.surface, row.state),
    settingsScroll: await page.evaluate(() => {
      const ov = document.getElementById("settings-overlay");
      const body = ov && ov.querySelector(".settings-body");
      return body ? body.scrollTop : 0;
    }),
  });
  let snap = await takeSnap();
  const before = await controlState(row.state, row.key);
  const beforeEl = await elementState(row.state, row.key);
  const toggleBefore = await toggleState(row.state, row.key);
  const restore = (row.kind === "toggle" || row.kind === "choice" || row.reversible)
    ? await restoreTarget(row.state, row.key) : null;
  responses.length = 0;
  dialogLog = [];
  consoleErrors = [];
  let mark = markResponses();

  /* ---- the gesture, and U10's observation around it --------------------- */
  let g = null;
  if (row.kind === "destructive") {
    /* §8: a destructive control that prompts is driven twice, dismiss first;
     * one that does not prompt is driven once and says so in its row. */
    if (row.noPrompt === true && !String(row.noPromptReason || "").trim()) {
      check(false, label + " destructive noPrompt reason",
        "noPrompt is declared without a reason");
    }
    g = await gestureFor(row, row.key, { action: "dismiss" }, hit);
    if (g.error || !g.fired) {
      check(false, label + " gesture did not fire",
        g.error || "the click did not reach the control");
      return;
    }
    await settle(page, 250, 5000);
    const prompted = dialogLog.length > 0;
    if (row.noPrompt === true) {
      if (prompted) {
        check(false, label + " destructive prompt",
          "declared noPrompt but raised a " + dialogLog[0].type + " dialog");
      }
    } else if (!prompted) {
      check(false, label + " destructive prompt",
        "the control did not prompt; declare noPrompt with a reason");
    }
    if (prompted) {
      /* Cancel first: nothing may move. */
      const afterCancel = diffMd(snap.md, mdSnapshot());
      check(afterCancel.length === 0, label + " U7 cancel path mutated the notes",
        afterCancel.slice(0, 3).join(", "));
      check(stable(configDoc()) === stable(snap.config),
        label + " U7 cancel path mutated config.json", "config.json changed");
      /* Then the confirm path, from a fixture the cancel path did not touch. */
      await bootState(row.state, entry, needTreeFor(row.surface, entry));
      if (row.reveal) {
        for (const sel of row.reveal) {
          const loc = page.locator(sel);
          if (await loc.count() > 0) { await tap(loc.first()); await page.waitForTimeout(180); }
        }
      }
      await reveal(row.state, row.key);
      snap = await takeSnap();
      responses.length = 0;
      dialogLog = [];
      mark = markResponses();
      const hit2 = await hitTarget(row.state, row.key);
      if (!hit2.found) {
        check(false, label + " gesture did not fire", "the control is gone after the reboot");
        return;
      }
      g = await gestureFor(row, row.key, { action: "accept" }, hit2);
      if (g.error || !g.fired) {
        check(false, label + " gesture did not fire",
          g.error || "the click did not reach the control");
        return;
      }
    }
  } else {
    g = await gestureFor(row, row.key, null, hit);
    if (g.error || !g.fired) {
      check(false, label + " gesture did not fire",
        g.error || "the click did not reach the control");
      return;
    }
  }

  /* U10's observation window: 300 ms during and after the gesture. */
  await page.waitForTimeout(300);
  const eff = await collectEffect(g.probe, row, mark);
  const channels = eff.channels;
  const hasExpect = !!row.expect;
  const isNoop = typeof row.noop === "string";
  if (isNoop && !row.noop.trim()) {
    check(false, label + " U10 noop reason", "the noop declaration has an empty reason");
  }
  /* A control that is disabled in the row's state is T5's subject: it must
   * change nothing, so "no observable effect" is the contract, not a defect.
   * A control that does not paint in the row's state is U4's subject (not
   * scored there): the user cannot reach it either, so the row cannot claim
   * anything about its effect. Those rows are counted as `unpainted`, and G6
   * fails on any of them that never paint anywhere. */
  if (!hasExpect && !isNoop && !g.disabled && !row.unpainted) {
    check(channels.length > 0, label + " U10 no observable effect",
      "no DOM mutation, same-origin request, focus, control state, " +
      "[hidden] or scroll change in 300 ms (" + eff.detail + ")");
  }
  if (hasExpect) effectStats.expect++;
  else if (isNoop) effectStats.noop++;
  else if (g.disabled) effectStats.disabled++;
  else if (row.unpainted) effectStats.unpainted++;
  else if (channels.length) effectStats.effect++;
  else effectStats.none++;

  const immediate = await controlState(row.state, row.key);
  const immediateEl = await elementState(row.state, row.key);
  const immediateToggle = await toggleState(row.state, row.key);

  /* M2: a toggle must actually move. The restore comparison below proves it
   * comes back; this proves it left. */
  if (row.kind === "toggle" && !isNoop && !g.disabled && !row.unpainted &&
      JSON.stringify(immediateToggle) === JSON.stringify(toggleBefore)) {
    check(false, label + " M2 toggle did not move",
      "state unchanged after the gesture: " + JSON.stringify(toggleBefore));
  }

  /* A contenteditable root is one control (the hybrid page, CodeMirror's
   * .cm-content): the matrix proves it takes focus and leaves a caret, and
   * leaves the bytes to the editing suites. */
  const ceDesc = descFor(row.state, row.key);
  if (ceDesc) {
    const ce = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      if (!(el.isContentEditable ||
            el.getAttribute("contenteditable") === "true")) return null;
      const sel2 = window.getSelection();
      return {
        focused: document.activeElement === el || el.contains(document.activeElement),
        ranges: sel2 ? sel2.rangeCount : 0,
      };
    }, ceDesc.selector);
    if (ce) {
      check(ce.focused && ce.ranges > 0, label + " U5 caret",
        "contenteditable focused=" + ce.focused + " rangeCount=" + ce.ranges);
    }
  }

  /* A row that activates a file promotes it to the front of the MRU list. Read
   * now, before U8's restore gesture activates the previous tab and moves the
   * list again; the save is debounced, so poll to a bounded deadline instead
   * of sleeping a fixed span. */
  if (row.mru) {
    const beforeDef = ((snap.state || {}).states || {}).default || {};
    const want = mruExpectation(beforeDef.recentFiles || [], row.mru);
    const readRecent = () => {
      const doc = stateDoc() || {};
      return ((doc.states || {}).default || {}).recentFiles || [];
    };
    const ok = await waitFor(() => JSON.stringify(readRecent()) === JSON.stringify(want), 5000);
    check(ok, label + " U8 MRU promotion",
      JSON.stringify(readRecent()) + " -> expected " + JSON.stringify(want));
  }

  await universal(row, mark, snap, row.key);

  /* The row's own observable, read while the gesture's effect is still in
   * place. U8's restore and U9's reload both undo it, so they run after. */
  await readExpect(row);

  /* U7: every note keeps its bytes. A row that writes a note declares the
   * exact path (`disk: "~path"`); every other path stays byte-identical. */
  const declaredWrites = [];
  const declaredPaths = [];
  if (row.expect && typeof row.expect.disk === "string") {
    const m = /^([+~-])(.+)$/.exec(row.expect.disk);
    if (m) declaredPaths.push(m[2].trim());
    if (m && m[1] === "~") declaredWrites.push(m[2].trim());
  }
  const afterMd = mdSnapshot();
  const d = diffMd(snap.md, afterMd).filter((x) => !declaredPaths.includes(x.slice(1)));
  check(d.length === 0, label + " U7 data-loss", d.slice(0, 4).join(", "));
  for (const w of declaredWrites) {
    /* The save is debounced and lands after the gesture; poll to a bounded
     * deadline rather than sleeping a fixed span (M7). */
    const wrote = await waitFor(() => mdSnapshot()[w] !== snap.md[w], 5000);
    check(wrote, label + " U7 declared write",
      w + " was declared to change and did not");
  }

  /* U9: a declared persisted signal survives a reload. The DOM is read again
   * as well, because a row that only re-reads the file it just wrote has
   * proved the writer, not the control: the control must come back the way the
   * gesture left it. */
  let reloaded = false;
  const wantsReload = row.expect &&
    (row.expect.config || row.expect.state || row.expect.disk);
  if (wantsReload) {
    reloaded = await reloadState(entry);
    if (row.expect.config) {
      const ok = await waitFor(() => {
        try {
          const cfg = JSON.parse(fs.readFileSync(path.join(CONFIG, "config.json"), "utf8"));
          return Object.entries(row.expect.config).every(([k, v]) =>
            JSON.stringify(cfg[k]) === JSON.stringify(v));
        } catch (_) { return false; }
      }, 3000);
      check(ok, label + " U9 persists across reload", JSON.stringify(row.expect.config));
    }
    if (row.expect.state) {
      const ok = await waitFor(() => {
        try {
          const doc = JSON.parse(fs.readFileSync(path.join(CONFIG, "state.json"), "utf8"));
          const st = (doc.states || {}).default || {};
          return Object.entries(row.expect.state).every(([k, v]) =>
            JSON.stringify(st[k]) === JSON.stringify(v));
        } catch (_) { return false; }
      }, 3000);
      check(ok, label + " U9 state persists across reload", JSON.stringify(row.expect.state));
    }
    if (row.expect.disk) {
      const ok = await diskExpectation(row.expect.disk, snap);
      check(ok, label + " U9 disk persists across reload", row.expect.disk);
    }
    /* The control's own state after the reload must equal the state the
     * gesture left it in. A row whose control is gone from the reloaded page
     * (a menu item, a dialog button) has nothing to compare and says nothing. */
    const afterReload = descFor(row.state, row.key);
    if (afterReload) {
      await reveal(row.state, row.key);
      if (row.kind === "toggle" && immediateToggle) {
        const now = await toggleState(row.state, row.key);
        check(JSON.stringify(now) === JSON.stringify(immediateToggle),
          label + " U9 control state persists",
          "after reload " + JSON.stringify(now) + " -> expected " +
          JSON.stringify(immediateToggle));
      } else if (row.kind === "choice" && immediate) {
        const now = await controlState(row.state, row.key);
        check(JSON.stringify(now) === JSON.stringify(immediate),
          label + " U9 control state persists",
          "after reload " + JSON.stringify(now) + " -> expected " +
          JSON.stringify(immediate));
      }
    }
  }

  /* U8: a toggle or choice returns to the exact starting state. T2 checks the
   * control, its track, the parsed config keys and values, and the disk bytes;
   * U8 additionally compares the config/state files byte for byte, which names
   * a writer that rewrites the whole blob. */
  if (row.kind === "toggle" || row.kind === "choice" || row.reversible) {
    if (reloaded) {
      if (row.reveal) {
        for (const sel of row.reveal) {
          const loc = page.locator(sel);
          if (await loc.count() > 0) { await tap(loc.first()); await page.waitForTimeout(180); }
        }
      }
      await reveal(row.state, row.key);
    }
    const d0 = descFor(row.state, row.key);
    const disabled = d0 ? await page.evaluate((s) => {
      const el = document.querySelector(s);
      return !!el && (el.disabled === true || el.getAttribute("aria-disabled") === "true");
    }, d0.selector) : false;
    if (disabled) {
      /* T5: disabled in this state -> it must stay disabled and change nothing. */
      const after = await controlState(row.state, row.key);
      check(JSON.stringify(after) === JSON.stringify(before),
        label + " T5 disabled toggle changed state",
        JSON.stringify({ before, after }));
      const mdNow = mdSnapshot();
      const d = diffMd(snap.md, mdNow);
      check(d.length === 0, label + " T5 disabled toggle wrote disk", d.join(", "));
    } else {
      await reveal(row.state, row.key);
      const d2 = descFor(row.state, row.key);
      if (!d2) {
        check(false, label + " U8 round-trip", "the control is gone after the gesture");
      } else {
        const loc = page.locator(d2.selector);
        if (row.kind === "choice" && d2.tag === "select") {
          try {
            await loc.first().selectOption(restore && restore.value != null
              ? restore.value : (before && before.value), { timeout: 4000 });
          } catch (_) { /* U8 names an unreachable select */ }
        } else if (restore && restore.selector) {
          await tap(page.locator(restore.selector).first());
        } else {
          await tap(loc.first());
        }
        /* The restore is a gesture too: let its writes land, then read. */
        await settle(page, 250, 5000);
        const after = await controlState(row.state, row.key);
        check(JSON.stringify(after) === JSON.stringify(before),
          label + " T2 round-trip state", JSON.stringify({ before, after }));
        if (beforeEl) {
          const afterEl = await elementState(row.state, row.key);
          check(JSON.stringify(afterEl) === JSON.stringify(beforeEl),
            label + " T2 round-trip attributes",
            JSON.stringify({ before: beforeEl, after: afterEl }));
        }
        /* M2: the toggle's own state, its row and its track element must match
         * the pre-gesture snapshot exactly. */
        if (row.kind === "toggle" && toggleBefore) {
          const afterToggle = await toggleState(row.state, row.key);
          check(JSON.stringify(afterToggle) === JSON.stringify(toggleBefore),
            label + " T2 round-trip toggle track",
            JSON.stringify({ before: toggleBefore, after: afterToggle }));
        }
        /* config.json: exact key set and exact values, in any order. The
         * file's byte order is not a contract (POST /api/config stores the
         * client's order, GET sorts it); CONFIG-ORDER proves the writer is
         * stable across two identical saves. Polled, because the restore's
         * write is debounced (M7). */
        const cfgRestored = await waitFor(() => {
          const cfg = configDoc();
          return !!cfg && stable(cfg) === stable(snap.config);
        }, 5000);
        const cfgNow = configDoc();
        check(cfgRestored, label + " U8 round-trip config.json",
          jsonDiff(snap.config, cfgNow || {}, "config.json"));

        /* state.json: every key except the server-owned revs, and except
         * recentFiles when the row activates a file — that path is promoted
         * to the front of the MRU by contract, so the row expects the exact
         * list instead of the old bytes. */
        const stBefore = JSON.parse(JSON.stringify(snap.state || {}));
        const sameState = (a, b) => stable(a) === stable(b);
        const stripped = (doc) => {
          const c = JSON.parse(JSON.stringify(doc));
          for (const k of Object.keys(c.states || {})) delete c.states[k].recentFiles;
          return c;
        };
        const stRestored = await waitFor(() => {
          const st = stateDoc();
          return !!st && (row.mru
            ? sameState(stripped(stBefore), stripped(st))
            : sameState(stBefore, st));
        }, 5000);
        const stAfter = JSON.parse(JSON.stringify(stateDoc() || {}));
        if (row.mru) {
          check(stRestored, label + " U8 round-trip state.json",
            jsonDiff(stripped(stBefore), stripped(stAfter), "state.json"));
        } else {
          check(stRestored, label + " U8 round-trip state.json",
            jsonDiff(stBefore, stAfter, "state.json"));
        }
      }
    }
  }
}

/* Reload into the same state: the fixture on disk is left alone, so a
 * persisted setting must still be there for U9. */
async function reloadState(entry) {
  await page.reload({ waitUntil: "domcontentloaded" });
  const ok = await waitFor(() => page.evaluate(() => window.NB && NB.tabs &&
    document.querySelectorAll("#file-tree .tree-row").length > 0), 20000, 200);
  if (!ok) return false;
  /* The reload's own writes settle before the persisted read (M7). */
  await settle(page, 250, 5000);
  if (entry.setup) {
    try { await entry.setup(page); } catch (_) { /* the row names the result */ }
  }
  return true;
}

/* ------------------------------------------------------------------- main */

function surfaceList() {
  const raw = (process.env.SURFACES || "").trim();
  if (!raw) return DEFAULT_SURFACES.slice();
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

function behaviourAnchors() {
  const text = fs.readFileSync(SPEC_FILE, "utf8");
  const ids = new Set();
  for (const m of text.matchAll(/^\|\s*(C\d+)\s*\|/gm)) ids.add(m[1]);
  return ids;
}

/* B1: split the surfaces across N shards by row count, keeping the doc's
 * surface order inside each shard. A surface is never split: its crawl is one
 * unit, and two processes crawling one surface would fight over one fixture. */
function shardSurfaces(list, shard, rows) {
  const counts = {};
  for (const r of rows) counts[r.surface] = (counts[r.surface] || 0) + 1;
  const order = list.slice().sort((a, b) =>
    ((counts[b] || 0) - (counts[a] || 0)) || (list.indexOf(a) - list.indexOf(b)));
  const buckets = Array.from({ length: shard.count }, () => []);
  const load = new Array(shard.count).fill(0);
  for (const s of order) {
    let k = 0;
    for (let i = 1; i < shard.count; i++) if (load[i] < load[k]) k = i;
    buckets[k].push(s);
    load[k] += counts[s] || 0;
  }
  const mine = buckets[shard.index - 1] || [];
  return list.filter((s) => mine.includes(s));
}

async function main() {
  const crawlOnly = !!process.env.CRAWL_ONLY;
  if (!crawlOnly && !fs.existsSync(ROWS_FILE)) {
    console.error("missing " + path.relative(PROJ, ROWS_FILE) +
      " (build it from the crawl first)");
    process.exit(2);
  }
  const rowsDoc = fs.existsSync(ROWS_FILE)
    ? JSON.parse(fs.readFileSync(ROWS_FILE, "utf8")) : { rows: [], meta: {} };
  let surfaces = surfaceList();
  if (SHARD && SHARD.count > 1) {
    surfaces = shardSurfaces(surfaces, SHARD, rowsDoc.rows || []);
  }
  for (const s of surfaces) {
    if (!ALL_SURFACES.includes(s)) {
      console.error("unknown surface in SURFACES: " + s);
      process.exit(2);
    }
    if (!SURFACE_RECIPES[s]) {
      console.error("surface " + s + " has no recipe yet (stage 2)");
      process.exit(2);
    }
  }
  if (!CHROMIUM_PATH) {
    console.error("No Chromium found. Set CHROMIUM_PATH to a working binary.");
    process.exit(2);
  }
  const rows = (rowsDoc.rows || []).filter((r) => surfaces.includes(r.surface));
  const baseline = (rowsDoc.meta && rowsDoc.meta.baseline) || {};
  const orphanPin = new Set((rowsDoc.meta && rowsDoc.meta.orphans) || []);
  console.log("shard " + (SHARD ? SHARD.index + "/" + SHARD.count : "1/1") +
    ": " + surfaces.join(",") + " (" + rows.length + " rows, port " + PORT + ")");

  await startServer();
  try {
    browser = await playwright.chromium.launch({
      headless: true,
      executablePath: CHROMIUM_PATH,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
  } catch (err) {
    console.error("cannot launch chromium: " + String(err).split("\n")[0]);
    console.error("Set CHROMIUM_PATH to a working binary.");
    server.kill("SIGTERM");
    process.exit(2);
  }
  context = await browser.newContext({
    viewport: VIEW, serviceWorkers: "block",
    permissions: ["clipboard-read", "clipboard-write"],
  });
  page = await context.newPage();
  desktopPage = page;
  /* No heuristic caching of /api/* between reloads: a cached workspace-state
   * body would boot the next state with the previous fixture. */
  try {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  } catch (_) { /* non-Chromium: the reload path is still correct */ }
  attachPageListeners(page);
  await page.addInitScript(initScript);

  /* ---- discover ---------------------------------------------------- */
  const crawl = {
    meta: {
      schema: 1,
      generated: new Date().toISOString().slice(0, 10),
      spec: "docs/testing/control-matrix.md",
      selectors: DISCOVER_SELECTORS,
      excluded: EXCLUSIONS,
      surfaces,
      states: {},
      counts: {},
      /* The keys that painted in each state. The row builder uses this to put
       * a control in a state where it can be seen, not merely enumerated. */
      painted: {},
    },
    discovered: {},
    controls: {},
  };
  await assertConfigOrder();
  const crawlKeys = new Set();
  for (const surface of surfaces) {
    const recipe = SURFACE_RECIPES[surface];
    crawl.discovered[surface] = {};
    crawl.meta.states[surface] = recipe.states.map((s) => s.id);
    crawl.meta.counts[surface] = {};
    crawl.meta.painted[surface] = {};
    for (const raw of recipe.states) {
      const entry = resolveEntry(surface, raw.id);
      const out = await crawlState(surface, raw.id, entry);
      if (out.error) {
        console.log("FAIL crawl " + surface + "/" + entry.id + ": " + out.error);
        failed++;
        findings.push("FAIL crawl " + surface + "/" + entry.id + ": " + out.error);
        crawl.discovered[surface][entry.id] = [];
        crawl.meta.counts[surface][entry.id] = 0;
        continue;
      }
      const keys = out.controls.map((c) => c.key).sort();
      crawl.discovered[surface][entry.id] = keys;
      crawl.meta.counts[surface][entry.id] = keys.length;
      crawl.meta.painted[surface][entry.id] =
        out.controls.filter((c) => c.visible).map((c) => c.key).sort();
      for (const c of out.controls) {
        crawlKeys.add(c.key);
        const prev = crawl.controls[c.key];
        if (!prev) {
          crawl.controls[c.key] = {
            surface, states: [surface + "/" + entry.id], tag: c.tag, role: c.role,
            name: c.name, region: c.region, kind: c.kind, cls: c.cls,
            visible: c.visible, disabled: c.disabled, selector: c.selector,
            hiddenBy: c.hiddenBy, controls: c.controls,
            checked: c.checked, pressed: c.pressed, selected: c.selected,
            options: c.options,
          };
        } else {
          prev.states.push(surface + "/" + entry.id);
          if (c.visible) prev.visible = true;
        }
      }
    }
  }
  for (const key of Object.keys(crawl.controls)) {
    crawl.controls[key].states = Array.from(new Set(crawl.controls[key].states)).sort();
  }
  /* The service-worker page is done: close it so its offline poll cannot leak
   * responses or console errors into the drive. */
  if (swContext) {
    await swContext.close().catch(() => {});
    swContext = null;
    swPage = null;
  }
  fs.mkdirSync(MATRIX_DIR, { recursive: true });
  fs.writeFileSync(process.env.CRAWL_OUT || CRAWL_FILE,
    JSON.stringify(crawl, null, 1) + "\n");

  if (crawlOnly) {
    for (const surface of surfaces) {
      for (const [state, keys] of Object.entries(crawl.discovered[surface])) {
        console.log("crawl " + surface + "/" + state + ": " + keys.length);
      }
    }
    console.log("crawl keys total: " + crawlKeys.size);
    for (const key of Array.from(crawlKeys).sort()) {
      console.log("  " + key + "  [" + crawl.controls[key].kind + "]");
    }
    await browser.close();
    server.kill("SIGTERM");
    process.exit(0);
  }

  /* ---- gate -------------------------------------------------------- */
  const anchors = behaviourAnchors();
  const rowKeys = new Set(rows.map((r) => r.key));
  const discovered = Array.from(crawlKeys).sort();
  const unclassified = discovered.filter((k) => !rowKeys.has(k));
  const stale = rows.filter((r) => !crawlKeys.has(r.key)).map((r) => r.key);
  const badAnchor = rows.filter((r) => !r.behaviour ||
    !anchors.has(String(r.behaviour).replace(/^.*#/, "")));

  for (const key of unclassified) {
    console.log("FAIL G1 unclassified control: " + key);
    failed++;
    findings.push("FAIL G1 unclassified control: " + key);
  }
  for (const key of stale) {
    console.log("FAIL G2 stale row: " + key);
    failed++;
    findings.push("FAIL G2 stale row: " + key);
  }
  for (const r of badAnchor) {
    console.log("FAIL G3 bad behaviour anchor: " + r.surface + "/" + r.id +
      " -> " + r.behaviour);
    failed++;
    findings.push("FAIL G3 bad behaviour anchor: " + r.surface + "/" + r.id);
  }
  for (const surface of surfaces) {
    for (const entry of SURFACE_RECIPES[surface].states) {
      const count = (crawl.meta.counts[surface] || {})[entry.id] || 0;
      const range = ((baseline[surface] || {})[entry.id]) || null;
      if (!range) {
        console.log("FAIL G4 no baseline: " + surface + "/" + entry.id);
        failed++;
        findings.push("FAIL G4 no baseline: " + surface + "/" + entry.id);
        continue;
      }
      if (count < range.min || count > range.max) {
        console.log("FAIL G4 count " + surface + "/" + entry.id + ": " + count +
          " outside [" + range.min + "," + range.max + "]");
        failed++;
        findings.push("FAIL G4 count " + surface + "/" + entry.id + ": " + count);
      }
    }
  }

  /* G6 is computed after the drive: it is the set of discovered controls that
   * no row ever found painted. That is exact — it uses the driver's own reveal
   * machinery instead of guessing which hidden container a click can open. */

  /* GATE_ONLY stops after the gate: used to prove the gate itself can fail
   * without spending a full drive on it. */
  if (process.env.GATE_ONLY) {
    console.log("");
    console.log("gate " + discovered.length + " controls: " + rows.length +
      " rows, " + unclassified.length + " unclassified, " + stale.length +
      " stale, " + failed + " gate failure(s) (G6 needs the drive)");
    await browser.close();
    server.kill("SIGTERM");
    process.exit(failed ? 1 : 0);
  }

  /* ---- drive ------------------------------------------------------- */
  /* Destructive rows and rows that declare a note write run last, so they do
   * not repaint the fixture the other rows read (§8). */
  const writes = (r) => r.kind === "destructive" ||
    (r.expect && typeof r.expect.disk === "string" &&
      r.expect.disk.startsWith("~")) ? 1 : 0;
  const ordered = rows.slice().sort((a, b) => {
    const d = writes(a) - writes(b);
    if (d) return d;
    return (a.surface + "/" + a.state).localeCompare(b.surface + "/" + b.state);
  });
  let driven = 0;
  for (const row of ordered) {
    try {
      await driveRow(row);
      driven++;
    } catch (err) {
      failed++;
      const line = "FAIL " + row.surface + "/" + row.id + " (" + row.state +
        ") driver error: " + String((err && err.message) || err).split("\n")[0];
      console.log(line);
      findings.push(line);
    }
  }

  /* ---- G6 + report -------------------------------------------------- */
  /* G6 is keyed by the control, not by the surface that discovered it: a key
   * that paints on the desktop is not an orphan just because the phone never
   * paints it. One shard cannot see that, so a sharded run leaves G6 to the
   * runner, which has every shard's painted set. */
  const judgeG6 = !SHARD || SHARD.count === 1;
  const newOrphans = [];
  const healedOrphans = [];
  for (const key of discovered) {
    if (paintedKeys.has(key)) {
      if (judgeG6 && orphanPin.has(key)) healedOrphans.push(key);
      continue;
    }
    if (!judgeG6) continue;
    /* A control inside a documented error or alert container is not dead
     * markup: it is reachable only when a render or a bundle load fails, which
     * no fixture can produce without faking the failure. It is reported with
     * that reason rather than silently dropped. */
    const c = crawl.controls[key] || {};
    const errorPath = /#(designer|dw)-(error|alert|readonly)\b/.test(c.selector || "") ||
      /(designer-retry|designer-edit-source|dw-retry|dw-error-edit-source|dw-readonly-edit-source)/
        .test(c.selector || "");
    orphans.push(key);
    const why = "(" + (c.surface || "?") + ", " +
      (errorPath ? "error-path control, needs a failed render: " : "dead markup: ") +
      (c.name || "") + ")";
    if (orphanPin.has(key)) {
      console.log("G6 orphan control: " + key + "  " + why);
    } else {
      /* M4: a key that stops painting is a failing control, not a footnote.
       * The pinned set is what the app already owes a fix; a new one is a
       * render that broke or a control nobody can reach. */
      newOrphans.push(key);
      check(false, "G6 new orphan: " + key, why);
    }
  }
  for (const key of healedOrphans) {
    console.log("note G6 orphan healed: " + key + " (paints now; drop it from meta.orphans)");
  }

  const orphanCount = () => (judgeG6 ? String(orphans.length) : "?");
  /* An unpainted control proves nothing, so its row is reported separately and
   * never counted as covered. */
  const covered = effectStats.expect + effectStats.effect + effectStats.noop +
    effectStats.disabled;
  const pct = rows.length ? Math.round((100 * covered) / rows.length) : 100;
  const effectLine = "effect " + pct + "% (" + covered + "/" + rows.length +
    " rows: " + effectStats.expect + " declared expect, " +
    effectStats.effect + " observed effect, " + effectStats.noop + " noop, " +
    effectStats.disabled + " disabled) | " + effectStats.unpainted +
    " row(s) unpainted with no other claim";

  console.log("");
  if (failed === 0) {
    console.log("ok   " + discovered.length + " controls: " + driven +
      " rows, 0 unclassified, 0 stale, " + orphanCount() +
      " orphan(s), " + effectLine);
  } else {
    console.log("FAIL " + discovered.length + " controls: " + driven +
      " rows driven of " + rows.length + ", " + unclassified.length +
      " unclassified, " + stale.length + " stale, " + orphanCount() +
      " orphan(s), " + failed + " failure(s), " + effectLine);
  }
  if (hiddenRows.length) {
    console.log("note " + hiddenRows.length +
      " row(s) driven with the control unpainted in their state (U4 not scored)");
  }
  /* The shard runner reads this line and merges the shards' gate lines. */
  console.log("MATRIX-SUMMARY " + JSON.stringify({
    shard: SHARD ? SHARD.index + "/" + SHARD.count : "1/1",
    surfaces,
    controls: discovered,
    rows: rows.length,
    driven,
    unclassified,
    stale,
    orphans,
    newOrphans,
    healedOrphans,
    failures: failed,
    expect: effectStats.expect,
    effect: effectStats.effect,
    noop: effectStats.noop,
    disabled: effectStats.disabled,
    unpainted: effectStats.unpainted,
    hidden: hiddenRows.length,
    none: effectStats.none,
    painted: Array.from(paintedKeys).sort(),
    elapsed: Math.round((Date.now() - STARTED) / 1000),
  }));
  await browser.close();
  server.kill("SIGTERM");
  process.exit(failed ? 1 : 0);
}

main().catch(async (err) => {
  console.error("fatal: " + (err && err.stack || err));
  try { if (browser) await browser.close(); } catch (_) {}
  try { if (server) server.kill("SIGTERM"); } catch (_) {}
  process.exit(1);
});
