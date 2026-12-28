//! A core Google chat through `spawn_session`: `AcpChat` runs in this process against the
//! scenario fake agent, so no `agy`, Node or network is needed. The checks every harness chat
//! shares are in `spawn_harness_tests`; these cover what the chat having no child changes: the
//! session's transport, the pump over the in-process events, the journal as the transcript, the
//! senders, interrupt, close and kill, and a chat made on the retired shim resuming here.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use super::spawn_core::test_env::TEST_ENV;
use super::spawn_harness::transcript_path;
use super::spawn_harness_tests::{end_turn, handshake_steps, tool_ops, Rig};
use super::*;
use crate::chat_core::event::CcpEvent;
use crate::chat_core::journal_fmt::{decode, journal_path};
use crate::daemon::session::Session;
use crate::harness::shim::session_map::{self, SessionRecord};
use crate::types::chat::ChatEvent;

/// The shared rig (its account runs the core, its agent is the fake one), with prompt steps of
/// the test's own choosing.
struct CoreRig {
    rig: Rig,
}

impl CoreRig {
    fn new() -> CoreRig {
        CoreRig { rig: Rig::new() }
    }

    /// The fake agent plays `prompts` after the handshake, one step per `session/prompt`.
    fn scenario(&self, prompts: Vec<Value>) {
        let mut steps = handshake_steps();
        steps.extend(prompts);
        self.rig.steps(steps);
    }

    fn journal(&self, id: &str) -> std::path::PathBuf {
        journal_path(&crate::settings::paths::data_dir().unwrap(), id).unwrap()
    }
}

/// What the journal on disk holds, decoded.
fn journal_events(path: &Path) -> Vec<CcpEvent> {
    std::fs::read_to_string(path).unwrap_or_default().lines().filter_map(decode).map(|l| l.event).collect()
}

/// One turn the fake agent answers: the tool card scenario, ended cleanly.
fn turn_step() -> Value {
    json!({"expect": "session/prompt", "ops": tool_ops(), "reply": end_turn()})
}

/// The follow-up prompt the in-process Stop check may add when the chat reported nothing: it is
/// answered with a plain end, and unused when the check does not block.
fn follow_up_step() -> Value {
    json!({"expect": "session/prompt", "ops": [], "reply": end_turn()})
}

async fn until_gone(core: &CoreRig, id: &str) {
    for _ in 0..200 {
        if !core.rig.state.sessions.contains_key(id) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("{id} never left the session map");
}

/// The brief's first line: a core account no longer stops at a refusal, starts without a child,
/// and the session says so.
#[tokio::test]
async fn an_account_on_the_core_driver_starts_a_chat_without_a_child() {
    let core = CoreRig::new();
    core.scenario(vec![]);
    let session = spawn_session(&core.rig.state, core.rig.params("core-start")).await.expect("the core chat starts");
    assert_eq!(session.account_id, "g-1");
    assert_eq!(session.pid, None, "no child process");
    assert!(session.stdin().is_none(), "no stdin to write to");
    assert!(session.no_stop_hook.load(std::sync::atomic::Ordering::SeqCst));

    let row = core.rig.state.registry.get("core-start").expect("a registry row");
    assert_eq!(row.pid, 0, "pid 0 is skipped by every pid consumer");
    assert_eq!(row.transcript_path.as_deref(), Some(core.journal("core-start").as_path()), "the journal is the transcript");
    crate::daemon::lifecycle::kill_and_wait_for_teardown(&core.rig.state, "core-start").await;
}

/// A turn streams over the in-process events the way the shim's does, the chat settles, and the
/// journal holds the turn end that the history, context and facts readers use.
#[tokio::test]
async fn a_core_chat_streams_a_tool_card_ends_its_turn_and_writes_the_journal() {
    let core = CoreRig::new();
    core.scenario(vec![turn_step(), follow_up_step()]);
    let session = spawn_session(&core.rig.state, core.rig.params("core-turn")).await.expect("the core chat starts");

    let events = core.rig.turn(&session, "hello").await;
    assert!(events.iter().any(|e| matches!(e, ChatEvent::UserMessage { .. })), "the user echo: {events:?}");
    let deltas: String = events
        .iter()
        .filter_map(|e| if let ChatEvent::AssistantDelta { text, .. } = e { Some(text.as_str()) } else { None })
        .collect();
    assert_eq!(deltas, "Hello");
    assert!(events.iter().any(|e| matches!(e, ChatEvent::ToolUse { .. })), "a tool card: {events:?}");
    assert!(events.iter().any(|e| matches!(e, ChatEvent::ToolResult { .. })), "its result: {events:?}");

    core.rig.idle("core-turn").await;
    assert!(core.rig.state.sessions.contains_key("core-turn"), "the chat outlives its turn");
    let journal = journal_events(&core.journal("core-turn"));
    assert!(journal.iter().any(|e| matches!(e, CcpEvent::TurnEnd(_))), "the turn end is journaled: {journal:?}");
    assert!(journal.iter().any(|e| matches!(e, CcpEvent::UserMessage { .. })), "so is the user's message");
    crate::daemon::lifecycle::kill_and_wait_for_teardown(&core.rig.state, "core-turn").await;
}

/// The chat is named from the first prompt, read from the journal (a transcript path would never
/// exist for a core chat).
#[tokio::test]
async fn a_core_chat_is_named_from_the_first_prompt_in_its_journal() {
    let core = CoreRig::new();
    core.scenario(vec![turn_step(), follow_up_step()]);
    let session = spawn_session(&core.rig.state, core.rig.params("core-name")).await.unwrap();
    core.rig.turn(&session, "Plan the migration of the billing tables").await;
    for _ in 0..100 {
        if core.rig.state.registry.get("core-name").is_some_and(|i| i.name.as_deref().is_some_and(|n| n.contains("migration"))) {
            crate::daemon::lifecycle::kill_and_wait_for_teardown(&core.rig.state, "core-name").await;
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("the chat was never named: {:?}", core.rig.state.registry.get("core-name").map(|i| i.name));
}

/// A chat spawned with a `name` (set on the row right after the spawn) keeps it: the first prompt
/// only names a chat that has no name.
#[tokio::test]
async fn a_core_chat_given_a_name_keeps_it_when_the_first_prompt_lands() {
    let core = CoreRig::new();
    core.scenario(vec![turn_step(), follow_up_step()]);
    let session = spawn_session(&core.rig.state, core.rig.params("core-given")).await.unwrap();
    core.rig.state.registry.set_name("core-given", "Chip bar and attachments".to_string());
    core.rig.turn(&session, "Plan the migration of the billing tables").await;
    // The namer polls once a second; give it more than one pass to (wrongly) overwrite.
    tokio::time::sleep(Duration::from_millis(2500)).await;
    let name = core.rig.state.registry.get("core-given").and_then(|i| i.name);
    crate::daemon::lifecycle::kill_and_wait_for_teardown(&core.rig.state, "core-given").await;
    assert_eq!(name.as_deref(), Some("Chip bar and attachments"));
}

/// `cancel_turn` reaches the in-process driver: the turn is stopped, the chat stays, and the next
/// message runs.
#[tokio::test]
async fn an_interrupt_stops_a_core_turn_and_keeps_the_chat() {
    let core = CoreRig::new();
    let working = json!({"expect": "session/prompt",
        "ops": [{"op": "update", "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "working"}}},
                {"op": "wait_for", "method": "session/cancel"}],
        "reply": {"stopReason": "cancelled"}});
    core.scenario(vec![working, turn_step(), follow_up_step()]);
    let session = spawn_session(&core.rig.state, core.rig.params("core-int")).await.unwrap();
    let mut rx = session.events.subscribe();
    send_message(&session, "go", false).await.unwrap();
    loop {
        let ev = tokio::time::timeout(Duration::from_secs(40), rx.recv()).await.expect("no stream event").unwrap();
        if matches!(ev, ChatEvent::AssistantDelta { .. }) {
            break;
        }
    }
    assert!(core.rig.state.registry.get("core-int").unwrap().busy);
    cancel_turn(&core.rig.state.sessions, "core-int").await.expect("the interrupt is written");
    core.rig.idle("core-int").await;
    assert!(core.rig.state.sessions.contains_key("core-int"), "an interrupt keeps the chat");

    let events = core.rig.turn(&session, "again").await;
    assert!(events.iter().any(|e| matches!(e, ChatEvent::ToolUse { .. })), "the next turn runs: {events:?}");
    crate::daemon::lifecycle::kill_and_wait_for_teardown(&core.rig.state, "core-int").await;
}

/// Closing a chat ends it and the pump takes it out of the map; an unknown id is still an error.
#[tokio::test]
async fn ending_a_core_chat_closes_it_and_clears_the_map() {
    let core = CoreRig::new();
    core.scenario(vec![]);
    core_spawn(&core, "core-end").await;
    end_session(&core.rig.state.sessions, "core-end").await.unwrap();
    until_gone(&core, "core-end").await;
    assert!(matches!(end_session(&core.rig.state.sessions, "core-end").await, Err(LifecycleError::NotFound(_))));
}

/// The hard kill (restart, freeze, a close that did not take) drops the in-process chat too.
#[tokio::test]
async fn a_kill_removes_a_core_chat_and_its_session() {
    let core = CoreRig::new();
    core.scenario(vec![]);
    core_spawn(&core, "core-kill").await;
    crate::daemon::lifecycle::kill_and_wait_for_teardown(&core.rig.state, "core-kill").await;
    assert!(!core.rig.state.sessions.contains_key("core-kill"), "the pump's exit took the session out");
}

/// The hard kill mid-turn (a freeze or restart while the agent works) ends the chat too, with the
/// registry's busy flag cleared by the exit path, never left on.
#[tokio::test]
async fn a_kill_in_the_middle_of_a_turn_ends_the_chat_and_clears_busy() {
    let core = CoreRig::new();
    let working = json!({"expect": "session/prompt",
        "ops": [{"op": "update", "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "working"}}},
                {"op": "wait_for", "method": "session/cancel"}],
        "reply": {"stopReason": "cancelled"}});
    core.scenario(vec![working]);
    let session = core_spawn(&core, "core-kill-mid").await;
    let mut rx = session.events.subscribe();
    send_message(&session, "go", false).await.unwrap();
    loop {
        let ev = tokio::time::timeout(Duration::from_secs(40), rx.recv()).await.expect("no stream event").unwrap();
        if matches!(ev, ChatEvent::AssistantDelta { .. }) {
            break;
        }
    }
    crate::daemon::lifecycle::kill_and_wait_for_teardown(&core.rig.state, "core-kill-mid").await;
    assert!(!core.rig.state.sessions.contains_key("core-kill-mid"));
    assert!(core.rig.state.registry.get("core-kill-mid").is_none_or(|i| !i.busy), "busy is not left on");
}

/// Two spawns of one id: the second is refused and the first chat stays the live one.
#[tokio::test]
async fn a_second_spawn_of_a_live_core_chat_id_is_refused() {
    let core = CoreRig::new();
    core.scenario(vec![]);
    let first = core_spawn(&core, "core-dup").await;
    match spawn_session(&core.rig.state, core.rig.params("core-dup")).await {
        Err(_) => {}
        Ok(second) => assert!(Arc::ptr_eq(&first, &second), "a second chat replaced the live one"),
    }
    assert!(Arc::ptr_eq(&first, &core.rig.state.sessions.get("core-dup").unwrap()));
    crate::daemon::lifecycle::kill_and_wait_for_teardown(&core.rig.state, "core-dup").await;
}

/// The transcript the shim stored for a chat (`tests/fixtures/chat_core/shim-transcript.jsonl`,
/// two turns with tool calls) at `path`, and agy's conversation id in the session map, as a chat
/// made on the shim left them. Returns the transcript's bytes.
fn shim_chat_on_disk(core: &CoreRig, id: &str, path: &Path) -> Vec<u8> {
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/chat_core/shim-transcript.jsonl");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::copy(fixture, path).unwrap();
    let record = SessionRecord { agy_session_id: "agy-1".into(), prompt_hash: session_map::fingerprint("the shim's prompt"), turn_open: false };
    session_map::save(core.rig.config.path(), id, &record).unwrap();
    std::fs::read(path).unwrap()
}

/// The handshake of a resume: agy is asked for the conversation the session map names (a fresh
/// `session/new` would not match the scenario), then the mode, model and effort as for a new chat.
fn resume_handshake() -> Vec<Value> {
    let mut steps = handshake_steps();
    let reply = steps[1]["reply"]["configOptions"].clone();
    steps[1] = json!({"expect": "session/resume", "expect_params": {"sessionId": "agy-1"}, "reply": {"configOptions": reply}});
    steps
}

fn resume_params(core: &CoreRig, id: &str) -> StartSessionParams {
    let mut params = core.rig.params(id);
    params.new_session_id = None;
    params.resume_id = Some(id.into());
    params
}

/// Every message and tool text of the chat's history page, oldest first.
fn history_text(path: &Path) -> String {
    let page = crate::chat::history_page::read_page(path, None, 1000).unwrap();
    serde_json::to_string(&page.events).unwrap()
}

/// pc-2039: a chat made on the retired shim (its history only in the shim's Claude-format
/// transcript, its agy conversation in the session map) resumes on the core. Its history page
/// shows the old turns and then the new one, agy resumes the same conversation, the row reads the
/// journal, and the old transcript is left byte for byte.
#[tokio::test]
async fn a_chat_made_on_the_shim_resumes_on_the_core_with_its_whole_history() {
    let core = CoreRig::new();
    let id = "old-shim";
    let transcript = transcript_path(core.rig.config.path(), &core.rig.cwd.0, id);
    let before = shim_chat_on_disk(&core, id, &transcript);
    let mut steps = resume_handshake();
    steps.extend([turn_step(), follow_up_step()]);
    core.rig.steps(steps);

    let session = spawn_session(&core.rig.state, resume_params(&core, id)).await.expect("the shim chat resumes");
    assert_eq!(session.pid, None, "on the core: no child process");
    let events = core.rig.turn(&session, "hello again").await;
    assert!(events.iter().any(|e| matches!(e, ChatEvent::ToolUse { .. })), "the new turn ran: {events:?}");
    core.rig.idle(id).await;
    crate::daemon::lifecycle::kill_and_wait_for_teardown(&core.rig.state, id).await;

    let journal = core.journal(id);
    let row = core.rig.state.registry.get(id).expect("a registry row");
    assert_eq!(row.transcript_path.as_deref(), Some(journal.as_path()), "the row reads the journal");
    let text = history_text(&journal);
    let at = |want: &str| text.find(want).unwrap_or_else(|| panic!("{want:?} missing from the history: {text}"));
    for old in ["Read the readme", "The title is Shim Project.", "Now run the tests", "1 test failed"] {
        assert!(at(old) < at("hello again"), "{old:?} is shown before the new turn");
    }
    assert!(at("One test failed.") < at("hello again"));
    assert!(text.contains("echo hi"), "the new turn's tool call: {text}");
    assert_eq!(std::fs::read(&transcript).unwrap(), before, "the shim transcript is left as it was");
}

/// The transcript the chat's own row names is the one copied, so a chat whose shim transcript sits
/// under another account's folder keeps its history too.
#[tokio::test]
async fn the_shim_transcript_the_row_names_is_the_one_copied() {
    let core = CoreRig::new();
    let id = "old-shim-row";
    let elsewhere = tempfile::tempdir().unwrap();
    let transcript = transcript_path(elsewhere.path(), &core.rig.cwd.0, id);
    shim_chat_on_disk(&core, id, &transcript);
    super::spawn_harness::register_without_session_start(&core.rig.state, id, &core.rig.cwd.0, 0, &transcript);
    let mut steps = resume_handshake();
    steps.push(follow_up_step());
    core.rig.steps(steps);

    spawn_session(&core.rig.state, resume_params(&core, id)).await.expect("the shim chat resumes");
    crate::daemon::lifecycle::kill_and_wait_for_teardown(&core.rig.state, id).await;
    assert!(history_text(&core.journal(id)).contains("The title is Shim Project."), "the row's transcript was copied");
}

/// A resumed core chat starts on the same path, with the resume id as its own.
#[tokio::test]
async fn a_resumed_core_chat_runs_its_first_turn() {
    let core = CoreRig::new();
    core.scenario(vec![turn_step(), follow_up_step()]);
    let mut params = core.rig.params("core-resume");
    params.new_session_id = None;
    params.resume_id = Some("core-resume".into());
    // The chat's journal from an earlier run is what marks it as a core chat.
    let journal = core.journal("core-resume");
    std::fs::create_dir_all(journal.parent().unwrap()).unwrap();
    std::fs::write(&journal, "").unwrap();
    let session = spawn_session(&core.rig.state, params).await.expect("the resumed core chat starts");
    let events = core.rig.turn(&session, "hello again").await;
    assert!(events.iter().any(|e| matches!(e, ChatEvent::ToolUse { .. })), "{events:?}");
    core.rig.idle("core-resume").await;
    crate::daemon::lifecycle::kill_and_wait_for_teardown(&core.rig.state, "core-resume").await;
}

/// An open that fails starts no chat, leaves no MCP file behind and says why.
#[tokio::test]
async fn a_core_chat_that_cannot_open_is_refused_and_leaves_nothing() {
    let core = CoreRig::new();
    *TEST_ENV.lock().unwrap_or_else(|e| e.into_inner()) = Some(Box::new(|_, _, _| Err("no agent here".into())));
    let before = mcp_files();
    match spawn_session(&core.rig.state, core.rig.params("core-fail")).await {
        Err(LifecycleError::ProviderRefused(text)) => assert!(text.contains("no agent here"), "{text}"),
        Err(other) => panic!("wrong error: {other}"),
        Ok(_) => panic!("a chat that could not open started"),
    }
    assert_eq!(core.rig.state.sessions.len(), 0);
    assert_eq!(mcp_files(), before, "the MCP config the spawn wrote is removed");
}

fn mcp_files() -> Vec<std::path::PathBuf> {
    let dir = crate::settings::paths::mcp_temp_dir().unwrap();
    let mut found: Vec<_> = std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()).collect();
    found.sort();
    found
}

async fn core_spawn(core: &CoreRig, id: &str) -> Arc<Session> {
    spawn_session(&core.rig.state, core.rig.params(id)).await.expect("the core chat starts")
}
