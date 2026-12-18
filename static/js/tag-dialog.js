/* tag-dialog.js -- the one create/edit tag form (NB.tagDialog).
 *
 * A body-level modal in the shared .settings-overlay frame (dialogs.md §1):
 * a name field, the twelve palette radios, the custom colour control and the
 * validation slot. Three callers open it -- the tab menu's `New tag…` and
 * `Custom…`, the Tags view's `+` and its `Rename…` -- and each passes an
 * `onPick` that performs the model write and returns its { ok, code, name }.
 * The dialog owns no tag state: it shows the name, the colour and the refusal
 * in one place, keeps the typed name on a refusal, and closes only on success.
 * Spec: docs/ui/tag-dialog.md, docs/ui/tag-colours.md §4.1.
 */
(function () {
  "use strict";
  window.NB = window.NB || {};

  const overlay = document.getElementById("tag-dialog");
  if (!overlay) return;

  const titleEl = document.getElementById("tag-dialog-title");
  const helpEl = document.getElementById("tag-dialog-help");
  const form = document.getElementById("tag-form");
  const nameEl = document.getElementById("tag-name");
  const errorEl = document.getElementById("tag-error");
  const submitEl = document.getElementById("tag-submit");
  const cancelEl = document.getElementById("tag-cancel");
  const closeEl = document.getElementById("tag-dialog-close");
  const radios = Array.from(form.querySelectorAll('input[name="tag-color"]'));

  /* The custom control is optional: a shell cached before it existed still
   * opens the standard form, and the tests' fixture may omit the panel. */
  const customToggle = document.getElementById("tag-custom-toggle");
  const customPanel = document.getElementById("tag-custom-panel");
  const customDot = document.getElementById("tag-custom-dot");
  const colorEl = document.getElementById("tag-custom-color");
  const colorHex = document.getElementById("tag-custom-hex");
  const contrastEl = document.getElementById("tag-custom-contrast");

  const TITLES = { create: "New tag", edit: "Edit tag" };
  const SUBMITS = { create: "Create", edit: "Save" };
  const HELP = {
    create: "A tag is a name and a colour. Every note that carries it shows the colour.",
    edit: "Renaming keeps every note that carries the tag.",
  };
  const DEFAULT_COLOR = "blue";
  const DEFAULT_CUSTOM = "#1e88e5";
  const HEX_VALUE = /^#[0-9a-f]{6}$/;
  // The mark is redundant with the tag's name and carries a hairline, so the
  // floor only catches a colour that would be nearly invisible: a true hue is
  // allowed even when it sits low on one surface.
  const CONTRAST_FLOOR = 1.5;
  const EMPTY_MESSAGE = "Give the tag a name.";
  const TAKEN_PREFIX = "A tag called “";
  const TAKEN_SUFFIX = "” already exists.";
  const SURFACE_NAMES = ["page", "panel", "raised", "wash"];

  let mode = "create";
  let onPick = null;
  let onSaved = null;
  let customOn = false;
  // The custom picker's live value, always a valid "#rrggbb", so an untouched
  // dialog passes back exactly what it was opened with.
  let color = DEFAULT_CUSTOM;
  // The eight surface colours, read once per open by toggling the body theme
  // in one synchronous block, so the readout covers both themes.
  let surfaces = null;

  /* --- colour value ---------------------------------------------------- */
  /* The discriminated value every caller reads: a preset id, or one colour.
   * The bare id `opts.color` is the pre-custom form and still opens a preset. */
  function selectedColor() {
    if (customOn) return { kind: "custom", color: color };
    const checked = radios.find((r) => r.checked);
    return { kind: "preset", id: checked ? checked.value : DEFAULT_COLOR };
  }

  function normaliseHex(text) {
    const raw = String(text == null ? "" : text).trim().toLowerCase();
    const value = raw.charAt(0) === "#" ? raw : "#" + raw;
    return HEX_VALUE.test(value) ? value : "";
  }

  /* Accept the shipped `{color}` spec and the earlier pair, taking its first
   * value: a tag has one colour in both themes (tag-colours.md §3). */
  function customOf(spec) {
    if (!spec || spec.kind !== "custom") return "";
    return normaliseHex(spec.color || spec.dark) || DEFAULT_CUSTOM;
  }

  function presetIdOf(spec) {
    if (typeof spec === "string") return spec;
    return (spec && typeof spec.id === "string") ? spec.id : DEFAULT_COLOR;
  }

  function selectColor(id) {
    radios.forEach((r) => { r.checked = r.value === id; });
  }

  function selectSpec(spec) {
    const custom = customOf(spec);
    if (custom) {
      color = custom;
      setCustomOn(true);
      syncColours();
      return;
    }
    color = DEFAULT_CUSTOM;
    setCustomOn(false);
    selectColor(presetIdOf(spec));
    syncColours();
  }

  function setCustomOn(on) {
    customOn = !!on;
    if (customToggle) {
      customToggle.setAttribute("aria-pressed", customOn ? "true" : "false");
    }
    if (customPanel) customPanel.hidden = !customOn;
    // Custom and the standards are exclusive: one colour, one source.
    if (customOn) radios.forEach((r) => { r.checked = false; });
    paintDot();
    updateContrast();
  }

  /* The pill's centre dot: the picked colour, or the standard blue when no
   * custom colour is selected. */
  function paintDot() {
    if (!customDot || !NB.tags || !NB.tags.paint) return;
    NB.tags.paint(customDot, customOn
      ? { kind: "custom", color: color }
      : { kind: "preset", id: DEFAULT_COLOR });
  }

  /* `keep` names the hex field while the user is typing in it, so its text is
   * not rewritten under the caret while it is still a partial value. */
  function syncColours(keep) {
    if (colorEl) colorEl.value = color;
    if (colorHex && colorHex !== keep) colorHex.value = color;
    paintDot();
    updateContrast();
  }

  function setColour(value, keep) {
    if (!HEX_VALUE.test(value)) return;
    color = value;
    syncColours(keep);
  }

  /* --- contrast readout ------------------------------------------------ */
  /* Read from the open page, so the readout and a browser test read one
   * source (tag-colours.md §3). A missing token prints nothing rather than a
   * wrong ratio. */
  function parseColor(text) {
    const value = String(text == null ? "" : text).trim().toLowerCase();
    if (!value) return null;
    if (value.charAt(0) === "#") {
      const hex = value.length === 4
        ? "#" + value[1] + value[1] + value[2] + value[2] + value[3] + value[3]
        : value.slice(0, 7);
      if (!HEX_VALUE.test(hex)) return null;
      return {
        rgb: [
          parseInt(hex.slice(1, 3), 16),
          parseInt(hex.slice(3, 5), 16),
          parseInt(hex.slice(5, 7), 16),
        ],
        alpha: 1,
      };
    }
    const match = value.match(/^rgba?\(([^)]+)\)$/);
    if (!match) return null;
    const parts = match[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    if (parts.length < 3 || parts.some((n) => !Number.isFinite(n))) return null;
    return { rgb: parts.slice(0, 3), alpha: parts.length > 3 ? parts[3] : 1 };
  }

  function composite(fg, base) {
    if (!fg || !base) return null;
    const a = fg.alpha;
    return {
      rgb: fg.rgb.map((v, i) => a * v + (1 - a) * base.rgb[i]),
      alpha: 1,
    };
  }

  function luminance(rgb) {
    const channel = (v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) +
      0.0722 * channel(rgb[2]);
  }

  function contrast(a, b) {
    const first = luminance(a);
    const second = luminance(b);
    return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
  }

  function readSurfaces() {
    const body = document.body;
    const had = body.hasAttribute("data-theme");
    const previous = body.getAttribute("data-theme");
    const out = {};
    for (const theme of ["dark", "light"]) {
      body.setAttribute("data-theme", theme);
      const styles = window.getComputedStyle(body);
      const panel = parseColor(styles.getPropertyValue("--bg-panel"));
      out[theme] = {
        page: parseColor(styles.getPropertyValue("--bg")),
        panel: panel,
        raised: parseColor(styles.getPropertyValue("--bg-elev")),
        wash: composite(parseColor(styles.getPropertyValue("--accent-soft")), panel),
      };
    }
    if (had) body.setAttribute("data-theme", previous);
    else body.removeAttribute("data-theme");
    return out;
  }

  function updateContrast() {
    if (!contrastEl) return;
    if (!customOn) { contrastEl.textContent = ""; return; }
    if (!surfaces) surfaces = readSurfaces();
    const fg = parseColor(color);
    if (!fg) { contrastEl.textContent = ""; return; }
    const lines = [];
    const missed = [];
    for (const theme of ["dark", "light"]) {
      const parts = [];
      for (const name of SURFACE_NAMES) {
        const surface = surfaces[theme] && surfaces[theme][name];
        if (!surface) continue;
        const ratio = contrast(fg.rgb, surface.rgb);
        parts.push(name + " " + ratio.toFixed(2));
        if (ratio < CONTRAST_FLOOR) missed.push(theme + " " + name);
      }
      if (parts.length) {
        lines.push((theme === "dark" ? "Dark: " : "Light: ") + parts.join(" · "));
      }
    }
    let text = lines.join("\n");
    if (missed.length) {
      text += (text ? "\n" : "") + "Below " + CONTRAST_FLOOR.toFixed(1) +
        ":1 on " + missed.join(", ");
    }
    contrastEl.textContent = text;
  }

  /* --- dialog ---------------------------------------------------------- */
  function showError(text) {
    errorEl.textContent = text || "";
  }

  // A duplicate names the value it collided with, the session dialog's rule
  // (dialogs.md §4.3). Every other code uses the model's own sentence.
  function refusalText(result, typed) {
    if (result && result.code === "name_taken") {
      return TAKEN_PREFIX + (result.name || typed) + TAKEN_SUFFIX;
    }
    if (result && result.code === "name_empty") return EMPTY_MESSAGE;
    return (NB.tags && NB.tags.messageFor) ? NB.tags.messageFor(result && result.code)
      : EMPTY_MESSAGE;
  }

  function close() {
    if (overlay.hidden) return;
    overlay.hidden = true;
    onPick = null;
    onSaved = null;
    if (NB.dialog) NB.dialog.close(overlay);
  }

  function open(opts) {
    if (!NB.tags || !NB.dialog) return;
    opts = opts || {};
    mode = opts.mode === "edit" ? "edit" : "create";
    onPick = typeof opts.onPick === "function" ? opts.onPick : null;
    onSaved = typeof opts.onSaved === "function" ? opts.onSaved : null;

    titleEl.textContent = TITLES[mode];
    helpEl.textContent = HELP[mode];
    submitEl.textContent = SUBMITS[mode];
    nameEl.value = opts.name || "";
    surfaces = null;
    // `spec` is the current form; `color` is the older bare-id form.
    selectSpec(opts.spec !== undefined ? opts.spec : opts.color);
    showError("");

    overlay.hidden = false;
    NB.dialog.open(overlay, {
      initialFocus: nameEl,
      fallbackFocus: opts.fallbackFocus || null,
    });
    nameEl.select();
  }

  function submit(e) {
    if (e) e.preventDefault();
    if (!onPick) return;
    const typed = nameEl.value.trim();
    if (!typed) {
      showError(EMPTY_MESSAGE);
      nameEl.focus();
      return;
    }
    const result = onPick(typed, selectedColor());
    if (result && result.ok) {
      const saved = result.name || typed;
      const savedCallback = onSaved;
      close();
      if (savedCallback) savedCallback(saved);
      return;
    }
    showError(refusalText(result, typed));
    nameEl.focus();
  }

  form.addEventListener("submit", submit);
  nameEl.addEventListener("input", () => { showError(""); });
  cancelEl.addEventListener("click", close);
  closeEl.addEventListener("click", close);

  radios.forEach((r) => {
    r.addEventListener("change", () => { setCustomOn(false); });
  });

  // Selecting a standard swatch hides the panel and clears the custom pick.
  if (customToggle) {
    customToggle.addEventListener("click", () => {
      setCustomOn(true);
      if (colorEl) colorEl.focus();
    });
  }
  if (colorEl) colorEl.addEventListener("input", () => { setColour(colorEl.value); });
  // A partial or malformed hex keeps its text while typing and is resolved on
  // change; an invalid value never throws and never moves the stored colour.
  if (colorHex) {
    colorHex.addEventListener("input", () => {
      const value = normaliseHex(colorHex.value);
      if (value) setColour(value, colorHex);
    });
    colorHex.addEventListener("change", () => { syncColours(); });
  }

  // Esc closes and stops there: a dialog opened over Settings must not also
  // close Settings (dialogs.md §1.10).
  overlay.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    close();
  });
  // A click on the scrim, never on the box.
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close();
  });

  NB.tagDialog = { open: open, close: close };
})();
