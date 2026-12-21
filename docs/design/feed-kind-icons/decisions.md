# Feed kinds: one icon each, no noise rows, hover tooltips, "stop showing cards like this"

Design round, 2026-12-21. No production code changed. Pictures in this folder are the real Feed and the real Settings > Feed page
drawn by the view harness (desktop `mountView`, phone `mountViewPhone`) from Joe's real card log; the icon, name, tooltip and menu
changes are patched into the live DOM, so the "after" shots are a picture of the design, not built UI. A build round must compare
its result side by side with these files.

Joe's words (2026-12-21): "each of these you choose things should have their own icon ... a whole lot of unnecessary updates like
build committed, not pushed ... I don't know what that gray icon is ... that's obviously not a release that's shipped ... Maybe on
hover ... I should also see like examples or something, some sort of tooltip."

## What Joe was looking at

- "You choose": the lower box of Settings > Feed (`src/views/settings/subviews/feed/feed.ts`): 6 dropdowns (Feed / Only in History /
  Hidden), text only, no icons, no tips. Above it, "Always in the Feed": 8 locked kinds with a lock.
- The grey chat bubble: the shared `note` TopicKind mark, `ph-chat-teardrop`, word "Message" (`feed-card-anatomy.ts` `KIND_MARKS`).
  Any card with no better kind falls to it: a chat's finish with caveats, a failed release, a pushed release, a self-fixed problem.
  So it meant nothing.
- The "release lookalike": Settings says "A release that shipped" next to "Updates from a chat" with identical grey cards. A real
  release finish that lists caveats is never `release_shipped` (`feed-release.ts` `releaseVersionOf` wants a clean finish), so
  "Released 0.2.176" reads as a grey chat card. The look-alike is that card, not a Settings chip.

## Why "Built, committed, not pushed" reaches the Feed (the cause)

`finishNeedsJoe` (`src/shared/chat/dashboard/dashboard-feed.ts:188`, since fac99edaf, 2026-12-16) is `facts trouble || card.not_done?.length`.
Any "Not done" caveat makes a finish a locked "problem" card, which no setting can move. In Joe's real card log (496 finishes):
300 list only caveats and no trouble, 70 list trouble plus caveats, 22 trouble only, 104 are clean. The clean ones already go to History.
So about 3 in 5 finishes reach the Feed through the caveat rule, and the caveats ("macOS never run on a Mac") are not things only Joe can do.

## Joe's answer to the noise question (replaces my options A, B, C)

Keep the kinds list, make it more comprehensive, and let him stop a kind from the card itself: right-click a card, "Stop showing
cards like this", with an Undo and a way to change it in Settings. He also wants to choose whether the choice is for every project or
only this one (mid-turn message). "Notes from a chat" default: Only in History (his pick). Icons, names and tooltips: Good.

Consequences, decided here:

1. The caveat-only finish becomes its own kind, **A chat finished with notes** (`finish_notes`), so a right-click can reach exactly
   those cards. Placement is choosable (Feed / Only in History / Hidden), default **Only in History** (Joe 2026-12-16: never needs
   to see built and committed; same default he just picked for notes). A finish with trouble (not merged, files left uncommitted,
   red test) or a listed "Your move" stays a locked problem card.
2. A pushed release finish becomes `release_shipped` even when it lists caveats (rocket card, tone success), so a shipped release
   can never look like a grey note. A release finish that did not push stays a locked problem.
3. "Finished work a chat reports" (`report`, a `send_message` kind report that says what was done) is split from "Notes from a chat"
   (`update`: a find, a call, a correction). Default Feed for report, History for update.
4. Right-click menu gets two items under a hairline, only on a card whose kind Joe may choose (a locked kind shows neither):
   "Stop showing <kind name> cards in every project" and "Stop showing them in this project only". The toast says what happened
   ("Cards that finish with notes now go to History, in every project. Undo or change it in Settings > Feed.") and Undo restores.
   Pictures: `feed-mute-menu-desktop.png`, `feed-mute-menu-phone.png`.
5. A project override beats the all-projects value; Settings > Feed lists the all-projects value, and a project's own value can be
   cleared there. The existing per-topic "Mute this topic" stays and keeps its meaning (one topic, not a kind).

## Every kind, old icon and new icon

Cards today draw 11 topic marks; Settings lists 14 contract kinds. Both use one table after the build. New kinds: `finish_notes`, `report`.

| Kind (plain name) | Locked | Old mark | New mark | Default |
|---|---|---|---|---|
| Questions waiting for you | yes | ph-question (yes/no), ph-chat-circle-dots | ph-seal-question | Feed |
| Answers to what you asked | yes | ph-chat-circle-text | ph-chat-circle-text | Feed |
| Things only you can do | yes | ph-hand-pointing | ph-hand-pointing | Feed |
| Drafts to send | yes | ph-paper-plane-tilt | ph-paper-plane-tilt | Feed |
| Reminders | yes | ph-alarm | ph-alarm | Feed |
| Problems and blockers | yes | ph-warning-octagon (stuck) or grey ph-chat-teardrop | ph-warning-octagon; a finish left not merged or uncommitted uses ph-warning (triangle, warning tone) | Feed |
| A release that failed | yes | grey ph-chat-teardrop | ph-siren | Feed |
| A problem in the app | yes | grey ph-chat-teardrop | ph-bug | Feed |
| A chat that finished cleanly | no | ph-check-circle | ph-flag-checkered | History (Hidden allowed, never Feed) |
| A chat finished with notes (new) | no | grey ph-chat-teardrop (as a locked problem) | ph-list-checks | History |
| A release that shipped | no | grey ph-chat-teardrop (or a problem card) | ph-rocket-launch, success tone | Feed |
| Finished work a chat reports (new) | no | ph-check-circle | ph-check-circle | Feed |
| Notes from a chat (was "Updates from a chat") | no | grey ph-chat-teardrop | ph-note | History (Joe) |
| Previews a chat opened (was "Pages a chat shows you") | no | ph-monitor-play | ph-monitor-play | Feed |
| Problems that fixed themselves | no | grey ph-chat-teardrop | ph-first-aid-kit | History |
| Voice notes filed | no | grey ph-chat-teardrop | ph-microphone | History |

"Waiting on someone else" (ph-hourglass) is a topic mark, not a contract kind, and stays. `ph-chat-teardrop` stays only for a
true unclassified message and is then labelled "Message". Colour stays tone-driven (`data-tone`); the icon carries the kind.

## Rows dropped from today's Feed (Joe's real rows, same card log)

- "Built, committed, not pushed", "Built and committed, not pushed", "Built, not pushed": caveat-only finishes, now `finish_notes`, History.
- "Pushed pack is the mix; he wants Shogun": a chat's own correction (`update`, now Notes from a chat), History by Joe's pick.
- Kept: "Pushed, entry missing" (Your move for Joe), "Released 0.2.176" (now the rocket), "Built, Joe said Good" (not merged, the
  warning triangle), "Preview menu is in" (report), "No cookies: CLI reads for both" (answer).

## Tooltips (every kind icon, in Settings and on the card)

Plain words plus one real example from Joe's data, drawn with the app's own `.info-tooltip cc-row-tip` (`src/styles/tooltips.css`,
opened by `src/shared/row-tooltip.ts`), replacing the native `title`. A card's tooltip names the kind, says what it means and what
to do, then "For example". Copy used in the pictures:

- Notes from a chat: "Something a chat said on its own: a find, a call or a correction. It asks nothing of you. For example: "Pushed pack is the mix; he wants Shogun"."
- A release that shipped: "The release chat published a version. Open it to read what is new in it. For example: "Released 0.2.176"."
- Left something loose: "A chat finished but its work did not land: not merged, files left uncommitted or a red test run. For example: "Built, Joe said Good" (not merged)."
- A chat finished with notes: "A chat finished and listed what it did not do. Nothing is lost or broken. For example: "Built, committed, not pushed"."
- Only you can do this: "A chat is waiting on something no chat can do for you. For example: "Pushed, entry missing"."
- Answers, questions, drafts, reminders, blockers, failed release, app problem, report, preview, self-fixed, voice: one line each in
  `ROWS` of the build (examples in the Settings picture are drawn from his real rows).

## Files a build round touches

- `src/shared/chat/dashboard/feed-contract.ts`: add `finish_notes`, `report` to `FeedKind`, `FEED_KINDS`, `DEFAULT_PLACEMENT`, `choicesOf`, `FEED_KIND_LABELS`; `classify`.
- `src/shared/chat/dashboard/dashboard-feed.ts`: `finishNeedsJoe` (caveats alone no longer a problem; a pushed release is `release_shipped`).
- `src/shared/chat/dashboard/feed-release.ts`: `releaseVersionOf` accepts a pushed finish with caveats.
- `src/shared/chat/dashboard/topic-kind.ts`: topic kinds for release, loose, finish_notes, report, so no kind falls to `note` by accident.
- `src/views/sessions/chat-dashboard/feed-card-anatomy.ts`: `KIND_MARKS` (new icons, tooltips through `row-tooltip.ts`); `feed-history-filter.ts` and `history-filter.ts` read the same table.
- `src/views/sessions/chat-dashboard/feed-menu.ts`, `feed-card.ts`, `feed-card-keys.ts`: the two menu items and their pick handlers.
- `src/shared/toast.ts`: an Undo action on a toast (today only the whole toast is clickable).
- `src/views/settings/subviews/feed/feed.ts`: icon and tooltip on every row, the two new rows, a project-override line.
- `src-tauri/src/daemon/methods/feed_kind.rs`, `settings_cache.rs`, `daemon_link/handlers.rs`, `remote_transport_table.rs` (+ `tests.rs`): `set_feed_kind` takes an optional project id; a project's own map is a new `ProjectConfig.feed_kinds` field with `#[serde(default)]`. `src/shared/http-transport.ts` is a phone-link file: do not touch it, route through the existing method name.
- Tests: `tests/` for feed-contract, feed-release, dashboard-feed (red without the fix), view specs `chat-dashboard-feed-kinds`, `chat-dashboard-feed-menu`, `settings-feed` (touch their `// asserts:` headers), `docs/architecture/chat-dashboard.md`.

## Ruled out

- Keeping today's rule with icons only (noise stays).
- A corner badge or text label on every card (Joe: quiet cards, no status words).
- One shared grey mark for several kinds.
- Hiding caveats silently (they stay on the card in History and in the finish itself).
- Regrouping in the client: placement and kind come from the daemon's data and `classify`.

## Pictures

`feed-before-desktop.png`, `feed-after-desktop-tip-loose.png`, `feed-after-desktop-tip-release.png`, `feed-before-phone.png`,
`feed-after-phone-tip-loose.png`, `settings-before-desktop.png`, `settings-after-desktop-tip-note.png`,
`settings-after-phone-tip-note.png`, `feed-mute-menu-desktop.png`, `feed-mute-menu-phone.png`. The phone menu picture runs past the
bottom edge: the real menu repositions itself (`position-dropdown.ts`). The toast in the picture has no Undo button yet.
