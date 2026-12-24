/* link-dialog.js -- the hybrid link form (NB.linkDialog).
 *
 * Two fields (Title and Link) plus Remove link in edit mode. Stateless: the
 * caller (hybrid.js) validates the destination through onValidate and performs
 * the DOM edit in onClose, after this dialog has closed and NB.dialog has
 * cleared the inert flags. Spec: docs/ui/link-dialog.md.
 */
(function () {
  "use strict";
  window.NB = window.NB || {};

  const overlay = document.getElementById("link-dialog");
  if (!overlay) return;

  const titleEl = document.getElementById("link-dialog-title");
  const form = document.getElementById("link-form");
  const titleField = document.getElementById("link-title");
  const urlField = document.getElementById("link-url");
  const errorEl = document.getElementById("link-error");
  const removeBtn = document.getElementById("link-remove");
  const cancelBtn = document.getElementById("link-cancel");
  const submitBtn = document.getElementById("link-submit");
  const closeBtn = document.getElementById("link-dialog-close");

  const TITLES = { add: "Add link", edit: "Edit link" };
  const SUBMITS = { add: "Add link", edit: "Save" };
  const MSG_EMPTY_URL = "Enter a link URL.";
  const MSG_EMPTY_TITLE = "Give the link a title.";
  const WHITESPACE_RUN = /\s+/g;

  let mode = "add";
  let onValidate = null;
  let onClose = null;
  let errorField = "";

  /* The label is one line of plain text (link-dialog.md §4.4). */
  function normalizeTitle(text) {
    return String(text == null ? "" : text).replace(WHITESPACE_RUN, " ").trim();
  }

  function setInvalid(field, invalid) {
    const el = field === "title" ? titleField : urlField;
    if (invalid) el.setAttribute("aria-invalid", "true");
    else el.removeAttribute("aria-invalid");
  }

  function showError(text, field) {
    errorField = text ? (field === "title" ? "title" : "url") : "";
    setInvalid("title", errorField === "title");
    setInvalid("url", errorField === "url");
    errorEl.textContent = text || "";
  }

  function focusField(field) {
    if (field === "title") { titleField.focus(); titleField.select(); }
    else { urlField.focus(); urlField.select(); }
  }

  /* Close the overlay, release the caller hooks, then hand the decision to
   * the caller. onClose runs AFTER NB.dialog.close so it can restore the
   * editor's focus and selection range (hybrid-editing.md §5.9). */
  function finish(decision) {
    if (overlay.hidden) return;
    overlay.hidden = true;
    const done = onClose;
    onValidate = null;
    onClose = null;
    errorField = "";
    if (NB.dialog) NB.dialog.close(overlay);
    if (done) done(decision);
  }

  /* silent: the editor is tearing down its session, so the caller must not
   * restore a range or write anything. */
  function close(silent) {
    if (overlay.hidden) return;
    if (silent) {
      overlay.hidden = true;
      onValidate = null;
      onClose = null;
      errorField = "";
      if (NB.dialog) NB.dialog.close(overlay);
      return;
    }
    finish({ action: "cancel" });
  }

  function submit(e) {
    if (e) e.preventDefault();
    if (!onValidate) return;
    const title = normalizeTitle(titleField.value);
    const url = urlField.value.trim();
    if (!url) {
      showError(MSG_EMPTY_URL, "url");
      focusField("url");
      return;
    }
    if (mode === "edit" && !title) {
      showError(MSG_EMPTY_TITLE, "title");
      focusField("title");
      return;
    }
    const verdict = onValidate({ title: title, url: url });
    if (verdict && verdict.ok === false) {
      const field = verdict.field === "title" ? "title" : "url";
      showError(verdict.error || MSG_EMPTY_URL, field);
      focusField(field);
      return;
    }
    finish({ action: "apply", title: title, url: url });
  }

  function open(opts) {
    if (!NB.dialog) return;
    opts = opts || {};
    mode = opts.mode === "edit" ? "edit" : "add";
    onValidate = typeof opts.onValidate === "function" ? opts.onValidate : null;
    onClose = typeof opts.onClose === "function" ? opts.onClose : null;

    titleEl.textContent = TITLES[mode];
    submitBtn.textContent = SUBMITS[mode];
    removeBtn.hidden = mode !== "edit";
    titleField.value = opts.title || "";
    urlField.value = opts.url || "";
    showError("");

    overlay.hidden = false;
    NB.dialog.open(overlay, {
      initialFocus: urlField,
      fallbackFocus: opts.fallbackFocus || null,
      // The phone's back gesture closes the dialog, never the edit session.
      onCloseRequest: function () {
        const wasOpen = !overlay.hidden;
        close();
        return wasOpen;
      },
    });
    urlField.select();
  }

  form.addEventListener("submit", submit);
  cancelBtn.addEventListener("click", function () { close(); });
  closeBtn.addEventListener("click", function () { close(); });
  removeBtn.addEventListener("click", function () { finish({ action: "remove" }); });

  // Editing the field that owns the message clears it; the other field does
  // not (dialogs.md §3.7).
  titleField.addEventListener("input", function () {
    if (errorField === "title") showError("");
  });
  urlField.addEventListener("input", function () {
    if (errorField === "url") showError("");
  });

  // Esc closes and stops there: one press must not also exit hybrid.
  overlay.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    close();
  });
  // A click on the scrim, never on the box.
  overlay.addEventListener("click", function (e) {
    if (e.target === overlay) close();
  });

  NB.linkDialog = {
    open: open,
    close: close,
    normalizeTitle: normalizeTitle,
    messages: { emptyUrl: MSG_EMPTY_URL, emptyTitle: MSG_EMPTY_TITLE },
  };
})();
