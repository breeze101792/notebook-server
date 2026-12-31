# Notebook Server — Agent Guide

A single-user Markdown notebook over a JSON HTTP API. Every response is JSON
(except this page). This document describes everything an AI agent or script
needs to read, search, and edit the notebook. It is served at `/agent.md` with
the auth-state line below filled in at request time; edit this file
(`agent.md` in the project root) to change what agents see.

Auth state right now: {{auth_state}}

## Authentication

Check the current state first:

```
GET /api/auth
→ {"enabled": bool, "hasAdmin": bool, "hasViewer": bool, "role": null|"admin"|"viewer"}
```

When `enabled` is false, skip this section entirely.

### Option A — session cookie (interactive clients)

```
POST /api/login   {"password": "..."}   → {"role": "admin"|"viewer"}
POST /api/logout                        → {"ok": true}
```

The session is a signed cookie; send it automatically (cookie jar) on all
later calls.

### Option B — API token (agents / scripts)

If you were issued a token, send it on every request:

```
Authorization: Bearer nbtk_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

Tokens never expire but can be revoked individually. Rules that matter to you:

- A malformed or unknown Bearer token fails with **401**, even if a valid
  session cookie exists — the presented credential always wins.
- Failed token attempts share the login rate limiter:
  **5 failures / 60 s per IP, then 429**. Do not retry a failing token in a
  tight loop.

### Roles

| Role | Can do |
| --- | --- |
| `admin` | Everything: reads, writes, config, token management, workspace management |
| `viewer` | Reads only (`GET` endpoints); may list and switch workspaces; writes and workspace changes return **403** |

## Workspaces

A workspace is a named notebook root on the server. Several can be registered;
the default workspace always exists and cannot be removed. A client chooses one
with a header on every request:

```
X-Notebook-Workspace: <workspace id>
```

Resolution order: the header, then the session's stored workspace, then the
default. Send the header on every call. Without it the server falls back to
the session workspace, then the default root.

A bearer token does not carry a workspace. A machine client that sends no
header and no session cookie reaches the **default root only**.

| Method | Path | Body | Returns |
| --- | --- | --- | --- |
| GET | `/api/workspaces` | — | `{"workspaces": [{"id", "name", "path", "available", "is_default"}], "active": "<id>"}` |
| POST | `/api/workspaces` | `{"name": "Work", "path": "/home/you/work"}` | **201** `{"workspace": {"id", "name", "path", "available", "is_default"}}` |
| PATCH | `/api/workspaces/<id>` | `{"name": "Renamed"}` | `{"workspace": {...}}` |
| DELETE | `/api/workspaces/<id>` | — | `{"ok": true}` |
| POST | `/api/workspaces/active` | `{"id": "<workspace id>"}` | `{"ok": true, "active": "<id>"}` |
| GET | `/api/workspace-state` | — | `{"ok": true, "id": "<id>", "rev": <int>, "state": {...}}`; send `?id=<id>&rev=<n>` for an empty **304** when nothing changed |
| POST | `/api/workspace-state` | `{"id": "<workspace id>", "state": {...}, "base": {...}}` | `{"ok": true, "id": "<id>", "rev": <int>, "state": {...}}`. `base` is the state you started from; a stale base is merged per session, never rejected. Missing `base` is 400. |

`path` is the stored absolute path. The default entry's path is always the
server's current data folder, which may be unresolved. `available` is false
when the folder is missing on the server; the entry still lists.

### Workspace permissions

- **List and switch:** any authenticated role, including `viewer`. With auth
  off both are open.
- **Add, rename, remove:** admin. With auth off the request must come from a
  loopback peer and must not carry `X-Forwarded-For` or `X-Real-IP`; otherwise
  it fails with **403** `loopback_required`.
- **Write UI state:** admin. A viewer gets **403** `not_admin`. With auth off
  the route follows the same loopback rule as the registry mutations.
- **Logout** clears the session's workspace, so the next request falls back to
  the default.

### Unknown workspace ids

An unknown id returns **404** `unknown_workspace` on the fourteen data routes:
`/api/tree`, `/api/ls`, `GET /api/file`, `POST /api/file`, `/api/file/append`,
`/api/edit`, `/api/create`, `/api/move`, `/api/copy`, `/api/delete`,
`/api/search`, `/api/todos`, `/api/todos/state`, `/api/graph`.

An unauthenticated caller gets the route's **401** instead, so the 404 never
reveals whether an id exists. The 404 never fires on login, auth, the
workspace list, config, info, AI, or the SPA shell.

### Workspace error codes

Workspace routes put a stable `code` beside the prose:
`{"error": "<message>", "code": "<code>"}`.

| Code | Status | Meaning |
| --- | --- | --- |
| `bad_body` | 400 | Body is not a JSON object, a required field is missing, `id` is not a non-empty string, or `state` is not an object |
| `name_empty` | 400 | Name is missing or blank |
| `name_too_long` | 400 | Name is over 60 characters |
| `name_duplicate` | 400 | Another workspace has that name, compared case-insensitively |
| `path_not_absolute` | 400 | Folder is not an absolute path |
| `path_missing` | 400 | Folder does not exist |
| `path_not_directory` | 400 | Path is a file |
| `path_unreadable` | 400 | Server cannot read/enter the folder |
| `path_inside_install` | 400 | Folder is inside the install tree, or contains the install or config folder |
| `path_overlap` | 400 | Folder overlaps another workspace in either direction |
| `too_many` | 400 | Registry already holds 32 workspaces |
| `default_not_removable` | 400 | DELETE targeted the default workspace |
| `state_too_large` | 400 | Serialised `state` exceeds 256 KiB |
| `unknown_workspace` | 404 | No workspace has that id |
| `timeout` | 504 | `/api/graph` scan exceeded the deadline |
| `not_admin` | 403 | Caller is a viewer |
| `loopback_required` | 403 | Auth is off and the add/rename/remove request is not a local, non-proxied one |
| `write_failed` | 500 | `config.json` or `state.json` could not be written |

`POST /api/ai/chat` accepts an optional `workspace` body field for ACP
profiles. It selects the folder the agent runs in when the ACP profile does not
set `cwd`, and the open-note hint; an unknown id is **404**
`unknown_workspace`. OpenAI-compatible profiles ignore the field.

`messages` may carry `image_url` content parts (`data:image/png|jpeg|webp|gif`,
base64) on user turns. An ACP profile sends the newest user message that
carries images to the agent as ACP image content blocks; an agent that cannot
take them fails that turn. An image that is not one of those four types with a
base64 payload, whose bytes do not match the declared type, that decodes to
more than 4 MiB, or that pushes the turn over 12 MiB is **400**.

### Trust boundary

Adding a workspace grants the server process read and write access to that
directory **as the user running the server**. The install folder and the config
folder are excluded from registration, and roots that overlap one another are
refused, but the grant itself is broad. An admin credential is therefore
equivalent to filesystem access as that user: enable authentication whenever
the server is bound beyond loopback.

## Endpoints

### Reads

| Endpoint | Returns |
| --- | --- |
| `GET /api/tree` | `{"tree": [{name, type: "dir"\|"file", path, children?}]}` — dirs-first recursive listing of all Markdown files. |
| `GET /api/ls?path=sub` | `{path, entries: [{name, type, size, mtime}]}` — **non-recursive** listing of ONE folder, every file type included (attachments too). Hidden entries are skipped. Empty path lists the root. Use this instead of fetching the whole tree when you know the folder. |
| `GET /api/file?path=notes/a.md` | `{path, content, size, mtime}`. Add `&ifModifiedSince=<mtime>` to get an empty **304** when unchanged. |
| `GET /api/search?q=text` | See [Search](#search) below. |
| `GET /api/todos` | `{items: [{file, line, col, state, text, occurrence}], timedOut}` — every inline todo marker (`{{TODO: text}}` / `{{DONE: text}}`) in every note. See [Todos](#todos) below. |
| `GET /api/graph` | `{nodes: [{id, name, links}], edges: [{source, target}]}` — wikilink/markdown-link graph between notes. |
| `GET /api/config` | The UI preferences object (opaque) with the shared workspace state spliced in: `workspaceState.<id>` and `workspaceStateRev.<id>` (always objects, `{}` when empty). |
| `GET /api/info` | `{data_dir, config_dir, workspace}` — the active workspace root, the config folder, and the active workspace id. |

### Search

```
GET /api/search?q=PATTERN[&case=1][&regex=1][&file=path][&glob=p][&limit=N][&perFile=N][&unique=1][&name=1][&order=path|mtime|count][&desc=1]
→ {query, matches: [{file, line, col, snippet[, count]}], truncated, perFileTruncated[, file]}
```

- `q` is a **literal substring** by default; `regex=1` treats it as a Python
  regex matched per line (invalid regex → **400**).
- `case=1` makes matching case-sensitive.
- `file=notes/a.md` scans **only that file** (404 if missing) — use this to
  search one note instead of fetching its whole content.
- `glob=notes/*.md` filters which files are scanned at all (fnmatch against
  the relative path or basename).
- Caps: `limit` total matches (default 200, max 2000) and `perFile`
  (default 20, max 200); raise them for big notebooks. `perFileTruncated` is
  true when at least one file was clipped by `perFile`.
- `unique=1` returns **one result per note**, keyed on the exact relative
  path: `{file, line, col, snippet, count}`. `count` is every occurrence in
  that file (two hits on one line count two), and `line`/`col`/`snippet`
  describe the first occurrence. `perFile` is ignored and
  `perFileTruncated` is false; `limit` now caps **notes**, default 200, max
  2000. Every candidate is counted, the note set is ordered when `order=` is
  set, and only then is `limit` applied, so `order=count&desc=1` returns the
  highest-count notes. `truncated: true` means more notes matched than were
  returned.
- `name=1` matches `q` against each note's **basename** instead of its
  content. Literal substring by default (escaped), `regex=1` uses the pattern
  as-is, and `case=1` applies, exactly as in content search. Returns one
  `{file}` item per matching note — no `line`, `col`, `snippet`, or `count`.
  `limit` caps **notes**, `truncated` means more notes matched than were
  returned, and `perFileTruncated` is always false. `unique` has no effect.
  `file=` and `glob=` scope the candidate set the same way as content search.
- Ordering: default keeps root-first scan order; `order=path|mtime|count`
  sorts files by relative path, modification time, or match count
  respectively. Add `desc=1` to reverse (e.g. newest first with mtime).
  Ordering regroups whole files; in every-match mode caps still apply during
  the scan (`truncated: true` means refine your query). In unique mode equal
  keys fall back to path A–Z. In name mode every note counts once, so
  `order=count` is path order.
- The hit inside each `snippet` is wrapped in `<<`…`>>`.

### Todos

A todo marker is inline text in a note: `{{TODO: text}}` or `{{DONE: text}}`,
inside a sentence, list item, quote, heading or table cell. `TODO`/`DONE` is
case-insensitive on read; `\\`, `\}` and `\|` escape `\`, `}` and `|` in the
text; raw `|` and newlines are not allowed. Markers inside fenced/indented code,
HTML comments and `pre`/`script`/`style`/`textarea` blocks, inline code spans
and HTML tags are not markers.

- `GET /api/todos` scans every `.md` note and returns all markers sorted by
  `(file, line, col)`. `line` is 1-based; `col` is the 1-based code-point column
  of the opening `{{`; `occurrence` counts earlier markers in the same file
  with the same text, for jumping to duplicates. `timedOut: true` marks a
  partial list (5 s scan budget).
- `POST /api/todos/state` takes the item's `path`, `line`, `col`, `text` and
  current `expectState` and flips it to `state` (`"todo"` or `"done"`). The
  server re-scans the file and fails with **409** `{"code": "stale"}` when that
  line and column no longer hold that marker; re-read the list and retry. The
  response's `content` is the new file text (LF-normalized, same as
  `GET /api/file`). The disk write preserves the note's line endings.

### Writes (admin role required when auth is on)

| Endpoint | Body | Returns |
| --- | --- | --- |
| `POST /api/file` | `{"path": "a.md", "content": "full new content"}` | `{path, size}` — creates or *overwrites the whole file*. Parent folder must exist. For smaller changes prefer `POST /api/edit`. |
| `POST /api/todos/state` | `{"path": "a.md", "line": 12, "col": 5, "text": "...", "expectState": "todo", "state": "done"}` | `{path, item, content, size, mtime}` — compare-and-swap toggle of one marker; rewrites only `TODO`/`DONE`. `409` `code: "stale"` means re-read `GET /api/todos`. See [Todos](#todos). |
| `POST /api/file/append` | `{"path": "a.md", "content": "text", "create": false}` | `{path, size, appended}` — **atomic append** (single O_APPEND write; concurrent appends never clobber each other). Missing file is 404 unless `"create": true` (parent folder must exist). |
| `POST /api/edit` | `{"path": "a.md", "edits": [...]}` | `{path, size, applied}` — server-side partial patch; see below. |
| `POST /api/create` | `{"path": "notes/", "type": "dir"}` or `{"path": "a.md", "type": "file", "upsert": false, "content": ""}` | `{path, existed}`; **409** if it already exists — unless `"upsert": true`, which makes the call idempotent: an existing target of the same type succeeds with `existed: true` and is NOT modified (a type mismatch is still 409). Optional `content` seeds a newly created file. |
| `POST /api/move` | `{"from": "a.md", "to": "b.md", "onConflict": "error"}` | `{from, to}`. `onConflict`: `error` (**409** if destination exists, the default), `skip` (200 + `"skipped": true`, nothing changed), or `overwrite` (destination replaced). When the destination does not exist, a plain-file move uses atomic link+unlink, so move-if-absent never clobbers a concurrently created target. A case-only rename (macOS/Windows) renames in place and returns 200; a destination inside the source folder is **400** (a symlinked source moves as a link and skips that guard). |
| `POST /api/copy` | `{"from": "a.md", "to": "b.md", "onConflict": "error"}` | `{to}`; recursive for folders; same three `onConflict` modes. File copies are created exclusively, so copy-if-absent can never truncate an existing destination. A destination inside the source folder, or the source under another case, is **400**. |
| `POST /api/delete` | `{"path": "notes/"}` | `{path}`; folders are deleted recursively. Destructive. |

### Partial edits: `POST /api/edit`

Ops run in order against an in-memory buffer; the result is written back in
one atomic replace. If ANY op fails, the whole batch is rejected with **400**
and the file is left untouched (all-or-nothing).

```jsonc
{"path": "journal/2026.md", "edits": [
  {"op": "append",      "text": "- done thing\n"},
  {"op": "prepend",     "text": "# Top\n"},
  {"op": "find_replace", "find": "TODO fix", "replace_with": "FIXED",
   "count": 1,                      // optional; 0/omitted = all
   "regex": false,                  // true -> Python regex, \1 backrefs work
   "ignore_case": false,            // regex mode only
   "optional": false},              // false (default): zero matches = 400
  {"op": "line_insert", "after_line": 3, "text": "new line\nmore\n"},
  {"op": "line_replace", "start": 10, "end": 12, "text": "replacement\n"},
  {"op": "line_delete",  "start": 20, "end": 21}
]}
```

Line numbers are 1-based and inclusive; `"end"` defaults to `"start"`.
`line_insert` takes exactly one of `after_line` (0 = top) or `before_line`.
Line ops normalise the buffer so the file ends with a trailing newline.

### Config & tokens (admin role)

Server-side files under `config/`: `config.json` (UI preferences),
`state.json` (the workspace state above), `auth.json` (credentials and tokens),
`ai.json` (AI provider profiles and ACP profiles), `workspaces.json` (the
workspace registry), and the optional `server.json` (host, port, debug).

```
POST /api/config                body: the preferences JSON object (replaces it;
                                workspaceState, workspaceStateRev and the scoped
                                content keys are stripped; state.json untouched)
GET  /api/auth/tokens           → {"tokens": [{name, role, created}]}
POST /api/auth/tokens           {"name": "my-agent", "role": "viewer"}
                                → {"ok": true, name, role, created, "token": "nbtk_..."}  # shown ONCE
DELETE /api/auth/tokens/<name>  → {"ok": true}
```

### AI config (admin role)

`GET /api/ai/config` returns:
`{"servers": [{name, baseUrl, model, hasKey}], "default", "customPrompt",
"searxngUrl", "acp", "acps", "acpAgents"}`. The stored API key is never
echoed. `acps` lists every ACP profile as `{name, model, hasModel, agent,
default, available, editable}`; `acp` is the first available profile or null.
`available: false` means the agent's executable is not on the server's PATH;
`editable: false` means the profile is file-owned (a hand-written `command`, or
an unknown `agent` key).

```
POST /api/ai/config
{"servers": [{"name": "local", "baseUrl": "http://localhost:11434",
              "apiKey": "", "model": "llama3"}],
 "default": "local", "customPrompt": "", "searxngUrl": "",
 "acp": [{"name": "opencode", "agent": "opencode", "model": "", "default": false}]}
→ the same shape as GET
```

`servers` is replaced wholesale. An omitted `acp` leaves the stored ACP list
unchanged; each `acp` entry may carry only `name`, `agent`, `model` and
`default` (`command`, `args`, `env`, `cwd`, `timeout` are 400). With auth off,
an `acp` body requires a loopback client with no `X-Forwarded-For` /
`X-Real-IP` header (403 `loopback_required`).

`POST /api/ai/chat` with a `server` naming an ACP profile drives that agent
instead of an OpenAI endpoint.

## Markdown rendering (when authoring notes)

Note bodies are Markdown. A GFM table row is a single line. A `<br>`
inside a table cell is shown as literal text, not a line break, so keep
the cell on one line (use a space or a parenthetical) or add a column.
When replacing a table, emit exactly one table and separate it from the
surrounding blocks with a blank line.

### Inline and note-level syntax

| Syntax | Meaning |
| --- | --- |
| `- [ ] item` / `- [x] item` | GFM task-list item. Read-only in preview, clickable in hybrid edit mode. |
| `[[Target]]`, `[[Target\|label]]`, `[[Target#Heading]]` | Wikilink to a note: a leading `/` is the notebook root, otherwise relative to the current note's folder; `.md` is optional. An unresolved target renders as plain text. |
| `{{TODO: text}}` / `{{DONE: text}}` | Inline todo marker anywhere in a sentence, list item, quote, heading or table cell. One line; no raw pipe or newline; escape a backslash, a closing `}` or a pipe with a backslash. Markers in code/raw HTML are ignored. `DONE` renders struck through; change TODO↔DONE with `POST /api/todos/state` or a patch. Full rules: [Todos](#todos). |
| `- **-- Title --**` | A bullet-list item whose whole content is this bold run becomes a section heading band for the following sibling items. Bullet lists only; `- [ ] **-- Title --**` is accepted and saves without the checkbox. |
| raw HTML / autolinks | Allowed; an authored HTML block round-trips as HTML. |

The client renders these fenced languages specially, so include them when
a note benefits from a diagram or a live demo — they are just ordinary
fenced blocks in the file. Each engine is a **fixed vendored version**;
use only syntax that version supports:

| Fence | Renders as |
| --- | --- |
| ```` ```mermaid ```` | Mermaid **12.3** diagram (flowchart, sequence, class, state, ER, gantt, …). Rendered with `securityLevel:"strict"` — interactive click/link directives are disabled. |
| ```` ```wavedrom ```` | WaveDrom **3.3** digital timing / waveform diagram. The body is WaveDrom JSON; unquoted keys are allowed (e.g. `{signal:[{name:'clk',wave:'p...'}]}`), unlike strict JSON. |
| ```` ```math ```` / ```` ```katex ```` | KaTeX **0.16** LaTeX equation, rendered in display mode. Only KaTeX-supported LaTeX commands work (no full TeX macros). |
| ```` ```dot ```` / ```` ```graphviz ```` | Graphviz **2.40.1** (Viz.js 2.1.2). Older Graphviz — avoid syntax newer than 2.40. |
| ```` ```html-live ```` | **Live HTML preview** — the markup is loaded into a sandboxed iframe and runs (CSS / SVG animation, inline `<script>`, canvas). ```` ```html ```` (without `-live`) only shows the source. |
| ```` ```svg ```` | **Inline SVG** — the block is parsed as SVG XML, sanitized (`<script>`, `<foreignObject>`, `on*` attributes, and external `href` / `xlink:href` removed), and rendered inline in the note. Self-contained: it references no external file. |

The `html-live` iframe is sandboxed with `allow-scripts` **without**
`allow-same-origin`, so the document gets an opaque origin. Scripts run,
but these are **blocked**: cookies, `localStorage` / `sessionStorage`
(an opaque origin throws), the parent page's DOM, the notebook API
(`/api/*`), same-origin `fetch`, form submission, `window.open` /
popups, file downloads, `alert` / `confirm` / `prompt`, and top-level
navigation. External `fetch` is subject to CORS. Use it only for
self-contained, offline demos. The frame auto-fits its content; an
optional first-line comment like `<!-- height: 480 -->` sets a minimum
height.

## Path rules

- All paths are relative to the **active workspace root** and use forward
  slashes: `notes/project/ideas.md`. Send `X-Notebook-Workspace` to choose the
  root; without it the default root is used.
- Absolute paths (`/etc/passwd`), empty paths, and anything that escapes the
  root (`../x`) are rejected with **400**.
- `/api/tree`, `/api/search` and `/api/graph` only see `.md` files;
  `/api/ls` sees everything.

## Errors

Non-2xx responses are JSON: `{"error": "<human-readable message>"}`. Workspace
routes add a stable `code`; see [Workspace error codes](#workspace-error-codes).

| Status | Meaning |
| --- | --- |
| 400 | Bad request — invalid path, missing field, wrong type, bad regex |
| 401 | No valid credential (or a bad Bearer token was presented) |
| 403 | Authenticated but insufficient role, or a workspace change from a non-loopback client while auth is off |
| 404 | File/folder/token/workspace not found |
| 409 | Conflict — target already exists (unless upsert/onConflict opts out) |
| 429 | Rate limited — too many failed logins/token attempts from your IP |

## Common recipes

```bash
# Append a line atomically (no read-modify-write race):
curl -s -X POST http://HOST/api/file/append \
     -H 'Content-Type: application/json' \
     -d '{"path":"journal/2026-08.md","content":"- did the thing\n"}'

# Edit one section without rewriting the file:
curl -s -X POST http://HOST/api/edit \
     -H 'Content-Type: application/json' \
     -d '{"path":"notes/topic.md","edits":[
           {"op":"find_replace","find":"old text","replace_with":"new text","optional":true}]}'

# Idempotent create (safe to re-run, never clobbers existing content):
curl -s -X POST http://HOST/api/create \
     -H 'Content-Type: application/json' \
     -d '{"path":"notes/topic.md","type":"file","upsert":true,"content":"# Topic\n"}'

# Move only if the destination is free (skip instead of 409):
curl -s -X POST http://HOST/api/move \
     -H 'Content-Type: application/json' \
     -d '{"from":"draft.md","to":"notes/draft.md","onConflict":"skip"}'

# List one directory without pulling the whole tree:
curl -s 'http://HOST/api/ls?path=notes'

# Regex search across a subtree, newest files first:
curl -s 'http://HOST/api/search?q=deploy%20(failed|ok)&regex=1&glob=ops/*.md&order=mtime&desc=1'

# Search inside one specific file:
curl -s 'http://HOST/api/search?q=todo&file=notes/big-plan.md'

# List the registered workspaces, then read from one of them:
curl -s http://HOST/api/workspaces
curl -s -H 'X-Notebook-Workspace: work-1a2b' \
     'http://HOST/api/file?path=notes/topic.md'
```

## Suggested workflow

```bash
# 0. Discover state
curl -s http://HOST/api/auth

# 1. List notes
curl -s http://HOST/api/tree

# 2. Search before editing (avoid duplicates)
curl -s "http://HOST/api/search?q=topic"

# 3. Read the note you want to change
curl -s "http://HOST/api/file?path=notes/topic.md"

# 4a. Small change? Patch in place (atomic, all-or-nothing):
curl -s -X POST http://HOST/api/edit \
     -H "Authorization: Bearer nbtk_..." -H "Content-Type: application/json" \
     -d '{"path":"notes/topic.md","edits":[{"op":"find_replace","find":"old","replace_with":"new"}]}'
# 4b. Whole-file rewrite still works:
curl -s -X POST http://HOST/api/file \
     -H "Authorization: Bearer nbtk_..." \
     -H "Content-Type: application/json" \
     -d '{"path":"notes/topic.md","content":"...entire updated markdown..."}'

# 5. Re-read to verify
curl -s "http://HOST/api/file?path=notes/topic.md"
```
