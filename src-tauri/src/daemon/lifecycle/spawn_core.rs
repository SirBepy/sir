//! The spawn branch of a Google chat: `agy acp` opened in this process (the retired
//! `--acp-shim` child ran it in a hidden process). `AcpChat` (`chat_core::drivers::acp`) runs the turns and writes the
//! journal; the `Session` holds its write half (`Transport::Core`) and the pump drains its CCP
//! events (`pump::run_core_pump`), so the senders, the session map and the exit path run
//! unchanged. Read docs/architecture/chat-core.md before editing.
//!
//! What differs from a Claude spawn, on purpose: no child, so the row's pid is 0 (every pid
//! consumer skips 0) and `Session::pid` is `None`; no stderr drain; the chat's transcript is its
//! journal (`<data dir>/journal/<id>.jsonl`), which the row, the history pages, the context
//! percent and the facts scan all read by path.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::accounts::Account;
use crate::chat_core::drivers::acp::{mcp_setup, own_env, system_prompt, AcpChat, AcpEnv, CoreChat, StartParams};
use crate::chat_core::hooks::HookScope;
use crate::chat_core::journal_fmt::journal_path;
use crate::chat_core::policy::{hub_dir, open_rules};
use crate::daemon::hooks_server::in_process::core_hooks;
use crate::daemon::session::Session;
use crate::daemon::state::DaemonState;
use crate::harness::shim::args::ShimArgs;

use super::{LifecycleError, StartSessionParams};

/// The guarded env of the agent. A test swaps it for one that points at the fake agent.
fn core_env(config_dir: &Path, cwd: &Path, session_id: &str) -> Result<AcpEnv, String> {
    #[cfg(test)]
    if let Some(make) = test_env::TEST_ENV.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        return make(config_dir, cwd, session_id);
    }
    AcpEnv::guarded_from_process(config_dir.to_path_buf(), cwd.to_path_buf(), session_id)
}

#[cfg(test)]
pub(super) mod test_env {
    use super::*;

    pub(in crate::daemon::lifecycle) type MakeEnv = Box<dyn Fn(&Path, &Path, &str) -> Result<AcpEnv, String> + Send>;
    pub(in crate::daemon::lifecycle) static TEST_ENV: std::sync::Mutex<Option<MakeEnv>> = std::sync::Mutex::new(None);
}

fn refused(text: impl Into<String>) -> LifecycleError {
    LifecycleError::ProviderRefused(text.into())
}

/// Opens the chat and wires it into the session map and the pump. `claude_style` and
/// `mcp_config_path` are what the shim would have been given: the same argv builds both drivers'
/// model, effort, resume and system prompt, so they cannot drift.
#[allow(clippy::too_many_arguments)]
pub(super) async fn spawn_core(
    state: &Arc<DaemonState>,
    params: StartSessionParams,
    account: Account,
    role: crate::daemon::subchats::RoleLaunch,
    session_id: String,
    claude_style: Vec<String>,
    mcp_config_path: PathBuf,
    sub_parent: Option<&str>,
) -> Result<Arc<Session>, LifecycleError> {
    match open_chat(state, &params, &account, &role, &session_id, claude_style, &mcp_config_path).await {
        Ok((chat, journal, keep_alive)) => {
            Ok(wire(state, params, account, session_id, mcp_config_path, sub_parent, chat, journal, keep_alive, true).await?)
        }
        Err(e) => {
            let _ = std::fs::remove_file(&mcp_config_path);
            Err(e)
        }
    }
}

type KeepAlive = Arc<dyn std::any::Any + Send + Sync>;

async fn open_chat(
    state: &Arc<DaemonState>,
    params: &StartSessionParams,
    account: &Account,
    role: &crate::daemon::subchats::RoleLaunch,
    session_id: &str,
    claude_style: Vec<String>,
    mcp_config_path: &Path,
) -> Result<(CoreChat, PathBuf, KeepAlive), LifecycleError> {
    let args = ShimArgs::parse(&super::spawn_harness::driver_argv(claude_style, mcp_config_path));
    let data_dir = crate::settings::paths::data_dir().map_err(|e| refused(format!("no data folder for the chat's journal: {e}")))?;
    let journal = journal_path(&data_dir, session_id).ok_or_else(|| refused("this chat id cannot name a journal"))?;
    if params.resume_id.is_some() {
        let (state, config, cwd, id, at) = (Arc::clone(state), account.config_dir.clone(), params.cwd.clone(), session_id.to_string(), journal.clone());
        tokio::task::spawn_blocking(move || import_shim_history(&state, &config, &cwd, &id, &at))
            .await
            .map_err(|e| refused(format!("could not copy this chat's earlier history into its journal: {e}")))??;
    }
    let writer = crate::chat_core::journal::shared_writer(&journal).map_err(|e| refused(format!("could not open the chat's journal: {e}")))?;
    let env = core_env(&account.config_dir, &params.cwd, session_id).map_err(refused)?;

    let home = dirs::home_dir().unwrap_or_default();
    let cwd = params.cwd.to_string_lossy().into_owned();
    let transcript = journal.to_string_lossy().into_owned();
    let rules = open_rules(&home, &account.config_dir, &hub_dir(&home), session_id, &cwd, &transcript, args.is_plain_resume());
    // Before the chat starts: its MCP child refuses every tool call until these are registered.
    crate::daemon::hooks_server::chat_tool_rules::register(session_id, &rules);
    let append = system_prompt(&home, &account.config_dir, &params.cwd, args.append_system_prompt.as_deref(), &rules.rules_in_force());
    let mcp = mcp_setup(Some(mcp_config_path), &own_env(|k| std::env::var(k).ok()));
    let (hooks, keep_alive) = core_hooks(state, HookScope { session_id: session_id.to_string(), cwd, transcript, is_sub: role.is_sub() });

    let chat = AcpChat::start(
        &env,
        StartParams {
            session_id: session_id.to_string(),
            resume: args.is_plain_resume(),
            model: args.model,
            effort: args.effort,
            append,
            mcp: mcp.servers,
            servers: mcp.names,
            hooks,
            rules,
            journal: Some(writer),
        },
    )
    .await
    .map_err(|e| refused(e.text))?;
    Ok((chat.spawn(), journal, keep_alive))
}

/// A chat made on the retired shim has a Claude-format transcript and no journal: its history is
/// copied into the journal once, before the first core turn would start a journal that hides it
/// (`chat_core::journal_import`). The transcript is the row's own when it names one, else where
/// the shim wrote it under the account's config folder. A copy that fails refuses the start, so
/// the chat never goes on with its history out of sight; the transcript is never written to.
/// The agy conversation needs no move: the shim and the core keep it in the same session map
/// (`<config>/acp-sessions/<id>.json`).
fn import_shim_history(state: &DaemonState, config_dir: &Path, cwd: &Path, session_id: &str, journal: &Path) -> Result<(), LifecycleError> {
    use crate::chat_core::journal_import::{has_history, import_transcript, Imported};
    if has_history(journal) {
        return Ok(());
    }
    let own = state.registry.get(session_id).and_then(|i| i.transcript_path).filter(|p| !crate::chat_core::journal_fmt::is_journal_path(p) && p.is_file());
    let transcript = own.unwrap_or_else(|| super::spawn_harness::transcript_path(config_dir, cwd, session_id));
    match import_transcript(&transcript, journal) {
        Ok(Imported::Copied { events }) => {
            log::info!("daemon: google session {session_id}: copied {events} events of its shim transcript {} into its journal", transcript.display());
            Ok(())
        }
        Ok(_) => Ok(()),
        Err(e) => Err(refused(format!("could not copy this chat's earlier history into its journal: {e}"))),
    }
}

/// `google` is false for a Codex chat (`spawn_codex`), which shares everything below but not the
/// Google login-expiry and client-code cards.
#[allow(clippy::too_many_arguments)]
pub(super) async fn wire(
    state: &Arc<DaemonState>,
    params: StartSessionParams,
    account: Account,
    session_id: String,
    mcp_config_path: PathBuf,
    sub_parent: Option<&str>,
    chat: CoreChat,
    journal: PathBuf,
    keep_alive: KeepAlive,
    google: bool,
) -> Result<Arc<Session>, LifecycleError> {
    let map = &state.sessions;
    let CoreChat { driver, events, task } = chat;
    let session = Session::new_core(
        session_id.clone(),
        params.cwd.clone(),
        params.model.clone(),
        params.effort.clone(),
        driver,
        task.abort_handle(),
        Some(mcp_config_path.clone()),
        account.id.clone(),
    );
    // The in-process Stop check settles every turn, so the pump's fallback verdict stays armed
    // only for a turn whose check could not be asked (`pump::no_stop_hook`).
    session.no_stop_hook.store(true, std::sync::atomic::Ordering::SeqCst);
    // The open took seconds: a second spawn of this id may have got in since the first check, so
    // the claim of the slot is one atomic step. The loser leaves the winner's MCP file alone: it
    // is the same path only when both spawns share a turn id, which the file name never does.
    match map.entry(session_id.clone()) {
        dashmap::mapref::entry::Entry::Occupied(_) => {
            task.abort();
            let _ = std::fs::remove_file(&mcp_config_path);
            return Err(LifecycleError::AlreadyExists(session_id));
        }
        dashmap::mapref::entry::Entry::Vacant(slot) => {
            slot.insert(Arc::clone(&session));
        }
    }
    // After the session is in the map, as the shim spawn does: a send that sees the row finds the
    // live session and never respawns a second chat.
    super::spawn_harness::register_without_session_start(state, &session_id, &params.cwd, 0, &journal);
    if google {
        super::harness_cards::remember_if_expired(&account);
        super::harness_cards::warn_client_code_once(state, &account, &params.cwd, &session_id, sub_parent).await;
    }
    tokio::spawn(super::spawn_harness::name_from_first_prompt(Arc::clone(state), session_id.clone(), journal));
    state.registry.bump_channel_epoch(&session_id);
    log::info!("daemon: {} session {} live (core, resume={})", if google { "google" } else { "codex" }, session_id, params.resume_id.is_some());

    let (pump_session, pump_map, pump_state) = (Arc::clone(&session), Arc::clone(map), Arc::clone(state));
    tokio::spawn(async move {
        // The chat's hooks hold the daemon weakly; this keeps it for as long as the chat is read.
        let _keep_alive = keep_alive;
        crate::daemon::pump::run_core_pump(events, task, pump_session, pump_map, pump_state).await;
    });
    Ok(session)
}
