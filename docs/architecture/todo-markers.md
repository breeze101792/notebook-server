# Todo markers — inline syntax, scanner, HTTP contract, render and hybrid round-trip, commands, refresh

Status: Current architecture — shipped (inline redesign, 2026-12-31; supersedes the
short-lived standalone-line `[TODO: …]` block version).
UI spec: [`../ui/todos-view.md`](../ui/todos-view.md).
Related: [`markdown.md`](markdown.md), [`hybrid-editing.md`](hybrid-editing.md),
[`backend.md`](backend.md), [`frontend.md`](frontend.md),
[`../contracts/http-api.md`](../contracts/http-api.md),
[`../contracts/configuration.md`](../contracts/configuration.md).

This document owns the marker grammar, the scanner both sides implement, the two
HTTP routes, the write protocol, the render path, the hybrid edit round-trip and
authoring command, the jump-to-marker contract, and the client refresh protocol.
The Todos side-panel view (layout, states, copy, phone) is owned by the UI spec.

---

## 0. Decision

A todo is an **inline** marker inside ordinary text:

```text
Tomorrow I'll go to the factory, because I {{TODO: need to hand over test units to Sam}}.
```

- Syntax: `{{TODO: text}}` and `{{DONE: text}}`, anywhere inline — a paragraph,
  a list item, a blockquote, a heading, a table cell. It is not a block and not
  a list item; Enter and every other editing behavior stay normal prose.
- It renders as an inline `<span class="nb-todo" data-nb-todo-state="todo|done">`
  around the text. `DONE` stays in the note and renders struck through inline.
  Removing the marker (or the hybrid Remove todo action) removes it from the list.
- State lives only in the note. There is no index, database or config record.
- `TODO`/`DONE` is case-insensitive on read and written uppercase on a toggle.
- Item fields, shared by `GET /api/todos` and `POST /api/todos/state`:
  `{file, line, col, state, text, occurrence}` — `line` 1-based, `col` the
  1-based code-point column of the opening `{{`, `state` `"todo"`/`"done"`,
  `text` unescaped and trimmed, `occurrence` the count of earlier markers with
  the same `text` in the same file (any state).

Rejected alternatives:

| Alternative | Why rejected |
|---|---|
| Standalone-line `[TODO: …]` block markers (first shipped version) | It renders as a block/list-like row, the hybrid edit bar's Enter creates another one, and it cannot sit inside a sentence. |
| Inline `[TODO: text]` square brackets | Markdown links and images already own `[…]` / `![…](…)`; link precedence and markers inside destinations/alt text would be ambiguous for the server scanner. |
| GFM task lists (`- [ ]`) | Only list items, whole-line blocks, no inline use. |
| A separate store with ids | Two sources of truth; breaks on edits, moves and renames. |

### 0.1 Marker grammar (normative)

A **marker** is a single-line match of:

```text
\{\{(TODO|DONE):[ \t]+((?:\\.|[^}\n\r\\|])+)\}\}
```

- Keyword case-insensitive; state is lowercase `"todo"` / `"done"`.
- One or more spaces/tabs after the colon. Raw `|` and raw newlines are not
  allowed in the text (so a marker inside a table cell stays in one cell).
- Escapes: `\\` → `\`, `\}` → `}`, `\|` → `|`. Any other `\x` stays literally
  `\x`. A lone `}` not followed by `}` may appear unescaped.
- `text` is the unescaped text with leading/trailing spaces and tabs trimmed;
  it must be non-empty.
- The serializer writes `{{TODO: text}}` / `{{DONE: text}}` with one space
  after the colon, escaping `\` as `\\`, `}` as `\}`, `|` as `\|`, collapsing
  whitespace runs/newlines to one space and trimming.

---

## 1. The shared scanner

The server (Python) and the client (JavaScript) implement the same algorithm.
`tests/fixtures/todo_markers.json` is read by both suites so they cannot drift
(§11). Neither parses Markdown; both implement this state machine.

### 1.1 Regions ignored at line level

1. **Fenced code.** Opener `^( {0,3})(`{3,}|~{3,})` (a backtick fence's info
   string has no backtick); closes at the first later line with the **same
   number of leading spaces**, the same character and at least the opening
   length, followed only by spaces/tabs. No closer → the region runs to EOF.
   (Closing only at the opener's indentation is conservative; CommonMark also
   accepts another indentation.)
2. **Raw HTML regions that can span blank lines.** Opened by a line matching
   `^ {0,3}<!--` or `^ {0,3}<(script|pre|style|textarea)(?=[\s>]|$)`; closed
   by `-->` or the matching `</tag` (possibly on the opening line). Lines from
   opener through closer are ignored.
3. **Indented code.** A line starting with 4+ spaces or a tab is skipped when
   the previous line is blank or was itself such an indented line. (List
   continuations after a blank line can be skipped too; an accepted
   approximation.)

### 1.2 Inline scan

Outside those regions, consecutive non-blank lines form a paragraph chunk.
A left-to-right scan of the chunk ignores:

- **Inline code spans**: a run of N backticks opens a span closed by the next
  run of exactly N backticks (spans may cross lines inside the chunk); text
  inside is skipped. An unmatched run is ordinary text.
- **Escaped opening**: a `\{` immediately before the `{{` (the backslash
  escapes the first `{`; CommonMark renders it literally).
- **HTML tags**: from `<` followed by an ASCII letter (`A-Z`/`a-z`), `/`, `!` or
  `?` through the next `>` on the same line, so `{{…}}` inside an attribute is
  not counted. A `<` before a non-ASCII letter is plain text (matching marked's
  HTML-tag rule).

Everything else is searched for the §0.1 marker regex. A marker must start and
end on one line. Column is the count of code points before `{{` plus 1.
Markers in link destinations or image alt text are not excluded by the scanner
but marked does not render them as spans; avoid writing the literal syntax
there. Table cells work as long as the text has no raw `|`.

### 1.3 Fixture cases

| Input | Markers |
|---|---|
| `I {{TODO: a}} now` | line 1, col 3, todo `a` |
| `{{DONE: b}}` | line 1, col 1, done `b` |
| `{{TODO: a}} and {{TODO: b}}` | two items, cols of each `{{` |
| `{{TODO: a}} and {{TODO: a}}` | two items, occurrence 0 and 1 |
| `- item {{TODO: a}}` / `> q {{TODO: a}}` / `# H {{TODO: a}}` | each counted |
| `\| cell {{TODO: a}} \| x \|` | counted (no `\|` in text) |
| `` `{{TODO: a}}` `` | 0 (inline code) |
| two-line backtick span containing `{{TODO: a}}` | 0 |
| fenced/`~~~` block with `{{TODO: a}}` | 0 |
| 4-space-indented code line after a blank line | 0 |
| `<pre>` / `<!-- … -->` containing `{{TODO: a}}` | 0 |
| `<span title="{{TODO: a}}">x</span>` | 0 |
| `\{{TODO: a}}` | 0 (escaped opening) |
| `{{TODO: a\|b}}` | text `a\|b`; raw `{{TODO: a\|b}}` in a table cell stays in the cell if written `a\|b` (see §10) |
| `{{TODO: a}\}b\\c}}` | text `a}b\c` |
| `{{TODO: }}` / `{{TODO: a|b}}` | 0 |
| `{{todo: a}}` | state todo, text `a` |
| `text\r\n{{TODO: a}}\r\n` | line 2, col 1 |
| text with `\u2028` before a marker on the same line | col counts code points; line numbers only split on CRLF/CR/LF |

The serializer's canonical output is exercised by the round-trip tests.

---

## 2. HTTP routes

Both routes are in `app.py`. Both call `_unknown_workspace_response()` after
their auth decorator and resolve files under `current_root()`.
`/api/todos` is in `_GATED_READ_PATHS` (`Cache-Control: no-store, private`).

### 2.1 `GET /api/todos`

`@read_login_required`. Walks the current workspace with
`_iter_search_targets(None, "", root, budget)` under
`_ScanBudget(SCAN_TIMEOUT_SECONDS)`; reads each file as strict UTF-8 (unreadable
or non-UTF-8 files are skipped); runs §1; sorts by `(file, line, col)`.

```json
{
  "items": [
    {"file": "notes/a.md", "line": 3, "col": 35, "state": "todo",
     "text": "hand over test units to Sam", "occurrence": 0}
  ],
  "timedOut": false
}
```

`timedOut: true` means `items` is partial (the scan budget tripped). No result
cap.

### 2.2 `POST /api/todos/state`

`@admin_required`.

```json
{"path": "notes/a.md", "line": 3, "col": 35, "text": "…", "expectState": "todo", "state": "done"}
```

Validation order:

1. `path` string, `line` int ≥ 1, `col` int ≥ 1, `text` string, `expectState` and
   `state` each `"todo"`/`"done"`, `state != expectState`; else 400.
2. `safe_path(path, current_root())` non-null; **both** the raw request path and
   the canonical relative path have no segment starting with `.` and end in
   `.md` (case-insensitive); else 400 `Invalid path`.
3. Existing regular file, else 404.

Inside the note write lock (§3.1) it reads the file strictly as UTF-8 (invalid
UTF-8 → 400), scans it, and looks for an item with the same `line`, `col`,
`text` and `expectState`. If none → 409
`{"error": "This todo changed or moved. Refresh the list.", "code": "stale"}`.
Otherwise it replaces the 4-character keyword at `[line, col+2)` only (the
`{{` is two characters), writes, and returns 200:

```json
{
  "path": "notes/a.md",
  "item": {"file": "notes/a.md", "line": 3, "col": 35, "state": "done",
           "text": "…", "occurrence": 0},
  "content": "…the whole new file text, LF-normalized…",
  "size": 1234,
  "mtime": 1767225600.0
}
```

`content` is LF-normalized exactly like `GET /api/file` and `size` is its text
length; the file on disk keeps its line endings (§3.2). Errors use the app's
`{"error": "..."}` shape; 409 carries `code: "stale"`.

---

## 3. Write protocol

### 3.1 One in-process note write lock

`_note_write_lock = threading.RLock()` in `app.py` is held for the
read-modify-write of `/api/file` (POST), `/api/file/append`, `/api/edit`,
`/api/create`, `/api/move`, `/api/copy`, `/api/delete`, and
`/api/todos/state` (existence check + read inside the lock). Request-shape
validation stays outside. Single-process server assumption, as before.

### 3.2 Byte preservation

- Read with `open(..., encoding="utf-8", newline="")`, strict decode; split
  lines only on `\r\n`, `\r`, `\n` (not `str.splitlines()`, which also splits
  on `\u2028` and friends).
- Rewrite the 4-character keyword at the marker's position only; everything
  else, including EOLs and a missing final newline, is preserved.
- Write with `atomic_write_bytes` (`wb`, unique temp name, `os.replace`).
- Response `content` is the LF-normalized text (§2.2).

---

## 4. Rendering

### 4.1 One marked inline extension

There is no preprocessor and no block token. `viewer.js` registers one marked
**inline** extension at load (idempotent guard, next to
`registerWikilinkExtension`). It tokenizes `{{TODO: …}}` / `{{DONE: …}}` at `{{`
and renders:

```html
<span class="nb-todo" data-nb-todo-state="todo"><span class="nb-todo-box"
  contenteditable="false" aria-hidden="true"></span>text</span>
```

with the logical text HTML-escaped (`&`, `<`, `>`). The empty `.nb-todo-box`
child is the checkbox drawn as a real one-cell inline node (so hybrid has a
caret position before and after it and can delete it; §5.5). It contributes no
`textContent`. The extension lives on the
shared `window.marked`, so viewer preview, hybrid editing, HTML/PDF export and
AI replies all render the span; marked itself protects inline code spans, raw
HTML tags, link destinations and image alt text. The AI reply path still
sanitizes with DOMPurify; a marker in an assistant reply shows as a span but is
not stored in a note.

`static/js/todo-markers.js` (`NB.todoMarkers`) stays a pure string module:
`scan`, the regex/match helper the extension uses, `escapeText`,
`unescapeText`; no `toHtml`, no DOM.

### 4.2 CSS and export

- `static/css/style.css`: inline-only rules:
  - `.markdown-body .nb-todo` — inline, wraps with the sentence, no block box;
  - `.markdown-body .nb-todo-box` — the empty one-cell checkbox node (drawn
    inline-block box);
  - `.markdown-body .nb-todo[data-nb-todo-state="done"]` — line-through and
    muted; its `.nb-todo-box` shows the check mark in the same slot;
  - `.markdown-body .nb-todo[data-nb-todo-empty="1"]::after` — the muted `todo`
    placeholder shown only while an empty span is being typed in hybrid (the
    normalizer sets the attribute; CSS-only text, never serialized);
  - `.nb-todo-flash` — the transient jump highlight.
- `export.js` `exportCss` mirrors the same rules so exports show the inline span
  and strike-through. Exports run through the same marked extension.

---

## 5. Hybrid (WYSIWYG) round-trip and authoring

### 5.1 Classification and serializer

The rendered span is an **app-owned inline element**. Exempt an element carrying
`data-nb-todo-state` (and its descendants) from the raw-HTML/chrome paths:

- `markRawHtmlBlocks`, `isAuthoredRawElement`, `chromeNodeKind`,
  `stripHybridChrome` (keep `class` and `data-nb-todo-state`);
- `canonicalSubtree` keys the todo span as an **opaque** inline content node:
  a synthetic `SPAN.nb-todo[data-nb-todo-state]` whose text is the serializer's
  flattened, whitespace-collapsed text (only ASCII space/tab/newline/form-feed
  collapse — NBSP is content), and an emptied span contributes nothing. This
  keeps the live key equal to the saved render for nested formatting, `<br>`,
  trailing spaces and empty spans, so the I10 check does not rebuild the view
  on an ordinary edit;
- paste sanitizer: no exemption (a pasted todo becomes plain text).

A Turndown rule (registered last) on `SPAN` with `data-nb-todo-state` emits the
inline marker with no surrounding newlines: text comes from the child-walking
helper (text nodes; `<br>` and block boundaries become a space), whitespace is
collapsed and trimmed, `\`/`}`/`|` are escaped; an empty text emits `""` (the
span is dropped on save). Normal prose around the span stays untouched.

`escapeRawHtmlEntities` must copy inline marker ranges verbatim (source offsets
located with `NB.todoMarkers.scanRanges` on the serialized markdown) so item text such as
`use <b> &amp;` is not rewritten into entities on save; the renderer
HTML-escapes it at display time. Everything outside the marker ranges is escaped
as before.

### 5.2 Behavior matrix

| Edit in WYSIWYG | Result on Save |
|---|---|
| Type before/after the span | Normal prose; marker untouched |
| Edit the text inside the span | Same state, new text; escapes applied |
| Press Enter at the end of the sentence | Normal paragraph split; no new todo block |
| Press Enter inside (or right beside) the span | The deterministic §5.4 split runs: text before the caret keeps the mark, after the caret moves to a plain new block, an empty placeholder is dropped; no cloned `.nb-todo` ever lands in the new line |
| Delete all text inside | Span keeps its box and placeholder state; empty span dropped on save |
| Backspace right after the box / Delete right before it | Marker removed, text kept plain |
| Click the box (left half / right half) | Caret before the mark / after the box (todo text start) |
| Type in the left or right edge slot | Normal text before / after the marker |
| `fix<br>rate` inside (Shift+Enter) | `fix rate` |
| Bold/italic chosen inside the span | Nested formatting is flattened to text by the rule |
| Paste a copied todo | Plain text (attributes stripped) |
| No-op save | Writes nothing, as today |
| Any save with a span | `savedRenderSignature` re-parses the written bytes with the same marked extension; the live span matches, no I10 rebuild |
| `nb-todo-flash` during save | Chrome class, ignored by the hash and stripped before serializing |

### 5.3 Hybrid authoring command

`toggleTodoInline()` in `hybrid.js` (exported on `NB.hybrid` as `toggleTodo`):

- Selection/caret must be inside `#viewer-content`.
- A caret or selection inside `<code>` or `<pre>` is refused with the
  `MSG_TODO_IN_CODE` notice: a marker there would be ignored by the scanner and
  render literally.
- Start inside a `.nb-todo[data-nb-todo-state]` span → **remove** the marker:
  unwrap the span into its child text nodes, select the unwrapped text, then
  `onContentChange()`.
- Collapsed caret outside a marker → insert an empty
  `<span class="nb-todo" data-nb-todo-state="todo"></span>` at the caret and
  place the caret inside; `onContentChange()`. The CSS placeholder shows `todo`;
  an unfilled span is dropped on save.
- Non-collapsed selection → if the endpoints are not in one top-level block,
  refuse with the existing `MSG_INLINE_ONE_BLOCK` notice
  (`NB.app.notify`). Otherwise flatten the selected text
  (`range.toString()`, whitespace runs/newlines → one space, trim; empty →
  return), replace the range contents with the span holding that text, select
  the span content, `onContentChange()`. Nested inline formatting in the
  selection is flattened.
- One normal edit for history/undo and the dirty flag; no new history code.

Entry points:

- Hybrid edit bar: a `TODO` text button in the inline group
  (`data-act="todo"`, title `Todo (inline)`, aria-label `Todo`), listed in
  `EDIT_BAR_HYBRID_ACTS` and handled in the hybrid capture listener.
- Hybrid right-click menu: `Inline ▸ Todo`, labelled `Remove todo` when the
  saved selection is inside a `.nb-todo` span.
- Source-mode edit bar: the same `data-act="todo"` button calls an `editbar.js`
  action that wraps the selection as `{{TODO: text}}` (selecting the inner text)
  or inserts `{{TODO: todo}}` with `todo` selected.
- The phone hybrid strip reuses the shared edit bar, so it gets the button too.

Marking done/reopening stays in the Todos view; the hybrid command only creates
and removes open markers.

### 5.4 Enter inside a mark

Native contenteditable Enter keeps the inline typing style at the caret, so a
new line used to get a cloned (often empty) `.nb-todo` span — the placeholder
CSS made that read as a second todo, and typing made it save as one. The
keydown handler now claims Enter (no Shift/Ctrl/Alt/Meta, not composing) when
`splitTodoAtEnter()` finds the collapsed caret inside, or immediately before /
after, a `.nb-todo` span (a selection wholly inside one span is reduced to its
start first). It splits deterministically instead of relying on the browser:

- the span is cut at the caret (the text before keeps the mark); the text after
  moves to the new block as plain text; other todo spans later in the paragraph
  move with the rest unchanged;
- a caret at the span start moves the whole (still marked) span to the new
  block; a caret at the span end leaves the span and starts the new block
  after it; an empty placeholder span is removed (if it was alone in the
  block, the block stays one plain empty paragraph);
- a `<p>`/`<div>` block splits into two siblings of the same tag (other block
  tags split into the block plus a plain `<p>`), a list item splits into a
  sibling `<li>` through the existing list helper (a task item keeps its
  checkbox), and the caret goes to the start of the new block (after a task
  checkbox); ASCII spaces at the split boundary are trimmed;
- raw HTML / plugin / code / table-cell contexts are left to native behavior;
  a non-collapsed selection not wholly inside one span falls through to the
  browser.

It runs as one `onContentChange()` edit (ordinary undo/dirty). Table cells keep
the existing Enter refusal. The visual reference is
`docs/ui/todo-inline-enter-mockup.html`.

### 5.5 Checkbox as a character, caret slots, deleting the box

The `.nb-todo-box` child is a real inline node at the start of the mark, not a
CSS pseudo-element. Hybrid's normalizer (`normalizeTodoMarks`) keeps it as the
span's first child, sets `data-nb-todo-empty="1"` while the span has no text,
and refreshes boundary caret slots. It runs on hybrid enter, after every
hybrid re-render, after the TODO command / Enter split, after deferred input
rules, and at the start of `domToMarkdown` (so a deleted box unwraps before
serialization even if the input timer has not fired).

**Boundary slots.** Where a mark is the first or last inline content of its
block (paragraph, list item, heading, quote paragraph, table cell), a pure
`\u200B` text node is kept immediately before / after the span
(`refreshTodoCaretHosts`). ZWSP is stripped from every text node before
serialization and ignored by the render key, so slots never reach the note and
never trigger a rebuild. The slot is added only when no text or inline content
already exists on that side; once text is typed into it, it becomes ordinary
text. A redundant pure-ZWSP slot is removed when content appears outside it
(unless the caret is inside it).

**Caret movement** (`handleTodoCaretKeys`, called early in `onEnterKey`; no
Shift/Ctrl/Alt/Meta, not composing, collapsed selection):

- `ArrowLeft` at the start of the todo text (offset 0 after the box) → before
  the box (the leading slot or end of the preceding text).
- `ArrowRight` before the box → after the box (start of the todo text); at the
  end of the todo text → after the mark (start of following text, or the
  trailing slot); an empty span's `ArrowRight` exits after it.
- `ArrowLeft` after the mark → end of the todo text.
- `Home` when the mark starts the block → before the box/slot; `End` when the
  mark ends the block → after the mark/slot. Otherwise `Home`/`End` stay
  native.
- Other positions keep native behavior.

**Clicking the box** (`onBlockClick`): a click on the left half of
`.nb-todo-box` places the caret before the mark; the right half places it just
after the box (start of the todo text). Clicks in the text still edit inside;
a block-edge trailing slot gives the browser a real text position just after a
block-ending mark.

**Deleting the box removes the marker.** Backspace with the caret right after
the box, or Delete with it right before the box, unwraps the span: the box, the
boundary slots and the mark are removed, the item text stays plain, the caret
lands at the start of that text, and `onContentChange()` records the edit. If
any other path removes the box (selection delete, cut, paste cleanup, mobile
delete), `normalizeTodoMarks` finds the span without its box and unwraps it on
the next input pass or at save time; orphan boxes outside a span are dropped.
Backspace inside the trailing pure-ZWSP slot deletes the last TODO text
character (or unwraps when the text is empty) instead of eating the invisible
slot; Backspace/Delete on a leading or trailing slot itself is a no-op where
appropriate so the marker/text never disappears silently. Removing the mark
through the toolbar/context-menu command uses the same unwrap (box dropped,
text kept).

---

## 6. Jump to a marker

`NB.viewer.jumpToTodo({line, col, text, occurrence})`:

- Calls `cancelReadPosRestore()`.
- Reader/hybrid: all `#viewer-content .nb-todo` spans whose trimmed textContent
  equals `text`; pick the `occurrence`-th, else the first, else return false.
  Add `nb-todo-flash` for 1600 ms and `scrollIntoView({behavior: "smooth",
  block: "center"})`; the class is chrome (§5.1).
- Source-edit mode when the note is clean: compute the character offset from
  `line` and code-point `col` (convert the code-point prefix to UTF-16 length),
  select `{{…}}` through its closing `}}`, and call
  `NB.cmEditor.revealRange(from, to)` (`scrollIntoView: true` + focus). Dirty
  buffer or not found → false.
- The view opens with `await NB.tabs.open(path)`, checks `NB.tabs.getActive()`
  and `isOpen`, then calls `jumpToTodo(item)` on the next frame; an open
  failure calls `NB.app.reportOpenError(path, err)`.

---

## 7. Client refresh and self-save protocol

### 7.1 View refresh triggers (`todos-view.js`)

Identical to the shipped view: scan on first mount and when activated
(`activity:changed` id `todos`; queued if a scan is already in flight), debounced
rescan while visible on `tree:refreshed`, `file:saved`, `ai:applied`,
`file:external-change`, `file:deleted`, `file:moved`; stale flag while hidden;
manual refresh; GET sequence guard, where a successful POST also invalidates
in-flight GETs and queues one fresh scan if a GET was in flight; `timedOut` and
error states; `aria-busy` placement owned by the UI spec.

### 7.2 Toggle protocol

Same as shipped, with `col` in the identity and payload:

- Row identity/key: `file + "\u0000" + line + "\u0000" + col`.
- Disable when role is not admin, or the note has unsaved edits
  (`NB.viewer.isDirty(file)`, or active hybrid + `NB.hybrid.isDirty()`); repaint
  on `viewer:dirty-changed`, `tabs:changed`, `file:open`.
- Toggles for the same file are serialized through a per-file promise chain.
  Arm `NB.watcher.noteSelfSave(file)` (capturing the previous deadline) right
  before the POST; on a definite HTTP error (`err.status > 0`) restore the
  previous deadline with `restoreSelfSave`; a transport error keeps the window.
- `POST /api/todos/state` with `{path, line, col, text, expectState: state,
  state: target}`.
- 200: bump the GET sequence (queue a rescan if a GET was in flight), replace
  the item, and if the note is open emit `todos:applied` with
  `{path, data: {content, size, mtime}}`. 409/404 → rescan + stale status line
  (no automatic retry). Other failures → restore the checkbox + generic failure
  line. All copy is owned by `docs/ui/todos-view.md` §7; server error strings
  are never displayed verbatim.

### 7.3 Viewer refresh: `todos:applied`

`applyAppliedContent(path, data, {guardDirty})` is shared with `ai:applied`:
ignore `data` whose `mtime` is older than the cached `t.mtime`; no cache entry →
no-op; clean note → update cache/surface in place (CM6 setValue, hybrid
`refreshFromContent`, or re-render); dirty note with `guardDirty: true` → do not
overwrite, emit `file:external-change` for the normal conflict prompt.
`ai:applied` passes `guardDirty: false` and keeps its current behavior.

---

## 8. Storage and configuration

- No server-side todo storage.
- `todosShowDone` (boolean, default `false`) in `config/config.json`; `DEFAULTS`,
  `NB.app.getTodosShowDone()` / `setTodosShowDone()`.
- View id `todos` in `_ACTIVE_VIEWS` between `tags` and `outline`, registered in
  `activity.js` with `nb-icon-task` / label `Todos`, host `#todos-view` after the
  tags branch.

---

## 9. Files and module boundaries

| File | Role |
|---|---|
| `app.py` | Inline scanner `_scan_todo_markers`, `GET /api/todos`, `POST /api/todos/state`, `_note_write_lock`, `atomic_write_bytes`, route lists |
| `static/js/todo-markers.js` | Pure scanner/escape helpers (`scan`, `scanRanges`, match, `escapeText`, `unescapeText`) |
| `static/js/viewer.js` | Marked inline extension registration, `jumpToTodo`, `todos:applied` / `applyAppliedContent` |
| `static/js/hybrid.js` | Inline span exemptions, Turndown rule, `escapeRawHtmlEntities` marker protection, `toggleTodoInline` (`NB.hybrid.toggleTodo`), toolbar act + context menu item |
| `static/js/editbar.js` | Source-mode `todo` wrap action |
| `templates/index.html` | `data-act="todo"` toolbar button |
| `static/js/export.js` | `.nb-todo` inline rules in `exportCss` |
| `static/js/todos-view.js` | The view; `col` in identity and payload |
| `static/js/app.js` | `todosShowDone`, `reportOpenError` |
| `static/js/watcher.js` | `noteSelfSave` returns the previous deadline; `restoreSelfSave` |
| `static/css/style.css` | Inline `.nb-todo` reader rules + placeholder + flash + view styles |

No new script tags (the two modules already ship and are precached).

---

## 10. Limits (documented, not defects)

- One line per item; text is plain text. Markdown inside a marker is displayed
  literally; formatting selected when creating a todo in hybrid is flattened.
- Raw `|` is not allowed in item text. `\|` escapes it in prose; a table cell
  containing `\|` inside a marker may not render (marked's table handling runs
  before the inline extension), so avoid `|` in table-cell items.
- Markers inside fenced/indented code, HTML raw blocks/comments, inline code
  spans and HTML tags are ignored. Markers written literally in link
  destinations or image alt text are counted by the scanner but not rendered as
  spans; avoid them.
- The scanner's fence rule is conservative (same-indent closing); indented-code
  detection skips some blank-line-separated indented continuations.
- Pasted todo spans become plain text; an empty inline span under the caret is
  dropped on save.
- `AI` replies render marker spans through the shared marked instance; they are
  not notes and never enter the list.
- Old standalone `[TODO: …]` block lines are ordinary text after this redesign;
  no migration (the block version was never released beyond one local commit).

---

## 11. Verification map

- **Fixture** `tests/fixtures/todo_markers.json` (`{name, markdown, items:[{line,
  col, state, text, occurrence}]}`) read by `tests/test_app.py` (`TestTodoScan`)
  and `tests/dom/test_dom.js` (`NB.todoMarkers.scan`).
- **Backend** `tests/test_app.py`: scanner grammar/ignore cases; GET auth,
  no-store, workspace, hidden/non-md, invalid-UTF-8 skip, sort, timeout,
  occurrences, `col`; POST validation/403/400/404/409/happy paths, CRLF disk
  preservation + LF response, byte-identical after 409, lock; route lists.
- **jsdom** `tests/dom/test_dom.js`: fixture parity; marked inline rendering in
  paragraph/list/quote/heading/table plus literal text in code spans; preview
  and export; `jumpToTodo` occurrence/fallback/flash/source line+col; viewer
  `todos:applied` clean/dirty/stale-mtime; hybrid round-trip (edit, escapes,
  `<br>`, empty drop, nested formatting flatten, paste, no-op, flash) and the
  authoring command (wrap, unwrap, insert empty span, cross-block refusal,
  flattening, toolbar act, context-menu item, source-mode action);
  view `col` identity/payload, serialization/sequence/self-save/rescan behavior,
  copy hint `{{TODO: text}}`, read-only/dirty guards.
- **Enter-in-todo**: hybrid keydown tests for end/middle/start/empty/placeholder/list/two-todo/outside-todo and dirty state; real-browser check of Enter inside a paragraph todo and a list-item todo (needs Chromium; not runnable here).
- **Not runnable here**: Chromium browser suites (no working Chromium in this
  environment); browser list assertions are updated but unverified.
