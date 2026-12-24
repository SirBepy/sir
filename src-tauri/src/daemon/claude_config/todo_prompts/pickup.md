# Picking up a todo

Pull the next planned todo, claim it and do it. Mechanics are in the format guide.

1. **Select.** Read `.claude/todos/PLAN.md` for the order and call `list_todos` for each todo's group and whether it is claimed. With a named id, that is the pick. With none, the first planned todo that is not claimed. A claim held by another chat is skipped. Nothing planned: list up to five unplanned ids and titles and stop.
2. **Claim** it with `claim_todo` in the same step that starts reading it. Lost to a live claim: take the next one.
3. **Brief.** Read the file in full and say in two to four sentences what the Goal is and where things stand.
4. **Decisions gate.** If the file records open decisions (Notes, `## Open questions`), put them to Joe in one question before any work. An unattended run proceeds only on decisions the file already records as settled; an unresolved one that blocks the work is written into the todo's `## Open questions`, the claim is released and the todo stops. Never guess.
5. **Verify.** Run each `## Verify` item as a real command. A failing item is a blocker: report it, release the claim and stop.
6. **Execute** per Approach and Acceptance.
7. **End it** by the file, not by feel: every Acceptance item holds and the Goal is no epic, then `complete_todo` with a note. Otherwise update the file, release the claim and name the remaining work. An unattended run gets no exemption from either ending.

## Merging several handoffs

Several outstanding handoffs can become one brief. Claim the whole set in one `claim_todo` call; if any id conflicts, release the ones you got and stop. Read all of them, then file ONE new todo (type `task`, origin `dev`, `duplicate_checked` set) whose Goal is the union, whose Context names which source id each fact came from, whose Approach keeps what all agree on and what only one knew, whose Verify is the de-duplicated union, and whose `## Open questions` holds each contradiction rather than silently picking a side. Then `complete_todo` each source with the note `folded into <new id>`, and continue as a normal pickup on the new one.

Release your claim on every path that abandons the work.
