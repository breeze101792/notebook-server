# Syntax

A live demo of every feature the notebook supports. Open this file in
the app and you'll see each section render the way it's meant to —
code blocks with one-click **Copy** buttons, Mermaid diagrams, WaveDrom
timing plots, KaTeX math, Graphviz graphs, inline SVG, live HTML
previews, syntax highlighting, the heading outline, the search field,
the sidebar's
**Bookmarks** section, and so on. The "how to use" notes under each
section tell you where to click to exercise the feature.

## Supported syntax at a glance

| Group | Syntax |
| --- | --- |
| Standard GFM | headings, paragraphs, lists, blockquotes, tables, task lists (`- [ ]` / `- [x]`), emphasis, strikethrough, links, autolinks, inline code, fenced/indented code, raw HTML, horizontal rules |
| Wikilinks | `[[Target]]`, `[[Target\|label]]`, `[[Target#Heading]]` |
| Todo markers | inline `{{TODO: text}}` / `{{DONE: text}}` |
| List categories | `- **-- Title --**` as a bullet-list section heading |
| Special fences | ````mermaid````, ````wavedrom````, ````math```` / ````katex````, ````dot```` / ````graphviz````, ````svg````, ````html-live```` |

Standard Markdown is rendered by marked in GFM mode. Everything below is demonstrated live.

---

## Markdown basics

Headings (`# H1`, `## H2`, …) appear in the right-side **Outline**;
click any heading to jump to it. Headings are also scroll-spy targets
(the outline item highlights as you scroll past the corresponding
section).

Raw HTML such as `<kbd>Ctrl</kbd>` or `<mark>highlighted</mark>` and
autolinks such as <https://example.com> are allowed too; authored HTML blocks
round-trip in hybrid mode.

> Use a `> blockquote` for callouts. This is just regular Markdown
> but it gets a different look in our theme so it stands out from
> the surrounding prose.

Ordered and unordered lists work, as do nested ones. Tables are
supported too:

| Feature             | Where to look                 |
|---------------------|-------------------------------|
| Heading outline     | Right panel                   |
| File tree           | Left panel                    |
| Bookmarks           | Left panel, above the tree    |
| Search              | Press `/` from anywhere       |
| Settings            | ⚙ button, top bar             |

Inline code like `marked.parse(src)` and **bold**, *italic*, and
~~strikethrough~~ are all standard GFM. Links: [README](README.md).

Horizontal rule (the line above this section):

---

## Task lists

GFM task lists render as checkboxes in a note. They are local list items; for
cross-note todos use the inline **Todo markers** below. In preview the boxes are
read-only; in hybrid (WYSIWYG) edit mode they can be clicked, and Enter on a
task item starts the next task item.

```markdown
- [ ] replace the crystal
- [x] reflow the solder paste
```

Rendered live:

- [ ] replace the crystal
- [x] reflow the solder paste

---

## Code blocks with syntax highlighting + Copy button

Every code block in this notebook (except inside Mermaid sections) has
a small **Copy** button that appears when you hover the top-right
corner. One click copies the raw source — not the post-highlight
markup — to your clipboard. A short "Copied!" toast confirms the
action.

### Python

```python
def fib(n):
    if n < 2:
        return n
    return fib(n - 1) + fib(n - 2)

# Quick check
for i in range(8):
    print(i, fib(i))
```

### JavaScript

```javascript
// Mermaid is exposed on window.mermaid once the vendored bundle
// has loaded (defer). The integration waits for it before rendering.
async function renderMermaidBlocks(container) {
  const blocks = container.querySelectorAll('pre > code.language-mermaid');
  for (const code of blocks) {
    await window.mermaid.render(idCounter++, code.textContent);
  }
}
```

### Shell

```bash
./start.sh                       # 0.0.0.0:5000, debug off
./start.sh --host 127.0.0.1      # bind loopback only
./start.sh --port 8080 --debug
```

### Diff

```diff
- ## old heading
+ ## new heading
  unchanged line
- removed
+ added
```

> **Tip:** the **Copy** button copies the *source* above — paste it
> into a fresh code block and it round-trips byte-for-byte, no
> `<span class="hljs-…">` soup.

---

## Mermaid diagrams

Diagrams render as inline SVG. They follow the body theme — flip the
theme (⚙ → Appearance) and the next render re-initializes Mermaid so
diagrams use the new palette.

### Flowchart

```mermaid
graph TD
  A[Open a .md file] --> B{has ```mermaid block?}
  B -- yes --> C[Render as SVG]
  B -- no --> D[Render normally]
  C --> E[hover to see Copy button]
  D --> E
  E --> F((happy user))
```

### Sequence

```mermaid
sequenceDiagram
  participant U as User
  participant N as Notebook
  participant M as Mermaid
  U->>N: open Syntax.md
  N->>N: marked.parse(src)
  N->>M: render(id, source)
  M-->>N: { svg }
  N-->>U: diagram on screen
```

### Pie

```mermaid
pie title Where the bytes go
  "Vendored JS" : 62
  "App code" : 21
  "Stylesheet" : 11
  "Tests" : 6
```

### State

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Editing: open file
  Editing --> Saved: save
  Saved --> Editing: edit
  Saved --> [*]: close
```

### Class

```mermaid
classDiagram
  class Note {
    +String path
    +open()
    +save()
  }
  class Renderer {
    +render(md)
  }
  Note --> Renderer : uses
```

### Entity relationship

```mermaid
erDiagram
  NOTE ||--o{ TAG : has
  NOTE {
    string path PK
    string title
  }
  TAG {
    string name PK
  }
```

### Gantt (project schedule)

```mermaid
gantt
  title Notebook release plan
  dateFormat YYYY-MM-DD
  section Build
  Example menus      :done,    a1, 2026-10-01, 3d
  Syntax note        :active,  a2, after a1, 2d
  section Test
  DOM suite          :         a3, after a2, 2d
```

### Timeline

```mermaid
timeline
  title Notebook history
  2024 : Prototype
  2025 : Mobile shell
  2026 : Visual Mermaid editor
```

---

## WaveDrom timing diagrams

Blocks tagged `wavedrom` render as timing / waveform plots — handy for
digital logic, bus transactions, or SPI/I[2]C captures in your notes.
The JSON source uses WaveDrom's notation: unquoted keys are fine, and
each signal maps a `wave` string (letters like `p` = rising edge,
`` ` `` = toggle, `x` = unknown, digits = bus values, `.` = continue).

### Simple clock + data

```wavedrom
{ signal: [
  { name: "clk",  wave: "p.....|.|." },
  { name: "dout", wave: "x.345x|=.x" },
  { name: "cs_n", wave: "0.111..|1.0" }
] }
```

### Bus with a phase label

```wavedrom
{ signal: [
  [ "clk" ],
  { name: "addr", wave: "x.=.=.=.|=.=.", data: ["A0", "A1", "A2", "A3"] },
  { name: "data", wave: "x.=.=.=.|=.=.", data: ["D0", "D1", "D2", "D3"] },
  [ "phase" ],
  { name: "WE",  wave: "1.0..1.|0..", phase: [5, 6] }
] }
```

Waveforms are self-contained SVGs — they don't flip with the theme the
way Mermaid does, and the color/style comes from the block. A block with
malformed JSON falls back to an inline error box (plus a toast) so the
source stays visible to correct it.

> **Tip:** the rendered waveform's `<svg>` lives in a
> `.wavedrom-container`, the same card style as Mermaid, so both diagram
> types read as one family in a note.

---

## KaTeX math

Blocks tagged `math` (or `katex`) render as typeset equations — handy
for DSP, control theory, and signal notes. KaTeX is fast and works
offline; the math is black-on-transparent so it reads on both light and
dark themes.

### Inline-style block

```math
E = mc^2
```

### A transfer function

```math
H(s) = \frac{\omega_n^2}{s^2 + 2\zeta\omega_n s + \omega_n^2}
```

### A matrix

```math
\begin{bmatrix}
1 & 0 & 0 \\
0 & \cos\theta & -\sin\theta \\
0 & \sin\theta & \cos\theta
\end{bmatrix}
```

A malformed expression renders the raw source in red (KaTeX's
`throwOnError:false`) so you see exactly what to correct — no toast needed.

---

## Graphviz diagrams

Blocks tagged `dot` (or `graphviz`) render as Graphviz graphs —
state machines, dependency graphs, and call graphs. Graphviz is compiled
to WASM and runs entirely in the browser, offline. Click a rendered
graph to open it full-size with zoom in/out (like Mermaid and WaveDrom).

### State machine

```dot
digraph fsm {
  rankdir=LR;
  node [shape=circle];
  IDLE -> RUNNING [label="start"];
  RUNNING -> IDLE [label="stop"];
  RUNNING -> FAULT [label="error"];
  FAULT -> IDLE [label="reset"];
}
```

### Dependency graph

```dot
digraph deps {
  rankdir=LR;
  "app.c" -> "hal.c";
  "app.c" -> "rtos.c";
  "hal.c" -> "regs.h";
  "rtos.c" -> "sched.h";
}
```

A block with a Graphviz syntax error falls back to an inline error box
(plus a toast) so the source stays visible to correct it.

---

## Inline SVG

A block tagged `svg` is parsed as SVG and rendered inline in the note —
no image file to copy, move, or lose. The source stays in the note, so
it survives Save, export, and the hybrid **Edit source** flow. Use
`currentColor` to follow the theme.

The block is sanitized: `<script>`, `<foreignObject>`, `on*` attributes,
and external `href` / `xlink:href` are removed. Fragment references
(`url(#id)`) and inline `data:` URIs work; external files do not. For a
handful of shapes this is simpler than a Mermaid or Graphviz block, and
it is fully self-contained. Click a rendered block to open it full-size
with zoom.

### A block diagram

```svg
<svg viewBox="0 0 420 120" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5"
      markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor"/>
    </marker>
  </defs>
  <style>
    .box  { fill: none; stroke: currentColor; stroke-width: 1.5; }
    .lbl  { fill: currentColor; font: 13px system-ui, sans-serif;
            text-anchor: middle; }
    .wire { stroke: currentColor; stroke-width: 1.5; fill: none;
            marker-end: url(#arrow); }
  </style>
  <rect class="box" x="10" y="35" width="100" height="50" rx="6"/>
  <text class="lbl" x="60" y="65">sensor</text>
  <rect class="box" x="160" y="35" width="100" height="50" rx="6"/>
  <text class="lbl" x="210" y="65">ADC</text>
  <rect class="box" x="310" y="35" width="100" height="50" rx="6"/>
  <text class="lbl" x="360" y="65">firmware</text>
  <line class="wire" x1="110" y1="60" x2="155" y2="60"/>
  <line class="wire" x1="260" y1="60" x2="305" y2="60"/>
</svg>
```

### A quick sketch

```svg
<svg viewBox="0 0 320 90" xmlns="http://www.w3.org/2000/svg">
  <polyline points="10,70 60,70 60,20 140,20 140,70 220,70 220,35 310,35"
    fill="none" stroke="currentColor" stroke-width="2"/>
  <circle cx="60" cy="20" r="4" fill="currentColor"/>
  <circle cx="140" cy="70" r="4" fill="currentColor"/>
  <circle cx="220" cy="35" r="4" fill="currentColor"/>
  <text x="10" y="86" fill="currentColor"
    font-family="system-ui, sans-serif" font-size="11">t →</text>
</svg>
```

A malformed block (not well-formed XML) falls back to an inline error
box with the source, so you can correct it in place.

---

## Live HTML previews

A block tagged `html-live` is loaded into a sandboxed iframe and
**runs** — CSS transitions and keyframes, SVG animation, inline
`<script>`, and `<canvas>` all work. Plain `html` keeps its usual
meaning and is shown as highlighted source, so your snippets stay
copyable.

The preview is sandboxed with `allow-scripts` and **not**
`allow-same-origin`. It gets an opaque origin: the demo can animate and
run its own JS, but it cannot read the notebook app's cookies or DOM, or
call its authenticated API. That is safe enough to keep in a shared
notebook, but it is still code you pasted — read a demo before you trust
it with anything.

### CSS animation (an animated LED chaser)

Pure CSS keyframes — no script needed. Each LED animation is offset by
its `animation-delay`, so the lit LED walks down the row like a running
indicator.

```html-live
<style>
  .leds { display: flex; gap: 10px; padding: 16px; }
  .led {
    width: 22px; height: 22px; border-radius: 50%;
    background: #2a1a1a; box-shadow: inset 0 0 4px #000;
    animation: chase 1.4s linear infinite;
  }
  @keyframes chase {
    0%, 100% { background: #2a1a1a; box-shadow: inset 0 0 4px #000; }
    15%      { background: #ff5b4a; box-shadow: 0 0 16px 3px #ff5b4a; }
  }
</style>
<div class="leds">
  <div class="led" style="animation-delay: 0s"></div>
  <div class="led" style="animation-delay: .14s"></div>
  <div class="led" style="animation-delay: .28s"></div>
  <div class="led" style="animation-delay: .42s"></div>
  <div class="led" style="animation-delay: .56s"></div>
  <div class="led" style="animation-delay: .70s"></div>
  <div class="led" style="animation-delay: .84s"></div>
  <div class="led" style="animation-delay: .98s"></div>
</div>
```

### SVG animation (a rotating gyroscope)

SVG `<animateTransform>` and `<animate>` run without JavaScript. This
spins the outer ring while a gradient sweeps around the inner one.

```html-live
<!-- height: 200 -->
<svg viewBox="0 0 120 120" width="160" height="160">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#4da3ff"/>
      <stop offset="1" stop-color="#7cf6c0"/>
    </linearGradient>
  </defs>
  <g transform="translate(60 60)">
    <circle r="46" fill="none" stroke="url(#g)" stroke-width="3">
      <animateTransform attributeName="transform" type="rotate"
        from="0" to="360" dur="4s" repeatCount="indefinite"/>
    </circle>
    <circle r="30" fill="none" stroke="url(#g)" stroke-width="3">
      <animateTransform attributeName="transform" type="rotate"
        from="360" to="0" dur="2.5s" repeatCount="indefinite"/>
    </circle>
    <circle r="12" fill="#4da3ff">
      <animate attributeName="r" values="10;14;10" dur="1.6s"
        repeatCount="indefinite"/>
    </circle>
  </g>
</svg>
```

### Canvas + JavaScript (a live oscilloscope)

A `<script>` inside the preview runs normally. This one draws a moving
sine trace with a grid — the browser's `requestAnimationFrame` drives it.

```html-live
<!-- height: 240 -->
<canvas id="scope" width="560" height="200"></canvas>
<script>
  const c = document.getElementById('scope');
  const g = c.getContext('2d');
  let t = 0;
  function frame() {
    const { width: W, height: H } = c;
    g.fillStyle = '#0b1220'; g.fillRect(0, 0, W, H);
    // grid
    g.strokeStyle = 'rgba(120,180,255,.18)'; g.lineWidth = 1;
    for (let x = 0; x <= W; x += 40) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
    for (let y = 0; y <= H; y += 40) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
    // trace
    g.strokeStyle = '#57e38a'; g.lineWidth = 2; g.beginPath();
    for (let x = 0; x <= W; x += 2) {
      const y = H / 2 + Math.sin((x + t) / 40) * Math.sin((x + t) / 9) * 55;
      x ? g.lineTo(x, y) : g.moveTo(x, y);
    }
    g.stroke();
    t += 3;
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
</script>
```

### Sizing the frame

Put a `height:` hint in a comment on the first line to set a minimum
height (the canvas example above uses `<!-- height: 220 -->`). Without a
hint the frame defaults to a modest height and is **resizable** — drag
its bottom edge to enlarge it. The frame always grows to fit its
content, so it never scrolls internally. To see or edit the source of a
live block, right-click it in hybrid edit mode and choose **Edit HTML
preview source**.

```html-live
<!-- height: 120 -->
<div style="font-size:2rem">👋 interactive demo</div>
```

---

## Wikilinks (internal note links)

Obsidian-style `[[Target]]` links jump to another note in the notebook,
in place (no page reload). The target is a path: a leading `/` means the
notebook root (`[[/folder/note]]`), anything else is relative to the
current note's folder (`[[note]]`, `[[./note]]`, `[[../other/note]]`), and
the `.md` extension is optional. A trailing `#anchor` deep-links to a
heading. `[[Target|label]]` sets the link text.

```markdown
See [[README]] for the overview, or jump straight to [[README#core-rules]].
From a note in a subfolder, [[/README]] reaches the same file from the root.
```

A target that names no note renders as plain text (no dead link).
Clicking a wikilink opens the target in the current tab; the **Back**
button returns you to where you were.

---

## Todo markers (inline)

Write a todo inline in any sentence with `{{TODO: text}}`; mark it done with
`{{DONE: text}}`. It renders as an inline mark with a checkbox-style box, and a
done mark is struck through. The **Todos** side-panel view (task icon) collects
every marker across the notebook, grouped by note.

```markdown
Tomorrow I'll go to the factory because I {{TODO: hand over test units to Sam}}.
The meeting room is {{DONE: book the room}} already.
```

Rules for the syntax:

- One line per marker; the text cannot contain a raw `|` or a newline. Escape a
  backslash, a closing brace or a pipe as `\\`, `\}` or `\|`.
- The keyword is case-insensitive when read; marking done rewrites only the
  keyword (`TODO` ↔ `DONE`), so the text stays the same.
- Markers inside inline code, fenced/indented code, HTML blocks/comments and
  HTML tags are ignored.
- The two markers in the example above appear as rows in the **Todos** view.
  Tick a row to toggle `TODO`/`DONE`; click its text to open this note at the
  marker.
- In hybrid mode the edit bar's **TODO** button (or right-click
  **Inline ▸ Todo** / **Remove todo**) wraps a selection or inserts an empty
  mark. Click the left half of the box to put the caret before the mark, the
  right half to put it after the box; `Left`/`Right` and `Home`/`End` reach the
  same positions. Enter inside or beside a mark ends the mark at the caret.
  Deleting the box (Backspace right after it, Delete right before it, or
  selecting and deleting it) removes the todo syntax and leaves the text plain.

---

## List categories (section headings inside a bullet list)

A bullet-list item whose entire content is one bold `**-- Title --**` run is a
category: it renders as a section heading band (no bullet, no checkbox) and the
following sibling bullet items belong to it. Only bullet lists do this; ordered
lists and ordinary bold text are unchanged. The legacy checkbox form
`- [ ] **-- Title --**` is accepted for older notes and saves back as
`- **-- Title --**`.

```markdown
- **-- Bug --**
- ADC timeout at 10 kHz
- DMA callback runs twice
- **-- Done --**
- [x] Clock tree verified
```

Rendered live (the two bold titles become section bands):

- **-- Bug --**
- ADC timeout at 10 kHz
- DMA callback runs twice
- **-- Done --**
- [x] Clock tree verified

In hybrid mode the category title is editable text; the list editor shows
category rows as section headings. No colour or metadata is stored.

---

## File tree + context menu (left panel)

**How to use:**
- **Click** a file to open it in a new tab.
- **Right-click** a file or folder for the context menu: Open, New
  file here, New folder here, Rename / Move, Copy, Delete.
- **Right-click the empty area** below the tree to create a file or
  folder at the root.
- **Drag a file** into a folder to move it.

The tree is also collapsible: click the `▾` next to a folder to fold
its children.

---

## Bookmarks (left panel, above the tree)

The **Bookmarks** section sits above the file tree. Pin any markdown
file you want quick access to.

**How to use:**
- **Right-click** any file in the tree → **Add bookmark** (or
  **Remove bookmark** to unpin).
- **Hover** a tree row and click the small ★ on the right side.
- Click the **★ +** in the Bookmarks header to bookmark the
  currently-open file.
- **Drag a bookmark** to reorder it within the list.
- **Right-click a bookmark row** for Open / Rename / Move / Copy /
  Delete / Remove bookmark.

Bookmarks persist in `config/config.json` (`bookmarks: [...]`) and
survive a reload. If you delete a bookmarked file, the entry is
silently pruned on the next tree refresh.

---

## Multi-tab editor

Every opened file lives in its own tab along the top. The currently
active tab is highlighted.

**How to use:**
- **Click** a tab to switch to it.
- **Click the ×** to close (asks for confirmation if you have
  unsaved changes).
- **Click and drag** a tab to reorder.
- **Right-click** a tab for Pin / Unpin / Close / Close others /
  Close all.
- **Ctrl/Cmd + click** a tab to pin it (pinned tabs don't close when
  you "close others").

The editor (CodeMirror 6) sits behind the viewer; click **Edit** in
the top bar (or press **Ctrl/Cmd + E**) to switch into edit mode.
Edits are debounced ~150ms and the right pane previews them live.

---

## In-page search

Press **`/`** from anywhere to open the search panel at the top.
Search runs across all `.md` files in the notebook.

**How to use:**
- Type a query; matches stream in as you type, with the file name
  and a one-line snippet (the match wrapped in `<<…>>` on the
  server, re-rendered as `<mark>` on the client).
- `j` / `k` or arrow keys to move between hits.
- `Enter` on a hit to jump to that file and line; the file opens in
  a new tab if it isn't already open.
- `Esc` to close.

---

## VIM mode (optional)

Settings (⚙) → **Keyboard** → **VIM mode** turns on vim-style
keybindings across the whole app:

- The **sidebar**, **editor**, and **outline** act as three vim
  "windows" — `Ctrl+W` to cycle, `H`/`J`/`K`/`L` to jump to one.
- Inside the editor, full VIM (normal/insert, motions, text
  objects, `:w` to save, `:q` to exit, `:wq` to save and exit).
- Press `?` from the shell (sidebar or outline) for the full keymap.

You can also paste a custom **VIM initial script** (vimrc) in the
same Settings pane — see the file `VIMRC.md` (if present) for the
supported subset of vimscript. The example below is a stub that
remaps `H` to "go to start of line" and `L` to "go to end of line"
in normal mode:

```vim
" VIM initial script (Settings -> Keyboard -> VIM initial script)
nmap H 0
nmap L $
imap jj <Esc>
```

If you save that in the Settings pane, your `H` / `L` keys in normal
mode jump to start / end of line, and `jj` in insert mode exits to
normal mode.

---

## Theme + font size + wallpaper

Settings (⚙) → **Appearance**:

- **Theme**: Auto / Dark / Light. The body and the code-block
  highlight theme follow.
- **Font size**: Small / Medium / Large / X-Large. Scales the
  whole app.
- **Wallpaper**: Off / Dots / Grid / Lines / Bricks. Each wallpaper
  has its own color and intensity slider. Choose Scroll (the
  wallpaper moves with the content) or Fixed (it stays put).

---

## Deep links

The URL is the state. You can bookmark or share a link that opens
the app at a specific file and heading:

```
http://127.0.0.1:5000/?file=Syntax.md&heading=Code-blocks
```

`file=` opens that file; `heading=` scrolls to the heading whose
slug matches. The browser **Back** button steps through your
navigation history inside the app (file opens, heading jumps).

---

## Settings modal

Click **⚙** in the top bar to open the modal. Tabs on the left:

- **General**: file-watching status (live / polling / off), VIM
  mode toggle, VIM initial script.
- **Appearance**: theme, font size, wallpaper + color + intensity +
  scroll.
- **Shortcuts**: every configurable app action with its current
  binding. Click a binding to capture a new one; **Reset all to
  defaults** at the bottom.
- **Security** (only when auth is enabled): change the admin /
  viewer passwords.
- **About**: data directory + config directory paths.

The modal remembers its own width + height (Settings → "Settings
modal width / height") so you can size it to your monitor.

---

## Optional: password gate

Not on by default. Enable it from the same **Security** tab once
you've set an admin password. After that:

- **Admin password** (required to enable auth): writes are gated
  (saving, editing, deleting, creating, renaming, moving, copying).
- **Viewer password** (optional): reads are also gated.

Wrong-password rate-limiter trips 429 after 5 failed attempts in 60s
per client IP. The **Logout** button (top bar) ends the current
session; sign in again to keep working.

---

## What's NOT supported yet

A few things you might expect from a heavier Markdown editor that
this app deliberately does not do:

- **Mermaid `:click` callbacks** — diagrams are static SVGs. The
  lib's `securityLevel: "strict"` disables click events for safety.
- **Real-time multi-user editing** — single-user by design. Open
  the same file in two tabs and the second tab's edits will
  overwrite the first on save.
- **A general-purpose vimscript engine** — only the small mapping
  subset listed in the VIM initial script pane. `:command Foo`
  definitions aren't supported (the browser has nowhere to dispatch
  the command to).
- **PDF / image paste** — image embeds via `![](path)` work if the
  path resolves to a file the server can serve; pasting from the
  clipboard does not auto-upload.
- **Inline math** — `$...$` is plain text; only fenced ```` ```math ```` /
  ```` ```katex ```` blocks render.
- **Footnotes, definition lists, superscript/subscript, `==highlight==`, callout
  blocks and YAML front matter** — not parsed; they show as plain text.
- **Wikilink embeds** (`![[note]]`) — only plain wikilinks and Markdown image
  links work.

That's the whole surface. If something here doesn't work the way
this file says it does, that's a bug — open an issue.
