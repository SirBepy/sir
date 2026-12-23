# Jarvis dashboard: feature catalogue, modes, priority and scheduling (S0 plan)

Status: S0, planning only. Nothing here is built. Written 2026-12-22 from Joe's two messages that day ("plan all the features first", "plan modes, a sleep mode when I am asleep"), the research report (preview slug `jarvis-dashboard-voice-research`), and a read of this repo. Joe's card answers on the report are settled, except the voice, which the voice research sub's finish changed (section 1 G0: a Settings picker, no default, Piper and the Kokoro female voices rejected); push-to-talk, no wake word yet; a small local model plus a voice check later; S0 planning first.

Three layout pictures sit beside this file. They are drawn with the app's own stylesheets and the real Feed and Plan card markup (`layout-a-ask-queue.png`, `layout-b-project-tiles.png`, `layout-c-one-inbox.png`; sources `layout-*.html`). Joe's first answer was "not sure which one, maybe we support multiple views, show me other views, maybe one even more minimal, I like A and B so far", plus the question of how three projects asking at once (1, 3 and 2 asks) should look and whether the existing tabs plus project icons would do. A second set answers that: `layout-a2-queue-three-projects.png`, `layout-b2-tiles-three-projects.png`, `layout-e-project-tabs.png` (the Feed's own `.fd-tabs` pair, one tab per project with a project mark and a count squircle), `layout-d-one-at-a-time.png` (the most minimal view: one ask and a strip of project chips). The project mark in those pictures is a drawn stand-in (an initial in a squircle) for the project's own face. Joe then picked A as the default and said to build only A and B (C, D and E are dropped), with tips for A. A third set answers those tips: `layout-a3-queue-icons.png` (A revised: icons only, calmer rows, a project strip with a panel underneath) and `layout-f-quiet-feed-bubbles.png` (an exploration he asked for: a very quiet cumulative feed as chat bubbles with a per-project filter). Joe then answered on A3: direction accepted with changes, drawn as `layout-a4-queue-one-badge.png` (one badge per project icon, no folds under Needs you, no Clear button) and `layout-g-mode-popup.png` (the mode shortcut popup with three cards); both were then rejected by Joe (numbers are loud, he likes seeing items; the popup had a shortcut hint and no Apply). Joe then rejected those too (a5 and h), and asked for variants: `layout-v6-projects-variants.png` (P1 to P3), `layout-v6-needs-you-variants.png` (N1 to N3) and `layout-v6-mode-popup.png`. He answered on those, and the current pictures are `layout-v7-needs-you-n1-line.png` (N1 with one continuous divider), `layout-v10-projects-p2-status.png` (P2 with one status circle per icon and a totals strip whose numbers follow the hovered project; P1 and P3 stay as drawn in v6, P1 is the default and all three are a Settings choice) and `layout-v8-mode-popup.png` (no explaining text, an info icon with hover text, centred cards, a one-line warning that opens into chats per project and then per chat). The a3 to a5, g, h, v6 and the v7 dots and popup pictures stay as history. Section 2 makes the screen a set of saved views rather than one layout; section 9 records what Joe settled.

What the pictures are and are not: desktop only (1280 px). Layout A maps onto the built phone pages (Needs you and Progress), so no phone picture was drawn; the phone is shown through `mountViewPhone` with real touch in S4, not here. The stuck row uses `ph-warning` because the trimmed Phosphor font the mockup links lacks the real mark (`ph-warning-octagon`); the built app draws the real one. The older pictures show a "Push to talk: Ctrl+Space" label (push-to-talk is settled, no wake word yet; the key was an example); Joe said that control and the Mode select leave the screen's own bar, so the A3 picture omits them (their new home is open, section 8). Project names and ask texts are sample data. Fonts are the mockup's fallback stack, since the app's theme variables come from the kit and were copied from the agreed Plan card page.

Words used: a **project** is a repo or group with a main chat; a **chat** is any chat in it; a **needs-Joe item** is anything the Feed contract says must never be invisible (a question card, a yes/no, a blocker on Joe, an only-you step, a draft to send, a reminder that fired, a refused merge, a stuck or dead chat; `docs/architecture/chat-dashboard.md`, "The ten kinds" and the blocker bullets).

## 0. What exists today (so nothing is rebuilt)

| Piece | What it does | Where (read this session) |
|---|---|---|
| Feed | Living topic cards per chat, ten kinds, kind icons with tooltips, quiet finish notes, mute / pin / dismiss marks ("Stop showing cards like this" is the mute mark) | `docs/architecture/chat-dashboard.md` (Topic marks, The ten kinds), `src/shared/chat/dashboard/feed-kind-marks.ts` |
| Plan card | One list per main chat: Running, Queued, Done by day, one 32 px line per feature | `docs/architecture/chat-dashboard.md` (Feature lines), `docs/design/plan-card-one-list.html` |
| Phone dashboard | Main chat only, two pages: Needs you and Progress | `docs/architecture/chat-dashboard.md` (the phone bullet) |
| Jarvis | A singleton router chat with fleet tools | `docs/mcp-surface-decision.md` |
| Modes | ONE current mode: a name, a flag list, an optional end time, stored by the daemon, set by any local program through `POST /hooks/mode`. Flags: `pause_chats`, `mute_conductor`, `test_without_asking`, `take_obvious_answer`, `park_blockers`, `stop_servers_when_done` | `src-tauri/src/daemon/modes/mod.rs:28-45`, `docs/architecture/daemon-messages.md` Modes section |
| What a mode does to a chat | Only adds one fixed sentence per flag to the chat's prompt (the `[mode]` rider). `take_obvious_answer` reads "A question with one clearly best answer is not asked: take that answer." The daemon never answers a card itself | `src-tauri/src/daemon/modes/rider.rs:29-36` |
| Scheduling | `scheduled-items.json`: kinds Message, NewChat, JarvisHygiene, MainChat; a one-shot time or a recurrence (a local HH:MM plus Daily, Weekly weekdays or EveryNDays); status Pending, Firing, Sent, Failed, Missed, Skipped; a shell guard; hold while in a meeting; pause. A 30 s tick, one hour grace before Missed | `src-tauri/src/sessions/scheduled_items.rs:142-186`, `src-tauri/src/daemon/schedule/mod.rs:38-41` |
| Reminders | A separate store and timer (`reminders.json`, `reminders/timer.rs`); fires a Feed card, bills nothing; "shares nothing with the `schedule` tool but the wall-clock time parser" | `src-tauri/src/daemon/reminders/mod.rs:1-6` |
| Speaking | Notification "Voice" mode speaks a template through a local Piper binary (4 voices) | `src-tauri/src/notifications/rules.rs:146-202`, report section 1 |
| Meeting gate, gaming mode | Pings drop in a meeting (Windows); gaming parks chats | report section 1 |

The two facts that shape everything below:

1. **"Needs Joe" is derived per chat, in the webview.** The Feed's liveness and the phone's Needs you count come from `ChatRenderer.messages` of one open chat (`dashboard-model.ts`, `dashboard-feed.ts`, `phone-counts.ts`). The daemon holds the marks and some sources (question cards it waits on, `cards::raise_card` entries, drafts, reminders) but there is no single daemon list "everything that waits on Joe across all projects". The dashboard cannot be built on the client's per-chat derivation. This is the first thing to build (S1).
2. **A mode is advice to chats today, not enforcement.** Sleep as a set of flags already works as a prompt note. The daemon does not hold or answer a card. Real Sleep needs the daemon to act.

## 1. Feature catalogue

Each row: what, and why (Joe's words or a measured fact). Letters are the groups used in the build order.

### A. What you see

| Feature | What | Why |
|---|---|---|
| A1 Ask queue | One ordered list of every needs-Joe item across all projects, drawn with the Feed's own kind icon, project, text and age; act in place (answer, snooze, dismiss) | "five projects asking me questions should follow a structure" |
| A2 Projects card (a Settings choice among three looks: P1, P2 with dots, P3; section 8 item 9) | The card shows the active projects in the priority order, no rank numbers, no "by your order" label, the project icon only (the name is a tooltip). **P1** is a list, one row per project with seven chat slots always: one icon per chat (asking red, working yellow, queued grey, finished-not-seen green check); with more than seven chats six show and the seventh is "+N" coloured yellow if any hidden chat is working, else grey if any is queued, else green (`layout-v6-projects-variants.png`, P1). **P2** is a bare horizontal icon strip with exactly one status circle in each icon's corner, the worst state winning (red if any chat is asking, else yellow if any is running, else grey if any is queued, else green if finished work is unseen; none otherwise) and a bottom strip that looks the same at rest and on hover and only its numbers change: at rest the running, queued and finished-not-seen totals across all projects ("11 running, 11 queued, 5 finished"), while Joe hovers a project icon that project's own numbers ("2 running, 2 queued, 1 finished"); the finished count is Joe's "maybe we even show how many you have done" and stays optional (`layout-v10-projects-p2-status.png`; the v6 totals-only P2, the v7 dots-under-icon P2 `layout-v7-projects-p2-dots.png`, the v8 picture and the v9 picture, which showed a chat-icon strip on hover instead of the numbers, are superseded because Joe could not tell which project had anything going on). **P3** is the strip with a thin work bar under each icon plus the same totals line (`layout-v6-projects-variants.png`, P3). P1 is the default; Joe changes the look in Settings and the app ships all three; the main chat checks back with him about a week after they ship to ask which he liked most, and the losers are then dropped. Clicking a project opens its own lines underneath (just the Plan card lines, no summary header) and clicking away closes it. "Finished, not seen" is the count of work that finished since Joe last looked at that project; the data for "since he looked" is UNVERIFIED (S1a reads whether a per-project seen mark exists; if not, a daemon-side mark is part of S1a). Whether names show instead of icons is a per-user setting (default icons only). The real project mark is the header's `.proj-face` (detected tech logo or monogram, `src/styles/misc-widgets.css`); the pictures draw a stand-in | Joe: "just the icons of the project", "opens a new window underneath", "let me customize it in settings for now, and then in a week you check back with me which one I liked most" |
| A2b Active only | The strip and queue show only projects that have something asking, running or in progress. Idle projects are hidden (Joe has about 30). An "All projects" link opens the full list with its order (also where the order is set). A project that just finished stays as a plain, slightly dimmed icon with no badge; clicking it shows what it did in the same panel, and it hides itself one day after it finished. There is no Clear button (Joe, round 3). Which events count as "active" (a queued sub, a scheduled item) is a default to settle in S1a | Joe: "I only want to see the active projects", "a day after working, it should automatically hide" |
| A3 No folded groups on the screen | Needs you shows only needs-Joe items. The Waiting on others and Done today folds are dropped from the main screen (Joe, round 3: "do we really need" them). Waiting and done stay reachable in a project's own panel and in E3, not as folds under the queue | Joe: asked whether they are needed; quiet kinds are never in Needs you anyway (section 5) |
| A4 Who holds the ball | Every waiting item names who it waits on (Joe, a sub, a ticket, CI, a person) | what comparable tools do (Devin, Copilot Agents) |
| A5 Saved views | The screen is a set of views. Joe's cut: build A (queue plus project strip, the default) and B (project tiles) only; C, D and E are dropped. The view choice lives in Settings, not on the screen. Filters ("Everything", "Only asks", "This client only") stay a later option. All views read the same daemon queue, so adding a view adds no data path | Joe: customizable what he sees; "the view should be in settings, not here"; "I think we only need A and B" |
| A5b Quiet cumulative feed (exploration) | An optional very quiet view: the same queue and quiet notes as chat bubbles (the Feed's bubble idea), one stream, a filter strip of project icons (All plus one per active project) and a running-projects count. Drawn once (`layout-f-quiet-feed-bubbles.png`) to see whether it beats A; not in the build until Joe says so | Joe: "something very quiet that only shows us the cumulative feed ... filter per project" |
| A8 Running count | The header says how many projects have something running ("3 projects running") | Joe: "I would also like to know how many projects have stuff running" |
| A9 Calm rows (N1) | An ask row leads with the project's big icon (no name, the name on hover), then the Feed card; one continuous thin divider line runs the full height of the list between the icons and the cards (not a loud per-card side line); no time on the row (the age shows on hover). Picture: `layout-v7-needs-you-n1-line.png` | Joe: "the line on the side feels a little bit loud", "show the time on hover" |
| A6 Density | Comfortable or compact rows; how many Done lines stay open | fits phone and desktop |
| A7 Phone pages | Needs you = the ask queue, Progress = the project lines; same data as desktop | the built phone pages map 1:1 |

### B. Priority and order

| Feature | What | Why |
|---|---|---|
| B1 Project priority | One ranked list of projects | "choose the priority of projects" |
| B2 Kind order | Question and yes/no, then stuck on Joe, then only-you, then draft, then a fired reminder | the report's spoken order, kept for the screen too |
| B3 Tie rules | Section 3 | five projects asking at once |
| B4 Time-of-day profiles | A named profile (hours and days) carries its own project order and show rules | "certain projects take higher priority at certain times" |
| B5 Pinned project (Focus) | "Focus on X for the next hour": X first, the rest wait unless urgent | report mode Focus |
| B6 Urgent override | A blocker on a release gate or a client deadline can outrank the order, only by a rule Joe set | open question 8.3 |

### C. Interruptions

| Feature | What | Why |
|---|---|---|
| C1 Level per kind | Speak now, speak at the next pause, show only | not every card deserves a voice |
| C2 Per-project reach | A project is "screen and voice", "screen only" or "muted"; builds on the Feed's mute marks | "Stop showing cards like this" exists per topic; this adds the project level |
| C3 Quiet triggers | Meeting detected (exists), gaming mode (exists), a manual "quiet for 30 min", later a calendar block | report |
| C4 Repeat rule | An unanswered ask is spoken at most twice, 10 minutes apart, then only shown | report |
| C5 Phone push level | Which kinds push the phone, per mode | Away mode |

### D. Modes

| Feature | What | Why |
|---|---|---|
| D1 Mode select | Settings holds the mode choice. The popup opens from the app's command palette ("Mode" is one of its commands, so there is no shortcut hint in the popup) or from a shortcut Joe sets. It is three equal cards laid out horizontally, each a big centred icon with its name under it (Normal, Gaming, Sleep), with no explaining text on the card and the icon and name truly centred in it: a small info icon in the card's corner shows what the mode does on hover only. An Apply button (and Cancel) commits the choice. Picking Gaming or Sleep shows a warning that is one short line (Gaming: "Chats will be paused"; Sleep: "Chats will pause when they ask") with the affected project icons (names on hover) and a "Details" control. Details opens columns per project ("Chats that will pause" and "Keeps going") with one icon per chat and how many chats the project has; a project row opens one level further to the exact chats by name. Picture: `layout-v8-mode-popup.png` (warning closed with the info tooltip showing, Details open with one project opened, and Gaming). Later "sleep mode" by voice. Not in the dashboard's own bar. UNVERIFIED: whether the app has a command palette to hold a "Mode" command (to read in S2; if not, S2 adds one or uses a hotkey) | Joe: "I would toggle the sleep mode"; "mode at the desk, I'm not sure we're gonna be putting that there" |
| D2 Sleep | Section 4 | Joe's night rule of 2026-12-16 as a mode |
| D3 Away, Focus, At the desk, Hands-off, Meeting, Gaming | Section 4 | report 3b |
| D4 Mode log | The daemon records what each mode did on its own (answers taken, items held), undoable where it can be | morning summary needs it |
| D5 Mode schedule | A mode or profile switches itself at a clock time ("Sleep at 02:00 if I forgot") | one clock, section 6 |

### E. Summaries

| Feature | What | Why |
|---|---|---|
| E1 Morning summary | What the app decided for you (each with Undo or a follow-up card), what waits, what ran overnight | Joe: "show me tomorrow what you did" |
| E2 Evening summary | What finished today, what waits tomorrow | report |
| E3 "What is new?" on request | A read of the quiet kinds (done, note, waiting, look) | the quiet kinds are never spoken on their own |

### F. Scheduling (the rework, section 6)

F1 one time model for items, reminders, modes and profiles; F2 actions beyond "send a prompt" (set a mode, start a queued todo); F3 capacity and priority when many things fire at once; F4 catch-up policy per item; F5 one place to see what is scheduled.

### G. Voice (later slices, listed only)

G0 Voice picker in Settings (added by the voice research sub's finish): a list of many voices, each with its pros and cons, and NO voice selected by default (the first spoken line shows a toast that asks Joe to pick one in Settings, never a silent fallback). Joe's likes so far: Pocket Alba, George, Peter Yearsley. Rejected: Piper, and the Kokoro female voices. Still being hunted: a JARVIS-like British male voice. This replaces the earlier "Piper now" default; the Piper path stays only as one pickable entry if Joe wants it back. G1 spoken asks through the chosen voice (the picker's choice, never Piper by default); G2 push-to-talk answers; G3 wake word; G4 spoken requests to Jarvis; G5 Kokoro voice and phone voice; G6 no wake word experiment. Decisions already taken are in the header. Nothing about voice is designed further in this round.

## 2. Customizability: what Joe chooses, per project and per mode

One settings object, daemon-side, every field `#[serde(default)]` (CLAUDE.md rule on settings-reachable structs; an incomplete sub-object once cost Joe 7 settings, todo 785). Working name `AttentionConfig`; it joins `Settings` and syncs like the other settings.

| Choice | Scope | Default |
|---|---|---|
| Project order (B1) | global | the current project list order (UNVERIFIED that list order is Joe's wish; asked in 8.2) |
| Order override | per profile: only the projects the profile moves; the rest keep the global order | none |
| Reach: screen+voice, screen only, muted (C2) | per project, with a per-mode override | screen only |
| Sleep may take stamps | per project | off |
| Level per kind (C1) | per kind, with a per-mode override | question and stuck: speak now; only-you and draft: next pause; the rest: show only |
| Phone push (C5) | per mode | At the desk: none; Away: asks only; Sleep: only chosen failures |
| Show rules | per saved view: which kinds and projects reach the screen | Everything |
| Density (A6) | per device (desktop and phone differ) | comfortable on desktop, compact on phone |
| Profiles and schedule (B4, D5) | global; a profile may carry a saved view (A5), so "asks of project X show only 09:00 to 17:00" is a profile whose view hides that project's quiet rows and whose reach is screen only (needs-Joe rows still show) | none until Joe makes one |

Counts (Needs you, Waiting, Done, a project's ask count) are drawn as squircles with equal width and height, never ovals (Joe's rule). A mark that is new to the screen gets a hover tooltip, not a status word.

What Joe may never switch off: needs-Joe items the daemon knows stay visible on the screen in every mode, view and reach setting (an item only a chat's transcript holds is the parity gap of section 3, closed by moving its derivation into the daemon). Muting a project silences voice and push, never the row (the Feed contract's "nothing needing Joe can be invisible"). A view that hides asks is not offered.

## 3. Priority model

### Order key

The daemon sorts needs-Joe items by this tuple, first difference wins:

1. Focus pin (B5): items of the pinned project come first.
2. Urgent override (B6), only if a rule marks it (section 8.3).
3. Project rank in the active profile (profile override, else global).
4. Kind order (B2): question or yes/no, stuck on Joe, only-you, draft, reminder.
5. Age: the item that has waited longest first.
6. Stable key (the topic key), so two renders never swap equal items.

### Five projects asking at once

The queue is one list in that order. The first item is the one "next": it is drawn highlighted and is what voice reads. The voice reads one line and ends "and four more", so a top project with eight drafts never makes voice read all eight before a lower project's blocker: the screen shows the full order, the voice only the head. Items of one project stay together under rule 3 then rule 4, so a project with a question and a draft shows the question first.

Tie rules for the cases a list alone does not settle:
- Ranks are positions in one list, so two projects never share a rank. A project missing from the list (new, or not yet ranked) sorts after every ranked project, by rule 4 and 5. Before Joe has ranked anything, rule 3 has nothing to sort on and the queue falls to kind then age; the screen says "no order set" once, with a link to set it.
- A muted project's rows, and a row whose chat is closed or dead, sort by the same key; mute and chat state change voice and push, never the position.
- A stuck-on-Joe item of a low project does not jump a higher project's question: project rank is Joe's own statement of what matters, and only the urgent rule (B6) overrides it. A new item of a higher project does not interrupt a line already being spoken; it goes first in the queue and is read next. Reading never repeats an item Joe already heard unless it changed (C4).

### Where the order is computed

By the daemon, never the client (memory "Group in the data, not in the client"; the same rule as the Plan card's Done days from `list_done_history`). The daemon returns each item with its rank and `rank_reason` (for a tooltip: "project 2, question, waited 14m"). The desktop, the phone and the voice all read that list. A client that re-sorts would make the Mac, the phone and the PC disagree.

### Time-of-day

A profile is a named set of the above (order override, reach, levels) with a clock rule (weekdays, start, end). Exactly one profile is active; outside every rule the default applies. Overlap is refused when saving, not resolved at run time. Example: "Work 09:00 to 17:00 weekdays: client projects first"; "Evening: Sir and personal first". A manual mode on top wins (section 4, precedence).

### Proof needed first

A parity test: for the same fixture chats, the daemon queue contains every item the Feed marks needs-Joe, and nothing the Feed marks quiet. If the daemon cannot see an item the Feed shows (an item that exists only in a chat's transcript), that gap is S1's first finding, not a hidden failure. UNVERIFIED today how much of the Feed's needs-Joe set the daemon can reproduce. Likely blind spots to test first: a question a chat typed as plain text instead of through the ask tool; a "stuck on Joe" reading that only the client makes from messages; cards on a paired machine unless mirrored through `machines::mirrored_owner`; the Feed's per-topic mute state if it is held client-side. For each gap the fix is to move the derivation into the daemon (the same rule as the Plan card's Done days), never to let the dashboard read the client.

## 4. Modes

### Rules that hold for every mode

1. **A mode is a named bundle: behaviour flags, show and voice rules, an optional order override.** A time-of-day profile is the same thing switched by the clock, so there is one mechanism and one place to schedule (section 6).
2. **Grouping and ranking come from the daemon's data, never the client.** A mode changes what the daemon does and what it sends; the client only draws it.
3. **Precedence, highest wins whole:** a manual mode, then an event mode (meeting, gaming), then the clock profile, then At the desk. No merging of two modes' fields. One exception: the never-touch list below is a constant in code, not a mode field, so no mode can loosen it. **Focus is not a mode but an ordering overlay** (the pin, B5) that works on top of any mode, Sleep included: it changes the order of the queue, never what the mode answers or holds. The table below lists it only because Joe selects it in the same place.
4. **Only a mode Joe switched on, or one he scheduled himself, ever acts for him.** No mode starts itself from a guess. An event mode (Meeting, Gaming) only silences; it never answers, holds or sends anything for him. A scheduled start of an acting mode is allowed only while the daemon sees Joe away (idle) or after he confirms on a card; the idle signal is UNVERIFIED (the meeting gate shows a presence check exists on Windows, which signal the Mac has is not read), so until it is read, a scheduled Sleep starts prompt-only and raises a card.
5. A mode that acts for Joe writes every action to the mode log (D4) before doing it, so the morning summary and Undo read one record.

### Sleep (the one Joe asked for)

Source: his 2026-12-16 night rule ("if it is simple, like is this good, just do it and show me tomorrow; if it requires something from me, the most obvious answer if safe, or leave it for tomorrow"; "dont ask me anymore questions, chats that will have questions should be scheduled for tomorrow").

| Part | What the daemon does |
|---|---|
| Starts | By hand (select, hotkey, later voice). Optional scheduled start and end ("Sleep 01:30 to 09:00"). The schedule is a `SetMode` item written only from Joe's own UI; the item stores only a mode id, never flags: at fire time the acting flags come from the Sleep definition that only the in-app RPC can write, so a restored or hand-edited item cannot carry one (table test), and rule 4's idle check still applies at its start. If the idle signal cannot be read, or the confirm card is unanswered at the start time, Sleep stays prompt-only, so a forgotten Sleep never acts. Ends at the end time or by hand |
| Class 1, taken for him | **Sleep answers exactly one thing**: a question card carrying the daemon-set `final_stamp` flag (only a sub's stamp sets it, `daemon/subchats/stamp.rs:1-13`), matched on that flag and never on option text. It is an allowlist, not a denylist: the daemon answers Good only when it can prove from its own data that (a) the sub has no pending merge-back and no unpushed commit, (b) the same job holds no draft or only-you step, (c) the project is not under a release gate, and (d) the card was raised by this daemon (a card forwarded from a peer machine is never taken). If any one of these cannot be computed, the card is held. UNVERIFIED: whether per-sub git state (a), a job-to-card link (b) and a release-gate flag (c) exist in daemon data today; the first tasks of S2 are to read each, and to read the idle signal on Windows and on the Mac. If none is computable, Class 1 never fires, which is safe, and S2's Sleep is Class 2 only until the data exists. It then logs the answer and the chat continues. "Fix first or ship?" is a real choice with no `final_stamp`, so it is held. Shown in the morning |
| Class 2, held | Every other card: not answered, not pinged; it stays in the on-screen queue in the order of section 3 (needs-Joe rows are never hidden, section 2) and is the morning list. The asking chat is told by the existing rider (`park_blockers`) to stop that line of work and carry on with other work. Sleep's held list is only what the daemon saw: a card that exists only in a chat's transcript is not held (section 3, "Proof needed first"), so the S1a parity test is a hard gate for S2 |
| Class 3, the obvious safe default | NOT in the first Sleep. Taking a "recommended" option on a real choice needs a trustworthy safe test; a badge is the asker's opinion. Offered to Joe as an open choice (8.4), default off |
| Never touched | The rule above already answers only `final_stamp` cards; this list is the table test that proves it. Held in every case, never answered: any permission card (no "trusted set" exception), any secret or login card (`request_secret`, `capture_secret_from_page`), broker cards (`api_card`, they add tokens or policy rows), `project_mcp` approvals (a stdio server runs on his PC), clarify and typed-quote cards, a card forwarded from a peer machine, and anything touching git push, a release, a version bump, billing (the metered key, API credit), a send to another person (a draft is held, never sent), a delete or a merge refusal |
| Keeps running | Queued and running subs, retries (`net_retry`), scheduled items, long local runs under the gentle limits (global lesson `local-gpu-runs-gentle-limits`) |
| Quiet | `mute_conductor` (no turn sound, no push), no voice, listening off |
| Wake-up exceptions | Only failures Joe chose in advance (default none), as a phone push. `mute_conductor` drops the phone push today (`modes/mod.rs:30-31`), so an exception needs its own allowlist entry that bypasses it, or a separate flag. Never a question |
| PC sleep | Optional: when the queue is empty and nothing runs, the PC sleeps (`/sleep-when-done`'s idea) |
| Morning summary | Section 5, E1 |

Open parts of Sleep are in 8.4 and 8.5. Release at night: Joe said on 2026-12-16 to release, then to pause the release; both are on record, so Sleep never releases.

### The other modes the report named

| Mode | Does on its own | Still held | Tells you |
|---|---|---|---|
| At the desk (default) | Nothing new | Every ask | Screen and sound; voice only if Hands-off |
| Away (out, phone only) | Same as at the desk | Every ask | Phone push for asks; nothing spoken on the PC |
| Focus (one project) | Other projects keep running | Asks of the focused project now; the rest wait unless urgent | Voice and screen for the focused project only |
| Hands-off (later) | As at the desk | Every ask, never answers for him | Spoken in order, answered by voice (later slices) |
| Meeting | Switches itself (exists, Windows) | Every ask | Silent |
| Gaming | Switches itself (exists) and parks chats | Every ask | Silent |

Meeting is a separate gate today, not a mode (`schedule/gate.rs`), and `gaming` is a mode that replaces whatever mode is set (the reviewer read `set_gaming` calling `apply_locked`, `modes/mod.rs:392-398`; UNVERIFIED by me). The store holds ONE `ModeState`, so precedence layers (manual over event over clock) need a layer model: Chosen: an event mode (Meeting, Gaming) is stored as a second slot that only adds silence. It never clears the acting flags or the holds of a manual Sleep, so Sleep's behaviour is the same all night. Gaming's existing "park chats" effect stays, applied on top. This is S2 scope, not "no behaviour change".

### How this extends the built mode store

`ModeState` gains new optional fields, all `#[serde(default)]`: a profile id and an order override. The daemon-side behaviour flags (`hold_questions`, `auto_good_stamps`) go in a SEPARATE closed list `DAEMON_ACTING_FLAGS`, not in `KNOWN_FLAGS`: the route, the tray toggle and expiry share one `normalize` path (`modes/mod.rs:127-165`), and putting them in `KNOWN_FLAGS` would make the unauthenticated loopback `POST /hooks/mode` accept them. `normalize` takes a caller argument; only an in-app caller (a new RPC method on the desktop pipe, no `TRANSPORT_TABLE` row) may set an acting flag, and a POST carrying one is refused with the fix named (table test). A mode named "sleep" sent by the outside timers app with the old flags stays prompt-only: it never makes the daemon answer anything. `KNOWN_FLAGS` stays closed (an unknown flag is dropped and logged). An old `mode.json` that already holds "sleep" loads as before.

## 5. How the built Feed pieces fit (nothing is redesigned)

| Built piece | Role in the Jarvis dashboard |
|---|---|
| Feed kind icons and tooltips (`kindMarkHtml`, `markOf(kind)`) | The ask queue and the project lines draw the same mark through the same functions. No new icon set, no label |
| Quiet finish notes (done, finished, note, waiting, look) | Never in Needs you and never spoken. They live in the folded Done and Waiting groups and in E3 |
| "Stop showing cards like this" (the mute mark) | Becomes the per-topic level under the per-project reach (C2). A muted topic is silent on voice and push, and still a row if it asks Joe |
| Feed | Stays the per-chat card list. A row in the ask queue opens that chat's Feed card (`ticket:<id>` topic key); the queue is the cross-project index, not a second Feed |
| Plan card | Stays per main chat. Project lines reuse its chat trail (`pf-trail`: one kind icon per chat, coloured working, asking or finished) |
| Phone pages | Needs you = the queue, Progress = the project lines (A7) |
| Contract "nothing needing Joe can be invisible" | Extended: every needs-Joe Feed card is in the queue (the parity test in section 3), and no mode, view or reach hides a row |
| Cards are quiet (Joe, 2026-12-10) | The queue adds no status word and no extra button beyond the card's own two |
| No "built, committed, not pushed" noise (Joe, 2026-12-21) | The queue and the summaries never carry a line that only restates a finish |

## 6. The scheduling rework

### Current state (read this session)

- **Five clocks that do not know each other** (the scheduler tick, mode tick and grace values are verified; the reminders timer, meeting gate and rate-limit reschedule files were named from the doc comments and not re-read: UNVERIFIED in detail): the scheduler tick (30 s, `daemon/schedule/mod.rs`), the reminders timer (`reminders/timer.rs`), the mode end-time tick (15 s, `modes/mod.rs:58`), the meeting gate (`schedule/gate.rs`), and the rate-limit reschedule (`rate_limit.rs`). A mode's own schedule lives OUTSIDE the app: the daemon says a "timers app owns schedules and the OS side and sends the flag list" (`modes/mod.rs:1-6`).
- **Items only send text.** The four kinds start or feed a chat with a prompt. Nothing schedules a mode, a profile, a queued todo or a summary.
- **Recurrence is thin:** a local HH:MM with Daily, Weekly weekdays or EveryNDays. No window ("09:00 to 17:00"), no date range, no exception day, and no stated rule for time-zone travel or DST beyond "local at fire time".
- **Catch-up is one number:** `Settings.schedule_grace_secs`, default 3600; a missed item becomes Missed. No per-item choice between "run late", "skip" and "run once on wake".
- **Capacity is partial:** stagger slots (`outcome.rs` `next_stagger_slot`), a spawn cap and a rate-limit prefix exist, but no priority between two items due the same minute, and nothing that knows Sleep is on.
- **A guard is a shell command**, desktop-only (`schedule.rs` GUARD_LOCAL_ONLY). Fine; it stays desktop-only.
- **Machines:** the store is one file per daemon. UNVERIFIED how a Mac's schedules relate to the PC's.

### Gaps against what Joe asked

1. He cannot say "Sleep at 02:00" or "client projects first 09:00 to 17:00" inside the app.
2. Modes, profiles, reminders and items have four stores and four editors.
3. No priority when things collide, and nothing says what a night's schedule will cost in subscription use.

### Proposal (design round first, build later)

One **Clock** model used by every time-based thing:

- **Trigger:** `at` (one time) or `every` (the existing rule set) plus an optional window (weekdays, start, end), an optional `from` and `until` date, and an `except` list of dates. Stored as local wall time plus the zone name it was written in, so a travel or DST change is a stated rule and not a surprise.
- **Action:** one of SendPrompt (today's Message, MainChat, Jarvis hygiene), NewChat, Remind (today's reminder), SetMode and ClearMode (new), StartQueued (new, a queued todo or sub). The first four map to what exists, so nothing in `scheduled-items.json` changes meaning. New actions are added as new variants on the existing `ScheduledKind`, not as a parallel field, so the `#[serde(tag="type")]` wire shape and the exported TypeScript types stay compatible. A scheduled SetMode never replaces a mode Joe set by hand (it is skipped and logged, like a guard skip), and a scheduled ClearMode clears only a mode whose `set_by` is that schedule. A missing zone on an old item means "machine local at fire time, as today"; `fire_at` stays UTC RFC3339 and `Recurrence.time` stays a bare local `HH:MM` (`scheduled_items.rs:94,146`), so only items written after the change carry a zone. A migration test loads an old-shape item.
- **Prerequisite, before any new variant ships:** `load_map` in `scheduled_items.rs` (about lines 298-303, read by the reviewer) returns an empty map on any parse failure and the next upsert overwrites the file. The mode store keeps an unreadable file as `.bad`; this store does not. Giving `scheduled-items.json` the same `.bad` handling lands in S2, before the scheduled-Sleep `SetMode` variant (the first new variant), because adding fields widens the data-loss risk. S5b's row below then starts from the new variants only.
- **Priority and capacity:** each trigger has a priority; when several are due in one tick the daemon starts them by priority within the existing spawn cap and stagger, and Sleep may lower the cap.
- **Catch-up per item:** run late (within N), skip, or run once at next start.
- **One list in the UI** (the existing Schedule view) with a lens per kind; no second editor.
- **Migration:** old items load unchanged (`#[serde(default)]`, new fields optional); a file that does not parse is kept as `.bad`, never read as empty (new for this store, see the prerequisite above).
- The existing 30 s tick stays the single clock; the mode end-time tick and the reminders timer fold into it only after the design round proves it keeps their one-minute behaviour. UNVERIFIED whether folding is worth the risk; the design round decides.

### What the rework does NOT replace in S2 and S5

The mode store, the loopback `POST /hooks/mode` route, and `scheduled-items.json` stay readable throughout. S2 (modes) and S5 (priority and profiles) ship on the old clocks plus one new SetMode action; the full model lands after its own design round, which is added to the build order as S5a.

### Open questions for the design round

- One zone per schedule or always the machine's? (travel)
- Does a profile switch interrupt a line already being spoken? (no, proposed)
- Who may create a trigger that spends subscription use: only Joe's UI and an approved `schedule` MCP add (as today), never a chat unprompted.

## 7. Build order

Same numbering as the report. Each slice names what proves it and what stays unproven. Every slice that acts for Joe gets a fresh reviewer. Each slice that is done and tested gets a release planned (Joe, 2026-12-21).

| Slice | What | Proof | Unproven | Reviewer |
|---|---|---|---|---|
| S0 | This plan, three layout pictures, Joe's pick | Reviewers ran until no new ideas; Joe's card | Everything below | Yes (plan) |
| S1a | Daemon attention queue: every needs-Joe item across projects in section 3's order (without the urgent step 2, a no-op until Joe sets a rule), exposed as one read; the parity test against the Feed derive; desktop-only read first | Fixture parity test; nothing in the Feed's needs-Joe set missing | How much of the Feed set the daemon can see today | Yes |
| S1b | The Settings voice picker (G0: many voices with pros and cons, none chosen by default, a toast when nothing is chosen) and spoken asks through the chosen voice in queue order, Stop key, quiet 30 min, meeting gate. Until S5 makes reach and level settings, voice reads every project and the per-kind levels are hardcoded to section 2's defaults | The existing Piper speak path and meeting gate | Piper and a voice installed on his PC and on the Mac; whether the order feels right | Yes |

**S1b built (2026-12-23):** how it works and what is still unproven is in `docs/architecture/speech.md`. The picker lists Pocket Bill Boerst (suggested), Alba, George, Peter Yearsley (liked), the four he did not like, and Piper (only while installed), each with pros and cons; the Stop key defaults to Pause (app focused); a global OS key is not built.
| S2 | Modes: select, Sleep (Class 1 and 2, never-touch table test, mode log, morning summary), Away, Focus pin. **Hard gate: S1a's parity test passes.** Away's phone push uses hardcoded defaults until S5. A scheduled Sleep ("01:30 to 09:00") is a `SetMode` item in the existing `scheduled-items.json`, the interim form of section 6's SetMode, with the idle check of rule 4; `.bad` handling for that store (section 6 prerequisite) lands in S2 before the new variant. A per-project "Sleep may take stamps" tag (default off) is part of S2. The morning summary is a Feed-style card at the top of Needs you with its own Undo, and the mode select shows the active mode | Mode store tests; a never-touch table test per entry with a "cannot compute means hold" case; a POST with an acting flag refused; gaming during Sleep (the chosen behaviour, section 4); a Sleep fixture night | Which stamps pass the allowlist in real use; Undo of a taken stamp; what failures may wake him; the idle signal on the Mac | Yes (acts at night) |
| S3 | Push-to-talk answers | Dictation STT works on his PC | STT on the Mac; matcher quality on real cards | Yes |
| S4 | The Jarvis screen: views A (default) and B only, per Joe, with the view choice in Settings and the mode and push-to-talk controls elsewhere; icon-only project marks via `.proj-face`, calm rows, the Projects card in three looks Joe switches between in Settings (P1 default, seven chat slots per row; P2 icon strip with a status circle per icon and a hover strip; P3 icon strip with a work bar plus totals; a week after it ships Joe is asked which he liked most), whose projects open their own lines and close on click away, Needs you as N1 (big project icon leading each ask, one continuous divider), active-only projects with the one-day auto-hide and no Clear button, no Waiting or Done folds under Needs you; phone pages on the same queue. Pictures to match: `layout-v6-projects-variants.png` (P1, P3), `layout-v10-projects-p2-status.png`, `layout-v7-needs-you-n1-line.png` and `layout-v8-mode-popup.png` | Visual review of every state, agreed picture beside the built one, phone through `mountViewPhone` with real touch | Density with real load | Visual |
| S5a | Scheduling design round (section 6), design only | Reviewers until no new ideas; Joe's picks | the zone, catch-up and fold-in questions | Yes (plan) |
| S5 | Priority order UI, profiles (the urgent rule B6 only if Joe asks later), per-project reach and level settings, on the same mechanism as modes, running on the old clocks plus SetMode | Queue ordering tests per tie rule; profile overlap refused on save | Time-of-day feel over a real week | Yes |
| S5b | The Clock model's build: the remaining new `ScheduledKind` variants (the `.bad` handling and SetMode landed in S2), priority and capacity, catch-up per item, one list in the Schedule view | Migration test with an old-shape item; priority tests; the parse-failure test | Whether folding the mode and reminder timers into the one tick keeps their timing | Yes |
| S6 | Wake word | none | False wakes, CPU on both machines | Yes (privacy) |
| S7 | Spoken requests to Jarvis | Jarvis router exists | the three prerequisites of 2026-12-16 | Yes |
| S8 | Kokoro voice, phone voice | none | Android WebView speech; sherpa-onnx in Tauri | Normal |
| S9 | No wake word experiment | none | Accuracy on his voice | Yes |

**S1a notes (built 2026-12-23; the full account is `docs/architecture/attention-queue.md`).** The read is the daemon method `attention_queue` (`src-tauri/src/daemon/attention/`), desktop pipe only (absent from `TRANSPORT_TABLE` on purpose, pinned by a test). It returns items with stable ids (`<chat id>/<topic key>`), kind, project, age, rank and `rank_reason`, in section 3's order without the urgent step 2; Joe's order and Focus pin live in `Settings.attention` (`project_order`, `focus_project`), both `#[serde(default)]`, with no UI yet. The parity test is one fixture (`tests/fixtures/attention-parity.json`) read by a Rust test and by a vitest test that runs the Feed's own derive. What S1a leaves out, because the daemon cannot see it today (every read also lists these as `gaps`): a chat's own `send_message` cards (they live only in its transcript, the largest gap, so S2's Sleep does not hold them yet); plain-text questions and client-only "stuck on Joe" readings; a sub that kept working after its blocker (no two-minute clock daemon-side); a checklist ticked to the end and a chat report folding into a sub's ticket card; rodge's Gmail drafts and chats on a paired machine; and the stopped-sub state is an approximation. The "finished, not seen" count of section 1 row A2 is not queue data and no per-project seen mark exists yet (only a per-chat one), so it stays with S4.

S1 to S4 are what Joe asked for in words ("what I see and when", priority, modes). S5a and S5b are the only additions to the report's list; they keep the scheduling rework from being smuggled into S5 and give it its own build slice.

## 8. Open questions for Joe

Real choices for Joe (asked on the card that ends this round):

1. **Views (answered):** A is the default, B is the second view, C, D and E are dropped. See section 9.
2. **Which stamps Sleep may take (blocks S2):** answered by Joe: only projects he tags.
3. **Urgent override (B6):** answered by Joe: not now, his own order is final; revisit later.
4. **Project order seed (S1):** decided in the plan, not asked: the list is written once by Joe; until then the queue falls to kind then age and says "no order set".
5. **Mode switch (answered):** Settings plus a shortcut popup of three cards. Push-to-talk's home is not decided (a global hotkey with no screen control is the default until S3).
6. **The bubbles feed (answered):** planned after A and B, not built now.
7. **Numbers (answered):** one icon per chat, a number only above three (A2, `layout-a5`). The threshold of three is Joe's rough number ("I'm not sure"); revisit with real load.
9. **Projects card and Needs you variants (answered, section 9 sixth card):** P1 is the default Projects look, Joe switches among P1, P2 (status circles) and P3 in Settings and the main chat asks him in a week which he liked most; Needs you is N1 with one continuous divider. Background: Joe rejected A4 and A5 ("I absolutely hate it"). Drawn as variants in `layout-v6-projects-variants.png` (P1 seven slots per project row, P2 bare icon strip with a running and queued totals line, P3 the strip with a work bar under each icon) and `layout-v6-needs-you-variants.png` (N1 the project's big icon leads the row with no side line, N2 chat bubbles, N3 one quiet line per ask). P1 is Joe's own idea: seven slots always; with more than seven chats six show and the seventh is "+N", coloured yellow if any hidden chat is working, else grey if any is queued, else green. Questions and finished work are not counted in the P2 and P3 totals (questions are seen in Needs you; finished matters little). He may combine one projects variant with one Needs you variant.
10. **Mode popup warning (later, not blocking):** Joe accepted the popup as "good enough for now" and wants the warning section improved in a later round. The current form (one short line, Details opening chats per project) is what S4 builds until then.
8. **Is a panel open on first show?** Joe first wanted the panel to focus the top-priority project; his latest words describe click to open and click away to close. Default taken: closed until clicked.

Defaults taken in the plan, not asked (each is the safe choice; Joe may change any):

- **Sleep class 3** (taking a recommended option on a real choice): off; revisit after a week of morning summaries.
- **Sleep failures that may wake him:** none to start.
- **Undo of a taken stamp:** a follow-up card that reopens the question; a git revert is never automatic.
- **Mode precedence:** manual over event over clock, highest wins whole; Focus is an ordering overlay, not a mode, so a Meeting never fights a Focus pin.
- **A scheduled NewChat or Message at night:** counts under Sleep like any chat, so its questions are held for the morning.
- **Per-profile order:** global order plus per-profile overrides, so a new project needs no edit in every profile.

## 9. Decisions record

Joe's answers, 2026-12-22 (first card):

- **Sleep stamps:** only projects he tags ("Sleep may take stamps", per project, default off).
- **Urgent override:** none for now, his own order is final; revisit later (B6 stays in the catalogue, not built in S5 unless he asks).
- **Layout:** not picked. He likes A and B, wants multiple views and a more minimal one, and asked how three projects asking at once should look; the second set of pictures answers that and a second card asks the default and the first views.

Joe's answers, 2026-12-22 (second card, default view and views to build):

- **Default view:** A (queue plus project strip). Build **A and B only**; C, D and E are dropped ("all bad").
- **Settings home:** the view choice goes in Settings, not on the screen. The Mode switch and push-to-talk leave the screen's bar; their home is open (8.5).
- **Rows:** drop the "Row 1" chip; the side line softer and thinner; the time only on hover; project marks as icons with the name in a tooltip (a per-user setting for names).
- **Project strip:** no "by your order" and no numbers, just icons; clicking one opens a panel underneath that starts on the top-priority project.
- **Active only:** with about 30 projects only active ones show; an "All projects" button shows the full list and its order; a project with nothing asking, running or in progress hides; a finished project keeps its icon and auto-hides after a day (no Clear button, see the third card).
- **Count:** the header says how many projects have stuff running.
- **Exploration asked:** a very quiet cumulative feed as chat bubbles with a project filter (drawn as F, not decided).

Joe's answers, 2026-12-22 (third card, on the A3 picture):

- **A3 direction:** accepted ("I do prefer this") with changes, drawn as A4 (`layout-a4-queue-one-badge.png`).
- **Needs you:** no Waiting on others and no Done today folds.
- **Project strip:** no Clear button. Clicking any icon, including a finished one, shows everything about that project underneath, and clicking away closes it. One badge per icon in one corner, always the number of chats running, red if any is asking, yellow otherwise. No check mark and no yellow dot. He still finds numbers loud but sees no better way to show chats running (8.7).
- **Panel:** he liked seeing queued, in progress and asking counts at a glance per project; the A4 panel header does this.
- **Bubbles feed (F):** plan it after A and B, not needed now.
- **Mode:** Settings only, plus a shortcut popup with three horizontal cards (Normal, Gaming, Sleep), drawn in `layout-g-mode-popup.png`. The shortcut is an example.

Joe's answers, 2026-12-22 (the card on A4 and the mode popup; both rejected):

- **A4:** bad. The panel's summary of counts is not wanted when a project is opened; "I like seeing items. I don't like numbers. If there's more than three of something, show the number". The word "queued" overflowed the line and should not be there at all. He wants a list, not a horizontal icon strip: a list of project icons with the per-state icons in line with each (like today's dashboard glance), a number only when a state has more than three, plus how many were finished that he has not viewed. Drawn as A5.
- **Mode popup:** it opens from the command palette (Ctrl+Shift+P menu) where "Mode" is one of the commands, or from a shortcut; no shortcut hint inside the popup. Each mode is a big centred icon with its name under it; a description shows only for the picked mode; an Apply (OK) button; a warning naming the affected projects (Gaming: which projects will pause; Sleep: which projects are not autonomous and will stop and wait when they ask). Drawn as H.
- **Voice (from the research sub's finish, relayed by the main chat):** a Settings voice picker with many voices and their pros and cons, none picked by default plus a toast; likes Pocket Alba, George, Peter Yearsley; rejected Piper and the Kokoro female voices; a JARVIS-like British male voice is still being hunted (G0, S1b).

Joe's answers, 2026-12-22 (the card on A5 and the popup H; both rejected, "back to the drawing board"):

- **A5:** hated. He suggests going back to the dashboard's existing Running, Today and Yesterday sections with seven icons per row, always: if more than seven chats, six icons and the seventh is a "+N" whose colour is yellow when a hidden chat is running, else grey when one is queued, else green. Also asked for more variants, including the horizontal icon strip with some way to show how much work there is without numbers, a total of running and queued across all projects (done and questions not needed, questions are visible in Needs you), and Needs you variants, one with a big project icon as the row's prefix and no left divider line ("the project is saying this"). Drawn as P1 to P3 and N1 to N3 (item 9). The existing Running, Today and Yesterday rows are the Plan card's own sections (`docs/architecture/chat-dashboard.md`); P1 applies that seven-slot idea per project instead.
- **Mode popup H:** no description text under the mode titles; picking a mode shows its text underneath, in a box like the warning; project icons instead of project names everywhere, with the name on hover; card contents vertically centred. Drawn as `layout-v6-mode-popup.png` (Sleep picked and Gaming picked).
- **Pictures:** Joe saw the old pictures again on the earlier card, so every new picture gets a new file name (a card caches an image by its file name).

Joe's answers, 2026-12-22 (the card on the v6 variants):

- **Projects card:** not P2 as drawn ("I don't even know what's being worked on"); P2 could work with dots. Rather than pick, he wants the look to be a Settings choice for now (P1, P2 with dots, P3), and the main chat checks back with him in about a week to learn which he liked most. P2 with dots is drawn as `layout-v7-projects-p2-dots.png`.
- **Needs you:** N1 (the project's big icon leads), but the divider should be one continuous line, not a line per card. Drawn as `layout-v7-needs-you-n1-line.png`.
- **Mode popup:** "definitely getting there", still not ideal. No explaining text on the cards: a hover on the card or an info icon explains instead. The warning is structured in columns: a summary line first ("this many projects, this many chats will pause / will not pause"), expandable to which project and then which chat, with each project's queued chats where useful. Drawn as `layout-v7-mode-popup.png` (an info icon with hover text; the summary closed and open).
- **Follow-up owed:** about a week after the Projects card ships, ask Joe which look he liked most and drop the others. The main chat holds this, not the S0 plan.

Joe's answers, 2026-12-22 (the re-asked v6 cards, answered after the v7 pictures):

- **Projects card:** P1 is the default; the look is switchable in Settings; a week later Claude asks which he liked most. P2 must show which projects have anything going on: a red, yellow or green circle per icon (at least one asking, running or finished), and on hover of a P2 or P3 icon the bottom strip changes to that project's chats. Drawn as `layout-v8-projects-p2-status.png`.
- **Needs you:** N1, with one connected vertical line (already `layout-v7-needs-you-n1-line.png`).
- **Mode popup:** the explaining text is gone from the cards (hover or info icon only); the warning is one short line such as "chats will be paused", and clicking it shows a nicer breakdown with how many chats per project; the option cards' content must be vertically centred (the earlier build centred it only roughly). Drawn as `layout-v8-mode-popup.png`. His message was dictated, so the wording is not exact.

Joe's answers, 2026-12-22 (the card on the v7 pictures):

- **Layout:** "good enough for now". The mode popup's warning section is to be improved later (open, no design yet: section 8 item 10).
- **P2:** "you completely misunderstood": one circle per project only, the worst state winning: red if any chat is asking, else yellow if any is running, else grey if any is queued, else green. Drawn as `layout-v9-projects-p2-status.png` (adds the grey case; the v8 picture is superseded).

Joe's answers, 2026-12-22 (the last card, "Good" with one correction):

- **Approved:** the plan and the pictures, with the mode popup warning to be improved later (item 10). He noted that Claude asked the same question several times today; each re-ask was an old card answered late.
- **P2 hover:** not a chat-icon strip. The bottom strip must look exactly like the at-rest one and only change its numbers to the hovered project's ("2 running, 2 queued" instead of "11 running, 11 queued"), and may also show how many are finished. Drawn as `layout-v10-projects-p2-status.png`.

Joe has approved the plan; the v10 P2 picture is the only one drawn after his last answer.
