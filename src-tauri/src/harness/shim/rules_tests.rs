//! Round H1: Joe's hook rules inside a Gemini chat. The hooks are real shell scripts the shim
//! runs through `harness::rules`; the daemon is a `mockito` server standing in for
//! `/permissions/request` (its `expect(0)` is the proof a refused call never reached Joe's card);
//! agy is the scenario fake, which fails its prompt step when the shim's answer or the prompt
//! text is not the one written here. Declared inside `tests.rs` (`#[path]`) to share its rig.

use mockito::Server;
use serde_json::{json, Value};

use super::permission_tests::{daemon_answers, note_texts, offered, port_of, selected, turn_with, PortFn};
use super::*;
use crate::harness::hub::catalog::{classify, NO_PUSH_REMEDY};
use crate::harness::hub::Tokens;
use crate::harness::rules::{Rules, RunCtx};
use crate::harness::shim::hooks::{frame_context, HookBridge};

const ALLOW: &str = r#"{"behavior":"allow","updatedInput":{}}"#;

/// The "Rules in force" section a chat with no `settings.json` of its own is told: the shim's
/// own `no-push` rule is always there.
pub(super) fn in_force_text(rig: &Rig) -> String {
    let ctx = RunCtx { session_id: "cc-chat".into(), cwd: rig.cwd_str(), transcript: String::new(), source: "startup" };
    Rules::open(rig.home.path(), rig.cfg.path(), rig.hub.path(), ctx).rules_in_force()
}

/// A catalog text as the chat is told it: the hub's tokens resolved for this rig.
fn told(rig: &Rig, text: &str) -> String {
    Tokens::new(&rig.hub.path().to_string_lossy(), &rig.home.path().join(".claude").join("skills").to_string_lossy(), "antigravity").resolve(text)
}

/// Joe's hooks for the rig: (event, matcher, script stem, script body). The stem picks the
/// catalog row, the scripts run in the chat's folder, and the account gets a Claude Code home
/// so the hooks that read one run.
fn install(rig: &Rig, hooks: &[(&str, Option<&str>, &str, &str)]) {
    std::fs::create_dir_all(rig.home.path().join(".claude")).unwrap();
    let dir = rig.cfg.path().join("hooks");
    std::fs::create_dir_all(&dir).unwrap();
    let mut events = serde_json::Map::new();
    for (event, matcher, stem, body) in hooks {
        let path = dir.join(format!("{stem}.sh"));
        std::fs::write(&path, body).unwrap();
        let command = format!("bash \"{}\"", path.to_string_lossy().replace('\\', "/"));
        let mut group = json!({"hooks": [{"type": "command", "command": command, "timeout": 20}]});
        if let Some(m) = matcher {
            group["matcher"] = json!(m);
        }
        events.entry(event.to_string()).or_insert_with(|| json!([])).as_array_mut().unwrap().push(group);
    }
    std::fs::write(rig.cfg.path().join("settings.json"), json!({"hooks": events}).to_string()).unwrap();
}

async fn run_rules(rig: &Rig, steps: Value, port: PortFn, input: &[&str]) -> (i32, Vec<Value>) {
    let mut env = rig.env(steps);
    env.daemon_port = port;
    let stdin = input.iter().map(|l| format!("{l}\n")).collect::<String>().into_bytes();
    rig.run_env(new_args(), env, stdin).await
}

fn bash(id: &str, command: &str) -> Value {
    json!({"sessionUpdate": "tool_call", "toolCallId": id, "title": command, "kind": "execute", "status": "pending",
           "rawInput": {"CommandLine": command, "toolSummary": "run it"}})
}

fn permission(request_id: u64, call: Value, expect: Value) -> Value {
    json!({"op": "permission", "id": request_id, "tool_call": call, "options": offered(), "expect_outcome": expect})
}

fn call_update(status: &str, output: &str) -> Value {
    json!({"op": "update", "update": {"sessionUpdate": "tool_call_update", "toolCallId": "c1", "status": status, "kind": "execute",
           "title": "echo hi", "rawOutput": output}})
}

fn call_started() -> Value {
    json!({"op": "update", "update": {"sessionUpdate": "tool_call", "toolCallId": "c1", "title": "echo hi", "kind": "execute",
           "status": "in_progress", "rawInput": {"CommandLine": "echo hi", "toolSummary": "run it"}}})
}

fn no_daemon() -> PortFn {
    Arc::new(|| None)
}

fn read(rig: &Rig, file: &str) -> String {
    std::fs::read_to_string(rig.cwd.path().join(file)).unwrap_or_default()
}

// ---- the system prompt -------------------------------------------------------------------------

/// agy's refusal carries no reason, so the model learns the rules before it tries: the section
/// is in the session's system prompt, built from the hooks that really run in this chat.
#[tokio::test]
async fn a_new_chat_is_told_the_rules_that_will_be_checked_and_only_those() {
    let rig = Rig::new();
    install(&rig, &[("PreToolUse", Some("Bash"), "dev-server-guard", "exit 0"), ("PreToolUse", Some("Bash"), "pr-guard", "exit 0")]);
    let text = in_force_text(&rig);
    assert!(text.starts_with("# Rules in force"), "{text}");
    assert!(text.contains("Do not start a dev server"), "a hook that runs here is told: {text}");
    assert!(text.contains(&told(&rig, NO_PUSH_REMEDY)), "{text}");

    let append = format!("{text}\n\n{HARNESS_NOTE}");
    let mut steps = init_steps();
    steps.push(json!({"expect": "session/new",
        "expect_params": {"cwd": rig.cwd_str(), "_meta": {"antigravity": {"systemPrompt": {"append": append}}}},
        "reply": {"sessionId": "agy-1", "configOptions": config_options()}}));
    steps.extend(set_steps());
    steps.push(prompt_step("hello", vec![chunk("ok")], end_turn()));
    let (code, lines) = rig.run(new_args(), json!(steps), &[&user("hello")]).await;
    assert_eq!(code, 0, "{lines:?}");
    assert_eq!(results(&lines)[0]["is_error"], false, "the session must have opened with the rules text: {lines:?}");
}

// ---- a call a rule refuses -----------------------------------------------------------------------

/// A raw `git push` is refused with agy's reject option, never reaches Joe's card or the daemon,
/// is noted in the log, and the model is told why in the turn's one follow-up prompt.
#[tokio::test]
async fn a_raw_git_push_is_refused_without_asking_joe_and_the_model_is_told_why() {
    let rig = Rig::new();
    let mut server = Server::new_async().await;
    let asked = server.mock("POST", "/permissions/request").with_status(200).with_body(ALLOW).expect(0).create_async().await;
    // A refused call must not reach the commit lock either: the lock answers "allow" here, so a
    // refusal that fell through to it (and then the card) would be seen as a hit, not hidden by
    // an unanswered route that happens to refuse by itself.
    let lock = server
        .mock("POST", "/hooks/commit-lock-request")
        .with_status(200)
        .with_body(r#"{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"}}"#)
        .expect(0)
        .create_async()
        .await;
    let ops = vec![permission(7, bash("c1", "git push origin master"), selected("deny"))];
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(prompt_step("go", ops, end_turn()));
    let follow_up = format!(
        "Conductor refused these tool calls this turn. Follow what each says and try again only if the task still needs it:\n\
         Bash was refused: git push is refused in this chat. Commit your own files through the commit script and stop there: Joe pushes.\n\
         What to do instead: {}",
        told(&rig, NO_PUSH_REMEDY)
    );
    steps.push(prompt_step(&follow_up, vec![chunk("understood")], end_turn()));
    let (code, lines) = run_rules(&rig, json!(steps), port_of(&server), &[&user("go")]).await;
    assert_eq!(code, 0, "{lines:?}");
    let r = results(&lines);
    assert_eq!((r.len(), r[0]["is_error"].clone(), r[0]["result"].clone()), (1, json!(false), json!("understood")), "{lines:?}");
    asked.assert_async().await;
    lock.assert_async().await;
    assert!(note_texts(&lines).iter().any(|n| n.contains("Bash was refused by a rule: git push is refused")), "{:?}", note_texts(&lines));
}

/// The commit path: a raw commit meets the guard Joe wrote, a commit made by the commit script
/// does not (a script run is not a landing command), so a Gemini sub can commit.
#[tokio::test]
async fn a_raw_commit_is_refused_and_the_commit_script_goes_through_to_joes_card() {
    let rig = Rig::new();
    let guard = "p=$(cat); case \"$p\" in *commit-pathspec.sh*) exit 0;; *'git commit'*) echo 'raw commit refused' >&2; exit 2;; esac";
    install(&rig, &[("PreToolUse", Some("Bash"), "commit-guard", guard)]);
    let mut server = Server::new_async().await;
    let script = "bash /h/scripts/commit-pathspec.sh --expect-branch sub/x -m 'FIX: a' -- a.rs";
    let m = daemon_answers(&mut server, json!({"tool_name": "Bash", "input": {"command": script}}), 200, ALLOW).await;
    let ops = vec![permission(7, bash("c1", "git commit -am 'x'"), selected("deny")), permission(8, bash("c2", script), selected("allow"))];
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(prompt_step("go", ops, end_turn()));
    let remedy = told(&rig, classify("commit-guard", "PreToolUse").unwrap().remedy.unwrap());
    let follow_up = format!(
        "Conductor refused these tool calls this turn. Follow what each says and try again only if the task still needs it:\n\
         Bash was refused: raw commit refused\nWhat to do instead: {remedy}"
    );
    steps.push(prompt_step(&follow_up, vec![chunk("ok")], end_turn()));
    let (code, lines) = run_rules(&rig, json!(steps), port_of(&server), &[&user("go")]).await;
    assert_eq!(code, 0, "{lines:?}");
    assert_eq!(results(&lines)[0]["is_error"], false, "{lines:?}");
    m.assert_async().await;
}

/// A hook that asks wants Joe to see the call, even one the app pre-trusts (which asks no card otherwise).
#[tokio::test]
async fn a_hook_that_asks_puts_even_a_pretrusted_call_on_joes_card() {
    let rig = Rig::new();
    let ask = r#"cat >/dev/null; echo '{"hookSpecificOutput":{"permissionDecision":"ask","permissionDecisionReason":"look at this"}}'"#;
    install(&rig, &[("PreToolUse", Some("mcp__cc_conductor__.*"), "destructive-command-guard", ask)]);
    let mut server = Server::new_async().await;
    let m = daemon_answers(&mut server, json!({"tool_name": "mcp__cc_conductor__ask_user_question"}), 200, ALLOW).await;
    let call = json!({"sessionUpdate": "tool_call", "toolCallId": "m1", "name": "mcp_cc_conductor_ask_user_question",
                      "title": "mcp_cc_conductor_ask_user_question", "kind": "other", "status": "pending", "rawInput": {}});
    let ops = vec![permission(7, call, selected("allow"))];
    let (code, lines) = run_rules(&rig, turn_with(&rig.cwd_str(), ops), port_of(&server), &[&user("go")]).await;
    assert_eq!(code, 0, "{lines:?}");
    assert_eq!(results(&lines)[0]["is_error"], false, "{lines:?}");
    m.assert_async().await;
    assert!(note_texts(&lines).iter().any(|n| n.contains("a rule asks Joe first: look at this")), "{:?}", note_texts(&lines));
}

// ---- after the call, at the prompt and at the stop -----------------------------------------------

#[tokio::test]
async fn an_after_tool_hook_runs_for_a_call_that_worked_and_not_for_one_that_failed() {
    for (status, ran) in [("completed", true), ("failed", false)] {
        let rig = Rig::new();
        install(&rig, &[("PostToolUse", Some("Bash"), "testing-floor-flag", "cat > post.json")]);
        let mut server = Server::new_async().await;
        let m = daemon_answers(&mut server, json!({"tool_name": "Bash"}), 200, ALLOW).await;
        let ops = vec![call_started(), permission(7, bash("c1", "echo hi"), selected("allow")), call_update(status, "hi\n")];
        let (code, lines) = run_rules(&rig, turn_with(&rig.cwd_str(), ops), port_of(&server), &[&user("go")]).await;
        assert_eq!(code, 0, "{status}: {lines:?}");
        m.assert_async().await;
        let post = read(&rig, "post.json");
        assert_eq!(!post.is_empty(), ran, "{status}: {post}");
        if ran {
            let v: Value = serde_json::from_str(&post).unwrap();
            assert_eq!((v["tool_name"].as_str(), v["tool_response"]["output"].as_str()), (Some("Bash"), Some("hi\n")), "{post}");
            assert_eq!(v["tool_input"]["command"], "echo hi", "{post}");
        }
    }
}

/// Joe's startup hooks speak once, before the first prompt; his prompt hooks speak before every
/// prompt; both are framed as data, in front of the daemon's own, and none is history.
#[tokio::test]
async fn startup_and_prompt_hooks_go_in_front_of_the_prompt_as_framed_data_and_stay_out_of_the_transcript() {
    let rig = Rig::new();
    install(
        &rig,
        &[
            ("SessionStart", None, "lessons-index", "cat >/dev/null; echo 'lessons: be kind'"),
            ("UserPromptSubmit", None, "flagged-skill-mention", "cat >/dev/null; echo 'flagged: x'"),
        ],
    );
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(prompt_step(&format!("{}\n\ngo", frame_context("lessons: be kind\n\nflagged: x")), vec![chunk("one")], end_turn()));
    steps.push(prompt_step(&format!("{}\n\nagain", frame_context("flagged: x")), vec![chunk("two")], end_turn()));
    let (code, lines) = run_rules(&rig, json!(steps), no_daemon(), &[&user("go"), &user("again")]).await;
    assert_eq!(code, 0, "{lines:?}");
    let r = results(&lines);
    assert!(r.len() == 2 && r.iter().all(|l| l["is_error"] == false), "agy must have been sent the framed prompt each time: {lines:?}");
    let transcript = std::fs::read_to_string(rig.transcript_path("sess-1")).unwrap();
    assert!(!transcript.contains("lessons: be kind") && !transcript.contains("flagged: x"), "context must not be history: {transcript}");
}

/// Joe's Stop hook blocks, and the reason is the turn's one follow-up prompt; the Stop after it is
/// told so (`stop_hook_active`) and its answer is not read.
#[tokio::test]
async fn a_stop_hook_of_joes_blocks_the_turns_end_once() {
    let rig = Rig::new();
    let stop = r#"cat >> stops.log; echo >> stops.log; echo '{"decision":"block","reason":"run the checks"}'"#;
    install(&rig, &[("Stop", None, "testing-floor-guard", stop)]);
    let mut steps = new_steps(&rig.cwd_str());
    steps.push(prompt_step("go", vec![chunk("first")], end_turn()));
    steps.push(prompt_step(&HookBridge::stop_feedback("run the checks"), vec![chunk("second")], end_turn()));
    let (code, lines) = run_rules(&rig, json!(steps), no_daemon(), &[&user("go")]).await;
    assert_eq!(code, 0, "{lines:?}");
    let r = results(&lines);
    assert_eq!((r.len(), r[0]["result"].clone(), r[0]["is_error"].clone()), (1, json!("second"), json!(false)), "{lines:?}");
    let log = read(&rig, "stops.log");
    let payloads: Vec<Value> = log.lines().filter(|l| !l.is_empty()).map(|l| serde_json::from_str(l).unwrap()).collect();
    assert_eq!(payloads.len(), 2, "{log}");
    assert_eq!((payloads[0]["stop_hook_active"].as_bool(), payloads[1]["stop_hook_active"].as_bool()), (Some(false), Some(true)));
    assert_eq!(payloads[0]["last_assistant_message"], "first");
}

// ---- the follow-up prompt ------------------------------------------------------------------------

#[test]
fn the_follow_up_is_the_daemons_stop_text_byte_for_byte_when_only_the_daemon_blocks() {
    let f = crate::harness::shim::follow_up_prompt;
    assert_eq!(f(Some("call report_turn_status first".into()), None, &[]), Some(HookBridge::stop_feedback("call report_turn_status first")));
    assert_eq!(f(None, None, &[]), None);
    assert_eq!(f(None, Some("run the checks".into()), &[]), Some(HookBridge::stop_feedback("run the checks")));
    assert_eq!(f(Some("a".into()), Some("b".into()), &[]), Some(HookBridge::stop_feedback("a\nb")));
    let both = f(Some("a".into()), None, &["Bash was refused: x".into()]).unwrap();
    assert!(both.starts_with(&HookBridge::stop_feedback("a")) && both.ends_with("Bash was refused: x"), "{both}");
    let refused = f(None, None, &["one".into(), "two".into()]).unwrap();
    assert!(refused.starts_with("Conductor refused these tool calls this turn.") && refused.ends_with("one\ntwo"), "{refused}");
}
