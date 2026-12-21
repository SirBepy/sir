# Repo popover with commits: agreed picture

Joe's pick (2026-12-21): **variant C**. In a repo group's header git popover, repos stand on the left and the picked repo's commits on the right. One window, 720 px wide on desktop, stacked on a phone.

Joe's ask: "i wouldve wished i could click on one of these and then i could see the commits of the project, basically looking like [the single-repo commits popover]."
His note on the pick: shrink the commit subject font in the commit rows so the window reads cohesive.

## Agreed pictures (C, built to these)

- `desktop-C-1-rest.png`: opens with the repo that has something to push picked (zng-app), its commits on the right.
- `desktop-C-2-biller.png`: a click on zng-biller (nothing to push, dimmed in the list) swaps the right side.
- `phone-C-1-rest.jpg`, `phone-C-2-click.jpg`: the same two states stacked, repos above, commits below, in the chat menu sheet.

## Decisions

- **Left list:** a "Repos" title, one row per repo: the repo chip and its counts (`↑1 · 1 changed`) on the first line, the branch under it. A repo with nothing to push, pull or commit is dimmed (0.55) unless it is the picked one. The picked row has a primary-colour left edge and the surface-alt fill.
- **Right side:** the single-repo commits list: header "Commits - <repo>" with that repo's counts at its right; rows are check mark or up arrow, short sha, subject, age. An unpushed commit keeps the existing green edge, up arrow and bright subject; a pushed one keeps the check and the muted subject.
- **Opens on** the first repo with something to push; none has, the first repo with any change, else the first repo.
- **Width:** 720 px, left column 236 px. Commit list max height 420 px, scrolls, pages on scroll like the single-repo popover.
- **Commit subject font:** smaller than the single popover's, in the commit rows of this window only.
- **Phone:** the group's git chip joins the chat menu chip row (on a phone `resolveGroupGit` returns null today), opening the same popover as a full-width sheet with repos stacked over commits (repo rows one line: chip, counts, branch; list max 34vh).
- **Data:** the group's repos and counts come from the daemon-resolved group, never regrouped on the client.

## Ruled out (pictures kept for the record)

- **A**, `desktop-A-*`, `phone-A-*`: the table stays; a click swaps it for that repo's commits with a back button. Two steps to compare repos.
- **B**, `desktop-B-*`, `phone-B-*`: the table stays; a click expands the repo's latest 6 commits inline. Only six commits, and the table grows past the window.
