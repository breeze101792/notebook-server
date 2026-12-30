/* Real-browser test for hybrid (WYSIWYG) mode.
 *
 * jsdom cannot exercise contentEditable: it has no editing engine, no
 * selection, and no native markup insertion, so the DOM a real browser
 * produces (a <div>/<p> on Enter, an atomic caret walk, IME) never
 * appears there. This harness drives the REAL app in a REAL browser via
 * Playwright and asserts the write-back contract against the file on
 * disk.
 *
 * It boots the Flask app against a temp notebook, opens a note, enters
 * hybrid mode through the actual UI button, edits through the real
 * editing engine, and reads the file back from disk.
 *
 * Run:  node tests/browser/test_hybrid_browser.js
 * Env:  BROWSER=chromium|firefox   (default chromium)
 *       CHROMIUM_PATH / FIREFOX_PATH  override the browser binary.
 *       With no override Playwright's bundled browser is used; on
 *       NixOS that bundled build cannot start (its dynamic loader is a
 *       stub), so point the path at a nix-provided browser instead.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const playwright = require("playwright");

const PROJ = path.resolve(__dirname, "..", "..");
const PY = path.join(PROJ, ".venv_" + os.hostname(), "bin", "python");
const BROWSER = (process.env.BROWSER || "chromium").toLowerCase();
if (BROWSER !== "chromium" && BROWSER !== "firefox") {
  throw new Error("BROWSER must be chromium or firefox, got " + BROWSER);
}
const BROWSER_TYPE = playwright[BROWSER];
const { findChromium } = require("./chromium");
const BROWSER_PATH = process.env[
  BROWSER === "firefox" ? "FIREFOX_PATH" : "CHROMIUM_PATH"
] || (BROWSER === "chromium" ? findChromium() : undefined);
const PORT = Number(process.env.PORT || 5099);
const BASE = "http://127.0.0.1:" + PORT;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nb-browser-"));
const DATA = path.join(tmp, "notebook");
const CONFIG = path.join(tmp, "config");
fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(CONFIG, { recursive: true });
fs.writeFileSync(path.join(CONFIG, "config.json"), "{}");

// The reported trigger: an empty heading and a heading whose only
// content is an inline code run of spaces.
const NOTE = "notes/reported.md";
const SOURCE = "## Commands\n\n###\n\n### `   `\n\nRun `audiochat chat`.\n";

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log("  ok   " + name); }
  else { failed++; console.log("  FAIL " + name + (detail ? "  [" + detail + "]" : "")); }
}

function writeNote(rel, body) {
  const p = path.join(DATA, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
  return p;
}
function readNote(rel) { return fs.readFileSync(path.join(DATA, rel), "utf8"); }

// Put the caret at the end of a block's contents. An empty block has zero
// height, so a real click cannot land on it; the app's own caret helpers
// build the same range. Typing afterwards is still the native engine.
async function caretInBlock(page, selector, index) {
  await page.evaluate(({ selector, index }) => {
    const all = document.querySelectorAll(selector);
    const el = all[index < 0 ? all.length + index : (index || 0)];
    el.focus();
    const r = document.createRange();
    r.selectNodeContents(el);
    r.collapse(false);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }, { selector, index });
}

/* The desktop edit bar's geometry (docs/ui/edit-bar-density.md AC1, AC2).
 * The bar is one component in hybrid and source mode, so both call this.
 * `tool` is read from the token rather than pinned, so a failure names the
 * tier it expected. `paneWidth` and `controls` are reported, not asserted:
 * the rows a column takes are a measurement. */
async function editBarGeometry(page) {
  return page.evaluate(() => {
    const bar = document.getElementById("edit-bar");
    const root = getComputedStyle(document.documentElement);
    const tool = parseFloat(root.getPropertyValue("--control-h-md"));
    const radiusToken = root.getPropertyValue("--radius-sm").trim();
    const cs = getComputedStyle(bar);
    const buttons = [...bar.querySelectorAll(
      ":scope > .eb, :scope > .eb-overflow > .eb, :scope > .eb-emoji-wrap > .eb," +
      " :scope > .eb-actions > .eb")].filter((b) => !b.hidden && b.offsetParent);
    const rect = bar.getBoundingClientRect();
    const padY = parseFloat(cs.paddingTop);
    const rowGap = parseFloat(cs.rowGap);
    const seam = parseFloat(cs.borderBottomWidth);
    const rowTops = [];
    for (const b of buttons) {
      const top = b.getBoundingClientRect().top;
      if (!rowTops.some((t) => Math.abs(t - top) < 2)) rowTops.push(top);
    }
    const rows = rowTops.length;
    const heights = [...new Set(buttons.map((b) =>
      Math.round(b.getBoundingClientRect().height)))];
    const widths = buttons.map((b) => b.getBoundingClientRect().width);
    const clipped = buttons.filter((b) => {
      const r = b.getBoundingClientRect();
      return r.top < rect.top - 0.5 || r.bottom > rect.bottom + 0.5;
    }).length;
    const pageRect = document.getElementById("viewer-content").getBoundingClientRect();
    const tabBar = document.getElementById("tab-bar").getBoundingClientRect().height;
    return {
      tool, rows, heights,
      minWidth: Math.min(...widths),
      btnRadius: getComputedStyle(buttons[0]).borderRadius,
      radiusToken,
      barHeight: rect.height,
      tabBar,
      paneWidth: document.getElementById("editor-pane").clientWidth,
      controls: buttons.length,
      expected: Math.max(tabBar, 2 * padY + seam + rows * tool + (rows - 1) * rowGap),
      clipped,
      pageTop: pageRect.top,
      barBottom: rect.bottom,
    };
  });
}

// Save the hybrid DOM, then exit hybrid mode. The edit bar no longer
// has a combined Save & Exit button, so tests drive the two actions.
async function saveAndExit(page) {
  await page.evaluate(() => window.NB.hybrid.save());
  await page.click("#close-edit-btn");
}

/* Close the hybrid edit bar. A clean session exits at once; a dirty session
 * opens #edit-exit-dialog (docs/ui/edit-exit-dialog.md), where the caller's
 * chosen answer is clicked. A native window.confirm on this path is a
 * failure, so the helper records and dismisses any it sees and asserts zero.
 * Returns whether the dialog opened. */
async function closeEditBar(page, action, label) {
  const seen = [];
  const onDlg = async (d) => {
    seen.push(d.type() + ": " + d.message());
    await d.dismiss();
  };
  page.on("dialog", onDlg);
  try {
    await page.click("#close-edit-btn");
    await page.waitForFunction(
      () => !window.NB.hybrid.isActive() ||
        !document.getElementById("edit-exit-dialog").hidden,
      null, { timeout: 8000 });
    const opened = await page.evaluate(() =>
      !document.getElementById("edit-exit-dialog").hidden);
    const answer = action || "discard";
    if (opened) {
      await page.click("#edit-exit-" + answer);
      if (answer !== "keep") {
        await page.waitForFunction(
          () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      }
    }
    check((label || "close edit bar") + ": no native dialog on the hybrid exit path",
      seen.length === 0, JSON.stringify(seen));
    return opened;
  } finally {
    page.off("dialog", onDlg);
  }
}

// Open a note and wait until the SPA has actually made it the active tab.
// A `?file=` navigation is a full page load, but boot is asynchronous: it
// restores the saved session first, then applies the deep link. Waiting for a
// generic selector can match the previously restored tab and act on the wrong
// note, so every `?file=` open in this suite waits for the requested path.
async function toggleDebugPane(page) {
  const inline = await page.evaluate(() => {
    const b = document.getElementById("hybrid-debug-btn");
    return !!(b && b.offsetParent);
  });
  if (!inline) await page.click('#edit-bar [data-act="more-menu"]');
  await page.click("#hybrid-debug-btn");
  await page.waitForTimeout(60);
}

async function gotoNote(page, rel) {
  await page.goto(BASE + "/?file=" + encodeURIComponent(rel));
  await page.waitForFunction((p) => window.NB && window.NB.tabs &&
    window.NB.tabs.getActive() === p, rel, { timeout: 15000 });
}

/* --- behavior matrix (§4, §8.2) ------------------------------------- *
 * matrix/hybrid-caret-matrix.json holds one row per §4 table row that is
 * expressible as exact note bytes. Each row runs on its own: a fresh note
 * on disk, a fresh boot, the caret at the §3 position, the real key through
 * Playwright, an explicit save, an exit, then a byte compare. Only bytes,
 * POST counts, and page errors are asserted (R4: no timing assertion).
 *
 * Row classes: scored (no status), "spec-divergent" (the doc marks it open
 * or self-conflicting), "engine" (native-engine dependent), "blocked" (the
 * docs pin no bytes: observed and reported, never scored). A row with
 * `after: null` is blocked by definition and has nothing to compare.
 */
const MATRIX_FILE = path.join(__dirname, "matrix", "hybrid-caret-matrix.json");
const MATRIX_NOTE_DIR = "notes/matrix/";
const MATRIX_TIMEOUT_MS = 30000;
/* Wait for the app's own 50 ms input debounce before saving. This is a
 * wait, never an assertion: no row scores a timing. */
const MATRIX_INPUT_SETTLE_MS = 150;
// The session is live before the edit bar appears and the caret is seated;
// a caret placed in that window is overwritten. See the placement block.
const MATRIX_ENTRY_SETTLE_MS = 450;
// Typing with no delay outruns the live inline rules (`**b**` -> bold), which
// then never fire and the row measures escaped delimiters instead.
const MATRIX_TYPE_DELAY_MS = 15;
const MATRIX_TAG_RE = /<\/?[a-zA-Z][^>]*>/;
const MATRIX_FENCE_RE = /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[ \t]*$/gm;
const MATRIX_FORBIDDEN = ["data-hybrid-", "contenteditable", "hljs"];
const MATRIX_SENTINEL_RE = /[\u0000\u0001\u200b\u200c\u200d\ufeff]/;
const MATRIX_SELECTOR = {
  "paragraph": ":scope > p",
  "atx-heading": ":scope > h1, :scope > h2, :scope > h3, :scope > h4," +
    " :scope > h5, :scope > h6",
  "setext": ":scope > h1, :scope > h2",
  "bullet-list": ":scope > ul > li",
  "ordered-list": ":scope > ol > li",
  "nested-list": ":scope > ul > li > ul > li, :scope > ol > li > ol > li",
  "task-list": ":scope > ul > li:has(> input[type=checkbox], > p > input[type=checkbox])",
  "blockquote": ":scope > blockquote",
  "fenced-code": ":scope > pre",
  "indented-code": ":scope > pre",
  "hr": ":scope > .nb-rule",
  "table": ":scope > table",
  "raw-html": ":scope > div, :scope > details, :scope > section, :scope > figure",
  "plugin-fence": ":scope > pre, :scope > [data-hybrid-atomic]," +
    " :scope > .mermaid-container",
  // The remaining constructs. `table-cell` rows reuse "table" with their own
  // `cell: [row, col]`; the rule rows reuse "hr" (`:scope > .nb-rule`).
  "image": ":scope > p:has(> img)",
  "details": ":scope > details",
  "figure": ":scope > figure",
  "dl": ":scope > dl",
  "heading-in-quote": ":scope > blockquote > h1, :scope > blockquote > h2," +
    " :scope > blockquote > h3",
  "heading-in-list": ":scope > ul > li > h1, :scope > ul > li > h2," +
    " :scope > ul > li > h3, :scope > ol > li > h1," +
    " :scope > ol > li > h2, :scope > ol > li > h3",
  "mermaid": ":scope > .mermaid-container",
  "wavedrom": ":scope > .wavedrom-container",
  "dot": ":scope > .viz-container",
  "katex": ":scope > .katex-container",
  "html-live": ":scope > .htmlpreview-card",
  "svg": ":scope > .svg-container",
};
const MATRIX_MODE = { "SelectAll": "ALL", "SelectBlock": "BLOCK" };
/* One expected error class: the sandboxed html-live frame is denied
 * navigator.serviceWorker (see test_reader_syntax_browser.js). */
const SANDBOX_SW_RE =
  /Service worker is disabled because the context is sandboxed/;

/* Runs in the page. Places the collapsed caret for a §3 position, or builds
 * the selection a `SelectAll` / `SelectBlock` step needs. */
function setMatrixSelection(spec) {
  const root = document.getElementById("viewer-content");
  const texts = (node) => {
    const out = [];
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT, null);
    let n;
    while ((n = walker.nextNode())) {
      // Marked wraps a block's content in a <p>/<li> child and leaves the
      // whitespace between elements as text nodes. They are not content: a
      // caret placed in one sits BEFORE the block, not at T or E, so a
      // quote/list row measured a no-op that the app does perform.
      if (!n.nodeValue.trim()) continue;
      out.push(n);
    }
    return out;
  };
  let el = null;
  if (spec.mode !== "ALL") {
    if (spec.cell) {
      const table = root.querySelector(spec.selector);
      const tr = table && table.rows[spec.cell[0]];
      el = (tr && tr.cells[spec.cell[1]]) || null;
    } else {
      const all = root.querySelectorAll(spec.selector);
      const i = spec.index < 0 ? all.length + spec.index : spec.index;
      el = all[i] || null;
      // A fence's caret lives in its <code>: the <pre> also holds the
      // language pill and the Copy button, so "the end of the block" is the
      // end of the code, not the end of the <pre> (typing there landed in the
      // Copy button and the row measured an unchanged file). A structural
      // selection still targets the whole <pre>.
      if (el && el.tagName === "PRE" && spec.mode !== "BLOCK" && spec.mode !== "ALL") {
        el = el.querySelector("code") || el;
      }
    }
  }
  root.focus();
  const range = document.createRange();
  if (spec.mode === "ALL" || (spec.mode === "BLOCK" && !el)) {
    range.selectNodeContents(root);
  } else if (spec.mode === "BLOCK") {
    range.selectNodeContents(el);
  } else if (!el) {
    // An empty note has no block element: the caret sits on the root.
    range.setStart(root, 0);
    range.collapse(true);
  } else if (spec.mode === "S" || spec.mode === "B") {
    const parent = spec.mode === "S" ? el : el.parentNode;
    const offset = spec.mode === "S" ? 0
      : Array.prototype.indexOf.call(parent.childNodes, el) + 1;
    range.setStart(parent, offset);
    range.collapse(true);
  } else if (spec.mode === "T" || spec.mode === "EMPTY") {
    const tn = texts(el);
    range.setStart(tn.length ? tn[0] : el, 0);
    range.collapse(true);
  } else if (spec.mode === "M") {
    const tn = texts(el);
    // The middle of the CONTENT, not of textContent: marked leaves the
    // whitespace between elements in the string, so floor(textContent/2)
    // landed one character past the middle in a quote or list.
    let target = Math.floor(tn.reduce((n, t) => n + t.length, 0) / 2);
    let placed = false;
    for (const t of tn) {
      if (placed) break;
      if (target <= t.length) { range.setStart(t, target); placed = true; }
      else target -= t.length;
    }
    if (!placed) range.setStart(el, el.childNodes.length);
    range.collapse(true);
  } else { // E
    const tn = texts(el);
    if (tn.length) range.setStart(tn[tn.length - 1], tn[tn.length - 1].length);
    else range.setStart(el, el.childNodes.length);
    range.collapse(true);
  }
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

/* Fenced blocks are copied by the serializer verbatim, so a tag inside one
 * is the owner's code, not chrome (I4 says "outside a fence"). */
function stripFences(md) {
  return md.replace(MATRIX_FENCE_RE, "");
}
function tagsOf(md) {
  return (stripFences(md).match(/<\/?[a-zA-Z][^>]*>/g) || []).sort();
}

function withTimeout(promise, ms, label) {
  let timer;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("row timed out after " + ms +
      " ms: " + label)), ms);
  });
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

async function runHybridMatrix(page, pageErrors) {
  const spec = JSON.parse(fs.readFileSync(MATRIX_FILE, "utf8"));
  const rows = spec.rows || [];
  const skipped = spec.skipped || [];
  const posts = [];
  const onRequest = (req) => {
    if (req.method() === "POST" && req.url().indexOf("/api/file") !== -1) {
      posts.push(req.url());
    }
  };
  page.on("request", onRequest);

  let ok = 0;
  let failed = 0;
  let divergent = 0;
  let blockedCount = 0;
  let acceptedCount = 0;
  let acceptedMatches = 0;
  let knownBugFixed = 0;
  let sandboxFrameErrors = 0;
  const failures = [];
  const divergences = [];
  const blockedRows = [];
  const acceptedRows = [];
  const knownBugRows = [];

  for (const row of rows) {
    const rel = MATRIX_NOTE_DIR + row.id + ".md";
    const kind = row.status || "assert";
    const scored = kind === "assert";
    const baseline = pageErrors.length;
    let got = null;
    let error = null;

    try {
      await withTimeout((async () => {
        writeNote(rel, row.before);
        await gotoNote(page, rel);
        await page.waitForSelector("#viewer-content", { timeout: MATRIX_TIMEOUT_MS });
        await page.waitForTimeout(MATRIX_INPUT_SETTLE_MS);
        await page.click("#edit-toggle");
        await page.waitForFunction(() => document.getElementById("viewer-content")
          .getAttribute("contenteditable") === "true", null,
          { timeout: MATRIX_TIMEOUT_MS });
        // The session re-seats the caret once it is live, so a caret placed
        // during the entry paint is discarded. Settle, place it twice, and
        // press at once: without this the marker-peel rows measured a
        // discarded selection and looked like no-ops.
        await page.waitForTimeout(MATRIX_ENTRY_SETTLE_MS);
        // A row whose selector matches nothing must say so. Without this the
        // BLOCK/ALL path selected the whole note, and an empty nested item
        // (which marked does not render) looked like a note-wiping defect.
        const targetOk = await page.evaluate((spec) => {
          // Only a structural selection needs a target: an empty note has no
          // block to place a caret in, and the helper falls back to the root.
          if (spec.mode !== "BLOCK") return true;
          const root = document.getElementById("viewer-content");
          if (spec.cell) {
            const t = root.querySelector(spec.selector);
            const tr = t && t.rows[spec.cell[0]];
            return !!(tr && tr.cells[spec.cell[1]]);
          }
          const all = root.querySelectorAll(spec.selector);
          const i = spec.index < 0 ? all.length + spec.index : spec.index;
          return i >= 0 && i < all.length;
        }, {
          selector: MATRIX_SELECTOR[row.target || row.block] || row.block,
          index: typeof row.index === "number" ? row.index : 0,
          cell: row.cell || null,
          mode: MATRIX_MODE[row.operation.split(",")[0]] || row.position,
        });
        if (!targetOk) throw new Error("target selector matched nothing: " +
          (MATRIX_SELECTOR[row.target || row.block] || row.block));
        // From here the row owns the file: entering hybrid writes nothing.
        posts.length = 0;
        const placeCaret = () => page.evaluate(setMatrixSelection, {
          selector: MATRIX_SELECTOR[row.target || row.block] || row.block,
          index: typeof row.index === "number" ? row.index : 0,
          cell: row.cell || null,
          mode: MATRIX_MODE[row.operation.split(",")[0]] || row.position,
        });
        await placeCaret();
        await page.waitForTimeout(MATRIX_INPUT_SETTLE_MS);
        await placeCaret();
        for (const step of row.operation.split(",")) {
          if (step === "NoOp") continue;
          if (MATRIX_MODE[step]) {
            await page.evaluate(setMatrixSelection, {
              selector: MATRIX_SELECTOR[row.target || row.block] || row.block,
              index: typeof row.index === "number" ? row.index : 0,
              cell: row.cell || null,
              mode: MATRIX_MODE[step],
            });
          } else if (step.indexOf("Type:") === 0) {
            await page.keyboard.type(step.slice("Type:".length),
              { delay: MATRIX_TYPE_DELAY_MS });
          } else {
            await page.keyboard.press(step);
          }
        }
        await page.waitForTimeout(MATRIX_INPUT_SETTLE_MS);
        await page.evaluate(() => window.NB.hybrid.save());
        await page.click("#close-edit-btn");
        await page.waitForFunction(() => !window.NB.hybrid.isActive(), null,
          { timeout: MATRIX_TIMEOUT_MS });
        await page.waitForTimeout(MATRIX_INPUT_SETTLE_MS);
        got = readNote(rel);
      })(), MATRIX_TIMEOUT_MS, row.id);
    } catch (err) {
      error = err;
    }

    // Invariants: every row, scored or not.
    // The html-live frame is sandboxed without allow-same-origin, so its
    // own serviceWorker access throws one specific SecurityError inside
    // the frame. That is the sandbox working, not a page fault -- the same
    // filter test_reader_syntax_browser.js applies to its syntax pass.
    const rowErrorsAll = pageErrors.slice(baseline);
    const rowErrorsLive = rowErrorsAll.filter((e) => !SANDBOX_SW_RE.test(e));
    sandboxFrameErrors += rowErrorsAll.length - rowErrorsLive.length;
    // A failing row must say WHICH page error it caught; "page error"
    // alone sent the reader back to the suite log.
    const rowErrors = rowErrorsLive
      .map((e) => String(e).split("\n")[0]).join(" / ");
    const pageOk = rowErrorsLive.length === 0;
    const bytesOk = got != null;
    const htmlOk = !bytesOk ? false
      : row.allowHtml ? JSON.stringify(tagsOf(row.before)) === JSON.stringify(tagsOf(got))
        : !MATRIX_TAG_RE.test(stripFences(got));
    const chromeOk = !bytesOk ? false
      : !MATRIX_FORBIDDEN.some((s) => got.indexOf(s) !== -1);
    const sentinelOk = !bytesOk ? false : !MATRIX_SENTINEL_RE.test(got);
    // I3: a save whose output equals the bytes already on disk writes nothing.
    const noPost = !bytesOk ? false : (got !== row.before || posts.length === 0);
    const same = bytesOk && row.after !== null && got === row.after;
    const clean = bytesOk && same && htmlOk && chromeOk && sentinelOk && pageOk && noPost;

    const detail = row.id + " | before " + JSON.stringify(row.before) +
      " | " + row.operation + "@" + row.position + " | expected " +
      JSON.stringify(row.after) + " | got " + JSON.stringify(got) +
      (error ? " | error " + String(error.message || error).split("\n")[0] : "") +
      (bytesOk && !htmlOk ? " | html invariant" : "") +
      (bytesOk && !chromeOk ? " | chrome in file" : "") +
      (bytesOk && !sentinelOk ? " | sentinel in file" : "") +
      (!pageOk ? " | page error: " + rowErrors : "") +
      (!noPost ? " | wrote " + posts.length + " POST(s) on a no-op row" : "");

    if (scored) {
      if (clean) ok++;
      else { failed++; failures.push(detail); }
      check("matrix " + row.id, clean, clean ? undefined : detail);
    } else if (kind === "blocked" || row.after === null) {
      blockedCount++;
      blockedRows.push(row.id + " | observed " + JSON.stringify(got) +
        (error ? " | error " + String(error.message || error).split("\n")[0] : "") +
        (!htmlOk || !chromeOk || !sentinelOk || !pageOk ? " | invariant broken" +
          (!pageOk ? " (" + rowErrors + ")" : "") : ""));
    } else {
      const line = row.id + " | observed " + JSON.stringify(got) +
        " | expected " + JSON.stringify(row.after) +
        (!htmlOk || !chromeOk || !sentinelOk || !pageOk ? " | invariant broken" +
          (!pageOk ? " (" + rowErrors + ")" : "") : "") +
        (error ? " | error " + String(error.message || error).split("\n")[0] : "");
      if (kind === "known-bug") {
        // A real defect the triage recorded. It must move to `assert` once
        // fixed; a row that starts matching is reported as news, not a pass.
        knownBugRows.push(line);
        if (same) knownBugFixed++;
      } else if (kind === "accepted") {
        // By design (a native convention, or a documented limitation).
        acceptedCount++;
        if (same) acceptedMatches++;
        else acceptedRows.push(line);
      } else {
        divergent++;
        divergences.push(row.id + " [" + kind + "] " +
          (same ? "matches" : "differs") + " | observed " + JSON.stringify(got) +
          " | expected " + JSON.stringify(row.after) +
          (!htmlOk || !chromeOk || !sentinelOk || !pageOk ? " | invariant broken" : ""));
      }
    }
  }
  page.off("request", onRequest);

  console.log("\n--- behavior matrix (§4) " + "-".repeat(40));
  console.log("  rows " + rows.length + ": ok " + ok + ", failed " + failed +
    ", accepted " + acceptedCount + ", known-bug " + knownBugRows.length +
    ", spec-divergent/engine " + divergent + ", blocked " + blockedCount +
    ", not expressible " + skipped.length);
  if (knownBugRows.length) {
    console.log("  --- KNOWN BUGS: real defects, reported not scored ---");
    for (const k of knownBugRows) console.log("  bug  " + k);
    if (knownBugFixed) {
      console.log("  " + knownBugFixed + " known-bug row(s) now match: move them " +
        "to \"assert\" in the matrix file.");
    }
  }
  if (acceptedRows.length) {
    console.log("  --- accepted rows that differ from their transcribed bytes ---");
    for (const a of acceptedRows) console.log("  acc  " + a);
  }
  if (divergences.length) {
    console.log("  --- reported, not scored (spec-divergent / engine) ---");
    for (const d of divergences) console.log("  div  " + d);
  }
  if (blockedRows.length) {
    console.log("  --- BLOCKED: the docs pin no expected bytes (observed only) ---");
    for (const b of blockedRows) console.log("  blk  " + b);
  }
  if (skipped.length) {
    console.log("  --- not expressible as a key row (skipped) ---");
    for (const s of skipped) console.log("  skip " + s.doc + "  " + s.row + "\n        " + s.reason);
  }
  if (failures.length) {
    console.log("  --- failures ---");
    for (const f of failures) console.log("  FAIL " + f);
  }
  if (sandboxFrameErrors) {
    console.log("  note: ignored " + sandboxFrameErrors +
      " sandboxed html-live frame serviceWorker error(s) (the sandbox working)");
  }
  console.log("MATRIX: " + (failed ? "FAIL" : "PASS") + " (" + ok + " ok, " +
    failed + " failed, " + knownBugRows.length + " known-bug, " +
    acceptedCount + " accepted, " + divergent + " divergent)");
}

async function waitForServer(child) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(BASE + "/api/auth");
      if (r.ok || r.status === 401) return;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("server did not start");
}

async function main() {
  const p = writeNote(NOTE, SOURCE);
  const child = spawn(PY, ["app.py", "--host", "127.0.0.1", "--port", String(PORT)], {
    cwd: PROJ,
    env: Object.assign({}, process.env, {
      NOTEBOOK_DATA_DIR: DATA,
      NOTEBOOK_CONFIG_DIR: CONFIG,
    }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverLog = "";
  child.stdout.on("data", (d) => { serverLog += d; });
  child.stderr.on("data", (d) => { serverLog += d; });

  let browser;
  try {
    browser = await BROWSER_TYPE.launch({
      headless: true,
      executablePath: BROWSER_PATH,
      args: BROWSER === "chromium"
        ? ["--no-sandbox", "--disable-dev-shm-usage"] : [],
    });
  } catch (err) {
    // A missing or unlaunchable browser is an environment problem, not a
    // product failure: say so plainly instead of dumping the Playwright
    // stack, and make the exit code distinct from a failed assertion.
    console.error("cannot launch " + BROWSER + ": " + String(err).split("\n")[0]);
    console.error("Set " + (BROWSER === "firefox" ? "FIREFOX_PATH" : "CHROMIUM_PATH") +
      " to a working binary, or install the browser for this platform.");
    child.kill("SIGTERM");
    process.exit(2);
  }
  try {
    await waitForServer(child);
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(String(e)));

    // Boot straight to the note via the app's own deep link.
    await gotoNote(page, NOTE);
    await page.waitForSelector("#viewer-content h2", { timeout: 15000 });

    // --- no-op: enter hybrid, change nothing, exit -----------------
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    await page.click("#close-edit-btn");
    await page.waitForFunction(
      () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
    check("real browser: clean enter+exit preserves the file bytes",
      readNote(NOTE) === SOURCE, JSON.stringify(readNote(NOTE)));

    // --- no-op: clean Save then exit issues no write --------------------
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    const mtimeBefore = fs.statSync(p).mtimeMs;
    await saveAndExit(page);
    await page.waitForFunction(
      () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
    await new Promise((r) => setTimeout(r, 400));
    check("real browser: clean Save then exit leaves the file untouched",
      readNote(NOTE) === SOURCE && fs.statSync(p).mtimeMs === mtimeBefore,
      JSON.stringify(readNote(NOTE)));

    // --- chrome: the edit bar shares the tab bar's 34 px row ----------
    // The contract (docs/ui/edit-bar-density.md D-34): 30 px controls
    // (--control-h-md) in a min-height: 34px line; one row at 1920 /
    // 1440 / 1280 with default panes and --font-scale: 1; two rows 65 px
    // at 1100 / 861. A coarse pointer above 1023 px keeps 44.
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    const barGeo = await editBarGeometry(page);
    check("real browser: every inline edit-bar control is the " + barGeo.tool +
      " px md tier",
      barGeo.heights.length === 1 && barGeo.heights[0] === barGeo.tool &&
      barGeo.minWidth >= barGeo.tool && barGeo.btnRadius === barGeo.radiusToken,
      JSON.stringify(barGeo));
    check("real browser: the edit bar's one row matches the tab bar",
      Math.abs(barGeo.barHeight - barGeo.tabBar) <= 0.5 && barGeo.rows === 1,
      JSON.stringify(barGeo));
    check("real browser: the edit bar's height is its rows, padding and seam",
      Math.abs(barGeo.barHeight - barGeo.expected) <= 0.5 && barGeo.rows >= 1,
      JSON.stringify(barGeo));
    check("real browser: no edit-bar control is clipped, and the page starts at the bar",
      barGeo.clipped === 0 && Math.abs(barGeo.pageTop - barGeo.barBottom) <= 0.5,
      JSON.stringify(barGeo));
    await page.click("#close-edit-btn");
    await page.waitForFunction(
      () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });

    // --- AC1 in source mode: one bar, one size -------------------------
    // The change resizes the CM6 editor's toolbar identically (viewer.js
    // calls the same show()). Measured at the same 1280x800 window.
    // The single top-bar button opens the configured default mode, so pick
    // Source (plain) for this measurement.
    await page.evaluate(() => window.NB.app.setDefaultEditMode("source-plain"));
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("edit-toggle").classList.contains("editing") &&
        !document.getElementById("edit-bar").hidden, null, { timeout: 8000 });
    const srcGeo = await editBarGeometry(page);
    check("real browser: the source edit bar's controls are the same " +
      srcGeo.tool + " px md tier",
      srcGeo.heights.length === 1 && srcGeo.heights[0] === srcGeo.tool &&
      srcGeo.minWidth >= srcGeo.tool && srcGeo.btnRadius === srcGeo.radiusToken,
      JSON.stringify(srcGeo));
    check("real browser: the source edit bar's one row matches the tab bar",
      Math.abs(srcGeo.barHeight - srcGeo.tabBar) <= 0.5 && srcGeo.rows === 1,
      JSON.stringify(srcGeo));
    check("real browser: the source edit bar's height is its rows, padding and seam",
      Math.abs(srcGeo.barHeight - srcGeo.expected) <= 0.5 && srcGeo.rows >= 1,
      JSON.stringify(srcGeo));
    check("real browser: no source edit-bar control is clipped, and the page starts at the bar",
      srcGeo.clipped === 0 && Math.abs(srcGeo.pageTop - srcGeo.barBottom) <= 0.5,
      JSON.stringify(srcGeo));
    await page.evaluate(() => {
      document.getElementById("save-btn").hidden = false;
      window.NB.editbar.reflow();
    });
    await page.waitForTimeout(80);
    const dirtyGeo = await editBarGeometry(page);
    check("real browser: source dirty still fits one 34 px row at 1280",
      dirtyGeo.rows === 1 && Math.abs(dirtyGeo.barHeight - dirtyGeo.tabBar) <= 0.5,
      JSON.stringify(dirtyGeo));
    await page.evaluate(() => {
      document.getElementById("save-btn").hidden = true;
      window.NB.editbar.reflow();
    });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => !document.getElementById("edit-toggle").classList.contains("editing"),
      null, { timeout: 8000 });
    await page.evaluate(() => window.NB.app.setDefaultEditMode("hybrid"));

    // --- the wrap: rows and bar height per editor column ----------------
    /* How many rows the bar takes is a measurement, not a contract: it
     * moves with the editor column and the font stack. What the contract
     * fixes is AC2 -- the bar is exactly its rows, padding, row gaps and
     * seam, nothing is clipped, and the page starts at the bar -- so that
     * is asserted at every width and the rows are printed for the design
     * doc's table (edit-bar-density.md §2, §9). 861 is the narrowest
     * desktop shell: the phone query starts at 860, and the debug toggle
     * is hidden below a 1140 window, so that column carries one control
     * fewer. */
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    const WRAP_COLUMNS = [
      { window: 1920, pane: 1344 },
      { window: 1440, pane: 864 },
      { window: 1280, pane: 704 },
      { window: 1100, pane: 524 },
      { window: 861, pane: 393 },
    ];
    const WRAP_EXPECT_ROWS = { 1920: 1, 1440: 1, 1280: 1, 1100: 2, 861: 2 };
    const wrapRows = [];
    for (const col of WRAP_COLUMNS) {
      await page.setViewportSize({ width: col.window, height: 800 });
      await page.waitForTimeout(150);
      const geo = await editBarGeometry(page);
      wrapRows.push({
        window: col.window, paneRef: col.pane, pane: geo.paneWidth,
        rows: geo.rows, barHeight: Math.round(geo.barHeight),
        controls: geo.controls,
      });
      check("real browser wrap: at a " + col.window + " px window the bar is its " +
        geo.rows + " row(s)",
        geo.rows === WRAP_EXPECT_ROWS[col.window] &&
        Math.abs(geo.barHeight - geo.expected) <= 0.5 && geo.clipped === 0 &&
        Math.abs(geo.pageTop - geo.barBottom) <= 0.5, JSON.stringify(geo));
    }
    console.log("--- wrap measurement (§2, §9) " + "-".repeat(34));
    for (const w of wrapRows) {
      console.log("  " + String(w.window).padStart(4) + " px window -> " +
        String(w.pane).padStart(4) + " px pane (table " + w.paneRef + "): " +
        w.rows + " row(s), " + w.barHeight + " px bar, " +
        w.controls + " controls");
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(150);

    // --- edit-bar menus: focus, keyboard, clamp, close, focus restore ---
    await page.click('#edit-bar [data-act="heading-menu"]');
    const headingOpen = await page.evaluate(() => ({
      open: !document.querySelector(".eb-heading-menu").hidden,
      exp: document.querySelector('[data-act="heading-menu"]').getAttribute("aria-expanded"),
      focus: document.activeElement && document.activeElement.dataset.act,
    }));
    check("real browser menu: Heading opens, sets aria-expanded, focuses H1",
      headingOpen.open && headingOpen.exp === "true" && headingOpen.focus === "h1",
      JSON.stringify(headingOpen));
    await page.keyboard.press("Escape");
    const headingClosed = await page.evaluate(() => ({
      hidden: document.querySelector(".eb-heading-menu").hidden,
      exp: document.querySelector('[data-act="heading-menu"]').getAttribute("aria-expanded"),
      onTrigger: document.activeElement &&
        document.activeElement.dataset.act === "heading-menu",
    }));
    check("real browser menu: Esc closes Heading and returns focus to its trigger",
      headingClosed.hidden && headingClosed.exp === "false" && headingClosed.onTrigger,
      JSON.stringify(headingClosed));

    await page.click('#edit-bar [data-act="more-menu"]');
    const moreFocus = await page.evaluate(() => ({
      open: !document.querySelector(".eb-more-menu").hidden,
      inMenu: !!(document.activeElement &&
        document.activeElement.closest(".eb-more-menu")),
    }));
    check("real browser menu: More opens and focuses a direct row",
      moreFocus.open && moreFocus.inMenu, JSON.stringify(moreFocus));
    await page.focus('.eb-more-menu [data-act="example-menu"]');
    await page.keyboard.press("ArrowRight");    // open the Examples flyout
    const flyOpen = await page.evaluate(() => {
      const fly = document.querySelector(".eb-example-menu");
      return {
        open: !fly.hidden,
        focus: document.activeElement && document.activeElement.dataset.example,
      };
    });
    check("real browser menu: ArrowRight opens the Examples flyout on its first row",
      flyOpen.open && flyOpen.focus === "Flowchart", JSON.stringify(flyOpen));
    await page.keyboard.press("Escape");
    const flyClosed = await page.evaluate(() => ({
      hidden: document.querySelector(".eb-example-menu").hidden,
      moreOpen: !document.querySelector(".eb-more-menu").hidden,
      onRow: document.activeElement &&
        document.activeElement.dataset.act === "example-menu",
    }));
    check("real browser menu: Esc closes the flyout first and stays in More",
      flyClosed.hidden && flyClosed.moreOpen && flyClosed.onRow,
      JSON.stringify(flyClosed));
    await page.keyboard.press("Escape");

    // At 1100 the bar wraps and More sits at the row's left; the panel and
    // its flyout are clamped inside the bar's inline box by translate.
    await page.setViewportSize({ width: 1100, height: 800 });
    await page.waitForTimeout(150);
    await page.click('#edit-bar [data-act="more-menu"]');
    await page.click('.eb-more-menu [data-act="example-menu"]');
    const clamp = await page.evaluate(() => {
      const bar = document.getElementById("edit-bar").getBoundingClientRect();
      const more = document.querySelector(".eb-more-menu").getBoundingClientRect();
      const fly = document.querySelector(".eb-example-menu").getBoundingClientRect();
      return { barL: bar.left, barR: bar.right,
        moreL: more.left, moreR: more.right,
        flyL: fly.left, flyR: fly.right };
    });
    check("real browser menu: More and its flyout stay inside the bar at 1100",
      clamp.moreL >= clamp.barL - 0.5 && clamp.moreR <= clamp.barR + 0.5 &&
      clamp.flyL >= clamp.barL - 0.5 && clamp.flyR <= clamp.barR + 0.5,
      JSON.stringify(clamp));
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(150);

    // A menu action in hybrid restores focus to the page so typing goes on.
    await page.evaluate(() => {
      const p = document.querySelector("#viewer-content p");
      const r = document.createRange();
      r.selectNodeContents(p);
      r.collapse(true);
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
    });
    await page.click('#edit-bar [data-act="more-menu"]');
    await page.click('.eb-more-menu [data-act="hr"]');
    const afterMenuAct = await page.evaluate(() => ({
      closed: document.querySelector(".eb-more-menu").hidden,
      focusedPage: document.activeElement === document.getElementById("viewer-content"),
      hasRule: !!document.querySelector("#viewer-content hr, #viewer-content .nb-rule"),
    }));
    check("real browser menu: a More action closes More and restores page focus",
      afterMenuAct.closed && afterMenuAct.focusedPage && afterMenuAct.hasRule,
      JSON.stringify(afterMenuAct));
    const hrExitAsked = await closeEditBar(page, "discard", "real browser menu");
    check("real browser menu: a dirty Close now asks in the exit dialog",
      hrExitAsked === true, "opened=" + hrExitAsked);

    // --- the topbar pencil and Mod+E never discard unsaved work ------
    // Both used to leave through exit(false), dropping the buffer with no
    // prompt while Close asked. With autosave on the toggle writes
    // silently; with it off the toggle asks, exactly like Close.
    const TOGGLE_NOTE = "notes/toggle.md";
    const togglePath = path.join(DATA, TOGGLE_NOTE);
    const TOGGLE_BASE = "Toggle base.\n";
    const readToggle = () => fs.readFileSync(togglePath, "utf8");
    const dialogs = [];
    const onDialog = async (d) => {
      dialogs.push(d.type() + ": " + d.message());
      await d.dismiss();
    };
    page.on("dialog", onDialog);
    const waitExitDialog = () => page.waitForSelector(
      "#edit-exit-dialog:not([hidden])", { timeout: 8000 });
    const dialogCopy = () => page.evaluate(() => ({
      title: document.getElementById("edit-exit-dialog-title").textContent,
      lead: document.getElementById("edit-exit-lead").textContent,
      keep: document.getElementById("edit-exit-keep").textContent,
      discard: document.getElementById("edit-exit-discard").textContent,
      save: document.getElementById("edit-exit-save").textContent,
      saveHidden: document.getElementById("edit-exit-save").hidden,
      focus: document.activeElement && document.activeElement.id,
    }));
    const enterToggle = async () => {
      await page.click("#edit-toggle");
      await page.waitForFunction(
        () => window.NB.hybrid.isActive(), null, { timeout: 8000 });
    };
    const waitToggleExit = async () => {
      await page.waitForFunction(
        () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      await new Promise((r) => setTimeout(r, 250));
    };
    const typeInFirstParagraph = async (text) => {
      await caretInBlock(page, "#viewer-content p", -1);
      await page.keyboard.press("End");
      await page.keyboard.type(text);
    };

    // A fresh note, a fresh boot, and the autosave mode under test.
    const startToggleCase = async (text, autosave) => {
      writeNote(TOGGLE_NOTE, TOGGLE_BASE);
      await gotoNote(page, TOGGLE_NOTE);
      await page.waitForSelector("#viewer-content p", { timeout: 15000 });
      // Set after the navigation: a config write the page never flushed
      // would be lost by the reload.
      await page.evaluate((on) => NB.app.setAutosave(on), autosave);
      await enterToggle();
      if (text) await typeInFirstParagraph(text);
    };

    try {
      // Autosave on (the default): the exit writes, and asks nothing.
      dialogs.length = 0;
      await startToggleCase(" kept-a", true);
      await page.click("#edit-toggle");
      await waitToggleExit();
      check("real browser toggle: autosave on saves the edit instead of dropping it",
        dialogs.length === 0 && /kept-a/.test(readToggle()),
        JSON.stringify({ dialogs, file: readToggle() }));

      // Mod+E takes the same path.
      dialogs.length = 0;
      await startToggleCase(" kept-b", true);
      await page.keyboard.press("Control+e");
      await waitToggleExit();
      check("real browser toggle: Mod+E saves the edit instead of dropping it",
        dialogs.length === 0 && /kept-b/.test(readToggle()),
        JSON.stringify({ dialogs, file: readToggle() }));

      // The source-mode chord takes the same exit path; it used to drop the
      // WYSIWYG buffer too.
      dialogs.length = 0;
      await startToggleCase(" kept-g", true);
      await page.keyboard.press("Control+Shift+E");
      await page.waitForFunction(
        () => document.getElementById("edit-toggle").classList.contains("editing") &&
          window.NB.viewer.getEditMode() === "source-vim",
        null, { timeout: 8000 });
      const hybridAfterSource = await page.evaluate(() => window.NB.hybrid.isActive());
      check("real browser toggle: the source-mode switch saves the WYSIWYG edit",
        dialogs.length === 0 && !hybridAfterSource && /kept-g/.test(readToggle()),
        JSON.stringify({ dialogs, hybridAfterSource, file: readToggle() }));

      // Autosave off: the toggle opens the exit dialog, never a native
      // confirm. Keep editing stays in WYSIWYG with the buffer intact
      // (exit-modes.md §2.2/§3.1); a mode change never discards edits.
      dialogs.length = 0;
      await startToggleCase(" kept-c", false);
      await page.click("#edit-toggle");
      await waitExitDialog();
      const cancelCopy = await dialogCopy();
      check("real browser toggle: autosave off opens the exit dialog, no native prompt",
        dialogs.length === 0 &&
        cancelCopy.title === "Unsaved changes" &&
        cancelCopy.lead === 'You have unsaved changes in "' + TOGGLE_NOTE + '".' &&
        cancelCopy.keep === "Keep editing" &&
        cancelCopy.discard === "Discard and revert" &&
        cancelCopy.save === "Save and exit" &&
        cancelCopy.saveHidden === false &&
        cancelCopy.focus === "edit-exit-keep",
        JSON.stringify({ dialogs, copy: cancelCopy }));
      // A second toggle pressed while the dialog waits starts nothing new.
      await page.evaluate(() => { document.getElementById("edit-toggle").click(); });
      await page.waitForTimeout(200);
      const stillAsking = await page.evaluate(() => ({
        open: !document.getElementById("edit-exit-dialog").hidden,
        active: window.NB.hybrid.isActive(),
      }));
      check("real browser toggle: a second toggle during the dialog opens no second dialog",
        stillAsking.open && stillAsking.active && dialogs.length === 0,
        JSON.stringify(stillAsking));
      await page.click("#edit-exit-keep");
      await page.waitForFunction(
        () => document.getElementById("edit-exit-dialog").hidden &&
          window.NB.hybrid.isActive(), null, { timeout: 8000 });
      await page.waitForTimeout(250);
      check("real browser toggle: Keep editing stays in WYSIWYG with the buffer intact",
        dialogs.length === 0 &&
        await page.evaluate(() => window.NB.hybrid.isActive()) &&
        await page.evaluate(() => /kept-c/.test(
          document.getElementById("viewer-content").textContent)) &&
        readToggle() === TOGGLE_BASE,
        JSON.stringify({ dialogs, file: readToggle() }));

      // Autosave off, Save and exit: the edit reaches the file and the
      // mode change proceeds.
      dialogs.length = 0;
      await startToggleCase(" kept-d", false);
      await page.click("#edit-toggle");
      await waitExitDialog();
      await page.click("#edit-exit-save");
      await waitToggleExit();
      check("real browser toggle: Save and exit saves the edit and enters the target mode",
        dialogs.length === 0 && /kept-d/.test(readToggle()),
        JSON.stringify({ dialogs, file: readToggle() }));

      // AC7: autosave off through the source-mode chord: the same exit
      // dialog asks, Discard and revert drops the edit and then switches.
      dialogs.length = 0;
      await startToggleCase(" kept-h", false);
      await page.keyboard.press("Control+Shift+E");
      await waitExitDialog();
      const chordCopy = await dialogCopy();
      await page.click("#edit-exit-discard");
      await page.waitForFunction(
        () => document.getElementById("edit-toggle").classList.contains("editing") &&
          window.NB.viewer.getEditMode() === "source-vim",
        null, { timeout: 8000 });
      const afterChordDiscard = await page.evaluate(() => ({
        hybrid: window.NB.hybrid.isActive(),
        mode: window.NB.viewer.getEditMode(),
      }));
      check("real browser toggle: autosave off source chord asks; Discard reverts then enters source",
        dialogs.length === 0 && chordCopy.title === "Unsaved changes" &&
        chordCopy.saveHidden === false &&
        !afterChordDiscard.hybrid && afterChordDiscard.mode === "source-vim" &&
        readToggle() === TOGGLE_BASE,
        JSON.stringify({ dialogs, copy: chordCopy, after: afterChordDiscard,
          file: readToggle() }));

      // A clean toggle stays a one-press flip: no prompt.
      dialogs.length = 0;
      await startToggleCase(null, true);
      await page.click("#edit-toggle");
      await waitToggleExit();
      check("real browser toggle: a clean exit asks nothing",
        dialogs.length === 0 && readToggle() === TOGGLE_BASE,
        JSON.stringify({ dialogs, file: readToggle() }));

      // A second press during the exit save must not write twice.
      dialogs.length = 0;
      await startToggleCase(" kept-e", true);
      await page.evaluate(() => {
        window.__origSaveFile = NB.api.saveFile;
        window.__saveCalls = 0;
        NB.api.saveFile = async (...args) => {
          window.__saveCalls += 1;
          await new Promise((r) => setTimeout(r, 800));
          return window.__origSaveFile.apply(NB.api, args);
        };
      });
      await page.click("#edit-toggle");
      await page.click("#edit-toggle");
      await waitToggleExit();
      const saveCalls = await page.evaluate(() => window.__saveCalls);
      check("real browser toggle: a second press during the exit save writes once",
        saveCalls === 1 && /kept-e/.test(readToggle()),
        JSON.stringify({ saveCalls, file: readToggle() }));

      // A failed exit save alerts and keeps the editor open with the buffer.
      dialogs.length = 0;
      await startToggleCase(" kept-f", true);
      await page.evaluate(() => {
        NB.api.saveFile = async () => { throw new Error("disk full"); };
      });
      await page.click("#edit-toggle");
      await new Promise((r) => setTimeout(r, 800));
      const stillActive = await page.evaluate(() => window.NB.hybrid.isActive());
      check("real browser toggle: a failed exit save keeps the buffer and the editor",
        stillActive && dialogs.some((d) => /Save failed/.test(d)) &&
        readToggle() === TOGGLE_BASE,
        JSON.stringify({ stillActive, dialogs, file: readToggle() }));
      // No restore needed: every case boots the page again, which rebuilds
      // NB.api. (A window global does not survive the navigation.)
    } finally {
      // The autosave flag is persisted, so a throw above must not leave the
      // rest of the suite running with autosave off.
      await page.evaluate(() => NB.app.setAutosave(true)).catch(() => {});
      page.off("dialog", onDialog);
      fs.rmSync(togglePath, { force: true });
    }

    // --- autosave keeps the caret in a wrapped paragraph --------------
    // A soft line break in the source renders as a space, and the
    // serializer writes it as a space. The saved-render check used to key
    // the raw newline, report a divergence on every save of a wrapped
    // paragraph, rebuild the view, and drop the caret at the top of the
    // note. Assert both the caret and the write.
    const WRAP_NOTE = "notes/wrapped.md";
    const WRAP_SOURCE =
      "# Wrapped\n\nThis paragraph is long\nwrapped over two lines.\n\nTail.\n";
    writeNote(WRAP_NOTE, WRAP_SOURCE);
    await gotoNote(page, WRAP_NOTE);
    await page.waitForSelector("#viewer-content p", { timeout: 15000 });
    await page.evaluate(() => {
      NB.app.setAutosave(true);
      NB.app.setAutosaveDelay(1);
    });
    await page.click("#edit-toggle");
    await page.waitForFunction(() => NB.hybrid.isActive(), null, { timeout: 8000 });
    await new Promise((r) => setTimeout(r, 450));
    await caretInBlock(page, "#viewer-content p", 0);
    await page.keyboard.press("End");
    await page.keyboard.type(" Added.");
    await page.waitForFunction(() => !NB.hybrid.isDirty(), null, { timeout: 15000 });
    await new Promise((r) => setTimeout(r, 250));
    const wrapState = await page.evaluate(() => {
      const sel = window.getSelection();
      const anchor = sel.anchorNode;
      const block = anchor && (anchor.nodeType === 3 ? anchor.parentElement : anchor);
      return {
        inViewer: !!block &&
          document.getElementById("viewer-content").contains(block),
        text: block ? block.textContent : "",
        active: document.activeElement ? document.activeElement.id : "",
        toast: (document.querySelector(".toast") || {}).textContent || "",
      };
    });
    check("real browser autosave: a wrapped paragraph keeps the caret in its block",
      wrapState.active === "viewer-content" && wrapState.inViewer &&
      /Added\./.test(wrapState.text), JSON.stringify(wrapState));
    check("real browser autosave: a wrapped paragraph does not rebuild the view",
      !/rebuilt from the file/.test(wrapState.toast), wrapState.toast);
    check("real browser autosave: the wrapped paragraph is written",
      /long wrapped over two lines\. Added\./.test(readNote(WRAP_NOTE)),
      JSON.stringify(readNote(WRAP_NOTE)));
    await page.evaluate(() => NB.app.setAutosaveDelay(5));

    // --- autosave keeps the caret in a block ending with a space --------
    // The serializer trims a trailing space at a block edge. Keying it made
    // every edited block that ended in one read as a divergence: the save
    // rebuilt the view and threw the caret to the top of the note. Edit at
    // the block start so the space stays at the edge.
    const EDGE_NOTE = "notes/edge-space.md";
    const EDGE_SOURCE = "# Edge\n\nThis line ends with a space \n\nTail.\n";
    writeNote(EDGE_NOTE, EDGE_SOURCE);
    await gotoNote(page, EDGE_NOTE);
    await page.waitForSelector("#viewer-content p", { timeout: 15000 });
    await page.evaluate(() => {
      NB.app.setAutosave(true);
      NB.app.setAutosaveDelay(1);
    });
    await page.click("#edit-toggle");
    await page.waitForFunction(() => NB.hybrid.isActive(), null, { timeout: 8000 });
    await new Promise((r) => setTimeout(r, 450));
    await caretInBlock(page, "#viewer-content p", 0);
    await page.keyboard.press("Home");
    await page.keyboard.type("Z");
    await page.waitForFunction(() => !NB.hybrid.isDirty(), null, { timeout: 15000 });
    await new Promise((r) => setTimeout(r, 250));
    const edgeState = await page.evaluate(() => {
      const sel = window.getSelection();
      const anchor = sel.anchorNode;
      const block = anchor && (anchor.nodeType === 3 ? anchor.parentElement : anchor);
      return {
        inViewer: !!block &&
          document.getElementById("viewer-content").contains(block),
        text: block ? block.textContent : "",
        active: document.activeElement ? document.activeElement.id : "",
        toast: (document.querySelector(".toast") || {}).textContent || "",
      };
    });
    check("real browser autosave: a block ending in a space keeps the caret",
      edgeState.active === "viewer-content" && edgeState.inViewer &&
      /ZThis line ends with a space/.test(edgeState.text),
      JSON.stringify(edgeState));
    check("real browser autosave: a trailing space does not rebuild the view",
      !/rebuilt from the file/.test(edgeState.toast), edgeState.toast);
    check("real browser autosave: the trailing-space edit is written",
      /ZThis line ends with a space\n/.test(readNote(EDGE_NOTE)),
      JSON.stringify(readNote(EDGE_NOTE)));
    await page.evaluate(() => NB.app.setAutosaveDelay(5));

    // --- autosave keeps the caret in a task item created by Enter -------
    // Hybrid adds class="task-list-item" when it repairs the native split.
    // The key used to treat that class as content, so the next autosave saw a
    // divergence and rebuilt the view, throwing the caret to the top of the
    // note. Type into the new item and assert the caret survives.
    const TASK_NOTE = "notes/enter-task.md";
    const TASK_SOURCE = "# Tasks\n\n- [ ] first item\n\nTail.\n";
    writeNote(TASK_NOTE, TASK_SOURCE);
    await gotoNote(page, TASK_NOTE);
    await page.waitForSelector("#viewer-content li", { timeout: 15000 });
    await page.evaluate(() => {
      NB.app.setAutosave(true);
      NB.app.setAutosaveDelay(1);
    });
    await page.click("#edit-toggle");
    await page.waitForFunction(() => NB.hybrid.isActive(), null, { timeout: 8000 });
    await new Promise((r) => setTimeout(r, 450));
    await caretInBlock(page, "#viewer-content li", 0);
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("second item");
    await page.waitForFunction(() => !NB.hybrid.isDirty(), null, { timeout: 15000 });
    await new Promise((r) => setTimeout(r, 250));
    const taskState = await page.evaluate(() => {
      const sel = window.getSelection();
      const anchor = sel.anchorNode;
      const block = anchor && (anchor.nodeType === 3 ? anchor.parentElement : anchor);
      const li = block && block.closest ? block.closest("li") : null;
      return {
        inViewer: !!li &&
          document.getElementById("viewer-content").contains(li),
        text: li ? li.textContent : "",
        active: document.activeElement ? document.activeElement.id : "",
        toast: (document.querySelector(".toast") || {}).textContent || "",
      };
    });
    check("real browser autosave: a new task item keeps the caret",
      taskState.active === "viewer-content" && taskState.inViewer &&
      /second item/.test(taskState.text), JSON.stringify(taskState));
    check("real browser autosave: a new task item does not rebuild the view",
      !/rebuilt from the file/.test(taskState.toast), taskState.toast);
    check("real browser autosave: the new task item is written",
      /- \[ \] second item/.test(readNote(TASK_NOTE)),
      JSON.stringify(readNote(TASK_NOTE)));
    const savedTaskBytes = readNote(TASK_NOTE);
    const taskViewCheck = await page.evaluate((md) =>
      NB.hybrid.renderCheck.verify(md,
        NB.hybrid.renderCheck.liveSignature()), savedTaskBytes);
    check("real browser autosave: the task item view still matches the saved bytes",
      taskViewCheck.match, JSON.stringify(taskViewCheck));
    await page.evaluate(() => NB.app.setAutosaveDelay(5));

    // Back to the shared fixture for the sections below.
    await gotoNote(page, NOTE);
    await page.waitForSelector("#viewer-content h2", { timeout: 15000 });

    // --- the real edit path a browser produces ---------------------
    // Type into the paragraph (the empty heading has zero height in a
    // real browser, so a caret placed there is redirected by the engine
    // -- a separate, pre-existing bug). This exercises native
    // contentEditable markup, which jsdom cannot produce.
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    await caretInBlock(page, "#viewer-content p", -1);
    await page.keyboard.press("End");
    await page.keyboard.type(" Now.");
    await saveAndExit(page);
    await page.waitForFunction(
      () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
    const afterType = readNote(NOTE);
    check("real browser: a native paragraph edit lands",
      /Run `audiochat chat`\. Now\./.test(afterType), JSON.stringify(afterType));
    check("real browser: the empty heading line survives the edit",
      afterType.indexOf("\n###\n") !== -1, JSON.stringify(afterType));
    check("real browser: the code-space heading survives the edit",
      afterType.indexOf("### `   `") !== -1, JSON.stringify(afterType));
    check("real browser: no HTML tag reached the file",
      !/<\/?[a-zA-Z][^>]*>/.test(afterType), JSON.stringify(afterType));

    // --- a second edit: headings keep their bytes ------------------
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    await caretInBlock(page, "#viewer-content h2", 0);
    await page.keyboard.press("End");
    await page.keyboard.type(" today");
    await saveAndExit(page);
    await page.waitForFunction(
      () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
    const afterPara = readNote(NOTE);
    check("real browser: an h2 edit lands",
      afterPara.indexOf("## Commands today") !== -1, JSON.stringify(afterPara));
    check("real browser: untouched empty-heading line unchanged",
      afterPara.indexOf("\n###\n") !== -1, JSON.stringify(afterPara));
    check("real browser: untouched code-space line unchanged",
      afterPara.indexOf("### `   `") !== -1, JSON.stringify(afterPara));

    check("real browser: no uncaught page errors", pageErrors.length === 0,
      pageErrors.join(" | "));

    // --- locality: editing one block must not reformat the others ----
    // A note whose untouched regions a whole-DOM re-serialize would
    // canonicalize (`*` bullets -> `-`, blank run collapse, setext -> atx,
    // indented -> fenced). Editing ONE paragraph must leave every other
    // byte alone.
    const LOCALITY = "para one\n\n* a\n* b\n\nTitle\n=====\n\n    code\n\nlast para\n";
    writeNote("notes/locality.md", LOCALITY);
    await gotoNote(page, "notes/locality.md");
    await page.waitForSelector("#viewer-content p", { timeout: 15000 });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    await caretInBlock(page, "#viewer-content p", -1);
    await page.keyboard.press("End");
    await page.keyboard.type(" EDITED");
    await saveAndExit(page);
    await page.waitForFunction(
      () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
    const localityOut = readNote("notes/locality.md");
    check("real browser: the edited paragraph changed",
      localityOut.indexOf("last para EDITED") !== -1, JSON.stringify(localityOut));
    check("real browser: untouched star bullets kept their marker",
      localityOut.indexOf("* a\n* b") !== -1, JSON.stringify(localityOut));
    check("real browser: untouched setext heading kept its form",
      localityOut.indexOf("Title\n=====") !== -1, JSON.stringify(localityOut));
    check("real browser: untouched indented code kept its form",
      localityOut.indexOf("    code") !== -1, JSON.stringify(localityOut));

    check("real browser: no uncaught page errors after locality",
      pageErrors.length === 0, pageErrors.join(" | "));

    // --- behavior catalog: empty heading accepts text (Q12) ----------
    // An empty heading has zero height; before the fix the caret was
    // redirected so typed text landed in the next block. Typing at the
    // empty h3 must stay in the heading.
    writeNote("notes/emptyhead.md", "## Commands\n###\n### `   `\n\nbody\n");
    await gotoNote(page, "notes/emptyhead.md");
    await page.waitForSelector("#viewer-content h2", { timeout: 15000 });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    {
      const box = await page.evaluate(() => {
        const h = document.querySelectorAll("#viewer-content h3")[0];
        const b = h.getBoundingClientRect();
        return { x: b.x + 5, y: b.y + b.height / 2, height: b.height };
      });
      check("real browser: an empty heading has a line box (height > 0)",
        box.height > 0, "height=" + box.height);
      await page.mouse.click(box.x, box.y);
      await page.keyboard.type("Overview");
      await saveAndExit(page);
      await page.waitForFunction(
        () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      const eh = readNote("notes/emptyhead.md");
      check("real browser: typed text lands in the empty heading",
        eh.indexOf("### Overview") !== -1, JSON.stringify(eh));
      check("real browser: the code-space heading is untouched",
        eh.indexOf("### `   `") !== -1, JSON.stringify(eh));
      check("real browser: no HTML tag reached the file",
        !/<\/?[a-zA-Z][^>]*>/.test(eh), JSON.stringify(eh));
    }

    // --- behavior catalog: empty list item saves as a bare marker (Q18) -
    // The browser marks the new empty item with a <br>; left in it saved
    // as junk. Enter on a list item must produce a clean marker.
    writeNote("notes/listenter.md", "- item\n");
    await gotoNote(page, "notes/listenter.md");
    await page.waitForSelector("#viewer-content li", { timeout: 15000 });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    await caretInBlock(page, "#viewer-content li", 0);
    await page.keyboard.press("Enter");
    await saveAndExit(page);
    await page.waitForFunction(
      () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
    {
      const le = readNote("notes/listenter.md");
      check("real browser: Enter on a list item saves a clean bare marker",
        le.indexOf("-   item\n-") !== -1 &&
        !/[ \t]+\n/.test(le.replace(/\n+$/g, "\n")),
        JSON.stringify(le));
    }

    // --- behavior catalog: edit-bar list button anchors the caret ------
    // Clicking UL on an empty line builds a one-item list. The caret used
    // to be re-anchored at the <ul> level, whose range has no line box, so
    // the caret was painted on the line above and the first keystroke
    // looked misplaced. The selection must anchor inside the new item.
    writeNote("notes/listbutton.md", "above\n");
    await gotoNote(page, "notes/listbutton.md");
    await page.waitForSelector("#viewer-content p", { timeout: 15000 });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    await caretInBlock(page, "#viewer-content p", 0);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(50);
    await page.click('#edit-bar [data-act="ul"]');
    await page.waitForTimeout(80);
    {
      const anchored = await page.evaluate(() => {
        const sel = window.getSelection();
        const node = sel.rangeCount ? sel.getRangeAt(0).startContainer : null;
        const li = document.querySelector("#viewer-content li");
        return !!li && !!node && node.nodeType === 3 && li.contains(node);
      });
      check("real browser: the edit-bar list button anchors the caret in the new item's text",
        anchored);
    }
    await page.keyboard.type("item");
    await saveAndExit(page);
    await page.waitForFunction(
      () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
    {
      const lb = readNote("notes/listbutton.md");
      check("real browser: the edit-bar list button saves the typed text in the item",
        lb.indexOf("aboveitem") === -1 && /^-   item$/m.test(lb),
        JSON.stringify(lb));
    }

    // Enter before the first character of a PLAIN list item opens a blank
    // item ABOVE it and leaves the caret at the start of the original text,
    // now the second item -- the same place a newline at the caret leaves
    // the cursor in a text editor. The gesture is a real click plus Home.
    writeNote("notes/liststartenter.md", "- first\n- second\n");
    await gotoNote(page, "notes/liststartenter.md");
    await page.waitForSelector("#viewer-content li", { timeout: 15000 });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    await page.click("#viewer-content li");
    await page.keyboard.press("Home");
    await page.keyboard.press("Enter");
    {
      const state = await page.evaluate(() => {
        const lis = document.querySelectorAll("#viewer-content li");
        const sel = window.getSelection();
        return {
          count: lis.length,
          firstBlank: lis[0] && lis[0].textContent.replace(/\u200B/g, "").trim() === "",
          caretInSecond: !!sel.anchorNode && sel.anchorNode.nodeType === 3 &&
            !!lis[1] && lis[1].contains(sel.anchorNode),
        };
      });
      check("real browser: Enter at a list item's start keeps the caret in the text below",
        state.count === 3 && state.firstBlank && state.caretInSecond,
        JSON.stringify(state));
    }
    await page.keyboard.type("added");
    await saveAndExit(page);
    await page.waitForFunction(
      () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
    {
      const lines = readNote("notes/liststartenter.md").trimEnd().split("\n");
      check("real browser: Enter at the first character of a list item opens an item above",
        lines.length === 3 && /^-$/.test(lines[0]) &&
        /^-   addedfirst$/.test(lines[1]) && /^-   second$/.test(lines[2]),
        JSON.stringify(lines));
    }

    // A task item created from an empty line must not carry that line's
    // <br> into the item. Once the user typed, the stray break survived
    // and Enter for the next line saved "- [ ] one  \n    \n".
    writeNote("notes/tasknextline.md", "above\n");
    await gotoNote(page, "notes/tasknextline.md");
    await page.waitForSelector("#viewer-content p", { timeout: 15000 });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    await page.click("#viewer-content p");
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(50);
    await page.click('#edit-bar [data-act="task"]');
    await page.waitForTimeout(80);
    await page.keyboard.type("one");
    await page.keyboard.press("Enter");
    await page.keyboard.type("two");
    await saveAndExit(page);
    await page.waitForFunction(
      () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
    {
      const lines = readNote("notes/tasknextline.md").trimEnd().split("\n");
      check("real browser task: next line after the first item saves clean Markdown",
        lines.length === 4 && lines[0] === "above" && lines[1] === "" &&
        lines[2] === "- [ ] one" && lines[3] === "- [ ] two",
        JSON.stringify(lines));
    }

    // --- behavior catalog: emptied blockquote keeps its marker (Q7) --
    writeNote("notes/emptyquote.md", "> quote\n\nbody\n");
    await gotoNote(page, "notes/emptyquote.md");
    await page.waitForSelector("#viewer-content blockquote", { timeout: 15000 });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    await page.evaluate(() => {
      const p = document.querySelector("#viewer-content blockquote p");
      p.textContent = "";
      p.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    await saveAndExit(page);
    await page.waitForFunction(
      () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
    {
      const eq = readNote("notes/emptyquote.md");
      check("real browser: an emptied blockquote survives as '>'",
        /^>/m.test(eq) && eq.indexOf("body") !== -1, JSON.stringify(eq));
    }

    check("real browser: no uncaught page errors after catalog cases",
      pageErrors.length === 0, pageErrors.join(" | "));

    // --- behavior catalog: structural edit keeps untouched bytes (Q1) -
    // Enter (a new block) must not canonicalize the rest of the file:
    // star bullets, a setext heading, and indented code must survive.
    const STRUCT = "first\n\n* star a\n* star b\n\nTitle\n=====\n\n    indented\n";
    writeNote("notes/struct.md", STRUCT);
    await gotoNote(page, "notes/struct.md");
    await page.waitForSelector("#viewer-content p", { timeout: 15000 });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    await caretInBlock(page, "#viewer-content p", 0);
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("newpara");
    await saveAndExit(page);
    await page.waitForFunction(
      () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
    {
      const so = readNote("notes/struct.md");
      check("real browser Q1: structural Enter keeps star-bullet bytes",
        so.indexOf("* star a\n* star b") !== -1, JSON.stringify(so));
      check("real browser Q1: structural Enter keeps the setext heading",
        so.indexOf("Title\n=====") !== -1, JSON.stringify(so));
      check("real browser Q1: structural Enter keeps indented code",
        so.indexOf("    indented") !== -1, JSON.stringify(so));
      check("real browser Q1: the new block is written",
        so.indexOf("newpara") !== -1, JSON.stringify(so));
      check("real browser Q1: no canonicalized artifact",
        so.indexOf("```undefined") === -1 && so.indexOf("-   star") === -1,
        JSON.stringify(so));
    }

    check("real browser: no uncaught page errors after Q1",
      pageErrors.length === 0, pageErrors.join(" | "));

    // --- spec contract: native editing engine rows (🌐) ---------------
    // The rows jsdom cannot produce: Enter/Shift+Enter splits, and the
    // exact file bytes after a real keypress. Spec:
    // docs/architecture/hybrid-editing.md §5.1, I9/Q16 (one Enter, one
    // break), Q1 (structural edits preserve untouched bytes).

    // (🌐) Merging a block into a heading must not inflate the heading's
    // text. The real editing engine wraps text carried across a
    // Backspace/Delete merge in a presentational <span style="font-size:
    // …"> copied from the source block, so joining a second heading into
    // the title rendered the moved words a size bigger inside it (and
    // each split/join compounded it). hybrid.js clears that engine style;
    // the file bytes were always correct, so this asserts the live DOM.
    writeNote("notes/headmerge.md", "## Title Middle End\n\nbody\n");
    await gotoNote(page, "notes/headmerge.md");
    await page.waitForSelector("#viewer-content h2", { timeout: 15000 });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    {
      // Caret mid-title, after "Title".
      await page.evaluate(() => {
        const h = document.querySelector("#viewer-content h2");
        const r = document.createRange();
        r.setStart(h.firstChild, 5);
        r.collapse(true);
        const s = window.getSelection();
        s.removeAllRanges();
        s.addRange(r);
      });
      await page.keyboard.press("Enter");
      await page.waitForTimeout(120);
      await page.keyboard.press("Backspace");
      await page.waitForTimeout(120);
      const maxFs = await page.evaluate(() => {
        const h = document.querySelector("#viewer-content h2");
        let max = parseFloat(getComputedStyle(h).fontSize);
        h.querySelectorAll("*").forEach((d) => {
          max = Math.max(max, parseFloat(getComputedStyle(d).fontSize));
        });
        return max;
      });
      const baseFs = await page.evaluate(
        () => parseFloat(getComputedStyle(
          document.querySelector("#viewer-content h2")).fontSize));
      check("real browser heading merge: rejoined title text keeps the heading size",
        Math.abs(maxFs - baseFs) < 0.5,
        "heading=" + baseFs + " maxDescendant=" + maxFs);
      await closeEditBar(page, "discard", "real browser heading merge");
      check("real browser heading merge: the join still preserves the file bytes",
        readNote("notes/headmerge.md") === "## Title Middle End\n\nbody\n",
        JSON.stringify(readNote("notes/headmerge.md")));
    }

    // (a) A single Enter at the end of a paragraph is one block break:
    // never several newlines, never a <br>.
    writeNote("notes/entersplit.md", "alpha beta\n");
    await gotoNote(page, "notes/entersplit.md");
    await page.waitForSelector("#viewer-content p", { timeout: 15000 });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    await caretInBlock(page, "#viewer-content p", 0);
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("gamma");
    await saveAndExit(page);
    await page.waitForFunction(
      () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
    {
      const es = readNote("notes/entersplit.md");
      check("real browser Enter: the new line holds the typed text",
        /alpha beta[\s\S]*gamma/.test(es), JSON.stringify(es));
      check("real browser Enter: one Enter writes one block break",
        es.indexOf("alpha beta\n\ngamma") !== -1, JSON.stringify(es));
      check("real browser Enter: one Enter never adds several newlines",
        es.indexOf("\n\n\n") === -1, JSON.stringify(es));
      check("real browser Enter: no <br> reached the file",
        es.indexOf("<br") === -1, JSON.stringify(es));
    }

    // (b) Shift+Enter adds a single break and no <br>. Q15 (soft break
    // vs block) is still open, so assert the invariant common to both:
    // at most one break, never a tag.
    writeNote("notes/softenter.md", "soft line\n");
    await gotoNote(page, "notes/softenter.md");
    await page.waitForSelector("#viewer-content p", { timeout: 15000 });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    await caretInBlock(page, "#viewer-content p", 0);
    await page.keyboard.press("End");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("next");
    await saveAndExit(page);
    await page.waitForFunction(
      () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
    {
      const se = readNote("notes/softenter.md");
      check("real browser Shift+Enter: the typed text lands on the new line",
        /soft line[\s\S]*next/.test(se), JSON.stringify(se));
      check("real browser Shift+Enter: never several newlines",
        se.indexOf("\n\n\n") === -1, JSON.stringify(se));
      check("real browser Shift+Enter: no <br> reached the file",
        se.indexOf("<br") === -1, JSON.stringify(se));
    }

    // (c) Q1 structural locality after a real Shift+Enter keypress. The
    // C1 defect: an empty-line insert falls back to the whole-DOM
    // serializer, canonicalizing every untouched block (`* star` -> `-`,
    // setext -> atx, indented -> fenced ```undefined). Every untouched
    // block must keep its exact bytes.
    const SHIFT_STRUCT =
      "first\n\n* star a\n* star b\n\nTitle\n=====\n\n    indented\n";
    writeNote("notes/shiftstruct.md", SHIFT_STRUCT);
    await gotoNote(page, "notes/shiftstruct.md");
    await page.waitForSelector("#viewer-content p", { timeout: 15000 });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    await caretInBlock(page, "#viewer-content p", 0);
    await page.keyboard.press("End");
    await page.keyboard.press("Shift+Enter");
    await saveAndExit(page);
    await page.waitForFunction(
      () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
    {
      const ss = readNote("notes/shiftstruct.md");
      check("real browser Q1 C1: Shift+Enter keeps star-bullet bytes",
        ss.indexOf("* star a\n* star b") !== -1, JSON.stringify(ss));
      check("real browser Q1 C1: Shift+Enter keeps the setext heading",
        ss.indexOf("Title\n=====") !== -1, JSON.stringify(ss));
      check("real browser Q1 C1: Shift+Enter keeps indented code",
        ss.indexOf("    indented") !== -1, JSON.stringify(ss));
      check("real browser Q1 C1: no canonicalized artifact",
        ss.indexOf("```undefined") === -1 && ss.indexOf("-   star") === -1,
        JSON.stringify(ss));
    }

    // (d) Byte-identity after enter+exit on real hand-written notes —
    // the §8.3 corpus additions. Preservation must hold with the real
    // renderer and the real editing engine.
    const ENTER_EXIT_CORPUS = [
      ["owner", "## Commands\n###\n### `   `\n"],
      ["tilde", "~~~\ntext\n~~~\n"],
      ["nestedquote", "> outer\n> > inner\n"],
      ["task", "- [ ] task\n- [x] task\n"],
      ["hardbreak", "a  \nb\n"],
    ];
    for (const [label, src] of ENTER_EXIT_CORPUS) {
      const rel = "notes/corpus-" + label + ".md";
      writeNote(rel, src);
      await gotoNote(page, rel);
      await page.waitForSelector("#viewer-content > *", { timeout: 15000 });
      await page.click("#edit-toggle");
      await page.waitForFunction(
        () => document.getElementById("viewer-content")
          .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
      await page.click("#close-edit-btn");
      await page.waitForFunction(
        () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      check("real browser corpus " + label +
        ": clean enter+exit is byte-identical",
        readNote(rel) === src, JSON.stringify(readNote(rel)));
    }

    check("real browser: no uncaught page errors after spec contract",
      pageErrors.length === 0, pageErrors.join(" | "));

    /* --- audit: docs/ui/hybrid-rule-line.md AC1–AC12, T-RULE-01…20 ---
     * Every acceptance criterion and test-plan ID mapped to the named
     * check(s) that prove it. Provenance: [js] tests/dom/test_dom.js, the
     * "hybrid hr" / "hybrid hr select" / "hybrid hr inline" block; [mx]
     * tests/browser/matrix/hybrid-caret-matrix.json; everything else is a
     * check in this file. T-RULE-07 is not a separate check: it is this
     * suite's whole rule section run under BROWSER=firefox.
     *
     * AC  | claim                       | T-RULE   | named checks
     * ----+-----------------------------+----------+-------------------
     * AC1 | wrapped exactly once; none   | 01, 02   | T-RULE-01: preview
     *     | in preview/source            |          | mode carries no rule
     *     |                              |          | wrapper; T-RULE-01:
     *     |                              |          | entering hybrid wraps
     *     |                              |          | each top-level rule
     *     |                              |          | exactly once; T-RULE-01:
     *     |                              |          | source mode carries no
     *     |                              |          | rule wrapper; T-RULE-02:
     *     |                              |          | a second entry does not
     *     |                              |          | double-wrap the rule;
     *     |                              |          | T-RULE-02: the enter/exit
     *     |                              |          | cycle keeps the bytes
     *     |                              |          | identical; [mx]
     *     |                              |          | hr.noop.nested
     * AC2 | transparent for every marker | 03, 04   | T-RULE-03: '<marker>' is
     *     | spelling                     |          | wrapped once and saves
     *     |                              |          | its own bytes (---, ***,
     *     |                              |          | ___, - - -, * * *, _ _ _,
     *     |                              |          | *****); [js] "the rule
     *     |                              |          | was not canonicalized to
     *     |                              |          | '* * *'"; [mx] the hr
     *     |                              |          | no-op rows (splice key)
     * AC3 | a no-op click writes nothing | 05       | T-RULE-05: clicking the
     *     | and stays clean              |          | rule leaves the debug
     *     |                              |          | pane unchanged / leaves
     *     |                              |          | the session clean /
     *     |                              |          | writes the file not at
     *     |                              |          | all; [js] "clicking below
     *     |                              |          | a rule inserts nothing"
     * AC4 | collapsed caret at the       | 06, 07   | T-RULE-06: mousedown on
     *     | clicked end, steady from     |          | the rule's left/right
     *     | mousedown through mouseup    |          | half already paints
     *     |                              |          | |---/---|, and mouseup
     *     |                              |          | keeps it; T-RULE-06: a
     *     |                              |          | shaky 3 px click keeps
     *     |                              |          | the caret at |---;
     *     |                              |          | T-RULE-06: a click on a
     *     |                              |          | scrolled rule's left/
     *     |                              |          | right half lands at
     *     |                              |          | |---/---|; T-RULE-06: a
     *     |                              |          | zoomed click on the left/
     *     |                              |          | right half lands at
     *     |                              |          | |---/---|; T-RULE-07 =
     *     |                              |          | these under firefox
     * AC5 | clicked half sets the end;   | 08, 09   | T-RULE-06 (both halves,
     *     | typing/Enter opens there;    |          | both ends); T-RULE-09:
     *     | the rule is unchanged        |          | '# Title' / '> quote'
     *     |                              |          | typed at |--- (3+3
     *     |                              |          | checks); "real browser
     *     |                              |          | hr: '# ' at ---| makes
     *     |                              |          | one <h1>, no extra line";
     *     |                              |          | "real browser rule ends:
     *     |                              |          | End parks the caret at
     *     |                              |          | ---|" / "...Home parks
     *     |                              |          | the caret at |---"
     * AC6 | one unit from either end;    | 10, 11   | "real browser rule ends:
     *     | wrong-side key edits the     |          | Backspace at ---| removes
     *     | neighbour; block edge parks; |          | the rule" / "Delete at
     *     | empty line; only rule; blank |          | |--- removes the rule" /
     *     | runs; adjacent rules         |          | "Backspace at |--- edits
     *     |                              |          | the text above" / "Delete
     *     |                              |          | at ---| edits the text
     *     |                              |          | below" / "an empty opened
     *     |                              |          | line goes, the rule
     *     |                              |          | stays" / "Backspace at the
     *     |                              |          | next block start parks at
     *     |                              |          | ---|" / "Delete at the
     *     |                              |          | previous block end parks
     *     |                              |          | at |---" / "deleting the
     *     |                              |          | only rule leaves an empty
     *     |                              |          | note"; T-RULE-11: two
     *     |                              |          | adjacent rules / leading
     *     |                              |          | rule / trailing rule
     *     |                              |          | (click, arrows, delete,
     *     |                              |          | save, bytes); [js] the
     *     |                              |          | hybrid hr delete block;
     *     |                              |          | [mx] hr.* rows
     * AC7 | arrows land on, cross and    | 12, 13   | T-RULE-13: every arrow
     *     | leave the rule; no root      |          | lands on the expected end
     *     | offset, no content change    |          | and returns the exact
     *     |                              |          | host / no step leaves the
     *     |                              |          | caret at a root offset /
     *     |                              |          | domToMarkdown unchanged /
     *     |                              |          | the session clean / no
     *     |                              |          | mode change / the walk
     *     |                              |          | writes no bytes; "real
     *     |                              |          | browser rule ends:
     *     |                              |          | ArrowRight crosses |---
     *     |                              |          | to ---|" / "ArrowLeft
     *     |                              |          | crosses ---| to |---" /
     *     |                              |          | "ArrowLeft leaves |--- to
     *     |                              |          | the block above" /
     *     |                              |          | "ArrowDown lands on
     *     |                              |          | |---" / "ArrowDown leaves
     *     |                              |          | the rule below" /
     *     |                              |          | "ArrowRight at the
     *     |                              |          | block-above end enters
     *     |                              |          | |---" / "ArrowLeft at the
     *     |                              |          | block-below start enters
     *     |                              |          | ---|"
     * AC8 | a drag selects and marks the | 14, 15   | "real browser hr: a drag
     *     | line; copy carries no        |          | along the rule selects
     *     | visible fill text            |          | and marks the whole
     *     |                              |          | line" / "the selected
     *     |                              |          | rule is actually painted"
     *     |                              |          | / "the file is
     *     |                              |          | byte-identical after
     *     |                              |          | selecting a rule";
     *     |                              |          | T-RULE-14: Shift+click /
     *     |                              |          | double-click / triple-
     *     |                              |          | click (selection, mark,
     *     |                              |          | file) — 9 checks;
     *     |                              |          | T-RULE-15: copy and cut
     *     |                              |          | — 6 checks; [js] the
     *     |                              |          | hybrid hr select block
     * AC9 | serializer, splice and the   | 04, 16   | "real browser hr: the
     *     | saved-render check see the   |          | rule wrapper is not
     *     | inner <hr>; authored '---'   |          | saved"; T-RULE-16: the
     *     | untouched                    |          | edit bar's hr button
     *     |                              |          | inserts a wrapped rule /
     *     |                              |          | saves the serializer's
     *     |                              |          | own marker / re-enters
     *     |                              |          | wrapped once / a no-op
     *     |                              |          | exit is byte-identical /
     *     |                              |          | a pasted '---' makes no
     *     |                              |          | rule / saves escaped /
     *     |                              |          | no-op exit identical;
     *     |                              |          | [js] "the source bytes
     *     |                              |          | are unchanged"; [mx] the
     *     |                              |          | hr no-op rows
     * AC10| undo, autosave, tab switch,  | 17       | T-RULE-17: undo restores
     *     | external change, draft leave |          | exactly one wrapper /
     *     | no wrapper or stale caret    |          | the exact bytes;
     *     |                              |          | autosave writes the edit
     *     |                              |          | and keeps one rule /
     *     |                              |          | leaves no wrapper bytes;
     *     |                              |          | the tab switch saved /
     *     |                              |          | re-wraps once; the
     *     |                              |          | external change leaves
     *     |                              |          | one wrapper / no wrapper
     *     |                              |          | after exit / the file
     *     |                              |          | holds the change; the
     *     |                              |          | draft restores one
     *     |                              |          | wrapper / saves once;
     *     |                              |          | "real browser rule ends:
     *     |                              |          | Undo brings the rule
     *     |                              |          | back"
     * AC11| a nested rule is not wrapped | 18       | [js] "clicking a nested
     *     |                              |          | rule does not throw" /
     *     |                              |          | "clicking a nested rule
     *     |                              |          | leaves the note
     *     |                              |          | unchanged"; [mx]
     *     |                              |          | hr.noop.nested
     * AC12| phone tap places the caret   | 19       | tests/browser/
     *     | and opens the keyboard       |          | test_mobile_browser.js:
     *     |                              |          | T-RULE-19 (three
     *     |                              |          | checks)
     *     | matrix, all constructs       | 20       | [mx] every row; runner
     *     |                              |          | runHybridMatrix()
     *
     * T-RULE-08 (left/right half → |---/---|) has no check of its own
     * beyond T-RULE-06's four half checks; T-RULE-10 (the delete matrix)
     * is the "real browser rule ends" block above plus the jsdom hybrid hr
     * delete block; T-RULE-12 is the arrow block above plus T-RULE-13.
     */
    // --- selectable horizontal rule (PLAN — Selectable horizontal rule) -
    // A rule is selectable like a character, using the browser's own
    // selection engine -- the same engine in hybrid and preview mode. A
    // real drag that starts on the <hr> must leave it inside the native
    // selection and mark it with nb-hr-selected (its only painted pixel is
    // the border, so the native highlight is invisible on it); a plain
    // click on the rule must still repair the caret to the clicked side.
    // The selection chrome must never reach the file.
    const ruleSideFromSelection = () => page.evaluate(() => {
      const sel = window.getSelection();
      if (!sel || !sel.isCollapsed || !sel.rangeCount) return null;
      const r = sel.getRangeAt(0);
      const n = r.startContainer;
      const el = n && n.nodeType === 3 ? n.parentElement : n;
      const wrapper = el && el.closest ? el.closest(".nb-rule") : null;
      if (!wrapper) return null;
      const fill = wrapper.querySelector(".nb-rule-fill");
      if (!fill) return null;
      if (el === wrapper) {
        const idx = Array.prototype.indexOf.call(wrapper.childNodes, fill);
        return r.startOffset <= idx ? "before" : "after";
      }
      if (el.closest(".nb-rule-fill") || el.closest(".nb-rule-end")) return "after";
      return "before";
    });
    writeNote("notes/rule.md", "first paragraph\n\n---\n\nsecond paragraph\n");
    await gotoNote(page, "notes/rule.md");
    // state: attached -- an <hr>'s content box is zero-height, which
    // Playwright's "visible" heuristic treats as hidden.
    await page.waitForSelector("#viewer-content hr",
      { state: "attached", timeout: 15000 });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    {
      const ruleBox = await page.evaluate(() => {
        const rule = document.querySelector("#viewer-content > .nb-rule");
        const b = rule.getBoundingClientRect();
        const next = rule.nextElementSibling.getBoundingClientRect();
        return { x: b.x + b.width / 2, y: b.y + b.height / 2,
          top: b.top, height: b.height, width: b.width, nextTop: next.top };
      });
      const paraBox = await page.evaluate(() => {
        const ps = document.querySelectorAll("#viewer-content > p");
        const b = ps[ps.length - 1].getBoundingClientRect();
        return { x: b.x + 40, y: b.y + b.height / 2 };
      });
      const clip = {
        x: Math.max(0, Math.round(ruleBox.x - ruleBox.width / 2 - 4)),
        y: Math.max(0, Math.round(ruleBox.top - 6)),
        width: Math.round(ruleBox.width + 8),
        height: Math.max(12, Math.round(ruleBox.height + 12)),
      };
      const beforePixels = await page.screenshot({ clip });

      // Real drag: press on the rule, move into the paragraph below. The
      // native selection must stand -- a rule press is no longer cancelled.
      await page.mouse.move(ruleBox.x, ruleBox.y);
      await page.mouse.down();
      await page.mouse.move(paraBox.x, paraBox.y, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(120);

      const selected = await page.evaluate(() => {
        const sel = window.getSelection();
        // Does the selected range actually cover the void rule? This is
        // the reported behaviour: "if you select it, it is selected".
        const rule = document.querySelector("#viewer-content > .nb-rule");
        const r = sel.rangeCount ? sel.getRangeAt(0) : null;
        return {
          collapsed: sel.isCollapsed,
          text: sel.toString(),
          coversRule: !!(r && (r.intersectsNode(rule) ||
            sel.containsNode(rule, true))),
          classes: rule.className,
        };
      });
      check("real browser hr: a real drag from the rule creates a selection",
        selected.collapsed === false && selected.text.length > 0,
        JSON.stringify(selected));
      check("real browser hr: the selected range covers the rule",
        selected.coversRule === true, JSON.stringify(selected));
      check("real browser hr: a selected rule in hybrid mode is marked",
        selected.classes.split(/\s+/).indexOf("nb-hr-selected") !== -1,
        "class=" + selected.classes);
      // Pixel proof: the rule region must paint differently when selected.
      const afterPixels = await page.screenshot({ clip });
      check("real browser hr: the selected rule is actually painted",
        !afterPixels.equals(beforePixels),
        "bytes=" + beforePixels.length + "->" + afterPixels.length);

      // Preview parity: the same drag in preview mode (no hybrid) must
      // produce the same selection shape AND the same highlight class --
      // selection logic is identical in both modes. Exiting hybrid changes
      // the editor chrome above the note (the format bar is removed), so
      // the rule shifts vertically; the boxes captured in hybrid mode are
      // stale and the drag would miss it. Re-measure in preview first.
      await page.click("#close-edit-btn");
      await page.waitForFunction(
        () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      const previewRuleBox = await page.evaluate(() => {
        const hr = document.querySelector("#viewer-content > hr");
        const b = hr.getBoundingClientRect();
        return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
      });
      const previewParaBox = await page.evaluate(() => {
        const ps = document.querySelectorAll("#viewer-content > p");
        const b = ps[ps.length - 1].getBoundingClientRect();
        return { x: b.x + 40, y: b.y + b.height / 2 };
      });
      await page.mouse.move(previewRuleBox.x, previewRuleBox.y);
      await page.mouse.down();
      await page.mouse.move(previewParaBox.x, previewParaBox.y, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(120);
      const preview = await page.evaluate(() => {
        const sel = window.getSelection();
        const hr = document.querySelector("#viewer-content > hr");
        const r = sel.rangeCount ? sel.getRangeAt(0) : null;
        return {
          collapsed: sel.isCollapsed,
          text: sel.toString(),
          coversRule: !!(r && (r.intersectsNode(hr) ||
            sel.containsNode(hr, true))),
          classes: hr.className,
        };
      });
      check("real browser hr: preview mode selects the rule the same way",
        preview.collapsed === false && preview.coversRule === true,
        JSON.stringify(preview));
      check("real browser hr: preview mode marks the selected rule too",
        preview.classes.split(/\s+/).indexOf("nb-hr-selected") !== -1,
        "class=" + preview.classes);

      // Collapse the selection with a plain click in a paragraph: the
      // mark must come off in preview mode. Use the preview box -- the
      // hybrid box is stale.
      await page.mouse.click(previewParaBox.x, previewParaBox.y);
      await page.waitForTimeout(120);
      const collapsedCls = await page.evaluate(
        () => document.querySelector("#viewer-content > hr").className);
      check("real browser hr: collapsing the selection clears the mark",
        collapsedCls.split(/\s+/).indexOf("nb-hr-selected") === -1,
        "class=" + collapsedCls);

      // Back to hybrid for the click-repair checks. A plain click on the
      // rule's upper side parks the caret at the end of the block above:
      // a root caret before a void rule has no line box and paints on the
      // next block's first line, which made the click look like it went
      // below. The lower side keeps a root caret after the rule.
      await page.evaluate(() => window.getSelection().removeAllRanges());
      await page.click("#edit-toggle");
      await page.waitForFunction(
        () => document.getElementById("viewer-content")
          .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
      // Re-read the rule's live geometry: entering hybrid again after the
      // preview check can shift the page by a few pixels.
      const liveRule = await page.evaluate(() => {
        const rule = document.querySelector("#viewer-content > .nb-rule");
        const b = rule.getBoundingClientRect();
        const next = rule.nextElementSibling.getBoundingClientRect();
        return { x: b.x + b.width / 2, y: b.y + b.height / 2,
          left: b.left, right: b.right, bottom: b.bottom, nextTop: next.top };
      });
      const leftX = liveRule.left + 4;
      const rightX = liveRule.right - 4;
      const midY = liveRule.y;
      await page.mouse.click(leftX, midY);
      await page.waitForTimeout(120);
      const leftSide = await ruleSideFromSelection();
      check("real browser hr: a click on the rule's left end places the caret at |---",
        leftSide === "before", String(leftSide));
      await page.mouse.click(rightX, midY);
      await page.waitForTimeout(120);
      const rightSide = await ruleSideFromSelection();
      check("real browser hr: a click on the rule's right end places the caret at ---|",
        rightSide === "after", String(rightSide));
      // A drag along the rule line selects the whole line. The fill holds
      // no text, so the selection is EMPTY -- it must still stand and mark
      // the line; the mouseup must not collapse it to a caret.
      await page.mouse.move(leftX, midY);
      await page.mouse.down();
      await page.mouse.move(rightX, midY, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(120);
      const selectedLine = await page.evaluate(() => {
        const sel = window.getSelection();
        const rule = document.querySelector("#viewer-content > .nb-rule");
        const r = sel.rangeCount ? sel.getRangeAt(0) : null;
        return { collapsed: sel.isCollapsed, text: sel.toString(),
          covers: !!(r && (r.intersectsNode(rule) ||
            sel.containsNode(rule, true))),
          marked: rule.className.split(/\s+/).indexOf("nb-hr-selected") !== -1 };
      });
      check("real browser hr: a drag along the rule selects and marks the whole line",
        selectedLine.collapsed === false && selectedLine.covers &&
        selectedLine.marked, JSON.stringify(selectedLine));
      // Clicking the paragraph below is ordinary text editing; the rule
      // is untouched.
      await page.mouse.click(liveRule.x, liveRule.nextTop + 8);
      await page.waitForTimeout(120);
      const belowState = await page.evaluate(() => {
        const sel = window.getSelection();
        let n = sel.anchorNode;
        if (n && n.nodeType === 3) n = n.parentElement;
        const top = n && n.closest ? n.closest("#viewer-content > *") : null;
        return { collapsed: sel.isCollapsed,
          block: top && top.textContent.slice(0, 16) };
      });
      check("real browser hr: clicking below the rule edits the text below it",
        belowState.collapsed === true && belowState.block === "second paragraph",
        JSON.stringify(belowState));

      await page.click("#close-edit-btn");
      await page.waitForFunction(
        () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      const savedRuleFile = readNote("notes/rule.md");
      check("real browser hr: the file is byte-identical after selecting a rule",
        savedRuleFile === "first paragraph\n\n---\n\nsecond paragraph\n",
        JSON.stringify(savedRuleFile));
    }

    // --- click above a rule whose block above cannot hold a caret -------
    // A code fence (or a rendered diagram) above the rule has no text edge
    // to park in; a root caret there paints on the next block's first
    // line, i.e. below the rule. The click opens a marked caret line
    // above the rule instead, and a save drops it while it stays empty.
    writeNote("notes/rule-fence.md",
      "alpha\n\n```js\nlet x=1;\n```\n\n---\n\nomega\n");
    await gotoNote(page, "notes/rule-fence.md");
    await page.waitForSelector("#viewer-content > hr", { timeout: 15000 });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    {
      const box = await page.evaluate(() => {
        const b = document.querySelector("#viewer-content > .nb-rule").getBoundingClientRect();
        return { x: b.left + 4, y: b.top + b.height / 2 };
      });
      await page.mouse.click(box.x, box.y);
      await page.waitForTimeout(150);
      const lineSide = await ruleSideFromSelection();
      const lineWrapper = await page.evaluate(() =>
        !!document.querySelector("#viewer-content > .nb-rule"));
      check("real browser hr: a click above a rule after a fence lands on its start",
        lineSide === "before" && lineWrapper, String(lineSide));
      await saveAndExit(page);
      await page.waitForFunction(
        () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      const savedLine = readNote("notes/rule-fence.md");
      check("real browser hr: the rule wrapper is not saved",
        savedLine === "alpha\n\n```js\nlet x=1;\n```\n\n---\n\nomega\n",
        JSON.stringify(savedLine));
    }

    // --- the two rule ends: arrows and the delete matrix ---------------
    // The rule is one character with two caret ends. Arrows cross the ends
    // and leave to the neighbours; Delete removes from |---, Backspace
    // from ---|, and the wrong-side key edits the neighbouring text.
    const openRuleKeys = async (md) => {
      writeNote("notes/rule-keys.md", md);
      await gotoNote(page, "notes/rule-keys.md");
      await page.waitForSelector("#viewer-content > hr", { state: "attached", timeout: 15000 });
      await page.click("#edit-toggle");
      await page.waitForFunction(
        () => document.getElementById("viewer-content")
          .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
      await page.waitForSelector("#viewer-content > .nb-rule",
        { state: "attached", timeout: 8000 });
      return page.evaluate(() => {
        const r = document.querySelector("#viewer-content > .nb-rule").getBoundingClientRect();
        return { left: r.left, right: r.right, y: r.top + r.height / 2 };
      });
    };
    const ruleMd = () => page.evaluate(() => window.NB.hybrid.domToMarkdown());
    {
      let g = await openRuleKeys("alpha\n\n---\n\nomega\n");
      await page.mouse.click(g.left + 4, g.y);
      await page.waitForTimeout(120);
      await page.keyboard.press("ArrowRight");
      await page.waitForTimeout(120);
      check("real browser rule ends: ArrowRight crosses |--- to ---|",
        (await ruleSideFromSelection()) === "after", "side=" + (await ruleSideFromSelection()));
      await page.keyboard.press("ArrowLeft");
      await page.waitForTimeout(120);
      check("real browser rule ends: ArrowLeft crosses ---| to |---",
        (await ruleSideFromSelection()) === "before", "side=" + (await ruleSideFromSelection()));
      await page.keyboard.press("ArrowLeft");
      await page.waitForTimeout(120);
      check("real browser rule ends: ArrowLeft leaves |--- to the block above",
        (await ruleSideFromSelection()) === null, "side=" + (await ruleSideFromSelection()));
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(120);
      check("real browser rule ends: ArrowDown lands on |---",
        (await ruleSideFromSelection()) === "before", "side=" + (await ruleSideFromSelection()));
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(120);
      check("real browser rule ends: ArrowDown leaves the rule below",
        (await ruleSideFromSelection()) === null, "side=" + (await ruleSideFromSelection()));

      // Horizontal edges: Right at the end of the block above enters |---;
      // Left at the start of the block below enters ---|.
      g = await openRuleKeys("alpha\n\n---\n\nomega\n");
      await page.evaluate(() => {
        const vc = document.getElementById("viewer-content");
        const p = vc.querySelector(":scope > p");
        vc.focus();
        const r = document.createRange();
        r.selectNodeContents(p);
        r.collapse(false);
        const s = window.getSelection();
        s.removeAllRanges();
        s.addRange(r);
      });
      await page.keyboard.press("ArrowRight");
      await page.waitForTimeout(120);
      check("real browser rule ends: ArrowRight at the block-above end enters |---",
        (await ruleSideFromSelection()) === "before",
        "side=" + (await ruleSideFromSelection()));
      await page.evaluate(() => {
        const vc = document.getElementById("viewer-content");
        const ps = vc.querySelectorAll(":scope > p");
        const p = ps[ps.length - 1];
        vc.focus();
        const r = document.createRange();
        r.selectNodeContents(p);
        r.collapse(true);
        const s = window.getSelection();
        s.removeAllRanges();
        s.addRange(r);
      });
      await page.keyboard.press("ArrowLeft");
      await page.waitForTimeout(120);
      check("real browser rule ends: ArrowLeft at the block-below start enters ---|",
        (await ruleSideFromSelection()) === "after",
        "side=" + (await ruleSideFromSelection()));

      // A click must leave the same caret shape the arrow does, and that
      // caret must have a box: an element offset after the full-width fill
      // resolves to nothing, so `---|` painted nowhere. The two ends are
      // the wrapper before the fill and the trailing zero-width text node.
      const ruleCaretShape = () => page.evaluate(() => {
        const sel = window.getSelection();
        if (!sel || !sel.isCollapsed || !sel.rangeCount) return null;
        const r = sel.getRangeAt(0);
        const w = document.querySelector("#viewer-content > .nb-rule");
        const start = w.querySelector(".nb-rule-start");
        const end = w.querySelector(".nb-rule-end");
        const box = w.getBoundingClientRect();
        const caret = r.getBoundingClientRect();
        const node = r.startContainer;
        const inStart = !!(start && (node === start || start.contains(node)));
        const inEnd = !!(end && (node === end || end.contains(node)));
        return {
          side: inStart ? "before" : inEnd ? "after" : null,
          painted: caret.height > 0,
          dxLeft: Math.round(caret.x - box.left),
          dxRight: Math.round(box.right - caret.x),
        };
      });
      const atStart = (shape) => !!shape && shape.side === "before" && shape.painted &&
        shape.dxLeft >= -2 && shape.dxLeft <= 4;
      const atEnd = (shape) => !!shape && shape.side === "after" && shape.painted &&
        shape.dxRight >= 0 && shape.dxRight <= 4;
      g = await openRuleKeys("alpha\n\n---\n\nomega\n");
      await page.mouse.click(g.left + 8, g.y);
      await page.waitForTimeout(120);
      check("real browser rule ends: a left-half click paints the caret at |---",
        atStart(await ruleCaretShape()), JSON.stringify(await ruleCaretShape()));
      await page.mouse.click(g.right - 8, g.y);
      await page.waitForTimeout(120);
      check("real browser rule ends: a right-half click paints the caret at ---|",
        atEnd(await ruleCaretShape()), JSON.stringify(await ruleCaretShape()));
      await page.mouse.click(g.left + 8, g.y);
      await page.waitForTimeout(120);
      await page.keyboard.press("End");
      await page.waitForTimeout(120);
      check("real browser rule ends: End parks the caret at ---|",
        atEnd(await ruleCaretShape()), JSON.stringify(await ruleCaretShape()));
      await page.keyboard.press("Home");
      await page.waitForTimeout(120);
      check("real browser rule ends: Home parks the caret at |---",
        atStart(await ruleCaretShape()), JSON.stringify(await ruleCaretShape()));
      // A blank line opened at ---| is the line after the rule; deleting it
      // returns to the rule's end, not over it to the paragraph above.
      await page.keyboard.press("End");
      await page.waitForTimeout(120);
      await page.keyboard.press("Enter");
      await page.waitForTimeout(150);
      const blankAfterRule = await page.evaluate(() =>
        !!document.querySelector("#viewer-content > .nb-rule + p[data-hybrid-caret]"));
      await page.keyboard.press("Backspace");
      await page.waitForTimeout(150);
      check("real browser rule ends: deleting the blank line after the rule returns to ---|",
        blankAfterRule && atEnd(await ruleCaretShape()),
        "blank=" + blankAfterRule + " " + JSON.stringify(await ruleCaretShape()));

      g = await openRuleKeys("alpha\n\n---\n\nomega\n");
      await page.mouse.click(g.right - 4, g.y);
      await page.waitForTimeout(120);
      await page.keyboard.press("Backspace");
      await page.waitForTimeout(200);
      check("real browser rule ends: Backspace at ---| removes the rule",
        !(await page.evaluate(() => !!document.querySelector("#viewer-content > .nb-rule"))) &&
        (await ruleMd()).replace(/\s+/g, " ").trim() === "alpha omega",
        JSON.stringify(await ruleMd()));

      g = await openRuleKeys("alpha\n\n---\n\nomega\n");
      await page.mouse.click(g.left + 4, g.y);
      await page.waitForTimeout(120);
      await page.keyboard.press("Delete");
      await page.waitForTimeout(200);
      check("real browser rule ends: Delete at |--- removes the rule",
        !(await page.evaluate(() => !!document.querySelector("#viewer-content > .nb-rule"))) &&
        (await ruleMd()).replace(/\s+/g, " ").trim() === "alpha omega",
        JSON.stringify(await ruleMd()));
      await page.keyboard.press("Control+z");
      await page.waitForTimeout(250);
      check("real browser rule ends: Undo brings the rule back",
        await page.evaluate(() => !!document.querySelector("#viewer-content > .nb-rule")),
        JSON.stringify(await ruleMd()));

      g = await openRuleKeys("alpha\n\n---\n\nomega\n");
      await page.mouse.click(g.left + 4, g.y);
      await page.waitForTimeout(120);
      await page.keyboard.press("Backspace");
      await page.waitForTimeout(200);
      check("real browser rule ends: Backspace at |--- edits the text above",
        (await ruleMd()).indexOf("alph") !== -1 &&
        await page.evaluate(() => !!document.querySelector("#viewer-content > .nb-rule")),
        JSON.stringify(await ruleMd()));

      g = await openRuleKeys("alpha\n\n---\n\nomega\n");
      await page.mouse.click(g.right - 4, g.y);
      await page.waitForTimeout(120);
      await page.keyboard.press("Delete");
      await page.waitForTimeout(200);
      check("real browser rule ends: Delete at ---| edits the text below",
        (await ruleMd()).indexOf("mega") !== -1 &&
        await page.evaluate(() => !!document.querySelector("#viewer-content > .nb-rule")),
        JSON.stringify(await ruleMd()));

      g = await openRuleKeys("alpha\n\n---\n\nomega\n");
      await page.mouse.click(g.right - 4, g.y);
      await page.waitForTimeout(120);
      await page.keyboard.press("Enter");
      await page.waitForTimeout(150);
      await page.keyboard.press("Backspace");
      await page.waitForTimeout(200);
      check("real browser rule ends: an empty opened line goes, the rule stays",
        await page.evaluate(() => !!document.querySelector("#viewer-content > .nb-rule")),
        JSON.stringify(await ruleMd()));

      // From a neighbouring block's edge the delete key walks onto the
      // rule's nearer end; it never removes a rule the caret was not on.
      const caretInBlock = async (text, atEnd) => page.evaluate(({ text, atEnd }) => {
        const p = Array.from(document.querySelectorAll("#viewer-content > p"))
          .find((el) => el.textContent === text);
        const node = p.firstChild;
        const r = document.createRange();
        r.setStart(node, atEnd ? node.nodeValue.length : 0);
        r.collapse(true);
        const s = window.getSelection();
        s.removeAllRanges();
        s.addRange(r);
      }, { text, atEnd });
      const ruleStill = () => page.evaluate(() =>
        !!document.querySelector("#viewer-content > .nb-rule"));
      g = await openRuleKeys("alpha\n\n---\n\nomega\n");
      await caretInBlock("omega", false);
      await page.keyboard.press("Backspace");
      await page.waitForTimeout(150);
      check("real browser rule ends: Backspace at the next block start parks at ---|",
        (await ruleStill()) && atEnd(await ruleCaretShape()),
        JSON.stringify(await ruleCaretShape()));
      g = await openRuleKeys("alpha\n\n---\n\nomega\n");
      await caretInBlock("alpha", true);
      await page.keyboard.press("Delete");
      await page.waitForTimeout(150);
      check("real browser rule ends: Delete at the previous block end parks at |---",
        (await ruleStill()) && atStart(await ruleCaretShape()),
        JSON.stringify(await ruleCaretShape()));

      g = await openRuleKeys("---\n");
      await page.mouse.click(g.left + 4, g.y);
      await page.waitForTimeout(120);
      await page.keyboard.press("Delete");
      await page.waitForTimeout(250);
      check("real browser rule ends: deleting the only rule leaves an empty note",
        !(await page.evaluate(() => !!document.querySelector("#viewer-content > .nb-rule"))) &&
        (await ruleMd()).trim() === "",
        JSON.stringify(await ruleMd()));
    }

    /* --- T-RULE-06…17: the ends, the unit, the arrows, selection and --
     * lifecycle, each from a fresh note. The audit table above names the
     * check that proves each AC and each T-RULE. */
    const ruleShape = () => page.evaluate(() => {
      const sel = window.getSelection();
      const w = document.querySelector("#viewer-content > .nb-rule");
      if (!sel || !sel.rangeCount || !w) return null;
      const r = sel.getRangeAt(0);
      const node = r.startContainer;
      const el = node.nodeType === 3 ? node.parentElement : node;
      const start = w.querySelector(".nb-rule-start");
      const end = w.querySelector(".nb-rule-end");
      const startText = start && start.firstChild;
      const endText = end && end.firstChild;
      const startHost = !!(el && start && (el === start || start.contains(node)));
      const endHost = !!(el && end && (el === end || end.contains(node)));
      const box = w.getBoundingClientRect();
      const caret = sel.isCollapsed ? r.getBoundingClientRect() : null;
      return {
        side: startHost ? "before" : endHost ? "after" : null,
        host: startHost ? "start" : endHost ? "end" : "other",
        exact: node === startText || node === endText,
        collapsed: sel.isCollapsed,
        covered: !!(sel && !sel.isCollapsed && (r.intersectsNode(w) ||
          sel.containsNode(w, true))),
        marked: w.classList.contains("nb-hr-selected"),
        rootCaret: node === document.getElementById("viewer-content"),
        active: document.getElementById("viewer-content")
          .getAttribute("contenteditable") === "true",
        painted: !!caret && caret.height > 0,
        dxLeft: caret ? Math.round(caret.x - box.left) : null,
        dxRight: caret ? Math.round(box.right - caret.x) : null,
      };
    });
    const shapeAtStart = (s) => !!s && s.side === "before" &&
      s.host === "start" && s.exact && s.painted &&
      s.dxLeft >= -2 && s.dxLeft <= 4;
    const shapeAtEnd = (s) => !!s && s.side === "after" &&
      s.host === "end" && s.exact && s.painted &&
      s.dxRight >= 0 && s.dxRight <= 4;
    const ruleCount = () => page.evaluate(() =>
      document.querySelectorAll("#viewer-content > .nb-rule").length);
    const ruleInnerCount = () => page.evaluate(() =>
      Array.prototype.filter.call(
        document.querySelectorAll("#viewer-content > .nb-rule"),
        (w) => !!w.querySelector(":scope > hr")).length);
    const ruleMarkdown = () => page.evaluate(() =>
      window.NB.hybrid.domToMarkdown());
    const leaveHybrid = async () => {
      await page.evaluate(() => window.NB.hybrid.exit(false));
      await page.waitForFunction(() => !window.NB.hybrid.isActive(), null,
        { timeout: 8000 });
      await page.waitForTimeout(150);
    };


    // --- T-RULE-01/02: wrap on enter, idempotent, absent elsewhere ---
    // AC1. Every top-level rule is wrapped exactly once in hybrid; preview
    // and source mode carry no wrapper; a second entry does not double it.
    {
      const rel = "notes/rule-wrap.md";
      const md = "alpha\n\n---\n\nomega\n";
      writeNote(rel, md);
      await gotoNote(page, rel);
      await page.waitForSelector("#viewer-content hr", { state: "attached", timeout: 15000 });
      check("T-RULE-01: preview mode carries no rule wrapper",
        (await page.evaluate(() =>
          document.querySelectorAll(".nb-rule").length)) === 0,
        "wrappers=" + (await page.evaluate(() =>
          document.querySelectorAll(".nb-rule").length)));
      await page.click("#edit-toggle");
      await page.waitForFunction(() => window.NB.hybrid.isActive(), null, { timeout: 8000 });
      await page.waitForTimeout(250);
      check("T-RULE-01: entering hybrid wraps each top-level rule exactly once",
        (await ruleCount()) === 1 && (await ruleInnerCount()) === 1 &&
        (await page.evaluate(() =>
          document.querySelectorAll("#viewer-content > hr").length)) === 0,
        "rules=" + (await ruleCount()) + " inner=" + (await ruleInnerCount()));
      await leaveHybrid();
      await page.evaluate(() => window.NB.viewer.enterEditMode("source-plain"));
      await page.waitForFunction(
        () => window.NB.viewer.getEditMode() === "source-plain", null, { timeout: 8000 });
      await page.waitForTimeout(200);
      check("T-RULE-01: source mode carries no rule wrapper",
        (await page.evaluate(() =>
          document.querySelectorAll(".nb-rule").length)) === 0 &&
        await page.evaluate(() => !window.NB.hybrid.isActive()),
        "wrappers=" + (await page.evaluate(() =>
          document.querySelectorAll(".nb-rule").length)));
      await page.evaluate(() => window.NB.viewer.exitEditMode());
      await page.waitForFunction(
        () => window.NB.viewer.getEditMode() === null, null, { timeout: 8000 });
      await page.waitForTimeout(150);
      await page.click("#edit-toggle");
      await page.waitForFunction(() => window.NB.hybrid.isActive(), null, { timeout: 8000 });
      await page.waitForTimeout(250);
      check("T-RULE-02: a second entry does not double-wrap the rule",
        (await ruleCount()) === 1 && (await ruleInnerCount()) === 1,
        "rules=" + (await ruleCount()) + " inner=" + (await ruleInnerCount()));
      await leaveHybrid();
      check("T-RULE-02: the enter/exit cycle keeps the bytes identical",
        readNote(rel) === md, JSON.stringify(readNote(rel)));
    }

    // --- T-RULE-03: every marker spelling is transparent ------------
    // AC2. A rule is a rule whatever the source marker is: the wrapper is
    // chrome, so a no-op exit writes the original bytes back.
    {
      const spellings = ["---", "***", "___", "- - -", "* * *", "_ _ _", "*****"];
      for (const marker of spellings) {
        const rel = "notes/rule-marker.md";
        const md = "alpha\n\n" + marker + "\n\nomega\n";
        writeNote(rel, md);
        await gotoNote(page, rel);
        await page.waitForSelector("#viewer-content hr", { state: "attached", timeout: 15000 });
        await page.click("#edit-toggle");
        await page.waitForFunction(() => window.NB.hybrid.isActive(), null, { timeout: 8000 });
        await page.waitForTimeout(250);
        const wrapped = (await ruleCount()) === 1;
        await leaveHybrid();
        check("T-RULE-03: '" + marker + "' is wrapped once and saves its own bytes",
          wrapped && readNote(rel) === md,
          "wrapped=" + wrapped + " " + JSON.stringify(readNote(rel)));
      }
    }

    // --- T-RULE-05: a click is a no-op -------------------------------
    // AC3. Enter, click both halves, exit: no write, no dirty session, and
    // the debug pane still shows the same serialization.
    {
      const rel = "notes/rule-noop.md";
      const md = "alpha\n\n---\n\nomega\n";
      writeNote(rel, md);
      await gotoNote(page, rel);
      await page.waitForSelector("#viewer-content hr", { state: "attached", timeout: 15000 });
      await page.click("#edit-toggle");
      await page.waitForFunction(() => window.NB.hybrid.isActive(), null, { timeout: 8000 });
      await page.waitForSelector("#viewer-content > .nb-rule", { state: "attached", timeout: 8000 });
      await page.waitForTimeout(250);
      const g = await page.evaluate(() => {
        const b = document.querySelector("#viewer-content > .nb-rule").getBoundingClientRect();
        return { left: b.left, right: b.right, y: b.top + b.height / 2 };
      });
      await toggleDebugPane(page);
      await page.waitForSelector("#hybrid-debug-pane:not([hidden])", { timeout: 4000 });
      const paneBefore = await page.evaluate(() =>
        document.getElementById("hybrid-debug-source").textContent);
      await page.mouse.click(g.left + 8, g.y);
      await page.waitForTimeout(120);
      await page.mouse.click(g.right - 8, g.y);
      await page.waitForTimeout(120);
      const paneAfter = await page.evaluate(() =>
        document.getElementById("hybrid-debug-source").textContent);
      check("T-RULE-05: clicking the rule leaves the debug pane unchanged",
        paneAfter === paneBefore, JSON.stringify(paneAfter.slice(0, 40)));
      check("T-RULE-05: clicking the rule leaves the session clean",
        !(await page.evaluate(() => window.NB.hybrid.isDirty())),
        "dirty=" + (await page.evaluate(() => window.NB.hybrid.isDirty())));
      await toggleDebugPane(page);
      await saveAndExit(page);
      await page.waitForFunction(() => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      await page.waitForTimeout(200);
      check("T-RULE-05: the click writes the file not at all",
        readNote(rel) === md, JSON.stringify(readNote(rel)));
    }

    // --- T-RULE-06: the caret is steady from mousedown to mouseup ----
    // AC4. The clicked end is the caret's end while the button is still
    // DOWN, not only after the release: the old handler repaired on
    // mouseup alone, so the press showed the engine's own caret.
    for (const [half, side] of [["left", "before"], ["right", "after"]]) {
      const g = await openRuleKeys("alpha\n\n---\n\nomega\n");
      await page.waitForTimeout(120);
      const x = half === "left" ? g.left + 8 : g.right - 8;
      const name = side === "before" ? "|---" : "---|";
      await page.mouse.move(x, g.y);
      await page.mouse.down();
      await page.waitForTimeout(80);
      const down = await ruleShape();
      await page.mouse.up();
      await page.waitForTimeout(80);
      const up = await ruleShape();
      const ok = side === "before"
        ? shapeAtStart(down) && shapeAtStart(up)
        : shapeAtEnd(down) && shapeAtEnd(up);
      check("T-RULE-06: mousedown on the rule's " + half + " half already " +
        "paints " + name + ", and mouseup keeps it", ok,
        "down=" + JSON.stringify(down) + " up=" + JSON.stringify(up));
    }

    // A shaky click: mousedown and mouseup at different points with
    // nothing selected. Pointer travel is not a selection, so the caret
    // must stay on the clicked end (the old movement test skipped the
    // repair and left the engine's caret on the block below). Chromium
    // starts a line selection at 3 px of travel, so the jitter here is
    // 2 px -- a click, not a drag.
    {
      const g = await openRuleKeys("alpha\n\n---\n\nomega\n");
      await page.waitForTimeout(120);
      await page.mouse.move(g.left + 8, g.y);
      await page.mouse.down();
      await page.mouse.move(g.left + 10, g.y, { steps: 2 });
      await page.mouse.up();
      await page.waitForTimeout(120);
      const shaky = await ruleShape();
      check("T-RULE-06: a shaky 2 px click (different press and release " +
        "points, no selection) keeps the caret at |---", shapeAtStart(shaky),
        JSON.stringify(shaky));
    }

    // Scrolled: the rule near the top of the scrollport. The caret band is
    // the wrapper's box, so the same halves must work after a scroll.
    {
      // Content on both sides of the rule, so the note can scroll the
      // rule to the top of the scrollport and still have room below.
      const above = Array.from({ length: 30 },
        (_, i) => "Above " + (i + 1) + ".").join("\n\n");
      const below = Array.from({ length: 30 },
        (_, i) => "Below " + (i + 1) + ".").join("\n\n");
      const scrolledNote = "notes/rule-scrolled.md";
      const scrolledMd = "alpha\n\n" + above + "\n\n---\n\n" + below +
        "\n\nomega\n";
      writeNote(scrolledNote, scrolledMd);
      await gotoNote(page, scrolledNote);
      await page.waitForSelector("#viewer-content hr", { state: "attached", timeout: 15000 });
      await page.click("#edit-toggle");
      await page.waitForFunction(() => window.NB.hybrid.isActive(), null, { timeout: 8000 });
      await page.waitForSelector("#viewer-content > .nb-rule", { state: "attached", timeout: 8000 });
      await page.waitForTimeout(300);
      const geo = await page.evaluate(() => {
        const sc = document.getElementById("viewer-scroll");
        const w = document.querySelector("#viewer-content > .nb-rule");
        const top = w.getBoundingClientRect().top - sc.getBoundingClientRect().top;
        sc.scrollTop += top - 6;
        const r = w.getBoundingClientRect();
        return { scrollTop: Math.round(sc.scrollTop),
          nearTop: Math.round(r.top - sc.getBoundingClientRect().top),
          left: r.left, right: r.right, y: r.top + r.height / 2 };
      });
      check("T-RULE-06: the scrolled rule sits near the scrollport top",
        geo.scrollTop > 0 && geo.nearTop >= 0 && geo.nearTop <= 20,
        JSON.stringify(geo));
      await page.mouse.click(geo.left + 8, geo.y);
      await page.waitForTimeout(120);
      const sLeft = await ruleShape();
      await page.mouse.click(geo.right - 8, geo.y);
      await page.waitForTimeout(120);
      const sRight = await ruleShape();
      check("T-RULE-06: a click on a scrolled rule's left half lands at |---",
        shapeAtStart(sLeft), JSON.stringify(sLeft));
      check("T-RULE-06: a click on a scrolled rule's right half lands at ---|",
        shapeAtEnd(sRight), JSON.stringify(sRight));
      await leaveHybrid();
      check("T-RULE-06: the scrolled clicks write no bytes",
        readNote(scrolledNote) === scrolledMd,
        JSON.stringify(readNote(scrolledNote).slice(-40)));
    }

    // Zoomed: the same halves under a page zoom. getBoundingClientRect is
    // in the zoomed visual space, and the click must still pick the half.
    {
      const g = await openRuleKeys("alpha\n\n---\n\nomega\n");
      await page.waitForTimeout(120);
      await page.evaluate(() => { document.documentElement.style.zoom = "1.5"; });
      await page.waitForTimeout(250);
      const z = await page.evaluate(() => {
        const r = document.querySelector("#viewer-content > .nb-rule")
          .getBoundingClientRect();
        return { left: r.left, right: r.right, y: r.top + r.height / 2 };
      });
      await page.mouse.click(z.left + 8, z.y);
      await page.waitForTimeout(120);
      const zLeft = await ruleShape();
      await page.mouse.click(z.right - 8, z.y);
      await page.waitForTimeout(120);
      const zRight = await ruleShape();
      await page.evaluate(() => { document.documentElement.style.zoom = ""; });
      await page.waitForTimeout(150);
      check("T-RULE-06: a zoomed click on the left half lands at |---",
        shapeAtStart(zLeft), JSON.stringify(zLeft));
      check("T-RULE-06: a zoomed click on the right half lands at ---|",
        shapeAtEnd(zRight), JSON.stringify(zRight));
      await leaveHybrid();
      check("T-RULE-06: the zoomed clicks write no bytes",
        readNote("notes/rule-keys.md") === "alpha\n\n---\n\nomega\n",
        JSON.stringify(readNote("notes/rule-keys.md")));
    }

    // --- T-RULE-09: typing on the BEFORE end ------------------------
    // AC5. The after end is covered by the heading block below; the before
    // end must open its line ABOVE the rule and leave the rule alone.
    {
      const g = await openRuleKeys("alpha\n\n---\n\nomega\n");
      await page.mouse.click(g.left + 8, g.y);
      await page.waitForTimeout(120);
      await page.keyboard.type("# Title", { delay: 20 });
      await page.waitForTimeout(250);
      const shape = await page.evaluate(() =>
        Array.from(document.getElementById("viewer-content").children)
          .map((c) => c.classList.contains("nb-rule") ? "RULE" : c.tagName)
          .join(","));
      check("T-RULE-09: '# Title' typed at |--- makes one <h1> before the rule",
        shape === "P,H1,RULE,P" && (await ruleCount()) === 1, shape);
      check("T-RULE-09: the before-end title is one heading with the typed text",
        await page.evaluate(() => {
          const h = document.querySelectorAll("#viewer-content > h1");
          return h.length === 1 && h[0].textContent === "Title";
        }), await page.evaluate(() =>
          Array.from(document.querySelectorAll("#viewer-content > h1"))
            .map((h) => h.textContent).join("|")));
      await saveAndExit(page);
      await page.waitForFunction(() => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      check("T-RULE-09: the before-end title saves above the rule",
        readNote("notes/rule-keys.md") ===
          "alpha\n\n# Title\n\n---\n\nomega\n",
        JSON.stringify(readNote("notes/rule-keys.md")));
    }
    {
      const g = await openRuleKeys("alpha\n\n---\n\nomega\n");
      await page.mouse.click(g.left + 8, g.y);
      await page.waitForTimeout(120);
      await page.keyboard.type("> quote", { delay: 20 });
      await page.waitForTimeout(250);
      const shape = await page.evaluate(() =>
        Array.from(document.getElementById("viewer-content").children)
          .map((c) => c.classList.contains("nb-rule") ? "RULE" : c.tagName)
          .join(","));
      check("T-RULE-09: '> quote' typed at |--- makes one blockquote before the rule",
        shape === "P,BLOCKQUOTE,RULE,P" && (await ruleCount()) === 1, shape);
      check("T-RULE-09: the typed quote text lands in the blockquote",
        await page.evaluate(() => {
          const q = document.querySelectorAll("#viewer-content > blockquote");
          return q.length === 1 && q[0].textContent.trim() === "quote";
        }), await page.evaluate(() =>
          Array.from(document.querySelectorAll("#viewer-content > blockquote"))
            .map((q) => q.textContent).join("|")));
      await saveAndExit(page);
      await page.waitForFunction(() => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      check("T-RULE-09: the before-end quote saves above the rule",
        readNote("notes/rule-keys.md") ===
          "alpha\n\n> quote\n\n---\n\nomega\n",
        JSON.stringify(readNote("notes/rule-keys.md")));
    }

    // --- T-RULE-11: adjacent, leading and trailing rules ------------
    // AC6. Two adjacent rules, then a rule as the first block and as the
    // last: click, walk the arrows across, delete one, save, byte-check.
    {
      const adjacent = "alpha\n\n---\n\n---\n\nomega\n";
      const g = await openRuleKeys(adjacent);
      await page.waitForTimeout(120);
      check("T-RULE-11: two adjacent rules are both wrapped, one hr each",
        (await ruleCount()) === 2 && (await ruleInnerCount()) === 2,
        "rules=" + (await ruleCount()) + " inner=" + (await ruleInnerCount()));
      // Each of the two rules is clickable at both ends. The box is
      // re-measured for every click and the hit-tested element is
      // recorded, so a miss cannot masquerade as a caret defect.
      const clickRule = async (index, half) => {
        const box = await page.evaluate((i) => {
          const w = document.querySelectorAll("#viewer-content > .nb-rule")[i];
          const r = w.getBoundingClientRect();
          return { left: r.left, right: r.right, y: r.top + r.height / 2 };
        }, index);
        const x = half === "left" ? box.left + 8 : box.right - 8;
        const hit = await page.evaluate(({ x, y }) => {
          const el = document.elementFromPoint(x, y);
          return el ? String(el.className || el.tagName) : null;
        }, { x, y: box.y });
        await page.mouse.click(x, box.y);
        await page.waitForTimeout(120);
        return hit;
      };
      const hit1L = await clickRule(0, "left");
      const firstStart = await ruleShape();
      await page.keyboard.press("End");
      await page.waitForTimeout(120);
      const firstEnd = await ruleShape();
      const hit2L = await clickRule(1, "left");
      const secondStart = await ruleShape();
      await page.keyboard.press("End");
      await page.waitForTimeout(120);
      const secondEnd = await ruleShape();
      // The requirement is the painted caret on the clicked half, not the
      // internal host node: the engine may keep a caret inside the fill,
      // which paints on the same edge. The caret's *side* is proven by the
      // typing check below.
      const atLeftEdge = (s) => !!s && s.collapsed && s.painted && s.dxLeft <= 4;
      const atRightEdge = (s) => !!s && s.collapsed && s.painted && s.dxRight <= 4;
      check("T-RULE-11: each of two adjacent rules is clickable at both ends",
        atLeftEdge(firstStart) && atRightEdge(firstEnd) &&
        atLeftEdge(secondStart) && atRightEdge(secondEnd),
        "hit=" + JSON.stringify([hit1L, hit2L]) + " " +
        JSON.stringify({ firstStart, firstEnd, secondStart, secondEnd }));
      // The arrow walk across them (AC7): Right from the first rule's end
      // is the second rule's start -- the adjacent block is the rule.
      await page.mouse.click(g.left + 8, g.y);
      await page.waitForTimeout(120);
      await page.keyboard.press("ArrowRight");
      await page.waitForTimeout(120);
      await page.keyboard.press("ArrowRight");
      await page.waitForTimeout(120);
      const across = await page.evaluate(() => {
        const sel = window.getSelection();
        const r = sel.getRangeAt(0);
        const node = r.startContainer;
        const el = node.nodeType === 3 ? node.parentElement : node;
        const wrappers = Array.from(
          document.querySelectorAll("#viewer-content > .nb-rule"));
        const idx = wrappers.findIndex((w) => w.contains(el));
        return { idx, side: el && el.classList ? el.className : null,
          collapsed: sel.isCollapsed };
      });
      check("T-RULE-11: arrows walk across two adjacent rules",
        across.idx === 1 && across.side === "nb-rule-start" && across.collapsed,
        JSON.stringify(across));
      const gFirst = await page.evaluate(() => {
        const w = document.querySelectorAll("#viewer-content > .nb-rule")[0];
        const r = w.getBoundingClientRect();
        return { left: r.left, y: r.top + r.height / 2 };
      });
      await page.mouse.click(gFirst.left + 8, gFirst.y);
      await page.waitForTimeout(120);
      await page.keyboard.press("Delete");
      await page.waitForTimeout(200);
      check("T-RULE-11: Delete at the first rule's start removes only one rule",
        (await ruleCount()) === 1 && (await ruleMarkdown()).replace(/\s+/g, " ").trim() ===
          "alpha --- omega",
        JSON.stringify(await ruleMarkdown()));
      await saveAndExit(page);
      await page.waitForFunction(() => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      check("T-RULE-11: deleting one of two adjacent rules saves the survivor",
        readNote("notes/rule-keys.md") === "alpha\n\n---\n\nomega\n",
        JSON.stringify(readNote("notes/rule-keys.md")));

      // And the clicked side decides where the typed line opens, for the
      // second rule as well as the first (AC5 through the adjacent case).
      await openRuleKeys(adjacent);
      await page.waitForTimeout(120);
      const secondBox = await page.evaluate(() => {
        const w = document.querySelectorAll("#viewer-content > .nb-rule")[1];
        const r = w.getBoundingClientRect();
        return { left: r.left, y: r.top + r.height / 2 };
      });
      await page.mouse.click(secondBox.left + 8, secondBox.y);
      await page.waitForTimeout(120);
      await page.keyboard.type("X", { delay: 20 });
      await page.waitForTimeout(250);
      const typedBetween = await page.evaluate(() =>
        Array.from(document.getElementById("viewer-content").children)
          .map((c) => c.classList.contains("nb-rule") ? "RULE"
            : c.tagName + ":" + (c.textContent || "").replace(/\u200B/g, ""))
          .join("|"));
      check("T-RULE-11: typing on the second adjacent rule's left half opens the line between them",
        typedBetween === "P:alpha|RULE|P:X|RULE|P:omega" &&
        (await ruleCount()) === 2, typedBetween);
      await leaveHybrid();
    }
    {
      // A rule as the FIRST block: click, arrows, delete, save.
      const g = await openRuleKeys("---\n\nalpha\n");
      await page.waitForTimeout(120);
      check("T-RULE-11: a leading rule is wrapped and clickable",
        (await ruleCount()) === 1 && !!g, "rules=" + (await ruleCount()));
      await page.mouse.click(g.left + 8, g.y);
      await page.waitForTimeout(120);
      const first = await ruleShape();
      await page.keyboard.press("End");
      await page.waitForTimeout(120);
      const end = await ruleShape();
      await page.keyboard.press("Backspace");
      await page.waitForTimeout(200);
      check("T-RULE-11: a leading rule's ends are reachable and Backspace at ---| removes it",
        shapeAtStart(first) && shapeAtEnd(end) && (await ruleCount()) === 0,
        "first=" + JSON.stringify(first) + " end=" + JSON.stringify(end));
      await saveAndExit(page);
      await page.waitForFunction(() => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      check("T-RULE-11: the leading-rule delete saves 'alpha' only",
        readNote("notes/rule-keys.md") === "alpha\n",
        JSON.stringify(readNote("notes/rule-keys.md")));
    }
    {
      // A rule as the LAST block: click, arrows, delete, save.
      const g = await openRuleKeys("alpha\n\n---\n");
      await page.waitForTimeout(120);
      check("T-RULE-11: a trailing rule is wrapped and clickable",
        (await ruleCount()) === 1 && !!g, "rules=" + (await ruleCount()));
      await page.mouse.click(g.right - 8, g.y);
      await page.waitForTimeout(120);
      const end = await ruleShape();
      await page.keyboard.press("Home");
      await page.waitForTimeout(120);
      const home = await ruleShape();
      await page.keyboard.press("Delete");
      await page.waitForTimeout(200);
      check("T-RULE-11: a trailing rule's ends are reachable and Delete at |--- removes it",
        shapeAtEnd(end) && shapeAtStart(home) && (await ruleCount()) === 0,
        "end=" + JSON.stringify(end) + " home=" + JSON.stringify(home));
      await saveAndExit(page);
      await page.waitForFunction(() => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      check("T-RULE-11: the trailing-rule delete saves the documented bytes",
        readNote("notes/rule-keys.md") === "alpha\n\n",
        JSON.stringify(readNote("notes/rule-keys.md")));
    }

    // --- T-RULE-13: the arrow walk leaves no trace -------------------
    // AC7. Walking on, across and off the rule must land on the expected
    // host, change no byte, and keep the session clean.
    {
      const g = await openRuleKeys("alpha\n\n---\n\nomega\n");
      await page.waitForTimeout(120);
      const base = await ruleMarkdown();
      await page.mouse.click(g.left + 8, g.y);
      await page.waitForTimeout(120);
      const steps = [];
      const walk = async (key, expectWhere) => {
        await page.keyboard.press(key);
        await page.waitForTimeout(120);
        const s = await ruleShape();
        let where = "left";
        if (s && s.side === "before") where = "before";
        else if (s && s.side === "after") where = "after";
        steps.push({ key, where, expectWhere, s });
      };
      // The documented walk: across the two ends, out to each neighbour,
      // back in, and ArrowUp/ArrowDown onto the near end from below/above.
      await walk("ArrowRight", "after");
      await walk("ArrowLeft", "before");
      await walk("ArrowLeft", "left");
      await walk("ArrowRight", "before");
      await walk("ArrowDown", "left");
      await walk("ArrowUp", "after");
      await walk("ArrowLeft", "before");
      await walk("ArrowUp", "left");
      await walk("ArrowDown", "before");
      const exact = (st) => {
        const s = st.s;
        if (st.expectWhere === "before") return shapeAtStart(s);
        if (st.expectWhere === "after") return shapeAtEnd(s);
        return !!s && s.side === null && !s.rootCaret;
      };
      check("T-RULE-13: every arrow lands on the expected end and returns the exact host",
        steps.every(exact), JSON.stringify(steps.map((s) => ({
          key: s.key, want: s.expectWhere, got: s.where,
          host: s.s.host, exact: s.s.exact, root: s.s.rootCaret,
        }))));
      check("T-RULE-13: no step leaves the caret at a root offset",
        steps.every((s) => !s.s.rootCaret),
        JSON.stringify(steps.map((s) => s.s.rootCaret)));
      check("T-RULE-13: the whole arrow walk leaves domToMarkdown unchanged",
        (await ruleMarkdown()) === base, JSON.stringify(await ruleMarkdown()));
      check("T-RULE-13: the whole arrow walk leaves the session clean",
        !(await page.evaluate(() => window.NB.hybrid.isDirty())),
        "dirty=" + (await page.evaluate(() => window.NB.hybrid.isDirty())));
      check("T-RULE-13: no step leaves hybrid mode or freezes the caret",
        await page.evaluate(() => window.NB.hybrid.isActive() &&
          document.getElementById("viewer-content")
            .getAttribute("contenteditable") === "true"),
        "active=" + (await page.evaluate(() => window.NB.hybrid.isActive())));
      await saveAndExit(page);
      await page.waitForFunction(() => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      check("T-RULE-13: the walk writes no bytes",
        readNote("notes/rule-keys.md") === "alpha\n\n---\n\nomega\n",
        JSON.stringify(readNote("notes/rule-keys.md")));
    }

    // --- T-RULE-14: Shift+click, double-click, triple-click ----------
    // AC8. These are the shipped selection gestures: the caret repair
    // never runs on a selection, the rule is marked, and nothing is
    // written to the file.
    {
      const gestures = [
        ["Shift+click", async (g) => {
          await page.mouse.click(g.left + 8, g.y);
          await page.waitForTimeout(100);
          await page.keyboard.down("Shift");
          await page.mouse.click(g.right - 8, g.y);
          await page.keyboard.up("Shift");
          await page.waitForTimeout(150);
        }, "T-RULE-14: Shift+click extends a selection across the rule"],
        ["double-click", async (g) => {
          await page.mouse.dblclick(g.left + 8, g.y);
          await page.waitForTimeout(150);
        }, "T-RULE-14: a double-click selects the rule line"],
        ["triple-click", async (g) => {
          await page.mouse.click(g.left + 8, g.y, { clickCount: 3 });
          await page.waitForTimeout(200);
        }, "T-RULE-14: a triple-click selects across the rule"],
      ];
      for (const [label, gesture, name] of gestures) {
        const g = await openRuleKeys("alpha\n\n---\n\nomega\n");
        await page.waitForTimeout(120);
        const before = readNote("notes/rule-keys.md");
        await gesture(g);
        const s = await ruleShape();
        check(name + ", keeps the native selection",
          !!s && !s.collapsed, JSON.stringify(s));
        check("T-RULE-14: " + label + " marks the rule nb-hr-selected",
          !!s && s.marked && s.covered, JSON.stringify(s));
        check("T-RULE-14: " + label + " leaves the file untouched",
          readNote("notes/rule-keys.md") === before && !(await page.evaluate(
            () => window.NB.hybrid.isDirty())),
          JSON.stringify(readNote("notes/rule-keys.md")) +
            " dirty=" + (await page.evaluate(() => window.NB.hybrid.isDirty())));
        await leaveHybrid();
        check("T-RULE-14: " + label + " saves the rule back byte-identically",
          readNote("notes/rule-keys.md") === before &&
            (await page.evaluate(() =>
              document.querySelectorAll("#viewer-content > hr").length)) === 1,
          JSON.stringify(readNote("notes/rule-keys.md")));
      }
    }

    // --- T-RULE-15: copy and cut with the rule line selected ---------
    // AC8. The fill is the selectable line box, so a copy must not carry
    // its text as visible content and the file must stay clean. A cut is
    // the standard character cut of the line.
    {
      await ctx.grantPermissions(["clipboard-read", "clipboard-write"],
        { origin: BASE });
      const dragLine = async () => {
        const g = await openRuleKeys("alpha\n\n---\n\nomega\n");
        await page.waitForTimeout(120);
        await page.mouse.move(g.left + 4, g.y);
        await page.mouse.down();
        await page.mouse.move(g.right - 4, g.y, { steps: 8 });
        await page.mouse.up();
        await page.waitForTimeout(150);
        return g;
      };
      await dragLine();
      const selected = await ruleShape();
      await page.keyboard.press("Control+c");
      await page.waitForTimeout(250);
      const clip = await page.evaluate(() => navigator.clipboard.readText());
      check("T-RULE-15: the selected rule line carries a selection that covers it",
        !!selected && !selected.collapsed && selected.covered && selected.marked,
        JSON.stringify(selected));
      check("T-RULE-15: copying the rule line carries no visible text",
        clip.replace(/[\s\u200B]/g, "") === "", JSON.stringify(clip));
      const copyBytes = await page.evaluate(() => window.NB.hybrid.domToMarkdown());
      await saveAndExit(page);
      await page.waitForFunction(() => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      check("T-RULE-15: copying the rule line writes no bytes",
        readNote("notes/rule-keys.md") === "alpha\n\n---\n\nomega\n" &&
        copyBytes === "alpha\n\n---\n\nomega\n",
        JSON.stringify(readNote("notes/rule-keys.md")));

      await dragLine();
      await page.keyboard.press("Control+x");
      await page.waitForTimeout(250);
      const cutMd = await page.evaluate(() => window.NB.hybrid.domToMarkdown());
      const cutClip = await page.evaluate(() => navigator.clipboard.readText());
      check("T-RULE-15: cutting the selected rule removes the rule as one unit",
        cutMd.replace(/\s+/g, " ").trim() === "alpha omega" &&
        (await ruleCount()) === 0,
        "md=" + JSON.stringify(cutMd) + " rules=" + (await ruleCount()));
      check("T-RULE-15: the cut leaves no fill marker or wrapper in the file",
        !/data-hybrid|\u200B/.test(cutMd), JSON.stringify(cutMd));
      check("T-RULE-15: the cut keeps both neighbours",
        /alpha/.test(cutMd) && /omega/.test(cutMd), JSON.stringify(cutMd));
      check("T-RULE-15: the cut clipboard carries no rule and no visible text",
        cutClip.replace(/[\s\u200B]/g, "") === "", JSON.stringify(cutClip));
      await saveAndExit(page);
      await page.waitForFunction(() => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      check("T-RULE-15: the cut saves the bytes of a deleted rule",
        readNote("notes/rule-keys.md") === "alpha\n\nomega\n",
        JSON.stringify(readNote("notes/rule-keys.md")));
    }

    // --- T-RULE-16: toolbar insert and paste -------------------------
    // AC9. A toolbar or pasted rule is wrapped exactly once, and an
    // authored `---` in the text is written as the user typed it.
    {
      const toolbarNote = "notes/rule-toolbar.md";
      writeNote(toolbarNote, "one\n\ntwo\n");
      await gotoNote(page, toolbarNote);
      await page.waitForSelector("#viewer-content p", { timeout: 15000 });
      await page.click("#edit-toggle");
      await page.waitForFunction(() => window.NB.hybrid.isActive(), null, { timeout: 8000 });
      await page.waitForTimeout(250);
      await caretInBlock(page, "#viewer-content > p", -1);
      await page.waitForTimeout(100);
      await page.click('#edit-bar [data-act="more-menu"]');
      await page.click('#edit-bar button[data-act="hr"]');
      await page.waitForTimeout(250);
      check("T-RULE-16: the edit bar's hr button inserts a wrapped rule",
        (await ruleCount()) === 1 && (await ruleInnerCount()) === 1 &&
        (await page.evaluate(() =>
          document.querySelectorAll("#viewer-content > hr").length)) === 0,
        "rules=" + (await ruleCount()) + " inner=" + (await ruleInnerCount()));
      await saveAndExit(page);
      await page.waitForFunction(() => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      check("T-RULE-16: the toolbar rule saves as the serializer's own marker",
        readNote(toolbarNote) === "one\n\ntwo\n\n* * *\n\n",
        JSON.stringify(readNote(toolbarNote)));
      const toolbarBytes = readNote(toolbarNote);
      await page.click("#edit-toggle");
      await page.waitForFunction(() => window.NB.hybrid.isActive(), null, { timeout: 8000 });
      await page.waitForTimeout(250);
      check("T-RULE-16: the saved rule re-enters hybrid wrapped exactly once",
        (await ruleCount()) === 1 && (await ruleInnerCount()) === 1,
        "rules=" + (await ruleCount()));
      await page.click("#close-edit-btn");
      await page.waitForFunction(() => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      await page.waitForTimeout(200);
      check("T-RULE-16: a no-op exit of the toolbar rule is byte-identical",
        readNote(toolbarNote) === toolbarBytes,
        JSON.stringify(readNote(toolbarNote)));

      // Paste a `---` line into a paragraph. It is text, not a rule: no
      // wrapper appears and the serializer escapes the marker so it
      // reloads as the text the user pasted.
      const pasteNote = "notes/rule-paste.md";
      const pasteBase = "one\n\ntwo\n\n---\n\nomega\n";
      writeNote(pasteNote, pasteBase);
      await gotoNote(page, pasteNote);
      await page.waitForSelector("#viewer-content hr", { state: "attached", timeout: 15000 });
      await page.click("#edit-toggle");
      await page.waitForFunction(() => window.NB.hybrid.isActive(), null, { timeout: 8000 });
      await page.waitForSelector("#viewer-content > .nb-rule", { state: "attached", timeout: 8000 });
      await page.waitForTimeout(250);
      await caretInBlock(page, "#viewer-content > p", 0);
      await page.keyboard.press("End");
      await page.evaluate(() => navigator.clipboard.writeText("\n---\n"));
      await page.waitForTimeout(100);
      await page.keyboard.press("Control+v");
      await page.waitForTimeout(350);
      const pasteShape = await page.evaluate(() =>
        Array.from(document.getElementById("viewer-content").children)
          .map((c) => c.classList.contains("nb-rule") ? "RULE" : c.tagName)
          .join(","));
      check("T-RULE-16: a pasted '---' line makes no rule and adds no wrapper",
        (await ruleCount()) === 1 && pasteShape.indexOf("HR") === -1,
        pasteShape + " rules=" + (await ruleCount()));
      const pasteMd = await ruleMarkdown();
      check("T-RULE-16: the serializer escapes the pasted marker as text",
        /\\---/.test(pasteMd), JSON.stringify(pasteMd.slice(0, 40)));
      await saveAndExit(page);
      await page.waitForFunction(() => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      check("T-RULE-16: the pasted line saves the marker the user pasted",
        /^one\n\n\\---\n\n/.test(readNote(pasteNote)) &&
        readNote(pasteNote).indexOf("---\n\nomega\n") !== -1,
        JSON.stringify(readNote(pasteNote)));
      const pasteBytes = readNote(pasteNote);
      await page.click("#edit-toggle");
      await page.waitForFunction(() => window.NB.hybrid.isActive(), null, { timeout: 8000 });
      await page.waitForTimeout(250);
      await page.click("#close-edit-btn");
      await page.waitForFunction(() => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      await page.waitForTimeout(200);
      check("T-RULE-16: a no-op exit after the paste is byte-identical",
        readNote(pasteNote) === pasteBytes, JSON.stringify(readNote(pasteNote)));
    }

    // --- T-RULE-17: undo, autosave, tab switch, external, draft ------
    // AC10. None of these leaves a wrapper in the file or a stale caret.
    {
      // Undo restores the rule exactly once, wrapped, with its inner <hr>.
      const g = await openRuleKeys("alpha\n\n---\n\nomega\n");
      await page.mouse.click(g.left + 4, g.y);
      await page.waitForTimeout(120);
      await page.keyboard.press("Delete");
      await page.waitForTimeout(250);
      await page.keyboard.press("Control+z");
      await page.waitForTimeout(300);
      check("T-RULE-17: undo restores exactly one wrapper holding one <hr>",
        (await ruleCount()) === 1 && (await ruleInnerCount()) === 1,
        "rules=" + (await ruleCount()) + " inner=" + (await ruleInnerCount()));
      check("T-RULE-17: undo restores the exact bytes of the rule",
        (await ruleMarkdown()) === "alpha\n\n---\n\nomega\n",
        JSON.stringify(await ruleMarkdown()));
      await leaveHybrid();

      // Autosave: let the idle timer write the edit.
      const autoNote = "notes/rule-autosave.md";
      const autoBase = "alpha\n\n---\n\nomega\n";
      writeNote(autoNote, autoBase);
      await gotoNote(page, autoNote);
      await page.waitForSelector("#viewer-content hr", { state: "attached", timeout: 15000 });
      await page.evaluate(() => {
        window.NB.app.setAutosave(true);
        window.NB.app.setAutosaveDelay(1);
      });
      await page.click("#edit-toggle");
      await page.waitForFunction(() => window.NB.hybrid.isActive(), null, { timeout: 8000 });
      await page.waitForSelector("#viewer-content > .nb-rule", { state: "attached", timeout: 8000 });
      await page.waitForTimeout(450);
      await caretInBlock(page, "#viewer-content > p", -1);
      await page.keyboard.press("End");
      await page.keyboard.type(" More.");
      await page.waitForFunction(() => !window.NB.hybrid.isDirty(), null, { timeout: 15000 });
      await page.waitForTimeout(250);
      check("T-RULE-17: autosave writes the edit and keeps one rule",
        readNote(autoNote) === "alpha\n\n---\n\nomega More.\n",
        JSON.stringify(readNote(autoNote)));
      check("T-RULE-17: autosave leaves no wrapper bytes and one wrapper in the DOM",
        !/data-hybrid|nb-rule/.test(readNote(autoNote)) &&
        (await ruleCount()) === 1, "rules=" + (await ruleCount()));
      await page.evaluate(() => window.NB.app.setAutosaveDelay(5));

      // Tab switch away and back, autosave on: the switch commits. The
      // tab strip is full by now (every earlier case leaves its note
      // open), so make room for one clean tab first.
      const otherNote = "notes/rule-other.md";
      writeNote(otherNote, "# Other\n");
      const makeTabRoom = async () => {
        await page.evaluate(() => {
          const active = window.NB.tabs.getActive();
          window.NB.tabs.getOpen().forEach((p) => {
            if (p !== active) window.NB.tabs.close(p, { force: true });
          });
        });
        await page.waitForTimeout(150);
      };
      await makeTabRoom();
      await caretInBlock(page, "#viewer-content > p", -1);
      await page.keyboard.press("End");
      await page.keyboard.type(" Switched.");
      await page.waitForTimeout(150);
      await page.evaluate((p) => window.NB.tabs.open(p), otherNote);
      await page.waitForFunction((p) => window.NB.tabs.getActive() === p, otherNote,
        { timeout: 8000 });
      await page.waitForTimeout(250);
      await page.evaluate((p) => window.NB.tabs.activate(p), autoNote);
      await page.waitForFunction((p) => window.NB.tabs.getActive() === p, autoNote,
        { timeout: 8000 });
      await page.waitForTimeout(300);
      check("T-RULE-17: the tab switch saved the edit as one rule",
        readNote(autoNote) === "alpha\n\n---\n\nomega More. Switched.\n",
        JSON.stringify(readNote(autoNote)));
      await page.click("#edit-toggle");
      await page.waitForFunction(() => window.NB.hybrid.isActive(), null, { timeout: 8000 });
      await page.waitForSelector("#viewer-content > .nb-rule", { state: "attached", timeout: 8000 });
      check("T-RULE-17: coming back re-wraps the rule exactly once",
        (await ruleCount()) === 1 && (await ruleInnerCount()) === 1,
        "rules=" + (await ruleCount()));
      await leaveHybrid();

      // External file change while hybrid is active and clean.
      const extNote = "notes/rule-external.md";
      writeNote(extNote, "alpha\n\n---\n\nomega\n");
      await gotoNote(page, extNote);
      await page.waitForSelector("#viewer-content hr", { state: "attached", timeout: 15000 });
      await page.click("#edit-toggle");
      await page.waitForFunction(() => window.NB.hybrid.isActive(), null, { timeout: 8000 });
      await page.waitForSelector("#viewer-content > .nb-rule", { state: "attached", timeout: 8000 });
      await page.waitForTimeout(300);
      const external = "alpha\n\n---\n\nomega changed on disk\n";
      writeNote(extNote, external);
      await page.evaluate((p) => window.NB.evt.emit("file:external-change", { path: p }),
        extNote);
      await page.waitForTimeout(350);
      check("T-RULE-17: the external change leaves one wrapper, not a stale pair",
        (await ruleCount()) === 1 && (await ruleInnerCount()) === 1,
        "rules=" + (await ruleCount()) + " inner=" + (await ruleInnerCount()));
      await leaveHybrid();
      check("T-RULE-17: after exit no wrapper is left in the rendered note",
        (await page.evaluate(() =>
          document.querySelectorAll("#viewer-content > .nb-rule").length)) === 0 &&
        (await page.evaluate(() =>
          document.querySelectorAll("#viewer-content > hr").length)) === 1,
        "wrappers=" + (await page.evaluate(() =>
          document.querySelectorAll("#viewer-content > .nb-rule").length)));
      check("T-RULE-17: the external change is what the file holds",
        readNote(extNote) === external, JSON.stringify(readNote(extNote)));

      // Draft restore with autosave off: switch away, come back, recover.
      const draftNote = "notes/rule-draft.md";
      const draftBase = "alpha\n\n---\n\nomega\n";
      writeNote(draftNote, draftBase);
      await gotoNote(page, draftNote);
      await page.waitForSelector("#viewer-content hr", { state: "attached", timeout: 15000 });
      await page.evaluate(() => window.NB.app.setAutosave(false));
      await page.click("#edit-toggle");
      await page.waitForFunction(() => window.NB.hybrid.isActive(), null, { timeout: 8000 });
      await page.waitForSelector("#viewer-content > .nb-rule", { state: "attached", timeout: 8000 });
      await page.waitForTimeout(300);
      await caretInBlock(page, "#viewer-content > p", -1);
      await page.keyboard.press("End");
      await page.keyboard.type(" Drafted.");
      await page.waitForTimeout(200);
      await makeTabRoom();
      await page.evaluate((p) => window.NB.tabs.open(p), otherNote);
      await page.waitForFunction((p) => window.NB.tabs.getActive() === p, otherNote,
        { timeout: 8000 });
      await page.waitForTimeout(250);
      check("T-RULE-17: the hybrid buffer is kept as a draft",
        await page.evaluate((p) => !!window.NB.viewer.getDraft(p), draftNote));
      await page.evaluate((p) => window.NB.tabs.activate(p), draftNote);
      await page.waitForFunction((p) => window.NB.tabs.getActive() === p, draftNote,
        { timeout: 8000 });
      await page.waitForTimeout(250);
      await page.click("#draft-recover");
      await page.waitForFunction(() => window.NB.hybrid.isActive(), null, { timeout: 8000 });
      await page.waitForSelector("#viewer-content > .nb-rule", { state: "attached", timeout: 8000 });
      check("T-RULE-17: the recovered draft rebuilds exactly one wrapper",
        (await ruleCount()) === 1 && (await ruleInnerCount()) === 1,
        "rules=" + (await ruleCount()) + " inner=" + (await ruleInnerCount()));
      await saveAndExit(page);
      await page.waitForFunction(() => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      check("T-RULE-17: the recovered draft saves the rule once and the edit",
        readNote(draftNote) === "alpha\n\n---\n\nomega Drafted.\n",
        JSON.stringify(readNote(draftNote)));
      // persistConfig debounces 250 ms; the next case navigates at once, so
      // wait for the write to land or the whole suite runs with autosave off.
      await page.evaluate(() => window.NB.app.setAutosave(true));
      await page.waitForTimeout(400);
    }

    // --- "# " typed at a rule's fresh line makes the <h1> ---------------
    // Reported defect: clicking below a top-level rule parks the caret at
    // the rule's edge, and the first keystroke opens a fresh line there.
    // Typing "# " converted that line to an empty <h1>; the next character
    // was still read as a rule-edge keystroke and opened ANOTHER line
    // above it, so the typed title landed in a stray paragraph with an
    // empty heading below. The fresh line's marker now follows the block
    // transform (keepCaretMarker), so one line stays one line.
    writeNote("notes/rule-heading.md", "first paragraph\n\n---\n");
    await gotoNote(page, "notes/rule-heading.md");
    await page.waitForSelector("#viewer-content > hr", { state: "attached", timeout: 15000 });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    await page.waitForSelector("#viewer-content > .nb-rule", { state: "attached", timeout: 8000 });
    {
      const hrBox = await page.evaluate(() => {
        const b = document.querySelector("#viewer-content > .nb-rule").getBoundingClientRect();
        return { x: b.right - 4, y: b.top + b.height / 2 };
      });
      await page.mouse.click(hrBox.x, hrBox.y);
      await page.waitForTimeout(150);
      // A typing delay lets the deferred live rule fire between keys, the
      // pace a person types at (the matrix rows use the same discipline).
      await page.keyboard.type("# Title", { delay: 20 });
      await page.waitForTimeout(250);
      const shape = await page.evaluate(() =>
        Array.from(document.getElementById("viewer-content").children)
          .map((c) => c.classList.contains("nb-rule") ? "RULE" : c.tagName)
          .join(","));
      check("real browser hr: '# ' at ---| makes one <h1>, no extra line",
        shape === "P,RULE,H1", shape);
      const headingText = await page.evaluate(() => {
        const h = document.querySelector("#viewer-content > h1");
        return h ? h.textContent : null;
      });
      check("real browser hr: the typed title lands in the <h1>",
        headingText === "Title", JSON.stringify(headingText));
      await saveAndExit(page);
      await page.waitForFunction(
        () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      const savedHeading = readNote("notes/rule-heading.md");
      check("real browser hr: the saved note is the rule then '# Title'",
        savedHeading === "first paragraph\n\n---\n\n# Title\n\n",
        JSON.stringify(savedHeading));
    }

    check("real browser: no uncaught page errors after rule selection",
      pageErrors.length === 0, pageErrors.join(" | "));

    // --- arrow-key caret navigation inside a table ------------------
    // The reported defect: a contentEditable caret engine traverses a
    // table's cells in DOM order for VERTICAL movement, so ArrowDown from
    // a body cell lands in the next cell to the RIGHT (same as
    // ArrowRight) and ArrowUp in the previous cell. hybrid.js moves the
    // caret to the spatially adjacent cell instead. Horizontal movement
    // is claimed only at the cell's text edge, so moving within the
    // cell's own text stays native. jsdom has no layout or selection
    // engine, so this is real-browser only.
    writeNote("notes/table-nav.md",
      "before\n\n| A | B | C |\n| --- | --- | --- |\n" +
      "| a1 | b1 | c1 |\n| a2 | b2 | c2 |\n\nafter\n");
    await gotoNote(page, "notes/table-nav.md");
    await page.waitForSelector("#viewer-content table", { timeout: 15000 });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    {
      // Caret location as {row, col} relative to the table, or null when
      // the caret left the table.
      const where = () => page.evaluate(() => {
        const sel = window.getSelection();
        if (!sel || !sel.rangeCount) return null;
        let n = sel.getRangeAt(0).startContainer;
        if (n.nodeType === 3) n = n.parentElement;
        const cell = n && n.closest ? n.closest("td,th") : null;
        if (!cell) return null;
        const table = cell.closest("table");
        const row = cell.parentElement;
        return { row: Array.from(table.rows).indexOf(row), col: cell.cellIndex };
      });
      // Place the caret at the START of a cell, or at its END when
      // `atEnd` is set (needed to cross a cell boundary horizontally).
      const put = (ri, ci, atEnd) => page.evaluate(({ ri, ci, atEnd }) => {
        const cell = document.querySelector("#viewer-content table")
          .rows[ri].cells[ci];
        cell.focus();
        const r = document.createRange();
        r.selectNodeContents(cell);
        r.collapse(!atEnd);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
      }, { ri, ci, atEnd });

      // ArrowRight at the cell's end: next cell in the SAME row.
      await put(1, 0, true);
      await page.keyboard.press("ArrowRight");
      const afterRight = await where();
      check("real browser table-nav: ArrowRight at cell end -> next cell, same row",
        afterRight && afterRight.row === 1 && afterRight.col === 1,
        JSON.stringify(afterRight));

      // ArrowDown: the NEXT ROW, same column -- the reported defect was
      // that this moved right instead. Start mid-cell to prove the claim
      // does not depend on the caret being at an edge.
      await put(1, 1, false);
      await page.keyboard.press("ArrowDown");
      const afterDown = await where();
      check("real browser table-nav: ArrowDown -> next row, SAME column",
        afterDown && afterDown.row === 2 && afterDown.col === 1,
        JSON.stringify(afterDown));

      // ArrowUp: the previous row, same column.
      await put(2, 1, false);
      await page.keyboard.press("ArrowUp");
      const afterUp = await where();
      check("real browser table-nav: ArrowUp -> previous row, SAME column",
        afterUp && afterUp.row === 1 && afterUp.col === 1,
        JSON.stringify(afterUp));

      // ArrowLeft at the cell's start: previous cell in the SAME row.
      await put(1, 2, false);
      await page.keyboard.press("ArrowLeft");
      const afterLeft = await where();
      check("real browser table-nav: ArrowLeft at cell start -> previous cell, same row",
        afterLeft && afterLeft.row === 1 && afterLeft.col === 1,
        JSON.stringify(afterLeft));

      // In-cell text movement is NOT stolen: with the caret in the middle
      // of a cell's text, ArrowLeft/ArrowRight move one character inside
      // the cell (same cell, different offset), not to the neighbour.
      const offset = () => page.evaluate(() => {
        const sel = window.getSelection();
        return sel && sel.rangeCount ? sel.getRangeAt(0).startOffset : -1;
      });
      await put(1, 1, false);              // start of "b1"
      await page.keyboard.press("ArrowRight");
      const inCell = await where();
      check("real browser table-nav: ArrowRight inside cell text stays in the cell",
        inCell && inCell.row === 1 && inCell.col === 1 && (await offset()) === 1,
        JSON.stringify(inCell) + " off=" + (await offset()));

      // ArrowRight at the table's last column is not claimed (there is no
      // cell to the right); the native engine takes over and the caret
      // leaves the table rather than being trapped in the cell.
      await put(1, 2, true);
      await page.keyboard.press("ArrowRight");
      const atRightEdge = await where();
      check("real browser table-nav: ArrowRight at the last column is left to the browser",
        atRightEdge === null ||
          (atRightEdge.row === 1 && atRightEdge.col === 2),
        JSON.stringify(atRightEdge));

      // ArrowUp at the top row leaves the table (the header is the top
      // row; above it is a caret-holding paragraph).
      await put(0, 1, false);
      await page.keyboard.press("ArrowUp");
      const above = await where();
      check("real browser table-nav: ArrowUp from the header leaves the table",
        above === null, JSON.stringify(above));

      // Preview parity first: navigation alone never writes the note (the
      // DOM mutation in the multi-line check below must not be pending
      // when this is asserted).
      await page.click("#close-edit-btn");
      await page.waitForFunction(
        () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      const untouched = readNote("notes/table-nav.md");
      check("real browser table-nav: navigation alone never writes the note",
        untouched ===
          "before\n\n| A | B | C |\n| --- | --- | --- |\n" +
          "| a1 | b1 | c1 |\n| a2 | b2 | c2 |\n\nafter\n",
        JSON.stringify(untouched));

      // A MULTI-LINE cell must still move line-by-line: from the first
      // line ArrowDown goes to the cell's second line (same cell), not to
      // the next row. Only from the cell's LAST line does it cross. The
      // mutation below is deliberate and local to this fresh hybrid session.
      await page.click("#edit-toggle");
      await page.waitForFunction(
        () => document.getElementById("viewer-content")
          .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
      const lineTop = () => page.evaluate(() => {
        const sel = window.getSelection();
        return sel && sel.rangeCount
          ? Math.round(sel.getRangeAt(0).getBoundingClientRect().top) : -1;
      });
      const putLineFirst = () => page.evaluate(() => {
        const cell = document.querySelector("#viewer-content table").rows[1].cells[1];
        cell.focus();
        const r = document.createRange();
        r.setStart(cell.firstChild, 0);
        r.collapse(true);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
      });

      // The seeded note's cells are single-line; inject a <br> to make
      // cell (1,1) multi-line, matching what Shift+Enter produces.
      await page.evaluate(() => {
        const cell = document.querySelector("#viewer-content table").rows[1].cells[1];
        cell.appendChild(document.createElement("br"));
        cell.appendChild(document.createTextNode("b1b"));
      });
      await putLineFirst();
      const lineA = await lineTop();
      await page.keyboard.press("ArrowDown");
      const lineB = await lineTop();
      const stillCell = await where();
      check("real browser table-nav: ArrowDown inside a multi-line cell moves a line",
        lineB > lineA && stillCell && stillCell.row === 1 && stillCell.col === 1,
        JSON.stringify(stillCell) + " lines " + lineA + "->" + lineB);
      await closeEditBar(page, "discard", "real browser table-nav");
    }

    check("real browser: no uncaught page errors after table navigation",
      pageErrors.length === 0, pageErrors.join(" | "));

    // --- brand-new empty note: the first "# " becomes an <h1> ---------
    // Reported defect: in a brand-new (empty) note the first characters
    // live as a bare text node directly under #viewer-content (there is
    // no <p> to type into). The block-rule guard refused any root caret
    // whose container had a firstChild, so "# " stayed literal and saved
    // as an escaped "\# " instead of becoming a heading. This is the real
    // editing engine writing native markup, so it cannot run in jsdom.
    writeNote("notes/newnote.md", "");
    await gotoNote(page, "notes/newnote.md");
    await page.waitForFunction(
      () => { const b = document.getElementById("edit-toggle"); return b && !b.hidden; },
      null, { timeout: 15000 });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    // The app focuses #viewer-content on enter; type straight into it the
    // way a user starting a new note would.
    await page.keyboard.type("#");
    await page.keyboard.type(" ");
    await page.waitForTimeout(200);
    {
      const madeHeading = await page.evaluate(
        () => !!document.querySelector("#viewer-content h1"));
      check("real browser new note: '# ' typed into the empty note becomes an <h1>",
        madeHeading,
        "html=" + (await page.evaluate(
          () => document.getElementById("viewer-content").innerHTML)));
      await page.keyboard.type("Title");
      await saveAndExit(page);
      await page.waitForFunction(
        () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      const nn = readNote("notes/newnote.md");
      check("real browser new note: the saved note is '# Title'",
        nn.indexOf("# Title") !== -1 && nn.indexOf("\\#") === -1,
        JSON.stringify(nn));
      check("real browser new note: no HTML tag reached the file",
        !/<\/?[a-zA-Z][^>]*>/.test(nn), JSON.stringify(nn));
    }

    check("real browser: no uncaught page errors after new-note case",
      pageErrors.length === 0, pageErrors.join(" | "));

    // --- task lists: checkbox toggle + edit-bar Task button -----------
    // The rendered checkbox must be interactive in hybrid mode (marked
    // emits it disabled), and the edit-bar Task button must build and
    // remove the task shape. The click and the CSS below only exist with
    // a real editing engine and a real stylesheet, so this is real-browser
    // only. The checkbox round-trip is asserted against the file bytes.
    {
      const TASK_SRC = "- [ ] task\n";
      writeNote("notes/tasktoggle.md", TASK_SRC);
      await gotoNote(page, "notes/tasktoggle.md");
      await page.waitForSelector("#viewer-content li", { timeout: 15000 });

      // Rendered (preview) state: marked emits a bare <li> with the
      // checkbox as a direct child; style.css suppresses the bullet.
      const renderState = await page.evaluate(() => {
        const li = document.querySelector("#viewer-content li");
        const cb = li && li.querySelector('input[type="checkbox"]');
        return {
          cbDirect: !!(cb && cb.parentElement === li),
          disabled: cb ? cb.disabled : null,
          listStyle: li ? getComputedStyle(li).listStyleType : null,
        };
      });
      check("real browser task: the rendered checkbox is a direct <li> child",
        renderState.cbDirect, JSON.stringify(renderState));
      check("real browser task: the rendered bullet is suppressed (list-style none)",
        renderState.listStyle === "none", JSON.stringify(renderState));

      await page.click("#edit-toggle");
      await page.waitForFunction(
        () => document.getElementById("viewer-content")
          .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
      const startChecked = await page.evaluate(
        () => document.querySelector('#viewer-content input[type="checkbox"]').checked);
      check("real browser task: checkbox starts unchecked", startChecked === false,
        "checked=" + startChecked);

      // Two real clicks flip the native `checked` both ways; jsdom cannot
      // run the checkbox's own toggle.
      await page.click('#viewer-content input[type="checkbox"]');
      await page.waitForTimeout(80);
      const afterFirst = await page.evaluate(
        () => document.querySelector('#viewer-content input[type="checkbox"]').checked);
      check("real browser task: first checkbox click checks it",
        afterFirst === true, "checked=" + afterFirst);
      await page.click('#viewer-content input[type="checkbox"]');
      await page.waitForTimeout(80);
      const afterSecond = await page.evaluate(
        () => document.querySelector('#viewer-content input[type="checkbox"]').checked);
      check("real browser task: a second checkbox click unchecks it",
        afterSecond === false, "checked=" + afterSecond);

      // One more click leaves it checked, then Save then exit must write [x].
      await page.click('#viewer-content input[type="checkbox"]');
      await page.waitForTimeout(80);
      await saveAndExit(page);
      await page.waitForFunction(
        () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      const savedChecked = readNote("notes/tasktoggle.md");
      check("real browser task: a checked checkbox saves as '[x]'",
        savedChecked.indexOf("[x]") !== -1 &&
        savedChecked.indexOf("[ ]") === -1 && savedChecked.indexOf("task") !== -1,
        JSON.stringify(savedChecked));
      check("real browser task: no HTML tag reached the file",
        !/<\/?[a-zA-Z][^>]*>/.test(savedChecked), JSON.stringify(savedChecked));

      // Re-enter: the checkbox renders checked from the saved [x]; one
      // click unchecks it and one Save then exit must write [ ] back.
      await page.click("#edit-toggle");
      await page.waitForFunction(
        () => document.getElementById("viewer-content")
          .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
      const rechecked = await page.evaluate(
        () => document.querySelector('#viewer-content input[type="checkbox"]').checked);
      check("real browser task: the re-rendered checkbox is checked",
        rechecked === true, "checked=" + rechecked);
      await page.click('#viewer-content input[type="checkbox"]');
      await page.waitForTimeout(80);
      await saveAndExit(page);
      await page.waitForFunction(
        () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      const savedUnchecked = readNote("notes/tasktoggle.md");
      check("real browser task: an unchecked checkbox saves as '[ ]'",
        savedUnchecked.indexOf("[ ]") !== -1 &&
        savedUnchecked.indexOf("[x]") === -1,
        JSON.stringify(savedUnchecked));
    }

    // Enter before the first character of a checkbox item -- the caret a
    // click just right of the box leaves -- opens the new task item ABOVE
    // and leaves the caret at the start of the original text, now the
    // second item. A real pointer click in the gap after the checkbox is
    // used, then a real Enter and typed text; the saved bytes prove the
    // text landed second, below the blank.
    {
      writeNote("notes/taskstartenter.md", "- [ ] first\n- [ ] second\n");
      await gotoNote(page, "notes/taskstartenter.md");
      await page.waitForSelector("#viewer-content li", { timeout: 15000 });
      await page.click("#edit-toggle");
      await page.waitForFunction(
        () => document.getElementById("viewer-content")
          .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
      const gap = await page.evaluate(() => {
        const cb = document.querySelector('#viewer-content li input[type="checkbox"]');
        const r = cb.getBoundingClientRect();
        return { x: r.right + 3, y: r.top + r.height / 2 };
      });
      await page.mouse.click(gap.x, gap.y);
      await page.waitForTimeout(50);
      await page.keyboard.press("Enter");
      {
        const state = await page.evaluate(() => {
          const lis = document.querySelectorAll("#viewer-content li");
          const sel = window.getSelection();
          return {
            count: lis.length,
            firstBlank: lis[0] && lis[0].textContent.replace(/\u200B/g, "").trim() === "",
            firstHasBox: !!(lis[0] && lis[0].querySelector('input[type="checkbox"]')),
            caretInSecond: !!sel.anchorNode && !!lis[1] && lis[1].contains(sel.anchorNode),
            caretAtTextStart: sel.anchorNode && sel.anchorNode.nodeType === 3 &&
              sel.anchorOffset === 0,
          };
        });
        check("real browser task: Enter at the item's start keeps the caret with the text below",
          state.count === 3 && state.firstBlank && state.firstHasBox &&
          state.caretInSecond && state.caretAtTextStart,
          JSON.stringify(state));
      }
      await page.keyboard.type("added");
      await saveAndExit(page);
      await page.waitForFunction(
        () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      const lines = readNote("notes/taskstartenter.md").trimEnd().split("\n");
      check("real browser task: Enter at the first character opens an item above",
        lines.length === 3 && lines[0].trimEnd() === "- [ ]" &&
        /^- \[ \] addedfirst$/.test(lines[1]) && /^- \[ \] second$/.test(lines[2]),
        JSON.stringify(lines));
    }

    // A caret parked on the <li> element itself, before the checkbox, is
    // still the item start. The probe cannot span that boundary (it would
    // be built backwards), so the guard must treat it as the start rather
    // than let the native Enter insert below.
    {
      writeNote("notes/taskstartedge.md", "- [ ] first\n- [ ] second\n");
      await gotoNote(page, "notes/taskstartedge.md");
      await page.waitForSelector("#viewer-content li", { timeout: 15000 });
      await page.click("#edit-toggle");
      await page.waitForFunction(
        () => document.getElementById("viewer-content")
          .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
      await page.evaluate(() => {
        const li = document.querySelector("#viewer-content li");
        li.focus();
        const r = document.createRange();
        r.setStart(li, 0);
        r.collapse(true);
        const s = window.getSelection();
        s.removeAllRanges(); s.addRange(r);
      });
      await page.keyboard.press("Enter");
      await page.waitForTimeout(100);
      const edge = await page.evaluate(() => {
        const lis = document.querySelectorAll("#viewer-content li");
        const sel = window.getSelection();
        return {
          count: lis.length,
          firstBlank: lis[0] && lis[0].textContent.replace(/\u200B/g, "").trim() === "",
          caretInSecond: !!sel.anchorNode && !!lis[1] && lis[1].contains(sel.anchorNode),
          caretIsText: !!sel.anchorNode && sel.anchorNode.nodeType === 3,
        };
      });
      check("real browser task: a caret on the <li> before the checkbox still opens above",
        edge.count === 3 && edge.firstBlank && edge.caretInSecond && edge.caretIsText,
        JSON.stringify(edge));
      await saveAndExit(page);
      await page.waitForFunction(
        () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      const edgeLines = readNote("notes/taskstartedge.md").trimEnd().split("\n");
      check("real browser task: the element-boundary start saves an item above",
        edgeLines.length === 3 && edgeLines[0].trimEnd() === "- [ ]" &&
        /^- \[ \] first$/.test(edgeLines[1]) && /^- \[ \] second$/.test(edgeLines[2]),
        JSON.stringify(edgeLines));
    }

    // Enter MID-TEXT in a task item splits it into two task items: the text
    // before the caret stays, the text after it moves down into a new item
    // with its own checkbox, and the caret continues right of that box.
    {
      writeNote("notes/taskmidsplit.md", "- [ ] hello\n- [ ] second\n");
      await gotoNote(page, "notes/taskmidsplit.md");
      await page.waitForSelector("#viewer-content li", { timeout: 15000 });
      await page.click("#edit-toggle");
      await page.waitForFunction(
        () => document.getElementById("viewer-content")
          .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
      await page.evaluate(() => {
        const vc = document.getElementById("viewer-content");
        vc.focus();
        const li = vc.querySelector("li");
        const r = document.createRange();
        r.setStart(li.lastChild, 2);
        r.collapse(true);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
      });
      await page.keyboard.press("Enter");
      await page.waitForTimeout(200);
      await page.keyboard.type("X");
      await saveAndExit(page);
      await page.waitForFunction(
        () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      const lines = readNote("notes/taskmidsplit.md").trimEnd().split("\n");
      check("real browser task: Enter mid-item splits it into two task items",
        lines.length === 3 && /^- \[ \] he$/.test(lines[0]) &&
        /^- \[ \] Xllo$/.test(lines[1]) && /^- \[ \] second$/.test(lines[2]),
        JSON.stringify(lines));
    }

    // The edit-bar Task button: first press builds the task item, a
    // second press removes it (the toolbar toggle contract).
    writeNote("notes/taskbutton.md", "hello\n");
    await gotoNote(page, "notes/taskbutton.md");
    await page.waitForSelector("#viewer-content p", { timeout: 15000 });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    await caretInBlock(page, "#viewer-content p", 0);
    await page.click('#edit-bar [data-act="task"]');
    await page.waitForTimeout(80);
    {
      const made = await page.evaluate(() => {
        const li = document.querySelector("#viewer-content li.task-list-item");
        const cb = li && li.querySelector('input[type="checkbox"]');
        return { li: !!li, cbDirect: !!(cb && cb.parentElement === li) };
      });
      check("real browser task button: a press builds a task item",
        made.li && made.cbDirect, JSON.stringify(made));
    }
    await page.click('#edit-bar [data-act="task"]');
    await page.waitForTimeout(80);
    {
      // The second press returns the item to a plain PARAGRAPH, not a
      // bullet: source mode's Task button strips the whole "- [ ] "
      // marker, so the WYSIWYG toggle must end outside the list too.
      const gone = await page.evaluate(() => {
        const vc = document.getElementById("viewer-content");
        const p = vc.querySelector("p");
        return {
          ul: vc.querySelectorAll("ul").length,
          p: !!p && !p.closest("li"),
          text: p && p.textContent,
          task: vc.querySelectorAll("li.task-list-item").length,
          cb: vc.querySelectorAll('input[type="checkbox"]').length,
        };
      });
      check("real browser task button: a second press returns the item to a paragraph",
        gone.ul === 0 && gone.p && gone.text === "hello" &&
        gone.task === 0 && gone.cb === 0, JSON.stringify(gone));
    }
    await closeEditBar(page, "discard", "real browser task button");
    check("real browser task button: no uncaught page errors",
      pageErrors.length === 0, pageErrors.join(" | "));

    // --- reselectBlock: the selection survives a block transform ------
    // wrapBlock/toggleList replace the selected node; without re-anchoring,
    // the live range collapses to the editor root and a second toggle
    // resolves to nothing. A real browser selection is the only way to
    // observe this.
    writeNote("notes/reselect.md", "alpha\n\nbeta\n");
    await gotoNote(page, "notes/reselect.md");
    await page.waitForSelector("#viewer-content p", { timeout: 15000 });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });

    const selectParagraph = (index) => page.evaluate((i) => {
      const p = document.querySelectorAll("#viewer-content p")[i];
      const r = document.createRange();
      r.selectNodeContents(p);
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
    }, index);

    await selectParagraph(0);
    await page.click('#edit-bar [data-act="heading-menu"]');
    await page.click('#edit-bar [data-act="h1"]');
    await page.waitForTimeout(80);
    {
      const s = await page.evaluate(() => {
        const sel = window.getSelection();
        const made = document.querySelector("#viewer-content h1");
        return {
          collapsed: sel.isCollapsed,
          inside: !!(made && sel.rangeCount && made.contains(sel.anchorNode)),
          h1: !!made,
        };
      });
      check("real browser reselect: selection stays inside the new h1",
        s.h1 && s.collapsed === false && s.inside === true, JSON.stringify(s));
    }
    await selectParagraph(0);
    await page.click('#edit-bar [data-act="ul"]');
    await page.waitForTimeout(80);
    {
      const s = await page.evaluate(() => {
        const sel = window.getSelection();
        const made = document.querySelector("#viewer-content ul");
        return {
          collapsed: sel.isCollapsed,
          inside: !!(made && sel.rangeCount && made.contains(sel.anchorNode)),
          ul: !!made,
        };
      });
      check("real browser reselect: selection stays inside the new ul",
        s.ul && s.collapsed === false && s.inside === true, JSON.stringify(s));
    }
    await closeEditBar(page, "discard", "real browser reselect");
    check("real browser reselect: no uncaught page errors",
      pageErrors.length === 0, pageErrors.join(" | "));

    // --- task <-> bullet toggle: the leading text must stay "- " -------
    // The user's report: toggling a list item between a checkbox and a
    // plain bullet must not shift the item's text. The rendered marker
    // (bullet) and the checkbox must occupy the same column, so the text
    // after it stays at the same x. The fixture mixes a plain bullet, a
    // task, and an ordered item, then toggles the task on/off and compares
    // the text's left edge against the plain bullet's.
    writeNote("notes/togglegeom.md",
      "- plain a\n- [ ] task b\n- plain c\n\n1. one\n2. two\n");
    await gotoNote(page, "notes/togglegeom.md");
    await page.waitForSelector("#viewer-content li", { timeout: 15000 });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    await page.waitForTimeout(80);

    // The text left edge of a list item's first rendered text node.
    const textLeftX = (pageRef, contains) => pageRef.evaluate((needle) => {
      const li = Array.from(document.querySelectorAll("#viewer-content li"))
        .find((l) => l.textContent.replace(/\u200B/g, "").includes(needle));
      if (!li) return null;
      const walker = document.createTreeWalker(li, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = walker.nextNode())) {
        if (n.nodeValue.replace(/\u200B/g, "").trim()) {
          const r = document.createRange();
          r.selectNodeContents(n);
          return r.getBoundingClientRect().x;
        }
      }
      return null;
    }, contains);

    const plainX = await textLeftX(page, "plain a");
    const taskX = await textLeftX(page, "task b");
    check("real browser task geom: plain bullet and task text align",
      plainX !== null && taskX !== null && Math.abs(plainX - taskX) < 1.5,
      "plain=" + plainX + " task=" + taskX);

    // The leading glyph (bullet vs checkbox) must occupy the same column.
    // A bullet is drawn centred ~0.8em left of the text; the checkbox
    // must be centred on the same point, or the marker jumps sideways on
    // every toggle. Measure the checkbox's box centre and compare it to a
    // plain item's marker centre, which is the text left edge minus the
    // bullet's offset from it.
    const centerDelta = await page.evaluate(() => {
      const lis = Array.from(document.querySelectorAll("#viewer-content li"));
      const plain = lis.find((l) => l.textContent.replace(/\u200B/g, "").includes("plain a"));
      const task = lis.find((l) => l.textContent.replace(/\u200B/g, "").includes("task b"));
      const cb = task.querySelector(':scope > input, :scope > p > input');
      if (!plain || !cb) return null;
      const textX = (el) => {
        const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let n;
        while ((n = w.nextNode())) {
          if (n.nodeValue.replace(/\u200B/g, "").trim()) {
            const r = document.createRange();
            r.selectNodeContents(n);
            return r.getBoundingClientRect().x;
          }
        }
        return null;
      };
      const cbBox = cb.getBoundingClientRect();
      return {
        cbCenter: (cbBox.x + cbBox.right) / 2,
        plainTextX: textX(plain),
        fontPx: parseFloat(getComputedStyle(plain).fontSize),
      };
    });
    // A `disc` bullet is drawn with its centre ~0.86em left of the text
    // edge. The checkbox must be centred on that same point, or the
    // leading glyph jumps when toggling. Measured in em so the assertion
    // survives the app's font-size scale.
    const bulletOffsetEm = centerDelta
      ? (centerDelta.plainTextX - centerDelta.cbCenter) / centerDelta.fontPx
      : null;
    check("real browser task geom: the checkbox is centred on the bullet column",
      bulletOffsetEm !== null && bulletOffsetEm > 0.7 && bulletOffsetEm < 1.0,
      "offsetEm=" + bulletOffsetEm);

    // Toggle the task off, then on. The off state is a plain paragraph
    // (the list is ended), matching source mode; toggling back on
    // restores the task item with its text at the same x.
    const caretOnTask = () => page.evaluate(() => {
      const li = Array.from(document.querySelectorAll("#viewer-content li"))
        .find((l) => l.textContent.replace(/\u200B/g, "").includes("task b"));
      const r = document.createRange();
      r.selectNodeContents(li);
      r.collapse(false);
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
    });
    const textAfter = async () => page.evaluate((needle) => {
      const li = Array.from(document.querySelectorAll("#viewer-content li"))
        .find((l) => l.textContent.replace(/\u200B/g, "").includes(needle));
      if (!li) return null;
      const walker = document.createTreeWalker(li, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = walker.nextNode())) {
        if (n.nodeValue.replace(/\u200B/g, "").trim()) {
          const r = document.createRange();
          r.selectNodeContents(n);
          return r.getBoundingClientRect().x;
        }
      }
      return null;
    }, "task b");

    await caretOnTask();
    await page.click('#edit-bar [data-act="task"]');
    await page.waitForTimeout(80);
    {
      // The item leaves the list as a plain paragraph. It sits mid-list,
      // so the list splits around it and the neighbours keep their text.
      const offShape = await page.evaluate(() => {
        const vc = document.getElementById("viewer-content");
        const p = Array.from(vc.querySelectorAll("p"))
          .find((el) => el.textContent.includes("task b"));
        const inLi = Array.from(vc.querySelectorAll("li"))
          .some((li) => li.textContent.includes("task b"));
        const kept = ["plain a", "plain c"].every((t) =>
          Array.from(vc.querySelectorAll("li")).some((li) => li.textContent.includes(t)));
        return { p: !!p, inLi: inLi, kept: kept };
      });
      check("real browser task geom: toggling off makes the item a paragraph",
        offShape.p && !offShape.inLi && offShape.kept, JSON.stringify(offShape));
    }
    await page.click('#edit-bar [data-act="task"]');
    await page.waitForTimeout(80);
    const onX = await textAfter();
    check("real browser task geom: toggling back to a checkbox keeps the text x",
      onX !== null && Math.abs(onX - taskX) < 1.5,
      "task=" + taskX + " on=" + onX);

    // The persisted bytes: the leading text is still the list marker form,
    // never a bare checkbox with no marker or a doubled "- -".
    await saveAndExit(page);
    await page.waitForFunction(
      () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
    await page.waitForTimeout(300);
    const geomBytes = readNote("notes/togglegeom.md");
    check("real browser task geom: saved task keeps its '- ' list marker",
      /- +\[ \] +task b/.test(geomBytes) && !/\n\[ \]/.test(geomBytes),
      JSON.stringify(geomBytes));
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    await page.click("#close-edit-btn");
    await page.waitForFunction(
      () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
    check("real browser task geom: no uncaught page errors",
      pageErrors.length === 0, pageErrors.join(" | "));

    // --- list-type model: dot / number / checkbox transitions ---------
    // Each list button sets the caret ITEM's type; pressing its own type
    // removes it from the list; a different type converts it and drops any
    // checkbox. Verified in the DOM and after a save+re-render round
    // trip, so the persisted bytes match the live shape.
    const listShape = () => page.evaluate(() => {
      const shape = (el) => {
        if (el.tagName === "P") return "p";
        if (el.tagName === "BLOCKQUOTE") {
          return "quote(" + Array.from(el.children).map(shape).join(",") + ")";
        }
        const cb = el.querySelector('input[type="checkbox"]');
        return el.tagName.toLowerCase() + (cb ? "+task" : "");
      };
      return Array.from(document.querySelectorAll("#viewer-content > *"))
        .filter((el) => el.tagName === "UL" || el.tagName === "OL" ||
          el.tagName === "BLOCKQUOTE" ||
          (el.tagName === "P" && el.textContent.trim()))
        .map(shape).join(",");
    });
    const caretFirstItem = () => page.evaluate(() => {
      const el = document.querySelector("#viewer-content li, #viewer-content p");
      const r = document.createRange();
      r.selectNodeContents(el);
      r.collapse(false);
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
    });
    const openNote = async (file, src) => {
      writeNote(file, src);
      await gotoNote(page, file);
      await page.waitForSelector("#viewer-content li, #viewer-content p", { timeout: 15000 });
      await page.click("#edit-toggle");
      await page.waitForFunction(
        () => document.getElementById("viewer-content")
          .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
      await page.waitForTimeout(80);
    };
    const LIST_MODEL = [
      ["notes/lm1.md", "a\n",            "ul",   "ul"],
      ["notes/lm2.md", "a\n",            "ol",   "ol"],
      ["notes/lm3.md", "a\n",            "task", "ul+task"],
      ["notes/lm4.md", "- a\n",          "ul",   "p"],
      ["notes/lm5.md", "- a\n",          "ol",   "ol"],
      ["notes/lm6.md", "- a\n",          "task", "ul+task"],
      ["notes/lm7.md", "1. a\n",         "ul",   "ul"],
      ["notes/lm8.md", "1. a\n",         "ol",   "p"],
      ["notes/lm9.md", "1. a\n",         "task", "ol+task"],
      ["notes/lm10.md", "- [ ] a\n",     "ul",   "ul"],
      ["notes/lm11.md", "- [ ] a\n",     "ol",   "ol"],
      ["notes/lm12.md", "- [ ] a\n",     "task", "p"],
      // Quote wraps the top-level block: a paragraph or a whole list,
      // never a blockquote nested inside a list.
      ["notes/q1.md", "a\n",             "quote", "quote(p)"],
      ["notes/q2.md", "- a\n",           "quote", "quote(ul)"],
      ["notes/q3.md", "1. a\n",          "quote", "quote(ol)"],
      ["notes/q4.md", "- [ ] a\n",       "quote", "quote(ul+task)"],
      ["notes/q5.md", "> a\n",           "quote", "p"],
    ];
    let modelBad = [];
    for (const [file, src, act, expect] of LIST_MODEL) {
      await openNote(file, src);
      await caretFirstItem();
      await page.click('#edit-bar [data-act="' + act + '"]');
      await page.waitForTimeout(100);
      const dom = await listShape();
      if (dom !== expect) modelBad.push(src + "+" + act + "=" + dom);
      await saveAndExit(page);
      await page.waitForFunction(
        () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      // Re-render the saved bytes and confirm the shape round-trips.
      await page.waitForSelector("#viewer-content li, #viewer-content p", { timeout: 15000 });
      const again = await listShape();
      if (again !== expect) modelBad.push("bytes " + src + "+" + act + "=" + again);
    }
    check("real browser list model: every dot/number/checkbox/quote transition is defined",
      modelBad.length === 0, modelBad.join(" | "));

    // A mid-list item splits the list and the neighbours keep their bytes.
    await openNote("notes/lmsplit.md", "- a\n- b\n- c\n");
    await page.evaluate(() => {
      const li = Array.from(document.querySelectorAll("#viewer-content li"))
        .find((n) => n.textContent.includes("b"));
      const r = document.createRange();
      r.selectNodeContents(li);
      r.collapse(false);
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
    });
    await page.click('#edit-bar [data-act="task"]');
    await page.waitForTimeout(100);
    check("real browser list model: a mid-list item becomes a task in place",
      (await listShape()) === "ul+task", "got=" + (await listShape()));
    await saveAndExit(page);
    await page.waitForFunction(
      () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
    await page.waitForSelector("#viewer-content li", { timeout: 15000 });
    // Plain items keep turndown's canonical "-   " padding; the converted
    // task item serializes compactly ("- [ ] b"), the deliberate contract
    // (normalizeTaskListSpacing in hybrid.js).
    check("real browser list model: the neighbours survive the save",
      readNote("notes/lmsplit.md") === "-   a\n- [ ] b\n-   c\n",
      JSON.stringify(readNote("notes/lmsplit.md")));

    // --- list-item drag reorder: pointer/geometry (§4.7.2, AC9-AC17) ---
    // jsdom cannot read layout, so the pointer path lives here: the grip
    // reveal/hide, the before/after split at the hit-region midline, the
    // checkbox-gutter hit region, the indent-rail depth clamp, the drop
    // line, subtree carrying, and the touch contract. The DOM mutation and
    // the saved bytes are asserted here too, against the real file on disk.
    {
      // #viewer-content's list geometry: the container's left edge, one
      // nesting step (the CSS list indent), and each top-level item's rect.
      const geom = () => page.evaluate(() => {
        const ul = document.querySelector("#viewer-content ul");
        const step = parseFloat(getComputedStyle(ul).paddingLeft) || 26;
        const r = ul.getBoundingClientRect();
        const lis = Array.from(ul.children).filter((n) => n.tagName === "LI")
          .map((li) => {
            const b = li.getBoundingClientRect();
            return { text: li.textContent.replace(/\u200B/g, "").trim(),
              x: b.x, y: b.y, h: b.height, bottom: b.bottom,
              cx: b.x + b.width / 2, cy: b.y + b.height / 2 };
          });
        const p = document.querySelector("#viewer-content p");
        const pr = p ? p.getBoundingClientRect() : null;
        return { step: step, baseX: r.x + step, lis: lis,
          paraY: pr ? pr.y + pr.height / 2 : null };
      });
      // The live drag state: resolved (target/side/depth) and the drop line.
      const dragState = () => page.evaluate(() => {
        const d = window.NB.listEdit.drag;
        if (!d) return { noDrag: true };
        const line = document.querySelector(".nb-drop-line");
        const visible = !!line && line.offsetWidth > 0 &&
          getComputedStyle(line).display !== "none";
        return { noDrag: false, resolved: !!d.resolved,
          side: d.resolved ? d.resolved.side : null,
          depth: d.resolved ? d.resolved.depth : null,
          target: d.resolved && d.resolved.target
            ? d.resolved.target.textContent.replace(/\u200B/g, "").trim() : null,
          lineVisible: visible,
          lineTop: line ? line.getBoundingClientRect().top : null };
      });
      const gripAt = () => page.evaluate(() => {
        const g = document.querySelector(".nb-list-overlay .nb-list-grip");
        if (!g) return null;
        const b = g.getBoundingClientRect();
        return { x: b.x + b.width / 2, y: b.y + b.height / 2, left: b.x };
      });
      const ownOrder = () => page.evaluate(() =>
        Array.from(document.querySelectorAll("#viewer-content ul > li")).map((li) => {
          const c = li.cloneNode(true);
          c.querySelectorAll("ul,ol,input").forEach((n) => n.remove());
          return c.textContent.replace(/\u200B/g, "").trim();
        }));
      // list-edit.js exports startDrag as a test seam (line 531). jsdom
      // drives moveListItem directly; here we drive the pointer geometry
      // through the seam with synthetic pointer events on #viewer, because
      // the real grip cannot be pressed (see the defect checks below).
      const hookStart = (idx) => page.evaluate((i) => {
        const vc = document.getElementById("viewer-content");
        const item = Array.from(vc.querySelectorAll("li"))[i];
        const viewer = document.getElementById("viewer");
        const orig = viewer.setPointerCapture;
        viewer.setPointerCapture = () => {};   // no real pointer to capture
        window.NB.listEdit.startDrag({ pointerId: 1, clientX: 1, clientY: 1,
          preventDefault() {}, stopPropagation() {} }, item);
        viewer.setPointerCapture = orig;
        return !!window.NB.listEdit.drag;
      }, idx);
      const hookMove = (x, y) => page.evaluate(({ x, y }) => {
        document.getElementById("viewer").dispatchEvent(new PointerEvent(
          "pointermove", { bubbles: true, pointerId: 1, clientX: x, clientY: y }));
      }, { x, y });
      const hookUp = () => page.evaluate(() => {
        document.getElementById("viewer").dispatchEvent(new PointerEvent(
          "pointerup", { bubbles: true, pointerId: 1 }));
      });
      const hookCancel = () => page.evaluate(() => {
        document.dispatchEvent(new KeyboardEvent("keydown",
          { key: "Escape", bubbles: true, cancelable: true }));
      });

      // Session 1: flat list.
      await openNote("notes/listdrag.md", "para\n\n- a\n- b\n- c\n- d\n");
      check("real browser list drag: overlay is outside #viewer-content",
        await page.evaluate(() => {
          const ov = document.querySelector(".nb-list-overlay");
          const vc = document.getElementById("viewer-content");
          return !!ov && !vc.contains(ov);
        }));
      const g1 = await geom();

      // Grip reveal on hover: the grip appears in the left gutter, left of
      // the item's own box.
      await page.mouse.move(g1.lis[1].cx, g1.lis[1].cy);
      await page.waitForTimeout(80);
      const grip1 = await gripAt();
      check("real browser list drag: hovering an item reveals its grip",
        !!grip1, JSON.stringify(grip1));
      check("real browser list drag: the grip sits in the left gutter",
        !!grip1 && grip1.left < g1.lis[1].x - 4,
        "grip=" + (grip1 && grip1.left) + " item=" + g1.lis[1].x);
      // The reported bug: on a plain dot/number list the grip used to sit
      // at the item's own left edge, on top of the marker. It must clear
      // the marker column -- the list's left padding, left of the item box.
      const markerClear = await page.evaluate(() => {
        const li = document.querySelectorAll("#viewer-content ul > li")[1];
        const ul = li.parentElement;
        const g = document.querySelector(".nb-list-overlay .nb-list-grip");
        if (!g) return null;
        return { gripRight: g.getBoundingClientRect().right,
                 ulLeft: ul.getBoundingClientRect().left };
      });
      check("real browser list drag: the grip clears the bullet marker column",
        !!markerClear && markerClear.gripRight <= markerClear.ulLeft + 0.5,
        JSON.stringify(markerClear));
      check("real browser list drag: the active item is the hovered one",
        (await page.evaluate(() => {
          const it = window.NB.listEdit.activeItem;
          return it ? it.textContent.replace(/\u200B/g, "").trim() : null;
        })) === "b");

      // Hide after the pointer leaves the list.
      await page.mouse.move(2, 2);
      await page.waitForTimeout(320);
      check("real browser list drag: the grip hides after the pointer leaves",
        (await page.evaluate(() =>
          document.querySelectorAll(".nb-list-overlay .nb-list-grip").length)) === 0);

      // Hover-intent lock: the grip must survive the pointer crossing from
      // the item onto the grip. The strip between the item's left edge and
      // the grip is part of the item's hit region (list-edit.js hitRect /
      // GUTTER_X), so the pointer never enters a dead band; a pointerdown on
      // the grip then starts a drag. These two checks guard that invariant.
      await page.mouse.move(g1.lis[3].cx, g1.lis[3].cy);
      await page.waitForTimeout(80);
      const gripD = await gripAt();
      await page.mouse.move(gripD.x, gripD.y);
      await page.waitForTimeout(30);
      check("real browser list drag: the hover-intent lock keeps the item on the grip",
        (await page.evaluate(() => {
          const it = window.NB.listEdit.activeItem;
          return it ? it.textContent.trim() : null;
        })) === "d");
      await page.mouse.move(g1.lis[3].cx, g1.lis[3].cy);   // re-reveal
      await page.waitForTimeout(80);
      const gripD2 = await gripAt();
      await page.mouse.move(gripD2.x, gripD2.y);
      await page.mouse.down();
      await page.waitForTimeout(30);
      check("real browser list drag: pointerdown on the grip starts a drag",
        await page.evaluate(() => !!window.NB.listEdit.drag &&
          document.body.classList.contains("nb-list-drag")));
      await page.mouse.up();
      await page.waitForTimeout(40);

      // The rest of the pointer path is driven through the startDrag seam so
      // the resolver, drop line, and commit run against real layout.
      check("real browser list drag: the exported drag hook starts a drag",
        await hookStart(3));   // item d
      check("real browser list drag: the ghost and proxy are drawn in the overlay",
        await page.evaluate(() => {
          const ov = document.querySelector(".nb-list-overlay");
          const vc = document.getElementById("viewer-content");
          return ov.querySelectorAll(".nb-drag-ghost").length === 1 &&
            ov.querySelectorAll(".nb-drag-proxy").length === 1 &&
            !vc.querySelector(".nb-drag-ghost,.nb-drag-proxy,.nb-drop-line");
        }));

      // A drop over the paragraph above the list is refused (non-list).
      await hookMove(g1.baseX, g1.paraY);
      await page.waitForTimeout(70);
      const stRefuse = await dragState();
      check("real browser list drag: a drop onto a non-list block is refused",
        !stRefuse.noDrag && !stRefuse.resolved && !stRefuse.lineVisible,
        JSON.stringify(stRefuse));

      // A drop at d's current position (after c) is a no-op: line hidden.
      await hookMove(g1.baseX, g1.lis[2].bottom - 2);
      await page.waitForTimeout(70);
      const stNoop = await dragState();
      check("real browser list drag: a drop at the current position hides the line",
        !stNoop.noDrag && !stNoop.resolved && !stNoop.lineVisible,
        JSON.stringify(stNoop));

      // Before/after split: the top half of b is "before", the bottom half
      // is "after". The drop line is drawn at the resolved boundary.
      await hookMove(g1.baseX, g1.lis[1].y + g1.lis[1].h * 0.25);
      await page.waitForTimeout(70);
      const stBefore = await dragState();
      check("real browser list drag: the top half of an item resolves 'before'",
        stBefore.resolved && stBefore.side === "before" &&
        stBefore.target === "b" && stBefore.lineVisible, JSON.stringify(stBefore));
      await hookMove(g1.baseX, g1.lis[1].y + g1.lis[1].h * 0.75);
      await page.waitForTimeout(70);
      const stAfter = await dragState();
      check("real browser list drag: the bottom half of an item resolves 'after'",
        stAfter.resolved && stAfter.side === "after" && stAfter.lineVisible,
        JSON.stringify(stAfter));
      check("real browser list drag: the drop line sits on the resolved boundary",
        stAfter.lineTop !== null &&
        Math.abs(stAfter.lineTop - g1.lis[1].bottom) < 6,
        "line=" + stAfter.lineTop + " bottom=" + g1.lis[1].bottom);

      // Commit the drop after b: [a,b,d,c].
      await hookUp();
      await page.waitForTimeout(120);
      check("real browser list drag: a completed drag reorders the list",
        JSON.stringify(await ownOrder()) === JSON.stringify(["a", "b", "d", "c"]),
        JSON.stringify(await ownOrder()));
      await saveAndExit(page);
      await page.waitForFunction(
        () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      check("real browser list drag: the reordered list saves canonical bytes",
        readNote("notes/listdrag.md") === "para\n\n-   a\n-   b\n-   d\n-   c\n",
        JSON.stringify(readNote("notes/listdrag.md")));

      // Session 2: the indent rail nests the item one level under item b.
      await openNote("notes/listindent.md", "- a\n- b\n- c\n");
      const g2 = await geom();
      await hookStart(2);   // item c
      // One rail right of the base, on b's bottom half -> depth 1, after b.
      await hookMove(g2.baseX + g2.step, g2.lis[1].y + g2.lis[1].h * 0.75);
      await page.waitForTimeout(70);
      const stDepth = await dragState();
      check("real browser list drag: the indent rail picks depth 1",
        stDepth.resolved && stDepth.depth === 1 && stDepth.side === "after",
        JSON.stringify(stDepth));
      await hookUp();
      await page.waitForTimeout(120);
      check("real browser list drag: a depth-1 drop nests the item under its target",
        await page.evaluate(() => {
          // b's textContent now includes the nested c; match on its own text.
          const b = Array.from(document.querySelectorAll("#viewer-content li"))
            .find((li) => {
              const c = li.cloneNode(true);
              c.querySelectorAll("ul,ol").forEach((n) => n.remove());
              return c.textContent.replace(/\u200B/g, "").trim() === "b";
            });
          const child = b && b.querySelector(":scope > ul");
          return !!child && child.children.length === 1 &&
            child.children[0].textContent.trim() === "c";
        }));
      await saveAndExit(page);
      await page.waitForFunction(
        () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      check("real browser list drag: the nested drop saves nested Markdown",
        readNote("notes/listindent.md") === "-   a\n-   b\n    -   c\n",
        JSON.stringify(readNote("notes/listindent.md")));

      // Session 3: the checkbox-gutter hit region. A task checkbox hangs
      // LEFT of its item's box; pointing at it must still resolve the item,
      // both for the grip reveal and for the drop target.
      await openNote("notes/listtaskdrag.md", "- [ ] a\n- [x] b\n- [ ] c\n");
      const cb = await page.evaluate(() => {
        const boxes = Array.from(document.querySelectorAll("#viewer-content li"))
          .map((li) => {
            const inp = li.querySelector('input[type="checkbox"]');
            const cr = inp.getBoundingClientRect();
            return { liLeft: li.getBoundingClientRect().x,
              cx: cr.x + cr.width / 2, cy: cr.y + cr.height / 2 };
          });
        return boxes;
      });
      check("real browser list drag: a task checkbox hangs outside the item box",
        cb[1].cx < cb[1].liLeft, "cb=" + cb[1].cx + " li=" + cb[1].liLeft);
      await page.mouse.move(cb[1].cx, cb[1].cy);
      await page.waitForTimeout(80);
      check("real browser list drag: the checkbox gutter still resolves the item",
        await page.evaluate(() => {
          const it = window.NB.listEdit.activeItem;
          const g = document.querySelector(".nb-list-overlay .nb-list-grip");
          return !!g && !!it && it.textContent.replace(/\u200B/g, "").includes("b");
        }));
      // The grip column must not depend on the item type: a task item's
      // grip shares the same list rail as a dot/number item's.
      const taskRail = await page.evaluate(() => {
        const ul = document.querySelector("#viewer-content ul");
        const g = document.querySelector(".nb-list-overlay .nb-list-grip");
        if (!g) return null;
        return { gripRight: g.getBoundingClientRect().right,
                 ulLeft: ul.getBoundingClientRect().left };
      });
      check("real browser list drag: a task item's grip shares the list rail",
        !!taskRail && Math.abs(taskRail.gripRight - taskRail.ulLeft) < 1,
        JSON.stringify(taskRail));
      // The same union decides the drop target: dragging item a over c's
      // checkbox gutter resolves c.
      await hookStart(0);   // item a
      await hookMove(cb[2].cx, cb[2].cy);
      await page.waitForTimeout(70);
      const stCb = await dragState();
      check("real browser list drag: the checkbox gutter resolves the drop target",
        stCb.resolved && stCb.target === "c", JSON.stringify(stCb));
      await hookCancel();
      await page.waitForTimeout(40);

      // Session 4: a parent drag carries its whole nested subtree.
      await openNote("notes/listsubtree.md", "- a\n    - a1\n    - a2\n- b\n");
      const g4 = await geom();
      // The grip must sit on the parent's OWN line, not the middle of its
      // nested subtree (the reported "icon off the item's line").
      await page.mouse.move(g4.lis[0].cx, g4.lis[0].y + g4.lis[0].h * 0.15);
      await page.waitForTimeout(80);
      const gripParent = await page.evaluate(() => {
        const g = document.querySelector(".nb-list-overlay .nb-list-grip");
        const li = window.NB.listEdit.activeItem;
        if (!g || !li) return null;
        const walker = document.createTreeWalker(li, NodeFilter.SHOW_TEXT);
        let n, lineMid = null;
        while ((n = walker.nextNode())) {
          if (!n.nodeValue.replace(/\u200B/g, "").trim()) continue;
          const r = document.createRange();
          r.selectNodeContents(n);
          const c = r.getClientRects()[0];
          lineMid = c.top + c.height / 2;
          break;
        }
        const gb = g.getBoundingClientRect();
        const box = li.getBoundingClientRect();
        return { gripMid: gb.top + gb.height / 2, lineMid: lineMid,
                 boxMid: box.top + box.height / 2 };
      });
      check("real browser list drag: the grip aligns with the item's own line",
        !!gripParent && gripParent.lineMid != null &&
        Math.abs(gripParent.gripMid - gripParent.lineMid) < 2 &&
        gripParent.boxMid - gripParent.lineMid > 8,
        JSON.stringify(gripParent));
      await hookStart(0);   // parent item a
      await hookMove(g4.baseX, g4.lis[1].y + g4.lis[1].h * 0.75);
      await page.waitForTimeout(70);
      await hookUp();
      await page.waitForTimeout(120);
      check("real browser list drag: a parent drag carries its nested subtree",
        await page.evaluate(() => {
          const ul = document.querySelector("#viewer-content > ul");
          const lis = Array.from(ul.children).filter((n) => n.tagName === "LI");
          const a = lis.find((li) => li.textContent.trim().startsWith("a"));
          const nested = a && a.querySelector(":scope > ul");
          return lis[0].textContent.trim() === "b" && !!nested &&
            Array.from(nested.children).map((x) => x.textContent.trim())
              .join(",") === "a1,a2";
        }));
      await saveAndExit(page);
      await page.waitForFunction(
        () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      check("real browser list drag: the subtree drag saves intact Markdown",
        readNote("notes/listsubtree.md") ===
          "-   b\n-   a\n    -   a1\n    -   a2\n",
        JSON.stringify(readNote("notes/listsubtree.md")));

      // Session 5: the touch contract. With no hover the grip is shown for
      // the item containing the caret and carries touch-action: none (a
      // touch drag must not become a scroll). The pointerdown-on-grip path
      // is blocked by the defect marker above; Esc cancels a drag with no
      // mutation or write.
      await openNote("notes/listtouch.md", "- a\n- b\n");
      await page.mouse.move(2, 2);   // ensure no hover
      await page.waitForTimeout(80);
      await page.evaluate(() => {
        const li = document.querySelectorAll("#viewer-content li")[1];
        const r = document.createRange();
        r.selectNodeContents(li);
        r.collapse(true);
        const s = window.getSelection();
        s.removeAllRanges();
        s.addRange(r);
        li.dispatchEvent(new Event("focusin", { bubbles: true }));
      });
      await page.waitForTimeout(60);
      const touch = await page.evaluate(() => {
        const g = document.querySelector(".nb-list-overlay .nb-list-grip");
        const it = window.NB.listEdit.activeItem;
        return { hasGrip: !!g, item: it ? it.textContent.trim() : null,
          touchAction: g ? getComputedStyle(g).touchAction : null };
      });
      check("real browser list drag: no hover shows the grip for the caret item",
        touch.hasGrip && touch.item === "b", JSON.stringify(touch));
      check("real browser list drag: the grip carries touch-action: none",
        touch.touchAction === "none", String(touch.touchAction));
      // Esc mid-drag cancels with no mutation and no write.
      const touchGeo = await geom();
      await hookStart(1);   // item b
      await hookMove(touchGeo.baseX, touchGeo.lis[0].y + touchGeo.lis[0].h * 0.25);
      await page.waitForTimeout(70);
      await hookCancel();
      await page.waitForTimeout(60);
      check("real browser list drag: Esc cancels the drag with no mutation",
        (await page.evaluate(() => !window.NB.listEdit.drag &&
          !document.body.classList.contains("nb-list-drag"))) &&
        JSON.stringify(await ownOrder()) === JSON.stringify(["a", "b"]) &&
        readNote("notes/listtouch.md") === "- a\n- b\n",
        JSON.stringify(readNote("notes/listtouch.md")));
      await closeEditBar(page, "discard", "real browser list drag");

      check("real browser list drag: no uncaught page errors",
        pageErrors.length === 0, pageErrors.join(" | "));
    }

    // --- context-menu routing on prose (right-click) ------------------
    // With the app owning en_US spelling (desktop hybrid, switch on, the
    // highlight API present and the load not failed), a pointer right-click
    // on prose opens the app menu and calls preventDefault
    // (docs/architecture/spellcheck.md §3.1). The browser's own menu is the
    // Shift-gesture escape hatch (T-SPELL-10) and the fallback when the
    // feature failed (T-SPELL-09). Structural content keeps the app menu as
    // before. A bubble-phase document listener records defaultPrevented
    // after the hybrid handler runs.
    writeNote("notes/ctxmenu.md",
      "hello world prose\n\n| a | b |\n| - | - |\n| 1 | 2 |\n");
    await gotoNote(page, "notes/ctxmenu.md");
    await page.waitForSelector("#viewer-content p", { timeout: 15000 });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    await page.waitForFunction(() => window.NB.spellcheck &&
      window.NB.spellcheck.state() === "ready", null, { timeout: 15000 });
    await page.waitForTimeout(400);
    await page.evaluate(() => {
      window.__ctx = null;
      document.addEventListener("contextmenu", (e) => {
        window.__ctx = {
          defaultPrevented: e.defaultPrevented,
          x: e.clientX, y: e.clientY,
          shift: e.shiftKey, button: e.button,
        };
      });
    });
    {
      const proseBox = await page.evaluate(() => {
        const p = document.querySelector("#viewer-content p");
        const r = p.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      });
      await page.mouse.click(proseBox.x, proseBox.y, { button: "right" });
      await page.waitForTimeout(120);
      const proseCtx = await page.evaluate(() => window.__ctx);
      const menuState = await page.evaluate(() => {
        const m = document.getElementById("nb-menu");
        return {
          hidden: m.hidden,
          label: m.getAttribute("aria-label"),
          items: Array.from(m.children).map((c) =>
            c.tagName === "HR" ? "HR" : c.textContent.trim()),
        };
      });
      check("real browser spell: prose right-click is defaultPrevented",
        proseCtx && proseCtx.defaultPrevented === true, JSON.stringify(proseCtx));
      check("real browser spell: prose right-click opens the app menu",
        !menuState.hidden, "hidden=" + menuState.hidden);
      check("real browser spell: prose menu is named Note actions",
        menuState.label === "Note actions", String(menuState.label));
      check("real browser spell: a correct word gets Review spelling… first then Copy",
        menuState.items[0] === "Review spelling…" &&
        menuState.items[1] === "HR" &&
        menuState.items[2] === "Copy" &&
        !menuState.items.includes("Add to dictionary"),
        menuState.items.slice(0, 4).join(","));
    }
    {
      const cellBox = await page.evaluate(() => {
        const td = document.querySelector("#viewer-content td");
        const r = td.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      });
      await page.mouse.click(cellBox.x, cellBox.y, { button: "right" });
      await page.waitForTimeout(120);
      const cellCtx = await page.evaluate(() => window.__ctx);
      const menuOpen = await page.evaluate(
        () => !document.getElementById("nb-menu").hidden);
      check("real browser: structural right-click is defaultPrevented",
        cellCtx && cellCtx.defaultPrevented === true, JSON.stringify(cellCtx));
      check("real browser: structural right-click opens the custom menu",
        menuOpen, "open=" + menuOpen);
      await page.evaluate(() => window.NB.menu.close());
    }
    {
      // T-SPELL-10, pointer half: Shift+right-click is the escape hatch.
      // Chromium fires contextmenu and honours the early return; Firefox
      // does not fire the event for the gesture, so the native menu appears
      // without the branch running. Both are asserted, not assumed.
      const proseBox = await page.evaluate(() => {
        const p = document.querySelector("#viewer-content p");
        const r = p.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      });
      await page.evaluate(() => { window.__ctx = null; });
      await page.keyboard.down("Shift");
      await page.mouse.click(proseBox.x, proseBox.y, { button: "right" });
      await page.keyboard.up("Shift");
      await page.waitForTimeout(150);
      const shiftCtx = await page.evaluate(() => window.__ctx);
      const shiftMenuOpen = await page.evaluate(
        () => !document.getElementById("nb-menu").hidden);
      check("real browser spell: Shift+right-click on prose is not defaultPrevented",
        !shiftCtx || shiftCtx.defaultPrevented === false,
        JSON.stringify({ browser: BROWSER, ctx: shiftCtx }));
      check("real browser spell: Shift+right-click opens no app menu",
        shiftMenuOpen === false, "open=" + shiftMenuOpen);
    }
    await page.click("#close-edit-btn");
    await page.waitForFunction(
      () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });

    // --- spellcheck: underline, Spelling block, write path --------------
    // The real path: the dictionary loads, the underline paints, the menu
    // carries corrections, a pick is one undo step, Add persists and Ignore
    // does not. Cases numbered against docs/architecture/spellcheck.md §10.
    {
      const waitSpell = async () => {
        await page.waitForFunction(() => window.NB.spellcheck &&
          ["ready", "failed"].includes(window.NB.spellcheck.state()),
          null, { timeout: 15000 });
        await page.waitForTimeout(450);   // debounce + one idle pass
      };
      const enterSpellNote = async (rel, src) => {
        writeNote(rel, src);
        await gotoNote(page, rel);
        await page.waitForSelector("#viewer-content p", { timeout: 15000 });
        await page.click("#edit-toggle");
        await page.waitForFunction(() => window.NB.hybrid.isActive(),
          null, { timeout: 8000 });
        await waitSpell();
      };
      const leaveSpell = async () => {
        await page.evaluate(() => window.NB.hybrid.exit(false));
        await page.waitForFunction(() => !window.NB.hybrid.isActive(),
          null, { timeout: 8000 });
      };
      // Right-click the middle of the first occurrence of `needle` in the
      // editing root. Returns the click point (or throws if it is not
      // rendered, which would be a layout failure, not an assertion).
      const rightClickText = async (needle) => {
        const box = await page.evaluate((needle) => {
          const root = document.getElementById("viewer-content");
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          let node = null;
          while ((node = walker.nextNode())) {
            const i = node.data.indexOf(needle);
            if (i === -1) continue;
            const at = i + Math.floor(needle.length / 2);
            const r = document.createRange();
            r.setStart(node, at);
            r.setEnd(node, at + 1);
            const rect = r.getBoundingClientRect();
            if (!rect.width && !rect.height) continue;
            return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
          }
          return null;
        }, needle);
        if (!box) throw new Error("no rendered text matches " + needle);
        await page.mouse.click(box.x, box.y, { button: "right" });
        await page.waitForTimeout(180);
      };
      const menuState = () => page.evaluate(() => {
        const m = document.getElementById("nb-menu");
        const first = m.querySelector("button");
        return {
          hidden: m.hidden,
          label: m.getAttribute("aria-label"),
          children: Array.from(m.children).map((c) =>
            c.tagName === "HR" ? "HR" : c.textContent.trim()),
          active: document.activeElement && document.activeElement.tagName === "BUTTON"
            ? document.activeElement.textContent.trim() : null,
          firstDisabled: !!first && first.disabled,
          firstAriaDisabled: first ? first.getAttribute("aria-disabled") : null,
        };
      });
      const pickMenu = async (label) => {
        await page.evaluate((label) => {
          const btn = Array.from(document.querySelectorAll("#nb-menu button"))
            .find((b) => b.textContent.trim() === label);
          if (!btn) throw new Error("no menu item " + label);
          btn.click();
        }, label);
        await page.waitForTimeout(350);
      };
      const paint = () => page.evaluate(() => {
        const h = window.CSS && window.CSS.highlights &&
          window.CSS.highlights.get("nb-spelling");
        if (!h) return [];
        return Array.from(h).map((r) => ({
          text: r.toString(),
          inCode: !!(r.startContainer.parentElement &&
            r.startContainer.parentElement.closest("code, pre")),
        }));
      });
      const paraText = () => page.evaluate(() => {
        const p = document.querySelector("#viewer-content p");
        return (p ? p.textContent : "").replace(/\u200B/g, "");
      });
      const waitConfigPost = (needle) => page.waitForRequest((r) =>
        r.method() === "POST" && r.url().indexOf("/api/config") !== -1 &&
        (r.postData() || "").indexOf(needle) !== -1, { timeout: 8000 });

      // --- T-SPELL-06: one word replaced, dirty, autosaved, one undo step.
      {
        const file = "notes/spell-fix.md";
        const SRC = "Hello wrld and wrld again.\n";
        await enterSpellNote(file, SRC);
        await page.evaluate(() => window.NB.app.setAutosaveDelay(1));
        check("T-SPELL-06: both misspellings are underlined before the fix",
          (await paint()).filter((r) => r.text === "wrld").length === 2,
          JSON.stringify(await paint()));
        await rightClickText("wrld");
        const block = await menuState();
        const suggestions = block.children.slice(0, block.children.indexOf("HR"));
        const addAt = block.children.indexOf("Add to dictionary");
        check("T-SPELL-04: the Spelling block leads with at most 5 suggestions",
          !block.hidden && suggestions.length >= 1 && suggestions.length <= 5,
          JSON.stringify(block.children.slice(0, 10)));
        check("T-SPELL-04: suggestions, HR, Add, Ignore, HR, Review spelling…, HR, then Copy",
          addAt === suggestions.length + 1 &&
          block.children[addAt + 1] === "Ignore" &&
          block.children[addAt + 2] === "HR" &&
          block.children[addAt + 3] === "Review spelling…" &&
          block.children[addAt + 4] === "HR" &&
          block.children[addAt + 5] === "Copy",
          JSON.stringify(block.children.slice(0, 12)));
        check("T-SPELL-04: a misspelled word's first suggestion is focused",
          block.active === suggestions[0], "active=" + block.active);
        check("T-SPELL-04: menu host keeps role=menu",
          await page.evaluate(() => document.getElementById("nb-menu")
            .getAttribute("role") === "menu"));

        await pickMenu(suggestions[0]);
        const fixed = await paraText();
        check("T-SPELL-06: the pick replaces exactly one word",
          fixed.trim() === "Hello world and wrld again.",
          JSON.stringify(fixed));
        check("T-SPELL-06: the fix marks the session dirty",
          await page.evaluate(() => window.NB.hybrid.isDirty() &&
            !!document.querySelector("#tab-bar .tab.dirty")));
        check("T-SPELL-06: the underline clears at the fixed word",
          (await paint()).filter((r) => r.text === "wrld").length === 1,
          JSON.stringify(await paint()));

        let saved = readNote(file);
        for (let i = 0; i < 40 && saved.trim() !== "Hello world and wrld again."; i++) {
          await page.waitForTimeout(200);
          saved = readNote(file);
        }
        check("T-SPELL-06: autosave writes the corrected file",
          saved.trim() === "Hello world and wrld again.", JSON.stringify(saved));

        await page.keyboard.press("Control+z");
        await page.waitForTimeout(300);
        const undone = await paraText();
        check("T-SPELL-06: one Ctrl+Z restores only the fix",
          undone.trim() === "Hello wrld and wrld again.",
          JSON.stringify(undone));
        check("T-SPELL-06: the undo leaves the session dirty against the saved bytes",
          await page.evaluate(() => window.NB.hybrid.isDirty()));

        await saveAndExit(page);
        await page.waitForFunction(() => !window.NB.hybrid.isActive(),
          null, { timeout: 8000 });
        await page.waitForTimeout(200);
        check("T-SPELL-06: saving the undone buffer restores the original bytes",
          readNote(file) === SRC, JSON.stringify(readNote(file)));
        await page.evaluate(() => window.NB.app.setAutosaveDelay(5));
      }

      // --- T-SPELL-08: the underline paints prose, never code; T-SPELL-04's
      // no-suggestion branch (AC5).
      {
        const file = "notes/spell-paint.md";
        const SRC = "Hello wrld here.\n\n`inline tpyo`\n\n```\nfenced tpyo\n```\n\nqqqqqq here.\n";
        await enterSpellNote(file, SRC);
        const state = await page.evaluate(() => {
          const h = window.CSS && CSS.highlights && CSS.highlights.get("nb-spelling");
          let rule = null;
          let wikiRule = null;
          for (const sheet of document.styleSheets) {
            let rules;
            try { rules = sheet.cssRules; } catch (_) { continue; }
            for (const r of rules) {
              if (r.selectorText === "::highlight(nb-spelling)") rule = r.cssText;
              if (r.selectorText ===
                ".markdown-body a[data-wikilink]::highlight(nb-spelling)") {
                wikiRule = r.cssText;
              }
            }
          }
          const viewer = document.getElementById("viewer-content");
          const prose = viewer.querySelector("p") || viewer;
          const offsetTok = getComputedStyle(viewer)
            .getPropertyValue("--spell-underline-offset").trim();
          const thicknessTok = getComputedStyle(viewer)
            .getPropertyValue("--spell-underline-thickness").trim();
          const rootStyle = getComputedStyle(document.documentElement);
          const hairline = rootStyle.getPropertyValue("--stroke-1").trim();
          /* text-decoration geometry is not exposed on ::highlight(), so
           * resolve the same declarations on a detached probe at the prose
           * font size: this states the painted px, not just the token. */
          const probe = document.createElement("span");
          probe.textContent = "probe";
          probe.style.position = "absolute";
          probe.style.visibility = "hidden";
          probe.style.fontSize = getComputedStyle(prose).fontSize;
          document.body.appendChild(probe);
          const resolvedPx = (prop, value) => {
            probe.style[prop] = value;
            return parseFloat(getComputedStyle(probe)[prop]);
          };
          const plainOffsetPx = resolvedPx("textUnderlineOffset", offsetTok);
          const thicknessPx = resolvedPx("textDecorationThickness", thicknessTok);
          const wikiDecl = wikiRule &&
            (wikiRule.match(/text-underline-offset:\s*([^;]+)/) || [])[1];
          let wikiOffsetPx = null;
          if (wikiDecl) {
            probe.style.setProperty("--spell-underline-offset", offsetTok);
            probe.style.setProperty("--stroke-2",
              rootStyle.getPropertyValue("--stroke-2").trim());
            wikiOffsetPx = resolvedPx("textUnderlineOffset", wikiDecl.trim());
          }
          probe.remove();
          return {
            ranges: h ? Array.from(h).map((r) => ({
              text: r.toString(),
              inCode: !!(r.startContainer.parentElement &&
                r.startContainer.parentElement.closest("code, pre")),
            })) : [],
            rule,
            wikiRule,
            offset: offsetTok,
            thickness: thicknessTok,
            hairline,
            plainOffsetPx,
            thicknessPx,
            wikiOffsetPx,
          };
        });
        check("T-SPELL-08: a misspelled prose word carries one range",
          state.ranges.filter((r) => r.text === "wrld").length === 1,
          JSON.stringify(state.ranges));
        check("T-SPELL-08: a correct word carries no range",
          !state.ranges.some((r) => /^hello$/i.test(r.text)),
          JSON.stringify(state.ranges.map((r) => r.text)));
        check("T-SPELL-08: no range starts inside code or pre",
          state.ranges.every((r) => r.inCode === false),
          JSON.stringify(state.ranges));
        check("T-SPELL-08: code text is never underlined",
          state.ranges.filter((r) => r.text === "tpyo").length === 0,
          JSON.stringify(state.ranges.map((r) => r.text)));
        check("AC1: ::highlight(nb-spelling) paints a wavy underline in --danger",
          !!state.rule && /wavy/.test(state.rule) && /--danger/.test(state.rule) &&
          /var\(--spell-underline-thickness\)/.test(state.rule), String(state.rule));
        check("AC1: the underline thickness token is the 1px hairline",
          state.thickness === "1px" && state.hairline === "1px",
          "thickness=" + state.thickness + " hairline=" + state.hairline);
        check("AC1: the underline offset token carries .1em",
          parseFloat(state.offset) === 0.1 && /em$/.test(state.offset),
          state.offset);
        check("T-SPELL-19: the squiggle paints a 1 px mark, not a thicker one",
          state.thicknessPx === 1, String(state.thicknessPx));
        check("T-SPELL-19: the squiggle sits ~1.4 px under the baseline, not the old 2.5 px",
          state.plainOffsetPx > 0 && state.plainOffsetPx <= 2,
          String(state.plainOffsetPx));
        check("T-SPELL-19: a wiki-link squiggle resolves clear of the link's 2 px-offset line",
          state.wikiOffsetPx !== null && state.wikiOffsetPx >= 5,
          String(state.wikiOffsetPx));

        await rightClickText("qqqqqq");
        const none = await menuState();
        check("T-SPELL-04: no suggestions shows the disabled reason first",
          none.children[0] === "No spelling suggestions" &&
          none.firstDisabled === true && none.firstAriaDisabled === "true",
          JSON.stringify(none.children.slice(0, 6)) +
            " disabled=" + none.firstDisabled);
        check("T-SPELL-04: the no-suggestion block still offers Add and Ignore",
          none.children.indexOf("Add to dictionary") !== -1 &&
          none.children.indexOf("Ignore") !== -1,
          JSON.stringify(none.children.slice(0, 6)));
        await page.keyboard.press("Escape");
        await page.waitForTimeout(120);
        await leaveSpell();
      }

      // --- T-SPELL-18: accepted shapes (AC19). An all-caps acronym, a
      // camel/Pascal identifier, a possessive of a known word and a hyphen
      // compound of known parts are notebook vocabulary, not errors; a
      // lower-case typo is still flagged, and a personal part accepts the
      // compound built from it.
      {
        const file = "notes/spell-shapes.md";
        const SRC = "SCPI currentColor box-shadow MOSFET's recieve here.\n";
        await enterSpellNote(file, SRC);
        const shapes = await paint();
        check("T-SPELL-18: only the lower-case typo carries a range",
          shapes.length === 1 && shapes[0].text === "recieve",
          JSON.stringify(shapes.map((r) => r.text)));
        check("T-SPELL-18: acronym, identifier, compound and possessive are clean",
          !shapes.some((r) => /^(SCPI|currentColor|box-shadow|MOSFET's)$/
            .test(r.text)), JSON.stringify(shapes.map((r) => r.text)));
        await leaveSpell();
      }

      {
        const file = "notes/spell-shapes-personal.md";
        const SRC = "Personal zqxj and zqxj-live here.\n";
        await enterSpellNote(file, SRC);
        const before = await paint();
        check("T-SPELL-18: zqxj-live is flagged before zqxj is a personal word",
          before.some((r) => r.text === "zqxj-live"),
          JSON.stringify(before.map((r) => r.text)));
        const wordsPost = waitConfigPost('"zqxj"');
        await page.evaluate(() => {
          window.NB.app.setSpellcheckWords(
            window.NB.app.getSpellcheckWords().concat(["zqxj"]));
        });
        await wordsPost;
        await page.waitForTimeout(450);
        const after = await paint();
        check("T-SPELL-18: a personal zqxj accepts zqxj-live",
          after.length === 0, JSON.stringify(after.map((r) => r.text)));
        await leaveSpell();
        // Leave the list as the later cases expect it.
        await page.evaluate(() => window.NB.app.setSpellcheckWords([]));
        await page.waitForTimeout(350);
      }

      // --- T-SPELL-07: the menu outlives the note switch; the pick aborts.
      {
        const A = "notes/spell-race-a.md";
        const B = "notes/spell-race-b.md";
        const SRC_A = "Switch a wrld here.\n";
        const SRC_B = "Switch b text.\n";
        writeNote(A, SRC_A);
        writeNote(B, SRC_B);
        await enterSpellNote(A, SRC_A);
        await rightClickText("wrld");
        await page.evaluate(() => {
          window.__spellPick = document.querySelector("#nb-menu button");
        });
        // By this point in the suite the strip holds SESSION_FILES_MAX
        // notes (every earlier case leaves its note open), so a new tab is
        // refused. Make room with a clean tab first; the switch under test
        // is the in-page one, not the open itself.
        await page.evaluate(() => {
          const active = NB.tabs.getActive();
          const list = NB.tabs.getOpen();
          for (let i = list.length - 1; i >= 0; i--) {
            if (list[i] !== active && list[i].indexOf("/spell-") === -1) {
              NB.tabs.close(list[i], { force: true });
              return;
            }
          }
        });
        await page.waitForTimeout(80);
        await page.evaluate((p) => window.NB.tabs.open(p), B);
        await page.waitForFunction((p) => window.NB.tabs.getActive() === p &&
          !window.NB.hybrid.isActive(), B, { timeout: 8000 });
        check("T-SPELL-07: the note switch closes the menu and leaves hybrid",
          await page.evaluate(() => document.getElementById("nb-menu").hidden));
        await page.evaluate(() => window.__spellPick.click());
        await page.waitForTimeout(700);
        check("T-SPELL-07: a pick after the switch writes nothing",
          readNote(A) === SRC_A && readNote(B) === SRC_B &&
          !(await page.evaluate(() => window.NB.hybrid.isDirty())),
          JSON.stringify({ a: readNote(A), b: readNote(B) }));
      }

      // --- T-SPELL-10: Shift+F10 on prose opens the block, first item focused
      // (AC16/T-SPELL-14). The pointer Shift gesture is in the routing block.
      {
        const file = "notes/spell-key.md";
        const SRC = "Keyboard wrld here.\n";
        await enterSpellNote(file, SRC);
        await page.evaluate(() => {
          const root = document.getElementById("viewer-content");
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          let node = null;
          while ((node = walker.nextNode())) {
            if (node.data.indexOf("wrld") !== -1) break;
          }
          const at = node.data.indexOf("wrld") + 2;
          const r = document.createRange();
          r.setStart(node, at);
          r.collapse(true);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(r);
          root.focus();
          window.__kbEvents = [];
          document.addEventListener("keydown", (e) => {
            window.__kbEvents.push("keydown " + e.key);
          }, true);
          document.addEventListener("contextmenu", (e) => {
            window.__kbEvents.push("contextmenu x=" + e.clientX +
              " y=" + e.clientY);
          }, true);
        });
        await page.keyboard.press("Shift+F10");
        await page.waitForTimeout(250);
        const kb = await menuState();
        const kbEvents = await page.evaluate(() => window.__kbEvents || []);
        if (BROWSER === "chromium") {
          check("T-SPELL-10: Shift+F10 opens the app menu on prose",
            !kb.hidden && kb.label === "Note actions",
            JSON.stringify({ hidden: kb.hidden, label: kb.label,
              events: kbEvents }));
          check("T-SPELL-10: Shift+F10 focuses the first suggestion",
            kb.active === kb.children[0], "active=" + kb.active +
              " first=" + kb.children[0]);
        } else {
          // Firefox 155 delivers Shift+F10 and the Menu key as keydown only:
          // it never dispatches `contextmenu`, so the app's documented
          // keyboard entry (§5, AC16) cannot run there. Chromium proves the
          // app's side; this records the engine gap rather than excusing it.
          check("T-SPELL-10: Firefox dispatches contextmenu for Shift+F10 (AC16)",
            kbEvents.some((e) => e.indexOf("contextmenu") === 0),
            "events=" + JSON.stringify(kbEvents) +
              " menu=" + JSON.stringify(kb));
        }
        await page.keyboard.press("Escape");
        await page.waitForTimeout(120);
        await leaveSpell();
      }

      // --- T-SPELL-16: the switch writes `spellcheck`; off means off; a
      // remote config:changed applies live in hybrid.
      {
        const file = "notes/spell-switch.md";
        const SRC = "Switch wrld here.\n\n| a | b |\n| - | - |\n| 1 | 2 |\n";
        await enterSpellNote(file, SRC);
        const attr = () => page.evaluate(() =>
          document.getElementById("viewer-content").getAttribute("spellcheck"));

        await page.click("#activity-settings-btn");
        const offPost = waitConfigPost('"spellcheck":false');
        await page.click("#settings-spellcheck-toggle");
        const offReq = await offPost;
        check("T-SPELL-16: the switch writes spellcheck:false",
          (offReq.postData() || "").indexOf('"spellcheck":false') !== -1);
        await page.click("#settings-close");
        await page.waitForTimeout(600);
        check("T-SPELL-16: off keeps spellcheck=false on the surface (off means off)",
          (await attr()) === "false", String(await attr()));
        check("T-SPELL-16: off paints no underline", (await paint()).length === 0,
          JSON.stringify(await paint()));
        await page.evaluate(() => {
          window.__ctx = null;
          window.__ctxListener = (e) => {
            window.__ctx = { defaultPrevented: e.defaultPrevented };
          };
          document.addEventListener("contextmenu", window.__ctxListener);
        });
        await rightClickText("wrld");
        const offCtx = await page.evaluate(() => window.__ctx);
        check("T-SPELL-16: with the switch off prose keeps the browser menu",
          offCtx && offCtx.defaultPrevented === false &&
          await page.evaluate(() => document.getElementById("nb-menu").hidden),
          JSON.stringify(offCtx));

        // A structural target still opens the app menu when the browser owns
        // spelling, but with the switch off menuItems() returns [] even
        // there: no Spelling block anywhere.
        await page.evaluate(() => { window.__ctx = null; });
        const cellBox = await page.evaluate(() => {
          const td = document.querySelector("#viewer-content td");
          const r = td.getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        });
        await page.mouse.click(cellBox.x, cellBox.y, { button: "right" });
        await page.waitForTimeout(180);
        const offCellCtx = await page.evaluate(() => window.__ctx);
        const offCellMenu = await menuState();
        check("T-SPELL-16: with the switch off a cell keeps the app menu",
          offCellCtx && offCellCtx.defaultPrevented === true && !offCellMenu.hidden,
          JSON.stringify(offCellCtx));
        check("T-SPELL-16: with the switch off the cell menu has no Spelling block",
          offCellMenu.children[0] === "Copy" &&
          offCellMenu.children.indexOf("Add to dictionary") === -1 &&
          offCellMenu.children.indexOf("Ignore") === -1 &&
          offCellMenu.children.indexOf("No spelling suggestions") === -1,
          JSON.stringify(offCellMenu.children.slice(0, 6)));
        await page.keyboard.press("Escape");
        await page.waitForTimeout(120);
        await page.evaluate(() => document.removeEventListener(
          "contextmenu", window.__ctxListener));

        await page.click("#activity-settings-btn");
        const onPost = waitConfigPost('"spellcheck":true');
        await page.click("#settings-spellcheck-toggle");
        await onPost;
        await page.click("#settings-close");
        await page.waitForTimeout(600);
        check("T-SPELL-16: on restores the attribute and the paint",
          (await attr()) === "false" &&
          (await paint()).some((r) => r.text === "wrld"),
          JSON.stringify(await paint()));

        // A remote change: the app has no config poll, so the delivery path
        // is the sync loop's `config:changed` emit, and the handler reads
        // cfg at call time. Emit it synchronously and assert the surface
        // follows without waiting for this page's own write.
        const remoteOff = await page.evaluate(() => {
          window.NB.app.setSpellcheck(false);
          window.NB.evt.emit("config:changed", window.NB.app.getCfg(),
            { remote: true });
          const h = window.CSS.highlights.get("nb-spelling");
          return {
            attr: document.getElementById("viewer-content")
              .getAttribute("spellcheck"),
            ranges: h ? Array.from(h).length : 0,
          };
        });
        check("T-SPELL-16: a remote off applies live in hybrid",
          remoteOff.attr === "false" && remoteOff.ranges === 0,
          JSON.stringify(remoteOff));
        const remoteOn = await page.evaluate(() => {
          window.NB.app.setSpellcheck(true);
          window.NB.evt.emit("config:changed", window.NB.app.getCfg(),
            { remote: true });
          const h = window.CSS.highlights.get("nb-spelling");
          return {
            attr: document.getElementById("viewer-content")
              .getAttribute("spellcheck"),
            ranges: h ? Array.from(h).map((r) => r.toString()) : [],
          };
        });
        check("T-SPELL-16: a remote on repaints live in hybrid",
          remoteOn.attr === "false" && remoteOn.ranges.indexOf("wrld") !== -1,
          JSON.stringify(remoteOn));
        await page.waitForTimeout(400);
        await leaveSpell();
      }

      // --- T-SPELL-15: Add persists across a reload; Ignore lasts one
      // session; typing after either lands in the note (AC8, AC9, AC15).
      {
        const file = "notes/spell-add.md";
        const SRC = "Add wrld here.\n";
        await enterSpellNote(file, SRC);
        await rightClickText("wrld");
        const addPost = waitConfigPost('"wrld"');
        await pickMenu("Add to dictionary");
        await addPost;
        check("T-SPELL-15: Add to dictionary clears the mark at once",
          !(await paint()).some((r) => r.text === "wrld"),
          JSON.stringify(await paint()));
        check("T-SPELL-15: Add to dictionary returns focus to the page",
          await page.evaluate(() => document.activeElement &&
            document.activeElement.id === "viewer-content"));
        await page.keyboard.type("x");
        await page.waitForTimeout(200);
        const afterAddType = await paraText();
        check("T-SPELL-15: typing after Add lands in the note",
          afterAddType.length === "Add wrld here.".length + 1 &&
          afterAddType.indexOf("x") !== -1, JSON.stringify(afterAddType));
        await page.keyboard.press("Control+z");
        await page.waitForTimeout(150);
        await leaveSpell();

        // A reload reads spellcheckWords from config.json.
        await gotoNote(page, file);
        await page.waitForSelector("#viewer-content p", { timeout: 15000 });
        await page.click("#edit-toggle");
        await page.waitForFunction(() => window.NB.hybrid.isActive(),
          null, { timeout: 8000 });
        await waitSpell();
        check("T-SPELL-15: Add to dictionary survives a reload",
          !(await paint()).some((r) => r.text === "wrld"),
          JSON.stringify(await paint()));
        await page.waitForTimeout(300);
        await leaveSpell();

        // Put the config back so the later cases start clean.
        const clearPost = waitConfigPost('"spellcheckWords":[]');
        await page.evaluate(() => window.NB.app.setSpellcheckWords([]));
        await clearPost;

        // Ignore: session-scoped, so re-entering marks the word again.
        const ifile = "notes/spell-ignore.md";
        const ISRC = "Ignore tpyo here.\n";
        await enterSpellNote(ifile, ISRC);
        await rightClickText("tpyo");
        await pickMenu("Ignore");
        check("T-SPELL-15: Ignore clears the mark at once",
          !(await paint()).some((r) => r.text === "tpyo"),
          JSON.stringify(await paint()));
        check("T-SPELL-15: Ignore returns focus to the page",
          await page.evaluate(() => document.activeElement &&
            document.activeElement.id === "viewer-content"));
        await page.keyboard.type("y");
        await page.waitForTimeout(200);
        const afterIgnoreType = await paraText();
        check("T-SPELL-15: typing after Ignore lands in the note",
          afterIgnoreType.length === "Ignore tpyo here.".length + 1 &&
          afterIgnoreType.indexOf("y") !== -1, JSON.stringify(afterIgnoreType));
        await page.keyboard.press("Control+z");
        await page.waitForTimeout(150);
        await leaveSpell();
        await page.click("#edit-toggle");
        await page.waitForFunction(() => window.NB.hybrid.isActive(),
          null, { timeout: 8000 });
        await waitSpell();
        check("T-SPELL-15: Ignore does not survive a re-entry",
          (await paint()).some((r) => r.text === "tpyo"),
          JSON.stringify(await paint()));
        await leaveSpell();
      }

      // --- T-SPELL-09: a blocked dictionary fails the feature back to the
      // browser (AC12): attribute removed, browser menu on prose, the note.
      {
        const file = "notes/spell-fail.md";
        const SRC = "Recover wrld here.\n";
        const DIC_ROUTE = "**/dictionaries/en_US/en_US.dic";
        // page.route() cannot see a request the service worker answers, and
        // the network-first handler caches the dictionary after first use.
        // Drop the registration and the caches, and stub registration so the
        // next load cannot hand the fetch to a worker again.
        await page.addInitScript(() => {
          if (navigator.serviceWorker && navigator.serviceWorker.register) {
            navigator.serviceWorker.register = () => Promise.resolve({});
          }
        });
        await page.evaluate(async () => {
          if (navigator.serviceWorker) {
            const regs = await navigator.serviceWorker.getRegistrations();
            await Promise.all(regs.map((r) => r.unregister()));
          }
          if (window.caches) {
            const keys = await caches.keys();
            await Promise.all(keys.map((k) => caches.delete(k)));
          }
        });
        await page.route(DIC_ROUTE, (route) => route.fulfill({
          status: 404, contentType: "text/plain", body: "not found",
        }));
        writeNote(file, SRC);
        await gotoNote(page, file);
        await page.waitForSelector("#viewer-content p", { timeout: 15000 });
        await page.click("#edit-toggle");
        await page.waitForFunction(() => window.NB.hybrid.isActive(),
          null, { timeout: 8000 });
        await page.waitForFunction(() => window.NB.spellcheck &&
          window.NB.spellcheck.state() === "failed", null, { timeout: 15000 });
        check("T-SPELL-09: a blocked dictionary reports failed",
          await page.evaluate(() => window.NB.spellcheck.state() === "failed"));
        check("T-SPELL-09: a failed load removes the spellcheck attribute",
          await page.evaluate(() => !document.getElementById("viewer-content")
            .hasAttribute("spellcheck")));
        await page.evaluate(() => {
          window.__ctx = null;
          window.__ctxListener = (e) => {
            window.__ctx = { defaultPrevented: e.defaultPrevented };
          };
          document.addEventListener("contextmenu", window.__ctxListener);
        });
        await rightClickText("wrld");
        const failCtx = await page.evaluate(() => window.__ctx);
        check("T-SPELL-09: a failed load returns prose to the browser menu",
          failCtx && failCtx.defaultPrevented === false &&
          await page.evaluate(() => document.getElementById("nb-menu").hidden),
          JSON.stringify(failCtx));

        await page.click("#activity-settings-btn");
        await page.waitForTimeout(150);
        const noteState = await page.evaluate(() => {
          const note = document.getElementById("settings-spellcheck-note");
          const toggle = document.getElementById("settings-spellcheck-toggle");
          return {
            hidden: note.hidden,
            text: note.textContent.trim(),
            warn: note.classList.contains("settings-note--warn"),
            disabled: toggle.disabled,
          };
        });
        check("T-SPELL-09: the Settings note names the failed dictionary",
          noteState.hidden === false &&
          noteState.text === "Spelling dictionary could not be loaded." &&
          noteState.warn === true, JSON.stringify(noteState));
        await page.click("#settings-close");
        await page.waitForTimeout(150);

        // Recovery: the route is gone, so the next boot loads the pair.
        await page.unroute(DIC_ROUTE);
        await page.evaluate(() => document.removeEventListener(
          "contextmenu", window.__ctxListener));
        await leaveSpell();
        await gotoNote(page, file);
        await page.waitForSelector("#viewer-content p", { timeout: 15000 });
        await page.click("#edit-toggle");
        await page.waitForFunction(() => window.NB.hybrid.isActive(),
          null, { timeout: 8000 });
        await waitSpell();
        check("T-SPELL-09: the next enter retries and owns the surface again",
          await page.evaluate(() => window.NB.spellcheck.state() === "ready" &&
            document.getElementById("viewer-content")
              .getAttribute("spellcheck") === "false"));
        await leaveSpell();
      }

      // --- Spelling review window (T-SPELL-21..30) -----------------------
      // The window opens from the last item of the Spelling block and is
      // the sixth edit window (docs/ui/spelling-review.md,
      // docs/architecture/spelling-review.md §8).
      const reviewWaitOpen = () => page.waitForSelector(
        "#spelling-review-overlay:not([hidden])", { timeout: 4000 });
      const reviewWaitClosed = () => page.waitForFunction(
        () => document.getElementById("spelling-review-overlay").hidden,
        null, { timeout: 4000 });
      const reviewInfo = () => page.evaluate(() => {
        const o = document.getElementById("spelling-review-overlay");
        const rows = Array.from(
          document.querySelectorAll("#spelling-review-tbody tr"));
        const active = document.activeElement;
        return {
          hidden: o.hidden,
          rows: rows.map((tr) => ({
            key: tr.getAttribute("data-key"),
            word: (tr.querySelector(".spelling-review-word") || {}).textContent || "",
            countSr: (tr.querySelector(".spelling-review-count .sr-only") || {}).textContent || "",
            countVisible: (tr.querySelector(
              ".spelling-review-count [aria-hidden='true']") || {}).textContent || "",
            check: (() => {
              const b = tr.querySelector(".spelling-review-check");
              return b ? { checked: b.checked, disabled: b.disabled,
                label: b.getAttribute("aria-label") } : null;
            })(),
            chips: Array.from(tr.querySelectorAll(".spelling-review-chip"))
              .map((c) => ({
                text: c.textContent, label: c.getAttribute("aria-label"),
                pressed: c.getAttribute("aria-pressed"),
                chosen: c.classList.contains("is-chosen"),
                disabled: c.disabled,
              })),
            none: tr.querySelector(".spelling-review-none")
              ? tr.querySelector(".spelling-review-none").textContent : null,
            actions: Array.from(tr.querySelectorAll(".spelling-review-rowbtn"))
              .map((b) => ({
                text: b.textContent.trim(), label: b.getAttribute("aria-label"),
                disabled: b.disabled,
              })),
          })),
          checkAll: (() => {
            const c = document.getElementById("spelling-review-check-all");
            return { checked: c.checked, indeterminate: c.indeterminate,
              disabled: c.disabled, label: c.getAttribute("aria-label") };
          })(),
          status: document.getElementById("spelling-review-status").textContent,
          noticeHidden: document.getElementById("spelling-review-notice").hidden,
          tableHidden: document.getElementById("spelling-review-table").hidden,
          emptyHidden: document.getElementById("spelling-review-empty").hidden,
          emptyText: document.getElementById("spelling-review-empty").textContent.trim(),
          ariaReadonly: document.getElementById("spelling-review-table")
            .getAttribute("aria-readonly"),
          apply: (() => {
            const b = document.getElementById("spelling-review-apply");
            return { hidden: b.hidden, disabled: b.disabled };
          })(),
          cancelDisabled: document.getElementById("spelling-review-cancel").disabled,
          undoDisabled: document.getElementById("spelling-review-undo").disabled,
          redoDisabled: document.getElementById("spelling-review-redo").disabled,
          focus: {
            id: active && active.id || "",
            key: active && active.getAttribute ? active.getAttribute("data-key") : null,
            role: active && active.getAttribute ? active.getAttribute("data-role") : null,
            index: active && active.getAttribute ? active.getAttribute("data-index") : null,
            inOverlay: !!(active && active.closest &&
              active.closest("#spelling-review-overlay")),
            inViewer: !!(active && active.closest &&
              active.closest("#viewer-content")),
          },
        };
      });
      const openReviewFrom = async (needle) => {
        await rightClickText(needle);
        const has = await page.evaluate(() => Array.from(
          document.querySelectorAll("#nb-menu button"))
          .some((b) => b.textContent.trim() === "Review spelling…"));
        if (!has) return false;
        await pickMenu("Review spelling…");
        await reviewWaitOpen();
        return true;
      };
      const closeReview = async () => {
        if (!(await page.evaluate(() =>
          document.getElementById("spelling-review-overlay").hidden))) {
          await page.click("#spelling-review-cancel");
          await reviewWaitClosed();
        }
      };

      // --- T-SPELL-21: the menu item ------------------------------------
      {
        const file = "notes/spell-review-menu.md";
        const SRC = "wrld here and zebra there.\n\n`qwert`\n";
        await enterSpellNote(file, SRC);

        await rightClickText("wrld");
        const miss = await menuState();
        const sugEnd = miss.children.indexOf("HR");
        const suggestions = miss.children.slice(0, sugEnd);
        const addAt = miss.children.indexOf("Add to dictionary");
        check("T-SPELL-21: the Spelling block ends with Review spelling… then a separator then Copy",
          !miss.hidden && suggestions.length >= 1 && suggestions.length <= 5 &&
          addAt === suggestions.length + 1 &&
          miss.children[addAt + 1] === "Ignore" &&
          miss.children[addAt + 2] === "HR" &&
          miss.children[addAt + 3] === "Review spelling…" &&
          miss.children[addAt + 4] === "HR" &&
          miss.children[addAt + 5] === "Copy",
          JSON.stringify(miss.children.slice(0, 14)));
        const lastLabels = miss.children.slice(-2);
        check("T-SPELL-21: History and Save stay the menu's last items",
          lastLabels[0].indexOf("History") === 0 &&
          lastLabels[1].indexOf("Save") === 0,
          JSON.stringify(lastLabels));
        const reviewBtn = await page.evaluate(() => {
          const b = Array.from(document.querySelectorAll("#nb-menu button"))
            .find((x) => x.textContent.trim() === "Review spelling…");
          return b ? { disabled: b.disabled,
            aria: b.getAttribute("aria-disabled") } : null;
        });
        check("T-SPELL-21: Review spelling… is a top-level enabled item",
          !!reviewBtn && reviewBtn.disabled === false && reviewBtn.aria === null,
          JSON.stringify(reviewBtn));
        await page.keyboard.press("Escape");
        await page.waitForTimeout(120);

        await rightClickText("zebra");
        const good = await menuState();
        check("T-SPELL-21: a correct word puts Review spelling… first then Copy",
          !good.hidden && good.children[0] === "Review spelling…" &&
          good.children[1] === "HR" &&
          good.children[2] === "Copy" &&
          good.children.indexOf("Add to dictionary") === -1 &&
          good.children.indexOf("Ignore") === -1,
          JSON.stringify(good.children.slice(0, 8)));
        await page.keyboard.press("Escape");
        await page.waitForTimeout(120);

        await rightClickText("qwert");
        const codeMenu = await menuState();
        check("T-SPELL-21: a code-block target puts Review spelling… first then Copy",
          !codeMenu.hidden && codeMenu.children[0] === "Review spelling…" &&
          codeMenu.children[1] === "HR" &&
          codeMenu.children[2] === "Copy" &&
          codeMenu.children.indexOf("Add to dictionary") === -1,
          JSON.stringify(codeMenu.children.slice(0, 8)));
        await page.keyboard.press("Escape");
        await page.waitForTimeout(120);

        await page.evaluate(() => {
          window.NB.app.setSpellcheck(false);
          window.NB.evt.emit("config:changed", window.NB.app.getCfg(),
            { remote: true });
        });
        await page.waitForTimeout(120);
        await rightClickText("wrld");
        const offMenu = await menuState();
        check("T-SPELL-21: the switch off removes the Review spelling… item",
          offMenu.hidden ||
          (offMenu.children.indexOf("Review spelling…") === -1 &&
           offMenu.children.indexOf("Add to dictionary") === -1),
          JSON.stringify({ hidden: offMenu.hidden,
            children: offMenu.children.slice(0, 6) }));
        await page.evaluate(() => {
          window.NB.app.setSpellcheck(true);
          window.NB.evt.emit("config:changed", window.NB.app.getCfg(),
            { remote: true });
        });
        await page.waitForTimeout(200);
        await page.keyboard.press("Escape");

        await page.evaluate(() => {
          document.documentElement.dataset.uiMode = "phone";
        });
        await rightClickText("wrld");
        const phoneMenu = await menuState();
        check("T-SPELL-21: the phone hides the Review spelling… item",
          phoneMenu.hidden ||
          phoneMenu.children.indexOf("Review spelling…") === -1,
          JSON.stringify({ hidden: phoneMenu.hidden,
            children: phoneMenu.children.slice(0, 6) }));
        const phoneOpen = await page.evaluate(() =>
          window.NB.spellingReview.open());
        check("T-SPELL-21: open() returns false on the phone",
          phoneOpen === false, "returned=" + phoneOpen);
        await page.evaluate(() => {
          window.NB.spellingReview.close();
          document.documentElement.dataset.uiMode = "desktop";
        });
        await page.waitForTimeout(100);
        await leaveSpell();
      }

      // --- T-SPELL-22: frame, table render, empty state, responsive ------
      {
        const file = "notes/spell-review-render.md";
        const SRC = "The wrld is wrld and qqqqqq ends.\n";
        await enterSpellNote(file, SRC);
        await openReviewFrom("wrld");
        const frame = await page.evaluate(() => {
          const o = document.getElementById("spelling-review-overlay");
          const modal = o.querySelector(".settings-modal");
          const header = o.querySelector(".settings-header");
          const bar = o.querySelector(".edit-bar");
          const foot = o.querySelector(".edit-footer");
          const status = document.getElementById("spelling-review-status");
          return {
            open: !o.hidden,
            title: document.getElementById("spelling-review-title").textContent.trim(),
            headerH: Math.round(header.getBoundingClientRect().height),
            barH: Math.round(bar.getBoundingClientRect().height),
            footH: Math.round(foot.getBoundingClientRect().height),
            badge: !!o.querySelector(".edit-badge"),
            winMax: !!header.querySelector(".win-max"),
            actionsChildren: o.querySelector(".edit-bar-actions").children.length,
            history: Array.from(o.querySelectorAll(".edit-bar-history button"))
              .map((b) => ({ id: b.id, disabled: b.disabled })),
            role: modal.getAttribute("role"),
            ariaModal: modal.getAttribute("aria-modal"),
            labelledby: modal.getAttribute("aria-labelledby"),
            footerButtons: Array.from(foot.querySelectorAll("button"))
              .map((b) => b.textContent.trim()),
            hint: (foot.querySelector(".te-hint") || {}).textContent || "",
            statusRole: status.getAttribute("role"),
            statusLive: status.getAttribute("aria-live"),
            statusAtomic: status.getAttribute("aria-atomic"),
            headers: Array.from(o.querySelectorAll("thead th"))
              .map((th) => ({ text: th.textContent.trim(),
                scope: th.getAttribute("scope") })),
          };
        });
        check("T-SPELL-22: the overlay opens as a dialog inside the shared edit-window frame",
          frame.open && frame.role === "dialog" && frame.ariaModal === "true" &&
          frame.labelledby === "spelling-review-title" &&
          frame.title === "Spelling review" && frame.badge === false &&
          frame.winMax === true,
          JSON.stringify(frame));
        check("T-SPELL-22: header/bar/footer keep the edit-window heights",
          Math.abs(frame.headerH - 65) <= 1 &&
          Math.abs(frame.barH - 57) <= 1 &&
          Math.abs(frame.footH - 69) <= 1,
          JSON.stringify([frame.headerH, frame.barH, frame.footH]));
        check("T-SPELL-22: the bar has a dead history pair and an empty actions slot",
          frame.history.length === 2 &&
          frame.history.every((b) => b.disabled === true) &&
          frame.actionsChildren === 0,
          JSON.stringify(frame.history));
        check("T-SPELL-22: the footer is status, hint, Cancel, Apply",
          frame.footerButtons.join(",") === "Cancel,Apply" &&
          frame.hint === "Esc cancels" &&
          frame.statusRole === "status" && frame.statusLive === "polite" &&
          frame.statusAtomic === "true",
          JSON.stringify({ buttons: frame.footerButtons, hint: frame.hint }));
        check("T-SPELL-22: four scoped column headers name Check, Word, Actions, Candidates",
          frame.headers.length === 4 &&
          frame.headers.every((h) => h.scope === "col") &&
          frame.headers.slice(1).map((h) => h.text).join(",") ===
            "Word,Actions,Candidates",
          JSON.stringify(frame.headers));

        const info = await reviewInfo();
        const wrld = info.rows.find((r) => r.key === "wrld");
        const noCand = info.rows.find((r) => r.key === "qqqqqq");
        check("T-SPELL-22: rows are one per unique spelling in document order",
          info.rows.map((r) => r.key).join(",") === "wrld,qqqqqq" &&
          info.rows.map((r) => r.word).join(",") === "wrld,qqqqqq",
          JSON.stringify(info.rows.map((r) => [r.key, r.word])));
        check("T-SPELL-22: the count is the replaceable occurrences (2× / 1×)",
          !!wrld && wrld.countVisible === "2×" &&
          wrld.countSr === "2 occurrences" &&
          noCand && noCand.countVisible === "1×" &&
          noCand.countSr === "1 occurrence",
          JSON.stringify({ wrld: wrld && [wrld.countVisible, wrld.countSr],
            noCand: noCand && [noCand.countVisible, noCand.countSr] }));
        check("T-SPELL-22: a candidate row has 1..5 chips with the first chosen",
          !!wrld && wrld.chips.length >= 1 && wrld.chips.length <= 5 &&
          wrld.chips[0].pressed === "true" && wrld.chips[0].chosen === true &&
          wrld.chips[0].label === "Replace wrld with " + wrld.chips[0].text &&
          wrld.chips.slice(1).every((c) =>
            c.pressed === "false" && !c.chosen),
          JSON.stringify(wrld && wrld.chips));
        check("T-SPELL-22: a no-candidate row shows No suggestions and a disabled checkbox",
          !!noCand && noCand.none === "No suggestions" &&
          noCand.chips.length === 0 &&
          noCand.check.disabled === true && noCand.check.checked === false &&
          noCand.actions.length === 2 &&
          noCand.actions.every((a) => a.disabled === false),
          JSON.stringify(noCand));
        check("T-SPELL-22: checkbox and row-action accessible names include the word",
          wrld && wrld.check.label === "Select wrld" &&
          wrld.actions[0].label === "Add wrld to dictionary" &&
          wrld.actions[1].label === "Ignore wrld for this session" &&
          noCand && noCand.check.label === "Select qqqqqq" &&
          noCand.actions[0].label === "Add qqqqqq to dictionary" &&
          noCand.actions[1].label === "Ignore qqqqqq for this session",
          JSON.stringify({ wrld: wrld && [wrld.check.label,
            wrld.actions.map((a) => a.label)],
            noCand: noCand && [noCand.check.label,
              noCand.actions.map((a) => a.label)] }));
        check("T-SPELL-22: the candidate group is named for the word",
          await page.evaluate(() => {
            const g = document.querySelector(
              '#spelling-review-tbody tr[data-key="wrld"] .spelling-review-candidates');
            return !!g && g.getAttribute("role") === "group" &&
              g.getAttribute("aria-label") === "Candidates for wrld";
          }));
        check("T-SPELL-22: the head checkbox starts unchecked with Select all words",
          info.checkAll.checked === false &&
          info.checkAll.indeterminate === false &&
          info.checkAll.label === "Select all words");
        check("T-SPELL-22: the opening status counts words and no-suggestion rows",
          info.status === "2 words · 1 with no suggestions",
          JSON.stringify(info.status));
        check("T-SPELL-22: initial focus is the first row's checkbox",
          info.focus.id === "" && info.focus.key === "wrld" &&
          info.focus.role === "check" && info.focus.inOverlay,
          JSON.stringify(info.focus));
        check("T-SPELL-22: opening writes nothing to the note",
          await page.evaluate(() => window.NB.hybrid.isDirty() === false &&
            /The wrld is wrld and qqqqqq ends\./.test(
              document.querySelector("#viewer-content p").textContent)));

        // Responsive: footer wrap / actions stack / hint hidden (AC15).
        await page.setViewportSize({ width: 720, height: 800 });
        await page.waitForTimeout(120);
        const at720 = await page.evaluate(() => ({
          footH: Math.round(document.querySelector(
            "#spelling-review-overlay .edit-footer").getBoundingClientRect().height),
        }));
        check("T-SPELL-22: at 720 the footer wraps",
          at720.footH > 69, JSON.stringify(at720));
        await page.setViewportSize({ width: 560, height: 800 });
        await page.waitForTimeout(120);
        const at560 = await page.evaluate(() => ({
          dir: getComputedStyle(document.querySelector(
            '#spelling-review-tbody tr[data-key="wrld"] .spelling-review-act'))
            .flexDirection,
        }));
        check("T-SPELL-22: at 560 the row actions stack",
          at560.dir === "column", JSON.stringify(at560));
        await page.setViewportSize({ width: 500, height: 800 });
        await page.waitForTimeout(180);
        const at500 = await page.evaluate(() => ({
          hint: getComputedStyle(document.querySelector(
            "#spelling-review-overlay .te-hint")).display,
          radius: getComputedStyle(document.querySelector(
            "#spelling-review-overlay .settings-modal")).borderTopLeftRadius,
        }));
        check("T-SPELL-22: at 500 the hint hides and the modal takes the 520 rule",
          at500.hint === "none" && at500.radius === "0px",
          JSON.stringify(at500));
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.waitForTimeout(200);
        await closeReview();
        await leaveSpell();
      }
      {
        const file = "notes/spell-review-nocand.md";
        const SRC = "qqqqqq only here.\n";
        await enterSpellNote(file, SRC);
        await openReviewFrom("qqqqqq");
        const info = await reviewInfo();
        check("T-SPELL-22: a disabled first checkbox focuses the row's first action",
          info.rows.length === 1 && info.rows[0].key === "qqqqqq" &&
          info.rows[0].check.disabled === true &&
          info.focus.key === "qqqqqq" && info.focus.role === "add" &&
          info.focus.inOverlay,
          JSON.stringify(info.focus));
        await closeReview();
        await leaveSpell();
      }
      {
        const file = "notes/spell-review-empty.md";
        const SRC = "Hello world only.\n";
        await enterSpellNote(file, SRC);
        const opened = await page.evaluate(() => window.NB.spellingReview.open());
        if (opened) await reviewWaitOpen();
        const info = await reviewInfo();
        check("T-SPELL-22: an empty scan hides the table and shows No misspellings found.",
          opened === true && info.rows.length === 0 &&
          info.tableHidden === true && info.emptyHidden === false &&
          info.emptyText === "No misspellings found." &&
          info.status === "0 words",
          JSON.stringify({ opened, tableHidden: info.tableHidden,
            emptyHidden: info.emptyHidden, emptyText: info.emptyText,
            status: info.status }));
        check("T-SPELL-22: the empty table focuses Cancel and leaves Apply enabled",
          info.focus.id === "spelling-review-cancel" &&
          info.apply.hidden === false && info.apply.disabled === false,
          JSON.stringify(info.focus));
        await page.click("#spelling-review-apply");
        await reviewWaitClosed();
        check("T-SPELL-22: Apply on an empty table closes as a no-op",
          await page.evaluate(() => window.NB.hybrid.isDirty() === false));
        await leaveSpell();
      }

      // --- T-SPELL-23: staged model, head checkbox, history ---------------
      {
        const file = "notes/spell-review-stage.md";
        const SRC = "wrld recieve qqqqqq here.\n";
        await enterSpellNote(file, SRC);
        await openReviewFrom("wrld");
        const initial = await reviewInfo();
        check("T-SPELL-23: three rows: two candidate rows and one no-suggestion row",
          initial.rows.map((r) => r.key).join(",") === "wrld,recieve,qqqqqq" &&
          initial.checkAll.checked === false &&
          initial.checkAll.indeterminate === false &&
          initial.undoDisabled === true && initial.redoDisabled === true,
          JSON.stringify({ rows: initial.rows.map((r) => r.key),
            head: initial.checkAll }));

        await page.click('#spelling-review-tbody tr[data-key="wrld"] .spelling-review-check');
        const one = await reviewInfo();
        check("T-SPELL-23: a row checkbox checks the row and makes the head indeterminate",
          one.rows[0].check.checked === true &&
          one.checkAll.checked === false && one.checkAll.indeterminate === true &&
          one.status === "3 words · 1 checked · 1 with no suggestions" &&
          one.undoDisabled === false,
          JSON.stringify({ status: one.status, head: one.checkAll }));
        await page.click("#spelling-review-check-all");
        const all = await reviewInfo();
        check("T-SPELL-23: the head checkbox checks every candidate row, never a no-candidate row",
          all.rows[0].check.checked === true &&
          all.rows[1].check.checked === true &&
          all.rows[2].check.disabled === true &&
          all.rows[2].check.checked === false &&
          all.checkAll.checked === true &&
          all.checkAll.indeterminate === false &&
          all.status === "3 words · 2 checked · 1 with no suggestions",
          JSON.stringify({ checks: all.rows.map((r) => r.check),
            head: all.checkAll, status: all.status }));
        await page.click("#spelling-review-check-all");
        const cleared = await reviewInfo();
        check("T-SPELL-23: a second head click clears every candidate row",
          cleared.rows[0].check.checked === false &&
          cleared.rows[1].check.checked === false &&
          cleared.checkAll.checked === false &&
          cleared.checkAll.indeterminate === false &&
          cleared.status === "3 words · 1 with no suggestions",
          JSON.stringify({ status: cleared.status, head: cleared.checkAll }));

        await page.click('#spelling-review-tbody tr[data-key="recieve"] .spelling-review-chip[data-index="1"]');
        const picked = await reviewInfo();
        const rec = picked.rows.find((r) => r.key === "recieve");
        check("T-SPELL-23: a candidate click picks it and checks the row",
          rec.check.checked === true &&
          rec.chips[1].pressed === "true" && rec.chips[1].chosen === true &&
          rec.chips[0].pressed === "false" && rec.chips[0].chosen === false &&
          picked.status === "3 words · 1 checked · 1 with no suggestions",
          JSON.stringify(rec));
        const untouched = await page.evaluate(() => ({
          text: document.querySelector("#viewer-content p").textContent,
          md: window.NB.hybrid.domToMarkdown(),
          dirty: window.NB.hybrid.isDirty(),
        }));
        check("T-SPELL-23: staging writes nothing to the note or its dirty mark",
          untouched.text.trim() === "wrld recieve qqqqqq here." &&
          untouched.md.trim() === "wrld recieve qqqqqq here." &&
          untouched.dirty === false,
          JSON.stringify(untouched));

        await page.click("#spelling-review-undo");
        await page.waitForTimeout(60);
        const undone = await reviewInfo();
        const recU = undone.rows.find((r) => r.key === "recieve");
        check("T-SPELL-23: the bar's Undo restores the row's previous choice and check",
          recU.check.checked === false &&
          recU.chips[0].pressed === "true" &&
          recU.chips[1].pressed === "false" &&
          undone.redoDisabled === false,
          JSON.stringify({ check: recU.check,
            chips: recU.chips.map((c) => c.pressed),
            redo: undone.redoDisabled }));
        await page.click("#spelling-review-redo");
        await page.waitForTimeout(60);
        const redone = await reviewInfo();
        check("T-SPELL-23: the bar's Redo reapplies the chosen candidate and check",
          redone.rows.find((r) => r.key === "recieve").check.checked === true &&
          redone.rows.find((r) => r.key === "recieve").chips[1].pressed === "true" &&
          redone.status === "3 words · 1 checked · 1 with no suggestions",
          JSON.stringify({ status: redone.status }));

        const beforeChord = await page.evaluate(() => ({
          md: window.NB.hybrid.domToMarkdown(),
          dirty: window.NB.hybrid.isDirty(),
        }));
        await page.keyboard.press("Control+z");
        await page.waitForTimeout(120);
        const afterChord = await reviewInfo();
        const afterMd = await page.evaluate(() => ({
          md: window.NB.hybrid.domToMarkdown(),
          dirty: window.NB.hybrid.isDirty(),
        }));
        check("T-SPELL-23: Ctrl+Z inside the window undoes the staged change, not the note",
          afterChord.rows.find((r) => r.key === "recieve").check.checked === false &&
          afterMd.md === beforeChord.md && afterMd.dirty === beforeChord.dirty,
          JSON.stringify({ mdSame: afterMd.md === beforeChord.md,
            dirty: afterMd.dirty,
            checked: afterChord.rows.find((r) => r.key === "recieve").check.checked }));
        await page.keyboard.press("Control+Shift+z");
        await page.waitForTimeout(120);
        const afterRedoChord = await reviewInfo();
        check("T-SPELL-23: Ctrl+Shift+Z inside the window redoes the staged change",
          afterRedoChord.rows.find((r) => r.key === "recieve").check.checked === true &&
          afterRedoChord.rows.find((r) => r.key === "recieve").chips[1].pressed === "true",
          JSON.stringify(afterRedoChord.rows.find((r) => r.key === "recieve")));
        await closeReview();
        await page.waitForTimeout(100);
        check("T-SPELL-23: Cancel leaves the note untouched",
          await page.evaluate(() => window.NB.hybrid.isDirty() === false &&
            document.querySelector("#viewer-content p").textContent.trim() ===
              "wrld recieve qqqqqq here."));
        await leaveSpell();
      }

      // --- T-SPELL-24: Apply writes every checked row in one undo step ----
      {
        const file = "notes/spell-review-apply.md";
        writeNote("notes/wrld-target.md", "Target note.\n");
        const SRC = "Hello wrld wrld here.\n\n[[wrld-target|wrld]] tail.\n\n" +
          "And recieve once qqqqqq.\n";
        await enterSpellNote(file, SRC);
        await openReviewFrom("wrld");
        const before = await reviewInfo();
        const wrldRow = before.rows.find((r) => r.key === "wrld");
        const recRow = before.rows.find((r) => r.key === "recieve");
        check("T-SPELL-24: the mixed note lists wrld (2 prose hits) and recieve",
          !!wrldRow && wrldRow.countVisible === "2×" &&
          wrldRow.chips[0].text === "world" &&
          wrldRow.chips[0].pressed === "true" &&
          !!recRow && recRow.countVisible === "1×",
          JSON.stringify({ wrld: wrldRow &&
            [wrldRow.countVisible, wrldRow.chips[0]],
            recieve: recRow && recRow.countVisible }));
        const beforeMd = await page.evaluate(() => window.NB.hybrid.domToMarkdown());
        const anchorBefore = await page.evaluate(() => {
          const a = document.querySelector("#viewer-content a[data-wikilink]");
          return a ? a.textContent : null;
        });
        check("T-SPELL-24: the wikilink anchor renders and stays non-replaceable before Apply",
          anchorBefore === "wrld" &&
          /\[\[wrld-target\|wrld\]\]/.test(beforeMd),
          JSON.stringify({ anchorBefore, md: beforeMd }));

        await page.click('#spelling-review-tbody tr[data-key="wrld"] .spelling-review-check');
        const pickedChip = await page.evaluate(() => {
          const tr = document.querySelector(
            '#spelling-review-tbody tr[data-key="recieve"]');
          const chip = Array.from(tr.querySelectorAll(".spelling-review-chip"))
            .find((c) => c.textContent === "receive") ||
            Array.from(tr.querySelectorAll(".spelling-review-chip"))
              .find((c) => c.textContent.toLowerCase() === "receive");
          if (chip) chip.click();
          return chip ? { text: chip.textContent,
            idx: chip.getAttribute("data-index") } : null;
        });
        check("T-SPELL-24: a chosen candidate (not the default) is available",
          !!pickedChip && /^receive$/i.test(pickedChip.text),
          JSON.stringify(pickedChip));
        check("T-SPELL-24: staging still writes nothing",
          await page.evaluate(() => window.NB.hybrid.isDirty() === false));
        await page.click("#spelling-review-apply");
        await reviewWaitClosed();
        await page.waitForTimeout(150);
        const after = await page.evaluate(() => {
          const ps = Array.from(document.querySelectorAll("#viewer-content p"));
          const a = document.querySelector("#viewer-content a[data-wikilink]");
          const h = window.CSS.highlights.get("nb-spelling");
          return {
            p1: ps[0] ? ps[0].textContent.trim() : "",
            p3: ps[ps.length - 1] ? ps[ps.length - 1].textContent.trim() : "",
            anchorText: a ? a.textContent : "",
            md: window.NB.hybrid.domToMarkdown(),
            dirty: window.NB.hybrid.isDirty(),
            ranges: h ? Array.from(h).map((r) => r.toString()) : [],
            focusInViewer: !!(document.activeElement &&
              document.activeElement.closest &&
              document.activeElement.closest("#viewer-content")),
          };
        });
        check("T-SPELL-24: Apply replaces the checked rows with their chosen/default candidates",
          after.p1 === "Hello world world here." &&
          after.p3 === "And receive once qqqqqq.",
          JSON.stringify({ p1: after.p1, p3: after.p3 }));
        check("T-SPELL-24: the wikilink anchor is neither replaced nor rewritten on save",
          after.anchorText === "wrld" &&
          /\[\[wrld-target\|wrld\]\]/.test(after.md) &&
          after.md.indexOf("wrld\\|") === -1,
          JSON.stringify({ anchorText: after.anchorText, md: after.md }));
        check("T-SPELL-24: Apply marks the note dirty and clears the fixed underlines",
          after.dirty === true &&
          after.ranges.filter((t) => t === "wrld").length === 1 &&
          after.ranges.indexOf("recieve") === -1,
          JSON.stringify({ dirty: after.dirty, ranges: after.ranges }));
        check("T-SPELL-24: Apply returns focus to the note", after.focusInViewer);

        await page.keyboard.press("Control+z");
        await page.waitForTimeout(250);
        const reverted = await page.evaluate(() => {
          const ps = Array.from(document.querySelectorAll("#viewer-content p"));
          return { p1: ps[0] ? ps[0].textContent.trim() : "",
            p3: ps[ps.length - 1] ? ps[ps.length - 1].textContent.trim() : "" };
        });
        check("T-SPELL-24: one note undo reverts every row of the Apply",
          reverted.p1 === "Hello wrld wrld here." &&
          reverted.p3 === "And recieve once qqqqqq.",
          JSON.stringify(reverted));
        await leaveSpell();
      }

      // --- T-SPELL-25: nothing checked / no live hit writes nothing --------
      {
        const file = "notes/spell-review-noop.md";
        const SRC = "wrld stays here.\n";
        await enterSpellNote(file, SRC);
        const posts = [];
        const onReq = (req) => {
          if (req.method() === "POST" && req.url().indexOf("/api/file") !== -1) {
            posts.push(req.url());
          }
        };
        page.on("request", onReq);
        await openReviewFrom("wrld");
        await page.click("#spelling-review-apply");
        await reviewWaitClosed();
        await page.waitForTimeout(300);
        const afterNoop = await page.evaluate(() => ({
          text: document.querySelector("#viewer-content p").textContent.trim(),
          dirty: window.NB.hybrid.isDirty(),
        }));
        check("T-SPELL-25: Apply with nothing checked closes with no write, no dirty mark",
          afterNoop.text === "wrld stays here." &&
          afterNoop.dirty === false && readNote(file) === SRC &&
          posts.length === 0,
          JSON.stringify({ afterNoop, file: readNote(file), posts }));
        await page.keyboard.press("Control+z");
        await page.waitForTimeout(200);
        check("T-SPELL-25: Apply with nothing checked adds no note undo step",
          await page.evaluate(() =>
            document.querySelector("#viewer-content p").textContent.trim() ===
              "wrld stays here."));

        await openReviewFrom("wrld");
        await page.click('#spelling-review-tbody tr[data-key="wrld"] .spelling-review-check');
        await page.evaluate(() => {
          const p = document.querySelector("#viewer-content p");
          const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
          let n;
          while ((n = walker.nextNode())) {
            if (n.data.indexOf("wrld") !== -1) {
              n.data = n.data.replace("wrld", "word");
              break;
            }
          }
        });
        await page.click("#spelling-review-apply");
        await reviewWaitClosed();
        await page.waitForTimeout(300);
        const afterGone = await page.evaluate(() => ({
          text: document.querySelector("#viewer-content p").textContent.trim(),
          dirty: window.NB.hybrid.isDirty(),
        }));
        page.off("request", onReq);
        check("T-SPELL-25: Apply with no live hit closes with no write, no dirty mark",
          afterGone.text === "word stays here." &&
          afterGone.dirty === false && readNote(file) === SRC &&
          posts.length === 0,
          JSON.stringify({ afterGone, file: readNote(file), posts }));
        await page.keyboard.press("Control+z");
        await page.waitForTimeout(150);
        check("T-SPELL-25: Apply with no live hit adds no note undo step",
          await page.evaluate(() =>
            document.querySelector("#viewer-content p").textContent.trim() ===
              "word stays here."));
        await leaveSpell();
      }

      // --- T-SPELL-26: Add to dictionary and Ignore ----------------------
      {
        const file = "notes/spell-review-add.md";
        const SRC = "zqxj and wrld.\n";
        await enterSpellNote(file, SRC);
        await openReviewFrom("wrld");
        await page.click('#spelling-review-tbody tr[data-key="wrld"] .spelling-review-check');
        const stagedAdd = await reviewInfo();
        check("T-SPELL-26: staging a row enables Undo before Add",
          stagedAdd.undoDisabled === false, "undo=" + stagedAdd.undoDisabled);
        const addPost = waitConfigPost('"zqxj"');
        // Read the status synchronously after the click (before the config
        // save's own config:changed round-trip can rescan the table).
        const added = await page.evaluate(() => {
          document.querySelector(
            '#spelling-review-tbody tr[data-key="zqxj"] [data-role="add"]').click();
          return {
            rows: Array.from(document.querySelectorAll("#spelling-review-tbody tr"))
              .map((tr) => tr.getAttribute("data-key")),
            status: document.getElementById("spelling-review-status").textContent,
            undoDisabled: document.getElementById("spelling-review-undo").disabled,
            redoDisabled: document.getElementById("spelling-review-redo").disabled,
          };
        });
        await addPost;
        await page.waitForTimeout(150);
        const addedSettled = await reviewInfo();
        const addedWords = await page.evaluate(() => ({
          words: window.NB.app.getSpellcheckWords(),
          text: document.querySelector("#viewer-content p").textContent.trim(),
          dirty: window.NB.hybrid.isDirty(),
        }));
        check("T-SPELL-26: Add to dictionary removes the row at once and reports it",
          added.rows.join(",") === "wrld" &&
          added.status === 'Added "zqxj" to dictionary.' &&
          added.undoDisabled === true && added.redoDisabled === true,
          JSON.stringify(added));
        check("T-SPELL-26: the Add message survives the window's own config save",
          addedSettled.status === 'Added "zqxj" to dictionary.',
          JSON.stringify({ status: addedSettled.status }));
        check("T-SPELL-26: Add writes spellcheckWords and never writes the note",
          addedWords.words.indexOf("zqxj") !== -1 &&
          addedWords.text === "zqxj and wrld." &&
          addedWords.dirty === false && readNote(file) === SRC,
          JSON.stringify(addedWords));
        await closeReview();
        await leaveSpell();

        await gotoNote(page, file);
        await page.waitForSelector("#viewer-content p", { timeout: 15000 });
        await page.click("#edit-toggle");
        await page.waitForFunction(() => window.NB.hybrid.isActive(), null,
          { timeout: 8000 });
        await waitSpell();
        const reloaded = await page.evaluate(() => ({
          words: window.NB.app.getSpellcheckWords(),
          rows: window.NB.spellcheck.misspellings().map((r) => r.key),
        }));
        check("T-SPELL-26: Add to dictionary survives a reload and stays out of the scan",
          reloaded.words.indexOf("zqxj") !== -1 &&
          reloaded.rows.indexOf("zqxj") === -1,
          JSON.stringify(reloaded));
        await leaveSpell();
        const clearPost = waitConfigPost('"spellcheckWords":[]');
        await page.evaluate(() => window.NB.app.setSpellcheckWords([]));
        await clearPost;
        await page.waitForTimeout(300);

        const iFile = "notes/spell-review-ignore.md";
        const ISRC = "tpyo and wrld.\n";
        await enterSpellNote(iFile, ISRC);
        await openReviewFrom("wrld");
        await page.click('#spelling-review-tbody tr[data-key="wrld"] .spelling-review-check');
        const beforeIgnore = await reviewInfo();
        check("T-SPELL-26: staging a row enables Undo before Ignore",
          beforeIgnore.undoDisabled === false);
        await page.click('#spelling-review-tbody tr[data-key="tpyo"] [data-role="ignore"]');
        await page.waitForTimeout(120);
        const ignored = await reviewInfo();
        const ignoreState = await page.evaluate(() => ({
          words: window.NB.app.getSpellcheckWords(),
          text: document.querySelector("#viewer-content p").textContent.trim(),
          dirty: window.NB.hybrid.isDirty(),
        }));
        check("T-SPELL-26: Ignore removes the row at once, reports it and resets history",
          ignored.rows.map((r) => r.key).join(",") === "wrld" &&
          ignored.status === 'Ignored "tpyo" for this session.' &&
          ignored.undoDisabled === true && ignored.redoDisabled === true,
          JSON.stringify({ rows: ignored.rows.map((r) => r.key),
            status: ignored.status, undo: ignored.undoDisabled }));
        check("T-SPELL-26: Ignore never writes the note or the dictionary",
          ignoreState.words.indexOf("tpyo") === -1 &&
          ignoreState.text === "tpyo and wrld." &&
          ignoreState.dirty === false && readNote(iFile) === ISRC,
          JSON.stringify(ignoreState));
        await closeReview();
        await openReviewFrom("wrld");
        const sameSession = await reviewInfo();
        check("T-SPELL-26: Ignore holds for the rest of the session",
          sameSession.rows.map((r) => r.key).join(",") === "wrld",
          JSON.stringify(sameSession.rows.map((r) => r.key)));
        await closeReview();
        await leaveSpell();
        await page.click("#edit-toggle");
        await page.waitForFunction(() => window.NB.hybrid.isActive(), null,
          { timeout: 8000 });
        await waitSpell();
        const reentered = await page.evaluate(() =>
          window.NB.spellcheck.misspellings().map((r) => r.key));
        check("T-SPELL-26: Ignore returns after hybrid re-entry",
          reentered.indexOf("tpyo") !== -1, JSON.stringify(reentered));
        await leaveSpell();

        // The 1,000-word cap: the oldest word drops and the status says so.
        const capFile = "notes/spell-review-cap.md";
        writeNote(capFile, "yyzzy here.\n");
        const capSeed = await page.evaluate(() => {
          const gen = (n) => {
            let s = "";
            do {
              s = String.fromCharCode(97 + (n % 26)) + s;
              n = Math.floor(n / 26);
            } while (n > 0);
            return "z" + s + "k";
          };
          const words = [];
          for (let i = 0; i < 1000; i++) words.push(gen(i));
          window.NB.app.setSpellcheckWords(words);
          return { first: words[0],
            len: window.NB.app.getSpellcheckWords().length };
        });
        await page.waitForTimeout(600);
        await gotoNote(page, capFile);
        await page.waitForSelector("#viewer-content p", { timeout: 15000 });
        await page.click("#edit-toggle");
        await page.waitForFunction(() => window.NB.hybrid.isActive(), null,
          { timeout: 8000 });
        await waitSpell();
        await openReviewFrom("yyzzy");
        const capBefore = await reviewInfo();
        check("T-SPELL-26: the cap case opens on the single row",
          capBefore.rows.map((r) => r.key).join(",") === "yyzzy",
          JSON.stringify(capBefore.rows.map((r) => r.key)));
        const capPost = waitConfigPost('"yyzzy"');
        const capAfter = await page.evaluate(() => {
          document.querySelector(
            '#spelling-review-tbody tr[data-key="yyzzy"] [data-role="add"]').click();
          return {
            status: document.getElementById("spelling-review-status").textContent,
            rows: document.querySelectorAll("#spelling-review-tbody tr").length,
            emptyHidden: document.getElementById("spelling-review-empty").hidden,
          };
        });
        await capPost;
        await page.waitForTimeout(150);
        const capState = await page.evaluate(() =>
          window.NB.app.getSpellcheckWords());
        check("T-SPELL-26: Add at the 1,000 cap reports the dropped word",
          capAfter.status ===
            'Added "yyzzy" to dictionary; the oldest word was dropped (cap 1,000).' &&
          capState.length === 1000 &&
          capState[capState.length - 1] === "yyzzy" &&
          capState[0] !== capSeed.first,
          JSON.stringify({ status: capAfter.status, len: capState.length,
            first: capState[0], seedFirst: capSeed.first,
            last: capState[999] }));
        check("T-SPELL-26: the cap row disappears and the table goes empty",
          capAfter.rows === 0 && capAfter.emptyHidden === false);
        await closeReview();
        await leaveSpell();
        const clearCapPost = waitConfigPost('"spellcheckWords":[]');
        await page.evaluate(() => window.NB.app.setSpellcheckWords([]));
        await clearCapPost;
        await page.waitForTimeout(400);
      }

      // --- T-SPELL-27: casing keeps two rows and writes the right case ----
      {
        const file = "notes/spell-review-case.md";
        const SRC = "Teh cat and teh dog. Recieve mail and recieve more.\n";
        await enterSpellNote(file, SRC);
        await openReviewFrom("Teh");
        const info = await reviewInfo();
        check("T-SPELL-27: Teh and teh are two rows in document order",
          info.rows.map((r) => r.key).join(",") === "Teh,teh,Recieve,recieve" &&
          info.rows.map((r) => r.word).join(",") === "Teh,teh,Recieve,recieve",
          JSON.stringify(info.rows.map((r) => [r.key, r.word])));
        const chipsFor = (key) => info.rows.find((r) => r.key === key)
          .chips.map((c) => c.text);
        check("T-SPELL-27: the suggestion lists mirror each row's casing",
          chipsFor("Recieve").some((t) => t === "Receive") &&
          chipsFor("recieve").some((t) => t === "receive") &&
          chipsFor("recieve").indexOf("Receive") === -1 &&
          chipsFor("Recieve").indexOf("receive") === -1,
          JSON.stringify({ Recieve: chipsFor("Recieve"),
            recieve: chipsFor("recieve") }));

        const chosen = await page.evaluate(() => {
          const clickChip = (key, pred) => {
            const tr = document.querySelector(
              '#spelling-review-tbody tr[data-key="' + key + '"]');
            const chip = Array.from(tr.querySelectorAll(".spelling-review-chip"))
              .find(pred);
            if (chip) chip.click();
            return chip ? chip.textContent : null;
          };
          return {
            teh: clickChip("Teh", (c) => c.getAttribute("data-index") === "0"),
            tehl: clickChip("teh", (c) => c.getAttribute("data-index") === "0"),
            recv: clickChip("Recieve", (c) => c.textContent === "Receive"),
            recvl: clickChip("recieve", (c) => c.textContent === "receive"),
          };
        });
        check("T-SPELL-27: each row's candidate keeps its own casing",
          !!chosen.teh && !!chosen.tehl && chosen.recv === "Receive" &&
          chosen.recvl === "receive",
          JSON.stringify(chosen));
        await page.click("#spelling-review-apply");
        await reviewWaitClosed();
        await page.waitForTimeout(150);
        const text = await paraText();
        const expected = chosen.teh + " cat and " + chosen.tehl +
          " dog. Receive mail and receive more.";
        check("T-SPELL-27: Apply writes each row's candidate with its casing intact",
          text.trim() === expected,
          JSON.stringify({ text: text.trim(), expected }));
        await page.keyboard.press("Control+z");
        await page.waitForTimeout(200);
        check("T-SPELL-27: one undo restores the original casing",
          (await paraText()).trim() ===
            "Teh cat and teh dog. Recieve mail and recieve more.");
        await leaveSpell();
      }

      // --- T-SPELL-28: wikilinks and raw HTML are not listed or rewritten --
      {
        const file = "notes/spell-review-wiki.md";
        writeNote("notes/tpyo-target.md", "Target note.\n");
        const SRC = "Hello wrld here.\n\n[[tpyo-target|tpyo]]\n\n" +
          "[[MissingPage|zqxj]]\n\n<style>.qqqqqq{color:red}</style>\n\nTail text.\n";
        await enterSpellNote(file, SRC);
        const raw = await page.evaluate(() => {
          const vc = document.getElementById("viewer-content");
          const a = vc.querySelector("a[data-wikilink]");
          const span = vc.querySelector("[data-wikilink-raw]");
          const style = vc.querySelector("style");
          return {
            anchor: !!a, anchorText: a ? a.textContent : "",
            rawSpan: !!span, rawText: span ? span.textContent : "",
            style: !!style, styleText: style ? style.textContent : "",
          };
        });
        check("T-SPELL-28: the note renders a resolved wikilink, a raw wikilink and a style block",
          raw.anchor && raw.anchorText === "tpyo" &&
          raw.rawSpan && raw.rawText.indexOf("zqxj") !== -1 &&
          raw.style && raw.styleText.indexOf("qqqqqq") !== -1,
          JSON.stringify(raw));

        await rightClickText("tpyo");
        const wikiMenu = await menuState();
        check("T-SPELL-28: a wikilink hit offers no Spelling block; Review spelling… is still first",
          !wikiMenu.hidden && wikiMenu.children[0] === "Review spelling…" &&
          wikiMenu.children[1] === "HR" &&
          wikiMenu.children[2] === "Copy" &&
          wikiMenu.children.indexOf("Add to dictionary") === -1 &&
          wikiMenu.children.indexOf("Ignore") === -1,
          JSON.stringify(wikiMenu.children.slice(0, 8)));
        await page.keyboard.press("Escape");
        await page.waitForTimeout(120);

        const scan = await page.evaluate(() => ({
          rows: window.NB.spellcheck.misspellings().map((r) => r.key),
        }));
        check("T-SPELL-28: the scan lists only the prose wrld",
          scan.rows.join(",") === "wrld", JSON.stringify(scan));
        await openReviewFrom("wrld");
        const info = await reviewInfo();
        check("T-SPELL-28: the review table lists only the prose wrld",
          info.rows.map((r) => r.key).join(",") === "wrld",
          JSON.stringify(info.rows.map((r) => r.key)));
        await page.click('#spelling-review-tbody tr[data-key="wrld"] .spelling-review-check');
        await page.click("#spelling-review-apply");
        await reviewWaitClosed();
        await page.waitForTimeout(150);
        const after = await page.evaluate(() => {
          const vc = document.getElementById("viewer-content");
          const a = vc.querySelector("a[data-wikilink]");
          const span = vc.querySelector("[data-wikilink-raw]");
          const style = vc.querySelector("style");
          return {
            prose: (vc.querySelector("p") || {}).textContent || "",
            anchorText: a ? a.textContent : "",
            rawText: span ? span.textContent : "",
            styleText: style ? style.textContent : "",
            md: window.NB.hybrid.domToMarkdown(),
          };
        });
        check("T-SPELL-28: Apply replaces the prose word only and never rewrites a wikilink",
          after.prose.trim() === "Hello world here." &&
          after.anchorText === "tpyo" &&
          after.rawText.indexOf("zqxj") !== -1 &&
          after.styleText.indexOf("qqqqqq") !== -1 &&
          /\[\[tpyo-target\|tpyo\]\]/.test(after.md) &&
          /\[\[MissingPage\|zqxj\]\]/.test(after.md),
          JSON.stringify(after));
        await leaveSpell();
      }

      // --- T-SPELL-29: stale state on lifecycle events --------------------
      {
        const file = "notes/spell-review-stale.md";
        const SRC = "wrld here.\n";
        await enterSpellNote(file, SRC);
        const checkStale = async (label) => {
          const info = await reviewInfo();
          const notice = await page.evaluate(() => {
            const n = document.getElementById("spelling-review-notice");
            return {
              hidden: n.hidden,
              h: Math.round(n.getBoundingClientRect().height),
              text: n.textContent.replace(/\s+/g, " ").trim(),
            };
          });
          check(label + ": the stale notice is shown with both lines",
            notice.hidden === false && notice.h > 0 &&
            /This note changed outside the window\./.test(notice.text) &&
            /Nothing was applied\. Cancel closes the window\./.test(notice.text),
            JSON.stringify(notice));
          check(label + ": the table is read-only and every control is disabled",
            info.ariaReadonly === "true" &&
            info.rows.every((r) => r.check.disabled === true &&
              r.chips.every((c) => c.disabled === true) &&
              r.actions.every((a) => a.disabled === true)) &&
            info.checkAll.disabled === true,
            JSON.stringify({ ro: info.ariaReadonly,
              rows: info.rows.map((r) => [r.check.disabled,
                r.chips.map((c) => c.disabled),
                r.actions.map((a) => a.disabled)]) }));
          check(label + ": history is dead, status is stale, Apply disabled, Cancel focused",
            info.undoDisabled === true && info.redoDisabled === true &&
            info.status ===
              "This note changed outside the window. Nothing was applied." &&
            info.apply.hidden === false && info.apply.disabled === true &&
            info.cancelDisabled === false &&
            info.focus.id === "spelling-review-cancel",
            JSON.stringify({ status: info.status, apply: info.apply,
              focus: info.focus, undo: info.undoDisabled }));
        };

        await openReviewFrom("wrld");
        await page.click('#spelling-review-tbody tr[data-key="wrld"] .spelling-review-check');
        const staged = await reviewInfo();
        check("T-SPELL-29: staging before stale leaves Undo live",
          staged.undoDisabled === false);
        await page.evaluate(() => window.NB.evt.emit("hybrid:rerendered"));
        await page.waitForTimeout(100);
        await checkStale("T-SPELL-29 rerendered");
        const noWrite = await page.evaluate(() => ({
          text: document.querySelector("#viewer-content p").textContent.trim(),
          dirty: window.NB.hybrid.isDirty(),
        }));
        check("T-SPELL-29: stale writes nothing and leaves the note clean",
          noWrite.text === "wrld here." && noWrite.dirty === false &&
          readNote(file) === SRC, JSON.stringify(noWrite));
        await page.evaluate(() => window.NB.evt.emit("config:changed",
          window.NB.app.getCfg(), { remote: true }));
        await page.waitForTimeout(80);
        await checkStale("T-SPELL-29 rerendered+config");
        await page.click("#spelling-review-cancel");
        await reviewWaitClosed();
        check("T-SPELL-29: Cancel from stale returns focus to the note while hybrid is active",
          await page.evaluate(() => !!(document.activeElement &&
            document.activeElement.closest &&
            document.activeElement.closest("#viewer-content"))));

        // hybrid:exited
        await openReviewFrom("wrld");
        await page.evaluate(() => window.NB.hybrid.exit(false));
        await page.waitForFunction(() => !window.NB.hybrid.isActive(), null,
          { timeout: 8000 });
        await page.waitForTimeout(100);
        await checkStale("T-SPELL-29 exited");
        await page.click("#spelling-review-cancel");
        await reviewWaitClosed();
        check("T-SPELL-29: Cancel after hybrid:exited does not refocus the note",
          await page.evaluate(() => !(document.activeElement &&
            document.activeElement.closest &&
            document.activeElement.closest("#viewer-content"))));
        await page.click("#edit-toggle");
        await page.waitForFunction(() => window.NB.hybrid.isActive(), null,
          { timeout: 8000 });
        await waitSpell();

        // A failed dictionary state.
        await openReviewFrom("wrld");
        await page.evaluate(() => {
          window.__origSpellState = window.NB.spellcheck.state;
          window.NB.spellcheck.state = () => "failed";
          window.NB.evt.emit("spellcheck:state", "failed");
        });
        await page.waitForTimeout(80);
        await checkStale("T-SPELL-29 failed dictionary");
        await page.click("#spelling-review-cancel");
        await reviewWaitClosed();
        await page.evaluate(() => {
          window.NB.spellcheck.state = window.__origSpellState;
          delete window.__origSpellState;
        });

        // A remote switch-off.
        await openReviewFrom("wrld");
        await page.evaluate(() => {
          window.NB.app.setSpellcheck(false);
          window.NB.evt.emit("config:changed", window.NB.app.getCfg(),
            { remote: true });
        });
        await page.waitForTimeout(80);
        await checkStale("T-SPELL-29 remote switch off");
        await page.click("#spelling-review-cancel");
        await reviewWaitClosed();
        const onPost = waitConfigPost('"spellcheck":true');
        await page.evaluate(() => {
          window.NB.app.setSpellcheck(true);
          window.NB.evt.emit("config:changed", window.NB.app.getCfg(),
            { remote: true });
        });
        await onPost;
        await page.waitForTimeout(400);
        await leaveSpell();
      }

      // --- T-SPELL-30: close/caret, rescan keeps state and focus ----------
      {
        const file = "notes/spell-review-rescan.md";
        const SRC = "wrld recieve here.\n";
        await enterSpellNote(file, SRC);
        await openReviewFrom("wrld");
        await page.click('#spelling-review-tbody tr[data-key="wrld"] .spelling-review-check');
        await page.click('#spelling-review-tbody tr[data-key="recieve"] .spelling-review-chip[data-index="1"]');
        const staged = await reviewInfo();
        check("T-SPELL-30: before the rescan both rows are staged and the chip has focus",
          staged.rows.find((r) => r.key === "wrld").check.checked === true &&
          staged.rows.find((r) => r.key === "recieve").check.checked === true &&
          staged.rows.find((r) => r.key === "recieve").chips[1].pressed === "true" &&
          staged.focus.key === "recieve" && staged.focus.role === "chip" &&
          staged.focus.index === "1",
          JSON.stringify({ focus: staged.focus, status: staged.status }));
        await page.evaluate(() => {
          window.NB.app.setSpellcheckWords(["wrld"]);
          window.NB.evt.emit("config:changed", window.NB.app.getCfg(),
            { remote: true });
        });
        await page.waitForTimeout(100);
        const rescanned = await reviewInfo();
        const recRow = rescanned.rows.find((r) => r.key === "recieve");
        check("T-SPELL-30: a config:changed rescan drops the gone key and keeps the surviving check and choice",
          rescanned.rows.map((r) => r.key).join(",") === "recieve" &&
          recRow.check.checked === true &&
          recRow.chips[1].pressed === "true" &&
          recRow.chips[1].chosen === true &&
          rescanned.status === "1 word · 1 checked",
          JSON.stringify({ rows: rescanned.rows.map((r) => r.key),
            checked: recRow && recRow.check.checked,
            chips: recRow && recRow.chips.map((c) => c.pressed),
            status: rescanned.status }));
        check("T-SPELL-30: the rescan preserves focus on the same control",
          rescanned.focus.key === "recieve" &&
          rescanned.focus.role === "chip" &&
          rescanned.focus.index === "1" && rescanned.focus.inOverlay,
          JSON.stringify(rescanned.focus));
        check("T-SPELL-30: the rescan resets the window history",
          rescanned.undoDisabled === true && rescanned.redoDisabled === true,
          JSON.stringify({ undo: rescanned.undoDisabled,
            redo: rescanned.redoDisabled }));
        await page.evaluate(() => {
          window.NB.app.setSpellcheckWords([]);
          window.NB.evt.emit("config:changed", window.NB.app.getCfg(),
            { remote: true });
        });
        await page.waitForTimeout(300);
        await page.keyboard.press("Escape");
        await reviewWaitClosed();
        await leaveSpell();
        await page.waitForTimeout(350);
      }
      {
        const file = "notes/spell-review-caret.md";
        const SRC = "wrld one.\n\nSecond wrld here.\n";
        await enterSpellNote(file, SRC);

        if (BROWSER === "chromium") {
          await page.evaluate(() => {
            const ps = document.querySelectorAll("#viewer-content p");
            const node = ps[1].firstChild;
            const at = node.data.indexOf("wrld") + 2;
            const r = document.createRange();
            r.setStart(node, at);
            r.collapse(true);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(r);
            window.__caretAt = at;
            document.getElementById("viewer-content").focus();
          });
          await page.keyboard.press("Shift+F10");
          await page.waitForSelector("#nb-menu:not([hidden])", { timeout: 4000 });
          await pickMenu("Review spelling…");
          await reviewWaitOpen();
          const openedByCaret = await reviewInfo();
          check("T-SPELL-30: Shift+F10 at a misspelled word opens the review window",
            openedByCaret.rows.map((r) => r.key).join(",") === "wrld",
            JSON.stringify(openedByCaret.rows.map((r) => r.key)));
          await page.keyboard.press("Escape");
          await reviewWaitClosed();
          const caretBack = await page.evaluate(() => {
            const sel = window.getSelection();
            const a = document.activeElement;
            return {
              inViewer: !!(a && a.closest && a.closest("#viewer-content")),
              ranges: sel ? sel.rangeCount : 0,
              offset: sel && sel.rangeCount ? sel.anchorOffset : -1,
              text: sel && sel.anchorNode && sel.anchorNode.parentElement
                ? sel.anchorNode.parentElement.textContent : "",
            };
          });
          check("T-SPELL-30: Cancel restores the pre-open caret and focus to the note",
            caretBack.inViewer && caretBack.ranges === 1 &&
            caretBack.offset === await page.evaluate(() => window.__caretAt) &&
            /Second wrld here\./.test(caretBack.text),
            JSON.stringify(caretBack));
        }

        // Apply returns focus and the selection to the note as well.
        await rightClickText("wrld");
        await pickMenu("Review spelling…");
        await reviewWaitOpen();
        await page.click('#spelling-review-tbody tr[data-key="wrld"] .spelling-review-check');
        await page.click("#spelling-review-apply");
        await reviewWaitClosed();
        await page.waitForTimeout(150);
        const applyFocus = await page.evaluate(() => {
          const a = document.activeElement;
          const sel = window.getSelection();
          const node = sel && sel.rangeCount ? sel.anchorNode : null;
          const host = node ? (node.nodeType === 3 ? node.parentElement : node) : null;
          return {
            inViewer: !!(a && a.closest && a.closest("#viewer-content")),
            selectionInViewer: !!(host && host.closest &&
              host.closest("#viewer-content")),
            text: Array.from(document.querySelectorAll("#viewer-content p"))
              .map((p) => p.textContent.trim()).join(" | "),
          };
        });
        check("T-SPELL-30: Apply writes the rows and returns focus and selection to the note",
          applyFocus.inViewer && applyFocus.selectionInViewer &&
          applyFocus.text === "world one. | Second world here.",
          JSON.stringify(applyFocus));
        await page.keyboard.press("Control+z");
        await page.waitForTimeout(200);

        // × / backdrop / Escape close live without a write and return focus.
        for (const [label, closer] of [
          ["header ×", () => page.click("#spelling-review-close")],
          ["backdrop", () => page.evaluate(() =>
            document.getElementById("spelling-review-overlay")
              .dispatchEvent(new MouseEvent("click", { bubbles: true })))],
          ["Escape", () => page.keyboard.press("Escape")],
        ]) {
          await rightClickText("wrld");
          await pickMenu("Review spelling…");
          await reviewWaitOpen();
          await page.click('#spelling-review-tbody tr[data-key="wrld"] .spelling-review-check');
          await closer();
          await reviewWaitClosed();
          const focus = await page.evaluate(() => ({
            inViewer: !!(document.activeElement &&
              document.activeElement.closest &&
              document.activeElement.closest("#viewer-content")),
            text: document.querySelector("#viewer-content p").textContent.trim(),
          }));
          check("T-SPELL-30: " + label + " cancels with no write and returns focus",
            focus.inViewer && focus.text === "wrld one.",
            JSON.stringify(focus));
        }
        await leaveSpell();
      }

      // --- T-SPELL-31: row context and the custom replacement field ------
      {
        const file = "notes/spell-review-context.md";
        const SRC =
          "The quick brown fox jumps over the lazy dog before you " +
          "recieve the frame from the driver and then recieve it again.\n";
        await enterSpellNote(file, SRC);
        await openReviewFrom("recieve");
        const ctx = await page.evaluate(() => {
          const tr = document.querySelector(
            '#spelling-review-tbody tr[data-key="recieve"]');
          const lines = Array.from(tr.querySelectorAll(".spelling-review-context"));
          const input = tr.querySelector(".spelling-review-custom");
          return {
            count: lines.length,
            texts: lines.map((l) => l.textContent),
            marks: lines.map((l) => {
              const m = l.querySelector("mark.spelling-review-context-hit");
              return m ? m.textContent : null;
            }),
            plain: lines.every((l) => Array.from(l.childNodes)
              .every((n) => n.nodeType === 3 || n.nodeName === "MARK")),
            more: !!tr.querySelector(".spelling-review-context-more"),
            input: input ? {
              label: input.getAttribute("aria-label"),
              placeholder: input.placeholder,
              disabled: input.disabled,
              value: input.value,
            } : null,
          };
        });
        check("T-SPELL-31: a row shows its context snippets with the word marked",
          ctx.count === 2 && ctx.marks.every((m) => m === "recieve") &&
          ctx.texts[0].indexOf("before you") !== -1 &&
          ctx.texts[0].indexOf("the frame") !== -1 &&
          ctx.texts[1].indexOf("it again") !== -1 && ctx.plain &&
          ctx.more === false,
          JSON.stringify(ctx));
        check("T-SPELL-31: the custom replacement field is named and empty on open",
          !!ctx.input &&
          ctx.input.label === "Replace recieve with a custom spelling" &&
          ctx.input.placeholder === "Custom replacement" &&
          ctx.input.disabled === false && ctx.input.value === "",
          JSON.stringify(ctx.input));

        await page.fill(
          '#spelling-review-tbody tr[data-key="recieve"] .spelling-review-custom',
          "receive");
        const typed = await page.evaluate(() => {
          const tr = document.querySelector(
            '#spelling-review-tbody tr[data-key="recieve"]');
          return {
            chips: Array.from(tr.querySelectorAll(".spelling-review-chip"))
              .map((c) => c.getAttribute("aria-pressed")),
            checked: tr.querySelector(".spelling-review-check").checked,
            status: document.getElementById("spelling-review-status").textContent,
            focusRole: document.activeElement &&
              document.activeElement.getAttribute("data-role"),
          };
        });
        check("T-SPELL-31: typing custom text checks the row and unpresses every chip",
          typed.chips.length > 0 &&
          typed.chips.every((p) => p === "false") &&
          typed.checked === true &&
          typed.status.indexOf("1 checked") !== -1 &&
          typed.focusRole === "custom",
          JSON.stringify(typed));

        await page.click("#spelling-review-apply");
        await reviewWaitClosed();
        await page.waitForTimeout(200);
        const appliedText = await page.evaluate(() =>
          document.querySelector("#viewer-content p").textContent.trim());
        check("T-SPELL-31: Apply writes the custom text over every occurrence",
          appliedText ===
            "The quick brown fox jumps over the lazy dog before you " +
            "receive the frame from the driver and then receive it again.",
          appliedText);
        await page.keyboard.press("Control+z");
        await page.waitForTimeout(200);
        const undoneText = await page.evaluate(() =>
          document.querySelector("#viewer-content p").textContent.trim());
        check("T-SPELL-31: one note undo reverts the custom replacement",
          undoneText === SRC.trim(), undoneText);
        await leaveSpell();
      }

      check("real browser spell: no uncaught page errors",
        pageErrors.length === 0, pageErrors.join(" | "));
    }

    // --- hybrid chord core: preventDefault + selection survives the dialog ---
    // AC13 is browser-only: the dialog inerts the page and takes focus, so
    // this case proves the link lands on the ORIGINAL selection after the
    // dialog closes, and that Ctrl+K never triggers the browser's own action.
    writeNote("notes/chords.md", "click here\n\nsecond para\n");
    await gotoNote(page, "notes/chords.md");
    await page.waitForSelector("#viewer-content p", { timeout: 15000 });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });

    // Record each keydown AFTER hybrid's own handler has run (bubble phase
    // on document), so defaultPrevented reflects the handler's decision.
    await page.evaluate(() => {
      window.__chordKeys = [];
      document.addEventListener("keydown", (e) => {
        window.__chordKeys.push({ code: e.code, defaultPrevented: e.defaultPrevented });
      });
    });
    const lastKey = () => page.evaluate(
      () => window.__chordKeys[window.__chordKeys.length - 1] || null);

    // Select "here" and answer the link dialog.
    await page.evaluate(() => {
      const tn = document.querySelector("#viewer-content p").firstChild;
      const r = document.createRange();
      r.setStart(tn, 6); r.setEnd(tn, 10);
      const s = window.getSelection();
      s.removeAllRanges(); s.addRange(r);
    });
    let nativePromptSeen = false;
    page.on("dialog", (d) => { nativePromptSeen = true; d.dismiss().catch(() => {}); });
    await page.keyboard.press("Control+k");
    await page.waitForSelector("#link-dialog:not([hidden])", { timeout: 5000 });
    const kKey = await lastKey();
    const dialogState = await page.evaluate(() => ({
      title: document.getElementById("link-title").value,
      url: document.getElementById("link-url").value,
      focus: document.activeElement && document.activeElement.id,
      heading: document.getElementById("link-dialog-title").textContent,
    }));
    check("real browser chords: Ctrl+K is defaultPrevented",
      kKey && kKey.defaultPrevented === true, JSON.stringify(kKey));
    check("real browser chords: the link dialog opens with the selection as Title",
      dialogState.heading === "Add link" && dialogState.title === "here" &&
      dialogState.url === "" && dialogState.focus === "link-url" &&
      nativePromptSeen === false,
      JSON.stringify(dialogState) + " prompt=" + nativePromptSeen);
    // The scheme allowlist reports inline and leaves the dialog open.
    await page.fill("#link-url", "javascript:alert(1)");
    await page.click("#link-submit");
    const refused = await page.evaluate(() => ({
      error: document.getElementById("link-error").textContent,
      open: !document.getElementById("link-dialog").hidden,
      link: !!document.querySelector("#viewer-content p a"),
    }));
    check("real browser chords: a javascript: URL is refused inline",
      refused.open && /javascript/i.test(refused.error) && !refused.link,
      JSON.stringify(refused));
    await page.fill("#link-url", "https://example.com");
    await page.click("#link-submit");
    await page.waitForFunction(
      () => document.getElementById("link-dialog").hidden === true,
      null, { timeout: 5000 });
    const linkState = await page.evaluate(() => {
      const a = document.querySelector("#viewer-content p a");
      return {
        hasLink: !!a,
        href: a && a.getAttribute("href"),
        label: a && a.textContent,
        selection: window.getSelection().toString(),
      };
    });
    check("real browser chords: the link lands on the original selection",
      linkState.hasLink && linkState.href === "https://example.com" &&
      linkState.label === "here" && linkState.selection === "here",
      JSON.stringify(linkState));

    // Ctrl+\ must preventDefault too.
    await page.evaluate(() => {
      const p = document.querySelector("#viewer-content p");
      const r = document.createRange();
      r.selectNodeContents(p);
      r.collapse(false);
      const s = window.getSelection();
      s.removeAllRanges(); s.addRange(r);
    });
    await page.keyboard.press("Control+Backslash");
    await page.waitForTimeout(120);
    const clearKey = await lastKey();
    check("real browser chords: Ctrl+\\ is defaultPrevented",
      clearKey && clearKey.code === "Backslash" && clearKey.defaultPrevented === true,
      JSON.stringify(clearKey));

    // A new chord matched on e.code: Ctrl+Shift+7 (Shift makes e.key "&")
    // must make an ordered list and type no "&".
    writeNote("notes/chordlist.md", "alpha\n");
    await closeEditBar(page, "discard", "real browser chords");
    await gotoNote(page, "notes/chordlist.md");
    await page.waitForSelector("#viewer-content p", { timeout: 15000 });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    await page.evaluate(() => {
      const p = document.querySelector("#viewer-content p");
      p.focus();
      const r = document.createRange();
      r.setStart(p.firstChild, 5);
      r.collapse(true);
      const s = window.getSelection();
      s.removeAllRanges(); s.addRange(r);
    });
    await page.keyboard.press("Control+Shift+Digit7");
    await page.waitForTimeout(150);
    const listState = await page.evaluate(() => ({
      ordered: !!document.querySelector("#viewer-content ol li"),
      text: document.querySelector("#viewer-content").textContent,
    }));
    check("real browser chords: Ctrl+Shift+7 makes an ordered list, types no '&'",
      listState.ordered && listState.text.indexOf("&") === -1,
      JSON.stringify(listState));
    check("real browser chords: no uncaught page errors",
      pageErrors.length === 0, pageErrors.join(" | "));
    await saveAndExit(page);
    await page.waitForFunction(
      () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
    check("real browser chords: the list chord saves valid Markdown",
      readNote("notes/chordlist.md").indexOf("1.  alpha") === 0,
      JSON.stringify(readNote("notes/chordlist.md")));

    // --- list clipboard: cut removes the item, paste joins the list ---
    // Native cut deletes only the selected text, which left an empty <li>
    // (with the hybrid placeholder) behind. Native paste dropped the
    // clipboard's styled <ul> inside the target item. Both diverged from
    // the re-rendered preview and from the saved Markdown.
    const CLIPBOARD_NOTE = "notes/cliplist.md";
    writeNote(CLIPBOARD_NOTE,
      "- alpha\n- bravo\n- charlie\n\nMiddle paragraph.\n\n- one\n- two\n");
    await gotoNote(page, CLIPBOARD_NOTE);
    await page.waitForSelector("#viewer-content li", { timeout: 15000 });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    await page.evaluate(() => {
      const li = [...document.querySelectorAll("#viewer-content li")]
        .find((x) => x.textContent.trim() === "bravo");
      const r = document.createRange();
      r.selectNodeContents(li);
      const s = window.getSelection();
      s.removeAllRanges(); s.addRange(r);
    });
    await page.keyboard.press("Control+x");
    await page.waitForTimeout(120);
    const cutState = await page.evaluate(() => ({
      texts: [...document.querySelectorAll("#viewer-content li")]
        .map((li) => li.textContent.replace(/\u200B/g, "")),
      empty: [...document.querySelectorAll("#viewer-content li")]
        .some((li) => li.textContent.replace(/\u200B/g, "").trim() === ""),
    }));
    check("real browser clipboard: cutting a whole item removes it",
      JSON.stringify(cutState.texts) ===
        JSON.stringify(["alpha", "charlie", "one", "two"]),
      JSON.stringify(cutState.texts));
    check("real browser clipboard: the cut leaves no empty bullet",
      cutState.empty === false, JSON.stringify(cutState));
    await saveAndExit(page);
    await page.waitForFunction(
      () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
    check("real browser clipboard: the cut saves no empty list line",
      readNote(CLIPBOARD_NOTE) ===
        "-   alpha\n-   charlie\n\nMiddle paragraph.\n\n- one\n- two\n",
      JSON.stringify(readNote(CLIPBOARD_NOTE)));

    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    await page.evaluate(() => {
      const li = [...document.querySelectorAll("#viewer-content li")]
        .find((x) => x.textContent.trim() === "two");
      li.focus();
      const r = document.createRange();
      r.selectNodeContents(li);
      r.collapse(false);
      const s = window.getSelection();
      s.removeAllRanges(); s.addRange(r);
      // A synthetic paste drives the app's own handler in every engine;
      // the trusted-clipboard path was verified in Chromium separately.
      const dt = new DataTransfer();
      dt.setData("text/html",
        '<ul style="background-color:#fff;padding-left:22.4px">' +
        '<li style="color:#1f2330"><span style="background-color:white">bravo</span></li></ul>');
      dt.setData("text/plain", "bravo");
      document.getElementById("viewer-content").dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    await page.waitForTimeout(150);
    const pasteState = await page.evaluate(() => ({
      nested: !!document.querySelector("#viewer-content li > ul"),
      styled: !!document.querySelector("#viewer-content [style]"),
      texts: [...document.querySelectorAll("#viewer-content li")]
        .map((li) => li.textContent.replace(/\u200B/g, "")),
    }));
    check("real browser clipboard: pasted items become siblings",
      pasteState.nested === false, JSON.stringify(pasteState));
    check("real browser clipboard: pasted inline styles are stripped",
      pasteState.styled === false, JSON.stringify(pasteState));
    check("real browser clipboard: the pasted text is present",
      pasteState.texts.indexOf("bravo") !== -1, JSON.stringify(pasteState.texts));
    {
      const pasteCaret = await page.evaluate(() => {
        const lis = [...document.querySelectorAll("#viewer-content li")];
        const last = lis[lis.length - 1];
        const sel = window.getSelection();
        return {
          textNode: !!sel.anchorNode && sel.anchorNode.nodeType === 3,
          inLast: !!sel.anchorNode && !!last && last.contains(sel.anchorNode),
        };
      });
      check("real browser clipboard: the paste caret sits in the pasted item's text",
        pasteCaret.textNode && pasteCaret.inLast, JSON.stringify(pasteCaret));
    }
    await saveAndExit(page);
    await page.waitForFunction(
      () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
    check("real browser clipboard: the paste saves in the list",
      readNote(CLIPBOARD_NOTE) ===
        "-   alpha\n-   charlie\n\nMiddle paragraph.\n\n-   one\n-   two\n-   bravo\n",
      JSON.stringify(readNote(CLIPBOARD_NOTE)));

    // A task checkbox is a marker, not content: cutting the item's text
    // must remove the whole item (box included), not leave a checkbox.
    const CLIPBOARD_TASK = "notes/cliptask.md";
    writeNote(CLIPBOARD_TASK, "- [ ] task one\n- [ ] task two\n");
    await gotoNote(page, CLIPBOARD_TASK);
    await page.waitForSelector("#viewer-content li", { timeout: 15000 });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    await page.evaluate(() => {
      const li = [...document.querySelectorAll("#viewer-content li")]
        .find((x) => x.textContent.trim() === "task one");
      const walker = document.createTreeWalker(li, NodeFilter.SHOW_TEXT);
      let node = null;
      while ((node = walker.nextNode())) {
        if (node.nodeValue.trim() === "task one") break;
      }
      const r = document.createRange();
      r.selectNodeContents(node);
      const s = window.getSelection();
      s.removeAllRanges(); s.addRange(r);
    });
    await page.keyboard.press("Control+x");
    await page.waitForTimeout(120);
    const taskCut = await page.evaluate(() => ({
      texts: [...document.querySelectorAll("#viewer-content li")]
        .map((li) => li.textContent.replace(/\u200B/g, "").trim()),
      boxes: document.querySelectorAll(
        '#viewer-content input[type="checkbox"]').length,
    }));
    check("real browser clipboard: cutting a task item removes its checkbox",
      JSON.stringify(taskCut.texts) === JSON.stringify(["task two"]) &&
      taskCut.boxes === 1, JSON.stringify(taskCut));
    await saveAndExit(page);
    await page.waitForFunction(
      () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
    check("real browser clipboard: the task cut saves the survivor",
      readNote(CLIPBOARD_TASK).indexOf("task one") === -1 &&
      readNote(CLIPBOARD_TASK).indexOf("- [ ] task two") !== -1,
      JSON.stringify(readNote(CLIPBOARD_TASK)));

    // A clipboard serializer may omit the implicit `type` on a checkbox.
    // Dropping that input turned a pasted task item into a plain bullet.
    {
      writeNote("notes/cliptype.md", "- [ ] keep\n");
      await gotoNote(page, "notes/cliptype.md");
      await page.waitForSelector("#viewer-content li", { timeout: 15000 });
      await page.click("#edit-toggle");
      await page.waitForFunction(
        () => document.getElementById("viewer-content")
          .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
      await page.evaluate(() => {
        const li = document.querySelector("#viewer-content li");
        li.focus();
        const r = document.createRange();
        r.selectNodeContents(li);
        r.collapse(false);
        const s = window.getSelection();
        s.removeAllRanges(); s.addRange(r);
        const dt = new DataTransfer();
        dt.setData("text/html",
          '<ul><li><input checked><p>pasted task</p></li></ul>');
        dt.setData("text/plain", "pasted task");
        document.getElementById("viewer-content").dispatchEvent(
          new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      });
      await page.waitForTimeout(120);
      const typedBox = await page.evaluate(() => {
        const lis = document.querySelectorAll("#viewer-content li");
        const last = lis[lis.length - 1];
        return {
          box: !!(last && last.querySelector('input[type="checkbox"]')),
          checked: !!(last && last.querySelector('input[type="checkbox"]:checked')),
          text: last ? last.textContent.trim() : "",
        };
      });
      check("real browser clipboard: a type-less pasted checkbox stays a checkbox",
        typedBox.box && typedBox.checked && typedBox.text === "pasted task",
        JSON.stringify(typedBox));
      await saveAndExit(page);
      await page.waitForFunction(
        () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      check("real browser clipboard: the type-less task saves as a task item",
        readNote("notes/cliptype.md").indexOf("- [x] pasted task") !== -1 &&
        readNote("notes/cliptype.md").indexOf("- [ ] keep") !== -1,
        JSON.stringify(readNote("notes/cliptype.md")));
    }

    // A paste into a task item inherits the task marker: a plain copied
    // line must not land as a dot among the checkboxes.
    {
      writeNote("notes/cliptaskinherit.md", "- [ ] keep\n");
      await gotoNote(page, "notes/cliptaskinherit.md");
      await page.waitForSelector("#viewer-content li", { timeout: 15000 });
      await page.click("#edit-toggle");
      await page.waitForFunction(
        () => document.getElementById("viewer-content")
          .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
      await page.evaluate(() => {
        const li = document.querySelector("#viewer-content li");
        li.focus();
        const r = document.createRange();
        r.selectNodeContents(li);
        r.collapse(false);
        const s = window.getSelection();
        s.removeAllRanges(); s.addRange(r);
        const dt = new DataTransfer();
        dt.setData("text/html", "<ul><li>plain item</li></ul>");
        dt.setData("text/plain", "plain item");
        document.getElementById("viewer-content").dispatchEvent(
          new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      });
      await page.waitForTimeout(120);
      const inherited = await page.evaluate(() => {
        const lis = document.querySelectorAll("#viewer-content li");
        const last = lis[lis.length - 1];
        return {
          box: !!(last && last.querySelector('input[type="checkbox"]')),
          text: last ? last.textContent.trim() : "",
        };
      });
      check("real browser clipboard: a plain paste into a task list keeps the checkbox",
        inherited.box && inherited.text === "plain item", JSON.stringify(inherited));
      await saveAndExit(page);
      await page.waitForFunction(
        () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      check("real browser clipboard: the inherited task saves with its marker",
        readNote("notes/cliptaskinherit.md").indexOf("- [ ] plain item") !== -1,
        JSON.stringify(readNote("notes/cliptaskinherit.md")));
    }

    check("real browser clipboard: no uncaught page errors",
      pageErrors.length === 0, pageErrors.join(" | "));

    // --- block-marker Backspace / forward Delete at T -----------------
    // The jsdom suite pins the DOM; only the real engine can prove that
    // forward Delete still eats the first character and that the second
    // Backspace merges natively.
    async function caretAtTextStart(selector) {
      await page.evaluate((selector) => {
        const vc = document.getElementById("viewer-content");
        const el = vc.querySelector(selector);
        vc.focus();
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let node = null;
        while (walker.nextNode()) {
          if (walker.currentNode.nodeValue.length) { node = walker.currentNode; break; }
        }
        const r = document.createRange();
        if (node) { r.setStart(node, 0); }
        else { r.selectNodeContents(el); }
        r.collapse(true);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
      }, selector);
    }

    writeNote("notes/markerdelete.md", "alpha\n\n## Beta\n\nomega\n");
    await gotoNote(page, "notes/markerdelete.md");
    await page.waitForSelector("#viewer-content h2", { timeout: 15000 });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    await caretAtTextStart("#viewer-content h2");
    await page.keyboard.press("Delete");
    {
      const state = await page.evaluate(() => {
        const h = document.querySelector("#viewer-content h2");
        const p = document.querySelector("#viewer-content p");
        return { heading: h ? h.textContent : null, firstP: p ? p.textContent : null };
      });
      check("real browser Delete at T: the heading survives",
        state.heading === "eta", JSON.stringify(state));
      check("real browser Delete at T: the first character is eaten",
        state.heading === "eta", JSON.stringify(state));
      await saveAndExit(page);
      await page.waitForFunction(
        () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      const delSaved = readNote("notes/markerdelete.md");
      check("real browser Delete at T: the save keeps the heading marker",
        delSaved.indexOf("## eta") !== -1, JSON.stringify(delSaved));
    }

    writeNote("notes/markerbackspace.md", "alpha\n\n## Beta\n\nomega\n");
    await gotoNote(page, "notes/markerbackspace.md");
    await page.waitForSelector("#viewer-content h2", { timeout: 15000 });
    await page.click("#edit-toggle");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    await caretAtTextStart("#viewer-content h2");
    await page.keyboard.press("Backspace");
    {
      const first = await page.evaluate(() => {
        const h = document.querySelector("#viewer-content h2");
        const ps = Array.from(document.querySelectorAll("#viewer-content p"))
          .map((p) => p.textContent);
        return { heading: !!h, paragraphs: ps };
      });
      check("real browser Backspace at T: the heading peels to a paragraph",
        !first.heading && first.paragraphs.indexOf("Beta") !== -1,
        JSON.stringify(first));
      await page.keyboard.press("Backspace");
      const merged = await page.evaluate(() => {
        const ps = Array.from(document.querySelectorAll("#viewer-content p"))
          .map((p) => p.textContent);
        return { paragraphs: ps, headings: document.querySelectorAll("#viewer-content h2").length };
      });
      check("real browser a second Backspace merges natively",
        merged.headings === 0 &&
        merged.paragraphs.some((t) => t.indexOf("alphaBeta") !== -1),
        JSON.stringify(merged));
      await saveAndExit(page);
      await page.waitForFunction(
        () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
      const bsSaved = readNote("notes/markerbackspace.md");
      check("real browser a second Backspace saves the merged line",
        bsSaved.indexOf("alphaBeta") !== -1 && bsSaved.indexOf("## Beta") === -1,
        JSON.stringify(bsSaved));
    }

    check("real browser marker keys: no uncaught page errors",
      pageErrors.length === 0, pageErrors.join(" | "));

    // --- the chord pair: Ctrl+E hybrid, Ctrl+Shift+E source ----------
    // Ctrl+E is the common "edit" chord, so it opens the WYSIWYG surface;
    // the source editor takes the shifted chord.
    await page.keyboard.press("Control+E");
    await page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    check("real browser chords: Ctrl+E enters hybrid mode",
      await page.evaluate(() => window.NB.hybrid.isActive()));
    await page.keyboard.press("Control+E");
    await page.waitForFunction(
      () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
    check("real browser chords: Ctrl+E leaves hybrid mode", true);
    await page.keyboard.press("Control+Shift+E");
    await page.waitForFunction(() => {
      const host = document.getElementById("cm-host");
      return !!host && !host.hidden;
    }, null, { timeout: 8000 });
    check("real browser chords: Ctrl+Shift+E opens the source editor",
      await page.evaluate(() => !document.getElementById("cm-host").hidden));
    await page.keyboard.press("Control+Shift+E");
    await page.waitForFunction(() => {
      const host = document.getElementById("cm-host");
      return !host || host.hidden;
    }, null, { timeout: 8000 });
    check("real browser chords: Ctrl+Shift+E closes the source editor",
      await page.evaluate(() => {
        const host = document.getElementById("cm-host");
        return !host || host.hidden;
      }));

    // --- saved equals viewed (I10/Q23) ------------------------------
    // The app's render of the bytes a save wrote must look like the
    // surface the bytes came from. A match changes nothing; a mismatch
    // rebuilds (unless the user typed during the POST) and says so.
    const waitEditable = () => page.waitForFunction(
      () => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
    const waitLeave = () => page.waitForFunction(
      () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
    const toastText = () => page.evaluate(() => {
      const t = document.querySelector(".toast");
      return t ? t.textContent : "";
    });
    const enterHybrid = async () => {
      await page.click("#edit-toggle");
      await waitEditable();
    };

    // (a) A touched block is canonicalized (setext -> ATX) and the render
    // still matches, so the surface must NOT be rebuilt: an untouched
    // sibling keeps its node identity.
    {
      writeNote("notes/i10setext.md", "Title\n=====\n\nbody para\n");
      await gotoNote(page, "notes/i10setext.md");
      await page.waitForSelector("#viewer-content h1", { timeout: 15000 });
      await enterHybrid();
      await caretInBlock(page, "#viewer-content h1", 0);
      await page.keyboard.press("End");
      await page.keyboard.type(" edited");
      await page.evaluate(() => {
        const p = document.querySelector("#viewer-content p");
        if (p) p.__i10Probe = true;
      });
      await page.evaluate(() => window.NB.hybrid.save());
      await page.waitForTimeout(150);
      const out = readNote("notes/i10setext.md");
      const kept = await page.evaluate(() => {
        const p = document.querySelector("#viewer-content p");
        return !!(p && p.__i10Probe);
      });
      check("real browser I10: a canonicalized edit still matches its render",
        out.indexOf("# Title edited") !== -1, JSON.stringify(out));
      check("real browser I10: a matching save does not rebuild the surface",
        kept, "the untouched block was replaced");
      check("real browser I10: a matching save says only Saved",
        (await toastText()) === "Saved", await toastText());
      await page.click("#close-edit-btn");
      await waitLeave();
    }

    // (b) Authored inline HTML survives the edit, and the file's own
    // render matches the surface the save came from.
    {
      writeNote("notes/i10html.md",
        "press <kbd>Ctrl</kbd> and <mark>this</mark>\n");
      await gotoNote(page, "notes/i10html.md");
      await page.waitForSelector("#viewer-content kbd", { timeout: 15000 });
      await enterHybrid();
      await caretInBlock(page, "#viewer-content p", 0);
      await page.keyboard.press("End");
      await page.keyboard.type("!");
      await page.evaluate(() => window.NB.hybrid.save());
      await page.waitForTimeout(150);
      const md = readNote("notes/i10html.md");
      const verdict = await page.evaluate((saved) => {
        const rc = window.NB.hybrid.renderCheck;
        return rc.verify(saved, rc.liveSignature());
      }, md);
      check("real browser I10: authored <kbd>/<mark> reach the file",
        md.indexOf("<kbd>Ctrl</kbd>") !== -1 &&
        /<mark>this!<\/mark>|<mark>this<\/mark>!/.test(md),
        JSON.stringify(md));
      check("real browser I10: the saved bytes re-render like the surface",
        verdict.match === true, JSON.stringify(verdict));
      await page.click("#close-edit-btn");
      await waitLeave();
    }

    // (c) A forced mismatch (no keystroke since the capture) rebuilds the
    // surface, keeps the scroll offset, and says so.
    {
      const lines = [];
      for (let i = 0; i < 60; i += 1) lines.push("para " + i + " text");
      writeNote("notes/i10rebuild.md", lines.join("\n\n") + "\n");
      await gotoNote(page, "notes/i10rebuild.md");
      await page.waitForSelector("#viewer-content p", { timeout: 15000 });
      await enterHybrid();
      await caretInBlock(page, "#viewer-content p", 0);
      await page.keyboard.press("End");
      await page.keyboard.type(" EDIT");
      const before = await page.evaluate(() => {
        const sc = document.getElementById("viewer-scroll");
        sc.scrollTop = 300;
        const p = document.querySelector("#viewer-content p");
        if (p) p.__i10Probe = true;
        return sc.scrollTop;
      });
      await page.evaluate(() => {
        window.__i10Verify = window.NB.hybrid.renderCheck.verify;
        window.NB.hybrid.renderCheck.verify = () => ({
          match: false, index: 0, liveKey: "live-key", savedKey: "saved-key",
        });
        return window.NB.hybrid.save();
      });
      await page.waitForTimeout(200);
      const after = await page.evaluate(() => {
        const sc = document.getElementById("viewer-scroll");
        const p = document.querySelector("#viewer-content p");
        return {
          scrollTop: sc.scrollTop,
          probeKept: !!(p && p.__i10Probe),
          firstText: p ? p.textContent : "",
        };
      });
      await page.evaluate(() => {
        window.NB.hybrid.renderCheck.verify = window.__i10Verify;
      });
      check("real browser I10: a forced mismatch rebuilds the surface",
        after.probeKept === false && /para 0 text EDIT/.test(after.firstText),
        JSON.stringify(after));
      check("real browser I10: the rebuild keeps the scroll offset",
        Math.abs(after.scrollTop - before) <= 30,
        "before=" + before + " after=" + after.scrollTop);
      check("real browser I10: the rebuild states what happened",
        /rebuilt from the file/.test(await toastText()), await toastText());
      await page.click("#close-edit-btn");
      await waitLeave();
    }

    // (d) Typing while the POST is in flight is newer than the bytes, so a
    // mismatch must NOT re-render over it; the text survives and the next
    // save writes it.
    {
      writeNote("notes/i10generation.md", "alpha\n");
      await gotoNote(page, "notes/i10generation.md");
      await page.waitForSelector("#viewer-content p", { timeout: 15000 });
      await enterHybrid();
      await caretInBlock(page, "#viewer-content p", 0);
      await page.keyboard.press("End");
      await page.keyboard.type("!");
      await page.evaluate(() => {
        const api = window.NB.api;
        const realSave = api.saveFile;
        window.__i10Save = realSave;
        api.saveFile = (p2, content) => new Promise((resolve) => {
          setTimeout(() => realSave(p2, content).then(resolve), 300);
        });
        window.__i10Verify = window.NB.hybrid.renderCheck.verify;
        window.NB.hybrid.renderCheck.verify = () => ({
          match: false, index: 0, liveKey: "live-key", savedKey: "saved-key",
        });
        window.__i10SaveDone = window.NB.hybrid.save();
      });
      await page.waitForTimeout(120);
      await page.keyboard.type("typed");
      await page.evaluate(() => window.__i10SaveDone);
      await page.waitForTimeout(200);
      const state = await page.evaluate(() => {
        const p = document.querySelector("#viewer-content p");
        return {
          text: p ? p.textContent : "",
          active: window.NB.hybrid.isActive(),
          toast: (document.querySelector(".toast") || {}).textContent || "",
        };
      });
      await page.evaluate(() => {
        window.NB.api.saveFile = window.__i10Save;
        window.NB.hybrid.renderCheck.verify = window.__i10Verify;
      });
      check("real browser I10: typing during the POST is not discarded",
        state.text === "alpha!typed" && state.active, JSON.stringify(state));
      check("real browser I10: a deferred mismatch does not claim a rebuild",
        !/rebuilt from the file/.test(state.toast), state.toast);
      await page.evaluate(() => window.NB.hybrid.save());
      await page.waitForTimeout(200);
      check("real browser I10: the next save writes the typed text",
        readNote("notes/i10generation.md").indexOf("alpha!typed") !== -1,
        JSON.stringify(readNote("notes/i10generation.md")));
      await page.click("#close-edit-btn");
      await waitLeave();
    }

    // --- Markdown debug pane -----------------------------------------
    {
      let longNote = "";
      for (let i = 0; i < 120; i += 1) {
        longNote += "Paragraph " + i +
          " with enough words to wrap when the source column is narrow.\n\n";
      }
      writeNote("notes/debugpane.md", longNote);
      await gotoNote(page, "notes/debugpane.md");
      await page.waitForSelector("#viewer-content p", { timeout: 15000 });
      await page.setViewportSize({ width: 1280, height: 800 });
      await enterHybrid();
      await page.waitForTimeout(100);

      check("real browser debug pane: toggle row visible in More at 1280",
        !(await page.isVisible("#hybrid-debug-btn")) &&
        (await page.click('[data-act="more-menu"]'), true) &&
        await page.isVisible("#hybrid-debug-btn"));
      await page.click('[data-act="more-menu"]');

      await toggleDebugPane(page);
      await page.waitForSelector("#hybrid-debug-pane:not([hidden])", { timeout: 4000 });
      check("real browser debug pane: text equals the serialization",
        await page.evaluate(() => {
          const src = document.getElementById("hybrid-debug-source");
          return src.textContent === window.NB.hybrid.domToMarkdown();
        }));
      check("real browser debug pane: the reader keeps its floor at 1280",
        await page.evaluate(() =>
          document.getElementById("viewer-content").clientWidth) >= 352);

      await caretInBlock(page, "#viewer-content p", 0);
      await page.keyboard.press("End");
      await page.keyboard.type(" probe");
      await page.waitForTimeout(200);
      check("real browser debug pane: refresh follows a real edit",
        await page.evaluate(() => document.getElementById("hybrid-debug-source")
          .textContent.includes("probe")));

      await page.evaluate(() => window.NB.hybrid.save());
      await page.waitForTimeout(250);
      const paneAfterSave = await page.evaluate(() => ({
        pane: document.getElementById("hybrid-debug-source").textContent,
        md: window.NB.hybrid.domToMarkdown(),
      }));
      check("real browser debug pane: after a save the pane equals the file",
        paneAfterSave.pane === readNote("notes/debugpane.md") &&
        paneAfterSave.md === paneAfterSave.pane,
        JSON.stringify(paneAfterSave.pane.slice(-40)));

      // Proportional sync, both directions.
      await page.evaluate(() => {
        const sc = document.getElementById("viewer-scroll");
        sc.scrollTop = (sc.scrollHeight - sc.clientHeight) * 0.5;
      });
      await page.waitForTimeout(150);
      const pageToPane = await page.evaluate(() => {
        const sc = document.getElementById("viewer-scroll");
        const pane = document.getElementById("hybrid-debug-source");
        const frac = (el) => el.scrollTop / (el.scrollHeight - el.clientHeight);
        return { page: frac(sc), pane: frac(pane) };
      });
      check("real browser debug pane: page scroll moves the pane",
        Math.abs(pageToPane.page - pageToPane.pane) < 0.05,
        JSON.stringify(pageToPane));

      await page.evaluate(() => {
        const pane = document.getElementById("hybrid-debug-source");
        pane.scrollTop = (pane.scrollHeight - pane.clientHeight) * 0.25;
      });
      await page.waitForTimeout(150);
      const paneToPage = await page.evaluate(() => {
        const sc = document.getElementById("viewer-scroll");
        const pane = document.getElementById("hybrid-debug-source");
        const frac = (el) => el.scrollTop / (el.scrollHeight - el.clientHeight);
        return { page: frac(sc), pane: frac(pane) };
      });
      check("real browser debug pane: pane scroll moves the page",
        Math.abs(paneToPage.page - paneToPage.pane) < 0.05,
        JSON.stringify(paneToPage));

      // A refresh must not move either column.
      const beforeRefresh = await page.evaluate(() => ({
        page: document.getElementById("viewer-scroll").scrollTop,
        pane: document.getElementById("hybrid-debug-source").scrollTop,
      }));
      await page.evaluate(() => window.NB.hybrid.onContentChange());
      await page.waitForTimeout(200);
      const afterRefresh = await page.evaluate(() => ({
        page: document.getElementById("viewer-scroll").scrollTop,
        pane: document.getElementById("hybrid-debug-source").scrollTop,
      }));
      check("real browser debug pane: a refresh moves neither column",
        Math.abs(afterRefresh.page - beforeRefresh.page) < 2 &&
        Math.abs(afterRefresh.pane - beforeRefresh.pane) < 2,
        JSON.stringify({ beforeRefresh, afterRefresh }));

      // The pane owns its arrows; "/" must not open Search.
      await page.focus("#hybrid-debug-source");
      const paneBefore = await page.evaluate(() =>
        document.getElementById("hybrid-debug-source").scrollTop);
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(150);
      const keyState = await page.evaluate(() => ({
        pane: document.getElementById("hybrid-debug-source").scrollTop,
        active: document.activeElement.id,
      }));
      check("real browser debug pane: ArrowDown scrolls the pane",
        keyState.pane > paneBefore, JSON.stringify(keyState));
      await page.keyboard.press("/");
      await page.waitForTimeout(100);
      check("real browser debug pane: a bare / does not take focus",
        await page.evaluate(() => document.activeElement.id) === "hybrid-debug-source");

      // Close: the page keeps its offset and the split class goes.
      const closeBefore = await page.evaluate(() =>
        document.getElementById("viewer-scroll").scrollTop);
      await toggleDebugPane(page);
      await page.waitForTimeout(100);
      const closed = await page.evaluate(() => ({
        hidden: document.getElementById("hybrid-debug-pane").hidden,
        page: document.getElementById("viewer-scroll").scrollTop,
        split: document.getElementById("edit-split").classList.contains("hybrid-debug"),
      }));
      check("real browser debug pane: close hides it and keeps the page put",
        closed.hidden && !closed.split &&
        Math.abs(closed.page - closeBefore) < 2, JSON.stringify(closed));

      await page.click("#close-edit-btn");
      await waitLeave();

      await page.setViewportSize({ width: 1139, height: 800 });
      await enterHybrid();
      check("real browser debug pane: absent at 1139",
        await page.evaluate(() => getComputedStyle(
          document.getElementById("hybrid-debug-btn")).display === "none"));
      await page.click("#close-edit-btn");
      await waitLeave();

      await page.setViewportSize({ width: 1140, height: 800 });
      await enterHybrid();
      check("real browser debug pane: present at 1140",
        await page.evaluate(() => getComputedStyle(
          document.getElementById("hybrid-debug-btn")).display !== "none"));
      await toggleDebugPane(page);
      await page.waitForTimeout(100);
      const open1140 = await page.evaluate(() => ({
        hidden: document.getElementById("hybrid-debug-pane").hidden,
        split: document.getElementById("edit-split").classList.contains("hybrid-debug"),
        width: document.getElementById("viewer-content").clientWidth,
      }));
      check("real browser debug pane: the split opens and the reader keeps its floor",
        !open1140.hidden && open1140.split && open1140.width >= 352,
        JSON.stringify(open1140));

      // Narrowing with the pane open hides it by CSS but keeps the state.
      await page.setViewportSize({ width: 1139, height: 800 });
      await page.waitForTimeout(120);
      const narrow = await page.evaluate(() => ({
        btn: getComputedStyle(document.getElementById("hybrid-debug-btn")).display,
        pane: getComputedStyle(document.getElementById("hybrid-debug-pane")).display,
        hidden: document.getElementById("hybrid-debug-pane").hidden,
      }));
      check("real browser debug pane: narrowing hides the surface, keeps the state",
        narrow.btn === "none" && narrow.pane === "none" && narrow.hidden === false,
        JSON.stringify(narrow));

      await page.setViewportSize({ width: 1140, height: 800 });
      await page.waitForTimeout(120);
      const widened = await page.evaluate(() => ({
        btn: getComputedStyle(document.getElementById("hybrid-debug-btn")).display,
        pane: getComputedStyle(document.getElementById("hybrid-debug-pane")).display,
        hidden: document.getElementById("hybrid-debug-pane").hidden,
      }));
      check("real browser debug pane: widening restores the open pane",
        widened.btn !== "none" && widened.pane !== "none" && widened.hidden === false,
        JSON.stringify(widened));

      await toggleDebugPane(page);
      await page.click("#close-edit-btn");
      await waitLeave();
      await page.setViewportSize({ width: 1280, height: 800 });
    }

    // --- list categories (docs/architecture/list-categories.md §3) ----
    {
      writeNote("notes/categorybrowser.md", "- one\n- \n- two\n");
      await gotoNote(page, "notes/categorybrowser.md");
      await page.waitForSelector("#viewer-content ul li", { timeout: 15000 });
      await enterHybrid();
      await page.evaluate(() => {
        const li = document.querySelectorAll("#viewer-content ul > li")[1];
        li.focus();
        const r = document.createRange();
        r.selectNodeContents(li);
        r.collapse(false);
        const sel = getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
      });
      await page.keyboard.type("**-- Bug --**");
      await page.waitForFunction(() => {
        const li = document.querySelectorAll("#viewer-content ul > li")[1];
        return !!li && li.hasAttribute("data-nb-category") &&
          !!li.querySelector("span.nb-list-category-title") &&
          li.querySelector("span.nb-list-category-title").textContent === "Bug";
      }, null, { timeout: 4000 }).catch(() => {});
      const catState = await page.evaluate(() => {
        const li = document.querySelectorAll("#viewer-content ul > li")[1];
        const span = li && li.querySelector("span.nb-list-category-title");
        const sel = getSelection();
        return {
          category: !!li && li.hasAttribute("data-nb-category"),
          text: span ? span.textContent : null,
          box: !!(li && li.querySelector("input")),
          caretInSpan: !!(span && sel.anchorNode &&
            (span === sel.anchorNode || span.contains(sel.anchorNode))),
        };
      });
      check("real browser category: typed source form promotes with caret at title end",
        catState.category && catState.text === "Bug" && !catState.box &&
        catState.caretInSpan, JSON.stringify(catState));
      await page.evaluate(() => window.NB.hybrid.save());
      await page.waitForTimeout(150);
      check("real browser category: save writes the canonical bold run",
        /^- \*\*-- Bug --\*\*$/m.test(readNote("notes/categorybrowser.md")),
        JSON.stringify(readNote("notes/categorybrowser.md")));

      // Merge barrier: Delete at the row before and Backspace at the row after.
      await page.evaluate(() => {
        const lis = document.querySelectorAll("#viewer-content ul > li");
        const r = document.createRange();
        r.selectNodeContents(lis[0]);
        r.collapse(false);
        const sel = getSelection();
        sel.removeAllRanges(); sel.addRange(r);
      });
      await page.keyboard.press("Delete");
      await page.waitForTimeout(80);
      await page.evaluate(() => {
        const lis = document.querySelectorAll("#viewer-content ul > li");
        const last = lis[lis.length - 1];
        const walker = document.createTreeWalker(last, NodeFilter.SHOW_TEXT);
        const tn = walker.nextNode() || last;
        const r = document.createRange();
        r.setStart(tn, 0); r.collapse(true);
        const sel = getSelection();
        sel.removeAllRanges(); sel.addRange(r);
      });
      await page.keyboard.press("Backspace");
      await page.waitForTimeout(80);
      const barrier = await page.evaluate(() => {
        const lis = Array.from(document.querySelectorAll("#viewer-content ul > li"));
        return {
          count: lis.length,
          category: lis[1].hasAttribute("data-nb-category"),
          first: lis[0].textContent.trim(),
          last: lis[2].textContent.trim(),
        };
      });
      check("real browser category: a category is a merge barrier both sides",
        barrier.count === 3 && barrier.category === true &&
        barrier.first === "one" && barrier.last === "two",
        JSON.stringify(barrier));

      // Backspace at the title start demotes in place (never lifts).
      await page.evaluate(() => {
        const span = document.querySelector(
          "#viewer-content ul > li[data-nb-category] .nb-list-category-title");
        const r = document.createRange();
        r.setStart(span.firstChild, 0);
        r.collapse(true);
        const sel = getSelection();
        sel.removeAllRanges(); sel.addRange(r);
      });
      await page.keyboard.press("Backspace");
      await page.waitForTimeout(120);
      const demoted = await page.evaluate(() => {
        const lis = Array.from(document.querySelectorAll("#viewer-content ul > li"));
        const li = lis[1];
        return {
          count: lis.length,
          category: li.hasAttribute("data-nb-category"),
          span: !!li.querySelector("span.nb-list-category-title"),
          text: li.textContent,
          inList: li.parentElement.tagName === "UL",
        };
      });
      check("real browser category: Backspace at title start demotes in place",
        demoted.count === 3 && !demoted.category && !demoted.span &&
        demoted.text === "Bug" && demoted.inList,
        JSON.stringify(demoted));

      await closeEditBar(page, "discard", "real browser category");
    }

    // --- edit-exit dialog: AC12 tab close, AC15/AC16 Revert, AC18 paint ---
    // docs/ui/edit-exit-dialog.md. jsdom covers the branch matrix; here the
    // real contentEditable exit path, the tab-close flow, the paint contract
    // and the Revert control are driven through real clicks.
    {
      const ED_NOTE = "notes/exit-dialog.md";
      const ED_BASE = "# Exit dialog\n\nbase paragraph.\n";
      writeNote(ED_NOTE, ED_BASE);
      await gotoNote(page, ED_NOTE);
      await page.waitForSelector("#viewer-content p", { timeout: 15000 });
      await page.evaluate(() => NB.app.setAutosave(false));
      const nativeSeen = [];
      const onNative = async (d) => {
        nativeSeen.push(d.type() + ": " + d.message());
        await d.dismiss();
      };
      page.on("dialog", onNative);
      const waitExitDialog = () => page.waitForSelector(
        "#edit-exit-dialog:not([hidden])", { timeout: 8000 });
      const dialogState = () => page.evaluate(() => ({
        title: document.getElementById("edit-exit-dialog-title").textContent,
        lead: document.getElementById("edit-exit-lead").textContent,
        focus: document.activeElement && document.activeElement.id,
        saveHidden: document.getElementById("edit-exit-save").hidden,
        active: window.NB.hybrid.isActive(),
      }));
      const enterEdHybrid = async () => {
        await page.click("#edit-toggle");
        await page.waitForFunction(
          () => window.NB.hybrid.isActive(), null, { timeout: 8000 });
      };
      const typeAtEnd = async (text) => {
        await caretInBlock(page, "#viewer-content p", 0);
        await page.keyboard.press("End");
        await page.keyboard.type(text);
        await page.waitForTimeout(120);
      };
      try {
        // AC2/AC6: dirty Close opens the dialog; Enter on the initial focus
        // (Keep editing) keeps the session.
        await enterEdHybrid();
        await typeAtEnd(" unsaved-one");
        await page.click("#close-edit-btn");
        await waitExitDialog();
        const st = await dialogState();
        check("real browser edit-exit: dirty Close opens the exit dialog, no native confirm",
          nativeSeen.length === 0 && st.title === "Unsaved changes" &&
          st.lead === 'You have unsaved changes in "' + ED_NOTE + '".' &&
          st.focus === "edit-exit-keep" && st.saveHidden === false,
          JSON.stringify(st) + " native=" + JSON.stringify(nativeSeen));
        await page.keyboard.press("Enter");
        await page.waitForFunction(
          () => document.getElementById("edit-exit-dialog").hidden, null,
          { timeout: 5000 });
        check("real browser edit-exit AC6: Enter on the initial focus keeps editing",
          await page.evaluate(() => NB.hybrid.isActive() &&
            /unsaved-one/.test(document.getElementById("viewer-content").textContent)) &&
          nativeSeen.length === 0,
          JSON.stringify(nativeSeen));

        // AC18: keyboard focus ring offset and the danger hover ring.
        await page.click("#close-edit-btn");
        await waitExitDialog();
        await page.keyboard.press("Tab");
        const ring = await page.evaluate(() => {
          const el = document.activeElement;
          const cs = getComputedStyle(el);
          return { id: el && el.id, style: cs.outlineStyle,
            offset: cs.outlineOffset, width: cs.outlineWidth };
        });
        check("real browser edit-exit AC18: keyboard focus ring is offset 1px",
          ring.style !== "none" && ring.offset === "1px",
          JSON.stringify(ring));
        await page.hover("#edit-exit-discard");
        const hover = await page.evaluate(() => {
          const tmp = document.createElement("span");
          tmp.style.color = "var(--danger)";
          document.body.appendChild(tmp);
          const danger = getComputedStyle(tmp).color;
          tmp.remove();
          const cs = getComputedStyle(
            document.getElementById("edit-exit-discard"));
          return { shadow: cs.boxShadow, danger, bg: cs.backgroundColor };
        });
        check("real browser edit-exit AC18: Discard hover carries the --danger inset ring",
          /inset/.test(hover.shadow) && hover.danger &&
          hover.shadow.includes(hover.danger),
          JSON.stringify(hover));
        await page.click("#edit-exit-keep");
        await page.waitForFunction(
          () => document.getElementById("edit-exit-dialog").hidden, null,
          { timeout: 5000 });

        // AC15/AC16: the Revert control in a real click.
        const revertBtn = await page.evaluate(() => {
          const b = document.getElementById("revert-edit-btn");
          const save = document.getElementById("save-btn");
          const close = document.getElementById("close-edit-btn");
          const order = Array.from(b.parentNode.children)
            .map((el) => el.id);
          return {
            visible: !b.hidden && b.offsetParent !== null,
            label: b.getAttribute("aria-label"),
            title: b.title,
            icon: !!b.querySelector('use[href="#nb-icon-refresh"]'),
            order: order.slice(order.indexOf("save-btn"),
              order.indexOf("close-edit-btn") + 1),
          };
        });
        check("real browser edit-exit AC15: Revert sits between Save and Close and is visible in hybrid",
          revertBtn.visible &&
          revertBtn.label === "Revert unsaved changes and exit edit mode" &&
          revertBtn.title === "Revert unsaved changes and exit edit mode" &&
          revertBtn.icon &&
          revertBtn.order.join(",") ===
            "save-btn,revert-edit-btn,close-edit-btn",
          JSON.stringify(revertBtn));
        await page.click("#revert-edit-btn");
        await waitExitDialog();
        const revSt = await dialogState();
        check("real browser edit-exit AC16: Revert on a dirty session opens revert mode, Save hidden",
          revSt.title === "Revert changes?" && revSt.saveHidden === true &&
          revSt.active && nativeSeen.length === 0,
          JSON.stringify(revSt));
        await page.click("#edit-exit-keep");
        await page.waitForFunction(
          () => document.getElementById("edit-exit-dialog").hidden, null,
          { timeout: 5000 });
        check("real browser edit-exit AC16: revert Keep editing focuses the note",
          await page.evaluate(() =>
            document.activeElement === document.getElementById("viewer-content")),
          await page.evaluate(() => document.activeElement &&
            document.activeElement.id));
        await page.click("#revert-edit-btn");
        await waitExitDialog();
        await page.click("#edit-exit-discard");
        await page.waitForFunction(
          () => !window.NB.hybrid.isActive(), null, { timeout: 8000 });
        await page.waitForTimeout(150);
        check("real browser edit-exit AC16: Revert discard restores the disk bytes and exits",
          readNote(ED_NOTE) === ED_BASE &&
          await page.evaluate(() => !/unsaved-one/.test(
            document.getElementById("viewer-content").textContent)) &&
          await page.evaluate(() =>
            document.getElementById("revert-edit-btn").hidden),
          JSON.stringify(readNote(ED_NOTE)));

        // AC12: closing the active dirty hybrid tab asks in the dialog.
        await enterEdHybrid();
        await typeAtEnd(" dirty-tab-discard");
        await page.locator('.tab[data-path="' + ED_NOTE + '"] .tab-close').click();
        await waitExitDialog();
        const tabDlg = await dialogState();
        check("real browser edit-exit AC12: closing a dirty hybrid tab opens the exit dialog",
          tabDlg.title === "Unsaved changes" && tabDlg.saveHidden === false &&
          await page.evaluate((p) => NB.tabs.isOpen(p), ED_NOTE) &&
          nativeSeen.length === 0,
          JSON.stringify(tabDlg));
        await page.click("#edit-exit-discard");
        await page.waitForFunction(
          (p) => !NB.tabs.isOpen(p) && !NB.hybrid.isActive(), ED_NOTE,
          { timeout: 8000 });
        await page.waitForTimeout(150);
        check("real browser edit-exit AC12: Discard reverts and closes the tab",
          readNote(ED_NOTE) === ED_BASE &&
          await page.evaluate((p) => !NB.tabs.isOpen(p), ED_NOTE),
          JSON.stringify(readNote(ED_NOTE)));

        // AC12 save branch: Save and exit writes then closes the tab.
        await gotoNote(page, ED_NOTE);
        await page.waitForSelector("#viewer-content p", { timeout: 15000 });
        await enterEdHybrid();
        await typeAtEnd(" dirty-tab-save");
        await page.locator('.tab[data-path="' + ED_NOTE + '"] .tab-close').click();
        await waitExitDialog();
        await page.click("#edit-exit-save");
        await page.waitForFunction(
          (p) => !NB.tabs.isOpen(p) && !NB.hybrid.isActive(), ED_NOTE,
          { timeout: 8000 });
        await page.waitForTimeout(200);
        check("real browser edit-exit AC12: Save and exit writes the edit and closes the tab",
          /dirty-tab-save/.test(readNote(ED_NOTE)) &&
          nativeSeen.length === 0,
          JSON.stringify(readNote(ED_NOTE)));
      } finally {
        page.off("dialog", onNative);
        await page.evaluate(() => NB.app.setAutosave(true)).catch(() => {});
        await page.waitForTimeout(400);
      }
    }

    // --- phone AC14: dialog geometry, wrapped footer, back gesture -------
    {
      const ctxPhone = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
        serviceWorkers: "block",
      });
      const page = await ctxPhone.newPage();
      const phoneErrors = [];
      page.on("pageerror", (e) => phoneErrors.push(String(e)));
      writeNote("notes/exit-phone.md", "# Phone exit\n\nphone body.\n");
      await page.goto(BASE + "/?file=" + encodeURIComponent("notes/exit-phone.md"));
      await page.waitForFunction(
        () => window.NB && window.NB.mobile && window.NB.tabs, null,
        { timeout: 20000 });
      await page.waitForFunction(
        () => /phone body/.test(
          document.getElementById("viewer-content").textContent),
        null, { timeout: 10000 });
      await page.evaluate(() => window.NB.app.setAutosave(false));
      await page.evaluate(() => window.NB.hybrid.enter());
      await page.waitForFunction(
        () => document.getElementById("viewer-content")
          .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
      await caretInBlock(page, "#viewer-content p", 0);
      await page.keyboard.press("End");
      await page.keyboard.type(" unsaved");
      await page.waitForTimeout(150);
      await page.click("#close-edit-btn");
      await page.waitForSelector("#edit-exit-dialog:not([hidden])", { timeout: 8000 });
      const geo = await page.evaluate(() => {
        const overlay = document.getElementById("edit-exit-dialog");
        const modal = overlay.querySelector(".settings-modal");
        const actions = overlay.querySelector(".settings-form-actions");
        const btns = [...actions.querySelectorAll("button")].map((b) => ({
          id: b.id,
          h: b.getBoundingClientRect().height,
          top: Math.round(b.getBoundingClientRect().top),
          right: b.getBoundingClientRect().right,
        }));
        const mr = modal.getBoundingClientRect();
        const ar = actions.getBoundingClientRect();
        return {
          width: mr.width,
          modalScrollW: modal.scrollWidth, modalClientW: modal.clientWidth,
          actionsScrollW: actions.scrollWidth, actionsClientW: actions.clientWidth,
          overlayScrollW: overlay.scrollWidth, overlayClientW: overlay.clientWidth,
          maxRight: Math.max(...btns.map((b) => b.right)),
          actionsRight: ar.right,
          btns,
          rows: [...new Set(btns.map((b) => b.top))].length,
          editOpen: document.body.classList.contains("edit-open"),
        };
      });
      check("real browser edit-exit AC14: the phone dialog is 358.8 px wide at 390",
        Math.abs(geo.width - 358.8) <= 0.5,
        JSON.stringify(geo));
      check("real browser edit-exit AC14: no horizontal overflow in the box or footer",
        geo.modalScrollW <= geo.modalClientW &&
        geo.actionsScrollW <= geo.actionsClientW &&
        geo.overlayScrollW <= geo.overlayClientW &&
        geo.maxRight <= geo.actionsRight + 0.5,
        JSON.stringify(geo));
      check("real browser edit-exit AC14: every dialog button is at least 44 px high",
        geo.btns.length === 3 && geo.btns.every((b) => b.h >= 43.5),
        JSON.stringify(geo.btns));
      check("real browser edit-exit AC14: the footer wraps the three buttons on the phone",
        geo.rows >= 2, "rows=" + geo.rows);
      check("real browser edit-exit AC14: the phone edit layer is up behind the dialog",
        geo.editOpen === true);

      // The back gesture closes the dialog (Keep editing), not the edit layer.
      await page.goBack();
      await page.waitForFunction(
        () => document.getElementById("edit-exit-dialog").hidden, null,
        { timeout: 5000 });
      const afterBack = await page.evaluate(() => ({
        active: window.NB.hybrid.isActive(),
        phone: window.NB.mobile.isOn(),
        editOpen: document.body.classList.contains("edit-open"),
        overlayOpen: !!document.querySelector(
          "body > .settings-overlay:not([hidden])"),
        text: document.getElementById("viewer-content").textContent,
      }));
      check("real browser edit-exit AC14: the back gesture closes the dialog as Keep editing, not the edit layer",
        afterBack.active && afterBack.phone && afterBack.editOpen &&
        !afterBack.overlayOpen && /unsaved/.test(afterBack.text),
        JSON.stringify(afterBack));
      await page.evaluate(() => window.NB.app.setAutosave(true));
      await page.waitForTimeout(400);
      check("real browser edit-exit AC14: no uncaught page errors on the phone",
        phoneErrors.length === 0, phoneErrors.join(" | "));
      await ctxPhone.close();
    }

    check("real browser I10: no uncaught page errors",
      pageErrors.length === 0, pageErrors.join(" | "));

    await page.screenshot({ path: path.join(tmp, "hybrid.png") });

    // --- behavior matrix (§4) -------------------------------------
    // After the suite's own page-error check, so a matrix row can never
    // change the result of an existing check; the matrix reports its own
    // page errors per row.
    await runHybridMatrix(page, pageErrors);
  } finally {
    await browser.close();
    child.kill("SIGTERM");
  }

  console.log("\nRESULT: " + (failed ? "FAIL" : "PASS") +
    "  (" + passed + " ok, " + failed + " failed)");
  if (failed) {
    console.log("--- server log tail ---\n" + serverLog.slice(-2000));
    process.exitCode = 1;
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
