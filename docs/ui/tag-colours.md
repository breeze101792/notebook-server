# Tag colours — one palette value per id, one custom colour per tag

Status: Design record — shipped 2026-12-12.

Reference mockup: [`tag-colours-mockup.html`](tag-colours-mockup.html) — the palette board, the
in-place marks, the custom dialog and the colour flyout. It is illustrative; this document is
normative.

**Normative source.** This document owns the 12 standard tag values, the custom colour, and the
`Custom…` control in the tag surfaces. The dialog frame is owned by [`tag-dialog.md`](tag-dialog.md);
the tag model is [`../architecture/tab-tags.md`](../architecture/tab-tags.md) and
`static/js/tags.js`; the flyout is [`tags-view.md`](tags-view.md) §6.3 and
[`tab-bar.md`](tab-bar.md) §5.5.2. Where this document and a surface doc disagree, this document
wins. These surface docs carry the change: [`tag-dialog.md`](tag-dialog.md) §2 and §8,
[`tags-view.md`](tags-view.md) §6.3 and §11, [`tab-bar.md`](tab-bar.md) §5.5.2 and §12.5,
[`../architecture/tab-tags.md`](../architecture/tab-tags.md) §2, §3 and §10,
[`../requirements/features/tab-tags.md`](../requirements/features/tab-tags.md), and
[`../testing/behaviour-spec.md`](../testing/behaviour-spec.md) C8. The control matrix still needs a
fresh crawl after the new dialog controls.

**Why.** A tag is a label the user recognises at a glance, and it must look the same every time it
appears. A colour that changes with the theme breaks that, and a palette tuned for contrast breaks
recognition: a "yellow" darkened until it clears 3:1 on white is olive, not yellow. This change gives
every id **one value, at its true hue and saturation**, and gives a user colour one value too. The
mark keeps its boundary with a 1 px neutral hairline that flips with the theme, so the fill never
has to.

**No migration.** The id set does not change. Every stored `tagColors` value still resolves, so no
tag is dropped and no note loses its tag.

**No Settings change.** Settings is global and owns no tag state. There is no `Tag colours` row,
no palette editor, and no `settings.js` or `templates/index.html` change for it. The custom colour
is picked on the tag itself.

---

## 1. Standard palette

Twelve ids, twelve tokens, one value each, the same in both themes.

| Id | Token | Value | Light: page / panel / wash | Dark: page / panel / wash |
|---|---|---|---|---|
| red | `--tag-red` | `#e53935` | 4.23 / 3.94 / 3.34 | 4.07 / 3.70 / 2.71 |
| orange | `--tag-orange` | `#f57c00` | 2.70 / 2.52 / 2.14 | 6.36 / 5.79 / 4.23 |
| amber | `--tag-amber` | `#ffb300` | 1.79 / 1.67 / 1.42 | 9.59 / 8.72 / 6.38 |
| yellow | `--tag-yellow` | `#fdd835` | 1.40 / 1.30 / 1.10 | 12.33 / 11.22 / 8.20 |
| green | `--tag-green` | `#43a047` | 3.30 / 3.08 / 2.61 | 5.21 / 4.74 / 3.47 |
| teal | `--tag-teal` | `#00a99d` | 2.93 / 2.74 / 2.32 | 5.87 / 5.34 / 3.90 |
| blue | `--tag-blue` | `#1e88e5` | 3.68 / 3.43 / 2.91 | 4.68 / 4.25 / 3.11 |
| indigo | `--tag-indigo` | `#5c6bc0` | 4.86 / 4.54 / 3.84 | 3.54 / 3.22 / 2.35 |
| purple | `--tag-purple` | `#9c4dd0` | 4.79 / 4.47 / 3.78 | 3.59 / 3.27 / 2.39 |
| pink | `--tag-pink` | `#ec407a` | 3.76 / 3.51 / 2.97 | 4.57 / 4.16 / 3.04 |
| brown | `--tag-brown` | `#8d6e63` | 4.62 / 4.31 / 3.65 | 3.72 / 3.39 / 2.48 |
| slate | `--tag-slate` | `#607d8b` | 4.37 / 4.08 / 3.46 | 3.94 / 3.58 / 2.62 |

Rules:

| Rule | Detail | Why |
|---|---|---|
| Ids fixed | The 12 ids stay; only the value moves | A new id or a removed id is a state migration; a value change repaints every stored tag |
| True hue | Each value is the hue its name says, at its natural saturation: yellow is `#fdd835`, not an olive | A tag is recognised before it is measured; a "yellow" that reads brown fails the label |
| One value | Each token is declared once, in `:root`; the light theme declares no palette token | A tag's colour is a property of the tag, not of the theme |
| Hairline | A 1 px `--tag-outline` ring on every dot and a 1 px line under the tab band; the ring is dark in light (`rgba(0,0,0,.26)`) and light in dark (`rgba(255,255,255,.26)`) | One colour cannot clear 3:1 on white and near-black. The ring draws the boundary; the fill never changes |
| Weight | Deliberately unbalanced: a true yellow is 1.1 on the light wash and 12.3 on the dark one | A balanced set across themes is what produced the muddy values this replaces |
| Redundant channel | Every mark carries its tag name in the row, the menu and the accessible label | The colour is never the only information, so the low-contrast values are safe |
| No aliases | `red`, `amber` and `green` stay independent of `--danger`, `--warn`, `--ok` | A tag is a label, not a status |

The id → colour map is one unscoped block:

```css
[data-tag-color="red"]    { --tag-color: var(--tag-red); }
[data-tag-color="orange"] { --tag-color: var(--tag-orange); }
[data-tag-color="amber"]  { --tag-color: var(--tag-amber); }
[data-tag-color="yellow"] { --tag-color: var(--tag-yellow); }
[data-tag-color="green"]  { --tag-color: var(--tag-green); }
[data-tag-color="teal"]   { --tag-color: var(--tag-teal); }
[data-tag-color="blue"]   { --tag-color: var(--tag-blue); }
[data-tag-color="indigo"] { --tag-color: var(--tag-indigo); }
[data-tag-color="purple"] { --tag-color: var(--tag-purple); }
[data-tag-color="pink"]   { --tag-color: var(--tag-pink); }
[data-tag-color="brown"]  { --tag-color: var(--tag-brown); }
[data-tag-color="slate"]  { --tag-color: var(--tag-slate); }
```

---

## 2. Custom colour model

A tag has one colour: a standard id or a custom value. The two forms live in **two maps** so an older
client cannot delete a custom tag it does not understand.

| Map | Key | Value | Meaning |
|---|---|---|---|
| `tagColors` | tag name | one of the 12 ids | a standard colour |
| `tagCustom` | tag name | `#rrggbb`, lowercase | a custom colour, the same in both themes |

Rules:

1. **One definition per name, case-insensitively, across both maps; custom wins.** A name present
   in both maps is custom, and the preset entry is the stale one. `_reconcile_tags` removes the
   preset entry; a client that reads before that write resolves custom.
2. **A pick clears the other map.** `setColor(name, preset)` deletes `tagCustom[name]` and writes
   `tagColors[name]`; `setColor(name, custom)` deletes `tagColors[name]` and writes
   `tagCustom[name]`. No new-client write leaves a name in both maps, so a standard swatch is never
   dead on a custom tag and `Current` has one source.
3. **`tagCustom` is invisible to old clients.** The 12-id client never sends the key, and
   `_merge_map` keeps the server's copy whole when a key is absent (`app.py:1886`). A stale tab
   therefore cannot delete a custom tag, even when it moves or deletes a note.
4. **A custom tag is a definition even with no assignment.** The Tags view's `+`, and the tab
   menu's `New tag…`, may create one. `tagOf`, `entries`, `resolve`, `sanitiseTags` and all three
   menus read the definition set, not `tagColors`.
5. **The pair written by the earlier build migrates to one value.** A stored `#dark:#light` reads as
   its first value; the next client write or server reconcile stores the single value. A value that
   is neither a hex nor a well-formed pair is malformed.
6. **Validation is format-only:** a lowercase `#rrggbb`, or the legacy pair, normalised to its first
   value. A malformed value is dropped by the next write's reconcile. If the same name has a valid
   preset entry, the preset survives and the tag stays a preset; assignments are dropped only when
   neither map holds a valid definition. GET serves the stored state unreconciled, so a hand-edited
   value is tolerated until the next workspace write.
7. **Caps.** `TAG_MAX_COUNT` 24 counts the union of names across both maps. `TAG_ASSIGN_MAX` 500.
   `TAG_STATE_MAX` 12 KiB over `JSON.stringify({tabTags, tagColors, tagCustom})`. `stateSize` takes
   all three maps; `fitBudget` trims `tagCustom` definitions (and their assignments), then
   `tagColors`, then assignments until the state fits.
8. **The new key joins every state list.** Server: `TAG_STATE_KEYS`, `_WORKSPACE_SCOPED_CONFIG_KEYS`,
   `_merge_workspace_state`'s map loop, `_reconcile_tags`. Client: `WORKSPACE_MAP_KEYS`,
   `WORKSPACE_STATE_KEYS`, `DEFAULTS`, `workspaceStateSnapshot`, `stateKey`/`syncProjection`,
   `adoptRemoteWorkspaceState`, `setTabTags`, both `NB.tags.set` calls, and `tags.get`/`tags.set`.
   A map missing from `WORKSPACE_MAP_KEYS` is coerced to `[]` by the adopt path (`app.js:1145`), so
   this list is load-bearing, not bookkeeping.
9. **The custom value is a string, not an object.** The existing map merge, sanitizer and state-size
   code all read strings; an object would need a parallel pipeline for no gain.

### 2.1 Cross-version behaviour

| Situation | Result |
|---|---|
| Old tab assigns or clears a note | `tagCustom` is absent from its write; the server keeps every custom definition |
| Old tab boots a custom tag | Its sanitiser drops the definition locally; its writes omit `tagCustom`, so the server keeps it; the tab shows those notes untagged until reload |
| Old tab re-colours a tag that has a custom value | Its `tagColors` value loses to custom; the tag stays custom on new clients |
| Old tab creates a name that already has a custom definition | The server keeps custom; the stale tab shows its preset until reload |
| Old tab deletes a custom tag | It cannot see the tag, so it cannot delete it; a new client must delete it |
| Old tab renames a custom tag | It renames only the preset entry; the custom definition keeps the old name until a new client renames it. Documented limitation; the tag is not lost |

### 2.2 The client definition set

`NB.tags` owns one predicate and one list; no surface reads `tagColors` or `tagCustom`.

| Function | Returns |
|---|---|
| `defs()` | every defined tag in stored order — `tagColors` order, then `tagCustom` names not already held — each `{ name, spec }`, case-insensitive dedupe, custom precedence |
| `resolve(rawName)` | the stored spelling of a name in either map, or `""` |
| `tagOf(path)` | the note's tag name when the note is assigned and the name is defined, else `""` |
| `entries(known)` | `{ name, spec, paths }` in `defs()` order |

`create`, `setColor`, `renameTag`, `deleteTag`, `assign`, `sanitiseTags`, the tab menu's tag list
(`tabs.js:1780-1813`), the Tags view's rows and `existingTag` (`tags-view.js:478-490`, `:497`)
all read this set. `sanitiseDefs` reads both maps and drops a name that has neither a valid id nor a
valid colour.

`renameTag` renames the name in both maps and retargets every assignment, one atomic write.
`deleteTag` removes the name from both maps and every assignment.

---

## 3. The custom colour

The user picks one colour. Nothing is solved, generated or clamped for them, and the value applies to
both themes.

| Control | Value |
|---|---|
| Colour | native `<input type="color">`, label `Colour`, default `#1e88e5` (the blue id) |
| Hex field | one editable `#rrggbb` text field, `aria-label="Colour hex"`, updating the colour input |
| Contrast | two lines, `Dark:` and `Light:`, each with the page, panel, raised and wash ratio, and a warning only when a surface falls below 1.5:1 — the point where even the hairline cannot describe the fill |
| Save | always allowed. The tag's name is the redundant channel and the mark has a hairline, so a vivid colour is a legitimate choice, not an error |

Both themes' four surface colours are read once per dialog open, in one synchronous block that sets
`body[data-theme]` to each value, reads the tokens through `getComputedStyle`, and restores the
original attribute before the browser paints. Per keystroke the readout is arithmetic over the cached
values, so the picker never forces a second style recalc. The values a browser test reads are the
same tokens, so the readout and the test cannot drift.

The fallback for a malformed stored value is `--tag-slate`; a mark never renders transparent.

There is no OKLCH solver and no hue/saturation sweep. The solver duplicated the token values in a
second implementation and its contrast claim could only be checked in a browser, not on the host.

---

## 4. The `Custom…` control

### 4.1 Tag dialog

The swatch row gains one `Custom…` pill after `Slate`:

| Property | Value |
|---|---|
| Shape | 36 px high, `--radius-pill`, `--surface-raised`, 1 px `--border`; an 18 px conic rainbow ring, a 10 px centre dot, the word `Custom…` |
| Centre dot | the picked colour; `--tag-blue` when nothing custom is selected |
| Selected | 2 px `--accent` ring at 2 px offset, plus the panel below |
| Label | `Custom colour` is the accessible name; `aria-pressed` true when selected |
| Panel | hidden until the custom control is selected; `--surface-raised`, `--radius-md`, 12 px padding: one colour input, one hex field, the contrast readout |
| Keyboard | the pill is a toggle button; `Enter`/`Space` selects it and moves focus to the colour input; `Esc` closes the dialog, not the panel |

Selecting a standard swatch hides the panel and clears the custom selection. Selecting `Custom…`
unchecks every standard swatch. The dialog's `selectedColor()` returns a discriminated value —
`{ kind: "preset", id }` or `{ kind: "custom", color }` — and `onPick(name, spec)` receives the same
shape. A custom tag opened for edit preselects `Custom…`, fills the input from `specOf(name)`, and
passes the spec back unchanged when the user does not touch the panel. The caller compares specs by
value, never by reference.

### 4.2 Colour flyout

The `Colour ▸` flyout gets one row under a separator: a rainbow dot and `Custom…`.

- Picking it opens `#tag-dialog` in edit mode with the tag name and its current spec; the flyout
  closes first.
- A custom tag marks the `Custom…` row `Current`, not a standard row. `Current` is derived from
  `specOf(name)`, never from `tagColors`.
- The menu does not host a form. `NB.menu` validates items as `{label, handler}`, builds one
  button per item, and closes on pick; a colour input inside it would need a second focus model.

---

## 5. Painting

`NB.tags` exposes one resolver and one painter. Every surface uses them; no surface reads
`tagColors` or `tagCustom` directly.

| Function | Returns | Use |
|---|---|---|
| `specOf(name)` | `{ kind: "preset", id }` or `{ kind: "custom", color }`, or `null` | a caller that needs the value |
| `specKey(spec)` | `"green"` or `"custom:#aabbcc"`; `""` for null | change detection, menu `Current`, dedupe |
| `paint(el, spec)` | writes the mark | every dot and band |
| `colorOf(path)` | the spec for a note's tag, or `null` | the tab and row painters |

`paint()` sets `data-tag-color` to the id, or `"custom"`, clears any inline colour, and for a custom
spec sets `--tag-custom` with `setProperty`, never a concatenated `style` string.

| Surface | File:line today | Change |
|---|---|---|
| Tab | `static/js/tabs.js:684` | `NB.tags.paint(tab, spec)`; `dataset.tag` still carries the name |
| Tabs row | `static/js/tabs-view.js:296` | `NB.tags.paint(row, spec)` |
| Tabs row signature | `static/js/tabs-view.js:223` | the colour field becomes `NB.tags.specKey(spec)`, a string; an object joins as `[object Object]` and freezes the row's change detection |
| Tags row | `static/js/tags-view.js:223` | `NB.tags.paint(row, spec)` |
| Tags row rename | `static/js/tags-view.js:517-535` | pass `specOf(name)`; compare before/after with `specKey` |
| Menu swatch | `static/js/menu.js:324-332` | `buildSwatch(spec)`, not only an id; `tabs.js:1790`, `tags-view.js:484` pass `specOf(name)` |

Custom marks use one rule and one inline property:

```css
[data-tag-color="custom"] { --tag-color: var(--tag-custom, var(--tag-slate)); }
```

A theme switch changes no inline value and no token, so the mark keeps its colour and no re-render is
needed.

---

## 6. Accessibility

| Rule | Detail |
|---|---|
| Not colour alone | every tag carries a name in its row, menu and accessible label; the dot is the redundant channel |
| Picker value | the colour input is a native control with a label and a hex text field; the contrast line is text, not a colour |
| Focus | the custom pill, the colour input and the hex field take the standard `--focus-ring` at 2 px; the panel is not a focus trap |
| Target size | 36 px on desktop, `--m-hit` on phone; the dialog's swatch grid wraps |
| Reduced motion | no new transition; the panel appears instantly under `prefers-reduced-motion` |
| Contrast | a preset may sit low on one surface (yellow is 1.1:1 on the light wash); the hairline plus the name carry the mark. The picker reports the colour's ratios in both themes and warns below 1.5:1 |

---

## 7. Acceptance criteria

| # | Criterion | Files | Verification |
|---|---|---|---|
| AC1 | The 12 ids and their tokens are unchanged in name; each has one value, declared once, matching §1 | `static/css/style.css`, `docs/ui/foundations.md` §3.7 | `grep -cE '^\s*--tag-red:' style.css` = 1; the light theme declares no palette token; a browser reads the same value for each id in both themes; every dot and band carries the 1 px hairline |
| AC2 | No stored tag migrates or drops when the values change | `app.py`, `static/js/tags.js` | Existing `tagColors` fixtures boot unchanged; `_reconcile_tags` keeps all 12 ids |
| AC3 | A custom colour is stored as `#rrggbb` and renders on every mark | `static/js/tags.js`, `static/css/style.css` | `setColor(name, spec)` writes `tagCustom[name]` and deletes the preset entry; tab, tab row, Tags row and menu dot each show the colour, the same in both themes |
| AC4 | Custom survives rename and edit-without-change | `static/js/tags.js`, `static/js/tag-dialog.js`, `static/js/tags-view.js` | Rename `hardware` → `board` keeps the colour; opening Edit and pressing Save without touching the picker keeps it byte for byte |
| AC5 | A theme switch changes no tag colour | `static/js/tags.js`, `static/css/style.css` | Switch dark → light; every dot and band reports the same computed `--tag-color`, and only `--tag-outline` changes; no `render()` call |
| AC6 | An old client cannot delete a custom tag | `app.py` | A POST omitting `tagCustom` returns the stored map intact; `_merge_map` keeps it |
| AC7 | The picker's readout matches the browser in both themes and warns below 1.5:1 | `static/js/tag-dialog.js`, `static/css/style.css` | The eight ratios shown equal the browser's computed contrast within 0.02; the §1 table's numbers reproduce from the shipped tokens |
| AC8 | The flyout opens the dialog, not an inline picker | `static/js/tabs.js`, `static/js/tags-view.js` | `Custom…` calls `NB.tagDialog.open({mode:"edit", …})`; the menu is closed first; the row is marked `Current` for a custom tag |
| AC9 | Settings is unchanged | `templates/index.html`, `static/js/settings.js` | Appearance has no `Tag colours` row; no `tagColors` or `tagCustom` write exists in either file |
| AC10 | The custom control is keyboard and screen-reader operable | `templates/index.html`, `static/js/tag-dialog.js` | `Enter`/`Space` selects the pill; the colour input and hex field are labelled; focus is visible; the label is `Custom colour` |
| AC11 | A malformed value is dropped, not painted transparent | `app.py`, `static/js/tags.js` | A hand-edited `#zzzzzz` is removed on the next write; a valid preset for the same name survives; the mark falls back to slate |
| AC12 | The custom map is in the state cap, the cap counts the union, and the merge | `app.py`, `static/js/tags.js` | `stateSize` includes `tagCustom`; 24 tags across both maps is the limit; a 24-tag workspace at the maximum stays under 12 KiB; a POST round-trips the map |
| AC13 | One definition set: a custom-only tag is listed, assignable and survives boot | `static/js/tags.js`, `static/js/tabs.js`, `static/js/tags-view.js`, `static/js/app.js` | `+` creates a custom tag with no note; it appears in the Tags view and both menus; `tagOf` returns it; a reload keeps it; a standard swatch on a custom tag clears the value |
| AC14 | `tagCustom` travels the client pipeline | `static/js/app.js` | It is in `WORKSPACE_MAP_KEYS`, `DEFAULTS`, the snapshot, `setTabTags` and both `NB.tags.set` calls; a peer's custom edit repaints through `syncProjection`; the key is never coerced to `[]` |
| AC15 | A stored pair from the earlier build migrates | `app.py`, `static/js/tags.js` | `tagCustom["board"] = "#aabbcc:#ddeeff"` boots as `#aabbcc` and the next POST stores the single value |

---

## 8. What not to build

- No new id, no renamed id, no removal. The 12 ids are the state contract.
- No free hex in `tagColors`; custom lives in `tagCustom`.
- No per-theme value. No dark/light pair, no second token per id.
- No solver, no hue/saturation ranges, no automatic value.
- No colour form inside `NB.menu`.
- No Settings palette, no Settings row, and no Settings write to tag state.
- No second dot size, no chip, no badge. The marks stay 8 px in the panel and 2 px in the tab band. (List categories in [`list-categories.md`](list-categories.md) are a separate surface with no colour in phase 1; they consume no tag token and change no tag mark.)
