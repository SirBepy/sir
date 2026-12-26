//! The hub's hook list for a chat run through a harness (design.md, round H1): a `Hub` value
//! behind a `HubStore` (files today, a database later), the importer that fills it from
//! Joe's `settings.json`, the capability match that says which entry runs for which chat,
//! and the token resolver that lets one entry fit every machine and provider. Read
//! docs/design/provider-neutral-rules/design.md sections 2 to 6 before editing.
//!
//! Hard rules: nothing outside `store.rs` touches a hub path; nothing here writes under
//! `~/.claude`, `~/.gemini` or `~/.codex`; a script is copied byte for byte, never rewritten.

pub mod builtin;
pub mod catalog;
pub mod claude_writer;
pub mod dispatcher;
pub mod entry;
pub mod import;
pub mod store;
pub mod tokens;

use std::path::{Path, PathBuf};

use serde_json::Value;

pub use entry::{Block, HookEntry, Need, Os, Provides, Unsupported};
pub use store::{FileStore, Hub, HubChange, HubStore, HooksState};
pub use tokens::Tokens;

#[cfg(test)]
mod tests;

/// The hub for a chat on this machine: the stored one, or, when none was ever imported,
/// Joe's `settings.json` imported into it first (read-only on the source; the copy goes
/// into the app's own hub folder). The shim's `no-push` is always in the list.
///
/// A `settings.json` that cannot be read or parsed imports nothing and leaves the hub
/// empty of an import, so the next chat tries again instead of freezing an empty list.
pub fn open_or_import(store: &impl HubStore, home: &Path, config_dir: &Path) -> Hub {
    let mut hub = store.load();
    if hub.hooks_state == HooksState::Unreadable {
        log::warn!("hub: the stored hook list was unreadable (a copy is kept as hooks.json.bad); importing again from settings.json");
    }
    if hub.hooks_state != HooksState::Present {
        match read_settings(&[config_dir.join("settings.json"), home.join(".claude").join("settings.json")]) {
            Some((settings, dir)) => {
                let imported = import::import_settings(&settings, &import::Sources { dir: &dir, home });
                log::info!(
                    "hub: imported {} hooks and {} files ({} bytes) from {}; {} unreviewed, {} left as written, {} skipped",
                    imported.report.hooks,
                    imported.report.files_copied,
                    imported.report.bytes_copied,
                    dir.display(),
                    imported.report.unreviewed.len(),
                    imported.report.left_as_written.len(),
                    imported.report.skipped.len(),
                );
                match store.save(&imported.change) {
                    Ok(()) => hub = store.load(),
                    Err(e) => log::error!("hub: cannot save the import: {e}; this chat runs the shim's own rules only"),
                }
            }
            None => log::warn!("hub: no readable settings.json to import hooks from; this chat runs the shim's own rules only"),
        }
    }
    let (entry, script) = builtin::no_push();
    if !hub.hooks.iter().any(|e| e.id == builtin::NO_PUSH_ID) {
        hub.hooks.push(entry);
    }
    // The script is the app's own file: rewritten when an update changes it.
    if let Err(e) = store.save(&HubChange { scripts: vec![script], ..HubChange::default() }) {
        log::error!("hub: cannot write the no-push script: {e}; a git push is NOT refused in this chat");
    }
    hub
}

/// Whether `settings` lists at least one hook under some event: `"hooks": {"Stop": []}` is a file
/// that names no hook, so it must not hide the next settings file.
fn has_hooks(settings: &Value) -> bool {
    settings.get("hooks").and_then(Value::as_object).is_some_and(|events| events.values().any(|list| list.as_array().is_some_and(|l| !l.is_empty())))
}

/// The first `settings.json` that parses AND carries hooks, with the folder it sits in. A per-account
/// settings file with no `hooks` key must not hide `~/.claude/settings.json`, because the import
/// is done once and a hub frozen without Joe's rules would stay that way.
fn read_settings(candidates: &[PathBuf]) -> Option<(Value, PathBuf)> {
    for path in candidates {
        let Ok(text) = std::fs::read_to_string(path) else { continue };
        match serde_json::from_str::<Value>(&text) {
            Ok(v) if has_hooks(&v) => {
                return Some((v, path.parent().map(Path::to_path_buf).unwrap_or_default()));
            }
            Ok(_) => log::info!("hub: {} has no hooks, trying the next settings.json", path.display()),
            Err(e) => log::warn!("hub: {} is not JSON ({e}), trying the next settings.json", path.display()),
        }
    }
    None
}
