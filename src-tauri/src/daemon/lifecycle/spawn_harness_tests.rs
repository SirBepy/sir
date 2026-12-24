//! Round S1e2: a Google chat through `spawn_session`, against the scenario fake
//! agent. The lib test binary stands in for BOTH executables the daemon would
//! start (the shim, and the fake `agy` the shim starts), so no `agy`, Node or
//! network is needed: see `spawn_harness::shim_command`.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use super::spawn_harness::{shim_argv, transcript_path};
use super::*;
use crate::daemon::session::{new_session_map, Session};
use crate::daemon::settings_cache::SettingsCache;
use crate::daemon::state::DaemonState;
use crate::harness::acp::Timeouts;
use crate::harness::entry::{is_acp_shim, FAKE_SCENARIO_ENV};
use crate::harness::shim::{args::ShimArgs, out_stream::Out, run_guarded, ShimEnv};
use crate::types::chat::ChatEvent;
use crate::types::Settings;

pub(super) const SHIM_CHILD_TEST: &str = "daemon::lifecycle::spawn_harness_tests::shim_child";
pub(super) const SHIM_ARGV_ENV: &str = "CC_TEST_SHIM_ARGV";

/// Not a test of its own: the lib test binary started by `shim_command` runs the
/// shim here, with the fake agent as its `agy`, and exits (the same trick as
/// `harness::shim::tests::fake_agent_child`).
#[test]
fn shim_child() {
    let Ok(raw) = std::env::var(SHIM_ARGV_ENV) else { return };
    // The daemon strips every metered variable from the shim's own env (`scrub_metered_env`);
    // `Rig` sets canaries in the daemon's env, so a missing strip stops every turn here.
    for name in crate::chat::billing_harness::NEVER_IN_CHILD {
        if std::env::var_os(name).is_some() {
            eprintln!("the shim inherited {name}");
            std::process::exit(97);
        }
    }
    let argv: Vec<String> = serde_json::from_str(&raw).unwrap();
    let scenario = std::env::var(FAKE_SCENARIO_ENV).unwrap();
    let home = tempfile::tempdir().unwrap();
    let env = ShimEnv {
        config_dir: std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from).unwrap(),
        cwd: std::env::current_dir().unwrap(),
        home: home.path().to_path_buf(),
        hub_dir: home.path().join("hub"),
        agent: Box::new(move || {
            let mut cmd = tokio::process::Command::new(std::env::current_exe().unwrap());
            cmd.args(["--exact", "harness::shim::tests::fake_agent_child", "--nocapture", "--test-threads=1"])
                .env(FAKE_SCENARIO_ENV, &scenario);
            cmd
        }),
        timeouts: Timeouts { setup: Duration::from_secs(20), cancel: Duration::from_secs(5) },
        daemon_port: Arc::new(|| None),
        cc_session_id: std::env::var("CC_SESSION_ID").ok(),
        own_env: Vec::new(),
        is_sub: false,
    };
    // `argv` starts with `--acp-shim`, which the real entry point has already consumed.
    let args = ShimArgs::parse(&argv[1..]);
    let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap();
    let code = rt.block_on(run_guarded(args, env, tokio::io::BufReader::new(tokio::io::stdin()), Out::stdout(), Ok(())));
    std::process::exit(code);
}

pub(super) fn test_state() -> Arc<DaemonState> {
    DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()))
}

pub(super) fn google_account(config_dir: &Path) -> crate::accounts::Account {
    crate::accounts::Account {
        // The shim's own tests: the default driver is the core, so a shim account says so.
        harness: Some(crate::accounts::model::HarnessConfig { driver: crate::accounts::model::HarnessDriver::Shim, ..Default::default() }),
        id: "g-1".into(),
        label: "Google".into(),
        colour: "#fff".into(),
        icon: "google".into(),
        config_dir: config_dir.to_path_buf(),
        chrome_profile_dir: PathBuf::new(),
        email: String::new(),
        org_uuid: String::new(),
        subscription_tier: String::new(),
        created_at: "2026-12-19T00:00:00Z".into(),
        fleet_eligible: false,
        kind: crate::accounts::AccountKind::Harness,
        endpoint: None,
    }
}

/// A folder no project has seen, outside the OS temp dir (which is never registered as
/// a project), removed when dropped.
pub(super) struct FreshCwd(pub(super) PathBuf);

impl FreshCwd {
    pub(super) fn new() -> FreshCwd {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join(".for_bepy")
            .join(format!("s1e2-cwd-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        FreshCwd(dir)
    }
}

impl Drop for FreshCwd {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Everything a test needs: a temp data dir (holding the env lock), the saved Google
/// account, the scenario env var, a fresh cwd and a daemon state. Env vars are cleared
/// on drop, before the data dir releases the lock.
pub(super) struct Rig {
    pub(super) state: Arc<DaemonState>,
    pub(super) cwd: FreshCwd,
    pub(super) config: tempfile::TempDir,
    pub(super) scenarios: tempfile::TempDir,
    _data: crate::daemon::subchats::TempDataDir,
}

impl Rig {
    pub(super) fn new() -> Rig {
        let data = crate::daemon::subchats::TempDataDir::new();
        let config = tempfile::tempdir().unwrap();
        crate::accounts::store::save(&crate::settings::paths::accounts_file().unwrap(), &[google_account(config.path())]).unwrap();
        // Canaries for `shim_child`'s check that the daemon strips metered variables.
        std::env::set_var("ANTHROPIC_API_KEY", "canary");
        std::env::set_var("ANTHROPIC_AUTH_TOKEN", "canary");
        Rig { state: test_state(), cwd: FreshCwd::new(), config, scenarios: tempfile::tempdir().unwrap(), _data: data }
    }

    pub(super) fn scenario(&self, prompt_ops: Vec<Value>, prompt_reply: Option<Value>, prompt_error: Option<Value>) {
        let path = self.scenarios.path().join("scenario.json");
        let mut prompt = json!({"expect": "session/prompt", "expect_params": {"sessionId": "agy-1"}, "ops": prompt_ops});
        if let Some(r) = prompt_reply {
            prompt["reply"] = r;
        }
        if let Some(e) = prompt_error {
            prompt["error"] = e;
        }
        let mut steps = handshake_steps();
        steps.push(prompt);
        let steps = json!(steps);
        std::fs::write(&path, json!({"steps": steps}).to_string()).unwrap();
        std::env::set_var(FAKE_SCENARIO_ENV, &path);
    }

    pub(super) fn params(&self, id: &str) -> StartSessionParams {
        serde_json::from_value(json!({
            "cwd": self.cwd.0, "model": "m-b", "effort": "low", "account_id": "g-1", "new_session_id": id
        }))
        .unwrap()
    }

    /// Sends `text` and returns every event up to and including the turn's `TurnUsage`.
    pub(super) async fn turn(&self, session: &Arc<Session>, text: &str) -> Vec<ChatEvent> {
        let mut rx = session.events.subscribe();
        send_message(session, text, false).await.unwrap();
        let mut seen = Vec::new();
        loop {
            let ev = tokio::time::timeout(Duration::from_secs(40), rx.recv())
                .await
                .unwrap_or_else(|_| panic!("the turn never ended, saw {seen:?}"))
                .expect("event channel closed");
            let done = matches!(ev, ChatEvent::TurnUsage { .. });
            seen.push(ev);
            if done {
                return seen;
            }
        }
    }

    /// The registry settles a turn after its last event: wait for busy to clear.
    pub(super) async fn idle(&self, id: &str) {
        for _ in 0..200 {
            if self.state.registry.get(id).is_some_and(|i| !i.busy) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        panic!("{id} never went idle");
    }
}

impl Drop for Rig {
    fn drop(&mut self) {
        std::env::remove_var(FAKE_SCENARIO_ENV);
        std::env::remove_var("ANTHROPIC_API_KEY");
        std::env::remove_var("ANTHROPIC_AUTH_TOKEN");
        let _ = &self.config;
    }
}

/// The scenario steps every chat starts with: the handshake and the model, effort and mode
/// settings `params` asks for. A prompt step follows.
pub(super) fn handshake_steps() -> Vec<Value> {
    let option = |id: &str, cur: &str, values: [&str; 2]| {
        json!({"id": id, "name": id, "category": id, "currentValue": cur,
               "options": values.iter().map(|v| json!({"value": v, "name": v})).collect::<Vec<_>>()})
    };
    vec![
        json!({"expect": "initialize", "reply": {"protocolVersion": 1}}),
        json!({"expect": "session/new", "reply": {"sessionId": "agy-1", "configOptions": [
            option("model", "m-a", ["m-a", "m-b"]),
            option("thought_level", "high", ["low", "high"]),
            option("mode", "accept-edits", ["default", "accept-edits"]),
        ]}}),
        json!({"expect": "session/set_mode", "expect_params": {"modeId": "default"}, "reply": {}}),
        json!({"expect": "session/set_config_option", "expect_params": {"configId": "mode", "value": "default"},
         "reply": {"configOptions": [option("mode", "default", ["default", "accept-edits"])]}}),
        json!({"expect": "session/set_config_option", "expect_params": {"configId": "model", "value": "m-b"}, "reply": {"configOptions": []}}),
        json!({"expect": "session/set_config_option", "expect_params": {"configId": "thought_level", "value": "low"}, "reply": {"configOptions": []}}),
    ]
}

pub(super) fn tool_ops() -> Vec<Value> {
    let chunk = |t: &str| json!({"op": "update", "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": t}}});
    vec![
        chunk("Hel"),
        chunk("lo"),
        json!({"op": "update", "update": {"sessionUpdate": "tool_call", "toolCallId": "c1", "title": "echo hi", "kind": "execute",
            "status": "in_progress", "rawInput": {"CommandLine": "echo hi"}}}),
        json!({"op": "update", "update": {"sessionUpdate": "tool_call_update", "toolCallId": "c1", "status": "completed",
            "rawOutput": {"output": "hi"}}}),
    ]
}

pub(super) fn end_turn() -> Value {
    json!({"stopReason": "end_turn", "usage": {"inputTokens": 11, "outputTokens": 3}})
}

// ---- the argv -----------------------------------------------------------------

/// `is_acp_shim` honours `--acp-shim` only as the first argument; the Claude-style flags
/// the shim reads follow, and the MCP config path comes last.
#[test]
fn the_shim_argv_starts_with_the_hidden_mode_and_carries_the_chats_flags() {
    let claude_style = crate::daemon::claude_config::endpoint_trim::chat_args(Some("s-1"), "s-1", "m-b", "low", false, false, false);
    let argv = shim_argv(claude_style, Path::new("C:/mcp/turn.json"));
    let mut full = vec!["exe".to_string()];
    full.extend(argv.clone());
    assert!(is_acp_shim(&full), "{argv:?}");
    let parsed = ShimArgs::parse(&argv[1..]);
    assert_eq!(parsed.resume_id.as_deref(), Some("s-1"));
    assert_eq!(parsed.model.as_deref(), Some("m-b"));
    assert_eq!(parsed.effort.as_deref(), Some("low"));
    assert_eq!(parsed.mcp_config.as_deref(), Some(Path::new("C:/mcp/turn.json")));
}

/// A Google chat's argv carries the harness base prompt, which names no Claude-only tool;
/// the Claude argv of the same builder keeps the Claude one.
#[test]
fn the_shim_argv_carries_the_harness_base_prompt_and_the_claude_argv_does_not() {
    use crate::daemon::claude_config::harness_prompts::HARNESS_TURN_STATUS_PROMPT;
    let _data = crate::daemon::subchats::TempDataDir::new();
    let st = test_state();
    let role = crate::daemon::subchats::role_launch(&st, "plain-h", None);
    let build = || crate::daemon::claude_config::endpoint_trim::chat_args(None, "plain-h", "m", "low", false, false, false);
    let value = |a: &[String]| a[a.iter().position(|x| x == "--append-system-prompt").unwrap() + 1].clone();
    let claude = build();
    assert!(value(&claude).contains("the CLI re-prompts a turn"), "the Claude argv keeps the Claude base prompt");
    let mut harness = build();
    super::spawn_harness::apply_harness_prompts(&mut harness, &role);
    assert_eq!(value(&harness), HARNESS_TURN_STATUS_PROMPT, "a plain Google chat adds no role text");
    assert_ne!(value(&harness), value(&claude));
}

#[test]
fn the_transcript_path_is_where_the_shim_writes_it() {
    let p = transcript_path(Path::new("C:/cfg"), Path::new("C:/proj/x"), "sid");
    assert_eq!(p, Path::new("C:/cfg").join("projects").join("C--proj-x").join("sid.jsonl"));
}

/// The shim process itself never gets a metered-route variable from the daemon's env.
#[test]
fn the_shim_command_strips_every_metered_variable() {
    let mut cmd = tokio::process::Command::new("shim");
    super::spawn_harness::scrub_metered_env(&mut cmd);
    let removed: Vec<String> = cmd
        .as_std()
        .get_envs()
        .filter(|(_, v)| v.is_none())
        .map(|(k, _)| k.to_string_lossy().into_owned())
        .collect();
    for name in crate::chat::billing_harness::NEVER_IN_CHILD {
        assert!(removed.iter().any(|r| r == name), "{name} is not removed from the shim's env: {removed:?}");
    }
}

// ---- refusals -----------------------------------------------------------------

async fn refused(rig: &Rig, params: StartSessionParams, sub_parent: Option<&str>) -> String {
    match spawn_session_as(&rig.state, params, sub_parent).await {
        Err(LifecycleError::ProviderRefused(text)) => text,
        Err(other) => panic!("wrong error: {other}"),
        Ok(_) => panic!("a refused Google chat started"),
    }
}

/// "Use subchats" on a Google chat starts it: a Google chat can be a main chat.
#[tokio::test]
async fn a_google_chat_with_use_subchats_on_starts_as_a_main_chat() {
    let rig = Rig::new();
    rig.scenario(vec![], Some(end_turn()), None);
    crate::sessions::chat_config::set_subchats_on("main-g", true);
    let session = spawn_session(&rig.state, rig.params("main-g")).await.expect("a Google main chat starts");
    assert_eq!(session.account_id, "g-1");
    assert!(crate::daemon::subchats::role_launch(&rig.state, "main-g", None).is_main());
    crate::daemon::lifecycle::kill_and_wait_for_teardown(&rig.state, "main-g").await;
    crate::sessions::chat_config::set_subchats_on("main-g", false);
}

/// A sub's first spawn names its main chat; a Google chat may be a sub, and its MCP child
/// carries `CC_SUBCHAT` so `finish_subchat` is listed to it.
#[tokio::test]
async fn a_google_chat_can_be_a_sub_and_its_mcp_child_is_marked_as_one() {
    let rig = Rig::new();
    rig.scenario(vec![], Some(end_turn()), None);
    let session = spawn_session_as(&rig.state, rig.params("sub-g"), Some("some-main")).await.expect("a Google sub starts");
    let path = session.mcp_config_path.clone().expect("an MCP config");
    let cfg: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(cfg["mcpServers"]["cc_conductor"]["env"]["CC_SUBCHAT"], "1");
    crate::daemon::lifecycle::kill_and_wait_for_teardown(&rig.state, "sub-g").await;
}

/// A push gate runs on Claude: a Google gate is refused before any child starts.
#[tokio::test]
async fn a_google_chat_is_never_a_gate() {
    let rig = Rig::new();
    let brief = crate::daemon::subchats::brief_for_test_gate("main-x");
    crate::sessions::chat_config::set_subchat("gate-g", Some(brief));
    let text = refused(&rig, rig.params("gate-g"), Some("some-main")).await;
    assert!(text.contains("gate"), "{text}");
    assert_eq!(rig.state.sessions.len(), 0);
    crate::sessions::chat_config::set_subchat("gate-g", None);
}

/// A ChatGPT (Codex) account is a harness account but has no driver: it must be refused, not
/// started on Google's agy with the Codex config folder.
#[tokio::test]
async fn a_codex_account_is_refused_before_any_child_starts() {
    let rig = Rig::new();
    let mut codex = google_account(rig.config.path());
    codex.harness.as_mut().unwrap().provider = crate::accounts::model::HarnessProvider::Codex;
    crate::accounts::store::save(&crate::settings::paths::accounts_file().unwrap(), &[codex]).unwrap();
    let text = refused(&rig, rig.params("codex-g"), None).await;
    assert!(text.contains("ChatGPT"), "{text}");
    assert_eq!(rig.state.sessions.len(), 0);
}

#[tokio::test]
async fn a_google_chat_cannot_be_forked() {
    let rig = Rig::new();
    let mut params = rig.params("fork-g");
    params.resume_id = Some("old-g".into());
    params.fork = true;
    let text = refused(&rig, params, None).await;
    assert!(text.contains("forked"), "{text}");
}

#[test]
fn an_account_entry_without_a_driver_key_takes_the_core_and_a_shim_key_keeps_the_shim() {
    use crate::accounts::model::{HarnessConfig, HarnessDriver};
    let cfg: HarnessConfig = serde_json::from_str(r#"{"provider":"antigravity","models":[]}"#).unwrap();
    assert_eq!(cfg.driver, HarnessDriver::Core, "the default since K8d");
    let shim: HarnessConfig = serde_json::from_str(r#"{"driver":"shim"}"#).unwrap();
    assert_eq!(shim.driver, HarnessDriver::Shim, "the rollback switch");
    // A default config writes the core out, so the key is stable on disk.
    assert!(serde_json::to_string(&HarnessConfig::default()).unwrap().contains(r#""driver":"core""#));
}

// ---- a chat through the fake --------------------------------------------------

/// The whole chain: `spawn_session` starts the shim, the shim drives the fake agent, and
/// the session's own event channel shows the user echo, the streamed text, a tool card,
/// the end of the turn, with busy then idle in the registry.
#[tokio::test]
async fn a_standalone_google_chat_streams_a_tool_card_and_ends_its_turn() {
    let rig = Rig::new();
    rig.scenario(tool_ops(), Some(end_turn()), None);
    let session = spawn_session(&rig.state, rig.params("g-chat-1")).await.expect("the Google chat starts");
    assert_eq!(session.account_id, "g-1");
    assert!(session.hook_settings_path.is_none(), "a Google chat has no hook settings file");

    let events = rig.turn(&session, "hello").await;
    assert!(events.iter().any(|e| matches!(e, ChatEvent::UserMessage { .. })), "the user echo: {events:?}");
    let deltas: String = events
        .iter()
        .filter_map(|e| if let ChatEvent::AssistantDelta { text, .. } = e { Some(text.as_str()) } else { None })
        .collect();
    assert_eq!(deltas, "Hello");
    let tool = events
        .iter()
        .find_map(|e| if let ChatEvent::ToolUse { tool_name, input, .. } = e { Some((tool_name.clone(), input.clone())) } else { None })
        .expect("a tool card");
    assert_eq!(tool.0, "Bash");
    assert_eq!(tool.1["command"], "echo hi");
    assert!(events.iter().any(|e| matches!(e, ChatEvent::ToolResult { .. })), "its result: {events:?}");
    assert!(
        events.iter().position(|e| matches!(e, ChatEvent::ToolUse { .. })).unwrap()
            < events.iter().position(|e| matches!(e, ChatEvent::ToolResult { .. })).unwrap()
    );

    rig.idle("g-chat-1").await;
    let row = rig.state.registry.get("g-chat-1").expect("a registry row");
    assert!(!row.busy);
    assert_eq!(row.awaiting.as_deref(), Some("done"), "no Stop hook ruled, so the pump settles the turn");
    crate::daemon::lifecycle::kill_and_wait_for_teardown(&rig.state, "g-chat-1").await;
}

/// A resumed Google chat: the pump expects replayed history lines first, and the shim
/// replays none, so its first live turn must still be seen as live and settle.
#[tokio::test]
async fn a_resumed_google_chat_runs_its_first_turn_live_and_settles() {
    let rig = Rig::new();
    rig.scenario(tool_ops(), Some(end_turn()), None);
    let mut params = rig.params("g-resume");
    params.new_session_id = None;
    params.resume_id = Some("g-resume".into());
    let session = spawn_session(&rig.state, params).await.expect("the resumed Google chat starts");
    let events = rig.turn(&session, "hello again").await;
    assert!(events.iter().any(|e| matches!(e, ChatEvent::ToolUse { .. })), "{events:?}");
    rig.idle("g-resume").await;
    assert_eq!(rig.state.registry.get("g-resume").unwrap().awaiting.as_deref(), Some("done"));
    crate::daemon::lifecycle::kill_and_wait_for_teardown(&rig.state, "g-resume").await;
}

/// The chat is busy while its turn runs: the pump marks it on the turn's first stream event.
#[tokio::test]
async fn the_chat_is_busy_while_its_turn_runs() {
    let rig = Rig::new();
    let mut ops = tool_ops();
    ops.push(json!({"op": "delay_ms", "ms": 600}));
    rig.scenario(ops, Some(end_turn()), None);
    let session = spawn_session(&rig.state, rig.params("g-busy")).await.unwrap();
    let mut rx = session.events.subscribe();
    send_message(&session, "go", false).await.unwrap();
    // The first tool card arrives well before the scenario's delay ends.
    loop {
        let ev = tokio::time::timeout(Duration::from_secs(40), rx.recv()).await.expect("no tool card").unwrap();
        if matches!(ev, ChatEvent::ToolUse { .. }) {
            break;
        }
    }
    assert!(rig.state.registry.get("g-busy").unwrap().busy, "busy while the turn runs");
    rig.idle("g-busy").await;
    crate::daemon::lifecycle::kill_and_wait_for_teardown(&rig.state, "g-busy").await;
}

/// A turn that failed is not "done": nothing rules on it, so the state stays undefined
/// (None) and nobody is told the chat finished well.
#[tokio::test]
async fn a_failed_google_turn_is_not_settled_as_done() {
    let rig = Rig::new();
    rig.scenario(vec![], None, Some(json!({"code": -32603, "message": "boom"})));
    let session = spawn_session(&rig.state, rig.params("g-fail")).await.unwrap();
    let events = rig.turn(&session, "hello").await;
    assert!(matches!(events.last(), Some(ChatEvent::TurnUsage { .. })));
    rig.idle("g-fail").await;
    assert_eq!(rig.state.registry.get("g-fail").unwrap().awaiting, None);
    crate::daemon::lifecycle::kill_and_wait_for_teardown(&rig.state, "g-fail").await;
}

/// Claude's SessionStart hook registers the project and the row; a Google chat has no hook,
/// so the spawn does it: a never-seen folder still gets both, with the shim's pid and the
/// transcript path the history readers look for.
#[tokio::test]
async fn a_chat_in_a_never_seen_folder_gets_its_project_and_registry_row_without_the_hook() {
    let rig = Rig::new();
    rig.scenario(vec![], Some(end_turn()), None);
    assert!(rig.state.settings.snapshot().projects.is_empty(), "the folder is new");
    let session = spawn_session(&rig.state, rig.params("g-reg")).await.unwrap();

    let row = rig.state.registry.get("g-reg").expect("the registry row exists before any hook could run");
    assert!(matches!(row.kind, crate::sessions::kinds::InstanceKind::Interactive));
    assert_eq!(Some(row.pid), session.pid, "the shim's pid, as the hook would record it");
    assert_eq!(row.transcript_path.as_deref(), Some(transcript_path(rig.config.path(), &rig.cwd.0, "g-reg").as_path()));
    let projects = rig.state.settings.snapshot().projects;
    assert!(projects.iter().any(|p| p.id == row.project_id), "the cwd's project: {projects:?}");
    crate::daemon::lifecycle::kill_and_wait_for_teardown(&rig.state, "g-reg").await;
}

/// The MCP file a Google chat is given: `cc_conductor` only, with no `approval_prompt`, no
/// browser tools and no broker token.
#[tokio::test]
async fn a_google_chats_mcp_config_has_no_approval_tool_no_browser_and_no_broker_token() {
    let rig = Rig::new();
    rig.scenario(vec![], Some(end_turn()), None);
    let session = spawn_session(&rig.state, rig.params("g-mcp")).await.unwrap();
    let path = session.mcp_config_path.clone().expect("an MCP config");
    let cfg: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    let servers = cfg["mcpServers"].as_object().unwrap();
    assert_eq!(servers.keys().collect::<Vec<_>>(), ["cc_conductor"], "no connectors");
    let env = &servers["cc_conductor"]["env"];
    assert_eq!(env["CC_NO_APPROVAL_TOOL"], "1");
    assert_eq!(env["CC_SESSION_ID"], "g-mcp");
    assert!(env.get("CC_BROWSER").is_none());
    assert!(env.get("CC_BROKER_TOKEN").is_none());
    assert!(env.get("CC_SUBCHAT").is_none());
    crate::daemon::lifecycle::kill_and_wait_for_teardown(&rig.state, "g-mcp").await;
}

/// A Claude chat's clean turn end is never settled by the pump itself: only a chat with no
/// Stop hook is.
#[tokio::test]
async fn only_a_chat_with_no_stop_hook_is_settled_by_the_pump() {
    use crate::daemon::pump::no_stop_hook::settle;
    let (mut child, session) = {
        let state = test_state();
        crate::daemon::lifecycle::probe::live_session(&state, "claude-chat", ("opus", "high"), ("opus", "high"))
    };
    let ok = &turn_end_of(r#"{"type":"result","is_error":false}"#);
    assert_eq!(settle(&session, None, ok, true), None, "a Claude chat keeps what its Stop hook said");
    session.no_stop_hook.store(true, std::sync::atomic::Ordering::SeqCst);
    assert_eq!(settle(&session, None, ok, true).as_deref(), Some("done"));
    assert_eq!(settle(&session, Some("question".into()), ok, true).as_deref(), Some("question"), "a reported verdict wins");
    assert_eq!(settle(&session, None, &turn_end_of(r#"{"type":"result","is_error":true}"#), true), None, "a failed turn");
    assert_eq!(settle(&session, None, ok, false), None, "an interrupted or rejected turn");
    assert_eq!(settle(&session, None, &turn_end_of(r#"{"type":"result"}"#), true), None, "no is_error key is no proof of success");
    // The pump settles only what the decoder read as a turn end: an unreadable line is none.
    assert!(crate::chat_core::drivers::claude::decode::ClaudeDecoder::new_live().decode_line("not json").is_empty());
    let _ = child.start_kill();
}

/// The CCP end of one `result` line, as the pump hands it to `settle`.
fn turn_end_of(line: &str) -> crate::chat_core::ext::TurnEnd {
    use crate::chat_core::{drivers::claude::decode::ClaudeDecoder, event::CcpEvent};
    ClaudeDecoder::new_live()
        .decode_line(line)
        .into_iter()
        .find_map(|e| if let CcpEvent::TurnEnd(end) = e { Some(end) } else { None })
        .expect("a result line decodes to a turn end")
}

// ---- the client-code notice (round G3a) ---------------------------------------

const CLIENT_NOTICE: &str = super::harness_cards::CLIENT_WARNING_KIND;

/// Puts the Rig's folder in the settings as a project of payment group `group`.
fn project_in_group(rig: &Rig, group: Option<&str>) {
    let mut s = rig.state.settings.snapshot();
    let mut p: crate::types::ProjectConfig = serde_json::from_value(json!({
        "id": "p-g3a", "path": rig.cwd.0, "name": "acme", "created_at": "2026-12-23T00:00:00Z"
    }))
    .unwrap();
    p.payment_group = group.map(Into::into);
    s.projects.push(p);
    rig.state.settings.replace(s);
}

async fn notices(rig: &Rig) -> Vec<Value> {
    rig.state.list_prompts().await.into_iter().filter(|p| p["payload"]["card_kind"] == CLIENT_NOTICE).collect()
}

/// Decided 8: the first Google chat in a client project tells Joe once and still starts; a
/// second chat in the same project, spawned through the same path, says nothing more.
#[tokio::test]
async fn the_first_google_chat_in_a_client_project_raises_one_notice_and_still_starts() {
    let rig = Rig::new();
    rig.scenario(vec![], Some(end_turn()), None);
    project_in_group(&rig, Some("client"));

    let first = spawn_session(&rig.state, rig.params("g-client-1")).await.expect("the chat goes ahead");
    assert_eq!(first.account_id, "g-1");
    let listed = notices(&rig).await;
    assert_eq!(listed.len(), 1, "{listed:?}");
    assert_eq!(listed[0]["payload"]["display_session_id"], "g-client-1");
    let saved = crate::accounts::store::load(&crate::settings::paths::accounts_file().unwrap());
    assert_eq!(saved[0].harness.as_ref().unwrap().client_warned.len(), 1, "the acknowledged project is stored");

    let second = spawn_session(&rig.state, rig.params("g-client-2")).await.expect("a second chat starts too");
    assert_eq!(second.account_id, "g-1");
    assert_eq!(notices(&rig).await.len(), 1, "told once per project, not once per chat");
    crate::daemon::lifecycle::kill_and_wait_for_teardown(&rig.state, "g-client-1").await;
    crate::daemon::lifecycle::kill_and_wait_for_teardown(&rig.state, "g-client-2").await;
}

#[tokio::test]
async fn a_google_chat_in_a_personal_project_raises_no_notice() {
    let rig = Rig::new();
    rig.scenario(vec![], Some(end_turn()), None);
    project_in_group(&rig, None);
    spawn_session(&rig.state, rig.params("g-personal")).await.expect("the chat starts");
    assert!(notices(&rig).await.is_empty());
    let saved = crate::accounts::store::load(&crate::settings::paths::accounts_file().unwrap());
    assert!(saved[0].harness.as_ref().unwrap().client_warned.is_empty());
    crate::daemon::lifecycle::kill_and_wait_for_teardown(&rig.state, "g-personal").await;
}

/// A sub is spawned by the same function (`spawn_chat`, a scheduled fire and a held start all
/// end here), and its notice is drawn in its main chat's window.
#[tokio::test]
async fn a_google_sub_in_a_client_project_raises_its_notice_in_the_main_chats_window() {
    let rig = Rig::new();
    rig.scenario(vec![], Some(end_turn()), None);
    project_in_group(&rig, Some("client"));
    rig.state.registry.upsert_interactive("main-client", &rig.cwd.0, "acme", "2026-12-23T00:00:00Z");

    spawn_session_as(&rig.state, rig.params("sub-client"), Some("main-client")).await.expect("the sub starts");
    let listed = notices(&rig).await;
    assert_eq!(listed.len(), 1, "{listed:?}");
    assert_eq!(listed[0]["payload"]["display_session_id"], "main-client");
    crate::daemon::lifecycle::kill_and_wait_for_teardown(&rig.state, "sub-client").await;
}

// ---- the expired login (round G3a) --------------------------------------------

async fn login_cards(rig: &Rig) -> Vec<Value> {
    rig.state
        .list_prompts()
        .await
        .into_iter()
        .filter(|p| p["payload"]["card_kind"] == super::harness_cards::LOGIN_EXPIRED_KIND)
        .collect()
}

/// Waits for the pump's follow-up task (it runs beside the pump, not inside it).
async fn until<F: std::future::Future<Output = bool>>(what: &str, mut ready: impl FnMut() -> F) {
    for _ in 0..200 {
        if ready().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("never saw: {what}");
}

/// agy answering `-32000` through the real shim and pump: the account is flagged, one card
/// is raised, and the next turn that gets an answer, in any chat of the account, clears both.
#[tokio::test]
async fn an_expired_login_flags_the_account_raises_one_card_and_a_good_turn_clears_it() {
    let rig = Rig::new();
    let flag = || crate::accounts::store::load(&crate::settings::paths::accounts_file().unwrap())[0].harness.as_ref().unwrap().login_expired;

    rig.scenario(vec![], None, Some(json!({"code": -32000, "message": "not signed in"})));
    let failing = spawn_session(&rig.state, rig.params("g-exp-1")).await.unwrap();
    rig.turn(&failing, "hello").await;
    until("the sign-in card", || async { login_cards(&rig).await.len() == 1 }).await;
    assert!(flag(), "the flag is stored");
    assert_eq!(login_cards(&rig).await[0]["payload"]["display_session_id"], "g-exp-1");

    rig.scenario(vec![], Some(end_turn()), None);
    let working = spawn_session(&rig.state, rig.params("g-exp-2")).await.unwrap();
    rig.turn(&working, "hello again").await;
    until("the card to go", || async { login_cards(&rig).await.is_empty() }).await;
    until("the flag to clear", || async { !flag() }).await;
    crate::daemon::lifecycle::kill_and_wait_for_teardown(&rig.state, "g-exp-1").await;
    crate::daemon::lifecycle::kill_and_wait_for_teardown(&rig.state, "g-exp-2").await;
}

/// The shim posts `/hooks/stop` itself, so the pump's "done" is only the fallback for a turn
/// whose post never arrived, and one turn's Stop never excuses the next turn.
#[tokio::test]
async fn a_turn_the_stop_route_ruled_on_is_not_settled_by_the_pump() {
    use crate::daemon::pump::no_stop_hook::settle;
    use std::sync::atomic::Ordering::SeqCst;
    let (mut child, session) = {
        let state = test_state();
        crate::daemon::lifecycle::probe::live_session(&state, "g-stop", ("opus", "high"), ("opus", "high"))
    };
    session.no_stop_hook.store(true, SeqCst);
    let ok = &turn_end_of(r#"{"type":"result","is_error":false}"#);
    session.stop_seen.store(true, SeqCst);
    assert_eq!(settle(&session, None, ok, true), None, "the route ruled: the pump adds nothing");
    assert!(!session.stop_seen.load(SeqCst), "the mark is spent by the result line");
    assert_eq!(settle(&session, None, ok, true).as_deref(), Some("done"), "next turn, no Stop reached: the fallback");
    session.stop_seen.store(true, SeqCst);
    assert_eq!(settle(&session, Some("question".into()), ok, true).as_deref(), Some("question"));
    assert!(!session.stop_seen.load(SeqCst), "spent even when a verdict was already reported");
    let _ = child.start_kill();
}
