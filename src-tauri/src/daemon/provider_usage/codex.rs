//! A ChatGPT (Codex) account's plan limits and model list, read from `codex app-server`
//! (`account/rateLimits/read`, `model/list`) in one short read-only session
//! (`chat_core::drivers::codex::usage`). No token is read or sent by Conductor: Codex keeps its own
//! sign-in in the account's `CODEX_HOME`, and the session runs under the same billing guard a chat
//! does. Read docs/architecture/harness-adapter.md ("Round C2c") before editing.
//!
//! The windows carry no `group` (Codex has one pool for the plan; the per-model buckets are not
//! read) and are named "5h limit" and "Weekly limit" from their length, the labels
//! `src/shared/google-usage.ts` `codexGroup` looks for. A window of another length keeps a label
//! of its own, which routing counts and no dial draws.

use super::model::{ProviderUsage, UsageWindow};
use crate::accounts::model::HarnessConfig;
use crate::chat_core::drivers::codex::{CodexError, CodexErrorKind, CodexInfo, CodexModel, RateLimits, RateWindow};
use std::time::Duration;

/// `ProviderUsage.source` of a Codex read.
pub const SOURCE: &str = "codex";
/// Two reads of one account are never closer than this: each starts a Node process tree.
pub const MIN_GAP: Duration = Duration::from_secs(300);

/// One window as the usage hub keeps it. The label comes from the window's length; a window that
/// states no length is named by its place.
fn usage_window(w: &RateWindow, place: &str) -> UsageWindow {
    UsageWindow {
        label: window_label(w.duration_mins, place),
        used_pct: Some(w.used_percent),
        resets_at: w.resets_at.and_then(|t| chrono::DateTime::from_timestamp(t, 0)).map(|t| t.to_rfc3339()),
        ..Default::default()
    }
}

fn window_label(mins: Option<i64>, place: &str) -> String {
    match mins {
        Some(300) => "5h limit".to_string(),
        Some(10080) => "Weekly limit".to_string(),
        Some(m) if m % 1440 == 0 => format!("{}d limit", m / 1440),
        Some(m) if m % 60 == 0 => format!("{}h limit", m / 60),
        Some(m) => format!("{m} min limit"),
        None => format!("{place} limit"),
    }
}

/// The windows of a read, primary first.
pub fn windows_of(limits: &RateLimits) -> Vec<UsageWindow> {
    limits
        .primary
        .iter()
        .map(|w| usage_window(w, "Primary"))
        .chain(limits.secondary.iter().map(|w| usage_window(w, "Secondary")))
        .collect()
}

/// What a failed read says on the account's row. A server that died has its last words in the
/// error; they stay out of a line the UI shows.
fn problem_text(e: &CodexError) -> String {
    match e.kind {
        CodexErrorKind::Died => "Codex stopped before it answered".to_string(),
        CodexErrorKind::Transient => "Codex was busy, so the limits could not be read".to_string(),
        _ => e.message.clone(),
    }
}

/// One read's two results: the figures, and the models when the list was read.
pub struct CodexRead {
    pub usage: ProviderUsage,
    pub models: Option<Vec<CodexModel>>,
}

/// Turns what the session read into the hub's figures. Never fails: a problem is an "unknown"
/// that says what, which routing never counts as a limit.
pub fn read_from(account_id: &str, read: Result<CodexInfo, CodexError>) -> CodexRead {
    let unknown = |msg: String| ProviderUsage::unknown(account_id, SOURCE, msg);
    let info = match read {
        Ok(i) => i,
        Err(e) => return CodexRead { usage: unknown(problem_text(&e)), models: None },
    };
    let models = info.models.ok();
    let usage = match info.limits {
        Ok(limits) => ProviderUsage {
            account_id: account_id.to_string(),
            fetched_at: chrono::Utc::now().to_rfc3339(),
            source: SOURCE.to_string(),
            windows: windows_of(&limits),
            ..Default::default()
        },
        Err(e) => unknown(problem_text(&e)),
    };
    CodexRead { usage, models }
}

/// Writes the model list a read found into the account's config. True when something changed.
/// The default model stays the user's pick while it is still offered; otherwise it follows the
/// server's own default. An empty list changes nothing (a failed read is not "no models").
pub fn apply_models(config: &mut HarnessConfig, models: &[CodexModel]) -> bool {
    if models.is_empty() {
        return false;
    }
    let listed: Vec<_> = models.iter().map(CodexModel::to_harness).collect();
    let mut changed = config.models != listed;
    config.models = listed;
    let keeps_default = config.default_model.as_ref().is_some_and(|d| models.iter().any(|m| &m.id == d));
    if !keeps_default {
        let wanted = crate::chat_core::drivers::codex::default_model(models);
        changed |= config.default_model != wanted;
        config.default_model = wanted;
    }
    changed
}

/// The real read for `account`: the guarded server under the account's own `CODEX_HOME`, in the
/// same scratch folder the add uses (a read never runs in a project).
pub async fn read_account(account: &crate::accounts::Account) -> Result<CodexInfo, CodexError> {
    let scratch = crate::settings::paths::data_dir().map_err(|e| CodexError::other(e.to_string()))?.join("harness").join("probe-codex");
    std::fs::create_dir_all(&scratch).map_err(|e| CodexError::other(format!("could not make the scratch folder: {e}")))?;
    let env = crate::chat_core::drivers::codex::CodexEnv::guarded_from_process(account.config_dir.clone(), scratch).map_err(CodexError::other)?;
    crate::chat_core::drivers::codex::read_info_in(&env).await
}

#[cfg(test)]
mod tests;
