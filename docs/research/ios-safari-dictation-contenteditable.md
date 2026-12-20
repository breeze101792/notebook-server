# iOS Safari voice dictation in `contenteditable`: event behavior and differences from keyboard typing

**Read:** 2026-12-20. **Project target:** iOS/iPadOS 27.2.1 / Safari 27.x (`docs/research/ios-standalone-vs-safari.md:4,40`), and the hybrid editor is a `contenteditable` surface (`static/js/hybrid.js:8665,8754-8755`). WebKit source cited below is `main` as fetched on 2026-12-20.

## Question

What is established about iOS Safari system voice dictation in a `contenteditable` element:

1. Event order and kinds (`beforeinput`, `input`, `textInput`, `composition*`).
2. Whether composition events fire.
3. `inputType` and `data` values, including whether `inputType` can be `undefined`/`null`.
4. Whether dictation emits multiple `insertText` events or word-by-word duplicate events.
5. What editor behavior during the stream is unsafe (re-render, DOM rewrite, selection/caret changes).
6. Whether dictation can be distinguished from keyboard typing (e.g. by keydown presence).
7. Status and meaning of WebKit bug 261764.

## Finding

- **Composition events do not fire for iOS/iPadOS dictation in current WebKit.** Only `beforeinput` and `input` are seen by the page (plus WebKit's legacy `textInput` dispatch path in source). This is [WebKit bug 261764](https://bugs.webkit.org/show_bug.cgi?id=261764), reported 2023-09-19 against iOS 15.7.2, 16.6.1, and 17.0; status is still **NEW**, last modified 2023-09-20. (`[observed]` in bug report.)
- **WebKit tried to make dictation emit composition events in June 2026 and reverted it in August 2026.** Commit [`316049@main`](https://commits.webkit.org/316049@main) (2026-06-29) changed `replaceDictatedText` to use `Editor::setComposition` so frameworks would see `compositionstart`/`compositionupdate`/`compositionend` instead of plain `insertText`. It was reverted by [`318442@main`](https://commits.webkit.org/318442@main) (2026-08-03, [bug 320764](https://bugs.webkit.org/show_bug.cgi?id=320764), "REGRESSION(316049@main): iPhone Mirroring Mail erroneously marks autocorrected text") and cherry-picked to `safari-7625-branch` ([bug 320764 comment 3](https://bugs.webkit.org/show_bug.cgi?id=320764#c3)). `safari-7625` corresponds to WebKit 625.x / Safari 27.x ([`WebKit-7625.2.8`](https://github.com/WebKit/WebKit/commit/7dc13736dc3c83fcb8bb837c0c681eaa3da8b16c), [MDN BCD Safari 27.2 = engine 625.2.8](https://github.com/mdn/browser-compat-data/blob/main/browsers/safari.json)). Current `main` still has the pre-316049 `replaceDictatedText` implementation. (`[observed]` in commits/source; version mapping is `[inferred]` from branch/version metadata.)
- **Dictation reaches WebKit through non-keyboard text insertion paths.** UIKit calls `insertText:`, `insertText:alternatives:style:`, or `replaceDictatedText:withText:` on `WKContentView`; these call WebKit editing code directly. (`[observed]` in WebKit source.)
- **The streaming revisions go through `TypingCommand::insertText`, producing `beforeinput` and `input` with `inputType: "insertText"`.** Each `replaceDictatedText(oldText, newText)` locates `oldText` before the caret, sets the selection to that range, and calls `Editor::insertText(newText, 0)`. (`[observed]` in WebKit source; resulting `inputType` mapping `[observed]` in `EditCommand.cpp`.)
- **The dictation-alternatives path (`insertText:alternatives:style:` with alternatives) uses `DictationCommand`, which reports `inputType: ""` (empty string) and `data: null`.** `EditAction::Dictation` falls through `inputTypeNameForEditingAction`'s `default: return ""`; `CompositeEditCommand::inputEventData()` returns an empty string. An on-device iPadOS 26.7.2 log confirms `beforeinput "" null` / `input "" null` events during Scribble, which a CKEditor maintainer identifies as WebKit's dictation code path. (`[observed]` in source and [CKEditor issue 20266](https://github.com/ckeditor/ckeditor5/issues/20266).)
- **I found no primary evidence that `inputType` is `undefined` or `null`.** `inputType` is a `DOMString` in the Input Events spec ([MDN `InputEvent.inputType`](https://developer.mozilla.org/en-US/docs/Web/API/InputEvent/inputType), [Input Events Level 2](https://www.w3.org/TR/input-events/)). The established anomalous value is the **empty string `""`** for `EditAction::Dictation`; `data` is the field that is `null` in that path. Claims of `inputType: undefined/null` appear on [contenteditable.realerror.com](https://contenteditable.realerror.com/scenarios/scenario-ios-safari-contenteditable-do-not-force-rerender-or-change-selection-during-input), which supplies no version, trace, or WebKit citation; I did not treat it as evidence. (`[observed]` no primary source found; `[inferred]` the site's claim likely conflates empty `inputType` with null/undefined.)
- **Dictation is multi-event, not one event per utterance.** `replaceDictatedText` is invoked once per revised hypothesis; every call can produce a `beforeinput`/`input` pair. Third-party on-device traces additionally report event duplication and a stop-of-dictation shrink-then-word-by-word-rebuild pattern. (`[observed]` in source; third-party observations cited under Evidence.)
- **No web API distinguishes dictation from keyboard typing.** `inputType` is `insertText` for ordinary typing and for dictation revisions; composition events are absent for both in Safari on iOS; keydown/keyup are absent for dictation in WebKit's dictation paths, but key-event absence also occurs for other input paths. Apple's `UITextInputContext.isDictationInputExpected` is a UIKit API (iOS 16.4+), not exposed to web content, and it reports whether someone is *likely* to use dictation, not whether a given event is dictation. (`[observed]` in Apple docs and WebKit source; `[inferred]` that keydown absence is an indicator, not a reliable classifier.)
- **Several concrete mechanisms make DOM rewrites or selection changes during the stream unsafe.** `replaceDictatedText` returns without inserting if selection is `None`; if selection is a non-collapsed range it runs `deleteSelectionWithSmartDelete(false)` and returns; otherwise it searches for `oldText` before the caret. If editor code has moved the caret, left a range selected, or rewritten the text nodes, the next dictation update can be dropped or delete the wrong content. WebKit's own 316049 commit message says DOM mutations underneath draft.js put it in a bad state and broke Backspace on x.com, and says the change was meant to let frameworks defer DOM reconciliation during dictation. (`[observed]` in source/commit; general "must avoid" rule is `[inferred]`.)

## Evidence

### 1. WebKit bug 261764 (primary)

[WebKit bug 261764 — "iOS/iPadOS dictation doesn't trigger composition events"](https://bugs.webkit.org/show_bug.cgi?id=261764)

- Reporter observed on iOS/iPadOS 15.7.2, 16.6.1, 17.0: speaking "Hello" into the MDN `compositionstart` demo logs **nothing** — no `compositionstart`, `compositionupdate`, or `compositionend`.
- Reporter says iOS/iPadOS "only see[s] `beforeinput` and `input`".
- Same test on macOS Safari 16.6, Chrome 116, and Firefox 117 produced `compositionstart` → multiple `compositionupdate` → `compositionend`.
- Bug fields: Status **NEW**, Resolution none, Priority P2, Version Safari 17, Modified 2023-09-20. No fix attached.

### 2. WebKit source: how dictation enters the editing engine

All fetched 2026-12-20 from `WebKit/WebKit` `main`.

**UI process entry points** — [`WKContentViewInteraction.mm`](https://raw.githubusercontent.com/WebKit/WebKit/main/Source/WebKit/UIProcess/ios/WKContentViewInteraction.mm):

- `replaceDictatedText:withText:` calls `WebPageProxy::replaceDictatedText` (lines 5453-5460).
- `willInsertFinalDictationResult` / `didInsertFinalDictationResult` bracket the final result (lines 5443-5451).
- `insertText:` calls `insertTextAsync` (lines 6450-6482).
- `insertText:alternatives:style:` calls `insertDictatedTextAsync` when alternatives exist, otherwise falls back to `insertText:` (lines 6492-6513).
- `_shouldSimulateKeyboardInputOnTextInsertion` returns whether PencilKit Scribble is handling writing (lines 6440-6447). This gates synthetic key events, not dictation.

**Web process text insertion** — [`WebPageCocoa.mm`](https://raw.githubusercontent.com/WebKit/WebKit/main/Source/WebKit/WebProcess/WebPage/Cocoa/WebPageCocoa.mm):

- `insertTextAsync` (lines 2447-2519): dispatches a synthetic `keydown` only if `options.shouldSimulateKeyboardInput` (lines 2473-2474), then calls `editor->insertText(text, nullptr, replacesText ? TextEventInputAutocompletion : TextEventInputKeyboard)` (line 2483), then synthetic `keyup`/`change` only under the same flag (lines 2515-2518).
- `insertDictatedTextAsync` (lines 469-497): same gated synthetic `keydown`/`keyup`/`change` (lines 485-495), then calls `editor->insertDictatedText(...)` (line 491).

**Dictation replacement** — [`WebPageIOS.mm`](https://raw.githubusercontent.com/WebKit/WebKit/main/Source/WebKit/WebProcess/WebPage/ios/WebPageIOS.mm):

- `replaceDictatedText` (lines 1975-1997):
  - returns if selection is `None` (lines 1981-1982);
  - if selection is a range, calls `deleteSelectionWithSmartDelete(false)` and returns (lines 1984-1987);
  - finds `oldText` before the caret via `findDictatedTextRangeBeforeCursor(*frame, oldText)` (line 1989), returning if not found;
  - sets the selection to that range inside `IgnoreSelectionChangeForScope` (lines 1993-1995), then calls `editor->insertText(newText, 0)` (line 1996).
- `willInsertFinalDictationResult` creates an `IgnoreSelectionChangeForScope` for the final result (lines 1999-2009); `didInsertFinalDictationResult` releases it (lines 2016-2020).

**Editor dispatch and input types** — [`Editor.cpp`](https://raw.githubusercontent.com/WebKit/WebKit/main/Source/WebCore/editing/Editor.cpp), [`TypingCommand.cpp`](https://raw.githubusercontent.com/WebKit/WebKit/main/Source/WebCore/editing/TypingCommand.cpp), [`EditCommand.cpp`](https://raw.githubusercontent.com/WebKit/WebKit/main/Source/WebCore/editing/EditCommand.cpp):

- `Editor::insertText` calls `EventHandler::handleTextInputEvent` (Editor.cpp 1444-1446), which dispatches a legacy TextEvent of type `textInput` (`EventHandler.cpp` 5189-5211; [`TextEvent.cpp`](https://raw.githubusercontent.com/WebKit/WebKit/main/Source/WebCore/dom/TextEvent.cpp) 78, 88, 99-100). Its default handler runs `Editor::handleTextEvent` (EventHandler.cpp 5284-5288).
- `Editor::insertTextWithoutSendingTextEvent` routes a dictation TextEvent to `DictationCommand::insertText`, otherwise `TypingCommand::insertText` (Editor.cpp 1494-1505).
- `Editor::willApplyEditing` dispatches `beforeinput` before the command applies (Editor.cpp 1249-1273); `Editor::appliedEditing` dispatches `input` after DOM changes (Editor.cpp 1275-1305).
- `EditAction::TypingInsertText` maps to `"insertText"` (EditCommand.cpp 94-96); `EditAction::Dictation` is not in the switch and hits `default: return ""` (EditCommand.cpp 123-125). `DictationCommand` constructs subcommands with `EditAction::Dictation` ([`DictationCommand.cpp`](https://raw.githubusercontent.com/WebKit/WebKit/main/Source/WebCore/editing/DictationCommand.cpp) 127, 136); `EditAction.h` defines `Dictation` at line 46.
- `TypingCommand::inputEventData()` returns the inserted text for `TypingInsertText` (TypingCommand.cpp 459-465); default `CompositeEditCommand::inputEventData()` returns empty/null ([`CompositeEditCommand.h`](https://raw.githubusercontent.com/WebKit/WebKit/main/Source/WebCore/editing/CompositeEditCommand.h) 134).
- `isInputMethodComposingForEditingAction` returns false for `TypingInsertText` and for the default case including `Dictation` (EditCommand.cpp 128-140).
- `beforeinput` is cancelable for `TypingInsertText` (and by default for `CompositeEditCommand`/`DictationCommand`); only pending-composition typing actions are non-cancelable (TypingCommand.cpp 454-457; CompositeEditCommand.h 135). `input` is constructed non-cancelable (`Editor.cpp` 195).
- `Editor::insertDictatedText` dispatches a dictation TextEvent via `AlternativeTextController::insertDictatedText` ([`AlternativeTextController.cpp`](https://raw.githubusercontent.com/WebKit/WebKit/main/Source/WebCore/editing/AlternativeTextController.cpp) 757-774), whose default handler reaches `DictationCommand`.

**Source-derived sequence for the two dictation paths** (`[inferred]` from the source above):

- Streaming hypothesis update (`replaceDictatedText` → `Editor::insertText` → `TypingCommand`):
  `textInput` (legacy) → `beforeinput` (`inputType: "insertText"`, `data: newText`, `isComposing: false`, cancelable) → DOM mutation → `input` (`inputType: "insertText"`, `data: newText`, `isComposing: false`, non-cancelable). No `keydown`/`keyup`/`keypress`, no `composition*`.
- Dictation alternates (`insertText:alternatives:style:` → `insertDictatedTextAsync` → `DictationCommand`):
  `textInput` (legacy) → `beforeinput` (`inputType: ""`, `data: null`, `isComposing: false`, cancelable by default) → DOM mutation → `input` (`inputType: ""`, `data: null`, `isComposing: false`, non-cancelable). No `keydown`/`keyup`/`keypress`, no `composition*`.

The `textInput` step comes from source; the bug report at 261764 and the third-party logs below only mention `beforeinput`/`input`.

### 3. WebKit's reverted 2026 attempt to emit composition events

[`316049@main`](https://commits.webkit.org/316049@main) — commit `ec004b4`, "x.com: Software keyboard delete key is unresponsive after using dictation" (bug [317864](https://bugs.webkit.org/show_bug.cgi?id=317864), 2026-06-29):

- Commit message: "Make replaceDictatedText use Editor::setComposition instead of Editor::insertText so that dictation streaming is tracked as a composition. This means JS frameworks (draft.js, ProseMirror, etc.) see compositionstart/compositionupdate/compositionend events instead of plain insertText, allowing them to defer DOM reconciliation during dictation."
- Commit message says DOM mutations under draft.js put it in a bad state, breaking Backspace on x.com; draft.js listens for composition events and creates a MutationObserver at composition start, allowing recovery.
- Follow-up tests in [PR #68131](https://github.com/WebKit/WebKit/pull/68131) / [`316110@main`](https://commits.webkit.org/316110@main) (2026-06-29) assert:
  - initial hypothesis arrives as a plain `insertText:` seed, then `replaceDictatedText` starts composition (`compositionstart`, `compositionupdate:Test`);
  - multiple `replaceDictatedText` calls share one `compositionstart`, no `compositionend` until final;
  - expected full sequence for a streamed phrase: `compositionstart:` → `compositionupdate:the` → `compositionupdate:the quick` → `compositionupdate:the quick brown` → `compositionend:`.
- Reverted by [`318442@main`](https://commits.webkit.org/318442@main) / [`0b462501b25f`](https://github.com/WebKit/WebKit/commit/0b462501b25f8ab2f46afd7a6869505c187c070d) (2026-08-03) for the Mail autocorrect-marking regression; bug 320764 says the revert also landed on `316606.267@safari-7625-branch` (2026-08-03). Current `main` `replaceDictatedText` again calls `Editor::insertText` (WebPageIOS.mm 1996).

### 4. Third-party on-device observations

These are editor-project reports, not WebKit statements. Versions are as stated by their authors.

- **Lexical issue [6940](https://github.com/facebook/lexical/issues/6940) / PR [8711](https://github.com/facebook/lexical/pull/8711)** (Dec 2024; Jun–Aug 2026): iOS dictation deletes words after completion. On-device iPhone Safari testing reported in PR 8711 (comment by `mayrang`, 2026-06-18/27):
  - en/ko/ja tested; ko/ja dropped or shuffled words far more than en.
  - Progressive **non-collapsed `insertText`** events arrive as full transcripts.
  - On dictation stop, WebKit fires one more non-collapsed `insertText` whose `targetRange` covers the whole text but whose `data` collapses to a short alternative (e.g. a full Japanese sentence shrinks to `こんにちは。`).
  - The browser then re-emits **collapsed `insertText` events word by word** to rebuild; a segment can silently drop in that pass.
  - The PR description also states that macOS/iOS dictation, autocorrect, and spellcheck "Replace" revise words via `beforeinput` with `inputType: 'insertReplacementText'`, `data` typically `null`, replacement text in `dataTransfer`, and target range in `getTargetRanges()`. The same PR's on-device trace later showed dictation-stop revisions going through `insertText`; the author added an `insertText` targetRange path and acknowledged that the shrink/rebuild sequence was a separate WebKit mechanism. **Conflicting/version-dependent attribution of which inputType is used for which dictation revision.**
  - On iPhone (same testers), a stale non-collapsed selection routed `insertText`/`insertReplacementText` to the wrong text and deleted the misunderstood word; applying the OS `targetRange` fixed that specific misroute but did not fix ko/ja dictation-stop loss.
- **Odoo PR [156756](https://github.com/odoo/odoo/pull/156756)** (Mar 2024): observed on the W3C key-event-viewer `contenteditable` page that iOS dictation "triggers each event twice for unknown reason"; editor code bound to the event called `insertText` twice, duplicating text. When the user stopped dictation manually, the reported selection was stale, so the second call inserted at the wrong place. The issue appeared only when the paragraph was empty when dictation started. This is an on-device observation with iOS version unspecified.
- **CKEditor 5 issue [2045](https://github.com/ckeditor/ckeditor5/issues/2045)** (2019–2022): on plain `contenteditable` in iOS Safari, after saying "new line" dictation stopped updating content and stopped firing `beforeinput`; turning dictation off fired a single event with the whole dictated content whose `targetRanges` were described as not correct (should replace previously inserted dictated text); one comment reports the first line duplicated. Versions not pinned in the quoted comments.
- **CKEditor 5 issue [20266](https://github.com/ckeditor/ckeditor5/issues/20266)** (Oct–Nov 2026, iPadOS 26.7.2, Safari, Apple Pencil Scribble): capture-phase log shows pairs of `beforeinput`/`input` with `inputType: "insertText"` and data strings, interleaved with `beforeinput "" null` / `input "" null` pairs that still changed the DOM. CKEditor maintainer (`jacek-cke`, 2026-11-02): "Some Scribble insertions go through WebKit's dictation code path, which fires `beforeinput`/`input` with an empty `inputType` and `data: null` while still changing the DOM." Plain `contenteditable` and TinyMCE kept the inserted words; CKEditor's model lost them because the event carried no change information. This is the best concrete log matching `EditAction::Dictation` → `inputType ""`.

### 5. Keyboard typing vs dictation

- MDN [`KeyboardEvent`](https://developer.mozilla.org/en-US/docs/Web/API/KeyboardEvent): for a character key, the sequence is `keydown` → `beforeinput` → `input` → `keyup`. MDN also warns: "Keyboard events may not be fired if the user is using an alternate means of entering text, such as a handwriting system on a tablet or graphics tablet." (`[observed]` in MDN.)
- WebKit iOS keyboard path: UIKit key events reach `handleKeyboardEvent` in [`WKContentViewInteraction.mm`](https://raw.githubusercontent.com/WebKit/WebKit/main/Source/WebKit/UIProcess/ios/WKContentViewInteraction.mm) (lines 7253-7274), which produces DOM keyboard events; text insertion then goes through `insertTextAsync`. Dictation calls `insertText:`/`insertText:alternatives:style:`/`replaceDictatedText:withText:` without that keyboard event path. (`[observed]` in source.)
- WebKit can synthesize `keydown`/`keyup`/`change` around inserted text, but the option defaults false and on iOS `_shouldSimulateKeyboardInputOnTextInsertion` is true only while PencilKit Scribble is handling writing (WKContentViewInteraction.mm 6440-6447). The 2020 change that added this option ([bug 209380 / changeset 258873](https://trac.webkit.org/changeset/258873/webkit)) called it a workaround to resemble typing for pages implementing their own editing system. (`[observed]`.)
- MDN [`Element: beforeinput event`](https://developer.mozilla.org/en-US/docs/Web/API/Element/beforeinput_event): "Not every user modification results in `beforeinput` firing. Also the event may fire but be non-cancelable... autocomplete... spell checker... password manager autofill... IME... details vary by browser and OS." (`[observed]`.)
- Apple [`UITextInputContext`](https://developer.apple.com/documentation/uikit/uitextinputcontext): iOS 16.4+; describes likely input sources including dictation, Apple Pencil, and connected keyboard. [`isDictationInputExpected`](https://developer.apple.com/documentation/uikit/uitextinputcontext/isdictationinputexpected) "indicates whether someone is likely to use dictation to input text to the app" — a prediction, UIKit-only. Apple's [`insertDictationResult(_:)`](https://developer.apple.com/documentation/uikit/uitextinput/insertdictationresult(_:)) describes the system automatically inserting recognized phrases and allowing the app to supply phrase alternatives; if unimplemented, iOS inserts the most likely interpretation. No equivalent web API was found. (`[observed]` in Apple docs.)
- Input Events Level 2 ([spec table](https://www.w3.org/TR/input-events/)) defines `insertText`, `insertReplacementText`, `insertCompositionText`, etc.; there is no dictation-specific `inputType`. WebKit's `EditAction::Dictation` maps to `""`. (`[observed]`.)
- Absence of composition events is not unique to dictation on iOS: Lexical issue [5841](https://github.com/facebook/lexical/issues/5841) (2024) reports Korean 10-key IME on iOS also emits no composition events and uses `beforeinput` `deleteContentBackward` + `insertText` with `isComposing` false. (`[third-party observed]`, iOS version not stated.)
- No established discriminator was found. Keydown absence around an `insertText` is consistent with dictation, but also with other non-keyboard input paths; `inputType: "insertText"` is shared with ordinary typing; `inputType: ""` identifies the WebKit `DictationCommand` path in source, but the same path is also reachable from Scribble (CKEditor 20266), and other events in the stream use `insertText`. (`[inferred]` from the above.)

### 6. Unsafe editor behavior during the stream

What the evidence directly supports:

- **Mutating/replacing DOM nodes between streamed events is hazardous.** The 316049 commit message records that WebKit's DOM mutations under draft.js on x.com left draft.js in a bad state and broke Backspace; it says the composition-event change was intended to let frameworks defer DOM reconciliation. [Lexical PR 8711](https://github.com/facebook/lexical/pull/8711) reports a stale non-collapsed selection caused dictation revisions to delete words, and that touching the DOM during the rebuild window (MutationObserver flush, selection sync, reconciler) cascaded into model/DOM divergence. [Odoo PR 156756](https://github.com/odoo/odoo/pull/156756) reports duplicate `insertText` event handling combined with stale selection produced duplicated/misplaced text.
- **Programmatic selection changes between events are hazardous.** `replaceDictatedText` checks selection first: `None` → return; a range → `deleteSelectionWithSmartDelete(false)` and return; otherwise it searches for `oldText` before the caret and sets the selection to that range internally inside `IgnoreSelectionChangeForScope` (`WebPageIOS.mm` 1981-1996). WebKit also suppresses selection-change notifications around the final result (`willInsertFinalDictationResult`, lines 1999-2009; test `SuppressSelectionChangesDuringDictation` expects one editor-state change, [`UIWKInteractionViewProtocol.mm`](https://raw.githubusercontent.com/WebKit/WebKit/main/Tools/TestWebKitAPI/Tests/WebKit/WKWebView/ios/UIWKInteractionViewProtocol.mm)). A JS selection/caret change can therefore make the next replacement fail to find `oldText` or turn it into a range deletion.
- **Treating missing/empty `inputType` as "nothing changed" is wrong.** The dictation path emits `<body>`-changing edits with `inputType: ""` and `data: null` (source `EditCommand.cpp` default; observed CKEditor 20266). Conversely, a model-driven editor cannot learn the replacement text from those events (CKEditor maintainer comment).
- **`beforeinput` cancellation is not a universal interception point.** MDN notes not every modification fires `beforeinput`, and it can be non-cancelable; WebKit's `insertText`/dictation paths use cancelable `beforeinput` in source, but the empty-`inputType`/`data: null` dictation event supplies no replacement text, and CKEditor 2045 reports bad `targetRanges` in one dictation-stop case. (`[observed]` docs/source/reports.)

Inference (`[inferred]`): synchronous model-to-DOM re-render, wholesale DOM rewrites, or selection restoration inside `beforeinput`/`input` handlers during the dictation stream can desync the editor from WebKit's in-progress replacement and lose or misplace text. The evidence establishes the WebKit dependency on selection/text state and multiple third-party failures; it does not establish a universal failure rate or a single safe pattern.

## Observed vs inferred

- **Observed in primary WebKit source/bugs:** entry points; `replaceDictatedText` selection rules and `Editor::insertText` call; `TypingCommand` → `insertText` inputType; `DictationCommand` → `EditAction::Dictation` → `""` inputType and empty data; absence of synthetic key events unless Scribble; bug 261764 status and scope; 316049 landing and 318442 revert; Safari 27 branch mapping; Safari 27 release date/version.
- **Observed in MDN/Apple/spec:** keyboard event sequence and alternate-input caveat; `beforeinput` firing/cancelability caveats; `inputType` is a string with no dictation value; `UITextInputContext` availability and "likely" wording; Safari 27 release version/date.
- **Third-party on-device observations (not independently reproduced here):** Lexical's progressive full-transcript insertText, stop shrink-to-fragment, word-by-word rebuild and ko/ja loss; Odoo's event-doubled behavior and stale selection; CKEditor's empty `inputType`/null-data events and newline lockup/wrong target ranges. No device was available in this research; none of these traces was reproduced by me.
- **Inferred:** exact JS-visible sequence includes legacy `textInput` before `beforeinput`/`input` (from WebKit dispatch code); `isComposing` is false for both dictation paths (from edit-action mapping); `data` serializes to `null` for `DictationCommand` (from empty `String` plus CKEditor's observed `null`); absence of keydown is only an indicator; DOM/selection mutation during the stream is unsafe in general. The claim that `inputType` can be `undefined`/`null` is **not established**.

## Open / conflicting

- **Which `inputType` a given iOS dictation revision uses.** WebKit source has two paths: `replaceDictatedText` → `insertText`, and `insertDictatedTextAsync` → `DictationCommand` → `""`. Lexical PR 8711's description says dictation revisions can be `insertReplacementText`, while its on-device trace says dictation-stop revisions use `insertText`. The trigger conditions (UIKit alternatives, version, language, phrase state) are not established by the sources I read. A device trace logging `beforeinput`/`input` with `inputType`, `data`, `dataTransfer`, `getTargetRanges()`, and DOM mutations across en/ko/ja on iOS 27.2.1 would settle this.
- **Whether word-by-word duplicate/rebuild events occur in every iOS version/language.** Odoo (2024) reports each event twice; Lexical (2026) reports full transcripts then shrink-then-word-by-word rebuild with ko/ja loss; CKEditor (2022) reports stalled events and a single final event. Version differences are not pinned. Device traces on the project's supported iOS range are needed.
- **Exact effect of `preventDefault()` on each dictation event.** Source says `beforeinput` is cancelable for `TypingInsertText`/default `DictationCommand`, but third-party dictation reports and the `data: null` path leave open whether canceling yields consistent results across paths.
- **Whether bug 261764 will be fixed by a new composition-based approach.** 316049 was reverted; no replacement commit was found in `WebPageIOS.mm` history after 2026-08-03 through 2026-12-20. Status remains NEW.
- **Safari 27.0 shipped behavior** is inferred from the revert landing on `safari-7625-branch` (2026-08-03) before Safari 27.0's release date (2026-09-14, 27.0 build 20625.1.29, [Apple Safari 27 release notes](https://developer.apple.com/documentation/safari-release-notes/safari-27-release-notes)); no direct iOS 27.2.1 device trace was taken here.

## Relevance to this project

- The hybrid editor is a `contenteditable` region (`static/js/hybrid.js:8665`) with `input` and `beforeinput` listeners (`static/js/hybrid.js:8754-8755`). Its `onInput` already defers DOM-mutating input rules to a `setTimeout(..., 0)` because synchronous DOM changes inside `input` are reverted mid-edit (`static/js/hybrid.js:8372-8389`). Its `onBeforeInput` ignores `e.isComposing` and returns for any `inputType` outside `insertText`, `insertFromPaste`, `insertFromDrop`, `delete*` (`static/js/hybrid.js:8415-8451`). Under the findings above, dictation can arrive there as multiple `insertText` pairs and as `inputType: ""`/`data: null` pairs that still mutate the DOM. I did not test dictation in this editor or change any code.

## Recommendation (for the decision)

Treat current iOS Safari (Safari 27 / WebKit post-revert) dictation as **non-composition, potentially multi-event text insertion**: do not rely on composition events for dictation on iOS, do not assume one `beforeinput`/`input` per utterance, do not assume `inputType` is always non-empty, and do not treat keydown absence as proof of dictation. Treat DOM rewrites, model-driven re-renders, and selection/caret changes during an active dictation stream as unsafe until device-verified. The remaining version/language differences should be settled by an on-device trace before any design choice depends on them; the implementation decision belongs to `plan`, `architect`, or the user.
