//! Reads the `hooks` key of a Claude `settings.json` into [`HookEntry`] values.
//! Read-only on the source: the commands are kept exactly as Joe wrote them (an
//! absolute path to a script he owns), because rewriting a guard's text would give
//! a guard nobody tested. Design.md section 8 describes the later importer that
//! copies scripts into a hub; until that exists the live file is the list.

use std::path::{Path, PathBuf};

use serde_json::Value;

use super::catalog::classify;
use super::entry::{HookEntry, Need, Unsupported};

/// Claude's default for a command hook that names no timeout.
const DEFAULT_TIMEOUT_S: u64 = 60;
const SCRIPT_EXTENSIONS: [&str; 3] = ["py", "sh", "ps1"];

/// Every command hook of `settings`, in file order.
pub fn import_settings(settings: &Value) -> Vec<HookEntry> {
    let mut out = Vec::new();
    let Some(events) = settings.get("hooks").and_then(Value::as_object) else { return out };
    for (event, groups) in events {
        for group in groups.as_array().into_iter().flatten() {
            let matcher = group.get("matcher").and_then(Value::as_str).map(str::to_string).filter(|m| !m.is_empty());
            for hook in group.get("hooks").and_then(Value::as_array).into_iter().flatten() {
                if hook.get("type").and_then(Value::as_str) != Some("command") {
                    continue;
                }
                let Some(command) = hook.get("command").and_then(Value::as_str) else { continue };
                let timeout_s = hook.get("timeout").and_then(Value::as_u64).unwrap_or(DEFAULT_TIMEOUT_S);
                out.push(entry_of(event, matcher.clone(), command, timeout_s));
            }
        }
    }
    out
}

fn entry_of(event: &str, matcher: Option<String>, command: &str, timeout_s: u64) -> HookEntry {
    let stem = stem_of(command);
    let class = classify(&stem, event);
    let mut needs: Vec<Need> = class.as_ref().map_or_else(|| vec![Need::Unreviewed], |c| c.needs.to_vec());
    if let Some(path) = script_path(command) {
        if !path.is_file() {
            needs.push(Need::ScriptMissing);
        }
    }
    HookEntry {
        id: stem,
        event: event.to_string(),
        matcher,
        command: command.to_string(),
        timeout_s,
        needs,
        unsupported: class.as_ref().map_or(Unsupported::Skip, |c| c.unsupported),
        remedy: class.as_ref().and_then(|c| c.remedy).map(str::to_string),
        degraded: class.as_ref().and_then(|c| c.degraded).map(str::to_string),
    }
}

/// The script's file stem; `daemon-curl` for a call to the daemon's own hook route;
/// else the command's first word.
pub fn stem_of(command: &str) -> String {
    if command.contains("curl") && command.contains("/hooks/") {
        return "daemon-curl".to_string();
    }
    match script_path(command) {
        Some(p) => p.file_stem().and_then(|s| s.to_str()).unwrap_or("hook").to_string(),
        None => command.split_whitespace().next().unwrap_or("hook").to_string(),
    }
}

/// The script file a command runs: the first whitespace-separated token, quotes
/// removed, that ends in a script extension.
pub fn script_path(command: &str) -> Option<PathBuf> {
    // A quoted path may hold spaces, so split on quotes first and then on spaces.
    let tokens = command.split('"').enumerate().flat_map(|(i, part)| {
        if i % 2 == 1 {
            vec![part.to_string()]
        } else {
            part.split_whitespace().map(str::to_string).collect()
        }
    });
    for token in tokens {
        let token = token.trim_matches('\'').to_string();
        let ext = Path::new(&token).extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase);
        if ext.as_deref().is_some_and(|e| SCRIPT_EXTENSIONS.contains(&e)) {
            return Some(PathBuf::from(token));
        }
    }
    None
}
