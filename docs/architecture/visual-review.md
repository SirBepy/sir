# Visual review: screenshot harness and reviewer brief

Read before running `pnpm run visual-review`, adding a scene to it, or reviewing a UI change as the visual reviewer.

Unit and view specs assert state, not looks: the new Feed shipped with swipe buttons painted on top of the card and old read marks lost, both visible in seconds in a picture. After every UI sub merges, the main chat starts a **fresh read-only sub** (`spawn_chat`, `writes: false`, sonnet high) that takes the pictures below and judges them before the finish reaches Joe. Paste the "Brief for the reviewer" section into that sub's task.

## The harness

`pnpm run visual-review -- <scene | view-hash | x.view.spec.ts> [--states a,b] [--viewports phone,desktop] [--port N]`

- Built on the existing view harness (`e2e/view-harness/harness.ts`): the phone is mounted only through `mountViewPhone` (390 px wide, touch device, no `window.__TAURI__`, the `/api/rpc` path the real phone uses), the desktop through `mountView` (1280 px wide). No live app, daemon, phone or billing is touched; everything is mocked.
- Scenes live in `e2e/view-harness/visual-review-scenes.ts`. Each scene mounts one surface and has named states; the spec `visual-review.view.spec.ts` (skipped unless the script sets `VR_TARGET`, so `pnpm run test:view` ignores it) turns every viewport x state into one test on a fresh page. To cover a new surface add a scene and its fixtures there, reusing the harness helpers.
- Scene `feed` states: `idle`, `old-data` (stored marks that predate the topic cards: only the legacy `read` map), `hover` and `menu` (desktop), `pressed`, `swipe-left`, `swipe-right` (a finger held mid-swipe), `swipe-left-released`, `swipe-right-released` (phone). Swipes are real touch events through CDP `Input.dispatchTouchEvent`, never `scrollLeft` or `fireEvent`.
- Any other word is a route hash (`settings`, `schedule`): mounted on the boot seed, `idle` only. A view that needs data to look real needs its own scene.
- A `x.view.spec.ts` path runs that spec instead and lists the pictures its own `capture()` calls wrote.
- Output: PNGs `vr-<scene>-<viewport>-<state>.png` (full page) and `...-card.png` (close crop of the touched element) under `.for_bepy/screenshots/<id>/`, and `visual-review-<scene>-<run>.manifest.json` there listing every file with `scene`, `viewport`, `state`, `kind` (`page` or `crop`), `description`, `width`, `height`. The script prints the same list and the manifest path last.
- Own port per worktree (derived from the tree's path), never 4420. One Playwright process at a time: the PC is loaded. A whole `feed` run takes about a minute.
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
