/* Real-browser regression guard for the wallpaper patterns at fractional
 * browser zoom / display scaling.
 *
 * The defect: the grid and lines patterns were 1px CSS gradient strokes on a
 * fixed CSS pitch. When pitch x devicePixelRatio is not an integer (110% zoom,
 * 125% + 1.5 scaling, large font scale), line origins drift across device
 * pixels. Some lines land on one physical pixel and some span two, so a few
 * look bold while the rest look faint. The patterns are also dialled lower so
 * they stay behind the text.
 *
 * Fix under test: app.js writes --wp-stroke = 1/dpr and
 * --wp-grid-pitch = round(24*dpr)/dpr on <html>; style.css paints both
 * patterns with those variables. The lines keep their 1.5em pitch so they stay
 * on the prose baselines.
 *
 * Assertions per device scale factor (1, 1.1, 1.25, 1.5, 1.75):
 *   W1  --wp-stroke equals 1 device pixel in CSS px
 *   W2  every grid line is exactly 1 device pixel wide
 *   W3  grid line spacing equals round(24*dpr) device pixels (+/- 1)
 *   W4  every lines rule is exactly 1 device pixel wide
 *   W5  lines spacing equals the 1.5em pitch in device pixels (+/- 1)
 *   W6  intensity presets are 0.03 / 0.06 / 0.10 (subtle stays behind the text)
 *
 * Run:  CHROMIUM_PATH=/path/to/chromium node tests/browser/test_wallpaper_browser.js
 * Env:  PORT (default 5075), CHROMIUM_PATH.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const { spawn } = require("child_process");
const playwright = require("playwright");

const PROJ = path.resolve(__dirname, "..", "..");
const PY = path.join(PROJ, ".venv_" + os.hostname(), "bin", "python");
const PORT = Number(process.env.PORT || 5075);
const BASE = "http://127.0.0.1:" + PORT;
const { findChromium } = require("./chromium");
const CHROMIUM_PATH = process.env.CHROMIUM_PATH || findChromium();
const VIEW = { width: 1280, height: 800 };
const SCALES = [1, 1.1, 1.25, 1.5, 1.75];
const GRID_PITCH_CSS = 24;
const ALPHA = { subtle: 0.03, medium: 0.06, bold: 0.10 };
const LINE_ALPHA_MIN = 5;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nb-wallpaper-"));
const DATA = path.join(tmp, "notebook");
const CONFIG = path.join(tmp, "config");
fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(CONFIG, { recursive: true });
fs.writeFileSync(path.join(CONFIG, "config.json"), "{}");
fs.writeFileSync(path.join(DATA, "Welcome.md"), "# Welcome\n\nRoot note.\n");

let passed = 0;
let failed = 0;

function check(name, ok, detail) {
  if (ok) {
    passed++;
    console.log("PASS " + name);
  } else {
    failed++;
    console.log("FAIL " + name + (detail ? " | " + detail : ""));
  }
}

function waitForServer(base) {
  const http = require("http");
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + 20000;
    const attempt = () => {
      const req = http.get(base + "/", (res) => {
        res.resume();
        if (res.statusCode < 500) resolve();
        else retry();
      });
      req.on("error", retry);
      function retry() {
        if (Date.now() > deadline) reject(new Error("server did not start: " + base));
        else setTimeout(attempt, 100);
      }
    };
    attempt();
  });
}

function startServer(port, dataDir, configDir) {
  const child = spawn(PY, ["app.py", "--host", "127.0.0.1", "--port", String(port)], {
    cwd: PROJ,
    env: Object.assign({}, process.env, {
      NOTEBOOK_DATA_DIR: dataDir,
      NOTEBOOK_CONFIG_DIR: configDir,
    }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.log = "";
  child.stdout.on("data", (d) => { child.log += d; });
  child.stderr.on("data", (d) => { child.log += d; });
  return child;
}

/* Minimal PNG reader (8-bit RGB/RGBA, filters 0-4) so the suite needs no
 * image dependency. Returns the red-channel luminance of a pixel. */
function decodePng(buf) {
  let pos = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9];
    } else if (type === "IDAT") {
      idat.push(data);
    }
    pos += 12 + len;
  }
  const ch = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * ch;
  const rows = [];
  let prev = Buffer.alloc(stride);
  let i = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[i++];
    const line = Buffer.from(raw.subarray(i, i + stride));
    i += stride;
    if (filter === 1) {
      for (let x = ch; x < stride; x++) line[x] = (line[x] + line[x - ch]) & 255;
    } else if (filter === 2) {
      for (let x = 0; x < stride; x++) line[x] = (line[x] + prev[x]) & 255;
    } else if (filter === 3) {
      for (let x = 0; x < stride; x++) {
        const a = x >= ch ? line[x - ch] : 0;
        line[x] = (line[x] + ((a + prev[x]) >> 1)) & 255;
      }
    } else if (filter === 4) {
      for (let x = 0; x < stride; x++) {
        const a = x >= ch ? line[x - ch] : 0;
        const b = prev[x];
        const c = x >= ch ? prev[x - ch] : 0;
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        const pr = (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
        line[x] = (line[x] + pr) & 255;
      }
    }
    rows.push(line);
    prev = line;
  }
  return {
    width,
    height,
    gray: (x, y) => rows[y][x * ch],
  };
}

/* Runs of pixels that differ from the background: one run per painted line.
 * Works for both themes (black stroke on light, white on dark). A pixel counts
 * toward the line width only if it carries at least half the run's peak ink,
 * so a faint antialias spill next to a solid 1px line does not read as a
 * second pixel, while a genuine 2-device-pixel bold line still does. Returns
 * { start, width, peak } in device pixels. */
function median(values) {
  const sorted = Array.from(values).sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function findLineRuns(values) {
  const bg = median(values);
  const groups = [];
  let cur = null;
  for (let i = 0; i < values.length; i++) {
    const delta = Math.abs(values[i] - bg);
    if (delta > LINE_ALPHA_MIN) {
      if (!cur) cur = [];
      cur.push({ i, delta });
    } else if (cur) {
      groups.push(cur);
      cur = null;
    }
  }
  if (cur) groups.push(cur);
  return groups.map((g) => {
    const peak = g.reduce((m, p) => Math.max(m, p.delta), 0);
    const solid = g.filter((p) => p.delta >= peak / 2);
    return { start: solid[0].i, width: solid.length, peak };
  });
}

function rowValues(img, y) {
  const out = [];
  for (let x = 0; x < img.width; x++) out.push(img.gray(x, y));
  return out;
}

function colValues(img, x) {
  const out = [];
  for (let y = 0; y < img.height; y++) out.push(img.gray(x, y));
  return out;
}

/* A scan line must run between lines, not along one: in the grid, a row on a
 * horizontal line is solid ink from edge to edge. Pick the first candidate
 * where most pixels sit at the background level. */
function pickRow(img) {
  const mid = Math.floor(img.height / 2);
  for (const y of [mid, mid + 7, mid + 13]) {
    if (y >= img.height) break;
    const vals = rowValues(img, y);
    const bg = median(vals);
    if (vals.filter((v) => Math.abs(v - bg) <= 2).length > vals.length * 0.5) return vals;
  }
  return rowValues(img, mid);
}

function pickColumn(img) {
  const mid = Math.floor(img.width / 2);
  for (const x of [mid, mid + 7, mid + 13]) {
    if (x >= img.width) break;
    const vals = colValues(img, x);
    const bg = median(vals);
    if (vals.filter((v) => Math.abs(v - bg) <= 2).length > vals.length * 0.5) return vals;
  }
  return colValues(img, mid);
}

function settlePaint(page) {
  return page.evaluate(() => new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
}

function gapsOf(runs) {
  const gaps = [];
  for (let i = 1; i < runs.length; i++) gaps.push(runs[i].start - runs[i - 1].start);
  return gaps;
}

async function runScale(browser, dsf) {
  const tag = "dpr=" + dsf;
  const ctx = await browser.newContext({
    viewport: VIEW,
    deviceScaleFactor: dsf,
    serviceWorkers: "block",
  });
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String((e && e.stack) || e)));

  await page.goto(BASE + "/?file=Welcome.md");
  await page.waitForFunction(
    () => window.NB && NB.tabs && NB.app &&
      document.querySelectorAll("#file-tree .tree-row").length > 0,
    null, { timeout: 20000 });
  await page.waitForSelector("#viewer-content h1", { timeout: 15000 });

  const metrics = await page.evaluate(() => {
    const host = document.getElementById("viewer-content");
    const cs = getComputedStyle(host);
    const scroller = document.getElementById("viewer-scroll").getBoundingClientRect();
    return {
      dpr: window.devicePixelRatio,
      stroke: parseFloat(cs.getPropertyValue("--wp-stroke")),
      fontSize: parseFloat(cs.fontSize),
      clip: {
        x: Math.round(scroller.left + 100),
        y: Math.round(scroller.top + scroller.height - 140),
        width: 320,
        height: 80,
      },
    };
  });

  check(tag + ": --wp-stroke is 1 device px in CSS px",
    Math.abs(metrics.stroke - 1 / metrics.dpr) < 0.01,
    "stroke=" + metrics.stroke + " expected=" + (1 / metrics.dpr));

  await page.evaluate(() => {
    NB.app.setWallpaper("grid");
    NB.app.setWallpaperIntensity("bold");
  });
  await settlePaint(page);
  const gridPng = decodePng(await page.screenshot({ clip: metrics.clip }));
  const gridRuns = findLineRuns(pickRow(gridPng));
  const gridWidths = Array.from(new Set(gridRuns.map((r) => r.width)));
  check(tag + ": every grid line is 1 device px wide",
    gridRuns.length >= 5 && gridWidths.length === 1 && gridWidths[0] === 1,
    "runs=" + gridRuns.length + " widths=" + gridWidths.join(","));
  const gridPitchDev = Math.round(GRID_PITCH_CSS * metrics.dpr);
  const gridGaps = gapsOf(gridRuns);
  const gridGapsOk = gridGaps.length > 0 &&
    gridGaps.every((g) => g === gridPitchDev);
  check(tag + ": grid spacing is round(24*dpr) device px",
    gridGapsOk, "gaps=" + Array.from(new Set(gridGaps)).join(",") +
      " expected=" + gridPitchDev);

  await page.evaluate(() => NB.app.setWallpaper("lines"));
  await settlePaint(page);
  const linesPng = decodePng(await page.screenshot({ clip: metrics.clip }));
  const lineRuns = findLineRuns(pickColumn(linesPng));
  const lineWidths = Array.from(new Set(lineRuns.map((r) => r.width)));
  check(tag + ": every lines rule is 1 device px wide",
    lineRuns.length >= 2 && lineWidths.length === 1 && lineWidths[0] === 1,
    "runs=" + lineRuns.length + " widths=" + lineWidths.join(","));
  const linePitchDev = 1.5 * metrics.fontSize * metrics.dpr;
  const lineGaps = gapsOf(lineRuns);
  const lineGapsOk = lineGaps.length > 0 &&
    lineGaps.every((g) => Math.abs(g - linePitchDev) <= 1);
  check(tag + ": lines spacing tracks the 1.5em pitch",
    lineGapsOk, "gaps=" + Array.from(new Set(lineGaps)).join(",") +
      " expected~" + linePitchDev);

  if (dsf === SCALES[0]) {
    for (const name of Object.keys(ALPHA)) {
      const a = await page.evaluate((n) => {
        NB.app.setWallpaperIntensity(n);
        return parseFloat(getComputedStyle(
          document.getElementById("viewer-content")).getPropertyValue("--wp-a"));
      }, name);
      check("intensity " + name + ": alpha is " + ALPHA[name],
        Math.abs(a - ALPHA[name]) < 0.005, "got " + a);
    }
  }

  check(tag + ": no pageerror", pageErrors.length === 0, pageErrors.join(" | "));
  await ctx.close();
}

async function main() {
  const child = startServer(PORT, DATA, CONFIG);
  let browser;
  try {
    browser = await playwright.chromium.launch({
      headless: true,
      executablePath: CHROMIUM_PATH,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
  } catch (err) {
    console.error("cannot launch chromium: " + String(err).split("\n")[0]);
    console.error("Set CHROMIUM_PATH to a working binary.");
    child.kill("SIGTERM");
    process.exit(2);
  }

  try {
    await waitForServer(BASE);
    for (const dsf of SCALES) {
      await runScale(browser, dsf);
    }
  } finally {
    await browser.close();
    child.kill("SIGTERM");
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  if (failed && child.log) console.log("\nserver log:\n" + child.log.slice(-2000));
  console.log("\n" + passed + " passed, " + failed + " failed");
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(String((err && err.stack) || err));
  process.exit(1);
});
