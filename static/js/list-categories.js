/* list-categories.js -- list categories: a bullet-list item whose whole own
 * content is one bold `**-- Title --**` run becomes a neutral section title
 * inside the list (docs/architecture/list-categories.md).
 *
 * Phase 1: no colour, no metadata. The syntax is standard Markdown, so the
 * renderer only reshapes a matching <li> in place; the note keeps the bold
 * text. The DOM contract is:
 *
 *   <li data-nb-category="1">
 *     <span class="nb-list-category-title" data-nb-list-category="1">Bug</span>
 *   </li>
 *
 * One shared pass serves the viewer, live preview, hybrid render/save check
 * and export. `apply` is idempotent and skips frozen raw HTML; `set` and
 * `reconcile` are the live mutations the list editor and hybrid editing use.
 */
(function () {
  "use strict";
  window.NB = window.NB || {};

  const CATEGORY_ATTR = "data-nb-category";
  const TITLE_MARKER_ATTR = "data-nb-list-category";
  const TITLE_CLASS = "nb-list-category-title";
  const RAW_HTML_ATTR = "data-hybrid-raw-html";
  const TITLE_MAX = 60;
  const DASH = "--";
  const SPACE_ONLY = /^[ \t\n\r\f\v\u00A0\u200B]*$/;
  const NESTED_LIST = /^(UL|OL)$/;

  function isElement(node) {
    return !!node && node.nodeType === 1;
  }

  function isFrozen(node) {
    return !!(isElement(node) && node.closest &&
      node.closest("[" + RAW_HTML_ATTR + "]"));
  }

  function isCategoryLi(li) {
    return isElement(li) && li.tagName === "LI" &&
      li.hasAttribute(CATEGORY_ATTR);
  }

  function isCheckbox(node) {
    return isElement(node) && node.tagName === "INPUT" &&
      (node.type || "").toLowerCase() === "checkbox";
  }

  function directParagraph(li) {
    return Array.from(li.children).find((node) => node.tagName === "P") || null;
  }

  /* The checkbox directly owned by the item: a tight item holds it as a
   * direct <li> child, a loose one inside the first <p>. */
  function ownCheckbox(li) {
    const direct = Array.from(li.children).find(isCheckbox);
    if (direct) return direct;
    const p = directParagraph(li);
    if (!p) return null;
    return Array.from(p.children).find(isCheckbox) || null;
  }

  /* Own-content host: the first <p> for a loose item, else the <li>. A
   * direct checkbox beside a paragraph sends the host back to the <li>
   * (the same host rule the list editor's prose run uses). */
  function ownHost(li) {
    const p = directParagraph(li);
    if (!p) return li;
    const box = ownCheckbox(li);
    if (box && box.parentElement === li) return li;
    return p;
  }

  function stripOwnCheckboxes(li) {
    const box = ownCheckbox(li);
    if (box) box.remove();
    li.classList.remove("task-list-item");
  }

  /* The own-content category title span: a direct child of the own host,
   * never a nested item's span. */
  function titleSpanIn(li) {
    if (!isElement(li)) return null;
    const host = ownHost(li);
    return Array.from(host.children).find((node) =>
      node.tagName === "SPAN" &&
      node.getAttribute(TITLE_MARKER_ATTR) === "1") || null;
  }

  function parseTitle(text) {
    if (text == null) return null;
    const title = String(text).trim();
    if (!title || title.length > TITLE_MAX) return null;
    if (/[\r\n]/.test(title)) return null;
    if (title.indexOf(DASH) !== -1) return null;
    return title;
  }

  /* The shared builder: remove the category marker first, replace any
   * existing title span (or `replaceNode`), then set the marker. The fixed
   * attribute order matches the rendered shape for canonicalSubtree. */
  function buildTitle(li, title, replaceNode) {
    li.removeAttribute(CATEGORY_ATTR);
    const host = ownHost(li);
    Array.from(host.children).forEach((node) => {
      if (node === replaceNode) return;
      if (node.tagName === "SPAN" &&
          node.getAttribute(TITLE_MARKER_ATTR) === "1") node.remove();
    });
    const span = document.createElement("span");
    span.className = TITLE_CLASS;
    span.setAttribute(TITLE_MARKER_ATTR, "1");
    span.appendChild(document.createTextNode(title));
    if (replaceNode && replaceNode.parentNode === host) {
      replaceNode.replaceWith(span);
    } else {
      const firstList = host === li
        ? Array.from(li.children).find((node) =>
          node.tagName === "UL" || node.tagName === "OL") || null
        : null;
      host.insertBefore(span, firstList);
    }
    li.setAttribute(CATEGORY_ATTR, "1");
    li.classList.remove("task-list-item");
    return span;
  }

  /* True when the own-content host holds anything besides the title span
   * (nested lists and an optional checkbox excepted). Whitespace-only text
   * outside the span is formatting, not extra content. */
  function hasExtraOwnContent(li, span) {
    const host = ownHost(li);
    for (const node of host.childNodes) {
      if (node === span) continue;
      if (node.nodeType === 3) {
        if (node.nodeValue.replace(/\u200B/g, "").trim() !== "") return true;
        continue;
      }
      if (node.nodeType === 1) {
        if (host === li && NESTED_LIST.test(node.tagName)) continue;
        if (isCheckbox(node)) continue;
        return true;
      }
    }
    return false;
  }

  /* Drop the category marker and unwrap the title span to plain text. */
  function demote(li) {
    const span = titleSpanIn(li);
    li.removeAttribute(CATEGORY_ATTR);
    if (span) span.replaceWith(document.createTextNode(span.textContent || ""));
    return true;
  }

  /* Recognise the source form on one `ul > li`: optional checkbox, then
   * whitespace/NBSP/zero-width placeholders, then one <strong>/<b> whose
   * only children are text forming `-- Title --` with a valid title. Any
   * extra own content disqualifies; nested lists are separate children. */
  function recognize(li) {
    if (!isElement(li) || li.tagName !== "LI") return null;
    if (!li.parentElement || li.parentElement.tagName !== "UL") return null;
    const host = ownHost(li);
    const kids = Array.from(host.childNodes).filter((node) =>
      !(host === li && isElement(node) && NESTED_LIST.test(node.tagName)));
    let start = 0;
    let sawBox = false;
    while (start < kids.length) {
      const node = kids[start];
      if (node.nodeType === 3 && SPACE_ONLY.test(node.nodeValue)) {
        start += 1;
        continue;
      }
      if (isCheckbox(node) && !sawBox) {
        sawBox = true;
        start += 1;
        continue;
      }
      break;
    }
    let end = kids.length;
    while (end > start) {
      const node = kids[end - 1];
      if (node.nodeType === 3 && SPACE_ONLY.test(node.nodeValue)) {
        end -= 1;
        continue;
      }
      break;
    }
    if (end - start !== 1) return null;
    const strong = kids[start];
    if (!isElement(strong) ||
        (strong.tagName !== "STRONG" && strong.tagName !== "B")) return null;
    for (const child of strong.childNodes) {
      if (child.nodeType !== 3) return null;
    }
    const raw = strong.textContent || "";
    if (raw.length < 4 ||
        raw.slice(0, 2) !== DASH || raw.slice(-2) !== DASH) return null;
    const title = parseTitle(raw.slice(2, -2));
    if (title === null) return null;
    return { host: host, strong: strong, title: title };
  }

  function convertRecognized(li, match) {
    const host = match.host;
    Array.from(host.childNodes).forEach((node) => {
      if (node === match.strong) return;
      if (host === li && isElement(node) && NESTED_LIST.test(node.tagName)) return;
      node.remove();
    });
    stripOwnCheckboxes(li);
    buildTitle(li, match.title, match.strong);
  }

  /* One idempotent pass. Converts recognised source-form items, normalises
   * category rows (trims the title, strips a stray checkbox) and demotes a
   * row with extra own content or an invalid/empty title. Returns the
   * number of source items converted to categories. */
  function apply(root) {
    if (!root || !root.querySelectorAll) return 0;
    let converted = 0;
    // A category marker outside a `ul` (pasted into an `ol`, stale DOM)
    // is demoted so `ol` items stay ordinary bold text.
    root.querySelectorAll("li[data-nb-category]").forEach((li) => {
      if (isFrozen(li)) return;
      if (!li.parentElement || li.parentElement.tagName !== "UL") demote(li);
    });
    const items = [];
    root.querySelectorAll("li").forEach((li) => {
      if (li.parentElement && li.parentElement.tagName === "UL") items.push(li);
    });
    items.forEach((li) => {
      if (isFrozen(li)) return;
      if (li.hasAttribute(CATEGORY_ATTR)) {
        const span = titleSpanIn(li);
        if (span) {
          stripOwnCheckboxes(li);
          const extra = hasExtraOwnContent(li, span);
          const title = parseTitle(span.textContent);
          if (title === null || extra) {
            demote(li);
            return;
          }
          if (span.textContent !== title ||
              span.className !== TITLE_CLASS ||
              span.getAttribute(TITLE_MARKER_ATTR) !== "1") {
            buildTitle(li, title, span);
          }
          return;
        }
        li.removeAttribute(CATEGORY_ATTR);
      }
      const match = recognize(li);
      if (!match) return;
      convertRecognized(li, match);
      converted += 1;
    });
    return converted;
  }

  function read(li) {
    if (!isCategoryLi(li)) return null;
    const span = titleSpanIn(li);
    if (!span) return null;
    return { title: span.textContent || "" };
  }

  /* Live DOM mutation for the list editor / hybrid. With a valid title the
   * item becomes a category row (own prose replaced, nested lists kept);
   * with null the marker is removed and the title span unwrapped to plain
   * text. Returns true only when the DOM changed. */
  function set(li, title) {
    if (!isElement(li) || isFrozen(li)) return false;
    if (title === null || title === undefined) {
      const span = titleSpanIn(li);
      if (!li.hasAttribute(CATEGORY_ATTR) && !span) return false;
      li.removeAttribute(CATEGORY_ATTR);
      if (span) span.replaceWith(document.createTextNode(span.textContent || ""));
      return true;
    }
    const clean = parseTitle(title);
    if (clean === null) return false;
    if (!li.parentElement || li.parentElement.tagName !== "UL") return false;
    const span = titleSpanIn(li);
    const canonical = !!(span && li.hasAttribute(CATEGORY_ATTR) &&
      span.textContent === clean && !hasExtraOwnContent(li, span) &&
      !ownCheckbox(li) &&
      span.className === TITLE_CLASS &&
      span.getAttribute(TITLE_MARKER_ATTR) === "1" &&
      canonicalHost(li, span));
    if (canonical) return false;
    const host = ownHost(li);
    stripOwnCheckboxes(li);
    if (host === li) {
      Array.from(li.childNodes).forEach((node) => {
        if (isElement(node) && NESTED_LIST.test(node.tagName)) return;
        node.remove();
      });
    } else {
      Array.from(li.childNodes).forEach((node) => {
        if (node === host) return;
        if (isElement(node) && NESTED_LIST.test(node.tagName)) return;
        node.remove();
      });
      Array.from(host.childNodes).forEach((node) => node.remove());
    }
    buildTitle(li, clean);
    return true;
  }

  /* True when the own-content host holds only the title span (nested lists
   * live beside it for a tight item), so `set` with the same title is a
   * no-op. */
  function canonicalHost(li, span) {
    const host = ownHost(li);
    for (const node of host.childNodes) {
      if (node === span) continue;
      if (host === li && isElement(node) && NESTED_LIST.test(node.tagName)) continue;
      return false;
    }
    return true;
  }

  /* Hybrid input/paste promotion: only a `ul` item with no category whose
   * whole own content (after placeholder/whitespace/checkbox) is a bold
   * `-- Title --`. */
  function promote(li) {
    if (!isElement(li) || isFrozen(li)) return false;
    if (isCategoryLi(li)) return false;
    if (!li.parentElement || li.parentElement.tagName !== "UL") return false;
    const match = recognize(li);
    if (!match) return false;
    convertRecognized(li, match);
    return true;
  }

  function textOffsetIn(root, node, offset) {
    if (node === root && node.nodeType === 1) {
      let total = 0;
      for (let i = 0; i < offset && i < root.childNodes.length; i += 1) {
        total += (root.childNodes[i].textContent || "").length;
      }
      return total;
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let total = 0;
    let current;
    while ((current = walker.nextNode())) {
      if (current === node) return total + offset;
      total += current.nodeValue.length;
    }
    return total;
  }

  function restoreCaretInSpan(span, offset) {
    const sel = window.getSelection();
    if (!sel) return;
    const node = span.firstChild || span;
    const max = node.nodeType === 3 ? node.nodeValue.length : 0;
    const r = document.createRange();
    r.setStart(node, Math.max(0, Math.min(offset, max)));
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
  }

  /* Deferred post-input pass and pre-serialization trim. A valid title with
   * no extra content stays put; empty/invalid title or extra own content
   * demotes the row and restores the caret. `opts.final` trims the title
   * span's edge whitespace and clamps the caret. */
  function reconcile(li, opts) {
    if (!isElement(li) || isFrozen(li)) return false;
    if (isCategoryLi(li) && (!li.parentElement ||
        li.parentElement.tagName !== "UL")) {
      return demote(li);
    }
    const span = titleSpanIn(li);
    if (!span) {
      if (li.hasAttribute(CATEGORY_ATTR)) {
        li.removeAttribute(CATEGORY_ATTR);
        return true;
      }
      return false;
    }
    const final = !!(opts && opts.final);
    const sel = window.getSelection();
    let caret = null;
    if (sel && sel.rangeCount) {
      const range = sel.getRangeAt(0);
      if (span.contains(range.startContainer)) {
        caret = textOffsetIn(span, range.startContainer, range.startOffset);
      }
    }
    const extra = hasExtraOwnContent(li, span);
    const title = parseTitle(span.textContent);
    if (extra || title === null) {
      const raw = span.textContent || "";
      const node = document.createTextNode(raw);
      li.removeAttribute(CATEGORY_ATTR);
      span.replaceWith(node);
      if (caret !== null) {
        const s = window.getSelection();
        if (s) {
          const r = document.createRange();
          r.setStart(node, Math.max(0, Math.min(caret, raw.length)));
          r.collapse(true);
          s.removeAllRanges();
          s.addRange(r);
        }
      }
      return true;
    }
    if (final && span.textContent !== title) {
      const raw = span.textContent || "";
      const lead = raw.length - raw.replace(/^[\s\u00A0\u200B]+/, "").length;
      span.textContent = title;
      if (caret !== null) restoreCaretInSpan(span, caret - lead);
      return true;
    }
    return false;
  }

  NB.listCategories = {
    parseTitle,
    apply,
    read,
    set,
    promote,
    reconcile,
  };
})();
