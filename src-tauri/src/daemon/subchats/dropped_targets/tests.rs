use super::*;
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::daemon::subchats::held::{self, Held, LaunchSpec, CARD_KIND};
use crate::daemon::subchats::{queued, store_sub_brief, TempDataDir};
use crate::types::Settings;
use std::path::Path;

fn state() -> Arc<DaemonState> {
    DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()))
}

/// A sub of `main` named `name`, held behind the subs in `after` (their ids, one per line).
fn queued_sub(st: &DaemonState, main: &str, id: &str, name: &str, after: &[&str]) {
    for row in [main, id] {
        if st.registry.get(row).is_none() {
            st.registry.upsert_interactive(row, Path::new("."), "proj", "2026-11-12T00:00:00Z");
        }
    }
    st.registry.set_subchat_of(id, Some(main.to_string()));
    st.registry.set_name(id, name.to_string());
    store_sub_brief(id, main);
    held::hold(
        st,
        Held {
            sub_id: id.to_string(),
            reason: "waiting".into(),
            after: Some(after.join("\n")),
            after_name: after.iter().map(|a| format!("{a}-name")).collect::<Vec<_>>().join("\n"),
            cleared: Vec::new(),
            launch: LaunchSpec { cwd: Path::new(".").to_path_buf(), first_message: "go".into(), ..LaunchSpec::default() },
        },
    )
    .unwrap();
}

/// A sub that is running, so a sub waiting for it is pending.
fn running_sub(st: &DaemonState, main: &str, id: &str) {
    for row in [main, id] {
        if st.registry.get(row).is_none() {
            st.registry.upsert_interactive(row, Path::new("."), "proj", "2026-11-12T00:00:00Z");
        }
    }
    st.registry.set_subchat_of(id, Some(main.to_string()));
}

fn launcher() -> impl Fn(Arc<DaemonState>, String) -> std::future::Ready<Result<(), String>> {
    |_st, id| std::future::ready(Err(format!("the test never starts {id}")))
}

async fn cards_of_kind(st: &Arc<DaemonState>) -> Vec<serde_json::Value> {
    st.list_prompts().await.into_iter().filter(|p| p["payload"]["card_kind"] == CARD_KIND).collect()
}

fn wakes(st: &DaemonState, main: &str) -> Vec<String> {
    st.repo_channel_wakes.lock().unwrap().get(main).map(|q| q.iter().map(|l| l.text.clone()).collect()).unwrap_or_default()
}

/// Makes the mark of `waiter` old enough to be announced.
fn age(waiter: &str) {
    let _g = FILE_LOCK.lock().unwrap();
    let mut store = read_unlocked();
    store.get_mut(waiter).expect("marked").since = 1;
    write_unlocked(&store);
}

/// pc-2019: the held-sub card says how many subs wait behind the one it asks about,
/// directly or through another queued sub, each counted once.
#[test]
fn count_behind_counts_every_queued_sub_in_the_chain_once() {
    let _d = TempDataDir::new();
    let st = state();
    running_sub(&st, "cb-main", "cb-root");
    queued_sub(&st, "cb-main", "cb-b", "b", &["cb-root"]);
    queued_sub(&st, "cb-main", "cb-c", "c", &["cb-b"]);
    // Waits on two links of the same chain: still one sub.
    queued_sub(&st, "cb-main", "cb-d", "d", &["cb-b", "cb-c"]);
    // Waits on something else entirely.
    running_sub(&st, "cb-main", "cb-other");
    queued_sub(&st, "cb-main", "cb-e", "e", &["cb-other"]);
    assert_eq!(count_behind("cb-root"), 3, "b, c and d, not e");
    assert_eq!(count_behind("cb-b"), 2);
    assert_eq!(count_behind("cb-d"), 0, "nothing waits on the last link");
    assert_eq!(count_behind("cb-nobody"), 0);
}

#[test]
fn count_behind_never_counts_the_sub_itself_even_when_a_wait_loops_back() {
    let _d = TempDataDir::new();
    let st = state();
    queued_sub(&st, "cl-main", "cl-a", "a", &["cl-b"]);
    queued_sub(&st, "cl-main", "cl-b", "b", &["cl-a"]);
    assert_eq!(count_behind("cl-a"), 1, "only b, and it ends");
}

#[tokio::test]
async fn waiters_of_a_sub_the_main_chat_drops_ask_joe_nothing_and_the_main_chat_hears_once() {
    let _d = TempDataDir::new();
    let st = state();
    running_sub(&st, "dm-main", "dm-root");
    queued_sub(&st, "dm-main", "dm-t1", "first", &["dm-root"]);
    queued_sub(&st, "dm-main", "dm-t2", "second", &["dm-root"]);
    queued_sub(&st, "dm-main", "dm-w1", "alpha", &["dm-t1"]);
    queued_sub(&st, "dm-main", "dm-w2", "beta", &["dm-t1", "dm-t2"]);

    // The main chat's own re-plan: it drops the two jobs the others were queued behind.
    queued::drop_by_main_chat(&st, "dm-t1").unwrap();
    queued::drop_by_main_chat(&st, "dm-t2").unwrap();

    held::release_ready(&st, launcher()).await;
    assert!(cards_of_kind(&st).await.is_empty(), "no card for Joe, however many waiters lost their target");
    assert!(held::is_held("dm-w1") && held::is_held("dm-w2"), "they stay queued");
    assert!(wakes(&st, "dm-main").is_empty(), "the main chat gets a grace to drop them itself first");

    age("dm-w1");
    age("dm-w2");
    held::release_ready(&st, launcher()).await;
    held::release_ready(&st, launcher()).await;
    assert!(cards_of_kind(&st).await.is_empty());
    let told = wakes(&st, "dm-main");
    assert_eq!(told.len(), 1, "one line for the main chat, however many waiters: {told:?}");
    assert!(told[0].contains("alpha") && told[0].contains("beta") && told[0].contains("Joe was not asked"), "{}", told[0]);
    assert!(held::is_held("dm-w1") && held::is_held("dm-w2"), "still queued after the line");
}

#[tokio::test]
async fn a_waiter_the_main_chat_drops_before_the_grace_is_never_announced() {
    let _d = TempDataDir::new();
    let st = state();
    running_sub(&st, "gr-main", "gr-root");
    queued_sub(&st, "gr-main", "gr-t", "target", &["gr-root"]);
    queued_sub(&st, "gr-main", "gr-w", "waiter", &["gr-t"]);
    queued::drop_by_main_chat(&st, "gr-t").unwrap();
    held::release_ready(&st, launcher()).await;
    queued::drop_by_main_chat(&st, "gr-w").unwrap();
    held::release_ready(&st, launcher()).await;
    assert!(wakes(&st, "gr-main").is_empty() && cards_of_kind(&st).await.is_empty());
    assert!(read_unlocked().is_empty(), "the mark goes with its waiter");
}

#[tokio::test]
async fn a_target_that_ended_blocked_on_its_own_still_asks_joe() {
    let _d = TempDataDir::new();
    let st = state();
    running_sub(&st, "ob-main", "ob-target");
    st.registry.set_subchat_finished("ob-target", true);
    held::test_support::finish_record("ob-target", "Blocked on the schema", None);
    queued_sub(&st, "ob-main", "ob-w", "waiter", &["ob-target"]);
    crate::daemon::subchats::blocked_waits::due(&["ob-w"]);
    held::release_ready(&st, launcher()).await;
    assert_eq!(cards_of_kind(&st).await.len(), 1, "a sub's own blocked finish is Joe's to decide");
    assert!(wakes(&st, "ob-main").is_empty());
}

#[tokio::test]
async fn joes_own_drop_from_the_menu_keeps_the_card_for_its_waiters() {
    let _d = TempDataDir::new();
    let st = state();
    running_sub(&st, "jm-main", "jm-root");
    queued_sub(&st, "jm-main", "jm-t", "target", &["jm-root"]);
    queued_sub(&st, "jm-main", "jm-w", "waiter", &["jm-t"]);
    queued::drop_any(&st, "jm-t").await.unwrap();
    crate::daemon::subchats::blocked_waits::due(&["jm-w"]);
    held::release_ready(&st, launcher()).await;
    assert_eq!(cards_of_kind(&st).await.len(), 1, "only the main chat's own drop is quiet");
}

#[tokio::test]
async fn a_waiter_with_one_target_dropped_and_another_blocked_on_its_own_still_asks_joe() {
    let _d = TempDataDir::new();
    let st = state();
    running_sub(&st, "mx-main", "mx-root");
    queued_sub(&st, "mx-main", "mx-t", "target", &["mx-root"]);
    running_sub(&st, "mx-main", "mx-bad");
    st.registry.set_subchat_finished("mx-bad", true);
    held::test_support::finish_record("mx-bad", "Blocked on auth", None);
    queued_sub(&st, "mx-main", "mx-w", "waiter", &["mx-t", "mx-bad"]);
    queued::drop_by_main_chat(&st, "mx-t").unwrap();
    crate::daemon::subchats::blocked_waits::due(&["mx-w"]);
    held::release_ready(&st, launcher()).await;
    assert_eq!(cards_of_kind(&st).await.len(), 1);
}

#[test]
fn a_mark_stored_by_an_older_build_with_missing_fields_still_reads() {
    let _d = TempDataDir::new();
    let path = file_path().unwrap();
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, r#"{"w-old":{"targets":["t-1"]},"w-bare":{}}"#).unwrap();
    let store = read_unlocked();
    assert_eq!(store["w-old"].targets, ["t-1"]);
    assert!(!store["w-old"].announced && store["w-old"].since == 0);
    assert_eq!(store["w-bare"], Mark::default());
    std::fs::write(&path, "{ not json").unwrap();
    assert!(read_unlocked().is_empty(), "an unreadable file reads as no marks, never as a failure");
    let kept = path.with_file_name(format!("{}.bad", path.file_name().unwrap().to_string_lossy()));
    assert_eq!(std::fs::read_to_string(kept).unwrap(), "{ not json", "and its text is kept");
}

#[tokio::test]
async fn a_second_drop_after_the_line_gets_its_own_grace_and_a_due_waiter_stays_due_until_told() {
    let _d = TempDataDir::new();
    let st = state();
    running_sub(&st, "rg-main", "rg-root");
    queued_sub(&st, "rg-main", "rg-t1", "one", &["rg-root"]);
    queued_sub(&st, "rg-main", "rg-t2", "two", &["rg-root"]);
    queued_sub(&st, "rg-main", "rg-w", "waiter", &["rg-t1", "rg-t2"]);
    note_drop_at("rg-t1", 100);
    held::drop_held(&st, "rg-t1");
    let entry = held::all().into_iter().find(|h| h.sub_id == "rg-w").unwrap();
    assert_eq!(check_at(&st, &entry, 100 + ANNOUNCE_AFTER_SECS + 1), Check::Announce);
    // Due, but not yet told: a pass that failed to deliver the line leaves it due.
    assert!(!read_unlocked()["rg-w"].announced);
    assert_eq!(check_at(&st, &entry, 100 + ANNOUNCE_AFTER_SECS + 2), Check::Announce);

    mark_announced(&["rg-w"]);
    assert_eq!(check_at(&st, &entry, 100 + ANNOUNCE_AFTER_SECS + 3), Check::Quiet);
    note_drop_at("rg-t2", 5000);
    let mark = read_unlocked()["rg-w"].clone();
    assert!(!mark.announced && mark.since == 5000, "the new drop starts a new grace: {mark:?}");
}

// ── the card goes with its waiter ──────────────────────────────────────

/// The "start it anyway, or drop it?" card of the queued sub `sub`, raised the way a pass raises it.
async fn raise_card_for(st: &Arc<DaemonState>, sub: &str) {
    let entry = held::all().into_iter().find(|h| h.sub_id == sub).expect("queued");
    held::raise_decision(st, &entry, held::Why::TargetBlocked { target: "root".into(), why: "it was ended".into() }).await;
}

#[tokio::test]
async fn dropping_a_waiter_takes_its_open_card_down_at_once() {
    let _d = TempDataDir::new();
    let st = state();
    running_sub(&st, "rc-main", "rc-root");
    st.registry.mark_ended("rc-root", crate::types::EndReason::Manual, "2026-11-05T00:00:00Z");
    queued_sub(&st, "rc-main", "rc-w", "waiter", &["rc-root"]);
    crate::daemon::subchats::blocked_waits::due(&["rc-w"]);
    held::release_ready(&st, launcher()).await;
    assert_eq!(cards_of_kind(&st).await.len(), 1);

    queued::drop_any(&st, "rc-w").await.unwrap();
    for _ in 0..20 {
        if cards_of_kind(&st).await.is_empty() {
            break;
        }
        tokio::task::yield_now().await;
    }
    assert!(cards_of_kind(&st).await.is_empty(), "nobody is left to answer it");
}

#[tokio::test]
async fn a_pass_takes_down_a_card_whose_waiter_no_longer_waits() {
    let _d = TempDataDir::new();
    let st = state();
    running_sub(&st, "sw-main", "sw-root");
    queued_sub(&st, "sw-main", "sw-gone", "gone", &["sw-root"]);
    queued_sub(&st, "sw-main", "sw-ended", "ended", &["sw-root"]);
    queued_sub(&st, "sw-main", "sw-kept", "kept", &["sw-root"]);
    for sub in ["sw-gone", "sw-ended", "sw-kept"] {
        raise_card_for(&st, sub).await;
    }
    // One was dropped without the card being told (a raced pass), one ended while queued,
    // one still waits.
    held::release(&st, "sw-gone");
    st.registry.mark_ended("sw-ended", crate::types::EndReason::Manual, "2026-11-05T00:00:00Z");

    assert_eq!(held::retract_stale_cards(&st).await, 2);
    let left = cards_of_kind(&st).await;
    assert_eq!(left.len(), 1);
    assert_eq!(left[0]["payload"]["sub_id"], "sw-kept");
}

#[tokio::test]
async fn a_decision_raised_from_a_pass_that_read_the_queue_before_the_drop_raises_nothing() {
    let _d = TempDataDir::new();
    let st = state();
    running_sub(&st, "rs-main", "rs-root");
    queued_sub(&st, "rs-main", "rs-w", "waiter", &["rs-root"]);
    let stale = held::all().into_iter().find(|h| h.sub_id == "rs-w").unwrap();
    held::drop_held(&st, "rs-w");
    held::raise_decision(&st, &stale, held::Why::TargetBlocked { target: "root".into(), why: "it was ended".into() }).await;
    assert!(cards_of_kind(&st).await.is_empty());
}
