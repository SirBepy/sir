//! One read-only session with `codex app-server` that asks an account what it has: who is signed
//! in, which models it may run and how much of its plan is used (round C2c). No thread starts and
//! no turn runs, so nothing here runs a command or bills a token. The command is the one
//! [`CodexEnv`] builds, so the billing guard has cleared exactly the env and files the child gets.

use super::catalog::{CodexModel, RateLimits};
use super::client::{decline_all, AppServerClient};
use super::env::CodexEnv;
use super::error::CodexError;
use super::wire::ChatGptAccount;

/// What one session read. The sign-in is required (a thread never opens under another kind of
/// account, and neither does a read); the model list and the limits each fail on their own, so a
/// server that lacks one still gives the other.
#[derive(Debug)]
pub struct CodexInfo {
    pub account: ChatGptAccount,
    pub models: Result<Vec<CodexModel>, CodexError>,
    pub limits: Result<RateLimits, CodexError>,
}

/// Runs the reads on a client that is already started, then ends the server tree. `Err` only when
/// the server cannot be talked to or the account is not a ChatGPT sign-in.
pub async fn read_info(client: &AppServerClient) -> Result<CodexInfo, CodexError> {
    let outcome = async {
        client.initialize().await?;
        let account = client.account_read().await?;
        let models = client.model_list().await;
        let limits = client.rate_limits_read().await;
        Ok(CodexInfo { account, models, limits })
    }
    .await;
    client.kill().await;
    outcome
}

/// The whole read for `env`: start the guarded server, read, end it.
pub async fn read_info_in(env: &CodexEnv) -> Result<CodexInfo, CodexError> {
    let cmd = (env.command)().map_err(CodexError::other)?;
    let (client, _notes) = AppServerClient::spawn(cmd, decline_all(), env.timeouts)
        .map_err(|e| CodexError::other(format!("Could not start Codex: {e}. Is it installed?")))?;
    read_info(&client).await
}
