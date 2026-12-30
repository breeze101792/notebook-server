/* spelling-review.js -- the Spelling review edit window: every unique
 * misspelled, replaceable spelling in the active hybrid note, staged as a
 * four-column table (check, word, actions, candidates).
 *
 * Contract: docs/ui/spelling-review.md and
 * docs/architecture/spelling-review.md. The scan and the fresh hit list come
 * from NB.spellcheck; the batch write is NB.hybrid.applySpellingFixes; the
 * shell chrome (header, bar, footer, focus containment, geometry, history) is
 * the shared edit-window chrome. Nothing reaches the note until Apply, and
 * the window turns read-only (stale) when the note or the dictionary changes
 * under it.
 *
 * Loads after spellcheck.js and before the renderers, so every dependency is
 * dereferenced at call time, never at module load. */
(function () {
  "use strict";
  window.NB = window.NB || {};

  const STALE_STATUS =
    "This note changed outside the window. Nothing was applied.";
  const NOT_RESTORED = "The saved state could not be restored";
  const CONTEXT_LIMIT = 3;

  let overlayEl = null;
  let noticeEl = null;
  let tableEl = null;
  let tbodyEl = null;
  let emptyEl = null;
  let checkAllEl = null;
  let statusEl = null;
  let applyBtn = null;
  let cancelBtn = null;
  let closeBtn = null;
  let hist = null;

  // The staged model: rows [{ key, word, count, candidates }], the checked
  // key set, the chosen candidate index per key, and the stale flag.
  let model = null;
  let onCloseCb = null;
  let listenersBound = false;
  let lastCustomKey = null;
  // The Add/Ignore status message survives a rescan (the window's own config
  // save) until an actual model change or a close clears it.
  let statusOverride = null;

  /* --- helpers ------------------------------------------------------ */

  function byId(id) { return document.getElementById(id); }

  function focusEl(node) {
    if (!node || typeof node.focus !== "function") return;
    try { node.focus({ preventScroll: true }); }
    catch (_) { try { node.focus(); } catch (_) {} }
  }

  function scanRows() {
    const list = (NB.spellcheck && NB.spellcheck.misspellings)
      ? NB.spellcheck.misspellings() : [];
    return list.map((item) => {
      const hits = Array.isArray(item.hits) ? item.hits : [];
      const contexts = [];
      for (const hit of hits) {
        if (contexts.length >= CONTEXT_LIMIT) break;
        if (hit && hit.context &&
            typeof hit.context.match === "string") {
          contexts.push(hit.context);
        }
      }
      return {
        key: item.key,
        word: item.word,
        count: item.count,
        candidates: suggest(item.word),
        contexts: contexts,
        more: Math.max(0, item.count - contexts.length),
      };
    });
  }

  function suggest(word) {
    if (!NB.spellcheck || typeof NB.spellcheck.suggest !== "function") return [];
    const out = NB.spellcheck.suggest(word);
    return Array.isArray(out) ? out : [];
  }

  function findRow(key) {
    if (!model) return null;
    for (const row of model.rows) {
      if (row.key === key) return row;
    }
    return null;
  }

  function findRowEl(key) {
    if (!tbodyEl) return null;
    for (const tr of tbodyEl.children) {
      if (tr.getAttribute("data-key") === key) return tr;
    }
    return null;
  }

  function chosenIndexFor(row) {
    const raw = model.choice.has(row.key) ? model.choice.get(row.key) : 0;
    if (!Number.isInteger(raw) || raw < 0 || raw >= row.candidates.length) {
      return 0;
    }
    return raw;
  }

  function customRaw(key) {
    if (!model || !model.custom.has(key)) return "";
    return model.custom.get(key);
  }

  function customValue(row) {
    return customRaw(row.key).trim();
  }

  function foldWord(word) {
    return String(word == null ? "" : word).replace(/\u2019/g, "'");
  }

  function isFixable(row) {
    return !!(row.candidates.length || customValue(row));
  }

  function replacementFor(row) {
    return customValue(row) || row.candidates[chosenIndexFor(row)] || "";
  }

  /* --- status ------------------------------------------------------- */

  function showRaw(text) {
    if (statusEl) statusEl.textContent = text;
  }

  function countsText() {
    if (!model) return "";
    const total = model.rows.length;
    let selected = 0;
    let noSuggestions = 0;
    model.rows.forEach((row) => {
      if (!row.candidates.length) noSuggestions += 1;
      if (isFixable(row) && model.checked.has(row.key)) selected += 1;
    });
    let text = total + (total === 1 ? " word" : " words");
    if (selected > 0) text += " · " + selected + " checked";
    if (noSuggestions > 0) {
      text += " · " + noSuggestions + " with no suggestions";
    }
    return text;
  }

  function showCounts() { showRaw(countsText()); }

  /* --- render ------------------------------------------------------- */

  function buildContexts(row) {
    const wrap = document.createElement("span");
    wrap.className = "spelling-review-contexts";
    row.contexts.forEach((ctx) => {
      const line = document.createElement("span");
      line.className = "spelling-review-context";
      if (ctx.before) line.appendChild(document.createTextNode(ctx.before));
      const mark = document.createElement("mark");
      mark.className = "spelling-review-context-hit";
      mark.textContent = ctx.match;
      line.appendChild(mark);
      if (ctx.after) line.appendChild(document.createTextNode(ctx.after));
      wrap.appendChild(line);
    });
    if (row.more > 0) {
      const more = document.createElement("span");
      more.className = "spelling-review-context-more";
      const sr = document.createElement("span");
      sr.className = "sr-only";
      sr.textContent = row.more +
        (row.more === 1 ? " more occurrence not shown"
          : " more occurrences not shown");
      more.appendChild(sr);
      const visible = document.createElement("span");
      visible.setAttribute("aria-hidden", "true");
      visible.textContent = "+" + row.more + " more";
      more.appendChild(visible);
      wrap.appendChild(more);
    }
    return wrap;
  }

  function buildRow(row) {
    const hasCandidates = row.candidates.length > 0;
    const chosen = hasCandidates ? chosenIndexFor(row) : 0;

    const tr = document.createElement("tr");
    tr.className = "spelling-review-row";
    tr.setAttribute("data-key", row.key);

    const checkCell = document.createElement("td");
    checkCell.className = "spelling-review-col-check";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "spelling-review-check";
    box.setAttribute("data-key", row.key);
    box.setAttribute("data-role", "check");
    box.setAttribute("aria-label", "Select " + row.word);
    box.checked = isFixable(row) && model.checked.has(row.key);
    box.disabled = !isFixable(row) || model.stale;
    checkCell.appendChild(box);
    tr.appendChild(checkCell);

    const wordCell = document.createElement("td");
    wordCell.className = "spelling-review-word-cell";
    const wordEl = document.createElement("span");
    wordEl.className = "spelling-review-word";
    wordEl.textContent = row.word;
    wordCell.appendChild(wordEl);
    const countEl = document.createElement("span");
    countEl.className = "spelling-review-count";
    const sr = document.createElement("span");
    sr.className = "sr-only";
    sr.textContent = row.count + (row.count === 1 ? " occurrence" : " occurrences");
    countEl.appendChild(sr);
    const visibleCount = document.createElement("span");
    visibleCount.setAttribute("aria-hidden", "true");
    visibleCount.textContent = row.count + "×";
    countEl.appendChild(visibleCount);
    wordCell.appendChild(countEl);
    if (row.contexts && row.contexts.length) {
      wordCell.appendChild(buildContexts(row));
    }
    tr.appendChild(wordCell);

    const actionsCell = document.createElement("td");
    actionsCell.className = "spelling-review-actions-cell";
    const act = document.createElement("div");
    act.className = "spelling-review-act";
    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "spelling-review-rowbtn";
    addBtn.setAttribute("data-key", row.key);
    addBtn.setAttribute("data-role", "add");
    addBtn.setAttribute("aria-label", "Add " + row.word + " to dictionary");
    addBtn.textContent = "Add to dictionary";
    addBtn.disabled = model.stale;
    const ignoreBtn = document.createElement("button");
    ignoreBtn.type = "button";
    ignoreBtn.className = "spelling-review-rowbtn";
    ignoreBtn.setAttribute("data-key", row.key);
    ignoreBtn.setAttribute("data-role", "ignore");
    ignoreBtn.setAttribute("aria-label", "Ignore " + row.word + " for this session");
    ignoreBtn.textContent = "Ignore";
    ignoreBtn.disabled = model.stale;
    act.appendChild(addBtn);
    act.appendChild(ignoreBtn);
    actionsCell.appendChild(act);
    tr.appendChild(actionsCell);

    const candidatesCell = document.createElement("td");
    candidatesCell.className = "spelling-review-candidates-cell";
    const replace = document.createElement("div");
    replace.className = "spelling-review-replace";
    if (hasCandidates) {
      const group = document.createElement("div");
      group.className = "spelling-review-candidates";
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", "Candidates for " + row.word);
      const customOn = !!customValue(row);
      row.candidates.forEach((candidate, index) => {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "spelling-review-chip";
        chip.setAttribute("data-key", row.key);
        chip.setAttribute("data-role", "chip");
        chip.setAttribute("data-index", String(index));
        chip.setAttribute("aria-label",
          "Replace " + row.word + " with " + candidate);
        const isChosen = index === chosen && !customOn;
        chip.setAttribute("aria-pressed", isChosen ? "true" : "false");
        if (isChosen) chip.classList.add("is-chosen");
        chip.textContent = candidate;
        chip.disabled = model.stale;
        group.appendChild(chip);
      });
      replace.appendChild(group);
    } else {
      const none = document.createElement("span");
      none.className = "spelling-review-none";
      none.textContent = "No suggestions";
      replace.appendChild(none);
    }
    const input = document.createElement("input");
    input.type = "text";
    input.className = "spelling-review-custom";
    input.setAttribute("data-key", row.key);
    input.setAttribute("data-role", "custom");
    input.autocomplete = "off";
    input.spellcheck = false;
    input.placeholder = "Custom replacement";
    input.setAttribute("aria-label",
      "Replace " + row.word + " with a custom spelling");
    input.value = customRaw(row.key);
    input.disabled = model.stale;
    replace.appendChild(input);
    candidatesCell.appendChild(replace);
    tr.appendChild(candidatesCell);
    return tr;
  }

  function syncHeadCheckbox() {
    if (!checkAllEl || !model) return;
    const fixable = model.rows.filter((row) => isFixable(row));
    let selected = 0;
    fixable.forEach((row) => {
      if (model.checked.has(row.key)) selected += 1;
    });
    checkAllEl.disabled = model.stale;
    checkAllEl.checked = fixable.length > 0 &&
      selected === fixable.length;
    checkAllEl.indeterminate =
      selected > 0 && selected < fixable.length;
  }

  function renderTable() {
    if (!tbodyEl || !model) return;
    tbodyEl.textContent = "";
    const hasRows = model.rows.length > 0;
    if (tableEl) tableEl.hidden = !hasRows;
    if (emptyEl) emptyEl.hidden = hasRows;
    model.rows.forEach((row) => tbodyEl.appendChild(buildRow(row)));
    syncHeadCheckbox();
  }

  function updateRowChoice(row) {
    const tr = findRowEl(row.key);
    if (!tr) return;
    const chosen = chosenIndexFor(row);
    const customOn = !!customValue(row);
    tr.querySelectorAll(".spelling-review-chip").forEach((chip) => {
      const on = Number(chip.getAttribute("data-index")) === chosen && !customOn;
      chip.setAttribute("aria-pressed", on ? "true" : "false");
      chip.classList.toggle("is-chosen", on);
    });
    const box = tr.querySelector(".spelling-review-check");
    if (box) {
      box.disabled = !isFixable(row) || model.stale;
      box.checked = isFixable(row) && model.checked.has(row.key);
    }
  }

  function syncRowCheckboxes() {
    if (!tbodyEl || !model) return;
    tbodyEl.querySelectorAll(".spelling-review-check").forEach((box) => {
      const row = findRow(box.getAttribute("data-key"));
      const fixable = !!(row && isFixable(row));
      box.disabled = !fixable || model.stale;
      box.checked = fixable && model.checked.has(row.key);
    });
  }

  /* --- focus -------------------------------------------------------- */

  function firstControlOfRow(row) {
    if (!row) return null;
    const tr = findRowEl(row.key);
    if (!tr) return null;
    const box = tr.querySelector(".spelling-review-check");
    if (box && !box.disabled) return box;
    const chip = tr.querySelector(".spelling-review-chip");
    if (chip && !chip.disabled) return chip;
    const action = tr.querySelector(".spelling-review-rowbtn");
    if (action && !action.disabled) return action;
    return null;
  }

  function firstControl() {
    if (!model || !model.rows.length) return cancelBtn;
    return firstControlOfRow(model.rows[0]) || cancelBtn;
  }

  function describeFocus() {
    const active = document.activeElement;
    if (!active) return null;
    if (active === checkAllEl) return { role: "check-all" };
    if (active === cancelBtn) return { role: "cancel" };
    if (active === applyBtn) return { role: "apply" };
    if (tbodyEl && tbodyEl.contains(active)) {
      const key = active.getAttribute("data-key");
      const role = active.getAttribute("data-role");
      if (!key || !role) return null;
      return {
        role: role,
        key: key,
        index: active.getAttribute("data-index"),
      };
    }
    return null;
  }

  function controlFor(desc) {
    if (!desc) return null;
    if (desc.role === "check-all") return checkAllEl;
    if (desc.role === "cancel") return cancelBtn;
    if (desc.role === "apply") return applyBtn;
    const tr = findRowEl(desc.key);
    if (!tr) return null;
    if (desc.role === "check") {
      return tr.querySelector(".spelling-review-check");
    }
    if (desc.role === "chip") {
      const chips = tr.querySelectorAll(".spelling-review-chip");
      for (const chip of chips) {
        if (chip.getAttribute("data-index") === desc.index) return chip;
      }
      return null;
    }
    if (desc.role === "add") return tr.querySelector('[data-role="add"]');
    if (desc.role === "ignore") return tr.querySelector('[data-role="ignore"]');
    if (desc.role === "custom") {
      return tr.querySelector('[data-role="custom"]');
    }
    return null;
  }

  function restoreFocus(desc) {
    let target = controlFor(desc);
    if (!target || target.disabled) target = firstControl();
    focusEl(target);
  }

  /* --- model actions ------------------------------------------------ */

  function afterModelChange(kind) {
    statusOverride = null;
    syncHeadCheckbox();
    showCounts();
    if (hist) hist.capture(kind || "structural");
  }

  function onRowCheckChange(e) {
    if (!model || model.stale) return;
    const target = e.target;
    if (!target || !target.classList ||
        !target.classList.contains("spelling-review-check")) return;
    const key = target.getAttribute("data-key");
    const row = findRow(key);
    if (!row || !isFixable(row)) return;
    if (target.checked) model.checked.add(key);
    else model.checked.delete(key);
    afterModelChange("structural");
  }

  function applyCustomInput(target) {
    if (!model || model.stale) return;
    if (!target || !target.classList ||
        !target.classList.contains("spelling-review-custom")) return;
    const key = target.getAttribute("data-key");
    const row = findRow(key);
    if (!row) return;
    const value = target.value;
    if (value.trim()) {
      model.custom.set(key, value);
      model.checked.add(key);
    } else {
      model.custom.delete(key);
      if (!isFixable(row)) model.checked.delete(key);
    }
    updateRowChoice(row);
    afterModelChange("text");
  }

  function onRowInput(e) {
    if (e.isComposing || e.keyCode === 229) return;
    applyCustomInput(e.target);
  }

  function onRowCompositionEnd(e) {
    applyCustomInput(e.target);
  }

  function onRowFocusIn(e) {
    const target = e.target;
    if (!target || !target.classList ||
        !target.classList.contains("spelling-review-custom")) return;
    const key = target.getAttribute("data-key");
    if (key !== lastCustomKey) {
      if (hist) hist.breakCoalesce();
      lastCustomKey = key;
    }
  }

  function onCheckAllChange() {
    if (!model || model.stale) return;
    const fixable = model.rows.filter((row) => isFixable(row));
    if (!fixable.length) {
      syncHeadCheckbox();
      return;
    }
    const full = fixable.every((row) => model.checked.has(row.key));
    if (full) fixable.forEach((row) => model.checked.delete(row.key));
    else fixable.forEach((row) => model.checked.add(row.key));
    syncRowCheckboxes();
    afterModelChange("structural");
  }

  function onRowClick(e) {
    if (!model || model.stale) return;
    const target = e.target && e.target.closest
      ? e.target.closest("button") : null;
    if (!target || !tbodyEl || !tbodyEl.contains(target)) return;
    const row = findRow(target.getAttribute("data-key"));
    if (!row) return;
    const role = target.getAttribute("data-role");
    if (role === "chip") {
      const index = Number(target.getAttribute("data-index"));
      if (!Number.isInteger(index) || index < 0 ||
          index >= row.candidates.length) return;
      const wasChosen = chosenIndexFor(row) === index &&
        !customValue(row);
      const wasChecked = model.checked.has(row.key);
      model.choice.set(row.key, index);
      model.custom.delete(row.key);
      const input = findRowEl(row.key);
      const field = input
        ? input.querySelector('[data-role="custom"]') : null;
      if (field) field.value = "";
      model.checked.add(row.key);
      updateRowChoice(row);
      if (!wasChosen || !wasChecked) afterModelChange("structural");
      return;
    }
    if (role === "add") addRow(row);
    else if (role === "ignore") ignoreRow(row);
  }

  /* Add/Ignore act at once outside the staged model and the window history:
   * rescan the rows, drop the key, reset the history seed, report. */
  function dropRowAndRescan(row, message) {
    const hadFocus = describeFocus();
    const index = model.rows.findIndex((item) => item.key === row.key);
    const nextRows = scanRows().filter((item) => item.key !== row.key);
    const keys = new Set(nextRows.map((item) => item.key));
    const checked = new Set();
    model.checked.forEach((key) => { if (keys.has(key)) checked.add(key); });
    const choice = new Map();
    model.choice.forEach((value, key) => {
      if (keys.has(key)) choice.set(key, value);
    });
    const custom = new Map();
    model.custom.forEach((value, key) => {
      if (keys.has(key)) custom.set(key, value);
    });
    model.rows = nextRows;
    model.checked = checked;
    model.choice = choice;
    model.custom = custom;
    renderTable();
    statusOverride = message;
    showRaw(message);
    if (hist) hist.reset();
    // The clicked row's button is gone with its row; keep the control that
    // had focus when it survived, else the same-position row's control.
    let target = controlFor(hadFocus);
    if (target && target.disabled) target = null;
    if (!target && model.rows.length) {
      const at = Math.min(Math.max(index, 0), model.rows.length - 1);
      target = firstControlOfRow(model.rows[at]);
    }
    if (!target) target = cancelBtn;
    focusEl(target);
  }

  function addRow(row) {
    const wordsBefore = (NB.app && NB.app.getSpellcheckWords)
      ? NB.app.getSpellcheckWords() : [];
    if (typeof NB.spellcheck.addToDictionary === "function") {
      NB.spellcheck.addToDictionary(row.word);
    }
    const wordsAfter = (NB.app && NB.app.getSpellcheckWords)
      ? NB.app.getSpellcheckWords() : [];
    const capped = Array.isArray(wordsBefore) && Array.isArray(wordsAfter) &&
      wordsBefore.length > 0 && wordsAfter.length === wordsBefore.length &&
      wordsBefore[0] !== wordsAfter[0];
    const message = 'Added "' + row.word + '" to dictionary' +
      (capped
        ? "; the oldest word was dropped (cap " +
          wordsAfter.length.toLocaleString("en-US") + ")"
        : "") + ".";
    dropRowAndRescan(row, message);
  }

  function ignoreRow(row) {
    if (typeof NB.spellcheck.ignoreWord === "function") {
      NB.spellcheck.ignoreWord(row.word);
    }
    dropRowAndRescan(row,
      'Ignored "' + row.word + '" for this session.');
  }

  function rescanKeepingState() {
    const activeBefore = document.activeElement;
    const desc = describeFocus();
    const beforeKeys = model.rows.map((row) => row.key).join("\u0000");
    const nextRows = scanRows();
    const afterKeys = nextRows.map((row) => row.key).join("\u0000");
    const keys = new Set(nextRows.map((row) => row.key));
    const checked = new Set();
    model.checked.forEach((key) => { if (keys.has(key)) checked.add(key); });
    const choice = new Map();
    model.choice.forEach((value, key) => {
      if (keys.has(key)) choice.set(key, value);
    });
    const custom = new Map();
    model.custom.forEach((value, key) => {
      if (keys.has(key)) custom.set(key, value);
    });
    model.rows = nextRows;
    model.checked = checked;
    model.choice = choice;
    model.custom = custom;
    renderTable();
    const rowsChanged = beforeKeys !== afterKeys;
    if (rowsChanged) statusOverride = null;
    if (statusOverride) showRaw(statusOverride);
    else showCounts();
    if (rowsChanged && hist) hist.reset();
    if (activeBefore && activeBefore.isConnected && overlayEl &&
        overlayEl.contains(activeBefore)) {
      focusEl(activeBefore);
    } else {
      restoreFocus(desc);
    }
  }

  /* --- stale -------------------------------------------------------- */

  function disableControls() {
    if (checkAllEl) checkAllEl.disabled = true;
    if (!tbodyEl) return;
    tbodyEl.querySelectorAll("input, button").forEach((node) => {
      node.disabled = true;
    });
  }

  function goStale() {
    if (!model || model.stale) return;
    model.stale = true;
    if (noticeEl) noticeEl.hidden = false;
    if (tableEl) tableEl.setAttribute("aria-readonly", "true");
    disableControls();
    if (applyBtn) applyBtn.disabled = true;
    if (cancelBtn) cancelBtn.disabled = false;
    if (hist) hist.sync();
    showRaw(STALE_STATUS);
    focusEl(cancelBtn);
  }

  /* --- apply / close ------------------------------------------------ */

  function apply() {
    if (!model) return;
    if (model.stale) return;
    if (!NB.hybrid || !NB.hybrid.isActive || !NB.hybrid.isActive()) {
      close();
      return;
    }
    const entries = [];
    model.rows.forEach((row) => {
      if (!isFixable(row)) return;
      if (!model.checked.has(row.key)) return;
      const replacement = replacementFor(row);
      if (!replacement || foldWord(replacement) === foldWord(row.word)) return;
      entries.push({
        key: row.key,
        word: row.word,
        replacement: replacement,
      });
    });
    if (!entries.length) {
      close();
      return;
    }
    if (NB.hybrid.applySpellingFixes) {
      NB.hybrid.applySpellingFixes(entries);
    }
    close();
  }

  function isOpen() {
    return !!overlayEl && !overlayEl.hidden;
  }

  function close() {
    if (!overlayEl || overlayEl.hidden) return false;
    const cb = onCloseCb;
    onCloseCb = null;
    unbindListeners();
    model = null;
    overlayEl.hidden = true;
    if (NB.dialog) NB.dialog.close(overlayEl);
    if (hist) hist.clear();
    if (tbodyEl) tbodyEl.textContent = "";
    if (noticeEl) noticeEl.hidden = true;
    if (tableEl) {
      tableEl.hidden = false;
      tableEl.removeAttribute("aria-readonly");
    }
    if (emptyEl) emptyEl.hidden = true;
    if (statusEl) statusEl.textContent = "";
    if (checkAllEl) {
      checkAllEl.checked = false;
      checkAllEl.indeterminate = false;
      checkAllEl.disabled = false;
    }
    if (applyBtn) applyBtn.disabled = false;
    if (cancelBtn) cancelBtn.disabled = false;
    statusOverride = null;
    if (cb && NB.hybrid && NB.hybrid.isActive && NB.hybrid.isActive()) {
      try { cb(); } catch (_) { /* ignore */ }
    }
    return true;
  }

  /* --- history ------------------------------------------------------ */

  function snapshotState() {
    if (!model) return "";
    const choiceObj = {};
    model.choice.forEach((value, key) => { choiceObj[key] = value; });
    const customObj = {};
    model.custom.forEach((value, key) => { customObj[key] = value; });
    return JSON.stringify({
      checked: Array.from(model.checked),
      choice: choiceObj,
      custom: customObj,
    });
  }

  function restoreSnapshot(json) {
    if (!model || model.stale) return false;
    let snap;
    try { snap = JSON.parse(json); } catch (_) { return false; }
    if (!snap || typeof snap !== "object") return false;
    const keys = new Set(model.rows.map((row) => row.key));
    const checked = new Set();
    if (Array.isArray(snap.checked)) {
      snap.checked.forEach((key) => { if (keys.has(key)) checked.add(key); });
    }
    const choice = new Map();
    if (snap.choice && typeof snap.choice === "object") {
      Object.keys(snap.choice).forEach((key) => {
        if (!keys.has(key)) return;
        const index = Number(snap.choice[key]);
        if (Number.isInteger(index) && index >= 0) choice.set(key, index);
      });
    }
    const custom = new Map();
    if (snap.custom && typeof snap.custom === "object") {
      Object.keys(snap.custom).forEach((key) => {
        if (!keys.has(key)) return;
        if (typeof snap.custom[key] === "string") {
          custom.set(key, snap.custom[key]);
        }
      });
    }
    const desc = describeFocus();
    statusOverride = null;
    model.checked = checked;
    model.choice = choice;
    model.custom = custom;
    renderTable();
    showCounts();
    restoreFocus(desc);
    return true;
  }

  /* --- lifecycle listeners ------------------------------------------ */

  function onRerendered() {
    if (isOpen() && model) goStale();
  }

  function onExited() {
    if (isOpen() && model) goStale();
  }

  function onSpellcheckState() {
    if (!isOpen() || !model) return;
    if (!NB.spellcheck || NB.spellcheck.state() !== "ready") goStale();
  }

  function onConfigChanged() {
    if (!isOpen() || !model || model.stale) return;
    const unavailable = !NB.spellcheck ||
      NB.spellcheck.state() !== "ready" ||
      (typeof NB.spellcheck.enabled === "function" && !NB.spellcheck.enabled());
    if (unavailable) {
      goStale();
      return;
    }
    rescanKeepingState();
  }

  function bindListeners() {
    if (listenersBound || !NB.evt) return;
    listenersBound = true;
    NB.evt.on("hybrid:rerendered", onRerendered);
    NB.evt.on("hybrid:exited", onExited);
    NB.evt.on("spellcheck:state", onSpellcheckState);
    NB.evt.on("config:changed", onConfigChanged);
  }

  function unbindListeners() {
    if (!listenersBound || !NB.evt) return;
    listenersBound = false;
    NB.evt.off("hybrid:rerendered", onRerendered);
    NB.evt.off("hybrid:exited", onExited);
    NB.evt.off("spellcheck:state", onSpellcheckState);
    NB.evt.off("config:changed", onConfigChanged);
  }

  /* --- wiring ------------------------------------------------------- */

  function onOverlayKeydown(e) {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    close();
  }

  function ensureWired() {
    if (overlayEl) return true;
    overlayEl = byId("spelling-review-overlay");
    if (!overlayEl) return false;
    noticeEl = byId("spelling-review-notice");
    tableEl = byId("spelling-review-table");
    tbodyEl = byId("spelling-review-tbody");
    emptyEl = byId("spelling-review-empty");
    checkAllEl = byId("spelling-review-check-all");
    statusEl = byId("spelling-review-status");
    applyBtn = byId("spelling-review-apply");
    cancelBtn = byId("spelling-review-cancel");
    closeBtn = byId("spelling-review-close");

    if (NB.editWindow && NB.editWindow.attach) {
      hist = NB.editWindow.attach({
        overlay: overlayEl,
        prefix: "spelling-review",
        isOpen: isOpen,
        enabled: () => !!model && !model.stale,
        ownsKey: (e) => !(e && (e.isComposing || e.keyCode === 229)),
        snapshot: snapshotState,
        restore: restoreSnapshot,
        onError: (msg) => showRaw(msg || NOT_RESTORED),
      });
    }

    overlayEl.addEventListener("keydown", onOverlayKeydown);
    overlayEl.addEventListener("click", (e) => {
      if (e.target === overlayEl) close();
    });
    if (closeBtn) closeBtn.addEventListener("click", close);
    if (cancelBtn) cancelBtn.addEventListener("click", close);
    if (applyBtn) applyBtn.addEventListener("click", apply);
    if (checkAllEl) checkAllEl.addEventListener("change", onCheckAllChange);
    if (tbodyEl) {
      tbodyEl.addEventListener("change", onRowCheckChange);
      tbodyEl.addEventListener("input", onRowInput);
      tbodyEl.addEventListener("compositionend", onRowCompositionEnd);
      tbodyEl.addEventListener("focusin", onRowFocusIn);
      tbodyEl.addEventListener("click", onRowClick);
    }
    return true;
  }

  /* --- public API --------------------------------------------------- */

  function open(opts) {
    const options = opts || {};
    if (!ensureWired()) return false;
    if (isOpen()) return false;
    if (!NB.hybrid || !NB.hybrid.isActive || !NB.hybrid.isActive()) return false;
    if (document.documentElement.dataset.uiMode === "phone") return false;
    if (!NB.spellcheck || NB.spellcheck.state() !== "ready") return false;
    if (typeof NB.spellcheck.enabled === "function" &&
        !NB.spellcheck.enabled()) return false;
    if (typeof NB.spellcheck.misspellings !== "function") return false;

    onCloseCb = typeof options.onClose === "function" ? options.onClose : null;
    statusOverride = null;
    lastCustomKey = null;
    model = {
      rows: [],
      checked: new Set(),
      choice: new Map(),
      custom: new Map(),
      stale: false,
    };
    if (noticeEl) noticeEl.hidden = true;
    if (tableEl) tableEl.removeAttribute("aria-readonly");
    if (applyBtn) applyBtn.disabled = false;
    if (cancelBtn) cancelBtn.disabled = false;
    if (checkAllEl) checkAllEl.disabled = false;
    overlayEl.hidden = false;

    model.rows = scanRows();
    renderTable();
    showCounts();
    if (hist) hist.reset();
    bindListeners();

    const first = firstControl();
    if (NB.dialog) {
      NB.dialog.open(overlayEl, {
        fallbackFocus: first,
        onCloseRequest: close,
      });
    }
    focusEl(first);
    return true;
  }

  NB.spellingReview = {
    open,
    close,
    isOpen,
  };
})();
