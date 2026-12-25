//! Round K8b1: the guard suites of S1c2 and S2a (sub write guard, push refusal, commit lock,
//! permission card, fail-closed) run against `chat_core::hooks::TurnHooks` as the core drives it:
//! `InProcessHooks`, calling the daemon's real handlers as functions on a fresh daemon state. They
//! ran against the shim's HTTP impl too until it was deleted with the shim in K9.
//!
//! Round K8b2 adds the rest of a turn to the same rig: the riders, Stop and session-end routes,
//! and `TurnPolicy` (the follow-up prompt and Joe's hook rules).
//!
//! A scenario takes `live` (a chat's hooks on the running daemon) and `dead` (hooks whose daemon
//! cannot be asked) as closures of `(session id, is_sub)`, so another `TurnHooks` impl can run the
//! same suite.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use super::in_process::{InProcessHooks, InProcessWire};
use super::stop_verdict::QUESTION_UNDELIVERED_REASON;
use super::HookCtx;
use crate::chat_core::hooks::{frame_context, stop_feedback, HookScope, Hooks, TurnHooks};
use crate::chat_core::policy::{open_rules, TurnPolicy};
use crate::harness::acp::wire::{PermissionOutcome, PermissionRequest};
use crate::harness::shim::permission::PermissionRelay;
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::daemon::state::DaemonState;
use crate::daemon::subchats::{git::test_repo, store_sub_brief, SubchatBrief, TempDataDir};
use crate::types::Settings;

/// How long a commit lock request waits for a lock another chat holds.
const LOCK_WAIT: Duration = Duration::from_millis(900);
const LOCK_POLL: Duration = Duration::from_millis(40);
const NOW: &str = "2026-12-23T00:00:00Z";

struct Rig {
    ctx: Arc<HookCtx>,
    root: PathBuf,
    _repo: tempfile::TempDir,
    _data: TempDataDir,
}

impl Rig {
    async fn new() -> Self {
        let data = TempDataDir::new();
        let (repo, root) = test_repo::init();
        let ctx = Arc::new(HookCtx { state: DaemonState::new(new_session_map(), SettingsCache::new(Settings::default())) });
        Self { ctx, root, _repo: repo, _data: data }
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

    fn in_process(&self, id: &str, is_sub: bool) -> InProcessHooks {
        Hooks::new(self.scope(id, is_sub), InProcessWire::new(&self.ctx).with_lock_wait(LOCK_WAIT, LOCK_POLL))
    }

    /// Hooks whose daemon cannot be asked: a daemon state that is gone.
    fn dead_in_process(&self, id: &str, is_sub: bool) -> InProcessHooks {
        let gone = Arc::new(HookCtx { state: DaemonState::new(new_session_map(), SettingsCache::new(Settings::default())) });
        let wire = InProcessWire::new(&gone);
        drop(gone);
        Hooks::new(self.scope(id, is_sub), wire)
    }
}

/// Runs `scenario` on the in-process hooks, on a fresh daemon state.
macro_rules! on_both_impls {
    ($name:ident, $scenario:ident) => {
        mod $name {
            use super::*;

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
    assert_eq!(live("wg-reader", true).guard("Read", &json!({"file_path": "x"}), "c2").await, Ok(()), "a tool the guard lets through");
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

/// pc-2024: a sub woken to answer a sibling may only read and answer, as a Claude sub's `*`
/// matcher has it. The core asks the guard for every call of a sub, so a tool the old list never
/// named (an MCP tool, `Agent`) meets the answer round's refusal too; a sub merely asked keeps it.
async fn answering_sub_may_only_read_and_answer<H: TurnHooks>(rig: &Rig, live: impl Fn(&str, bool) -> H, _dead: impl Fn(&str, bool) -> H) {
    // The answer rounds are process-wide and keyed by chat, so each impl's run needs its own ids.
    static RUNS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let run = RUNS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let (answering, asked) = (format!("ar-answering-{run}"), format!("ar-asked-{run}"));
    rig.sub(&answering, true);
    rig.sub(&asked, true);
    crate::daemon::subchats::asks::open_for_test(&answering, &format!("ar-asker-{run}"), true);
    crate::daemon::subchats::asks::open_for_test(&asked, &format!("ar-asker2-{run}"), false);
    let hooks = live(&answering, true);
    for tool in ["mcp__cc_conductor__post_message", "mcp__cc_conductor__finish_subchat", "Agent", "Edit"] {
        let why = hooks.guard(tool, &json!({"file_path": "x"}), "c1").await.expect_err(tool);
        assert!(why.contains("only to answer"), "{tool}: {why}");
    }
    for tool in ["Read", "Grep", "mcp__cc_conductor__siblings"] {
        assert_eq!(hooks.guard(tool, &json!({}), "c2").await, Ok(()), "{tool}");
    }
    assert_eq!(live(&asked, true).guard("mcp__cc_conductor__post_message", &json!({}), "c3").await, Ok(()), "a sub merely asked keeps its tools");
}
on_both_impls!(an_answering_sub_may_only_read_and_answer, answering_sub_may_only_read_and_answer);

/// pc-2024: an agy call whose kind deletes or moves a file is named by its title, which the guard
/// does not know, so the relay asks the guard as `Write`: a read-only sub's delete is refused.
async fn read_only_subs_delete_is_refused_through_the_relay<H: TurnHooks>(rig: &Rig, live: impl Fn(&str, bool) -> H, _dead: impl Fn(&str, bool) -> H) {
    rig.sub("del-reader", false);
    let dirs = RulesDirs::new();
    dirs.install(&[]);
    let policy = dirs.policy(rig, "del-reader", live("del-reader", true));
    let (relay, mut notes) = RulesDirs::relay(&policy, live("del-reader", true));
    for (i, kind) in ["delete", "move"].into_iter().enumerate() {
        let call = PermissionRequest::from_params(
            json!(9),
            &json!({"sessionId": "agy-1",
                    "toolCall": {"toolCallId": format!("d{i}"), "title": "Remove notes.md", "kind": kind, "status": "pending",
                                 "rawInput": {"path": "notes.md"}},
                    "options": [{"optionId": "allow", "name": "Allow", "kind": "allow_once"}, {"optionId": "deny", "name": "Deny", "kind": "reject_once"}]}),
        );
        let outcome = relay.decide(call).await;
        assert!(selected_is(&outcome, "deny"), "{kind}: {outcome:?}");
        let note = notes.try_recv().expect("noted");
        assert!(note.contains("guard, not a sandbox"), "{kind}: {note}");
    }
}
on_both_impls!(a_read_only_subs_delete_is_refused_through_the_relay, read_only_subs_delete_is_refused_through_the_relay);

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
    // Every call of a sub is asked, so even a read is refused when nobody can answer; a chat
    // that is not a sub asks nothing.
    assert!(hooks.guard("Read", &json!({}), "c3").await.is_err(), "a sub's read needs an answer too");
    assert_eq!(dead("fc-sub", false).guard("Edit", &json!({"file_path": "x"}), "c3").await, Ok(()));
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

// ---- riders, Stop and session end (S2a, K8b2) -------------------------------------------

/// Scratch folders for Joe's hook rules: the account's home and Claude config, and the hub.
struct RulesDirs {
    home: tempfile::TempDir,
    cfg: tempfile::TempDir,
    hub: tempfile::TempDir,
}

impl RulesDirs {
    fn new() -> Self {
        Self { home: tempfile::tempdir().unwrap(), cfg: tempfile::tempdir().unwrap(), hub: tempfile::tempdir().unwrap() }
    }

    /// Joe's hooks as (event, matcher, script stem, script body). The stem picks the catalog row;
    /// the scripts run in the chat's folder.
    fn install(&self, hooks: &[(&str, Option<&str>, &str, &str)]) {
        std::fs::create_dir_all(self.home.path().join(".claude")).unwrap();
        let dir = self.cfg.path().join("hooks");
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
        std::fs::write(self.cfg.path().join("settings.json"), json!({"hooks": events}).to_string()).unwrap();
    }

    fn policy<H: TurnHooks>(&self, rig: &Rig, id: &str, hooks: H) -> TurnPolicy<H> {
        let rules = open_rules(self.home.path(), self.cfg.path(), self.hub.path(), id, &rig.root.to_string_lossy(), "", false);
        TurnPolicy::new(hooks, rules)
    }

    /// The permission relay of `policy`'s chat, sharing its rules and refusal list.
    fn relay<H: TurnHooks>(
        policy: &TurnPolicy<H>,
        hooks: H,
    ) -> (PermissionRelay<H>, tokio::sync::mpsc::UnboundedReceiver<String>) {
        let (notes, rx) = tokio::sync::mpsc::unbounded_channel();
        let relay = PermissionRelay { servers: vec!["cc_conductor".to_string()], notes, hooks, rules: policy.rules().clone(), refusals: policy.refusals() };
        (relay, rx)
    }
}

/// The request agy raises for one shell call.
fn request(call_id: &str, command: &str) -> PermissionRequest {
    PermissionRequest::from_params(
        json!(7),
        &json!({
            "sessionId": "agy-1",
            "toolCall": {"toolCallId": call_id, "title": command, "kind": "execute", "status": "pending",
                         "rawInput": {"CommandLine": command, "toolSummary": "run it"}},
            "options": [
                {"optionId": "allow", "name": "Allow", "kind": "allow_once"},
                {"optionId": "always", "name": "Always", "kind": "allow_always"},
                {"optionId": "deny", "name": "Deny", "kind": "reject_once"},
            ],
        }),
    )
}

fn selected_is(outcome: &PermissionOutcome, option: &str) -> bool {
    matches!(outcome, PermissionOutcome::Selected(id) if id == option)
}

/// The daemon's rider (here the mode's note) is fetched once, framed as data in front of the
/// user's words, and handed again to a retry of a prompt that failed.
async fn a_rider_is_served_once_and_framed<H: TurnHooks>(rig: &Rig, live: impl Fn(&str, bool) -> H, _dead: impl Fn(&str, bool) -> H) {
    use crate::daemon::modes::{normalize, rider, ModeRequest};
    // The mode rider's memory is process-wide and keyed by chat, so each impl's run needs its own id.
    static RUNS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let sid = format!("rider-chat-{}", RUNS.fetch_add(1, std::sync::atomic::Ordering::SeqCst));
    let sid = sid.as_str();
    rig.chat(sid);
    let dirs = RulesDirs::new();
    let mut policy = dirs.policy(rig, sid, live(sid, false));
    policy.begin().await;
    let req = ModeRequest { mode: Some("sleep".into()), flags: vec!["stop_servers_when_done".into()], ..Default::default() };
    rider::set_mode_for_test(sid, normalize(&req, chrono::Utc::now()).unwrap().state);

    let rider = policy.riders_for("hello").await.expect("the mode note is owed");
    assert!(rider.contains("stop every dev server you started"), "{rider}");
    let prompt = TurnPolicy::<H>::prompt(Some("a note"), Some(&rider), "hello");
    assert!(prompt.starts_with("[a note]\n\n"), "{prompt}");
    assert!(prompt.contains(&frame_context(&rider)) && prompt.ends_with("\n\nhello"), "{prompt}");

    let again = policy.riders_for("again").await.unwrap_or_default();
    assert!(!again.contains("stop every dev server"), "unchanged, so not told twice: {again}");
    policy.keep_rider(Some(rider.clone()));
    assert_eq!(policy.riders_for("retry").await, Some(rider), "a failed prompt's riders go again");
    policy.end().await;
}
on_both_impls!(a_rider_is_served_once_and_framed_on_both, a_rider_is_served_once_and_framed);

/// A daemon that cannot be asked costs the turn its riders and its Stop check, never the turn:
/// what Joe's rules refused is still told.
async fn riders_stop_and_the_end_fail_open<H: TurnHooks>(rig: &Rig, _live: impl Fn(&str, bool) -> H, dead: impl Fn(&str, bool) -> H) {
    let dirs = RulesDirs::new();
    let mut policy = dirs.policy(rig, "fo-chat", dead("fo-chat", false));
    policy.begin().await;
    assert_eq!(policy.riders_for("hi").await, None);
    assert_eq!(policy.follow_up("said", &[]).await, None);
    let refused = vec!["Bash was refused: x".to_string()];
    let follow = policy.follow_up("said", &refused).await.expect("the refusals are told");
    assert!(follow.starts_with("Conductor refused these tool calls this turn.") && follow.ends_with("x"), "{follow}");
    policy.close_stop("said").await;
    policy.end().await;
}
on_both_impls!(riders_stop_and_the_end_fail_open_on_both, riders_stop_and_the_end_fail_open);

/// Stop only judges a chat the daemon hosts: one it does not know is never blocked.
async fn an_unhosted_chat_is_never_blocked<H: TurnHooks>(rig: &Rig, live: impl Fn(&str, bool) -> H, _dead: impl Fn(&str, bool) -> H) {
    rig.chat("unhosted");
    let dirs = RulesDirs::new();
    let policy = dirs.policy(rig, "unhosted", live("unhosted", false));
    assert_eq!(policy.follow_up("said", &[]).await, None);
    assert_eq!(policy.follow_up("said", &[]).await, None, "and not blocked a second time either");
    policy.close_stop("said").await;
}
on_both_impls!(an_unhosted_chat_is_never_blocked_on_both, an_unhosted_chat_is_never_blocked);

/// The daemon's Stop block is the turn's one follow-up, worded as the CLI's `Stop hook feedback`;
/// the Stop after it is told it is the second (`stop_hook_active`) and is never blocked.
/// Windows only: a hosted session comes from `lifecycle::probe::live_session`, which spawns a
/// `cmd` child and exists on Windows alone (the daemon's own Stop tests share the limit).
#[cfg(windows)]
async fn a_daemon_stop_block_is_one_follow_up<H: TurnHooks>(rig: &Rig, live: impl Fn(&str, bool) -> H, _dead: impl Fn(&str, bool) -> H) {
    let (_child, _session) = crate::daemon::lifecycle::probe::live_session(&rig.ctx.state, "stop-chat", ("opus", "high"), ("opus", "high"));
    let gen = rig.ctx.state.registry.current_turn_gen("stop-chat");
    rig.ctx.state.registry.mark_question_posted("stop-chat", gen, false);
    let dirs = RulesDirs::new();
    let policy = dirs.policy(rig, "stop-chat", live("stop-chat", false));
    let follow = policy.follow_up("said", &[]).await.expect("the daemon blocks an undelivered question");
    assert_eq!(follow, stop_feedback(QUESTION_UNDELIVERED_REASON));
    assert_eq!(live("stop-chat", false).stop(true).await, None, "the loop guard: no second block");
    policy.close_stop("said").await;
}
#[cfg(windows)]
on_both_impls!(a_daemon_stop_block_is_one_follow_up_on_both, a_daemon_stop_block_is_one_follow_up);

// ---- Joe's hook rules (H1) --------------------------------------------------------------

/// A raw `git push` is refused with agy's reject option, never reaches Joe's card, is noted, and
/// the model is told why in the turn's one follow-up prompt (which the turn's refusals leave).
async fn a_raw_git_push_is_refused_and_the_model_is_told<H: TurnHooks>(rig: &Rig, live: impl Fn(&str, bool) -> H, _dead: impl Fn(&str, bool) -> H) {
    rig.chat("rules-push");
    let dirs = RulesDirs::new();
    let policy = dirs.policy(rig, "rules-push", live("rules-push", false));
    let (relay, mut notes) = RulesDirs::relay(&policy, live("rules-push", false));
    let outcome = relay.decide(request("c1", "git push origin master")).await;
    assert!(selected_is(&outcome, "deny"), "{outcome:?}");
    assert!(rig.ctx.state.list_prompts().await.is_empty(), "a refused call never reaches Joe's card");
    let note = notes.try_recv().expect("the refusal is noted");
    assert!(note.contains("Bash was refused by a rule: git push is refused"), "{note}");

    let refused = policy.take_refusals();
    assert_eq!(refused.len(), 1, "{refused:?}");
    assert!(refused[0].starts_with("Bash was refused: git push is refused") && refused[0].contains("What to do instead:"), "{refused:?}");
    let follow = policy.follow_up("said", &refused).await.expect("the model is told");
    assert!(follow.starts_with("Conductor refused these tool calls this turn.") && follow.ends_with(&refused[0]), "{follow}");
    assert!(policy.take_refusals().is_empty(), "taken once");
}
on_both_impls!(a_raw_git_push_is_refused_on_both, a_raw_git_push_is_refused_and_the_model_is_told);

/// A hook that asks wants Joe to see the call, even one the app pre-trusts (which asks no card
/// otherwise): Joe's answer is what comes back.
async fn a_hook_that_asks_puts_a_pretrusted_call_on_joes_card<H: TurnHooks>(rig: &Rig, live: impl Fn(&str, bool) -> H, _dead: impl Fn(&str, bool) -> H) {
    rig.chat("rules-ask");
    let dirs = RulesDirs::new();
    let ask = r#"cat >/dev/null; echo '{"hookSpecificOutput":{"permissionDecision":"ask","permissionDecisionReason":"look at this"}}'"#;
    dirs.install(&[("PreToolUse", Some("mcp__cc_conductor__.*"), "destructive-command-guard", ask)]);
    let policy = dirs.policy(rig, "rules-ask", live("rules-ask", false));
    let (relay, mut notes) = RulesDirs::relay(&policy, live("rules-ask", false));
    let state = rig.ctx.state.clone();
    let joe = async {
        for _ in 0..1000 {
            let id = state.pending.lock().await.keys().next().cloned();
            if let Some(id) = id {
                let tx = state.pending.lock().await.remove(&id).unwrap();
                tx.send(json!({"behavior": "allow", "updatedInput": {}})).unwrap();
                return true;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        false
    };
    let call = PermissionRequest::from_params(
        json!(8),
        &json!({"sessionId": "agy-1",
                "toolCall": {"toolCallId": "m1", "name": "mcp_cc_conductor_ask_user_question", "title": "mcp_cc_conductor_ask_user_question",
                             "kind": "other", "status": "pending", "rawInput": {}},
                "options": [{"optionId": "allow", "name": "Allow", "kind": "allow_once"}, {"optionId": "deny", "name": "Deny", "kind": "reject_once"}]}),
    );
    let (outcome, saw_card) = tokio::join!(relay.decide(call), joe);
    assert!(saw_card, "the rule's ask must put the call on a card");
    assert!(selected_is(&outcome, "allow"), "{outcome:?}");
    let note = notes.try_recv().expect("noted");
    assert!(note.contains("a rule asks Joe first: look at this"), "{note}");
}
on_both_impls!(a_hook_that_asks_shows_a_card_on_both, a_hook_that_asks_puts_a_pretrusted_call_on_joes_card);

/// Joe's startup hooks speak once, before the first prompt; his prompt hooks before every prompt;
/// both are framed as data when the prompt is built.
async fn startup_and_prompt_hooks_speak_before_the_prompt<H: TurnHooks>(rig: &Rig, live: impl Fn(&str, bool) -> H, _dead: impl Fn(&str, bool) -> H) {
    rig.chat("rules-prompt");
    let dirs = RulesDirs::new();
    dirs.install(&[
        ("SessionStart", None, "lessons-index", "cat >/dev/null; echo 'lessons: be kind'"),
        ("UserPromptSubmit", None, "flagged-skill-mention", "cat >/dev/null; echo 'flagged: x'"),
    ]);
    let mut policy = dirs.policy(rig, "rules-prompt", live("rules-prompt", false));
    policy.begin().await;
    let first = policy.riders_for("go").await.expect("both hooks spoke");
    assert!(first.starts_with("lessons: be kind\n\nflagged: x"), "{first}");
    assert!(TurnPolicy::<H>::prompt(None, Some(&first), "go").starts_with("<conductor-context>"));
    let second = policy.riders_for("again").await.expect("the prompt hook speaks every time");
    assert!(second.starts_with("flagged: x") && !second.contains("lessons"), "{second}");
}
on_both_impls!(startup_and_prompt_hooks_on_both, startup_and_prompt_hooks_speak_before_the_prompt);

/// Joe's Stop hook blocks, and its reason is the turn's one follow-up prompt; the Stop after it
/// is told so (`stop_hook_active`).
async fn joes_stop_hook_blocks_the_turns_end_once<H: TurnHooks>(rig: &Rig, live: impl Fn(&str, bool) -> H, _dead: impl Fn(&str, bool) -> H) {
    rig.chat("rules-stop");
    let dirs = RulesDirs::new();
    let stop = r#"cat >> stops.log; echo >> stops.log; echo '{"decision":"block","reason":"run the checks"}'"#;
    dirs.install(&[("Stop", None, "testing-floor-guard", stop)]);
    let policy = dirs.policy(rig, "rules-stop", live("rules-stop", false));
    let follow = policy.follow_up("first", &[]).await.expect("Joe's hook blocks");
    assert_eq!(follow, stop_feedback("run the checks"));
    policy.close_stop("second").await;
    let log = std::fs::read_to_string(rig.root.join("stops.log")).unwrap_or_default();
    let payloads: Vec<Value> = log.lines().filter(|l| !l.is_empty()).map(|l| serde_json::from_str(l).unwrap()).collect();
    assert_eq!(payloads.len(), 2, "{log}");
    assert_eq!((payloads[0]["stop_hook_active"].as_bool(), payloads[1]["stop_hook_active"].as_bool()), (Some(false), Some(true)));
    assert_eq!(payloads[0]["last_assistant_message"], "first");
}
on_both_impls!(joes_stop_hook_blocks_once_on_both, joes_stop_hook_blocks_the_turns_end_once);
