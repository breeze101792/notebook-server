/* todo-markers.js -- marker syntax, line scanner, and render-source
 * preprocessor for the global todo feature (docs/architecture/todo-markers.md).
 * Pure string code: no DOM, no fetch. Shared by viewer.js, hybrid.js,
 * export.js, and the tests. Extends NB.todoMarkers. */
(function () {
  "use strict";
  window.NB = window.NB || {};

  // §0.1: a candidate marker occupies the whole line. The keyword is
  // case-insensitive; the text is one-or-more escaped chars or non-] chars.
  const CANDIDATE_RE = /^\[(TODO|DONE):[ \t]+((?:\\.|[^\]\\])+)\]$/i;
  // §1.1: fence opener (0-3 leading spaces, 3+ backticks or tildes).
  const FENCE_OPEN_RE = /^( {0,3})(`{3,}|~{3,})/;
  const HTML_COMMENT_OPEN_RE = /^ {0,3}<!--/;
  const HTML_RAW_OPEN_RE = /^ {0,3}<(script|pre|style|textarea)(?=[\s>]|$)/i;
  const BLANK_RE = /^[ \t]*$/;

  // §0.1: `\` escapes only `\` and `]`; any other `\x` stays literal.
  function unescapeText(raw) {
    const s = String(raw == null ? "" : raw);
    let out = "";
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === "\\" && i + 1 < s.length) {
        const next = s[i + 1];
        if (next === "\\" || next === "]") {
          out += next;
          i++;
          continue;
        }
      }
      out += ch;
    }
    return out;
  }

  // Canonical serializer escape: `\` -> `\\` then `]` -> `\]`.
  function escapeText(text) {
    return String(text == null ? "" : text)
      .replace(/\\/g, "\\\\")
      .replace(/\]/g, "\\]");
  }

  function trimSpacesTabs(text) {
    return text.replace(/^[ \t]+/, "").replace(/[ \t]+$/, "");
  }

  // Candidate-only match (§0.1). Returns { state, text } or null.
  function matchLine(line) {
    const s = String(line == null ? "" : line);
    const m = CANDIDATE_RE.exec(s);
    if (!m) return null;
    const text = trimSpacesTabs(unescapeText(m[2]));
    if (!text) return null;
    return { state: m[1].toLowerCase(), text };
  }

  /* Split on CRLF, CR and LF only (§0.1). Each entry keeps its own line
   * terminator so toHtml can reproduce untouched bytes exactly. */
  function splitLines(markdown) {
    const s = String(markdown == null ? "" : markdown);
    const lines = [];
    let i = 0;
    while (i < s.length) {
      let j = i;
      let eol = "";
      while (j < s.length) {
        const c = s.charCodeAt(j);
        if (c === 13) {
          if (s.charCodeAt(j + 1) === 10) {
            eol = "\r\n";
            j += 2;
          } else {
            eol = "\r";
            j += 1;
          }
          break;
        }
        if (c === 10) {
          eol = "\n";
          j += 1;
          break;
        }
        j++;
      }
      lines.push({ text: s.slice(i, j - eol.length), eol });
      i = j;
    }
    return lines;
  }

  function isBlankLine(text) {
    return BLANK_RE.test(text);
  }

  function isFenceClose(line, indentLen, fenceChar, minLen) {
    let i = 0;
    while (i < line.length && line[i] === " ") i++;
    if (i !== indentLen) return false;
    let count = 0;
    while (i < line.length && line[i] === fenceChar) { i++; count++; }
    if (count < minLen) return false;
    while (i < line.length) {
      const c = line[i];
      if (c !== " " && c !== "\t") return false;
      i++;
    }
    return true;
  }

  /* Run the §1 state machine over the text. Returns the line array and
   * the qualifying runs [{ start, end, items }] where items carry the
   * 1-based line, lowercase state, unescaped text, and occurrence. */
  function analyze(markdown) {
    const lines = splitLines(markdown);
    const n = lines.length;
    const candidates = new Array(n).fill(null);
    let i = 0;
    while (i < n) {
      const text = lines[i].text;
      // 1. Fenced code region: opener through matching closer (same
      // indentation, same fence char, at least the opener length, then
      // only spaces/tabs), or EOF when unclosed.
      const fm = FENCE_OPEN_RE.exec(text);
      if (fm) {
        const fence = fm[2];
        const ch = fence[0];
        const rest = text.slice(fm[0].length);
        // A backtick fence's info string contains no backtick.
        if (!(ch === "`" && rest.indexOf("`") !== -1)) {
          const indentLen = fm[1].length;
          let j = i + 1;
          while (j < n && !isFenceClose(lines[j].text, indentLen, ch, fence.length)) {
            j++;
          }
          i = j < n ? j + 1 : n;
          continue;
        }
      }
      // 2. Raw HTML blocks that can span blank lines: comment and the
      // raw-text tags. The closer may be on the opening line.
      if (HTML_COMMENT_OPEN_RE.test(text)) {
        let j = i;
        while (j < n && lines[j].text.indexOf("-->") === -1) j++;
        i = j < n ? j + 1 : n;
        continue;
      }
      const hm = HTML_RAW_OPEN_RE.exec(text);
      if (hm) {
        const closeRe = new RegExp("</" + hm[1].toLowerCase(), "i");
        let j = i;
        while (j < n && !closeRe.test(lines[j].text)) j++;
        i = j < n ? j + 1 : n;
        continue;
      }
      const m = matchLine(text);
      if (m) candidates[i] = m;
      i++;
    }

    // Maximal consecutive candidate runs, qualified by blank lines (or
    // file edges) immediately before and after the run.
    const runs = [];
    let occurrenceByText = Object.create(null);
    i = 0;
    while (i < n) {
      if (!candidates[i]) { i++; continue; }
      const start = i;
      while (i < n && candidates[i]) i++;
      const end = i - 1;
      const beforeOk = start === 0 || isBlankLine(lines[start - 1].text);
      const afterOk = end === n - 1 || isBlankLine(lines[end + 1].text);
      if (!beforeOk || !afterOk) continue;
      const items = [];
      for (let k = start; k <= end; k++) {
        const c = candidates[k];
        const occ = occurrenceByText[c.text] || 0;
        occurrenceByText[c.text] = occ + 1;
        items.push({
          line: k + 1,
          state: c.state,
          text: c.text,
          occurrence: occ,
        });
      }
      runs.push({ start, end, items });
    }
    return { lines, runs };
  }

  // §1 full scan: [{ line, state, text, occurrence }].
  function scan(markdown) {
    const { runs } = analyze(markdown);
    const items = [];
    for (const run of runs) {
      for (const item of run.items) items.push(item);
    }
    return items;
  }

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  // §4.1: replace each qualifying run with one generated raw HTML block.
  // Everything outside a run is emitted byte-for-byte unchanged.
  function toHtml(markdown) {
    const { lines, runs } = analyze(markdown);
    if (!runs.length) return String(markdown == null ? "" : markdown);
    const out = [];
    let cursor = 0;
    for (const run of runs) {
      while (cursor < run.start) {
        out.push(lines[cursor].text + lines[cursor].eol);
        cursor++;
      }
      const last = lines[run.end];
      const sep = last.eol || "\n";
      const parts = ['<div class="nb-todo-group">'];
      for (const item of run.items) {
        parts.push(
          '<div class="nb-todo" data-nb-todo-state="' + item.state + '">' +
          escapeHtml(item.text) + "</div>");
      }
      parts.push("</div>");
      out.push(parts.join(sep) + last.eol);
      cursor = run.end + 1;
    }
    while (cursor < lines.length) {
      out.push(lines[cursor].text + lines[cursor].eol);
      cursor++;
    }
    return out.join("");
  }

  NB.todoMarkers = {
    matchLine,
    scan,
    toHtml,
    escapeText,
    unescapeText,
  };
})();
