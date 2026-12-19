//! The turn verdict of a chat that has no Stop hook (a Google chat, `lifecycle::spawn_harness`).
//!
//! For a Claude chat the Stop hook and `report_turn_status` decide "done" or
//! "question" and the pump only reads the result (`pump.rs`). A Google chat runs
//! no hook, so a turn that reported nothing would end with no state at all: no
//! "done" sound, no Feed row. Its clean end is "done"; a question card still wins
//! afterwards through `settled_awaiting_for`.

use crate::daemon::session::Session;

/// `awaiting` is what the turn reported (a `report_turn_status` call or a marker).
/// A chat with no Stop hook whose live turn ended cleanly and reported nothing
/// gets "done"; everything else is returned unchanged.
pub(crate) fn settle(session: &Session, awaiting: Option<String>, result_line: &str, ended_cleanly: bool) -> Option<String> {
    if awaiting.is_some() || !ended_cleanly || !session.no_stop_hook.load(std::sync::atomic::Ordering::SeqCst) {
        return awaiting;
    }
    // The shim's result line always carries `is_error` (`out_stream::result_line`), true on a
    // failed turn (an ACP error, a refused chat). Only an explicit false is a success: a line
    // that does not parse or lacks the key settles nothing.
    let ok = serde_json::from_str::<serde_json::Value>(result_line)
        .ok()
        .and_then(|v| v.get("is_error").and_then(|e| e.as_bool()))
        == Some(false);
    ok.then(|| "done".to_string())
}
