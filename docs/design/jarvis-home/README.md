# Jarvis home, design round 1

The agreed direction (Joe, 2026-12-25, decisions D4053, D4054, D4067): Jarvis is the home screen on desktop and phone, and there is ONE layout with two scopes, every project (Jarvis) and one project (that project's main chat dashboard). Round 1 is the all-project Feed with the asks moved inside it, plus a proper spot for usage. Joe's first look (D4162) added: no chat heads anywhere, Jarvis is the only way into a chat, the Dashboard and Chats buttons go. His second look (D4162 follow-up): no breadcrumb, always a back button, and the header gives back the space the chat heads held.

The dev server's TEST BUILD strip is hidden in the pictures (an installed app has none). Every picture was drawn from the real components (the main chat dashboard, the Feed, the Projects card, the tray's usage dials, the phone's account card) in the dark Void theme, by a design spec that injected what did not exist yet (faces on Feed cards, a project's back arrow, the Usage card frame, skeletons, and hiding what goes) with the app's own classes and tokens. The home is built now (rounds R1 to R8), so that spec is gone and these pictures stay as the agreed record; where a later decision of Joe's beats a picture (no bars across the top of Jarvis, D4597; the right rail as the desktop menu; the phone bar of picture 14, D4587, and the phone's two-page Jarvis with dials in its header, pictures 6 to 10, which `docs/design/phone-tabs/` replaced on 2026-12-31 with no bottom bar, three tabs and the dials on a Dashboard page; the round 8 Projects card in `docs/design/jarvis-projects-card/`), the built app follows the decision. `index.html` shows them all on one page.

## Pictures

| File | State |
|---|---|
| `1-desktop-all-projects.png` | Desktop, all projects (the home screen) |
| `2-desktop-one-project.png` | Desktop, one project opened (Conductor) |
| `3-feed-asks-inside.png` | The Feed with the asks inside it, close up, first card hovered |
| `4-usage-spot.png` | The Usage card, a dial hovered |
| `5-desktop-loading.png` | Desktop loading state |
| `6-phone-all-projects.png` | Phone, all projects, Needs you page (the Feed) |
| `7-phone-progress.png` | Phone, all projects, Progress page (Projects) |
| `8-phone-usage-tap.png` | Phone, a header dial tapped (the account's usage card) |
| `9-phone-one-project.png` | Phone, one project opened |
| `10-phone-loading.png` | Phone loading state |
| `11-desktop-sub-chat.png` | Desktop, a sub of Conductor opened |
| `12-desktop-menu.png` | Desktop menu without Dashboard and Chats |
| `13-phone-sub-chat.png` | Phone, a sub opened |
| `14-phone-nav-bar.png` | Phone bar without Dashboard and Chats |

## Decisions

- **All projects (Jarvis):** the header reads "Jarvis" with no project chip. The Feed leads the left column. The asks (tiny yes/no questions, blockers, do-this cards) are Feed cards and sort above news, as the Feed already does. There is no separate Needs you card and no Plan card.
- **Project faces:** on desktop each Feed card is led by its project's face (the Projects card's own 34px squircle frame), the name shows on hover. On the phone there is no width for a face column, so a 22px face leads the card's second line and the title keeps the whole width.
- **Usage spot (desktop):** a Usage card at the top of the right column, above Projects. It draws the tray's own dials, one per subscription, grouped by provider with the names under each group (the agreed grouping of docs/design/gemini-usage, variant B). Hover shows used and safe pace and the reset times. The chart icon in its header opens the full usage page (charts, skills, schedule). A row of usage cards above Jarvis was ruled out (D4076).
- **Usage spot (phone):** the existing header dial row sits in Jarvis's header; a tap opens the account's real usage card.
- **Jarvis is the only way in:** the chat heads go, both the desktop rail at the top left and the phone's stack. A project opens from the Projects card (or a Feed card's face), a sub from its project's Plan. A new project's chat starts by telling Jarvis ("spin up X", or just "about X, do this"), and Jarvis opens it.
- **One project:** the same layout through the project's main chat dashboard. The Feed holds only that project's cards (no faces needed); the right column holds the project's Plan.
- **Back, no breadcrumb:** every chat but Jarvis leads its header with one back arrow (the sub view's own `sub-back-btn`) that goes one level up: sub to its project, project to Jarvis. There is no breadcrumb (Joe did not like how it looked); a sub keeps its "Subchat of ..." line.
- **The heads' space is given back:** the header and the chips row no longer start 68px in for the heads column (`chat-heads.css`, and the phone main chat header in `phone-pages.css`). On desktop they line up with the dashboard's centred grid; on the phone Jarvis's title starts at the edge and a project's back arrow sits in the corner.
- **App bar and menu:** the app bar reads "Jarvis". The desktop menu keeps Jarvis, Schedule and Settings; Dashboard (its usage now lives on Jarvis) and Chats (Jarvis is the way in) go. The phone bar keeps the recorder, Jarvis and Settings.
- **Composer:** on Jarvis the placeholder reads "Tell Jarvis what to do, any project".
- **Loading:** every card keeps its place with `.v-skeleton` placeholders (Feed cards, dials, project rows, header dials). Nothing is ever blank.

## Unchanged here, owed to later rounds

- The Projects card is today's (P1). Its revamp (commits ahead or behind, todo counts, more detail) is design round 2.
- Project peek and the mic in the message box come later (D4054 left them out of round 1).
- The routing gaps for asks that do not reach Jarvis today are todo pc-2032.

## Polish notes for the build

- Feed card hover and focus states are the Feed's own; the face is a button with a focus ring and the project name as its accessible name.
- The Usage card's dial hover uses the tray's reset popup; the chart icon button needs the app's icon-button hover and focus.
- Cards appear and reorder with the app's motion tokens; no layout shift when the skeletons give way to content (same card heights).

## The built app beside these pictures

```bash
pnpm run visual-review -- jarvis-home --viewports phone,desktop
```

The `jarvis-home` scene (`e2e/view-harness/visual-review-scene-jarvis-home.ts`) shoots the BUILT app in the state of every picture here, its state names starting with the picture's number, plus the round 8 Projects card states the `jarvis` scene does not draw. Nothing is injected. Run it from Bash: PowerShell splits `phone,desktop`.
