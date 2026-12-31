use super::*;
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::daemon::subchats::{store_sub_brief, TempDataDir};
use crate::types::Settings;
use std::path::Path;

fn state() -> Arc<DaemonState> {
    DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()))
}

fn row(st: &DaemonState, id: &str) {
    if st.registry.get(id).is_none() {
        st.registry.upsert_interactive(id, Path::new("."), "proj", "2026-11-12T00:00:00Z");
    }
}

/// A started sub of `main` that stopped without finishing.
fn idle_sub(st: &DaemonState, main: &str, id: &str, name: &str) {
    row(st, main);
    row(st, id);
    st.registry.set_subchat_of(id, Some(main.to_string()));
    st.registry.set_name(id, name.to_string());
    store_sub_brief(id, main);
}

fn wakes(st: &DaemonState, main: &str) -> Vec<String> {
    st.repo_channel_wakes.lock().unwrap().get(main).map(|q| q.iter().map(|l| l.text.clone()).collect()).unwrap_or_default()
}

async fn cards(st: &Arc<DaemonState>) -> usize {
    st.list_prompts().await.into_iter().filter(|p| p["payload"]["card_kind"] == "subchat_unfinished").count()
}

fn t0() -> DateTime<Utc> {
    DateTime::parse_from_rfc3339("2026-12-29T12:00:00Z").unwrap().with_timezone(&Utc)
}

/// A sub that last spoke `hours` before `t0()`.
fn quiet_for(hours: i64) -> impl Fn(&Instance) -> Option<DateTime<Utc>> + Sync {
    move |_| Some(t0() - chrono::Duration::hours(hours))
}

fn has_transcript(_: &str) -> bool {
    true
}

fn stranded(st: &DaemonState, id: &str, hours: i64) -> bool {
    let inst = st.registry.get(id).unwrap();
    is_stranded(st, &inst, &[], t0(), &quiet_for(hours), &has_transcript)
}

#[test]
fn an_idle_unfinished_sub_past_the_limit_is_stranded() {
    let _d = TempDataDir::new();
    let st = state();
    idle_sub(&st, "m", "s", "header");
    assert!(stranded(&st, "s", 7));
    assert!(!stranded(&st, "s", 1), "a short silence is a sub between two messages");
}

#[test]
fn a_sub_that_something_will_still_wake_is_not_stranded() {
    let _d = TempDataDir::new();
    let st = state();
    idle_sub(&st, "m", "busy", "busy");
    st.registry.set_busy("busy", true);
    assert!(!stranded(&st, "busy", 9));

    idle_sub(&st, "m", "done", "done");
    st.registry.set_subchat_finished("done", true);
    assert!(!stranded(&st, "done", 9), "a finished sub is finished");

    idle_sub(&st, "m", "waits", "waits");
    st.registry.set_declared_wait("waits", Some(("the header sub".into(), Some("s-id".into()))));
    assert!(!stranded(&st, "waits", 9), "a wait the sub declared is its own");

    idle_sub(&st, "m", "joe", "joe");
    st.registry.set_frozen("joe", true);
    assert!(!stranded(&st, "joe", 9), "Joe's own pause is his to lift");

    idle_sub(&st, "m", "asks", "asks");
    st.registry.set_awaiting("asks", Some("question".into()));
    assert!(!stranded(&st, "asks", 9), "his answer will wake it");
}

#[test]
fn a_sub_whose_main_chat_is_gone_is_not_this_modules() {
    let _d = TempDataDir::new();
    let st = state();
    idle_sub(&st, "m", "s", "header");
    st.registry.set_subchat_of("s", Some("nobody".into()));
    assert!(!stranded(&st, "s", 9), "the orphan sweep owns a sub with no main chat");
}

/// A sub that wrote an 8 step plan and stopped on step 1.
fn stopped_at_step_one(st: &DaemonState, main: &str, id: &str) {
    idle_sub(st, main, id, "fx-a");
    let steps = (1..=8)
        .map(|n| crate::types::PlanStepSnapshot { text: format!("step {n}"), status: if n == 1 { "active" } else { "pending" }.into() })
        .collect();
    st.registry.set_plan(id, Some(steps));
}

fn quiet_for_minutes(minutes: i64) -> impl Fn(&Instance) -> Option<DateTime<Utc>> + Sync {
    move |_| Some(t0() - chrono::Duration::minutes(minutes))
}

fn stranded_minutes(st: &DaemonState, id: &str, minutes: i64) -> bool {
    let inst = st.registry.get(id).unwrap();
    is_stranded(st, &inst, &[], t0(), &quiet_for_minutes(minutes), &has_transcript)
}

/// pc-2087: a sub that stopped at step 1 of 8 was never told to its main chat; the 6 hour limit
/// is for a sub with nothing left to do, not one that stopped with a plan open.
#[test]
fn a_sub_that_stopped_with_its_plan_open_is_stranded_after_ten_minutes_not_six_hours() {
    let _d = TempDataDir::new();
    let st = state();
    stopped_at_step_one(&st, "m", "s");
    assert!(!stranded_minutes(&st, "s", 9), "a short silence is a sub between two messages");
    assert!(stranded_minutes(&st, "s", 11));

    idle_sub(&st, "m", "no-plan", "no plan");
    assert!(!stranded_minutes(&st, "no-plan", 11), "no plan, no reason to say it stopped early");

    idle_sub(&st, "m", "done-plan", "done plan");
    let all_done = vec![crate::types::PlanStepSnapshot { text: "only step".into(), status: "done".into() }];
    st.registry.set_plan("done-plan", Some(all_done));
    assert!(!stranded_minutes(&st, "done-plan", 11), "a plan with nothing open is the 6 hour rule's");
}

#[test]
fn a_sub_with_its_plan_open_that_something_will_still_wake_is_not_stranded() {
    let _d = TempDataDir::new();
    let st = state();
    stopped_at_step_one(&st, "m", "asks");
    st.registry.set_awaiting("asks", Some("question".into()));
    assert!(!stranded_minutes(&st, "asks", 60), "it waits on Joe's question card");

    stopped_at_step_one(&st, "m", "waits");
    st.registry.set_declared_wait("waits", Some(("the header sub".into(), Some("s-id".into()))));
    assert!(!stranded_minutes(&st, "waits", 60), "a wait it declared");

    stopped_at_step_one(&st, "m", "bg");
    st.registry.set_turn_activity("bg", crate::sessions::registry_turn::TurnActivity::WaitingOnProcess);
    assert!(!stranded_minutes(&st, "bg", 60), "a background job is running");

    stopped_at_step_one(&st, "m", "busy");
    st.registry.set_busy("busy", true);
    assert!(!stranded_minutes(&st, "busy", 60));
}

#[tokio::test]
async fn a_sub_idle_at_step_one_of_eight_wakes_its_main_chat_once_and_says_so() {
    let _d = TempDataDir::new();
    let st = state();
    stopped_at_step_one(&st, "m", "s");
    let last = quiet_for_minutes(11);

    let first = tick_with(&st, t0(), &last, &has_transcript).await;
    assert_eq!(first.wake, ["s"]);
    let lines = wakes(&st, "m");
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert!(lines[0].contains("idle 11 min") && lines[0].contains("8 of 8 plan steps still open"), "{}", lines[0]);

    let again = tick_with(&st, t0() + chrono::Duration::minutes(2), &last, &has_transcript).await;
    assert_eq!(again, Due::default(), "once per stop");
    assert_eq!(wakes(&st, "m").len(), 1);
}

/// A restored durable card leaves `awaiting` unset; the open card itself still keeps the sub out.
#[tokio::test]
async fn a_sub_with_an_open_question_card_is_not_told_to_its_main_chat_even_without_awaiting() {
    let _d = TempDataDir::new();
    let st = state();
    stopped_at_step_one(&st, "m", "s");
    st.add_prompt(
        "q1",
        "question-requested",
        serde_json::json!({"id": "q1", "session_id": "s", "questions": []}),
        true,
    )
    .await;
    let due = tick_with(&st, t0(), &quiet_for_minutes(11), &has_transcript).await;
    assert_eq!(due, Due::default());
    assert!(wakes(&st, "m").is_empty());
}

/// The sub stopped with its child still alive, which the 6 hour rule never counted.
#[cfg(windows)]
#[tokio::test]
async fn an_idle_sub_with_a_live_child_and_an_open_plan_is_stranded_too() {
    let _d = TempDataDir::new();
    let st = state();
    stopped_at_step_one(&st, "m", "s");
    let mut child = crate::daemon::session_test_support::spawn_fake_session(&st.sessions, "s").await;
    assert!(stranded_minutes(&st, "s", 11));
    idle_sub(&st, "m", "no-plan", "no plan");
    let mut other = crate::daemon::session_test_support::spawn_fake_session(&st.sessions, "no-plan").await;
    assert!(!stranded_minutes(&st, "no-plan", 60 * 7), "without a plan a live child is still the sub's own business");
    let _ = child.kill().await;
    let _ = other.kill().await;
}

#[tokio::test]
async fn the_main_chat_is_woken_once_then_joe_gets_one_card() {
    let _d = TempDataDir::new();
    let st = state();
    idle_sub(&st, "m", "s", "header");
    let last = quiet_for(7);

    let first = tick_with(&st, t0(), &last, &has_transcript).await;
    assert_eq!(first.wake, ["s"]);
    let lines = wakes(&st, "m");
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert!(lines[0].contains("header") && lines[0].contains("action end"), "{}", lines[0]);
    assert_eq!(cards(&st).await, 0, "the main chat decides first");

    let again = tick_with(&st, t0() + chrono::Duration::minutes(5), &last, &has_transcript).await;
    assert_eq!(again, Due::default(), "a second pass wakes nobody and asks nobody");
    assert_eq!(wakes(&st, "m").len(), 1);

    let later = tick_with(&st, t0() + chrono::Duration::seconds(FALLBACK_SECS + 1), &last, &has_transcript).await;
    assert_eq!(later.card, ["s"]);
    assert_eq!(cards(&st).await, 1, "still stranded after the main chat's time: Joe's card");

    let next = tick_with(&st, t0() + chrono::Duration::seconds(FALLBACK_SECS + 120), &last, &has_transcript).await;
    assert_eq!(next, Due::default(), "a card Joe skipped is not raised every minute");
    assert_eq!(cards(&st).await, 1);
}

// ---- pc-2121: a sub that finished, was sent on and only sent a message is waiting, not stranded ----

fn call(name: &str, input: serde_json::Value) -> String {
    serde_json::json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "t1", "name": name, "input": input}]}}).to_string()
}

fn result() -> String {
    serde_json::json!({"type": "user", "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t1", "content": "ok"}]}}).to_string()
}

fn joe(text: &str) -> String {
    serde_json::json!({"type": "user", "message": {"role": "user", "content": text}}).to_string()
}

fn tail(lines: &[String]) -> String {
    lines.join("\n")
}

const SEND: &str = "mcp__cc_conductor__send_message";

/// A call and a result carry their own ids, so a result only vouches for the call it answers.
#[test]
fn a_result_only_vouches_for_the_call_with_its_own_id() {
    let with_id = |id: &str| {
        serde_json::json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": id, "name": SEND, "input": {"kind": "report", "text": "done"}}]}}).to_string()
    };
    let answer = |id: &str, content: &str| {
        serde_json::json!({"type": "user", "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": id, "content": content}]}}).to_string()
    };
    assert!(!last_act::last_act_is_a_report(&tail(&[with_id("a"), answer("b", "ok")])), "another call's result is no answer");
    assert!(!last_act::last_act_is_a_report(&tail(&[with_id("a"), answer("a", "{\"ok\":false}"), answer("b", "ok")])), "a later ok result must not hide a refusal");
    assert!(last_act::last_act_is_a_report(&tail(&[with_id("a"), answer("a", "ok")])));
}

#[test]
fn a_transcript_ending_in_a_non_blocker_send_message_is_a_report() {
    let work = call("Edit", serde_json::json!({"file_path": "a.rs"}));
    let report = call(SEND, serde_json::json!({"kind": "report", "text": "done with the header"}));
    let status = call("mcp__cc_conductor__report_turn_status", serde_json::json!({"status": "done"}));
    assert!(last_act::last_act_is_a_report(&tail(&[joe("go on"), work.clone(), result(), report.clone(), result()])));
    assert!(last_act::last_act_is_a_report(&tail(&[work, result(), report, result(), status, result()])), "the status call every turn ends with is no act");
}

/// A progress note says the sub is mid-job; a rejected send draws nothing in the chat.
#[test]
fn a_progress_note_or_a_send_the_daemon_refused_is_not_a_report() {
    let note = |kind: &str| tail(&[call(SEND, serde_json::json!({"kind": kind, "text": "checking"})), result()]);
    assert!(!last_act::last_act_is_a_report(&note("plan")));
    assert!(!last_act::last_act_is_a_report(&note("ack")));
    assert!(last_act::last_act_is_a_report(&note("answer")));

    let send = call(SEND, serde_json::json!({"kind": "report", "text": "x"}));
    let refused = serde_json::json!({"type": "user", "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t1", "content": [{"type": "text", "text": "{\"ok\":false,\"error\":\"over the cap\"}"}]}]}}).to_string();
    assert!(!last_act::last_act_is_a_report(&tail(&[send.clone(), refused])), "a rejected send was never delivered");
    assert!(!last_act::last_act_is_a_report(&send), "a call with no result is not known to be delivered");
}

#[test]
fn a_blocker_or_other_last_act_or_a_later_message_is_not_a_report() {
    let blocker = call(SEND, serde_json::json!({"kind": "blocker", "text": "stuck on auth"}));
    assert!(!last_act::last_act_is_a_report(&tail(&[blocker, result()])), "a blocker is what a wake is for");
    let report = call(SEND, serde_json::json!({"kind": "report", "text": "x"}));
    let edit = call("Edit", serde_json::json!({"file_path": "a.rs"}));
    assert!(!last_act::last_act_is_a_report(&tail(&[report.clone(), result(), edit, result()])), "it worked after the message");
    assert!(!last_act::last_act_is_a_report(&tail(&[report, result(), joe("one more thing")])), "a message it never answered");
    assert!(!last_act::last_act_is_a_report("not json\n{\"type\":\"summary\"}"), "no tool call in the tail");
}

/// `finished_once` is the finish record; the transcript is the CLI's jsonl.
#[test]
fn only_a_sub_with_a_finish_record_counts_as_reporting() {
    let d = TempDataDir::new();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.jsonl");
    std::fs::write(&path, tail(&[call(SEND, serde_json::json!({"kind": "report", "text": "x"})), result()])).unwrap();
    let root = crate::settings::paths::data_dir().unwrap();

    assert!(!last_act::reported_after_finishing_in(&root, "s", Some(&path)), "never finished: its main chat would wait for it for good");
    crate::daemon::subchats::finish::write_record_in(&root, &crate::daemon::subchats::finish::FinishRecord { sub_id: "s".into(), round: 1, ..Default::default() }).unwrap();
    assert!(last_act::reported_after_finishing_in(&root, "s", Some(&path)));
    assert!(!last_act::reported_after_finishing_in(&root, "s", None), "no transcript, no proof");
    drop(d);
}

/// The wake the release gate of 0.2.189 called wasted: the sub finished, was continued, said
/// what it had to say and stopped.
#[tokio::test]
async fn a_sub_idle_after_only_a_send_message_is_not_woken_but_a_never_finished_one_still_is() {
    let _d = TempDataDir::new();
    let st = state();
    idle_sub(&st, "m", "sent", "sent");
    idle_sub(&st, "m", "never", "never");
    let last = quiet_for(7);

    let due = tick_reporting(&st, t0(), &last, &has_transcript, &|id| id == "sent").await;
    assert_eq!(due.wake, ["never"], "the sub that only reported is skipped, the one that never finished is woken");
    let lines = wakes(&st, "m");
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert!(lines[0].contains("never") && !lines[0].contains("sent"), "{}", lines[0]);
}

/// A plan with steps open says it stopped mid-job, whatever it sent last.
#[tokio::test]
async fn a_reporting_sub_with_its_plan_open_is_still_woken() {
    let _d = TempDataDir::new();
    let st = state();
    stopped_at_step_one(&st, "m", "s");
    let due = tick_reporting(&st, t0(), &quiet_for_minutes(11), &has_transcript, &|_| true).await;
    assert_eq!(due.wake, ["s"]);
}

#[tokio::test]
async fn a_sub_that_works_again_loses_its_marks_and_is_news_next_time() {
    let _d = TempDataDir::new();
    let st = state();
    idle_sub(&st, "m", "s", "header");
    let quiet = quiet_for(7);
    assert_eq!(tick_with(&st, t0(), &quiet, &has_transcript).await.wake, ["s"]);

    // It spoke an hour ago: no longer stranded, so its marks go.
    let spoke = quiet_for(1);
    assert_eq!(tick_with(&st, t0() + chrono::Duration::minutes(1), &spoke, &has_transcript).await, Due::default());
    let marks = read_unlocked();
    assert!(marks.is_empty(), "{marks:?}");

    // Idle again for hours later: the main chat hears about it again.
    let again = tick_with(&st, t0() + chrono::Duration::hours(8), &quiet_for(8), &has_transcript).await;
    assert_eq!(again.wake, ["s"]);
}
