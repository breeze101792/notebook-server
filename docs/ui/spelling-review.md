# Spelling review — the `Review spelling…` edit window

Status: Current spec — revised 2026-12-30 for row context (§3.5) and the custom replacement
field (§3.6); the window shipped in `a17d2a6`.

Reference mockup: [`spelling-review-mockup.html`](spelling-review-mockup.html) — one page with a
dark/light theme toggle: the window open on the table (header, bar, body, footer), staged
choices with a chosen candidate, a typed custom replacement and checked rows, the stale read-only
notice, the empty body, the 720-width footer wrap, and the `Review spelling…` entry in the
Spelling block of the hybrid menu. It is illustrative; this document is normative.

**Normative source.** This document owns the content of `#spelling-review-overlay`: the entry,
the four-column table, the staged selection and candidate choice, the status line, the stale
state, keyboard and ARIA. The shared window chrome — header, action bar with the history pair,
footer, drag, resize, maximize, focus containment, geometry persistence — is **not** redesigned
here; it is owned by [`edit-window.md`](edit-window.md) and its markup is
`templates/_edit_window.html`. This window is the sixth edit window beside the table, list and
layout editors and the two designers, and uses the `spelling-review` prefix and
`.spelling-review-modal` variant exactly as they do (registered in `edit-window.md` §1, §3.3,
§4.2, §4.5, §5.1, §5.5, §6.1, §8.3, §9.1). The mechanism — the scan, the batch write path, the
history model, the stale detection — is
[`../architecture/spelling-review.md`](../architecture/spelling-review.md). The underline and the
prose menu's Spelling block stay [`spellcheck.md`](spellcheck.md)'s. The requirement is
[`../requirements/features/spellcheck.md`](../requirements/features/spellcheck.md) §F8.

**Prerequisite.** Three things must land or exist before the window can:

1. `#spelling-review-overlay` is added to the shared shell token selector block
   (`static/css/style.css:11820-11823`, which lists the shipped overlays); without it the header,
   bar and footer read undefined sizes.
2. The overlay is authored directly after `#list-editor-overlay` in `templates/index.html`, built
   from the `templates/_edit_window.html` macros: `edit_header("spelling-review", "Spelling
   review")` (no badge), `edit_bar("spelling-review")` with an empty caller, `edit_footer` with
   the hint `Esc cancels`, the body authored in between. Header → bar → body → footer order is
   fixed.
3. The render notifications the window hears exist: `hybrid:rerendered` (`hybrid.js:3055`) and
   `hybrid:exited` (`hybrid.js:10129`), plus `spellcheck:state` and `config:changed`.

**Why it exists.** The underline and the per-word menu fix one misspelling at a time. A note with
a dozen typos, half of them product names, needs a window: every unique misspelled spelling on
one table row with a checkbox to say whether to fix it, its actions, and its candidate
corrections side by side; pick a candidate per row, tick the rest, and Apply the lot in one undo
step. Each row also carries the **context** of the word — up to three surrounding snippets from
the note with the misspelled word marked — so the reader sees what the word is meant to be, and
a **custom replacement** field, because the dictionary's candidates are sometimes wrong or
absent.

---

## 1. Entry and open state

### 1.1 One entry: the top of the hybrid context menu

| Property | Value | Source |
|---|---|---|
| Surface | Desktop hybrid (WYSIWYG) mode only | the hybrid menu is wired only while `active` (`hybrid.js:12678`) |
| Owner | The hybrid context menu built by `buildItems` | `hybrid.js:12350` |
| Label | `Review spelling…` — a top-level item, never disabled | new |
| Position | the top of the menu, immediately before the separator that precedes `Copy`: the last item of the Spelling block when the block shows, the first item of the menu when it does not | §1.2; `buildItems`, `hybrid.js:12350` |
| Shown when | the hybrid menu opens — desktop hybrid, the app owns spelling (`appOwnsSpellcheck()`, `hybrid.js:12551-12556`), the dictionary is `ready`, the module loaded — on **any** target: a misspelled word, a correct word, whitespace, a table cell, a code block | new |
| Hidden when | dictionary loading or failed, spellcheck switch off, phone, source or preview mode, or the module did not load | `../architecture/spelling-review.md` §5 |
| Target | none — the window scans the whole note | — |
| Keyboard | `Shift+F10` / the Menu key opens the same menu; the item is arrow-walkable | `hybrid.js:12678` |

### 1.2 Where in the menu — the real hybrid prose menu

The hybrid right-click menu is built once by `buildItems` (`hybrid.js:12350`). Its order today:

| # | Item | Shown when |
|---|---|---|
| 1a | Spelling block: up to 5 suggestions (or the disabled `No spelling suggestions`), separator, `Add to dictionary`, `Ignore`, separator | the pointer or caret is on a misspelled, replaceable word (`spellcheck.md` §2.1) |
| 1b | **`Review spelling…`**, then a separator | **always** — the item shows on every hybrid menu while the app owns spelling and the dictionary is ready |
| 2 | `Copy`, `Paste`, `Paste without formatting`, separator | always |
| 3 | `Inline ▸`, `Heading ▸`, `List ▸` | always |
| 4 | `Edit list…`, `Edit table…`, `Edit layout…` | in a list / in a table / always while writable |
| 5 | code-block items: separator, `Design diagram…`, `Edit <plugin> source` / `Edit code block` | on a code or plugin block |
| 6 | `Insert ▸` | always |
| 7 | separator, `History ▸`, `Save` | always |

**Always at the top of the menu: after the Spelling block when the block shows, the first item
when it does not.** Why there:

1. **Always reachable.** One right-click anywhere in the note — a correct word, whitespace, a
   table cell, a code block, a misspelled word — finds `Review spelling…` at the top, so the
   note-wide review does not depend on spotting an underlined word first.
2. **Spelling stays one kind.** The per-word corrections and the note-wide review are the same
   job at two scopes: when the Spelling block shows, `Review spelling…` is its last item, after
   `Ignore` and the block's separator, so a user who right-clicks a squiggle is already in the
   spelling group. The edit-window group (`Edit list…`, `Edit table…`, `Edit layout…`) stays
   structural tools; a spelling command does not sit among them.
3. **The block itself does not change.** Its head (suggestions → separator → `Add to
   dictionary`, `Ignore` → separator) is unchanged; the review item is appended after it, and
   on any other target the menu opens with `Review spelling…`, a separator, then `Copy`.
   `History` and `Save` stay the menu's footer.
4. **The cost, recorded.** On a correct word or a structural target the first item is now
   `Review spelling…` and `Copy` is second; the shipped tests that asserted `Copy` first
   (`tests/browser/test_hybrid_browser.js:4531, 5047, 5401-5413, 6210`) are updated with this
   change (T-SPELL-21).

### 1.3 Open sequence and first focus

The order is load-bearing and mirrors the sibling windows (`table-editor.js:2013-2052`,
`list-editor.md` §1.3):

1. Require the preconditions (`NB.hybrid.isActive()`, dictionary `ready`, switch on); return
   `false` when any fails or the window is already open.
2. Clear the staged model and the stale flag.
3. Scan the note (`NB.spellcheck.misspellings()`) and build the rows: word, count, up to five
   candidates per row, and the first three hits' context snippets (§3.5).
4. Unhide `#spelling-review-overlay`, render the table, sync the bar and the footer, seed the
   window history, write the opening status (`3 words`, `3 words · 1 with no suggestions`).
5. `NB.dialog.open(overlay, { fallbackFocus: firstControl, onCloseRequest: close })` inerts the
   page and installs the focus trap.
6. Focus the first control: the first row's checkbox; when that checkbox is disabled, the row's
   first candidate chip, else its first action button; with an empty table,
   `#spelling-review-cancel`.

### 1.4 Title and badge

Title: `Spelling review`, the `<h2>` from `edit_header`. **No badge**: the badge slot exists to
report a container's type (`Table`, `Numbered list`, a diagram type); a note-wide spelling scan
has no type to report, and an empty badge collapses (`edit-window.md` §2.2).

---

## 2. The frame it inherits

Every rule below is [`edit-window.md`](edit-window.md) applied to this window. It is the sixth
edit window, not a new kind.

| Region | Value | Owner |
|---|---|---|
| Overlay | `.settings-overlay` direct body child; backdrop `--overlay-scrim`, z 2000; closed = `[hidden]` | `edit-window.md` §1.1 |
| Box | `.settings-modal.spelling-review-modal`: the table family's box, `min(1320px, 96vw) × min(85vh, 92vh)`, `--designer-modal-w` / `--designer-modal-h` | `edit-window.md` §5.1; `style.css:5812-5817` |
| Header | 65 px: `<h2 id="spelling-review-title">`, `NB.windows`-injected maximize, `#spelling-review-close` (`×`) last | `edit-window.md` §2 |
| Bar | 57 px: history group `#spelling-review-undo` / `#spelling-review-redo`, seam, **empty** `.edit-bar-actions` | `edit-window.md` §3; §3.6 empty slot |
| Body | `.settings-body.spelling-review-body`: notice strip (stale only), table (or empty line), the only scroller | this document §3 |
| Footer | 69 px `.settings-footer.edit-footer.spelling-review-footer`: status, hint `Esc cancels`, `Cancel`, `Apply` (primary) | `edit-window.md` §4 |
| Geometry | drag by the header, one bottom-right resize grip, maximize; saved under `spelling-review-overlay` in `localStorage["nb:windowGeometry"]` | `edit-window.md` §5 |
| Containment | `NB.dialog.open(overlay, { fallbackFocus, onCloseRequest: close })`; `NB.dialog.close` on every close path | `edit-window.md` §8.3 |
| History | the shared `NB.editWindow` stack over the staged model, attached once | `edit-window.md` §6 |

There are no window actions in the bar: every verb (the head checkbox, the candidate chips,
`Add to dictionary`, `Ignore`) belongs to the table and acts on one row or on the selection. An
empty actions slot is legal and keeps the 57 px bar with the history pair pinned (`edit-window.md`
§3.6).

---

## 3. The table

### 3.1 Columns and roles

One row per unique **replaceable** spelling — case-sensitive, curly apostrophe folded to `'`
(`../architecture/spelling-review.md` D1, D6). `Teh` and `teh` are two rows. Rows appear in the
document order of their first occurrence.

| # | Column | Width | Content |
|---|---|---|---|
| 1 | Check | 34 px | row checkbox; head checkbox (`#spelling-review-check-all`) in the `<th scope="col">` |
| 2 | Word | 32 %, min 160 px | the word (`--text-body`, weight 600), its count (`3×` `aria-hidden` + visually hidden `3 occurrences`), and up to three context snippets (§3.5) |
| 3 | Actions | 196 px, nowrap (112 px stacked below 560 px) | `Add to dictionary`, `Ignore` ghost buttons |
| 4 | Candidates | rest | up to 5 candidate chips in a wrapping flex row, or `No suggestions`; below them the custom replacement input (§3.6) |

```html
<div id="spelling-review-overlay" class="settings-overlay" hidden>
  <div class="settings-modal spelling-review-modal" role="dialog" aria-modal="true"
       aria-labelledby="spelling-review-title" tabindex="-1">
    <div class="settings-header edit-header">
      <div class="designer-heading edit-heading">
        <h2 id="spelling-review-title">Spelling review</h2>
      </div>
      <button id="spelling-review-close" class="icon-btn" type="button"
              title="Close" aria-label="Close">×</button>
    </div>
    <div class="edit-bar">
      <div class="edit-bar-history" role="group" aria-label="History">
        <button id="spelling-review-undo" class="edit-bar-btn" type="button"
                aria-label="Undo (Ctrl+Z)" disabled>…</button>
        <button id="spelling-review-redo" class="edit-bar-btn" type="button"
                aria-label="Redo (Ctrl+Shift+Z or Ctrl+Y)" disabled>…</button>
        <span class="edit-bar-seam" aria-hidden="true"></span>
      </div>
      <div class="edit-bar-actions"></div>
    </div>
    <div class="settings-body spelling-review-body">
      <div id="spelling-review-notice" class="spelling-review-notice" hidden>…</div>
      <div id="spelling-review-scroll" class="spelling-review-scroll">
        <table id="spelling-review-table" class="spelling-review-table">
          <thead>
            <tr>
              <th scope="col" class="spelling-review-col-check">
                <input type="checkbox" id="spelling-review-check-all" aria-label="Select all words">
              </th>
              <th scope="col" class="spelling-review-word-cell">Word</th>
              <th scope="col" class="spelling-review-actions-cell">Actions</th>
              <th scope="col" class="spelling-review-candidates-cell">Candidates</th>
            </tr>
          </thead>
          <tbody id="spelling-review-tbody"></tbody>
        </table>
        <p id="spelling-review-empty" class="spelling-review-empty" hidden>No misspellings found.</p>
      </div>
    </div>
    <div class="settings-footer edit-footer spelling-review-footer">
      <span id="spelling-review-status" class="spelling-review-status" role="status"
            aria-live="polite" aria-atomic="true"></span>
      <span class="te-hint" aria-hidden="true">Esc cancels</span>
      <button id="spelling-review-cancel" class="settings-action" type="button"
              aria-keyshortcuts="Escape">Cancel</button>
      <button id="spelling-review-apply" class="settings-action settings-action--primary"
              type="button">Apply</button>
    </div>
  </div>
</div>
```

The markup is produced by the macros in `templates/_edit_window.html`; the block above is the
rendered shape, not a hand-written copy. The `<th>` cells carry the column classes because
`table-layout: fixed` reads the column widths from the header row; the hint is the macro's own
`.te-hint`.

### 3.2 A row

```html
<tr class="spelling-review-row" data-key="recieve">
  <td class="spelling-review-col-check">
    <input type="checkbox" class="spelling-review-check" aria-label="Select recieve">
  </td>
  <td class="spelling-review-word-cell">
    <span class="spelling-review-word">recieve</span>
    <span class="spelling-review-count"><span class="sr-only">3 occurrences</span><span aria-hidden="true">3×</span></span>
    <span class="spelling-review-contexts">
      <span class="spelling-review-context">…the <mark class="spelling-review-context-hit">recieve</mark> call returns…</span>
      <span class="spelling-review-context">…if you <mark class="spelling-review-context-hit">recieve</mark> a frame…</span>
      <span class="spelling-review-context">…<mark class="spelling-review-context-hit">recieve</mark> the reply.</span>
      <span class="spelling-review-context-more"><span class="sr-only">1 more occurrence not shown</span><span aria-hidden="true">+1 more</span></span>
    </span>
  </td>
  <td class="spelling-review-actions-cell">
    <div class="spelling-review-act">
      <button type="button" class="spelling-review-rowbtn"
              aria-label="Add recieve to dictionary">Add to dictionary</button>
      <button type="button" class="spelling-review-rowbtn"
              aria-label="Ignore recieve for this session">Ignore</button>
    </div>
  </td>
  <td class="spelling-review-candidates-cell">
    <div class="spelling-review-replace">
      <div class="spelling-review-candidates" role="group" aria-label="Candidates for recieve">
        <button type="button" class="spelling-review-chip" aria-pressed="true"
                aria-label="Replace recieve with receive">receive</button>
        <button type="button" class="spelling-review-chip" aria-pressed="false"
                aria-label="Replace recieve with relieve">relieve</button>
      </div>
      <input type="text" class="spelling-review-custom" data-role="custom"
             data-key="recieve" autocomplete="off" spellcheck="false"
             placeholder="Custom replacement"
             aria-label="Replace recieve with a custom spelling">
    </div>
  </td>
</tr>
```

| Part | Rule |
|---|---|
| Checkbox | native input, `aria-label="Select <word>"`; disabled on a row with no candidate **and** an empty custom field (§3.6); **toggles the row in the staged set only** |
| Head checkbox | `checked` when every fixable row (§3.6) is checked (and there is at least one), `indeterminate` when some are, unchecked otherwise; clicking it checks every fixable row when not fully checked, and clears all when fully checked; never counts an unfixable row |
| Word | `--text-body`, weight 600, `--lh-snug`, wraps anywhere (up to 64 characters); `data-key` carries the folded key |
| Count | the number of occurrences Apply will replace; `3×` is `aria-hidden` and the visually hidden text carries `3 occurrences` / `1 occurrence`; `--text-sm`, `--text-muted`, its own line under the word |
| Context | up to three snippets under the count (§3.5); each is a wrapped prose excerpt from the note with the word marked; read-only, not a control |
| Actions | two ghost buttons; accessible names include the word; below 560 px they stack; they act **immediately** (§5.2) |
| Candidate chip | the `controls.md` chip: `--control-h-md` 30 high, `--surface-raised`, `--border-strong`, radius `--radius-pill`, `--text-ui`; hover `--accent-soft` face and `--accent` border; click picks it for the row, clears the row's custom text and checks the row; the chosen chip is `aria-pressed="true"` with class `is-chosen` (`--accent-soft` face, `--accent` border and text); no chip is chosen while the row's custom field is non-empty |
| No suggestions | `<span class="spelling-review-none">No suggestions</span>` in place of the chips; both actions stay; the custom field below it is the only way to stage a fix for the row |
| Custom replacement | a one-line text input under the chips or `No suggestions` (§3.6), the same cell; placeholder `Custom replacement` is a hint, never the name |
| Row box | no row fill and no hover face on the row itself; the controls are the targets |

### 3.3 Row geometry

| Property | Value |
|---|---|
| Table | `width: 100%; border-collapse: collapse; table-layout: fixed` |
| Cell padding | `8px 8px 8px 0`, `vertical-align: top` |
| Head cell | same padding, `border-bottom: 1px solid var(--border)`, `--text-xs` weight 600, `--tracking-label`, `--text-muted`, left aligned |
| Row divider | `1px --border` on the `td`s; last row none |
| Checkbox | 16 × 16, `margin: 3px 0 0`, `accent-color: var(--accent)`; the cell is the hit target |
| Word cell | word line 1, count line 2 (gap 2 px), context block below (margin-top `--space-2`, lines gap 2 px), 32 % wide, min 160 px |
| Actions cell | flex, gap `--space-1`; below 560 px `flex-direction: column; align-items: flex-start` |
| Candidates cell | inner `.spelling-review-replace` flex column, gap `--space-2`; the chips row is flex, wrap, gap `--space-1` |
| Row height | grows with content (the 21 px line box plus 16 px padding at rest; more with contexts and the custom field) |

### 3.4 Scroll and empty

The body is the window's only scroller (`edit-window.md` §1.1): the `<thead>` is sticky at the
top of `#spelling-review-scroll` so the column labels stay visible on a long list. An empty scan
hides the table and shows `No misspellings found.` centred, `--text-sm`, `--text-muted`, padding
`28px 0`.

### 3.5 Context — what the word is meant to be

Every row shows the surrounding prose of up to the first **three** replaceable occurrences, in
document order, so the reader can decide the correction from the sentence, not the bare word.
The snippets are computed by the scan (§2 of `../architecture/spelling-review.md`): the block's
prose text, whitespace collapsed, ~40 characters each side of the hit cut at a word boundary,
`…` where clipped. They never include a code block, a rendered diagram, or a neighbouring block.

| Property | Value |
|---|---|
| Snippet text | `…the recieve call returns…` — plain text of the note, never HTML |
| Marked word | the misspelled spelling inside the snippet is a `<mark class="spelling-review-context-hit">` with `--accent-soft` face, `--accent` text, `padding: 0 1px`, `border-radius: 2px`; the text is written with `textContent`, never parsed as HTML |
| Typography | `--text-sm`, `--text-muted`, `line-height: 1.5`, `overflow-wrap: anywhere` |
| Layout | one snippet per line inside `.spelling-review-contexts` (flex column, gap 2 px), under the count, inside the Word cell |
| Over the cap | the fourth and later occurrences are not shown: `<span class="spelling-review-context-more">` with visible `+N more` (`aria-hidden`) and visually hidden `N more occurrence(s) not shown`; only shown when the row has more replaceable occurrences than snippets |
| No context | a hit always has a context object; a one-word block yields `{before:"", match, after:""}` and renders the marked word alone; only a hit whose context is missing (defensive) renders no context block |
| More count | `more = count − snippets shown` (the row's replaceable occurrences minus the rendered snippets), so a skipped context never inflates `+N more` |
| Interaction | none — context is read-only text; it is not focusable and clicking it does not jump to the occurrence (§12 P6) |
| History | context lives on the row as scan data but is never part of a history snapshot, and the write path never reads it |

### 3.6 Custom replacement

The dictionary's candidates are sometimes wrong and sometimes absent. Every row has a one-line
text field under its candidates, in the Candidates cell, so the user can type the replacement
themselves. The field is the row's replacement while it holds text; clearing it hands the row
back to its chosen candidate.

| Property | Value |
|---|---|
| Control | `<input type="text" class="spelling-review-custom" data-role="custom" data-key="<key>" autocomplete="off" spellcheck="false" placeholder="Custom replacement">` |
| Name | `aria-label="Replace <word> with a custom spelling"` (the placeholder is never the name) |
| Geometry | own line under the chips, `width: min(320px, 100%)`, height `--control-h-md` (30), padding `0 var(--space-2)`, border `1px solid var(--border-strong)`, radius `--radius-sm`, `--surface-raised` face, `--text-ui`, `--text-primary`; placeholder `--text-muted`; focus `border-color: var(--accent)` plus the table's inset focus ring (§10) |
| Typing | a non-empty trimmed value is the row's replacement **and** checks the row; the chips lose `aria-pressed` (no chip is chosen while the field holds text) |
| Clearing | an empty or whitespace-only value drops the custom text and the row falls back to its chosen candidate; a row with no candidate and no custom text becomes unfixable: its checkbox clears and disables (§5.1) |
| Picking a chip | clears the row's custom text (the field empties) and picks the chip, as §3.2 |
| Fixable | a row is **fixable** when it has at least one candidate **or** a non-empty custom field; the row checkbox, the head checkbox and the `· N checked` count cover fixable rows |
| No suggestions row | the field is its only fix path: `No suggestions` stays above it, typing enables the checkbox and checks the row |
| Apply | the trimmed custom text replaces every replaceable occurrence of the row's spelling (all occurrences, like a candidate — never one occurrence); a value identical to the spelling, apostrophe-folded, is skipped, so it writes nothing |
| Stale | the field is disabled with every other table control (§6.1) |
| History | each typing burst is one coalesced undo step; moving to another row's field breaks the burst (a `focusin` on a different `data-key`); undo/redo restores the field's text (and focus stays on the field when it had it) |
| IME | composing text does not update the model (`input` with `isComposing` is ignored) until `compositionend`; `Esc` and `Ctrl/Cmd+Z` during a composition are left to the IME, never closing the window or stepping its history |

No validation beyond trimming: the replacement is arbitrary single-line text (a word, a hyphen
compound, a phrase), inserted into the note as plain text. There is no autocomplete, no
dictionary check of the replacement and no second Apply per row (§14).

---

## 4. Footer, status, history

### 4.1 Footer

Shell-owned order and geometry (`edit-window.md` §4): status, hint `Esc cancels` (`aria-hidden`,
the macro's `.te-hint` class, hidden at ≤520), `Cancel`, `Apply` (primary), 44 px actions, wrap
at 720. `Apply` is enabled unless the window is stale; an Apply with nothing checked closes as a
no-op (§7.1).

### 4.2 Status line

The footer status is the window's only live region (`role="status" aria-live="polite"
aria-atomic="true"`). The steady state is the counts; an Add/Ignore message replaces it until
the next model change.

| Moment | Copy |
|---|---|
| Open, no no-candidate rows | `3 words` |
| Open, some rows with no candidate | `3 words · 1 with no suggestions` |
| A checkbox, head checkbox, candidate change or custom-replacement edit changes the selection | the counts again, with `· N checked` when any fixable row is checked: `3 words · 1 checked · 1 with no suggestions` |
| `Add to dictionary` | `Added "zephyr" to dictionary.` · at the 1,000 cap: `Added "zephyr" to dictionary; the oldest word was dropped (cap 1,000).` |
| `Ignore` | `Ignored "zephyr" for this session.` |
| Stale | `This note changed outside the window. Nothing was applied.` |
| A restore that cannot parse | `The saved state could not be restored` |

After `Add to dictionary` or `Ignore` the counts return on the next model change; the message is
the feedback for the action that just happened.

### 4.3 History

The window's history is modal-local and never a note write: the shared `NB.editWindow` stack
(`edit-window.md` §6), attached once with `ownsKey: (e) => !(e && (e.isComposing || e.keyCode === 229))`
— the chord stays the window's inside the custom-replacement field, exactly as the table editor's
cells keep it inside theirs, except during an IME composition (§8.2).
Cap 100 snapshots / 4 M characters; seed = the opening model. Discrete steps do not coalesce; a
typing burst in a custom field does (`capture("text")`, `edit-window.js:21` 350 ms window), so a
typed word is one undo step.

| Undoable — one step per | Not undoable |
|---|---|
| a row checkbox toggle | a restore that changes nothing |
| the head checkbox | the status line |
| a candidate click (picks it, clears the row's custom text and checks the row) | `Add to dictionary` and `Ignore` (they rescan and reset the seed) |
| one typing burst in a custom field (the text and the check it causes) | stale, open, close, Apply, Cancel (the note's own undo is theirs) |

`Ctrl/Cmd+Z`, `Ctrl/Cmd+Shift+Z`, `Ctrl/Cmd+Y` belong to the window throughout; a restore
re-renders the table from the unchanged rows, restores the checked set, every chosen candidate
and every custom field's text, re-syncs the head checkbox and the footer, and keeps focus on the
control that had it when it still exists (including a custom field, whose caret starts at the
end), else the first row's checkbox, else `Cancel`. The history pair starts dead and tracks
`canUndo()` / `canRedo()`; both are `aria-disabled` and dead while stale.

---

## 5. Behaviour

### 5.1 Staged model

Everything in the table is a draft until Apply:

- a **candidate click** picks that candidate for the row, clears the row's custom text and
  checks the row;
- **typing in a custom field** makes the trimmed text the row's replacement and checks the row;
  clearing the field drops the custom text and falls back to the chosen candidate; a row with
  no candidate and no custom text is **unfixable** — its checkbox clears and disables;
- a **checkbox** includes or excludes the row; the default replacement for a checked row is its
  custom text when present, else its first candidate; a row with no candidate can be checked
  only while its custom field holds text;
- the **head checkbox** checks every fixable row or clears all; a head click never lands in the
  indeterminate state — partial sets come only from row checkboxes;
- nothing is written to the note, marked dirty or added to the note's history by any of these;
- `Apply` writes the checked rows (§7.1); `Cancel` discards them (§7.2).

### 5.2 Add to dictionary and Ignore

These two row actions act **immediately** and are not part of Apply or the window history:

| Action | Effect | Row | History | Status |
|---|---|---|---|---|
| `Add to dictionary` | the word joins `spellcheckWords` (persists across reloads) | disappears at once (the scan no longer flags it) | reset, seeded with the current model | `Added "zephyr" to dictionary.` (+ cap note) |
| `Ignore` | the word is skipped for this hybrid session and returns next session | disappears at once | reset, seeded with the current model | `Ignored "zephyr" for this session.` |

Neither write reaches the note; Cancel after an Add/Ignore keeps the Add/Ignore and discards
only the staged fixes. Both stay enabled on a row with no candidate.

---

## 6. States

| # | State | Body | Bar | Footer | Focus |
|---|---|---|---|---|---|
| 1 | Open, rows present | table, nothing checked, first candidate marked `aria-pressed="true"`, context snippets under each word, custom field empty | history dead | status `N words`; Apply enabled | first row's checkbox |
| 2 | A candidate picked | that chip `aria-pressed="true"`, the row's custom field empty, row checked | undo live | status counts with `· N checked` | the chip |
| 2a | Custom text typed | the field holds the text, its row checked, no chip pressed; a no-candidate row's checkbox now enabled and checked | undo live (coalesced burst) | status counts with `· N checked` | the field |
| 3 | Rows checked | checked boxes; head box unchecked / indeterminate / checked | undo live | status counts | — |
| 4 | Empty scan | `No misspellings found.`; table hidden | history dead | status `0 words`; Apply enabled (closes as a no-op) | `Cancel` |
| 5 | **Stale** (§6.1) | notice strip; table `aria-readonly`, controls disabled (checkboxes, chips, row actions, custom fields) | history dead, actions `aria-disabled` | status `This note changed outside the window. Nothing was applied.`; Apply visible and disabled; Cancel enabled | `Cancel` |
| 6 | Add or Ignore | the row is gone; table rescanned | history reset, dead | status message | the control that had focus, else the same-position row's checkbox, else `Cancel` |
| 7 | Restore failed | unchanged | dead until the next step | status `The saved state could not be restored` | unchanged |
| 8 | Closed by Apply / Cancel | — | — | — | caret restored and `#viewer-content` focused (§7.3) |
| 9 | Loading / failed / switch off / phone | item absent from the menu; `open()` returns `false` | — | — | — |
| 10 | Long list | the body scrolls; the head row is sticky | — | — | — |
| 11 | Long word (64 chars) | wraps in its cell | — | — | — |
| 12 | Row with more than 3 occurrences | three context snippets, then `+N more` | — | — | — |

There is no applying state: Apply is synchronous, like the table and the list editor
(`edit-window.md` §7.1). No spinner, no `aria-busy`, no disabled Apply during a write.

### 6.1 Stale — the read-only state

The window shows a scan of a note that has changed. Detection is the template's: the lifecycle
events, plus the live-session test at Apply (`../architecture/spelling-review.md` §3.5, §4). It
is entered on `hybrid:rerendered` (external change, AI patch, conflict rebuild, draft recovery),
`hybrid:exited`, a `spellcheck:state` other than `ready`, or a `config:changed` that turns the
switch off.

| Part | State |
|---|---|
| Notice strip | `#spelling-review-notice`, visible directly under the bar: `This note changed outside the window.` (`--text-ui`, `--text-primary`), `Nothing was applied. Cancel closes the window.` (`--text-sm`, `--text-muted`), `--warn` warning glyph (`controls.md` §2.14 banner) |
| Table | `aria-readonly="true"`; checkboxes, chips, row actions and custom fields disabled; the head checkbox disabled |
| Bar | history dead; both buttons `aria-disabled` |
| Footer | status as §6; **Apply visible and disabled**; Cancel enabled |
| Focus | moves to `#spelling-review-cancel` |
| Exit | Cancel, `×`, `Esc`, backdrop — no write; the window never leaves stale except by closing |
| Caret on close | restored only while hybrid is still active; after `hybrid:exited` the surface that now owns the note keeps focus |

The strip is static text, not a second live region: the footer status is the window's only live
region (`edit-window.md` §4.2).

---

## 7. Apply and Cancel

### 7.1 Apply — what the user can observe

The mechanism is [`../architecture/spelling-review.md`](../architecture/spelling-review.md) §3.5.
This section owns the contract:

1. **What Apply writes.** Every checked fixable row's replacement replaces every replaceable
   occurrence of that exact spelling in the note. The replacement is the row's trimmed custom
   text when its field holds any, else its chosen candidate (default: its first). A replacement
   identical to the row's spelling is skipped. Unchecked rows and unfixable rows are untouched.
2. **One Apply is exactly one note-level undo step.** The whole batch is one `Ctrl`/`Cmd`+`Z`
   after the window closes.
3. **Nothing checked, or no live hit, writes nothing.** Apply closes the window, adds no dirty
   mark, no note undo step and no POST (the unchanged-table rule, `edit-window.md` §4.6).
4. **Flush, write, save, close.** The pre-edit state is its own undo step; the write marks the
   tab dirty and arms autosave (`NB.hybrid.onContentChange`); the write is asynchronous and the
   window does not wait for it.
5. **Close, then land the caret** (§7.3).
6. **The window's chrome never reaches the note.** The table, the checkboxes, the chips,
   `aria-*` and the notice are the window's own DOM; the write only replaces the matched text
   nodes.

### 7.2 Cancel

`Cancel`, `Esc`, the header `×` and a backdrop click are one action: discard the staged model,
write nothing, add no note history entry, leave any existing dirty mark alone. Add/Ignore
actions already performed stay performed. Where the caret lands is §7.3.

### 7.3 Where the caret lands

Every close lands focus inside `#viewer-content`, because focus on `<body>` makes note-level
`Ctrl+Z` unreachable; the context-menu item that opened the window is hidden when the click
runs, so `NB.dialog.close` has no usable invoker (`table-editor.js:2084-2092`).

| Close | Caret |
|---|---|
| Apply | the caret saved when the menu opened (hybrid's `restoreCaretPlusFocus`, `hybrid.js:12585`) and focus `#viewer-content` |
| Cancel, `×`, `Esc`, backdrop (live) | the same |
| Cancel, `×`, `Esc`, backdrop (stale, hybrid still active) | the same |
| Cancel, `×`, `Esc`, backdrop (stale, after `hybrid:exited`) | nothing — the surface that now owns the note keeps focus |

---

## 8. Keyboard and ARIA

### 8.1 Focus order

DOM order, no positive `tabindex`:
`[maximize] → [close] → [undo] → [redo] → (empty actions) → head checkbox → row 1: checkbox,
actions, chips, custom field → row 2 … → Cancel → Apply`. Undo/redo are skipped while disabled; `Apply` is
skipped while stale; a disabled row checkbox is skipped. Initial focus is the first row's
checkbox (or its first candidate chip / action when the box is disabled; `Cancel` on an empty
table).

### 8.2 Keys

| Key | In the table | In the footer / bar |
|---|---|---|
| `Tab` / `Shift+Tab` | native order through the controls | wrapped at the dialog edges by `NB.dialog` |
| `Space` on a checkbox | toggles the row / all rows | — |
| `Enter` / `Space` on a chip | picks the candidate, clears the row's custom text and checks the row | — |
| `Enter` / `Space` on a row action | Add / Ignore | — |
| typing in a custom field | native text entry; the model updates on `input` (composing input waits for `compositionend`); `Enter` does nothing (never applies the window) | — |
| `Ctrl/Cmd+Z` | the window's history (undo the last staged change), including inside a custom field; during an IME composition the chord is left to the IME | the window's — never the note while the window is open |
| `Ctrl/Cmd+Shift+Z`, `Ctrl/Cmd+Y` | the window's history (redo) | the window's |
| `Esc` | Cancel (discard the model), also while a custom field has focus, unless an IME composition is active | Cancel |
| `Enter` on Cancel / Apply | native activation | — |

No arrow-key grid: the table is not a grid or listbox; rows are not selectable as a whole and
every control is a native `<button>`, `<input type="checkbox">` or `<input type="text">`.

### 8.3 Roles and attributes

| Element | Contract |
|---|---|
| Modal | `role="dialog" aria-modal="true" aria-labelledby="spelling-review-title" tabindex="-1"` |
| Table | native `<table>`, `<thead>` with `<th scope="col">` for Check, Word, Actions, Candidates |
| Row checkbox | `<input type="checkbox">` with `aria-label="Select <word>"`; disabled while the row is unfixable (no candidate and empty custom field) |
| Head checkbox | `aria-label="Select all words"`; native `indeterminate` |
| Candidate chip | `<button aria-pressed="true\|false">` with `aria-label="Replace <word> with <candidate>"`; the group is `role="group" aria-label="Candidates for <word>"` |
| Custom replacement | `<input type="text">` with `aria-label="Replace <word> with a custom spelling"`, `autocomplete="off"`, `spellcheck="false"`; the placeholder is not its name; all chips are `aria-pressed="false"` while it holds text |
| Context | plain text in `<span>`s, the word in a `<mark>`; not focusable, no role, `aria-hidden` on the `+N more` label with the visually hidden sentence beside it |
| Row action | `<button>` with `aria-label="Add <word> to dictionary"` / `"Ignore <word> for this session"` |
| Count | visually hidden `N occurrences`, the visible `3×` `aria-hidden` |
| Status | the footer span, `role="status" aria-live="polite" aria-atomic="true"` |
| Cancel | `aria-keyshortcuts="Escape"` (the macro) |
| Apply | native `disabled` while stale |
| Notice strip | static text, no role, not a live region |

### 8.4 What a screen reader hears

The dialog name from the `<h2>`; the History group by name; then the table: column headers,
each row's checkbox, word with its count (`recieve, 3 occurrences`), the context snippets read
as the sentences they are, the two actions, the candidate group with each chip's pressed state,
and the custom field named `Replace recieve with a custom spelling`. A candidate click announces
the checked state and updates the status (`… · 1 checked`); typing in a custom field announces
the row as checked the first time and the status updates; an Add/Ignore speaks its message;
stale announces the footer status and moves focus to Cancel.

---

## 9. Responsive

Desktop only: below the phone breakpoint the spellcheck feature does not run
(`spellcheck.md` §3.1), so the menu item and the window do not exist on the phone and there is
no phone board. The window keeps the shared edit-window geometry (`edit-window.md` §9):

| Width | Window | Note |
|---|---|---|
| ≥ 1375 | 1320 × 85vh | default; the four columns sit comfortably, context snippets read as one or two lines |
| 861 | 96vw | the table stretches; candidates and custom fields wrap to the column |
| 720 | 691 wide | the footer wraps (status on its own row, then Cancel/Apply); actions still inline |
| 560 | `96vw` = 538 wide | the Actions cell stacks its two buttons |
| ≤ 520 | the table family's 520 rule applies (`edit-window.md` §9.3): 520 × 100vh, radius 0; the hint hides | word 32 % ≈ 165 px; contexts wrap to several lines; chips wrap; the custom field shrinks to the column (min 140 px) |

Touch note: the shared box's `touch-action: none` (`style.css:2685`) leaves the scroller
keyboard/wheel/scrollbar only, the shared frame's known gap (`dialogs.md` E8 not applied); P5
tracks it.

---

## 10. Tokens and CSS target

No new tokens. The window reuses the shared edit-window token block and the `.table-editor-modal`
box metrics; its own rules are scoped under `.spelling-review-modal`.

| Rule | Selector | Value |
|---|---|---|
| Shell block | `#spelling-review-overlay` added to the shared selector list | `style.css:11820-11823` — no value changes |
| Box | `.spelling-review-modal` | the `.table-editor-modal` metrics (`style.css:5812-5817`), like `.list-editor-modal` / `.layout-editor-modal` |
| Body | `.spelling-review-body` | `display: flex; flex-direction: column; padding: 0; min-height: 0; flex: 1 1 auto; overflow: hidden;` |
| Notice strip | `.spelling-review-notice` | `--bg-elev` face, `1px solid var(--border)` bottom, padding `var(--space-2) var(--space-3)`, gap `var(--space-2)`, `--warn` 16-grid glyph; line 1 `--text-ui` `--text-primary`, line 2 `--text-sm` `--text-muted`; `[hidden] { display: none }` (the list editor's `.le-notice-strip` shape, `style.css:7799-7819`) |
| Scroller | `.spelling-review-scroll` | `flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 0 18px 18px;` |
| Table | `.spelling-review-table` | `width: 100%; border-collapse: collapse; table-layout: fixed;` |
| Head | `.spelling-review-table thead th` | `position: sticky; top: 0; z-index: 1; background: var(--surface-panel); padding: 8px 8px 8px 0; border-bottom: 1px solid var(--border); text-align: left; font-size: var(--text-xs); font-weight: 600; letter-spacing: var(--tracking-label); color: var(--text-muted);` |
| Check column | `.spelling-review-col-check` | `width: 34px;` cell `cursor: pointer` |
| Word column | `.spelling-review-word-cell` (`th` and `td`) | `width: 32%; min-width: 160px;` |
| Actions column | `.spelling-review-actions-cell` (`th` and `td`) | `width: 196px; white-space: nowrap;` (a fixed layout column ignores a `1%` hint and the nowrap buttons would overlap the candidates column); the inner `.spelling-review-act` flex gap `--space-1`; at `max-width: 560px` the cell `width: 112px` and `.spelling-review-act` column, align start, `white-space: normal` |
| Candidates column | `.spelling-review-candidates-cell` (`th` and `td`) + inner `.spelling-review-replace` + `.spelling-review-candidates` | cell `min-width: 0`; `.spelling-review-replace { display: flex; flex-direction: column; gap: var(--space-2); }`; the chips row `display: flex; flex-wrap: wrap; gap: var(--space-1);` |
| Context block | `.spelling-review-contexts` | `display: flex; flex-direction: column; gap: 2px; margin-top: var(--space-2);` |
| Context snippet | `.spelling-review-context` | `font-size: var(--text-sm); line-height: 1.5; color: var(--text-muted); overflow-wrap: anywhere;` |
| Marked word | `.spelling-review-context-hit` | `mark`: `background: var(--accent-soft); color: var(--accent); border-radius: 2px; padding: 0 1px;` |
| More count | `.spelling-review-context-more` | `font-size: var(--text-sm); color: var(--text-muted);` |
| Custom field | `.spelling-review-custom` | `width: min(320px, 100%); min-width: 140px; height: var(--control-h-md); padding: 0 var(--space-2); border: 1px solid var(--border-strong); border-radius: var(--radius-sm); background: var(--surface-raised); color: var(--text-primary); font-family: inherit; font-size: var(--text-ui);` placeholder `--text-muted`; `:focus { border-color: var(--accent); }` (the table's focus ring rule adds the inset ring); `:disabled { opacity: var(--opacity-disabled); cursor: default; }` |
| Row | `.spelling-review-row td` | `padding: 8px 8px 8px 0; vertical-align: top; border-bottom: 1px solid var(--border);` last row none |
| Word | `.spelling-review-word` | `display: block; font-size: var(--text-body); font-weight: 600; line-height: var(--lh-snug); overflow-wrap: anywhere;` |
| Count | `.spelling-review-count` | `display: block; margin-top: 2px; font-size: var(--text-sm); color: var(--text-muted);` |
| Checkbox | `.spelling-review-check` | `width: 16px; height: 16px; margin: 3px 0 0; accent-color: var(--accent);` |
| Row action | `.spelling-review-rowbtn` | ghost button, `height: var(--control-h-md); padding: 0 var(--space-2); border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--text-muted); font-size: var(--text-ui);` hover `background: var(--accent-soft); color: var(--text-primary);` |
| Chip | `.spelling-review-chip` | chip: `height: var(--control-h-md); padding: 0 var(--space-3); border: 1px solid var(--border-strong); border-radius: var(--radius-pill); background: var(--surface-raised); color: var(--text-primary); font-size: var(--text-ui);` hover `--accent-soft` face, `--accent` border; `.is-chosen` / `[aria-pressed="true"]` → `--accent-soft` face, `--accent` border, `--accent` text |
| No suggestions | `.spelling-review-none` | `font-size: var(--text-sm); color: var(--text-muted);` |
| Empty | `.spelling-review-empty` | `margin: 0; padding: 28px 0; text-align: center; font-size: var(--text-sm); color: var(--text-muted);` |
| Hint | `.spelling-review-footer > .te-hint` | the macro's `.te-hint` with the table's values under this modal (`edit-window.md` §4.3; hidden at ≤520) |
| Ring | inside the table | `:focus-visible { outline: var(--focus-ring); outline-offset: var(--focus-offset-inset); }` — the shipped rule for a clipped scroller (`guidelines.md` §2) |

The header, bar, history pair, footer, status, Cancel, Apply, drag, resize, maximize and geometry
are the shipped edit-window rules; this window declares none of them.

---

## 11. Exceptions applied

| # | Surface | Old | New | Delta | Why |
|---|---|---|---|---|---|
| E1 | Shared shell token selector | lists the shipped overlay ids only (`style.css:12050-12055`) | adds `#spelling-review-overlay` | none — same values | the list editor's prerequisite #1: without it the header, bar and footer read undefined sizes |
| E2 | `.te-hint` | scoped to the table (`style.css:7006-7010`) | `.spelling-review-footer > .te-hint` repeats the same values under this modal | none | the list editor's precedent (`list-editor.md` §7.4) |

Nothing else is an exception: the box, the rows, the controls, the focus ring and the ghost/chip
styles are the shipped values. No shipped surface changes a pixel except the Spelling block
gaining one item (`spellcheck.md` §2.1) and the underline no longer painting inside
`style`/`script`/`template`/`noscript`.

---

## 12. Proposals, not applied

| # | Proposal | Why it waits |
|---|---|---|
| P1 | A keyboard chord for the review window (e.g. `Mod+Shift+.`) | the user asked for the menu entry only; a chord joins the hybrid shortcut table and the Settings reference rows |
| P2 | `Apply and close` vs `Apply` staying open | the template's Apply closes the window (table, list, layout); staying open would need a second action |
| P3 | Sort or group controls (A–Z, by count, by paragraph) | document order is the reading order; a sort tool would join the bar |
| P4 | A `Remove from dictionary` action for a word added by mistake | the Settings Personal words editor is the remove path today |
| P5 | Finger-drag scrolling on touch/pen desktops | needs the shared box's `touch-action` fix (`dialogs.md` E8), not applied anywhere |
| P6 | Clicking a context snippet jumps to that occurrence in the note | the window is modal and the note is inert; jumping would have to close the window or scroll behind it; read-only snippets answer the question the user asked |
| P7 | Applying a replacement to one occurrence only, instead of every occurrence of the spelling | the row is keyed by exact spelling and Apply writes all of its occurrences (`spelling-review.md` D1); a per-occurrence write would need an occurrence index in the staged model and a second action |

---

## 13. Acceptance criteria

| # | Criterion | Test |
|---|---|---|
| AC1 | In desktop hybrid with the dictionary ready and the switch on, every hybrid context menu has `Review spelling…` at the top: on a misspelled word it follows the Spelling block (suggestions → separator → `Add to dictionary`, `Ignore` → separator → `Review spelling…` → separator → `Copy`); on a correct word, whitespace, a table cell or a code block it is the first item (`Review spelling…` → separator → `Copy` → …); `History` and `Save` stay last | T-SPELL-21 |
| AC2 | The item is absent when the dictionary is loading or failed, the switch is off, on the phone, or in preview/source mode | T-SPELL-21 |
| AC3 | Opening renders the shared edit-window frame: 65 px header (`Spelling review`, maximize before `×`, no badge), 57 px bar with the history pair dead and an empty actions slot, the table body, 69 px footer with status, hint `Esc cancels`, `Cancel`, `Apply`; geometry saves under `spelling-review-overlay` | T-SPELL-22 |
| AC4 | The table has `<th scope="col">` headers Check, Word, Actions, Candidates; one row per unique misspelled spelling in document order, its count of replaceable occurrences, up to 5 candidate chips and a custom replacement field; `Teh` and `teh` are two rows; two wikilink hits plus one prose hit shows `1×` | T-SPELL-20, T-SPELL-22, T-SPELL-27 |
| AC5 | A row with no candidate shows `No suggestions`, keeps both row actions and the custom field, and its checkbox is disabled and skipped by the head checkbox until custom text is typed | T-SPELL-22 |
| AC6 | Initial focus is the first row's checkbox (its first candidate chip or action when the box is disabled; `Cancel` on an empty table); every checkbox is named `Select <word>`, every chip `Replace <word> with <candidate>`, the custom field `Replace <word> with a custom spelling`, every row action includes its word; the count is read as `N occurrences` | T-SPELL-22 |
| AC7 | A candidate click picks it (`aria-pressed="true"`), clears the row's custom text and checks the row; a checkbox toggles the row; the head checkbox is unchecked / indeterminate / checked and toggles every fixable row; **nothing is written to the note** until Apply; in-window Undo/Redo restore the checked set, choices and custom texts; `Ctrl+Z` inside the window never touches the note | T-SPELL-23 |
| AC8 | `Apply` writes every checked row's replacement — its trimmed custom text when present, else its chosen candidate (default first) — to every replaceable occurrence of that spelling, marks the tab dirty, clears its underline, closes the window and is exactly **one** note undo step; `Ctrl+Z` after close reverts the whole Apply | T-SPELL-24 |
| AC9 | `Apply` with nothing checked, or with no live hit, closes with no write, no dirty mark, no note undo step and no POST | T-SPELL-25 |
| AC10 | `Add to dictionary` writes `spellcheckWords`, persists across reload, removes the row at once, resets the window history, and reports the cap drop at 1,000; `Ignore` removes the row for the session and the word returns next session; neither writes the note | T-SPELL-26 |
| AC11 | A misspelling that appears only inside a resolved wikilink, an unresolved `[[…]]`, or raw HTML (`style`, `script`) is not listed, the prose menu shows no Spelling block on it, and its text is never rewritten | T-SPELL-28 |
| AC12 | `hybrid:rerendered`, `hybrid:exited`, a failed dictionary state and a remote switch-off enter the stale state: notice strip, read-only table (custom fields disabled too), dead history, status `This note changed outside the window. Nothing was applied.`, Apply visible and disabled, focus on Cancel; nothing is written; a `config:changed` rescan keeps checks, choices and custom texts for surviving rows and preserves focus | T-SPELL-29, T-SPELL-30 |
| AC13 | `Cancel`, `×`, `Esc` and backdrop close with no write and restore the caret and focus to `#viewer-content` while hybrid is active; after `hybrid:exited` they leave focus alone; an empty table's Apply closes as a no-op | T-SPELL-25, T-SPELL-29 |
| AC14 | Status copy follows §4.2: counts at rest, `· N checked` when any row is checked, the Add/Ignore messages, the stale sentence, the restore-failed sentence; the footer status is a polite live region and is never colour alone | T-SPELL-22, T-SPELL-29 |
| AC15 | The footer wraps at 720, the Actions cell stacks below 560, the hint hides at ≤520, and the table family's 520 box rule applies, as the other edit windows do | browser visual assertion, T-SPELL-22 |
| AC16 | Both the overlay's markup and its CSS follow the template: built from `templates/_edit_window.html` with prefix `spelling-review`, `#spelling-review-overlay` in the shared shell token block, `.spelling-review-modal` reusing the table box metrics, no chrome of the window reaching the note | T-SPELL-22 + inspection |
| AC17 | Every row shows context: the first three replaceable occurrences in document order as block-scoped, whitespace-collapsed prose snippets with the word in a `<mark>`-styled span and `…` where clipped; code blocks and rendered plugins are never quoted; a row with more than three occurrences ends with `+N more` (visually hidden `N more occurrence(s) not shown`); the snippets are plain text, never parsed HTML | T-SPELL-20, T-SPELL-22 |
| AC18 | The custom field replaces the candidate: typing non-empty text checks the row and clears every chip's pressed state; a no-candidate row becomes fixable (checkbox enabled and checked); whitespace-only text keeps a no-candidate row unfixable; a checkbox toggle never writes custom text; clicking a chip empties the field and picks the chip (even the already-chosen chip after custom text, which is one undo step); clearing the field falls back to the chosen candidate and unchecks and disables a no-candidate row; Apply writes the trimmed custom text (multi-word text included) to every replaceable occurrence, a custom text equal to the spelling (apostrophe-folded) is skipped (no write), and `Enter` in the field never applies | T-SPELL-23, T-SPELL-24 |
| AC19 | A typing burst in a custom field is one coalesced undo step and moving to another field starts a new step; `Ctrl+Z` inside the field undoes the window's last staged change and restores the field's text with focus on it; composing input waits for `compositionend` and `Esc`/`Ctrl+Z` during composition leave the window and its history alone; the field is disabled while stale; Add/Ignore drops the row's custom text with the row and keeps other rows' custom texts | T-SPELL-23, T-SPELL-29 |

---

## 14. What not to build

- No review window in preview or source mode, and none on the phone.
- No edit-bar button and no keyboard shortcut (P1).
- No live-write model: nothing reaches the note until Apply (D2).
- No per-row Apply button and no second action: one Apply, one Cancel (P2).
- No sort, group, filter or search control (P3).
- No `Remove from dictionary` (P4).
- No confirmation dialog, spinner, animation or toast: the status line is the feedback and Apply
  is synchronous.
- No change to the underline, the Spelling block, the Settings Spelling group, the edit bar, or
  the menu around the new item.
- No new config key, no server route, no new vendored asset.
- No jump-to-occurrence from a context snippet (P6) and no single-occurrence apply (P7).
- No dictionary check, autocomplete, inline suggestion list or multi-line editor on the custom
  replacement field; no second Apply button per row.
