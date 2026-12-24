# ACP core plan: the app's own chat language (CCP), built piece by piece

Source: the finished plan of the planning sub `gem-p1-acp-core-plan` (2026-12-23), copied here so build subs can read it. Goal from Joe: make our own language, based on ACP, and report everything to it; Codex is built straight onto it.

## How a build sub picks up a round

- Read `docs/architecture/harness-adapter.md` first, then this plan's section for your round.
- One cargo round at a time, serial: never run two cargo rounds, or a cargo round beside another cargo command, at once. Playwright and live-rig rounds also run alone.
- Run filtered cargo with `--lib` and the module filters named in the round (a bare filtered `cargo test` misses lib tests). A fresh checkout needs `pnpm exec vite build` first so `dist/` exists.
- The Claude path is pinned by golden and byte tests. Each round names its pins; they must be green on HEAD before you change anything, and `spawn_pin_tests.rs` stays green in every round.
- Google chats are never metered: the billing guard and the agy settings and `.env` checks are reused, never bypassed.
- Rounds marked BILLING or live rig never run overnight and get a fresh reviewer.
- Each round is sized for Sonnet at about half a window. The sizes are estimates.

## The language (CCP)

**Conductor Chat Protocol (CCP)**, new module `src-tauri/src/chat_core/`. It is ACP plus an `_conductor` extension namespace (ACP reserves `_` names for extensions).

- **ACP part:**
  - the `session/update` kinds: message, thought and user chunks, `tool_call`, `tool_call_update`, `plan`, `usage_update`, `session_info_update` (title), `available_commands_update`, `config_option_update`, `current_mode_update`
  - the turn end (`stopReason` plus usage)
  - `session/request_permission` and `session/cancel`
- **App additions (`_conductor/*`):**
  - `turn_started`
  - `turn_end` detail: `is_error`, `error_kind` (Transient, UsageLimit{reset}, Auth, Died, Other), interrupted, awaiting, autopilot_changed, has_thinking, cost, duration, the cache-token split, result text
  - `interrupt_ack`, `api_retry`, `compacted`, `rate_limit{resets_at}`, `notification{kind, body}`, `session_ended{exit_code}`
  - `review_run`, which replaces G6c's fake `Agent` line
  - user-echo meta: is_meta, author, client_msg_id, remote_echo
  - riders as prompt blocks tagged `kind: rider`
  - the sub role in session meta
- **Tool calls:** a ToolCall keeps the ACP `kind`, the raw input verbatim and `_meta.conductor.tool_name` (Bash, Edit...). Cards and history therefore need no frontend change.
- **What stays as is:**
  - `ChatEvent` stays the outward wire for the frontend, the phone and peers (Mirror decode is all or nothing). `chat_core::project` turns CCP into `ChatEvent`.
  - `Instance`, `InstanceKind`, `EndReason` and `TRANSPORT_TABLE` do not change, and no phone-link file is touched.
- **Sources:** Claude chats keep the CLI's JSONL as their source, decoded on read. Native drivers write `<data_dir>/journal/<session>.jsonl`, with the path derived from the session id. `tokens/` stays Claude-owned, because it scans all of `~/.claude/projects`.
- **Drivers:** run inside the daemon (trait `Driver`: spawn, send_prompt, send_bare, interrupt, answer_permission, resume, capabilities, next_event). The shim's HTTP calls back to its own daemon become function calls.

## Stage I: Claude through the core (cargo, serial)

Every round keeps `spawn_pin_tests.rs` green.

- **K1** types, Claude decoder, projection, `docs/architecture/chat-core.md`. No production change. Cargo `chat_core`, `chat::parser`.
  - Files: `chat_core/{event,ext,project,journal_fmt}.rs`, `chat_core/drivers/claude/decode.rs`.
  - It first lists every field that `ChatEvent` and the pump read from a raw line, and its CCP home: block ordinals, tool_use salvage, the 529 retry, the result fields. The journal envelope `{seq, ts, event}` is defined here.
  - **Pinned:** golden JSON byte-equality in two modes. Live: `project(decode)` == `ParserContext::feed`. History: == `parse_line`. Inputs are the parser fixtures, the fake.cjs shapes, the shim's out_stream output and scrubbed transcript lines.
- **K2** the pump consumes CCP. Cargo `daemon::pump`, `chat_core`, `harness::shim`.
  - Turn start (pump.rs:173), the result line, and the interrupt ack (:164) become CCP events.
  - `no_stop_hook::settle` (:343) and `transient_from_result_line` (:488) take `TurnEnd` fields. No `line_buf` survives.
  - **Pinned:** every `daemon::pump` test unchanged, plus a recorded-turn test: same ChatEvent broadcast sequence and same awaiting/registry outcome.
- **K3a** `chat_core/turn_end.rs` `after_turn(TurnEnd)`: the effects at pump.rs:319-569. Cargo `daemon::pump`, `daemon::subchats::turn_end`.
  - **Pinned:** a recorded call-log ordering test. Examples: waiting_on Notification between TurnUsage and set_awaiting, `finalize_close` before `on_turn_end`, `joe_unlock` before the busy clear. Plus one test per group: finish commit, wake drain, turn slot freed, close_session.
- **K3b** `after_exit` from `pump/exit.rs`. Cargo `daemon::pump`, `daemon::lifecycle`. **Pinned:** the exit and died tests, plus an ordering log.
- **K4** `Driver` trait. The Claude driver owns the real stdin writers: `teardown.rs:209` user line, `:277` `send_bare_command` (`/compact`), `:423`/`:450` interrupt. Cargo `daemon::lifecycle`, `daemon::claude_config`, `chat_core::drivers`.
  - `stamp_guarded` stays under the stdin lock. The bare command gets no sentinels, mentions or echo.
  - **Pinned:** byte tests of all three lines (green on HEAD first) and a stamp rollback test on a failed write.
- **K4b** the Session transport becomes a driver handle. The pump loop reads `next_event`, pid becomes optional, and pid-keyed state (`compaction::take_finished`) is keyed by session. Cargo `daemon::pump`, `daemon::lifecycle`, `daemon::subchats::compaction`.
  - **Pinned:** the K2 recorded turn, the pump tests and the pin test.
- **Release I.** The What's new line goes in first.

## Stage II: readers and journal

- **K5** `ChatLog::open(&Instance)` yields `LogLine{offset, raw, events}` per source line. It projects first, then `truncate_tool_result` runs. Cargo `chat::history`, `daemon::jsonl_tail`, `chat_core`.
  - Files: `chat/history.rs`, `chat/history_page.rs`, `chat/dashboard_digest.rs`, `daemon/jsonl_tail.rs`.
  - **Pinned:** a history page golden, byte-equal including seq offsets, multi-event lines and truncation fields.
- **K6a** context readers onto ChatLog: `context_status.rs`, `hooks_server/context_cap.rs`, the compaction boundary. Raw access is kept only for Claude-only fields. Cargo `context_status`, `daemon::hooks_server::context_cap`.
  - **Pinned:** the same context % and cap view on fixture transcripts.
- **K6b** `subchats/facts/scan.rs` onto ChatLog. `review_gap` accepts an Agent/Task ToolCall or `_conductor/review_run`. Cargo `daemon::subchats::facts`, `daemon::subchats::finish`.
  - **Pinned:** the existing facts tests, plus parity on fixtures (attachments, launched-agent text).
- **K7** journal writer: append-only, flushed at turn end, a torn last line tolerated. ChatLog's native branch reads it. Cargo `chat_core`.
  - **Pinned:** round-trip and torn-line tests. Claude chats write no journal (test).
- **Release II.**

## Stage III: Gemini onto the core

The shim parts are reused as library code, not rewritten: the ACP client `harness/acp/`, `fake_agent.rs`, `tool_names.rs`, `shim/tools.rs` mapping, the billing guard (`harness_child_env`, `agent_command`, `guard_before_spawn`, agy settings and `.env` checks), `session_map`, `rules_text`, the mode pin, `mcp_servers`, `quota`, and the `harness/rules` + `hub` engine.

- **K8a1** in-process ACP driver behind `HarnessConfig.driver: shim|core`, which takes a `#[serde(default)]` that keeps "shim". Cargo `chat_core::drivers::acp`, `harness::acp`, `accounts`.
  - Scope: spawn with the billing guard, session_map, resume and load, the mode pin, model/effort apply.
  - **Pinned:** the Claude golden and pin test, the S1e1 guard tests run on this spawn, shim tests untouched.
- **K8a2** decode (near identity), tool card names, MCP servers, quota to `rate_limit`, rules text. Cargo `chat_core::drivers::acp`. **Pinned:** the S1c1 fixtures project to the same ChatEvents as the shim.
- **K8b1** `TurnHooks` trait with an HTTP impl (shim) and an in-process impl, for the permission relay, the sub write guard and the commit lock. Cargo `harness::shim`, `chat_core`.
  - **Pinned:** the S1c2 and S2a guard suites run against both impls. Fail-closed is kept.
- **K8b2** riders, Stop (one follow-up), the H1 rules engine in-process. Cargo `harness::shim`, `harness::rules`, `chat_core`. **Pinned:** the S2a and H1 suites on both impls.
- **K8c** core Gemini chats write the journal. History, context % and facts read it. `harness_review.rs` writes `review_run`, and its Google runner moves to the core driver. Cargo `chat_core`, `daemon::subchats`, `context_status`.
- **K8d** BILLING, live rig alone, never overnight, fresh reviewer.
  - `scripts/gemini-live.mjs` on a dev daemon (`CC_DAEMON_INSTANCE`) with driver core: the S1g steps, plus a Gemini sub that commits, is reviewed and finishes.
  - Then flip the default to core. **Release III.**
- **K9** after one release on core, delete the shim's Claude-format outside half: `out_stream.rs`, `transcript.rs`, the hooks HTTP client, `no_stop_hook`, `stop_seen`, `--acp-shim`. Cargo `harness::`, `chat_core`, `daemon::pump`. Release. **Built 2026-12-24** after pc-2039 moved shim-made chats onto the core, with one change: `no_stop_hook` and `stop_seen` stay, because the core chat sets and reads them too (docs/architecture/harness-adapter.md "Round K9").

## Codex on the core

**Before C1:** Joe installs Codex and signs in with ChatGPT. Codex is not on this PC.

- **C1** `chat_core/drivers/codex/client.rs` app-server client plus a Rust fake app-server. `approvalPolicy` and `sandbox: workspace-write` are sent on every thread and turn. `never` and `thread/shellCommand` are never used (test). Cargo `chat_core::drivers::codex`.
- **C2a** locator (`codex.cmd` shell launch, `taskkill /T`, `CC_CODEX_BIN`), per-account `CODEX_HOME` with `cli_auth_credentials_store="file"`, `forced_login_method="chatgpt"`, `account/read` checked before every thread. The billing guard gets a Codex allowlist (`NEVER_IN_CHILD` is shared). Cargo `chat::billing`, `accounts`, `chat_core::drivers::codex`. BILLING.
- **C2b** decode `item/*` to CCP. The three approval requests go through the in-process `TurnHooks`. MCP route, context injection, `thread/resume`, journal. Cargo `chat_core::drivers::codex`, `daemon::lifecycle`. BILLING.
- **C2c** `model/list` efforts, `account/rateLimits/read` into `provider_usage` and `limits::at_limit`.
- **DC3** design round, beside anything.
- **C3** UI (Playwright alone).
- **C4** live proof (live rig alone). **Run 2026-12-24** with `scripts/codex-c4-live.mjs`: usage, main chat with an approval card, a sub that commits and finishes, kill and resume all passed; two bugs that stopped a Codex chat from starting or using any MCP tool were fixed on the way; a Codex sub's review, the fileChange approval, the Settings add and a quota error are unproven. Results: docs/architecture/harness-adapter.md "Round C4"; todos pc-2040, pc-2041.

Every round keeps the Claude golden and pin test green. No Codex shim exists.

## Release grouping

- **Release I** after K4b (Claude through the core).
- **Release II** after K7 (readers and journal).
- **Release III** after K8d (Gemini on the core, default flipped). K9 and Codex follow on the core.

## Decisions (from the planning sub)

- CCP = ACP `session/update` + turn end + `request_permission`, plus the `_conductor` extension namespace.
- `ChatEvent` stays the frontend, phone and peer wire; `chat_core::project` maps CCP to it; no `Instance` change.
- Drivers run in the daemon process; the shim's HTTP hook calls become a `TurnHooks` in-process impl.
- Claude chats keep the CLI JSONL as their source (decoded on read); native drivers write their own journal.
- Order: Claude through the core (K1-K4b), readers + journal (K5-K7), Gemini off the shim (K8-K9), then Codex.
- Gemini switches with `HarnessConfig.driver` shim|core (serde default shim) until the live proof, then flips.

Ruled out:

- Replacing `ChatEvent` on the wire: breaks older Mac and phone decoding.
- A child process speaking CCP: keeps the port reads and fail-closed HTTP back to its own daemon.
- Dual-writing a journal for Claude chats: two sources could disagree.
- Codex before Gemini moves: the core would first be proven on a provider not yet installed.

## Review

A fresh Sonnet reviewer checked the plan against the code. Its 8 findings are folded in:

1. K4's stdin writers corrected (not `jarvis_wake.rs` or `broker_rig.rs`).
2. `send_bare_command` and the stamp lock.
3. K1 lists the raw-line signals.
4. History-mode golden added.
5. K3 ordering test and split (K3a, K3b).
6. K5 per-line offsets and journal format defined in K1.
7. Raw access for `facts/scan.rs`.
8. New K4b driver transport round; K8a and K8b split; the `harness_review` runner moved into K8c.

## What stays unproven

- Round sizes are estimates.
- Whether an older client ignores an unknown `ChatEvent`: the plan adds none.
- The `cancel_turn` body past `:398` was not read.
- The Gemini live proof (K8d) ran (chat-core.md "K8d"). The Codex live proof (C4) ran once on 2026-12-24 with the gaps listed in harness-adapter.md "Round C4"; a Codex sub's daemon review, the Settings add, a quota error and a free plan are still unproven.
- The plan's file and line references (pump.rs:173, teardown.rs:209 and so on) were read at planning time and may have moved.

## Claude's calls (overrulable by Joe)

- Drivers run in-process, not as a child process speaking CCP.
- `ChatEvent` stays the frontend wire.
- Claude chats keep the CLI JSONL as their source.
- Gemini moves before Codex, so the core is proven on a provider that already works.
