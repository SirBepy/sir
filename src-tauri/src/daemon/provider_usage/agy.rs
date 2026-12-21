//! A Google (Antigravity) account's plan limits, read from `agy usage --json`
//! (U0's chosen method, decision D3100-era): the unmodified `agy` binary under the
//! same scrubbed env a Google chat gets (`chat::billing_harness`), no token read,
//! no Google endpoint called by Conductor. Read docs/architecture/harness-adapter.md
//! ("Round G7") before editing.
//!
//! Hard rules:
//! - The child env is `harness_child_env` plus the same two guards a spawn runs
//!   (`check_metered_billing_harness`, `check_agy_settings_in`), so a settings file
//!   that routes to a metered provider refuses the read too.
//! - At most one run per `MIN_GAP`, whatever asks (poll, turn-end nudge, a page).
//! - Nothing from `agy`'s stdout is copied into an error: a failure says what
//!   happened, never what agy printed.

use super::model::{ProviderUsage, UsageWindow};
use crate::chat::billing_harness::{agent_command, check_agy_settings_in, check_metered_billing_harness, harness_child_env};
use serde_json::Value;
use std::ffi::OsStr;
use std::path::Path;
use std::time::Duration;

/// `ProviderUsage.source` of an Antigravity read.
pub const SOURCE: &str = "antigravity";
/// Two runs of `agy usage` are never closer than this.
pub const MIN_GAP: Duration = Duration::from_secs(300);
/// The command answers in under a second here; a hung one must not stall the poller.
const RUN_TIMEOUT: Duration = Duration::from_secs(30);
/// The `group` of the window set a Gemini chat runs against; the one routing reads.
pub const GEMINI_GROUP_PREFIX: &str = "Gemini";

/// Turns the one-line JSON `agy usage --json` prints into figures: per group
/// (`command.data.groups[]`), per bucket the `window` (`5h` or `weekly`), the
/// `remaining_fraction` (agy says what is LEFT; the figure kept is what is USED,
/// like Claude's) and the `reset_time`. A bucket with no `reset_time` is a window
/// nobody started: it keeps no reset. A window name or a fraction it does not
/// know is skipped, never guessed. `None` when no bucket could be read.
pub fn parse_agy_usage(account_id: &str, body: &Value) -> Option<ProviderUsage> {
    if body.get("status").and_then(Value::as_str).is_some_and(|s| s != "SUCCESS") {
        return None;
    }
    let groups = body.pointer("/command/data/groups")?.as_array()?;
    let mut windows = Vec::new();
    for group in groups {
        let Some(name) = group.get("name").and_then(Value::as_str).map(str::trim).filter(|n| !n.is_empty()) else { continue };
        let Some(buckets) = group.get("buckets").and_then(Value::as_array) else { continue };
        for bucket in buckets {
            let label = match bucket.get("window").and_then(Value::as_str) {
                Some("5h") => "5h limit",
                Some("weekly") => "Weekly limit",
                _ => continue,
            };
            let Some(left) = bucket.get("remaining_fraction").and_then(Value::as_f64).filter(|f| f.is_finite() && (0.0..=1.0).contains(f)) else {
                continue;
            };
            windows.push(
                UsageWindow {
                    label: label.to_string(),
                    used_pct: Some(((1.0 - left) * 100.0).clamp(0.0, 100.0)),
                    resets_at: bucket.get("reset_time").and_then(Value::as_str).and_then(reset_rfc3339),
                    group: Some(name.to_string()),
                    ..Default::default()
                },
            );
        }
    }
    if windows.is_empty() {
        return None;
    }
    Some(ProviderUsage {
        account_id: account_id.to_string(),
        fetched_at: chrono::Utc::now().to_rfc3339(),
        source: SOURCE.to_string(),
        windows,
        ..Default::default()
    })
}

/// A reset time as RFC 3339 UTC. The Unix epoch is "never started" (an older agy
/// wrote it for an untouched bucket), so it reads as none.
fn reset_rfc3339(s: &str) -> Option<String> {
    let t = chrono::DateTime::parse_from_rfc3339(s.trim()).ok()?;
    (t.timestamp() > 0).then(|| t.with_timezone(&chrono::Utc).to_rfc3339())
}

/// The `agy usage --json` command: an EMPTY env plus the allowlist, run from `home`
/// (the command reads no workspace). `Err` is the refusal a spawn would give.
pub fn usage_command(
    bin: &OsStr,
    ambient: impl IntoIterator<Item = (String, String)>,
    home: &Path,
) -> Result<std::process::Command, String> {
    let env = harness_child_env(ambient, &[]);
    check_metered_billing_harness(&env).map_err(|e| e.to_string())?;
    check_agy_settings_in(home).map_err(|e| e.to_string())?;
    let mut cmd = agent_command(bin, &["usage", "--json"], &env);
    cmd.current_dir(home);
    Ok(cmd)
}

/// Runs `usage_command` and returns its stdout. Every failure is a fixed sentence.
pub async fn run_usage_command() -> Result<String, String> {
    let bin = crate::util::agy_bin::resolve().map_err(|_| "Antigravity (agy) is not installed".to_string())?;
    let home = dirs::home_dir().ok_or_else(|| "no home folder to run Antigravity from".to_string())?;
    let std_cmd = usage_command(&bin, std::env::vars(), &home)?;
    let mut cmd = tokio::process::Command::from(std_cmd);
    cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let child = cmd.spawn().map_err(|_| "Antigravity could not be started".to_string())?;
    let out = tokio::time::timeout(RUN_TIMEOUT, child.wait_with_output())
        .await
        .map_err(|_| "Antigravity's usage command did not answer in time".to_string())?
        .map_err(|_| "Antigravity's usage command failed".to_string())?;
    if !out.status.success() {
        return Err("Antigravity's usage command failed (is it signed in?)".to_string());
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

/// One read: `run` supplies agy's stdout (the real command in the daemon, a fixture
/// in a test). Never fails: a problem is an "unknown" read that says what.
pub async fn fetch<F, Fut>(account_id: &str, run: F) -> ProviderUsage
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<String, String>>,
{
    let unknown = |msg: &str| ProviderUsage::unknown(account_id, SOURCE, msg);
    let text = match run().await {
        Ok(t) => t,
        Err(msg) => return unknown(&msg),
    };
    let Ok(body) = serde_json::from_str::<Value>(text.trim()) else {
        return unknown("Antigravity's usage answer was not the expected JSON");
    };
    parse_agy_usage(account_id, &body).unwrap_or_else(|| unknown("Antigravity's usage answer had no limits"))
}

#[cfg(test)]
mod tests;
