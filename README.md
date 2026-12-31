# Notebook Server

A small, single-user Markdown notebook server. A Flask backend with a JSON
API, and a vanilla-JS frontend that renders Markdown client-side. Notebooks
are plain `.md` files on disk — no database, no build step.

> **Documentation.** [`docs/README.md`](docs/README.md) is the index. The
> guides are grouped into five folders: **requirements**, **architecture**
> ([backend](docs/architecture/backend.md),
> [frontend](docs/architecture/frontend.md),
> [Markdown rendering](docs/architecture/markdown.md), the
> [AI assistant](docs/architecture/ai-assistant.md)), **contracts**
> ([HTTP API](docs/contracts/http-api.md),
> [configuration](docs/contracts/configuration.md)), **testing**, and
> **operations** ([development](docs/operations/development.md)).

## Features

- File tree with folders, bookmarks, and right-click context menus (open,
  new file/folder, rename/move, copy, delete, Export…).
- Named local workspaces: register several folders of notes on the same
  machine and switch between them from the bar above the file tree. Each
  workspace keeps its own open tabs, recent files, pins, and bookmarks.
- Markdown rendering with syntax highlighting (vendored `marked.js` +
  `highlight.js`) and six special fenced-block renderers: Mermaid,
  WaveDrom, KaTeX, Graphviz, sandboxed live HTML, and inline SVG.
- Obsidian-style `[[wikilinks]]` between notes, plus a force-directed
  wikilink graph view.
- Inline todo markers (`{{TODO: text}}` / `{{DONE: text}}`) collected in the
  Todos side-panel view; `- **-- Title --**` list categories inside bullet
  lists.
- Multi-tab editor (CodeMirror 6) with a per-file content cache: a dirty tab
  switch keeps the buffer and offers Recover/Discard on return (source mode is
  undoable with Ctrl+Z), an optional Vim keybinding mode, and a WYSIWYG
  "hybrid" edit mode that round-trips rendered DOM back to Markdown.
- Preview table controls: hide rows/columns and sort a column without
  touching the note's source.
- **Edit list** window in hybrid mode: right-click any list item to open a
  window over that one list, then multi-select items, drag a row or the
  selection's block with its subtree to reorder it inside its own level,
  indent/outdent, sort a level A→Z / Z→A, move done task items to the bottom,
  edit one item's words in place, mark done/open, or delete — applied as a
  single undo step.
- Heading outline (right-side minimap) with scroll-spy and click-to-jump.
- In-page search across all `.md` files with safe snippet highlighting
  (the server returns `<<…>>` markers; the client rewraps them as `<mark>`
  via `textContent`, never `innerHTML`).
- External-change detection: a File System Observer where available, else a
  5-second conditional-GET poll, so edits made in another app show up.
- Drag-resizable sidebar / outline, collapsible panels, theme selector,
  font-size scale, wallpaper patterns, and a per-theme code-block highlight
  stylesheet.
- Installable as a PWA with a service worker that caches the app shell.
- Optional two-password gate (admin + viewer) with bcrypt-hashed
  credentials stored in `config/auth.json`, plus named bearer tokens for
  agents and scripts.
- Optional AI assistant (✨) that drives any OpenAI-compatible endpoint and
  proposes notebook edits as reviewable Apply/Reject cards, or drives an
  external ACP coding agent (`opencode acp`, …) from the same panel.
- Export the current note or a single section to **PDF** or a
  self-contained **HTML** file, preserving diagrams and syntax
  highlighting exactly as rendered.
- All UI state (open files, widths, theme, recent files, bookmarks, …) is
  persisted to `config/config.json` and `config/state.json`, and restored on
  next launch.

## Markdown syntax

Notebooks are rendered client-side by **marked v12** (GFM mode, `breaks`
off) with **highlight.js** for code blocks, then post-processed by the
`NB.blocks` renderer registry. Headings get stable anchor ids, used by the
outline and by `?file=…&heading=…` deep links.

- **Everything GFM v12 supports** — headings + TOC, bold/italic/strike,
  inline code, blockquotes, ordered/unordered lists, nested lists,
  links + autolinks (bare URLs), tables (incl. column alignment), task
  lists (`- [ ]` / `- [x]`), fenced code blocks with language labels,
  horizontal rules, and HTML passthrough.
- **Syntax highlighting** — a fenced block tagged with a language
  (e.g. ` ```js ` or ` ```python `) gets highlight.js colors; the
  code highlight theme follows the light/dark body theme.
- **Mermaid diagrams** — a fenced block tagged with the ` mermaid `
  language renders as a live SVG diagram (flowcharts, sequence, class,
  state, ER, gantt, pie, journey, mindmap, timeline, gitGraph, …). Click
  an SVG in the viewer to open a lightbox; a diagram with a syntax error
  is marked in place with a toast. Rendering is asynchronous, so the raw
  Mermaid source stays in your note. Mermaid 12.3, `securityLevel: strict`.
- **WaveDrom timing diagrams** — a fenced block tagged with the
  ` wavedrom ` language renders as a waveform / timing plot
  (`` ```wavedrom `` + a WaveDrom JSON object). Ideal for digital logic
  and bus timing in a note. WaveDrom's lenient JSON notation (unquoted
  keys, JS object syntax) is accepted; malformed blocks fall back to an
  inline error box with a toast. WaveDrom 3.3.
- **KaTeX math** — a fenced block tagged with the ` math ` (or
  ` katex `) language renders as a typeset equation (`` ```math `` +
  LaTeX). Fast, offline, theme-independent. KaTeX 0.16.
- **Graphviz diagrams** — a fenced block tagged with the ` dot ` (or
  ` graphviz `) language renders as a Graphviz graph (state machines,
  dependency graphs, …). Compiled to WASM, runs offline. Click a graph
  to open it full-size with zoom in/out. Graphviz 2.40.1 / Viz.js 2.1.2.
- **Inline SVG** — a fenced block tagged ` ```svg ` is parsed as SVG and
  rendered in the note. Sanitized (no `<script>`, `<foreignObject>`,
  `on*`, or external refs) and fully self-contained — no image file to
  manage. Simple diagrams and sketches stay editable as source. Click a
  block to open it full-size with zoom, like Mermaid and Graphviz.
- **Live HTML previews** — a fenced block tagged `` html-live `` is
  replaced with a sandboxed iframe that actually runs the markup (CSS /
  SVG animation, inline `` <script> ``, canvas, …). Plain `` ```html ``
  keeps its usual meaning and stays highlighted source. The preview is
  sandboxed with `` allow-scripts `` and **not** `` allow-same-origin ``,
  so it runs but cannot read the app's cookies, DOM, or authenticated
  API. A `` <!-- height: 480 --> `` comment sets a minimum frame height;
  the frame still grows to fit taller content, so the preview never
  scrolls internally and the note keeps the only scrollbar. Edit the
  source from hybrid mode's right-click "Edit source".
- **Copy button** — every fenced code block gets a hover "Copy" that
  copies the raw source (pre-highlight).
- **Wikilinks** — Obsidian-style `[[Target]]` internal note links. The
  target is a path: `[[/notes/b]]` from the notebook root, `[[b]]` or
  `[[./b]]` from the current note's folder, `.md` optional. `../` reaches
  upward; a target that escapes the notebook does not resolve. A trailing
  `#anchor` deep-links to a heading. `[[Target|label]]` sets the link
  text. Unresolvable targets render as plain text (no dead link). Clicking
  a wikilink opens the target in place (SPA, no page reload).

Emoji are not translated into images (there is no emoji shortcode
plugin) — type them as unicode or HTML entities. `breaks` is off, so a
single newline does **not** start a new paragraph: use a blank line.
Markdown is rendered **un-sanitized** (see *Security note*), so HTML
inside a note is emitted as-is.

See [`docs/architecture/markdown.md`](docs/architecture/markdown.md) for the full rendering pipeline
and the exact `html-live` sandbox limits.

## AI assistant

The ✨ pane in the left activity bar is an agentic assistant for working
on your notes. It talks to any OpenAI-compatible
`/v1/chat/completions` endpoint (OpenAI, openai-compatible local
servers such as ollama/LM Studio, OpenRouter, …) through a server-side
SSE relay — your API keys never leave the server.

**Tools.** The assistant has six tools it can call with fenced
`` ```nb-tool `` JSON blocks:

- `list` — enumerate notes (runs automatically, shown as a trace line).
- `read` — fetch a note's content (runs automatically).
- `fetch` — fetch a web page server-side (runs automatically; CORS-safe).
- `search` — search the web (SearXNG first, keyless fallback otherwise; runs
  automatically).
- `patch` — edit an existing note (an Apply/Reject card appears).
- `write` — create a **new** note (an Apply/Reject card appears).

`read`/`list`/`fetch`/`search` execute immediately and their output is fed
back so the model can continue. `patch`/`write` always surface as
reviewable cards with a color-coded diff (dual line numbers + `@@ hunk @@`
header); you Apply or Reject each one. Nothing is written to disk until you
click Apply. Writes are blocked on paths that already exist ("use patch
instead"), and patch anchors are re-verified against the current file at
apply time, so a stale proposal fails closed instead of damaging a note.
Assistant replies are rendered as Markdown (headings, lists, tables,
code fences with syntax highlighting + a Copy button).

**Conversation.** The assistant keeps the full transcript in memory, so
follow-ups retain context; the **Clear** button resets it. Switching
tabs changes the "current file" it references.

**Settings → AI.** Add/name/remove provider profiles (base URL, model,
API key), pick a default, and Test connectivity. The **Custom prompt**
applied to whichever provider is active sits below the provider list, and
the **Web search** field sets the SearXNG instance for the `search` tool
(the preferred provider; a keyless fallback answers when it is unset or
unreachable).
If one or more ACP profiles are configured, Settings → AI lists them in their
own **ACP agents** panel: add a detected agent, edit its model, remove it, or
make it the default. A profile whose agent is not installed is listed but cannot
be picked. The profiles themselves live in `config/ai.json`, and a hand-written
`command` profile is edited there on the server, not here.

### ACP providers (external coding agents)

The assistant can also drive an external **Agent Client Protocol (ACP)**
coding agent already installed on the host — `opencode acp`, Gemini CLI,
Claude Code, Goose, and similar. The backend launches it as a subprocess,
sends your conversation as one flattened prompt, and streams its reply back
into the same chat panel and the same provider picker (labelled
`<name> · <model>`). Each turn also carries a short context line naming the open
note and your global custom prompt. Unlike an OpenAI-compatible profile, the
agent runs its **own** tools: the notebook's six-tool contract is not sent to
it and its Apply/Reject cards are not part of the ACP flow — you see the
agent's streamed text plus a trace line for each tool it starts. ACP turns take
images like any other provider: the newest user turn's images are sent as ACP
image content blocks. Only that turn is sent — an older image is text-only on
the wire, so re-attach it if a later question refers back to it. An agent whose
model cannot see images answers without them, exactly as a text-only
OpenAI-compatible model would.

**Using it.** Start the server, open the **✨** assistant panel, pick a profile in
the provider dropdown, and send a message. The agent runs in the notebook folder;
its reply streams into the bubble and each tool it starts appears as a trace line
above the answer. **Stop** ends the turn and kills the agent process. Nothing runs
until you send — detection and configuration only populate the picker.

**Configure it.** The common case needs no file edit: Settings → AI → ACP
agents adds a detected agent, names the profile, sets its model, and makes it the
default. The profiles are stored in `config/ai.json`'s `acp` list, and that file
is where a `command` profile, or a hand-set `cwd`, `env` or `timeout`, is edited.
A config blob any client can POST must never choose a command to run, so the
browser can name only a **known agent by key**; the server resolves the
executable and argv from its own table:

```json
{
  "servers": [],
  "acp": [
    {
      "name": "opencode",
      "agent": "opencode",
      "model": "ollama/qwen3.8:latest",
      "cwd": "",
      "default": true
    },
    {
      "name": "local-agent",
      "command": "/usr/local/bin/my-agent",
      "args": ["--acp"],
      "env": {"AGENT_API_KEY": "replace-me"}
    }
  ]
}
```

- `name` — picker label; shown as `<name> · <model>`.
- `agent` — key in the server's known-agent table (below); the command line is
  resolved from it.
- `command` / `args` — the escape hatch for an agent the table does not know.
  `command` is argv[0] only, no shell; put a wrapper executable here and the
  agent in `args`.
- `model` — optional agent model id. It is applied after the session is created
  through the agent's own model option; an agent that exposes no model option,
  or rejects the value, ends the turn with an in-band error instead of silently
  running a different model. For `opencode acp`, values look like
  `ollama/qwen3.8:latest`.
- `cwd` — the agent's working directory; empty defaults to the active workspace root.
- `env` — extra environment variables. They are overlaid on the server's full
  environment (the profile wins), so the agent inherits credentials and XDG
  paths the server exports.
- `default` — `true` nominates the profile as the fallback default.
- `timeout` — per-turn wall-clock cap in seconds; defaults to 900.

Several profiles may coexist with each other and with API providers. **Make
default** selects any provider (API or ACP) as the startup pick; it wins over
`default: true` and never edits the profile itself.

Known keys: `opencode`, `claude`, `codex`, `gemini`, `goose`, `cursor`, `qwen`,
`kimi`, `cline`, `openhands`, `auggie`, `copilot`, `kiro`. The command line
lives in the server table, not in the file, so the file (and the browser) can
only name a key. `agent` and `command` are **mutually exclusive**: setting both
drops that profile. An invalid entry is dropped on its own, so a typo does not
disable the other profiles; if the selected agent's executable is not on the
host's `PATH`, that profile is listed but cannot be picked until it is installed.

**Claude Code / Codex setup.** Neither ships an ACP server of its own, so both
need an adapter binary on `PATH` before the key will appear as launchable. The
wrapping CLI must be installed and logged in first (`claude` / `codex`).

1. Install the adapter:

   ```bash
   npm install -g @agentclientprotocol/claude-agent-acp   # Claude Code
   npm install -g @agentclientprotocol/codex-acp           # Codex
   ```

2. Confirm the binary the server detects is on `PATH` — **Settings → AI** shows
   the same result:

   ```bash
   command -v claude-agent-acp    # or: command -v codex-acp
   ```

3. Open **Settings → AI → ACP agents**, pick the adapter in the `Agent`
   select, name the profile, and press **Add agent**. The browser names the key;
   the server resolves the executable and argv from its table, so no command
   path is involved. The stored entry is
   `{ "name": "claude", "agent": "claude", "model": "", "default": false }`.

4. Pick the profile in the ✨ panel and send a message.

Until the adapter is installed, the key resolves to nothing: that profile is
listed but cannot be picked (`Settings → AI` still reports the CLI as present
with its install hint). The adapter runs the underlying CLI
as your user — to confine it, use the `command` escape hatch with the adapter as
argv[0], following the sandbox pattern under **Trust boundary** below.

**Escape hatch.** For an agent the table does not know, give `command` +
`args` instead of `agent` in `config/ai.json`. `command` is **argv[0] only, no
shell**; put a wrapper executable here and the agent in `args`:

```json
{
  "acp": [
    {
      "name": "custom",
      "command": "my-agent-launcher",
      "args": ["acp"],
      "default": false
    }
  ]
}
```

A malformed entry is dropped on its own; when no valid profile remains the
feature is off and the picker shows no ACP entry. Edits take effect on the next
send, with no restart.

**Detection.** The server checks each known agent with a read-only `PATH`
lookup — it resolves names, it never runs anything. `GET /api/ai/config`
reports the result as an `acpAgents` array of `{key, label, available}`, and an
agent whose wrapper CLI is installed but whose ACP adapter binary is not (today
Claude Code and Codex, which need the `claude-agent-acp` / `codex-acp` adapter
packages) also carries `adapterMissing: true` and an install `hint`. Settings →
AI lists the detected agents with their status — installed, ACP adapter
missing (with the install hint), or not installed — and shows each profile's
allowlist key and configured model on its own row.

**Trust boundary.** The ACP agent is a child process that runs **as the
server user, with that user's filesystem access**. The notebook does not
sandbox it: `safe_path` and the approval cards do not apply, and every tool
call is auto-allowed for the turn. Confine it with the `command` wrapper. For
example, run the agent as a transient systemd scope with a read-only system
and only the notebook writable:

```json
{
  "acp": [
    {
      "name": "opencode-sandboxed",
      "command": "systemd-run",
      "args": ["--user", "--scope", "--collect",
               "-p", "ProtectSystem=strict",
               "-p", "ProtectHome=read-only",
               "-p", "ReadWritePaths=/mnt/projects/notebook",
               "opencode", "acp"]
    }
  ]
}
```

Because `command` is argv[0] with no shell, a single string such as
`"systemd-run --scope opencode acp"` silently fails; only the `command` +
`args` form works. The wrapper and its flags are your choice and depend on
the host. The default `./start.sh` binds `0.0.0.0` with auth off, so anyone
who can reach the port can trigger an agent run — set an admin password
and/or bind loopback before adding an ACP profile.

See [`docs/architecture/ai-assistant.md`](docs/architecture/ai-assistant.md) for the tool loop and
review flow.

## Export

The Export modal is reachable from the **Export…** item in the file
tree's right-click menu, the bookmark list's right-click menu, and a
tab's right-click menu — each targets that specific file (which need not
be the active tab). There is no top-bar Export button.

- **PDF** — paginates the note with the vendored Paged.js polyfill in a
  hidden same-origin iframe, then opens the browser's print dialog;
  choose "Save as PDF". A print stylesheet hides the app chrome (topbar,
  sidebars, tabs, outline) and prints only the rendered note, so the PDF
  matches what you see in the viewer — including Mermaid / WaveDrom /
  Graphviz diagrams, KaTeX math, and syntax-highlighted code blocks.
  Printing the top-level page (not the subframe) is what makes Firefox
  actually save a file.
- **HTML** — downloads a self-contained `.html` file with the rendered
  note and embedded styles (the app's markdown rules + the light
  highlight.js theme). Diagrams are baked in as inline SVG, so the file
  opens anywhere with no network.

Options: **Width** (fit / 80% / full), **Colors** (light / dark), **Table
of contents**, and **Scope**:

- **Current file** — the entire selected note.
- **Section** — pick an `h1`–`h3` heading from a dropdown; only that
  section (from the heading up to the next heading of the same or
  higher level) is exported.

Export is purely client-side: the note is re-rendered from the viewer's
content cache through the same pipeline the app uses, so there is no
backend dependency and the output always matches the on-screen
rendering.

## Quick start

```bash
# Run the server (creates/refreshes the per-host venv, installs deps, runs app.py)
./start.sh                       # config/server.json, else 0.0.0.0:5000, debug off
./start.sh --host 127.0.0.1      # bind loopback only
./start.sh --port 8080 --debug   # override the file's port and debug value
./start.sh --debug               # enable Flask auto-reload
./start.sh --help                # all app.py CLI flags
```

Then open <http://127.0.0.1:5000> in your browser. On first launch the
server copies `notebook.template/` into `notebook/` (starter notes:
`Welcome.md`, `README.md`, `Syntax.md`) and creates an empty
`config/config.json`.

To set the port once instead of passing `--port` every launch, write
`config/server.json`:

```json
{"host": "0.0.0.0", "port": 5000, "debug": false}
```

Any key may be omitted. A CLI flag beats the file, and the file beats the
built-in default. A malformed file or an out-of-range value stops startup with
`Cannot start: <path>: <reason>` on stderr and exit code 2.

The venv path is `.venv_<hostname>` so the same checkout is safe to use
on multiple machines without one machine's pip cache stomping the other.
A legacy `data/` folder at the project root is auto-migrated to
`notebook/` on first run.

## Workspaces

The bar above the file tree names the current workspace. It lists the default
workspace (`notebook/`, or whatever `NOTEBOOK_DATA_DIR` points at) and any
folders added under **Settings → Workspaces**. Switching reloads the page, so
a tab always operates on the root it was rendered from. Adding, renaming, or
removing a workspace changes only the list: the folder and its notes stay on
disk.

The registry lives in `config/workspaces.json`. Per-workspace UI state (open
tabs, active file, recent files, pins, bookmarks, pinned folders, sessions)
lives in the server-owned `config/state.json`, keyed by workspace id;
`GET /api/config` still delivers it as `workspaceState.<id>` so a page boots
from one response. Table-view and phone resume state are namespaced in
`localStorage`. A pre-workspace `config.json` is migrated once at server
startup, so clients never carry the migration.

**Security:** adding a workspace lets the server process read and write that
folder as the user running the server. An admin credential is therefore
equivalent to filesystem access as that user. The install folder and the
config folder cannot be registered, and overlapping roots are refused — but
enable authentication whenever the server is bound beyond loopback.

## Requirements

- Python 3.10+ (for `start.sh`'s venv bootstrap; the ACP SDK requires
  `>=3.10,<3.15`)
- Node.js (only for the frontend DOM tests — not needed to run the app)

Python deps are pinned in `requirements.txt`: Flask 3.0, bcrypt 5.0, and
`agent-client-protocol` 0.12.

## Project layout

```
app.py                Flask backend (single file), all routes under /api/*
agent.md              agent guide served at /agent.md (plain Markdown, easy to edit)
start.sh              per-host venv bootstrap + launcher
requirements.txt      Python dependencies
package.json          frontend test + CodeMirror bundling dependencies (not runtime)
notebook.template/    starter notebook (copied into notebook/ on first run)
templates/
  index.html          single page, loads vendored libs + app modules
static/
  js/                 45 app modules sharing window.NB (loaded in dependency order)
  vendor/             marked, highlight.js, CodeMirror, Mermaid, WaveDrom, KaTeX,
                      Viz.js, Turndown, Paged.js (vendored, no CDN)
  css/                style.css, vimnav.css
  sw.js               service worker (cache notebook-v33)
  manifest.json       PWA manifest
  icons/ favicon.svg  PWA icons
notebook/             your notebooks (.md files) — created on first run
config/               created on first run: config.json (UI preferences),
                      state.json (workspace state), auth.json (passwords),
                      ai.json (AI + ACP profiles), workspaces.json
                      (workspace registry). server.json (host/port/debug) is
                      optional and never seeded.
config.template/      copyable examples for the two files a human edits:
                      server.json and ai.json, each documenting its keys
tests/
  test_app.py         stdlib unittest, hits the real Flask app via test client
  dom/test_dom.js     jsdom tests, loads real vendor bundles + app modules
  browser/            Playwright suites in real Chromium/Firefox
  fixtures/           stub ACP agent for the backend tests
  manual/             checks that need a real ACP CLI
docs/                 project documentation (see docs/README.md)
```

`notebook/` and `config/` are deliberately separate folders and can be
redirected at import time via `NOTEBOOK_DATA_DIR` / `NOTEBOOK_CONFIG_DIR`
(the test suite uses this so it never touches your real files).

`static/js/` holds 45 modules, all extending the shared `window.NB`
namespace. The list is documented in
[`docs/architecture/frontend.md`](docs/architecture/frontend.md), which also covers the code-block
renderer registry, persistence, and the service worker.

Two assets are built rather than copied: `static/vendor/codemirror.bundle.js`
is an esbuild IIFE generated offline from `static/vendor/codemirror.entry.js`,
and `static/vendor/visimer.bundle.js` is built from
`static/vendor/visimer.entry.js` by `npm run vendor:visimer`.
See [`docs/operations/build.md`](docs/operations/build.md) for details.

## API

All endpoints return JSON, except `GET /` (HTML), `GET /agent.md`
(Markdown), and `POST /api/ai/chat` (an SSE relay). AI agents and scripts
should read `GET /agent.md` — it serves `agent.md` (this repo's
plain-Markdown agent guide) with the current auth state filled in.

| Method | Path                  | Purpose                                            |
| ------ | --------------------- | -------------------------------------------------- |
| GET    | `/api/auth`           | Auth state (`{enabled, hasAdmin, hasViewer, role}`) |
| POST   | `/api/login`          | Try admin, then viewer password; rate-limited      |
| POST   | `/api/logout`         | End the current session                            |
| POST   | `/api/auth/passwords` | Set/rotate/clear admin + viewer password (admin)   |
| GET    | `/api/auth/tokens`    | List named bearer tokens (admin)                   |
| POST   | `/api/auth/tokens`    | Create a named bearer token, shown once (admin)    |
| DELETE | `/api/auth/tokens/<name>` | Revoke a named token (admin)                   |
| GET    | `/api/config`         | Read the persisted UI config                       |
| POST   | `/api/config`         | Replace the persisted UI config (admin)            |
| GET    | `/api/info`           | Active `data_dir`, `config_dir`, and workspace id  |
| GET    | `/api/workspaces`     | List named workspace roots                         |
| POST   | `/api/workspaces`     | Register a folder as a workspace (admin)           |
| PATCH  | `/api/workspaces/<id>` | Rename a workspace (admin)                        |
| DELETE | `/api/workspaces/<id>` | Remove a workspace from the list (admin)          |
| POST   | `/api/workspaces/active` | Switch this session's workspace                 |
| POST   | `/api/workspace-state` | Merge per-workspace UI state (workspace admin)    |
| GET    | `/api/tree`           | File tree of the active workspace root             |
| GET    | `/api/ls`             | Non-recursive listing of ONE folder (`?path=…`)    |
| GET    | `/api/file`           | Read a file (`?path=…`)                            |
| POST   | `/api/file`           | Save a file (`{path, content}`)                    |
| POST   | `/api/file/append`    | Atomic append (`{path, content[, create]}`)        |
| POST   | `/api/edit`           | All-or-nothing patch batch (`{path, edits}`)       |
| POST   | `/api/create`         | Create file/folder; `upsert: true` = idempotent    |
| POST   | `/api/move`           | Rename / move; `onConflict: error\|skip\|overwrite` |
| POST   | `/api/copy`           | Copy file/folder; same `onConflict` modes          |
| POST   | `/api/delete`         | Delete a file or folder                            |
| GET    | `/api/search`         | Search `.md` files (`?q=…&regex=&file=&glob=&order=…`) |
| GET    | `/api/graph`          | Wikilink / link graph between notes                |
| GET    | `/api/ai/config`      | Masked AI provider config (admin)                  |
| POST   | `/api/ai/config`      | Save AI provider config (admin)                    |
| GET    | `/api/ai/probe`       | Provider reachability check (admin)                |
| POST   | `/api/ai/chat`        | SSE relay to the selected provider (admin)         |
| POST   | `/api/ai/fetch`       | Server-side URL fetch for the fetch tool (admin)   |
| POST   | `/api/ai/search`      | Web search for the search tool (admin)             |
| GET    | `/agent.md`           | Agent API guide, auth state substituted            |

All file routes resolve the user-supplied relative path through
`safe_path()` against the active workspace root, which rejects absolute input
and `..` traversal. Clients select the root with the `X-Notebook-Workspace`
header. Writes use atomic temp-file + `os.replace`. Search is a line-by-line
scan (literal by
default, `regex=1` for Python regex per line) with default caps
`MAX_TOTAL_MATCHES=200` and `MAX_MATCHES_PER_FILE=20`, raisable per
request via `limit=`/`perFile=` up to hard ceilings (2000/200); matches
return a snippet with the hit wrapped in `<<…>>` so the client can
re-highlight without parsing HTML. `POST /api/file/append` writes with a
single O_APPEND syscall (concurrent appends never clobber each other), and
`POST /api/edit` applies an ordered op batch in memory and writes once — a
failed op rejects the whole batch untouched.

The full reference, with every parameter and status code, is in
[`docs/contracts/http-api.md`](docs/contracts/http-api.md).

## Optional: password protection

By default the server is open. To put a password gate in front of the
API, open the Settings modal (⚙ button in the activity bar) →
**Security** → Passwords:

- **Admin password** (required to enable auth): set this first. Once set,
  **all reads and writes require a login**, whether or not a viewer
  password is also set.
- **Viewer password** (optional): a second, read-only login identity. It
  lets someone sign in to read without holding the admin password.

Passwords are sent over the wire as plain text, hashed server-side with
bcrypt (cost 12), and never stored in plaintext. A failed-login rate
limiter trips 429 after 5 wrong attempts in 60s per client IP. The
**Logout** button in the top bar (visible only when auth is on and the
user is signed in) ends the current session.

To turn auth back off, clear the admin password in the same Passwords
section (enter the current admin password, submit an empty new one); this
also clears the viewer password and all API tokens. Deleting
`config/auth.json` and restarting removes the auth layer entirely.

Named **API tokens** (same Security tab) let agents and scripts skip the
login dance. Issue one, copy the full `nbtk_…` string (shown once), and
send it as `Authorization: Bearer nbtk_…`. A presented-but-invalid token
fails hard with 401 and shares the login rate limiter.

### Recovery: hand-writing `config/auth.json`

If you'd rather not use the UI (headless setup, scripted deploys, or a
full reset), write the file directly:

```bash
# 1. Hash your admin password
HASH_ADMIN=$(python -c "import bcrypt; print(bcrypt.hashpw(b'YOUR_ADMIN_PW', bcrypt.gensalt(12)).decode())")
# 2. (optional) hash a viewer password; omit the key to keep it unset
HASH_VIEWER=$(python -c "import bcrypt; print(bcrypt.hashpw(b'YOUR_VIEWER_PW', bcrypt.gensalt(12)).decode())")
# 3. write the file (the server generates the session-signing secret on first start)
python -c "
import json
open('config/auth.json', 'w').write(json.dumps({
    'admin_password_hash': '$HASH_ADMIN',
    'viewer_password_hash': '$HASH_VIEWER',
}, indent=2))
"
# 4. restart the server -- the login modal will appear on next page load
```

See [`docs/contracts/configuration.md`](docs/contracts/configuration.md) for the full auth
model.

## Tests

```bash
# Backend (stdlib unittest, uses Flask's test client)
.venv_$(hostname)/bin/python -m unittest discover -s tests -v

# Single test class / method
.venv_$(hostname)/bin/python -m unittest tests.test_app.TestSearch.test_case_insensitive_finds_all -v

# Frontend (jsdom — loads real vendor bundles + all app modules,
# stubs fetch, drives the app via real DOM events)
npm install && npm test
node tests/dom/test_dom.js        # equivalent if jsdom already resolvable

# Real browser (auto-detects Chromium; one suite or all of them)
node tests/browser/test_core_ui_browser.js
node tests/browser/run_all.js
npm run test:browser:hybrid      # hybrid suite + the 159-row caret matrix
```

The backend tests redirect `notebook/` and `config/` to a temp dir
before importing `app`, so your real notebooks are never touched. The
auth test classes reset the in-memory failure tracker between tests so
the rate limiter doesn't leak. The frontend harness loads the real
vendor bundles and all 45 app modules into jsdom and covers 120 sections,
including auth, the AI tool loop, hybrid editing, and export. The
`tests/browser/` suites drive the same app in real Chromium; the audit
results are in [`docs/testing/browser-audit.md`](docs/testing/browser-audit.md).

## Security note

Markdown is rendered **un-sanitized** because the notebooks are your
own files in `notebook/`. If you ever load untrusted content (pastes
from elsewhere, shared files), sanitize before `innerHTML` in `viewer.js`
the way the AI panel already does with the vendored DOMPurify 3.4.12
(`static/vendor/purify.min.js`). The `html-live` renderer is the one
exception: it runs inside a sandboxed iframe with `allow-scripts` and
without `allow-same-origin`, so it cannot reach the app's cookies, DOM,
or API.
