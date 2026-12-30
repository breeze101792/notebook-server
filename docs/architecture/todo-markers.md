# Todo markers — syntax, scanner, HTTP contract, render round-trip, refresh

Status: Current architecture — shipped (designed 2026-12-30 after one `challenger`
review and one source-parity revision; implemented 2026-12-31).
UI spec: [`../ui/todos-view.md`](../ui/todos-view.md).
Related: [`markdown.md`](markdown.md), [`hybrid-editing.md`](hybrid-editing.md),
[`backend.md`](backend.md), [`frontend.md`](frontend.md),
[`../contracts/http-api.md`](../contracts/http-api.md),
[`../contracts/configuration.md`](../contracts/configuration.md).

This document owns the marker syntax, the line scanner both sides implement, the
two HTTP routes, the write protocol, the render/export path, the hybrid edit
round-trip, the jump-to-marker contract, and the client refresh protocol. The
Todos side-panel view (layout, states, copy, phone) is owned by the UI spec.

---

## 0. Decision

A todo is a **standalone marker line** in a note:

```markdown
[TODO: fix the ADC sampling rate]

Some prose.

[DONE: fix the ADC sampling rate]
[TODO: book the room]
```

- The marker occupies the whole line, starting at column 0, with no trailing
  characters after the closing `]`.
- A run of marker lines must be separated from anything else by a blank line
  above and below (start/end of file count). Consecutive marker lines form a
  run and need no blank line between them.
- `TODO` and `DONE` are states of the same item. Marking done rewrites only the
  keyword; the item text and every other byte of the line stay as they were.
  A `DONE` item stays in the note and renders struck through. Removing the
  marker line in the note removes it from the list.
- Item text is single-line plain text. `\\` and `\]` are the only escapes.
- A marker inside a fenced code block, an HTML raw-text block or an HTML comment
  is not a marker. Neither is a marker-shaped line inside a list, table,
  blockquote, paragraph, or indented by any spaces.

The state lives only in the note. There is no index, database or config record
for todos; the list is always derived from the notes.

Rejected alternatives:

| Alternative | Why rejected |
|---|---|
| Inline `[TODO: text]` anywhere in a line | Collides with Markdown links (`[TODO: x](url)`) and cannot be told apart from code spans, link destinations, image alt text and table cells by a line scanner. A server scan and the browser's Markdown parser would disagree. |
| Marked inline or block extension as the renderer | A block extension also fires inside lists and blockquotes (verified with the vendored marked: `- [TODO: x]` and `> [TODO: x]` render), and `start` interrupts a paragraph (`text\n[TODO: x]` renders as a todo). The scanner cannot mirror that without being a full CommonMark parser. |
| GFM task lists (`- [ ]` / `- [x]`) as the todo syntax | Native, but only list items, block-level item text, no `DONE` keyword to rewrite, and no strike-through without restyling every task list in every note. |
| A separate `config/todos.json` store with ids | Two sources of truth; breaks on external edits, moves and renames, and duplicates what the note already says. |
| Toggle by `POST /api/edit` `line_replace` | `line_replace` checks only line bounds, not content (`app.py:556-560, 630-634`). A stale list click would replace whatever line is now at that number. |

### 0.1 Marker grammar (normative)

Let a **line** be the text between line terminators with the terminator removed
(`\r\n`, `\n` or `\r`; a terminal `\r` is part of the terminator, not the line).

A line is a **candidate marker** when it matches, with the keyword compared
case-insensitively:

```text
^\[(TODO|DONE):[ \t]+((?:\\.|[^\]\\])+)\]$
```

and the unescaped text, trimmed of leading and trailing spaces/tabs, is
non-empty. `\` escapes only `\` and `]`; any other `\x` stays literally `\x`.
No leading whitespace, no trailing whitespace or characters after `]`.

Canonical item values:

- `state`: lowercase `"todo"` or `"done"`.
- `text`: the unescaped, trimmed item text.
- `line`: 1-based line number in the file.
- `occurrence`: 0-based count of earlier markers in the same file with the
  same `text`, regardless of state.

The serializer always writes `[TODO: text]` or `[DONE: text]` with one space
after the colon, escaping `\` as `\\` then `]` as `\]`.

---

## 1. The shared line scanner

The server (Python) and the client (JavaScript) implement the same algorithm.
Neither parses Markdown; both implement this state machine. A single fixture
file, `tests/fixtures/todo_markers.json`, is read by both suites so the two
implementations cannot drift (§11).

### 1.1 Regions ignored

Walking the source line by line, two regions suspend marker recognition:

1. **Fenced code.** An opening fence is a line matching
   `^( {0,3})(`{3,}|~{3,})` (a backtick fence's info string contains no
   backtick). It closes at the first later line with the **same number of
   leading spaces**, the same fence character and at least the opening length,
   followed only by spaces/tabs. Lines from the opener through the closer are
   ignored; when no such closer exists the region runs to EOF. Closing only at
   the opener's own indentation is deliberately conservative: CommonMark also
   accepts a closer at another indentation (for example a list-indented opener
   followed by a column-0 fence, the list-indented row in §1.3), and treating
   that opener as still open keeps the scanner from recognizing a marker it
   cannot prove is outside the code. Fences inside blockquotes (a line starting
   with `>`) never match because the line does not start with spaces and a fence
   character.
2. **Raw HTML blocks that can span blank lines.** Opened by a line matching
   `^ {0,3}<!--` or `^ {0,3}<(script|pre|style|textarea)(?=[\s>]|$)`
   (case-insensitive); closed by `-->` or the matching `</tag` on a line, which
   may be the opening line. Lines from the opener through the closer inclusive
   are ignored. Other HTML blocks end at the next blank line, which already
   breaks a run, so they need no state.

### 1.2 Candidate runs and blank boundaries

Outside §1.1, a **run** is a maximal sequence of consecutive candidate-marker
lines. A run qualifies only when:

- the line immediately before the run is blank (only spaces/tabs), or the run
  starts at line 1; and
- the line immediately after the run is blank, or the run ends at the last
  line.

Every candidate line in a qualifying run is a marker; every candidate line in
a non-qualifying run is ordinary text. Blank means spaces/tabs only; a line
with a lone `\r` after terminator stripping is blank.

### 1.3 Fixture cases (all must hold in both languages)

| Input (`\n` shown as line breaks) | Markers |
|---|---|
| `[TODO: a]` | 1: todo `a` |
| `[TODO: a]`⏎`[DONE: b]` | 2: todo `a`, done `b` (one run) |
| `text`⏎`[TODO: a]` | 0 (not blank before) |
| `[TODO: a]`⏎`text` | 0 (not blank after) |
| `[TODO: a]`⏎⏎`text` | 1 |
| `text`⏎⏎`[TODO: a]`⏎⏎`text` | 1 |
| `[TODO: a]`⏎`[DONE: b]`⏎`text` | 0 (whole run fails) |
| `   [TODO: a]` | 0 (leading spaces) |
| `[TODO: a] ` | 0 (trailing space) |
| `[TODO: ]` / `[TODO:    ]` | 0 (empty text) |
| `[TODO: a]`⏎⏎`[DONE: b]` | 2 (two runs) |
| `[TODO: a\]b]` | 1: text `a]b` |
| `[TODO: a\\b]` | 1: text `a\b` |
| `[TODO: a\nb]` (literal backslash-n) | 1: text `a\nb` (only `\\` and `\]` unescape) |
| `[TODO: a](url)` | 0 (text after `]`) |
| `- [TODO: a]` / `> [TODO: a]` / `\| [TODO: a] \|` | 0 |
| ` # H`⏎`[TODO: a]` (no blank line) | 0 |
| ```` ``` ````⏎`[TODO: a]`⏎```` ``` ```` | 0 |
| `~~~js`⏎`[TODO: a]`⏎`~~~` | 0 |
| `    ```` ``` ````⏎`[TODO: a]`⏎`    ```` ``` ```` | 0 (4-space indent is not a fence; the marker is indented too → 0) |
| `  ```` ``` ````⏎`  [TODO: a]`⏎`  ```` ``` ```` | 0 (opener and closer share the 2-space indent) |
| `- item`⏎⏎`  ```` ``` ````⏎`  code`⏎⏎```` ``` ````⏎⏎`[TODO: a]` | 0 (the 2-space opener is not closed by the column-0 fence; in CommonMark the marker is inside the second code block) |
| `<pre>`⏎`[TODO: a]`⏎`</pre>` | 0 |
| `<!--`⏎`[TODO: a]`⏎`-->` | 0 |
| Every case above with `\r\n` line terminators | same items, same text (the `\r` is part of the terminator) |
| `[TODO: one]`⏎⏎`[DONE: two]`⏎⏎`[TODO: one]` | 3; the third has `occurrence` 1 |

Case-insensitivity: `[todo: a]` is a marker (state `todo`); the scanner accepts
it and a toggle writes the canonical uppercase keyword. A rewrite leaves
everything outside the keyword untouched, so an untouched lowercase marker
stays lowercase.

---

## 2. HTTP routes

Both routes are in `app.py`. Both call `_unknown_workspace_response()` after
their auth decorator (`app.py:1312`) and resolve files under `current_root()`.
`/api/todos` is added to `_GATED_READ_PATHS` (`app.py:237-241`) so it receives
`Cache-Control: no-store, private`. The exact JSON schemas also belong in
`docs/contracts/http-api.md` and the `/agent.md` route table at landing.

### 2.1 `GET /api/todos`

Decorator: `@read_login_required` (admin or viewer; bypasses when auth is off).

- Walks the current workspace with `_iter_search_targets(None, "", root, budget)`
  (`app.py:5069-5107`) under `_ScanBudget(SCAN_TIMEOUT_SECONDS)` (`app.py:5020-5054`);
  every file it would list for search is scanned.
- Each file is read with strict UTF-8 (`encoding="utf-8"`). Unreadable files and
  files that fail UTF-8 decoding are skipped, never listed, so every listed
  item is toggleable. A `UnicodeDecodeError` is not an error response.
- Runs the §1 scanner. `items` is sorted by `(file, line)`.
- Response 200:

```json
{
  "items": [
    {"file": "notes/a.md", "line": 12, "state": "todo", "text": "fix the rate", "occurrence": 0}
  ],
  "timedOut": false
}
```

- `timedOut` is true when the scan budget tripped and `items` is partial. No
  result cap is applied; the timeout is the only bound.

### 2.2 `POST /api/todos/state`

Decorator: `@admin_required` (viewer → 403, `app.py:849-865`).

Request body:

```json
{"path": "notes/a.md", "line": 12, "text": "fix the rate", "expectState": "todo", "state": "done"}
```

Validation, in order:

1. `path` is a string, `line` an integer ≥ 1, `text` a string, `expectState` and
   `state` each `"todo"` or `"done"`, `state != expectState` (else 400).
2. `safe_path(path, current_root())` non-null; no path segment starts with `.`;
   the path ends in `.md` (case-insensitive). Else 400 `Invalid path`.
3. The path is an existing regular file, else 404 `File not found`.

Then, inside the note write lock (§3.1), it reads the file strictly as UTF-8
(invalid UTF-8 → 400 `Note is not valid UTF-8`), scans it with §1, and looks
for an item with the same `line`, `text` and `expectState`. If none exists →
409:

```json
{"error": "This todo changed or moved. Refresh the list.", "code": "stale"}
```

Otherwise it replaces only the keyword on the requested line (the four
characters right after `[`) with the canonical uppercase target keyword, writes
the new content, and returns 200:

```json
{
  "path": "notes/a.md",
  "item": {"file": "notes/a.md", "line": 12, "state": "done", "text": "fix the rate", "occurrence": 0},
  "content": "…the whole new file text…",
  "size": 1234,
  "mtime": 1767225600.0
}
```

`content`, `size` and `mtime` use the same names and meaning as `GET /api/file`
(`app.py:4615`), with one required detail: `content` is **LF-normalized**
exactly as `GET /api/file` returns it (that route reads with universal
newlines, `app.py:4611`), and `size` is `len(content)` — the text length, not
the disk byte count. CodeMirror's document text and `viewer.isDirty`
(`viewer.js:1759-1767`) compare against LF text, so handing the viewer CRLF
bytes would mark an untouched note dirty on the next render (I10). The file on
disk keeps its original line endings (§3.2). The item is recomputed from the
written text, so `occurrence` is current.

400/401/403/404/409/500 use the app's `err()` shape `{"error": "..."}`
(`app.py:379-385`). A 409 always means "rescan the list"; the client does not
retry blindly.

---

## 3. Write protocol

### 3.1 One in-process note write lock

The server runs one process (`app.run`, threaded). Add a module-level
`_note_write_lock = threading.RLock()` in `app.py`. Hold it for the whole
read-modify-write of:

| Route | Section under the lock |
|---|---|
| `POST /api/file` (`app.py:4618-4641`) | `atomic_write` |
| `POST /api/file/append` (`app.py:4644-4686`) | open + write loop + `fstat` |
| `POST /api/edit` (`app.py:4689-4745`) | read → `_apply_edits` → `atomic_write` |
| `/api/create` (`app.py:4751` handler) | existence check → content seed → `atomic_write` |
| `/api/move` (`app.py:4818`) | destination check → rename/link |
| `/api/copy` (`app.py:4916`) | destination check → write |
| `/api/delete` (`app.py:4996`) | existence check → unlink/rmdir |
| `POST /api/todos/state` | existence check → read → scan → verify → rewrite → write |

Request-shape validation (types, `safe_path`, `.md`/hidden checks, 400s that do
not depend on the filesystem) stays outside the lock. Without the shared lock a
whole-file save, append, AI patch, create, move, copy or delete that lands
between the todo route's read and write is erased or resurrected by the todo
route's write, and two todo toggles in one file lose one change. No route
changes its behavior beyond taking the lock. Multi-process deployment is out of
scope and already unsupported by the rest of the server.

### 3.2 Byte preservation

- Read with `open(path, "r", encoding="utf-8", newline="")` so `\r\n` and `\r`
  line endings are preserved, and decode strictly.
- Split lines only on the three terminators of §0.1: scan for the next
  `\r\n`, `\r` or `\n` and carry it with its line. Do **not** use
  `str.splitlines()`: it also splits on `\v`, `\f`, `\x1c`–`\x1e`, `\x85`,
  `\u2028` and `\u2029`, which the JavaScript scanner does not treat as line
  breaks, so `line` would disagree for pasted text containing them. The
  JavaScript side uses the same three-terminator scan, not `split(/\r?\n/)`
  alone (it also misses a lone `\r`).
- Rewrite the keyword characters on the target line only. Everything else,
  including the original line terminator and a missing final newline, stays.
- Write bytes: add `atomic_write_bytes(path, data: bytes)` next to
  `atomic_write` (`app.py:428-441`), same unique temp name via `_tmp_suffix()`
  and `os.replace`, opened `"wb"`. This avoids any newline translation.
- The existing route's symlink behavior is unchanged: `os.replace` on a symlink
  path replaces the link with a regular file. Notes are plain files; this
  design does not introduce symlink-aware writes.

---

## 4. Rendering

### 4.1 A source preprocessor, not a marked extension

`static/js/todo-markers.js` (new, IIFE, extends `window.NB`, loaded before
`viewer.js` and added to `static/sw.js` `PRECACHE`) exposes
`NB.todoMarkers`:

```text
matchLine(line) -> { state, text } | null     // §0.1, candidate only
scan(markdown) -> [{ line, state, text, occurrence }]   // §1, the full rule
toHtml(markdown) -> string                    // rendered-source transform
escapeText(text) -> string                    // \ -> \\ then ] -> \]
unescapeText(raw) -> string
```

`toHtml` runs §1 on the source and replaces each **qualifying run** (one or more
consecutive marker lines) with exactly one generated raw HTML block:

```html
<div class="nb-todo-group">
<div class="nb-todo" data-nb-todo-state="todo">fix the rate</div>
<div class="nb-todo" data-nb-todo-state="done">book the room</div>
</div>
```

One `.nb-todo` child per marker line, in source order. The item text is
HTML-escaped (`&`, `<`, `>`). There are no blank lines inside the block; the
run's original surrounding blank lines stay.

**One run = one top-level element.** In the raw source the run is one paragraph
token; in the generated source it is one HTML-block token; `toHtml` renders one
`.nb-todo-group` element. The hybrid block alignment pairs top-level tokens with
top-level elements one to one (`tokenElementCount`, `hybrid.js:1574-1580`;
`buildAlignment`, `hybrid.js:1987-2015`), so a two-marker run does not break the
splice path: token count 1, element count 1. `savedTokenKey`
(`hybrid.js:2353`) and `savedRenderSignature` (`hybrid.js:10766-10779`) see the
same single element because they parse through `toHtml` too.

The run's surrounding blank lines stay, so marked parses the block as raw HTML
(HTML block type 6) and leaves it alone. Lines inside the ignored regions of
§1.1 are never touched. In the ordinary cases the rendered block set and the
scanned marker set are the same by construction; §10 lists where a conservative
scanner can differ.

Call sites — every place that parses **note content** applies `toHtml` before
`marked.parse` (route the hybrid sites through one helper so a new site cannot
miss it):

| File | Site |
|---|---|
| `viewer.js` | the preview render (`viewer.js:659`) and any live-preview render that goes through it |
| `hybrid.js` | `renderMarkdown` (`hybrid.js:3081-3085`), `savedRenderSignature` (`hybrid.js:10766-10779`), and `savedTokenKey` (`hybrid.js:2353`, whose `raw` is source, not HTML). `htmlTokenElementCount` (`hybrid.js:1600`) parses an already-generated HTML token and needs no transform. `normalizeForComparison` (`hybrid.js:3149-3163`) parses nothing; it must key the generated div as content (§5.1). `isNoOpMarkdown` (`hybrid.js:10620`) compares strings only. |
| `export.js` | the export document render (`export.js:409`) |

`ai.js`'s reply render (`ai.js:2213`) deliberately does **not** apply it: an
assistant message is not a note, and a marker in a reply shows as literal text.
The AI untrusted path is unchanged.

### 4.2 CSS and export

- `static/css/style.css`: a `.nb-todo-group` block holding one `.nb-todo` row
  per marker (a leading checkbox drawn in CSS, the
  `data-nb-todo-state="done"` text struck through and muted). Layout and tokens
  are owned by the UI spec; this document owns the selectors:
  - `.markdown-body .nb-todo-group` (the block; no extra box)
  - `.markdown-body .nb-todo` (one row; reader/hybrid/export host)
  - `.markdown-body .nb-todo::before` (the drawn checkbox, `aria-hidden`
    because it is a pseudo-element; the row has no interactive control in
    the reader)
  - `.markdown-body .nb-todo[data-nb-todo-state="done"]`
  - `.nb-todo-flash` (the transient jump highlight, removed by JS). It is
    **chrome**: add it to `CHROME_CLASSES` (`hybrid.js:306-314`) so
    `withoutChromeClasses` and the change hash ignore it, and clear an active
    flash when hybrid enters or a save starts. Otherwise a save inside the
    1600 ms window compares `class="nb-todo nb-todo-flash"` against the saved
    signature's `class="nb-todo"` and triggers an I10 rebuild.
- `export.js`'s `exportCss` (`export.js:782-990`) mirrors the same rules so a
  PDF/HTML export shows checkboxes and strike-through exactly as the screen
  does.
- The block carries no control and no copy button. Toggling happens only in the
  Todos view (§6), except for editing the marker source in an editor.

---

## 5. Hybrid (WYSIWYG) round-trip

The generated `div.nb-todo-group` (and its `.nb-todo` children) is an
**app-owned editable block**, not authored raw HTML and not an atomic plugin
block.

### 5.1 Classification hooks (`hybrid.js`)

The generated `div.nb-todo-group` and its `.nb-todo` children are `DIV`s,
which are in `RAW_HTML_TAGS` (`hybrid.js:157-162`) and are normally treated as
authored raw HTML in two places: `markRawBlockProvenance` (`hybrid.js:3029-3043`,
called first by `markRawHtmlBlocks`) sets `data-hybrid-raw-html` on every
top-level raw-tag child, and `markRawHtmlBlocks` (`hybrid.js:3046-3068`) sets
`data-hybrid-authored` on unmarked raw tags. Either marker sends the div to the
`raw-html-block` or `raw-html-inline` Turndown rule, which would write the
`<div>` into the note. Add the todo block to the same exemption set the
wikilink and list-category markers already use, keyed on an ancestor or self
carrying `data-nb-todo-state` on a `.nb-todo`, or the group class
`nb-todo-group`:

- `markRawBlockProvenance`: skip a top-level `.nb-todo-group` (and its
  descendants) before the raw-tag loop.
- `markRawHtmlBlocks`: skip any element inside a `.nb-todo-group` or carrying
  `data-nb-todo-state`; the existing `closest("[data-hybrid-raw-html]")` shield
  no longer applies once provenance is exempted, so the skip must be explicit.
- `isAuthoredRawElement` (`hybrid.js:676-687`): return false for them, so the
  `raw-html-inline` rule cannot match.
- `chromeNodeKind` (`hybrid.js:1657-1685`): return `null` for them, so neither
  the change hash nor `stripHybridChrome` treats them as chrome.
- `stripHybridChrome` (`hybrid.js:935-978`): the filter removes only
  `data-hybrid-*` and injected attributes; keep `data-nb-todo-state`, the
  `nb-todo-group` class and the `nb-todo` class. Add a test that proves they
  survive.
- `canonicalSubtree` (`hybrid.js:1846-1880`): a `DIV` without
  `data-hybrid-raw-html`/`data-hybrid-authored` is currently collapsed to an
  unmarked `<P>` and its attributes dropped. Key the group and its children as
  content `DIV`s with their `class` and `data-nb-todo-state`, so a todo group
  never collides with a same-text paragraph in `liveRenderSignature` /
  `savedRenderSignature` / `blockHashes` / layout baselines.
- Paste sanitizer (`hybrid.js:8950-8990`): no exemption. A pasted todo block
  loses its attributes and class and becomes plain text (documented in §10);
  a paste never creates or duplicates a marker.
- `escapeRawHtmlEntities` (`hybrid.js:1196`, `1419-1438`): skip lines that are
  qualifying markers in the serialized text (`NB.todoMarkers.scan(md)`). Item
  text is plain text and `toHtml` HTML-escapes it on every render; escaping
  `<tag>`/`&entity;` into the note would change the item's visible text
  (`use <b>` → `use &lt;b&gt;`) and break the byte round-trip. Non-qualifying
  marker-shaped prose is escaped as before.
- `savedTokenKey` (`hybrid.js:2456`): when called for a layout baseline token,
  qualify the token against the whole source's qualifying marker lines
  (`collectLayoutBaseline` passes them) instead of parsing the token raw
  alone. Parsed alone, a marker-shaped paragraph that is not a marker in the
  document context (directly after a heading, no blank line) would get
  artificial BOF/EOF boundaries and be keyed as a todo group. Only a token
  whose first source line is a qualifying marker runs through `toHtml`.

### 5.2 Turndown rule

Register a todo rule in `ensureTurndown` **last in the setup** — after the
`paragraph` rule (`hybrid.js:586-592`), `raw-html-block` (`:599-606`) and
`raw-html-inline` (`:630-635`). `addRule` unshifts
(`turndown.browser.js:369-371`), so the last-added rule is checked first; the
exemptions above are still required (otherwise provenance changes the node
before any rule runs), and the ordering is the second line of defence.

```text
filter: DIV with class nb-todo-group
replace_with:
  lines = []
  for each direct child matching ".nb-todo[data-nb-todo-state]":
    text = collapse(todoText(child)).trim()
    if text != "": lines.push("[" + STATE + ": " + escapeText(text) + "]")
  lines.length == 0 -> ""
  else              -> "\n\n" + lines.join("\n") + "\n\n"
```

`STATE` is `TODO` or `DONE` from the child's `data-nb-todo-state`.
`todoText(child)` walks the node's children: a text node contributes its value,
a `<br>` contributes one space, and a block-level child (`DIV`, `P`) contributes
a space before and after its own text. Do not read `node.textContent` directly:
`<br>` and block boundaries contribute no characters, so `fix<br>rate` would
serialize as `fixrate`. `collapse` then replaces every run of whitespace
(including the spaces just added) with one space, so a malformed multi-line
item still serializes to one legal marker line. A child emptied by editing is
dropped; a group with no non-empty child emits nothing. Text the browser leaves
directly in the group outside any `.nb-todo` child (a split artifact) is
emitted as a separate **escaped** prose paragraph — `turndownSvc.escape`,
blank-line separated from the marker lines — so Markdown syntax in it cannot be
written raw and the marker run stays blank-bounded; no typed text is dropped on
save.

The `paragraph` rule would otherwise write the group as plain prose; the
raw-HTML rules would write the `div`s literally. Both are prevented by §5.1 and
this rule.

### 5.3 Behavior matrix

| Edit in WYSIWYG | Result on Save |
|---|---|
| Change the item text | Same state, new text; `\` and `]` escaped; blank lines around the marker come from block separation |
| Delete only the text (empty or whitespace) | That `.nb-todo` child is dropped from the output; a group with no non-empty child emits nothing → the marker line disappears |
| Delete the whole block | Marker disappears |
| Press Enter inside a todo block | The browser splits the editable block; the marked `div` keeps the text on its side and writes one marker, the unmarked sibling is ordinary prose (browser paragraph behavior, no special case) |
| Shift+Enter (`<br>`) inside a todo block | `todoText` turns the `<br>` into a space, then `collapse`: `fix<br>rate` → `fix rate` |
| Change the state in WYSIWYG | Not offered (no in-page checkbox); state changes from the Todos view. Editing the keyword requires source mode |
| Type `[TODO: x]` as prose | Saved as prose unless the bytes already form a qualifying marker run on disk; if they do, the next render/compare shows the todo block and the existing render-check rebuilds the page from the file (`savedRenderSignature` / `liveRenderSignature`, I10) |
| Paste a copied todo block | Plain text (attributes stripped); never a second marker |
| No-op save | Writes nothing, as today (`isNoOpMarkdown`) |
| Any save with a todo | `savedRenderSignature` re-renders the written bytes through `toHtml` + marked; the live `.nb-todo-group` equals the re-rendered one (same attrs via `canonicalSubtree`), so the render check passes without a rebuild |
| A note with a two-marker run | One `.nb-todo-group` element (one `.nb-todo` child per marker); the raw source lexes the run as one paragraph token, so `buildAlignment` stays 1:1 and untouched blocks keep their bytes on save |

### 5.4 Source mode

No special handling: the marker lines are plain text in CodeMirror. Editing the
keyword or text by hand is the authoring path. The Todos view rescans on
`file:saved` (§7).

---

## 6. Jump to a marker in the page

`NB.viewer.jumpToTodo({ line, text, occurrence })` (new, next to `jumpToMatch`,
`viewer.js:2069-2092`; returns true when a target was found and scrolled):

- Calls `cancelReadPosRestore()` so the per-tab scroll restore does not override
  the jump (the same guard `jumpToMatch` uses).
- In reader or hybrid mode: take `#viewer-content .nb-todo` elements whose
  trimmed `textContent` equals `text`; pick the `occurrence`-th; if there are
  fewer, pick the first; if none, return false. Add `nb-todo-flash` for 1600 ms
  and `scrollIntoView({behavior: "smooth", block: "center"})`. The class is
  chrome and stripped from every hybrid key and save (§4.2).
- In source-edit mode: read `NB.cmEditor.getValue()`; when the note is clean,
  compute the character offsets of `line` and call a new
  `NB.cmEditor.revealRange(from, to)` helper in `cm-bridge.js`. It dispatches
  `{selection: {anchor: from, head: to}, scrollIntoView: true}` and focuses the
  editor. Plain `setSelection` (`cm-bridge.js:554-559`) only moves the
  selection and focuses; without `scrollIntoView` CodeMirror does not scroll to
  it. When the editor is dirty the line number may not match the buffer, so the
  jump only opens the note.
- The view opens the note with `await NB.tabs.open(path)`, checks
  `NB.tabs.getActive() === path` and `NB.tabs.isOpen(path)` (the `openHit`
  pattern and its rollback, `activity.js:1725-1756`), then calls
  `jumpToTodo(item)` on the next frame. On failure it calls a newly exposed
  `NB.app.reportOpenError(path, err)`, a thin export of the app-level overlay
  currently private at `app.js:1674`. `NB.tabs.open` returns true even when
  activation fails (`tabs.js:1004-1021`), so the `getActive` check is the
  failure test.

---

## 7. Client refresh and self-save protocol

### 7.1 View refresh triggers (`todos-view.js`)

- Scan on first mount and whenever the view becomes visible:
  `activity:changed` with `id === "todos"` (the Recent pattern,
  `activity.js:1033-1038`).
- While visible, rescan (debounced 300 ms, one timer) on: `tree:refreshed`,
  `file:saved`, `ai:applied`, `file:external-change`, `file:deleted`,
  `file:moved`. While hidden, mark stale instead and rescan on the next
  activation. No polling.
- A manual refresh button always rescans.
- Each GET carries a sequence number; a response older than the newest issued
  GET is dropped. Every successful POST response also increments the sequence
  (invalidating GETs already in flight), so a GET that read the file before the
  toggle cannot resolve afterwards and replace the toggled row with its older
  copy; when a GET was in flight, a fresh scan is queued after it settles so a
  stale-failure rescan is never lost. Activation and the events above queue a
  scan when one is already in flight rather than returning silently.
  `aria-busy` placement is owned by `docs/ui/todos-view.md` §3/§6.2.
- `timedOut: true` shows the partial-scan notice (`docs/ui/todos-view.md`
  §6.2). A failed GET shows the
  error state with Retry, keeping any previous list hidden, not stale.
- Unopened files edited outside the app emit no watcher event (the watcher
  tracks only opened files; `watcher.js:211-244`). Activation and the manual
  refresh cover them.

### 7.2 Toggle protocol

For item `{file, line, text, state: expectState}` → target `state`:

1. Refuse (control disabled with its reason title) when the role is not admin
   (`NB.pageRole() !== "admin"`), or when `file` has unsaved edits:
   `NB.viewer.isDirty(file)` or (`file === NB.viewer.getPath()` and
   `NB.hybrid.isDirty()`). The view repaints this disabled state without a new
   scan on `viewer:dirty-changed`, `tabs:changed` and `file:open`.
2. Put the row in the busy state; disable its checkbox; remember the key
   `file + "\u0000" + line + "\u0000" + text` so a second click is ignored.
   Toggles for the same file are **serialized** through one per-file promise
   chain, so two responses that each carry the whole file can never arrive out
   of order and roll the viewer cache back to an earlier write.
3. When the queued POST actually starts and `NB.tabs.isOpen(file)`, call
   `NB.watcher.noteSelfSave(file)` (`watcher.js:143`, 1.5 s window) and keep
   the previous deadline it returns. `noteSelfSave` is armed just before the
   request; if the response is a definite HTTP error (`err.status > 0` — the
   route wrote nothing), call `NB.watcher.restoreSelfSave(file, prev)` so a
   real external change inside that window is not swallowed. A transport error
   keeps the window because the write may have committed.
4. `POST /api/todos/state` with `{path: file, line, text, expectState: state,
   state: target}`.
5. On 200:
   - If the note is open, emit `NB.evt.emit("todos:applied", {path: file,
     data: {content, size, mtime}})`. The viewer handles it in §7.3.
   - Replace the local item with the returned `item` and update counts; rows
     re-sort only on the next scan.
6. On 409 (stale) or 404 (gone): rescan the list and show the stale status
   line. The clicked row is not retried.
7. On 400/403/500/network: clear busy, restore the checkbox, and show the
   generic toggle-failure line; the next scan corrects the list.

All user-visible copy for these states is owned by
`docs/ui/todos-view.md` §7; the server's `error` strings are diagnostic and are
never displayed verbatim.

### 7.3 Viewer refresh: `todos:applied`

Factor the body of the existing `ai:applied` handler (`viewer.js:2254-2287`)
into one helper `applyAppliedContent(path, data, { guardDirty })` used by both
listeners; an AI patch and a todo toggle both write a file through the server
and hand the viewer fresh bytes.

- No cache entry for `path`: do nothing (an unopened note is fetched when
  opened).
- Open and clean: if `data.mtime` is older than the cached `t.mtime`, ignore
  the payload (an out-of-order response must not overwrite newer bytes); then
  apply exactly as `ai:applied` does today — call
  `NB.watcher.noteSelfSave(path)` / `noteOpened(path, data.mtime)`, update
  `content`, `savedContent`, `mtime`; when active, reload CM6 in source mode,
  `NB.hybrid.refreshFromContent` in hybrid, or re-render the preview. (The
  mtime guard is shared with `ai:applied` and only skips strictly older
  values.)
- Open and **dirty** (the user typed during the request), when `guardDirty` is
  true: do not overwrite the buffer or the surface. Emit the existing conflict
  path `NB.evt.emit("file:external-change", {path, data})` so the viewer shows
  its normal "changed on disk" prompt; the buffer survives and the conflict is
  visible. The cache's saved baseline is not silently advanced. The Todos view
  will show the new state on its next scan.
- `todos:applied` always passes `guardDirty: true`. `ai:applied` passes
  `guardDirty: false` and keeps its current unconditional behavior, so the AI
  apply flow and its tests do not change.

---

## 8. Storage and configuration

- No server-side todo storage.
- New config key `todosShowDone` (boolean, default `false`) in
  `config/config.json`: added to `DEFAULTS` in `app.js`, with
  `NB.app.getTodosShowDone()` / `NB.app.setTodosShowDone(bool)` using the
  existing per-key persist pattern. It is UI state only; the server stores it
  verbatim like every other key.
- The view id `todos` joins `_ACTIVE_VIEWS` (`app.py:1458-1459`), after `tags`,
  before `outline`, and registers in `activity.js` in the same slot with
  `icon: "nb-icon-task"` (sprite exists, `templates/index.html:289`),
  `label: "Todos"`, default side left. `_VIEW_SIDES` is unchanged.
- Host: `templates/_side_panels.html` gets
  `{% elif vid == 'todos' %}` + empty `#todos-view` after the `tags` branch
  (`_side_panels.html:48-49`).

---

## 9. Files and module boundaries

| File | Change |
|---|---|
| `app.py` | §1 scanner (`_scan_todo_markers`, `_todo_match_line`), `_note_write_lock`, `atomic_write_bytes`, routes `GET /api/todos`, `POST /api/todos/state`, `_GATED_READ_PATHS`, `_ACTIVE_VIEWS` |
| `static/js/todo-markers.js` | new; §1 `scan`, `toHtml`, `matchLine`, escapes; no DOM, no fetch |
| `static/js/viewer.js` | apply `toHtml` before note parse; `jumpToTodo`; factor the applied handler (`guardDirty` option) and listen for `todos:applied` |
| `static/js/cm-bridge.js` | `revealRange(from, to)` — selection + `scrollIntoView: true` + focus (new) |
| `static/js/hybrid.js` | apply `toHtml` at every note parse and the comparison render; §5.1 exemptions; §5.2 Turndown rule |
| `static/js/export.js` | apply `toHtml`; `.nb-todo` rules in `exportCss` |
| `static/js/todos-view.js` | new; the view, fetch/mutate/refresh (§7.1–7.2), jump wiring (§6); owns no marker parsing |
| `static/js/api.js` | `getTodos()` → `GET /api/todos`; `setTodoState(...)` → `POST /api/todos/state` |
| `static/js/activity.js` | `register({id:"todos", icon:"nb-icon-task", label:"Todos", …})` |
| `static/js/app.js` | `todosShowDone` default and getter/setter; expose the existing private `showOpenError` (`app.js:1674`) as `NB.app.reportOpenError(path, err)` |
| `static/js/watcher.js` | `noteSelfSave(path)` returns the previous deadline; new `restoreSelfSave(path, prev)` puts it back when a refused write wrote nothing |
| `templates/_side_panels.html` | `#todos-view` host |
| `templates/index.html` | `todos-view.js` and `todo-markers.js` script tags (`todo-markers.js` before `viewer.js`; `todos-view.js` after `activity.js`), CSS |
| `static/css/style.css` | §4.2 selectors and the view styles owned by the UI spec |
| `static/sw.js` | add both new scripts to `PRECACHE`; bump `CACHE` |

`todo-markers.js` is shared by `viewer.js`, `hybrid.js`, `export.js` and the
tests; it is not a `NB.blocks` renderer (no fence, no registry entry, no
agent-prompt sync) and it registers no marked extension.

---

## 10. Limits (documented, not defects)

- One item per line; text is plain text (no emphasis, code, links or newlines
  inside an item). Markdown syntax inside the brackets is displayed literally
  and preserved on a no-op; editing in WYSIWYG normalizes entities/whitespace.
- Markers need column 0 and blank lines around their run. A marker pasted into
  a list item, quote, table, paragraph or indented line is ordinary text.
- Markers inside `<pre>`, `<script>`, `<style>`, `<textarea>`, HTML comments
  and fenced code are ignored by both sides. HTML block types 3–5 (`<?`, `<!`,
  `<![CDATA[`) are not treated as raw regions; a marker inside one would be
  listed and rendered inside that raw block. This is accepted.
- The scanner's fence rule is conservative: a fence closes only at its
  opener's indentation, so a CommonMark opener closed at another indentation
  stays "open" and later markers after a real code block are skipped until a
  matching close appears (false negatives, never an injection into the code).
  Both the scanner and `toHtml` use this one rule, so a listed item is always
  transformed; the preprocessor never edits an ignored region.
- Pasted todo blocks in WYSIWYG become plain text; WYSIWYG has no in-page
  toggle and no live marker creation (source mode is the authoring path).
- The note write lock is in-process; a multi-process server is unsupported (as
  it already is).
- Two markers with identical text in one file are distinguished on jump by
  `occurrence`; if the rendered page and the scan disagree, the jump falls back
  to the first matching block.

---

## 11. Verification map

### 11.1 Shared scanner fixtures

`tests/fixtures/todo_markers.json`: an array of
`{"name", "markdown", "items": [{"line","state","text","occurrence"}]}` cases
covering every row of §1.3. Read by:
- `tests/test_app.py` → calls the Python scanner.
- `tests/dom/test_dom.js` → calls `NB.todoMarkers.scan`.

### 11.2 Backend (`tests/test_app.py`)

- Scanner: the shared fixture; CRLF and missing-final-newline inputs; case
  variants; a `\u2028`-containing line does not shift line numbers.
- `GET /api/todos`: 401 when gated and unauthenticated, 200 for admin and
  viewer, `Cache-Control: no-store, private`, unknown-workspace error, hidden
  and non-`.md` files excluded, invalid-UTF-8 file skipped, sort order,
  `timedOut` with a zero/tiny budget (monkeypatch the constant), occurrences
  across states.
- `POST /api/todos/state`: viewer 403; 400 missing/bad fields and
  `state == expectState`; invalid path, hidden path, non-`.md` path; 404; happy
  todo→done and done→todo; response content/size/mtime and item; only the
  keyword changed (CRLF file stays CRLF on disk, no final newline stays absent,
  other markers untouched); response `content` is LF-normalized and equals what
  a following `GET /api/file` returns; 409 on wrong line/text/state; non-UTF-8
  file 400; the file is byte-identical after a 409.
- Lock: a threaded test that holds `_note_write_lock` blocks a todo toggle
  until released (or an equivalent ordering test with two toggles in one file
  both landing); a move/delete contending with a toggle either lands before
  the locked read or after the write, never inside it.
- Route-list updates: `/api/todos` in the gated-read no-store list and the
  read-gated 401 list (`tests/test_app.py:773-818`); `/api/todos/state` in the
  viewer-403 mutating list (`:2563-2580`) and admin list (`:2582-2602`);
  `DATA_ROUTE_CALLS` (`:6882-6896`) gains both.
- View registry: the `_ACTIVE_VIEWS` / registration parity tests
  (`tests/test_app.py:687-739`) pass once `todos` is added; `CACHE` at `:329`
  is bumped with `sw.js`.

### 11.3 Frontend jsdom (`tests/dom/test_dom.js`)

- Fixture host `#todos-view` in the harness DOM (`:334-355`), `evalIn` for
  `todo-markers.js` before `viewer.js` and `todos-view.js` after `activity.js`
  (`:3322-3381`).
- Scanner: the shared fixture through `NB.todoMarkers.scan`.
- `toHtml` + marked: a qualifying run becomes one `.nb-todo-group` with one
  `.nb-todo` child per marker (correct state and escaped text) and exactly one
  top-level element; each §1.3
  negative case stays literal Markdown, including the list-indented fence case;
  a run of markers, a marker at BOF/EOF, and markers separated by blank lines;
  the ignore regions unchanged.
- View: GET render grouped by note; count; show-done toggles config and shows
  done rows struck through; checkbox click sends the exact POST body and does
  not open the note; row click opens and calls `jumpToTodo`; second click while
  busy ignored; read-only and dirty-target disabled reasons; 409/404 rescan and
  status; GET error/Retry; empty states; `timedOut` notice; sequence guard drops
  an older GET, and a POST response invalidates an in-flight GET; events
  trigger rescan while visible, not while hidden; activation rescans; an open
  failure calls `NB.app.reportOpenError`.
- `jumpToTodo`: picks the `occurrence`-th matching block, scrolls and flashes,
  removes the class; falls back to the first; source-edit mode calls
  `NB.cmEditor.revealRange` (spy on the dispatch spec proving `scrollIntoView:
  true`) when clean and only opens when dirty.
- Viewer `todos:applied`: clean preview re-renders; clean source/hybrid session
  reloads in place (same as `ai:applied`); dirty-at-response goes to the
  conflict prompt and keeps the buffer.
- Hybrid: enter with a marker; the todo div carries neither
  `data-hybrid-authored` nor `data-hybrid-raw-html`; edit text → expected
  marker bytes; empty child → line removed; `]` and `\` typed in WYSIWYG are
  escaped; `fix<br>rate` saves as `fix rate`; no-op save writes nothing; split
  by Enter; paste strips the block; a note with a **two-marker run** edited in
  another paragraph keeps the run's bytes untouched (alignment is 1:1, splice
  does not fall back to a whole-DOM rewrite); a save while `nb-todo-flash` is
  on the div does not produce an I10 rebuild; closing/reopening a note keeps
  one rendered block per marker.
- Export: HTML export contains the `.nb-todo-group` blocks and the `.nb-todo`
  CSS rules.
- Structural: `index.html` script order, `sw.js` PRECACHE entries, view id
  lists and mobile rail/More assertions updated
  (`:47577-47599`, `:36330-36445`, `:54223-54363`, `:54739-54820`).

### 11.4 Real browser and manual

- New `tests/browser/test_todos_view_browser.js` for the measurements and flows the UI
  spec's ACs name (running the view in Chromium), registered with
  `node tests/browser/run_all.js`; the existing `test_mobile_browser.js` rail /
  More assertions gain the `todos` view.
- Manual smoke: create a note with two open and one done marker; toggle from
  the view; watch the open note re-render; toggle while the note is open in
  source and hybrid edit modes; CRLF file; export PDF/HTML; phone drawer.

---

## 12. Docs to update at landing

- `docs/architecture/markdown.md`: a "Todo markers" section next to "Wikilinks"
  stating that the syntax is a source-preprocessor + raw HTML block, not a
  marked extension, with the call sites.
- `docs/architecture/hybrid-editing.md`: the todo block in the
  app-owned-elements list and the round-trip rule.
- `docs/contracts/http-api.md`: the two routes and the 409 code.
- `docs/contracts/configuration.md`: `todosShowDone`.
- `docs/architecture/frontend.md`: `todo-markers.js` and `todos-view.js` in the
  script order table; the view id.
- `docs/contracts/http-api.md` / `agent.md`: `/api/todos` and
  `/api/todos/state` in the agent-facing route list.
