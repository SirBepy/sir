//! Round S2a: the shim calls the daemon's hook routes where the Claude CLI does.
//! The daemon is a `mockito` server standing in for `/hooks/*` and
//! `/permissions/request`; agy is the scenario fake, which fails its prompt step
//! when the prompt text is not the one written here (`expect_params`) or when the
//! shim's permission answer is not the `expect_outcome`. Declared inside
//! `tests.rs` (`#[path]`) to share its rig.

use mockito::{Matcher, Mock, Server, ServerGuard};
use serde_json::{json, Value};

use super::permission_tests::{ask, bash_call, daemon_answers, note_texts, offered, port_of, selected, turn_with, PortFn};
use super::*;
use crate::chat_core::hooks::TurnHooks;
use crate::harness::shim::hooks::{frame_context, HookBridge};

const ALLOW: &str = r#"{"behavior":"allow","updatedInput":{}}"#;
const HOOK_ALLOW: &str = r#"{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"}}"#;

fn hook_deny(reason: &str) -> String {
    json!({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": reason}}).to_string()
}

/// One hook route answering `answer` to a body that holds `matching`, hit exactly `times`.
async fn hook(server: &mut ServerGuard, path: &str, matching: Value, status: usize, answer: &str, times: usize) -> Mock {
    server
        .mock("POST", path)
        .match_body(Matcher::PartialJson(matching))
        .with_status(status)
        .with_header("content-type", "application/json")
        .with_body(answer)
        .expect(times)
        .create_async()
        .await
}

fn stdin_of(input: &[&str]) -> Vec<u8> {
    input.iter().map(|l| format!("{l}\n")).collect::<String>().into_bytes()
}

async fn run_hooked(rig: &Rig, steps: Value, port: PortFn, is_sub: bool, input: &[&str]) -> (i32, Vec<Value>) {
    let mut env = rig.env(steps);
    env.daemon_port = port;
    env.is_sub = is_sub;
    rig.run_env(new_args(), env, stdin_of(input)).await
}

/// The same run, with the output buffer in the caller's hands so a mock can look at it
/// while the shim is still running.
async fn run_watched(rig: &Rig, steps: Value, port: PortFn, input: &[&str], buf: &Buf) -> i32 {
    let mut env = rig.env(steps);
    env.daemon_port = port;
    let stdin = stdin_of(input);
    tokio::time::timeout(
        Duration::from_secs(40),
        run(new_args(), env, tokio::io::BufReader::new(&stdin[..]), Out::new(Box::new(buf.clone()))),
    )
    .await
    .expect("the shim hung")
}

fn new_buf() -> Buf {
    Buf(Arc::new(Mutex::new(Vec::new())))
}

fn interrupt(request_id: &str) -> String {
    json!({"type": "control_request", "request_id": request_id, "request": {"subtype": "interrupt"}}).to_string()
}

// ---- the riders (prompt-submit) ---------------------------------------------------------

/// The riders the daemon answers with go in front of EVERY prompt, framed as data, and
/// never into the transcript (history would show them as something Joe typed).
#[tokio::test]
async fn riders_go_in_front_of_every_prompt_framed_as_data_and_stay_out_of_the_transcript() {
    let rig = Rig::new();
    let mut server = Server::new_async().await;
    let riders = server
        .mock("POST", "/hooks/prompt-submit")
        .match_query(Matcher::UrlEncoded("session_id".into(), "cc-chat".into()))
        .match_body(Matcher::PartialJson(json!({"session_id": "cc-chat", "prompt": "go"})))
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body(r#"{"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"Your todos: ship it"}}"#)
        .expect(1)
        .create_async()
        .await;
    let second = server
        .mock("POST", "/hooks/prompt-submit")
        .match_query(Matcher::UrlEncoded("session_id".into(), "cc-chat".into()))
        .match_body(Matcher::PartialJson(json!({"prompt": "again"})))
        .with_status(200)
        .with_body(r#"{"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"Held: call Joe"}}"#)
        .expect(1)
        .create_async()
        .await;
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(prompt_step(&format!("{}\n\ngo", frame_context("Your todos: ship it")), vec![chunk("one")], end_turn()));
    steps.push(prompt_step(&format!("{}\n\nagain", frame_context("Held: call Joe")), vec![chunk("two")], end_turn()));
    let (code, lines) = run_hooked(&rig, json!(steps), port_of(&server), false, &[&user("go"), &user("again")]).await;
    assert_eq!(code, 0, "{lines:?}");
    let r = results(&lines);
    assert_eq!(r.len(), 2, "{lines:?}");
    assert!(r.iter().all(|l| l["is_error"] == false), "agy must have been sent the framed prompt each time: {lines:?}");
    riders.assert_async().await;
    second.assert_async().await;

    let transcript = std::fs::read_to_string(rig.transcript_path("sess-1")).unwrap();
    assert!(!transcript.contains("conductor-context") && !transcript.contains("ship it"), "the riders must not be history: {transcript}");
    assert!(transcript.contains("\"go\"") && transcript.contains("\"again\""), "the user's own words are: {transcript}");
}

/// A rider that cannot be had (no port, an HTTP error, an empty answer) is no rider:
/// the prompt goes as typed and so does the turn's end.
#[tokio::test]
async fn riders_and_stop_fail_open() {
    for answer in [Some((500usize, r#"{"error":"boom"}"#)), Some((200, "")), None] {
        let rig = Rig::new();
        let mut server = Server::new_async().await;
        let mut keep = Vec::new();
        let port: PortFn = match answer {
            Some((status, body)) => {
                for path in ["/hooks/prompt-submit", "/hooks/stop"] {
                    let route = server.mock("POST", path).match_query(Matcher::Any).with_status(status).with_body(body);
                    keep.push(route.expect(1).create_async().await);
                }
                port_of(&server)
            }
            None => Arc::new(|| None),
        };
        let mut steps = new_steps(&rig.cwd_str());
        steps.push(prompt_step("go", vec![chunk("fine")], end_turn()));
        let (code, lines) = run_hooked(&rig, json!(steps), port, false, &[&user("go")]).await;
        assert_eq!(code, 0, "{answer:?}: {lines:?}");
        assert_eq!(results(&lines)[0]["is_error"], false, "{answer:?}: {lines:?}");
        assert_eq!(results(&lines)[0]["result"], "fine", "{answer:?}: {lines:?}");
        for m in keep {
            m.assert_async().await;
        }
    }
}

// ---- Stop ------------------------------------------------------------------------------

/// A block becomes exactly ONE follow-up prompt in the same turn: the reason goes to the
/// model, the Stop after it carries `stop_hook_active` and its answer (a block again) is
/// not read, and the turn ends with one `result` that holds both rounds' usage.
#[tokio::test]
async fn a_stop_block_becomes_one_follow_up_prompt_in_the_same_turn() {
    let rig = Rig::new();
    let mut server = Server::new_async().await;
    let transcript = rig.transcript_path("sess-1").to_string_lossy().to_string();
    let block = r#"{"decision":"block","reason":"call report_turn_status first"}"#;
    let first = hook(
        &mut server,
        "/hooks/stop",
        json!({"session_id": "cc-chat", "stop_hook_active": false, "transcript_path": transcript, "cwd": rig.cwd_str()}),
        200,
        block,
        1,
    )
    .await;
    let after = hook(&mut server, "/hooks/stop", json!({"session_id": "cc-chat", "stop_hook_active": true}), 200, block, 1).await;
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(prompt_step("go", vec![chunk("first")], end_turn()));
    steps.push(prompt_step(&HookBridge::stop_feedback("call report_turn_status first"), vec![chunk("second")], end_turn()));
    let (code, lines) = run_hooked(&rig, json!(steps), port_of(&server), false, &[&user("go")]).await;
    assert_eq!(code, 0, "{lines:?}");
    first.assert_async().await;
    after.assert_async().await;

    let r = results(&lines);
    assert_eq!(r.len(), 1, "one turn, one result: {lines:?}");
    assert_eq!(r[0]["is_error"], false, "{lines:?}");
    assert_eq!(r[0]["result"], "second", "the result is what the follow-up said: {lines:?}");
    let starts = lines.iter().filter(|l| l["event"]["type"] == "message_start").count();
    let stops = lines.iter().filter(|l| l["event"]["type"] == "message_stop").count();
    assert_eq!((starts, stops), (2, 2), "each round is a message: {lines:?}");
    assert!(lines.iter().any(|l| l["type"] == "assistant" && l.to_string().contains("first")), "round one keeps its own line: {lines:?}");
    let events = parse(&lines);
    assert!(
        events.iter().any(|e| matches!(e, ChatEvent::TurnUsage { input_tokens: 22, output_tokens: 6, cache_read_input_tokens: 10, .. })),
        "both rounds' usage: {events:?}"
    );
    let history = std::fs::read_to_string(rig.transcript_path("sess-1")).unwrap();
    assert!(!history.contains("Stop hook feedback"), "the feedback is not something Joe typed: {history}");
}

/// A Stop that lets the turn end adds no prompt, and it is asked BEFORE the `result`
/// line: the pump reads the verdict the daemon records at Stop when that line arrives.
#[tokio::test]
async fn stop_is_asked_once_and_before_the_result_line() {
    let rig = Rig::new();
    let mut server = Server::new_async().await;
    let buf = new_buf();
    let results_seen = Arc::new(Mutex::new(None::<usize>));
    let (b, seen) = (buf.clone(), results_seen.clone());
    let stop = server
        .mock("POST", "/hooks/stop")
        .match_body(Matcher::PartialJson(json!({"stop_hook_active": false})))
        .with_status(200)
        .with_header("content-type", "application/json")
        .with_body_from_request(move |_| {
            *seen.lock().unwrap() = Some(b.lines().iter().filter(|l| l["type"] == "result").count());
            br#"{"ok":true}"#.to_vec()
        })
        .expect(1)
        .create_async()
        .await;
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(prompt_step("go", vec![chunk("done")], end_turn()));
    let code = run_watched(&rig, json!(steps), port_of(&server), &[&user("go")], &buf).await;
    assert_eq!(code, 0, "{:?}", buf.lines());
    stop.assert_async().await;
    assert_eq!(*results_seen.lock().unwrap(), Some(0), "no result line may be out yet when Stop is asked");
    assert_eq!(results(&buf.lines()).len(), 1);
}

/// The CLI does not run its Stop hook for a turn that failed or that the user interrupted.
#[tokio::test]
async fn no_stop_is_asked_of_a_failed_or_interrupted_turn() {
    let rig = Rig::new();
    let mut server = Server::new_async().await;
    let stop = server.mock("POST", "/hooks/stop").with_status(200).with_body(r#"{"decision":"block","reason":"x"}"#).expect(0).create_async().await;
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(json!({"expect": "session/prompt", "error": {"code": -32603, "message": "boom"}}));
    let (_, lines) = run_hooked(&rig, json!(steps), port_of(&server), false, &[&user("go")]).await;
    assert_eq!(results(&lines)[0]["is_error"], true, "{lines:?}");

    let rig = Rig::new();
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(json!({"expect": "session/prompt", "ops": [chunk("par"), {"op": "wait_for", "method": "session/cancel"}],
        "reply": {"stopReason": "cancelled"}}));
    let (_, lines) = run_hooked(&rig, json!(steps), port_of(&server), false, &[&user("go"), &interrupt("i-1")]).await;
    assert_eq!(results(&lines)[0]["is_error"], false, "{lines:?}");
    stop.assert_async().await;
}

// ---- session-end -----------------------------------------------------------------------

/// The shim's exit is the chat's SessionEnd, on a clean end of stdin and when the chat
/// ends itself (here agy leaving `default` mode).
#[tokio::test]
async fn the_shim_posts_session_end_as_it_exits() {
    let rig = Rig::new();
    let mut server = Server::new_async().await;
    let end = hook(&mut server, "/hooks/session-end", json!({"session_id": "cc-chat"}), 204, "", 1).await;
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(prompt_step("go", vec![chunk("ok")], end_turn()));
    let (code, _) = run_hooked(&rig, json!(steps), port_of(&server), false, &[&user("go")]).await;
    assert_eq!(code, 0);
    end.assert_async().await;

    let rig = Rig::new();
    let mut server = Server::new_async().await;
    let end = hook(&mut server, "/hooks/session-end", json!({"session_id": "cc-chat"}), 204, "", 1).await;
    let mut steps = new_steps(&rig.cwd_str());
    let drift = json!({"sessionUpdate": "current_mode_update", "currentModeId": "accept-edits"});
    steps.push(json!({"expect": "session/prompt", "ops": [chunk("par"), {"op": "update", "update": drift}, {"op": "delay_ms", "ms": 60000}],
        "no_reply": true}));
    let (code, _) = run_hooked(&rig, json!(steps), port_of(&server), false, &[&user("go")]).await;
    assert_eq!(code, 1);
    end.assert_async().await;
}

// ---- the sub write guard ----------------------------------------------------------------

/// A sub's `Bash` call asks the guard first; a deny is a refusal that never reaches
/// Joe's card, and the log says why.
#[tokio::test]
async fn a_sub_call_the_guard_denies_is_refused_without_a_card() {
    let rig = Rig::new();
    let mut server = Server::new_async().await;
    let why = "This sub is read-only: it cannot write files.";
    let guard = hook(
        &mut server,
        "/hooks/sub-write-guard",
        json!({"session_id": "cc-chat", "tool_name": "Bash", "tool_use_id": "c1", "cwd": rig.cwd_str(), "tool_input": {"command": "echo hi"}}),
        200,
        &hook_deny(why),
        1,
    )
    .await;
    let card = server.mock("POST", "/permissions/request").with_status(200).with_body(ALLOW).expect(0).create_async().await;
    let steps = turn_with(&rig.cwd_str(), vec![ask(bash_call(), offered(), selected("deny"))]);
    let (code, lines) = run_hooked(&rig, steps, port_of(&server), true, &[&user("go")]).await;
    assert_eq!(code, 0, "{lines:?}");
    assert_eq!(results(&lines)[0]["is_error"], false, "agy must have been answered reject_once: {lines:?}");
    guard.assert_async().await;
    card.assert_async().await;
    assert!(note_texts(&lines).iter().any(|n| n.contains(why)), "{lines:?}");
}

/// An allowed call goes on to the card; a chat that is not a sub, and a tool outside the
/// guard's matcher, never ask the guard.
#[tokio::test]
async fn only_a_subs_write_and_shell_calls_ask_the_guard() {
    // A sub's allowed call goes on to the card.
    let rig = Rig::new();
    let mut server = Server::new_async().await;
    let guard = hook(&mut server, "/hooks/sub-write-guard", json!({"tool_name": "Bash"}), 200, "{}", 1).await;
    let card = daemon_answers(&mut server, json!({"tool_name": "Bash"}), 200, ALLOW).await;
    let steps = turn_with(&rig.cwd_str(), vec![ask(bash_call(), offered(), selected("allow"))]);
    let (_, lines) = run_hooked(&rig, steps, port_of(&server), true, &[&user("go")]).await;
    assert_eq!(results(&lines)[0]["is_error"], false, "{lines:?}");
    guard.assert_async().await;
    card.assert_async().await;

    // Not a sub: no guard.
    let rig = Rig::new();
    let mut server = Server::new_async().await;
    let guard = server.mock("POST", "/hooks/sub-write-guard").with_status(200).with_body("{}").expect(0).create_async().await;
    let card = daemon_answers(&mut server, json!({"tool_name": "Bash"}), 200, ALLOW).await;
    let steps = turn_with(&rig.cwd_str(), vec![ask(bash_call(), offered(), selected("allow"))]);
    let (_, lines) = run_hooked(&rig, steps, port_of(&server), false, &[&user("go")]).await;
    assert_eq!(results(&lines)[0]["is_error"], false, "{lines:?}");
    guard.assert_async().await;
    card.assert_async().await;

    // A sub, but a tool the guard is not registered for.
    let rig = Rig::new();
    let mut server = Server::new_async().await;
    let guard = server.mock("POST", "/hooks/sub-write-guard").with_status(200).with_body("{}").expect(0).create_async().await;
    let card = daemon_answers(&mut server, json!({"tool_name": "mcp__cc_conductor__person"}), 200, ALLOW).await;
    let person = json!({"sessionUpdate": "tool_call", "toolCallId": "m1", "name": "mcp_cc_conductor_person", "title": "person",
                        "kind": "other", "status": "pending", "rawInput": {}});
    let steps = turn_with(&rig.cwd_str(), vec![ask(person, offered(), selected("allow"))]);
    let (_, lines) = run_hooked(&rig, steps, port_of(&server), true, &[&user("go")]).await;
    assert_eq!(results(&lines)[0]["is_error"], false, "{lines:?}");
    guard.assert_async().await;
    card.assert_async().await;
}

/// A guard that cannot be asked is a refusal, not a pass: a sub must never write because
/// the daemon was briefly away.
#[tokio::test]
async fn a_guard_that_cannot_answer_refuses_the_call() {
    for (status, body) in [(500usize, r#"{"error":"boom"}"#), (200, "not json")] {
        let rig = Rig::new();
        let mut server = Server::new_async().await;
        let guard = hook(&mut server, "/hooks/sub-write-guard", json!({"tool_name": "Bash"}), status, body, 1).await;
        let card = server.mock("POST", "/permissions/request").with_status(200).with_body(ALLOW).expect(0).create_async().await;
        let steps = turn_with(&rig.cwd_str(), vec![ask(bash_call(), offered(), selected("deny"))]);
        let (_, lines) = run_hooked(&rig, steps, port_of(&server), true, &[&user("go")]).await;
        assert_eq!(results(&lines)[0]["is_error"], false, "{status}: agy must have been answered reject_once: {lines:?}");
        guard.assert_async().await;
        card.assert_async().await;
        assert!(note_texts(&lines).iter().any(|n| n.contains("could not be asked")), "{status}: {lines:?}");
    }
    // No port at all.
    let rig = Rig::new();
    let steps = turn_with(&rig.cwd_str(), vec![ask(bash_call(), offered(), selected("deny"))]);
    let (_, lines) = run_hooked(&rig, steps, Arc::new(|| None), true, &[&user("go")]).await;
    assert_eq!(results(&lines)[0]["is_error"], false, "{lines:?}");
}

// ---- the commit lock --------------------------------------------------------------------

fn git_call() -> Value {
    json!({"sessionUpdate": "tool_call", "toolCallId": "c1", "title": "git commit -m x", "kind": "execute", "status": "pending",
           "rawInput": {"CommandLine": "git commit -m x", "toolSummary": "commit"}})
}

fn git_started() -> Value {
    json!({"op": "update", "update": {"sessionUpdate": "tool_call", "toolCallId": "c1", "title": "git commit -m x", "kind": "execute",
           "status": "in_progress", "rawInput": {"CommandLine": "git commit -m x", "toolSummary": "commit"}}})
}

fn git_done() -> Value {
    json!({"op": "update", "update": {"sessionUpdate": "tool_call_update", "toolCallId": "c1", "status": "completed",
           "kind": "execute", "title": "git commit -m x", "rawOutput": "[main abc] x"}})
}

fn lock_body() -> Value {
    json!({"session_id": "cc-chat", "tool_name": "Bash", "tool_use_id": "c1", "tool_input": {"command": "git commit -m x"}})
}

/// A lock request is answered up to two minutes after it was asked, on the relay's task. When
/// the round it was asked in ended meanwhile (an interrupt), the lock it just got goes straight
/// back and the call is refused: nothing else would ever give it back, and a cancelled turn
/// posts no Stop.
#[tokio::test]
async fn a_lock_granted_after_its_round_ended_is_given_straight_back() {
    let mut server = Server::new_async().await;
    let _request = server
        .mock("POST", "/hooks/commit-lock-request")
        .with_status(200)
        .with_body_from_request(|_| {
            // Answers late, from the server's own thread.
            std::thread::sleep(Duration::from_millis(400));
            HOOK_ALLOW.as_bytes().to_vec()
        })
        .create_async()
        .await;
    let release = hook(&mut server, "/hooks/commit-lock-release", lock_body(), 200, "{}", 1).await;
    let bridge = HookBridge::new("cc-chat".to_string(), "/p".to_string(), std::path::PathBuf::from("/t.jsonl"), false, port_of(&server));
    let input = json!({"command": "git commit -m x"});
    let ender = {
        let bridge = bridge.clone();
        async move {
            tokio::time::sleep(Duration::from_millis(100)).await;
            bridge.release_all().await;
        }
    };
    let (answer, ()) = tokio::join!(bridge.commit_lock("Bash", &input, "c1"), ender);
    assert!(answer.is_err(), "the call must be refused: {answer:?}");
    // Nothing is left for the next round to find: a leaked lock would post a second release
    // before the exactly-one expectation is checked.
    bridge.release_all().await;
    release.assert_async().await;
}

/// A git call takes the lock before the card and gives it back the moment the call ends,
/// not when the turn does (a long turn would hold every other chat's commits meanwhile).
#[tokio::test]
async fn a_git_call_takes_the_lock_before_the_card_and_gives_it_back_when_it_ends() {
    let rig = Rig::new();
    let mut server = Server::new_async().await;
    let buf = new_buf();
    let lock = hook(&mut server, "/hooks/commit-lock-request", lock_body(), 200, HOOK_ALLOW, 1).await;
    let card = daemon_answers(&mut server, json!({"tool_name": "Bash", "input": {"command": "git commit -m x"}}), 200, ALLOW).await;
    let tail_said = Arc::new(Mutex::new(None::<bool>));
    let (b, seen) = (buf.clone(), tail_said.clone());
    let release = server
        .mock("POST", "/hooks/commit-lock-release")
        .match_body(Matcher::PartialJson(lock_body()))
        .with_status(200)
        .with_body_from_request(move |_| {
            *seen.lock().unwrap() = Some(b.lines().iter().any(|l| l.to_string().contains("tail-marker")));
            b"{}".to_vec()
        })
        .expect(1)
        .create_async()
        .await;
    let ops = vec![git_started(), ask(git_call(), offered(), selected("allow")), git_done(), json!({"op": "delay_ms", "ms": 500}), chunk("tail-marker")];
    let code = run_watched(&rig, turn_with(&rig.cwd_str(), ops), port_of(&server), &[&user("go")], &buf).await;
    assert_eq!(code, 0, "{:?}", buf.lines());
    assert_eq!(results(&buf.lines())[0]["is_error"], false, "{:?}", buf.lines());
    lock.assert_async().await;
    card.assert_async().await;
    release.assert_async().await;
    assert_eq!(*tail_said.lock().unwrap(), Some(false), "the lock must be given back when the call ends, not when the turn does");
}

/// A call that never reports its end (the turn is cut short, or agy forgets) must not
/// keep the lock: the turn's end gives it back.
#[tokio::test]
async fn a_lock_whose_call_never_ends_is_given_back_when_the_turn_does() {
    let rig = Rig::new();
    let mut server = Server::new_async().await;
    let lock = hook(&mut server, "/hooks/commit-lock-request", lock_body(), 200, HOOK_ALLOW, 1).await;
    let _card = daemon_answers(&mut server, json!({"tool_name": "Bash"}), 200, ALLOW).await;
    let release = hook(&mut server, "/hooks/commit-lock-release", lock_body(), 200, "{}", 1).await;
    let ops = vec![git_started(), ask(git_call(), offered(), selected("allow"))];
    let (_, lines) = run_hooked(&rig, turn_with(&rig.cwd_str(), ops), port_of(&server), false, &[&user("go")]).await;
    assert_eq!(results(&lines)[0]["is_error"], false, "{lines:?}");
    lock.assert_async().await;
    release.assert_async().await;
}

/// Joe refusing the card means the call never runs and no end ever comes for it: the lock
/// goes back at once.
#[tokio::test]
async fn a_call_joe_refuses_gives_the_lock_back() {
    let rig = Rig::new();
    let mut server = Server::new_async().await;
    let lock = hook(&mut server, "/hooks/commit-lock-request", lock_body(), 200, HOOK_ALLOW, 1).await;
    let _card = daemon_answers(&mut server, json!({"tool_name": "Bash"}), 200, r#"{"behavior":"deny","message":"no"}"#).await;
    let release = hook(&mut server, "/hooks/commit-lock-release", lock_body(), 200, "{}", 1).await;
    let ops = vec![ask(git_call(), offered(), selected("deny"))];
    let (_, lines) = run_hooked(&rig, turn_with(&rig.cwd_str(), ops), port_of(&server), false, &[&user("go")]).await;
    assert_eq!(results(&lines)[0]["is_error"], false, "{lines:?}");
    lock.assert_async().await;
    release.assert_async().await;
}

/// The daemon's deny (another chat is committing, and the two minutes ran out) refuses the
/// call before any card, and there is nothing to give back.
#[tokio::test]
async fn a_lock_the_daemon_denies_refuses_the_call_before_the_card() {
    let rig = Rig::new();
    let mut server = Server::new_async().await;
    let why = "Another Conductor chat session is committing in this project right now.";
    let lock = hook(&mut server, "/hooks/commit-lock-request", lock_body(), 200, &hook_deny(why), 1).await;
    let card = server.mock("POST", "/permissions/request").with_status(200).with_body(ALLOW).expect(0).create_async().await;
    let release = server.mock("POST", "/hooks/commit-lock-release").with_status(200).with_body("{}").expect(0).create_async().await;
    let (_, lines) = run_hooked(&rig, turn_with(&rig.cwd_str(), vec![ask(git_call(), offered(), selected("deny"))]), port_of(&server), false, &[&user("go")]).await;
    assert_eq!(results(&lines)[0]["is_error"], false, "agy must have been answered reject_once: {lines:?}");
    lock.assert_async().await;
    card.assert_async().await;
    release.assert_async().await;
    assert!(note_texts(&lines).iter().any(|n| n.contains(why)), "{lines:?}");
}

/// A shell call that is not git never asks the lock, and one the lock cannot be asked
/// about is refused.
#[tokio::test]
async fn only_git_shell_calls_ask_the_lock_and_an_unreachable_lock_refuses() {
    let rig = Rig::new();
    let mut server = Server::new_async().await;
    let lock = server.mock("POST", "/hooks/commit-lock-request").with_status(200).with_body(HOOK_ALLOW).expect(0).create_async().await;
    let card = daemon_answers(&mut server, json!({"tool_name": "Bash"}), 200, ALLOW).await;
    let (_, lines) = run_hooked(&rig, turn_with(&rig.cwd_str(), vec![ask(bash_call(), offered(), selected("allow"))]), port_of(&server), false, &[&user("go")]).await;
    assert_eq!(results(&lines)[0]["is_error"], false, "{lines:?}");
    lock.assert_async().await;
    card.assert_async().await;

    let rig = Rig::new();
    let mut server = Server::new_async().await;
    let lock = hook(&mut server, "/hooks/commit-lock-request", lock_body(), 500, r#"{"error":"boom"}"#, 1).await;
    let card = server.mock("POST", "/permissions/request").with_status(200).with_body(ALLOW).expect(0).create_async().await;
    let (_, lines) = run_hooked(&rig, turn_with(&rig.cwd_str(), vec![ask(git_call(), offered(), selected("deny"))]), port_of(&server), false, &[&user("go")]).await;
    assert_eq!(results(&lines)[0]["is_error"], false, "agy must have been answered reject_once: {lines:?}");
    lock.assert_async().await;
    card.assert_async().await;
    assert!(note_texts(&lines).iter().any(|n| n.contains("could not be asked")), "{lines:?}");
}
