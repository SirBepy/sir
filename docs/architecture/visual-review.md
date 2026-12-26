# Visual review: screenshot harness and reviewer brief

Read before running `pnpm run visual-review`, adding a scene to it, or reviewing a UI change as the visual reviewer.

Unit and view specs assert state, not looks: the new Feed shipped with swipe buttons painted on top of the card and old read marks lost, both visible in seconds in a picture. After every UI sub merges, the main chat starts a **fresh read-only sub** (`spawn_chat`, `writes: false`, sonnet high) that takes the pictures below and judges them before the finish reaches Joe. Paste the "Brief for the reviewer" section into that sub's task.

## The harness

`pnpm run visual-review -- <scene | view-hash | x.view.spec.ts> [--states a,b] [--viewports phone,desktop] [--port N]`

- Built on the existing view harness (`e2e/view-harness/harness.ts`): the phone is mounted only through `mountViewPhone` (390 px wide, touch device, no `window.__TAURI__`, the `/api/rpc` path the real phone uses), the desktop through `mountView` (1280 px wide). No live app, daemon, phone or billing is touched; everything is mocked.
- Scenes live in `e2e/view-harness/visual-review-scenes.ts`. Each scene mounts one surface and has named states; the spec `visual-review.view.spec.ts` (skipped unless the script sets `VR_TARGET`, so `pnpm run test:view` ignores it) turns every viewport x state into one test on a fresh page. To cover a new surface add a scene and its fixtures there, reusing the harness helpers.
- A third viewport, `narrow` (640 px, a mouse, not a touch device), is a small desktop window: it is mounted through `mountView` like the desktop and is the size at which a control must keep its desktop height. The 768 px width query is layout only; finger-sized controls sit under `(max-width: 768px) and (pointer: coarse)`, so a mouse window never gets them (`narrow-controls.view.spec.ts` pins this). Scene `narrow` (states `sessions` with the heads rail fanned, `chat`, `feed`) shoots it; a spec that wants the phone's touch sizing must run with `hasTouch: true, isMobile: true`, not only a 390 px width.
- Scene `feed` states (phone and desktop unless noted):
  - `idle`, `old-data` (stored marks that predate the topic cards: only the legacy `read` map), `empty` (a chat with nothing in its Feed), `long-title` (a card whose title and text are very long, with an unbroken link).
  - `day-clear` (two day headers with their Clear), `reply-close` (Reply and Close: always shown on the phone, desktop hover), `draft-ask-again` and `draft-ask-again-open` (the opened draft card with its Ask again button, then its note box with a note typed). Desktop only: `day-clear-hover`, `reply-close-rest`.
  - Desktop only: `hover`, `menu`, `pressed-mouse` (button held down on a card). Phone only: `pressed` (a finger resting on a card).
  - Phone swipes, real touch events through CDP `Input.dispatchTouchEvent`, never `scrollLeft` or `fireEvent`: finger still down at 25% and 60% of the card width, left and right (`swipe-left-25`, `swipe-left-60`, `swipe-right-25`, `swipe-right-60`); finger lifted after 25%, 60% and 75% (`swipe-left-released-25|60|75`, `swipe-right-released-25|60|75`). The card is drawn slower past the button, so which of these commits is whatever the picture shows. The harness answers the save of a swipe (dismiss left, pin right) so a committed swipe is not shown as "Could not save".
  - History with 25 cleared topics: `history-first-page` (ten lines and "Show 10 more"), `history-after-scroll` (one scroll to the end: twenty), `history-end` (all 25 and the end hint). A tall screen with no end to scroll to taps "Show 10 more" instead.
  - `project-switch`: Alpha open, then Beta (two cleared topics, one standing) while the daemon takes 2.2 s to answer the marks. One picture right after the click, `...-frame-1` to `-frame-5` at about 0, 250, 700, 1300 and 1900 ms, and `...-settled`. A cleared card in any frame is a bug. The manifest lists these as state `project-switch/frame-N`.
  - A state can take several pictures over time: it returns `frames`, and `immediate: true` skips the short settle wait before the first one.
- Scene `feed-jobs` (a main chat whose subs finished, so the Feed has sub finish cards; phone and desktop): `cluster` (the sc-57021 / sc-57057 cluster: a red finish and a later clean one of one sub, a finish with a move left, and the chat's own reports of the same tickets) and `ten` (ten sub finishes of one chat, several of one job). Each job is one card with "N updates", a sub's newer finish replaces its older one, and the phone's Needs you number equals the cards shown.
  - More `feed-jobs` states: `updates-open` (a folded card with its "N updates" opened), `closed-card` (a card after Close, desktop hover then click), `sub-icon-hover` (desktop only: the Plan card's sub icon tooltip with name, model and effort, state and job type).
- Scene `feed-kinds` (a main chat, phone and desktop): one state per Feed kind that has a UI source today: `question` (tiny yes/no), `answer`, `do-this`, `draft`, `reminder`, `problem`, `release-shipped` and `release-shipped-open` (the What's new lines), `update`, `page`, `sub-clean` (History tab). Also `reopened` (Close, then a newer needs-Joe member of the same topic) and `day-change-feed` / `day-change-history` (a quiet card seen yesterday moves to History at the local day change; a needs-Joe card stays), and `age-young` / `age-feed` / `age-history` (the same chat one day and three days on: the quiet report older than two days moves to History unseen, the blocker and do_this as old stay). Not covered, because nothing in the UI produces them yet: `release_failed`, `app_problem`, `self_fixed`, `voice_filed` (todo pc-2011).
- Scene `plan-card` (a main chat's Plan card, phone through `mountViewPhone` with real touch and desktop), compared with the agreed page `docs/design/plan-card-one-list.html`: `many`, `many-scrolled`, `running-only`, `running-done`, `calm`, `one-line`, `empty`, desktop `hover-count`, `hover-wait`, `hover` and `hover-line`, and phone `tap`. A change to the card is looked at beside the agreed page for each state, and the numbers (296px list, hairline, fade, title opacity, no scrollbar width) are pinned in `chat-dashboard-plan-look.view.spec.ts`.
- Scene `settings-feed` (Settings > Feed, phone through `mountViewPhone` and desktop): `defaults`, `chosen` (a stored `feed_kinds` map) and `dropdown-open` (the cc-select popover on desktop, the bottom sheet on the phone).
- Any other word is a route hash (`settings`, `schedule`): mounted on the boot seed, `idle` only. A view that needs data to look real needs its own scene.
- A `x.view.spec.ts` path runs that spec instead and lists the pictures its own `capture()` calls wrote.
- Output: PNGs `vr-<scene>-<viewport>-<state>.png` (full page) and `...-card.png` (close crop of the touched element) under `.for_bepy/screenshots/<id>/`, and `visual-review-<scene>-<run>.manifest.json` there listing every file with `scene`, `viewport`, `state`, `kind` (`page` or `crop`), `description`, `width`, `height`. The script prints the same list and the manifest path last.
- Own port per worktree (derived from the tree's path), never 4420. One Playwright process on the PC at a time, enforced: the script takes the machine-wide Playwright lock before it starts (`scripts/playwright-lock.mjs`, see docs/architecture/dev-checks.md) and prints `[playwright-lock] another Playwright run holds ...` while it waits for another run to finish. A whole `feed` run takes about a minute, plus any wait.
- The pictures show only what the scene's fixture draws. A state a scene cannot reach is reported as not covered, never assumed fine.

## Brief for the reviewer

Paste this, with the scene and what changed filled in.

> You are the visual reviewer for the UI change <what changed, merged as <sha>>. READ-ONLY: edit, create and commit no file in the repo; only the screenshot folder the harness writes may change. You judge looks, not code.
>
> 1. Run once, alone: `pnpm run visual-review -- <scene or view>` (add `--states` to narrow). If the scene lacks a state the change touched, say so; do not add one.
> 2. Open EVERY picture in the manifest with the Read tool (full path from the manifest). For a swipe or hover state open the `-card` crop too. A picture you did not open is not reviewed.
> 3. Judge each picture against the checklist, phone (390 px) and desktop separately.
> 4. Report: a ranked list, worst first. Each finding has the picture path, what is wrong in one line, where on the picture, and the checklist item. Then one line per picture you opened that had no finding, naming what you looked at ("vr-feed-phone-idle.png: card edges, gaps between rows, header centring: nothing wrong"). Never write "looks fine" without naming what you opened and checked. If the run failed or a state has no picture, say that first.

### Checklist

- **Stacking order:** nothing paints over what it should sit under. A swipe action must be uncovered by the card moving over it, not drawn on top of it; menus, toasts and sticky bars sit above content, never behind it.
- **One action per side:** a swipe side shows one action; two buttons on one side is a finding.
- **Gaps and uneven padding:** equal gaps between rows and siblings, equal left and right padding inside a card, no double borders, no empty strip where an icon or button was removed.
- **Centring:** icons centred in their circles and buttons, labels centred in their buttons, a title aligned with its neighbours.
- **Clipping:** no text, icon, shadow or button cut off by its box or by the screen edge; a card moved by a swipe does not leave a visible stub or a hole.
- **Truncation:** long text ends in an ellipsis or wraps on purpose; it does not run under a neighbour or push it off screen.
- **Text contrast:** text and icons readable on their background, including dimmed and muted states.
- **Phone width 390 px and desktop:** both viewports checked; nothing scrolls sideways; touch targets are finger-sized on the phone.
- **Hover and pressed states:** a hover or press changes something visible and does not shift the layout; the pressed card does not jump.
- **Old stored data shown:** the `old-data` state draws the same cards as `idle` unless the change is meant to differ; marks, read state and history that were stored before the change are not lost or shown as new.
- **Real data shape:** the fixture is small; also ask what a long title, many cards or an empty list would do and say what could not be seen.

Do not fix anything: a finding goes back to the sub that built the change.
