/* editbar.js -- formatting toolbar that appears under the tab bar in
 * edit mode. Wraps the active selection (or inserts a placeholder)
 * with the appropriate Markdown syntax.
 *
 * Implementation note: the underlying editor is now CodeMirror 6
 * (see cm-bridge.js). This module talks to it through the
 * `NB.cmEditor` API and never reads/writes the underlying <textarea>
 * directly. CM6's selection is { from, to } (char offsets into the
 * document); we read it once per action and dispatch a single
 * transaction per write.
 *
 * Public surface (NB.editbar.show/hide, same data-act keys on the
 * buttons) is unchanged from the textarea era, so the rest of the
 * app doesn't need to know about the swap.
 *
 * Design notes:
 *   - "Wrap" actions (bold/italic/strike/code/link) use a sensible
 *     placeholder if no text is selected, so the user can keep typing.
 *   - "Line" actions (h1-h6, ul, ol, task, quote, codeblock, hr) operate
 *     on every line in the selection; if no selection, on the current
 *     line. Each is idempotent: clicking H1 again on an H1 line removes
 *     the prefix.
 *   - Undo/Redo use the cm-bridge's view().state.facets or, more
 *     directly, the @codemirror/commands `undo`/`redo` helpers
 *     (CM6.history is on the state, so we go through the global CM6
 *     namespace).
 */
(function () {
  "use strict";
  window.NB = window.NB || {};

  const bar         = document.getElementById("edit-bar");
  const headingMenu = bar.querySelector(".eb-heading-menu");
  const moreMenu    = bar.querySelector(".eb-more-menu");
  const tableMenu   = bar.querySelector(".eb-table-menu");
  const exampleMenu = bar.querySelector(".eb-example-menu");
  const listMenu    = bar.querySelector(".eb-list-menu");
  const moreWrap    = bar.querySelector(".eb-more");
  const moreSep     = document.getElementById("edit-bar-more-sep");
  const extraWrap   = bar.querySelector(".eb-extra");
  const listWrap    = bar.querySelector(".eb-list");
  const listAnchor  = listWrap ? listWrap.nextSibling : null;
  const extraNodes  = extraWrap ? Array.from(extraWrap.children) : [];
  const overflowNodes = (listWrap ? [listWrap] : []).concat(extraNodes);
  const emojiToggle = bar.querySelector(".eb-emoji-toggle");
  const emojiPanel  = bar.querySelector(".eb-emoji-panel");
  const emojiSearch = bar.querySelector(".eb-emoji-search");
  const emojiTabs   = bar.querySelector(".eb-emoji-tabs");
  const emojiGrid   = bar.querySelector(".eb-emoji-grid");

  /* Inset from the bar's inline edges. Matches the bar's row gap. */
  const POPOVER_INSET = 4;
  const VIEWPORT_INSET = 8;
  /* Mirrors the phone media query in static/css/style.css. */
  const PHONE_MEDIA = "(max-width: 860px), ((pointer: coarse) and (max-width: 1023px))";

  function isPhoneBar() {
    return !!(window.matchMedia && window.matchMedia(PHONE_MEDIA).matches);
  }

  /* Shift an open popover horizontally so it stays inside the bar's inline
   * box without rewriting left/right: the More panel is right-anchored and
   * flyouts hang off their row's right edge, so a clamp is a translate. */
  function fitPopoverToBar(panel) {
    if (!panel || panel.hidden) return;
    panel.style.transform = "";
    if (isPhoneBar()) return;
    const rect = panel.getBoundingClientRect();
    if (!rect.width) return;
    const barRect = bar.getBoundingClientRect();
    const minLeft = barRect.left + POPOVER_INSET;
    const maxRight = barRect.right - POPOVER_INSET;
    let dx = 0;
    if (rect.left < minLeft) dx = minLeft - rect.left;
    else if (rect.right > maxRight) dx = maxRight - rect.right;
    if (dx) panel.style.transform = "translateX(" + Math.round(dx) + "px)";
  }

  /* Phone menus are fixed overlays: the strip's overflow clips absolute
   * panels. Anchor below the trigger, clamp to the viewport, flip above
   * when it would pass the bottom. */
  function positionPanel(panel, trigger) {
    if (!panel || panel.hidden) return;
    /* Clear any inline offsets from an earlier layout (e.g. phone -> desktop)
     * before measuring the natural CSS anchor. */
    panel.style.left = "";
    panel.style.top = "";
    panel.style.right = "";
    panel.style.transform = "";
    if (!isPhoneBar()) { fitPopoverToBar(panel); return; }
    panel.style.right = "auto";
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = window.innerHeight || document.documentElement.clientHeight;
    const rect = panel.getBoundingClientRect();
    const tr = trigger ? trigger.getBoundingClientRect()
      : { left: VIEWPORT_INSET, top: 0, bottom: 0 };
    let left = Math.min(Math.max(VIEWPORT_INSET, tr.left),
      Math.max(VIEWPORT_INSET, vw - rect.width - VIEWPORT_INSET));
    let top = tr.bottom + POPOVER_INSET;
    if (top + rect.height > vh - VIEWPORT_INSET &&
        tr.top - POPOVER_INSET - rect.height >= VIEWPORT_INSET) {
      top = tr.top - POPOVER_INSET - rect.height;
    }
    panel.style.left = Math.round(left) + "px";
    panel.style.top = Math.round(top) + "px";
  }

  function panelTrigger(panel) {
    const wrap = panel && panel.parentElement;
    return wrap ? wrap.querySelector("button.eb") : null;
  }

  function directRows(panel) {
    return Array.from(panel.querySelectorAll("button"))
      .filter((b) => b.closest(".eb-menu") === panel);
  }

  function menuItems(panel) {
    return directRows(panel)
      .filter((b) => !b.hidden && !b.disabled && !b.closest("[hidden]") &&
        !(isPhoneBar() && b.closest(".eb-more-menu .eb-overflow")));
  }

  function closeMenuPanel(panel) {
    if (!panel || panel.hidden) return;
    panel.hidden = true;
    panel.style.transform = "";
    panel.style.left = "";
    panel.style.top = "";
    panel.style.right = "";
    const trigger = panelTrigger(panel);
    if (trigger) {
      trigger.setAttribute("aria-expanded", "false");
      if (panel.contains(document.activeElement)) trigger.focus({ preventScroll: true });
    }
    if (panel === moreMenu) closeFlyouts();
  }

  function closeFlyouts(except) {
    [exampleMenu, tableMenu].forEach((p) => {
      if (p && p !== except && !p.hidden) closeMenuPanel(p);
    });
  }

  function closeTopMenus(except) {
    [headingMenu, listMenu, moreMenu].forEach((p) => {
      if (p && p !== except && !p.hidden) closeMenuPanel(p);
    });
  }

  function isInMore(panel) {
    return !!(panel && panel.closest(".eb-more-menu"));
  }

  function closeAllMenus(except) {
    closeTopMenus(except);
    closeFlyouts(except);
    if (emojiPanel && emojiPanel !== except) closeEmojiPanel();
    if (emojiToggle && (!emojiPanel || emojiPanel.hidden)) {
      emojiToggle.setAttribute("aria-expanded", "false");
    }
  }

  function showMenuPanel(panel, trigger) {
    panel.hidden = false;
    const tr = trigger || panelTrigger(panel);
    if (tr) tr.setAttribute("aria-expanded", "true");
    positionPanel(panel, tr);
    const first = menuItems(panel)[0];
    if (first) first.focus();
  }

  function refreshListMoveRows(menu) {
    const target = menu || listMenu;
    if (!target) return;
    const rows = target.querySelectorAll('button[data-act^="list-move"]');
    if (!rows.length) return;
    const inHybrid = !!(NB.hybrid && NB.hybrid.isActive && NB.hybrid.isActive());
    const inList = inHybrid && typeof NB.hybrid.isCaretInList === "function"
      ? !!NB.hybrid.isCaretInList()
      : !!parseListLine(currentLine().text);
    rows.forEach((b) => {
      b.disabled = !inList;
      b.setAttribute("aria-disabled", String(!inList));
    });
  }

  function toggleTopMenu(panel, trigger) {
    if (!panel) return;
    if (!panel.hidden) { closeMenuPanel(panel); return; }
    if (panel === listMenu) refreshListMoveRows(listMenu);
    if (panel === moreMenu && !moreMenu.children.length) return;
    closeAllMenus(panel);
    showMenuPanel(panel, trigger);
  }

  function toggleSubmenu(panel, trigger) {
    if (!panel) return;
    if (!panel.hidden) { closeMenuPanel(panel); return; }
    if (isInMore(panel)) closeFlyouts(panel);
    else closeAllMenus(panel);
    showMenuPanel(panel, trigger);
  }

  /* More is an overflow menu: on each layout pass every overflowable
   * control starts inline; the rightmost ones move into More until the bar
   * is one row (or a phone strip fits without scrolling). */
  let reflowBusy = false;
  function reflowOverflow() {
    if (reflowBusy) return;
    if (!bar || bar.hidden || !moreMenu || !moreWrap || !overflowNodes.length) return;
    reflowBusy = true;
    try {
    closeAllMenus();
    if (listWrap) {
      if (listAnchor && listAnchor.parentNode === bar) bar.insertBefore(listWrap, listAnchor);
      else extraWrap.insertBefore(listWrap, extraWrap.firstChild);
    }
    for (const n of extraNodes) extraWrap.appendChild(n);
    moreMenu.replaceChildren();
    moreWrap.hidden = true;
    if (moreSep) moreSep.hidden = true;
    const phone = isPhoneBar();
    const wraps = getComputedStyle(bar).flexWrap !== "nowrap";
    const fits = () => {
      if (phone || !wraps) return bar.scrollWidth <= bar.clientWidth + 1;
      const rows = new Set();
      for (const el of bar.children) {
        if (el.hidden) continue;
        const d = getComputedStyle(el).display;
        if (d === "none" || d === "contents") continue;
        const r = el.getBoundingClientRect();
        rows.add(Math.round(r.top + r.height / 2));
      }
      return rows.size <= 1;
    };
    const shown = (n) => !n.hidden && getComputedStyle(n).display !== "none";
    for (let i = overflowNodes.length - 1; i >= 0 && !fits(); i--) {
      const n = overflowNodes[i];
      if (!shown(n)) continue;
      moreMenu.insertBefore(n, moreMenu.firstChild);
      moreWrap.hidden = false;
      if (moreSep) moreSep.hidden = false;
    }
    if (!moreMenu.children.length) {
      moreWrap.hidden = true;
      if (moreSep) moreSep.hidden = true;
    }
    syncMenuRoles(moreMenu);
    } finally {
      reflowBusy = false;
    }
  }

  /* --- emoji picker -------------------------------------------------
   * A curated set (not a full Unicode table): enough to cover everyday
   * notes without vendoring a dataset. `keywords` holds lowercase
   * synonyms so the search box matches "happy" for 😀, not just the
   * category name. */
  const EMOJI_CATEGORIES = [
    { id: "project", icon: "📋", items: [
      // Status / traffic lights: the standard colored circles. No square
      // or diamond substitutes -- only the real, standard color markers.
      ["🟢", "green light go on track ok"], ["🟡", "amber yellow hold caution risk"],
      ["🔴", "red light stop blocked off track"], ["⚪", "grey not started"],
      ["🔵", "blue info note"], ["🟠", "orange at risk"],
      ["🟣", "purple"], ["⚫", "black done archived"],
      // Progress / state
      ["✅", "done complete finished approved shipped"],
      ["☑️", "checked done"], ["✔️", "approved pass tick"],
      ["❌", "failed cancelled rejected no"],
      ["⏳", "in progress waiting pending"], ["⌛", "waiting blocked time"],
      ["⏸️", "paused on hold hold"], ["▶️", "start begin go"],
      ["🔄", "in review rework iterate"],
      ["🚧", "blocked wip work in progress"],
      ["⛔", "blocked forbidden stop"],
      ["🧊", "frozen parked deferred"],
      ["💤", "idle dormant stalled"],
      ["🚩", "flagged risk issue"],
      // Schedule / milestones
      ["📅", "schedule date calendar"], ["🗓️", "calendar plan sprint"],
      ["⏰", "deadline alarm due"], ["⏱️", "timebox estimate timed"],
      ["🎯", "milestone goal target"], ["🏁", "finish line milestone complete"],
      ["🏆", "win success delivered"], ["🚀", "launch release ship"],
      ["🔜", "upcoming next soon"], ["🔚", "end close"],
      // Ownership / collaboration
      ["🙋", "owner assignee action"], ["👥", "team people"],
      ["🤝", "agreed handshake sign-off"], ["📣", "announce communication"],
      ["💬", "comment discussion"], ["📌", "pinned priority"],
      ["🏷️", "label tag backlog"], ["🗂️", "categories backlog"],
      ["🔗", "dependency link"], ["📎", "attachment reference"],
      // Work items
      ["📋", "checklist plan backlog"], ["📝", "draft memo notes"],
      ["🐛", "bug defect issue"], ["🔧", "fix repair"],
      ["🧪", "test qa verify"], ["👀", "review attention watch"],
      ["🔍", "inspect audit"], ["🛠️", "tools maintenance"],
      ["📦", "release package deliverable"], ["📈", "increase burnup progress"],
      ["📉", "decrease burndown"], ["⚠️", "warning risk blocker"],
      ["❗", "important critical"], ["❓", "question open issue"],
      ["💡", "idea proposal rfc"], ["🔒", "locked frozen no change"],
    ] },
    { id: "smileys", icon: "😀", items: [
      ["😀", "grin happy smile"], ["😄", "smile happy"], ["😂", "laugh cry joy"],
      ["🤣", "rofl laugh"], ["🙂", "slight smile"], ["😉", "wink"],
      ["😊", "blush smile"], ["😍", "love heart eyes"], ["😘", "kiss"],
      ["😎", "cool sunglasses"], ["🤔", "think hmm"], ["😐", "neutral"],
      ["🙁", "sad frown"], ["😢", "cry sad"], ["😭", "sob cry"],
      ["😡", "angry mad"], ["🤯", "mind blown wow"], ["😴", "sleep tired"],
      ["🤗", "hug"], ["😅", "sweat smile"], ["🙄", "roll eyes"], ["😬", "grimace"],
    ] },
    { id: "gestures", icon: "👍", items: [
      ["👍", "thumbs up yes"], ["👎", "thumbs down no"], ["👏", "clap applause"],
      ["🙌", "raise hands hooray"], ["🙏", "please thanks pray"],
      ["👋", "wave hello bye"], ["🤝", "handshake deal"], ["✌️", "victory peace"],
      ["🤞", "fingers crossed luck"], ["👌", "ok perfect"], ["💪", "strong muscle"],
      ["👀", "eyes look"], ["🫡", "salute"], ["🖐️", "hand stop"],
      ["✋", "hand stop high five"], ["☝️", "point up"],
    ] },
    { id: "hearts", icon: "❤️", items: [
      ["❤️", "heart love red"], ["🧡", "heart orange"], ["💛", "heart yellow"],
      ["💚", "heart green"], ["💙", "heart blue"], ["💜", "heart purple"],
      ["🖤", "heart black"], ["🤍", "heart white"], ["💔", "broken heart"],
      ["❣️", "heart exclamation"], ["💕", "two hearts"], ["💯", "hundred perfect score"],
    ] },
    { id: "objects", icon: "💡", items: [
      ["✅", "check done yes"], ["❌", "cross no x"], ["❗", "exclamation"],
      ["❓", "question"], ["⚠️", "warning"], ["🔥", "fire hot"],
      ["⭐", "star"], ["✨", "sparkles"], ["🎉", "party tada"],
      ["💡", "idea bulb"], ["📌", "pin"], ["📎", "paperclip"],
      ["🔗", "link"], ["📅", "calendar date"], ["⏰", "alarm clock time"],
      ["🔒", "lock secure"], ["🔑", "key"], ["📝", "note memo"],
      ["📄", "page document"], ["📊", "chart bar"], ["📈", "chart up trend"],
      ["📉", "chart down"], ["🐛", "bug"], ["🚀", "rocket launch"],
      ["⚙️", "gear settings"], ["🛠️", "tools"], ["💻", "laptop code"],
      ["🧪", "test lab"], ["🔍", "search magnify"],
      ["📁", "folder directory"], ["📂", "open folder"], ["🗂️", "dividers categories"],
      ["🗒️", "note pad"], ["📋", "clipboard copy"], ["✂️", "scissors cut"],
      ["🖇️", "paperclips attach"], ["🏷️", "label tag"], ["🔖", "bookmark"],
      ["📢", "announce loud"], ["📣", "megaphone"], ["💬", "speech comment"],
      ["💭", "thought bubble"], ["🤖", "robot ai"], ["🧠", "brain think"],
      ["🧑💻", "developer coder"], ["🧑🔬", "scientist lab"], ["👷", "worker build"],
      ["🚧", "construction wip"], ["🚨", "alert alarm"], ["🆘", "sos help"],
      ["💰", "money cost"], ["💳", "card payment"], ["🛒", "cart buy"],
    ] },
    { id: "tech", icon: "⚡", items: [
      ["⚡", "lightning power fast voltage"], ["🔌", "plug power connector"],
      ["🔋", "battery charge"], ["🪫", "battery low"], ["📟", "pager device"],
      ["🖥️", "desktop computer monitor"], ["⌨️", "keyboard"],
      ["🖱️", "mouse click"], ["💾", "floppy save disk"],
      ["💿", "cd disk"], ["📀", "dvd disk"], ["🖨️", "printer"],
      ["📱", "phone mobile"], ["📡", "satellite antenna signal"],
      ["🛰️", "satellite"], ["🧲", "magnet"], ["🔬", "microscope lab"],
      ["🔭", "telescope"], ["🕹️", "joystick game"], ["🎛️", "control knobs"],
      ["🎚️", "slider level"], ["⏱️", "stopwatch timing"], ["⏲️", "timer clock"],
      ["⌛", "hourglass wait"], ["🛑", "stop sign halt"], ["▶️", "play start"],
      ["⏸️", "pause"], ["⏹️", "stop"], ["⏺️", "record"],
      ["🔇", "mute silent"], ["🔊", "sound volume"], ["🔈", "speaker"],
      ["📶", "signal bars wifi"], ["🛜", "wifi wireless"],
      ["🔩", "bolt nut screw"], ["🔧", "wrench"], ["🔨", "hammer"],
      ["🪛", "screwdriver"], ["🪚", "saw"], ["🧰", "toolbox"],
      ["📐", "triangle ruler"], ["📏", "ruler"], ["🧮", "abacus calculate"],
      ["🔦", "flashlight"], ["🔎", "search zoom"],
    ] },
    { id: "symbols", icon: "✔️", items: [
      ["✅", "check done yes tick"], ["☑️", "checkbox checked"],
      ["✔️", "check mark tick"], ["❌", "cross no x"], ["✖️", "multiply cross x"],
      ["❎", "cross mark no"], ["🔲", "button black"], ["🔳", "button white"],
      ["◼️", "square black"], ["◻️", "square white"],
      ["▪️", "small square black"], ["▫️", "small square white"],
      ["⬆️", "arrow up"], ["⬇️", "arrow down"], ["⬅️", "arrow left"],
      ["➡️", "arrow right"], ["↗️", "arrow up right"], ["↘️", "arrow down right"],
      ["↙️", "arrow down left"], ["↖️", "arrow up left"],
      ["🔄", "refresh sync"], ["🔃", "reload"], ["↩️", "return"],
      ["↪️", "forward"], ["⤴️", "arrow curving up"], ["⤵️", "arrow curving down"],
      ["🔀", "shuffle"], ["🔁", "repeat loop"], ["🔂", "repeat once"],
      ["♻️", "recycle"], ["➕", "plus add"], ["➖", "minus subtract"],
      ["➗", "divide"], ["✳️", "asterisk"], ["❇️", "sparkle"],
      ["™️", "trademark"], ["©️", "copyright"], ["®️", "registered"],
      ["‼️", "double exclamation"], ["⁉️", "exclamation question"],
      ["❕", "white exclamation"], ["❔", "white question"],
      ["🔴", "circle red record"], ["🟠", "circle orange"],
      ["🟡", "circle yellow"], ["🟢", "circle green ok"],
      ["🔵", "circle blue"], ["🟣", "circle purple"],
      ["⚫", "circle black"], ["⚪", "circle white"],
      ["1️⃣", "one 1"], ["2️⃣", "two 2"], ["3️⃣", "three 3"],
      ["4️⃣", "four 4"], ["5️⃣", "five 5"], ["6️⃣", "six 6"],
      ["7️⃣", "seven 7"], ["8️⃣", "eight 8"], ["9️⃣", "nine 9"],
      ["🔟", "ten 10"], ["🆗", "ok"], ["🆕", "new"],
      ["🆙", "up"], ["🔝", "top"], ["🔙", "back"], ["🔚", "end"],
      ["🔛", "on"], ["🔜", "soon"],
    ] },
    { id: "nature", icon: "🌿", items: [
      ["🔥", "fire hot flame"], ["💧", "water drop"], ["❄️", "snow cold ice"],
      ["☀️", "sun sunny"], ["🌤️", "sun cloud"], ["⛅", "partly cloudy"],
      ["☁️", "cloud"], ["🌧️", "rain"], ["⛈️", "storm thunder"],
      ["🌩️", "lightning storm"], ["🌨️", "snow"], ["🌈", "rainbow"],
      ["🌙", "moon night"], ["🌟", "star glow"], ["🌱", "seedling sprout"],
      ["🌿", "herb plant"], ["☘️", "shamrock"], ["🍀", "clover luck"],
      ["🌳", "tree"], ["🌲", "evergreen tree"], ["🌵", "cactus"],
      ["🍄", "mushroom"], ["🐜", "ant"], ["🐝", "bee"],
      ["🦋", "butterfly"], ["🐢", "turtle"], ["🐍", "snake"],
      ["🐙", "octopus"], ["🦅", "eagle"], ["🌊", "wave water"],
      ["🌍", "globe earth"], ["🌡️", "thermometer temperature"],
    ] },
    { id: "flags", icon: "🏁", items: [
      ["✅", "green check"], ["🚩", "flag red"], ["🏁", "flag checkered finish"],
      ["🏆", "trophy win"], ["🥇", "medal gold first"], ["🎯", "target bullseye"],
    ] },
  ];

  let emojiCategory = EMOJI_CATEGORIES[0].id;

  function buildEmojiTabs() {
    if (!emojiTabs) return;
    EMOJI_CATEGORIES.forEach(cat => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = cat.icon;
      b.title = cat.id;
      b.dataset.cat = cat.id;
      if (cat.id === emojiCategory) b.classList.add("active");
      emojiTabs.appendChild(b);
    });
  }

  function emojiMatches(entry, q) {
    if (!q) return true;
    const [emoji, keywords] = entry;
    return keywords.indexOf(q) !== -1 || emoji.indexOf(q) !== -1;
  }

  function renderEmojiGrid() {
    if (!emojiGrid) return;
    const q = (emojiSearch ? emojiSearch.value : "").trim().toLowerCase();
    let items;
    let label;
    if (q) {
      items = EMOJI_CATEGORIES.flatMap(c => c.items).filter(e => emojiMatches(e, q));
      label = "Search results";
    } else {
      const cat = EMOJI_CATEGORIES.find(c => c.id === emojiCategory);
      items = cat ? cat.items : [];
      label = cat ? cat.id : "";
    }
    emojiGrid.replaceChildren();
    emojiGrid.dataset.label = label;
    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "eb-emoji-empty";
      empty.textContent = "No emoji";
      emojiGrid.appendChild(empty);
      return;
    }
    // Dedupe: a few emoji appear in two categories; one tile is enough.
    const seen = new Set();
    items.forEach(([emoji]) => {
      if (seen.has(emoji)) return;
      seen.add(emoji);
      const b = document.createElement("button");
      b.type = "button";
      b.dataset.emoji = emoji;
      b.textContent = emoji;
      emojiGrid.appendChild(b);
    });
  }

  function openEmojiPanel() {
    if (!emojiPanel) return;
    closeAllMenus(emojiPanel);
    emojiPanel.hidden = false;
    if (emojiToggle) emojiToggle.setAttribute("aria-expanded", "true");
    renderEmojiGrid();
    positionPanel(emojiPanel, emojiToggle);
    if (emojiSearch) emojiSearch.focus();
  }

  function closeEmojiPanel() {
    if (!emojiPanel || emojiPanel.hidden) return;
    emojiPanel.hidden = true;
    emojiPanel.style.transform = "";
    emojiPanel.style.left = "";
    emojiPanel.style.top = "";
    emojiPanel.style.right = "";
    if (emojiToggle) emojiToggle.setAttribute("aria-expanded", "false");
    if (emojiSearch) emojiSearch.value = "";
    emojiCategory = EMOJI_CATEGORIES[0].id;
    if (emojiTabs) {
      emojiTabs.querySelectorAll("button").forEach(b =>
        b.classList.toggle("active", b.dataset.cat === emojiCategory));
    }
  }

  /* Insert `emoji` at the caret in SOURCE mode. The toolbar lives OUTSIDE
   * the editor, and the search box steals focus as the panel opens, so by
   * click time the CodeMirror selection is gone; we capture it on the
   * toggle's mousedown and restore it here, exactly as the link/image
   * actions pin their selection before replaceSelection. In WYSIWYG mode
   * CodeMirror is not the editor: hybrid.js listens on the same panel and
   * inserts into the DOM instead, so this path is source-only. */
  let savedEmojiSel = null;
  function insertEmoji(emoji) {
    if (savedEmojiSel) {
      NB.cmEditor.setSelection(savedEmojiSel.start, savedEmojiSel.end);
    }
    NB.cmEditor.replaceSelection(emoji, "caret");
    savedEmojiSel = null;
  }
  if (emojiToggle) emojiToggle.addEventListener("mousedown", () => {
    savedEmojiSel = sel();
  });

  /* Get the current selection as { start, end, text, value }. The
   * `start`/`end` fields are char offsets into the document
   * (matches the old textarea's `selectionStart`/`End` shape so the
   * action code below is symmetric). */
  function sel() {
    const s = NB.cmEditor.getSelection();
    return {
      start: s.from,
      end: s.to,
      text: s.text,
      value: NB.cmEditor.getValue(),
    };
  }

  /* Insert a registry example as a fenced block at the end of the
   * selection, then leave the caret after it. Items carry the exact
   * example label (several mermaid examples share one fence). */
  function insertExampleBlock(label) {
    const examples = (NB.blocks && NB.blocks.examples) ? NB.blocks.examples() : [];
    const ex = examples.find((item) => item.label === label);
    if (!ex) return;
    const { end, value } = sel();
    const insert = "\n```" + ex.lang + "\n" + ex.source + "\n```\n";
    const newDoc = value.slice(0, end) + insert + value.slice(end);
    NB.cmEditor.setValue(newDoc);
    // setValue keeps the vim-shaped buffer (the final newline is a line
    // terminator, not a caret position), so clamp to the body length.
    const bodyLen = newDoc.length - (newDoc.endsWith("\n") ? 1 : 0);
    const cursor = Math.min(end + insert.length, bodyLen);
    NB.cmEditor.setSelection(cursor, cursor);
  }

  function exampleButton(ex) {
    const b = document.createElement("button");
    b.className = "eb";
    b.dataset.act = "example-block";
    b.dataset.example = ex.label;
    b.textContent = ex.label;
    return b;
  }

  /* Build the example flyout from the shared blocks registry, flattened:
   * every example (including Mermaid's charts) is a row in one list. The
   * whole submenu row hides when no renderer has an example. */
  function buildExampleMenu() {
    if (!exampleMenu) return;
    const groups = (NB.blocks && NB.blocks.exampleGroups) ? NB.blocks.exampleGroups() : [];
    exampleMenu.innerHTML = "";
    for (const g of groups) {
      if (!g.items) {
        exampleMenu.appendChild(exampleButton(g));
        continue;
      }
      /* Mermaid's charts are flattened into the same flyout (no third level). */
      for (const ex of g.items) exampleMenu.appendChild(exampleButton(ex));
    }
    const outer = exampleMenu.closest(".eb-overflow");
    if (outer) outer.hidden = groups.length === 0;
  }

  /* Wrap the selection with `marker` on each side, or insert a
   * placeholder if no text is selected. */
  function wrap(marker, placeholder) {
    const { start, end, text } = sel();
    const ph = text || (placeholder || marker);
    const insert = marker + ph + marker;
    NB.cmEditor.replaceSelection(insert, "select");
  }

  /* Replace the whole-line block the selection covers. Returns the
   * range the new block occupies so the caller can re-select it. */
  function replaceLines(newLines) {
    const { start, end, value } = sel();
    const lineStart = value.lastIndexOf("\n", start - 1) + 1;
    const lineEndIdx = value.indexOf("\n", end);
    const lineEnd = lineEndIdx === -1 ? value.length : lineEndIdx;
    const block = value.slice(lineStart, lineEnd);
    const newBlock = newLines(block.split("\n")).join("\n");
    // CM6 has no direct "replace range" helper; setValue dispatches a
    // full doc change. The editbar acts one click at a time, so the
    // cost is fine.
    const newDoc = value.slice(0, lineStart) + newBlock + value.slice(lineEnd);
    NB.cmEditor.setValue(newDoc);
    NB.cmEditor.setSelection(lineStart, lineStart + newBlock.length);
  }

  /* Line-prefix action: operates on every line touched by the
   * selection, or the current line if no selection. Idempotent:
   * clicking the same heading twice removes the prefix. */
  function lineAction(prefix, detectRegex) {
    replaceLines(lines =>
      lines.every(l => detectRegex.test(l))
        ? lines.map(l => l.replace(detectRegex, ""))
        : lines.map(l => prefix + l));
  }

  /* The source-mode mirror of hybrid's per-item list model (see
   * setListItemType in hybrid.js). Each list button acts on the line the
   * caret is in, matching Word and Google Docs:
   *
   *   - pressing the line's own type (no checkbox) removes the marker;
   *   - pressing Task on a task line removes the marker;
   *   - otherwise the line is given the pressed type, converting between
   *     bullet/number and dropping any checkbox.
   *
   * Over a multi-line selection, if EVERY touched line is already
   * exactly the pressed type the whole block is unlisted; otherwise
   * every list line is set to the pressed type. Blank lines are left
   * alone.
   *
   * A leading "> " quote prefix is preserved, so a quoted list keeps its
   * quote (in hybrid a quoted list is a list inside a blockquote; the
   * two modes agree).
   *
   *   kind: "bullet" | "number" | "task" */
  const LIST_LINE_RE = /^(\s*)(?:>\s+)?([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?(.*)$/;
  const BLANK_LINE_RE = /^\s*$/;
  const QUOTE_PREFIX_RE = /^(\s*>\s+)/;

  function parseListLine(line) {
    const m = LIST_LINE_RE.exec(line);
    if (!m) return null;
    return {
      indent: m[1],
      marker: m[2],
      number: /^\d/.test(m[2]),
      checkbox: m[3] !== undefined,
      text: m[4],
      quote: QUOTE_PREFIX_RE.test(line),
    };
  }

  function isListKind(parsed, kind) {
    if (!parsed) return false;
    if (kind === "task") return parsed.checkbox;
    // A bullet/number line with a checkbox is a TASK, not that list
    // type, so pressing the plain type strips the checkbox instead of
    // toggling the line out of the list.
    if (kind === "number") return parsed.number && !parsed.checkbox;
    return !parsed.number && !parsed.checkbox;
  }

  /* Give a line the pressed type. The caller has already handled the
   * toggle-off case, so a line that already matches is left alone. A
   * leading quote prefix is preserved. */
  function setListLine(line, kind) {
    if (BLANK_LINE_RE.test(line)) return line;
    const q = QUOTE_PREFIX_RE.test(line) ? "> " : "";
    const p = parseListLine(line);
    if (!p) {
      // Not a list line: give it the pressed type.
      if (kind === "task") return line.replace(/^(\s*>?\s*)/, "$1- [ ] ");
      return q + (kind === "number" ? "1. " : "- ") + line;
    }
    if (kind === "task") {
      const marker = p.number ? p.marker : "-";
      return q + marker + " [ ] " + p.text;
    }
    if (kind === "number") return q + "1. " + p.text;
    return q + "- " + p.text;
  }

  /* The source-mode Quote button: "> " prefix on every touched line, or
   * strip it when the whole touched block is already quoted. This keeps a
   * quoted list as "> - item" (one quote, one list) and un-quotes it back
   * to "- item", matching hybrid's blockquote toggle. */
  function quoteAction() {
    replaceLines(lines => {
      const touched = lines.filter(l => !BLANK_LINE_RE.test(l));
      const allQuoted = touched.length > 0 &&
        touched.every(l => QUOTE_PREFIX_RE.test(l));
      if (allQuoted) return lines.map(l => l.replace(QUOTE_PREFIX_RE, ""));
      return lines.map(l =>
        BLANK_LINE_RE.test(l) || QUOTE_PREFIX_RE.test(l) ? l : "> " + l);
    });
  }

  function listAction(kind) {
    replaceLines(lines => {
      const touched = lines.filter(l => !BLANK_LINE_RE.test(l));
      // Toggle the block out of the list only when every non-blank line
      // is already exactly the pressed type.
      const allMatch = touched.length > 0 &&
        touched.every(l => isListKind(parseListLine(l), kind));
      return lines.map(l => {
        const p = parseListLine(l);
        if (allMatch) return p ? (p.quote ? "> " : "") + p.text : l;
        // In a mixed block, a line that already has the type keeps it;
        // only the others are set.
        if (isListKind(p, kind)) return l;
        return setListLine(l, kind);
      });
    });
  }

  /* --- source-mode list-item move -----------------------------------
   * The keyboard path for the hybrid list drag overlay (list-edit.js)
   * when the source editor is active, and the edit bar's List menu.
   * Moves the caret's list item -- its line plus every deeper-indented
   * continuation line, so a nested subtree rides along -- above the
   * previous / below the next sibling line at the same indent. A leading
   * "> " quote prefix is part of the indent key, so a quoted list keeps
   * its quote. No-op when the caret is not on a list line or the item is
   * already first / last. */

  /* Length of a line's leading whitespace plus any "> " quote prefixes:
   * the key that decides what counts as the same list level. Deeper
   * continuation lines and nested items score higher. */
  function linePrefixLen(line) {
    const m = line.match(/^(\s*(?:>\s*)*)/);
    return m ? m[1].length : 0;
  }

  /* The current line, its index in the document, and the document's
   * lines. */
  function currentLine() {
    const { start, value } = sel();
    const lineStart = value.lastIndexOf("\n", start - 1) + 1;
    const lineEndIdx = value.indexOf("\n", start);
    const lineEnd = lineEndIdx === -1 ? value.length : lineEndIdx;
    return {
      lines: value.split("\n"),
      idx: value.slice(0, lineStart).split("\n").length - 1,
      text: value.slice(lineStart, lineEnd),
    };
  }

  /* The extent of the item starting at `idx`: its own line plus every
   * following continuation line (deeper-indented, or a blank run that a
   * deeper-indented line follows). A trailing blank line is NOT part of
   * the block -- otherwise a move drags the file's final newline along
   * and inserts a spurious blank between items. */
  function itemBlockEnd(lines, idx) {
    const base = linePrefixLen(lines[idx]);
    let end = idx + 1;
    while (end < lines.length) {
      if (BLANK_LINE_RE.test(lines[end])) {
        let j = end;
        while (j < lines.length && BLANK_LINE_RE.test(lines[j])) j++;
        if (j < lines.length && linePrefixLen(lines[j]) > base) { end = j; continue; }
        break;
      }
      if (linePrefixLen(lines[end]) > base) { end++; continue; }
      break;
    }
    return end;
  }

  /* The previous / next same-level list line (with its own block
   * extent), scanning past deeper-indented lines; null at the list
   * edge. A same-indent line that is NOT a list line ends the list
   * scope, so a move never crosses an intervening paragraph or heading
   * into another source-separate list (§4.7.2 refuses that for the drag
   * path too). */
  function adjacentItem(lines, blockStart, blockEnd, dir) {
    const base = linePrefixLen(lines[blockStart]);
    const step = dir === "up" ? -1 : 1;
    for (let j = dir === "up" ? blockStart - 1 : blockEnd;
         j >= 0 && j < lines.length; j += step) {
      if (BLANK_LINE_RE.test(lines[j])) continue;
      const ind = linePrefixLen(lines[j]);
      if (ind < base) return null;
      if (ind === base) {
        return parseListLine(lines[j])
          ? { start: j, end: itemBlockEnd(lines, j) }
          : null;
      }
      // Deeper-indented: a continuation line of the neighbouring item.
    }
    return null;
  }

  /* Move the caret's list line up/down among its siblings. */
  function moveItemLine(dir) {
    const cur = currentLine();
    if (!parseListLine(cur.text)) return;
    const lines = cur.lines;
    const start = cur.idx;
    const end = itemBlockEnd(lines, start);
    const nb = adjacentItem(lines, start, end, dir);
    if (!nb) return;
    const block = lines.slice(start, end);
    const nbBlock = lines.slice(nb.start, nb.end);
    let newLines, newStart;
    if (dir === "up") {
      const between = lines.slice(nb.end, start);
      newLines = lines.slice(0, nb.start).concat(block, between, nbBlock,
        lines.slice(end));
      newStart = nb.start;
    } else {
      const between = lines.slice(end, nb.start);
      newLines = lines.slice(0, start).concat(nbBlock, between, block,
        lines.slice(nb.end));
      newStart = start + nbBlock.length + between.length;
    }
    NB.cmEditor.setValue(newLines.join("\n"));
    let off = 0;
    for (let i = 0; i < newStart; i++) off += newLines[i].length + 1;
    NB.cmEditor.setSelection(off, off + block.join("\n").length);
  }

  /* --- actions ------------------------------------------------------ */

  const PLACEHOLDER = {
    bold: "bold text", italic: "italic text", strike: "strikethrough",
    code: "code", link: "link text", image: "alt text",
  };
  const TODO_PLACEHOLDER = "todo";

  /* Shield link/image destinations, autolinks, and inline-code spans
   * from the inline-emphasis pass: a `*` or `_` inside a URL or a code
   * span is never formatting. One combined pass, so a span can never
   * nest inside another shield. Links and images are restored verbatim;
   * a code span comes back without its backticks. */
  const INLINE_SHIELD_RE =
    /`([^`]+)`|!?\[[^\]]*\]\([^)]*\)|!?\[[^\]]*\]\[[^\]]*\]|<[^>\s]+>/g;

  function stripInlineFormatting(line) {
    const shields = [];
    const masked = line.replace(INLINE_SHIELD_RE, (m, code) => {
      shields.push(code === undefined ? m : code);
      return "\u0000" + (shields.length - 1) + "\u0000";
    });
    const stripped = masked
      .replace(/\*\*(.+?)\*\*/g, "$1")
      .replace(/__(.+?)__/g, "$1")
      .replace(/~~([^~]+)~~/g, "$1")
      .replace(/\*([^*]+)\*/g, "$1")
      .replace(/(^|[^\w])_([^_]+)_(?!\w)/g, "$1$2");
    return stripped.replace(/\u0000(\d+)\u0000/g, (m, i) => shields[Number(i)]);
  }

  /* True when the line starting at `pos` sits inside an unclosed
   * ``` / ~~~ fence: a selection that begins mid-fence would otherwise
   * strip raw code. */
  function inOpenFence(value, pos) {
    let open = false;
    value.slice(0, pos).split("\n").forEach((l) => {
      if (/^\s{0,3}(```|~~~)/.test(l)) open = !open;
    });
    return open;
  }

  const actions = {
    bold:   () => wrap("**", PLACEHOLDER.bold),
    italic: () => wrap("*",  PLACEHOLDER.italic),
    strike: () => wrap("~~", PLACEHOLDER.strike),
    code:   () => wrap("`",  PLACEHOLDER.code),

    /* Inline todo marker: wrap the selection as `{{TODO: text}}` and
     * select the inner text so typing replaces it; with no selection,
     * insert `{{TODO: todo}}` and select the placeholder. */
    todo() {
      const { start, end, text } = sel();
      const escaped = (text && NB.todoMarkers && NB.todoMarkers.escapeText)
        ? NB.todoMarkers.escapeText(text) : "";
      const body = escaped || TODO_PLACEHOLDER;
      const prefix = "{{TODO: ";
      const insert = prefix + body + "}}";
      NB.cmEditor.replaceSelection(insert, null);
      const bodyStart = start + prefix.length;
      NB.cmEditor.setSelection(bodyStart, bodyStart + body.length);
    },

    h1: () => lineAction("# ",       /^#+\s/),
    h2: () => lineAction("## ",      /^#+\s/),
    h3: () => lineAction("### ",     /^#+\s/),
    h4: () => lineAction("#### ",    /^#+\s/),
    h5: () => lineAction("##### ",   /^#+\s/),
    h6: () => lineAction("###### ",  /^#+\s/),

    ul:    () => listAction("bullet"),
    ol:    () => listAction("number"),
    task:  () => listAction("task"),
    quote: () => quoteAction(),

    "list-move-up":   () => moveItemLine("up"),
    "list-move-down": () => moveItemLine("down"),

    /* Inline link: ask the user for the URL, then wrap. */
    link() {
      const { start, end, text } = sel();
      const label = text || PLACEHOLDER.link;
      const url = prompt("Link URL:", "https://");
      if (url === null) return;
      const insert = "[" + label + "](" + url + ")";
      NB.cmEditor.setSelection(start, end);   // ensure selection
      NB.cmEditor.replaceSelection(insert, "select");
    },
    image() {
      const { start, end, text } = sel();
      const alt = text || PLACEHOLDER.image;
      const url = prompt("Image URL:", "https://");
      if (url === null) return;
      const insert = "![" + alt + "](" + url + ")";
      NB.cmEditor.setSelection(start, end);
      NB.cmEditor.replaceSelection(insert, "select");
    },

    /* Toggle the emoji picker panel (populated by the wiring below). */
    emoji() {
      if (emojiPanel.hidden) openEmojiPanel();
      else closeEmojiPanel();
    },

    /* Fenced code block: act on the current line / selection. */
    codeblock() {
      const { start, end, text } = sel();
      const body = text || "code";
      const insert = "```\n" + body + "\n```";
      NB.cmEditor.setSelection(start, end);
      NB.cmEditor.replaceSelection(insert, "select");
    },

    /* Horizontal rule on its own line. */
    hr() {
      const { start, value } = sel();
      const lineStart = value.lastIndexOf("\n", start - 1) + 1;
      const before = value.slice(0, lineStart);
      const after  = value.slice(lineStart);
      const sep = (after.startsWith("\n") || before.endsWith("\n") || before === "") ? "" : "\n";
      const insert = sep + "\n---\n";
      const newDoc = before + insert + after;
      NB.cmEditor.setValue(newDoc);
      // Place cursor right after the inserted rule.
      const cursor = before.length + insert.length;
      NB.cmEditor.setSelection(cursor, cursor);
    },

    /* Tiny GFM table with a 2-col header the user can edit. */
    table() {
      const { start, end, value } = sel();
      const insert =
        "\n| Column 1 | Column 2 |\n" +
        "| --- | --- |\n" +
        "| cell | cell |\n";
      // Insert at the end of the current selection.
      const newDoc = value.slice(0, end) + insert + value.slice(end);
      NB.cmEditor.setValue(newDoc);
      // Place cursor right after the inserted table. The final newline is
      // a line terminator in the editor's vim-shaped buffer, so clamp.
      const bodyLen = newDoc.length - (newDoc.endsWith("\n") ? 1 : 0);
      const cursor = Math.min(end + insert.length, bodyLen);
      NB.cmEditor.setSelection(cursor, cursor);
    },

    /* Undo / Redo: CM6 has its own history (in basicSetup). We
     * dispatch via @codemirror/commands' undo/redo. The simplest
     * way: call the CM6 helpers on the view. */
    undo() {
      const v = NB.cmEditor.view();
      if (v && window.CM6) {
        window.CM6.undo(v);
        v.focus();
      }
    },
    redo() {
      const v = NB.cmEditor.view();
      if (v && window.CM6) {
        window.CM6.redo(v);
        v.focus();
      }
    },

    /* Strip block prefixes and inline emphasis from every selected
     * line (or the current line). Fences carry content, not styling, so
     * a fenced line and everything up to its closing fence are left
     * untouched, including a selection that starts inside an open fence;
     * links and images are left in place too. */
    clear() {
      const { start, end, value } = sel();
      const lineStart = value.lastIndexOf("\n", start - 1) + 1;
      const lineEndIdx = value.indexOf("\n", end);
      const lineEnd = lineEndIdx === -1 ? value.length : lineEndIdx;
      const block = value.slice(lineStart, lineEnd);
      let inFence = inOpenFence(value, lineStart);
      const stripped = block.split("\n").map(l => {
        if (/^\s{0,3}(```|~~~)/.test(l)) { inFence = !inFence; return l; }
        if (inFence) return l;
        // Block prefixes. Task before the generic marker so "- [ ] x"
        // clears to "x", not "[ ] x".
        const plain = l
          .replace(/^\s{0,3}#{1,6}\s+/, "")
          .replace(/^\s{0,3}>\s?/, "")
          .replace(/^\s{0,3}([-*+])\s+\[[ xX]\]\s+/, "")
          .replace(/^\s{0,3}([-*+]|\d+\.)\s+/, "");
        return stripInlineFormatting(plain);
      }).join("\n");
      const newDoc = value.slice(0, lineStart) + stripped + value.slice(lineEnd);
      NB.cmEditor.setValue(newDoc);
      NB.cmEditor.setSelection(lineStart, lineStart + stripped.length);
    },

    /* --- table operations (markdown source) ---------------------- */

    /* Find the markdown table block that contains the cursor, and
     * return { start, end, lines, rowIdx, colIdx } where lines is the
     * array of raw table lines and rowIdx/colIdx locate the cursor's
     * cell. Returns null if the cursor isn't inside a table. */
    _tableAt() {
      const { start, value } = sel();
      const lineStart = value.lastIndexOf("\n", start - 1) + 1;
      const lineEndIdx = value.indexOf("\n", start);
      const lineEnd = lineEndIdx === -1 ? value.length : lineEndIdx;
      const curLine = value.slice(lineStart, lineEnd);
      if (!/^\s*\|.*\|/.test(curLine)) return null;
      // Walk up to find the first table line. headerStart - 1 is this
      // line's own leading newline, so the previous line ends there and
      // starts after the newline before it.
      let headerStart = lineStart;
      while (headerStart > 0) {
        const prevEnd = headerStart - 1;
        const p = value.lastIndexOf("\n", prevEnd - 1);
        const prevLine = value.slice(p + 1, prevEnd);
        if (!/^\s*\|.*\|/.test(prevLine)) break;
        headerStart = p + 1;
      }
      // Walk down to find the last table line.
      let tableEnd = lineEnd;
      let nextStart = lineEndIdx === -1 ? value.length : lineEndIdx + 1;
      while (nextStart < value.length) {
        const n = value.indexOf("\n", nextStart);
        const nextLine = value.slice(nextStart, n === -1 ? value.length : n);
        if (!/^\s*\|.*\|/.test(nextLine)) break;
        tableEnd = n === -1 ? value.length : n;
        nextStart = n + 1;
      }
      const block = value.slice(headerStart, tableEnd);
      const lines = block.split("\n");
      // Derive the row from the caret offset: matching the caret line's
      // text against `lines` picks the first of any duplicate rows.
      const rowIdx = Math.max(0, value.slice(headerStart, start).split("\n").length - 1);
      // Column index: count pipes before the cursor on the current line.
      const before = value.slice(lineStart, start);
      const colIdx = Math.max(0, (before.match(/\|/g) || []).length - 1);
      return { start: headerStart, end: tableEnd, lines, rowIdx, colIdx };
    },

    /* Split a table line into its cells (trimmed, without leading/trailing |). */
    _splitCells(line) {
      const s = line.trim();
      const inner = s.replace(/^\|/, "").replace(/\|$/, "");
      return inner.split("|").map((c) => c.trim());
    },

    /* Rebuild a table line from cells, preserving the original
     * leading/trailing pipe style. */
    _joinCells(cells, original) {
      const lead = /^\s*\|/.test(original) ? "|" : "";
      const trail = /\|\s*$/.test(original) ? "|" : "";
      return lead + cells.join(" | ") + trail;
    },

    /* Rewrite the table block under the cursor with new lines. */
    _rewriteTable(newLines) {
      const t = actions._tableAt();
      if (!t) return;
      const { value } = sel();
      const newBlock = newLines.join("\n");
      const newDoc = value.slice(0, t.start) + newBlock + value.slice(t.end);
      NB.cmEditor.setValue(newDoc);
      NB.cmEditor.setSelection(t.start, t.start + newBlock.length);
    },

    "table-row-above"() {
      const t = actions._tableAt();
      if (!t) return;
      const lines = t.lines.slice();
      const idx = t.rowIdx;
      if (idx <= 0) return; // can't insert above the header
      const cells = actions._splitCells(lines[idx]);
      lines.splice(idx, 0, actions._joinCells(cells.map(() => "cell"), lines[idx]));
      actions._rewriteTable(lines);
    },
    "table-row-below"() {
      const t = actions._tableAt();
      if (!t) return;
      const lines = t.lines.slice();
      const idx = t.rowIdx;
      if (idx <= 0) return;
      const cells = actions._splitCells(lines[idx]);
      lines.splice(idx + 1, 0, actions._joinCells(cells.map(() => "cell"), lines[idx]));
      actions._rewriteTable(lines);
    },
    "table-row-delete"() {
      const t = actions._tableAt();
      if (!t) return;
      const lines = t.lines.slice();
      const idx = t.rowIdx;
      if (idx <= 0) return; // don't delete the header
      if (lines.length <= 2) return; // only header + one row left
      lines.splice(idx, 1);
      actions._rewriteTable(lines);
    },
    "table-col-left"() {
      const t = actions._tableAt();
      if (!t) return;
      const lines = t.lines.map((line, i) => {
        if (i === 1) return line; // separator row unchanged
        const cells = actions._splitCells(line);
        cells.splice(t.colIdx, 0, "cell");
        return actions._joinCells(cells, line);
      });
      actions._rewriteTable(lines);
    },
    "table-col-right"() {
      const t = actions._tableAt();
      if (!t) return;
      const lines = t.lines.map((line, i) => {
        if (i === 1) return line;
        const cells = actions._splitCells(line);
        cells.splice(t.colIdx + 1, 0, "cell");
        return actions._joinCells(cells, line);
      });
      actions._rewriteTable(lines);
    },
    "table-col-delete"() {
      const t = actions._tableAt();
      if (!t) return;
      const lines = t.lines.map((line, i) => {
        if (i === 1) return line;
        const cells = actions._splitCells(line);
        if (cells.length <= 1) return line;
        cells.splice(t.colIdx, 1);
        return actions._joinCells(cells, line);
      });
      actions._rewriteTable(lines);
    },
    "table-header"() {
      const t = actions._tableAt();
      if (!t) return;
      const lines = t.lines.slice();
      // Toggle: if the separator row exists, remove it (header becomes body);
      // otherwise insert one after the first row.
      const sepIdx = lines.findIndex((l) => /^\s*\|?[\s:|-]+\|?\s*$/.test(l) && l.includes("-"));
      if (sepIdx !== -1) {
        lines.splice(sepIdx, 1);
      } else {
        const cells = actions._splitCells(lines[0]);
        lines.splice(1, 0, "| " + cells.map(() => "---").join(" | ") + " |");
      }
      actions._rewriteTable(lines);
    },
    "table-delete"() {
      const t = actions._tableAt();
      if (!t) return;
      const { value } = sel();
      const newDoc = value.slice(0, t.start) + value.slice(t.end);
      NB.cmEditor.setValue(newDoc);
      NB.cmEditor.setSelection(t.start, t.start);
    },
  };

  /* --- visibility / wiring ---------------------------------------- */

  /* Source (Vim) mode hides the toolbar in the CodeMirror source editor
   * only: vim users drive that editor from the keyboard and save/quit with
   * :w / :q (see vimnav). Source (plain) and Hybrid WYSIWYG keep the bar.
   * The editing context is recorded from show("<source"|"hybrid">) and
   * the vim state is read from the viewer's mode, so an in-place variant
   * switch refreshes without the caller re-showing. */
  let wantsVisible = false;
  let context = "source";   // "source" (CM6) | "hybrid" (WYSIWYG)
  function refresh() {
    const mode = (NB.viewer && NB.viewer.getEditMode)
      ? NB.viewer.getEditMode() : null;
    bar.hidden = !wantsVisible ||
      (context === "source" && mode === "source-vim");
    if (bar.hidden) closeAllMenus();
    else reflowOverflow();
  }
  function show(ctx) { if (ctx) context = ctx; wantsVisible = true; refresh(); }
  function hide() { wantsVisible = false; refresh(); }

  /* Emoji panel wiring: tabs switch category, the grid emits the chosen
   * emoji, and the search box filters across every category. Buttons are
   * created per render, so the grid is delegated. */
  buildExampleMenu();
  buildEmojiTabs();
  if (emojiTabs) emojiTabs.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-cat]");
    if (!b) return;
    emojiCategory = b.dataset.cat;
    if (emojiSearch) emojiSearch.value = "";
    emojiTabs.querySelectorAll("button").forEach(x =>
      x.classList.toggle("active", x.dataset.cat === emojiCategory));
    renderEmojiGrid();
    if (emojiSearch) emojiSearch.focus();
  });
  if (emojiSearch) emojiSearch.addEventListener("input", renderEmojiGrid);
  if (emojiGrid) emojiGrid.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-emoji]");
    if (!b) return;
    insertEmoji(b.dataset.emoji);
    closeEmojiPanel();
  });

  /* Close menus before an action runs. This listener is on the bar in the
   * capture phase: hybrid.js claims some acts on the same node with
   * stopPropagation(), which does not stop other listeners on the same node. */
  bar.addEventListener("click", (e) => {
    const trigger = e.target.closest("button[data-act]");
    const act = trigger ? trigger.dataset.act : "";
    if (e.target.closest(".eb-emoji-panel")) return;
    const menu = e.target.closest(".eb-menu");
    if (menu) {
      if (act === "example-menu" || act === "table-menu") return;
      if (menu === exampleMenu || menu === tableMenu) {
        closeFlyouts();
        if (isInMore(menu) && moreMenu) closeMenuPanel(moreMenu);
      } else {
        closeMenuPanel(menu);
      }
      return;
    }
    if (act === "heading-menu" || act === "more-menu" || act === "emoji") return;
    closeAllMenus();
  }, true);

  bar.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-act]");
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === "heading-menu") { toggleTopMenu(headingMenu, btn); return; }
    if (act === "list-menu") { toggleTopMenu(listMenu, btn); return; }
    if (act === "more-menu") { toggleTopMenu(moreMenu, btn); return; }
    if (act === "example-menu") { toggleSubmenu(exampleMenu, btn); return; }
    if (act === "table-menu") { toggleSubmenu(tableMenu, btn); return; }
    if (act === "example-block") {
      insertExampleBlock(btn.dataset.example);
      closeAllMenus();
      return;
    }
    const fn = actions[act];
    if (fn) fn();
  });

  document.addEventListener("click", (e) => {
    const open = [headingMenu, listMenu, moreMenu, exampleMenu, tableMenu, emojiPanel]
      .filter((p) => p && !p.hidden);
    if (!open.length) return;
    open.forEach((p) => {
      const wrap = p.closest(".eb-overflow, .eb-submenu, .eb-emoji-wrap") || p.parentElement;
      if (wrap && !wrap.contains(e.target)) {
        if (p === emojiPanel) closeEmojiPanel();
        else closeMenuPanel(p);
      }
    });
  });

  /* A resize re-wraps the bar, so an open panel can lose the edge it was
   * clamped to. Re-fit whichever panel is showing. */
  window.addEventListener("resize", () => {
    reflowOverflow();
    [headingMenu, listMenu, moreMenu, exampleMenu, tableMenu, emojiPanel].forEach((p) => {
      if (p && !p.hidden) positionPanel(p, panelTrigger(p));
    });
  });

  /* The Ctrl/Cmd+B and Ctrl/Cmd+I keyboard shortcuts are bound
   * via cm-bridge.js's Prec.high keymap on the CM view (so they
   * work even when the vim keymap is active). We don't need a
   * keydown listener here anymore. */

  /* Bar menus: role=menu, direct rows are menuitems; focus moves to the
   * first enabled row on open; arrows walk direct rows; ArrowRight opens a
   * submenu; ArrowLeft / Esc in a submenu returns to its row; Esc closes
   * the panel and focuses the trigger; Tab closes. */
  function syncMenuRoles(panel) {
    if (!panel) return;
    panel.setAttribute("role", "menu");
    directRows(panel).forEach((b) => {
      if (b.id === "hybrid-debug-btn") b.setAttribute("role", "menuitemcheckbox");
      else b.setAttribute("role", "menuitem");
      if (b.hasAttribute("aria-haspopup")) {
        if (!b.hasAttribute("aria-expanded")) b.setAttribute("aria-expanded", "false");
      }
    });
  }

  function wireBarMenu(panel) {
    if (!panel) return;
    syncMenuRoles(panel);
    panel.addEventListener("keydown", (e) => {
      if (e.target.closest(".eb-menu") !== panel) return;
      const list = menuItems(panel);
      if (!list.length) return;
      const i = list.indexOf(document.activeElement);
      const isSub = isInMore(panel);
      let next = null;
      if (e.key === "ArrowDown") next = list[(i + 1) % list.length];
      else if (e.key === "ArrowUp") next = list[(i - 1 + list.length) % list.length];
      else if (e.key === "Home") next = list[0];
      else if (e.key === "End") next = list[list.length - 1];
      else if (e.key === "ArrowRight") {
        const row = document.activeElement;
        if (row && row.getAttribute("aria-haspopup") === "true") {
          const fly = row.parentElement && row.parentElement.querySelector(".eb-menu");
          if (fly) { e.preventDefault(); closeFlyouts(fly); showMenuPanel(fly, row); }
        }
        return;
      } else if (e.key === "ArrowLeft" && isSub) {
        e.preventDefault();
        e.stopPropagation();
        closeMenuPanel(panel);
        const trig = panelTrigger(panel);
        if (trig) trig.focus({ preventScroll: true });
        return;
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeMenuPanel(panel);
        const trig = panelTrigger(panel);
        if (trig) trig.focus({ preventScroll: true });
        return;
      } else if (e.key === "Tab") {
        closeAllMenus();
        return;
      }
      if (next) { e.preventDefault(); next.focus(); }
    });
  }
  [headingMenu, listMenu, moreMenu, exampleMenu, tableMenu].forEach(wireBarMenu);

  /* The bar can change size without a window resize (the phone's edit-open
   * class, font scale, Save appearing); re-run the overflow pass then. */
  if (typeof ResizeObserver !== "undefined" && bar) {
    let roFrame = 0;
    const ro = new ResizeObserver(() => {
      if (roFrame) return;
      roFrame = requestAnimationFrame(() => {
        roFrame = 0;
        reflowOverflow();
      });
    });
    ro.observe(bar);
  }

  NB.editbar = { show, hide, refresh, reflow: reflowOverflow, actions, closeEmoji: closeEmojiPanel };
})();
