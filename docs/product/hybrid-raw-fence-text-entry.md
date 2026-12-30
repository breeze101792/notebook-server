# Hybrid: text entry in a code block created without a click — bugfix spec

Status: implemented (2026-12-30). Host DOM suite: 7,211 ok, 1 pre-existing
failure unrelated to this change (`wallpaper: grid sets background-size: 24px
24px`, from `1401bf4` changing the CSS to `var(--wp-grid-pitch, 24px)`); the
browser suite was not run in the authoring sandbox (no launchable Chromium).
Owner: `design`.
Applies to: `static/js/hybrid.js` (`onPaste`, `onEnterKey`, `insertTextAtCaret`,
the three fence-creation handlers, a new raw-fence resolver and inserter),
`tests/dom/test_dom.js`, `tests/browser/test_block_edit_browser.js`,
`docs/architecture/hybrid-editing.md` §4.9, `docs/testing/browser-audit.md`,
`docs/testing/hybrid-regression-checklist.md`.
Related: [hybrid editing](../architecture/hybrid-editing.md) (§4.9 fenced code
blocks), [browser audit](../testing/browser-audit.md), [hybrid regression
checklist](../testing/hybrid-regression-checklist.md) (G2).

## 1. Problem

In hybrid mode a fence created without a click is a bare `<pre><code>` inside
the note's contenteditable root. Three paths create one:

- the ```` ``` ```` + Enter input rule (`hybrid.js:8327-8342`),
- the edit-bar **Code block** action (`hybrid.js:8560-8569`),
- the context-menu **Insert → Code block** item (`hybrid.js:13075-13086`).

The newline-preserving fence handlers exist only for a fence in the
click-to-edit state (`pre.hybrid-plugin-editing`, entered from
`editPluginSource` at `hybrid.js:12752`):

- the `<pre>` paste listener installed by `wireCommit` (`hybrid.js:12873`,
  `:12916-12926`), and
- the Enter/Tab fence branch in `onEnterKey` (`hybrid.js:7784-7826`), gated
  on `codeEditorAtSelection()` (`hybrid.js:3981-3988`).

The note-root `onPaste` (`hybrid.js:9172-9198`) claims only list-item pastes.
So a paste into a fence that has not been clicked is the engine's native
insertion. Chromium re-shapes multi-line text into sibling nodes / `<br>`, and
turndown's fenced rule saves `code.textContent`, which drops that structure.
The saved fence body is one line. Native Enter has the same effect; Tab moves
focus out of the fence.

Right-click **Paste** happens to reach a raw fence through `doPaste` →
`insertTextAtCaret` (`hybrid.js:8859-8865`), whose `fenceAtRange` branch
accepts any `<pre>` — but it then uses `insertTextIntoFence`, whose
`execCommand("insertHTML")` newline behaviour is only pinned for
opened-fence paste (§9 F4).

Reproduction (owner-confirmed): hybrid mode, in a paragraph type
```` ```python ```` and Enter, paste multi-line code, leave edit mode, save.
The saved fence body is a single line.

**Assumption A1.** The observed failure was on a fence created and pasted into
without a click. A fence opened by clicking already has the interceptors; if
that path loses lines in a particular engine, that is an
`insertTextIntoFence` engine issue, not this design (§9 F4).

## 2. State model

Two fence states stay as they are today:

| State | How entered | DOM | Text entry owner |
| --- | --- | --- | --- |
| Raw fence | created by the three paths above; any bare `<pre><code>` in the note | `<pre><code>` inside the note root | **this fix**: pure DOM insertion + hybrid snapshot undo |
| Opened fence | click on a fence (`onBlockClick` → `editPluginSource`) | `pre.hybrid-plugin-editing[contenteditable=true]` + language chip + `wireCommit` | unchanged: `insertTextIntoFence` (`insertHTML`) + native undo |

This fix makes the two **text-entry** paths (paste, Enter/Tab) recognise the
raw fence. It does not make creation enter the opened state (D1) and does not
change the opened-fence mechanism (D3).

## 3. Requirements

**R1 — Paste into any raw fence keeps newlines.** With the caret (collapsed or
not) inside the single direct `<code>` of a raw fence, a native paste inserts
only the `text/plain` flavour into that `<code>` with `\n` intact, replaces
the selection, keeps one `<code>`, adds no element, and cancels the native
paste. An HTML-only clipboard inserts nothing and still cancels the native
paste. Applies to every raw fence (created, or otherwise un-opened), including
a fence nested in a list item or blockquote.

**R2 — Enter and Tab work in a raw fence.** With the caret in a raw fence's
`<code>` and no Ctrl/Meta/Alt:
- plain Enter (no Shift, not composing) inserts exactly one `\n` into the same
  `<code>` and cancels the key;
- Tab inserts two spaces at the caret and cancels the key;
- Shift+Tab does not move focus out of the fence and inserts nothing.

Shift+Enter keeps its existing "paragraph after the fence" behaviour. Escape,
Backspace, and Delete are not claimed for raw fences.

**R3 — Opened fences are unchanged.** The pre-level paste listener, language
chip, Escape commit, emptied-fence removal, edge delete guards, and native
undo inside an opened fence behave exactly as today. The raw-fence path never
acts on a `pre.hybrid-plugin-editing` (`rawFenceAtRange` excludes it).

**R4 — Other paste paths are unchanged.** Context-menu **Paste** on a raw
fence inserts once and uses the same raw-fence inserter as Ctrl+V. **Paste
without formatting** keeps its existing `doPastePlain` mechanism: it sets
`plainPastePending` (the root branch then stands down) and its one-shot paste
listener reaches a raw fence through `insertTextAtCaret`. Whether
`execCommand("paste")` raises that event is engine-dependent and unchanged
(§9 F5). List-item paste, pastes outside fences, the language chip, and the AI
panel are unchanged. Preview and source modes are unaffected.

**R5 — Saved output is multi-line and clean.** A fence whose body came from a
raw-fence paste or Enter saves every line inside one fenced block with its
language; no `<br>`, HTML, caret artifact, sentinel, or editor chrome reaches
the file. Untouched notes stay byte-identical.

**R6 — Creation DOM is unchanged; undo has a defined granularity.** The three
creation sites still produce the same bare `<pre><code>` with the same
placement and focus: no `hybrid-plugin-editing` class, no `data-fence-lang`,
no language chip until the fence is clicked. Undo:
- creating a fence is its own hybrid undo step: the three handlers cancel
  both pending timers (`inputDebounce` and `historyTimer`), snapshot the
  pre-creation DOM, push the post-creation snapshot synchronously, and
  `pushSnapshot` drops identical consecutive snapshots so the `insertHTML`
  sites' own input event cannot leave a duplicate step (§4.5);
- one Ctrl+Z after a raw-fence paste or Enter returns to the post-creation
  fence with its previous source (the empty code for the repro flow);
- a second Ctrl+Z returns to the pre-creation paragraph.

**R7 — One raw-fence predicate.** "Raw fence" for these paths is defined once
and excludes opened fences, plugin containers, atomic blocks, and a `<pre>`
that does not have exactly one direct `<code>` child.

**R8 — A raw-fence edit never triggers a saved-render rebuild.** After a
raw-fence paste or Enter, a save (mid-edit, exit, or the 5 s autosave) must
report match: no `rebuildFromSaved`, no "Saved — the view was rebuilt from the
file." notice, no `resetHistory()`, no caret/scroll reset. The trailing-newline
difference between the live fence body and the render of the bytes the
serializer just wrote is not a divergence.

## 4. Mechanism

All changes are in `static/js/hybrid.js`. No server, CSS, config, or new
module.

### 4.1 The raw-fence predicate: `rawFenceAtRange(range) -> {pre, code} | null`

- Resolve the range's start container to an element; take `el.closest("pre")`;
  require the pre to be inside `#viewer-content`.
- Exclude `pre.hybrid-plugin-editing` (that is the opened fence; the pre-level
  listener owns it).
- Exclude a pre inside `PLUGIN_CONTAINER_SELECTOR` or an atomic block
  (`[data-hybrid-atomic="1"]`, `ATOMIC_BLOCK_MARKER`).
- Require exactly one direct `<code>` child:
  `pre.querySelectorAll(":scope > code").length === 1`; that element is `code`.
- Range containment: both endpoints inside `pre`; if the range is not
  collapsed, both endpoints must be inside `code`; a collapsed caret may be
  inside `code` or elsewhere in `pre` (the inserter clamps it to the end of
  `code`, covering the caret `restoreSnapshot` leaves at the end of a raw
  `<pre>`).
- Add a selection wrapper reading `window.getSelection().getRangeAt(0)` and
  applying the predicate.
- `fenceAtRange` (`hybrid.js:8795-8803`) and `codeEditorAtSelection`
  (`:3981-3988`) are not changed; the new predicate is the raw-fence gate.

### 4.2 The raw-fence inserter: `insertRawFenceText(code, text) -> boolean`

Pure DOM, no `execCommand`, so it is engine-independent and fires no
`input`/`beforeinput` event (callers call `onContentChange()`):

- Take the live selection range. If it is not inside `code`, replace it with a
  collapsed range at the end of `code`'s content (the last text node's end, or
  `(code, code.childNodes.length)`), and select that range.
- Normalise `\r\n` / `\r` to `\n`.
- `range.deleteContents()`, then insert one text node holding the whole text
  (its embedded `\n` is source text inside `<pre>`), then put the collapsed
  caret immediately after the inserted text in that node.
- Remove any `br[data-hybrid-caret-br]` child of `code` (the creation caret
  artifact from `caretToStart`, `:4228-4241`); it is editor chrome, stripped at
  serialization anyway, and once real text is present it would only paint a
  stray empty line.
- Return true. Empty text is handled by the caller (no insert).

### 4.3 Paste

- **`insertTextAtCaret`** (`:8859-8865`): before the existing `fenceAtRange` /
  `insertTextIntoFence` branch, resolve `rawFenceAtRange(range)`; when it hits,
  call `insertRawFenceText(hit.code, text)` and return. The opened-fence branch
  stays as it is. This covers context-menu Paste and Paste without formatting.
- **`onPaste`** (`:9172-9198`): keep the top guard
  (`!active || plainPastePending || !e.clipboardData`) and the existing target
  guard (`.hybrid-lang-pill`, `pre.hybrid-plugin-editing`). Compute the
  selection and range containment. **Before** the `!sel.isCollapsed` return,
  resolve `rawFenceAtRange(range)`; when it hits: `e.preventDefault()`, read
  `e.clipboardData.getData("text/plain")`, call `insertRawFenceText(code, text)`
  when non-empty, call `onContentChange()` when text was inserted, and return
  (also when the text was empty — an HTML-only clipboard must not reach the
  fence). The list-item logic after it is unchanged; because the fence branch
  returns first, a fence nested in a list item is claimed here, not by
  `pastedListItems`.
- The opened-fence pre listener (`:12916-12926`) is untouched. Because
  `rawFenceAtRange` excludes `pre.hybrid-plugin-editing`, the root branch can
  never bypass the opened path even when an event is dispatched on
  `#viewer-content` rather than on the `<pre>`.

### 4.4 Enter and Tab

`onEnterKey` (`:7742`) keeps its existing modifier guard (`:7765-7778`) and
the opened-fence branch (`:7784-7826`). Immediately after that branch, when
`!editingPre`, no Ctrl/Meta/Alt, and `!ruleEdgeAtCaret()`, resolve the raw
fence from the selection. When it hits:

- `Enter`, `!e.shiftKey`, `!e.isComposing`: `preventDefault()`,
  `stopPropagation()`, `insertRawFenceText(hit.code, "\n")`,
  `onContentChange()`, return.
- `Tab`: `preventDefault()`, `stopPropagation()`; when `!e.shiftKey`,
  `insertRawFenceText(hit.code, "  ")`, `onContentChange()`; return.

The `!ruleEdgeAtCaret()` guard keeps the documented rule-edge rule
(`hybrid.js:8225-8236`, test `hybrid hr: Enter at the rule edge before a code
fence opens a line and leaves the block intact`): at the first position of a
raw fence that directly follows an `<hr>`, Enter still opens the caret line
between the rule and the fence, and Tab is not claimed. Everywhere else the
raw-fence branch sits before the list/table/blank-line rules, so a raw fence
inside a list item takes the fence Tab, not list indent.

### 4.5 Creation gets its own undo step

Two pending timers can erase the pre-creation state from history:
`inputDebounce` (50 ms, `:9809-9810`; its callback runs
`onContentChange({ alreadyDirty: true })` → `scheduleSnapshot()`) and
`historyTimer` (400 ms, `:9368-9375`). `flushPendingSnapshot()` (`:12011-12017`)
only flushes the latter. Also, `document.execCommand("insertHTML")` fires an
`input` event (as the code notes at `:9779`), which arms a fresh 50 ms
debounce in the two insert-based creation handlers and would schedule a second
post-creation snapshot 400 ms later.

Two small changes fix both, without depending on when the engine delivers
that `input` event:

1. **Dedupe in `pushSnapshot()`** (`:9353-9366`): if the top history entry's
   `html` equals the current `viewerContentEl.innerHTML`, do not push; keep
   `historyIndex` where it is. A repeated identical post-creation snapshot from
   any stray timer is then dropped; `undo()`'s flush at `:9451` still steps
   back correctly when the DOM really changed.
2. **`beginCreationUndoStep()`** (name indicative), called before each
   creation's DOM change: clear `inputDebounce` and `historyTimer`, then push
   the current DOM (the dedupe drops it if the head already matches). The
   pending input's dirty flag was already set by `onInput` (`:9807`), and the
   UI pass runs with the post-creation `onContentChange` below.

Then each handler (`:8327-8342`, `:8560-8569`, `:13075-13086`) calls
`beginCreationUndoStep()` before the DOM change and ends with
`onContentChange({ snapshotNow: true })` instead of `onContentChange()`.

History around a creation is then exactly `[..., pre-creation, post-creation]`
for every one of the three sites, with no timer wait and no duplicate (D5).

### 4.6 Undo ownership and input rules

- Raw-fence edits use hybrid snapshot history: the Ctrl+Z chord block
  (`:7934-7947`) is not touched, and the raw-fence resolver is not part of the
  modifier guard, so Ctrl+Z in a raw fence stays on `undo()`. Opened fences
  keep native undo through the guard at `:7765-7778`.
- Deferred input rules already skip a `PRE`: block rules through
  `insideProtectedBlock` (`:3199-3206`, `PRE` in `WRAP_BLOCK_REFUSED_TAGS`
  at `:3189`), inline rules at `:5358-5359`, category rules at `:5465`.
- Two rule paths do **not** exempt a raw fence, both pre-existing: the
  rule-edge guard (printable key `:8295-8304` / beforeinput `:9881-9895` →
  `ruleEdgeAtCaret` `:7154-7179`, whose own comment names a fence's source)
  opens a caret paragraph when a printable character is typed at the start of
  a fence that directly follows an `<hr>`, and the inline-format shortcuts
  reach `toggleInline` (`:5511`). Those are typing paths, not touched here;
  the new paste/Enter/Tab handlers cancel their events before those paths and
  are listed as out of scope (§9 F1, F2).

### 4.7 Opened-fence Enter is not changed

`insertTextIntoFence` and its callers for `pre.hybrid-plugin-editing` stay
byte-for-byte as today. The existing browser test's Enter assertion runs at
the end of a rendered body that already ends with `\n`, so it does not prove a
mid-line literal newline; see §9 F4.

### 4.8 The saved-render comparison key for an ordinary fence

Turndown's `fencedCodeBlock` always writes the body with one trailing newline
(`static/vendor/turndown.browser.js:181-215`); marked renders that body with
the trailing `\n` in `<code>`. The live key keeps `<pre>` whitespace verbatim
(`keepSpace = preserveSpace || node.tagName === "PRE"`, `:1884`;
`canonicalSubtree` `flush` skips the trim at `:1790-1796`). A raw-fence body
that does not end in `\n` therefore keys differently from the render of the
bytes the serializer just wrote, so `verifySavedRender` mismatches, `doSave`
calls `rebuildFromSaved`, and `resetHistory` wipes the undo history; the exit
path shows the rebuild notice. Plugin fences avoid this through
`pluginKey`/`comparisonSource`; ordinary fences did not.

Fix, two levels:

- **Top level**: `liveElementKey` and `savedElementKey` key an ordinary fence
  with `ordinaryFenceKey(el)` —
  `"\u0001f" + lang + "\u0001" + comparisonSource(code.textContent)` — where
  `lang` is `data-fence-lang` when present, else the `language-*` token from
  the class (mirroring `blockLanguage`). Extra class tokens are not compared:
  the serializer keeps only the language token (```` ```js title ```` writes
  ```` ```js ````).
- **Nested** (a fence inside a quote, list, or table cell): the enclosing
  block is keyed by `canonicalSubtree` of a clone, so
  `normalizeFenceSource(pre)` gives the clone's ordinary fence the canonical
  `language-<lang>` class and the trailing-newline-trimmed source. It runs
  inside `normalizePluginForCompare` on both the live clone and the saved
  parse root (and `savedTokenKey`), never on the live DOM.

Rules:
- Ordinary fence = a `PRE` with exactly one direct `CODE` child, and no
  `RAW_HTML_ATTR`/`AUTHORED_ATTR` on itself or an ancestor (`closest`, so a
  `<pre>` inside an authored raw-HTML block is untouched); a `PRE` with no or
  several direct `CODE` children is left to `canonicalSubtree`.
- `pluginBlockInfo` still wins for renderer languages (`pluginKey`).
- Only the language token and trailing `\n+` are normalized: any other body
  or language difference still mismatches.

## 5. Decisions

- **D1 — Fix the interceptors, not the creation paths.** Rejected: routing the
  three creation sites through `editPluginSource` so a new fence opens in the
  click-to-edit state. That adds a language chip before the user asks, moves
  creation onto the editor lifecycle, and sends the first Ctrl+Z to native
  undo (the opened-fence guard), whose stack does not hold the scripted
  `replaceWith` / `insertHTML` that created the fence.
- **D2 — One raw-fence predicate** (R7, §4.1) shared by paste and Enter/Tab,
  excluding opened fences, plugin/atomic containers, and non-single-`<code>`
  `<pre>`.
- **D3 — Pure DOM insertion for raw fences** (§4.2). No `execCommand`, no
  `insertHTML`, no reliance on engine whitespace rules; undo is hybrid's
  snapshot anyway. The opened fence keeps `insertTextIntoFence` because its
  native undo is pinned by the browser suite.
- **D4 — Conservative key claims.** Raw-fence Enter/Tab exclude
  Ctrl/Meta/Alt and Shift+Enter; Escape, Backspace, Delete stay
  opened-fence-only.
- **D5 — Creation is its own undo step** (R6, §4.5), by cancelling both the
  50 ms `inputDebounce` and the 400 ms `historyTimer` before the change,
  pushing a pre-creation snapshot there, and deduplicating identical snapshots
  in `pushSnapshot()` so the `insertHTML` sites' own input event cannot leave
  a duplicate step. The repro sequence (```` ``` ```` + Enter, paste) then has
  two deterministic undo steps.
- **D6 — Ordinary fences compare by language + trailing-newline-trimmed
  source** in the saved-render key (R8, §4.8), the same form plugin fences
  already use through `pluginKey` / `comparisonSource`. The live DOM and the
  written bytes are not changed.

## 6. Ranked edge cases

| # | Case | Expected |
| --- | --- | --- |
| 1 | Fresh ```` ```python ```` + Enter (empty `<code>` with a `br[data-hybrid-caret-br]`), Ctrl+V `"a\nb\nc"` | `<code>` text `"a\nb\nc"`, caret artifact removed, saved as three lines. |
| 2 | Caret mid-code in a raw fence, paste multi-line | Inserted at the caret; `\n` kept. |
| 3 | Non-collapsed selection inside a raw fence `<code>`, paste | Selection replaced; one `<code>`; newlines kept. |
| 4 | Clipboard has HTML + text (`<b>x</b>` / `x`) | Only `x`; no `<b>`, no `<span>`. |
| 5 | Clipboard has HTML only | Nothing inserted, default prevented, no markup. |
| 6 | Raw fence inside a list item, clipboard holds list HTML | Plain text into the fence; no sibling `<li>`. |
| 7 | Clipboard `a\r\nb` / leading or trailing blank lines | `a\nb` / kept verbatim. |
| 8 | Raw fence + Enter mid-line (`alpha\|beta`) | One `\n` at the caret; same `<code>`; no `<br>`. |
| 9 | Raw fence + Enter on a selection | Selection replaced by one `\n`. |
| 10 | Raw fence + Tab / Shift+Tab, top-level or nested in a list | Two spaces inserted / nothing inserted, focus and caret stay; list not indented. |
| 11 | Raw fence + Shift+Enter | Unchanged: paragraph after the fence, fence source untouched. |
| 12 | Raw fence + Ctrl+Enter / Ctrl+Tab (top-level) | Not claimed by the raw branch; code text unchanged. A nested raw fence's Ctrl+Tab can still reach the list Tab rule (`:8307-8317`) — pre-existing. |
| 12b | Raw fence as the first block after an `<hr>`, caret at the fence's start | Enter opens a caret paragraph between the rule and the fence (existing rule-edge rule); Tab is not claimed; the fence source is unchanged. |
| 13 | Opened fence (`hybrid-plugin-editing`) + any of these | Existing opened-fence behaviour; raw predicate excludes it, so no double insert even when a synthetic event is dispatched on `#viewer-content`. |
| 14 | Opened fence language chip + Ctrl+V | Unchanged (chip's own input). |
| 15 | Raw fence + context-menu Paste / Paste without formatting | Inserted once, through `insertRawFenceText`; no double. |
| 16 | Raw fence + Ctrl+Z after paste or Enter | One press: post-creation fence, previous source. Second press: pre-creation paragraph. |
| 17 | Fresh ```` ```js ```` + Enter | Still a bare `<pre><code class="language-js">` with no class/attr/pill until clicked. |
| 18 | Raw fence immediately after an `<hr>`, paste in the middle; paste/Enter/Tab at the very start | Paste goes into the fence at the caret. At the fence's first position, Enter/Tab follow the existing rule-edge rule (row 12b) and typing still opens a caret paragraph (pre-existing, F1). |
| 19 | Raw fence whose caret `undo` restored at the end of `<pre>` (outside `<code>`) | Clamped to the end of `<code>`; inserted there. |
| 20 | `<pre>` with no direct `<code>`, or two direct `<code>` children | Not claimed; behaviour unchanged. |
| 21 | `<pre>` inside a plugin container or atomic block | Not claimed; behaviour unchanged. |
| 22 | `doPastePlain` in an engine that refuses `execCommand("paste")` | No-op (pre-existing, F5). |
| 23 | Save / exit / autosave after a raw-fence paste or Enter | The fence body has no trailing `\n` while the render of the written bytes does; the fence key trims trailing `\n+` on both sides → match, no rebuild, no notice, history and caret kept. |
| 24 | Last keystroke typed < 50 ms before ```` ``` ```` + Enter, or an edit-bar / Insert-menu Code block whose `insertHTML` fires `input` | Both debounces handled; history is exactly pre-creation → post-creation, no duplicate step. |

## 7. Acceptance criteria

Each criterion is one automated assertion. "Raw fence" means a `<pre><code>`
inside `#viewer-content` without `hybrid-plugin-editing`.

1. **AC1 (paste, real creation DOM).** Build the fixture through the ```
   ```js ``` + Enter rule (host: keydown Enter on the paragraph; browser:
   type + Enter). Assert the fence is raw (no class, no pill) and the caret
   is inside `<code>`. Dispatch paste with `text/plain` `"a\nb\nc"` and
   `text/html` `<b>x</b>`: `defaultPrevented === true`, exactly one direct
   `<code>`, `code.textContent === "a\nb\nc"`, `code.children.length === 0`,
   no `<b>`/`<span>`, the pre is still raw.
2. **AC2.** Same fixture with `"a\r\nb"` → `code.textContent === "a\nb"`.
3. **AC3.** Same fixture with HTML-only clipboard → `defaultPrevented ===
   true`, `code.textContent === ""`, and the only child element of `code` is
   the creation caret artifact `br[data-hybrid-caret-br]` (nothing inserted).
4. **AC4.** Raw fence with code text `alpha beta`; selection over `beta`;
   paste `"x\ny"` → `code.textContent === "alpha x\ny"`.
5. **AC5.** Raw fence inside an `<li>`; paste with HTML `<ul><li>one</li>
   <li>two</li></ul>` and text `"one\ntwo"` → code text `"one\ntwo"`, the
   list gains no sibling `<li>`.
6. **AC6.** Raw fence `alpha beta` with a collapsed caret after `alpha `;
   keydown Enter → `defaultPrevented === true`, `code.textContent ===
   "alpha \nbeta"`, one `<code>`, no `br` child; a second Enter adds exactly
   one more `\n`. Empty fresh fence + Enter → `code.textContent === "\n"`.
7. **AC7.** Raw fence + Tab → `defaultPrevented === true`, two spaces at the
   caret; Shift+Tab → `defaultPrevented === true`, code text unchanged,
   `document.activeElement` unchanged; same inside a raw fence nested in a
   list item, with the `<li>` not indented.
8. **AC8.** Raw fence + Shift+Enter → not claimed by the fence path; fence
   source unchanged.
9. **AC9.** Top-level raw fence + Ctrl+Enter and + Ctrl+Tab → `code.textContent`
   unchanged.
10. **AC10.** Context-menu **Paste** on a raw fence inserts the text once.
    **Paste without formatting**: with `plainPastePending` active, a paste
    event delivered to the one-shot listener inserts once (the root branch
    inserts nothing); a real-engine check of `execCommand("paste")` is not
    asserted (F5).
11. **AC11 (undo, real sequence).** ```` ``` ```` + Enter creates the fence,
    then paste `"a\nb"` with no timer wait. First Ctrl+Z → the fence still
    exists, `code.textContent === ""`; second Ctrl+Z → the fence is gone and
    the paragraph with the typed ```` ``` ```` line is back. Same with Enter
    instead of paste: one Ctrl+Z → empty fence, second → paragraph. Repeat
    with the creating paragraph's input event dispatched and Enter dispatched
    immediately (inside the 50 ms `inputDebounce` window) → same two-step
    result, not a lost pre-creation state.
12. **AC12.** ```` ```js ```` + Enter creates `<pre><code
    class="language-js">` with no `hybrid-plugin-editing` class, no
    `data-fence-lang`, no `.hybrid-lang-pill`; clicking it adds the chip and
    opens the editor.
13. **AC13 (browser, the reported flow).** Fixture `# t\n\nx\n` (the `h1`
    satisfies the harness's boot selector). Hybrid on; click the paragraph,
    End, type ```` ```python ````, Enter; assert the pre is raw and the
    active element / selection is inside `<code>` — do **not** click the
    fence. Write `"line one\nline two\nline three"` to the clipboard, Ctrl+V,
    assert `code.textContent`, blur, Ctrl+S → the file contains ```` ```python ````
    followed by the three lines, each on its own line, the same `<pre>` node
    is still connected (no rebuild), and no "rebuilt from the file" notice is
    shown.
14. **AC14 (browser, mid-line Enter and Tab).** Create a raw fence, type
    `alpha beta`, put a collapsed caret between `alpha ` and `beta`, press
    Enter → `code.textContent === "alpha \nbeta"`; press Tab → the text gains
    two spaces at the caret; blur, save, assert the file bytes.
15. **AC15 (browser, opened fence + other suites).** The existing
    fence-editor suite (`test_block_edit_browser.js`) passes unchanged —
    open, chip, paste, Enter at end of body, Tab, native undo, Esc, emptied
    fence, plus the list-paste/composite suites.
16. **AC16.** Existing host suite (`node tests/dom/test_dom.js`) and browser
    suites pass with all existing assertions unchanged.
17. **AC17.** Saved fixtures contain no `<br>`, `data-hybrid-caret-br`,
    `<span>`, zero-width space, sentinel, or `data-fence-lang` /
    `hybrid-plugin-editing` text; untouched notes byte-identical.
18. **AC18 (predicate exclusions).** With the range inside (a) a `<pre>`
    inside a plugin container, (b) a `<pre>` with no direct `<code>`,
    (c) a `<pre>` with two direct `<code>` children, or (d) an opened
    `pre.hybrid-plugin-editing` when a synthetic **paste** event's target is
    `#viewer-content` → `defaultPrevented === false` and the code text is
    unchanged. (For keydown, an opened fence's Enter/Tab is already owned by
    the existing opened-fence branch, `hybrid.js:7784-7826`; AC15 pins that
    behaviour, so the raw-branch key exclusion is not observable there.)
19. **AC19 (creation sites' undo boundary).** For the edit-bar **Code block**
    and the Insert-menu **Code block**: host stub `execCommand("insertHTML")`
    to insert the `pre` into the view and dispatch an `input` event as
    Chromium does, then wait 600 ms (past both debounces), then Ctrl+Z once →
    the fence is gone and the pre-creation block is back (one press, not a
    no-op duplicate); press Ctrl+Z again → the state before that is restored.
    Also assert no duplicate identical snapshot is pushed for the creation.
20. **AC20 (no rebuild after a raw-fence edit).** Host: create a raw fence, set
    its code text `"a\nb\nc"` through the paste path, wait past the snapshot
    window, then save. Assert: the serialized markdown passes
    `rc().verify(md, rc().liveSignature()).match === true`; the save shows no
    `/rebuilt/` notice (same check as `tests/dom/test_dom.js:22619-22620`);
    the `<pre>` node is the same node after the save; the hybrid history still
    contains the pre-creation and post-creation states. Repeat with an
    untouched ordinary python fence from a note file to confirm its existing
    compare result is unchanged.
21. **AC21 (fence-key scope).** An authored raw-HTML `<pre>` block (carrying
    `RAW_HTML_ATTR`) still keys through `canonicalSubtree`; a plugin-language
    fence still keys through `pluginKey`; a bare ordinary fence (empty
    language) keys the same as its trimmed saved render.

## 8. Verification and trace

| Req | Host `tests/dom/test_dom.js` (hybrid block) | Browser `tests/browser/test_block_edit_browser.js` |
| --- | --- | --- |
| R1 | AC1–AC5, AC18: `hybrid raw fence: paste keeps newlines and removes the caret artifact`, `…: CRLF normalizes`, `…: HTML-only clipboard inserts nothing`, `…: paste replaces a selection`, `…: fence in a list item takes plain text`, `…: plugin/atomic/double-code pre is not claimed` | AC13: `raw fence: fresh block multi-line paste saves every line` |
| R2 | AC6–AC9, AC18: `…: Enter inserts one newline in the same code`, `…: Tab inserts two spaces and keeps focus`, `…: Shift+Tab inserts nothing`, `…: Shift+Enter is not claimed`, `…: Ctrl+Enter leaves the code unchanged`, `…: Tab in a list-nested fence does not indent the list` | AC14: `raw fence: mid-line Enter keeps a newline`, `raw fence: Tab inserts two spaces`, `raw fence: fresh block Enter and Tab save newlines` |
| R3 | AC18(d) + existing opened-fence host checks | AC15 existing fence-editor groups |
| R4 | AC10: `…: context Paste inserts once`, `…: Paste without formatting listener inserts once` | AC15 list-paste checks in `test_hybrid_browser.js` |
| R5 | AC17: `…: saved fence has no chrome` (existing markdown helper) | AC13/AC14 file-byte assertions, AC15 |
| R6 | AC11/AC12/AC19: `…: fence + Enter creates a bare raw fence`, `…: creation is its own undo step`, `…: paste undo returns to the empty fence`, `…: creation within the input debounce still has two undo steps`, `…: edit-bar/menu creation is one undo step` | AC13 raw pre assertion before paste; AC15 |
| R7 | AC18(a)–(d), AC21 | AC13 raw pre assertion; AC15 |
| R8 | AC20: `…: saving after a raw-fence paste does not rebuild`, `…: the fence keys with its trailing newline trimmed`, `…: authored raw pre still keys by canonical subtree` | AC13 post-save node/notice assertion |

Browser tests use the existing `boot`/`state` patterns but must not call the
existing `openBlock` helper (which clicks the fence and would exercise the
opened path). The raw-fence path is pure DOM, so host tests need no
`execCommand` stub except in AC19, where the `insertHTML` stub must place the
markup at the live selection, dispatch an `input` event, and return true
(the existing stubs at `tests/dom/test_dom.js:20246-20257` and `:27608-27618`
do neither). Suggested browser groups: `== raw fence: fresh create paste ==`,
`== raw fence: mid-line Enter/Tab ==`.

## 9. Out of scope / follow-ups

- **F1** Rule-edge typing at the start of a raw fence immediately after an
  `<hr>` opens a caret paragraph (`ruleEdgeAtCaret`, `:7154-7179`; guards at
  `:8295-8304`, `:9881-9895`) — pre-existing, same before this change.
- **F2** Modifier chords in a raw fence (Ctrl+B/I/Shift+X/Shift+C) reach
  `toggleInline` (`:5511`) — pre-existing.
- **F3** Emptied-fence removal (`removeEmptyCodeBlock`, `:4074`), edge
  Backspace/Delete guards (`codeEditorAtEdge`), and Escape commit stay
  opened-fence-only; a raw empty fence keeps native Backspace/Delete.
- **F4** Opened-fence Enter: `insertTextIntoFence` relies on
  `execCommand("insertHTML")` preserving a literal `\n`. The existing Chromium
  browser test only presses Enter at the end of a body that already ends with
  `\n` and asserts `code.textContent`, so a mid-line literal newline is
  `unverified`; the multi-line paste assertion does show internal newlines
  surviving an `insertHTML` fragment. Re-verify in Chromium before touching
  the opened path; do not extend this fix to it.
- **F5** `doPastePlain` depends on `execCommand("paste")` raising a paste
  event; in engines that refuse it the menu item is a no-op (pre-existing).
- **F6** Drag/drop into a fence (`insertFromDrop`) is not claimed.
- **F7** Non-Chromium engines: the raw-fence path is pure DOM and
  engine-independent; the opened path remains Chromium-pinned.

## 10. Documentation to update with the implementation

- `docs/architecture/hybrid-editing.md` §4.9: add rows for paste into a raw
  fence and Enter/Tab in a raw fence ("including a fence created without a
  click"), the pure-DOM insertion and its hybrid-undo ownership, the
  creation-snapshot step, and the ordinary-fence comparison key that keeps a
  saved fence from reading as a divergence; update the proof cells once the
  tests exist.
- `docs/testing/browser-audit.md`: fence-editor suite coverage and the issue
  table row.
- `docs/testing/hybrid-regression-checklist.md`: extend the G2 paste row and
  add a raw-fence Enter/Tab row with the `AUTO-js` / `AUTO-br` check names.
