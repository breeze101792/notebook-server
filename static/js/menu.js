/* menu.js -- shared right-click context-menu module (NB.menu).
 *
 * One singleton <div id="nb-menu" class="context-menu"> on document.body,
 * one renderer for descriptor arrays, one close dispatcher. Surfaces own
 * *when* a menu opens, *what* its items are, and the element that counts
 * as "inside" for close-on-right-click; this module owns building,
 * positioning, closing, and keyboard handling.
 */
(function () {
  "use strict";
  window.NB = window.NB || {};

  const MENU_ID = "nb-menu";
  const MENU_CLASS = "context-menu";
  const VIEWPORT_EDGE = 10;      // px kept between any panel and the viewport
  const FLYOUT_SEAM = 4;         // = --space-1; the flyout/item overlap (§5.1)
  const FLYOUT_TOP = 5;          // the flyout's vertical offset from its item
  const FLYOUT_MAX_WIDTH = 260;  // = style.css:10273; a longer label clips
  const PHONE_SUBMENU_CHEVRON = "\u203A";

  const el = document.createElement("div");
  el.id = MENU_ID;
  el.className = MENU_CLASS;
  el.hidden = true;
  document.body.appendChild(el);

  // { owner, scope, anchorX, anchorY, onClose } of the open menu; null while
  // closed. `scope` is the element a right-click must land inside to leave the
  // menu open; the anchor is where it was opened, for re-place on resize.
  let state = null;

  // Phone drill-in stack: [{ items, label }] from the root level to the
  // level showing. Empty while closed or on desktop.
  let levels = [];

  // Flyout entry grace, keyed by submenu button: { x, y, near, flipped, top,
  // bottom } of the triangle between the pointer's exit point and the flyout's
  // near edge. A pointer heading for a lower flyout row leaves the item through
  // its bottom edge while still outside the flyout's column; inside the
  // triangle the flyout stays open. `graceMove` is the listener while armed.
  const graces = new Map();
  let graceMove = null;

  /* --- public API --------------------------------------------------- */

  function open(opts) {
    const owner = opts.owner;
    const scope = opts.scope;
    const items = opts.items;
    validateOptions(opts);
    validateItems(items);

    // A menu opened over another one closes the first with the "outside"
    // reason, so its owner can clear the state it set on the trigger.
    if (!el.hidden) close(undefined, "outside");
    retireAllGraces();

    el.innerHTML = "";
    const phone = phoneMode();
    el.hidden = false;
    if (phone) {
      levels = [{ items: items, label: typeof opts.label === "string" ? opts.label : "" }];
      renderPhoneLevel(el, 0, opts.x, opts.y);
    } else {
      buildItems(el, items);
      el.scrollTop = 0;
      placePanel(el, opts.x, opts.y);
      el.setAttribute("role", "menu");
    }

    // The accessible name belongs to the surface that opened the menu; the
    // singleton is shared, so a fixed label would misname the other menus.
    const label = typeof opts.label === "string" ? opts.label : "";
    if (label) el.setAttribute("aria-label", label);
    else el.removeAttribute("aria-label");

    state = {
      owner,
      scope,
      label,
      anchorX: opts.x,
      anchorY: opts.y,
      onClose: typeof opts.onClose === "function" ? opts.onClose : null,
    };

    // The menu can open under a stationary pointer. Show that row's flyout
    // without waiting for mouseenter; it is placed in the same task.
    const hovered = phone ? null : el.querySelector("button.submenu:hover");
    if (hovered) openOnly(hovered);
    if (opts.focusFirst) {
      const first = el.querySelector("button:not([disabled])");
      if (first) {
        first.focus({ preventScroll: true });
        revealInPanel(first);
      }
    }
  }

  // `owner` restricts the close to a surface's own menu; `reason` is the
  // single dispatcher's account of why it closed: an Escape press ("esc"),
  // a picked item ("pick"), or anything else ("outside", the default).
  function close(owner, reason) {
    if (el.hidden) return;
    if (owner != null && (!state || state.owner !== owner)) return;
    el.hidden = true;
    levels = [];
    el.querySelectorAll(".submenu.open").forEach((s) => s.classList.remove("open"));
    retireAllGraces();
    const finished = state;
    state = null;
    if (finished && finished.onClose) finished.onClose(reason || "outside");
  }

  /* --- phone presentation ------------------------------------------- */

  function phoneMode() {
    return !!(window.NB && NB.mobile && typeof NB.mobile.isOn === "function" && NB.mobile.isOn());
  }

  /* Render one phone level into the panel. A child level starts with a Back
   * row that returns to the parent and restores focus to the item that
   * opened it; a submenu replaces the panel instead of opening a flyout. */
  function renderPhoneLevel(panel, index, anchorX, anchorY) {
    const level = levels[index];
    if (!level) return;
    panel.innerHTML = "";
    panel.setAttribute("role", "menu");
    if (index > 0) {
      const back = document.createElement("button");
      back.type = "button";
      back.className = "menu-back";
      back.textContent = "\u2039 " + (level.parentLabel || "");
      back.addEventListener("click", (e) => {
        e.stopPropagation();
        panel.innerHTML = "";
        const popped = levels.pop();
        renderPhoneLevel(panel, index - 1, anchorX, anchorY);
        const opener = Array.from(panel.querySelectorAll("button")).find(
          (b) => b.textContent.indexOf(popped.parentLabel || "") === 0);
        if (opener) opener.focus({ preventScroll: true });
      });
      panel.appendChild(back);
    }
    for (const item of level.items || []) {
      if (item.separator) { panel.appendChild(document.createElement("hr")); continue; }
      if (item.submenu) { panel.appendChild(buildPhoneSubmenu(item, index, anchorX, anchorY)); continue; }
      panel.appendChild(buildButton(item));
    }
    panel.scrollTop = 0;
    if (typeof anchorX === "number" && typeof anchorY === "number") {
      placePanel(panel, anchorX, anchorY);
    }
  }

  function buildPhoneSubmenu(item, index, anchorX, anchorY) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = item.label;
    const chev = document.createElement("span");
    chev.className = "menu-chevron";
    chev.setAttribute("aria-hidden", "true");
    chev.textContent = PHONE_SUBMENU_CHEVRON;
    btn.appendChild(chev);
    if (item.disabled) {
      btn.disabled = true;
      btn.setAttribute("aria-disabled", "true");
      if (item.title) btn.title = item.title;
      return btn;
    }
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      levels = levels.slice(0, index + 1);
      levels.push({ items: item.submenu, label: item.label, parentLabel: item.label });
      renderPhoneLevel(el, index + 1, anchorX, anchorY);
      const first = el.querySelector("button:not([disabled])");
      if (first) first.focus({ preventScroll: true });
    });
    return btn;
  }

  /* --- placement ---------------------------------------------------- */

  // The panel opens right/down from the anchor. When that side does not fit it
  // flips left/up, so the anchor sits on its bottom-right corner; only when
  // neither side fits is it clamped into the viewport.
  function placePanel(panel, x, y) {
    const vw = window.innerWidth, vh = window.innerHeight;
    panel.style.maxWidth = (vw - 2 * VIEWPORT_EDGE) + "px";
    panel.style.maxHeight = (vh - 2 * VIEWPORT_EDGE) + "px";
    const w = panel.offsetWidth, h = panel.offsetHeight;
    const left = (w <= vw - VIEWPORT_EDGE - x) ? x : x - w;
    const top = (h <= vh - VIEWPORT_EDGE - y) ? y : y - h;
    panel.style.left = Math.max(VIEWPORT_EDGE,
      Math.min(left, vw - w - VIEWPORT_EDGE)) + "px";
    panel.style.top = Math.max(VIEWPORT_EDGE,
      Math.min(top, vh - h - VIEWPORT_EDGE)) + "px";
  }

  // A flyout prefers the side away from its owning panel; a nested flyout
  // inherits the parent's side so a cascade does not zig-zag. If that side
  // does not fit it flips; if neither fits it is clamped, seam included.
  function placeFlyout(wrap) {
    const fly = wrap.querySelector(":scope > ." + MENU_CLASS);
    if (!fly) return;
    const vw = window.innerWidth, vh = window.innerHeight;
    fly.style.maxWidth = Math.min(FLYOUT_MAX_WIDTH, vw - 2 * VIEWPORT_EDGE) + "px";
    fly.style.maxHeight = (vh - 2 * VIEWPORT_EDGE) + "px";
    // Measure before any position is applied.
    const w = fly.offsetWidth, h = fly.offsetHeight;
    const item = wrap.getBoundingClientRect();
    const rightSide = item.right - FLYOUT_SEAM;
    const leftSide = item.left + FLYOUT_SEAM;
    const rightFits = rightSide + w <= vw - VIEWPORT_EDGE;
    const leftFits = leftSide - w >= VIEWPORT_EDGE;
    const preferLeft = wrap.parentElement.classList.contains("flip");
    let flip;
    if (rightFits && leftFits) flip = preferLeft;
    else flip = leftFits || (!rightFits && !leftFits && item.left > vw - item.right);
    // The item carries the marker state; the flyout carries the cascade state
    // its own nested items read.
    wrap.classList.toggle("flip", flip);
    fly.classList.toggle("flip", flip);
    fly.style.left = Math.max(VIEWPORT_EDGE, Math.min(
      flip ? leftSide - w : rightSide, vw - w - VIEWPORT_EDGE)) + "px";
    fly.style.top = Math.max(VIEWPORT_EDGE,
      Math.min(item.top - FLYOUT_TOP, vh - h - VIEWPORT_EDGE)) + "px";
  }

  // Keep a focused row visible inside its own panel. scrollIntoView is wrong
  // here: a focused row inside a fixed flyout is still a DOM descendant of the
  // panel, so it would scroll the panel and detach the flyout.
  function revealInPanel(node) {
    const panel = node.closest("." + MENU_CLASS);
    if (!panel || !panel.clientHeight) return;
    const top = node.offsetTop;
    const bottom = top + node.offsetHeight;
    if (top < panel.scrollTop) panel.scrollTop = top;
    else if (bottom > panel.scrollTop + panel.clientHeight) {
      panel.scrollTop = bottom - panel.clientHeight;
    }
  }

  // Re-place every open flyout, outermost first, so a nested flyout measures
  // its item after the level that holds it has moved.
  function placeOpenFlyouts() {
    const walk = (panel) => {
      const box = panel.getBoundingClientRect();
      for (const wrap of Array.from(panel.children)) {
        if (wrap.tagName !== "BUTTON" || !wrap.classList.contains("submenu") ||
            !wrap.classList.contains("open")) continue;
        const fly = wrap.querySelector(":scope > ." + MENU_CLASS);
        const item = wrap.getBoundingClientRect();
        if (!fly || item.bottom <= box.top || item.top >= box.bottom) {
          closeFlyout(wrap);
          continue;
        }
        placeFlyout(wrap);
        walk(fly);
      }
    };
    walk(el);
  }

  function closeFlyout(wrap) {
    const fly = wrap.querySelector(":scope > ." + MENU_CLASS);
    const hadFocus = !!fly && fly.contains(document.activeElement);
    for (const nested of wrap.querySelectorAll(".submenu.open")) {
      closeFlyout(nested);
    }
    wrap.classList.remove("open");
    retireGrace(wrap);
    // Hiding the flyout would drop focus to <body>; return it to the item.
    if (hadFocus) {
      wrap.focus({ preventScroll: true });
      revealInPanel(wrap);
    }
  }

  /* --- flyout entry grace ------------------------------------------- */

  // One listener while at least one grace is armed; nothing runs otherwise.
  function trackGrace(e) {
    for (const [wrap, g] of Array.from(graces)) {
      const reached = g.flipped ? e.clientX <= g.near : e.clientX >= g.near;
      if (reached && e.clientY >= g.top && e.clientY <= g.bottom) {
        // Reached the flyout's column: its own hover takes over.
        retireGrace(wrap);
        continue;
      }
      if (inGrace(g, e.clientX, e.clientY)) continue;
      retireGrace(wrap);
      wrap.classList.remove("open");
    }
  }

  // Point-in-triangle by the sign of three cross products.
  function inGrace(g, x, y) {
    const side = (ax, ay, bx, by) => (x - bx) * (ay - by) - (ax - bx) * (y - by);
    const d1 = side(g.x, g.y, g.near, g.top);
    const d2 = side(g.near, g.top, g.near, g.bottom);
    const d3 = side(g.near, g.bottom, g.x, g.y);
    const neg = d1 < 0 || d2 < 0 || d3 < 0;
    const pos = d1 > 0 || d2 > 0 || d3 > 0;
    return !(neg && pos);
  }

  function armGrace(wrap, e) {
    // Touch has no travel to protect, and a stale grace would clear the
    // flyout a later tap opens.
    if (e.pointerType === "touch") return;
    const fly = wrap.querySelector("." + MENU_CLASS);
    if (!fly) return;
    const box = fly.getBoundingClientRect();
    const flipped = wrap.classList.contains("flip");
    const near = flipped ? box.right : box.left;
    // A hidden flyout measures 0; a triangle with no width has no interior.
    if (!box.width) return;
    // The pointer already sits in the flyout's column: moving down enters it.
    if (flipped ? near >= e.clientX : near <= e.clientX) return;
    // A deeper flyout cannot outlive the level that anchors it.
    for (const nested of fly.querySelectorAll("button.submenu")) {
      closeFlyout(nested);
    }
    graces.set(wrap, {
      x: e.clientX,
      y: e.clientY,
      near,
      flipped,
      top: box.top,
      bottom: box.bottom,
    });
    if (!graceMove) {
      graceMove = trackGrace;
      document.addEventListener("pointermove", graceMove, true);
    }
  }

  function retireGrace(wrap) {
    graces.delete(wrap);
    if (!graces.size && graceMove) {
      document.removeEventListener("pointermove", graceMove, true);
      graceMove = null;
    }
  }

  function retireAllGraces() {
    for (const wrap of Array.from(graces.keys())) retireGrace(wrap);
  }

  /* --- rendering ---------------------------------------------------- */

  function validateItems(items) {
    for (const item of items || []) {
      if (item.separator) continue;
      if (item.submenu) { validateItems(item.submenu); continue; }
      if (item.disabled) continue;
      if (typeof item.handler !== "function") {
        throw new TypeError("Context-menu item needs a handler: " + String(item.label));
      }
    }
  }

  function validateOptions(opts) {
    if (!opts || typeof opts.owner !== "string") {
      throw new TypeError("Context-menu open() needs a string owner");
    }
    if (typeof opts.x !== "number" || !Number.isFinite(opts.x) ||
        typeof opts.y !== "number" || !Number.isFinite(opts.y)) {
      throw new TypeError("Context-menu open() needs finite x/y coordinates");
    }
    if (!opts.scope || typeof opts.scope.contains !== "function") {
      throw new TypeError("Context-menu open() needs a scope element");
    }
  }

  function buildItems(parent, items) {
    for (const item of items || []) {
      if (item.separator) { parent.appendChild(document.createElement("hr")); continue; }
      if (item.submenu) { parent.appendChild(buildSubmenu(item)); continue; }
      parent.appendChild(buildButton(item));
    }
  }

  function buildButton(item) {
    const btn = document.createElement("button");
    // The optional palette swatch leads the label (context-menus.md §2.2.1).
    if (item.swatch) btn.appendChild(buildSwatch(item.swatch));
    else if (item.rainbowSwatch) btn.appendChild(buildRainbowSwatch());
    btn.appendChild(document.createTextNode(item.label));
    if (item.danger) btn.classList.add("danger");
    if (item.disabled) {
      // Disabled entries advertise an unavailable command; they carry the
      // reason and never fire (no click listener attached).
      btn.disabled = true;
      btn.setAttribute("aria-disabled", "true");
      if (item.title) btn.title = item.title;
    } else {
      btn.addEventListener("click", (e) => { e.stopPropagation(); close(undefined, "pick"); item.handler(); });
    }
    appendKbd(btn, item.kbd);
    return btn;
  }

  /* An 8 px dot in the item's colour: a preset id, a custom pair, or the older
   * bare id. Presentation only. Empty and hidden from the tree, so the row's
   * name stays exactly its label. */
  function buildSwatch(spec) {
    const dot = document.createElement("span");
    dot.className = "menu-swatch";
    dot.setAttribute("aria-hidden", "true");
    if (NB.tags && NB.tags.paint) NB.tags.paint(dot, spec);
    else if (typeof spec === "string") dot.dataset.tagColor = spec;
    return dot;
  }

  /* The Custom… row's dot: the picker's ring, not a stored value. */
  function buildRainbowSwatch() {
    const dot = document.createElement("span");
    dot.className = "menu-swatch menu-swatch--rainbow";
    dot.setAttribute("aria-hidden", "true");
    return dot;
  }

  function buildSubmenu(item) {
    const wrap = document.createElement("button");
    wrap.className = "submenu";
    wrap.textContent = item.label;
    appendKbd(wrap, item.kbd);
    const fly = document.createElement("div");
    fly.className = MENU_CLASS;
    fly.hidden = false;   // CSS shows the flyout via .submenu:hover / .open
    buildItems(fly, item.submenu);
    wrap.appendChild(fly);
    if (item.disabled) {
      // A disabled parent advertises an unavailable command: native
      // disabled keeps it out of the arrow walk, and its reason stays on
      // the title. No click handler.
      wrap.disabled = true;
      wrap.setAttribute("aria-disabled", "true");
      if (item.title) wrap.title = item.title;
      return wrap;
    }
    // Hover opens the flyout at once. `.open` is what survives the pointer
    // leaving the item through its bottom edge, where :hover alone drops.
    wrap.addEventListener("mouseenter", () => {
      retireGrace(wrap);
      openOnly(wrap);
    });
    wrap.addEventListener("pointerleave", (e) => {
      if (wrap.classList.contains("open")) armGrace(wrap, e);
    });
    // Click opens, never toggles: hover has already set `.open`, so a toggle
    // would close what the pointer just opened, and phones fire mouseenter
    // before click.
    wrap.addEventListener("click", (e) => {
      e.stopPropagation();
      retireGrace(wrap);
      openOnly(wrap);
    });
    return wrap;
  }

  /* Open `wrap` and close the flyouts beside it in the same panel. Ancestors
   * stay open: the hybrid prose menu nests two levels (Insert > Mermaid). */
  function openOnly(wrap) {
    const panel = wrap.parentElement;
    if (panel) {
      for (const sib of Array.from(panel.children)) {
        if (sib === wrap || !sib.classList.contains("submenu")) continue;
        closeFlyout(sib);
      }
    }
    const fly = wrap.querySelector(":scope > ." + MENU_CLASS);
    if (fly) fly.scrollTop = 0;
    wrap.classList.add("open");
    placeFlyout(wrap);
  }

  /* The enabled buttons that are direct children of `container` (the
   * top-level menu or one flyout); nested flyout items are excluded. */
  function enabledIn(container) {
    return Array.from(container.children).filter(
      (c) => c.tagName === "BUTTON" && !c.disabled);
  }

  function appendKbd(btn, hint) {
    if (!hint) return;
    const kbd = document.createElement("kbd");
    kbd.className = "context-menu-kbd";
    kbd.textContent = hint;
    btn.appendChild(kbd);
  }

  /* --- one close dispatcher, three permanent listeners -------------- */

  document.addEventListener("click", (e) => {
    if (!el.hidden && !el.contains(e.target)) close();
  });

  // Capture phase: decide close/no-close before any surface handler runs, so
  // a right-click inside the scope never clobbers the menu it is about to
  // rebuild.
  document.addEventListener("contextmenu", (e) => {
    if (!el.hidden && state && state.scope && !state.scope.contains(e.target)) close();
  }, true);

  document.addEventListener("keydown", (e) => {
    if (el.hidden) return;
    if (e.key === "Escape") { close(undefined, "esc"); return; }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" &&
        e.key !== "ArrowRight" && e.key !== "ArrowLeft" &&
        e.key !== "Enter" && e.key !== " ") return;
    if (!el.contains(e.target)) return;
    e.preventDefault();
    const active = document.activeElement;
    if (!active || !el.contains(active)) return;

    if (e.key === "Enter" || e.key === " ") {
      active.click();
      return;
    }
    if (e.key === "ArrowRight") {
      if (active.classList.contains("submenu")) {
        openOnly(active);
        const fly = active.querySelector("." + MENU_CLASS);
        const first = fly ? enabledIn(fly)[0] : null;
        if (first) {
          first.focus({ preventScroll: true });
          revealInPanel(first);
        }
      }
      return;
    }
    if (e.key === "ArrowLeft") {
      const wrap = active.closest("button.submenu");
      if (wrap) closeFlyout(wrap);
      return;
    }

    // ArrowUp / ArrowDown walk the focused level's enabled items: the top
    // level, or the flyout the focus is inside.
    const items = enabledIn(active.parentElement);
    let i = items.indexOf(active);
    if (i < 0) i = e.key === "ArrowDown" ? -1 : 0;
    const next = e.key === "ArrowDown"
      ? items[(i + 1 + items.length) % items.length]
      : items[(i - 1 + items.length) % items.length];
    if (next) {
      next.focus({ preventScroll: true });
      revealInPanel(next);
    }
  });

  // Placement survives a viewport change and a scrollable panel. Both are
  // no-ops while the menu is closed.
  window.addEventListener("resize", () => {
    if (el.hidden || !state) return;
    placePanel(el, state.anchorX, state.anchorY);
    placeOpenFlyouts();
  });

  el.addEventListener("scroll", (e) => {
    if (el.hidden || !state) return;
    if (!e.target || !e.target.classList ||
        !e.target.classList.contains(MENU_CLASS)) return;
    placeOpenFlyouts();
  }, true);

  NB.menu = { open, close };
})();
