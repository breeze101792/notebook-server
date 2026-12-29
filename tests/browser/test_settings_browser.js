/* Real-browser regression guard for the Settings modal scroll/shift defect.
 *
 * Two phases run against separate disposable servers:
 *
 *   auth-off  -- auth disabled; every public settings control is scanned.
 *   admin     -- auth enabled with a known admin password; login through the
 *                real overlay, then every admin-gated control (Security
 *                passwords/tokens, AI providers, workspace Remove, ...) is
 *                scanned too.
 *
 * In each phase every focusable control under #settings-overlay is
 * enumerated from the live DOM (not a hardcoded list, so new settings are
 * covered automatically). Each control is focused, typed into, or clicked
 * the way a user does, then the modal invariant is asserted:
 *
 *   - #settings-overlay stays open
 *   - #settings-overlay .settings-modal scrollTop stays 0
 *   - .settings-header stays inside the modal's current box
 *   - no new pageerror fires
 *
 * The defect this guards: chip labels lacked a positioned ancestor, so
 * focusing a chip's hidden absolute radio scrolled the overflow:hidden
 * modal and pushed the header off-screen. The invariant catches any
 * control that reintroduces it.
 *
 * The auth-off phase also drives the flat site-icon picker (site-icon.md
 * AC7/AC9/AC17): arrow keys move to the next radio in DOM order
 * (rocket -> flask), picking Flask applies it to the brand and favicon,
 * siteIcon persists to config.json, and a reload paints Flask again.
 *
 * Each server uses a fresh temp notebook/config; nothing is mocked and the
 * live server on :5000 is never touched.
 *
 * Run:  node tests/browser/test_settings_browser.js
 * Env:  PORT (default 5091; admin phase uses the next free port),
 *       CHROMIUM_PATH override the browser binary.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const net = require("net");
const { spawn, spawnSync } = require("child_process");
const playwright = require("playwright");

const PROJ = path.resolve(__dirname, "..", "..");
const PY = path.join(PROJ, ".venv_" + os.hostname(), "bin", "python");
const PORT = Number(process.env.PORT || 5091);
const BASE = "http://127.0.0.1:" + PORT;
const { findChromium } = require("./chromium");
const CHROMIUM_PATH = process.env.CHROMIUM_PATH || findChromium();
const VIEW = { width: 1280, height: 800 };
const ADMIN_PASSWORD = "settings-test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nb-settings-"));
const DATA = path.join(tmp, "notebook");
const CONFIG = path.join(tmp, "config");
fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(CONFIG, { recursive: true });
fs.writeFileSync(path.join(CONFIG, "config.json"), "{}");
fs.writeFileSync(path.join(DATA, "Welcome.md"), "# Welcome\n\nRoot note.\n");

let passed = 0;
let failed = 0;
let skipped = 0;
let phase = "auth-off";
const rows = [];
const deferred = [];

function check(name, cond, detail) {
  if (cond) { passed++; console.log("  ok   " + name); }
  else { failed++; console.log("  FAIL " + name + (detail ? "  [" + detail + "]" : "")); }
}

// One settings item: printed immediately and collected for the coverage table.
function item(section, control, interaction, ok, detail) {
  rows.push({ phase, section, control, interaction, ok, detail: detail || "" });
  if (ok) { passed++; console.log("  ok   " + section + " | " + control + " | " + interaction); }
  else {
    failed++;
    console.log("  FAIL " + section + " | " + control + " | " + interaction +
      (detail ? "  [" + detail + "]" : ""));
  }
  return ok;
}

// An item that was scanned but could not be driven (hidden/disabled).
function skip(section, control, reason, key) {
  rows.push({ phase, section, control, interaction: "SKIPPED", ok: true, skip: true,
    detail: reason, key });
  skipped++;
  deferred.push({ phase, section, control, reason });
  console.log("  skip " + section + " | " + control + "  [" + reason + "]");
}

// A previously skipped control became reachable (a reveal made it visible);
// drop the stale SKIP row before recording the real interaction.
function resolveSkip(key) {
  if (!key) return;
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (r.phase === phase && r.skip && r.key === key) {
      rows.splice(i, 1);
      skipped--;
      const idx = deferred.findIndex((d) =>
        d.phase === r.phase && d.section === r.section && d.control === r.control &&
        d.reason === r.detail);
      if (idx >= 0) deferred.splice(idx, 1);
    }
  }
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

async function waitForServer(base) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(base + "/api/auth");
      if (r.ok || r.status === 401) return;
    } catch (_) {}
    await sleep(250);
  }
  throw new Error("server did not start: " + base);
}

function findFreePort(start) {
  return new Promise((resolve, reject) => {
    const tryPort = (p) => {
      const srv = net.createServer();
      srv.once("error", () => tryPort(p + 1));
      srv.once("listening", () => srv.close(() => resolve(p)));
      srv.listen(p, "127.0.0.1");
    };
    try { tryPort(start); } catch (e) { reject(e); }
  });
}

// The modal can legitimately change size (width/height chips), so the
// header is always compared with the CURRENT modal rect, never a cached one.
async function measure(page) {
  return page.evaluate(() => {
    const overlay = document.getElementById("settings-overlay");
    const modal = overlay && overlay.querySelector(".settings-modal");
    if (!modal) return { exists: false, open: false };
    const header = modal.querySelector(".settings-header");
    const mr = modal.getBoundingClientRect();
    const hr = header ? header.getBoundingClientRect() : null;
    const active = document.activeElement;
    return {
      exists: true,
      open: !overlay.hidden,
      scrollTop: modal.scrollTop,
      scrollLeft: modal.scrollLeft,
      modalTop: mr.top,
      modalBottom: mr.bottom,
      modalWidth: mr.width,
      modalHeight: mr.height,
      headerTop: hr ? hr.top : null,
      headerBottom: hr ? hr.bottom : null,
      activeTag: active ? active.tagName : "",
      activeId: active ? (active.id || "") : "",
      workspaceDialogOpen: !document.getElementById("workspace-dialog").hidden,
    };
  });
}

function invariantOk(m, errorsBefore, pageErrors) {
  if (!m.exists || !m.open) return false;
  if (m.scrollTop !== 0) return false;
  if (m.headerTop === null) return false;
  // Header must sit inside the modal box (0.5px tolerance for rounding).
  if (m.headerTop < m.modalTop - 0.5) return false;
  if (m.headerTop >= m.modalBottom) return false;
  if (m.headerBottom > m.modalBottom + 0.5) return false;
  if (pageErrors.length !== errorsBefore) return false;
  return true;
}

async function assertInPlace(page, pageErrors, section, control, interaction, errorsBefore) {
  const before = errorsBefore === undefined ? pageErrors.length : errorsBefore;
  await sleep(80);
  const m = await measure(page);
  const ok = invariantOk(m, before, pageErrors);
  let detail = "";
  if (!ok) {
    detail = JSON.stringify({
      scrollTop: m.scrollTop, modalTop: Math.round(m.modalTop || 0),
      modalBottom: Math.round(m.modalBottom || 0),
      headerTop: Math.round(m.headerTop || 0), open: m.open,
      errors: pageErrors.slice(before),
    });
  }
  return item(section, control, interaction, ok, detail);
}

// Enumerate every control inside the visible settings section and tag it
// with a probe attribute so the interaction can address it unambiguously.
async function enumerateSection(page, section) {
  return page.evaluate((section) => {
    const sec = document.querySelector(
      '.settings-section[data-section="' + section + '"]');
    if (!sec) return [];
    sec.querySelectorAll("[data-nb-probe]").forEach((el) => {
      el.removeAttribute("data-nb-probe");
      el.removeAttribute("data-nb-label-probe");
    });
    const sels = 'input, select, textarea, button, [tabindex]:not([tabindex="-1"])';
    const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
    const out = [];
    let idx = 0;
    for (const el of sec.querySelectorAll(sels)) {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const visible = r.width > 0 && r.height > 0 && !el.hidden &&
        cs.display !== "none" && cs.visibility !== "hidden";
      const probe = section + "-" + (idx++);
      el.setAttribute("data-nb-probe", probe);
      const lab = el.closest("label");
      if (lab) lab.setAttribute("data-nb-label-probe", probe);
      let labelText = lab ? clean(lab.textContent) : "";
      if (!labelText && el.id) {
        const forLab = sec.querySelector('label[for="' + el.id + '"]');
        if (forLab) labelText = clean(forLab.textContent);
      }
      if (!labelText) labelText = clean(el.getAttribute("aria-label"));
      const row = el.closest(".sidebar-order-row");
      const sc = el.closest(".shortcut-row");
      const ws = el.closest(".ws-row");
      const aiRow = el.closest(".settings-ai-row");
      const tokRow = el.closest(".settings-token-row");
      const tag = el.tagName.toLowerCase();
      const type = (el.type || "").toLowerCase();
      const cls = typeof el.className === "string" ? el.className : "";
      let key;
      let desc;
      if (type === "radio") {
        key = "radio:" + el.name + ":" + el.value;
        desc = 'radio[name="' + el.name + '"][value="' + el.value + '"]' +
          (labelText ? ' "' + labelText + '"' : "");
      } else if (type === "checkbox") {
        key = "check:" + (el.id || labelText || probe);
        desc = "checkbox #" + (el.id || "?") +
          (labelText ? ' "' + labelText + '"' : "");
      } else if (tag === "input" || tag === "textarea" || tag === "select") {
        key = tag + ":" + (el.id || el.name || type || probe);
        desc = tag + (tag === "input" && type ? "[type=" + type + "]" : "") +
          " #" + (el.id || el.name || "?") +
          (labelText ? ' "' + labelText + '"' : "");
      } else if (tag === "button") {
        if (row) {
          const kind = cls.indexOf("sidebar-order-toggle") >= 0
            ? "toggle" : "side:" + (el.dataset.side || "?");
          key = "sidebar:" + row.dataset.view + ":" + kind;
          desc = 'button "' + clean(el.textContent) + '" (' +
            row.dataset.view + " " + kind + ")";
        } else if (sc) {
          const kind = cls.indexOf("shortcut-reset") >= 0 ? "reset" : "change";
          key = "shortcut:" + sc.dataset.action + ":" + kind;
          desc = 'button "' + clean(el.textContent) + '" (' +
            (sc.dataset.action || "?") + " " + kind + ")";
        } else if (ws) {
          let kind = "main";
          if (cls.indexOf("ws-btn--danger") >= 0) kind = "remove";
          else if (cls.indexOf("ws-btn") >= 0) kind = "rename";
          key = "ws:" + ws.dataset.wsId + ":" + kind;
          desc = 'button "' + clean(el.textContent).slice(0, 40) + '" (workspace ' +
            kind + " " + (ws.dataset.wsId || "?") + ")";
        } else if (aiRow) {
          let kind = "test";
          if (cls.indexOf("settings-ai-edit") >= 0) kind = "edit";
          else if (cls.indexOf("settings-ai-remove") >= 0) kind = "remove";
          else if (cls.indexOf("settings-ai-default") >= 0) kind = "default";
          key = "ai:" + (aiRow.dataset.name || "?") + ":" + kind;
          desc = 'button "' + clean(el.textContent) + '" (provider ' +
            (aiRow.dataset.name || "?") + " " + kind + ")";
        } else if (tokRow) {
          key = "token:" + (tokRow.dataset.name || "?") + ":revoke";
          desc = 'button "' + clean(el.textContent) + '" (token ' +
            (tokRow.dataset.name || "?") + ")";
        } else {
          const text = clean(el.textContent).slice(0, 40);
          key = "button:" + (el.id || cls || "?") +
            (el.id ? "" : ":" + text);
          desc = "button #" + (el.id || "?") + ' "' + text + '"';
        }
      } else {
        key = tag + ":" + (el.id || probe);
        desc = tag + " #" + (el.id || "?");
      }
      out.push({
        probe, key, desc, tag, type, cls, visible,
        disabled: !!el.disabled,
        id: el.id || "", name: el.name || "", value: el.value || "",
        text: clean(el.textContent), labelText,
        view: row ? row.dataset.view || "" : "",
        action: sc ? sc.dataset.action || "" : "",
        wsId: ws ? ws.dataset.wsId || "" : "",
        aiName: aiRow ? aiRow.dataset.name || "" : "",
        tokName: tokRow ? tokRow.dataset.name || "" : "",
        add: el.id === "settings-workspace-add",
      });
    }
    return out;
  }, section);
}

// Decide the interaction per control. Chip radios are clicked through their
// visible label (the user gesture that exposed the defect). Plain text,
// number and select fields are focus-only. Buttons default to focus-only
// unless they are known safe to click; that keeps future destructive
// buttons from reloading the page while still scanning them. Destructive
// admin actions that reload the page stay focus-only.
function classify(c, admin) {
  if (!c.visible) return "skip:hidden";
  if (c.disabled) return "skip:disabled";
  if (c.type === "radio") return "click:label";
  if (c.type === "checkbox") return "click";
  if (c.id === "settings-watch-toggle") return "focus";
  if (c.id === "settings-workspace-add" || c.add) return "click:dialog";
  if (c.wsId && c.cls.indexOf("ws-btn--danger") >= 0) {
    return admin ? "click:confirm" : "focus";
  }
  if (c.wsId && c.cls.indexOf("ws-btn") >= 0) return "click:dialog";
  if (c.wsId) return "focus";
  if (c.cls.indexOf("shortcut-change") >= 0) return "focus";
  if (c.cls.indexOf("shortcut-reset") >= 0) return "click";
  if (c.cls.indexOf("sidebar-order") >= 0) return "click";
  if (c.id === "settings-vimrc-save" ||
      c.id === "settings-spellcheck-words-save" ||
      c.id === "settings-shortcuts-reset-all") return "click";
  if (!admin) return "focus";
  // --- admin-only interactions ---
  if (c.id === "settings-auth-admin-remove-btn") return "click";      // reveals form
  if (c.id === "settings-tokens-create") return "click";              // no reload
  if (c.id === "settings-ai-add") return "click";                     // no reload
  if (c.cls.indexOf("settings-token-revoke") >= 0) return "click:confirm";
  // Everything else (admin change Save, Disable auth, viewer Save/Remove,
  // AI Test/Edit/Remove/Make default, prompt Save, SearXNG Save) is
  // focus-only: either reloads the page or does network work.
  return "focus";
}

function whySkipped(c) {
  if (!c.visible) {
    if (c.cls.indexOf("shortcut-reset") >= 0) {
      return "hidden: Reset only shows when the binding differs from its default";
    }
    if (c.id === "settings-auth-admin-new" || c.id === "settings-auth-admin-confirm" ||
        c.id === "settings-auth-admin-save") {
      return "hidden: the admin Set form is replaced by the Change form once an admin password exists";
    }
    if (c.id === "settings-auth-viewer-remove") {
      return "hidden until a viewer password is saved (that Save reloads the page)";
    }
    return "not visible (zero rect/hidden/display:none)";
  }
  if (c.disabled) return "disabled (cannot receive focus)";
  return "";
}

// Values typed into admin-only fields so their dependent Save/confirm
// buttons become enabled and can be focused/clicked for real.
const ADMIN_FILL = {
  "settings-auth-admin-current": ADMIN_PASSWORD,
  "settings-auth-admin-new2": "settings-test-2",
  "settings-auth-admin-confirm2": "settings-test-2",
  "settings-auth-admin-remove-current": ADMIN_PASSWORD,
  "settings-auth-viewer-pw": "settings-test-viewer",
  "settings-auth-viewer-confirm": "settings-test-viewer",
  "settings-tokens-name": "settings-test-token",
  "settings-ai-custom-prompt": "Seed prompt, updated by the settings test.",
  "settings-ai-searxng": "https://search2.example.com",
};

async function settleSection(page, tab) {
  if (tab === "shortcuts") {
    await waitFor(() => page.evaluate(() =>
      document.querySelectorAll("#settings-shortcuts-list .shortcut-row").length > 0), 5000);
  }
  if (tab === "appearance") {
    await waitFor(() => page.evaluate(() =>
      document.querySelectorAll("#settings-sidebar-order .sidebar-order-row").length > 0), 5000);
  }
  if (tab === "workspaces") {
    await waitFor(() => page.evaluate(() =>
      document.querySelectorAll("#settings-workspace-list .ws-row").length > 0), 5000);
  }
  if (tab === "security") {
    await waitFor(() => page.evaluate(() =>
      (document.getElementById("settings-auth-admin-status-value") || {}).textContent
        !== ""), 5000);
  }
  if (tab === "ai") {
    await waitFor(() => page.evaluate(() =>
      /\d/.test((document.getElementById("settings-ai-count") || {}).textContent || "")), 5000);
  }
  // Generic quiescence: wait for the section subtree to stop changing.
  let last = -1;
  for (let i = 0; i < 20; i++) {
    const cur = await page.evaluate((t) => {
      const sec = document.querySelector('.settings-section[data-section="' + t + '"]');
      return sec ? sec.innerHTML.length : -1;
    }, tab);
    if (cur === last) break;
    last = cur;
    await sleep(120);
  }
}

async function interact(page, pageErrors, tab, c, action, opts) {
  const inputSel = '[data-nb-probe="' + c.probe + '"]';
  resolveSkip(c.key);

  if (action === "focus") {
    let errorsBefore = pageErrors.length;
    const fill = opts.admin && ADMIN_FILL[c.id];
    if (fill) {
      await page.locator(inputSel).fill(fill);
      const ok = await assertInPlace(page, pageErrors, tab, c.desc,
        "focus + type", errorsBefore);
      return ok;
    }
    await page.locator(inputSel).evaluate((el) => el.focus());
    const ok = await assertInPlace(page, pageErrors, tab, c.desc, "focus", errorsBefore);
    await page.locator(inputSel).evaluate((el) => el.blur());
    return ok;
  }

  if (action === "click:label") {
    const labelSel = '[data-nb-label-probe="' + c.probe + '"]';
    const errorsBefore = pageErrors.length;
    await page.locator(labelSel).click({ timeout: 5000 });
    return assertInPlace(page, pageErrors, tab, c.desc, "click label", errorsBefore);
  }

  if (action === "click") {
    const restore = ["settings-hide-topbar", "settings-hide-tabbar",
      "settings-autosave-toggle", "settings-auto-exit-toggle"];
    const keep = restore.indexOf(c.id) >= 0;
    const before = keep ? await page.locator(inputSel).isChecked() : null;
    let errorsBefore = pageErrors.length;
    await page.locator(inputSel).click({ timeout: 5000 });
    let ok = await assertInPlace(page, pageErrors, tab, c.desc, "click", errorsBefore);
    // Restore layout-affecting toggles so later controls see the normal
    // shell (and the autosave/idle delay fields stay enabled).
    if (ok && keep) {
      const now = await page.locator(inputSel).isChecked();
      if (now !== before) {
        errorsBefore = pageErrors.length;
        await page.locator(inputSel).click({ timeout: 5000 });
        ok = (await assertInPlace(page, pageErrors, tab, c.desc,
          "click (restore)", errorsBefore)) && ok;
      }
    }
    // A sidebar toggle flips Hide <-> Unhide. Exercise both directions so
    // the Unhide path is covered too.
    if (ok && c.cls.indexOf("sidebar-order-toggle") >= 0) {
      const toggle = page.locator('#settings-sidebar-order .sidebar-order-row[data-view="' +
        c.view + '"] .sidebar-order-toggle');
      if ((await toggle.textContent()).trim() === "Unhide") {
        errorsBefore = pageErrors.length;
        await toggle.click({ timeout: 5000 });
        ok = (await assertInPlace(page, pageErrors, tab, c.desc,
          "click (Unhide)", errorsBefore)) && ok;
      }
    }
    return ok;
  }

  if (action === "click:confirm") {
    const dialogsBefore = opts.state.dialogs;
    const errorsBefore = pageErrors.length;
    await page.locator(inputSel).click({ timeout: 5000 });
    const seen = await waitFor(() => opts.state.dialogs > dialogsBefore, 3000);
    const ok = await assertInPlace(page, pageErrors, tab, c.desc,
      "click + confirm dismissed", errorsBefore);
    const confirmOk = item(tab, c.desc, "confirm dialog shown and dismissed", seen, "");
    return ok && confirmOk;
  }

  if (action === "click:dialog") {
    let errorsBefore = pageErrors.length;
    await page.locator(inputSel).click({ timeout: 5000 });
    const opened = await waitFor(() => page.evaluate(() =>
      !document.getElementById("workspace-dialog").hidden), 4000);
    const okOpen = await assertInPlace(page, pageErrors, tab, c.desc,
      "click + secondary dialog open", errorsBefore);
    const dialogOk = item(tab, c.desc, "secondary dialog opens", opened, "");
    errorsBefore = pageErrors.length;
    await page.keyboard.press("Escape");
    const closed = await waitFor(() => page.evaluate(() =>
      document.getElementById("workspace-dialog").hidden), 4000);
    const okClosed = await assertInPlace(page, pageErrors, tab, c.desc,
      "Escape closes dialog, Settings stays", errorsBefore);
    const settingsOpen2 = await page.evaluate(() =>
      !document.getElementById("settings-overlay").hidden);
    const stayOk = item(tab, c.desc, "Escape leaves Settings open", closed && settingsOpen2, "");
    return okOpen && dialogOk && okClosed && stayOk;
  }

  throw new Error("unknown action " + action);
}

// Make every shortcut non-default so all ten Reset buttons are visible.
async function seedShortcutOverrides(page) {
  await page.evaluate(() => {
    const acts = NB.shortcuts.getActionOrder();
    acts.forEach((action, i) => {
      NB.shortcuts.setBinding(action, "Mod+Alt+Shift+" + (i + 1));
    });
  });
}

// The shared scan: open Settings, walk every tab, drive every control,
// assert the invariant after each interaction, then leave the modal open.
async function scanAllTabs(page, pageErrors, opts) {
  const settingsOpen = () => page.evaluate(() =>
    !document.getElementById("settings-overlay").hidden);

  console.log("\n== " + phase + ": settings control scan ==");
  await page.click("#activity-settings-btn");
  check(phase + ": settings modal opens", await waitFor(settingsOpen, 5000));
  check(phase + ": settings modal starts at scrollTop 0",
    (await measure(page)).scrollTop === 0);

  await seedShortcutOverrides(page);
  await page.keyboard.press("Escape");
  check(phase + ": settings closes before the reopen step",
    await waitFor(async () => !(await settingsOpen()), 3000));
  await page.click("#activity-settings-btn");
  check(phase + ": settings reopens after a chip-state change",
    await waitFor(settingsOpen, 5000));
  const reopened = await measure(page);
  check(phase + ": reopened modal is at scrollTop 0 and header in place",
    invariantOk(reopened, pageErrors.length, pageErrors), JSON.stringify(reopened));

  // Frame controls live outside the tab sections; scan their focus too.
  for (const [sel, label] of [["#settings-close", "header Close"],
    ["#settings-close-btn", "footer Close"]]) {
    const errorsBefore = pageErrors.length;
    await page.locator(sel).focus();
    await assertInPlace(page, pageErrors, "frame", label + " button", "focus", errorsBefore);
    await page.locator(sel).evaluate((el) => el.blur());
  }

  const tabs = await page.evaluate(() =>
    Array.from(document.querySelectorAll(".settings-nav-item[data-tab]"))
      .map((b) => b.dataset.tab));
  check(phase + ": settings nav exposes at least the known tabs",
    ["general", "appearance", "shortcuts", "security", "ai", "about"]
      .every((t) => tabs.indexOf(t) >= 0), tabs.join(","));
  if (opts.admin) {
    check(phase + ": admin session exposes the Workspaces tab",
      tabs.indexOf("workspaces") >= 0, tabs.join(","));
  }

  for (const tab of tabs) {
    const navErrors = pageErrors.length;
    await page.click('.settings-nav-item[data-tab="' + tab + '"]');
    await waitFor(() => page.evaluate((t) => {
      const sec = document.querySelector('.settings-section[data-section="' + t + '"]');
      return !!sec && !sec.hidden &&
        document.querySelectorAll(".settings-section[data-section]:not([hidden])").length === 1;
    }, tab), 5000);
    await settleSection(page, tab);
    await assertInPlace(page, pageErrors, tab, 'nav tab "' + tab + '"', "click", navErrors);

    // Admin AI: open the edit form first so the Cancel/Save-as reveal is
    // visible to the generic scan, then Add ("Save changes") commits it.
    if (opts.admin && tab === "ai") {
      const edit = page.locator(".settings-ai-row .settings-ai-edit").first();
      if (await edit.count()) {
        const errorsBefore = pageErrors.length;
        await edit.click({ timeout: 5000 });
        const okReveal = await assertInPlace(page, pageErrors, tab,
          'provider "Edit"', "click", errorsBefore);
        const revealed = await page.evaluate(() => {
          const c = document.getElementById("settings-ai-cancel");
          const s = document.getElementById("settings-ai-saveas");
          return !!c && !c.hidden && !!s && !s.hidden;
        });
        const revOk = item(tab, 'provider "Edit"',
          "reveals Cancel + Save as new", revealed, "");
        if (!okReveal || !revOk) check(phase + ": AI edit reveal works", false);
        await settleSection(page, tab);
      }
    }

    const visited = new Set();
    const reported = new Set();
    let steps = 0;
    while (steps++ < 400) {
      const list = await enumerateSection(page, tab);
      const c = list.find((x) => {
        if (visited.has(x.key)) return false;
        const sig = x.key + "|" + (x.visible ? (x.disabled ? "disabled" : "") : "hidden");
        if ((!x.visible || x.disabled) && reported.has(sig)) return false;
        return true;
      });
      if (!c) break;
      if (!c.visible || c.disabled) {
        reported.add(c.key + "|" + (c.visible ? "disabled" : "hidden"));
        skip(tab, c.desc, whySkipped(c), c.key);
        continue;
      }
      visited.add(c.key);
      const action = classify(c, opts.admin);
      await interact(page, pageErrors, tab, c, action, opts);
      // Interactions that rebuild a list need a beat before re-enumerating.
      if (action === "click" || action === "click:confirm" ||
          action === "click:dialog") await sleep(120);
    }
    if (steps >= 400) {
      check(tab + ": control scan terminates", false, "possible re-render loop");
    }

    if (opts.admin && tab === "security") {
      const state = await page.evaluate(() => ({
        change: !document.getElementById("settings-auth-admin-change").hidden,
        remove: !document.getElementById("settings-auth-admin-remove").hidden,
        viewer: !document.getElementById("settings-auth-viewer-row").hidden,
        tokens: document.querySelectorAll("#settings-tokens-list .settings-token-row").length,
      }));
      item(tab, "admin Change form", "visible", state.change, "");
      item(tab, '"Remove admin password"', "revealed the remove form", state.remove, "");
      item(tab, "viewer password toggle", "revealed the viewer fields", state.viewer, "");
      item(tab, "API token list", "row rendered after Create token", state.tokens > 0,
        "rows=" + state.tokens);
    }

    if (opts.admin && tab === "ai") {
      // Literal "Add provider" flow (the generic pass clicked "Save changes"
      // while the edit form was open).
      resolveSkip("button:settings-ai-add");
      const countBefore = await page.evaluate(() =>
        document.querySelectorAll(".settings-ai-row").length);
      await page.fill("#settings-ai-name", "settings-added");
      await page.fill("#settings-ai-url", "http://127.0.0.1:9/v1");
      await page.fill("#settings-ai-model", "m-added");
      const addEnabled = await page.evaluate(() =>
        !document.getElementById("settings-ai-add").disabled);
      const errorsBefore = pageErrors.length;
      await page.click("#settings-ai-add");
      const grew = await waitFor(() => page.evaluate((n) =>
        document.querySelectorAll(".settings-ai-row").length > n, countBefore), 6000);
      const okAdd = await assertInPlace(page, pageErrors, tab,
        'AI "Add provider"', "click", errorsBefore);
      item(tab, 'AI "Add provider"', "new provider row appears", addEnabled && grew,
        "enabled=" + addEnabled + " grew=" + grew);

      // Provider row "Make default" is now reachable on a non-default row.
      const makeDefault = page.locator(".settings-ai-default").first();
      if (await makeDefault.count()) {
        const before = pageErrors.length;
        await makeDefault.click({ timeout: 5000 });
        await assertInPlace(page, pageErrors, tab, 'provider "Make default"', "click", before);
      }
    }
  }

  // Final check: Esc still closes Settings after scanning every control,
  // and a fresh open is still in place (the defect persisted across open).
  await page.keyboard.press("Escape");
  check(phase + ": settings closes with Escape after the full scan",
    await waitFor(async () => !(await settingsOpen()), 3000));
  await page.click("#activity-settings-btn");
  await waitFor(settingsOpen, 5000);
  await settleSection(page, "general");
  const finalState = await measure(page);
  check(phase + ": settings reopens clean after the full scan",
    invariantOk(finalState, pageErrors.length, pageErrors), JSON.stringify(finalState));

  check(phase + ": no pageerror during the whole settings scan",
    pageErrors.length === 0, pageErrors.join(" | "));
}

// The flat site-icon picker (site-icon.md AC7, AC9, AC17): arrow keys move
// to the next radio in DOM order, picking a tile applies to brand + tab,
// persists to config, and survives a reload.
async function verifySiteIconPicker(page, pageErrors) {
  console.log("\n== " + phase + ": flat site-icon picker ==");
  const errorsBefore = pageErrors.length;
  const open = await page.evaluate(() =>
    !document.getElementById("settings-overlay").hidden);
  if (!open) {
    await page.click("#activity-settings-btn");
    await waitFor(async () => page.evaluate(() =>
      !document.getElementById("settings-overlay").hidden), 5000);
  }
  await page.click('.settings-nav-item[data-tab="general"]');
  await waitFor(() => page.evaluate(() => {
    const sec = document.querySelector('.settings-section[data-section="general"]');
    return !!sec && !sec.hidden;
  }), 5000);
  await settleSection(page, "general");

  const picker = await page.evaluate(() => {
    const row = document.getElementById("settings-site-icon-row");
    const group = row.querySelector(".site-icon-options[role=radiogroup]");
    const radios = Array.from(row.querySelectorAll('input[name="siteIcon"]'));
    return {
      groupPresent: !!group,
      count: radios.length,
      nested: group
        ? radios.every((r) => r.closest(".site-icon-options") === group)
        : false,
      chrome: row.querySelectorAll("fieldset, legend").length,
      missingLabels: radios.filter((r) =>
        !r.getAttribute("value") ||
        !(r.getAttribute("aria-label") || "").trim()).length,
    };
  });
  check(phase + ": site icon picker is 26 flat radios in one radiogroup",
    picker.groupPresent && picker.count === 26 && picker.nested &&
    picker.chrome === 0 && picker.missingLabels === 0,
    JSON.stringify(picker));

  // Focus Rocket and arrow right: native radio grouping by name moves to
  // the next radio in DOM order (flask).
  await page.evaluate(() => {
    const rocket = document.querySelector('input[name="siteIcon"][value="rocket"]');
    if (rocket) rocket.focus();
  });
  await page.keyboard.press("ArrowRight");
  const arrowed = await page.evaluate(() => {
    const active = document.activeElement;
    const checked = document.querySelector('input[name="siteIcon"]:checked');
    return {
      active: active && active.value ? active.value : "",
      checked: checked ? checked.value : "",
    };
  });
  check(phase + ": ArrowRight moves to the next DOM radio (rocket -> flask)",
    arrowed.active === "flask" && arrowed.checked === "flask",
    JSON.stringify(arrowed));

  // ArrowRight selected Flask without a click. Go back to Notebook by click,
  // then click Flask so the click-to-select path itself is exercised.
  const clickTile = (value) => page.locator(
    "#settings-site-icon-row label.site-icon-tile").filter({
      has: page.locator(`input[value="${value}"]`),
    }).click({ timeout: 5000 });
  await clickTile("notebook");
  await sleep(120);
  const reset = await page.evaluate(() => {
    const checked = document.querySelector('input[name="siteIcon"]:checked');
    return {
      cfg: window.NB.app.getCfg().siteIcon,
      checked: checked ? checked.value : "",
    };
  });
  check(phase + ": clicking Notebook selects it after the arrow move",
    reset.cfg === "notebook" && reset.checked === "notebook",
    JSON.stringify(reset));
  await clickTile("flask");
  await sleep(120);
  const applied = await page.evaluate(() => {
    const brandIcon = document.querySelector("#brand .brand-icon");
    const favicon = document.getElementById("site-favicon");
    return {
      brand: brandIcon ? brandIcon.getAttribute("src") : null,
      favicon: favicon ? favicon.getAttribute("href") : null,
      png: !!document.getElementById("site-favicon-png"),
      cfg: window.NB.app.getCfg().siteIcon,
      checked: (document.querySelector('input[name="siteIcon"]:checked') || {}).value || "",
    };
  });
  check(phase + ": picking Flask applies to brand + favicon",
    applied.brand === "/static/icons/site/flask.svg" &&
    applied.favicon === "/static/icons/site/flask.svg" &&
    applied.png === true && applied.cfg === "flask" &&
    applied.checked === "flask",
    JSON.stringify(applied));

  // The 250 ms debounced whole-blob write persists siteIcon.
  const configPath = path.join(CONFIG, "config.json");
  const persisted = await waitFor(() => {
    try {
      const c = JSON.parse(fs.readFileSync(configPath, "utf8"));
      return c.siteIcon === "flask";
    } catch (_) { return false; }
  }, 5000, 80);
  check(phase + ": siteIcon=flask persisted to config.json", persisted,
    persisted ? "" : fs.readFileSync(configPath, "utf8"));

  // Reload: the server paints Flask first and boot keeps it.
  await page.reload({ waitUntil: "domcontentloaded" });
  const booted = await waitFor(() => page.evaluate(() =>
    window.NB && NB.app && NB.tabs &&
    document.querySelectorAll("#file-tree .tree-row").length > 0), 20000, 120);
  const reloaded = await page.evaluate(() => {
    const brandIcon = document.querySelector("#brand .brand-icon");
    const favicon = document.getElementById("site-favicon");
    return {
      dataSiteIcon: document.documentElement.dataset.siteIcon || "",
      brand: brandIcon ? brandIcon.getAttribute("src") : null,
      favicon: favicon ? favicon.getAttribute("href") : null,
      cfg: window.NB.app.getCfg().siteIcon,
      png: !!document.getElementById("site-favicon-png"),
    };
  });
  check(phase + ": reload keeps Flask in first paint and boot config",
    booted && reloaded.dataSiteIcon === "flask" &&
    reloaded.brand === "/static/icons/site/flask.svg" &&
    reloaded.favicon === "/static/icons/site/flask.svg" &&
    reloaded.cfg === "flask" && reloaded.png === true,
    JSON.stringify({ booted, reloaded }));

  check(phase + ": no pageerror during the site icon flow",
    pageErrors.length === errorsBefore,
    pageErrors.slice(errorsBefore).join(" | "));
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

function makeAdminFixture(port) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nb-settings-admin-"));
  const data = path.join(root, "notebook");
  const config = path.join(root, "config");
  const second = path.join(root, "second-workspace");
  fs.mkdirSync(data, { recursive: true });
  fs.mkdirSync(config, { recursive: true });
  fs.mkdirSync(second, { recursive: true });
  fs.writeFileSync(path.join(data, "Welcome.md"), "# Welcome\n\nAdmin fixture.\n");
  fs.writeFileSync(path.join(config, "config.json"), "{}");
  fs.writeFileSync(path.join(second, "Other.md"), "# Other\n\nSecond workspace.\n");

  const hash = spawnSync(PY, ["-c",
    "import bcrypt,sys;print(bcrypt.hashpw(sys.argv[1].encode(), bcrypt.gensalt()).decode())",
    ADMIN_PASSWORD], { encoding: "utf8" });
  if (hash.status !== 0 || !hash.stdout.trim()) {
    throw new Error("bcrypt hash generation failed: " + (hash.stderr || ""));
  }
  fs.writeFileSync(path.join(config, "auth.json"), JSON.stringify({
    secret: require("crypto").randomBytes(32).toString("hex"),
    admin_password_hash: hash.stdout.trim(),
  }, null, 2));
  fs.writeFileSync(path.join(config, "workspaces.json"), JSON.stringify({
    version: 1,
    items: [
      { id: "default", name: "Notebook", path: data },
      { id: "second", name: "Second", path: second },
    ],
  }, null, 2));
  fs.writeFileSync(path.join(config, "ai.json"), JSON.stringify({
    default: "alpha",
    servers: [
      { name: "alpha", base_url: "http://127.0.0.1:9/v1", api_key: "seed-key", model: "m1" },
      { name: "beta", base_url: "http://127.0.0.1:9/v1", model: "m2" },
    ],
    custom_prompt: "Seed prompt.",
    searxng_url: "https://search.example.com",
  }, null, 2));
  return { root, data, config, second, base: "http://127.0.0.1:" + port };
}

async function main() {
  const child = startServer(PORT, DATA, CONFIG);
  const adminPort = await findFreePort(PORT + 1);
  const admin = makeAdminFixture(adminPort);
  const adminChild = startServer(adminPort, admin.data, admin.config);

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
    adminChild.kill("SIGTERM");
    process.exit(2);
  }

  try {
    // ---------------------------------------------------------------
    // Phase 1: auth off (public settings controls).
    // ---------------------------------------------------------------
    phase = "auth-off";
    await waitForServer(BASE);
    const ctx = await browser.newContext({ viewport: VIEW, serviceWorkers: "block" });
    const page = await ctx.newPage();
    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(String((e && e.stack) || e)));
    const state = { dialogs: 0 };
    page.on("dialog", (d) => { state.dialogs++; d.dismiss(); });

    await page.goto(BASE + "/?file=Welcome.md");
    await page.waitForFunction(
      () => window.NB && NB.tabs && NB.settings &&
        document.querySelectorAll("#file-tree .tree-row").length > 0,
      null, { timeout: 20000 });
    await page.waitForSelector("#viewer-content h1", { timeout: 15000 });
    await page.bringToFront();
    await scanAllTabs(page, pageErrors, { admin: false, state });
    await verifySiteIconPicker(page, pageErrors);
    await ctx.close();

    // ---------------------------------------------------------------
    // Phase 2: auth enabled, real admin login (admin-gated controls).
    // ---------------------------------------------------------------
    phase = "admin";
    await waitForServer(admin.base);
    const ctx2 = await browser.newContext({ viewport: VIEW, serviceWorkers: "block" });
    const page2 = await ctx2.newPage();
    const pageErrors2 = [];
    page2.on("pageerror", (e) => pageErrors2.push(String((e && e.stack) || e)));
    const state2 = { dialogs: 0 };
    page2.on("dialog", (d) => { state2.dialogs++; d.dismiss(); });

    await page2.goto(admin.base + "/");
    const loginShown = await waitFor(() => page2.evaluate(() =>
      !document.getElementById("auth-overlay").hidden), 15000);
    check("admin: login overlay appears", loginShown);
    await page2.fill("#auth-password", ADMIN_PASSWORD);
    await page2.click("#auth-submit");
    const booted = await waitFor(() => page2.evaluate(() =>
      window.NB && NB.tabs && NB.settings &&
      document.querySelectorAll("#file-tree .tree-row").length > 0), 20000, 120);
    check("admin: real UI login reloads into the notebook", booted);
    const authStatus = await page2.evaluate(() =>
      fetch("/api/auth", { cache: "no-store" }).then((r) => r.json()));
    check("admin: /api/auth reports role=admin",
      authStatus.enabled === true && authStatus.role === "admin",
      JSON.stringify(authStatus));
    await page2.waitForSelector("#viewer-content h1", { timeout: 15000 });
    await page2.bringToFront();
    await scanAllTabs(page2, pageErrors2, { admin: true, state: state2 });
    await ctx2.close();

    // ---------------------------------------------------------------
    // Report.
    // ---------------------------------------------------------------
    console.log("\nCoverage table (phase | section | control | interaction | result)");
    console.log("----------------------------------------------------------------");
    for (const r of rows) {
      const status = r.skip ? "SKIP" : (r.ok ? "PASS" : "FAIL");
      console.log(status + " | " + r.phase + " | " + r.section + " | " +
        r.control + " | " + r.interaction + (r.detail ? " | " + r.detail : ""));
    }

    for (const ph of ["auth-off", "admin"]) {
      const inPhase = rows.filter((r) => r.phase === ph);
      const bySection = {};
      for (const r of inPhase) {
        bySection[r.section] = bySection[r.section] || { pass: 0, fail: 0, skip: 0 };
        if (r.skip) bySection[r.section].skip++;
        else if (r.ok) bySection[r.section].pass++;
        else bySection[r.section].fail++;
      }
      console.log("\n" + ph + " section summary (pass / fail / skipped)");
      for (const s of Object.keys(bySection)) {
        console.log("  " + s + ": " + bySection[s].pass + " / " +
          bySection[s].fail + " / " + bySection[s].skip);
      }
      const p = inPhase.filter((r) => !r.skip && r.ok).length;
      const f = inPhase.filter((r) => !r.skip && !r.ok).length;
      const s = inPhase.filter((r) => r.skip).length;
      console.log("  totals: " + p + " / " + f + " / " + s + " (" +
        inPhase.length + " items)");
    }

    console.log("\nFocus-only items (no click by design)");
    const focusOnly = rows.filter((r) => r.interaction === "focus" ||
      r.interaction === "focus + type");
    if (!focusOnly.length) console.log("  (none)");
    for (const r of focusOnly) {
      console.log("  " + r.phase + " | " + r.section + " | " + r.control +
        " | " + r.interaction);
    }

    console.log("\nSkipped items and why");
    if (!deferred.length) console.log("  (none)");
    for (const d of deferred) {
      console.log("  " + d.phase + " | " + d.section + " | " + d.control +
        " | " + d.reason);
    }

    console.log("\n" + passed + " passed, " + failed + " failed, " + skipped +
      " skipped (" + rows.length + " settings items in the table)");
  } catch (err) {
    failed++;
    console.error("suite error: " + (err && err.stack ? err.stack : String(err)));
    if (child.log) console.error("--- auth-off server log ---\n" + child.log);
    if (adminChild.log) console.error("--- admin server log ---\n" + adminChild.log);
  } finally {
    try { await browser.close(); } catch (_) {}
    child.kill("SIGTERM");
    adminChild.kill("SIGTERM");
  }
  process.exit(failed ? 1 : 0);
}

main();
