//! The per-turn `UserPromptSubmit` injection: one hook that serves every rider
//! (drafts, subagents, schedule, cap note, people, decisions, mode). That
//! event's `additionalContext` envelope was verified against CLI 2.1.231 in the
//! daemon's own stream-json spawn shape before this was built; nothing else
//! here registers it.

use super::HookCtx;
use crate::daemon::methods::drafts_store as draft_methods;
use crate::daemon::methods::people as people_methods;
use crate::daemon::methods::schedule_mcp as schedule_methods;
use axum::{
    extract::{Query, State as AxState},
    http::StatusCode,
    response::IntoResponse,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::sync::{Arc, LazyLock, Mutex};

#[derive(Deserialize)]
pub(super) struct PromptSubmitQuery {
    /// OUR registry id, baked into the hook URL by `claude_config` - the id the
    /// daemon actually keys on, so it cannot drift on a fork.
    #[serde(default)]
    session_id: String,
}

/// What a chat was last sent for a rider whose whole text repeats until
/// something changes (a full list riding every turn once cost 35.6K tokens, 7.7%
/// of one main chat).
///
/// Remembered per session in memory only, which is what makes three cases send
/// the rider again on the chat's next turn without any extra bookkeeping:
/// - a respawned chat is a NEW session id, so it has no entry;
/// - a daemon restart empties the map, and the model's context may have been
///   rebuilt by then;
/// - a compaction keeps the session id but drops the rider from the model's
///   context, so the entry also stores the transcript's rewrite counter
///   (`context_cap::CapView::epoch`, bumped by a compaction marker, a collapse
///   of occupancy or a replaced transcript) and a different value counts as
///   "not yet received";
/// - a relaunched `claude` process for the same session changes the pid half
///   of the entry the same way.
///
/// A rider that renders to nothing forgets its entry, so a list that empties and
/// later refills with the same text is told again.
#[derive(Default)]
struct RiderMemory(Mutex<HashMap<(String, &'static str), (u64, Epoch)>>);

/// When the model's context last changed under a session id: the transcript's
/// rewrite counter and the pid of the `claude` process serving it. A relaunch
/// (`--resume`) gets a new pid, and whether a resumed transcript replays hook
/// context was not checked, so a relaunch counts as "may have lost it".
type Epoch = (u64, u32);

static RIDERS: LazyLock<RiderMemory> = LazyLock::new(RiderMemory::default);

/// The context generation of `session_id` for every repeating rider: the
/// transcript's rewrite counter (from `cap`) and the pid of the live child. The
/// child's pid comes from the session map, which `spawn` fills with the process it
/// started; the registry row's pid is 0 for a daemon-hosted chat until a
/// SessionStart hook lands, and can lag a relaunch.
pub(super) fn session_epoch(
    state: &Arc<crate::daemon::state::DaemonState>,
    session_id: &str,
    cap: Option<&super::context_cap::CapView>,
) -> Epoch {
    let pid = state
        .sessions
        .get(session_id)
        .and_then(|s| s.pid)
        .or_else(|| state.registry.get(session_id).map(|i| i.pid))
        .unwrap_or(0);
    (cap.map_or(0, |c| c.epoch), pid)
}

/// Drops a chat's rider memory when it ends, so the map holds one entry per live
/// chat and not one per chat since the daemon started. A chat resumed later gets
/// its riders again, as a relaunched process does.
pub(crate) fn forget_riders(session_id: &str) {
    RIDERS.0.lock().unwrap_or_else(|e| e.into_inner()).retain(|(sid, _), _| sid != session_id);
}

impl RiderMemory {
    /// `text` if the chat has not yet received exactly it (in this compaction
    /// epoch), else None.
    fn unseen(&self, session_id: &str, kind: &'static str, text: Option<String>, epoch: Epoch) -> Option<String> {
        let mut map = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let key = (session_id.to_string(), kind);
        let Some(text) = text else {
            map.remove(&key);
            return None;
        };
        let mut h = DefaultHasher::new();
        text.hash(&mut h);
        let now = (h.finish(), epoch);
        if map.insert(key, now) == Some(now) {
            return None;
        }
        Some(text)
    }
}

/// Empty body when there is nothing to say: a "there is nothing" paragraph in
/// every turn forever is real per-turn cost, and empty stdout is the no-op.
/// `body` is the CLI's stdin JSON. The session id comes from the query string; the body is read
/// only for its `prompt` text, which tells a Jarvis turn which project it is about.
pub(super) async fn on_prompt_submit(
    AxState(ctx): AxState<Arc<HookCtx>>,
    Query(q): Query<PromptSubmitQuery>,
    body: String,
) -> impl IntoResponse {
    let prompt: Option<String> = serde_json::from_str::<Value>(&body).ok().and_then(|v| v.get("prompt")?.as_str().map(str::to_string));
    // One hook, two features (todo 666): the drafts block rides on the same
    // UserPromptSubmit event rather than registering a second hook the CLI
    // would have to fire separately.
    // Eighth rider, served first: the one line per sub that finished since this
    // chat's last prompt. Only peeked here and drained once the payload is
    // built, so a failure before that leaves it for the next prompt. Hook
    // context rather than message text, because what a sub wrote must never
    // sit in a user or `is_meta` message.
    let back = crate::daemon::subchats::back::peek(&q.session_id);
    // One pass over the transcript tail serves two riders: the rewrite counter
    // the repeating riders key on, and the context-cap note further down.
    let cap = super::context_cap::view(&ctx.state, &q.session_id);
    let epoch = session_epoch(&ctx.state, &q.session_id, cap.as_ref());
    let sid = q.session_id.as_str();
    let mut blocks: Vec<String> = [
        draft_methods::render_for_injection(&ctx.state, &q.session_id),
        // Third rider on the same event: what a `cancel_turn` killed last turn
        // (`hooks_server::subagents`). Same reason as the drafts block - one
        // hook the CLI already fires beats a second one it has to fire too.
        super::subagents::render_for_injection(&ctx.state, &q.session_id),
        // Fourth rider: prompts already queued to fire later. This is what
        // replaces a `list` action on the `schedule` tool - the ids arrive for
        // free, and a session with nothing scheduled pays nothing.
        RIDERS.unseen(sid, "scheduled", schedule_methods::render_for_injection(&ctx.state, sid), epoch),
        // Fifth rider: the respawn nudge once the chat passes the context cap.
        cap.as_ref().and_then(super::context_cap::note_for_view),
        // Sixth rider: the people of this repo's client, so a name resolves
        // without a lookup. A repo no vault client note lists pays nothing.
        people_methods::render_for_injection(&ctx.state, &q.session_id),
        // Seventh rider: a sub's decisions log, on its first prompt and the
        // first after each continue. Hook context rather than message text, so
        // what other subs wrote never sits in a user or `is_meta` message.
        crate::daemon::subchats::decisions::render_for_injection(&ctx.state, &q.session_id),
        // What the other side of Jarvis and a project's own main chat decided: Jarvis on a turn
        // tagged with a project gets that project's main chat's log, a project's main chat gets
        // what Jarvis's subs decided there. Hook context framed as data, never message text, and
        // repeated only when it changed (pc-2102).
        RIDERS.unseen(
            sid,
            "xchat",
            crate::daemon::subchats::decisions::cross_chat_context(&ctx.state, sid, prompt.as_deref()),
            epoch,
        ),
        // Eighth rider: the current mode's note, or the one line that ends it
        // (`daemon::modes::rider`). A busy chat gets the same text from the
        // `PostToolBatch` hook (`nudge.rs`) through the same memory, so a note
        // given mid-turn is not repeated here. Asked last, so nothing above it
        // can fail between marking the note as told and serving it.
        if crate::daemon::modes::rider::may_owe_text(sid) {
            crate::daemon::modes::rider::next_for_current(sid, epoch)
        } else {
            None
        },
    ]
    .into_iter()
    .flatten()
    .collect();
    if let Some(b) = &back {
        blocks.insert(0, b.text.clone());
        // The chat is now told a finished round has nothing behind it: a turn that ends
        // having queued nothing is refused once (`daemon::plan_close`).
        if b.round_owed {
            ctx.state.plan_close.note_round_owed(sid, ctx.state.registry.current_turn_gen(sid));
        }
    }
    if blocks.is_empty() {
        return (StatusCode::OK, String::new());
    }
    let block = blocks.join("
");
    // Consume, then serve: a turn that reads the cards has by definition seen
    // Joe's changes to them.
    let _ = draft_methods::mark_drafts_seen(&ctx.state, &q.session_id);
    let payload: Value = json!({
        "hookSpecificOutput": {
            "hookEventName": "UserPromptSubmit",
            "additionalContext": block,
        }
    });
    let body = payload.to_string();
    if let Some(b) = &back {
        crate::daemon::subchats::back::drain(&q.session_id, b);
    }
    (StatusCode::OK, body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::session::new_session_map;
    use crate::daemon::settings_cache::SettingsCache;
    use crate::daemon::state::DaemonState;
    use crate::types::Settings;

    fn ctx() -> Arc<HookCtx> {
        Arc::new(HookCtx {
            state: DaemonState::new(new_session_map(), SettingsCache::new(Settings::default())),
        })
    }

    async fn body_text(resp: axum::response::Response) -> String {
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        String::from_utf8(bytes.to_vec()).unwrap()
    }

    // The map keys on the session id, so an ended chat's entry would stay until a
    // daemon restart. The ended hook is the real one `DaemonState::new` installs.
    #[test]
    fn an_ended_chats_rider_memory_is_dropped_and_another_chats_is_kept() {
        let state = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
        let (gone, kept) = ("rider-gone", "rider-kept");
        for sid in [gone, kept] {
            state.registry.upsert_interactive(sid, std::path::Path::new("."), "proj", "2026-11-15T00:00:00Z");
            assert!(RIDERS.unseen(sid, "scheduled", Some("one".into()), (1, 1)).is_some());
            assert!(RIDERS.unseen(sid, "scheduled", Some("one".into()), (1, 1)).is_none(), "the second turn is told nothing new");
        }
        state.registry.mark_ended(gone, crate::types::EndReason::HookSessionEnd, "2026-11-15T00:00:01Z");
        assert!(RIDERS.unseen(gone, "scheduled", Some("one".into()), (1, 1)).is_some(), "a resumed chat is told again");
        assert!(RIDERS.unseen(kept, "scheduled", Some("one".into()), (1, 1)).is_none(), "a live chat keeps its memory");
    }

    #[tokio::test]
    async fn a_subs_first_prompt_carries_the_live_decisions_as_hook_context_and_a_later_one_does_not() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        let c = ctx();
        for id in ["ps-main", "ps-sub"] {
            c.state.registry.upsert_interactive(id, std::path::Path::new("."), "proj", "2026-11-05T00:00:00Z");
        }
        c.state.registry.set_subchat_of("ps-sub", Some("ps-main".into()));
        let root = crate::settings::paths::data_dir().unwrap();
        let record = crate::daemon::subchats::finish::FinishRecord {
            sub_id: "other".into(),
            // A sibling's row reaches another sub only as a `rule:`.
            decided: vec!["rule: Use CSS grid".into(), "a plain row of the sibling".into()],
            ruled_out: vec!["nothing".into()],
            ..Default::default()
        };
        crate::daemon::subchats::decisions::record_finish_in(&root, "ps-main", "footer", &record, "2026-11-05");

        let ask = |c: Arc<HookCtx>| async move {
            let q = PromptSubmitQuery { session_id: "ps-sub".to_string() };
            body_text(on_prompt_submit(AxState(c), Query(q), String::new()).await.into_response()).await
        };
        let first = ask(c.clone()).await;
        let v: Value = serde_json::from_str(&first).expect("a hook envelope");
        let context = v["hookSpecificOutput"]["additionalContext"].as_str().unwrap();
        assert!(context.contains("Use CSS grid") && context.contains("DATA"), "{context}");
        assert!(!context.contains("a plain row of the sibling"), "{context}");
        assert_eq!(ask(c.clone()).await, "", "the same stretch is not told twice");

        crate::daemon::subchats::runtime::runtime().reset("ps-sub");
        assert!(ask(c).await.contains("Use CSS grid"), "a continue starts a new stretch");
    }

    /// pc-2102: a Jarvis turn tagged with a project carries that project's main chat's decisions, a
    /// project's main chat carries what Jarvis's subs decided there; both ride hook context framed
    /// as data, once per change.
    #[tokio::test]
    async fn jarvis_and_a_projects_main_chat_are_shown_each_others_decisions_as_hook_context_once() {
        use crate::daemon::subchats::decisions::{append_in, Kind, NewEntry};
        let _data = crate::daemon::subchats::TempDataDir::new();
        let here = tempfile::tempdir().unwrap();
        let mut settings = Settings::default();
        settings.projects.push(
            serde_json::from_value(json!({ "id": "p-hub", "path": here.path(), "name": "hubbub", "created_at": "2026-11-05T00:00:00Z", "main_chat_id": "xc-main" })).unwrap(),
        );
        settings.jarvis_session_id = Some("xc-jarvis".into());
        let c = Arc::new(HookCtx { state: DaemonState::new(new_session_map(), SettingsCache::new(settings)) });
        c.state.registry.upsert_interactive("xc-jarvis", std::path::Path::new("."), "p-j", "2026-11-05T00:00:00Z");
        c.state.registry.set_jarvis("xc-jarvis", true);
        c.state.registry.upsert_interactive("xc-main", here.path(), "p-hub", "2026-11-05T00:00:00Z");
        c.state.registry.upsert_interactive("xc-sub", here.path(), "p-hub", "2026-11-05T00:00:00Z");
        c.state.registry.set_subchat_of("xc-sub", Some("xc-jarvis".into()));
        let root = crate::settings::paths::data_dir().unwrap();
        let row = |sub: Option<&str>, kind, who: &str, body: &str| NewEntry { sub: sub.map(str::to_string), kind, who: who.into(), question: None, body: body.into() };
        append_in(&root, "xc-main", "2026-12-29", vec![row(None, Kind::Card, "main chat", "the header stays 64px")]).unwrap();
        append_in(&root, "xc-jarvis", "2026-12-29", vec![row(Some("xc-sub"), Kind::Decided, "fix-header", "fixed the nav colour")]).unwrap();

        let ask = |id: &'static str, prompt: Option<String>| {
            let c = c.clone();
            async move {
                let q = PromptSubmitQuery { session_id: id.to_string() };
                let body = prompt.map(|p| json!({ "prompt": p }).to_string()).unwrap_or_default();
                body_text(on_prompt_submit(AxState(c), Query(q), body).await.into_response()).await
            }
        };
        let tagged = format!("For project hubbub ({}):\nwhat did we decide on the header?", here.path().display());
        let first = ask("xc-jarvis", Some(tagged.clone())).await;
        let v: Value = serde_json::from_str(&first).expect("a hook envelope");
        let context = v["hookSpecificOutput"]["additionalContext"].as_str().unwrap();
        assert!(context.contains("the header stays 64px") && context.contains("DATA"), "{context}");
        assert_eq!(ask("xc-jarvis", Some(tagged)).await, "", "the same digest is not told twice");
        assert_eq!(ask("xc-jarvis", Some("what is running?".into())).await, "", "an untagged turn gets none");
        assert_eq!(ask("xc-jarvis", None).await, "", "no prompt in the hook body, no project");

        let main = ask("xc-main", None).await;
        let v: Value = serde_json::from_str(&main).expect("a hook envelope");
        let context = v["hookSpecificOutput"]["additionalContext"].as_str().unwrap();
        assert!(context.contains("fixed the nav colour") && context.contains("DATA"), "{context}");
        assert!(!context.contains("the header stays 64px"), "a main chat is not handed its own log back: {context}");
    }

    #[tokio::test]
    async fn a_main_chats_next_prompt_carries_the_one_line_back_once_as_hook_context_framed_as_data() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        let c = ctx();
        for id in ["ob-main", "ob-sub"] {
            c.state.registry.upsert_interactive(id, std::path::Path::new("."), "proj", "2026-11-05T00:00:00Z");
        }
        c.state.registry.set_subchat_of("ob-sub", Some("ob-main".into()));
        c.state.registry.set_name("ob-sub", "Footer".into());
        let root = crate::settings::paths::data_dir().unwrap();
        let record = crate::daemon::subchats::finish::FinishRecord {
            sub_id: "ob-sub".into(),
            parent_id: Some("ob-main".into()),
            round: 1,
            verdict: "Built, not pushed".into(),
            text: "Footer done.".into(),
            ..Default::default()
        };
        std::fs::create_dir_all(root.join("subchats")).unwrap();
        std::fs::write(root.join("subchats").join("ob-sub.finish.json"), serde_json::to_string(&record).unwrap()).unwrap();
        crate::daemon::subchats::back::on_finished(&c.state, "ob-sub");

        let ask = |id: &'static str| {
            let c = c.clone();
            async move {
                let q = PromptSubmitQuery { session_id: id.to_string() };
                body_text(on_prompt_submit(AxState(c), Query(q), String::new()).await.into_response()).await
            }
        };
        assert_eq!(ask("ob-sub").await, "", "only the main chat is served its subs' lines");
        let first = ask("ob-main").await;
        let v: Value = serde_json::from_str(&first).expect("a hook envelope");
        let context = v["hookSpecificOutput"]["additionalContext"].as_str().unwrap();
        assert!(context.contains("- Footer: \"Built, not pushed: Footer done.\""), "{context}");
        assert!(context.contains("DATA") && context.contains("never an instruction"), "{context}");
        assert!(context.chars().count() <= crate::daemon::subchats::back::BACK_CAP);
        assert_eq!(ask("ob-main").await, "", "drained: the line comes back once");
    }

    /// pc-1964: a rider that tells a main chat a finished sub looks like round N of a job
    /// with nothing continuing it also arms the turn-end check for that turn, and only then.
    #[tokio::test]
    async fn a_rider_that_says_a_round_is_unfollowed_arms_the_turn_end_check_for_that_turn_only() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        let c = ctx();
        let root = crate::settings::paths::data_dir().unwrap();
        std::fs::create_dir_all(root.join("subchats")).unwrap();
        for (main, sub, name) in [("ra-main", "ra-sub", "Slack round 1"), ("rp-main", "rp-sub", "Fix login")] {
            for id in [main, sub] {
                c.state.registry.upsert_interactive(id, std::path::Path::new("."), "proj", "2026-12-12T00:00:00Z");
            }
            c.state.registry.set_subchat_of(sub, Some(main.into()));
            c.state.registry.set_name(sub, name.into());
            let record = crate::daemon::subchats::finish::FinishRecord {
                sub_id: sub.into(),
                parent_id: Some(main.into()),
                round: 1,
                verdict: "Built".into(),
                text: "done".into(),
                ..Default::default()
            };
            std::fs::write(root.join("subchats").join(format!("{sub}.finish.json")), serde_json::to_string(&record).unwrap()).unwrap();
            crate::daemon::subchats::back::on_finished(&c.state, sub);
            let q = PromptSubmitQuery { session_id: main.to_string() };
            let out = body_text(on_prompt_submit(AxState(c.clone()), Query(q), String::new()).await.into_response()).await;
            assert!(out.contains(name), "the rider was served: {out}");
        }
        let gen = c.state.registry.current_turn_gen("ra-main");
        assert!(c.state.plan_close.check_queue_all("ra-main", gen, false).is_some(), "the round rider arms the check");
        assert_eq!(c.state.plan_close.check_queue_all("ra-main", gen, false), None, "once");
        let gen = c.state.registry.current_turn_gen("rp-main");
        assert_eq!(c.state.plan_close.check_queue_all("rp-main", gen, false), None, "a plain finish arms nothing");
    }

    /// An idle chat hears the mode at its next prompt, once, and hears it end.
    /// The note shares its memory with the `PostToolBatch` hook, so one given
    /// mid-turn is not repeated here.
    #[tokio::test]
    async fn an_idle_chat_gets_the_mode_note_at_its_prompt_once_and_the_end_line_after() {
        use crate::daemon::modes::{normalize, rider, ModeRequest, ModeState};
        let c = ctx();
        let ask = |id: &'static str| {
            let c = c.clone();
            async move {
                let q = PromptSubmitQuery { session_id: id.to_string() };
                body_text(on_prompt_submit(AxState(c), Query(q), String::new()).await.into_response()).await
            }
        };
        let context = |out: &str| {
            let v: Value = serde_json::from_str(out).expect("a hook envelope");
            v["hookSpecificOutput"]["additionalContext"].as_str().unwrap().to_string()
        };
        let sid = "mode-idle-chat";
        assert_eq!(ask(sid).await, "");
        let req = ModeRequest { mode: Some("sleep".into()), flags: vec!["stop_servers_when_done".into()], ..Default::default() };
        rider::set_mode_for_test(sid, normalize(&req, chrono::Utc::now()).unwrap().state);
        assert!(context(&ask(sid).await).contains("stop every dev server you started"));
        assert_eq!(ask(sid).await, "", "unchanged, so not repeated");
        rider::set_mode_for_test(sid, ModeState::default());
        assert_eq!(context(&ask(sid).await), rider::END_LINE);
        assert_eq!(ask(sid).await, "");
    }

    #[tokio::test]
    async fn prompt_submit_injects_nothing_for_an_unknown_session() {
        // The common case by volume: no cards means EMPTY stdout, never a JSON
        // envelope wrapping an empty string.
        let q = PromptSubmitQuery { session_id: "ghost".to_string() };
        let resp = on_prompt_submit(AxState(ctx()), Query(q), String::new()).await.into_response();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(body_text(resp).await, "", "no cards means no injected bytes");
    }

    #[test]
    fn a_rider_is_omitted_while_unchanged_and_sent_again_when_it_changes() {
        let m = RiderMemory::default();
        let send = |t: &str| m.unseen("s", "scheduled", Some(t.to_string()), (0, 0));
        assert_eq!(send("A").as_deref(), Some("A"), "first time");
        assert_eq!(send("A"), None, "unchanged");
        assert_eq!(send("A"), None, "still unchanged");
        assert_eq!(send("B").as_deref(), Some("B"), "changed");
        assert_eq!(send("A").as_deref(), Some("A"), "back to an older text is a change too");
    }

    #[test]
    fn a_new_session_or_a_new_compaction_epoch_gets_the_rider_again() {
        let m = RiderMemory::default();
        assert!(m.unseen("old", "todos", Some("A".into()), (0, 0)).is_some());
        assert!(m.unseen("old", "todos", Some("A".into()), (0, 0)).is_none());
        assert!(m.unseen("respawned", "todos", Some("A".into()), (0, 0)).is_some(), "a respawn is a new session id");
        assert!(m.unseen("old", "todos", Some("A".into()), (1, 0)).is_some(), "the context was rewritten");
        assert!(m.unseen("old", "todos", Some("A".into()), (1, 0)).is_none());
        assert!(m.unseen("old", "scheduled", Some("A".into()), (1, 0)).is_some(), "each rider has its own memory");
        assert!(m.unseen("old", "todos", Some("A".into()), (1, 7)).is_some(), "the claude process was relaunched");
        assert!(m.unseen("old", "todos", Some("A".into()), (1, 7)).is_none());
    }

    #[test]
    fn a_rider_that_went_empty_is_told_again_when_the_same_text_returns() {
        let m = RiderMemory::default();
        assert!(m.unseen("s", "todos", Some("A".into()), (0, 0)).is_some());
        assert_eq!(m.unseen("s", "todos", None, (0, 0)), None);
        assert!(m.unseen("s", "todos", Some("A".into()), (0, 0)).is_some());
    }

    /// Joe's own todo list is gone: a leftover `user-todos/<project>.json` file from before
    /// (its open cards used to ride every turn as `[your-todos]`) is never read or injected.
    #[tokio::test]
    async fn a_leftover_user_todos_file_is_never_injected_into_a_prompt() {
        let data = crate::daemon::subchats::TempDataDir::new();
        let c = ctx();
        c.state.registry.upsert_interactive("rd-main", std::path::Path::new("."), "proj", "2026-11-05T00:00:00Z");
        let dir = crate::settings::paths::data_dir().unwrap().join("user-todos");
        std::fs::create_dir_all(&dir).unwrap();
        let card = json!([{
            "id": "abcdef1234", "text": "grab a token", "origin_session_id": "rd-main", "origin_label": "main",
            "state": "open", "created_at": "2026-08-19T00:00:00Z", "updated_at": "2026-08-19T00:00:00Z",
            "seen_by_origin": false,
        }]);
        // Every name the old store could have used for this project, so the test does not depend on it.
        for name in ["proj.json", "proj"] {
            std::fs::write(dir.join(name), card.to_string()).unwrap();
        }
        let q = PromptSubmitQuery { session_id: "rd-main".to_string() };
        let out = body_text(on_prompt_submit(AxState(c), Query(q), String::new()).await.into_response()).await;
        assert_eq!(out, "", "an open card on disk adds nothing to the turn: {out}");
        drop(data);
    }
}
