//! The spawn branch of a Codex chat (`HarnessProvider::Codex`): the same chat shape as a core
//! Google one (`spawn_core`), with `codex app-server` opened in this process. `CodexChat`
//! (`chat_core::drivers::codex`) runs the turns and writes the journal; its two halves are the ACP
//! driver's (`AcpDriver`, `AcpEvents`), so the session, the pump, the senders and the exit path run
//! unchanged and `spawn_core::wire` wires both. Read docs/architecture/harness-adapter.md
//! ("Round C2b") before editing.
//!
//! A Codex account has no shim: `spawn_harness` sends it here before the driver choice, so it can
//! never run the agy shim. The spawn is subscription-only by construction: the command comes from
//! `codex::guarded_command` (billing guard on the env and the config files) and every thread call
//! runs `account/read` first.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::accounts::Account;
use crate::chat_core::drivers::acp::{mcp_setup, own_env, CoreChat};
use crate::chat_core::drivers::codex::{developer_instructions, ApprovalPolicy, CodexChat, CodexEnv, StartParams};
use crate::chat_core::hooks::HookScope;
use crate::chat_core::journal_fmt::journal_path;
use crate::chat_core::policy::{hub_dir, open_rules};
use crate::daemon::hooks_server::in_process::core_hooks;
use crate::daemon::session::Session;
use crate::daemon::state::DaemonState;
use crate::harness::shim::args::ShimArgs;

use super::{LifecycleError, StartSessionParams};

/// The guarded env of the server. A test swaps it for one that points at the fake app-server.
fn codex_env(config_dir: &Path, cwd: &Path) -> Result<CodexEnv, String> {
    #[cfg(test)]
    if let Some(make) = test_env::TEST_ENV.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        return make(config_dir, cwd);
    }
    CodexEnv::guarded_from_process(config_dir.to_path_buf(), cwd.to_path_buf())
}

#[cfg(test)]
pub(super) mod test_env {
    use super::*;

    pub(in crate::daemon::lifecycle) type MakeEnv = Box<dyn Fn(&Path, &Path) -> Result<CodexEnv, String> + Send>;
    pub(in crate::daemon::lifecycle) static TEST_ENV: std::sync::Mutex<Option<MakeEnv>> = std::sync::Mutex::new(None);
}

fn refused(text: impl Into<String>) -> LifecycleError {
    LifecycleError::ProviderRefused(text.into())
}

type KeepAlive = Arc<dyn std::any::Any + Send + Sync>;

/// Opens the chat and wires it into the session map and the pump. `claude_style` and
/// `mcp_config_path` are what the shim would have been given: the same argv builds every
/// provider's model, effort, resume and system prompt, so they cannot drift.
#[allow(clippy::too_many_arguments)]
pub(super) async fn spawn_codex(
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
            super::spawn_core::wire(state, params, account, session_id, mcp_config_path, sub_parent, chat, journal, keep_alive, false).await
        }
        Err(e) => {
            let _ = std::fs::remove_file(&mcp_config_path);
            Err(e)
        }
    }
}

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
    // The env first: a refusal here must not leave a journal writer registered for a chat that never starts.
    let env = codex_env(&account.config_dir, &params.cwd).map_err(refused)?;
    let writer = crate::chat_core::journal::shared_writer(&journal).map_err(|e| refused(format!("could not open the chat's journal: {e}")))?;

    let home = dirs::home_dir().unwrap_or_default();
    let cwd = params.cwd.to_string_lossy().into_owned();
    let transcript = journal.to_string_lossy().into_owned();
    let rules = open_rules(&home, &account.config_dir, &hub_dir(&home), session_id, &cwd, &transcript, args.is_plain_resume());
    // Before the chat starts: its MCP child refuses every tool call until these are registered.
    crate::daemon::hooks_server::chat_tool_rules::register(session_id, &rules);
    let instructions = developer_instructions(&home, &account.config_dir, &params.cwd, args.append_system_prompt.as_deref(), &rules.rules_in_force());
    let mcp = mcp_setup(Some(mcp_config_path), &own_env(|k| std::env::var(k).ok()));
    let (hooks, keep_alive) = core_hooks(state, HookScope { session_id: session_id.to_string(), cwd, transcript, is_sub: role.is_sub() });
    // A sub asks for every write it does not already know is safe, so its write guard sees each
    // one; a main chat asks only for what leaves the sandbox.
    let approval = if role.is_sub() { ApprovalPolicy::Untrusted } else { ApprovalPolicy::OnRequest };

    let chat = CodexChat::start(
        &env,
        StartParams {
            session_id: session_id.to_string(),
            resume: args.is_plain_resume(),
            model: args.model,
            effort: args.effort,
            instructions,
            mcp: mcp.servers,
            hooks,
            rules,
            journal: Some(writer),
            approval,
        },
    )
    .await
    .map_err(|e| refused(e.text))?;
    Ok((chat.spawn(), journal, keep_alive))
}
