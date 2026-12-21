/* Run every real-browser suite sequentially on distinct ports.
 *
 * Each suite spawns its own Flask server against a fresh temp notebook,
 * so the ports must not collide; they are assigned explicitly here
 * rather than relying on the per-suite defaults (hybrid and mobile both
 * default to 5099).
 *
 * Run:  node tests/browser/run_all.js [--only=<substring>]
 * Env:  CHROMIUM_PATH overrides the auto-detected binary.
 */
const path = require("path");
const { spawn } = require("child_process");
const { findChromium } = require("./chromium");

const SUITES = [
  { name: "core UI", file: "test_core_ui_browser.js", port: 5080 },
  /* The control matrix is not part of this list: it shards four browsers and
   * a Flask server each, which does not fit a sequential runner, and its gate
   * is red whenever the app has an unreachable control (that is the finding,
   * not this runner's failure). Run it with `npm run test:browser:controls`.
   * Every child here still runs in its own process group, so a timeout kills
   * the Flask server and the browser with it instead of leaking them. */
  { name: "settings scroll", file: "test_settings_browser.js", port: 5076 },
  { name: "accent", file: "test_accent_browser.js", port: 5084 },
  { name: "auth/export/PWA", file: "test_auth_export_browser.js", port: 5081 },
  { name: "AI/ACP/editor", file: "test_ai_editor_browser.js", port: 5086 },
  { name: "AI blocks", file: "test_ai_blocks_browser.js", port: 5092 },
  { name: "hybrid", file: "test_hybrid_browser.js", port: 5099 },
  { name: "table editor", file: "test_table_editor_browser.js", port: 5094 },
  { name: "list editor", file: "test_list_editor_browser.js", port: 5093 },
  { name: "layout editor", file: "test_layout_editor_browser.js", port: 5090 },
  { name: "hybrid blocks", file: "test_hybrid_blocks_browser.js", port: 5082 },
  { name: "fence editor", file: "test_block_edit_browser.js", port: 5091 },
  { name: "figure sizing", file: "test_figure_sizing_browser.js", port: 5083 },
  { name: "mobile", file: "test_mobile_browser.js", port: 5095 },
  { name: "tabs view", file: "test_tabs_view_browser.js", port: 5079 },
  { name: "sessions-page", file: "test_sessions_page_browser.js", port: 5078 },
  { name: "mermaid designer", file: "test_designer_browser.js", port: 5098 },
  { name: "dot/wavedrom designer", file: "test_dw_designer_browser.js", port: 5096 },
  { name: "typography", file: "test_typography_browser.js", port: 5097 },
  { name: "reader syntax", file: "test_reader_syntax_browser.js", port: 5077 },
  { name: "wallpaper", file: "test_wallpaper_browser.js", port: 5075 },
];

const onlyArg = process.argv.find((a) => a.startsWith("--only="));
const only = onlyArg ? onlyArg.slice("--only=".length) : null;
const selected = only
  ? SUITES.filter((s) => s.name.includes(only) || s.file.includes(only))
  : SUITES;

const chromium = process.env.CHROMIUM_PATH || findChromium();
if (!chromium) {
  console.error("No Chromium found. Set CHROMIUM_PATH to a working binary.");
  process.exit(2);
}
if (!selected.length) {
  console.error("No suite matches --only=" + only);
  process.exit(2);
}

function runSuite(suite) {
  return new Promise((resolve) => {
    console.log("\n============================================================");
    console.log("== " + suite.name + "  (" + suite.file + ", port " + suite.port + ")");
    console.log("============================================================\n");
    const env = Object.assign({}, process.env, {
      CHROMIUM_PATH: chromium,
      PORT: String(suite.port),
    });
    if (suite.portBase) env.PORT_BASE = String(suite.portBase);
    const child = spawn(process.execPath, [path.join(__dirname, suite.file)], {
      cwd: path.resolve(__dirname, "..", ".."),
      env,
      stdio: "inherit",
      /* Own process group: a timeout must take the suite's servers with it. */
      detached: true,
    });
    const timer = setTimeout(() => {
      console.error("\n" + suite.name + " timed out; terminating its process group.");
      try { process.kill(-child.pid, "SIGKILL"); } catch (_) { child.kill("SIGKILL"); }
    }, suite.timeout || 15 * 60 * 1000);
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ suite, code: code == null ? 1 : code, signal });
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      console.error(suite.name + " failed to start: " + err.message);
      resolve({ suite, code: 1, signal: null });
    });
  });
}

(async () => {
  console.log("Chromium: " + chromium);
  const results = [];
  for (const suite of selected) {
    results.push(await runSuite(suite));
  }
  console.log("\n============================================================");
  console.log("Browser suite summary");
  console.log("============================================================");
  for (const r of results) {
    console.log((r.code === 0 ? "PASS " : "FAIL ") + r.suite.name +
      (r.signal ? " (" + r.signal + ")" : ""));
  }
  const failed = results.filter((r) => r.code !== 0);
  console.log("\n" + (results.length - failed.length) + "/" + results.length + " suites passed");
  process.exit(failed.length ? 1 : 0);
})();
