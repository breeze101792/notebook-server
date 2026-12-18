# Feature: Tab tags — one shared colour label per note

**Author:** product-designer
**Date:** 2026-11-29
**Status:** Product definition. No technical or visual design chosen here.
**Normative inputs:** [`../../architecture/tab-tags.md`](../../architecture/tab-tags.md)
(the model, caps, merge and maintenance hooks — cited here as `tab-tags §n`),
[`sessions.md`](../../architecture/sessions.md) §17 (the sync loop),
[`../../ui/tab-bar.md`](../../ui/tab-bar.md) §5.5 (the tab menu),
[`../../ui/tabs-view.md`](../../ui/tabs-view.md) (the Tabs view),
[`../../ui/tags-view.md`](../../ui/tags-view.md) (the Tags view — the tenth side-panel
view; its pixels are that file's decision),
[`../../ui/side-panel-views.md`](../../ui/side-panel-views.md) §1 (the shared view
contract), [`../../ui/mobile-more-sheet.md`](../../ui/mobile-more-sheet.md) §1.1–1.2
(the phone rail and the More sheet),
[`../../product/mobile.md`](../../product/mobile.md), `static/js/tabs-view.js`.
Implementation: `static/js/tags.js`, `static/js/tabs.js`, `static/js/tabs-view.js`,
`static/js/app.js`, `app.py`, and the Tags view module named in `tab-tags §11`.

---

## 0. One-line definition

A note can carry one tag — a name plus one of twelve palette colours or a custom
pair — set from the
tab's right-click menu. The colour marks that note's tab in the strip and its row
in the Tabs view, and the assignment is shared across devices like a bookmark.
A tenth side-panel view, **Tags** (id `tags`), lists the whole set — swatch, name,
count — and maintains it: create with no note attached, rename, re-colour, delete.

---

## 1. User goal, and what the strip does today

### 1.1 Goals, ranked

| ID | Goal | Why it ranks here |
|---|---|---|
| **G1** | **Group notes by meaning, not by which tabs are open.** Tagging the note must outlive the tab: close the tab, restart the browser, or open the note on another device, and the note is still in the group. | The reason the feature exists. A session groups *open tabs*; only a property of the note can group notes. |
| **G2** | **Scan the working set by colour.** Ten colours must be recognizable faster than a truncated 30-character name. | The strip is the surface the owner already looks at; a colour is its cheapest grouping cue. |
| **G3** | **One decision per note.** One tag, twelve colours, no hierarchy, no filing step. | Tagging must cost one right-click, or it will not be used. |
| **G4** | **The same marks everywhere.** Strip, Tabs view, phone, second device. | A grouping cue that is missing on one surface teaches the owner not to trust it. |
| **G5** | **Never a trap.** A tag never blocks opening, editing, saving, or closing a note. A cap or a merge conflict loses the tag, never the work. | The feature is decoration with a memory; it must not become a failure mode. |
| **G6** | **Manage the set, not only the note.** See what exists, what is unused, and correct a name, from one list. | Ranks last because tagging a single note works without it. It starts to matter when the submenu of the note in front of you stops answering "what tags do I have". |

### 1.2 The problem today

| Today | Consequence |
|---|---|
| Every tab renders the same face. The only marks are pin, the dirty dot, and the conflict sprite (`ui/tab-bar.md` §2.4); the label truncates with an ellipsis (§2.1). | Two related notes and two unrelated notes look identical in the strip. |
| Sessions group *open tabs* into named sets (`sessions.md` §4.1). | The grouping is a property of the strip, not of the note. Close the tab and the note leaves the group; the same note open in another session is not in the group at all. |
| Bookmarks are one flat ordered list of kept notes (`requirements/README.md` §3). | A bookmark says "keep this"; it cannot say "this belongs with these". There is no second dimension and no grouping in the list. |
| The Tabs view lists the open set, pinned first, with pin / dirty / conflict marks (`ui/tabs-view.md` §4.1). | It answers "what is open", never "what belongs together". |
| Nothing about a note's role is shared with a second device except tab and session state (`sessions.md` §17.1). | There is no way to say "this is a finance note" that reaches the other browser. |

A tag is not a bookmark, not a session, and not a folder: it is one name and one
colour on the note's path, shared through workspace state and owned by no tab
(`tab-tags §1` D1, D2).

### 1.3 The gaps the tab menu leaves

The tab menu is the whole surface a tag shipped on (`tab-tags §7`). It acts on
the note in front of the owner, so five things about the *set* have no home:

| Gap | Consequence the owner lives with |
|---|---|
| **No rename.** The tab menu has no `Rename` row. | A misspelt name, or one whose meaning moved, can only be replaced by deleting the tag and creating it again — which drops it from every note first (§7). |
| **No overview.** The defined tags appear only as a submenu of the note in front of the owner. | There is no way to see what exists, what is unused, or whether a name is already taken before typing it. |
| **No count.** A tag carried by twelve notes and a tag carried by none look identical in the submenu. | An unused tag cannot be found, so it sits against the 24-tag cap forever. |
| **Delete needs an open file tab.** `Delete tag ▸` lives in a file tab's menu (`tab-tags §7`, §4.4). | Removing a tag from the set means finding a note to right-click. With no file tab open there is no entry point at all. |
| **No create before use.** A tag is born assigned to the note that created it (§4.1). | A tag intended for next week's notes has to wait for a note to hang it on. |

The Tags view closes these five gaps and nothing else. It is a manager for the
set, not a second place to tag a note (§6 R5).

---

## 2. Scope

### 2.1 Must-have (MVP)

| # | Capability | User-visible outcome |
|---|---|---|
| 1 | `Tag ▸` in the tab's right-click menu, file tabs only (`tab-tags §7`) | A right-click is the whole entry cost |
| 2 | Create a tag: name, then one of twelve colours (`tab-tags §2`) | A new tag exists and is applied to this note |
| 3 | Apply an existing tag to a note, matched case-insensitively by name (§6 R4) | The note is in that group; one tag per note |
| 4 | Clear a note's tag | The note is untagged; the tag definition stays |
| 5 | Re-colour a tag from the menu (`Tag colour ▸`), repainting every note that carries it (§4.5) | One edit changes the colour everywhere |
| 6 | Delete a tag from the menu (`Delete tag ▸`, a flyout of every defined tag): the definition and every assignment go from every note, on every device (§4.4, §6 R2) | One row removes the tag everywhere, including a tag no note carries |
| 7 | The colour on the tab in the strip and on the row in the Tabs view (`tab-tags §7`) | Both surfaces agree |
| 8 | Shared through workspace state, with the per-path merge (`tab-tags §5`) | A tag set on the laptop is on the desktop within one poll |
| 9 | Re-key on an in-app rename or move; prune on delete and at boot (`tab-tags §6`) | The colour follows the note |
| 10 | Caps: 24 tags, 24 characters per name, 500 tagged notes, and 12 KiB of tag state (`tab-tags §2`) | Bounded state, stated refusals |
| 11 | A tenth side-panel view, id `tags`, registered between `tabs` and `outline` (`ui/side-panel-views.md` §1; `ui/tags-view.md` §10.3) | One place holds the whole set |
| 12 | Every defined tag as a row: colour swatch, name, the count of tree-known notes carrying it. A tag no tree-known note carries is listed with `0` (§4.12, §4.19) | The set is visible, and an unused tag is findable |
| 13 | A row expands to the notes carrying that tag; activating a note opens it (§4.17) | The group is reachable, not just counted |
| 14 | `+` creates a tag — name, then colour — with no note attached (§4.16) | A tag can exist before its first note |
| 15 | Row menu: `Rename…`, `Colour ▸`, `Delete`. No confirm: the pick is the confirmation (§4.13–§4.15) | The set is maintained from one list |
| 16 | Rename: trim, 24-character cap, case-insensitive uniqueness, a case-only change rewrites the spelling, the same name is a no-op, one write, every carrier follows (§4.13) | A name is correctable without losing one assignment |
| 17 | Delete a definition from the view, carried or not, in one step (§4.15) | A tag leaves the set without an open tab |
| 18 | Read-only page: `+` hidden, mutating row items disabled, expansion and opening still work (§4.18) | A viewer reads the set |
| 19 | Phone: the view is a More row, a tap expands a row, the row menu opens from a kebab button (§4.18) | The manager is reachable where no note menu is |

### 2.2 Should-have

None. Every item above is must-have; nothing else ships.

### 2.3 Out of scope

| Not built | Why |
|---|---|
| Tag on a special tab (Graph, Sessions, Search), a session, a folder, a search result, or a recent row (`tab-tags §1` D6, §10) | A tag names a note. A pseudo-path has no note to carry it. |
| Tag hierarchy, and a parent/child tag (`tab-tags §10`) | 24 flat names is the whole namespace; a tree is a filing system and G3 rejects one. |
| Tag search: a filter box over the tag list, or a tag query in the Search view's results (`tab-tags §10`) | G1 groups notes; finding a tag by typing is a different feature, and the list is one screen of at most 24 rows. |
| A per-tag page or route, beyond the row that expands in place (§4.17) | A second surface for the same list is a second thing to keep in step. |
| Drag-to-tag: dragging a note from the Explorer onto a tag row assigns it | Assignment is one right-click on the note's own menu (`tab-tags §7`); a drag target would make a manager row two things at once. |
| Bulk actions by tag: tag all open, close by tag, rename or delete several tags | One note at a time, one tag at a time; each is a filing system (G3). |
| A per-note action inside the expanded list (close, pin, tag) | The expanded list opens a note; it is not a second Tabs view. |
| `Rename…` in the tab's `Tag ▸` menu | Rename is in the manager only (§4.13, §6 R6). The tab menu keeps its shipped rows (`tab-tags §7`) and gains none. |
| Per-session tags, and the same note tagged differently in two sessions (`tab-tags §1` D1) | One note, one tag, everywhere. |
| Free hex colours, a colour input, or a colour picker in Settings (`tab-tags §1` D4) | Ten ids have light/dark values that pass contrast; a free hex cannot be validated. |
| A tag on the Sessions page cards, on the phone Home cards, or in search results (`tab-tags §7`, §10) | Tags mark the tab and the Tabs row, nowhere else. |
| Front matter, a sidecar file, or any per-note metadata inside the `.md` file (`tab-tags §1` D2, §10) | The note file stays plain Markdown that any editor can open. |
| A new modal or dialog for tag creation, rename or delete (`tab-tags §10`) | Name via `prompt()`, colour via a menu step, the destructive pick is the confirmation (§6 R2, R6). |
| A tag action on a **note** on a phone: the strip does not exist there and `Tag ▸` is omitted from every note and tab menu (§4.10, §4.18) | The phone is one note at a time (`tab-tags §7`, §8). The tag **set** is managed there from the Tags view (§6 R5). |

**MVP line.** Everything in §2.1. Nothing in §2.2, nothing in §2.3.

### 2.4 Not changed by this feature

| Surface | Rule |
|---|---|
| The tab menu's existing items, order, and the `<hr>` grouping (`ui/tab-bar.md` §5.5) | One submenu added after Pin/Unpin; nothing else moves or changes label |
| Pin, dirty, conflict, special and active tab rendering (`ui/tab-bar.md` §2.4) | A tag adds one mark; no existing mark changes meaning |
| Session membership, order, switching, and drafts (`sessions.md`) | Untouched. A tag is not a session member and never moves a tab |
| Bookmarks and their prune/persist rules (`static/js/bookmarks.js`) | Untouched; the tag model is modelled on it, not merged with it |
| The tag model, caps, merge and maintenance hooks (`tab-tags §1`–§6, §8) | The manager adds no state key, no cap and no write path: a view mutation is the menu's mutation |
| The `.md` file bytes | Never written by a tag change |

---

## 3. Terms and limits

| Term | Definition |
|---|---|
| **Tag** | One name (trimmed, ≤ 24 characters) and one colour: an id from the twelve or a stored `#rrggbb` custom colour ([`../../ui/tag-colours.md`](../../ui/tag-colours.md)). Defined once and reused by every note that carries it |
| **Tag name identity** | The name after trimming and truncation, compared **case-insensitively**. One stored spelling per tag; a typed variant applies the existing tag (§6 R4), and a rename in the Tags view rewrites the spelling (§4.13, §6 R6) |
| **Assignment** | One note path carrying one tag name. At most one per path (`tab-tags §1` D1) |
| **Palette** | `red`, `amber`, `green`, `blue`, `purple`, `slate`, mapped to theme tokens by the UI docs (`tab-tags §1` D4, §2) |
| **Re-colour** | Changing a tag's colour id. It repaints every note carrying the tag and changes no assignment (§4.5, §4.14) |
| **Tagged note** | A path with an assignment. An untagged note is simply absent; there is no "none" value (`tab-tags §3`) |
| **Tag count** | The length of the tag's `paths` from `NB.tags.entries(known)`: note paths the current tree knows. An empty tree means "not loaded", and then nothing is filtered (§4.19, §6 A4; `tab-tags §3`) |
| **Zero-count tag** | A defined tag that no tree-known note carries. It is listed with `0`, expands to an empty list, and is deletable in one step (§4.15, §4.19) |
| **Manager** | The Tags view: its rows are **tags**, not notes. It creates, renames, re-colours and deletes definitions; it never assigns, clears or changes a note's tag (§6 R5) |
| **Expanded list** | The notes carrying one tag, revealed in place under its row (§4.17) |

| Limit | Value | Model code | Source | At the limit the owner sees |
|---|---|---|---|---|
| Tags per workspace | 24 | `tag_full` | `tab-tags §2` `TAG_MAX_COUNT` | A 25th is refused: `New tag…` with a 25th name, or the Tags view's `+`, gives a notice naming 24, nothing created, no write |
| Name length | 24 characters | `""` (truncated) | `tab-tags §2` `TAG_NAME_MAX` | A longer name is truncated to 24, never rejected — at create and at rename alike |
| Tagged notes per workspace | 500 | `assign_full` | `tab-tags §2` `TAG_ASSIGN_MAX` | Tagging a 501st note is refused with a notice naming 500; the note stays as it was |
| Tag state | 12 KiB of `JSON.stringify({tabTags, tagColors, tagCustom})` | `state_full` | `tab-tags §2` `TAG_STATE_MAX` | The change that would exceed it is refused with a notice naming the budget; both maps are unchanged |
| Colour ids | 6 | — | `tab-tags §2` `TAG_COLOR_IDS` | No other colour exists to choose |
| Workspace state | 256 KiB | `state_too_large` (server) | `tab-tags §8` | The whole write is refused by the server; the tag is gone on reload, the app keeps working |
| An expanded list | no separate cap; at most `TAG_ASSIGN_MAX` rows | — | `tab-tags §2` `TAG_ASSIGN_MAX` | At 500 it scrolls; no paging, no "show more", no truncation notice (§4.19) |

`TAG_STATE_MAX` is the **binding** cap. The 24 / 24 / 500 counts are sanity caps:
paths are not length-capped, so only the byte budget bounds what the maps can
add to the workspace state (`tab-tags §2`).

| Constraint | Rule | Source |
|---|---|---|
| Keyed by path | `tabTags[<note path>] = <tag name>`; a rename outside the app loses the tag | `tab-tags §1` D1, D5, §8 |
| Colour belongs to the name | A re-colour repaints every note carrying the tag in one edit and changes no assignment; re-tagging one note to an existing tag is a single change for that note | `tab-tags §1` D3; §6 R3 |
| Names are unique case-insensitively | `New tag…` with `Finance` while `finance` exists applies `finance` and its colour; a second `tagColors` key is never created | §6 R4 |
| Shared state, not a file | Both maps live in workspace state and travel on the 3 s poll | `tab-tags §1` D2, §4; `sessions.md` §17.4 |
| Merge is per path | Two devices tagging different notes both win; the same note settles on the last accepted write | `tab-tags §5`; `sessions.md` §17.11 |
| No extra modal | Name via `prompt()`, colour via a menu step; the destructive flyout row carries the warning, there is no second dialog | `tab-tags §10`; §6 R2 |
| Read-only pages | The whole `Tag ▸` item is disabled with the reason "Read-only: tags can’t be changed.", and `NB.tags` refuses every mutation in that state. In the Tags view the `+` is hidden and the mutating row items are disabled with the same reason | `tab-tags §7`; §4.18 |
| Phones | No `Tag ▸` item on a note, including in the Tabs view row menu. The Tags view is reachable from the More sheet and creates, renames, re-colours and deletes the set there | `tab-tags §7`, §8; §4.10, §4.18 |
| Colour alone cannot identify a tag | 24 tags share 6 colours, so the tag's **name** must be readable on demand | §6 A2; `tab-tags §1` D3, D4 |
| The manager writes through the menu's mutations | The view calls the same create / rename / set-colour / delete operations and persists through the same debounced path; it adds no state key, no cap and no second write | `tab-tags §3`; §4.12 |
| Count and list agree | Both come from the same `entries(known)` row: the count is `paths.length`, so a row reading `3` expands to exactly three notes | `tab-tags §3`; §4.12; §6 A4 |
| The name-taken refusal has one owner | `name_taken` carries the message `That tag already exists.` and `NB.tags` emits it as `tags:notice`. The Tags view and the tab menu compose no refusal copy | `tab-tags §3`; §4.13, §4.16 |
| A rename keeps position and count | The definition's stored position is unchanged and no assignment is added, dropped or re-pointed to another tag | §4.13; `tab-tags §3` |

---

## 4. Functional flows

Every flow names the note path, never the tab slot: a note open in two sessions is
one tagged note (`tab-tags §1` D1).

Two gates run before every note-tagging flow below (§4.1–§4.10). The
Tags-view flows (§4.12–§4.19) have their own gates, in §4.18.

| Gate | Behaviour |
|---|---|
| Read-only page (a viewer login) | The whole `Tag ▸` item is disabled with the reason "Read-only: tags can’t be changed.", and `NB.tags` refuses every mutation. Nothing is applied, so nothing has to be reverted (`tab-tags §7`, §8) |
| Phone (`NB.mobile.isOn()`) | The `Tag ▸` item is omitted entirely, including from the Tabs view row menu. The owner reads a note's tag there and changes none (`tab-tags §7`, §8). The tag **set** is managed from the Tags view (§4.18, §6 R5) |

### 4.1 Create a tag and apply it

1. The owner right-clicks a file tab in the strip.
2. The menu opens with `Tag ▸` immediately after Pin/Unpin (`tab-tags §7`); the
   submenu lists every existing tag in stored order with its swatch, the note's
   current tag marked `Current` where it sits, then **Tag colour ▸**,
   **New tag…**, **Clear tag** and **Delete tag ▸**. On an untagged note
   **Tag colour ▸** and **Clear tag** are disabled with the reason "This tab has
   no tag". **Delete tag ▸** is enabled whenever at least one tag is defined,
   whatever the tab carries.
3. **New tag…** opens the app's `prompt()` for a name (`tab-tags §10`).
4. The typed name is trimmed. A name of only spaces, or a cancelled prompt, ends
   the flow: no tag, no colour step, nothing written.
5. A name over 24 characters is truncated to 24 and kept.
6. A name that matches an existing tag, ignoring case and surrounding spaces, is
   **not** a new tag: the existing tag is applied with its stored spelling and its
   colour, and no colour step opens (§6 R4, `tab-tags §1` D3).
7. Otherwise a second menu step lists the twelve colour ids by their swatches, then
   `Custom…`, which reopens the dialog for the tag's pair. The chosen id creates the
   definition and assigns it to this note in one change.
8. The tab and the note's Tabs view row take the colour at once, without a reload
   (`tab-tags §7`). The change is written through `NB.app.setTabTags` on the
   ordinary debounced path (`tab-tags §3`).
9. Cancelling the colour step creates nothing and writes nothing.

### 4.2 Apply an existing tag

1. Right-click a file tab → `Tag ▸`.
2. The submenu lists every tag in stored order with its swatch; the note's current
   tag is marked `Current` where it sits. Nothing is reordered — the current tag is
   not hoisted to the top (`tab-tags §3` order rule, `ui/tab-bar.md` §5.5.1).
3. Picking another tag replaces the note's tag — one tag per note (`tab-tags §1`
   D1). The previous colour leaves the tab and the row; the other note(s) with
   that previous tag are unchanged.
4. The pick is written once. The tag definition is unchanged; no new name
   appears in the submenu.

### 4.3 Clear a tag

1. Right-click a tagged tab → `Tag ▸` → **Clear tag**.
2. The note's assignment goes. The tab and the Tabs view row lose the colour.
3. The tag definition stays: it is still listed in the submenu, still carries its
   colour on every other note, and still counts against the 24 (`tab-tags §3`
   `clear()`, §6).
4. Nothing is written when the note was already untagged: on an untagged note
   **Clear tag** is disabled with the reason "This tab has no tag".

### 4.4 Delete a tag

1. Right-click a file tab → `Tag ▸` → `Delete tag ▸` (§6 R2). The flyout lists
   every defined tag with its swatch, in stored order, on a tagged note and on an
   untagged one alike.
2. The `Delete tag ▸` item is disabled only when no tag is defined at all.
3. Picking a tag deletes its definition and every assignment on every note in one
   write (`tab-tags §6` `deleteTag`). There is no second confirm: the destructive
   flyout row is the confirmation.
4. Every tab and Tabs view row carrying that tag loses the colour at once here; the
   next poll removes it on every other device.
5. The tag no longer counts against the 24, its bytes leave `TAG_STATE_MAX`, and its
   colour id is free for a new tag (`tab-tags §1` D7).
6. The flyout lists definitions, not notes, so a tag that no note carries is still
   deletable; before the Tags view this was its only entry point (§4.11). The view
   adds a second, and the only one that needs no open tab (§4.15).
7. There is no undo. The only recovery is creating the tag again and re-applying it
   note by note.

### 4.5 Re-colour a tag

1. Right-click a tagged file tab → `Tag ▸` → `Tag colour ▸` (§6 R3).
2. The twelve swatches open, with the tag's current colour marked, then `Custom…`
   (marked instead when the tag carries a pair).
3. Picking a different id changes the definition only. Every note carrying that tag
   repaints in the strip and in the Tabs view — here at once, on every other device
   on its next poll.
4. No assignment changes: `tabTags` is identical before and after; only
   `tagColors` changes, in one write.
5. Picking the current colour is a no-op and writes nothing.
6. On an untagged note the row is disabled with the reason "This tab has no tag";
   there is no tag to re-colour.

### 4.6 Rename or move a tagged note inside the app

1. The owner renames the note, or moves it, or moves a folder that contains it,
   from the sidebar (`file:moved`).
2. The assignment re-keys to the new path on the same event, by the prefix rule
   (`tab-tags §6`). The tab, the Tabs view row, and the group are unchanged.
3. The stored order of the maps is unchanged, so a reload after the rename issues
   no extra write (`tab-tags §3`, §4).
4. A multi-item move re-keys each item on its own event; one debounced write
   covers the burst (`tab-tags §6`).

### 4.7 Delete a tagged note

1. The owner deletes the note from the sidebar, or the file disappears and the
   `file:deleted` event fires.
2. The note's path, and every path under it for a deleted folder, is pruned from
   the assignments (`tab-tags §6`).
3. The tag definition stays, even when that note was its last carrier: the tag is
   still listed in the submenu, still assignable, and still deletable from
   `Delete tag ▸` or from the Tags view (§4.4, §4.15, §4.11).

### 4.8 Open the same note in two sessions

1. The note is tagged in the active session's strip.
2. The owner switches to another session that also holds the note.
3. Its tab carries the same colour there, and the Tabs view shows one row for it
   with the same colour. One path, one assignment (`tab-tags §1` D1).
4. Re-tagging the note from either session changes it in both, because the change
   is on the path, not on the tab.

### 4.9 Use a second device

1. The owner tags a note on device A. The write goes to `/api/workspace-state`
   with the state A started from (`sessions.md` §17.2).
2. Device B's next poll (≤ 3 s while visible) returns the new state and adopts it;
   the tab and row repaint with no reload (`tab-tags §8` row 1;
   `sessions.md` §17.4).
3. B's active session, active tab and scroll position do not change: a remote tag
   is a repaint, not a navigation (`sessions.md` §17.5, S3).
4. If B tags a different note in the same interval, both tags survive: the merge
   is per path (`tab-tags §5`).
5. If both tag the *same* note differently, both converge on the write the server
   accepted last for that path (`tab-tags §8` row 2; `sessions.md` §17.11).

### 4.10 Open on a phone

1. The phone has no tab strip (`product/mobile.md` §2.2).
2. The owner opens the drawer and the Tabs view. Every open file's row shows its
   tag mark, painted from the same assignment (`tab-tags §7`;
   `ui/tabs-view.md` §8).
3. The colours are as fresh as the drawer's catch-up read: the phone runs no poll
   and makes one conditional read when the drawer opens (`sessions.md` §17.4,
   AC73). A tag changed elsewhere shows at the next drawer open, not before.
4. There is no way to set or clear a tag **on a note** on the phone: `Tag ▸` is
   omitted from every note and tab menu and the strip does not exist
   (`tab-tags §7`). Accepted limit (§7). The tag **set** is managed on the phone
   from the Tags view (§4.18, §6 R5).

### 4.11 Edge cases

| Situation | What the owner sees | Rule / origin |
|---|---|---|
| A tag whose last carrier was cleared or deleted | The tag stays in the submenu and still counts against the 24. It is deletable from `Delete tag ▸`, or from the Tags view (§4.15), so a tag no note carries can never become undeletable | §4.4(6); `tab-tags §1` D7, §6 |
| Device A deletes a tag while device B assigns a note to it | Both writes are accepted, then the server reconciles the merged state: the definition and the new assignment both go, and no dangling `tabTags` entry is stored. B's tab shows no colour on its next poll, and a later `New tag…` with the same name does not bring the old assignment back | `tab-tags §5.3`, §8 |

### 4.12 Open the Tags view

The view is a manager for the set: its rows are tags, not notes (§6 R5). It
changes no assignment in any flow below.

1. The view is the tenth activity-bar view, id `tags`, registered between `tabs`
   and `outline` (`ui/tags-view.md` §10.3). The bar's order, visibility and the
   owner's saved order stay with `ui/activity-bar-order.md` and
   `ui/side-panel-views.md` §1.
2. Opening it lists every defined tag in stored order, one row per tag: colour
   swatch, name, and count. Rows do not reorder on their own — stored order is
   the order, a new tag appends at the end, and a rename keeps its position
   (`tab-tags §3`).
3. The count is the length of that tag's `paths` from
   `NB.tags.entries(known)` ("Tag count", §3), so it always equals the expanded
   list. A tag no tree-known note carries is listed with `0` (§4.19).
4. The view reads the model. It fetches nothing, so it has no load error of its
   own; a peer's change arrives as `tags:changed` and re-renders the list (§4.19).
5. With no tag defined the list is empty and the view shows its empty block,
   beside the `+`. The copy is the UI doc's.
6. Reading the list, expanding a row or opening a note changes nothing and
   writes nothing.

### 4.13 Rename a tag

1. Row menu → `Rename…`. The name prompt opens with the current spelling
   prefilled.
2. The typed name is trimmed. An empty name, or a cancelled prompt, ends the
   flow: no change, no write, no notice.
3. A name over 24 characters is truncated to 24, the create rule
   (`tab-tags §2` `TAG_NAME_MAX`).
4. The name after trimming and truncation is compared case-insensitively
   (§3 "Tag name identity"):

   | Typed name | Outcome |
   |---|---|
   | the same spelling | no-op: `ok`, no write, no `tags:changed`, the row is unchanged |
   | a different case of the tag's own name | allowed: the stored spelling is rewritten |
   | the name of another tag, in any case, including a name produced by the truncation | refused: `name_taken`, with the `tags:notice` message `That tag already exists.`; nothing changes |
   | a name no other tag holds | the rename proceeds |

5. The rename is one change: the definition keeps its colour and its stored
   position, and every note carrying the tag follows. No assignment is added,
   dropped or re-pointed to another tag, and `tabTags` holds the same number of
   entries before and after.
6. One debounced write and one `tags:changed`. Every surface shows the new
   spelling at once; a second device follows on its next poll (`tab-tags §3`,
   §8).
7. A rename that would push `JSON.stringify({tabTags, tagColors})` past
   `TAG_STATE_MAX` is refused with `state_full` and changes nothing. A rename
   that shrinks or holds the state still succeeds at the same moment
   (`tab-tags §2`).
8. If the tag's note list was expanded, it stays open under the new spelling:
   the view follows the name it returned. A rename that arrives from another
   device leaves nothing expanded, because the key it held no longer matches
   (§4.19, `ui/tags-view.md` §5).
9. `Tag ▸` gains no rename row: the manager is the only entry point (§6 R6).

### 4.14 Re-colour from the view

1. Row menu → `Colour ▸` opens the twelve swatches with the tag's current id
   marked.
2. Picking a different id is §4.5 from a second entry point: the definition
   changes, every note carrying the tag repaints, `tabTags` is identical, and
   exactly one write follows.
3. Picking the current id is a no-op and writes nothing.
4. There is no confirm step: a colour is not destructive, and the current id is
   marked in the list.

### 4.15 Delete from the view

1. Row menu → `Delete`. There is no confirm dialog: the pick is the
   confirmation (§6 R2).
2. The definition and every assignment go in one write (`tab-tags §6`
   `deleteTag`). Every tab and Tabs view row carrying the tag loses the colour
   at once; every other device on its next poll.
3. The row leaves the list. Other tags keep their order, their names and their
   counts; the tag's bytes leave `TAG_STATE_MAX`, and its colour id is free for
   a new tag (`tab-tags §1` D7).
4. A zero-count tag is deleted by the same one step. This is the second entry
   point beside `Delete tag ▸`, and the only one that needs no open file tab
   (§1.3, §4.4(6)).
5. There is no undo. Recovery is creating the tag again and re-applying it note
   by note (§7).
6. If a peer has already deleted the tag, the pick returns `missing_tag` with a
   notice and writes nothing (§4.19).

### 4.16 Create a tag with no notes

1. The header's `+` is the entry point. It stays enabled at 24: the cap is
   `NB.tags`'s to refuse, at step 5, so the refusal lands with the create and
   `tags.js` owns the message (`tab-tags §2` `TAG_MAX_COUNT`; `ui/tags-view.md`
   §3, §6.4).
2. The name prompt opens. The typed name is trimmed; an empty name or a
   cancelled prompt ends the flow with nothing written.
3. A name over 24 characters is truncated to 24.
4. A name matching an existing tag, ignoring case, is refused with `name_taken`
   — the notice `That tag already exists.` — and no colour step opens. Create
   here has no note to apply the existing tag to, so reuse is not an outcome;
   `Tag ▸`'s reuse rule is unchanged (§6 R4).
5. Otherwise a second step lists the twelve colour ids by their swatches and
   `Custom…`. The pick creates the definition, appended at the end of stored order,
   with count `0`, and assigns it to no note. With 24 tags already defined, this pick is what is
   refused: `tag_full`, a notice naming 24, no definition, no write.
6. Cancelling at the colour step creates nothing and writes nothing.
7. One definition, one write, one `tags:changed`.

### 4.17 Expand a row and open a note

1. Activating the row's disclosure — a click on desktop, a tap on a phone —
   expands the row in place; activating it again collapses it.
2. The expanded list holds one line per note carrying the tag, each showing the
   note's base name, ordered by that name case-insensitively with ties broken by
   full path (`ui/tags-view.md` §5). Only one tag is expanded at a time:
   expanding a second collapses the first (§6 A3).
3. Only tree-known paths are listed, so the list matches the row's count
   (§4.19, §6 A4).
4. Activating a note opens it as a tab in the active session, the open path
   every list uses. On a phone the drawer closes after the activation, the same
   rule as the Tabs view (`ui/tabs-view.md` §8).
5. Opening a note is not a mutation: no tag changes and no state write follows.
6. Expanding is not a mutation either, and it works on a read-only page (§4.18).
7. The expanded list scrolls. There is no paging, no "show more" and no row cap
   (§3 limits, §6 A3).

### 4.18 Read-only and phone

| Gate | The Tags view |
|---|---|
| **Read-only page** (`NB.pageRole() !== "admin"`, `tab-tags §7`) | `+` is **hidden**, not disabled: a control that cannot work is not shown. Each row menu still opens, with `Rename…`, `Colour ▸` and `Delete` disabled and titled "Read-only: tags can’t be changed.". Rows expand and a note opens. A mutation attempted through the model returns `read_only` and writes nothing |
| **Phone** (`NB.mobile.isOn()`) | The view is a **More** row until the owner promotes it past slot six (`ui/mobile-more-sheet.md` §1.1–1.2). A tap expands a row. The row menu opens from a **kebab button** in the row, because iOS fires no `contextmenu`. `+` is present, and the three row items work: the set is created, renamed, re-coloured and deleted here. A note opens and the drawer closes. **A note still cannot be tagged**: no note or tab menu carries `Tag ▸` (§4.10, §6 R1; `tab-tags §8`) |

The phone is the one place where the manager and a note differ: the set is
manageable there, a note's tag is not (§6 R1, R5). The kebab's size, position
and hit area are the UI doc's decision.

### 4.19 Edge cases: the Tags view

| Situation | What the owner sees | Rule / origin |
|---|---|---|
| A tag whose last note was cleared or deleted | Still listed, count `0`, at its stored position. Expanding shows `No notes carry this tag.` and no note rows. Deletable in one step | §4.7, §4.15(4); `ui/tags-view.md` §5; `tab-tags §1` D7 |
| A peer renames a tag while the view is open | On `tags:changed` the list re-renders under the new spelling at the same position with the same count and colour; that tag's expanded list closes; this device writes nothing | `tab-tags §3` `tags:changed`, §7; §4.13(8) |
| A peer deletes the tag whose notes are expanded | The row and its list leave the view, and the colour leaves this device's tabs and Tabs rows. Focus moves to the next row, else the previous, else the header's `+`, else the list container | `ui/tabs-view.md` §7 (the announce-on-close shape); `tab-tags §6` `deleteTag` |
| A peer deletes a tag while its row menu is open | The open menu keeps the list it opened with; picking the vanished tag returns `missing_tag`, fires a notice and writes nothing; reopening shows the row gone | `tab-tags §3` result codes; AC23 (the same shape on the tab menu) |
| A peer deletes a tag this device is renaming | The rename returns `missing_tag`, fires a notice and writes nothing; the list no longer holds the row | `tab-tags §3` |
| 24 tags defined | `+` stays enabled; a create reaches the colour pick and is refused there with the notice naming 24; nothing is created and no write follows. Renaming and deleting still work at the cap | §4.16(5); `tab-tags §2` `TAG_MAX_COUNT` |
| A `tabTags` path the tree does not know — deleted outside the app | Neither counted nor listed: `entries(known)` drops it, so the count equals the list. The entry leaves the state at the next boot prune, silently. An empty tree means "not loaded", and then nothing is filtered: a boot with no tree lists and counts what is stored | `tab-tags §3` `entries(known)`, §6 (boot prune), §1 D5; AC19 |
| A tag carried by 500 notes | Count `500`; the expanded list holds all 500 lines and scrolls, with no paging, no "show more" and no truncation notice | §3 limits; `tab-tags §2` `TAG_ASSIGN_MAX`; §6 A3 |
| The state is at `TAG_STATE_MAX` | A rename, create or re-colour that would grow it is refused `state_full` with a notice naming the budget and changes nothing; a delete or a shorter rename still succeeds | `tab-tags §2` `TAG_STATE_MAX`, §3 |
| A truncated rename name collides | Refused the same way as any collision: `name_taken`, the notice `That tag already exists.`, and nothing changes | §4.13(3)–(4); `tab-tags §2` `TAG_NAME_MAX`, §3 |
| `tags.js` missing from the cache (an old service worker) | The view shows its empty state, `+` is hidden, and no console error is raised | `ui/tags-view.md` §3, §11; `tab-tags §8` row 6 |

---

## 5. Acceptance criteria

Every criterion is observable from the UI or the API. `data-tag-color` is the tab
and row attribute named in `tab-tags §7`; "no reload" means the boot marker on
`window` is unchanged. The Tags view's rows are read back from the model with
`NB.tags.entries(known)` (`tab-tags §3`), and a tag's count is the length of that
row's `paths`, so no criterion needs a DOM scrape.

**Create and apply**

1. **AC1** — A file tab's menu carries `Tag ▸` immediately after Pin/Unpin; a
    special tab's menu carries no tag item. *Observe:* the menu item list on
    `notes/a.md` and on `§graph`. *Proof:* `tab-tags §7`, `ui/tab-bar.md` §5.5,
    browser test (`tab-tags §9`).
2. **AC2** — The submenu lists every tag by name with its colour swatch in stored
    order — the note's current tag marked `Current` in its stored position, never
    hoisted — then **Tag colour ▸**, **New tag…**, **Clear tag** and
    **Delete tag ▸**. On an untagged note **Tag colour ▸** and **Clear tag** are
    disabled with the reason "This tab has no tag"; **Delete tag ▸** stays enabled
    while any tag is defined. *Observe:* submenu rows, swatch ids, item order, the
    `Current` marker's position with three or more tags defined, and the per-row
    enabled state on a tagged and an untagged note. *Proof:* `tab-tags §3` (stored
    order), §7; `ui/tab-bar.md` §5.5.1; §6 R2, R3.
3. **AC3** — `New tag…` asks for a name, then for one of the twelve colours; picking
    a colour colours the tab and the note's Tabs view row at once, with no
    reload, and one workspace-state write follows. *Observe:* `data-tag-color` on
    the tab and the row, the POST body's `tabTags` / `tagColors`. *Proof:*
    `tab-tags §3`, §7.
4. **AC4** — A whitespace-only name, and a cancelled prompt, create nothing and
    open no colour step; no write is issued. *Observe:* submenu tag count, network
    log. *Proof:* `tab-tags §2` (`TAG_NAME_MAX` rule: trimmed).
5. **AC5** — A 30-character name is stored as its first 24 characters; the
    submenu shows 24. *Observe:* submenu label length, `tagColors` after reload.
    *Proof:* `tab-tags §2` `TAG_NAME_MAX`.
6. **AC6** — Typing the name of an existing tag applies it: `tagColors` keeps its
    size and the note takes that tag's existing colour. *Observe:* `tagColors`
    count before and after, the tab colour. *Proof:* `tab-tags §1` D3.
7. **AC7** — Two notes carrying the same tag show the same `data-tag-color`;
    re-tagging one of them leaves the other's colour unchanged. *Observe:* both
    tabs and both rows. *Proof:* `tab-tags §1` D3.
8. **AC8** — Applying a second tag to a tagged note replaces the first: exactly
    one `tabTags` entry for that path, and the old colour is gone from the tab and
    the row. *Observe:* `tabTags` after the write, both surfaces. *Proof:*
    `tab-tags §1` D1, §3.
9. **AC9** — No surface other than a file tab offers a tag: a special tab
    (`§graph`, `§sessions`, `§search`), a folder row, a search result, a session
    row, a bookmark row and the Sessions page offer none, and
    `NB.tags.assign("§graph", "x")` returns `{ ok: false, code: "special_path" }`
    with no entry created.
    *Observe:* each menu's items, the return value, `tabTags`. *Proof:*
    `tab-tags §1` D6, §10, DOM test `assign` (`tab-tags §9`).
10. **AC10** — A tagged note shows its colour on the strip tab and on its Tabs view
    row, and the two always agree; both accessible names carry `, tag {name}`, so
    the tag is identifiable by name and not by colour alone. *Observe:* both
    `data-tag-color` values before and after a re-tag, both accessible names.
    *Proof:* `tab-tags §7`; `ui/tab-bar.md` §7.2, `ui/tabs-view.md` §7; §6 A2.

**Clear**

11. **AC11** — **Clear tag** removes only that note's assignment: the colour goes
    from the tab and the row, the tag stays in the submenu, keeps its colour on
    other notes, and the state survives a reload with `tagColors` unchanged.
    *Observe:* both surfaces, submenu, `tagColors` after reload. *Proof:*
    `tab-tags §3` `clear()`, §6.

**Caps**

12. **AC12** — With 24 tags defined, `New tag…` with a 25th name returns
    `code: "tag_full"`; `tags:notice` fires with a message naming 24; no
    definition is created, the note keeps the tag it had, and no state write
    follows. *Observe:* the model's return code, the notice text, the submenu tag
    count 24, the note's colour, the network log. *Proof:* `tab-tags §2`
    `TAG_MAX_COUNT`, §3 result codes and `tags:notice`, §9 DOM test.
13. **AC13** — With 500 tagged paths, assigning a tag to a 501st note returns
    `code: "assign_full"` with a notice naming 500 and leaves that note untagged;
    re-tagging or clearing an already-tagged note still works. *Observe:* the
    return code, the notice text, `tabTags` size 500, the 501st tab uncoloured,
    one successful re-tag and one successful clear. *Proof:* `tab-tags §2`
    `TAG_ASSIGN_MAX`, §3 result codes, §9 DOM test.

**Delete a tag**

14. **AC14** — `Tag ▸` carries `Delete tag ▸`, whose flyout lists every defined tag
    with its swatch in stored order, on a tagged note and on an untagged one alike;
    the item is disabled only when no tag is defined at all. Picking a tag removes
    its definition and every assignment in one write, with no second dialog: every
    tab and Tabs view row that carried it loses the colour at once, a second device
    loses it within 5 s, a reload keeps it gone, and other tags are untouched.
    *Observe:* the item's enabled state with 0 and with 1+ tags defined, the
    flyout's rows and order, every surface on both devices, `tabTags` /
    `tagColors` after reload, and the absence of any confirm dialog. *Proof:*
    `tab-tags §6` `deleteTag`, §1 D7, §7 (the `Delete tag ▸` flyout), §9 DOM
    delete; §6 R2.
15. **AC15** — A tag whose last note was cleared is still listed, still assignable,
    and still deletable from `Delete tag ▸` even though no note carries it; after
    deletion it is absent from `tagColors` and from every device. *Observe:* the
    submenu and the flyout with a zero-carrier tag, both devices' state after the
    delete. *Proof:* §4.11 row 1; `tab-tags §1` D7, §6, §9 DOM delete row.

**Rename, move, delete**

16. **AC16** — An in-app file rename carries the colour to the new path on the
    tab and the row, with no reload, and leaves no entry for the old path after a
    reload. *Observe:* both surfaces, `tabTags` before and after.
    *Proof:* `tab-tags §6` `rekey`; `file:moved` DOM test.
17. **AC17** — Renaming or moving a folder, and a multi-item move, re-key every
    tagged note under it, and the maps keep their stored order. *Observe:*
    `data-tag-color` on the moved tabs, `JSON.stringify(tabTags)` order.
    *Proof:* `tab-tags §6`, §9 DOM test.
18. **AC18** — An in-app delete prunes the path (and its children for a folder)
    on `file:deleted`; the tag definition stays. *Observe:* `tabTags` after the
    event and after a reload, submenu still lists the tag. *Proof:* `tab-tags §6`,
    §9 DOM test.
19. **AC19** — A note renamed outside the app comes back untagged at the next
    boot, with no colour on the old or the new path and no visible orphan before
    that. *Observe:* the tab and row after a reload. *Proof:* `tab-tags §1` D5,
    §6 (boot prune), §8 last row.

**Cross-device**

20. **AC20** — A tag set on device A appears on device B within 5 s with no
    reload, and B's active session, active tab and scroll offset are unchanged.
    *Observe:* `data-tag-color` on B's tab and row, B's active tab, active session
    and `scrollTop` before and after; the poll request and its 200. *Proof:*
    `tab-tags §5`, §8 row 1; `sessions.md` §17.4, §17.5 step 1 and S3; pytest row
    "peer added a path, client did not touch the map" (`tab-tags §5.4`).
21. **AC21** — A and B tag two different notes in the same interval; both tags
    survive on both devices. *Observe:* `tabTags` on both after one poll.
    *Proof:* `tab-tags §5.2` known-base row, §5.4 pytest rows "peer added a path,
    client did not touch the map" and "client deleted a path".
22. **AC22** — A and B tag the same note differently; both converge on the write
    the server accepted last, and no third value appears. *Observe:* both tabs
    after two polls, the server state. *Proof:* `tab-tags §5.2` known-base row,
    §5.4 pytest row "both changed the same path differently", §8 row 2;
    `sessions.md` §17.11.
23. **AC23** — A peer's tag arriving while this tab's menu is open repaints the
    tab at once; the open menu keeps the list it opened with; reopening shows the
    new tag. *Observe:* the tab's `data-tag-color` changes while the menu is still
    open, the open menu's row list is byte-identical, and the reopened menu holds
    the new row. *Proof:* `tab-tags §7` (`tags:changed` re-render), §8 row 1; the
    DOM `render` row asserts the repaint (`tab-tags §9`).
24. **AC24** — A remote state carrying tags is adopted without being wiped or
    republished: after the apply, `tabTags` on this device equals the server's and
    no state write follows. *Observe:* `NB.tags.get()`, network log. *Proof:*
    `tab-tags §4`, §9 DOM test "adopt with tags".
25. **AC25** — A client whose `base` carries no tag key and whose `state` omits it
    (a page loaded before this change) POSTs against a stored state that has both
    maps: the response's `state` still holds the peer's `tabTags` and `tagColors`,
    and a following GET returns the same. This is a server-merge assertion; no
    boot write is involved. *Observe:* the POST response's `state` and the next
    GET's `state`. *Proof:* `tab-tags §5.1` (the verbatim fast path is removed),
    §5.4 pytest rows "`base == stored`, incoming omits the maps" and "key missing
    from `incoming`".
26. **AC26** — Reloading a page whose stored workspace state has no tag keys, with
    no user action, issues no state write and preserves the stored order of both
    maps on the next real write: `workspaceStateRev` is identical before and after,
    including on the first boot after the upgrade. *Observe:* `workspaceStateRev`
    and the network log across a reload, then `JSON.stringify(tabTags)` /
    `JSON.stringify(tagColors)` after one deliberate change. *Proof:* `tab-tags §4`
    (`stateKey` materialises the default for a missing key), §3 (order preserved).

**Robustness**

27. **AC27** — A hand-edited state with a non-object map, a non-string value, an
    unknown colour id, or an assignment naming no definition boots without error:
    the invalid entries are dropped and every valid tag survives. *Observe:*
    `NB.tags.get()`, the strip, the console. *Proof:* `tab-tags §2` last rule,
    §3 `set()`, §8.
28. **AC28** — With `tags.js` absent (old precache), the app boots, tabs render
    uncoloured, no tag item appears in any menu, and no console error is raised.
    *Observe:* boot, tab faces, menu items, console. *Proof:* `tab-tags §3`
    guards, §3 render listeners, §8 row 6.
29. **AC29** — With the workspace state at `WORKSPACE_STATE_MAX_BYTES`, a tag
    change makes the POST return 400 `state_too_large`, measured on the merged
    result rather than the raw body; the colour is visible until a reload, then the
    note is untagged, and opening and saving notes still work. *Observe:* the
    response status and code, both surfaces before and after reload, the next
    successful note save. *Proof:* `tab-tags §5.1` (the cap now runs on the merged
    state), §5.4 pytest row "merged result over `WORKSPACE_STATE_MAX_BYTES`", §8
    cap row.
30. **AC30** — Signed in as a viewer, tags still paint on tabs and rows, but the
    whole `Tag ▸` item is disabled with the reason "Read-only: tags can’t be
    changed." on every file tab, and a direct `NB.tags.assign` returns `ok: false`
    and changes nothing: no colour appears, no `tags:changed` fires, and no
    `POST /api/workspace-state` is issued — nothing is applied, so nothing is
    reverted, and the same colours are present after a reload. *Observe:* the
    item's disabled state and title, the model's return object, the tab face, the
    network log, the state after reload. *Proof:* `tab-tags §7` read-only row, §8
    row "A viewer applies a tag", §9 DOM "read-only".

**Phone and sessions**

31. **AC31** — On a phone (`NB.mobile.isOn()`), no menu produced anywhere carries
    a `Tag ▸` item — the tab strip does not exist and the Tabs view row's own menu
    is the same list, so the item is absent from it too. The drawer's Tabs view
    still paints each row's tag mark, and a colour set on the desktop after the
    last drawer open appears on the next drawer open. *Observe:* the tag items in a
    file path's `tabMenuItems` list on a phone shell and in the Tabs view row's
    menu — none; the rows' marks; the drawer's catch-up request. *Proof:*
    `tab-tags §7` phone row, §8 row "A phone is the only client";
    `ui/tabs-view.md` §8; `sessions.md` §17.4, AC73; §4.10.
32. **AC32** — A note open in two sessions shows one colour, on each session's tab
    and on its single Tabs view row. *Observe:* both strips in turn, the row.
    *Proof:* `tab-tags §1` D1.

**Re-colour and name matching**

33. **AC33** — On a tagged note, `Tag colour ▸` opens the twelve swatches with the
    tag's current colour marked. Picking a different id repaints every note
    carrying that tag, on the strip and in the Tabs view, here at once and on a
    second device within 5 s; `tabTags` is unchanged, `tagColors` holds the new id,
    exactly one state write is issued, and picking the current colour writes
    nothing. *Observe:* the submenu's marked swatch, every carrier's
    `data-tag-color` on both devices, the two maps and the network log before and
    after. *Proof:* §4.5; §6 R3; `tab-tags §3`, §5.
34. **AC34** — With a tag `finance` defined, `New tag…` with `Finance` applies the
    existing `finance` tag with its colour: `tagColors` keeps its size, no second
    key exists, no colour step opens, and the submenu shows the stored spelling.
    *Observe:* `tagColors` before and after, the note's colour, the submenu label.
    *Proof:* §4.1 step 6; §3 "Tag name identity"; §6 R4; `tab-tags §2` name
    identity.
35. **AC35** — With the tag state one entry short of `TAG_STATE_MAX`, a change that
    would push `JSON.stringify({tabTags, tagColors})` past 12 KiB returns
    `code: "state_full"`, and `tags:notice` fires with a message naming the budget:
    both maps are byte-identical, the tab keeps its colour, and no state write
    follows. A shrink — clearing an assignment or deleting a tag — still succeeds
    at the same moment. *Observe:* the return code, the notice text, both maps
    before and after, the tab's `data-tag-color`, the network log, then one
    successful clear. *Proof:* `tab-tags §2` `TAG_STATE_MAX`, §3 result codes and
    `tags:notice`, §9 DOM `assign` row (the state-budget overflow is refused with
    `tags:notice`).

**The Tags view — the manager**

36. **AC36** — With `finance` defined and carried by three notes, `Rename…` to
    `money` rewrites the definition and all three assignments in one write:
    `tagColors` holds one key `money`, with `finance`'s colour, at the same stored
    position; `tabTags` holds the same number of entries and every one of the
    three paths maps to `money`; all three tabs and Tabs view rows keep their
    colour; every surface shows `money` at once with no reload, and a second
    device within 5 s; if the tag's note list was expanded it stays open under
    the new spelling. *Observe:* `NB.tags.get()` before and after,
    `JSON.stringify(tagColors)` key order, the POST body and its count, the three
    tabs' `data-tag-color` and `data-tag` on both devices, the expanded list's
    label. *Proof:* §4.13(1)–(6), (8); §6 R6; `tab-tags §3` `renameTag`, §8 row
    1; `ui/tags-view.md` §5; AC16 (the same follow-the-path rule).
37. **AC37** — With `finance` and `money` defined, renaming `finance` to `Money`
    is refused: `ok: false` with `code: "name_taken"`, one `tags:notice` whose
    message is exactly `That tag already exists.`, `tagColors` and `tabTags`
    byte-identical, the tabs' colours unchanged, no colour step, and no state
    write. *Observe:* the return object, the notice text, the notice count (one),
    both maps, the tabs, the network log. *Proof:* §4.13(4); §6 R4, R6;
    `tab-tags §3` (`name_taken`), §7 (`tags:notice`); `ui/tags-view.md` §6.2.
38. **AC38** — Renaming `finance` to `Finance` succeeds: `tagColors` holds one key
    `Finance` and no `finance`, every assignment resolves to `Finance`, the colour
    and the row's position are unchanged, one write is issued, and the list shows
    `Finance`. *Observe:* `tagColors` keys and count, `tabTags` values, the row,
    the network log. *Proof:* §4.13(4)–(6); §3 "Tag name identity"; `tab-tags §3`.
39. **AC39** — Renaming `finance` to `finance`, or to ` finance `, is a no-op: no
    `tags:changed`, no state write, `workspaceStateRev` unchanged, and the row is
    unchanged. *Observe:* the event log, the network log, `workspaceStateRev`.
    *Proof:* §4.13(2), (4); `tab-tags §3` (`renameTag` no-op), §4 (`stateKey`).
40. **AC40** — The row menu's `Colour ▸` opens the twelve swatches with the tag's
    current id marked. Picking `blue` for a tag carried by three notes repaints
    all three on the strip and in the Tabs view at once, and on a second device
    within 5 s; `tabTags` is unchanged, `tagColors` holds `blue`, exactly one
    write is issued, and picking the current id writes nothing. *Observe:* the
    marked swatch, the carriers' `data-tag-color` on both devices, both maps, the
    network log. *Proof:* §4.14; §4.5; §6 R3; `tab-tags §3` `setColor`.
41. **AC41** — `Delete` on a tag carried by two notes removes the definition and
    both assignments in one write with no confirm dialog: the row leaves the
    list, the other rows keep their order and counts, every tab and Tabs row on
    this device loses the colour at once and a second device within 5 s, and a
    reload keeps it gone. `Delete` on a zero-count tag removes only the
    definition. *Observe:* the list, both maps before and after, the surfaces on
    both devices, the absence of any dialog node, the network log. *Proof:*
    §4.15; §6 R2, R5; `tab-tags §6` `deleteTag`, §1 D7.
42. **AC42** — A tag created from `+` appears in the list at once with count `0`
    and no colour on any tab; expanding it shows the view's empty line and no
    note rows; it is deletable in one step and leaves `tagColors` without it.
    *Observe:* the row and its count, the expanded list, the strip, `tagColors`
    after the delete. *Proof:* §4.16, §4.19 row 1; `tab-tags §2` (a definition
    exists independently of an assignment).
43. **AC43** — Expanding a row lists exactly the notes carrying that tag, one line
    per path, showing the base name, ordered by base name case-insensitively with
    ties by full path; expanding a second row collapses the first; activating a
    note opens it as a tab in the active session with the tag's colour on that tab
    and on its Tabs view row; neither action writes state. *Observe:* the expanded
    lines against `tabTags`, their order, the first row's `aria-expanded` after the
    second is opened, the new tab, the network log. *Proof:* §4.17; §6 A3;
    `ui/tags-view.md` §5; `tab-tags §7`.
44. **AC44** — Signed in as a viewer, the Tags view shows no `+`; each row menu
    opens with `Rename…`, `Colour ▸` and `Delete` disabled and titled "Read-only:
    tags can’t be changed."; rows still expand and a note still opens;
    `NB.tags.renameTag(...)` returns `ok: false` with `read_only`, no
    `tags:changed` fires, and no `POST /api/workspace-state` is issued.
    *Observe:* the `+`'s absence, the items' disabled state and title, the
    expansion, the return object, the event and network logs. *Proof:* §4.18;
    §6 A1; `tab-tags §7` read-only row, §9 DOM "read-only".
45. **AC45** — On a phone, both halves hold. **One:** the tag set is manageable
    from the Tags view — a More row by default, a rail slot only after the owner
    promotes it past slot six; a tap expands a row; the row menu opens from the
    kebab button with `Rename…`, `Colour ▸` and `Delete` enabled and no
    `contextmenu`; `+` is present, and a create, a rename, a re-colour and a
    delete each take effect. **Two:** no note can be tagged — no note or tab menu
    carries a `Tag ▸` item, and the strip and the Tabs-view row menu carry no tag
    action. A note tap opens the note and closes the drawer. *Observe:* the More
    sheet's rows, the rail after promoting, the kebab, the expanded line, each of
    the four mutations, any note's and any tab's menu items, the drawer state.
    *Proof:* §4.18; `ui/mobile-more-sheet.md` §1.1–1.2; `ui/tabs-view.md` §8;
    `tab-tags §7`, §8; §6 R1, R5.
46. **AC46** — With 24 tags defined, `+` stays enabled and a create — name, then
    colour — is refused at the pick with `code: "tag_full"` and a `tags:notice`
    naming 24; `tagColors` keeps 24 keys, no definition is created and no write
    follows; a rename and a delete still succeed at the cap. *Observe:* the `+`'s
    enabled state, the return code, the notice text, `tagColors` size, the network
    log, then one successful rename and one successful delete. *Proof:* §4.16(1),
    (5), §4.19 row 6; `tab-tags §2` `TAG_MAX_COUNT`, §3 `tags:notice`;
    `ui/tags-view.md` §3, §11; AC12 (the menu's refusal).
47. **AC47** — A tag carried by 500 notes shows count `500`; its expanded list
    holds all 500 note lines, scrolls, and offers no paging control, no "show
    more" and no truncation notice; the last line opens its note. *Observe:* the
    count, the expanded line count, the scroll height, the absence of a paging
    control, the opened note. *Proof:* §4.17(7), §4.19 row 8; `tab-tags §2`
    `TAG_ASSIGN_MAX`; §6 A3.
48. **AC48** — With the view open and a tag expanded, a peer renames it: within
    5 s the row shows the new spelling at the same position with the same count
    and colour, the expanded list closes, this device issues no state write, and
    focus returns to the same row under its new spelling, not to the page body.
    *Observe:* the row's label and position, the expansion, the network log,
    `document.activeElement`. *Proof:* §4.19 row 2; `tab-tags §3` `tags:changed`,
    §7 re-render; `ui/tabs-view.md` §7 (a re-render must not steal focus).
49. **AC49** — A peer deletes the tag whose notes are expanded: the row and its
    list leave the view within 5 s, the colour leaves this device's tabs and Tabs
    rows, focus moves to the next row, else the previous row, else the header's
    `+`, else the list container, this device writes nothing, and no console
    error is raised. With a row menu open on that tag instead, picking it returns
    `missing_tag`, fires a notice and writes nothing. *Observe:* the list, the
    surfaces, `document.activeElement` after the row is deleted from each of the
    four positions, the network and console logs, then the menu pick's return
    object. *Proof:* §4.19 rows 3–4; `tab-tags §3` result codes, §6 `deleteTag`.
50. **AC50** — A `tabTags` entry whose path is absent from the tree is neither
    counted nor listed, because the count is the length of `entries(known)`'s
    `paths`: with two in-tree carriers and one stale path the row reads `2` and
    expands to two lines; after the next boot the stale entry is pruned from
    `tabTags` and the row still reads `2`. With an empty tree — "not loaded" —
    nothing is filtered, so the row reads `3` again until the tree arrives.
    *Observe:* `NB.tags.entries(known)`, the count and the expanded lines before
    and after the reload, and both again with an empty tree. *Proof:* §4.19
    row 7; §6 A4; `tab-tags §3` `entries(known)`, §6 (boot prune), §1 D5; AC19.
51. **AC51** — Creating a tag opens one dialog with a name field and the twelve
    colours, from both the tab menu and the Tags view's `+`: one form, one
    submit, no second window. *Observe:* `#tag-dialog` visible, `#tag-name`
    focused, twelve radios under `Colour`, the primary reading `Create`; nothing
    is written until the submit. *Proof:* `ui/tag-dialog.md` AC2/AC4;
    `tests/dom/test_dom.js`.
52. **AC52** — A refused create keeps the dialog open with the typed name and
    the model's own sentence in the inline error; the colour stays as chosen.
    *Observe:* submit a name that already exists: `#tag-error` reads `That tag
    already exists.`, `#tag-name` still holds the typed text, neither map
    changed. *Proof:* `ui/tag-dialog.md` AC6; `tab-tags §3` `messageFor`;
    `tests/dom/test_dom.js`.
53. **AC53** — `Rename…` opens the same dialog in edit mode with the current
    spelling and colour; saving a changed name and a changed colour lands both
    in one visit. *Observe:* title `Edit tag`, primary `Save`, the current name
    selected, the stored colour checked; after Save the key and the value are
    both new and every assignment follows. *Proof:* `ui/tag-dialog.md`
    AC3/AC5; `tests/dom/test_dom.js`.
54. **AC54** — The swatch-to-name gap is 8 px in the Tags row and the Tabs row:
    the swatch's `margin-right` is `var(--space-2)`, so the name edge is
    list 6 + row padding 10 + swatch 8 + gap 8 = 32. *Observe:* measured at
    1280, the distance from the swatch's right edge to the name's left edge on
    both lists. *Proof:* `ui/tags-view.md` §4.2; `style.css:10375`;
    `tests/browser/test_tabs_view_browser.js`.

---

## 6. Resolved decisions and assumptions

**Resolved decisions** — settled by the owner after the first draft. They are
written into the flows and criteria above; no open question remains.

| ID | Decision | Where it lands |
|---|---|---|
| **R1** | Tags are **view-only on a phone from a note**. The Tabs view row shows the tag mark; no note or tab menu carries `Tag ▸`, because the strip does not exist and iOS fires no `contextmenu`. The tag **set** is managed on a phone from the Tags view, whose row menu opens from a kebab button (**R5**). | §2.3, §4.10, §4.18, §7 accepted limits, AC31, AC45 |
| **R2** | Tag deletion is `Delete tag ▸` inside `Tag ▸`: a destructive flyout listing **every defined tag**, enabled whenever at least one tag exists. Picking a tag deletes its definition and every assignment on every note, so a tag no note carries can still be deleted. **The flyout row is the confirmation** — there is no second dialog. The Tags view's `Delete` row follows the same rule (§4.15). | §4.4, §4.11, §4.15, AC2, AC14, AC15, AC41, `tab-tags §7`, §7 accepted limits |
| **R3** | Re-colouring is in scope: `NB.tags.setColor(name, colorId)`, exposed as `Tag colour ▸` (twelve swatches) on a tagged note and as `Colour ▸` on a Tags view row. A re-colour repaints every note carrying the tag and changes no assignment, so D3's "one edit for every note" holds. | §2.1, §3, §4.5, §4.14, AC2, AC33, AC40 |
| **R4** | Tag names are **unique case-insensitively**. `New tag…` with `Finance` while `finance` exists applies the existing tag with its colour; a second `tagColors` key is never created. In the Tags view, where no note is being tagged, the same name is refused instead (§4.16(4)). | §3, §4.1 step 6, §4.16, AC34 |
| **R5** | The Tags view is a **manager: rows are tags, not notes.** It lists every defined tag with its count, and creates, renames, re-colours and deletes definitions. It never assigns, clears or changes a note's tag; assignment stays in the note's `Tag ▸` menu. On a phone the manager is reachable — a More row, a kebab for the row menu — while no note can be tagged there (R1). | §1.3, §2.1 (11–19), §4.12–§4.19, AC41–AC45, §7 |
| **R6** | **Rename is a first-class mutation**: `NB.tags.renameTag`, exposed as `Rename…` in the Tags view and nowhere else. It trims, truncates to 24, compares case-insensitively, allows a case-only change that rewrites the spelling, treats the same name as a no-op, and rewrites the definition and every assignment in one write. `Tag ▸` gains no rename row. | §3, §4.13, AC36–AC39, `tab-tags §3` |
| **R7** | Tag creation and rename are **one dialog**, not `prompt()` plus a colour menu. `#tag-dialog` carries the name, the twelve swatches and an inline error; the tab menu's `New tag…`, the view's `+` and the view's `Rename…` all open it. A refusal keeps the typed name. | §4.12-§4.16, AC11, AC12, AC15, AC51-AC53, `ui/tag-dialog.md` |
| **R8** | The swatch-to-name gap is **4 px** (`--space-1`), matching the bookmark row, in both the Tags row and the Tabs row. | AC54, `ui/tags-view.md` §4.2 |

**Assumptions** — taken to make the settled behaviour complete; each is written
into the flows and criteria above, and each can be reversed without changing the
shape of the feature.

- **A1 — A tag action is refused on a read-only page.** The whole `Tag ▸` item is
  disabled with the reason "Read-only: tags can’t be changed." and `NB.tags`
  refuses every mutation, because the only write path is admin-gated
  (`tab-tags §7`, §8). Nothing is applied, so nothing is reverted; the colours
  stay visible. In the Tags view the same state hides `+` and disables the
  mutating row items (§4.18).
- **A2 — The tag's name is reachable, not guessed.** The current tag is marked
  `Current` in the tab menu, and the tab's and the Tabs view row's accessible names
  both carry `, tag {name}` (`ui/tab-bar.md` §7.2, `ui/tabs-view.md` §7). Twelve
  colours for 24 tags means colour alone cannot identify a tag (`tab-tags §1` D3,
  D4). The pixels are the UI docs' decision.
- **A3 — The expanded note list scrolls; there is no paging.** One tag is
  expanded at a time; expanding a second collapses the first. The order is the
  note's base name, case-insensitively, ties by full path (`ui/tags-view.md` §5):
  the assignments' stored order is the order notes were tagged, which says nothing
  to the owner. A rename made here keeps the list open under the new spelling; a
  rename or delete from another device leaves nothing expanded (§4.13(8), §4.19).
- **A4 — The count and the expanded list use tree-known paths only.** The count
  is the length of the row's `paths` from `entries(known)`, so it always matches
  the list and a path the tree does not know is neither counted nor listed; the
  stale entry leaves at the next boot prune (`tab-tags §3`, §6). An empty tree
  means "not loaded", so nothing is filtered then. The alternative — counting the
  raw map — would show a count with no matching rows.

---

## 7. What is deliberately not built

| Not built | Consequence the owner lives with |
|---|---|
| Tag hierarchy, tag search, a per-tag page, a tag filter in the Search view, drag-to-tag | 24 flat names is the whole namespace. The Tags view is the only surface that lists the set; the tab menu keeps its delete flyout |
| Bulk actions by tag (tag all open, close by tag, select several rows) | One note at a time, one tag at a time |
| `Rename…` in the tab's `Tag ▸` menu | Rename exists in the Tags view only (§4.13, §6 R6); the tab menu keeps its shipped rows |
| A per-note tag override, or a second tag per note | One tag per note, everywhere |
| A tag editor, a colour picker, a free hex, or a Settings section for tags | Twelve ids; no user-defined colours |
| Tags on folders, sessions, special tabs, search results, the Sessions page, or the phone Home | Those surfaces never carry a tag, by design |
| A tag in the note file, its front matter, or a sidecar | The `.md` file stays plain Markdown, unchanged by tagging |
| Tag state across workspaces — a tag lives in the workspace state it was set in, and a workspace switch shows that workspace's tags only | The same note path in two workspaces can carry two different tags |
| Any tag action on a **note** on a phone (§6 R1) — `Tag ▸` is omitted from every note and tab menu | The drawer's Tabs view shows the mark. The Tags view manages the set, not the note (§6 R5) |
| Paging, a row cap or a search box in the expanded list | A tag carried by 500 notes scrolls as one long list (§4.19, §6 A3) |
| Undo for a tag delete, and a confirm dialog beyond the destructive pick (§6 R2) | The styled item is the only guard; a mis-click removes the tag from every note |

**Accepted limits that will be reported as bugs at some point.**

| Situation | What the owner sees |
|---|---|
| A note renamed outside the app | The tag is lost at the next boot, silently (`tab-tags §8` last row, D5). No dialog, no orphan colour |
| A note deleted outside the app | The colour disappears at the next boot, not at the delete moment (`tab-tags §6` D5) |
| Two devices tag the same note in the same interval | One colour survives; the other is silently replaced (`tab-tags §8` row 2) |
| A rename and an assignment race across two devices | Device A renames `finance` → `money` while B assigns a note to `finance`. The maps merge per key, so both definitions can survive with the assignments split between them. Nothing is lost and the state converges; rename again or delete one (`tab-tags §8`) |
| The tag state reaches 12 KiB | Further tags or assignments are refused with a notice naming the budget; the maps stay as they were and the app keeps working. Clearing and deleting still succeed (`TAG_STATE_MAX`, `tab-tags §2`) |
| The workspace state reaches 256 KiB | The whole write is refused by the server with 400 `state_too_large`; the tag is gone on reload and every other unsaved state change is lost with it (`tab-tags §5.1`, §8) |
| Two tags given the same colour | They are indistinguishable in the strip; only a name — in the menu, the Tags view row, or the Tabs view row — tells them apart (A2) |
| A phone user wants to tag a note | No menu on a phone carries a `Tag ▸` item; the item is omitted, not disabled (§6 R1, `tab-tags §7`). Tag on the desktop; the phone shows the result. The tag **set** can be managed there (§6 R5) |
| A tag's row is expanded and another device renames or deletes that tag | The expanded note list closes and has to be reopened (§4.13(8), §6 A3). A rename made in this view keeps it open |
| A tag is deleted by mistake | There is no undo and no second dialog: the destructive item acted immediately, from the row menu or the flyout (§6 R2). Recreate the tag and re-apply it note by note |
