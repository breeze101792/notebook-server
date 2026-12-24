# Link dialog — title and destination for a hybrid link

Status: Current spec — shipped (`static/js/link-dialog.js`, `#link-dialog` in
`templates/index.html`, `linkAction()` in `static/js/hybrid.js:7376-7462`).

Reference mockup: [`link-dialog-mockup.html`](link-dialog-mockup.html) — dark and light, add and
edit, the refusal state, and the 390 phone width. It is illustrative; this document is normative.

**Normative source.** This document owns the `#link-dialog` surface: its two fields, its mode
switch, its copy, its validation and its place among the dialogs. The **frame** is owned by
[`dialogs.md`](dialogs.md) §1 — this document fills that frame and does not redefine it. The
hybrid link flow (what a link edit changes in the note, refusal boundaries, the URL scheme
allowlist) is owned by [`../product/hybrid-shortcuts.md`](../product/hybrid-shortcuts.md) §5 and
§12.3, and the write-back rules by
[`../architecture/hybrid-editing.md`](../architecture/hybrid-editing.md) §4.16 and §5.6. The
mechanism (range pin, staleness, undo, lifecycle) is owned by
[`../architecture/hybrid-editing.md`](../architecture/hybrid-editing.md) §5.9 — §4.7 below is
only the dialog-side JS contract.

**Prerequisite.** None for the frame. The field ladder, focus halo and phone rules the dialog
uses are the [`dialogs.md`](dialogs.md) §10.2 E1/E2/E3/E7 **values**, declared under `#link-dialog`
in §7 because those selectors name only the five shipped overlay ids; §10.2 stays owned by
`dialogs.md` and is not redefined here.

**Why it exists.** The hybrid link entry (`Mod+K`, the edit bar's Add link, the context menu's
Insert ▸ Link…) asks for a URL in `window.prompt` and takes the label from the selection or the
placeholder `link text`. The prompt cannot show or edit the title, cannot report a bad URL
without closing, and has no unlink. One small form shows both, keeps the refusal in the dialog,
and accepts the selection as the title.

---

## 1. Callers and scope

One entry point — `linkAction()` in `static/js/hybrid.js` — serves three triggers, and all three
open this dialog:

| Trigger | Source |
|---|---|
| `Mod+K` while hybrid is active and the caret is in `#viewer-content` | `hybrid.js` `runHybridShortcut("link")` |
| Edit bar Add link button (`data-act="link"`) | `hybrid.js` `onEditBarClick` |
| Context menu Insert ▸ Link… | `hybrid.js` context menu, after `restoreCaret()` |

Out of scope: source (CodeMirror) mode's edit-bar link, which keeps its `window.prompt`
(`editbar.js:876-884`). This spec changes hybrid only and must not touch that path.

---

## 2. The frame it inherits

Every rule below is [`dialogs.md`](dialogs.md) §1 applied to this surface. The link dialog is the
sixth dialog, not a new kind.

| Rule | Value | Source |
|---|---|---|
| DOM order | A direct body child, after `#tag-dialog` and before `#settings-overlay` | `dialogs.md` §1.1 |
| z-index | 2000 (`--z-modal`); no raise | §1.1-§1.2 |
| Box | `.settings-modal.auth-modal`: `min(420px, 92vw)` wide, height to content, capped 92vh | §1.2, §1.6 |
| Header | title `<h2 id="link-dialog-title">`; `×` `.icon-btn`; `NB.windows` injects the maximize control before it | §1.3, §1.7 |
| Body | `.settings-body.auth-form`: `padding: 14px 18px 18px`, rows `8px 0`, label `flex: 0 0 130px` | §1.4 |
| Footer | `.settings-form-actions` inside the form body, the shipped class the four form dialogs use: `padding: 6px 0`, gap 8, right aligned, no border (`style.css:2864-2868`). [`dialogs.md`](dialogs.md) §1.5 describes the 12/18 bordered `.settings-footer`, which the in-form dialogs do not use; the link dialog follows the form class, not `.settings-footer` | `dialogs.md` §1.5 |
| Window chrome | drag by the header, one bottom-right resize grip, maximize; geometry persists under `link-dialog` | §1.7 |
| Containment | `NB.dialog.open(overlay, { initialFocus, fallbackFocus, onCloseRequest })`; `NB.dialog.close` on every close path | §1.8 |
| Validation slot | `#link-error.auth-error[role="alert"]`, `min-height: 18px`, one message at a time | §1.9 |
| Busy state | **none.** Apply is a synchronous DOM edit, no request | §1.11 |

The dialog's own additions are the second field, the mode switch and the Remove link button.

### 2.1 Focus and the phone back gesture

| Part | Value |
|---|---|
| `initialFocus` | `#link-url` — the URL is what the user came to type; the title is already filled from the selection |
| `fallbackFocus` | `#viewer-content` — the context-menu item that opened the dialog is hidden by the time it closes, so the invoker fails `usable()` (`dialogs.md` §1.8) |
| `onCloseRequest` | the dialog's own close (no write). Without it `NB.dialog.requestClose()` returns false, the phone back gesture skips the dialog and the edit session exits behind it (`dialog.js:139-141`, `mobile.js:1874-1888`) |
| Focus after close | on every path, `#viewer-content` is focused and the saved range restored **after** `NB.dialog.close()` (inert must be cleared first), then the edit is applied ([`../architecture/hybrid-editing.md`](../architecture/hybrid-editing.md) §5.9) |

---

## 3. Anatomy

```
#link-dialog                                     .settings-overlay (body child)
└── .settings-modal.auth-modal[role=dialog]      aria-modal, labelled by the title, described by the help
    ├── .settings-header
    │   ├── h2#link-dialog-title                 "Add link" | "Edit link"
    │   ├── button.win-max                       injected by NB.windows
    │   └── button#link-dialog-close             ×
    └── form#link-form.settings-body.auth-form[novalidate]
        ├── p.auth-help#link-dialog-help         one sentence
        ├── .settings-row                        label "Title" + #link-title
        ├── .settings-row                        label "Link"  + #link-url
        ├── .auth-error#link-error[role=alert]
        └── .settings-form-actions               #link-remove, #link-cancel, #link-submit
```

| Part | Rule |
|---|---|
| Title | `Add link` in add mode, `Edit link` in edit mode |
| Help | `The title is the text the note shows. The link is where it points.` |
| Title field | `#link-title`, `type="text"`, `autocomplete="off"`, `spellcheck="false"`, placeholder `link text`, `aria-describedby="link-error"`, no `maxlength` (a label may be long; a newline is normalized, §4.4) |
| Link field | `#link-url`, `type="text"`, `inputmode="url"`, `autocomplete="off"`, `spellcheck="false"`, placeholder `https://example.com`, `aria-describedby="link-error"` |
| Error | `#link-error`, `role="alert"`; empty while valid, one sentence when not |
| Remove link | `#link-remove`, secondary, **edit mode only**; `hidden` in add mode |
| Cancel | `#link-cancel`, secondary |
| Primary | `#link-submit`, `type="submit"`; label `Add link` in add mode, `Save` in edit mode; never disabled for content |

The footer holds three buttons in edit mode (`Remove link`, `Cancel`, `Save`) and two in add
mode (`Cancel`, `Add link`) — `dialogs.md` §1.5 allows up to three. `Remove link` is the leftmost
so it is not adjacent to the primary; it is a secondary button (not styled danger), because
unwrapping a link is a lossless, single-undo action.

---

## 4. Behaviour and copy

The dialog has two modes. `NB.linkDialog.open({ mode, title, url, onValidate, onClose })`
returns nothing. `onValidate({ title, url })` returns `{ ok: true }` or
`{ ok: false, error, field }`; the dialog closes only on `ok`. `onClose(decision)` runs after the
dialog has closed, with `{ action: "apply", title, url }`, `{ action: "remove" }` or
`{ action: "cancel" }`; the caller restores the range and performs the DOM edit there. The
dialog owns no note state and never touches `#viewer-content` — the same split as the tag
dialog (`tag-dialog.md` §1).

### 4.1 Mode, prefill and target

| Target | Mode | Title prefill | URL prefill | Remove link |
|---|---|---|---|---|
| Non-collapsed selection, not in a link | add | the selected text (trimmed) | empty | hidden |
| Collapsed caret, not in a link | add | empty | empty | hidden |
| Selection or caret touching an existing `<a>` | edit | the anchor's current text | the anchor's `href` | shown |

The selection is read at open time from the live selection; when the live selection is collapsed
or outside the editor and the toolbar's captured range is non-collapsed, that captured range is
the target (§4.7; mechanism in [`../architecture/hybrid-editing.md`](../architecture/hybrid-editing.md) §5.9). This is what makes the phone edit-bar tap link the selected text.

### 4.2 Apply — add mode

| Title field (trimmed) | URL field | Result |
|---|---|---|
| any | empty | `Enter a link URL.` inline, dialog stays open, no write |
| any | invalid or disallowed scheme | the corresponding message (§4.5), dialog stays open, no write |
| equals the selection text | valid | `<a href>` wrapping the selection (`surroundContents`, so inline formatting inside the selection is kept); the link text is selected after close |
| changed, non-empty | valid | `<a href>` whose content is the title as one plain-text node; the link text is selected after close |
| empty (collapsed caret, or selection cleared to empty) | valid | `<a href>link text</a>`, the label selected after close |

One undo step per successful add. Add mode never has a no-op: it creates a link.

### 4.3 Apply — edit mode

| Title field (trimmed) | URL field | Result |
|---|---|---|
| unchanged | unchanged | **no-op:** the dialog closes, nothing changes, no undo snapshot, not dirty |
| changed | unchanged | the label is replaced with the trimmed title as one plain-text node (inline formatting inside the link is flattened — the label is plain text); `href` unchanged |
| unchanged | changed, valid | `href` updated; the label is untouched |
| changed | changed, valid | both updated |
| empty or any | empty | `Enter a link URL.` inline, dialog stays open, no write — **empty no longer unwraps**; Remove link is the unwrap path |
| any | invalid or disallowed scheme | the corresponding message (§4.5), dialog stays open, no write |

`Remove link` unwraps the `<a>` to its text and closes, one undo step. `Cancel`, `×`, `Esc` and a
backdrop click close with no write.

An edited title that trims to empty is treated as `link text` in add mode (§4.2) and as a
refusal in edit mode: `Give the link a title.` — a Markdown link with no label serializes as
`[](url)` and must not be produced.

### 4.4 Normalization

- Title: leading and trailing whitespace trimmed; any internal run of whitespace or newline
  collapsed to one space. The Title field is single-line, so a pasted newline collapses rather
  than creating a second block.
- URL: trimmed; stored verbatim as `href`; no scheme is forced (`#heading`, `./note.md`,
  `mailto:x@y` are valid).
- The label is plain text: `textContent`, never `innerHTML`.

### 4.5 Messages

One sentence, `--danger`, in `#link-error`; the field that owns it gets `aria-invalid="true"`
and focus. Editing that field clears the message and `aria-invalid`; editing the other field
does not (`dialogs.md` §3.7).

| Condition | Owner | Copy |
|---|---|---|
| URL empty | Link | `Enter a link URL.` |
| URL has whitespace/control characters, or does not parse | Link | `That link isn’t valid.` |
| URL's scheme is not `http:`, `https:`, `mailto:` (and not a relative path or `#fragment`) | Link | `Links can't use javascript: or data: URLs` (the shipped `MSG_LINK_SCHEME`, kept verbatim) |
| Edit mode, title trimmed to empty | Title | `Give the link a title.` |
| Target became stale while the dialog was open | — | closes, then notify: `The note changed; the link wasn’t added.` |

The three URL cases are distinct outcomes of one validator
(`linkValidation(url) → { ok } | { ok: false, reason: "empty"|"malformed"|"scheme" }`), a split
of the shipped `isSafeLinkUrl` (`hybrid.js:7226-7244`); the allowlist itself does not change.

### 4.6 Refusals before the dialog opens

| Target | Result |
|---|---|
| Selection crosses top-level blocks | the existing inline message, no dialog |
| Caret inside a fenced/plugin block | the existing code-block message, no dialog |
| Target is a resolved wikilink (`<a data-wikilink="1">`, `viewer.js`) | no dialog; notify `Edit wikilinks in source mode.` — editing it as a Markdown link would serialize `[[https://…\|label]]` and corrupt the wikilink |

The wikilink refusal is new: `linkAtRange` (`hybrid.js:7320-7335`) matches any anchor, and the
prompt path had the same latent bug. The check is `existing.hasAttribute("data-wikilink")`.

### 4.7 JS contract and mechanism

`NB.linkDialog` is a stateless surface, the `tag-dialog.js` split: it owns the fields, the
validation display, focus and close; `hybrid.js` owns the target, the range pin, the staleness
check, the DOM edit and the undo/dirty accounting — all specified once in
[`../architecture/hybrid-editing.md`](../architecture/hybrid-editing.md) §5.9. The dialog never
touches `#viewer-content`.

| Call | Contract |
|---|---|
| `open({ mode, title, url, onValidate, onClose })` | returns nothing; `mode` is `"add"` or `"edit"`; `onValidate({title, url})` returns `{ ok: true }` (dialog closes) or `{ ok: false, error, field }` (dialog stays open, `#link-error` shows `error`, the owning field is marked) |
| `onClose(decision)` | runs once after `NB.dialog.close`, on every path: `{ action: "apply", title, url }`, `{ action: "remove" }`, or `{ action: "cancel" }` (from `Esc`, `×`, backdrop, Cancel and the phone-back `onCloseRequest`) — the caller restores focus and the range, then applies |
| `close(silent)` | closes without calling `onClose`; the editor's `exit()` calls it so a teardown never restores a range or writes |

---

## 5. Keyboard and ARIA

| Where | Key | Action |
|---|---|---|
| Anywhere | `Esc` | close, no write; `stopPropagation()` so one press does not also exit hybrid |
| Link field | `Enter` | submit (`<form>` submit; `#link-form` has `novalidate`) |
| Title field | `Enter` | submit |
| Anywhere | `Tab` | header → Title → Link → (Remove link) → Cancel → primary → wraps (`NB.dialog`) |

Roles: `role="dialog" aria-modal="true" aria-labelledby="link-dialog-title"
aria-describedby="link-dialog-help" tabindex="-1"` on the box. Both fields carry a static
`aria-describedby="link-error"`, the tag dialog's pattern (`index.html:927`); the slot is empty
while valid. No `required` attributes — submit-time validation is the guard, as in the other
dialogs.

---

## 6. Phone

The same `.settings-modal.auth-modal`, not a sheet: `min(420px, 92vw)` = 358.8 px at 390
(`dialogs.md` §9.1). Fields and buttons take the 44 px / 16 px phone rules in §7. The
keyboard-up overlap is the shared dialog gap (`dialogs.md` §9.2), verified on device, not a new
exception.

One phone-specific behaviour is required: tapping the edit-bar Add link button must keep the
selected text as the title. The desktop `mousedown` `preventDefault` (`hybrid.js:8223-8229`)
does not exist for touch, so the capture rule in §4.1 (fall back to `savedToolbarRange`) is what
makes the selection survive.

Back gesture: closes the dialog (§2.1), never the edit session.

---

## 7. Tokens and CSS

No token is added. The frame, the rows, the error slot and the footer are the shipped classes
(`dialogs.md` §1, §10.1). The field ladder, focus halo, invalid border, focus ring and phone
rules are the `dialogs.md` §10.2 E1/E2/E3/E7 **values**, but the shipped rules those exceptions
land in list only `#auth-overlay`, `#workspace-dialog`, `#session-dialog`, `#export-overlay`
(`dialogs.md` §10.3), so `#link-dialog` needs its own block. Append after the `#session-dialog`
rules, the same idioms. The block lands at the end of `style.css` (the file's growth
pattern), not beside the `#session-dialog` rules:

```css
/* Link dialog — the dialogs.md §10.2 ladder, scoped to its own id (the E1/E2/E3/E7
 * selectors name only the shipped overlay ids). */
#link-dialog .settings-text-input { border-color: var(--border-strong); }
#link-dialog .settings-text-input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 var(--stroke-3) var(--accent-soft);
}
#link-dialog .settings-text-input[aria-invalid="true"] { border-color: var(--danger); }
#link-dialog .settings-text-input[aria-invalid="true"]:focus {
  box-shadow: 0 0 0 var(--stroke-3) var(--danger-soft);
}
#link-dialog .settings-modal :focus-visible { outline: var(--focus-ring); outline-offset: 1px; }
#link-dialog .settings-text-input {
  height: var(--control-h-lg);
  padding: var(--space-1) var(--space-2);
  font-size: var(--text-ui);
}
#link-dialog .settings-action {
  height: var(--control-h-md);
  padding: 0 var(--space-3);
  font-size: var(--text-ui);
  line-height: var(--lh-flat);
}
#link-dialog .auth-form { touch-action: auto; max-height: calc(92vh - 130px); overflow-y: auto; }
@media (max-width: 860px), ((pointer: coarse) and (max-width: 1023px)) {
  #link-dialog .settings-text-input { font-size: 16px; min-height: var(--control-h-touch); }
  #link-dialog .settings-action { min-height: var(--control-h-touch); }
}
```

No `#link-dialog` layout rule is needed beyond that: the footer order (`#link-remove` first) is
DOM order.

---

### 7.1 Exceptions

Each is a recorded value, not a new visual decision.

| # | Exception | Why | Delta |
|---|---|---|---|
| L1 | Phone: 16 px type and `var(--control-h-touch)` 44 px on the two fields and the footer buttons | the `dialogs.md` §10.2 E7 values, under a new id | 29 → 44 px fields, 12.6 → 16 px type, phone only |
| L2 | `:focus-visible` ring `var(--focus-ring)` at `outline-offset: 1px` | the dialog body pads by 18 px; the shared 2 px outset ring would touch the seam (`guidelines.md` §6) | ring appears only on keyboard focus |
| L3 | Footer holds three buttons in edit mode (`Remove link`, `Cancel`, `Save`), one of them primary | `Remove link` is the unwrap path and needs a visible control; a menu or a second confirmation would be heavier than the action. Registered in [`dialogs.md`](dialogs.md) §1.5 | edit mode only; add mode keeps two |

---

## 8. What not to build

- No third field (no target, no title attribute, no reference-style link id).
- No live preview of the link in the note while typing.
- No autocomplete of note paths or headings in the Link field.
- No change to the source-mode edit-bar link prompt (`editbar.js`).
- No new URL allowlist: the shipped `ALLOWED_LINK_SCHEMES` is the contract.
- No wikilink editing here: wikilinks stay a source-mode edit.
- No toast on success: the dialog closing and the link in the note is the feedback.

---

## 9. Acceptance criteria

| # | Criterion | Observable |
|---|---|---|
| AC1 | The overlay is a direct body child after `#tag-dialog`, a `.settings-modal.auth-modal`, with the injected maximize and `×`; geometry persists under `link-dialog` | DOM order; drag, reload, same box |
| AC2 | `Mod+K`, the edit-bar Add link button and the context menu's Insert ▸ Link… each open the dialog; no `prompt()` is called | Three triggers, one dialog; jsdom prompt stub records zero calls |
| AC3 | Selection + `Mod+K` prefills Title with the selected text and Link empty; focus lands in Link | Field values; `document.activeElement === #link-url` |
| AC4 | Collapsed caret + `Mod+K` prefills Title empty and inserts `link text` on Apply, label selected; serializes `[link text](url)` | DOM `<a>` text and `getSelection().toString()` |
| AC5 | Selection + a changed Title + Apply wraps the link with the typed label as plain text (markup in the title appears literally); an untouched Title keeps inline formatting inside the link | `<a>` innerHTML |
| AC6 | Empty URL + Apply shows `Enter a link URL.`, keeps the dialog open, writes nothing | `#link-error` text; no dirty flag |
| AC7 | A `javascript:` or `data:` URL shows the scheme message; a malformed URL shows `That link isn’t valid.`; both keep the dialog open | `#link-error` text; `href` unchanged |
| AC8 | Edit mode prefills Title and Link from the anchor, shows Remove link; changing only the URL updates `href` and leaves the label untouched | `<a>` attributes and `innerHTML` |
| AC9 | Edit mode, nothing changed + Apply closes with no write, no undo snapshot, `isDirty()` false | `onContentChange` not called; undo restores the pre-dialog state unchanged |
| AC10 | Edit mode, empty URL + Apply is refused inline (`Enter a link URL.`), not an unwrap; Remove link unwraps to text, one undo step | `#link-error`; `querySelector("a") === null` after Remove |
| AC11 | Edit mode, Title cleared to whitespace + Apply shows `Give the link a title.` and writes nothing | `#link-error` text |
| AC12 | `Esc`, `×`, Cancel and backdrop close with no write; `Esc` does not also exit hybrid | `isDirty()` false; still in hybrid after `Esc` |
| AC13 | After close the selection is restored and the link lands on the original selection (browser: the `prompt()` blur no longer applies) | `getSelection()` in the Chromium hybrid suite |
| AC14 | Caret in a resolved wikilink + `Mod+K` does not open the dialog; notifies `Edit wikilinks in source mode.`; the wikilink serializes byte-identical | Notify spy; `md()` |
| AC15 | Phone: tapping Add link after the tap collapses the live selection opens the dialog prefilled with the captured text | jsdom `savedToolbarRange` path (`tests/dom/test_dom.js`) |
| AC16 | The back gesture closes the dialog, not the edit session; on the phone shell `Esc` does the same (the capture handler yields while a body dialog is open) | `NB.dialog.requestClose()` closes the dialog and `NB.hybrid.isActive()` stays true; `mobile.js` keydown guard |
| AC17 | A re-render while the dialog is open (external change) makes Apply close without writing or throwing, with the stale notify | Detached-range scenario; DOM unchanged |
| AC18 | Every successful add/edit/remove is exactly one undo step; a cancel, refusal or no-op is zero | Undo restores the pre-dialog DOM; dirty flag |
| AC19 | Source mode's edit-bar link still uses its prompt and is unchanged | `editbar.js` untouched; source-mode link test passes |

Tests: `tests/dom/test_dom.js` for AC2–AC12, AC14–AC18 (`#link-dialog` in the fixture and
`link-dialog.js` in the module list), `tests/browser/test_hybrid_browser.js` for AC13 and the
scheme matrix. The phone-shell keydown path (§6) is covered by the `mobile.js` guard and needs
a device check; the browser mobile suite has no link-dialog case yet.
