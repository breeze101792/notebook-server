/* hybrid.js -- WYSIWYG ("hybrid") edit mode.
 *
 * A third editing mode that sits on top of the existing preview/edit
 * duality. When the user clicks the ✎ button in the top bar while in
 * preview mode, #viewer-content becomes contentEditable and the user
 * can edit the rendered Markdown directly -- like a word processor.
 * The edit bar appears so formatting buttons work; Save commits the
 * DOM back to Markdown source via TurndownService.
 *
 * Relationship to viewer.js:
 *   - viewer.js owns the cache entry { content, editMode, savedContent }.
 *   - hybrid.js does NOT replace editMode; it layers on top of preview
 *     mode. When hybrid is on, the file is NOT in viewer's editMode;
 *     instead hybrid.js owns a parallel "hybridMode" flag on the cache
 *     entry. This keeps the viewer's save/close/dirty logic intact and
 *     avoids touching the CM6 pipeline.
 *   - The dirty state is computed by comparing the current DOM (via
 *     turndown) to savedContent, so isDirty() in viewer.js stays
 *     accurate only for the CM6 path. hybrid.js exposes its own
 *     isHybridDirty() and the Save button is wired here.
 *
 * Data flow:
 *   enter() -> render markdown into #viewer-content (same as preview)
 *              -> make #viewer-content contentEditable
 *              -> show edit bar (formatting buttons operate on the DOM)
 *   exit()  -> turndown DOM -> markdown string
 *              -> save or discard
 *              -> remove contentEditable, re-render as normal preview
 *   save()  -> turndown DOM -> markdown string
 *              -> NB.api.saveFile(path, md)
 *              -> update cache entry's content + savedContent
 */
(function () {
  "use strict";
  window.NB = window.NB || {};

  const viewerContentEl = document.getElementById("viewer-content");
  const viewerEl       = document.getElementById("viewer");
  // The only scroll container around the note (style.css #viewer-scroll).
  // A rebuild replaces #viewer-content's children, so its offset is saved
  // and restored around one.
  const viewerScrollEl = document.getElementById("viewer-scroll");
  const editBar        = document.getElementById("edit-bar");
  const editSplit      = document.getElementById("edit-split");
  const saveBtn        = document.getElementById("save-btn");
  const revertBtn      = document.getElementById("revert-edit-btn");
  const closeEditBtn   = document.getElementById("close-edit-btn");
  const debugBtn       = document.getElementById("hybrid-debug-btn");
  const layoutBtn      = document.getElementById("layout-editor-btn");
  const debugPane      = document.getElementById("hybrid-debug-pane");
  const debugSource    = document.getElementById("hybrid-debug-source");
  // Hybrid mode replaces the text labels with icons so the mode actions
  // read at a glance next to the formatting buttons.
  const HYBRID_SAVE_ICON = "nb-icon-save";
  const HYBRID_EXIT_ICON = "nb-icon-close";
  const HYBRID_REVERT_ICON = "nb-icon-refresh";
  const REVERT_LABEL = "Revert unsaved changes and exit edit mode";
  const REVERT_TEXT = "Revert";
  const DIALOG_MODE_EXIT = "exit";
  const DIALOG_MODE_FAILURE = "failure";
  const DIALOG_MODE_REVERT = "revert";
  const DIALOG_RESULT_SAVE = "save";
  const DIALOG_RESULT_DISCARD = "discard";
  // The emoji picker panel, owned by editbar.js; hybrid only listens for
  // the click that chooses an emoji (that panel lives outside the editable
  // region, so the insertion is done here, not by editbar.js).
  const emojiPanelEl   = editBar ? editBar.querySelector(".eb-emoji-panel") : null;

  /* Phone shell? mobile.js mirrors the CSS --ui-mode token to
   * html[data-ui-mode]. Read it at the moment of the decision so a mode
   * flip (rotation, window resize) is always current. */
  function isPhoneMode() {
    return document.documentElement.dataset.uiMode === "phone";
  }

  // Elements the turndown `blank` rule must never match. <p>/<div> are
  // handled by the paragraph rule; table structure belongs to the GFM
  // table rule, which emits a cell for every <td>/<th> -- an empty one
  // included. Without the table tags here, an empty cell is swallowed
  // and the row silently loses a column on save.
  const BLANK_RULE_EXEMPT_TAGS = [
    "P", "DIV",
    "TABLE", "THEAD", "TBODY", "TFOOT", "TR", "TD", "TH",
  ];

  // The marker appended to the caret line-box <br> (see caretToStart /
  // caretToEdge) and the sentinels given to an empty heading and an
  // empty list item in the turndown clone. All are stripped by
  // domToMarkdown; they are named here so the create/strip sites cannot
  // drift apart. A distinct sentinel per element is used because each
  // needs its own rewrite (a heading drops the separating space, a list
  // item also drops the padding after its marker).
  const CARET_BR_ATTR = "data-hybrid-caret-br";
  const CARET_P_ATTR = "data-hybrid-caret";
  // Every serialization sentinel carries a per-session random nonce. The
  // sentinels are restored with global string replacements after turndown,
  // so a real note whose text happens to contain a literal sentinel (pasted
  // via the Clipboard API, set through a plugin edit, or an older note that
  // already carried one) would be silently rewritten. A fresh nonce per
  // session makes that collision impossible: the token cannot exist in any
  // file written before this session. Hex-only so the token stays safe to
  // embed in the RegExp built below.
  const SENTINEL_NONCE = Math.random().toString(16).slice(2) +
    Date.now().toString(16);
  const EMPTY_HEADING_SENTINEL = "\u0000nbemptyh" + SENTINEL_NONCE;
  const EMPTY_LIST_ITEM_SENTINEL = "\u0000nbemptyli" + SENTINEL_NONCE;
  const EMPTY_TASK_SENTINEL = "\u0000nbemptytask" + SENTINEL_NONCE;
  const EMPTY_QUOTE_SENTINEL = "\u0000nbemptybq" + SENTINEL_NONCE;
  // A surviving inline HTML comment (or top-level comment) is stashed and
  // stood in for by this placeholder before turndown (which drops comment
  // nodes), then restored by postProcessMarkdown. The digits between the
  // prefix and the end marker pick the entry from the per-serialization
  // commentStash.
  const COMMENT_SENTINEL = "\u0000nbcomment" + SENTINEL_NONCE;
  // A comment placeholder that sits inside a table cell; restored with the
  // pipe escape, like the raw-HTML cell variant, so a pipe in the comment
  // cannot end the cell.
  const COMMENT_CELL_SENTINEL = "\u0000nbcommentcell" + SENTINEL_NONCE;
  const COMMENT_SENTINEL_END = "\u0000c";
  // Turndown's collapseWhitespace deletes a whitespace-only text node
  // BEFORE any rule runs (vendor turndown.browser.js, collapseWhitespace
  // -> remove), so the spaces inside an inline <code>   </code> cannot
  // survive a normal pass. A NUL-prefixed sentinel stands in for each
  // space; domToMarkdown swaps it back after turndown. Only inline code
  // gets it -- pre > code is left alone.
  //
  // The sentinel MUST be a NUL-prefixed token, not a single private-use
  // character: a private-use char (E000-F8FF) occurs in real notes
  // (Nerd Font / Powerline glyphs, pasted terminal output), and a global
  // split on it would silently rewrite those characters to spaces -- the
  // exact data-loss class this path exists to fix. Turndown does NOT strip
  // NUL from text, so the per-session SENTINEL_NONCE above is what makes a
  // collision with real note text impossible.
  const CODE_SPACE_SENTINEL = "\u0000nbcodespace" + SENTINEL_NONCE;
  // The fence info string of a code block, captured from the SOURCE before
  // highlight.js runs. highlight.js appends its own `language-*` class when
  // it auto-detects a bare fence's language; reading the class afterwards
  // would invent an info string the user never wrote. Stored on the <pre>
  // so the value survives editing and never reaches the note (turndown's
  // fenced rule emits only the source text).
  const LANG_ATTR = "data-fence-lang";
  const LANG_RE = /^[a-z0-9_+-]+$/;
  // Authored raw HTML blocks (a <div>, <details>, <figure>, ...) are
  // marked at render time so the serializer can re-emit their outerHTML
  // after an in-place edit. Marking only elements that came from the
  // source keeps an engine-generated <div> from turning into raw HTML.
  const RAW_HTML_ATTR = "data-hybrid-raw-html";
  // An authored INLINE (or quote/list-nested) element Markdown cannot
  // express. Set at render time from the source, never by typing or
  // pasting, so a clipboard wrapper and an engine span stay untrusted and
  // are unwrapped instead of written (Q21/Q9).
  const AUTHORED_ATTR = "data-hybrid-authored";
  // Viewer bookkeeping added for anchors/outline; restored or stripped
  // before turndown so a save never writes it into the note.
  const RAW_ID_ATTR = "data-nb-id";
  const SLUG_ATTR = "data-nb-slug";
  const RAW_HTML_TAGS = new Set([
    "DIV", "DETAILS", "SUMMARY", "SECTION", "ARTICLE", "ASIDE", "HEADER",
    "FOOTER", "NAV", "MAIN", "FIGURE", "FIGCAPTION", "VIDEO", "AUDIO",
    "IFRAME", "SCRIPT", "STYLE", "FORM", "FIELDSET", "DIALOG", "TEMPLATE",
    "CANVAS", "SVG", "OBJECT", "EMBED", "PICTURE", "SOURCE", "TRACK",
    "MAP", "AREA", "METER", "PROGRESS", "OUTPUT",
  ]);
  // Raw HTML is restored after every Markdown post-process pass, so the
  // escaping/heading/task passes never touch markup that is meant to be
  // literal HTML.
  const RAW_HTML_SENTINEL = "\u0000nbrawhtml" + SENTINEL_NONCE;
  // Authored markup inside a table cell needs its own sentinel: GFM ends
  // the cell at the first pipe that is not backslash-escaped, even inside
  // a tag's text or attribute, so the cell rule retags the sentinel it
  // finds in a cell and postProcessMarkdown restores that one escaped.
  const RAW_HTML_CELL_SENTINEL = "\u0000nbrawhtmlcell" + SENTINEL_NONCE;
  let rawHtmlStash = [];
  // Tags Markdown cannot express, carried as HTML when their block is
  // re-serialized: inline formatting here, block structure nested in a
  // quote/list/heading/cell below. An explicit allow-list, never a
  // negative test: the built-in image and link rules match a sized <img>
  // and a targeted <a> first, and an app-owned span must never be
  // written as HTML. The paste path reads the same set: a wrapper the
  // browser added is unwrapped, an authored one is kept (Q21).
  const RAW_INLINE_TAGS = new Set([
    "KBD", "MARK", "SUP", "SUB", "SPAN", "U", "INS", "Q", "ABBR", "SMALL",
    "VAR", "SAMP", "CITE",
  ]);
  const RAW_NESTED_BLOCK_TAGS = new Set([
    "DETAILS", "SUMMARY", "DIV", "SECTION", "FIGURE", "FIGCAPTION", "ASIDE",
    "DL", "DT", "DD",
  ]);
  // Every tag the authored-raw rule can emit. Read by the serializer's
  // provenance test and by the read-only key walk (an unmarked one is a
  // paste or engine wrapper, so it is unwrapped in both).
  const AUTHORED_ELEMENT_TAGS =
    new Set([...RAW_INLINE_TAGS, ...RAW_NESTED_BLOCK_TAGS]);
  // The attributes Markdown can express on an <img>/<a>; any other
  // attribute makes an authored element raw HTML, and is dropped when the
  // element came from a paste or the engine.
  const MARKDOWN_IMG_ATTRS = ["src", "alt", "title"];
  const MARKDOWN_A_ATTRS = ["href", "title"];
  // highlight.js state: its classes are presentation, its token spans are
  // chrome. The authored `language-*` class is content and stays.
  const HLJS_CLASS = "hljs";
  const HLJS_SPAN_CLASS_PREFIX = "hljs-";
  const HIGHLIGHTED_ATTR = "data-highlighted";
  // Turndown's bundled postProcess() trims trailing whitespace, so a
  // non-whitespace sentinel is appended as the clone's LAST child and the
  // output is cut at it (see wholeDomMarkdown / serializeEditedElement).
  const SAVE_SENTINEL = "\u0000nbsave" + SENTINEL_NONCE;
  // The canonical separator placed between blocks that were re-serialized
  // by the splice path. Untouched blocks keep their own source bytes and
  // never need it; it only pads a freshly emitted block.
  const SEGMENT_SEPARATOR = "\n\n";
  // The zero-width-space placeholder addListPlaceholders injects into an
  // empty list item. It is invisible and meaningless, so the content hash
  // ignores it (and domToMarkdown strips it from the output).
  const ZERO_WIDTH_SPACE = "\u200B";
  // Collapsible whitespace in HTML: a browser renders any run of these as
  // one space. A Markdown paragraph wrapped across source lines carries a
  // newline in its text node, while the serializer writes that break as a
  // space, so the change hash and the saved-render check must key both
  // forms alike. \u00A0 (non-breaking space) is NOT collapsible and is
  // never matched here. Code blocks keep their whitespace (see
  // canonicalSubtree's preserve flag).
  const COLLAPSIBLE_SPACE_RE = /[ \t\n\r\f]+/g;
  // Turndown's block elements plus <br>: the serializer trims a space on
  // either side of one of these. The change key must trim it the same way,
  // or a block whose text ends (or starts) with a space reads as a
  // divergence after an edit, rebuilds the view, and throws the caret to
  // the top of the note. See canonicalSubtree.
  const BLOCK_BOUNDARY_TAGS = new Set([
    "ADDRESS", "ARTICLE", "ASIDE", "AUDIO", "BLOCKQUOTE", "BODY", "CANVAS",
    "CENTER", "DD", "DIR", "DIV", "DL", "DT", "FIELDSET", "FIGCAPTION",
    "FIGURE", "FOOTER", "FORM", "FRAMESET", "H1", "H2", "H3", "H4", "H5",
    "H6", "HEADER", "HGROUP", "HR", "HTML", "ISINDEX", "LI", "MAIN", "MENU",
    "NAV", "NOFRAMES", "NOSCRIPT", "OL", "OUTPUT", "P", "PRE", "SECTION",
    "TABLE", "TBODY", "TD", "TFOOT", "TH", "THEAD", "TR", "UL", "BR",
  ]);
  // Void/embedded content that makes an otherwise empty element real: an
  // image, rule, checkbox, canvas, svg, iframe, or embedded media. Shared
  // by the empty-block, empty-cell, and list-merge checks so they cannot
  // disagree about what counts as content.
  const EMBEDDED_CONTENT_SELECTOR =
    "img,hr,input,canvas,svg,iframe,embed,object,video,audio";
  // Void children that make an otherwise text-less <p>/<div> real content
  // -- a standalone image, a checkbox, a rule. A block with none of them
  // and no text is an EMPTY block: the browser's own Enter artifact, which
  // serializes as a blank line and never as an HTML tag.
  const EMPTY_BLOCK_VOID_SELECTOR =
    "img,hr,input,canvas,svg,iframe,embed,object";
  // Block-level children of a list item. Everything before the first of
  // these is the item's own inline content; everything from it onward is
  // structure that a merge moves AFTER the target's content.
  const LIST_BLOCK_TAGS = [
    "P", "UL", "OL", "BLOCKQUOTE", "PRE", "TABLE", "DIV",
    "H1", "H2", "H3", "H4", "H5", "H6", "HR",
  ];
  const LIST_BLOCK_TAG_SET = new Set(LIST_BLOCK_TAGS);
  // Attributes that hybrid/viewer inject for editing chrome and must not
  // count as content in the change hash: contenteditable is set on the
  // root and on atomic plugin blocks, and every data-hybrid-* attribute
  // (the atomic marker, the caret <br> and caret-paragraph markers) is an
  // editing artifact. Heading ids are injected by viewer.js and stripped
  // separately (only on H1-H6 -- an id on other content is real).
  const HASH_ATTR_PREFIX = "data-hybrid-";
  const HEADING_TAG_RE = /^H[1-6]$/;
  // The class painted on a top-level <hr> that lies inside the current
  // selection (styled in style.css). Selection and copy use the browser's
  // own engine in hybrid and preview mode alike; the <hr> box has only a
  // painted border (zero height), so the browser's native selection
  // highlight is invisible on it -- this class is the one visual cue, and
  // it applies in both modes. Named here so the create/toggle/strip sites
  // (the selection listener, the change hash, the turndown clone) cannot
  // drift apart.
  const HR_SELECTED_CLASS = "nb-hr-selected";
  // The hybrid-only rule wrapper and its two caret hosts. The wrapper is
  // chrome (unwrapped by the serializer and the change key); the hosts are
  // chrome too (removed); the inner <hr> is the content and the identity.
  // How far a pointer may travel on the rule line before the gesture is a
  // drag-selection of the whole line rather than a click.
  const RULE_DRAG_PX = 4;
  const RULE_WRAPPER_CLASS = "nb-rule";
  const RULE_WRAPPER_SELECTOR = "." + RULE_WRAPPER_CLASS;
  const RULE_FILL_CLASS = "nb-rule-fill";
  const RULE_FILL_SELECTOR = "." + RULE_FILL_CLASS;
  /* The trailing zero-width text node. It exists only to give `---|` a
   * caret box: an element offset after a full-width inline-block resolves
   * to no box, so nothing paints there. Chrome, not content. */
  const RULE_END_CLASS = "nb-rule-end";
  const RULE_END_SELECTOR = "." + RULE_END_CLASS;
  /* The same at the line's start, so `|---` is a text position too: a
   * wrapper offset beside an inline-block has no box on either side. */
  const RULE_START_CLASS = "nb-rule-start";
  const RULE_START_SELECTOR = "." + RULE_START_CLASS;
  // Transient gesture-chrome class tokens, never content: the <hr> selection
  // highlight and the table-select rectangle classes (table-select.js). One
  // list, so every change-hash strip site cannot drift from the others.
  const CHROME_CLASS_TOKENS = [HR_SELECTED_CLASS, "nb-ts-range", "nb-ts-drag"];
  // Every class token that is painted state or editor state: the gesture
  // classes above, highlight.js's own marker, and the marker a fence
  // carries while it is open in its in-place editor. The authored
  // `language-*` class is content and stays; the token spans hljs builds
  // are unwrapped as chrome.
  const PLUGIN_EDITING_CLASS = "hybrid-plugin-editing";
  // The transient jump highlight viewer.js paints on a rendered todo span.
  // Chrome: ignored by the change hash and removed before a save.
  const TODO_FLASH_CLASS = "nb-todo-flash";
  // The app-owned inline todo marker span. Content with its own Turndown
  // rule; exempt from the raw-HTML and chrome paths (docs/architecture/todo-markers.md §5.1).
  const TODO_SPAN_SELECTOR = "span.nb-todo[data-nb-todo-state]";
  // The task-item marker hybrid adds when it repairs a native Enter split or
  // converts an item with the Task button. marked does not render it, so it
  // is editor state, never content: keying it made every newly created task
  // item read as a divergence on the next save and rebuilt the view.
  const CHROME_CLASSES = CHROME_CLASS_TOKENS.concat(
    [HLJS_CLASS, PLUGIN_EDITING_CLASS, "task-list-item", TODO_FLASH_CLASS]);
  // Attributes the viewer and the editing engine inject, never note content:
  // the editing flag, the captured fence language, the viewer's heading
  // slug, the authored id kept for serialization, and highlight.js state.
  // Read by the change hash and by the serialize strip alike (isChromeAttr).
  const CHROME_ATTRS = [
    "contenteditable", LANG_ATTR, SLUG_ATTR, RAW_ID_ATTR, HIGHLIGHTED_ATTR,
  ];
  // The UI elements the viewer injects into content: the copy button in a
  // fence and the fence's language chip.
  const CHROME_NODE_SELECTOR = ".code-copy-btn, .hybrid-lang-pill";
  // The heading that holds the hybrid caret, so style.css paints its level
  // badge (docs/ui/heading-level-options.md §9.3). Chrome, not content: the
  // data-hybrid- prefix makes isChromeAttr strip it from the change hash and
  // from the serialized note, so it never needs an entry in CHROME_ATTRS.
  const LEVEL_ATTR = "data-hybrid-level";
  // The two chrome-node outcomes (see chromeNodeKind): the whole node is
  // UI, or the element is paint around content that must be kept.
  const CHROME_REMOVE = "remove";
  const CHROME_UNWRAP = "unwrap";
  // The editing engine's own inline wrapper: a span with no class or id that
  // carries a font-size/font-weight declaration. normalizeEngineSpans clears
  // that style on the live DOM and marks the element, because a span is
  // serializable (Q21) and the wrapper must not be written as HTML.
  const ENGINE_SPAN_STYLE_RE = /(?:^|;)\s*(?:font-size|font-weight)\s*:/i;
  const ENGINE_SPAN_ATTR = "data-hybrid-engine-span";
  /* --- layout editor write path ------------------------------------ */
  // The layout editor reorders top-level blocks; its refusal is a typed
  // error so every domToMarkdown() caller aborts instead of falling back
  // to the whole-DOM serializer.
  class TopLevelReorderError extends Error {
    constructor(reason) {
      super("Top-level reorder refused: " + (reason || "unknown"));
      this.name = "TopLevelReorderError";
      this.reason = reason || "";
    }
  }

  const LAYOUT_ZERO_WIDTH = /\u200B/g;
  const LAYOUT_SPACE_RUN = /\s+/g;
  const LAYOUT_STRIP_SELECTOR =
    "ul,ol,input,[contenteditable=\"false\"],.code-copy-btn,.hybrid-lang-pill";
  const LAYOUT_PLUGIN_LABELS = {
    mermaid: "Mermaid",
    math: "Math",
    katex: "Math",
    dot: "Graphviz",
    graphviz: "Graphviz",
    wavedrom: "WaveDrom",
    svg: "SVG",
    "html-live": "Live HTML",
  };

  // Renderer identity, derived from the blocks registry so a new renderer
  // is covered by construction. The registry keys it on the renderer's
  // marker attribute, not its class, so authored HTML with the same class
  // stays raw HTML. Their rendered children change asynchronously (a lazy
  // bundle swaps an error box for a real container, an SVG renders later),
  // so the splice path hashes only the block's SOURCE, not its rendered
  // subtree.
  const PLUGIN_CONTAINER_SELECTORS = [];
  if (NB.blocks && NB.blocks.all) {
    for (const d of NB.blocks.all()) {
      const sel = NB.blocks.selectorFor(d);
      if (sel) PLUGIN_CONTAINER_SELECTORS.push(sel);
    }
  }
  const PLUGIN_CONTAINER_SELECTOR = PLUGIN_CONTAINER_SELECTORS.join(", ");
  // Structural content whose right-click keeps the app menu when the browser
  // owns spelling: these elements carry their own editing affordances, and
  // the native menu's spellcheck is only useful on plain prose. Plugin
  // containers are part of the list (SVG included), so every rendered block
  // behaves the same on right-click.
  const NATIVE_MENU_BLOCKED_SELECTOR =
    "table, thead, tbody, tr, td, th, pre, code, img, .hybrid-lang-pill, " +
    "[contenteditable=\"false\"]" +
    (PLUGIN_CONTAINER_SELECTOR ? ", " + PLUGIN_CONTAINER_SELECTOR : "");

  let active = false;       // hybrid mode currently on
  let activePath = null;    // path of the file being hybrid-edited
  let turndownSvc = null;   // lazily created TurndownService instance
  let savedRange = null;    // caret range captured when the context menu opens
  // The caret range captured when the emoji picker opens. The picker lives
  // in the edit bar (outside the editable region) and its search box takes
  // focus, which clears the contentEditable selection; a chosen emoji is
  // inserted back into this saved range.
  let savedEmojiRange = null;
  // The on-disk markdown baseline captured when hybrid enter()ed and
  // refreshed after each successful write. The save callers compare the
  // serialized DOM against this to make a no-op a non-write. It is the
  // baseline, NOT the current DOM: undo/redo change the DOM but must not
  // move this until a write lands.
  let sessionSource = "";
  // When hybrid is entered from a dirty source buffer, sessionSource holds
  // that carried markdown (so the splice path aligns with the DOM) while the
  // bytes on disk are the saved baseline. Non-null only for that case: the
  // no-op check then compares against the disk bytes instead of sessionSource.
  let diskBaseline = null;
  // The bytes of a save whose POST has not resolved yet: {path, content}
  // or null. The watcher can report our own write as an external change
  // while the request is in flight (the file changes before the promise
  // resolves), so the external-change handler compares against this and
  // never treats our own bytes as a conflict.
  let writeInFlight = null;
  // True while an exit save is running, so a second exit request cannot
  // serialize and POST the same bytes again or open a second prompt.
  let exitInFlight = false;
  // True while a serializer-failure discard is running its awaits, so a
  // second request cannot prompt again or tear down a changed session.
  let discardInFlight = false;
  // One exit flow at a time (dialog wait + discard GET included), so a
  // second Close/Save/tab switch cannot serialize, POST or open a dialog
  // while the first waits. Incremented by exit() in its synchronous head;
  // a flow captured at entry is stale after a teardown.
  let exitFlow = false;
  let exitFlowEpoch = 0;
  let sessionEpoch = 0;
  // Saved selection/range to restore after endExitFlow() when the flow
  // leaves the session active (Keep editing, refused/displaced dialog, a
  // failed discard).
  let exitFlowRestore = null;
  // True while the exit dialog or a discard holds the session; armAutosave
  // and flushAutosave refuse so no save lands under the dialog.
  let autosaveSuspended = false;
  // An external change seen while exitFlow/autosaveSuspended deferred its
  // prompt and re-render until endExitFlow() releases the flow.
  let pendingExternalChange = null;
  // The serialization of the DOM as it was at enter() time (and after
  // each successful write). The no-op comparison targets this rather
  // than sessionSource's raw bytes so a clean save on a file the
  // serializer canonicalizes (trailing blank line, bullet marker) still
  // skips: the DOM did not change, so nothing should be written.
  let sessionSerialized = "";
  // The ordered top-level blocks of sessionSource, from marked's Lexer:
  // [{type, raw}]. `raw`s are the original source bytes and their
  // concatenation is exactly sessionSource, including the `space` and
  // `html` tokens that carry blank-line runs and comments. null when the
  // source cannot be lexed or the raws do not reassemble it (fail closed).
  let sourceBlocks = null;
  // One entry per top-level ELEMENT child of #viewer-content, in order:
  // {tokenIndex, hash}. Built after enter-time normalization. The splice
  // path is valid only when the current element count matches this array
  // exactly, so any structural edit (add/delete/reorder/undo/redo that
  // changes the element count) fails closed to the whole-DOM serializer.
  let blockHashes = null;
  // Count of root-level non-element children (#text and comments) at
  // baseline time. They have no top-level block of their own, so the
  // splice cannot emit a newly added one; a changed count fails the
  // splice closed to the whole-DOM serializer.
  let rootAuxBaseline = 0;
  // Cached saved-key split of sourceBlocks for the layout write path.
  let layoutBaselineCache = null;
  // The rule press awaiting its mouseup decision: {hr, y, shiftKey}
  // or null. A press on a rule must not preventDefault (that
  // would cancel the browser's drag-selection); it is repaired with
  // placeCaretForRule on mouseup only when the gesture did not become a
  // selection. See onContentMouseDown / onContentMouseUp.
  let pendingRuleClick = null;
  // The editing caret captured on a press on a task checkbox. Clicking a
  // checkbox must only toggle it: Firefox also parks the caret on the
  // checkbox, moving the user's insertion point. Captured on mousedown,
  // put back after the toggle fires (see onCheckboxChange).
  let savedCheckboxRange = null;
  // True when the current gesture pressed a copy button inside a fence:
  // the clipboard fallback steals focus, and that focusout must not be
  // mistaken for "the user left the editor".
  let copyButtonPress = false;
  // True while focusCodeEnd() hands the caret back from the language chip.
  // Chromium focuses the note root rather than the nested <pre>, so the
  // chip's focusout reaches the commit handler; that move is not the user
  // leaving the editor and must not commit the block.
  let langChipReturn = false;
  // The rules carrying HR_SELECTED_CLASS as of the last selectionchange,
  // so the class is touched only when the selected set actually changes
  // (selectionchange fires many times during one drag).
  let selectedRuleSet = null;
  // The heading carrying LEVEL_ATTR as of the last selectionchange, so the
  // attribute is written only when the caret moves between headings.
  let levelHead = null;
  // --- input origin ---------------------------------------------------
  // iOS Safari voice dictation inserts text with no keydown and no
  // composition events, as many small insertText events (and "" ones),
  // and WebKit re-reads the selection and the text before the caret for
  // every one of them (docs/research/ios-safari-dictation-contenteditable.md).
  // Hybrid must therefore know whether an input event came from the
  // keyboard before it may rewrite the DOM. A keydown arms a token, an
  // input consumes it.
  // How long a keydown can stand for the input event it produces. The
  // engine queues that input behind the keydown, and on a loaded phone the
  // gap runs into the tens of milliseconds, so the window is bounded in
  // hundreds, not one task: too short classifies ordinary typing as
  // dictation, too long lets a key that inserts nothing stand in for a
  // dictated chunk. A paste/drop shares the same window.
  const INPUT_ORIGIN_WINDOW_MS = 300;
  // True between a keydown that edits the note and its input event.
  let keyboardInputPending = false;
  // True between a beforeinput that declared a paste/drop and its input: a
  // context-menu Paste or a drop has no chord to arm the token.
  let explicitEditPending = false;
  let inputOriginTimer = null;
  // True between compositionstart and compositionend on the note.
  let composing = false;
  // True between compositionend and the commit input that some engines
  // report AFTER it (Safari, Firefox), with isComposing false and no
  // keydown. The commit is the composition's own edit, not dictation.
  let compositionCommitPending = false;
  let compositionCommitTimer = null;
  // True while a non-keyboard input stream (iOS dictation) is running.
  let nonKeyboardInput = false;
  // The deferred root-text wrap armed by a focusout (see scheduleRootTextWrap).
  let rootTextWrapTimer = null;
  // HTML comment nodes encountered while preparing the current clone,
  // indexed by the COMMENT_SENTINEL placeholder that stands in for each.
  // Reset at the start of every clone preparation; read back by
  // postProcessMarkdown in the same synchronous serialization call.
  let commentStash = [];

  function ensureTurndown() {
    if (turndownSvc) return turndownSvc;
    if (!window.TurndownService) return null;
    turndownSvc = new window.TurndownService({
      headingStyle: "atx",
      bulletListMarker: "-",
      codeBlockStyle: "fenced",
      emDelimiter: "*",
      strongDelimiter: "**",
      linkStyle: "inlined",
    });
    if (window.TurndownPluginGfm && window.TurndownPluginGfm.gfm) {
      turndownSvc.use(window.TurndownPluginGfm.gfm);
    }
    // Round-trip [[wikilinks]]: viewer.js renders them as
    // <a data-wikilink>. Without this rule turndown would emit a normal
    // [text](href) link; with it, the original [[Target|label]] form is
    // preserved so a WYSIWYG edit doesn't rewrite internal links.
    turndownSvc.addRule("wikilink", {
      filter: (node) =>
        node.nodeName === "A" && node.getAttribute("data-wikilink") === "1",
      replacement: (content, node) => {
        const target = node.getAttribute("href") || "";
        return "[[" + target + (content === target ? "" : "|" + content) + "]]";
      },
    });
    // An UNRESOLVED [[wikilink]] is marked with data-wikilink-raw (the
    // renderer emits a <span>, the live input rule an <a>) and holds the
    // raw literal as its text. Turndown's text escaper would turn that
    // into "\[\[...\]\]", so emit the literal verbatim here; the saved
    // bytes match the source.
    turndownSvc.addRule("wikilink-raw", {
      filter: (node) => node.getAttribute &&
        node.getAttribute("data-wikilink-raw") === "1",
      replacement: (content, node) => node.textContent,
    });
    // Preserve blank lines, but as plain Markdown. Turndown's built-in
    // `blank` rule already leaves table structure and void children
    // alone (isBlank exempts A/TABLE/... and hasVoid), and <p>/<div>
    // are handled by the paragraph rule below, so the only rule hybrid
    // needs is the paragraph override.
    //   1. An empty block (only <br> or whitespace) emits a blank line
    //      -- never an HTML tag. The notebook is Markdown; writing
    //      <p><br></p> into it would leak presentation HTML into the
    //      user's source. An empty block becomes "\n\n", which join()
    //      collapses so a run of empty blocks saves as a single blank
    //      line. That matches what Markdown and marked can represent:
    //      marked collapses consecutive blank lines on render, so extra
    //      ones carry no meaning anyway. (<div> matters too because a
    //      real browser's contentEditable inserts <div><br></div> when
    //      the user presses Enter, even when the surrounding content is
    //      <p>-based.)
    //   2. A block whose children are all VOID elements (an <img>, a
    //      checkbox <input>, a rule) has empty textContent too but is
    //      NOT blank: its content is real (turndown converts the void
    //      children in `content`), so it must emit that content rather
    //      than the blank-line replacement -- otherwise a standalone
    //      image paragraph is silently dropped on save. <br> is
    //      deliberately NOT in the set: it is how a real browser's
    //      contentEditable marks an EMPTY block, and those must keep
    //      saving as blank lines.
    turndownSvc.addRule("paragraph", {
      filter: ["p", "div"],
      replacement(content, node) {
        if (isEmptyParagraphBlock(node)) return "\n\n";
        return "\n\n" + content + "\n\n";
      },
    });
    // Authored raw HTML blocks: emit the element's own outerHTML instead
    // of letting turndown unwrap it to its text. The block is stashed and
    // replaced by a sentinel so the Markdown clean-up passes never touch
    // the literal markup (see postProcessMarkdown). A marked top-level
    // block keeps the "\n\n" form; a block nested in a quote, list,
    // heading, or cell goes through the inline rule below.
    turndownSvc.addRule("raw-html-block", {
      filter: (node) => node.nodeType === 1 && node.getAttribute &&
        node.getAttribute(RAW_HTML_ATTR) === "1",
      replacement: (content, node) => "\n\n" + stashRawHtml(node) + "\n\n",
    });
    // A table cell's own pipes are escaped here, AFTER turndown has
    // converted the cell: GFM ends the cell at an unescaped pipe (a code
    // span included), so a bare pipe adds a column on reload. Escaping the
    // text node instead does not work -- turndown would double the
    // backslash. Reproduces the GFM plugin's pipe-wrapped cell output, and
    // is added after the plugin so the last rule wins.
    turndownSvc.addRule("tablecell", {
      filter: ["th", "td"],
      replacement: (content, node) => {
        const index = Array.from(node.parentNode.childNodes).indexOf(node);
        const prefix = index === 0 ? "| " : " ";
        // Authored markup in this cell was stashed as a plain sentinel;
        // retag it so its restored bytes are escaped too.
        const body = escapeCellPipes(content)
          .split(RAW_HTML_SENTINEL).join(RAW_HTML_CELL_SENTINEL)
          .split(COMMENT_SENTINEL).join(COMMENT_CELL_SENTINEL);
        return prefix + body + " |";
      },
    });
    // Authored HTML that Markdown cannot express, added LAST so it
    // outranks the built-in rules and the paragraph override: a sized
    // image, a targeted link, an inline formatting tag, and a block
    // nested in a quote, list, heading, or cell. The replacement has no
    // surrounding newline, so "press <kbd>Ctrl</kbd> and" stays one
    // paragraph. The app's own markers keep their own rule (see
    // isAuthoredRawElement).
    turndownSvc.addRule("raw-html-inline", {
      filter: (node) => isAuthoredRawElement(node),
      replacement: (content, node) => stashRawHtml(node),
    });
    // List category: the title span writes back as the standard bold
    // `**-- Title --**` run. Escape the inline punctuation that would
    // otherwise split the bold run, so a reload reconstructs one text node
    // and the category still matches.
    turndownSvc.addRule("list-category", {
      filter: (node) => node.nodeName === "SPAN" &&
        node.getAttribute("data-nb-list-category") === "1",
      replacement: (content, node) => {
        // Escape ASCII punctuation so emphasis and autolinks inside the
        // title cannot split the bold run; `<`/`>` stay for the existing
        // entity pass (`&lt;x&gt;`), and marked unescapes the rest back to
        // the same text node on reload.
        const title = (node.textContent || "")
          .replace(/[!-/:-;=?-@\[-`{-~]/g, "\\$&");
        return "**-- " + title + " --**";
      },
    });
    // Todo markers are inline spans owned by the renderer. Registered LAST
    // so it outranks the paragraph and raw-HTML rules (addRule unshifts).
    // Emits the inline `{{STATE: text}}` marker with no surrounding newlines;
    // an empty span drops to "".
    turndownSvc.addRule("todo-inline", {
      filter: (node) => node.nodeType === 1 && node.tagName === "SPAN" &&
        node.hasAttribute("data-nb-todo-state"),
      replacement: (content, node) => {
        const state = String(node.getAttribute("data-nb-todo-state") || "")
          .toLowerCase() === "done" ? "DONE" : "TODO";
        const text = collapseTodoWhitespace(todoText(node.childNodes));
        if (!text) return "";
        return "{{" + state + ": " + escapeTodoText(text) + "}}";
      },
    });
    // An EMPTY heading ("##" with no text yet) is handled in
    // domToMarkdown, not here: turndown's isBlank() check runs before any
    // added rule, so the fix must happen on the clone. See that method.
    return turndownSvc;
  }

  /* Flatten a todo span's children into plain text: text nodes contribute
   * their value, <br> one space, and a block boundary a space before and
   * after its own text. Never raw textContent: <br> and block boundaries
   * would then contribute no characters. */
  function todoText(nodes) {
    let out = "";
    for (const child of nodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        out += child.nodeValue;
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        if (child.tagName === "BR") { out += " "; continue; }
        const block = BLOCK_BOUNDARY_TAGS.has(child.tagName);
        if (block) out += " ";
        out += todoText(child.childNodes);
        if (block) out += " ";
      }
    }
    return out;
  }

  function collapseTodoWhitespace(text) {
    return String(text)
      .replace(COLLAPSIBLE_SPACE_RE, " ")
      .replace(/^ +| +$/g, "");
  }

  function escapeTodoText(text) {
    if (NB.todoMarkers && NB.todoMarkers.escapeText) {
      return NB.todoMarkers.escapeText(text);
    }
    return String(text)
      .replace(/\\/g, "\\\\")
      .replace(/\}/g, "\\}")
      .replace(/\|/g, "\\|");
  }

  /* Clear the viewer's transient todo jump highlight from the live DOM. */
  function clearTodoFlash() {
    if (!viewerContentEl) return;
    viewerContentEl.querySelectorAll("." + TODO_FLASH_CLASS)
      .forEach((el) => el.classList.remove(TODO_FLASH_CLASS));
  }

  function isActive() { return active; }

  /* --- DOM <-> Markdown helpers ----------------------------------- */

  /* True when a <p>/<div> holds no text and no void content, i.e. it is an
   * empty block (the browser's own Enter artifact) rather than authored
   * content. Such a block saves as a blank line. */
  function isEmptyParagraphBlock(node) {
    if (!node.querySelector) return true;
    if (node.textContent.trim()) return false;
    return !node.querySelector(EMPTY_BLOCK_VOID_SELECTOR);
  }

  /* True for an element the note's author wrote as HTML that Markdown
   * cannot express and that no app rule owns. Provenance is the marker
   * set by markRawHtmlBlocks at render time: a clipboard wrapper or an
   * engine span is unmarked and is unwrapped by Turndown's default (Q9).
   * A marked raw block (data-hybrid-raw-html) and both wikilink forms are
   * excluded so each keeps its own rule. */
  function isAuthoredRawElement(node) {
    if (node.nodeType !== Node.ELEMENT_NODE || !node.tagName) return false;
    if (node.hasAttribute("data-nb-list-category")) return false;
    if (node.closest && node.closest(TODO_SPAN_SELECTOR)) return false;
    if (!node.hasAttribute(AUTHORED_ATTR)) return false;
    if (node.hasAttribute(RAW_HTML_ATTR)) return false;
    if (node.hasAttribute("data-wikilink-raw") ||
        node.hasAttribute("data-wikilink")) return false;
    // An EMPTY <div> is the browser's own Enter artifact, never authored
    // markup; the paragraph rule owns it and emits a blank line.
    if (node.tagName === "DIV" && isEmptyParagraphBlock(node)) return false;
    return true;
  }

  /* Stash an authored element's chrome-stripped markup and return the
   * sentinel that stands in for it. The strip runs on a CLONE: removing
   * contenteditable from a live atomic block would re-open it to the caret
   * mid-save. The raw-block marker identifies the element to the block
   * rule, so the strip leaves it on the tree; it is dropped here. */
  function stashRawHtml(node) {
    const clone = node.cloneNode(true);
    // Strip while the authored markers are still on the clone: the strip's
    // attribute filter needs them to know these attributes are content.
    stripHybridChrome(clone);
    clone.removeAttribute(RAW_HTML_ATTR);
    clone.removeAttribute(AUTHORED_ATTR);
    clone.querySelectorAll("[" + RAW_HTML_ATTR + "],[" + AUTHORED_ATTR + "]")
      .forEach((el) => {
        el.removeAttribute(RAW_HTML_ATTR);
        el.removeAttribute(AUTHORED_ATTR);
      });
    return RAW_HTML_SENTINEL + (rawHtmlStash.push(clone.outerHTML) - 1);
  }

  /* True for inline code -- a <code> that is not inside a <pre>. The
   * fenced path owns its source through NB.blocks.restoreForMarkdown
   * and turndown's fencedCodeBlock rule; only inline code needs the
   * whitespace placeholder below. */
  function isInlineCode(code) {
    return !code.closest("pre");
  }

  /* Swap each space in a whitespace-only inline <code> for
   * CODE_SPACE_SENTINEL before turndown runs. Turndown's
   * collapseWhitespace deletes a whitespace-only text node before any
   * rule runs (vendor turndown.browser.js, collapseWhitespace -> remove),
   * so the spaces inside `   ` are otherwise unrecoverable. Code with
   * real content is left untouched; pre > code is never touched. Tabs
   * and other whitespace are left as-is: only the space run is the case
   * turndown cannot represent. */
  function placeholderInlineCodeSpaces(root) {
    root.querySelectorAll("code").forEach((code) => {
      if (!isInlineCode(code)) return;
      if (code.textContent.trim()) return;
      const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        node.nodeValue = node.nodeValue.split(" ")
          .join(CODE_SPACE_SENTINEL);
      }
    });
  }

  /* True when a list item has nothing beside its marker: no void child
   * (image, checkbox, embedded frame) and only whitespace once the
   * zero-width-space placeholder addListPlaceholders inserts is
   * removed. <br> counts as empty (the browser's empty-line marker), so
   * it is a void child for the purpose of "is there content"; only the
   * truly empty item gets the sentinel. */
  function isEmptyListItem(li) {
    if (li.querySelector(EMBEDDED_CONTENT_SELECTOR)) return false;
    return li.textContent.replace(/\u200B/g, "").trim() === "";
  }

  /* Give an empty list item the EMPTY_LIST_ITEM_SENTINEL in the clone.
   * Turndown's isBlank() drops an empty <li> (or one holding only the
   * ZWS placeholder) before the listItem rule can emit its marker, so
   * the "1." / "-" line silently vanished on save. LI is deliberately
   * not in BLANK_RULE_EXEMPT_TAGS: an empty cell is content, an empty
   * list item is a marker. domToMarkdown rewrites the emitted marker
   * line back to just the marker.
   *
   * The browser marks an empty list item with a `<br>` line box (Chrome
   * does this on Enter). Left in, turndown sees a non-blank item and
   * emits "-     \n    \n" -- trailing spaces and a stray indented line,
   * the garbage the owner sees after pressing Enter on a list. Strip the
   * line box (and any whitespace-only text) first: an empty item is a
   * marker, nothing else. */
  function markEmptyListItems(root) {
    root.querySelectorAll("li").forEach((li) => {
      // A checkbox-only task item is not "empty" (isEmptyListItem sees the
      // input), but it needs a trailing space: "-   [ ]" without one is
      // literal text to marked, while "-   [ ] " re-renders a checkbox.
      // The placeholder is invisible and removed before the text-node
      // write, so it never reaches the note.
      const cb = taskCheckboxOf(li);
      if (cb && li.textContent.replace(/\u200B/g, "").trim() === "") {
        li.querySelectorAll("br").forEach((br) => br.remove());
        cb.after(document.createTextNode(EMPTY_TASK_SENTINEL));
        return;
      }
      if (!isEmptyListItem(li)) return;
      li.querySelectorAll("br").forEach((br) => br.remove());
      li.appendChild(document.createTextNode(EMPTY_LIST_ITEM_SENTINEL));
    });
  }

  /* Unwrap the <p> around a loose list item's task checkbox in the clone,
   * so turndown's gfm taskListItems rule (checkbox's parent must be the
   * <li>) sees it. A loose item is <li><p><input> text</p></li>; the
   * rewrite produces the tight <li><input> text</li> that serializes as
   * "- [x] text". Only items that actually own a checkbox are touched. */
  function normalizeLooseTaskItems(root) {
    root.querySelectorAll("li > p").forEach((p) => {
      const cb = p.querySelector(':scope > input[type="checkbox"]');
      if (!cb) return;
      const li = p.parentElement;
      while (p.firstChild) li.insertBefore(p.firstChild, p);
      p.remove();
    });
  }

  /* Give an empty blockquote a sentinel in the clone so it survives as
   * ">". Turndown drops an empty <blockquote> entirely (verified:
   * conv("<blockquote></blockquote>") === ""), which loses the marker --
   * unlike an empty heading ("##") or an empty list item ("-"), which
   * keep theirs. By the owner's model a ">" line with zero words is a
   * valid block and must round-trip. The sentinel sits inside a <p> so
   * the quote's own paragraph rule produces "> <sentinel>"; postProcess
   * rewrites that to ">".
   *
   * A blockquote is "empty" only when it has NO child ELEMENTS: a nested
   * <blockquote> (""> >" -- the inner empty level), a list, or a fence is
   * content, and wiping it to a bare sentinel would collapse the nesting.
   * Only a truly bare quote (text or nothing inside) gets the sentinel. */
  function markEmptyBlockquotes(root) {
    root.querySelectorAll("blockquote").forEach((bq) => {
      // A nested quote, list, or fence is content, not an empty marker:
      // wiping it to a sentinel would collapse the nesting (""> >"" -> ">").
      // A bare <p> (often the emptied quote's own paragraph, or the empty
      // paragraph a browser leaves) is NOT structure -- it is the thing
      // being emptied -- so it does not block the sentinel.
      if (bq.querySelector("blockquote,ul,ol,pre,table,img,hr,canvas,svg,iframe")) return;
      if (bq.textContent.replace(/\u200B/g, "").trim()) return;
      const p = document.createElement("p");
      p.appendChild(document.createTextNode(EMPTY_QUOTE_SENTINEL));
      while (bq.firstChild) bq.removeChild(bq.firstChild);
      bq.appendChild(p);
    });
  }

  /* Normalize every table in the turndown clone so turndown-plugin-gfm
   * serializes it as a GFM table instead of keeping it as raw HTML.
   *
   * The plugin's `table` rule fires only when `isHeadingRow(table.rows[0])`
   * is true: the first row's parent must be a <thead>, or the row must be
   * the first child of the table / first <tbody> AND every cell a <th>
   * (vendor turndown-plugin-gfm.browser.js:100-110). Anything else is
   * `keep`d as raw <table>, which would write HTML into the Markdown file.
   * marked passes a raw <table> in a note straight through, and a table
   * built in the DOM can lack a header, so the clone must be rebuilt into
   * exactly the shape the rule accepts:
   *
   *   - a <caption> has no GFM representation; its words are kept as a
   *     paragraph before the table rather than dropped,
   *   - <colgroup>/<col> are width hints GFM cannot hold and are dropped,
   *   - all rows are collected in document order (a <tfoot> is not emitted
   *     before the body by the rebuild), the first becomes an all-<th>
   *     header inside a leading <thead>, the rest a single <tbody>,
   *   - a table with no rows is removed: GFM cannot represent it, and an
   *     empty <table> makes the plugin dereference `rows[0].parentNode`
   *     and throw (which would break every save, including the enter-time
   *     baseline).
   *
   * Only the CLONE is touched, so the live editable DOM is unchanged, and
   * NB.blocks.restoreForMarkdown runs afterwards to replace any table
   * living inside a plugin container with its fence. */
  function normalizeTablesForGfm(root) {
    // GFM rows are single lines, so a <br> inside a cell has no Markdown
    // representation. Turndown's default "  \n" would split the row and
    // the table would no longer parse on reload; writing the tag back
    // would put presentation HTML in the note. Flatten a line break in a
    // cell with text to a space, and empty a cell that holds only <br>s
    // so it serializes as "|  |".
    root.querySelectorAll("th,td").forEach((cell) => {
      // Authored raw HTML and plugin source are restored verbatim; never
      // rewrite a cell inside them.
      if (cell.closest("[" + RAW_HTML_ATTR + "]")) return;
      if (PLUGIN_CONTAINER_SELECTOR &&
          cell.closest(PLUGIN_CONTAINER_SELECTOR)) return;
      const breaks = cell.querySelectorAll("br");
      if (!breaks.length) return;
      if (cell.textContent.trim()) {
        breaks.forEach((br) =>
          br.replaceWith(document.createTextNode(" ")));
        return;
      }
      if (cell.querySelector(EMBEDDED_CONTENT_SELECTOR + ",pre,table")) return;
      breaks.forEach((br) => br.remove());
    });
    root.querySelectorAll("table").forEach((table) => {
      const caption = table.querySelector("caption");
      if (caption && caption.textContent.trim()) {
        const p = document.createElement("p");
        p.textContent = caption.textContent.trim();
        table.parentNode.insertBefore(p, table);
      }
      table.querySelectorAll("caption,colgroup,col").forEach((el) => el.remove());
      const rows = Array.from(table.rows);
      if (!rows.length) {
        // No cells to serialize; an empty table would throw inside the
        // plugin. Removing it loses nothing.
        table.remove();
        return;
      }
      const header = rows[0];
      Array.from(header.cells).forEach((c) => {
        if (c.tagName === "TH") return;
        const th = document.createElement("th");
        while (c.firstChild) th.appendChild(c.firstChild);
        c.replaceWith(th);
      });
      // Rebuild as <thead> + <tbody>. The header's parent is now thead,
      // so isHeadingRow() takes its THEAD branch, and the body rows sit
      // in a tbody whose previous sibling is a NON-empty thead so they
      // are not mistaken for a header (isFirstTbody would reject it).
      const thead = document.createElement("thead");
      const tbody = document.createElement("tbody");
      thead.appendChild(header);
      rows.slice(1).forEach((row) => tbody.appendChild(row));
      while (table.firstChild) table.removeChild(table.firstChild);
      table.appendChild(thead);
      table.appendChild(tbody);
    });
  }

  /* Strip the editor's own chrome from a CLONE. Never call it on the live
   * DOM: removing contenteditable from an atomic block would re-open it to
   * the caret mid-save, and restoring an authored id would rewrite the live
   * outline's anchors.
   *
   * One definition, so the whole-DOM serializer and both raw-HTML emit
   * paths cannot disagree about what is chrome. An authored id is restored
   * (it is content); the rest is bookkeeping, UI, or painted state: the
   * viewer's heading id and slug, the fence chip and copy button, the
   * editing attributes, the highlight.js state, and the caret and gesture
   * placeholders. */
  function stripHybridChrome(root) {
    const scope = [root].concat(Array.from(root.querySelectorAll("*")));
    // An authored id (data-nb-id) is content: restore it and drop the
    // marker. A viewer-assigned heading id (data-nb-slug with no authored
    // marker) is bookkeeping and must never reach the note.
    const authoredId = new Set();
    scope.forEach((el) => {
      if (!el.hasAttribute(RAW_ID_ATTR)) return;
      authoredId.add(el);
      el.id = el.getAttribute(RAW_ID_ATTR);
      el.removeAttribute(RAW_ID_ATTR);
    });
    scope.forEach((el) => {
      if (!HEADING_TAG_RE.test(el.tagName)) return;
      if (!el.hasAttribute(SLUG_ATTR)) return;
      if (!authoredId.has(el)) el.removeAttribute("id");
      el.removeAttribute(SLUG_ATTR);
    });
    // The chrome NODES, by the decision the change hash also makes: UI and
    // editing artifacts (the fence language chip, the copy button, a caret
    // line box) are removed; engine paint around real words (an hljs token
    // span, the engine's merged-text wrapper) is unwrapped so the words
    // survive. highlight.js and the engine act on the live DOM, so this
    // must run before the rules see the tree.
    scope.forEach((el) => {
      const chrome = chromeNodeKind(el);
      if (chrome === CHROME_REMOVE) el.remove();
      else if (chrome === CHROME_UNWRAP) {
        el.replaceWith(...Array.from(el.childNodes));
      }
    });
    // The injected attributes and the painted class tokens.
    scope.forEach((el) => {
      for (const name of Array.from(el.attributes, (a) => a.name)) {
        // Both authored-raw markers stay on the TREE while Turndown routes
        // each element to its own rule; the emit path removes them from
        // the clone it stashes, so neither is ever written.
        if (name === RAW_HTML_ATTR || name === AUTHORED_ATTR) continue;
        if (!isChromeAttr(el, name)) continue;
        el.removeAttribute(name);
      }
      const cls = el.getAttribute("class");
      if (cls === null) return;
      const rest = withoutChromeClasses(cls);
      if (rest === cls) return;
      if (rest) el.setAttribute("class", rest);
      else el.removeAttribute("class");
    });
    // The zero-width placeholder keeps an empty list item's marker
    // rendered; it is invisible and meaningless in the note.
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.nodeValue.indexOf(ZERO_WIDTH_SPACE) === -1) continue;
      node.nodeValue = node.nodeValue.split(ZERO_WIDTH_SPACE).join("");
    }
  }

  /* Run every pre-turndown pass over a clone (or a one-element container):
   * strip viewer chrome and editing artifacts, protect the whitespace
   * that turndown would otherwise delete, mark empty headings and list
   * items, force tables into GFM shape, and restore plugin fences. The
   * whole-DOM fallback and the per-block splice serializer share this, so
   * an edited block is emitted by exactly the same rules as a full
   * serialization would have used. */
  function prepareTurndownClone(clone) {
    rawHtmlStash = [];
    stripHybridChrome(clone);
    // Fold text the browser parked between </code> and the chip back into
    // the code element (turndown's fenced rule reads <code> only).
    clone.querySelectorAll("pre").forEach((pre) => {
      const code = pre.querySelector("code");
      if (!code) return;
      const doc = pre.ownerDocument || document;
      Array.from(pre.childNodes).forEach((n) => {
        if (n === code) return;
        if (n.nodeType === Node.TEXT_NODE) {
          code.appendChild(n);
        } else if (n.nodeType === Node.ELEMENT_NODE && n.tagName === "BR") {
          code.appendChild(doc.createTextNode("\n"));
          n.remove();
        }
      });
    });
    // Preserve a whitespace-only inline <code>   </code> by standing the
    // NUL-prefixed sentinel in for each space before turndown's
    // collapseWhitespace can delete the text node. Restored by
    // postProcessMarkdown.
    placeholderInlineCodeSpaces(clone);
    // An EMPTY heading ("##" with no text yet) must keep its marker.
    // Turndown's built-in isBlank() applies the blank rule to an
    // all-whitespace heading BEFORE any added rule runs, dropping the
    // element entirely -- so entering hybrid mode and saving without
    // touching anything silently deleted a "##" line from the note. Give
    // such a heading a unique sentinel child in the CLONE so isBlank()
    // is false; the normal heading rule then emits "## <sentinel>", which
    // is turned back into "##" below. A sentinel (not a bare ZWS) is used
    // so the rewrite can target EXACTLY the heading line and never touch
    // a "## " line inside a code fence or plugin source.
    clone.querySelectorAll("h1,h2,h3,h4,h5,h6").forEach((h) => {
      if (!h.textContent.trim()) {
        h.appendChild(document.createTextNode(EMPTY_HEADING_SENTINEL));
      }
    });
    // An EMPTY list item ("-" with nothing after it, or one holding only
    // the ZWS placeholder) needs the same treatment: isBlank() would drop
    // the item and its marker. A distinct sentinel is used so the emitted
    // marker line can be rewritten to just the marker.
    markEmptyListItems(clone);
    // Turndown's gfm taskListItems rule only fires when the checkbox is a
    // DIRECT child of the <li>. A loose list (blank lines between items)
    // makes marked wrap the item content in a <p>, so a task item there
    // would serialize without its [ ]/ [x] marker. Unwrap that <p> in the
    // clone so the task marker survives; the visible DOM is untouched.
    normalizeLooseTaskItems(clone);
    // An emptied blockquote must keep its ">" marker; turndown would
    // otherwise drop the element. See markEmptyBlockquotes.
    markEmptyBlockquotes(clone);
    // Make every table serialize as a GFM table: turndown keeps a table
    // with no <th> heading row (or a <caption>/<colgroup>/<tfoot> shape)
    // as raw HTML, and a raw <table> in the source would otherwise leak
    // HTML into the note. See normalizeTablesForGfm.
    normalizeTablesForGfm(clone);
    // Round-trip every registered plugin block (mermaid / wavedrom /
    // katex / graphviz / html-live) back to its fenced source. The
    // registry owns the container + error-box shapes, so a new renderer
    // cannot be silently dropped from this data-loss-critical path.
    if (NB.blocks && NB.blocks.restoreForMarkdown) {
      NB.blocks.restoreForMarkdown(clone);
    }
    // Replace surviving HTML comment nodes (which turndown's process()
    // ignores, dropping them) with restorable placeholders. Runs late so
    // only comments the note still carries are stashed. See stashComments.
    stashComments(clone);
  }

  /* Turndown a prepared clone into a string. Turndown's bundled
   * postProcess() trims trailing whitespace from its final output, which
   * would silently drop blank lines the user added at the end of a note
   * (whether they live in <p>, <div>, or bare <br> elements -- a real
   * browser's contentEditable produces all three). postProcess is a
   * module-scoped closure that cannot be overridden on the instance, so
   * instead append a non-whitespace sentinel text node as the clone's
   * LAST child: the trim then can't eat anything before it. Run the
   * conversion, cut the sentinel off. */
  function turndownPrepared(td, clone) {
    clone.appendChild(document.createTextNode(SAVE_SENTINEL));
    let md = td.turndown(clone);
    const cut = md.indexOf(SAVE_SENTINEL);
    if (cut >= 0) md = md.slice(0, cut);
    return md;
  }

  /* Undo the pre-turndown sentinels and strip the editing artifacts from
   * a serialized block: the zero-width-space list placeholder, the empty
   * heading sentinel, the empty list-item sentinel, and the inline-code
   * space sentinel. Shared by the whole-DOM fallback and the splice path
   * so both emit identical bytes for the same element. */
  function postProcessMarkdown(md) {
    // Strip the zero-width-space placeholder we inject into empty list
    // items (see ensureListMarker) so it never leaks into the saved
    // markdown. A bare ZWS text node is invisible and meaningless.
    md = md.replace(/\u200B/g, "");
    // An empty ATX heading was given EMPTY_HEADING_SENTINEL so turndown
    // would not drop it; the heading rule emits "## <sentinel>". Remove
    // the sentinel and the separating space, restoring exactly "##".
    md = md.split(" " + EMPTY_HEADING_SENTINEL).join("");
    md = md.split(EMPTY_HEADING_SENTINEL).join("");
    // An empty list item was given EMPTY_LIST_ITEM_SENTINEL; the listItem
    // rule emits "<padding><marker><padding><sentinel>". Match the whole
    // line at any indent so flat, nested, and blockquoted items all
    // rewrite to just their marker (the leading whitespace and marker are
    // kept, the sentinel and the padding around it dropped). Ordered
    // markers are "<n>.", which marked and turndown both use.
    md = md.replace(
      new RegExp("^(\\s*(?:>[ \\t]*)*)([-*+]|\\d+[.)])[ \\t]*" +
        EMPTY_LIST_ITEM_SENTINEL + "[ \\t]*$", "gm"), "$1$2");
    md = md.split(EMPTY_LIST_ITEM_SENTINEL).join("");
    // A checkbox-only task item needed a trailing space to re-render as a
    // checkbox; the sentinel stood in for it (see markEmptyListItems).
    md = md.split(EMPTY_TASK_SENTINEL).join(" ");
    // An emptied blockquote was given EMPTY_QUOTE_SENTINEL inside a <p>;
    // the blockquote rule emits "> <sentinel>". Collapse that to just ">"
    // so the marker survives, then sweep any stray sentinel. The
    // "> " form is matched (not a bare split) so a real ">" inside quote
    // text is left alone.
    md = md.split("> " + EMPTY_QUOTE_SENTINEL).join(">");
    md = md.split(EMPTY_QUOTE_SENTINEL).join("");
    // Restore the spaces preserved inside a whitespace-only inline code.
    md = md.split(CODE_SPACE_SENTINEL).join(" ");
    // Escape literal "<tag>" / "&entity;" text that turndown leaves
    // unescaped (its escape table has no rule for "<" or "&"), so an edited
    // paragraph that displays those characters does not write raw HTML or a
    // decoded entity back into the note. Fenced code and inline code spans
    // are left untouched. Runs before the comment restore so a restored
    // comment is not itself escaped.
    md = escapeRawHtmlEntities(md);
    // Restore each surviving HTML comment that was replaced by a
    // COMMENT_SENTINEL placeholder (turndown drops comment nodes). One
    // that sat in a table cell comes back with the pipe escape.
    md = md.replace(commentCellSentinelRe(),
      (_, i) => escapeCellPipes(commentStash[Number(i)] || ""));
    md = md.replace(commentSentinelRe(),
      (_, i) => commentStash[Number(i)] || "");
    // Turndown emits a task line as "-   [ ]  text": three spaces after the
    // bullet and two after the checkbox (the second is marked's own leading
    // space in the item text). Rewrite it to the compact "- [ ] text" so an
    // edited checklist matches the way it is normally typed -- the mismatch
    // the owner saw when editing one item rewrote its siblings.
    md = normalizeTaskListSpacing(md);
    md = normalizeCategoryListSpacing(md);
    // Turndown's escape list only escapes a heading marker when a SPACE
    // follows ("^#{1,6} "), so a paragraph whose text STARTS with "##x"
    // or "#no-space" would be read back as an ATX heading. Escape a
    // leading run of one-or-more "#" at the start of a line that is not
    // already a heading (a space follows) and not inside a fence. Only
    // the leading run is touched, so a "#" mid-line is left alone.
    md = escapeLeadingHashes(md);
    // Restore authored raw HTML last: every Markdown clean-up pass above
    // would otherwise rewrite literal markup (escape "<", normalize a
    // line that looks like a task, ...). A cell's stash is restored with
    // the pipe escape, so a pipe in the tag's text or an attribute cannot
    // end the cell.
    if (rawHtmlStash.length) {
      md = md.replace(rawHtmlCellSentinelRe(),
        (_, i) => escapeCellPipes(rawHtmlStash[Number(i)] || ""));
      md = md.replace(rawHtmlSentinelRe(),
        (_, i) => rawHtmlStash[Number(i)] || "");
    }
    // Two line-shape rules, both of which must never reach fenced code: an
    // edited fence containing a "    " line or a "##   " line kept those bytes
    // only because the block was untouched. Mask fenced blocks, rewrite the
    // prose, restore.
    //
    //   - A block holding nothing but a caret line box serializes as a line of
    //     spaces. It is not content: outdenting an empty list item wrote a line
    //     holding one space, which reads back as an empty paragraph.
    //   - The heading rule emits the marker, then whatever whitespace the caret
    //     line box left, so emptying a heading saved "###   ". A heading line
    //     holding only spaces after its marker is an empty heading, quoted or
    //     not; write the marker alone.
    const fences = [];
    const maskFence = (block) => {
      fences.push(block);
      return "\u0000F" + (fences.length - 1) + "\u0000";
    };
    md = md.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[ \t]*$/gm, maskFence);
    // A fence nobody closed runs to the end of the note; its bytes are still
    // source, not prose.
    md = md.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*$/m, maskFence);
    md = md.replace(/^(\s*(?:>[ \t]*)*)(#{1,6})[ \t]+$/gm, "$1$2")
      .replace(/^[^\S\n]+$/gm, "");
    md = md.replace(/\u0000F(\d+)\u0000/g, (_, i) => fences[Number(i)]);
    // At most one trailing blank line: the convention the serializer gives
    // every block. Only newlines are touched, so a fence at EOF is safe.
    md = md.replace(/\n{3,}$/, "\n\n");
    return md;
  }

  /* Collapse a task line's marker padding to a single space, and its
   * post-checkbox padding to a single space: "-   [ ]  text" -> "- [ ] text".
   * A task item with no text keeps exactly one trailing space, because
   * marked only renders the checkbox when the "[ ]" is followed by
   * whitespace ("- [ ]" alone reparses as the literal text "[ ]"). A
   * space is REQUIRED after the checkbox, so a literal "[ ]" that is plain
   * item text (no whitespace after it) is left untouched. Fenced code is
   * skipped. Only task lines are touched; plain and ordered list markers
   * keep turndown's canonical padding. */
  function normalizeTaskListSpacing(md) {
    const lines = md.split("\n");
    let fence = null;   // the opening delimiter, e.g. "```" or "~~~~"
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const fm = /^\s*(?:>[ \t]*)*(`{3,}|~{3,})/.exec(line);
      if (fm) {
        if (!fence) fence = fm[1];
        else if (fm[1][0] === fence[0] && fm[1].length >= fence.length) fence = null;
        continue;
      }
      if (fence) continue;
      lines[i] = line.replace(
        /^(\s*(?:>[ \t]*)*)([-*+]|\d+[.)])[ \t]+(\[[ xX]\])[ \t]+/,
        "$1$2 $3 ");
    }
    return lines.join("\n");
  }

  /* Collapse a category line's bullet padding to a single space:
   * "-   **-- Bug --**" -> "- **-- Bug --**" (the canonical source form in
   * docs/requirements/features/list-categories.md). Only a bullet line
   * whose whole content is the bold category run is touched; plain items
   * and ordered markers keep turndown's canonical padding. Fenced code is
   * skipped. */
  function normalizeCategoryListSpacing(md) {
    const lines = md.split("\n");
    let fence = null;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const fm = /^\s*(?:>[ \t]*)*(`{3,}|~{3,})/.exec(line);
      if (fm) {
        if (!fence) fence = fm[1];
        else if (fm[1][0] === fence[0] && fm[1].length >= fence.length) fence = null;
        continue;
      }
      if (fence) continue;
      lines[i] = line.replace(
        /^(\s*(?:>[ \t]*)*)([-*+])[ \t]+(\*\*--(?:(?!--)(?!\*\*).)*--\*\*)[ \t]*$/,
        "$1$2 $3");
    }
    return lines.join("\n");
  }

  function commentSentinelRe() {
    return new RegExp(COMMENT_SENTINEL + "(\\d+)" + COMMENT_SENTINEL_END, "g");
  }

  function commentCellSentinelRe() {
    return new RegExp(COMMENT_CELL_SENTINEL + "(\\d+)" + COMMENT_SENTINEL_END, "g");
  }

  function rawHtmlSentinelRe() {
    return new RegExp(
      RAW_HTML_SENTINEL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(\\d+)", "g");
  }

  function rawHtmlCellSentinelRe() {
    return new RegExp(
      RAW_HTML_CELL_SENTINEL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(\\d+)",
      "g");
  }

  /* Give every pipe an ODD backslash run before it, so GFM reads it as a
   * literal cell character instead of a cell boundary. An odd run is left
   * alone; an even run gains one backslash. Turndown escapes a backslash
   * of its own, so a cell holding a literal backslash-plus-pipe arrives
   * here with two and is written with three -- which reads back as that
   * same backslash and pipe. */
  function escapeCellPipes(text) {
    return text.replace(/\\*\|/g, (run) =>
      (run.length - 1) % 2 === 0 ? "\\" + run : run);
  }

  /* Replace every HTML comment node under `root` with a text placeholder
   * that turndown will emit, and record the original comment text so
   * postProcessMarkdown can restore it. Turndown's process() ignores
   * comment nodes (nodeType 8 has no branch), so without this an edited
   * block containing an inline comment lost it on save. Only comments are
   * touched; a comment inside a fence/plugin lives in the source text and
   * is not a DOM comment node. Returns the number stashed. */
  function stashComments(root) {
    commentStash = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
    const comments = [];
    let n;
    while ((n = walker.nextNode())) comments.push(n);
    comments.forEach((c) => {
      const idx = commentStash.length;
      // nodeValue is the comment's inner text only; rebuild the delimiters
      // so the restored bytes are the original `<!-- ... -->` comment.
      commentStash.push("<!--" + c.nodeValue + "-->");
      const placeholder = document.createTextNode(
        COMMENT_SENTINEL + idx + COMMENT_SENTINEL_END);
      c.parentNode.replaceChild(placeholder, c);
    });
    return commentStash.length;
  }

  /* Escape a leading "#" run on a line that is not a valid ATX heading and
   * not inside a fenced code block. A valid heading is one to six "#"
   * followed by a space or the end of the line (`# Title`); anything else
   * (`#no-space`, `##x`, seven or more "#") is a paragraph whose text
   * begins with "#", so the run is escaped to read back as text. Only the
   * leading run is touched, so a "#" mid-line is left alone. */
  function escapeLeadingHashes(md) {
    const lines = md.split("\n");
    let fence = null;   // the opening delimiter, e.g. "```" or "~~~~"
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      // A fence may sit inside a blockquote, so allow a "> " prefix. Track
      // the WHOLE delimiter (char + length): a closing fence must be at
      // least as long as the opener, so a 3-backtick line inside a
      // 4-backtick fence does not close it early.
      const fm = /^\s*(?:>[ \t]*)*(`{3,}|~{3,})/.exec(line);
      if (fm) {
        if (!fence) fence = fm[1];
        else if (fm[1][0] === fence[0] && fm[1].length >= fence.length) fence = null;
        continue;
      }
      if (fence) continue;
      const m = /^(\s*(?:>[ \t]*)*)(#+)(.*)$/.exec(line);
      if (!m) continue;
      const run = m[2];
      const rest = m[3];
      const isHeading = run.length <= 6 && (rest === "" || /^[ \t]/.test(rest));
      if (isHeading) continue;
      lines[i] = m[1] + run.split("").map(() => "\\#").join("") + rest;
    }
    return lines.join("\n");
  }

  /* True when `s` looks like text that Markdown will reparse as raw HTML
   * or a character entity: a tag-shaped "<...>" run or a "&name;"/"&#...;"
   * entity. Used to decide when escaping is needed at all, so ordinary
   * text (a lone "&", a "<" followed by a space, "a < b") is left exactly
   * as turndown emitted it and untouched blocks stay byte-identical. */
  const HTML_TAG_LIKE_RE = /<\/?[a-zA-Z][^>]*>/;
  const HTML_ENTITY_LIKE_RE =
    /&(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});/;

  /* Escape "<" and "&" on the non-code parts of every line when a literal
   * tag or entity would otherwise be reparsed as raw HTML. Turndown's
   * escape table (vendor turndown.browser.js) has no rule for either
   * character, so a paragraph showing `use <b> for bold` saved as the real
   * tag, and `write &copy; here` saved as a decoded "©" -- silently
   * changing the visible text and injecting HTML into a note that was
   * plain Markdown (goal G4 / invariant I6). Fenced code and inline code
   * spans are left byte-for-byte: their content is literal by definition.
   * Existing entity references are re-escaped only at the ampersand, so
   * "&amp;" becomes "&amp;amp;" and reads back as the literal "&amp;". */
  function escapeRawHtmlEntities(md) {
    const lines = md.split("\n");
    // Inline markers are copied verbatim: their text is plain text that the
    // renderer HTML-escapes at display time, so escaping "<tag>"/"&entity;"
    // inside them would change the item's displayed text. Everything outside
    // the marker ranges still goes through the normal escape pass.
    const rangesByLine = new Map();
    if (NB.todoMarkers && typeof NB.todoMarkers.scanRanges === "function") {
      const lineStarts = [];
      let off = 0;
      for (const line of lines) {
        lineStarts.push(off);
        off += line.length + 1;
      }
      for (const it of NB.todoMarkers.scanRanges(md)) {
        const ls = lineStarts[it.line - 1];
        if (ls == null) continue;
        const lineText = lines[it.line - 1];
        const start = it.start - ls;
        const end = it.end - ls;
        if (start < 0 || end > lineText.length) continue;
        let list = rangesByLine.get(it.line);
        if (!list) {
          list = [];
          rangesByLine.set(it.line, list);
        }
        list.push({ start, end });
      }
    }
    let fence = null;   // the opening delimiter, e.g. "```" or "~~~~"
    for (let i = 0; i < lines.length; i++) {
      // Track the WHOLE delimiter (char + length) as escapeLeadingHashes
      // does: turndown widens a fence when its body contains a backtick
      // run, and a shorter inner line must not close it early.
      const fm = /^\s*(?:>[ \t]*)*(`{3,}|~{3,})/.exec(lines[i]);
      if (fm) {
        if (!fence) fence = fm[1];
        else if (fm[1][0] === fence[0] && fm[1].length >= fence.length) fence = null;
        continue;
      }
      if (fence) continue;
      const ranges = rangesByLine.get(i + 1);
      if (ranges) ranges.sort((a, b) => a.start - b.start);
      lines[i] = escapeRawHtmlOnLine(lines[i], ranges);
    }
    return lines.join("\n");
  }

  /* Escape the non-code segments of one line. This is a small Markdown
   * scanner, because several spans must be copied verbatim:
   *   - a backslash-escaped character (`\``) is literal, never a delimiter;
   *   - an inline code span (a backtick run through its matching run);
   *   - a link/image destination, `](...)`;
   *   - an autolink, `<scheme:...>`.
   * Everything else accumulates as text and is escaped by
   * escapeRawHtmlSegment. Walking with escapes in mind keeps a literal
   * `\`` from opening a phantom code span that would leave a following
   * tag/entity unescaped. */
  function escapeRawHtmlOnLine(line, markerRanges) {
    const ranges = markerRanges || [];
    let ri = 0;
    let out = "";
    let text = "";
    let i = 0;
    const n = line.length;
    const flush = () => { out += escapeRawHtmlSegment(text); text = ""; };
    const tickRunAt = (k) => {
      const m = /^`+/.exec(line.slice(k));
      return m ? m[0] : null;
    };
    while (i < n) {
      while (ri < ranges.length && ranges[ri].end <= i) ri++;
      if (ri < ranges.length && ranges[ri].start === i) {
        flush();
        out += line.slice(ranges[ri].start, ranges[ri].end);
        i = ranges[ri].end;
        ri++;
        continue;
      }
      const ch = line[i];
      if (ch === "\\" && i + 1 < n) {
        // An escaped character is literal text; its delimiter meaning is
        // suppressed. Copy both characters and continue.
        text += line.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (ch === "`") {
        const run = tickRunAt(i);
        let j = i + run.length;
        let close = -1;
        while (j < n) {
          if (line[j] === "\\") { j += 2; continue; }
          if (line[j] === "`") {
            const cr = tickRunAt(j);
            if (cr.length === run.length) { close = j; break; }
            j += cr.length;
            continue;
          }
          j += 1;
        }
        if (close < 0) { text += line.slice(i); i = n; break; }
        flush();
        out += line.slice(i, close + run.length);
        i = close + run.length;
        continue;
      }
      if (ch === "]" && line[i + 1] === "(") {
        const close = line.indexOf(")", i + 2);
        if (close >= 0) {
          flush();
          out += line.slice(i, close + 1);
          i = close + 1;
          continue;
        }
      }
      if (ch === "<") {
        const auto = /^<[a-zA-Z][a-zA-Z0-9+.-]*:[^>\s]*>/.exec(line.slice(i));
        if (auto) { flush(); out += auto[0]; i += auto[0].length; continue; }
      }
      text += ch;
      i += 1;
    }
    flush();
    return out;
  }

  const HTML_TAG_AT_RE = /<\/?[a-zA-Z][^>]*>/g;

  function escapeRawHtmlSegment(seg) {
    if (!HTML_TAG_LIKE_RE.test(seg) && !HTML_ENTITY_LIKE_RE.test(seg)) return seg;
    // Escape "&" only where it forms an entity, and "<"/">" only inside a
    // tag-shaped run. Escaping every ">" would rewrite a blockquote's "> "
    // marker in a re-serialized quote to "&gt; " and break the quote, so a
    // bare ">" outside a tag is always left alone.
    seg = seg.replace(/&(?=#[0-9]{1,7};|#[xX][0-9a-fA-F]{1,6};|[a-zA-Z][a-zA-Z0-9]{1,31};)/g, "&amp;");
    seg = seg.replace(HTML_TAG_AT_RE,
      (m) => m.split("<").join("&lt;").split(">").join("&gt;"));
    return seg;
  }

  /* Serialize the whole #viewer-content DOM. This is the fallback path;
   * the splice path (spliceSave) is the normal one. */
  function wholeDomMarkdown() {
    const td = ensureTurndown();
    if (!td) return "";
    const clone = viewerContentEl.cloneNode(true);
    prepareTurndownClone(clone);
    return postProcessMarkdown(turndownPrepared(td, clone));
  }

  /* Serialize ONE top-level element through the same rule set the
   * whole-DOM fallback uses, so an edited block is emitted by its format
   * rather than by a different path. The element is cloned into a bare
   * <div> holder so turndown sees a fragment root, then only the blank
   * lines turndown adds AROUND the block are removed: the splice path
   * re-attaches the token's own trailing newline run. A plain .trim()
   * would also strip a leading space or trailing hard-break that is real
   * content of the edited block. */
  const BLANK_LINE_TRIM_RE = /^\n+|\n+$/g;
  function serializeEditedElement(el) {
    if (!el) return "";
    const td = ensureTurndown();
    if (!td) return "";
    const holder = document.createElement("div");
    holder.appendChild(el.cloneNode(true));
    prepareTurndownClone(holder);
    const md = postProcessMarkdown(turndownPrepared(td, holder))
      .replace(BLANK_LINE_TRIM_RE, "");
    // An empty block contributes nothing. Turndown emits a caret line box as
    // a space (or the zero-width placeholder), and the region join then wrote
    // a line holding one space (outdenting an empty list item did exactly
    // that). A block with only invisible characters has no content.
    // An NBSP-only block is content (a deliberate hard space), not an
    // empty block.
    return /^[ \t\n\r\u200B]*$/.test(md) ? "" : md;
  }

  /* Convert the current #viewer-content DOM back to a Markdown string.
   *
   * The splice path is tried first: when the file's top-level structure
   * still aligns with the lexed session source, only the blocks whose
   * content hash changed are re-serialized and every untouched block
   * keeps its original source bytes. When alignment is not certain
   * (spliceSave returns null) the whole DOM is regenerated, preserving
   * the pre-step-4 behavior exactly. */
  function domToMarkdown() {
    finalizeListCategories();
    // A deleted todo box unwraps its marker before the bytes are computed,
    // even if the deferred input normalizer has not run yet.
    normalizeTodoMarks(viewerContentEl);
    // A save starts here for every write caller: drop any active todo jump
    // highlight before serializing or taking the render signature.
    clearTodoFlash();
    const spliced = spliceSave();
    return spliced != null ? spliced : wholeDomMarkdown();
  }

  /* Lex `source` into ordered top-level blocks. Returns null -- never
   * guesses -- when marked is unavailable, lexing throws, or a byte of the
   * source cannot be accounted for. That last check is what makes the
   * splice safe: if the blocks reassemble the file byte-for-byte, swapping
   * one block's raw for a re-serialization and keeping the rest can never
   * lose bytes that live outside a block.
   *
   * marked's Lexer does NOT keep a link-reference definition (`[id]: url`)
   * as a token raw: it consumes the line, stores it in `tokens.links`, and
   * renders a later `[id]` reference as an ordinary link. Its raw is simply
   * absent from the token stream, so the naive reassembly check failed and
   * disabled the whole splice for any note with a reference definition --
   * the next edit then canonicalized the file and DELETED the definition
   * line. Repair that here: walk the token stream in order, consume a run
   * of definition lines at the cursor before each raw, and require the raw
   * to start exactly there. The consumed definitions are emitted as
   * synthetic `def` blocks carried verbatim (they own no DOM element, so
   * tokenElementCount skips them). Any byte that is neither a definition
   * line nor the next token's raw fails closed to null.
   *
   * The cursor must be used, not `indexOf`: a token raw can also occur
   * inside an earlier definition line (`[docs]: url` followed by the
   * paragraph `docs`), and searching forward would land on that occurrence
   * and reject a legitimate note. Only definitions (not blank lines) are
   * consumed between tokens: a blank-line run is its own `space` token raw
   * and must still line up.
   */
  function topLevelBlocks(source) {
    if (!window.marked || !window.marked.Lexer) return null;
    let toks;
    try {
      toks = new window.marked.Lexer({ gfm: true, breaks: false }).lex(source);
    } catch (_) {
      return null;
    }
    const defRule = defLineRegex();
    if (!defRule) return null;
    let pos = 0;
    const blocks = [];
    // Consume a run of definition lines at the cursor and record it as one
    // synthetic `def` block so the reassembly still accounts for its bytes.
    const takeDefs = () => {
      const start = pos;
      for (;;) {
        defRule.lastIndex = 0;
        const m = defRule.exec(source.slice(pos));
        if (m && m.index === 0 && m[0].length) { pos += m[0].length; continue; }
        break;
      }
      if (pos > start) blocks.push({ type: "def", raw: source.slice(start, pos) });
    };
    for (const t of toks) {
      const raw = t.raw || "";
      if (!raw) continue;
      takeDefs();
      if (!source.startsWith(raw, pos)) return null;
      blocks.push({ type: t.type, raw });
      pos += raw.length;
    }
    takeDefs();
    if (pos !== source.length) return null;
    return blocks;
  }

  /* A fresh non-global RegExp for marked's own link-reference-definition
   * rule, or null when the minified API does not expose it (fail closed).
   * Rebuilt per call so a failed match never leaves a stale `lastIndex`. */
  function defLineRegex() {
    const rules = window.marked && window.marked.Lexer &&
      window.marked.Lexer.rules;
    const defRule = rules && rules.block && rules.block.gfm &&
      rules.block.gfm.def;
    if (!defRule) return null;
    return new RegExp(defRule.source, defRule.flags.replace("g", ""));
  }

  /* How many top-level ELEMENT nodes a token owns. `space`/`def` own none;
   * a normal block owns one; an `html` token owns as many as its raw
   * renders (a comment renders none, `<div>` renders one, adjacent
   * `<div></div><div></div>` renders two). */
  function tokenElementCount(token) {
    if (!token) return 0;
    if (token.type === "space" || token.type === "def") return 0;
    if (token.type === "html") return htmlTokenElementCount(token.raw);
    return 1;
  }

  /* True for a token that owns at least one top-level element. The
   * gap-borrowing path may only take a separating newline from a token
   * that owns none. */
  function tokenProducesElement(token) {
    return tokenElementCount(token) > 0;
  }

  /* How many elements an `html` token owns: a comment renders none, a raw
   * block renders one (a `<table>`, a single `<div>`), and adjacent raw
   * blocks in one token render several. Only a count of exactly one can be
   * paired with one source span, so `buildAlignment` refuses two or more
   * and the save falls back to the whole-DOM serializer -- canonicalized,
   * but never lost or resurrected. A raw `<table>` is not special: it has
   * a source span like any other block, and converting it is the work of
   * the serializer, which runs only when the block is touched. */
  function htmlTokenElementCount(raw) {
    if (!window.marked || !raw) return 0;
    const holder = document.createElement("div");
    try {
      holder.innerHTML = window.marked.parse(raw, { gfm: true, breaks: false });
    } catch (_) {
      return 0;
    }
    let n = 0;
    for (const c of holder.childNodes) {
      if (c.nodeType === Node.ELEMENT_NODE) n += 1;
    }
    return n;
  }


  function topLevelElements() {
    const els = [];
    for (const n of viewerContentEl.childNodes) {
      if (n.nodeType === Node.ELEMENT_NODE) els.push(n);
    }
    return els;
  }

  /* True when `name` on `el` is editor/viewer bookkeeping rather than note
   * content: a fixed injected attribute (CHROME_ATTRS), any data-hybrid-*
   * marker, or a DOM id the viewer minted. An authored id is carried on
   * data-nb-id: canonicalSubtree keys it as the id and stripHybridChrome
   * restores it in place, so the deduped id the live DOM shows is never
   * compared and never written. Read by both, so they cannot disagree. */
  function isChromeAttr(el, name) {
    if (name === "id") {
      // An id on an unmarked <img>/<a> cannot be written by Markdown.
      if ((el.tagName === "IMG" || el.tagName === "A") &&
          !el.hasAttribute(AUTHORED_ATTR)) return true;
      // An authored id is restored at the id position by canonicalSubtree;
      // a heading slug the viewer minted is bookkeeping.
      return HEADING_TAG_RE.test(el.tagName) && el.hasAttribute(SLUG_ATTR) &&
        !el.hasAttribute(RAW_ID_ATTR);
    }
    if (CHROME_ATTRS.indexOf(name) !== -1) return true;
    if (name.indexOf(HASH_ATTR_PREFIX) === 0) return true;
    // An unmarked <img>/<a> is a paste or a Markdown render: Turndown
    // writes only the Markdown attributes, so the key must ignore the
    // rest. A marked one is authored and keeps every attribute.
    if (el.tagName === "IMG" && !el.hasAttribute(AUTHORED_ATTR)) {
      return MARKDOWN_IMG_ATTRS.indexOf(name) === -1;
    }
    if (el.tagName === "A" && !el.hasAttribute(AUTHORED_ATTR)) {
      return MARKDOWN_A_ATTRS.indexOf(name) === -1 &&
        name !== "data-wikilink" && name !== "data-wikilink-raw";
    }
    return false;
  }

  /* The chrome-node decision: CHROME_REMOVE for a node that is UI or an
   * editing artifact, CHROME_UNWRAP for an element that is engine paint
   * around real words, null for content. Shared by the read-only key walk
   * and the mutating strip, so the hash, both signatures, and the written
   * bytes cannot disagree about what is chrome. A caret <p> counts only
   * while it is still empty; one the user typed into is content. */
  function chromeNodeKind(node) {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return null;
    // A category title span is content the serializer owns through its own
    // rule; it is never authored-raw HTML and is never unwrapped as chrome.
    if (node.hasAttribute && node.hasAttribute("data-nb-list-category")) return null;
    // The inline todo span and its descendants are content with their own
    // serializer rule, never chrome.
    if (node.closest && node.closest(TODO_SPAN_SELECTOR)) return null;
    if (node.matches && node.matches(CHROME_NODE_SELECTOR)) return CHROME_REMOVE;
    if (node.matches && node.matches(RULE_FILL_SELECTOR)) return CHROME_REMOVE;
    if (node.matches && node.matches(RULE_END_SELECTOR)) return CHROME_REMOVE;
    if (node.matches && node.matches(RULE_START_SELECTOR)) return CHROME_REMOVE;
    if (node.matches && node.matches(RULE_WRAPPER_SELECTOR)) return CHROME_UNWRAP;
    if (node.hasAttribute(CARET_BR_ATTR)) return CHROME_REMOVE;
    if (node.hasAttribute(CARET_P_ATTR)) {
      return isEmptyCaretParagraph(node) ? CHROME_REMOVE : null;
    }
    // An UNMARKED element Markdown cannot express is a paste or engine
    // wrapper: Turndown unwraps it, so the key must too. A DIV is excluded
    // because the paragraph rule owns it; an authored one carries the
    // marker and is keyed as content. A wikilink keeps its own rule.
    if (node.tagName !== "DIV" && AUTHORED_ELEMENT_TAGS.has(node.tagName) &&
        !node.hasAttribute(AUTHORED_ATTR) &&
        !node.hasAttribute(RAW_HTML_ATTR) &&
        !node.hasAttribute("data-wikilink") &&
        !node.hasAttribute("data-wikilink-raw")) {
      return CHROME_UNWRAP;
    }
    if (node.tagName !== "SPAN") return null;
    return isHljsTokenSpan(node) || isEngineSpan(node) ? CHROME_UNWRAP : null;
  }

  function isEmptyCaretParagraph(p) {
    return !p.textContent.trim() && !p.querySelector(EMBEDDED_CONTENT_SELECTOR);
  }

  function isHljsTokenSpan(el) {
    return Array.from(el.classList)
      .some((c) => c.indexOf(HLJS_SPAN_CLASS_PREFIX) === 0);
  }

  /* The editing engine's own wrapper (see ENGINE_SPAN_STYLE_RE). The
   * element is chrome, the text inside it is not. */
  function isEngineSpan(el) {
    if (el.className || el.id) return false;
    // An authored span is content (Q21); only an unmarked wrapper is the
    // engine's own paint.
    if (el.hasAttribute(AUTHORED_ATTR)) return false;
    return el.hasAttribute(ENGINE_SPAN_ATTR) ||
      ENGINE_SPAN_STYLE_RE.test(el.getAttribute("style") || "");
  }

  /* A class attribute with the chrome tokens removed, or "" when none are
   * left. A value that carries no chrome token is returned untouched, so a
   * class the user or a renderer set keeps its exact bytes and no element
   * whose paint did not change moves in the hash. */
  function withoutChromeClasses(value) {
    const tokens = String(value).split(/\s+/);
    if (!tokens.some((c) => CHROME_CLASSES.indexOf(c) !== -1)) return value;
    return tokens.filter((c) => c && CHROME_CLASSES.indexOf(c) === -1).join(" ");
  }

  /* Containers whose child text is layout, never prose: the newline marked
   * puts between rows, items, or quoted blocks is HTML formatting no
   * Markdown can express, and a view pass that re-appends a row or an item
   * (table-view's sort restore, a list move) moves it. Neither the change
   * hash nor a saved-render signature may see it. Whitespace inside a
   * paragraph, heading, or table cell IS content and is kept. */
  const LAYOUT_CONTAINER_TAGS = new Set([
    "TABLE", "THEAD", "TBODY", "TFOOT", "TR", "UL", "OL", "BLOCKQUOTE",
  ]);

  function isLayoutSpace(node, parent) {
    if (!parent || !LAYOUT_CONTAINER_TAGS.has(parent.tagName)) return false;
    return !node.nodeValue.trim();
  }

  /* True for an element the serializer treats as a block boundary (turndown's
   * block elements, plus <br>), where its whitespace collapse trims a space.
   * Shared by the text-run edge trim in canonicalSubtree. */
  function isBlockBoundaryNode(node) {
    return node.nodeType === Node.ELEMENT_NODE &&
      BLOCK_BOUNDARY_TAGS.has(node.tagName);
  }

  /* A canonical, serialization-free string of a subtree for hashing:
   * element tags, non-chrome attributes, text and comment nodes. It must
   * be stable across the app's own DOM churn and sensitive to real edits:
   *
   *   - `input.checked` is appended explicitly. Toggling a task checkbox
   *     is a real edit, but it is a live property that innerHTML /
   *     outerHTML / isEqualNode cannot see.
   *   - Every chrome node and attribute is skipped (see chromeNodeKind
   *     and isChromeAttr): the copy button and language chip in a fence,
   *     highlight.js token spans, the editing attributes, and the viewer's
   *     heading slug. An authored id is keyed from data-nb-id, the value
   *     the serializer writes.
   *   - Adjacent text is keyed as ONE run, so an hljs run split across
   *     token spans keys exactly like the plain text it unwraps to.
   *   - The zero-width-space placeholder addListPlaceholders injects into
   *     empty list items is ignored: it is invisible and meaningless.
   *   - Collapsible whitespace outside a <pre> is keyed as one space, the
   *     way the browser renders it. A paragraph wrapped across source
   *     lines holds a newline in its text node, but the serializer writes
   *     that soft break as a space; keying the raw bytes would report every
   *     save of a wrapped paragraph as a divergence and rebuild the view.
   *   - A space at either side of a block boundary is trimmed, mirroring
   *     the serializer. Without this, a block whose text ends in a space
   *     read as a divergence after every edit and the save rebuilt the
   *     view, which throws the caret to the top of the note.
   *
   * This is a cheap deterministic walk, NOT a serialization comparison:
   * comparing emitted markdown would see every `*` bullet and setext
   * heading as "changed" (turndown canonicalizes them) and re-serialize
   * the whole file. It never mutates the tree, so it can key the live
   * DOM directly. */
  function canonicalSubtree(root) {
    let out = "";
    let text = "";
    let textPreserveSpace = false;
    // The serializer trims a space at either side of a block boundary. The
    // live key must do the same, or a block whose text ends with a space
    // reads as a divergence after an edit and the save rebuilds the view
    // (which throws the caret to the top of the note).
    let stripLeading = false;
    let edgeStart = true;
    // True while the previous text run ended in a space. Turndown drops the
    // leading space of the next run then, even across an inline element.
    let prevSpace = false;
    const flush = (trimTrailing) => {
      if (!text) { stripLeading = false; return; }
      // A soft line break in a paragraph and the space the serializer
      // writes for it render identically; key them identically too, or
      // every save of a wrapped paragraph reads as a divergence. The run
      // is collapsed as a whole so a break that spans two adjacent text
      // nodes (around an inline element) still keys as one space.
      let value = textPreserveSpace
        ? text
        : text.replace(COLLAPSIBLE_SPACE_RE, " ");
      if (!textPreserveSpace) {
        if (stripLeading && value[0] === " ") value = value.slice(1);
        if (trimTrailing) value = value.replace(/ $/, "");
      }
      text = "";
      stripLeading = false;
      if (!value) { prevSpace = false; return; }
      out += "\u0001t" + value;
      prevSpace = !textPreserveSpace && value.endsWith(" ");
    };
    function walkChildren(node, preserveSpace, edgeAfter) {
      const kids = node.childNodes;
      // Resolve each child's following edge from the right, then walk left to
      // right: the key is document-ordered.
      const edges = new Array(kids.length);
      let nextEdge = edgeAfter;
      for (let i = kids.length - 1; i >= 0; i -= 1) {
        const child = kids[i];
        edges[i] = nextEdge;
        // A layout space is ignored, so the next real node decides the edge
        // for the sibling before it.
        const layout = child.nodeType === Node.TEXT_NODE &&
          isLayoutSpace(child, node);
        if (!layout) nextEdge = isBlockBoundaryNode(child);
      }
      for (let i = 0; i < kids.length; i += 1) {
        walk(kids[i], node, preserveSpace, edges[i]);
      }
    }
    function walk(node, parent, preserveSpace, edgeAfter) {
      if (node.nodeType === Node.TEXT_NODE) {
        if (isLayoutSpace(node, parent)) return;
        if (!text) {
          stripLeading = edgeStart || prevSpace;
          edgeStart = false;
        }
        textPreserveSpace = preserveSpace;
        text += node.nodeValue.split(ZERO_WIDTH_SPACE).join("");
        return;
      }
      if (node.nodeType === Node.COMMENT_NODE) {
        flush(false);
        out += "\u0001c" + node.nodeValue;
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const chrome = chromeNodeKind(node);
      if (chrome === CHROME_REMOVE) return;
      if (chrome === CHROME_UNWRAP) {
        walkChildren(node, preserveSpace, edgeAfter);
        return;
      }
      // A todo span keys as the single canonical span the serializer
      // writes: flattened text, collapsed whitespace, state. Nested
      // formatting, <br>, and trailing spaces must not change the key,
      // and an emptied span drops out exactly as the Turndown rule
      // drops it. Otherwise every ordinary edit inside a todo would
      // fail the I10 render check and rebuild the view on Save.
      if (node.matches && node.matches(TODO_SPAN_SELECTOR)) {
        const state = String(node.getAttribute("data-nb-todo-state") || "")
          .toLowerCase() === "done" ? "done" : "todo";
        const todoValue = collapseTodoWhitespace(todoText(node.childNodes));
        if (!todoValue) return;
        flush(false);
        out += "\u0001<SPAN class=nb-todo data-nb-todo-state=" + state +
          ">\u0001t" + todoValue + ">";
        return;
      }
      const boundary = isBlockBoundaryNode(node);
      flush(boundary);
      if (boundary) { edgeStart = true; prevSpace = false; }
      // An unmarked <div> is the browser's or a paste's block wrapper; the
      // paragraph rule writes it as <p> with no attributes, so the key
      // must see exactly that. The inline todo span keys as a SPAN with its
      // class and data-nb-todo-state attributes (see chromeNodeKind).
      const unmarkedDiv = node.tagName === "DIV" &&
        !node.hasAttribute(RAW_HTML_ATTR) &&
        !node.hasAttribute(AUTHORED_ATTR);
      out += "\u0001<" + (unmarkedDiv ? "P" : node.tagName);
      // The authored id is content: emit it at the id position so attribute
      // order matches the parsed render, which has a real id only.
      let idWritten = false;
      if (!unmarkedDiv) {
        for (const a of node.attributes) {
          if (a.name === RAW_ID_ATTR) continue;
          // A live checkbox property, appended below, is the one authority.
          if (node.tagName === "INPUT" && a.name === "checked") continue;
          if (a.name === "id" && node.hasAttribute(RAW_ID_ATTR)) {
            out += " id=" + node.getAttribute(RAW_ID_ATTR);
            idWritten = true;
            continue;
          }
          if (isChromeAttr(node, a.name)) continue;
          if (a.name === "class") {
            const rest = withoutChromeClasses(a.value);
            if (rest) out += " class=" + rest;
            continue;
          }
          out += " " + a.name + "=" + a.value;
        }
        if (!idWritten && node.hasAttribute(RAW_ID_ATTR)) {
          out += " id=" + node.getAttribute(RAW_ID_ATTR);
        }
      }
      // A live checkbox property has no attribute to compare.
      if (node.tagName === "INPUT") {
        out += " checked=" + (node.checked ? "1" : "0");
      }
      const keepSpace = preserveSpace || node.tagName === "PRE";
      walkChildren(node, keepSpace, edgeAfter);
      flush(edgeAfter);
      out += ">";
      if (boundary) { edgeStart = true; prevSpace = false; }
    }
    walk(root, null, false, true);
    flush(true);
    return out;
  }

  /* The fence language + original source of a plugin block, whichever
   * form it is in: a rendered container / error box (source in its
   * dataset or .sourceClass child) or a raw fence whose language is
   * claimed by a registered renderer (source in the <code>). Returns null
   * for an ordinary block. */
  function pluginBlockInfo(el) {
    if (!NB.blocks || !el) return null;
    if (NB.blocks.forElement) {
      const d = NB.blocks.forElement(el);
      if (d) return { fence: d.fence, source: NB.blocks.sourceOf(d, el) };
    }
    if (el.tagName === "PRE") {
      const code = el.querySelector("code");
      if (code) {
        const m = (code.className || "").match(/language-([\w-]+)/);
        const d = m && NB.blocks.forLang && NB.blocks.forLang(m[1]);
        if (d) return { fence: d.fence, source: code.textContent || "" };
      }
    }
    return null;
  }

  /* The comparison form of a plugin fence's source: marked appends a
   * newline to a fenced block's body, while the live container stores the
   * source as authored. Both sides trim the same way so the identity check
   * sees one source. The change hash also uses this form, and both the
   * baseline and the current DOM go through it, so the trim cannot make a
   * real edit look unchanged. */
  function comparisonSource(source) {
    return (source || "").replace(/\n+$/, "");
  }

  /* The key of a plugin block: its fence identifier and its original
   * source. The rendered SVG or error box is asynchronous and mutable, so
   * the source is the only form both sides of a comparison can agree on.
   * The fence is the descriptor's round-trip language, so an alias
   * (```katex -> ```math) keys the same on both sides. */
  function pluginKey(info) {
    return "\u0001p" + info.fence + "\u0001" + comparisonSource(info.source);
  }

  /* The change key of a top-level element: a collision-free canonical
   * string, not a hash. A 32-bit FNV-1a digest was used here originally,
   * but two distinct short paragraphs can collide (`5ur85a` and `qnef9u`
   * both digest to 1296670111), and a collision makes a real edit look
   * unchanged -- `spliceSave` returns the baseline and the save is
   * skipped, silently losing the user's text. The canonical string is
   * the same walk the digest was built over, so this costs no more.
   *
   * A plugin block is keyed by its FENCE SOURCE, not its rendered subtree:
   * the SVG or error box renders asynchronously (a lazy bundle swaps a
   * <pre> for a container, then fills it), so a subtree key would report a
   * spurious change and defeat the splice's locality. Both forms of the
   * same fence key identically, so a block that renders between enter and
   * save is not seen as edited. Every other block keys its normalized
   * subtree (see canonicalSubtree). */
  function changeKeyForElement(el) {
    const info = pluginBlockInfo(el);
    if (info) return pluginKey(info);
    return canonicalSubtree(el);
  }

  /* Count root-level non-element nodes (bare #text and comments). They
   * carry no top-level block of their own -- a `space`/`html` token's raw
   * already covers them -- so the splice cannot emit a NEW one that the
   * user added. The count is part of the structural guard: when it
   * changes, spliceSave fails closed and the whole-DOM serializer picks
   * the node up. */
  function rootAuxCount() {
    let n = 0;
    for (const node of viewerContentEl.childNodes) {
      if (node.nodeType !== Node.ELEMENT_NODE) n += 1;
    }
    return n;
  }

  /* Pair each element-producing top-level token with the next top-level
   * ELEMENT node, in order (skipping the tokens that render no element
   * and the #text/comment nodes). Returns [{tokenIndex, hash}] or null
   * when the pairing is not confident:
   *
   *   - a token has no element left (or an element has no token): an
   *     element-producing token that rendered no element, or a real
   *     element that no token claims,
   *   - marked is unavailable or the source cannot be lexed exactly.
   *
   * Also records the element NODE for each pair (blockEls) so the
   * structural splice can match a preserved block by node identity even
   * when two blocks have identical content (`* a` and `- a`), where a
   * content hash alone cannot tell which twin survived.
   *
   * A null here disables the splice path and every save falls back to the
   * whole-DOM serializer. Never guess an alignment. */
  function buildAlignment(blocks) {
    if (!blocks) return null;
    const els = topLevelElements();
    const pairs = [];
    let ti = 0;
    let ei = 0;
    while (ei < els.length) {
      // Skip tokens that own no top-level element (a blank-line run, a
      // link-reference definition, or an HTML comment).
      while (ti < blocks.length && tokenElementCount(blocks[ti]) === 0) ti++;
      if (ti >= blocks.length) return null;
      const count = tokenElementCount(blocks[ti]);
      // A token that renders more than one element (adjacent raw tags in a
      // single `html` token) has no per-element source span: refuse and let
      // the caller fall back rather than guess which tag a subtree is.
      if (count !== 1) return null;
      pairs.push({ tokenIndex: ti, key: changeKeyForElement(els[ei]), el: els[ei] });
      ti++;
      ei++;
    }
    // Any element-owning token left over means a block rendered no element;
    // refuse rather than drop it from the splice.
    while (ti < blocks.length && tokenElementCount(blocks[ti]) === 0) ti++;
    if (ti < blocks.length) return null;
    return pairs;
  }

  /* Re-seat the splice baseline: the lexed source blocks and the per-
   * element hashes of the CURRENT DOM. Must run after every enter-time
   * normalization and after any re-render, so the hashes describe the
   * exact DOM the user starts editing and can never be stale. When the
   * source does not lex exactly, both baselines become null and the save
   * path falls back for the whole session. */
  function rebaseSegments(source) {
    sourceBlocks = topLevelBlocks(source);
    blockHashes = buildAlignment(sourceBlocks);
    rootAuxBaseline = rootAuxCount();
  }

  /* Re-seat only the root's auxiliary (text/comment) count after hybrid
   * moved its own root text into a <p> (see wrapDictatedRootText). The
   * block hashes stay as they are: the wrap adds a paragraph, which
   * buildAlignment cannot pair with a source block, so rebuilding them
   * would set blockHashes to null and send the next save down the whole-DOM
   * serializer -- canonicalizing untouched blocks. The structural splice
   * absorbs the added paragraph instead. Repainting the debug pane keeps
   * the visible bytes in step. */
  function rebaseRootAux() {
    rootAuxBaseline = rootAuxCount();
    scheduleDebugRefresh();
  }

  /* The splice save. Returns the composed Markdown, or null when the
   * structure cannot be confidently aligned and the caller must fall back
   * to the whole-DOM serializer.
   *
   * Fast path: the element count matches the baseline and every hash is
   * unchanged -- the file is sessionSource, byte-for-byte, with no
   * serialization at all.
   *
   * Splice path: copy the lexed blocks and replace the raw of each
   * changed element's token with a re-serialization of just that element.
   * The block's own trailing newline run is kept; when its raw has none
   * (a paragraph or list, whose separating blank line marked emits as a
   * separate `space` token) the leading newline run is borrowed from the
   * next gap token, which is consumed, so the separation is neither
   * dropped nor doubled. Every other block and every `space`/`html` token
   * is emitted byte-for-byte, so untouched regions cannot be
   * canonicalized.
   *
   * Fail closed -- null -- only when the source did not lex exactly or a
   * root-level text/comment node count changed. A block add/delete/reorder
   * (Enter, Backspace/Delete merge, list outdent, rule delete) no longer
   * falls back to the whole-DOM serializer: it goes through
   * structuralSplice, which keeps every untouched block's bytes.
   *
   * A wrong splice is worse than a canonicalized file, so the structural
   * path is limited to a contiguous insert/delete/replace region found by
   * common-prefix/common-suffix hash matching; anything it cannot express
   * returns null. */
  function spliceSave() {
    // Only a live hybrid session has a meaningful baseline. Outside one
    // (preview mode, after exit), domToMarkdown is the whole-DOM
    // serializer it has always been.
    if (!active || !sourceBlocks) return null;
    if (rootAuxCount() !== rootAuxBaseline) return null;
    const els = topLevelElements();
    // A top-level permutation has its own byte-preserving branch. It is
    // gated only on the source shape, never on blockHashes or the live
    // order matching the baseline; a non-move keeps every existing path.
    if (isReorderableSource()) {
      const perm = permutationCandidate(els);
      if (perm.status === "reorder") {
        if (!perm.ok) throw new TopLevelReorderError(perm.reason);
        return perm.markdown;
      }
      if (perm.unchanged) return sessionSource;
    }
    if (!blockHashes) return null;
    const baseKeys = blockHashes.map((p) => p.key);
    const curKeys = els.map(changeKeyForElement);
    // A structural change (element count differs) is handled by the
    // prefix/suffix splice, which preserves untouched blocks' bytes.
    if (els.length !== blockHashes.length) {
      return structuralSplice(els, baseKeys, curKeys);
    }
    const changed = [];
    let anyChanged = false;
    for (let i = 0; i < els.length; i++) {
      const diff = curKeys[i] !== blockHashes[i].key;
      changed.push(diff);
      if (diff) anyChanged = true;
    }
    if (!anyChanged) return sessionSource;
    const pairByToken = new Map();
    blockHashes.forEach((pair, i) => pairByToken.set(pair.tokenIndex, i));
    const out = sourceBlocks.map((b) => b.raw);
    for (const [ti, i] of pairByToken) {
      if (!changed[i]) continue;
      // Strip only the blank-line separators the serializer added, never
      // trailing spaces: a two-space hard break (or a trailing NBSP) is
      // real content of the edited block and a /\s+$/ strip would delete
      // it. serializeEditedElement already trims newlines; this is the
      // belt-and-braces guard for that contract.
      const ser = serializeEditedElement(els[i]).replace(BLANK_LINE_TRIM_RE, "");
      // A paragraph or list raw often ends WITHOUT the newline that
      // follows it: marked makes the blank line a separate `space` token
      // ("para" + "\n\n"). Re-attach the token's own trailing newline run
      // when it has one. Otherwise borrow the leading newline run from
      // the NEXT gap token and consume it there, so the gap is not also
      // emitted and the separator is not doubled. At EOF fall back to the
      // canonical separator.
      const own = (sourceBlocks[ti].raw.match(/\n*$/) || [""])[0];
      if (own) {
        out[ti] = ser + own;
        continue;
      }
      const next = sourceBlocks[ti + 1];
      // Only a gap token's leading whitespace may be borrowed: an element
      // token's leading whitespace is part of its own source bytes, and
      // the next iteration would overwrite `out[ti+1]` anyway. Take the
      // gap as the separator, but drop its leading spaces/tabs: marked
      // pulls a list's trailing space into the gap token (raw " \n" for
      // "- [ ] \n"), and the list serializer already re-emits that marker
      // space, so keeping it produced the doubled separator "\n\n \n" (the
      // junk a task item gained when a sibling was edited). The newline
      // run is kept whole, so a user's blank-line run survives.
      const borrowable = next && !tokenProducesElement(next);
      const gapSep = borrowable ? next.raw.replace(/^[ \t]+/, "") : "";
      if (borrowable && gapSep) {
        out[ti + 1] = "";
        out[ti] = ser + gapSep;
      } else if (next) {
        // A following element token (not a gap): the blocks must stay
        // separated, so use the canonical separator.
        out[ti] = ser + SEGMENT_SEPARATOR;
      } else {
        // The block is last in the file and its raw carried no trailing
        // newline (source ended without one). Append nothing so the saved
        // bytes keep the file's original end-of-file shape; adding the
        // canonical separator here grew a trailing blank line the file
        // never had.
        out[ti] = ser;
      }
    }
    return out.join("");
  }

  /* Splice a document whose top-level element COUNT changed -- a block was
   * added, deleted, split, merged, or reordered by an edit (Enter,
   * Backspace/Delete, list outdent, rule delete). The whole-DOM fallback
   * would canonicalize every untouched block (`* a` -> `-   a`, a setext
   * heading -> ATX, indented code -> a fence), which the owner's decision
   * (Q1) forbids.
   *
   * Strategy: match the current DOM against the baseline by content hash
   * from BOTH ends. The unchanged prefix and the unchanged suffix emit
   * their original source bytes; only the contiguous middle -- the region
   * the structural edit actually changed -- is re-serialized. This keeps
   * every byte outside the edit.
   *
   * Matching is by change key, with identity as the tie-breaker when a key
   * is ambiguous. Two blocks can have identical content but different
   * source (`* a` and `- a`); a key-only match would keep the wrong twin's
   * bytes when one is deleted. When a key occurs more than once on either
   * side, the element NODE identity must also agree, so the surviving twin
   * is the one actually kept.
   *
   * `blockHashes[i].tokenIndex` is the source token index of baseline
   * element i. Because the lexer emits tokens in document order and the
   * alignment pairs them in order, the element token indices are strictly
   * increasing, so the region is a contiguous source span.
   *
   * Returns null only when the structure is empty. A pure insert of an
   * EMPTY block (Shift+Enter, or a bare Enter that leaves an empty
   * paragraph) has no region text but must still splice -- the inserted
   * empty block contributes nothing, and the untouched prefix/suffix keep
   * their bytes. Falling back here would canonicalize the whole file. */
  function structuralSplice(els, baseKeys, curKeys) {
    const n = baseKeys.length;
    const m = curKeys.length;
    if (!n || !m) return null;
    // A key used by more than one block on either side is ambiguous: a
    // key match alone cannot say which twin survived. These require the
    // element node to be identical too.
    const dupes = new Set();
    const seen = new Set();
    for (const k of baseKeys) {
      if (seen.has(k)) dupes.add(k);
      seen.add(k);
    }
    seen.clear();
    for (const k of curKeys) {
      if (seen.has(k)) dupes.add(k);
      seen.add(k);
    }
    const sameAsBaseline = (i, j) =>
      baseKeys[i] === curKeys[j] &&
      (!dupes.has(baseKeys[i]) || blockHashes[i].el === els[j]);
    // Unchanged prefix and suffix, by position.
    let pre = 0;
    while (pre < n && pre < m && sameAsBaseline(pre, pre)) pre++;
    let suf = 0;
    while (suf < n - pre && suf < m - pre &&
           sameAsBaseline(n - 1 - suf, m - 1 - suf)) suf++;
    const baseStart = pre;
    const baseEnd = n - suf;      // exclusive
    const curStart = pre;
    const curEnd = m - suf;       // exclusive
    const e = blockHashes.map((p) => p.tokenIndex);
    // Baseline token span the region replaces. For a pure insert
    // (baseStart === baseEnd) the region has no baseline token of its own;
    // it is placed just before the next baseline element's token (or at
    // EOF), so the separating gap is kept by the prefix.
    const firstRegionTok = baseStart < baseEnd
      ? e[baseStart] : (baseEnd < n ? e[baseEnd] : sourceBlocks.length);
    const lastRegionTok = baseStart < baseEnd ? e[baseEnd - 1] : firstRegionTok - 1;
    const prefixPart = sourceBlocks.slice(0, firstRegionTok)
      .map((b) => b.raw).join("");
    const suffixPart = sourceBlocks.slice(lastRegionTok + 1)
      .map((b) => b.raw).join("");
    // Serialize the current elements in the changed region. A current
    // element that is the SAME NODE as a baseline element AND whose content
    // key still matches survived unedited (it is in the region only because
    // an adjacent block was added or removed) -> keep its original raw
    // bytes. Without the key check an edit to that block would be silently
    // discarded (the node is identical, but its text changed). Anything
    // else -- new, edited, or a re-created node -- is re-serialized. An
    // empty block serializes to "" and contributes nothing; that absence is
    // what keeps a pure empty-line insert byte-identical.
    const regionBaselineByNode = new Map();
    for (let i = baseStart; i < baseEnd; i++) {
      regionBaselineByNode.set(blockHashes[i].el, i);
    }
    const regionParts = [];
    // The baseline token index each region part maps to (null for a block
    // created by the edit). Used to seat a region definition accurately.
    const regionTokens = [];
    for (let i = curStart; i < curEnd; i++) {
      const kept = regionBaselineByNode.get(els[i]);
      if (kept != null && curKeys[i] === blockHashes[kept].key) {
        regionParts.push(sourceBlocks[e[kept]].raw.replace(BLANK_LINE_TRIM_RE, ""));
        regionTokens.push(e[kept]);
        continue;
      }
      const ser = serializeEditedElement(els[i]).replace(BLANK_LINE_TRIM_RE, "");
      if (ser) {
        regionParts.push(ser);
        regionTokens.push(kept != null ? e[kept] : null);
      }
    }
    // A link-reference definition token has no DOM element, so it is in
    // neither the prefix nor the suffix and the region loop above never
    // emits it: a delete that straddles a definition would drop the line.
    // Re-insert each definition that sits strictly inside the region span,
    // in source order, after the region element it follows. The anchor is
    // the count of SURVIVING region parts whose baseline token precedes the
    // definition, so a definition stays next to the block it preceded even
    // when other blocks in the region were deleted.
    const regionDefs = [];
    for (let t = firstRegionTok + 1; t < lastRegionTok; t++) {
      const blk = sourceBlocks[t];
      if (!blk || blk.type !== "def") continue;
      let anchor = 0;
      for (const tok of regionTokens) {
        if (tok != null && tok < t) anchor++;
      }
      regionDefs.push({
        at: anchor,
        // Drop the definition's own trailing blank line: the region join
        // re-adds the separator, and keeping both would double it when the
        // definition is not the last region part.
        raw: blk.raw.replace(/\s+$/, ""),
      });
    }
    for (let k = regionDefs.length - 1; k >= 0; k--) {
      const d = regionDefs[k];
      if (!d.raw) continue;
      const at = Math.min(d.at, regionParts.length);
      regionParts.splice(at, 0, d.raw);
    }
    let md = prefixPart;
    if (regionParts.length) {
      // Exactly one blank line between the prefix's last block and the
      // region's first. A blank-line run already ending the prefix is left
      // alone (a run is preserved); only a missing separator is added.
      if (md && !/\n\n$/.test(md)) md = md.replace(/\n+$/, "") + SEGMENT_SEPARATOR;
      md += regionParts.join(SEGMENT_SEPARATOR);
    }
    // A suffix that is only the empty list item's marker space (" \n") is
    // not a block and not a blank run: appending it wrote a line holding one
    // space after an outdent. A real trailing blank run (two or more
    // newlines) is still kept verbatim.
    const straySuffix = !!suffixPart && !suffixPart.trim() &&
      (suffixPart.match(/\n/g) || []).length <= 1;
    if (suffixPart && !straySuffix) {
      if (md && !/\n\n$/.test(md)) md = md.replace(/\n+$/, "") + SEGMENT_SEPARATOR;
      md += suffixPart.replace(/^\n+/, "");
      if (!/\n$/.test(md)) md += "\n";
    } else if (regionParts.length) {
      // Append at EOF. Match the serializer's block convention (each block
      // terminated by a blank line) so a structural add writes the same
      // trailing bytes the whole-DOM path did.
      md = md.replace(/\n+$/, "") + "\n\n";
    } else if (baseEnd > baseStart) {
      // Pure delete at EOF. The prefix already carries the gap bytes that
      // preceded the deleted block -- the user's blank-line run -- so keep
      // them exactly (the previous code trimmed to a single newline and
      // silently collapsed that run). Only ensure a file with content ends
      // with a newline; a fully emptied file stays empty.
      md = prefixPart;
      if (md && !/\n$/.test(md)) md += "\n";
    } else {
      // Pure empty insert at EOF: keep exactly one trailing newline.
      md = md.replace(/\n+$/, "\n");
    }
    return md;
  }

  /* --- layout editor: permutation branch and baseline --------------- */

  /* True when the saved source has the shape the permutation branch can
   * rewrite safely: only element tokens that render exactly one element
   * and blank-line `space` tokens. A link-reference definition, an HTML
   * comment or a multi-element raw-HTML token refuses; aux drift refuses. */
  function isReorderableSource() {
    if (!active || !sourceBlocks) return false;
    if (rootAuxCount() !== rootAuxBaseline) return false;
    for (const tok of sourceBlocks) {
      if (!tok) return false;
      if (tok.type === "space") continue;
      if (tok.type === "def") return false;
      if (tokenElementCount(tok) !== 1) return false;
    }
    return true;
  }

  /* The saved key of one element token's raw bytes: parsed with marked in
   * a detached root, normalized like a saved render, and keyed with the
   * same savedElementKey the render check uses. Null when the raw does
   * not parse to exactly one element. */
  function savedTokenKey(raw) {
    if (!window.marked || !raw) return null;
    const holder = document.createElement("div");
    try {
      holder.innerHTML = window.marked.parse(raw,
        { gfm: true, breaks: false });
    } catch (_) { return null; }
    normalizeForComparison(holder);
    normalizePluginForCompare(holder);
    let only = null;
    let count = 0;
    for (const child of holder.children) {
      only = child;
      count += 1;
    }
    if (count !== 1) return null;
    return savedElementKey(only);
  }

  /* Split the baseline source into element-token entries. Cached per
   * sourceBlocks array because the token raws and their keys do not
   * change until the baseline is re-seated. */
  function collectLayoutBaseline() {
    if (!sourceBlocks) return { ok: false, reason: "source-shape" };
    let data = layoutBaselineCache;
    if (!data || data.blocks !== sourceBlocks) {
      const tokens = sourceBlocks;
      const entries = [];
      let leadingGap = "";
      let firstTok = -1;
      let lastTok = -1;
      for (let ti = 0; ti < tokens.length; ti++) {
        const tok = tokens[ti];
        if (!tok) return { ok: false, reason: "source-shape" };
        if (tok.type === "space") continue;
        if (tok.type === "def") return { ok: false, reason: "source-shape" };
        if (tokenElementCount(tok) !== 1) {
          return { ok: false, reason: "source-shape" };
        }
        if (firstTok < 0) {
          firstTok = ti;
          leadingGap = tokens.slice(0, ti).map((t) => t.raw || "").join("");
        }
        const raw = tok.raw || "";
        if (!raw) return { ok: false, reason: "source-shape" };
        const core = raw.replace(/\n+$/, "");
        const tail = raw.slice(core.length);
        const savedKey = savedTokenKey(raw);
        if (savedKey == null) return { ok: false, reason: "source-shape" };
        entries.push({
          tokenIndex: ti, raw: raw, core: core, tail: tail, savedKey: savedKey,
        });
        lastTok = ti;
      }
      if (firstTok < 0) {
        leadingGap = tokens.map((t) => t.raw || "").join("");
      }
      let eofSuffix = "";
      if (lastTok >= 0) {
        const lastEntry = entries[entries.length - 1];
        eofSuffix = lastEntry.tail +
          tokens.slice(lastTok + 1).map((t) => t.raw || "").join("");
      }
      const seenKeys = new Set();
      let hasDuplicateKeys = false;
      for (const entry of entries) {
        if (seenKeys.has(entry.savedKey)) { hasDuplicateKeys = true; break; }
        seenKeys.add(entry.savedKey);
      }
      data = {
        blocks: tokens,
        entries: entries,
        leadingGap: leadingGap,
        eofSuffix: eofSuffix,
        hasDuplicateKeys: hasDuplicateKeys,
      };
      layoutBaselineCache = data;
    }
    const elByToken = new Map();
    if (blockHashes) {
      for (const pair of blockHashes) {
        if (pair && pair.tokenIndex != null) {
          elByToken.set(pair.tokenIndex, pair.el || null);
        }
      }
    }
    return {
      ok: true,
      entries: data.entries.map((entry) => ({
        tokenIndex: entry.tokenIndex,
        raw: entry.raw,
        core: entry.core,
        tail: entry.tail,
        savedKey: entry.savedKey,
        el: elByToken.get(entry.tokenIndex) || null,
      })),
      leadingGap: data.leadingGap,
      eofSuffix: data.eofSuffix,
      hasDuplicateKeys: data.hasDuplicateKeys,
    };
  }

  /* A top-level element that writes no bytes: an empty caret placeholder
   * or an empty zero-byte <p>/<div>. Not a row; filtered from the
   * candidate and the intended render signature. */
  function isLayoutArtifactNode(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (el.hasAttribute(CARET_P_ATTR) && isEmptyCaretParagraph(el)) return true;
    return isZeroByteTopBlock(el);
  }

  function filterLayoutBlocks(nodes) {
    const out = [];
    for (const el of nodes || []) {
      if (!el || el.nodeType !== Node.ELEMENT_NODE) continue;
      if (isLayoutArtifactNode(el)) continue;
      out.push(el);
    }
    return out;
  }

  /* Match live elements to baseline element-token entries by content key.
   * Unique keys pair by key; duplicate keys pair by node identity through
   * blockHashes. Unmatched live elements sharing a node with an unmatched
   * baseline entry are edited blocks. A duplicate group the identity
   * cannot resolve is ambiguous (strict) or left unpaired (permissive,
   * the baseline row model). */
  function matchBlocks(baseEntries, curEls, curKeys, opts) {
    const strict = !opts || opts.strict !== false;
    const editedByNode = !opts || opts.editedByNode !== false;
    const baseByKey = new Map();
    const curByKey = new Map();
    for (let i = 0; i < baseEntries.length; i++) {
      const k = baseEntries[i].savedKey;
      if (!baseByKey.has(k)) baseByKey.set(k, []);
      baseByKey.get(k).push(i);
    }
    for (let j = 0; j < curKeys.length; j++) {
      const k = curKeys[j];
      if (!curByKey.has(k)) curByKey.set(k, []);
      curByKey.get(k).push(j);
    }
    const pairOfCur = new Array(curEls.length).fill(-1);
    const usedBase = new Array(baseEntries.length).fill(false);

    // 1. Keys present once on each side pair by key.
    for (const [key, curList] of curByKey) {
      const baseList = baseByKey.get(key) || [];
      if (curList.length === 1 && baseList.length === 1) {
        pairOfCur[curList[0]] = baseList[0];
        usedBase[baseList[0]] = true;
      }
    }

    // 2. Duplicate-key groups pair by node identity.
    const keys = new Set();
    for (const k of baseByKey.keys()) keys.add(k);
    for (const k of curByKey.keys()) keys.add(k);
    for (const key of keys) {
      const baseList = (baseByKey.get(key) || []).filter((i) => !usedBase[i]);
      const curList = (curByKey.get(key) || []).filter((j) => pairOfCur[j] < 0);
      if (!baseList.length && !curList.length) continue;
      if (!baseList.length || !curList.length) continue;
      if (baseList.length === 1 && curList.length === 1) {
        pairOfCur[curList[0]] = baseList[0];
        usedBase[baseList[0]] = true;
        continue;
      }
      if (!blockHashes) {
        if (strict) return { ok: false, reason: "duplicate-ambiguous" };
        continue;
      }
      let pairs = 0;
      for (const j of curList) {
        const curEl = curEls[j];
        for (const i of baseList) {
          if (usedBase[i]) continue;
          const baseEl = baseEntries[i].el;
          if (baseEl && baseEl === curEl) {
            pairOfCur[j] = i;
            usedBase[i] = true;
            pairs += 1;
            break;
          }
        }
      }
      const need = Math.min(baseList.length, curList.length);
      if (pairs < need && strict) {
        return { ok: false, reason: "duplicate-ambiguous" };
      }
    }

    // 3. An unmatched live element sharing a node with an unmatched
    // baseline entry is that block after an edit. The row model leaves
    // it unpaired (it carries no token); the write path pairs it so its
    // token index still counts for moved.
    if (editedByNode) {
      const baseByEl = new Map();
      for (let i = 0; i < baseEntries.length; i++) {
        if (usedBase[i]) continue;
        const baseEl = baseEntries[i].el;
        if (baseEl && !baseByEl.has(baseEl)) baseByEl.set(baseEl, i);
      }
      for (let j = 0; j < curEls.length; j++) {
        if (pairOfCur[j] >= 0) continue;
        const i = baseByEl.get(curEls[j]);
        if (i !== undefined && !usedBase[i]) {
          pairOfCur[j] = i;
          usedBase[i] = true;
        }
      }
    }

    const pairedBase = [];
    for (let j = 0; j < pairOfCur.length; j++) {
      if (pairOfCur[j] >= 0) pairedBase.push(pairOfCur[j]);
    }
    let moved = false;
    for (let k = 1; k < pairedBase.length; k++) {
      if (pairedBase[k] <= pairedBase[k - 1]) { moved = true; break; }
    }
    return { ok: true, pairs: pairOfCur, moved: moved };
  }

  /* Build and verify the reordered Markdown for an ordered set of live
   * blocks. The candidate keeps every unchanged block's exact bytes, uses
   * one blank-line separator for every adjacency, and preserves the
   * baseline's leading gap and EOF shape. */
  function assembleLayoutCandidate(base, filtered, match, curKeys) {
    const pieces = [];
    for (let j = 0; j < filtered.length; j++) {
      const bi = match.pairs[j];
      if (bi >= 0) {
        const entry = base.entries[bi];
        if (curKeys[j] === entry.savedKey) {
          pieces.push(entry.core);
        } else {
          pieces.push(
            serializeEditedElement(filtered[j]).replace(BLANK_LINE_TRIM_RE, ""));
        }
      } else {
        pieces.push(
          serializeEditedElement(filtered[j]).replace(BLANK_LINE_TRIM_RE, ""));
      }
    }
    const md = base.leadingGap + pieces.join(SEGMENT_SEPARATOR) + base.eofSuffix;
    const check = verifySavedRender(md, curKeys);
    if (!check.match) return { ok: false, reason: "render-mismatch" };
    return { ok: true, markdown: md };
  }

  /* True when the preserved node identity maps a live top-level block to
   * a different baseline index than its current position: duplicate twin
   * blocks can swap without changing the positional key sequence. */
  function hasIdentityReorder(base, filtered) {
    if (!blockHashes) return false;
    const baseIndexByEl = new Map();
    for (let i = 0; i < base.entries.length; i++) {
      const el = base.entries[i].el;
      if (el) baseIndexByEl.set(el, i);
    }
    if (!baseIndexByEl.size) return false;
    for (let j = 0; j < filtered.length; j++) {
      const bi = baseIndexByEl.get(filtered[j]);
      if (bi !== undefined && bi !== j) return true;
    }
    return false;
  }

  /* The permutation branch: `none` lets every existing splice path run
   * unchanged; `reorder` carries the candidate or a refusal reason. */
  function permutationCandidate(orderedEls) {
    if (!isReorderableSource()) return { status: "none" };
    const base = collectLayoutBaseline();
    if (!base.ok) return { status: "none" };
    const filtered = filterLayoutBlocks(orderedEls);
    const curKeys = filtered.map(liveElementKey);
    const baseKeys = base.entries.map((entry) => entry.savedKey);
    const keysEqualPositionally = curKeys.length === baseKeys.length &&
      curKeys.every((key, i) => key === baseKeys[i]);
    // A positional key match is a non-reorder save: let the existing paths
    // run unchanged, even when duplicate keys have no usable identity.
    // Preserved identity can still show duplicate twins swapped.
    if (keysEqualPositionally && !hasIdentityReorder(base, filtered)) {
      return { status: "none", unchanged: true };
    }
    const match = matchBlocks(base.entries, filtered, curKeys, { strict: true });
    if (!match.ok) {
      return { status: "reorder", ok: false, reason: match.reason };
    }
    const moved = match.moved ||
      (!blockHashes && !keysEqualPositionally);
    if (!moved) return { status: "none" };
    const built = assembleLayoutCandidate(base, filtered, match, curKeys);
    if (!built.ok) {
      return { status: "reorder", ok: false, reason: built.reason };
    }
    return { status: "reorder", ok: true, markdown: built.markdown };
  }

  /* Pure Apply-time preflight: build and verify the candidate for the
   * target node order without mutating the DOM. */
  function layoutPreflight(orderedNodes) {
    if (!isReorderableSource()) return { ok: false, reason: "source-shape" };
    const base = collectLayoutBaseline();
    if (!base.ok) {
      return { ok: false, reason: base.reason || "source-shape" };
    }
    const nodes = Array.isArray(orderedNodes) ? orderedNodes : [];
    const filtered = filterLayoutBlocks(nodes);
    const curKeys = filtered.map(liveElementKey);
    const match = matchBlocks(base.entries, filtered, curKeys, { strict: true });
    if (!match.ok) return { ok: false, reason: match.reason };
    const built = assembleLayoutCandidate(base, filtered, match, curKeys);
    if (!built.ok) return { ok: false, reason: built.reason };
    return { ok: true };
  }

  function layoutCollapse(text) {
    return String(text || "")
      .replace(LAYOUT_ZERO_WIDTH, "")
      .replace(LAYOUT_SPACE_RUN, " ")
      .trim();
  }

  function layoutOwnText(node) {
    if (!node) return "";
    const clone = node.cloneNode(true);
    clone.querySelectorAll(LAYOUT_STRIP_SELECTOR).forEach((n) => n.remove());
    clone.querySelectorAll("br").forEach((br) => {
      br.replaceWith(document.createTextNode(" "));
    });
    return layoutCollapse(clone.textContent || "");
  }

  function layoutFirstSourceLine(text) {
    const lines = String(text || "")
      .replace(LAYOUT_ZERO_WIDTH, "").split(/\r?\n/);
    for (const line of lines) {
      const collapsed = line.replace(LAYOUT_SPACE_RUN, " ").trim();
      if (collapsed) return collapsed;
    }
    return "";
  }

  function layoutIsImageBlock(el) {
    if (el.tagName === "IMG") return true;
    if (el.tagName !== "P") return false;
    if ((el.textContent || "").trim()) return false;
    const kids = el.children;
    return kids.length === 1 && kids[0].tagName === "IMG";
  }

  function layoutHasTaskItem(el) {
    if (el.tagName !== "UL") return false;
    for (const child of el.children) {
      if (child.tagName !== "LI") continue;
      if (taskCheckboxOf(child)) return true;
    }
    return false;
  }

  function layoutTypeInfo(el, plugin) {
    if (plugin) {
      const fence = String(plugin.fence || "").toLowerCase();
      const label = LAYOUT_PLUGIN_LABELS[fence] ||
        plugin.fence || "Block";
      return { kind: "plugin", level: 0, typeLabel: label };
    }
    const tag = el.tagName;
    if (HEADING_TAG_RE.test(tag)) {
      const level = Number(tag.slice(1));
      return { kind: "heading", level: level, typeLabel: "Heading " + level };
    }
    if (layoutIsImageBlock(el)) {
      return {
        kind: tag === "P" ? "paragraph" : "other",
        level: 0,
        typeLabel: "Image",
      };
    }
    if (tag === "P" ||
        (tag === "DIV" && !el.hasAttribute(RAW_HTML_ATTR) &&
         !(el.matches && el.matches(RULE_WRAPPER_SELECTOR)))) {
      return { kind: "paragraph", level: 0, typeLabel: "Paragraph" };
    }
    if (tag === "UL") {
      return {
        kind: "list",
        level: 0,
        typeLabel: layoutHasTaskItem(el) ? "Task list" : "Bulleted list",
      };
    }
    if (tag === "OL") {
      return { kind: "list", level: 0, typeLabel: "Numbered list" };
    }
    if (tag === "PRE") {
      const lang = el.getAttribute(LANG_ATTR) || "";
      return {
        kind: "code",
        level: 0,
        typeLabel: "Code block" + (lang ? " · " + lang : ""),
      };
    }
    if (tag === "TABLE") {
      return { kind: "table", level: 0, typeLabel: "Table" };
    }
    if (tag === "BLOCKQUOTE") {
      return { kind: "quote", level: 0, typeLabel: "Quote" };
    }
    if (tag === "HR" || (el.matches && el.matches(RULE_WRAPPER_SELECTOR))) {
      return { kind: "rule", level: 0, typeLabel: "Rule" };
    }
    if (tag === "FIGURE") {
      return { kind: "figure", level: 0, typeLabel: "Figure" };
    }
    if (el.hasAttribute(RAW_HTML_ATTR)) {
      return { kind: "raw-html", level: 0, typeLabel: "Raw HTML" };
    }
    return { kind: "other", level: 0, typeLabel: "Block" };
  }

  function layoutSummaryInfo(el, kind, typeLabel, plugin) {
    const set = (text, placeholder) => {
      if (text) return { summary: text, summaryEmpty: false };
      return { summary: placeholder, summaryEmpty: true };
    };
    if (kind === "plugin") {
      return set(layoutFirstSourceLine(plugin ? plugin.source : ""), "No source");
    }
    if (kind === "heading") {
      return set(layoutOwnText(el), "Empty heading");
    }
    if (kind === "paragraph") {
      if (typeLabel === "Image") {
        const img = el.tagName === "IMG" ? el : el.querySelector("img");
        const alt = img ? (img.getAttribute("alt") || "") : "";
        return set(layoutCollapse(alt), "No alt text");
      }
      return set(layoutOwnText(el), "Empty paragraph");
    }
    if (kind === "list") {
      let text = "";
      for (const child of el.children) {
        if (child.tagName !== "LI") continue;
        const own = layoutOwnText(child);
        if (own) { text = own; break; }
      }
      return set(text, "Empty list");
    }
    if (kind === "quote") {
      return set(layoutOwnText(el), "Empty quote");
    }
    if (kind === "table") {
      const row = el.rows ? el.rows[0] : el.querySelector("tr");
      let text = "";
      if (row) {
        const cells = row.cells ? Array.from(row.cells)
          : Array.from(row.children);
        text = layoutCollapse(
          cells.map((c) => layoutCollapse(c.textContent || ""))
            .filter(Boolean).join(" · "));
      }
      return set(text, "Empty table");
    }
    if (kind === "code") {
      const code = el.querySelector("code") || el;
      return set(layoutFirstSourceLine(code.textContent || ""),
        "Empty code block");
    }
    if (kind === "rule") {
      return { summary: "No text", summaryEmpty: true };
    }
    if (kind === "figure") {
      const cap = el.querySelector("figcaption");
      return set(layoutCollapse(cap ? cap.textContent : ""), "No caption");
    }
    if (kind === "raw-html") {
      return set(layoutFirstSourceLine(el.outerHTML || ""), "No source");
    }
    if (typeLabel === "Image") {
      const img = el.tagName === "IMG" ? el : null;
      const alt = img ? (img.getAttribute("alt") || "") : "";
      return set(layoutCollapse(alt), "No alt text");
    }
    return set(layoutOwnText(el), "Empty");
  }

  /* The layout editor row model: one row per filtered live top-level
   * block, paired to the saved baseline when a token matches. This is the
   * one gate for the window's open and entry state. */
  function layoutBaseline(opts) {
    const options = opts || {};
    const cheap = options.rows === false;
    if (!active || !viewerContentEl) {
      return { ok: false, reason: "not-active" };
    }
    if (viewerContentEl.getAttribute("contenteditable") !== "true") {
      return { ok: false, reason: "not-active" };
    }
    const path = (NB.viewer && NB.viewer.getPath) ? NB.viewer.getPath() : "";
    if (!path || path !== activePath) {
      return { ok: false, reason: "not-active" };
    }
    if (!sourceBlocks || !isReorderableSource()) {
      return { ok: false, reason: "source-shape" };
    }
    const base = collectLayoutBaseline();
    if (!base.ok) {
      return { ok: false, reason: base.reason || "source-shape" };
    }
    const liveEls = filterLayoutBlocks(topLevelElements());
    if (!liveEls.length) return { ok: false, reason: "no-blocks" };

    // The cheap entry/liveness path avoids the key match when the baseline
    // has no duplicate keys, blockHashes is present and the count matches.
    const needStrictMatch = !cheap || base.hasDuplicateKeys ||
      !blockHashes || liveEls.length !== base.entries.length;
    let match = null;
    if (needStrictMatch) {
      const curKeys = liveEls.map(liveElementKey);
      match = matchBlocks(base.entries, liveEls, curKeys,
        { strict: true, editedByNode: false });
      if (!match.ok) return { ok: false, reason: "source-shape" };
    }
    if (cheap) {
      const out = { ok: true, count: liveEls.length };
      if (options.liveness) {
        out.nodes = liveEls;
        out.openKeys = liveEls.map(changeKeyForElement);
      }
      return out;
    }
    const rows = [];
    for (let i = 0; i < liveEls.length; i++) {
      const node = liveEls[i];
      const bi = match.pairs[i];
      const entry = (bi >= 0 && base.entries[bi]) ? base.entries[bi] : null;
      const plugin = pluginBlockInfo(node);
      const info = layoutTypeInfo(node, plugin);
      const sum = layoutSummaryInfo(node, info.kind, info.typeLabel, plugin);
      rows.push({
        node: node,
        id: i,
        tokenIndex: entry ? entry.tokenIndex : null,
        savedKey: entry ? entry.savedKey : null,
        openKey: changeKeyForElement(node),
        sourceRaw: entry ? entry.raw : null,
        plugin: plugin ? { fence: plugin.fence, source: plugin.source } : null,
        kind: info.kind,
        level: info.level,
        typeLabel: info.typeLabel,
        summary: sum.summary,
        summaryEmpty: sum.summaryEmpty,
      });
    }
    return { ok: true, rows: rows };
  }

  function layoutBaselineState(opts) {
    const merged = Object.assign({}, opts || {}, { rows: false });
    return layoutBaseline(merged);
  }

  /* Re-render Markdown into #viewer-content (same pipeline as
   * viewer.js's render, minus the outline/scroll-sync setup which the
   * viewer already owns). We call NB.viewer's internal render by
   * emitting a file:open event which causes a re-activate; but simpler:
   * we just set innerHTML via marked directly, then post-process. */
  /* --- atomic rendered blocks -------------------------------------- */
  /* A rendered plugin block (mermaid / wavedrom / katex / graphviz /
   * html-live) is NOT text: it has no caret line box. Chromium still
   * moves the caret onto such a block when the user arrow-walks past
   * it, and because that caret position has no client rect the browser
   * scrolls the WHOLE element into view -- on a tall block (a
   * full-height html-live demo) the viewport leaps to the document top
   * or bottom ("the cursor jumps").
   *
   * Marking them contenteditable=false makes them atomic: the caret
   * skips straight from the block before to the block after, exactly as
   * it does for an <hr>. The click-to-edit swap (onBlockClick ->
   * editPluginSource) still fires -- click-to-edit reads the DOM, it
   * does not need the container to be editable -- and the source <pre>
   * it creates is given contenteditable="true" explicitly. */
  const ATOMIC_BLOCK_SELECTOR = PLUGIN_CONTAINER_SELECTOR;
  const ATOMIC_BLOCK_MARKER = "data-hybrid-atomic";

  function markOneAtomic(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return;
    // Already non-editable (a re-run, or nested in an atomic parent):
    // nothing to do. In jsdom isContentEditable is undefined, so the
    // attributes are still applied there.
    if (el.isContentEditable === false) return;
    el.setAttribute("contenteditable", "false");
    el.setAttribute(ATOMIC_BLOCK_MARKER, "1");
  }

  function markAtomicBlocks(root) {
    (root || viewerContentEl).querySelectorAll(ATOMIC_BLOCK_SELECTOR)
      .forEach(markOneAtomic);
  }

  function unmarkAtomicBlocks(root) {
    (root || viewerContentEl).querySelectorAll("[" + ATOMIC_BLOCK_MARKER + "]")
      .forEach((el) => {
        el.removeAttribute("contenteditable");
        el.removeAttribute(ATOMIC_BLOCK_MARKER);
      });
  }

  /* Renderer bundles load lazily, so a container can appear AFTER
   * enter() already marked the existing ones (cold loads, slow network).
   * Watch for added nodes while the mode is active and mark the new
   * containers too; without this the arrow-walk bug would come back for
   * any block rendered after the mode was entered. Disconnected on
   * exit().
   *
   * Only the ADDED subtrees are inspected -- a full re-scan on every
   * mutation would run the selector over the whole note on each
   * keystroke. */
  let atomicObserver = null;

  function watchAtomicBlocks() {
    if (atomicObserver || !window.MutationObserver) return;
    atomicObserver = new MutationObserver((records) => {
      if (!active) return;
      for (const rec of records) {
        if (!rec.addedNodes || !rec.addedNodes.length) continue;
        rec.addedNodes.forEach((node) => {
          if (node.nodeType !== Node.ELEMENT_NODE) return;
          if (node.matches && node.matches(ATOMIC_BLOCK_SELECTOR)) {
            markOneAtomic(node);
          }
          if (node.querySelectorAll) markAtomicBlocks(node);
        });
      }
    });
    atomicObserver.observe(viewerContentEl, { childList: true, subtree: true });
  }

  function unwatchAtomicBlocks() {
    if (!atomicObserver) return;
    atomicObserver.disconnect();
    atomicObserver = null;
  }

  /* Record every fence's AUTHORED language and drop the `language-*`
   * class highlight.js appends when it auto-detects a bare fence.
   * markdown's own class is the first token (`language-python`), while
   * highlight.js appends its guess after `hljs`; the first token is
   * therefore the authored value and a leading `hljs` means "bare".
   * Runs both after marked.parse (capture) and after highlight.js
   * (strip), and on enter() because the preview DOM is reused. */
  function captureFenceLanguages(root) {
    (root || viewerContentEl).querySelectorAll("pre").forEach((pre) => {
      const code = pre.querySelector("code");
      if (!code) return;
      let lang = pre.getAttribute(LANG_ATTR);
      if (lang === null) {
        const first = (code.className || "").trim().split(/\s+/)[0] || "";
        const m = first.match(/^language-([\w+-]+)$/);
        lang = m ? m[1] : "";
        pre.setAttribute(LANG_ATTR, lang);
      }
      const classes = (code.className || "").split(/\s+/)
        .filter((c) => c && !/^language-/.test(c));
      if (lang) classes.unshift("language-" + lang);
      code.className = classes.join(" ");
    });
  }

  /* Mark the elements that came from the note's own source as authored
   * raw HTML: every top-level block tag outside Markdown's own output, and
   * every inline/quote/list-nested element Markdown cannot express. The
   * marker is set from the freshly rendered DOM, so a clipboard wrapper or
   * an engine span pasted or typed later is never marked and is unwrapped
   * instead (Q9). Renderer containers are excluded: they own their fenced
   * source and serialize through the blocks registry. */
  /* Mark the top-level raw-HTML blocks on `root`. Exported so the viewer
   * and exporter can run the same provenance before the list-category pass
   * (so frozen raw HTML stays frozen) and strip the marker afterwards. */
  function markRawBlockProvenance(root) {
    const scope = root || viewerContentEl;
    if (!scope || !scope.children) return;
    Array.from(scope.children).forEach((el) => {
      if (el.hasAttribute(RAW_HTML_ATTR)) return;
      // The inline todo span and its descendants are app-owned content
      // with their own Turndown rule, not authored raw HTML.
      if (el.matches && el.matches(TODO_SPAN_SELECTOR)) return;
      if (el.closest && el.closest(TODO_SPAN_SELECTOR)) return;
      if (el.getAttribute("contenteditable") === "false") return;
      if (PLUGIN_CONTAINER_SELECTOR && el.matches(PLUGIN_CONTAINER_SELECTOR)) return;
      // A block tag outside Markdown's output, or a Markdown block (a
      // heading, a paragraph) carrying an authored id the viewer kept on
      // data-nb-id: Markdown cannot express that attribute, so the element
      // keeps its own markup.
      if (RAW_HTML_TAGS.has(el.tagName) || el.hasAttribute(RAW_ID_ATTR)) {
        el.setAttribute(RAW_HTML_ATTR, "1");
      }
    });
  }

  function markRawHtmlBlocks(root) {
    const scope = root || viewerContentEl;
    markRawBlockProvenance(scope);
    scope.querySelectorAll("*").forEach((el) => {
      if (el.hasAttribute("data-nb-list-category")) return;
      if (el.matches && el.matches(TODO_SPAN_SELECTOR)) return;
      if (el.closest && el.closest(TODO_SPAN_SELECTOR)) return;
      if (el.hasAttribute(AUTHORED_ATTR)) return;
      if (el.closest("[" + RAW_HTML_ATTR + "]")) return;
      if (PLUGIN_CONTAINER_SELECTOR && el.closest(PLUGIN_CONTAINER_SELECTOR)) return;
      if (el.hasAttribute("data-wikilink") ||
          el.hasAttribute("data-wikilink-raw")) return;
      if (AUTHORED_ELEMENT_TAGS.has(el.tagName)) {
        el.setAttribute(AUTHORED_ATTR, "1");
        return;
      }
      if (el.tagName === "IMG" && !isMarkdownImage(el)) {
        el.setAttribute(AUTHORED_ATTR, "1");
        return;
      }
      if (el.tagName === "A" && !isMarkdownLink(el)) {
        el.setAttribute(AUTHORED_ATTR, "1");
      }
    });
  }

  function isMarkdownImage(el) {
    return Array.from(el.attributes)
      .every((a) => MARKDOWN_IMG_ATTRS.indexOf(a.name) !== -1);
  }

  function isMarkdownLink(el) {
    return Array.from(el.attributes).every((a) =>
      MARKDOWN_A_ATTRS.indexOf(a.name) !== -1 ||
      a.name === "data-wikilink" || a.name === "data-wikilink-raw");
  }

  function renderMarkdown(md) {
    if (!window.marked) return;
    viewerContentEl.innerHTML = marked.parse(md,
      { gfm: true, breaks: false });
    markRawHtmlBlocks(viewerContentEl);
    // Give inline todo marks their box child, placeholder state and edge
    // caret slots before anything measures or serializes the DOM.
    normalizeTodoMarks(viewerContentEl);
    // Drop marked's task-item separator space (see viewer.js
    // stripTaskItemSpaces): without this the caret at an item's start
    // types before the space ("X first") and the text sits one space
    // right of a plain item.
    if (NB.viewer && NB.viewer.stripTaskItemSpaces) {
      NB.viewer.stripTaskItemSpaces(viewerContentEl);
    }
    if (NB.listCategories) NB.listCategories.apply(viewerContentEl);
    if (NB.resetHeadingIds) NB.resetHeadingIds(viewerContentEl);
    if (NB.dedupeRawIds) NB.dedupeRawIds(viewerContentEl);
    viewerContentEl.querySelectorAll("h1,h2,h3,h4,h5,h6").forEach((h) => {
      // Reuse viewer's heading-id logic for consistency (deduped against
      // the app shell's ids, base slug kept on the element).
      if (NB.assignHeadingId) NB.assignHeadingId(h);
      else if (NB.slugify) h.id = NB.slugify(h.textContent);
    });
    captureFenceLanguages(viewerContentEl);
    if (window.hljs) {
      viewerContentEl.querySelectorAll("pre code").forEach((el) => {
        try { hljs.highlightElement(el); } catch (_) {}
      });
      // highlight.js appends its auto-detected language to a bare fence;
      // strip it so turndown cannot write an info string the user never
      // authored. The token colours stay.
      captureFenceLanguages(viewerContentEl);
    }
    if (NB.blocks && NB.blocks.renderAll) {
      NB.blocks.renderAll(viewerContentEl);
    }
    // Make task-list checkboxes interactive: marked renders them
    // disabled, so remove the disabled flag so the user can click to
    // toggle. The click handler below flips `checked` and marks dirty;
    // turndown then emits [x]/[ ] on save.
    enableCheckboxes();
    // Empty list items get a zero-width-space placeholder so their
    // markers render (see ensureListMarker).
    addListPlaceholders();
    // Give every empty block a caret line box so a text caret can sit in
    // it (an empty heading has zero height and the caret is redirected
    // into the next block -- see addEmptyLineBoxes).
    addEmptyLineBoxes();
    // Unwrap <thead> so Firefox can arrow-walk through table rows (see
    // flattenTheads).
    flattenTheads();
    // Make rendered plugin blocks atomic so arrow-walking past them
    // doesn't park the caret on a rect-less element and fling the
    // viewport to the top/bottom (see markAtomicBlocks).
    markAtomicBlocks();
    // A live session re-wraps the rules of the fresh render.
    if (active) wrapRules();
    // Reparsing collapsed marked's separating root text nodes; re-seat the
    // aux count so the splice baseline matches the rewritten DOM.
    rebaseRootAux();
    // The render replaced #viewer-content's children, so any window that
    // owns a node from the previous render is now stale.
    NB.evt.emit("hybrid:rerendered");
  }

  /* Apply the structural normalization renderMarkdown applies, in the same
   * order, to a detached tree: the viewer's passes that change SHAPE,
   * minus what only makes the surface editable (no plugin render -- a
   * plugin block is compared by its fence source -- and no heading ids).
   * The saved side of the saved-equals-viewed check runs through this so
   * the list of passes exists once. */
  function normalizeForComparison(root) {
    if (!root) return root;
    markRawHtmlBlocks(root);
    if (NB.viewer && NB.viewer.stripTaskItemSpaces) {
      NB.viewer.stripTaskItemSpaces(root);
    }
    if (NB.listCategories) NB.listCategories.apply(root);
    // renderMarkdown's own order below: the checkbox, placeholder, and
    // line-box passes precede the thead flatten.
    enableCheckboxes(root);
    addListPlaceholders(root);
    addEmptyLineBoxes(root);
    flattenTheads(root);
    return root;
  }

  /* --- edit bar integration -------------------------------------- */

  /* The edit bar's buttons (editbar.js) talk to NB.cmEditor, which is
   * the CodeMirror bridge. In hybrid mode there is no CM editor -- the
   * user is editing the DOM directly. We intercept the edit bar clicks
   * and run document.execCommand formatting instead, which is the
   * classic contentEditable approach and works well for inline
   * formatting (bold, italic, etc.). Line-level actions (headings,
   * lists) are handled by toggling the semantic element. */
  function execCommand(cmd, value) {
    try { document.execCommand(cmd, false, value); }
    catch (_) { /* jsdom / browsers without execCommand -- no-op */ }
    viewerContentEl.focus();
    onContentChange();
  }

  /* Tags wrapBlock must never claim as "the block". A table's structure
   * belongs to the GFM table rules -- replacing a TD/TH with a heading
   * would rip the cell's contents out of the table and replacing the
   * TABLE/TR/TBODY would delete every other row. PRE carries a fenced
   * code block's source; wrapping it in a heading destroys the fence
   * and dumps the raw source into the note body. When the climb lands
   * on any of these, the action is refused (null) rather than
   * "repaired": there is no single sensible block to convert. */
  const WRAP_BLOCK_REFUSED_TAGS = ["TABLE", "THEAD", "TBODY", "TFOOT", "TR", "TD", "TH", "PRE"];

  /* The nearest ancestor of `node` (up to but not including the editor
   * root) that a block transform must not touch, or null. Checks the
   * refused tags AND containment: the app's own stylesheet makes
   * `pre code { display:block }`, so wrapBlock's display-based climb can
   * stop on the <code> INSIDE a fence (tag not in the refused list)
   * long before it reaches the <PRE> -- replacing that <code> with a
   * heading still destroys the fence, the copy button and the
   * language-* class, so the check must look at ancestors too. */
  function insideProtectedBlock(node) {
    let el = node;
    while (el && el !== viewerContentEl) {
      if (WRAP_BLOCK_REFUSED_TAGS.indexOf(el.tagName) !== -1) return el;
      el = el.parentElement;
    }
    return null;
  }

  /* Re-anchor the selection into the element a block transform
   * produced. replaceWith/remove detaches the node the live range
   * pointed into, so the browser collapses the range to the editor root
   * and a second toggle resolves to nothing.
   *
   * The user's gesture decides the restored shape: a text selection is
   * kept as a selection over the produced block (so a range the user
   * picked stays highlighted), while a plain caret stays a collapsed
   * caret at the block's end -- selecting the whole block on a click
   * would make a following keystroke replace it. Callers pass
   * `wasCollapsed` captured before the DOM surgery. */
  function reselectBlock(el, wasCollapsed) {
    if (!el) return;
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    if (wasCollapsed) range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
    viewerContentEl.focus({ preventScroll: true });
  }

  /* A list item needs its caret inside a text node, not at the <li>
   * element boundary: the element boundary has no line box of its own in
   * some engines, so the caret paints on the line above and typing looks
   * misplaced. */
  function reselectListItem(li, wasCollapsed) {
    if (!li) return;
    if (!wasCollapsed) { reselectBlock(li, false); return; }
    setSelectionToRange(listItemCaretRange(li, true));
    viewerContentEl.focus({ preventScroll: true });
  }

  /* Carry the fresh-line marker across a block transform. A line opened
   * at a rule edge (openLineAtCaretRule / openRuleEdgeLine) is marked so
   * the next keystroke does not open a second line above it. Turning it
   * into a heading or a quote replaces the element, so the marker must
   * move to the new one -- otherwise typing `# ` below a rule made an
   * empty <h1>, and the first title character opened another line above
   * it, leaving the typed title in a stray paragraph. */
  function keepCaretMarker(from, to) {
    if (from.hasAttribute(CARET_P_ATTR)) {
      to.setAttribute(CARET_P_ATTR, from.getAttribute(CARET_P_ATTR));
    }
  }

  /* Wrap the selection in an element with the given tag. Used for
   * headings (h1-h6) and blockquote. Operates on the current selection
   * inside #viewer-content. Returns the element the block became
   * (the new tag, or the <p> it toggled back to), or null when the
   * selection resolves to a block the transform must not touch. */
  function wrapBlock(tag) {
    const sel = window.getSelection();
    if (!sel.rangeCount) return null;
    let range = sel.getRangeAt(0);
    const wasCollapsed = range.collapsed;
    // Expand to the whole block (the nearest block ancestor).
    let block = range.commonAncestorContainer;
    if (block.nodeType === Node.TEXT_NODE) block = block.parentElement;
    // Never convert inside a table/fence: this covers the <code> inside
    // a <pre> (see insideProtectedBlock) as well as the climb below.
    if (insideProtectedBlock(block)) return null;
    while (block && block !== viewerContentEl) {
      if (WRAP_BLOCK_REFUSED_TAGS.indexOf(block.tagName) !== -1) return null;
      const display = window.getComputedStyle(block).display;
      if (display === "block" || /^(H[1-6]|P|UL|OL|BLOCKQUOTE|PRE|LI)$/.test(block.tagName)) break;
      block = block.parentElement;
    }
    if (!block || block === viewerContentEl) return null;
    // Toggle: if already this tag, convert back to <p>.
    let made = null;
    if (block.tagName === tag.toUpperCase()) {
      const p = document.createElement("p");
      while (block.firstChild) p.appendChild(block.firstChild);
      keepCaretMarker(block, p);
      block.replaceWith(p);
      made = p;
      reselectBlock(made, wasCollapsed);
    } else {
      const el = document.createElement(tag);
      while (block.firstChild) el.appendChild(block.firstChild);
      keepCaretMarker(block, el);
      block.replaceWith(el);
      made = el;
      reselectBlock(made, wasCollapsed);
    }
    onContentChange();
    return made;
  }

  /* --- clear formatting ------------------------------------------ */

  /* Inline tags Clear-formatting unwraps. Links and images carry
   * content, not styling, so they are never touched. */
  const CLEAR_INLINE_SELECTOR = "strong,b,em,i,s,del,strike,u,code";

  /* Tags that may not sit inside a <p>. Flattening a list item keeps
   * them as their own top-level block, in document order. */
  const LIST_ITEM_BLOCK_TAGS =
    ["P", "DIV", "UL", "OL", "LI", "PRE", "TABLE", "BLOCKQUOTE", "HR",
      "FIGURE", "H1", "H2", "H3", "H4", "H5", "H6"];

  /* Unwrap `el`, moving its children up to its parent. */
  function unwrapElement(el) {
    const parent = el.parentNode;
    while (el.firstChild) parent.insertBefore(el.firstChild, el);
    parent.removeChild(el);
  }

  /* Inline unwrapping skips a code fence and any atomic plugin block --
   * its live rendered markup is chrome, not note content, so unwrapping
   * it would mutate the view and dirty the document spuriously. Unlike a
   * block transform it MAY act inside a table cell: unwrapping a
   * <strong> there does not damage the table. */
  function insideClearInlineProtected(el) {
    if (el.closest("pre")) return true;
    return !!(el.closest("[" + ATOMIC_BLOCK_MARKER + "], " + ATOMIC_BLOCK_SELECTOR));
  }

  /* Remove inline emphasis inside `block`. Returns true when something
   * was unwrapped, false for an already-plain run. */
  function clearInlineFormatting(block) {
    let changed = false;
    block.querySelectorAll(CLEAR_INLINE_SELECTOR).forEach((el) => {
      if (insideClearInlineProtected(el)) return;
      unwrapElement(el);
      changed = true;
    });
    return changed;
  }

  /* Flatten one list item into the top-level blocks that replace it,
   * inserted before `anchor` in document order. Inline runs become a
   * <p>; a block child (a nested list, a fence, a paragraph) flushes the
   * current run and takes its own place. So `<li>a<ul><li>b</li></ul>c`
   * yields a, b, c -- never an invalid <p><p> nor a reordered run. */
  function flattenListItem(li, parent, anchor) {
    const out = [];
    let p = document.createElement("p");
    const flush = () => {
      if (p.childNodes.length) { parent.insertBefore(p, anchor); out.push(p); }
      p = document.createElement("p");
    };
    Array.from(li.childNodes).forEach((node) => {
      const isBlock = node.nodeType === Node.ELEMENT_NODE &&
        LIST_ITEM_BLOCK_TAGS.indexOf(node.tagName) !== -1;
      if (!isBlock) { p.appendChild(node); return; }
      flush();
      if (node.tagName === "UL" || node.tagName === "OL") {
        Array.from(node.children).forEach((child) => {
          if (child.tagName === "LI") out.push(...flattenListItem(child, parent, anchor));
        });
      } else {
        parent.insertBefore(node, anchor);
        out.push(node);
      }
    });
    flush();
    return out;
  }

  /* Remove block formatting from a top-level block: a heading becomes a
   * <p>, a <blockquote> is lifted (its children cleared as top-level
   * blocks), and a list's items become a run of <p>s. A protected block
   * (table, fence) returns null untouched. Returns the array of top-level
   * nodes that replace `el`, or null when the block needed no transform. */
  function clearTopLevelBlock(el) {
    if (!el || insideProtectedBlock(el)) return null;
    const tag = el.tagName;
    if (/^H[1-6]$/.test(tag)) {
      const p = document.createElement("p");
      while (el.firstChild) p.appendChild(el.firstChild);
      el.replaceWith(p);
      return [p];
    }
    if (tag === "BLOCKQUOTE") {
      const parent = el.parentNode;
      const moved = [];
      while (el.firstChild) {
        moved.push(el.firstChild);
        parent.insertBefore(el.firstChild, el);
      }
      el.remove();
      const out = [];
      moved.forEach((child) => {
        if (child.nodeType !== Node.ELEMENT_NODE) { out.push(child); return; }
        const sub = clearTopLevelBlock(child);
        if (sub) out.push(...sub); else out.push(child);
      });
      return out;
    }
    if (tag === "UL" || tag === "OL") {
      const parent = el.parentNode;
      const anchor = el.nextSibling;
      const out = [];
      Array.from(el.children).forEach((li) => {
        if (li.tagName !== "LI") return;
        out.push(...flattenListItem(li, parent, anchor));
      });
      el.remove();
      return out;
    }
    return null;
  }

  /* The index of the top-level block a range boundary sits in, or -1
   * when the boundary is outside #viewer-content. A boundary on the
   * editor root itself clamps to the nearest block. */
  function blockIndexForPoint(container, offset) {
    const kids = viewerContentEl.children;
    if (!kids.length) return -1;
    if (container === viewerContentEl) {
      return Math.min(Math.max(offset, 0), kids.length - 1);
    }
    let el = container.nodeType === Node.TEXT_NODE ? container.parentElement : container;
    while (el && el.parentNode && el.parentNode !== viewerContentEl) {
      el = el.parentElement;
    }
    if (!el || el.parentNode !== viewerContentEl) return -1;
    return Array.prototype.indexOf.call(kids, el);
  }

  /* True when a range boundary is exactly at the start of `blockEl`:
   * no content of the block precedes it. */
  function pointAtBlockStart(container, offset, blockEl) {
    if (!blockEl) return false;
    try {
      const whole = document.createRange();
      whole.selectNodeContents(blockEl);
      if (!whole.isPointInRange(container, offset)) return false;
      whole.setEnd(container, offset);
      return whole.toString().replace(/\u200B/g, "") === "";
    } catch (_) {
      return false;
    }
  }

  /* The top-level blocks the selection covers. Derived from the two
   * range boundaries rather than intersectsNode: a selection ending
   * exactly at the start of the next block does not include it, and a
   * caret on the editor root still resolves to a block. */
  function clearTargetBlocks(range) {
    let startIdx = blockIndexForPoint(range.startContainer, range.startOffset);
    let endIdx = blockIndexForPoint(range.endContainer, range.endOffset);
    if (startIdx < 0 || endIdx < 0) return [];
    if (endIdx < startIdx) endIdx = startIdx;
    const kids = viewerContentEl.children;
    if (!range.collapsed && endIdx > startIdx &&
        pointAtBlockStart(range.endContainer, range.endOffset, kids[endIdx])) {
      endIdx -= 1;
    }
    const out = [];
    for (let i = startIdx; i <= endIdx; i++) out.push(kids[i]);
    return out;
  }

  /* Re-anchor after Clear replaced one or more blocks. A caret collapses
   * to the end of the first produced block; a text selection spans from
   * the first to the last, so a multi-block pick stays selected. */
  function reselectBlocks(nodes, wasCollapsed) {
    const els = nodes.filter((n) => n && n.nodeType === Node.ELEMENT_NODE);
    if (!els.length) return;
    if (wasCollapsed) { reselectBlock(els[0], true); return; }
    const sel = window.getSelection();
    const range = document.createRange();
    range.setStartBefore(els[0]);
    range.setEndAfter(els[els.length - 1]);
    sel.removeAllRanges();
    sel.addRange(range);
    viewerContentEl.focus({ preventScroll: true });
  }

  /* Clear formatting for the selection: remove block prefixes and
   * inline emphasis from every top-level block the gesture covers (a
   * collapsed caret covers its own block). A code fence and any atomic
   * plugin block keep their content; inline emphasis inside a table cell
   * is still cleared. Marks the document dirty only when something
   * changed. */
  function clearFormatting() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return false;
    const range = sel.getRangeAt(0);
    const wasCollapsed = range.collapsed;
    const targets = clearTargetBlocks(range);
    let changed = false;
    const producedAll = [];
    targets.forEach((el) => {
      const produced = clearTopLevelBlock(el);
      if (produced) changed = true;
      (produced || [el]).forEach((node) => {
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        if (clearInlineFormatting(node)) changed = true;
        producedAll.push(node);
      });
    });
    if (!changed) return false;
    reselectBlocks(producedAll, wasCollapsed);
    onContentChange();
    return true;
  }

  /* Split the item `li` out of its list into a new list of `tag`,
   * keeping the other items in order on either side. The item node is
   * reused, so the caret keeps pointing into it. Returns the new list. */
  function retagListItem(li, tag) {
    const list = li.parentNode;
    const items = Array.from(list.children);
    const at = items.indexOf(li);
    const before = items.slice(0, at);
    const after = items.slice(at + 1);
    const parent = list.parentNode;
    const newList = document.createElement(tag);
    newList.appendChild(li);
    const seq = [];
    if (before.length) {
      const b = document.createElement(list.tagName);
      before.forEach((x) => b.appendChild(x));
      seq.push(b);
    }
    seq.push(newList);
    if (after.length) {
      const a = document.createElement(list.tagName);
      after.forEach((x) => a.appendChild(x));
      seq.push(a);
    }
    seq.forEach((n) => parent.insertBefore(n, list));
    list.remove();
    return newList;
  }

  /* Set the type of ONE list item, the shared model behind the UL / OL /
   * Task buttons and the context menu. This matches Word and Google Docs,
   * where a list button acts on the paragraph the caret is in:
   *
   *   - kind "bullet"/"number": give the item that list type. If it
   *     already has exactly that type (no checkbox), take the item OUT of
   *     the list as a plain paragraph instead -- the toolbar toggle.
   *   - kind "task": give the item a checkbox. If it already has one,
   *     take the item OUT of the list as a plain paragraph.
   *
   * A bullet/number item never keeps a checkbox once its type is set
   * (a checkbox is meaningful only on a task item), and an item that
   * switches between ul and ol is split into its own list so its
   * neighbours keep their bytes. Returns the node the caret should land
   * on (the <li>, or the <p> after a toggle-off), or null. */
  function setListItemType(li, kind) {
    if (!li) return null;
    // A category row keeps its marker: Task and paragraph/list-removal
    // conversions are refused, and Bullet/Number leave the category as is.
    if (isCategoryRow(li)) return null;
    const list = li.parentNode;
    if (!list || !/^(UL|OL)$/.test(list.tagName)) return null;
    const cb = taskCheckboxOf(li);
    if (kind === "task") {
      if (cb) {
        cb.remove();
        li.classList.remove("task-list-item");
        return listItemToParagraph(li);
      }
      li.classList.add("task-list-item");
      const host = taskCheckboxHost(li);
      const box = makeTaskCheckbox();
      host.insertBefore(box, host.firstChild);
      ensureListMarker(li);
      return li;
    }
    const wantTag = kind === "number" ? "OL" : "UL";
    if (list.tagName === wantTag && !cb) {
      // Already exactly this type: toggle the item off the list.
      return listItemToParagraph(li);
    }
    if (cb) {
      cb.remove();
      li.classList.remove("task-list-item");
    }
    if (list.tagName !== wantTag) retagListItem(li, wantTag);
    ensureListMarker(li);
    return li;
  }

  /* Resolve the list item the caret (or selection) sits in, plus the
   * block it resolved through and whether the selection was collapsed.
   * A whole-list selection has no <li> ancestor, so it targets the
   * list's first item -- the same rule the Task button has always used,
   * never unwrapping the list on a mere drag. Returns null when the
   * selection is outside #viewer-content, in a protected block, or too
   * shallow to act on. */
  function caretListItem() {
    const sel = window.getSelection();
    if (!sel.rangeCount) return null;
    let block = sel.getRangeAt(0).commonAncestorContainer;
    if (block.nodeType === Node.TEXT_NODE) block = block.parentElement;
    if (insideProtectedBlock(block)) return null;
    while (block && block !== viewerContentEl) {
      if (/^(P|UL|OL|LI|BLOCKQUOTE|DIV)$/.test(block.tagName)) break;
      block = block.parentElement;
    }
    if (!block || block === viewerContentEl) return null;
    // A blockquote is a container, not editable content: when the
    // selection's common ancestor is the quote itself (a whole-quote
    // drag), act on its first content block so the list buttons wrap that
    // rather than nesting a list around the quote.
    if (block.tagName === "BLOCKQUOTE") {
      const inner = block.querySelector("p,ul,ol,h1,h2,h3,h4,h5,h6,pre,table");
      if (inner) block = inner;
    }
    // A whole-list selection has no <li> ancestor, so it targets the
    // list's first item rather than unwrapping the list on a mere drag.
    let li = block.closest("li");
    if (!li && /^(UL|OL)$/.test(block.tagName)) li = block.querySelector("li");
    return { li, block, wasCollapsed: sel.getRangeAt(0).collapsed };
  }

  /* The top-level block that contains `block` -- a direct child of
   * #viewer-content (a paragraph, heading, list, table, ...). Returns
   * null when `block` is not inside one. Quote is a block-level
   * container, so it wraps this, never a sub-block. */
  function topLevelBlock(block) {
    let el = block;
    while (el && el.parentElement && el.parentElement !== viewerContentEl) {
      el = el.parentElement;
    }
    return el && el.parentElement === viewerContentEl ? el : null;
  }

  /* The Quote toolbar button: wrap the caret's top-level block in a
   * <blockquote>, or -- when it already sits in one -- lift it back out.
   * This is the same toggle contract as the list buttons (press the act
   * the block already has to remove it), applied to the whole block: a
   * list under the caret is quoted whole, matching a "> " prefix in
   * source mode, and a <blockquote> is never nested inside another (which
   * is what produced the old "<ul><blockquote>" and "<p><p>" shapes). */
  function toggleQuote() {
    const ctx = caretListItem();
    if (!ctx) return null;
    let bq = ctx.block.closest ? ctx.block.closest("blockquote") : null;
    if (bq) {
      // Use the outermost quote, so a nested one is lifted as a unit.
      while (bq.parentElement && bq.parentElement.tagName === "BLOCKQUOTE") {
        bq = bq.parentElement;
      }
      const parent = bq.parentNode;
      const moved = [];
      while (bq.firstChild) {
        moved.push(bq.firstChild);
        parent.insertBefore(bq.firstChild, bq);
      }
      bq.remove();
      const made = moved.find((n) => n.nodeType === 1 && n.contains(ctx.block)) ||
        moved.find((n) => n.nodeType === 1) || parent;
      reselectBlock(made, ctx.wasCollapsed);
      onContentChange();
      return made;
    }
    const top = topLevelBlock(ctx.block);
    if (!top) return null;
    const wrapper = document.createElement("blockquote");
    top.parentNode.insertBefore(wrapper, top);
    wrapper.appendChild(top);
    reselectBlock(wrapper, ctx.wasCollapsed);
    onContentChange();
    return wrapper;
  }

  /* The UL / OL toolbar buttons and context-menu items: set the caret
   * item's list type, or wrap a paragraph in a fresh list. */
  function toggleList(tag) {
    const ctx = caretListItem();
    if (!ctx) return null;
    let made = null;
    let caretEl = null;
    if (ctx.li) {
      made = setListItemType(ctx.li, tag === "ol" ? "number" : "bullet");
      caretEl = made;
    } else {
      const li = document.createElement("li");
      const newList = document.createElement(tag);
      while (ctx.block.firstChild) li.appendChild(ctx.block.firstChild);
      newList.appendChild(li);
      ctx.block.replaceWith(newList);
      ensureListMarker(li);
      // The caret must land INSIDE the new item, not at the list's end:
      // a range at the <ul>/<ol> level has no line box, so the engine
      // paints the caret (and sends the first keystroke) on the block
      // above the list.
      caretEl = li;
      made = newList;
    }
    if (!made) return null;
    reselectListItem(caretEl, ctx.wasCollapsed);
    onContentChange();
    return made;
  }

  /* The Task toolbar button: give the caret item a checkbox, or -- when
   * it already has one -- take the item out of the list as a plain
   * paragraph, so the button toggles task <-> plain text rather than
   * task <-> bullet. */
  function toggleTask() {
    const ctx = caretListItem();
    if (!ctx) return null;
    let made = null;
    let caretEl = null;
    if (ctx.li) {
      made = setListItemType(ctx.li, "task");
      caretEl = made;
    } else {
      const li = document.createElement("li");
      const newList = document.createElement("ul");
      while (ctx.block.firstChild) li.appendChild(ctx.block.firstChild);
      newList.appendChild(li);
      ctx.block.replaceWith(newList);
      li.classList.add("task-list-item");
      const box = makeTaskCheckbox();
      li.insertBefore(box, li.firstChild);
      ensureListMarker(li);
      // Same reason as toggleList: anchor the caret in the item's text
      // host, never at the list element's end.
      caretEl = li;
      made = newList;
    }
    if (!made) return null;
    reselectListItem(caretEl, ctx.wasCollapsed);
    onContentChange();
    return made;
  }

  /* Lift a list item out of its list as a plain paragraph, keeping the
   * remaining items in order (the list splits around the paragraph). The
   * same shape the Enter key uses to end a list from an empty item.
   * Nested lists are hoisted to the paragraph's level. Returns the <p>,
   * or null when the item has no list. */
  /* Enter on an empty quote line at the END of a blockquote exits the
   * quote, mirroring the empty-list-item rule. A quote with an empty line
   * in the middle keeps the native behaviour: the following quote lines
   * are still content. */
  function exitEmptyBlockquote(bq, p) {
    if (!bq || !p) return false;
    if (p.parentElement !== bq) return false;
    if (bq.lastElementChild !== p) return false;
    const parent = bq.parentElement;
    if (!parent) return false;
    const onlyEmpty = !bq.textContent.replace(/\u200B/g, "").trim() &&
      !bq.querySelector("img,hr,table,pre,input,ul,ol,blockquote");
    const np = document.createElement("p");
    p.remove();
    if (onlyEmpty) bq.replaceWith(np);
    else bq.after(np);
    caretToStart(np);
    onContentChange();
    return true;
  }

  function listItemToParagraph(li) {
    if (!li) return null;
    if (isCategoryRow(li)) return null;
    const list = li.closest("ul,ol");
    if (!list) return null;
    // The item's position in the list decides the trailing half's numbers
    // after the split (see the `start` write below).
    const itemIndex = Array.prototype.indexOf.call(list.children, li);
    // A nested item's paragraph cannot stay where the item was: Markdown
    // cannot put a paragraph between a parent item's text and its nested
    // list, and the DOM it produced serialized as whitespace-only lines. It
    // is lifted out of the whole list instead (marker spec §4) -- except
    // under a task parent, where the task-item merge runs first (§5.2) and
    // the child's text joins the parent item.
    const parentLi = list.parentElement && list.parentElement.tagName === "LI"
      ? list.parentElement : null;
    const joinsParentTask = !!(parentLi && taskCheckboxOf(parentLi));
    const outer = joinsParentTask ? list : outerListOf(list);
    const lifting = outer !== list;
    // A TOP-LEVEL middle item splits its list around the paragraph, which
    // keeps the order. A NESTED item lifted out of the whole list cannot take
    // its trailing siblings with it, so the paragraph would move past them:
    // refuse, and let the caller leave the note alone.
    if (lifting && li.nextElementSibling) return null;
    // The items after the caret's item move to a second list, so the
    // paragraph can sit between the two halves. A lifted nested item keeps
    // its trailing siblings inside the parent item, so no split is needed.
    let after = null;
    if (!lifting && list.lastElementChild !== li) {
      after = document.createElement(list.tagName);
      let cur = li.nextElementSibling;
      while (cur) { const nx = cur.nextElementSibling; after.appendChild(cur); cur = nx; }
    }
    // Build the paragraph from the item's own (non-list) content.
    const p = document.createElement("p");
    const nested = [];
    Array.from(li.childNodes).forEach((node) => {
      if (node.nodeType === 1 && /^(UL|OL)$/.test(node.tagName)) nested.push(node);
      // The zero-width placeholder keeps an empty item's marker rendered; it
      // is not content, and carrying it into the lifted paragraph saved a
      // line holding one space.
      // Drop only the zero-width placeholder and marked's block newlines.
      // A plain space between two inline siblings ("<strong>a</strong>
      // <em>b</em>") is content: dropping it concatenated the words.
      else if (node.nodeType === Node.TEXT_NODE &&
               /^[\u200B\n\r\t]*$/.test(node.nodeValue)) return;
      else p.appendChild(node);
    });
    stripLiftGap(list, li);
    li.remove();
    if (lifting) outer.after(p);
    else list.after(p);
    if (after) {
      // An ordered list restarts at 1 after the split. Give the trailing
      // half the ordinal the first moved item displayed before the lift,
      // so the numbers on both sides of the paragraph stay put.
      if (list.tagName === "OL") {
        const base = Number(list.getAttribute("start")) || 1;
        const ordinal = base + itemIndex + 1;
        if (ordinal > 1) after.setAttribute("start", String(ordinal));
      }
      p.after(after);
    }
    if (!list.firstElementChild) list.remove();
    // Hoist nested lists: they follow the paragraph (with its split).
    nested.forEach((n) => p.after(n));
    return p;
  }

  /* The engine parks the lifted item's formatting newline inside the list
   * it left. A whitespace-only text node between items is not the list's
   * tight/loose signal (that is the <p> wrapping) and serialized as a stray
   * blank or one-space line, so drop the ones the removed item left. */
  function stripLiftGap(list, li) {
    if (!list || (list.tagName !== "UL" && list.tagName !== "OL")) return;
    const around = [];
    let n = li.previousSibling;
    while (n && n.nodeType === Node.TEXT_NODE && !n.nodeValue.trim()) {
      around.push(n); n = n.previousSibling;
    }
    n = li.nextSibling;
    while (n && n.nodeType === Node.TEXT_NODE && !n.nodeValue.trim()) {
      around.push(n); n = n.nextSibling;
    }
    around.forEach((t) => t.remove());
  }

  /* The outermost list that holds `list`, walking up through parent items.
   * A paragraph lifted out of a nested item has to leave the whole list. */
  function outerListOf(list) {
    let cur = list;
    let parentLi = cur.parentElement && cur.parentElement.tagName === "LI"
      ? cur.parentElement : null;
    while (parentLi) {
      const up = parentLi.closest("ul,ol");
      if (!up || up === cur) break;
      cur = up;
      parentLi = cur.parentElement && cur.parentElement.tagName === "LI"
        ? cur.parentElement : null;
    }
    return cur;
  }

  /* Enter at a list item's content start: insert a blank sibling ABOVE
   * it and leave the caret at the start of the original item's text,
   * which is now below the blank -- the same place a newline at the caret
   * leaves the cursor in a text editor. The engines disagree on which side
   * of the caret the break lands, so this path is claimed rather than left
   * native. */
  function insertEmptyListItemAbove(li) {
    if (!li || !li.parentElement) return null;
    const blank = document.createElement("li");
    li.parentElement.insertBefore(blank, li);
    ensureListMarker(blank);
    // Inside the original item's first text node, not at the <li>
    // boundary: the boundary has no line box and paints the caret on the
    // new blank item above.
    setSelectionToRange(listItemCaretRange(li, false));
    viewerContentEl.focus({ preventScroll: true });
    return blank;
  }

  /* Insert a blank plain item BELOW `li` with the caret at its content
   * start (list-categories.md §3.1). */
  function insertEmptyListItemBelow(li) {
    if (!li || !li.parentElement) return null;
    const blank = document.createElement("li");
    li.after(blank);
    ensureListMarker(blank);
    setSelectionToRange(listItemCaretRange(blank, false));
    viewerContentEl.focus({ preventScroll: true });
    return blank;
  }

  /* Insert a blank TASK item beside `li`. At the content start the blank
   * opens ABOVE and the caret stays at the start of the original item's
   * text (after its checkbox); below, the caret lands in the new item. */
  function insertEmptyTaskItem(li, before) {
    const cb = taskCheckboxOf(li);
    const next = document.createElement("li");
    next.className = "task-list-item";
    const nextCb = makeTaskCheckbox();
    next.appendChild(nextCb);
    if (before) li.before(next); else li.after(next);
    ensureListMarker(next);
    const r = document.createRange();
    if (before && cb) {
      r.setStart(taskCaretHost(cb), 0);
    } else {
      const host = nextCb.nextSibling;
      if (host && host.nodeType === 3) r.setStart(host, 0);
      else r.setStartAfter(nextCb);
    }
    r.collapse(true);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(r);
    return next;
  }

  /* Native Enter splits a task item's content into a new sibling <li>,
   * but the engine does not know the checkbox is a marker: the new item
   * comes out plain. Repair it AFTER the default action, without moving
   * the caret (it already sits at the split, now right of the box).
   * `previousNext` is the sibling that existed BEFORE the key, so a split
   * that did not create a new item never touches an existing neighbour. */
  function repairNativeTaskSplit(li, previousNext) {
    setTimeout(() => {
      if (!active || !li || !li.parentNode) return;
      const next = li.nextElementSibling;
      if (!next || next === previousNext || next.tagName !== "LI" ||
          taskCheckboxOf(next)) return;
      next.classList.add("task-list-item");
      const host = Array.from(next.children).find((c) => c.tagName === "P") || next;
      const cb = makeTaskCheckbox();
      host.insertBefore(cb, host.firstChild);
      ensureListMarker(next);
      // The engine leaves the caret at the split on the new item's content
      // start (often ON the <li> element). Once the box is inserted that
      // point is BEFORE the box, so typing would land ahead of it. Move the
      // caret into the text host right of the box.
      const sel = window.getSelection();
      if (sel && sel.rangeCount && sel.isCollapsed && next.contains(sel.anchorNode)) {
        const r = document.createRange();
        r.setStart(taskCaretHost(cb), 0);
        r.collapse(true);
        sel.removeAllRanges();
        sel.addRange(r);
      }
      onContentChange();
    }, 0);
  }

  /* --- live markdown input rules ------------------------------------ */
  /* Typora-style live syntax: the user types raw markdown (### , - ,
   * > , 1. , [ ] , **bold**) inside the contentEditable and it becomes
   * the rendered element immediately, instead of surviving as literal
   * "#"-text that turndown then escapes on save. Runs synchronously on
   * every input event; each rule is a cheap caret-text regex test.
   *
   * BLOCK rules fire only when the paragraph consists of exactly the
   * trigger text (typed into an empty block) -- never mid-paragraph,
   * where "#" may be real content. INLINE rules fire on the closing
   * delimiter of an emphasized span inside one text node. */

  function caretContext() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    let block = range.startContainer;
    if (block.nodeType === Node.TEXT_NODE) block = block.parentElement;
    if (!block || !viewerContentEl.contains(block)) return null;
    const blockEl = block.closest(
      "p,h1,h2,h3,h4,h5,h6,ul,ol,li,blockquote,pre,div");
    if (!blockEl || !viewerContentEl.contains(blockEl)) return null;
    return { sel, range, blockEl };
  }

  /* The raw fence editor containing the caret, or null. The editing host
   * is the note root, so this is resolved from the selection rather than
   * from document.activeElement. */
  function codeEditorAtSelection() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    let node = sel.getRangeAt(0).startContainer;
    if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
    if (!node || !viewerContentEl.contains(node)) return null;
    return node.closest("pre.hybrid-plugin-editing");
  }

  /* True when a delete key is at the editable edge of a non-empty fence
   * body. Native Backspace/Delete there would merge the nested editor
   * with the neighbouring block (Chromium moved the code into the
   * preceding heading and removed the diagram in between), so the key is
   * claimed and does nothing instead. An emptied fence is handled by
   * removeEmptyCodeBlock before this check. */
  function codeEditorAtEdge(pre, key) {
    const code = pre && pre.querySelector("code");
    if (!code) return false;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
    const range = sel.getRangeAt(0);
    if (!code.contains(range.startContainer)) return false;
    const side = document.createRange();
    side.selectNodeContents(code);
    if (key === "Backspace") {
      side.setEnd(range.startContainer, range.startOffset);
    } else {
      side.setStart(range.startContainer, range.startOffset);
    }
    // Whitespace is a real character inside a fence: a caret part-way
    // through a whitespace-only body is an ordinary delete, not an edge.
    if (side.toString().replace(/\u200B/g, "") !== "") return false;
    const frag = side.cloneContents();
    return !frag.querySelector(EMBEDDED_CONTENT_SELECTOR + ",br");
  }

  /* The leaf of a top-level block that can hold a text caret at its
   * start/end. Lists and quotes are containers, so their carets belong
   * to the first/last item; a rule, table, fence or atomic plugin block
   * has no text caret and is refused. */
  function edgeCaretHost(node, atEnd) {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return null;
    if (node.matches("hr,table,pre")) return null;
    if (node.matches(RULE_WRAPPER_SELECTOR)) return null;
    if (node.matches(PLUGIN_CONTAINER_SELECTOR)) return null;
    if (node.getAttribute(ATOMIC_BLOCK_MARKER) === "1") return null;
    if (node.tagName === "UL" || node.tagName === "OL") {
      const items = Array.prototype.filter.call(
        node.children, (c) => c.tagName === "LI");
      return edgeCaretHost(atEnd ? items[items.length - 1] : items[0], atEnd);
    }
    if (node.tagName === "BLOCKQUOTE") {
      const kids = Array.prototype.filter.call(
        node.children, (c) => c.tagName !== "HR");
      return edgeCaretHost(atEnd ? kids[kids.length - 1] : kids[0], atEnd);
    }
    if (node.tagName === "LI") {
      // A checkbox (contenteditable=false) is a marker island, not a block
      // of its own: skipping it lets the <li> itself host the caret.
      const blocks = Array.prototype.filter.call(node.children,
        (c) => c.tagName !== "UL" && c.tagName !== "OL" &&
          c.tagName !== "HR" && c.getAttribute("contenteditable") !== "false");
      if (blocks.length) {
        return edgeCaretHost(atEnd ? blocks[blocks.length - 1] : blocks[0], atEnd);
      }
      const lists = Array.prototype.filter.call(node.children,
        (c) => c.tagName === "UL" || c.tagName === "OL");
      if (lists.length) {
        return edgeCaretHost(atEnd ? lists[lists.length - 1] : lists[0], atEnd);
      }
    }
    return CARET_HOST_TAGS.indexOf(node.tagName) === -1 ? null : node;
  }

  /* The nearest top-level block beside `pre` that can take a caret in
   * direction `dir` (+1 after, -1 before). */
  function caretHostBeside(pre, dir) {
    let node = dir > 0 ? pre.nextElementSibling : pre.previousElementSibling;
    while (node) {
      const host = edgeCaretHost(node, dir < 0);
      if (host) return host;
      node = dir > 0 ? node.nextElementSibling : node.previousElementSibling;
    }
    return null;
  }

  /* An emptied in-place fence (all source deleted) is removed by the
   * next Backspace/Delete, like an empty block: the block is a container
   * the user cannot clear with a text edit, and the native merge would
   * instead join the empty <pre> into the previous block. The caret
   * moves to the block edge in the key's direction. The serializer drops
   * an empty fence anyway, so removing it here makes the live view match
   * what would be saved. Returns true when the key was claimed. */
  function removeEmptyCodeBlock(pre, key) {
    if (!pre || !pre.classList.contains("hybrid-plugin-editing")) return false;
    const code = pre.querySelector("code");
    if (!code) return false;
    // Cheap test first: a non-empty fence is an ordinary edit, so never
    // touch its DOM here.
    if (code.textContent.replace(/\u200B/g, "").trim()) return false;
    // Text the browser parked between </code> and the Copy button is
    // still source. Fold it into <code> before deciding, or removing
    // the block would destroy it.
    absorbFenceStrayText(pre);
    if (code.textContent.replace(/\u200B/g, "").trim()) return false;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return false;
    const range = sel.getRangeAt(0);
    if (!range.collapsed || !code.contains(range.startContainer)) return false;
    const back = key === "Backspace";
    // The key must act at the block's edge. A caret mid-way through a
    // whitespace-only fence is still an ordinary character delete; the
    // trailing newline of an empty fence body does not count as text.
    const side = document.createRange();
    side.selectNodeContents(code);
    if (back) side.setEnd(range.startContainer, range.startOffset);
    else side.setStart(range.startContainer, range.startOffset);
    if (side.toString().replace(/\u200B|[\n\r]/g, "") !== "") return false;
    if (pre.parentElement !== viewerContentEl) {
      // A fence nested in a list item or quote cannot be lifted out
      // without tearing its container open, but leaving it for the
      // serializer makes the key a dead no-op and the native merge
      // destroys its <code>. Remove just the empty block and keep its
      // container (an empty list item is a valid editable state).
      const container = pre.parentElement;
      pre.setAttribute("contenteditable", "false");
      // Marked parks formatting newlines between a container's blocks.
      // Left behind, they serialize as a blank indented line inside the
      // list item or quote once the fence is gone.
      const dropWhitespaceSiblings = (node) => {
        let prev = node.previousSibling;
        while (prev && prev.nodeType === Node.TEXT_NODE && !prev.nodeValue.trim()) {
          const older = prev.previousSibling;
          prev.remove();
          prev = older;
        }
        let next = node.nextSibling;
        while (next && next.nodeType === Node.TEXT_NODE && !next.nodeValue.trim()) {
          const newer = next.nextSibling;
          next.remove();
          next = newer;
        }
      };
      dropWhitespaceSiblings(pre);
      const contentSibling = (node, dir) => {
        let sibling = dir < 0 ? node.previousSibling : node.nextSibling;
        while (sibling && sibling.nodeType === Node.TEXT_NODE &&
               !sibling.nodeValue.trim()) {
          sibling = dir < 0 ? sibling.previousSibling : sibling.nextSibling;
        }
        return sibling;
      };
      const previousContent = contentSibling(pre, -1);
      const followingContent = contentSibling(pre, 1);
      pre.remove();
      viewerContentEl.focus();
      // Keep the caret where the block stood: at the end of the content
      // before it (Backspace) or the start of the content after it
      // (Delete). Falling back to the container edge only when that side
      // has no content.
      const placeCaretAt = (node, atEnd) => {
        if (node.nodeType === Node.ELEMENT_NODE) {
          caretToEdge(node, atEnd);
          return;
        }
        const r = document.createRange();
        r.setStart(node, atEnd ? node.nodeValue.length : 0);
        r.collapse(true);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
      };
      let target = back ? previousContent : followingContent;
      let atEnd = back;
      if (!target) {
        target = back ? followingContent : previousContent;
        atEnd = !back;
      }
      if (target) placeCaretAt(target, atEnd);
      else caretToEdge(container, !back);
      onContentChange();
      return true;
    }
    const prevHost = caretHostBeside(pre, -1);
    const nextHost = caretHostBeside(pre, 1);
    const host = back ? (prevHost || nextHost) : (nextHost || prevHost);
    const atEnd = back ? !!prevHost : !nextHost;
    const parent = pre.parentNode;
    const anchor = pre.nextSibling;
    // Leave edit mode before detaching: removing the focused editor
    // fires a focusout, and the contenteditable attribute is the commit
    // guard, so it must change first.
    pre.setAttribute("contenteditable", "false");
    pre.remove();
    let target = host;
    if (!target) {
      // Replace the block where it stood (not at the end of the note),
      // and mark the empty line so it is dropped on save.
      target = document.createElement("p");
      target.setAttribute("data-hybrid-caret", "1");
      parent.insertBefore(target, anchor);
    }
    viewerContentEl.focus();
    caretToEdge(target, atEnd);
    onContentChange();
    return true;
  }

  /* Text from the block's start up to the caret. */
  function textBeforeCaret(blockEl, range) {
    const r = document.createRange();
    r.selectNodeContents(blockEl);
    r.setEnd(range.startContainer, range.startOffset);
    // Browsers type \u00A0 (non-breaking space) inside contentEditable
    // instead of a plain space; normalize so the rule patterns match.
    return r.toString().replace(/\u00A0/g, " ");
  }

  /* Delete the first `len` characters of a block's text content
   * (the trigger text) and leave the caret where it lands. Only used on
   * blocks whose entire text is the trigger, so the walk is short. */
  function deleteBlockPrefix(blockEl, len) {
    let remaining = len;
    const walker = document.createTreeWalker(
      blockEl, NodeFilter.SHOW_TEXT, null);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const n of nodes) {
      if (remaining <= 0) break;
      if (n.nodeValue.length <= remaining) {
        remaining -= n.nodeValue.length;
        n.remove();
      } else {
        n.nodeValue = n.nodeValue.slice(remaining);
        remaining = 0;
      }
    }
  }

  /* Put the caret at the start of `el`'s editable content (after a
   * block transform the selection is often stale). An empty block gets
   * a <br> line box first: without it Chrome has no line to attach the
   * caret to and draws it on the neighboring line instead. That <br> is
   * a pure caret artifact -- it must never reach the saved markdown (a
   * click that only moves the caret must not add a blank line or turn an
   * empty heading's source into "##   "), so it is marked and stripped
   * again in domToMarkdown. */
  function caretToStart(el) {
    if (!el) return;
    if (!el.textContent && !el.querySelector("img,br,canvas,svg,iframe")) {
      const br = document.createElement("br");
      br.setAttribute(CARET_BR_ATTR, "1");
      el.appendChild(br);
    }
    const sel = window.getSelection();
    const r = document.createRange();
    r.selectNodeContents(el);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
  }

  /* Ensure an empty list item shows its marker, and a checkbox-only task
   * item can host a caret.
   *
   * A completely empty <li> (no text, no <br>) does not render its list
   * marker in some browsers, so the "1." / "-" the user just typed would
   * vanish. A zero-width space keeps the item non-empty (marker renders)
   * while staying invisible; it is stripped from the markdown on save.
   *
   * A task item holding ONLY its checkbox has no text position after the
   * box: an item with words parks the caret in its text node, right of
   * the box, but a textless one leaves the engines nothing to click or
   * paint there, so the caret shows beside/before the box instead. Give
   * it the same host a with-words item has, through taskCaretHost. Only
   * a textless item is touched; one with words already hosts the caret.
   *
   * A textless item converted from a block carries that block's <br> line
   * box. It is not content: once the user types, it survives as a trailing
   * soft break and saves as trailing spaces plus an indented blank line.
   * Drop it and let the ZWS host provide the line box instead. */
  function ensureListMarker(li) {
    if (!li) return;
    const cb = taskCheckboxOf(li);
    const textless = li.textContent.replace(/\u200B/g, "").trim() === "";
    if (cb) {
      if (!textless) return;
      li.querySelectorAll("br").forEach((br) => br.remove());
      taskCaretHost(cb);
      return;
    }
    if (!textless) return;
    if (li.querySelector("img,canvas,svg,iframe,input")) return;
    li.querySelectorAll("br").forEach((br) => br.remove());
    if (li.textContent.indexOf(ZERO_WIDTH_SPACE) === -1) {
      li.appendChild(document.createTextNode(ZERO_WIDTH_SPACE));
    }
  }

  /* Add a zero-width-space placeholder to every empty list item in the
   * current DOM so their markers render. Called on hybrid enter and after
   * any re-render (the markdown may contain empty items). `root` defaults
   * to the live viewer; the saved-render comparison passes a detached
   * one. */
  function addListPlaceholders(root) {
    const scope = root || viewerContentEl;
    scope.querySelectorAll("li").forEach(ensureListMarker);
  }

  /* Give every empty block a marked caret line box so the caret has a
   * line to sit on.
   *
   * An empty heading has zero height in a real browser: a caret placed
   * inside it is redirected by the editing engine, so text typed at an
   * empty "###" lands in the NEXT block instead (reproduced in Chromium:
   * "## Commands\n###\n..." + typing into the empty h3 produced
   * "Hellobody" inside the following paragraph). The same is true of an
   * empty paragraph or quote at enter time. Appending the marked <br>
   * gives the block a line box (measured 21.9px) so the caret stays put.
   *
   * The <br> is an editing artifact, never content: prepareTurndownClone
   * removes every CARET_BR_ATTR before serialization, so an untouched
   * empty "###" still saves as exactly "###". Only blocks that can hold
   * text get one; a void block (<hr>, an atomic plugin container, a
   * table) has no text caret and keeps its own behavior. */
  function addEmptyLineBoxes(root) {
    const BLOCKS = "p,h1,h2,h3,h4,h5,h6,blockquote,li";
    (root || viewerContentEl).querySelectorAll(BLOCKS).forEach((el) => {
      if (el.textContent.trim()) return;
      if (el.querySelector(EMBEDDED_CONTENT_SELECTOR + ",br")) return;
      if (el.querySelector(PLUGIN_CONTAINER_SELECTOR)) return;
      const br = document.createElement("br");
      br.setAttribute(CARET_BR_ATTR, "1");
      el.appendChild(br);
    });
  }

  /* Flatten every <thead> into its table's <tbody>.
   *
   * Firefox cannot traverse a real thead vertically: with the caret in a
   * header cell, ArrowDown exits the table entirely (the header group is
   * opaque to caret movement) instead of stepping into the body rows.
   * GFM tables always render a thead, so tables were one-line-only in
   * hybrid mode. Unwrapping the thead -- moving its rows to the top of
   * the first tbody -- makes the header an ordinary first row, which
   * Firefox walks like any other row. Turndown's GFM table rule does not
   * need the wrapper: isHeadingRow() also matches a first tbody row whose
   * cells are all <th>, and the tableSection rule strips tbody wrappers,
   * so domToMarkdown saves byte-identical markdown. The preview DOM is
   * untouched (marked re-renders with thead on exit). */
  function flattenTheads(root) {
    (root || viewerContentEl).querySelectorAll("table thead").forEach((thead) => {
      const table = thead.closest("table");
      if (!table) return;
      let tbody = table.tBodies[0];
      if (!tbody) {
        tbody = document.createElement("tbody");
        table.insertBefore(tbody, table.tFoot || null);
      }
      // Move the thead rows ahead of every current tbody row, keeping
      // their order: walk the thead rows from LAST to FIRST and insert
      // each before the tbody's current first row.
      Array.from(thead.rows).reverse().forEach((row) => {
        tbody.insertBefore(row, tbody.rows[0] || null);
      });
      thead.remove();
    });
  }

  /* A hybrid task checkbox <input>, marked contenteditable="false" so
   * the editing engines treat it as an atomic island -- the same caret
   * model a plain item's bullet has, being a ::marker glyph with no DOM
   * node and no caret slot of its own. An editable checkbox is a caret
   * target: Firefox and WebKit anchor the caret ON it and paint it left
   * of the box. The flag is invisible to the serializer (turndown's gfm
   * taskListItems rule matches the tag and parent) and to the CSS. */
  function makeTaskCheckbox() {
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.setAttribute("contenteditable", "false");
    return cb;
  }

  /* The text host right after a task checkbox, planted when missing and
   * upgraded when empty. stripTaskItemSpaces slices the item's separator
   * space, so a wordless item is left with an EMPTY text node after the
   * box: an empty node paints no inline box, and the caret has nothing
   * to sit in right of the box -- it showed beside the box instead,
   * unlike an item with words. A zero-width space is a real (invisible)
   * glyph the caret sits on exactly like text; the serializer sweeps it
   * and every empty-item check ignores it. Returns the host node. */
  function taskCaretHost(cb) {
    let next = cb.nextSibling;
    if (!next || next.nodeType !== 3) {
      next = document.createTextNode(ZERO_WIDTH_SPACE);
      cb.after(next);
    } else if (next.nodeValue === "") {
      next.nodeValue = ZERO_WIDTH_SPACE;
    }
    return next;
  }

  /* The task checkbox directly owned by `li`: a tight item holds the
   * input as a child, a loose item (marked wraps its content in a <p>)
   * inside that <p>. A checkbox in a NESTED list belongs to the nested
   * item, so a descendant query would corrupt it. */
  function taskCheckboxOf(li) {
    if (!li) return null;
    // A browser/clipboard shape can keep the box as a direct child even
    // when the item also carries a paragraph; check both, direct first.
    const direct = Array.from(li.children).find(
      (c) => c.tagName === "INPUT" && c.type === "checkbox");
    if (direct) return direct;
    const p = Array.from(li.children).find((c) => c.tagName === "P");
    return p ? p.querySelector(':scope > input[type="checkbox"]') : null;
  }

  /* A category row is a structural section title (list-categories.md §3.1):
   * it never merges with a neighbour, never lifts out of the list on
   * Backspace, and refuses Task/paragraph conversion. */
  function isCategoryRow(node) {
    return !!(node && node.nodeType === Node.ELEMENT_NODE &&
      node.tagName === "LI" && node.hasAttribute("data-nb-category"));
  }

  /* True when the collapsed caret sits in the item's OWN content -- not
   * inside a nested list, even though the nested list's `<li>` is still
   * a descendant of the outer item. */
  function caretInListItemOwnContent(li, range) {
    let el;
    if (range.startContainer.nodeType === Node.TEXT_NODE) {
      el = range.startContainer.parentElement;
    } else if (range.startContainer.nodeType === Node.ELEMENT_NODE) {
      el = range.startContainer;
    } else {
      return false;
    }
    while (el && el !== li) {
      if (el.tagName === "UL" || el.tagName === "OL") return false;
      el = el.parentElement;
    }
    return el === li;
  }

  /* True when the collapsed caret sits at the first text position of
   * `li`'s own content. A task checkbox is a marker, not content, so the
   * start is AFTER the box. The probe is element-aware: a leading image
   * is content, so Backspace there deletes the image, not the item. */
  function caretAtListItemStart(li, range) {
    if (!li || !range || !li.contains(range.startContainer)) return false;
    if (!caretInListItemOwnContent(li, range)) return false;
    const cb = taskCheckboxOf(li);
    // A caret parked on the item element at offset 0 is before the marker,
    // not after it; the probe cannot be built across that boundary in
    // order, but it is still the item's first position.
    if (cb && range.startContainer === li && range.startOffset === 0) return true;
    const probe = document.createRange();
    try {
      if (cb) probe.setStartAfter(cb);
      else probe.selectNodeContents(li);
      probe.setEnd(range.startContainer, range.startOffset);
    } catch (_) {
      return false;
    }
    return !rangeHasContent(probe);
  }

  /* A nested list is the item's structural child, never its text. */
  function isNestedList(node) {
    return !!node && node.nodeType === Node.ELEMENT_NODE &&
      (node.tagName === "UL" || node.tagName === "OL");
  }

  function isListItemBlockChild(node) {
    return !!node && node.nodeType === Node.ELEMENT_NODE &&
      LIST_BLOCK_TAG_SET.has(node.tagName);
  }

  /* The paragraph that hosts a loose item's own content, or null for a
   * tight item (whose content is its leading inline run). A loose task
   * item keeps its checkbox inside that paragraph. */
  function listItemPrimaryHost(li) {
    const cb = taskCheckboxOf(li);
    if (cb) {
      const p = cb.parentElement;
      if (p && p.tagName === "P" && p.parentElement === li) return p;
      // Clipboard shapes can keep the box as a direct child beside the
      // paragraph that holds the item's text; that paragraph is the host.
      const sibling = Array.from(li.children).find((c) => c.tagName === "P");
      return sibling || null;
    }
    const first = Array.from(li.childNodes).find((node) =>
      node.nodeType === Node.ELEMENT_NODE ||
      (node.nodeType === Node.TEXT_NODE && node.nodeValue.trim()));
    return first && first.nodeType === Node.ELEMENT_NODE &&
      first.tagName === "P" ? first : null;
  }

  /* The source item's own content: the children of its primary paragraph,
   * or its leading inline/text run for a tight item. The checkbox and
   * zero-width caret host are markers, not content. */
  function listItemPrimaryNodes(li) {
    const cb = taskCheckboxOf(li);
    const host = listItemPrimaryHost(li);
    const nodes = [];
    const trimLeadingBreak = (list) => {
      const first = list.find((node) => node.nodeType === Node.TEXT_NODE);
      if (first) first.nodeValue = first.nodeValue.replace(/^[\n\r]+/, "");
      return list;
    };
    if (host) {
      Array.from(host.childNodes).forEach((node) => {
        if (node !== cb) nodes.push(node);
      });
      return trimLeadingBreak(nodes);
    }
    for (const node of li.childNodes) {
      if (node === cb) continue;
      if (node.nodeType === Node.TEXT_NODE) {
        if (node.nodeValue === ZERO_WIDTH_SPACE) continue;
        nodes.push(node);
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      if (isListItemBlockChild(node)) break;
      nodes.push(node);
    }
    // Marked parks a formatting newline before a nested list; it is not
    // part of the joined text.
    while (nodes.length) {
      const last = nodes[nodes.length - 1];
      if (last.nodeType === Node.TEXT_NODE && !last.nodeValue.trim()) nodes.pop();
      else break;
    }
    return trimLeadingBreak(nodes);
  }

  /* The source item's structural children: extra paragraphs, nested
   * lists, quotes, fences, ... -- everything that must not be folded into
   * the target's inline content. */
  function listItemBlockChildren(li) {
    const cb = taskCheckboxOf(li);
    const host = listItemPrimaryHost(li);
    return Array.from(li.childNodes).filter((node) => {
      if (node === cb || node === host) return false;
      if (node.nodeType !== Node.ELEMENT_NODE) return false;
      return isListItemBlockChild(node);
    });
  }

  /* A range collapsed at the end of the target item's OWN content, before
   * its nested lists. This is both the text join point and where later
   * typing must land. */
  function listItemOwnContentEndRange(li) {
    const host = listItemPrimaryHost(li);
    const range = document.createRange();
    if (host) {
      range.selectNodeContents(host);
      range.collapse(false);
      return range;
    }
    const block = Array.from(li.childNodes).find(isListItemBlockChild);
    if (block) {
      range.setStart(li, Array.prototype.indexOf.call(li.childNodes, block));
      range.collapse(true);
    } else {
      range.selectNodeContents(li);
      range.collapse(false);
    }
    return range;
  }

  /* The text nodes of an item's OWN content, in reading order. A loose
   * item's own content is its primary paragraph; a tight item's is the
   * leading inline run before its first block child. Nested lists, fences,
   * extra paragraphs, and task checkboxes are structure/markers, not the
   * caret's text. */
  function listItemOwnTextNodes(li) {
    const nodes = [];
    const collect = (el) => {
      for (const child of el.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) { nodes.push(child); continue; }
        if (child.nodeType !== Node.ELEMENT_NODE) continue;
        if (isListItemBlockChild(child)) continue;
        if (child.tagName === "INPUT") continue;
        collect(child);
      }
    };
    const host = listItemPrimaryHost(li);
    if (host) {
      collect(host);
      return nodes;
    }
    for (const child of li.childNodes) {
      if (isListItemBlockChild(child)) break;
      if (child.nodeType === Node.TEXT_NODE) { nodes.push(child); continue; }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      if (child.tagName === "INPUT") continue;
      collect(child);
    }
    return nodes;
  }

  /* A collapsed range inside the item's first/last own text node. An
   * element-level range ((li, 0) or (li, childCount)) has no line box of
   * its own in some engines: the caret paints on the line above and the
   * first keystroke looks misplaced. The zero-width placeholder is a real
   * text node, so an empty item still lands inside one. */
  function listItemCaretRange(li, atEnd) {
    const nodes = listItemOwnTextNodes(li);
    const target = atEnd ? nodes[nodes.length - 1] : nodes[0];
    const range = document.createRange();
    if (target) {
      range.setStart(target, atEnd ? target.nodeValue.length : 0);
      range.collapse(true);
      return range;
    }
    // No own text (only an image/void): its own line box makes the element
    // boundary usable.
    range.selectNodeContents(li);
    range.collapse(!atEnd);
    return range;
  }

  /* Append the source's inline content to the target's own content: the
   * primary paragraph when loose, the leading run before the first block
   * child when tight, or the target element itself for a non-list block. */
  function appendListItemPrimary(target, nodes) {
    if (!nodes.length) return;
    if (target.tagName !== "LI") {
      nodes.forEach((node) => target.appendChild(node));
      return;
    }
    const host = listItemPrimaryHost(target);
    if (host) {
      nodes.forEach((node) => host.appendChild(node));
      return;
    }
    const block = Array.from(target.childNodes).find(isListItemBlockChild);
    if (block) {
      nodes.forEach((node) => target.insertBefore(node, block));
    } else {
      nodes.forEach((node) => target.appendChild(node));
    }
  }

  /* Structural source children go after the target's own content and
   * nested lists. A non-list target must never receive them INSIDE its
   * paragraph; they follow the target block instead. */
  function appendListItemBlocks(target, nodes) {
    if (!nodes.length) return;
    if (target.tagName === "LI") {
      nodes.forEach((node) => target.appendChild(node));
      return;
    }
    const parent = target.parentNode;
    if (!parent) return;
    const ref = target.nextSibling;
    nodes.forEach((node) => parent.insertBefore(node, ref));
  }

  function moveListItemContent(source, target) {
    appendListItemPrimary(target, listItemPrimaryNodes(source));
    appendListItemBlocks(target, listItemBlockChildren(source));
  }

  /* True when the collapsed caret sits at the end of `li`'s own content.
   * A trailing nested list is structure, not content: its text must not
   * make the caret stop being "at the item's end", but a caret AT the
   * nested list boundary is not in the own content either. */
  function caretAtListItemContentEnd(li, range) {
    if (!li || !range || !li.contains(range.startContainer)) return false;
    if (!caretInListItemOwnContent(li, range)) return false;
    const cb = taskCheckboxOf(li);
    let last = null;
    for (const node of li.childNodes) {
      if (node === cb || isNestedList(node)) continue;
      if (node.nodeType === Node.TEXT_NODE && !node.nodeValue.trim()) continue;
      last = node;
    }
    const after = document.createRange();
    try {
      after.setStart(range.startContainer, range.startOffset);
      if (last) {
        const end = document.createRange();
        end.selectNodeContents(last);
        after.setEnd(end.endContainer, end.endOffset);
      } else if (cb) {
        after.setEndAfter(cb);
      } else {
        after.setEnd(li, li.childNodes.length);
      }
    } catch (_) {
      return false;
    }
    return !rangeHasContent(after);
  }

  /* The list item whose edge a delete key claims, or null. Only a
   * collapsed caret directly at the item's content start (Backspace) or
   * end (Delete) qualifies; a caret inside a nested item resolves to that
   * item instead. A task item is claimed for itself; a plain item is
   * claimed only when the neighbour it would merge with is a task item,
   * because the native merge destroys that checkbox. */
  function taskItemForDeleteKey(key) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    let node = range.startContainer;
    if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
    if (!node || !node.closest) return null;
    const li = node.closest("li");
    if (!li || !viewerContentEl.contains(li)) return null;
    if (key === "Backspace" && !caretAtListItemStart(li, range)) return null;
    if (key === "Delete" && !caretAtListItemContentEnd(li, range)) return null;
    // A category row is a merge barrier: the key is claimed as a no-op so
    // the engine never pulls content across the section boundary.
    if (isCategoryRow(li)) return { li };
    if (taskCheckboxOf(li)) return { li };
    const neighbour = key === "Backspace" ? li.previousElementSibling :
      li.nextElementSibling;
    if (neighbour && neighbour.tagName === "LI" &&
        (taskCheckboxOf(neighbour) || isCategoryRow(neighbour))) return { li };
    return null;
  }

  /* Merge a task item at its edge, mirroring the engine's selection
   * merge but keeping the checklist intact. Backspace joins the item's
   * own content to the previous sibling item, the parent item for a
   * nested list's first item, or the preceding top-level block. Delete
   * pulls the next sibling's content in and drops that item's checkbox.
   * Structural children (nested lists, extra paragraphs) travel after
   * the target's own content. The caret stays at the join. */
  function mergeTaskItemAtEdge(li, key) {
    if (!li || !li.parentElement) return false;
    // A category row and any merge across it are no-ops: claim the key so
    // the engine's native merge cannot move content into or out of it.
    if (isCategoryRow(li)) return true;
    const list = li.closest("ul,ol");
    const target = key === "Backspace" ? li.previousElementSibling :
      li.nextElementSibling;
    if (target && isCategoryRow(target)) return true;
    if (key === "Backspace" && target && target.tagName === "LI") {
      return joinListItemInto(li, target, list);
    }
    if (key === "Delete" && target && target.tagName === "LI") {
      return joinListItemInto(target, li, list);
    }
    if (key === "Backspace") {
      // First item of a nested list: the parent item is its actual
      // neighbour, not the block above the whole outer list.
      const parentItem = list && list.parentElement &&
        list.parentElement.tagName === "LI" ? list.parentElement : null;
      if (parentItem && isCategoryRow(parentItem)) return true;
      if (parentItem) return joinListItemInto(li, parentItem, list);
      // First item of a top-level list: join into the preceding top-level
      // block's caret host. With none, leave the native behavior intact.
      const top = list && topLevelBlock(list);
      const host = top && edgeCaretHost(top.previousElementSibling, true);
      if (!host) return false;
      return joinListItemInto(li, host, list);
    }
    return false;
  }

  /* Move `source`'s content into `target`, remove the emptied source item,
   * and leave the caret at the join point. `list` is the source's list;
   * it is removed once no items remain. */
  function joinListItemInto(source, target, list) {
    if (isCategoryRow(source) || isCategoryRow(target)) return true;
    const join = target.tagName === "LI"
      ? listItemOwnContentEndRange(target)
      : (() => {
        const range = document.createRange();
        range.selectNodeContents(target);
        range.collapse(false);
        return range;
      })();
    moveListItemContent(source, target);
    source.remove();
    if (list && !list.querySelector("li")) list.remove();
    if (target.tagName === "LI") ensureListMarker(target);
    viewerContentEl.focus();
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(join);
    onContentChange();
    return true;
  }

  /* The paragraph or heading the caret sits in, whose parent is the
   * editor root or a blockquote. A paragraph inside a list item or a
   * table is not a line block for the list-boundary rule. */
  function lineBlockAtCaret(node) {
    let el = node;
    while (el && el !== viewerContentEl) {
      const parent = el.parentElement;
      if ((el.tagName === "P" || HEADING_TAG_RE.test(el.tagName)) &&
          (parent === viewerContentEl ||
           (parent && parent.tagName === "BLOCKQUOTE"))) {
        return el;
      }
      el = parent;
    }
    return null;
  }

  /* The line block the caret is in inside `li`: its own paragraph, or the
   * item itself for bare text and inline content. A loose item can hold
   * several paragraphs, so the merge must land in the caret's paragraph,
   * never in the item's first one. */
  function listItemLineBlock(li, range) {
    let node = range.startContainer;
    while (node && node.parentElement !== li) node = node.parentElement;
    if (node && node.nodeType === Node.ELEMENT_NODE &&
        (node.tagName === "P" || HEADING_TAG_RE.test(node.tagName))) {
      return node;
    }
    return li;
  }

  /* The item's own child list that follows the caret inside `li`, or
   * null. A loose item can hold more than one list (a list, a paragraph,
   * another list): only the one after the caret is the merge target. */
  function listChildAfterCaret(li, range) {
    let node = range.startContainer;
    while (node && node.parentElement !== li) node = node.parentElement;
    if (!node) return null;
    for (let sib = node.nextSibling; sib; sib = sib.nextSibling) {
      if (sib.nodeType !== Node.ELEMENT_NODE) continue;
      return isNestedList(sib) ? sib : null;
    }
    return null;
  }

  /* A forward Delete at the end of a paragraph, heading, or list item's
   * own content immediately before a list. Letting the engine merge there
   * drags the list's first item into the block, which drops that item's
   * list type while the rest of the list stays (a task item strands its
   * checkbox in the text; a parent item leaves its nested list under an
   * empty marker). Only a list with one plain line merges cleanly: the
   * item's content moves into the block and the list goes with it.
   * Returns null when the caret is elsewhere, or a boundary descriptor
   * with `refuse` set when the merge must not happen. */
  function listForwardDeleteBoundary() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    let node = range.startContainer;
    if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
    if (!node || !viewerContentEl.contains(node)) return null;
    if (insideProtectedBlock(node)) return null;
    // Nested list: the caret at the end of an item's own content, before
    // the item's own child list. A quote INSIDE the item is its own line
    // block; let the line branch below resolve it.
    const owner = node.closest ? node.closest("li") : null;
    const innerQuote = node.closest ? node.closest("blockquote") : null;
    const quoteInside = !!(owner && innerQuote && owner.contains(innerQuote));
    if (owner && !quoteInside && viewerContentEl.contains(owner) &&
        caretAtListItemContentEnd(owner, range)) {
      const child = listChildAfterCaret(owner, range);
      return child
        ? listBoundaryDecision(child, listItemLineBlock(owner, range))
        : null;
    }
    const line = lineBlockAtCaret(node);
    if (!line) return null;
    if (!caretDirectlyInTop(line, range) || !caretAtBlockEnd(line, range)) {
      return null;
    }
    let list = line.nextElementSibling;
    // A quote line followed by a list outside the quote: delete joins
    // the list into the quote line, so the list's type is the one at
    // risk there too.
    if (!line.nextElementSibling &&
        line.parentElement.tagName === "BLOCKQUOTE" &&
        isNestedList(line.parentElement.nextElementSibling)) {
      list = line.parentElement.nextElementSibling;
    }
    return isNestedList(list) ? listBoundaryDecision(list, line) : null;
  }

  /* Apply the one-line rule to a list a forward Delete would merge into
   * `target`: more than one item, or an item that carries its own block
   * content (a nested list, a second paragraph), keeps the list (refuse);
   * a single plain item merges. */
  function listBoundaryDecision(list, target) {
    const items = Array.from(list.children).filter((n) => n.tagName === "LI");
    if (!items.length) return null;
    if (items.length > 1) return { target, list, refuse: true };
    const li = items[0];
    if (isCategoryRow(li)) return { target, list, refuse: true };
    if (listItemBlockChildren(li).length) return { target, list, refuse: true };
    return { target, list, li };
  }

  /* Merge a one-item list into the block before it: the item's own
   * content joins the target and the list container goes with it. The
   * checkbox of a task item is a marker and is dropped, never carried
   * into the text. */
  function joinSingleItemListForward(boundary) {
    if (!boundary || boundary.refuse || !boundary.li) return false;
    joinListItemInto(boundary.li, boundary.target, boundary.list);
    if (boundary.target.tagName === "LI") {
      setSelectionToRange(listItemOwnContentEndRange(boundary.target));
    } else {
      caretToEdge(boundary.target, true);
    }
    return true;
  }

  /* True when a line block holds no text and no embedded content: only
   * editing artifacts (a caret line box, whitespace) are left. */
  function blockHasNoContent(block) {
    if (!block) return false;
    if (block.textContent.replace(/[\s\u200B]/g, "") !== "") return false;
    return !block.querySelector(EMBEDDED_CONTENT_SELECTOR +
      ",table,pre,ul,ol,blockquote");
  }

  /* Delete on an empty line before a list removes the empty line and
   * leaves the list intact: there is no type to protect, and refusing
   * would make the key dead. Only a top-level empty paragraph reaches
   * here: an empty heading or quote line is a marker-strip target and is
   * claimed earlier. The caret lands at the first item's text. */
  function removeEmptyLineBeforeList(boundary) {
    const block = boundary.target;
    if (!block || !block.parentElement) return false;
    const first = Array.from(boundary.list.children)
      .find((n) => n.tagName === "LI");
    if (!first) return false;
    block.remove();
    viewerContentEl.focus({ preventScroll: true });
    setSelectionToRange(listItemCaretRange(first, false));
    onContentChange();
    return true;
  }

  /* The empty list item a delete key should remove, or null. Only a
   * collapsed caret at the item's own start, an empty own line, and a
   * list that keeps at least one item qualify: a one-line list is left to
   * the marker strip, where the type may go with the last line. */
  function emptyListItemForDeleteKey() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    let node = range.startContainer;
    if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
    if (!node || !viewerContentEl.contains(node)) return null;
    if (insideProtectedBlock(node)) return null;
    const li = node.closest ? node.closest("li") : null;
    if (!li) return null;
    if (!caretAtListItemStart(li, range)) return null;
    if (!listItemEmptyAfterCaret(li, range)) return null;
    // An empty line's only surviving block child can be a horizontal rule
    // left from a dash run; the line and that rule go together. Any other
    // structural child (a nested list, a paragraph) is real content.
    const blocks = listItemBlockChildren(li);
    if (blocks.some((n) => n.tagName !== "HR")) return null;
    // A caret before a task checkbox is S, not the item's content start.
    if (taskCheckboxOf(li) && range.startContainer === li &&
        range.startOffset === 0) return null;
    const list = li.parentElement;
    if (!isNestedList(list)) return null;
    const items = Array.from(list.children).filter((n) => n.tagName === "LI");
    return items.length > 1 ? li : null;
  }

  /* Remove an empty item's line and keep the list whole. Delete pulls the
   * next line up (caret at the next item's start); Backspace pulls the
   * line back (caret at the previous item's end). At the list's edge the
   * caret falls to the surviving neighbour. */
  function removeEmptyListItem(li, back) {
    const prev = li.previousElementSibling;
    const next = li.nextElementSibling;
    li.remove();
    viewerContentEl.focus({ preventScroll: true });
    if (back && prev && prev.isConnected && prev.tagName === "LI") {
      setSelectionToRange(listItemCaretRange(prev, true));
    } else if (next && next.isConnected && next.tagName === "LI") {
      setSelectionToRange(listItemCaretRange(next, false));
    } else if (prev && prev.isConnected && prev.tagName === "LI") {
      setSelectionToRange(listItemCaretRange(prev, true));
    }
    onContentChange();
    return true;
  }

  /* Where a new checkbox for `li` belongs. A loose item wraps its content
   * in a <p>; the checkbox must be a DIRECT <li> child or turndown's gfm
   * taskListItems rule does not see it and the marker degrades to plain
   * text. Unwrap the item's <p> so the item becomes the tight shape marked
   * produces for a task list, then host the checkbox on the <li>. Only an
   * item the user acts on is normalized; untouched loose items keep their
   * bytes (a no-op save must not rewrite them). */
  function taskCheckboxHost(li) {
    const p = Array.from(li.children).find((c) => c.tagName === "P");
    if (p) {
      while (p.firstChild) li.insertBefore(p.firstChild, p);
      p.remove();
    }
    return li;
  }

  /* Build a task-list item from a plain paragraph, or mark the list item
   * the caret is already in, shared by the "- [ ] " and "[ ] " typing
   * rules. The caret lands right after the checkbox, before the item's
   * text, so continued typing fills the item. */
  function taskItemRule(m, blockEl) {
    let li = blockEl && blockEl.closest ? blockEl.closest("li") : null;
    if (!li) {
      const made = toggleList("ul");
      li = made && made.querySelector("li");
    }
    if (!li) return;
    li.classList.add("task-list-item");
    if (!taskCheckboxOf(li)) {
      const host = taskCheckboxHost(li);
      const cb = makeTaskCheckbox();
      cb.checked = m[1] !== " ";
      host.insertBefore(cb, host.firstChild);
    }
    ensureListMarker(li);
    const cb = taskCheckboxOf(li);
    const sel = window.getSelection();
    const r = document.createRange();
    if (cb) {
      // Land in the item's text host (the ZWS one when it is still
      // textless): the caret sits right of the box, where continued
      // typing fills the item.
      const host = cb.nextSibling;
      if (host && host.nodeType === 3) r.setStart(host, 0);
      else r.setStartAfter(cb);
      r.collapse(true);
    }
    else { r.selectNodeContents(li); r.collapse(false); }
    sel.removeAllRanges();
    sel.addRange(r);
  }

  const INPUT_RULES = [
    { re: /^(#{1,6}) $/, apply: (m) => {
      const made = wrapBlock("h" + m[1].length);
      if (made) caretToStart(made);
    } },
    { re: /^(-|\*) $/, apply: () => {
      const made = toggleList("ul");
      if (made) {
        const li = made.querySelector("li");
        if (li) {
          ensureListMarker(li);
          caretToStart(li);
        }
      }
    } },
    // `+ ` is a valid Markdown bullet (marked renders it). Without this
    // rule the text stayed literal and saved as an escaped "\+ item".
    { re: /^\+ $/, apply: () => {
      const made = toggleList("ul");
      if (made) {
        const li = made.querySelector("li");
        if (li) {
          ensureListMarker(li);
          caretToStart(li);
        }
      }
    } },
    { re: /^\d+\. $/, apply: () => {
      const made = toggleList("ol");
      if (made) {
        const li = made.querySelector("li");
        if (li) {
          ensureListMarker(li);
          caretToStart(li);
        }
      }
    } },
    // `1) ` is a valid ordered marker (marked renders it as <ol>).
    { re: /^\d+\) $/, apply: () => {
      const made = toggleList("ol");
      if (made) {
        const li = made.querySelector("li");
        if (li) {
          ensureListMarker(li);
          caretToStart(li);
        }
      }
    } },
    { re: /^> $/, apply: () => {
      const made = wrapBlock("blockquote");
      if (made) caretToStart(made);
    } },
    // "- [ ] " / "* [x] " / "+ [ ] " (and the bare "[ ] " form below):
    // the bullet the user already typed is consumed so the item does not
    // end up with both a marker and a checkbox. Same DOM shape marked
    // produces, so turndown's gfm taskListItems rule round-trips it.
    // `task` lets these run inside an existing <li> as well as a <p>.
    { re: /^\u200B?[-*+] \[([ xX])\] $/, task: true,
      apply: (m, blockEl) => taskItemRule(m, blockEl) },
    { re: /^\u200B?\[([ xX])\] $/, task: true,
      apply: (m, blockEl) => taskItemRule(m, blockEl) },
  ];

  /* One inline rule set: the pattern must end exactly at the caret and
   * live inside a single text node. `tag` is the element to produce.
   * `build(inner, node)` may override how the element is filled; the
   * default sets its text to the captured group. */
  const INLINE_RULES = [
    { re: /\*\*([^\s*][^*]*?)\*\*$/, tag: "strong" },
    { re: /(?<!\*)\*([^*\s][^*]*?)\*(?!\*)$/, tag: "em" },
    // `_italic_` is the same <em> as `*italic*`; marked renders both.
    // Left out, typing `_x_` saved as an escaped literal "\_x\_".
    { re: /(?<![\w_])_([^_\s][^_]*?)_(?![\w_])$/, tag: "em" },
    { re: /~~([^~]+)~~$/, tag: "del" },
    { re: /`([^`]+)`$/, tag: "code" },
    // [[Target]] / [[Target|label]], matching viewer's extension so the
    // saved round-trip stays in sync. An unresolved target renders as
    // plain text (no dead link), exactly like the renderer, and is marked
    // on the element so the serializer can emit the literal [[...]] --
    // turndown's text escaper would otherwise turn it into \[\[...\]\].
    { re: /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]$/, tag: "a",
      build: (inner, el, m) => {
        const target = m[1].trim();
        const label = (m[2] || "").trim() || target;
        const resolved = NB.viewer && NB.viewer.resolveWikilink
          ? NB.viewer.resolveWikilink(target) : null;
        if (!resolved) {
          // No link; carry the raw literal so the serializer emits
          // [[Target|label]] verbatim instead of escaping the brackets.
          el.removeAttribute("href");
          el.setAttribute("data-wikilink-raw", "1");
          el.textContent = m[0];
          return;
        }
        el.setAttribute("href", target);
        el.setAttribute("data-wikilink", "1");
        el.textContent = label;
      } },
  ];

  /* A root-level <br> is an editing placeholder, never note content: the
   * editor represents content in <p> blocks. Left in a wrap it would
   * serialize as a stray hard break, so the wrap drops it. */
  function isPlaceholderBr(node) {
    return node.nodeType === Node.ELEMENT_NODE && node.tagName === "BR";
  }

  /* True when a root child is real text: not the zero-width list/caret
   * placeholder and not whitespace only. */
  function isBareRootText(node) {
    return node.nodeType === Node.TEXT_NODE &&
      node.nodeValue.split(ZERO_WIDTH_SPACE).join("").trim().length > 0;
  }

  /* Read one range boundary as a landmark that survives a wrap: a boundary
   * inside a node that moves keeps that node, one on the root container
   * remembers the node that follows it, and one on a placeholder <br> the
   * wrap removes remembers the <br>. Removing a node collapses every live
   * range anchored inside it onto the parent, so the boundary has to be
   * captured before any node moves. */
  function readWrapBoundary(root, node, offset) {
    if (node === root) return { after: root.childNodes[offset] || null };
    if (isPlaceholderBr(node)) return { br: node };
    return { node: node, offset: offset };
  }

  /* Put a landmark back after the wrap. A boundary that cannot be placed
   * resolves to null and the caller leaves the selection alone rather than
   * collapsing it somewhere else. */
  function resolveWrapBoundary(root, mark, brHome) {
    if (mark.node) {
      if (!mark.node.isConnected) return null;
      const limit = mark.node.nodeType === Node.TEXT_NODE
        ? mark.node.nodeValue.length : mark.node.childNodes.length;
      return { node: mark.node, offset: Math.min(mark.offset, limit) };
    }
    if (mark.br) {
      const home = brHome.get(mark.br);
      if (!home || !home.p.isConnected) return null;
      return { node: home.p,
        offset: Math.min(home.offset, home.p.childNodes.length) };
    }
    const after = mark.after;
    if (!after) return { node: root, offset: root.childNodes.length };
    if (!after.isConnected) {
      // The following node was a placeholder <br> this wrap removed; the
      // <br>'s own mapping is where the boundary belongs.
      const home = brHome.get(after);
      if (!home || !home.p.isConnected) return null;
      return { node: home.p,
        offset: Math.min(home.offset, home.p.childNodes.length) };
    }
    const parent = after.parentNode;
    return { node: parent,
      offset: Array.prototype.indexOf.call(parent.childNodes, after) };
  }

  /* Wrap each run of the root's own bare text in a <p> and keep the
   * selection exactly where it was. `runs` is a list of node arrays, each a
   * maximal run of consecutive root children holding bare text (text nodes,
   * plus the placeholder <br>s between them); the surrounding blocks stay
   * where they are. Returns the paragraphs created, in document order.
   *
   * The engine inserts text into a block, but a note's first characters --
   * typed into an empty note, or dictated by iOS, which runs no block rule
   * during its stream -- land directly in #viewer-content as bare text.
   * Left there they serialize as a paragraph the render of those bytes does
   * not have, so the next render check reads the note as divergent and
   * rebuilds it, throwing away the caret the dictation put there. */
  function wrapRootTextRuns(runs) {
    const root = viewerContentEl;
    const sel = window.getSelection();
    const live = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
    const startMark = live
      ? readWrapBoundary(root, live.startContainer, live.startOffset) : null;
    const endMark = live
      ? readWrapBoundary(root, live.endContainer, live.endOffset) : null;
    // A dropped <br> can be a range boundary: it resolves to the paragraph
    // it belonged to, at the child offset its kept siblings left.
    const brHome = new Map();
    const created = [];
    runs.forEach((nodes) => {
      const p = document.createElement("p");
      nodes.forEach((n, i) => {
        if (isPlaceholderBr(n)) {
          brHome.set(n, { p: p,
            offset: nodes.slice(0, i).filter((x) => !isPlaceholderBr(x)).length });
        }
      });
      root.insertBefore(p, nodes[0]);
      nodes.forEach((n) => {
        if (isPlaceholderBr(n)) n.remove();
        else p.appendChild(n);
      });
      created.push(p);
    });
    if (live && startMark && endMark) {
      const start = resolveWrapBoundary(root, startMark, brHome);
      const end = resolveWrapBoundary(root, endMark, brHome);
      if (start && end) {
        const r = document.createRange();
        r.setStart(start.node, start.offset);
        r.setEnd(end.node, end.offset);
        sel.removeAllRanges();
        sel.addRange(r);
      }
    }
    return created;
  }

  /* Wrap the editing root's own children in a <p>, for the block-rule path
   * whose caret sits on the container itself (an empty note). Refuses when
   * the root holds real block content: a caret on the root of a filled note
   * (e.g. the offset Chromium reports beside a <hr>) holds no text of its
   * own, and moving every existing block -- headings, lists, tables,
   * mermaid containers -- into one <p> would flatten the whole note.
   * Returns the new <p>, or null when it refused. */
  function wrapRootChildrenInParagraph() {
    const root = viewerContentEl;
    if (Array.from(root.children).some((c) => c.tagName !== "BR")) return null;
    const nodes = Array.from(root.childNodes);
    if (!nodes.length) {
      // An empty root has no node to carry the caret into the new block.
      const empty = document.createElement("p");
      root.appendChild(empty);
      const sel = window.getSelection();
      if (sel) {
        const r = document.createRange();
        r.setStart(empty, 0);
        r.collapse(true);
        sel.removeAllRanges();
        sel.addRange(r);
      }
      return empty;
    }
    const created = wrapRootTextRuns([nodes]);
    return created[0] || null;
  }

  /* Give bare text that iOS dictation left at the note root the block the
   * render of those bytes has. Every contiguous run of root text is wrapped
   * on its own, so a note that already has blocks (the root caret beside a
   * rule) keeps them. Never runs under the stream: moving the DOM there is
   * what makes the next dictated chunk land wrong. */
  function wrapDictatedRootText() {
    if (!active || isNonKeyboardInput()) return false;
    const runs = [];
    let run = null;
    Array.from(viewerContentEl.childNodes).forEach((n) => {
      if (isBareRootText(n) || isPlaceholderBr(n)) {
        if (!run) { run = []; runs.push(run); }
        run.push(n);
      } else {
        run = null;
      }
    });
    const textRuns = runs.filter((nodes) => nodes.some(isBareRootText));
    if (!textRuns.length) return false;
    if (!wrapRootTextRuns(textRuns).length) return false;
    // The wrap moves root text into a <p>, and the root's own text/comment
    // count is part of the splice baseline: re-seat that count, or the next
    // save fails the aux check and falls back to the whole-DOM serializer,
    // canonicalizing blocks the user never touched.
    //
    // The block hashes are deliberately NOT rebuilt here. rebaseSegments()
    // would re-pair the lexed source against the DOM, and the wrap ADDS a
    // paragraph the source has no block for -- buildAlignment() cannot
    // express that and returns null, which kills the splice for the whole
    // note. Left as they are, the save's structural splice absorbs the new
    // paragraph and every untouched block keeps its bytes, exactly as it
    // does after Enter or a list transform.
    //
    // The bytes this writes are the same either way, so the session is not
    // marked dirty: the dictation that put the text there already did.
    rebaseRootAux();
    return true;
  }

  function applyBlockRules() {
    const ctx = caretContext();
    if (!ctx) return false;
    const { blockEl, range, sel } = ctx;
    // Plain paragraphs convert; a list item only when the typed trigger
    // is a task marker (the "- " already made the item, so `[ ] ` is
    // typed inside it). Headings/blockquotes/code are already formatted.
    const inLi = blockEl.tagName === "LI";
    if (blockEl.tagName !== "P" && blockEl.tagName !== "DIV" && !inLi) return false;
    // When the caret sits directly in the root container (an empty note
    // has no <p> yet -- the browser types straight into #viewer-content --
    // or iOS dictation inserted its first chunk there without any block),
    // wrap the content in a <p> first so the block transforms below have a
    // real element to replace instead of the container itself, and so the
    // live DOM matches the render of the saved bytes. The caret is kept
    // exactly where it was by the wrap, never collapsed to the end: this is
    // the first keyboard input after dictation, and it must not jump.
    if (blockEl === viewerContentEl) {
      if (!wrapRootChildrenInParagraph()) return false;
      return applyBlockRules();
    }
    // The trigger must be at the very start of the line; whatever text
    // follows the caret (or before it on the same line) is preserved and
    // becomes the content of the new element.
    const before = textBeforeCaret(blockEl, range);
    for (const rule of INPUT_RULES) {
      // Inside a list item only the task rules run; every other trigger
      // is real content there, not formatting.
      if (inLi && !rule.task) continue;
      const m = before.match(rule.re);
      if (!m) continue;
      deleteBlockPrefix(blockEl, m[0].length);
      // Re-anchor the caret INSIDE this block before the transform:
      // deleteBlockPrefix removed the text nodes holding the selection,
      // and the helpers below (wrapBlock/toggleList) operate on wherever
      // the browser dropped the caret -- often the NEXT line. Anchoring
      // here keeps both the transform and the final caret on this block.
      const r = document.createRange();
      r.selectNodeContents(blockEl);
      r.collapse(false);   // end of the (now trigger-less) block
      sel.removeAllRanges();
      sel.addRange(r);
      rule.apply(m, blockEl);
      onContentChange();
      return true;
    }
    return false;
  }

  function applyInlineRules() {
    const ctx = caretContext();
    if (!ctx) return false;
    const { range, sel, blockEl } = ctx;
    // Never rewrite code as inline markdown. Keystrokes inside a
    // click-to-edit plugin/code editor (pre.hybrid-plugin-editing) or a
    // plain fence bubble up to the note's input listener; consuming a
    // `**bold**` / backtick pair into <strong>/<code> would delete those
    // delimiter characters from the saved source (turndown serializes a
    // fence from textContent).
    if (blockEl.tagName === "PRE" ||
        (blockEl.closest && blockEl.closest("pre"))) return false;
    const node = range.startContainer;
    if (node.nodeType !== Node.TEXT_NODE) return false;
    const text = node.nodeValue.slice(0, range.startOffset);
    for (const rule of INLINE_RULES) {
      const m = text.match(rule.re);
      if (!m) continue;
      const inner = m[1];
      const after = node.nodeValue.slice(range.startOffset);
      const before = node.nodeValue.slice(0, text.length - m[0].length);
      const el = document.createElement(rule.tag);
      if (rule.build) rule.build(inner, el, m);
      else el.textContent = inner;
      node.nodeValue = before;
      const parent = node.parentElement;
      if (!parent) return false;
      const marker = document.createTextNode("");
      parent.insertBefore(marker, node.nextSibling);
      parent.insertBefore(el, marker);
      parent.insertBefore(document.createTextNode(after), marker);
      marker.remove();
      // Caret just after the new element.
      const r = document.createRange();
      r.setStartAfter(el);
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
      onContentChange();
      return true;
    }
    return false;
  }

  /* Chromium's editing engine wraps the text it CARRIES across a
   * Backspace/Delete block merge in a presentational <span> copied from
   * the block it came out of. Joining an <h3> into an <h2>, for example,
   * leaves <h2>Title<span style="font-size: 1.5em">Sub</span></h2>, so
   * the moved words render a size bigger inside the title -- and each
   * split/join compounds it (a second join nests another 1.5em span,
   * rendering ever larger). Hybrid has no span formatting, so a span that
   * carries an inline font-size/font-weight and no class or id is engine
   * chrome, never user content: clear its presentational style so the
   * text inherits the block's own size, and mark it so the serializer can
   * unwrap a wrapper this pass has already cleaned (see stripHybridChrome).
   * The span element itself is left in place, so the caret and the
   * engine's own markup stay intact and a following Backspace/Delete
   * merges exactly as it would without this pass. A span with a class or
   * id is real markup (a renderer's or a hljs token) and is left alone. */
  function normalizeEngineSpans(root) {
    // The engine span is inside the block that received the merged text --
    // the caret's own block -- so scope the scan there; an ordinary
    // keystroke never walks a long note's whole span set.
    const block = caretContext();
    const scope = root || (block && block.blockEl) || viewerContentEl;
    scope.querySelectorAll("span").forEach((span) => {
      if (span.className || span.id) return;
      // An authored span is content (Q21), even when the engine's own
      // marker style matches its declaration.
      if (span.hasAttribute(AUTHORED_ATTR)) return;
      const style = span.getAttribute("style") || "";
      if (!ENGINE_SPAN_STYLE_RE.test(style)) return;
      span.setAttribute(ENGINE_SPAN_ATTR, "1");
      const kept = style.split(";")
        .map((d) => d.trim())
        .filter((d) => d && !/^(?:font-size|font-weight)\s*:/i.test(d))
        .join("; ");
      if (kept) span.setAttribute("style", kept);
      else span.removeAttribute("style");
    });
  }

  function applyInputRules() {
    if (!active) return;
    normalizeEngineSpans();
    if (applyBlockRules()) return;
    applyInlineRules();
  }

  /* The own-content category title span of `li`, if any. */
  function categoryTitleSpanOf(li) {
    if (!li) return null;
    for (const child of li.children) {
      if (child.tagName === "SPAN" &&
          child.getAttribute("data-nb-list-category") === "1") return child;
      if (child.tagName === "P") {
        for (const inner of child.children) {
          if (inner.tagName === "SPAN" &&
              inner.getAttribute("data-nb-list-category") === "1") return inner;
        }
      }
    }
    return null;
  }

  /* Deferred post-input pass for list categories: promote a typed/pasted
   * source form to a category (caret at the title end), else reconcile the
   * caret's category row (demoting on extra content or invalid/empty title).
   * Runs in the same setTimeout(0) path as the inline rules, never
   * synchronously inside `input`. */
  function applyCategoryRulesAtCaret() {
    if (!active || !NB.listCategories) return false;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return false;
    let node = sel.getRangeAt(0).startContainer;
    if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
    if (!node || !viewerContentEl.contains(node) || !node.closest) return false;
    if (insideProtectedBlock(node)) return false;
    const li = node.closest("li");
    if (!li || !viewerContentEl.contains(li)) return false;
    if (NB.listCategories.promote(li)) {
      const span = categoryTitleSpanOf(li);
      if (span) {
        const r = document.createRange();
        r.selectNodeContents(span);
        r.collapse(false);
        sel.removeAllRanges();
        sel.addRange(r);
      }
      return true;
    }
    return NB.listCategories.reconcile(li);
  }

  /* Pre-serialization/pre-snapshot trim: every category row trims its
   * title span's edge whitespace and clamps the caret so the saved render's
   * `apply` and the live DOM compare equal (I10). */
  function finalizeListCategories() {
    if (!NB.listCategories || !viewerContentEl) return false;
    let changed = false;
    viewerContentEl.querySelectorAll("li").forEach((li) => {
      if (li.hasAttribute("data-nb-category") &&
          NB.listCategories.reconcile(li, { final: true })) changed = true;
    });
    return changed;
  }

  /* --- inline-format shortcuts --------------------------------------- */
  /* The refusal shown when an inline action (bold/italic/strike/code or
   * link) is asked to act on a selection crossing top-level blocks.
   * Named once so the inline toggles and the link flow cannot drift. */
  const MSG_INLINE_ONE_BLOCK =
    "Inline formatting needs a selection inside one block";
  const MSG_TODO_IN_CODE = "Todo markers can’t go inside code";

  /* Toggle bold/italic/strike/inline-code on the current selection with
   * the keyboard (Ctrl/Cmd+B / I / Shift+X / Shift+C). DOM-based, not
   * execCommand, so it behaves identically in every browser: if the
   * selection is inside a matching element it UNWRAPS (toggle off),
   * otherwise it WRAPS the selection contents in the element. With a
   * collapsed caret an empty element is created and the caret placed
   * inside, so the next typed characters are styled (Typora behavior).
   * Chords are chosen to avoid the app's global bindings (Mod+Shift+E
   * is toggleEdit, so inline code uses Mod+Shift+C). */
  function toggleInline(tag) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    if (!viewerContentEl.contains(sel.anchorNode)) return;
    if (!viewerContentEl.contains(sel.focusNode)) return;
    const range = sel.getRangeAt(0);
    // Closest matching ancestor of the selection's start, but never the
    // editor root itself.
    const startEl = (sel.anchorNode.nodeType === Node.TEXT_NODE
      ? sel.anchorNode.parentElement : sel.anchorNode);
    const inside = (startEl && startEl !== viewerContentEl)
      ? startEl.closest(tag) : null;
    const wrapAncestor = (inside && inside !== viewerContentEl &&
      viewerContentEl.contains(inside)) ? inside : null;
    if (range.collapsed && !wrapAncestor) {
      // Caret with no selection: create the empty element so the next
      // typed text is styled. The inline input rules will keep the
      // caret sensible.
      const el = document.createElement(tag);
      const marker = document.createTextNode("");
      range.insertNode(el);
      el.appendChild(marker);
      const r = document.createRange();
      r.selectNodeContents(el);
      r.collapse(false);
      sel.removeAllRanges();
      sel.addRange(r);
      onContentChange();
      return;
    }
    if (wrapAncestor) {
      // Toggle OFF: unwrap the ancestor of the selection. Clear the
      // selection FIRST: its live Range points into nodes that are
      // about to move, and both jsdom and (as caret glitches) real
      // browsers misbehave when a selected node is detached mid-flight.
      const parent = wrapAncestor.parentNode;
      if (!parent) return;
      const first = wrapAncestor.firstChild;
      const last = wrapAncestor.lastChild;
      sel.removeAllRanges();
      while (wrapAncestor.firstChild) {
        parent.insertBefore(wrapAncestor.firstChild, wrapAncestor);
      }
      parent.removeChild(wrapAncestor);
      // Keep what the element wrapped selected, so a second toggle or
      // continued typing acts on the same text.
      const r3 = document.createRange();
      if (first && last) { r3.setStartBefore(first); r3.setEndAfter(last); }
      else r3.selectNodeContents(parent);
      sel.removeAllRanges();
      sel.addRange(r3);
      onContentChange();
      return;
    }
    if (range.collapsed) return;
    // Refuse a selection that is not contained in ONE top-level block.
    // surroundContents cannot wrap a range whose endpoints live in
    // different blocks (it throws), and the extractContents fallback below
    // would instead PULL block content -- an <hr>, a heading, a list --
    // into a <strong>/<em>, destroying the structure. Inline formatting is
    // a property of text within one block, so a cross-block selection is
    // left untouched. An endpoint on the editor root itself (a drag in the
    // empty margin around a rule anchors there) resolves to null, so a
    // null on either side is also refused -- `null === null` must not pass
    // as "same block".
    const anchorTop = topLevelBlock(
      sel.anchorNode.nodeType === Node.TEXT_NODE
        ? sel.anchorNode.parentElement : sel.anchorNode);
    const focusTop = topLevelBlock(
      sel.focusNode.nodeType === Node.TEXT_NODE
        ? sel.focusNode.parentElement : sel.focusNode);
    if (!anchorTop || !focusTop || anchorTop !== focusTop) {
      if (NB.app && NB.app.notify) NB.app.notify(MSG_INLINE_ONE_BLOCK);
      return;
    }
    // Toggle ON: wrap the selection contents.
    const el = document.createElement(tag);
    try {
      range.surroundContents(el);
    } catch (_) {
      // Selection crosses block boundaries -- wrap the intersection in
      // each affected block instead of failing.
      const frag = range.extractContents();
      el.appendChild(frag);
      range.insertNode(el);
    }
    sel.removeAllRanges();
    const r = document.createRange();
    r.selectNodeContents(el);
    sel.addRange(r);
    onContentChange();
  }

  /* Toggle the inline todo marker on the current selection / caret
   * (docs/architecture/todo-markers.md §5.3). Start inside a span ->
   * unwrap it; collapsed caret outside -> insert an empty span and put the
   * caret inside; non-collapsed selection -> replace its flattened text
   * with a span (refusing a cross-top-level-block selection). One normal
   * edit: onContentChange() owns the dirty flag and undo snapshot. */
  function toggleTodoInline() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return false;
    if (!viewerContentEl.contains(sel.anchorNode)) return false;
    if (!viewerContentEl.contains(sel.focusNode)) return false;
    const range = sel.getRangeAt(0);
    const startEl = range.startContainer.nodeType === Node.TEXT_NODE
      ? range.startContainer.parentElement : range.startContainer;
    const insideTodo = (startEl && startEl !== viewerContentEl &&
      startEl.closest) ? startEl.closest(TODO_SPAN_SELECTOR) : null;
    const todoSpan = (insideTodo && viewerContentEl.contains(insideTodo))
      ? insideTodo : null;
    const inCode = (!todoSpan && startEl && startEl !== viewerContentEl &&
      startEl.closest) ? startEl.closest("code, pre") : null;
    if (inCode && viewerContentEl.contains(inCode)) {
      if (NB.app && NB.app.notify) NB.app.notify(MSG_TODO_IN_CODE);
      return false;
    }
    if (todoSpan) {
      const parent = todoSpan.parentNode;
      if (!parent) return false;
      const content = Array.from(todoSpan.childNodes)
        .filter((n) => !isTodoBoxNode(n));
      const first = content[0] || null;
      const last = content[content.length - 1] || null;
      let after = todoSpan.nextSibling;
      if (isPureTodoHost(after)) after = after.nextSibling;
      sel.removeAllRanges();
      const res = unwrapTodoSpan(todoSpan);
      refreshTodoCaretHosts(viewerContentEl);
      const r = document.createRange();
      if (first && last && first.parentNode && last.parentNode) {
        r.setStartBefore(first);
        r.setEndAfter(last);
      } else if (after && after.parentNode) {
        r.setStartBefore(after);
        r.collapse(true);
      } else if (res && res.parent) {
        r.selectNodeContents(res.parent);
        r.collapse(false);
      } else {
        return false;
      }
      sel.removeAllRanges();
      sel.addRange(r);
      onContentChange();
      return true;
    }
    if (range.collapsed) {
      const span = document.createElement("span");
      span.className = "nb-todo";
      span.setAttribute("data-nb-todo-state", "todo");
      const textNode = document.createTextNode("");
      span.appendChild(makeTodoBox());
      span.appendChild(textNode);
      range.insertNode(span);
      normalizeTodoMarks(viewerContentEl);
      setDomCaret(textNode, 0);
      onContentChange();
      return true;
    }
    const anchorTop = topLevelBlock(textParentEl(range.startContainer));
    const focusTop = topLevelBlock(textParentEl(range.endContainer));
    if (!anchorTop || !focusTop || anchorTop !== focusTop) {
      if (NB.app && NB.app.notify) NB.app.notify(MSG_INLINE_ONE_BLOCK);
      return false;
    }
    const text = collapseTodoWhitespace(String(range.toString()));
    if (!text) return false;
    sel.removeAllRanges();
    range.deleteContents();
    const span = document.createElement("span");
    span.className = "nb-todo";
    span.setAttribute("data-nb-todo-state", "todo");
    const textNode = document.createTextNode(text);
    span.appendChild(makeTodoBox());
    span.appendChild(textNode);
    range.insertNode(span);
    normalizeTodoMarks(viewerContentEl);
    const r = document.createRange();
    r.selectNodeContents(textNode);
    sel.removeAllRanges();
    sel.addRange(r);
    onContentChange();
    return true;
  }

  /* --- Enter inside an inline todo mark -------------------------------- */
  /* A todo is a mark on text. Native contenteditable Enter keeps the
   * browser's typing style when the caret sits inside (or just beside) an
   * inline span, so the new line gets a cloned `.nb-todo` — often empty,
   * which the placeholder CSS then shows as another "todo". Enter here
   * splits the block ourselves: the text before the caret keeps its mark,
   * the text after moves to a new plain block (other todo marks after the
   * caret move unchanged), and an empty placeholder span is dropped. */

  function isTodoSpanNode(node) {
    return !!(node && node.nodeType === Node.ELEMENT_NODE &&
      node.matches && node.matches(TODO_SPAN_SELECTOR));
  }

  function todoRangeHasSomething(range) {
    if (!range) return false;
    if (range.toString() !== "") return true;
    const frag = range.cloneContents();
    return !!frag.querySelector("br,img,canvas,svg,iframe,input");
  }

  function adjacentContentSibling(node, dir) {
    let n = dir > 0 ? node.nextSibling : node.previousSibling;
    while (n && n.nodeType === Node.TEXT_NODE && n.nodeValue === "") {
      n = dir > 0 ? n.nextSibling : n.previousSibling;
    }
    return n;
  }

  /* The todo span the collapsed caret is inside, or immediately before /
   * after in the same inline flow: { span, where } where `where` is
   * "before" | "after" | "empty" | "middle". Null when the caret is not
   * touching a todo mark. */
  function todoAtCaret(range) {
    const sc = range.startContainer;
    const so = range.startOffset;
    const el = sc.nodeType === Node.TEXT_NODE ? sc.parentElement : sc;
    if (!el || !viewerContentEl.contains(el)) return null;
    if (el.closest && el.closest("pre, code, td, th")) return null;
    const inside = el.closest ? el.closest(TODO_SPAN_SELECTOR) : null;
    if (inside && viewerContentEl.contains(inside)) {
      const left = document.createRange();
      left.selectNodeContents(inside);
      left.setEnd(sc, so);
      const right = document.createRange();
      right.selectNodeContents(inside);
      right.setStart(sc, so);
      const hasLeft = todoRangeHasSomething(left);
      const hasRight = todoRangeHasSomething(right);
      if (hasLeft && hasRight) return { span: inside, where: "middle" };
      if (!hasLeft && !hasRight) return { span: inside, where: "empty" };
      if (!hasLeft) return { span: inside, where: "before" };
      return { span: inside, where: "after" };
    }
    if (sc.nodeType === Node.TEXT_NODE && isPureTodoHost(sc)) {
      // Any position inside a pure-ZWSP boundary slot is before/after its
      // mark (including the end of the trailing slot).
      const nextHop = todoNeighborSpan(sc, 1);
      if (nextHop) return { span: nextHop, where: "before" };
      const prevHop = todoNeighborSpan(sc, -1);
      if (prevHop) return { span: prevHop, where: "after" };
      return null;
    }
    if (sc.nodeType === Node.ELEMENT_NODE) {
      let ni = so;
      while (ni < sc.childNodes.length && isSkippableTodoNeighbor(sc.childNodes[ni])) ni++;
      const next = sc.childNodes[ni];
      if (isTodoSpanNode(next)) return { span: next, where: "before" };
      let pi = so - 1;
      while (pi >= 0 && isSkippableTodoNeighbor(sc.childNodes[pi])) pi--;
      const prev = sc.childNodes[pi];
      if (isTodoSpanNode(prev)) return { span: prev, where: "after" };
    } else if (sc.nodeType === Node.TEXT_NODE) {
      if (so === sc.nodeValue.length) {
        const next = todoNeighborSpan(sc, 1);
        if (isTodoSpanNode(next)) return { span: next, where: "before" };
      }
      if (so === 0) {
        const prev = todoNeighborSpan(sc, -1);
        if (isTodoSpanNode(prev)) return { span: prev, where: "after" };
      }
    }
    return null;
  }

  function isSkippableTodoNeighbor(node) {
    return !!(node && ((node.nodeType === Node.TEXT_NODE &&
      (node.nodeValue === "" || isPureTodoHost(node))) ||
      node.nodeType === Node.COMMENT_NODE));
  }

  function todoNeighborSpan(node, dir) {
    let n = dir > 0 ? node.nextSibling : node.previousSibling;
    while (n && isSkippableTodoNeighbor(n)) {
      n = dir > 0 ? n.nextSibling : n.previousSibling;
    }
    return isTodoSpanNode(n) ? n : null;
  }

  function placeCaretAtBlockStart(block) {
    const cb = block && block.tagName === "LI" ? taskCheckboxOf(block) : null;
    const sel = window.getSelection();
    if (cb) {
      const host = taskCaretHost(cb);
      const r = document.createRange();
      r.setStart(host, 0);
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
      return;
    }
    caretToStart(block);
  }

  function ensureEmptyBlockLineBox(block) {
    if (!block || block.textContent) return;
    if (block.querySelector("br,img,canvas,svg,iframe,input," +
        TODO_SPAN_SELECTOR)) return;
    const br = document.createElement("br");
    br.setAttribute(CARET_BR_ATTR, "1");
    block.appendChild(br);
  }

  /* Trim the ASCII spaces at a split boundary so "book the room | and …"
   * becomes "book the room" / "and …". Only a TEXT node that actually
   * sits at the boundary is trimmed: a space after an inline image or
   * element at the start of the new block is real content, not a boundary
   * gap. */
  function firstContentNode(root) {
    for (let n = root.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === Node.TEXT_NODE) {
        if (n.nodeValue) return n;
        continue;
      }
      if (n.nodeType !== Node.ELEMENT_NODE) continue;
      if (n.tagName === "BR" || n.tagName === "IMG" || n.tagName === "INPUT" ||
          n.tagName === "SVG" || n.tagName === "CANVAS" ||
          n.tagName === "IFRAME") {
        return n;
      }
      const inner = firstContentNode(n);
      return inner || n;
    }
    return null;
  }

  function lastContentNode(root) {
    for (let n = root.lastChild; n; n = n.previousSibling) {
      if (n.nodeType === Node.TEXT_NODE) {
        if (n.nodeValue) return n;
        continue;
      }
      if (n.nodeType !== Node.ELEMENT_NODE) continue;
      if (n.tagName === "BR" || n.tagName === "IMG" || n.tagName === "INPUT" ||
          n.tagName === "SVG" || n.tagName === "CANVAS" ||
          n.tagName === "IFRAME") {
        return n;
      }
      const inner = lastContentNode(n);
      return inner || n;
    }
    return null;
  }

  function trimSplitBoundarySpace(left, right) {
    const last = lastContentNode(left);
    if (last && last.nodeType === Node.TEXT_NODE) {
      last.nodeValue = last.nodeValue.replace(/[ \t]+$/, "");
    }
    const first = firstContentNode(right);
    if (first && first.nodeType === Node.TEXT_NODE) {
      first.nodeValue = first.nodeValue.replace(/^[ \t]+/, "");
    }
  }

  /* The nearest editable block ancestor of `el` (P / DIV / H1-H6) that is
   * a real descendant of the editor. Stops at the editor root: the root is
   * itself a DIV and must never be picked as the block to split. */
  function editableTodoBlock(el) {
    let n = el;
    while (n && n !== viewerContentEl) {
      if (n.nodeType === Node.ELEMENT_NODE &&
          /^(P|DIV|H[1-6])$/.test(n.tagName)) {
        return n;
      }
      n = n.parentElement;
    }
    return null;
  }

  /* --- Todo boxes and boundary caret slots ----------------------------- */
  const TODO_BOX_CLASS = "nb-todo-box";
  const TODO_EMPTY_ATTR = "data-nb-todo-empty";

  function isTodoBoxNode(node) {
    return !!(node && node.nodeType === Node.ELEMENT_NODE &&
      node.classList && node.classList.contains(TODO_BOX_CLASS));
  }

  function todoBoxOf(span) {
    if (!span || !span.children) return null;
    for (const child of span.children) {
      if (isTodoBoxNode(child)) return child;
    }
    return null;
  }

  function makeTodoBox() {
    const box = document.createElement("span");
    box.className = TODO_BOX_CLASS;
    box.setAttribute("contenteditable", "false");
    box.setAttribute("aria-hidden", "true");
    return box;
  }

  function isPureTodoHost(node) {
    return !!(node && node.nodeType === Node.TEXT_NODE &&
      node.nodeValue.length > 0 &&
      node.nodeValue.replace(/\u200B/g, "") === "");
  }

  function selectionInNode(node) {
    const sel = window.getSelection();
    if (!sel) return false;
    return sel.anchorNode === node || sel.focusNode === node;
  }

  /* The editable block holding a todo span: stop before the editor root. */
  function todoSpanBlock(span) {
    let n = span ? span.parentElement : null;
    while (n && n !== viewerContentEl) {
      if (/^(P|DIV|H[1-6]|LI|TD|TH|BLOCKQUOTE)$/.test(n.tagName)) return n;
      n = n.parentElement;
    }
    return null;
  }

  function rangeHasInlineContent(range) {
    if (!range || range.collapsed) return false;
    if (range.toString().replace(/\u200B/g, "").length) return true;
    const frag = range.cloneContents();
    return !!frag.querySelector(
      "br,img,input,svg,canvas,iframe,hr,.nb-todo,.nb-todo-box");
  }

  function hasContentBeforeTodo(span, block) {
    if (!block) return false;
    const parent = span.parentNode;
    const idx = Array.prototype.indexOf.call(parent.childNodes, span);
    const r = document.createRange();
    try { r.setStart(block, 0); r.setEnd(parent, idx); }
    catch (_) { return false; }
    return rangeHasInlineContent(r);
  }

  function hasContentAfterTodo(span, block) {
    if (!block) return false;
    const parent = span.parentNode;
    const idx = Array.prototype.indexOf.call(parent.childNodes, span);
    const r = document.createRange();
    try { r.setStart(parent, idx + 1); r.setEnd(block, block.childNodes.length); }
    catch (_) { return false; }
    return rangeHasInlineContent(r);
  }

  function allTodoTextNodes(span) {
    const out = [];
    if (!span) return out;
    const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT, null);
    let n;
    while ((n = walker.nextNode())) {
      const box = n.parentElement && n.parentElement.closest
        ? n.parentElement.closest(TODO_SPAN_SELECTOR) : null;
      if (box === span) out.push(n);
    }
    return out;
  }

  function firstTextNodeIn(root) {
    if (!root) return null;
    if (root.nodeType === Node.TEXT_NODE) return root;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    return walker.nextNode();
  }

  function lastTextNodeIn(root) {
    if (!root) return null;
    if (root.nodeType === Node.TEXT_NODE) return root;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    let n = walker.nextNode(), last = n;
    while (n) { last = n; n = walker.nextNode(); }
    return last;
  }

  function todoSpanHasText(span) {
    const box = todoBoxOf(span);
    const nodes = Array.from(span.childNodes).filter((n) => n !== box);
    return collapseTodoWhitespace(todoText(nodes)).length > 0;
  }

  /* Keep a zero-width caret slot before / after a todo mark at its block's
   * leading / trailing edge. The slot is a pure-ZWSP text node (stripped
   * on save and ignored by the render key). It is only needed when no
   * text or inline content already exists on that side; once the user
   * types into it, it becomes ordinary text and no slot is re-added. */
  function refreshTodoCaretHosts(root) {
    const scope = root || viewerContentEl;
    if (!scope || !scope.querySelectorAll) return;
    scope.querySelectorAll(TODO_SPAN_SELECTOR).forEach((span) => {
      if (!viewerContentEl.contains(span)) return;
      const block = todoSpanBlock(span);
      if (!block || !span.parentNode) return;
      const prev = span.previousSibling;
      if (hasContentBeforeTodo(span, block)) {
        if (isPureTodoHost(prev) && !selectionInNode(prev)) prev.remove();
      } else if (!isPureTodoHost(prev)) {
        span.parentNode.insertBefore(
          document.createTextNode(ZERO_WIDTH_SPACE), span);
      }
      const next = span.nextSibling;
      if (hasContentAfterTodo(span, block)) {
        if (isPureTodoHost(next) && !selectionInNode(next)) next.remove();
      } else if (!isPureTodoHost(next)) {
        span.parentNode.insertBefore(
          document.createTextNode(ZERO_WIDTH_SPACE), span.nextSibling);
      }
    });
  }

  /* Remove the marker wrapper, keeping the text. The box and the
   * mark's boundary hosts are chrome: dropped here. Returns the first
   * moved text node (for caret placement) and the parent. */
  function unwrapTodoSpan(span) {
    const parent = span ? span.parentNode : null;
    if (!parent) return null;
    const prev = span.previousSibling;
    const next = span.nextSibling;
    if (isPureTodoHost(prev)) prev.remove();
    if (isPureTodoHost(next)) next.remove();
    const box = todoBoxOf(span);
    if (box) box.remove();
    const first = span.firstChild;
    while (span.firstChild) parent.insertBefore(span.firstChild, span);
    parent.removeChild(span);
    return { parent, first };
  }

  /* Bring the hybrid DOM in step with the marker rules: every todo span
   * keeps its box as the first child; a span whose box was removed (the
   * user deleted the checkbox character) loses its marker and keeps its
   * text; orphan boxes are dropped; edge caret slots are refreshed. */
  function normalizeTodoMarks(root) {
    const scope = root || viewerContentEl;
    if (!scope || !scope.querySelectorAll) return;
    scope.querySelectorAll(TODO_SPAN_SELECTOR).forEach((span) => {
      if (!viewerContentEl.contains(span)) return;
      let box = todoBoxOf(span);
      if (!box) {
        unwrapTodoSpan(span);
        return;
      }
      box.setAttribute("contenteditable", "false");
      box.setAttribute("aria-hidden", "true");
      if (span.firstChild !== box) span.insertBefore(box, span.firstChild);
      if (!todoSpanHasText(span)) span.setAttribute(TODO_EMPTY_ATTR, "1");
      else span.removeAttribute(TODO_EMPTY_ATTR);
    });
    scope.querySelectorAll("." + TODO_BOX_CLASS).forEach((box) => {
      const parent = box.parentElement;
      const span = parent && parent.closest
        ? parent.closest(TODO_SPAN_SELECTOR) : null;
      if (!span || span !== parent) box.remove();
    });
    refreshTodoCaretHosts(scope);
  }

  /* Put the caret in a plain position before a todo mark. At a block
   * edge this inserts the leading ZWSP slot; with text before it goes to
   * the end of that text. */
  function caretBeforeTodo(span, atBlockStart) {
    const parent = span.parentNode;
    if (!parent) return;
    const prev = span.previousSibling;
    if (isPureTodoHost(prev)) {
      return setDomCaret(prev, atBlockStart ? 0 : prev.nodeValue.length);
    }
    if (prev && prev.nodeType === Node.TEXT_NODE) {
      return setDomCaret(prev, atBlockStart ? 0 : prev.nodeValue.length);
    }
    if (prev) {
      const last = lastTextNodeIn(prev);
      if (last) return setDomCaret(last, last.nodeValue.length);
      return setDomCaret(parent, Array.prototype.indexOf.call(
        parent.childNodes, span));
    }
    const block = todoSpanBlock(span);
    if (!hasContentBeforeTodo(span, block)) {
      const host = document.createTextNode(ZERO_WIDTH_SPACE);
      parent.insertBefore(host, span);
      return setDomCaret(host, 0);
    }
    setDomCaret(parent, 0);
  }

  /* Put the caret just after the box, at the start of the todo text. */
  function caretAfterTodoBox(span) {
    const texts = allTodoTextNodes(span);
    if (texts.length) return setDomCaret(texts[0], 0);
    const t = document.createTextNode("");
    const box = todoBoxOf(span);
    span.insertBefore(t, box ? box.nextSibling : span.firstChild);
    setDomCaret(t, 0);
  }

  function caretAtTodoTextEnd(span) {
    const texts = allTodoTextNodes(span);
    if (!texts.length) return caretAfterTodoBox(span);
    const last = texts[texts.length - 1];
    setDomCaret(last, last.nodeValue.length);
  }

  /* Put the caret in a plain position after a todo mark: start of the
   * following text if one exists, else at/after the trailing ZWSP slot. */
  function caretAfterTodo(span) {
    const parent = span.parentNode;
    if (!parent) return;
    let next = span.nextSibling;
    while (next && next.nodeType === Node.TEXT_NODE && next.nodeValue === "") {
      next = next.nextSibling;
    }
    if (next && next.nodeType === Node.TEXT_NODE) return setDomCaret(next, 0);
    if (isPureTodoHost(next)) return setDomCaret(next, 0);
    if (next) {
      const first = firstTextNodeIn(next);
      if (first) return setDomCaret(first, 0);
      return setDomCaret(parent, Array.prototype.indexOf.call(
        parent.childNodes, next));
    }
    const host = document.createTextNode(ZERO_WIDTH_SPACE);
    parent.appendChild(host);
    setDomCaret(host, 0);
  }

  function setDomCaret(node, offset) {
    const sel = window.getSelection();
    if (!sel) return;
    const r = document.createRange();
    try { r.setStart(node, offset); } catch (_) { return; }
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
  }

  function deleteLastTodoChar(span) {
    const texts = allTodoTextNodes(span);
    let last = null;
    for (let i = texts.length - 1; i >= 0; i--) {
      if (texts[i].nodeValue.length) { last = texts[i]; break; }
    }
    if (!last) return false;
    const s = last.nodeValue;
    const arr = Array.from(s);
    arr.pop();
    last.nodeValue = arr.join("");
    setDomCaret(last, last.nodeValue.length);
    if (!todoSpanHasText(span)) span.setAttribute(TODO_EMPTY_ATTR, "1");
    return true;
  }

  /* Delete the box (or remove the mark via the toolbar/menu): keep the
   * item text, drop the wrapper, the box and the boundary hosts. */
  function deleteTodoBox(span) {
    const parent = span.parentNode;
    if (!parent) return false;
    const content = Array.from(span.childNodes)
      .filter((n) => !isTodoBoxNode(n));
    let afterNode = span.nextSibling;
    if (isPureTodoHost(afterNode)) afterNode = afterNode.nextSibling;
    unwrapTodoSpan(span);
    refreshTodoCaretHosts(viewerContentEl);
    const firstText = content.find((n) => n.nodeType === Node.TEXT_NODE &&
      n.parentNode) || null;
    if (firstText) {
      setDomCaret(firstText, 0);
    } else {
      const idx = afterNode && afterNode.parentNode === parent
        ? Array.prototype.indexOf.call(parent.childNodes, afterNode)
        : parent.childNodes.length;
      setDomCaret(parent, idx);
    }
    onContentChange();
    return true;
  }

  /* Collapsed-caret position around a todo mark: returns { span, spot }
   * with spot "before" | "after-box" | "text" | "text-end" | "after" or
   * null when the caret is not touching a mark. */
  function todoCaretSpot(range) {
    if (!range || !range.collapsed) return null;
    const sc = range.startContainer;
    const so = range.startOffset;
    const el = sc.nodeType === Node.TEXT_NODE ? sc.parentElement : sc;
    if (!el || !viewerContentEl.contains(el)) return null;
    if (sc.nodeType === Node.TEXT_NODE && isPureTodoHost(sc)) {
      const next = adjacentContentSibling(sc, 1);
      if (isTodoSpanNode(next)) return { span: next, spot: "before", host: sc };
      const prev = adjacentContentSibling(sc, -1);
      if (isTodoSpanNode(prev)) return { span: prev, spot: "after", host: sc };
    }
    const span = el.closest ? el.closest(TODO_SPAN_SELECTOR) : null;
    if (span && viewerContentEl.contains(span)) {
      const box = todoBoxOf(span);
      if (!box) return null;
      const texts = allTodoTextNodes(span);
      const first = texts[0] || null;
      const last = texts[texts.length - 1] || null;
      if (sc.nodeType === Node.TEXT_NODE) {
        if (first && sc === first && so === 0) return { span, spot: "after-box" };
        if (last && sc === last && so === sc.nodeValue.length) {
          return { span, spot: "text-end" };
        }
        return { span, spot: "text" };
      }
      if (sc === span) {
        if (so === 0) return { span, spot: "before" };
        if (so <= 1) return { span, spot: "after-box" };
        if (so >= sc.childNodes.length) return { span, spot: "text-end" };
        return { span, spot: "text" };
      }
      return { span, spot: "text" };
    }
    if (sc.nodeType === Node.ELEMENT_NODE) {
      const next = sc.childNodes[so];
      if (isTodoSpanNode(next)) return { span: next, spot: "before" };
      const prev = sc.childNodes[so - 1];
      if (isTodoSpanNode(prev)) return { span: prev, spot: "after" };
    }
    return null;
  }

  /* Keys that move to / delete across a todo box and its boundary slots.
   * Returns true when the event is fully handled (caller preventDefaults). */
  function handleTodoCaretKeys(e) {
    if (!active || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey ||
        e.isComposing) {
      return false;
    }
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return false;
    const range = sel.getRangeAt(0);
    if (!range.collapsed) return false;
    const key = e.key;
    if (key !== "ArrowLeft" && key !== "ArrowRight" &&
        key !== "Home" && key !== "End" &&
        key !== "Backspace" && key !== "Delete") {
      return false;
    }
    const hit = todoCaretSpot(range);
    if (!hit) return false;
    const span = hit.span;
    const spot = hit.spot;
    const block = todoSpanBlock(span);
    if (key === "Home") {
      if (!hasContentBeforeTodo(span, block)) {
        caretBeforeTodo(span, true);
        return true;
      }
      return false;
    }
    if (key === "End") {
      if (!hasContentAfterTodo(span, block)) {
        caretAfterTodo(span);
        return true;
      }
      return false;
    }
    if (key === "ArrowLeft") {
      if (spot === "after-box") { caretBeforeTodo(span, false); return true; }
      if (spot === "after") { caretAtTodoTextEnd(span); return true; }
      return false;
    }
    if (key === "ArrowRight") {
      if (spot === "before") { caretAfterTodoBox(span); return true; }
      if (spot === "text-end") { caretAfterTodo(span); return true; }
      if (spot === "after-box" && !todoSpanHasText(span)) {
        caretAfterTodo(span);
        return true;
      }
      return false;
    }
    if (key === "Delete") {
      if (spot === "before") return deleteTodoBox(span);
      if (spot === "after" && hit.host && isPureTodoHost(hit.host)) {
        // Nothing real lies to the right of the slot; never delete the
        // invisible ZWSP.
        return true;
      }
      return false;
    }
    // Backspace
    if (spot === "after-box") return deleteTodoBox(span);
    if (spot === "before" && hit.host && isPureTodoHost(hit.host) &&
        range.startOffset > 0) {
      return true; // don't eat the invisible leading slot
    }
    if (spot === "after" && hit.host && isPureTodoHost(hit.host)) {
      if (todoSpanHasText(span)) {
        if (deleteLastTodoChar(span)) {
          onContentChange();
          return true;
        }
        return false;
      }
      return deleteTodoBox(span);
    }
    return false;
  }

  /* Validate the split at (splitNode, splitOffset) without touching the
   * DOM. Returns { kind: "li"|"block", li|block, tail } or null when this
   * context must stay native (code, table cell, raw HTML/plugin block,
   * unsupported parent such as a span directly inside a blockquote). The
   * tail range is re-anchored after the caller's span edit. */
  function resolveTodoSplitTarget(splitNode, splitOffset) {
    const el = splitNode.nodeType === Node.TEXT_NODE
      ? splitNode.parentElement : splitNode;
    if (!el || !viewerContentEl.contains(el)) return null;
    if (el.closest && el.closest("pre, code, td, th")) return null;
    const li = el.closest ? el.closest("li") : null;
    if (li && viewerContentEl.contains(li)) {
      const tail = document.createRange();
      try {
        tail.setStart(splitNode, splitOffset);
        tail.setEnd(li, li.childNodes.length);
      } catch (_) { return null; }
      const cb = taskCheckboxOf(li);
      if (cb && tail.intersectsNode(cb)) return null;
      return { kind: "li", li: li, tail: tail };
    }
    const block = editableTodoBlock(el);
    if (!block) return null;
    if (block.closest && block.closest(
      "[" + RAW_HTML_ATTR + "],[" + AUTHORED_ATTR + "]" +
      (PLUGIN_CONTAINER_SELECTOR ? "," + PLUGIN_CONTAINER_SELECTOR : ""))) {
      return null;
    }
    const tail = document.createRange();
    try {
      tail.setStart(splitNode, splitOffset);
      tail.setEnd(block, block.childNodes.length);
    } catch (_) { return null; }
    return { kind: "block", block: block, tail: tail };
  }

  /* Split the block using a target already validated by
   * resolveTodoSplitTarget: the new plain block gets the content from the
   * split point to the block end and the caret goes to its start. A list
   * item splits into a sibling <li> through the existing list helper. */
  function splitBlockAtTodoCaret(target) {
    if (!target) return false;
    if (target.kind === "li") {
      const right = splitListItemAtCaret(target.li, target.tail);
      if (!right) return false;
      trimSplitBoundarySpace(target.li, right);
      ensureListMarker(right);
      placeCaretAtBlockStart(right);
      return true;
    }
    const block = target.block;
    let frag;
    try { frag = target.tail.extractContents(); } catch (_) { return false; }
    const tag = (block.tagName === "P" || block.tagName === "DIV")
      ? block.tagName : "P";
    const next = document.createElement(tag);
    next.appendChild(frag);
    block.after(next);
    trimSplitBoundarySpace(block, next);
    ensureEmptyBlockLineBox(block);
    placeCaretAtBlockStart(next);
    return true;
  }

  function splitTodoAtEnter() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return false;
    const range = sel.getRangeAt(0);
    if (!viewerContentEl.contains(range.startContainer) ||
        !viewerContentEl.contains(range.endContainer)) {
      return false;
    }
    if (!range.collapsed) {
      // Only a selection wholly inside one todo mark is ours; anything
      // else keeps the native replace-then-split.
      const sEl = range.startContainer.nodeType === Node.TEXT_NODE
        ? range.startContainer.parentElement : range.startContainer;
      const eEl = range.endContainer.nodeType === Node.TEXT_NODE
        ? range.endContainer.parentElement : range.endContainer;
      const sSpan = sEl && sEl.closest ? sEl.closest(TODO_SPAN_SELECTOR) : null;
      const eSpan = eEl && eEl.closest ? eEl.closest(TODO_SPAN_SELECTOR) : null;
      if (!sSpan || sSpan !== eSpan) return false;
      // Refuse before deleting: a refused context must keep its selection
      // for native Enter. Validation depends only on the span's parent,
      // so checking the span's own index is a safe gate.
      const sp = sSpan.parentNode;
      const spIdx = sp ? Array.prototype.indexOf.call(sp.childNodes, sSpan) : -1;
      if (spIdx < 0 || !resolveTodoSplitTarget(sp, spIdx)) return false;
      range.deleteContents();
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    const rel = todoAtCaret(range);
    if (!rel) return false;
    const span = rel.span;
    const parent = span.parentNode;
    if (!parent) return false;
    const idx = Array.prototype.indexOf.call(parent.childNodes, span);
    let splitOffset = rel.where === "before" || rel.where === "empty"
      ? idx : idx + 1;
    // Validate BEFORE mutating anything: a refused context must leave the
    // span and the selection exactly as they were for native Enter.
    const target = resolveTodoSplitTarget(parent, splitOffset);
    if (!target) return false;
    if (rel.where === "empty") {
      // Drop the mark's own boundary slots with the empty span; otherwise
      // the block still "has text" (ZWSP) and the placeholder-only case
      // would split into two empty paragraphs.
      const prevHost = isPureTodoHost(span.previousSibling)
        ? span.previousSibling : null;
      const nextHost = isPureTodoHost(span.nextSibling)
        ? span.nextSibling : null;
      if (prevHost) prevHost.remove();
      if (nextHost) nextHost.remove();
      parent.removeChild(span);
      if (prevHost) splitOffset -= 1;
      let block = parent.closest
        ? parent.closest("p,div,h1,h2,h3,h4,h5,h6,li") : null;
      if (block === viewerContentEl) block = null;
      if (block && !block.textContent &&
          !block.querySelector("br,img,canvas,svg,iframe,input,li")) {
        // The paragraph held only the unfilled placeholder: drop the span
        // and leave one plain empty paragraph instead of splitting into
        // two.
        placeCaretAtBlockStart(block);
        return true;
      }
    } else if (rel.where === "before" &&
        isPureTodoHost(span.previousSibling)) {
      // Enter in the leading slot splits before the slot so the slot and
      // the mark move together to the new block.
      splitOffset = idx - 1;
    } else if (rel.where === "middle") {
      const tail = document.createRange();
      try {
        tail.setStart(range.startContainer, range.startOffset);
        tail.setEnd(span, span.childNodes.length);
      } catch (_) { return false; }
      let frag;
      try { frag = tail.extractContents(); } catch (_) { return false; }
      // Move the extracted nodes (text, plus any embedded content the
      // user put inside the span) verbatim after the span; keeping only
      // the flattened text would silently drop an image or similar. The
      // split boundary will trim ASCII spaces from both sides.
      if (frag.childNodes.length) span.after(frag);
    }
    // The span edit changed sibling indexes; re-anchor BOTH ends of the
    // validated tail range at the split point before extracting the new
    // block. A live range's end does not move for a node inserted exactly
    // at its offset, so an end still pointing at the old child count would
    // extract nothing when the span was the block's last child.
    try {
      target.tail.setStart(parent, splitOffset);
      if (target.kind === "li") {
        target.tail.setEnd(target.li, target.li.childNodes.length);
      } else {
        target.tail.setEnd(target.block, target.block.childNodes.length);
      }
    } catch (_) { return false; }
    return splitBlockAtTodoCaret(target);
  }

  /* When the user clicks (mousedown) outside an actively-edited plugin
   * block, commit it back to preview mode.  This covers the case where
   * focus stays inside the same contentEditable tree (e.g. clicking a
   * sibling paragraph) and focusout never fires on the <pre>. A press on
   * or next to a horizontal rule is recorded for onContentMouseUp to
   * decide; the mousedown itself is left native so a drag-selection can
   * start (see "horizontal rule caret repair" above). */
  function onContentMouseDown(e) {
    if (!active) return;
    // A press on a task checkbox only toggles it; remember the caret now,
    // before the browser moves it, so onCheckboxChange can put it back.
    // Any other press drops a stale capture.
    if (e.target && e.target.tagName === "INPUT" && e.target.type === "checkbox") {
      saveCheckboxCaret();
    } else {
      savedCheckboxRange = null;
    }
    const editing = viewerContentEl.querySelector("pre.hybrid-plugin-editing");
    // The clipboard fallback moves focus to a hidden textarea, which
    // fires a focusout on the fence. Copying from the block being edited
    // is not "leaving the editor", so the next focusout is suppressed.
    copyButtonPress = !!(editing && e.target && e.target.closest &&
      editing.contains(e.target) && e.target.closest(".code-copy-btn"));
    if (editing) {
      if (editing.contains(e.target)) return;   // click inside the block – let it handle itself
      editing.dispatchEvent(new FocusEvent("focusout", { relatedTarget: e.target, bubbles: true }));
    }
    const hr = hrUnderClick(e);
    if (hr) {
      // Do NOT preventDefault: cancelling the mousedown also cancels the
      // browser's drag-selection, so a rule could never be selected. Note
      // the press instead and decide on mouseup -- the caret is repaired
      // only when the gesture stayed a plain click (onContentMouseUp).
      pendingRuleClick = { hr, x: e.clientX, y: e.clientY, shiftKey: e.shiftKey };
      const press = pendingRuleClick;
      const wrapper = ruleWrapperOf(hr);
      if (wrapper) {
        const rect = wrapper.getBoundingClientRect();
        const side = e.clientX < rect.left + rect.width / 2 ? "before" : "after";
        // Put the press caret on the clicked end after the engine's own
        // mousedown selection. A microtask runs BEFORE that default
        // selection in Chromium and is overwritten, so the press showed
        // the other end; a zero timer runs after it. The guards keep the
        // timer from acting on a later gesture: a drag leaves a selection,
        // and a second press replaces pendingRuleClick.
        const placePress = () => {
          if (!active || !wrapper.isConnected) return;
          if (pendingRuleClick !== press) return;
          const sel = window.getSelection();
          if (sel && !sel.isCollapsed) return;
          setRuleHostCaret(wrapper, side);
        };
        // A plain click is placed after the engine's default selection (a
        // timer); a Shift press seeds the focus endpoint before it, which
        // is what lets the native extension span the line.
        if (e.shiftKey) {
          if (typeof queueMicrotask === "function") queueMicrotask(placePress);
          else Promise.resolve().then(placePress);
        } else {
          setTimeout(placePress, 0);
        }
      }
    } else {
      // Any other press supersedes an earlier rule press. This also clears
      // one whose mouseup landed outside the editor, where the viewer
      // mouseup listener never fired (a mousedown always precedes its own
      // mouseup, so the stale press cannot repair that mouseup).
      pendingRuleClick = null;
      savedEmojiRange = null;
    }
  }

  /* Decide a rule press on mouseup. The native gesture runs untouched; if
   * it became a real selection -- non-collapsed with non-empty text, or
   * Shift held -- the selection stands and nothing is repaired. Otherwise
   * the caret is parked with placeCaretForRule. Pointer movement is not
   * itself a selection: a shaky click on the one-pixel rule travelled a
   * few pixels with nothing selected, and the old movement test skipped
   * the repair, leaving the engine's own caret below the rule. A
   * non-collapsed but EMPTY selection (a double-click on the void rule)
   * counts as a click and is repaired too. */
  function onContentMouseUp(e) {
    if (!active) return;
    // Repair the task-item caret here as well as on selectionchange:
    // WebKit applies a click's selection AFTER the change event, so a
    // selection-time nudge can be overwritten by the engine's own
    // placement (Safari then paints the caret left of the checkbox).
    // mouseup is after the engine finishes, the same repair point the
    // rule press below uses. A checkbox TOGGLE keeps its pre-click caret
    // anyway: restoreCheckboxCaret (change handler) runs later and wins.
    normalizeTaskCaret();
    if (!pendingRuleClick) return;
    const press = pendingRuleClick;
    pendingRuleClick = null;
    const sel = window.getSelection();
    // Whitespace alone is not a selection the user made: a click on the
    // one-pixel rule that drifts a few pixels selects the newlines between
    // blocks, and treating that as a selection left the engine's own
    // caret below the rule. A selection that covers the rule itself IS a
    // selection even when its text is empty (the fill holds no text): the
    // owner selects the whole rule line.
    const range = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
    const ruleSelection = !!(range && sel && !sel.isCollapsed &&
      topLevelRules().some((rule) =>
        range.intersectsNode(rule) || sel.containsNode(rule, true)));
    const selected = sel && !sel.isCollapsed &&
      (sel.toString().replace(/[\s\u200B]/g, "").length > 0 || ruleSelection);
    if (selected || press.shiftKey) return;
    // A drag along the empty rule line has no text to select natively (the
    // engine collapses it). Select the whole line ourselves: that is the
    // owner's "select the whole line", and the highlight follows.
    const moved = Math.abs(e.clientX - press.x) > RULE_DRAG_PX ||
                  Math.abs(e.clientY - press.y) > RULE_DRAG_PX;
    if (moved && isRuleWrapper(press.hr) && e.target && e.target.closest &&
        e.target.closest(RULE_WRAPPER_SELECTOR) === press.hr) {
      const r = document.createRange();
      r.selectNodeContents(press.hr);
      sel.removeAllRanges();
      sel.addRange(r);
      return;
    }
    // Firefox leaves a plain click on the rule as a collapsed caret ON the
    // rule element itself -- the same shape arrow-walking leaves, and the
    // one that paints at the beginning of the rule's line while the
    // button is down. Replacing it moved the visible caret to a
    // neighbouring block ("it moves up when I release"). Keep it: typing,
    // Enter and the delete keys already accept this shape
    // (ruleUnderCaret / openLineAtCaretRule).
    if (!isRuleWrapper(press.hr) && sel && sel.isCollapsed && sel.rangeCount &&
        sel.getRangeAt(0).startContainer === press.hr) {
      return;
    }
    placeCaretForRule(press.hr, press.x, press.y);
  }

  /* Cut with a rule line selected: the engine copies the fill's zero-width
   * spaces and leaves the wrapper a shell, so the rule would save as blank
   * lines and the clipboard would carry nothing recoverable. Cut the rule
   * as one character instead: no clipboard text, the wrappers gone, the
   * caret on the neighbouring line. A selection that also holds text keeps
   * the native cut. */
  function onContentCut(e) {
    if (!active) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    if (sel.toString().replace(/[\s\u200B]/g, "").length > 0) return;
    const range = sel.getRangeAt(0);
    const rules = topLevelRules().filter((rule) =>
      range.intersectsNode(rule) || sel.containsNode(rule, true));
    if (!rules.length) return;
    e.preventDefault();
    if (e.clipboardData) e.clipboardData.setData("text/plain", "");
    const first = rules[0];
    const prevHost = caretHostBeside(first, -1);
    const nextHost = caretHostBeside(first, 1);
    const prevRule = isRuleWrapper(first.previousElementSibling)
      ? first.previousElementSibling : null;
    const nextRule = isRuleWrapper(first.nextElementSibling)
      ? first.nextElementSibling : null;
    rules.forEach((rule) => {
      const wrapper = ruleWrapperOf(rule) || rule;
      if (wrapper && wrapper.parentElement) wrapper.remove();
    });
    viewerContentEl.focus({ preventScroll: true });
    if (prevRule) setRuleHostCaret(prevRule, "after");
    else if (prevHost) caretToEdge(prevHost, true);
    else if (nextRule) setRuleHostCaret(nextRule, "before");
    else if (nextHost) caretToEdge(nextHost, false);
    else {
      const p = document.createElement("p");
      p.setAttribute(CARET_P_ATTR, "1");
      viewerContentEl.appendChild(p);
      caretToStart(p);
    }
    onContentChange();
  }

  /* A top-level rule: the hybrid wrapper (.nb-rule) or a raw <hr> (preview,
   * or a rule the wrapper pass has not reached yet). Only direct children
   * are rules; a rule nested in a quote, list or cell keeps the native
   * editing. */
  function isRuleElement(el) {
    return !!el && el.nodeType === Node.ELEMENT_NODE &&
      (el.tagName === "HR" ||
        (el.matches && el.matches(RULE_WRAPPER_SELECTOR)));
  }

  function isRuleWrapper(el) {
    return !!el && el.nodeType === Node.ELEMENT_NODE &&
      el.matches && el.matches(RULE_WRAPPER_SELECTOR);
  }

  function ruleWrapperOf(el) {
    if (!el) return null;
    if (isRuleWrapper(el)) return el;
    return el.closest ? el.closest(RULE_WRAPPER_SELECTOR) : null;
  }

  /* The rule line holding the collapsed caret: { wrapper, side } or null.
   * The line is the empty inline-block fill; the caret has exactly two
   * positions: before it (`|---`) and after it (`---|`), as the wrapper's
   * own child offsets. The inner <hr> is display:none and owns no caret. */
  function ruleHostAtCaret() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
    const r = sel.getRangeAt(0);
    let node = r.startContainer;
    if (node && node.nodeType === Node.TEXT_NODE) node = node.parentElement;
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return null;
    const wrapper = isRuleWrapper(node)
      ? node : (node.closest ? node.closest(RULE_WRAPPER_SELECTOR) : null);
    if (!wrapper || wrapper.parentElement !== viewerContentEl) return null;
    const fill = Array.prototype.find.call(
      wrapper.children, (c) => c.matches && c.matches(RULE_FILL_SELECTOR));
    if (!fill) return null;
    const end = Array.prototype.find.call(
      wrapper.children, (c) => c.matches && c.matches(RULE_END_SELECTOR));
    const start = Array.prototype.find.call(
      wrapper.children, (c) => c.matches && c.matches(RULE_START_SELECTOR));
    const fillIndex = Array.prototype.indexOf.call(wrapper.childNodes, fill);
    /* `exact` is true only for the two hosts that own a caret box: the
     * zero-width text node at either end. A caret inside the fill, or a
     * bare wrapper offset between the hosts, still reports a side but has
     * no box to paint -- the zero-width space sits at the fill's left edge,
     * and an element offset beside a full-width inline-block resolves to
     * nothing -- so the click and key handlers re-place those. */
    if (node === wrapper) {
      const before = r.startOffset <= fillIndex;
      return { wrapper, side: before ? "before" : "after", exact: false };
    }
    if (start && (node === start || start.contains(node))) {
      return { wrapper, side: "before", exact: true };
    }
    if (end && (node === end || end.contains(node))) {
      return { wrapper, side: "after", exact: true };
    }
    return { wrapper, side: "after", exact: false };
  }

  /* Put the collapsed caret on the rule's line, before or after the fill.
   * The range lives on the wrapper itself, so the line box (the fill) is
   * the caret's line and the native engine paints it on the rule line. */
  function setRuleHostCaret(wrapper, side) {
    if (!wrapper) return false;
    const fill = Array.prototype.find.call(
      wrapper.children, (c) => c.matches && c.matches(RULE_FILL_SELECTOR));
    if (!fill) return false;
    const end = Array.prototype.find.call(
      wrapper.children, (c) => c.matches && c.matches(RULE_END_SELECTOR));
    const start = Array.prototype.find.call(
      wrapper.children, (c) => c.matches && c.matches(RULE_START_SELECTOR));
    const idx = Array.prototype.indexOf.call(wrapper.childNodes, fill);
    const host = side === "after" ? end : start;
    const r = document.createRange();
    if (host && host.firstChild) {
      r.setStart(host.firstChild, 0);
    } else {
      r.setStart(wrapper, side === "after" ? idx + 1 : idx);
    }
    r.collapse(true);
    viewerContentEl.focus({ preventScroll: true });
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    return true;
  }

  /* Wrap one direct-child <hr> in the hybrid-only rule line. Idempotent;
   * returns the wrapper. The inner <hr> is hidden by CSS and stays the
   * serializer/key identity; the fill and the two caret hosts are chrome. */
  function wrapRule(hr) {
    if (!hr || hr.parentElement !== viewerContentEl || hr.tagName !== "HR") return null;
    const existing = hr.closest(RULE_WRAPPER_SELECTOR);
    if (existing) return existing;
    const wrapper = document.createElement("div");
    wrapper.className = RULE_WRAPPER_CLASS;
    wrapper.setAttribute("data-hybrid-rule", "1");
    hr.replaceWith(wrapper);
    wrapper.appendChild(hr);
    const fill = document.createElement("span");
    fill.className = RULE_FILL_CLASS;
    fill.setAttribute("data-hybrid-rule-fill", "1");
    // A zero-width character gives the empty line a selectable text position:
    // a drag along the rule then produces a real (empty-looking) selection
    // instead of collapsing. It is stripped from the key and the save.
    fill.appendChild(document.createTextNode(ZERO_WIDTH_SPACE));
    // The two ends are real text positions: an element offset beside the
    // full-width fill has no caret box, so a caret parked there paints
    // nothing. Both hosts are chrome (removed from the key and the save).
    const start = document.createElement("span");
    start.className = RULE_START_CLASS;
    start.setAttribute("data-hybrid-rule-start", "1");
    start.appendChild(document.createTextNode(ZERO_WIDTH_SPACE));
    wrapper.appendChild(start);
    wrapper.appendChild(fill);
    const end = document.createElement("span");
    end.className = RULE_END_CLASS;
    end.setAttribute("data-hybrid-rule-end", "1");
    end.appendChild(document.createTextNode(ZERO_WIDTH_SPACE));
    wrapper.appendChild(end);
    return wrapper;
  }

  function wrapRules() {
    Array.prototype.slice.call(viewerContentEl.children).forEach((el) => {
      if (el.tagName === "HR") wrapRule(el);
    });
  }

  /* Leave the preview DOM as the renderer produced it. */
  function unwrapRules() {
    Array.prototype.slice.call(viewerContentEl.children).forEach((el) => {
      if (!isRuleWrapper(el)) return;
      const hr = Array.prototype.find.call(
        el.children, (c) => c.tagName === "HR");
      if (hr) el.replaceWith(hr);
      else el.remove();
    });
  }

  function topLevelRules() {
    return Array.prototype.filter.call(viewerContentEl.children, isRuleElement);
  }

  /* Drop HR_SELECTED_CLASS from every top-level rule and forget the
   * selected set, so no highlight survives a collapsed selection or a
   * selection that left the editor. */
  function clearSelectedRules() {
    topLevelRules().forEach((hr) => hr.classList.remove(HR_SELECTED_CLASS));
    selectedRuleSet = null;
  }

  /* A task-list checkbox <input>. */
  function isTaskCheckbox(el) {
    return !!el && el.nodeType === 1 &&
      el.tagName === "INPUT" && el.type === "checkbox";
  }

  /* Keep a collapsed hybrid caret out of a task item's marker column.
   * A click anywhere on or beside the leading checkbox -- and a Home or
   * ArrowLeft that walks to the item's start -- parks the caret BEFORE
   * the checkbox, which is then painted over the box, and the next typed
   * character lands ahead of it ("Y<input> task": an item whose text
   * precedes its own checkbox, which turndown serializes wrong). The
   * item's real text start is just after the checkbox, so nudge the caret
   * there. Two engines express "before the box" differently: Chromium
   * parks the caret at offset 0 of the checkbox's host -- the <li>, or the
   * <p> when the item is loose -- while Firefox anchors the range ON the
   * <input> itself (a valid boundary; the caret has no pixel of its own
   * and is drawn to the box's left). Handle both. */
  function normalizeTaskCaret() {
    if (!active) return;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return;
    const r = sel.getRangeAt(0);
    const host = r.startContainer;
    if (!viewerContentEl.contains(host)) return;
    let cb = null;
    if (isTaskCheckbox(host)) cb = host;
    else if (host.nodeType === 1 && r.startOffset === 0 &&
             isTaskCheckbox(host.firstChild)) cb = host.firstChild;
    if (!cb) return;
    // Land in the box's text host, planting one when the item lost its
    // text (the user deleted the words): without a glyph right of the
    // box the caret paints beside it again. Idempotent; swept on save.
    const after = document.createRange();
    after.setStart(taskCaretHost(cb), 0);
    after.collapse(true);
    sel.removeAllRanges();
    sel.addRange(after);
  }

  /* The nearest h1-h6 ancestor of a node inside the viewer, or null. */
  function headingOf(node) {
    if (!node) return null;
    const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    if (!el || !viewerContentEl.contains(el)) return null;
    return el.closest("h1,h2,h3,h4,h5,h6");
  }

  /* Drop LEVEL_ATTR from every heading. A sweep, not a levelHead write: a
   * snapshot restore re-inserts the attribute on fresh nodes (pushSnapshot
   * stores innerHTML), leaving levelHead pointing at detached ones. */
  function clearLevelBadge() {
    if (viewerContentEl) {
      viewerContentEl.querySelectorAll("[" + LEVEL_ATTR + "]").forEach((el) => {
        el.removeAttribute(LEVEL_ATTR);
      });
    }
    levelHead = null;
  }

  /* Paint LEVEL_ATTR on the heading that holds the caret. style.css reveals
   * that heading's level badge, so the writer can tell h2 from h3 without
   * counting the # it typed. Hybrid only: in read mode the badge is
   * pointer-revealed. The attribute is written only when the target heading
   * changes, because selectionchange fires many times per drag. A selection
   * spanning blocks is not a caret and clears the mark instead. */
  function updateHeadingLevel() {
    if (!active) return;
    const sel = window.getSelection();
    const head = headingOf(sel && sel.anchorNode);
    const target = head && !sel.isCollapsed &&
      headingOf(sel.focusNode) !== head ? null : head;
    if (target === levelHead) return;
    clearLevelBadge();
    if (target) {
      target.setAttribute(LEVEL_ATTR, "");
      levelHead = target;
    }
  }

  /* Paint HR_SELECTED_CLASS on every top-level rule inside the current
   * non-collapsed selection. A rule is selected when the range intersects
   * it OR the selection contains it: intersectsNode alone misses a range
   * that STARTS on the void rule (the anchor sits on the HR itself), so
   * the union is required. classList is touched only when the selected
   * set changed -- selectionchange fires many times per drag and an
   * unconditional toggle would churn the DOM (and the hybrid undo hash).
   *
   * This runs in BOTH preview and hybrid mode: selection and copy are the
   * browser's own in both, and this class only makes the selection
   * visible on a zero-height <hr> (the native highlight is painted under
   * the border-only box). It is editing chrome, never content: the hybrid
   * serializer strips it from the change hash and the turndown clone. */
  function onSelectionChange() {
    // A dictation stream or a composition owns the caret: WebKit locates
    // each revision by the selection and the text before the caret, so
    // even these idempotent normalizations would move the next chunk.
    if (isNonKeyboardInput()) return;
    // A collapsed hybrid caret must never sit before a task checkbox.
    normalizeTaskCaret();
    // Keep the caret's heading level badge on the heading being written.
    updateHeadingLevel();
    const sel = window.getSelection();
    // A selection that covers a rule may be EMPTY: the wrapper's fill is
    // empty, so dragging across the rule line produces no text. It is still
    // a real selection and must mark the line (the whole-line selection the
    // owner asked for).
    const touchesRule = !!(sel && !sel.isCollapsed &&
      topLevelRules().some((rule) => {
        const r = sel.rangeCount ? sel.getRangeAt(0) : null;
        return r && (r.intersectsNode(rule) || sel.containsNode(rule, true));
      }));
    if (!sel || sel.isCollapsed || (!touchesRule && sel.toString().length === 0) ||
        !viewerContentEl.contains(sel.anchorNode) ||
        !viewerContentEl.contains(sel.focusNode)) {
      if (selectedRuleSet) clearSelectedRules();
      return;
    }
    const range = sel.getRangeAt(0);
    const rules = topLevelRules();
    const next = new Set();
    rules.forEach((hr) => {
      if (range.intersectsNode(hr) || sel.containsNode(hr, true)) next.add(hr);
    });
    if (selectedRuleSet && next.size === selectedRuleSet.size &&
        [...next].every((hr) => selectedRuleSet.has(hr))) {
      return;
    }
    rules.forEach((hr) => hr.classList.toggle(HR_SELECTED_CLASS, next.has(hr)));
    selectedRuleSet = next;
  }

  /* Click-to-edit: in hybrid mode, a click on a rendered plugin block
   * (mermaid / wavedrom / katex / graphviz container or error box) or
   * a plain code fence swaps it straight into the editable source fence
   * with a language pill. Blur (or Esc) restores render mode. Clicks
   * inside a block that is already being edited are ignored (the code
   * and the language chip handle their own interaction). */
  function onBlockClick(e) {
    if (!active) return;
    // The todo box is a real one-character inline node: a click on its
    // left half puts the caret before the mark, its right half after the
    // box (start of the todo text). From there Delete / Backspace removes
    // the box, and so the marker.
    const box = e.target.closest
      ? e.target.closest("." + TODO_BOX_CLASS) : null;
    if (box) {
      const span = box.closest ? box.closest(TODO_SPAN_SELECTOR) : null;
      if (span) {
        e.preventDefault();
        e.stopPropagation();
        const rect = box.getBoundingClientRect
          ? box.getBoundingClientRect() : null;
        const before = !rect || !rect.width ||
          e.clientX < rect.left + rect.width / 2;
        if (before) caretBeforeTodo(span, false);
        else caretAfterTodoBox(span);
        viewerContentEl.focus();
        return;
      }
    }
    if (e.target.closest(".hybrid-lang-pill")) return;
    if (e.target.closest("pre.hybrid-plugin-editing")) return;
    const hit = codeBlockAt(e.target);
    if (!hit) return;
    e.preventDefault();
    editPluginSource(hit, { x: e.clientX, y: e.clientY });
  }

  /* --- list indentation (Tab / Shift+Tab) --------------------------- */
  /* Nest the current list item one level deeper (Tab) or shallower
   * (Shift+Tab). Indenting wraps the item in a new nested <ul>/<ol>
   * under the previous sibling; outdenting moves it up to its parent
   * list. Returns true when the caret's block was a list item. */
  function indentListItem(li, outdent) {
    if (!li) return false;
    const list = li.closest("ul,ol");
    if (!list || !viewerContentEl.contains(list)) return false;
    if (outdent) {
      const parentList = list.parentElement.closest("ul,ol");
      const parentLi = list.parentElement.closest("li");
      if (!parentList || !parentLi) return false;   // already top level
      // Move only this item (its own children travel with it). The
      // following siblings stay at their level -- indenting/outdenting
      // one item must not swallow the rest of the list.
      parentList.insertBefore(li, parentLi.nextSibling);
      if (!list.firstElementChild) list.remove();
      onContentChange();
      return true;
    }
    // Indent: nest under the previous sibling item.
    const prev = li.previousElementSibling;
    if (!prev || prev.tagName !== "LI") return false;
    let childList = prev.querySelector(":scope > ul, :scope > ol");
    if (!childList) {
      childList = document.createElement(list.tagName);
      prev.appendChild(childList);
    }
    childList.appendChild(li);
    if (!list.firstElementChild) list.remove();
    onContentChange();
    return true;
  }

  /* Insert an empty `tag` block directly AFTER `refEl` and return it.
   * A plain DOM insert, deliberately NOT document.execCommand: the
   * browser's insertHTML is inconsistent about finding its own output
   * (it can wrap or strip the markup), which produced two blocks for
   * one Shift+Enter and left the document in a state domToMarkdown
   * could not save. Hybrid owns its own undo history instead (see
   * pushHistory), so the insert does not need the native stack. */
  function insertEmptyBlock(refEl, tag) {
    const node = document.createElement(tag);
    refEl.after(node);
    return node;
  }

  /* Variant of insertEmptyBlock for a block the new line must go
   * BEFORE as well as after (used beside a <hr>, whose caret cannot be
   * placed inside it, and for a caret before the note's first block). */
  function insertEmptyBlockAround(refEl, tag, afterSide) {
    const node = document.createElement(tag);
    if (afterSide) refEl.after(node);
    else refEl.before(node);
    return node;
  }

  /* The DOM element holding the caret, or null. The SELECTION is the
   * source of truth: a keydown inside a contentEditable targets the
   * contentEditable root, so e.target tells us nothing about where the
   * caret is. Returns a text node's parent, and may return the root
   * itself, which callers must treat as "no specific block". */
  function caretElement() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    let node = sel.getRangeAt(0).startContainer;
    if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
    if (node && node.nodeType === Node.ELEMENT_NODE &&
        viewerContentEl.contains(node)) {
      return node;
    }
    return null;
  }

  /* Put the caret at the start or end of `el`'s editable content. An
   * empty block gets a <br> line box first (see caretToStart), so the
   * caret has a line to sit on in every browser; that <br> is marked and
   * stripped on save (see domToMarkdown). */
  function caretToEdge(el, atEnd) {
    if (!el) return;
    if (!el.textContent && !el.querySelector("img,br,canvas,svg,iframe")) {
      const br = document.createElement("br");
      br.setAttribute(CARET_BR_ATTR, "1");
      el.appendChild(br);
    }
    const sel = window.getSelection();
    const r = document.createRange();
    r.selectNodeContents(el);
    r.collapse(!atEnd);   // Range.collapse(toStart): true = start
    sel.removeAllRanges();
    sel.addRange(r);
  }

  /* Replace the current selection with `range`. Used by structural
   * deletions that must place the caret themselves. */
  function setSelectionToRange(range) {
    if (!range) return;
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }

  /* --- horizontal rule editing -------------------------------------- */
  /* An <hr> is a void block: no engine can place a text caret inside it,
   * so a click on the rule -- or in the empty band around it -- either
   * paints no caret at all or parks one on an unrelated offset, and the
   * native edits then corrupt the neighbouring block (plain Enter wraps
   * the surrounding blocks in a stray <p>, typed text lands inside that
   * wrapper). The rule is treated as an ordinary character for editing:
   *
   *   - clicking it moves the caret to the neighbour edge on the clicked
   *     side and saves nothing: the end of the block above for the upper
   *     side (a root caret there paints on the line below), a root offset
   *     after the rule for the lower side. When the block above cannot
   *     hold a caret (a fence, a rendered diagram, a table), a marked
   *     caret line is opened above the rule instead; it is dropped on
   *     save while empty, exactly like the line typing/Enter opens at the
   *     edge.
   *   - Delete removes the rule when the caret sits immediately to its
   *     LEFT, Backspace when it sits immediately to its RIGHT -- the
   *     standard character model (Delete deletes forward, Backspace
   *     backward). The other key/side combinations are ordinary text
   *     edits.
   *   - the first text keystroke or plain Enter at the edge opens a
   *     fresh line on the caret's side before editing, so the
   *     neighbouring block is never mangled (see openLineAtCaretRule).
   *
   * The caret can still sit ON the rule element itself: the selection
   * API accepts (HR, 0) and Firefox produces it when caret-walking. */

  /* The top-level <hr> a mousedown belongs to, or null. A rule nested
   * inside a blockquote or list item is NOT claimed: the caret repair
   * and the delete/open-line handlers all resolve top-level siblings of
   * the editor root, so a nested rule has no valid root offset. Such a
   * rule keeps the browser's native editing. */
  function hrUnderClick(e) {
    const target = e.target;
    const wrapper = target && target.closest
      ? target.closest(RULE_WRAPPER_SELECTOR) : null;
    if (wrapper && wrapper.parentElement === viewerContentEl) return wrapper;
    if (target && target.tagName === "HR" &&
        viewerContentEl.contains(target) &&
        target.parentElement === viewerContentEl) return target;
    if (target !== viewerContentEl) return null;
    // Click on the editor surface (not inside a block). Claim it when a
    // top-level rule is the nearest caret target: the click sits in the
    // empty band between the blocks around a rule -- which for a trailing
    // rule extends to the end of the note.
    for (let i = 0; i < viewerContentEl.children.length; i += 1) {
      const el = viewerContentEl.children[i];
      if (el.tagName !== "HR") continue;
      const prev = el.previousElementSibling;
      const next = el.nextElementSibling;
      const bandTop = prev ? prev.getBoundingClientRect().bottom : -Infinity;
      const bandBottom = next ? next.getBoundingClientRect().top : Infinity;
      if (e.clientY >= bandTop && e.clientY <= bandBottom) return el;
    }
    return null;
  }

  /* The nearest top-level sibling of `hr` that can hold a text caret,
   * skipping further rules. dir is +1 (after) or -1 (before). */
  function adjacentHost(hr, dir) {
    let node = dir > 0 ? hr.nextElementSibling : hr.previousElementSibling;
    while (node) {
      if (!isRuleElement(node)) return node;
      node = dir > 0 ? node.nextElementSibling : node.previousElementSibling;
    }
    return null;
  }

  /* Put the caret where a click on/near `hr` meant to land, WITHOUT
   * saving anything. The clicked side decides: above the line parks the
   * caret at the END of the block above (a root-level caret BEFORE a void
   * rule has no line box -- Chromium paints it on the NEXT block's first
   * line, which made a click on the rule look like it went below); below
   * the line keeps a root caret after the rule. The line is one pixel
   * tall, so the gap below it down to its midpoint still counts as "on
   * the rule": a small miss under the line must not flip the click to the
   * other side. From either edge the first keystroke or Enter opens a
   * fresh line on that side (see openLineAtCaretRule) and the delete keys
   * treat the rule as a character (see ruleForDeleteKey).
   *
   * A neighbour that cannot hold a text caret (a rendered diagram or
   * plugin, a code fence, a table) has no edge above to land on: the root
   * caret falls back to painting on the next block, below the rule. Give
   * the rule a real caret line above it instead -- the same marked,
   * save-dropped line typing/Enter opens at the edge. */
  function placeCaretForRule(ruleEl, clientX, clientY) {
    const wrapper = ruleWrapperOf(ruleEl);
    if (wrapper) {
      const rect = wrapper.getBoundingClientRect();
      const side = clientX < rect.left + rect.width / 2 ? "before" : "after";
      // The fill gives the native press a real line box. Keep the caret the
      // engine already placed when it is on the clicked end: moving it from
      // the press position to the release position is the visible jump the
      // owner reported. Only an exact wrapper caret paints on that end; a
      // caret inside the fill still reads "after" but sits at the line's
      // left edge, so it is re-placed.
      const current = ruleHostAtCaret();
      if (current && current.wrapper === wrapper && current.side === side && current.exact) return;
      setRuleHostCaret(wrapper, side);
      return;
    }
    const rect = ruleEl.getBoundingClientRect();
    const next = adjacentHost(ruleEl, 1);
    const nextTop = next
      ? Math.max(rect.bottom, next.getBoundingClientRect().top) : rect.bottom;
    const below = clientY >= (rect.bottom + nextTop) / 2;
    viewerContentEl.focus();
    if (!below) {
      const above = edgeCaretHost(adjacentHost(ruleEl, -1), true);
      if (above) {
        caretToEdge(above, true);
        return;
      }
      const line = insertEmptyBlockAround(ruleEl, "p", false);
      line.setAttribute(CARET_P_ATTR, "1");
      caretToStart(line);
      return;
    }
    strandCaretAtRule(ruleEl, below);
  }

  /* Park the caret at a ROOT-level offset directly beside `hr`, on the
   * requested side. This is the shape keyboard navigation (ArrowDown /
   * ArrowUp over a rule) already leaves behind, and every rule handler
   * (Enter, the delete keys, a printable character) claims it. If the
   * rule is NOT a direct child of the editor (a nested rule inside a
   * blockquote or list item, which marked can render), there is no root
   * offset to use: fall back to a caret immediately before/after the
   * rule element itself. */
  function strandCaretAtRule(hr, after) {
    const r = document.createRange();
    let i = 0;
    for (; i < viewerContentEl.childNodes.length; i += 1) {
      if (viewerContentEl.childNodes[i] === hr) break;
    }
    if (i >= viewerContentEl.childNodes.length) {
      // Not a direct child: no valid root offset exists.
      if (after) r.setStartAfter(hr); else r.setStartBefore(hr);
    } else {
      r.setStart(viewerContentEl, after ? i + 1 : i);
    }
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }

  /* Structural containers a caret can be nested inside. A caret inside
   * one of these is editing that structure, not sitting at the rule's
   * edge, even when the text before it is empty (a range from a table's
   * start to a caret in its first cell contains no text, which would
   * otherwise read as "at the very start"). */
  const NESTED_STRUCTURE_TAGS = [
    "TABLE", "THEAD", "TBODY", "TFOOT", "TR", "TD", "TH",
    "UL", "OL", "LI", "BLOCKQUOTE",
  ];

  /* True when a range carries content: text, or a void/embedded node (an
   * image, a rule, a checkbox, a line box). The element branch is what
   * makes an edge test independent of textContent: a leading image makes
   * the caret NOT at the block start even though the text before it is
   * empty. An empty inline wrapper at a boundary is not content: a caret
   * at (span, 0) is still the start of the block. */
  function rangeHasContent(range) {
    if (!range || range.collapsed) return false;
    // Formatting whitespace and the zero-width caret host are not content.
    if (range.toString().replace(/[\s\u200B]/g, "") !== "") return true;
    const frag = range.cloneContents();
    return !!frag.querySelector(EMBEDDED_CONTENT_SELECTOR + ",br");
  }

  /* True when the collapsed caret sits directly in `top` -- not nested
   * inside a table cell, list item or blockquote. A caret at an element
   * boundary ((span, 0)) is as direct as one in a text node, so resolve
   * from the containing element too. An inline chain (a fence's <code>
   * inside its <pre>) still counts, since that is the block's own text. */
  function caretDirectlyInTop(top, range) {
    if (!top) return false;
    if (range.startContainer === top) return true;
    let el;
    if (range.startContainer.nodeType === Node.TEXT_NODE) {
      el = range.startContainer.parentElement;
    } else if (range.startContainer.nodeType === Node.ELEMENT_NODE) {
      el = range.startContainer;
    } else {
      return false;
    }
    while (el && el !== top) {
      if (NESTED_STRUCTURE_TAGS.indexOf(el.tagName) !== -1) return false;
      el = el.parentElement;
    }
    return el === top;
  }

  /* The top-level block (direct child of #viewer-content) an element
   * belongs to, or null when it resolves to the editor root itself. */
  function topLevelBlock(el) {
    let top = el;
    while (top && top !== viewerContentEl &&
           top.parentElement !== viewerContentEl) {
      top = top.parentElement;
    }
    return (top && top !== viewerContentEl) ? top : null;
  }

  /* True when nothing (text or an element) lies between `top`'s start and
   * the caret. */
  function caretAtBlockStart(top, range) {
    const before = document.createRange();
    before.selectNodeContents(top);
    before.setEnd(range.startContainer, range.startOffset);
    return !rangeHasContent(before);
  }

  /* True when nothing (text or an element) lies between the caret and
   * `blockEl`'s end. */
  function caretAtBlockEnd(blockEl, range) {
    const after = document.createRange();
    after.setStart(range.startContainer, range.startOffset);
    after.setEnd(blockEl, blockEl.childNodes.length);
    return !rangeHasContent(after);
  }

  /* The top-level <hr> a ROOT-level caret sits beside, with the side the
   * caret is on: { hr, after } or null. Keyboard navigation (ArrowDown
   * from the block above a rule) and the very end of a note that ends
   * with a rule leave the caret here, where the browser's native Enter
   * wraps the neighbouring blocks in a <p>. Only a COLLAPSED caret is
   * reported: a selection that merely starts at a root offset near a
   * rule is a real selection the user is acting on, and claiming it
   * would open a stray line or delete the rule under their selection. */
  function strandedRuleAtRoot() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
    const r = sel.getRangeAt(0);
    if (r.startContainer !== viewerContentEl) return null;
    const nodes = viewerContentEl.childNodes;
    let before = null;
    for (let i = r.startOffset - 1; i >= 0; i -= 1) {
      if (nodes[i].nodeType === Node.ELEMENT_NODE) { before = nodes[i]; break; }
    }
    let after = null;
    for (let i = r.startOffset; i < nodes.length; i += 1) {
      if (nodes[i].nodeType === Node.ELEMENT_NODE) { after = nodes[i]; break; }
    }
    if (isRuleElement(after)) return { hr: ruleWrapperOf(after) || after, after: false };
    if (isRuleElement(before)) return { hr: ruleWrapperOf(before) || before, after: true };
    return null;
  }

  /* The <hr> the caret is sitting ON, or null. Chromium cannot place a
   * text caret inside a void element, but the selection API happily
   * accepts (HR, 0) -- Firefox actually produces it when walking over a
   * rule -- and from there the browser's native Enter inserts a stray
   * root <br> that survives the save as junk text, while Backspace /
   * Delete fall through to whichever neighbour the engine picks. */
  function ruleUnderCaret() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
    const node = sel.getRangeAt(0).startContainer;
    if (node.nodeType !== Node.ELEMENT_NODE || node.tagName !== "HR") return null;
    if (node.parentElement !== viewerContentEl) return null;
    return node;
  }

  /* The rule a delete key press removes, per the standard character
   * model: Delete removes what is to the caret's RIGHT, Backspace what
   * is to its LEFT. So the rule is claimed only when the caret sits
   * immediately BEFORE it (Delete) or immediately AFTER it (Backspace).
   * A caret parked ON the rule element itself (Firefox caret-walking)
   * has no side; it is normalised to "after" for Backspace and "before"
   * for Delete, so both engines and both keys agree that the rule is
   * deletable from that parking spot. A ROOT-level caret beside the rule
   * resolves by the same rule. Returns { hr, after } or null. */
  function ruleForDeleteKey(key) {
    const onRule = ruleUnderCaret();
    if (onRule) return { hr: onRule, after: key === "Backspace" };
    const stranded = strandedRuleAtRoot();
    if (stranded) {
      if (key === "Backspace" && stranded.after) return { hr: stranded.hr, after: true };
      if (key === "Delete" && !stranded.after) return { hr: stranded.hr, after: false };
      return null;
    }
    const at = caretTopBlock();
    if (!at) return null;
    const { top, range } = at;
    const prev = top.previousElementSibling;
    const next = top.nextElementSibling;
    if (key === "Backspace" && isRuleElement(prev) &&
        caretDirectlyInTop(top, range) && caretAtBlockStart(top, range)) {
      // Walk onto the rule's own end first; the next press on the line
      // removes it. Deleting from the edge read as jumping over the rule.
      return { hr: ruleWrapperOf(prev) || prev, after: true, park: true };
    }
    if (key === "Delete" && isRuleElement(next) &&
        caretDirectlyInTop(top, range) && caretAtBlockEnd(top, range)) {
      return { hr: ruleWrapperOf(next) || next, after: false, park: true };
    }
    return null;
  }

  /* Remove a rule: the <hr> alone. The caret moves to the edge of the
   * nearest block on the side it came from, so the next edit continues
   * there. No placeholder is created or deleted -- clicking a rule never
   * inserted one, and a blank line the user made with Shift+Enter is
   * real content that must survive. */
  function removeRuleLine(hr) {
    const ruleEl = ruleWrapperOf(hr) || hr;
    if (!ruleEl || !ruleEl.parentElement) return;
    const prev = adjacentHost(ruleEl, -1);
    const next = adjacentHost(ruleEl, 1);
    ruleEl.remove();
    onContentChange();
    viewerContentEl.focus();
    if (prev) {
      caretToEdge(prev, true);
      return;
    }
    if (next) {
      caretToEdge(next, false);
      return;
    }
    // The rule was the only block left: open a real empty line.
    const p = document.createElement("p");
    p.setAttribute("data-hybrid-caret", "1");
    viewerContentEl.appendChild(p);
    caretToStart(p);
  }

  /* A top-level block the caret cannot enter: a rendered plugin
   * container, or a raw code fence that is not in its click-to-edit
   * state. The delete keys treat these as one character at the block
   * edge, like a rule; the serializer drops the fence source when the
   * container is removed. */
  function isAtomicBlockElement(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (el.getAttribute(ATOMIC_BLOCK_MARKER) === "1") return true;
    if (PLUGIN_CONTAINER_SELECTOR && el.matches(PLUGIN_CONTAINER_SELECTOR)) {
      return true;
    }
    return el.tagName === "PRE" &&
      el.getAttribute("contenteditable") !== "true";
  }

  /* A root-level caret can live in one of the whitespace text nodes marked
   * parks between top-level blocks, not only as a root offset. When it
   * sits at that node's edge, the adjacent element is the block beside
   * the caret; report it when it is atomic. */
  function atomicBlockAtRootText(node, offset, key) {
    if (!node || node.nodeType !== Node.TEXT_NODE ||
        node.parentNode !== viewerContentEl) return null;
    if (/\S/.test(node.nodeValue)) return null;
    if (key === "Backspace" && offset !== 0) return null;
    if (key === "Delete" && offset !== node.nodeValue.length) return null;
    const nodes = viewerContentEl.childNodes;
    const idx = Array.prototype.indexOf.call(nodes, node);
    if (idx < 0) return null;
    let before = null;
    for (let i = idx - 1; i >= 0; i -= 1) {
      if (nodes[i].nodeType === Node.ELEMENT_NODE) { before = nodes[i]; break; }
    }
    let after = null;
    for (let i = idx + 1; i < nodes.length; i += 1) {
      if (nodes[i].nodeType === Node.ELEMENT_NODE) { after = nodes[i]; break; }
    }
    if (key === "Backspace" && before && isAtomicBlockElement(before)) {
      return before;
    }
    if (key === "Delete" && after && isAtomicBlockElement(after)) {
      return after;
    }
    return null;
  }

  /* The atomic block a delete key removes, or null. Delete removes the
   * block to the caret's RIGHT, Backspace the one to its LEFT -- but only
   * from the very edge of the neighbouring top-level block, and only for
   * a collapsed caret directly in that block (a nested list/table caret
   * keeps its own editing). A ROOT-level caret parked beside an atomic
   * block, the shape keyboard navigation leaves, resolves the same way. */
  function atomicBlockForDeleteKey(key) {
    // A fence being edited owns its own delete keys; only the emptied-
    // fence path (removeEmptyCodeBlock) may claim them there. Without
    // this, Backspace at the start of the fence body removed the plugin
    // block just before it.
    if (codeEditorAtSelection()) return null;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
    const root = sel.getRangeAt(0);
    if (root.startContainer.nodeType === Node.TEXT_NODE) {
      const inText = atomicBlockAtRootText(
        root.startContainer, root.startOffset, key);
      if (inText) return inText;
    }
    if (root.startContainer === viewerContentEl) {
      const nodes = viewerContentEl.childNodes;
      let before = null;
      for (let i = root.startOffset - 1; i >= 0; i -= 1) {
        if (nodes[i].nodeType === Node.ELEMENT_NODE) { before = nodes[i]; break; }
      }
      let after = null;
      for (let i = root.startOffset; i < nodes.length; i += 1) {
        if (nodes[i].nodeType === Node.ELEMENT_NODE) { after = nodes[i]; break; }
      }
      if (key === "Backspace" && before && isAtomicBlockElement(before)) {
        return before;
      }
      if (key === "Delete" && after && isAtomicBlockElement(after)) {
        return after;
      }
      return null;
    }
    const at = caretTopBlock();
    if (!at) return null;
    const { top, range } = at;
    const prev = top.previousElementSibling;
    const next = top.nextElementSibling;
    if (key === "Backspace" && prev && isAtomicBlockElement(prev) &&
        caretDirectlyInTop(top, range) && caretAtBlockStart(top, range)) {
      return prev;
    }
    if (key === "Delete" && next && isAtomicBlockElement(next) &&
        caretDirectlyInTop(top, range) && caretAtBlockEnd(top, range)) {
      return next;
    }
    return null;
  }

  /* Remove an atomic block deliberately and move the caret to the edge
   * of the nearest usable block on the side the caret came from. The
   * container is detached, never left for the serializer: a rendered
   * plugin's fence source would otherwise vanish only on the next save
   * while the diagram stayed visible. */
  function removeAtomicBlock(block, key) {
    if (!block || !block.parentElement) return;
    const back = key === "Backspace";
    const prevHost = caretHostBeside(block, -1);
    const nextHost = caretHostBeside(block, 1);
    const host = back ? (prevHost || nextHost) : (nextHost || prevHost);
    const atEnd = back ? !!prevHost : !nextHost;
    const parent = block.parentNode;
    const anchor = block.nextSibling;
    block.remove();
    let target = host;
    if (!target) {
      // No sibling block: leave a marked empty line where it stood (the
      // same repair removeRuleLine uses), dropped on save while empty.
      target = document.createElement("p");
      target.setAttribute("data-hybrid-caret", "1");
      parent.insertBefore(target, anchor);
    }
    viewerContentEl.focus();
    caretToEdge(target, atEnd);
    onContentChange();
  }

  /* --- removing a block marker at the content start (T) ----------------
   * Backspace at the first content position of a formatted block deletes
   * that block's own marker (`#`, bullet, number, `>`, checkbox) and keeps
   * the text. Forward Delete is claimed only on an EMPTY block: on a block
   * with content it must stay a forward character delete. One press peels
   * one layer, innermost first, and never touches a neighbouring block.
   *
   * These helpers run before the task-merge / rule / atomic delete claims,
   * so the marker wins at T; the guards here keep them out of a table, a
   * fence, an atomic block, a top-level heading's rule edge, and any
   * selection that is not a collapsed caret. */

  /* Like rangeHasContent, but an empty block's editing artifacts do not
   * count: the zero-width list placeholder and a <br> line box. A <br>
   * that follows real text is a hard break, but the text check below has
   * already returned true for that case, so any <br> left here is the
   * browser's empty-line marker (marked or unmarked). */
  function rangeHasBlockContent(range) {
    if (!range || range.collapsed) return false;
    if (range.toString().replace(/[\s\u200B]/g, "") !== "") return true;
    const frag = range.cloneContents();
    frag.querySelectorAll("[" + CARET_BR_ATTR + "]").forEach((br) => br.remove());
    return !!frag.querySelector(EMBEDDED_CONTENT_SELECTOR);
  }

  /* True when nothing but marker artifacts precedes the caret inside
   * `el`. Unlike caretAtBlockStart this ignores the marked caret <br>, so
   * an empty heading with its line box still counts as at the start. */
  function caretAtOwnBlockStart(el, range) {
    const before = document.createRange();
    try {
      before.selectNodeContents(el);
      before.setEnd(range.startContainer, range.startOffset);
    } catch (_) {
      return false;
    }
    return !rangeHasBlockContent(before);
  }

  /* True when the block has no text and no embedded content after the
   * caret. Used for the Delete-on-empty row of the key matrix. */
  function emptyAfterCaret(el, range) {
    const after = document.createRange();
    try {
      after.selectNodeContents(el);
      after.setStart(range.startContainer, range.startOffset);
    } catch (_) {
      return false;
    }
    return !rangeHasBlockContent(after);
  }

  /* True when the item's OWN content (not a nested list, not the
   * checkbox, not the zero-width caret host) is empty after the caret. */
  function listItemEmptyAfterCaret(li, range) {
    const end = listItemOwnContentEndRange(li);
    const after = document.createRange();
    try {
      after.setStart(range.startContainer, range.startOffset);
      after.setEnd(end.startContainer, end.endOffset);
    } catch (_) {
      return false;
    }
    return !rangeHasBlockContent(after);
  }

  /* The block whose marker a delete key removes, or null. Only a
   * collapsed caret at the caret's own T qualifies. */
  function blockMarkerStripTarget(key) {
    if (!active) return null;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    let node = range.startContainer;
    if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
    if (!node || !viewerContentEl.contains(node)) return null;
    if (insideProtectedBlock(node)) return null;
    if (node.closest && (
      node.closest("[" + ATOMIC_BLOCK_MARKER + "]") ||
      (PLUGIN_CONTAINER_SELECTOR && node.closest(PLUGIN_CONTAINER_SELECTOR)))) {
      return null;
    }
    // Walk outward and take the FIRST marker ancestor, so the innermost
    // marker peels first: a heading or quote inside a list item wins over
    // the item's bullet, and a list item inside a quote wins over the
    // quote. This keeps `- # Head` from becoming <p><h1>…</h1></p>.
    for (let el = node; el && el !== viewerContentEl; el = el.parentElement) {
      if (HEADING_TAG_RE.test(el.tagName)) {
        if (!caretAtOwnBlockStart(el, range)) return null;
        if (key === "Delete" && !emptyAfterCaret(el, range)) return null;
        // Keep the rule's own delete claim at a TOP-LEVEL heading edge.
        // A heading inside a quote or list is not a rule edge.
        if (el.parentElement === viewerContentEl) {
          const neighbour = key === "Backspace"
            ? el.previousElementSibling : el.nextElementSibling;
          if (neighbour && neighbour.tagName === "HR") return null;
        }
        return { kind: "heading", node: el };
      }
      if (el.tagName === "BLOCKQUOTE") {
        let line = node === el ? el : node;
        while (line !== el && line && line.parentElement !== el) {
          line = line.parentElement;
        }
        if (!line) return null;
        // An empty quote line renders no direct child block, only the
        // caret line box. The quote itself is the marker to remove.
        if (line === el) {
          if (!caretAtOwnBlockStart(el, range) ||
              !emptyAfterCaret(el, range)) return null;
          return { kind: "quoteEmpty", node: el };
        }
        if (line.parentElement !== el || line.tagName !== "P") return null;
        if (!caretAtOwnBlockStart(line, range)) return null;
        if (key === "Delete" && !emptyAfterCaret(line, range)) return null;
        return { kind: "quote", node: line, quote: el };
      }
      if (el.tagName === "LI") {
        if (!caretAtListItemStart(el, range)) return null;
        // S (before the checkbox) is a different position, not T.
        if (taskCheckboxOf(el) && range.startContainer === el &&
            range.startOffset === 0) return null;
        const empty = listItemEmptyAfterCaret(el, range);
        if (key === "Delete" && !empty) return null;
        // A category row is a merge barrier: Backspace at the start of the
        // following sibling (or of a nested item under it) and Delete at
        // the end of the row before it are claimed as no-ops instead of
        // lifting the item out of the list.
        const parentLi = el.parentElement && el.parentElement.parentElement &&
          el.parentElement.parentElement.tagName === "LI"
          ? el.parentElement.parentElement : null;
        if (key === "Backspace" &&
            ((el.previousElementSibling && isCategoryRow(el.previousElementSibling)) ||
             (parentLi && isCategoryRow(parentLi)))) {
          return { kind: "categoryBoundary", node: el };
        }
        if (key === "Delete" && el.nextElementSibling &&
            isCategoryRow(el.nextElementSibling)) {
          return { kind: "categoryBoundary", node: el };
        }
        return { kind: "list", node: el };
      }
    }
    return null;
  }

  /* The blank line the caret sits in, or null. A blank line is a
   * top-level paragraph with no content: only editing artifacts (the
   * caret line box, whitespace) are left. A formatted empty line (a
   * heading, bullet, quote line, task item) is claimed earlier by the
   * marker strip or the empty-item rule, so only a plain paragraph
   * reaches here. */
  function blankLineAtCaret() {
    if (!active) return null;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    let node = range.startContainer;
    if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
    if (!node || !viewerContentEl.contains(node)) return null;
    if (insideProtectedBlock(node)) return null;
    const p = node.closest ? node.closest("p") : null;
    if (!p || p.parentElement !== viewerContentEl) return null;
    return blockHasNoContent(p) ? p : null;
  }

  /* A delete key on a blank line removes that line and puts the caret
   * back on the nearest line above (or the next line when the blank line
   * is the first block). The blank line is the whole unit: the key never
   * claims a neighbour, so a rule, fence, table, or heading beside it is
   * left untouched. Without this the engine keeps the blank line and
   * pulls the block below into it (a heading loses its marker, a rule is
   * deleted) and the rule/atomic claims remove the block above.
   * Returns true when the key was claimed. */
  function removeBlankLineAtCaret(p) {
    if (!p || !p.parentElement) return false;
    const dropAndCaret = (target, toEnd, ruleSide) => {
      if (ruleSide && !setRuleHostCaret(target, ruleSide)) return false;
      p.remove();
      viewerContentEl.focus({ preventScroll: true });
      if (!ruleSide) caretToEdge(target, toEnd);
      onContentChange();
      return true;
    };
    // The rule is the line above: park on its own end. caretHostBeside
    // skips the rule because it cannot take a plain edge caret, so the
    // blank line would jump over it to the paragraph above.
    if (isRuleWrapper(p.previousElementSibling)) {
      return dropAndCaret(p.previousElementSibling, true, "after");
    }
    const prevHost = caretHostBeside(p, -1);
    if (prevHost) return dropAndCaret(prevHost, true, null);
    // A leading blank line: the rule below is the nearest line.
    if (isRuleWrapper(p.nextElementSibling)) {
      return dropAndCaret(p.nextElementSibling, false, "before");
    }
    const nextHost = caretHostBeside(p, 1);
    if (!nextHost) return false;
    return dropAndCaret(nextHost, false, null);
  }

  /* Remove a task checkbox and its class before the item leaves the list,
   * so the marker never reaches the paragraph. */
  function stripTaskItemMarker(li) {
    const cb = taskCheckboxOf(li);
    if (!cb) return;
    cb.remove();
    li.classList.remove("task-list-item");
  }

  /* Drop the zero-width caret host and a lone unmarked <br> from a
   * paragraph a lift produced. Both are editing artifacts, and an empty
   * result must get the marked line box from caretToStart rather than
   * look non-empty or already boxed. */
  function stripCaretPlaceholders(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach((node) => {
      node.nodeValue = node.nodeValue.replace(/\u200B/g, "");
      if (node.nodeValue === "") node.remove();
    });
    if (root.textContent.replace(/\u200B/g, "").trim() === "" &&
        !root.querySelector(EMBEDDED_CONTENT_SELECTOR)) {
      root.querySelectorAll("br").forEach((br) => br.remove());
    }
  }

  /* Take a list item out of its list as one paragraph built from its own
   * inline content. Every remaining child (extra paragraphs, nested lists,
   * bare text, inline elements) follows it in document order, then the
   * rest of the list. Unlike listItemToParagraph this never folds a block
   * child into the new paragraph, so a loose item cannot become
   * <p><p>…</p></p>, and it never discards a child. */
  function stripListItemToParagraph(li) {
    if (!li) return null;
    if (isCategoryRow(li)) return null;
    const list = li.closest("ul,ol");
    if (!list) return null;
    const itemIndex = Array.prototype.indexOf.call(list.children, li);
    const host = listItemPrimaryHost(li);
    const p = document.createElement("p");
    listItemPrimaryNodes(li).forEach((node) => p.appendChild(node));
    // Everything the primary pick did not take must be hoisted, in
    // document order: a lazy-continuation text node, an inline <code>, a
    // comment, or a block tag outside LIST_BLOCK_TAGS would otherwise be
    // lost when the <li> is removed. Skip only the now-empty primary host
    // and formatting whitespace.
    const leftovers = Array.from(li.childNodes).filter((node) => {
      if (node === host) return false;
      if (node.nodeType === Node.TEXT_NODE &&
          !node.nodeValue.replace(/\u200B/g, "").trim()) return false;
      return true;
    });
    // The items after the caret's item move to a second list. A nested
    // item's paragraph is lifted out of the whole list (Markdown cannot put
    // a paragraph inside an item beside its nested list; it serialized as
    // whitespace-only lines), and its trailing siblings stay in the parent
    // item, so no split happens there.
    const parentLi = list.parentElement && list.parentElement.tagName === "LI"
      ? list.parentElement : null;
    // A task item under a task item joins the parent's text (§5.2: the
    // task-item merge runs first), so it stays inside the parent item; any
    // other nested item is lifted out of the whole list.
    const joinsParentTask = !!(parentLi && taskCheckboxOf(parentLi));
    const outer = joinsParentTask ? list : outerListOf(list);
    const lifting = outer !== list;
    if (lifting && li.nextElementSibling) return null;
    let after = null;
    if (!lifting && list.lastElementChild !== li) {
      after = document.createElement(list.tagName);
      let cur = li.nextElementSibling;
      while (cur) { const nx = cur.nextElementSibling; after.appendChild(cur); cur = nx; }
    }
    if (lifting) outer.after(p);
    else list.after(p);
    let tail = p;
    leftovers.forEach((node) => { tail.after(node); tail = node; });
    stripLiftGap(list, li);
    li.remove();
    if (after) {
      // An ordered list restarts at 1 after the split. Give the trailing
      // half the ordinal its first item displayed before the lift.
      if (list.tagName === "OL") {
        const base = Number(list.getAttribute("start")) || 1;
        const ordinal = base + itemIndex + 1;
        if (ordinal > 1) after.setAttribute("start", String(ordinal));
      }
      tail.after(after);
    }
    if (!list.firstElementChild) list.remove();
    return p;
  }

  /* Take a list item out of its list as a plain paragraph, keeping every
   * leftover child and the remaining list items. Check the preconditions
   * before touching the DOM, so a failed lift cannot remove the checkbox
   * and then fall through to a native delete. */
  function stripListItemMarker(li) {
    if (!li || !li.parentElement || !li.closest("ul,ol")) return null;
    stripTaskItemMarker(li);
    return stripListItemToParagraph(li);
  }

  /* Lift one direct child out of the nearest blockquote, splitting the
   * quote around it. A quoted line thus loses only its own marker; the
   * lines above and below stay quoted. */
  function liftQuoteLine(line, bq) {
    if (!line || !bq || line.parentElement !== bq) return null;
    const parent = bq.parentNode;
    if (!parent) return null;
    const before = document.createDocumentFragment();
    const after = document.createDocumentFragment();
    let tail = false;
    Array.from(bq.childNodes).forEach((child) => {
      if (child === line) { tail = true; return; }
      (tail ? after : before).appendChild(child);
    });
    const hasContent = (frag) => Array.from(frag.childNodes).some((node) =>
      node.nodeType === Node.ELEMENT_NODE ||
      (node.nodeType === Node.TEXT_NODE && /\S/.test(node.nodeValue)));
    const beforeHasContent = hasContent(before);
    const afterHasContent = hasContent(after);
    parent.insertBefore(line, bq);
    if (beforeHasContent) {
      const head = bq.cloneNode(false);
      head.appendChild(before);
      parent.insertBefore(head, line);
    }
    if (afterHasContent) {
      const rest = bq.cloneNode(false);
      rest.appendChild(after);
      parent.insertBefore(rest, line.nextSibling);
    }
    bq.remove();
    return line;
  }

  /* Put the caret at the block's first content position for a lift. An
   * element boundary has no line box in some engines, so when the leading
   * run is a text node (possibly inside an inline wrapper) the caret goes
   * inside it; a leading void (image, marked <br>) keeps the boundary.
   * An empty block gets the marked line box from caretToStart. */
  function caretToFirstContent(el) {
    if (!el) return;
    if (!el.textContent && !el.querySelector("img,br,canvas,svg,iframe")) {
      caretToStart(el);
      return;
    }
    let blocked = false;
    const leading = (parent) => {
      for (const node of parent.childNodes) {
        if (node.nodeType === Node.TEXT_NODE) {
          if (node.nodeValue.length) return node;
          continue;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        if (node.tagName === "BR" || node.matches(EMBEDDED_CONTENT_SELECTOR)) {
          blocked = true;
          return null;
        }
        const found = leading(node);
        if (found || blocked) return found;
      }
      return null;
    };
    const text = leading(el);
    const sel = window.getSelection();
    const r = document.createRange();
    if (text) r.setStart(text, 0);
    else r.selectNodeContents(el);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
  }

  /* Replace a formatted block with a plain paragraph that keeps its
   * content, then put the caret at T. Exactly one onContentChange. */
  function stripBlockMarker(target) {
    let p = null;
    if (target.kind === "categoryBoundary") return true;
    if (target.kind === "heading") {
      p = document.createElement("p");
      while (target.node.firstChild) p.appendChild(target.node.firstChild);
      target.node.replaceWith(p);
    } else if (target.kind === "list") {
      // A category row is demoted in place (never lifted into a <p>): one
      // Backspace removes the category and keeps the list item with the
      // title text; the next Backspace follows normal item behaviour.
      if (isCategoryRow(target.node)) {
        if (!NB.listCategories) return false;
        NB.listCategories.set(target.node, null);
        caretToFirstContent(target.node);
        viewerContentEl.focus({ preventScroll: true });
        onContentChange();
        return true;
      }
      // A nested item with a following sibling: the paragraph lift is only
      // order-preserving for the last child (it would move this text past the
      // siblings), and letting the key fall through deletes it. Claim the key
      // and leave the note alone until the outdent-one-level path exists.
      const owner = target.node.parentElement;
      if (owner && owner.parentElement &&
          owner.parentElement.tagName === "LI" &&
          target.node.nextElementSibling) {
        return true;
      }
      p = stripListItemMarker(target.node);
    } else if (target.kind === "quote") {
      p = liftQuoteLine(target.node, target.quote);
    } else if (target.kind === "quoteEmpty") {
      p = document.createElement("p");
      target.node.replaceWith(p);
    }
    if (!p) return false;
    stripCaretPlaceholders(p);
    caretToFirstContent(p);
    viewerContentEl.focus({ preventScroll: true });
    onContentChange();
    return true;
  }

  /* The direct child of #viewer-content that contains `node`, or null for
   * the root itself. */
  function topLevelChildFor(node) {
    if (!node || node === viewerContentEl) return null;
    let top = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    while (top && top !== viewerContentEl &&
           top.parentElement !== viewerContentEl) {
      top = top.parentElement;
    }
    return top && top !== viewerContentEl ? top : null;
  }

  /* True when a non-collapsed selection covers the note's whole content.
   * Coverage is decided from the TOP-LEVEL CHILD positions, not from text
   * content: an empty heading or list item before the selected text is
   * still a block the selection does not cover. A selection that starts
   * inside a later block (even at its first character) is partial. */
  function selectionCoversNote() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return false;
    const range = sel.getRangeAt(0);
    if (!viewerContentEl.contains(range.startContainer) ||
        !viewerContentEl.contains(range.endContainer)) return false;
    // Formatting whitespace text nodes between blocks are not top-level
    // blocks; the first/last ELEMENT is the note's real content boundary.
    const first = viewerContentEl.firstElementChild;
    const last = viewerContentEl.lastElementChild;
    if (!first || !last) return false;
    if (range.startContainer === viewerContentEl) {
      if (range.startOffset !== 0) return false;
    } else {
      if (topLevelChildFor(range.startContainer) !== first) return false;
      const before = document.createRange();
      try {
        before.selectNodeContents(first);
        before.setEnd(range.startContainer, range.startOffset);
      } catch (_) {
        return false;
      }
      if (rangeHasContent(before)) return false;
    }
    if (range.endContainer === viewerContentEl) {
      if (range.endOffset !== viewerContentEl.childNodes.length) return false;
    } else {
      if (topLevelChildFor(range.endContainer) !== last) return false;
      const after = document.createRange();
      try {
        after.selectNodeContents(last);
        after.setStart(range.endContainer, range.endOffset);
      } catch (_) {
        return false;
      }
      if (rangeHasContent(after)) return false;
    }
    return true;
  }

  /* A whole-note delete must not leave the first block's type behind (an
   * emptied <h1> would make the next typed character a heading and could
   * save "#   "). Replace the root with one marked, editable paragraph. */
  function clearNoteToParagraph() {
    viewerContentEl.innerHTML = "";
    const p = document.createElement("p");
    p.setAttribute("data-hybrid-caret", "1");
    viewerContentEl.appendChild(p);
    viewerContentEl.focus();
    caretToStart(p);
    onContentChange();
  }

  /* The top-level block holding the collapsed caret, with the range:
   * { top, range } or null. Unlike caretContext() this resolves ANY
   * top-level child -- table, fence, list, plugin container included.
   * caretContext() whitelists a set of tags and would report the ROOT
   * for a caret inside a table cell or a plugin block, which the rule
   * handlers must still see. */
  function caretTopBlock() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    let node = range.startContainer;
    if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
    if (!node || !viewerContentEl.contains(node)) return null;
    const top = topLevelBlock(node);
    if (!top) return null;
    return { top, range };
  }

  /* The rule whose leading edge the collapsed caret sits on, or null:
   * the caret is at the very START of the block immediately AFTER a
   * top-level rule. This is where a click on the rule leaves the caret,
   * and where a plain keystroke would otherwise prepend into that block
   * and corrupt it ("NEW" merged into a heading, a fence's source, a
   * list item). A caret at the END of the block BEFORE a rule is NOT an
   * edge to protect: appending there is ordinary text editing. */
  function ruleEdgeAtCaret() {
    const at = caretTopBlock();
    if (!at) return null;
    const { top, range } = at;
    // Already sitting in a fresh caret line: this IS the line the previous
    // open created (keydown opens it, then beforeinput for the same
    // keystroke runs with the caret already moved). The marker follows the
    // line through a block transform (keepCaretMarker), so an empty
    // heading or quote typed at the edge is covered too. Nothing to do --
    // opening again would stack a second empty line for one keystroke.
    if (top.getAttribute(CARET_P_ATTR) === "1" &&
        !top.textContent.trim()) return null;
    const prev = top.previousElementSibling;
    if (isRuleElement(prev) &&
        caretDirectlyInTop(top, range) &&
        textBeforeCaret(top, range) === "") {
      return { hr: ruleWrapperOf(prev) || prev, after: true };
    }
    return null;
  }

  /* Open a fresh, empty line on the caret's side of the rule the caret
   * sits against, and move the caret onto it. Called before a text
   * insertion (keydown / beforeinput) or a plain Enter, both of which
   * would otherwise merge into the block after the rule. The new line
   * carries data-hybrid-caret so domToMarkdown drops it while it stays
   * empty. Returns false when the caret is not on a rule edge. */
  function openRuleEdgeLine() {
    const edge = ruleEdgeAtCaret();
    if (!edge) return false;
    const p = document.createElement("p");
    p.setAttribute("data-hybrid-caret", "1");
    if (edge.after) edge.hr.after(p); else edge.hr.before(p);
    caretToStart(p);
    return true;
  }

  /* Open the line the input about to happen needs, for EITHER caret
   * shape that sits against a rule:
   *   - a ROOT-level caret directly beside the rule (a click whose
   *     clicked side has no block, or arrow-walking onto the rule);
   *   - a caret at the very start of the block that follows a rule
   *     (where a click on the rule leaves it).
   * In both cases the input would otherwise merge into a neighbouring
   * block. The line opens on the caret's own side. Returns false when
   * the caret is not against a rule. */
  function openLineAtCaretRule() {
    const host = ruleHostAtCaret();
    if (host) {
      const p = insertEmptyBlockAround(host.wrapper, "p", host.side === "after");
      p.setAttribute(CARET_P_ATTR, "1");
      caretToStart(p);
      return true;
    }
    const stranded = strandedRuleAtRoot();
    if (stranded) {
      const p = insertEmptyBlockAround(stranded.hr, "p", stranded.after);
      p.setAttribute("data-hybrid-caret", "1");
      caretToStart(p);
      return true;
    }
    // Caret parked ON the rule element itself (Firefox caret-walking):
    // treat it as the "after" side, the same place a click on the rule
    // lands when nothing follows it.
    const onRule = ruleUnderCaret();
    if (onRule) {
      const p = insertEmptyBlockAround(onRule, "p", true);
      p.setAttribute("data-hybrid-caret", "1");
      caretToStart(p);
      return true;
    }
    return openRuleEdgeLine();
  }

  /* Shift+Enter inserts an empty line and moves the caret onto it.
   *
   * The browser's native Shift+Enter (and Enter) CONTAINERS continue
   * themselves: a quote grows another "> " line, a list another "- "
   * item, a table another "| " row, a code block swallows the break
   * into its source. That native edit also bypasses onContentChange(),
   * so the note never became dirty and exiting did not save it.
   *
   * One uniform rule covers every element: climb from the caret to its
   * TOP-LEVEL ancestor (the direct child of #viewer-content) and add
   * the new line RIGHT AFTER that element. The container is never
   * extended, never modified; an in-place code editor is committed by
   * the resulting blur. (Plain Enter stays native: it inserts a real
   * newline in code and continues lists/quotes, which is what typing
   * there means.)
   *
   * When the caret sits directly on the root (between top-level
   * elements) the line is inserted at that position; if the caret
   * cannot be resolved at all it is appended at the end of the note.
   * A root caret BESIDE a top-level <hr> (keyboard navigation near a
   * rule) anchors on the rule itself: after it when the caret follows
   * the rule, before it when it precedes -- the rule has no caret of
   * its own to insert relative to. */
  function insertLineBelow(e) {
    if (e.key !== "Enter" || !e.shiftKey) return false;
    if (e.altKey || e.ctrlKey || e.metaKey) return false;
    e.preventDefault();
    const ruleHost = ruleHostAtCaret();
    // The rule line sits between two blocks. A vertical arrow at the end of
    // the block above, or at the start of the block below, lands on the
    // rule's own line -- before it from above, after it from below. The
    // native engine would otherwise skip the wrapper (or keep the old x and
    // land on the wrong end).
    if (!ruleHost && (e.key === "ArrowDown" || e.key === "ArrowUp") &&
        !e.altKey && !e.ctrlKey && !e.metaKey) {
      const at = caretTopBlock();
      if (at) {
        const { top, range } = at;
        if (e.key === "ArrowDown" && top.nextElementSibling &&
            isRuleWrapper(top.nextElementSibling) &&
            caretAtBlockEnd(top, range)) {
          e.preventDefault();
          setRuleHostCaret(top.nextElementSibling, "before");
          return;
        }
        if (e.key === "ArrowUp" && top.previousElementSibling &&
            isRuleWrapper(top.previousElementSibling) &&
            caretAtBlockStart(top, range)) {
          e.preventDefault();
          setRuleHostCaret(top.previousElementSibling, "after");
          return;
        }
      }
    }
    // The horizontal edges: Right at the end of the block above, Left at
    // the start of the block below, enters the rule line on that side
    // instead of skipping over it.
    if (!ruleHost && (e.key === "ArrowRight" || e.key === "ArrowLeft") &&
        !e.altKey && !e.ctrlKey && !e.metaKey) {
      const at = caretTopBlock();
      if (at) {
        const { top, range } = at;
        if (e.key === "ArrowRight" && top.nextElementSibling &&
            isRuleWrapper(top.nextElementSibling) &&
            caretAtBlockEnd(top, range)) {
          e.preventDefault();
          setRuleHostCaret(top.nextElementSibling, "before");
          return;
        }
        if (e.key === "ArrowLeft" && top.previousElementSibling &&
            isRuleWrapper(top.previousElementSibling) &&
            caretAtBlockStart(top, range)) {
          e.preventDefault();
          setRuleHostCaret(top.previousElementSibling, "after");
          return;
        }
      }
    }
    if (ruleHost) {
      const p = insertEmptyBlockAround(ruleHost.wrapper, "p",
        ruleHost.side === "after");
      p.setAttribute(CARET_P_ATTR, "1");
      caretToStart(p);
      onContentChange();
      return true;
    }

    const stranded = strandedRuleAtRoot();
    if (stranded) {
      const p = insertEmptyBlockAround(stranded.hr, "p", stranded.after);
      p.setAttribute("data-hybrid-caret", "1");
      caretToStart(p);
      onContentChange();
      return true;
    }

    const node = caretElement();
    // Climb to the top-level element the caret lives in.
    let top = node;
    while (top && top !== viewerContentEl &&
           top.parentElement !== viewerContentEl) {
      top = top.parentElement;
    }
    if (top && top !== viewerContentEl) {
      const p = insertEmptyBlock(top, "p");
      caretToStart(p);
      onContentChange();
      return true;
    }
    // Caret sits on the root between top-level blocks: honour the
    // position instead of always appending at the very end. Insert
    // after the block before the caret, or before the block after it
    // when the caret sits before the first one (offset 0).
    let ref = null;
    let before = false;
    const sel = window.getSelection();
    if (sel && sel.rangeCount && sel.getRangeAt(0).startContainer === viewerContentEl) {
      const offset = sel.getRangeAt(0).startOffset;
      const nodes = viewerContentEl.childNodes;
      for (let i = offset - 1; i >= 0; i -= 1) {
        if (nodes[i].nodeType === Node.ELEMENT_NODE) { ref = nodes[i]; break; }
      }
      if (!ref) {
        for (let i = offset; i < nodes.length; i += 1) {
          if (nodes[i].nodeType === Node.ELEMENT_NODE) {
            ref = nodes[i]; before = true; break;
          }
        }
      }
    }
    if (ref && ref.parentElement === viewerContentEl) {
      const p = insertEmptyBlockAround(ref, "p", !before);
      caretToStart(p);
      onContentChange();
      return true;
    }
    // Last resort: append at the end of the note.
    const p = document.createElement("p");
    viewerContentEl.appendChild(p);
    caretToStart(p);
    onContentChange();
    return true;
  }

  /* --- hybrid formatting shortcuts ---------------------------------- */
  /* The chords shipped for hybrid mode; the binding scope is
   * docs/product/hybrid-shortcuts.md §12. ONE declarative table is the
   * single source: the dispatcher reads `code`/`shift`, and the Settings
   * reference rows in index.html read `display`. Every new chord matches
   * on e.code, never e.key, because Shift changes the produced character
   * (Shift+7 arrives as "&", Shift+. as ">"); matching on the physical key
   * keeps the chords layout-independent. The existing inline letter chords
   * (Mod+B/I/Shift+X/Shift+C) stay on e.key in onEnterKey. */
  const HYBRID_SHORTCUTS = [
    { action: "link",  display: "Mod+K",       code: "KeyK" },
    { action: "ol",    display: "Mod+Shift+7", code: "Digit7",    shift: true },
    { action: "ul",    display: "Mod+Shift+8", code: "Digit8",    shift: true },
    { action: "task",  display: "Mod+Shift+9", code: "Digit9",    shift: true },
    { action: "quote", display: "Mod+Shift+.", code: "Period",    shift: true },
    { action: "clear", display: "Mod+\\",      code: "Backslash" },
  ];

  const LINK_LABEL_TEXT = "link text";
  // One block container for the wrappable check: a selection whose ends sit
  // in two of these (two list items, two cells) cannot be wrapped in one <a>.
  const LINK_BLOCK_SELECTOR = "li, td, th, p, h1, h2, h3, h4, h5, h6, blockquote, pre";
  const MSG_LINK_MALFORMED = "That link isn’t valid.";
  const MSG_LINK_WIKILINK = "Edit wikilinks in source mode.";
  const MSG_LINK_STALE = "The note changed; the link wasn’t added.";
  // A link is clickable and the renderer is un-sanitized, so the
  // destination is checked against an allowlist: http(s) and mailto:, a
  // relative/bare path, and "#frag" -- all of which resolve to an http(s)
  // protocol against the page URL. javascript:, data:, vbscript:, file:
  // and any other explicit scheme are refused. HTML entities are decoded
  // and whitespace/control characters are rejected first, so
  // `&#106;avascript:` cannot bypass the check and a newline cannot inject
  // Markdown when the note is serialized.
  const ALLOWED_LINK_SCHEMES = ["http:", "https:", "mailto:"];
  const MSG_LINK_SCHEME = "Links can't use javascript: or data: URLs";

  function notifyHybridMsg(msg) {
    if (NB.app && NB.app.notify) NB.app.notify(msg);
  }

  function textParentEl(node) {
    return node && node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
  }

  /* Decode HTML entities in a typed URL so an entity-encoded scheme
   * (`&#106;avascript:`) is caught here, not by the un-sanitized renderer.
   * A detached <textarea> is the standard entity decoder. */
  function decodeHtmlEntities(s) {
    const ta = document.createElement("textarea");
    ta.innerHTML = s;
    return ta.value;
  }

  /* The allowlist check (see the comment above) with the reason kept
   * separate so the dialog can say which failure it is: "empty" (handled by
   * the dialog itself), "malformed" (whitespace, control characters, or an
   * unparseable URL), or "scheme" (an explicit scheme outside the list). */
  function linkValidation(url) {
    if (!url) return { ok: false, reason: "empty" };
    const decoded = decodeHtmlEntities(url);
    // A space, newline, or control character can inject Markdown into the
    // note (turndown escapes only parentheses) and is never valid here.
    if (/[\s\u0000-\u001f]/.test(decoded)) return { ok: false, reason: "malformed" };
    // Strip the C0 controls a URL parser silently ignores, then resolve.
    const cleaned = decoded.replace(/[\u0000-\u001f]+/g, "");
    let resolved;
    try {
      resolved = new URL(cleaned, window.location.href);
    } catch (_) {
      return { ok: false, reason: "malformed" };
    }
    if (ALLOWED_LINK_SCHEMES.indexOf(resolved.protocol) === -1) {
      return { ok: false, reason: "scheme" };
    }
    return { ok: true };
  }

  /* Boolean form for the paste sanitizer, which only needs accept/refuse. */
  function isSafeLinkUrl(url) {
    return linkValidation(url).ok;
  }

  function linkErrorText(reason) {
    if (reason === "scheme") return MSG_LINK_SCHEME;
    if (reason === "empty") {
      return (NB.linkDialog && NB.linkDialog.messages)
        ? NB.linkDialog.messages.emptyUrl : MSG_LINK_MALFORMED;
    }
    return MSG_LINK_MALFORMED;
  }

  /* One normalization rule shared with the dialog (NB.linkDialog.normalizeTitle),
   * so an untouched Apply compares equal to its prefill. */
  function normalizeLinkTitle(text) {
    if (NB.linkDialog && NB.linkDialog.normalizeTitle) {
      return NB.linkDialog.normalizeTitle(text);
    }
    return String(text == null ? "" : text).replace(/\s+/g, " ").trim();
  }

  /* True when both ends sit in the same inline block container. A range that
   * crosses two list items or two table cells cannot be wrapped in one <a>;
   * refuse it before the dialog opens (it used to fail in surroundContents). */
  function linkRangeWrappable(range) {
    const startEl = textParentEl(range.startContainer);
    const endEl = textParentEl(range.endContainer);
    if (!startEl || !endEl || !startEl.closest || !endEl.closest) return false;
    return startEl.closest(LINK_BLOCK_SELECTOR) === endEl.closest(LINK_BLOCK_SELECTOR);
  }

  /* A cloned Range's boundaries move into the parent when a boundary node is
   * removed, so `range.startContainer` alone cannot prove the selection
   * survived a rebuild. The caller keeps the original nodes and checks them. */
  function savedNodesUsable(nodes) {
    return !!(nodes && nodes.start && nodes.end &&
      nodes.start.isConnected && nodes.end.isConnected &&
      viewerContentEl.contains(nodes.start) && viewerContentEl.contains(nodes.end));
  }

  function restoreLinkRange(range) {
    viewerContentEl.focus({ preventScroll: true });
    const sel = window.getSelection();
    if (!sel || !range) return;
    try {
      sel.removeAllRanges();
      sel.addRange(range);
    } catch (_) {
      // The nodes were replaced while the dialog was open; nothing to restore.
    }
  }

  /* The live selection range inside the note, cloned for a dialog's wait
   * (NB.dialog inerts the page and moves focus, so the native selection
   * is not guaranteed to survive). Keeps the original boundary nodes for
   * the staleness check, like the link dialog. */
  function captureViewerRange() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    if (!viewerContentEl.contains(range.startContainer) ||
        !viewerContentEl.contains(range.endContainer)) return null;
    return {
      range: range.cloneRange(),
      nodes: { start: range.startContainer, end: range.endContainer },
    };
  }

  function restoreViewerFocus(saved) {
    if (!viewerContentEl) return;
    viewerContentEl.focus({ preventScroll: true });
    if (saved && savedNodesUsable(saved.nodes)) restoreLinkRange(saved.range);
  }

  /* Unwrap an existing <a> to its text, re-anchoring the selection on the
   * unwrapped content (the range must be cleared before the node detaches). */
  function unwrapLink(existing) {
    const sel = window.getSelection();
    const parent = existing.parentNode;
    if (!parent) return;
    const first = existing.firstChild;
    const last = existing.lastChild;
    if (sel) sel.removeAllRanges();
    unwrapElement(existing);
    const r = document.createRange();
    if (first && last) { r.setStartBefore(first); r.setEndAfter(last); }
    else r.selectNodeContents(parent);
    if (sel) { sel.removeAllRanges(); sel.addRange(r); }
    onContentChange();
  }

  /* The <a> the selection targets: one containing either endpoint, or any
   * link the range intersects. A selection that only partially covers a
   * link must update/unwrap that link, never nest a new <a> inside it. */
  function linkAtRange(range) {
    const startEl = textParentEl(range.startContainer);
    const fromStart = startEl && startEl.closest ? startEl.closest("a") : null;
    if (fromStart) return fromStart;
    const endEl = textParentEl(range.endContainer);
    const fromEnd = endEl && endEl.closest ? endEl.closest("a") : null;
    if (fromEnd) return fromEnd;
    let root = range.commonAncestorContainer;
    if (root && root.nodeType === Node.TEXT_NODE) root = root.parentElement;
    if (!root || !root.querySelectorAll) return null;
    const anchors = root.querySelectorAll("a");
    for (let i = 0; i < anchors.length; i++) {
      if (range.intersectsNode(anchors[i])) return anchors[i];
    }
    return null;
  }

  function selectNodeContents(el) {
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
    viewerContentEl.focus({ preventScroll: true });
  }

  /* The chord a keydown matches, or null. The caller has already checked
   * that a primary modifier (Ctrl/Cmd) is held and Alt is not. */
  function matchHybridShortcut(e) {
    for (let i = 0; i < HYBRID_SHORTCUTS.length; i++) {
      const s = HYBRID_SHORTCUTS[i];
      if (e.code !== s.code) continue;
      if (!!s.shift !== e.shiftKey) continue;
      if (e.altKey) continue;
      return s;
    }
    return null;
  }

  function runHybridShortcut(action) {
    switch (action) {
      case "link":  return linkAction();
      case "ol":    return toggleList("ol");
      case "ul":    return toggleList("ul");
      case "task":  return toggleTask();
      case "quote": return toggleQuote();
      case "clear": return clearFormatting();
      default:      return null;
    }
  }

  /* Link (Mod+K / Add link / Insert Link). DOM-based so create / href-update
   * / unwrap are one deterministic path; the title and destination come from
   * the link dialog (link-dialog.md). The range is pinned while the dialog
   * open, because NB.dialog inerts the note, and is restored after close
   * before the edit lands (hybrid-editing.md §5.9). */
  function linkAction() {
    if (!NB.linkDialog) return;
    const sel = window.getSelection();
    let range = (sel && sel.rangeCount && viewerContentEl.contains(sel.anchorNode))
      ? sel.getRangeAt(0) : null;
    // A touch tap on the edit bar can collapse the live selection or drop
    // focus out of the editor before the click runs; the range captured on
    // touchstart is the user's selection then.
    if ((!range || range.collapsed) && savedToolbarRange && !savedToolbarRange.collapsed) {
      try {
        const captured = savedToolbarRange.cloneRange();
        if (viewerContentEl.contains(captured.startContainer) &&
            viewerContentEl.contains(captured.endContainer)) {
          sel.removeAllRanges();
          sel.addRange(captured);
          range = sel.getRangeAt(0);
        }
      } catch (_) { /* stale capture; the live range stands */ }
    }
    if (!range) return;
    const wasCollapsed = range.collapsed;

    // A link is inline text within one block: refuse a selection that
    // crosses top-level blocks (the same rule as the inline toggles), or one
    // whose ends are in different list items / table cells.
    if (!wasCollapsed) {
      const anchorTop = topLevelBlock(textParentEl(sel.anchorNode));
      const focusTop = topLevelBlock(textParentEl(sel.focusNode));
      if (!anchorTop || !focusTop || anchorTop !== focusTop ||
          !linkRangeWrappable(range)) {
        notifyHybridMsg(MSG_INLINE_ONE_BLOCK);
        return;
      }
    }

    // The selection decides whether we edit an existing link: any link it
    // touches (not just the anchor endpoint), so a partial-coverage
    // selection updates/unwraps the link instead of nesting a new one.
    const existing = linkAtRange(range);
    // A wikilink renders as an <a>, but editing it as a Markdown link would
    // serialize [[url|label]] and corrupt it (link-dialog.md §4.6).
    if (existing && existing.hasAttribute && existing.hasAttribute("data-wikilink")) {
      notifyHybridMsg(MSG_LINK_WIKILINK);
      return;
    }

    const selectedText = wasCollapsed ? "" : normalizeLinkTitle(range.toString());
    const initialTitle = existing
      ? normalizeLinkTitle(existing.textContent || "") : selectedText;
    const initialUrl = existing ? (existing.getAttribute("href") || "") : "";
    const saved = range.cloneRange();
    const savedNodes = { start: range.startContainer, end: range.endContainer };

    NB.linkDialog.open({
      mode: existing ? "edit" : "add",
      title: initialTitle,
      url: initialUrl,
      fallbackFocus: viewerContentEl,
      onValidate: function (fields) {
        const check = linkValidation(fields.url);
        if (check.ok) return { ok: true };
        return { ok: false, error: linkErrorText(check.reason), field: "url" };
      },
      onClose: function (decision) {
        restoreLinkRange(saved);
        if (!decision || decision.action === "cancel") return;
        // The note can be re-rendered while the dialog is open; a detached
        // selection or anchor must close with no write (hybrid-editing.md §5.9).
        if (!savedNodesUsable(savedNodes) ||
            (existing && (!existing.isConnected || !viewerContentEl.contains(existing)))) {
          notifyHybridMsg(MSG_LINK_STALE);
          return;
        }
        if (decision.action === "remove") {
          if (existing) unwrapLink(existing);
          return;
        }
        applyLinkDecision(decision, {
          existing: existing,
          saved: saved,
          wasCollapsed: wasCollapsed,
          initialTitle: initialTitle,
          initialUrl: initialUrl,
        });
      },
    });
  }

  /* Apply the dialog's decision against the restored selection. An edit that
   * changes neither the title nor the destination is a no-op: no write, no
   * undo snapshot, dirty stays false. */
  function applyLinkDecision(decision, ctx) {
    const title = normalizeLinkTitle(decision.title);
    const url = decision.url;
    const existing = ctx.existing;

    if (existing) {
      const titleChanged = title !== ctx.initialTitle;
      const urlChanged = url !== ctx.initialUrl;
      if (!titleChanged && !urlChanged) return;
      if (urlChanged) existing.setAttribute("href", url);
      if (titleChanged) existing.textContent = title;   // one plain-text label
      selectNodeContents(existing);
      onContentChange();
      return;
    }

    const label = title || LINK_LABEL_TEXT;
    const a = document.createElement("a");
    a.setAttribute("href", url);
    if (ctx.wasCollapsed) {
      a.textContent = label;
      ctx.saved.insertNode(a);
    } else if (title && title === ctx.initialTitle) {
      // The title is still the selection text: wrap it as it stands so
      // inline formatting inside the link is kept.
      try {
        ctx.saved.surroundContents(a);
      } catch (_) {
        notifyHybridMsg(MSG_INLINE_ONE_BLOCK);
        return;
      }
    } else {
      // A typed title is plain text and replaces the selection.
      a.textContent = label;
      ctx.saved.deleteContents();
      ctx.saved.insertNode(a);
    }
    selectNodeContents(a);
    onContentChange();
  }

  /* keydown handler for hybrid mode: the markdown input rules that need
   * a key (``` + Enter, list outdent) plus the inline-format shortcuts. */
  function onEnterKey(e) {
    if (!active) return;
    // Every key in the note is the keyboard's own edit, so the input event
    // it produces is not dictation. Nested editable islands (the language
    // pill, the in-place fence editor) are handled in onInput: they clear
    // the stream but do not run the note's block/inline rules. This token
    // is the only way hybrid can tell a typed character from dictated
    // text: iOS dictation fires input/beforeinput with no keydown at all.
    if (!e.isComposing && !composing) markKeyboardInput();
    // The language pill and an in-place plugin/code editor are nested
    // contenteditable islands: their keydowns bubble up to the note. The
    // document-level shortcuts must not touch them -- Ctrl+Z would
    // restore a whole-note history snapshot mid-edit, Ctrl+B/I/X would
    // wrap code text in <strong>/<em>, and Ctrl+Y would resurrect a
    // stale future. Mirrors the same two guards in onBlockClick.
    if (e.target && e.target.closest) {
      // The pill is a one-line label: it owns every key, full stop.
      if (e.target.closest(".hybrid-lang-pill")) return;
      // The in-place code editor owns the MODIFIER chords, but plain
      // keys keep falling through -- Shift+Enter from inside the block
      // must still open a fresh line after it (see insertLineBelow; the
      // regression is pinned in the DOM test suite), and plain Enter
      // inserts a newline inside the fence below.
      if (e.ctrlKey || e.metaKey || e.altKey) {
        // Resolve from the selection: the keydown target is the editing
        // host, not the <pre>. Inside a fence, Ctrl+Z/Y must stay the
        // browser's own undo (hybrid's whole-note snapshot would revert
        // the editor itself), and Ctrl+S falls through to the global
        // save shortcut.
        if (codeEditorAtSelection()) {
          const k = (e.key || "").toLowerCase();
          if (k === "b" || (e.shiftKey && (k === "x" || k === "c"))) {
            e.preventDefault();
          }
          return;
        }
      }
    }
    // The in-place fence editor is a code editor: Tab indents instead of
    // jumping to the copy button, Shift+Tab must not move focus out, and
    // Escape leaves render mode. Resolved from the selection because the
    // keydown target is the editing host, not the <pre>.
    const editingPre = codeEditorAtSelection();
    if (editingPre) {
      // An emptied fence is removed by the next Backspace/Delete instead
      // of being merged into the neighbouring block by the native engine.
      if ((e.key === "Backspace" || e.key === "Delete") &&
          !e.altKey && !e.ctrlKey && !e.metaKey) {
        if (removeEmptyCodeBlock(editingPre, e.key)) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (!e.shiftKey && codeEditorAtEdge(editingPre, e.key)) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
      }
      if (e.key === "Tab") {
        e.preventDefault();
        e.stopPropagation();
        if (!e.shiftKey) {
          try { document.execCommand("insertText", false, "  "); }
          catch (_) {}
        }
        return;
      }
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        if (insertTextIntoFence(editingPre, "\n")) onContentChange();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        // blur() on a child of the editing host does not reach the
        // <pre>'s focusout handler; commit through the same path the
        // click-out gesture uses.
        editingPre.dispatchEvent(new FocusEvent("focusout",
          { relatedTarget: null, bubbles: true }));
        return;
      }
    }
    // A raw fence (created without a click) owns Enter and Tab in its
    // <code>. The other fence keys stay with the opened editor above. A
    // caret at the block's very start against a rule still opens the
    // rule-edge line below (the rule-edge policy wins there).
    if (!editingPre && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const rawFence = rawFenceSelection();
      if (rawFence && !ruleEdgeAtCaret()) {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          if (insertRawFenceText(rawFence.code, "\n")) onContentChange();
          return;
        }
        if (e.key === "Tab") {
          e.preventDefault();
          e.stopPropagation();
          if (!e.shiftKey && insertRawFenceText(rawFence.code, "  ")) onContentChange();
          return;
        }
      }
    }
    // Caret movement and deletion across an inline todo box and its
    // boundary slots (Home/End, arrows, Backspace/Delete). Runs before the
    // generic delete branches: a Backspace after the box or Delete before
    // it removes the marker and keeps the text, even when the box is the
    // only content in the block.
    if (handleTodoCaretKeys(e)) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    // A multi-cell selection inside one table: the engine removes whole
    // rows (and leaves an unmarked <br> in the header) when it deletes,
    // which corrupts the table on save. Clear the selected text cell by
    // cell instead, keeping the full row/column shape. A single-cell
    // selection keeps the engine's own (safe) delete.
    if ((e.key === "Backspace" || e.key === "Delete") &&
        !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey &&
        deleteTableCellSelection()) {
      e.preventDefault();
      return;
    }
    // Ctrl+A + Delete (or Backspace) on the whole note: clear the root and
    // leave one plain paragraph, never the first block's type. The table
    // check above wins when a selection endpoint is in a cell.
    if ((e.key === "Backspace" || e.key === "Delete") &&
        !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey &&
        selectionCoversNote()) {
      e.preventDefault();
      clearNoteToParagraph();
      return;
    }
    // A selection that covers whole list items removes those items, not
    // just their text: the native delete would leave empty markers. A
    // partial item stays native. Shift+Delete is left to beforeinput's
    // deleteByCut, because a structural claim must never delete without
    // the browser having copied the selection first.
    if ((e.key === "Backspace" || e.key === "Delete") &&
        !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey &&
        deleteListSelection()) {
      e.preventDefault();
      return;
    }
    // A delete key on an empty list item removes that line and keeps the
    // list whole. The marker strip would otherwise lift the item into a
    // paragraph and split the list in two. A one-line list still strips,
    // where the type may go with the last line.
    if ((e.key === "Delete" || e.key === "Backspace") &&
        !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey &&
        !e.isComposing) {
      const emptyItem = emptyListItemForDeleteKey();
      if (emptyItem && removeEmptyListItem(emptyItem, e.key === "Backspace")) {
        e.preventDefault();
        return;
      }
    }
    // A collapsed caret at the first content position (T) of a formatted
    // block deletes that block's own marker and keeps its text. Delete
    // does so only when the block is empty, so a forward delete in a
    // non-empty block stays a character delete. This runs before the
    // task-merge / rule / atomic branches, so the marker wins at T.
    if ((e.key === "Backspace" || e.key === "Delete") &&
        !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey &&
        !e.isComposing) {
      const target = blockMarkerStripTarget(e.key);
      if (target && stripBlockMarker(target)) {
        e.preventDefault();
        return;
      }
    }
    // A blank line is a line, not a block: a delete key on it removes
    // that line and returns the caret to the line above. It never claims
    // a neighbour -- the rule/atomic branches below would delete the
    // block above, and the engine would keep the line and pull the block
    // below into it, losing that block's type. A formatted empty line
    // was claimed by the marker strip just above, so one press peels the
    // format and the next removes the line.
    if ((e.key === "Backspace" || e.key === "Delete") &&
        !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey &&
        !e.isComposing) {
      const blank = blankLineAtCaret();
      if (blank && removeBlankLineAtCaret(blank)) {
        e.preventDefault();
        return;
      }
    }
    // A GFM table cell is one line. The native Enter inserts a newline
    // into the cell, and turndown emits it as a real line break, which
    // splits the row and breaks the table on the next render. Refuse it
    // (the spec allows refusal; a cell has no valid multi-line form).
    if (e.key === "Enter" && !e.shiftKey &&
        !e.altKey && !e.ctrlKey && !e.metaKey &&
        getCellFromSelection()) {
      e.preventDefault();
      e.stopPropagation();
      if (NB.app && NB.app.notify) {
        NB.app.notify("Table cells cannot contain line breaks");
      }
      return;
    }
    // Enter inside (or right beside) an inline todo mark ends the mark
    // instead of letting the browser clone the span into the new line.
    // The block is split here and the new block is plain (other marks
    // after the caret move unchanged); a placeholder-only span is dropped.
    if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.ctrlKey &&
        !e.metaKey && !e.isComposing) {
      if (splitTodoAtEnter()) {
        normalizeTodoMarks(viewerContentEl);
        e.preventDefault();
        e.stopPropagation();
        onContentChange();
        return;
      }
    }
    // Enter on an empty quote line at the end of a quote exits it, the
    // same way Enter on an empty list item does.
    if (e.key === "Enter" && !e.shiftKey &&
        !e.altKey && !e.ctrlKey && !e.metaKey) {
      const qctx = caretContext();
      const qp = qctx && qctx.blockEl;
      if (qp && qp.tagName === "P" &&
          qp.parentElement && qp.parentElement.tagName === "BLOCKQUOTE" &&
          !qp.textContent.replace(/\u200B/g, "").trim() &&
          exitEmptyBlockquote(qp.parentElement, qp)) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
    }
    // Inline-format shortcuts. Only when the caret/selection is inside
    // the contentEditable (checked inside toggleInline too, but skip
    // earlier when it clearly isn't ours).
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const k = (e.key || "").toLowerCase();
      // Undo / redo through hybrid's own history, so structural edits
      // (Shift+Enter, list/table transforms) undo like typed text.
      if (k === "z") {
        e.preventDefault();
        if (e.shiftKey) redo(); else undo();
        return;
      }
      if (!e.shiftKey && k === "y") {
        e.preventDefault();
        redo();
        return;
      }
      if (!e.shiftKey && k === "b") {
        e.preventDefault();
        toggleInline("strong");
        return;
      }
      if (!e.shiftKey && k === "i") {
        e.preventDefault();
        toggleInline("em");
        return;
      }
      if (e.shiftKey && k === "x") {
        e.preventDefault();
        toggleInline("del");
        return;
      }
      if (e.shiftKey && k === "c") {
        e.preventDefault();
        toggleInline("code");
        return;
      }
      // The block/link/clear chords (table-driven, matched on e.code).
      // preventDefault is mandatory: without it Ctrl/Cmd+K focuses the
      // browser address bar and Shift+7 types "&".
      const shortcut = matchHybridShortcut(e);
      const shortcutSel = window.getSelection();
      if (shortcut && shortcutSel &&
          viewerContentEl.contains(shortcutSel.anchorNode)) {
        e.preventDefault();
        runHybridShortcut(shortcut.action);
        return;
      }
    }
    // The hybrid rule line's two caret hosts own their keys: arrows cross
    // the rule's two ends and leave to the neighbours, and the delete keys
    // act on the rule as one character. A wrong-side delete moves the
    // caret to the neighbouring block and lets the native key edit there.
    const ruleHost = ruleHostAtCaret();
    // The rule line sits between two blocks. A vertical arrow at the end of
    // the block above, or at the start of the block below, lands on the
    // rule's own line -- before it from above, after it from below. The
    // native engine would otherwise skip the wrapper (or keep the old x and
    // land on the wrong end).
    if (!ruleHost && (e.key === "ArrowDown" || e.key === "ArrowUp") &&
        !e.altKey && !e.ctrlKey && !e.metaKey) {
      const at = caretTopBlock();
      if (at) {
        const { top, range } = at;
        if (e.key === "ArrowDown" && top.nextElementSibling &&
            isRuleWrapper(top.nextElementSibling) &&
            caretAtBlockEnd(top, range)) {
          e.preventDefault();
          setRuleHostCaret(top.nextElementSibling, "before");
          return;
        }
        if (e.key === "ArrowUp" && top.previousElementSibling &&
            isRuleWrapper(top.previousElementSibling) &&
            caretAtBlockStart(top, range)) {
          e.preventDefault();
          setRuleHostCaret(top.previousElementSibling, "after");
          return;
        }
      }
    }
    // The horizontal edges: Right at the end of the block above, Left at
    // the start of the block below, enters the rule line on that side
    // instead of skipping over it.
    if (!ruleHost && (e.key === "ArrowRight" || e.key === "ArrowLeft") &&
        !e.altKey && !e.ctrlKey && !e.metaKey) {
      const at = caretTopBlock();
      if (at) {
        const { top, range } = at;
        if (e.key === "ArrowRight" && top.nextElementSibling &&
            isRuleWrapper(top.nextElementSibling) &&
            caretAtBlockEnd(top, range)) {
          e.preventDefault();
          setRuleHostCaret(top.nextElementSibling, "before");
          return;
        }
        if (e.key === "ArrowLeft" && top.previousElementSibling &&
            isRuleWrapper(top.previousElementSibling) &&
            caretAtBlockStart(top, range)) {
          e.preventDefault();
          setRuleHostCaret(top.previousElementSibling, "after");
          return;
        }
      }
    }
    if (ruleHost) {
      // A caret inside the fill reports "after" but paints at the line's
      // left edge (the zero-width space is at offset 0), so it is not one
      // of the two ends. From there → and End go to the end, ← and Home to
      // the start; the next press leaves from the end it reached.
      if (!ruleHost.exact && !e.altKey && !e.ctrlKey && !e.metaKey &&
          (e.key === "Home" || e.key === "End" ||
           e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        e.preventDefault();
        setRuleHostCaret(ruleHost.wrapper,
          e.key === "End" || e.key === "ArrowRight" ? "after" : "before");
        return;
      }
      // Home and End on the line itself are the line's two ends.
      if ((e.key === "Home" || e.key === "End") &&
          !e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        setRuleHostCaret(ruleHost.wrapper, e.key === "End" ? "after" : "before");
        return;
      }
      // An adjacent rule is the nearest line on that side. caretHostBeside
      // skips it (no plain edge caret), which made the arrows jump past a
      // second rule to the text beyond it.
      const ruleBeside = (dir) => {
        const el = dir > 0 ? ruleHost.wrapper.nextElementSibling
                           : ruleHost.wrapper.previousElementSibling;
        return isRuleWrapper(el) ? el : null;
      };
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        if (e.key === "ArrowRight") {
          if (ruleHost.side === "before") setRuleHostCaret(ruleHost.wrapper, "after");
          else {
            const nextRule = ruleBeside(1);
            if (nextRule) setRuleHostCaret(nextRule, "before");
            else {
              const next = caretHostBeside(ruleHost.wrapper, 1);
              if (next) caretToEdge(next, false);
            }
          }
        } else if (ruleHost.side === "after") {
          setRuleHostCaret(ruleHost.wrapper, "before");
        } else {
          const prevRule = ruleBeside(-1);
          if (prevRule) setRuleHostCaret(prevRule, "after");
          else {
            const prev = caretHostBeside(ruleHost.wrapper, -1);
            if (prev) caretToEdge(prev, true);
          }
        }
        e.preventDefault();
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const down = e.key === "ArrowDown";
        const rule = ruleBeside(down ? 1 : -1);
        if (rule) setRuleHostCaret(rule, down ? "before" : "after");
        else {
          const target = caretHostBeside(ruleHost.wrapper, down ? 1 : -1);
          if (target) caretToEdge(target, !down);
        }
        e.preventDefault();
        return;
      }
      if ((e.key === "Backspace" || e.key === "Delete") &&
          !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey &&
          !e.isComposing) {
        if ((e.key === "Delete" && ruleHost.side === "before") ||
            (e.key === "Backspace" && ruleHost.side === "after")) {
          e.preventDefault();
          removeRuleLine(ruleHost.wrapper);
          return;
        }
        if (e.key === "Backspace") {
          const prev = caretHostBeside(ruleHost.wrapper, -1);
          if (prev) {
            // Ordinary previous-block edit: move the caret and let the
            // browser's Backspace consume the character before it.
            caretToEdge(prev, true);
            return;
          }
          e.preventDefault();
          return;
        }
        if (e.key === "Delete") {
          const next = caretHostBeside(ruleHost.wrapper, 1);
          if (next) {
            caretToEdge(next, false);
            return;
          }
          e.preventDefault();
          return;
        }
      }
    }
    // Alt+arrows inside a table: move the caret's row/column. The
    // keyboard path for the drag overlay (table-edit.js); Alt+Left/
    // Right is browser Back/Forward, so the column chords add Shift.
    if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      if (getRowFromSelection()) {
        e.preventDefault();
        moveRowBySelection(e.key === "ArrowUp" ? "up" : "down");
        return;
      }
      // Alt+Up/Down on a list item moves it among its siblings: the
      // keyboard path for the list drag overlay (list-edit.js). Tab /
      // Shift+Tab still indent/outdent.
      const ctx = caretListItem();
      if (ctx && ctx.li) {
        e.preventDefault();
        moveItemBySelection(e.key === "ArrowUp" ? "up" : "down");
        return;
      }
    }
    if (e.altKey && e.shiftKey &&
        (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      if (getCellFromSelection()) {
        e.preventDefault();
        moveColBySelection(e.key === "ArrowLeft" ? "left" : "right");
        return;
      }
    }
    // Plain arrows inside a table cell: move the caret to the ADJACENT
    // cell instead of letting the engine fall back to DOM order, which
    // sends ArrowDown to the next cell to the right (same as ArrowRight).
    // Only the cell's edge line is claimed, so movement inside the cell's
    // own text or wrapped lines stays native -- and never when a modifier
    // is held (Alt+arrows reorder rows/columns).
    if (!e.altKey && !e.ctrlKey && !e.metaKey &&
        (e.key === "ArrowUp" || e.key === "ArrowDown" ||
         e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      const cell = getCellFromSelection();
      if (cell) {
        const dir = { ArrowUp: "up", ArrowDown: "down",
                      ArrowLeft: "left", ArrowRight: "right" }[e.key];
        // Cross a cell boundary only from the edge the arrow points away
        // from: ArrowLeft/ArrowUp leave at the cell's first line,
        // ArrowRight/ArrowDown at its last line. Horizontal arrows also
        // require the text edge (start/end of the line's text). Anywhere
        // else the movement belongs to the cell's own text or wrapped
        // lines and must stay native.
        const atEnd = (dir === "down" || dir === "right");
        const horizontal = (dir === "left" || dir === "right");
        const onEdgeLine = caretOnCellEdgeLine(cell, atEnd);
        const atTextEdge = !horizontal || caretAtCellEdge(cell, atEnd);
        if (onEdgeLine && atTextEdge) {
          const target = adjacentCell(cell, dir);
          let moved = false;
          if (target) {
            focusCell(target);
            moved = true;
          } else {
            moved = moveCaretOutOfTable(cell, dir);
          }
          if (moved) {
            e.preventDefault();
            return;
          }
        }
      }
    }
    // Shift+Enter: insert an empty line just below this one (a new
    // Markdown block) instead of the browser's same-paragraph <br>.
    if (insertLineBelow(e)) {
      e.preventDefault();
      return;
    }
    // A caret stranded at the ROOT next to a horizontal rule (keyboard
    // navigation), or parked ON the rule element itself (Firefox caret
    // walking): the native Enter wraps the surrounding blocks in a <p>
    // or leaves a stray root <br>. Claim the Enter and open a line on
    // the caret's side of the rule.
    if (e.key === "Enter" && !e.shiftKey &&
        !e.altKey && !e.ctrlKey && !e.metaKey) {
      // A caret against a rule -- a ROOT-level caret beside it, a caret
      // parked ON the rule element (Firefox caret-walking), or the
      // leading edge of the block after it: a native Enter would wrap
      // the neighbours in a stray <p>, split that block, or leave a
      // stray root <br>. Open the line on the caret's own side instead.
      if (openLineAtCaretRule()) {
        e.preventDefault();
        onContentChange();
        return;
      }
    }
    // The rule as a character: Delete removes it when the caret sits
    // immediately BEFORE it, Backspace when immediately AFTER (the
    // standard model -- Delete deletes forward, Backspace backward).
    // Every other key/side combination stays an ordinary text edit.
    if ((e.key === "Backspace" || e.key === "Delete") &&
        !e.altKey && !e.ctrlKey && !e.metaKey) {
      const at = ruleForDeleteKey(e.key);
      if (at) {
        e.preventDefault();
        if (at.park) {
          const wrapper = ruleWrapperOf(at.hr) || at.hr;
          if (isRuleWrapper(wrapper)) {
            setRuleHostCaret(wrapper, at.after ? "after" : "before");
          } else {
            removeRuleLine(at.hr);
          }
        } else {
          removeRuleLine(at.hr);
        }
        return;
      }
      // Shift+Delete is cut on Linux/Windows: a structural claim must
      // not delete without copying.
      if (!e.shiftKey) {
        // A rendered plugin block, or a raw fence that is not being
        // edited, is one atomic character: the key at the neighbouring
        // block's edge removes it (and its fence source) deliberately.
        // The engine would otherwise merge the surrounding blocks and
        // leave the container.
        const atomic = atomicBlockForDeleteKey(e.key);
        if (atomic) {
          e.preventDefault();
          removeAtomicBlock(atomic, e.key);
          return;
        }
        // A task item's checkbox is an atomic island, so the engine's
        // merge is a no-op (Backspace) or corrupts the neighbouring item
        // (Delete).
        const task = taskItemForDeleteKey(e.key);
        if (task && mergeTaskItemAtEdge(task.li, e.key)) {
          e.preventDefault();
          return;
        }
      }
    }
    // Forward Delete at the end of a paragraph, heading, or list item's
    // own content before a list must not let the engine drag the first
    // item into the block: that deletes the item's list type while the
    // rest of the list stays. The task-item merge above keeps priority;
    // here the key is refused for two or more lines, and a one-line list
    // merges cleanly with the list container going with it.
    if (e.key === "Delete" &&
        !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey &&
        !e.isComposing) {
      const boundary = listForwardDeleteBoundary();
      if (boundary) {
        e.preventDefault();
        if (!boundary.refuse) {
          joinSingleItemListForward(boundary);
        } else if (boundary.target && boundary.target.tagName !== "LI" &&
                   blockHasNoContent(boundary.target)) {
          // Nothing to protect on an empty line: delete the line, keep the
          // list. Refusing here would leave Delete dead.
          removeEmptyLineBeforeList(boundary);
        }
        return;
      }
    }
    // A printable character typed against a rule would merge into the
    // block on the other side of it ("NEW" prepended into a heading, a
    // fence's source, a list item; or appended onto the block above).
    // Open the line on the caret's side first; the browser then inserts
    // the character into it. No preventDefault: the key must still
    // produce its text. IME composition is left alone, and a plain key
    // inside the in-place code editor keeps its own meaning (the editor
    // owns its text).
    if (e.key && e.key.length === 1 && !e.ctrlKey && !e.metaKey &&
        !e.altKey && !e.isComposing &&
        !codeEditorAtSelection() &&
        !(e.target && e.target.closest &&
          e.target.closest("pre.hybrid-plugin-editing"))) {
      if (openLineAtCaretRule()) {
        onContentChange();
        return;
      }
    }
    // Tab / Shift+Tab: indent / outdent the current list item. Only when
    // the caret is inside a list item (never steal Tab elsewhere).
    if (e.key === "Tab") {
      const ctx = caretContext();
      if (ctx) {
        const li = ctx.blockEl.closest("li");
        if (li) {
          e.preventDefault();
          indentListItem(li, e.shiftKey);
          return;
        }
      }
    }
    const ctx = caretContext();
    if (!ctx) return;
    const { blockEl } = ctx;
    // ``` + Enter -> code block. Only on Enter: the handler runs for
    // every keydown, and a paragraph that merely contains the fence
    // trigger must not eat arrow keys / Backspace (the list rule below
    // guards the same way). Never when the caret resolved to the ROOT
    // container -- that only happens beside a <hr>, and replaceWith
    // would eat the whole note.
    if (e.key === "Enter" && !e.shiftKey &&
        blockEl !== viewerContentEl &&
        (blockEl.tagName === "P" || blockEl.tagName === "DIV") &&
        /^```[^\n]*$/.test(blockEl.textContent.trim())) {
      e.preventDefault();
      const m = blockEl.textContent.trim().match(/^```(.*)$/);
      const lang = m ? m[1].trim() : "";
      const pre = document.createElement("pre");
      const code = document.createElement("code");
      if (lang) code.className = "language-" + lang;
      pre.appendChild(code);
      beginCreationUndoStep();
      blockEl.replaceWith(pre);
      caretToStart(code);
      onContentChange({ snapshotNow: true });
      return;
    }
    // Enter in a task item starts another task item (checkbox), not the
    // browser's plain <li> bullet. Detection is the checkbox child, not
    // the class: a note loaded from disk renders a bare <li> with a
    // checkbox and no class. An EMPTY task item sheds its checkbox and
    // class first, so the outdent below ends the list as a paragraph
    // instead of carrying the checkbox into a plain item.
    if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.ctrlKey &&
        !e.metaKey && !e.isComposing) {
      const li = blockEl.closest("li");
      const cb = taskCheckboxOf(li);
      if (li && cb) {
        if (li.textContent.replace(/\u200B/g, "").trim() === "") {
          cb.remove();
          li.classList.remove("task-list-item");
        } else if (caretAtListItemStart(li, ctx.range)) {
          // At the item's content start (just after the checkbox) the new
          // task item opens ABOVE the caret item, leaving this item's text
          // in place below.
          e.preventDefault();
          insertEmptyTaskItem(li, true);
          onContentChange();
          return;
        } else if (caretAtListItemContentEnd(li, ctx.range)) {
          // At the content end the next item continues below, after the
          // item's whole subtree (nested lists stay with this item).
          e.preventDefault();
          insertEmptyTaskItem(li, false);
          onContentChange();
          return;
        } else {
          // In the middle of the item's content: let the engine split the
          // text into a new sibling <li>, then repair the task marker on
          // that new item. The caret stays at the split, right of the box.
          repairNativeTaskSplit(li, li.nextElementSibling);
          return;
        }
      }
    }
    // Enter on a category row never splits its title: insert a new empty
    // sibling BELOW it, a task item when any sibling in the list is a task
    // (list-categories.md §3.1).
    if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.ctrlKey &&
        !e.metaKey && !e.isComposing) {
      const li = blockEl.closest("li");
      if (isCategoryRow(li)) {
        const list = li.parentElement;
        const hasTask = !!(list && Array.from(list.children).some(
          (sib) => sib !== li && taskCheckboxOf(sib)));
        e.preventDefault();
        if (hasTask) insertEmptyTaskItem(li, false);
        else insertEmptyListItemBelow(li);
        onContentChange();
        return;
      }
    }
    // Enter at the START of a non-empty plain list item opens an EMPTY
    // item ABOVE it, leaving the item's text in place below. Some
    // engines put the native break below the caret, which made Enter at
    // the first line read as if it moved the text. Task items take the
    // same above/below rule in their own branch above.
    if (e.key === "Enter" && !e.shiftKey && !e.altKey &&
        !e.ctrlKey && !e.metaKey && !e.isComposing) {
      const li = blockEl.closest("li");
      if (li && !taskCheckboxOf(li) &&
          li.textContent.replace(/\u200B/g, "").trim() !== "" &&
          caretAtListItemStart(li, ctx.range) &&
          insertEmptyListItemAbove(li)) {
        e.preventDefault();
        onContentChange();
        return;
      }
    }
    // Empty list item -> outdent to a paragraph. Only on Enter (the
    // handler also runs for other keys, and outdenting on a plain
    // character would eat the first keystroke into an empty item).
    if (e.key === "Enter") {
      const li = blockEl.closest("li");
      if (li && li.textContent.replace(/\u200B/g, "").trim() === "") {
        e.preventDefault();
        const p = listItemToParagraph(li);
        if (p) {
          caretToStart(p);
          onContentChange();
        }
      }
    }
  }

  /* The edit bar click handler. We intercept clicks that would normally
   * go to NB.cmEditor and redirect them to DOM operations.
   *
   * Interception is keyed on the act, not on "any [data-act]": editbar.js
   * owns its own bar-level listener and still needs the acts hybrid does
   * NOT implement -- "emoji" opens the picker panel. Swallowing those
   * (the old unconditional stopPropagation) meant the emoji picker never
   * opened in WYSIWYG mode. The capture-phase listener below still runs
   * FIRST for the handled acts, and only they are claimed; everything
   * else falls through untouched. */
  const EDIT_BAR_HYBRID_ACTS = [
    "bold", "italic", "strike", "code", "todo",
    "h1", "h2", "h3", "h4", "h5", "h6",
    "ul", "ol", "quote", "link", "image",
    "codeblock", "example-block", "hr", "table", "task",
    "list-move-up", "list-move-down",
    "table-row-up", "table-row-down",
    "table-col-left-move", "table-col-right-move", "table-col-align",
    "table-row-above", "table-row-below", "table-row-delete",
    "table-col-left", "table-col-right", "table-col-delete",
    "table-header", "table-delete",
    "undo", "redo", "clear", "layout", "revert",
  ];

  /* A touch tap on the toolbar can move focus out of the contenteditable
   * before the click handler runs. Capture the live range on mousedown and
   * put it back when the command needs it, so a formatting tap still acts
   * on the caret the user had. */
  let savedToolbarRange = null;

  /* Record the caret while it is still inside the editor. touchstart runs
   * before the tap's focus change, mousedown before its default action, so
   * either one is early enough to save the range the command should use. */
  function captureToolbarRange() {
    if (!active) return;
    const sel = window.getSelection();
    if (sel && sel.rangeCount && viewerContentEl.contains(sel.anchorNode)) {
      savedToolbarRange = sel.getRangeAt(0).cloneRange();
    }
  }

  function onEditBarMouseDown(e) {
    if (!active) return;
    if (e.target.closest("input, textarea")) return;
    captureToolbarRange();
    e.preventDefault();
  }

  function onEditBarTouchStart(e) {
    if (e.target.closest("input, textarea")) return;
    captureToolbarRange();
  }

  function ensureEditorSelection() {
    const sel = window.getSelection();
    if (sel && sel.rangeCount && viewerContentEl.contains(sel.anchorNode)) return;
    if (!sel || !savedToolbarRange) return;
    try {
      sel.removeAllRanges();
      sel.addRange(savedToolbarRange);
    } catch (_) {
      // The saved nodes were replaced by a previous command; nothing to
      // restore.
    }
    savedToolbarRange = null;
  }

  function onEditBarClick(e) {
    if (!active) return;
    // The emoji picker's grid is not a button this listener routes by act
    // (a click on the toggle IS, and is left for editbar.js to open the
    // panel). So the click must be captured BEFORE the data-act lookup:
    // a grid tile carries data-emoji, not data-act, and would be ignored
    // by the check below. Saving the caret range and inserting is done
    // here because the panel is outside the editable region.
    if (emojiPanelEl && e.target.closest(".eb-emoji-panel")) {
      onEmojiPanelClick(e);
      return;
    }
    ensureEditorSelection();
    const btn = e.target.closest("button[data-act]");
    if (!btn) return;
    const act = btn.dataset.act;
    // The emoji toggle is NOT claimed: editbar.js owns opening the panel.
    // We only record the caret first, because the panel's search box takes
    // focus and drops the contentEditable selection before an emoji is
    // chosen. No stopPropagation -- the toggle must still reach editbar.js.
    if (act === "emoji") {
      const s = window.getSelection();
      savedEmojiRange = (s && s.rangeCount && viewerContentEl.contains(s.anchorNode))
        ? s.getRangeAt(0).cloneRange() : null;
      return;
    }
    // Claim the event ONLY when the switch below will actually act on
    // it, so editbar.js keeps the rest (emoji, ...).
    if (EDIT_BAR_HYBRID_ACTS.indexOf(act) === -1) return;
    e.stopPropagation();
    switch (act) {
      case "layout":
        if (NB.layoutEditor) NB.layoutEditor.open({ from: "bar" });
        break;
      case "revert":
        void revert();
        break;
      case "bold":   execCommand("bold"); break;
      case "italic": execCommand("italic"); break;
      case "strike": execCommand("strikeThrough"); break;
      case "code":   execCommand("code"); break;  // inline code via execCommand may be limited
      case "todo":   toggleTodoInline(); break;
      case "h1":     wrapBlock("h1"); break;
      case "h2":     wrapBlock("h2"); break;
      case "h3":     wrapBlock("h3"); break;
      case "h4":     wrapBlock("h4"); break;
      case "h5":     wrapBlock("h5"); break;
      case "h6":     wrapBlock("h6"); break;
      case "ul":     toggleList("ul"); break;
      case "ol":     toggleList("ol"); break;
      case "task":   toggleTask(); break;
      case "quote":  toggleQuote(); break;
      case "link":
        // Route through the guarded hybrid link flow (create / href-update
        // / unwrap + scheme allowlist), so the toolbar cannot set a
        // javascript:/data: href the Mod+K path refuses.
        linkAction();
        break;
      case "image": {
        const url = prompt("Image URL:", "https://");
        if (url) execCommand("insertImage", url);
        break;
      }
      case "codeblock": {
        const pre = document.createElement("pre");
        const code = document.createElement("code");
        const sel = window.getSelection();
        const text = sel && sel.rangeCount ? sel.toString() : "code";
        code.textContent = text;
        pre.appendChild(code);
        beginCreationUndoStep();
        document.execCommand("insertHTML", false, pre.outerHTML);
        onContentChange({ snapshotNow: true });
        break;
      }
      case "example-block": {
        // The edit bar's items carry the exact example label in
        // data-example; several mermaid examples share one fence.
        const examples = (NB.blocks && NB.blocks.examples) ? NB.blocks.examples() : [];
        const ex = examples.find((item) => item.label === btn.dataset.example);
        if (ex) insertExampleBlock(ex.lang, ex.source);
        break;
      }
      case "hr": {
        const hr = document.createElement("hr");
        document.execCommand("insertHTML", false, hr.outerHTML);
        onContentChange();
        break;
      }
      case "table": {
        const html = '<table><thead><tr><th>Column 1</th><th>Column 2</th></tr></thead>' +
          '<tbody><tr><td>cell</td><td>cell</td></tr></tbody></table>';
        document.execCommand("insertHTML", false, html);
        onContentChange();
        break;
      }
      case "list-move-up":
        moveItemBySelection("up");
        break;
      case "list-move-down":
        moveItemBySelection("down");
        break;
      case "table-row-up":
        moveRowBySelection("up");
        break;
      case "table-row-down":
        moveRowBySelection("down");
        break;
      case "table-col-left-move":
        moveColBySelection("left");
        break;
      case "table-col-right-move":
        moveColBySelection("right");
        break;
      case "table-col-align":
        cycleColAlign(getCellFromSelection());
        break;
      case "table-row-above": {
        const row = getRowFromSelection();
        if (row) insertRow(row, "above");
        break;
      }
      case "table-row-below": {
        const row = getRowFromSelection();
        if (row) insertRow(row, "below");
        break;
      }
      case "table-row-delete": {
        const row = getRowFromSelection();
        if (row) deleteRow(row);
        break;
      }
      case "table-col-left": {
        const cell = getCellFromSelection();
        if (cell) insertCol(cell, "left");
        break;
      }
      case "table-col-right": {
        const cell = getCellFromSelection();
        if (cell) insertCol(cell, "right");
        break;
      }
      case "table-col-delete": {
        const cell = getCellFromSelection();
        if (cell) deleteCol(cell);
        break;
      }
      case "table-header": {
        const table = getTableFromSelection();
        if (table) toggleHeaderRow(table);
        break;
      }
      case "table-delete": {
        const table = getTableFromSelection();
        if (table) deleteTable(table);
        break;
      }
      case "undo": undo(); break;
      case "redo": redo(); break;
      case "clear": clearFormatting(); break;
      // Save / Close / Preview are handled by their own listeners.
    }
    /* A bar-menu row took focus when the menu opened; hand it back to the
     * page with the saved caret so typing continues in the note. */
    if (!viewerContentEl.contains(document.activeElement)) {
      ensureEditorSelection();
      viewerContentEl.focus({ preventScroll: true });
    }
  }

  /* Copy the current selection to the clipboard. Tries the async
   * Clipboard API first (navigator.clipboard.writeText), falling back
   * to document.execCommand("copy"). Either way the user's selection
   * stays intact so a subsequent Paste re-inserts at the cursor. */

  // How long doPastePlain's one-shot interceptor waits for the native
  // paste event that execCommand("paste") should raise. If nothing
  // arrives in this window (engine without execCommand, gesture check
  // refused), the listener is dropped so it cannot fire on a later,
  // unrelated native paste. Generous enough for a real browser's paste
  // round-trip, short enough not to outlive the editing session.
  const PASTE_PLAIN_TIMEOUT_MS = 1000;

  // Presentational/executable markup that must never enter the live note
  // from a paste. Attributes outside these allowlists (style, class, id,
  // data-*) are dropped too: hybrid saves through Turndown, which discards
  // them anyway, and until the save they make the pasted block look
  // different from the note around it. This is the hybrid-vs-preview
  // divergence a rich paste used to cause.
  const PASTE_DROP_TAGS = new Set([
    "SCRIPT", "STYLE", "NOSCRIPT", "IFRAME", "OBJECT", "EMBED",
    "LINK", "META", "BASE", "FORM", "TEMPLATE",
    // Foreign content reports lower-case tagName values, so the namespace
    // roots are dropped wholesale rather than sanitized element by element.
    "SVG", "MATH", "FOREIGNOBJECT",
  ]);
  const PASTE_ALLOWED_ATTRS = {
    A: new Set(["href", "title"]),
    IMG: new Set(["src", "alt", "title", "width", "height"]),
    INPUT: new Set(["type", "checked"]),
  };
  const PASTE_HTML_MAX_CHARS = 512 * 1024;
  const PASTE_MAX_NODES = 5000;
  const PASTE_MAX_DEPTH = 100;
  let plainPastePending = false;

  function pastedTagName(node) {
    return String((node && (node.localName || node.tagName)) || "")
      .toUpperCase();
  }

  /* A pasted image may only fetch over http(s); `data:`, `file:`, and
   * `blob:` are not note content. */
  function pastedImageUrlIsSafe(raw) {
    if (!raw) return false;
    const decoded = decodeHtmlEntities(raw);
    if (/[\s\u0000-\u001f]/.test(decoded)) return false;
    const cleaned = decoded.replace(/[\u0000-\u001f]+/g, "");
    let resolved;
    try {
      resolved = new URL(cleaned, window.location.href);
    } catch (_) {
      return false;
    }
    return resolved.protocol === "http:" || resolved.protocol === "https:";
  }

  async function doCopy() {
    const sel = window.getSelection();
    const text = sel && sel.rangeCount ? sel.toString() : "";
    if (!text) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try { await navigator.clipboard.writeText(text); }
      catch (_) { try { document.execCommand("copy"); } catch (__) {} }
    } else {
      try { document.execCommand("copy"); } catch (_) {}
    }
    viewerContentEl.focus();
  }

  /* Paste from the clipboard at the caret. The async Clipboard API is
   * the primary path: document.execCommand("paste") is deprecated,
   * unimplemented in engines like jsdom, and silently no-ops there --
   * which left the context menu's Paste dead. The API keeps working
   * from a click handler (its permission, if any, was already granted
   * for the same origin by earlier Copy use); if it is missing or
   * refuses (denied permission, insecure context), fall back to the
   * native execCommand paste so a granted browser still pastes rich
   * content exactly as before. */
  async function doPaste() {
    restoreCaret();
    if (navigator.clipboard && navigator.clipboard.readText) {
      try {
        const text = await navigator.clipboard.readText();
        if (text) { insertTextAtCaret(text); applyCategoryRulesAtCaret(); }
      } catch (_) {
        try { document.execCommand("paste"); } catch (__) {}
      }
    } else {
      try { document.execCommand("paste"); } catch (_) {}
    }
    onContentChange();
  }

  /* Paste from the clipboard as plain text, stripping any formatting.
   * Triggers a native paste via execCommand("paste") (runs in the user
   * gesture, no permission prompt) but intercepts the resulting paste
   * event and inserts only the plain-text representation, so rich HTML
   * (bold, links, etc.) never survives. The interceptor is a ONE-SHOT
   * listener and is removed both when it fires AND on a short timer:
   * execCommand("paste") can fail to raise a paste event at all
   * (unsupported/ignored), and the old code removed the listener only
   * inside the handler -- every failed paste leaked another one, so a
   * later native Ctrl+V would have inserted the text once per leak. */
  function doPastePlain() {
    restoreCaret();
    plainPastePending = true;
    const handler = (e) => {
      plainPastePending = false;
      clearTimeout(cleanup);
      viewerContentEl.removeEventListener("paste", handler);
      e.preventDefault();
      const text = e.clipboardData ? e.clipboardData.getData("text/plain") : "";
      if (text) { insertTextAtCaret(text); applyCategoryRulesAtCaret(); }
      onContentChange();
    };
    // Belt to the handler's braces: if no paste event ever arrives, drop
    // the interceptor so it cannot fire on some later, unrelated paste.
    const cleanup = setTimeout(() => {
      plainPastePending = false;
      viewerContentEl.removeEventListener("paste", handler);
    }, PASTE_PLAIN_TIMEOUT_MS);
    viewerContentEl.addEventListener("paste", handler, { once: true });
    try { document.execCommand("paste"); } catch (_) {}
  }

  /* The <pre> that holds `range`, or null. A fence is the one place
   * where a newline is source text rather than DOM structure: it must
   * stay a literal "\n" inside <code>, not a <br> or a new block. */
  function fenceAtRange(range) {
    if (!range) return null;
    let node = range.startContainer;
    if (node.nodeType === Node.TEXT_NODE) node = node.parentNode;
    if (!node || !node.closest) return null;
    const pre = node.closest("pre");
    if (!pre || !viewerContentEl.contains(pre)) return null;
    return pre.contains(range.endContainer) ? pre : null;
  }

  /* The raw (not opened) fence that holds `range`, or null. A fence created
   * by the ``` rule or an Insert action is a bare <pre><code> inside the
   * note root until it is clicked; paste and Enter/Tab edit it through the
   * insertion helpers below, never through the clicked-editor path. */
  function rawFenceAtRange(range) {
    if (!range) return null;
    let node = range.startContainer;
    if (node.nodeType === Node.TEXT_NODE) node = node.parentNode;
    if (!node || !node.closest) return null;
    const pre = node.closest("pre");
    if (!pre || !viewerContentEl.contains(pre)) return null;
    if (pre.classList.contains(PLUGIN_EDITING_CLASS)) return null;
    if (pre.closest("[contenteditable=\"false\"]")) return null;
    if (PLUGIN_CONTAINER_SELECTOR && pre.closest(PLUGIN_CONTAINER_SELECTOR)) return null;
    if (pre.closest("[" + ATOMIC_BLOCK_MARKER + "]")) return null;
    let code = null;
    for (const child of pre.children) {
      if (child.tagName !== "CODE") continue;
      if (code) return null;
      code = child;
    }
    if (!code) return null;
    if (!pre.contains(range.endContainer)) return null;
    if (!range.collapsed &&
        (!code.contains(range.startContainer) ||
         !code.contains(range.endContainer))) return null;
    return { pre, code };
  }

  function rawFenceSelection() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    return rawFenceAtRange(sel.getRangeAt(0));
  }

  /* The point just past `code`'s content, ignoring the caret <br> artifact
   * a freshly created empty fence carries. */
  function rawFenceEndOfCode(code) {
    let lastText = null;
    for (const child of code.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) lastText = child;
    }
    if (lastText) return { node: lastText, offset: lastText.nodeValue.length };
    const br = code.querySelector("[" + CARET_BR_ATTR + "]");
    if (br) {
      return { node: code, offset: Array.prototype.indexOf.call(code.childNodes, br) };
    }
    return { node: code, offset: code.childNodes.length };
  }

  /* Insert plain text into a raw fence's <code> as a text node, newlines
   * kept as source text. Pure DOM: raw-fence undo is hybrid's snapshot
   * history, so native undo is not needed, and no engine's insertHTML /
   * insertText whitespace rules can reshape the text. */
  function insertRawFenceText(code, text) {
    if (!code) return false;
    const source = String(text == null ? "" : text).replace(/\r\n?/g, "\n");
    if (!source) return false;
    const sel = window.getSelection();
    if (!sel) return false;
    let range = sel.rangeCount ? sel.getRangeAt(0) : null;
    if (!range || !code.contains(range.startContainer) ||
        !code.contains(range.endContainer)) {
      const end = rawFenceEndOfCode(code);
      range = document.createRange();
      range.setStart(end.node, end.offset);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    range.deleteContents();
    const node = document.createTextNode(source);
    range.insertNode(node);
    code.querySelectorAll("[" + CARET_BR_ATTR + "]").forEach((br) => br.remove());
    const after = document.createRange();
    after.setStart(node, source.length);
    after.collapse(true);
    sel.removeAllRanges();
    sel.addRange(after);
    return true;
  }

  /* Insert plain text into an opened fence's <code> with its newlines
   * intact. execCommand("insertText") splits a multi-line paste into sibling
   * <code> elements in Chromium; only the first one is inside the fence
   * source, so everything after the first newline was lost on save.
   * insertHTML keeps the text in one node and stays on the native undo
   * stack (plain Range insertion would not be undoable). A raw "\n" is
   * preserved by <pre> and read back by turndown. */
  function insertTextIntoFence(pre, text) {
    const code = pre.querySelector("code");
    if (!code) return false;
    const sel = window.getSelection();
    if (!sel) return false;
    let range = sel.rangeCount ? sel.getRangeAt(0) : null;
    if (!range || !code.contains(range.startContainer) ||
        !code.contains(range.endContainer)) {
      range = document.createRange();
      range.selectNodeContents(code);
      range.collapse(false);
    }
    sel.removeAllRanges();
    sel.addRange(range);
    const source = String(text).replace(/\r\n?/g, "\n");
    const html = source
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
    try {
      if (document.execCommand &&
          document.execCommand("insertHTML", false, html)) return true;
    } catch (_) {}
    range.deleteContents();
    const node = document.createTextNode(source);
    range.insertNode(node);
    const after = document.createRange();
    after.setStartAfter(node);
    after.collapse(true);
    sel.removeAllRanges();
    sel.addRange(after);
    return true;
  }

  /* Insert `text` at the caret as PLAIN content, then place the caret
   * AFTER the inserted content. We can't use setStartAfter(node)
   * directly because browsers merge an adjacent text node, detaching
   * `node` and breaking the range. Instead we locate the text node that
   * now holds the end of the range and set the caret to its end.
   *
   * Multi-line text is inserted with <br> between the lines: a single
   * text node with raw newlines renders as ONE run-together line in the
   * DOM (HTML collapses the whitespace), so a multi-line plain paste
   * would visibly lose its line structure. <br> is exactly what the
   * contentEditable itself produces for a line break, and what turndown
   * round-trips back to a Markdown hard break. Inside a fence, where
   * newlines are source text, the raw text node is used instead. */
  function insertTextAtCaret(text) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    const rawFence = rawFenceAtRange(range);
    if (rawFence) {
      if (insertRawFenceText(rawFence.code, text)) return;
      return;
    }
    const fence = fenceAtRange(range);
    if (fence && insertTextIntoFence(fence, text)) return;
    range.deleteContents();
    const lines = String(text).split(/\r\n?|\n/);
    // One fragment, inserted once, so the nodes land in document order.
    // (Repeated range.insertNode() at the same start pushes each new
    // node BEFORE the previous one, interleaving the lines with the
    // surrounding text.)
    const frag = document.createDocumentFragment();
    let last = null;
    lines.forEach((line, i) => {
      if (i) frag.appendChild(document.createElement("br"));
      last = document.createTextNode(line);
      frag.appendChild(last);
    });
    range.insertNode(frag);
    // Place the caret after the pasted content. setStartAfter(last)
    // would be it, but engines merge adjacent text nodes on insert and
    // can detach `last`; instead re-find the node that now holds the
    // caret position (the last pasted text node, merged or not) and put
    // the caret at ITS end -- engine-independent.
    let caretNode = last;
    let caretOffset = (last.nodeValue || "").length;
    if (!last.parentNode) {
      // `last` was merged into a sibling; the merged node is the one
      // right after the insert boundary. The caret goes to the end of
      // that merged text node -- locate it from the range's end.
      const endContainer = range.endContainer;
      if (endContainer.nodeType === Node.ELEMENT_NODE) {
        const child = endContainer.childNodes[range.endOffset - 1] ||
          endContainer.lastChild;
        if (child && child.nodeType === Node.TEXT_NODE) {
          caretNode = child;
          caretOffset = child.textContent.length;
        } else {
          caretNode = endContainer;
          caretOffset = range.endOffset;
        }
      } else {
        caretNode = endContainer;
        caretOffset = range.endOffset;
      }
    }
    const newRange = document.createRange();
    newRange.setStart(caretNode, caretOffset);
    newRange.collapse(true);
    sel.removeAllRanges();
    sel.addRange(newRange);
  }

  /* Strip everything the Markdown round trip cannot keep. The live DOM is
   * the one the user sees until the save, so a pasted `style="background:
   * white;color:#1f2330"` from another theme would paint a foreign box in
   * the note even though Turndown would drop it from the file. */
  function sanitizePastedNode(node, depth) {
    if (node.nodeType === Node.TEXT_NODE) return;
    if (node.nodeType !== Node.ELEMENT_NODE) { node.remove(); return; }
    const level = depth || 0;
    if (level > PASTE_MAX_DEPTH) { node.remove(); return; }
    const tag = pastedTagName(node);
    if (PASTE_DROP_TAGS.has(tag)) { node.remove(); return; }
    // The note has no form controls except task checkboxes. A clipboard
    // serializer may omit the implicit `type` on a checkbox; treat a
    // type-less input as one rather than dropping the checkbox and
    // leaving a plain bullet behind.
    if (tag === "INPUT") {
      const type = String(node.getAttribute("type") || "").toLowerCase();
      if (!type) node.setAttribute("type", "checkbox");
      else if (type !== "checkbox") { node.remove(); return; }
    }
    // A copied category row carries its marker span and item attribute;
    // preserve them so the pasted row stays a category when `apply` runs
    // over the pasted items. Everything else in the span is rebuilt.
    const isCategorySpan = tag === "SPAN" &&
      node.getAttribute("data-nb-list-category") === "1";
    const isCategoryLi = tag === "LI" && node.hasAttribute("data-nb-category");
    if (isCategorySpan) {
      node.setAttribute("data-nb-list-category", "1");
      node.setAttribute("class", "nb-list-category-title");
      Array.from(node.attributes).forEach((attr) => {
        if (attr.name === "data-nb-list-category" || attr.name === "class") return;
        node.removeAttribute(attr.name);
      });
    } else if (isCategoryLi) {
      node.setAttribute("data-nb-category", "1");
      Array.from(node.attributes).forEach((attr) => {
        if (attr.name === "data-nb-category") return;
        if (attr.name === "class" || attr.name === "id") {
          node.removeAttribute(attr.name);
          return;
        }
        const allowed = PASTE_ALLOWED_ATTRS[tag];
        if (!allowed || !allowed.has(attr.name.toLowerCase())) {
          node.removeAttribute(attr.name);
        }
      });
    } else {
      const allowed = PASTE_ALLOWED_ATTRS[tag];
      Array.from(node.attributes).forEach((attr) => {
        if (!allowed || !allowed.has(attr.name.toLowerCase())) {
          node.removeAttribute(attr.name);
        }
      });
    }
    if (tag === "A") {
      if (!isSafeLinkUrl(node.getAttribute("href"))) node.removeAttribute("href");
    }
    if (tag === "IMG") {
      if (!pastedImageUrlIsSafe(node.getAttribute("src"))) node.removeAttribute("src");
    }
    Array.from(node.children).forEach((child) => sanitizePastedNode(child, level + 1));
    // A wrapper Markdown cannot express -- a clipboard's theme <span>, a
    // <kbd>/<mark> from a web page -- is unwrapped to its text: a paste
    // writes no tag (Q9). The serializer keeps the AUTHORED form of these
    // same tags (Q21), so this is where the browser's own is removed.
    if (RAW_INLINE_TAGS.has(tag) && node.parentNode && !isCategorySpan) {
      node.replaceWith(...Array.from(node.childNodes));
    }
  }

  function markPastedTaskItem(li) {
    if (!li || pastedTagName(li) !== "LI") return;
    const box = li.querySelector(
      ':scope > input[type="checkbox"], :scope > p > input[type="checkbox"]');
    if (box) li.classList.add("task-list-item");
  }

  /* A paste into a task item should not leave a plain bullet among the
   * checkboxes, even when the clipboard lost the marker (a label-only copy
   * carries no input). Give a marker-less pasted clone an unchecked box. */
  function addPastedTaskMarker(li) {
    if (!li || pastedTagName(li) !== "LI") return;
    if (taskCheckboxOf(li)) return;
    li.classList.add("task-list-item");
    const host = listItemPrimaryHost(li) || li;
    host.insertBefore(makeTaskCheckbox(), host.firstChild);
    ensureListMarker(li);
  }

  /* The clipboard's top-level list items, cloned and sanitized. Nested
   * items travel inside their parent's clone, so the paste keeps the
   * source's list tree instead of flattening it. A fragment that carries
   * anything besides list items is left to the engine: claiming it would
   * silently drop the non-list part. */
  function pastedListItems(html) {
    const template = document.createElement("template");
    template.innerHTML = html;
    if (template.content.querySelectorAll("*").length > PASTE_MAX_NODES) {
      return [];
    }
    const topNodes = Array.from(template.content.childNodes).filter((node) => {
      if (node.nodeType === Node.TEXT_NODE) return node.nodeValue.trim() !== "";
      if (node.nodeType !== Node.ELEMENT_NODE) return false;
      return !PASTE_DROP_TAGS.has(pastedTagName(node));
    });
    if (!topNodes.length) return [];
    if (topNodes.some((node) => {
      const tag = pastedTagName(node);
      return tag !== "UL" && tag !== "OL" && tag !== "LI";
    })) return [];
    const all = Array.from(template.content.querySelectorAll("li"));
    const top = all.filter((li) => {
      let p = li.parentElement;
      while (p) {
        if (pastedTagName(p) === "LI") return false;
        p = p.parentElement;
      }
      return true;
    });
    return top.map((li) => {
      const clone = li.cloneNode(true);
      sanitizePastedNode(clone);
      markPastedTaskItem(clone);
      clone.querySelectorAll("li").forEach(markPastedTaskItem);
      return clone;
    });
  }

  /* Split `li` at the caret, returning the item that now carries the tail.
   * A task item's tail gets its own checkbox; a loose item's tail keeps a
   * paragraph wrapper so the split does not change the list's spacing. */
  function splitListItemAtCaret(li, range) {
    const loose = !!listItemPrimaryHost(li);
    const cb = taskCheckboxOf(li);
    const right = document.createElement("li");
    if (!loose && cb) {
      right.classList.add("task-list-item");
      const nextCb = makeTaskCheckbox();
      nextCb.checked = cb.checked;
      right.appendChild(nextCb);
    }
    const tail = document.createRange();
    try {
      tail.setStart(range.startContainer, range.startOffset);
      tail.setEnd(li, li.childNodes.length);
    } catch (_) {
      return null;
    }
    // A split at or before the marker would move the original checkbox
    // into the tail; adding another one above it would duplicate the box.
    if (cb && tail.intersectsNode(cb)) return null;
    right.appendChild(tail.extractContents());
    if (loose) {
      // A loose item keeps a paragraph wrapper on the tail. The new task
      // checkbox belongs INSIDE that paragraph, beside the text, not in a
      // paragraph of its own.
      wrapLeadingInlineRun(right);
      if (cb) {
        right.classList.add("task-list-item");
        let host = right.firstElementChild &&
          right.firstElementChild.tagName === "P" ? right.firstElementChild : null;
        if (!host) {
          host = document.createElement("p");
          right.insertBefore(host, right.firstChild);
        }
        const nextCb = makeTaskCheckbox();
        nextCb.checked = cb.checked;
        host.insertBefore(nextCb, host.firstChild);
      }
    }
    li.after(right);
    ensureListMarker(right);
    return right;
  }

  function wrapLeadingInlineRun(li) {
    const inline = [];
    let node = li.firstChild;
    while (node && !isListItemBlockChild(node)) {
      const next = node.nextSibling;
      inline.push(node);
      node = next;
    }
    if (!inline.length) return;
    const p = document.createElement("p");
    inline.forEach((n) => p.appendChild(n));
    li.insertBefore(p, li.firstChild);
  }

  /* Give a pasted item the target list's tight/loose shape. A mixed list
   * would re-render loose after the save, so the live DOM and the preview
   * would disagree until the next hybrid entry. */
  function matchListItemShape(li, loose) {
    if (!li || pastedTagName(li) !== "LI") return;
    if (!!listItemPrimaryHost(li) === loose) return;
    if (loose) {
      wrapLeadingInlineRun(li);
      return;
    }
    // A tight item cannot hold multiple paragraphs; unwrap only a single
    // paragraph item with no other block children and leave a genuinely
    // multi-paragraph item loose.
    const paragraphs = Array.from(li.children).filter((child) => child.tagName === "P");
    if (paragraphs.length !== 1) return;
    if (listItemBlockChildren(li).length) return;
    const p = paragraphs[0];
    while (p.firstChild) li.insertBefore(p.firstChild, p);
    p.remove();
  }

  /* Insert pasted items as siblings of `targetLi`: above it at the content
   * start, below it at the content end, between the two halves mid-item,
   * and in place of an empty placeholder item. The browser's own splice
   * would instead nest a pasted <ul> inside the target item, which is the
   * indentation a copy from another list used to gain in hybrid mode. */
  function insertPastedListItems(targetLi, clones, range) {
    if (!clones.length) return false;
    const list = targetLi.parentElement;
    if (!list) return false;
    const last = clones[clones.length - 1];
    const loose = !!listItemPrimaryHost(targetLi);
    const targetTask = !!taskCheckboxOf(targetLi);
    clones.forEach((clone) => {
      matchListItemShape(clone, loose);
      if (targetTask) addPastedTaskMarker(clone);
    });
    // An empty task item is a placeholder too: its checkbox is a marker,
    // not content, so isEmptyListItem() alone would miss it.
    const emptyTask = !!taskCheckboxOf(targetLi) &&
      targetLi.textContent.replace(/\u200B/g, "").trim() === "";
    if (isEmptyListItem(targetLi) || emptyTask) {
      targetLi.replaceWith(...clones);
    } else {
      let ref;
      if (caretAtListItemStart(targetLi, range)) {
        ref = targetLi;
      } else if (caretAtListItemContentEnd(targetLi, range)) {
        ref = targetLi.nextSibling;
      } else {
        const right = splitListItemAtCaret(targetLi, range);
        // A caret parked before the item's marker still pastes below the
        // item rather than dropping the clipboard.
        ref = right ? right : targetLi.nextSibling;
      }
      clones.forEach((clone) => list.insertBefore(clone, ref));
    }
    if (NB.listCategories) NB.listCategories.apply(list);
    viewerContentEl.focus();
    ensureListMarker(last);
    enableCheckboxes();
    setSelectionToRange(listItemCaretRange(last, true));
    return true;
  }

  /* Native Ctrl+V in the note body. Only a paste of list items whose
   * caret is already inside a list item is claimed: ordinary text, links,
   * images, and tables keep the engine's own insertion. The clipboard's
   * HTML is rebuilt into clean <li> siblings, so neither the source's
   * inline styles nor its <ul> wrapper can leak into the live view. */
  function onPaste(e) {
    if (!active || plainPastePending || !e.clipboardData) return;
    const target = e.target;
    if (target && target.closest &&
        (target.closest(".hybrid-lang-pill") ||
         target.closest("pre.hybrid-plugin-editing"))) return;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    if (!viewerContentEl.contains(range.startContainer) ||
        !viewerContentEl.contains(range.endContainer)) return;
    // A raw fence takes plain text with its newlines; the opened fence's
    // own listener already handled that case and stopped propagation.
    const rawFence = rawFenceAtRange(range);
    if (rawFence) {
      e.preventDefault();
      const text = e.clipboardData.getData("text/plain");
      if (text && insertRawFenceText(rawFence.code, text)) onContentChange();
      return;
    }
    if (!sel.isCollapsed) return;
    const html = e.clipboardData.getData("text/html");
    if (!html || html.length > PASTE_HTML_MAX_CHARS) return;
    // A cheap pre-parse bound: a fragment with more tags than the node
    // budget cannot be inserted anyway, so do not hand a pathological tree
    // to the parser first.
    if ((html.match(/</g) || []).length > PASTE_MAX_NODES) return;
    const clones = pastedListItems(html);
    if (!clones.length) return;
    let node = range.startContainer;
    if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
    const li = node && node.closest ? node.closest("li") : null;
    if (!li || !viewerContentEl.contains(li) || li.closest("table")) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (insertPastedListItems(li, clones, range)) onContentChange();
  }

  /* Insert `emoji` at the saved caret as a plain text node. The emoji
   * picker is a toolbar dropdown, so its search box has already moved
   * focus out of the editable region; `savedEmojiRange` (captured in
   * onEditBarClick) is the only record of where the caret was. */
  function insertEmojiAtSavedRange(emoji) {
    if (savedEmojiRange) {
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(savedEmojiRange);
    }
    const s = window.getSelection();
    if (!s || !s.rangeCount) return;
    const range = s.getRangeAt(0);
    range.deleteContents();
    const node = document.createTextNode(emoji);
    range.insertNode(node);
    // Leave the caret AFTER the emoji so the user can keep typing.
    const after = document.createRange();
    after.setStartAfter(node);
    after.collapse(true);
    s.removeAllRanges();
    s.addRange(after);
    savedEmojiRange = null;
    onContentChange();
  }

  /* The emoji grid is rebuilt on every picker render, so its clicks are
   * delegated here. The panel sits in the edit bar, which hybrid already
   * listens to in the capture phase -- but the grid buttons are not
   * [data-act], so onEditBarClick ignores them; this is the handler that
   * turns one into an insertion. */
  function onEmojiPanelClick(e) {
    if (!active) return;
    const btn = e.target.closest("button[data-emoji]");
    if (!btn) return;
    // Stop here so editbar.js's own panel listener does not also insert via
    // CodeMirror; hybrid owns the insertion. The panel is closed explicitly
    // because that listener is the one that normally closes it.
    e.stopPropagation();
    insertEmojiAtSavedRange(btn.dataset.emoji);
    if (NB.editbar && NB.editbar.closeEmoji) NB.editbar.closeEmoji();
  }

  /* Restore focus + the caret captured when the context menu opened,
   * so a paste lands at the right-click position. Clicking a menu item
   * moves focus to the button, which would otherwise lose the caret. */
  function restoreCaret() {
    viewerContentEl.focus();
    const sel = window.getSelection();
    if (savedRange) {
      sel.removeAllRanges();
      sel.addRange(savedRange);
    }
  }

  /* --- dirty tracking -------------------------------------------- */

  let dirty = false;
  let restoring = false;

  /* Mark the session dirty at the instant the DOM changes. The save and
   * exit paths read `dirty` and `editGeneration`, so they must not wait
   * for the debounced onContentChange() UI pass: a Close click that lands
   * inside that debounce saw a clean session, skipped the write, and let
   * exit() re-render the cache over the edit. onContentChange() calls
   * this too; editGeneration is a change counter, so a second bump for
   * the same edit is harmless. */
  function markDirty() {
    dirty = true;
    editGeneration += 1;
  }

  function onContentChange(opts) {
    // A toolbar/paste insert can introduce a bare <hr>; give it the hybrid
    // line before anything snapshots or serializes the DOM. Idempotent and
    // cheap (direct children only).
    if (active) wrapRules();
    // Keep the layout entry's disabled reason current after an edit.
    if (NB.layoutEditor && NB.layoutEditor.syncEntry) {
      NB.layoutEditor.syncEntry();
    }
    // The debounced UI pass that follows a keystroke is already dirty; a
    // second generation bump would make a Ctrl+S inside the 50 ms window
    // look like "typed during the POST" and defer the I10 check.
    if (!opts || !opts.alreadyDirty) markDirty();
    // The debug pane tracks every content change, including the passes
    // that follow a save (the dirty guard below would skip those).
    scheduleDebugRefresh();
    // Repaint the spelling underline here, not in scheduleSnapshot: the
    // undo/redo path skips the snapshot (restoring) but still changes the
    // DOM, and every innerHTML replacement invalidates every range.
    if (NB.spellcheck) NB.spellcheck.refresh();
    // A save can reset the flag before this timer fires; in that case the
    // UI must not re-mark the tab dirty with no write behind it.
    if (!dirty) return;
    syncSaveBtnVisibility();
    closeEditBtn.classList.add("unsaved");
    NB.evt.emit("viewer:dirty-changed", { path: activePath, dirty: true });
    armAutosave();
    // A spelling fix commits the pre-fix DOM first (fixWord), so its own
    // change must not be folded into the typing before it.
    if (opts && opts.snapshotNow) pushSnapshot();
    else scheduleSnapshot();
  }

  function isDirty() { return dirty; }

  /* Phone has no keyboard shortcut for Save, so the phone edit strip keeps
   * it visible even on a clean session; desktop shows it only when dirty.
   * Hidden whenever hybrid is inactive (enter/exit run this too). Revert
   * stays visible for the whole hybrid session; enter/exit own its hidden
   * state. */
  function syncSaveBtnVisibility() {
    if (saveBtn) saveBtn.hidden = !(active && (isPhoneMode() || dirty));
  }

  /* Reset dirty after save. */
  function resetDirty() {
    dirty = false;
    clearAutosaveTimers();
    syncSaveBtnVisibility();
    closeEditBtn.classList.remove("unsaved");
    NB.evt.emit("viewer:dirty-changed", { path: activePath, dirty: false });
  }

  /* --- undo / redo history ---------------------------------------
   * Structural edits in hybrid mode (Shift+Enter, a list transform, a
   * table row insert, ...) mutate the DOM directly, so the browser's
   * native undo stack never records them -- Ctrl+Z would skip straight
   * past a Shift+Enter. Hybrid therefore keeps its own linear history
   * of DOM snapshots. Every change (typed or structural) pushes a
   * snapshot, coalesced for typing so a word is one undo step, and
   * Ctrl+Z / Ctrl+Shift+Z (Ctrl+Y) walk it. The caret is stored as a
   * top-level block index so it returns near where it was. */
  const HISTORY_LIMIT = 100;
  const HISTORY_COALESCE_MS = 400;
  let history = [];
  let historyIndex = -1;
  let historyTimer = null;

  function captureCaret() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    let node = sel.getRangeAt(0).startContainer;
    if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
    if (!node || !viewerContentEl.contains(node)) return null;
    let top = node;
    while (top && top.parentElement !== viewerContentEl) top = top.parentElement;
    const index = top
      ? Array.prototype.indexOf.call(viewerContentEl.children, top) : -1;
    return { index: index };
  }

  function pushSnapshot() {
    if (!active) return;
    finalizeListCategories();
    // Every snapshot funnels through here, so clearing the transient
    // table-select rectangle first guarantees no snapshot can capture a
    // .nb-ts-* class and no restore can resurrect one.
    if (NB.tableSelect && NB.tableSelect.clear) NB.tableSelect.clear();
    const html = viewerContentEl.innerHTML;
    // A repeated push of the identical state (a structural edit's own
    // input debounce, a second post-creation schedule) is the same undo
    // step, not a new one.
    if (historyIndex >= 0 && history[historyIndex] &&
        history[historyIndex].html === html) {
      return;
    }
    if (historyIndex < history.length - 1) {
      history = history.slice(0, historyIndex + 1);
    }
    history.push({ html: html, caret: captureCaret() });
    if (history.length > HISTORY_LIMIT) history.shift();
    historyIndex = history.length - 1;
  }

  function scheduleSnapshot() {
    if (!active || restoring) return;
    clearTimeout(historyTimer);
    historyTimer = setTimeout(() => {
      historyTimer = null;
      pushSnapshot();
    }, HISTORY_COALESCE_MS);
  }

  function resetHistory() {
    clearTimeout(historyTimer);
    historyTimer = null;
    history = [];
    historyIndex = -1;
    if (active) pushSnapshot();
  }

  function restoreSnapshot(state) {
    if (!state) return;
    viewerContentEl.innerHTML = state.html;
    // A snapshot taken before this change, or a rule restored as a bare
    // <hr>, gets its hybrid line back.
    wrapRules();
    enableCheckboxes();
    addListPlaceholders();
    // A snapshot may have been taken while a fence was being edited.
    // innerHTML rebuilds the <pre> without its listeners and pill, so
    // re-wire it here: without this, undo restores an editable-looking
    // fence that can never commit (blur and Esc both no-op).
    viewerContentEl.querySelectorAll("pre.hybrid-plugin-editing").forEach((pre) => {
      const code = pre.querySelector("code");
      if (!code) return;
      pre.setAttribute("contenteditable", "true");
      wireCommit(pre);
      // innerHTML carries the pill's value ATTRIBUTE, but the chip's
      // value is a property, so the restored chip is blank and its
      // listeners are gone. Rebuild it from the stored language.
      const oldPill = pre.querySelector(".hybrid-lang-pill");
      if (oldPill) oldPill.remove();
      addLanguagePill(pre, code);
    });
    const child = state.caret ? viewerContentEl.children[state.caret.index] : null;
    if (child) {
      if (child.matches("pre.hybrid-plugin-editing")) {
        // Do not put the caret inside the restored editor: the fence
        // chord guard would route the next Ctrl+Z to the browser's empty
        // native undo, stalling hybrid history. Land beside it instead;
        // the fence stays wired and clicking it resumes editing.
        viewerContentEl.focus();
        const next = caretHostBeside(child, 1);
        const host = next || caretHostBeside(child, -1);
        if (host) {
          caretToEdge(host, !next);
        } else {
          const p = document.createElement("p");
          p.setAttribute("data-hybrid-caret", "1");
          child.after(p);
          caretToStart(p);
        }
      } else {
        const r = document.createRange();
        r.selectNodeContents(child);
        r.collapse(false);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
      }
    }
    // innerHTML reparses the snapshot and collapses adjacent root text
    // nodes, so the root aux count drops without a user edit; re-seat the
    // aux baseline (blockHashes stays stale so duplicate-key identity is
    // deliberately unavailable and ambiguous duplicates still refuse).
    rebaseRootAux();
    // Mark dirty but do NOT schedule a new snapshot: the state we just
    // restored is already in the history, and pushing it again would
    // make the next undo jump forward instead of back.
    restoring = true;
    onContentChange();
    restoring = false;
  }

  function undo() {
    if (!active) return;
    if (historyTimer) { clearTimeout(historyTimer); historyTimer = null; pushSnapshot(); }
    if (historyIndex <= 0) return;
    historyIndex -= 1;
    restoreSnapshot(history[historyIndex]);
  }

  function redo() {
    if (!active) return;
    if (historyTimer) { clearTimeout(historyTimer); historyTimer = null; pushSnapshot(); }
    if (historyIndex >= history.length - 1) return;
    historyIndex += 1;
    restoreSnapshot(history[historyIndex]);
  }

  /* --- autosave --------------------------------------------------
   * Silent save once the user stops interacting. WYSIWYG is a
   * word-processor mental model, so the note saves itself after a quiet
   * period (cfg.autosaveDelay, default 5 s) with no keyboard or mouse
   * activity. Typing, moving the mouse, scrolling, or touching anywhere
   * in the page restarts that quiet period. A 60 s hard cap saves a
   * continuously dirty note even if the user never goes quiet, and a
   * hidden tab saves immediately (see flushForHiddenTab).
   *
   * The timer is armed on the first edit after a clean state, not on
   * every keystroke; activity only pushes it back while the note is
   * dirty. Gated by cfg.autosave (Settings → General → "Autosave");
   * on by default.
   *
   * domToMarkdown() clones the whole DOM and runs turndown + the
   * mermaid/wavedrom/katex/viz round-trips, which is not free on a long
   * note -- one save per quiet period, not per keystroke. */
  const AUTOSAVE_DELAY_FALLBACK_S = 5;
  const AUTOSAVE_MAX_DIRTY_MS = 60000;
  // Upper bound on the save loop in onClose(). Each pass writes the bytes
  // serialized in the previous pass; a pass only exists because the user
  // typed while that POST was in flight. Three is enough for any human
  // typing rate and guarantees the exit terminates.
  const EXIT_SAVE_MAX_ATTEMPTS = 3;
  const AUTOSAVE_ACTIVITY_EVENTS = [
    "keydown", "mousemove", "mousedown", "pointerdown",
    "wheel", "touchstart", "touchmove", "scroll",
  ];
  const AUTOSAVE_PAUSED_NOTICE =
    "Autosave paused — this change can't be saved. Use Revert to discard it.";
  let autosaveTimer = null;
  let maxDirtyTimer = null;
  let autosaveInFlight = null;
  // One notice per poisoned serialization state: the timer re-arms on the
  // next interaction, and the user must not be toasted on every retry.
  let autosavePausedNotified = false;
  // Incremented on every content change. doSave() captures it before the
  // first await and only clears the dirty flag if it has not changed:
  // edits typed while the POST is in flight stay dirty and are written
  // by the next autosave instead of being marked clean and skipped.
  let editGeneration = 0;

  function autosaveEnabled() {
    return !!(NB.app && NB.app.getCfg && NB.app.getCfg().autosave);
  }

  function autosaveDelayMs() {
    const seconds = (NB.app && NB.app.getAutosaveDelay)
      ? NB.app.getAutosaveDelay()
      : AUTOSAVE_DELAY_FALLBACK_S;
    return seconds * 1000;
  }

  function clearAutosaveTimers() {
    clearTimeout(autosaveTimer);
    autosaveTimer = null;
    clearTimeout(maxDirtyTimer);
    maxDirtyTimer = null;
  }

  function armAutosave() {
    if (autosaveSuspended) return;
    if (!active || !dirty || !autosaveEnabled()) return;
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(flushAutosave, autosaveDelayMs());
    // The hard cap is armed once per dirty period and never pushed back
    // by activity, so a cursor that never stops moving cannot postpone
    // the save forever.
    if (!maxDirtyTimer) {
      maxDirtyTimer = setTimeout(flushAutosave, AUTOSAVE_MAX_DIRTY_MS);
    }
  }

  function suspendAutosave() {
    autosaveSuspended = true;
    clearAutosaveTimers();
  }

  async function flushAutosave() {
    clearAutosaveTimers();
    if (autosaveSuspended) return;
    if (!active || !dirty || !autosaveEnabled()) return;
    if (autosaveInFlight) return;   // exit()/save() settles this one first
    let md;
    try {
      md = domToMarkdown();
    } catch (err) {
      // Do not prompt from the background path; one toast tells the user
      // the save is stuck and Close offers the escape.
      console.warn("autosave failed:", err && err.message ? err.message : err);
      if (!autosavePausedNotified) {
        autosavePausedNotified = true;
        if (NB.app && NB.app.notify) NB.app.notify(AUTOSAVE_PAUSED_NOTICE);
      }
      return;
    }
    autosavePausedNotified = false;
    let saved = false;
    try {
      if (isNoOpMarkdown(md)) {
        // The DOM changed but the Markdown did not (a format toggle that
        // netted out). Nothing to write.
        resetDirty();
        return;
      }
      autosaveInFlight = doSave(md);
      await autosaveInFlight;
      saved = true;
    } catch (err) {
      // Autosave errors surface on the next manual save / exit; don't
      // interrupt the user mid-edit with an alert. Do not retry on a
      // timer -- the next interaction re-arms the idle save.
      console.warn("autosave failed:", err && err.message ? err.message : err);
    } finally {
      autosaveInFlight = null;
      // Edits that landed during the write leave dirty set (doSave's
      // generation guard). Give those bytes their own quiet period and
      // hard cap.
      if (saved && active && dirty) armAutosave();
    }
  }

  /* A hidden tab stops firing input/mouse events. Let any save that is
   * already in flight settle, then write the newest DOM before the page
   * can be frozen or closed. */
  async function flushForHiddenTab() {
    if (!document.hidden || !active || !dirty || !autosaveEnabled()) return;
    await awaitPendingAutosave();
    if (document.hidden && active && dirty && autosaveEnabled()) {
      await flushAutosave();
    }
  }

  document.addEventListener("visibilitychange", () => { void flushForHiddenTab(); });

  // Any keyboard or pointer activity restarts the quiet period. Capture
  // phase so scrolling inside the viewer's scroll container counts too.
  for (const type of AUTOSAVE_ACTIVITY_EVENTS) {
    document.addEventListener(type, armAutosave, { passive: true, capture: true });
  }

  /* Cancel a pending autosave (e.g. on exit / tab switch). Any flush
   * that is already mid-write is allowed to finish its await. */
  function cancelAutosave() {
    clearAutosaveTimers();
  }

  /* Settle an autosave that is already mid-write before an explicit
   * save starts. Without this the two POSTs race and the OLDER autosave
   * body can land last (over HTTP/2, or behind a slow first request),
   * leaving the file with stale content while the viewer cache holds
   * the newer markdown. Awaiting the flush here guarantees the explicit
   * save is the LAST write. */
  async function awaitPendingAutosave() {
    if (!autosaveInFlight) return;
    try { await autosaveInFlight; } catch (_) { /* logged by the flush */ }
  }

  /* --- input listener -------------------------------------------- */

  let inputDebounce = null;
  let inputRuleTimer = null;

  /* Arm the token that says the next input event is the keyboard's own.
   * Called from the note's keydown handler for every key that is not part
   * of a composition. The token is bounded by INPUT_ORIGIN_WINDOW_MS and
   * consumed by the input event it stands for. */
  function armInputOrigin(keyboard) {
    keyboardInputPending = keyboard;
    explicitEditPending = !keyboard;
    clearTimeout(inputOriginTimer);
    inputOriginTimer = setTimeout(clearInputOrigin, INPUT_ORIGIN_WINDOW_MS);
  }

  function markKeyboardInput() { armInputOrigin(true); }

  /* A paste or a drop is the user's explicit edit even when no chord
   * produced it, so its input event may still run the input rules. */
  function markExplicitEdit() { armInputOrigin(false); }

  function clearInputOrigin() {
    clearTimeout(inputOriginTimer);
    inputOriginTimer = null;
    keyboardInputPending = false;
    explicitEditPending = false;
  }

  /* Clear the one-shot expectation of a commit that follows compositionend. */
  function clearCompositionCommit() {
    clearTimeout(compositionCommitTimer);
    compositionCommitTimer = null;
    compositionCommitPending = false;
  }

  /* The input types iOS dictation reports, and only those. WebKit's command
   * path sends an empty inputType with null data, a programmatic dispatch
   * carries no type at all, and its streaming path sends plain insertText
   * with no keydown behind it. A replacement WITH a keydown behind it is a
   * keyboard edit (autocorrect, a spellcheck "Replace"), never dictation. */
  function isDictationInputType(type, keyboardEdit) {
    if (type === "" || type === null || type === undefined) return true;
    if (type === "insertReplacementText") return !keyboardEdit;
    if (type === "insertText" || type === "insertCompositionText") {
      return !keyboardEdit;
    }
    return false;
  }

  /* True while the note is receiving text the keyboard did not type: an
   * iOS dictation stream or an IME composition. WebKit locates each
   * revision by the caret and the text before it, so nothing may rewrite
   * the DOM or the selection while this holds. */
  function isNonKeyboardInput() {
    return active && (nonKeyboardInput || composing);
  }

  /* Leave the non-keyboard stream. A keyboard-originated input clears it in
   * onInput; focusout, an explicit save and the exit clear it here. */
  function endNonKeyboardInputStream() {
    nonKeyboardInput = false;
    clearInputOrigin();
  }

  /* iOS dictation fires no composition events, but an IME does: between
   * compositionstart and compositionend the engine owns the text, so an
   * input inside that window is not a keyboard edit either. */
  function onCompositionStart() {
    composing = true;
    clearInputOrigin();
  }

  function onCompositionEnd() {
    composing = false;
    endNonKeyboardInputStream();
    // Safari and Firefox report the commit AFTER compositionend, with
    // isComposing false and no keydown: expect that one input so it is not
    // mistaken for a dictated chunk. Chrome fires it first, while
    // `composing` is still true, which the stream path already covers.
    compositionCommitPending = true;
    clearTimeout(compositionCommitTimer);
    compositionCommitTimer = setTimeout(clearCompositionCommit,
      INPUT_ORIGIN_WINDOW_MS);
  }

  /* The root-text wrap a focusout asks for runs one task later. iOS can
   * report a focusout/blur as the dictation keyboard takes over, in the
   * middle of a stream: wrapping then would move the DOM the next chunk
   * inserts into. A beforeinput or an input arriving first cancels it, and
   * the wrap itself still refuses while composing or streaming. */
  function scheduleRootTextWrap() {
    clearTimeout(rootTextWrapTimer);
    rootTextWrapTimer = setTimeout(() => {
      rootTextWrapTimer = null;
      wrapDictatedRootText();
    }, 0);
  }

  function cancelRootTextWrap() {
    clearTimeout(rootTextWrapTimer);
    rootTextWrapTimer = null;
  }

  /* Focus left the note: no dictated chunk can target its caret any more,
   * so the stream ends and the bare root text it may have left gets the
   * block the saved bytes render as. A focus move between two nodes inside
   * the note (the language pill, a fence) is not leaving it. */
  function onNoteFocusOut(e) {
    if (!active) return;
    if (e && e.relatedTarget && viewerContentEl.contains(e.relatedTarget)) return;
    endNonKeyboardInputStream();
    // A composition cannot outlive the focus: leaving without a
    // compositionend (an engine that skips it on blur) would otherwise
    // keep every selection normalization off for the rest of the session.
    composing = false;
    clearCompositionCommit();
    scheduleRootTextWrap();
  }

  function onInput(e) {
    // contentEditable fires 'input' on every keystroke; we just mark dirty.
    // Live markdown input rules mutate the DOM (turn "1. " into a list,
    // "### " into a heading, ...). They must NOT run synchronously inside
    // the 'input' event: the browser's editing engine is still mid-operation
    // and reverts any DOM change we make here, so the transform would be
    // undone (the "1." vanishes). Defer to the next task, by which point
    // the browser has finished its own edit and the caret/block are stable.
    //
    // They must also not run for text the keyboard did not type. Dictation
    // arrives as a stream of insertText events with no keydown, and any
    // rewrite between two of them makes the next chunk land in the wrong
    // place -- so a non-keyboard stream gets no rule, and the stream flag
    // keeps every other write (selection, placeholder, wrap) off the DOM
    // until the next keyboard input, a focusout, a save or the exit.
    //
    // An input ends any deferred root-text wrap a focusout armed.
    cancelRootTextWrap();
    const fromKeyboard = keyboardInputPending;
    const fromExplicitEdit = explicitEditPending;
    clearInputOrigin();
    const compositing = composing || !!(e && e.isComposing);
    // The one-shot commit a compositionend promised, if this is it. Chrome
    // delivers it before compositionend (covered by `compositing`).
    const commitInput = compositionCommitPending && !compositing;
    if (!compositing) clearCompositionCommit();
    // An in-place plugin/code editor is a nested contenteditable island: it
    // owns its own text, so a keyboard edit there clears the stream but
    // does not run the note's rules.
    const nestedIsland = !!(e && e.target && e.target.closest &&
      (e.target.closest(".hybrid-lang-pill") ||
       e.target.closest("pre.hybrid-plugin-editing")));
    const inputType = e ? e.inputType : undefined;
    const keyboardEdit = !compositing &&
      (fromKeyboard || fromExplicitEdit || commitInput);
    // Only the dictation shapes start a stream. An unattributed structural
    // or formatting edit (execCommand's formatBold, insertImage, insertHTML,
    // a delete with no key) is neither: it runs no rule here and leaves the
    // stream state exactly as it was.
    const dictation = compositing || isDictationInputType(inputType, keyboardEdit);
    clearTimeout(inputRuleTimer);
    inputRuleTimer = null;
    if (keyboardEdit && !dictation) {
      nonKeyboardInput = false;
      if (!nestedIsland) {
        inputRuleTimer = setTimeout(() => {
          inputRuleTimer = null;
          if (!active) return;
          // A deleted box (or a pasted/removed wrapper) becomes a marker
          // removal / text cleanup here; edge caret slots are refreshed.
          normalizeTodoMarks(viewerContentEl);
          applyInputRules();
          if (applyCategoryRulesAtCaret()) onContentChange();
          // The browser's default Enter inside a list creates a new empty
          // <li> (no marker). Re-apply the zero-width-space placeholder so
          // the new item's marker renders too. Idempotent and cheap.
          addListPlaceholders();
        }, 0);
      }
    } else if (dictation) {
      nonKeyboardInput = true;
    }
    // Typing resumed: mark the session dirty NOW and restart the quiet
    // period. The UI pass (buttons, dirty event, snapshot) stays debounced
    // below, but the save/exit contract must never lag the DOM: a Close or
    // Save click inside the 50 ms window used to read a clean session and
    // drop the keystroke. armAutosave needs the dirty flag set first.
    markDirty();
    armAutosave();
    clearTimeout(inputDebounce);
    inputDebounce = setTimeout(() => onContentChange({ alreadyDirty: true }), 50);
  }

  /* beforeinput: the last line of defence for text typed at a rule's
   * leading edge. The keydown handler above usually opens the fresh line
   * first (and the browser then routes the text there), but some input
   * paths bypass it -- an IME commit, a synthetic insertion, an engine
   * that fires beforeinput without a matching printable keydown. Opening
   * the line HERE, before the engine performs the insertion, guarantees
   * the text can never land inside the block after the rule.
   *
   * Only plain text insertion is claimed: composition (IME) is left
   * untouched -- rewriting the DOM mid-composition breaks it -- and
   * insertParagraph is left to the keydown handler, which preventDefaults
   * it; acting here too would open one line and then have the browser
   * insert another paragraph into it. Structural types (formatting,
   * history) are never ours.
   *
   * Dictation is the other exception: it reports insertText with no keydown
   * behind it, so an insertText with no armed token is dictated text, left
   * entirely to WebKit -- no preventDefault, no DOM move. */
  function onBeforeInput(e) {
    if (!active) return;
    // An insertion is starting: a wrap armed by a focusout must not land
    // between this event and the text the engine is about to place.
    cancelRootTextWrap();
    if (e.isComposing || composing) return;
    // A table selection must be cleared cell-by-cell before the default
    // delete runs. Ctrl+X (and Shift+Delete on Linux/Windows) reports
    // deleteByCut here; the copy side has already happened, so preventing
    // the default only stops the destructive delete. Backspace/Delete
    // normally arrive through the keydown path; handling the same types
    // here is the safety net if a browser reaches beforeinput directly.
    if (e.inputType === "deleteByCut") {
      // Cut already copied the whole selection. A table-crossing cut must
      // also delete the outside gaps so the note matches the clipboard.
      if (deleteTableCellSelection(true)) {
        e.preventDefault();
        return;
      }
      if (selectionCoversNote()) {
        e.preventDefault();
        clearNoteToParagraph();
        return;
      }
      if (deleteListSelection(true)) {
        e.preventDefault();
        return;
      }
      return;
    }
    if (e.inputType === "deleteContentBackward" ||
        e.inputType === "deleteContentForward" ||
        e.inputType === "deleteWordBackward" ||
        e.inputType === "deleteWordForward") {
      if (deleteTableCellSelection(false)) { e.preventDefault(); return; }
      if (deleteListSelection()) { e.preventDefault(); return; }
      return;
    }
    if (e.inputType === "insertFromPaste" || e.inputType === "insertFromDrop") {
      // A context-menu Paste or a drop produced no chord to arm the token;
      // the insertion is still the user's explicit edit, so its input event
      // may run the input rules.
      markExplicitEdit();
    } else if (e.inputType !== "insertText" || !keyboardInputPending) {
      // Everything else is none of ours, and an insertText with no armed
      // token is a dictation chunk: WebKit owns that insertion and its
      // caret. Opening a line or moving the caret here would make the next
      // chunk land in the wrong place.
      return;
    }
    if ((e.target && e.target.closest &&
         (e.target.closest(".hybrid-lang-pill") ||
          e.target.closest("pre.hybrid-plugin-editing"))) ||
        codeEditorAtSelection()) return;
    // The rule line's caret hosts: an insertion there opens a real block
    // on that side, never inside the zero-width host.
    if (ruleHostAtCaret()) {
      if (openLineAtCaretRule()) onContentChange();
      return;
    }
    // Only when the caret is at a top-level rule edge: an insertion
    // inside a table cell / list item / code fence has its own block, and
    // stealing it would eject the user from that structure.
    if (!ruleEdgeAtCaret()) return;
    if (openRuleEdgeLine()) onContentChange();
  }

  /* Remember the current editing caret before a task checkbox is toggled.
   * Only a selection inside the editor is worth restoring; a click with
   * the editor unfocused leaves nothing to put back. */
  function saveCheckboxCaret() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) { savedCheckboxRange = null; return; }
    const r = sel.getRangeAt(0);
    savedCheckboxRange = viewerContentEl.contains(r.startContainer)
      ? r.cloneRange() : null;
  }

  /* Put the caret back where it was before the checkbox was clicked, so
   * toggling a box never moves the insertion point. Focus returns to the
   * editor first: the click left it on the <input>. The restored range is
   * normalized too (idempotent): a WebKit click applies its selection
   * late, so the saved range can itself pre-date a nudge. */
  function restoreCheckboxCaret() {
    const range = savedCheckboxRange;
    savedCheckboxRange = null;
    if (!range) return;
    const sel = window.getSelection();
    viewerContentEl.focus({ preventScroll: true });
    sel.removeAllRanges();
    sel.addRange(range);
    normalizeTaskCaret();
  }

  /* Toggle task-list checkboxes on click. marked renders them disabled;
   * we re-enable them in renderMarkdown and let the browser handle the
   * native toggle. The `change` event fires after the native toggle, so
   * we mark dirty there and restore the pre-click caret. Turndown picks
   * up the new state on save ([x]/[ ]). */
  function onCheckboxChange(e) {
    const cb = e.target.closest('input[type="checkbox"]');
    if (!cb) return;
    restoreCheckboxCaret();
    onContentChange();
  }

  /* Re-enable task-list checkboxes in the current DOM. marked renders
   * them with the disabled attribute; hybrid mode needs them clickable.
   * Also marks each one contenteditable="false" (see makeTaskCheckbox)
   * so the caret can never target the box. Called on enter (the DOM is
   * already rendered by viewer.js) and after any re-render. */
  function enableCheckboxes(root) {
    (root || viewerContentEl).querySelectorAll('input[type="checkbox"]')
      .forEach((cb) => {
        cb.removeAttribute("disabled");
        cb.setAttribute("contenteditable", "false");
      });
  }

  /* --- Markdown debug pane ---------------------------------------- */
  /* A read-only column beside the hybrid page showing what the next save
   * writes (`domToMarkdown`). It is not part of the document: the pane is
   * a sibling of #viewer, so the serializer, the render check and the
   * undo snapshots never see it. Design:
   * docs/ui/hybrid-markdown-debug-pane.md; mechanism:
   * docs/architecture/hybrid-editing.md §5.8. */
  let debugOpen = false;
  let debugFrame = 0;
  let debugSyncing = false;

  /* Write `md` (or the current serialization) into the pane, keeping its
   * scroll offset. The textContent replacement clamps scrollTop, which
   * fires a scroll event on the pane, so the sync guard spans the write
   * and the restore. */
  function refreshDebugPane(md) {
    if (!debugOpen || !debugSource) return;
    let text = md;
    if (text == null) {
      try {
        text = domToMarkdown();
      } catch (err) {
        text = "⚠ Serialization failed: " +
          (err && err.message ? err.message : err);
      }
    }
    const top = debugSource.scrollTop;
    debugSyncing = true;
    debugSource.textContent = text;
    debugSource.scrollTop = top;
    requestAnimationFrame(() => { debugSyncing = false; });
  }

  /* One serialization per frame, however many structural sites call
   * onContentChange in one tick. The frame computes from the live DOM. */
  function scheduleDebugRefresh() {
    if (!debugOpen || debugFrame) return;
    debugFrame = requestAnimationFrame(() => {
      debugFrame = 0;
      if (debugOpen) refreshDebugPane();
    });
  }

  /* Proportional sync in both directions, the source-mode rule. The
   * guard is set before the write and cleared on the next frame so the
   * echoed scroll event cannot re-trigger. */
  function debugSyncScroll(source, target) {
    if (!debugOpen || debugSyncing || !source || !target) return;
    const srcMax = source.scrollHeight - source.clientHeight;
    const tgtMax = target.scrollHeight - target.clientHeight;
    if (srcMax <= 0 || tgtMax <= 0) return;
    debugSyncing = true;
    if (NB.viewer && NB.viewer.cancelReadPosRestore) NB.viewer.cancelReadPosRestore();
    target.scrollTop = (source.scrollTop / srcMax) * tgtMax;
    requestAnimationFrame(() => { debugSyncing = false; });
  }

  function onDebugPageScroll() { debugSyncScroll(viewerScrollEl, debugSource); }
  function onDebugPaneScroll() { debugSyncScroll(debugSource, viewerScrollEl); }

  /* The only writer of the pane state. Sets the state before the refresh
   * (the refresh guard reads debugOpen) and cancels any pending frame. */
  function setDebugPane(open) {
    debugOpen = !!open;
    if (debugFrame) {
      cancelAnimationFrame(debugFrame);
      debugFrame = 0;
    }
    if (debugBtn) {
      debugBtn.setAttribute("aria-checked", debugOpen ? "true" : "false");
    }
    // Closing while the pane has focus would drop focus to <body> (the
    // bar's mousedown preventDefault keeps it on the pane). Hand it back
    // to the page before the pane is hidden; preventScroll keeps the
    // reading position the user chose in the page.
    if (!debugOpen && debugPane && debugPane.contains(document.activeElement)) {
      viewerContentEl.focus({ preventScroll: true });
    }
    if (debugPane) debugPane.hidden = !debugOpen;
    if (editSplit) editSplit.classList.toggle("hybrid-debug", debugOpen);
    if (viewerScrollEl) {
      if (debugOpen) {
        viewerScrollEl.addEventListener("scroll", onDebugPageScroll, { passive: true });
      } else {
        viewerScrollEl.removeEventListener("scroll", onDebugPageScroll);
      }
    }
    if (!debugSource) return;
    if (debugOpen) {
      debugSource.addEventListener("scroll", onDebugPaneScroll, { passive: true });
      refreshDebugPane();
      return;
    }
    debugSource.removeEventListener("scroll", onDebugPaneScroll);
    debugSource.textContent = "";
    debugSyncing = false;
  }

  function onDebugToggle(e) {
    if (!active) return;
    if (e) { e.stopPropagation(); e.preventDefault(); }
    setDebugPane(!debugOpen);
    /* The toggle lives in a menu row; return focus to the editor surface. */
    const actEl = document.activeElement;
    if (actEl && actEl.closest && actEl.closest("#edit-bar")) {
      viewerContentEl.focus({ preventScroll: true });
    }
  }

  /* --- public API ------------------------------------------------- */

  /* Relabel the hybrid action group from the current UI mode. Called by
   * enter() and by mobile.js on every desktop/phone flip while hybrid is
   * active. */
  function refreshActionLabels() {
    if (closeEditBtn) {
      if (isPhoneMode()) closeEditBtn.textContent = "Done";
      else closeEditBtn.innerHTML = '<svg class="icon" aria-hidden="true" focusable="false"><use href="#' + HYBRID_EXIT_ICON + '"/></svg>';
      closeEditBtn.title = "Exit WYSIWYG mode";
      closeEditBtn.setAttribute("aria-label", "Exit WYSIWYG mode");
    }
    if (saveBtn) {
      // Desktop relies on autosave + the exit dialog; Save appears once
      // dirty. The phone toolbar has room and no keyboard shortcut.
      syncSaveBtnVisibility();
      saveBtn.innerHTML = '<svg class="icon" aria-hidden="true" focusable="false"><use href="#' + HYBRID_SAVE_ICON + '"/></svg>';
      saveBtn.title = "Save current file";
      saveBtn.setAttribute("aria-label", "Save current file");
    }
    if (revertBtn) {
      if (isPhoneMode()) revertBtn.textContent = REVERT_TEXT;
      else revertBtn.innerHTML = '<svg class="icon" aria-hidden="true" focusable="false"><use href="#' + HYBRID_REVERT_ICON + '"/></svg>';
      revertBtn.title = REVERT_LABEL;
      revertBtn.setAttribute("aria-label", REVERT_LABEL);
    }
    if (NB.editbar && NB.editbar.reflow) NB.editbar.reflow();
  }

  function hasUnsaved() {
    return active && dirty;
  }

  async function enter(path, opts) {
    if (active) return;
    // The CM6 source editor and the WYSIWYG surface must never be active
    // together. A direct caller can still find a source session open, so
    // fold it first; viewer.enterEditMode passes the saved baseline itself.
    const currentMode = (NB.viewer && NB.viewer.getEditMode)
      ? NB.viewer.getEditMode() : null;
    if (currentMode === "source-vim" || currentMode === "source-plain") {
      if (!NB.viewer.endEdit) return;
      NB.viewer.endEdit();
    }
    // Hybrid mode has no Vim layer.
    if (NB.cmEditor && NB.cmEditor.setVimMode) NB.cmEditor.setVimMode(false);
    if (NB.vimnav && NB.vimnav.setEnabled) NB.vimnav.setEnabled(false);
    // Get the current file's content from the viewer cache.
    activePath = path || (NB.viewer && NB.viewer.getPath ? NB.viewer.getPath() : null);
    if (!activePath) return;
    // Last synchronous moment before contenteditable is set below and
    // before resetHistory() seeds the undo snapshot from the CURRENT
    // viewerContentEl.innerHTML. Listeners (e.g. table-view.js) must
    // restore canonical source row order and strip any view-only
    // classes/attributes HERE, synchronously -- anything left in the
    // DOM after this returns leaks into the editable document, the
    // turndown round-trip, and the undo snapshot.
    clearTodoFlash();
    NB.evt.emit("hybrid:will-enter", activePath);
    // The preview DOM is reused (it is not re-rendered from source), so
    // capture fence languages and drop highlight.js's auto-detected
    // `language-*` class before the baseline snapshot is taken. Do the
    // same for authored raw HTML blocks.
    captureFenceLanguages(viewerContentEl);
    markRawHtmlBlocks(viewerContentEl);
    if (NB.listCategories) NB.listCategories.apply(viewerContentEl);
    active = true;
    dirty = false;
    autosavePausedNotified = false;
    autosaveSuspended = false;
    exitFlow = false;
    exitFlowEpoch = 0;
    exitFlowRestore = null;
    pendingExternalChange = null;
    exitInFlight = false;
    // Every session starts with the debug pane closed (it is also closed
    // on exit; this is the idempotent belt-and-suspenders).
    setDebugPane(false);

    // Make the viewer content editable.
    viewerContentEl.setAttribute("contenteditable", "true");
    // Make Enter produce <p> blocks (matching the rendered structure)
    // instead of the browser default <div>. Blank <p> blocks round-trip
    // to markdown blank lines on save; <div>s are handled too, but <p>
    // keeps the DOM consistent with what marked rendered.
    try {
      document.execCommand("defaultParagraphSeparator", false, "p");
    } catch (_) {}
    viewerContentEl.classList.add("hybrid-editing");
    viewerEl.classList.add("hybrid-active");
    viewerContentEl.setAttribute("role", "textbox");
    viewerContentEl.setAttribute("aria-multiline", "true");
    viewerContentEl.setAttribute("aria-label", "Note content editor");

    // Show the edit bar (without entering CM6 edit mode). The "hybrid"
    // context keeps the bar visible even when VIM mode is on (vim governs
    // the CM6 source editor, not WYSIWYG).
    if (NB.editbar) NB.editbar.show("hybrid");
    // Hide the Preview button (it's for CM6 split mode). Save and exit
    // become icon-only actions in hybrid mode.
    const previewBtn = document.getElementById("preview-btn");
    if (previewBtn) previewBtn.hidden = true;
    if (debugBtn) debugBtn.hidden = false;
    if (layoutBtn) {
      const canWrite = !(NB.auth && NB.auth.canWrite) || NB.auth.canWrite();
      layoutBtn.hidden = !canWrite;
    }
    if (revertBtn) revertBtn.hidden = false;
    if (closeEditBtn) closeEditBtn.hidden = false;
    refreshActionLabels();

    // Focus the content.
    viewerContentEl.focus();
    // The DOM is already rendered by viewer.js (checkboxes disabled);
    // re-enable them so the user can toggle task items.
    enableCheckboxes();
    // Empty list items get a zero-width-space placeholder so their
    // markers render (see ensureListMarker).
    addListPlaceholders();
    // Give every empty block a caret line box so a text caret can sit in
    // it (an empty heading has zero height and the caret is redirected
    // into the next block -- see addEmptyLineBoxes).
    addEmptyLineBoxes();
    // Unwrap <thead> so Firefox can arrow-walk through table rows (see
    // flattenTheads).
    flattenTheads();
    // Make rendered plugin blocks atomic (see markAtomicBlocks): without
    // this, arrow-walking past a tall rendered block parks the caret on
    // the rect-less container and the browser scrolls the whole element
    // into view, leaping the note to its top or bottom. Late containers
    // (lazy bundles) are covered by the observer.
    markAtomicBlocks();
    watchAtomicBlocks();
    // Give every top-level rule its hybrid line before the baseline and
    // the undo snapshot are taken. The wrapper is chrome: the serializer
    // and the key see the bare <hr>.
    wrapRules();
    // Inline todo marks: ensure the box child, the placeholder state and
    // the edge caret slots exist before the baseline snapshot.
    normalizeTodoMarks(viewerContentEl);
    // Capture the on-disk baseline and the serializer's output for the
    // entered DOM. The save callers treat a serialization equal to
    // either as a no-op. sessionSerialized must be taken AFTER the
    // enter-time normalization above (list placeholders, flattened
    // theads) so it is the canonical form the save path would produce
    // for an untouched document.
    // A source-to-hybrid switch passes the saved bytes as the baseline
    // while the DOM carries the folded CM6 buffer: dirty stays true and
    // pendingMarkdown compares the DOM against the saved baseline. The
    // splice path still aligns to the carried markdown (sessionSource), so
    // the first save edits only changed blocks instead of canonicalizing
    // the whole file.
    const inheritedBaseline = (opts && typeof opts.baseline === "string")
      ? opts.baseline : null;
    const carriedSource = (opts && typeof opts.carriedSource === "string")
      ? opts.carriedSource : null;
    try {
      if (inheritedBaseline !== null) {
        const fromBuffer = carriedSource !== null
          ? carriedSource
          : ((NB.viewer && NB.viewer.getContent)
            ? (NB.viewer.getContent() || "") : "");
        sessionSource = fromBuffer;
        rebaseSegments(sessionSource);
        sessionSerialized = domToMarkdown();
        diskBaseline = inheritedBaseline;
        refreshDebugPane(sessionSerialized);
        if (NB.layoutEditor && NB.layoutEditor.syncEntry) {
          NB.layoutEditor.syncEntry();
        }
      } else {
        diskBaseline = null;
        rebaseSession((NB.viewer && NB.viewer.getContent)
          ? (NB.viewer.getContent() || "") : "");
      }
    } catch (err) {
      // A serialization throw here would leave contenteditable and the edit
      // bar on screen with no listeners wired; roll the half-entered
      // session back to preview and report the failure (callers do not
      // catch rejections from enter()).
      try { await exit(false); } catch (_) {}
      const msg = "Could not open WYSIWYG editor: " +
        (err && err.message ? err.message : err);
      if (NB.app && NB.app.notify) NB.app.notify(msg);
      else alert(msg);
      return false;
    }
    // Seed the undo history with the freshly rendered DOM.
    resetHistory();
    if (inheritedBaseline !== null) {
      // The caller only passes a baseline when the carried buffer differs
      // from savedContent, so this session starts dirty with the saved bytes
      // as its no-op baseline.
      dirty = true;
      editGeneration += 1;
      syncSaveBtnVisibility();
      if (closeEditBtn) closeEditBtn.classList.add("unsaved");
      NB.evt.emit("viewer:dirty-changed", { path: activePath, dirty: true });
      armAutosave();
    }
    // Bind the spelling session now the DOM is normalized. The phone keeps
    // its own long-press menu and the browser's spellcheck (D7), so the
    // app's checker is not started there.
    if (NB.spellcheck && !isPhoneMode()) NB.spellcheck.enter(viewerContentEl);
    syncSpellcheckAttr();

    // Wire listeners.
    viewerContentEl.addEventListener("input", onInput);
    viewerContentEl.addEventListener("beforeinput", onBeforeInput);
    viewerContentEl.addEventListener("compositionstart", onCompositionStart);
    viewerContentEl.addEventListener("compositionend", onCompositionEnd);
    viewerContentEl.addEventListener("focusout", onNoteFocusOut);
    viewerContentEl.addEventListener("paste", onPaste);
    viewerContentEl.addEventListener("change", onCheckboxChange);
    viewerContentEl.addEventListener("keydown", onEnterKey);
    viewerContentEl.addEventListener("click", onBlockClick);
    viewerContentEl.addEventListener("mousedown", onContentMouseDown);
    viewerContentEl.addEventListener("mouseup", onContentMouseUp);
    viewerContentEl.addEventListener("cut", onContentCut);
    savedToolbarRange = null;
    editBar.addEventListener("mousedown", onEditBarMouseDown);
    editBar.addEventListener("touchstart", onEditBarTouchStart, { passive: true });
    editBar.addEventListener("click", onEditBarClick, true);
    if (emojiPanelEl) emojiPanelEl.addEventListener("click", onEmojiPanelClick);
    if (saveBtn) saveBtn.addEventListener("click", onSave, true);
    if (closeEditBtn) closeEditBtn.addEventListener("click", onClose, true);
    if (debugBtn) debugBtn.addEventListener("click", onDebugToggle, true);

    NB.evt.emit("hybrid:entered", activePath);
  }

  /* The table editor owns a detached snapshot of its table and has no
   * hybrid:exited listener, so exiting without closing it leaves the modal
   * over the preview. */
  function closeTableEditorIfOpen() {
    if (NB.tableEditor && typeof NB.tableEditor.isOpen === "function" &&
        NB.tableEditor.isOpen() && typeof NB.tableEditor.close === "function") {
      NB.tableEditor.close();
    }
  }

  /* exit() tears down some chrome in its synchronous head before it knows
   * whether the DOM can serialize. A save attempt abandoned with the
   * session still active (Keep editing) puts those controls back. */
  function restoreExitHeadUi() {
    if (debugBtn) debugBtn.hidden = false;
    if (layoutBtn) {
      const canWrite = !(NB.auth && NB.auth.canWrite) || NB.auth.canWrite();
      layoutBtn.hidden = !canWrite;
    }
    if (revertBtn) revertBtn.hidden = false;
    refreshActionLabels();
    if (active && dirty) armAutosave();
  }

  async function exit(save, opts) {
    if (!active) return;
    // Bump the session epoch before anything else: every waiting exit flow
    // captured the old value and is stale now. Close the edit-exit dialog
    // with silent close so an abandoned flow is never answered while this
    // teardown runs (hybrid-editing.md §5.6.1 "4").
    sessionEpoch += 1;
    closeTableEditorIfOpen();
    if (NB.editExitDialog && NB.editExitDialog.close) NB.editExitDialog.close(true);
    if (NB.linkDialog && NB.linkDialog.close) NB.linkDialog.close(true);
    // Close the pane before the first await: the surface is re-rendered as
    // preview near the end of this function, and a frame scheduled by the
    // last keystroke would otherwise serialize that preview into the pane.
    setDebugPane(false);
    if (debugBtn) debugBtn.hidden = true;
    if (layoutBtn) layoutBtn.hidden = true;
    if (revertBtn) revertBtn.hidden = true;
    cancelAutosave();
    clearTimeout(historyTimer);
    historyTimer = null;
    // Write race: an autosave flush may already be awaiting doSave(). The
    // generation bump above made its re-arm a no-op, but its doSave
    // continuation (noteSaved/resetDirty/watcher bookkeeping) must not
    // land on the torn-down session -- await it here so it finishes
    // while the session is still intact (and its write -- of content
    // snapshotted at flush time -- is what the user just had on screen).
    if (autosaveInFlight) await awaitPendingAutosave();
    let md = null;
    if (save) {
      // The session ends here, so a dictation stream cannot continue past
      // this point: end it, give bare root text the block the saved bytes
      // render as, and only then serialize.
      endNonKeyboardInputStream();
      wrapDictatedRootText();
      // A deferred check is resolved BEFORE this save serializes (AC25).
      settlePendingCheck(true);
      try {
        md = domToMarkdown();
      } catch (err) {
        await handleSerializeFailure(err);
        if (active) restoreExitHeadUi();
        return;
      }
      // Same no-op rule as every other save caller: an unchanged DOM
      // writes nothing -- but the bytes still have to match the view
      // (AC22), and a mismatch is announced after the exit render below.
      if (isNoOpMarkdown(md)) {
        resetDirty();
        verifySessionRender(true);
      } else {
        await doSave(md, { onExit: true });
      }
    }
    // Unwire listeners.
    viewerContentEl.removeEventListener("input", onInput);
    viewerContentEl.removeEventListener("beforeinput", onBeforeInput);
    viewerContentEl.removeEventListener("compositionstart", onCompositionStart);
    viewerContentEl.removeEventListener("compositionend", onCompositionEnd);
    viewerContentEl.removeEventListener("focusout", onNoteFocusOut);
    viewerContentEl.removeEventListener("paste", onPaste);
    viewerContentEl.removeEventListener("change", onCheckboxChange);
    viewerContentEl.removeEventListener("keydown", onEnterKey);
    viewerContentEl.removeEventListener("click", onBlockClick);
    viewerContentEl.removeEventListener("mousedown", onContentMouseDown);
    viewerContentEl.removeEventListener("mouseup", onContentMouseUp);
    pendingRuleClick = null;
    savedToolbarRange = null;
    editBar.removeEventListener("mousedown", onEditBarMouseDown);
    editBar.removeEventListener("touchstart", onEditBarTouchStart, { passive: true });
    editBar.removeEventListener("click", onEditBarClick, true);
    if (emojiPanelEl) emojiPanelEl.removeEventListener("click", onEmojiPanelClick);
    if (saveBtn) saveBtn.removeEventListener("click", onSave, true);
    if (closeEditBtn) closeEditBtn.removeEventListener("click", onClose, true);
    if (debugBtn) debugBtn.removeEventListener("click", onDebugToggle, true);
    NB.menu.close("hybrid");

    // Remove contentEditable.
    viewerContentEl.removeAttribute("contenteditable");
    if (NB.spellcheck) NB.spellcheck.exit();
    // The preview DOM is reused, so a stale spellcheck="false" would follow
    // the note into read mode. The phone attribute is never touched.
    if (!isPhoneMode()) viewerContentEl.removeAttribute("spellcheck");
    // Undo the atomic-block markers (see markAtomicBlocks) so the
    // preview DOM is left exactly as the renderers produced it.
    unwatchAtomicBlocks();
    unmarkAtomicBlocks();
    unwrapRules();
    // The preview DOM is reused, so a stale level badge would follow the
    // note into read mode: drop the caret-derived heading marker.
    clearLevelBadge();
    viewerContentEl.classList.remove("hybrid-editing");
    viewerEl.classList.remove("hybrid-active");
    if (NB.cmEditor && NB.cmEditor.setVimMode) NB.cmEditor.setVimMode(false);
    if (NB.vimnav && NB.vimnav.setEnabled) NB.vimnav.setEnabled(false);
    viewerContentEl.removeAttribute("role");
    viewerContentEl.removeAttribute("aria-multiline");
    viewerContentEl.removeAttribute("aria-label");

    // Restore edit bar state.
    if (NB.editbar) NB.editbar.hide();
    const previewBtn = document.getElementById("preview-btn");
    if (previewBtn) previewBtn.hidden = false;
    if (closeEditBtn) {
      closeEditBtn.textContent = "Close";
      closeEditBtn.title = "Exit edit mode";
      closeEditBtn.setAttribute("aria-label", "Exit edit mode");
    }
    if (saveBtn) {
      saveBtn.textContent = "Save";
      saveBtn.title = "Save current file";
      saveBtn.setAttribute("aria-label", "Save current file");
      // The bar is hidden; the source editor re-shows Save on entry.
      saveBtn.hidden = true;
    }

    // The session is over: no input stream, composition or deferred wrap
    // survives it.
    cancelRootTextWrap();
    endNonKeyboardInputStream();
    clearCompositionCommit();
    composing = false;
    autosavePausedNotified = false;
    autosaveSuspended = false;
    exitFlow = false;
    exitFlowEpoch = 0;
    exitFlowRestore = null;
    pendingExternalChange = null;
    exitInFlight = false;
    active = false;
    const path = activePath;
    activePath = null;
    resetDirty();
    // The session is over: a deferred check has nothing left to reconcile,
    // and the notice below belongs to this exit.
    pendingVerify = false;
    // A discard flow may need to notify its caller (drop a closing tab,
    // start a reload) as soon as active is false, before the post-exit
    // re-activate below decides whether to render this path again.
    if (opts && typeof opts.onExited === "function") opts.onExited();

    // Let a synchronous caller (requestExit onClosed) drop a closing tab
    // before the preview re-render decides whether this path is still open.
    await Promise.resolve();

    // Re-render the file as normal preview (from the cache, which
    // doSave updated if we saved; otherwise from the original content).
    if (path && NB.viewer) {
      // Force a re-render by re-activating the file -- but only if the
      // tab is still open. tabs.close() calls exit(false) for the tab
      // being closed; re-activating it would resurrect a closed path
      // (viewer.activate re-caches it and emits file:open, making the
      // tab bar and viewer disagree about what is open). The viewer's
      // cache already has the (possibly updated) content; either way,
      // the caller decides what the display shows next.
      const viewer = NB.viewer;
      const activeTab = (NB.tabs && NB.tabs.getActive)
        ? NB.tabs.getActive() : path;
      if (viewer.activate && NB.tabs && NB.tabs.isOpen(path) &&
          activeTab === path &&
          !(viewer.isSpecialActive && viewer.isSpecialActive()) &&
          (!viewer.getPath || viewer.getPath() === path)) {
        await viewer.activate(path, { force: true });
      }
    }
    // A mismatch found on this path was logged there; the render above is
    // its reconciliation, so the notice goes out now that the user sees
    // the rebuilt view.
    if (exitRenderNotice) {
      exitRenderNotice = false;
      notifyRebuilt();
    }

    NB.evt.emit("hybrid:exited", path);
  }

  /* True when the serialized DOM carries no change from the session
   * baseline, so the save callers skip doSave and still clear dirty.
   *
   * Two equalities are accepted. `sessionSerialized` is the serializer's
   * own output for the entered/just-saved DOM -- the ordinary no-op
   * case, and the only one that is stable when the serializer
   * canonicalizes the source (a trailing blank line, a "-" list marker).
   * `sessionSource` is the raw on-disk source, so a note that already
   * round-trips byte-for-byte also matches. Either way a real edit
   * changes the output and writes. */
  function isNoOpMarkdown(md) {
    if (diskBaseline !== null) return md === diskBaseline;
    return md === sessionSerialized || md === sessionSource;
  }

  /* The bytes the live DOM would write, or null when it still matches the
   * saved baseline. The explicit exit and tab-switch paths decide on this
   * content diff, not on the `dirty` flag alone: the flag also drives UI
   * state, while the diff is the write contract (I3, docs §4.3).
   * Serializing here costs one clone + turndown, which is acceptable for
   * a user-initiated exit. */
  function pendingMarkdown() {
    if (!active) return null;
    const md = domToMarkdown();
    autosavePausedNotified = false;
    return isNoOpMarkdown(md) ? null : md;
  }

  /* --- saved equals viewed (I10, Q23) ------------------------------ */

  const REBUILT_NOTICE = "Saved — the view was rebuilt from the file.";

  // A mismatch found while the user typed during the write: the bytes on
  // disk are older than the DOM, so the check is deferred rather than
  // re-rendered over the new text.
  let pendingVerify = false;
  // A mismatch found on the exit path: the surface is rebuilt there
  // anyway, so the notice is shown after that render.
  let exitRenderNotice = false;

  /* The ordinary (non-plugin, non-authored) fence described by `el`, or
   * null. Needs exactly one direct <code> child; a <pre> inside an authored
   * raw-HTML block is not an ordinary fence. */
  function ordinaryFenceInfo(el) {
    if (!el || el.tagName !== "PRE") return null;
    if (el.closest("[" + RAW_HTML_ATTR + "],[" + AUTHORED_ATTR + "]")) return null;
    let code = null;
    for (const child of el.children) {
      if (child.tagName !== "CODE") continue;
      if (code) return null;
      code = child;
    }
    if (!code) return null;
    const stored = el.getAttribute(LANG_ATTR);
    let lang = "";
    if (stored !== null) {
      lang = stored;
    } else {
      const m = (code.className || "").match(/(?:^|\s)language-([\w+-]+)/);
      lang = m ? m[1] : "";
    }
    return { code, lang };
  }

  /* The comparison key of a top-level ordinary fence: its language token
   * and its source with marked's trailing newline trimmed (the same trim
   * comparisonSource gives a plugin fence). The class attribute is not
   * compared: the serializer keeps only the language token (a ```js title
   * fence writes ```js), so extra class tokens never reach the file. */
  function ordinaryFenceKey(el) {
    const info = ordinaryFenceInfo(el);
    if (!info) return null;
    return "\u0001f" + info.lang + "\u0001" + comparisonSource(info.code.textContent);
  }

  /* Canonical class and trimmed trailing newline for an ordinary fence on a
   * comparison clone/parse tree (never the live DOM), so a fence nested in
   * a quote, list, or cell compares equal to the render of its saved
   * fence. */
  function normalizeFenceSource(pre) {
    if (!pre || pre.tagName !== "PRE") return;
    const info = ordinaryFenceInfo(pre);
    if (!info) return;
    const source = comparisonSource(info.code.textContent);
    if (source !== info.code.textContent) info.code.textContent = source;
    const cls = info.lang ? "language-" + info.lang : "";
    if (info.code.className !== cls) info.code.className = cls;
  }

  /* Rewrite every registered fence under `root` (or `root` itself) into
   * the canonical form both signatures key: the descriptor's round-trip
   * fence language and the trimmed source. A rendered container or error
   * box is replaced by that <pre>; a plain <pre> a descriptor claims is
   * normalized in place. This is what makes a plugin nested in a quote or
   * list compare equal to the render of its saved fence. Ordinary fences
   * normalize their class and trailing newline the same way. */
  function normalizePluginForCompare(root) {
    const fenceEl = (info) => {
      const pre = document.createElement("pre");
      const code = document.createElement("code");
      code.className = "language-" + info.fence;
      code.textContent = comparisonSource(info.source);
      pre.appendChild(code);
      return pre;
    };
    const descriptorOf = (el) =>
      (NB.blocks && NB.blocks.forElement) ? NB.blocks.forElement(el) : null;
    if (root.nodeType === Node.ELEMENT_NODE && PLUGIN_CONTAINER_SELECTOR &&
        root.matches(PLUGIN_CONTAINER_SELECTOR)) {
      const d = descriptorOf(root);
      return d ? fenceEl({ fence: d.fence, source: NB.blocks.sourceOf(d, root) })
        : root;
    }
    if (root.nodeType === Node.ELEMENT_NODE && root.tagName === "PRE" &&
        !pluginBlockInfo(root)) {
      normalizeFenceSource(root);
    }
    root.querySelectorAll("pre").forEach((pre) => {
      const info = pluginBlockInfo(pre);
      if (info) pre.replaceWith(fenceEl(info));
      else normalizeFenceSource(pre);
    });
    root.querySelectorAll(PLUGIN_CONTAINER_SELECTOR).forEach((el) => {
      const d = descriptorOf(el);
      if (!d) return;
      el.replaceWith(fenceEl({
        fence: d.fence, source: NB.blocks.sourceOf(d, el),
      }));
    });
    return root;
  }

  /* The key of one top-level element of the view. A top-level plugin is
   * keyed by its fence source and a top-level ordinary fence by its
   * language and trimmed source; every other block keys a CLONE with its
   * nested plugin containers reduced to their fence form, so a rendered
   * diagram inside a quote, list, or cell compares equal to the saved
   * fence. The clone is required: the reduction replaces nodes. */
  function liveElementKey(el) {
    const info = pluginBlockInfo(el);
    if (info) return pluginKey(info);
    const fence = ordinaryFenceKey(el);
    if (fence) return fence;
    const clone = el.cloneNode(true);
    normalizePluginForCompare(clone);
    return canonicalSubtree(clone);
  }

  /* A top-level empty <p>/<div> writes no bytes: the paragraph rule emits
   * a blank line and join() collapses it, so the saved render has no such
   * element. The signature must agree, or a block the user just created
   * by pressing Enter would read as a permanent mismatch. An authored raw
   * element is never zero-byte -- it writes its markup. */
  function isZeroByteTopBlock(el) {
    if (el.hasAttribute(RAW_HTML_ATTR) || el.hasAttribute(AUTHORED_ATTR)) {
      return false;
    }
    // The rule wrapper is a DIV but it is never an empty paragraph: it
    // owns the rule.
    if (el.matches && el.matches(RULE_WRAPPER_SELECTOR)) return false;
    return (el.tagName === "P" || el.tagName === "DIV") &&
      isEmptyParagraphBlock(el);
  }

  /* The view's signature: one key per top-level element of
   * #viewer-content, in order. The key walk never mutates the live DOM
   * beyond the category title trim the save check runs first. */
  function liveRenderSignature() {
    finalizeListCategories();
    return topLevelElements()
      .filter((el) => !isZeroByteTopBlock(el))
      .map(liveElementKey);
  }

  /* The key of one element of a freshly parsed document. A plugin fence is
   * keyed by the renderer's FENCE and the source, exactly as its live
   * container is, so an alias (```katex -> ```math) and both forms of the
   * same block compare equal; everything else keys its normalized
   * subtree. */
  function savedElementKey(el) {
    const info = pluginBlockInfo(el);
    if (info) return pluginKey(info);
    const fence = ordinaryFenceKey(el);
    if (fence) return fence;
    return canonicalSubtree(el);
  }

  /* The signature of the app's own render of `md`: the bytes a save wrote
   * or would write, parsed with the viewer's options, normalized the way
   * renderMarkdown normalizes the view, and keyed like the live DOM.
   * Returns null when marked is unavailable (nothing to compare). */
  function savedRenderSignature(md) {
    if (!window.marked) return null;
    const root = document.createElement("div");
    root.innerHTML = window.marked.parse(md,
      { gfm: true, breaks: false });
    normalizeForComparison(root);
    normalizePluginForCompare(root);
    return Array.from(root.children).map(savedElementKey);
  }

  /* Compare the render of `md` with the view captured when `md` was
   * computed. Element sequences only, in order, and the count must match:
   * root-level text and comments stay covered by rootAuxCount, and a
   * blank-line run has no DOM shape, so the written bytes remain its
   * source of truth. Returns the first mismatch, or match: true. */
  function verifySavedRender(md, liveSig) {
    const saved = savedRenderSignature(md);
    const live = liveSig || [];
    if (!saved) return { match: true, index: -1, liveKey: null, savedKey: null };
    const count = Math.max(live.length, saved.length);
    for (let i = 0; i < count; i += 1) {
      if (live[i] === saved[i]) continue;
      return {
        match: false,
        index: i,
        liveKey: live[i] === undefined ? null : live[i],
        savedKey: saved[i] === undefined ? null : saved[i],
      };
    }
    return { match: true, index: -1, liveKey: null, savedKey: null };
  }

  /* The check as the save path calls it, never as a local binding: a test
   * can force a mismatch (or capture a signature) without breaking the
   * serializer. */
  const renderCheck = {
    liveSignature: liveRenderSignature,
    savedSignature: savedRenderSignature,
    verify: verifySavedRender,
  };

  function notifyRebuilt() {
    if (NB.app && NB.app.notify) NB.app.notify(REBUILT_NOTICE);
  }

  /* Rebuild the surface from `md`: the file is the source of truth once the
   * view and the bytes disagree. The scroll offset is restored so the
   * reader stays put, and the undo history is reset -- a snapshot of the
   * divergent DOM would restore it, and the next Ctrl+S would then write
   * the old bytes back (AC24). The new history baseline is this rebuilt
   * DOM, and the splice baseline is re-seated from it. */
  function rebuildFromSaved(md) {
    const scrollTop = viewerScrollEl ? viewerScrollEl.scrollTop : 0;
    renderMarkdown(md);
    markAtomicBlocks();
    if (viewerScrollEl) {
      if (NB.viewer && NB.viewer.cancelReadPosRestore) NB.viewer.cancelReadPosRestore();
      viewerScrollEl.scrollTop = scrollTop;
    }
    resetHistory();
    // This path does not call onContentChange, so repaint here.
    if (NB.spellcheck) NB.spellcheck.refresh({ immediate: true });
    rebaseSession(md);
    notifyRebuilt();
  }

  /* Act on one comparison. A match clears a pending check while the
   * snapshot still describes the DOM. A mismatch is reconciled by a
   * rebuild ONLY when no keystroke landed since the capture; otherwise
   * the check is deferred, because a re-render would delete what was
   * typed (AC23). `onExit` suppresses the rebuild: the exit path renders
   * the note again anyway, so the mismatch is reported after that
   * render. */
  function reconcileSavedRender(md, liveSig, generation, onExit) {
    const result = renderCheck.verify(md, liveSig);
    const deferred = generation !== editGeneration;
    // A dictation stream leaves the DOM in a shape the saved bytes do not
    // render (bare root text, no block rule has run): never rebuild under
    // it -- the rebuild would replace the text the next chunk inserts at,
    // and the caret it targets. The check is deferred like a keystroke's.
    const streaming = isNonKeyboardInput();
    if (result.match) {
      if (!deferred) pendingVerify = false;
      return result;
    }
    console.warn("hybrid: the saved render differs at block " + result.index);
    if (deferred || streaming) {
      pendingVerify = true;
      return result;
    }
    pendingVerify = false;
    if (onExit || !active) {
      // The exit render reconciles the surface; a finished session has
      // nothing left to touch.
      if (active) exitRenderNotice = true;
      return result;
    }
    rebuildFromSaved(md);
    return Object.assign({}, result, { rebuilt: true });
  }

  /* The no-write form of the check: the bytes already on disk against the
   * view as it stands now, both captured in this tick. An explicit save
   * that writes nothing still has to surface a divergence an autosave
   * wrote (AC18b/AC22), and the exit path reports one after its own
   * re-render. */
  function diskBaselineBytes() {
    return diskBaseline !== null ? diskBaseline : sessionSource;
  }

  function verifySessionRender(onExit) {
    return reconcileSavedRender(diskBaselineBytes(), renderCheck.liveSignature(),
      editGeneration, onExit);
  }

  /* Resolve a deferred check before the next serialization.
   *
   * The DOM is newer than the file in the case that deferred it -- that
   * keystroke is the reason the rebuild was skipped -- so a rebuild here
   * would delete it. What this can do safely is re-seat a dead splice
   * baseline when the two already agree, so the coming write splices
   * instead of falling back to the whole file (AC25). A real mismatch is
   * left to the write's own check, which compares the bytes it just wrote;
   * on the exit path it is reported after the exit render. */
  function settlePendingCheck(onExit) {
    if (!pendingVerify) return null;
    pendingVerify = false;
    const result = renderCheck.verify(diskBaselineBytes(),
      renderCheck.liveSignature());
    if (result.match) {
      if (!blockHashes) {
        rebaseSegments(sessionSource);
        scheduleDebugRefresh();
      }
      return result;
    }
    console.warn("hybrid: the saved render still differs at block " +
      result.index + "; the next write reports it");
    if (onExit) exitRenderNotice = true;
    return result;
  }

  /* Re-seat the no-op baseline and the splice baseline on `source` and on
   * the current DOM. Called when hybrid enters, after a successful write,
   * and after an external change re-renders the note. The last case is
   * why this is a function: a stale baseline would make the next clean
   * save rewrite an externally changed file. Both `sessionSerialized` and
   * `blockHashes` are taken from the CURRENT DOM, so this must run after
   * any re-render. `rebaseSegments` must run BEFORE `domToMarkdown()`,
   * because that call uses the new baseline to produce the spliced
   * session bytes (a clean splice returns `source` exactly). */
  function rebaseSession(source) {
    sessionSource = source || "";
    diskBaseline = null;
    rebaseSegments(sessionSource);
    sessionSerialized = domToMarkdown();
    // The pane shows the same bytes; passing them costs no second pass.
    refreshDebugPane(sessionSerialized);
    // The baseline and live blocks are now settled; refresh the entry state.
    if (NB.layoutEditor && NB.layoutEditor.syncEntry) {
      NB.layoutEditor.syncEntry();
    }
  }

  async function doSave(md, opts) {
    if (!activePath || md == null) return null;
    // Capture the splice baseline for the bytes being written NOW, before
    // the first await. `md` was computed from the DOM in this same tick,
    // so the DOM at this instant is the one `md` describes; the user can
    // type while the POST is in flight. Re-deriving the baseline after
    // the await (from `md`'s blocks against the advanced DOM) would pair
    // the old text with the new hashes, making every later save see "no
    // change" and silently drop the keystrokes typed during the write.
    const writtenBlocks = topLevelBlocks(md);
    const writtenAlignment = buildAlignment(writtenBlocks);
    const writtenAux = rootAuxCount();
    const generation = editGeneration;
    // The view the bytes came from, in the same tick (see I10).
    const liveSig = renderCheck.liveSignature();
    const path = activePath;
    // Open the watcher's self-save window BEFORE the write. The server
    // changes the file while this POST is in flight, so a watcher poll
    // (5 s by default) or native observer can report our own bytes as an
    // external conflict before this promise resolves -- and the old
    // external-change handler answered that by discarding the session.
    // Marking the write first makes the echo unambiguously ours.
    if (NB.watcher) NB.watcher.noteSelfSave(path);
    writeInFlight = { path: path, content: md };
    try {
      await NB.api.saveFile(path, md);
    } finally {
      writeInFlight = null;
    }
    // Update the viewer's cache so the next activate shows the saved content.
    // We emit file:saved so the watcher etc. stay in sync.
    NB.evt.emit("file:saved", path);
    // Tell the viewer the cache now holds the saved bytes (avoids a stale
    // re-render after exit), and refresh the watcher's self-save window.
    if (NB.viewer && NB.viewer.noteSaved) NB.viewer.noteSaved(path, md);
    // Re-fetch to pick up the new mtime.
    try {
      const data = await NB.api.getFile(path);
      if (data && data.mtime != null && NB.watcher) {
        NB.watcher.noteOpened(path, data.mtime);
      }
    } catch (_) {}
    // Move the baselines to the saved bytes and the alignment captured
    // with them. Any edit made during the await therefore shows up as a
    // changed block on the next save and is written, not swallowed.
    sessionSource = md;
    sessionSerialized = md;
    diskBaseline = null;
    sourceBlocks = writtenBlocks;
    blockHashes = writtenAlignment;
    rootAuxBaseline = writtenAux;
    // Only clear dirty when the DOM has not changed since this snapshot.
    // Edits typed during the write stay dirty so their own autosave (or
    // an explicit one) writes them; clearing here would mark them saved.
    if (generation === editGeneration) resetDirty();
    // Saved equals viewed (I10): compare the render of the bytes just
    // written with the view they were taken from. A rebuild is skipped on
    // the exit path (it renders the note again anyway) and whenever a
    // keystroke landed during the POST.
    const result = reconcileSavedRender(md, liveSig, generation,
      !!(opts && opts.onExit));
    // A write whose written block count differs cannot be aligned before
    // the render settles (buildAlignment returns null), which would leave
    // the splice dead. The check's rebuild re-seats it; when the render
    // matched, this DOM is the written bytes, so retry the pairing rather
    // than let the next save fall back to the whole file (AC25). A newer
    // DOM must not be re-seated: its tokens describe older bytes.
    if (!blockHashes && result && result.match &&
        generation === editGeneration) {
      rebaseSegments(sessionSource);
    }
    // Recomputed from the DOM, because the write is awaited: a keystroke
    // during the POST has already painted the newer DOM, and writing the
    // older md here would walk the pane backwards.
    scheduleDebugRefresh();
    return result;
  }

  /* Stop every pending hybrid timer that could still touch the DOM or
   * dirty state after a discard. The await gaps in discardAndExit can let
   * a new one arm, so the caller runs this once more before exit(). */
  function cancelPendingEditWork() {
    clearAutosaveTimers();
    clearTimeout(historyTimer);
    historyTimer = null;
    clearTimeout(inputDebounce);
    inputDebounce = null;
    clearTimeout(inputRuleTimer);
    inputRuleTimer = null;
    cancelRootTextWrap();
    clearCompositionCommit();
    clearInputOrigin();
    pendingRuleClick = null;
  }

  /* Discard the live WYSIWYG DOM and leave in preview on the saved note.
   * The revert itself never serializes the discarded DOM (awaitPendingAutosave
   * may still run a save continuation already in flight, which can rebuild
   * from the bytes it just wrote). Fresh bytes from the server come first;
   * the cache's saved baseline and the disk baseline are the offline
   * fallbacks. Returns true once the session has exited. */
  async function discardAndExit(onExited) {
    if (!active || !activePath) return false;
    if (discardInFlight) return !active;
    discardInFlight = true;
    try {
      const path = activePath;
      cancelPendingEditWork();
      // An in-flight autosave can still complete and move the cache/baseline.
      await awaitPendingAutosave();
      if (!active || activePath !== path) return !active;
      let content = null;
      let mtime = null;
      try {
        const data = await NB.api.getFile(path);
        if (data && typeof data.content === "string") {
          content = data.content;
          if (data.mtime != null) mtime = data.mtime;
        }
      } catch (_) {}
      if (!active || activePath !== path) return !active;
      if (content === null && NB.viewer && NB.viewer.getSavedContent) {
        const cached = NB.viewer.getSavedContent(path);
        if (typeof cached === "string") content = cached;
      }
      if (content === null) content = diskBaselineBytes();
      closeTableEditorIfOpen();
      if (NB.viewer && NB.viewer.setSavedBaseline) {
        NB.viewer.setSavedBaseline(path, content, mtime);
      }
      exitRenderNotice = false;
      pendingVerify = false;
      cancelPendingEditWork();
      const exitOpts = typeof onExited === "function"
        ? { onExited: onExited } : undefined;
      await exit(false, exitOpts);
      return !active;
    } finally {
      discardInFlight = false;
    }
  }

  /* --- exit flow helpers (hybrid-editing.md §5.6.1) --------------- */

  function flowLive(path, epoch) {
    return active && activePath === path && sessionEpoch === epoch;
  }

  function beginExitFlow() {
    exitFlow = true;
    exitFlowEpoch = sessionEpoch;
    return exitFlowEpoch;
  }

  function onceCallback(fn) {
    let called = false;
    return function () {
      if (called) return;
      called = true;
      if (typeof fn === "function") fn();
    };
  }

  /* Remember the live range for a flow that may leave the session active
   * (Keep editing, a refused/displaced dialog, a failed discard). */
  function pinFlowRestore(path) {
    const saved = captureViewerRange();
    const prior = (exitFlowRestore && exitFlowRestore.path === path &&
      exitFlowRestore.epoch === exitFlowEpoch) ? exitFlowRestore.saved : null;
    exitFlowRestore = { saved: saved || prior, path: path, epoch: exitFlowEpoch };
  }

  /* Release the single-flight guard for any path that leaves the session
   * active: clear the suspension, restore focus/range, re-arm autosave
   * when still dirty, and run a deferred external-change prompt. A flow
   * from an earlier session must not clear a newer session's flags: exit()
   * already reset them in its teardown. */
  function endExitFlow(flowEpoch) {
    const epoch = flowEpoch === undefined ? exitFlowEpoch : flowEpoch;
    if (sessionEpoch !== epoch) return;
    const restore = exitFlowRestore;
    exitFlowRestore = null;
    if (active && restore) {
      // A failed discard leaves the note read-only for its GET window.
      if (viewerContentEl.getAttribute("contenteditable") === "false") {
        viewerContentEl.setAttribute("contenteditable", "true");
      }
      if (activePath === restore.path && sessionEpoch === restore.epoch) {
        restoreViewerFocus(restore.saved);
      }
    }
    autosaveSuspended = false;
    if (active && dirty) armAutosave();
    exitFlow = false;
    exitFlowEpoch = 0;
    replayPendingExternalChange();
  }

  function replayPendingExternalChange() {
    if (!pendingExternalChange) return;
    if (exitFlow || autosaveSuspended) return;
    const pending = pendingExternalChange;
    pendingExternalChange = null;
    if (!active || pending.path !== activePath) return;
    void handleExternalChange(pending.path, pending.data);
  }

  /* Show the one edit-exit dialog and resolve with its result, or null
   * when it refuses to open (or the session went stale while it waited). */
  function askExitDialog(mode, path, reason) {
    return new Promise((resolve) => {
      if (!NB.editExitDialog || typeof NB.editExitDialog.open !== "function") {
        resolve(null);
        return;
      }
      const epoch = exitFlowEpoch;
      suspendAutosave();
      const opened = NB.editExitDialog.open({
        mode: mode,
        path: path,
        reason: reason || "",
        onResult: function (result) {
          if (!flowLive(path, epoch)) {
            resolve(null);
            return;
          }
          resolve(result);
        },
      });
      if (!opened) resolve(null);
    });
  }

  /* Every "Discard and revert" goes through here: make the note read-only
   * for the GET window and run the one discard implementation. The caller's
   * callback runs as soon as active is false (inside exit()), before the
   * post-exit re-activate/render can resurrect a closing tab. */
  async function discardFromFlow(notifyClosed) {
    viewerContentEl.setAttribute("contenteditable", "false");
    let notified = false;
    const onExited = typeof notifyClosed === "function" ? function () {
      if (notified) return;
      notified = true;
      notifyClosed();
    } : null;
    const exited = await discardAndExit(onExited);
    if (exited && onExited && !notified) onExited();
    return exited;
  }

  /* Invoke exit(false) and notify once the session has exited. exit()'s
   * synchronous head clears active when no autosave is in flight, so a
   * clean exit notifies synchronously (tabs.close's deep-link path). */
  async function exitAfterFlow(notifyClosed) {
    const exiting = exit(false);
    if (!active && notifyClosed) notifyClosed();
    await exiting;
    if (!active && notifyClosed) notifyClosed();
    return !active;
  }

  /* One shared handler for a serialization throw on an explicit save/exit
   * path. The DOM is unsaveable; offer the one escape that does not
   * serialize, and otherwise leave the editor untouched. Returns whether
   * the user discarded and the session exited. */
  async function handleSerializeFailure(err) {
    if (discardInFlight) return false;
    const ownedFlow = !exitFlow;
    const ownedEpoch = ownedFlow ? beginExitFlow() : 0;
    const path = activePath;
    const reason = err && err.message ? err.message : String(err);
    // The table editor owns NB.dialog while open, which would refuse the
    // failure dialog; close it first so the failure can be shown and
    // Discard and revert can run.
    closeTableEditorIfOpen();
    pinFlowRestore(path);
    try {
      const result = await askExitDialog(DIALOG_MODE_FAILURE, path, reason);
      if (result !== DIALOG_RESULT_DISCARD) return false;
      return await discardFromFlow();
    } finally {
      if (ownedFlow) endExitFlow(ownedEpoch);
    }
  }

  async function onSave(e) {
    if (e) { e.stopPropagation(); e.preventDefault(); }
    if (!active || exitFlow) return false;
    try {
      await save();
    } catch (err) {
      console.warn("save failed:", err && err.message ? err.message : err);
    }
  }

  /* Save the current hybrid-edited DOM back to Markdown. Exposed via
   * NB.hybrid.save so the keyboard shortcut (NB.viewer.save()) can
   * delegate here. Returns a promise that resolves once the save is
   * written or the failure has been reported. Also shows a transient
   * "Saved" toast. */
  async function save() {
    if (!active || exitFlow) return false;
    try {
      // Let an in-flight autosave finish first so this explicit save is
      // the last write to reach the file (see awaitPendingAutosave).
      await awaitPendingAutosave();
      // An explicit save ends any non-keyboard input stream, and bare root
      // text left by dictation is given its block before anything
      // serializes, so the bytes and the live DOM describe the same note.
      cancelRootTextWrap();
      endNonKeyboardInputStream();
      clearCompositionCommit();
      wrapDictatedRootText();
      // A check deferred by an earlier write runs BEFORE this one
      // serializes (AC25).
      settlePendingCheck(false);
    } catch (err) {
      alert("Save failed: " + (err && err.message ? err.message : err));
      return;
    }
    let md;
    try {
      md = domToMarkdown();
    } catch (err) {
      await handleSerializeFailure(err);
      return;
    }
    autosavePausedNotified = false;
    try {
      let result;
      if (isNoOpMarkdown(md)) {
        // No edits: clear dirty and report success without a POST. The
        // user's words are already on disk byte-for-byte -- but the bytes
        // still have to match the view, so the no-write check runs
        // (AC18b/AC22).
        resetDirty();
        result = verifySessionRender(false);
      } else {
        result = await doSave(md);
      }
      // A rebuild states what happened; "Saved" would overwrite it.
      if (NB.app && NB.app.notify && !(result && result.rebuilt)) {
        NB.app.notify("Saved");
      }
    } catch (err) {
      alert("Save failed: " + (err && err.message ? err.message : err));
    }
  }

  /* The one exit path that can write. `silent` skips the confirm and saves
   * without asking: the toggle passes it when autosave is on, because
   * autosave already means "write without a prompt". */
  async function onClose(e, opts) {
    if (e) { e.stopPropagation(); e.preventDefault(); }
    // A second ✎, Mod+E or Close during the exit save would serialize and
    // POST the same bytes again, and would open a second exit flow. The
    // guard spans the awaits; `active` is only cleared at the end.
    if (!active || exitInFlight || exitFlow) return false;
    exitInFlight = true;
    const epoch = beginExitFlow();
    try {
      return await closeSession(opts || {});
    } finally {
      exitInFlight = false;
      endExitFlow(epoch);
    }
  }

  async function closeSession(opts) {
    const notifyClosed = onceCallback(opts && opts.onClosed);
    const path = activePath;
    const epoch = exitFlowEpoch;
    // Settle an autosave that is already mid-write: its bytes are older
    // than the DOM serialized below, and the exit save must be the last
    // write to reach the file. An async wait here is only needed when one
    // exists; a clean session stays synchronous for requestExit.
    if (autosaveInFlight) await awaitPendingAutosave();
    if (!flowLive(path, epoch)) return false;
    // No dictated chunk can target this session after the user asked to
    // leave. End the stream and give bare root text its block BEFORE the
    // deferred check and the serialization read the DOM.
    cancelRootTextWrap();
    endNonKeyboardInputStream();
    clearCompositionCommit();
    wrapDictatedRootText();
    // A deferred check is resolved BEFORE this save serializes (AC25).
    settlePendingCheck(true);
    let md;
    try {
      md = pendingMarkdown();
    } catch (err) {
      const exited = await handleSerializeFailure(err);
      if (exited) notifyClosed();
      return exited;
    }
    // Nothing to write: the bytes on disk still have to match the view
    // (AC18b/AC22); a mismatch is reported after the exit render.
    if (md == null) {
      verifySessionRender(true);
      return await exitAfterFlow(notifyClosed);
    }
    if (!opts.silent) {
      pinFlowRestore(path);
      const result = await askExitDialog(DIALOG_MODE_EXIT, path, "");
      if (result !== DIALOG_RESULT_SAVE && result !== DIALOG_RESULT_DISCARD) {
        return false;
      }
      if (result === DIALOG_RESULT_DISCARD) {
        return await discardFromFlow(notifyClosed);
      }
      // "Save and exit" serializes the live DOM AFTER the answer, so an
      // external reload accepted while the dialog waited is not overwritten.
      try {
        md = pendingMarkdown();
      } catch (err) {
        const exited = await handleSerializeFailure(err);
        if (exited) notifyClosed();
        return exited;
      }
      if (!flowLive(path, epoch)) return false;
      if (md == null) {
        verifySessionRender(true);
        return await exitAfterFlow(notifyClosed);
      }
    }
    let attempts = 0;
    // The loop covers bytes typed while a POST is in flight: doSave
    // re-seats the baseline on the written bytes, so the next
    // pendingMarkdown() returns only what landed after that snapshot.
    while (md != null && attempts < EXIT_SAVE_MAX_ATTEMPTS) {
      try {
        await doSave(md, { onExit: true });
      } catch (err) {
        alert("Save failed: " + (err && err.message ? err.message : err));
        return false;            // stay in the editor with the edits intact
      }
      attempts += 1;
      if (!flowLive(path, epoch)) return false;
      try {
        md = pendingMarkdown();
      } catch (err) {
        const exited = await handleSerializeFailure(err);
        if (exited) notifyClosed();
        return exited;
      }
    }
    // Remaining bytes after the retry cap: do not exit over them. Stay
    // active with the edits; the flow's finally re-arms autosave.
    if (md != null) return false;
    return await exitAfterFlow(notifyClosed);
  }

  /* Leave without discarding: autosave on means the user already opted into
   * saving without a prompt (the rule commitForTabSwitch follows), so exit
   * writes; autosave off opens the exit dialog, exactly like Close. Shared
   * by the toggle, tab close and reload; an optional onClosed runs once the
   * session exited. Stays synchronous. */
  function requestExit(opts) {
    const o = opts || {};
    const silent = o.silent === undefined ? autosaveEnabled() : !!o.silent;
    return onClose(null, { silent: silent, onClosed: o.onClosed });
  }

  /* Exit for a mode change (top-bar button, mode chords, tab menu, source
   * switch): resolves true only after the session has exited. A clean
   * session exits at once; dirty saves when autosave is on; with autosave
   * off the exit dialog asks, and Keep editing (or a failed save) stays in
   * WYSIWYG with the buffer intact. */
  async function exitForModeChange() {
    if (!active) return true;
    if (exitInFlight || exitFlow) return false;
    exitInFlight = true;
    const epoch = beginExitFlow();
    const path = activePath;
    try {
      if (autosaveInFlight) await awaitPendingAutosave();
      if (!flowLive(path, epoch)) return false;
      cancelRootTextWrap();
      endNonKeyboardInputStream();
      clearCompositionCommit();
      wrapDictatedRootText();
      settlePendingCheck(true);
      let md;
      try {
        md = pendingMarkdown();
      } catch (err) {
        return await handleSerializeFailure(err);
      }
      if (md == null) {
        verifySessionRender(true);
        await exit(false);
        return !active;
      }
      if (!autosaveEnabled()) {
        pinFlowRestore(path);
        const result = await askExitDialog(DIALOG_MODE_EXIT, path, "");
        if (result !== DIALOG_RESULT_SAVE && result !== DIALOG_RESULT_DISCARD) {
          return false;
        }
        if (result === DIALOG_RESULT_DISCARD) {
          return await discardFromFlow();
        }
        try {
          md = pendingMarkdown();
        } catch (err) {
          return await handleSerializeFailure(err);
        }
        if (!flowLive(path, epoch)) return false;
        if (md == null) {
          verifySessionRender(true);
          await exit(false);
          return !active;
        }
      }
      let attempts = 0;
      while (md != null && attempts < EXIT_SAVE_MAX_ATTEMPTS) {
        try {
          await doSave(md, { onExit: true });
        } catch (err) {
          alert("Save failed: " + (err && err.message ? err.message : err));
          return false;            // stay in the editor with the edits intact
        }
        attempts += 1;
        if (!flowLive(path, epoch)) return false;
        try {
          md = pendingMarkdown();
        } catch (err) {
          return await handleSerializeFailure(err);
        }
      }
      if (md != null) return false;
      await exit(false);
      return !active;
    } finally {
      exitInFlight = false;
      endExitFlow(epoch);
    }
  }

  /* The edit bar's Revert button: a dirty session asks in revert mode; a
   * clean session exits through the clean branch with no dialog. The
   * clean decision is the serialized-content diff, like a clean Close. */
  async function revert() {
    if (!active || exitFlow) return false;
    const epoch = beginExitFlow();
    const path = activePath;
    try {
      if (autosaveInFlight) await awaitPendingAutosave();
      if (!flowLive(path, epoch)) return false;
      cancelRootTextWrap();
      endNonKeyboardInputStream();
      clearCompositionCommit();
      wrapDictatedRootText();
      settlePendingCheck(true);
      let md;
      try {
        md = pendingMarkdown();
      } catch (err) {
        return await handleSerializeFailure(err);
      }
      if (md == null) {
        verifySessionRender(true);
        const exiting = exit(false);
        await exiting;
        return !active;
      }
      pinFlowRestore(path);
      const result = await askExitDialog(DIALOG_MODE_REVERT, path, "");
      if (result !== DIALOG_RESULT_DISCARD) return false;
      return await discardFromFlow();
    } finally {
      endExitFlow(epoch);
    }
  }

  async function toggle() {
    if (active) { await requestExit(); return; }
    const currentMode = (NB.viewer && NB.viewer.getEditMode)
      ? NB.viewer.getEditMode() : null;
    if (currentMode === "source-vim" || currentMode === "source-plain") {
      if (!NB.viewer.endEdit) return;
      NB.viewer.endEdit();
    }
    await enter();
  }

  /* Commit before navigating away (tab switch). If hybrid mode is
   * active with unsaved changes, save silently when autosave is on;
   * otherwise stash the buffer as a recoverable draft. A failed save
   * aborts the switch (return false). The decision is the serialized
   * content diff, not the `dirty` flag: a switch right after a keystroke
   * used to read a clean session and drop the edit. */
  async function commitForTabSwitch() {
    if (!active) return true;
    if (exitFlow) return false;
    const epoch = beginExitFlow();
    const path = activePath;
    try {
      if (autosaveInFlight) await awaitPendingAutosave();
      if (!flowLive(path, epoch)) return false;
      let md;
      try {
        md = pendingMarkdown();
      } catch (err) {
        return await handleSerializeFailure(err);
      }
      if (md == null) {
        await exit(false);
        return true;
      }
      // Autosave means the user opted into saving without a prompt, so a
      // tab switch still writes silently.
      if (autosaveEnabled()) {
        try {
          await doSave(md, { onExit: true });
        } catch (err) {
          alert("Save failed: " + (err && err.message ? err.message : err));
          return false;
        }
        await exit(false);
        return true;
      }
      // Otherwise keep the WYSIWYG buffer in the viewer cache and switch.
      // The preview shows the saved bytes; the tab dot and Recover bar
      // surface the draft, and recoverDraft() puts it back undoably.
      if (!NB.viewer || !NB.viewer.setDraft ||
          !NB.viewer.setDraft(path, { content: md, mode: "hybrid" })) {
        return false;
      }
      await exit(false);
      return true;
    } finally {
      endExitFlow(epoch);
    }
  }

  /* Put a stashed WYSIWYG buffer back on the live document. The caller
   * (viewer.recoverDraft) has already rendered the saved content, so
   * this enters hybrid on the saved baseline and then swaps in the draft;
   * pushSnapshot records it, making Ctrl+Z restore the saved content. */
  async function recoverDraft(md) {
    if (!active) await enter();
    if (!active) return false;
    renderMarkdown(md);
    dirty = true;
    pushSnapshot();
    scheduleDebugRefresh();
    NB.evt.emit("viewer:dirty-changed", { path: activePath, dirty: true });
    return true;
  }

  /* --- right-click context menu ----------------------------------- */
  /* A formatting context menu that pops up on right-click inside
   * #viewer-content while hybrid mode is active. It mirrors the edit
   * bar's actions so the user can format without reaching for the top
   * of the screen. Items are built fresh on each open (so labels can
   * adapt to the current selection context); the shared NB.menu module
   * owns rendering, positioning, closing, and keyboard navigation. */

  /* --- table operations ------------------------------------------- */

  /* Find the <table> that contains the current selection/caret, or null. */
  function getTableFromSelection() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    let node = sel.getRangeAt(0).commonAncestorContainer;
    if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
    if (!node || !node.closest) return null;
    const table = node.closest("table");
    return table && viewerContentEl.contains(table) ? table : null;
  }

  /* The <tr> that holds the current caret, or null. */
  function getRowFromSelection() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    let node = sel.getRangeAt(0).commonAncestorContainer;
    if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
    if (!node || !node.closest) return null;
    const row = node.closest("tr");
    return row && viewerContentEl.contains(row) ? row : null;
  }

  /* The <td>/<th> that holds the current caret, or null. */
  function getCellFromSelection() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    let node = sel.getRangeAt(0).commonAncestorContainer;
    if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
    if (!node || !node.closest) return null;
    const cell = node.closest("td,th");
    return cell && viewerContentEl.contains(cell) ? cell : null;
  }

  /* The th/td containing `node`, or null. */
  function cellForNode(node) {
    if (!node) return null;
    const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    const cell = el && el.closest ? el.closest("td,th") : null;
    return cell && viewerContentEl.contains(cell) ? cell : null;
  }

  /* The part of a non-collapsed selection that lies inside `cell`, or
   * null when the two do not overlap. Boundaries outside the cell are
   * clamped to its contents, so a fully covered cell yields a range from
   * its first child to its last. */
  function cellSelectionSlice(range, cell) {
    if (!range.intersectsNode(cell)) return null;
    const slice = range.cloneRange();
    if (!cell.contains(slice.startContainer)) slice.setStart(cell, 0);
    if (!cell.contains(slice.endContainer)) {
      slice.setEnd(cell, cell.childNodes.length);
    }
    return slice.collapsed ? null : slice;
  }

  /* A non-collapsed selection that starts or ends in a table cell. A
   * selection wholly inside ONE cell is deliberately not reported: the
   * engine's own intra-cell delete is safe and must keep working. Anything
   * else -- two cells, a cell to an outside paragraph, two different
   * tables -- must be claimed so the engine never removes rows or
   * headers. A selection with BOTH endpoints outside a table is NOT
   * claimed: a table fully inside it is an ordinary block the native
   * delete may remove whole (Ctrl+A + Delete must clear the note). */
  function tableCellSelectionForDelete() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    const startCell = cellForNode(range.startContainer);
    const endCell = cellForNode(range.endContainer);
    if (!startCell && !endCell) return null;
    if (startCell && endCell && startCell === endCell) return null;
    const tableSet = new Set();
    if (startCell) tableSet.add(startCell.closest("table"));
    if (endCell) tableSet.add(endCell.closest("table"));
    const tables = [];
    viewerContentEl.querySelectorAll("table").forEach((table) => {
      if (tableSet.has(table) || range.intersectsNode(table)) {
        tableSet.add(table);
        tables.push(table);
      }
    });
    const cells = [];
    tables.forEach((table) => {
      if (!table || !viewerContentEl.contains(table)) return;
      table.querySelectorAll("td,th").forEach((cell) => {
        if (cellSelectionSlice(range, cell)) cells.push(cell);
      });
    });
    return cells.length ? { range, cells, tables } : null;
  }

  function deleteRangeContents(range) {
    if (!range || range.collapsed) return;
    try {
      range.deleteContents();
    } catch (_) {}
  }

  /* True when `range` covers the whole CONTENT of `li`. The check is
   * boundary- and element-aware: formatting whitespace is not content,
   * but an unselected nested list, image, or checkbox is. A selection that
   * starts or ends inside the item must have no item content on that side,
   * so a partial line still takes the browser's ordinary text delete. */
  function rangeCoversListItem(li, range) {
    if (!li || !range || !range.intersectsNode(li)) return false;
    if (li.closest("table")) return false;
    const cb = taskCheckboxOf(li);
    if (li.contains(range.startContainer)) {
      const before = document.createRange();
      try {
        // A task checkbox is a marker, not content: selecting the item's
        // words must still count as covering the whole item.
        if (cb) before.setStartAfter(cb);
        else before.selectNodeContents(li);
        before.setEnd(range.startContainer, range.startOffset);
      } catch (_) { return false; }
      if (rangeHasContent(before)) return false;
    }
    if (li.contains(range.endContainer)) {
      const after = document.createRange();
      try {
        after.selectNodeContents(li);
        after.setStart(range.endContainer, range.endOffset);
      } catch (_) { return false; }
      if (rangeHasContent(after)) return false;
    }
    return true;
  }

  /* True when a range carries content beyond plain text: text is the
   * common case, and the element branch also catches an image, rule,
   * checkbox, line box, or rendered plugin block. Used by the selection
   * guards so a non-text fragment outside the covered items is not
   * silently kept while the item is removed. */
  function selectionGapHasContent(range) {
    if (!range || range.collapsed) return false;
    if (rangeHasContent(range)) return true;
    const frag = range.cloneContents();
    return !!frag.querySelector(
      PLUGIN_CONTAINER_SELECTOR + ",[" + ATOMIC_BLOCK_MARKER + "]");
  }

  /* The outermost list items a non-collapsed selection covers. An inner
   * item whose parent is also covered is dropped: removing the parent
   * takes the subtree with it. */
  function coveredListItemsForDelete(range) {
    const covered = [];
    viewerContentEl.querySelectorAll("li").forEach((li) => {
      if (rangeCoversListItem(li, range)) covered.push(li);
    });
    if (!covered.length) return [];
    const set = new Set(covered);
    return covered.filter((li) => {
      for (let p = li.parentElement; p && p !== viewerContentEl; p = p.parentElement) {
        if (p.tagName === "LI" && set.has(p)) return false;
      }
      return true;
    });
  }

  /* Remove `list` and every list ancestor left with no items. A nested
   * list's parent item keeps its own text and stays. */
  function removeEmptyListChain(list) {
    let empty = list;
    while (empty && empty.isConnected &&
           (empty.tagName === "UL" || empty.tagName === "OL") &&
           !empty.querySelector("li")) {
      const parent = empty.parentElement;
      empty.remove();
      empty = parent && (parent.tagName === "UL" || parent.tagName === "OL")
        ? parent : null;
    }
  }

  /* True when a blockquote holds no content any more: removing its last
   * list must not leave a bare ">" line in the note. */
  function bareBlockquoteAfterList(bq) {
    if (!bq || bq.tagName !== "BLOCKQUOTE") return false;
    if (bq.textContent.replace(/\u200B/g, "").trim()) return false;
    return !bq.querySelector(
      "blockquote,ul,ol,pre,table,img,hr,canvas,svg,iframe,input");
  }

  /* True when the selection is that item's own text, not a structural
   * selection of the item: a range reaching into a nested list is
   * structure, and a range outside the item is not this item's edit. */
  function selectionClearIsContentOnly(range, li) {
    if (!li) return false;
    if (!li.contains(range.startContainer) || !li.contains(range.endContainer)) {
      return false;
    }
    const nested = li.querySelector("ul,ol");
    if (nested && range.intersectsNode && range.intersectsNode(nested)) {
      return false;
    }
    return true;
  }

  /* Empty one item's own content and keep its line. The marker (and a task
   * checkbox, which is also a marker) is not content; the caret goes to the
   * content start so the next keystroke fills the empty line. */
  function clearListItemContent(li) {
    const box = taskCheckboxOf(li);
    // Remove every node that does not hold the checkbox. A loose task item
    // wraps its content in a <p>, so the clear has to descend to the box's
    // own container instead of skipping the whole paragraph (which deleted
    // nothing and left the key looking dead).
    const clearDeep = (el) => {
      Array.from(el.childNodes).forEach((n) => {
        if (box && (n === box || n.contains(box))) {
          if (n.nodeType === Node.ELEMENT_NODE) clearDeep(n);
          return;
        }
        el.removeChild(n);
      });
    };
    clearDeep(li);
    ensureListMarker(li);
    viewerContentEl.focus({ preventScroll: true });
    // The content start is after the marker: after the checkbox for a task
    // item, not at the item boundary (a caret there types before the box, and
    // a stale selection typed over it). taskCaretHost only guarantees a text
    // node after the box; the range has to be placed in it.
    if (box) {
      const host = taskCaretHost(box);
      const r = document.createRange();
      r.setStart(host, 0);
      r.collapse(true);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
    } else {
      caretToStart(li);
    }
    onContentChange();
    return true;
  }

  /* Delete every list item fully covered by the selection, then put the
   * caret on the nearest surviving edge. This is the structural path for
   * Ctrl+X / Shift+Delete and for Delete/Backspace over a whole item: the
   * native text delete leaves an empty item behind, which the hybrid
   * placeholder paints as a stray bullet the saved Markdown then hides. */
  function deleteListSelection(cut) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return false;
    const range = sel.getRangeAt(0);
    if (!viewerContentEl.contains(range.startContainer) ||
        !viewerContentEl.contains(range.endContainer)) return false;
    const items = coveredListItemsForDelete(range);
    if (!items.length) return false;
    // A selection made of exactly one item's CONTENT (SelectBlock, or a
    // mouse selection of its text) clears that text and keeps the item: the
    // marker is not content, and removing the last item used to delete the
    // whole list with it (priority doc decision 19). Removing items is for a
    // selection of whole items -- two or more, one that reaches past its own
    // text, or a cut, which already copied the line and must take it away.
    if (!cut && items.length === 1 && selectionClearIsContentOnly(range, items[0])) {
      return clearListItemContent(items[0]);
    }
    const first = items[0];
    const last = items[items.length - 1];
    // Only a selection made entirely of whole list items is ours. Check
    // the element content outside the items, not just their text: an
    // image, rule, or rendered block would otherwise survive while the
    // items the clipboard holds are removed.
    if (!first.contains(range.startContainer)) {
      const before = document.createRange();
      try {
        before.setStart(range.startContainer, range.startOffset);
        before.setEndBefore(first);
      } catch (_) { return false; }
      if (selectionGapHasContent(before)) return false;
    }
    if (!last.contains(range.endContainer)) {
      const after = document.createRange();
      try {
        after.setStartAfter(last);
        after.setEnd(range.endContainer, range.endOffset);
      } catch (_) { return false; }
      if (selectionGapHasContent(after)) return false;
    }
    for (let i = 0; i + 1 < items.length; i += 1) {
      const gap = document.createRange();
      try {
        gap.setStartAfter(items[i]);
        gap.setEndBefore(items[i + 1]);
      } catch (_) { return false; }
      if (selectionGapHasContent(gap)) return false;
    }
    const list = first.parentElement;
    if (!list || (list.tagName !== "UL" && list.tagName !== "OL")) return false;
    const prev = first.previousElementSibling;
    const next = last.nextElementSibling;
    const parentLi = list.parentElement && list.parentElement.closest("li");
    const topList = topLevelBlock(list);
    const prevHost = topList ? caretHostBeside(topList, -1) : null;
    const nextHost = topList ? caretHostBeside(topList, 1) : null;
    const topParent = topList ? topList.parentNode : null;
    const topAnchor = topList ? topList.nextSibling : null;
    // A selection may cross more than one list; every emptied container
    // must go, not only the first item's list.
    const affectedLists = new Set();
    const quotes = new Set();
    items.forEach((li) => {
      if (li.parentElement) affectedLists.add(li.parentElement);
      for (let p = li.parentElement; p && p !== viewerContentEl; p = p.parentElement) {
        if (p.tagName === "BLOCKQUOTE") quotes.add(p);
      }
    });

    items.forEach((li) => li.remove());
    affectedLists.forEach(removeEmptyListChain);
    Array.from(quotes)
      .sort((a, b) => (a.contains(b) ? 1 : b.contains(a) ? -1 : 0))
      .forEach((bq) => {
        if (bq.isConnected && bareBlockquoteAfterList(bq)) bq.remove();
      });

    viewerContentEl.focus();
    const prevHostLive = prevHost && prevHost.isConnected ? prevHost : null;
    const nextHostLive = nextHost && nextHost.isConnected ? nextHost : null;
    if (prev && prev.isConnected && prev.tagName === "LI") {
      setSelectionToRange(listItemCaretRange(prev, true));
    } else if (next && next.isConnected && next.tagName === "LI") {
      setSelectionToRange(listItemCaretRange(next, false));
    } else if (parentLi && parentLi.isConnected) {
      setSelectionToRange(listItemCaretRange(parentLi, true));
    } else if (topList && topList.isConnected) {
      caretToEdge(topList, true);
    } else if (prevHostLive || nextHostLive) {
      caretToEdge(prevHostLive || nextHostLive, !!prevHostLive);
    } else if (topParent) {
      const p = document.createElement("p");
      p.setAttribute("data-hybrid-caret", "1");
      topParent.insertBefore(p, topAnchor);
      caretToStart(p);
    }
    onContentChange();
    return true;
  }

  /* For a CUT, the clipboard already holds the WHOLE selection, so the
   * note deletion must match it. The cell slices above keep every table
   * intact; this removes the selected text in the gaps before, between,
   * and after the intersected tables. Anchored on the table elements,
   * which the cell clearing never removes. */
  function deleteTableSelectionGaps(info, startInCell, endInCell) {
    const tables = info.tables.filter((table) => table.isConnected);
    if (!tables.length) return;
    const first = tables[0];
    const last = tables[tables.length - 1];
    if (!endInCell) {
      const gap = document.createRange();
      try {
        gap.setStartAfter(last);
        gap.setEnd(info.range.endContainer, info.range.endOffset);
        deleteRangeContents(gap);
      } catch (_) {}
    }
    for (let i = tables.length - 1; i > 0; i -= 1) {
      const gap = document.createRange();
      try {
        gap.setStartAfter(tables[i - 1]);
        gap.setEndBefore(tables[i]);
        deleteRangeContents(gap);
      } catch (_) {}
    }
    if (!startInCell) {
      const gap = document.createRange();
      try {
        gap.setStart(info.range.startContainer, info.range.startOffset);
        gap.setEndBefore(first);
        deleteRangeContents(gap);
      } catch (_) {}
    }
  }

  /* Delete a table-crossing selection WITHOUT letting the engine remove
   * rows, columns, or headers: clear each intersecting cell's selected
   * text and keep the table's full shape. A fully covered cell becomes
   * empty; a partly covered one loses only the selected part. The caret
   * returns to the original deletion start when that boundary survived,
   * otherwise to the first affected cell's start. */
  function deleteTableCellSelection(includeOutside) {
    const info = tableCellSelectionForDelete();
    if (!info) return false;
    const startInCell = !!cellForNode(info.range.startContainer);
    const endInCell = !!cellForNode(info.range.endContainer);
    const startContainer = info.range.startContainer;
    const startOffset = info.range.startOffset;
    const firstCell = info.cells[0];
    info.cells.forEach((cell) => {
      const slice = cellSelectionSlice(info.range, cell);
      if (!slice) return;
      const full = slice.startContainer === cell && slice.startOffset === 0 &&
        slice.endContainer === cell && slice.endOffset === cell.childNodes.length;
      if (full) {
        while (cell.firstChild) cell.removeChild(cell.firstChild);
      } else {
        slice.deleteContents();
      }
    });
    if (includeOutside) deleteTableSelectionGaps(info, startInCell, endInCell);
    viewerContentEl.focus();
    let restored = false;
    if (startContainer && viewerContentEl.contains(startContainer)) {
      let offset = startOffset;
      if (startContainer.nodeType === Node.TEXT_NODE) {
        offset = Math.min(offset, startContainer.nodeValue.length);
      } else if (startContainer.nodeType === Node.ELEMENT_NODE) {
        offset = Math.min(offset, startContainer.childNodes.length);
      }
      try {
        const r = document.createRange();
        r.setStart(startContainer, offset);
        r.collapse(true);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
        restored = true;
      } catch (_) {}
    }
    if (!restored) caretToEdge(firstCell, false);
    onContentChange();
    return true;
  }

  /* Insert a row above or below the given row. Copies the cell count
   * from the row's own cells so the new row lines up. "Above" is refused
   * on the header row: GFM tables must keep the header first, and a
   * plain row inserted above it would silently demote the real header
   * to a body row on save. */
  function insertRow(row, position) {
    if (!row) return;
    const table = row.closest("table");
    if (!table) return;
    if (position === "above" && row === table.rows[0]) return;
    const cells = Array.from(row.cells);
    const newRow = document.createElement("tr");
    cells.forEach((cell) => {
      const tag = cell.tagName === "TH" ? "th" : "td";
      const nc = document.createElement(tag);
      nc.innerHTML = "&nbsp;";
      newRow.appendChild(nc);
    });
    if (position === "above") row.parentNode.insertBefore(newRow, row);
    else if (row.nextSibling) row.parentNode.insertBefore(newRow, row.nextSibling);
    else row.parentNode.appendChild(newRow);
    onContentChange();
  }

  /* The reason deleteRow refuses `row`, or "" when it may act. Mirrors
   * the guard exactly so the context menu and the action cannot drift.
   * The FIRST row is always protected -- it is the header, or the lone
   * body row of a headerless table, which GFM still needs as a heading.
   * header + one body row is the minimum shape. */
  function deleteRowBlockedReason(row) {
    if (!row) return "No row selected";
    const table = row.closest("table");
    if (!table) return "No table selected";
    const rows = Array.from(table.rows);
    if (row === rows[0]) return "The header row cannot be deleted";
    if (rows.length <= 2) return "A table needs a header and one body row";
    return "";
  }

  function canDeleteRow(row) {
    return deleteRowBlockedReason(row) === "";
  }

  /* Delete the given row. The first row (header, or a headerless table's
   * lone body row) is never deletable, and the last body row is protected
   * too: header + one row is the minimum shape. The drag overlay
   * aria-disables its "-" for the same reason. */
  function deleteRow(row) {
    if (!canDeleteRow(row)) return;
    row.remove();
    onContentChange();
  }

  /* Insert a column to the left or right of the current cell's column.
   * Adds a cell to every row at the matching index. */
  function insertCol(cell, position) {
    if (!cell) return;
    const table = cell.closest("table");
    const idx = cell.cellIndex;
    Array.from(table.rows).forEach((row) => {
      const cells = Array.from(row.cells);
      const ref = cells[idx];
      const tag = ref && ref.tagName === "TH" ? "th" : "td";
      const nc = document.createElement(tag);
      nc.innerHTML = "&nbsp;";
      if (ref) {
        if (position === "left") ref.parentNode.insertBefore(nc, ref);
        else if (ref.nextSibling) ref.parentNode.insertBefore(nc, ref.nextSibling);
        else ref.parentNode.appendChild(nc);
      } else {
        row.appendChild(nc);
      }
    });
    onContentChange();
  }

  /* True when deleteCol may act on `cell`'s column. Mirrors the guard
   * exactly so the context menu and the action cannot drift. */
  function canDeleteColumn(cell) {
    if (!cell) return false;
    const table = cell.closest("table");
    if (!table) return false;
    const first = table.rows[0];
    return !(first && first.cells.length <= 1);
  }

  /* Delete the current cell's column from every row. The last remaining
   * column is protected: GFM cannot represent a zero-column table, and
   * the drag overlay aria-disables its column "-" for the same reason
   * (a table needs at least one column). */
  function deleteCol(cell) {
    if (!canDeleteColumn(cell)) return;
    const table = cell.closest("table");
    const first = table.rows[0];
    const idx = cell.cellIndex;
    Array.from(table.rows).forEach((row) => {
      const cells = Array.from(row.cells);
      if (cells[idx]) cells[idx].remove();
    });
    onContentChange();
  }

  /* Remove the whole table element. */
  function deleteTable(table) {
    if (!table) return;
    table.remove();
    onContentChange();
  }

  /* Promote the first row to a header row (all TH cells). A table that
   * already has a header is left as-is: GFM tables MUST have a heading
   * row, so the old two-way toggle could remove the separator and leave
   * a headerless table that turndown can only round-trip as raw HTML.
   * The action therefore only ever adds the header. */
  function toggleHeaderRow(table) {
    if (!table) return;
    const first = table.rows[0];
    if (!first) return;
    const cells = Array.from(first.cells);
    const isHeader = cells.some((c) => c.tagName === "TH");
    if (isHeader) return;
    cells.forEach((c) => {
      const nc = document.createElement("th");
      while (c.firstChild) nc.appendChild(c.firstChild);
      c.replaceWith(nc);
    });
    onContentChange();
  }

  /* --- row / column reordering ------------------------------------ */
  /* Shared by the drag overlay (table-edit.js) and the keyboard /
   * context-menu paths. Every completed move is ONE undo step: the
   * pending typing snapshot is flushed first (so the move isn't
   * coalesced into preceding keystrokes), then the DOM is mutated by
   * MOVING the existing nodes -- never cloning -- so th/td tags, align
   * attributes, checkboxes and inline formatting all travel with the
   * row/column. The selection is cleared before detaching because a
   * live Range over a detached node glitches the caret in both engines. */

  /* Commit any pending (debounced) history snapshot immediately, so a
   * structural move lands as its own undo step rather than being
   * coalesced into the keystrokes before it. Same pattern undo() uses. */
  function flushPendingSnapshot() {
    if (historyTimer) {
      clearTimeout(historyTimer);
      historyTimer = null;
      pushSnapshot();
    }
  }

  /* Snapshot the DOM as it stands before a new fence is inserted. A pending
   * input debounce would otherwise run after the mutation and snapshot the
   * created fence in place of the block it replaced; the caller then pushes
   * the post-creation snapshot synchronously (onContentChange snapshotNow). */
  function beginCreationUndoStep() {
    if (inputDebounce) {
      clearTimeout(inputDebounce);
      inputDebounce = null;
    }
    if (historyTimer) {
      clearTimeout(historyTimer);
      historyTimer = null;
    }
    pushSnapshot();
  }

  /* True when the table contains merged cells. GFM cannot represent
   * colspan/rowspan (marked never emits them, so any span came from
   * pasted HTML); reordering such a table is refused rather than
   * silently normalising the user's data. */
  function tableHasSpans(table) {
    return !!table.querySelector("td[colspan],th[colspan],td[rowspan],th[rowspan]");
  }

  /* Move `srcRow` before `before` (null = append at the end). The
   * header row (rows[0]) is pinned: callers never pass it and it is
   * never a boundary target. Returns true when the table changed. */
  function moveRow(srcRow, before) {
    if (!srcRow) return false;
    const tbody = srcRow.parentNode;
    if (!tbody || !srcRow.parentNode) return false;
    if (before === srcRow || before === srcRow.nextElementSibling) return false;
    const header = srcRow.closest("table") && srcRow.closest("table").rows[0];
    if (srcRow === header) return false;
    if (before && before.parentNode !== tbody) return false;
    if (before === srcRow.nextElementSibling) return false;
    clearSelection();
    flushPendingSnapshot();
    tbody.insertBefore(srcRow, before);
    onContentChange();
    return true;
  }

  /* Move the column `srcIndex` to `destIndex` in every row. The
   * reference index is computed on the ORIGINAL cells array before any
   * node is detached (insertBefore removes the node from its old
   * position itself). Ragged rows missing that index are skipped.
   * Returns true when the table changed. */
  function moveCol(table, srcIndex, destIndex) {
    if (!table || srcIndex === destIndex) return false;
    const n = Math.max(...Array.from(table.rows).map((r) => r.cells.length));
    if (srcIndex < 0 || destIndex < 0 || srcIndex >= n || destIndex >= n) return false;
    if (tableHasSpans(table)) return false;
    clearSelection();
    flushPendingSnapshot();
    let moved = false;
    Array.from(table.rows).forEach((row) => {
      const cells = Array.from(row.cells);
      if (srcIndex >= cells.length) return;
      const cell = cells[srcIndex];
      const ref = (srcIndex < destIndex)
        ? (cells[destIndex + 1] || null)
        : (cells[destIndex] || null);
      row.insertBefore(cell, ref);
      moved = true;
    });
    if (moved) onContentChange();
    return moved;
  }

  /* Clear any text selection (see moveRow/moveCol rationale). */
  function clearSelection() {
    const sel = window.getSelection();
    if (sel && sel.rangeCount) sel.removeAllRanges();
  }

  /* Cycle the alignment of a whole column: left -> center -> right ->
   * left. Alignment is the one per-column property Markdown persists
   * (`:--` / `:-:` / `--:`), so it travels with the cells and
   * round-trips through domToMarkdown. */
  /* Append a column at the end of the table (the overlay's "+"
   * button). Uses the last header cell as the anchor so insertCol
   * creates a th in the header and td elsewhere, matching the column
   * before it. The cell tag for each row comes from that row's last
   * cell inside insertCol. */
  function insertColAfterTable(table) {
    if (!table || !table.rows.length) return;
    const last = table.rows[0].cells[table.rows[0].cells.length - 1];
    if (!last) return;
    insertCol(last, "right");
  }

  function cycleColAlign(cell) {
    if (!cell) return;
    const table = cell.closest("table");
    if (!table) return;
    const idx = cell.cellIndex;
    const order = { left: "center", center: "right", right: "left" };
    // The header cell carries the column's current alignment.
    const head = table.rows[0] && table.rows[0].cells[idx];
    const cur = (head && head.getAttribute("align")) || "left";
    const next = order[cur] || "center";
    Array.from(table.rows).forEach((row) => {
      const c = row.cells[idx];
      if (c) c.setAttribute("align", next);
    });
    onContentChange();
  }

  /* Keyboard/menu wrappers: resolve the caret's row/column and move it
   * one slot. After the move the caret follows into the moved row /
   * column's first cell, so pressing the chord again moves the same
   * item again. */
  function moveRowBySelection(dir) {
    const row = getRowFromSelection();
    if (!row) return;
    const header = row.closest("table").rows[0];
    if (row === header) return;
    const target = dir === "up" ? row.previousElementSibling : row.nextElementSibling;
    // Never move the header: moving down from the row under it must
    // skip the header, and moving up onto it is a no-op.
    const before = (dir === "up")
      ? (target && target !== header ? target : null)
      : (target ? target.nextElementSibling : null);
    if (dir === "down" && !target) return;      // already last
    if (dir === "up" && (!target || target === header)) return;
    if (moveRow(row, before)) focusRow(row);
  }

  function moveColBySelection(dir) {
    const cell = getCellFromSelection();
    if (!cell) return;
    const table = cell.closest("table");
    const src = cell.cellIndex;
    const dest = src + (dir === "left" ? -1 : 1);
    const n = table.rows[0] ? table.rows[0].cells.length : 0;
    if (dest < 0 || dest >= n) return;
    if (moveCol(table, src, dest)) focusCol(table, dest);
  }

  /* Put the caret at the start of a row's first cell. */
  function focusRow(row) {
    const cell = row && row.cells && row.cells[0];
    focusCell(cell);
  }

  /* Put the caret at the start of row 0's cell in column `idx` (the
   * header cell), so a follow-up Move column chord targets the same
   * column again. */
  function focusCol(table, idx) {
    const head = table && table.rows[0] && table.rows[0].cells[idx];
    focusCell(head);
  }

  /* Put the caret at the start of the given cell. */
  function focusCell(cell) {
    if (!cell || !viewerContentEl.contains(cell)) return;
    cell.focus({ preventScroll: true });
    const sel = window.getSelection();
    if (!sel) return;
    const r = document.createRange();
    r.selectNodeContents(cell);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
  }

  /* --- list-item reordering --------------------------------------- */
  /* The drag overlay (list-edit.js) resolves (target item T, side,
   * depth) from pointer geometry and commits through moveListItem();
   * the keyboard path calls moveItemBySelection(). The mutation MOVES
   * the existing <li> -- never a clone -- so its whole subtree (nested
   * lists, text, inline markup, task checkboxes) travels with it. A
   * refused or no-op drop is decided BEFORE flushPendingSnapshot(), so
   * the undo history is untouched (the moveRow rule). */

  /* The movable container of `li`: its outermost <ul>/<ol> ancestor
   * WITHOUT crossing a blockquote or a table cell. A list nested
   * directly under another list's <li> shares that outer list as its
   * container; a quoted list and an in-cell list are their own
   * containers, so a drop can never move an item out of its quote or
   * cell (cross-container drops are then refused by identity). */
  function listContainer(li) {
    const list = li && li.closest ? li.closest("ul,ol") : null;
    if (!list) return null;
    let cur = list;
    for (;;) {
      const parent = cur.parentElement;
      if (!parent) break;
      // An editing-scope boundary ends the walk: a list under a quote or
      // a cell is its own container, and a list at the root has no outer
      // list to share.
      if (/^(BLOCKQUOTE|TD|TH)$/.test(parent.tagName)) break;
      const outer = parent.closest ? parent.closest("ul,ol") : null;
      if (!outer || outer === cur) break;
      cur = outer;
    }
    return cur;
  }

  /* Every <li> in a movable container, in document order. */
  function listItems(container) {
    return container ? Array.from(container.querySelectorAll("li")) : [];
  }

  /* How many list levels `li` sits below its container: a direct child
   * of the container is 0, its grandchildren 1, ... */
  function listItemDepth(li, container) {
    let d = 0;
    let node = li.parentElement;
    while (node && node !== container) {
      if (/^(UL|OL)$/.test(node.tagName)) d += 1;
      node = node.parentElement;
    }
    return d;
  }

  /* The <li> ancestor of `li` (or `li` itself) at list-depth `depth`
   * relative to `container`, or null. */
  function listItemAtDepth(li, depth, container) {
    let node = li;
    let d = listItemDepth(li, container);
    while (d > depth && node) {
      node = node.parentElement && node.parentElement.closest("li");
      d -= 1;
    }
    return d === depth ? node : null;
  }

  /* The deepest last <li> of `li`'s own subtree: the item above the
   * boundary when a drop lands after `li`. */
  function lastListItemOf(li) {
    const childList = li.querySelector(":scope > ul, :scope > ol");
    if (!childList || !childList.lastElementChild) return li;
    return lastListItemOf(childList.lastElementChild);
  }

  /* The item immediately above the boundary (target, side) in document
   * order, or null at a first boundary (no preceding item at T's level).
   * The parent <li> is deliberately NOT a fallback: it is not a sibling
   * of the boundary. */
  function itemAboveBoundary(target, side) {
    if (side === "after") return lastListItemOf(target);
    let prev = target.previousElementSibling;
    while (prev && prev.tagName !== "LI") prev = prev.previousElementSibling;
    if (prev) return lastListItemOf(prev);
    return null;
  }

  /* Resolve a requested drop to a {list, before, createParent} target
   * WITHOUT mutating the DOM (list-edit.js draws the drop line from it;
   * only moveListItem commits). `list` is null and `createParent` set
   * when a new child list must be created. Returns null when the drop is
   * refused: a target outside `item`'s movable container, inside `item`'s
   * own subtree, or `item` itself. `depth` is the nesting level the
   * pointer's rail picked; it is clamped to the legal range here, so a
   * cross-container target is impossible to reach. */
  function resolveListItemMove(item, target, side, depth) {
    if (!item || !target) return null;
    if (!viewerContentEl.contains(item) || !viewerContentEl.contains(target)) return null;
    const container = listContainer(item);
    if (!container || listContainer(target) !== container) return null;
    if (item === target || item.contains(target)) return null;
    const base = 0;
    const td = listItemDepth(target, container);
    const prev = itemAboveBoundary(target, side);
    // With a preceding item, nesting one level under it is legal. At a
    // first boundary the ceiling collapses to T's own depth: a sibling
    // before T (in T's own list), never a nest under it (§4.7.2 table
    // rule, "clamped to T's depth when there is none"). For the
    // container's first item td === base, so it also collapses to base.
    const maxDepth = prev ? listItemDepth(prev, container) + 1 : td;
    let d = Number.isFinite(depth) ? Math.round(depth) : td;
    d = Math.max(base, Math.min(d, maxDepth, td + 1));
    if (d <= td) {
      const anchor = listItemAtDepth(target, d, container);
      if (!anchor || !anchor.parentElement) return null;
      return { list: anchor.parentElement,
               before: (side === "before") ? anchor : anchor.nextElementSibling,
               createParent: null };
    }
    if (side === "after") {
      const childList = target.querySelector(":scope > ul, :scope > ol");
      return { list: childList || null,
               before: childList ? childList.firstElementChild : null,
               createParent: childList ? null : target };
    }
    // side "before" at depth td+1: under T's preceding sibling, else
    // clamped back to T's own depth. `prevSib === item` is the same
    // "none" case: nesting under the moved item itself would be a cycle.
    const anchor = listItemAtDepth(target, td, container);
    const prevSib = anchor && anchor.previousElementSibling;
    if (!prevSib || prevSib.tagName !== "LI" || prevSib === item) {
      return { list: anchor.parentElement, before: anchor, createParent: null };
    }
    const childList = prevSib.querySelector(":scope > ul, :scope > ol");
    return { list: childList || null,
             before: childList ? childList.firstElementChild : null,
             createParent: childList ? null : prevSib };
  }

  /* Move `item` (subtree and all) to the position (target, side, depth)
   * resolves to. Refuses and returns false -- BEFORE any flush or
   * mutation -- for a cross-container / own-subtree / non-list drop and
   * for a drop at the item's current position. One committed move is ONE
   * undo step: the pending typing snapshot is flushed first, then the
   * existing <li> is moved and onContentChange() pushes the post-drop
   * snapshot. A source list left empty is removed (indentListItem's
   * rule). A new destination list takes the moved item's SOURCE list
   * type. */
  function moveListItem(item, target, side, depth) {
    if (!item || !item.parentNode) return false;
    const dest = resolveListItemMove(item, target, side, depth);
    if (!dest) return false;
    // No-op only when the resolved position IS the item's current parent
    // and next sibling. A null `before` on a freshly created child list
    // must not be mistaken for `item.nextElementSibling === null`.
    if (dest.list === item.parentNode &&
        (dest.before === item || dest.before === item.nextElementSibling)) {
      return false;
    }
    const sourceList = item.parentNode;
    if (!/^(UL|OL)$/.test(sourceList ? sourceList.tagName : "")) return false;
    clearSelection();
    flushPendingSnapshot();
    let list = dest.list;
    if (!list) {
      list = document.createElement(sourceList.tagName);
      dest.createParent.appendChild(list);
    }
    list.insertBefore(item, dest.before || null);
    if (sourceList !== list && !sourceList.firstElementChild) sourceList.remove();
    focusListItem(item);
    onContentChange();
    NB.evt.emit("list:item-moved", { item });
    return true;
  }

  /* Keyboard/menu path: swap the caret's list item with its previous /
   * next sibling. The caret follows into the moved item so the command
   * repeats. */
  function moveItemBySelection(dir) {
    const ctx = caretListItem();
    const li = ctx && ctx.li;
    if (!li || !li.parentNode) return false;
    const sibling = dir === "up" ? li.previousElementSibling : li.nextElementSibling;
    if (!sibling || sibling.tagName !== "LI") return false;
    const container = listContainer(li);
    if (!container) return false;
    const depth = listItemDepth(li, container);
    return (dir === "up")
      ? moveListItem(li, sibling, "before", depth)
      : moveListItem(li, sibling, "after", depth);
  }

  /* Put the caret at the start of a list item's own content, AFTER its
   * checkbox when it is a task item (the taskItemRule shape), so a
   * follow-up Move command targets the same item and typing does not
   * land before the checkbox ("- X[ ] buy milk"). An empty plain item
   * gets a caret line box so the caret has a line to sit on. Mirrors
   * focusRow. */
  function focusListItem(li) {
    if (!li || !viewerContentEl.contains(li)) return;
    const sel = window.getSelection();
    if (!sel) return;
    const r = document.createRange();
    const cb = taskCheckboxOf(li);
    if (cb) {
      r.setStartAfter(cb);
      r.collapse(true);
    } else {
      if (!li.textContent && !li.querySelector("img,br,canvas,svg,iframe")) {
        const br = document.createElement("br");
        br.setAttribute(CARET_BR_ATTR, "1");
        li.appendChild(br);
      }
      r.selectNodeContents(li);
      r.collapse(true);
    }
    sel.removeAllRanges();
    sel.addRange(r);
  }

  /* Add the marked caret <br> the drag uses to give a zero-height list
   * item a line box before measuring, and return the exact node added
   * (null when the item already has a box). The <br> is hash-stripped and
   * stripped on save (prepareTurndownClone), so it can never reach the
   * note; the caller removes the SAME node after measuring, so an
   * enter-time caret <br> elsewhere in the subtree is never disturbed. */
  function addMeasureLineBox(li) {
    if (!li) return null;
    if (li.textContent || li.querySelector("img,br,canvas,svg,iframe,input,hr")) {
      return null;
    }
    const br = document.createElement("br");
    br.setAttribute(CARET_BR_ATTR, "1");
    li.appendChild(br);
    return br;
  }

  function stripMeasureLineBox(br) {
    if (br && br.parentNode) br.parentNode.removeChild(br);
  }

  /* --- spatial caret navigation inside a table ---------------------- */
  /* A contentEditable caret engine (verified in Chromium) traverses a
   * table's cells in DOM order for vertical movement: ArrowDown from a
   * body cell lands in the NEXT CELL to the right, exactly like
   * ArrowRight, and ArrowUp in the previous cell. That is not what a user
   * expects inside a grid. We restore the spatial meaning by moving the
   * caret to the adjacent cell ourselves (see onEnterKey); the boundary
   * is claimed only at the cell's edge line (and, for horizontal arrows,
   * its text edge), so movement inside the cell's own text or wrapped
   * lines stays native. These helpers only move the caret -- they never
   * mutate the note. */

  /* True when the collapsed caret sits at the first (atEnd false) or last
   * (atEnd true) text position of `cell`'s content. Used to cross a cell
   * boundary on ArrowLeft/ArrowRight without stealing in-cell movement. */
  function caretAtCellEdge(cell, atEnd) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
    const range = sel.getRangeAt(0);
    if (!cell.contains(range.startContainer)) return false;
    const probe = document.createRange();
    probe.selectNodeContents(cell);
    if (atEnd) probe.setStart(range.startContainer, range.startOffset);
    else probe.setEnd(range.startContainer, range.startOffset);
    return probe.toString().replace(/\u200B/g, "") === "";
  }

  /* The fraction of a line's height within which two caret rects count as
   * the same visual line. */
  const LINE_TOLERANCE = 0.5;

  /* The client rect of the first (atEnd false) or last (atEnd true) text
   * position in `cell`, or null when it has no text. A range collapsed on
   * the cell's own boundary has no line box in Chromium (a zero rect), so
   * the position is taken from an actual TEXT node. */
  function cellEdgeRect(cell, atEnd) {
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT, null);
    let first = null, last = null;
    while (walker.nextNode()) {
      if (!first) first = walker.currentNode;
      last = walker.currentNode;
    }
    const tn = atEnd ? last : first;
    if (!tn) return null;
    const r = document.createRange();
    r.setStart(tn, atEnd ? tn.length : 0);
    r.collapse(true);
    return r.getBoundingClientRect();
  }

  /* True when the collapsed caret is on the first (atEnd false) or last
   * (atEnd true) VISUAL LINE of `cell`'s content. A cell's text can wrap
   * over several lines (a soft break, a long wrapped line) and the engine
   * DOES move between them, so claiming every ArrowDown would skip those
   * lines. When there is no layout (jsdom, an empty cell, a zero-height
   * rect) the caret is treated as being on the edge line -- still correct
   * for a single-line cell, and the safe choice otherwise. */
  function caretOnCellEdgeLine(cell, atEnd) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
    const caretRect = sel.getRangeAt(0).getBoundingClientRect();
    const edgeRect = cellEdgeRect(cell, atEnd);
    if (!caretRect.height || !edgeRect || !edgeRect.height) return true;
    return Math.abs(caretRect.top - edgeRect.top) <
      caretRect.height * LINE_TOLERANCE;
  }

  /* The cell adjacent to `cell` in `dir`, or null at the table's edge or
   * when the neighbouring row is ragged and has no cell in that column. */
  function adjacentCell(cell, dir) {
    const table = cell.closest("table");
    if (!table) return null;
    const row = cell.closest("tr");
    const rowIdx = Array.from(table.rows).indexOf(row);
    const colIdx = cell.cellIndex;
    if (dir === "left") return cell.previousElementSibling || null;
    if (dir === "right") return cell.nextElementSibling || null;
    const neighbour = table.rows[dir === "up" ? rowIdx - 1 : rowIdx + 1];
    return (neighbour && neighbour.cells[colIdx]) || null;
  }

  /* Top-level tags that can hold a text caret (the targets for leaving a
   * table at its edge). A table, list, rule or atomic block is not a
   * target -- the native engine keeps those. */
  const CARET_HOST_TAGS = [
    "P", "H1", "H2", "H3", "H4", "H5", "H6",
    "LI", "BLOCKQUOTE", "DIV", "PRE",
  ];

  /* Move the caret out of the table on `dir`'s side, to the caret-holding
   * top-level block directly beside it. Returns false when there is none
   * (or when the neighbour is an atomic plugin container, where a caret
   * must not land), so the caller can fall through to the browser. */
  function moveCaretOutOfTable(cell, dir) {
    const top = topLevelBlock(cell.closest("table"));
    if (!top) return false;
    const back = (dir === "up" || dir === "left");
    const sibling = back ? top.previousElementSibling : top.nextElementSibling;
    if (!sibling || CARET_HOST_TAGS.indexOf(sibling.tagName) === -1) return false;
    if (sibling.matches(PLUGIN_CONTAINER_SELECTOR)) return false;
    if (sibling.getAttribute(ATOMIC_BLOCK_MARKER) === "1") return false;
    if (sibling.getAttribute("contenteditable") === "false") return false;
    viewerContentEl.focus();
    caretToEdge(sibling, back);
    return true;
  }

  /* --- code & plugin blocks: edit source / change language ---------- */
  /* Rendered plugin blocks keep their original source in a data
   * attribute (.mermaid-container -> dataset.mermaidSource, etc.) so
   * domToMarkdown can round-trip them. "Edit source" turns the rendered
   * block back into a plain editable <pre><code class="language-X"> so
   * the user can fix the text, then re-renders on blur/Esc. The same
   * flow works for ANY code block: a raw <pre><code> is focused in
   * place, and "Language…" re-types the fence's language (shell ->
   * python, mermaid -> python, ...).
   *
   * The type table comes from the shared blocks registry
   * (static/js/blocks.js), so a new renderer is automatically
   * click-to-editable without editing this file. */
  function pluginTypes() {
    return (NB.blocks && NB.blocks.pluginTypes) ? NB.blocks.pluginTypes() : [];
  }

  /* Insert-menu entries for the registry examples. A language with several
   * examples (mermaid) becomes one submenu; single-example languages stay
   * flat. Both shapes carry the exact label so the item click can recover
   * the right source (several mermaid entries share one fence). */
  function exampleItems() {
    const groups = (NB.blocks && NB.blocks.exampleGroups) ? NB.blocks.exampleGroups() : [];
    const item = (ex) => ({
      label: ex.label,
      handler: () => insertExampleBlock(ex.lang, ex.source),
    });
    return groups.map((g) => g.items
      ? { label: g.label, submenu: g.items.map(item) }
      : item(g));
  }

  /* The top-level block holding the caret, or null when the caret is not
   * inside one (empty document, or the caret sits on #viewer-content). */
  function caretTopLevelBlock() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    let node = sel.getRangeAt(0).startContainer;
    while (node && node.parentNode !== viewerContentEl) node = node.parentNode;
    return node && node !== viewerContentEl && viewerContentEl.contains(node) ? node : null;
  }

  function focusBlockStart(el) {
    viewerContentEl.focus();
    const r = document.createRange();
    r.setStart(el, 0);
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }

  /* Insert a rendered plugin example after the block holding the caret
   * and leave the caret in a fresh paragraph below it. The fence goes in
   * first and is handed to its renderer, so the example takes the same
   * path as an opened note (lazy bundle, theme, error box). */
  function insertExampleBlock(lang, source) {
    restoreCaret();
    const pre = document.createElement("pre");
    const code = document.createElement("code");
    code.className = "language-" + lang;
    code.textContent = source;
    pre.appendChild(code);
    const after = document.createElement("p");
    after.appendChild(document.createElement("br"));
    const anchor = caretTopLevelBlock();
    if (anchor) {
      viewerContentEl.insertBefore(pre, anchor.nextSibling);
      viewerContentEl.insertBefore(after, pre.nextSibling);
    } else {
      viewerContentEl.appendChild(pre);
      viewerContentEl.appendChild(after);
    }
    const mod = renderModuleFor(lang);
    const rendered = (mod && mod.renderAll)
      ? Promise.resolve(mod.renderAll(viewerContentEl))
      : Promise.resolve();
    rendered.then(() => {
      markAtomicBlocks();
      onContentChange();
      focusBlockStart(after);
    }).catch(() => {});
  }

  /* Whether the visual designer ("Design diagram…") may be offered. It is
   * a write path, so it is available when auth is off or the signed-in
   * role is admin (matching the admin-only mutating routes). The role is
   * read from auth.js's cached /api/auth response; a stale role falls
   * through to the existing 401/403 -> auth:required flow on apply. */
  function designerAllowed() {
    const a = NB.auth;
    if (!a || typeof a.status !== "function") return false;
    const st = a.status();
    return !!(st && (!st.enabled || st.role === "admin"));
  }

  /* Which plugin module (if any) should re-render a language on commit. */
  function renderModuleFor(lang) {
    const d = NB.blocks && NB.blocks.forLang ? NB.blocks.forLang(lang) : null;
    return d ? NB[d.mod] : null;
  }

  /* Resolve the right-clicked target to an editable block. Returns
   * {el, plugin, raw} where `el` is the DOM element to swap/focus
   * (a rendered plugin container/error, or the <pre> of a raw code
   * block), `plugin` is the registry-derived type entry when rendered,
   * and `raw` is true when the block is already an editable fence. */
  function codeBlockAt(target) {
    if (!target || !target.closest) return null;
    for (const t of pluginTypes()) {
      const el = target.closest(t.sel);
      if (el && viewerContentEl.contains(el)) return { el, plugin: t, raw: false };
    }
    const pre = target.closest("pre");
    if (pre && viewerContentEl.contains(pre) && pre.querySelector("code")) {
      return { el: pre, plugin: null, raw: true };
    }
    return null;
  }

  /* Current source text of a resolved block. */
  function blockSource(hit) {
    if (!hit) return "";
    if (hit.plugin) return hit.plugin.src(hit.el) || "";
    const code = hit.el.querySelector("code");
    return code ? code.textContent : "";
  }

  /* Current fence language of the block ("" when the fence is bare). The
   * authored value lives in LANG_ATTR, captured before highlight.js ran:
   * reading the class here would return highlight.js's auto-detected
   * language for a bare fence and silently write it into the note. */
  function blockLanguage(hit) {
    if (!hit) return "";
    if (hit.plugin) return hit.plugin.lang;
    if (hit.el && hit.el.getAttribute) {
      const stored = hit.el.getAttribute(LANG_ATTR);
      if (stored !== null) return stored;
    }
    const code = hit.el && hit.el.querySelector("code");
    if (!code) return "";
    const m = (code.className || "").match(/(?:^|\s)language-([\w+-]+)/);
    return m ? m[1] : "";
  }

  /* Validate a typed fence language. "" clears it; null means invalid. */
  function normalizeFenceLanguage(raw) {
    const v = String(raw == null ? "" : raw).trim().toLowerCase();
    if (!v) return "";
    return LANG_RE.test(v) ? v : null;
  }

  /* Apply a language to a raw fence: update the stored value, drop the
   * old highlight markup, and re-highlight plain code. Plugin languages
   * are re-rendered by the commit path, so they are not highlighted. */
  function applyFenceLanguage(pre, code, lang) {
    const next = lang || "";
    const prev = pre.getAttribute(LANG_ATTR) || "";
    if (next === prev) return;
    pre.setAttribute(LANG_ATTR, next);
    // highlight.js replaced the text with <span> tokens; resetting the
    // text node removes the stale colouring before a new language runs.
    code.textContent = code.textContent;
    code.className = next ? "language-" + next : "";
    // highlight.js skips an element it has already processed, so the reset
    // above would leave the fence uncoloured until the next full render.
    delete code.dataset.highlighted;
    const mod = renderModuleFor(next);
    if (!mod && next && window.hljs) {
      try { hljs.highlightElement(code); } catch (_) {}
    }
    onContentChange();
  }

  /* Put the caret at the end of the fence source after a chip commit. */
  function focusCodeEnd(pre, code) {
    langChipReturn = true;
    try {
      pre.focus();
      const sel = window.getSelection();
      if (!sel) return;
      const r = document.createRange();
      // The chip is an inline form control after the <code>; a caret at the
      // code's END BOUNDARY is normalized to the gap between the two, so
      // typed text would land in the <pre> and never reach the fence
      // source. Anchor inside the last text node instead.
      const last = code.lastChild;
      if (last && last.nodeType === Node.TEXT_NODE) {
        r.setStart(last, last.nodeValue.length);
      } else {
        r.selectNodeContents(code);
      }
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
    } finally {
      langChipReturn = false;
    }
  }

  /* Move text the browser placed between </code> and the editing chip
   * back into the code element. The chip is an inline control after the
   * code, so a click at the visual end can park the caret in that gap;
   * without this the typed characters sit in the <pre> and turndown's
   * fenced rule (which reads <code>) drops them. */
  function absorbFenceStrayText(pre) {
    const code = pre.querySelector("code");
    if (!code) return;
    const doc = pre.ownerDocument || document;
    Array.from(pre.childNodes).forEach((n) => {
      if (n === code) return;
      if (n.nodeType === Node.ELEMENT_NODE &&
          (n.classList.contains("hybrid-lang-pill") ||
           n.classList.contains("code-copy-btn"))) return;
      if (n.nodeType === Node.TEXT_NODE) {
        code.appendChild(n);
      } else if (n.nodeType === Node.ELEMENT_NODE && n.tagName === "BR") {
        code.appendChild(doc.createTextNode("\n"));
        n.remove();
      }
    });
  }

  /* Swap a rendered plugin container (or any block) for a raw editable
   * <pre><code class="language-X">. Returns the new <pre>. */
  function toRawBlock(hit, lang, src) {
    const pre = document.createElement("pre");
    pre.className = "hybrid-plugin-editing";
    pre.setAttribute(LANG_ATTR, lang || "");
    const code = document.createElement("code");
    code.className = lang ? "language-" + lang : "";
    code.textContent = src;
    pre.appendChild(code);
    hit.el.replaceWith(pre);
    onContentChange();
    return pre;
  }

  function editPluginSource(hit, point) {
    if (!hit) return;
    // Rendered plugin containers become a raw fence first; raw code
    // blocks are focused where they are.
    let pre, code, lang;
    if (hit.plugin) {
      lang = hit.plugin.lang;
      pre = toRawBlock(hit, lang, hit.plugin.src(hit.el) || "");
      code = pre.querySelector("code");
    } else {
      pre = hit.el;
      code = pre.querySelector("code");
      if (!code) return;
      if (!pre.hasAttribute(LANG_ATTR)) {
        pre.setAttribute(LANG_ATTR, blockLanguage(hit));
      }
      lang = pre.getAttribute(LANG_ATTR) || "";
      pre.classList.add("hybrid-plugin-editing");
      onContentChange();
    }
    // A plain fence opened by a click keeps the caret the click placed;
    // a rendered plugin has no source where the click landed, and the
    // context-menu entry has no point at all, so both take the end.
    pre.setAttribute("contenteditable", "true");
    if (hit.plugin || !point) {
      focusCodeEnd(pre, code);
    } else if (!focusCodeAt(pre, code, point)) {
      // The click missed the source text (the header band or the block's
      // padding): the start of the source is the nearest sensible caret.
      pre.focus();
      caretToEdge(code, false);
    }
    addLanguagePill(pre, code);
    wireCommit(pre);
  }

  /* Put the caret at a viewport point inside a fence. Returns false when
   * the point does not resolve to the fence's source text, so the caller
   * can pick a fallback instead of leaving the caret elsewhere. */
  function focusCodeAt(pre, code, point) {
    let range = null;
    if (typeof document.caretRangeFromPoint === "function") {
      range = document.caretRangeFromPoint(point.x, point.y);
    } else if (typeof document.caretPositionFromPoint === "function") {
      const pos = document.caretPositionFromPoint(point.x, point.y);
      if (pos && pos.offsetNode) {
        range = document.createRange();
        range.setStart(pos.offsetNode, pos.offset);
        range.collapse(true);
      }
    }
    if (!range || !code.contains(range.startContainer)) return false;
    pre.focus();
    const sel = window.getSelection();
    if (!sel) return false;
    sel.removeAllRanges();
    sel.addRange(range);
    return true;
  }

  /* The language chip: an editable control on the block's top-left while
   * the fence is being edited. It is a real <input>, not a contenteditable
   * span: nested inside the note's editing host, a span's Ctrl+A selects
   * the WHOLE NOTE, so "select all, retype the language" replaced the
   * document. The input owns its own selection. Enter commits, Esc
   * restores, and committing on blur keeps the existing exit model. */
  function addLanguagePill(pre, code) {
    const chip = document.createElement("input");
    chip.type = "text";
    chip.className = "hybrid-lang-pill";
    chip.setAttribute("spellcheck", "false");
    chip.setAttribute("aria-label", "Fence language");
    chip.value = pre.getAttribute(LANG_ATTR) || "";
    const resize = () => {
      // The chip is border-box with 16px of horizontal padding and a 1px
      // border; add them so the label is not clipped. One extra cell holds
      // the caret.
      chip.style.width = "calc(" + Math.max(2, chip.value.length + 1) + "ch + 18px)";
    };
    resize();
    chip.addEventListener("mousedown", (e) => {
      // Do not let the click reach the <pre> and disturb the code caret.
      e.stopPropagation();
    });
    chip.addEventListener("input", resize);
    chip.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        const next = normalizeFenceLanguage(chip.value);
        if (next === null) {
          chip.value = pre.getAttribute(LANG_ATTR) || "";
          resize();
          if (NB.app && NB.app.notify) {
            NB.app.notify("Language may use letters, digits, +, - and _");
          }
          return;
        }
        applyFenceLanguage(pre, code, next);
        focusCodeEnd(pre, code);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        chip.value = pre.getAttribute(LANG_ATTR) || "";
        resize();
        focusCodeEnd(pre, code);
      }
    });
    pre.appendChild(chip);
  }

  /* Wire the commit-on-blur/Esc behavior for a block being edited.
   * The blur path is the "restore render mode": when focus leaves the
   * block it is committed -- a plugin language re-renders through its
   * module's renderAll, plain code stays a raw fence -- and the
   * editing decorations (contenteditable, pill) are removed.
   *
   * Wired once per <pre>: re-entering the same raw block must not stack
   * duplicate focusout/keydown/paste listeners. */
  const wiredCodeBlocks = new WeakSet();

  function wireCommit(pre) {
    if (wiredCodeBlocks.has(pre)) return;
    wiredCodeBlocks.add(pre);
    const commit = () => {
      if (pre.getAttribute("contenteditable") !== "true") return;
      // Leave edit mode BEFORE touching the chip: removing the focused
      // input fires a synchronous focusout, which re-enters this handler.
      // The attribute is the re-entrancy guard, so it must change first.
      pre.setAttribute("contenteditable", "false");
      absorbFenceStrayText(pre);
      const code = pre.querySelector("code");
      const pill = pre.querySelector(".hybrid-lang-pill");
      if (pill) {
        const next = normalizeFenceLanguage(pill.value);
        if (code && next !== null) applyFenceLanguage(pre, code, next);
        if (pill.parentNode) pill.remove();
      }
      pre.classList.remove("hybrid-plugin-editing");
      const curLang = blockLanguage({ el: pre, plugin: null, raw: true });
      const mod = renderModuleFor(curLang);
      if (mod && mod.renderAll) {
        Promise.resolve(mod.renderAll(viewerContentEl))
          .then(() => { onContentChange(); })
          .catch(() => {});
      } else {
        onContentChange();
      }
    };
    const onFocusOut = (e) => {
      // Handing the caret back from the language chip is not leaving.
      if (langChipReturn) return;
      // Don't commit when focus moves to a child (e.g. the lang-pill).
      if (e.relatedTarget && pre.contains(e.relatedTarget)) return;
      // Copying is not leaving the editor; the fallback textarea steals
      // focus only for the duration of the copy.
      if (copyButtonPress) { copyButtonPress = false; return; }
      commit();
    };
    pre.addEventListener("focusout", onFocusOut);
    // Tab / Escape are handled at the document level (onEnterKey): the
    // editing host is the note root, so the keydown target can be the
    // root rather than this <pre>. Handling them here too would indent
    // twice.
    pre.addEventListener("paste", (e) => {
      if (e.target && e.target.closest && e.target.closest(".hybrid-lang-pill")) return;
      if (!e.clipboardData) return;
      // A fence holds source text. The browser's default paste would
      // insert the HTML flavour (spans, <b>, styles) into the code body.
      e.preventDefault();
      e.stopPropagation();
      const text = e.clipboardData.getData("text/plain");
      if (!text) return;
      if (insertTextIntoFence(pre, text)) onContentChange();
    });
  }

  /* True when the caret/selection captured at menu-open starts inside an
   * inline todo span, so the Inline submenu row reads "Remove todo". */
  function menuCaretInsideTodo() {
    const range = savedRange;
    if (!range) return false;
    const el = textParentEl(range.startContainer);
    return !!(el && el.closest && el.closest(TODO_SPAN_SELECTOR) &&
      viewerContentEl && viewerContentEl.contains(el));
  }

  function buildItems(e) {
    // The Spelling block is first: a right-click on a marked word is aimed
    // at the correction (docs/ui/spellcheck.md §2.1). The descriptors come
    // from NB.spellcheck; the write is fixWord.
    const hit = spellingHit(e);
    const spelling = (hit && NB.spellcheck)
      ? NB.spellcheck.menuItems(hit, {
          pick: (word) => fixWord(hit, word),
          done: restoreCaretPlusFocus,
        })
      : [];
    // The review entry is always reachable while the app owns spelling and
    // the dictionary is ready: right-clicking a correct word, a cell or a
    // code block still opens the note-wide review.
    const canReview = !!(NB.spellingReview && NB.spellcheck &&
      NB.spellcheck.state() === "ready" && appOwnsSpellcheck());
    const items = [
      ...spelling,
      ...(canReview ? [
        { label: "Review spelling…",
          handler: () => NB.spellingReview.open({ onClose: restoreCaretPlusFocus }) },
        { separator: true },
      ] : []),
      // Clipboard (top-level)
      { label: "Copy", handler: () => doCopy() },
      { label: "Paste", handler: () => doPaste() },
      { label: "Paste without formatting", handler: () => doPastePlain() },
      { separator: true },
      // Inline formatting submenu. The Todo row removes the marker when
      // the saved caret/selection starts inside one.
      { label: "Inline", submenu: [
        { label: "Bold", handler: () => execCommand("bold") },
        { label: "Italic", handler: () => execCommand("italic") },
        { label: "Strikethrough", handler: () => execCommand("strikeThrough") },
        { label: "Inline code", handler: () => execCommand("code") },
        { label: menuCaretInsideTodo() ? "Remove todo" : "Todo",
          handler: () => { restoreCaret(); toggleTodoInline(); } },
        { label: "Clear formatting", handler: () => clearFormatting() },
      ] },
      // Heading submenu
      { label: "Heading", submenu: [
        { label: "Heading 1", handler: () => wrapBlock("h1") },
        { label: "Heading 2", handler: () => wrapBlock("h2") },
        { label: "Heading 3", handler: () => wrapBlock("h3") },
        { label: "Heading 4", handler: () => wrapBlock("h4") },
        { label: "Heading 5", handler: () => wrapBlock("h5") },
        { label: "Heading 6", handler: () => wrapBlock("h6") },
      ] },
    ];

    // List & quote submenu
    const listSub = [
      { label: "Bulleted list", handler: () => toggleList("ul") },
      { label: "Numbered list", handler: () => toggleList("ol") },
      { label: "Task list", handler: () => toggleTask() },
      { label: "Quote", handler: () => toggleQuote() },
    ];
    // Move up/down among siblings: the keyboard path for the list
    // drag overlay (list-edit.js). Added only when the caret is in a
    // list; the entries are the same commands Alt+Up/Down run.
    const ctx = caretListItem();
    if (ctx && ctx.li) {
      listSub.push({ separator: true });
      listSub.push({ label: "Move item up", handler: () => moveItemBySelection("up"), kbd: "Alt+Up" });
      listSub.push({ label: "Move item down", handler: () => moveItemBySelection("down"), kbd: "Alt+Down" });
    }
    items.push({ label: "List", submenu: listSub });

    // Edit list -- one container at a time. The hit is the clicked item, or
    // the caret's item when the press landed between rows (a Shift+F10 menu
    // reports no coordinates). No container, or no write permission, means
    // no entry.
    const hitLi = (e && e.target && e.target.closest
      ? e.target.closest("li") : null) || (ctx && ctx.li);
    if (hitLi && viewerContentEl.contains(hitLi) && listContainer(hitLi) &&
        !(hitLi.closest && hitLi.closest("[" + RAW_HTML_ATTR + "]")) &&
        (!NB.auth || !NB.auth.canWrite || NB.auth.canWrite())) {
      items.push({ label: "Edit list…",
        handler: () => NB.listEditor && NB.listEditor.open(hitLi) });
    }

    // Edit table -- only shown when the click is inside a table. The
    // modal owns the structural operations (row/column move, insert,
    // delete, alignment, sort, transpose); hybrid edits cell text only.
    const table = e && e.target && e.target.closest ? e.target.closest("table") : null;
    if (table && viewerContentEl.contains(table)) {
      items.push({ label: "Edit table…",
        handler: () => NB.tableEditor && NB.tableEditor.open(table) });
    }

    // Edit layout -- whole note, top-level blocks only. Disabled with the
    // entry reason when the note cannot be reordered safely.
    if (viewerContentEl.contains(e && e.target) &&
        (!NB.auth || !NB.auth.canWrite || NB.auth.canWrite())) {
      const reason = (NB.layoutEditor && NB.layoutEditor.entryReason)
        ? NB.layoutEditor.entryReason() : "";
      items.push({
        label: "Edit layout…",
        disabled: !!reason,
        title: reason || undefined,
        handler: () => NB.layoutEditor && NB.layoutEditor.open({ from: "menu" }),
      });
    }

    // Code & plugin blocks (mermaid / wavedrom / katex / graphviz / any
    // fenced code): edit the raw source. The fence language is edited
    // via a pill rendered on the block while editing, not from the menu.
    const blockHit = codeBlockAt(e && e.target);
    if (blockHit) {
      items.push({ separator: true });
      // "Design diagram…" first (the visual editor is the friendly
      // default), then the existing source editor. Shown only when the
      // plugin opts into a designer (plugin.design) AND that module is
      // actually loaded AND the role allows writes. A render-only type
      // (the library reports capability:"render") stays visible but
      // disabled, with the reason on title/aria-disabled.
      const designMod = blockHit.plugin && blockHit.plugin.design
        ? NB[blockHit.plugin.design] : null;
      if (designMod && designerAllowed()) {
        const cap = (typeof designMod.capabilityFor === "function")
          ? designMod.capabilityFor(blockHit.plugin.src(blockHit.el) || "")
          : null;
        const designLabel = designMod.menuLabel || "Design diagram…";
        if (cap === "render") {
          items.push({ label: designLabel, disabled: true,
            title: designMod.disabledTitle ||
              "No visual editor for this diagram type — use Edit source" });
        } else {
          items.push({ label: designLabel, handler: () => designMod.open(blockHit) });
        }
      }
      if (blockHit.plugin) {
        items.push({ label: "Edit " + blockHit.plugin.name + " source",
          handler: () => editPluginSource(blockHit) });
      } else {
        items.push({ label: "Edit code block", handler: () => editPluginSource(blockHit) });
      }
    }

    // Insert submenu. Examples sit between the raw code block and the
    // table; a multi-example language (mermaid) is one submenu.
    const insertSub = [
      { label: "Link…", handler: () => {
        // Restore the caret captured at menu-open, then run the guarded
        // hybrid link flow (same refuse/create/update behavior as Mod+K).
        restoreCaret();
        linkAction();
      } },
      { label: "Image…", handler: () => {
        const url = prompt("Image URL:", "https://");
        if (url) execCommand("insertImage", url);
      } },
      { label: "Code block", handler: () => {
        const pre = document.createElement("pre");
        const code = document.createElement("code");
        const sel = window.getSelection();
        const text = sel && sel.rangeCount ? sel.toString() : "code";
        code.textContent = text;
        pre.appendChild(code);
        beginCreationUndoStep();
        try { document.execCommand("insertHTML", false, pre.outerHTML); }
        catch (_) {}
        onContentChange({ snapshotNow: true });
      } },
    ];
    const examples = exampleItems();
    if (examples.length) insertSub.push({ separator: true }, ...examples, { separator: true });
    insertSub.push(
      { label: "Table", handler: () => {
        const html = '<table><thead><tr><th>Column 1</th><th>Column 2</th></tr></thead>' +
          '<tbody><tr><td>cell</td><td>cell</td></tr></tbody></table>';
        try { document.execCommand("insertHTML", false, html); }
        catch (_) {}
        onContentChange();
      } },
      { label: "Horizontal rule", handler: () => {
        const hr = document.createElement("hr");
        try { document.execCommand("insertHTML", false, hr.outerHTML); }
        catch (_) {}
        onContentChange();
      } },
    );
    items.push({ label: "Insert", submenu: insertSub });

    items.push({ separator: true });

    // History
    items.push({ label: "History", submenu: [
      { label: "Undo", handler: () => undo() },
      { label: "Redo", handler: () => redo() },
    ] });

    // Save (top-level). The hint equals the real save binding.
    items.push({ label: "Save", handler: () => onSave(), kbd: saveChordHint() });
    return items;
  }

  /* The pretty-printed save chord, or null when the action has no binding
   * (then no hint is shown). */
  function saveChordHint() {
    if (!NB.shortcuts || !NB.shortcuts.getBinding || !NB.shortcuts.format) return null;
    const chord = NB.shortcuts.getBinding("save");
    return chord ? NB.shortcuts.format(chord) : null;
  }

  /* --- spellcheck routing and the write path -----------------------
   * Contract: docs/architecture/spellcheck.md §3.1 and §5. The app owns
   * en_US spelling on desktop hybrid when the switch is on, the highlight
   * API exists and the dictionary load has not failed; everywhere else the
   * browser's own checker and menu keep the surface. */

  function hasHighlightApi() {
    return !!(window.CSS && CSS.highlights &&
      typeof window.Highlight === "function");
  }

  function appOwnsSpellcheck() {
    if (!active || isPhoneMode()) return false;
    if (!NB.spellcheck || !hasHighlightApi()) return false;
    if (NB.spellcheck.state() === "failed") return false;
    return !(NB.app && NB.app.getSpellcheck) || NB.app.getSpellcheck();
  }

  /* Apply the `spellcheck` attribute for the current state. Off still sets
   * "false": the app owns the surface, so off cannot leave the browser's
   * checker marking the same page. A failed load or a missing highlight API
   * removes it and the browser's checker takes over. The phone keeps the
   * browser's spellcheck and the attribute is never touched there. */
  function syncSpellcheckAttr() {
    if (!viewerContentEl || isPhoneMode()) return;
    if (!active || !NB.spellcheck || !hasHighlightApi() ||
        NB.spellcheck.state() === "failed") {
      viewerContentEl.removeAttribute("spellcheck");
      return;
    }
    viewerContentEl.setAttribute("spellcheck", "false");
  }

  /* The word under the pointer, or at the caret for a keyboard-triggered
   * contextmenu (Shift+F10 / the Menu key report 0,0). */
  function spellingHit(e) {
    if (!active || !NB.spellcheck) return null;
    if (e && (e.clientX || e.clientY)) {
      return NB.spellcheck.wordAtPoint(e.clientX, e.clientY);
    }
    return NB.spellcheck.wordAtCaret();
  }

  /* `cb.done()` for the Spelling actions: the menu button held focus while
   * the handler ran, so hand both the caret and focus back to the page. */
  function restoreCaretPlusFocus() {
    restoreCaret();
    viewerContentEl.focus();
  }

  /* Replace one word, in the order §5 fixes: revalidate, commit the pre-fix
   * DOM as its own undo step, write, focus, mark dirty with an immediate
   * snapshot, repaint. Any other order folds the fix into the typing before
   * it or writes to a DOM that no longer holds the word. */
  function fixWord(hit, replacement) {
    if (!hit || hit.replaceable === false) return;
    if (!active || !hit.node || typeof hit.node.data !== "string") return;
    if (!hit.node.isConnected || !viewerContentEl.contains(hit.node)) return;
    if (hit.node.data.slice(hit.start, hit.end) !== hit.word) return;
    if (historyTimer) {
      clearTimeout(historyTimer);
      historyTimer = null;
      pushSnapshot();
    }
    const range = document.createRange();
    range.setStart(hit.node, hit.start);
    range.setEnd(hit.node, hit.end);
    range.deleteContents();
    const text = document.createTextNode(replacement);
    range.insertNode(text);
    // The menu closed before this handler ran, so restoreCaret() would put
    // the caret back at the pre-menu position; place it after the fix.
    const after = document.createRange();
    after.setStartAfter(text);
    after.collapse(true);
    const sel = window.getSelection();
    if (sel) {
      sel.removeAllRanges();
      sel.addRange(after);
    }
    viewerContentEl.focus();
    onContentChange({ snapshotNow: true });
    if (NB.spellcheck) NB.spellcheck.refresh({ immediate: true });
  }

  /* The review window's batch write (docs/architecture/spelling-review.md
   * §3.5): one fresh hit scan per call, replace every matched occurrence of
   * each key, record exactly one note undo step, repaint. An Apply with no
   * live hit writes nothing and adds no undo step. */
  function applySpellingFixes(fixes) {
    if (!active || !viewerContentEl) return 0;
    if (!NB.spellcheck || NB.spellcheck.state() !== "ready") return 0;
    if (!NB.spellcheck.enabled || !NB.spellcheck.enabled()) return 0;
    if (!Array.isArray(fixes) || !fixes.length) return 0;
    const replacements = new Map();
    for (const fix of fixes) {
      if (!fix || typeof fix.key !== "string" ||
          typeof fix.replacement !== "string") continue;
      if (replacements.has(fix.key)) continue;
      replacements.set(fix.key, fix.replacement);
    }
    const keys = Array.from(replacements.keys());
    const hits = keys.length ? NB.spellcheck.hitsFor(keys) : [];
    const kept = [];
    for (const hit of hits) {
      if (!hit || !hit.node || typeof hit.node.data !== "string") continue;
      if (!hit.node.isConnected || !viewerContentEl.contains(hit.node)) continue;
      if (hit.node.data.slice(hit.start, hit.end) !== hit.word) continue;
      if (!replacements.has(hit.key)) continue;
      kept.push(hit);
    }
    if (!kept.length) return 0;
    if (historyTimer) {
      clearTimeout(historyTimer);
      historyTimer = null;
      pushSnapshot();
    }
    // Group by text node, descending by start within a node, and replace the
    // nodes in reverse document order so earlier offsets stay valid.
    const byNode = new Map();
    for (const hit of kept) {
      let list = byNode.get(hit.node);
      if (!list) {
        list = [];
        byNode.set(hit.node, list);
      }
      list.push(hit);
    }
    const nodes = Array.from(byNode.keys()).reverse();
    for (const node of nodes) {
      const list = byNode.get(node);
      list.sort((a, b) => b.start - a.start);
      for (const hit of list) {
        const range = document.createRange();
        range.setStart(node, hit.start);
        range.setEnd(node, hit.end);
        range.deleteContents();
        range.insertNode(document.createTextNode(replacements.get(hit.key)));
      }
    }
    onContentChange({ snapshotNow: true });
    if (NB.spellcheck) NB.spellcheck.refresh({ immediate: true });
    return kept.length;
  }

  /* True only for a pointer right-click landing on a plain-text run while
   * the browser owns spelling: its menu (with its own suggestions) should
   * show there, not the app's. Structural content keeps the app menu, and a
   * missing caret API (jsdom) reports structural, so the menu still works. */
  function isPlainTextTarget(e) {
    if (e.clientX === 0 && e.clientY === 0) return false;
    let node = null;
    if (document.caretRangeFromPoint) {
      const r = document.caretRangeFromPoint(e.clientX, e.clientY);
      if (r) node = r.startContainer;
    } else if (document.caretPositionFromPoint) {
      const p = document.caretPositionFromPoint(e.clientX, e.clientY);
      if (p) node = p.offsetNode;
    }
    if (!node || node.nodeType !== 3) return false;
    if (!viewerContentEl || !viewerContentEl.contains(node)) return false;
    const parent = node.parentElement;
    if (parent && parent.closest(NATIVE_MENU_BLOCKED_SELECTOR)) return false;
    return true;
  }

  function openMenu(e) {
    if (!active) return;
    e.preventDefault();
    // Capture the caret position at the right-click point so paste
    // actions can restore it after the menu steals focus.
    const sel = window.getSelection();
    savedRange = (sel && sel.rangeCount) ? sel.getRangeAt(0).cloneRange() : null;
    // Anchor the menu. A pointer right-click carries coordinates; a
    // keyboard-triggered contextmenu (Shift+F10 / the Menu key on a focused
    // block, enabled by the block's tabindex) reports 0,0, so anchor to the
    // focused block instead of the viewport corner.
    let anchorX = e.clientX;
    let anchorY = e.clientY;
    if (!anchorX && !anchorY && e.target && e.target.closest) {
      const block = PLUGIN_CONTAINER_SELECTOR
        ? e.target.closest(PLUGIN_CONTAINER_SELECTOR) : null;
      if (block) {
        const r = block.getBoundingClientRect();
        anchorX = r.left + 8;
        anchorY = r.top + 8;
      }
    }
    // The label names this surface on the shared singleton; the tree, tab
    // and bookmark menus pass none and keep their current markup.
    NB.menu.open({
      owner: "hybrid", x: anchorX, y: anchorY, scope: viewerContentEl,
      items: buildItems(e), focusFirst: true, label: "Note actions",
    });
  }

  // Wire the contextmenu event on #viewer-content. Only fires when
  // hybrid mode is active (openMenu guards on `active`).
  if (viewerContentEl) {
    viewerContentEl.addEventListener("contextmenu", (e) => {
      if (!active) return;
      if (appOwnsSpellcheck()) {
        // A pointer Shift+right-click keeps the browser's menu as an escape
        // hatch. Shift is also true for Shift+F10 / the Menu key, which
        // report 0,0 and must keep the app menu.
        if (e.button === 2 && e.shiftKey && (e.clientX || e.clientY)) return;
        openMenu(e);
        return;
      }
      // The browser owns spelling here: a prose right-click keeps its menu,
      // structural content keeps the app menu (its edit affordances).
      if (isPlainTextTarget(e)) {
        NB.menu.close();
        return;
      }
      openMenu(e);
    });
    // Selection highlight for a horizontal rule, in BOTH preview and hybrid
    // mode (selection and copy are the browser's own in both; the class only
    // makes a selected rule visible). Wired once at module load; the handler
    // is a no-op outside the editor.
    document.addEventListener("selectionchange", onSelectionChange);
    // Focus leaving the editor leaves no caret, and no selectionchange
    // follows a click on the outline or a side panel. Without this the
    // level badge would stay painted with neither pointer nor caret on it.
    viewerContentEl.addEventListener("focusout", clearLevelBadge);
  }

  /* The dictionary load settles asynchronously, and the switch can change
   * while the editor is open (locally or from another device). Both land
   * here: the attribute follows the state, and the paint follows at once. */
  NB.evt.on("spellcheck:state", () => {
    syncSpellcheckAttr();
    if (active && NB.spellcheck) NB.spellcheck.refresh({ immediate: true });
  });
  NB.evt.on("config:changed", () => {
    if (!active) return;
    syncSpellcheckAttr();
    if (NB.spellcheck) NB.spellcheck.refresh({ immediate: true });
  });

  /* Safety net: if a source edit mode is active while hybrid is active
   * (the viewer tears hybrid down first, so this should not fire), exit
   * hybrid. Two editable surfaces on the same node would fight over the
   * DOM. Hybrid's own typing emits viewer:dirty-changed while the mode is
   * "hybrid", so this guard never exits a live WYSIWYG session. */
  NB.evt.on("viewer:dirty-changed", () => {
    if (!active) return;
    const mode = (NB.viewer && NB.viewer.getEditMode)
      ? NB.viewer.getEditMode() : null;
    if (mode === "source-vim" || mode === "source-plain") exit(false);
  });

  /* A move/rename re-keys the live hybrid session so doSave() writes to
   * the note's new path and external-change matching still hits it. */
  NB.evt.on("file:moved", ({ from, to }) => {
    if (!activePath || !from || !to || from === to) return;
    if (activePath === from) activePath = to;
    else if (activePath.startsWith(from + "/")) {
      activePath = to + activePath.slice(from.length);
    }
  });

  /* --- external change handling ---------------------------------- */
  /* If the file changes on disk while hybrid-editing, re-render. The
   * viewer's file:external-change handler will also fire; we intercept
   * here to stay in hybrid mode with the fresh content. A dirty session
   * gets the same explicit choice the source editor offers: discard and
   * reload, or keep the buffer (and mark the tab as a conflict). Exiting
   * silently here was a data-loss path -- the viewer's handler returns
   * early while hybrid is active, so no prompt was ever shown. */
  NB.evt.on("file:external-change", ({ path, data }) => {
    void handleExternalChange(path, data);
  });

  /* An external change while an exit flow holds the dialog or a discard is
   * in flight is deferred: no native prompt over the dialog and no re-render
   * that would move the bytes under it. endExitFlow() replays it when the
   * session stays active. */
  async function handleExternalChange(path, data) {
    if (!active || path !== activePath) return;
    if (exitFlow || autosaveSuspended) {
      pendingExternalChange = { path: path, data: data || null };
      return;
    }
    let fresh = data;
    if (!fresh) {
      try { fresh = await NB.api.getFile(path); } catch (_) { return; }
    }
    if (!fresh || fresh.content == null) return;
    if (!active || path !== activePath) return;
    if (exitFlow || autosaveSuspended) {
      pendingExternalChange = { path: path, data: fresh };
      return;
    }
    // An identical re-read is our own save's echo: the watcher poll can
    // beat its self-save window, and a native observer can fire while the
    // POST is still resolving. Compare BEFORE prompting -- a conflict
    // prompt for the user's own bytes can talk them into discarding the
    // edits they just made. Re-rendering would also reset the caret and
    // scroll for bytes that did not change.
    if (fresh.content === diskBaselineBytes()) return;
    if (writeInFlight && writeInFlight.path === path &&
        fresh.content === writeInFlight.content) return;
    if (dirty) {
      const ok = confirm('"' + path + '" changed on disk.\n\n' +
        'Discard your unsaved edits and reload from disk?\n' +
        '(Cancel keeps your edits and marks the tab as a conflict.)');
      if (!ok) {
        NB.evt.emit("viewer:conflict", { path, conflict: true });
        return;
      }
    }
    renderMarkdown(fresh.content);
    // Rebase the no-op baseline on the externally written bytes. Without
    // this the next clean save compares against the stale pre-change
    // baseline, sees a difference, and rewrites the file -- canonicalizing
    // an external edit the user never made.
    rebaseSession(fresh.content);
    // The viewer's cache must hold these bytes too, or the next exit
    // re-renders the pre-change source over the reloaded DOM.
    if (NB.viewer && NB.viewer.noteSaved) NB.viewer.noteSaved(path, fresh.content);
    resetDirty();
    NB.evt.emit("viewer:conflict", { path, conflict: false });
  }

  /* Re-render the live session from bytes written by an approved AI
   * patch. The viewer calls this instead of its view-mode refresh so the
   * contenteditable surface and the edit bar stay up. The patch is the
   * user's own decision, so it replaces the buffer (and its baselines)
   * without the external-change conflict flow. */
  function refreshFromContent(path, content) {
    if (!active || path !== activePath || content == null) return false;
    // Identical bytes: the patch changed nothing this session renders.
    // Leaving dirty alone keeps pending edits pending.
    if (content === sessionSource) return true;
    renderMarkdown(content);
    rebaseSession(content);
    resetDirty();
    // The patch replaced every text node, so the old ranges are detached.
    if (NB.spellcheck) NB.spellcheck.refresh({ immediate: true });
    return true;
  }

  NB.hybrid = {
    enter,
    exit,
    toggle,
    requestExit,
    exitForModeChange,
    revert,
    hasUnsaved,
    refreshActionLabels,
    save,
    isActive,
    isDirty,
    isCaretInList: () => { const c = caretListItem(); return !!(c && c.li); },
    // True while the note is receiving text the keyboard did not type (an
    // iOS dictation stream or an IME composition). Read-only: the list
    // overlay uses it to stay off the DOM while a dictation stream runs.
    isNonKeyboardInput,
    refreshFromContent,
    domToMarkdown,
    flattenTheads,
    markRawBlockProvenance,
    toggleTodo: toggleTodoInline,
    // Saved equals viewed (I10): the check the save path runs. Exposed so
    // a test can read a signature or force a mismatch; the save path calls
    // through this object, never a module-local binding.
    renderCheck,
    commitForTabSwitch,
    recoverDraft,
    // The hybrid keyboard chord table (action -> display chord -> e.code).
    // Exposed read-only so the Settings reference rows and the tests can
    // assert the dispatcher and the displayed labels cannot drift.
    shortcuts: HYBRID_SHORTCUTS,
    // Table reordering: shared by the drag overlay (table-edit.js) and
    // the keyboard/context-menu paths.
    moveRow,
    moveCol,
    moveRowBySelection,
    moveColBySelection,
    cycleColAlign,
    insertColAfterTable,
    insertRow,
    insertCol,
    deleteRow,
    deleteCol,
    tableHasSpans,
    getTableFromSelection,
    getRowFromSelection,
    getCellFromSelection,
    // List reordering: shared by the drag overlay (list-edit.js) and the
    // keyboard/context-menu paths. resolveListItemMove is the dry-run the
    // overlay draws the drop line from; moveListItem commits.
    moveListItem,
    resolveListItemMove,
    moveItemBySelection,
    listContainer,
    listItems,
    listItemDepth,
    addMeasureLineBox,
    stripMeasureLineBox,
    taskCheckboxOf,
    focusListItem,
    focusBlockStart,
    layoutBaseline,
    layoutBaselineState,
    layoutPreflight,
    rebaseRootAux,
    clearSelection,
    onContentChange,
    flushPendingSnapshot,
    applySpellingFixes,
    // Used by mermaid-designer.js: resolve a plugin block and fall back
    // to the inline source editor when the visual editor can't open.
    codeBlockAt,
    editPluginSource,
  };
})();
