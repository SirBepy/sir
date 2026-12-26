# Jarvis Projects card revamp (design rounds, 2026-12-25 to 2026-12-26)

The Projects card on the Jarvis (home) screen, with more detail per project: commits ahead or behind, todos, and
counts of the project's chats. Asked for in the Jarvis and home talk (D4054: "we also probably want to show more data,
like how many commits we are ahead or behind, and how many to-dos we have in the projects"; D4079: today's P1/P2/P3
looks are not good enough).

Desktop only for now: Joe asked to settle desktop first, then the phone.

Open `preview-desktop.html` for the clickable page: the real Jarvis screen with the card in it, and a "Try it" box
that switches the eight-row cap.

## Pictures

| File | State |
|---|---|
| `r8-0-dashboard.png` | The whole Jarvis screen with the card at rest |
| `r8-1-rest.png` | At rest: face, git chip when there is something to push or pull, the counts chip |
| `r8-2-hover-todos.png` | The pointer on claude_conductor's row: the todos chip fades in after the git chip |
| `r8-3-row-open.png` | The row clicked: it stays selected (todos shown) and the project's Plan card opens beside the card, nine lines tall, under its header and divider |
| `r8-4-row-open-scrolled.png` | The same Plan card scrolled down: Queued, then Today, and no Full history |
| `r8-5-row-open-short.png` | zng-app's row clicked: two lines, so the panel is only as tall as they are |
| `r8-6-row-open-asking.png` | job-hunt's row clicked: its asking chat in red, its main chat queued |
| `r8-7-git.png` | The git chip clicked: branch, what to push or pull, the last commits |
| `r8-8-todos.png` | The todos chip clicked: being worked on first, then the newest, then "All N todos" |
| `r8-9-loading.png` | Loading, before the chat list lands: shimmering rows in the card's shape |
| `r8-10-empty.png` | Empty: no project has a chat open (shown only after load) |

## Decisions

### Round 8, from Joe's answer to round 7 (2026-12-26, "the header was better than the footer")
- **The project line (face, name, Open) is back at the top** of the panel, now with a hairline divider under it.

### Round 7, from Joe's answer to round 6 (2026-12-26, "This looks great")
- **The Plan card panel is as tall as its lines**: a project with two jobs gets a short panel; past the Plan card's
  nine lines it stops growing and scrolls.
- **No Full history** in the panel. Done stays capped to today's jobs.
- **The project line (face, name, Open) moves to the bottom**, behind a hairline divider, as the panel's footer (round 8: back on top, divider under it).
- **No name on hovering the face**: the open panel names the project, and the row keeps the name as its accessible
  label.

### Round 6, from Joe's answer to round 5 (2026-12-26, "my last time that I'm changing it")
- **A click anywhere on a row opens the project's Plan card beside the card**, the same thing the counts chip opened
  in round 5; the counts are no longer a button of their own. A row click no longer opens the project's dashboard.
- **The clicked row stays selected** while its Plan card is open: soft fill, counts held at their hover tint, and its
  todos chip stays shown (todos otherwise show on hover only, where they were).
- **The Plan card gets the app's card header** (`.cdash-h`): the project's face and name, then **Open**, which opens
  the project's dashboard (round 8: with a divider under it).
- The git and todos chips still open their own panels.

### Round 5, from Joe's answer to round 4 (2026-12-26)
- **The counts chip opens the project's own Plan card** (round 6: the row does), the same card a main chat's dashboard shows (built by
  `features-html.ts` `listHtml`, drawn by `features-card.css`, nothing new inside it): Running, Queued, then Done,
  a trail of kind icons per job coloured by state (yellow working, red asking, grey queued, green done), nine lines
  high and scrolling.
- **Done is capped to today's jobs**, the number on the chip (round 7: no "Full history" under them). (Joe: drop the
  cap if it makes the build complicated; the Plan card's own cap is `DONE_SHOWN`, 20.)
- Nine lines high and scrolling (round 7: shorter when it has fewer lines).
- **The open state is quiet**: the row keeps its soft fill and the chip that opened the panel holds its hover tint,
  the way the Plan card marks its open line. No coloured ring.
- **The panel opens on the card's right when the window has room, else on its left.** On the Jarvis screen the card
  sits in the right column, so at the window sizes shot here it opens left.

### Round 4, from Joe's answer to round 3 (2026-12-26)
- **The three count tiles are one segmented chip** (running, queued, done today, cut by hairlines of the card's
  surface). A click anywhere on it opens the project's chats (round 5: its Plan card).
- **No status word per chat**: each chat's icon is coloured by its state.
- **No git chip when the branch is level with its upstream.** The struck cloud stays for a branch with no upstream.

### Round 3, from Joe's answer to round 2 (2026-12-26)
Everything below still holds except where round 4 replaced it (the tiles and the per-count panels).
- **Git is always visible** (round 4: only when there is something to push or pull, or no upstream). The chip is the
  branch icon with the commits to push in green (`↑11`) and to pull in amber (`↓N`), each only when non-zero. No
  upstream: a struck cloud, quiet.
- **The name shows only while the pointer is on the face** (round 7: dropped, the open panel names the project).
- **Todos show only on row hover** (or focus inside the row, or while one of the row's panels is open): `☑ 43`
  fades in after the git chip, in space that is already free, so nothing moves.
- **The seven chat slots are gone.** In their place, three count tiles per row, one column each, icon labels over the
  columns (words in their tooltips):
  - **Running** (play icon): working plus asking chats, in the working colour; **red when any of them is asking you**.
  - **Queued** (hourglass): grey.
  - **Done today** (check): green, chats finished today.
  - A zero tile is dimmed but keeps its size and place.
- **Every chip and tile opens a side panel beside the card** with the breakdown behind its number, in the status
  bar's own popover shell (`.sb-popover`):
  - running, queued, done: the chats behind the count, each with its kind glyph, a click opens the chat;
  - git: branch, what to push or pull, the last commits as the commits popover's own rows (`commits-pane.ts`
    `rowHtml`), a commit opens in Code mode as it does from the status bar;
  - todos: being worked on first (half circle, working colour), then the newest open ones, then "All N todos".
  - The panel sits on the side of the card with room (the left when the card is at the window's right edge), top
    aligned with the row. One panel at a time; the chip or tile that opened it stays tinted and toggles it; outside
    click, Escape or scrolling the card closes it.
- **A click elsewhere on a row opens the project** (its dashboard; round 6: the row opens the Plan card instead).
- **Max size:** past eight projects the list scrolls inside the card (eight rows tall).

### Kept from earlier rounds
- Changed files: gone (Joe, round 1).
- No peek inside the list (Joe, round 1).
- The face: the project's own icon file, else the monogram.
- Which projects are listed (`jarvisProjects` in `jarvis-source.ts`): those with an open chat, or a chat that
  finished in the last day and was not seen.
- The Feed placement and the removal of the separate Needs you card (D4067, D4071) are not part of this round; the
  pictures drop `.jv-needs` so only the Projects card shows.

### Loading (never blank)
- Before the chat list lands: five shimmering rows in the row's shape (face, a chip, the counts chip), using
  `motion.css`'s `.v-skeleton`; the column icons already show.
- The tiles draw from the chat list at once. Git and todos are read after; a chip whose numbers have not landed
  shimmers in its own size, so the row never shows a gap.

### Empty
One quiet line, "No project has a chat open.", with today's green check. Shown only after the chat list has loaded.

### Motion (for the build)
- The todos chip fades over `--motion-fast` with a 3 px slide; under `prefers-reduced-motion` only the fade.
- Chips press to 0.96 to 0.97 on click.
- Panels use the shell's own entrance and exit (`statusbar-popover-shell.ts`).
- A data refresh patches the numbers in place, so an open panel keeps its scroll.

### Data source (for the build)
The counts come from the chat list the card already reads. For git and todos the daemon already reads a per-project
`DashboardSnapshot` (`src/views/sessions/project-dashboard/types.ts`, `src-tauri/src/project_dashboard/`): `ship[]`
carries `branch`, `ahead`, `behind`, `has_upstream` and `recent_commits`; `todo_stats` carries `open_now` and
`claimed_now`. UNVERIFIED: the cost of reading one snapshot per listed project on every Jarvis refresh; would check
`src-tauri/src/project_dashboard/` before the build, and the git half may need a cached, slower refresh. The panels
could instead read on open (the commits popover already pages `get_commit_history` that way).

## Ruled out
- Round 1's look (a name plus a detail line on every row, a peek inside the list): Joe, 2026-12-26.
- Round 2's look (a quiet name at rest giving way to the chips on hover, beside seven chat slots): Joe, 2026-12-26.
- Round 3's three separate tiles, each with its own panel, and a status word ("working") on every chat row: Joe,
  2026-12-26.
- A quiet git icon for a level branch: Joe, 2026-12-26.
- Round 4's own chats panel (sections with a sticky header and an Open link): replaced by the Plan card, Joe,
  2026-12-26.
- A primary-coloured ring round the open chip: Joe, 2026-12-26.
- A row click that opens the project's dashboard, and the counts as their own button: Joe, 2026-12-26 (the row opens
  the Plan card; Open in its header goes to the dashboard).
- The project line at the top with no divider (round 6) and as a footer (round 7): Joe, 2026-12-26.
- A fixed nine-line panel for a project with fewer jobs, "Full history" in the panel, the project line as a footer, and the name tooltip on the face: Joe, 2026-12-26.
- The seven chat slots per row: replaced by the three count tiles (Joe, 2026-12-26).
- A separate "asking" count: asking chats are running chats, the running tile turns red instead (Joe, 2026-12-26).
- A count of changed files: Joe, 2026-12-26.
- Status words on rows ("3 working", "clean"): cards stay quiet.

## Real data
Joe's actual projects, read-only samples: the chat list of 2026-12-25 03:15 (the daemon's instance file), and for
2026-12-26 01:15 each repo's branch, commits ahead and behind its upstream, last four commits, and its
`.claude/todos/` backlog (open files, claims, newest titles). Behind is 0 everywhere because no repo was fetched for
the sample. The Plan card's jobs group claude_conductor's subs by the job they belong to; every other project shows
one line per chat. The ages on its lines are illustrative: the chat sample did not record start times.

## How the pictures were made
`zz-jpc-shoot.view.spec.ts.txt` mounts the real Jarvis screen through the view harness (`openJarvis`, desktop), swaps
the Projects card's body for markup built from the app's own classes and helpers (`chatKindGlyphHtml`,
`hydrateProjectTechIcons`, `jarvis-card.css`, the `.sb-popover` shell, `commits-popover.css`, `motion.css`) plus
`projects-card.css` and `projects-card.js`, the only new parts. It writes every PNG and folds the screen, with the app
CSS it uses, into `preview-desktop.html`.

Rerun: copy it to `e2e/view-harness/zz-jpc-shoot.view.spec.ts`, then

```
VIEW_HARNESS_PORT=4483 pnpm exec playwright test zz-jpc-shoot --workers=1
```

and delete the copy afterwards.
