//! Round K8b1: the guard suites of S1c2 and S2a (sub write guard, push refusal, commit lock,
//! permission card, fail-closed) run against BOTH impls of `chat_core::hooks::TurnHooks`: the
//! shim's HTTP one (`HookBridge`, posting to the real handlers served on a loopback port) and
//! the in-process one (`InProcessHooks`, calling the same handlers as functions). One daemon
//! state backs both, so a scenario that passes on one and fails on the other is a drift.
//!
//! A scenario takes `live` (a chat's hooks on the running daemon) and `dead` (hooks whose daemon
//! cannot be asked) as closures of `(session id, is_sub)`.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::{extract::State as AxState, routing::post, Json, Router};
use serde_json::{json, Value};

use super::commit_lock::{commit_lock_decision_with_budget, on_commit_lock_release, LEAK_GRACE};
use super::in_process::{InProcessHooks, InProcessWire};
use super::permission::on_permission_request;
use super::subchat_write_guard::on_sub_write_guard;
use super::HookCtx;
use crate::chat_core::hooks::{HookScope, Hooks, TurnHooks};
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::daemon::state::DaemonState;
use crate::daemon::subchats::{git::test_repo, store_sub_brief, SubchatBrief, TempDataDir};
use crate::harness::shim::hooks::HookBridge;
use crate::types::Settings;

/// How long a commit lock request waits for a lock another chat holds, on both impls.
const LOCK_WAIT: Duration = Duration::from_millis(900);
const LOCK_POLL: Duration = Duration::from_millis(40);
const NOW: &str = "2026-12-23T00:00:00Z";

/// The four routes the hooks reach, with the real handlers and a short commit-lock wait.
async fn lock_request(AxState(ctx): AxState<Arc<HookCtx>>, Json(body): Json<Value>) -> Json<Value> {
    Json(commit_lock_decision_with_budget(&ctx, body, LOCK_WAIT, LOCK_POLL, LEAK_GRACE).await)
}

struct Rig {
    ctx: Arc<HookCtx>,
    root: PathBuf,
    port: u16,
    server: tokio::task::JoinHandle<()>,
    _repo: tempfile::TempDir,
    _data: TempDataDir,
}

impl Rig {
    async fn new() -> Self {
        let data = TempDataDir::new();
        let (repo, root) = test_repo::init();
        let ctx = Arc::new(HookCtx { state: DaemonState::new(new_session_map(), SettingsCache::new(Settings::default())) });
        let router = Router::new()
            .route("/hooks/sub-write-guard", post(on_sub_write_guard))
            .route("/hooks/commit-lock-request", post(lock_request))
            .route("/hooks/commit-lock-release", post(on_commit_lock_release))
            .route("/permissions/request", post(on_permission_request))
            .with_state(ctx.clone());
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });
        Self { ctx, root, port, server, _repo: repo, _data: data }
    }

    fn chat(&self, id: &str) {
        self.ctx.state.registry.upsert_interactive(id, &self.root, "proj", NOW);
    }

    fn sub(&self, id: &str, writes: bool) {
        let parent = format!("{id}-main");
        self.chat(&parent);
        self.chat(id);
        self.ctx.state.registry.set_subchat_of(id, Some(parent.clone()));
        store_sub_brief(id, &parent);
        let mut brief: SubchatBrief = crate::sessions::chat_config::get(id).unwrap().subchat.unwrap();
        brief.writes = writes;
        crate::sessions::chat_config::set_subchat(id, Some(brief));
    }

    fn scope(&self, id: &str, is_sub: bool) -> HookScope {
        HookScope { session_id: id.to_string(), cwd: self.root.to_string_lossy().into_owned(), transcript: "/t.jsonl".to_string(), is_sub }
    }

    fn http(&self, id: &str, is_sub: bool) -> HookBridge {
        let port = self.port;
        HookBridge::new(id.to_string(), self.scope(id, is_sub).cwd, PathBuf::from("/t.jsonl"), is_sub, Arc::new(move || Some(port)))
    }

    fn in_process(&self, id: &str, is_sub: bool) -> InProcessHooks {
        Hooks::new(self.scope(id, is_sub), InProcessWire::new(&self.ctx).with_lock_wait(LOCK_WAIT, LOCK_POLL))
    }

    /// Hooks whose daemon cannot be asked: no port to read, and a daemon state that is gone.
    fn dead_http(&self, id: &str, is_sub: bool) -> HookBridge {
        HookBridge::new(id.to_string(), self.scope(id, is_sub).cwd, PathBuf::from("/t.jsonl"), is_sub, Arc::new(|| None))
    }

    fn dead_in_process(&self, id: &str, is_sub: bool) -> InProcessHooks {
        let gone = Arc::new(HookCtx { state: DaemonState::new(new_session_map(), SettingsCache::new(Settings::default())) });
        let wire = InProcessWire::new(&gone);
        drop(gone);
        Hooks::new(self.scope(id, is_sub), wire)
    }
}

impl Drop for Rig {
    fn drop(&mut self) {
        self.server.abort();
    }
}

/// Runs `scenario` once per impl, each on a fresh daemon state.
macro_rules! on_both_impls {
    ($name:ident, $scenario:ident) => {
        mod $name {
            use super::*;

            #[tokio::test]
            async fn http() {
                let rig = Rig::new().await;
                $scenario(&rig, |id, sub| rig.http(id, sub), |id, sub| rig.dead_http(id, sub)).await;
            }

            #[tokio::test]
            async fn in_process() {
                let rig = Rig::new().await;
                $scenario(&rig, |id, sub| rig.in_process(id, sub), |id, sub| rig.dead_in_process(id, sub)).await;
            }
        }
    };
}

fn bash(command: &str) -> Value {
    json!({"command": command})
}

fn behavior(answer: &Value) -> &str {
    answer.get("behavior").and_then(Value::as_str).unwrap_or("")
}

// ---- the sub write guard (S2a) ----------------------------------------------------------

/// A read-only sub's file writes are refused with the daemon's reason, a writer's pass, and a
/// chat that is not a sub, or a tool outside the guard's list, never ask.
async fn read_only_sub_is_refused<H: TurnHooks>(rig: &Rig, live: impl Fn(&str, bool) -> H, _dead: impl Fn(&str, bool) -> H) {
    rig.sub("wg-reader", false);
    rig.sub("wg-writer", true);
    for tool in ["Edit", "Write", "NotebookEdit"] {
        let why = live("wg-reader", true).guard(tool, &json!({"file_path": "x"}), "c1").await.expect_err(tool);
        assert!(why.contains("guard, not a sandbox") && why.contains("writes: true"), "{tool}: {why}");
        assert_eq!(live("wg-writer", true).guard(tool, &json!({"file_path": "x"}), "c1").await, Ok(()), "{tool}");
    }
    assert_eq!(live("wg-reader", true).guard("Read", &json!({"file_path": "x"}), "c2").await, Ok(()), "a tool outside the matcher");
    assert_eq!(live("wg-reader", false).guard("Edit", &json!({"file_path": "x"}), "c3").await, Ok(()), "a chat that is not a sub asks nothing");
}
on_both_impls!(a_read_only_sub_is_refused, read_only_sub_is_refused);

/// A sub that is not a gate cannot publish: the guard refuses the shell call, and the permission
/// route refuses it too, ahead of the sub's inherited auto-accept. A plain command is not refused.
async fn sub_push_is_refused<H: TurnHooks>(rig: &Rig, live: impl Fn(&str, bool) -> H, _dead: impl Fn(&str, bool) -> H) {
    rig.sub("push-sub", true);
    let hooks = live("push-sub", true);
    for tool in ["Bash", "PowerShell"] {
        let why = hooks.guard(tool, &bash("git push origin main"), "c1").await.expect_err(tool);
        assert!(why.contains("Only a push gate sub may run git push"), "{tool}: {why}");
    }
    assert_eq!(hooks.guard("Bash", &bash("echo hi"), "c2").await, Ok(()));
    let card = hooks.permission("Bash", &bash("git push origin main")).await.unwrap();
    assert_eq!(behavior(&card), "deny", "{card}");
    assert!(card["message"].as_str().unwrap().contains("push gate sub"), "{card}");
}
on_both_impls!(a_subs_push_is_refused, sub_push_is_refused);

// ---- fail closed (S1c2 and S2a) ---------------------------------------------------------

/// A daemon that cannot be asked ends every guard and the card as a refusal, never a pass.
async fn unreachable_daemon_refuses<H: TurnHooks>(rig: &Rig, _live: impl Fn(&str, bool) -> H, dead: impl Fn(&str, bool) -> H) {
    rig.sub("fc-sub", true);
    let hooks = dead("fc-sub", true);
    let why = hooks.guard("Edit", &json!({"file_path": "x"}), "c1").await.expect_err("guard");
    assert!(why.contains("could not be asked") && why.contains("Edit was refused"), "{why}");
    let why = hooks.commit_lock("Bash", &bash("git commit -m x"), "c2").await.expect_err("lock");
    assert!(why.contains("could not be asked") && why.contains("git call was refused"), "{why}");
    assert!(hooks.permission("Bash", &bash("echo hi")).await.is_err(), "no card answer may be invented");
    // A call the matcher never sends to the daemon needs no answer.
    assert_eq!(hooks.guard("Read", &json!({}), "c3").await, Ok(()));
    assert_eq!(dead("fc-sub", false).commit_lock("Bash", &bash("echo hi"), "c4").await, Ok(()));
    // Nothing was granted, so nothing is left to give back.
    hooks.release("c2").await;
    hooks.release_all().await;
}
on_both_impls!(an_unreachable_daemon_refuses, unreachable_daemon_refuses);

// ---- the commit lock (S2a) --------------------------------------------------------------

/// One chat's `git commit` takes the tree's lock; another chat's waits and is denied; the lock
/// goes back when the call ends, so the other chat's next try passes.
async fn commit_lock_excludes_a_second_chat<H: TurnHooks>(rig: &Rig, live: impl Fn(&str, bool) -> H, _dead: impl Fn(&str, bool) -> H) {
    rig.chat("lock-a");
    rig.chat("lock-b");
    let (a, b) = (live("lock-a", false), live("lock-b", false));
    let commit = bash("git commit -m x");
    assert_eq!(a.commit_lock("Bash", &commit, "a1").await, Ok(()));
    let why = b.commit_lock("Bash", &commit, "b1").await.expect_err("held by a");
    assert!(why.contains("Another Conductor chat session is committing"), "{why}");
    // A call that is not git, or whose daemon answer needs no lock, is never held up.
    assert_eq!(b.commit_lock("Bash", &bash("echo hi"), "b2").await, Ok(()));
    a.release("a1").await;
    assert_eq!(b.commit_lock("Bash", &commit, "b3").await, Ok(()));
    // A call that took nothing posts nothing, and the next release is harmless.
    a.release("never-asked").await;
    b.release("b3").await;
    assert_eq!(a.commit_lock("Bash", &commit, "a2").await, Ok(()));
    a.release("a2").await;
}
on_both_impls!(the_commit_lock_excludes_a_second_chat, commit_lock_excludes_a_second_chat);

/// A call that never reports its end must not keep the lock: the turn's end gives it back.
async fn release_all_gives_back_what_never_ended<H: TurnHooks>(rig: &Rig, live: impl Fn(&str, bool) -> H, _dead: impl Fn(&str, bool) -> H) {
    rig.chat("ra-a");
    rig.chat("ra-b");
    let (a, b) = (live("ra-a", false), live("ra-b", false));
    let commit = bash("git commit -m x");
    assert_eq!(a.commit_lock("Bash", &commit, "a1").await, Ok(()));
    assert!(b.commit_lock("Bash", &commit, "b1").await.is_err(), "held");
    a.release_all().await;
    assert_eq!(b.commit_lock("Bash", &commit, "b2").await, Ok(()), "the turn's end freed it");
    b.release_all().await;
}
on_both_impls!(release_all_frees_a_lock_whose_call_never_ended, release_all_gives_back_what_never_ended);

/// A lock request is answered up to two minutes after it was asked. When the round it was asked
/// in ended meanwhile (an interrupt), the lock it just got goes straight back and the call is
/// refused: nothing else would ever give it back.
async fn a_lock_granted_after_its_round_ended_goes_back<H: TurnHooks>(rig: &Rig, live: impl Fn(&str, bool) -> H, _dead: impl Fn(&str, bool) -> H) {
    rig.chat("st-a");
    rig.chat("st-b");
    rig.chat("st-c");
    let (a, b, c) = (live("st-a", false), live("st-b", false), live("st-c", false));
    let commit = bash("git commit -m x");
    // `c` holds the lock, so `a`'s request waits for it.
    assert_eq!(c.commit_lock("Bash", &commit, "c1").await, Ok(()));
    let waiting = a.commit_lock("Bash", &commit, "a1");
    let ender = async {
        tokio::time::sleep(Duration::from_millis(150)).await;
        a.release_all().await;
        c.release("c1").await;
    };
    let (answer, ()) = tokio::join!(waiting, ender);
    let why = answer.expect_err("the call must be refused");
    assert!(why.contains("the turn ended while the commit lock was being asked"), "{why}");
    // The lock `a` was granted for a moment is not left behind.
    assert_eq!(b.commit_lock("Bash", &commit, "b1").await, Ok(()), "a leaked lock would deny this");
    b.release("b1").await;
}
on_both_impls!(a_late_lock_of_an_ended_round_goes_back, a_lock_granted_after_its_round_ended_goes_back);

// ---- the permission card (S1c2) ---------------------------------------------------------

/// The card waits for Joe, names the chat it belongs to, and what Joe answers comes back
/// unchanged (the deny and its message included); the card is gone once answered.
async fn the_card_goes_through_the_daemon<H: TurnHooks>(rig: &Rig, live: impl Fn(&str, bool) -> H, _dead: impl Fn(&str, bool) -> H) {
    rig.chat("card-chat");
    let hooks = live("card-chat", false);
    let state = rig.ctx.state.clone();

    // Joe answers whichever card appears (its id is a fresh uuid per request).
    let joe = async {
        loop {
            let id = state.pending.lock().await.keys().next().cloned();
            if let Some(id) = id {
                let prompts = state.list_prompts().await;
                let card = prompts.iter().find(|p| p["id"] == id.as_str()).expect("the card is listed while it waits");
                assert_eq!(card["payload"]["session_id"], "card-chat", "{card}");
                assert_eq!(card["payload"]["tool_name"], "Bash", "{card}");
                let tx = state.pending.lock().await.remove(&id).unwrap();
                tx.send(json!({"behavior": "deny", "message": "Joe said no"})).unwrap();
                return;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    };
    let input = bash("rm -rf build");
    let (answer, ()) = tokio::join!(hooks.permission("Bash", &input), joe);
    let answer = answer.unwrap();
    assert_eq!((behavior(&answer), answer["message"].as_str()), ("deny", Some("Joe said no")), "{answer}");
    assert!(state.list_prompts().await.is_empty(), "the answered card is gone");
}
on_both_impls!(the_permission_card_goes_through_the_daemon, the_card_goes_through_the_daemon);

/// The in-process wire refuses a request body the permission route would not decode, rather
/// than guessing at it.
#[tokio::test]
async fn the_in_process_wire_refuses_a_request_it_cannot_decode() {
    use crate::chat_core::hooks::HookWire;
    let rig = Rig::new().await;
    let wire = InProcessWire::new(&rig.ctx);
    let err = wire.permission(json!({"id": 7})).await.expect_err("a body with no tool name");
    assert!(err.contains("unreadable request"), "{err}");
}
