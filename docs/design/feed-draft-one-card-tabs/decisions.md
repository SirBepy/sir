# Feed draft and its same-turn note as ONE card with Draft and Note tabs (variant T)

Agreed by Joe on 2026-12-20 (decision D2958, a question card). It replaces variant B (the note in the card's "1 update" fold, pictures in
`docs/design/feed-draft-one-card/`), which Joe rejected ("i hate it"). Variant C (the draft alone, the note dropped) was offered with T and not picked.

## What Joe said

- 2026-12-18: "I don't understand why we are separating this, why we have this as two feed cards. Let's mock up what it would look like if it was all in one feed card, because I don't understand this."
- 2026-12-20: picked T on the card.

## The pictures

Real screenshots of the real Feed code on the real Tena Golem draft ("Software Sauna Flutter consultant role", its draft id `245bbdf9-9f19-46cc-8c5d-10c2392079f9`) and the
same-turn note "Draft ready, honest and short". The mock was drawn by turning the joined card's own "1 update" entry into the app's own `.fd-tab` pair, so
every size, colour and gap is the app's own.

| File | State |
| --- | --- |
| `d-closed-draft.png` | Desktop, closed card, Draft tab showing (the default) |
| `d-closed-note.png` | Desktop, closed card, Note tab showing |
| `d-open-draft.png` | Desktop, opened card on the Draft tab: the editor, Copy and the version row (this is the edit state) |
| `d-open-note.png` | Desktop, opened card on the Note tab |
| `p-closed-draft.png` | Phone (390 wide), closed, Draft tab |
| `p-closed-note.png` | Phone, closed, Note tab |
| `p-open-draft.png` | Phone, opened card on the Draft tab with the editor |

## Decided

- One Feed card holds the draft and the note Claude sent in the same turn; the Draft tab is the default and keeps Send, Check, Copy and the edit behavior exactly.
- The tab strip sits under the title row; Draft first, Note second, both the app's `.fd-tab` look. A tab press never opens or closes the card.
- The Note tab shows only Claude's words (the body of the message), with the draft's wording and buttons out of sight. The kind mark, title and Close/Reply actions stay.
- An unread cue (a small dot, never a count) sits on the Note tab until it has been opened once. It is not in the pictures, which were drawn before it.
- A note that carries a question, blocker, do_this, preview or reminder never joins; it stays its own card. A draft with no same-turn note, and an old draft or reply without the daemon's turn stamp, draw as before.
- More than one same-turn note: the tab reads "Notes", and the extra notes are in the pane.

## Ruled out

- B: the note inside the "1 update" fold.
- C: the draft alone with the note dropped.

## Limits

- No separate edit-state picture: the opened Draft tab is the editor.
- The unread dot lives in memory: after a reload it comes back for a note that was already read.
- A sub's stored note does not join: the join needs the daemon's turn stamp on the reply, which only a chat's own write carries.
