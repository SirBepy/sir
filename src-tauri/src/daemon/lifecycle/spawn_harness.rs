//! The spawn branch of a harness (`AccountKind::Harness`) chat: the checks every Google or
//! ChatGPT chat shares, then the hand-off to its in-process driver (`spawn_core` for Google's
//! `agy acp`, `spawn_codex` for Codex). Read docs/architecture/chat-core.md and
//! docs/architecture/harness-adapter.md before editing.
//!
//! What a Claude spawn has and this one leaves out on purpose: no hook settings
//! file (the driver asks the daemon's hook handlers in process), no claude.ai connectors or project MCP
//! servers (only the `cc_conductor` server), no broker token, no browser tools,
//! no auto-compact env, no compaction bookkeeping (`subchats::compaction` skips a Google chat),
//! and no push-gate role.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::accounts::model::HarnessProvider;
use crate::accounts::Account;
use crate::daemon::claude_config::{endpoint_trim, harness_prompts, write_mcp_config};
use crate::daemon::session::Session;
use crate::daemon::state::DaemonState;
use crate::sessions::kinds::InstanceKind;
use crate::sessions::registry::RegisterInput;

use super::{LifecycleError, StartSessionParams};

const NO_GATE: &str = "A push gate runs on Claude, never on a Google account. Start the gate on a Claude account.";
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

/// Checks a harness chat's start and hands it to its driver, which wires it into the session
/// map and the pump. The caller (`spawn_session_inner`) already validated the model,
/// effort and cwd and resolved the account.
pub(super) async fn spawn_harness(
    state: &Arc<DaemonState>,
    params: StartSessionParams,
    account: Account,
    sub_parent: Option<&str>,
) -> Result<Arc<Session>, LifecycleError> {
    let map = &state.sessions;
    // A refusal here never starts an agent.
    if params.fork {
        return Err(LifecycleError::ProviderRefused(NO_FORK.to_string()));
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
    // A sub's driver asks the daemon's write guard (`HookScope::is_sub`) and its MCP child is
    // marked as a sub. The toggle may already be on (set before
    // the spawn), so the role is read here. Before the frozen check, which can wake an
    // idle-frozen row: a refused spawn changes nothing.
    let role = crate::daemon::subchats::role_launch(state, &session_id, sub_parent);
    if role.is_gate() {
        return Err(LifecycleError::ProviderRefused(NO_GATE.to_string()));
    }
    super::spawn::refuse_if_frozen(state, &session_id)?;

    let turn_id = format!("{session_id}-{}", crate::daemon::claude_config::turn_nonce());
    // No browser tools and no connectors; `approval_prompt` is unlisted because the
    // driver raises the permission cards itself and a Gemini model must not be able to.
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
    // A Codex account must never reach the agy driver below.
    if account.harness.as_ref().is_some_and(|c| c.provider == HarnessProvider::Codex) {
        return super::spawn_codex::spawn_codex(state, params, account, role, session_id, claude_style, mcp_config_path, sub_parent).await;
    }
    // Every Google chat runs on the core. A chat made on the retired shim has no journal yet:
    // `spawn_core` copies its transcript's history into one first, so nothing is hidden.
    super::spawn_core::spawn_core(state, params, account, role, session_id, claude_style, mcp_config_path, sub_parent).await
}

/// What Claude's `SessionStart` hook does for a chat (`hooks_server/lifecycle.rs`
/// `on_session_start`): the cwd's project, the registry row with its pid and its
/// transcript path. A Google chat runs no hook, so the spawn does it. Idempotent:
/// an existing row keeps what it has and only gets the new pid and transcript (a chat made
/// on the retired shim pointed at its Claude-format transcript, now copied into the journal).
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
    state.registry.set_transcript_path(session_id, transcript);
    crate::daemon::machines::publish_instances_changed(state);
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

/// Where the retired shim wrote a chat's transcript (`harness::shim::transcript`), read once to
/// copy its history into the journal (`spawn_core::import_shim_history`):
/// `<CLAUDE_CONFIG_DIR>/projects/<slug>/<session>.jsonl`.
pub(super) fn transcript_path(config_dir: &Path, cwd: &Path, session_id: &str) -> PathBuf {
    config_dir
        .join("projects")
        .join(crate::tokens::encode_cwd_as_project_dir(cwd))
        .join(format!("{session_id}.jsonl"))
}
