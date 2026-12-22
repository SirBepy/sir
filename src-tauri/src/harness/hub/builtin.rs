//! The one hook the app ships itself: `no-push`. A harness chat never pushes (a push needs
//! a Claude chat's test pipeline and Joe's own hand), so this entry is not in Joe's
//! `settings.json`; the hub gets it beside the imported list, as an ordinary entry whose
//! script is an ordinary file under `hooks/scripts`. No Rust rule decides anything.

use super::catalog::NO_PUSH_REMEDY;
use super::entry::{HookEntry, Unsupported, ANTIGRAVITY};
use super::store::Script;

const NO_PUSH_PY: &str = include_str!("no_push.py");
pub const NO_PUSH_ID: &str = "no-push";
const NO_PUSH_FILE: &str = "no-push.py";

pub fn no_push() -> (HookEntry, Script) {
    let entry = HookEntry {
        id: NO_PUSH_ID.to_string(),
        event: "PreToolUse".to_string(),
        matcher: Some("Bash|PowerShell".to_string()),
        command: format!("{{{{PY}}}} \"{{{{HUB}}}}/hooks/scripts/{NO_PUSH_FILE}\""),
        timeout_s: 20,
        os: Vec::new(),
        needs: Vec::new(),
        unsupported: Unsupported::Warn,
        remedy: Some(NO_PUSH_REMEDY.to_string()),
        // A Claude chat pushes through its own pipeline; codex joins when its chats exist.
        applies_to: vec![ANTIGRAVITY.to_string(), "codex".to_string()],
        exclude: Vec::new(),
        degraded: None,
    };
    (entry, Script { rel: NO_PUSH_FILE.to_string(), bytes: NO_PUSH_PY.as_bytes().to_vec() })
}
