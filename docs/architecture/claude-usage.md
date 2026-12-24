# Claude plan limits through the CLI (`src-tauri/src/usage/`)

Read before editing `src-tauri/src/usage/`, `scheduler.rs`'s plan read, the tray's usage rows or `daemon/methods/usage.rs`'s sign-in state.

The 5h and weekly rings (tray, dashboard account cards, phone header, routing
limits) come from the `claude` CLI's own `get_usage` control request, not from
the claude.ai cookie poll. Joe's call (2026-12-21): no cookie sign-in window, no
42 s wait on a refresh.

## How a read works

- `usage::read_account(account, ReadReason)` is the only source of a Claude plan
  snapshot. It asks a per-account cache (`usage/cache.rs`), which runs
  `usage::cli_read::run_cli` on a miss.
- `run_cli` goes through `ask::sidecar::prepare("The usage read", account.id)`, the
  same gate the ask/publish sidecars use: subscription accounts only, drift and
  credential checks, the metered-billing guard, `SpawnEnv`'s scrub, the account's
  `CLAUDE_CONFIG_DIR`. Conductor never reads a token: the CLI reads its own login.
- The child is `claude -p --input-format stream-json --output-format stream-json
  --verbose --safe-mode --strict-mcp-config --no-session-persistence`. One line
  goes to its stdin: `{"type":"control_request","request_id":"cu1","request":
  {"subtype":"get_usage","skip_behaviors":true}}`. The reply is a
  `control_response` whose `response.rate_limits` has the same shape as the
  claude.ai usage body, so `scraping::client::snapshot_from_usage_json` (the old
  parser, `RawUsage`) turns it into a `UsageSnapshot`.
- No model call, no turn, no session file. `--safe-mode --strict-mcp-config` keep
  the account's hooks, plugins and MCP servers from starting on every read.

## Measured (Claude Code 2.1.334, Windows, 2026-12-21)

| Run | Reply | Process exit |
|---|---|---|
| with the flags above | 0.6 s | 1.1 s |
| without `--safe-mode` (the account's hooks start first) | | 1.8 to 2.3 s |
| without `skip_behaviors` | | 15.5 s |
| `run_cli` through the Rust gate, real account `personal` | | 0.92 s |

The old poll's wall (42 s every refresh, Joe's figure) does not exist on this
path: a click costs one short process, never closer than 15 s to the last read.

## Cache

- `ReadReason::Scheduled` (the scheduler tick) accepts an answer up to 300 s old
  (T3 Code caches the same five minutes). `TurnEnd` (the Stop hook) 120 s.
  `Manual` (a dial click) 15 s.
- A failed read is kept at most 60 s (`FAILED_FOR`), so a logged-out account is not
  respawned on every ask and a fix shows within a minute.
- One slot per account with its own async lock: a tick and a click landing together
  share one process.

## Unknown is never a limit

- `rate_limits_available: false` (not signed in, API-key login) is
  `ReadError::NotSignedIn`; any other miss (no reply, a reshaped answer, a timeout,
  a refused request) is `ReadError::Unavailable`. Neither produces a figure.
- `scheduler::apply_account_outcomes` keeps no snapshot for a failed account, marks
  `NotSignedIn` as `AuthState::NeedsLogin`, and leaves its auth state alone on
  `Unavailable`. `routing/limits.rs` already treats an old or missing snapshot as
  unknown.
- A signed-out account (`NotSignedIn`) also loses its last figure
  (`scheduler::forget_figure_if_signed_out`); a transient miss (`Unavailable`) keeps
  the last one, which carries its own `captured_at`.
- Failure text is a fixed sentence: nothing `claude` printed is copied into it.

## The old claude.ai cookie poll is gone

The cookie poll (`do_poll_legacy`, `trigger_login`, `bootstrap::
trigger_auto_login_if_needed`, `scraping::fetch_usage*`, the `start_login` and
`recapture_account_cookie` commands, the wizard's browser step) was deleted
after it sat unused for one release. What stays on purpose: `scraping::
snapshot_from_usage_json` (the CLI read's parser), `fetch_org_list` (the legacy
`session.txt` migration), `fetch_web_account` and the Console login
(`auth::login_flow::run_for_account_at`, API-credit only), and the
`AccountIdentity.has_cookie` field, kept so the generated IPC types and the
account-row specs did not change (it now only reports a leftover session file).

What is NOT replaced: the API-credit balance. It needs a Console login
(`console-session-<id>.txt`), not the claude.ai one, and `get_usage` does not
carry it (`daemon/api_credit.rs`, `accounts/api_credit.rs`,
`scraping/console_credit.rs`; see api-credit.md).

## Sign-in state

`get_auth_state_map` (daemon) now reports an account `LoggedIn` when its own Claude
Code login (`.credentials.json` or the macOS Keychain) is usable
(`daemon::methods::usage::subscription_auth_state`, built on
`accounts::credentials::check`), not when a cookie file exists. The account row's
warning says Claude Code is not signed in and points at Reauth.

## UNVERIFIED

- `get_usage` down a daemon-hosted live chat's open pipe: only a short-lived
  `claude` per read was run. Reusing a chat's pipe would save a process but is not
  built.
- A second signed-in Claude account: only one (`personal`) is registered and signed
  in here. Per-account isolation is `CLAUDE_CONFIG_DIR` through the same gate every
  other spawn uses, and the cache is keyed by account id (unit-tested), but two real
  logins were not read side by side.
- The request is marked experimental in Claude Code. Other versions may reshape it;
  every unknown shape reads as unknown (tests pin that), never as a limit.
- macOS: the Keychain login path of `subscription_auth_state` and the CLI spawn on a
  Mac were not run.

## Tests

`cargo test --lib -- usage:: scheduler:: scraping::client` (add `daemon::methods::
usage` for the sign-in state). `live_read_of_every_subscription_account` is
`#[ignore]`d: run it by hand against real accounts
(`cargo test --lib live_read -- --ignored --nocapture`).
