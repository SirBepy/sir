# Harness adapter (Gemini through agy over ACP, Codex through app-server)

Read before editing anything under `src-tauri/src/harness/`, a `HarnessDriver`, `AccountKind::Harness`, or any code that spawns `agy` or `codex`. The plan and its rounds live in todo pc-2012 (G0 to G9, C1 to C4, R, O); this file holds only what was checked by hand, with the date and the CLI version. Nothing here is built yet: round G0 (2026-12-17) wrote it.

## How the facts below were checked

- **Rig:** `scripts/acp-probe/acp-probe.mjs` (a scenario file of steps, every wire message logged to a jsonl) and `scripts/acp-probe/probe-mcp.mjs` (a one-tool stdio MCP server). No cargo. Raw logs are scratch, not committed; every claim below was read from them.
- **Machine:** Windows 11, `agy` **1.5.18** (`%LOCALAPPDATA%\agy\bin\agy.exe`, binary dated 2026-11-27, on PATH), signed in with Joe's Google account, tier `free-tier` ("Antigravity Starter Quota"). A handful of small billed prompts, all on Hydrogen. The probe scrubs the metered-API env vars before spawning agy and writes its jsonl log beside the scenario file (`*.jsonl` there is gitignored). Example scenario: `scripts/acp-probe/example-scenario.json` (`node scripts/acp-probe/acp-probe.mjs <scenario.json>`).
- **Labels:** "VERIFIED" = seen on the wire this session. "DOCS" = Google's published docs (https://antigravity.google/docs, fetched as `<page>.md`) and not seen. "T3" = read in T3 Code's source (pingdotgg/t3code, `apps/server/src/provider/`), not seen. "UNVERIFIED" names the one check that settles it.
- **agy is old here.** 1.5.18 predates `agy usage` (1.5.22), eager client MCP servers (1.5.26) and the skills-home fix (1.5.30). Updating agy is Joe's call (it replaces his installed CLI); until then the three items stay UNVERIFIED, and G3's locator must read the version from `initialize` (`agentInfo.version`) and gate on it.

## Wire basics (VERIFIED, 1.5.18)

- **Transport:** newline-delimited JSON-RPC 2.0 on stdout/stdin of `agy acp`. Spawn `agy acp` with the workspace as cwd. stderr is free text (log lines), never protocol.
- **`initialize`** (`protocolVersion: 1`, client `fs` false, `terminal` false) answers without any sign-in. It returns `agentInfo {name "Antigravity ACP Server", version}`, `authMethods` (`oauth-personal`, `oauth-business`, `gemini-api-key`, `agent-platform`), and `agentCapabilities`: `loadSession`, `promptCapabilities {image, embeddedContext}` (audio false), `sessionCapabilities {resume, close, load, list, additionalDirectories}`, `auth.logout`, and `_meta.antigravity {tier, systemPrompt.append: true}`.
- **Sign-in state shows at `session/new`**, not at `initialize`: an unauthenticated home answers `error -32000 "Authentication required"`. A cached sign-in needs no `authenticate` call (none was sent). Conductor never offers `gemini-api-key` or `agent-platform` (API-key routes, see Billing).
- **Server requests carry STRING ids** (`"id":"1"`), unlike the numeric ids a client sends. Echo the id value with its type.
- **Paths are mixed:** tool input paths use `C:\tmp\...`, `locations` use `C:/tmp/...`, completed updates and `session/list` use `/C:/tmp/...`. Normalise before comparing a path with a worktree.
- **`tool_call` carries extra non-standard fields** (`name`, `args`) beside `title`, `kind`, `rawInput`, `locations`, `content` (diffs as `{type:"diff", path, newText}`). A parser must ignore unknown fields.

## Sessions: new, load, resume, list, close (VERIFIED unless a bullet says UNVERIFIED)

- `session/new {cwd, mcpServers, _meta?}` returns `sessionId` (a uuid), `models`, `modes`, `configOptions`, `_meta.antigravity.tier`.
- **`session/load`** in a **fresh process** works: it replays the whole history as `session/update` (`user_message_chunk`, `tool_call`, `agent_message_chunk`, `usage_update`, `session_info_update`) and the model remembers the conversation (asked "which file did you create", answered correctly). Replay means a load re-draws old tool cards: dedupe by `toolCallId` or prefer resume.
- **`session/resume`** also works, with **no replay** (only `available_commands_update` and `session_info_update` arrived). It is the cheap resume. T3 prefers it and cancels an auto-resumed turn first (`cancelResumedSessionBeforeRestartContinuation`): UNVERIFIED here, check by killing the process mid-turn and resuming.
- **`session/list {cwd}` ignores the cwd filter**: it returned every conversation on the machine (cwd, `title`, `updatedAt`). Filter client-side.
- **`session/close`** answers `{}`.
- **Title:** `session_info_update {title}` arrives after the first prompt (agy names the chat itself).
- **Storage:** conversations live in `~/.gemini/antigravity-cli/conversations/<id>.db` (sqlite) plus `brain/`, `conversation_summaries.db`. Do not read them: the plan's own transcript journal (todo pc-2012 Design) stays the source for history and context.
- **Config after load or resume:** load, resume and `set_config_option` all return the full `configOptions`; whether a changed `thought_level` or `mode` survives a restart was not proven (the loaded session was still at its default), so re-read the returned options and re-apply what the chat chose.

## Prompt turn (VERIFIED unless a bullet says UNVERIFIED)

- `session/prompt {sessionId, prompt:[{type:"text",text}]}` returns `{stopReason, usage}`. `end_turn` ends a normal turn (this replaces the Stop hook). `usage` = `inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens, thoughtTokens, totalTokens` for that turn.
- **Cancel:** the notification `session/cancel {sessionId}` mid-stream ends the pending prompt with `stopReason: "cancelled"` (sent after 4 s of a long story; text had streamed). No kill needed.
- **Streaming:** `agent_message_chunk` pieces (a chunk can split a word: `g0-note.` + `txt`), `tool_call` then `tool_call_update` (`pending`, `in_progress`, `completed` or `failed`), `usage_update {used, size}`, `available_commands_update`, `config_option_update`. `agent_thought_chunk` was not seen in these short turns (thoughtTokens are counted).
- **Steering:** T3 says 1.5.0+ steers a running turn with the next prompt. UNVERIFIED here; check by sending a second `session/prompt` while one runs.

## Permission requests (VERIFIED, mode `default`)

- A tool needing approval first appears as `tool_call` (`in_progress`) and `tool_call_update` (`pending`), then the agent sends **`session/request_permission {sessionId, toolCall, options}`** and waits. `options` was always exactly `[{optionId:"allow", kind:"allow_once"}, {optionId:"deny", kind:"reject_once"}]` (T3 sees an `allow_always` option for shell and web, with an `agy.security.warning` in its `_meta`; not seen here).
- **Answer** `{outcome:{outcome:"selected", optionId}}` or `{outcome:{outcome:"cancelled"}}`.
- **Allow:** the tool ran (`write_file` created the file). **Deny:** the tool ended `failed`, the file was not created, `rawOutput` says `user denied permission ... Do not attempt to circumvent this denial`, and the model stopped without further tool use (turn ended `end_turn`).
- **What asks in `default` mode:** file writes (`kind: edit`, with a diff in `toolCall.content`) AND every client MCP tool (`Run mcp_probe_probe_echo`). A plain file read was not exercised. So the daemon must auto-answer allow for its own `cc_conductor` tools (the equivalent of Claude's `PRETRUSTED_TOOLS`) and apply the sub write guard on `edit` requests by `locations`/`rawInput.Path`.
- **Modes** (`session/set_mode {modeId}` or `set_config_option mode`): `default`, `accept-edits`, `auto`, `plan`. Per T3 the CLI rejects `yolo` and `auto_edit`. A `plan` mode exists; Conductor has no use for it yet.
- **Native ask tool:** asked to "use your question tool", the model called `ask_question {questions:[{question, options[], is_multi_select}]}`; it went `pending`, **no `session/request_permission` followed**, and the turn ended `end_turn` with the question printed as plain text. T3 (newer agy) sees these as a permission request whose `toolCallId` starts `interaction_`. So on 1.5.18 the native ask tool is a dead end that wastes a turn. Conductor's one ask channel is the `cc_conductor` `ask_user_question` tool; whether agy's `ask_question` can be disabled (a `permissions.deny` rule or `--settings`) is UNVERIFIED, check it in G4 with `agy --settings '{"permissions":{"deny":[...]}}'` (rule syntax in https://antigravity.google/docs/permissions: `read_file(*)`, `command(*)`, `mcp(server/tool)`; no rule form for `ask_question` was found).
- **Session-only settings:** `agy acp --settings <json or file>` (DOCS, `agy --help` lists the flag for the root command; UNVERIFIED on the `acp` subcommand, whose help does not list it) would let the daemon pass permissions without touching a config file.

## Client MCP servers (VERIFIED on 1.5.18 unless a bullet says UNVERIFIED)

- `session/new` and `session/load` take `mcpServers: [{name, command, args, env:[{name,value}]}]` (stdio). A one-tool stdio server (`probe-mcp.mjs`) was launched by agy, listed, and called.
- **Tool naming:** the model called `mcp_<server>_<tool>` (server `probe`, tool `probe_echo` gave `mcp_probe_probe_echo`). `tool_call.name` is that string and `title` is `Run mcp_probe_probe_echo`. Claude's form is `mcp__cc_conductor__<tool>` (double underscores), so every prompt, allow list and card that names a tool must go through one neutral helper, and matching on agy side uses `mcp_<server>_`.
- **Newer agy (1.5.26+, T3):** client MCP servers are lazy-loaded behind a proxy tool `call_mcp_tool` (`rawInput {ServerName, ToolName, Arguments}`, title `MCP Tool <tool>`) unless the session names them in `_meta.antigravity.eagerMcpServers: [name]`. UNVERIFIED here (needs 1.5.26+); G3 must pass `eagerMcpServers` AND recognise both title forms.
- **Joe's own agy config also loads:** `~/.gemini/config/mcp_config.json` (empty on this machine) and workspace `.agents/mcp_config.json` (DOCS). With an isolated per-account home (below) the first is not read.
- **Launch command:** the daemon's `cc_conductor` server is `<conductor exe> --mcp-permission` with env `CC_SESSION_ID` etc. (`daemon/claude_config/mcp_config.rs:80`); it is plain stdio MCP and fits an ACP `mcpServers` entry unchanged. UNVERIFIED end to end (G0 used a stand-in server so no app build was needed): check in G3 that `tools/list` and one relay call work through agy.

## Models and effort (VERIFIED unless a bullet says UNVERIFIED)

- **Two knobs, not one id.** `configOptions` has `model` (category `model`, select, here one value `gemini-4-hydrogen`), `thought_level` (category `thought_level`, select `low, medium, high, xhigh` labelled Low, Medium, High, Extra; default `high`), `mode`. The `models` block (legacy) lists combined ids `gemini-4-hydrogen-high|xhigh|medium|low`, current `gemini-4-hydrogen-high`. `agy models` prints the same four.
- **Set with `session/set_config_option {sessionId, configId, value}`**: answered with the full new `configOptions` (and a `config_option_update` notification). Verified for `thought_level` (`low`). `--model` and `--effort low|medium|high|xhigh|max` exist as flags for the CLI itself (DOCS, `agy --help`); `max` is not offered by this session's `thought_level`.
- **The picker therefore reads `configOptions`, never a hardcoded list.** A model is the `model` option value; effort is `thought_level`. Models differ per tier (below).
- **Gemini 4 Neon is NOT visible on Joe's account.** The account is `free-tier` and `agy models` lists Hydrogen only. Neon's slug is UNVERIFIED; settle it by running an initialize plus `session/new` scenario (the example scenario's first two steps) on an account with Pro or Ultra, or after Joe upgrades, and reading `configOptions.model.options`. G3 must not hardcode a Neon id: default to the first model the account reports and prefer one whose value contains `neon` when present.
- **Context window:** `usage_update {used, size}` carries the live context use and the window (`size: 1048576` on Hydrogen), so the context % needs no model table for agy.

## Instruction files and skills (VERIFIED where marked)

- **VERIFIED:** an `AGENTS.md` in the session cwd is read and obeyed (it said "Begin every reply with MANGO"; the reply began with MANGO). It is "always on" with no frontmatter.
- **DOCS** (https://antigravity.google/docs/rules): `<dir>/AGENTS.md` or `<dir>/GEMINI.md`, `<dir>/.agents/AGENTS.md` or `GEMINI.md`, `<dir>/.agents/rules/*.md` (frontmatter `trigger: always_on|model_decision|glob|manual` required there), in the workspace and every parent up to the repo root; global `~/.gemini/AGENTS.md`, `~/.gemini/GEMINI.md`, `~/.gemini/config/AGENTS.md|GEMINI.md`, `~/.gemini/config/rules/*.md`. Rules combine; a 20,000-token budget demotes the rest. `@[label](path)` inlines a file. Both AGENTS.md and GEMINI.md are read, so phase R (the generated per-provider files) writes `AGENTS.md` for agy and Codex both and needs no `GEMINI.md`.
- **Skills:** the `~/.gemini/skills` folder is read; session start sends `available_commands_update` listing them as slash commands (`goal, compact, schedule, ..., impeccable, cloudflare, ...` here). Joe's skill folders therefore load into a Conductor agy chat on his real home. An isolated home (below) loads none.
- **Append a system prompt per session (VERIFIED):** `session/new {_meta: {antigravity: {systemPrompt: {append: "<text>"}}}}`, advertised by `initialize` as `systemPrompt.append: true`. Test text "End every reply with PINEAPPLE" produced "MANGO Hi PINEAPPLE". This is the clean place for the role prompt, the turn-status prompt and the global rules, instead of a first-prompt preamble: it applies per session, is not part of the visible chat, and is not a hook. Per-turn injections (the brain notes, the decisions log, todos) still go in the prompt text, framed as data.

## Per-account home (Windows; each bullet is labelled)

- **`GEMINI_HOME` alone does NOT isolate a login on Windows.** With `GEMINI_HOME` pointing at an empty folder, `session/new` still succeeded as Joe's real account: agy stores its sign-in in one Windows Credential Manager entry (`gemini:antigravity`, seen with `cmdkey /list`), shared by every home. A second Conductor account built on `GEMINI_HOME` only would silently use the first account's login.
- **`GEMINI_HOME` + `SSH_CONNECTION` isolates.** The same empty home with `SSH_CONNECTION="127.0.0.1 0 127.0.0.1 0"` set answered `-32000 Authentication required`: agy takes the file-storage branch when it believes it runs over SSH (T3's workaround, `antigravityAuthSupport.ts`). `AGY_ACP_FORCE_FILE_STORAGE=1` alone did NOT isolate (the real login still worked). So the per-account env is `GEMINI_HOME=<dir>` plus `SSH_CONNECTION=<any 4-field value>`, and T3 also sets `AGY_ACP_FORCE_FILE_STORAGE=1`, `AGY_CLI_DISABLE_AUTO_UPDATE=true` (harmless extras).
- **Consequence for the plan:** the account's home also decides which global rules, skills, `mcp_config.json` and `hooks.json` load (`<home>/AGENTS.md`, `<home>/config/...`, `<home>/skills`: DOCS name these under `~/.gemini`; that `GEMINI_HOME` replaces that folder for them is UNVERIFIED, check with a file in a logged-in test home). The plan's rules hub writes into that home.
- **Login into an isolated home is UNVERIFIED:** `agy acp --login` (prints a Google link, reads a code) with `GEMINI_HOME` + `SSH_CONNECTION` set should write a token file into `<home>/antigravity-cli/` (T3 reads `antigravity-oauth-token` there, with `id_token_email`). Not run: it opens a browser and needs Joe. G3's add flow does it; the live check is Joe signing a second Google account into a throwaway home. The default home also keeps a token only in the Credential Manager (no token file in `~/.gemini/antigravity-cli/`).
- **Flags that also move state:** `--gemini-dir` (default `.gemini`), `--app-data-dir` (default `antigravity-cli`), `--cli_dir_name`, `--log-file`, `--process-per-session`. UNVERIFIED which one the ACP agent honours for the token; `GEMINI_HOME` plus `SSH_CONNECTION` is the combination proven to isolate.

## Usage and limits

- **Per-turn tokens and the context window come over ACP** (above). That is enough for tokens-per-account and the context %.
- **Quota (the `limits::at_limit` source) is `agy usage --json`** (DOCS: 1.5.22+; T3 `antigravityUsageLimits.ts`). Shape: `{status:"SUCCESS", command:{name:"usage", data:{groups:[{name, buckets:[{id, name, window:"5h"|"weekly", remaining_fraction, reset_time}]}]}}}`; groups are metered apart (Gemini, Claude and GPT); an untouched bucket reports the Unix epoch as `reset_time`. Each call launches agy (T3 notes about 1 GB unpacked and up to 30 s), so poll at most every 5 minutes. T3 finds `agy usage` ignores `GEMINI_HOME` and reads `$HOME/.gemini`, so it runs it with `HOME`/`USERPROFILE` pointing at a private temp home holding a copy of the account's token file plus `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`.
- **VERIFIED absent on 1.5.18, so the usage output is UNVERIFIED:** `agy usage` answers `unexpected argument "usage"` (seen). Needs agy 1.5.22 or newer. G7 depends on it; if Joe updates agy, rerun it and record the real JSON here.
- **Quota exhaustion error shape is UNVERIFIED** (not provoked: it would burn Joe's quota). G7 classifies from `session/prompt` errors; capture the first real one.

## Billing guard (VERIFIED env facts, plan unchanged)

- `initialize` lists `gemini-api-key` and `agent-platform` auth methods. They bill metered API. The guard must scrub `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_GENAI_USE_VERTEXAI`, `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION`, `GOOGLE_APPLICATION_CREDENTIALS` from the child env and never call `authenticate` with those method ids. T3's env allow-list also names `AGY_ACP_CCPA_PROJECT` and `AGY_ACP_ENABLE_OAUTH`; scrub them too. `settings.json` can also hold `gcp.project`/`gcp.location`: an isolated home has none.
- agy's `--cloud_code_endpoint` flag (default a Google CCPA endpoint) must never be set by Conductor.

## Rust crate or hand-rolled JSON-RPC (decision for G2)

**Hand-rolled over `serde_json`, with typed structs only for the ~12 messages Conductor uses** (initialize, session/new, load, resume, list, close, prompt, cancel, set_config_option, set_mode, the `session/update` kinds above, `session/request_permission`). Reasons:
- agy deviates from the schema in ways a strict typed client trips on: string ids on server requests, extra `name`/`args` fields, mixed path styles, `interaction_` permission requests, `_meta.antigravity`. T3 carries a roughly 1,600-line `AntigravityProtocol.ts` to normalise them.
- The crate's schema dependency is pinned exactly (`agent-client-protocol-schema =1.25.0`) and the crate moved 5.5.1 to 5.9.0 in 3 weeks (2026-11-21 to 2026-12-11): fast churn against a tiny surface.
- It adds an async-io/async-process/futures-concurrency stack beside Conductor's tokio code, for a protocol the Codex driver does not share (app-server is its own JSON-RPC dialect).
- Fallback if the hand-rolled client grows past the plan: adopt the crate then.

**Package safety check (done 2026-12-17, name-level):** `agent-client-protocol` 5.9.0 on crates.io is the official crate of the `agentclientprotocol/rust-sdk` org repo (264 stars, pushed 2026-12-14, not archived), owners `benbrandt`, `agu-z` and the `rust-maintainers` team, Apache-2.0, created 2025-07-24, 7.78M downloads (3.3M recent), 198 reverse dependencies, no yanked recent version. OSV returned no advisory for it; the RustSec advisory-db has no entry directory for it (404). It is the real package, not a typosquat. **Not done:** `cargo audit` on the resolved tree, which needs the crate added (cargo is out of scope for G0). If G2 ever adopts it, run `cargo audit` on the real tree first.

## Codex (not part of G0)

Codex facts stay as written in todo pc-2012: `codex app-server` JSON-RPC, `account/rateLimits/read` payload shape and MCP config passing are UNVERIFIED until round C1.

## Open checks left for later rounds

| Check | Needs | Round |
| --- | --- | --- |
| Gemini 4 Neon slug and its efforts | an account with Pro or Ultra | G3 |
| `agy usage --json` real output | agy 1.5.22+ (Joe updates agy) | G7 |
| Eager client MCP (`_meta.antigravity.eagerMcpServers`) | agy 1.5.26+ | G3 |
| `agy acp --login` into an isolated home, token file path, `<home>/AGENTS.md` loading | Joe signs in a second account in a throwaway home | G3 |
| `cc_conductor --mcp-permission` through agy end to end | the built app | G3 |
| Disable or map agy's native `ask_question` | `--settings`/permissions rule | G4 |
| Quota-exhausted error shape | a real limit hit | G7 |
| Steering a running turn, resume of an interrupted turn | one more probe each | G2 |
