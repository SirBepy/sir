//! The fallback turn verdict of a Google chat (`lifecycle::spawn_harness`).
//!
//! For a Claude chat the Stop hook and `report_turn_status` decide "done" or
//! "question" and the pump only reads the result (`pump.rs`). A Google chat's shim
//! posts `/hooks/stop` itself before its result line, so the route rules on the turn
//! the same way. Only when that post never arrived (the daemon was unreachable at
//! the end of the turn, `Session::stop_seen` still false) would the turn end with no
//! state at all: no "done" sound, no Feed row. Then its clean end is "done"; a
//! question card still wins afterwards through `settled_awaiting_for`.

use crate::chat_core::ext::TurnEnd;
use crate::daemon::session::Session;

/// `awaiting` is what the turn reported (a `report_turn_status` call or a marker).
/// A Google chat whose live turn ended cleanly, reported nothing and was never ruled
/// on by the Stop route gets "done"; everything else is returned unchanged.
pub(crate) fn settle(session: &Session, awaiting: Option<String>, end: &TurnEnd, ended_cleanly: bool) -> Option<String> {
    use std::sync::atomic::Ordering::SeqCst;
    // Read and reset first: an early return below must not leave this turn's mark
    // behind to excuse the next turn.
    let stop_ruled = session.stop_seen.swap(false, SeqCst);
    if awaiting.is_some() || !ended_cleanly || stop_ruled || !session.no_stop_hook.load(SeqCst) {
        return awaiting;
    }
    // The shim's result line always carries `is_error` (`out_stream::result_line`), true on a
    // failed turn (an ACP error, a refused chat). Only an explicit false is a success: a line
    // that lacks the key settles nothing.
    end.ok_stated.then(|| "done".to_string())
}
