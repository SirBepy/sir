# Finishing the backlog

Every open todo in scope gets done or gets named as waiting on Joe. This is run from a main chat with subchats on (it needs `spawn_chat` to start subs; without it, stop and tell Joe). The scope is the groups or ids Joe named, else every open todo.

## 1. Triage

Read every todo in scope from `list_todos` and its file. For each decide AUTO or DEV, leaning AUTO: DEV only when a defensible answer is impossible without Joe (taste with no default, a credential, a destructive or irreversible step, a physical action, a large hard-to-reverse blast radius). "It is a design decision" is not a reason, a competent agent reaches a defensible answer.

- A question with a defensible recommendation is a decision, not a question: record it in the todo's `## Decided` (one line with the reason) and treat the todo as AUTO.
- Only the real residue goes in `## Open questions`, each item tagged `[UX]`, `[ARCH]`, `[SEC]`, `[DATA]` or `[TOOLING]` with two to four options. A blocker needing Joe's hands is phrased as what he has to do, with no recommendation.
- A todo already carrying an unchecked `## Open questions` item or a `## Deferred questions` block waits on Joe. Skip todos another chat has claimed (`list_todos` with `claimed`).
- Exclude what this project must not touch from here: another project's files, credentials, anything needing real hardware or Joe's own taste with no approved design.

## 2. Lanes

Group the AUTO todos into lanes by the files each touches, including the tests that read those files: two todos sharing any file share a lane and run in order, lanes share no file and run side by side. Check every path exists before you name it. Two todos on the same trust boundary (an allowlist, an auth check, a permission gate, an id taken from a client) share a lane and the brief states the guard to apply, verbatim. Cut a lane into subs of three to five todos.

## 3. One question

Ask Joe once, at the start, with one question card: the todos that cannot run without him (id and title), which groups to run (all by default), and the exact open question of each blocked todo with options and a recommendation, plus "decide it yourself" and "skip it". Write each answer into its todo's Notes. No answer after about thirty minutes means he left: run all groups and decide every question yourself. A dev-origin todo is never archived or merged without his answer.

## 4. Run

For each lane, claim its todo ids with `claim_todo` yourself, then start a writing sub with `spawn_chat` (brief fields: name, task, goal, done_when, writes true, files, decisions; list the ids and tell the sub they are already claimed, to complete each with `complete_todo` when its Acceptance holds, to commit through the project's own commit procedure, and never to ask Joe: a fork it cannot settle goes into the todo's `## Open questions`). Run a few lanes at a time, never more subs than the machine can take. When a sub reports, confirm its commits actually landed in the repo and its todos moved to `done/`, run that lane's tests, then release the claims you took and start the lane's next sub. A second red on a lane parks its remaining todos: release the claims and write the reason into each todo's Notes. Never revert or reset the shared branch.

## 5. Close

Ask the questions the subs parked, as one more card, decide the ones with a defensible default, and run the todos that unblocked once more. Then have an independent fresh reviewer read every commit of the run; fix what it finds in new subs and file what a sub cannot finish with `file_todo` (origin ai). Run the project's checks on the shared branch last. Push only if Joe asked for it.

## 6. Report

One message: todos closed (count), todos still waiting on Joe (a count, then each id and its question), lanes and subs used, groups left out, what is parked and why, every decision made for him, review findings fixed and filed, the check results, and what only Joe can do.
