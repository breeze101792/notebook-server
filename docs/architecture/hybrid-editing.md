# Hybrid editing behavior specification

Status: implemented behavior spec. The 2026-11-15 write-back addendum
(Q20–Q24, defects V1–V7) is implemented at this revision. Open questions are
tracked inline with the ⛔/✳ marks. Owner: `product-designer`.
Applies to: `static/js/hybrid.js`, `templates/index.html`, `tests/dom/test_dom.js`,
`tests/browser/test_hybrid_browser.js`.

This document is the authoritative catalog of what hybrid (WYSIWYG) editing must do
for every Markdown construct at every caret position, under every edit operation.
It is written to be read *before* the code is changed, so behavior is decided once
here instead of case-by-case in `hybrid.js`.

## Overview

Hybrid mode makes `#viewer-content` `contentEditable` (`enter()` at
`hybrid.js` sets the attribute at `hybrid.js`), the user edits the
rendered DOM, and the DOM is converted back to Markdown on save. The renderer
pipeline and the block registry are described in
[markdown.md](markdown.md); this document owns the editing behavior and the
write-back contract.

## The goal

> **Hybrid mode should let the owner edit a Markdown note the way they edit a
> document in Microsoft Word.** The words come first; formatting is applied to
> them and rendered in place. The owner should not have to think in Markdown
> while editing — but the file on disk must stay readable, hand-editable
> Markdown.

That goal decides every open question in this document. Four consequences:

**G1 — Word-like editing.** Editing in hybrid feels like a word processor: put the
caret anywhere, type, select, format, cut, paste, undo. Block markers (`#`, `-`,
`>`) are rendered, not typed. The rendered view is the editing surface.

**G2 — Rich blocks keep a rendered view and a source editor.** A special fenced
block (`mermaid`, `wavedrom`, `math`, `dot`, `html-live`) renders its result in
place. The owner edits it the same way they edit a code block: entering the block
switches to a source-editing mode for that block (already the click-to-edit
behavior), then leaving it re-renders. The block is atomic while not being edited.

**G3 — Tables have their own editing tool.** A table is edited with table-specific
controls (add/remove row and column, move a row or a column, header toggle), not by
typing pipe characters. The rendered table is the editing surface; the tool writes
GFM. Structure editing (rows/columns, alignment, sort, transpose, delete table)
lives in the "Edit table" modal — see [table-editor.md](table-editor.md). Hybrid
mode itself carries one affordance: a **left-gutter "Edit table" button**, which
is also the context menu's single `Edit table…` item. No grips, no row/column
menu items: the rendered table is the editing surface for cell text only.

**G4 — The file stays clean Markdown.** The rendered DOM is an editing
convenience only; it must never leak presentation HTML into the saved file. No
`<br>`, `<div>`, `<span>`, `<table>`, or any other tag may be written that was
not already in the owner's source (see the decision below). A reader opening the
`.md` in a text editor must see ordinary Markdown.

### The line-break rule

> **In hybrid mode, one `Enter` adds one line break — never several. The editor
> must not invent extra blank lines the owner did not type.**

The rule is about the editor's behavior while editing, not about the shape of the
Markdown file. Blank lines between blocks are ordinary Markdown and stay; what is
forbidden is a single `Enter` producing more newlines than the owner asked for, or
a `<br>` tag leaking into the file (goal G4).

What "one `Enter`, one break" means in hybrid:

- The owner presses `Enter` once. The caret goes to a new line. The result is one
  line break — not two, not four.
- The owner does not press `Enter`, and no new blank line appears. No idle
  action, click, focus change, or save may add or double a break.
- A `<br>` stays inside the editing DOM; `domToMarkdown` converts it to Markdown
  before the write (verified: an in-block `<br>` becomes a Markdown break, never a
  literal tag). Inside a table cell GFM has no row-internal line break, so the tag
  is rendered as literal text instead of a line break: the row stays valid and the
  tag is not interpreted.

Verified today: **hybrid currently violates this.** Real Chromium, this revision:

| Action | Today | Should be |
|---|---|---|
| `Enter` at the end of a paragraph | `alpha beta\n\n` (two newlines) | one break |
| `Enter` mid-paragraph | `alpha\n\n beta\n\n` (four newlines, block split) | one break |
| `Enter` on a list item | `-   item\n-   \n    \n` (trailing blanks) | one break |
| `Shift+Enter` | a new block below the current one | decided: keep the next-line-out behaviour (Q15) |

These are the real "flaky" the owner reports: lines growing blank separators from a
single keypress. They are Q18 in §6.

For the record, no `<br>` is interpreted from these paths. The vendored Turndown
converts an in-block `<br>` to a Markdown break; the file never gains a literal tag
from an `Enter`. Inside a table cell, where a Markdown break would split the row,
the tag is shown as literal text (see `table-br` below).

Verified in real Chromium: the owner's example `## Commands\n###\n### `   `\n`
survives enter+exit byte-identically, and editing the `## Commands` line keeps both
`###` lines intact. So *preservation* already works; the gap is only in what an
`Enter` *creates*.

**Not in scope of this rule (correction).** An earlier draft of this document
misread the rule as "the file must have no blank line between blocks" and proposed
flipping the renderer to `breaks:true` (Q17). That was wrong: the owner's rule is
about hybrid's edit behavior, not the file format or the renderer. Blank lines
between Markdown blocks are normal and stay; `breaks` is left at its current
setting. Q17 is withdrawn.

## Decisions taken

These are settled by the owner and override any conflicting recommendation below.

| # | Decision | Consequence |
|---|----------|-------------|
| Q1 | **Structural edits preserve untouched blocks.** Enter, Shift+Enter, Backspace/Delete, list outdent, and rule delete no longer canonicalize the rest of the file. | ✅ Implemented: `structuralSplice` (`hybrid.js`) matches the DOM against the baseline by content hash from both ends and re-serializes only the changed middle. Verified in Chromium: `Enter` in `first\n\n* star a\n* star b\n\nTitle\n=====\n\n    indented\n` keeps all three untouched forms byte-for-byte (before the fix it produced `-   star`, `# Title`, and even `` ```undefined ``). |
| G4 | **No presentation HTML in the file.** Raw DOM artifacts (`<br>`, `<div>`, caret line boxes, `<table>` built during editing) must be converted to Markdown before the write. Only HTML the owner already had may survive (Q10). | Confirms invariant I4; every new line-insert / paste / table path is checked against it. |
| G4b | **One `Enter` adds one line break (Q16).** In hybrid, a single `Enter` must not produce several newlines. No idle action adds a break; no `<br>` reaches the file. Blank lines already in the Markdown stay. | Invariant I9, criterion AC7. The bugs it exposes are Q18. |
| G2b | **Special fenced blocks: render in place, edit as source.** Entering a plugin block switches that block to a source editor; leaving it re-renders. The block is atomic while not edited. | Confirms the existing click-to-edit model (`editPluginSource` `hybrid.js`) as the spec, not an ad-hoc feature. |
| G3b | **Tables edit through the table tool, not by typing pipes.** Row/column add, remove, move, and header toggle are the editing surface. | Confirms `table-edit.js` / the existing table controls as the spec; the rendered table is the surface. |
| Q5 | **Add the missing live input rules** for `_italic_`, `+ ` bullets, `1) ` ordered lists, and `[[wikilinks]]`. Note: these rules did **not** exist in the code before this change (the pre-change `INPUT_RULES`/`INLINE_RULES` had only `#`, `-`/`*`, `\d+.`, `>`, `[ ]`). | ✅ Implemented. `_italic_`/`[[ ]]` in `INLINE_RULES` (`hybrid.js`), `+ `/`1) ` in `INPUT_RULES` (`hybrid.js`); `NB.viewer.resolveWikilink` exported so the rule matches render. Verified in Chromium and jsdom. |
| Q9 | **Paste parses Markdown into blocks.** Plain-text insert stays available via the menu's "Paste without formatting"; rich HTML is stripped to text. | `doPaste` gains a Markdown-parse path; verify in the Chromium harness. |
| Q10 | **Raw HTML is editable in place** (not made read-only). | The `html` token must be aligned by the splice so an edit does not force whole-file fallback. **Open fork:** what an *edited* raw HTML block writes back is undecided — preserve the user's tags, or unwrap to text (§6 Q10). |
| Q16 | **One `Enter`, one break, in hybrid mode.** The rule is about the editor's behavior, not the file format. A single `Enter` must not add several newlines. | Invariant I9, criterion AC7. |
| Q18 | **Fix the extra-break defects found in real Chromium.** An empty list item marked with a `<br>` saved as junk (`-     \n    \n`) instead of a bare marker. | ✅ Implemented: `markEmptyListItems` (`hybrid.js`) strips the line box before the sentinel; `ensureListMarker` also drops a textless item's browser `<br>` when the item is created, so typing cannot preserve it as a trailing soft break. Verified in Chromium and jsdom. |
| Q20 | **A pipe inside a table cell is escaped on write.** GFM splits a row on an unescaped pipe, even inside a code span, so an unescaped cell changes the table's column count on reload. | Escape in the **cell rule's replacement only**, after Turndown has converted the cell. Each pipe is emitted with an **odd backslash run** before it (add one when the run is even), so a bare pipe and a literal backslash-plus-pipe both survive. A raw-HTML sentinel inside a cell gets a cell-specific sentinel so its restored markup (tag text or attribute) is escaped too. Escaping a text node before Turndown does not work: Turndown doubles the backslash. §4.12, AC19. |
| Q21 | **Authored raw HTML survives; editor chrome does not.** An element Markdown cannot express is emitted as HTML when its block is re-serialized. | Provenance is a marker set at render time from the source (`data-hybrid-authored`); a clipboard wrapper or engine span inserted later is unmarked. One `addRule` matches the marked allow-list: inline `kbd`, `mark`, `sup`, `sub`, `span`, `u`, `ins`, `q`, `abbr`, `small`, `var`, `samp`, `cite`; nested block `details`, `summary`, `div`, `section`, `figure`, `figcaption`, `aside`, `dl`, `dt`, `dd`; `img`/`a` with an attribute Markdown cannot express; and a Markdown block carrying an authored id (`data-nb-id`). Added **last** to outrank the built-in and `paragraph` rules; `data-wikilink*` spans and `data-hybrid-raw-html` blocks are excluded. **Inline context emits a no-newline sentinel**; a marked top-level block keeps the `\n\n` form. The markers are not written. **Known gap:** an edited top-level raw block does not mark its nested children (the pass skips descendants of a raw-marked element), so a `<summary>` inside `<details>` or a `<figcaption>` inside `<figure>` is lost on save; matrix rows `details.*` / `figure.*`. §4.14, §5.7, AC20. |
| Q22 | **A raw HTML token with one rendered element is spliced; a multi-element token fails closed.** A raw `<table>` or a `<div>`-wrapped section must not disable the splice. | `htmlTokenElementCount` returns 1 for a token that renders exactly one element (including a `<table>`); `buildAlignment` pairs it like any block. A token that renders zero or several elements returns no count and disables the splice for the whole document, as today: whole-file canonicalization is bad, but silent loss or resurrection is worse. §5.5, AC21. |
| Q23 | **The saved render is checked against the view.** A save must not leave the screen showing a document different from the file. | `verifySavedRender` runs after every write (including autosave) and on every explicit save and exit **even when the write is a no-op**, against `sessionSource`. The re-render runs only when no keystroke landed since the bytes were captured; otherwise reconciliation is deferred. A rebuild resets the undo history. §5.7, AC18. |
| Q24 | **Table parts GFM cannot express are already converted.** Caption, `colgroup`/`col`, and `tfoot` have no GFM form. | Already implemented in `normalizeTablesForGfm`: caption text becomes the paragraph immediately before the table, `tfoot` rows become the last body rows, column widths are dropped. Verify only; no new branch. §4.12, AC18. |
| Q25 | **The prose right-click opens the app menu, and the app owns en_US spelling** (2026-11-20). The native menu is reachable with `Shift`+right-click on desktop; the phone keeps the native menu. The correction is one undo step and goes through the same dirty/autosave path as typing. | Designed, not implemented: [spellcheck.md](spellcheck.md). Invariant I11; the menu policy is [context-menus.md](context-menus.md) §4.5; `onContentChange` gains one `snapshotNow` flag so the fix is not folded into a typing step. |

## Test suite

The spec is enforced by a data-driven contract table in `tests/dom/test_dom.js`
(`HYBRID_CONTRACT_CASES`, 69 cases, consumed by the loop that follows it) plus
native-engine cases in `tests/browser/test_hybrid_browser.js` (Chromium). A
`[defect]` tag on a case names a code defect the test pins; all are now fixed.
The coverage map is a comment at the top of the jsdom section.

Results at this revision: jsdom **5365 ok, 0 failed**; the Chromium hybrid
harness **185 ok, 0 failed**, with all 13 Chromium suites passing. Backend
`unittest` unchanged by this work (no backend file touched).

### Defects found by the suite and fixed

| # | Defect | Fix |
|---|--------|-----|
| C1 | An empty-line insert (Shift+Enter, a bare Enter leaving an empty block) fell back to the whole-DOM serializer, canonicalizing untouched blocks. | `structuralSplice` splices a pure empty-block insert instead of returning null; the inserted empty block contributes no text, so the file stays byte-identical. |
| C2 | Deleting one of two byte-different blocks with equal content (`* a` / `- a`) kept the wrong twin's bytes. | Prefix/suffix matching now uses the element node as a tie-breaker when a change key is ambiguous. |
| M1 | A 32-bit FNV-1a collision (`5ur85a` / `qnef9u`) made a real edit look unchanged, silently writing nothing. | Change detection compares the collision-free canonical string, not a 32-bit digest. |
| M2 | A nested empty blockquote `> >` collapsed to `>`. | `markEmptyBlockquotes` treats a nested quote/list/fence as content; only a bare quote gets the sentinel. |
| M3 | An unresolved `[[NoSuchNote]]` saved as an escaped `\[\[NoSuchNote\]\]`. | The unresolved wikilink carries a raw marker and a serializer rule emits the literal `[[...]]`. |
| escape-# | A leading `#` with no following space (`#no-space`) saved unescaped and re-read as a heading. | `escapeLeadingHashes` escapes a leading `#` run that is not a valid ATX heading, outside fences. |
| new-note-# | The first block trigger typed into a **brand-new empty note** stayed literal: a bare text node under the empty root failed the root-caret guard's `firstChild` test, so `# ` never converted and saved as the escaped `\# `. | `applyBlockRules` refuses only real **block** content (`hasBlockContent` ignores the placeholder `<br>`), so an empty root is wrapped in a `<p>` and the block rules fire; a root `<br>` line box is dropped first. Verified in jsdom and Chromium. |
| Q10 | An untouched raw HTML block (`<div>x</div>`) lost its tags on a clean save. | `html` tokens are aligned by the element count they render, so an untouched raw block keeps its bytes. A raw `<table>` is the exception and still falls back so it converts to GFM. |
| table-br | A `<br>` inside a table cell saved as Turndown's two-space hard break (`"  \n"`), splitting the GFM row; after the next reload the table was corrupted. | The `tablecell` renderer escapes `<br>` in a cell, so it shows as literal text and the row stays one line. If a real `<br>` element reaches the serializer (a contenteditable insert), `normalizeTablesForGfm` flattens it to a space; a cell holding only `<br>`s still serializes as an empty cell. |

### Defects found by the second-round adversarial review and fixed

Each of these has a `[defect]`-tagged case in `HYBRID_CONTRACT_CASES` and was
reproduced through the real `hybrid.js` + vendored marked/Turndown in jsdom.

| # | Defect | Fix |
|---|--------|-----|
| refdef | A note containing a link-reference definition (`[id]: url`) disabled the whole splice: marked's Lexer consumes the definition line into `tokens.links` and omits its raw, so `topLevelBlocks`' reassembly check failed. The next edit then canonicalized the file and **deleted the definition**. | `topLevelBlocks` walks the token stream in order, consumes runs of definition lines at the cursor with marked's own def rule (`defLineRegex`), and requires each raw to start exactly there; any other byte fails closed. The definitions become synthetic `def` blocks carried verbatim (they own no element, so `tokenElementCount` skips them). |
| refdef-adjacent | The first version matched token raws with `indexOf`, so a definition line followed by a paragraph whose text also occurs inside it (`[docs]: url` then `docs`) matched the paragraph inside the definition and rejected a legitimate note. | The cursor walks forward only; a token raw must start where the cursor stands, so an earlier occurrence inside a definition is never mistaken for the token. |
| refdef-straddle | A delete that spanned a definition line dropped it: the `def` token owns no element, so it was in neither the prefix nor the suffix of `structuralSplice`. | Definitions inside the replaced region are re-inserted, anchored to the count of SURVIVING region blocks whose baseline token precedes the definition, so the definition stays beside the block it followed even when other region blocks were deleted. |
| escape-lt / escape-amp | Turndown's escape table has no rule for `<` or `&`, so a paragraph displaying `use <b> for bold` or `write &copy; here` saved as real HTML / a decoded `©` -- injecting HTML and changing the visible text (I4/I6/G4). | `escapeRawHtmlEntities` escapes `<`/`>` inside tag-shaped runs and `&` only where it forms an entity, on non-code parts of every line. Fenced code, inline code spans, link/image destinations, and autolinks are skipped byte-for-byte; a bare `>` (a quote marker) is never touched. |
| escape-fence-width | The escape pass tracked only the fence character, so a fence widened by turndown (because its body contains a backtick run) was closed early and its later lines were escaped, corrupting code. | The fence tracker keeps the whole delimiter (char + length, closing run >= opener), as `escapeLeadingHashes` already did. |
| escape-backtick | The escape scanner tested for a backtick without first honoring a backslash escape, so a literal `` \` `` opened a phantom code span and a following literal tag/entity was copied verbatim and saved as live HTML. | The scanner consumes `\` + the next character as literal text before any delimiter test. |
| escape-link-dest | A link destination is not text, but the escape pass rewrote a URL that contained a tag-shaped run (`?q=<tag>`). | `](...)` destinations and `<scheme:...>` autolinks are copied verbatim. |
| inline-comment | An inline HTML comment (`<!-- keep -->`) is a comment node that Turndown's `process()` ignores, so editing the surrounding paragraph dropped it. | `stashComments` replaces every comment node in the clone with a restorable placeholder before the conversion; `postProcessMarkdown` puts the original `<!-- ... -->` back. |
| task-gap | Marked trims a list's trailing space into a separate gap token (raw `" \n"` for `- [ ] \n`); the splice borrowed only the gap's newlines, doubling the separator into junk (`- [ ]  \n\n \n`) when a sibling task item was edited. | The gap borrow takes the whole gap but drops its leading spaces/tabs, since the list serializer re-emits the marker space; the newline run is kept whole. |
| blankrun-eof | A structural delete at EOF trimmed to one trailing newline, collapsing the user's blank-line run (`a\n\n\n\nb\n` minus `b` became `a\n`, not `a\n\n\n\n`). | The pure-delete-at-EOF branch keeps the prefix bytes (the gap run) exactly and only ensures a non-empty file ends with a newline. |
| eof-newline | A block edited when the file had no trailing newline gained a blank line (`a\n\nb` -> `a\n\nB2\n\n`). | The splice appends no separator after a last block whose raw carried no trailing newline. |
| sentinel-nonce | The comment claiming Turndown strips NUL is false; real note text containing a literal sentinel token (Clipboard paste, plugin edit) would be silently rewritten by the global post-serialization replacements. | Every sentinel carries a per-session random `SENTINEL_NONCE`, so a token cannot exist in any file written before the session. |

### Defects found by adversarial review of the fixes

| # | Defect | Fix |
|---|--------|-----|
| C4 | A text edit was silently reverted when it shared a save with a structural edit (type a word, press Enter, save): the region's unchanged-node path did not compare the content key. | The kept-raw branch now requires `curKeys[i] === blockHashes[kept].key`; an edited node falls through to serialization. Verified in Chromium. |
| fence | `escapeLeadingHashes` did not recognize a fence inside a blockquote, and closed any backtick fence on a shorter delimiter, corrupting `#` inside code. | Track the whole delimiter (char + length), allow a `> ` prefix, and require a closing fence at least as long as the opener. |
| M3b | The M3 fix only covered a live-typed wikilink; one already in the source still saved as `\[\[...\]\]`. | The renderer emits an unresolved wikilink as `<span data-wikilink-raw="1">[[...]]</span>` (`viewer.js`) and the serializer rule (`hybrid.js`) keys off the attribute. |
| Q12 | **An empty heading must accept typed text.** It has zero height in a real browser and the caret was redirected into the next block (typing at `###` produced `Hellobody` inside the paragraph). | ✅ Implemented: `addEmptyLineBoxes` (`hybrid.js`) gives every empty block a marked caret line box at enter/render; the box is stripped on save. Verified in Chromium. |
| Q7 | **An emptied blockquote survives as `>`.** Turndown drops an empty `<blockquote>` outright, unlike an empty heading or list item. | ✅ Implemented: `markEmptyBlockquotes` + `EMPTY_QUOTE_SENTINEL` (`hybrid.js`). Verified in Chromium and jsdom. |

### Defects reported by the owner on 2026-11-15, specified here

Reproduced in real Chromium against the pre-fix revision: enter hybrid, make one
edit in the affected block, save, read the file, re-render it. Each row is a case
where the saved document was not the document on screen. Status: **implemented**;
V1–V6 are pinned by jsdom and Chromium cases, V7 is verified (the conversion is
the existing one).

| # | Defect | Repro (viewed -> saved) | Fix |
|---|--------|--------------------------|-----|
| V1 | A pipe typed or authored inside a table cell is written unescaped, so the row gains a column on reload. | cell shows `x\|y` -> `\| x\|y \| z \|` -> reloads as three columns | Q20: parity-aware pipe escape in the cell rule |
| V2 | Authored inline HTML is unwrapped when its block is re-serialized. | `press <kbd>Ctrl</kbd> and <mark>this</mark>` -> `press Ctrl and this` | Q21: allow-list rule, inline no-newline sentinel |
| V3 | Authored raw HTML nested in a blockquote, list item, heading, or cell is never marked, so it is unwrapped. | `> <details><summary>more</summary>hidden body</details>` -> `> morehidden body` | Q21: the same rule applies in inline context; no descendant marking needed |
| V4 | An edited raw block writes editor chrome into the file. | one keystroke inside `<div>` -> `contenteditable`, `data-hybrid-*`, `hljs-*` spans in the file | Q21: `stripHybridChrome(clone)` before emit |
| V5 | One raw `<table>` anywhere disables the splice, so every save re-serializes and canonicalizes the whole file. | setext heading + `*` bullets + indented code beside `<table>` -> `# Title`, `-   star a`, ```` ``` ```` fence | Q22: a token that renders one element is aligned; a multi-element token still fails closed |
| V6 | Nothing re-renders the surface from the bytes just saved; the screen keeps the pre-save DOM until exit. | Ctrl+S -> screen unchanged, file changed | Q23: check after every write and on explicit save/exit even when nothing is written |
| V7 | A table with a caption, `colgroup`, or `tfoot` silently loses its association/shape on any cell edit. | caption above the table -> caption as the paragraph before it, widths dropped | Already the defined conversion (Q24); verify only, and I10 surfaces the shape change |

The goal **G1–G4** governs every open question: where a recommendation below would
make hybrid less Word-like, less clean in the raw file, or would add HTML, the goal
wins.

Open questions are Q2, Q3, Q8 (cell boundary keys), and Q14.
Their recommendations are recorded but not yet accepted.

---

## 1. Scope, source of truth, invariants

### 1.1 Scope

In scope: hybrid mode only — `#viewer-content` is `contentEditable`, the user edits
rendered elements, and the DOM is converted back to Markdown on save. Preview mode,
the CodeMirror source editor, the AI assistant's `/api/edit` clients, and `export.js`
are out of scope except where they share the write-back contract.

In scope constructs: ATX and setext headings; paragraphs; bullet/ordered/nested/task
lists; blockquotes; fenced and indented code; horizontal rules; GFM tables;
blank-line runs; HTML comments and raw HTML; the six special fenced blocks
(`mermaid`, `wavedrom`, `math`/`katex`, `dot`/`graphviz`, `html-live`) and plain
fences; and the inline constructs (`**bold**`, `*italic*`/`_italic_`,
`~~strike~~`, `` `code` ``, `[link](url)`, `![image](src)`, autolinks,
`[[wikilinks]]`, entities/`&nbsp;`, and literal syntax characters).

### 1.2 Source of truth

Per `PLAN.md`, the `.md` file is the document; the DOM is a view of the region
being edited.

- The on-disk source is held in `sessionSource` (`hybrid.js`).
- On save, `domToMarkdown()` (`hybrid.js`) tries `spliceSave()`
  (`hybrid.js`) first, then falls back to `wholeDomMarkdown()`
  (`hybrid.js`).
- `spliceSave` replaces only blocks whose content hash changed; every untouched
  `block`/`gap`/`raw` segment emits its original bytes (`hybrid.js`).
- The splice fails closed — returning `null` and handing the *whole file* to
  `wholeDomMarkdown` — when there is no live session baseline
  (`hybrid.js`), when the root-level text/comment count changes
  (`hybrid.js`, guard against `rootAuxBaseline`), or when the source did
  not lex exactly (`topLevelBlocks` returns null, `hybrid.js`).

**This last point governs the entire catalog.** A text-only edit inside one block
keeps every other block byte-for-byte. Any edit that changes the number of top-level
elements — `Enter`, `Shift+Enter`, `Backspace`/`Delete` merges, list outdent, rule
insert/delete, structural paste — goes through `structuralSplice` (Q1), which
matches blocks by content hash from both ends and keeps every untouched block's
bytes; only when even that cannot align does it fall back to whole-DOM
serialization, which re-serializes and canonicalizes the *entire* file.

**Q1 is decided:** the structural path preserves untouched blocks. §5.5 describes
the mechanism.

### 1.3 Invariants

I1. **No words lost.** Every edit preserves the text the user typed or already had,
    except text the user explicitly deleted.
I2. **No format lost unintentionally.** A construct the user did not touch keeps its
    source bytes; a construct the user did touch is re-emitted in its canonical
    serialized form (Appendix A). A construct Markdown cannot express — authored
    inline HTML (`<kbd>`, `<mark>`, a sized `<img>`) or raw HTML nested in a quote,
    list, or heading — is re-emitted as HTML, never unwrapped to text (Q21).
I3. **A no-op writes nothing.** If `domToMarkdown()` equals the session baseline,
    every save caller skips `POST /api/file` (`isNoOpMarkdown` and
    `pendingMarkdown` in `hybrid.js`; callers `save`, `onClose`,
    `commitForTabSwitch`, `flushAutosave`, `exit`).
I3a. **Exit is decided on the diff, not the dirty flag.** The explicit exit
    paths (`onClose`, `commitForTabSwitch`) serialize the live DOM and compare
    it to the baseline instead of reading `dirty`. `onInput` marks the session
    dirty synchronously (`markDirty`), so the flag is also current; the diff is
    the second, authoritative check that cannot lag a keystroke. `onClose`
    re-checks after each write and writes again for bytes typed while the POST
    was in flight (bounded by `EXIT_SAVE_MAX_ATTEMPTS`).
I3b. **Our own write is never a conflict.** The watcher's self-save window
    opens before the POST, and an external-change event whose bytes equal
    `sessionSource` or the in-flight write (`writeInFlight`) returns before any
    prompt. A genuine external change while the buffer is dirty asks: discard
    and reload, or keep the buffer and mark the tab as a conflict
    (`viewer:conflict`). The clean path still reloads in place and rebases
    (`rebaseSession`).
I4. **Output is always plain Markdown, never HTML.** No `<tag>` may reach a file
    outside a fence (`PLAN.md`). Turndown's unknown-markup default unwraps
    to text (`vendor/turndown.browser.js`); tables are forced into GFM
    shape (`normalizeTablesForGfm` `hybrid.js`); plugin blocks are restored as
    fences (`hybrid.js`).
I5. **The protected-block rule holds.** No block transform may touch a table or a
    fence (`WRAP_BLOCK_REFUSED_TAGS` `hybrid.js`, `insideProtectedBlock`
    `hybrid.js`).
I6. **Literal syntax characters are escaped**, not reinterpreted, when emitted as
    text (`vendor/turndown.browser.js`, `:867-869`).
I7. **Undo restores structure, not just text** (`restoreSnapshot`
    `hybrid.js`; `HISTORY_LIMIT`/`HISTORY_COALESCE_MS` `hybrid.js`).
I8. **The raw file stays readable Markdown (goal G4).** Every DOM convenience the
    editor adds — a caret line-box `<br>`, a `<div>` wrapper, a `<table>` built
    during editing, an empty-block placeholder — is converted to Markdown before
    the write. A reader with the `.md` open in a text editor sees no presentation
    HTML. The only exception is HTML the owner already had (Q10).
I9. **One `Enter`, one break (goal G4b).** In hybrid mode a single `Enter` adds one
    line break — never several, and never a `<br>` in the file. No idle action
    (focus change, click, save) adds a break. This is about the editor's behavior,
    not the file format: blank lines already in the Markdown are normal and stay.
    The bug is `alpha beta` + `Enter` becoming `alpha beta\n\n` (Q18); the target is
    one break. A `<br>` inside a table cell has no GFM line-break form, so it is
    shown and saved as literal text (see `table-br`).
I10. **Saved equals viewed.** For the bytes `md` a save writes, the app's own
    render of `md` is structurally identical, block for block, to the live
    `#viewer-content` DOM at the instant `md` was computed. The comparison strips
    editing chrome (caret line boxes, placeholders, copy buttons, highlight spans)
    and keys a plugin block by its fence source. Enforced by `verifySavedRender`
    after every write, and on every explicit save and exit even when nothing is
    written (§5.7). The comparison is read-only; only a mismatch rebuilds the
    surface, and a mismatch with newer keystrokes is deferred so nothing typed is
    lost. Notational canonicalization (setext to ATX, `*` to `-`) does not violate
    this: it renders to the same DOM.
I11. **Painted marks are not DOM.** The misspelling underline is a CSS Custom
    Highlight range, never a wrapper element ([spellcheck.md](spellcheck.md) §6).
    It cannot reach `domToMarkdown`, a history snapshot, the change hash or the
    splice cache, and `exit()` clears the registry entry. The spellcheck write (a
    word replacement) is the only DOM mutation that feature performs.

### 1.4 Non-hard-coded values

This document names limits and their source; it does not invent numbers. Existing
constants that must not be duplicated: `AUTOSAVE_MS` = 2000 (`hybrid.js`),
`HISTORY_LIMIT` = 100, `HISTORY_COALESCE_MS` = 400 (`hybrid.js`),
`PASTE_PLAIN_TIMEOUT_MS` = 1000 (`hybrid.js`), `SEGMENT_SEPARATOR` = `"\n\n"`
(`hybrid.js`).

---

## 2. Terminology

| Term | Definition | Anchor |
|---|---|---|
| **Block** | One top-level element of `#viewer-content` (direct child) and the source segment it came from. | `topLevelBlock` `hybrid.js`; `topLevelElements` `:681` |
| **Marker** | The syntax prefix that selects a block type: `#`…`######`, `-`/`*`/`+`, `1.`, `>`, `- [ ]`, the fence line, the `\|` table border. | — |
| **Content** | The text of a block after its marker. | — |
| **Inline span** | A non-block element inside a block's content: `<strong>`, `<em>`, `<del>`, `<code>` (not in `<pre>`), `<a>`, `<img>`. | `isInlineCode` `hybrid.js` |
| **Atomic block** | A rendered plugin container marked `contenteditable="false"` + `data-hybrid-atomic="1"`; the caret skips over it; click-to-edit swaps in its source. | `markAtomicBlocks` `hybrid.js` |
| **Protected block** | A `<table>` or `<pre>` (and descendants); block transforms (`wrapBlock`, `toggleList`) refuse to act inside one. Atomic plugin blocks are a subset in practice. | `hybrid.js`, `:1229-1237` |
| **Block boundary** | The empty caret position after a block and before the next top-level element (or the editor root). | `insertLineBelow` `:2387-2440` |
| **Gap** | A blank-line run between two blocks; owned by the preceding block for serialization; carried raw. | `PLAN.md`; `tokenProducesElement` `hybrid.js` |
| **Raw** | An HTML comment or raw-HTML token; carried verbatim, never regenerated. | `hybrid.js` |
| **Segment** | One `block`, `gap`, or `raw` unit of the splice model. | `PLAN.md` |
| **Canonical form** | The Markdown a touched block serializes to. Listed in Appendix A. | `serializeEditedElement` `hybrid.js` |
| **Fail-closed** | The splice returns `null` and the whole file is re-serialized rather than risk a wrong splice. | `hybrid.js` |

---

## 3. Position and operation key

Positions (the user's requested set):

| Code | Position |
|---|---|
| **S** | Start of block — immediately before the block's first character (before the marker). |
| **T** | Start of content — immediately after the marker and its following space. |
| **M** | Middle of content. |
| **E** | End of content — after the last character, before the boundary. |
| **B** | Block boundary — the empty position after the block / between two blocks. |
| **∅** | Empty block. |

Operations:

| Code | Operation |
|---|---|
| **C** | Type an ordinary character. |
| **G** | Type a block-start trigger (`# `, `- `, `> `, `1. `, `[ ] `, ` ``` `). |
| **↵** | `Enter`. |
| **⇧↵** | `Shift+Enter`. |
| **⌫** | `Backspace` at a block/line start. |
| **⌦** | `Delete` at a block/line end. |
| **D** | Delete the whole content of a block. |
| **P-md** | Paste multi-line Markdown. |
| **P-txt** | Paste plain text. |
| **P-html** | Paste rich HTML. |
| **X** | Cut/copy a selection crossing blocks. |
| **F** | Apply inline formatting over a selection crossing blocks. |
| **U** | Undo an edit that crossed a block boundary. |

Status legend:

| Mark | Meaning |
|---|---|
| ✅ | Implemented and covered by a test. |
| ⚠ | Implemented, not directly tested (assertion gap). |
| ✳ | Specified here; requires a behavior change or new test. |
| ⛔ | Specified here conflicts with current code or tests. |
| 🌐 | Depends on the native editing engine; verify in the Chromium harness. |

All `file:line` cites were taken at the revision of 2026-09-28 and have drifted as
the code moved; treat the function or constant **name** as the anchor of record and
the line number as a hint. This document owns behavior, not line numbers.

---

## 4. Behavior matrix

### 4.1 Paragraph

Rendered as `<p>`; canonical output `hello`.

Setup used below: source `one\ntwo\n` (after a text edit, the changed block only).
Per Q16/I9 one `Enter` adds one line break; the "After" column shows the target, and
the current code's extra newlines are the Q18 bug.

| Pos | Op | Before | After (target) | Status |
|---|---|---|---|---|
| M | C | `one` | `onXe` | ✅ native |
| M | G | `one` | `one` (unchanged) | ✅ `applyBlockRules` anchors `^…$` (`hybrid.js`) |
| E | ↵ | `one` | `one\ntwo` (one break, the next line) | ⛔ Q18: today saves `one\n\n` |
| E | ⇧↵ | `one` | `one\ntwo` (one break) | ⛔ Q18: today inserts a `<p>` and saves `one\n\n` |
| E | ⌦ | `one\ntwo` | `one\ntwo` (no merge) | 🌐 native; see 4.4 for `⌫` |
| S | G (`# `) | `one` | `# one` | ✅ heading rule (`INPUT_RULES[0]` `hybrid.js`), test `4421-4443` |
| S | G (`- `) | `one` | `-   one` | ✅ list rule (`INPUT_RULES[1]` `hybrid.js`), test `4327-4330` |
| ∅/T | G (`- ` etc.) | `` | see §4.4–4.7 | ✅ |
| ∅ | G (`+ `) | `` | `+ ` stays literal; serializes `\+ ` | ✳ Q5: rule to be added |
| ∅ | G (`1) `) | `` | `1) ` stays literal | ✳ Q5: rule to be added |
| — | D | `one` | `` (blank line) | ✅ `paragraph` rule (`hybrid.js`) returns `\n\n` |

Worked examples (text-only edit, splice path):

```
BEFORE  one\ntwo\n
EDIT    type "!" at end of "one"
AFTER   one!\ntwo\n          (only block 1 re-serialized)
```

```
BEFORE  one\ntwo\n
EDIT    Enter at end of "one" (target behavior)
AFTER   one\ntwo\n          (one newline; element count may change -> Q1)
```

### 4.2 ATX headings `#`–`######`

Canonical output `### Title`; empty heading canonical output `###` (sentinel
`EMPTY_HEADING_SENTINEL` `hybrid.js`, added to the clone at `hybrid.js`,
restored at `hybrid.js`).

| Pos | Op | Before | After | Status |
|---|---|---|---|---|
| ∅ | G (`### `) | `` | `### ` (h3, caret after marker) | ✅ `INPUT_RULES[0]` `hybrid.js`; test `4318-4325` |
| ∅ (root) | G (`# `) | `` (brand-new note: the browser types a bare text node under `#viewer-content`, no `<p>`) | `# ` (h1, caret in the heading) | ✅ root branch wraps empty root (`hybrid.js`), `hasBlockContent` ignores the placeholder `<br>`; tests jsdom `7410`, Chromium `827` |
| S | C (no space) | `#no-space` typed | `\#no-space` on save | ✅ no conversion (`applyBlockRules` `:1621`); test `4414-4417`; escape `vendor:738` |
| S | ⌫ | `x\n\n## Title` | `x Title` or merged `## xTitle` | ⛔ unspecified; browser-native merge, §6 Q2 |
| T | C | `## Title` | `## TitXle` | ✅ native |
| M | C | `## Title` | `## TiXtle` | ✅ native |
| M | G (`- `) | `## Title` | no conversion (block is `H2`, not `P`) | ✅ `:1596` |
| E | C | `## Title` | `## Title!` | ✅ native; edited block re-serialized ATX |
| E | ↵ | `## Title` | `## Title\n\n` (new block) | 🌐 native; element count changes → structural splice (Q1) |
| E | ⇧↵ | `## Title` | `## Title\n\n` (new empty `<p>` after) | ✅ test `4711-4720` |
| B | C | `x\n\n## Title` typed at boundary | `x\n\nX\n\n## Title`? | ⛔ native; only rule-edge is protected (`openLineAtCaretRule` `:4329`); §6 Q3 |
| ∅ | ↵ | `###` | `###\n\n` (new block) | 🌐 native; see 4.2.1 |
| ∅ | ⌫ | `x\n\n###` | `x` + caret; marker removed by merge | ⛔ unspecified |
| — | D (select all text) | `### Title` | `###` | ✅ sentinel `:457`, test `7158-7173` |
| — | D (then save, no other edit) | `###` | `###` | ✅ byte-identical, test `7682`, `7700-7703` |

#### 4.2.1 Empty heading (zero height) — known pre-existing bug

`PLAN.md`: an empty heading has zero height in a real browser and the caret
is redirected, so typed text can land in the following block. The catalog treats
"text typed into an empty heading" as **must land in the heading**; current code
cannot guarantee it in Chromium. Status: ⛔ tracked, not fixed (§6 Q12). The browser
harness currently avoids the case in its first native-edit pass (comment at
`test_hybrid_browser.js`) and covers it directly in the Q12 catalog case
(`test_hybrid_browser.js`).

### 4.3 Setext headings (`===` / `---` underline)

Rendered as `<h1>`/`<h2>`; canonical output when touched is **ATX**, not setext
(`headingStyle: "atx"` `hybrid.js`; rule `vendor:101-116`).

| Pos | Op | Before | After | Status |
|---|---|---|---|---|
| — | no edit | `Title\n=====\n\nbody\n` | byte-identical | ✅ test `7609-7625`, corpus `7685` |
| M | C (touch h1) | `Title\n=====` | `# Title!` | ✅ canonical ATX, §6 Q4 |
| E | ⇧↵ | `Title\n=====` | `# Title\n\n` | ✅ via `insertLineBelow` |
| ∅ | — | n/a | — | — |

### 4.4 Bullet lists `-`/`*`/`+`

Rendered `<ul><li>`; canonical output `-   a` (three spaces, `bulletListMarker: "-"`
`hybrid.js`).

| Pos | Op | Before | After | Status |
|---|---|---|---|---|
| ∅ | G (`- `) | `` | `-   ` (empty item, ZWS placeholder) | ✅ `:1491`, tests `4327-4330`, `4340-4345` |
| ∅ | G (`* `) | `` | `-   ` (marker canonicalized on save) | ✅ rule matches `\*`; canonical output `-` |
| ∅ | G (`+ `) | `` | `+   ` (new rule) | ✳ Q5: rule to be added |
| T | C | `- item` | `- Xitem` | ✅ native |
| M | C | `- item` | `- itXem` | ✅ native |
| ∅/E | ↵ | `- item` | `-   item\n-   ` (new item) | ✅ native + `addListPlaceholders` `:1422`, test `4332-4345` |
| ∅ | ↵ (on empty item) | `- a\n- \n` | `-   a\n\n` (outdent to paragraph) | ✅ `:2619-2643`, tests `7923-7985` |
| M | ⇧↵ | `- item` | `-   item\n\n` then a `<p>` **after the whole list** | ✅ test `4634-4648`; `insertLineBelow` climbs to top level `:2401-2409` |
| E | ⇧↵ | `- item` | same as M | ✅ |
| S | ⌫ | `a\n\n- item` | outdent item / merge into `a` | ⛔ browser-native; §6 Q2 |
| E | ⌦ | `- item\n\na` | merge next block into item | ⛔ browser-native; §6 Q2 |
| — | D (empty the item) | `- item` | `-` | ✅ sentinel `:305-311`, `:514-522`, test `7199-7226` |
| — | Ctrl+X / ⇧⌫ over a whole item | `- a\n- b\n- c` | the covered items are removed; no empty marker is left; the caret moves to the nearest surviving edge | ✅ `deleteListSelection` (`hybrid.js`); browser test |
| — | Tab | `- a\n- b` (caret in b) | `- a\n    - b` nested | ✅ `indentListItem` `:1922`, test `4365-4370` |
| — | ⇧Tab | nested b | outdent to top level | ✅ test `4377-4381` |
| (item) | P-txt | `- a` | plain text inserted with `<br>` inside the item | ✅ `insertTextAtCaret` |
| (item) | Ctrl+V of list item(s) | `- a\n- b` + copied item | pasted items become clean siblings (above / below / split at the caret); clipboard `style`/`class` markup is stripped | ✅ `onPaste` / `insertPastedListItems` (`hybrid.js`/`:5994`); browser test |
| (item) | P-md | multi-line MD | one item with hard breaks, **not** new blocks | ⚠ Q9: general Markdown-text parse still open |

### 4.5 Ordered lists `1.` / `1)`

Rendered `<ol><li>`; canonical output `1.  a` (two spaces, `vendor:152-154`).

| Pos | Op | Before | After | Status |
|---|---|---|---|---|
| ∅ | G (`1. `) | `` | `1.  ` | ✅ `:1505`, test `4332-4335` |
| ∅ | G (`2. `) | `` | `1.  ` (renumbered by DOM position) | ✅ `vendor:152-154` |
| ∅ | G (`1) `) | `` | `1)  ` (new rule) | ✳ Q5: rule to be added |
| ∅/E | ↵ | `1. a` | `1.  a\n2.  ` | ✅ native |
| ∅ | ↵ (empty item) | `1. a\n2. ` | `1.  a\n\n` | ✅ same outdent path as 4.4 |
| M | ⇧↵ | `1. a` | `1.  a\n\n` + `<p>` after list | ✅ test `4651-4665` |
| — | D | `1. a` | `1.` | ✅ test `7416-7418` |

`start` attribute: turndown honours `ol[start]` (`vendor:152-154`); hybrid creates
`<ol>` without one.

### 4.6 Nested lists

Canonical output `-   a\n    -   b` (4-space indent per level, `vendor:148`).

| Pos | Op | Before | After | Status |
|---|---|---|---|---|
| — | Tab | `- a\n- b` | `-   a\n    -   b` | ✅ `:1922`, test `4365-4370` |
| — | ⇧Tab | nested | move up one level | ✅ test `4377-4381` |
| M | ⇧↵ | `- a\n    - b` | `-   a\n    -   b\n\n` + `<p>` after **outer** list | ✅ test `4669-4690` |
| ∅ | ↵ (empty nested item) | `- a\n    - ` | split: outer list, `<p>`, rest list | ✅ `:2629-2635`, test `7957-7985` |
| — | D (empty nested item) | `- a\n    - ` | `-` at its indent | ✅ sentinel regex handles indent/quote `:514-522` |

Nested-list worked example:

```
BEFORE  - a\n- b\n
EDIT    Tab in item "b"
AFTER   -   a\n    -   b\n
```

### 4.7 Task lists `- [ ]` / `- [x]`

marked v12 emits a bare `<li>` with no `task-list-item` class (a tight list
puts the checkbox directly in the `<li>`; a loose list wraps it in a `<p>`).
Turndown's gfm `taskListItems` rule detects the checkbox by `parentNode`
being an `LI` (`turndown-plugin-gfm.browser.js`), so the DOM the editor
builds must keep the checkbox a direct `<li>` child. Canonical output is
`- [x] done`: turndown's own padding (`-   ` and `[x]  `) is collapsed to
one space on each side by `normalizeTaskListSpacing` (`hybrid.js`), so an
edited checklist matches the compact form it is normally typed in. Only
task lines are rewritten; plain and ordered markers keep turndown's
padding.

The bullet is suppressed by CSS, not by the DOM. The selector is
child-scoped, `li:has(> input[type="checkbox"], > p > input[type="checkbox"])`,
so a plain item that merely contains a nested task list keeps its own
bullet. The checkbox is sized to and centred on the bullet glyph's
centre (`width: 1em; height: 1em; margin: 0 .53em 0 -1.53em`). The two
margins sum to -1em, so the task text lines up with a plain item's text,
and the -1.53em left pull centres the checkbox where `list-style: disc`
draws the bullet, so toggling between a bullet and a checkbox does not
move the leading glyph. A missing rule rendered both the marker and the
checkbox and pushed the text one marker-width right
(`static/css/style.css` markdown block; mirrored in the HTML export's
embedded CSS in `static/js/export.js`).

Task-item detection is the checkbox child, never the `task-list-item`
class: a note loaded from disk renders a bare `<li>`. A checkbox-only
item serializes as `- [ ]` and is given a trailing space through
`EMPTY_TASK_SENTINEL`, because `- [ ]` without one is literal text to
marked while `- [ ] ` re-renders a checkbox.

marked keeps the task marker's separator space in the item text:
`- [ ] task` renders as `<input> task`, a leading space before the text.
That space pushed the task text one space right of a plain item and,
with the caret at the item's start, ended up inside the text after typing
(`- [ ] X task`). `stripTaskItemSpaces` (`viewer.js`) drops that one
space after every render; turndown's gfm `taskListItems` rule puts the
separator back on save, so the round-trip is unchanged. Shared with the
hybrid editor and the exporter through `NB.viewer`.

| Pos | Op | Before | After | Status |
|---|---|---|---|---|
| ∅ | G (`- [ ] ` / `[ ] `) | `` | task item, unchecked | ✅ `taskItemRule`; tests `4390-4401` |
| ∅ | G (`- [x] ` / `[x] `) | `` | task item, checked | ✅ |
| — | click checkbox | `- [ ] task` | `- [x] task` | ✅ hash includes `input.checked` `PLAN.md`; tests `5733-5742`, `7784-7806` |
| — | Task edit-bar button | `task` / `<p>` / whole-list selection | adds the checkbox on the caret item; a second press returns the item to a plain **paragraph** | ✅ `toggleTask`/`setListItemType`; tests `8561-8574`, browser list-model block |
| M | ⇧↵ | task item | `<p>` after whole list | ✅ test `4693-4708` |
| — | ↵ | task item | new task item with a checkbox: **above** at the content start (the caret stays at the original text start below), **below** at the content end (the caret lands in the new item), and a **split** at the caret mid-text (text before stays, text after moves into the new item, caret right of its box) | ✅ `onEnterKey` task branch (`insertEmptyTaskItem`, native split + `repairNativeTaskSplit`); also on a task loaded from disk; task Enter tests |
| — | ↵ on an empty task | empty checkbox item | `-` (checkbox and item dropped) | ✅ the checkbox is stripped, then the item outdents to a `<p>` |
| — | D (empty the item) | `- [ ] task` | `-` (checkbox gone) | ✳ sentinel path: `isEmptyListItem` ignores `input` (`:286-289`), so an item holding a checkbox is **not** "empty" — deleting text leaves the checkbox and `[ ]`; verify |
| — | save | — | `[x]`/`[ ]` preserved, empty task keeps a trailing space | ✅ tests `6846-6855` |

### 4.7.1 List-type model (dot / number / checkbox)

The UL / OL / Task toolbar buttons and the right-click **List** submenu share
one model, matching Word and Google Docs: a list button acts on the **paragraph
the caret is in**, not the whole list. In hybrid this is `toggleList` /
`toggleTask` over `setListItemType` (`hybrid.js`); source mode mirrors it in
`editbar.js`'s `listAction`.

- Pressing the item's **own** type (no checkbox) removes the item from the
  list as a plain paragraph — the toolbar toggle.
- Pressing a **different** type converts that one item; in hybrid it is split
  into its own `<ul>`/`<ol>` so its neighbours keep their bytes.
- A checkbox survives only on a task item: setting bullet/number strips it,
  and Task on a bullet/number keeps that list type (`- [ ] ` / `1. [ ] `).
- Task on an item that already has a checkbox removes the item from the list.

Press → result matrix (caret on the item):

| item before | UL | OL | Task |
|---|---|---|---|
| paragraph | bullet | number | task |
| bullet | paragraph | number | task |
| number | bullet | paragraph | number + checkbox |
| task | bullet (checkbox dropped) | number (checkbox dropped) | paragraph |

Before this model the transitions were undefined (`hybrid.js`'s `toggleList`
unwrapped the WHOLE list whenever the tag matched, and source mode's Task
button on a bullet produced `- [ ] - item`). The matrix is pinned by the
"every list-type transition is defined" checks in `tests/dom/test_dom.js`
(hybrid and source) and the "list model" browser block.

**Quote composes with the list model.** The Quote button follows the same
toggle contract on the caret's whole **top-level block**: `toggleQuote`
(`hybrid.js`) wraps it in a `<blockquote>` (a list under the caret quotes
whole, `- a` → `> - a`, matching a `> ` prefix in source mode) and pressing
Quote again lifts it back out. A `<blockquote>` is therefore never nested
inside a `<ul>`, and a `<p>` is never nested in a `<p>` — the old
`wrapBlock("blockquote")` produced both (`<ul><blockquote>…` and the
`<p><p>` on a second press). Source mode's `quoteAction` mirrors it by
prefixing/stripping `> ` on the touched block, and its list model preserves
that prefix, so the two modes agree on `> - item`. Pinned by the "Quote wraps
the top-level block" check (`tests/dom/test_dom.js`) and the `quote(...)`
cases in the browser list-model block.

### 4.7.2 List-item drag reorder (all list kinds)

Status: ✳ specified here. Applies to every list kind in §4.4–4.7: bullet (`-`/`*`/`+`),
ordered (`1.`/`1)`), nested, task (`- [ ]`/`- [x]`), and empty items — in every container
(the editor root, a `<blockquote>`, or a table cell). The rendered hybrid surface is the
editing surface (goal G1); a drag is a structural DOM move that Turndown re-serializes on
save (goal G4). There is no popup window and no separate list editor. The pattern
precedent is the table row/column reorder (`table-edit.js` + `moveRow`/`moveCol`,
`hybrid.js`/`:4838`); this is **pattern reuse only, not shared code**. §4.7.2 is a
second module of comparable size to `table-edit.js` — its own overlay, an indent-rail
depth chooser, subtree carry, outdent, a variable-height recursive hit-test, a keyboard
submenu, and an `aria-live` region — plus a substantial Playwright suite. The estimate
must not treat it as a small addition to `table-edit.js`.

> **Amendment 2026-11-21.** The last sentence of the opening ("no popup window and no
> separate list editor") no longer holds. Bulk list management now has a modal, opened
> from the hybrid menu's **Edit list…** entry: [`../ui/list-editor.md`](../ui/list-editor.md)
> and [`list-editor.md`](list-editor.md). §4.7.2 is unchanged — the in-place drag remains
> the fast path for one item, and the modal is the bulk surface. The two share no code;
> both commit through `moveListItem`.

**Affordance (the grip).** One grip `<button>` is drawn for the list item under the
pointer, or containing the caret, in the left gutter — the same hover-reveal model as
the table row grip (`table-edit.js`). The grip, the drag ghost, and the drop line are
children of the list feature's **own** overlay layer, `.nb-list-overlay`, a sibling of
`.nb-table-overlay` under `#viewer` (created the same way at `table-edit.js`), with
the same rules: deliberately OUTSIDE `#viewer-content`, `pointer-events: none` on the
layer and `auto` on the controls, so the chrome is never in Turndown's clone and never in
a hybrid `innerHTML` undo snapshot.

**Overlay ownership is one layer per feature — no cross-module arbitration.**
`table-edit.js` owns `.nb-table-overlay` exclusively and wipes that node on every render
(`overlay.textContent = ""`, `table-edit.js`, `:623`); its `hide()` refuses to clear
mid-drag (`if (drag) return`, `table-edit.js`). Drawing list chrome into that node
would let a table hover wipe a list drop line, and a table `hide()` called while the
table module is idle would delete a list ghost mid-drag (its guard only protects a
*table* drag). The list module therefore clears and rebuilds only `.nb-list-overlay`; the
two layers never touch each other's nodes. No class or attribute is ever put on a list
node during a drag: the lifted item is drawn as a translucent ghost and the insertion
point as a drop line, both in the list overlay (`table-edit.js`). Because no chrome
reaches the content, no `CHROME_CLASS_TOKENS` / `prepareTurndownClone` strip is added.
Drags use Pointer Events with `setPointerCapture`, never HTML5 DnD
(`table-edit.js`); the pointerdown is `preventDefault`ed so the caret and the
native drag never start. Hover-intent lock and a grace timer mirror `table-edit.js`,
`:637-658`.

**Drop positions.** The pointer resolves `(target item T, side, depth)`:

- `T` = the list item whose **hit region** contains the pointer; `side` = `before` on the
  top half, `after` on the bottom half (the `rowBoundary` rule, `table-edit.js`).
  The hit region is the union of the item's `<li>` rect and its own checkbox rect
  (`taskCheckboxOf(li)`), because a task checkbox hangs outside the item's border box
  (`margin: 0 .53em 0 -1.53em`, `style.css`) and a pointer over that marker column
  would otherwise resolve no item. If still no rect matches (the pointer sits in the
  gutter left of every item), the item on the pointer's row is resolved by clamping the
  pointer x to the container's base rail.
- `depth` = the nearest indent rail to the pointer x. One nesting step's rendered width
  is the CSS list indent (`static/css/style.css`), a named variable, not a literal, so
  the same rule works at every level.
- Legal `depth` ∈ `[base, depth(previous visible item at the boundary) + 1]`, where
  `base` is the enclosing block's list depth (0 at the editor root, the quoted list's
  depth inside a `<blockquote>`, the cell's list depth inside a table). The ceiling is the
  depth of the visible item immediately above the boundary, plus one. For a `before`
  boundary at a nested list's first child, that preceding visible item is the parent
  `<li>` at depth `T's depth − 1`, so the ceiling is `T's depth`: the item lands as a
  sibling of T at T's own depth — the placement table's "clamped to T's depth when there
  is none" — never nested under T's absent preceding sibling. The ceiling collapses to
  `base` only when T is the movable container's very first item, where no visible item
  precedes it and `base` already equals T's depth. The clamp is the whole "maximum at
  depth boundaries" rule: dragging past the leftmost rail stays at the base, dragging past
  the rightmost stays one level under the item above.

Before measuring, the resolved item is given a line box if it has none. An item the user
emptied during this session may not have one — `addEmptyLineBoxes` / `addListPlaceholders`
run only on enter and re-render (`hybrid.js`, `:4242-4246`), not on every input —
and a zero-height `<li>` cannot be split by the top-half/bottom-half rule. The list module
appends the same marked caret `<br>` (`CARET_BR_ATTR`) the enter path uses; it is
hash-stripped (`hybrid.js`) and removed before serialization, so it never reaches the
note.

Placement from `(side, depth)`:

| `depth` vs T | Result |
|---|---|
| equal to T's depth | sibling of T, before/after per `side` |
| T's depth + 1, `side:after` | becomes the first child of T (drop **into** T) |
| T's depth + 1, `side:before` | becomes the first child of T's preceding sibling at T's depth; clamped to T's depth when there is none |
| less than T's depth | outdent: sibling (per `side`) of T's ancestor at that depth |

The drop line is drawn at the resolved boundary in the overlay. A resolved destination
inside the item's own subtree is refused. A drop that resolves to the item's current
position hides the line and is a no-op (below).

**Nesting and subtrees.** The mutation moves the existing `<li>` node, never a clone, so
its whole subtree — nested `<ul>`/`<ol>`, their items, text, and inline markup — travels
with it (the `moveRow` rule, `hybrid.js`). The destination list is created or reused
exactly as `indentListItem` does (`hybrid.js`): if the parent item has no child
list, a new list is created with the **moved item's source list type**
(`document.createElement(list.tagName)`, `hybrid.js`); if the parent already has a
child list, the item joins it. A drag never explicitly retypes an item — that is §4.7.1 —
so mixed-type nesting (`- a` with a nested `1. b`) is legal, and the emitted marker follows
whichever list contains the item (Turndown's `listItem` rule,
`static/vendor/turndown.browser.js`). A source nested list left empty by the move
is removed (`indentListItem`'s `if (!list.firstElementChild) list.remove()`). The item may
move between nesting levels of its own movable list container; it may not leave that
container (cross-list rule below).

**Ordered lists renumber on save.** The DOM `<ol>` carries no literal number: the browser
numbers by position, and Turndown renumbers by DOM position (honouring a source
`ol[start]`). A move therefore never edits markers in the DOM; the containing `<ol>`
renumbers as a contiguous run on serialization, emitting canonical `N.  ` padding
(Appendix A). Moving item 2 above item 1 in `1. a\n2. b` emits `1.  b\n2.  a`. Nested
ordered sublists keep their own order and numbering. Q4 applies: a *touched* ordered
block canonicalizes its padding and numbering; untouched blocks keep bytes (§5.5).

**Task items.** The checkbox `<input>` is a child of the moved `<li>`, so its `checked`
state rides along with the item and is hashed explicitly (`canonicalSubtree`,
`hybrid.js`). A parent's checkbox state never cascades to its children and a child's
never to its parent: moving a task parent carries plain and task children unchanged, and
moving a plain parent carries task children unchanged — each item keeps its own marker.
A checkbox-only item keeps its `EMPTY_TASK_SENTINEL` trailing space on save (Appendix A).

**Empty items and tight/loose items.** The live `<li>` is relocated with its ZWS
placeholder or browser `<br>` line box intact, so `markEmptyListItems` still emits a bare
marker for an item that was empty before the move. The move does not add or remove a
`<p>`, so a tight item stays tight and a loose `<li><p>…</p></li>` stays loose; hybrid
does not normalize tight/loose on a move. A move must not run `ensureListMarker` on a
non-empty item.

Tight/loose has a round-trip consequence to state honestly: a move that puts a loose item
into a tight list (or the reverse) changes the list's serialized blank-line structure, and
after a reload marked re-decides the **whole list's** tight/loose shape from that structure
— so previously tight siblings may render loose. There is no data loss, and the list's
immediately saved bytes are canonical. Hybrid does not normalize or refuse this: tight vs
loose is a whole-list property of Markdown, not a per-item one, and refusing the move would
block legitimate reordering.

**Movable container; cross-list and non-list drops are refused.** The movable container
is the dragged item's **outermost `<ul>`/`<ol>` ancestor** — the root list (parent
`#viewer-content`), the outermost list inside a `<blockquote>` (`> - a` renders
`<blockquote><ul>…`), or the outermost list inside a table cell. Defining the container by
the outermost list ancestor, not by direct parentage, is what makes §4.7.2 apply to every
list kind in every container: a quoted list and an in-cell list are reorderable within
themselves. A drop target exists only inside that container. A drop onto a paragraph,
heading, the enclosing `<blockquote>`, the table, or a different list container is
refused: the ghost returns to origin, no DOM is mutated, no snapshot is pushed, and
nothing is written. Refusal is decided while the pointer moves, **before** any
`flushPendingSnapshot()` or mutation, so a refused drop leaves history untouched. Merging
two source-separate lists would change the blank-line structure the splice carries raw and
has no clean Markdown round-trip, so conversion is rejected.

**No-op.** A drop that resolves to the item's current parent and next sibling returns
before any flush, mutation, or `onContentChange` — the no-op check precedes
`flushPendingSnapshot()`, exactly as `moveRow` orders it (`hybrid.js` before `:4827`).
Even if a path did mutate, a save whose output equals the baseline writes nothing
(`isNoOpMarkdown`, §5.6 / I3).

**Undo.** One completed drag is one undo step. Before the mutation call
`flushPendingSnapshot()` to commit any debounced typing snapshot (`hybrid.js`),
mutate by moving nodes, then `onContentChange()` to push the post-drop snapshot. A refused
or no-op drop returns before this flush, so it never creates a step. Esc during the drag
cancels with no mutation and no snapshot. The overlay chrome is outside `#viewer-content`,
so no snapshot can contain it and no restore can resurrect it.

**Change-hash / dirty classification.** `spliceSave` dispatches on
`els.length !== blockHashes.length` (`hybrid.js`). A drag changes child order,
not the top-level element count, so when the live DOM still aligns with the enter baseline
(the common case — the note was opened, dragged, and saved) the same-count path runs: the
containing block's content key differs, and only that block is re-serialized
(`hybrid.js`). When the baseline count has already drifted — e.g. the user
pressed `Enter` earlier in the same edit session and the autosave/rebase has not yet
re-seated the baseline — the count differs and `structuralSplice` (`hybrid.js`) runs
instead, matching the unchanged prefix/suffix by key and re-serializing only the changed
middle. Both paths preserve every untouched block's bytes; the classification is
path-dependent but the outcome is safe either way. The change key (`canonicalSubtree`,
`hybrid.js`) walks children in order, so a reorder is always seen as a change.
`onContentChange` (`hybrid.js`) marks the note dirty and schedules autosave and the
coalesced snapshot; the no-op guard decides the write.

**Keyboard, touch, accessibility.** Keyboard parity is the context menu's **List**
submenu, extended with the operations the table submenu has (`buildTableMenu`,
`hybrid.js`): "Move item up" / "Move item down" among siblings, plus the existing
`Tab`/`Shift+Tab` for indent/outdent (`indentListItem`, `hybrid.js`). The moved item
takes the caret after the move so the command repeats (the `focusRow` pattern,
`hybrid.js`). Touch uses the same Pointer Events path; the grip is shown for the
item containing the caret when no hover exists, carries `touch-action: none`, and starts
on pointerdown. The grip is a focusable `<button>` labelled "Reorder list item"; a
polite `aria-live` region outside `#viewer-content` announces each completed move's new
position and level ("Item moved to position 3, level 1"), for both drag and keyboard.

**Non-goals (this feature).**

- No popup window or separate list editor (goals G1/G4).
- No dragging of non-list blocks; only `<li>` subtrees.
- No cross-list merge and no drop onto a non-list block (both refused).
- No drag out of a list's own container: a quoted list stays in its blockquote and an
  in-cell list stays in its cell (cross-container drops are refused).
- No multi-item or multi-selection drag; one item subtree per drag.
- No list-type conversion by drag (that is §4.7.1); a drag changes position and nesting
  only.
- No auto-scroll while dragging past the viewport edge.
- No HTML5 drag-and-drop; Pointer Events only.
- No server or `/api/edit` change; no drag state is persisted.

### 4.8 Blockquotes `>`

Rendered `<blockquote>` (often containing `<p>`); canonical output `> q`
(`vendor:118-126`); multi-paragraph canonical `> a\n> \n> b`.

| Pos | Op | Before | After | Status |
|---|---|---|---|---|
| ∅ | G (`> `) | `` | `<blockquote>` | ✅ `:1534`, test `4385-4388` |
| T/M | C | `> quoted` | `> quoXted` | ✅ native |
| E | ⇧↵ | `> quoted` | `> quoted\n\n` (`<p>` after the quote) | ✅ `:2387-2440`, test `4871-4889` |
| E | ↵ | `> quoted` | `> quoted\n> ` (native second quote line); the next ↵ on that empty line exits | ✅ native + `exitEmptyBlockquote` |
| ∅ | ↵ | `> ` | exits the quote to a paragraph | ✅ `exitEmptyBlockquote`; browser test (§6 Q6) |
| M | ⇧↵ | `> quoted` | `<p>` after quote | ✅ |
| S | ⌫ | `x\n\n> quote` | merge | ⛔ browser-native; §6 Q2 |
| — | D (remove all quote text) | `> quote` | `` — the blockquote **vanishes** | ⛔ turndown drops empty blockquote; §6 Q7 |
| — | nested `> >` | `> outer\n> > inner` | preserved | ✅ untouched test `8027-8029`; edited canonical `vendor:118-124` |
| — | nested rule `> ---` | `> ---` | click must not throw, note unchanged | ✅ test `5430-5449` |

### 4.9 Fenced code blocks (` ``` ` and `~~~`, with info string)

Protected block (`WRAP_BLOCK_REFUSED_TAGS` `hybrid.js`); rendered `<pre><code>`;
canonical output ```` ```python\nprint(1)\n``` ```` (`codeBlockStyle:"fenced"`,
rule `vendor:181-215`). `pre > code` is never touched by inline rules
(`applyInlineRules` bail at `hybrid.js`). Plugin fences are atomic
(`:1110-1113`); click-to-edit swaps in an editable `<pre>`
(`editPluginSource` `:4080`, `pre.hybrid-plugin-editing` + language chip).

A fence created by the ``` rule or an Insert action is a **raw** fence
(`<pre><code>` in the note root, no chip, no `contenteditable`) until it is
clicked. Text entry in a raw fence is handled by `rawFenceAtRange` /
`insertRawFenceText`: plain text only, newlines stay in the one `<code>` as a
text node (no `execCommand`/`insertHTML`), the creation caret `<br>` artifact is
removed, and undo stays on hybrid's snapshot history. The opened fence keeps
`insertTextIntoFence` (`insertHTML`) and native undo. A fence creation is its
own snapshot boundary (`beginCreationUndoStep`); an ordinary fence's render
comparison trims marked's trailing newline (`normalizeFenceSource`) so a save
of a raw-fence body never reads as a divergence.

A fence reserves a 22px top band (44px on a phone) in every state. The authored
language is drawn there as generated text (`pre:has(> code)[data-fence-lang]::after`;
the value is captured before highlight.js runs), and the Copy button sits at the band's
right, revealed on hover. Clicking the fence swaps that text for the language chip
without changing the block's height, and puts the caret at the clicked source
position (a rendered plugin block has no source there, so it opens at the end).
Plugin containers and error boxes get no band; see `docs/archive/ui/code-block-chip.md`.

| Pos | Op | Before | After | Status |
|---|---|---|---|---|
| ∅ | G (` ``` `) + ↵ | `` | fenced block, language from the info string; the fence is raw (not opened) until clicked, and the creation is its own undo step | ✅ `:8327-8342`, tests `4465-4478`; raw-fence host tests |
| T/M/E | C | ` ```python\nprint(1)\n``` ` | source text edited (inside the click-to-edit `<pre>`) | ✅ `:4080`, tests `6083-6166` |
| any | G / block transform | inside a fence | **refused** | ✅ `insideProtectedBlock` `:1229`, tests `7123-7145` |
| any | inline pairs `**x**` | ` ```\n**x**\n``` ` | delimiters **preserved** | ✅ `applyInlineRules` bails in `pre` `:1650-1651`, test `7172` |
| E | ⇧↵ | ` ```python\nprint(1)\n``` ` | fence unchanged; `<p>` **after** the block | ✅ test `4893-4933` |
| (editing) | ↵ | inside the editable `<pre>` | one newline inside the source, in the same `<code>` | ✅ `insertTextIntoFence`; browser test |
| raw | ↵ / Tab | inside a raw fence's `<code>` | Enter inserts one `\n` in the same `<code>`; Tab inserts two spaces; Shift+Tab is claimed and inserts nothing | ✅ `insertRawFenceText`; host + browser `raw fence` groups |
| raw | ↵ / Tab at a rule edge | raw fence is the first block after an `<hr>`, caret at its start | existing rule-edge rule wins: Enter opens a caret paragraph before the fence, Tab is not claimed, source unchanged | ✅ existing rule-edge test; host raw-fence rule-edge guard |
| — | D (empty the fence) | ` ```\nx\n``` ` | fence **dropped** from the note; the live view keeps an empty `<pre>` until the note is re-rendered | ✅ turndown's blank rule (`vendor:664`); the serializer never writes a blank fence |
| (editing) | ⌫ / ⌦ on the emptied fence | empty `<pre>` | **removed** from the live DOM; top-level caret at the previous/next block edge; nested fence removed from its list item/quote with the container kept and the caret at its edge; undoable | ✅ `removeEmptyCodeBlock` (`hybrid.js`); `test_block_edit_browser.js` |
| — | language chip | ` ```shell ` | change to `python` → ` ```python `; empty clears; `my lang` is refused | ✅ `addLanguagePill` (real `<input>` so Ctrl+A selects the chip, not the note), tests `test_block_edit_browser.js` |
| — | bare fence touched | ` ```\ntext\n``` ` | stays bare; highlight.js's auto-detected language is never written | ✅ `captureFenceLanguages`; test `test_block_edit_browser.js` |
| — | `~~~` fence | `~~~js\ntext\n~~~` | untouched byte-identical; touched canonicalizes to backticks | ✅ corpus + `test_block_edit_browser.js` (§6 Q13) |
| — | P-html into fence | HTML pasted | stays plain text | ✅ plain-text paste handler; `test_block_edit_browser.js` (§6 Q9) |
| — | P-plain into fence | multi-line text pasted | every line stays in the same `<code>`; native undo works (opened fence); a raw fence uses `insertRawFenceText` and hybrid undo; HTML-only inserts nothing | ✅ `insertTextIntoFence` / `insertRawFenceText`; browser test; host raw-fence tests |
| raw | P into raw fence | multi-line text pasted into a created fence before a click | one `<code>`, `\n` kept, caret artifact removed, no wrapper element, saved multi-line; save does not rebuild the view | ✅ host + browser `raw fence` groups; `normalizeFenceSource` |
| — | Tab / Shift+Tab | inside the source | Tab inserts two spaces; Shift+Tab does not move focus out | ✅ `onEnterKey` selection-based guard; browser test |
| — | Ctrl+Z / Ctrl+Y | inside the source | native undo/redo, not hybrid's whole-note snapshot | ✅ modifier guard by selection; browser test |
| — | Esc | inside the source | commits and restores render mode | ✅ `test_block_edit_browser.js` |
| — | no edit | any fence | byte-identical | ✅ tests `8013-8015`, `6420-6437` |

### 4.10 Indented code

Rendered `<pre><code>`; canonical output when **touched** is a **fence**
(`codeBlockStyle:"fenced"`), not indented code.

| Pos | Op | Before | After | Status |
|---|---|---|---|---|
| — | no edit | `    code\n\nBODY\n` | byte-identical | ✅ test `7631-7647`, corpus `7686` |
| M/E | C | `    code` | fenced block `` ```\ncode!\n``` `` after save | ⛔ canonicalizes to fenced; §6 Q4 |
| E | ⇧↵ | `    code` | code unchanged; `<p>` after | ✅ via climb |

### 4.11 Horizontal rules `---` / `***` / `___`

Rendered `<hr>` — a void top-level block with a custom caret-editing model
(`ruleForDeleteKey` `hybrid.js`; the click/selection model spans
`hybrid.js`). Canonical output is `* * *` (`hr` option default
`vendor:754`; hybrid does not override it in `ensureTurndown` `:170-186`).

**Selection and copy use the browser's own engine**, identically in hybrid and
preview mode. A rule is selectable like an ordinary character: a selection may
start, end, or span it. Copy is whatever the selection is — the hidden
`<hr>` contributes no text, and no app code intercepts `copy`/`cut`. The
fill's ZWS is stripped from the saved bytes; a selection spanning the wrapper
may carry it in the browser's own copy (unverified, T-RULE-15). Because the
`<hr>` box is zero-height with only a painted border, the browser's native
selection highlight is invisible on it, so the app adds one visual cue in
**both** modes: `onSelectionChange` marks every top-level rule inside the
selection with `nb-hr-selected`, styled with `border-top-color` + a ring
(`style.css`). The class is editing chrome, never content: the hybrid
serializer strips it from the change hash and the turndown clone, so a live
selection cannot make a save write or canonicalize `---` to `* * *`.

In hybrid mode only, every top-level rule is a `.nb-rule` wrapper around the
`<hr>` with one in-flow inline-block fill that is the line box, holding a
zero-width space so a drag along it can select the line, and a zero-width text
node at each end to host the two carets: a caret parked on an element offset
beside the full-width fill has no layout box and paints nothing, so `|---` and
`---|` are text positions. The wrapper, the fill and the two end hosts are
chrome: the serializer and the change key unwrap/remove them, and the ZWSs are
stripped, so the file sees the bare `<hr>` and an untouched `---` stays
`---`. The fill is a real in-flow line; a click on the rule's left half puts
the caret at `|---`, the right half at `---|`; the press caret is placed on the
clicked end in a microtask (Firefox otherwise puts any click on the fill at its
end), and the mouseup keeps it. A drag along the line selects the whole line,
even though the selection text is only the hidden ZWS; `onSelectionChange`
marks such an empty rule selection. The wrapper's `.75em` margins collapse with
the neighbouring paragraphs: the rule keeps the shipped 1.5em gap above and
below and adds no empty line. Nothing is typed into a
host: a printable key, Enter or Shift+Enter opens a marked `<p>` on that side
(`openLineAtCaretRule`, `insertLineBelow`). ←/→ cross `|---` and `---|` and
leave to the neighbours; ↑/↓ land on the rule and leave it; at the block edges
→ from above and ← from below enter the line. Delete at `|---`
and Backspace at `---|` remove the rule as one character; the wrong-side key
moves the caret into the neighbouring block and lets the native key edit it.
A key at a neighbouring block's edge walks onto the rule's nearer end first,
so it never removes a rule the caret was not on; the next press on the line
does. Delete at `|---` and Backspace at `---|` still remove it in one press.
An empty opened line goes alone and the caret returns to the rule's own end;
the only rule leaves an empty note. A nested
rule (`> ---`, in a list or cell) is not wrapped and keeps the native editing.

| Pos | Op | Before | After | Status |
|---|---|---|---|---|
| — | click the rule's left end | `alpha\n\n* * *\n\nomega` | note **unchanged**; caret at `\|---`, steady across mouseup | ✅ `hrUnderClick`, `onContentMouseUp`, browser `rule ends` |
| — | click the rule's right end | same | caret at `---\|`, steady across mouseup | ✅ same |
| — | ← / → on the rule | same | ←/→ move between `\|---` and `---\|`; at an outer end they leave to the neighbouring block | ✅ `onEnterKey`, browser `rule ends` |
| — | ← / → at the block edges | same | → at the end above enters `\|---`; ← at the start below enters `---\|` | ✅ `onEnterKey`, browser `rule ends` |
| — | ↑ / ↓ on the rule | same | land on the rule and leave it; no root offset | ✅ native, browser `rule ends` |
| `\|---` | ⌦ | `alpha\n\n---\n\nomega` | rule removed; `alpha`, `omega` kept | ✅ `removeRuleLine`, browser `rule ends` |
| `---\|` | ⌫ | same | rule removed | ✅ same |
| `\|---` | ⌫ | same | previous-block character edit; rule kept | ✅ native, browser `rule ends` |
| `---\|` | ⌦ | same | next-block character edit; rule kept | ✅ same |
| — | D (rule is only block) | `---` | note empty | ✅ browser `rule ends`, jsdom |
| — | empty opened line | `---` + an empty `<p>` | the line goes; the rule stays and the caret returns to `---|` | ✅ browser `rule ends` |
| — | drag along the rule | `alpha\n\n* * *\n\nomega` | the whole line is selected (empty text) and marked | ✅ browser `whole line`, `onContentMouseUp` |
| — | drag across rule from text | same | native selection spans the rule; marked `nb-hr-selected` | ✅ `onSelectionChange`, browser `rule selection` |
| S(block after) | ⌫ | `alpha\n\n---\n\ntext` | caret moves to `---|`; rule kept | ✅ `ruleForDeleteKey`, browser `rule ends` |
| S(block after) | ⌦ | same | rule **kept** (forward edit) | ✅ test `5219-5229` |
| E(block before) | ⌦ | `alpha\n\n---\n\ntext` | caret moves to `\|---`; rule kept | ✅ test `5233-5244` |
| E(block before) | ⌫ | same | rule kept | ✅ test `5246-5256` |
| root after rule | ⌫ | `---\n\ntext` | removed | ✅ test `5260-5269` |
| root before rule | ⌦ | `alpha\n\n---` | removed | ✅ test `5284-5293` |
| on a raw rule element | ⌫ **and** ⌦ | — | both remove (raw/nested fallback; a wrapped rule uses the two caret positions) | ✅ `ruleUnderCaret` |
| S(block after) | C | `---\n\n## Title` | new `<p>` inserted, heading intact | ✅ `openLineAtCaretRule`, tests `5331-5357` |
| S(block after) | ↵ | same | caret line `<p>` opened | ✅ tests `5362-5380`, `5480-5502` |
| root before rule | ⇧↵ | same | caret line on the rule's own side | ✅ test `5523-5534` |
| — | remove, keep user blank line | `alpha\n\n---\n\n\n\nomega` | blank line survives | ✅ test `5555-5570` |
| — | cross-block inline format over a rule | selection spanning blocks | **refused**, DOM unchanged | ✅ `toggleInline` guard, tests `5700-5744` |
| — | touched hr serialized | `---` | `* * *` | ⛔ canonicalizes dash style; §6 Q4 |
| — | nested rule `> ---` | `> ---` | native editing (not claimed) | ✅ `hrUnderClick` |

### 4.12 GFM tables

Protected block; rendered `<table>` with `<thead>` flattened into the first `tbody`
row on entry (`flattenTheads` `:1467-1482`). Canonical GFM output
`| a | b |\n| --- | --- |\n| 1 | 2 |` (`normalizeTablesForGfm` `:368-403`).
A headerless or caption/colgroup table is **rebuilt**, never emitted as `<table>`
(`PLAN.md`, tests `7306-7404`).

| Pos | Op | Before | After | Status |
|---|---|---|---|---|
| — | no edit | `\| a \| b \|\n\| --- \| --- \|\n\| 1 \| 2 \|` | byte-identical | ✅ tests `7724-7727` |
| cell M | C | `\| 1 \| 2 \|` | `\| 9 \| 2 \|` (edited cell) | ✅ test `7739-7748` |
| cell | G / heading / list | cell text | **refused** | ✅ `wrapBlock`/`toggleList` refuse `insideProtectedBlock` `:1243`, `:1280`; test `7123-7128` |
| cell E | ⇧↵ | `\| body \|` | `<p>` **after the whole table**, no new row | ✅ `insertLineBelow` climbs `:2401-2409`, tests `4729-4754` |
| cell E | ↵ | `\| body \|` | native line break **inside the cell** | ⚠ not specified; §6 Q8 |
| cell | ⌫ at cell start | first cell | rule kept, cell text intact | ✅ test `5386-5404` |
| multi-cell selection | ⌫ / ⌦ | selection crosses >1 cell | selected text cleared cell-by-cell; rows, columns, header kept; the outside part of a cell-to-paragraph selection is left (safe minimum); caret at the first affected cell | ✅ `deleteTableCellSelection` `hybrid.js`; browser test |
| multi-cell selection | Ctrl+X / Shift+Delete | selection crosses >1 cell | `beforeinput` claims `deleteByCut`, clears the cells AND deletes the selected gaps before/between/after the tables so the note matches the clipboard; rows, columns, header kept | ✅ `deleteTableSelectionGaps` `hybrid.js`; browser test |
| single-cell selection | ⌫ / ⌦ | selection inside one cell | engine-native intra-cell delete | ✅ browser test |
| guarded delete | context menu | header / header + one body row / one column | Delete row / Delete column is rendered disabled with the CAUSE ("The header row cannot be deleted", "A table needs a header and one body row", "A table needs at least one column"); the action uses the same predicate | ✅ `deleteRowBlockedReason` / `canDeleteColumn`; browser test |
| empty cell | save | `\|  \| 2 \|` | empty cell keeps its column; whitespace/`<br>`-only cells serialize as `\|  \|`, never a soft break | ✅ `BLANK_RULE_EXEMPT_TAGS` `:52-55`, `normalizeTablesForGfm` `:512`; test `6862-6872` |
| header row | delete | header | **refused** | ✅ `deleteRow` `:3729`, tests `7056-7079` |
| last col | delete | one column | **refused** | ✅ `deleteCol` `:3769`, tests `7089-7093` |
| header toggle | `table-header` | already has header | **refused** (never removes) | ✅ `toggleHeaderRow` `:3795`, test `7079` |
| row/col reorder | Alt+arrows / drag | merged cells | **refused** | ✅ `tableHasSpans` `:3835`, test `6781-6789` |
| row/col reorder | move | `\| A \|` etc. | th/td + align travel with nodes | ✅ `moveRow`/`moveCol` `:3842`/`:3863`, tests `6724-6750` |
| insert row/col | `+` | `\| 1 \| 2 \|` | new cell seeded `&nbsp;` | ✅ `:3713`, `:3753`, tests `6879-6920` |
| — | last body row `-` | 1 body row | aria-disabled, refused | ✅ test `6934-6939` |
| — | touched table | — | clean GFM, never `<table>` | ✅ tests `6930-6933`, `7368-7404` |
| cell contains a pipe | save, any cell | `\| x\|y \| z \|` in the file | the pipe carries an odd backslash run — still two cells, text `x` + pipe + `y` | ❌ today writes the pipe bare and reloads as three columns; Q20 |
| cell contains authored HTML with a pipe | save, any cell | `\| a <span>x\|y</span> \| z \|` | the pipe inside the tag text is escaped too | ❌ today the sentinel hides it from the escape; Q20 |
| caption / `colgroup` / `tfoot` | save, any cell | caption above the table, footer rows, column widths | caption as the paragraph before the table, `tfoot` rows as the last body rows, widths dropped | ✅ already implemented in `normalizeTablesForGfm`; verify only, and I10 surfaces the shape change (Q24) |
| raw `<table>` (one element) elsewhere in the note | edit a neighbour | raw table preserved, neighbours kept | neighbours byte-identical; splice stays aligned, table converted only when touched | ❌ today the whole file is re-serialized; Q22. A token rendering several elements still fails closed. |
| table boundary | `↵` / `⇧↵` after last row | — | new block after the table | ✅ test `5010-5038` |

#### 4.12.1 Cell caret positions

A caret inside a table cell is a *nested structure*, not a rule edge
(`caretDirectlyInTop` `:2138`, `NESTED_STRUCTURE_TAGS` `:2125-2128`).

| Pos | Op | Before | After | Status |
|---|---|---|---|---|
| cell S | C | `\| 1 \|` | prepends into the cell | ✅ native; rule is preserved |
| cell T | C | `\| 1 \|` | prepends into the cell text (no GFM "T" concept) | ✅ native |
| cell M/E | C | `\| 1 \|` | in-cell text edit | ✅ native |
| cell E | ⌦ | `\| 1 \|` | native forward edit; may merge with next cell | ⛔ unspecified; §6 Q8 |
| cell S | ⌫ | first cell | native; may merge into previous cell | ⛔ unspecified; §6 Q8 |
| cell | Tab | — | native focus move to next cell | 🌐 not claimed by `Tab` handler (only list items, `:2583`) |
| cell end | → | `\| a1 \| b1 \|` | caret to the next cell in the same row | ✅ hybrid handler |
| cell start | ← | `\| a1 \| b1 \|` | caret to the previous cell in the same row | ✅ hybrid handler |
| cell mid | ← / → | `\| b1 \|` | one character inside the cell | ✅ native (not claimed) |
| cell | ↑ / ↓ | `\| a1 \| b1 \|` row 1 | caret to the previous / next ROW, same column | ✅ hybrid handler |
| top row | ↑ | header row | caret leaves the table to the block above | ✅ hybrid handler |

**Arrow navigation within a table.** A contentEditable caret engine traverses a
table's cells in DOM order for *vertical* movement: `↑`/`↓` move to the
previous/next *cell* exactly like `←`/`→` instead of changing row (verified in
Chromium, independent of the table's `display` -- the app's
`.markdown-body table { display: block }` is not the cause and changing it does not
help). Hybrid mode claims the plain arrow keys (`onEnterKey`, `static/js/hybrid.js`)
and moves the caret to the spatially adjacent cell itself: `↑`/`↓` always cross a
row, `←`/`→` cross only at the cell's text edge so movement within the cell's own
text stays native, and no modifier chord is claimed (`Alt+←/→` reorder columns).
At a table edge the caret leaves to the nearest caret-holding block, or falls
through to the browser when there is none. These handlers move the caret only and
never touch the note. Pinned by the jsdom `hybrid table-nav` checks and the
real-browser `table-nav` checks in `tests/browser/test_hybrid_browser.js`.

### 4.13 Blank-line runs and gaps

A run of blank lines is a `space` token owned by the preceding block; carried raw
(`PLAN.md`).

| Op | Before | After | Status |
|---|---|---|---|
| edit a neighbour | `a\n\n\n\nb\n` | `a\n\n\n\nB edited\n` | ✅ test `7577-7579` |
| ⇧↵ adds a line | `one` | `one\n\n` | ✅ test `4585-4594` |
| rule-edge caret line | (empty, marked) | removed on save | ✅ `:417-421` |
| delete rule, keep user blank | `alpha\n\n---\n\n\n\nomega` | blank line kept | ✅ test `5555-5570` |
| trailing blank | `tail\n` | preserved, no NUL sentinel | ✅ tests `5688-5696` |
| blank run beside structural edit | `a\n\n\n\nb` + new block | **collapses** until Q1 | ✳ Q1: must preserve |

### 4.14 HTML comments and raw HTML

Rendered as comment nodes / raw elements. Carried as `raw` segments and **never
regenerated** (`PLAN.md`, the segment model at `hybrid.js`).

**Q10 is DECIDED and implemented:** raw HTML stays editable in place, and an edited
raw block writes back its own `outerHTML`. `markRawHtmlBlocks` marks authored
block-level elements at render time (renderer containers excluded), the turndown
rule stashes the markup behind a sentinel so the Markdown clean-up passes cannot
rewrite it, and `postProcessMarkdown` restores it. An untouched block still keeps
its original source bytes through the splice.

**Q21 closes the rest of the gap.** The existing rule covers only a top-level
block element. Two defects remain and are specified here:

- an authored **inline** element (`<kbd>`, `<mark>`, `<sup>`, `<span>`, `<u>`,
  `<ins>`, `<q>`, `<abbr>`, `<small>`, `<var>`, `<samp>`, `<cite>`, a sized
  `<img>`) is unwrapped to its text when the block is re-serialized;
- an authored **block** element nested in a blockquote, list item, heading, or
  cell is never marked, so it is unwrapped too.

**Provenance is the marker, not the tag.** `markRawHtmlBlocks` runs on every
render (enter, external change, AI patch, a rebuild) and sets `data-hybrid-authored`
on every source-rendered element Markdown cannot express. A clipboard wrapper,
an engine span, or any element inserted after the render is unmarked. Tag names
alone are not enough: a pasted `<span style="…">` and an authored one are the
same element, and only the source may be written back (Q9).

The keep rule is then an **explicit allow-list checked on a marked element**,
not a negative test. Turndown runs its built-in rules and `keep` after the added
rules, and the app itself emits `<span data-wikilink-raw>`; a negative filter
would either lose a sized `<img>` (the built-in image rule matches first) or
write an app span as HTML. The `addRule` matches: inline `kbd`, `mark`, `sup`,
`sub`, `span`, `u`, `ins`, `q`, `abbr`, `small`, `var`, `samp`, `cite`; nested
block `details`, `summary`, `div`, `section`, `figure`, `figcaption`, `aside`,
`dl`, `dt`, `dd`; `img`/`a` with any attribute Markdown cannot express; and a
Markdown block carrying an authored id. It is added **last** so it outranks the
built-in rules and the `paragraph` override; its filter excludes `data-wikilink*`
spans and `data-hybrid-raw-html` blocks, so each of those keeps its own rule.

Emission is context-sensitive. An **inline** element returns a no-newline
sentinel, so `press <kbd>Ctrl</kbd> and` stays one paragraph; a **marked
top-level block** keeps the existing `\n\n` sentinel form. Restoring the stash
verbatim at the same offset is what makes the round-trip exact. The markers are
never written.

Chrome stripping runs on a **clone** before emission, never on the live element:
removing `contenteditable` from a live atomic block would re-open it to the caret
mid-save. `stripHybridChrome(clone)` removes `contenteditable`, every
`data-hybrid-*` attribute except the two raw markers it needs to route the
element, `data-fence-lang`, highlight.js spans and the exact hljs
class/attribute set (`hljs`, `language-*` on the inner `code` is kept,
`data-highlighted` is not), the language pill, gesture classes, copy buttons,
caret `<br>`/`<p>`, and the zero-width placeholder. Heading ids are split:
an authored id restored from `data-nb-id` (`prepareTurndownClone` `:601-610`) is
kept; only a viewer-assigned id (`data-nb-slug` with no authored marker) is
removed. An unmarked element of an allow-listed tag is unwrapped by Turndown's
default, and the read-only key walk unwraps it the same way, so a paste never
produces a false mismatch.

| Op | Before | After | Status |
|---|---|---|---|
| edit a neighbour | `a\n\n<!-- keep -->\n\nb\n` | comment kept | ✅ test `7586-7603` |
| clean round-trip | `<!-- c -->\n\nbody\n` | byte-identical | ✅ corpus `7684` |
| paste rich HTML | — | list items become clean siblings; `style`/`class`/scripts stripped | ✅ `onPaste` (Q9, list path) |
| edit inside a raw element | `<div>block</div>` | `<div>block!</div>`: tag and attributes kept | ✅ `markRawHtmlBlocks` + raw-HTML rule; browser test |
| edit text beside inline HTML | `press <kbd>Ctrl</kbd> and <mark>this</mark>` | tags kept, text edit applied | ❌ today `press Ctrl and this`; Q21 |
| edit inside a quote holding `<details>` | `> <details><summary>m</summary>body</details>` | quote keeps the element | ❌ today `> mbody`; Q21 |
| edit a raw element's text | `<div>block</div>` + one keystroke | no `data-hybrid-*`, no `contenteditable`, no `hljs-*` span in the file | ❌ today the chrome leaks; Q21 |
| edit beside a sized image | `<img src="a.png" width="120">` | the tag and its attributes kept | ❌ today `![alt](a.png)`, size lost; Q21 |
| edit beside an authored link with `target` | `<a href="u" target="_blank">x</a>` | the tag and its attributes kept | ❌ today `[x](u)`; Q21 |

### 4.15 Special fenced blocks (`mermaid`, `wavedrom`, `math`/`katex`, `dot`/`graphviz`, `html-live`, plain `html`)

Rendered blocks are **atomic**: `contenteditable="false"` + `data-hybrid-atomic`
(`:1110-1113`), so the caret skips over them like an `<hr>`. Click-to-edit swaps in an
editable `<pre>` with a language pill. Round-trip is owned by `NB.blocks`
(`:477-478`); `math`/`katex` always write back as `math`
([markdown.md](markdown.md)), `dot`/`graphviz` as `dot`.

| Op | Before | After | Status |
|---|---|---|---|
| arrow-walk past rendered block | — | caret skips it; marked atomic | ✅ `markAtomicBlocks` `:1110`, test `8061-8065` |
| click rendered block | ` ```mermaid\ngraph TD\n``` ` | editable `<pre>` + pill | ✅ `editPluginSource` `:4080`, tests `5954-6013` |
| blur editing block | source | re-render container | ✅ tests `6030-6031`, `6161-6166` |
| edit source, save | `graph TD` | ` ```mermaid\ngraph TD\n``` ` | ✅ tests `6386-6400`, `8082-8086` |
| error block | bad source | ` ```mermaid ` + original source | ✅ tests `6485-6490` |
| ⇧↵ beside/inside | block | `<p>` **after** the top-level block | ✅ test `4914-4933` |
| G / heading inside | — | **refused** (protected) | ✅ `:1229` |
| no edit | any plugin block | fence byte-identical | ✅ tests `6420-6437` |
| `html-live` source `height` hint | comment line | preserved in fence | ✅ [markdown.md](markdown.md) |
| pasting into the click-to-edit `<pre>` | — | remains plain text, never elements | ✅ §6 Q9 |

### 4.16 Inline constructs

Rendered inline elements inside a block. Live rules fire on the **closing
delimiter at the caret in a single text node** (`INLINE_RULES` `hybrid.js`,
`applyInlineRules` `hybrid.js`). Keyboard toggles: `Ctrl/Cmd+B` `strong`,
`Ctrl/Cmd+I` `em`, `Ctrl+Shift+X` `del`, `Ctrl+Shift+C` `code` (`:2482-2521`,
`toggleInline` `:1705`). Canonical outputs: `a **b** c`, `a *b*`, `a ~b~`
(strikethrough via the GFM plugin), `` a `b c` ``, `[x](u)`, `![a](s)`,
`[[Target|label]]` (`hybrid.js`).

| Construct | Position | Op | Before | After | Status |
|---|---|---|---|---|---|
| `**bold**` | T | type `**bold**` | `` | `<strong>bold</strong>` → `**bold**` | ✅ tests `4396-4404` |
| `**bold**` | M | Ctrl+B on selection | `a b c` (b selected) | `a **b** c` | ✅ tests `4506-4511` |
| `**bold**` | M | Ctrl+B again | `a **b** c` | `a b c` (unwrapped) | ✅ tests `4513-4522` |
| `*italic*` | T | type | `` | `<em>italic</em>` | ✅ `:1560` |
| `_italic_` | T | type | `` | new live rule | ✳ Q5: rule to be added |
| `~~strike~~` | T | type | `` | `<del>` → `~b~` | ✅ `:1563` |
| `` `code` `` | T | type | `` | `<code>` → `` `code` `` | ✅ `:1564`, tests `4406-4409` |
| whitespace code | — | save | `` `   ` `` | `` `   ` `` preserved | ✅ `CODE_SPACE_SENTINEL` `:81`, tests `7168-7170` |
| `[link](url)` | — | edit-bar Link | selection | `[sel](url)` | ✅ `:2697-2701` |
| `![image](src)` | — | edit-bar Image | selection | `![sel](src)` | ✅ `:2702-2706`; standalone image survives `6997-7003` |
| autolink | — | no edit | `<http://x>` | untouched bytes kept | ✅; edited canonicalizes to `[url](url)` |
| `[[wikilink]]` | T | type `[[` | `` | new live rule | ✳ Q5: rule to be added |
| `[[wikilink]]` | — | no edit | `[[b]]` | `[[b]]` | ✅ tests `5620-5625` |
| `[[Target\|label]]` | — | no edit | `[[b\|File B]]` | `[[b\|File B]]` | ✅ test `5620-5625` |
| entity `&nbsp;` | — | save | `a&nbsp;b` | NBSP preserved | ⚠ verify save-side `&nbsp;` |
| literal `#` | S | type `#` no space | `` | `\#` | ✅ escape `vendor:738`, test `4414-4417` |
| literal `*` | M | type `*` | `a` | `a\*` | ✅ escape `vendor:734` |
| literal `_` | M | type `_` | `a` | `a\_` | ✅ escape `vendor:744` |
| literal `[` | M | type `[` | `a` | `a\[` | ✅ escape `vendor:741` |
| leading digit | S | type `1. x` | `` | `1\. x` | ✅ escape `vendor:745` |
| escaped asterisk | — | no edit | `literal \*not em\* text` | survives as text | ✅ test `7999-8001` |
| authored inline HTML | M | type in the same paragraph | `a <kbd>Ctrl</kbd> b` | tags kept; text edit applied | ❌ today unwrapped to `a Ctrl b`; Q21 |
| sized image | M | type in the same paragraph | `<img src="a.png" width="120" height="80">` | tag kept with its attributes | ❌ today `![alt](a.png)`; Q21 |
| inline over 2 blocks | F | Ctrl+B spanning blocks | `p1…p2…` | refused, unchanged (toast) | ✅ §6 Q11 |

#### 4.16.1 Inline rule boundary conditions

- The trigger must be inside **one text node** (`node.nodeType === TEXT_NODE`
  `hybrid.js`); a delimiter split across nodes does not convert.
- `**bold**` requires a non-space first inner char and no `*` inside
  (`:1559`); `*italic*` uses lookarounds so it does not match `**`.
- Inline rules never fire in a fence or plugin editor (`:1650-1651`).
- `_italic_`, `+ ` bullets, `1) ` ordered lists, and `[[wikilinks]]` are **to be
  added** (Q5).

---

## 5. Cross-cutting rules

These apply to every construct and override a per-construct row on conflict.

### 5.1 Enter versus Shift+Enter

Word-like meaning (goal G1 + G4b): **`Enter` starts a new line; `Shift+Enter`
breaks inside the current line.** Both must save as clean Markdown, and one press
is exactly one break (invariant I9).

- **`Enter`** = "start the next block, or continue this construct": a new
  paragraph, a new list item, a new quote line, the fence's own newline. It saves
  as the construct's own continuation or as one blank line between blocks — never
  as a `<br>`, never as several newlines. At the very start of a list item
  (before its first character; for a task item, just after the checkbox) the
  new item opens **above** the caret item (`insertEmptyListItemAbove` for plain
  items, the task branch of `onEnterKey` for checkboxes), and the caret stays at
  the start of the original item's text, now below the blank (the position a
  newline at the caret leaves the cursor in a text editor); in the middle of an
  item the text splits at the caret
  (a task item's second half is repaired with its own checkbox); at the content
  end the next item continues below. Claimed
  exceptions: a ` ``` `-only
  paragraph converts to a code block (`:2601-2616`); an **empty list item**
  outdents to a paragraph (`:2619-2643`); at a horizontal-rule edge it opens a
  fresh line (`openLineAtCaretRule` `:4329`).
- **`Shift+Enter`** = a new line out of the current block, decided in §6 Q15. It
  inserts an empty new top-level block *after this block* (`insertLineBelow`):
  climb to the top-level ancestor and insert a `<p>` after it, so the container is
  never extended (no second quote line, no second list item, no table row, no
  swallowed fence break). The inserted line carries `data-hybrid-caret` and is
  dropped on save while empty. It is deliberately not an in-block `<br>`.
- At a rule edge both keys open the line on the caret's own side
  (`openLineAtCaretRule` `:4329`).

Verified saved bytes (vendored Turndown, `codeBlockStyle:"fenced"`):

| DOM after the edit | Saved Markdown | Break count |
|---|---|---|
| `<p>a<br>b</p>` | `a  \nb` | one (soft) |
| `<p>a</p><p>b</p>` | `a\n\nb` | one (block) |
| `<p>a<br><br>b</p>` | `a  \n  \nb` | two (soft) |
| root `a<br>b` | `a  \nb` | one (soft) |

A literal `<br>` never reaches the file from these paths.

### 5.2 How a block merges with a neighbour

Word-like meaning (goal G1): `Backspace` at the start of a line joins it to the
line above; `Delete` at the end of a line pulls the line below up. No word is
lost, and the file stays clean Markdown.

The horizontal rule (`ruleForDeleteKey` `:4010`: `Delete` deletes forward,
`Backspace` backward), atomic plugin/fence blocks, and task-item edges have
specified merge models. For **all other blocks** the merge is the browser's
native `contentEditable` behavior, which is not specified or tested. The
intended spec, proposed here:

1. `Backspace` at **S** of block *B* removes *B*'s marker and joins *B*'s content
   to the end of the previous block *A*'s content, preserving both texts; the
   merged block keeps *A*'s type. If *A* is a heading and *B* a paragraph, the
   result is one paragraph containing both texts (no word lost).
2. `Delete` at **E** of block *A* joins *B* into *A* symmetrically.
3. Merging a list item into a preceding paragraph (or vice versa) collapses the
   list structure only for the merged item; the rest of the list stays. At a
   list boundary a forward `Delete` is guarded instead: before a list with two
   or more items it is refused, so the first item keeps its type; a one-item
   list merges and the list goes with it; a task checkbox is dropped, never
   stranded; a child that carries its own block content is refused; and a task
   item with a next sibling keeps the task merge, which runs first
   (`listForwardDeleteBoundary`).
4. A merge that would leave a construct with a required marker but no content
   (a table with no rows, a zero-column table) is refused, as the existing table
   guards already do (`:3729`, `:3769`).
5. Byte preservation of the neighbour applies as a Q1 consequence — see §5.5.

The edges where the engine cannot merge safely are implemented:

- **Atomic block.** A rendered plugin container (or a raw `<pre>` that is not
  being edited) is one character. The caret must sit DIRECTLY in the
  neighbouring top-level block (not in a nested list, table, or quote);
  Backspace at that block's start, or Delete at its end, claims the key,
  removes the container and its fence source, and moves the caret to the
  neighbouring block's edge. An element-boundary caret at the block's true
  start counts, and a leading image or other zero-size void is content, so the
  key deletes that character instead. The two text blocks are *not* joined.
  (`atomicBlockForDeleteKey` `:4113`).
- **Task item.** A checkbox is a marker, not content, so the engine's merge
  either no-ops or corrupts the neighbour. Backspace at the item's content start
  joins its content (inline markup preserved) to the previous sibling item; a
  nested list's first item joins its parent item, and a top-level list's first
  item joins the preceding top-level block. Delete at the content end pulls the
  next sibling's content in and drops that item's checkbox. Nested lists and
  extra paragraphs travel after the target's own content. Plain list items keep
  the native merge (`mergeTaskItemAtEdge`).
- **List boundary.** A forward Delete at the end of a top-level paragraph or
  heading, or of a list item's own content before its nested list, would pull
  the list's first item into the block and delete its list type while the rest
  of the list stays. The key is refused for two or more items and for a child
  that carries its own block content (a nested list, a second paragraph); a
  one-item list merges cleanly (its content joins the target, the list goes, a
  task checkbox is dropped). The task-item merge above runs first, so a task
  item with a next sibling still merges that sibling. An empty top-level
  paragraph before the list is deleted rather than refused, since it has no
  type to protect (an empty heading or quote line is claimed by the marker
  strip first). An empty item inside a multi-item list is removed as a line on
  Delete or Backspace (`removeEmptyListItem`), so the key never splits one list
  in two; a stray `<hr>` under the emptied item goes with the line, and a
  one-item empty list keeps the marker-strip result.
  `listForwardDeleteBoundary` / `joinSingleItemListForward`.
- **Blank line.** An empty paragraph is a line, not a block: Delete and
  Backspace on it remove that line and put the caret at the end of the nearest
  line above (at the start of the next line when the blank line is the first
  block). The claim runs before the rule and atomic claims, so a rule, fence,
  table, or heading beside the blank line is never consumed; the engine would
  otherwise keep the line and pull the block below into it, losing that
  block's type (a heading's `##`, a rule). A formatted empty line is peeled by
  the marker strip first and removed by the next press (`blankLineAtCaret` /
  `removeBlankLineAtCaret`).
- **Whole note.** Ctrl+A + Delete/Backspace, Ctrl+X, or Shift+Delete over the
  entire note replaces the root with one `p[data-hybrid-caret="1"]`, so the next
  typed character is plain text and an empty save never emits a stray heading
  marker. Coverage is decided from the first/last top-level ELEMENT positions,
  so an empty heading or list item before the selected text is still outside a
  partial selection. Cut runs through `beforeinput` (`deleteByCut`); a
  multi-cell table selection still goes to the table handler first
  (`selectionCoversNote` `:4206` / `clearNoteToParagraph` `:4249`).

One browser artifact is normalized: Chromium wraps the text it carries across a
merge in a presentational `<span style="font-size: …">` copied from the source
block, so joining a second heading into a title rendered the moved words a size
bigger inside it (and repeated splits/joins compounded it). Hybrid has no span
formatting, so `normalizeEngineSpans` (`hybrid.js`) clears an inline
font-size/font-weight on a class-less, id-less span in the caret's block. The
saved bytes are unchanged (Turndown discards the span either way); this fixes the
live view. Verified in Chromium.

Status: ⛔ general paragraph/heading/list/quote merges (1–4) are still the
browser's native behavior and unasserted. The atomic-block and task-item edges
above are implemented and covered in `test_block_edit_browser.js`.

### 5.3 Creating a new block

- New block type defaults to `<p>`; `defaultParagraphSeparator` is set to `p` on
  entry (`:3261`).
- `Shift+Enter` and rule-edge `Enter` insert a `<p>` via `insertEmptyBlock` /
  `insertEmptyBlockAround` (`:1964` / `:1973`) — deliberately not `execCommand`
  (`:1958-1967`).
- The new block is inserted **after the block the caret is in**, not after the
  container's last child, except at a root caret, where the caret offset decides
  (`:2415-2440`).
- A new empty `<p>` serializes to a blank line and is dropped while it carries
  `data-hybrid-caret` (`:417-421`).

### 5.4 Escaping literal syntax characters

Text emitted from an **edited** block is escaped by Turndown's `escape`
(`vendor:732-746`, `:867-869`): `\`, `*`, `_`, `` ` ``, `[`, `]`, leading `-`,
`+ `, `=`, `#`, `~~~`, `>`, and leading `1. `. Escaping applies to text nodes not
inside code (`node.isCode`, `:889`). Escaping does **not** apply to untouched
blocks, whose bytes are carried raw. The rule, stated once:

> If the user typed or now has literal syntax characters as *text*, they are
> escaped on save; if the user did not touch the block, its original bytes —
> escaped or not — are preserved.

### 5.5 Write-back splice

- `spliceSave` re-serializes only blocks whose content hash changed; all other
  `block`/`gap`/`raw` raws are emitted verbatim (`hybrid.js`).
- The hash covers tags, non-chrome attributes, text, comments, and
  `input.checked`; it strips `contenteditable`, `data-hybrid-*`, heading ids, and
  the zero-width-space placeholder (`isHashStrippedAttr` `:707`,
  `canonicalSubtree` `:714`).
- Plugin container subtrees are hashed by **fence source**, not rendered pixels
  (`PLAN.md`).
- **Q1 (decided, implemented):** an element-count change no longer forces
  whole-file regeneration. `structuralSplice` (`:986`) matches the current top-level
  elements to baseline blocks **by content hash from both ends**: the unchanged
  prefix and suffix emit their original source bytes, and only the contiguous
  changed middle is re-serialized (a reorder re-serializes just the reordered
  region). Verified in Chromium and jsdom.
- Root-level text/comment count still guards the aux nodes (`:901`).
- **Q22 (decided, not implemented):** a raw HTML token that renders exactly one
  top-level element is aligned like any other block, including a raw `<table>`.
  `htmlTokenElementCount(raw)` stops special-casing a table: it parses the token
  raw with marked into a detached holder and returns `1` when the raw renders
  exactly one element, `0` for a comment. A token that renders zero or several
  elements (adjacent raw blocks in one token) yields no count, so `buildAlignment`
  returns `null` and the whole document falls back to whole-DOM serialization, as
  today. That fallback canonicalizes but cannot lose or resurrect content; a
  per-element source span is the follow-up if multi-element tokens ever matter.
  `spliceSave` keeps its one-element-per-token slot model.
- **Amendment 2026-12-20 — top-level reorder (the layout editor).** `spliceSave`
  gains a permutation branch before the count check: when the current top-level
  elements are a permutation of the baseline, each unchanged block emits its
  baseline **core** bytes (its `raw` minus the trailing newline run) in the new
  order, joined by one blank line (`SEGMENT_SEPARATOR`), with the baseline's
  leading gap and EOF suffix preserved; the candidate is verified with
  `verifySavedRender` against the intended live order before the move/write. A
  non-reorderable baseline (a top-level `def` token, a zero-element `html`
  token, `blockHashes` null, a caret placeholder, a zero-byte top block, aux
  drift) is refused at the window's entry instead of falling back to whole-DOM
  serialization; duplicate keys are matched by node identity and unresolved
  ambiguity refuses (`TopLevelReorderError`). Explicit save/exit callers route
  that throw to `handleSerializeFailure()` (`hybrid.js:10801-10811`), which
  opens the exit dialog in its `failure` mode: the reason is shown, Save is
  unavailable, Discard and revert runs `discardAndExit()`, and Keep editing
  returns focus and the caret range to the note (§5.6.1). Autosave pauses with
  one toast per poisoned state ([layout-editor.md](layout-editor.md) §3.1).
  Non-reorder edits keep the existing same-count and `structuralSplice` paths
  unchanged. Mechanism: [layout-editor.md](layout-editor.md) §3, and §5.6.1
  here for the dialog that carries the escape.

### 5.6 No-op, exit, and undo

- A save whose output equals `sessionSerialized` or `sessionSource` writes nothing
  (`isNoOpMarkdown`).
- A serialization throw (`TopLevelReorderError` or any serializer failure) on an
  explicit save/exit path is a recoverable failure, not a trap: `save()`/`onSave`,
  `onClose`/`closeSession`, `exitForModeChange`, and `commitForTabSwitch` route to
  `handleSerializeFailure()` (`hybrid.js:10801-10811`), which opens the exit
  dialog's `failure` mode (§5.6.1). It shows the failure (e.g. `Top-level reorder
  refused: …`) and notes Ctrl/Cmd+Z may undo the last structural change, with Save
  unavailable; Discard and revert discards unsaved changes, reverts to the note as
  currently saved on disk, and exits; Keep editing keeps editing and returns focus
  and the caret range to the note. Revert runs `discardAndExit()`
  (`hybrid.js:10758-10795`), which never serializes and never POSTs: it cancels
  pending timers, awaits an in-flight autosave, GETs the current file bytes
  (falling back to `NB.viewer.getSavedContent(path)`, then `diskBaselineBytes()`),
  closes the table editor modal, sets the viewer cache baseline with
  `NB.viewer.setSavedBaseline(path, content, mtime)` (no watcher self-save window),
  clears `exitRenderNotice`, and calls `exit(false)`. Edits already autosaved
  remain; only unsaved edits are discarded. Every exit prompt is the body dialog
  `#edit-exit-dialog` (§5.6.1), not `window.confirm()`. `commitForTabSwitch`
  proceeds with the switch after an accepted discard and returns `false` on
  Keep editing. A POST/network save failure still alerts `Save failed: …` and keeps
  the editor dirty with edits intact; it never offers discard. `flushAutosave` does
  not prompt: a serialization throw warns and shows one toast `Autosave paused —
  this change can't be saved. Use Revert to discard it.` per poisoned state
  (the copy is owned by [`../ui/edit-exit-dialog.md`](../ui/edit-exit-dialog.md)
  §4.6)
  (`hybrid.js:9433-9434`, `:9488-9491`), while a POST failure warns silently
  (`:9506-9510`).
- `enter()` rolls back to preview (`exit(false)`) if baseline/serialization setup
  throws, instead of leaving a half-initialized active editor. `exit()` closes the
  table editor modal if open.
- The explicit exit paths do not trust `dirty`. `onClose` and
  `commitForTabSwitch` call `pendingMarkdown()`: it serializes the live DOM and
  returns the bytes only when they differ from the baseline. `onInput` also
  marks dirty synchronously (`markDirty`), so the flag, the autosave arm, and
  the generation guard are current before the 50 ms UI debounce fires. A Close
  or tab switch clicked between a keystroke and that debounce therefore still
  writes (or stashes) the edit. `onClose` re-serializes after each successful
  write and writes again for bytes typed during the POST, up to
  `EXIT_SAVE_MAX_ATTEMPTS`. Close/Done asks in the exit dialog (§5.6.1): Save
  and exit, Discard and revert, Keep editing. Mode switch with autosave off asks
  the same three; with autosave on it saves and exits. A failed POST stays in the
  editor with the edits intact.
- `doSave` opens the watcher's self-save window before the POST and records the
  bytes in `writeInFlight` until it resolves. The external-change handler
  compares the fresh content against `sessionSource` and `writeInFlight` before
  prompting, so a poll or native-observer echo of our own write is never shown
  as a conflict. A genuine change while dirty prompts; Cancel keeps the buffer
  and emits `viewer:conflict`, OK re-renders, rebases, and refreshes the cache.
- In source mode `viewer.save()` exposes the in-flight write and `closeEdit()`
  awaits it before checking `isDirty`, so Save-then-Close does not prompt to
  discard bytes that are already being written.
- Undo/redo restore whole-DOM snapshots (`restoreSnapshot`); node
  identity is deliberately not relied upon (`PLAN.md`). A snapshot that
  restores an in-place fence re-wires it but leaves the caret beside it, so the
  next Ctrl+Z stays hybrid's own undo instead of the rebuilt editor's empty
  native stack. The splice baseline is
  re-seated only on enter, after a write, and on external change
  (`rebaseSession`); undo relies on the hash/count checks, not a
  rebase.

### 5.6.1 The exit dialog: suspension, single flight, discard

Hybrid's exit prompts move from native `window.confirm()` to one body dialog,
`#edit-exit-dialog` (`static/js/edit-exit-dialog.js`, `NB.editExitDialog`), in
the same overlay family as `#link-dialog` (§5.9): markup after `#link-dialog` in
`templates/index.html`, a deferred script after `link-dialog.js`. The surface,
its buttons and all copy are [`../ui/edit-exit-dialog.md`](../ui/edit-exit-dialog.md);
this subsection is the mechanism only.

A native confirm blocked the event loop while it was up: no timer fired, no
listener ran, no second flow could start, and the prompt could only say yes/no.
An async body dialog blocks nothing. While the user reads it, every hybrid timer
still runs — the autosave idle timer and the hard-dirty cap
(`armAutosave` `hybrid.js:9465-9475`), the history coalesce
(`:9308-9315`), the input debounce, the rule timer — the document-capture
activity listeners re-arm autosave on every event (`:9535-9537`), and a second
Close, Save or Ctrl+S can arrive. Three mechanisms replace what blocking gave
for free: **autosave suspension**, **one single-flight guard**, **one discard
implementation**. Everything else in §5.6 is unchanged.

```mermaid
stateDiagram-v2
  [*] --> Flow: save / Close / mode switch / tab close / revert
  Flow --> Exit: clean session (no dialog)
  Flow --> Dialog: dirty or serialization throw<br/>suspend autosave, hold exitFlow
  Dialog --> Exit: "save" ("exit" mode only) → doSave → exit
  Dialog --> Discard: "discard"
  Dialog --> Flow: "cancel" → resume autosave, restore range, release exitFlow
  Discard --> Exit: discardAndExit() → GET → setSavedBaseline → exit(false)
  Exit --> [*]
```

**The module contract.**

| Mode | Opened by | Buttons | `onResult` values offered |
| --- | --- | --- | --- |
| `exit` | Close/Done, mode switch with autosave off, tab close | Save and exit / Discard and revert / Keep editing | `"save"`, `"discard"`, `"cancel"` |
| `failure` | `handleSerializeFailure()` (`hybrid.js:10801-10811`) | reason shown, Save unavailable / Discard and revert / Keep editing | `"discard"`, `"cancel"` |
| `revert` | `#revert-edit-btn` → `NB.hybrid.revert()` | Discard and revert / Keep editing | `"discard"`, `"cancel"` |

`NB.editExitDialog.open({ mode, path, reason, onResult })` resolves by calling
`onResult(result)` **exactly once**, with `result ∈ {"save", "discard", "cancel"}`;
`close(silent)` is the teardown call. `open()` returns `false` (and calls nothing)
when it refuses to open (see §4). Every `onResult` handler's first statement
re-checks `active && activePath === path` (§4).

**1. Autosave suspension.**

| Step | `autosaveSuspended` | Timers | Where |
| --- | --- | --- | --- |
| Session idle | `false` | idle timer re-armed by every activity event (`hybrid.js:9535-9537`) | — |
| Flow opens the dialog | `true`, in the same synchronous block as `open()` — no `await` between the flag write and the dialog being visible | `clearAutosaveTimers()` (`:9458-9463`) | the flow's open helper; `suspendAutosave()` |
| Dialog open | `true` | none; `armAutosave()` returns at its new first guard (`:9466`), `flushAutosave()` at its first guard after `clearAutosaveTimers()` (`:9479`) | — |
| User answers Keep editing, or the dialog is refused/displaced | `false` | `armAutosave()` when `active && dirty`, so a dirty session is not stranded without a timer | the flow, on `"cancel"` |
| User answers Save and exit | stays `true` | `exit()` → `cancelAutosave()` (`:10219`); `resetDirty()` → `clearAutosaveTimers()` (`:9260`) | session ends; flag reset in `exit()` beside `autosavePausedNotified = false` (`:10322`) |
| User answers Discard and revert | stays `true` | `cancelPendingEditWork()` (`:10764`, again `:10789`) | `discardAndExit()` → `exit(false)` |
| A chosen result **does not end the session** (POST-failure alert `:10935` / `:10997`, exit retry loop exhausted `:11007`, `discardAndExit()` resolving `false` while `active` `:10760`, `:10791`) | `false` | `armAutosave()` when `active && dirty` | `endExitFlow()` in the flow's `finally` |
| Flow that never opens a dialog (autosave-on silent save, draft stash with autosave off, force close) | `false` | unchanged | `commitForTabSwitch` `:11032-11067`, `exitForModeChange` with autosave on `:10985`, `tabs.close` `force` |

**Clearing rule — no stranded session.** `autosaveSuspended` and `exitFlow` are
not cleared by `"cancel"` alone. One helper, `endExitFlow()`, clears
`autosaveSuspended`, re-arms autosave (`armAutosave()`, `:9465`) when
`active && dirty`, and releases `exitFlow`. Every flow calls it in a `finally`
for any path that leaves the session active: Keep editing; a refused or
displaced open; a save that does not end the session (the POST-failure alerts at
`:10935`, `:10997`, the exhausted exit retry loop at `:11007`, and a
`discardAndExit()` that resolves `false` while `active`); and a failed
mode-change save. `exit()` resets the flag unconditionally in its teardown
(`:10322`). Invariant: a dirty, active session never has
`autosaveSuspended === true` unless a dialog is open or a discard is in flight;
otherwise the session has the gate at `:9466` and `:9479` with no timer and no
save path at all.

Where the gate must sit: **in `armAutosave()` and `flushAutosave()`**, not in
the callers. The capture-phase activity listeners are registered on `document`
for eight event types (`hybrid.js:9429-9432`, `:9535-9537`) and call `armAutosave`
directly, so a gate in `onContentChange()` would be undone by the next
`mousemove` while the dialog is up. `flushForHiddenTab()` (`:9523-9529`) reaches
the same gate because it calls `flushAutosave()`.

**Invariant: between the moment a flow sets `autosaveSuspended` and the moment
it clears it or the session exits, no `doSave` starts.** `doSave`
(`hybrid.js:10657`) has six callers: the autosave `flushAutosave` (`:9503`) and
the explicit paths — `exit` (`:10251`), `save` (`:10866`), `closeSession`
(`:10933`), `exitForModeChange` (`:10995`), `commitForTabSwitch` (`:11050`).
The suspension gate closes the first; the single-flight guard (§2) closes the
others. Without the first gate an autosave fired while the dialog waits writes
the edits the user then chooses to discard, and `discardAndExit()`'s GET
(`:10771`) reads back those just-written bytes: discarding becomes saving.

A POST already in flight when the dialog opens is **not** cancelled:
`awaitPendingAutosave()` (`:9551-9554`) settles it before any serialization or
discard, and its bytes are on disk. That is the existing rule — edits already
autosaved remain, only unsaved edits are discarded (§5.6).

**2. Single flight.**

| Flag | Declared | Set | Cleared | What it stops |
| --- | --- | --- | --- | --- |
| `exitFlow` (new) | beside `exitInFlight` (`hybrid.js:405`) | at each exit flow's entry, before its first `await` | the flow's `finally` | a second flow: no second dialog, no second serialize, no second POST |
| `exitInFlight` (existing, `:405`) | | inside `onClose` (`:10887`) and `exitForModeChange` (`:10966`) | their `finally` | the same exit POSTed twice |
| `discardInFlight` (existing, `:408`) | | `discardAndExit()` (`:10761`), synchronously before its first `await` | its `finally` (`:10793`) | a second discard, and `handleSerializeFailure()` (`:10802`) re-entering during a discard |

`exitFlow` spans the whole flow, including the dialog wait and the discard's
`NB.api.getFile()` await, so a Close or tab switch landing in the post-dialog
window cannot serialize or save the DOM that is about to be discarded.

| Caller | Guard today | New guard | Return when declined |
| --- | --- | --- | --- |
| `onSave` / `save()` (`hybrid.js:10813-10875`) | none | `if (!active \|\| exitFlow) return false;` — **checks only, does not hold `exitFlow` for its own POST** | `false` — no serialize, no POST, no alert |
| `onClose` (`:10880-10893`) / `closeSession` (`:10895`) | `if (!active \|\| exitInFlight) return;` (`:10886`) | `\|\| exitFlow`, and `onClose` resolves `true` only when the session exited | `false` (session stays); `requestExit({ onClosed })` calls `onClosed` only on `true` |
| `exitForModeChange()` (`:10963-11013`) | `exitInFlight` (`:10965`) | `\|\| exitFlow` | `false` |
| `commitForTabSwitch()` (`:11032-11067`) | none | `if (exitFlow) return false;` | `false` — the switch aborts |
| `revert()` (new) | — | `if (!active \|\| exitFlow) return false;` | `false` |

`exitFlow` is set at flow entry (and by `handleSerializeFailure()` before it
opens the failure dialog), not at dialog open, so a second `save()` landing while
the failure dialog is up is declined before it serializes. `save()` itself never
sets `exitFlow` for the duration of its POST: a Close/Done or tab switch clicked
during an explicit Save keeps today's behaviour (it serializes the live DOM and
its write is the last one; `exitForModeChange` and `closeSession` await
`awaitPendingAutosave()` only, as before) — a new silent decline there would be
a regression.

**One prompt for overlapping requests stays one.** The existing contract —
`tests/dom/test_dom.js:26627`, "overlapping save during discard prompts once" —
held because `handleSerializeFailure()` returns `false` while `discardInFlight`
(`hybrid.js:10802`). With `exitFlow` the overlapping `save()` returns at its
first guard, so the flow opens one dialog and issues one `getFile`
(`:10771`). `handleSerializeFailure`'s `discardInFlight` check stays as the
inner backstop.

**3. One discard implementation.** Every "Discard and revert" calls
`discardAndExit()` (`hybrid.js:10758-10795`). None calls `exit(false)` straight
from the viewer cache.

| Trigger | Before | Now |
| --- | --- | --- |
| Close/Done, decline | confirm Cancel broke the save loop (`:10930`) and fell to `await exit(false)` (`:10947`) — preview re-rendered from the viewer cache | dialog `"discard"` → `discardAndExit()` |
| Serialization failure, OK | `confirm` OK → `discardAndExit()` (`:10810`) | failure dialog `"discard"` → `discardAndExit()` |
| `#revert-edit-btn` | — (new) | revert dialog `"discard"` → `discardAndExit()` |
| Tab close, dirty hybrid tab | native confirm (`tabs.js:1043`), then `NB.hybrid.exit(false)` (`tabs.js:1057`) — cache render, no disk read | dialog `"discard"` → `discardAndExit()`, close proceeds only on `true` |
| Tab switch with autosave off | draft stash (`:11061-11065`) — not a discard | unchanged |
| Force close (`tabs.close` `force`, delete, bulk close `tabs.js:1668`, `clearAll` `tabs.js:1679`) | `exit(false)` | unchanged: silent, no dialog, no disk read |

**Behaviour change.** Close's discard now re-reads disk. `discardAndExit()`
GETs the file (`:10771`), falls back to `NB.viewer.getSavedContent(path)`
(`:10779`) then `diskBaselineBytes()` (`:10782`), writes the cache baseline
through `NB.viewer.setSavedBaseline` (`:10785`) with no watcher self-save window,
clears `exitRenderNotice` and `pendingVerify` (`:10787-10788`), and calls
`exit(false)` (`:10790`). A note changed externally while hybrid was open is now
picked up by a Close-discard instead of being re-rendered from a stale cache.

**Return value.** `discardAndExit()` resolves `!active` (`:10791`): `true` only
after `exit(false)` has cleared `active` (`:10323`). A caller that continues a
flow after a discard — tab switch (`:11039`), tab close, mode switch — proceeds
only on `true`. Its `discardInFlight` early return (`:10760`) stays.

**The note is read-only for the discard.** The dialog closes before the flow
continues (`NB.dialog.close` clears inert synchronously), and `discardAndExit()`
then awaits the file GET (`:10771`) before `exit(false)`. On `"discard"` the flow
synchronously sets `contenteditable="false"` on `#viewer-content` before that
first await; a keystroke landing in the GET window would otherwise be accepted
into a DOM that `exit(false)` is about to replace, with `autosaveSuspended`
preventing any save of it. `exit()` removes the attribute as today (`:10278`).
When `discardAndExit()` resolves `false` while the session stays active, the
flow restores `contenteditable="true"` and the range in `endExitFlow()` (the
Keep editing path).

**An external change is deferred while the dialog waits.** The watcher handler
(`hybrid.js:13064-13108`) checks `exitFlow`/`autosaveSuspended` before prompting:
a change detected while an exit flow holds the dialog or a discard is in flight
is recorded as pending (no native confirm over the dialog, no re-render that
would move the bytes under the dialog) and its normal prompt runs after
`endExitFlow()` when the session stays active. On `"save"` the flow serializes
**after** the answer, not before: `closeSession`, `exitForModeChange` and the tab
close call `pendingMarkdown()` in the `"save"` branch. If the user meanwhile
accepted an external reload (DOM re-rendered, dirty reset, `:13082-13089`), that
call returns `null` and the flow exits on the reloaded bytes instead of POSTing
the pre-dialog snapshot over the accepted change.

**4. Dialog lifetime and teardown.**

- **Closed before the first await.** `exit()` calls
  `NB.editExitDialog.close(true)` in its synchronous head, beside
  `closeTableEditorIfOpen()` (`hybrid.js:10211`) and `NB.linkDialog.close(true)`
  (`:10212`), before `setDebugPane(false)` (`:10216`) and before
  `await awaitPendingAutosave()` (`:10228`). Any path that tears the session down
  therefore closes the dialog before awaiting: auth lock `tabs.clearAll()` →
  `NB.hybrid.exit(false)` (`tabs.js:1679`), a special-tab activation
  (`viewer.js:1193-1196`), a recover-failure rollback (`viewer.js:225-227`).
- **Staleness and the session epoch.** `exit()` increments a `sessionEpoch`
  counter in its synchronous head (before `close(true)`), and the flow captures
  it at entry. Every `onResult` re-checks `active && activePath === path &&
  sessionEpoch === captured`. This matters because `active` is **still true**
  through most of `exit()`: `active = false` is only at `:10323`, after the
  awaits. Teardown therefore does not rely on that re-check: see the next
  bullet — the dialog is never answered on teardown.
- **Ownership.** `NB.dialog` holds one active overlay, and `open()` on a
  different overlay **replaces** it without closing the old one: it disconnects
  the observer, removes the old overlay's keydown listener, clears inert, and
  installs the new overlay (`dialog.js:88-99`). The displaced overlay stays
  visible and is no longer the owner. Rules:
  1. `open()` refuses while `NB.dialog.isOpen()` (`dialog.js:129-133`) is true
     for a different overlay: it returns `false`, shows nothing and calls no
     `onResult`; the flow treats that as Keep editing (resume autosave, release
     `exitFlow`, return its declined value).
  2. `NB.dialog` gains one accessor, `isOwner(overlay)` →
     `!!(active && active.overlay === overlay)`, beside `isOpen()`
     (`dialog.js:129-133`), because `isOpen()` cannot tell whose overlay is
     active.
  3. The module checks `NB.dialog.isOwner(overlay)` in its one exit
     (`finish(result)`) **before** hiding the overlay. If it is false the
     overlay was displaced: it hides, drops its callbacks, calls no
     `NB.dialog.close` (`dialog.js:119` returns early for a non-active overlay),
     and answers `"cancel"` — never the result the displaced click carried.

| Outcome | Overlay | Callbacks | `onResult` |
| --- | --- | --- | --- |
| A button (save / discard / keep editing) | hidden, then `NB.dialog.close(overlay)` | cleared before the call | once, that button's result |
| Esc, scrim click, phone back | same as Keep editing | | once, `"cancel"` |
| Displaced (not owner) | hidden silently | dropped | once, `"cancel"` — only when the session is still live (`active && activePath === path && sessionEpoch === captured`) |
| `close(true)` — teardown | hidden silently, `NB.dialog.close(overlay)` when owner | dropped | **not called.** The waiting flow's continuation never runs: no cancel handler, no focus/range restore, no `armAutosave()` mid-teardown |
| A modal editor owns `NB.dialog` when `handleSerializeFailure()` runs (the table editor) | — | — | the editor is closed first (`closeTableEditorIfOpen()`), then the `failure` dialog opens; the discard runs against the live session as usual |
| Tab close, `"discard"` | — | — | `onClosed` runs from the `onExited` hook synchronously after `active = false` and `resetDirty()`, before `exit()`'s post-exit re-activate, so the closing note is not re-rendered and re-activated just before it is dropped |
| `close(true)` after the flow resolved | already hidden → no-op | — | not called |
| Refused open (another overlay owns `NB.dialog`) | — | — | not called; the flow keeps editing |

Because a torn-down session's flow is abandoned rather than answered,
`close(true)` cannot run a handler while `exit()` is mid-teardown (where `active`
is still true and `#viewer-content` may already be inert or re-rendered), and a
throwing handler cannot abort `exit()` before it has unwired the session.
`exit()` releases the flags itself (§1).

The phone back gesture reaches the dialog through `NB.dialog.requestClose()`
(`mobile.js:1876-1882`, `dialog.js:138-141`): the dialog supplies
`onCloseRequest`, so the back step closes the dialog instead of leaving the edit
session, the same wiring the link dialog uses (§5.9).

**5. Focus and range.**

| Step | What happens |
| --- | --- |
| Open | The flow clones the live selection range inside `#viewer-content` and keeps the original `startContainer`/`endContainer` (`hybrid.js:7610-7611` is the link-dialog shape; `savedNodesUsable` `:7466-7470` is the test). `NB.dialog.open` inerts `#viewer-content` (`dialog.js:100`) and moves focus into the dialog, so the native selection is not guaranteed to survive. |
| `NB.dialog.open` options | `fallbackFocus: viewerContentEl`, so `NB.dialog.close`'s own focus return lands on the note (`dialog.js:125-126`; the option at `link-dialog.js:130`) when the range restore cannot run. |
| Keep editing (`"cancel"`) | The dialog has already closed — `NB.dialog.close` clears inert synchronously (`dialog.js:122-126`), and focusing inside an inert subtree is a no-op — then `#viewer-content` is focused and the saved range re-added if `savedNodesUsable` passes (`restoreLinkRange`, `hybrid.js:7472-7482`). |
| Save and exit / Discard and revert | No restore; the session ends. |

Why the note and not the opener: hybrid's undo/redo listener is the note's
`keydown` (`viewerContentEl.addEventListener("keydown", onEnterKey)`,
`hybrid.js:10182`). Focus returned to `#revert-edit-btn` or an edit-bar button
would make the Ctrl/Cmd+Z hint the failure copy prints inert. That is why the
restore is part of the failure recovery, not a nicety.

**6. Tab close and tab switch.**

| Site | Now | With the dialog |
| --- | --- | --- |
| `tabs.close()` dirty hybrid tab (`tabs.js:1040-1044`) | native confirm, then `NB.hybrid.exit(false)` (`:1057`) | the `exit` mode dialog through `NB.hybrid.requestExit({ silent: false, onClosed })`: Save and exit writes then exits, Discard and revert runs `discardAndExit()`, Keep editing calls nothing and the tab stays. **`tabs.close()` stays synchronous**: for a clean hybrid tab `requestExit` exits synchronously and calls `onClosed()` before returning (the deep-link tab-cap path `app.js:1963-1976` calls `close()` without await and immediately `open()` — an async close would leave the tab open and fail the cap check); for a dirty tab `requestExit` opens the dialog, returns, and `onClosed()` later runs the existing drop logic. The `force` and non-hybrid branches are unchanged |
| `tabs.closeMany()` (`tabs.js:1660-1669`) | dirty filter checks `NB.viewer.isDirty(p)` only (`:1662`) | add the active path when `NB.hybrid.hasUnsaved()` — hybrid's DOM edits are invisible to `viewer.isDirty` (the comment at `tabs.js:1026-1032` says so). The single bulk confirm (`:1665`) is unchanged, and the force-close loop (`:1668`) still closes the hybrid session silently |
| `viewer.reload()` (`viewer.js:1877-1905`; the brand button `:2560-2562` and the phone note menu's Reload `mobile.js:1626`) | checks `viewer.isDirty(path)` only — false in hybrid (`viewer.js:1759-1766`) — then `render()` replaces `viewerContentEl.innerHTML` over the live edit and leaves the session active, dirty, with a stale baseline | when `NB.hybrid.isActive()` the reload is the hybrid exit flow first: `NB.hybrid.requestExit({ silent: false, onClosed })`, and the reload runs in `onClosed`. Clean: synchronous exit then reload. Dirty: the `exit` dialog; Save and exit writes then reloads, Discard and revert runs `discardAndExit()` then reloads, Keep editing reloads nothing. `viewer.reload()` returns before the reload on the dirty path (it is a button handler; no caller inspects the result) |
| `tabs.clearAll()` (`tabs.js:1674-1699`) | `NB.hybrid.exit(false)` (`:1679`) | unchanged: silent, no dialog |
| Tab switch (`tabs.js:883`, `:939`, `:1312`, `:1428` → `NB.viewer.commitForTabSwitch` → `NB.hybrid.commitForTabSwitch` `:11032`) | draft stash or silent save; the serialization prompt | the dialog only in `failure` mode; a `"discard"` proceeds only when `discardAndExit()` resolved `true` |

**7. `NB.hybrid` public surface** (`NB.hybrid` is exported at
`hybrid.js:13110-13180`).

| Member | Change | Behaviour |
| --- | --- | --- |
| `revert()` | new | a dirty session opens the dialog in `revert` mode through the same guarded flow; a clean session takes the clean branch with no dialog; resolves `true` when the session exited, `false` when it stays (Keep editing, refused or displaced dialog, `exitFlow` already held) |
| `hasUnsaved()` | new | `active && dirty` — the question `tabs.closeMany()` needs (`tabs.js:1662`) |
| `requestExit(opts)` | accepts `opts` merged over `{silent: autosaveEnabled()}` plus an optional `onClosed` callback; **stays synchronous** | `onClosed()` is called exactly once when the session exited — synchronously for a clean session, later from the flow's accepted result for a dirty one; not called on Keep editing, refusal or teardown. `tabs.close()` and `viewer.reload()` pass `{silent: false, onClosed}`; the toggle's call (`hybrid.js:10955`) passes no `onClosed` and is unchanged |
| `refreshActionLabels()` | new | sets `#save-btn`, `#revert-edit-btn` and `#close-edit-btn` from `isPhoneMode()`; called by `enter()` and by `mobile.js syncChrome()` on **every** mode change while hybrid is active (both the phone-entering block `:127-138` and the desktop branch) |
| `exitForModeChange()`, `commitForTabSwitch()`, `save()`, `isActive()`, `isDirty()` | unchanged signatures | new `exitFlow` no-op per §2 |
| `exit(save)` | unchanged | increments `sessionEpoch`, closes the dialog `close(true)` in its head (§4), resets the flags (§1) |

Integration: `#revert-edit-btn` is always visible while hybrid is active (not
dirty-gated), shown in `enter()` beside `#layout-editor-btn`
(`hybrid.js:10057-10060`) and hidden in `exit()` beside it (`:10218`). A
desktop↔phone flip relabels the action group in both directions — the shipped
block at `mobile.js:127-138` runs only when *entering* phone and writes only
Save and Done, and the desktop branch of `syncChrome()` (`:1729-1754`) writes
none of the three — so `syncChrome()` calls `NB.hybrid.refreshActionLabels()`
whenever the mode changed and hybrid is active. The button, its icon, and the
dialog's copy live in [`../ui/edit-exit-dialog.md`](../ui/edit-exit-dialog.md).

**8. Load order and the service worker.**

- `static/js/edit-exit-dialog.js` is a deferred script after `link-dialog.js`
  (`index.html:2665`); the `#edit-exit-dialog` overlay markup follows
  `#link-dialog` in `index.html`.
- `static/sw.js` gains `/static/js/edit-exit-dialog.js` in `PRECACHE` (beside
  `/static/js/link-dialog.js`, `sw.js:187`) and a bumped `CACHE` with its
  v53 → v54 comment — the convention of the link dialog's v49 → v50 note
  (`sw.js:99-100`) and the layout editor's v47 → v48 note (`:97`). The DOM suite
  pins only a floor on the cache number ([frontend.md](frontend.md) §6).

**Rejected alternatives.**

| Alternative | Why not |
| --- | --- |
| Keep `window.confirm()` | No reason panel, no Save-unavailable state, no always-visible revert entry; and it still cannot run the discard's `await` |
| One dialog per path (exit / failure / revert) | Three overlays for one decision model; one overlay, three modes |
| Gate autosave in the callers only | The document capture listeners (`hybrid.js:9535-9537`) re-arm on the next event while the dialog is up |
| A second discard path for Close's decline | Two implementations that drift; the disk re-read is what Close-discard should do |
| Let the exit dialog open over an existing `NB.dialog` overlay | `NB.dialog.open` replaces the active overlay without closing the old one (`dialog.js:88-99`), leaving a visible, uninert overlay behind |

**Test seams.** The dialog is reached through its real ids and real DOM events;
`NB.editExitDialog.open`'s `onResult` is the contract, so jsdom drives the whole
flow without a `confirm` stub. The existing `serialization escape` block
(`tests/dom/test_dom.js:26434-26637`, including "overlapping save during discard
prompts once" `:26627`) moves from a `window.confirm` stub to the dialog's
buttons; its one-prompt / one-`getFile` assertions stay.

### 5.7 The saved render equals the view

I10 is the contract the owner asked for: what is saved is what the hybrid
surface shows. The comparison is cheap and read-only; only the **re-render** is
restricted, because it resets the caret, selection, scroll, and undo. So the
check runs often and the rebuild runs only on a defect.

**When the check runs.**

- After **every write**, explicit or autosave: capture `md`, `liveSig`, and
  `editGeneration` in the same tick, write, then compare.
- On every explicit save and exit **even when no write happens** (the
  `isNoOpMarkdown` path), compare the signature of `sessionSource` — the bytes
  already on disk — against the live signature. Without this, autosave could
  write a divergence and the later explicit save, seeing no diff, would never
  surface it.
- After the check passes or is reconciled, clear the pending state. A no-op save
  that matches writes nothing and touches nothing (AC22 stays true).

**Two signatures, one chrome definition.**

- `liveRenderSignature()` — for each top-level element of `#viewer-content`:
  clone it, key it. A plugin container keys as
  `"\u0001p" + fence + "\u0001" + source` (`pluginBlockInfo`), everything else
  as `canonicalSubtree`.
- `savedRenderSignature(md)` — parse `md` with `marked.parse(md, { gfm: true,
  breaks: false })` into a detached `<div>`, run `normalizeForComparison`, then
  key each element the same way. A `<pre><code class="language-X">` whose `X` is
  a registered fence keys as the plugin form above, using the descriptor's
  `fence` so an alias (`katex` -> `math`, `graphviz` -> `dot`) matches.
- `normalizeForComparison(root)` applies the same structural normalization
  `renderMarkdown` applies, in the same order, minus what only makes the surface
  editable: `markRawHtmlBlocks`, `stripTaskItemSpaces`, `flattenTheads` (the live
  DOM has no `<thead>`), `enableCheckboxes` (the parsed checkboxes are
  `disabled`), `addListPlaceholders`, and `addEmptyLineBoxes`. It does NOT call
  `NB.blocks.renderAll` (plugin blocks compare by fence source) and does not
  assign heading ids. `addListPlaceholders`, `addEmptyLineBoxes`,
  `flattenTheads`, and `enableCheckboxes` currently hard-code `viewerContentEl`
  (`hybrid.js:2829`, `:2849`, `:2874`, `:7197`); `build` gives each an optional
  `root` argument defaulting to it. `stripTaskItemSpaces` already takes a root
  (`viewer.js:405`).
- **Chrome is one set of constants, two consumers.** `CHROME_ATTRS`,
  `CHROME_CLASS_TOKENS`, and the chrome-node predicate are shared by:
  `canonicalSubtree` — **read-only**, used by the hash and both signature sides;
  it never mutates the live DOM; and `stripHybridChrome(clone)` — mutating, used
  by `prepareTurndownClone` and the raw-HTML emit path on a clone only. The
  attributes are: `contenteditable`, every `data-hybrid-*`, `data-fence-lang`
  (`LANG_ATTR` `:120`), `data-nb-slug` (viewer bookkeeping), `data-highlighted`
  and the `hljs` class on a `<code>` (highlight.js state), and the heading `id`
  **only** when the heading has `data-nb-slug` and no `data-nb-id`. An authored
  id (`data-nb-id`, restored by `prepareTurndownClone` `:601-610`) stays in the
  key and in the output. The nodes are: `.code-copy-btn`, `.hybrid-lang-pill`,
  `<br data-hybrid-caret>`, `<p data-hybrid-caret>`, and an hljs `<span>` (its
  children are kept). The values are: the zero-width placeholder,
  `CHROME_CLASS_TOKENS` (the gesture classes), and `task-list-item` (the marker
  hybrid adds when it repairs a native task-item split or converts an item with
  the Task button, which marked never renders). Both consumers read the same
  constants, so the serializer, the hash, and the comparison cannot disagree
  about what chrome is.
- **Collapsible whitespace is one space outside a `<pre>`.** A paragraph wrapped
  across source lines holds a newline in its text node, but the browser renders
  it as a space and the serializer writes it as one. `canonicalSubtree` collapses
  every run of space, tab, newline, CR, and form feed in a text run to a single
  space, so the change hash and both signature sides key the wrapped and the
  written form alike; `\u00A0` is not collapsible and is kept. Without this, every
  save of a wrapped paragraph read as a divergence, rebuilt the view, and threw
  the caret to the top of the note. A `<pre>` subtree keeps its whitespace. A
  space on either side of a block boundary (turndown's block elements and `<br>`)
  is trimmed, mirroring the serializer's own collapse: otherwise a block whose
  text ends in a space read as a divergence after an edit, with the same rebuild
  and caret loss.
- Only elements are compared, in order, and the count must match. Root-level
  text/comment nodes stay covered by `rootAuxCount`; blank-line runs are not
  representable in the DOM and are not compared — the written `md` is their
  source of truth (Q1/§4.13). A top-level empty `<p>`/`<div>` (the browser's
  Enter artifact) writes no bytes, so it is excluded from the live signature on
  the same principle: otherwise Ctrl+S right after Enter would read as a
  permanent mismatch. An authored raw element is never excluded — it writes its
  markup. An unmarked `<div>` (a paste or the browser's Enter wrapper) keys as
  the `<p>` the serialization writes, and an unmarked element inside it is
  unwrapped, so a rich paste cannot force a rebuild.

**Mismatch: write first, then reconcile safely.**

1. On a mismatch with `editGeneration` unchanged since the capture:
   `renderMarkdown(md)`, restore the viewer's `scrollTop`, `resetHistory()`,
   `rebaseSession(md)`, and notify
   `Saved — the view was rebuilt from the file.` Resetting the history is part
   of the rebuild: without it, Ctrl+Z would restore the divergent DOM and the
   next Ctrl+S would write the old bytes back. A rebuild is a new undo baseline;
   the notice says the view changed.
2. On a mismatch with the generation **changed** (the user typed during the
   POST), do not touch the DOM: the new keystrokes are not in `md` and a
   re-render would delete them. Leave the session dirty and let the next write
   or explicit save/exit run the check on the newer content. The notice is
   deferred with it.
3. A rebuild never runs on data that is newer than the file.

On exit the surface is rebuilt by `exit()` itself, so the check's role there is
diagnostic: it is logged, and the notice is shown after the exit render — the
user is no longer in hybrid, and the reconciliation would have happened anyway.

**Splice health is part of the same step.** A write whose written block count
differs from the live element count cannot be re-aligned (`buildAlignment`
returns `null`), which would leave the splice disabled until the next render.
The same write's check reconciles and rebases, restoring alignment. If the check
was deferred by a generation change, the next explicit save runs the check
against `sessionSource` **before** serializing, so a whole-file fallback never
runs on a stale baseline.

**Cost.** One deep clone of each top-level block plus one `marked.parse` and one
normalization pass per write, and one of each per explicit save with no write.
Autosave fires at most once per `AUTOSAVE_MS` after an idle period, so this is a
parse of an idle note, not a per-keystroke cost.

**What this does not do.** It does not repair a construct the serializer cannot
express; it makes the result visible and keeps the surface honest. Known cases:
§4.12 (caption/`tfoot`/`colgroup` conversion, a table nested in a cell), §4.13
(blank-run collapse), the two-`<br>` split in Appendix A, and a multi-line
authored raw block nested in a quote or list, whose internal line breaks are
collapsed to spaces (text is kept; the block is rebuilt once). The check turns
each from a silent rewrite into a visible, reported re-render.

### 5.8 The Markdown debug pane

A read-only second column in hybrid mode showing the bytes the next save would
write. The product definition is
[`../product/hybrid-markdown-debug-pane.md`](../product/hybrid-markdown-debug-pane.md);
the visual spec is [`../ui/hybrid-markdown-debug-pane.md`](../ui/hybrid-markdown-debug-pane.md).

**What it shows.** `domToMarkdown()` of the live DOM (`hybrid.js:1259`) — the
same call every save caller makes. With the splice alive this includes the
untouched original bytes; with the splice dead it is the whole-file
regeneration. Either way it is exactly what `POST /api/file` would receive, so
after a save it is byte-identical to the file. It is **not** the bytes currently
on disk: those are frozen during the session and say nothing about an edit made
a keystroke ago.

**Where it lives.** `#hybrid-debug-pane` is a sibling of `#viewer` inside
`#edit-split` (`index.html:510-553`), after it and before `#draft-bar`. It is
never a child of `#viewer-content`. That placement is the whole isolation
argument:

- `domToMarkdown()` walks `#viewer-content` only (`hybrid.js:37`), so the pane
  cannot reach the file.
- The render check's live signature, the undo snapshots, and the no-op baseline
  all read or replace `#viewer-content`; the pane is outside all three.
- The pane's text is written with `textContent`; Markdown bytes never become
  nodes.

The invariant is testable in one line: with the pane open, `domToMarkdown()` is
byte-equal to the same call with the pane closed.

**State.** One module-local flag, `debugOpen`, plus the pane's `hidden`
attribute, the `#edit-split.hybrid-debug` class, the toggle's `aria-pressed`,
a pending frame id, and the `<pre>` text. Session-only: `enter()` closes and
clears it, `exit()` closes and clears it, no config key exists. The pane is a DOM
sibling the app already has at load, not a lazy build, so open/close is a class
and an attribute flip with no first-open cost.

**The three calls, and the state order.**

- `setDebugPane(open)` — the only writer of the state: sets `debugOpen`, the
  pane's `hidden`, the class, and `aria-pressed`; cancels a pending frame; on
  open, computes and writes once, synchronously; on close, clears the text.
  Setting the state **before** the refresh is part of the contract: otherwise
  the refresh's `debugOpen` guard drops the first paint.
- `refreshDebugPane(md)` — writes `md` (or, with no argument, computes it once,
  caught) synchronously, preserving `scrollTop`.
- `scheduleDebugRefresh()` — marks the pane dirty and, if no frame is pending,
  requests one; the callback checks `debugOpen` **before** calling
  `domToMarkdown()`, then writes.

`exit()` calls `setDebugPane(false)` **before its first `await`**
(`hybrid.js:7789`). It is async with three awaits, and the surface is re-rendered
as preview near the end; a frame scheduled by the last keystroke would otherwise
fire in that window, see an open pane, and serialize the preview DOM into it
(and the row layout could show the viewer, the pane and the draft bar side by
side). Closing first also cancels the frame, so a closed pane pays no
serialization. `enter()` calls it again, idempotently. One consequence: an exit
the user cancels or whose save fails leaves hybrid active with the pane already
closed; the toggle reopens it (the session and its edits are intact).

**Refresh points.** The frame coalescing is load-bearing: `onContentChange` is
called synchronously from roughly 55 structural sites in `hybrid.js` plus the
plugin windows (`designer-shell.js:631`, `mermaid-designer.js:3794`,
`table-editor.js:1766`), and a burst in one tick must cost one serialization,
not one per call.

| Trigger | Where | Why |
| --- | --- | --- |
| Toggle opens | the click handler, after the state is set: `refreshDebugPane()` | Compute immediately; do not wait for a keystroke |
| Every content change | `onContentChange()` (`hybrid.js:7205`), **before** the `if (!dirty) return;` guard at `:7212`, `scheduleDebugRefresh()` | The one funnel for typing and structural edits: list move, table row/column, checkbox toggle, undo/redo (via `restoreSnapshot` → `onContentChange`) all pass through it. Placing the call after the dirty guard would skip a refresh when a save already cleared dirty |
| Baseline re-seat | `rebaseSession()` (`hybrid.js:8149`), `refreshDebugPane(sessionSerialized)` after the assignment | It already computes `sessionSerialized`; passing that string costs no second serialization. Covers enter, post-save rebuild (`rebuildFromSaved`, `:8066`), external reload (`:10119`), and an approved AI patch (`refreshFromContent`) |
| A revived splice | `settlePendingCheck()`, after `rebaseSegments(sessionSource)` (`hybrid.js:8131`), `scheduleDebugRefresh()` | The bytes change with no DOM change: a dead splice that becomes live stops canonicalizing the whole note. This runs before an explicit save, including a no-op save that writes nothing |
| After a write | the **end** of `doSave()` (`hybrid.js:8155`), after `reconcileSavedRender` and the post-check re-pairing at `:8223`, `scheduleDebugRefresh()` | Recompute from the DOM, because the write is awaited: a keystroke during the POST has already painted the newer DOM, and writing the older `md` here would walk the pane backwards. With no keystroke since the capture, the recomputation equals the written bytes; with one, the pane stays on the newer DOM, which is what the *next* save would write. A rebuild inside the check already refreshed through `rebaseSession` |

No refresh on scroll, selection, focus, mouse movement, or the edit bar's other
actions. `domToMarkdown()` is not a pure function of the DOM: it reads
`sessionSource`, `sourceBlocks`, `blockHashes`, and `rootAuxBaseline`
(`hybrid.js:1755-1772`), so every site that mutates those baselines without a
render is listed above. A save with no write still needs the `settlePendingCheck`
refresh, because that call can revive the splice.

**Cost.** One serialization per content-change burst while the pane is open, on
the same call the save path already performs: the splice hashes every top-level
block and re-serializes the changed ones, so the cost is proportional to block
count, and the dead-splice fallback is a full clone plus a whole-document
turndown pass. The cadence is the existing 50 ms idle pass while typing, with
bursts coalesced to one per frame; it never runs inside a key handler. There is
no hard bound for a very large note; the pane is opt-in. One accepted edge: if
the window narrows below 1140 px with the pane open, the CSS hides it but the
state is kept for a widen, so refreshes continue until it is closed or the
window widens. Measured at implementation, not asserted in CI.

**Failure.** The refresh wraps the call in `try/catch` and writes one line,
`⚠ Serialization failed: <message>`, into the pane. It never rethrows into the
input path, so a diagnostic can never break editing or saving. This refresh only
displays the error; explicit save/exit callers catch the same throw in
`handleSerializeFailure()` (`hybrid.js:10801-10811`) and open the exit dialog's
failure mode instead of alerting and trapping the user (see §5.6, §5.6.1). The branch is a
safety net with no test seam (the module keeps its own
`domToMarkdown` binding, and the export at `:10181` is only a reference) and no
AC claims it. Note what it is not: with a live splice, a missing turndown does
not produce an empty result — `spliceSave` can return `sessionSource` verbatim
(`hybrid.js:1772`) or splice an empty block serialization, and the save path has
no empty-string guard (`:8156`). The pane would show that, accurately; the
diagnostic's job is to make such a state visible, not to fix it.

**Keyboard.** The pane's `<pre>` is focusable (`tabindex="0"`) so it can be
scrolled from the keyboard. Two existing guards would otherwise treat it as the
note and hijack its keys, so each gains one clause:

- `viewerScrollTargetHasFocus()` (`viewer.js:1455-1462`) — the document-level
  arrow/Page handler (`:1464-1481`) skips the pane, so the browser's native
  scrolling of the focused scroll container runs.
- `typingTargetHasFocus()` (`shortcuts.js:355-362`) — the document-capture
  dispatcher (`:261`) stops claiming modifierless chords (`:311-320`), so `/`
  does not open Search and no bare key acts. Modifier chords still fire.

The pane owns no key handler of its own; it does not need one, and a
`stopPropagation` on the pane could not work anyway: the shortcut listener is in
the capture phase and runs first.

**Scroll sync.** While the pane is open, the two columns scroll together,
proportionally — the shape source mode already uses between its editor and its
preview (`viewer.js:557-586`). Hybrid keeps its own pair, because those are
module-private and bound to the CM6 scroll DOM:

- `setDebugPane(true)` binds passive `scroll` listeners on `#viewer-scroll` and
  `#hybrid-debug-source`; `setDebugPane(false)` removes them. Closing before the
  first `await` in `exit()` therefore unbinds before the preview render, so no
  echo can fire against a closed pane.
- Each handler writes
  `target.scrollTop = (source.scrollTop / sourceMax) * targetMax`, where
  `*Max = scrollHeight - clientHeight`. When either side has no scrollable
  height, it returns: that covers `display: none` at 1139 px and shorter than
  one screen.
- One module-local flag, set before the write and cleared on the next animation
  frame, breaks the echo loop — the same guard and the same frame delay the
  source-mode sync uses.
- A refresh runs no sync, and it has to work for that: replacing the text
  shrinks `scrollHeight`, the browser clamps `scrollTop`, and the clamp fires a
  `scroll` event on the pane. The refresh therefore holds the guard across the
  `textContent` write **and** the `scrollTop` restore, releasing it on the next
  frame; otherwise a refresh would push the page. The next user scroll re-syncs.
- The mapping is proportional, not line-accurate: rendered blocks and wrapped
  lines have different heights. That is the accepted cost in source mode too.

**Why not a second module.** The pane reads module-private state
(`domToMarkdown`, the session baseline, the enter/exit hook points) and no other
module consumes it. A `static/js/hybrid-debug.js` would need a new public surface
whose only caller is the same file, so it stays inside `hybrid.js`. The toggle
is wired by id, with the same capture-listener pattern as Save/Close
(`hybrid.js:7772-7773`), not through `editbar.js`'s `data-act` router: the bar is
shared with source mode, and this control is hybrid-only.

**Rejected alternatives.**

| Alternative | Why not |
| --- | --- |
| Show the file on disk | Frozen while editing; adds no information and hides the defect after a keystroke |
| A `contenteditable`/`textarea` pane | Would need input wiring, a save path, and dirty semantics — a second editor, not a view; also risks writing the pane into the note |
| Render the Markdown with `innerHTML` | Turns untrusted bytes into nodes and cannot be read as source |
| A diff against the on-disk baseline | A diff engine, a second scroll model, and a definition of "changed" under a spliced save; a proposal, not v1 |
| Reuse source mode's split (`.split`) and scroll sync | Source mode is a different editor; the sync (`viewer.js:557-586`) is bound only there and would fight the debug column |

**Test seams.** `NB.hybrid.domToMarkdown` is already exported for the suite
(`hybrid.js:10181`); the pane is reached through its real button and real DOM
ids. No test-only API is added.

### 5.9 The link dialog mechanism

The surface is [`../ui/link-dialog.md`](../ui/link-dialog.md); the note edit it
drives is §4.16. This subsection is the mechanism `hybrid.js` owns, replacing
the `window.prompt` call in `linkAction()` (`hybrid.js:7376-7462`).

- **One entry.** `linkAction()` stays the only caller that opens the dialog;
  `Mod+K`, the edit bar's `data-act="link"` button and the context menu's
  Insert ▸ Link… all reach it. Source mode's `editbar.js` link is not touched.
- **Target resolution.** The live selection inside `#viewer-content` is the
  target. When it is collapsed or outside the editor and `savedToolbarRange`
  (captured on the edit bar's mousedown/touchstart) is non-collapsed, that
  range is the target — this is the phone tap path. The target anchor is
  `linkAtRange(range)`; an anchor carrying `data-wikilink` is refused before
  the dialog opens (editing it as a Markdown link would serialize
  `[[https://…|label]]`). The dialog is opened with `fallbackFocus:
  viewerContentEl` (`dialogs.md` §1.8).
- **Phone shell Esc.** `mobile.js`'s capture-phase keydown returns while a
  body dialog is open (`NB.dialog.isOpen()`), so `Esc` closes the dialog and
  does not also `history.back()` into the edit session.
- **Range pin.** A cloned range is kept while the dialog is open, because
  `NB.dialog.open` inerts the page including `#viewer-content`. On close,
  `NB.dialog.close` runs first (it clears `inert` synchronously; focusing inside
  an inert subtree is a no-op), then `#viewer-content` is focused and the clone
  re-added.
- **Staleness.** A modal is asynchronous where the prompt was not: an external
  change, `refreshFromContent`, or the save-path render check can rebuild
  `#viewer-content` while the dialog is open. Before mutating, the caller
  verifies `saved.startContainer.isConnected`,
  `viewerContentEl.contains(saved.startContainer)`, and for an edit
  `target.isConnected && viewerContentEl.contains(target)`. A failure closes
  with no write and notifies `The note changed; the link wasn’t added.`.
- **Write.** On submit the dialog calls `onValidate({ title, url })`;
  `hybrid.js` runs `linkValidation` (`empty` / `malformed` / `scheme`) and
  returns `{ ok: false, error, field }` so the dialog stays open with the
  message. On `ok` the dialog closes, clears `NB.dialog`'s inert flags and
  calls `onClose({ action, title, url })`; `hybrid.js` restores the range
  first, then performs the DOM edit (`surroundContents` when the selection is
  unchanged, otherwise a plain-text label node; `setAttribute("href")` for a
  URL change; `unwrapElement` for Remove link). `action: "cancel"` restores
  the range and returns.
- **Staleness nodes.** A cloned `Range`'s boundaries move to the parent when a
  boundary node is removed, so the caller keeps the original `startContainer`
  and `endContainer` references and checks those (`isConnected` plus
  `viewerContentEl.contains`) — checking the range alone would pass on a
  clamped, collapsed boundary.
- **Wrappable check.** `linkRangeWrappable` refuses a non-collapsed selection
  whose ends sit in different `LINK_BLOCK_SELECTOR` containers (`li`, `td`,
  `th`, blocks) before the dialog opens; two ends outside every container
  compare equal and are left to the `surroundContents` backstop, which
  notifies with the same message on failure.
- **No-op and undo.** In edit mode `onClose` with an unchanged `(title, url)`
  returns before touching the DOM: no `onContentChange()`, dirty stays false
  and no snapshot is pushed. Any change calls `onContentChange()` once.
- **Lifecycle.** The saved clone is cleared and the dialog closed in `exit()` /
  deactivate, beside the `savedToolbarRange` and `savedEmojiRange` resets. The
  exit dialog (§5.6.1) is closed there too, `NB.editExitDialog.close(true)`
  beside `NB.linkDialog.close(true)` (`hybrid.js:10211-10212`), before the first
  `await`. The
  dialog is opened with `onCloseRequest`, so the phone back gesture closes it
  instead of exiting the edit session.

**Rejected alternatives.**

| Alternative | Why not |
| --- | --- |
| Keep `window.prompt` | Cannot show or edit the title, cannot report a bad URL without closing, has no unlink |
| Anchored popover at the selection | New positioning and focus surface; the phone keyboard covers the selection; deferred in the shortcuts spec and now dropped |
| Edit-bar panel (the emoji picker pattern) | Two fields do not fit the phone edit strip, and the panel sits far from the link being edited |
| Validate the URL inside the dialog module | The allowlist lives with the link model in `hybrid.js`; a copy in the dialog would be the second allowlist |

**Test seams.** The dialog is reached through its real ids and real DOM events;
the `NB.linkDialog` contract is the `onApply` return value, so jsdom drives the
whole flow without a prompt stub.

---

## 6. Open questions

Each item is a decision needed before the matrix can be frozen. The recommendation
is the product-designer's; the owner decides.

**Q1 — DECIDED and implemented. Structural edits preserve untouched blocks.**
`structuralSplice` matches the current DOM against the baseline by content hash
from both ends; the unchanged prefix and suffix emit their original source bytes and
only the contiguous changed middle is re-serialized. A reorder re-serializes only
the reordered region. Verified in Chromium and jsdom: adding or deleting a block
keeps `* star a` bullets, a setext `Title\n=====` heading, and `    indented` code
byte-for-byte, and no `` ```undefined `` artifact is produced. §5.5 describes the
mechanism.

**Q2 — block merge is partly specified.** `<hr>` (`ruleForDeleteKey` `hybrid.js`), atomic
plugin/fence blocks (`:4113`), and task-item edges (`:3031`) have explicit merge
models; general paragraph/heading/list/quote merges are still the browser's
native behavior. Browser-native merges can move a paragraph's text into a
heading, dropping the heading marker or duplicating it. Proposed spec: §5.2.
Owner decision: accept the rest of §5.2 or document native behavior per engine.

**Q3 — typing at a block boundary that is not a rule edge.** Only rule edges are
protected (`openLineAtCaretRule` `:4329`). A root caret between two normal
blocks lets the engine prepend into the following block (e.g. text merged into a
heading). Proposed: protect every top-level block edge, not only `<hr>`; or accept
and test the native result.

**Q4 — canonicalization of an edited block's marker/style.** Editing a setext
heading emits ATX (`vendor:101-116`); editing an indented code block emits a fence
(`vendor:181-215`); editing an `<hr>` emits `* * *` (`vendor:754`); editing a
`*`-bulleted list emits `-   ` (`hybrid.js`). Correct per I2 for a *touched*
block but surprising. Proposed: keep and document in the Settings help text;
alternatively detect "same-construct, text-only" edits and keep the raw marker.
**Task lines are the exception**: turndown's `-   [ ]  text` padding is
collapsed to `- [ ] text` by `normalizeTaskListSpacing`, because the mismatched
spacing on every sibling item when one checklist line was edited read as a bug.

**Q5 — DECIDED. Add the missing live input rules.** `INPUT_RULES`
(`hybrid.js`) and `INLINE_RULES` (`hybrid.js`) do **not** have
`+ ` bullets, `1) ` ordered lists, `_italic_`, or `[[wikilinks]]` today; typing them
yields escaped literal text. Add live rules for all four and list them in the
Settings help text.

**Q6 — DECIDED and implemented. `Enter` on an empty trailing blockquote line exits the quote.** `exitEmptyBlockquote` mirrors the empty-list-item rule: it removes the empty line and inserts a paragraph after the quote. An empty line in the middle of a quote keeps the native behaviour (the following quote lines are still content). Verified in Chromium (`test_hybrid_blocks_browser.js`).

**Q7 — DECIDED and implemented. An emptied blockquote survives as `>`.** Turndown
drops an empty `<blockquote>` (verified: `conv("<blockquote></blockquote>") === ""`),
while an emptied heading keeps `###` and an emptied list item keeps `-`. By the
owner's model a ">" line with zero words is a valid block. Fixed with
`markEmptyBlockquotes` + `EMPTY_QUOTE_SENTINEL`; verified in Chromium and jsdom.

**Q8 — table-cell boundary keys.** `Backspace`/`Delete` at a cell edge is
browser-native only for a selection wholly inside ONE cell. Any selection that
touches a table from more than one cell -- two cells in the same table, a cell
to the paragraph after it, two different tables, or a range crossing a table --
is clamped to the intersected table(s): hybrid claims the key, clears the
selected text cell-by-cell, and keeps every row, column, and header
(`deleteTableCellSelection` `hybrid.js`). Delete/Backspace leave the outside
part of a cell-to-paragraph selection (the safe minimum); CUT deletes the
outside gaps too, because the clipboard already holds the whole selection
(`deleteTableSelectionGaps` `hybrid.js`). A partial cell keeps the caret at
the original deletion start. `Enter` inside a cell is
refused with a notice: a newline in a cell splits the GFM row and breaks the
table on the next render. `caretDirectlyInTop` deliberately excludes cells
(`hybrid.js`) so the rule-edge repair does not apply. A
whitespace/`<br>`-only cell is emptied and serializes as an empty GFM cell.
Verified in Chromium (`test_block_edit_browser.js`,
`test_hybrid_blocks_browser.js`).

**Q9 — PARTIALLY IMPLEMENTED. Paste of list items is list-aware.** A native
`Ctrl+V` whose clipboard HTML carries list items and whose caret is inside a
list item is claimed (`onPaste` `hybrid.js`): the top-level `<li>` clones
are sanitized (no `style`, `class`, `id`, scripts, `SVG`/`MathML`/`template`
content, or unsafe URLs; a fragment over the size/node budget is not claimed)
and inserted as siblings of the target item — above at the content start, below at the
content end, or between the split halves mid-item. When the target item is a
task, a marker-less pasted clone gets an unchecked checkbox, so a plain copy
does not land as a dot among the checkboxes. This removes the pasted `<ul>`
nesting and foreign theme styling that made hybrid differ from the re-rendered
preview. `doPaste`/`doPastePlain` still insert plain text with
`<br>` between lines (`insertTextAtCaret`); general Markdown-text parsing and
stripping rich HTML outside a list remain open.

**Q10 — DECIDED (editable in place), one fork open.** Raw HTML stays editable in
hybrid; the `html` token must be aligned by the splice. Untouched raw HTML keeps
its source bytes. **Fork:** an *edited* raw HTML block — Turndown has no rule for
`<div>`/`<details>` and would unwrap the tag to its text. To honor in-place editing
without loss, the save path must re-emit the element's own HTML
(`<div>block edited</div>`). Alternative: accept the unwrap. Owner to decide.

**Q11 — inline format across blocks. DECIDED and implemented: refuse.** A
selection whose endpoints do not resolve to one top-level block is refused
unchanged (a toast, no DOM edit), so the `extractContents` fallback can no
longer pull block content into `<strong>`/`<em>`. Both-null endpoints (a drag
that anchors on the editor root) are refused too. Same-block selections still
wrap/unwrap as before.

**Q12 — DECIDED and implemented. An empty block must accept typed text.** A caret
in an empty `###` is redirected in Chromium because the heading has zero height;
verified: typing into the empty h3 of `## Commands\n###\n...` produced `Hellobody`
inside the following paragraph. Fixed with `addEmptyLineBoxes` (`:1442`), which
appends a marked caret `<br>` to every empty block on enter/render; the box gives
the block a line box (measured 21.9px) and is stripped on save, so an untouched
`###` still serializes to exactly `###`. Verified in Chromium: text now lands in
the heading.

**Q13 — DECIDED and tested. `~~~` fences.** An untouched tilde fence is
byte-identical; touching one canonicalizes it to a backtick fence. Covered by the
byte-identity corpus and `test_block_edit_browser.js`.

**Q14 — cut/copy across blocks.** Context-menu `Copy` uses `sel.toString()`,
which loses markers and joins lines; native `Ctrl+C` is unhandled. Decision for
rules: selection and copy stay the browser's own, identical in hybrid and
preview mode, and no app copy path is added (§4.11). A rule selected this way
carries no text, which is accepted; the highlight class makes it visible.

**Q15 — DECIDED: keep the next-line-out behavior.** `Shift+Enter` inserts a
new empty top-level `<p>` after the current block (`insertLineBelow`): one new
line out of the block, not an in-block `<br>`. The owner chose this explicitly.
`Enter` remains the block/paragraph break. The existing jsdom and Chromium
checks pin this behavior; it is not a data-loss path.

**Q16 — DECIDED. In hybrid mode, one `Enter` adds one line break.** The owner's
words: "single new line, I don't see why we need double next line." This is about
the editor's behavior while editing, not about the Markdown file's blank-line
convention and not about the renderer. A single `Enter` must not produce several
newlines; no idle action may add a break. See "The line-break rule", I9, and AC7.
Today it is violated (Q18).

**Q17 — WITHDRAWN.** An earlier draft misread Q16 as "the file must have no blank
line between blocks" and proposed switching the renderer to `breaks:true` with a
`br`→`\n` rule. That is not what the owner asked for. Blank lines between Markdown
blocks are normal and stay; the `breaks` option is left at its current value
(`false`). No renderer change.

**Q18 — the empty-list-item junk is FIXED; the separator/trailing-newline question
belongs to Q16.** Real Chromium, this revision:

- (fixed) `Enter` on a list item produced `-   item\n-     \n    \n` — trailing
  spaces and a stray indented line from the browser's `<br>` line box in the empty
  item. `markEmptyListItems` now strips the line box, so the item saves as a bare
  marker. Verified in Chromium and jsdom.
- (decided) `Enter` at the end of a paragraph saves `alpha beta\n\n`; the `\n\n` is
  one Markdown paragraph break, not an invented blank line (Q16). `Shift+Enter`
  opens a new block below the current one, not an in-paragraph soft break (Q15,
  decided).
- (open, Q16) `Enter` mid-paragraph saves `alpha be\n\nta` — the split the owner
  asked for, plus the standard block separator. Whether that separator count is the
  "one break" the owner means is part of the same open question.

**Q19 — DECIDED and implemented. The first block trigger in a brand-new note must
convert.** The root-caret branch of `applyBlockRules` (`hybrid.js`) runs for a
caret sitting directly on `#viewer-content`. Its guard refused whenever the root had
**any** child (`blockEl.firstChild`), to keep a mid-note root caret (beside an `<hr>`)
from flattening every block into one `<p>`. But a brand-new empty note has no `<p>`:
the browser types the first characters straight into the root as a bare text node, so
that text node tripped the guard and `# ` stayed literal — saving as an escaped
`\# `. The guard now refuses only real **block** content: `hasBlockContent`
(`hybrid.js`) treats any root child that is not the editing placeholder `<br>`
as content, so an empty root is wrapped in a `<p>`, the placeholder `<br>` is dropped
first, and the block rules fire. Verified in jsdom (`test_dom.js`) and Chromium
(`test_hybrid_browser.js`). The mid-note no-flatten guard is unchanged and still
covered by the root-caret test.

---

## 7. Non-goals

This is a single-user local notebook, not a general-purpose word processor. Not in
scope:

- Reimplementing a full Markdown parser or a browser editing engine. Prefer the
  native engine where its behavior is acceptable and testable.
- Live input rules for every GFM extension (footnotes, definition lists). Q5
  decides a fixed minimum set.
- Multi-cursor, collaborative editing, track changes, comments-in-margin.
- A full paste pipeline for arbitrary rich HTML (Office, web pages). Plain text and
  Markdown text are the contract.
- Round-tripping HTML the user pasted into a note into HTML on save. Output is
  Markdown (I4), always — except raw HTML the user already had, per Q10.
- Preserving byte-identity for a *touched* block's marker style (setext, `*` bullet,
  `---` rule, indented code). Canonical output per Appendix A is the contract for
  touched blocks.
- Fixing the empty-heading caret bug as part of this catalog; it is Q12, tracked
  separately.
- Any change to the `/api/edit` op vocabulary; that server contract
  (`app.py`) is the line-granularity reference this catalog stays
  consistent with.

---

## 8. Testability note

### 8.1 Mapping a matrix row to a jsdom `check(...)`

`tests/dom/test_dom.js` drives the real app modules in jsdom with a stubbed `fetch`
and `FILES` mock disk. A row maps to a test as follows:

1. Set `FILES["notes/a.md"] = <before>`; `viewer.close`, `tabs.open`,
   `hybrid.enter`, `tick` (idiom at `test_dom.js`).
2. Build the caret with one of the existing helpers: `caretAtEnd` (`4576`),
   `caretAtStart` (`5081`), `setRootCaret` (`5065`), `caretOnRule` (`5091`),
   `typeIn` (`4303`), or `selWord` (`4488`).
3. Dispatch a real DOM event: `pressShiftEnter` (`4573`), `pressEnter` (`5062`),
   `press` (`5117`), `pressKeys` (`4498`), or `clickRule` (`5108`).
4. Assert on the DOM (`blockHTML` `5123`) **and** on
   `window.NB.hybrid.domToMarkdown()` or `FILES["notes/a.md"]` after `save()`
   (`fetchLog` counting at `4994`).
5. For no-op rows, assert `fetchLog.filter(x => x.startsWith("POST /api/file"))
   .length` is unchanged (pattern at `7249-7251`).

Every row's "after" is a string; the check should assert that exact string when the
whole file is known, or a substring plus the no-HTML regex for a touched block.

### 8.2 Rows that must use the Chromium harness

`tests/browser/test_hybrid_browser.js` (Playwright, run `npm run test:browser`) is
required wherever the **native editing engine** produces the DOM that jsdom cannot:

- Any row marked 🌐: `Enter` splits, cell merges, `Tab` between cells, IME.
- Native typing into an empty heading (Q12) — the known redirect bug.
- Paste: list-item cut/paste (`test_hybrid_browser.js`, `real browser
  clipboard:` block). General native rich HTML and multi-line Markdown
  (Q9) still have no harness coverage.
- Backspace/Delete block merges (Q2, Q8): the merged DOM is engine-specific.
- Arrow-walk over atomic plugin blocks and table rows (why `flattenTheads` exists,
  `:1467`).
- Any assertion about file bytes after a structural edit (Q1), because the
  browser's element tree, not jsdom's, decides the count.
- List-item drag geometry (§4.7.2): grip reveal and hide, the before/after boundary, the
  checkbox/marker-gutter hit region, the indent-rail depth choice, creating a line box on a
  freshly emptied item before measuring, the drop line, subtree carrying, and touch — all
  read layout the jsdom harness stubs away. The DOM mutation and serialization are tested in
  jsdom; only the pointer path is native. The module is a second implementation, not a small
  patch to `table-edit.js` (see the §4.7.2 preamble); the estimate and Playwright budget must
  reflect that.

The harness already provides `caretInBlock` (`test_hybrid_browser.js`),
`writeNote`/`readNote` (`:59-65`), and the locality corpus (`:216`). Extend it;
do not add a separate runner.

### 8.3 Corpus additions implied by this catalog

Add to the byte-identity corpus (`test_dom.js`) and the locality test
(`test_hybrid_browser.js`):

- `~~~\ntext\n~~~\n` (Q13)
- `> outer\n> > inner\n` in the byte-identity corpus
- `- [ ] task\n` and `- [x] task\n` in the byte-identity corpus
- A nested list `- a\n    - b\n`
- A `+ a\n` bullet and a `1) a\n` item, to pin Q5
- An empty blockquote `>\n`, to pin Q7
- A hard-break paragraph `a  \nb\n`, to pin the line-break rule (I9)
- A raw HTML block `<div>x</div>\n`, to pin Q10
- `press <kbd>Ctrl</kbd> and <mark>this</mark>\n`, to pin Q21
- `> <details><summary>m</summary>body</details>\n`, to pin Q21
- `| a | b |\n| --- | --- |\n| x\\|y | z |\n`, to pin Q20
- a caption/`tfoot` table, to pin Q24
- `Title\n=====\n\n* star a\n\n<table><tr><td>raw</td></tr></table>\n\n    indented\n`,
  to pin Q22 byte preservation of the neighbours
- a sized image `<img src="a.png" width="120">` beside a paragraph, to pin Q21
- The owner's example `## Commands\n###\n### `   `\n` (Q16) — must be
  byte-identical after enter+save

The Q5/Q7/Q10/`~~~`/nested-list/owner entries already exist as contract cases
(`HYBRID_CONTRACT_CASES`, `test_dom.js`) and as browser corpus entries
(`test_hybrid_browser.js`).

### 8.4 Acceptance criteria

- AC1. For every construct and every position row marked ✅ or ✳ in §4, a jsdom
  `check(...)` asserts the stated "after" string or the exact DOM shape.
- AC2. Every count-changing edit (Q1) has a test asserting the untouched
  neighbours' bytes are preserved.
- AC3. Every 🌐 row has a Chromium assertion in `tests/browser/test_hybrid_browser.js`.
- AC4. No test observes a `<tag>` at line start outside a fence (I4), on any edit
  except raw HTML the user already had (Q10).
- AC5. A clean enter+save, enter+exit, and save+exit issue zero
  `POST /api/file` (I3).
- AC6. `_italic_`, `+ `, `1) `, and `[[ ]]` have live rules and the Settings help
  text (`index.html`) lists them.
- AC7. **One `Enter`, one break (I9).** For every block type, a single `Enter`
  produces exactly one line break — never several, never a `<br>`. No idle action
  (focus change, click, save) adds a break. Assert the exact saved string in both
  jsdom and the Chromium harness. The owner's example
  `## Commands\n###\n### `   `\n` must round-trip byte-identically.
- AC8. **The raw file has no presentation HTML (I8).** After every edit in the
  matrix, `domToMarkdown()` contains no `<br>`, `<div>`, `<span>`, or `<table>`
  outside a fence, except HTML the owner already had (Q10).
- AC9. **A list drag is a clean structural move (§4.7.2).** Dropping a list item subtree
  and saving re-serializes only the containing list block — or, on the count-changed path,
  only the changed middle — and every untouched block keeps its bytes (extends AC2). The
  moved `<li>` subtree, its inline markup, its checkbox state, and an empty item's marker
  all survive. Covered for a root list, a blockquote-nested list, and a table-cell list.
- AC10. **Ordered renumber.** After a move in an ordered list, the emitted `<ol>` is
  renumbered as a contiguous run with canonical `N.  ` padding; a moved item takes its
  new position's number and keeps none of its old literal marker.
- AC11. **Task state rides along.** Moving a checked or unchecked task item — including
  as a parent carrying children — preserves every moved item's `[ ]`/`[x]`; a differing
  parent state does not change a child's.
- AC12. **Tight/loose and empty survive.** In the DOM, a moved tight item stays tight and a
  moved loose item keeps its `<p>`; in the saved bytes, a task item is canonicalized by
  `normalizeLooseTaskItems` (`hybrid.js`) and so may not carry that `<p>`, while a
  non-task item emits the shape its DOM has. An item that was empty before the move still
  saves as a bare marker (`-` / `1.`), including a checkbox-only item's trailing space.
- AC13. **No-op drop writes nothing.** A drop resolving to the item's current position
  issues zero `POST /api/file` (the `isNoOpMarkdown` pattern, §5.6).
- AC14. **One drag, one undo.** A completed drag is a single undo step that restores the
  pre-drop DOM; Esc mid-drag leaves the DOM and the history unchanged.
- AC15. **Cross-list and non-list drops are refused, before any flush or mutation.** A drop
  outside the dragged item's own movable list container (its outermost `<ul>`/`<ol>`
  ancestor), or onto a non-list block, leaves the DOM and the undo history unchanged and
  writes nothing; the refusal is decided before `flushPendingSnapshot()` runs.
- AC16. **Drag chrome never reaches content.** No `.nb-*` class or drag attribute appears
  on any list node in the live DOM, in a Turndown clone, or in a snapshot during or after
  a drag.
- AC17. **Keyboard parity and announcement.** The List submenu moves a list item up/down
  among siblings and the caret follows; each completed move (drag or keyboard) is
  announced in an `aria-live` region and never changes the note outside the list block.
- AC18. **Saved equals viewed (I10).** For every corpus note in §8.3, after one
  edit in the affected block and a save, `savedRenderSignature(md)` equals the
  `liveRenderSignature()` captured in the same tick. Covered in Chromium and
  jsdom. Four paths are asserted separately: (a) an explicit save with a write;
  (b) an explicit save with **no** write after an autosave already wrote a
  divergent document — it must still check `sessionSource` and reconcile; (c) a
  mismatch with no keystroke since the capture — the surface is rebuilt, the
  scroll is kept, and the notice appears; (d) a mismatch with a keystroke since
  the capture — nothing is re-rendered, the typed text survives, and the check
  runs again on the next save.
- AC19. **A table cell keeps its column.** A cell whose text is `x` + pipe + `y`
  saves with an odd backslash run before the pipe (`x\|y`) and re-renders as one
  cell with the same text. A cell whose text is a backslash + pipe + text is
  emitted with three backslashes and also round-trips. A pipe inside an inline
  code span, inside authored HTML (tag text or attribute), and inside an HTML
  comment is escaped the same way. Asserted for a header cell, a body cell, the
  authored-HTML cell, and the comment cell.
- AC20. **Authored HTML survives; chrome does not.** Editing text in a block that
  contains `<kbd>`, `<mark>`, a sized `<img>`, an `<a target>`, a styled
  `<span>`, or a raw element nested in a quote, list, heading, or cell keeps the
  element and its attributes in the saved file, and restores the same DOM on
  re-render. The same save contains no `contenteditable`, `data-hybrid-*`,
  `data-fence-lang`, `data-highlighted`, an `hljs`-class `<code>`, or
  `.hybrid-lang-pill`. `[[NoSuchNote]]` still saves as literal `[[...]]`, never
  as a `<span>`. An element of an allow-listed tag inserted **after** the render
  (a paste or the engine) is unmarked and is unwrapped: it writes no tag (Q9).
- AC21. **One raw table no longer rewrites the note.** With
  `Title\n=====\n\n* star a\n\n<table>…</table>\n\n    indented\n`, editing the
  heading saves `# Title edited` and keeps the bullet, the raw table, and the
  indented code byte-for-byte. Editing a cell of the raw table converts that
  table to GFM and still leaves the other blocks untouched. A token that renders
  two elements (`<div>a</div>\n<div>b</div>`) still fails closed: whole-file
  serialization, no loss and no resurrection.
- AC22. **A no-op save writes nothing and still checks.** Enter+save, save+exit,
  and exit issue zero `POST /api/file`. An explicit save whose bytes equal the
  baseline issues no POST but still runs the check against `sessionSource`.
- AC23. **Autosave preserves typing.** An autosave that matches the live render
  does not touch the DOM, caret, selection, scroll, or undo. An autosave that
  mismatches and has no keystroke since the capture reconciles immediately. One
  with a keystroke since the capture does not re-render at all; the typing
  survives and the check is deferred.
- AC24. **A rebuild is a clean undo baseline.** After a mismatch re-render, Ctrl+Z
  cannot restore the pre-rebuild divergent DOM; the next save does not write the
  old bytes back. The notice states that the view was rebuilt.
- AC25. **A block-count-changing save keeps the splice alive.** After saving a
  caption table (one live element, two written blocks), the next edit still
  preserves its untouched neighbours' bytes; the baseline is rebuilt from the
  reconciled DOM, never left stale.

**Test split for §4.7.2.** jsdom (§8.1) drives the resolved move through the exported
hybrid list-move entry point — the way `moveRow`/`moveCol` are tested — so the DOM
mutation, ordered renumbering, sentinel survival, no-op, undo, refusal, and serialized
bytes are asserted without layout. The Chromium harness (§8.2) is required for the
pointer path, which reads `getBoundingClientRect`: grip reveal and hide, the
before/after boundary, the indent-rail depth clamp, the drop line, subtree carrying, and
touch `touch-action`. No backend test changes.

---

## Appendix A — Canonical serializer output for a touched block

Verified against the vendored bundles at this revision with the exact
`ensureTurndown` options (`hybrid.js`).

| DOM | Canonical Markdown |
|---|---|
| `<p>hello</p>` | `hello` |
| `<h3>Title</h3>` | `### Title` |
| `<h1>T</h1>` | `# T` |
| `<ul><li>a</li><li>b</li></ul>` | `-   a\n-   b` |
| `<ol><li>a</li><li>b</li></ol>` | `1.  a\n2.  b` |
| nested `<ul>` | `-   a\n    -   b` |
| `<blockquote><p>q</p></blockquote>` | `> q` |
| `<blockquote><p>a</p><p>b</p></blockquote>` | `> a\n> \n> b` |
| `<hr>` | `* * *` |
| task item checked | `- [x] done` |
| GFM `<table>` | `\| a \| b \|\n\| --- \| --- \|\n\| 1 \| 2 \|` |
| `<pre><code class="language-python">` | ` ```python\nprint(1)\n``` ` |
| bare `<pre><code>` | ` ```\nplain\n``` ` |
| `<p>a<br>b</p>` | `a  \nb` (two-space hard break) |
| `<p>a <strong>b</strong> c</p>` | `a **b** c` |
| `<p>a <em>b</em></p>` | `a *b*` |
| `<p>a <del>b</del></p>` | `a ~b~` |
| `<p>a <code>b c</code></p>` | `` a `b c` `` |
| `<p><a href="u">x</a></p>` | `[x](u)` |
| autolink | `[http://x.com](http://x.com)` |
| `<p><img src="s" alt="a"></p>` | `![a](s)` |
| `<p><img src="s" alt="a" width="120" height="80"></p>` | `<img src="s" alt="a" width="120" height="80">` (Q21) |
| `<p>a <kbd>Ctrl</kbd> b</p>` | `a <kbd>Ctrl</kbd> b` (Q21) |
| `<p>a <mark>hi</mark></p>` | `a <mark>hi</mark>` (Q21) |
| `<blockquote><details><summary>s</summary>body</details></blockquote>` | `> <details><summary>s</summary>body</details>` (Q21) |
| `<p><a href="u" target="_blank">x</a></p>` | `<a href="u" target="_blank">x</a>` (Q21) |
| `<td>` text `x`, a pipe, `y` | one cell; the pipe is written with one backslash (Q20) |
| `<td>` text `x`, a backslash, a pipe, `y` | one cell; the pipe is written with three backslashes (Q20) |
| wikilink | `[[Target]]` or `[[Target\|label]]` |
| `<p><br></p>` (empty) | `` (blank line, `paragraph` rule `:231-241`) |
| empty `<h3>` | `###` |
| empty `<li>` | `-` / `1.` |
| empty cell | `\|  \|` (column kept) |
| empty `<blockquote>` | `` (dropped — Q7) |
| literal `#`/`*`/`_`/`[` text | `\#` / `\*` / `\_` / `\[` |
| `<p>a<br>b</p>` | `a  \nb` (one soft break; **never** `<br>`) |
| root `a<br>b` | `a  \nb` (one soft break; **never** `<br>`) |
| `<p>a<br><br>b</p>` | `a  \n  \nb` (two soft breaks) |
| `<h2>a<br>b</h2>` | `## a  \nb` |
| `<ul><li>a<br>b</li></ul>` | `-   a  \n    b` |
| `<blockquote><p>a<br>b</p></blockquote>` | `> a  \n> b` |

---

## Handoff summary

- **Features.** One: hybrid (WYSIWYG) editing. This document is its
  construct-by-construct behavior spec.
- **Goal.** Edit Markdown like a Microsoft Word document; keep the raw file clean,
  readable Markdown. Rich blocks (mermaid/math/etc.) render in place and edit as
  source; tables edit through the table tool; no presentation HTML in the file; one
  `Enter` is one break. See "The goal".
- **MVP line.** All §4 constructs at positions S/T/M/E/B/∅ for the operations C,
  Enter, Shift+Enter, Backspace, Delete, delete-all, save. Paste, cross-block
  cut/copy, and merge are specified but gated behind Q2, Q9.
- **Decided and implemented.** Q1 (`structuralSplice` preserves untouched blocks
  on structural edits), Q5 (added the missing live rules `_italic_`, `+ `, `1) `,
  `[[wikilinks]]`), Q7 (an emptied blockquote survives as `>`), Q11 (cross-block
  inline format is refused), Q12 (empty blocks
  get a caret line box so typed text lands in them), Q18 (an empty list item saves
  as a bare marker, no junk), Q19 (the first `# ` typed into a brand-new empty note
  becomes a heading, not an escaped `\# `). G4/I8 (no HTML in the file), G4b/I9/Q16
  (one `Enter` adds one break), G2b, G3b, Q10 (raw HTML stays editable). Selection
  and copy use the browser's own engine in hybrid and preview alike; a horizontal
  rule is selectable like a character (§4.11).
- **Withdrawn.** Q17 (a renderer `breaks:true` change) — it misread Q16 as a
  file-format rule. No renderer change.
- **Implemented 2026-11-16 (owner report).** Q20–Q24, defects V1–V7. All in
  `static/js/hybrid.js` unless noted:
  1. A `tablecell` rule whose replacement performs the parity-aware pipe escape,
     plus a cell-specific raw-HTML and comment sentinel for a cell holding
     authored markup or a comment (Q20, AC19). The text node is never escaped
     before Turndown.
  2. One chrome definition (`CHROME_ATTRS`, `CHROME_CLASSES`, `chromeNodeKind`)
     with two consumers: read-only in `canonicalSubtree`, mutating in
     `stripHybridChrome(clone)` (Q21, Q23). The two raw markers survive the strip
     and are removed from the stashed clone.
  3. `markRawHtmlBlocks` sets `data-hybrid-authored` on source-rendered elements
     Markdown cannot express (and `data-hybrid-raw-html` on a block tag or an
     authored-id block); an allow-list `raw-html-inline` rule emits a marked
     element with a no-newline sentinel. An unmarked element (a paste, the
     engine) is unwrapped by both the serializer and the key walk, and an
     unmarked block `<div>` keys as the `<p>` it writes (Q21, AC20).
  4. `htmlTokenElementCount` returns 1 for a token that renders exactly one
     element (including a table); a multi-element token fails closed (Q22, AC21).
  5. `savedRenderSignature`, `liveRenderSignature` (same-tick capture),
     `verifySavedRender`; run after every write and on an explicit save/exit with
     no write, against `sessionSource`; the rebuild is guarded on
     `editGeneration`, `resetHistory()` runs before `rebaseSession`, and an empty
     top-level block and a nested plugin are normalized so neither false-fires
     (Q23, AC18/AC22/AC24).
  6. Q24 is the existing `normalizeTablesForGfm` conversion; verified only.
  7. Tests: jsdom contract cases and Chromium cases per AC18–AC25 (§8.2–§8.4).
  8. Repo-root `CLAUDE.md` quotes the write-back contract and was updated.
- **Biggest remaining question.** Q2 (block merge), then Q3 (block-edge typing).
- **Next decisions, in order.** Q2 (merge), Q3 (block-edge typing), Q8 (cell
  boundary keys), Q14 (copy across blocks).

## Phone surface (v2)

WYSIWYG is the phone's only editor; the CM6 source surface stays hidden there.
`static/js/mobile.js` layers it into browser history (`setLayer("edit")`), so
back and hardware back exit before navigating, and `body.edit-open` hides the
bottom rail and the +/… actions. `#edit-bar` becomes one sideways-scrolling
44 px strip with Save/Done pinned left; the anchored flyout menus are hidden.
Toolbar taps call `preventDefault` on `mousedown` and restore a captured range
if focus moved, so a command acts on the caret the user had and the on-screen
keyboard stays open. Drag-reorder grips, the right-click formatting menu, and
the keyboard chord table remain desktop-only. See
[`mobile.md`](mobile.md) §13 and [`../design/mobile-shell.md`](../archive/design/mobile-shell.md) §4.12.

## List categories

A bullet-list item whose whole content is one bold `**-- Title --**` run is a **list
category**: a section title heading the following sibling items, not a task (phase 1:
no colour). The construct's complete hybrid rules — the title span being normal editable
text, a typed/pasted source form being promoted, title edits demoting on extra
content/empty/invalid text, merge barriers and Backspace demote, list-type refusal, the
`list-category` Turndown rule, the chrome-node exclusion, and the I10 shape — are in
[`list-categories.md`](list-categories.md) §2–§3. The syntax is documented in
[`markdown.md`](markdown.md) "List categories" and the UI in
[`../ui/list-categories.md`](../ui/list-categories.md). This amendment adds one
construct to the §4 matrix: `list category` (title editing, enter/delete, demotion).

## Todo markers

An inline `{{TODO: text}}` / `{{DONE: text}}` marker renders as an app-owned
inline editable span `<span class="nb-todo" data-nb-todo-state="todo|done">`
(whose first child is the real one-cell checkbox `.nb-todo-box`) inside
ordinary prose — not a block and not a list item. Enter inside or
immediately beside the span ends the mark instead of letting the browser carry
it into the new line (§ "Enter inside a mark" below).
The span and its descendants are exempt from the raw-HTML/chrome classifiers
(`markRawHtmlBlocks`, `isAuthoredRawElement`, `chromeNodeKind`,
`stripHybridChrome`, `canonicalSubtree`), so they keep their class and state in
change/render keys and never serialize as HTML. A Turndown rule registered last
writes the span back inline as `{{STATE: text}}` (no surrounding newlines;
`\`, `}` and `|` escaped; `<br>`/block boundaries become a space; empty text
drops the span; nested inline formatting is flattened). `escapeRawHtmlEntities`
copies marker ranges verbatim so item text like `<b>` / `&amp;` is untouched;
the renderer HTML-escapes it on display. `nb-todo-flash` is a chrome class.

The authoring command `toggleTodoInline()` (`NB.hybrid.toggleTodo`) wraps a
single-block selection in a new todo span (flattening its text), inserts an
empty span with a CSS `todo` placeholder at a collapsed caret, and unwraps when
the selection starts inside a span; a cross-block selection is refused with
`MSG_INLINE_ONE_BLOCK`. It runs through `onContentChange()` so undo and the
dirty flag are the ordinary ones. The mark starts with a real one-cell
`.nb-todo-box` child: hybrid keeps boundary ZWSP caret slots at block edges
(`normalizeTodoMarks`/`refreshTodoCaretHosts`), routes Home/End/arrows and
box clicks to plain positions before/after the mark (`handleTodoCaretKeys`,
`onBlockClick`), and removes the marker while keeping the text when the box is
deleted (Backspace after it, Delete before it, or any later normalization after
another delete path). Full rules: [`todo-markers.md`](todo-markers.md) §5.5.

**Enter inside a mark.** Native contenteditable Enter carries inline typing
style into the new line, which cloned a (often empty) `.nb-todo` span and made
the placeholder look like a second todo. `splitTodoAtEnter()` claims Enter
when the collapsed caret is inside, immediately before or immediately after a
todo span (a selection wholly inside one span is reduced first). It splits
deterministically: text before the caret keeps the mark; text after moves to a
new plain block (other todo marks after the caret move unchanged); a caret at
the span start moves the whole marked span down; an empty placeholder span is
dropped (alone in a block, the block stays one plain empty paragraph); a
paragraph/div splits into sibling blocks, other blocks into the block plus a
plain `<p>`, list items through `splitListItemAtCaret` (task checkboxes
survive); boundary ASCII spaces are trimmed and the caret lands at the start of
the new block (after a task checkbox). Raw HTML/plugin/code/table-cell contexts
and selections not wholly inside one span keep native behavior. The visual
reference is `../ui/todo-inline-enter-mockup.html`; the full contract is
[`todo-markers.md`](todo-markers.md) §5.4. Entry points: the hybrid edit bar's `TODO`
button (`data-act="todo"`), the right-click `Inline ▸ Todo` / `Remove todo`
item, and the source-mode edit bar's `todo` action. The full contract is
[`todo-markers.md`](todo-markers.md) §5, the syntax
[`markdown.md`](markdown.md) "Todo markers", and the list view
[`../ui/todos-view.md`](../ui/todos-view.md).
