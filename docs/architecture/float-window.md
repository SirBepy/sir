# Float window (`src/shared/float-window/`)

Read before editing `src/shared/float-window/`, `open-sub-windows.ts` or how a Plan card line opens its sub.

The reusable movable window of the agreed open-sub design (`docs/design/open-sub-under-row.html`, section E; the
decisions with Joe's quoted words are in `docs/design/open-sub-under-row-decisions.md`, state pictures in
`docs/design/open-sub-under-row/`). The Plan card wires it as "Open a sub as: Window" (Settings > Chat defaults,
default); `chat-dashboard/open-sub-windows.ts` is the glue (one `ChatCard` without its header per window, the bar is the
component's), the dashboard hosts the stage (`.cdash-fwstage`, `pointer-events: none`, children `auto`), and the phone
uses the sheet mode. How the Plan card chooses between this and the box under the line is in
`docs/architecture/chat-dashboard.md` ("Opening a sub from the Plan card").

## Parts

- `float-logic.ts`: pure rules, no DOM (tests: `tests/float-window-logic.test.mjs`). Constants `WINDOW_H` 312,
  `WINDOW_W` 400, `SHEET_H` 400, `FLICK_SPEED` 0.8 px/ms, `SLOW_SPEED` 0.35, `STILL_MS` 120, `SAMPLE_MS` 80.
  The flick rule (`speedOf`, `pushSample`, `snapIntent`, `letGoSnaps` and those four constants) is re-exported from
  `vendor/tauri_kit/frontend/pane-windows/flick.ts`, the one copy the kit's pane windows use too.
  `openAction` decides follow / new / close / raise; `columnSpots`, `freeSpots`, `firstFreeSpot`, `nearestSpot`
  place a flicked window; `escTarget` picks what Esc closes.
- `float-window.ts`: `createFloatWindows({ mode, stage, describe, anchorOf, spots, onChange, focusBack })`. The caller
  supplies content (`describe(key, tab)` returns title, icon, state, tabs, body); the component owns the chrome (Deep
  bar, X, tabs, notch), drag, snap, motion, Esc and focus.
- `float-window.css`: the chrome. One box height in every state (`.fw-in` 312 px, `.fw-sheet` 400 px).

## Rules that are easy to break

- Windows are placed from the stage's PADDING box (`clientLeft/Top`), not its border box: a 1 px border shifts every
  window by one pixel otherwise.
- A window under its line follows the next line click (it is re-keyed and repainted in place); a window dragged away
  is `loose` and stays, so the next click opens a new one. The same line again closes its window. A `jump` (a link
  inside a window, "Starts after") never follows and never closes: it opens or raises.
- Snap is silent: no outline and no ghost. Only a fast flick (>= 0.8 px/ms over the last 80 ms, kept while >= 0.35)
  snaps; holding still 120 ms before letting go cancels it; a slow drag stays where it is let go.
- Phone mode is one `createSheetShell` panel (no dim, the list above stays tappable via `pointer-events` passthrough),
  swapping content with a fade; the same line again closes it. A capture `touchstart` keeps a scrolled inner scroller
  from being stolen by the sheet's drag.
- A window covers the lines below it, so a follow click must target a line above it or one not covered.

## Tests

`e2e/view-harness/float-window.view.spec.ts` runs the real component over a Plan-card-like list
(`float-window-fixture.ts`): two and three windows, a flick snap, a slow drag, 312 / 400 px pixel probes, Esc, and the
phone sheet at 360 px through `mountViewPhone` with a real swipe.
