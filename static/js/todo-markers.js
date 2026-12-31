/* todo-markers.js -- inline todo marker grammar, scanner and escape helpers
 * for the global todo feature (docs/architecture/todo-markers.md).
 * Pure string code: no DOM, no fetch. Shared by viewer.js, hybrid.js,
 * export.js, and the tests. Extends NB.todoMarkers. */
(function () {
  "use strict";
  window.NB = window.NB || {};

  // §0.1: `{{TODO: text}}` / `{{DONE: text}}`, single line, raw `|` invalid.
  const TODO_AT_RE =
    /^\{\{(TODO|DONE):[ \t]+((?:\\[^\n\r]|[^}\n\r\\|])+)\}\}/i;
  const FENCE_OPEN_RE = /^( {0,3})(`{3,}|~{3,})([\s\S]*)$/;
  const FENCE_CLOSE_RE = /^( *)(`{3,}|~{3,})[ \t]*$/;
  const HTML_COMMENT_OPEN_RE = /^ {0,3}<!--/;
  const HTML_RAW_OPEN_RE = /^ {0,3}<(script|pre|style|textarea)(?=[\s>]|$)/i;
  const UNESCAPE_RE = /\\([\\}|])/g;
  const BLANK_RE = /^[ \t]*$/;

  // §0.1: only \\, \} and \| are escapes; any other \x stays literally \x.
  function unescapeText(raw) {
    return String(raw == null ? "" : raw).replace(UNESCAPE_RE, "$1");
  }

  // Canonical serializer escape: collapse whitespace, trim, then escape
  // \, } and |.
  function escapeText(text) {
    return String(text == null ? "" : text)
      .replace(/[ \t\n\r\f]+/g, " ")
      .replace(/^ +| +$/g, "")
      .replace(/\\/g, "\\\\")
      .replace(/\}/g, "\\}")
      .replace(/\|/g, "\\|");
  }

  function trimSpacesTabs(text) {
    return text.replace(/^[ \t]+/, "").replace(/[ \t]+$/, "");
  }

  // Candidate matching at `pos` (§0.1). Returns { raw, state, text } or null;
  // the raw match is rejected when its text is empty after unescape+trim.
  // An opening preceded by a backslash (escaped `\{`) does not match.
  function matchCandidateAt(s, pos) {
    const at = pos || 0;
    if (at > 0 && s[at - 1] === "\\") return null;
    const m = TODO_AT_RE.exec(s.slice(at));
    if (!m) return null;
    const state = m[1].toUpperCase() === "DONE" ? "done" : "todo";
    const text = trimSpacesTabs(unescapeText(m[2]));
    return { raw: m[0], state, text };
  }

  // Public anchored matcher used by the marked inline extension.
  function matchAt(s, pos) {
    const str = String(s == null ? "" : s);
    const m = matchCandidateAt(str, pos || 0);
    if (!m || !m.text) return null;
    return m;
  }

  // Split on CRLF, CR and LF only (§1). Each line keeps its own start
  // offset and line terminator.
  function splitLines(markdown) {
    const s = String(markdown == null ? "" : markdown);
    const lines = [];
    let i = 0;
    while (i < s.length) {
      const start = i;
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
      lines.push({ text: s.slice(start, j - eol.length), eol, start });
      i = j;
    }
    return lines;
  }

  function lineIsIndented(line) {
    return line.startsWith("    ") || line.startsWith("\t");
  }

  // 1-based code-point column of UTF-16 index `idx` in `line`.
  function columnAt(line, idx) {
    let col = 1;
    let i = 0;
    while (i < idx) {
      const cp = line.codePointAt(i);
      i += cp > 0xffff ? 2 : 1;
      col++;
    }
    return col;
  }

  /* Scan one normal line for inline markers; return the open inline-code
   * run length. Mirrors the server's _scan_todo_line state machine:
   * backtick runs open/close code spans (carried across lines), HTML tags
   * are skipped, and an escaped `\{` opening is ignored. */
  function scanLine(line, lineNo, lineStart, codeSpan, occurrences, items,
    matches) {
    let pos = 0;
    const width = line.length;
    while (pos < width) {
      const ch = line[pos];
      if (ch === "`") {
        let end = pos;
        while (end < width && line[end] === "`") end++;
        const run = end - pos;
        if (codeSpan === 0) codeSpan = run;
        else if (run === codeSpan) codeSpan = 0;
        pos = end;
        continue;
      }
      if (codeSpan) {
        pos += 1;
        continue;
      }
      if (ch === "<") {
        const nxt = pos + 1 < width ? line[pos + 1] : "";
        if (/[A-Za-z]/.test(nxt) || nxt === "/" || nxt === "!" ||
            nxt === "?") {
          const close = line.indexOf(">", pos + 1);
          if (close !== -1) {
            pos = close + 1;
            continue;
          }
        }
        pos += 1;
        continue;
      }
      if (ch === "{" && line.startsWith("{{", pos)) {
        if (!(pos > 0 && line[pos - 1] === "\\")) {
          const m = matchCandidateAt(line, pos);
          if (m) {
            if (m.text) {
              const count = occurrences.get(m.text) || 0;
              occurrences.set(m.text, count + 1);
              const col = columnAt(line, pos);
              const item = {
                line: lineNo,
                col,
                state: m.state,
                text: m.text,
                occurrence: count,
              };
              items.push(item);
              if (matches) {
                matches.push(Object.assign({}, item, {
                  start: lineStart + pos,
                  end: lineStart + pos + m.raw.length,
                  raw: m.raw,
                }));
              }
            }
            pos += m.raw.length;
            continue;
          }
        }
        pos += 1;
        continue;
      }
      pos += 1;
    }
    return codeSpan;
  }

  function analyze(markdown) {
    const lines = splitLines(markdown);
    const n = lines.length;
    const items = [];
    const matches = [];
    const occurrences = new Map();
    let codeSpan = 0;
    let prevBlankOrIndented = true;
    let i = 0;
    while (i < n) {
      const line = lines[i].text;
      const lineStart = lines[i].start;
      if (lineIsIndented(line) && prevBlankOrIndented) {
        codeSpan = 0;
        prevBlankOrIndented = true;
        i += 1;
        continue;
      }
      const fm = FENCE_OPEN_RE.exec(line);
      if (fm && !(fm[2][0] === "`" && fm[3].indexOf("`") !== -1)) {
        const indent = fm[1].length;
        const fence = fm[2];
        const fenceChar = fence[0];
        const fenceLen = fence.length;
        i += 1;
        while (i < n) {
          const close = FENCE_CLOSE_RE.exec(lines[i].text);
          i += 1;
          if (close && close[1].length === indent &&
              close[2][0] === fenceChar && close[2].length >= fenceLen) {
            break;
          }
        }
        codeSpan = 0;
        prevBlankOrIndented = false;
        continue;
      }
      const isComment = HTML_COMMENT_OPEN_RE.test(line);
      const rawMatch = isComment ? null : HTML_RAW_OPEN_RE.exec(line);
      if (isComment || rawMatch) {
        const tag = rawMatch ? rawMatch[1].toLowerCase() : null;
        const closeRe = tag ? new RegExp("</" + tag, "i") : null;
        while (i < n) {
          const current = lines[i].text;
          i += 1;
          if (isComment ? current.indexOf("-->") !== -1
            : closeRe.test(current)) {
            break;
          }
        }
        codeSpan = 0;
        prevBlankOrIndented = false;
        continue;
      }
      if (BLANK_RE.test(line)) {
        codeSpan = 0;
        prevBlankOrIndented = true;
        i += 1;
        continue;
      }
      prevBlankOrIndented = false;
      codeSpan = scanLine(line, i + 1, lineStart, codeSpan, occurrences,
        items, matches);
      i += 1;
    }
    return { items, matches };
  }

  // §1 full scan: [{ line, col, state, text, occurrence }].
  function scan(markdown) {
    return analyze(markdown).items;
  }

  // Same scan with source start/end offsets and raw text for serializers.
  function scanRanges(markdown) {
    return analyze(markdown).matches;
  }

  NB.todoMarkers = {
    matchAt,
    matchLine: (line) => matchAt(line, 0),
    scan,
    scanRanges,
    escapeText,
    unescapeText,
  };
})();
