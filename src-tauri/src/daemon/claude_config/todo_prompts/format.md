# The todo backlog: layout, file format, plan and claims

The backlog is per project, in the main checkout's `.claude/todos/`, and the app's todo tools are the only writers of ids, claims and new files:

```
.claude/todos/
  pc-0007-fix-auth-redirect.md   one file per task
  PLAN.md                        optional ordered lane
  done/                          completed todos (ids stay burned)
  .claims/                       lock files, never tracked
```

It is never committed by default and is git-ignored locally; `.claims/` and the `*-.reserved` markers are never committed even where the backlog is.

## Ids

`<label>-<NNNN>-<kebab-slug>.md`, for example `pc-0007-tighten-onboarding-redirect.md`. The device label is lowercase letters plus an optional number (`pc`, `mac`, `pc2`); each device counts its own numbers, so two machines never clash. `pc-0007` is the id: say it in full everywhere, though `pc-7` and a bare `7` resolve too. `file_todo` reserves the next id for you. Never reuse an id, even after a deletion.

## File content

```md
# <one-line task title>

**Type:** task | skill-improvement
**Origin:** ai | dev
**Summary:** <one plain sentence naming the outcome>
**Due:** <YYYY-MM-DD, only when Joe named a day>

## Why
## Goal
## Context
## Approach
## Acceptance
## Verify
## Notes
```

`file_todo` writes the heading and the three header lines from its arguments; you pass the sections.

- **Type** is `task` (code, config or analysis a chat can execute later; the default) or `skill-improvement` (a gap in a skill or rule; Approach names the file).
- **Origin** is `dev` when Joe asked for it or it records a decision he made (handoffs included), `ai` when you noticed it yourself. An absent origin reads as `ai`. Whoever writes the todo sets it; it never upgrades because Joe read or approved it.
- **Summary** is required: one plain sentence a person reads at a glance in a list. It is not the Goal, which is the working statement for the executor.
- **Due** is optional and a day, never a time. Do not invent one.
- **Why** is optional: Joe's own words with a date, only when the reason is known. Never invent one.
- **Goal** is required: one or two sentences naming the outcome.
- **Context**: background a cold session needs, `path:line` pointers, what was already considered. A sentence that names a cause carries a receipt (a `file:line`, a command's real output) or the word UNVERIFIED plus the one check that would settle it.
- **Approach**: concrete steps, and the alternatives rejected so nobody re-litigates them. **Acceptance**: how to know it worked and what must not regress. **Verify** (mostly handoffs): up to six real commands the next session runs first. **Notes**: anything else.
- The bar: a cold session executes from the file alone. Never just a title and a one-liner. A handoff todo is very descriptive: what was tried, where it failed, what Joe wants, which assumptions were wrong.
- No em dashes in a todo (a file about em dashes may carry `<!-- em-dash-exempt -->`), and no git instructions: a todo says what to build, not how to close the session.

## Duplicates

Before filing, search the backlog and `done/` for the subject's keywords and read hits in full. A live todo covers it: fold in. `done/` shows it done: drop yours as stale. `done/` shows it declined: drop it and carry the reason forward. `file_todo` also refuses a likely duplicate and names it; pass `duplicate_checked` with the reason only after reading the hit. A handoff is exempt from fold-in: it is a new file that names the earlier handoff and says which of its facts are superseded.

## Which backlog

Allocate by the files the todo's own Approach would change, not by the chat that noticed it: a fix in project B goes in B's backlog (`file_todo` with `repo` set to B's name). A todo that spans projects is split, each half keeping its own files.

## PLAN.md

Optional ordered lane of pointers; the task content stays in the todo files. A line is `- [ ] pc-0012 - short label` (the id plain, never bold or backticked), optionally followed by `[P]` for safe to run in parallel. `## ` headings are groups; order is top to bottom. No claim or done state lives here. Re-read the file right before every edit and change one line, never rewrite it from a stale copy. A handoff todo is prepended to the top of PLAN.md. A line whose file is gone is pruned by the next reader.

## Claims

Reading needs no claim; executing does, however the todo ends. Archiving a todo without executing anything (Joe told you to archive it, or a verdict-only close) needs none. `claim_todo` takes the ids of a whole batch in one call and reports each: claimed, reclaimed, or conflict. A claim belongs to the chat's process and stays valid while that process runs. It is stale only when it is over four hours old and its owner is gone; the next claimer then reclaims it. Release with `release_todo` when you abandon a todo.

## Two endings

Decide against the todo file, not against how the session felt.

- **Completed**: every Acceptance item holds and the Goal names no epic. Call `complete_todo` with a note: it appends the note under Notes, moves the file to `done/`, clears your claim and prunes its PLAN.md line.
- **Advanced but not finished**: the Goal is an epic, or an Acceptance item is unmet and this session did not address it. Real work landing does not complete a todo. Update the file with what changed, refresh its PLAN.md line, release the claim and name the remaining work. Never archive a todo with unmet Acceptance because execution reached the end.

A todo that needs Joe to do something physical (credentials, hardware, a login) is not filed: say it in your reply.
