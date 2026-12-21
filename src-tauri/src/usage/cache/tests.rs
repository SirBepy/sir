use super::*;
use crate::types::{UsageSnapshot, WindowUsage};
use std::sync::atomic::{AtomicUsize, Ordering};

fn snap(weekly: f64) -> UsageSnapshot {
    UsageSnapshot {
        captured_at: "2026-12-21T12:00:00Z".into(),
        five_hour: WindowUsage { utilization: 0.0, resets_at: String::new() },
        five_hour_limited: false,
        seven_day: WindowUsage { utilization: weekly, resets_at: "2026-12-26T11:00:00Z".into() },
        extra_usage: None,
        account_id: None,
    }
}

async fn counted(calls: &AtomicUsize, outcome: Outcome) -> Outcome {
    calls.fetch_add(1, Ordering::SeqCst);
    outcome
}

#[tokio::test]
async fn a_good_answer_inside_the_window_is_served_without_a_new_read() {
    let cache = ReadCache::default();
    let calls = AtomicUsize::new(0);
    let t0 = Instant::now();
    let first = cache.read_at(t0, "a", FRESH_FOR, || counted(&calls, Ok(snap(10.0)))).await;
    let second = cache.read_at(t0 + Duration::from_secs(299), "a", FRESH_FOR, || counted(&calls, Ok(snap(99.0)))).await;
    assert_eq!(calls.load(Ordering::SeqCst), 1, "299 s later the cached answer stands");
    assert_eq!(first, second);
    assert_eq!(second.unwrap().seven_day.utilization, 10.0);
}

#[tokio::test]
async fn an_answer_older_than_the_window_is_read_again() {
    let cache = ReadCache::default();
    let calls = AtomicUsize::new(0);
    let t0 = Instant::now();
    cache.read_at(t0, "a", FRESH_FOR, || counted(&calls, Ok(snap(10.0)))).await.unwrap();
    let again = cache.read_at(t0 + Duration::from_secs(301), "a", FRESH_FOR, || counted(&calls, Ok(snap(11.0)))).await.unwrap();
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    assert_eq!(again.seven_day.utilization, 11.0);
}

/// A click passes a short window, so it reads again where a scheduled tick would not.
#[tokio::test]
async fn a_shorter_window_reads_again_sooner() {
    let cache = ReadCache::default();
    let calls = AtomicUsize::new(0);
    let t0 = Instant::now();
    cache.read_at(t0, "a", FRESH_FOR, || counted(&calls, Ok(snap(10.0)))).await.unwrap();
    cache.read_at(t0 + Duration::from_secs(20), "a", Duration::from_secs(15), || counted(&calls, Ok(snap(12.0)))).await.unwrap();
    assert_eq!(calls.load(Ordering::SeqCst), 2);
}

/// A logged-out account is not respawned on every ask, but is tried again within a minute.
#[tokio::test]
async fn a_failed_read_is_kept_for_a_minute_at_most() {
    let cache = ReadCache::default();
    let calls = AtomicUsize::new(0);
    let t0 = Instant::now();
    let fail = || Err(ReadError::NotSignedIn);
    let first = cache.read_at(t0, "a", FRESH_FOR, || counted(&calls, fail())).await;
    assert_eq!(first, Err(ReadError::NotSignedIn));
    cache.read_at(t0 + Duration::from_secs(59), "a", FRESH_FOR, || counted(&calls, fail())).await.unwrap_err();
    assert_eq!(calls.load(Ordering::SeqCst), 1, "inside the minute the failure stands");
    let healed = cache.read_at(t0 + Duration::from_secs(61), "a", FRESH_FOR, || counted(&calls, Ok(snap(5.0)))).await;
    assert_eq!(calls.load(Ordering::SeqCst), 2, "a failure is not held for the five minutes a good answer is");
    assert_eq!(healed.unwrap().seven_day.utilization, 5.0);
}

#[tokio::test]
async fn each_account_has_its_own_slot() {
    let cache = ReadCache::default();
    let calls = AtomicUsize::new(0);
    let t0 = Instant::now();
    let a = cache.read_at(t0, "a", FRESH_FOR, || counted(&calls, Ok(snap(10.0)))).await.unwrap();
    let b = cache.read_at(t0, "b", FRESH_FOR, || counted(&calls, Ok(snap(40.0)))).await.unwrap();
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    assert_eq!((a.seven_day.utilization, b.seven_day.utilization), (10.0, 40.0));
}

/// A tick and a click landing together cost one `claude` process, not two.
#[tokio::test]
async fn two_asks_at_once_for_one_account_share_one_read() {
    let cache = ReadCache::default();
    let calls = AtomicUsize::new(0);
    let slow = || async {
        calls.fetch_add(1, Ordering::SeqCst);
        tokio::time::sleep(Duration::from_millis(50)).await;
        Ok(snap(10.0))
    };
    let t0 = Instant::now();
    let (x, y) = tokio::join!(cache.read_at(t0, "a", FRESH_FOR, slow), cache.read_at(t0, "a", FRESH_FOR, slow));
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(x, y);
}
