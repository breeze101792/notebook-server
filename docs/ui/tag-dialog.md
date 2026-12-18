# Tag dialog — one window for new and edit

Status: Current spec — shipped (`static/js/tag-dialog.js`, `#tag-dialog` in `templates/index.html`).

Reference mockup: [`tag-dialog-mockup.html`](tag-dialog-mockup.html) — a live board (dark), the edit
mode, the refused submit in both themes, and the 390 phone width. It is illustrative; this
document is normative.

**Normative source.** This document owns the `#tag-dialog` surface: its mode switch, its name
field, the twelve-swatch radio group, the `Custom…` colour control, its copy, and its place among
the dialogs. The palette values and the custom colour are owned by
[`tag-colours.md`](tag-colours.md) §1–§4. The **frame** is
owned by [`dialogs.md`](dialogs.md) §1 — this document fills that frame and does not redefine it.
The tag model is [`../architecture/tab-tags.md`](../architecture/tab-tags.md) and
`static/js/tags.js`; the surfaces that open it are [`tab-bar.md`](tab-bar.md) §5.5 and
[`tags-view.md`](tags-view.md) §6. It adds no tag state and no colour.

**Why it replaces two steps.** Creation is currently `prompt()` for the name, then a second
`NB.menu` for the colour. Two windows for one object, and a refusal closes the menu and fires a
toast, so the typed name is lost. One form shows the name, the colour and any refusal in one
place, and stays open when the model refuses.

---

## 1. Callers

| Caller | Mode | On submit |
|---|---|---|
| Tab menu `New tag…` (`tabs.js`) | create | `NB.tags.create(name, colour)`, then `NB.tags.assign(path, result.name)` on the note the menu was opened on; a refused assign rolls the fresh definition back |
| Tags view `+` (`tags-view.js`) | create | `NB.tags.create(name, colour)` only — a definition with no note attached |
| Tags view `Rename…` (`tags-view.js`) | edit | `NB.tags.renameTag(current, name)` when the name changed, then `NB.tags.setColor(name, colour)` when the colour changed; the first refusal is shown and nothing else runs |

`NB.tagDialog.open({ mode, name, color, onPick })` returns nothing. `onPick(name, color)` returns
the model's `{ ok, code, name }`; the dialog closes only on `ok`. It owns no tag state and never
writes `cfg`.

---

## 2. The frame it inherits

Every rule below is [`dialogs.md`](dialogs.md) §1, applied to this surface. The four shipped
dialogs already obey them; the tag dialog is the fifth, not a new kind.

| Rule | Value | Source |
|---|---|---|
| DOM order | A direct child of `<body>`, after `#session-dialog` and before `#settings-overlay` | `dialogs.md` §1.1 |
| Why unconditional | Tags exist on a page with no workspace id, so the overlay must **not** sit inside the `{% if boot.workspace_id %}` block the session dialog uses | `dialogs.md` §4 (session is conditional) |
| z-index | 2000 (`--z-modal`). No raise: it opens from outside Settings, unlike `#workspace-dialog` | §1.1-§1.2 |
| Box | `.settings-modal.auth-modal`: `min(420px, 92vw)` wide, height to content, capped 92vh, `--radius-lg`, `--shadow-modal` | §1.2, §1.6 |
| Header | `padding: 14px 18px`, title `1.14rem/600`, `×` `.icon-btn`, cursor `move` over the header; `NB.windows` injects the maximize control, so the header shows **maximize then ×** | §1.3, §1.7 |
| Body | `.settings-body.auth-form`: `padding: 14px 18px 18px`, rows `8px 0`, label `flex: 0 0 130px` | §1.4, §2.1 |
| Footer | `.settings-form-actions`: `12px 18px`, top border, `justify-content: flex-end`, gap 8 | §1.5 |
| Window chrome | Drag by the header, one bottom-right resize grip, maximize; geometry persists in `localStorage["nb:windowGeometry"]` under the key `tag-dialog` | §1.7 |
| Containment | `NB.dialog.open(overlay, { initialFocus, fallbackFocus })`; `NB.dialog.close` on every close path | §1.8 |
| Validation slot | `#tag-error.auth-error[role="alert"]`, `min-height: 18px`, `margin: 2px 0 4px`, one message at a time | §1.9 |
| Dismissal | Esc (with `stopPropagation()`), backdrop click, `×`, Cancel — all four | §1.10 |
| Busy state | **none.** Create and rename are synchronous model calls, so no `aria-busy`, no disabled submit, no label change | §1.11 (the session dialog's busies come from a request) |

The dialog's own additions are the second field and the mode switch. Nothing else about the frame
is local.

### 2.1 Focus

| Mode | `initialFocus` | `fallbackFocus` |
|---|---|---|
| Create from the view's `+` | `#tag-name` | the `+` |
| Create from the tab menu | `#tag-name` | the tab the menu was opened on — the menu item is hidden before the dialog opens, so the invoker fails `usable()` (`dialogs.md` §1.8) |
| Edit from `Rename…` | `#tag-name` | the row's `Rename…` opener, else the row |

On **success**, focus does not return to the opener; it moves to the result, the session dialog's
rule (`dialogs.md` §4.4):

| Caller | Focus after save |
|---|---|
| View `+` | the new tag's row |
| View `Rename…` | the renamed row |
| Tab menu `New tag…` | the note's tab in the strip |

---

## 3. Anatomy

```
#tag-dialog                                  .settings-overlay (body child)
└── .settings-modal.auth-modal[role=dialog]  aria-modal, labelled by the title
    ├── .settings-header
    │   ├── h2#tag-dialog-title              "New tag" | "Edit tag"
    │   ├── button.win-max                   injected by NB.windows
    │   └── button#tag-dialog-close          ×
    └── form#tag-form.settings-body.auth-form[novalidate]
        ├── p.auth-help                      one sentence
        ├── .settings-row                    label + #tag-name
        ├── .settings-row                    "Colour" + .tag-swatches[role=radiogroup]
        ├── .auth-error#tag-error[role=alert]
        └── .settings-form-actions           #tag-cancel, #tag-submit
```

| Part | Rule |
|---|---|
| Title | `New tag` in create mode, `Edit tag` in edit mode |
| Help | create: `A tag is a name and a colour. Every note that carries it shows the colour.`; edit: `Renaming keeps every note that carries the tag.` |
| Name | `#tag-name`, `type="text"`, `maxlength=24`, `autocomplete=off`, `spellcheck=false`, placeholder `finance`; empty in create, the current spelling pre-selected in edit |
| Colour | `role="radiogroup"`, labelled by the `Colour` label; twelve native radios, one per `NB.tags.colorIds()` id, each inside a `<label>` carrying `data-tag-color`; then a `Custom…` toggle button and its hidden panel (§3.2) |
| Primary | `Create` in create mode, `Save` in edit mode; `type="submit"`; never disabled for content (`dialogs.md` §4.3) |
| Error | `#tag-error`, `role="alert"`; empty while valid, one sentence when not |

The dialog is unconditional in the template; it must not sit inside a workspace-only block
(`dialogs.md` §4).

### 3.1 The swatches

| Property | Value |
|---|---|
| Target | 28 × 28 desktop, 44 × 44 on the phone, `--radius-circle` |
| Dot | 14 px, `background: var(--tag-color)`, centred |
| Selected | a 2 px ring in `--tag-color` at 2 px offset; `input:checked + .tag-swatch-dot` |
| Focus | `input:focus-visible + .tag-swatch-dot` draws `--focus-ring` |
| Input | visually hidden but focusable: `position:absolute; opacity:0`, never `display:none` |
| Label | each radio is named by its own `sr-only` word (`Red`, `Amber`, …), so the group reads as twelve named choices |

Twelve radios, not twelve buttons: single-select, arrow keys free, and a screen reader announces "3 of
12". The id set stays closed; the only other colour a tag can carry is the one custom colour described
in §3.2 (`../architecture/tab-tags.md` D4, [`tag-colours.md`](tag-colours.md) §2–§4).

### 3.2 The custom colour

| Property | Value |
|---|---|
| Pill | 36 px high, `--radius-pill`, `--surface-raised`, 1 px `--border`; an 18 px ring (`--tag-rainbow`), a 10 px centre dot, the text `Custom…` |
| Toggle | a button with `aria-pressed` and `aria-controls="tag-custom-panel"`; it is not a thirteenth radio, so the radiogroup stays valid |
| Panel | hidden until the pill is selected; one native `Colour` input, one labelled `#rrggbb` field, one two-line contrast readout |
| Selection | selecting a standard swatch hides the panel and unchecks the pill; selecting the pill unchecks every standard swatch |
| Edit | a custom tag preselects the pill and fills the input from `specOf(name)`; an untouched Save returns the same colour |
| Contrast | two lines, `Dark:` and `Light:`, each with page, panel, raised and wash ratios, plus a warning below 3:1; it never rewrites the value |
| Fallback | a malformed stored value paints `--tag-slate`, never transparent |

---

## 4. Behaviour and copy

The dialog owns its copy the way the session dialog does (`dialogs.md` §4.3): the sentence names
the field and, for a duplicate, the value. The model's `tags:notice` text stays the transient
path for the tab menu's other refusals; the dialog does not use it for the two cases it can word
better.

| Case | Result |
|---|---|
| Open, create | empty name, `blue` selected, error cleared, focus in the name |
| Open, edit | the current spelling and colour, error cleared, focus in the name with the text selected |
| Submit, valid | `onPick` runs; on `ok` the dialog closes and focus moves to the result (§2.1) |
| Submit, refused | the dialog stays open, `#tag-error` shows the sentence below, focus stays in the field |
| Empty name | `Give the tag a name.`; no model call, no write |
| Duplicate (trimmed, case-insensitive) | `A tag called “{name}” already exists.`; the model's own `name_taken` is the backstop for a peer's create in between |
| Cap or budget | `NB.tags.messageFor(code)` — `24 tags is the limit. Delete one first.` / `Tags are at their 12 KiB limit. Delete one first.`; the surface has no better sentence |
| Read-only | the dialog never opens: every caller hides or disables its control first (`tags-view.md` §8.2, `tab-bar.md` §5.5.1) |
| Enter | submits the form |
| Esc, ×, Cancel, backdrop | close with no write; Esc calls `stopPropagation()` (`dialogs.md` §1.10) |

No toast on success, and none on a refusal: the error line is the feedback.

---

## 5. Keyboard and ARIA

| Where | Key | Action |
|---|---|---|
| Name | `Enter` | submit |
| Name | `Tab` | the radio group (one stop; arrows move inside it) |
| Group | arrow keys | change the selected colour |
| Anywhere | `Esc` | close, no write |
| Footer | `Tab` | Cancel → Create/Save → back to the name |

`NB.dialog` supplies the Tab wrap, the inert background and the focus return; the dialog adds
Esc and the backdrop click, the `session-dialog` pattern.

---

## 6. Phone

The same `.settings-modal.auth-modal`, not a sheet: the convention's dialogs are free-floating
windows at `min(420px, 92vw)`, which is 358.8 px at a 390 viewport (`dialogs.md` §1.2, §1.6). The
swatches grow to the 44 px target, the name field keeps the phone field height, and the footer
stacks only when the two buttons no longer fit. Drag stays the header's; the box keeps
`touch-action: none` (`dialogs.md` §1.2). No second surface and no second flow.

---

## 7. Tokens and CSS

No token is added. The frame, the field, the label, the error line, the footer and the window
chrome are the shipped classes (`dialogs.md` §1). New rules, scoped to `#tag-dialog`:

```css
#tag-dialog .tag-swatches { display: flex; flex-wrap: wrap; gap: var(--space-2); }
#tag-dialog .tag-swatch { position: relative; display: grid; place-items: center;
  width: 28px; height: 28px; border-radius: var(--radius-circle); cursor: pointer; }
#tag-dialog .tag-swatch input { position: absolute; opacity: 0; width: 1px; height: 1px; }
#tag-dialog .tag-swatch-dot { width: 14px; height: 14px; border-radius: var(--radius-circle);
  background: var(--tag-color); }
#tag-dialog .tag-swatch input:checked + .tag-swatch-dot {
  outline: var(--stroke-2) solid var(--tag-color); outline-offset: 2px; }
#tag-dialog .tag-swatch input:focus-visible + .tag-swatch-dot {
  outline: var(--focus-ring); outline-offset: var(--focus-offset); }
@media (max-width: 860px) { #tag-dialog .tag-swatch { width: var(--m-hit); height: var(--m-hit); } }
```

`--tag-color` comes from each label's `data-tag-color` (`foundations.md` §3.7), the same mechanism
as the tab mark and the row dot. The dialog adds **no** width, padding, header or footer rule; a
local metric here would be a second frame.

---

## 8. What not to build

- No confirm on create or save; saving is not destructive.
- No second dialog for rename: edit mode is this one.
- No inline creation from the tab strip or the Tabs view: the three callers above are the set.
- No live preview on a tab, no thirteenth id, and no free hex in `tagColors`: a custom colour lives in `tagCustom`.
- No sheet layout on the phone and no local width: the frame's `92vw` cap is the phone layout.
- No busy state: nothing here waits on a request.

---

## 9. Acceptance criteria

| # | Criterion | Observable |
|---|---|---|
| AC1 | The overlay is a direct body child, present on a page with no workspace id, after `#session-dialog` | `#tag-dialog` exists when `boot.workspace_id` is empty |
| AC2 | The frame is the convention's: `.settings-modal.auth-modal`, header with the injected maximize and `×`, `.settings-body.auth-form`, `.settings-form-actions` | Computed width `min(420px, 92vw)`; header padding 14/18; footer 12/18 |
| AC3 | Drag, resize and maximize work and the geometry persists under `tag-dialog` | Drag the header, reload, the box returns to the same place |
| AC4 | Create mode: title `New tag`, primary `Create`, empty name, `blue` selected | Open from the view's `+` |
| AC5 | Edit mode: title `Edit tag`, primary `Save`, current name and colour, help line changed | Open from `Rename…` |
| AC6 | The fields are a text input, a twelve-radio group named by `Colour`, and one `Custom…` toggle | `role="radiogroup"` with twelve `input[type=radio]`; `#tag-custom-toggle` has `aria-pressed` and controls the panel |
| AC6a | The custom panel holds one colour input, one labelled hex field and a two-theme contrast readout | Selecting `Custom…` unchecks the presets and reveals the panel; an edit of a custom tag fills the input and an untouched Save keeps the colour |
| AC7 | A valid submit saves and closes; focus lands on the result, not the opener | The new row (view) or the note's tab (menu) |
| AC8 | A refused submit keeps the dialog open with the dialog's own copy | `A tag called “finance” already exists.`; empty → `Give the tag a name.` |
| AC9 | Esc, ×, Cancel and a backdrop click close with no write; Esc stops propagation | The maps are unchanged; one Settings-free open |
| AC10 | Enter submits from the name field | One `onPick` call |
| AC11 | The tab menu's `New tag…` creates and assigns atomically, rolling back a refused assign | `tagTags` gains the note; a refused assign leaves `tagColors` unchanged |
| AC12 | The view's `+` creates a definition with no assignment | `tagColors` or `tagCustom` grows, `tabTags` byte-identical |
| AC13 | A read-only page never opens the dialog | The callers' controls are hidden or disabled |
| AC14 | Phone: the box is 92vw, the swatches are 44 × 44, no sheet | Measured at 390 wide |
| AC15 | No busy state: the submit never disables and the form never sets `aria-busy` | Submit twice in a row |

Tests: `tests/dom/test_dom.js` for AC4–AC13 and AC15, `tests/browser/test_tabs_view_browser.js`
for AC7/AC12 on the real page, `tests/browser/test_mobile_browser.js` for AC14.
