/* Real-browser test for the hybrid "Edit layout" modal (layout-editor.js).
 *
 * jsdom proves the model, the verbs, the write path and the handlers; this
 * suite proves what only a real browser can: the context-menu and edit-bar
 * entries, focus containment, row/shell geometry, the pointer drag with its
 * proxy and drop line, the on-disk Apply round-trip and note-level undo, the
 * stale/exit channels, and the 720 / 390 layouts.
 *
 * Run:  node tests/browser/test_layout_editor_browser.js
 * Env:  CHROMIUM_PATH overrides the auto-detected binary.
 *       PORT sets the Flask port (default 5090).
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const playwright = require("playwright");

const PROJ = path.resolve(__dirname, "..", "..");
const PY = path.join(PROJ, ".venv_" + os.hostname(), "bin", "python");
const { findChromium } = require("./chromium");
const BROWSER_PATH = process.env.CHROMIUM_PATH || findChromium();
const PORT = Number(process.env.PORT || 5090);
const BASE = "http://127.0.0.1:" + PORT;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nb-browser-"));
const DATA = path.join(tmp, "notebook");
const CONFIG = path.join(tmp, "config");
fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(CONFIG, { recursive: true });
fs.writeFileSync(path.join(CONFIG, "config.json"), "{}");

const NOTE = "notes/layout.md";
const SOURCE =
  "# Layout note\n\n" +
  "Intro paragraph.\n\n" +
  "Setext heading\n==============\n\n" +
  "* star one\n* star two\n\n" +
  "```js\nconst x = 1;\n```\n\n" +
  "---\n\n" +
  "Final paragraph.\n";

const OTHER = "notes/other.md";
const OTHER_SOURCE = "# Other\n\nAnother note.\n";

const LONG = "notes/long.md";
const LONG_SOURCE = "# Long note\n\n" +
  Array.from({ length: 70 }, (_, i) => "Paragraph " + (i + 1) + ".")
    .join("\n\n") + "\n";

const REFUSED = "notes/refused.md";
const REFUSED_SOURCE = "[ref]: http://example.com\n\nPara [ref].\n";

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

async function enterHybrid(page) {
  await page.click("#hybrid-toggle");
  await page.waitForFunction(
    () => document.getElementById("viewer-content")
      .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
}

const rowSummaries = (page) => page.evaluate(() =>
  Array.from(document.querySelectorAll("#ly-list .ly-row"))
    .map((r) => r.querySelector(".ly-summary").textContent));
const rowTypes = (page) => page.evaluate(() =>
  Array.from(document.querySelectorAll("#ly-list .ly-row"))
    .map((r) => r.querySelector(".ly-type").textContent));
const rowIds = (page) => page.evaluate(() =>
  Array.from(document.querySelectorAll("#ly-list .ly-row"))
    .map((r) => Number(r.getAttribute("data-row-id"))));
const status = (page) => page.evaluate(() =>
  document.getElementById("layout-editor-status").textContent);

const rowPoint = (page, id, fy) => page.evaluate(([i, f]) => {
  const row = document.querySelector(
    '#ly-list .ly-row[data-row-id="' + i + '"]');
  if (!row) return null;
  const r = row.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2),
           y: Math.round(r.top + r.height * f),
           top: Math.round(r.top), bottom: Math.round(r.bottom),
           height: Math.round(r.height) };
}, [id, fy]);

const gripPoint = (page, id) => page.evaluate((i) => {
  const row = document.querySelector(
    '#ly-list .ly-row[data-row-id="' + i + '"]');
  if (!row) return null;
  const g = row.querySelector(".ly-grip");
  if (!g) return null;
  const r = g.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2),
           y: Math.round(r.top + r.height / 2),
           w: Math.round(r.width), h: Math.round(r.height),
           display: getComputedStyle(g).display };
}, id);

const dropLine = (page) => page.evaluate(() => {
  const l = document.querySelector("#layout-editor-overlay .ly-drop-line");
  if (!l) return null;
  const r = l.getBoundingClientRect();
  return {
    display: getComputedStyle(l).display,
    inScroll: !!l.parentElement &&
      l.parentElement.classList.contains("ly-scroll"),
    top: Math.round(r.top), left: Math.round(r.left),
    width: Math.round(r.width), height: Math.round(r.height),
  };
});

const proxy = (page) => page.evaluate(() => {
  const p = document.querySelector("#layout-editor-overlay .ly-proxy");
  if (!p) return null;
  const r = p.getBoundingClientRect();
  return { text: p.textContent, w: Math.round(r.width),
           h: Math.round(r.height),
           inBody: !!p.parentElement &&
             p.parentElement.classList.contains("ly-body") };
});

const dragMarks = (page) => page.evaluate(() => ({
  rows: document.querySelectorAll("#ly-list .ly-row.is-dragging").length,
  body: !!document.querySelector("#layout-editor-overlay .ly-body.is-dragging"),
  nb: document.body.classList.contains("nb-ly-drag"),
  proxy: !!document.querySelector("#layout-editor-overlay .ly-proxy"),
  line: !!document.querySelector("#layout-editor-overlay .ly-drop-line"),
}));

const noteBlocks = (page) => page.evaluate(() => {
  const label = (el) => {
    if (el.matches && el.matches(".nb-rule")) return "HR";
    const tag = el.tagName;
    if (/^H[1-6]$/.test(tag)) return "H:" + el.textContent.trim();
    if (tag === "P") return "P:" + el.textContent.trim();
    if (tag === "UL") return "UL:" + Array.from(el.querySelectorAll("li"))
      .map((li) => li.textContent.trim()).join(",");
    if (tag === "PRE") {
      const code = el.querySelector("code");
      return "PRE:" + (code ? code.textContent.trim() : el.textContent.trim());
    }
    if (tag === "HR") return "HR";
    return tag;
  };
  return Array.from(document.getElementById("viewer-content").children)
    .map(label);
});

async function openFromMenu(page) {
  await page.click("#viewer-content p", { button: "right" });
  await page.waitForSelector("#nb-menu:not([hidden])", { timeout: 4000 });
  const clicked = await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll("#nb-menu > button"))
      .find((b) => b.textContent.trim() === "Edit layout…");
    if (!btn || btn.disabled) return false;
    btn.click();
    return true;
  });
  if (!clicked) return false;
  await page.waitForSelector("#layout-editor-overlay:not([hidden])",
    { timeout: 4000 });
  return true;
}

async function openFromButton(page) {
  await page.click("#layout-editor-btn");
  await page.waitForSelector("#layout-editor-overlay:not([hidden])",
    { timeout: 4000 });
}

async function openWindow(page, rel) {
  await page.evaluate(() => {
    if (window.NB.layoutEditor.isOpen()) window.NB.layoutEditor.cancel();
    localStorage.removeItem("nb:windowGeometry");
  });
  await page.goto(BASE + "/?file=" + encodeURIComponent(rel));
  await page.waitForSelector("#viewer-content h1", { timeout: 15000 });
  await enterHybrid(page);
  await openFromButton(page);
}

async function grab(page, id, y) {
  const from = await gripPoint(page, id);
  if (!from) throw new Error("no grip for row " + id);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y + 12, { steps: 4 });
  if (typeof y === "number") await page.mouse.move(from.x, y, { steps: 8 });
  return from;
}

async function main() {
  writeNote(NOTE, SOURCE);
  writeNote(OTHER, OTHER_SOURCE);
  writeNote(REFUSED, REFUSED_SOURCE);
  writeNote(LONG, LONG_SOURCE);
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
    browser = await playwright.chromium.launch({
      headless: true,
      executablePath: BROWSER_PATH,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
  } catch (err) {
    console.error("cannot launch chromium: " + String(err).split("\n")[0]);
    console.error("Set CHROMIUM_PATH to a working binary.");
    child.kill("SIGTERM");
    process.exit(2);
  }

  try {
    await waitForServer(child);
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(String(e)));
    const filePosts = [];
    page.on("request", (req) => {
      if (req.method() === "POST" && /\/api\/file/.test(req.url())) {
        filePosts.push(req.url());
      }
    });

    await page.goto(BASE + "/?file=" + encodeURIComponent(NOTE));
    await page.waitForSelector("#viewer-content h1", { timeout: 15000 });

    // --- AC1: entries and shell ---------------------------------------
    check("real browser AC1: #layout-editor-btn is hidden in preview mode",
      await page.evaluate(() => document.getElementById("layout-editor-btn").hidden));
    await enterHybrid(page);
    check("real browser AC1: hybrid enter shows #layout-editor-btn",
      await page.evaluate(() => !document.getElementById("layout-editor-btn").hidden));

    // Right-click menu item.
    await page.click("#viewer-content p", { button: "right" });
    await page.waitForSelector("#nb-menu:not([hidden])", { timeout: 4000 });
    const menuInfo = await page.evaluate(() => {
      const kids = Array.from(document.querySelectorAll("#nb-menu > button"));
      const idx = kids.findIndex((b) => b.textContent.trim() === "Edit layout…");
      const item = kids[idx];
      return { idx: idx, disabled: item ? item.disabled : true,
               label: item ? item.textContent.trim() : null };
    });
    check("real browser AC1: the context menu offers a top-level Edit layout…",
      menuInfo.idx !== -1 && !menuInfo.disabled, JSON.stringify(menuInfo));
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll("#nb-menu > button"))
        .find((b) => b.textContent.trim() === "Edit layout…");
      if (btn) btn.click();
    });
    await page.waitForSelector("#layout-editor-overlay:not([hidden])",
      { timeout: 4000 });
    const shell = await page.evaluate(() => {
      const o = document.getElementById("layout-editor-overlay");
      const m = o.querySelector(".settings-modal");
      return {
        inBody: o.parentElement === document.body,
        modal: m && m.getAttribute("role"),
        labelledby: m && m.getAttribute("aria-labelledby"),
        title: document.getElementById("layout-editor-title").textContent,
        badge: !!o.querySelector(".edit-badge"),
        children: Array.from(m.children)
          .filter((c) => !c.classList.contains("resize-grip")).map((c) =>
          c.classList.contains("edit-header") ? "header"
            : c.classList.contains("edit-bar") ? "bar"
              : c.classList.contains("ly-body") ? "body"
                : c.classList.contains("ly-footer") ? "footer" : "?"),
        focusRow: !!(document.activeElement &&
          document.activeElement.classList.contains("ly-row")),
        rows: document.querySelectorAll("#ly-list .ly-row").length,
        tools: document.querySelectorAll("#ly-toolbar .ly-tool").length,
        status: document.getElementById("layout-editor-status").textContent,
      };
    });
    check("real browser AC2: the window is the shared labelled dialog with no badge",
      shell.inBody && shell.modal === "dialog" &&
      shell.labelledby === "layout-editor-title" &&
      shell.title === "Edit layout" && !shell.badge &&
      shell.children.join(",") === "header,bar,body,footer",
      JSON.stringify(shell));
    check("real browser AC2/AC3: seven rows, four tools and the opening status",
      shell.rows === 7 && shell.tools === 4 &&
      shell.status === "7 blocks · Block 1 of 7", JSON.stringify(shell));
    check("real browser AC15: opening focuses the first row", shell.focusRow);

    // Focus order: Shift+Tab goes to the last bar tool, Tab comes back to the
    // row, and Tab from the row lands on Cancel.
    await page.keyboard.press("Shift+Tab");
    const backFocus = await page.evaluate(() => document.activeElement.id);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    const tabToCancel = await page.evaluate(() => document.activeElement.id);
    check("real browser AC15: Shift+Tab on the row lands on the last bar tool",
      backFocus === "ly-move-bottom", backFocus);
    check("real browser AC15: Tab from the row lands on Cancel",
      tabToCancel === "layout-editor-cancel", tabToCancel);
    for (let i = 0; i < 30; i++) await page.keyboard.press("Tab");
    const trapped = await page.evaluate(() => {
      const a = document.activeElement;
      return !!(a && a.closest && a.closest("#layout-editor-overlay"));
    });
    check("real browser AC15: Tab never escapes the window", trapped);

    // Maximize / restore.
    const maxBtn = await page.evaluate(() => {
      const b = document.querySelector("#layout-editor-overlay .win-max");
      return b ? { title: b.title, label: b.getAttribute("aria-label") } : null;
    });
    await page.click("#layout-editor-overlay .win-max");
    const maximized = await page.evaluate(() =>
      document.querySelector("#layout-editor-overlay .settings-modal")
        .classList.contains("settings-modal--max"));
    await page.click("#layout-editor-overlay .win-max");
    const restored = await page.evaluate(() =>
      !document.querySelector("#layout-editor-overlay .settings-modal")
        .classList.contains("settings-modal--max"));
    check("real browser AC2: maximize/restore uses the shared window control",
      !!maxBtn && maxBtn.title === "Maximize" &&
      maxBtn.label === "Maximize" && maximized && restored,
      JSON.stringify(maxBtn));

    // Cancel from the menu returns focus to the viewer.
    await page.keyboard.press("Escape");
    await page.waitForFunction(
      () => document.getElementById("layout-editor-overlay").hidden,
      null, { timeout: 4000 });
    const menuFocus = await page.evaluate(() => document.activeElement.id);
    check("real browser AC11: Esc from a menu-opened window focuses viewer-content",
      menuFocus === "viewer-content", menuFocus);

    // Edit-bar entry and focus return to the button.
    await openFromButton(page);
    check("real browser AC1: #layout-editor-btn opens the window",
      await page.evaluate(() => window.NB.layoutEditor.isOpen()));
    await page.click("#layout-editor-cancel");
    await page.waitForFunction(
      () => document.getElementById("layout-editor-overlay").hidden,
      null, { timeout: 4000 });
    const barFocus = await page.evaluate(() => document.activeElement.id);
    check("real browser AC11: Cancel from the bar focuses #layout-editor-btn",
      barFocus === "layout-editor-btn", barFocus);

    // --- AC5: row geometry and typography ----------------------------
    await openFromButton(page);
    const geom = await rowPoint(page, 0, 0.5);
    const inner = await page.evaluate(() => {
      const row = document.querySelector('#ly-list .ly-row[data-row-id="0"]');
      const cs = getComputedStyle(row);
      const type = row.querySelector(".ly-type");
      const sum = row.querySelector(".ly-summary");
      const ts = getComputedStyle(type);
      const ss = getComputedStyle(sum);
      const grip = row.querySelector(".ly-grip").getBoundingClientRect();
      return {
        pad: cs.paddingTop + " " + cs.paddingRight + " " + cs.paddingBottom +
          " " + cs.paddingLeft,
        radius: cs.borderRadius,
        typeSize: ts.fontSize,
        sumWeight: ss.fontWeight,
        sumEllipsis: ss.textOverflow,
        sumOverflow: ss.overflow,
        sumWhite: ss.whiteSpace,
        sumTitle: sum.title,
        grip: [Math.round(grip.width), Math.round(grip.height)],
      };
    });
    check("real browser AC5: a row measures 27 px at the 1.0 root",
      !!geom && Math.abs(geom.height - 27) <= 1, JSON.stringify(geom));
    check("real browser AC5: padding 3/6, radius 4, grip 18, summary ellipsizes",
      inner.pad === "3px 6px 3px 6px" && inner.radius === "4px" &&
      inner.sumWeight === "400" && inner.sumEllipsis === "ellipsis" &&
      inner.sumOverflow === "hidden" && inner.sumWhite === "nowrap" &&
      inner.grip[0] === 18 && inner.grip[1] === 18 &&
      inner.sumTitle === "Layout note",
      JSON.stringify(inner));
    await page.evaluate(() => {
      document.documentElement.style.setProperty("--font-scale", "1.15");
    });
    const scaled = await rowPoint(page, 0, 0.5);
    await page.evaluate(() => {
      document.documentElement.style.removeProperty("--font-scale");
    });
    check("real browser AC5: at --font-scale 1.15 the row measures 30 px",
      !!scaled && scaled.height >= 29 && scaled.height <= 31,
      JSON.stringify(scaled));

    // --- AC6/AC7/AC9/AC12: moves, keyboard and history --------------
    const OPEN_ORDER = JSON.stringify([
      "Layout note", "Intro paragraph.", "Setext heading",
      "star one", "const x = 1;", "No text", "Final paragraph.",
    ]);
    check("real browser AC3: the seven rows carry type and summary",
      JSON.stringify(await rowSummaries(page)) === OPEN_ORDER &&
      (await rowTypes(page)).join(",") ===
        "Heading 1,Paragraph,Heading 1,Bulleted list,Code block · js,Rule,Paragraph",
      JSON.stringify(await rowSummaries(page)));
    const h0 = await page.evaluate(() => window.NB.layoutEditor._history());
    await page.click('#ly-list .ly-row[data-row-id="2"]');
    await page.click("#ly-move-up");
    check("real browser AC7: Move up reorders the modal rows",
      JSON.stringify(await rowIds(page)) === "[0,2,1,3,4,5,6]" &&
      JSON.stringify(await rowSummaries(page)) === JSON.stringify([
        "Layout note", "Setext heading", "Intro paragraph.",
        "star one", "const x = 1;", "No text", "Final paragraph.",
      ]) &&
      /Block 2 of 7 — Block moved to position 2/.test(await status(page)),
      JSON.stringify(await rowIds(page)) + " / " + await status(page));
    const h1 = await page.evaluate(() => window.NB.layoutEditor._history());
    check("real browser AC12: one move is one history step",
      h1.depth === h0.depth + 1 && h1.canUndo === true,
      JSON.stringify(h0) + " -> " + JSON.stringify(h1));
    await page.click("#layout-editor-undo");
    check("real browser AC12: one Undo press restores the opening order and row",
      JSON.stringify(await rowSummaries(page)) === OPEN_ORDER &&
      await page.evaluate(() => {
        const s = window.NB.layoutEditor.getState();
        const cur = document.querySelector("#ly-list .ly-row.is-current");
        return !!s && s.focusId === 0 && !!cur &&
          cur.getAttribute("data-row-id") === "0";
      }),
      JSON.stringify(await rowSummaries(page)));
    await page.click("#layout-editor-redo");
    check("real browser AC12: Redo re-applies the step",
      JSON.stringify(await rowIds(page)) === "[0,2,1,3,4,5,6]");
    await page.keyboard.press("Control+z");
    check("real browser AC12: Ctrl+Z is owned by the window when open",
      JSON.stringify(await rowSummaries(page)) === OPEN_ORDER,
      JSON.stringify(await rowSummaries(page)));
    // Alt+ArrowDown moves the focused row down.
    await page.click('#ly-list .ly-row[data-row-id="0"]');
    await page.keyboard.press("Alt+ArrowDown");
    check("real browser AC9: Alt+Down moves the current row",
      JSON.stringify(await rowIds(page)) === "[1,0,2,3,4,5,6]");
    await page.keyboard.press("Alt+ArrowUp");
    check("real browser AC9: Alt+Up reverses it",
      JSON.stringify(await rowIds(page)) === "[0,1,2,3,4,5,6]");
    await page.keyboard.press("Escape");
    await page.waitForFunction(
      () => document.getElementById("layout-editor-overlay").hidden,
      null, { timeout: 4000 });
    check("real browser AC11: Cancel after window moves leaves the note unchanged",
      JSON.stringify(await noteBlocks(page)) === JSON.stringify([
        "H:Layout note", "P:Intro paragraph.", "H:Setext heading",
        "UL:star one,star two", "PRE:const x = 1;", "HR",
        "P:Final paragraph.",
      ]), JSON.stringify(await noteBlocks(page)));

    // --- AC8: real pointer drag: proxy, drop line, heading alone -----
    await openFromButton(page);
    {
      const target = await rowPoint(page, 2, 0.25);
      const from = await gripPoint(page, 0);
      await grab(page, 0, target.y);
      const marks = await dragMarks(page);
      const pr = await proxy(page);
      const line = await dropLine(page);
      check("real browser AC8: crossing 4 px shows the proxy chip and dims the row",
        marks.rows === 1 && marks.body && marks.nb && marks.proxy &&
        !!pr && pr.inBody && pr.text === "Layout note",
        JSON.stringify(marks) + " / " + JSON.stringify(pr));
      check("real browser AC8: the drop line sits in the scroller at the slot",
        !!line && line.display !== "none" && line.inScroll &&
        line.height === 2 &&
        Math.abs(line.top - target.top) <= 4,
        JSON.stringify(line) + " / " + JSON.stringify(target));
      await page.mouse.up();
      await page.waitForTimeout(80);
      const moved = await rowSummaries(page);
      check("real browser AC8: the drop moved only the heading line",
        JSON.stringify(moved) === JSON.stringify([
          "Intro paragraph.", "Layout note", "Setext heading",
          "star one", "const x = 1;", "No text", "Final paragraph.",
        ]) && /7 blocks · Block 2 of 7 — Block moved to position 2/
          .test(await status(page)),
        JSON.stringify(moved) + " / " + await status(page));
      check("real browser AC8: the drag chrome is gone after the drop",
        (await dragMarks(page)).rows === 0 && !(await proxy(page)) &&
        !(await dropLine(page)));
      check("real browser AC8: the drop is one history step",
        (await page.evaluate(() => window.NB.layoutEditor._history().depth)) ===
          h0.depth + 1);
      // A press outside the grip starts no drag.
      const rowBody = await rowPoint(page, 0, 0.5);
      await page.mouse.move(rowBody.x, rowBody.y);
      await page.mouse.down();
      await page.mouse.move(rowBody.x, rowBody.y + 20, { steps: 4 });
      const noGrip = await dragMarks(page);
      await page.mouse.up();
      check("real browser AC8: a press outside .ly-grip starts no drag",
        noGrip.rows === 0 && !noGrip.proxy && !noGrip.line,
        JSON.stringify(noGrip));
    }
    {
      // No-op drop at the dragged row's own slot.
      await page.click("#layout-editor-cancel");
      await page.waitForFunction(
        () => document.getElementById("layout-editor-overlay").hidden,
        null, { timeout: 4000 });
      await openFromButton(page);
      const depth0 = await page.evaluate(() =>
        window.NB.layoutEditor._history().depth);
      const order0 = JSON.stringify(await rowIds(page));
      const below = await rowPoint(page, 1, 0.2);
      await grab(page, 0, below.y);
      const line = await dropLine(page);
      await page.mouse.up();
      await page.waitForTimeout(80);
      check("real browser AC8: a drop on the current slot draws no line",
        !line || line.display === "none", JSON.stringify(line));
      check("real browser AC8: a no-op drop changes nothing and adds no step",
        JSON.stringify(await rowIds(page)) === order0 &&
        (await page.evaluate(() =>
          window.NB.layoutEditor._history().depth)) === depth0 &&
        !/moved/.test(await status(page)), await status(page));
    }
    {
      // Esc during a live drag cancels the drag only.
      const order0 = JSON.stringify(await rowIds(page));
      const depth0 = await page.evaluate(() =>
        window.NB.layoutEditor._history().depth);
      const far = await rowPoint(page, 6, 0.5);
      await grab(page, 0, far.y);
      const beforeEsc = await dragMarks(page);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(40);
      const afterEsc = await dragMarks(page);
      check("real browser AC8: Esc mid-drag cancels the drag and keeps the window",
        beforeEsc.line && afterEsc.rows === 0 && !afterEsc.proxy &&
        !afterEsc.line && !afterEsc.nb &&
        await page.evaluate(() => window.NB.layoutEditor.isOpen()) &&
        JSON.stringify(await rowIds(page)) === order0 &&
        (await page.evaluate(() =>
          window.NB.layoutEditor._history().depth)) === depth0,
        JSON.stringify(beforeEsc) + " -> " + JSON.stringify(afterEsc));
      await page.mouse.up();
      await page.waitForTimeout(40);
    }
    {
      // A synthetic touch pointer never drags.
      const noTouch = await page.evaluate(() => {
        const row = document.querySelector('#ly-list .ly-row[data-row-id="0"]');
        const grip = row.querySelector(".ly-grip");
        const r = grip.getBoundingClientRect();
        const opts = {
          bubbles: true, cancelable: true, pointerId: 41,
          pointerType: "touch", button: 0,
          clientX: Math.round(r.left + r.width / 2),
          clientY: Math.round(r.top + r.height / 2),
        };
        grip.dispatchEvent(new PointerEvent("pointerdown", opts));
        const scroll = document.querySelector("#layout-editor-overlay .ly-scroll");
        scroll.dispatchEvent(new PointerEvent("pointermove",
          Object.assign({}, opts, { clientY: opts.clientY + 60 })));
        return {
          rows: document.querySelectorAll("#ly-list .ly-row.is-dragging").length,
          proxy: !!document.querySelector("#layout-editor-overlay .ly-proxy"),
        };
      });
      check("real browser AC8: a touch pointer starts no drag",
        noTouch.rows === 0 && !noTouch.proxy, JSON.stringify(noTouch));
      await page.click("#layout-editor-cancel");
      await page.waitForFunction(
        () => document.getElementById("layout-editor-overlay").hidden,
        null, { timeout: 4000 });
    }
    {
      // Ctrl+z during a live drag cancels the drag only.
      await openFromButton(page);
      const order0 = JSON.stringify(await rowIds(page));
      const depth0 = await page.evaluate(() =>
        window.NB.layoutEditor._history().depth);
      const far = await rowPoint(page, 6, 0.5);
      await grab(page, 0, far.y);
      const before = await dragMarks(page);
      await page.keyboard.press("Control+z");
      await page.waitForTimeout(60);
      const after = await dragMarks(page);
      check("real browser AC8: Ctrl+Z mid-drag cancels the drag only",
        before.line && after.rows === 0 && !after.proxy && !after.line &&
        !after.nb &&
        await page.evaluate(() => window.NB.layoutEditor.isOpen()) &&
        JSON.stringify(await rowIds(page)) === order0 &&
        (await page.evaluate(() =>
          window.NB.layoutEditor._history().depth)) === depth0,
        JSON.stringify(before) + " -> " + JSON.stringify(after));
      await page.mouse.up();
      await page.waitForTimeout(40);
    }
    {
      // pointercancel and lostpointercapture cancel a live drag the same way.
      const capturePid = () => page.evaluate(() => {
        const scroll = document.querySelector(
          "#layout-editor-overlay .ly-scroll");
        window.__lyPid = null;
        if (!window.__lyPidHooked) {
          window.__lyPidHooked = true;
          scroll.addEventListener("pointerdown", (e) => {
            window.__lyPid = e.pointerId;
          }, true);
        }
      });
      const dispatchDragCancel = (type) => page.evaluate((t) => {
        const scroll = document.querySelector(
          "#layout-editor-overlay .ly-scroll");
        scroll.dispatchEvent(new PointerEvent(t, {
          bubbles: true, pointerId: window.__lyPid,
        }));
      }, type);
      for (const type of ["pointercancel", "lostpointercapture"]) {
        const order0 = JSON.stringify(await rowIds(page));
        const depth0 = await page.evaluate(() =>
          window.NB.layoutEditor._history().depth);
        await capturePid();
        const far = await rowPoint(page, 6, 0.5);
        await grab(page, 0, far.y);
        const pid = await page.evaluate(() => window.__lyPid);
        const before = await dragMarks(page);
        await dispatchDragCancel(type);
        await page.waitForTimeout(60);
        const after = await dragMarks(page);
        check("real browser AC8: " + type + " cancels the live drag",
          !!pid && before.line && after.rows === 0 && !after.proxy &&
          !after.line && !after.nb &&
          await page.evaluate(() => window.NB.layoutEditor.isOpen()) &&
          JSON.stringify(await rowIds(page)) === order0 &&
          (await page.evaluate(() =>
            window.NB.layoutEditor._history().depth)) === depth0,
          "pid=" + pid + " " + JSON.stringify(before) + " -> " +
          JSON.stringify(after));
        await page.mouse.up();
        await page.waitForTimeout(40);
      }
      await page.click("#layout-editor-cancel");
      await page.waitForFunction(
        () => document.getElementById("layout-editor-overlay").hidden,
        null, { timeout: 4000 });
    }
    {
      // Auto-scroll runs while a drag is within 24 px of the scroller edge.
      await openWindow(page, LONG);
      const scrollBox = await page.evaluate(() => {
        const s = document.querySelector(
          "#layout-editor-overlay .ly-scroll");
        const r = s.getBoundingClientRect();
        return { top: Math.round(r.top), bottom: Math.round(r.bottom),
                 scrollTop: s.scrollTop, scrollHeight: s.scrollHeight,
                 clientHeight: s.clientHeight };
      });
      const from = await gripPoint(page, 0);
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x, from.y + 12, { steps: 4 });
      await page.mouse.move(from.x, scrollBox.bottom - 6, { steps: 8 });
      await page.waitForTimeout(250);
      const scrolled = await page.evaluate(() => {
        const s = document.querySelector(
          "#layout-editor-overlay .ly-scroll");
        return { scrollTop: s.scrollTop,
                 dragging: document.querySelectorAll(
                   "#ly-list .ly-row.is-dragging").length };
      });
      check("real browser AC8: dragging near the bottom edge auto-scrolls",
        scrollBox.scrollHeight > scrollBox.clientHeight &&
        scrollBox.scrollTop === 0 && scrolled.scrollTop > 0 &&
        scrolled.dragging === 1,
        JSON.stringify(scrollBox) + " -> " + JSON.stringify(scrolled));
      await page.mouse.up();
      await page.waitForTimeout(60);
      await page.click("#layout-editor-cancel");
      await page.waitForFunction(
        () => document.getElementById("layout-editor-overlay").hidden,
        null, { timeout: 4000 });
    }

    // --- AC10/AC11: Apply round-trip on disk, undo, no-op, Cancel ----
    {
      writeNote(NOTE, SOURCE);
      await openWindow(page, NOTE);
      await page.click('#ly-list .ly-row[data-row-id="0"]');
      await page.click("#ly-move-bottom");
      check("real browser AC10: To bottom moves the heading to the last slot",
        JSON.stringify(await rowIds(page)) === "[1,2,3,4,5,6,0]");
      const postsBefore = filePosts.length;
      await page.click("#layout-editor-apply");
      await page.waitForFunction(
        () => document.getElementById("layout-editor-overlay").hidden,
        null, { timeout: 4000 });
      const expected =
        "Intro paragraph.\n\n" +
        "Setext heading\n==============\n\n" +
        "* star one\n* star two\n\n" +
        "```js\nconst x = 1;\n```\n\n" +
        "---\n\n" +
        "Final paragraph.\n\n" +
        "# Layout note\n";
      for (let i = 0; i < 80 && readNote(NOTE) !== expected; i++) {
        await page.waitForTimeout(100);
      }
      check("real browser AC10: Apply writes the reordered note with exact block bytes",
        readNote(NOTE) === expected, JSON.stringify(readNote(NOTE)));
      check("real browser AC10: one Apply is one POST /api/file",
        filePosts.length - postsBefore === 1,
        "" + (filePosts.length - postsBefore));
      check("real browser AC10: the live DOM shows the new order after Apply",
        JSON.stringify(await noteBlocks(page)) === JSON.stringify([
          "P:Intro paragraph.", "H:Setext heading",
          "UL:star one,star two", "PRE:const x = 1;", "HR",
          "P:Final paragraph.", "H:Layout note",
        ]), JSON.stringify(await noteBlocks(page)));
      const focusAfter = await page.evaluate(() => {
        const vc = document.getElementById("viewer-content");
        const moved = vc.lastElementChild;
        const sel = window.getSelection();
        const n = sel && sel.anchorNode;
        return {
          activeIsContent: document.activeElement === vc,
          movedTag: moved ? moved.tagName : null,
          movedText: moved ? moved.textContent.trim() : null,
          anchorInMoved: !!(n && moved && (n === moved || moved.contains(n))),
          anchorOffset: sel ? sel.anchorOffset : -1,
        };
      });
      check("real browser AC10: Apply focuses the moved current block start",
        focusAfter.activeIsContent && focusAfter.movedTag === "H1" &&
        focusAfter.movedText === "Layout note" &&
        focusAfter.anchorInMoved && focusAfter.anchorOffset === 0,
        JSON.stringify(focusAfter));
      await page.keyboard.press("Control+z");
      await page.waitForTimeout(160);
      check("real browser AC10: one note-level undo restores the pre-Apply order",
        JSON.stringify(await noteBlocks(page)) === JSON.stringify([
          "H:Layout note", "P:Intro paragraph.", "H:Setext heading",
          "UL:star one,star two", "PRE:const x = 1;", "HR",
          "P:Final paragraph.",
        ]), JSON.stringify(await noteBlocks(page)));
      // Reload immediately: the file on disk still holds the reordered bytes.
      await page.goto(BASE + "/?file=" + encodeURIComponent(NOTE));
      await page.waitForSelector("#viewer-content h1", { timeout: 15000 });
      check("real browser AC10: a reload parses the saved reordered note",
        JSON.stringify(await noteBlocks(page)) === JSON.stringify([
          "P:Intro paragraph.", "H:Setext heading",
          "UL:star one,star two", "PRE:const x = 1;", "HR",
          "P:Final paragraph.", "H:Layout note",
        ]), JSON.stringify(await noteBlocks(page)));
    }
    {
      // No-op Apply sends no POST and leaves the file alone.
      writeNote(NOTE, SOURCE);
      await openWindow(page, NOTE);
      const postsBefore = filePosts.length;
      await page.click("#layout-editor-apply");
      await page.waitForFunction(
        () => document.getElementById("layout-editor-overlay").hidden,
        null, { timeout: 4000 });
      await page.waitForTimeout(700);
      check("real browser AC10: a no-op Apply sends no POST and writes nothing",
        filePosts.length === postsBefore && readNote(NOTE) === SOURCE &&
        !(await page.evaluate(() => window.NB.hybrid.isDirty())),
        "posts=" + (filePosts.length - postsBefore));
    }
    {
      // Cancel writes nothing.
      writeNote(NOTE, SOURCE);
      await openWindow(page, NOTE);
      const postsBefore = filePosts.length;
      await page.click('#ly-list .ly-row[data-row-id="0"]');
      await page.click("#ly-move-bottom");
      await page.click("#layout-editor-cancel");
      await page.waitForFunction(
        () => document.getElementById("layout-editor-overlay").hidden,
        null, { timeout: 4000 });
      await page.waitForTimeout(700);
      check("real browser AC11: Cancel writes nothing and keeps the note order",
        filePosts.length === postsBefore && readNote(NOTE) === SOURCE &&
        JSON.stringify(await noteBlocks(page)) === JSON.stringify([
          "H:Layout note", "P:Intro paragraph.", "H:Setext heading",
          "UL:star one,star two", "PRE:const x = 1;", "HR",
          "P:Final paragraph.",
        ]));
    }

    // --- AC13: stale channels and tab-switch clean close -------------
    {
      writeNote(NOTE, SOURCE);
      await openWindow(page, NOTE);
      const postsBefore = filePosts.length;
      await page.evaluate(() => {
        const vc = document.getElementById("viewer-content");
        vc.innerHTML = "<h1>External</h1><p>Changed.</p>";
        window.NB.evt.emit("hybrid:rerendered");
      });
      await page.waitForTimeout(100);
      const stale = await page.evaluate(() => {
        const n = document.getElementById("layout-editor-notice");
        const a = document.getElementById("layout-editor-apply");
        const tool = document.getElementById("ly-move-up");
        return {
          isStale: window.NB.layoutEditor.isStale(),
          notice: !n.hidden,
          h: Math.round(n.getBoundingClientRect().height),
          text: n.textContent.replace(/\s+/g, " ").trim(),
          applyHidden: a.hidden, applyDisabled: a.disabled,
          focus: document.activeElement.id,
          toolDisabled: tool.getAttribute("aria-disabled"),
          toolLabel: tool.getAttribute("aria-label"),
          status: document.getElementById("layout-editor-status").textContent,
          readOnly: document.getElementById("ly-list")
            .getAttribute("aria-readonly"),
        };
      });
      check("real browser AC13: hybrid:rerendered turns the window stale with the notice",
        stale.isStale && stale.notice && stale.h > 0 &&
        /This note changed outside the window\./.test(stale.text),
        JSON.stringify(stale));
      check("real browser AC13: stale disables Apply and every tool, focuses Cancel",
        !stale.applyHidden && stale.applyDisabled &&
        stale.focus === "layout-editor-cancel" &&
        stale.toolDisabled === "true" &&
        /This note changed outside the window\./.test(stale.toolLabel) &&
        stale.readOnly === "true" &&
        stale.status ===
          "This note changed outside the window. Nothing was applied.",
        JSON.stringify(stale));
      await page.keyboard.press("Escape");
      await page.waitForFunction(
        () => document.getElementById("layout-editor-overlay").hidden,
        null, { timeout: 4000 });
      check("real browser AC13: stale Cancel writes nothing",
        filePosts.length === postsBefore);
    }
    {
      // A top-level node replaced while open turns stale through the observer.
      writeNote(NOTE, SOURCE);
      await openWindow(page, NOTE);
      await page.evaluate(() => {
        const vc = document.getElementById("viewer-content");
        const first = vc.firstElementChild;
        const div = document.createElement("div");
        div.className = "mermaid-container";
        div.dataset.mermaid = "ok";
        div.dataset.mermaidSource = "flowchart TD";
        first.replaceWith(div);
      });
      await page.waitForTimeout(150);
      check("real browser AC13: a replaced top-level node turns the window stale",
        await page.evaluate(() => window.NB.layoutEditor.isStale()));
      await page.click("#layout-editor-cancel");
      await page.waitForFunction(
        () => document.getElementById("layout-editor-overlay").hidden,
        null, { timeout: 4000 });
    }
    {
      // Switching tabs exits hybrid and closes the window cleanly.
      writeNote(NOTE, SOURCE);
      await openWindow(page, NOTE);
      const postsBefore = filePosts.length;
      await page.evaluate(() => window.NB.tabs.open("notes/other.md"));
      await page.waitForFunction(
        () => !window.NB.layoutEditor.isOpen() &&
          document.getElementById("layout-editor-overlay").hidden,
        null, { timeout: 8000 });
      const afterSwitch = await page.evaluate(() => ({
        open: window.NB.layoutEditor.isOpen(),
        stale: window.NB.layoutEditor.isStale(),
        hidden: document.getElementById("layout-editor-overlay").hidden,
        hybrid: window.NB.hybrid.isActive(),
        activeInViewer: !!(document.activeElement &&
          document.activeElement.closest &&
          document.activeElement.closest("#viewer-content")),
      }));
      check("real browser AC13: a tab switch closes the window cleanly, not stale",
        !afterSwitch.open && !afterSwitch.stale && afterSwitch.hidden &&
        !afterSwitch.hybrid, JSON.stringify(afterSwitch));
      check("real browser AC13: the tab switch writes nothing",
        filePosts.length === postsBefore && readNote(NOTE) === SOURCE);
      await page.evaluate(() => window.NB.tabs.open("notes/layout.md"));
      await page.waitForSelector("#viewer-content h1", { timeout: 10000 });
    }

    // --- AC14: refused baseline in the real browser -------------------
    {
      await page.goto(BASE + "/?file=" + encodeURIComponent(REFUSED));
      await page.waitForSelector("#viewer-content p", { timeout: 15000 });
      await enterHybrid(page);
      const refusedBtn = await page.evaluate(() => {
        const b = document.getElementById("layout-editor-btn");
        return {
          visible: !b.hidden,
          disabled: b.getAttribute("aria-disabled"),
          label: b.getAttribute("aria-label"),
          title: b.title,
          open: window.NB.layoutEditor.open(),
          overlayHidden: document.getElementById("layout-editor-overlay").hidden,
        };
      });
      check("real browser AC14: a refused baseline disables the edit-bar entry",
        refusedBtn.visible && refusedBtn.disabled === "true" &&
        refusedBtn.label ===
          "Edit layout. This note can't be reordered safely." &&
        refusedBtn.title ===
          "Edit layout — This note can't be reordered safely." &&
        refusedBtn.open === false && refusedBtn.overlayHidden,
        JSON.stringify(refusedBtn));
      await page.click("#viewer-content p", { button: "right" });
      await page.waitForSelector("#nb-menu:not([hidden])", { timeout: 4000 });
      const refusedItem = await page.evaluate(() => {
        const b = Array.from(document.querySelectorAll("#nb-menu > button"))
          .find((x) => x.textContent.trim() === "Edit layout…");
        return b ? { disabled: b.disabled, title: b.title } : null;
      });
      check("real browser AC14: the context item is disabled with the reason",
        !!refusedItem && refusedItem.disabled &&
        refusedItem.title === "This note can't be reordered safely.",
        JSON.stringify(refusedItem));
      await page.keyboard.press("Escape");
      check("real browser AC14: the refused note's bytes are untouched",
        readNote(REFUSED) === REFUSED_SOURCE);
    }

    // --- AC16: 720 wrap and the 390 phone layout ---------------------
    {
      writeNote(NOTE, SOURCE);
      await page.goto(BASE + "/?file=" + encodeURIComponent(NOTE));
      await page.waitForSelector("#viewer-content h1", { timeout: 15000 });
      await enterHybrid(page);
      await page.setViewportSize({ width: 720, height: 800 });
      await openFromButton(page);
      const narrow = await page.evaluate(() => {
        const slot = document.querySelector(
          "#layout-editor-overlay .edit-bar-actions");
        const bar = document.querySelector("#layout-editor-overlay .edit-bar");
        const footer = document.querySelector(
          "#layout-editor-overlay .edit-footer");
        const modal = document.querySelector(
          "#layout-editor-overlay .settings-modal").getBoundingClientRect();
        const tools = Array.from(
          document.querySelectorAll("#ly-toolbar .ly-tool"))
          .map((t) => Math.round(t.getBoundingClientRect().width));
        return {
          scrollable: slot.scrollWidth > slot.clientWidth + 1,
          barH: Math.round(bar.getBoundingClientRect().height),
          footerH: Math.round(footer.getBoundingClientRect().height),
          modalW: Math.round(modal.width),
          vw: window.innerWidth,
          tools: tools,
        };
      });
      check("real browser AC16: at 720 the bar stays one line and the footer wraps",
        narrow.barH === 57 && narrow.footerH > 69 &&
        !narrow.scrollable && narrow.modalW <= narrow.vw &&
        narrow.tools.every((w) => w === 32),
        JSON.stringify(narrow));
      await page.click("#layout-editor-cancel");
      await page.waitForFunction(
        () => document.getElementById("layout-editor-overlay").hidden,
        null, { timeout: 4000 });

      // Phone 390: seed the saved geometry before boot so windows.js loads
      // it, then enter through the edit-bar button at phone width.
      await page.setViewportSize({ width: 390, height: 844 });
      await page.evaluate(() => {
        localStorage.setItem("nb:windowGeometry", JSON.stringify({
          "layout-editor-overlay": { left: 40, top: 60, w: 900, h: 700 },
        }));
      });
      await page.goto(BASE + "/?file=" + encodeURIComponent(NOTE));
      await page.waitForSelector("#viewer-content h1", { timeout: 15000 });
      await page.keyboard.press("Control+e");
      await page.waitForFunction(
        () => document.getElementById("viewer-content")
          .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
      const phoneHybrid = await page.evaluate(() =>
        window.NB.hybrid.isActive());
      check("real browser AC16: Control+E enters hybrid at 390",
        phoneHybrid === true);
      const phoneBtn = await page.evaluate(() => {
        const b = document.getElementById("layout-editor-btn");
        if (b.hidden) return null;
        const r = b.getBoundingClientRect();
        return { w: Math.round(r.width), h: Math.round(r.height),
                 left: Math.round(r.left), right: Math.round(r.right),
                 vw: window.innerWidth };
      });
      check("real browser AC16: at 390 #layout-editor-btn is a visible 44 px target",
        !!phoneBtn && phoneBtn.w >= 44 && phoneBtn.h >= 44 &&
        phoneBtn.left >= 0 && phoneBtn.right <= phoneBtn.vw,
        JSON.stringify(phoneBtn));
      await page.click("#layout-editor-btn");
      await page.waitForSelector("#layout-editor-overlay:not([hidden])",
        { timeout: 4000 });
      const phone = await page.evaluate(() => {
        const m = document.querySelector("#layout-editor-overlay .settings-modal");
        const r = m.getBoundingClientRect();
        const tool = document.querySelector("#ly-move-up")
          .getBoundingClientRect();
        const row = document.querySelector("#ly-list .ly-row")
          .getBoundingClientRect();
        const grip = document.querySelector("#ly-list .ly-grip");
        const hint = document.querySelector("#layout-editor-overlay .te-hint");
        const footer = document.querySelector(
          "#layout-editor-overlay .edit-footer");
        return {
          w: Math.round(r.width), h: Math.round(r.height),
          vw: window.innerWidth, vh: window.innerHeight,
          radius: getComputedStyle(m).borderTopLeftRadius,
          inlineW: m.style.width, inlineLeft: m.style.left,
          tool: Math.round(tool.height),
          row: Math.round(row.height),
          grip: getComputedStyle(grip).display,
          hint: getComputedStyle(hint).display,
          footerH: Math.round(footer.getBoundingClientRect().height),
        };
      });
      check("real browser AC16: at 390 the window is full screen despite saved geometry",
        Math.abs(phone.w - phone.vw) <= 1 &&
        Math.abs(phone.h - phone.vh) <= 1 && phone.radius === "0px" &&
        phone.inlineW !== "" && phone.inlineLeft !== "",
        JSON.stringify(phone));
      check("real browser AC16: at 390 tools and rows are 44, grip and hint hidden",
        phone.tool === 44 && phone.row >= 44 && phone.row <= 46 &&
        phone.grip === "none" && phone.hint === "none" &&
        phone.footerH > 69, JSON.stringify(phone));
      await page.keyboard.press("Escape");
      await page.waitForFunction(
        () => document.getElementById("layout-editor-overlay").hidden,
        null, { timeout: 4000 });
      await page.setViewportSize({ width: 1280, height: 900 });
    }

    check("real browser: no page errors", pageErrors.length === 0,
      pageErrors.join(" | "));

  } finally {
    if (browser) await browser.close();
    child.kill("SIGTERM");
  }

  console.log("\nRESULT: " + (failed ? "FAIL" : "PASS") +
    "  (" + passed + " ok, " + failed + " failed)");
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
