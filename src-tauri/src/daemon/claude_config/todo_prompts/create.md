# Filing a todo

Write one todo now. A bare request to hand the session off, or Joe's "continue this in another chat", is a handoff; a discrete thing to note for later is a deferral.

1. **Target project.** The current project by default. Where the todo's Approach would change another project's files, file it there with `repo` set to that project's name. A bug report for another of Joe's projects is a todo in that project, never a message draft.
2. **Type.** `task` for something a chat can execute later, `skill-improvement` for a skill or rule gap, with the file named in Approach.
3. **Origin.** `dev` when Joe asked for it or it records his decision, handoffs included. `ai` when you noticed it. Never write `dev` for your own observation.
4. **Check for overlap first.** Call `list_todos` and search `.claude/todos/` and `done/` for the subject's keywords; read hits in full. Fold in, drop as stale, or drop as declined, as the format guide says.
5. **Fill the sections from the session.** Summary, Goal, Context, Approach, Acceptance; Why only in Joe's own dated words. If there is not enough to fill Context and Approach meaningfully, ask one clarifying question instead of writing a thin file. One subject per todo.
6. **Call `file_todo`.** Print the id and a one-line summary back. Do not execute the todo: filing it is the whole job.

## Handoff

Type `task`, origin `dev`, and be very descriptive:

- Goal is what Joe is ultimately after, the original ask rather than the last subtask.
- Context is what was tried and in what order, where it failed, which assumptions were wrong, and the decisions already settled.
- Approach is the concrete next steps. Verify is up to six real commands the next session runs first, starting with a pull when the repo has a remote.
- Notes carry open decisions Joe still owes.

A handoff matching a live handoff is a new file with a fresh id that names the earlier one and says which of its facts are superseded; set `duplicate_checked` to that reason. Never edit or delete the old handoff. Then prepend a line for it to the top of PLAN.md, re-reading the file first, and annotate the superseded handoff's line with `- superseded by <new id>` rather than removing it.

## The save step

At a checkpoint (after a commit, before a sub finishes, before a chat ends) file what is deferred: work Joe asked for that will not be finished in this chat is a `task` with origin `dev`; an offer you made that nobody took up or declined, which a cold session could run from the file alone, is a `task` with origin `ai`; a manual step done twice or more that a skill should own, or a skill rule that got broken, is a `skill-improvement` with origin `ai`. File it at the moment you defer it, not at the end.
