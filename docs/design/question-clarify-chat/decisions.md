# Clarify chat beside a question card: agreed picture

Joe's pick (2026-12-21): **variant E**. A control in the question card's header opens a small collapsible chat column beside the card (a bottom sheet on a phone). What Joe types there goes to **the chat that asked**, which answers in the column and can reword or replace the card in place.

Joe's ask: "I do agree with the idea that it should be asked in the same chat ... maybe a little mini chat on the side that can be collapsed ... I could still just keep saying like, but I don't understand what XYZ means."

## Agreed pictures (E, built to these)

- `desktop-rest-rest.jpg`, `phone-rest-rest.jpg`: the card with the control in its header, column closed. Same place and look as Minimize (chat-bubble icon, left of it).
- `desktop-E-open.jpg`: column open at 340 px on the card's right edge. Header "Ask about this" with a close x, under it "Claude, in the chat that asked", the thread, and the card's own message field at the foot.
- `desktop-E-working.jpg`: Joe's message sent; the column shows a quiet "Claude is replying" line with a spinner. The card stays readable and answerable meanwhile.
- `desktop-E-updated.jpg`: Claude's reply is in the thread and the card shows the reworded question; a quiet "Claude reworded the question" line in the column marks it.
- `desktop-E-gone.jpg`: the asker has finished or been stopped: the thread stays, the field is disabled and says "The chat that asked has finished, so it cannot reply." The card and its answer path are untouched.
- `phone-E-open.jpg`: the column is a sheet rising from the bottom of the full-screen card (about 64 percent of it), with a grab bar.

## Decisions

- **Who answers:** the asking chat itself, never a read-only helper. Its answer arrives with the card it re-asks (one `ask_user_question` call with `replaces` and `clarify_reply`), so the thread and the reworded card land together.
- **Reword in place:** the new card carries `replaces: <old card id>`; the old card is retracted and the new one takes its place, with the thread carried over.
- **Gone:** a finished sub, an ended chat or a stopped sub is not woken for this. The column says so quietly and keeps the thread; the card's own answer path stays.
- **Quiet column:** no status words beyond the two lines pictured, no setting keys. The thread uses the chat's own message look.
- **A plain chat that merely went idle** (no child process) is woken by the message like any typed send.

## Ruled out (pictures not kept)

- **A, B, C** (first round): a private read-only helper chat, a new regular chat per question, and a read-only mini chat on the card. Joe prefers the asking chat itself.
- **D**: a helper that has read the card and the chat, answering in the column. A second brain that does not know what the asker meant.
- **F**: the helper's talk handed to the asker with a "Have Claude reword the question" button. Two steps where one will do.
