//! The in-process open against the scenario fake agent (the lib test binary re-run into
//! `fake_agent_child`, so no `agy`, Node or network), and the S1e1 guard run on this spawn.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use serde_json::{json, Value};
use tempfile::TempDir;
use tokio::process::Command;

use super::env::{AcpEnv, AgentLaunch};
use super::open::{open, refuse_all_permissions, OpenParams};
use crate::chat::billing_harness::{ALLOWED_ENV, NEVER_IN_CHILD};
use crate::harness::acp::wire::{PermissionOutcome, PermissionRequest};
use crate::harness::acp::{AcpErrorKind, Timeouts};
use crate::harness::entry::FAKE_SCENARIO_ENV;
use crate::harness::fake_agent;
use crate::harness::shim::session_map::{self, SessionRecord};
use crate::harness::shim::{AUTH_REQUIRED_TEXT, CUT_OFF_NOTE, FRESH_START_NOTE};

pub(crate) const ME: &str = "chat_core::drivers::acp::open_tests";
const DUMP_SCENARIO: &str = "dump-env";

/// Not a test of its own: the lib test binary spawned as the agent runs the fake here and exits,
/// or, for the env test, prints the names of the variables it was given.
#[test]
pub(crate) fn fake_agent_child() {
    // `--exact` is on the child's argv only. Another test sets the scenario variable in the
    // parent process (`spawn_harness_tests`), and a bare env check here would then exit the
    // whole test run from a thread.
    if !std::env::args().any(|a| a == "--exact") {
        return;
    }
    if let Ok(path) = std::env::var(FAKE_SCENARIO_ENV) {
        if path == DUMP_SCENARIO {
            let mut keys: Vec<String> = std::env::vars().map(|(k, _)| k).collect();
            keys.sort();
            println!("ENVKEYS:{}", keys.join(","));
            return;
        }
        println!();
        std::process::exit(fake_agent::run(&path));
    }
}

static SCENARIOS: AtomicU32 = AtomicU32::new(0);

pub(crate) struct Rig {
    pub(crate) cfg: TempDir,
    pub(crate) cwd: TempDir,
    pub(crate) scenarios: TempDir,
}

impl Rig {
    pub(crate) fn new() -> Rig {
        Rig { cfg: tempfile::tempdir().unwrap(), cwd: tempfile::tempdir().unwrap(), scenarios: tempfile::tempdir().unwrap() }
    }

    pub(crate) fn cwd_str(&self) -> String {
        self.cwd.path().to_string_lossy().to_string()
    }

    pub(crate) fn env(&self, steps: Vec<Value>) -> AcpEnv {
        let n = SCENARIOS.fetch_add(1, Ordering::Relaxed);
        let scenario = self.scenarios.path().join(format!("scenario-{n}.json"));
        std::fs::write(&scenario, json!({"steps": steps}).to_string()).unwrap();
        AcpEnv {
            config_dir: self.cfg.path().to_path_buf(),
            cwd: self.cwd.path().to_path_buf(),
            agent: Box::new(move || {
                let mut cmd = Command::new(std::env::current_exe().unwrap());
                cmd.args(["--exact", &format!("{ME}::fake_agent_child"), "--nocapture", "--test-threads=1"]).env(FAKE_SCENARIO_ENV, &scenario);
                cmd
            }),
            timeouts: Timeouts { setup: Duration::from_secs(10), cancel: Duration::from_secs(5) },
        }
    }

    pub(crate) fn params<'a>(&self, resume: bool, append: &'a str) -> OpenParams<'a> {
        OpenParams { session_id: "sess-1", resume, model: Some("m-b"), effort: Some("low"), append, mcp: &[] }
    }

    fn record(&self) -> Option<SessionRecord> {
        session_map::load(self.cfg.path(), "sess-1")
    }
}

fn mode_option(current: &str) -> Value {
    json!({"id": "mode", "name": "Mode", "category": "mode", "currentValue": current,
           "options": [{"value": "default", "name": "Default"}, {"value": "accept-edits", "name": "Accept edits"}]})
}

pub(crate) fn config_options() -> Value {
    json!([
        {"id": "model", "name": "Model", "category": "model", "currentValue": "m-a",
         "options": [{"value": "m-a", "name": "A"}, {"value": "m-b", "name": "B"}]},
        {"id": "thought_level", "name": "Thought", "category": "thought_level", "currentValue": "high",
         "options": [{"value": "low", "name": "Low"}, {"value": "high", "name": "High"}]},
        mode_option("accept-edits"),
    ])
}

pub(crate) fn init_steps() -> Vec<Value> {
    vec![json!({"expect": "initialize", "reply": {"protocolVersion": 1}})]
}

/// What every open does: set `default`, then read it back.
fn mode_steps(read_back: &str) -> Vec<Value> {
    vec![
        json!({"expect": "session/set_mode", "expect_params": {"sessionId": "agy-1", "modeId": "default"}, "reply": {}}),
        json!({"expect": "session/set_config_option", "expect_params": {"sessionId": "agy-1", "configId": "mode", "value": "default"},
               "reply": {"configOptions": [mode_option(read_back)]}}),
    ]
}

pub(crate) fn set_steps() -> Vec<Value> {
    let mut s = mode_steps("default");
    s.extend([
        json!({"expect": "session/set_config_option", "expect_params": {"configId": "model", "value": "m-b"}, "reply": {"configOptions": []}}),
        json!({"expect": "session/set_config_option", "expect_params": {"configId": "thought_level", "value": "low"}, "reply": {"configOptions": []}}),
    ]);
    s
}

fn new_steps(cwd: &str, append: &str) -> Vec<Value> {
    let mut s = init_steps();
    s.push(json!({"expect": "session/new",
        "expect_params": {"cwd": cwd, "mcpServers": [], "_meta": {"antigravity": {"systemPrompt": {"append": append}}}},
        "reply": {"sessionId": "agy-1", "configOptions": config_options()}}));
    s.extend(set_steps());
    s
}

fn resume_step(extra: Value, absent: Value) -> Value {
    json!({"expect": "session/resume", "expect_params": extra, "expect_absent": absent, "reply": {"configOptions": config_options()}})
}

// ---- a new session -----------------------------------------------------------------

#[tokio::test]
async fn a_new_session_is_made_with_the_append_pinned_to_default_and_recorded() {
    let rig = Rig::new();
    let env = rig.env(new_steps(&rig.cwd_str(), "RULES"));
    let opened = open(&env, rig.params(false, "RULES"), refuse_all_permissions()).await.map_err(|e| e.text).unwrap();
    assert_eq!(opened.agy_session_id, "agy-1");
    assert_eq!(opened.note, None);
    assert!(opened.config_notes.is_empty(), "{:?}", opened.config_notes);
    // The scenario ran to its last step: the mode was set and read back, then model and effort.
    let rec = rig.record().expect("the session map is written before the open returns");
    assert_eq!(rec, SessionRecord { agy_session_id: "agy-1".into(), prompt_hash: session_map::fingerprint("RULES"), turn_open: false });
}

#[tokio::test]
async fn a_chat_that_is_not_a_resume_ignores_an_old_map_and_starts_fresh_without_a_note() {
    let rig = Rig::new();
    session_map::save(rig.cfg.path(), "sess-1", &SessionRecord { agy_session_id: "stale".into(), ..Default::default() }).unwrap();
    let env = rig.env(new_steps(&rig.cwd_str(), "RULES"));
    let opened = open(&env, rig.params(false, "RULES"), refuse_all_permissions()).await.map_err(|e| e.text).unwrap();
    assert_eq!(opened.agy_session_id, "agy-1");
    assert_eq!(opened.note, None);
    assert_eq!(rig.record().unwrap().agy_session_id, "agy-1");
}

#[tokio::test]
async fn mark_turn_writes_the_open_flag_to_the_map() {
    let rig = Rig::new();
    let env = rig.env(new_steps(&rig.cwd_str(), "R"));
    let mut opened = open(&env, rig.params(false, "R"), refuse_all_permissions()).await.map_err(|e| e.text).unwrap();
    opened.mark_turn(true);
    assert!(rig.record().unwrap().turn_open);
    opened.mark_turn(false);
    assert!(!rig.record().unwrap().turn_open);
}

// ---- resume and load ---------------------------------------------------------------

/// S1-0 check 3: a resume append adds for that process only, so an unchanged prompt is not sent
/// again and a changed one is.
#[tokio::test]
async fn a_resume_sends_the_system_prompt_only_when_it_changed() {
    let rig = Rig::new();
    let first = rig.env(new_steps(&rig.cwd_str(), "RULES"));
    open(&first, rig.params(false, "RULES"), refuse_all_permissions()).await.map_err(|e| e.text).unwrap();

    let mut steps = init_steps();
    steps.push(resume_step(json!({"sessionId": "agy-1", "cwd": rig.cwd_str()}), json!(["_meta"])));
    steps.extend(set_steps());
    let opened = open(&rig.env(steps), rig.params(true, "RULES"), refuse_all_permissions()).await.map_err(|e| e.text).unwrap();
    assert_eq!((opened.agy_session_id.as_str(), opened.note), ("agy-1", None));

    let changed = json!({"sessionId": "agy-1", "_meta": {"antigravity": {"systemPrompt": {"append": "NEW RULES"}}}});
    let mut steps = init_steps();
    steps.push(resume_step(changed, json!([])));
    steps.extend(set_steps());
    open(&rig.env(steps), rig.params(true, "NEW RULES"), refuse_all_permissions()).await.map_err(|e| e.text).unwrap();
    // The stored hash stays the `session/new` one, so the changed prompt is sent on every later resume.
    assert_eq!(rig.record().unwrap().prompt_hash, session_map::fingerprint("RULES"));
}

#[tokio::test]
async fn a_resume_after_a_kill_mid_turn_carries_the_cut_off_note() {
    let rig = Rig::new();
    session_map::save(rig.cfg.path(), "sess-1", &SessionRecord { agy_session_id: "agy-1".into(), prompt_hash: session_map::fingerprint("R"), turn_open: true }).unwrap();
    let mut steps = init_steps();
    steps.push(resume_step(json!({"sessionId": "agy-1"}), json!(["_meta"])));
    steps.extend(set_steps());
    let opened = open(&rig.env(steps), rig.params(true, "R"), refuse_all_permissions()).await.map_err(|e| e.text).unwrap();
    assert_eq!(opened.note, Some(CUT_OFF_NOTE));
    assert!(opened.record.turn_open, "the flag stays until a turn ends cleanly");
}

#[tokio::test]
async fn a_resume_with_no_map_starts_a_fresh_conversation_and_says_so() {
    let rig = Rig::new();
    let env = rig.env(new_steps(&rig.cwd_str(), "R"));
    let opened = open(&env, rig.params(true, "R"), refuse_all_permissions()).await.map_err(|e| e.text).unwrap();
    assert_eq!(opened.note, Some(FRESH_START_NOTE));
}

/// `session/load` replays the whole history as updates; the chat's own record already holds it.
#[tokio::test]
async fn a_load_fallback_drops_everything_the_replay_announced() {
    let rig = Rig::new();
    session_map::save(rig.cfg.path(), "sess-1", &SessionRecord { agy_session_id: "agy-1".into(), prompt_hash: session_map::fingerprint("R"), turn_open: false }).unwrap();
    let replay = json!({"op": "update", "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "OLD REPLAYED ANSWER"}}});
    let commands = json!({"op": "update", "update": {"sessionUpdate": "available_commands_update", "availableCommands": [{"name": "goal"}]}});
    let mut steps = init_steps();
    steps.push(json!({"expect": "session/resume", "error": {"code": -32603, "message": "resume is not supported here"}}));
    steps.push(json!({"expect": "session/load", "expect_params": {"sessionId": "agy-1"}, "ops": [replay, commands], "reply": {"configOptions": config_options()}}));
    steps.extend(set_steps());
    let mut opened = open(&rig.env(steps), rig.params(true, "R"), refuse_all_permissions()).await.map_err(|e| e.text).unwrap();
    assert_eq!(opened.agy_session_id, "agy-1");
    // `open` drains the stream before returning, so an empty stream alone proves nothing. The
    // command list is the one announcement that survives that drain, so a replay that was not
    // dropped at the load would show up here.
    assert!(opened.updates.try_recv().is_err(), "the replay reached the update stream");
    assert_eq!(opened.commands, None, "the load's replayed command list was kept");
}

#[tokio::test]
async fn a_resume_and_a_load_that_both_fail_start_a_fresh_conversation() {
    let rig = Rig::new();
    session_map::save(rig.cfg.path(), "sess-1", &SessionRecord { agy_session_id: "gone".into(), ..Default::default() }).unwrap();
    let mut steps = init_steps();
    steps.push(json!({"expect": "session/resume", "error": {"code": -32603, "message": "no such conversation"}}));
    steps.push(json!({"expect": "session/load", "error": {"code": -32603, "message": "no such conversation"}}));
    steps.push(json!({"expect": "session/new", "reply": {"sessionId": "agy-1", "configOptions": config_options()}}));
    steps.extend(set_steps());
    let opened = open(&rig.env(steps), rig.params(true, "R"), refuse_all_permissions()).await.map_err(|e| e.text).unwrap();
    assert_eq!((opened.agy_session_id.as_str(), opened.note), ("agy-1", Some(FRESH_START_NOTE)));
    assert_eq!(rig.record().unwrap().agy_session_id, "agy-1");
}

// ---- the mode pin ------------------------------------------------------------------

#[tokio::test]
async fn a_mode_that_reads_back_as_anything_but_default_refuses_the_chat_before_the_map_is_saved() {
    let rig = Rig::new();
    let mut steps = init_steps();
    steps.push(json!({"expect": "session/new", "reply": {"sessionId": "agy-1", "configOptions": config_options()}}));
    steps.extend(mode_steps("accept-edits"));
    let err = match open(&rig.env(steps), rig.params(false, "R"), refuse_all_permissions()).await {
        Ok(_) => panic!("a chat in accept-edits mode was opened"),
        Err(e) => e,
    };
    assert!(err.text.contains("ask-before-acting mode") && err.text.contains("accept-edits"), "{}", err.text);
    assert_eq!(rig.record(), None, "a refused chat leaves no record");
}

#[tokio::test]
async fn a_mode_that_cannot_be_read_back_refuses_the_chat() {
    let rig = Rig::new();
    let mut steps = init_steps();
    steps.push(json!({"expect": "session/new", "reply": {"sessionId": "agy-1", "configOptions": []}}));
    steps.push(json!({"expect": "session/set_mode", "reply": {}}));
    steps.push(json!({"expect": "session/set_config_option", "reply": {"configOptions": []}}));
    let err = match open(&rig.env(steps), rig.params(false, "R"), refuse_all_permissions()).await {
        Ok(_) => panic!("opened without a mode read-back"),
        Err(e) => e,
    };
    assert!(err.text.contains("could not be read back"), "{}", err.text);
    assert_eq!(rig.record(), None);
}

// ---- model and effort --------------------------------------------------------------

#[tokio::test]
async fn a_model_the_account_does_not_offer_is_a_note_and_agys_default_stays() {
    let rig = Rig::new();
    let mut steps = init_steps();
    steps.push(json!({"expect": "session/new", "reply": {"sessionId": "agy-1", "configOptions": config_options()}}));
    steps.extend(mode_steps("default"));
    steps.push(json!({"expect": "session/set_config_option", "expect_params": {"configId": "thought_level", "value": "low"}, "reply": {"configOptions": []}}));
    let params = OpenParams { model: Some("m-zzz"), ..rig.params(false, "R") };
    let opened = open(&rig.env(steps), params, refuse_all_permissions()).await.map_err(|e| e.text).unwrap();
    assert_eq!(opened.config_notes.len(), 1, "{:?}", opened.config_notes);
    assert_eq!(opened.config_notes[0].subtype, "model_unavailable");
    assert!(opened.config_notes[0].text.contains("model m-zzz is not offered"), "{:?}", opened.config_notes);
}

/// Proves the model and the effort are each sent: a call agy refuses is a note, so a call the
/// driver forgot to make would show as no note at all.
#[tokio::test]
async fn a_model_and_an_effort_agy_refuses_to_set_are_notes() {
    let rig = Rig::new();
    let mut steps = init_steps();
    steps.push(json!({"expect": "session/new", "reply": {"sessionId": "agy-1", "configOptions": config_options()}}));
    steps.extend(mode_steps("default"));
    steps.push(json!({"expect": "session/set_config_option", "expect_params": {"configId": "model", "value": "m-b"}, "error": {"code": -32603, "message": "no"}}));
    steps.push(json!({"expect": "session/set_config_option", "expect_params": {"configId": "thought_level", "value": "low"}, "error": {"code": -32603, "message": "no"}}));
    let opened = open(&rig.env(steps), rig.params(false, "R"), refuse_all_permissions()).await.map_err(|e| e.text).unwrap();
    let texts: Vec<&str> = opened.config_notes.iter().map(|n| n.text.as_str()).collect();
    assert_eq!(texts, ["could not set model to m-b: no", "could not set thought_level to low: no"]);
}

#[tokio::test]
async fn default_and_an_empty_value_are_never_sent_to_agy() {
    let rig = Rig::new();
    let mut steps = init_steps();
    steps.push(json!({"expect": "session/new", "reply": {"sessionId": "agy-1", "configOptions": config_options()}}));
    // Only the two mode calls: a third request would hit no step and fail the open.
    steps.extend(mode_steps("default"));
    let params = OpenParams { model: Some("default"), effort: Some(""), ..rig.params(false, "R") };
    let opened = open(&rig.env(steps), params, refuse_all_permissions()).await.map_err(|e| e.text).unwrap();
    assert!(opened.config_notes.is_empty());
}

#[tokio::test]
async fn a_value_the_session_already_holds_is_not_set_again() {
    let rig = Rig::new();
    let mut steps = init_steps();
    steps.push(json!({"expect": "session/new", "reply": {"sessionId": "agy-1", "configOptions": config_options()}}));
    steps.extend(mode_steps("default"));
    let params = OpenParams { model: Some("m-a"), effort: Some("high"), ..rig.params(false, "R") };
    let opened = open(&rig.env(steps), params, refuse_all_permissions()).await.map_err(|e| e.text).unwrap();
    assert!(opened.config_notes.is_empty());
}

// ---- errors --------------------------------------------------------------------------

#[tokio::test]
async fn not_signed_in_is_the_plain_sign_in_text_with_its_kind() {
    let rig = Rig::new();
    let mut steps = init_steps();
    steps.push(json!({"expect": "session/new", "error": {"code": -32000, "message": "Authentication required"}}));
    let err = match open(&rig.env(steps), rig.params(false, "R"), refuse_all_permissions()).await {
        Ok(_) => panic!("opened while signed out"),
        Err(e) => e,
    };
    assert_eq!(err.text, AUTH_REQUIRED_TEXT);
    assert_eq!(err.kind, Some(AcpErrorKind::AuthRequired));
    assert_eq!(rig.record(), None);
}

#[tokio::test]
async fn a_missing_agent_is_a_could_not_start_text() {
    let rig = Rig::new();
    let mut env = rig.env(Vec::new());
    env.agent = Box::new(|| Command::new("cc-no-such-agy-binary-for-the-open-test"));
    let err = match open(&env, rig.params(false, "R"), refuse_all_permissions()).await {
        Ok(_) => panic!("opened without an agent"),
        Err(e) => e,
    };
    assert!(err.text.contains("Could not start Antigravity"), "{}", err.text);
}

#[tokio::test]
async fn an_agent_that_dies_at_once_ends_the_open_with_its_last_words() {
    let rig = Rig::new();
    let steps = vec![json!({"expect": "initialize", "ops": [{"op": "die", "code": 3}]})];
    let err = match open(&rig.env(steps), rig.params(false, "R"), refuse_all_permissions()).await {
        Ok(_) => panic!("opened a dead agent"),
        Err(e) => e,
    };
    assert_eq!(err.kind, Some(AcpErrorKind::Died));
}

// ---- no permission is ever approved here -------------------------------------------

#[tokio::test]
async fn every_permission_request_is_answered_cancelled() {
    let handler = refuse_all_permissions();
    let params = json!({"sessionId": "s", "toolCall": {"toolCallId": "c1", "title": "rm -rf", "kind": "execute"},
        "options": [{"optionId": "allow", "name": "Allow", "kind": "allow_once"}, {"optionId": "deny", "name": "Deny", "kind": "reject_once"}]});
    let outcome = handler(PermissionRequest::from_params(json!("1"), &params)).await;
    assert_eq!(outcome, PermissionOutcome::Cancelled);
}

// ---- S1e1's guard, on this spawn -----------------------------------------------------

fn pairs(v: &[(&str, &str)]) -> Vec<(String, String)> {
    v.iter().map(|(k, x)| (k.to_string(), x.to_string())).collect()
}

fn guarded(home: &Path, cwd: &Path, ambient: Vec<(String, String)>) -> Result<AcpEnv, String> {
    let launch = AgentLaunch { bin: "agy".into(), args: vec!["acp".into()] };
    AcpEnv::guarded(PathBuf::from("cfg"), cwd.to_path_buf(), home.to_path_buf(), launch, ambient, &[])
}

fn refusal(r: Result<AcpEnv, String>) -> String {
    match r {
        Ok(_) => panic!("the guard let the spawn through"),
        Err(text) => text,
    }
}

#[test]
fn an_agy_settings_file_that_routes_to_a_metered_provider_refuses_before_any_command_exists() {
    let home = tempfile::tempdir().unwrap();
    let cwd = tempfile::tempdir().unwrap();
    let dir = home.path().join(".gemini").join("antigravity-cli");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("settings.json"), r#"{"modelProvider":"vertex"}"#).unwrap();
    let text = refusal(guarded(home.path(), cwd.path(), Vec::new()));
    assert!(text.contains("modelProvider"), "{text}");
    assert!(!text.contains("vertex"), "the refusal names the key, never the value: {text}");
}

#[test]
fn a_dotenv_that_sets_a_google_key_refuses_and_names_the_variable_not_its_value() {
    let home = tempfile::tempdir().unwrap();
    let cwd = tempfile::tempdir().unwrap();
    std::fs::write(cwd.path().join(".env"), "GEMINI_API_KEY=sk-secret\n").unwrap();
    let text = refusal(guarded(home.path(), cwd.path(), Vec::new()));
    assert!(text.contains("GEMINI_API_KEY") && !text.contains("sk-secret"), "{text}");
}

#[test]
fn a_clean_home_and_folder_let_the_spawn_through() {
    let home = tempfile::tempdir().unwrap();
    let cwd = tempfile::tempdir().unwrap();
    assert!(guarded(home.path(), cwd.path(), pairs(&[("PATH", "/bin")])).is_ok());
}

/// The real command: run this test binary as the agent with every metered credential in the
/// parent's env and read back what the child sees. `CC_FAKE_ACP_SCENARIO` (allowlisted, no
/// credential) is the switch that makes the child print its env.
#[test]
fn the_agent_the_guard_builds_starts_from_an_empty_env() {
    let home = tempfile::tempdir().unwrap();
    let cwd = tempfile::tempdir().unwrap();
    let mut ambient: Vec<(String, String)> = NEVER_IN_CHILD.iter().map(|k| (k.to_string(), "sk-leak".to_string())).collect();
    for k in ["PATH", "SYSTEMROOT"] {
        if let Ok(v) = std::env::var(k) {
            ambient.push((k.to_string(), v));
        }
    }
    let launch = AgentLaunch {
        bin: std::env::current_exe().unwrap().into_os_string(),
        args: vec![format!("{ME}::fake_agent_child"), "--exact".into(), "--nocapture".into()],
    };
    let env = AcpEnv::guarded(PathBuf::from("cfg"), cwd.path().to_path_buf(), home.path().to_path_buf(), launch, ambient, &[(FAKE_SCENARIO_ENV, DUMP_SCENARIO)])
        .unwrap();
    let mut agent = (env.agent)();
    // The guard scanned this folder's `.env`, so the child must run in it.
    assert_eq!(agent.as_std().get_current_dir(), Some(cwd.path()));
    let out = String::from_utf8_lossy(&agent.as_std_mut().output().expect("the agent command runs").stdout).to_string();
    let keys = out.lines().find_map(|l| l.split_once("ENVKEYS:").map(|(_, rest)| rest.to_string())).unwrap_or_else(|| panic!("child printed no env: {out}"));
    let keys: Vec<&str> = keys.split(',').collect();
    for k in NEVER_IN_CHILD {
        assert!(!keys.iter().any(|have| have.eq_ignore_ascii_case(k)), "{k} reached the agent: {keys:?}");
    }
    assert!(keys.contains(&"AGY_CLI_DISABLE_AUTO_UPDATE"), "{keys:?}");
    assert!(
        keys.iter().all(|k| ALLOWED_ENV.iter().any(|a| a.eq_ignore_ascii_case(k)) || k.starts_with("__CF")),
        "something outside the allowlist reached the agent: {keys:?}"
    );
    assert!(std::env::vars().any(|(k, _)| !ALLOWED_ENV.iter().any(|a| a.eq_ignore_ascii_case(&k))), "the test process has no non-allowlisted variable, so this proves nothing");
}

/// The adapter's ban on a metered auth method or endpoint covers the driver too: this folder is
/// outside `harness/`, so `harness::shim::guard_tests` does not scan it.
#[test]
fn no_production_file_of_the_driver_names_a_metered_auth_method_or_endpoint() {
    let banned = ["authenticate", "gemini-api-key", "agent-platform", "cloud_code_endpoint", "apiKey", "api_key", "vertex"];
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join("chat_core").join("drivers").join("acp");
    let mut scanned = 0;
    for entry in std::fs::read_dir(&dir).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap().to_string_lossy().to_string();
        if !path.extension().is_some_and(|e| e == "rs") || name == "tests.rs" || name.ends_with("_tests.rs") {
            continue;
        }
        scanned += 1;
        for (n, line) in std::fs::read_to_string(&path).unwrap().lines().enumerate() {
            if line.trim_start().starts_with("//") {
                continue;
            }
            for word in banned {
                assert!(!line.to_ascii_lowercase().contains(&word.to_ascii_lowercase()), "{}:{} names {word}: {line}", path.display(), n + 1);
            }
        }
    }
    assert!(scanned >= 3, "the scan found no sources: {scanned}");
}
