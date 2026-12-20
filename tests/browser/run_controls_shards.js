/* Run the control matrix as N shards, in parallel, and merge their reports.
 *
 * The full matrix is one crawl plus 773 rows, which costs about an hour in one
 * process. Each shard owns a disjoint set of surfaces, so each has its own
 * Flask server, port and fixture directory; nothing is shared but the committed
 * rows file.
 *
 * The shard crawls are merged back into matrix/controls-crawl.json, so the
 * committed crawl stays one reviewable file. The gate lines are merged into
 * one line, with the per-shard runtimes above it.
 *
 * Run:  npm run test:browser:controls
 *       SHARDS=2 npm run test:browser:controls
 * Env:  SHARDS (default 4), PORT_BASE (default PORT or 5110), CHROMIUM_PATH,
 *       ROWS_FILE, APP_DIR, SURFACES (a surface allow-list, sharded as usual)
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { findChromium } = require("./chromium");

const DIR = __dirname;
const PROJ = path.resolve(DIR, "..", "..");
const MATRIX = path.join(DIR, "matrix");
const ROWS_FILE = process.env.ROWS_FILE || path.join(MATRIX, "controls.json");
/* A subset run must not overwrite the committed crawl with a partial one. */
const CRAWL_OUT = process.env.SURFACES
  ? path.join(os.tmpdir(), "nb-controls-crawl-subset.json")
  : path.join(MATRIX, "controls-crawl.json");
const N = Math.max(1, Number(process.env.SHARDS || 4));
const BASE_PORT = Number(process.env.PORT_BASE || process.env.PORT || 5110);
const CHROMIUM = process.env.CHROMIUM_PATH || findChromium();

/* The crawl's surface order, so a merged crawl reads like a single run's. */
const SURFACE_ORDER = ["shell", "tree", "tabs", "activity-bar", "side-panels",
  "dialogs", "settings", "reader", "edit-bar", "table-editor", "list-editor",
  "layout-editor", "designers", "ai-panel", "export", "mobile", "lightbox",
  "pwa"];

const started = Date.now();

function runShard(index) {
  const crawlOut = path.join(os.tmpdir(), "nb-controls-shard-" + process.pid +
    "-" + index + ".json");
  const fixture = path.join(os.tmpdir(), "nb-controls-matrix-s" + index);
  return new Promise((resolve) => {
    const env = Object.assign({}, process.env, {
      SHARD: index + "/" + N,
      PORT: String(BASE_PORT + index),
      FIXTURE_DIR: process.env.FIXTURE_DIR
        ? process.env.FIXTURE_DIR + "-s" + index : fixture,
      CRAWL_OUT: crawlOut,
      CHROMIUM_PATH: CHROMIUM,
      ROWS_FILE,
    });
    delete env.PORT_BASE;
    delete env.SHARDS;
    const child = spawn(process.execPath, [path.join(DIR, "test_controls_browser.js")], {
      cwd: PROJ,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const summary = { index, lines: [], output: "", code: 1, crawlOut };
    const relay = (stream, sink) => {
      let buf = "";
      stream.on("data", (d) => {
        buf += d;
        let nl;
        while ((nl = buf.indexOf("\n")) !== -1) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          sink(line);
        }
      });
      stream.on("end", () => { if (buf) sink(buf); });
    };
    const sink = (line) => {
      if (line.startsWith("MATRIX-SUMMARY ")) {
        try { summary.data = JSON.parse(line.slice("MATRIX-SUMMARY ".length)); }
        catch (_) { /* a truncated line names itself */ }
        return;
      }
      summary.output += "[s" + index + "] " + line + "\n";
      console.log("[s" + index + "] " + line);
    };
    relay(child.stdout, sink);
    relay(child.stderr, sink);
    child.on("exit", (code, signal) => {
      summary.code = code == null ? 1 : code;
      summary.signal = signal;
      resolve(summary);
    });
    child.on("error", (err) => {
      console.error("[s" + index + "] failed to start: " + err.message);
      summary.code = 1;
      resolve(summary);
    });
  });
}

/* Merge the shard crawls into the one committed file. The shape is the one
 * test_controls_browser.js writes for a single run. */
function mergeCrawls(shards) {
  const crawls = [];
  for (const s of shards) {
    if (!fs.existsSync(s.crawlOut)) return null;
    try { crawls.push(JSON.parse(fs.readFileSync(s.crawlOut, "utf8"))); }
    catch (e) { return null; }
  }
  if (!crawls.length) return null;
  const first = crawls[0];
  const out = {
    meta: {
      schema: first.meta.schema,
      generated: new Date().toISOString().slice(0, 10),
      spec: first.meta.spec,
      selectors: first.meta.selectors,
      excluded: first.meta.excluded,
      surfaces: [],
      states: {},
      counts: {},
      painted: {},
    },
    discovered: {},
    controls: {},
  };
  const seenSurfaces = new Set();
  for (const c of crawls) for (const s of c.meta.surfaces) seenSurfaces.add(s);
  out.meta.surfaces = SURFACE_ORDER.filter((s) => seenSurfaces.has(s));
  for (const c of crawls) {
    for (const surface of c.meta.surfaces) {
      out.meta.states[surface] = c.meta.states[surface];
      out.meta.counts[surface] = c.meta.counts[surface];
      out.meta.painted[surface] = c.meta.painted[surface];
      out.discovered[surface] = c.discovered[surface];
    }
    for (const [key, desc] of Object.entries(c.controls)) {
      const prev = out.controls[key];
      if (!prev) { out.controls[key] = desc; continue; }
      prev.states = Array.from(new Set(prev.states.concat(desc.states))).sort();
      prev.visible = prev.visible || desc.visible;
    }
  }
  fs.writeFileSync(CRAWL_OUT, JSON.stringify(out, null, 1) + "\n");
  for (const s of shards) { try { fs.rmSync(s.crawlOut, { force: true }); } catch (_) {} }
  return out;
}

function readRows() {
  try { return JSON.parse(fs.readFileSync(ROWS_FILE, "utf8")); }
  catch (_) { return { meta: {}, rows: [] }; }
}

function fmt(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m ? m + "m" + String(s).padStart(2, "0") + "s" : s + "s";
}

(async () => {
  if (!CHROMIUM) {
    console.error("No Chromium found. Set CHROMIUM_PATH to a working binary.");
    process.exit(2);
  }
  console.log("control matrix: " + N + " shard(s), ports " +
    (BASE_PORT + 1) + "-" + (BASE_PORT + N) + ", chromium " + CHROMIUM);
  const shards = await Promise.all(Array.from({ length: N }, (_, i) => runShard(i + 1)));
  const merged = mergeCrawls(shards);
  if (merged) {
    console.log("merged crawl: " + Object.keys(merged.controls).length +
      " controls, " + path.relative(PROJ, CRAWL_OUT));
  } else {
    console.log("note crawl files were not merged (a shard produced none)");
  }

  const data = shards.map((s) => s.data).filter(Boolean);
  const union = (field) => {
    const set = new Set();
    for (const d of data) for (const k of d[field] || []) set.add(k);
    return Array.from(set).sort();
  };
  const sum = (field) => data.reduce((a, d) => a + (d[field] || 0), 0);
  const controls = union("controls");
  const unclassified = union("unclassified");
  const stale = union("stale");
  /* G6 is judged here, not in a shard: a control that paints on the desktop is
   * not an orphan because the phone shard never painted it. */
  const painted = new Set(union("painted"));
  const orphanPin = new Set((readRows().meta || {}).orphans || []);
  const orphans = controls.filter((k) => !painted.has(k));
  const healed = Array.from(orphanPin).filter((k) => painted.has(k)).sort();
  const newOrphans = orphans.filter((k) => !orphanPin.has(k));
  const failures = sum("failures") + newOrphans.length +
    shards.filter((s) => !s.data).length;
  const rows = sum("rows");
  const driven = sum("driven");
  const expect = sum("expect");
  const effect = sum("effect");
  const noop = sum("noop");
  const disabled = sum("disabled");
  const none = sum("none");
  const unpainted = sum("unpainted");
  const longest = data.reduce((a, d) => Math.max(a, d.elapsed || 0), 0);

  console.log("");
  for (const s of shards) {
    const d = s.data || {};
    console.log("shard " + s.index + "/" + N + ": " + (d.rows || 0) + " rows (" +
      (d.surfaces || []).join(",") + ") in " + fmt(d.elapsed || 0) +
      ", " + (d.failures || 0) + " failure(s)" +
      (s.signal ? " [" + s.signal + "]" : "") +
      (s.code === 0 ? "" : " exit " + s.code));
  }
  for (const key of orphans) {
    if (orphanPin.has(key)) console.log("G6 orphan control: " + key);
    else console.log("FAIL G6 new orphan: " + key);
  }
  if (healed.length) console.log("note G6 orphan healed: " + healed.join(", "));

  /* A row whose control does not paint in its state is counted separately, not
   * as covered: it proved nothing, and calling it covered would inflate the
   * number past the rows that exist. */
  const covered = expect + effect + noop + disabled;
  const pct = rows ? Math.round((100 * covered) / rows) : 100;
  const effectLine = "effect " + pct + "% (" + covered + "/" + rows +
    " rows: " + expect + " declared expect, " + effect + " observed effect, " +
    noop + " noop, " + disabled + " disabled) | " + unpainted +
    " row(s) unpainted with no other claim";
  const slowest = "slowest shard " + fmt(longest) + ", wall " +
    fmt(Math.round((Date.now() - started) / 1000));

  if (failures === 0 && unclassified.length === 0 && stale.length === 0) {
    console.log("ok   " + controls.length + " controls: " + driven +
      " rows, 0 unclassified, 0 stale, " + orphans.length + " orphan(s), " +
      effectLine + " | " + slowest);
  } else {
    console.log("FAIL " + controls.length + " controls: " + driven +
      " rows driven of " + rows + ", " + unclassified.length + " unclassified, " +
      stale.length + " stale, " + orphans.length + " orphan(s), " +
      newOrphans.length + " new orphan(s), " + failures + " failure(s), " +
      effectLine + " | " + slowest);
  }
  process.exit(failures ? 1 : 0);
})();
