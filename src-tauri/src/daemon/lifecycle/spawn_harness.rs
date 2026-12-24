//! The spawn branch of a Google (`AccountKind::Harness`) chat. Instead of
//! `claude` the daemon starts its own executable in the hidden `--acp-shim`
//! mode (`harness::shim`), which speaks Claude's stream-json on the outside and
//! `agy acp` inside, so `Session::new`, the session map, `drain_stderr` and
//! `run_stdout_pump` run unchanged. Read docs/architecture/harness-adapter.md
//! ("Round S1e2") before editing.
//!
//! What a Claude spawn has and this one leaves out on purpose: no hook settings
//! file (the shim posts the daemon's hook routes itself, `harness::shim::hooks`), no claude.ai connectors or project MCP
//! servers (only the `cc_conductor` server), no broker token, no browser tools,
//! no auto-compact env, no compaction bookkeeping (`subchats::compaction` skips a Google chat),
//! and no push-gate role.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::process::Command;

use crate::accounts::model::{HarnessDriver, HarnessProvider};
use crate::accounts::Account;
use crate::daemon::claude_config::{endpoint_trim, harness_prompts, write_mcp_config};
use crate::daemon::pump::run_stdout_pump;
use crate::daemon::session::Session;
use crate::daemon::state::DaemonState;
use crate::sessions::kinds::InstanceKind;
use crate::sessions::registry::RegisterInput;

use super::{LifecycleError, StartSessionParams};

const NO_GATE: &str = "A push gate runs on Claude, never on a Google account. Start the gate on a Claude account.";
const NO_CODEX: &str = "A ChatGPT (Codex) account cannot run a chat yet. Start the chat on a Claude or Google account.";
const NO_FORK: &str = "A Google chat cannot be forked yet. Start a new chat instead.";

/// The argv after the executable: `--acp-shim` FIRST (`harness::entry::is_acp_shim`
/// only honours it there), then the Claude-style flags the shim reads
/// (`harness::shim::args`; every flag it does not know is skipped).
pub(super) fn shim_argv(claude_style: Vec<String>, mcp_config: &Path) -> Vec<String> {
    let mut argv = vec!["--acp-shim".to_string()];
    argv.extend(claude_style);
    argv.push("--mcp-config".to_string());
    argv.push(mcp_config.to_string_lossy().into_owned());
    argv
}

/// The Claude texts name tools a Gemini model lacks (a tool loader, a sub-agent tool, a
/// commit skill), so the base prompt and the role rules in the argv are the harness
/// versions (a gate role never reaches here: the caller refuses it).
pub(super) fn apply_harness_prompts(claude_style: &mut [String], role: &crate::daemon::subchats::RoleLaunch) {
    harness_prompts::use_harness_base_prompt(claude_style);
    role.append_harness_prompts(claude_style);
}

/// The command that runs the shim with `argv` (from [`shim_argv`]).
#[cfg(not(test))]
fn shim_command(argv: &[String]) -> Result<Command, LifecycleError> {
    let exe = std::env::current_exe()?;
    let mut cmd = Command::new(exe);
    cmd.args(argv);
    Ok(cmd)
}

/// In a lib test the current executable is the libtest binary, which cannot
/// take `--acp-shim`; it is re-run into the test that plays the shim, with the
/// real argv handed over in the environment.
#[cfg(test)]
fn shim_command(argv: &[String]) -> Result<Command, LifecycleError> {
    let mut cmd = Command::new(std::env::current_exe()?);
    cmd.args(["--exact", super::spawn_harness_tests::SHIM_CHILD_TEST, "--nocapture", "--test-threads=1"])
        .env(super::spawn_harness_tests::SHIM_ARGV_ENV, serde_json::to_string(argv).unwrap_or_default());
    Ok(cmd)
}

/// Starts the shim for `account` and wires the child into the session map and the
/// stdout pump. The caller (`spawn_session_inner`) already validated the model,
/// effort and cwd and resolved the account.
pub(super) async fn spawn_harness(
    state: &Arc<DaemonState>,
    params: StartSessionParams,
    account: Account,
    sub_parent: Option<&str>,
) -> Result<Arc<Session>, LifecycleError> {
    let map = &state.sessions;
    // The shim refuses a fork too, but a refusal here never starts a child.
    if params.fork {
        return Err(LifecycleError::ProviderRefused(NO_FORK.to_string()));
    }
    // This path starts Google's agy (shim or core). A ChatGPT (Codex) account is a harness account
    // too but has no driver here yet; without this it would start agy under the Codex config folder.
    if account.harness.as_ref().is_some_and(|c| c.provider == HarnessProvider::Codex) {
        return Err(LifecycleError::ProviderRefused(NO_CODEX.to_string()));
    }
    let session_id = match &params.resume_id {
        Some(id) => id.clone(),
        None => params.new_session_id.clone().unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
    };
    // Before the id builds a path or an env value.
    crate::ipc::chat::attachments::validate_session_id(&session_id).map_err(LifecycleError::InvalidSessionId)?;
    if map.contains_key(&session_id) {
        return Err(LifecycleError::AlreadyExists(session_id));
    }
    // A Google chat may be a main chat or a sub, never a push gate (the gate stays on Claude).
    // A sub also passes `CC_SUBCHAT=1` to the shim (`ShimEnv::is_sub`), or its write guard
    // (`harness::shim::hooks`) never asks the daemon. The toggle may already be on (set before
    // the spawn), so the role is read here. Before the frozen check, which can wake an
    // idle-frozen row: a refused spawn changes nothing.
    let role = crate::daemon::subchats::role_launch(state, &session_id, sub_parent);
    if role.is_gate() {
        return Err(LifecycleError::ProviderRefused(NO_GATE.to_string()));
    }
    super::spawn::refuse_if_frozen(state, &session_id)?;

    let turn_id = format!("{session_id}-{}", crate::daemon::claude_config::turn_nonce());
    // No browser tools and no connectors; `approval_prompt` is unlisted because the
    // shim raises the permission cards itself and a Gemini model must not be able to.
    let mcp_config_path = write_mcp_config(&turn_id, &session_id, false, false, false, role.is_sub(), true, Default::default())
        .ok_or_else(|| LifecycleError::ProviderRefused("could not write the chat's MCP config".to_string()))?;
    let mut claude_style = endpoint_trim::chat_args(
        params.resume_id.as_deref(),
        &session_id,
        &params.model,
        &params.effort,
        false,
        false,
        false,
    );
    apply_harness_prompts(&mut claude_style, &role);
    // A Codex account has no shim: it must never reach the agy one below.
    if account.harness.as_ref().is_some_and(|c| c.provider == crate::accounts::model::HarnessProvider::Codex) {
        return super::spawn_codex::spawn_codex(state, params, account, role, session_id, claude_style, mcp_config_path, sub_parent).await;
    }
    // The account's driver picks the transport, never a fallback: a core account that quietly ran
    // the shim would make a live proof of the core a proof of the shim.
    // One exception: a chat that already has a history but no journal was made by the shim, and its
    // history is the shim's Claude-format transcript. A core turn would start a journal that
    // `ChatLog::open` prefers, hiding every earlier message, so such a chat finishes its life on the shim.
    let made_by_shim = params.resume_id.is_some() && crate::chat_core::journal::existing_journal(&session_id).is_none();
    if account.harness.as_ref().is_some_and(|c| c.driver == HarnessDriver::Core) && !made_by_shim {
        return super::spawn_core::spawn_core(state, params, account, role, session_id, claude_style, mcp_config_path, sub_parent).await;
    }
    let mut cmd = match shim_command(&shim_argv(claude_style, &mcp_config_path)) {
        Ok(cmd) => cmd,
        Err(e) => {
            let _ = std::fs::remove_file(&mcp_config_path);
            return Err(e);
        }
    };
    scrub_metered_env(&mut cmd);
    cmd.current_dir(&params.cwd)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        // The shim reads these two; it builds the env `agy` gets from an empty one itself
        // (`chat::billing_harness`), so the rest of the daemon's env stops there.
        .env("CLAUDE_CONFIG_DIR", &account.config_dir)
        .env("CC_SESSION_ID", &session_id);
    if role.is_sub() {
        cmd.env("CC_SUBCHAT", "1");
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(super::spawn::claude_creation_flags());
    }
    // Same orphan guard as a `claude` child: the pump task owns it for the chat's life.
    cmd.kill_on_drop(true);
    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(e) => {
            let _ = std::fs::remove_file(&mcp_config_path);
            return Err(e.into());
        }
    };
    crate::util::process::guard_orphan_tree(&child);
    let pid = child.id().expect("pid");
    let stdin = child.stdin.take().expect("piped stdin");
    let stdout = child.stdout.take().expect("piped stdout");
    let stderr = child.stderr.take().expect("piped stderr");

    let session = Session::new(
        session_id.clone(),
        params.cwd.clone(),
        params.model.clone(),
        params.effort.clone(),
        pid,
        stdin,
        Some(mcp_config_path),
        // No hook settings file: nothing of a Google chat runs a Claude hook.
        None,
        account.id.clone(),
    );
    // The shim posts `/hooks/stop` itself; the pump supplies "done" only for a turn whose
    // post never arrived (`pump::no_stop_hook`).
    session.no_stop_hook.store(true, std::sync::atomic::Ordering::SeqCst);
    map.insert(session_id.clone(), Arc::clone(&session));
    let drain = tokio::spawn(super::spawn::drain_stderr(stderr, Arc::clone(&session)));
    *session.stderr_drain.lock().await = Some(drain);
    // The row appears only after the session is in the map, as a Claude chat's does (its
    // SessionStart hook runs later): a send that sees the row must find the live session
    // and never respawn a second shim.
    register_without_session_start(state, &session_id, &params.cwd, pid, &transcript_path(&account.config_dir, &params.cwd, &session_id));
    // After the row exists (a card needs a window). The chat goes ahead whatever these do.
    super::harness_cards::remember_if_expired(&account);
    super::harness_cards::warn_client_code_once(state, &account, &params.cwd, &session_id, sub_parent).await;
    // What the hook's background step does: the chat's title from its first prompt, which
    // the shim writes to the transcript.
    tokio::spawn(name_from_first_prompt(
        Arc::clone(state),
        session_id.clone(),
        transcript_path(&account.config_dir, &params.cwd, &session_id),
    ));
    state.registry.bump_channel_epoch(&session_id);
    log::info!("daemon: google session {} live (shim pid={}, resume={})", session_id, pid, params.resume_id.is_some());

    tokio::spawn(run_stdout_pump(
        child,
        stdout,
        Arc::clone(&session),
        Arc::clone(map),
        Arc::clone(state),
        params.resume_id.is_some(),
    ));
    Ok(session)
}

/// What Claude's `SessionStart` hook does for a chat (`hooks_server/lifecycle.rs`
/// `on_session_start`): the cwd's project, the registry row with its pid and its
/// transcript path. A Google chat runs no hook, so the spawn does it. Idempotent:
/// an existing row keeps what it has and only gets the new pid.
/// `pid` is 0 for a chat with no child of its own (a core chat).
pub(super) fn register_without_session_start(state: &DaemonState, session_id: &str, cwd: &Path, pid: u32, transcript: &Path) {
    let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    crate::daemon::session_registration::register_project(state, cwd, &now);
    // Taken AFTER the project exists, so `register` finds it.
    let settings = std::sync::Mutex::new(state.settings.snapshot());
    state.registry.register(
        RegisterInput {
            session_id: session_id.to_string(),
            cwd: cwd.to_path_buf(),
            pid,
            kind: InstanceKind::Interactive,
            is_remote: false,
            transcript_path: Some(transcript.to_path_buf()),
            started_at: now.clone(),
        },
        &settings,
        &now,
    );
    state.registry.set_pid(session_id, pid);
    crate::daemon::machines::publish_instances_changed(state);
}

/// The shim runs with the daemon's env (it builds `agy`'s own from an empty one, S1e1),
/// but the daemon still strips every metered-route variable from the shim itself, as a
/// Claude spawn scrubs its own: a second layer, so no secret reaches the shim process.
pub(super) fn scrub_metered_env(cmd: &mut Command) {
    for name in crate::chat::billing_harness::NEVER_IN_CHILD {
        cmd.env_remove(name);
    }
}

/// The hook's `poll_first_user_prompt` + `set_name`: wait up to 30 s for the shim to write the
/// first user line, then name the chat from it (never a name already fixed).
pub(super) async fn name_from_first_prompt(state: Arc<DaemonState>, session_id: String, transcript: PathBuf) {
    // A journal reaches the disk only when a turn ends (`JournalWriter`), so a core chat's first
    // prompt can take as long as its first turn to show up; the wait ends with the chat.
    let journal = crate::chat_core::journal_fmt::is_journal_path(&transcript);
    for _ in 0..if journal { 3600 } else { 30 } {
        if journal && !state.sessions.contains_key(&session_id) {
            return;
        }
        let path = transcript.clone();
        let found = tokio::task::spawn_blocking(move || first_prompt(&path)).await.ok().flatten();
        if let Some(name) = found {
            if !crate::daemon::subchats::name_is_fixed(&state.registry, &session_id) && state.registry.set_name(&session_id, name) {
                crate::daemon::machines::publish_instances_changed(&state);
            }
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(1000)).await;
    }
}

/// The first real user prompt of a transcript or a journal, cut to a title.
fn first_prompt(path: &Path) -> Option<String> {
    if !crate::chat_core::journal_fmt::is_journal_path(path) {
        return crate::tokens::first_user_prompt(path, 60);
    }
    use crate::chat_core::event::CcpEvent;
    use crate::types::chat::ContentBlock;
    let text = std::fs::read_to_string(path).ok()?;
    text.lines().filter_map(crate::chat_core::journal_fmt::decode).find_map(|line| match line.event {
        CcpEvent::UserMessage { content, is_meta: false, .. } => {
            let text = content
                .iter()
                .filter_map(|b| match b {
                    ContentBlock::Text { text } => Some(text.as_str()),
                    _ => None,
                })
                .collect::<Vec<_>>()
                .join(" ");
            crate::tokens::title::user_prompt_label(&serde_json::json!({ "content": text }), 60)
        }
        _ => None,
    })
}

/// Where the shim writes the chat's transcript (`harness::shim::transcript`):
/// `<CLAUDE_CONFIG_DIR>/projects/<slug>/<session>.jsonl`.
pub(super) fn transcript_path(config_dir: &Path, cwd: &Path, session_id: &str) -> PathBuf {
    config_dir
        .join("projects")
        .join(crate::tokens::encode_cwd_as_project_dir(cwd))
        .join(format!("{session_id}.jsonl"))
}
