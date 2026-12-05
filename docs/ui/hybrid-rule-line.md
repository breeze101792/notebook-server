# Horizontal rule as a character — hybrid mode

Status: **Current spec — shipped.** Owner: `design`. The mockup is
[`hybrid-rule-line-mockup.html`](hybrid-rule-line-mockup.html) — an interactive
explainer: toggle *Today: jumps* against *Rule as a character*, click the rule,
type, press Enter, delete it.

Normative source. This document owns the rule's **caret line and interaction** on
the hybrid surface. It reads [`foundations.md`](foundations.md) for every token
and [`guidelines.md`](guidelines.md) for the document and mockup rules. It reads
[`reader.md`](reader.md) for the prose page and
[`hybrid-mode.md`](hybrid-mode.md) for the editing surface. The write-back
contract is [`../architecture/hybrid-editing.md`](../architecture/hybrid-editing.md)
§4.11; this document never restates the serializer, and the serializer is not
allowed to see the chrome this document adds.

Prerequisite: none. The change is hybrid-only chrome; no markdown, wire or source
format changes.

---

## 1. The problem

A horizontal rule is a void `<hr>`: it has a painted border and no content. No
engine can put a text caret on it, so each engine invents a position: Firefox
parks a click on the `<hr>` element itself and paints it at the rule's line;
Chromium parks a root offset and paints it on the next block's first line. The
app then moves the caret on mouseup to a neighbour, which is what the user sees
as "the caret jumps when I release".

The handlers already treat the rule as one character — one Delete/Backspace
removes it, typing opens a line on the clicked side, selection can span it
(`ruleForDeleteKey`, `ruleUnderCaret`, `openLineAtCaretRule`). Only the DOM has no
line for the caret. This proposal gives it one, without teaching the file format
anything new.

## 2. The model

**Atomic character. No source editing.** The rule stays a rule: a line, never
the literal `* * *` on screen. The caret can sit before or after it (`|---` /
`---|`); it cannot sit inside a marker.

In hybrid mode only, every **top-level** `<hr>` is wrapped:

```
<div class="nb-rule" data-hybrid-rule="1">   chrome wrapper, one per rule
  <hr>                                        content: the rule itself
                                              (hidden by the wrapper's CSS)
  <span class="nb-rule-start" data-hybrid-rule-start="1">&#8203;</span>
                                              chrome: the |--- caret host
  <span class="nb-rule-fill" data-hybrid-rule-fill="1">&#8203;</span>
                                              chrome: the selectable line box
  <span class="nb-rule-end" data-hybrid-rule-end="1">&#8203;</span>
                                              chrome: the ---| caret host
</div>
```

The fill is the rule's line box: a full-width inline-block in the flow holding
one zero-width space. Each end is its own zero-width text node. It has to be:
a caret parked on a wrapper offset beside a full-width inline-block has no
layout box in Chromium and paints nothing, so the ends would be DOM positions
the user never sees. With the two text hosts the caret has exactly two
positions, `|---` and `---|`, and both paint on the rule's line. The native
mousedown, the native arrow navigation and the caret paint all see the line;
the wrapper's `.75em` margins collapse with the neighbouring paragraphs, so
the rule keeps the shipped 1.5em gap above and below and adds no empty line.
The fill's zero-width space makes a drag along the line selectable; all three
zero-width spaces are stripped from the key and the saved bytes. The mockup
draws the caret to show the ends.

| Part | Role | Serializer | Change hash |
|---|---|---|---|
| `.nb-rule` wrapper | Layout box; replaces the hr's margin box; carries the click band, the visible line and the highlight | Unwrapped (`CHROME_UNWRAP`) — the clone and the key see the bare `<hr>` | Ignored; the key is the inner `<hr>` |
| `<hr>` | The rule's identity; hidden by the wrapper's CSS; the only node the serializer and the token alignment see | The usual `<hr>` rule, `* * *` | Key source |
| `.nb-rule-start` | The `\|---` caret host; one zero-width space | Removed (`CHROME_REMOVE`); the ZWS is stripped | Ignored |
| `.nb-rule-fill` | The in-flow line box; its zero-width space keeps a drag along the line selectable | Removed (`CHROME_REMOVE`); the ZWS is stripped | Ignored |
| `.nb-rule-end` | The `---\|` caret host; one zero-width space | Removed (`CHROME_REMOVE`); the ZWS is stripped | Ignored |
| `data-hybrid-*` | Chrome markers | Stripped | Ignored |

The visible line is the wrapper's `::before` at the middle of the line box: a
`1px` `--border` rule. The box is `1.5em` tall (one text line) plus `0.75em`
padding top and bottom, so the visible line keeps today's position and the
block's total rhythm stays `3em + 1px` (today: `1.5em` + `1px` + `1.5em`).
The wrapper's box is the click band. The rule is one character with two caret
positions on its line: the line's start (`|---`, **before**) and the line's
end (`---|`, **after**). A click on the left half maps to `|---`, a click on the
right half to `---|`; the caret paints at that end and stays after mouseup.

## 3. Interaction

| Gesture | Result |
|---|---|
| Hover the band | Nothing moves; the band is not painted. The cursor is the text cursor. |
| Click the left half | Caret at the line's start (`\|---`); side = before. It stays after mouseup. |
| Click the right half | Caret at the line's end (`---\|`); side = after. It stays after mouseup. |
| Type a printable key | Opens a line on the stored side and types there; the rule is unchanged. `# ` on an empty line still makes a heading (existing live rule). |
| Enter / Shift+Enter | Opens a line on the stored side (existing `openLineAtCaretRule`); the rule is unchanged. |
| Delete at the before caret | Removes the rule (`\|---`). |
| Backspace at the after caret | Removes the rule (`---\|`). |
| Backspace at the before caret | Ordinary previous-block edit; the rule stays. |
| Delete at the after caret | Ordinary next-block edit; the rule stays. |
| Delete at the end of the block above, Backspace at the start of the block below | Moves the caret onto the rule's nearer end (`\|---` / `---\|`); the rule stays. The next press on the line removes it. |
| Backspace on an empty opened line | Removes the line; the rule stays and the caret returns to its own end (`---|`). |
| Delete/Backspace with the rule as the only block | The note is empty; Undo restores the rule. |
| Unknown side (a native on-rule caret) | Both keys remove the rule. |
| ArrowDown / ArrowUp | Native: ArrowDown from the block above lands at the line's start (`\|---`); ArrowUp from the block below lands at its end (`---\|`). The caret leaves to the next/previous block; no root offset, no mode change. |
| ArrowLeft / ArrowRight | Right from `\|---` moves to `---\|`; left from `---\|` moves to `\|---`. Left from `\|---` leaves to the block above's end; right from `---\|` leaves to the block below's start. |
| Drag from the rule | The browser's selection, as today; a drag along the line selects the whole line (the empty selection is kept and marked `nb-hr-selected`); the hidden `<hr>` is not painted. |
| ← / → at the block edges | Right at the end of the block above enters `|---`; Left at the start of the block below enters `---|`. |
| Shift+click, double/triple-click | The shipped selection behaviour; the caret repair never runs on a selection. |
| Save / exit | The wrapper is unwrapped; the file is byte-identical for a no-op. A rule that was *edited around* canonicalizes only per the existing rule (§6 Q4). |
| Nested rule (`> ---`, in a list/cell) | Not wrapped; keeps the native editing. |
| Preview, source mode | No wrapper; unchanged. |

The old mouseup caret repair (`placeCaretForRule`) is **removed for top-level
rules**: the wrapper's real line is the repair. The existing rule handlers are
kept, retargeted from the root offset to the wrapper's caret. Nothing is ever
typed into the fill; the first printable key opens a block.

## 4. Tokens and geometry

| Thing | Value | Source |
|---|---|---|
| Wrapper box | `height: 1.5em`; `margin: .75em 0`; the fill is the line | The margins collapse with the paragraphs: the shipped 1.5em gap above and below, no extra line (`static/css/style.css:4487`) |
| Caret | The engine's text caret at the fill's start or end (`|---` / `---|`), on the rule's line; `--accent` caret colour as shipped | Reader |
| Visible line | `1px solid var(--border)`, full content width, at the line's vertical centre | Shipped rule |
| Selected line | `--accent` border + `0 0 0 2px var(--accent-soft)` | Shipped `#viewer-content hr.nb-hr-selected` (`style.css:4495`) |
| Focus | The wrapper is not a separate focus target; the note is the editing surface | `controls.md` §10 |
| Phone | The band maps to the same left/right halves; a tap places the caret and opens the keyboard | `mobile-shell.md` |

The wrapper has no hover, no outline and no animation. The only visual difference
from today is that the line has an invisible line box around it; the painted
pixels are the same in both themes.

## 5. Lifecycle

| Moment | Action |
|---|---|
| Enter hybrid | Wrap every top-level `<hr>`; no `onContentChange`, no history step |
| Toolbar insert (`hr` act), paste, undo restore, external render | Wrap each new top-level `<hr>` exactly once (idempotent) |
| Exit hybrid | Unwrap every `.nb-rule` to its inner `<hr>`; no history step |
| Re-render / external change | The new DOM is wrapped again; the caret is re-seated by the render |
| Save / autosave / debug pane | The serializer sees the inner `<hr>`; no wrapper bytes, no dirty state from wrapping |

## 6. Acceptance criteria

| AC | Claim | Proof |
|---|---|---|
| AC1 | Every top-level `<hr>` is wrapped exactly once in hybrid; preview and source have none | `T-RULE-01`, `T-RULE-02` |
| AC2 | The wrapper is transparent: `domToMarkdown()` and the change key are the same as the bare `<hr>` for `---`, `***`, `___`, `- - -`, `* * *`, `_ _ _`, `*****` | `T-RULE-03`, `T-RULE-04` |
| AC3 | A no-op click on the rule leaves the file byte-identical and the session clean | `T-RULE-05` |
| AC4 | A click leaves a collapsed caret at the line's start (`\|---`) or end (`---\|`), steady from mousedown through mouseup, in Chromium at rest, scrolled and zoomed; the Firefox run is blocked by the Playwright/Firefox driver mismatch | `T-RULE-06`, `T-RULE-07` |
| AC5 | The clicked half sets the end: left → `\|---` before, right → `---\|` after; typing/Enter opens the line on that side; the rule is unchanged | `T-RULE-08`, `T-RULE-09` |
| AC6 | The rule deletes as one unit from either end; the wrong-side key edits the neighbour; a key at a neighbouring block's edge parks on the rule's nearer end first; an empty opened line goes alone; the only rule leaves an empty note; blank runs survive; single and adjacent rules work | `T-RULE-10`, `T-RULE-11` |
| AC7 | Arrow keys land on, cross and leave the rule: ↑/↓ between blocks, ←/→ between its two ends and out to the neighbours; at a block edge ←/→ enters the rule line; no root offset, no content change | `T-RULE-12`, `T-RULE-13` |
| AC8 | A drag along the rule selects the whole line (empty selection kept) and marks it; a drag across it from text paints the highlight; copy carries no *visible* fill text, only the three invisible fill characters, and a cut removes the rule as one unit and saves `alpha\n\nomega\n` | `T-RULE-14`, `T-RULE-15` |
| AC9 | The serializer, the splice alignment and the saved-render check see the inner `<hr>`; an authored `---` is untouched | `T-RULE-04`, `T-RULE-16` |
| AC10 | Undo, autosave, tab switch and external change do not leave a wrapper in the file or a stale caret | `T-RULE-17` |
| AC11 | A nested rule is not wrapped and keeps the native editing | `T-RULE-18` |
| AC12 | The phone tap places the caret and opens the keyboard; no phantom selection — verified at 390×844 and 932×430 | `T-RULE-19` |

## 7. Test plan

IDs are stable; the shipped tests live in the jsdom rule section, the browser `rule ends` / `rule selection` blocks, and the matrix.

| Group | Cases |
|---|---|
| jsdom — wrap/unwrap | T-RULE-01 wrap on enter, not in preview/source; T-RULE-02 idempotent wrap after insert/paste/undo |
| jsdom — transparency | T-RULE-03 all marker spellings byte-identical; T-RULE-04 change key, splice and saved-render signature see the inner `<hr>` |
| jsdom — no-op | T-RULE-05 enter → click → exit: no write, no dirty, debug pane unchanged |
| browser — caret | T-RULE-06 Chromium: click left/right, caret at the line's start/end before and after mouseup; shaky click, scrolled, zoomed; T-RULE-07 Firefox: the same matrix; the native on-rule caret maps to the clicked end |
| browser — side | T-RULE-08 left/right half → `\|---`/`---\|`; T-RULE-09 type `# Title`, Enter, Shift+Enter on both sides |
| browser — unit | T-RULE-10 Delete/Backspace at both ends, the wrong side, the block edges, an empty opened line and the only-rule note; T-RULE-11 single, adjacent and last/first rules |
| browser — arrows | T-RULE-12 ↑/↓ onto/off the rule, ←/→ across its two ends and at the block edges, then out to the neighbours; T-RULE-13 no oscillation, no mode change, no dirty |
| browser — selection | T-RULE-14 a drag along the line selects and marks the whole line; drag from the rule, Shift+click, double/triple-click; T-RULE-15 copy carries no visible fill text and a cut removes the rule as one unit, saving clean bytes |
| lifecycle | T-RULE-16 toolbar-inserted and pasted rules wrap; T-RULE-17 undo, autosave, tab switch, external change, draft; T-RULE-18 nested rule untouched; T-RULE-19 phone tap |
| matrix | T-RULE-20 `tests/browser/matrix/hybrid-caret-matrix.json`: 294 rows over 26 block constructs — every block in `architecture/markdown.md`, with the `hr` rows on the wrapper and the unexpressible cases recorded as `blocked` |
| real notes | `Syntax.md` (rules after the Mermaid/WaveDrom blocks), `others/test/test.md` (after a list), `Inbox.md`, `automotive_fundamentals.md` — click, type, delete, save, byte check |

Verification is host-only: jsdom (`node tests/dom/test_dom.js`), Chromium
(`npm run test:browser`), Firefox (`BROWSER=firefox npm run test:browser`), the
matrix, and the real-note pass. The mockup's test bench runs the arrow and
delete cases interactively (A1–A5, L1–L4, D1–D10, U1) against the same rules; it is a
simulation of the design, not a substitute for the T-RULE cases.

**Verification status.** Chromium: 596 browser checks and 200 scored matrix rows over 294 rows and 26 block constructs, 0 failures; jsdom 6144; the phone suite 176, including `T-RULE-19` at 390×844 and 932×430. The whole-line drag, the press caret (mousedown and mouseup, at rest, scrolled and zoomed), copy and cut are verified. The suite's Firefox run is blocked: the bundled Playwright Firefox 148 and the Playwright 1.63 driver reject each other's viewport protocol, and a system Firefox is not a Playwright build. A manual Firefox 155 pass covered the left/right clicks, the absence of the press/release jump, the ←/→ block-edge entry and the whole-line drag mark before that.

## 8. Not building

- No source-on-focus, no editable `* * *` line, no marker editing. That model
  would need a second serializer representation for `<p>---</p>`, dirty the note
  on click (`toRawBlock`), and add cases to the splice, undo, selection and IME.
- No custom painted caret: the line gives the real caret a place to paint.
- No change to the markdown, the preview, the source editor or nested rules.
- No hover chrome on the rule band; the line is the only paint.

## 9. Open questions

| # | Question | Default if unanswered |
|---|---|---|
| Q1 | ~~The host mechanism~~ — **resolved:** one empty in-flow fill; the caret before/after it. The copy output still needs a test (`T-RULE-15`). | — |
| Q2 | ~~The highlight node~~ — **resolved:** the wrapper carries `nb-hr-selected`; the inner `<hr>` keeps the identity. | — |
| Q3 | The phone band: the same left/right halves, or the tap always "after"? | Same halves; the tap opens the keyboard. |
| Q4 | The wrapper's box at XL (font scale 1.3): `em`-based, so it follows the prose line. | `em`; the shipped CSS is `3em`; verify the rhythm at XL. |
