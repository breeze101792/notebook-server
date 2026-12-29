# Edit modes — one top-bar edit button, three modes, one default

Status: Current spec — pre-implementation.

Reference mockup: [`edit-modes-mockup.html`](edit-modes-mockup.html) — the single top-bar
button in both defaults and both states, the Settings row, the tab menu submenu, the
shortcut rows and the phone note menu, dark and light. It is illustrative; this document is
normative.

**Normative source.** This document owns the edit-mode state machine, the single
`#edit-toggle` top-bar control, `defaultEditMode`, the removal of `vimMode`, the three edit
shortcuts, the tab menu's `Edit ▸` submenu, and Vim session gating. It amends the following
surface documents, which keep owning everything else on their surfaces:
[`shell-frame.md`](shell-frame.md) §2, §7, §9, §10;
[`source-editor.md`](source-editor.md) §1.2, §8.3;
[`hybrid-mode.md`](hybrid-mode.md) §1;
[`settings-modal.md`](settings-modal.md) §3.5, §4.1, §4.4;
[`tab-bar.md`](tab-bar.md) §5.5;
[`mobile-shell.md`](mobile-shell.md) §2;
[`foundations.md`](foundations.md) Appendix A; and
[`../contracts/configuration.md`](../contracts/configuration.md) §Editing.
The config key is also owned here and restated there. Paths: `index.html` is
`templates/index.html`; `style.css` is `static/css/style.css`; `app.js`, `viewer.js`,
`hybrid.js`, `cm-bridge.js`, `vimnav.js`, `editbar.js`, `shortcuts.js`, `settings.js`,
`tabs.js` and `mobile.js` are under `static/js/`.

**Decision (2026-12-21).** The user wants one edit button in the top bar, not one per mode.
The button opens the user's **default edit mode** and leaves any edit mode when clicked
again. A Settings select chooses the default among three modes: **Hybrid (WYSIWYG)**,
**Source (Vim)** and **Source (plain)**. The separate `VIM mode` setting and `vimMode`
config key are removed; Vim now belongs to the Source (Vim) mode. The keyboard shortcuts
still open a specific mode, and the tab context menu gains an `Edit ▸` submenu for all
three. The phone stays Hybrid-only.

**Assumptions.** The browser's `config.json` is shared across devices (it is); therefore a
phone can see a source default saved on desktop. The phone ignores it deliberately (§8).

---

## 1. The three modes

| Mode id | Settings label | Menu label | Surface | Vim |
|---|---|---|---|---|
| `hybrid` | `Hybrid (WYSIWYG)` | `Hybrid (WYSIWYG)` | `#viewer-content` contenteditable (`hybrid.js:9621-9775`) | off |
| `source-vim` | `Source (Vim)` | `Source (Vim)` | `#cm-host` CodeMirror 6 split, CM6 vim keymap on, shell `vimnav` on | **on** |
| `source-plain` | `Source (plain)` | `Source (plain)` | `#cm-host` CodeMirror 6 split, no vim | off |

Rules:

1. **One mode at a time.** `NB.viewer.getEditMode()` returns `null`, `"hybrid"`,
   `"source-vim"` or `"source-plain"` for the active tab. It is the only predicate for
   "are we editing" and "which editor is open".
2. **Hybrid owns the rendered surface, the source modes own `#cm-host`.** Both source
   modes share the existing split, edit bar, save path and draft path. The only difference
   is the Vim layer.
3. **Vim is session state, not a preference.** It is enabled when a `source-vim` session
   starts and disabled when that session ends or switches to `source-plain`. It is never
   read from a config flag again.
4. **The phone has no source mode.** Its note-menu `Edit note` always enters `hybrid`
   (§8).
5. **Special tabs (`§graph`, `§search`) have no edit mode.** The active tab is read from
   `NB.tabs.getActive()`, not `NB.viewer.getPath()` (the viewer keeps the previous note path
   while a special tab shows). When that tab is special, `getEditMode()` is `null`, the top-bar
   button is hidden and every edit entry is a no-op; `showSpecial()` also clears any active
   edit state.

---

## 2. State model and ownership

### 2.1 One owner for the mode and the button

| Fact | Owner | Where it lives | Readers |
|---|---|---|---|
| Active mode | `viewer.js` | `NB.viewer.getEditMode()`: `"hybrid"` when `NB.hybrid.isActive()`, else the active cache entry's `editMode` (`null`, `"source-vim"`, `"source-plain"`) | `viewer.js`, `hybrid.js`, `editbar.js`, `tabs.js`, `app.js`, `settings.js` |
| Hybrid session | `hybrid.js` | module `active` flag | `viewer.getEditMode()` |
| Source variant | `viewer.js` | cache entry `t.editMode`: `null` \| `"source-vim"` \| `"source-plain"` (was a boolean) | `viewer.js`, `hybrid.js`, `tabs.js` |
| Vim keymap | `cm-bridge.js` + `vimnav.js` | `cmEditor.setVimMode(bool)` and `vimnav.setEnabled(bool)`; both set only by the mode transition | mode transitions |
| Top-bar button | `viewer.js` | `#edit-toggle` classes, glyph, title, `aria-label`, `aria-pressed`, `aria-keyshortcuts` | UI |
| Default mode | `app.js` | `cfg.defaultEditMode` | `viewer.js`, `settings.js` |
| Draft mode | `viewer.js` | cache entry `t.draft = { content, mode }`, `mode` one of the three ids | `recoverDraft`, tab menu |

Rules:

1. **`.editing` is paint, never a predicate.** `#edit-toggle.editing` marks "an edit mode
   is active" for styling. No code may test it to mean "source mode is active". The three
   current predicates that do (`hybrid.js:9628-9632`, `:10427-10432`, `:12406-12412`)
   move to `NB.viewer.getEditMode()`.
2. **`hybrid.js` stops touching the top-bar button.** Remove the `hybridBtn` lookup
   (`hybrid.js:45`) and the `.active` / `aria-pressed` / `aria-label` writes in `enter()`
   (`:9670-9672`) and `exit()` (`:9861-9863`). `hybrid.js` emits its existing
   `hybrid:entered` / `hybrid:exited` events; `viewer.js` listens and calls
   `refreshTopbar()`. `hybrid.updateButtonVisibility` moves to `viewer.js`.
3. **One writer for the button.** `viewer.refreshTopbar()` (`viewer.js:639-669`) writes the
   glyph, `title`, `aria-label`, `aria-pressed`, `aria-keyshortcuts` and `.editing` from
   `getEditMode()` and `cfg.defaultEditMode`; it runs on `file:open`, `tabs:changed`,
   `auth:status`, `config:changed`, `viewer:dirty-changed`, `hybrid:entered`,
   `hybrid:exited` and every mode transition.
4. **The active tab is the only tab in edit mode.** `t.editMode` is set only on the active
   tab's cache entry; switching tabs commits/exits as today (`tabs.js:933-949`,
   `viewer.js:1570-1580`).

### 2.2 Public API

| Function | Signature | Semantics |
|---|---|---|
| `getEditMode` | `NB.viewer.getEditMode() → "hybrid" \| "source-vim" \| "source-plain" \| null` | Pure read of the active mode. `null` when no note is active, a special tab is active, or the active note is only being previewed. |
| `toggleEditMode` | `NB.viewer.toggleEditMode(mode) → Promise<boolean>` | The one entry for the top-bar button, shortcuts and the tab menu. `mode` is one of the three ids. Current `null` → enter `mode`; current `mode` → `exitEditMode()`; `source-vim` ↔ `source-plain` → switch in place; source → `hybrid` → fold the buffer and enter hybrid (§3.1); `hybrid` → source → `NB.hybrid.exitForModeChange()`, stay if it resolves `false`, otherwise enter the source mode. Resolves `true` when the requested end state is reached. |
| `enterEditMode` | `NB.viewer.enterEditMode(mode) → Promise<boolean>` | Enter or switch to `mode` without the "same mode exits" branch. Used by the tab menu after activation and by `recoverDraft`. No-op `true` when `mode` is already active. |
| `exitEditMode` | `NB.viewer.exitEditMode() → Promise<boolean>` | Exit whichever mode is active: `hybrid` → `NB.hybrid.exitForModeChange()`; source → `closeEdit()` (dirty prompt: OK discards and exits, Cancel stays). Resolves `false` if the user cancels or a save fails. |
| `refreshTopbar` | `NB.viewer.refreshTopbar()` | Recompute the top-bar button from `getEditMode()` and the default mode. |
| `recoverDraft` | `NB.viewer.recoverDraft(mode?)` | Re-enter the draft's saved mode when the argument is a mode id (or omitted); the tab menu passes the requested mode so the draft is adopted into it. **The DOM click listener must wrap it** (`draftRecoverBtn.addEventListener("click", () => recoverDraft())`) because the event argument is not a mode id (`viewer.js:1729`). |

`NB.hybrid.exitForModeChange() → Promise<boolean>` is the hybrid side of a mode change:

| Case | Behaviour | Resolves |
|---|---|---|
| Clean (serialized DOM equals saved bytes) | exit immediately via `exit(false)` | `true` |
| Dirty, autosave on | save the pending bytes, then exit | `true` on write success; `false` on a failed POST save or if still dirty |
| Dirty, autosave off | the `#edit-exit-dialog` `exit` mode ([`edit-exit-dialog.md`](edit-exit-dialog.md) §4.1): `Keep editing` · `Discard and revert` · `Save and exit`. Save and exit saves then exits; Discard and revert runs `discardAndExit()` then exits; **Keep editing stays in WYSIWYG with the buffer intact** | `true` after exit (save or discard); `false` on Keep editing, a refused dialog or a failed POST save |
| Serialization failure (`domToMarkdown` throws) | the same dialog in `failure` mode: the reason verbatim (e.g. `Top-level reorder refused: …`), the Ctrl/Cmd+Z hint, Save not offered; Discard and revert reverts to the saved note on disk and exits, Keep editing stays (`hybrid.js` `handleSerializeFailure()` → `discardAndExit()`) | `true` after an accepted discard exits; `false` on Keep editing; no POST and no serialization on revert |

The edit-bar **Close / Done** button uses the same `exit` dialog through `onClose` /
`closeSession`: Save and exit saves and exits; Discard and revert reverts and exits; Keep
editing stays (`hybrid-mode.md` §1.4, [`edit-exit-dialog.md`](edit-exit-dialog.md) §4.2).
The top-bar button, the three chords and the tab menu all use `exitForModeChange`, so Keep
editing never discards edits. `exitForModeChange` resolves a boolean (the shipped
`requestExit` resolves `undefined`; wrap or replace it). The dialog's mechanism (autosave
suspension, single flight) is
[`../architecture/hybrid-editing.md`](../architecture/hybrid-editing.md) §5.6.1.

Existing `viewer.startEdit()` / `endEdit()` / `closeEdit()` / `toggleEdit()` stay internal
building blocks of the source surface; `toggleEdit()` becomes `toggleEditMode("source-vim")`
compatibility, and the app button and shortcut handlers call `toggleEditMode` directly.
`hybrid.toggle()` no longer serves the top bar or a shortcut.

### 2.3 Vim session lifecycle

| Event | CM6 vim (`cmEditor.setVimMode`) | Shell vim (`vimnav.setEnabled`) | Edit bar (`editbar.js`) | `body.vim-enabled` |
|---|---|---|---|---|
| Enter `source-vim` | `true` | `true` | hidden (existing rule, `editbar.js:1148-1163`) | set by `vimnav` |
| Enter `source-plain` | `false` | `false` | shown | removed |
| Enter `hybrid` | `false` | `false` | shown with the hybrid context | removed |
| `source-vim` → `source-plain` | `false` | `false` | shown | removed |
| `source-plain` → `source-vim` | `true` | `true` | hidden | set |
| Any exit | `false` | `false` | hidden | removed |

Rules:

1. **`cm-bridge.js` no longer seeds vim from `NB.app.getVimMode()`** (`cm-bridge.js:155-158`).
   `vimOn` starts `false`; `setVimMode(on)` is idempotent and safe before the view exists.
2. **`editbar.js` reads the mode**, not `getVimMode()` (`editbar.js:1159-1163`):
   `bar.hidden = !wantsVisible || (context === "source" && NB.viewer.getEditMode() === "source-vim")`.
   The bar refreshes on entry, switch and exit.
3. **Every exit path disables both layers and clears the body class.** This includes
   `closeEdit`, `forceCloseEdit`, `commitForTabSwitch`, tab close, `reload`, discarding an
   external change, auth lock, special-tab activation, welcome/empty, auto-exit idle and
   phone back. Centralise it in the helper that clears the source mode (`endEdit` / mode
   teardown) so no caller can forget.
4. **`vimnav.setEnabled(true)` must not stack listeners.** Its mousedown handlers are
   attached once (or removed on disable) — today every call adds another pair
   (`vimnav.js:470-500`).
5. **`Ctrl+/` escape hatch stays, and becomes a mode switch.** While in `source-vim`,
   `Ctrl+/` switches the session in place to `source-plain` (`viewer.switchSourceVariant`)
   instead of calling `vimnav.setEnabled(false)` alone (`vimnav.js:160-168`). No config
   changes. The next entry into `source-vim` restores Vim.
6. **`?` help overlay** stays, shown only in `source-vim`. Its editor section and the
   shortcut rows describe `Mod+Shift+E` as Source (Vim) and note that `Mod+E` switches to
   Hybrid.

---

## 3. Mode transitions

### 3.1 Transition matrix

| Current | Target | Behaviour |
|---|---|---|
| `null` | `hybrid` | `NB.hybrid.enter()`; top bar `.editing`; edit bar hybrid. |
| `null` | `source-vim` / `source-plain` | `cmEditor.load()` on first use, set the vim flag, `t.editMode = mode`, show split, show editor, arm idle exit. |
| same | same | Exit through `exitEditMode()`: source prompts on dirty (`viewer.closeEdit`, `viewer.js:1462-1475`: OK discards and exits, Cancel stays — native `window.confirm`, unchanged); hybrid uses `NB.hybrid.exitForModeChange()` (§2.2: autosave-on saves silently, autosave-off opens the `#edit-exit-dialog` `exit` mode, and Keep editing stays). Keep editing, a refused dialog or a failed POST save keeps the session; a serialization failure opens the `failure` mode (Discard and revert, or Keep editing). |
| `source-vim` | `source-plain` or reverse | **In place.** Reconfigure the vim compartment, `vimnav`, edit bar and top bar. Buffer, selection, undo history and scroll stay; no write, no prompt, no re-render. |
| source | `hybrid` | **Carry without writing.** Fold the CM6 buffer into the view (`endEdit`), keep `savedContent` unchanged, and enter hybrid on the buffer. No prompt. Hybrid's no-op/splice baseline is `t.savedContent` (not the folded buffer) and its dirty state is **true** whenever the carried buffer differs from `savedContent`; `pendingMarkdown()` compares the live DOM against that saved baseline. Thus save or exit-write writes the carried bytes, the external-change handler prompts, and `editingClean()` does not arm auto-exit on them. |
| `hybrid` | source | `await NB.hybrid.exitForModeChange()`: autosave on saves then exits; off opens the `#edit-exit-dialog` `exit` mode — Save and exit saves and exits, Discard and revert reverts and exits, **Keep editing stays in hybrid** ([`edit-exit-dialog.md`](edit-exit-dialog.md) §4.1). On success start the source mode on the saved content. A failed POST save stays; a serialization failure opens the `failure` mode (Discard and revert, or Keep editing). |

### 3.2 Drafts and tab switches

- `setDraft` accepts `mode` from the three ids; legacy `"source"` is normalised to
  `"source-plain"` (`viewer.js:1408-1411`).
- A dirty source tab switched away stashes `{ content, mode: "source-vim" | "source-plain" }`
  (`viewer.js:1570-1580`); a dirty hybrid tab keeps `{ content, mode: "hybrid" }`
  (`hybrid.js:10444-10465`).
- The Recover bar (`#draft-recover`) re-enters the draft's stored mode and applies the draft
  as today: source applies it as one transaction so `Ctrl+Z` returns to saved bytes; hybrid
  swaps it in through `NB.hybrid.recoverDraft` (`viewer.js:102-118`).
- If the tab menu enters a mode on a tab that has a stashed draft, the requested mode wins
  and the draft content is adopted into it (`recoverDraft(requestedMode)`), clearing the
  draft and keeping the tab dirty.
- `viewer.activate()` only calls `NB.cmEditor.setValue(t.content)` while that tab's source
  mode is actually active (`viewer.js:1281-1318`); it must not touch a live buffer. In
  particular, when `path === active` it returns early **before** the `t.editMode` branch: today
  a sidebar/bookmark/deep-link activation of the open note replaces unsaved CM6 content with
  stale `t.content`. This guard is required and covered by AC14. A caller that needs the
  scroll offset restored after a scope change (the session swap in `tabs.swapTo`) passes
  `activate(path, { restoreReadPos: true })`, which restores the stored offset without
  touching the buffer.
- When a special tab becomes active (`showSpecial`, `viewer.js:1030-1047`) any active edit
  session was already committed/exited by `tabs.activateBody`; `getEditMode()` resolves `null`
  because the active tab from `NB.tabs.getActive()` is special.

---

## 4. Top-bar control

### 4.1 Anatomy and state

Markup: one `<button type="button" id="edit-toggle" class="icon-btn">` in
`.topbar-actions`. Remove `#hybrid-toggle` (`index.html:376`) and its CSS/tests. Keep
`#edit-toggle`'s current position (`index.html:379`).

| State | Visible | Glyph | `title` | `aria-label` | `aria-pressed` | Paint |
|---|---|---|---|---|---|---|
| Default `hybrid`, idle | desktop, note open, writer | `#nb-icon-pencil` | `WYSIWYG edit mode (Ctrl/Cmd+E)` | `WYSIWYG edit mode` | `"false"` | icon button rest |
| Default `source-vim`, idle | same | `#nb-icon-pencil` | `Edit Markdown source (Vim) (Ctrl/Cmd+Shift+E)` | `Edit Markdown source (Vim)` | `"false"` | icon button rest |
| Default `source-plain`, idle | same | `#nb-icon-pencil` | `Edit Markdown source (plain)` | `Edit Markdown source (plain)` | `"false"` | icon button rest |
| Any mode active | same | `#nb-icon-pencil` | `Exit edit mode` | `Exit edit mode` | `"true"` | `.editing` accent face, `--text-on-accent` glyph; hover keeps the accent face |
| Empty / special tab / viewer / phone | hidden | — | — | — | — | — |

Rules:

1. **One icon, always the pencil.** The glyph is `#nb-icon-pencil` in every default mode and
   every edit state; it never changes to `#nb-icon-code` or any other glyph. The markup ships
   one pencil SVG and the viewer never rewrites `innerHTML` — it updates only `title`,
   `aria-label`, `aria-pressed`, `aria-keyshortcuts`, `.editing` and `#topbar.editing`.
   `#nb-icon-code` stays in use only for the inline-code formatting action. The existing
   `#edit-toggle.editing` accent rule (`style.css:3642-3647`) is the active state; the old
   `#hybrid-toggle.active` rules (`style.css:3669-3678`) are deleted.
2. **Visibility is the write gate.** Move `hybrid.updateButtonVisibility`'s rule
   (`hybrid.js:12371-12390`) to `viewer.js`: visible iff desktop, the active tab from
   `NB.tabs.getActive()` is a note (not `null`, not `NB.tabs.isSpecial()`), and
   `NB.auth.canWrite()` is true; default-deny before auth answers. Do **not** use
   `viewer.getPath()`: it keeps the previous note path while a special tab shows.
   `#topbar button` stays 30 × 30 transparent icon button (`shell-frame.md` §2.4); no
   bordered box.
3. **Click** calls `NB.viewer.toggleEditMode(NB.app.getDefaultEditMode())`. When any mode
   is already active the button exits it, even if the active mode differs from the default.
   `toggleEditMode` and `enterEditMode` refuse (resolve `false`) when the active tab is
   special or missing, or when `NB.auth.canWrite()` is false.
4. **`aria-keyshortcuts`** carries the default mode's current binding in WAI notation
   (`Control+E Meta+E` for `Mod+E`, `Control+Shift+E Meta+Shift+E` for `Mod+Shift+E`);
   omit the attribute when the binding is empty (the unbound Source (plain) default).
5. **The top bar tint** `#topbar.editing` applies for all three modes (it already does at
   `viewer.js:643-655` and `hybrid.js:9669`; the viewer write becomes the only one).
6. **Focus** follows the existing surface rules; this change adds no new focus move. Where a
   surface already returns focus to the edit button on an explicit exit (`hybrid-mode.md` E5),
   it returns to the unified `#edit-toggle`; `source-editor.md` P9 remains an unapplied
   proposal.

### 4.2 Removed control

`#hybrid-toggle` is deleted from `index.html`, CSS, `hybrid.js`, `mobile.js`'s focus map
(`mobile.js:308-314`) and the tests. Any reference to it is stale.

---

## 5. Config and migration

### 5.1 The key

| Key | Values | Default | Where |
|---|---|---|---|
| `defaultEditMode` | `"hybrid"` \| `"source-vim"` \| `"source-plain"` | `"hybrid"` | top-level `config/config.json`, browser-writable preference |

Rules:

1. **`DEFAULTS.defaultEditMode = "hybrid"`** (`app.js` DEFAULTS block). `applyConfig`
   normalises:
   - a valid value is kept;
   - if the key is absent or not one of the three ids: `loaded.vimMode === true` →
     `"source-vim"`, otherwise `"hybrid"`.
   A hand-edited value is never stored raw; the normalised value is what the next write
   posts.
2. **API.** `NB.app.getDefaultEditMode()` returns the normalised value;
   `NB.app.setDefaultEditMode(mode)` ignores an invalid value, sets `cfg.defaultEditMode`,
   persists with `persistConfig(["defaultEditMode"])`, emits `config:changed` and refreshes
   the top-bar button immediately.
3. **Phone ignores it.** The key is still shared, but the phone entry is always `hybrid`
   (§8).

### 5.2 Retiring `vimMode`

| Step | Rule |
|---|---|
| Read | `applyConfig` computes the migrated `defaultEditMode` from `loaded.vimMode`, then **deletes `loaded.vimMode`** before merging into `cfg`. |
| Write | Add `vimMode` to `LEGACY_CONFIG_KEYS` and `defaultEditMode` to `LEGACY_RETIRING_KEYS` (`app.js:88-96`). A desktop write that names `defaultEditMode` deletes `vimMode` from the fresh server blob in `mergeGlobalKeys` (`app.js:1531-1544`); a phone keyed write that does not name `defaultEditMode` leaves it alone. |
| API | Remove `cfg.vimMode` from `DEFAULTS`, `NB.app.getVimMode` / `setVimMode` (`app.js:2601-2621`) and the boot `vimnav.setEnabled(!!cfg.vimMode)` (`app.js:2232`). Callers (`settings.js`, `cm-bridge.js`, `editbar.js`, tests) move to the mode API. |
| `vimrc` | Kept unchanged as a config key and Settings textarea; it applies when the vim compartment is enabled in `source-vim`. |
| No server change | `boot_state()` does not embed `vimMode`; `config.json` has no server-side schema. |

Migration examples:

| Stored config | Loaded `defaultEditMode` | Next write |
|---|---|---|
| `{ "vimMode": true }` | `"source-vim"` | `defaultEditMode: "source-vim"`, no `vimMode` |
| `{ "vimMode": false }` | `"hybrid"` | `defaultEditMode: "hybrid"`, no `vimMode` |
| `{}` | `"hybrid"` | `defaultEditMode: "hybrid"` |
| `{ "defaultEditMode": "source-plain", "vimMode": true }` | `"source-plain"` (explicit wins) | `defaultEditMode: "source-plain"`, no `vimMode` |
| `{ "defaultEditMode": "bogus", "vimMode": true }` | `"source-vim"` (invalid = absent) | `defaultEditMode: "source-vim"`, no `vimMode` |

---

## 6. Settings

### 6.1 General tab

Insert one row after the auto-exit help paragraph and before the `Keyboard` heading
(`index.html:1151-1155`):

| Element | Copy | Behaviour |
|---|---|---|
| Row: label `Default edit mode` + `<select id="settings-default-edit-mode">` | options `Hybrid (WYSIWYG)`, `Source (Vim)`, `Source (plain)` | Live on `change` → `NB.app.setDefaultEditMode(value)`; reads `NB.app.getDefaultEditMode()` on open and on `config:changed`. Native `<select>`, `class="settings-text-input"`; the existing Settings select rule styles it (`style.css:2146-2157`). |
| Help paragraph | `Mode the top-bar edit button opens. Shortcuts and the tab menu can open any mode.` | `.settings-help` |

### 6.2 Removed rows

- Remove the `VIM mode` row and `#settings-vim-toggle` (`index.html:1164-1167`;
  `settings.js:61`, `:818`, `:969-978`).
- Rewrite the Keyboard help paragraph (`index.html:1156-1163`):
  `Source (Vim) mode gives the sidebar, outline, and editor the Vim keymap: they act as three vim "windows" (Ctrl+W to cycle). Inside the editor, CodeMirror 6 gives you full VIM (normal/insert, motions, text objects, :w to save, :q to exit, etc.). Press ? from the shell for the full keymap.`
- Keep the `VIM initial script` row; its script applies only in `Source (Vim)`.
- The phone Settings page has no General/Keyboard tabs and does not change.

### 6.3 Shortcuts tab

The list becomes **11** rows (the shipped list actually has 10; `toggleTabbar` was missing
from the doc's count). Add one action and rename two labels; order =
`shortcuts.js` dispatch order:

| Action id | Label | Default chord |
|---|---|---|
| `save` | Save current file | `Mod+S` |
| `openSearch` | Open search | `/` |
| `tabPrev` | Previous tab | `Alt+H` |
| `tabNext` | Next tab | `Alt+L` |
| `toggleEdit` | Toggle source (Vim) mode | `Mod+Shift+E` |
| `toggleSourcePlain` | Toggle source (plain) mode | `""` (unbound, shown `—`) |
| `toggleHybrid` | Toggle hybrid (WYSIWYG) mode | `Mod+E` |
| `windowCycle` | Cycle left panel / editor / right panel | `Mod+W` |
| `toggleTopbar` | Toggle top bar | `Mod+Shift+T` |
| `toggleTabbar` | Toggle tab bar | `Mod+Shift+B` |
| `openSettings` | Open Settings | `Mod+comma` |

Help copy:
`Customize the app's keyboard shortcuts. These fire in reading mode and while editing; Source (Vim) mode also has its own keymap, documented in the ? overlay.`

Empty binding rules:

- `DEFAULTS` gains `toggleSourcePlain: ""`. Every action-existence check changes from a
  truthy test (`if (!DEFAULTS[action]) return`, `shortcuts.js:382`, `:391`) to
  `Object.prototype.hasOwnProperty.call(DEFAULTS, action)`.
- The dispatcher skips an empty chord (`if (!chord) continue`, already present at
  `shortcuts.js:297`). `getBinding` returns `""`, `format("")` already renders `—`
  (`shortcuts.js:236-237`), `Reset` stays hidden while the binding equals the default, and
  `Change…` captures a new chord; `Reset` restores `—`.
- `toggleSourcePlain` is added to the dispatch order (`shortcuts.js:290`) and the handler
  map (`app.js:1755-1763`).

---

## 7. Shortcuts and switching

1. **Handlers** all call `NB.viewer.toggleEditMode(mode)`:
   - `toggleHybrid` → `"hybrid"` (`Mod+E`);
   - `toggleEdit` → `"source-vim"` (`Mod+Shift+E`);
   - `toggleSourcePlain` → `"source-plain"` (unbound by default).
2. **Chords are claimed in every edit mode.** Delete the `toggleHybrid` yield while CM6 is
   visible (`shortcuts.js:322-326`). Because `shortcuts.js` listens in capture phase, the
   app claims the chord before CM6/vim. Mod+E in `source-vim` therefore switches to Hybrid
   instead of running CM6's `Ctrl+E` scroll; that is accepted exception **E1**.
   Modals still own the keyboard: `modalIsOpen()` returns before a handler runs.
3. **Toggling** follows §2.2/§3.1: same mode exits, another source mode switches in place,
   Hybrid ↔ source goes through the safe exit path.
4. **Viewer role**: the gate lives in `NB.viewer.toggleEditMode` / `enterEditMode` (and
   `hybrid.enter` through it): when `NB.auth.canWrite()` is false they resolve `false` without
   entering anything or opening a file. The top-bar button is hidden, the tab `Edit ▸` item is
   disabled, and all three shortcut handlers call the viewer, so the chords are no-ops. There
   is no existing role check in `viewer.toggleEdit` or `hybrid.toggle` to reuse; this adds
   one.

---

## 8. Phone

| Entry | Behaviour |
|---|---|
| Top bar | No edit button: `#back-btn`, `#mobile-title`, `#mobile-capture`, `#mobile-more` only. `#edit-toggle` is hidden by the phone query (`style.css:9380-9381`). |
| `#mobile-more` → first item `Edit note` | Always calls `NB.hybrid.enter()` for a writable role, regardless of `defaultEditMode` (`mobile.js:1609-1624`). Absent for a viewer or no note. |
| Tabs-view row menu | Reuses `tabMenuItems` (`tabs.js:2372-2401`); the `Edit ▸` item is omitted while `NB.mobile.isOn()`. |
| Edit layer / back / focus | Unchanged: hybrid-only layer, `exitEditSession` hybrid-only (`mobile.js:348-365`), focus returns to `#mobile-more` (`mobile.js:308-314`). |
| Phone Settings | Unchanged: no `Default edit mode` row. |

Rationale: the source editor and its edit bar are hidden on the phone (`mobile-shell.md`
§1-§2), and the phone has no keyboard for Vim. A source default saved on desktop must never
strand a phone session without an exit.

---

## 9. Tab context menu — `Edit ▸`

Add one submenu to `tabMenuItems` (`tabs.js:1885-1918`), as the **first** item in the
Organize group, before `Pin`:

| Row | Copy | State |
|---|---|---|
| Parent | `Edit` (the menu draws the `▸` arrow) | File tab only (`!isSpecial(path)`); omitted on phone (`NB.mobile.isOn()`); disabled with `title: "Read-only: notes can’t be edited."` for a viewer. |
| 1 | `Hybrid (WYSIWYG)` | `kbd: "Default"` when `defaultEditMode === "hybrid"` |
| 2 | `Source (Vim)` | `kbd: "Default"` when `defaultEditMode === "source-vim"` |
| 3 | `Source (plain)` | `kbd: "Default"` when `defaultEditMode === "source-plain"` |

Each row calls `NB.tabs.editTab(path, mode)`. `kbd` is the menu's existing marker slot
(used as `Current` by `Tag ▸`); it is part of the row's accessible name. Picking the row
already active is a no-op, not an exit.

`NB.tabs.editTab(path, mode)` rules:

1. **Writable file tabs only**; otherwise no-op.
2. **Target tab already active**:
   - if `getEditMode() === mode`: no-op (close the menu only);
   - if editing another mode: `await viewer.toggleEditMode(mode)` (in-place source switch
     or safe hybrid/source switch);
   - if not editing: `await viewer.enterEditMode(mode)`.
3. **Target tab not active**:
   - `const ok = await activate(path)`; `activate` resolves `true` when the tab became
     active and `false` when it is stale, missing, or aborted (a dirty-switch prompt
     cancelled or a save failed) (`tabs.js:933-1000`). On `false`, stop — never enter edit
     mode on the old tab.
   - After `true`, verify `getActive() === path` and `viewer.getPath() === path`, then
     `await viewer.enterEditMode(mode)`. Tab switching already exited any edit session
     through `commitForTabSwitch`.
4. **Draft on the target**: `enterEditMode` adopts `t.draft` into the requested mode and
   clears it (§3.2). The Recover bar is not shown while editing.
5. **Async safety**: after each `await`, re-check the target is still the active tab; if
   the user clicked elsewhere, stop without entering.

---

## 10. Acceptance criteria

| AC | Claim | Files / test |
|---|---|---|
| **AC1** | One top-bar edit button; `#hybrid-toggle` is gone from markup, CSS and JS; the button is a pencil in every default mode and edit state; the button is hidden with no note, a special tab or a viewer | `index.html`, `style.css`, `viewer.js`, `hybrid.js`; `tests/dom/test_dom.js` |
| **AC2** | The button enters the configured default and exits any active mode on a second click | `viewer.js`; DOM + browser: default `hybrid`, `source-vim`, `source-plain`; exit from a non-default active mode by one click |
| **AC3** | `NB.viewer.getEditMode()` is the only mode predicate and returns `null` on a special tab | `viewer.js`, `hybrid.js`; hybrid typing (which emits `viewer:dirty-changed`) must **not** exit hybrid; `#edit-toggle.editing` is not read by any guard; with `§graph` active the button is hidden and every entry is a no-op |
| **AC4** | Source (Vim) ↔ Source (plain) switches in place | `viewer.js`, `cm-bridge.js`, `vimnav.js`, `editbar.js`; buffer, selection and undo survive; no write request; edit bar hides/shows; `body.vim-enabled` follows |
| **AC5** | Hybrid ↔ source preserves or saves the buffer and Keep editing stays | `viewer.js`, `hybrid.js`; source→hybrid folds the dirty buffer with `savedContent` as baseline and `dirty=true` (save writes it; auto-exit does not fire; external change prompts); hybrid→source with autosave off opens `#edit-exit-dialog` and Keep editing stays in hybrid with the buffer intact; a failed POST save stays; a serialization failure opens the `failure` mode (Discard and revert, or Keep editing) |
| **AC6** | Three shortcuts, defaults `Mod+E` / `Mod+Shift+E` / unbound; plain is bindable, resettable to `—` and dispatches; all three work from every mode | `shortcuts.js`, `app.js`, `settings.js`; DOM test binds `toggleSourcePlain`, resets it, exercises each chord from hybrid, source-vim and source-plain |
| **AC7** | `defaultEditMode` normalises, persists and updates the button live; `vimMode` migrates and is deleted on the next desktop write | `app.js`; DOM test for the 5 migration rows in §5.2 and the merge-delete path |
| **AC8** | Settings → General has the three-option select; the `VIM mode` row is gone; the Vim script remains; Shortcuts lists 11 rows and shows `—` for the unbound action | `index.html`, `settings.js`; DOM + browser test |
| **AC9** | Tab menu `Edit ▸` lists three modes, desktop only, writer only; non-active tab activates first; cancelled prompt aborts; editing the active tab does not reset its buffer; a draft tab opens in the requested mode with the draft content | `tabs.js`, `viewer.js`; DOM tests with async activation and cancel |
| **AC10** | Vim turns on only in `source-vim` and turns off on every exit path; `Ctrl+/` switches to `source-plain` in place; re-entry restores Vim | `viewer.js`, `cm-bridge.js`, `vimnav.js`, `editbar.js`; DOM tests across exit paths, including tab switch, close, reload, auth lock and auto-exit |
| **AC11** | Phone stays Hybrid-only: `Edit note` enters hybrid with a source default; no `Edit ▸` in the drawer row menu; no edit button in the phone top bar | `mobile.js`, `tabs.js`, `style.css`; DOM + browser phone test |
| **AC12** | Drafts record the full three-way mode; Recover re-enters the stored variant; `source` normalises to `source-plain` | `viewer.js`; DOM test |
| **AC13** | No save/autosave/auto-exit/external-change regression in any mode | existing `tests/dom/test_dom.js` suites (updated selectors), `tests/browser/test_hybrid_browser.js` |
| **AC14** | Activating the already-active note keeps a live source buffer; a viewer cannot enter any mode | `viewer.js`, `tabs.js`; clicking the open tab/sidebar row while dirty in source leaves CM6 content and cursor intact (`activate(path)` early-returns when `path === active`); with `role="viewer"` `toggleEditMode`/`enterEditMode` resolve `false` and all three chords do nothing; `recoverDraft` bound through a wrapper so a click event is not read as a mode id |

---

## 11. Exceptions and proposals

| Kind | Item | Why |
|---|---|---|
| Exception **E1** | `Mod+E` (Ctrl+E) is claimed by the app inside `source-vim` instead of CM6/Vim scroll | The three mode chords must switch modes from every mode; without this the shortcut cannot leave Vim source |
| Exception **E2** | `Ctrl+/` changes the active mode to `source-plain` instead of silently disabling shell Vim | One source of truth: the mode shows what is active, and re-entry restores Vim |
| Exception **E3** | The `Edit ▸` submenu's current default carries `kbd: "Default"` | Uses the menu's existing marker slot; disabled would read "unavailable"; the word joins the accessible name, as `Tag ▸`'s `Current` does |

Accepted, not changed: source modes keep the split preview and save/dirty behavior exactly
as `source-editor.md` describes; the edit bar stays hidden in `source-vim` (the top-bar
button is the pointer exit there); autosave remains hybrid-only.

---

## 12. Implementation map

| Area | Change | Current references |
|---|---|---|
| Markup | Delete `#hybrid-toggle`; keep one `#edit-toggle`; add General select; remove `settings-vim-toggle`; update General help + Shortcuts copy | `index.html:376-379`, `:1142-1167`, `:1330-1345` |
| CSS | Delete `#hybrid-toggle` rules and phone overrides; keep `#edit-toggle.editing`; update typography allowlist; remove stale `#topbar #hybrid-toggle` from mobile hide rule | `style.css:3642-3678`, `:9332-9393`; `tests/static/test_typography.js:195,295` |
| Config | `defaultEditMode` default/normalise/get/set; retire `vimMode` via legacy lists; delete `setVimMode`/`getVimMode` and boot vimnav enable | `app.js:88-96`, `:241`, `:835-837`, `:1531-1544`, `:2232`, `:2601-2621` |
| Viewer state | `getEditMode`, `toggleEditMode`, `enterEditMode`, `exitEditMode`, `refreshTopbar`; write gate and special-tab guard; source variant on cache entries; draft mode normalization; `recoverDraft(mode)` + wrapped click listener; button visibility + click; one permanent pencil glyph (no `innerHTML` rewrite in `setEditModeLabel`); `activate` return boolean and `path === active` early return | `viewer.js:29`, `:102-118`, `:639-669` (`setEditModeLabel` writes title/aria only), `:1281-1318`, `:1408-1411`, `:1423-1501`, `:1570-1580`, `:1729`; `app.js:1705` |
| Hybrid | Remove button refs and visibility; guards use `getEditMode()`; events refresh the top bar; `exitForModeChange()` resolves boolean with Cancel-stays semantics; source→hybrid baseline `savedContent` + `dirty=true` | `hybrid.js:45`, `:9628-9632`, `:9670-9672`, `:9861-9863`, `:10344-10421`, `:10427-10433`, `:12352-12390`, `:12406-12414` |
| CM6 / Vim | Explicit vim flag; no cfg seed; `vimnav` enable on entry/disable on exit; no listener stacking; `Ctrl+/` mode switch; edit bar reads mode | `cm-bridge.js:155-158`, `:587-614`; `vimnav.js:150-170`, `:430-500`; `editbar.js:1148-1163` |
| Shortcuts | Add `toggleSourcePlain` with `""`; rename labels; membership checks; drop CM yield; handler map; Settings rows | `shortcuts.js:50-85`, `:286-326`, `:381-399`; `app.js:1755-1763`; `settings.js:339-395`, `:711-765` |
| Tabs | `activate` resolves `true`/`false`; `editTab(path, mode)`; `Edit ▸` submenu + default marker + phone/read-only gates | `tabs.js:933-1000`, `:1885-1929`, `:2372-2401` |
| Phone | Focus opener to `#mobile-more`; keep `Edit note` → `NB.hybrid.enter()`; omit `Edit ▸` | `mobile.js:308-314`, `:1609-1642` |
| Tests / docs | Update DOM and browser suites that click `#hybrid-toggle` or read `vimMode`, the shortcut-count/label/default assertions (`test_dom.js:33707-33760` becomes 11 rows), the `NB.viewer.toggleEdit` spies (`:7050-7062`, `:53051-53061`), and suites that click `#edit-toggle` expecting the source editor (with default `hybrid` those clicks now open Hybrid — set `defaultEditMode` or use a mode entry); remove `getVimMode`/`setVimMode` tests (`:9277-9365`, `:34019-34116`, `:38502-38845`); update the browser suites reading `#settings-vim-toggle` or `#edit-toggle` (`test_settings_browser.js`, `test_accent_browser.js`, `test_ai_editor_browser.js`, `test_core_ui_browser.js`, `test_controls_browser.js`, `test_hybrid_browser.js`); update control matrix/crawl ids/counts (`tests/browser/matrix/controls*.json`) | `tests/dom/test_dom.js:320,7050-7062,7836,8525-8666,9265,9277-9370,11416-11419,17233,31408,33707-33760,34019-34116,38502-38845,39216,52489-52512,53051-53061,56980`; `tests/browser/test_core_ui_browser.js:696,2314,3251,3276`; `test_controls_browser.js:1235`; `test_hybrid_browser.js:671-703`; `test_settings_browser.js:441`; `test_accent_browser.js:169`; `test_ai_editor_browser.js:474,1069`; `tests/browser/matrix/controls*.json`; `tests/static/test_typography.js:195,295` |

## 13. What not to build

- **No fourth mode or mode picker popover on the top-bar button.** One click, one action.
- **No phone source editor.** The phone keeps Hybrid-only.
- **No `vimMode` compatibility setting.** The key is retired; migration only.
- **No per-tab default mode or per-workspace default.** `defaultEditMode` is one global
  preference.
- **No change to hybrid serialization, autosave timing, edit-bar composition, or the edit
  windows** beyond the mode hooks named here.
