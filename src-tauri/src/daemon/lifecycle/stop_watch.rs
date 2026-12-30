//! A Stop the chat never answers. `cancel_turn` writes the interrupt and
//! returns; the only thing that ended a turn whose child ignored it was the 20-minute busy
//! watchdog (`busy_watchdog.rs`), with the chat looking busy the whole time. This timer
//! starts at the Stop: a chat still on the same turn `STOP_WAIT` later is killed and resumed
//! (the `restart_session` path, same session id), with one quiet line saying why.

use crate::daemon::session::Session;
use crate::daemon::state::DaemonState;
use crate::types::chat::ChatEvent;
use std::collections::HashSet;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

/// How long a chat gets to end its turn after a Stop. Long enough for a CLI that is
/// unwinding a slow tool call, short enough that Joe is not left watching a dead turn.
pub(crate) const STOP_WAIT: Duration = Duration::from_secs(20);

/// The notification kind of the line, so a client can tell it from a process error.
pub(crate) const FORCED_KIND: &str = "stop_forced";

/// Written before the kill, so it only promises the attempt; a restart that then fails says so
/// in a second line (`force_stop`).
const FORCED_NOTE: &str = "Stop got no answer for 20 seconds, so Claude is being restarted. The chat resumes from its history.";

/// Chats with a timer running. A second Stop while one is pending adds nothing: the first
/// timer already judges the turn the Stop was pressed on.
fn armed() -> &'static Mutex<HashSet<String>> {
    static ARMED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    ARMED.get_or_init(Default::default)
}

/// Starts the timer for a Stop that was just written to `session_id`. `gen` is the turn
/// the Stop was pressed on, read BEFORE the interrupt was written: a child that answers
/// fast can have a queued message open the next turn before this runs, and that turn must
/// not be judged. A chat that is not busy, has no child of its own process (a core chat's
/// task ends through its own driver) or is already watched is left alone.
pub(crate) fn arm_stop_watch(state: &Arc<DaemonState>, session_id: &str, gen: u64) {
    arm_after(state, session_id, gen, STOP_WAIT, true);
}

fn arm_after(state: &Arc<DaemonState>, session_id: &str, gen: u64, wait: Duration, respawn: bool) {
    let Some(inst) = state.registry.get(session_id) else { return };
    let Some(session) = state.sessions.get(session_id).map(|s| s.clone()) else { return };
    if !inst.busy || inst.turn_gen != gen || !session.is_child_process() {
        return;
    }
    if !armed().lock().unwrap_or_else(|e| e.into_inner()).insert(session_id.to_string()) {
        return;
    }
    let (state, id) = (state.clone(), session_id.to_string());
    tokio::spawn(async move {
        tokio::time::sleep(wait).await;
        armed().lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
        if still_stuck(&state, &id, &session, gen) {
            force_stop(&state, &id, &session, respawn).await;
        }
    });
}

/// The same turn of the same child is still running. A turn that ended, a newer turn
/// (`turn_gen` moves on every delivered message) and a child that was already replaced all
/// mean the Stop worked or was overtaken, and the chat is not touched.
fn still_stuck(state: &Arc<DaemonState>, session_id: &str, session: &Arc<Session>, gen: u64) -> bool {
    let same_child = state.sessions.get(session_id).is_some_and(|s| Arc::ptr_eq(&s, session));
    same_child
        && state.registry.get(session_id).is_some_and(|i| i.busy && i.turn_gen == gen && i.ended_at.is_none())
}

/// The line goes out on the old child's stream first: that is the stream Joe is watching,
/// and it is the last thing it carries before the kill.
async fn force_stop(state: &Arc<DaemonState>, session_id: &str, session: &Arc<Session>, respawn: bool) {
    // A put-away chat is never restarted from here (`restart_session` refuses it before the
    // kill); the line would only promise a restart that does not happen.
    if super::spawn::refuse_if_put_away(state, session_id).is_err() {
        return;
    }
    log::warn!("daemon: Stop on session {session_id} got no answer within {}s, force-restarting its child", STOP_WAIT.as_secs());
    crate::daemon::broadcast::publish(
        session,
        ChatEvent::Notification { kind: FORCED_KIND.into(), body: FORCED_NOTE.into() },
    );
    if respawn {
        if let Err(e) = super::restart_session(state, session_id).await {
            log::warn!("daemon: force-restart after an unanswered Stop failed for session {session_id}: {e}");
            crate::daemon::broadcast::publish(
                session,
                ChatEvent::Notification {
                    kind: FORCED_KIND.into(),
                    body: "The restart did not finish. Send a message to wake the chat.".into(),
                },
            );
        }
    } else {
        super::kill_and_wait_for_teardown(state, session_id).await;
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use crate::daemon::session::new_session_map;
    use crate::daemon::session_test_support::spawn_fake_session;
    use crate::daemon::settings_cache::SettingsCache;
    use crate::types::Settings;
    use std::sync::atomic::Ordering;

    const WAIT: Duration = Duration::from_millis(150);

    /// A busy chat whose child is a real process that ignores everything written to it, the
    /// way a wedged `claude` ignores an interrupt. A stand-in for the pump removes the map
    /// entry once the child is killed, as the real one does on EOF.
    async fn wedged(id: &str) -> (Arc<DaemonState>, Arc<Session>, tokio::process::Child) {
        let state = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
        let settings = Mutex::new(Settings::default());
        state.registry.record_interactive_session(id, std::path::Path::new("."), &settings, "2026-12-30T00:00:00Z");
        state.registry.set_busy(id, true);
        let child = spawn_fake_session(&state.sessions, id).await;
        let session = state.sessions.get(id).unwrap().clone();
        let (map, sid, watched) = (state.sessions.clone(), id.to_string(), session.clone());
        tokio::spawn(async move {
            while !watched.expected_exit.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            map.remove(&sid);
        });
        (state, session, child)
    }

    fn quiet_lines(rx: &mut tokio::sync::broadcast::Receiver<ChatEvent>) -> Vec<String> {
        std::iter::from_fn(|| rx.try_recv().ok())
            .filter_map(|e| match e {
                ChatEvent::Notification { kind, body } if kind == FORCED_KIND => Some(body),
                _ => None,
            })
            .collect()
    }

    /// The note is a const string, so the wait it names is checked against `STOP_WAIT` here.
    #[test]
    fn the_forced_note_names_the_real_stop_wait() {
        assert!(FORCED_NOTE.contains(&format!("for {} seconds", STOP_WAIT.as_secs())), "{FORCED_NOTE}");
    }

    #[tokio::test]
    async fn a_chat_still_busy_after_the_wait_is_killed_and_says_so() {
        let (state, session, mut child) = wedged("stopwatch-stuck").await;
        let mut rx = crate::daemon::broadcast::subscribe(&session);
        arm_after(&state, "stopwatch-stuck", state.registry.current_turn_gen("stopwatch-stuck"), WAIT, false);
        tokio::time::sleep(WAIT * 5).await;

        assert!(session.expected_exit.load(Ordering::SeqCst), "the kill is one the daemon asked for");
        assert!(state.sessions.get("stopwatch-stuck").is_none(), "the child is gone");
        assert!(child.try_wait().unwrap().is_some(), "the process was ended");
        assert_eq!(quiet_lines(&mut rx), vec![FORCED_NOTE.to_string()], "one line, naming the forced stop");
        let _ = child.kill().await;
    }

    #[tokio::test]
    async fn a_chat_that_stops_in_time_is_untouched() {
        let (state, session, mut child) = wedged("stopwatch-prompt").await;
        let mut rx = crate::daemon::broadcast::subscribe(&session);
        arm_after(&state, "stopwatch-prompt", state.registry.current_turn_gen("stopwatch-prompt"), WAIT, false);
        // The trailing result line of the interrupted turn.
        state.registry.set_busy("stopwatch-prompt", false);
        tokio::time::sleep(WAIT * 5).await;

        assert!(!session.expected_exit.load(Ordering::SeqCst));
        assert!(state.sessions.get("stopwatch-prompt").is_some());
        assert!(child.try_wait().unwrap().is_none(), "the process is still running");
        assert!(quiet_lines(&mut rx).is_empty());
        let _ = child.kill().await;
    }

    /// Joe's next message opened a new turn inside the wait: that turn is not the one the
    /// Stop was for.
    #[tokio::test]
    async fn a_newer_turn_is_not_the_one_the_stop_was_pressed_on() {
        let (state, session, mut child) = wedged("stopwatch-newer").await;
        arm_after(&state, "stopwatch-newer", state.registry.current_turn_gen("stopwatch-newer"), WAIT, false);
        state.registry.set_busy("stopwatch-newer", false);
        state.registry.set_busy("stopwatch-newer", true);
        tokio::time::sleep(WAIT * 5).await;

        assert!(!session.expected_exit.load(Ordering::SeqCst));
        assert!(child.try_wait().unwrap().is_none());
        let _ = child.kill().await;
    }

    #[tokio::test]
    async fn a_second_stop_during_the_wait_adds_no_second_line() {
        let (state, session, mut child) = wedged("stopwatch-twice").await;
        let mut rx = crate::daemon::broadcast::subscribe(&session);
        arm_after(&state, "stopwatch-twice", state.registry.current_turn_gen("stopwatch-twice"), WAIT, false);
        arm_after(&state, "stopwatch-twice", state.registry.current_turn_gen("stopwatch-twice"), WAIT, false);
        tokio::time::sleep(WAIT * 5).await;

        assert_eq!(quiet_lines(&mut rx).len(), 1);
        let _ = child.kill().await;
    }

    /// The turn the Stop was pressed on ended before the timer was armed and a queued message
    /// opened the next one: that turn is not the Stop's.
    #[tokio::test]
    async fn a_gen_read_before_the_interrupt_does_not_judge_the_next_turn() {
        let (state, session, mut child) = wedged("stopwatch-stalegen").await;
        let pressed_on = state.registry.current_turn_gen("stopwatch-stalegen");
        state.registry.set_busy("stopwatch-stalegen", false);
        state.registry.set_busy("stopwatch-stalegen", true);
        arm_after(&state, "stopwatch-stalegen", pressed_on, WAIT, false);
        tokio::time::sleep(WAIT * 5).await;

        assert!(!armed().lock().unwrap().contains("stopwatch-stalegen"));
        assert!(!session.expected_exit.load(Ordering::SeqCst));
        assert!(child.try_wait().unwrap().is_none());
        let _ = child.kill().await;
    }

    #[tokio::test]
    async fn an_idle_chat_arms_nothing() {
        let (state, session, mut child) = wedged("stopwatch-idle").await;
        state.registry.set_busy("stopwatch-idle", false);
        arm_after(&state, "stopwatch-idle", state.registry.current_turn_gen("stopwatch-idle"), WAIT, false);
        assert!(!armed().lock().unwrap().contains("stopwatch-idle"));
        assert!(!session.expected_exit.load(Ordering::SeqCst));
        let _ = child.kill().await;
    }
}
