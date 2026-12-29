# Attention queue (Jarvis S1a)

Read before editing `src-tauri/src/daemon/attention/`, the `attention_queue` read or `Settings.attention`.

One daemon read, `attention_queue`, returns every item that waits on Joe across all projects as one ordered list.
The Jarvis dashboard, modes and voice read it instead of each re-deriving the Feed. Plan: `docs/design/jarvis-dashboard/plan.md`
sections 3 and 7 (row S1a). Code: `src-tauri/src/daemon/attention/`.

## What it is

- **Nothing is stored.** Every read rebuilds the list from the daemon's own records: the registry, each main chat's sub card log
  (`daemon/subchats/card_log.rs`), the open prompt cards (`state.list_prompts()`), the drafts store, the reminders file and a
  chat's answer marks (`ask/answer_state.rs`).
- **One item is one Feed topic of one chat.** The id is `<chat id>/<topic key>`, the topic key being the Feed's own
  (`ticket:`, `job:`, `sub:`, `draft:`, `tiny:`, `reminder:`; `prompt:` for a question, permission or secret card), so a
  job that is one Feed card is one item. Two cards of one topic keep the newer.
- **Item fields:** `id`, `chat_id`, `project_id`, `topic`, `kind`, `at_ms`, `age_ms`, `title`, `text`, `writer`, `source`
  (`{source, id}` to open the real card), `rank` (1-based), `rank_reason`, `focus`. The queue also carries
  `no_order_set`, `generated_ms` and `gaps` (the strings below).
- **Kinds:** `question`, `yes_no`, `permission`, `secret`, `stuck`, `only_you`, `draft`, `reminder`.

## Order (plan.md section 3, without the urgent step 2)

1. The Focus pin (`Settings.attention.focus_project`).
2. Project rank: Joe's `Settings.attention.project_order`, a project not listed after every listed one.
3. Kind: question, yes/no, permission and secret share the first group, then stuck, only-you, draft, reminder.
4. Age: the longest-waiting first.
5. A stable key (topic, then chat id), so two equal items never swap between reads.

`no_order_set` is true while neither a pin nor an order is set; the list then falls to kind and age. `rank_reason` says
which rule placed each item ("focus project, question, waited 14m", "project 2, only you, waited 3h"). The urgent rule of
step 2 is not built (a no-op until Joe sets one). `AttentionConfig` (`types/attention.rs`) has `#[serde(default)]` on both
fields and on the `Settings` field that holds it.

## How "needs Joe" is decided

`sources.rs` ports the Feed's rules (`dashboard-feed.ts`, `topic-model.ts`, `feed-contract.ts`) to Rust over the sub card log:
a blocker is stuck unless it is good news, waits on a sub or ticket, was superseded by a later blocker or finish of its sub, was retracted or dismissed;
a `do_this` is only-you; a finish needs Joe on a refused merge, uncommitted work, a red run, or work left with a move for him
(a release finish and a plain notes finish do not). A sub that stopped (idle over a minute and under a day, no finish, no word)
is stuck. A draft counts while it is in "needs you", not all sent, and under 7 days old. A reminder counts while it is fired.
An open question, permission or secret card counts unless it is quiet. A card Joe dismissed stays out until restored, and a
closed topic reopens only for a card newer than the close mark.

A blocker also counts as past when the registry shows its sub finished at or after the card (the page's `subMovedOn`); the
finish time is the registry row's `last_event_at`, an approximation. An open prompt record carries no creation time, so one
with no stamp of its own gets a time that keeps `list_prompts`' order (oldest first), never 0.

A read that cannot be gathered (the blocking read panicked) is an RPC error, never an empty queue: an empty list reads as
"nothing waits on Joe".

A reminder is not a Feed `needsJoe` card (it fades once read), but the plan ranks it last in the queue, so the queue holds
every fired one.

## Parity test (the gate for S2)

`tests/fixtures/attention-parity.json` holds two chats of cards, stopped and active subs, drafts and reminders, with the topics
that must need Joe. Two tests read the one file:

- `src-tauri/src/daemon/attention/tests.rs` builds the daemon's candidates and compares their topics.
- `tests/attention-parity.test.mjs` runs the Feed's own derive (`feedCandidates`, `buildTopics`) over the same file and compares
  the needs-Joe cards plus the standing reminder cards.

A rule that changes in only one place turns one of them red. Add a case to the fixture whenever a Feed rule changes.

## What the daemon cannot see yet (S1a leaves these out)

The same list ships in every read as `gaps`:

- A chat's own `send_message` cards (blocker, do_this, a report with a move for Joe) live only in its transcript, which the
  daemon does not parse. This is the largest gap: a chat that asks Joe in its own words is not in the queue.
- A question typed as plain text, and a chat that reads as stuck on Joe only from its words (client-only readings).
- A sub that kept working after its blocker (a tool call later than the card) still reads as stuck. The page drops it after
  two minutes of later activity; the daemon has no such clock.
- A blocker of a sub that is queued behind another sub reads as stuck on Joe, where the page calls it waiting.
- A checklist ticked to the end, and a chat's report that folds into a sub's ticket card.
- rodge's Gmail drafts, and any chat that runs on a paired machine (the queue reads this PC's records only).
- A sub whose main chat has ended is not read (the page lists only live chats), and a finished sub's finish time is its registry row's `last_event_at`, so a later event can clear an older blocker early.
- A sub's stopped state is an approximation of the page's (idle over a minute, under a day, no word).

Not part of the queue by design: running, queued and finished-not-seen counts (the Projects card, S4; no per-project seen mark
exists yet, only a per-chat one in `daemon/chat_seen.rs`).

Sleep (S2) holds what the queue sees, so a card that is only in a transcript is not held until a later slice closes the first gap.

## Transport

`attention_queue` is registered in `daemon/boot.rs` and is deliberately absent from `TRANSPORT_TABLE` (desktop pipe only): it
spans every project, and a phone or peer machine gets it only after a slice scopes it. The test
`attention_queue_is_desktop_pipe_only` pins that. The desktop webview reaches it through the Tauri command
`ipc::attention_queue` (`src-tauri/src/ipc/attention.rs`, listed in `lib.rs`'s `generate_handler!`): without it the
webview's `invoke` is "Command not found" and Jarvis draws none of the queue (0.2.185 shipped so).
`tests/jarvis-queue-ipc-wired.test.mjs` pins the wrapper.

## Answering from the Jarvis window

A question, permission or secret item is also answered where Joe works, on the Jarvis window: the permission gate
(`views/sessions/permission-modal/gating.ts`) treats a selected Jarvis chat (`isJarvisChat`) as the window for every chat's
open cards. `isForSelectedSession` accepts any chat's prompt there, `shownWindowOf` names the Jarvis chat as the card's
window (picker, next-card queue), `parkedAskersShownIn` lists every parked asker, and a reload re-parks every chat's
cards from the daemon (`resurface.ts`). The card's `session_id` stays the answer target, so the answer goes to the asking
chat. The Feed row of such an item carries the prompt id (`FeedAskRef.promptId`, the queue's `source.id`) and its Reply
calls `bringUpPrompt` to bring that card up in place, falling back to opening the chat. Any other window shows only its
own cards. Test: `tests/jarvis-window-offers-every-chats-cards.test.mjs`.

## Not verified

No live daemon run against real data, no real-Mac run, and the new Rust and JS tests were not proven red against a deliberately
broken copy.
