//! The safety net for a sub that ended on a transport error and nothing retried: an
//! idle sub whose transcript ends on the CLI's own API-error line. It covers what
//! the pump's live hook cannot see: a turn that ended before this daemon started, a
//! child that died after the error, a retry state a restart wiped. It rides the busy
//! watchdog's 60 second tick through `subchats::stuck::sweep_now`.

use super::{classify, Sender};
use crate::daemon::state::DaemonState;
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// An error line older than this belongs to a chat Joe left alone, not to a blip.
const FRESH_FOR: chrono::Duration = chrono::Duration::minutes(60);
/// The live hook acts on a fresh error first; the sweep waits this long before it does.
const SETTLE: chrono::Duration = chrono::Duration::seconds(30);
/// How much of the transcript's end is read.
const TAIL_BYTES: u64 = 256 * 1024;

/// The transient error a transcript ends on, if its newest message is the CLI's
/// API-error line. Lines that are neither a user nor an assistant message (turn
/// durations, titles) are skipped; a user message after the error means the chat went on.
pub(super) fn ends_on_transport_error(path: &Path) -> Option<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut f = std::fs::File::open(path).ok()?;
    let len = f.metadata().ok()?.len();
    f.seek(SeekFrom::Start(len.saturating_sub(TAIL_BYTES))).ok()?;
    let mut buf = Vec::new();
    f.read_to_end(&mut buf).ok()?;
    let text = String::from_utf8_lossy(&buf);
    let last = text
        .lines()
        .rev()
        .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
        .find(|v| matches!(v["type"].as_str(), Some("assistant" | "user")))?;
    if last["type"] != "assistant" || last["isApiErrorMessage"] != true {
        return None;
    }
    let error = crate::tokens::assistant_text(&last)?;
    classify::is_transient(&error).then(|| classify::clip(&error))
}

/// Production entry: the registry's own transcript lookup and the real resend.
pub(crate) async fn sweep(state: &Arc<DaemonState>, now: chrono::DateTime<chrono::Utc>) {
    let of = |id: &str| crate::context_status::resolve_transcript(&state.registry, id);
    sweep_with(state, now, &of, super::real_sender()).await;
}

/// [`sweep`] with the transcript lookup and the resend injected. Returns the subs it
/// started a retry for.
pub(crate) async fn sweep_with(
    state: &Arc<DaemonState>,
    now: chrono::DateTime<chrono::Utc>,
    transcript_of: &(dyn Fn(&str) -> Option<PathBuf> + Sync),
    sender: Sender,
) -> Vec<String> {
    let mut started = Vec::new();
    for inst in state.registry.list() {
        let id = inst.session_id.clone();
        if !crate::daemon::subchats::is_sub(&inst) || inst.busy || inst.ended_at.is_some() || inst.subchat_finished {
            continue;
        }
        if super::is_retrying(&id) || super::has_given_up(&id) || !super::eligible(state, &id) {
            continue;
        }
        // Something else already explains why it is idle: a queue, a wait, a question for Joe.
        if crate::daemon::subchats::held::is_held(&id)
            || crate::daemon::subchats::writers::waiting_behind(state, &id).is_some()
            || crate::daemon::subchats::waits::waiting_on_sub(&id).is_some()
            || crate::daemon::lifecycle::has_open_prompt(state, &id).await
        {
            continue;
        }
        let Some(path) = transcript_of(&id) else { continue };
        let Some(modified) = std::fs::metadata(&path).ok().and_then(|m| m.modified().ok()).map(chrono::DateTime::<chrono::Utc>::from) else {
            continue;
        };
        let age = now.signed_duration_since(modified);
        if age < SETTLE || age > FRESH_FOR {
            continue;
        }
        let Some(error) = ends_on_transport_error(&path) else { continue };
        log::warn!("net_retry: sub {id} is idle on a transport error nobody retried, retrying: {error}");
        super::on_failed(state, &id, &error, state.registry.current_turn_gen(&id), sender.clone());
        started.push(id);
    }
    started
}
