//! Which remote subs have a landing running or waiting for its turn: the claim
//! a landing takes, the wait marker a finish takes before its first claim, and
//! the read `held` uses. A child of `merge_followup`, re-exported there at the
//! same paths; the waiting loop around the claim stays in the parent.

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

/// Remote subs whose landing the tick has in flight.
static LANDING: Mutex<Option<HashSet<String>>> = Mutex::new(None);

/// Remote subs whose finish is waiting for another landing of the same sub to end. Such a sub is
/// still landing as far as anything waiting for it can tell: the gap between that landing ending
/// and this one claiming its turn must not read as "landed".
/// A count, since two finish rounds of one sub can wait at once.
static WAITING: Mutex<Option<HashMap<String, u32>>> = Mutex::new(None);

/// Marks `sub_id` as having a landing waiting for its turn, until dropped. Taken by the finish
/// BEFORE its first claim attempt and handed to [`claim_landing_wait`], so there is no instant
/// between a refused claim and the wait starting at which the sub reads as landed.
pub(crate) struct Waiting(String);

impl Waiting {
    pub(crate) fn mark(sub_id: &str) -> Self {
        *WAITING.lock().unwrap_or_else(|p| p.into_inner()).get_or_insert_with(HashMap::new).entry(sub_id.to_string()).or_insert(0) += 1;
        Waiting(sub_id.to_string())
    }
}

impl Drop for Waiting {
    fn drop(&mut self) {
        if let Some(map) = WAITING.lock().unwrap_or_else(|p| p.into_inner()).as_mut() {
            if let Some(n) = map.get_mut(&self.0) {
                *n -= 1;
                if *n == 0 {
                    map.remove(&self.0);
                }
            }
        }
    }
}

/// Held while a landing of `sub_id` runs (the tick's retry, the finish's own landing, `subchat
/// merge`); dropping it frees the sub. A sub whose landing is running has not merged yet, so
/// whatever waits for it keeps waiting (`held::remote_after_state`).
pub(crate) struct LandingGuard(String);

impl Drop for LandingGuard {
    fn drop(&mut self) {
        if let Some(set) = LANDING.lock().unwrap_or_else(|p| p.into_inner()).as_mut() {
            set.remove(&self.0);
        }
    }
}

pub(crate) fn claim_landing(sub_id: &str) -> Option<LandingGuard> {
    let mut g = LANDING.lock().unwrap_or_else(|p| p.into_inner());
    g.get_or_insert_with(HashSet::new).insert(sub_id.to_string()).then(|| LandingGuard(sub_id.to_string()))
}

/// Whether a landing of `sub_id` is running now, or its finish is waiting for its turn to land.
pub(crate) fn landing_in_flight(sub_id: &str) -> bool {
    let landing = LANDING.lock().unwrap_or_else(|p| p.into_inner()).as_ref().is_some_and(|s| s.contains(sub_id));
    landing || WAITING.lock().unwrap_or_else(|p| p.into_inner()).as_ref().is_some_and(|m| m.contains_key(sub_id))
}
