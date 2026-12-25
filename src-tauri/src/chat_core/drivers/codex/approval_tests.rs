//! The approval relay: what each of Codex's three requests is shown as, and that only a card
//! answered `allow` ever accepts.

use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::*;
use crate::chat_core::policy::open_rules;

#[derive(Clone, Default)]
struct Stub {
    guard_refusal: Arc<Mutex<Option<String>>>,
    lock_refusal: Arc<Mutex<Option<String>>>,
    /// What the card answers; `None` is a relay that cannot be reached.
    card: Arc<Mutex<Option<Value>>>,
    asked: Arc<Mutex<Vec<(String, Value)>>>,
    released: Arc<Mutex<Vec<String>>>,
}

impl Stub {
    fn answering(v: Value) -> Stub {
        let s = Stub::default();
        *s.card.lock().unwrap() = Some(v);
        s
    }
}

impl TurnHooks for Stub {
    async fn guard(&self, tool: &str, input: &Value, _call_id: &str) -> Result<(), String> {
        self.asked.lock().unwrap().push((format!("guard:{tool}"), input.clone()));
        self.guard_refusal.lock().unwrap().clone().map_or(Ok(()), Err)
    }
    async fn commit_lock(&self, tool: &str, input: &Value, _call_id: &str) -> Result<(), String> {
        self.asked.lock().unwrap().push((format!("lock:{tool}"), input.clone()));
        self.lock_refusal.lock().unwrap().clone().map_or(Ok(()), Err)
    }
    async fn release(&self, call_id: &str) {
        self.released.lock().unwrap().push(call_id.to_string());
    }
    async fn release_all(&self) {}
    async fn permission(&self, tool: &str, input: &Value) -> Result<Value, String> {
        self.asked.lock().unwrap().push((format!("card:{tool}"), input.clone()));
        self.card.lock().unwrap().clone().ok_or_else(|| NO_PORT.to_string())
    }
    async fn riders(&self, _prompt: &str) -> Option<String> {
        None
    }
    async fn stop(&self, _active: bool) -> Option<String> {
        None
    }
    async fn session_end(&self) {}
}

fn relay(stub: &Stub) -> (CodexRelay<Stub>, tokio::sync::mpsc::UnboundedReceiver<String>, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let rules = open_rules(dir.path(), dir.path(), dir.path(), "s", "/w", "/t", false);
    let (notes, rx) = tokio::sync::mpsc::unbounded_channel();
    (CodexRelay { notes, hooks: stub.clone(), rules, refusals: Arc::default() }, rx, dir)
}

fn command_request(command: &str) -> ApprovalRequest {
    ApprovalRequest::parse(
        json!(7),
        ApprovalKind::Command,
        json!({"threadId": "t", "turnId": "u", "itemId": "c1", "command": command, "cwd": "/w", "reason": "needs the network"}),
    )
}

fn patch_request(item: Option<Value>) -> ApprovalRequest {
    let mut req = ApprovalRequest::parse(json!(8), ApprovalKind::FileChange, json!({"threadId": "t", "turnId": "u", "itemId": "p1", "reason": "edit", "grantRoot": "/w"}));
    req.item = item;
    req
}

fn patch_item(kinds: &[(&str, &str)]) -> Value {
    let changes: Vec<Value> = kinds.iter().map(|(path, kind)| json!({"path": path, "kind": {"type": kind}, "diff": format!("diff of {path}")})).collect();
    json!({"type": "fileChange", "id": "p1", "changes": changes, "status": "inProgress"})
}

// ---- the shell wrapper -----------------------------------------------------------------

#[test]
fn the_shell_wrapper_codex_puts_around_a_command_is_taken_off() {
    for (wrapped, want) in [
        ("/bin/bash -lc \"git push origin main\"", "git push origin main"),
        ("bash -lc 'git status'", "git status"),
        ("/usr/bin/zsh -c ls -la", "ls -la"),
        ("\"C:\\Program Files\\PowerShell\\7\\pwsh.exe\" -Command 'git commit -m x'", "git commit -m x"),
        ("powershell.exe -NoProfile -Command \"Get-ChildItem\"", "Get-ChildItem"),
        ("C:\\Windows\\System32\\cmd.exe /c dir", "dir"),
    ] {
        assert_eq!(unwrap_shell(wrapped), want, "{wrapped}");
    }
}

#[test]
fn a_body_of_several_quoted_words_is_not_unquoted_as_one() {
    assert_eq!(unwrap_shell("bash -lc \"a\" \"b\""), "\"a\" \"b\"");
    assert_eq!(unwrap_shell("bash -lc 'echo \"hi\"'"), "echo \"hi\"");
}

/// pc-2042 item 2: Codex quotes a bash body with escapes, so the escaped quote inside used to keep
/// the outer pair on and the commit lock read `"git commit ...` (no `git ` prefix, no lock).
#[test]
fn a_bash_body_with_escaped_or_glued_quotes_is_read_as_the_shell_reads_it() {
    for (wrapped, want) in [
        ("/bin/bash -lc \"git commit -m \\\"x\\\"\"", "git commit -m \"x\""),
        ("bash -lc 'git commit -m '\"'\"'x'\"'\"''", "git commit -m 'x'"),
        ("bash -lc \"echo \\$HOME \\\\ \\n\"", "echo $HOME \\ \\n"),
        // A quote that never closes is shown as it came, never half read.
        ("bash -lc \"git push", "\"git push"),
    ] {
        assert_eq!(unwrap_shell(wrapped), want, "{wrapped}");
    }
}

#[tokio::test]
async fn the_commit_lock_sees_git_commit_through_an_escaped_bash_body() {
    let stub = Stub::answering(json!({"behavior": "allow"}));
    let (relay, _notes, _dir) = relay(&stub);
    relay.decide(command_request("/bin/bash -lc \"git commit -m \\\"x\\\"\"")).await;
    let lock_saw = stub.asked.lock().unwrap().iter().find(|(k, _)| k == "lock:Bash").map(|(_, v)| v["command"].clone());
    assert_eq!(lock_saw, Some(json!("git commit -m \"x\"")));
}

#[test]
fn a_command_that_is_not_a_shell_wrapper_is_left_whole() {
    for plain in ["git status", "node build.js --lc", "bash script.sh", "pwsh -File x.ps1", "  git log  "] {
        assert_eq!(unwrap_shell(plain), plain.trim(), "{plain}");
    }
}

// ---- what a request is shown as ----------------------------------------------------------

#[test]
fn a_command_request_is_a_bash_call_with_the_wrapper_off_and_the_reason_as_its_description() {
    let m = map_request(&command_request("/bin/bash -lc \"git push\"")).unwrap();
    assert_eq!(m, Mapped { name: "Bash".to_string(), input: json!({"command": "git push", "description": "needs the network"}) });
    // The command may come from the item when the request names none.
    let mut req = command_request("");
    req.params.as_object_mut().unwrap().remove("command");
    req.item = Some(json!({"command": "ls"}));
    assert_eq!(map_request(&req).unwrap().input["command"], "ls");
    assert_eq!(map_request(&command_request("   ")), None, "nothing to judge");
}

#[test]
fn a_patch_request_is_a_write_for_an_added_file_and_an_edit_otherwise_with_every_path_listed() {
    let add = map_request(&patch_request(Some(patch_item(&[("/w/a.txt", "add")])))).unwrap();
    assert_eq!((add.name.as_str(), add.input["file_path"].as_str(), add.input["content"].as_str()), ("Write", Some("/w/a.txt"), Some("diff of /w/a.txt")));
    let edit = map_request(&patch_request(Some(patch_item(&[("/w/b.txt", "update"), ("/w/c.txt", "delete")])))).unwrap();
    assert_eq!((edit.name.as_str(), edit.input["file_path"].as_str()), ("Edit", Some("/w/b.txt")));
    assert_eq!(edit.input["files"], json!(["/w/b.txt", "/w/c.txt"]));
    let unseen = map_request(&patch_request(None)).unwrap();
    assert_eq!((unseen.name.as_str(), unseen.input["file_path"].as_str()), ("Edit", Some("/w")));
}

#[test]
fn a_permissions_request_is_its_own_tool_with_what_it_asks_for() {
    let req = ApprovalRequest::parse(json!(9), ApprovalKind::Permissions, json!({"itemId": "q1", "cwd": "/w", "reason": "net", "permissions": {"network": {"enabled": true}}}));
    let m = map_request(&req).unwrap();
    assert_eq!(m.name, "RequestPermissions");
    assert_eq!(m.input["permissions"], json!({"network": {"enabled": true}}));
}

// ---- the decision --------------------------------------------------------------------------

#[tokio::test]
async fn a_card_answered_allow_accepts_after_the_guard_and_the_lock_were_asked_in_that_order() {
    let stub = Stub::answering(json!({"behavior": "allow"}));
    let (relay, _notes, _dir) = relay(&stub);
    assert_eq!(relay.decide(command_request("bash -lc 'git commit -m x'")).await, ApprovalDecision::Accept);
    let asked: Vec<String> = stub.asked.lock().unwrap().iter().map(|(k, _)| k.clone()).collect();
    assert_eq!(asked, ["guard:Bash", "lock:Bash", "card:Bash"]);
    let seen = stub.asked.lock().unwrap()[1].1.clone();
    assert_eq!(seen["command"], "git commit -m x", "the lock reads the command, not the wrapper");
    assert!(stub.released.lock().unwrap().is_empty(), "an accepted call keeps its lock until it ends");
}

#[tokio::test]
async fn every_way_but_an_allow_declines_and_gives_the_locks_back() {
    let deny = Stub::answering(json!({"behavior": "deny", "message": "no"}));
    let unreadable = Stub::answering(json!({"something": "else"}));
    let unreachable = Stub::default();
    let guarded = Stub::answering(json!({"behavior": "allow"}));
    *guarded.guard_refusal.lock().unwrap() = Some("read only".to_string());
    let locked = Stub::answering(json!({"behavior": "allow"}));
    *locked.lock_refusal.lock().unwrap() = Some("held".to_string());
    for (name, stub) in [("deny", deny), ("unreadable", unreadable), ("unreachable", unreachable), ("guard", guarded), ("lock", locked)] {
        let (relay, _notes, _dir) = relay(&stub);
        assert_eq!(relay.decide(command_request("rm x")).await, ApprovalDecision::Decline, "{name}");
        let asked_card = stub.asked.lock().unwrap().iter().any(|(k, _)| k.starts_with("card:"));
        assert_eq!(asked_card, !matches!(name, "guard" | "lock"), "{name}: a refused call never reaches the card");
        if matches!(name, "deny" | "unreadable" | "unreachable") {
            assert_eq!(*stub.released.lock().unwrap(), ["c1"], "{name}: no item completion will come to give the lock back");
        }
    }
}

#[tokio::test]
async fn a_request_that_names_nothing_to_judge_is_declined_unasked() {
    let stub = Stub::answering(json!({"behavior": "allow"}));
    let (relay, mut notes, _dir) = relay(&stub);
    assert_eq!(relay.decide(command_request("")).await, ApprovalDecision::Decline);
    assert!(stub.asked.lock().unwrap().is_empty());
    assert!(notes.try_recv().is_ok(), "the log says why");
}

#[tokio::test]
async fn the_handler_answers_through_the_same_decision() {
    let stub = Stub::answering(json!({"behavior": "allow"}));
    let (relay, _notes, _dir) = relay(&stub);
    let handler = relay.handler();
    assert_eq!(handler(command_request("ls")).await, ApprovalDecision::Accept);
    let req = ApprovalRequest::parse(json!(9), ApprovalKind::Permissions, json!({"itemId": "q1", "permissions": {}}));
    assert_eq!(handler(req).await, ApprovalDecision::Accept);
}
