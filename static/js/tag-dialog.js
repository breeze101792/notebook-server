/* tag-dialog.js -- the one create/edit tag form (NB.tagDialog).
 *
 * A body-level modal in the shared .settings-overlay frame (dialogs.md §1):
 * a name field, the six palette radios and the validation slot. Three callers
 * open it -- the tab menu's `New tag…`, the Tags view's `+` and its
 * `Rename…` -- and each passes an `onPick` that performs the model write and
 * returns its { ok, code, name }. The dialog owns no tag state: it shows the
 * name, the colour and the refusal in one place, keeps the typed name on a
 * refusal, and closes only on success. Spec: docs/ui/tag-dialog.md.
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

  const TITLES = { create: "New tag", edit: "Edit tag" };
  const SUBMITS = { create: "Create", edit: "Save" };
  const HELP = {
    create: "A tag is a name and a colour. Every note that carries it shows the colour.",
    edit: "Renaming keeps every note that carries the tag.",
  };
  const DEFAULT_COLOR = "blue";
  const EMPTY_MESSAGE = "Give the tag a name.";
  const TAKEN_PREFIX = "A tag called “";
  const TAKEN_SUFFIX = "” already exists.";

  let mode = "create";
  let onPick = null;
  let onSaved = null;

  function selectedColor() {
    const checked = radios.find((r) => r.checked);
    return checked ? checked.value : DEFAULT_COLOR;
  }

  function selectColor(id) {
    radios.forEach((r) => { r.checked = r.value === id; });
  }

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
    selectColor(opts.color || DEFAULT_COLOR);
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
