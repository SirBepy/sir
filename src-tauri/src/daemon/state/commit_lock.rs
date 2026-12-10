//! Per-project commit mutex enforced by the `PreToolUse`/`PostToolUse` Bash
//! hooks in `hooks_server::commit_lock`, so two concurrent `claude -p`
//! sessions in the same project repo never run `git commit` at the same time
//! - hit live 2026-07-21 as a patch-apply collision during partial staging.

use super::*;
use std::time::{Duration, Instant};

/// A held commit lock: which session holds it, and when, so a
/// stale lock (holder crashed before its PostToolUse release hook could
/// fire) can expire instead of deadlocking every other session's commits
/// forever.
pub(super) struct CommitLock {
    pub(super) session_id: String,
    pub(super) acquired_at: Instant,
    /// The hook calls (`tool_use_id`) of the holder's commits that are running under this
    /// lock, with when each took it. Two commits of one session in one parallel batch share
    /// the lock; the lock is released when the last of them is. Empty when the hook body
    /// named no call.
    pub(super) calls: Vec<(String, Instant)>,
}

/// Safety net for a lock whose holder never released it (daemon killed
/// mid-commit, PostToolUse hook itself failed to fire). A real `git commit`
/// takes seconds; this is generous headroom, not the expected case.
const COMMIT_LOCK_TTL: Duration = Duration::from_secs(5 * 60);

impl DaemonState {
    /// Try to acquire the commit lock `key` on behalf of `session_id`. The key is the
    /// git dir of the tree being committed in (see `hooks_server::commit_lock`), or
    /// the project id when that cannot be resolved.
    /// Succeeds if free, expired (see [`COMMIT_LOCK_TTL`]), or already held by
    /// this same session (re-entrant, so a retried commit doesn't self-deadlock).
    /// Fails only if a different, still-live session holds it.
    pub fn try_acquire_commit_lock(&self, key: &str, session_id: &str) -> bool {
        self.try_acquire_commit_lock_for_call(key, session_id, None)
    }

    /// [`Self::try_acquire_commit_lock`] for the hook call `call_id`, so the release can
    /// name the commit that ended instead of dropping everything the session holds.
    pub fn try_acquire_commit_lock_for_call(&self, key: &str, session_id: &str, call_id: Option<&str>) -> bool {
        self.try_acquire_commit_lock_with_ttl(key, session_id, call_id, COMMIT_LOCK_TTL)
    }

    fn try_acquire_commit_lock_with_ttl(&self, key: &str, session_id: &str, call_id: Option<&str>, ttl: Duration) -> bool {
        let mut locks = self.commit_locks.lock().unwrap();
        let mut calls = Vec::new();
        if let Some(existing) = locks.get(key) {
            if existing.session_id != session_id && existing.acquired_at.elapsed() < ttl {
                return false;
            }
            // The holder's own earlier commit still runs: its call keeps the lock too.
            if existing.session_id == session_id {
                calls = existing.calls.clone();
            }
        }
        if let Some(id) = call_id.filter(|id| !calls.iter().any(|c| c.0 == *id)) {
            calls.push((id.to_string(), Instant::now()));
        }
        locks.insert(
            key.to_string(),
            CommitLock { session_id: session_id.to_string(), acquired_at: Instant::now(), calls },
        );
        true
    }

    /// The commit of hook call `call_id` is over: it stops holding the locks it took, and a
    /// lock that no other call of the session still holds is freed. Returns how many locks
    /// were freed. A lock taken with no call id is not touched here (only
    /// [`Self::release_commit_locks_held_by`] frees it).
    pub fn release_commit_lock_for_call(&self, session_id: &str, call_id: &str) -> usize {
        let mut locks = self.commit_locks.lock().unwrap();
        let before = locks.len();
        locks.retain(|_, l| {
            if l.session_id != session_id || !l.calls.iter().any(|c| c.0 == call_id) {
                return true;
            }
            l.calls.retain(|c| c.0 != call_id);
            !l.calls.is_empty()
        });
        before - locks.len()
    }

    /// `session_id` is starting a new commit call, so a call of its own that took a lock longer
    /// than `grace` ago and never released it is a leak (another hook denied it, so no
    /// `PostToolUse` fired): it stops holding its lock, and a lock no call holds any more is
    /// freed. A younger call is a parallel sibling that still runs and keeps its lock. A lock taken
    /// with no call id is not touched. Returns how many locks were freed.
    pub fn release_stale_commit_calls(&self, session_id: &str, grace: Duration) -> usize {
        let mut locks = self.commit_locks.lock().unwrap();
        let before = locks.len();
        locks.retain(|_, l| {
            if l.session_id != session_id || l.calls.is_empty() {
                return true;
            }
            l.calls.retain(|c| c.1.elapsed() < grace);
            !l.calls.is_empty()
        });
        before - locks.len()
    }

    /// Release lock `key` IFF it is currently held by `session_id` - never clobbers a
    /// different session's lock (e.g. a late release racing a fresh acquire by
    /// someone else after this one expired).
    pub fn release_commit_lock(&self, key: &str, session_id: &str) {
        let mut locks = self.commit_locks.lock().unwrap();
        if locks.get(key).map(|l| l.session_id.as_str()) == Some(session_id) {
            locks.remove(key);
        }
    }

    /// Release every commit lock `session_id` still holds, returning how many. A
    /// session that has moved on (its next tool batch, its turn ending, its process
    /// exiting) has no `git commit` still running, so a lock it holds is a leak: the
    /// `PostToolUse` release never fires when another hook denied the call.
    pub fn release_commit_locks_held_by(&self, session_id: &str) -> usize {
        let mut locks = self.commit_locks.lock().unwrap();
        let before = locks.len();
        locks.retain(|_, l| l.session_id != session_id);
        before - locks.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::session::new_session_map;
    use crate::types::Settings;

    #[tokio::test]
    async fn commit_lock_free_project_acquires() {
        let st = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
        assert!(st.try_acquire_commit_lock("proj-1", "sess-a"));
    }

    #[tokio::test]
    async fn commit_lock_blocks_a_different_session() {
        let st = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
        assert!(st.try_acquire_commit_lock("proj-1", "sess-a"));
        assert!(!st.try_acquire_commit_lock("proj-1", "sess-b"), "held by sess-a");
    }

    #[tokio::test]
    async fn commit_lock_reacquire_by_same_session_is_reentrant() {
        let st = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
        assert!(st.try_acquire_commit_lock("proj-1", "sess-a"));
        assert!(st.try_acquire_commit_lock("proj-1", "sess-a"), "same session must not self-deadlock");
    }

    #[tokio::test]
    async fn commit_lock_release_only_clears_own_holder() {
        let st = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
        assert!(st.try_acquire_commit_lock("proj-1", "sess-a"));
        st.release_commit_lock("proj-1", "sess-b"); // not the holder - must be a no-op
        assert!(!st.try_acquire_commit_lock("proj-1", "sess-b"), "sess-a's lock must still stand");
        st.release_commit_lock("proj-1", "sess-a");
        assert!(st.try_acquire_commit_lock("proj-1", "sess-b"), "freed after the real holder released");
    }

    #[tokio::test]
    async fn releasing_everything_a_session_holds_leaves_other_sessions_locks() {
        let st = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
        assert!(st.try_acquire_commit_lock("tree-1", "sess-a"));
        assert!(st.try_acquire_commit_lock("tree-2", "sess-a"));
        assert!(st.try_acquire_commit_lock("tree-3", "sess-b"));
        assert_eq!(st.release_commit_locks_held_by("sess-a"), 2);
        assert!(st.try_acquire_commit_lock("tree-1", "sess-c"));
        assert!(!st.try_acquire_commit_lock("tree-3", "sess-c"), "sess-b still holds its own");
        assert_eq!(st.release_commit_locks_held_by("sess-a"), 0);
    }

    #[tokio::test]
    async fn a_lock_two_calls_of_one_session_share_is_freed_by_the_last_of_them() {
        let st = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
        assert!(st.try_acquire_commit_lock_for_call("tree-1", "sess-a", Some("call-1")));
        assert!(st.try_acquire_commit_lock_for_call("tree-1", "sess-a", Some("call-2")));
        assert_eq!(st.release_commit_lock_for_call("sess-a", "call-1"), 0, "call-2 still runs under it");
        assert!(!st.try_acquire_commit_lock("tree-1", "sess-b"));
        assert_eq!(st.release_commit_lock_for_call("sess-a", "call-2"), 1);
        assert!(st.try_acquire_commit_lock("tree-1", "sess-b"));
        assert_eq!(st.release_commit_lock_for_call("sess-b", "never-held"), 0, "an unknown call frees nothing");
    }

    /// pc-1814: a denied commit inside a subagent leaves its call holding the lock, and the
    /// batch end that frees it in the main thread never fires there.
    #[tokio::test]
    async fn a_new_commit_call_frees_what_an_older_call_of_the_session_leaked_but_not_a_young_one() {
        let st = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
        let grace = Duration::from_millis(40);
        assert!(st.try_acquire_commit_lock_for_call("tree-1", "sess-a", Some("leaked")));
        assert!(st.try_acquire_commit_lock_for_call("tree-2", "sess-a", Some("old")));
        tokio::time::sleep(Duration::from_millis(60)).await;
        assert!(st.try_acquire_commit_lock_for_call("tree-2", "sess-a", Some("young")));
        assert!(st.try_acquire_commit_lock("tree-3", "sess-b"));
        assert!(st.try_acquire_commit_lock("tree-4", "sess-a"), "an id-less lock has no age");
        // tree-1 held only by the old call: freed. tree-2 still has the young call.
        assert_eq!(st.release_stale_commit_calls("sess-a", grace), 1);
        assert!(st.try_acquire_commit_lock("tree-1", "sess-c"), "the leaked lock is free");
        assert!(!st.try_acquire_commit_lock("tree-2", "sess-c"), "the young call keeps tree-2");
        assert!(!st.try_acquire_commit_lock("tree-3", "sess-c"), "another session's lock is untouched");
        assert!(!st.try_acquire_commit_lock("tree-4", "sess-c"), "a lock without a call id is untouched");
        assert_eq!(st.release_stale_commit_calls("sess-a", grace), 0);
    }

    #[tokio::test]
    async fn commit_lock_expires_after_ttl() {
        let st = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
        assert!(st.try_acquire_commit_lock_with_ttl("proj-1", "sess-a", None, Duration::from_millis(20)));
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert!(
            st.try_acquire_commit_lock_with_ttl("proj-1", "sess-b", None, Duration::from_millis(20)),
            "a stale lock past its TTL must not deadlock other sessions"
        );
    }
}
