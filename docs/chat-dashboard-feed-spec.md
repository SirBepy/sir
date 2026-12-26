# Chat dashboard Feed: build spec

Status: approved by Joe on 2026-11-29 (design sub `left-column-feed-design`, preview board slug `dashboard-feed-design`, decisions D41 to D56 in the main chat's decisions log). Where this doc and an earlier round of the board disagree, this doc wins. All four build steps are done (step 4, removing the old zones, 2026-11-29); the e2e and view-harness specs that still drive the removed cards are listed in section 11.

The Feed is ONE left-column zone of the chat dashboard that shows Claude's messages to Joe as colour-edged rows. It replaces six zones. Read `docs/architecture/chat-dashboard.md` before editing the dashboard, and the "Chat dashboard" hard rules in `CLAUDE.md` (a new card is one derive function plus one `ZONES` entry in `dashboard-model.ts` and its renderer in `dashboard-zones.ts`'s `ZONE_VIEWS`).

## 1. Zones removed and kept

Removed (become the one `feed` zone, left column): `answers`, `waiting`, `result`, `waitingElsewhere`, `notes`, `drafts`.

- `SECTION_DEFAULTS.drafts` and its `DASHBOARD_SECTIONS` row in `chat-defaults.ts` go.
- The Answers card's `.ax-host` DOM ownership moves to the Feed zone (a re-derive must never wipe an open row or a half-typed reply).

Kept (right column): Plan (without its result-summary line), Tests, Done, Attachments, Changes. Picks (the autopilot-run card) is untouched. A missed question card stays a Plan line. The question card itself never shows on the dashboard.

## 2. Row anatomy

A row is a neutral card (`.mc-card`: surface background, 1px border, radius 10px) whose own left border is 3px in the kind's colour, curved round both corners with the card radius (2026-11-30, Joe, decisions D191, D200: not a straight stripe, not an inset pill; `.fd-row` sets `border-left: 3px solid var(--fd-tone)` and no `::before`). There are NO chat names, kind labels, icons or avatars on a row.

Colour per kind (the board's `--mc-tone` classes, theme tokens only):

| Kind | Edge |
|---|---|
| answer, rating, a sub's answer or rating card, a sub's finish carrying a question, draft, preview, pending hand-off | `--color-primary` (blue) |
| blocker waiting on Joe | `--color-danger` (red) |
| blocker waiting on something else (a sub, a CI run) | `--color-border` (grey) |
| do_this, a sub's do_this, a sub's finish with a your_move row | `--color-warning` (amber) |
| report | `--color-success` (green) |
| call, discovery, correction (a sub's too), other artifacts, a sub's finish with only not_done rows | `--color-border` (grey) |
| dismissed or auto-cleared row, and a resolved sub blocker still listed | loses its colour (grey) |

Content:

- Top line: the verdict, then the time on the right.
- Below it ONE text (the message's text): two lines while closed, all of it once open. Every row starts closed. Click toggles.
- A pending hand-off shows a spinner next to its time and cannot be dismissed while live. It is labelled Checking.
- The time sits at the row's right edge. Hover or keyboard focus fades it out and shows Reply and x in its place, so the hidden buttons keep no space (2026-12-04); a clicked row's time comes back when the pointer leaves. On touch both show beside the time, and so does a dismissed row's restore arrow. Keyboard on a focused row: R replies, Delete dismisses.
- A draft and the note its chat sends in the same turn are one card: the draft leads (its tab is the default) and the note is its Note tab; a closed card is the plain draft, the Draft and Note tabs show only while the card is open (2026-12-20, `docs/design/feed-draft-one-card-tabs/`; the link is the `turn` the daemon stamps on both, see docs/architecture/chat-dashboard.md).
- A draft row is a question card that is edited where it stands (the Drafts panel and its Open in Drafts button are gone, round 10 of the topic cards; docs/architecture/chat-dashboard.md).
- A preview row draws the page that chat wants Joe to see as a miniature; a click opens it in the preview panel.
- One row per turn. Earlier sends of the same turn fold into the row as "+N earlier from this turn". A sub's blocker waiting on Joe never folds: each keeps its own row.
- Newest row on top. Day dividers appear once the rows span days.

## 3. What becomes a row

| Source | Row | Clears by itself when |
|---|---|---|
| answer, rating | blue | the chat judges from Joe's next message that he read it (the existing `read_answers` path) |
| a sub's answer or rating card, a sub's finish carrying a question | blue | Joe dismisses it, and only he: `read_answers` is the main chat's guess about what he read and never clears a sub's answer (fix 8e97f3700) |
| a hand-off with a question (`spawn_chat` or `subchat` send) | blue, spinner | it turns into the answer row when the sub answers |
| the chat's own blocker, and a sub's blocker that waits on something else | red on Joe, grey when waiting on something else | `ownBlockerLive` / `subBlockerLive` say it is over |
| a sub's blocker waiting on Joe | red, then grey, dimmed below a dismissed row until pointed at or opened, and labelled "Resolved" | never: `subBlockerLive` only turns it grey, Joe dismisses it (2026-12-04) |
| do_this | amber | Joe writes to the chat |
| a sub's do_this or correction | amber, or grey for a correction | Joe dismisses it, and only he: a sub's word never leaves unseen |
| a sub's finish with a your_move row, when it also lists not_done rows or its facts show trouble (`finishNeedsJoe`: any not_done row, merge not landed, red test run, uncommitted files) | amber | Joe dismisses it, and only he |
| a sub's finish with only not_done rows, or trouble in its facts and no rows (2026-12-16: a finish that said what was left undone went to History and Joe never saw it) | grey, never fades (`needsJoe`), reopens a topic Joe closed | Joe dismisses it, or a newer finish of the same sub replaces it |
| a sub that sits idle with no finish for a minute (`stoppedSubRows`: an API or network error ended its turn), up to a day old | red "Stopped without finishing", key `stopped:<sub>@<since>` | Joe dismisses it, the sub finishes or posts a blocker, or it starts again |
| a sub's clean finish (no not_done row, no trouble in its facts, or no facts: a card stored by an older build) | History only, reason "Finished", never a Feed row (2026-12-15, Joe after the overnight run: a card per finished sub) | nothing waits on Joe: the main chat reports what matters in one message |
| write_draft | blue, Open to edit | the draft is copied, posted, dropped, archived or deleted |
| artifact with a preview slug | blue, miniature | Joe opens it, or a newer preview row lands |
| report, call, discovery, correction, other artifacts, once their turn ended (any report_turn_status after it, "working" too: a main chat ends every turn that way while its subs run, and its reports sat out of the Feed for hours, pc-2034; the Plan card's Result still waits for a non-working status; a turn with no status call, which the Stop hook records done for a main chat that spoke with send_message, ends at the next Joe message or wake or once the chat is idle, `dashboard-rows.ts` `opensTurn`) | green for a report, otherwise grey | Joe writes after it, or a newer one lands |

Never a row: plan, ack, handoff (a line saying work went to another chat; the sender's transcript still shows it, 2026-12-10), a failed, refused or retracted send, question cards, a main chat's relay of a sub's answer, good-news blockers, a sub's finish that carries no question and names no your_move or not_done row. A sub's plan, report and other kinds stay in the sub; its finish card carries the report. A visiting sub's (another machine's) do_this and correction are not carried yet: the host-to-home card wire knows blocker, answer and rating only.

A sub's message never leaves before Joe saw it (2026-12-04: a long-running listener's message turned "Resolved" two minutes later, because the sub kept working, and sat behind the eye unread). So a resolved red sub row stays in its time position, can be replied to and dismissed, and Recap & dismiss takes it; the phone's "Needs you" count leaves it out (`isUnseenCleared`). A card older than the loaded transcript page reaches the Feed through the history prefix, like every other older row.

Rules: replying to a row clears it. A row never leaves while the pointer or keyboard focus is on the Feed (it leaves once the pointer leaves). The Feed header shows no count.

### 3a. The contract over these rows (2026-12-16)

Every row has one of fourteen contract kinds (`feed-contract.ts` `classify`); eight need Joe and are locked to the Feed (question, answer, do_this, draft, reminder, problem, release_failed, app_problem), the rest are quiet and a setting places them (sub_clean defaults to History and never Feed; update, page and release_shipped to Feed; self_fixed and voice_filed to History). Full table and rules: docs/architecture/chat-dashboard.md "Feed contract". Two corrections to the table above: a report row is cleared "You replied" only by Joe typing after it, never by his answering some other question card; and a do_this stays a row while an older question card is open.

## 4. Dismiss, undo, eye, Recap & dismiss

- Dismiss: hover x, or Delete on a focused row. The row animates out.
- Undo: Ctrl+Z restores the last dismiss, from an in-memory stack of 20, only outside text fields or when the message box is empty. There is NO Undo button.
- Eye toggle in the header: at rest it is eye-slash and dismissed rows are hidden; clicked, dismissed rows fold back in, muted, with their reason. It replaces the old All / Not dismissed dropdown and the History list.
- Recap & dismiss (2026-12-07; **since 2026-12-08 the recap is Feed cards, not a pop-up**, Joe: "now once I close this I basically lose the entire recap and I can't act on each individual thing one at a time"): a header button, always visible on desktop and phone, dimmed when no row can be dismissed or while a recap is being read. It reads the rows Dismiss all took (at most 200) and puts one merged card per subject in their place. **The rows leave only once the cards exist**: the wait is the Feed's first item, and closing it or a failed read (with Try again) dismisses nothing. Looking at another chat meanwhile does not cancel it; the cards land in their own chat. A row's own x dismisses with no recap.
- A recap card is a Feed row (kind `recap`): title, one line, one button per draft that shows that draft's card in the Feed (with several, each names who it goes to), their preview pages and up to 3 web links, and an "N messages" fold with the originals and their detail links, reachable from the closed card. Reply goes to the one chat that wrote all of them, else this chat. x dismisses that card alone. A later recap merges a standing card with what arrived since. One Ctrl+Z undoes the whole recap.
- The recap itself (`daemon/methods/feed_recap.rs`): strict, only what Joe has not dealt with plus anything risky he did not react to, judged against what he said and the question cards he answered since. What he already dealt with is recapped too, grouped by subject: those cards go straight behind the eye with the reason "Dealt with". A message a card covers is not listed behind the eye a second time.
- `unreadAnswerCount` (the chat-head number) counts answers that are not dismissed. In `answers-model.ts`, `seenAt` becomes the answer's auto-clear, and `answers_rewrite_question` is no longer called.

## 5. Context fold

Under an open row sits a quiet fold labelled **Context** (fixed wording; "More" and an icon-only label were rejected). It is closed until clicked and holds only Joe's side (2026-11-30, Joe: "why would i need to see what you wrote lol": Claude's own sends are rows of their own, so the fold never quotes them):

1. The message that started the turn (Joe's words, drawn as a `.md-quote` reply bubble). **A row written by a sub reads it from the daemon's record of what Joe said to that sub, never from what the main chat or the sub chose to quote** (2026-12-01, Joe: "i dont see the context properly, it doesnt show me my msg ... myb he should receive the right part of my msg so he can pass it"). The daemon keeps every message of Joe's that reaches a sub (`subchats/joe_log.rs`, `<data>/subchats/<sub id>.joe.jsonl`, newest last, each with its time and source): the message the main chat held at spawn (`start`), the one `subchat send` copies word for word (`passed`), what he typed to the sub itself or into its question card (`typed`, `card`, one tap on every write into a chat, `joe_message::note_sent` / `note_delivered`; the main chat's and the daemon's own writes name themselves `not Joe's` first, `joe_log::mark_not_joe`). Each card a sub writes (answer, rating, blocker, and a finish that answers a question) is stamped when it is stored with the newest of those delivered at or before its time (`CardEntry.joe`). A stamped row's context key is `card:<card id>`; `feed_context` looks the card up in this chat's card log and pages that sub's record around the stamped message (`feed_context_from_record`). A model's habit of quoting the right part would fail whenever the main chat paraphrases, the hand-off call is missing from its transcript, a blocker carries no call at all, or Joe talked to the sub directly. A card stored before the record existed keeps the old way: the `spawn_chat` or `subchat send` tool_use id as the key (`AnswerItem.askId`), then the message the answers model tied to the answer (`FeedCandidate.joeText`).
2. **Show earlier**: steps back 2 of Joe's messages at a time through that chat's thread (a sub's record, or the transcript), ending at a sub's brief (drawn with a dashed edge).

A chat's own row whose context holds no message of Joe's (nothing to read from, or the read came back empty) draws no fold at all; a sub's row keeps it for its From line. **A sub row no message of Joe's ever reached** (the main chat started it on its own initiative) is stamped with the sub's brief task line (`CardEntry.started_for`) and the fold reads **Started for: <task>** instead of staying empty (`FeedCandidate.startedFor`). Numbered and bulleted lists in a quote bubble keep their markers (`.fd-q :is(ul, ol)` has its own left padding, like `.fd-text`).
3. Last, **From <sub> . <its job>**, a link that opens the sub's peek; for the main chat's own rows it reads "From this chat".

There is no maintained chat description (it would go stale; the sub's brief stands in).

## 6. Right-click and Shift+F10

Right-click anywhere on a row, or Shift+F10 on a focused row, opens the menu of the chat that wrote the row (the existing `chatMenuAttr` menu, no new menu code), headed by that chat's name. The row stays ringed while the menu is open. This is how Joe knows which chat a row came from, since rows show no names.

## 7. Reply strip and routing

Reply (hover button or R) quotes the row in a strip above the message box, WhatsApp style, and the next send goes to the chat that wrote the row. The strip lives in the shared Composer, so the main chat and the sub peeks both get it. Sending clears the row.

| Row written by | Send goes to |
|---|---|
| this chat | this chat, led by `> Re: <verdict>` |
| a live or finished sub | that sub only, through the sub peek's send-or-hold path. The main chat is NOT told and gets no transcript line; only the sub's own transcript shows the message |
| a sub that is closed, merged or gone | this (main) chat, led by `> Re: <verdict> (from <sub>)`. The sub is never woken |

This replaces D42 (which had the main chat told on a sub reply).

## 8. Storage and migration

- Daemon-side, per chat. Add `dismissed` and `restored` maps to `AnswerState` (`src-tauri/src/ask/answer_state.rs`), both `#[serde(default)]` (a missing field must never fail the whole state load). Keys are today's `waitingKey`.
- Written by a new `feed_mark {session_id, keys, state}` RPC. Its `TRANSPORT_TABLE` row is `PM` (pc-1816). A dismissed row stays dismissed across a reload, an app update and a second window.
- Migration: an old "read" mark counts as dismissed. `cc.dashWaitingDismissed` in localStorage is uploaded once through `feed_mark`, then deleted.
- Migration of rows the card log derives: a sub's finish with a move of Joe's or work left undone, its `do_this` and `correction` are Feed rows only since 0.2.171 (`subNoteRow`), so no old mark exists for them and every old one came up live and unread (Joe, 2026-12-15). `daemon/subchats/feed_baseline.rs` runs once at boot (done mark `<data>/subchats/feed-baseline.done`), before a window can advance a viewed mark: a card written at or before the later of its main chat's and its sub's `viewed_at_ms` is dismissed (row key = card id), so it reads as seen and sits in History. A restored or already dismissed key keeps its own verdict; a card after the view stays unread. The first boot's time is kept in `feed-baseline.cutoff` and only cards written before it are judged, so a retry weeks later (config unreadable, a save failed) cannot dismiss a card the Feed drew under its own rules.
- Ctrl+Z history is in memory only (nothing cross-refresh to preserve).
- **On open nothing is drawn until the dismissed state is known** (Joe, 2026-11-30: "i see all the feed messages on opening a chat, and then they all hide"). `FeedCard.marksReadyFor` is the one flag the draw waits on: it names the chat whose dismissed state is read (`answers_state`), or failed (no timer: the old 1.5 s `MARKS_WAIT_MS` drew every cleared card on a slow link, Joe 2026-12-15; a chat seen before draws at once from its remembered marks). Until then the list is empty (not even "Nothing waiting for you.") and the zone is `display: none` through `.cdash-feed.is-loading`. Old localStorage removals not yet uploaded count as dismissed from that first draw. Then the live rows fade in (`.is-new`, `--fd-i` staggers the first draw's rows 45 ms apart, none under `prefers-reduced-motion`). A failed read shows the rows and flags nothing; a later successful read hides the dismissed ones again. Switching chats resets the flag.

## 9. New surface

- `feed_context {session_id, key, before, limit}` read: returns the user message that started a row's turn and the earlier messages, read from the transcript, or for a key `card:<card id>` from the sub's Joe record the card was stamped from (section 5). `feed_context` itself stores nothing; the record is written by the daemon as Joe's messages reach a sub, with `#[serde(default)]` on every field.
- `send_message`: an optional `preview` slug on `artifact`, checked in `validate.rs` against the family's pushed previews and mirrored in `mcp/tool_schemas_coordination.rs`. A kindless or bad slug stays an `ok:false` naming the fix, per the daemon-messages rules.
- `feed_mark` (section 8).
- Reply strip in the shared Composer (section 7).

## 10. Build split (4 ordered steps)

Estimate: about 2,000 to 2,800 changed lines across 4 subs. Each step ships its own tests (a test that fails without the change).

1. **Daemon state and RPCs.** `dismissed`/`restored` in `AnswerState` with serde default, `feed_mark`, `feed_context`, the optional preview slug on artifact sends (`validate.rs` plus schema mirror), localStorage upload-once migration hook, old read counts as dismissed. Regenerate `ipc.generated.ts` types if a shared type changes.
2. **Feed zone UI.** The feed model (derive function, one `ZONES` entry, `ZONE_VIEWS` renderer), row anatomy and colours, auto-clear rules, eye toggle, hover x, Delete, Ctrl+Z, Dismiss all on header hover, the Context fold with Show earlier, right-click and Shift+F10, preview miniature, draft row Open in Drafts, day dividers, phone width.
3. **Reply strip and routing.** The Composer reply strip, R and hover Reply, routing to a sub (sub only, main chat not told), closed or gone sub falls back to the main chat with the `(from <sub>)` lead.
4. **Remove old zones, docs, tests.** Delete the answers, waiting, result, waitingElsewhere, notes and drafts zones and `SECTION_DEFAULTS.drafts`, trim the Plan result line, sweep the view and wdio specs that drive the old Answers, Waiting and Result cards (`pnpm run check:view-spec-coverage`), update `docs/architecture/chat-dashboard.md`, run `pnpm run check:css-vars`.

## 11. Open items

- The wdio and view-harness specs under `e2e/` that drive the removed Answers, Waiting on you, Result and Drafts cards (about 25 `e2e/view-harness/*.view.spec.ts`, `e2e/specs/chat-dashboard.e2e.js`, `e2e/fixtures/fake-claude/fake.cjs`) still need to move to the Feed's `.fd-row` DOM; step 4 could not write outside `src/`, `tests/`, `docs/` and `CLAUDE.md`.

- Todo: in `FRAME_BASE`, make width-less question-preview fragments stretch to full width (preview tooling, not the Feed).

## 12. Detail links and the rail

Decided 2026-11-30 (Joe, D192 to D200; mockups `feed-edge-and-detail-link` and `feed-detail-rail`). Code: `feed-rail.ts`, `feed-rail.css`, pure part `shared/chat/dashboard/feed-rail-model.ts`.

- **Rows carry their message's details.** `FeedCandidate.details` is the message's `details` (own sends, a sub's answer row, a sub's blocker card; `detailsOf` in `dashboard-model.ts`). The transcript's `linkifyDrillRefs` only scans `.msg.assistant`, so a `[label](#d:id)` in a Feed row used to do nothing; `linkDetails` in `feed-html.ts` now turns each one the message defines into an underlined `.fd-dlink` (`role="button"`, Enter and Space open it). An id the message does not define stays plain text (the transcript's "newest earlier definition" lookup is not used: a row's links open only its own message's details). A closed row's text is plain, so links exist only while the row is open.
- **The rail.** A click opens the detail as a 300px `.fd-dcard` in a rail LEFT of the Feed; `.cdash-body[data-fd-rail]` slides the whole dashboard right by the rail and a 16px gap (group centred, so a narrow window narrows the columns). When the dashboard pane is 1000px wide or less (the pane, so a sidebar counts) the two columns stack while the rail is open, so the Feed is never a sliver. It applies at every desktop width down to the one-column breakpoint (`@media (max-width: 720px)`, `ONE_COLUMN_QUERY`); below it the detail unfolds inside its row (`.fd-dcard.is-inline`) instead. Crossing the breakpoint closes every open card.
- **Several at once.** Each card sits beside its own link (top = link top - 8px); a card that would overlap the one above is nudged 8px under it, with a slide (`nudge` in `feed-rail-model.ts`). Cards re-lay out when the list or grid resizes (a row opening, the dashboard sliding).
- **Closing.** The card's x, a second click on the link, Esc on the link or card, folding the row, dismissing it (or any way a row leaves) closes its cards; the last card closing slides the dashboard back. A row that stops defining the detail closes it too.
- **State.** The open link is tinted (`.fd-dlink.is-on`); hovering a card or its link lights the other and the row (`.is-hl`). Open cards live in memory only (`FeedRail`), keyed by row key and detail id.
- **Motion.** The slide, the card's entry and the nudge are CSS transitions; `prefers-reduced-motion` turns all of them off.
