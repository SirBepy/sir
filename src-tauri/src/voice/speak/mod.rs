//! Spoken asks: the app reads what the attention queue holds, one line at a time, in the queue's
//! own order (docs/architecture/speech.md, plan.md slice S1b).
//!
//! Lives in the GUI process because that is where audio plays; the queue itself comes from the
//! daemon (`attention_queue`). `plan` decides what to say, `engine` renders and plays it, `runner`
//! polls and ties the two together, `catalog` is the list of voices the Settings picker shows.

pub mod catalog;
pub mod engine;
pub mod plan;
pub mod runner;

use std::sync::atomic::{AtomicI64, Ordering};

/// Epoch ms until which nothing is spoken; 0 when not quiet. In memory only: "quiet 30 minutes" is
/// a short pause, and a restart ending it is the safer way to be wrong (UNVERIFIED that Joe wants
/// it to survive a restart: nothing says so).
static QUIET_UNTIL_MS: AtomicI64 = AtomicI64::new(0);

pub const QUIET_MINUTES: i64 = 30;

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// Silences speech for `minutes` and cuts the line being read now.
pub fn quiet_for(minutes: i64) {
    QUIET_UNTIL_MS.store(now_ms() + minutes * 60_000, Ordering::SeqCst);
    engine::stop();
}

/// Ends the quiet time early.
pub fn resume() {
    QUIET_UNTIL_MS.store(0, Ordering::SeqCst);
}

/// Epoch ms the quiet time ends at, or `None` when speech is not quiet.
pub fn quiet_until_ms() -> Option<i64> {
    let until = QUIET_UNTIL_MS.load(Ordering::SeqCst);
    (until > now_ms()).then_some(until)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quiet_runs_out_and_can_be_ended_early() {
        resume();
        assert_eq!(quiet_until_ms(), None);
        let before = engine::generation();
        quiet_for(QUIET_MINUTES);
        let until = quiet_until_ms().expect("quiet is on");
        assert!(until - now_ms() > 29 * 60_000 && until - now_ms() <= 30 * 60_000);
        assert!(engine::generation() > before, "going quiet also cuts the line being read");
        resume();
        assert_eq!(quiet_until_ms(), None);
        // A time already past reads as not quiet.
        QUIET_UNTIL_MS.store(now_ms() - 1, Ordering::SeqCst);
        assert_eq!(quiet_until_ms(), None);
    }
}
