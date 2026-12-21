//! The per-account answer cache: one CLI read serves every ask inside its
//! window, and two asks at once for the same account share one read.

use super::cli_read::ReadError;
use crate::types::UsageSnapshot;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// How long a good answer stands in for a new read (T3 Code caches the same
/// five minutes).
pub const FRESH_FOR: Duration = Duration::from_secs(300);
/// A failed read (not signed in, no answer) is kept this long at most, so a
/// logged-out account is not respawned on every tick, yet a fix shows within a minute.
pub const FAILED_FOR: Duration = Duration::from_secs(60);

type Outcome = Result<UsageSnapshot, ReadError>;

#[derive(Default)]
struct Slot {
    last: Option<(Instant, Outcome)>,
}

#[derive(Default)]
pub struct ReadCache {
    /// A slot's own async lock is held across its read, which is what makes two
    /// asks for one account share a read; the map lock is held only to find it.
    slots: Mutex<HashMap<String, Arc<tokio::sync::Mutex<Slot>>>>,
}

impl ReadCache {
    pub async fn read<F, Fut>(&self, account_id: &str, max_age: Duration, read: F) -> Outcome
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Outcome>,
    {
        self.read_at(Instant::now(), account_id, max_age, read).await
    }

    /// `read` with the clock passed in, so a test needs no sleeping.
    pub(crate) async fn read_at<F, Fut>(&self, now: Instant, account_id: &str, max_age: Duration, read: F) -> Outcome
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Outcome>,
    {
        let slot = self.slots.lock().unwrap_or_else(|e| e.into_inner()).entry(account_id.to_string()).or_default().clone();
        let mut slot = slot.lock().await;
        if let Some((at, outcome)) = &slot.last {
            let window = if outcome.is_ok() { max_age } else { max_age.min(FAILED_FOR) };
            if now.saturating_duration_since(*at) < window {
                return outcome.clone();
            }
        }
        let outcome = read().await;
        // Stamped when the read finished, not when it was asked for: a slow
        // read must not be born already half stale.
        let done = now.max(Instant::now());
        slot.last = Some((done, outcome.clone()));
        outcome
    }
}

#[cfg(test)]
mod tests;
