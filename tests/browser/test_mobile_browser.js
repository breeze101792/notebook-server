/* Real-browser test for the phone shell (docs/architecture/mobile.md §10).
 *
 * jsdom cannot see the CSS media query, the grid collapse, fixed-position
 * layers, or a real touch viewport. This harness boots the REAL app on a
 * temp notebook and checks:
 *   - 1280x800 desktop regression: four columns, tab strip visible;
 *   - 390x844 portrait and 932x430 landscape phones: the CSS token picks
 *     the phone shell, the reader is non-zero, nothing overflows sideways,
 *     the drawer lifecycle works, and controls meet the 44 px target;
 *   - 844x390 landscape with the keyboard open: the hybrid edit bar keeps
 *     its 52 px row and its 44 px controls (it must never flex smaller);
 *   - a 1200x800 touch tablet: a coarse pointer keeps the edit bar's 44 px
 *     controls at 1024 px and wider (edit-bar-density.md AC4);
 *   - a phone note open, header menu, capture append, and browser back.
 *
 * Run:  node tests/browser/test_mobile_browser.js
 * Env:  CHROMIUM_PATH  override the browser binary (NixOS needs this).
 *       PORT           server port (default 5099)
 *
 * Chromium only: the phone contexts use Playwright's isMobile option,
 * which Firefox does not support.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const playwright = require("playwright");

const PROJ = path.resolve(__dirname, "..", "..");
const PY = path.join(PROJ, ".venv_" + os.hostname(), "bin", "python");
const BROWSER_TYPE = playwright.chromium;
const { findChromium } = require("./chromium");
const BROWSER_PATH = process.env.CHROMIUM_PATH || findChromium();
const PORT = Number(process.env.PORT || 5099);
const BASE = "http://127.0.0.1:" + PORT;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nb-mobile-"));
const DATA = path.join(tmp, "notebook");
const CONFIG = path.join(tmp, "config");
fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(CONFIG, { recursive: true });
fs.writeFileSync(path.join(CONFIG, "config.json"), "{}");

const NOTES = {
  "Welcome.md": "# Welcome\n\nPhone reader smoke test.\n",
  "Second.md": "# Second\n\nAnother root note.\n",
  "notes/a.md": "# File A\n\nTODO fix this bug.\n",
  "notes/b.md": "# File B\n\nAnother TODO fix this here.\n",
  "Rule.md": "alpha\n\n---\n\nomega\n",
  "Long.md": "# Long\n\n" + Array.from({ length: 200 }, (_, i) =>
    "Paragraph " + (i + 1) + " with enough text to scroll the phone reader past the resume offset.").join("\n\n") + "\n",
};
for (const [rel, body] of Object.entries(NOTES)) {
  const p = path.join(DATA, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
}

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log("  ok   " + name); }
  else { failed++; console.log("  FAIL " + name + (detail ? "  [" + detail + "]" : "")); }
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

// Each phone size is a separate device on one server. Reset the workspace's
// shared session state so a run does not inherit the previous size's tabs.
async function resetWorkspaceState() {
  const cfg = await (await fetch(BASE + "/api/config")).json();
  const base = (cfg.workspaceState && cfg.workspaceState.default) || {};
  const state = {
    sessions: [{ id: "main", name: "Main", openFiles: [], activeFile: null }],
    activeSessionId: "main",
    pinnedFiles: [], openFiles: [], activeFile: null,
    lastFile: null, recentFiles: [], bookmarks: [], pinnedFolders: [],
  };
  const res = await fetch(BASE + "/api/workspace-state", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "default", state, base }),
  });
  if (!res.ok) throw new Error("reset workspace state failed: " + res.status);
}

async function serverState() {
  const res = await fetch(BASE + "/api/workspace-state?id=default");
  const body = await res.json();
  return body.state || {};
}

async function waitForServerState(pred, ms) {
  const deadline = Date.now() + (ms || 10000);
  while (Date.now() < deadline) {
    if (pred(await serverState())) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

async function bootApp(page) {
  await page.waitForFunction(
    () => window.NB && window.NB.mobile && window.NB.tabs, null, { timeout: 20000 });
  await page.waitForSelector("#viewer-content", { state: "attached", timeout: 10000 });
}

async function modeOf(page) {
  return page.evaluate(() => ({
    token: getComputedStyle(document.documentElement)
      .getPropertyValue("--ui-mode").trim(),
    dataset: document.documentElement.dataset.uiMode,
    isOn: !!(window.NB.mobile && window.NB.mobile.isOn()),
  }));
}

async function openDrawer(page) {
  const open = await page.evaluate(
    () => document.body.classList.contains("drawer-open"));
  if (!open) await page.click("#mobile-title");
  await page.waitForFunction(
    () => document.body.classList.contains("drawer-open"), null, { timeout: 5000 });
  // Let the 220ms slide finish so geometry assertions see the open state.
  await page.waitForTimeout(300);
  await page.waitForFunction(() => {
    const r = document.getElementById("side-panel").getBoundingClientRect();
    return r.left >= -1 && r.right > 0;
  }, null, { timeout: 5000 });
}

async function closeDrawerByScrim(page) {
  const vp = page.viewportSize();
  await page.mouse.click(Math.max(10, vp.width - 20), Math.max(10, vp.height / 2));
  await page.waitForFunction(
    () => !document.body.classList.contains("drawer-open"), null, { timeout: 5000 });
}

async function openFileFromDrawer(page, file) {
  await openDrawer(page);
  await page.locator('#file-tree .tree-row[data-path="' + file + '"]').click();
  await page.waitForFunction(
    (f) => window.NB.tabs.getActive() === f, file, { timeout: 8000 });
  await page.waitForFunction(
    () => !document.body.classList.contains("drawer-open"), null, { timeout: 5000 });
}

// The drawer keeps whichever view was active last: a session switch leaves
// Sessions in it, so reopen through the Explorer rail slot before touching
// the tree. Only used with the drawer closed (the icon then opens it).
async function openExplorerInDrawer(page) {
  await page.click('#activity-bar .activity-btn[data-view="explorer"]');
  await page.waitForFunction(
    () => document.body.classList.contains("drawer-open"), null, { timeout: 5000 });
  await page.waitForTimeout(300);
}

async function main() {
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
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
  } catch (err) {
    console.error("cannot launch chromium: " + String(err).split("\n")[0]);
    console.error("Set CHROMIUM_PATH to a working binary, or install the browser " +
      "for this platform.");
    child.kill("SIGTERM");
    process.exit(2);
  }

  try {
    await waitForServer(child);

    // --- 1280x800 desktop regression (spec C4) ---------------------
    {
      const ctx = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        serviceWorkers: "block",
      });
      const page = await ctx.newPage();
      const pageErrors = [];
      page.on("pageerror", (e) => pageErrors.push(String(e)));
      await page.goto(BASE + "/?file=Welcome.md");
      await bootApp(page);
      await page.waitForFunction(
        () => /Phone reader smoke test/.test(
          document.getElementById("viewer-content").textContent),
        null, { timeout: 10000 });

      const m = await modeOf(page);
      check("desktop 1280: mode token is desktop", m.token === "desktop", m.token);
      check("desktop 1280: data-ui-mode is desktop", m.dataset === "desktop", m.dataset);
      check("desktop 1280: mobile.isOn() is false", m.isOn === false);

      const d = await page.evaluate(() => {
        const cs = (id) => getComputedStyle(document.getElementById(id));
        const rect = (id) => document.getElementById(id).getBoundingClientRect();
        const cols = cs("layout").gridTemplateColumns.split(/\s+/).filter(Boolean);
        return {
          display: cs("layout").display,
          colCount: cols.length,
          tabDisplay: cs("tab-bar").display,
          tabHeight: rect("tab-bar").height,
          activityW: rect("activity-bar").width,
          panelW: rect("side-panel").width,
          viewerW: rect("viewer").width,
          auxW: rect("aux-panel").width,
          rightRailW: rect("activity-bar-right").width,
          activityLeft: rect("activity-bar").left,
          panelLeft: rect("side-panel").left,
          editorLeft: rect("editor-pane").left,
          auxLeft: rect("aux-panel").left,
          rightRailLeft: rect("activity-bar-right").left,
          mobileTitle: cs("mobile-title").display,
          sessionBar: cs("session-bar").display,
          sessionBtnW: rect("session-switch").width,
          overflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      check("desktop 1280: #layout is a grid with five columns",
        d.display === "grid" && d.colCount === 5,
        "display=" + d.display + " cols=" + d.colCount);
      check("desktop 1280: every desktop column has width",
        d.activityW > 0 && d.panelW > 0 && d.viewerW > 0 &&
        d.auxW > 0 && d.rightRailW > 0,
        JSON.stringify([d.activityW, d.panelW, d.viewerW, d.auxW, d.rightRailW]));
      check("desktop 1280: columns stay in the five-track order",
        d.activityLeft < d.panelLeft && d.panelLeft < d.editorLeft &&
        d.editorLeft < d.auxLeft && d.auxLeft < d.rightRailLeft,
        JSON.stringify([d.activityLeft, d.panelLeft, d.editorLeft,
          d.auxLeft, d.rightRailLeft]));
      check("desktop 1280: the tab strip is visible",
        d.tabDisplay !== "none" && d.tabHeight > 0,
        "display=" + d.tabDisplay + " height=" + d.tabHeight);
      check("desktop 1280: mobile chrome is hidden",
        d.mobileTitle === "none", d.mobileTitle);
      const desktopRail = await page.evaluate(() => ({
        views: Array.from(
          document.querySelectorAll("#activity-bar .activity-btn[data-view]"))
          .map((b) => b.dataset.view),
        rightViews: Array.from(
          document.querySelectorAll("#activity-bar-right .activity-btn[data-view]"))
          .map((b) => b.dataset.view),
        more: getComputedStyle(document.getElementById("activity-more-btn")).display,
        railViews: window.NB.activity.railViews().length,
        rightRailViews: window.NB.activity.railViews("right").length,
        offRail: window.NB.activity.offRailViews().length,
      }));
      check("desktop 1280: the left rail carries the left-homed views and no More button",
        desktopRail.views.join(",") ===
          "explorer,sessions,pinned,bookmarks,recent,search,ai,tabs,tags" &&
        desktopRail.more === "none",
        desktopRail.views.join(",") + " more=" + desktopRail.more);
      check("desktop 1280: the right rail carries the Outline only",
        desktopRail.rightViews.join(",") === "outline",
        desktopRail.rightViews.join(","));
      check("desktop 1280: the rail is not sliced",
        desktopRail.railViews === 9 && desktopRail.rightRailViews === 1 &&
        desktopRail.offRail === 0,
        "rail=" + desktopRail.railViews + " right=" + desktopRail.rightRailViews +
        " off=" + desktopRail.offRail);
      check("desktop 1280: the edit controls are available for a writable note",
        await page.evaluate(() =>
          getComputedStyle(document.getElementById("hybrid-toggle")).display !== "none" &&
          getComputedStyle(document.getElementById("edit-toggle")).display !== "none"));
      check("desktop 1280: the top-bar session picker is visible",
        d.sessionBar !== "none" && d.sessionBtnW > 0,
        "display=" + d.sessionBar + " w=" + d.sessionBtnW);
      check("desktop 1280: no horizontal overflow", d.overflow <= 1, String(d.overflow));
      check("desktop 1280: no uncaught page errors", pageErrors.length === 0,
        pageErrors.join(" | "));

      await page.screenshot({ path: path.join(tmp, "desktop-1280.png") });
      await ctx.close();
    }

    // --- Boot pipeline (docs/architecture/boot-pipeline.md §2-§5) ----
    // The note the first byte names must not wait for the tree, both shells
    // must issue the same requests, and one boot is one /api/auth.
    const BOOT_API = ["/api/auth", "/api/config", "/api/tree", "/api/file"];
    const apiLog = (page, into) => {
      page.on("request", (r) => {
        const u = new URL(r.url());
        if (u.pathname.indexOf("/api/") !== 0) return;
        into.push({ method: r.method(), path: u.pathname, search: u.search,
          at: Date.now() });
      });
      page.on("response", (r) => {
        const u = new URL(r.url());
        if (u.pathname.indexOf("/api/") !== 0) return;
        const hit = into.filter((e) => e.path === u.pathname && !e.answeredAt);
        if (hit.length) hit[0].answeredAt = Date.now();
      });
    };
    // The pipeline's own request set: what both shells must issue for the
    // same workspace state, without the desktop's sync traffic.
    const bootSet = (log) => log
      .filter((e) => BOOT_API.indexOf(e.path) >= 0)
      .map((e) => e.method + " " + e.path)
      .sort();
    const setConfigOnlyState = async (activeFile) => {
      const state = {
        sessions: [{ id: "main", name: "Main", openFiles: [activeFile],
          activeFile }],
        activeSessionId: "main",
        pinnedFiles: [], openFiles: [activeFile], activeFile,
        lastFile: null, recentFiles: [], bookmarks: [], pinnedFolders: [],
      };
      const base = (await (await fetch(BASE + "/api/workspace-state?id=default"))
        .json()).state || {};
      const res = await fetch(BASE + "/api/workspace-state", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: "default", state, base }),
      });
      if (!res.ok) throw new Error("config-only state setup failed: " + res.status);
    };

    {
      const ctx = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        serviceWorkers: "block",
      });
      const page = await ctx.newPage();
      const log = [];
      apiLog(page, log);
      // Hold the tree well past the note: the paint must not wait for it.
      await page.route("**/api/tree*", async (route) => {
        await new Promise((r) => setTimeout(r, 1500));
        await route.continue();
      });
      await page.goto(BASE + "/?file=Welcome.md");
      await page.waitForFunction(
        () => /Phone reader smoke test/.test(
          document.getElementById("viewer-content").textContent),
        null, { timeout: 20000 });
      const paintAt = Date.now();
      const treeEntry = () => log.find((e) => e.path === "/api/tree");
      const configEntry = () => log.find((e) => e.path === "/api/config");
      const fileEntries = () => log.filter(
        (e) => e.path === "/api/file" && e.search.indexOf("Welcome.md") >= 0);
      check("AC2 desktop: the note body lands before the tree response",
        !!treeEntry() && !!treeEntry().answeredAt &&
        !!fileEntries()[0] && !!fileEntries()[0].answeredAt &&
        fileEntries()[0].answeredAt < treeEntry().answeredAt,
        JSON.stringify({ file: fileEntries()[0],
          treeAnswered: treeEntry().answeredAt }));
      // §2: the paint waits max(config, tree, prefetch) -- the tree is the
      // last of the three, so the paint follows it at once rather than
      // adding the note's own hop.
      check("AC2 desktop: the paint follows the tree, one hop after config",
        !!treeEntry().answeredAt &&
        paintAt >= treeEntry().answeredAt - 100 &&
        paintAt - treeEntry().answeredAt < 750,
        JSON.stringify({ paintAt, treeAnswered: treeEntry().answeredAt }));
      check("AC2 desktop: config, tree and the note start together",
        !!configEntry() && !!treeEntry() && fileEntries().length > 0 &&
        Math.abs(fileEntries()[0].at - configEntry().at) < 250 &&
        Math.abs(fileEntries()[0].at - treeEntry().at) < 250,
        JSON.stringify({ cfg: configEntry() && configEntry().at,
          tree: treeEntry() && treeEntry().at,
          file: fileEntries()[0] && fileEntries()[0].at }));
      await page.waitForFunction(
        () => window.NB.tabs.getActive() === "Welcome.md", null, { timeout: 10000 });
      await page.waitForTimeout(400);
      check("AC4 desktop: one GET /api/file for the deep-linked note",
        fileEntries().filter((e) => e.search.indexOf("ifModifiedSince") < 0).length === 1,
        JSON.stringify(fileEntries().map((e) => e.search)));
      check("AC14 desktop: one GET /api/auth per boot",
        log.filter((e) => e.path === "/api/auth").length === 1,
        String(log.filter((e) => e.path === "/api/auth").length));
      // The watcher is armed by the boot, so its first poll lands one poll
      // interval later -- not during the boot.
      const treeFetches = () => log.filter((e) => e.path === "/api/tree").length;
      check("AC12 desktop: no watcher poll during the boot", treeFetches() === 1,
        String(treeFetches()));
      await page.waitForTimeout(6000);
      check("AC12 desktop: the first poll follows the boot by one interval",
        treeFetches() === 2,
        "tree fetches=" + treeFetches());
      await ctx.close();
    }

    let configOnlySet = null;
    {
      // AC3: with no note known at first byte, the file request starts on the
      // config response -- not on the tree, which is held past it.
      await setConfigOnlyState("Second.md");
      const ctx = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        serviceWorkers: "block",
      });
      const page = await ctx.newPage();
      const log = [];
      apiLog(page, log);
      await page.route("**/api/tree*", async (route) => {
        await new Promise((r) => setTimeout(r, 1500));
        await route.continue();
      });
      await page.goto(BASE + "/");
      await page.waitForFunction(
        () => window.NB && window.NB.tabs && window.NB.tabs.getActive() === "Second.md",
        null, { timeout: 20000 });
      await page.waitForFunction(
        () => /Another root note/.test(
          document.getElementById("viewer-content").textContent),
        null, { timeout: 20000 });
      const paintAt = Date.now();
      const configEntry = log.find((e) => e.path === "/api/config");
      const treeEntry = log.find((e) => e.path === "/api/tree");
      const fileEntry = log.filter((e) => e.path === "/api/file")
        .find((e) => e.search.indexOf("Second.md") >= 0);
      check("AC3: the config-only candidate is prefetched",
        !!fileEntry, JSON.stringify(log.map((e) => e.path)));
      check("AC3: the file request starts when config lands, not after the tree",
        !!fileEntry && !!configEntry && !!treeEntry &&
        !!configEntry.answeredAt && fileEntry.at >= configEntry.answeredAt &&
        fileEntry.at > treeEntry.at,
        JSON.stringify({ file: fileEntry && fileEntry.at,
          cfgAnswered: configEntry && configEntry.answeredAt,
          treeAt: treeEntry && treeEntry.at }));
      check("AC3: the note body lands before the tree response",
        !!fileEntry && !!fileEntry.answeredAt && !!treeEntry &&
        !!treeEntry.answeredAt &&
        fileEntry.answeredAt < treeEntry.answeredAt,
        JSON.stringify({ file: fileEntry && fileEntry.answeredAt,
          tree: treeEntry && treeEntry.answeredAt }));
      check("AC3: the paint follows the tree rather than adding a third hop",
        !!treeEntry && !!treeEntry.answeredAt &&
        paintAt >= treeEntry.answeredAt - 100 &&
        paintAt - treeEntry.answeredAt < 750,
        JSON.stringify({ paintAt, treeAnswered: treeEntry && treeEntry.answeredAt }));
      check("AC4: the config-only prefetch is not refetched on activate",
        log.filter((e) => e.path === "/api/file" &&
          e.search.indexOf("Second.md") >= 0 &&
          e.search.indexOf("ifModifiedSince") < 0).length === 1,
        JSON.stringify(log.filter((e) => e.path === "/api/file")
          .map((e) => e.search)));
      configOnlySet = bootSet(log);
      await ctx.close();
    }

    {
      // AC6: a failed tree fetch still opens the prefetched note. The note is
      // the session's active tab, so the restore path opens it; a deep link
      // would be refused by openDeepLink's own tree guard (§4, unchanged).
      await setConfigOnlyState("Second.md");
      const ctx = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        serviceWorkers: "block",
      });
      const page = await ctx.newPage();
      const pageErrors = [];
      page.on("pageerror", (e) => pageErrors.push(String(e)));
      await page.route("**/api/tree*", (route) => route.abort());
      await page.goto(BASE + "/");
      await page.waitForFunction(
        () => /Another root note/.test(
          document.getElementById("viewer-content").textContent),
        null, { timeout: 20000 });
      const s = await page.evaluate(() => ({
        active: window.NB.tabs.getActive(),
        open: window.NB.tabs.getOpen(),
        rows: document.querySelectorAll("#file-tree .tree-row").length,
      }));
      check("AC6: the note opens with a failed tree fetch",
        s.active === "Second.md" && s.open.indexOf("Second.md") >= 0,
        JSON.stringify(s));
      check("AC6: the failed tree leaves no rows and no page error",
        s.rows === 0 && pageErrors.length === 0,
        "rows=" + s.rows + " errors=" + pageErrors.join(" | "));
      await ctx.close();
    }

    {
      // AC9: a special tab id is never a prefetch candidate, not even as a
      // deep link (§4: "a special tab is never a candidate").
      const ctx = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        serviceWorkers: "block",
      });
      const page = await ctx.newPage();
      const log = [];
      apiLog(page, log);
      const special = encodeURIComponent("§graph");
      await page.goto(BASE + "/?file=" + special);
      await page.waitForFunction(
        () => document.querySelector("#file-tree .tree-row"), null, { timeout: 20000 });
      await page.waitForTimeout(400);
      const asked = log.filter((e) => e.path === "/api/file" &&
        decodeURIComponent(e.search).indexOf("§graph") >= 0);
      check("AC9: a special tab id is never prefetched",
        asked.length === 0, JSON.stringify(asked.map((e) => e.search)));
      await ctx.close();
    }

    {
      // AC14 + AC15 on the phone: one /api/auth per boot (the drawer and the
      // settings sheet reuse it), and the same request set a desktop boot of
      // the same workspace state issues.
      await setConfigOnlyState("Second.md");
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
        serviceWorkers: "block",
      });
      const page = await ctx.newPage();
      const log = [];
      apiLog(page, log);
      await page.goto(BASE + "/");
      await page.waitForFunction(
        () => /Another root note/.test(
          document.getElementById("viewer-content").textContent),
        null, { timeout: 20000 });
      check("AC15 phone: the phone issues the desktop's request set",
        JSON.stringify(bootSet(log)) === JSON.stringify(configOnlySet),
        JSON.stringify(bootSet(log)) + " vs " + JSON.stringify(configOnlySet));
      const authReads = () => log.filter((e) => e.path === "/api/auth").length;
      check("AC14 phone: the boot makes one GET /api/auth",
        authReads() === 1, String(authReads()));
      // A user-opened surface re-probes on purpose (a live check, not the
      // boot's cached answer), so each open adds exactly one.
      await openDrawer(page);
      const afterDrawer = authReads();
      check("phone: opening the drawer adds one live auth read",
        afterDrawer === 2, String(afterDrawer));
      await page.evaluate(() => window.NB.mobile.openSettings());
      await page.waitForFunction(
        () => !document.getElementById("mobile-settings").hidden,
        null, { timeout: 5000 });
      await page.waitForTimeout(400);
      check("phone: opening Settings adds one live auth read",
        authReads() === 3, String(authReads()));
      await page.evaluate(() => window.NB.mobile.closeTopLayer());
      await ctx.close();
    }

    {
      // docs/ui/mobile-boot-paint.md §9: the card's computed style, which no
      // jsdom run can see (jsdom has no media query engine).
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
        serviceWorkers: "block",
      });
      const page = await ctx.newPage();
      await page.goto(BASE + "/");
      await bootApp(page);
      const card = await page.evaluate(() => {
        const el = document.getElementById("mobile-loading");
        const state = document.getElementById("mobile-state");
        const read = () => {
          const cs = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return {
            display: cs.display, position: cs.position,
            zIndex: Number(cs.zIndex), top: Math.round(r.top),
            bottom: Math.round(r.bottom),
            animation: cs.animationName, transition: cs.transitionDuration,
            background: cs.backgroundColor,
          };
        };
        const wasHidden = el.hidden;
        el.hidden = true;
        const hiddenDisplay = getComputedStyle(el).display;
        el.hidden = false;
        const shown = read();
        document.body.classList.add("auth-locked");
        const lockedDisplay = getComputedStyle(el).display;
        document.body.classList.remove("auth-locked");
        el.hidden = wasHidden;
        return {
          hiddenDisplay, shown, lockedDisplay,
          stateZ: Number(getComputedStyle(state).zIndex),
          topbar: Math.round(document.getElementById("topbar").getBoundingClientRect().height),
          rail: Math.round(document.getElementById("activity-bar").getBoundingClientRect().height),
          vh: window.innerHeight,
          text: el.textContent,
          role: el.getAttribute("role"),
          live: el.getAttribute("aria-live"),
          controls: el.querySelectorAll("button, a, input, select, textarea").length,
        };
      });
      check("AC2/AC7 phone: the card is a fixed flex box spanning the column",
        card.shown.display === "flex" && card.shown.position === "fixed" &&
        Math.abs(card.shown.top - card.topbar) <= 1 &&
        Math.abs(card.vh - card.shown.bottom - card.rail) <= 2,
        JSON.stringify(card.shown));
      check("AC2/AC7 phone: [hidden] computes to display none",
        card.hiddenDisplay === "none", card.hiddenDisplay);
      check("AC8 phone: the card sits below the failure card",
        card.shown.zIndex < card.stateZ, card.shown.zIndex + " vs " + card.stateZ);
      check("AC9 phone: body.auth-locked hides the card",
        card.lockedDisplay === "none", card.lockedDisplay);
      check("AC14 phone: nothing on the card moves",
        card.shown.animation === "none" &&
        /^[\d.]+s(?:, [\d.]+s)*$/.test(card.shown.transition) &&
        card.shown.transition.split(",").every((d) => parseFloat(d) === 0),
        card.shown.animation + " / " + card.shown.transition);
      check("AC2/AC13 phone: the card reads Loading… with the status role",
        card.text === "Loading\u2026" && card.role === "status" &&
        card.live === "polite" && card.controls === 0,
        JSON.stringify({ text: card.text, role: card.role, live: card.live }));
      await ctx.close();
    }

    {
      // AC6: the desktop shell never displays the card, hidden or not.
      const ctx = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        serviceWorkers: "block",
      });
      const page = await ctx.newPage();
      await page.goto(BASE + "/");
      await bootApp(page);
      const display = await page.evaluate(() => {
        const el = document.getElementById("mobile-loading");
        const wasHidden = el.hidden;
        el.hidden = true;
        const hidden = getComputedStyle(el).display;
        el.hidden = false;
        const shown = getComputedStyle(el).display;
        el.hidden = wasHidden;
        return { hidden, shown };
      });
      check("AC6 desktop: the card never displays",
        display.hidden === "none" && display.shown === "none",
        JSON.stringify(display));
      await ctx.close();
    }

    {
      // §9's real flash proof: a poller installed before any script records
      // the first moment Home becomes visible. With the note body held 1.5 s
      // the record must stay empty and the reader must paint after it.
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
        serviceWorkers: "block",
      });
      const page = await ctx.newPage();
      await page.addInitScript(() => {
        window.__bootRecord = { home: [], note: 0 };
        let ticks = 0;
        const sample = () => {
          const home = document.getElementById("mobile-home");
          if (home && !home.hidden && home.getBoundingClientRect().height > 0) {
            window.__bootRecord.home.push(Date.now());
          }
          const vc = document.getElementById("viewer-content");
          if (vc && /Phone reader smoke test/.test(vc.textContent)) {
            window.__bootRecord.note++;
          }
          if (++ticks < 400) setTimeout(sample, 10);
        };
        setTimeout(sample, 0);
      });
      await page.route("**/api/file*", async (route) => {
        await new Promise((r) => setTimeout(r, 1500));
        await route.continue();
      });
      await page.goto(BASE + "/?file=Welcome.md");
      await page.waitForFunction(
        () => /Phone reader smoke test/.test(
          document.getElementById("viewer-content").textContent),
        null, { timeout: 20000 });
      const record = await page.evaluate(() => window.__bootRecord);
      check("AC1/AC3 phone: Home never becomes visible during the boot",
        record.home.length === 0, String(record.home.length));
      check("AC1/AC3 phone: the reader paints after the held body",
        record.note > 0, String(record.note));
      await ctx.close();
    }

    {
      // §6 of the boot-paint spec: a desktop boot rotated into the phone shell
      // before stage 3 settles still shows the card, not Home.
      const ctx = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        serviceWorkers: "block",
      });
      const page = await ctx.newPage();
      let releaseConfig = null;
      const held = new Promise((resolve) => { releaseConfig = resolve; });
      await page.route("**/api/config*", async (route) => {
        await held;
        await route.continue();
      });
      await page.goto(BASE + "/?file=Welcome.md");
      await page.waitForFunction(() => !!(window.NB && window.NB.mobile),
        null, { timeout: 20000 });
      await page.setViewportSize({ width: 390, height: 844 });
      // The mode flip goes through mobile.js's 150 ms resize debounce, so wait
      // for the card itself, not just for the CSS token.
      await page.waitForFunction(() => {
        const el = document.getElementById("mobile-loading");
        return el && !el.hidden;
      }, null, { timeout: 8000 });
      const mid = await page.evaluate(() => ({
        home: document.getElementById("mobile-home").hidden,
        card: document.getElementById("mobile-loading").hidden,
        mode: getComputedStyle(document.documentElement)
          .getPropertyValue("--ui-mode").trim(),
      }));
      check("rotate desktop -> phone mid-boot: the card shows, not Home",
        mid.mode === "phone" && mid.home === true && mid.card === false,
        JSON.stringify(mid));
      releaseConfig();
      await page.waitForFunction(
        () => /Phone reader smoke test/.test(
          document.getElementById("viewer-content").textContent),
        null, { timeout: 20000 });
      const after = await page.evaluate(() => ({
        active: window.NB.tabs.getActive(),
        home: document.getElementById("mobile-home").hidden,
        card: document.getElementById("mobile-loading").hidden,
      }));
      check("rotate desktop -> phone mid-boot: the note paints once it settles",
        after.active === "Welcome.md" && after.card === true &&
        after.home === true, JSON.stringify(after));
      await ctx.close();
    }

    // --- Phone portrait and landscape ------------------------------
    const phoneSizes = [
      { name: "390x844", width: 390, height: 844 },
      { name: "932x430", width: 932, height: 430 },
    ];
    for (const size of phoneSizes) {
      await resetWorkspaceState();
      const ctx = await browser.newContext({
        viewport: { width: size.width, height: size.height },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
        serviceWorkers: "block",
      });
      const page = await ctx.newPage();
      const pageErrors = [];
      page.on("pageerror", (e) => pageErrors.push(String(e)));
      await page.goto(BASE + "/");
      await bootApp(page);

      const m = await modeOf(page);
      check(size.name + ": the CSS token picks the phone shell",
        m.token === "phone", "token=" + m.token);
      check(size.name + ": data-ui-mode mirrors phone",
        m.dataset === "phone", m.dataset);
      check(size.name + ": mobile.isOn() is true", m.isOn === true);

      const layout = await page.evaluate(() => {
        const cs = (id) => getComputedStyle(document.getElementById(id));
        const rect = (id) => document.getElementById(id).getBoundingClientRect();
        const viewer = rect("viewer");
        const vc = rect("viewer-content");
        const rail = rect("activity-bar");
        const targets = ["back-btn", "mobile-title", "mobile-capture", "mobile-more"]
          .map((id) => {
            const r = rect(id);
            return { id, w: r.width, h: r.height, display: cs(id).display };
          });
        const railButtons = Array.from(
          document.querySelectorAll("#activity-bar .activity-btn[data-view]"))
          .filter((b) => getComputedStyle(b).display !== "none")
          .map((b) => {
            const r = b.getBoundingClientRect();
            return { view: b.dataset.view, w: r.width, h: r.height };
          });
        const moreBtn = document.getElementById("activity-more-btn");
        const moreRect = moreBtn.getBoundingClientRect();
        return {
          editorW: rect("editor-pane").width,
          viewerW: viewer.width,
          readerW: vc.width,
          overflow: document.documentElement.scrollWidth - window.innerWidth,
          bodyOverflow: document.body.scrollWidth - window.innerWidth,
          tabDisplay: cs("tab-bar").display,
          auxDisplay: cs("aux-panel").display,
          rightRailDisplay: cs("activity-bar-right").display,
          sessionDisplay: cs("session-bar").display,
          sessionBtnW: rect("session-switch").width,
          railPosition: cs("activity-bar").position,
          railBottom: rail.bottom,
          viewportH: window.innerHeight,
          bodyPad: getComputedStyle(document.body).padding,
          appTop: rect("app").top,
          appBottom: rect("app").bottom,
          homeRows: document.querySelectorAll("#mobile-home .mobile-home-row").length,
          homeHidden: document.getElementById("mobile-home").hidden,
          homeGlyphs: Array.from(
            document.querySelectorAll("#mobile-home .mobile-home-row"))
            .map((row) => {
              const label = row.querySelector(".mhr-label");
              const use = row.querySelector(".mhr-icon use");
              return [label ? label.textContent : "",
                use ? use.getAttribute("href") : ""];
            }),
          treeRowH: (() => {
            const el = document.querySelector("#file-tree .tree-row");
            return el ? el.getBoundingClientRect().height : 0;
          })(),
          treeMore: (() => {
            const el = document.querySelector("#file-tree .tree-more");
            if (!el) return { w: 0, h: 0 };
            const r = el.getBoundingClientRect();
            return { w: r.width, h: r.height };
          })(),
          targets,
          railButtons,
          moreBtn: {
            display: cs("activity-more-btn").display,
            w: moreRect.width, h: moreRect.height,
            expanded: moreBtn.getAttribute("aria-expanded"),
          },
        };
      });
      check(size.name + ": the editor area fills at least one column",
        layout.editorW > 0, "editor=" + layout.editorW);
      check(size.name + ": the phone shell has no session picker",
        layout.sessionDisplay === "none" && layout.sessionBtnW === 0,
        "display=" + layout.sessionDisplay + " w=" + layout.sessionBtnW);
      check(size.name + ": the page has no horizontal overflow",
        layout.overflow <= 1 && layout.bodyOverflow <= 1,
        "doc=" + layout.overflow + " body=" + layout.bodyOverflow);
      check(size.name + ": tab strip, right panel and right rail are hidden",
        layout.tabDisplay === "none" && layout.auxDisplay === "none" &&
        layout.rightRailDisplay === "none",
        "tabs=" + layout.tabDisplay + " aux=" + layout.auxDisplay +
        " rail=" + layout.rightRailDisplay);
      check(size.name + ": the activity bar is fixed to the bottom",
        layout.railPosition === "fixed" &&
        Math.abs(layout.railBottom - layout.viewportH) <= 1,
        "position=" + layout.railPosition + " bottom=" + layout.railBottom +
        " vh=" + layout.viewportH);
      check(size.name + ": the shell is edge-to-edge (body padding 0)",
        layout.bodyPad === "0px" &&
        Math.abs(layout.appTop) <= 1 &&
        Math.abs(layout.appBottom - layout.viewportH) <= 1,
        "pad=" + layout.bodyPad + " app=" + layout.appTop + ".." + layout.appBottom +
        " vh=" + layout.viewportH);
      check(size.name + ": top-bar controls meet the 44 px target",
        layout.targets.every((t) =>
          t.display !== "none" && t.w >= 44 && t.h >= 44),
        JSON.stringify(layout.targets));
      check(size.name + ": every rail button meets the 44 px target",
        layout.railButtons.length > 0 &&
        layout.railButtons.every((b) => b.w >= 44 && b.h >= 44),
        JSON.stringify(layout.railButtons));
      check(size.name + ": the rail is five views plus More, in bar order",
        layout.railButtons.map((b) => b.view).join(",") ===
          "explorer,sessions,pinned,bookmarks,recent" &&
        layout.moreBtn.display === "flex" && layout.moreBtn.expanded === "false",
        layout.railButtons.map((b) => b.view).join(",") +
          " more=" + layout.moreBtn.display);
      check(size.name + ": six rail slots, each 44 px or wider",
        layout.railButtons.length + 1 === 6 &&
        layout.moreBtn.w >= 44 && layout.moreBtn.h >= 44,
        JSON.stringify(layout.railButtons.map((b) => Math.round(b.w))));
      // (width - 24 px gutter - 44 px More) / 5, the rail's own split.
      const slotMath = (size.width - 24 - 44) / 5;
      check(size.name + ": the five view slots split the rail after the gutter and More",
        layout.railButtons.every((b) => Math.abs(b.w - slotMath) <= 1) &&
        Math.abs(layout.moreBtn.w - 44) <= 1,
        JSON.stringify(layout.railButtons.map((b) => Math.round(b.w))) +
          " expect=" + slotMath + " more=" + layout.moreBtn.w);
      check(size.name + ": the rail adds no horizontal overflow",
        layout.overflow <= 1, String(layout.overflow));
      // The static five in order; the optional Continue row sits between
      // Search and Bookmarks, so match by label instead of position.
      const homeGlyphMap = new Map(layout.homeGlyphs);
      check(size.name + ": Home rows carry the desktop sprite glyphs",
        homeGlyphMap.get("Search") === "#nb-icon-search" &&
        homeGlyphMap.get("Bookmarks") === "#nb-icon-bookmark" &&
        homeGlyphMap.get("Recent") === "#nb-icon-clock" &&
        homeGlyphMap.get("Browse") === "#nb-icon-explorer" &&
        homeGlyphMap.get("Settings") === "#nb-icon-settings" &&
        layout.homeGlyphs.every(([label, href]) =>
          !!label && /^#nb-icon-/.test(href)),
        JSON.stringify(layout.homeGlyphs));
      check(size.name + ": Home is the landing view with all five rows",
        !layout.homeHidden && layout.homeRows >= 5,
        "hidden=" + layout.homeHidden + " rows=" + layout.homeRows);

      // Drawer lifecycle: title opens, scrim closes, rail reopens.
      await openDrawer(page);
      const drawer = await page.evaluate(() => {
        const panel = document.getElementById("side-panel");
        const r = panel.getBoundingClientRect();
        return {
          visibility: getComputedStyle(panel).visibility,
          left: r.left, right: r.right, width: r.width,
          scrim: !document.getElementById("mobile-scrim").hidden,
          viewportW: window.innerWidth,
        };
      });
      check(size.name + ": the drawer slides into the viewport",
        drawer.visibility === "visible" && drawer.left >= -1 &&
        drawer.right > 0 && drawer.width > 0 &&
        drawer.width <= drawer.viewportW,
        JSON.stringify(drawer));
      check(size.name + ": the drawer scrim is visible", drawer.scrim === true);
      check(size.name + ": drawer rows and their … button meet the 44 px target",
        layout.treeRowH >= 44 && layout.treeMore.w >= 44 &&
        layout.treeMore.h >= 44,
        "row=" + layout.treeRowH + " more=" + JSON.stringify(layout.treeMore));
      await closeDrawerByScrim(page);
      check(size.name + ": a scrim tap closes the drawer",
        !(await page.evaluate(() => document.body.classList.contains("drawer-open"))));

      // Search drawer: the clear × is a full 44 px target and refocuses.
      // Search is a More row on the five-slot rail, so open it from the sheet.
      await page.click("#activity-more-btn");
      await page.waitForFunction(
        () => !document.getElementById("mobile-views-sheet").hidden, null, { timeout: 5000 });
      await page.locator("#mobile-views-sheet .mobile-more-row")
        .filter({ hasText: "Search" }).first().click();
      await page.waitForFunction(
        () => document.body.classList.contains("drawer-open"), null, { timeout: 5000 });
      await page.waitForTimeout(300);
      await page.waitForSelector(".search-panel-input", { state: "visible" });
      const searchDrawer = await page.evaluate(() => {
        const r = document.getElementById("side-panel").getBoundingClientRect();
        return {
          view: document.body.dataset.drawerView,
          width: r.width,
          expected: Math.min(window.innerWidth * 0.86, 340),
          overflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      check(size.name + ": the Search drawer uses the standard drawer width",
        searchDrawer.view === "search" &&
        Math.abs(searchDrawer.width - searchDrawer.expected) <= 1,
        JSON.stringify(searchDrawer));
      check(size.name + ": the Search drawer adds no horizontal overflow",
        searchDrawer.overflow <= 1, String(searchDrawer.overflow));
      await page.click(".search-panel-advanced-toggle");
      const phoneCase = await page.evaluate(() => {
        const row = document.querySelector(".search-panel-filter--case");
        const box = row.querySelector(".search-panel-case");
        return {
          inAdvanced: !!row.closest("#search-panel-advanced"),
          label: row.querySelector(".search-panel-filter-label").textContent.trim(),
          w: getComputedStyle(box).width,
          h: getComputedStyle(box).height,
        };
      });
      check(size.name + ": Match case sits in Advanced at 44 px",
        phoneCase.inAdvanced && phoneCase.label === "Match case" &&
        phoneCase.w === "44px" && phoneCase.h === "44px",
        JSON.stringify(phoneCase));
      const filtersFit = await page.evaluate(() => {
        const grid = document.querySelector(".search-panel-filters");
        const view = document.getElementById("search-view");
        return {
          grid: grid.scrollWidth - grid.clientWidth,
          view: view.scrollWidth - view.clientWidth,
        };
      });
      check(size.name + ": the drawer-width search filters do not clip",
        filtersFit.grid <= 1 && filtersFit.view <= 1, JSON.stringify(filtersFit));
      await page.click(".search-panel-advanced-toggle");
      await page.fill(".search-panel-input", "TODO");
      const clearPhone = await page.evaluate(() => {
        const btn = document.querySelector(".search-panel-clear");
        const input = document.querySelector(".search-panel-input");
        return {
          hidden: btn.hidden,
          w: getComputedStyle(btn).width,
          h: getComputedStyle(btn).height,
          padRight: getComputedStyle(input).paddingRight,
        };
      });
      check(size.name + ": phone search clear is a 44 px target",
        clearPhone.hidden === false &&
        clearPhone.w === "44px" && clearPhone.h === "44px",
        JSON.stringify(clearPhone));
      check(size.name + ": phone search input reserves a 48 px slot",
        clearPhone.padRight === "48px", clearPhone.padRight);
      await page.click(".search-panel-clear");
      await page.waitForFunction(() =>
        document.querySelector(".search-panel-input").value === "");
      check(size.name + ": phone search clear empties and refocuses",
        await page.evaluate(() => document.activeElement ===
          document.querySelector(".search-panel-input")));
      await page.evaluate(() => NB.mobile.closeDrawer());
      await page.waitForFunction(
        () => !document.body.classList.contains("drawer-open"), null, { timeout: 5000 });
      await page.evaluate(() => NB.activity.activate("explorer", false));

      // Browser back closes a drawer without leaving the note.
      await openDrawer(page);
      await openFileFromDrawer(page, "Welcome.md");
      check(size.name + ": choosing a file opens it and closes the drawer",
        await page.evaluate(() => window.NB.tabs.getActive() === "Welcome.md" &&
          !document.body.classList.contains("drawer-open")));
      check(size.name + ": the opened note renders in the reader",
        await page.evaluate(() => /Phone reader smoke test/.test(
          document.getElementById("viewer-content").textContent)));
      const reader = await page.evaluate(() => {
        const rect = (id) => document.getElementById(id).getBoundingClientRect();
        return {
          viewerW: rect("viewer").width,
          readerW: rect("viewer-content").width,
          overflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      check(size.name + ": the reading column is wider than 0",
        reader.viewerW > 0 && reader.readerW > 0,
        "viewer=" + reader.viewerW + " reader=" + reader.readerW);
      check(size.name + ": the reading page still has no horizontal overflow",
        reader.overflow <= 1, String(reader.overflow));
      check(size.name + ": the title shows the note basename",
        (await page.textContent("#mobile-title")).trim() === "Welcome.md");
      check(size.name + ": the address bar carries ?file=",
        (await page.evaluate(() => window.location.search)).indexOf("file=") !== -1,
        await page.evaluate(() => window.location.search));

      await openDrawer(page);
      await page.goBack();
      await page.waitForFunction(
        () => !document.body.classList.contains("drawer-open"), null, { timeout: 5000 });
      check(size.name + ": browser back closes the drawer first",
        await page.evaluate(() => window.NB.tabs.getActive() === "Welcome.md"));

      // --- Sessions in the drawer -----------------------------------
      await page.click('#activity-bar .activity-btn[data-view="sessions"]');
      await page.waitForFunction(
        () => document.body.classList.contains("drawer-open"), null, { timeout: 5000 });
      await page.waitForTimeout(300);
      const sessGeom = await page.evaluate(() => {
        const view = document.getElementById("sessions-view");
        const box = (el) => {
          const r = el.getBoundingClientRect();
          return { w: Math.round(r.width), h: Math.round(r.height) };
        };
        const list = view.querySelector(".sessions-list");
        return {
          visible: !view.hidden && view.getBoundingClientRect().width > 0,
          row: box(view.querySelector(".session-row")),
          add: box(view.querySelector(".session-add")),
          more: box(view.querySelector(".session-more")),
          close: box(view.querySelector(".panel-header .collapse-btn:last-child")),
          listPad: getComputedStyle(list).padding,
        };
      });
      check(size.name + ": Sessions opens in the drawer",
        sessGeom.visible === true);
      check(size.name + ": session row, +, … and close meet the 44 px target",
        [sessGeom.row, sessGeom.add, sessGeom.more, sessGeom.close]
          .every((b) => b.w >= 44 && b.h >= 44),
        JSON.stringify(sessGeom));
      check(size.name + ": the phone session list pads 8 px",
        sessGeom.listPad === "8px 8px 12px", sessGeom.listPad);

      // A second session, created from the drawer's +.
      await page.click("#sessions-view .session-add");
      await page.waitForFunction(
        () => !document.getElementById("session-dialog").hidden, null, { timeout: 5000 });
      await page.fill("#session-name", "Second");
      await page.click("#session-submit");
      await page.waitForFunction(
        () => document.querySelectorAll("#sessions-view .session-row").length === 2,
        null, { timeout: 8000 });
      check(size.name + ": + creates a session and switches to it",
        await page.evaluate(() =>
          window.NB.tabs.getActiveSessionId() !== "main" &&
          document.getElementById("session-dialog").hidden),
        await page.evaluate(() => window.NB.tabs.getActiveSessionId()));

      // Same note: reopen Welcome in the new session, then tap Main.
      await page.evaluate(() => window.NB.mobile.closeDrawer());
      await page.waitForFunction(
        () => !document.body.classList.contains("drawer-open"), null, { timeout: 5000 });
      await openExplorerInDrawer(page);
      await openFileFromDrawer(page, "Welcome.md");
      await page.click('#activity-bar .activity-btn[data-view="sessions"]');
      await page.waitForFunction(
        () => document.body.classList.contains("drawer-open"), null, { timeout: 5000 });
      await page.waitForTimeout(300);
      await page.click(
        '#sessions-view .session-row-wrap[data-session-id="main"] .session-row');
      await page.waitForFunction(
        () => !document.body.classList.contains("drawer-open"), null, { timeout: 5000 });
      check(size.name + ": tapping the session that holds the open note closes the drawer",
        await page.evaluate(() => window.NB.tabs.getActiveSessionId() === "main" &&
          window.NB.tabs.getActive() === "Welcome.md"),
        await page.evaluate(() => window.NB.tabs.getActiveSessionId() + " " +
          window.NB.tabs.getActive()));

      // Different note: open Second.md in Main, then tap the session that
      // holds Welcome.md instead.
      await openExplorerInDrawer(page);
      await openFileFromDrawer(page, "Second.md");
      await page.click('#activity-bar .activity-btn[data-view="sessions"]');
      await page.waitForFunction(
        () => document.body.classList.contains("drawer-open"), null, { timeout: 5000 });
      await page.waitForTimeout(300);
      await page.click(
        '#sessions-view .session-row-wrap:not([data-session-id="main"]) .session-row');
      await page.waitForFunction(
        () => !document.body.classList.contains("drawer-open"), null, { timeout: 5000 });
      check(size.name + ": tapping another session switches the note and closes the drawer",
        await page.evaluate(() => window.NB.tabs.getActiveSessionId() !== "main" &&
          window.NB.tabs.getActive() === "Welcome.md"),
        await page.evaluate(() => window.NB.tabs.getActiveSessionId() + " " +
          window.NB.tabs.getActive()));

      // Empty session: create one, return to a session that holds a note,
      // then tap the empty row from the drawer.
      await page.evaluate(async () => {
        await window.NB.tabs.createSession("Idle");
        window.NB.mobile.closeDrawer();
        await window.NB.tabs.swapTo("main");
      });
      await page.waitForFunction(
        () => window.NB.tabs.getActive() === "Second.md", null, { timeout: 8000 });
      await page.click('#activity-bar .activity-btn[data-view="sessions"]');
      await page.waitForFunction(
        () => document.body.classList.contains("drawer-open"), null, { timeout: 5000 });
      await page.waitForTimeout(300);
      const idleId = await page.evaluate(() => {
        const wrap = Array.from(
          document.querySelectorAll("#sessions-view .session-row-wrap"))
          .find((w) => w.querySelector(".session-name").textContent === "Idle");
        return wrap ? wrap.dataset.sessionId : null;
      });
      await page.click(
        '#sessions-view .session-row-wrap[data-session-id="' + idleId + '"] .session-row');
      await page.waitForFunction(
        () => !document.body.classList.contains("drawer-open"), null, { timeout: 5000 });
      check(size.name + ": tapping an empty session closes the drawer",
        await page.evaluate((id) => window.NB.tabs.getActiveSessionId() === id &&
          window.NB.tabs.getActive() === null &&
          window.location.search === "", idleId),
        await page.evaluate((id) => window.NB.tabs.getActiveSessionId() + " " +
          window.NB.tabs.getActive() + " " + window.location.search, idleId));

      // Back with the create dialog open closes the dialog, not the drawer.
      await page.click('#activity-bar .activity-btn[data-view="sessions"]');
      await page.waitForFunction(
        () => document.body.classList.contains("drawer-open"), null, { timeout: 5000 });
      await page.waitForTimeout(300);
      await page.click("#sessions-view .session-add");
      await page.waitForFunction(
        () => !document.getElementById("session-dialog").hidden, null, { timeout: 5000 });
      await page.goBack();
      await page.waitForFunction(
        () => document.getElementById("session-dialog").hidden, null, { timeout: 5000 });
      check(size.name + ": back closes the session dialog and keeps the drawer open",
        await page.evaluate(() =>
          document.getElementById("session-dialog").hidden &&
          window.NB.dialog.isOpen() === false &&
          document.body.classList.contains("drawer-open")));
      await page.evaluate(() => window.NB.mobile.closeDrawer());
      await page.waitForFunction(
        () => !document.body.classList.contains("drawer-open"), null, { timeout: 5000 });

      // --- More: the sheet, a view row and back ---------------------
      await openExplorerInDrawer(page);
      await openFileFromDrawer(page, "Welcome.md");
      await page.evaluate(() => window.NB.activity.register(
        { id: "demo", icon: "nb-icon-file", label: "Demo" }));
      await page.click("#activity-more-btn");
      await page.waitForFunction(
        () => !document.getElementById("mobile-views-sheet").hidden, null, { timeout: 5000 });
      await page.waitForTimeout(300);
      const sheet = await page.evaluate(() => {
        const host = document.getElementById("mobile-views-sheet");
        const row = host.querySelector(".mobile-more-row");
        return {
          open: !host.hidden && getComputedStyle(host).visibility === "visible",
          expanded: document.getElementById("activity-more-btn").getAttribute("aria-expanded"),
          title: host.querySelector("h2").textContent,
          role: host.getAttribute("role"),
          modal: host.getAttribute("aria-modal"),
          groups: Array.from(host.querySelectorAll(".mobile-more-group"))
            .map((el) => el.textContent),
          rows: Array.from(host.querySelectorAll(".mobile-more-label"))
            .map((el) => el.textContent),
          rowH: Math.round(row.getBoundingClientRect().height),
          danger: !!host.querySelector(".mobile-more-row.is-danger"),
          authEnabled: !!(window.NB.auth.status() || {}).enabled,
          scrim: !document.getElementById("mobile-scrim").hidden,
        };
      });
      check(size.name + ": More opens the sheet as a modal dialog",
        sheet.open && sheet.role === "dialog" && sheet.modal === "true" &&
        sheet.title === "More" && sheet.scrim === true,
        JSON.stringify({ open: sheet.open, role: sheet.role, title: sheet.title }));
      check(size.name + ": More advertises aria-expanded",
        sheet.expanded === "true", sheet.expanded);
      check(size.name + ": the sheet lists Views (the overflow) then App (Settings)",
        sheet.groups.join("|") === "Views|App" &&
        sheet.rows.join("|") === "Search|Tabs|Tags|Demo|Settings",
        sheet.groups.join(",") + " / " + sheet.rows.join(","));
      check(size.name + ": the sheet rows are 52 px",
        sheet.rowH >= 52, String(sheet.rowH));
      check(size.name + ": no Sign out row without auth",
        sheet.danger === false && sheet.authEnabled === false,
        "danger=" + sheet.danger + " auth=" + sheet.authEnabled);
      await page.screenshot({ path: path.join(tmp, "phone-more-" + size.name + ".png") });

      // AC15: the grabber is a drag handle. Driven as a real touch drag over
      // CDP, because page.mouse reports pointerType "mouse" and would never
      // exercise touch-action.
      const grab = await page.locator("#mobile-views-sheet .capture-grabber")
        .boundingBox();
      check(size.name + ": the More grabber has a box to drag", !!grab,
        JSON.stringify(grab));
      const dragX = Math.round(grab.x + grab.width / 2);
      const dragY = Math.round(grab.y + grab.height / 2);
      const cdp = await page.context().newCDPSession(page);
      const touch = (type, y) => cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: type === "touchEnd" ? [] : [{ x: dragX, y }],
      });
      await touch("touchStart", dragY);
      let follow = null;
      for (let step = 1; step <= 6; step++) {
        await touch("touchMove", dragY + step * 30);
        if (step === 3) {
          follow = await page.evaluate(() => {
            const sheet = document.getElementById("mobile-views-sheet");
            return {
              tf: sheet.style.transform,
              dragging: sheet.classList.contains("is-dragging"),
            };
          });
        }
      }
      const followDy = follow && parseFloat((follow.tf.match(/translateY\(([\d.]+)px\)/) || [])[1]);
      check(size.name + ": the sheet follows the finger and drops the slide",
        !!follow && follow.dragging && followDy >= 60 && followDy <= 95,
        JSON.stringify(follow));
      await touch("touchEnd", 0);
      await page.waitForFunction(
        () => document.getElementById("mobile-views-sheet").hidden,
        null, { timeout: 5000 });
      check(size.name + ": a touch drag on the grabber closes the sheet and resets it",
        await page.evaluate(() =>
          !document.body.classList.contains("views-open") &&
          document.getElementById("mobile-views-sheet").style.transform === "" &&
          !document.getElementById("mobile-views-sheet").classList.contains("is-dragging") &&
          document.activeElement === document.getElementById("activity-more-btn")));
      await cdp.detach();
      await page.click("#activity-more-btn");
      await page.waitForFunction(
        () => !document.getElementById("mobile-views-sheet").hidden,
        null, { timeout: 5000 });

      await page.locator("#mobile-views-sheet .mobile-more-row").first().click();
      await page.waitForFunction(
        () => document.body.classList.contains("drawer-open"), null, { timeout: 5000 });
      check(size.name + ": a More view row opens the drawer and hides the sheet",
        await page.evaluate(() =>
          document.getElementById("mobile-views-sheet").hidden &&
          document.body.dataset.drawerView === "search" &&
          document.getElementById("activity-more-btn").getAttribute("aria-expanded") === "false"));
      await page.goBack();
      await page.waitForFunction(
        () => !document.body.classList.contains("drawer-open"), null, { timeout: 5000 });
      check(size.name + ": back from a view row returns to the note",
        await page.evaluate(() => window.NB.tabs.getActive() === "Welcome.md" &&
          window.location.search.indexOf("file=Welcome.md") !== -1),
        await page.evaluate(() => window.NB.tabs.getActive() + " " + window.location.search));

      // Note-header … menu opens without navigating.
      const urlBefore = page.url();
      await page.click("#mobile-more");
      await page.waitForSelector("#nb-menu:not([hidden])", { timeout: 5000 });
      const menuItems = await page.locator("#nb-menu button").allTextContents();
      check(size.name + ": the note … menu is Edit note / Reload / Copy link / Show in Browse",
        menuItems.join("|") === "Edit note|Reload|Copy link|Show in Browse",
        menuItems.join(","));
      check(size.name + ": opening … does not navigate",
        page.url() === urlBefore);
      const menuGeom = await page.locator("#nb-menu button").first()
        .evaluate((b) => {
          const r = b.getBoundingClientRect();
          return { w: r.width, h: r.height };
        });
      check(size.name + ": menu items meet the 44 px target",
        menuGeom.w >= 44 && menuGeom.h >= 44, JSON.stringify(menuGeom));
      await page.keyboard.press("Escape");
      await page.waitForFunction(
        () => document.getElementById("nb-menu").hidden, null, { timeout: 5000 });

      // --- WYSIWYG editing from the note menu -----------------------
      check(size.name + ": the top bar has no edit control",
        await page.evaluate(() =>
          getComputedStyle(document.getElementById("hybrid-toggle")).display === "none" &&
          getComputedStyle(document.getElementById("edit-toggle")).display === "none"));
      await page.click("#mobile-more");
      await page.waitForSelector("#nb-menu:not([hidden])", { timeout: 5000 });
      await page.locator("#nb-menu button").first().click();
      await page.waitForFunction(
        () => document.getElementById("viewer-content")
          .getAttribute("contenteditable") === "true", null, { timeout: 5000 });
      const editUi = await page.evaluate(() => {
        const bar = document.getElementById("edit-bar");
        const btns = Array.from(bar.querySelectorAll(".eb"))
          .filter((b) => b.offsetParent !== null)
          .map((b) => b.getBoundingClientRect());
        const barRect = bar.getBoundingClientRect();
        const seps = Array.from(bar.querySelectorAll(".eb-sep"))
          .filter((s) => s.offsetParent !== null)
          .map((s) => s.getBoundingClientRect());
        return {
          barVisible: !bar.hidden && barRect.height > 0,
          barHeight: barRect.height,
          saveVisible: !document.getElementById("save-btn").hidden,
          btnMinW: btns.length ? Math.min(...btns.map((r) => r.width)) : 0,
          btnMinH: btns.length ? Math.min(...btns.map((r) => r.height)) : 0,
          clipped: btns.filter((r) => r.top < barRect.top - 0.5 ||
            r.bottom > barRect.bottom + 0.5).length,
          sepCount: seps.length,
          sepH: [...new Set(seps.map((r) => Math.round(r.height)))],
          scrolls: bar.scrollWidth > bar.clientWidth,
          editOpen: document.body.classList.contains("edit-open"),
          overflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      check(size.name + ": editing shows the formatting bar",
        editUi.barVisible && editUi.editOpen);
      check(size.name + ": toolbar buttons meet the 44 px touch target",
        editUi.btnMinW >= 44 && editUi.btnMinH >= 44,
        editUi.btnMinW + "x" + editUi.btnMinH);
      // The desktop bar's compact tier must not reach the strip: one 52 px
      // row, nothing clipped (docs/ui/edit-bar-density.md AC3, which keeps
      // source-editor.md E10 / AC21 whole).
      check(size.name + ": the phone bar stays one 52 px row, nothing clipped",
        Math.round(editUi.barHeight) === 52 && editUi.clipped === 0,
        editUi.barHeight + " px, clipped " + editUi.clipped);
      // The base rule shrank the separator's height to --space-5; the phone
      // rule restates --space-6, so the strip keeps its 24 px separators.
      check(size.name + ": the phone separators keep their 24 px height",
        editUi.sepCount > 0 && editUi.sepH.length === 1 && editUi.sepH[0] === 24,
        JSON.stringify(editUi.sepH));
      check(size.name + ": Save is visible in the phone toolbar",
        editUi.saveVisible);
      check(size.name + ": editing adds no horizontal page overflow",
        editUi.overflow <= 1, String(editUi.overflow));
      if (size.name === "390x844") {
        check(size.name + ": the 390 phone strip overflows and scrolls sideways",
          editUi.scrolls === true, String(editUi.scrolls));
      }
      const phoneMenu = await page.evaluate(() => {
        const btn = document.querySelector('#edit-bar [data-act="more-menu"]');
        btn.click();
        const menu = document.querySelector(".eb-more-menu");
        const r = menu.getBoundingClientRect();
        return {
          open: !menu.hidden,
          pos: getComputedStyle(menu).position,
          left: r.left, right: r.right, top: r.top, bottom: r.bottom,
          vw: window.innerWidth, vh: window.innerHeight,
          rows: menu.querySelectorAll("button.eb:not([hidden])").length,
        };
      });
      check(size.name + ": the More menu opens as a fixed overlay inside the viewport",
        phoneMenu.open && phoneMenu.pos === "fixed" &&
        phoneMenu.left >= 0 && phoneMenu.right <= phoneMenu.vw + 0.5 &&
        phoneMenu.top >= 0 && phoneMenu.bottom <= phoneMenu.vh + 0.5 &&
        phoneMenu.rows >= 5,
        JSON.stringify(phoneMenu));
      await page.keyboard.press("ArrowDown");
      const phoneArrow = await page.evaluate(() => ({
        act: document.activeElement && document.activeElement.dataset.act,
      }));
      check(size.name + ": ArrowDown skips the hidden phone submenu rows",
        ["codeblock", "hr", "clear", "hybrid-debug-btn"].indexOf(phoneArrow.act) !== -1,
        JSON.stringify(phoneArrow));
      await page.keyboard.press("Escape");
      check(size.name + ": Esc closes the phone menu",
        await page.evaluate(() => document.querySelector(".eb-more-menu").hidden));

      // A toolbar tap formats the user's selection and keeps the editor
      // focused (the touch keyboard must stay up).
      await page.evaluate(() => {
        const vc = document.getElementById("viewer-content");
        const p = vc.querySelector("p");
        const range = document.createRange();
        range.selectNodeContents(p);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        vc.focus();
      });
      // The note may already be bold from the previous viewport run, so
      // assert the state flips rather than that bold is now on.
      const boldBefore = await page.evaluate(() =>
        !!document.querySelector("#viewer-content b, #viewer-content strong"));
      await page.tap('#edit-bar .eb[data-act="bold"]');
      check(size.name + ": a toolbar tap formats the selection",
        await page.evaluate((was) =>
          (!!document.querySelector("#viewer-content b, #viewer-content strong")) !== was,
        boldBefore));
      check(size.name + ": a toolbar tap keeps the editor focused",
        await page.evaluate(() =>
          document.activeElement === document.getElementById("viewer-content")));

      // Type at the end of the note and save through the API.
      await page.evaluate(() => {
        const vc = document.getElementById("viewer-content");
        const last = vc.querySelector("p:last-of-type") || vc.lastElementChild;
        const range = document.createRange();
        range.selectNodeContents(last);
        range.collapse(false);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        vc.focus();
      });
      await page.keyboard.type(" Edited on phone.");
      await page.evaluate(() => window.NB.hybrid.save());
      await page.waitForFunction(() => !window.NB.hybrid.isDirty(), null,
        { timeout: 5000 });
      const diskAfterEdit = fs.readFileSync(path.join(DATA, "Welcome.md"), "utf8");
      check(size.name + ": typed text reaches the file",
        /Edited on phone\./.test(diskAfterEdit), diskAfterEdit.slice(0, 120));

      // Back leaves edit mode and stays on the note.
      await page.goBack();
      await page.waitForFunction(
        () => !document.body.classList.contains("edit-open"), null, { timeout: 5000 });
      check(size.name + ": back leaves edit mode and stays on the note",
        await page.evaluate(() =>
          document.getElementById("viewer-content")
            .getAttribute("contenteditable") === null &&
          window.NB.tabs.getActive() === "Welcome.md"));

      // --- T-RULE-19: the phone tap on a rule's halves (AC12) -------
      // Hybrid is reachable on the phone through the note menu's "Edit
      // note" (the top bar has no edit control). A tap on the rule band
      // must place the caret on the tapped half, open the editor, and
      // leave no phantom selection; the file is untouched.
      const RULE_PHONE = "alpha\n\n---\n\nomega\n";
      await page.evaluate(() => window.NB.tabs.open("Rule.md"));
      await page.waitForFunction(() => window.NB.tabs.getActive() === "Rule.md",
        null, { timeout: 8000 });
      await page.waitForTimeout(300);
      await page.click("#mobile-more");
      await page.waitForSelector("#nb-menu:not([hidden])", { timeout: 5000 });
      await page.locator("#nb-menu button").first().click();
      await page.waitForFunction(() => document.getElementById("viewer-content")
        .getAttribute("contenteditable") === "true", null, { timeout: 5000 });
      await page.waitForSelector("#viewer-content > .nb-rule",
        { state: "attached", timeout: 8000 });
      await page.waitForTimeout(300);
      const phoneRule = await page.evaluate(() => {
        const b = document.querySelector("#viewer-content > .nb-rule")
          .getBoundingClientRect();
        return { left: b.left, right: b.right, y: b.top + b.height / 2 };
      });
      const phoneSide = () => page.evaluate(() => {
        const sel = window.getSelection();
        const r = sel.rangeCount ? sel.getRangeAt(0) : null;
        const node = r && r.startContainer;
        const el = node ? (node.nodeType === 3 ? node.parentElement : node) : null;
        const w = document.querySelector("#viewer-content > .nb-rule");
        const start = w && w.querySelector(".nb-rule-start");
        const end = w && w.querySelector(".nb-rule-end");
        return {
          side: start && (el === start || start.contains(node)) ? "before"
            : end && (el === end || end.contains(node)) ? "after" : null,
          collapsed: sel.isCollapsed,
          marked: !!w && w.classList.contains("nb-hr-selected"),
          focused: document.activeElement ===
            document.getElementById("viewer-content"),
        };
      });
      await page.touchscreen.tap(phoneRule.left + 10, phoneRule.y);
      await page.waitForTimeout(250);
      const tapLeft = await phoneSide();
      await page.touchscreen.tap(phoneRule.right - 10, phoneRule.y);
      await page.waitForTimeout(250);
      const tapRight = await phoneSide();
      check(size.name + ": T-RULE-19: a tap on the rule's left half places the caret at |---",
        tapLeft.collapsed && tapLeft.side === "before", JSON.stringify(tapLeft));
      check(size.name + ": T-RULE-19: a tap on the rule's right half places the caret at ---|",
        tapRight.collapsed && tapRight.side === "after", JSON.stringify(tapRight));
      check(size.name + ": T-RULE-19: a tap opens the editor and leaves no phantom selection",
        tapLeft.focused && tapRight.focused && !tapLeft.marked && !tapRight.marked,
        JSON.stringify({ left: tapLeft, right: tapRight }));
      await page.evaluate(() => window.NB.hybrid.save());
      await page.waitForTimeout(200);
      check(size.name + ": T-RULE-19: the taps write no bytes",
        fs.readFileSync(path.join(DATA, "Rule.md"), "utf8") === RULE_PHONE,
        JSON.stringify(fs.readFileSync(path.join(DATA, "Rule.md"), "utf8")));
      await page.evaluate(() => window.NB.hybrid.exit(false));
      await page.waitForTimeout(200);

      check(size.name + ": no uncaught page errors", pageErrors.length === 0,
        pageErrors.join(" | "));

      await page.screenshot({ path: path.join(tmp, "phone-" + size.name + ".png") });
      await ctx.close();
    }

    // --- Phone settings: four segments, the rail editor, wallpaper --
    // docs/ui/mobile-settings.md §8 (AC1-AC7, AC9-AC13, AC15-AC19).
    {
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
        serviceWorkers: "block",
      });
      const page = await ctx.newPage();
      const pageErrors = [];
      const cfgPosts = [];
      page.on("pageerror", (e) => pageErrors.push(String(e)));
      page.on("request", (r) => {
        if (r.method() !== "POST") return;
        const u = new URL(r.url());
        if (u.pathname !== "/api/config") return;
        try { cfgPosts.push(JSON.parse(r.postData() || "{}")); }
        catch (_) { cfgPosts.push({}); }
      });
      await page.goto(BASE + "/");
      await bootApp(page);

      const openSettings = async () => {
        await page.evaluate(() => window.NB.mobile.openSettings());
        await page.waitForFunction(
          () => !document.getElementById("mobile-settings").hidden,
          null, { timeout: 5000 });
        // openSettings focuses the close button at 220 ms; let it land.
        await page.waitForTimeout(320);
      };
      const settingsState = () => page.evaluate(() => {
        const host = document.getElementById("mobile-settings");
        const tabs = Array.from(host.querySelectorAll(".mobile-settings-tab"));
        const panels = ["appearance", "rail", "wallpaper", "server"]
          .map((n) => document.getElementById("mobile-panel-" + n));
        const visible = panels.filter((p) => !p.hidden);
        return {
          hostHidden: host.hidden,
          position: getComputedStyle(host).position,
          tablistRole: host.querySelector(".mobile-settings-tabs")
            .getAttribute("role"),
          tablistLabel: host.querySelector(".mobile-settings-tabs")
            .getAttribute("aria-label"),
          labels: tabs.map((t) => t.textContent),
          tabRoles: tabs.map((t) => t.getAttribute("role")),
          controls: tabs.map((t) => t.getAttribute("aria-controls")),
          selected: tabs.filter((t) => t.getAttribute("aria-selected") === "true")
            .map((t) => t.dataset.tab),
          tabindex: tabs.map((t) => t.tabIndex),
          visibleIds: visible.map((p) => p.id),
          panels: panels.map((p) => ({
            id: p.id,
            role: p.getAttribute("role"),
            labelledby: p.getAttribute("aria-labelledby"),
            tabindex: p.tabIndex,
            labels: Array.from(p.querySelectorAll(".mobile-settings-label"))
              .map((e) => e.textContent),
            note: (p.querySelector(".mobile-settings-note") || {}).textContent,
          })),
          focused: document.activeElement && document.activeElement.id,
        };
      });
      const geometry = () => page.evaluate(() => {
        const host = document.getElementById("mobile-settings");
        const head = host.querySelector(".mobile-settings-head");
        const tabs = host.querySelector(".mobile-settings-tabs");
        const panel = host.querySelector('[role="tabpanel"]:not([hidden])');
        const rect = (el) => {
          const r = el.getBoundingClientRect();
          return { top: r.top, bottom: r.bottom, left: r.left, h: r.height,
            w: r.width };
        };
        const tabRects = Array.from(tabs.querySelectorAll(".mobile-settings-tab"))
          .map(rect);
        const railBtns = Array.from(panel.querySelectorAll(".mobile-rail-btn"))
          .map(rect);
        return {
          vw: window.innerWidth,
          vh: window.innerHeight,
          pageScrollX: document.documentElement.scrollWidth - window.innerWidth,
          pageScrollY: window.scrollY,
          pageScrollH: document.documentElement.scrollHeight,
          host: rect(host),
          hostPosition: getComputedStyle(host).position,
          head: rect(head),
          tabs: rect(tabs),
          tabRects,
          panelId: panel.id,
          panel: rect(panel),
          panelClientH: panel.clientHeight,
          panelScrollH: panel.scrollHeight,
          panelOverflowX: panel.scrollWidth - panel.clientWidth,
          panelScrollTop: panel.scrollTop,
          railBtns,
        };
      });
      const activePanelOverflow = () => page.evaluate(() => {
        const panel = document.querySelector(
          '#mobile-settings [role="tabpanel"]:not([hidden])');
        return {
          id: panel.id,
          x: panel.scrollWidth - panel.clientWidth,
          pageX: document.documentElement.scrollWidth - window.innerWidth,
          scrollH: panel.scrollHeight,
          clientH: panel.clientHeight,
        };
      });
      const controlGeom = () => page.evaluate(() => {
        const panel = document.querySelector(
          '#mobile-settings [role="tabpanel"]:not([hidden])');
        return Array.from(panel.querySelectorAll(
          ".mobile-settings-row.is-control")).map((row) => {
          const ctl = row.lastElementChild;
          const r = ctl.getBoundingClientRect();
          return {
            label: row.querySelector(".mobile-settings-label").textContent,
            tag: ctl.tagName,
            left: Math.round(r.left),
            w: Math.round(r.width),
            h: Math.round(r.height),
          };
        });
      });
      const tabClick = async (name) => {
        await page.click("#mobile-tab-" + name);
        await page.waitForFunction((n) => {
          const p = document.getElementById("mobile-panel-" + n);
          return p && !p.hidden;
        }, name, { timeout: 5000 });
      };

      await openSettings();

      // --- AC1/AC3: four segments, a real tablist ------------------
      const s = await settingsState();
      check("settings AC1: four segments, each owning its panel",
        s.labels.join("|") === "Appearance|Rail|Wallpaper|Server" &&
        s.controls.join(",") === "mobile-panel-appearance,mobile-panel-rail," +
          "mobile-panel-wallpaper,mobile-panel-server",
        s.labels.join(","));
      check("settings AC1: exactly one panel is visible",
        s.visibleIds.length === 1 && s.visibleIds[0] === "mobile-panel-appearance",
        s.visibleIds.join(","));
      check("settings AC1: every panel holds the rows of §1",
        s.panels[0].labels.join(",") === "Theme,Accent,Text size" &&
        s.panels[1].note ===
          "The first five are on the rail; the rest are in More." &&
        s.panels[2].labels.join(",") === "Pattern,Colour,Intensity,Scroll" &&
        s.panels[3].labels.join(",") === "Server",
        JSON.stringify(s.panels.map((p) => p.labels)));
      check("settings AC3: role=tablist labelled Settings sections",
        s.tablistRole === "tablist" && s.tablistLabel === "Settings sections" &&
        s.tabRoles.every((r) => r === "tab"),
        s.tablistRole + " " + s.tablistLabel);
      check("settings AC3: panels are tabpanels labelled by their tab, tabindex 0",
        s.panels.every((p) => p.role === "tabpanel" &&
          p.labelledby === "mobile-tab-" + p.id.replace("mobile-panel-", "") &&
          p.tabindex === 0),
        JSON.stringify(s.panels.map((p) => p.labelledby + ":" + p.tabindex)));
      check("settings AC3: roving tabindex 0 on the selected tab, -1 on the rest",
        s.selected.join(",") === "appearance" &&
        s.tabindex.join(",") === "0,-1,-1,-1",
        s.selected.join(",") + " " + s.tabindex.join(","));

      await page.focus("#mobile-tab-appearance");
      await page.keyboard.press("ArrowRight");
      let k = await settingsState();
      check("settings AC3: → selects Rail, shows it and keeps focus on the tab",
        k.selected.join(",") === "rail" &&
        k.visibleIds.join(",") === "mobile-panel-rail" &&
        k.focused === "mobile-tab-rail" &&
        k.tabindex.join(",") === "-1,0,-1,-1",
        k.selected.join(",") + " focus=" + k.focused);
      await page.keyboard.press("ArrowLeft");
      k = await settingsState();
      check("settings AC3: ← returns to Appearance and keeps focus",
        k.selected.join(",") === "appearance" &&
        k.visibleIds.join(",") === "mobile-panel-appearance" &&
        k.focused === "mobile-tab-appearance",
        k.selected.join(",") + " focus=" + k.focused);
      await page.keyboard.press("ArrowLeft");
      k = await settingsState();
      check("settings AC3: ← wraps from the first tab to the last",
        k.selected.join(",") === "server" && k.focused === "mobile-tab-server",
        k.selected.join(","));
      await page.keyboard.press("ArrowRight");
      k = await settingsState();
      check("settings AC3: → wraps from the last tab to the first",
        k.selected.join(",") === "appearance" &&
        k.focused === "mobile-tab-appearance",
        k.selected.join(","));
      await page.focus("#mobile-tab-wallpaper");
      await page.keyboard.press("Home");
      k = await settingsState();
      check("settings AC3: Home selects the first tab and keeps focus",
        k.selected.join(",") === "appearance" &&
        k.focused === "mobile-tab-appearance");
      await page.keyboard.press("End");
      k = await settingsState();
      check("settings AC3: End selects the last tab and keeps focus",
        k.selected.join(",") === "server" && k.focused === "mobile-tab-server");

      // --- AC2: the page is 100dvh and the Rail panel fits at 390 ---
      await tabClick("rail");
      let g = await geometry();
      check("settings AC2: the page is fixed to the viewport at 390",
        g.hostPosition === "fixed" &&
        Math.abs(g.host.h - g.vh) <= 1 &&
        Math.abs(g.host.top) <= 1 && Math.abs(g.host.bottom - g.vh) <= 1,
        JSON.stringify({ h: g.host.h, vh: g.vh, top: g.host.top }));
      check("settings AC2: the head is 52 and the tab strip 44",
        Math.abs(g.head.h - 52) <= 1 && Math.abs(g.tabs.h - 44) <= 1,
        "head=" + g.head.h + " tabs=" + g.tabs.h);
      check("settings AC2: the body is 748 and the Rail panel does not scroll",
        g.panelId === "mobile-panel-rail" &&
        Math.abs(g.panelClientH - (g.vh - 52 - 44)) <= 1 &&
        g.panelScrollH <= g.panelClientH + 1 && g.panelScrollTop === 0,
        JSON.stringify({ client: g.panelClientH, scrollH: g.panelScrollH }));
      check("settings AC2: the page itself never scrolls at 390",
        g.pageScrollY === 0 &&
        g.pageScrollH <= g.vh + 1 && g.pageScrollX <= 1,
        "scrollH=" + g.pageScrollH + " vh=" + g.vh);
      check("settings AC19: every tab is 44 high",
        g.tabRects.length === 4 &&
        g.tabRects.every((r) => Math.abs(r.h - 44) <= 1 && r.w > 0),
        JSON.stringify(g.tabRects.map((r) => Math.round(r.h))));
      check("settings AC19: every rail control is at least 44 x 44",
        g.railBtns.length >= 8 &&
        g.railBtns.every((r) => r.w >= 44 && r.h >= 44),
        JSON.stringify(g.railBtns.map((r) => Math.round(r.w) + "x" +
          Math.round(r.h))));
      const railStatus = await page.evaluate(() => {
        const st = document.getElementById("mobile-rail-status");
        return { role: st.getAttribute("role"), cls: st.className,
          outside: st.parentElement === document.getElementById("mobile-settings") &&
            st.closest('[role="tabpanel"]') === null,
          text: st.textContent };
      });
      check("settings AC17: the status region is an sr-only status outside the panels",
        railStatus.role === "status" && /sr-only/.test(railStatus.cls) &&
        railStatus.outside === true,
        JSON.stringify(railStatus));

      // --- AC7/AC19: the select and the 198 px control column -------
      await tabClick("wallpaper");
      let controls = await controlGeom();
      const sel = await page.evaluate(() => {
        const el = document.getElementById("mobile-wallpaper-colour");
        const r = el.getBoundingClientRect();
        const label = document.querySelector(
          'label[for="mobile-wallpaper-colour"]');
        return { tag: el.tagName, w: Math.round(r.width), h: Math.round(r.height),
          left: Math.round(r.left), name: el.getAttribute("aria-label"),
          labelText: label && label.textContent,
          options: Array.from(el.options).map((o) => o.textContent) };
      });
      check("settings AC7: colour is a 44 px select filling the 198 px column",
        sel.tag === "SELECT" && Math.abs(sel.h - 44) <= 1 &&
        Math.abs(sel.w - 198) <= 1 && Math.abs(sel.left - 176) <= 1 &&
        sel.labelText === "Colour" && sel.name === "Wallpaper colour",
        JSON.stringify(sel));
      check("settings AC7: the select offers the five colours in desktop order",
        sel.options.join(",") === "Neutral,Blue,Green,Purple,Amber",
        sel.options.join(","));
      check("settings AC19: every Wallpaper control shares one x and one 198 width",
        controls.length === 4 &&
        controls.every((c) => Math.abs(c.left - 176) <= 1 &&
          Math.abs(c.w - 198) <= 1),
        JSON.stringify(controls));
      let ov = await activePanelOverflow();
      check("settings AC7: the Wallpaper panel has no horizontal overflow at 390",
        ov.x <= 1 && ov.pageX <= 1, JSON.stringify(ov));
      await tabClick("appearance");
      const appControls = await controlGeom();
      check("settings AC19: every Appearance control shares one x and one 198 width",
        appControls.length === 3 &&
        appControls.every((c) => Math.abs(c.left - 176) <= 1 &&
          Math.abs(c.w - 198) <= 1),
        JSON.stringify(appControls));
      await tabClick("wallpaper");

      // --- AC5/AC6: a wallpaper pick applies and persists ----------
      const cfgBefore = await (await fetch(BASE + "/api/config")).json();
      await fetch(BASE + "/api/config", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(Object.assign({}, cfgBefore, {
          theme: "dark",
          openFiles: ["Welcome.md"],
          activeFile: "Welcome.md",
          sidebarWidth: 300,
          siteTitle: "Notebook",
        })),
      });
      await page.waitForTimeout(600);
      const postsBefore = cfgPosts.length;
      await page.click('#mobile-panel-wallpaper [role="group"]' +
        '[aria-label="Wallpaper pattern"] button:has-text("Grid")');
      const gridApplied = await page.waitForFunction(
        () => document.getElementById("viewer-content")
          .classList.contains("wallpaper-grid"),
        null, { timeout: 5000 }).then(() => true).catch(() => false);
      check("settings AC5: picking Grid paints #viewer-content", gridApplied,
        await page.evaluate(() => document.getElementById("viewer-content")
          .className));
      const postedGrid = await (async () => {
        const deadline = Date.now() + 4000;
        while (Date.now() < deadline) {
          if (cfgPosts.slice(postsBefore).some((b) => b.wallpaper === "grid")) {
            return true;
          }
          await page.waitForTimeout(100);
        }
        return false;
      })();
      const pickPosts = cfgPosts.slice(postsBefore);
      check("settings AC6: one named keyed write, never a keyless POST",
        postedGrid && pickPosts.length === 1 &&
        Object.prototype.hasOwnProperty.call(pickPosts[0], "wallpaper"),
        "posts=" + pickPosts.length + " " + JSON.stringify(pickPosts.map((b) =>
          Object.keys(b).filter((k) => /^wallpaper/.test(k)))));
      // The blob is the fresh server config with the named keys merged over
      // it: every global desktop key survives, and the workspace-owned keys
      // never enter it (they belong to /api/workspace-state).
      check("settings AC5: the blob is a complete merged write",
        pickPosts.length === 1 && pickPosts[0].wallpaper === "grid" &&
        pickPosts[0].theme === "dark" &&
        pickPosts[0].sidebarWidth === 300 &&
        pickPosts[0].siteTitle === "Notebook" &&
        pickPosts[0].openFiles === undefined &&
        pickPosts[0].activeFile === undefined,
        JSON.stringify({ t: pickPosts[0] && pickPosts[0].theme,
          w: pickPosts[0] && pickPosts[0].sidebarWidth,
          site: pickPosts[0] && pickPosts[0].siteTitle,
          open: pickPosts[0] && pickPosts[0].openFiles }));
      const stored = await (await fetch(BASE + "/api/config")).json();
      check("settings AC5: the server holds wallpaper=grid and keeps the desktop key",
        stored.wallpaper === "grid" && stored.theme === "dark",
        "wallpaper=" + stored.wallpaper + " theme=" + stored.theme);

      // A pick keeps focus on the picked button.
      const focusAfterPick = await page.evaluate(() => {
        const on = document.querySelector(
          '#mobile-panel-wallpaper [role="group"]' +
          '[aria-label="Wallpaper pattern"] button.on');
        return { text: on && on.textContent,
          focused: document.activeElement === on };
      });
      check("settings AC18: a pick keeps focus on the picked button",
        focusAfterPick.text === "Grid" && focusAfterPick.focused === true,
        JSON.stringify(focusAfterPick));

      // --- AC7/AC19: the control column at 320 ---------------------
      // (measured in the 320 pass below.)

      // --- AC9/AC10/AC11/AC12/AC13/AC18: the rail editor -----------
      await tabClick("rail");
      const railState = () => page.evaluate(() => {
        const list = document.querySelector(
          '#mobile-panel-rail .mobile-rail-list');
        const rows = Array.from(list.querySelectorAll(".mobile-rail-row"));
        const hidden = Array.from(document.querySelectorAll(
          '#mobile-panel-rail .mobile-rail-row.is-hidden'));
        const kids = Array.from(list.children).map((k) =>
          k.dataset.view || "|sep|");
        return {
          rows: rows.map((r) => r.dataset.view),
          hidden: hidden.map((r) => r.dataset.view),
          kids,
          sep: (() => {
            const el = list.querySelector('[role="separator"]');
            return el ? { label: el.getAttribute("aria-label"),
              text: el.textContent } : null;
          })(),
          group: (() => {
            const el = document.querySelector(
              '#mobile-panel-rail .mobile-settings-group.is-sub');
            return el ? el.textContent : null;
          })(),
          status: document.getElementById("mobile-rail-status").textContent,
          railIds: Array.from(document.querySelectorAll(
            "#activity-bar .activity-btn[data-view]"))
            .map((b) => b.dataset.view),
          active: document.activeElement &&
            (document.activeElement.getAttribute("aria-label") ||
              document.activeElement.textContent),
          firstUp: (() => {
            const r = list.querySelector('.mobile-rail-row');
            const b = r && r.querySelector('[data-act="up"]');
            return b ? b.disabled : null;
          })(),
          lastDown: (() => {
            const rowsAll = Array.from(list.querySelectorAll(
              ".mobile-rail-row"));
            const b = rowsAll[rowsAll.length - 1] &&
              rowsAll[rowsAll.length - 1].querySelector('[data-act="down"]');
            return b ? b.disabled : null;
          })(),
          names: rows.map((r) => ({
            up: r.querySelector('[data-act="up"]').getAttribute("aria-label"),
            down: r.querySelector('[data-act="down"]').getAttribute("aria-label"),
            hide: r.querySelector('[data-act="hide"]').getAttribute("aria-label"),
            label: r.querySelector(".mobile-settings-label").textContent,
          })),
        };
      });
      let rs = await railState();
      check("settings AC9: eight rows in registration order, never AI or Outline",
        rs.rows.join(",") ===
          "explorer,sessions,pinned,bookmarks,recent,search,tabs,tags" &&
        rs.hidden.length === 0 &&
        !/AI Assistant|Outline/.test(
          await page.textContent("#mobile-panel-rail")),
        rs.rows.join(","));
      check("settings AC10: the divider follows the fifth visible row",
        rs.kids.join(",") ===
          "explorer,sessions,pinned,bookmarks,recent,|sep|,search,tabs,tags" &&
        rs.sep && rs.sep.label === "Rail ends here; the rest are in More" &&
        rs.sep.text === "More",
        rs.kids.join(","));
      check("settings AC12: the first ↑ and the last ↓ are disabled",
        rs.firstUp === true && rs.lastDown === true,
        "firstUp=" + rs.firstUp + " lastDown=" + rs.lastDown);
      check("settings AC18: every rail button names its view and action",
        rs.names.every((n) => n.up === "Move " + n.label + " up" &&
          n.down === "Move " + n.label + " down" &&
          n.hide === "Hide " + n.label),
        JSON.stringify(rs.names[0]));

      // ↓ on row 1 swaps it with row 2, re-renders the rail and posts.
      const postsBeforeMove = cfgPosts.length;
      await page.click('.mobile-rail-row[data-view="explorer"] [data-act="down"]');
      await page.waitForFunction(() => {
        const rows = Array.from(document.querySelectorAll(
          '#mobile-panel-rail .mobile-rail-list .mobile-rail-row'));
        return rows[0] && rows[0].dataset.view === "sessions";
      }, null, { timeout: 5000 });
      rs = await railState();
      check("settings AC11: ↓ on row 1 swaps it with row 2 on the rail",
        rs.rows.slice(0, 2).join(",") === "sessions,explorer" &&
        rs.railIds.slice(0, 2).join(",") === "sessions,explorer",
        rs.rows.join(",") + " rail=" + rs.railIds.join(","));
      const postedOrder = await (async () => {
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline) {
          const hit = cfgPosts.slice(postsBeforeMove).find((b) =>
            (b.sidebarOrder || []).slice(0, 2).join(",") ===
              "sessions,explorer");
          if (hit) return hit;
          await page.waitForTimeout(100);
        }
        return null;
      })();
      check("settings AC11: the move posts sidebarOrder",
        rs.status === "Explorer moved to position 2 of 8, on the rail." &&
        !!postedOrder && cfgPosts.length === postsBeforeMove + 1,
        "status=" + rs.status + " posts=" +
          (cfgPosts.length - postsBeforeMove));
      await page.click('.mobile-rail-row[data-view="explorer"] [data-act="up"]');
      await page.waitForFunction(() => {
        const rows = Array.from(document.querySelectorAll(
          '#mobile-panel-rail .mobile-rail-list .mobile-rail-row'));
        return rows[0] && rows[0].dataset.view === "explorer";
      }, null, { timeout: 5000 });

      // ↑ on row 2: focus lands on its ↓, never on the disabled ↑.
      await page.click('.mobile-rail-row[data-view="sessions"] [data-act="up"]');
      await page.waitForFunction(() => {
        const rows = Array.from(document.querySelectorAll(
          '#mobile-panel-rail .mobile-rail-list .mobile-rail-row'));
        return rows[0] && rows[0].dataset.view === "sessions";
      }, null, { timeout: 5000 });
      rs = await railState();
      check("settings AC12: after ↑ focus is the row's ↓, not <body>",
        rs.active === "Move Sessions down",
        "active=" + rs.active);
      const trap = await page.evaluate(() => {
        const host = document.getElementById("mobile-settings");
        const items = Array.from(host.querySelectorAll(
          'button:not([disabled]), [href], input:not([disabled]), ' +
          'select:not([disabled]), textarea:not([disabled]), ' +
          '[tabindex]:not([tabindex="-1"])')).filter((el) => el.offsetParent !== null);
        return { first: items[0] && items[0].className,
          last: items[items.length - 1] && items[items.length - 1].className };
      });
      await page.evaluate(() => {
        const host = document.getElementById("mobile-settings");
        const items = Array.from(host.querySelectorAll(
          'button:not([disabled]), [href], input:not([disabled]), ' +
          'select:not([disabled]), textarea:not([disabled]), ' +
          '[tabindex]:not([tabindex="-1"])')).filter((el) => el.offsetParent !== null);
        items[items.length - 1].focus();
      });
      await page.keyboard.press("Tab");
      check("settings AC12: the trap still wraps Tab to the first control",
        await page.evaluate(() => document.activeElement ===
          document.querySelector("#mobile-settings .mobile-sheet-close")),
        "first=" + trap.first + " last=" + trap.last + " active=" +
          (await page.evaluate(() => document.activeElement.className)));

      // Hide: the row leaves the list, the icon leaves the rail, and the
      // row reappears under Hidden with Show focused. Recent is the last of
      // the five rail slots, so the hide also promotes the first More view.
      await page.click('.mobile-rail-row[data-view="recent"] [data-act="hide"]');
      await page.waitForFunction(() =>
        !!document.querySelector(
          '#mobile-panel-rail .mobile-rail-row.is-hidden[data-view="recent"]'),
        null, { timeout: 5000 });
      rs = await railState();
      check("settings AC13: Hide moves the row into the Hidden group",
        !rs.rows.includes("recent") && rs.hidden.join(",") === "recent" &&
        rs.group === "Hidden" &&
        rs.status === "Recent files hidden. Search is now on the rail." &&
        !rs.railIds.includes("recent"),
        JSON.stringify({ hidden: rs.hidden, status: rs.status,
          rail: rs.railIds }));
      const showFocused = await page.evaluate(() =>
        document.activeElement === document.querySelector(
          '.mobile-rail-row.is-hidden[data-view="recent"] [data-act="show"]'));
      check("settings AC16: after Hide focus is that row's Show button",
        showFocused === true, "active=" + rs.active);
      const hiddenPosted = await (async () => {
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline) {
          const hit = cfgPosts.find((b) => Array.isArray(b.sidebarHidden) &&
            b.sidebarHidden.join(",") === "recent");
          if (hit) return hit;
          await page.waitForTimeout(100);
        }
        return null;
      })();
      check("settings AC13: Hide posts sidebarHidden", !!hiddenPosted,
        JSON.stringify(cfgPosts.map((b) => b.sidebarHidden).filter(Boolean)));
      const postsBeforeShow = cfgPosts.length;
      await page.click('.mobile-rail-row.is-hidden[data-view="recent"] ' +
        '[data-act="show"]');
      await page.waitForFunction(() => {
        const rows = Array.from(document.querySelectorAll(
          '#mobile-panel-rail .mobile-rail-list .mobile-rail-row'));
        return rows.some((r) => r.dataset.view === "recent") &&
          !document.querySelector(
            '#mobile-panel-rail .mobile-rail-row.is-hidden[data-view="recent"]');
      }, null, { timeout: 5000 });
      rs = await railState();
      const shownPosted = await (async () => {
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline) {
          const hit = cfgPosts.slice(postsBeforeShow).find((b) =>
            Array.isArray(b.sidebarHidden) && b.sidebarHidden.length === 0);
          if (hit) return hit;
          await page.waitForTimeout(100);
        }
        return null;
      })();
      check("settings AC13: Show posts sidebarHidden without the view",
        !!shownPosted,
        JSON.stringify(cfgPosts.map((b) => b.sidebarHidden).filter(Boolean)));
      check("settings AC13: Show restores the row and the icon at its position",
        rs.rows.indexOf("recent") === 4 && rs.railIds.includes("recent") &&
        rs.status === "Recent files shown, on the rail.",
        rs.rows.join(",") + " rail=" + rs.railIds.join(",") +
          " status=" + rs.status);

      // --- AC4: the segment survives a close and resets on reload ---
      await tabClick("rail");
      await page.evaluate(() => {
        document.getElementById("mobile-settings").querySelector(
          ".mobile-sheet-close").click();
      });
      await page.waitForFunction(() =>
        document.getElementById("mobile-settings").hidden, null, { timeout: 5000 });
      await openSettings();
      let reopened = await settingsState();
      check("settings AC4: closing on Rail and reopening returns to Rail",
        reopened.selected.join(",") === "rail" &&
        reopened.visibleIds.join(",") === "mobile-panel-rail",
        reopened.selected.join(","));
      await page.evaluate(() => {
        document.getElementById("mobile-settings").querySelector(
          ".mobile-sheet-close").click();
      });
      await page.waitForFunction(() =>
        document.getElementById("mobile-settings").hidden, null, { timeout: 5000 });
      await page.reload();
      await bootApp(page);
      await openSettings();
      reopened = await settingsState();
      check("settings AC4: a reload resets the segment to Appearance",
        reopened.selected.join(",") === "appearance" &&
        reopened.visibleIds.join(",") === "mobile-panel-appearance",
        reopened.selected.join(","));

      // --- AC19: a tab label ellipsizes at XL without losing its name ---
      await tabClick("appearance");
      await page.click('#mobile-panel-appearance [role="group"]' +
        '[aria-label="Text size"] button:has-text("XL")');
      await page.waitForFunction(() =>
        document.documentElement.style.getPropertyValue("--font-scale") === "1.3",
        null, { timeout: 5000 });
      await page.waitForTimeout(100);
      const xlTab = await page.evaluate(() => {
        const t = document.getElementById("mobile-tab-appearance");
        return { label: t.getAttribute("aria-label"),
          scroll: t.scrollWidth, client: t.clientWidth,
          text: t.textContent };
      });
      check("settings AC19: a selected tab keeps its aria-label at XL",
        xlTab.label === "Appearance" && xlTab.text === "Appearance",
        JSON.stringify(xlTab));
      await page.click('#mobile-panel-appearance [role="group"]' +
        '[aria-label="Text size"] button:has-text("M")');
      await page.evaluate(() => {
        document.getElementById("mobile-settings").querySelector(
          ".mobile-sheet-close").click();
      });
      await page.waitForFunction(() =>
        document.getElementById("mobile-settings").hidden, null, { timeout: 5000 });

      // --- AC21: one layer and one history entry --------------------
      const beforeOpen = await page.evaluate(() => ({
        state: window.history.state, hidden: document.getElementById(
          "mobile-settings").hidden,
      }));
      await openSettings();
      const afterOpen = await page.evaluate(() => ({
        state: window.history.state,
        surfaces: Array.from(document.querySelectorAll('[aria-modal="true"]'))
          .filter((el) => !el.hidden && el.getBoundingClientRect().width > 0)
          .map((el) => el.id),
      }));
      check("settings AC21: opening pushes one layer entry",
        !!afterOpen.state && afterOpen.state.nbLayer === "settings" &&
        (!beforeOpen.state || !beforeOpen.state.nbLayer),
        JSON.stringify({ before: beforeOpen.state, after: afterOpen.state }));
      check("settings AC21: no tab opens a second surface",
        afterOpen.surfaces.join(",") === "mobile-settings",
        afterOpen.surfaces.join(","));
      // One back is the whole step: if the page had pushed two entries the
      // first back would leave it open.
      await page.goBack();
      await page.waitForFunction(() =>
        document.getElementById("mobile-settings").hidden, null, { timeout: 5000 });
      check("settings AC21: one back closes the page and stays in the app",
        await page.evaluate(() => !!window.NB &&
          document.getElementById("mobile-settings").hidden &&
          window.location.pathname === "/"),
        await page.evaluate(() => window.location.pathname));

      // --- AC7/AC2: the same page at 320x568 ------------------------
      await page.setViewportSize({ width: 320, height: 568 });
      await page.waitForFunction(() =>
        document.documentElement.dataset.uiMode === "phone", null,
        { timeout: 8000 });
      await openSettings();
      await tabClick("rail");
      g = await geometry();
      check("settings AC2: at 320 the page is 100dvh and only the panel scrolls",
        Math.abs(g.host.h - g.vh) <= 1 && g.panelClientH < g.panelScrollH &&
        g.pageScrollH <= g.vh + 1 && g.pageScrollY === 0,
        JSON.stringify({ host: g.host.h, vh: g.vh, client: g.panelClientH,
          scrollH: g.panelScrollH, page: g.pageScrollH }));
      await page.evaluate(() => {
        const p = document.querySelector(
          '#mobile-settings [role="tabpanel"]:not([hidden])');
        p.scrollTop = 60;
      });
      const scrolled = await page.evaluate(() => ({
        panel: document.querySelector(
          '#mobile-settings [role="tabpanel"]:not([hidden])').scrollTop,
        page: window.scrollY,
      }));
      check("settings AC2: at 320 scrolling the Rail panel moves the panel, not the page",
        scrolled.panel > 0 && scrolled.page === 0, JSON.stringify(scrolled));
      const railBtn320 = await page.evaluate(() => Array.from(
        document.querySelectorAll("#mobile-panel-rail .mobile-rail-btn"))
        .map((b) => {
          const r = b.getBoundingClientRect();
          return [Math.round(r.width), Math.round(r.height)];
        }));
      check("settings AC19: at 320 every rail control still clears 44 x 44",
        railBtn320.length >= 8 &&
        railBtn320.every(([w, h]) => w >= 44 && h >= 44),
        JSON.stringify(railBtn320));
      for (const name of ["appearance", "rail", "wallpaper", "server"]) {
        await tabClick(name);
        ov = await activePanelOverflow();
        check("settings AC7: no " + name + " panel overflows sideways at 320",
          ov.x <= 1 && ov.pageX <= 1, JSON.stringify(ov));
      }
      // At 320 the four 80 px tab columns cannot hold "Appearance" at XL, so
      // the label ellipsizes and the aria-label carries the full name.
      await tabClick("appearance");
      await page.click('#mobile-panel-appearance [role="group"]' +
        '[aria-label="Text size"] button:has-text("XL")');
      await page.waitForFunction(() =>
        document.documentElement.style.getPropertyValue("--font-scale") === "1.3",
        null, { timeout: 5000 });
      await page.waitForTimeout(100);
      const xl320 = await page.evaluate(() => {
        const t = document.getElementById("mobile-tab-appearance");
        return { label: t.getAttribute("aria-label"),
          scroll: t.scrollWidth, client: t.clientWidth };
      });
      check("settings AC19: at 320 the tab label ellipsizes and keeps its aria-label",
        xl320.label === "Appearance" && xl320.scroll > xl320.client,
        JSON.stringify(xl320));
      await page.click('#mobile-panel-appearance [role="group"]' +
        '[aria-label="Text size"] button:has-text("M")');
      const app320 = await controlGeom();
      check("settings AC19: at 320 every Appearance control shares x=106 and 198 wide",
        app320.length === 3 &&
        app320.every((c) => Math.abs(c.left - 106) <= 1 &&
          Math.abs(c.w - 198) <= 1),
        JSON.stringify(app320));
      await tabClick("wallpaper");
      controls = await controlGeom();
      check("settings AC19: at 320 every Wallpaper control shares x=106 and 198 wide",
        controls.length === 4 &&
        controls.every((c) => Math.abs(c.left - 106) <= 1 &&
          Math.abs(c.w - 198) <= 1),
        JSON.stringify(controls));

      check("settings: no uncaught page errors", pageErrors.length === 0,
        pageErrors.join(" | "));
      await page.screenshot({ path: path.join(tmp, "phone-settings-320.png") });
      await ctx.close();
    }

    // --- Sharing: desktop sessions and tabs reach the phone ----------
    {
      await resetWorkspaceState();
      const dctx = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        serviceWorkers: "block",
      });
      const desktop = await dctx.newPage();
      await desktop.goto(BASE + "/");
      await bootApp(desktop);
      await desktop.evaluate(async () => {
        await window.NB.tabs.open("Welcome.md");
        await window.NB.tabs.createSession("Work");
        await window.NB.tabs.open("Second.md");
      });
      const desktopSession = await desktop.evaluate(() =>
        window.NB.tabs.getActiveSessionId());
      check("sharing: the desktop state reaches the server",
        await waitForServerState((s) =>
          (s.sessions || []).some((x) => x.name === "Work"), 10000));

      const mctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
        serviceWorkers: "block",
      });
      const phone = await mctx.newPage();
      const phoneErrors = [];
      let phoneWsGets = 0;
      phone.on("request", (r) => {
        if (r.method() === "GET" && r.url().indexOf("/api/workspace-state") >= 0) {
          phoneWsGets++;
        }
      });
      phone.on("pageerror", (e) => phoneErrors.push(String(e)));
      await phone.goto(BASE + "/");
      await bootApp(phone);
      await phone.waitForFunction(
        () => window.NB.tabs.getSessionList().length === 2, null, { timeout: 8000 });
      const shared = await phone.evaluate(() => ({
        list: window.NB.tabs.getSessionList().map((s) => s.name + ":" + s.count),
        activeSession: window.NB.tabs.getActiveSessionId(),
        active: window.NB.tabs.getActive(),
        homeHidden: document.getElementById("mobile-home").hidden,
      }));
      check("sharing: the phone lists the desktop's sessions",
        shared.list.join(",") === "Main:1,Work:1", shared.list.join(","));
      check("sharing: the phone opens the shared session's active tab",
        shared.activeSession === desktopSession && shared.active === "Second.md" &&
        shared.homeHidden === true,
        JSON.stringify(shared));
      check("sharing: the phone still starts no poll",
        await phone.evaluate(() => window.NB.sync.status().running === false));

      // A phone open is shared back: it lands in the active session's list
      // and the next phone boot restores the phone's own last note.
      await phone.evaluate(() => window.NB.tabs.open("Welcome.md"));
      check("sharing: a phone tab open is written to the workspace",
        await waitForServerState((s) => {
          const work = (s.sessions || []).find((x) => x.id === desktopSession);
          return !!work && (work.openFiles || []).indexOf("Welcome.md") >= 0;
        }, 10000));
      await phone.reload();
      await bootApp(phone);
      await phone.waitForFunction(
        () => window.NB.tabs.getActive() === "Welcome.md", null, { timeout: 8000 });
      const after = await phone.evaluate(() => ({
        session: window.NB.tabs.getActiveSessionId(),
        active: window.NB.tabs.getActive(),
      }));
      check("sharing: a phone reload restores the shared session and its note",
        after.session === desktopSession && after.active === "Welcome.md",
        JSON.stringify(after));

      // A phone kept alive in the background has no timer (AC73). Coming back
      // must pick up a peer's change in one conditional read.
      await desktop.evaluate(async () => {
        await window.NB.tabs.createSession("Later");
        await window.NB.tabs.open("notes/a.md");
      });
      check("sharing: a later desktop session reaches the server",
        await waitForServerState((s) =>
          (s.sessions || []).some((x) => x.name === "Later"), 10000));
      // The catch-up read is skipped while a local write is queued (the write's
      // response carries the merged state), so let the reload's write settle.
      await phone.waitForFunction(
        () => window.NB.sync.status().pending === false, null, { timeout: 8000 });
      const getsBeforeCatchUp = phoneWsGets;
      await phone.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      });
      await phone.waitForFunction(
        () => window.NB.tabs.getSessionList().some((s) => s.name === "Later"),
        null, { timeout: 8000 });
      const caught = await phone.evaluate(() => ({
        list: window.NB.tabs.getSessionList().map((s) => s.name + ":" + s.count),
        active: window.NB.tabs.getActive(),
        running: window.NB.sync.status().running,
      }));
      check("sharing: a resumed phone catches up without a reload",
        caught.list.join(",") === "Main:1,Work:2,Later:1" &&
        caught.active === "Welcome.md" && caught.running === false &&
        phoneWsGets - getsBeforeCatchUp === 1,
        JSON.stringify(caught) + " gets=" + (phoneWsGets - getsBeforeCatchUp));
      check("sharing: no uncaught page errors", phoneErrors.length === 0,
        phoneErrors.join(" | "));
      await phone.screenshot({ path: path.join(tmp, "phone-shared.png") });
      await mctx.close();
      await dctx.close();
    }

    // --- AC16/AC17: a right-homed view on the phone; no outline surface --
    // A view assigned to the right rail opens in the phone drawer; the right
    // rail and right panel have no phone surface; the Outline is absent from
    // the rail and the More sheet and activate("outline") is refused.
    {
      const setCfg = (body) => fetch(BASE + "/api/config", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      await setCfg({
        sidebarSide: { search: "right" },
        activeViewLeft: "explorer",
        activeViewRight: "search",
      });
      const ctx = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        serviceWorkers: "block",
      });
      const page = await ctx.newPage();
      const pageErrors = [];
      page.on("pageerror", (e) => pageErrors.push(String(e)));
      await page.goto(BASE + "/");
      await bootApp(page);
      check("AC16: the right-homed Search boots in #aux-panel on desktop",
        await page.evaluate(() =>
          !!document.querySelector('#aux-panel [data-view="search"]') &&
          !document.getElementById("search-view").hidden));
      // A live desktop -> phone flip: the mode switch re-lays the hosts.
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForFunction(() =>
        document.documentElement.dataset.uiMode === "phone" &&
        getComputedStyle(document.getElementById("aux-panel")).display === "none",
        null, { timeout: 8000 });
      const flip = await page.evaluate(() => {
        const hosts = Array.from(document.querySelectorAll(".side-panel-view"));
        return {
          outside: hosts.filter((h) => h.parentNode.id !== "side-panel")
            .map((h) => h.dataset.view),
          visible: hosts.filter((h) => !h.hidden).map((h) => h.dataset.view),
          rightRail: getComputedStyle(
            document.getElementById("activity-bar-right")).display,
          aux: getComputedStyle(document.getElementById("aux-panel")).display,
        };
      });
      check("AC16: a live desktop->phone flip leaves exactly one drawer host",
        flip.outside.length === 0 && flip.visible.length === 1,
        JSON.stringify(flip));
      check("AC16: the phone renders no right rail and no right panel",
        flip.rightRail === "none" && flip.aux === "none",
        "rail=" + flip.rightRail + " aux=" + flip.aux);
      // The right-homed Search opens in the drawer like any other view.
      const opened = await page.evaluate(() => {
        NB.mobile.openDrawer("search");
        return {
          drawer: document.body.classList.contains("drawer-open"),
          search: !document.getElementById("search-view").hidden,
          input: !!document.querySelector(
            '#side-panel #search-view .search-panel-input'),
        };
      });
      check("AC16: the right-homed view opens in the phone drawer",
        opened.drawer && opened.search && opened.input, JSON.stringify(opened));
      await page.evaluate(() => NB.mobile.closeDrawer());
      await page.waitForFunction(
        () => !document.body.classList.contains("drawer-open"), null, { timeout: 5000 });
      // AC17: no Outline slot in the rail, nor a row in the More sheet.
      const phoneOutline = await page.evaluate(() => {
        // railViews() returns view objects; map to ids so the check can
        // actually find a phone-off view.
        const rail = NB.activity.railViews().map((v) => v.id);
        const hostVisible = !document.getElementById("outline-view").hidden;
        const refused = NB.activity.activate("outline", false) === false;
        return { rail, hostVisible, refused };
      });
      check("AC17: the phone rail carries no Outline slot",
        phoneOutline.rail.indexOf("outline") < 0, phoneOutline.rail.join(","));
      check("AC17: activate('outline') is refused on the phone",
        phoneOutline.refused === true && phoneOutline.hostVisible === false);
      await page.click("#activity-more-btn");
      await page.waitForFunction(() => !document.getElementById("mobile-views-sheet").hidden,
        null, { timeout: 5000 });
      const moreRows = await page.evaluate(() => Array.from(
        document.querySelectorAll("#mobile-views-sheet .mobile-more-row"))
        .map((r) => r.textContent.replace(/\s+/g, " ").trim()));
      check("AC17: the More sheet has no Outline row",
        !moreRows.some((t) => /Outline/.test(t)) &&
        moreRows.some((t) => /Settings/.test(t)),
        moreRows.join(" | "));
      check("AC16/17: no uncaught page errors", pageErrors.length === 0,
        pageErrors.join(" | "));
      await ctx.close();
      await setCfg({});
    }

    // --- The narrow floor: five view slots plus More at 320 -------
    {
      const ctx = await browser.newContext({
        viewport: { width: 320, height: 568 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
        serviceWorkers: "block",
      });
      const page = await ctx.newPage();
      await page.goto(BASE + "/");
      await bootApp(page);
      const rail = await page.evaluate(() => {
        const bar = document.getElementById("activity-bar");
        const all = Array.from(bar.querySelectorAll(".activity-btn"))
          .filter((b) => b.offsetParent !== null);
        const views = all.filter((b) => b.dataset.view);
        const more = document.getElementById("activity-more-btn");
        const vw = views.map((b) => b.getBoundingClientRect().width);
        const vh = views.map((b) => b.getBoundingClientRect().height);
        const mr = more.getBoundingClientRect();
        return {
          count: all.length,
          views: views.length,
          minW: vw.length ? Math.min(...vw) : 0,
          minH: vh.length ? Math.min(...vh) : 0,
          moreW: mr.width,
          moreH: mr.height,
          overflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      // (320 - 24 px gutter - 44 px More) / 5 = 50.4 px per view slot.
      const slotMath = (320 - 24 - 44) / 5;
      check("320x568: the rail is five views plus More",
        rail.count === 6 && rail.views === 5,
        rail.count + " buttons, " + rail.views + " views");
      check("320x568: every rail slot clears the 44 px floor",
        rail.minW >= 44 && rail.minH >= 44 &&
        rail.moreW >= 44 && rail.moreH >= 44,
        Math.round(rail.minW) + "x" + Math.round(rail.minH) +
          " more=" + Math.round(rail.moreW) + "x" + Math.round(rail.moreH));
      check("320x568: the five view slots take the width the 24 px gutter and 44 px More leave",
        Math.abs(rail.minW - slotMath) <= 1,
        rail.minW + " expect=" + slotMath);
      check("320x568: no horizontal overflow", rail.overflow <= 1, String(rail.overflow));
      await ctx.close();
    }

    // --- Boot: a deep link wins over the device-local resume ------
    {
      await resetWorkspaceState();
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        serviceWorkers: "block",
      });
      const page = await ctx.newPage();
      await page.goto(BASE + "/");
      await bootApp(page);
      // Leave a Continue target behind, then boot a different ?file= link.
      await page.evaluate(() => localStorage.setItem(
        "nb:mobileResume",
        JSON.stringify({ v: 1, path: "notes/a.md", scroll: 0 })));
      await page.goto(BASE + "/?file=notes/b.md");
      await bootApp(page);
      await page.waitForFunction(
        () => window.NB.tabs.getActive() === "notes/b.md", null, { timeout: 10000 });
      check("phone boot: a deep link wins over the device-local resume",
        await page.evaluate(() =>
          window.NB.tabs.getActive() === "notes/b.md" &&
          document.getElementById("mobile-title").textContent === "b.md" &&
          window.location.search.indexOf("file=") !== -1),
        await page.evaluate(() => window.NB.tabs.getActive() + " " + window.location.search));

      // A bad deep link keeps its address and shows Note not found; it must
      // not fall back to the resume note.
      await page.evaluate(() => localStorage.setItem(
        "nb:mobileResume",
        JSON.stringify({ v: 1, path: "notes/a.md", scroll: 0 })));
      await page.goto(BASE + "/?file=missing.md");
      await bootApp(page);
      await page.waitForFunction(
        () => !document.getElementById("mobile-state").hidden, null, { timeout: 10000 });
      check("phone boot: a bad deep link shows Note not found, not the resume note",
        await page.evaluate(() =>
          /Note not found/.test(document.getElementById("mobile-state").textContent) &&
          window.NB.tabs.getActive() !== "notes/a.md" &&
          window.location.search.indexOf("missing.md") !== -1),
        await page.evaluate(() =>
          document.getElementById("mobile-state").textContent + " active=" +
          window.NB.tabs.getActive() + " " + window.location.search));
      await ctx.close();
    }

    // --- History invariants: boot seeding, A -> B -> back --------
    {
      // Cold boot with a deep link: back reaches Home, not the page
      // before the app.
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        serviceWorkers: "block",
      });
      const page = await ctx.newPage();
      await page.goto(BASE + "/?file=Welcome.md");
      await bootApp(page);
      await page.waitForFunction(
        () => window.NB.tabs.getActive() === "Welcome.md", null, { timeout: 8000 });
      const coldActive = await page.evaluate(() => window.NB.tabs.getActive());
      check("history: cold deep link opens the note",
        coldActive === "Welcome.md", coldActive);
      await page.goBack();
      await page.waitForFunction(
        () => !document.getElementById("mobile-home").hidden, null, { timeout: 5000 });
      check("history: cold deep-link back reaches Home",
        await page.evaluate(() => window.NB.tabs.getActive() === null &&
          !document.getElementById("mobile-home").hidden));
      check("history: cold deep-link back clears ?file=",
        await page.evaluate(() => window.location.search === ""),
        await page.evaluate(() => window.location.search));
      await ctx.close();
    }
    {
      // Resume boot: the note is above a Home entry, so back reaches Home.
      // `nb:mobileResume` carries the path only; the offset's owner is
      // `nb:readpos` under the resumed tab's scope
      // (docs/architecture/read-position.md §5.5).
      await resetWorkspaceState();
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        serviceWorkers: "block",
      });
      const page = await ctx.newPage();
      await page.goto(BASE + "/");
      await bootApp(page);
      await page.evaluate(() => {
        localStorage.setItem("nb:mobileResume",
          JSON.stringify({ v: 2, path: "Long.md" }));
        // The resumed tab opens in session "main", so its scope is
        // s:main:Long.md.
        localStorage.setItem("nb:readpos", JSON.stringify({
          v: 1,
          e: { "s:main:Long.md": { t: 600, u: 1 } },
        }));
      });
      await page.reload();
      await bootApp(page);
      await page.waitForFunction(
        () => window.NB.tabs.getActive() === "Long.md", null, { timeout: 8000 });
      const resumeActive = await page.evaluate(() => window.NB.tabs.getActive());
      check("history: resume boot opens the note",
        resumeActive === "Long.md", resumeActive);
      // The offset must be applied to the scrollport, not to the page
      // element (which does not scroll).
      const resumeScroll = await page.waitForFunction(
        () => Math.abs(document.getElementById("viewer-scroll").scrollTop - 600) < 2,
        null, { timeout: 5000 }).then(() => true).catch(() => false);
      check("history: resume boot restores nb:readpos on the scrollport",
        resumeScroll,
        await page.evaluate(() => document.getElementById("viewer-scroll").scrollTop));
      // The resume record itself is path-only: no scroll field survives.
      const resumeBlob = await page.waitForFunction(
        () => {
          const raw = localStorage.getItem("nb:mobileResume");
          if (!raw) return null;
          try {
            const v = JSON.parse(raw);
            return (v.v === 2 && v.path === "Long.md") ? v : null;
          } catch (_) { return null; }
        }, null, { timeout: 5000 }).then((h) => h.jsonValue()).catch(() => null);
      check("history: nb:mobileResume is {v:2, path} with no scroll",
        !!resumeBlob && resumeBlob.v === 2 && resumeBlob.path === "Long.md" &&
        !("scroll" in resumeBlob), JSON.stringify(resumeBlob));
      await page.goBack();
      await page.waitForFunction(
        () => !document.getElementById("mobile-home").hidden, null, { timeout: 5000 });
      check("history: resume boot back reaches Home",
        await page.evaluate(() => window.NB.tabs.getActive() === null &&
          !document.getElementById("mobile-home").hidden));
      check("history: resume boot back clears ?file=",
        await page.evaluate(() => window.location.search === ""),
        await page.evaluate(() => window.location.search));
      await ctx.close();
    }
    {
      // A -> B -> back shows A, and the URL names A.
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        serviceWorkers: "block",
      });
      const page = await ctx.newPage();
      await page.goto(BASE + "/");
      await bootApp(page);
      await openFileFromDrawer(page, "Welcome.md");
      await openFileFromDrawer(page, "Second.md");
      check("history: A -> B opens B",
        await page.evaluate(() => window.NB.tabs.getActive() === "Second.md"));
      await page.goBack();
      await page.waitForFunction(
        () => window.NB.tabs.getActive() === "Welcome.md", null, { timeout: 8000 });
      check("history: A -> B -> back shows A",
        await page.evaluate(() => window.NB.tabs.getActive() === "Welcome.md"),
        await page.evaluate(() => window.NB.tabs.getActive()));
      check("history: back URL names A",
        await page.evaluate(() => window.location.search.indexOf("file=Welcome.md") !== -1),
        await page.evaluate(() => window.location.search));
      await ctx.close();
    }

    // --- AC22: desktop never grows a phone-settings element ----------
    {
      const dctx = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        serviceWorkers: "block",
      });
      const desktop = await dctx.newPage();
      const pageErrors = [];
      const cfgPosts = [];
      desktop.on("pageerror", (e) => pageErrors.push(String(e)));
      desktop.on("request", (r) => {
        if (r.method() !== "POST") return;
        const u = new URL(r.url());
        if (u.pathname !== "/api/config") return;
        try { cfgPosts.push(JSON.parse(r.postData() || "{}")); } catch (_) {}
      });
      await desktop.goto(BASE + "/");
      await bootApp(desktop);
      await desktop.evaluate(() => {
        window.NB.app.setSidebarHidden([]);
        window.NB.app.setSidebarOrder(["explorer", "sessions", "pinned",
          "bookmarks", "recent", "search", "ai", "tabs", "tags", "outline"]);
      });
      await desktop.waitForTimeout(700);

      const leftovers = await desktop.evaluate(() => ({
        rail: document.querySelectorAll('[class*="mobile-rail-"]').length,
        tabs: document.querySelectorAll(".mobile-settings-tabs").length,
        settingsChildren: document.getElementById("mobile-settings").children.length,
      }));
      check("AC22: no .mobile-rail-* or .mobile-settings-tabs exists at 1280",
        leftovers.rail === 0 && leftovers.tabs === 0 &&
        leftovers.settingsChildren === 0,
        JSON.stringify(leftovers));

      await desktop.evaluate(() => window.NB.settings.open());
      await desktop.click('.settings-nav-item[data-tab="appearance"]');
      await desktop.waitForSelector(
        '#settings-sidebar-order .sidebar-order-row',
        { state: "visible", timeout: 5000 });
      const order = () => desktop.$$eval(
        "#settings-sidebar-order .sidebar-order-row",
        (rows) => rows.map((r) => r.dataset.view));
      const status = () => desktop.textContent("#settings-sidebar-order-status");
      const rows = await order();
      check("AC22: the desktop order list still lists ten rows",
        rows.length === 10, rows.join(","));

      // A no-op drop writes nothing and says nothing.
      const postsBefore = cfgPosts.length;
      await desktop.locator(
        '#settings-sidebar-order .sidebar-order-row[data-view="explorer"] ' +
        ".sidebar-order-grip")
        .dragTo(desktop.locator(
          '#settings-sidebar-order .sidebar-order-row[data-view="sessions"]'),
        { targetPosition: { x: 40, y: 4 } });
      await desktop.waitForTimeout(700);
      check("AC22: a no-op drop stays silent and writes nothing",
        (await status()) === "" && (await order())[0] === "explorer" &&
        cfgPosts.length === postsBefore,
        "status=" + JSON.stringify(await status()) + " posts=" +
          (cfgPosts.length - postsBefore));

      // A real drag moves the row, re-renders the rail and announces.
      await desktop.locator(
        '#settings-sidebar-order .sidebar-order-row[data-view="search"] ' +
        ".sidebar-order-grip")
        .dragTo(desktop.locator(
          '#settings-sidebar-order .sidebar-order-row[data-view="explorer"]'),
        { targetPosition: { x: 40, y: 4 } });
      await desktop.waitForTimeout(900);
      const dragged = await order();
      check("AC22: a drag moves the row and announces its position",
        dragged.slice(0, 2).join(",") === "search,explorer" &&
        (await status()) ===
          "Search moved to position 1 of 9 on the left rail." &&
        (await desktop.evaluate(() =>
          Array.from(document.querySelectorAll(
            "#activity-bar .activity-btn[data-view]"))
            .map((b) => b.dataset.view).slice(0, 2).join(","))) ===
          "search,explorer",
        dragged.slice(0, 3).join(",") + " status=" +
          JSON.stringify(await status()));
      check("AC22: the drag posts sidebarOrder",
        cfgPosts.some((b) => (b.sidebarOrder || []).slice(0, 2).join(",") ===
          "search,explorer"));

      // Hide, then Unhide, still works from the desktop list.
      await desktop.click(
        '#settings-sidebar-order .sidebar-order-row[data-view="search"] ' +
        ".sidebar-order-toggle");
      await desktop.waitForTimeout(400);
      const hidden = await desktop.evaluate(() => ({
        row: document.querySelector(
          '#settings-sidebar-order .sidebar-order-row[data-view="search"]')
          .classList.contains("is-hidden"),
        icon: !!document.querySelector(
          '#activity-bar .activity-btn[data-view="search"]'),
        status: document.getElementById("settings-sidebar-order-status").textContent,
      }));
      check("AC22: Hide removes the icon and announces",
        hidden.row === true && hidden.icon === false &&
        hidden.status === "Search hidden.",
        JSON.stringify(hidden));
      await desktop.click(
        '#settings-sidebar-order .sidebar-order-row[data-view="search"] ' +
        ".sidebar-order-toggle");
      await desktop.waitForTimeout(600);
      const shown = await desktop.evaluate(() => ({
        icon: !!document.querySelector(
          '#activity-bar .activity-btn[data-view="search"]'),
        status: document.getElementById("settings-sidebar-order-status").textContent,
      }));
      check("AC22: Unhide restores the icon and announces",
        shown.icon === true && shown.status === "Search shown.",
        JSON.stringify(shown));

      // Leave the shared config at the registration order.
      await desktop.evaluate(() => {
        window.NB.app.setSidebarOrder(["explorer", "sessions", "pinned",
          "bookmarks", "recent", "search", "ai", "tabs", "tags", "outline"]);
        window.NB.app.setSidebarHidden([]);
      });
      await desktop.waitForTimeout(700);
      check("AC22: no uncaught page errors", pageErrors.length === 0,
        pageErrors.join(" | "));
      await dctx.close();
    }

    // --- AC23: the mockup is self-contained -------------------------
    {
      const mctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        serviceWorkers: "block",
      });
      const mpage = await mctx.newPage();
      const errors = [];
      const external = [];
      mpage.on("pageerror", (e) => errors.push(String(e)));
      mpage.on("request", (r) => {
        if (r.url().indexOf("file:") !== 0) external.push(r.url());
      });
      const mockPath = path.join(PROJ, "docs", "ui", "mobile-shell-mockup.html");
      await mpage.goto("file://" + mockPath);
      await mpage.waitForTimeout(400);
      const mock = await mpage.evaluate(() => {
        const lists = Array.from(document.querySelectorAll('[role="tablist"]'))
          .filter((el) => el.getAttribute("aria-label") === "Settings sections");
        const pages = Array.from(document.querySelectorAll(".set-page"))
          .map((el) => Math.round(el.getBoundingClientRect().width));
        const tabCounts = lists.map((l) =>
          l.querySelectorAll('[role="tab"]').length);
        return {
          dark: document.documentElement.classList.contains("theme-dark"),
          lightBoards: document.querySelectorAll(".phone.is-light").length,
          lists: lists.length,
          tabCounts,
          pages,
        };
      });
      check("AC23: the mockup opens offline, dark and light, at 390",
        errors.length === 0 && external.length === 0 && mock.dark === true &&
        mock.lightBoards >= 4 && mock.lists === mock.pages.length &&
        mock.lists >= 8 && mock.tabCounts.every((n) => n === 4) &&
        mock.pages.every((w) => w > 0),
        JSON.stringify({ errors: errors, external: external,
          dark: mock.dark, light: mock.lightBoards, lists: mock.lists,
          tabs: mock.tabCounts, pages: mock.pages }));
      await mctx.close();
    }

    // --- Quick capture against the real server --------------------
    {
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        serviceWorkers: "block",
      });
      const page = await ctx.newPage();
      await page.goto(BASE + "/");
      await bootApp(page);
      await page.click("#mobile-capture");
      await page.waitForFunction(
        () => !document.getElementById("capture-sheet").hidden, null, { timeout: 5000 });
      await page.fill("#capture-input", "phone browser capture");
      await page.click("#capture-send");
      await page.waitForFunction(
        () => document.getElementById("capture-sheet").hidden, null, { timeout: 8000 });
      const inbox = fs.existsSync(path.join(DATA, "Inbox.md"))
        ? fs.readFileSync(path.join(DATA, "Inbox.md"), "utf8") : "";
      check("phone capture: Inbox.md is created on first capture",
        fs.existsSync(path.join(DATA, "Inbox.md")));
      check("phone capture: one blank-line-separated block lands on disk",
        inbox.endsWith("\n\nphone browser capture\n"), JSON.stringify(inbox.slice(-40)));
      check("phone capture: the sheet closes and the draft is cleared",
        await page.evaluate(() =>
          document.getElementById("capture-sheet").hidden &&
          localStorage.getItem("nb:captureDraft") === null));
      await page.screenshot({ path: path.join(tmp, "phone-capture.png") });
      await ctx.close();
    }

    // --- The hybrid edit bar never shrinks to fit a short column -----
    /*
     * The phone bar is a flex item with `overflow-x: auto`, so its automatic
     * minimum size is 0. Before `#edit-bar { flex: 0 0 auto }` a landscape
     * phone with the keyboard open (844x390, 250 px of keyboard) squashed the
     * bar from 52 px to 23 and clipped every 44 px control; the column must
     * take that loss from the page, never from the toolbar.
     */
    {
      const ctx = await browser.newContext({
        viewport: { width: 844, height: 390 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
        serviceWorkers: "block",
      });
      const page = await ctx.newPage();
      await page.goto(BASE + "/?file=Welcome.md");
      await bootApp(page);
      await page.waitForFunction(
        () => /Phone reader smoke test/.test(
          document.getElementById("viewer-content").textContent),
        null, { timeout: 10000 });
      await page.evaluate(() => window.NB.hybrid.enter());
      await page.waitForFunction(
        () => document.getElementById("viewer-content")
          .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
      await page.evaluate(() =>
        document.documentElement.style.setProperty("--m-kb", "250px"));
      await page.waitForTimeout(300);
      const bar = await page.evaluate(() => {
        const el = document.getElementById("edit-bar");
        const b = el.getBoundingClientRect();
        const btns = [...el.querySelectorAll("button.eb")].filter((n) =>
          n.offsetParent && !n.closest(".eb-menu, .eb-emoji-panel"));
        const clipped = btns.filter((n) => {
          const r = n.getBoundingClientRect();
          return r.top < b.top - 0.5 || r.bottom > b.bottom + 0.5;
        }).length;
        const pageEl = document.getElementById("viewer-content")
          .getBoundingClientRect();
        return {
          height: b.height,
          controlH: btns.length ? btns[0].getBoundingClientRect().height : 0,
          clipped,
          scrolls: el.scrollWidth > el.clientWidth,
          overflowX: getComputedStyle(el).overflowX,
          pageTop: pageEl.top,
          barBottom: b.bottom,
        };
      });
      check("phone landscape + keyboard: the edit bar keeps its full height",
        Math.round(bar.height) === 52, JSON.stringify(bar));
      check("phone landscape + keyboard: every control is 44 px and unclipped",
        Math.round(bar.controlH) === 44 && bar.clipped === 0, JSON.stringify(bar));
      check("phone landscape + keyboard: the strip keeps its sideways scroll container",
        bar.overflowX === "auto", JSON.stringify(bar));
      check("phone landscape + keyboard: the page starts at the bar's bottom",
        Math.abs(bar.pageTop - bar.barBottom) <= 1, JSON.stringify(bar));
      await ctx.close();
    }

    // --- AC4: a coarse pointer keeps the touch target at 1024 and wider ---
    /*
     * The phone query stops at 1023 px with a coarse pointer, so a wider
     * tablet takes the desktop shell and, with only the base rule, the
     * compact 30 px controls. The coarse block in style.css raises them
     * back to 44 (docs/ui/edit-bar-density.md §5, AC5). Required, never
     * skipped: it is the one surface where a touch target could regress
     * without any phone size noticing.
     */
    {
      const ctx = await browser.newContext({
        viewport: { width: 1200, height: 800 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
        serviceWorkers: "block",
      });
      const page = await ctx.newPage();
      await page.goto(BASE + "/?file=Welcome.md");
      await bootApp(page);
      await page.waitForFunction(
        () => /Phone reader smoke test/.test(
          document.getElementById("viewer-content").textContent),
        null, { timeout: 10000 });
      await page.evaluate(() => window.NB.hybrid.enter());
      await page.waitForFunction(
        () => document.getElementById("viewer-content")
          .getAttribute("contenteditable") === "true", null, { timeout: 8000 });
      const coarse = await page.evaluate(() => {
        const bar = document.getElementById("edit-bar");
        const root = getComputedStyle(document.documentElement);
        const btns = [...bar.querySelectorAll("button.eb")].filter((n) =>
          n.offsetParent && !n.closest(".eb-menu, .eb-emoji-panel"));
        return {
          coarse: window.matchMedia("(pointer: coarse)").matches,
          width: window.innerWidth,
          mode: root.getPropertyValue("--ui-mode").trim(),
          tool: parseFloat(root.getPropertyValue("--control-h-touch")),
          heights: [...new Set(btns.map((b) =>
            Math.round(b.getBoundingClientRect().height)))],
          radius: getComputedStyle(btns[0]).borderRadius,
          radiusToken: root.getPropertyValue("--radius-sm").trim(),
        };
      });
      check("AC4: a 1200 px touch context reports a coarse pointer in the desktop shell",
        coarse.coarse === true && coarse.mode === "desktop" && coarse.width === 1200,
        JSON.stringify(coarse));
      check("AC4: every edit-bar control keeps the 44 px touch target at 1200",
        coarse.heights.length === 1 && coarse.heights[0] === coarse.tool &&
        coarse.radius === coarse.radiusToken, JSON.stringify(coarse));
      await ctx.close();
    }

    // --- iOS dictation into the phone editor --------------------------
    /*
     * iOS Safari dictation inserts text with no keydown and no composition
     * events: many insertText chunks, then a command-path event whose
     * inputType is "" and whose data is null. WebKit locates each chunk by
     * the caret and the text before it, so a rule, a selection write, a
     * measuring element or a rebuild from the file between two chunks
     * makes the next one land in the wrong place.
     *
     * A dispatched event is untrusted, so it inserts nothing: the test puts
     * the chunk in the DOM at the caret the way the engine would and fires
     * the event the engine fires. What hybrid keys off is the event stream,
     * which is exactly what this drives.
     */
    {
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
        serviceWorkers: "block",
      });
      const page = await ctx.newPage();
      const pageErrors = [];
      page.on("pageerror", (e) => pageErrors.push(String(e && e.message || e)));
      await page.goto(BASE + "/?file=Second.md");
      await bootApp(page);
      await page.waitForFunction(
        () => /Another root note/.test(
          document.getElementById("viewer-content").textContent),
        null, { timeout: 10000 });
      await page.evaluate(() => window.NB.hybrid.enter());
      await page.waitForFunction(
        () => document.getElementById("viewer-content")
          .getAttribute("contenteditable") === "true", null, { timeout: 8000 });

      // An empty note: the dictated chunk lands as bare root text, and a
      // trigger-looking chunk must stay literal rather than become an <h3>.
      const dictated = await page.evaluate(() => {
        const vc = document.getElementById("viewer-content");
        vc.innerHTML = "";
        const tn = document.createTextNode("### ");
        vc.appendChild(tn);
        vc.focus();
        const r = document.createRange();
        r.setStart(tn, 4);
        r.collapse(true);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
        vc.dispatchEvent(new InputEvent("input",
          { bubbles: true, inputType: "insertText", data: "#" }));
        return true;
      });
      await page.waitForTimeout(250);   // past the deferred input-rule task
      const afterChunks = await page.evaluate(() => {
        const vc = document.getElementById("viewer-content");
        const sel = window.getSelection();
        const r = sel.rangeCount ? sel.getRangeAt(0) : null;
        return {
          stream: window.NB.hybrid.isNonKeyboardInput(),
          blocks: vc.children.length,
          h3: vc.querySelectorAll("h3").length,
          text: vc.textContent,
          caretNode: r && r.startContainer.nodeType === 3 ?
            r.startContainer.nodeValue : (r ? r.startContainer.nodeName : null),
          caretOffset: r && r.startOffset,
        };
      });
      check("phone dictation: the no-keydown chunk opens no block",
        dictated && afterChunks.blocks === 0 && afterChunks.h3 === 0,
        JSON.stringify(afterChunks));
      check("phone dictation: a dictated '### ' stays literal",
        afterChunks.text === "### ", JSON.stringify(afterChunks.text));
      check("phone dictation: the caret stays at the chunk's end offset",
        afterChunks.caretNode === "### " && afterChunks.caretOffset === 4,
        JSON.stringify(afterChunks));
      check("phone dictation: hybrid reports the non-keyboard stream",
        afterChunks.stream === true, String(afterChunks.stream));

      // The render check must defer under the stream: a rebuild from the
      // file would replace the text node the next chunk inserts at. The
      // comparison is forced through the exposed seam, since a dictated
      // root shape is not what the saved bytes render as.
      await page.evaluate(() => {
        const cfg = window.NB.app.getCfg();
        const was = { autosave: cfg.autosave, delay: cfg.autosaveDelay };
        cfg.autosave = true;
        cfg.autosaveDelay = 1;
        const rc = window.NB.hybrid.renderCheck;
        const realVerify = rc.verify;
        rc.verify = () => ({ match: false, index: 1,
          liveKey: "live-block", savedKey: "saved-block" });
        // Keep the patch reachable so the test can restore it.
        window.__rcRestore = () => { rc.verify = realVerify; };
        window.__cfgRestore = () => {
          cfg.autosave = was.autosave;
          cfg.autosaveDelay = was.delay;
        };
        window.NB.hybrid.onContentChange();
        return true;
      });
      await page.waitForTimeout(1800);  // the idle autosave flushes and checks
      const afterAutosave = await page.evaluate(() => {
        const vc = document.getElementById("viewer-content");
        const toast = document.querySelector(".toast");
        const sel = window.getSelection();
        const r = sel.rangeCount ? sel.getRangeAt(0) : null;
        return {
          blocks: vc.children.length,
          h3: vc.querySelectorAll("h3").length,
          text: vc.textContent,
          sameNode: !!r && r.startContainer.nodeType === 3 &&
            r.startContainer.nodeValue === "### ",
          caretOffset: r && r.startOffset,
          toast: toast ? toast.textContent : "",
          stream: window.NB.hybrid.isNonKeyboardInput(),
        };
      });
      check("phone dictation: the autosave check does not rebuild the surface",
        afterAutosave.blocks === 0 && afterAutosave.h3 === 0 &&
        afterAutosave.text === "### " &&
        !/rebuilt from the file/.test(afterAutosave.toast),
        JSON.stringify(afterAutosave));
      check("phone dictation: the caret survives the deferred check",
        afterAutosave.sameNode && afterAutosave.caretOffset === 4 &&
        afterAutosave.stream === true,
        JSON.stringify(afterAutosave));

      // Focus leaves: the stream ends and the bare root text gets the
      // block the saved bytes render as, with the caret left where it was.
      await page.evaluate(() => {
        window.__rcRestore();
        window.__cfgRestore();
        document.getElementById("viewer-content")
          .dispatchEvent(new FocusEvent("focusout",
            { bubbles: true, relatedTarget: null }));
      });
      await page.waitForTimeout(250);
      const afterWrap = await page.evaluate(() => {
        const vc = document.getElementById("viewer-content");
        const sel = window.getSelection();
        const r = sel.rangeCount ? sel.getRangeAt(0) : null;
        const p = vc.children[0];
        return {
          blocks: vc.children.length,
          tag: p ? p.tagName : null,
          text: vc.textContent,
          caretNode: r && r.startContainer.nodeType === 3 ?
            r.startContainer.nodeValue : (r ? r.startContainer.nodeName : null),
          caretOffset: r && r.startOffset,
          stream: window.NB.hybrid.isNonKeyboardInput(),
        };
      });
      check("phone dictation: focusout wraps the root text in one <p>",
        afterWrap.blocks === 1 && afterWrap.tag === "P" &&
        afterWrap.text === "### ",
        JSON.stringify(afterWrap));
      check("phone dictation: the wrap does not move the caret",
        afterWrap.caretNode === "### " && afterWrap.caretOffset === 4 &&
        afterWrap.stream === false,
        JSON.stringify(afterWrap));
      check("phone dictation: no uncaught page errors", pageErrors.length === 0,
        pageErrors.join(" | "));
      await page.evaluate(() => window.NB.hybrid.exit(false));
      await ctx.close();
    }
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
