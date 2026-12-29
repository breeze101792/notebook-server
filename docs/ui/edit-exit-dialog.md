# Edit-exit dialog — the unsaved-changes choice for WYSIWYG exits

Status: Current spec — shipped (`#edit-exit-dialog` and
`static/js/edit-exit-dialog.js` (`NB.editExitDialog`), and the Revert control
`#revert-edit-btn` in the hybrid edit bar).

Reference mockup: [`edit-exit-dialog-mockup.html`](edit-exit-dialog-mockup.html) — dark and light:
the three modes with the real copy, the failure mode with
`Top-level reorder refused: render-mismatch`, the Revert control in the desktop
edit bar and in the phone strip, and the 390 px phone dialog. It is illustrative;
this document is normative.

**Normative source.** This document owns the `#edit-exit-dialog` surface — its title, copy,
button order, mode-specific visibility, keyboard, phone rules and CSS — and the
`#revert-edit-btn` control in the hybrid edit bar. The **frame** is owned by
[`dialogs.md`](dialogs.md) §1; this document fills it and does not redefine it. The
**mechanism** — autosave suspension, the single-flight `exitFlow` guard, one discard
implementation (`discardAndExit()`), the focus/range restore, `NB.dialog.isOwner(overlay)`,
module load order and the service-worker cache — is owned by
[`../architecture/hybrid-editing.md`](../architecture/hybrid-editing.md) §5.6.1 and is
**not restated here**. The hybrid surface is [`hybrid-mode.md`](hybrid-mode.md); the edit
bar's geometry and groups are [`edit-bar-density.md`](edit-bar-density.md); the edit-mode
state machine is [`edit-modes.md`](edit-modes.md).

**Prerequisite.** None new. The frame numbers are [`dialogs.md`](dialogs.md) §1. The
`#edit-exit-dialog` CSS block (§7) declares the `dialogs.md` §10.2 E3/E7/E8 **values**
under its own id, because the §10.3 selectors name only the shipped overlay ids;
`dialogs.md` §10.2 stays owned by `dialogs.md`.

**Why it exists.** Every hybrid exit path asked in a native `window.confirm`: it cannot
show a failure reason without flattening it into a string, cannot offer Save beside an
honest discard, blocks the event loop, and prints the origin. The hybrid surface also had
no direct Revert control — the only way to throw edits away was to leave through Close and
let the prompt's Cancel discard them. One body dialog states the choice three ways (Save
and exit · Discard and revert · Keep editing), shows a serialization failure as its own
mode with Save unavailable, and gives the edit bar a visible `Revert` button that opens the
same decision.

Paths: `style.css` is `static/css/style.css`; `index.html` is `templates/index.html`;
`hybrid.js`, `tabs.js`, `mobile.js`, `dialog.js`, `shortcuts.js` and the new
`edit-exit-dialog.js` are under `static/js/`. Every claim about current code cites
`file:line`.

---

## 1. Callers and scope

One overlay and one module serve every path in this table. The mode is fixed by the caller;
the caller runs the result (the dialog owns no decision and no note state).

| Caller | Mode | Trigger | Source |
|---|---|---|---|
| Edit-bar **Close** / phone **Done** | `exit` | `#close-edit-btn`; dirty session only | `hybrid.js` `onClose()` → `closeSession()` (`hybrid.js:10927` today a `confirm`) |
| Top-bar `#edit-toggle`, `Mod+E`, source chords, tab `Edit ▸` | `exit` | `exitForModeChange()` with **autosave off**; autosave on saves silently and never opens the dialog | `hybrid.js:10989` today a `confirm` |
| Tab close, active dirty hybrid tab | `exit` | `tabs.close()` through `NB.hybrid.requestExit({ silent: false, onClosed })`; `close()` stays synchronous (§4.2) | `tabs.js:1040-1044` today a `confirm` |
| Reload from disk (`#brand` reload, the phone note menu's Reload), active hybrid session | `exit` | `viewer.reload()` first runs `NB.hybrid.requestExit({ silent: false, onClosed })` and reloads in `onClosed`; clean session exits synchronously, dirty opens the dialog | `viewer.js:1877-1905`, `:2560-2562`; `mobile.js:1626` — today reloads over the live edit with no prompt |
| **Revert** button | `revert` | `#revert-edit-btn` → `NB.hybrid.revert()`; dirty session only (a clean session exits with no dialog — the clean branch of the flow) | new control (§4.4) |
| Serialization failure on any explicit save/exit path | `failure` | `handleSerializeFailure(err)`; `save()`, Close/Done, mode change, tab switch, reload, `exit()`'s save path | `hybrid.js:10801-10811` today a `confirm` |
| External change while dirty | — | **stays native** `window.confirm`; deferred while the exit dialog is up (`../architecture/hybrid-editing.md` §5.6.1 "external change") | `hybrid.js:13071` |
| Source (CodeMirror) dirty close / switch | — | **stays native** | `viewer.js:1835`, `:1882` |
| Bulk tab close (`Close others` / `right` / `left`) | — | **stays one native `confirm`**; its dirty filter now also counts a dirty hybrid session (`NB.hybrid.hasUnsaved()`) | `tabs.js:1660-1669` (`:1662`, `:1665`) |

Out of scope: the source-mode prompts above; the external-change prompt
([`hybrid-mode.md`](hybrid-mode.md) §6.5); the other native confirms in
[`dialogs.md`](dialogs.md) §6.4; the delete-file/folder confirm (`sidebar.js:1474`); the
Settings prompts (`settings.js`); the designer dirty guards
([`diagram-designers.md`](diagram-designers.md)); the discard's implementation
([`../architecture/hybrid-editing.md`](../architecture/hybrid-editing.md) §5.6.1).

---

## 2. The frame it inherits

Every rule below is [`dialogs.md`](dialogs.md) §1 applied to this surface. The exit dialog
is the seventh dialog, not a new kind.

| Rule | Value | Source |
|---|---|---|
| DOM order | A direct body child, after `#link-dialog` (`index.html:987-1018`) and before `#settings-overlay` (`index.html:1033`) | `dialogs.md` §1.1 |
| z-index | 2000 (`--z-modal`); no raise — it never opens from Settings | `dialogs.md` §1.1–§1.2 |
| Box | `.settings-modal.auth-modal`: `min(420px, 92vw)` wide, height to content, capped 92vh | `dialogs.md` §1.2, §1.6; `style.css:3245-3254` |
| Header | title `<h2 id="edit-exit-dialog-title">`; `×` `.icon-btn`; `NB.windows` injects the maximize control before it | `dialogs.md` §1.3, §1.7 |
| Body | `.settings-body.auth-form`: `padding: 14px 18px 18px`; copy only, **no form fields** | `dialogs.md` §1.4; `style.css:3258-3262` |
| Body copy | `<p class="auth-help">` — `--text-muted`, `.93rem`, `margin: 4px 0 12px`; the one failure line is `--danger` (§7) | `style.css:3264-3268` |
| Footer | `.settings-form-actions` inside the form body: `padding: 6px 0`, gap 8, right aligned, no border, the body's 18 px side padding; the 12/18 bordered `.settings-footer` is not used | `dialogs.md` §1.5; `style.css:2864-2868` |
| Window chrome | drag by the header, one bottom-right resize grip, maximize; geometry persists under `edit-exit-dialog` | `dialogs.md` §1.7; `windows.js` |
| Containment | `NB.dialog.open(overlay, { initialFocus, fallbackFocus, onCloseRequest })`; `NB.dialog.close` on every close path; `NB.dialog.isOwner(overlay)` (new, beside `isOpen()`) is how the module checks ownership before its one exit | `dialogs.md` §1.8; `dialog.js:78-141`; `../architecture/hybrid-editing.md` §5.6.1 "4" |
| Refusal | `open()` refuses while another `NB.dialog` overlay owns the dialog | §4.3; `../architecture/hybrid-editing.md` §5.6.1 "4" |
| Validation slot | **none.** Copy only; the failure reason is a body paragraph, not an `.auth-error` slot | §3 |
| Busy state | **none.** The dialog closes before any request starts, so no request can be in flight while it is up. On `Discard and revert` the flow makes `#viewer-content` read-only for the GET window instead (`../architecture/hybrid-editing.md` §5.6.1 "read-only for the discard") | `dialogs.md` §1.11 |

The dialog's own additions are the mode switch (title and copy), the hidden `Save and
exit` in two modes, and the danger hover on `Discard and revert`.

### 2.1 Focus, return and the phone back gesture

| Part | Value |
|---|---|
| `initialFocus` | `#edit-exit-keep` — **Keep editing**, the safe answer. `Discard and revert` is never the initial focus |
| `fallbackFocus` | `#viewer-content` — the dialog's opener is an edit-bar button or a tab; when the flow restores the range itself the page is the fallback (`dialog.js:125-126`) |
| `onCloseRequest` | answers `"cancel"` (Keep editing). Without it `NB.dialog.requestClose()` returns false, the phone back gesture skips the dialog and leaves the edit session behind it (`dialog.js:138-141`, `mobile.js:1876-1882`) |
| Focus after `"cancel"` | The flow focuses `#viewer-content` and restores the saved caret range **after** `NB.dialog.close()` (inert must be cleared first) — [`../architecture/hybrid-editing.md`](../architecture/hybrid-editing.md) §5.6.1 "5. Focus and range". The range restore belongs to the flow, not to this dialog |
| Focus after `"save"` / `"discard"` | The session ends; focus follows the edit-mode exit rule (`hybrid-mode.md` E5) |

---

## 3. Anatomy

```
#edit-exit-dialog                                  .settings-overlay (body child)
└── .settings-modal.auth-modal[role=dialog]        aria-modal, labelled by the title, described by #edit-exit-dialog-help
    ├── .settings-header
    │   ├── h2#edit-exit-dialog-title              "Unsaved changes" | "Can’t save this note" | "Revert changes?"
    │   ├── button.win-max                         injected by NB.windows
    │   └── button#edit-exit-dialog-close          ×
    └── div.settings-body.auth-form
        ├── div#edit-exit-dialog-help              the description target (wraps the four copy paragraphs)
        │   ├── p#edit-exit-lead.auth-help          entry sentence, or the failure lead
        │   ├── p#edit-exit-reason.auth-help        the serialization message verbatim; hidden except in failure
        │   ├── p#edit-exit-hint.auth-help          the Ctrl/Cmd+Z sentence; hidden except in failure
        │   └── p#edit-exit-effect.auth-help        what discarding leaves
        └── .settings-form-actions
            ├── button#edit-exit-keep.settings-action            Keep editing  (default focus)
            ├── button#edit-exit-discard.settings-action         Discard and revert
            └── button#edit-exit-save.settings-action--primary   Save and exit (hidden in failure and revert)
```

| Part | Rule |
|---|---|
| Title | One line, set per mode (§4.1); `h2`, `id="edit-exit-dialog-title"` |
| Lead | One sentence: the entry line for `exit` and `revert`, the failure lead for `failure` |
| Reason | `#edit-exit-reason`, `hidden` in `exit` and `revert`; in `failure` it holds `reason` **verbatim**, no prefix, no added punctuation, `--danger` (§7) |
| Hint | `#edit-exit-hint`, `hidden` in `exit` and `revert`; `failure` shows `Ctrl/Cmd+Z may undo the last structural change.` — the shipped sentence (`hybrid.js:10806`) |
| Effect | `#edit-exit-effect`, always visible: what Discard and revert leaves |
| Keep editing | `#edit-exit-keep`, secondary, leftmost, `initialFocus`, present in every mode |
| Discard and revert | `#edit-exit-discard`, secondary, present in every mode; danger hover (§7.1 EE2). **Never** a danger-filled button |
| Save and exit | `#edit-exit-save`, `settings-action--primary`, rightmost; visible in `exit` only; `hidden` in `failure` and `revert` |

The footer holds **three buttons in `exit` and two in `failure` and `revert`** —
`dialogs.md` §1.5 allows up to three. The three-button footer has one primary; the
two-button footers have none, because neither offers a save. Button order is DOM order:
Keep editing → Discard and revert → Save and exit.

**Save is hidden, not disabled, in `failure` and `revert`.** A disabled primary would
advertise a control that cannot become enabled while the dialog is open (there is no field
to fix); the body says in words that Save is not offered. Recorded as a decision, not an
exception: no other state has a disabled button.

---

## 4. Behaviour and copy

One overlay, three modes. `NB.editExitDialog.open({ mode, path, reason, onResult })` shows
it and returns a boolean (§4.5). The dialog shows copy and returns one of
`"save" | "discard" | "cancel"`; the caller performs the save, the discard or the stay.

### 4.1 The three modes and the copy table

`{path}` is the note's relative path from the note root, verbatim (`activePath`, e.g.
`notes/a.md`) — **not** the basename the retired tab-close confirm used (`tabs.js:1043`).
The path sits in straight double quotes, the shipped string (`hybrid.js:10927`); new prose
uses the app's curly apostrophes (`dialogs.md` §3.4).

| Slot | `exit` | `failure` | `revert` |
|---|---|---|---|
| Title `#edit-exit-dialog-title` | `Unsaved changes` | `Can’t save this note` | `Revert changes?` |
| Lead `#edit-exit-lead` | `You have unsaved changes in "{path}".` | `The note can’t be saved as it stands, so Save isn’t offered.` | `You have unsaved changes in "{path}".` |
| Reason `#edit-exit-reason` | `hidden` | `{reason}` verbatim, e.g. `Top-level reorder refused: render-mismatch` | `hidden` |
| Hint `#edit-exit-hint` | `hidden` | `Ctrl/Cmd+Z may undo the last structural change.` | `hidden` |
| Effect `#edit-exit-effect` | `Save and exit writes them first. Discard and revert restores the note as saved on disk and leaves edit mode.` | `Discard and revert restores the note as saved on disk and leaves edit mode. Keep editing, undo the last change, and save to keep your edits.` | `Discard and revert restores the note as saved on disk and leaves edit mode.` |
| Buttons | `Keep editing` · `Discard and revert` · `Save and exit` | `Keep editing` · `Discard and revert` | `Keep editing` · `Discard and revert` |
| `#edit-exit-save` | visible, primary | `hidden` | `hidden` |
| Results offered | `"save"`, `"discard"`, `"cancel"` | `"discard"`, `"cancel"` | `"discard"`, `"cancel"` |

Copy rules:

1. **The entry sentence stays verbatim**: `You have unsaved changes in "{path}".`
   (`hybrid.js:10927`, `:10989`). No mode rewords it.
2. **Every mode states what discarding leaves** — the note as saved on disk, and WYSIWYG
   edit mode. "Discard and revert" is not a synonym for "close the dialog".
3. **`reason` is the serializer's own message**, verbatim: `err && err.message ? err.message
   : String(err)` (`hybrid.js:10803`). The old `msgPrefix` (`Save failed: `,
   `Could not keep the unsaved edits: `) is not printed; the `failure` lead carries that
   meaning once instead of per call site. No period is added and the sentence is not
   trimmed.
4. **`failure` names the missing primary** in the lead, and names the keep path in the
   effect line (undo, then save). Save and exit is not offered and the body says so.
5. **One sentence per paragraph**; the mockup's line breaks are the four `<p>` elements in
   §3, not manual breaks.

### 4.2 What each result does, per caller

| Caller | `"save"` | `"discard"` | `"cancel"` |
|---|---|---|---|
| Close/Done (`closeSession`) | serialize the live DOM **after the answer** (`pendingMarkdown()`, then `doSave`, `hybrid.js:10933`), exit; a POST failure alerts `Save failed: …` and keeps editing (`:10935`) | `discardAndExit()` (`:10758-10795`); the note is read-only until it finishes | stay; session untouched |
| Mode change (`exitForModeChange`, autosave off) | serialize after the answer, save, then enter the requested mode; a failed POST stays in WYSIWYG and resolves `false` | `discardAndExit()`, then the mode change proceeds only when it resolved `true` | stay; resolves `false` |
| Tab close (`tabs.close()` → `requestExit({ silent: false, onClosed })`; `close()` stays synchronous) | save, exit, then `onClosed()` runs the tab drop; a clean hybrid tab exits and calls `onClosed()` synchronously (the deep-link tab-cap path `app.js:1963-1976`) | `discardAndExit()`, exit, then the tab closes — only when the flow resolved `true` | the tab stays open and hybrid stays active |
| Reload (`viewer.reload()` → `requestExit({ silent: false, onClosed })`) | save, exit, then reload in `onClosed()`; a failed POST alerts and reloads nothing | `discardAndExit()`, exit, then reload | no reload; session untouched |
| Revert (`#revert-edit-btn` → `NB.hybrid.revert()`) | never offered | `discardAndExit()`; resolves `true` once exited | stay; focus and range restored to the note |
| Serialization failure (`handleSerializeFailure`) | never offered | `discardAndExit()`; a tab switch proceeds on `true` | stay; focus and range restored |

Mechanism — when autosave is suspended, how `exitFlow` spans the wait, and why the discard
re-reads disk (a Close-discard now GETs the file, `hybrid.js:10771`) — is
[`../architecture/hybrid-editing.md`](../architecture/hybrid-editing.md) §5.6.1. A clean
session never opens the dialog on any flow (same state diagram).

### 4.3 Refusals, displacement and teardown

| Outcome | What the user sees |
|---|---|
| Another `NB.dialog` overlay owns the dialog when the flow asks (`NB.dialog.isOpen()` true and `NB.dialog.isOwner(overlay)` false), or this overlay is already visible | The dialog does not open; the flow keeps editing and returns its declined value (`open()` returns `false`, calls nothing). The user stays in WYSIWYG with the buffer intact |
| The dialog was displaced (another overlay opened over it) and a button is pressed | The dialog hides; the answer is `"cancel"` (Keep editing), never the clicked result — only when the session is still live (same path, same session) |
| Session torn down while the dialog is up (auth lock, special tab, recover rollback) | `exit()` calls `NB.editExitDialog.close(true)` in its synchronous head (`hybrid.js:10212` beside the link dialog's `close(true)`); the dialog hides and **the waiting flow is not answered** — no cancel handler, no focus restore, no autosave re-arm mid-teardown (architecture §5.6.1 "4") |
| A second request arrives while the dialog is up (Close, Save, `Mod+S`, tab switch, reload) | Nothing new starts: no second dialog, no serialize, no POST (`exitFlow`, architecture §5.6.1 "2") |
| An external change is detected while the dialog is up | No second prompt and no re-render over the dialog: the change is recorded and its normal native prompt runs after the session stays active (`endExitFlow`). "Save and exit" serializes after the answer, so an accepted reload is not overwritten |
| A `Discard and revert` click is in progress (dialog gone, file GET in flight) | `#viewer-content` is read-only until the exit finishes; a Keep-editing fallback restores it |

The UI contract has no busy, no disabled state and no error slot: every refusal ends with
the user still editing and the note unchanged.

### 4.4 The Revert control (`#revert-edit-btn`)

A visible way to throw the session's unsaved edits away without leaving through Close and
finding the discard choice inside a prompt.

| Property | Desktop | Phone |
|---|---|---|
| Element | `<button id="revert-edit-btn" class="eb" type="button" data-act="revert" hidden>` inside `.eb-actions` (`index.html:532-542`), between `#save-btn` (`:540`) and `#close-edit-btn` (`:541`) | same node |
| Label | icon only: `#nb-icon-refresh` (the circular arrow, `index.html:216-218`) at `--icon-md` | text `Revert` |
| Box | `--control-h-md` 30 × 30 (the standard `.eb`, `style.css:1149-1162`; 44 px on a coarse pointer ≥ 1024, `:1191-1196`) | `--control-h-touch` 44 high, `min-width: 44` (`style.css:9807-9815`) |
| Name | `aria-label` and `title`: `Revert unsaved changes and exit edit mode` | same |
| Visible when | hybrid is active, **clean or dirty** (not dirty-gated); shown in `enter()` beside `#layout-editor-btn` (`hybrid.js:10057-10060`), hidden in `exit()` (`:10218`) and `hidden` in the template | same |
| Hidden | source mode (`source-vim`, `source-plain`) and preview: the template's `hidden` stands and only `enter()` removes it | same |
| Relabel on a flip | One helper `NB.hybrid.refreshActionLabels()` writes all three controls (`#save-btn`, `#revert-edit-btn`, `#close-edit-btn`) from `isPhoneMode()`. `enter()` calls it (`hybrid.js:10062-10080`), and `mobile.js syncChrome()` calls it on **every** mode change while hybrid is active — the shipped phone-entering block (`mobile.js:127-138`) writes only Save/Done and runs one way only, and the desktop branch (`:1729-1754`) writes none of the three | `hybrid.js`, `mobile.js` |
| Click, dirty | Opens `revert` mode (§4.1): Discard and revert · Keep editing | same |
| Click, clean | No dialog: `revert()` exits through the clean branch of the flow, the same as a clean Close, because there is nothing to discard and the button's name says it exits edit mode. `revert` mode is only ever shown for a dirty session — the state diagram's "clean session (no dialog)" branch (`../architecture/hybrid-editing.md` §5.6.1) covers revert as it covers Close | same |
| `aria` | no `aria-pressed`; it is an action, not a toggle | same |

The button is a new member of `EDIT_BAR_HYBRID_ACTS` (`hybrid.js:8393-8405`) with
`data-act="revert"`, routed by `onEditBarClick` (`hybrid.js:8450`). It is **not** an
overflow candidate: the More menu never holds it. It is the third control in the action
group with Save and Close; width budget in [`edit-bar-density.md`](edit-bar-density.md) §3.

### 4.5 JS contract (`NB.editExitDialog`)

| Call | Contract |
|---|---|
| `open({ mode, path, reason, onResult })` | Returns `true` when the dialog opened, `false` when refused (§4.3). `mode` is `"exit"`, `"failure"` or `"revert"`; `path` fills `{path}`; `reason` fills `#edit-exit-reason` in `failure` only. `onResult(result)` is called **exactly once** on a live session, after the dialog has closed and `NB.dialog.close` has cleared inert, with `"save" | "discard" | "cancel"` — never `"save"` in a mode that does not offer it. Displacement answers `"cancel"` only while the session and path the flow captured still match; teardown never calls `onResult` |
| `close(silent)` | `silent === true`: the teardown call; hides the overlay, calls `NB.dialog.close(overlay)` when this overlay is the owner, drops the hooks **and calls nothing** — the waiting flow is abandoned, not answered. `silent` false or omitted: the same as Keep editing |
| `finish(result)` (internal, one exit) | Checks `NB.dialog.isOwner(overlay)` **before** hiding; not the owner → hide, drop hooks, no `NB.dialog.close`, answer `"cancel"` when the flow's session/path still match, otherwise nothing |

The module owns the overlay, the copy, the button visibility, `initialFocus`, focus
containment and the one `onResult` call. It owns no note state, never touches
`#viewer-content`, never saves, never discards, and never calls `NB.api`.

### 4.6 The autosave toast copy

`AUTOSAVE_PAUSED_NOTICE` (`hybrid.js:9433-9434`) currently reads
`Autosave paused — this change can't be saved. Exit to revert.` — which points at Close.
The new sentence names the control:

`Autosave paused — this change can't be saved. Use Revert to discard it.`

`hybrid.js:9490` shows it once per poisoned state; no other string changes.
[`hybrid-mode.md`](hybrid-mode.md) §6.2 and
[`../architecture/hybrid-editing.md`](../architecture/hybrid-editing.md) §5.6 must print
the same sentence.

### 4.7 Paths that stay native

These are **not** this dialog and must not be converted by this change:

- The external-change prompt while a hybrid session is dirty (`hybrid.js:13071`;
  [`hybrid-mode.md`](hybrid-mode.md) §6.5).
- The source (CodeMirror) dirty close and tab-switch prompts (`viewer.js:1835`, `:1882`).
- The bulk tab close's single confirm (`tabs.js:1665`), which lists the dirty names for a
  multi-tab close; its filter gains the active hybrid session (`NB.hybrid.hasUnsaved()`,
  `tabs.js:1662`) so a hybrid-only dirty session is counted, and the accepted confirm
  force-closes as today (`tabs.js:1668`).
- Everything in [`dialogs.md`](dialogs.md) §6.4.

---

## 5. Keyboard and ARIA

| Where | Key | Action |
|---|---|---|
| Anywhere in the dialog | `Esc` | Keep editing (`"cancel"`); `preventDefault()`, `stopPropagation()` so one press does not also reach hybrid |
| Anywhere in the dialog | `Tab` / `Shift+Tab` | header (maximize → `×`) → Keep editing → Discard and revert → Save and exit (when visible) → wraps (`NB.dialog`, `dialog.js:61-76`) |
| On a button | `Enter`, `Space` | that button. `Enter` is **not** a dialog-wide default: the focused button starts on Keep editing, so a reflexive `Enter` keeps editing |

Roles: `role="dialog" aria-modal="true" aria-labelledby="edit-exit-dialog-title"
aria-describedby="edit-exit-dialog-help" tabindex="-1"` on the box. The description
points at the copy wrapper `#edit-exit-dialog-help`, so the whole visible copy is the
description; the two `hidden` paragraphs are excluded while hidden.

| Element | Name | Notes |
|---|---|---|
| Box | the mode title | `aria-describedby` = `#edit-exit-dialog-help`; the description is the copy |
| `×` | `Close` (`title` and `aria-label`) | the shipped `.icon-btn` close |
| maximize | injected by `NB.windows` | the frame's control; not this doc's |
| `#edit-exit-keep` | `Keep editing` | text button; no icon |
| `#edit-exit-discard` | `Discard and revert` | text button; no icon |
| `#edit-exit-save` | `Save and exit` | text button, primary |

No live region: the copy is present when the dialog opens and is announced as the
description. The failure reason is text, not colour alone — `--danger` is the second signal
(`foundations.md` §3.4). No `aria-invalid`, no `required`, no field. While the dialog is
open, app shortcuts are inert: `shortcuts.js` `modalIsOpen()` (`shortcuts.js:260-263`)
matches `body > .settings-overlay:not([hidden])`, and the phone keydown guard yields for a
body dialog (`mobile.js:2041`).

---

## 6. Phone

The same `.settings-modal.auth-modal`, not a sheet: `min(420px, 92vw)` = **358.8 px** at
390 (`dialogs.md` §9.1), a scrim strip each side. Buttons take `min-height:
var(--control-h-touch)` 44 px (§7) and the footer wraps: at 16 px type the three labels
(`Keep editing`, `Discard and revert`, `Save and exit`) do not fit the 320.8 px content box,
so the rule is `flex-wrap: wrap` on `.settings-form-actions` rather than a clip or a
shorter label. The wrapped rows stay right aligned. (Label widths are unmeasured; verify
at 390 when landing — AC14.)

`Revert` is a text button there (`--control-h-touch`, `min-width: 44`) inside the sticky
`.eb-actions` group: the phone strip reads Save (💾) → Revert → Done and scrolls sideways
beside them (`style.css:9799-9820`).

Back gesture: closes the dialog as Keep editing (§2.1), never the edit layer. The keyboard-up
overlap is the shared dialog gap (`dialogs.md` §9.2); the dialog does not set `--m-kb`.

---

## 7. Tokens and CSS

No token is added. The frame, the header, the footer and the copy class are the shipped
ones ([`dialogs.md`](dialogs.md) §1, §10.1; `.auth-help` at `style.css:3264-3268`). The
`#revert-edit-btn` uses the standard `.eb` rules (`style.css:1149-1162`, `:1768`, phone
`:9799-9820`); nothing new is declared for it.

One `#edit-exit-dialog` block, appended at the end of `style.css` after the `#link-dialog`
block (`style.css:12951-12979`) — the file's growth pattern, the same placement
[`link-dialog.md`](link-dialog.md) §7 uses:

```css
/* ---------- Edit-exit dialog (docs/ui/edit-exit-dialog.md §7) ---------- */
/* dialogs.md §10.2 E3/E7/E8 and the guidelines §2 hover-danger rule, scoped
 * to this dialog: the dialogs.md selectors name only the shipped overlay ids. */
#edit-exit-dialog .settings-modal :focus-visible { outline: var(--focus-ring); outline-offset: 1px; }
#edit-exit-dialog .settings-action {
  height: var(--control-h-md);
  padding: 0 var(--space-3);
  font-size: var(--text-ui);
  line-height: var(--lh-flat);
}
#edit-exit-dialog .auth-help { overflow-wrap: anywhere; }
#edit-exit-dialog .edit-exit-reason { color: var(--danger); }
#edit-exit-dialog #edit-exit-discard:hover:not(:disabled) {
  background: var(--surface-raised);
  border-color: var(--border-strong);
  box-shadow: inset 0 0 0 var(--stroke-1) var(--danger);
}
#edit-exit-dialog .auth-form { touch-action: auto; max-height: calc(92vh - 130px); overflow-y: auto; }
@media (max-width: 860px), ((pointer: coarse) and (max-width: 1023px)) {
  #edit-exit-dialog .settings-action { min-height: var(--control-h-touch); }
  #edit-exit-dialog .settings-form-actions { flex-wrap: wrap; }
}
```

- The reason line is a `<p class="auth-help edit-exit-reason">`: `.auth-help` gives the
  size, margin and wrap; `.edit-exit-reason` swaps the colour to `--danger`, which clears
  4.5:1 on `--surface-panel` in both themes (`foundations.md` §3.4, `dialogs.md` §7).
- The phone rule is the `dialogs.md` §10.2 E7 block (44 px targets, `flex-wrap` on the
  footer, the export-dialog precedent at `dialogs.md` §10.3); `font-size: 16px` is not
  needed because the dialog has no text field.
- `overflow-wrap: anywhere` keeps a long path or a long serializer message inside the
  382 px body.

### 7.1 Exceptions

Each is a recorded value, not a new visual decision.

| # | Exception | Why | Delta |
|---|---|---|---|
| **EE1** | `:focus-visible` ring `var(--focus-ring)` at `outline-offset: 1px` | the dialog body pads by 18 px; the shared 2 px outset ring would touch the seam (`guidelines.md` §6; `dialogs.md` §10.2 E3) | ring appears only on keyboard focus |
| **EE2** | `Discard and revert` hover: face and border unchanged, `inset 0 0 0 1px var(--danger)` ring — the `guidelines.md` §2 hover-danger rule | the action discards the session's unsaved edits and is not the primary. A filled danger button is rejected (white on `--danger` is 2.78:1, `dialogs.md` §13), so the ladder's danger hover is the one destructive marker; `--danger` as text is not used | hover only; nothing changes at rest |
| **EE3** | Phone: 44 px `min-height` on the three buttons and `flex-wrap: wrap` on the footer | the `dialogs.md` §10.2 E7 values under a new id; the three labels do not fit the 320.8 px content box at 390 | phone only; no desktop delta |
| **EE4** | `.auth-form` `touch-action: auto`, `max-height: calc(92vh - 130px)`, `overflow-y: auto` | the `dialogs.md` §10.2 E8 values under a new id (the box sets `touch-action: none`, `style.css:1839`) | none |

EE2 is the only paint at rest–adjacent change and it is hover only. Registered in
[`guidelines.md`](guidelines.md) §6 with the dialog frame's `+1 px` focus row.

---

## 8. Proposals, not applied

| # | Proposal | Why | Cost |
|---|---|---|---|
| P1 | An **Undo the last change** button in `failure`, instead of the `Ctrl/Cmd+Z` hint | one click instead of a chord | the dialog would drive history after the session's range restore; the hint plus the live undo listener is the shipped answer (`../architecture/layout-editor.md` §3.1) |
| P2 | Remember the user's last answer and skip the dialog | fewer clicks for a repeat user | it reintroduces the silent choice the dialog exists to remove |
| P3 | A `close` mode with its own title (`Close "a.md"?`) for tab close | the word matches the gesture | a fourth mode and a second copy table for the same three results; tab close reuses `exit` (§1) |
| P4 | A danger-filled `Discard and revert` | stronger signal | white on `--danger` fails 2.78:1; only the hover ring is used (§7.1 EE2) |
| P5 | Show the file's dirty line count or a diff preview | more information before discarding | a read the dialog does not need to make a choice; the path is named |

---

## 9. Acceptance criteria

`style.css` is `static/css/style.css`. Each criterion names the file and an observable
result. `NB.editExitDialog` is `static/js/edit-exit-dialog.js`.

| # | Criterion | File | Observable |
|---|---|---|---|
| **AC1** | The overlay is a direct body child after `#link-dialog` and before `#settings-overlay`, `#edit-exit-dialog`, `.settings-modal.auth-modal`, z 2000, with the injected maximize, the `×`, and geometry persisting under `edit-exit-dialog` | `index.html`, `style.css` | DOM order; `getComputedStyle(overlay).zIndex === "2000"`; drag and reload restore the box |
| **AC2** | Close/Done on a dirty hybrid session opens the dialog in `exit` mode and calls no `window.confirm`: title `Unsaved changes`, lead `You have unsaved changes in "notes/a.md".`, buttons `Keep editing` · `Discard and revert` · `Save and exit` | `hybrid.js`, `edit-exit-dialog.js` | dialog visible; `#edit-exit-dialog-title`, `#edit-exit-lead` text; a `window.confirm` spy records zero calls |
| **AC3** | `Save and exit` serializes the live DOM after the answer, writes the bytes when they differ, and exits; a POST failure alerts `Save failed: …` and keeps editing | `hybrid.js` | one `POST /api/file`; `NB.hybrid.isActive()` false; with a throwing `NB.api.saveFile`, one alert and the session active and autosave re-armed (AC20) |
| **AC4** | `Discard and revert` runs `discardAndExit()` — no POST, a GET allowed — restores the note as saved on disk (a fresh disk copy wins over the cache) and exits | `hybrid.js` | zero `POST /api/file`; `NB.viewer.getSavedContent(path)` equals the fresh bytes; session exited |
| **AC5** | `Keep editing`, `Esc`, `×`, a backdrop click and the phone back all answer `"cancel"`; hybrid stays active with the DOM byte-identical; `Esc` does not also exit hybrid | `edit-exit-dialog.js`, `hybrid.js` | session active, `innerHTML` unchanged, `#viewer-content` focused, `getSelection()` at the saved range; `NB.dialog.requestClose()` returns true once |
| **AC6** | Default focus is `#edit-exit-keep` in every mode; `Discard and revert` is never the initial focus; `Enter` on the initial focus keeps editing; the Tab cycle is header → Keep editing → Discard → Save and exit → wraps | `edit-exit-dialog.js` | `document.activeElement.id === "edit-exit-keep"` after open; Tab walk order |
| **AC7** | Mode change with autosave off (top-bar `#edit-toggle`, `Mod+E`, source chords, tab `Edit ▸`) opens the same `exit` dialog: save exits into the target mode, discard reverts and proceeds only when `discardAndExit()` resolved `true`, keep editing stays in WYSIWYG and resolves `false` | `hybrid.js`, `viewer.js` | three branches observed through `NB.viewer.toggleEditMode` |
| **AC8** | Serialization failure on any explicit path opens `failure` mode: title `Can’t save this note`, `#edit-exit-reason` holds the message verbatim (`Top-level reorder refused: render-mismatch`), `#edit-exit-hint` shows the `Ctrl/Cmd+Z` sentence, `#edit-exit-save` is `hidden`, and only `Discard and revert` / `Keep editing` are offered | `edit-exit-dialog.js`, `hybrid.js` | text of the three paragraphs; `#edit-exit-save.hidden === true`; `#edit-exit-reason` computed colour is `--danger` |
| **AC9** | `open()` refused while another `NB.dialog` overlay owns the dialog: returns `false`, shows nothing, calls no `onResult`; the flow keeps editing | `edit-exit-dialog.js` | with `#link-dialog` open, `NB.editExitDialog.open(...)` returns `false`; no `onResult` call; hybrid unchanged |
| **AC10** | The module's one exit checks `NB.dialog.isOwner(overlay)` before hiding; a displaced dialog answers `"cancel"` on a button press, never `"save"` or `"discard"` | `edit-exit-dialog.js`, `dialog.js` | opening another dialog over it then clicking `#edit-exit-discard` resolves `"cancel"` and runs no discard |
| **AC11** | `hybrid.js` `exit()` closes the dialog through `NB.editExitDialog.close(true)` in its synchronous head, before its first `await`; the torn-down flow is **not** answered — `onResult` is not called, no focus/range restore, no autosave re-arm mid-teardown, no save and no discard | `hybrid.js:10209-10212` | `NB.hybrid.exit(false)` while the dialog is up: overlay hidden, `onResult` zero calls, no `POST`, no GET from a discard, `exit()` completes |
| **AC12** | Tab close on the active dirty hybrid tab opens the `exit` dialog (no native confirm) and closes the tab only when the flow resolved `true`: save writes then closes, discard reverts then closes, keep editing leaves the tab open and hybrid active. `tabs.close()` stays synchronous: a clean hybrid tab exits and calls `onClosed` synchronously, so the deep-link tab-cap path (`app.js:1963-1976`) still closes then opens. A source-dirty or non-hybrid tab keeps the native confirm | `tabs.js`, `hybrid.js`, `app.js` | tab set and file bytes per branch; `window.confirm` spy zero for the hybrid branch; deep link into a full tab set with a clean hybrid tab closes and opens |
| **AC13** | Bulk close counts a dirty active hybrid session in its one native confirm and force-closes silently on accept; the external-change prompt and the source dirty close still call `window.confirm` | `tabs.js:1660-1669`, `hybrid.js:13071`, `viewer.js:1835` | bulk close with only a dirty hybrid session prompts once, naming the note; the external-change and source prompts still fire |
| **AC14** | Phone: the dialog is 358.8 px at 390 (not a sheet), every button is ≥44 px high, the footer wraps with no horizontal overflow, and the back gesture answers `"cancel"` without leaving the edit layer | `style.css`, `edit-exit-dialog.js` | 390 × 844: box width 358.8 ±0.5, `scrollWidth === clientWidth` on the box, button heights ≥44, edit layer intact |
| **AC15** | `#revert-edit-btn` sits in `.eb-actions` between `#save-btn` and `#close-edit-btn`, visible whenever hybrid is active (clean or dirty), hidden in source mode and preview; desktop icon `#nb-icon-refresh` at 30 px with `aria-label`/`title` `Revert unsaved changes and exit edit mode`; phone text `Revert` at ≥44 px; `NB.hybrid.refreshActionLabels()` relabels all three controls from `isPhoneMode()`, called by `enter()` and by `mobile.js syncChrome()` on a flip in **both** directions | `index.html`, `hybrid.js`, `mobile.js`, `style.css` | id order in `.eb-actions`; `hidden` false only in hybrid; label pair after a phone→desktop and a desktop→phone `matchMedia` flip |
| **AC16** | `Revert` on a dirty session opens `revert` mode (two buttons, no `Save and exit`); discard reverts and exits; keep editing restores focus and range to `#viewer-content`. `Revert` on a clean session opens no dialog and exits like a clean Close | `hybrid.js` (`revert()`) | dialog visible and `#edit-exit-save.hidden`; clean case: dialog never shown, session exited |
| **AC17** | The autosave serialization failure toast reads `Autosave paused — this change can't be saved. Use Revert to discard it.`, once per poisoned state | `hybrid.js:9433-9434`, `:9490` | notify spy text; exactly one per poisoned state |
| **AC18** | No new token or hex; the block in §7 is the only CSS added; the focus ring, reason colour and hover-danger ring match §7.1 | `style.css` | grep the diff for hex literals; computed `outline-offset: 1px` on keyboard focus; hover ring colour `--danger` |
| **AC19** | The mockup is self-contained and draws the states the doc names | `docs/ui/edit-exit-dialog-mockup.html` | opens offline; both themes; three modes; failure reason; Revert in the desktop bar and phone strip; 390 board |
| **AC20** | No path that leaves the session active leaves autosave suspended: after Keep editing, a POST-failure `Save failed` alert on Close or mode change, a `discardAndExit()` that resolves `false` while active, or a refused/displaced dialog, a later idle edit still autosaves (flag cleared, timer re-armed) | `hybrid.js` (`endExitFlow()`), architecture §5.6.1 "1" | throwing `NB.api.saveFile`: alert, session active, then a second edit autosaves after the delay; one POST on the retry |
| **AC21** | An external change detected while the dialog waits opens no second prompt and re-renders nothing; it runs its native prompt after Keep editing. On `Save and exit` the bytes are serialized after the answer: if the user accepted a reload in between, the flow exits on the reloaded bytes and POSTs nothing | `hybrid.js` (external-change handler, `closeSession`, `exitForModeChange`) | watcher tick while the dialog is up: no `confirm` call and DOM unchanged; accept reload then Save and exit: zero POST, session exited, saved content equals the fresh file |
| **AC22** | Reload from disk (`#brand` reload, the phone note menu's Reload) on an active hybrid session runs the exit flow first: clean exits synchronously then reloads; dirty opens the `exit` dialog — Save and exit writes then reloads, Discard and revert reverts then reloads, Keep editing reloads nothing and the DOM is unchanged | `viewer.js:1877-1905`, `mobile.js:1626`, `hybrid.js` | reload click per branch; `NB.hybrid.isActive()` false after reload; Keep editing: no render, dirty kept |
| **AC23** | During a `Discard and revert` the note is not editable: the discard branch sets `contenteditable="false"` before awaiting the file GET; a `discardAndExit()` that resolves `false` while active restores `contenteditable="true"` and the caret range | `hybrid.js` | with `NB.api.getFile` held open, `viewerContentEl.getAttribute("contenteditable") === "false"`; a failed discard restores `true` and focus |

### 9.1 Existing tests these paths use today

The jsdom harness has its **own** HTML fixture (`tests/dom/test_dom.js:300-2196`) and its own
module list (`evalIn(read(...))` at `:3291-3355`); `templates/index.html` is not loaded by
it. So the fixture needs the `#edit-exit-dialog` markup (after `#link-dialog`,
`tests/dom/test_dom.js:648-677`), the `#revert-edit-btn` button in the duplicated edit bar
(after `#save-btn`, `:455`, before `#close-edit-btn`, `:456`), and
`evalIn(read("static/js/edit-exit-dialog.js"))` after `:3333`
(`static/js/link-dialog.js`). Tests then drive the real buttons and ids, with no `confirm`
stub.

| Site | What it pins today | Change |
|---|---|---|
| `tests/dom/test_dom.js:10727-10738` | Close on a dirty hybrid table edit with `window.confirm = () => true` saves and exits | click `#edit-exit-save`; assert `window.confirm` never called |
| `tests/dom/test_dom.js:11962-11978` | hybrid Close inside the input debounce: `confirm = () => true` saves, exits, keeps text | click `#edit-exit-save` |
| `tests/dom/test_dom.js:26182-26199` | layout-editor refused reorder on `hybrid.save()`: `confirm` receives `Top-level reorder refused…`, decline stays | `failure` mode: `#edit-exit-reason` text, `#edit-exit-save.hidden`, click `#edit-exit-keep`; no `confirm` |
| `tests/dom/test_dom.js:26441-26700` — `serialization escape` parts 1, 1b, 2, 3, 4, 4b, 5, 6 (`:26434-26700`) | `handleSerializeFailure` accept → exits / decline → stays; `exitForModeChange`, `commitForTabSwitch`, `save()` and the Save button click, overlapping save during discard (`:26627`), revert reads disk | each accept = `#edit-exit-discard`, each decline = `#edit-exit-keep`; the old copy regexes — `/Save failed:/`, `/Could not keep the unsaved edits:/` (`:26469`, `:26582`), `/discard unsaved changes/i`, `/revert to the saved note/i`, `/leave WYSIWYG mode/i` (`:26471-26473`, `:26575-26578`) — are **replaced, not relocated**: the new copy drops the `msgPrefix` and does not contain those phrases (§4.1 rule 3), so assert `#edit-exit-reason` (verbatim message), `#edit-exit-hint` (Ctrl/Cmd+Z), the `failure` title/lead and the button labels instead; the one-prompt / one-`getFile` assertions stay (`../architecture/hybrid-editing.md` §5.6.1 "Test seams") |
| `tests/dom/test_dom.js:26701-26732` — `serialization escape` part 7 | Close prompt wording `OK: save and exit.` / `Cancel: discard unsaved changes…`; mode-switch prompt `OK: save and exit.` / `Cancel: keep editing.` | restate against the dialog: three labels, lead sentence, Save and exit saves, Keep editing stays |
| `tests/dom/test_dom.js:26758-26785` — part 8b | autosave serialization failure toasts once, matched on `/Autosave paused/` | update the matcher or add the new sentence for AC17 |
| `tests/dom/test_dom.js:20554-20592` — `hybrid close` | dirty active hybrid tab close prompts once via `window.confirm`, then exits hybrid | click `#edit-exit-discard`; assert the dialog named `notes/…`; `confirm` spy zero |
| `tests/dom/test_dom.js:60608-60648` — `edit-modes` AC5 | `confirm = () => false` Cancel stays in hybrid, `confirmCount === 1` and `/keep editing/`; then `confirm = () => true` saves | first case clicks `#edit-exit-keep` (dialog opened once); second clicks `#edit-exit-save`; `confirm` count becomes zero, dialog-open count one |
| `tests/dom/test_dom.js:8040`, `:8384`, `:8703`, `:8789-8815`, `:9456-9465`, `:12026`, `:13351-13401` | source-mode close / tab-switch confirms | unaffected — these are source paths and stay native |
| `tests/dom/test_dom.js:19504-19555` | external change while dirty (hybrid) | stays native; must pass unchanged |
| `tests/browser/test_hybrid_browser.js:866-1005` | `page.on("dialog")` on the toggle path with autosave off: cancel stays, accept saves; a failed save alerts | the two "asks" cases become the dialog: wait for `#edit-exit-dialog`, assert copy, click `#edit-exit-keep` (cancel case) or `#edit-exit-save` (accept case); `dialogs.length` is 0 for both; the `Save failed` alert case stays |
| `tests/browser/test_hybrid_browser.js:138-141` (`saveAndExit`) and every `#close-edit-btn` click (`:436`, `:620`, `:664`, `:855`, `:1512`, `:1627`, `:1911`, `:2027`, `:3011`, `:3056`, `:3385`, `:3434`, `:3747`, `:3808`, `:3965`, `:4468`, `:4578`, `:6643`, `:7084-7216`, `:7348-7513`) | exits with no prompt because the session is clean | audit each: a click that leaves a **dirty** hybrid session now opens the dialog and must click `#edit-exit-discard` or save first. `saveAndExit` is unaffected (it saves first) |
| `tests/dom/test_dom.js:24483` and `tests/browser/matrix/controls*.json` | `#layout-editor-btn` precedes `#preview-btn`; the matrix enumerates bar buttons | order assertion unaffected (Revert goes after `#save-btn`); regenerate the control matrix for `#revert-edit-btn` |
| `tests/test_app.py:329` | asserts `const CACHE = "notebook-v53";` | the new module joins `PRECACHE` (`sw.js:187` beside `link-dialog.js`) and the cache bumps to `notebook-v54`; update this assertion |

### 9.2 New cases to add

| AC | Suite | Case |
|---|---|---|
| AC2–AC6 | `tests/dom/test_dom.js` | a new `#edit-exit-dialog` block: open per mode, copy, focus, Tab cycle, Esc/×/backdrop/back, each result; `window.confirm` spy zero |
| AC8 | `tests/dom/test_dom.js` | poison the DOM, `save()`, assert `failure` copy and `#edit-exit-save.hidden`; discard exits, keep editing stays |
| AC9–AC11 | `tests/dom/test_dom.js` | open `#link-dialog` then refuse; displace the dialog by opening another overlay then click discard; `exit(false)` while the dialog waits |
| AC12–AC13 | `tests/dom/test_dom.js` | tab close per branch; bulk close with only a hybrid-dirty session; external-change confirm still native |
| AC15–AC16 | `tests/dom/test_dom.js` | `#revert-edit-btn` visibility clean/dirty/source/preview, label flip, dirty revert dialog, clean revert no dialog, caret restored on keep editing |
| AC7, AC12, AC14 | `tests/browser/test_hybrid_browser.js` | real browser: mode switch autosave off through the dialog; dirty tab close with the dialog; 390 phone widths and wrapped footer |
| AC17 | `tests/dom/test_dom.js` | part 8b reads the new sentence |
| AC18 | browser + static | computed focus ring offset 1 px; hover ring on `#edit-exit-discard` |
| AC20 | `tests/dom/test_dom.js` | POST-failure alert on Close and on mode change releases the suspension: a following edit autosaves; failed discard leaves autosave armed |
| AC21 | `tests/dom/test_dom.js` | watcher tick while the dialog is open: no `confirm`, no re-render; accept reload then `#edit-exit-save`: zero POST, exited on fresh bytes |
| AC22 | `tests/dom/test_dom.js` | `NB.viewer.reload()` on a clean and a dirty hybrid session: three dialog branches; Keep editing leaves the DOM untouched |
| AC23 | `tests/dom/test_dom.js` | held `getFile` during discard: `contenteditable="false"`; a rejected discard restores `true` and focus |

---

## 10. What not to build

- **No `window.confirm` on any path in §1.** The external-change, source-mode and bulk-close
  confirms are out of scope (§4.7) and stay as they are.
- **No second overlay, no per-mode dialog.** One `#edit-exit-dialog`, three modes.
- **No fourth button, no Cancel label, no "Don't save" label.** The three answers are Keep
  editing, Discard and revert, Save and exit.
- **No danger-filled Discard**, no danger text colour on it. Hover ring only (§7.1 EE2).
- **No disabled Save.** Save is `hidden` in `failure` and `revert`.
- **No default `Enter` that discards or saves.** `Enter` activates the focused button, which
  starts on Keep editing.
- **No field, no checkbox ("Don't ask again"), no diff view, no file-size or word-count
  line.** The body is the four paragraphs in §3.
- **No toast on any result.** The dialog closing, the note reverting, or the mode changing
  is the feedback.
- **No Revert on the phone note menu or in the More overflow.** One control in the action
  group; the menu keeps its items.
- **No Revert in source mode.** The button is hidden there; `source-editor.md` P6 is a
  separate, unapplied proposal.
- **No change to `NB.dialog` beyond `isOwner(overlay)`** (architecture §5.6.1 "4"), and no
  new `z-index`, shadow or breakpoint (`foundations.md` §6.2, §5.4, §8.2).
