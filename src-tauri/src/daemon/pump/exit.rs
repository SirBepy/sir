//! Pump-exit cleanup: everything `run_stdout_pump` does once stdout hits EOF
//! or a read error. Split out of `pump.rs` (todo 685); shares no state with
//! the read loop beyond the value the loop latched (`pump_turn_gen`).

use super::close::finalize_close;
use crate::chat_core::exit::ExitEffects;
use crate::daemon::session::{Session, SessionMap};
use crate::daemon::state::DaemonState;
use std::sync::Arc;

/// What a chat's end is read from: a child process, or the task of a core chat.
pub(crate) enum ChatExit {
    Child(tokio::process::Child),
    /// `code` caches the task's result once it has been awaited (a handle can be awaited once).
    Core { task: Option<tokio::task::JoinHandle<i32>>, code: Option<i32> },
}

impl ChatExit {
    /// The exit code if the chat has ended by now. Bounded, so a chat that closed its output and
    /// lingers does not hold the cleanup; the result is cached for the later reap.
    async fn peek_code(&mut self) -> Option<i32> {
        match self {
            ChatExit::Child(child) => peek_exit_code(child).await,
            ChatExit::Core { task, code } => {
                if let Some(handle) = task.as_mut() {
                    if let Ok(joined) = tokio::time::timeout(std::time::Duration::from_secs(2), handle).await {
                        // A cancelled task (a forced stop) has no code.
                        *code = joined.ok();
                        *task = None;
                    }
                }
                *code
            }
        }
    }

    /// Reaps the chat. A child's status is returned for the stderr report; a core chat has no
    /// stderr and its failure is already a turn end the chat showed, so it reports nothing.
    async fn reap(&mut self) -> Option<std::process::ExitStatus> {
        match self {
            ChatExit::Child(child) => child.wait().await.ok(),
            ChatExit::Core { .. } => {
                self.peek_code().await;
                if let ChatExit::Core { task: Some(task), .. } = self {
                    task.abort();
                }
                None
            }
        }
    }
}

/// Hands the exit to `chat_core::exit::after_exit`, which fixes the order of its effects.
pub(crate) async fn run_pump_exit(
    child: ChatExit,
    pump_session: Arc<Session>,
    map_for_pump: SessionMap,
    state_for_pump: Arc<DaemonState>,
    pump_turn_gen: u64,
) {
    let fx = DaemonExitEffects {
        state: &state_for_pump,
        session: &pump_session,
        map: &map_for_pump,
        child: tokio::sync::Mutex::new(child),
    };
    crate::chat_core::exit::after_exit(&fx, &crate::chat_core::exit::ExitContext { pump_turn_gen }).await;
}

/// The daemon's side of a process exit: [`ExitEffects`] over one session's registry, prompt
/// store and subchat code. Each method is the call `run_pump_exit` used to make inline.
struct DaemonExitEffects<'a> {
    state: &'a Arc<DaemonState>,
    session: &'a Arc<Session>,
    map: &'a SessionMap,
    /// Held across the bounded exit-code peek and the final reap, which both await it.
    child: tokio::sync::Mutex<ChatExit>,
}

impl DaemonExitEffects<'_> {
    fn id(&self) -> &str {
        &self.session.session_id
    }
}

impl ExitEffects for DaemonExitEffects<'_> {
    fn remove_from_session_map(&self) {
        self.map.remove(self.id());
    }

    fn compaction_on_child_exit(&self) {
        crate::daemon::subchats::compaction::on_child_exit(self.state, self.id(), self.session.incarnation);
    }

    fn is_interactive(&self) -> bool {
        self.state.registry
            .get(self.id())
            .map(|i| matches!(i.kind, crate::sessions::kinds::InstanceKind::Interactive))
            .unwrap_or(false)
    }

    fn was_busy(&self) -> bool {
        self.state.registry.get(self.id()).is_some_and(|i| i.busy)
    }

    fn is_moving(&self) -> bool {
        self.state.registry.get(self.id()).is_some_and(|i| i.subchat_moving)
    }

    async fn peek_shutdown(&self) -> bool {
        let code = self.child.lock().await.peek_code().await;
        crate::daemon::subchats::turn_end::is_shutdown_exit(code)
    }

    fn clear_busy_if_gen(&self, gen: u64, shutdown: bool) {
        if self.state.registry.set_busy_false_if_gen(self.id(), gen) && !shutdown {
            crate::sessions::chat_state::set_busy(self.id(), false);
        }
    }

    async fn expire_prompts(&self) -> usize {
        self.state.expire_prompts_for_session(self.id()).await
    }

    async fn clear_question_awaiting_if_no_others(&self) {
        let _ = self.state.clear_question_awaiting_if_no_others_pending(self.id()).await;
    }

    fn log_expired_prompts(&self, expired: usize) {
        log::info!("daemon: session {} expired {} orphaned prompt(s) on EOF", self.id(), expired);
    }

    async fn clear_step_comments(&self) {
        self.state.clear_step_comments(self.id()).await;
    }

    fn release_commit_locks(&self) {
        self.state.release_commit_locks_held_by(self.id());
    }

    fn take_close_requested(&self) -> bool {
        self.state.registry.take_close_requested(self.id())
    }

    fn finalize_close(&self) {
        finalize_close(self.state, self.session);
    }

    fn save_snapshot(&self) {
        crate::sessions::persistence::save_snapshot_default(&self.state.registry);
    }

    fn on_process_exit(&self, shutdown: bool) {
        crate::daemon::subchats::turn_end::on_process_exit(self.state, self.session, shutdown);
    }

    fn mark_ended_process_gone(&self) {
        let now = chrono::Utc::now().to_rfc3339();
        self.state.registry.mark_ended(self.id(), crate::types::EndReason::ProcessGone, &now);
    }

    fn publish_instances_changed(&self) {
        crate::daemon::machines::publish_instances_changed(self.state);
    }

    fn log_pump_exited(&self) {
        log::info!("daemon: session {} pump task exited", self.id());
    }

    fn remove_temp_files(&self) {
        if let Some(ref p) = self.session.mcp_config_path {
            let _ = std::fs::remove_file(p);
        }
        if let Some(ref p) = self.session.hook_settings_path {
            let _ = std::fs::remove_file(p);
        }
    }

    async fn reap_and_report(&self) -> Option<crate::daemon::subchats::turn_end::ExitInfo> {
        let mut child = self.child.lock().await;
        let status = child.reap().await;
        if let ChatExit::Core { code, .. } = &*child {
            return core_exit_info(self.session, *code);
        }
        drop(child);
        report_nonzero_exit(self.session, status).await
    }

    fn process_died(&self, was_busy: bool, exit: Option<crate::daemon::subchats::turn_end::ExitInfo>) {
        crate::daemon::subchats::turn_end::on_process_died(self.state, self.session, was_busy, exit);
    }
}

/// What a core chat's end tells a hidden sub's card. Its failure is already a turn end the chat
/// showed, so nothing is replayed; but that end cleared `busy`, so an agent lost mid-turn is told
/// to the death check here, or a Google or Codex sub that died working would get no card.
fn core_exit_info(session: &Arc<Session>, code: Option<i32>) -> Option<crate::daemon::subchats::turn_end::ExitInfo> {
    if code != Some(crate::chat_core::drivers::EXIT_AGENT_LOST) || session.expected_exit.load(std::sync::atomic::Ordering::SeqCst) {
        return None;
    }
    Some(crate::daemon::subchats::turn_end::ExitInfo { code, stderr_tail: CORE_AGENT_LOST.to_string(), in_turn: true })
}

/// The card's last-error line for a core chat whose agent was lost: the turn's own error, shown in
/// the chat, has the detail.
const CORE_AGENT_LOST: &str = "The chat's agent stopped in the middle of the turn; the turn's error in the chat says why.";

/// The child's exit code if it has exited by now. Stdout's EOF is normally the
/// process ending, so this returns at once; bounded so a child that closed
/// stdout and lingers does not hold the cleanup. The status is cached, so the
/// later `wait` returns the same one.
async fn peek_exit_code(child: &mut tokio::process::Child) -> Option<i32> {
    match tokio::time::timeout(std::time::Duration::from_secs(2), child.wait()).await {
        Ok(Ok(status)) => status.code(),
        _ => None,
    }
}

/// A `claude -p` turn exits 0. Anything else means the CLI died on us, and its
/// stdout carried no result line, so without this the chat shows nothing at all.
/// Replay the stderr tail as a notification so the failure names itself (expired
/// login, MCP init failure, a panic) instead of reading as a frozen chat.
/// Returns what it learned, for a hidden sub's card.
async fn report_nonzero_exit(
    session: &Arc<Session>,
    status: Option<std::process::ExitStatus>,
) -> Option<crate::daemon::subchats::turn_end::ExitInfo> {
    let code = match status {
        Some(s) if s.success() => return None,
        Some(s) => s.code(),
        None => return None,
    };
    // A kill we asked for is not a crash worth reporting.
    if session.expected_exit.load(std::sync::atomic::Ordering::SeqCst) {
        return None;
    }
    // The fatal line is the LAST thing the child writes, so the tail is only
    // trustworthy once the drain task has seen EOF. Bounded: a child that never
    // closes stderr must not hold teardown open.
    if let Some(handle) = session.stderr_drain.lock().await.take() {
        let _ = tokio::time::timeout(std::time::Duration::from_secs(3), handle).await;
    }
    let tail = session
        .stderr_tail
        .lock()
        .ok()
        .map(|t| t.join("
"))
        .unwrap_or_default();
    let code_label = code.map(|c| c.to_string()).unwrap_or_else(|| "signal".into());
    log::error!(
        "daemon: session {} claude exited {code_label}; stderr tail:
{tail}",
        session.session_id
    );
    let body = if tail.trim().is_empty() {
        format!("The `claude` process exited with code {code_label} and wrote nothing to stderr.")
    } else {
        format!("The `claude` process exited with code {code_label}:

{tail}")
    };
    crate::daemon::broadcast::publish(
        session,
        crate::types::chat::ChatEvent::Notification { kind: "process_error".into(), body },
    );
    Some(crate::daemon::subchats::turn_end::ExitInfo { code, stderr_tail: tail, in_turn: false })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Runs the real exit handler on a child that exits with `code`, for a sub
    /// whose turn was open, or (`moving`) a chat still on its way into a main
    /// chat. Returns the persisted busy flag the next boot reads, the cards
    /// raised and the row.
    #[cfg(windows)]
    async fn exit_mid_turn(tag: &str, code: i64, moving: bool) -> (bool, Vec<serde_json::Value>, crate::types::Instance) {
        use crate::daemon::session::new_session_map;
        use crate::daemon::settings_cache::SettingsCache;
        use crate::types::Settings;
        let st = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
        let (main, sub) = (format!("{tag}-main"), format!("{tag}-sub"));
        // A folder that does not exist: a wake of the main chat must start no `claude`.
        st.registry.upsert_interactive(&main, std::path::Path::new("Z:\\does\\not\\exist"), "proj", "2026-11-05T00:00:00Z");
        st.registry.upsert_interactive(&sub, std::path::Path::new("."), "proj", "2026-11-05T00:00:00Z");
        if moving {
            st.registry.begin_subchat_move(&sub, &main);
        } else {
            st.registry.set_subchat_of(&sub, Some(main));
        }
        st.registry.set_busy(&sub, true);
        crate::sessions::chat_state::set_busy(&sub, true);
        let gen = st.registry.current_turn_gen(&sub);
        let mut child = tokio::process::Command::new("cmd")
            .args(["/C", "exit", &code.to_string()])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("spawn probe child");
        let stdin = child.stdin.take().expect("piped stdin");
        let pid = child.id().unwrap_or(0);
        let session = Session::new(sub.clone(), std::env::temp_dir(), "m".into(), "high".into(), pid, stdin, None, None, "acct".into());
        run_pump_exit(ChatExit::Child(child), session, st.sessions.clone(), st.clone(), gen).await;
        // The death card is raised on a detached task.
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        let busy = crate::sessions::chat_state::get(&sub).is_some_and(|c| c.busy);
        (busy, st.list_prompts().await, st.registry.get(&sub).expect("the row stays"))
    }

    /// pc-2037: a Google or Codex sub whose agent was lost mid-turn ends its task with
    /// `EXIT_AGENT_LOST` after that turn's error end cleared `busy` and closed its gen; it still
    /// gets the death card a Claude sub gets. A clean end, or a stop the daemon asked for, gets none.
    #[tokio::test]
    async fn a_core_sub_whose_agent_was_lost_mid_turn_is_carded_and_a_clean_end_is_not() {
        use crate::chat_core::drivers::EXIT_AGENT_LOST;
        use crate::daemon::session::new_session_map;
        use crate::daemon::settings_cache::SettingsCache;
        use crate::types::Settings;
        let _data = crate::daemon::subchats::TempDataDir::new();
        let nowhere = std::env::temp_dir().join("cc-exit-core-no-such-folder");
        for (tag, code, expected, carded) in [("exit-core-lost", EXIT_AGENT_LOST, false, true), ("exit-core-clean", 0, false, false), ("exit-core-asked", EXIT_AGENT_LOST, true, false)] {
            let st = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
            let (main, sub) = (format!("{tag}-main"), format!("{tag}-sub"));
            // A folder that does not exist: a wake of the main chat must start nothing.
            st.registry.upsert_interactive(&main, &nowhere, "proj", "2026-12-25T00:00:00Z");
            st.registry.upsert_interactive(&sub, std::path::Path::new("."), "proj", "2026-12-25T00:00:00Z");
            st.registry.set_subchat_of(&sub, Some(main));
            // The turn ran and its error end reached the pump: busy is clear and the gen ended.
            st.registry.set_busy(&sub, true);
            st.registry.set_busy(&sub, false);
            let gen = st.registry.current_turn_gen(&sub);
            crate::daemon::subchats::runtime::runtime().note_turn_end(&sub, gen);
            let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
            let task = tokio::spawn(async move { code });
            let session = Session::new_core(sub.clone(), std::env::temp_dir(), "m".into(), "high".into(),
                crate::chat_core::drivers::acp::AcpDriver::new(tx), task.abort_handle(), None, "acct".into());
            session.expected_exit.store(expected, std::sync::atomic::Ordering::SeqCst);
            run_pump_exit(ChatExit::Core { task: Some(task), code: None }, session, st.sessions.clone(), st.clone(), gen).await;
            // The death card is raised on a detached task.
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            let cards = st.list_prompts().await;
            if carded {
                assert_eq!(cards.len(), 1, "{tag}: {cards:?}");
                assert_eq!(cards[0]["payload"]["card_kind"], "subchat_unfinished", "{tag}");
            } else {
                assert!(cards.is_empty(), "{tag}: {cards:?}");
            }
        }
    }

    /// A chat still on its way in ran this turn as a plain chat: dying in it
    /// completes the move and is no sub's death.
    #[cfg(windows)]
    #[tokio::test]
    async fn a_crash_while_moving_completes_the_move_and_raises_no_sub_death_card() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        let (_, cards, row) = exit_mid_turn("exit-moving", 1, true).await;
        assert!(crate::daemon::subchats::is_sub(&row), "a sub from here on");
        assert!(cards.is_empty(), "{cards:?}");
    }

    /// An OS shutdown closes the child's console first (exit 0xC000013A). The
    /// turn was cut off, not lost: the persisted busy flag must survive so the
    /// next boot's `resume_interrupted` continues it, and no death card is raised.
    #[cfg(windows)]
    #[tokio::test]
    async fn an_os_shutdown_exit_keeps_the_turn_for_the_next_boot_and_raises_no_card() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        let (busy, cards, _) = exit_mid_turn("exit-shutdown", -1073741510, false).await;
        assert!(busy, "the next boot must see the turn as cut off");
        assert!(cards.is_empty(), "no death card for a shutdown: {cards:?}");
        // Any other mid-turn exit is a death, as before.
        let (busy, cards, _) = exit_mid_turn("exit-crash", 1, false).await;
        assert!(!busy);
        assert_eq!(cards.len(), 1, "{cards:?}");
        assert_eq!(cards[0]["payload"]["card_kind"], "subchat_unfinished");
    }
}
