/* Real-browser acceptance checks for the accent-colour feature
 * (docs/ui/themes.md §7): AC4/AC5/AC6 palettes and knobs, AC7 theme
 * independence, AC9 chip geometry, AC10 reload from first paint.
 *
 * Boots the real Flask app against a fresh temp notebook/config and reads
 * computed custom properties from document.body. Nothing is mocked.
 *
 * Run:  node tests/browser/test_accent_browser.js
 * Env:  PORT (default 5084), CHROMIUM_PATH override the browser binary.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const playwright = require("playwright");

const PROJ = path.resolve(__dirname, "..", "..");
const PY = path.join(PROJ, ".venv_" + os.hostname(), "bin", "python");
const PORT = Number(process.env.PORT || 5084);
const BASE = "http://127.0.0.1:" + PORT;
const { findChromium } = require("./chromium");
const CHROMIUM_PATH = process.env.CHROMIUM_PATH || findChromium();
const VIEW = { width: 1280, height: 800 };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nb-accent-"));
const DATA = path.join(tmp, "notebook");
const CONFIG = path.join(tmp, "config");
fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(CONFIG, { recursive: true });
fs.writeFileSync(path.join(CONFIG, "config.json"), "{}");
fs.writeFileSync(path.join(DATA, "Welcome.md"), "# Welcome\n\nAccent fixture.\n");

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log("  ok   " + name); }
  else { failed++; console.log("  FAIL " + name + (detail ? "  [" + detail + "]" : "")); }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(pred, timeout, interval) {
  const deadline = Date.now() + (timeout || 5000);
  while (Date.now() < deadline) {
    try { if (await pred()) return true; } catch (_) {}
    await sleep(interval || 80);
  }
  return false;
}

async function waitForServer() {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(BASE + "/api/auth");
      if (r.ok || r.status === 401) return;
    } catch (_) {}
    await sleep(250);
  }
  throw new Error("server did not start");
}

function readConfig() {
  try { return JSON.parse(fs.readFileSync(path.join(CONFIG, "config.json"), "utf8")); }
  catch (_) { return null; }
}

/* ---- themes.md §2.1 / §2.2 tables ---------------------------------- *
 * Colours are [r, g, b] or [r, g, b, alpha] as the doc prints them; the
 * browser's computed serialisation is rgb()/rgba() with a 0.x alpha.
 */
const ACCENTS = ["blue", "red", "orange", "yellow", "green", "teal", "violet", "pink"];

const PALETTES = {
  dark: {
    blue:   { accent: [124, 156, 255], soft: [124, 156, 255, 0.18], sel: [124, 156, 255, 0.28], onAccent: [20, 21, 26] },
    red:    { accent: [244, 123, 143], soft: [244, 123, 143, 0.18], sel: [244, 123, 143, 0.28], onAccent: [20, 21, 26] },
    orange: { accent: [238, 134, 43],  soft: [238, 134, 43, 0.18],  sel: [238, 134, 43, 0.28],  onAccent: [20, 21, 26] },
    yellow: { accent: [238, 189, 43],  soft: [238, 189, 43, 0.18],  sel: [238, 189, 43, 0.28],  onAccent: [20, 21, 26] },
    green:  { accent: [43, 238, 124],  soft: [43, 238, 124, 0.18],  sel: [43, 238, 124, 0.28],  onAccent: [20, 21, 26] },
    teal:   { accent: [43, 238, 222],  soft: [43, 238, 222, 0.18],  sel: [43, 238, 222, 0.28],  onAccent: [20, 21, 26] },
    violet: { accent: [185, 142, 246], soft: [185, 142, 246, 0.18], sel: [185, 142, 246, 0.28], onAccent: [20, 21, 26] },
    pink:   { accent: [243, 109, 210], soft: [243, 109, 210, 0.18], sel: [243, 109, 210, 0.28], onAccent: [20, 21, 26] },
  },
  light: {
    blue:   { accent: [47, 95, 208],   soft: [47, 95, 208, 0.12],   sel: [47, 95, 208, 0.16],   onAccent: [255, 255, 255] },
    red:    { accent: [195, 24, 53],   soft: [195, 24, 53, 0.12],   sel: [195, 24, 53, 0.16],   onAccent: [255, 255, 255] },
    orange: { accent: [154, 82, 19],   soft: [154, 82, 19, 0.12],   sel: [154, 82, 19, 0.16],   onAccent: [255, 255, 255] },
    yellow: { accent: [123, 96, 15],   soft: [123, 96, 15, 0.12],   sel: [123, 96, 15, 0.16],   onAccent: [255, 255, 255] },
    green:  { accent: [14, 113, 55],   soft: [14, 113, 55, 0.12],   sel: [14, 113, 55, 0.16],   onAccent: [255, 255, 255] },
    teal:   { accent: [14, 113, 105],  soft: [14, 113, 105, 0.12],  sel: [14, 113, 105, 0.16],  onAccent: [255, 255, 255] },
    violet: { accent: [128, 55, 230],  soft: [128, 55, 230, 0.12],  sel: [128, 55, 230, 0.16],  onAccent: [255, 255, 255] },
    pink:   { accent: [182, 22, 142],  soft: [182, 22, 142, 0.12],  sel: [182, 22, 142, 0.16],  onAccent: [255, 255, 255] },
  },
};

/* The tokens blue had before the accent feature (tokens in :root, the light
 * block, and the semantic aliases) - themes.md AC5. */
const OLD_BLUE = {
  dark: {
    accent: "rgb(124, 156, 255)",
    accentSoft: "rgba(124, 156, 255, 0.18)",
    selectionBg: "rgba(124, 156, 255, 0.28)",
    focusRingColor: "rgb(124, 156, 255)",
    textOnAccent: "rgb(20, 21, 26)",
  },
  light: {
    accent: "rgb(47, 95, 208)",
    accentSoft: "rgba(47, 95, 208, 0.12)",
    selectionBg: "rgba(47, 95, 208, 0.16)",
    focusRingColor: "rgb(47, 95, 208)",
    textOnAccent: "rgb(255, 255, 255)",
  },
};

const rgb = (v) => "rgb(" + v.join(", ") + ")";
const rgba = (v) => "rgba(" + v.join(", ") + ")";

/* Tokens that must stay fixed across accents (AC6). */
const BASELINE_TOKENS = [
  "--bg", "--bg-panel", "--bg-elev", "--fg", "--fg-muted", "--border",
  "--danger", "--ok", "--warn", "--graph-edge-rgb", "--graph-node-rgb",
  "--graph-node-hover-rgb", "--graph-glow-rgb", "--graph-warn-rgb",
  "--tag-green", "--tag-blue", "--tag-red",
];
const READ_TOKENS = [
  "--accent", "--accent-soft", "--selection-bg", "--focus-ring-color",
  "--text-on-accent", "--accent-fg", "--bg-elev",
].concat(BASELINE_TOKENS);

/* Read the tokens and normalize colours through a probe element, so the
 * custom-property token stream and rgb()/rgba() serialisation compare by
 * value rather than by spelling. */
async function readAccentState(page) {
  return page.evaluate((tokens) => {
    const body = document.body;
    const cs = getComputedStyle(body);
    const probe = document.createElement("span");
    body.appendChild(probe);
    const norm = (value) => {
      const raw = String(value == null ? "" : value).trim();
      if (!raw) return "";
      probe.style.color = "";
      probe.style.color = raw;
      return getComputedStyle(probe).color;
    };
    const raw = {};
    for (const name of tokens) raw[name] = cs.getPropertyValue(name).trim();
    const out = {
      dataTheme: body.dataset.theme,
      dataAccent: body.dataset.accent,
      raw,
      accent: norm(raw["--accent"]),
      accentSoft: norm(raw["--accent-soft"]),
      selectionBg: norm(raw["--selection-bg"]),
      focusRingColor: norm(raw["--focus-ring-color"]),
      textOnAccent: norm(raw["--text-on-accent"]),
      accentFg: norm(raw["--accent-fg"]),
      bgElev: norm(raw["--bg-elev"]),
    };
    probe.remove();
    return out;
  }, READ_TOKENS);
}

async function readSwitchKnobs(page) {
  return page.evaluate(() => {
    const checked = document.getElementById("settings-autosave-toggle");
    const off = document.getElementById("settings-hide-topbar");
    const knob = (el) => el ? getComputedStyle(el, "::after").backgroundColor : "";
    return {
      open: !document.getElementById("settings-overlay").hidden,
      checkedChecked: !!(checked && checked.checked),
      offChecked: !!(off && off.checked),
      checkedKnob: knob(checked),
      offKnob: knob(off),
    };
  });
}

async function measureChips(page) {
  return page.evaluate(() => {
    const heights = (sel) => Array.from(
      document.querySelectorAll("#settings-overlay " + sel + " label"))
      .map((el) => el.getBoundingClientRect().height);
    return {
      accent: heights(".accent-options"),
      theme: heights(".theme-options"),
      fontScale: getComputedStyle(document.documentElement)
        .getPropertyValue("--font-scale").trim(),
    };
  });
}

/* ---- contrast helpers (WCAG relative luminance) -------------------- */
function parseColor(str) {
  const m = /^rgba?\(([^)]+)\)$/.exec(String(str || "").trim());
  if (!m) return null;
  const parts = m[1].split(",").map((s) => Number(s.trim()));
  if (parts.length < 3 || parts.some((n) => !Number.isFinite(n))) return null;
  return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
}
function compositeOver(fg, bg) {
  return {
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
    a: 1,
  };
}
function relLuminance(c) {
  const lin = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}
function contrastRatio(a, b) {
  const l1 = relLuminance(a);
  const l2 = relLuminance(b);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function startServer() {
  const child = spawn(PY, ["app.py", "--host", "127.0.0.1", "--port", String(PORT)], {
    cwd: PROJ,
    env: Object.assign({}, process.env, {
      NOTEBOOK_DATA_DIR: DATA,
      NOTEBOOK_CONFIG_DIR: CONFIG,
    }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.log = "";
  child.stdout.on("data", (d) => { child.log += d; });
  child.stderr.on("data", (d) => { child.log += d; });
  return child;
}

async function main() {
  const child = startServer();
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

  const ctx = await browser.newContext({ viewport: VIEW, serviceWorkers: "block" });
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String((e && e.stack) || e)));

  try {
    await waitForServer();
    await page.goto(BASE + "/?file=Welcome.md");
    await page.waitForFunction(
      () => window.NB && NB.app && NB.tabs && NB.settings &&
        document.querySelectorAll("#file-tree .tree-row").length > 0,
      null, { timeout: 20000 });
    await page.waitForSelector("#viewer-content h1", { timeout: 15000 });
    await page.bringToFront();

    // Open Settings on its default General tab, so a checked and an
    // unchecked switch are visible for the knob checks.
    await page.click("#activity-settings-btn");
    check("settings: modal opens", await waitFor(() => page.evaluate(() =>
      !document.getElementById("settings-overlay").hidden), 5000));

    // ---------------------------------------------------------------
    console.log("== accent palettes (AC4/AC5/AC6) ==");
    // ---------------------------------------------------------------
    for (const theme of ["dark", "light"]) {
      await page.evaluate((t) => NB.app.setTheme(t), theme);
      check("accent " + theme + ": theme applied",
        await waitFor(() => page.evaluate((t) =>
          document.body.dataset.theme === t, theme), 4000),
        await page.evaluate(() => document.body.dataset.theme));

      await page.evaluate(() => NB.app.setAccent("blue"));
      await waitFor(() => page.evaluate(() =>
        document.body.dataset.accent === "blue"), 4000);
      const baseline = await readAccentState(page);

      const expectedCheckedKnob = theme === "dark"
        ? "rgb(20, 21, 26)" : "rgb(255, 255, 255)";
      const expectedOffKnob = theme === "dark"
        ? "rgb(230, 230, 234)" : "rgb(255, 255, 255)";

      for (const id of ACCENTS) {
        await page.evaluate((a) => NB.app.setAccent(a), id);
        const applied = await waitFor(() => page.evaluate((a) =>
          document.body.dataset.accent === a, id), 4000);
        const st = await readAccentState(page);
        const exp = PALETTES[theme][id];

        check("AC4 " + theme + " " + id + ": data-accent applied",
          applied && st.dataAccent === id && st.dataTheme === theme,
          "data-accent=" + st.dataAccent + " data-theme=" + st.dataTheme);

        const want = {
          accent: rgb(exp.accent),
          accentSoft: rgba(exp.soft),
          selectionBg: rgba(exp.sel),
          focusRingColor: rgb(exp.accent),
          textOnAccent: rgb(exp.onAccent),
        };
        const got = {
          accent: st.accent,
          accentSoft: st.accentSoft,
          selectionBg: st.selectionBg,
          focusRingColor: st.focusRingColor,
          textOnAccent: st.textOnAccent,
        };
        const rawNames = ["--accent", "--accent-soft", "--selection-bg",
          "--focus-ring-color", "--text-on-accent"];
        const emptyRaw = rawNames.filter((n) => !st.raw[n]);
        const diff = Object.keys(want).filter((k) => got[k] !== want[k]);
        check("AC4 " + theme + " " + id + ": tokens match themes.md §2",
          emptyRaw.length === 0 && diff.length === 0,
          (emptyRaw.length ? "empty=" + emptyRaw.join(",") + " " : "") +
            diff.map((k) => k + " got " + JSON.stringify(got[k]) +
              " want " + JSON.stringify(want[k])).join("; "));

        // AC4 contrast: accent on bg-elev, on-accent text on accent, accent
        // text on accent-soft composited over bg-elev.
        const cAccent = parseColor(st.accent);
        const cSoft = parseColor(st.accentSoft);
        const cBg = parseColor(st.bgElev);
        const cOnAccent = parseColor(st.textOnAccent);
        let ratiosOk = false;
        let ratioDetail = "unparsed";
        if (cAccent && cSoft && cBg && cOnAccent) {
          const rBg = contrastRatio(cAccent, cBg);
          const rOn = contrastRatio(cOnAccent, cAccent);
          const rSoft = contrastRatio(cAccent, compositeOver(cSoft, cBg));
          const softMin = theme === "dark" ? 3.96 : 4.20;
          /* The §2 tables are two decimal places; composite rounding can
           * land a few thousandths below the printed floor (blue light is
           * 4.1973 -> 4.20), so compare at the same 2-dp precision. */
          const at2dp = (n) => Math.round(n * 100) / 100;
          ratiosOk = at2dp(rBg) >= 4.5 && at2dp(rOn) >= 4.5 &&
            at2dp(rSoft) >= softMin;
          ratioDetail = "accent/bg-elev=" + rBg.toFixed(2) +
            " on-accent=" + rOn.toFixed(2) +
            " accent/soft=" + rSoft.toFixed(2) + " (min " + softMin + ")";
        }
        check("AC4 " + theme + " " + id + ": contrast clears the §2 floors",
          ratiosOk, ratioDetail);

        if (id === "blue") {
          const old = OLD_BLUE[theme];
          const drift = Object.keys(old).filter((k) => got[k] !== old[k]);
          check("AC5 " + theme + " blue: keeps the pre-accent tokens",
            drift.length === 0,
            drift.map((k) => k + " got " + JSON.stringify(got[k]) +
              " want " + JSON.stringify(old[k])).join("; "));
        }

        const moved = BASELINE_TOKENS.filter((t) =>
          st.raw[t] !== baseline.raw[t]);
        check("AC6 " + theme + " " + id + ": non-accent tokens unchanged",
          moved.length === 0,
          moved.map((t) => t + " got " + st.raw[t] +
            " blue " + baseline.raw[t]).join("; "));

        const knobs = await readSwitchKnobs(page);
        check("AC6 " + theme + " " + id +
          ": checked knob is --accent-fg, off knob unchanged",
          knobs.open && knobs.checkedChecked && !knobs.offChecked &&
          knobs.checkedKnob === expectedCheckedKnob &&
          knobs.checkedKnob === st.textOnAccent &&
          knobs.offKnob === expectedOffKnob,
          JSON.stringify(knobs) + " want checked=" + expectedCheckedKnob +
            " off=" + expectedOffKnob);
      }
    }

    // ---------------------------------------------------------------
    console.log("== accent geometry (AC9) ==");
    // ---------------------------------------------------------------
    await page.click('.settings-nav-item[data-tab="appearance"]');
    await page.waitForFunction(() => {
      const sec = document.getElementById("settings-section-appearance");
      return sec && !sec.hidden;
    }, null, { timeout: 5000 });

    const geometry = {};
    for (const setting of [
      { name: "medium", value: "medium", scale: "1" },
      { name: "XL", value: "xlarge", scale: "1.3" },
    ]) {
      await page.evaluate((v) => NB.app.setFontSize(v), setting.value);
      const scaled = await waitFor(() => page.evaluate((s) => {
        const scale = getComputedStyle(document.documentElement)
          .getPropertyValue("--font-scale").trim();
        const sec = document.getElementById("settings-section-appearance");
        return scale === s && sec && !sec.hidden;
      }, setting.scale), 4000);
      const m = await measureChips(page);
      geometry[setting.name] = m;
      const accentMin = Math.min.apply(null, m.accent);
      const accentMax = Math.max.apply(null, m.accent);
      const themeMin = Math.min.apply(null, m.theme);
      const themeMax = Math.max.apply(null, m.theme);
      const within = m.accent.length === 8 && m.theme.length >= 3 &&
        accentMin > 0 && themeMin > 0 &&
        accentMax <= themeMin + 1 && themeMax <= accentMin + 1;
      check("AC9 " + setting.name + ": accent chip height matches Theme chip within 1 px",
        scaled && within,
        "font-scale=" + m.fontScale +
          " accent=[" + m.accent.map((h) => h.toFixed(2)).join(",") + "]" +
          " theme=[" + m.theme.map((h) => h.toFixed(2)).join(",") + "]");
    }
    check("AC9 XL: chips grow with the font scale",
      geometry.XL && geometry.medium &&
      Math.max.apply(null, geometry.XL.accent) >
        Math.max.apply(null, geometry.medium.accent),
      "medium=" + (geometry.medium && geometry.medium.accent[0]) +
        " xl=" + (geometry.XL && geometry.XL.accent[0]));

    // ---------------------------------------------------------------
    console.log("== accent independence (AC7) ==");
    // ---------------------------------------------------------------
    if (typeof page.emulateMedia === "function") {
      await page.emulateMedia({ colorScheme: "dark" });
      await page.evaluate(() => {
        NB.app.setTheme("auto");
        NB.app.setAccent("green");
      });
      const darkSet = await waitFor(() => page.evaluate(() =>
        document.body.dataset.theme === "dark" &&
        document.body.dataset.accent === "green"), 4000);
      const darkState = await readAccentState(page);

      await page.emulateMedia({ colorScheme: "light" });
      const lightSet = await waitFor(() => page.evaluate(() =>
        document.body.dataset.theme === "light" &&
        document.body.dataset.accent === "green"), 4000);
      const lightState = await readAccentState(page);

      check("AC7 auto+green: dark resolves the dark green accents",
        darkSet && darkState.dataTheme === "dark" &&
        darkState.dataAccent === "green" &&
        darkState.accent === rgb([43, 238, 124]) &&
        darkState.accentSoft === rgba([43, 238, 124, 0.18]),
        JSON.stringify({ theme: darkState.dataTheme, accent: darkState.dataAccent,
          color: darkState.accent, soft: darkState.accentSoft }));
      check("AC7 auto+green: flipping prefers-color-scheme keeps data-accent and swaps palettes",
        lightSet && lightState.dataTheme === "light" &&
        lightState.dataAccent === "green" &&
        lightState.accent === rgb([14, 113, 55]) &&
        lightState.accentSoft === rgba([14, 113, 55, 0.12]) &&
        lightState.accent !== darkState.accent &&
        lightState.raw["--bg"] !== darkState.raw["--bg"],
        JSON.stringify({ theme: lightState.dataTheme, accent: lightState.dataAccent,
          color: lightState.accent, soft: lightState.accentSoft,
          bg: lightState.raw["--bg"] }));
    } else {
      check("AC7 auto+green: page.emulateMedia is available", false,
        "Playwright page.emulateMedia is missing");
    }

    // ---------------------------------------------------------------
    console.log("== accent reload (AC10) ==");
    // ---------------------------------------------------------------
    await page.evaluate(() => {
      NB.app.setTheme("dark");
      NB.app.setAccent("green");
    });
    const saved = await waitFor(() => {
      const c = readConfig();
      return !!c && c.theme === "dark" && c.accent === "green";
    }, 5000);
    check("AC10: dark+green saved to config before reload", saved,
      JSON.stringify(readConfig()));

    // Delay app.js so the early read happens after the inline boot script
    // painted data-accent and before applyConfig can run.
    const appRoute = "**/static/js/app.js*";
    const delayApp = async (route) => {
      await sleep(1800);
      try { await route.continue(); } catch (_) {}
    };
    await page.route(appRoute, delayApp);
    await page.addInitScript(() => { window.__nbAccentFreshDoc = true; });
    await page.reload({ waitUntil: "commit" });

    const earlySeen = await waitFor(() => page.evaluate(() => {
      return window.__nbAccentFreshDoc === true &&
        !(window.NB && window.NB.app) &&
        !!document.body && document.body.dataset.accent === "green";
    }), 6000, 40);
    let early = null;
    if (earlySeen) {
      early = await page.evaluate(() => {
        const body = document.body;
        const probe = document.createElement("span");
        body.appendChild(probe);
        probe.style.color = getComputedStyle(body).getPropertyValue("--accent").trim();
        const accent = getComputedStyle(probe).color;
        probe.remove();
        return {
          accent: body.dataset.accent,
          theme: body.dataset.theme,
          accentColor: accent,
          appReady: !!(window.NB && window.NB.app),
        };
      });
    }
    check("AC10: boot script paints accent=green before app.js runs",
      earlySeen && early && early.accent === "green" &&
      early.theme === "dark" && early.appReady === false &&
      early.accentColor === rgb([43, 238, 124]),
      JSON.stringify(early));

    await page.waitForLoadState("load", { timeout: 20000 });
    await page.unroute(appRoute, delayApp);
    const booted = await waitFor(() => page.evaluate(() =>
      window.NB && NB.app && NB.tabs &&
      document.querySelectorAll("#file-tree .tree-row").length > 0), 20000);
    const after = await readAccentState(page);
    check("AC10: after reload the saved green accent stays applied",
      booted && after.dataAccent === "green" &&
      after.dataTheme === "dark" &&
      after.accent === rgb([43, 238, 124]),
      JSON.stringify({ booted, accent: after.dataAccent,
        theme: after.dataTheme, color: after.accent }));

    // ---------------------------------------------------------------
    console.log("== accent follows every accent surface (sanity) ==");
    // ---------------------------------------------------------------
    const surfaces = await page.evaluate(() => {
      const host = document.createElement("div");
      host.innerHTML =
        '<div class="side-panel-view" data-view="tabs"><div class="tab-item-wrap">' +
          '<button class="tab-item" aria-current="true">Tab</button></div></div>' +
        '<div class="side-panel-view" data-view="sessions"><div class="session-row-wrap">' +
          '<button class="session-row" aria-current="true">Session</button></div></div>' +
        '<div class="outline-item active"><a href="#">Heading</a></div>' +
        '<div id="activity-probe" class="activity-btn active"></div>' +
        '<div id="topbar"><button class="primary">Go</button></div>' +
        '<div class="tags-list"><button class="tab-item tag-note" aria-current="true">Note</button></div>';
      document.body.appendChild(host);
      const css = (sel, prop, pseudo) => {
        const el = host.querySelector(sel);
        if (!el) return null;
        return getComputedStyle(el, pseudo || null)[prop];
      };
      const out = {
        tabCurrentBg: css(".tab-item[aria-current='true']", "backgroundColor"),
        tabCurrentBar: css(".tab-item[aria-current='true']", "backgroundColor", "::before"),
        sessionBar: css(".session-row[aria-current='true']", "backgroundColor", "::before"),
        outlineColor: css(".outline-item.active > a", "color"),
        outlineBar: css(".outline-item.active > a", "borderLeftColor"),
        outlineActiveVar: getComputedStyle(document.body).getPropertyValue("--outline-active").trim(),
        primaryBg: css("#topbar button.primary", "backgroundColor"),
        primaryFg: css("#topbar button.primary", "color"),
        tagNoteBg: css(".tag-note[aria-current='true']", "backgroundColor"),
        tagNoteBar: css(".tag-note[aria-current='true']", "backgroundColor", "::before"),
      };
      const act = host.querySelector("#activity-probe");
      // Move into the real activity bar so the rail ::before rule matches.
      const rail = document.getElementById("activity-bar");
      if (rail) rail.appendChild(act);
      out.railBar = getComputedStyle(act, "::before").backgroundColor;
      act.remove();
      host.remove();
      // Checked switch inside the real Settings overlay.
      const ov = document.getElementById("settings-overlay");
      if (ov) {
        const cb = document.createElement("input");
        cb.type = "checkbox"; cb.checked = true;
        ov.appendChild(cb);
        out.switchBg = getComputedStyle(cb).backgroundColor;
        out.knobBg = getComputedStyle(cb, "::after").backgroundColor;
        cb.remove();
      }
      return out;
    });
    const green = rgb([43, 238, 124]);
    const greenSoft = rgba([43, 238, 124, 0.18]);
    const onGreen = rgb([20, 21, 26]);
    check("sanity: current tab row, session bar and rail bar use the accent",
      surfaces.tabCurrentBg === greenSoft && surfaces.tabCurrentBar === green &&
      surfaces.sessionBar === green && surfaces.railBar === green,
      JSON.stringify(surfaces));
    check("sanity: active Outline row uses the accent token",
      surfaces.outlineColor === green && surfaces.outlineBar === green &&
      surfaces.outlineActiveVar === "#2bee7c",
      JSON.stringify({ color: surfaces.outlineColor, bar: surfaces.outlineBar,
        token: surfaces.outlineActiveVar }));
    check("sanity: primary button face is the accent with dark text",
      surfaces.primaryBg === green && surfaces.primaryFg === onGreen,
      JSON.stringify({ bg: surfaces.primaryBg, fg: surfaces.primaryFg }));
    check("sanity: current tag-note row uses the accent face and marker bar",
      surfaces.tagNoteBg === greenSoft && surfaces.tagNoteBar === green,
      JSON.stringify({ bg: surfaces.tagNoteBg, bar: surfaces.tagNoteBar }));
    check("sanity: checked switch uses the accent face and dark knob",
      surfaces.switchBg === green && surfaces.knobBg === onGreen,
      JSON.stringify({ bg: surfaces.switchBg, knob: surfaces.knobBg }));

    // Source scan: no accent literals outside the token blocks, swatch
    // rules and the content-side fallbacks (graph canvas, export).
    const cssSrc = fs.readFileSync(path.join(PROJ, "static/css/style.css"), "utf8");
    const cssLines = cssSrc.split("\n");
    const accRe = /#7c9cff|#2f5fd0|124,\s*156,\s*255|47,\s*95,\s*208/i;
    const cssOffenders = [];
    cssLines.forEach((line, i) => {
      if (!accRe.test(line)) return;
      const n = i + 1;
      const tokenBlock = n <= 430;            // :root, light, accent blocks
      const swatch = /data-swatch|data-theme="light" \.mobile-accent-dot/.test(line);
      const swatchCtx = /accent-swatch\[data-swatch|mobile-accent-dot\[data-swatch/.test(line);
      if (!tokenBlock && !swatch && !swatchCtx) cssOffenders.push(n + ": " + line.trim().slice(0, 80));
    });
    check("sanity: style.css has no stray blue accent literals", cssOffenders.length === 0,
      cssOffenders.join(" | "));
    const jsOffenders = [];
    for (const f of fs.readdirSync(path.join(PROJ, "static/js"))) {
      if (!f.endsWith(".js") || f === "graph-2d.js" || f === "graph-3d.js" || f === "export.js") continue;
      const src = fs.readFileSync(path.join(PROJ, "static/js", f), "utf8");
      if (/7c9cff|2f5fd0|124,\s*156,\s*255|47,\s*95,\s*208/i.test(src)) jsOffenders.push(f);
    }
    check("sanity: no accent literals in app JS outside graph/export fallbacks",
      jsOffenders.length === 0, jsOffenders.join(", "));
    const tplSrc = fs.readFileSync(path.join(PROJ, "templates/index.html"), "utf8");
    check("sanity: template has no hard-coded accent literal",
      !/#7c9cff|#2f5fd0|124,\s*156,\s*255|47,\s*95,\s*208/i.test(tplSrc));

    check("accent suite: no pageerror during the run",
      pageErrors.length === 0, pageErrors.join(" | "));
  } catch (err) {
    failed++;
    console.error("suite error: " + (err && err.stack ? err.stack : String(err)));
    if (child.log) console.error("--- server log ---\n" + child.log);
  } finally {
    try { await browser.close(); } catch (_) {}
    child.kill("SIGTERM");
  }

  console.log("\n" + passed + " passed, " + failed + " failed");
  process.exit(failed ? 1 : 0);
}

main();
