# One provider-neutral source for rules, skills and hooks (round R0, 2026-12-21)

Joe, H0 card, 2026-12-21: "Design the single source first, then H1. We're not in a rush ... this isn't just about Gemini. This is about making a harness that can utilize the same kinds of functionalities using any kind of model out there."

This document settles the 8 items of `docs/architecture/harness-adapter.md` "Round H0 / Decision", decides the commit path, and ends with the revised H1 brief. Read-only round: nothing under `~/.claude`, `~/.gemini` or `~/.codex` was edited, no cargo, no UI built. Every fact marked VERIFIED was read or measured this session; anything else says UNVERIFIED and names who checks it.

**Already settled by Joe (not reopened here):** the daemon rule table is dropped (D3092); the hook list is the source and a neutral runner feeds Claude-shaped payloads; reading `~/.claude/settings.json` live is only the importer, never the permanent source; a commit `cc_conductor` tool is ruled out (D3093). **Three calls went to Joe's card and are answered (section 14):** the hub's storage is files first behind a store seam with a database as the long-term home (not a git repo of its own); the real `~/.claude` may become generated output later (opt-in, built last); and for now an unenforceable guard warns instead of closing the tool, with every such rule tracked as a gap to close so the same hooks run the same way on every model. Spots that these answers changed are marked `[card]`.

## 1. Facts that shape the design (measured read-only, 2026-12-21)

- **`~/.claude` is a git repo with a remote** (`SirBepy/sirbepy_claude_config`, 1718 commits). Joe's rules, skills and hooks already have history and a way to reach his Mac. Any new home must be at least as good, or he loses something.
- **Size of what exists.** `settings.json` 27 KB with **59 hook commands in 8 events** (PreToolUse 40 groups, Stop 6, PostToolUse 4, SessionStart 3, UserPromptSubmit 2, Notification, PreCompact, SessionEnd 1 each); the other settings keys are `env`, `permissions`, `model`, `skillOverrides`, `statusLine`, `enabledPlugins`, `extraKnownMarketplaces`, `outputStyle`, `pluginConfigs` and display flags. **101 skills, 45.9 MB**, 33 of them with scripts (216 `.py`, 137 `.mjs`, 64 `.js` files and 234 `.xsd` files inside them, plus 44 compiled `.pyc` that must never be copied); 107 skill text files name a `~/.claude` path. `CLAUDE.md` is 24 KB with 14 `~/.claude/...` path mentions. `hooks/` holds 122 `.py` scripts plus 8 helpers (`write-session-marker.ps1`, `secret-patterns.txt`, ...).
- **Every hook command is an absolute, machine-specific path**, e.g. `python "C:\Users\tecno\.claude\hooks\shortcut-create-guard.py"` (56 of 59 commands carry `C:`). The same list cannot run on his Mac as written.
- **44 of the 122 hook scripts name `.claude` in their own source**, most through `Path.home()` or `expanduser("~")` (for example `device-label`, `lessons`, `projects`, `tools/rename-session.ps1`). `_hooklib.py` uses no `__file__`. So the scripts are NOT relocatable by moving a folder, and the app must not rewrite their source (a rewritten guard is a guard nobody tested).
- **Today's Claude accounts already ARE a link farm of `~/.claude`.** `accounts/profile.rs:14-28` junctions `skills`, `projects`, `todos`, `sessions`, `commands`, `plugins`, `refs`, `code-style`, `snippets` and symlinks `CLAUDE.md`, `settings.json`, `settings.local.json` from `~/.claude` into every account's config dir. So for Claude "writing the account's files" is not new: it is replacing links by generated files, per account.
- **Gemini today** gets Joe's rules as text: `harness/shim/rules_text.rs` expands `<CLAUDE_CONFIG_DIR>/CLAUDE.md`, the project's `CLAUDE.md` and `@` imports into one 80,000-character `systemPrompt.append` (S1b, VERIFIED live in S1g: the model quoted the em dash rule). `agy` also reads `AGENTS.md`/`GEMINI.md` and a skills folder under its own home (docs, harness-adapter.md "Instruction files and skills"); which home `agy` honours is UNVERIFIED (item 2 below turns that into R2's first probe).
- **The shim already produces what a hook needs**: `map_call` gives the Claude tool name and input for every permission request, and the transcript it writes is Claude-shaped JSONL (H0). Whether Joe's `iter_turn_tool_uses` parses it is UNVERIFIED (H1's first test).

## 2. Item 1: where the source lives and how Joe edits it

**Joe's call, 2026-12-21 (card): the hub is not its own git repo, and the long-term home is a database.** He wants everything the app keeps (rules, skills, hooks, and later his todos and "any data that needs saving") in one persistent store, which can sit on a server with automated backups. So the design separates WHAT the hub is from WHERE it is stored:

- **The hub is a value, not a folder.** `Hub { rules, refs, skills, hooks, provider_settings }` is a plain in-memory structure. Every writer, the runner, the importer and the drift check take a `Hub`, never a path. That is the one rule that keeps the later database a swap instead of a rewrite.
- **A `HubStore` seam** (`load() -> Hub`, `save(change)`, `revision()`, `watch()`). R1 ships ONE implementation, `FileStore`: the layout below as plain files in a folder (no git requirement; Joe can still put that folder under git, or not). A `DbStore` is a later round with its own planning talk (the shared persistence layer for rules, skills, hooks and todos, where it runs, how it is backed up and synced to the Mac); it is NOT designed here, only kept possible.
- **Why files first anyway:** his rules are edited constantly by chats and by hand, and a file tree is the one thing every agent, editor and `/commit` handles today; the drift check (item 6) needs bytes to hash; and the file layout is exactly the export format a database store would also need (backup, hand edit, diff). A database later adds sync and backup, it does not replace the ability to read the files.

```
<hub>/
  hub.json                 schema version, hub id, providers on, per-provider target dirs, import base
  rules/
    global.md              Joe's CLAUDE.md equivalent (neutral markdown, tokens allowed)
    project/<repo-id>.md   optional rules for one project (today a project's own CLAUDE.md stays in the project)
  refs/  snippets/  code-style/   the files rules point at (whatever the importer finds reachable)
  skills/<name>/SKILL.md         copied whole with scripts; SKILL.<provider>.md overrides SKILL.md for that provider
  hooks/
    hooks.json             THE hook list (item 4)
    scripts/*.py|sh|ps1    byte-for-byte copies of the scripts, never rewritten by the app
  providers/
    claude/settings.base.json   every settings.json key except `hooks` (env, permissions, plugins, statusLine ...)
    antigravity/…  codex/…      provider-specific extras, empty to start
  .hub-import/             import base (hashes of what was imported, for the three-way re-import)
```

- **Location `[card]`.** `FileStore` lives at `<app data>/hub/` (`%APPDATA%\claude-conductor\hub` on Windows), a Setting `hubDir` moves it; no `git init`, no remote, no repo of its own. The Mac gets a hub by its own import until the database store exists (sync is not solved by this document, and Joe said it should be talked through first).
- **Editing.** Joe (or a chat) edits the files; nothing else is needed for R1 to work. The app watches the hub's content hash and regenerates outputs on change (and at chat spawn). A UI is a later round (R4) and, per Joe's rule, gets its own pictured design round first; it is out of scope here.
- **Tokens, so one copy fits every machine and provider.** Text in the hub never contains `~/.claude` or `C:\Users\<name>\...`. It uses `{{HUB}}` (the hub folder, resolved per machine), `{{SKILLS}}` (the target provider's skills folder), `{{PY}}` (`python` on Windows, `python3` elsewhere) and `{{skill:<name>}}` (rendered per provider, item 5). A hub lint (`hub check`, a script in `hooks/scripts`, run by `/commit` like the other prefilters) refuses a literal `~/.claude` or home path, so the hub cannot rot back into one machine.
- **No secrets, ever.** `.env`, credentials, tokens, `history`, `projects`, `sessions`, `todos`, `backups`, `debug`, `lessons`, `memory-archive` and every `*.pyc`/`__pycache__`/`node_modules` are on the importer's never-copy list. Joe's rule that no chat reads a token file stays; the broker (`api_read`/`api_write`) is how a chat reaches a service.

## 3. Item 4: the hook list, `applies_to`, and the capability model (replaces a hand-kept skip list)

A hand-written "skip list" is a second copy that drifts. Instead each side declares capabilities and the match is computed.

**A hook entry** (one JSON object in `hooks/hooks.json`; the event and matcher vocabulary is Claude's, because the payload fed to a command is Claude-shaped):

```json
{
  "id": "commit-guard",
  "event": "PreToolUse",
  "matcher": "^(Bash|PowerShell)$",
  "command": "{{PY}} \"{{HUB}}/hooks/scripts/commit-guard.py\"",
  "timeout_s": 60,
  "os": ["windows", "posix"],
  "needs": ["claude_home", "session_marker"],
  "unsupported": "deny_tool",
  "remedy": "Commit only through {{skill:commit}}; a raw git commit is denied."
}
```

- `needs`: what the hook cannot work without. Provider tags: `agent_tool` (a dispatched subagent exists), `skill_tool`, `tool_search`, `schedule_tool`, `updated_input` (rewrites the call), `post_result_edit`, `mid_turn_inject`, `compact_event`, `notification_event`. Machine tags: `claude_home` (the script reads state under `~/.claude`, which 44 scripts do; true on any machine where Claude Code has run), `session_marker` (host state a `/commit` step writes). **A hook with no `needs` runs everywhere.**
- Each provider declares what it `provides`. Claude provides every tag. A harness chat provides none of the Claude-only tags, plus the machine tags the machine really has. **A hook runs on a provider when `needs` is a subset of `provides`**, so a Claude-only hook never reaches Gemini because it says why, not because someone remembered. `applies_to` / `exclude` (lists of provider ids `claude`, `antigravity`, `codex`) exist only as an override for a hook that is wrong for a reason no tag names.
- `unsupported` says what a harness chat does when the hook is not enforceable: `skip` (advisory, telemetry, state recorders), `warn` (allowed, one line to Joe) or `deny_tool` (the hook guards a tool class it cannot check, so the call is refused). **Default for every guard is `warn` for now `[card]`** (Joe, 2026-12-21: the app has one user and he will use Gemini little until the full release, so do not close doors yet). `deny_tool` stays available per entry and is the switch to flip before a release that has other users. **The end goal is parity:** every hook behaves the same on every model, so each `warn` or `skip` row is a gap on the generated not-enforced list (item 8), to be closed by giving the provider what the hook `needs` (for the ticket and PR guards that is the same ground-check step Claude's skills perform before a write, run for a harness chat too), not by leaving it on that list.
- `unknown hook = claude only`: the importer's built-in classification (below) tags every hook it recognises; an unrecognised one gets `applies_to: ["claude"]` until Joe widens it.
- `os`: PowerShell-only entries (`aiusage-hook.ps1`) say `["windows"]`.

**The classification of today's 59 commands** (from the H0 inventory; the importer ships it as a built-in table keyed by script name, and H1's test names every entry):

| Class | Hooks | `needs` | In a harness chat |
| --- | --- | --- | --- |
| Command and path guards (pure regex on the call) | destructive-command, shell-content-write, cargo-test-pipe (deny arm), unbounded-scan, dev-server, flutter-workdir, dev-backend, package-manager, sensitive-file, secret-write, todos-em-dash, em-dash (Pre), croatian-question, question-preview-style, preview-html | none (`claude_home` for those that read `secret-patterns.txt`) | run, deny maps to reject |
| Git landing guards | commit-guard, push-gate, push-read-gate, commit-window, pr-guard, git-workdir | `claude_home`; `session_marker` for commit-guard | run; push is refused outright by `no-push` (new entry); see section 8 |
| Marker guards (need a Claude-only step to have run) | shortcut-create, linear-create, linear-update, shortcut-mutation, shortcut-raw-write, outbound-verify | `agent_tool` or a live token | `warn` for now (a gap to close: give a harness chat the same ground-check step); `deny_tool` before a multi-user release |
| Prompt and session injectors | output-style-reminder, flagged-skill-mention, lessons-index, memory-trigger (prompt arm), brain (`UserPromptSubmit`, `SessionStart`) | none | become a prompt prefix |
| Stop rules | em-dash (Stop), send-message-stop-guard, ui-screenshot-reminder, testing-floor-guard | `claude_home` | run after the stop reason, a block becomes one follow-up prompt (S2a) |
| State recorders and advisories | testing-floor-flag, list-peers-pre-edit-guard, chat-title-guard, approve-rename | none | run, never block |
| Claude-only | agent-todo-write, agent-shared-tree, dispatch-preamble, deferred-tool-blind-call, question-card-live-agent-warn, schedulewakeup, pubspec-lock-revert, precompact-backup, aiusage-hook, flutter-version-check, the three daemon curls | `agent_tool`, `tool_search`, `updated_input`, `compact_event`, `notification_event`, `schedule_tool`, or "S2a posts these" | skipped; reported (item 8) |

**The neutral runner** (a Rust module in the shim, H1): on every `session/request_permission` it builds the Claude-shaped payload (`session_id`, `transcript_path` of the shim's own JSONL, `cwd`, `hook_event_name`, `tool_name`, `tool_input` from `map_call`), runs every entry whose matcher matches and whose `needs` fit, in parallel with its `timeout_s`, and maps the answer exactly as Claude does: exit 2 or `permissionDecision: deny` is reject, `ask` is a permission card, anything else (including a crash or timeout) is allow, as Claude treats a non-blocking error. **It runs BEFORE the pre-trust answer**, so a pre-trusted tool like `api_write` still meets its guard (H0 row for the ticket guards). It exports `CC_PROVIDER`, `CC_HUB_DIR`, `CLAUDE_PROJECT_DIR`, `CC_SESSION_ID`. There is no daemon-side rule table: the runner has no rules of its own beyond reading the list.

## 4. Item 2: the per-provider writers

One module `harness/hub/` with a `ProviderWriter` per provider. A writer turns the hub into **deliveries**, of three kinds: `SystemAppend` (text handed to the model at session start), `File(path)` and `Folder(path)`. Every writer is a pure function of the hub plus the account (so tests compare strings, no disk), and writes only inside the account's own output directory unless Joe opted in (item 6).

| Provider | Rules | Skills | Hooks | Output directory |
| --- | --- | --- | --- | --- |
| **Claude** (subscription) | `CLAUDE.md` rendered from `rules/global.md` | `skills/<name>/` copies (the `SKILL.claude.md` override if present) | `settings.json` = `providers/claude/settings.base.json` + generated `hooks` key; Claude runs them itself, no runner | the account's profile dir. Opt-in per account: "Rules from: ~/.claude (today) / the hub". The writer never targets `~/.claude`'s own files unless item 6's takeover is on |
| **Antigravity** (`agy`) | `SystemAppend` (VERIFIED today: `systemPrompt.append`); no `AGENTS.md` needed. Role prompt and turn-status text stay in the append as now | **baseline: a skill index in the append** (name, one-line description, path of its `SKILL.md`; "when a task matches, read the file and follow it"), works on any model with a read tool; native folder as an optimisation once verified | the neutral runner (section 3) | the account's harness dir `<data>/harness/<id>/` for any generated file. Real `~/.gemini` untouched (it still loads Joe's own agy skills and hooks, S1d known limit) |
| **Codex** (C-rounds, later) | `AGENTS.md` in the account's `CODEX_HOME` (Codex reading `AGENTS.md` is UNVERIFIED here; C2b checks, with the append route as fallback) | same skill index baseline | the same runner on `item/*/requestApproval` | the account's `CODEX_HOME` |

- **Why the skill index is the baseline, not a skills folder.** Joe's goal is any model. A skill is only text plus scripts; the one capability it needs from the model is a file-read tool, which every coding harness has. The index costs about one line per skill (101 skills is a few thousand tokens, so it can be filtered by the hub's per-provider `skills.include`/`exclude`), needs no provider support and no write into a real home. A native skills folder is added per provider only after a probe proves the provider loads it (R2's first task for `agy`: one skill in the account home's `skills/`, one in `<cwd>/.agents/skills`, check `available_commands_update`; S1g saw agy list `~/.gemini/skills` today, so the real-home route is known to work, and it is the one that needs opt-in).
- **Typing `/name` in a harness chat.** Joe types `/commit`; no Skill tool exists. The shim does what `flagged-skill-mention.sh` does for Claude: inline that skill's `SKILL.md` (harness variant if present) into the prompt prefix.
- **Provider variants of a skill.** `skills/commit/SKILL.antigravity.md` replaces `SKILL.md` for that provider only, for the steps that name Claude-only tools (`Agent` reviewers, `Skill` loads, the session marker). No variant means the same text.
- **The writer for Claude is a replay, so it is testable without Claude.** The first test imports the real `settings.json` hooks, writes them back, and asserts the normalised hook list is identical to the original (tokens resolved to the same absolute commands). If that fails, nothing Claude-side ships.
- **Role, turn-status and per-turn text** (decisions log, todos, nudges) remain the daemon's own prompts (G4a). The hub owns only what Joe writes.

## 5. Item 3: skill copy and the path rewrite

- **Copied whole**, folder by folder, with scripts and sub-files, skipping `__pycache__`, `*.pyc`, `node_modules`, `.git`. 45.9 MB measured; the importer prints the size per skill and refuses a skill over a configurable cap (default 25 MB, so the 234 `.xsd` files of one skill are a conscious yes).
- **Rewrite rules** (text files only: `.md .sh .py .ps1 .json .txt .mjs .js .cjs`; never a binary), applied to the hub copy on import and again by each writer from tokens:
  1. `~/.claude/skills/`, `$HOME/.claude/skills/`, `%USERPROFILE%\.claude\skills\`, `C:\Users\<name>\.claude\skills\` (either slash, any case) → `{{SKILLS}}/`.
  2. The same four roots followed by `hooks/`, `refs/`, `snippets/`, `code-style/`, `tools/`, `scripts/`, `output-styles/` → `{{HUB}}/<same name>/`. A path into `hooks/` becomes `{{HUB}}/hooks/scripts/`.
  3. A bare mention of `.claude` that matches no rule (a state folder such as `~/.claude/projects`) is left untouched and listed in the import report as "reads Claude Code home". 107 skill files today name some `~/.claude` path; the report is how Joe sees which are content (rewritten) and which are state (kept).
  4. **Scripts are never rewritten** (section 1: 44 hooks hardcode it). A script that needs Claude's home gets `needs: ["claude_home"]`, the machine capability, and on a machine without `~/.claude` it is reported as not enforced instead of failing.
- The rendered form is deterministic (same hub revision gives the same bytes), which is what makes the drift check (item 6) a hash compare.

## 6. Item 5: how a deny reason reaches a model that cannot see it

H0 fact: agy's reject option has no text field, so the model sees only "user denied permission", then stops using that tool. Three layers, all fed by the same `remedy` field of the hook entry:

1. **Teach before it tries (primary).** The append gets a generated section `# Rules in force` listing, for every hook that applies to this provider and has a `remedy`, one line: what is refused and what to do instead (for `commit-guard`: "Commit only through the commit skill: read {{SKILLS}}/commit/SKILL.md and run its commit-pathspec.sh; a raw git commit is refused"; for `dev-server-guard`: "start a long-lived server only through the supervised-run skill"). It is generated from the same list that enforces, so the text cannot disagree with the guard. `{{skill:name}}` renders as `/name` for Claude and as "the name skill (read <path>/SKILL.md)" for an index provider. This section is skipped for a provider whose deny reasons are visible (Claude).
2. **Tell it after a refusal.** The shim records each refused call with the hook's reason text (the hook's stderr or `permissionDecisionReason`) and, when the turn ends, sends **one follow-up prompt** carrying every reason of that turn plus the remedies, merged with any Stop-hook block reason (S2a's one follow-up, `stop_hook_active` loop guard, capped at one per turn). Mid-turn injection does not exist in ACP (H0), so the turn-end follow-up is the earliest honest moment.
3. **Joe's log.** Each refusal is also written as the existing `permission_note` system line, so the transcript shows why a call was refused.

Ruled out: a `cc_conductor` tool the model polls for "why was I denied" (a second channel the model must remember to call, and the first layer already prevents most refusals); allowing the call and checking afterwards (a guard that fires after the harm).

## 7. Item 6: opt-in, drift check and generated-file marking

**Default: the app never writes any file it did not create.** Every output goes to the account's own directory (`<data>/harness/<id>/`, a Claude account's profile dir the app made). The three real homes `~/.claude`, `~/.gemini`, `~/.codex` are read-only to the hub unless Joe flips one switch per target, "Let the hub write here" `[card]`, and that switch has to survive these steps:

1. **Dry run first, always.** The first write shows a diff of what would be created, replaced or left (never auto-applies).
2. **Backup.** Before replacing any existing file the app copies it to `<data>/hub-backups/<timestamp>/<relative path>`. It never runs git inside his repo (`~/.claude` is his own repo with its own history; the app does not commit there).
3. **Marking.** A generated text file starts with `<!-- generated by Conductor hub, revision <hash of hub inputs>; edit the hub, not this file -->` (or `# ...` for shell and python). JSON cannot carry a comment, so every managed folder also holds `.hub-manifest.json`: `{file: sha256, hub_revision, generated_at}` for each generated file. **Foreign files** (not in the manifest) are never touched or deleted.
4. **Drift check, before every write and on a timer.** For each manifest entry compare the file's hash with the manifest hash. Equal: safe to regenerate. Different: **hand-edited, not overwritten**; the app raises one card with three choices (adopt that edit into the hub, discard it, skip this file) and the chat starts on the old output meanwhile. A second drift, hub versus `~/.claude`, exists for as long as Joe still authors there: `hub.json` stores the import base, and a changed `~/.claude` file raises "your ~/.claude changed since import" with a three-way merge proposal (base, hub, new), never an automatic overwrite.
5. **Atomic writes** (temp file and rename, as `session_map` does) and one writer lock per target so two chats starting together cannot interleave.
6. **End state for the real `~/.claude` `[card]`.** Option A: never generated, so `~/.claude` stays what terminal Claude Code reads and the hub drives only app-owned homes (two truths for a terminal session, zero risk). Option B (recommended long-term): the same takeover switch can later point at `~/.claude`, after the dry run and backup, making it generated output so there is one truth everywhere; build it last (R3), after A has run for a while.

## 8. Item 7: importing today's `~/.claude` as the first source

A one-shot, re-runnable importer in the app (`hub import`), read-only on the sources:

1. **Find sources:** `~/.claude` (the CLAUDE.md, `settings.json`, `skills`, `hooks`, and the files they reach), plus, listed but not merged by default, `~/.gemini/GEMINI.md`/`AGENTS.md` and `~/.codex/AGENTS.md` (Joe's phrase: "proposes how to merge them all": each is shown as an extra rule source he can append or ignore).
2. **Closure, not copy-everything:** start from `CLAUDE.md`, every hook command and every skill; follow every path they name under the roots of section 5; copy only what is reached plus whole skill folders. What is not reached is listed ("left behind: 14 folders"), never silently dropped.
3. **Classify each hook** with the built-in table (section 3) and pre-fill `needs`, `unsupported`, `remedy`; unknown hooks are `claude` only.
4. **Rewrite** text to tokens (section 5) and write a report: counts, size, the 44 scripts that read Claude's home, the 107 skill files with paths, anything over the size cap, anything that looks like a secret (the same `secret-patterns.txt` the guard uses) and was therefore skipped.
5. **Proposal, then apply.** Nothing lands in the hub until Joe accepts the report (a card in R1, the Rules screen later). The importer's output is the hub plus `.hub-import/` base hashes.
6. **Idempotent.** A second run diffs against the base (item 6.4) and proposes only the changes.

## 9. Item 8: rules each provider reports as not enforced

Computed, never hand-kept: for each provider, the hooks whose `needs` is not a subset of `provides`, plus the degraded ones (below), written to a generated `NOT-ENFORCED.<provider>.md` in the hub and summarised in one line in the add-account flow and later in the Rules screen ("Gemini: 12 of 59 rules not enforced, each a gap to close; the figure is an example, H1 computes the real one). For `antigravity` today, from the H0 inventory (H1 turns this into a test that names each id):

- **Not enforced, `warn` for now (gaps to close, `deny_tool` is one setting away):** the ticket create and update guards (`shortcut-create`, `linear-create`, `linear-update`), `shortcut-mutation`, `shortcut-raw-write`, `outbound-verify`, `pr-guard`. They need the ground-check and proof steps Claude's skills perform before an outbound write; a harness chat has neither yet. Closing them means running those same steps for a harness chat (the skills are copied whole, so the first part is a skill variant; `outbound-verify` needs reviewers a harness chat can dispatch, G6c). The goal is the same hooks everywhere, so these stay on the list until they run.
- **Not enforced, skipped (cannot be fed from ACP):** the `updatedInput` rewrite arm of `cargo-test-pipe-guard` (its deny arm runs) and `dispatch-preamble`, any result edit (`PostToolUse` that rewrites output), mid-turn injection, `pubspec-lock-revert-guard` (needs the moment after the run), `precompact-backup` and `aiusage-hook` (no event).
- **Claude-only, skipped (`needs` a tool a Gemini chat lacks):** `agent-todo-write`, `agent-shared-tree`, `deferred-tool-blind-call`, `question-card-live-agent-warn`, `schedulewakeup`, `flutter-version-check`, the three daemon curls (S2a posts them).
- **Degraded (runs, but later or weaker than for Claude):** Stop rules fire after the turn and cost one follow-up prompt, not a block before the next step; a Read is seen, never blocked (`memory-trigger` Read arm, `push-read-gate`), so those become prompt-prefix injections; `git-workdir-guard` and `commit-window-guard` know the workspace root, not a `cd` inside a command.
- **Unchanged and enforced:** the command and path guards, the em dash guards on outgoing tool text and diffs, `commit-guard`'s raw-commit deny, `secret-write`, `sensitive-file`, `testing-floor` (after the stop reason).

A Codex run reports its own list the same way once its `provides` is known (C1).

## 10. The commit path (decided)

**Direction B.** A harness chat commits through the shared `commit` skill, which is a hub skill copied whole (so `commit-pathspec.sh` and the prefilter scripts travel with it); a raw `git commit` is denied; `commit-pathspec.sh` is the way in. No `commit` tool (ruled out by Joe, D3093), no raw-commit-plus-gate (A, the lighter fallback, stays unbuilt).

- **Why the existing guard already works.** `commit-guard` denies a raw landing without a session marker, and `commit-pathspec.sh` is a script run, not a landing command, so the guard never sees it and needs no marker (H0, `commit-guard.py:489-559` read). The script runs the prefilter gate, branch guard, HEAD guard, overlap, foreign-hunk and coverage checks itself. Its foreign-hunk check reads an auto-range as safe only when at most one live marker exists, which a harness chat (it writes none) satisfies.
- **What the skill text must change for a harness chat** (a `SKILL.antigravity.md` variant, written in R2): no `Skill` or `Agent` steps (the app runs reviewers, G6c), no `write-session-marker`, the save step and `/test` named as plain instructions, attribution lines left out (the guard denies any Claude or Anthropic attribution anyway, and the harness chat has its own).
- **`git push` is refused outright** for every harness chat by one new entry `no-push` (`PreToolUse` on `Bash|PowerShell`, a small script in the hub, `unsupported` n/a). The push pipeline needs Claude Skill loads and a `.push-ok` marker (H0), so a Gemini chat never pushes; Joe pushes, or a Claude chat does.
- **Commit window and clients.** `commit-window-guard` runs as-is in a harness chat (it needs `cwd` and the repo's remote, both known); a client repo's 23:00 to 10:59 rule therefore also binds Gemini.
- **UNVERIFIED, H1 checks:** that `commit-pathspec.sh` needs nothing the markers dir holds beyond the foreign-hunk case above (its body past the header was not read in H0); that the cross-session commit lock (G4b) fires on a script run and not only on a `git commit` command line.

## 11. What is decided and what is left

| Item | Decision |
| --- | --- |
| 1 Source and editing | A `Hub` value behind a `HubStore` seam; `FileStore` (plain files, app data folder, `hubDir` setting, no repo of its own) first, `DbStore` later with its own planning talk; tokens, lint, no UI yet `[card]` |
| 2 Writers | `ProviderWriter` per provider; Claude replay into a profile dir; Antigravity append plus skill index; Codex later |
| 3 Skills | Copied whole, rewrite rules 1 to 4, scripts never rewritten, `SKILL.<provider>.md` variants |
| 4 Hooks | One list, `needs` vs `provides` computed match, `unsupported` per entry defaulting to `warn`, goal parity on every model `[card]`, unknown = Claude only |
| 5 Deny reasons | `Rules in force` section, one end-of-turn follow-up, `permission_note` log |
| 6 Opt-in and drift | App-owned output by default, per-target takeover switch, dry run, backup, markers, manifest hashes `[card]` |
| 7 Import | Closure importer, report, accept, idempotent three-way |
| 8 Not enforced | Computed `NOT-ENFORCED.<provider>.md` plus a count in the UI |
| Commit path | B, shared commit skill, raw commit denied, push refused |

**Open and UNVERIFIED (named so nobody builds on them):** which home `agy` reads `skills/` and `AGENTS.md` from (R2 probe); that Codex reads `AGENTS.md` (C2b); that Joe's `iter_turn_tool_uses` parses the shim's transcript (H1 test 1); hook latency per request (H1 measures: about 20 Python hooks per shell request); whether Claude exports `settings.json`'s `env` to a hook process (R3, only matters if a Claude-native hook needs `CC_HUB_DIR`; the tokens avoid needing it); the classification table was built from H0's reader notes, so the importer must re-derive each `needs` from the script on first run and flag any difference.

## 12. Rounds (the build plan; H1 replaces the old H1)

| Round | What | Notes |
| --- | --- | --- |
| **H1** (billing, Sonnet high, cargo alone, fresh reviewer) | Hub core, hook importer, neutral runner | brief below |
| R2 | Rules and skills: importer for `CLAUDE.md`, refs, snippets, skills; `rules_text.rs` replaced by the Antigravity writer; skill index; `/name` inlining; `SKILL.antigravity.md` for commit; `Rules in force` section; the agy `skills/` probe | cargo alone, after H1 |
| R3 | Claude writer (replay test first), per-account "Rules from" switch, drift check, takeover switch with dry run and backup, NOT-ENFORCED files | touches real homes only behind the switch; Mac proof owed |
| R4 | Rules and skills screen (own pictured design round first) | UI, Playwright alone |
| R5 | Codex writer | rides C2b |
| R6 | Persistence talk, then `DbStore` | Joe wants one database for rules, skills, hooks, todos and "any data that needs saving", possibly on a server with automated backups. Planning talk first (where it runs, sync to the Mac, backups, migration of todos); the seam from item 1 is what keeps it a swap. Todo filed |
| R7 | Close the parity gaps | Run the same ground-check and proof steps for harness chats so each `warn` row of NOT-ENFORCED runs; flip `deny_tool` on whatever remains before a release with other users |

## 13. Revised H1 brief (paste to the queued H1 sub)

> **H1: the hub's hook list and the neutral runner, for harness chats.** Billing round (cargo), Sonnet high, cargo alone, fresh reviewer after the last edit. Read first: `docs/design/provider-neutral-rules/design.md` (this file, sections 3, 4, 6, 9, 10), `docs/architecture/harness-adapter.md` rounds S1c2 (permission relay), S1e1 (guard) and H0 (inventory), `harness/shim/permission.rs`, `harness/shim/tools.rs` (`map_call`), `daemon/pump/no_stop_hook.rs`. Never edit anything under `~/.claude`, `~/.gemini` or `~/.codex`; tests use a temp copy of a settings.json fixture, never Joe's real file. Never push, never use the em dash.
>
> **Build, in this order, each with a test that fails without it:**
> 1. `src-tauri/src/harness/hub/` (new): `Hub` (the in-memory value every consumer takes, never a path), a `HubStore` trait (`load`, `save`, `revision`) with ONE implementation, `FileStore` (`hub.json` and the layout of design section 2, every field `#[serde(default)]`); no git, no database yet (R6), but nothing outside `FileStore` may touch a hub path. `HookEntry` (`id, event, matcher, command, timeout_s, os, needs, unsupported, remedy, applies_to, exclude`), `hooks.json` load with an unreadable file kept as `.bad`, never read as empty; the token resolver (`{{HUB}}`, `{{PY}}`, `{{SKILLS}}`, `{{skill:x}}`).
> 2. **Hook importer** (read-only on sources): parse the `hooks` key of a `settings.json` into entries, rewrite `~/.claude`-rooted absolute commands to tokens, copy the referenced scripts byte-for-byte into `hooks/scripts/` (skip `__pycache__`, `*.pyc`), classify with the built-in table from design section 3 (every row named in a test; unknown = `applies_to: ["claude"]`), write `.hub-import/` base hashes. A round-trip test: import a settings fixture, render the Claude writer's `hooks` key, assert the normalised list equals the original.
> 3. **Capability match**: `provides(provider, machine)` and `runs_on(entry, provider)`; tests for `needs` subset, `applies_to`/`exclude`, `os`.
> 4. **Neutral runner in the shim**: build the Claude-shaped payload from `map_call` plus `session_id`, `cwd`, `transcript_path` (the shim's own JSONL); run matching entries in parallel with `timeout_s`; exit 2 or `deny` is reject_once, `ask` is a permission card, any other outcome (crash, timeout, bad JSON) is allow; **run BEFORE the pre-trust answer**; prompt hooks (`UserPromptSubmit`, `SessionStart`) build a framed prefix; Stop hooks run after the stop reason and a `block` becomes one follow-up prompt (S2a), merged with the refusal reasons of the turn (design section 6.2). An entry whose `needs` the provider lacks follows its `unsupported`: `warn` (the default; allowed plus one `permission_note` line and a row in the not-enforced report), `skip`, or `deny_tool` (refuse the matching tool; implemented and tested, off by default).
> 5. **`no-push`** as a hub hook script (refuses `git push` for a harness provider); no Rust rule table anywhere.
> 6. **Rules in force**: render the section from the entries' `remedy` fields and append it to the shim's system prompt append (provider-visible reasons skip it). R2 owns the rest of the append.
> 7. **Not-enforced report**: generate `NOT-ENFORCED.antigravity.md` from the list; a test names every hook id so drift shows.
> 8. **First tests that answer the open checks** (record the results in `docs/architecture/harness-adapter.md`): `iter_turn_tool_uses` parses the shim's transcript; `deferred-tool-blind-call-guard` is skipped by `needs` (it would deny every `cc_conductor` call); per-request hook latency with the real list (about 20 Python processes); brain `recall` and the pre-tool hook run with no `transcript_path`; `commit-pathspec.sh` commits from a harness chat with no marker (the commit skill's `SKILL.antigravity.md` is R2).
>
> **Done means:** `cargo test --manifest-path src-tauri/Cargo.toml --lib harness::` green with the new tests, red-proven on a HEAD copy; filtered cargo only (never the full lib); a Gemini chat in a dev daemon beside the live app (own `CC_DAEMON_INSTANCE`) refuses a raw `git commit` with the remedy text in the follow-up, runs `commit-pathspec.sh`, and has `git push` refused; harness-adapter.md gets a short round H1 section; the not-enforced list is in the doc.

## 14. Joe's calls (card, 2026-12-21)

Answers given 2026-12-21; the sections above already carry them (marked `[card]`).

- **Storage (Q1), Joe, verbatim in part:** "I don't think it should be its own repo. Actually, I'm not entirely sure. I think this is something that we should talk about a bit more ... I do eventually want to add the capability that everything is saved onto our kind of database ... persisted on a server somewhere ... It's not even just about the skills and it's not just about the CLAUDE.md file ... I would also in the long run want to add that our to-dos are located there ... any data that needs saving, I would want it to be saved there." **Result:** no git repo of its own; the hub is a `Hub` value behind a `HubStore` seam, `FileStore` first, a database store later after its own planning talk (round R6, todo filed). Neither option on the card was picked.
- **Real `~/.claude` (Q2):** B, opt-in later, built last (round R3, behind the per-target switch, dry run, backup and drift check).
- **Guards a provider cannot enforce (Q3), Joe:** "we don't care about it until the next phase ... it should just work immediately for all ... Don't worry about how maybe I could break something until the full release is out. This app is currently being used only by me. But ... when all of these phases are done, I want it so that the hooks happen the same way on all models." **Result:** default `warn`, not `deny_tool`; every unenforced hook is a tracked gap on the not-enforced list and round R7 closes them; `deny_tool` is built and tested but off until a release with other users. (His confusion, answered: the ticket and PR guards are not blocked by a missing check in the app, they are blocked by steps that only a Claude chat performs today, so a harness chat has to be given those same steps. That is R7, not a reason to close the tool in the meantime.)
