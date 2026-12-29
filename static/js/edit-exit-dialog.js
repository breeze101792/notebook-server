/* edit-exit-dialog.js -- the hybrid exit dialog (NB.editExitDialog).
 *
 * One body overlay, three modes: exit (Save and exit / Discard and revert /
 * Keep editing), failure (save unavailable, reason shown) and revert (the
 * edit bar's Revert button). Stateless: the caller (hybrid.js) owns the
 * decision and the note; this module only shows copy and answers once with
 * "save" | "discard" | "cancel". Spec: docs/ui/edit-exit-dialog.md;
 * mechanism: docs/architecture/hybrid-editing.md §5.6.1.
 */
(function () {
  "use strict";
  window.NB = window.NB || {};

  const overlay = document.getElementById("edit-exit-dialog");
  if (!overlay) return;

  const titleEl = document.getElementById("edit-exit-dialog-title");
  const leadEl = document.getElementById("edit-exit-lead");
  const reasonEl = document.getElementById("edit-exit-reason");
  const hintEl = document.getElementById("edit-exit-hint");
  const effectEl = document.getElementById("edit-exit-effect");
  const keepBtn = document.getElementById("edit-exit-keep");
  const discardBtn = document.getElementById("edit-exit-discard");
  const saveBtn = document.getElementById("edit-exit-save");
  const closeBtn = document.getElementById("edit-exit-dialog-close");

  const DEFAULT_MODE = "exit";
  const MODES = { exit: true, failure: true, revert: true };
  const RESULTS = { save: "save", discard: "discard", cancel: "cancel" };

  const TITLES = {
    exit: "Unsaved changes",
    failure: "Can’t save this note",
    revert: "Revert changes?",
  };
  const LEADS = {
    failure: "The note can’t be saved as it stands, so Save isn’t offered.",
  };
  const EFFECTS = {
    exit: "Save and exit writes them first. Discard and revert restores the note as saved on disk and leaves edit mode.",
    failure: "Discard and revert restores the note as saved on disk and leaves edit mode. Keep editing, undo the last change, and save to keep your edits.",
    revert: "Discard and revert restores the note as saved on disk and leaves edit mode.",
  };
  const LEAD_UNSAVED_PREFIX = "You have unsaved changes in \"";
  const LEAD_UNSAVED_SUFFIX = "\".";

  let mode = DEFAULT_MODE;
  let onResult = null;

  function isOwner() {
    return !!(NB.dialog && typeof NB.dialog.isOwner === "function" &&
      NB.dialog.isOwner(overlay));
  }

  function leadFor(modeName, path) {
    if (modeName === "failure") return LEADS.failure;
    return LEAD_UNSAVED_PREFIX + String(path == null ? "" : path) + LEAD_UNSAVED_SUFFIX;
  }

  function renderCopy(modeName, path, reason) {
    titleEl.textContent = TITLES[modeName];
    leadEl.textContent = leadFor(modeName, path);
    effectEl.textContent = EFFECTS[modeName];
    const isFailure = modeName === "failure";
    reasonEl.hidden = !isFailure;
    reasonEl.textContent = isFailure ? String(reason == null ? "" : reason) : "";
    hintEl.hidden = !isFailure;
    saveBtn.hidden = modeName !== "exit";
  }

  /* The one exit. Check ownership BEFORE hiding: a displaced overlay is no
   * longer NB.dialog's active one, so it hides silently, calls no
   * NB.dialog.close, and answers "cancel" rather than the clicked result. */
  function finish(result) {
    if (!overlay || overlay.hidden) return;
    const owned = isOwner();
    const done = onResult;
    const answer = owned ? result : RESULTS.cancel;
    const offered = mode === "exit" || answer !== RESULTS.save;
    overlay.hidden = true;
    onResult = null;
    mode = DEFAULT_MODE;
    if (owned && NB.dialog) NB.dialog.close(overlay);
    if (done) done(offered ? answer : RESULTS.cancel);
  }

  /* silent: the editor is tearing its session down, so the waiting flow
   * must not be answered (hybrid-editing.md §5.6.1 "4"). */
  function close(silent) {
    if (!overlay || overlay.hidden) return;
    if (!silent) {
      finish(RESULTS.cancel);
      return;
    }
    const owned = isOwner();
    overlay.hidden = true;
    onResult = null;
    mode = DEFAULT_MODE;
    if (owned && NB.dialog) NB.dialog.close(overlay);
  }

  function open(opts) {
    if (!NB.dialog || !overlay) return false;
    if (!overlay.hidden) return false;
    if (NB.dialog.isOpen() && !isOwner()) return false;
    opts = opts || {};
    // An unknown mode refuses the open rather than falling back to exit.
    if (!MODES[opts.mode]) return false;
    mode = opts.mode;
    onResult = typeof opts.onResult === "function" ? opts.onResult : null;
    renderCopy(mode, opts.path, opts.reason);
    overlay.hidden = false;
    NB.dialog.open(overlay, {
      initialFocus: keepBtn,
      fallbackFocus: document.getElementById("viewer-content"),
      // The phone's back gesture closes the dialog, never the edit layer.
      onCloseRequest: function () {
        const wasOpen = !overlay.hidden;
        finish(RESULTS.cancel);
        return wasOpen;
      },
    });
    return true;
  }

  keepBtn.addEventListener("click", function () { finish(RESULTS.cancel); });
  discardBtn.addEventListener("click", function () { finish(RESULTS.discard); });
  saveBtn.addEventListener("click", function () { finish(RESULTS.save); });
  closeBtn.addEventListener("click", function () { finish(RESULTS.cancel); });

  // Esc closes and stops there: one press must not also reach hybrid.
  overlay.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    finish(RESULTS.cancel);
  });
  // A click on the scrim, never on the box.
  overlay.addEventListener("click", function (e) {
    if (e.target === overlay) finish(RESULTS.cancel);
  });

  NB.editExitDialog = {
    open: open,
    close: close,
  };
})();
