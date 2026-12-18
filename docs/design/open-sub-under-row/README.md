# Open sub under its row: agreed pictures

Taken with Playwright (Chromium, no build) against `docs/design/open-sub-under-row.html`, the page Joe approved at round 6 (windows E and F). The decisions behind them are in `docs/design/open-sub-under-row-decisions.md`. A build round that makes this UI names these files.

Script: `.for_bepy/shoot-open-sub.cjs` (scratch, not committed). Each picture is the whole section, taken after the State dropdown was set and the motion had settled. `-desktop` is a 1280 px wide window, `-phone` a 390 px wide one.

The page was designed for a desktop window; at 390 px its E stage (the dashed dashboard with windows) is clipped on the right, which is the page's own layout, not the design. The phone design is the bottom sheet (`E-phone-sheet-*`) and the F phone column.

## E: windows you can move (State dropdown of section E)

| File pair | State | Shows |
|---|---|---|
| `E-closed-*` | Closed | Plan card at 338 px, no window; phone sheet sample below it |
| `E-run-*` | Running sub opened | One window under the Mac plan grouping r1 line, notch on the line, tabs Steps / Chat / Previews / Images / Questions, Deep bar with X |
| `E-queue-*` | Queued sub opened | Window under the Question card line: plan under Steps, foot "Starts after Plan card" (button) |
| `E-done-*` | Finished sub opened | Window under the Today line: steps all done, foot "Finished" and "Open chat" |
| `E-two-*` | Two windows | One flicked to the top left of the dashboard, one still under its line |
| `E-three-*` | Three windows | Two flicked down the left (running, finished), one under its line |
| `E-phone-sheet-*` | Phone sheet | The one 400 px bottom sheet: Deep bar, X, tabs (picked tab shows its word), queued plan, foot |

## F: one box under its line (State dropdown of section F)

| File pair | State | Shows |
|---|---|---|
| `F-closed-*` | Closed | Card 338 px, desktop and phone 360 px column (phone column keeps its queued box open) |
| `F-run-*` | Running sub opened | Box inside the list: header icon, name, view dropdown (no X), steps, blank space, sub's own message box; card 659 px |
| `F-queue-*` | Queued sub opened | Same box, queued plan, foot "Starts after Plan card" |
| `F-done-*` | Finished sub opened | Same box height, foot "Finished" and "Open chat" |

## Component

`component-*`: the proposal card for `src/shared/float-window/` (a proposal, nothing built).

All 24 pictures were opened with Read after they were taken.
