//! The shim end to end against the scenario fake agent: stdin lines in, the
//! stdout lines the daemon's parser reads out. The fake runs as a child
//! process (the lib test binary re-run into `fake_agent_child`), so no `agy`,
//! Node or network is needed.

use std::path::Path;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tempfile::TempDir;
use tokio::process::Command;

use super::args::ShimArgs;
use super::out_stream::Out;
use super::session_map::{self, SessionRecord};
use super::{error_text, quota_event, run, user_line, user_line_images, user_line_text, ShimEnv, CUT_OFF_NOTE, FRESH_START_NOTE, HARNESS_NOTE};
use crate::chat::history_page::read_page;
use crate::chat::parser::ParserContext;
use crate::harness::acp::{AcpError, AcpErrorKind, Timeouts};
use crate::harness::entry::{is_acp_shim, FAKE_SCENARIO_ENV};
use crate::harness::fake_agent;
use crate::types::chat::ChatEvent;

/// Not a test of its own: the lib test binary spawned by `Rig::env` runs the
/// fake agent here and exits (the same trick as `harness::acp::tests`).
#[test]
fn fake_agent_child() {
    if let Ok(path) = std::env::var(FAKE_SCENARIO_ENV) {
        println!();
        std::process::exit(fake_agent::run(&path));
    }
}

#[derive(Clone)]
struct Buf(Arc<Mutex<Vec<u8>>>);

impl std::io::Write for Buf {
    fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(b);
        Ok(b.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl Buf {
    fn lines(&self) -> Vec<Value> {
        let text = String::from_utf8(self.0.lock().unwrap().clone()).unwrap();
        text.lines().map(|l| serde_json::from_str(l).unwrap_or_else(|e| panic!("not json {l}: {e}"))).collect()
    }
}

static SCENARIOS: AtomicU32 = AtomicU32::new(0);

struct Rig {
    cfg: TempDir,
    home: TempDir,
    cwd: TempDir,
    scenarios: TempDir,
    hub: TempDir,
}

impl Rig {
    fn new() -> Rig {
        Rig {
            cfg: tempfile::tempdir().unwrap(),
            home: tempfile::tempdir().unwrap(),
            cwd: tempfile::tempdir().unwrap(),
            scenarios: tempfile::tempdir().unwrap(),
            hub: tempfile::tempdir().unwrap(),
        }
    }

    fn cwd_str(&self) -> String {
        self.cwd.path().to_string_lossy().to_string()
    }

    fn env(&self, steps: Value) -> ShimEnv {
        let n = SCENARIOS.fetch_add(1, Ordering::Relaxed);
        let scenario = self.scenarios.path().join(format!("scenario-{n}.json"));
        std::fs::write(&scenario, json!({"steps": steps}).to_string()).unwrap();
        ShimEnv {
            config_dir: self.cfg.path().to_path_buf(),
            cwd: self.cwd.path().to_path_buf(),
            home: self.home.path().to_path_buf(),
            agent: Box::new(move || {
                let mut cmd = Command::new(std::env::current_exe().unwrap());
                cmd.args(["--exact", "harness::shim::tests::fake_agent_child", "--nocapture", "--test-threads=1"])
                    .env(FAKE_SCENARIO_ENV, &scenario);
                cmd
            }),
            timeouts: Timeouts { setup: Duration::from_secs(10), cancel: Duration::from_secs(5) },
            // No daemon: a test that needs one overrides these.
            daemon_port: Arc::new(|| None),
            cc_session_id: Some("cc-chat".into()),
            own_env: Vec::new(),
            is_sub: false,
            hub_dir: self.hub.path().to_path_buf(),
        }
    }

    /// Run the shim over `input` (stdin closes after it) and return the exit code and stdout lines.
    async fn run(&self, args: ShimArgs, steps: Value, input: &[&str]) -> (i32, Vec<Value>) {
        let stdin = input.iter().map(|l| format!("{l}\n")).collect::<String>().into_bytes();
        self.run_bytes(args, steps, stdin).await
    }

    async fn run_bytes(&self, args: ShimArgs, steps: Value, stdin: Vec<u8>) -> (i32, Vec<Value>) {
        self.run_env(args, self.env(steps), stdin).await
    }

    async fn run_env(&self, args: ShimArgs, env: ShimEnv, stdin: Vec<u8>) -> (i32, Vec<Value>) {
        let buf = Buf(Arc::new(Mutex::new(Vec::new())));
        let code = tokio::time::timeout(
            Duration::from_secs(40),
            run(args, env, tokio::io::BufReader::new(&stdin[..]), Out::new(Box::new(buf.clone()))),
        )
        .await
        .expect("the shim hung");
        (code, buf.lines())
    }

    fn transcript_path(&self, sid: &str) -> std::path::PathBuf {
        let slug = crate::tokens::encode_cwd_as_project_dir(self.cwd.path());
        self.cfg.path().join("projects").join(slug).join(format!("{sid}.jsonl"))
    }
}

fn user(text: &str) -> String {
    json!({"type": "user", "message": {"content": text}}).to_string()
}

fn new_args() -> ShimArgs {
    ShimArgs { session_id: Some("sess-1".into()), model: Some("m-b".into()), effort: Some("low".into()), ..Default::default() }
}

fn resume_args() -> ShimArgs {
    ShimArgs { resume_id: Some("sess-1".into()), model: Some("m-b".into()), effort: Some("low".into()), ..Default::default() }
}

fn config_options() -> Value {
    json!([
        {"id": "model", "name": "Model", "category": "model", "currentValue": "m-a",
         "options": [{"value": "m-a", "name": "A"}, {"value": "m-b", "name": "B"}]},
        {"id": "thought_level", "name": "Thought", "category": "thought_level", "currentValue": "high",
         "options": [{"value": "low", "name": "Low"}, {"value": "high", "name": "High"}]},
        mode_option("accept-edits"),
    ])
}

fn mode_option(current: &str) -> Value {
    json!({"id": "mode", "name": "Mode", "category": "mode", "currentValue": current,
           "options": [{"value": "default", "name": "Default"}, {"value": "accept-edits", "name": "Accept edits"}]})
}

fn init_steps() -> Vec<Value> {
    vec![json!({"expect": "initialize", "reply": {"protocolVersion": 1}})]
}

/// What the shim does after every open: set `default`, then read it back.
fn mode_steps(read_back: &str) -> Vec<Value> {
    vec![
        json!({"expect": "session/set_mode", "expect_params": {"sessionId": "agy-1", "modeId": "default"}, "reply": {}}),
        json!({"expect": "session/set_config_option", "expect_params": {"sessionId": "agy-1", "configId": "mode", "value": "default"},
               "reply": {"configOptions": [mode_option(read_back)]}}),
    ]
}

fn set_steps() -> Vec<Value> {
    let mut s = mode_steps("default");
    s.extend([
        json!({"expect": "session/set_config_option", "expect_params": {"configId": "model", "value": "m-b"}, "reply": {"configOptions": []}}),
        json!({"expect": "session/set_config_option", "expect_params": {"configId": "thought_level", "value": "low"}, "reply": {"configOptions": []}}),
    ]);
    s
}

fn new_steps(cwd: &str) -> Vec<Value> {
    let mut s = init_steps();
    s.push(json!({"expect": "session/new", "expect_params": {"cwd": cwd, "mcpServers": []},
        "reply": {"sessionId": "agy-1", "configOptions": config_options()}}));
    s.extend(set_steps());
    s
}

fn chunk(text: &str) -> Value {
    json!({"op": "update", "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": text}}})
}

fn prompt_step(text: &str, ops: Vec<Value>, reply: Value) -> Value {
    json!({"expect": "session/prompt", "expect_params": {"sessionId": "agy-1", "prompt": [{"type": "text", "text": text}]},
        "ops": ops, "reply": reply})
}

fn end_turn() -> Value {
    json!({"stopReason": "end_turn", "usage": {"inputTokens": 11, "outputTokens": 3, "cachedReadTokens": 5}})
}

fn results(lines: &[Value]) -> Vec<&Value> {
    lines.iter().filter(|l| l["type"] == "result").collect()
}

fn parse(lines: &[Value]) -> Vec<ChatEvent> {
    let mut ctx = ParserContext::new_live();
    lines.iter().flat_map(|l| ctx.feed(format!("{l}\n").as_bytes())).collect()
}

// ---- text turns ---------------------------------------------------------------

/// The shim's stdout through the daemon's own parser: the same events a
/// `claude` text turn gives.
#[tokio::test]
async fn a_text_turn_parses_to_the_chat_events_the_pump_reads() {
    let rig = Rig::new();
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(prompt_step("hello", vec![chunk("Hel"), chunk("lo")], end_turn()));
    let (code, lines) = rig.run(new_args(), json!(steps), &[&user("hello")]).await;
    assert_eq!(code, 0);

    assert_eq!(lines[0]["type"], "system");
    assert_eq!(lines[0]["subtype"], "init");
    assert_eq!(lines[0]["session_id"], "sess-1");
    let events = parse(&lines);
    let deltas: Vec<&str> =
        events.iter().filter_map(|e| if let ChatEvent::AssistantDelta { text, .. } = e { Some(text.as_str()) } else { None }).collect();
    assert_eq!(deltas, ["Hel", "lo"]);
    assert!(events.iter().any(|e| matches!(e, ChatEvent::SessionStarted { session_id, .. } if session_id == "sess-1")));
    assert!(events.iter().any(
        |e| matches!(e, ChatEvent::TurnUsage { input_tokens: 11, output_tokens: 3, cache_read_input_tokens: 5, .. })
    ));
    let r = results(&lines);
    assert_eq!(r.len(), 1);
    assert_eq!(r[0]["is_error"], false);
    assert_eq!(r[0]["result"], "Hello");
}

/// The pump marks a turn live and busy on the FIRST `stream_event`. A turn
/// whose first content is a tool call writes no text delta, so the shim must
/// open every turn with one before anything else.
#[tokio::test]
async fn a_turn_whose_first_content_is_a_tool_call_still_goes_busy() {
    let rig = Rig::new();
    let mut steps = new_steps(&rig.cwd_str());
    let tool = json!({"op": "update", "update": {"sessionUpdate": "tool_call", "toolCallId": "c1", "title": "echo hi",
        "kind": "execute", "status": "in_progress"}});
    steps.push(prompt_step("go", vec![tool], end_turn()));
    let (_, lines) = rig.run(new_args(), json!(steps), &[&user("go")]).await;

    let first_turn_line = &lines[1];
    assert_eq!(first_turn_line["type"], "stream_event", "the line after init must open the turn: {lines:?}");
    assert_eq!(first_turn_line["event"]["type"], "message_start");
    let mut ctx = ParserContext::new_live();
    ctx.feed(format!("{}\n", lines[0]).as_bytes());
    ctx.take_stream_event_seen();
    ctx.feed(format!("{first_turn_line}\n").as_bytes());
    assert!(ctx.take_stream_event_seen(), "the pump's liveness signal must fire before any content");
}

/// Every turn of a chat opens with its own `message_start`, not only the first.
#[tokio::test]
async fn every_turn_opens_with_a_message_start() {
    let rig = Rig::new();
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(prompt_step("one", vec![chunk("1")], end_turn()));
    steps.push(prompt_step("two", vec![chunk("2")], end_turn()));
    let (_, lines) = rig.run(new_args(), json!(steps), &[&user("one"), &user("two")]).await;
    let starts = lines.iter().filter(|l| l["event"]["type"] == "message_start").count();
    assert_eq!(starts, 2);
    assert_eq!(results(&lines).len(), 2);
}

#[tokio::test]
async fn the_transcript_reads_back_through_history_and_the_locator() {
    let rig = Rig::new();
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(prompt_step("hello", vec![chunk("Hel"), chunk("lo")], end_turn()));
    rig.run(new_args(), json!(steps), &[&user("hello")]).await;

    let path = rig.transcript_path("sess-1");
    let page = read_page(&path, None, 50).unwrap();
    let texts: Vec<String> = page
        .events
        .iter()
        .filter_map(|e| match e {
            ChatEvent::UserMessage { content, .. } | ChatEvent::AssistantMessage { content, .. } => Some(serde_json::to_string(content).unwrap()),
            _ => None,
        })
        .collect();
    assert_eq!(texts.len(), 2, "{texts:?}");
    assert!(texts[0].contains("hello"), "{texts:?}");
    assert!(texts[1].contains("Hello"), "{texts:?}");

    // The same lookup `chat::history` runs for a chat's replay, over the
    // folder S1d junctions to `~/.claude/projects`.
    let found =
        crate::chat::history::locate_transcript_in(&rig.cfg.path().join("projects"), "sess-1", Some(&rig.cwd_str())).unwrap();
    assert_eq!(found, path);
}

/// The context % reads the last assistant line's usage: it carries agy's `usage_update`.
#[tokio::test]
async fn the_assistant_usage_carries_the_context_agy_reported() {
    let rig = Rig::new();
    let mut steps = new_steps(&rig.cwd_str());
    let usage = json!({"op": "update", "update": {"sessionUpdate": "usage_update", "used": 900, "size": 1048576}});
    steps.push(prompt_step("hello", vec![chunk("Hi"), usage], end_turn()));
    rig.run(new_args(), json!(steps), &[&user("hello")]).await;
    let text = std::fs::read_to_string(rig.transcript_path("sess-1")).unwrap();
    let assistant: Value = text.lines().map(|l| serde_json::from_str::<Value>(l).unwrap()).find(|v| v["type"] == "assistant").unwrap();
    assert_eq!(assistant["message"]["usage"]["input_tokens"], 900);
    assert_eq!(assistant["message"]["usage"]["output_tokens"], 3);
}

// ---- rules text and the system prompt -------------------------------------------

#[tokio::test]
async fn a_new_session_gets_the_rules_the_daemon_text_and_the_harness_note() {
    let rig = Rig::new();
    std::fs::create_dir_all(rig.home.path().join(".claude")).unwrap();
    let rules_file = rig.home.path().join(".claude").join("CLAUDE.md");
    std::fs::write(&rules_file, "GLOBAL RULE").unwrap();
    let in_force = rules_tests::in_force_text(&rig);
    let append = format!("# Rules from {}\n\nGLOBAL RULE\n\n{in_force}\n\nDAEMON TEXT\n\n{HARNESS_NOTE}", rules_file.display());
    let mut steps = init_steps();
    steps.push(json!({"expect": "session/new",
        "expect_params": {"cwd": rig.cwd_str(), "_meta": {"antigravity": {"systemPrompt": {"append": append}}}},
        "reply": {"sessionId": "agy-1", "configOptions": config_options()}}));
    steps.extend(set_steps());
    steps.push(prompt_step("hello", vec![chunk("ok")], end_turn()));
    let args = ShimArgs { append_system_prompt: Some("DAEMON TEXT".into()), ..new_args() };
    let (code, lines) = rig.run(args, json!(steps), &[&user("hello")]).await;
    assert_eq!(code, 0, "{lines:?}");
    assert_eq!(results(&lines)[0]["is_error"], false, "{lines:?}");
}

/// S1-0 check 3: a resume append adds for that process only, so an unchanged
/// system prompt is not sent again and a changed one is sent again.
#[tokio::test]
async fn a_resume_resends_the_system_prompt_only_when_it_changed() {
    let rig = Rig::new();
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(prompt_step("one", vec![chunk("1")], end_turn()));
    rig.run(new_args(), json!(steps), &[&user("one")]).await;

    let resume = |extra: Value| {
        let mut s = init_steps();
        s.push(json!({"expect": "session/resume", "expect_params": extra.clone(),
            "expect_absent": if extra.get("_meta").is_some() { json!([]) } else { json!(["_meta"]) },
            "reply": {"configOptions": config_options()}}));
        s.extend(set_steps());
        s.push(prompt_step("two", vec![chunk("2")], end_turn()));
        json!(s)
    };
    // Unchanged: no `_meta` on the resume.
    let (code, lines) = rig.run(resume_args(), resume(json!({"sessionId": "agy-1"})), &[&user("two")]).await;
    assert_eq!(code, 0, "{lines:?}");
    assert_eq!(results(&lines)[0]["is_error"], false, "{lines:?}");

    // Changed (Joe edited his rules): the full new append goes with the resume.
    std::fs::create_dir_all(rig.home.path().join(".claude")).unwrap();
    let rules_file = rig.home.path().join(".claude").join("CLAUDE.md");
    std::fs::write(&rules_file, "NEW RULE").unwrap();
    let in_force = rules_tests::in_force_text(&rig);
    let append = format!("# Rules from {}\n\nNEW RULE\n\n{in_force}\n\n{HARNESS_NOTE}", rules_file.display());
    let meta = json!({"sessionId": "agy-1", "_meta": {"antigravity": {"systemPrompt": {"append": append}}}});
    let (code, lines) = rig.run(resume_args(), resume(meta), &[&user("two")]).await;
    assert_eq!(code, 0, "{lines:?}");
    assert_eq!(results(&lines)[0]["is_error"], false, "{lines:?}");
}

// ---- resume ----------------------------------------------------------------------

/// A killed shim leaves its map and transcript behind; the next one resumes
/// the same agy conversation (no `session/new` is in the second scenario, so a
/// fresh session would fail the run) and re-applies the model, which resets on resume.
#[tokio::test]
async fn resume_after_the_shim_is_killed_continues_the_same_conversation() {
    let rig = Rig::new();
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(prompt_step("one", vec![chunk("first answer")], end_turn()));
    let buf = Buf(Arc::new(Mutex::new(Vec::new())));
    let (mut tx, rx) = tokio::io::duplex(4096);
    tokio::io::AsyncWriteExt::write_all(&mut tx, format!("{}\n", user("one")).as_bytes()).await.unwrap();
    let handle = tokio::spawn(run(new_args(), rig.env(json!(steps)), tokio::io::BufReader::new(rx), Out::new(Box::new(buf.clone()))));
    let started = std::time::Instant::now();
    while !buf.lines().iter().any(|l| l["type"] == "result") {
        assert!(started.elapsed() < Duration::from_secs(30), "no result: {:?}", buf.lines());
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    // Killed with stdin still open, the way the daemon's job object ends it.
    handle.abort();
    let _ = handle.await;
    drop(tx);
    assert_eq!(session_map::load(rig.cfg.path(), "sess-1").unwrap().agy_session_id, "agy-1");

    let mut steps = init_steps();
    steps.push(json!({"expect": "session/resume", "expect_params": {"sessionId": "agy-1", "cwd": rig.cwd_str()},
        "reply": {"configOptions": config_options()}}));
    steps.extend(set_steps());
    steps.push(prompt_step("two", vec![chunk("second answer")], end_turn()));
    let (code, lines) = rig.run(resume_args(), json!(steps), &[&user("two")]).await;
    assert_eq!(code, 0, "{lines:?}");
    assert_eq!(results(&lines)[0]["result"], "second answer", "{lines:?}");
    let transcript = std::fs::read_to_string(rig.transcript_path("sess-1")).unwrap();
    assert_eq!(transcript.lines().count(), 4, "both turns are in one transcript: {transcript}");
}

/// `session/load` replays the whole history as updates; the transcript already
/// holds it, so none of it may reach stdout.
#[tokio::test]
async fn a_load_fallback_drops_the_replayed_history() {
    let rig = Rig::new();
    session_map::save(rig.cfg.path(), "sess-1", &SessionRecord { agy_session_id: "agy-1".into(), ..Default::default() }).unwrap();
    let mut steps = init_steps();
    steps.push(json!({"expect": "session/resume", "error": {"code": -32603, "message": "resume is not supported here"}}));
    steps.push(json!({"expect": "session/load", "expect_params": {"sessionId": "agy-1"},
        "ops": [chunk("OLD REPLAYED ANSWER")], "reply": {"configOptions": config_options()}}));
    steps.extend(set_steps());
    steps.push(prompt_step("two", vec![chunk("new")], end_turn()));
    let (code, lines) = rig.run(resume_args(), json!(steps), &[&user("two")]).await;
    assert_eq!(code, 0, "{lines:?}");
    assert!(!lines.iter().any(|l| l.to_string().contains("OLD REPLAYED ANSWER")), "{lines:?}");
    assert_eq!(results(&lines)[0]["result"], "new");
}

/// Neither resume nor load works (agy lost the conversation): a fresh session,
/// whose first prompt says so, and the map points at the new agy id.
#[tokio::test]
async fn a_lost_conversation_starts_fresh_with_a_note() {
    let rig = Rig::new();
    session_map::save(rig.cfg.path(), "sess-1", &SessionRecord { agy_session_id: "agy-old".into(), ..Default::default() }).unwrap();
    let mut steps = init_steps();
    steps.push(json!({"expect": "session/resume", "error": {"code": -32603, "message": "no such conversation"}}));
    steps.push(json!({"expect": "session/load", "error": {"code": -32603, "message": "no such conversation"}}));
    steps.push(json!({"expect": "session/new", "reply": {"sessionId": "agy-1", "configOptions": config_options()}}));
    steps.extend(set_steps());
    steps.push(prompt_step(&format!("[{FRESH_START_NOTE}]\n\ntwo"), vec![chunk("ok")], end_turn()));
    let (code, lines) = rig.run(resume_args(), json!(steps), &[&user("two")]).await;
    assert_eq!(code, 0, "{lines:?}");
    assert_eq!(results(&lines)[0]["is_error"], false, "{lines:?}");
    assert_eq!(session_map::load(rig.cfg.path(), "sess-1").unwrap().agy_session_id, "agy-1");
}

/// A resume with no map at all (the first launch of an old chat) also starts fresh.
#[tokio::test]
async fn a_resume_with_no_map_starts_fresh_with_a_note() {
    let rig = Rig::new();
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(prompt_step(&format!("[{FRESH_START_NOTE}]\n\ntwo"), vec![chunk("ok")], end_turn()));
    let (code, lines) = rig.run(resume_args(), json!(steps), &[&user("two")]).await;
    assert_eq!(code, 0, "{lines:?}");
    assert_eq!(results(&lines)[0]["is_error"], false, "{lines:?}");
}

/// S1-0 check 6: a kill mid-turn keeps the user's message in agy but loses the
/// partial answer, so the next prompt tells the model.
#[tokio::test]
async fn a_turn_cut_off_by_a_kill_is_told_to_the_model_on_resume() {
    let rig = Rig::new();
    session_map::save(
        rig.cfg.path(),
        "sess-1",
        &SessionRecord { agy_session_id: "agy-1".into(), prompt_hash: "x".into(), turn_open: true },
    )
    .unwrap();
    let mut steps = init_steps();
    steps.push(json!({"expect": "session/resume", "reply": {"configOptions": config_options()}}));
    steps.extend(set_steps());
    steps.push(prompt_step(&format!("[{CUT_OFF_NOTE}]\n\nagain"), vec![chunk("ok")], end_turn()));
    let (code, lines) = rig.run(resume_args(), json!(steps), &[&user("again")]).await;
    assert_eq!(code, 0, "{lines:?}");
    assert_eq!(results(&lines)[0]["is_error"], false, "{lines:?}");
    assert!(!session_map::load(rig.cfg.path(), "sess-1").unwrap().turn_open, "a finished turn closes the flag");
}

/// A transient failure is retried by net_retry with the same user message, so
/// the note that rode on the failed prompt rides on the retry too.
#[tokio::test]
async fn a_one_shot_note_survives_a_transient_failure() {
    let rig = Rig::new();
    session_map::save(
        rig.cfg.path(),
        "sess-1",
        &SessionRecord { agy_session_id: "agy-1".into(), prompt_hash: "x".into(), turn_open: true },
    )
    .unwrap();
    let mut steps = init_steps();
    steps.push(json!({"expect": "session/resume", "reply": {"configOptions": config_options()}}));
    steps.extend(set_steps());
    let with_note = format!("[{CUT_OFF_NOTE}]\n\nagain");
    steps.push(json!({"expect": "session/prompt", "expect_params": {"prompt": [{"type": "text", "text": with_note}]},
        "error": {"code": -32603, "message": "Service unavailable"}}));
    steps.push(prompt_step(&with_note, vec![chunk("ok")], end_turn()));
    let (code, lines) = rig.run(resume_args(), json!(steps), &[&user("again"), &user("again")]).await;
    assert_eq!(code, 0, "{lines:?}");
    let r = results(&lines);
    assert_eq!((r[0]["is_error"].clone(), r[1]["is_error"].clone()), (json!(true), json!(false)), "{lines:?}");
}

/// One stray byte in a message is not the end of stdin.
#[tokio::test]
async fn a_byte_that_is_not_utf8_does_not_end_the_chat() {
    let rig = Rig::new();
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(prompt_step("ok", vec![chunk("fine")], end_turn()));
    let mut stdin = b"not json \xff\xfe\n".to_vec();
    stdin.extend(format!("{}\n", user("ok")).into_bytes());
    let (code, lines) = rig.run_bytes(new_args(), json!(steps), stdin).await;
    assert_eq!(code, 0, "{lines:?}");
    assert_eq!(results(&lines)[0]["result"], "fine", "{lines:?}");
}

// ---- model and effort --------------------------------------------------------------

#[tokio::test]
async fn an_unknown_model_keeps_the_default_and_the_default_sentinel_is_never_sent() {
    let rig = Rig::new();
    // No set_config_option steps: the fake answers a stray one -32601.
    let mut steps = init_steps();
    steps.push(json!({"expect": "session/new", "reply": {"sessionId": "agy-1", "configOptions": config_options()}}));
    steps.extend(mode_steps("default"));
    steps.push(prompt_step("hi", vec![chunk("ok")], end_turn()));
    let args = ShimArgs { model: Some("nope".into()), effort: Some("default".into()), ..new_args() };
    let (code, lines) = rig.run(args, json!(steps), &[&user("hi")]).await;
    assert_eq!(code, 0, "{lines:?}");
    let notes: Vec<String> = lines.iter().filter(|l| l["subtype"] == "model_unavailable").map(|l| l["text"].to_string()).collect();
    assert_eq!(notes.len(), 1, "{notes:?}");
    assert!(notes[0].contains("nope") && notes[0].contains("not offered"), "{notes:?}");
    assert_eq!(results(&lines)[0]["is_error"], false);
}

// ---- errors ----------------------------------------------------------------------

#[tokio::test]
async fn a_transient_agent_error_is_a_result_line_net_retry_retries() {
    let rig = Rig::new();
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(json!({"expect": "session/prompt", "error": {"code": -32603, "message": "Service unavailable, try again"}}));
    let (code, lines) = rig.run(new_args(), json!(steps), &[&user("hi")]).await;
    assert_eq!(code, 0, "{lines:?}");
    let r = results(&lines);
    assert_eq!(r[0]["is_error"], true);
    let raw = format!("{}\n", r[0]);
    assert!(crate::daemon::net_retry::classify::transient_from_result_line(raw.as_bytes()).is_some(), "{raw}");
}

#[tokio::test]
async fn a_usage_limit_error_is_not_retried_and_names_the_reset() {
    let rig = Rig::new();
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(json!({"expect": "session/prompt", "error": {"code": -32603, "message": "Quota exceeded, resets in 3h 20m"}}));
    let (_, lines) = rig.run(new_args(), json!(steps), &[&user("hi")]).await;
    let r = results(&lines);
    let text = r[0]["result"].as_str().unwrap();
    assert!(text.contains("Usage limit") && text.contains("3h 20m"), "{text}");
    let raw = format!("{}\n", r[0]);
    assert!(crate::daemon::net_retry::classify::transient_from_result_line(raw.as_bytes()).is_none(), "{raw}");
}

#[tokio::test]
async fn not_signed_in_says_to_run_agy_and_ends_the_shim() {
    let rig = Rig::new();
    let mut steps = init_steps();
    steps.push(json!({"expect": "session/new", "error": {"code": -32000, "message": "Authentication required"}}));
    let (code, lines) = rig.run(new_args(), json!(steps), &[&user("hi")]).await;
    assert_eq!(code, 1);
    let r = results(&lines);
    assert_eq!(r[0]["is_error"], true);
    assert!(r[0]["result"].as_str().unwrap().contains("Run `agy` in a terminal"), "{lines:?}");
}

#[tokio::test]
async fn an_agent_that_dies_mid_turn_ends_the_chat_with_an_error_line_and_a_nonzero_exit() {
    let rig = Rig::new();
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(json!({"expect": "session/prompt", "ops": [chunk("par"), {"op": "die", "code": 3}]}));
    let (code, lines) = rig.run(new_args(), json!(steps), &[&user("hi")]).await;
    assert_eq!(code, 1, "{lines:?}");
    let r = results(&lines);
    assert_eq!(r[0]["is_error"], true);
    assert!(r[0]["result"].as_str().unwrap().contains("Antigravity process ended"), "{lines:?}");
    assert!(session_map::load(rig.cfg.path(), "sess-1").unwrap().turn_open, "the lost partial answer stays flagged");
}

#[tokio::test]
async fn a_fork_is_refused_with_a_plain_error_and_no_agent_is_started() {
    let rig = Rig::new();
    let mut env = rig.env(json!([]));
    env.agent = Box::new(|| panic!("a refused fork must not start agy"));
    let args = ShimArgs { fork: true, resume_id: Some("old".into()), session_id: Some("new".into()), ..Default::default() };
    let buf = Buf(Arc::new(Mutex::new(Vec::new())));
    let code = run(args, env, tokio::io::BufReader::new(&b""[..]), Out::new(Box::new(buf.clone()))).await;
    assert_eq!(code, 1);
    let lines = buf.lines();
    let r = results(&lines);
    assert_eq!(r[0]["is_error"], true);
    assert!(r[0]["result"].as_str().unwrap().contains("cannot be forked"), "{lines:?}");
}

#[test]
fn the_error_texts_match_what_net_retry_and_rate_limit_parse() {
    use crate::daemon::net_retry::classify::is_transient;
    let transient = error_text(&AcpError::new(AcpErrorKind::Transient, "service unavailable"));
    assert!(is_transient(&transient), "{transient}");
    // The agent's own words never turn a transient error into a permanent one.
    let tainted = error_text(&AcpError::new(AcpErrorKind::Transient, "network blip, permission to retry"));
    assert!(is_transient(&tainted), "{tainted}");
    let limit = error_text(&AcpError::new(AcpErrorKind::UsageLimit { reset: Some("in 3h".into()) }, "quota"));
    assert!(!is_transient(&limit) && limit.contains("in 3h"), "{limit}");
    assert!(error_text(&AcpError::new(AcpErrorKind::AuthRequired, "x")).contains("agy"));
    // The daemon tells the expired login from every other failure by this line (round G3a).
    use super::is_login_expired_result;
    let expired = serde_json::json!({"type": "result", "is_error": true, "result": error_text(&AcpError::new(AcpErrorKind::AuthRequired, "x"))});
    assert!(is_login_expired_result(&expired.to_string()));
    for other in [
        serde_json::json!({"type": "result", "is_error": false, "result": super::AUTH_REQUIRED_TEXT}),
        serde_json::json!({"type": "result", "is_error": true, "result": limit}),
        serde_json::json!({"type": "assistant", "is_error": true, "result": super::AUTH_REQUIRED_TEXT}),
    ] {
        assert!(!is_login_expired_result(&other.to_string()), "{other}");
    }
    assert!(!is_login_expired_result("not json"));
    // Only a network blip is retried: an agent's "connection timed out" inside
    // another kind of error must not turn it into one.
    for kind in [AcpErrorKind::Other, AcpErrorKind::Died] {
        let text = error_text(&AcpError::new(kind, "tool connection timed out"));
        assert!(!is_transient(&text), "{text}");
    }
}

fn limit_error(reset: Option<&str>) -> AcpError {
    AcpError::new(AcpErrorKind::UsageLimit { reset: reset.map(str::to_string) }, "quota")
}

#[test]
fn a_usage_limit_with_a_reset_that_reads_gets_a_rate_limit_event_ahead_of_its_result() {
    const NOW: i64 = 1_800_000_000;
    let event = quota_event(&limit_error(Some("in 3h 20m")), NOW).expect("a reset that reads blocks the account");
    assert_eq!(event["type"], "rate_limit_event");
    assert_eq!(event["rate_limit_info"]["status"], "rejected");
    assert_eq!(event["rate_limit_info"]["resetsAt"], NOW + 3 * 3600 + 20 * 60);
    assert_eq!(event["rate_limit_info"]["rateLimitType"], "five_hour");

    let week = quota_event(&limit_error(Some("in 4 days, 7 hours")), NOW).unwrap();
    assert_eq!(week["rate_limit_info"]["rateLimitType"], "seven_day");
}

#[test]
fn only_a_gemini_or_default_model_may_block_the_google_account() {
    use super::quota::model_blocks_account as blocks;
    assert!(blocks(None) && blocks(Some("")) && blocks(Some("  ")), "the account's default is a Gemini model");
    assert!(blocks(Some("default")) && blocks(Some("m-7f3a")), "the sentinel and an id that names nothing run the default");
    assert!(blocks(Some("gemini-4-hydrogen")) && blocks(Some("Gemini 3 Pro")));
    assert!(!blocks(Some("claude-sonnet-4-5")), "Claude on agy is another quota pool");
    assert!(!blocks(Some("gpt-oss-120b")), "GPT on agy is another quota pool");
}

#[test]
fn a_reset_that_does_not_read_or_another_error_makes_no_rate_limit_event() {
    const NOW: i64 = 1_800_000_000;
    assert!(quota_event(&limit_error(None), NOW).is_none(), "no reset text at all");
    assert!(quota_event(&limit_error(Some("at 14:00")), NOW).is_none(), "a shape nobody has seen");
    assert!(quota_event(&limit_error(Some("2001-01-01T00:00:00Z")), NOW).is_none(), "a reset already behind now");
    for kind in [AcpErrorKind::Transient, AcpErrorKind::AuthRequired, AcpErrorKind::Other, AcpErrorKind::Died] {
        assert!(quota_event(&AcpError::new(kind, "in 3h"), NOW).is_none());
    }
}

// ---- stdin lines and entry --------------------------------------------------------

#[test]
fn a_user_line_gives_its_text_and_other_lines_give_none() {
    let plain = json!({"type": "user", "message": {"content": "hi"}});
    let blocks = json!({"type": "user", "message": {"content": [{"type": "text", "text": "a"}, {"type": "image"}, {"type": "text", "text": "b"}]}});
    assert_eq!(user_line_text(&plain).as_deref(), Some("hi"));
    assert_eq!(user_line_text(&blocks).as_deref(), Some("ab"));
    assert_eq!(user_line_text(&json!({"type": "control_request", "request": {"subtype": "interrupt"}})), None);
}

// ---- images (S2c) ---------------------------------------------------------------

fn image_line(text: &str, data: &str) -> String {
    json!({"type": "user", "message": {"role": "user", "content": [
        {"type": "text", "text": text},
        {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": data}}
    ]}})
    .to_string()
}

#[test]
fn only_base64_image_blocks_with_data_are_taken_from_a_user_line() {
    let line = json!({"type": "user", "message": {"content": [
        {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "AAA"}},
        {"type": "image", "source": {"type": "url", "url": "file:///etc/passwd"}},
        {"type": "image", "source": {"type": "base64", "media_type": "text/plain", "data": "BBB"}},
        {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": ""}},
        {"type": "text", "text": "look"}
    ]}});
    let images = user_line_images(&line);
    assert_eq!(images.len(), 1, "{images:?}");
    assert_eq!((images[0].data.as_str(), images[0].mime.as_str()), ("AAA", "image/png"));
    assert_eq!(user_line(&line).unwrap().text, "look");
    assert!(user_line_images(&json!({"type": "user", "message": {"content": "plain"}})).is_empty());
}

/// An image in a user line reaches agy as an ACP image block after the text block, and the
/// transcript keeps the picture so the history shows it.
#[tokio::test]
async fn an_image_in_a_user_line_becomes_an_acp_image_block() {
    let rig = Rig::new();
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(json!({"expect": "session/prompt", "expect_params": {"sessionId": "agy-1", "prompt": [
        {"type": "text", "text": "what is this"},
        {"type": "image", "data": "QUJD", "mimeType": "image/png"}
    ]}, "ops": [chunk("a letter")], "reply": end_turn()}));
    let (code, lines) = rig.run(new_args(), json!(steps), &[&image_line("what is this", "QUJD")]).await;
    assert_eq!(code, 0, "{lines:?}");
    assert_eq!(results(&lines)[0]["result"], "a letter", "{lines:?}");
    let transcript = std::fs::read_to_string(rig.transcript_path("sess-1")).unwrap();
    assert!(transcript.contains("QUJD"), "the transcript keeps the image: {transcript}");
}

/// A line that arrives during a turn waits for it (agy queues, S1-0 and G0b-rest row 4) and
/// keeps its image.
#[tokio::test]
async fn a_mid_turn_line_with_an_image_is_queued_whole() {
    let rig = Rig::new();
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(prompt_step("one", vec![chunk("first")], end_turn()));
    steps.push(json!({"expect": "session/prompt", "expect_params": {"sessionId": "agy-1", "prompt": [
        {"type": "text", "text": "two"},
        {"type": "image", "data": "WFla", "mimeType": "image/png"}
    ]}, "ops": [chunk("second")], "reply": end_turn()}));
    let (code, lines) = rig.run(new_args(), json!(steps), &[&user("one"), &image_line("two", "WFla")]).await;
    assert_eq!(code, 0, "{lines:?}");
    let r: Vec<_> = results(&lines).iter().map(|l| l["result"].clone()).collect();
    assert_eq!(r, vec![json!("first"), json!("second")], "{lines:?}");
}

#[test]
fn only_a_first_argument_starts_the_shim() {
    let argv = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    assert!(is_acp_shim(&argv(&["app", "--acp-shim", "--session-id", "x"])));
    assert!(!is_acp_shim(&argv(&["app", "--daemon", "--acp-shim"])));
    assert!(!is_acp_shim(&argv(&["app"])));
}

#[path = "tool_tests.rs"]
mod tool_tests;

#[path = "permission_tests.rs"]
mod permission_tests;

#[path = "hooks_tests.rs"]
mod hooks_tests;

#[path = "rules_tests.rs"]
mod rules_tests;

#[allow(dead_code)]
fn _unused(_: &Path) {}
