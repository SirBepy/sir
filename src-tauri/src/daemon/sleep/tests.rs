//! Sleep's decision: the never-touch table, the "cannot compute means hold" cases, and the plan over a queue.

use super::summary::{groups, summary_text};
use super::tick::{answer_message, plan, stamp_already_failed};
use super::*;
use crate::daemon::attention::{AttentionItem, AttentionKind, SourceRef};
use crate::daemon::modes::mode_log::{self, LogRow};
use serde_json::json;

fn stamp() -> Value {
    json!({
        "id": "q1",
        "event": "question-requested",
        "payload": {
            "id": "q1",
            "session_id": "sub1",
            "display_session_id": "main1",
            "seq": 3,
            "questions": [{
                "question": "Is the mode popup good?",
                "header": "Final stamp",
                "multiSelect": false,
                "options": [{"label": "Good", "description": ""}, {"label": "Change something", "description": ""}]
            }],
            "final_stamp": {
                "sub_id": "sub1",
                "facts": {"commits": 2, "uncommitted": 0, "pushed": null, "merged": true, "test": {"state": "passed"}}
            }
        }
    })
}

fn ok_ctx() -> Ctx {
    Ctx { project_allowed: Some(true), release_gate_running: Some(false), same_chat_needs_joe: Some(false), mirrored: false, sub_known: true }
}

fn held(d: Decision) -> String {
    match d {
        Decision::Hold(why) => why,
        Decision::Take { answer } => panic!("taken with {answer:?}, should have been held"),
    }
}

#[test]
fn a_stamp_that_passes_every_check_is_taken_with_good() {
    assert_eq!(decide(&stamp(), &ok_ctx()), Decision::Take { answer: "Good".into() });
}

/// Each row is a card or a state Sleep must never answer. The expected reason is written here, not computed.
#[test]
fn the_never_touch_table_holds_every_one_of_them() {
    type Edit = Box<dyn Fn(&mut Value, &mut Ctx)>;
    let set = |path: &'static str, key: &'static str, value: Value| -> Edit {
        Box::new(move |rec, _| {
            let target = if path.is_empty() { &mut rec["payload"] } else { rec.pointer_mut(path).unwrap() };
            target[key] = value.clone();
        })
    };
    let question = |text: &'static str| -> Edit { Box::new(move |rec, _| rec["payload"]["questions"][0]["question"] = json!(text)) };
    let table: Vec<(&str, Edit, &str)> = vec![
        ("a permission card", Box::new(|rec, _| rec["event"] = json!("permission-requested")), "only a question"),
        ("a secret request", Box::new(|rec, _| rec["event"] = json!("secret-requested")), "only a question"),
        ("a project_mcp approval (a permission card)", Box::new(|rec, _| { rec["event"] = json!("permission-requested"); rec["payload"]["tool_name"] = json!("mcp__cc_conductor__project_mcp"); }), "only a question"),
        ("a tiny yes/no", set("", "tiny", json!(true)), "does not know (tiny)"),
        ("a quiet card", set("", "quiet", json!(true)), "does not know (quiet)"),
        ("a card the daemon raised itself (a refused merge, a stuck sub)", set("", "daemon_card", json!(true)), "does not know (daemon_card)"),
        ("a broker api_card approval", set("", "card_kind", json!("broker_card")), "does not know (card_kind)"),
        ("a clarify card", set("", "clarify_thread", json!([])), "does not know (clarify_thread)"),
        ("a card that replaces another", set("", "replaces", json!("old")), "does not know (replaces)"),
        ("a typed-quote card", set("", "quote", json!({"text": "x"})), "does not know (quote)"),
        ("a brain card", set("", "brain_card", json!("card-1")), "does not know (brain_card)"),
        ("a question with no final stamp", Box::new(|rec, _| { rec["payload"].as_object_mut().unwrap().remove("final_stamp"); }), "not a final stamp"),
        ("a stamp about a push", question("Push the branch to origin?"), "push the"),
        ("a stamp about a release", question("Ship this in the next release?"), "release"),
        ("a stamp about billing", question("Does the billing change look right?"), "billing"),
        ("a stamp about sending to a person", question("Send the draft to Stevan?"), "send the"),
        ("a stamp about deleting", question("Delete the old files?"), "delete"),
        ("a stamp about a version bump", question("Bump the version?"), "bump"),
        ("two questions", Box::new(|rec, _| { let q = rec["payload"]["questions"][0].clone(); rec["payload"]["questions"] = json!([q.clone(), q]); }), "exactly one question"),
        ("a multi-select question", set("/payload/questions/0", "multiSelect", json!(true)), "one choice"),
        ("no option labelled Good", Box::new(|rec, _| rec["payload"]["questions"][0]["options"] = json!([{"label": "Yes"}, {"label": "No"}])), "labelled exactly"),
        ("two options labelled Good", Box::new(|rec, _| rec["payload"]["questions"][0]["options"] = json!([{"label": "Good"}, {"label": "Good"}])), "labelled exactly"),
        ("a peer machine's chat", Box::new(|_, ctx| ctx.mirrored = true), "paired machine"),
        ("an asker that is not a known sub", Box::new(|_, ctx| ctx.sub_known = false), "not one this machine runs"),
        ("an asker that differs from the stamp's sub", set("", "session_id", json!("someone-else")), "not one this machine runs"),
        ("a project that did not allow stamps", Box::new(|_, ctx| ctx.project_allowed = Some(false)), "does not allow"),
        ("a release gate running", Box::new(|_, ctx| ctx.release_gate_running = Some(true)), "release gate is running"),
        ("a draft or only-you step in the same chat", Box::new(|_, ctx| ctx.same_chat_needs_joe = Some(true)), "only Joe's"),
        ("an unmerged sub", set("/payload/final_stamp/facts", "merged", json!(false)), "not merged"),
        ("an unpushed sub", set("/payload/final_stamp/facts", "pushed", json!(false)), "not pushed"),
        ("uncommitted work", set("/payload/final_stamp/facts", "uncommitted", json!(2)), "uncommitted work"),
        ("a failed test run", set("/payload/final_stamp/facts", "test", json!({"state": "failed"})), "test run failed"),
    ];
    for (name, edit, reason) in table {
        let (mut rec, mut ctx) = (stamp(), ok_ctx());
        edit(&mut rec, &mut ctx);
        let Decision::Hold(why) = decide(&rec, &ctx) else { panic!("{name} was taken, it must be held") };
        assert!(why.contains(reason), "{name}: held for {why:?}, expected a reason naming {reason:?}");
    }
}

/// A value the daemon could not compute is a hold, never a take.
#[test]
fn a_value_that_cannot_be_computed_holds() {
    type Edit = Box<dyn Fn(&mut Value, &mut Ctx)>;
    let cases: Vec<(&str, Edit)> = vec![
        ("project tag unknown", Box::new(|_, c| c.project_allowed = None)),
        ("release gate unknown", Box::new(|_, c| c.release_gate_running = None)),
        ("queue unreadable", Box::new(|_, c| c.same_chat_needs_joe = None)),
        ("uncommitted unknown", Box::new(|r, _| r["payload"]["final_stamp"]["facts"]["uncommitted"] = json!(null))),
        ("no facts at all", Box::new(|r, _| r["payload"]["final_stamp"]["facts"] = json!(null))),
        ("no card id", Box::new(|r, _| r["id"] = json!(""))),
        ("an id that differs from the payload's", Box::new(|r, _| r["payload"]["id"] = json!("other"))),
        ("no questions", Box::new(|r, _| r["payload"]["questions"] = json!(null))),
    ];
    for (name, edit) in cases {
        let (mut rec, mut ctx) = (stamp(), ok_ctx());
        edit(&mut rec, &mut ctx);
        assert!(matches!(decide(&rec, &ctx), Decision::Hold(_)), "{name} must hold");
    }
}

fn item(chat: &str, topic: &str, kind: AttentionKind, source: &str, id: &str) -> AttentionItem {
    AttentionItem {
        id: format!("{chat}/{topic}"),
        chat_id: chat.into(),
        project_id: "p1".into(),
        topic: topic.into(),
        kind,
        at_ms: 0,
        age_ms: 0,
        title: "t".into(),
        text: String::new(),
        writer: None,
        source: SourceRef { source: source.into(), id: id.into() },
        rank: 1,
        rank_reason: String::new(),
        focus: false,
    }
}

fn sub_row() -> crate::types::Instance {
    let mut i: crate::types::Instance = serde_json::from_str(
        r#"{"session_id":"sub1","pid":1,"cwd":"C:/x","project_id":"p1","kind":"external","started_at":"2026-12-23T10:00:00Z"}"#,
    )
    .unwrap();
    i.subchat_of = Some("main1".into());
    i
}

fn settings_allowing(project: &str) -> crate::types::Settings {
    let mut s = crate::types::Settings::default();
    s.attention.sleep_stamp_projects = vec![project.to_string()];
    s
}

#[test]
fn the_plan_takes_only_the_question_the_project_allowed_and_holds_every_other_kind() {
    let items = vec![
        item("main1", "prompt:q1", AttentionKind::Question, "prompt", "q1"),
        item("main1", "prompt:perm", AttentionKind::Permission, "prompt", "perm"),
        item("main2", "reminder:r", AttentionKind::Reminder, "reminder", "r"),
    ];
    let prompts = vec![stamp(), json!({"id": "perm", "event": "permission-requested", "payload": {"id": "perm", "session_id": "sub1"}})];
    let planned = plan(&items, &prompts, &[sub_row()], &settings_allowing("p1"), &|_| false);
    assert_eq!(planned[0].decision, Decision::Take { answer: "Good".into() });
    assert!(matches!(planned[1].decision, Decision::Hold(_)), "a permission waits for Joe");
    assert!(matches!(planned[2].decision, Decision::Hold(_)), "a reminder waits for Joe");
    // The same stamp in a project Joe never allowed stays held.
    let off = plan(&items, &prompts, &[sub_row()], &crate::types::Settings::default(), &|_| false);
    assert!(held(off[0].decision.clone()).contains("does not allow"));
    // A running release gate in the project holds it.
    let gated = plan(&items, &prompts, &[sub_row()], &settings_allowing("p1"), &|p| p == "p1");
    assert!(held(gated[0].decision.clone()).contains("release gate"));
    // A draft in the same chat holds it (the same job has a step only Joe can do).
    let mut with_draft = items.clone();
    with_draft.push(item("main1", "draft:d", AttentionKind::Draft, "draft", "d"));
    let drafted = plan(&with_draft, &prompts, &[sub_row()], &settings_allowing("p1"), &|_| false);
    assert!(held(drafted[0].decision.clone()).contains("only Joe's"));
    // A stamp whose sub is not in the registry is held.
    let ghost = plan(&items, &prompts, &[], &settings_allowing("p1"), &|_| false);
    assert!(matches!(ghost[0].decision, Decision::Hold(_)));
}

#[test]
fn the_answer_the_sub_reads_is_the_one_a_card_answer_would_send() {
    let m = answer_message("q1", "Is it good?", "Good");
    assert!(m.starts_with("<auq-answer id=\"q1\"/>User answered the question(s):\nQ: Is it good?\nA: Good"), "{m}");
    assert!(m.contains("Sleep"), "the sub is told who answered");
}

fn row(kind: &str, chat: &str, title: &str) -> LogRow {
    LogRow { id: format!("{kind}-{chat}-{title}"), kind: kind.into(), chat_id: chat.into(), title: title.into(), ..Default::default() }
}

#[test]
fn the_morning_summary_groups_by_chat_and_skips_a_chat_where_nothing_was_taken() {
    let rows = vec![
        row(mode_log::STAMP_TAKEN, "main1", "Jarvis S2"),
        row(mode_log::HELD, "main1", "x"),
        row(mode_log::HELD, "main1", "y"),
        row(mode_log::HELD, "main2", "z"),
        row(mode_log::MODE_STARTED, "", ""),
        LogRow { undone: true, ..row(mode_log::STAMP_TAKEN, "main3", "old") },
        LogRow { summarised: true, ..row(mode_log::STAMP_TAKEN, "main4", "read") },
    ];
    let g = groups(&rows);
    assert_eq!(g.len(), 1, "main2 only waited, main3 was undone, main4 was read");
    assert_eq!(g[0].chat_id, "main1");
    assert_eq!(g[0].waited, 2);
    assert_eq!(summary_text(&g[0]), "Sleep answered 1 final stamp with Good: Jarvis S2. 2 other cards waited for you.");
}

#[test]
fn a_card_that_failed_to_answer_once_is_not_tried_again_the_same_night() {
    let items = vec![item("main1", "prompt:q1", AttentionKind::Question, "prompt", "q1")];
    let planned = plan(&items, &[stamp()], &[sub_row()], &settings_allowing("p1"), &|_| false);
    assert!(matches!(planned[0].decision, Decision::Take { .. }));
    let failed = |run: &str, prompt: &str| LogRow { run: run.into(), prompt_id: prompt.into(), ..row(mode_log::STAMP_FAILED, "main1", "t") };
    assert!(!stamp_already_failed(&[], "night1", &planned[0]), "nothing failed yet");
    assert!(stamp_already_failed(&[failed("night1", "q1")], "night1", &planned[0]));
    assert!(!stamp_already_failed(&[failed("night0", "q1")], "night1", &planned[0]), "an earlier night's failure does not count");
    assert!(!stamp_already_failed(&[failed("night1", "q2")], "night1", &planned[0]), "another card's failure does not count");
}

#[test]
fn a_stamp_that_could_not_reach_its_sub_is_named_in_the_summary() {
    let g = groups(&[row(mode_log::STAMP_FAILED, "main1", "Gem G3a")]);
    assert_eq!(g.len(), 1);
    assert!(summary_text(&g[0]).contains("Could not finish Gem G3a"));
}
