# Feature: Spelling corrections in the hybrid page menu

Status: Shipped, including the review window (F8) and its row context and custom
replacement field. The mechanism is
[`../../architecture/spellcheck.md`](../../architecture/spellcheck.md); the review
window's mechanism is
[`../../architecture/spelling-review.md`](../../architecture/spelling-review.md); the
visual specs are [`../../ui/spellcheck.md`](../../ui/spellcheck.md) and
[`../../ui/spelling-review.md`](../../ui/spelling-review.md).

## 1. One-line definition

While editing a note in hybrid (WYSIWYG) mode on desktop, right-clicking plain
prose opens the app's own menu, and that menu offers spelling corrections the app
computes from a bundled en_US dictionary.

## 2. Why

Hybrid mode lost its right-click formatting menu on prose because the browser's
native menu was the only route to the browser's spelling suggestions
(`hybrid.js:10355`, `hybrid.js:10403-10411`, commit `93b9f90`). No Web API exposes
those suggestions (`research/spellcheck-context-menu.md` Q1): to have both, the app
must own the dictionary. This feature buys the formatting menu back where the user
types, and pays for it with one dictionary, one underline and one switch.

## 3. Users and goals

| Goal | Success looks like |
|---|---|
| Fix a typo where I see it | right-click the word, one click on the correction, the word is fixed and saved by autosave |
| Keep my formatting tools while editing prose | right-click anywhere in prose shows Copy, Inline, Heading, List, Insert, History, Save as before |
| Stop marking words that are correct to me | "Add to dictionary" on the word; the mark disappears at once and does not return |
| Not have two spellcheckers argue | one mark, one verdict, one "Add to dictionary" |
| Reach the browser's own menu when I want it | `Shift`+right-click keeps it |
| Fix every typo in the note in one pass | `Review spelling…` (top of every hybrid right-click menu) opens a table of every unique misspelled word with its candidates; pick a candidate per row, check rows, and Apply writes them all in one undo step |
| Judge a word from the sentence it sits in | each review row shows up to three context snippets from the note with the word marked, so the correction is chosen from the prose, not the bare spelling |
| Override a wrong or missing suggestion | each review row has a custom replacement field; typing in it becomes the row's replacement and makes even a no-suggestion row fixable |
| Add my note's vocabulary from the same list | `Add to dictionary` in the review row, no trip to Settings |

## 4. Scope

Must have:

- the prose right-click on desktop hybrid opens the app menu, with the Spelling
  block when the pointer is on a misspelled word;
- up to five ranked suggestions, "Add to dictionary", "Ignore";
- the misspelling underline while editing;
- a Settings switch, default on;
- a personal-word list that survives a reload and reaches the user's other
  devices through the existing config file, editable in Settings (one word per
  line) and grown by "Add to dictionary";
- technical shapes are not marked: all-caps acronyms, camelCase identifiers,
  hyphen compounds of known parts, possessives of known words, and inflections
  (`-s`, `-es`, `-ed`, `-ing`, `-er`, `-ly`) of any known word;
- a word in the software-terms list, or one this note already uses as code, is
  not marked.
- failure degrades to the browser's spellcheck and native menu;
- a `Review spelling…` item at the top of every hybrid context menu (after the Spelling block when it shows, first item otherwise) while the app owns spelling and the dictionary is ready, opening an
  edit window (the table/list editor chrome: header, bar with in-window undo/redo,
  body, footer with status, Cancel, Apply) whose body is a four-column table — check,
  word, actions, candidates — with one row per unique misspelled spelling (exact
  spelling, case-sensitive), its occurrence count, up to five candidate corrections,
  `Add to dictionary` and `Ignore`;
- staged choices: a candidate click picks it and checks the row; a checkbox selects
  the row; the head checkbox selects or clears every row that has a candidate;
  in-window Undo/Redo track those staged changes; nothing reaches the note until
  Apply;
- `Apply` replaces every occurrence of each checked row's chosen candidate in one
  undo step; `Cancel` discards the staged choices and writes nothing;
- `Add to dictionary` and `Ignore` act immediately, outside Apply and the window
  history; a note rebuild, a hybrid exit or a lost spellcheck state makes the window
  stale and read-only;
- the window turns stale and read-only without writing when the note's DOM is replaced
  or spelling stops being active.

Should have: none beyond the above.

Out of scope: languages other than en_US; grammar; spelling in preview or source
mode; spelling on the phone; a UI to edit the personal list; persisted ignore;
multi-word correction.

## 5. Flows

### F1 — fix a word (pointer)

1. The user right-clicks a word carrying the wavy underline.
2. The app menu opens at the pointer with the suggestions above the Clipboard
   group.
3. The user clicks a suggestion. The menu closes, the word is replaced, the caret
   lands after it, the underline disappears, and the tab is dirty; autosave writes
   the file as usual.
4. One `Ctrl`/`Cmd`+`Z` restores the previous word only.

Branches: no suggestions → the block shows a disabled "No spelling suggestions"
plus Add/Ignore; the word is correct → no block at all; the pointer is on `code`,
a fence, a diagram, or whitespace → no block.

### F2 — stop marking a correct word

`Add to dictionary` → the word joins `spellcheckWords`, the mark clears now, the
word stays cleared after reload. `Ignore` clears the mark until hybrid mode is
exited, and the word is marked again next session.

### F3 — escape to the browser menu

`Shift`+right-click on prose does not cancel the event, so Chromium shows its own
menu (link actions, search, its spellcheck if the app's is off). Firefox does not
fire `contextmenu` for that gesture at all, so it shows the native menu by itself.

### F4 — the dictionary cannot load

First hybrid entry after a failed fetch (offline first run, a broken asset): no
underline, no Spelling block, the browser's own menu returns on prose, and the
browser's own spellcheck comes back on. The Settings switch stays on and shows a
one-line note; the next hybrid entry retries.

### F5 — the feature is off

Settings → General → Spelling off: no underline, no Spelling block, and no
spellcheck on the editing surface at all (`spellcheck="false"` stays). The
browser's menu returns on prose, without spelling suggestions.

### F6 — the note changes while the menu is open

The user opens the menu, then switches notes (or an external change rebuilds the
page), then clicks a suggestion. Nothing is written, nothing is marked dirty: the
click is dropped because the word it named is gone.

### F7 — edit the personal words

Settings → General → Spelling → Personal words: the list the user has built is
shown one word per line. They paste twenty words, press Save, and the status says
`Saved 19 words; 1 ignored: foo_bar` (one line was not a word). No reload: an open
note repaints at once, the listed words stop being marked, and `Add to dictionary`
appends to the same list afterwards.

### F8 — review the note's misspellings

1. In hybrid mode the user right-clicks anywhere in the note (on a misspelled or a
   correct word, whitespace, a cell, a code block) and clicks `Review spelling…`, the
   top item of the menu (after the Spelling block's suggestions when the pointer is on
   a misspelled word).
2. A table lists every unique misspelled spelling in document order: a checkbox, the
   word with its count and up to three context snippets from the note (the word
   marked), `Add to dictionary` and `Ignore`, up to five candidate chips, and a
   custom replacement field. A row with no candidate says `No suggestions`, keeps
   both actions and the field, and its checkbox is disabled until custom text is
   typed.
3. The user clicks a candidate chip: it becomes the row's chosen candidate
   (`aria-pressed="true"`, clearing any custom text) and the row is checked. Or the
   user types in the row's custom replacement field: the trimmed text becomes the
   row's replacement and the row is checked; clearing the field falls back to the
   chosen candidate. The user may check or clear rows by their checkboxes, or the
   head checkbox to check or clear every fixable row. Nothing is written to the note
   yet; in-window Undo/Redo (`Ctrl`/`Cmd`+`Z`) step through these staged changes
   only.
4. The user clicks `Apply`: every occurrence of each checked row's replacement — its
   trimmed custom text when present, else its chosen candidate (default: its first) —
   is replaced (a replacement identical to the spelling is skipped), the underline
   clears, the window closes, and the whole batch is one `Ctrl`/`Cmd`+`Z` on the note
   afterwards.
5. Or the user clicks `Add to dictionary` (the row disappears at once, the word
   persists across reloads) or `Ignore` (the row disappears for this session); both act
   immediately and are not part of Apply. `Cancel`, `Esc`, `×` and the backdrop close
   without writing and return the caret to the note.

Branches: the note has no misspellings → the window opens on `No misspellings found.`
and Apply closes as a no-op; Apply with nothing checked or no live hit closes without
writing; the note is rebuilt or the switch turns off while the window is open → the
window turns stale (notice strip, read-only table, Apply disabled, focus on Cancel);
the dictionary is loading or failed, or the switch is off → the menu has no
`Review spelling…` item; a row's word is only inside a wikilink or raw HTML → not
listed.

## 6. Edge cases

| Case | Behaviour |
|---|---|
| Word split by inline markup (`un**believ**able`) | not checked, not offered; one text node is required |
| `I2C`, `0x20`, `foo_bar`, `/usr/bin`, a URL inside prose | refused by the token rule; no mark, no suggestions |
| `mother-in-law`, `don’t` | checked as one word; the dictionary maps the curly apostrophe |
| All-caps and capitalized forms | checked as written; the dictionary accepts capitalization variants |
| Link text, table cell text | checked (they are prose in the Markdown) |
| Text inside `code`, a fence, a diagram, the fence language chip | never checked |
| Word at the very start or end of a text node | checked; the word must still lie wholly inside the node |
| Acronym in caps (`SCPI`, `README`) | accepted; an all-caps typo (`TEH`) is accepted too — the cost of not flagging acronyms |
| camelCase / PascalCase identifier in prose (`getElementById`, `KaTeX`) | accepted |
| Hyphen compound (`re-entrant`, `box-shadow`, `html-live`) | accepted when every part is a known word; `html-live` passes once `html` is in the personal list |
| Possessive of a known word (`MOSFET’s`, `Zephyr's`) | accepted; the `’s` is not part of the check |
| Personal-word line with a digit or `_` (`foo_bar`) | rejected by the editor and named in the status, never stored |
| Duplicate lines pasted | deduped silently; the count in the status reflects the stored list |
| More than 1,000 lines pasted | the newest 1,000 are kept; the status says how many dropped |
| A remote device saves words while Settings is open with unsaved edits | the textarea is not overwritten; the note repaints |
| Empty textarea + Save | clears the list: `Saved 0 words (the list is empty).` |
| Suggestion equals the word with different case | offered; choosing it writes the dictionary's form |
| Two notes open, one misspelled word in each | per-session ignore only in the active session; the dictionary is per page |
| A 1,001st personal word | the oldest entry drops (cap 1,000) |
| Config POST fails | the word still applies for this page; the next successful save carries it |
| Browser without the CSS highlight API | feature treated as failed: browser spellcheck and native menu, note in Settings |
| `Teh` and `teh` in the same note | two review rows, each with its own casing's suggestions; fixing one leaves the other |
| A misspelling only inside a wikilink target (resolved or unresolved `[[…]]`) or raw HTML (`style`, `script`, `template`, `noscript`) | not listed in the review window and no Spelling block on right-click; still underlined; its text is never rewritten |
| A row with no suggestion | `No suggestions`, both actions and the custom field; its checkbox is disabled and the head checkbox never counts it until custom text is typed; then it is fixable and Apply writes that text |
| Several rows checked, then a rescan (a config change, another row's Add/Ignore) | a config change keeps the checked rows, choices and custom texts that still exist; Add/Ignore keeps other rows' custom texts and resets the window history; the head checkbox is indeterminate until every fixable row is checked |
| A checked row wants a candidate other than the first | the user clicks that chip: it becomes the row's chosen candidate, clears the row's custom text, and Apply writes it |
| A typed replacement equals the row's spelling (apostrophe-folded) | skipped; Apply writes nothing for that row |
| The head checkbox is clicked while some rows are checked | every fixable row becomes checked (not cleared) |
| Apply with nothing checked, or with no live hit | closes, writes nothing, no dirty mark, no note undo step |
| Another window or the note rebuilds the note while the window is open | stale: notice strip, read-only table, dead history, Apply disabled, focus on Cancel |
| The note's DOM is rebuilt while the review window is open (external change, AI patch, conflict rebuild) | the window turns stale (notice strip, read-only table, Apply disabled, focus Cancel) and writes nothing |
| The spellcheck switch goes off, or the dictionary leaves `ready`, while the window is open | the window turns stale and writes nothing |
| `Add to dictionary` at the 1,000-word cap | oldest word dropped; the status line says so |
| Word removed from the personal list on another device while the window is open | a remote `config:changed` rescans; the word reappears as a row |
| A fix finds the word already gone | nothing written; the status says so; the list rescans |
| Word up to 64 characters long | wraps inside its row |

## 7. Acceptance criteria

Each is observable from the UI or a test; the trace is in
[`../../architecture/spellcheck.md`](../../architecture/spellcheck.md) §10.

| # | Criterion | T |
|---|---|---|
| AC1 | In desktop hybrid, a right-click on plain prose opens `#nb-menu` and cancels the native menu. | T-SPELL-10 |
| AC2 | In desktop hybrid, a right-click on a word the dictionary does not know shows up to five suggestions above the first separator. | T-SPELL-04 |
| AC3 | Choosing a suggestion replaces exactly that word and nothing else, and the file on disk is correct after autosave. | T-SPELL-06 |
| AC4 | The correction is one undo step; a `Ctrl`/`Cmd`+`Z` immediately after restores the previous word and keeps the earlier typing. | T-SPELL-06 |
| AC5 | A misspelled word is underlined while editing; a correct word, a word inside `code`, and a word inside a fence are not. | T-SPELL-08 |
| AC6 | "Add to dictionary" clears the mark immediately and the word stays clear after a page reload. | T-SPELL-06 |
| AC7 | "Ignore" clears the mark for this session and the word is marked again after re-entering hybrid. | T-SPELL-06 |
| AC8 | With the switch off: no underline, no Spelling block, `spellcheck="false"` still on the editing surface, and the browser's menu (without suggestions) on prose. | T-SPELL-09 |
| AC9 | A failed dictionary load removes `spellcheck="false"`, so the browser's spellcheck is on and the browser's menu returns on prose, with no Spelling block. | T-SPELL-09 |
| AC10 | `Shift`+pointer right-click on prose leaves the event un-cancelled, so the browser's menu shows (Chromium) or the browser shows it without the event (Firefox). | T-SPELL-10 |
| AC11 | The phone's long-press on prose still shows the browser's menu, and the `spellcheck` attribute is never set to false there. | T-SPELL-11 |
| AC12 | A suggestion picked after the note changed is a no-op: nothing written, nothing marked dirty. | T-SPELL-07 |
| AC13 | Right-clicking prose with a correct word under the pointer shows no Spelling block (no suggestions, no `Add to dictionary` / `Ignore`): the menu opens `Review spelling…`, separator, `Copy`, then the rest unchanged. | T-SPELL-04 |
| AC14 | No HTTP endpoint and no server file changed: the two keys round-trip through `GET/POST /api/config`. | existing backend config tests + inspection |
| AC15 | Typing immediately after `Add to dictionary` or `Ignore` lands in the note (focus and caret returned). | T-SPELL-15 |
| AC16 | `Shift`+`F10` on a misspelled prose word opens the menu with the block and focuses the first suggestion. | T-SPELL-14 |
| AC17 | The Settings switch writes `spellcheck`, and a change made in another tab (a remote `config:changed`) applies to an open hybrid session without a reload. | T-SPELL-16 |
| AC18 | The Personal words editor saves a pasted list normalised, names the rejected lines in its status, and an open note stops marking those words without a reload. | T-SPELL-17 |
| AC19 | An all-caps acronym, a camelCase identifier, a hyphen compound of known parts, and a possessive of a known word are not marked; `recieve` in the same paragraph still is. | T-SPELL-18 |
| AC20 | `Review spelling…` shows at the top of every hybrid context menu while the app owns spelling and the dictionary is ready: last item of the Spelling block on a misspelled word (after `Ignore`, then its separator before `Copy`), the first item on any other target (`Review spelling…`, separator, `Copy`); no other item changes and `History` / `Save` stay last; it is absent while loading or failed, with the switch off, on the phone, and in preview or source mode. | T-SPELL-21 |
| AC21 | The review window is an edit window (header, bar with undo/redo, body, footer with status, hint, Cancel, Apply) whose body is a four-column table (check, word, actions, candidates) with one row per unique misspelled spelling in document order, its count, up to three context snippets from the note with the word marked and `+N more`, up to five candidate chips, and a custom replacement field; `Teh` and `teh` are two rows; a row with no candidate shows `No suggestions`, keeps both row actions, and has a disabled checkbox until custom text is typed. | T-SPELL-20, T-SPELL-22, T-SPELL-26, T-SPELL-31 |
| AC22 | A candidate click picks it for the row, clears the row's custom text and checks the row; custom text checks the row and makes a no-candidate row fixable; checkboxes toggle the set; the head checkbox is unchecked / indeterminate / checked and toggles every fixable row; nothing reaches the note until Apply; in-window Undo/Redo restore the staged set, choices and custom texts and `Ctrl`/`Cmd`+`Z` inside the window never touches the note. | T-SPELL-23 |
| AC23 | `Apply` replaces every occurrence of each checked row's replacement — its trimmed custom text when present, else its chosen candidate (default first) — in one note undo step, skips a replacement identical to the spelling (apostrophe-folded), leaves unchecked and unfixable rows untouched, marks the tab dirty, clears the underline and closes the window; one `Ctrl`/`Cmd`+`Z` afterwards reverts the whole Apply. An Apply with nothing checked or no live hit closes writing nothing. | T-SPELL-24, T-SPELL-25 |
| AC24 | `Add to dictionary` removes the row and the word persists across reload; `Ignore` removes the row for the session and the word returns next session; the cap drop is reported at 1,000 words. | T-SPELL-25 |
| AC25 | A misspelling only inside a wikilink (resolved or unresolved `[[…]]`) or raw HTML is not listed, and its text is never rewritten; a note rebuild, a hybrid exit, a failed dictionary state or a switch-off turns the window stale (notice, read-only table with custom fields disabled, dead history, Apply disabled, focus on Cancel) and writes nothing; Cancel restores the caret only while hybrid is active. | T-SPELL-28, T-SPELL-29 |
| AC26 | `Add to dictionary` and `Ignore` act immediately, outside Apply and the window history, and reset the history while keeping other rows' custom texts; a remote `config:changed` rescans an open window, keeps the checks, choices and custom texts for surviving rows, and keeps focus inside it. | T-SPELL-26, T-SPELL-30 |

## 8. What must not regress

- The hybrid formatting menu (Copy, Paste, Inline, Heading, List, Insert, History,
  Save, table, diagram items) is unchanged for every target apart from the new
  `Review spelling…` top item (and its separator).
- The write-back contract: a save that changes nothing writes nothing
  (`hybrid-editing.md` §6.2); a correction writes the corrected Markdown and
  nothing else.
- The debug pane shows the corrected source after a fix.
- Preview mode, source mode, the phone shell, the sidebar, and tab menus are
  untouched.
