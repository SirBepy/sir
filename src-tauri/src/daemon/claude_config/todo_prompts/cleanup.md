# Cleaning up the backlog

Score every open todo, archive the dead ones, and name the rest. Read-only until the apply step.

1. **Read** every open todo from `list_todos` and its file, plus `done/` for what is already finished. Skip todos another chat has claimed.
2. **Dedupe** by subject: two todos covering the same work are a merge candidate. Say which one survives and what the other adds.
3. **Triage** each todo against the code as it stands today: is it still valid, how hard is it (EASY or HARD), and what is it worth (1 to 10)? Worth answers "is this worth the tokens it would cost", never "is it urgent". 1 to 4 is a candidate for deletion, 5 to 7 is useful, 8 to 10 is high leverage. Give a one-line reason for each score and check the claims in Context against the files they name.
4. **Mark** each scored todo with one comment line right under the claim comment or the heading, replacing the previous one: `<!-- cleanup: last-checked YYYY-MM-DD, complexity=EASY|HARD, worth=N, reconfirm-count=N -->`. The Backlog panel reads `worth` and `complexity` from it (the Rated low lens is worth 4 or less).
5. **Archive** what is dead, but only by origin:
   - `**Origin:** ai` (or absent): archive a dead, duplicate or already-done todo yourself: claim it with `claim_todo`, then `complete_todo` with a note giving the reason (completing needs your claim). Do not ask first. These are todos the dev never asked for in those words.
   - `**Origin:** dev`: never archived or merged without Joe's answer. List each candidate with its reason and ask once.
6. **Relocate** a todo whose Approach changes another project's files: file it there with `file_todo` (`repo` set), then archive the original with the note `moved to <repo> <new id>`.
7. **Report**: the ids archived with reasons, merge proposals, dev-origin candidates, the todos that need Joe's input, and the low-worth roundup (worth 4 or less, each with its score and reason, as a list for him to scan and not as drop orders).

An unattended run never asks: it archives only ai-origin todos, returns dev-origin candidates in its report, and parks nothing else.
