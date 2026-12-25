//! The five todo tools end to end over a temp store: what a chat sends and what
//! it reads back.

use super::tools::{run, TOOLS, TOOL_CLAIM, TOOL_COMPLETE, TOOL_FILE, TOOL_LIST, TOOL_RELEASE};
use super::{Env, FileStore, Owner};
use serde_json::{json, Value};
use std::time::SystemTime;

fn store() -> (tempfile::TempDir, FileStore) {
    let dir = tempfile::tempdir().unwrap();
    let todos = dir.path().join(".claude").join("todos");
    std::fs::create_dir_all(&todos).unwrap();
    (dir, FileStore::at(todos))
}

fn owner(session: &str) -> Owner {
    Owner { session: session.into(), pid: 4_000_000, start_ticks: Some(1), on_behalf_of: None }
}

fn alive(_pid: u32, _ticks: Option<i64>) -> bool {
    true
}

fn call(s: &FileStore, who: &str, tool: &str, args: Value) -> Value {
    run(tool, &args, s, &owner(who), "pc", &Env { now: SystemTime::now(), alive: &alive, session_live: &|_| false })
}

fn filing(title: &str) -> Value {
    json!({
        "title": title, "kind": "task", "origin": "ai", "summary": "A plain sentence.",
        "sections": [{"heading": "Goal", "body": "Do the thing."}]
    })
}

#[test]
fn the_tool_names_match_the_five_the_schema_lists() {
    assert_eq!(TOOLS, ["file_todo", "claim_todo", "release_todo", "complete_todo", "list_todos"]);
}

#[test]
fn file_then_claim_then_complete_walks_a_todo_through_its_life() {
    let (_d, s) = store();
    let filed = call(&s, "a", TOOL_FILE, filing("Walk the whole life of a todo"));
    assert_eq!(filed["ok"], true, "{filed}");
    let id = filed["id"].as_str().unwrap().to_string();
    assert_eq!(id, "pc-0001");

    let claimed = call(&s, "a", TOOL_CLAIM, json!({"ids": [id]}));
    assert_eq!(claimed["ok"], true, "{claimed}");
    assert_eq!(claimed["results"][0]["kind"], "claimed");

    let done = call(&s, "a", TOOL_COMPLETE, json!({"id": id, "note": "built"}));
    assert_eq!(done["ok"], true, "{done}");
    assert!(!s.claims_dir().join("pc-0001.claim").exists());
    assert!(s.done_dir().read_dir().unwrap().count() == 1);
}

#[test]
fn a_claim_a_peer_holds_makes_the_whole_call_not_ok() {
    let (_d, s) = store();
    call(&s, "a", TOOL_FILE, filing("Two chats never run one todo"));
    assert_eq!(call(&s, "a", TOOL_CLAIM, json!({"ids": ["pc-1"]}))["ok"], true);
    let second = call(&s, "b", TOOL_CLAIM, json!({"id": "pc-1"}));
    assert_eq!(second["ok"], false);
    assert_eq!(second["results"][0]["kind"], "conflict");
}

#[test]
fn claiming_a_todo_this_chat_already_holds_is_ok_not_a_conflict() {
    let (_d, s) = store();
    call(&s, "a", TOOL_FILE, filing("A retried claim is not a conflict"));
    assert_eq!(call(&s, "a", TOOL_CLAIM, json!({"ids": ["pc-1"]}))["ok"], true);
    let again = call(&s, "a", TOOL_CLAIM, json!({"ids": ["pc-1"]}));
    assert_eq!(again["ok"], true, "{again}");
    assert_eq!(call(&s, "b", TOOL_CLAIM, json!({"ids": ["pc-1"]}))["ok"], false);
}

#[test]
fn the_same_chat_on_a_new_process_gets_its_claim_rewritten_with_the_new_pid() {
    let (_d, s) = store();
    call(&s, "a", TOOL_FILE, filing("A resumed chat keeps its claim fresh"));
    call(&s, "a", TOOL_CLAIM, json!({"ids": ["pc-1"]}));
    let resumed = Owner { session: "a".into(), pid: 4_000_001, start_ticks: Some(1), on_behalf_of: None };
    let r = run(TOOL_CLAIM, &json!({"ids": ["pc-1"]}), &s, &resumed, "pc", &Env { now: SystemTime::now(), alive: &alive, session_live: &|_| false });
    assert_eq!(r["ok"], true, "{r}");
    let text = std::fs::read_to_string(s.claims_dir().join("pc-0001.claim")).unwrap();
    assert!(text.contains("4000001"), "{text}");
}

#[test]
fn release_frees_only_the_callers_claim() {
    let (_d, s) = store();
    call(&s, "a", TOOL_FILE, filing("Release is per session"));
    call(&s, "a", TOOL_CLAIM, json!({"ids": ["pc-1"]}));
    let by_peer = call(&s, "b", TOOL_RELEASE, json!({"ids": ["pc-1"]}));
    assert_eq!(by_peer["results"][0]["released"], false);
    assert_eq!(by_peer["ok"], false, "a refused release must not read as success");
    assert!(s.claims_dir().join("pc-0001.claim").exists());
    assert_eq!(call(&s, "a", TOOL_RELEASE, json!({"ids": ["pc-1"]}))["results"][0]["released"], true);
}

#[test]
fn a_filing_missing_its_fields_is_refused_naming_them() {
    let (_d, s) = store();
    let r = call(&s, "a", TOOL_FILE, json!({"title": "Only a title"}));
    assert_eq!(r["ok"], false);
    assert!(r["error"].as_str().unwrap().contains("kind"), "{r}");
}

#[test]
fn a_second_filing_on_the_same_subject_is_refused() {
    let (_d, s) = store();
    let t = "Distinctive zeta omega kappa subject words";
    assert_eq!(call(&s, "a", TOOL_FILE, filing(t))["ok"], true);
    let again = call(&s, "a", TOOL_FILE, filing(t));
    assert_eq!(again["ok"], false);
    assert!(again["error"].as_str().unwrap().contains("duplicate"), "{again}");
}

#[test]
fn calls_missing_their_ids_are_refused_not_run() {
    let (_d, s) = store();
    for tool in [TOOL_CLAIM, TOOL_RELEASE, TOOL_COMPLETE] {
        assert_eq!(call(&s, "a", tool, json!({}))["ok"], false, "{tool}");
    }
    assert_eq!(call(&s, "a", "nope", json!({}))["ok"], false);
}

#[test]
fn list_todos_with_a_guide_returns_the_shipped_prompt_not_a_list() {
    let (_d, s) = store();
    let r = call(&s, "a", TOOL_LIST, json!({"guide": "format"}));
    assert_eq!(r["ok"], true, "{r}");
    assert!(r["text"].as_str().unwrap().contains("**Origin:**"));
    assert!(r.get("todos").is_none());
    let bad = call(&s, "a", TOOL_LIST, json!({"guide": "nope"}));
    assert_eq!(bad["ok"], false);
    assert!(bad["error"].as_str().unwrap().contains("finish, cleanup, create, pickup, format"), "{bad}");
}

fn write(s: &FileStore, name: &str, text: &str) {
    std::fs::write(s.dir().join(name), text).unwrap();
}

#[test]
fn list_filters_by_needs_input_claim_group_and_rating() {
    let (_d, s) = store();
    write(&s, "pc-0001-asks.md", "# Asks\n\n**Type:** task\n**Origin:** ai\n**Summary:** s\n\n## Open questions\n\n- [ ] which way?\n");
    write(&s, "pc-0002-low.md", "<!-- cleanup: last-checked 2026-12-01, complexity=EASY, worth=2 -->\n# Low\n\n**Type:** task\n**Origin:** dev\n**Summary:** s\n");
    write(&s, "pc-0003-held.md", "# Held\n\n**Type:** task\n**Origin:** dev\n**Summary:** s\n");
    write(&s, "PLAN.md", "## Now\n- [ ] pc-0003 - held\n");
    call(&s, "a", TOOL_CLAIM, json!({"ids": ["pc-3"]}));

    let ids = |args: Value| -> Vec<String> {
        let r = call(&s, "a", TOOL_LIST, args);
        assert_eq!(r["ok"], true, "{r}");
        r["todos"].as_array().unwrap().iter().map(|t| t["id"].as_str().unwrap().to_string()).collect()
    };
    assert_eq!(ids(json!({})), ["pc-0001", "pc-0002", "pc-0003"]);
    assert_eq!(ids(json!({"needs_input": true})), ["pc-0001"]);
    assert_eq!(ids(json!({"rated_low": true})), ["pc-0002"]);
    assert_eq!(ids(json!({"claimed": true})), ["pc-0003"]);
    assert_eq!(ids(json!({"claimed": false})), ["pc-0001", "pc-0002"]);
    assert_eq!(ids(json!({"group": "now"})), ["pc-0003"]);
    assert_eq!(ids(json!({"group": "unplanned"})), ["pc-0001", "pc-0002"]);
}
