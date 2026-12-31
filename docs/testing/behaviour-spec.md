# Behaviour spec — the correctness oracle

**Status:** current spec for verification. **Owner:** `product-designer`.
**Purpose:** define what “correct” means for this app, per user-facing surface, in
a form a tester can check against.

This document is the oracle for a per-function verification pass. It is not a
test plan and it does not choose an implementation. It states the observable
contract and names the document that establishes each part of it.

---

## 0. How to use this document

**The scope rule.** A function is correct when its observable effect matches the
contract row it belongs to: the HTTP response, the bytes on disk, the DOM state,
the computed style, the clipboard payload, the network log, or the focus and
scroll state. A function with no observable effect is out of scope. A defect is a
failure only when it changes one of those observables or breaks an invariant
listed below.

**“Normal” means the established contract, not “no error”.** A silent wrong byte,
a lost tag, a lost session, or a cached API response is a failure even when the
console is clean. A 400 or 409 where the docs require it is correct.

**Source hierarchy.** Current documents describe the shipped code. When a current
document and the code disagree, the code wins; fix the document (`docs/README.md:14-17`).
When two current documents disagree about a value, the value is **unestablished**
until the owner decides; see §5.

**Citation form.** `path:line` or `path:start-end` relative to the repository
root. Every expectation below traces to at least one citation. If a row has no
citation, it is not an expectation.

**What this document does not claim.** It does not judge model prose, visual
polish owned by `docs/ui/*`, exact pixel output beyond the stated contracts, or
performance numbers that are not named limits. It does not require every internal
helper to have a unit test; it requires every helper that can change an
observable to be exercised through the row it serves.

---

## 1. What “correct” means for this app

The product is a single-user Markdown notebook. The note bytes are the product.
The app is correct when the owner can read, edit, organize, and export plain
`.md` files without losing a word, a marker, a tag, a session, or a byte the owner
did not touch, and when every write is either an intended edit or no write at all.

| # | Promise | Established by |
| --- | --- | --- |
| P1 | Notes are ordinary Markdown files on disk. The server stores plain text and never renders Markdown itself. There is no database and no server-side content index. | `docs/README.md:7-10`; `docs/requirements/README.md:5-21`; `docs/architecture/backend.md:5-8` |
| P2 | The file is the document; the DOM is a view of the edited region. Untouched blocks keep their original bytes, and a no-op save writes nothing. | `docs/architecture/hybrid-editing.md:232-325`; `docs/architecture/hybrid-editing.md:1387-1444`; `docs/architecture/markdown.md:451-458` |
| P3 | A saved note re-opens and renders identically on screen. Entering hybrid and saving without editing issues no write. | `docs/requirements/README.md:263-267`; `docs/architecture/hybrid-editing.md:311-320`; `docs/architecture/hybrid-editing.md:1446-1567` |
| P4 | Special fenced blocks, tables, inline markup, empty headings, empty list items, and whitespace-only code survive the round trip. Output is plain Markdown, never editor HTML. | `docs/architecture/markdown.md:424-478`; `docs/architecture/hybrid-editing.md:260-325` |
| P5 | The AI assistant runs read-only tools automatically; `write` and `patch` write nothing until the owner clicks Apply. | `docs/requirements/README.md:193-199`; `docs/architecture/ai-assistant.md:234-246`; `docs/architecture/ai-assistant.md:363-391` |
| P6 | Auth is optional. When the admin password exists, every read and write requires a valid session or bearer token; a viewer is read-only. | `docs/contracts/http-api.md:79-83`; `docs/architecture/backend.md:214-239` |
| P7 | The app shell is cached for offline use; `/api/*` is never cached. | `docs/architecture/frontend.md:374-394` |
| P8 | Notes are the owner’s own files and render un-sanitized. Assistant replies are model output and are sanitized before they enter the panel. | `docs/requirements/README.md:235-242`; `docs/architecture/markdown.md:39-50`; `docs/architecture/backend.md:471-478` |
| P9 | An external change is detected and prompts rather than being silently overwritten. A save echo from the app itself is not a conflict. | `docs/requirements/README.md:221-225`; `docs/architecture/hybrid-editing.md:280-286` |
| P10 | Writes are atomic under concurrent writers but not power-loss durable. There is no `fsync`. | `docs/contracts/http-api.md:54-57`; `docs/architecture/backend.md:115-118` |

**The qualification.** “No data loss” is the promise except for the documented
exceptions in §4: the mobile capture-versus-desktop-save race
(`docs/architecture/mobile.md:172`, `:235`), and a power loss before the atomic
write is durable (`docs/contracts/http-api.md:54-57`). These are recorded
accepted behaviours, not new failures.

---

## 2. Expected-behaviour contracts

One row per user-facing capability group. C1–C18 cover the verification surface.
The “Invariants” column names the state that must never break: data loss,
ordering, focus, or scroll.

| # | Capability | Correct behaviour | Invariants that must never break | Where the docs establish it | How a tester observes it |
| --- | --- | --- | --- | --- | --- |
| C1 | Tree and sidebar (Explorer, Pinned, Bookmarks, Recent, Sessions, Tags, Outline) | `GET /api/tree` returns a recursive, dirs-first tree of directories and `.md` files only, skipping dotfiles and `__pycache__`; `GET /api/ls` is non-recursive, lists all file types, and skips hidden entries. The tree row menu and folder menu offer open, new file or folder, rename or move, copy, delete, and Export; `POST /api/create`, `/api/move`, `/api/copy`, `/api/delete` follow the documented `upsert` and `onConflict` rules. The Explorer expands and collapses, marks the active file, supports Ctrl or Cmd click and Shift click, and a multi-item move. Pinned and bookmark sections share the same state as their side-panel views. The shell paints each side’s saved view on the first frame and does not flash Explorer first. | A path never leaves the active workspace root. `onConflict: "error"` never overwrites. A move or copy into the source subtree is refused. Pinned and bookmark order is stable. The active file stays marked. Expansion and panel scroll survive a tree refresh. Hidden files stay hidden. | `docs/contracts/http-api.md:32-53`; `docs/contracts/http-api.md:331-369`; `docs/architecture/frontend.md:155`; `docs/architecture/frontend.md:425-435`; `docs/ui/side-panel-views.md:165-434`; `docs/product/side-panel-view-restore.md:117-138` | `GET /api/tree` JSON; `GET /api/ls` JSON; `ls` or `stat` on disk after each mutation; DOM rows and `hidden` attributes; HTTP status and error body. |
| C2 | Tabs and tab strip | Opening a file adds and activates a tab. Pinned tabs live in a fixed left region, shared by every session; unpinned tabs live in the scrollable strip. Drag reorder, pin or unpin, bulk close, and close with an unsaved-buffer prompt work as documented. A session switch replaces the unpinned strip in place, with no page load, and keeps the shared pinned set. A dirty switch stashes a draft, leaves the tab marked, and offers Recover or Discard on return. Closing the last tab shows the welcome state. The active tab is fully visible after open, activate, close, or boot. | Pinned and unpinned sets are disjoint. Exactly one tab is active. The active tab is fully visible. `#tab-list` scroll position survives a re-render unless the active tab changed. A draft is never lost on switch. Pinned tabs have no close button and are skipped by bulk close. No page navigation occurs on a session switch. Tab order and session order are stable. | `docs/architecture/frontend.md:441-492`; `docs/architecture/frontend.md:536-546`; `docs/requirements/features/sessions.md:142-178`; `docs/requirements/features/sessions.md:194-204`; `docs/requirements/features/sessions.md:233-318`; `docs/product/bugfix-preview-overflow-tabs-focus.md:53-61` | DOM `#tab-pinned` and `#tab-list`; `.tab.active`; `scrollLeft` before and after; `config/state.json`; `localStorage` device keys; network log for page loads. |
| C3 | Editor — source, reader, hybrid | **Source:** CodeMirror 6 edits the note; Save and Mod+S post `/api/file`; there is no source-mode autosave; a dirty tab shows its dot; Close prompts; a tab switch stashes a recoverable draft. **Reader:** marked runs in GFM mode with `breaks: false`; highlight.js highlights code; the six special fences render; wikilinks resolve; headings get ids; prose wraps with no page-level horizontal scroll, while tables and fenced code own their internal scrollers. **Hybrid:** `#viewer-content` becomes editable; Save runs the Turndown round-trip with block restore; only changed blocks are re-serialized; one Enter adds one break; empty headings, empty list items, and whitespace-only code keep their markers; tables emit as GFM; the saved render is compared with the live view. | The file is the source of truth. Untouched blocks keep their bytes. A no-op save issues no `POST /api/file`. No editor HTML reaches the file. No word the user did not delete is lost. The saved render equals the view. The caret, selection, and scroll are not reset by a save. A spellcheck underline never reaches a save; a search mark must not reach a save (G1 is open — see §4.1). A genuine external change prompts before overwrite. | `docs/ui/source-editor.md:420-504`; `docs/architecture/markdown.md:11-68`; `docs/architecture/markdown.md:237-395`; `docs/architecture/markdown.md:397-445`; `docs/architecture/hybrid-editing.md:232-325`; `docs/architecture/hybrid-editing.md:1225-1265`; `docs/architecture/hybrid-editing.md:1387-1444`; `docs/architecture/hybrid-editing.md:1446-1567` | `POST /api/file` body and bytes on disk; no POST on a no-op; `GET /api/file` with `ifModifiedSince`; DOM `#viewer-content`; `contenteditable`; draft bar; `scrollTop`; undo depth. |
| C4 | Tables (preview view, range select, Edit table window) | **Preview table view:** hide rows or columns, sort one column, Copy as tab-separated text plus HTML, Copy image. The view is local only, stored per file and table under `nb:tableView`, and applies only when the header, full-cell hash, and same-header ordinal all match. **Range select:** a modifier plus drag paints a rectangle; Ctrl+C copies tab-separated text plus an HTML table; the note is untouched. **Edit table:** hybrid only; the modal shows a header row and body rows; cell editing, row and column move, insert, delete, add, alignment, sort, transpose, delete table, and in-modal undo and redo work. Apply replaces exactly the source table with one GFM table, one undo step. An unchanged table closes without writing. A merged-cell table opens read-only with a notice. | No note mutation before Apply. Bytes outside the table are unchanged. A no-op Apply writes nothing and adds no undo entry. Apply is one undo step. A pipe in a cell is escaped. Empty cells are preserved. A merged-cell table cannot be written. Clipboard output is exactly the documented TSV and HTML shapes. Table-view state never reaches the note, the server, or an export. | `docs/architecture/frontend.md:148-152`; `docs/architecture/frontend.md:359`; `docs/architecture/frontend.md:579-598`; `docs/product/table-editor.md:17-67`; `docs/product/table-editor.md:69-93`; `docs/product/table-editor-selection.md:44-325` | File bytes before and after Apply; clipboard `text/plain` and `text/html`; `localStorage["nb:tableView"]`; DOM table state; `POST /api/file` count; modal focus and selection. |
| C5 | Lists (hybrid Edit list window) | Right-click a list item in hybrid mode and choose Edit list. The modal manages one list container: a treegrid of live rows, multi-select with locked descendants, block move, indent or outdent, one-level sort, done-to-bottom (per section and to the very bottom), mark done or open, delete, in-place item text editing, and drag reorder. Apply mutates the live container in place: it moves the live `<li>` nodes and creates or removes wrappers inside it. The same structural signature closes without writing. A stale window turns read-only. Cancel writes nothing. | A live `<ul>` or `<ol>` keeps its identity and attributes (`start`, `reversed`, `type`, authored attributes). Untouched rows and attributes are byte-identical. A text commit preserves the inline subset and authored inline elements, or refuses the edit; it never leaves a partial text change. One Apply is one undo step. No note change occurs before Apply. A no-op Apply writes nothing. | `docs/architecture/list-editor.md:9-19`; `docs/architecture/list-editor.md:139-147`; `docs/architecture/list-editor.md:322-398`; `docs/architecture/list-editor.md:663-812`; `docs/architecture/frontend.md:152` | File bytes after Apply; DOM wrapper attributes and `start`; modal grid state; no `POST /api/file` on a no-op; undo depth. |
| C6 | AI panel and ACP | OpenAI-compatible profiles stream through `/api/ai/chat` as SSE. Six tools: `list`, `read`, `fetch`, and `search` run automatically; `write` and `patch` surface Apply or Reject cards. A patch posts `/api/edit`, where every anchor is re-verified; a write posts `/api/create` and cannot overwrite. Replies are sanitized; attachments and token-rate lines render; chats persist in `localStorage["nb:aiChats"]`. ACP profiles appear in the same picker and stream in the same OpenAI delta shape, one agent process per turn, with in-band errors and one trace line per started tool. The ACP preamble carries the fixed lead, the open note, and the custom prompt. | No filesystem write before Apply. The stored API key is never echoed to the browser. An assistant reply is sanitized. The tool loop is bounded by `MAX_TOOL_ROUNDS`. The whole conversation is re-uploaded each turn. ACP system turns are dropped. Only the newest user turn's images go to ACP. A browser body can never supply `command`, `args`, `env`, `cwd`, or `timeout`. ACP failures are in-band, not HTTP 500. Chats are browser-local, not server data. They are cleared on sign-out. Attachment caps are exact. A failed image send does not rewrite the transcript. The token-rate line is never persisted. | `docs/contracts/http-api.md:432-553`; `docs/architecture/ai-assistant.md:234-391`; `docs/architecture/ai-assistant.md:393-495`; `docs/architecture/ai-assistant.md:497-633`; `docs/requirements/features/acp-provider.md:137-260`; `docs/requirements/features/acp-provider.md:346-378`; `docs/requirements/features/ai-attachments.md:98-249`; `docs/requirements/features/ai-attachments.md:424-478`; `docs/requirements/features/acp-image-input.md:27` | SSE `data:` frames and `event: error` frames; `POST /api/edit` and `/api/create` bodies; Apply and Reject cards; `GET /api/ai/config` JSON; `config/ai.json`; `localStorage["nb:aiChats"]`; DOM bubbles, trace lines, diff cards. |
| C7 | Search | Search lives only in the side panel. Typing debounces at 250 ms; Enter runs immediately and moves focus to results. A non-empty query is trimmed; an empty query is idle and sends no request. The panel keeps a request token so the latest response wins. Unique mode is one row per note with an exact count and the first occurrence; every-match mode shows line rows. Sort is path, modified time, or count. Match case and content or filename target persist in config. Caps are disclosed. A result opens the note at the match. Keyboard navigation, the phone drawer, and the global search shortcut all use this one surface. | Search writes nothing. A failed open leaves no newly added tab. Unique mode never hides a matching note silently and its count is exact. A stale response never overwrites a newer one. Query, options, results, and active row survive a view switch. A search mark must not reach a save (G1 is open — see §4.1). Order is deterministic with path as the tie-break. | `docs/product/search-options.md:63-243`; `docs/product/search-options.md:246-311`; `docs/contracts/http-api.md:371-408`; `docs/product/search-gaps.md:3`; `docs/product/search-gaps.md:76-79` | `GET /api/search` query and JSON; DOM rows, summary, `aria-busy`, active row; network log (no POST except a config change); `#viewer-content` mark before and after hybrid entry. |
| C8 | Tags | One note carries at most one tag: a name plus one of twelve palette colours or one custom colour. The assignment is keyed by note path and shared through workspace state as `tabTags`, `tagColors` and `tagCustom`. Create, apply, clear, re-colour, set a custom colour, rename, and delete work from the tab menu and the Tags view. The Tags view lists every defined tag with its swatch, name, and tree-known count; a row expands to its notes. Caps are 24 tags, 24-character names, 500 tagged notes, and 12 KiB of tag state. An in-app rename or move re-keys the path; an in-app delete prunes it; boot prunes unknown paths. A viewer can read but not mutate. | A tag is keyed by path, not by tab slot. One assignment per path. Colour belongs to the name. Stored order is preserved. The server merge is per path and never wipes a peer's tags; an old client that omits `tagCustom` cannot delete a custom colour. No dangling assignment survives, and no name sits in both colour maps. A tag change never writes the `.md` file. Caps refuse with a notice and change nothing. A viewer mutation is refused. The row count equals the expanded list. | `docs/requirements/features/tab-tags.md:141-185`; `docs/requirements/features/tab-tags.md:188-495`; `docs/requirements/features/tab-tags.md:498-706`; `docs/architecture/tab-tags.md:42-125`; `docs/architecture/tab-tags.md:185-262`; `docs/architecture/tab-tags.md:266-346` | `POST /api/workspace-state` body and response; `config/state.json`; `data-tag-color` and `data-tag` on tabs and rows; Tags view DOM; no POST from a viewer. |
| C9 | Bookmarks | Bookmarks are an ordered array of file paths in shared workspace state. Add the active file from the header, the star on a tree row, or the row menu; remove from the menu or the star; drag to reorder. A new bookmark is appended. A bookmark whose file is gone is pruned on the next tree refresh. An in-app rename or move re-keys it. The phone shows the list read-only. | Insertion order is preserved. One entry per path. Pruning never removes a live path. A rename re-keys instead of orphaning. A bookmark change never writes the note. The active file is marked. A viewer's write is refused by the server. | `docs/architecture/frontend.md:175`; `docs/architecture/frontend.md:600-612`; `docs/ui/side-panel-views.md:738-831`; `docs/contracts/configuration.md:303-312` | `config/state.json` `bookmarks`; DOM rows and order; star state; network log. |
| C10 | Graph | `§graph` is a special tab opened from the rail or a saved tab. `GET /api/graph` returns nodes and edges; the view is read-only. The 2D or 3D renderer is selected by `graphMode`, default 3D; a saved graph reopens in the last mode. The header carries mode, filter, depth, auto-orbit, fit, zoom, and refresh. Loading, empty, error, large, filtered, and selected states are distinct. A scan over the 5-second deadline returns 504 with no partial graph. The phone has no graph surface. | The note is never written. A timeout never returns a partial graph. `graphMode` persists. Only the active renderer draws or listens. The filter summary matches the rendered set. The rail button is hidden on the phone. | `docs/contracts/http-api.md:410-430`; `docs/architecture/frontend.md:503-534`; `docs/ui/graph-view.md:18-171` | `GET /api/graph` JSON; HTTP 504; DOM `#graph-view` state; `config.json` `graphMode`; computed visibility of the rail button at phone width. |
| C11 | Export and print | The Export dialog exports the active file, or the path named by a tree, bookmark, or tab menu. Format is PDF or HTML; width, colours, table of contents, and scope (current file or section) are options. HTML builds a standalone document and downloads it. PDF renders through Paged.js in a hidden same-origin iframe and calls the browser print dialog. The rendered output uses the same pipeline and stylesheet as the viewer, including diagrams and highlighted code. Errors appear in `#export-error`. | Export never writes the note. The output matches the on-screen render. The TOC follows the note’s heading order. One file is produced per run. Print output is light regardless of screen theme. A PDF run opens the print dialog; it does not silently produce a file. | `docs/ui/dialogs.md:609-730`; `docs/architecture/markdown.md:147-166`; `docs/architecture/markdown.md:199-230`; `docs/requirements/README.md:127-131`; `docs/ui/reader.md:457-487` | Downloaded HTML bytes; print CSS and print dialog; DOM `#export-error`; network log (no `POST /api/file`). |
| C12 | Auth | Auth is off by default and on exactly when the admin password hash exists. `POST /api/login` tries admin then viewer. A wrong password is 401; more than five failures in 60 seconds from one IP is 429. When auth is on, every read and write requires a valid session or bearer token; a viewer is read-only. `POST /api/auth/passwords` sets, changes, or clears passwords; clearing the admin hash disables auth and clears the viewer hash and all tokens. Tokens are `nbtk_` plus 40 hex, shown once, stored as a bcrypt hash. A presented invalid bearer token fails 401 and never falls back to the cookie. | No read or write succeeds without a valid role when auth is on. A viewer cannot mutate. Clearing the admin password disables auth, clears the viewer hash, and clears tokens. A token’s plaintext is shown once and never stored. A password is never stored or returned in plaintext. The rate limiter is per IP. Auth state is fetched from `/api/auth`, not inferred. | `docs/contracts/http-api.md:77-167`; `docs/contracts/http-api.md:305-329`; `docs/architecture/backend.md:209-266`; `docs/contracts/configuration.md:339-400` | HTTP 200, 401, 403, 429; `Set-Cookie`; `config/auth.json` hashes; `GET /api/auth`; `Authorization: Bearer` request. |
| C13 | Settings | Seven tabs: General, Workspaces (only when a workspace id exists), Appearance, Shortcuts, Security, AI, About. General and Appearance are live; Security, AI providers, assistant instructions, SearXNG, and tokens are explicit Save, Create, or Remove and may reload the page. Shortcuts capture on the next key. Workspaces lists roots and is the admin add, rename, and remove surface. About shows the data and config folders. The modal traps focus and returns it to the opener. Security and AI are admin-only in effect. | One config writer; no global Apply or Save. Live changes persist through the debounced writer. A disabled control states its reason and is not hidden. Focus is trapped and returned. A viewer’s config POST is refused without corrupting the UI. `POST /api/config` never carries workspace state. | `docs/architecture/frontend.md:548-567`; `docs/ui/settings-modal.md:121-185`; `docs/ui/settings-modal.md:415-455`; `docs/ui/settings-modal.md:582-660`; `docs/ui/settings-modal.md:816-866`; `docs/product/bugfix-preview-overflow-tabs-focus.md:44-51` | `POST /api/config` body; `config/config.json` and `config/state.json`; DOM tab and disabled states; `document.activeElement`; network log. |
| C14 | Mobile shell | The phone shell is chosen by viewport width. It shows Home, a bottom rail of the first five views of the saved order plus More, a drawer for a view, Search, quick capture, resume, WYSIWYG edit, Sessions, and the Settings page. Capture appends exactly one block to `Inbox.md`, creating it if missing. The draft survives reload and backgrounding. Back closes a sheet or drawer first, then returns to the previous note, then Home. Every form field is at least 16 px; every tap target is at least 44 px; the page never scrolls sideways. | Desktop is unchanged at the desktop breakpoint. The phone has no tab strip and shows one note at a time. Capture is exactly one append; a double tap sends once. The draft is never lost by a reload or background cycle. Back order is sheet or drawer, then note, then Home. There is no offline cache. A viewer sees no capture or edit. A viewer’s preference change is refused without a false success. | `docs/product/mobile.md:57-140`; `docs/product/mobile.md:142-160`; `docs/product/mobile.md:162-199`; `docs/architecture/mobile.md:161-175`; `docs/architecture/mobile.md:235` | `html[data-ui-mode]`; `body.drawer-open`; rail buttons and drawer rows; `POST /api/file/append` body; `localStorage["nb:captureDraft"]` and `nb:mobileResume`; computed `font-size` and target size; network log. |
| C15 | Designers (Mermaid, Graphviz, WaveDrom, Visimer) | In hybrid mode, a rendered Mermaid block offers Design diagram; Graphviz offers Design graph; WaveDrom offers Design timing; each source item also remains. The window has a live preview, one open window, a dirty-close guard, in-window undo and redo, and an Edit source fallback. Apply is the only write: no-op check, validate through the note’s own renderer, guard hybrid, re-resolve the target by parent, index, and source, replace with a raw fence, await the note re-render, then mark the content changed once. Mermaid writes Mermaid text through Visimer; Graphviz writes a `dot` fence; WaveDrom writes strict JSON. | No note write before Apply. A no-op Apply writes nothing and adds no history step. Graphviz untouched lines and attributes stay byte-identical. A comment or a construct outside the safe subset makes the block source-only; it is never silently dropped. A changed or missing target closes with a notice and writes nothing. Apply is one undo step. Only one design window is open; focus is trapped and returned to the block. | `docs/architecture/mermaid-designer.md:102-133`; `docs/architecture/mermaid-designer.md:340-344`; `docs/architecture/dot-wavedrom-designer.md:232-254`; `docs/architecture/dot-wavedrom-designer.md:280-444`; `docs/architecture/dot-wavedrom-designer.md:443-552`; `docs/product/dot-wavedrom-design-window.md:162-213`; `docs/product/dot-wavedrom-design-window.md:264-287`; `docs/product/dot-wavedrom-design-window.md:353-377` | File bytes after Apply; `POST /api/file` count; no POST on a no-op; DOM modal state; untouched Graphviz lines; WaveDrom JSON parse; one undo. |
| C16 | Watcher and live update | External-change detection uses the File System Observer when granted, otherwise a 5-second conditional-GET poll. A tree change re-fetches `/api/tree` and refreshes on a JSON diff; an open file is checked with `/api/file?ifModifiedSince=`. Polling pauses while the tab is hidden; a window focus forces an immediate tree check. The app’s own save opens a self-save window before the POST and an echo equal to the baseline or in-flight bytes is ignored. A genuine external change to a dirty buffer prompts; a clean buffer reloads and rebases. A hidden session flags a conflict without prompting. | No poll runs while the tab is hidden. The app’s own write is never shown as a conflict. A genuine external change never silently overwrites an unread buffer. A clean external change reloads in place. A dirty hidden session keeps its buffer and shows the conflict badge when shown. | `docs/architecture/frontend.md:153`; `docs/architecture/hybrid-editing.md:280-286`; `docs/requirements/features/sessions.md:346-348`; `docs/requirements/README.md:221-225` | Network log for `/api/tree` and `/api/file?ifModifiedSince=`; DOM conflict badge and prompt; file bytes before and after; visibility-change timing. |
| C17 | PWA and service worker | The manifest declares `display: standalone`, name `Notebook`, `start_url` `/`, and the icon set. `/sw.js` is served at root scope. Pages and static assets are network-first with a cache fallback when offline; `/api/*` is network-only and returns an explicit JSON 503 offline; non-GET requests pass through. Install precaches the app shell; activate deletes old caches. Heavy renderer bundles are fetched on first use and are not precached. The app registers the worker at the end of the body. | `/api/*` is never cached. Offline API calls return an explicit 503 JSON error. Pages are network-first. A cache-version bump refreshes the install-time copy and deletes the old cache. Every precached module is present in the shell and the worker list. Heavy bundles are not precached. | `docs/architecture/frontend.md:374-415`; `docs/architecture/frontend.md:614-637`; `docs/contracts/http-api.md:9-11` | `navigator.serviceWorker` registration; Cache Storage names and entries; offline `fetch("/api/...")` response; network log; install and activate lifecycle. |
| C18 | Reading position | Each open file tab remembers one vertical scroll offset in `localStorage["nb:readpos"]`, keyed `p:<path>` for a pinned tab and `s:<sessionId>:<path>` for an unpinned one. Activating a tab writes its stored offset back to `#viewer-scroll`, or `0` when it has none, so a note with nothing saved always opens at the top. The write is repeated while the page is still growing, until the offset is reached or 120 frames pass. A deep link with a heading, a search jump, Back/Forward, a vim jump, and an outline click each cancel the pending restore; so does any wheel, pointer, touch or key input. The phone uses the same store; `nb:mobileResume` keeps only the path for Home's Continue row. | A note with no entry opens at offset 0, never at the previous note's offset or at a browser-restored one. A revisited tab restores within ±2 px. The same note in two sessions keeps two offsets; a pinned tab keeps one. Nothing reaches the server: no request, no `state.json` key. A user scroll inside the settle window is never snapped back. The blob never exceeds 120 entries or 32 KiB. | `docs/architecture/read-position.md:49-94`; `docs/architecture/read-position.md:95-181`; `docs/architecture/read-position.md:210-228`; `docs/ui/reader.md:80-94`; `docs/architecture/mobile.md:152` | `localStorage["nb:readpos"]`; `#viewer-scroll.scrollTop` before and after a switch, a reload and a deep link; network log (no request); `localStorage["nb:mobileResume"]` has no `scroll` field. |
| C19 | Layout (hybrid Edit layout window) | Hybrid only: the `Edit layout…` context-menu item and the hybrid-only `#layout-editor-btn` in the edit bar open a modal listing the note's top-level blocks, one row each, with type label and one-line summary. Dragging a heading moves only the heading line. Move up/down/top/bottom and a one-row drag reorder the rows; Apply moves the live top-level nodes in place, reassigns heading ids in the new order, rebuilds the outline, and schedules one save; an unchanged order closes without writing; Cancel writes nothing. The window goes read-only stale when its blocks are replaced or changed underneath it (re-render, an async diagram renderer, a block replaced or its content key changed); leaving hybrid closes it cleanly without writing. An empty note (`The note has no blocks to reorder.`) or a source shape that cannot be reordered safely (top-level link-reference definition, HTML comment, multi-element raw HTML token; `This note can't be reordered safely.`) opens no window and disables both entries with the reason; unsaved edits, added or deleted blocks, empty caret placeholders and zero-byte blocks still open. | Every unchanged block keeps its exact source bytes after a reorder (moved or not); moved blocks are joined by a blank line so two blocks can never merge on reload; the saved render equals the intended order; a reorder never reaches the whole-DOM canonicalizer. One Apply is one note undo step; the window's own history is modal-local. No note change occurs before Apply; a no-op Apply writes nothing and adds no undo entry. A refused baseline writes nothing and never drops a definition or comment. Heading ids and the outline match the new document order. | `docs/architecture/layout-editor.md:193-311`; `docs/architecture/layout-editor.md:312-491`; `docs/architecture/layout-editor.md:543-680`; `docs/architecture/layout-editor.md:681-759`; `docs/ui/layout-editor.md:61-184`; `docs/ui/layout-editor.md:185-308`; `docs/ui/layout-editor.md:402-447`; `docs/ui/layout-editor.md:448-546`; `docs/ui/layout-editor.md:547-607`; `docs/architecture/frontend.md:174` | File bytes after Apply; `POST /api/file` count; `#viewer-content` child node identity and order; heading ids and `#outline` order; row listbox DOM, toolbar `aria-disabled`, stale notice; no POST on a no-op; note undo depth. |


**Unestablished sub-item in C17:** the exact current cache version. The docs
disagree (`docs/architecture/frontend.md:385` says `notebook-v36`,
`docs/architecture/backend.md:496` says `notebook-v33`,
`docs/requirements/README.md:249` says `notebook-v23`). Test the behaviour and the
documented floors, not an exact number until the owner decides; see §5.

**Rows with an unestablished sub-item:** C10 (U5), C11 (U4, U6), C12 (U8),
C17 (U1, U2, U7). These rows are usable for their established
behaviour; do not pass or fail the named sub-item.

---

## 3. Silent-failure invariants, ranked

These are the invariants where a defect produces no error and the wrong result is
visible only by inspecting bytes, state, or ordering. A per-function test should
target these first. Rank is by silence and blast radius.

1. **Hybrid no-op save writes nothing.** If the comparison is wrong, an
   untouched note is rewritten and canonicalized. Observe: no `POST /api/file`,
   identical bytes, no dirty mark. `docs/architecture/hybrid-editing.md:269-272`;
   `docs/architecture/hybrid-editing.md:1415-1418`;
   `docs/architecture/markdown.md:451-458`.

2. **Hybrid structural splice preserves untouched blocks byte-for-byte.** If the
   splice falls back to whole-DOM serialization when it should not, every
   untouched block is re-serialized. Observe: a one-block edit changes only that
   block’s bytes. `docs/architecture/hybrid-editing.md:248-255`;
   `docs/architecture/hybrid-editing.md:1387-1402`.

3. **Every rendered special block is restored to its fence before Turndown.** If
   a renderer is not restored, a diagram becomes text or HTML on save. Observe:
   the fence source is byte-identical after a save. `docs/architecture/markdown.md:433-441`;
   `docs/architecture/hybrid-editing.md:260-291`.

4. **Tables are emitted as GFM, and a pipe in a cell is escaped.** A missed
   normalization writes raw HTML or changes the column count on the next render.
   Observe: the saved table re-renders with the same rows and columns.
   `docs/architecture/markdown.md:469-478`; `docs/architecture/hybrid-editing.md:997-1064`.

5. **Empty headings, empty list items, and whitespace-only inline code keep
   their markers.** A plain Turndown pass deletes them. Observe: the marker
   survives a no-op save. `docs/architecture/markdown.md:459-468`.

6. **Saved render equals the view (I10).** If the check is skipped, a divergence
   persists silently until the next reload. Observe: the live DOM signature and
   the parsed written bytes match after every write and explicit save.
   `docs/architecture/hybrid-editing.md:311-320`;
   `docs/architecture/hybrid-editing.md:1446-1567`.

7. **`POST /api/edit` is all-or-nothing and re-verifies every anchor.** A partial
   apply or a stale anchor writes the wrong text. Observe: a stale or ambiguous
   anchor is 400 and the file is byte-identical. `docs/contracts/http-api.md:555-587`;
   `docs/architecture/ai-assistant.md:363-391`.

8. **AI `write` and `patch` never write before Apply.** A bug that applies a card
   early silently edits a note. Observe: no `/api/edit` or `/api/create` request
   before the click; a rejected card writes nothing. `docs/architecture/ai-assistant.md:363-391`;
   `docs/requirements/README.md:193-199`.

9. **`POST /api/config` strips every workspace-state key, and only
   `/api/workspace-state` writes state.** If preferences overwrite state, a peer’s
   sessions, bookmarks, or tags disappear. Observe: the config body has no state
   keys; `state.json` is unchanged by a config POST. `docs/contracts/http-api.md:183-184`;
   `docs/contracts/configuration.md:305-310`.

10. **Workspace-state writes merge per session and per tag path.** A stale client
    must not replace a newer state. Observe: a peer’s session or tag survives a
    stale write, and the response carries the merged state. `docs/contracts/configuration.md:305-312`;
    `docs/architecture/tab-tags.md:185-262`;
    `docs/requirements/features/sessions.md:741-816`.

11. **Table editor Apply replaces exactly one table and writes nothing on a
    no-op.** If the replacement range is wrong, surrounding prose is lost. Observe:
    bytes outside the table are identical; an unchanged table issues no POST.
    `docs/product/table-editor.md:42-46`; `docs/product/table-editor.md:69-93`.

12. **List editor Apply mutates the live container in place and preserves
    `start` and authored attributes.** A rebuild from scratch loses list identity
    and `start`. Observe: the wrapper node and attributes survive Apply; untouched
    rows are byte-identical. `docs/architecture/list-editor.md:9-19`;
    `docs/architecture/list-editor.md:322-398`.

13. **Designer no-op and source-only rules.** A no-op Apply must not normalize
    formatting; a comment-bearing Graphviz or WaveDrom source must be source-only
    rather than silently dropping comments. Observe: no write on a no-op; the
    source-only item is disabled and the source editor is the path.
    `docs/architecture/dot-wavedrom-designer.md:232-254`;
    `docs/product/dot-wavedrom-design-window.md:353-377`.

14. **Metadata re-key and prune.** A file rename or delete must re-key or prune
    tabs, sessions, tags, and bookmarks together. A miss leaves an orphan or loses
    a tag. Observe: no old path remains after reload; the new path carries the
    metadata. `docs/architecture/tab-tags.md:266-273`;
    `docs/architecture/frontend.md:600-612`;
    `docs/requirements/features/sessions.md:546-570`.

15. **Watcher self-save and conflict.** A false conflict prompts on the app’s own
    write; a missed conflict silently overwrites an unread buffer. Observe: no
    prompt for the app’s own write; a prompt or badge for a genuine external
    change. `docs/architecture/hybrid-editing.md:280-286`;
    `docs/architecture/frontend.md:153`.

16. **Export output matches the viewer.** A divergence is silent because the file
    downloads without error. Observe: the exported document contains the same
    rendered blocks, TOC order, and styles as the screen. `docs/ui/dialogs.md:609-730`;
    `docs/architecture/markdown.md:147-166`.

17. **Auth gating.** A missed decorator silently exposes reads or writes. Observe:
    401 or 403 where the docs require it; a viewer cannot mutate.
    `docs/contracts/http-api.md:126-144`; `docs/architecture/backend.md:214-239`.

18. **PWA never caches `/api/*`.** A cached API response silently serves stale
    data offline. Observe: offline `/api/*` is a 503 JSON error, not a cached
    body. `docs/architecture/frontend.md:385-394`.

---

## 4. Deliberately non-normal behaviour — do not report as new

The following are recorded decisions, accepted limits, known defects, or
documented gaps. A tester must not report them as regressions. Cite the entry when
closing a finding as “expected”.

### 4.1 Known defects and open gaps

- **Raw `<details>` and `<figure>` lose a nested `<summary>` or `<figcaption>` on
  save.** This is a recorded `known-bug` in the hybrid caret matrix. Do not score
  it as new. `docs/testing/hybrid-caret-matrix-findings.md:45-49`.
- **Search does not jump to the selected line.** A click marks the first rendered
  occurrence, old marks can accumulate, and a mark can survive into hybrid edit
  mode. G1 is recorded as open; G3 (folder or current-note scope) is also open.
  `docs/product/search-gaps.md:3`; `docs/product/search-gaps.md:76-79`.
- **General paragraph, heading, list, and quote merges are the browser’s native
  behavior and are not asserted.** The atomic-block and task-item edges are
  implemented. `docs/architecture/hybrid-editing.md:1358-1360`.
- **An ACP agent’s own prose can still be parsed for `nb-tool` or `nb-edit`
  fences.** This is a recorded follow-up, not a new regression.
  `docs/requirements/features/acp-provider.md:369`;
  `docs/requirements/features/acp-provider.md:646-649`;
  `docs/architecture/ai-assistant.md:207-211`.
- **`/api/ai/probe` cannot test an ACP profile.** It resolves OpenAI profiles
  only and returns 404 for an ACP name. `docs/requirements/features/acp-provider.md:534-536`.

### 4.2 Accepted divergences by design

- **Hybrid EOF and blank-line conventions.** A new empty block at the end of a
  block writes no extra bytes; a brand-new note and a structural edit at EOF may
  end with a blank line; deleting beside a rule deletes one character; a
  mid-paragraph Enter keeps the separating space. These are accepted matrix
  divergences. `docs/testing/hybrid-caret-matrix-findings.md:82-90`.
- **A deleted block consumes its separator and keeps the preceding blank run.**
  This was reclassified as correct, not a defect.
  `docs/testing/hybrid-caret-matrix-findings.md:68-76`.
- **A list exited with Enter twice writes a paragraph immediately followed by
  the untouched list, without the usual blank line.** It renders correctly; the
  file is not canonical. Shift+Enter keeps the “new block after this one”
  semantics. `docs/testing/browser-audit.md:207-216`.
- **Source mode has no autosave.** Autosave is a hybrid-mode setting. Source Save
  and `:w` are the only writes; a tab switch stashes a draft.
  `docs/ui/source-editor.md:503-504`; `docs/architecture/frontend.md:284`.
- **The table editor refuses merged-cell tables.** It opens read-only with a
  notice; no write is possible. `docs/product/table-editor.md:46`;
  `docs/product/table-editor.md:83`.
- **Graphviz and WaveDrom source-only subsets.** Subgraphs, chains, ports, HTML
  or record labels, comments, multiple `rankdir`, duplicate node statements, edge
  arrays, groups, gaps, and unsupported WaveDrom sources stay on the source path.
  Comments are never silently dropped. `docs/product/dot-wavedrom-design-window.md:264-287`;
  `docs/product/dot-wavedrom-design-window.md:353-377`.
- **Fence canonicalization.** `graphviz` writes back as `dot`; `katex` writes
  back as `math`. This is intentional. `docs/architecture/markdown.md:289-311`;
  `docs/product/dot-wavedrom-design-window.md:305-306`.
- **Search has no regex UI, folder scope, current-note scope, title ranking, or
  saved queries.** The query is not persisted across reload or a 401; the panel
  is Idle after login. `docs/product/search-options.md:53-65`;
  `docs/product/search-options.md:92`; `docs/product/search-options.md:243`;
  `docs/product/search-options.md:294`; `docs/product/search-gaps.md:3`.
- **Search caps and timeout.** Default 200 total matches and 20 per file, with
  ceilings 2000 and 200; a 5-second scan timeout returns exact but incomplete
  matches. `docs/contracts/http-api.md:384-408`.
- **Export has no progress, busy, or cancel state.** A PDF export can sit for up
  to two 15-second waits; closing the dialog does not stop it. This is a recorded
  proposal P2, not a current contract. `docs/ui/dialogs.md:265-270`;
  `docs/ui/dialogs.md:801`; `docs/ui/dialogs.md:1160`.
- **Direct browser print of the app is not a supported reading surface.** It
  prints the chrome and clips a long note. Print goes through the export path.
  `docs/ui/reader.md:457-473`.
- **On an open server, Security tokens and the whole AI tab are disabled in
  Settings.** `isAdmin()` is false when auth is off, even though the server
  accepts a loopback write. This is shipped and asserted, not an accident.
  `docs/ui/settings-modal.md:845-852`.
- **A viewer’s Appearance and General changes apply in the session but do not
  persist.** The config POST is admin-only, so the write 403s and the app logs a
  warning; the control stays enabled. `docs/ui/settings-modal.md:853-858`.
- **An auth-status fetch failure renders the fail-open password UI.** The initial
  admin set form is enabled when `/api/auth` fails. This is recorded exception
  E7. `docs/ui/settings-modal.md:860-866`.
- **Phone exclusions.** No source editing, tab strip, TOC, lightbox or pan, AI,
  export, graph, table or diagram editing, admin settings, offline cache, or
  native app. `docs/product/mobile.md:36-45`; `docs/product/mobile.md:201-203`.
- **A phone cannot assign a tag to a note.** The Tabs row shows the tag mark, but
  `Tag ▸` is omitted; the Tags view can manage the set.
  `docs/requirements/features/tab-tags.md:882`;
  `docs/requirements/features/tab-tags.md:323-335`;
  `docs/requirements/features/tab-tags.md:469-478`.
- **Tag deletion has no confirm and no undo.** The destructive flyout row is the
  confirmation. A zero-count tag stays listed until deleted. A tag renamed
  outside the app is pruned at the next boot, and the note returns untagged.
  `docs/requirements/features/tab-tags.md:247-264`;
  `docs/requirements/features/tab-tags.md:413-427`;
  `docs/requirements/features/tab-tags.md:480-494`;
  `docs/requirements/features/tab-tags.md:611-614`;
  `docs/architecture/tab-tags.md:344`.
- **A tag rename racing an assignment can leave two definitions.** Nothing is
  lost; the state converges. `docs/architecture/tab-tags.md:346`.
- **Mobile capture can lose an append that races a desktop save of `Inbox.md`.**
  The desktop save replaces the inode; the phone append can be discarded. v1
  accepts this; the desktop conflict badge is the only in-app detection.
  `docs/architecture/mobile.md:172`; `docs/architecture/mobile.md:235`.
- **The graph has no phone surface.** The rail button and view are hidden.
  `docs/ui/graph-view.md:170`; `docs/ui/guidelines.md:283-285`.

### 4.3 AI and ACP accepted deviations

- **ACP images are sent even when the agent advertises no image capability.**
  This is a deliberate deviation from the ACP client rule; the flag only selects
  the error wording. `docs/requirements/features/acp-image-input.md:27`;
  `docs/contracts/http-api.md:500-503`.
- **A failed image-bearing OpenAI send does not rewrite the transcript.** The
  image parts stay so a retry or model switch still carries them. Build
  resolution R1 overrides the earlier draft that said to rewrite.
  `docs/requirements/features/ai-attachments.md:424-434`;
  `docs/architecture/ai-assistant.md:622-624`.
- **There is no pre-emptive “supports images” hint.** The panel attempts the send
  and reports a provider rejection. `docs/requirements/features/ai-attachments.md:474`.
- **ACP agents run their own tools directly.** `safe_path`, the six notebook
  tools, and the Apply cards do not apply; a permission request is auto-allowed.
  The agent inherits the server environment, with the profile’s `env` winning.
  `docs/architecture/ai-assistant.md:213-224`;
  `docs/requirements/features/acp-provider.md:599-622`.
- **AI chats are browser-local and have a 4 MiB budget.** Over budget, image data
  URLs are replaced by a placeholder, oldest chats first; a chat is never deleted
  to make room. Title generation is skipped for ACP. `docs/architecture/ai-assistant.md:497-581`;
  `docs/architecture/ai-assistant.md:562-564`.

### 4.4 Security, transport, and durability caveats

These are consequences of the single-user design, not defects. Do not report them
as new failures unless the owner changes the contract.

- **Plain HTTP, no TLS.** Passwords and tokens cross the wire in cleartext.
  `docs/architecture/backend.md:358-361`; `docs/contracts/http-api.md:112-113`.
- **Auth is off by default and the server binds `0.0.0.0`.** `docs/architecture/backend.md:363-373`.
- **Provider keys are stored in cleartext and follow the saved `base_url`.**
  `docs/architecture/backend.md:375-386`.
- **`/api/ai/fetch` can reach internal hosts.** It checks scheme and length only.
  `docs/architecture/backend.md:388-392`.
- **No CSRF token.** JSON content type and `SameSite=Lax` are the practical
  protection. `docs/architecture/backend.md:396-399`.
- **Request bodies are capped at 32 MiB.** `docs/architecture/backend.md:394-395`.
- **Interior symlinks are allowed, and operations act on the link.** `safe_path`
  deliberately does not call `realpath`. `docs/contracts/http-api.md:42-45`;
  `docs/architecture/backend.md:109-113`.
- **Writes are atomic but not power-loss durable.** There is no `fsync`.
  `docs/contracts/http-api.md:54-57`.
- **`html-live` is sandboxed with `allow-scripts` and without
  `allow-same-origin`.** Cookies, storage, the parent DOM, `/api/*`, forms,
  popups, downloads, dialogs, and top-level navigation are blocked.
  `docs/architecture/markdown.md:373-395`.
- **`GET /api/file` `size` is a character count, not a byte count.** Do not use it
  as a disk-byte assertion. `docs/contracts/http-api.md:337`.

### 4.5 Documented doc drift (not behaviour)

These are inconsistencies in the docs, not product contracts. They are called out
so a tester does not fail a build on a count or a version string.

- **Service-worker cache version:** v36 in `docs/architecture/frontend.md:385`,
  v33 in `docs/architecture/backend.md:496`, v23 in
  `docs/requirements/README.md:249`. The exact number is unestablished (§5).
- **Module and test counts:** 53 modules in `docs/architecture/frontend.md:17-18`
  versus 45 in `docs/architecture/backend.md:498`; 556 tests in
  `docs/testing/README.md:68` versus 597 in `docs/architecture/backend.md:500`;
  5,748 checks in `docs/testing/README.md:68` versus 6,144 in
  `docs/testing/hybrid-caret-matrix-findings.md:43`. Counts are not behaviour.

---

## 5. Unestablished items — ask the owner

No capability row is wholly unestablished. The following specific expectations
are not pinned by the current docs. Mark a check on them “unestablished — ask
owner” rather than passing or failing it. A row marked **Resolved** records the
answer and keeps its ID, which is never reused.

| # | Item | What the docs say | Question for the owner | Affected row |
| --- | --- | --- | --- | --- |
| U1 | Current service-worker cache version | v36, v33, and v23 in three current docs (`docs/architecture/frontend.md:385`; `docs/architecture/backend.md:496`; `docs/requirements/README.md:249`) | Which number is the current contract? Until then, assert the behaviour and the documented floors, not an exact string. | C17 |
| U2 | Module, precache, and test counts | 53 versus 45 modules; 556 versus 597 tests; 5,748 versus 6,144 checks (`docs/architecture/frontend.md:17-18`; `docs/architecture/backend.md:498-500`; `docs/testing/README.md:68`; `docs/testing/hybrid-caret-matrix-findings.md:43`) | Which counts are authoritative? Should the verification pass assert counts at all, or only the completeness rule? | C3, C17 |
| U3 | Mobile “approximate” scroll restoration tolerance | **Resolved** by [`docs/architecture/read-position.md`](../architecture/read-position.md) AC2 and AC16: ±2 px on the same layout, so a reload, a tab switch and a 401 re-entry are exact; after a rotation or a font-scale change the pixel offset no longer names the same line and no tolerance applies. | — | C14, C18 |
| U4 | PDF page margins and exact pagination geometry | A4 sheets are stated; margins and exact page geometry are not (`docs/ui/dialogs.md:693`) | What is the page contract: margins, page size, and what may reflow? | C11 |
| U5 | Graph node and edge array order | The API shape is `{nodes: [{id, name, links}], edges: [{source, target}]}` with no order promise (`docs/contracts/http-api.md:414`) | Is array order part of the contract, or should tests compare sets? | C10 |
| U6 | Export HTML filename `{title}.html` | The filename is stated as `{title}.html`; `{title}` is not defined (`docs/ui/dialogs.md:651`) | Is `{title}` the site title, the note basename, or a sanitized combination? | C11 |
| U7 | Offline deep link to a never-visited path | Pages are network-first with a cache fallback; only `/` is explicitly in the precache (`docs/architecture/frontend.md:385-400`) | What should a deep link to an uncached note show offline: the shell, an offline page, or a network error? | C17 |
| U8 | Session cookie lifetime as a product promise | Research records a browser-session cookie because `session.permanent` is never set; the 31-day Flask lifetime applies only when it is (`docs/research/mobile-support.md:126`) | Is “browser-session cookie, no fixed lifetime” the intended promise, or should a lifetime be specified? | C12, C14 |
| U9 | Scope of “every function” | This spec covers observable behaviour; the task says “every function” (`docs/testing/README.md:111-145`) | Does the verification pass include internal helpers with no observable effect? If so, the owner must supply a separate per-function contract; otherwise the row mapping in §0 is the scope. | All |

---

## 6. Running the verification

The established suites and their ownership are in `docs/testing/README.md:7-35`.
Use them as follows:

- **Backend, `tests/test_app.py`** — every route, status code, path-safety rule,
  atomic write, auth rule, workspace-state merge, and AI proxy contract. Assert
  the JSON body and the bytes on disk, not only the status.
- **Frontend DOM, `tests/dom/test_dom.js`** — module state, rendering, menu item
  sets, persistence, and error paths that jsdom can observe.
- **Frontend browser, `tests/browser/test_*.js`** — contentEditable, layout,
  pointer geometry, clipboard, print pagination, media queries, a real server and
  SSE path, the service worker, and the hybrid caret matrix.
- **Static checks** — typography and spellcheck as named in
  `docs/testing/README.md:132-145`.

For every mutation, capture the bytes before and after, assert the expected
region changed and nothing else, and assert no write on a no-op. For every read,
assert no write (network log and file mtime). For every modal, assert focus is
trapped and returned. For every list, assert order and the active or selected
item. For every scrollable surface, assert the documented scroll behaviour.

A finding is valid only when it names the row, the observable, and the invariant
it breaks. A finding that matches an entry in §4 is closed as expected.

---

## 7. Counts

- Capability rows: **18** (C1–C18).
- Ranked silent-failure invariants: **18**.
- Unestablished items: **9**.
- Documented non-normal entries: **42** across §4.1–§4.5.
