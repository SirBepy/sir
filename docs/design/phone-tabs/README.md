# Phone: loading screen and three tabs

Agreed with Joe on 2026-12-31 (two rounds on one card). The phone app has no bottom bar on any screen. It opens on a loading screen with an estimate, not the recorder, and the recorder is one tap away on the top left. Every main chat is three swipe pages under a tab strip: **Dashboard** (left), **Feed** (middle, where it opens, formerly "Needs you"), **Progress** (right).

The dev server's TEST BUILD strip shows in 4 to 7 (an installed app has none). Pictures 1 to 3 are the bundled shell page (`android/src`), 4 to 7 are the real SPA components, dark Void theme, 390px wide. Both come from the view harness (`e2e/view-harness/phone-shell-loading.view.spec.ts`, `visual-review-scene-jarvis-home.ts`).

| File | State |
|---|---|
| `1-loading-known.png` | Start-up screen once the phone has timed starts: "Usually ready in about N seconds" (the median of the last 10), a thin bar filling toward it, the microphone top left |
| `2-loading-unknown.png` | Never timed a start: guesses 10 seconds and says "Should be ready in about 10 seconds". Past the estimate it says "Taking longer than expected" |
| `3-recorder.png` | The recorder opened from the top-left button. Back returns to the loading screen, or opens the app if the PC answered meanwhile. The strip under it shows where the PC stands and "Open Sir" when it is ready |
| `4-jarvis-dashboard.png` | Jarvis's Dashboard page: the Usage card, the only card for now. No dials in the header on any screen |
| `5-jarvis-feed.png` | Jarvis's Feed page. The top left is the voice note button alone, no name, when the app has a recorder bridge |
| `6-jarvis-progress.png` | Jarvis's Progress page |
| `7-project-feed.png` | A project's main chat: the same three tabs, its Dashboard empty ("Nothing here yet.") until that chat gets cards |

Once the PC answers, the loading screen says "Connected. Loading the app from your PC..." until the app appears.

## Decisions (Joe, 2026-12-31)

- Switching is swipe plus the tab strip, which keeps the Feed count.
- Every main chat gets the Dashboard tab; only Jarvis's has a card (Usage) so far.
- The estimate defaults to 10 seconds with nothing timed, and the screen says it is a guess.
- The phone has no usage dials in the header; they live on Jarvis's Dashboard page.
