# Feed draft as one card: decisions

Agreed by Joe on 2026-12-18 (sub `feed-draft-one-card-mockup`, preview page slug `feed-draft-one-card`, variant B). The agreed pictures are the three PNGs in this folder, taken from that page's variant B with the real Feed card code:

- `B-1-as-it-arrives.png`: the draft card with Claude's note folded under a closed "1 update" line.
- `B-2-fold-opened.png`: the same card with the fold open: the draft's own update, then Claude's note.
- `B-3-after-edit.png`: the card after Joe's edit (v2, Copy and Check), the fold still closed under the editor.

Joe's words (2026-12-18): "I don't understand why we are separating this, why we have this as two feed cards. Let's mock up what it would look like if it was all in one feed card."

## Decided

- The draft card leads and keeps its own look; Claude's note sits in the card's existing "1 update" fold (variant B), D2845
- Rule: any `send_message` a chat sends in the same turn as its `write_draft` joins that draft's card; a draft written alone keeps its own card (pc-1861), D2846
- The daemon links the message to the draft when the message is stored (a field on the stored message row, same turn); every client only reads it, the Mac gets it through the mirror
- Claude is told a draft needs no separate pointer message; text that still says "Drafts panel" is reworded (drafts are Feed cards)
- Old stored messages without the link field render as today (one card each)

## Ruled out

- A: the note as a muted lead line inside the draft card
- C: the note dropped from the Feed and kept only in the chat
- Folding only messages that name the draft id
- Folding only the `answer` kind

## Notes on the pictures

- The pictures were taken before the sibling fix that hides Copy on a collapsed draft card until it is expanded (D2858): the Copy button under the clipped text in `B-1` and `B-2` is gone in the built card. The fold, its wording and its order are what the pictures fix.
- The mock fold (`B-2`) also drew the draft's own update above Claude's note. In the built card the fold holds only Claude's note: the draft's own wording is the card face, so it is not repeated, and the count reads "1 update" because the note is the only other member.
- The link is the turn the daemon stamps (`Registry::current_turn_gen`) on the `send_message` reply (`turn`) and on the draft (`turn`, first write). Equal turns in the same chat join; either side missing a turn draws two cards as before.
- The static page lacks the app's rule that hides the swipe tray, so the pictures are taken with it hidden. The note's own text still says "Drafts panel" in the pictures because it is the real note from that day.
