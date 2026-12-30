# Chat core (CCP)

Read before editing anything under `src-tauri/src/chat_core/`, `CcpEvent`, `ClaudeDecoder` or the golden pin. The app's own chat language: ACP `session/update` kinds plus `_conductor/*` extension kinds, one flat serde enum, `CcpEvent` (`src-tauri/src/chat_core/event.rs`). Plan: `docs/design/acp-core/plan.md`. K1 added the types, the Claude decoder and the golden pin; K2 moved the stdout pump onto them (see "The pump reads CCP" below). K5 moved the history readers onto `ChatLog` (below), K6a the context percent and cap readers, K6b the subchat facts scan. Neither the pump nor a history reader calls `ParserContext` or `parse_line` any more; they stay as the oracles the golden pin compares with.

## Layout

| File | What |
|---|---|
| `chat_core/event.rs` | `CcpEvent`, `ToolCall`, `ToolCallUpdate`, `PlanEntry`, `TokenUsage`, `MessageUsage` |
| `chat_core/ext.rs` | `TurnEnd`, `StopReason`, `ErrorKind`, `ReviewRun` (read by the facts scan, K6b), `PromptBlock`, `SubRole`, `SessionMeta` |
| `chat_core/project.rs` | `project(&CcpEvent) -> Vec<ChatEvent>`: pure, per event, no state |
| `chat_core/journal_fmt.rs` | the journal envelope and path |
| `chat_core/journal.rs` | `JournalWriter` and `writer_for`: a native driver's journal (K7); tests in `journal_tests.rs` |
| `chat_core/journal_import.rs` | `import_transcript`: a chat made on the retired shim gets its Claude-format transcript copied into its journal once (pc-2039); tests in `journal_import_tests.rs` |
| `chat_core/log.rs` | `ChatLog`: the one transcript reader, `LogLine` per source line (K5); tests in `log_tests.rs` |
| `chat_core/turn_end.rs` | `after_turn` and the `TurnEffects` trait (K3a); tests in `turn_end_tests.rs` |
| `chat_core/exit.rs` | `after_exit` and the `ExitEffects` trait (K3b); tests in `exit_tests.rs` |
| `chat_core/drivers/mod.rs` | the `Driver` trait (write half), `DriverEvents` (read half), `Prompt` and `Incoming` (K4, K4b) |
| `chat_core/drivers/claude/driver.rs` | `ClaudeDriver`: the Claude child's stdin writers (K4); tests in `driver_tests.rs` |
| `chat_core/drivers/claude/events.rs` | `ClaudeEvents`: the child's stdout as CCP, the read half (K4b); tests in `events_tests.rs` |
| `chat_core/drivers/claude/decode.rs` | `ClaudeDecoder`: raw Claude line to `CcpEvent` |
| `chat_core/drivers/claude/golden_tests.rs` | the golden pin |
| `chat_core/drivers/acp/env.rs` | `AcpEnv`: the guarded `agy acp` command, built once through the billing guard (K8a1) |
| `chat_core/drivers/acp/open.rs` | `open`: spawn, initialize, resume or load or new, the mode pin, model and effort apply (K8a1); tests in `open_tests.rs` |
| `chat_core/drivers/acp/decode.rs` | `AcpDecoder`: ACP `session/update` and a turn's end to `CcpEvent`, tool names, quota (K8a2); the shim parity pin in `decode_tests.rs` |
| `chat_core/hooks.rs` | `TurnHooks` (the sub write guard, the commit lock, the permission card, riders, Stop, session end), `HookWire`, `Hooks<W>`: the logic every wire shares (K8b1, K8b2; the in-process wire is the only one since K9) |
| `chat_core/policy.rs` | `TurnPolicy<H>`: riders, the one Stop follow-up and Joe's hook rules around a turn, `open_rules`, `hub_dir`, `follow_up_prompt` (K8b2) |
| `chat_core/drivers/acp/chat.rs` | `AcpChat`: a core Google chat's turn loop, the in-process counterpart of the shim's `run`; `AcpDriver` (write half) and `AcpEvents` (read half) (K8c); tests in `chat_tests.rs` |
| `chat_core/drivers/codex/{decode,approval,inputs,open,chat,env}.rs` | A core Codex chat (C2b): `item/*` to `CcpEvent`, the three approval requests through `TurnHooks`, developer instructions and `mcp_servers`, resume through the session map, `CodexChat`'s turn loop (hands out the ACP driver's two halves). Read docs/architecture/harness-adapter.md "Round C2b" |
| `chat_core/drivers/acp/record.rs` | `Recorder`: the live events of a chat shaped into the events its journal holds (K8c); tests in `record_tests.rs` |
| `chat_core/drivers/acp/inputs.rs` | `mcp_setup`, `own_env`, `system_prompt`: what agy is handed at open, from the shim's own library code (K8a2) |

`ChatEvent` (`types/chat.rs`) stays the outward wire. CCP is what drivers speak; `project` is the only way CCP becomes a `ChatEvent`.

## Wire names

`sessionUpdate` is the tag, fields are camelCase. ACP kinds keep ACP's name: `user_message_chunk`, `agent_message_chunk`, `agent_thought_chunk`, `tool_call`, `tool_call_update`, `plan`, `usage_update`, `session_info_update`, `available_commands_update`, `config_option_update`, `current_mode_update`. Ours carry the `_conductor/` prefix: `turn_started`, `turn_end`, `interrupt_ack`, `control_refused`, `api_retry`, `compacted`, `rate_limit`, `notification`, `session_started`, `session_ended`, `review_run`, `user_message`, `agent_message`, `message_usage`. `chat_core/tests.rs` pins every name.

A tool call keeps the raw input verbatim in `rawInput` and the app's tool name in `_meta.conductor.toolName` (and the subagent's parent in `_meta.conductor.parentToolUseId`). ACP's `kind` is a display guess; nothing keys on it.

## Two modes, one golden pin

`ClaudeDecoder::new(Mode)`:

- **Live** = what `ParserContext::new_live().feed` does: `stream_event` text deltas with the text-block ordinal and a sticky thinking flag, a `result` line as one `TurnEnd`, the full `assistant` line suppressed except the 529 `api_retry` notice, the tool_use salvage and the context figure.
- **History** = what `parse_line` does: stateless, `stream_event` and `result` lines ignored, an assistant line raises one `AgentMessage` per text block, a `ToolCall` per tool_use, and a `MessageUsage` when the line has a model or a `usage` key (even `usage: null`, which is a zero row).

The pin (`golden_tests.rs`): `project(decode(line))` equals the parser's output, `ChatEvent` for `ChatEvent`, line by line, in both modes; chunk sizes 1, 3, 17 and 4096 and CRLF input give the same result as `feed`. Corpus: `src-tauri/tests/fixtures/chat_core/` (live text turn, tool and error turns, a scrubbed transcript), the compact-spike capture, fake-claude shapes and the Google shim's `out_stream` lines (frozen in `google-shim-stream.jsonl` when K9 deleted the shim). A test also asserts, against a fixed list of `ChatEvent` types and notification kinds, that the corpus makes the parser raise each of them in both modes, so a pin that has gone vacuous shows up. The list is hand-kept: a new parser shape needs its name added there and a corpus line (`session_ended` has no parser source and is in neither list). The chunk and CRLF test runs Live only, since History has no byte-chunk path. The decoder keeps the parser's odd corners (a user line holding only tool results still raises an empty `UserMessage`, a `usage: null` line a zero usage) because the projection must equal the parser until the parser retires.

## What a raw line carries and where CCP holds it

Every field `ChatEvent` or the pump reads from a raw line:

| Raw read | Reader today | CCP home |
|---|---|---|
| `stream_event.event.delta.text` (`text_delta`) | `ParserContext::feed` | `agent_message_chunk.content` |
| `content_block_start` of type `text` (ordinal), `thinking` (sticky flag) | `ParserContext` | `agent_message_chunk.block`; `TurnEnd.hasThinking` |
| first `stream_event` after a `result` | pump `take_stream_event_seen` | `_conductor/turn_started` (once per turn) |
| `result.result` text | parser, `transient_from_result_line`, `harness_cards`, `no_stop_hook::settle`, markers | `TurnEnd.resultText`; `awaiting` and `autopilotChanged` (via `chat::markers`); `errorKind` |
| `result.is_error` | pump, `harness_cards::is_success`, `settle` | `TurnEnd.isError` |
| `result.total_cost_usd`, `duration_ms`, `usage.*` | parser (`TurnUsage`) | `TurnEnd.costUsd`, `durationMs`, `usage` |
| `result.stop_reason` | none today | `TurnEnd.stopReason` |
| assistant `usage` and `model` | parser (`TurnUsage`, history) | `message_usage` (history only) |
| assistant usage input + cache read + cache creation, `compact_boundary` tokens | `compaction::note_line` via `context_status::stream_line_context`; `context_status::tail::ContextCursor::fold` (K6a) | `usage_update.used` (Live: main-agent lines only, `parent_tool_use_id` null, above zero; History: every row, see K6a); `_conductor/compacted` |
| assistant `isApiErrorMessage`, `apiErrorStatus` | parser (`api_retry`) | `_conductor/api_retry.status` |
| assistant `tool_use` block (live salvage and history) | parser | `tool_call` |
| `tool_result` block or line | parser | `tool_call_update` |
| `rate_limit_event` with status `rejected`, `resetsAt` | parser notification; `daemon::rate_limit` reads the body | `_conductor/rate_limit.info` (verbatim) and `.resetsAt` |
| `control_response` with request id `interrupt-*` | `turn_boundary::interrupt_ack` | `_conductor/interrupt_ack` |
| non-`success` `control_response` with request id `set-model-*` or `set-effort-*` (a live model/effort switch the child refused) | none | `_conductor/control_refused` |
| `system init` | pump suppresses it; parser raises a session event | `_conductor/session_started` |
| `system compact_boundary` (both casings) | parser, `stream_line_context` | `_conductor/compacted` |
| `system available_commands` | parser | `available_commands_update` |
| `attachment` `hook_additional_context` | parser | `_conductor/user_message` |
| the workspace-trust "Enter to confirm" line | pump, not JSON | not CCP: a driver concern (K4) |

## What projects to nothing

`user_message_chunk`, `agent_thought_chunk`, `plan`, `usage_update`, `session_info_update`, `config_option_update`, `current_mode_update`, `turn_started`, `interrupt_ack`, `control_refused`, `review_run`. They have no `ChatEvent` shape; the pump reads them instead (K2). `project` maps `turn_end` to an `AssistantMessage` (when `resultText` is not empty) then a `TurnUsage` (with `model: None`, as the live parser does); `message_usage` to a `TurnUsage` with cost 0; `rate_limit` to a `Notification` of kind `rate_limit` whose body is `info.to_string()`; `available_commands_update` to a `Notification` of kind `available_commands`.

## `TurnEnd.errorKind`

The decoder fills only what a result line shows: `Transient` when `net_retry::classify::is_transient` accepts the trimmed text, `Auth` when the text is exactly `harness::shim::AUTH_REQUIRED_TEXT`, else `Other`. `UsageLimit { reset }` and `Died` are set by the pump or a driver, as is `interrupted` (the decoder always writes false).

**Missing `is_error`:** a result line with no `is_error` key decodes as not an error (`is_error` false) but is no proof of success either. `TurnEnd.okStated` is true only when the line said `is_error: false` in so many words; `no_stop_hook::settle` and the sign-in card read that, as they read the key before. (`okStated` has `#[serde(default)]`.)

## Journal envelope

One line per event: `{"seq":7,"ts":1700000000123,"event":{...CcpEvent...}}` (`journal_fmt::encode`). `decode` returns `None` for a blank or torn line. The path is `<data_dir>/journal/<session>.jsonl` from `journal_path`, which refuses a session id that is not alphanumeric, `-` or `_`, or is over 128 characters. Claude chats write no journal. The writer is `chat_core/journal.rs` (K7, below).

## The journal writer and `ChatLog`'s journal branch (K7)

`chat_core/journal.rs` holds `JournalWriter`, the one writer of a native driver's journal (`<data_dir>/journal/<session>.jsonl`, the envelope above). The core Google chat (`drivers/acp/chat.rs`, K8c, below) is its first caller.

- **Append-only, flushed at turn end.** `append` encodes one `JournalLine` (`seq` counts from 0, `ts` is the wall clock in ms) into a 64 KB `BufWriter`; a `TurnEnd` or `SessionEnded` flushes, so a clean run never leaves half a turn in the file. A buffer that fills mid-turn writes out early, and a crash can leave a torn last line.
- **A torn last line is tolerated.** `journal_fmt::decode` skips it. `JournalWriter::open` on an existing file ends an unterminated last line with `\n` before appending (so new lines never join the torn bytes) and resumes `seq` after the last readable line.
- **A Claude chat writes none.** `writer_for(data_dir, session_id, ChatSource)` answers `None` for `ChatSource::Claude` (and for an id `journal_path` refuses) and creates not even the folder.
- **The reader.** `ChatLog::journal(path)` reads the file's lines as `JournalLine`s: `LogLine.events` is the one event each carries, `offset` the line's start byte, and a torn line is a line with no events. `lines_from`, `lines_before` and `line_at` work as for a transcript. `ChatLog::open(&Instance)` takes the journal when `<data_dir>/journal/<session_id>.jsonl` exists, else the Claude transcript: a Claude chat never has one, so the file's presence is the native test until K8 gives an `Instance` a driver to ask. A journal's events are live-shaped (chunks, not whole messages), so a driver must write the readers' shape (K8c's `Recorder`, below), never raw chunks.

**Pins:** `chat_core/journal_tests.rs`: round trip through `ChatLog` (offsets, forward, backward, `line_at`, `seq` and `ts`), flush only at a turn or session end, an early write when the buffer fills, a torn tail skipped, a reopen after a torn tail (`seq` carries on, new lines read back whole), no journal and no folder for a Claude chat, and `ChatLog::open` choosing the journal when it exists.

## The core Google chat writes the journal (K8c)

`AcpChat` (`drivers/acp/chat.rs`) runs a core Google chat's turns the way `harness::shim::run` does, step for step (riders and Joe's startup hooks in front of the user's words, the permission relay, the one Stop follow-up, interrupt, a mode switch ending the chat, a kill mid-turn told to the model next time, a retry keeping its note and riders), but reports CCP: `AcpEvents` hands the pump one event per read, `AcpDriver` takes prompts, interrupts and the close. `AcpChat::start` opens the session through `open` and `TurnPolicy`; `spawn` runs it on its own task.

- **The journal holds the readers' shape, not the live one.** `record::Recorder` turns each live event into what is written: the user's message (clean text, journal only), a whole `AgentMessage` for the text a tool call closes (written ahead of the call), `ToolCall`, `ToolCallUpdate`, `UsageUpdate`, `SessionInfoUpdate`, `TurnEnd` and `SessionEnded`. A good turn's closing text rides on its `TurnEnd` (which projects to the message and the usage row), so no message repeats it; a failed turn keeps the text it had written. Chunks, thoughts, plans, command lists, mode updates, `TurnStarted`, rate limits and notes are live only. The riders never reach the journal.
- **History, context % and facts read it by path.** `ChatLog::at(path)` takes the journal branch when the file is `journal/<id>.jsonl` (`journal_fmt::is_journal_path`); `chat::history::locate_transcript` and `context_status::resolve_transcript` take `journal::existing_journal(session_id)` first. A Google chat's window is the account's fixed one, applied by the hint exactly as for the shim.
- **One writer per file.** `journal::shared_writer(path)` hands every appender in the process the same `Arc<Mutex<JournalWriter>>`, so the daemon-run review's `review_run` lands after the events the running turn has buffered and `seq` stays one run. The chat keeps its `Arc` for its life.
- **The reviewer.** `harness_review::record_run` writes a `_conductor/review_run` (`reviewer: daemon-review-<n>`, `finished` for a clean report, `failed` with the findings otherwise) when the sub's transcript is a journal, and the Claude-format `Agent` pair otherwise; `runs_so_far` counts both. `harness_review_live::run` runs a Google reviewer through `run_core` (the same guarded `agy acp` opened in the daemon's process, every permission refused, one prompt, the closing text read through `AcpDecoder`); the shim runner (`run_google`) is gone since pc-2039.
- **Spawn wiring (K8d0).** Every Google chat starts through `spawn_harness`, which hands off to `daemon/lifecycle/spawn_core.rs` (the only Google driver since pc-2039, below). The session holds `Session.transport`: `Transport::Child` (the claude and shim stdin) or `Transport::Core` (`AcpDriver` plus the chat task's `AbortHandle`); every writer (`send_prompt`, `send_bare`, `interrupt`, `close_input`, `accept_trust_prompt`) is a `Session` method that dispatches on it, so `teardown.rs` has no driver of its own. `Session::pid` is `None` for a core chat and its registry row carries pid 0 (ram guard and the detectors skip 0); `kill_tree` aborts the task, which drops the agent child (`kill_on_drop`). The pump is `pump::run_pump<D: DriverEvents>`: `run_stdout_pump` (child) and `run_core_pump` (core) call it, with `pump::exit::ChatExit` standing for either exit (child wait, or the chat task's code). The row's transcript is the journal path, so the history pages, context percent and facts scan read it; the chat is named from the journal's first user line (polled for up to an hour, because the writer flushes only at a turn end). The in-process hooks hold the daemon weakly (`in_process::core_hooks`), so the pump task keeps the `HookCtx` alive. An image Joe attaches reaches every chat, Claude or core, as a `<file:PATH::NAME>` mention in the text (`src/shared/chat/draft-blocks.ts`), never as an image block, so `Driver::send_prompt` needs no room for one (`AcpDriver::send_turn` can still carry image blocks; nothing in the daemon sends any). `send_bare` (`/compact`) is refused for a core chat, and compaction refuses every harness account (`Skip::HarnessAccount`, "a Google or Codex chat is never compacted"). A core chat's task ends with `drivers::EXIT_AGENT_LOST` when its agent was lost mid-turn; that turn's error end has already cleared `busy`, so `pump::exit::core_exit_info` marks the exit `ExitInfo.in_turn` and a core sub that died working still gets its death card (pinned in `pump/exit.rs`). (The live billed run is K8d, below.) Tests: `daemon/lifecycle/spawn_core_tests.rs`.

**Pins:** `chat_tests.rs` (text and tool turns write the journal shape, a denied call, usage rows give the context percent, interrupt ack and cancelled end, a Stop block's one follow-up with usage added, a failed prompt carried on, queued prompts in order, a mode switch ending the chat, the chat log reading the file), `record_tests.rs`, and in `harness_review_tests.rs` the journal review run read by the facts scan, its `seq` order behind buffered events, and `run_core_in` against the fake agent.

## `after_turn`: the turn-end effects (K3a)

`chat_core/turn_end.rs` holds `after_turn(fx, turn, end, ctx)`: everything the pump does once a `TurnEnd` has been broadcast, in one function with its order fixed. The pump keeps the turn's text buffer, the rate-limit flags and the gen capture; it hands `after_turn` the `TurnEnd`, its `TurnBoundary` and a `TurnContext` (turn text, rejected, rejection reset, gen).

Every step goes through the `TurnEffects` trait, one method per daemon call. `daemon/pump/turn_effects.rs` is the real impl (`DaemonTurnEffects`: registry, notifier, compaction, subchats, wake queues); the test impl is a recorder. A new turn-end step is a trait method plus one line in `after_turn`, at the place its order demands. The order is the contract:

- the `waiting_on` notification is published before the status is written (`set_awaiting_if_gen`), while the turn's chip is current
- `joe_unlock_end_turn` runs before the busy clear, so a message of Joe's written right after it is not closed by this turn's end
- `finalize_close` (a confirmed `close_session`) runs before the sub's finish commit (`subchats::turn_end::on_turn_end`), then the snapshot, then `publish_instances_changed`
- a replayed result line (`--resume` history) is not a live turn: it frees no turn slot, clears no busy and commits no finish, but still drains the wake queues and still honours a confirmed close

**Pins:** `chat_core/turn_end_tests.rs`: the full call log of a live turn compared line for line, the ordering pairs above, and one test per group (finish commit, wake drains, turn slot, close_session) plus compaction, rejection, interrupt, preview and activity-correction cases. The `TurnUsage` broadcast that precedes the `waiting_on` notice is the pump's own, before `after_turn`, and is pinned by the recorded-turn test below. K3b's `after_exit` (below) follows the same shape.

## `after_exit`: the process-exit effects (K3b)

`chat_core/exit.rs` holds `after_exit(fx, ctx)`: everything `run_pump_exit` (`daemon/pump/exit.rs`) does once a child's stdout hits EOF or a read error. The pump hands it an `ExitContext` (the `pump_turn_gen` it last latched); the child itself lives in the real impl, `DaemonExitEffects`, behind a mutex, because the bounded exit-code peek and the final reap both await it. Every step is an `ExitEffects` method, the test impl is a recorder, and `run_pump_exit` is now just the wiring. A new exit step is a trait method plus one line in `after_exit`, at the place its order demands.

The order is the contract:

- the row leaves the session map first, so the next send finds the session missing and respawns with `--resume`
- `was_busy` and the first `is_moving` are read before anything clears or completes (the death card reads both)
- the exit code is peeked before the busy clear: a shutdown exit (OS console close, daemon going down) keeps the persisted busy flag so the next boot continues the cut-off turn
- orphaned prompts are expired before the question awaiting they pinned is cleared, and that clear runs only when something expired
- a close the `close_session` tool confirmed is honoured (teardown, then snapshot) before a sub's accepted finish is committed (`on_process_exit`)
- `is_moving` is read a second time after the awaits, since a move can be accepted meanwhile; a chat on its way into a main chat raises no death card
- the child is reaped, and its stderr tail replayed as a `process_error` notification, before `process_died`, so the card can quote it
- a non-interactive session is marked ended (`ProcessGone`) and runs none of the interactive cleanup

**Pins:** `chat_core/exit_tests.rs`: the full call log of an interactive death compared line for line, the ordering pairs above, and one test per branch (no orphaned prompt, no confirmed close, shutdown, move in flight or accepted late, idle death, non-interactive). The real handler is pinned by the unchanged `daemon::pump::exit` tests (a crash while moving, an OS shutdown exit, a plain mid-turn death card; Windows only).

## The `Driver` trait and the Claude stdin writers (K4)

`chat_core/drivers/mod.rs` holds `Driver` (the write half: `send_prompt(Prompt)`, `send_bare`, `interrupt`, `close_input`; the read half is `DriverEvents`, K4b below). `chat_core/drivers/claude/driver.rs` holds `ClaudeDriver`, a borrowed view of one child's stdin (`Session::claude_driver()`), and the only code that writes to a Claude child: `daemon::lifecycle::teardown` (`send_message*`, `send_bare_command`, `cancel_turn`, `end_session`) and the pump's workspace-trust answer all call it. Nothing else may write `session.stdin`.

- The caller still builds the text (sentinels, mention block, subchats note, `last_prompt`, `joe_message`, the echo): daemon policy. `Prompt` carries `clean` (what the ledger matches) and `wire` (what the child reads).
- `send_prompt` takes the stdin lock, then `provenance::stamp_guarded`, then writes and flushes, then confirms. The stamp rolls itself back on a failed or cancelled write and puts Joe's announcement back.
- `send_bare` (`/compact <focus>`) is the whole content: no sentinels, no mention block, no echo. It stamps `stamp_bare` (daemon source) under the lock and rolls back the same way.
- `interrupt` notes the request id on the session before the lock (the pump may read the CLI's `control_response` first) and withdraws that flag if the write fails.
- `accept_trust_prompt` writes `1\n`, the one non-JSON line; it stamps nothing.
- Line shapes are `user_line`, `bare_line`, `interrupt_line` (serde_json key order, alphabetical).

**Pins:** `daemon/lifecycle/stdin_byte_tests.rs` (Windows) drives the real senders into a probe child that copies its stdin to a file and compares the five lines byte for byte (written green on the code before the move); `chat_core/drivers/claude/driver_tests.rs` pins the builders, the order of writes, stamp rollback on a dead pipe for both prompt and bare, the stamp waiting for the lock, and the interrupt flag withdrawn on a failed write. A tokio `ChildStdin` is closed only by dropping it, so a test that needs EOF drops the session.

## `ChatLog`: one reader of a chat's history (K5)

`chat_core/log.rs` holds `ChatLog`, the only code that reads a Claude transcript line by line. `ChatLog::open(&Instance)` finds the file (the row's `transcript_path` when it is on disk, else `locate_transcript` under the row's cwd, else a scan); `ChatLog::at(path)` is for a caller that already has the path (every history caller today: `with_transcript`, the IPC and RPC layers pass a session id and cwd, not an `Instance`). It yields `LogLine { offset, raw, events }`: the byte offset the line starts at, the line without its terminator, and the `CcpEvent`s `ClaudeDecoder` (History mode) reads from it.

- `lines_from(offset, Partial)` is forward, with `consumed()` for the resume offset; `Partial::Skip` leaves a last line with no `\n` (a live tail, the digest scan), `Partial::Take` reads it (`replay`, `stats`), `Partial::TakeIfJson` reads it only when it is already a whole JSON value (the context cursor, below).
- `lines_before(upper)` is backward, newest first, a refill that doubles with the partial line (a multi-MB screenshot line stays O(len)).
- `line_at(offset)` is one line (`read_single_event`, the lazy tool-result load).
- `decode_line(raw)` is the per-line decode for a reader that frames lines itself (`daemon::jsonl_tail`).

Callers project first (`LogLine::chat_events`, which is `project_all`) and cut afterwards: `read_page_capped` runs `truncate_tool_result_at` on the projected `ChatEvent`s, the digest runs its keep filter. A blank line yields nothing; a line that is not UTF-8 or not JSON yields a line with no events, or nothing for non-UTF-8. `replay`, `stats` and `tail_new_events` used to fail or stop at a non-UTF-8 line; they now skip it like the page and digest readers always did.

The offsets are the history cursor: `HistoryPage.oldest_seq`, a tool result's `full_seq` and the digest's `scanned` are all a line's start offset. Still raw, outside `ChatLog`: `project_dashboard/history_scan.rs`, `daemon/subchats/ceiling.rs`, `daemon/subchats/git.rs` (`edited_files`, `own_uncommitted`: the list of files a sub edited; a journal path goes through `facts::journal_edited_paths`, i.e. `ChatLog`, so a Google or Codex sub's edits reach the finish gate's review and uncommitted checks) and the CLI-owned `tokens/` scan (whose title freeze also counts a journal's `_conductor/user_message` as a turn, so the `ai-title` the Stop hook appends to a core chat's journal is read). `context_status` and `hooks_server::context_cap` moved in K6a, `subchats/facts/scan.rs` in K6b (both below).

**Pins:** `chat/history_golden_tests.rs` against `tests/fixtures/chat_core/history-page.golden.json`: pages (limits 1, 2 and 3, a capped preview, the whole file), every tagged tool result loaded again by `read_single_event`, `tail_new_events` from the start, mid-line and the second line, `replay` and `stats`, over a transcript with multi-event lines, a big text and a big image result, a wide-script result, blank and non-JSON lines, a CRLF line, the scrubbed transcript and a last line with no newline. The golden was captured from the `parse_line` readers before K5; strings over 200 chars are stored as a length and an FNV hash. `chat_core/log_tests.rs` pins the offsets, order, partial line, chunk boundaries and `open`.

## The context readers fold `ChatLog` lines (K6a)

`context_status` (the chip, the dashboard, the nudges) and the per-turn cap rider (`hooks_server::context_cap`) read a transcript through `ChatLog` and fold each `LogLine` with one function, `ContextCursor::fold` (`context_status/tail.rs`). `ContextCursor::advance` (the per-turn tail, persisted with its `TailPos` head fingerprint) runs it over `lines_from(offset, TakeIfJson)`; `compute_context_status` (a whole read) runs the same fold over `lines_from(0, Take)`, so the two cannot disagree.

- **From CCP events:** a `UsageUpdate { used, model }` is one usage row (occupancy, the last model named, the running maximum, the collapse test); a `Compacted { post_tokens }` is a boundary (its post figure stands as the occupancy until the next row, and becomes the collapse test's reference) and moves the epoch.
- **Still raw (`LogLine::raw`):** the caller's opt-in test (`context_cap::line_opts_in`: a `Skill` call naming `auto-respawn`, or the typed slash command) and the `isCompactSummary` marker, whose user line the decoder drops. They are Claude-only fields CCP has no event for.
- **`UsageUpdate` in History mode** carries every row `usage_from_line` accepts, a content-less assistant line, a subagent row, a zero row (the CLI's synthetic error line, model `<synthetic>`) included: the context readers always scored them, and a pin demands the same figures. Live mode keeps its filter (main conversation, above zero) for the compaction manager. `UsageUpdate.model` is the line's model, when it named one.
- **Accepted differences, none in a real transcript:** a boundary stating a post figure of exactly 0 is read as having none (CCP cannot tell 0 from absent, as the pump reads it); a boundary's post figure joins the running maximum on the cursor path as it always did on the whole read; a `result` line inside a transcript is not a usage row; a boundary counts only on a `"type":"system"` line (the decoder's rule); a non-UTF-8 line is skipped (the whole read used to stop at one, and the opt-in test used to see it lossy-decoded).

**Pins:** `context_status/parity_tests.rs` keeps the raw-line readers it replaced (a full `read_line` loop and a `TailReader` cursor) as oracles and demands the same `ContextStatus`, epoch and flag after every appended line of a transcript that reaches each branch, of the real compaction-spike transcript and of the scrubbed chat transcript, with the cursor round-tripped through its saved form between appends; the unchanged `context_status` and `context_cap` suites; `chat_core/log_tests.rs` for `TakeIfJson`.

## The facts scan folds `ChatLog` lines (K6b)

`daemon/subchats/facts/scan.rs` (`scan_transcript`, behind every sub's chips, the finish gate's `review_gap` and `unasked_page`) reads a sub's transcript through `ChatLog::at(path).lines_from(0, Partial::Take)` and folds each `LogLine` with `scan_lines`. A line's byte offset is its position (it orders lines as the line number did).

- **From CCP events:** a `ToolCall` is a use (name from `_meta.conductor.toolName`, input from `rawInput`, time from `timestamp`), a `ToolCallUpdate` its result (failed when its status is `failed` or its text is a `PreToolUse` hook refusal, `git::is_hook_refusal`), and a `_conductor/review_run` a reviewer call.
- **Still raw (`LogLine::raw`):** the subagent hand-back (`<agent-message from=...>` in a `queue-operation` entry, a `queued_command` attachment or a user line, and `toolUseResult.handbackReport`), which no CCP event carries; request-log lines are skipped there as before.
- **`_conductor/review_run`** (`ReviewRun { reviewer, state, summary }`) counts as a reviewer call that `review_gap` and the reviewer chip accept beside an `Agent`/`Task` call. `reviewer` is the run's id (what a sub may name as its reviewer; without one the run is filed by where it sits), `state` is `started`, `finished` or `failed`, and the latest state of an id decides: `finished` ran (its `summary` is the chip's words, none is still a run), `started` has no result yet, `failed` is no review. It starts where its first event sits, so an edit after it that is material makes it `BeforeLastEdit` like any reviewer. No Claude transcript line decodes to one: a driver journal writes it (K8c replaces G6c's fake `Agent` line, `harness_review.rs`, which a Claude-format transcript still carries until then).
- **Accepted differences, none in a real transcript:** a `tool_use` with no `id` is dropped by the decoder (the old pass kept an id-less edit); a tool result that carried an image has only the image in CCP, so its text reads as empty (a test run that returned a screenshot would lose its output line); a non-UTF-8 line is skipped, where the whole read used to fail and read as "unknown"; a time is read to the millisecond; only `user` and `assistant` lines carry tool blocks, where the old pass read `message.content` of any line type; an `isCompactSummary` user line decodes to nothing, so a `tool_result` on one is not seen; a result block counts as text only when typed `text` (the old pass joined any `text` field); a `tool_result` with no `tool_use_id` is filed under an empty id; a numeric `timestamp` reads as milliseconds, where the old pass read RFC3339 strings only. New: a top-level `tool_use`/`tool_result` line is read now, the old pass ignored it. A run whose id equals an earlier tool call's id is filed as `review_run:<id>` so it cannot overwrite that call's result; an id-less run is filed by its position, so a later id-less `finished` line is a separate run from an earlier id-less `started` one.

**Pins:** the existing `daemon::subchats::facts` and `finish` suites; `facts/scan_tests.rs`, which keeps the raw-line pass it replaced as `oracle_scan` and demands the same scan (every field, the test and reviewer facts, `ran_push`) over the two recorded reviewer fixtures at several cut points with and without their hand-back entries, a transcript of queue entries, attachments and a `handbackReport` line, and a mixed transcript (hook refusal without the flag, sized edits, shell tests, pushes, told calls with timestamps, a subagent's own calls, CRLF, a half-written last line); plus the `review_run` cases (finished, started, failed, started then finished, before a material edit, no id).

## The pump reads CCP (K2)

`run_stdout_pump` (`daemon/pump.rs`) reads `DriverEvents::next_event` (K4b, below) and works from the `CcpEvent`s of each read. The raw line is not CCP and no turn logic reads it: the driver flags the workspace-trust "Enter to confirm" menu (`Incoming::trust_prompt`, answered through `ClaudeDriver::accept_trust_prompt`, K4), writes the trace log itself, and hands the line back only for the pump's idle-line log.

| Pump step | Reads |
|---|---|
| turn start (`mark_turn_live`, busy, notify gate, net_retry marker) | `TurnStarted`, once per turn, so a trailing idle frame after the result starts nothing |
| interrupt answer (`settle_interrupt`) | `InterruptAck` |
| the compaction manager | `compaction::note_activity` per line; `UsageUpdate.used` to `note_context_used`; `Compacted` to `note_compacted` (a boundary with no post-compaction figure is ignored, as the raw reader ignored it) |
| usage-limit rejection | `RateLimit { info, resets_at }` to `rate_limit::handle_rate_limit` (`handle_rate_limit_rejection` keeps the body-text entry for the debug method) |
| turn end | `TurnEnd`: `awaiting`, `autopilot_changed`, then `no_stop_hook::settle(&TurnEnd)`, `harness_cards::{interested, enqueue}(&TurnEnd)` and `net_retry::classify::transient_from_turn_end(&TurnEnd)` |
| the broadcast | `chat_core::project::project(&CcpEvent)`, one `ChatEvent` per projection; `SessionStarted` is dropped as before; deltas are still coalesced by the pump |

The pump sets `TurnEnd.interrupted` (the acknowledged interrupt) and `ErrorKind::UsageLimit { reset }` (a refused turn's error end) itself, since the rate-limit event came on an earlier line; `Died` is set by no one yet: a process death is not a turn end, so `after_exit` (K3b) carries it as effects, not as a `TurnEnd`. A projected `ChatEvent` carries what `ChatEvent` has no room for (`Carry` in `pump.rs`: the whole turn end, or the rejection's figures) so `after_turn` (K3a, below) takes a `TurnEnd`.

The raw-line readers that K2 retired from production stay as `#[cfg(test)]` oracles the golden tests compare the CCP fields with: `turn_boundary::interrupt_ack`, `classify::transient_from_result_line`, `compaction::note_line`, `shim::is_login_expired_result`.

**Pins:** every `daemon::pump` test unchanged, `spawn_pin_tests.rs`, the golden here, and `daemon/pump/recorded_turn_tests.rs`: a recorded Claude turn (init, streamed text, a tool call, its result, a compaction, a heartbeat, a second block, the result) goes through the real pump on a probe child and must broadcast the `ChatEvent`s in `tests/fixtures/chat_core/pump-recorded-turn.events.json` (captured from the raw-line pump before K2; adjacent deltas of one block are merged and `seq` dropped, because the 100 ms coalescing timer decides how a burst splits) and leave the same `busy`, `awaiting` and compaction context.

## The pump reads `next_event`; a transport is a session incarnation (K4b)

`DriverEvents::next_event(&mut self) -> io::Result<Option<Incoming>>` is the driver's read half, owned by the one pump that drains a child (the write half, `Driver`, stays shared and borrowed: every sender in `daemon::lifecycle` calls it). One read is one source line of the child: `Incoming { events, trust_prompt, line }`. `events` is empty for a line that says nothing, and that still counts: the pump touches the watchdog and the compaction manager's activity for every read, as it did for every line. `None` is the end of the child's output; an `Err` is a read failure (the pump logs it and exits as at EOF).

`ClaudeEvents` (`drivers/claude/events.rs`) is the Claude read half: framing (`read_until`), `ClaudeDecoder::new_live`, the trust-menu check and the trace log. It keeps the half-read line in itself, so a `next_event` future dropped mid-line (the pump selects it against its 100 ms delta-flush timer) loses nothing. `run_stdout_pump`'s signature is unchanged (`child, stdout, session, ...`): it builds the `ClaudeEvents` from the stdout it is handed.

Two facts that used to be the child's pid are now the session's:

- **`Session.pid` is `Option<u32>`.** A driver with no OS child of its own has none. Anything that kills a child goes through `Session::kill_tree()` (a no-op without a pid); `Instance.pid` (the registry row) is unchanged.
- **Per-child state is keyed by `Session.incarnation`, a `u64` unique per `Session` object** (a respawn of the same chat is a new one). `subchats::compaction` (`Chat`, `InFlight`, `Saving`, `note_child`, `take_finished`, `note_live_turn_end`, `on_child_exit`) and the ask table's `stale_incarnation` take it where they took the OS pid, so a late call from an old child's pump still matches nothing of its successor's, and no pid is needed for it.

**Pins:** the K2 recorded turn (`daemon/pump/recorded_turn_tests.rs`), every `daemon::pump`, `daemon::lifecycle`, `daemon::subchats::compaction` and `daemon::subchats::asks` test (their other-child cases now pass another incarnation), `spawn_pin_tests.rs`, and `chat_core/drivers/claude/events_tests.rs` (one read per line, a silent line is still a read, the trust menu flag, a read dropped mid-line, the end of the stream).

## `TurnHooks`: the daemon's guards around a tool call, over HTTP or in process (K8b1)

`chat_core/hooks.rs` holds `TurnHooks`, what a chat driver asks the daemon around a tool call: `guard` (the sub write guard and push refusal), `commit_lock` with `release` and `release_all` (the cross-chat commit mutex), and `permission` (the card, with auto-accept and the sub push refusal in front of it). The handlers stay the daemon's (`daemon/hooks_server/`: `subchat_write_guard::decide`, `commit_lock`, `permission::permission_decision`, each now also callable as a function). A driver reaches them through a `HookWire` under the one shared `Hooks<W>`. K8b1 built two; K9 deleted the HTTP one (`HttpWire` in `HookBridge`, the shim's posts to the same routes from its own process):

- **In process** (`daemon::hooks_server::in_process::InProcessWire`, alias `InProcessHooks`): a driver inside the daemon calls the handlers directly. It holds the `HookCtx` weakly, so state that is gone is "could not be asked", never a stale allow. Nothing builds one outside the tests yet; the core Gemini driver takes it in K8c.

`Hooks<W>` is where the rules live, so the two cannot drift: only a sub asks the guard, and for every call, as a Claude sub's `*` matcher in an answer round (the guard answers nothing for a tool it does not guard, and decides the answer round's read-only list itself); the Google relay asks it under `shim::tools::guard_name`, so an agy `delete` or `move` call (named by its free-text title) is asked as `Write`; only `Bash` calls starting `git ` ask the lock; **both fail closed** (a wire error or an unreadable answer is a refusal, `the sub write guard could not be asked` / `the commit lock could not be asked`); a lock granted after its prompt round ended (`release_all` bumps the round) is given straight back and the call refused; `release` posts only for a call that took a lock. The card route fails closed in `PermissionRelay` (an `Err` or an answer with no `behavior` is `reject_once`). `PermissionRelay<H: TurnHooks>` holds the hooks, so the shim's relay and a core driver's run the same code.

**Pins:** `daemon/hooks_server/turn_hooks_tests.rs` runs one set of scenarios over a real daemon state (on both impls until K9, the in-process one since): a read-only sub refused and a writer passed, a sub's push refused by the guard and by the card, an unreachable daemon refusing the guard, the lock and the card, the lock excluding a second chat, `release_all` freeing a call that never ended, a late lock of an ended round going back, and the card answered by Joe. The shim's own `harness::shim` suites (S1c2 permission, S2a hooks and guard) ran on the HTTP impl until K9 deleted both.

### Riders, Stop and Joe's rules in process (K8b2)

`TurnHooks` also carries the three routes only the shim posted: `riders(prompt)` (`/hooks/prompt-submit`, the `additionalContext` of the answer), `stop(active)` (`/hooks/stop`; only `decision: block` returns its reason, and the Stop after a follow-up passes `active = true`, the CLI's loop guard) and `session_end()`. They **fail open**: a daemon that cannot be asked costs a turn its riders and its Stop check, never the turn (the guards above fail closed). `HookWire` gained `prompt_submit`, `stop` and `session_end`, each `Result<Option<Value>, String>` (`Ok(None)` is an empty, non-200 or non-JSON answer); the in-process wire calls `on_prompt_submit`, `on_stop` and `on_session_end` and reads their responses back (`in_process::json_body`).

`chat_core/policy.rs` is the orchestration the shim's `Shim` struct used to hold, now shared: `TurnPolicy<H: TurnHooks>` owns the hooks, Joe's `Rules` (the H1 engine, `harness::rules`, which runs his hook scripts as shell commands with no HTTP, so "in process" only means the daemon builds it with `open_rules` and `hub_dir`), the turn's refusal list and the pending rider. `begin` runs `SessionStart`, `riders_for(user_text)` joins his startup hook text (first prompt only), his prompt hooks and the daemon's riders (a retry gets the previous riders back, `keep_rider`), `prompt` frames them as data in front of the user's words, `follow_up(last_message, refused)` is the turn's one follow-up (the daemon's Stop block, then his Stop hook, then what his rules refused), `close_stop` is the Stop after it, and `end` posts session end. The shim and the core driver call the same methods.

**K8d, the live proof and the flip (2026-12-24).** A Google (Gemini) chat on `driver: core` was run end to end on Joe's own signed-in `agy` login, on a dev daemon (`CC_DAEMON_INSTANCE` set, its own data folder, never port 27183), beside the same flow on the shim. Rig: `node scripts/gemini-live.mjs <steps> --daemon <exe> [--driver core|shim|default] [--root shim|core]`. The rig seeds its own account row (a copy of Joe's saved Google row with a fresh id and an account folder under `C:\tmp\gemini-live-*`, no token in it); `--driver default` writes no `driver` key, which is what every stored account holds. A core chat's transcript is its journal, which the rig reads (a flushed turn end is waited for, because the row can go idle a moment before the flush, and the journal must hold every user message the rig sent, since until the flush its last line is the previous turn's end). The reviewer step is the `#[ignore]` test `harness_review::tests::live` (`CC_DATA_DIR=<rig data folder> cargo test --lib harness_review::tests::live -- --ignored --nocapture`).

| Step | Core | Shim |
| --- | --- | --- |
| Read a file (a `Read` line, no card for a read in the project) | PASS | PASS |
| Edit: deny leaves the file, the result is an error; allow edits it | PASS | PASS |
| Shell (`Bash` line and output) | PASS | PASS |
| `ask_user_question` card raised, confirmed, answered, the model says Blue | PASS | PASS |
| Stop mid-turn: idle in about 0.7 s, the chat takes the next message | PASS | PASS |
| Stop with a permission card open: card gone, next request raises a fresh one | PASS | PASS |
| Joe's rules text reaches the model | PASS | PASS |
| History page and context percent (core: the percent equals the journal's last `usage_update` over the 1,048,576 window) | PASS | PASS |
| Daemon killed mid-turn, new daemon resumes, the model recalls the file's word | PASS | PASS |
| Daemon-run reviewer on a tiny diff (`run_core`, real `agy`) | PASS (found the real bug in 7 s) | not re-run (G6c, unchanged) |

Totals: core 22 of 22, shim 20 of 20, default-driver account (no `driver` key) 22 of 22 with a journal written.

**Found while proving it, and fixed.**
- **A chat made on the shim must not lose its history on the core.** `ChatLog::open` prefers a journal when one exists, so the first core turn of a resumed shim chat would hide every earlier message (seen live: the resumed chat's history showed only the new turn). K8d kept such a chat on the shim (`made_by_shim`); pc-2039 replaced that with a one-time copy of its transcript into the journal (below), so it resumes on the core.
- A rig-only finding: the model often answers through `send_message` and ends with no text of its own; the shim transcript then holds the answer only as that tool call, the core journal also holds it as the turn's closing text. The rig reads both.

**The flip.** `HarnessDriver::default()` became `Core` in K8d, so a new Google account and every stored entry with no `driver` key ran the core, and `"driver": "shim"` was the rollback switch. Since pc-2039 `Core` is the only variant and any stored value reads as it (`HarnessDriver`'s own `Deserialize`, so an old `"shim"` never fails `accounts.json`); rolling back is a release revert.

## Shim-made chats resume on the core (pc-2039)

A Google chat made on the shim has its history in the shim's Claude-format transcript (`<config>/projects/<slug>/<id>.jsonl`) and no journal. Nothing starts `--acp-shim` for it any more: on its first core resume, `spawn_core::import_shim_history` copies that transcript into the journal once, before the chat's writer opens it (approach (a) of the todo: convert once, so every reader keeps one source per chat; a dual reader would have had to splice two files' byte offsets into one history cursor).

- **How.** `journal_import::import_transcript` reads the transcript through `ChatLog` (History mode, exactly as the history page reads it) and writes every event as one journal line, `seq` from 0 and `ts` from the line's own `timestamp`. The page of the journal equals the page of the transcript (pinned on the shim fixture and the scrubbed Claude transcript), and the core's `JournalWriter` carries `seq` on after the copy.
- **Which transcript.** The chat's registry row's `transcript_path` when it names a Claude-format file on disk (an older account's folder), else where the shim wrote it under the current account's config folder. No transcript means nothing to copy.
- **Safe.** The transcript is only read, never written or moved. The copy goes to a scratch file beside the journal and is published in one step (a hard link, which never replaces a file; a rename where the folder cannot hold one), so a crash mid-copy leaves no journal (the next resume copies again) and a journal with history that appeared meanwhile is kept. An EMPTY journal counts as none: the core's writer creates the file before `agy` opens, so a start that failed after that (expired login, missing `agy`) leaves one, and taking it for history would hide the transcript for good. A copy that fails refuses the start rather than going on with the history out of sight.
- **The agy conversation.** No move needed: the shim and the core keep it in the same session map, `<account config>/acp-sessions/<id>.json`, so the core's `open` resumes the shim's agy session.
- **The row.** `register_without_session_start` now also points an existing row at the journal (`Registry::set_transcript_path`), so readers handed the row's path read the journal.

**Pins:** `chat_core/journal_import_tests.rs` (page parity, the transcript left byte for byte, no scratch file left, `seq` and `ts`, the writer appending after the copy, never imported twice, no transcript no journal) and in `daemon/lifecycle/spawn_core_tests.rs` `a_chat_made_on_the_shim_resumes_on_the_core_with_its_whole_history` (the fixture shim transcript and session map in temp folders: agy is asked to resume `agy-1`, the history page shows the old turns then the new one, the row reads the journal, the transcript is unchanged) and `the_shim_transcript_the_row_names_is_the_one_copied`. Fixture: `tests/fixtures/chat_core/shim-transcript.jsonl`, the line shapes `harness::shim::transcript` wrote (deleted in K9; the fixture is what is left of it).

## K9: the shim's outside half is deleted

With every Google chat on the core (pc-2039 above), the retired `--acp-shim` process went: `harness/shim/out_stream.rs`, `transcript.rs`, `hooks.rs` (`HttpWire`, `HookBridge`), the shim's turn loop and `ShimEnv`, the `--acp-shim` hidden mode and `harness::entry::is_acp_shim`, and the shim's own suites. What the drivers import stays in `harness/shim/` as library code (list in docs/architecture/harness-adapter.md "Round K9"), and `Session::no_stop_hook` and `stop_seen` stay (the core sets `no_stop_hook`, its in-process Stop ask sets `stop_seen`). The two oracles the shim was were frozen first: the parity pin reads `tests/fixtures/acp/parity/*.json` (the shim's last run per case) and the golden corpus `tests/fixtures/chat_core/google-shim-stream.jsonl`. `shim::is_login_expired_result` stays as a `#[cfg(test)]` oracle for that corpus.

**Not proved live (K8d did not exercise these).** A Gemini sub that commits and is reviewed through `finish_subchat` (only the reviewer runner was run live, not the finish path; the code path is pinned by `harness_review_tests.rs`, the review run is read from the journal), an image sent to a core chat (it travels as a `<file:>` mention, so what is unproved is whether agy opens the file), `/compact` on a core chat (refused, with the "Google or Codex" reason), a core agent crash card (pinned in `pump/exit.rs`, not seen live), an interrupt during Joe's slow prompt or Stop hook (acked at once since pc-2024, pinned in `acp/chat_tests.rs` and `codex/chat_tests.rs`), and a Mac or Linux `agy`. Codex accounts route to `spawn_codex` (`spawn_harness.rs`, pinned in `spawn_codex_tests.rs`).

**Live, 2026-12-26 (pc-2037; dev daemon on master b30c51ce7, Joe's Google row with no `driver` key).** The `gemini-live.mjs` sweep passed again (after two rig fixes: `edit` reseeds `todo.txt`, and the journal counts as settled only once it holds every message the rig sent). Image: PASS, agy read a pasted PNG named by a `<file:>` mention (one Read card, since attachments live under the data dir) and named its colour; new step `image`. `/compact`: the refusal reads "a Google or Codex chat is never compacted, since its agent keeps its own context". Sub finish (`gemini-g9b-live.mjs gmain`, which now reads journals): a Google sub wrote, committed and finished, and the commit merged, but no daemon review ran for its risky file because `subchats::git::edited_files` reads only Claude-format lines (pc-2067). Joe's rules: none ran in a Google chat whose hub was imported after `~/.claude` moved every guard into one `dispatch.py` per event (pc-2066). A core chat's title is never read back from its journal (pc-2065). Still not run live: the crash card and the pc-2024 items.

**Pins (K8b2):** `turn_hooks_tests.rs` also runs (on both impls until K9, the in-process one since): a rider served once and framed, handed again to a retry; riders, Stop and session end failing open; a chat the daemon does not host never blocked; a daemon Stop block as one follow-up with the loop guard (Windows, a hosted probe session); a raw `git push` refused by Joe's rules with the model told why and Joe's card never reached; a hook that asks forcing the card on a pre-trusted tool; his `SessionStart` and prompt hooks framed; his Stop hook blocking once with `stop_hook_active` false then true. The S2a (`harness/shim/hooks_tests.rs`) and H1 (`rules_tests.rs`) suites ran on the HTTP impl until K9 deleted it. **Limit (as of K8b2):** nothing outside the tests builds an `InProcessHooks` or `TurnPolicy<InProcessHooks>` yet, and the rules' `transcript` path is empty in the tests (the core chat's journal is not a Claude transcript).
