# Modes, Sleep and the mode popup (Jarvis S2)

Read before editing `src-tauri/src/daemon/modes/` (`scheduled.rs`, `preview.rs`, `mode_log.rs`), `daemon/sleep/`, `daemon/methods/modes.rs`, `daemon/hooks_server/mode.rs`, the `SetMode` arms in `daemon/schedule*` and `sessions/scheduled_items.rs`, `src/shared/mode-popup/`, or `src/views/settings/subviews/modes/`. The mode store itself (state file, flags, riders, mute) is the "Modes" section of docs/architecture/daemon-messages.md; the queue Sleep reads is docs/architecture/attention-queue.md. Plan and Joe's picks: `docs/design/jarvis-dashboard/plan.md` sections 4 and 6; the popup picture is `docs/design/jarvis-dashboard/layout-v8-mode-popup.png`.

## Acting flags are set only by Conductor's own code

`hold_questions` and `auto_good_stamps` (the flags that make the daemon act on cards) can be set only by Conductor's own code (`ModeRequest::for_mode_id`, `modes::in_app`). `POST /hooks/mode` refuses a body that carries either one with a 400, so a timers app or any local program can name a mode but can never make the daemon answer a card. The in-app definitions of `sleep`, `away` and `normal` live in `modes/mod.rs`; a program that posts `{"mode":"sleep"}` gets a mode of that name with no acting flags. Gaming during Sleep is an event slot (`clear_event`): the event wins while it lasts and Sleep comes back after. Precedence is manual over event over clock, and a schedule never replaces a mode Joe set by hand.

## Sleep: two classes of card (`daemon/sleep/`)

`sleep::tick` (a poller started with the daemon) reads the attention queue and sorts every open card:

- **Class 1, a stamp Sleep may answer.** Only a `final_stamp` question whose option is exactly `Good` (`TAKEN_OPTION`), in a project Joe ticked under "Sleep may take stamps" (`Settings.attention.sleep_stamp_projects`, default empty), and only when `sleep::decide` can prove all of: nothing unmerged, unpushed or uncommitted, no draft or only-you step on the card, no release gate, and the card is local (not a mirrored peer's). Anything it cannot prove is class 2.
- **Class 2, everything else.** Held: the card stays open in the queue and Sleep never answers it. A held card raises nothing new for Joe until he is back.

`NEVER_WORDS` (`sleep/mod.rs`: release, publish, push, deploy, bump, billing, payment, delete, remove, force, email, slack, secret, password, credential, token, send, tag, version and similar) and the never-touch table test in `sleep/tests.rs` pin what Sleep never touches. A card whose question contains a never word is class 2 even when every other proof holds, and so is a card whose asking sub this machine does not run. The table test is the contract: a new kind of card is made safe by adding a row there, and removing a word needs Joe.

Every action goes to the mode log (`modes/mode_log.rs`, `mode-log<suffix>.json` beside `modes<suffix>.json`; kinds `stamp_taken`, `held`, `stamp_failed`, `mode_started`, `mode_ended`, `undone`). An unreadable file is set aside as `.bad` and the daemon starts with an empty log, never reads it as empty and overwrites it.

When Sleep ends, `sleep/summary.rs` raises one morning summary card (`CARD_KIND` `sleep_summary`) through `cards::raise_card`, listing what was answered and what was held. **Undo** (`undo_mode_entry`) reopens the question for that stamp (a new open card in the same window); it never reverts anything in git. The card's options are `Got it` and, when a stamp was taken, `Undo`; an Undo reopens the question in the sub's window as a card with `Still good` and `Change something`.

## Scheduled Sleep (`SetMode`)

`ScheduledKind::SetMode { mode }` stores only a mode id, never flags or a definition, so a schedule item (also one a phone made) cannot carry an acting flag. When it fires (`modes/scheduled.rs`):

- It acts only when the idle signal reads away (15 minutes or more, Windows only). Otherwise a quiet confirm card in the Jarvis chat offers to start Sleep anyway. The Mac idle signal cannot be read, so on a Mac a scheduled Sleep is always the prompt.
- A scheduled `normal` clears only a mode that `set_by == "schedule"`.
- `sessions/scheduled_items.rs` is the store: `scheduled-items.json` is read through `Store`, an unreadable file is kept as `.bad`, and an entry of a kind this build does not know is kept as it was (the `unparsed` list) rather than dropped, so an older build never deletes a newer build's items. The OLD stored shape (items with no `set_mode` kind) is a test.

## RPCs and the popup

`get_mode`, `mode_preview` and `set_mode` are phone-only (`P`) rows of `TRANSPORT_TABLE`, so Joe's own phone can open the popup and switch the mode; a paired machine never can (test `the_mode_switch_is_phone_only_and_the_log_and_undo_stay_desktop_only`). `mode_log` and `undo_mode_entry` (`daemon/methods/modes.rs`) have no row, so they stay desktop-pipe only: the popup uses neither and an undo reopens a card Sleep answered. `set_mode` builds Sleep's request itself with the acting flags, so Sleep switched on from a phone acts exactly as one switched on by hand on the desktop; a payload names only the mode and its end time, never a flag. The Settings > Modes page stays desktop only (it also writes settings). `mode_preview {mode}` answers what switching would do (projects whose chats pause and which keep going, from the registry) and changes nothing.

The popup (`src/shared/mode-popup/`, shortcut `open-mode-popup`, the palette's "Mode" command) shows three cards (Normal, Gaming, Sleep), a warning box built from `mode_preview`, and Cancel / Apply; Apply calls `set_mode`. Settings > Modes (`src/views/settings/subviews/modes/`) holds the same switch, Away, the Focus pin, the per-project stamp toggles and a "Schedule every day" button that creates two daily `SetMode` items. Both are desktop only (`isRemote()` skips the shortcut, the Settings row is `desktopOnly`).

## Known limits

- Details are two tabs (Will pause, Keeps going) with a chat count each. Each tab is a vertical list of projects like the dashboard's: the badge on the left, on the right a "+N" then a strip of up to five state icons (a project can hold dozens of chats), no count column. Only the "+N" opens the chat names; a keeps-going project's reason sits after its badge. A chat's state is `running`, `waiting`, `queued` or `idle` from `mode_preview` (`preview.rs` `state_of`: a sub waiting to start, `subchats::tool::status_word` is `queued`, reads queued; busy is running; an open question is waiting). A held chat that is not a waiting sub still reads idle.
- Most final stamps are held in practice: the "never push" norm leaves work unpushed, so `decide` rarely proves a project clean.
- Away is a name only (no behaviour behind it yet).
- Not run live: a real stamp taken by Sleep, Undo of a taken stamp, the real idle check, a real Mac.
