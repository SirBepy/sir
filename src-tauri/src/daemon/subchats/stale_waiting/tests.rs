use super::*;
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::daemon::subchats::{store_sub_brief, TempDataDir};
use crate::sessions::registry_turn::TurnActivity;
use crate::types::Settings;
use serde_json::json;
use std::path::Path;

fn state() -> Arc<DaemonState> {
    DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()))
}

/// An idle plain chat that ended its last turn on "waiting".
fn waiting_chat(st: &DaemonState, id: &str) {
    st.registry.upsert_interactive(id, Path::new("."), "proj", "2026-12-20T00:00:00Z");
    st.registry.set_name(id, "Sir Piggy release check".to_string());
    st.registry.set_awaiting(id, Some("waiting".into()));
}

fn t0() -> DateTime<Utc> {
    DateTime::parse_from_rfc3339("2026-12-29T12:00:00Z").unwrap().with_timezone(&Utc)
}

/// A chat that last spoke `hours` before `t0()`.
fn quiet_for(hours: i64) -> impl Fn(&Instance) -> Option<DateTime<Utc>> + Sync {
    move |_| Some(t0() - chrono::Duration::hours(hours))
}

fn stale(st: &DaemonState, id: &str, hours: i64) -> bool {
    is_stale(st, &st.registry.get(id).unwrap(), t0(), &quiet_for(hours))
}

fn wakes(st: &DaemonState, id: &str) -> Vec<String> {
    st.repo_channel_wakes.lock().unwrap().get(id).map(|q| q.iter().map(|l| l.text.clone()).collect()).unwrap_or_default()
}

fn open_rows(id: &str) -> Vec<card_log::CardEntry> {
    card_log::read(id).into_iter().filter(|e| e.alert.as_deref() == Some(Alert::StaleWaiting.slug()) && !e.retracted).collect()
}

#[test]
fn an_idle_chat_that_reported_waiting_is_stale_after_the_limit_only() {
    let _d = TempDataDir::new();
    let st = state();
    waiting_chat(&st, "sw-limit");
    assert!(stale(&st, "sw-limit", 4));
    assert!(!stale(&st, "sw-limit", 1), "a short wait is a chat between two steps");
}

#[test]
fn a_chat_that_something_will_wake_or_that_is_not_waiting_is_not_stale() {
    let _d = TempDataDir::new();
    let st = state();
    waiting_chat(&st, "sw-busy");
    st.registry.set_busy("sw-busy", true);
    assert!(!stale(&st, "sw-busy", 9));

    waiting_chat(&st, "sw-done");
    st.registry.set_awaiting("sw-done", Some("done".into()));
    assert!(!stale(&st, "sw-done", 9), "a finished chat is not waiting");

    waiting_chat(&st, "sw-job");
    st.registry.set_turn_activity("sw-job", TurnActivity::WaitingOnProcess);
    assert!(!stale(&st, "sw-job", 9), "its own background job wakes it");

    waiting_chat(&st, "sw-sched");
    st.registry.set_turn_activity("sw-sched", TurnActivity::WaitingOnSchedule);
    assert!(!stale(&st, "sw-sched", 9), "its scheduled wake wakes it");

    waiting_chat(&st, "sw-away");
    st.registry.set_frozen("sw-away", true);
    assert!(!stale(&st, "sw-away", 9), "Joe's own pause is his to lift");

    waiting_chat(&st, "sw-main");
    waiting_chat(&st, "sw-main-sub");
    st.registry.set_subchat_of("sw-main-sub", Some("sw-main".into()));
    store_sub_brief("sw-main-sub", "sw-main");
    assert!(!stale(&st, "sw-main", 9), "a chat waiting for its own sub is the stranded pass's");
    assert!(!stale(&st, "sw-main-sub", 9), "a sub that stopped is the stranded pass's too");

    waiting_chat(&st, "sw-jarvis");
    st.registry.set_jarvis("sw-jarvis", true);
    assert!(!stale(&st, "sw-jarvis", 9), "Jarvis waits for its workers by design");
}

#[test]
fn a_chat_that_says_it_waits_on_joe_is_left_alone() {
    let _d = TempDataDir::new();
    let st = state();
    waiting_chat(&st, "sw-joe");
    note_target("sw-joe", &json!({"label": "Joe to approve the card"}));
    assert!(!stale(&st, "sw-joe", 9));
    waiting_chat(&st, "sw-chat");
    note_target("sw-chat", &json!({"label": "SirSay chat"}));
    assert!(stale(&st, "sw-chat", 9));
}

#[tokio::test]
async fn a_stale_chat_is_woken_once_with_what_it_waited_for() {
    let _d = TempDataDir::new();
    let st = state();
    waiting_chat(&st, "sw-wake");
    note_target("sw-wake", &json!({"label": "SirSay chat to free the USB phone"}));
    let last = quiet_for(5);

    assert_eq!(tick_with(&st, t0(), &last).await.wake, ["sw-wake"]);
    let lines = wakes(&st, "sw-wake");
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert!(lines[0].contains("\"SirSay chat to free the USB phone\"") && lines[0].contains("5 h ago"), "{}", lines[0]);
    assert!(!lines[0].contains('\u{2014}'));

    assert!(tick_with(&st, t0() + chrono::Duration::minutes(5), &last).await.wake.is_empty(), "one wake per wait");
    assert_eq!(wakes(&st, "sw-wake").len(), 1);
}

#[tokio::test]
async fn a_chat_still_idle_after_its_wake_gets_one_feed_row_that_goes_when_it_moves() {
    let _d = TempDataDir::new();
    let st = state();
    waiting_chat(&st, "sw-row");
    let last = quiet_for(5);

    tick_with(&st, t0(), &last).await;
    assert!(open_rows("sw-row").is_empty(), "the chat gets its chance first");
    let due = tick_with(&st, t0() + chrono::Duration::minutes(FALLBACK_SECS / 60), &last).await;
    assert_eq!(due.card, ["sw-row"]);
    let rows = open_rows("sw-row");
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert!(rows[0].by_app && rows[0].text.contains("Sir Piggy release check") && rows[0].sub_id.is_none(), "{:?}", rows[0]);
    assert!(tick_with(&st, t0() + chrono::Duration::minutes(90), &last).await.card.is_empty(), "a row Joe skipped is not raised every minute");

    // The chat took a turn after the wake: its row is the problem that is over.
    st.registry.set_busy("sw-row", true);
    let root = crate::settings::paths::data_dir().unwrap();
    card_log::reconcile_alerts_in(&root, &st);
    assert!(open_rows("sw-row").is_empty());
}

#[tokio::test]
async fn a_woken_chat_that_waits_again_is_not_woken_a_second_time() {
    let _d = TempDataDir::new();
    let st = state();
    waiting_chat(&st, "sw-again");
    let last = quiet_for(5);
    tick_with(&st, t0(), &last).await;

    // The wake started a turn, which ended on "waiting" again: the mark survives the busy stretch.
    st.registry.set_busy("sw-again", true);
    tick_with(&st, t0() + chrono::Duration::minutes(2), &last).await;
    st.registry.set_busy("sw-again", false);
    let later = tick_with(&st, t0() + chrono::Duration::minutes(40), &last).await;
    assert!(later.wake.is_empty(), "{later:?}");
    assert_eq!(wakes(&st, "sw-again").len(), 1);
    assert_eq!(later.card, ["sw-again"], "the second stale wait goes to Joe");
}

#[tokio::test]
async fn a_chat_that_settles_forgets_its_mark_so_a_later_wait_is_woken_again() {
    let _d = TempDataDir::new();
    let st = state();
    waiting_chat(&st, "sw-settle");
    let last = quiet_for(5);
    tick_with(&st, t0(), &last).await;
    st.registry.set_awaiting("sw-settle", Some("done".into()));
    tick_with(&st, t0() + chrono::Duration::minutes(1), &last).await;
    st.registry.set_awaiting("sw-settle", Some("waiting".into()));
    assert_eq!(tick_with(&st, t0() + chrono::Duration::hours(6), &last).await.wake, ["sw-settle"]);
}

#[tokio::test]
async fn a_chat_idle_a_day_after_its_last_row_gets_the_row_again_but_no_second_wake() {
    let _d = TempDataDir::new();
    let st = state();
    waiting_chat(&st, "sw-day");
    let last = quiet_for(5);
    tick_with(&st, t0(), &last).await;
    tick_with(&st, t0() + chrono::Duration::minutes(40), &last).await;
    let next = tick_with(&st, t0() + chrono::Duration::hours(25), &last).await;
    assert!(next.wake.is_empty(), "{next:?}");
    assert_eq!(next.card, ["sw-day"]);
    assert_eq!(wakes(&st, "sw-day").len(), 1, "the wake is billed once per wait");
}

#[test]
fn the_wake_line_is_plain_words_and_names_the_label_only_when_known() {
    assert!(notice(Some("SirSay chat"), 300).contains("waiting for \"SirSay chat\" 5 h ago"));
    let bare = notice(None, 200);
    assert!(bare.starts_with("You reported waiting 3 h ago") && !bare.contains('"'), "{bare}");
    assert!(!notice(None, 190).contains('\u{2014}'));
}
