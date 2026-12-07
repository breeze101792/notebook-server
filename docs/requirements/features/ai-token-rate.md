# Feature: tokens per second in the AI chat

**Author:** design
**Date:** 2026-12-06
**Status:** Product definition, approved by the owner ("use A first"): client-side
estimate, no server change.
**Inputs:** `docs/architecture/ai-assistant.md` (the chat turn and `NB.api.aiChat`);
`docs/ui/ai-panel.md` §3.10 (the visual spec); `static/js/api.js:200-269` and
`static/js/ai.js:2155-2189`, `:2476-2590` (verified 2026-12-06).

---

## 0. One-line definition

Show, under each assistant reply, how fast the reply was generated: a live
tokens-per-second readout while it streams and a final count and rate when it
settles. Client-side only; no route, config or storage changes.

---

## 1. User goals

- **G1 — Watch the stream.** While a local model answers, see roughly how fast it
  is decoding, so a slow turn is explained rather than mysterious.
- **G2 — Compare models after the fact.** Read a final count and rate per reply
  and compare two providers on the same question.
- **G3 — Pay nothing for it.** No extra request, no server work, no setting to
  turn on, no new thing to keep working.

---

## 2. Scope

**Must-have (MVP).**

- One muted line per assistant reply, live while streaming and final after it
  settles — including a reply that is stopped or fails after some text.
- Tokens estimated as `characters / 4`, marked `≈`.
- The provider's own numbers win when its stream carries them: llama.cpp sends
  `usage` and `timings` in the final chunk; an OpenAI-compatible stream may send
  `usage`. `api.js` forwards those two objects to the caller; it measures nothing.
- The clock and the count belong to `ai.js`'s turn, so an abort still has them.
- No server change, no config key, no persistence, no accessible announcement.

**Should-have.**

- None. The feature is deliberately one line.

**Out of scope / non-goals.**

- Requesting `stream_options.include_usage` so every provider reports a count.
  Rejected for now: it changes what the proxy sends upstream, and a provider that
  rejects the field would break chat. Revisit if exact numbers on Ollama matter.
- A speed chart, sparkline, per-token latency, prompt/prefill tokens, context
  usage or cost.
- Showing time to first token on screen (it lives in the `title` tooltip).
- Storing a reply's numbers across reloads, exporting them, or comparing models
  in a UI.
- Counting tokens with a tokenizer, on either side.

**MVP line.** The line, live and final, with the estimate as the floor and
provider numbers as the upgrade.

---

## 3. Flows

| # | Trigger | Happy path | Notes |
|---|---|---|---|
| F1 | Owner sends a prompt; the reply streams | Nothing shows until 10 deltas and 300 ms have passed; then `≈42 tok/s` updates at most 4×/s; the line becomes `≈1.2k tok · ≈42 tok/s` when the round settles | The rate window runs from the first delta, so the prefill wait is excluded |
| F2 | The provider reports its own numbers | The final line drops `≈` per field that came from the provider: `1,204 tok · 41.8 tok/s` | llama.cpp today; requires the `api.js` forwarding branch |
| F3 | ACP provider | Same line; ACP reports no usage, so it stays estimated, or shows only a count when the window is too short | ACP can take minutes; the live rate is the useful part |
| F4 | Owner presses Stop | The line finalizes with the count and the last rate; the `Stopped` status row (when built) sits above it | The turn owns the clock, so an abort keeps its numbers |
| F5 | The provider fails after some text | The line finalizes above the error block | A failed turn with no text shows no line |
| F6 | Owner reloads or switches chats | No line on restored replies | It was never stored |
| F7 | A tool round ends and another begins | Each assistant bubble has its own finalized line | Rounds are separate generations; each settles after its own stream |

---

## 4. Edge cases

| Case | Behaviour | Why |
|---|---|---|
| Reply under 10 deltas or under 300 ms | No computed rate; the final line shows the count, plus the provider rate if the stream carried one | A rate over three deltas is noise |
| Empty reply | No line | Nothing was generated |
| Non-Latin text, dense code | Estimate can be far off (CJK is often 1–2 characters per token) | `≈` marks it; provider numbers, when present, are exact |
| Bursty delivery (several tokens in one read) | The window rate reads high; a reply in a single read shows no rate | The computed number is an arrival average, not a decode clock; `ai-panel.md` §3.10 says so |
| Provider sends `usage` in a chunk after the last content delta | Still recorded, because every `data:` line is parsed before `[DONE]` | OpenAI's shape |
| Provider sends nothing extra | Estimate only | The floor case |
| Stop or failure after some text | The count finalizes from the turn's own tally | The clock lives in `ai.js`, not behind the rejected promise |
| Stop during prefill (no delta yet) | No line | No window |
| Regenerate | Old bubble and its line are removed with the turn | The new turn gets a new line |
| A tool-only round with no prose | A line if it streamed any text; no line if it streamed nothing | Tool fences are streamed text; a bare error round is not |
| Two panels' chats in one browser | Each turn's line is per bubble, in the DOM only | Nothing shared |

---

## 5. Acceptance criteria

| # | Criterion | Test |
|---|---|---|
| **TR-AC1** | Each assistant reply shows one line, live while streaming and final when it settles | `tests/dom/test_dom.js` with a `{frames, gapMs}` stub (the seam at `:2730-2775`): the line appears mid-stream and changes to the final form |
| **TR-AC2** | The estimate is marked per field; provider numbers are unmarked | DOM stub: no usage renders `≈… tok/s`; a final frame with `timings` renders `1,204 tok · 41.8 tok/s` |
| **TR-AC3** | The live line repaints no more than 4×/s | A `MutationObserver` on the log counts `.ai-turn-stats` text writes over a 1 s gapped stub stream: at most 4 live writes plus one final |
| **TR-AC4** | A short reply shows a count and no rate | A 5-delta stub totalling 20 characters ends with `≈5 tok` and no `tok/s` |
| **TR-AC5** | The line survives the renderer's bubble reset and the prose keeps updating | A reply crossing a fence boundary (shape change) keeps updating its prose and its line; a later delta still changes the last prose span |
| **TR-AC6** | Nothing is persisted and nothing is announced | `localStorage["nb:aiChats"]` has no stats key after a turn; `.ai-turn-stats` has no `role` and no `aria-live`; a reload shows no line |
| **TR-AC7** | Stop and a mid-stream failure finalize the line | DOM stub with a gap, then abort after 20 deltas: the line shows the count and the last rate, not a bare rate; a stub that errors after text does the same |
| **TR-AC8** | Each tool round settles its own line | A two-round stub: after round 2, the round-1 bubble's line is final (count plus rate), not live |
| **TR-AC9** | No server request field and no config key is added | `app.py` diff is empty for the feature; `config/ai.json` unchanged |

The browser suite (`tests/browser/test_ai_editor_browser.js`) keeps one end-to-end check:
its stub stream, with a final `usage`/`timings` frame, ends with the final line rendered in
the real panel. It does not drive the live cadence — its stub writes every frame in one go,
so the window is under the 300 ms floor by design.

---

## 6. What must not regress

- The streaming prose still renders every delta; the two touch points are the
  `api.js` chunk branch (provider objects only) and `ai.js`'s append fast path
  (last prose span, not `lastChild`).
- Regenerate, Edit, Stop, tool rounds, cards and the chat manager behave as they
  do today.
- `tests/browser/test_ai_blocks_browser.js` and the AI blocks in
  `tests/dom/test_dom.js` stay green.
