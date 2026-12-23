# Chat core (CCP)

Read before editing anything under `src-tauri/src/chat_core/`, `CcpEvent`, `ClaudeDecoder` or the golden pin. The app's own chat language: ACP `session/update` kinds plus `_conductor/*` extension kinds, one flat serde enum, `CcpEvent` (`src-tauri/src/chat_core/event.rs`). Plan: `docs/design/acp-core/plan.md`. This is round K1: the types, the Claude decoder and the golden pin. Nothing in production calls it yet; the pump and the parser still run the Claude path. K2 moves the pump onto it.

## Layout

| File | What |
|---|---|
| `chat_core/event.rs` | `CcpEvent`, `ToolCall`, `ToolCallUpdate`, `PlanEntry`, `TokenUsage`, `MessageUsage` |
| `chat_core/ext.rs` | `TurnEnd`, `StopReason`, `ErrorKind`, `ReviewRun` (provisional until K6b), `PromptBlock`, `SubRole`, `SessionMeta` |
| `chat_core/project.rs` | `project(&CcpEvent) -> Vec<ChatEvent>`: pure, per event, no state |
| `chat_core/journal_fmt.rs` | the journal envelope and path |
| `chat_core/drivers/claude/decode.rs` | `ClaudeDecoder`: raw Claude line to `CcpEvent` |
| `chat_core/drivers/claude/golden_tests.rs` | the golden pin |

`ChatEvent` (`types/chat.rs`) stays the outward wire. CCP is what drivers speak; `project` is the only way CCP becomes a `ChatEvent`.

## Wire names

`sessionUpdate` is the tag, fields are camelCase. ACP kinds keep ACP's name: `user_message_chunk`, `agent_message_chunk`, `agent_thought_chunk`, `tool_call`, `tool_call_update`, `plan`, `usage_update`, `session_info_update`, `available_commands_update`, `config_option_update`, `current_mode_update`. Ours carry the `_conductor/` prefix: `turn_started`, `turn_end`, `interrupt_ack`, `api_retry`, `compacted`, `rate_limit`, `notification`, `session_started`, `session_ended`, `review_run`, `user_message`, `agent_message`, `message_usage`. `chat_core/tests.rs` pins every name.

A tool call keeps the raw input verbatim in `rawInput` and the app's tool name in `_meta.conductor.toolName` (and the subagent's parent in `_meta.conductor.parentToolUseId`). ACP's `kind` is a display guess; nothing keys on it.

## Two modes, one golden pin

`ClaudeDecoder::new(Mode)`:

- **Live** = what `ParserContext::new_live().feed` does: `stream_event` text deltas with the text-block ordinal and a sticky thinking flag, a `result` line as one `TurnEnd`, the full `assistant` line suppressed except the 529 `api_retry` notice, the tool_use salvage and the context figure.
- **History** = what `parse_line` does: stateless, `stream_event` and `result` lines ignored, an assistant line raises one `AgentMessage` per text block, a `ToolCall` per tool_use, and a `MessageUsage` when the line has a model or a `usage` key (even `usage: null`, which is a zero row).

The pin (`golden_tests.rs`): `project(decode(line))` equals the parser's output, `ChatEvent` for `ChatEvent`, line by line, in both modes; chunk sizes 1, 3, 17 and 4096 and CRLF input give the same result as `feed`. Corpus: `src-tauri/tests/fixtures/chat_core/` (live text turn, tool and error turns, a scrubbed transcript), the compact-spike capture, fake-claude shapes and the Google shim's `out_stream` lines. A test also asserts, against a fixed list of `ChatEvent` types and notification kinds, that the corpus makes the parser raise each of them in both modes, so a pin that has gone vacuous shows up. The list is hand-kept: a new parser shape needs its name added there and a corpus line (`session_ended` has no parser source and is in neither list). The chunk and CRLF test runs Live only, since History has no byte-chunk path. The decoder keeps the parser's odd corners (a user line holding only tool results still raises an empty `UserMessage`, a `usage: null` line a zero usage) because the projection must equal the parser until the parser retires.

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
| assistant usage input + cache read + cache creation, `compact_boundary` tokens | `compaction::note_line` via `context_status::stream_line_context` | `usage_update.used` (main-agent lines only, `parent_tool_use_id` null, above zero); `_conductor/compacted` |
| assistant `isApiErrorMessage`, `apiErrorStatus` | parser (`api_retry`) | `_conductor/api_retry.status` |
| assistant `tool_use` block (live salvage and history) | parser | `tool_call` |
| `tool_result` block or line | parser | `tool_call_update` |
| `rate_limit_event` with status `rejected`, `resetsAt` | parser notification; `daemon::rate_limit` reads the body | `_conductor/rate_limit.info` (verbatim) and `.resetsAt` |
| `control_response` with request id `interrupt-*` | `turn_boundary::interrupt_ack` | `_conductor/interrupt_ack` |
| `system init` | pump suppresses it; parser raises a session event | `_conductor/session_started` |
| `system compact_boundary` (both casings) | parser, `stream_line_context` | `_conductor/compacted` |
| `system available_commands` | parser | `available_commands_update` |
| `attachment` `hook_additional_context` | parser | `_conductor/user_message` |
| the workspace-trust "Enter to confirm" line | pump, not JSON | not CCP: a driver concern (K4) |

## What projects to nothing

`user_message_chunk`, `agent_thought_chunk`, `plan`, `usage_update`, `session_info_update`, `config_option_update`, `current_mode_update`, `turn_started`, `interrupt_ack`, `review_run`. They have no `ChatEvent` shape; the pump reads them instead (K2). `project` maps `turn_end` to an `AssistantMessage` (when `resultText` is not empty) then a `TurnUsage` (with `model: None`, as the live parser does); `message_usage` to a `TurnUsage` with cost 0; `rate_limit` to a `Notification` of kind `rate_limit` whose body is `info.to_string()`; `available_commands_update` to a `Notification` of kind `available_commands`.

## `TurnEnd.errorKind`

The decoder fills only what a result line shows: `Transient` when `net_retry::classify::is_transient` accepts the trimmed text, `Auth` when the text is exactly `harness::shim::AUTH_REQUIRED_TEXT`, else `Other`. `UsageLimit { reset }` and `Died` are set by the pump or a driver, as is `interrupted` (the decoder always writes false).

**Fidelity note:** a result line with no `is_error` key decodes as not an error. `no_stop_hook::settle` and `harness_cards::is_success` read a missing key as neither; they only run on Google shim lines, which always carry it. K2 owns this.

## Journal envelope

One line per event: `{"seq":7,"ts":1700000000123,"event":{...CcpEvent...}}` (`journal_fmt::encode`). `decode` returns `None` for a blank or torn line. The path is `<data_dir>/journal/<session>.jsonl` from `journal_path`, which refuses a session id that is not alphanumeric, `-` or `_`, or is over 128 characters. Claude chats write no journal.

## What K2 needs

- The pump reads CCP, not raw lines: turn start from `TurnStarted`, the result fields from `TurnEnd` (replacing the raw `line_buf` reads in `no_stop_hook::settle`, `transient_from_result_line`, `harness_cards` and `interrupt_ack`), `RateLimit.resets_at`, and `UsageUpdate`/`Compacted` in place of `compaction::note_line`.
- Whoever feeds the decoder owns line buffering, or uses `ClaudeDecoder::decode_chunk`.
- `interrupted`, `UsageLimit` and `Died` are the pump's to set.
- The missing `is_error` default above.
- Pins to keep: every `daemon::pump` test unchanged, `spawn_pin_tests.rs`, and the golden here.
