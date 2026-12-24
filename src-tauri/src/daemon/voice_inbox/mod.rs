//! Recorder uploads read automatically and reported to Joe (todo pc-2003, steps 1 to 5).
//!
//! `voice_transcribe` leaves a transcript in the vault and calls [`on_exported`]. The notes wait in
//! a queue until the batch is due (3 minutes after the last export, at once at 5 waiting, a long
//! recording alone), then the daemon starts ONE read-only Sonnet sub in the "No project" main chat
//! (`subchats::spawn::plan_for_daemon`). The sub's launch is locked to `Read` and `Grep` in its
//! own batch folder plus one tool, `voice_report` (`claude_config::voice_lock`, the hook gate
//! `hooks_server::voice_guard`, the MCP child's `CC_VOICE` list). Its answer is checked against the
//! transcript (`report`) and becomes ONE confirm card (`card`). Nothing is written to any project
//! or note until Joe taps File todos: a transcript is data a stranger could have phrased, so
//! nothing it says starts work by itself.
//!
//! The receipt next to each recording carries `triage`: `queued` (waiting), `running` (a sub has
//! it), `carded` (the card is open), `done` (settled), `skipped`. A receipt that has any value
//! is never queued again, so a recording is read once.

mod brief;
mod card;
mod cap;
mod driver;
mod queue;
pub mod report;
#[cfg(test)]
mod tests;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::daemon::state::DaemonState;
use crate::daemon::voice_upload::store::Received;

/// Quiet time after the last export before a batch starts.
pub const BATCH_WAIT_MS: u64 = 3 * 60 * 1000;
/// Notes that start a batch at once.
pub const BATCH_MAX: usize = 5;
/// A recording at least this long is read alone, so one long ramble never shares a context.
pub const LONG_NOTE_MS: u64 = 15 * 60 * 1000;
/// Voice subs started per local day. A hard cap: past it the notes wait for tomorrow.
pub const DAILY_CAP: u32 = 12;

/// `<data dir>/voice-notes`, the same folder the upload store and the triage log use.
pub fn root() -> PathBuf {
    crate::settings::paths::data_dir().unwrap_or_else(|_| std::env::temp_dir()).join("voice-notes")
}

/// A session id reduced to what is safe in a folder name.
fn safe_id(id: &str) -> String {
    id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect()
}

/// The folder a voice sub reads: its own id names it, so it exists before the child does.
pub fn batch_dir(sub_id: &str) -> PathBuf {
    root().join("batches").join(safe_id(sub_id))
}

/// Where the checked reports are kept, one file per batch.
pub fn reports_dir() -> PathBuf {
    root().join("reports")
}

/// `voice_transcribe`'s one call: the transcript of `r` is in the vault at `note`.
pub fn on_exported(r: &Received, note: &Path) {
    queue::enqueue(r, note);
}

/// The open No project main chat a voice row or card is shown in, if one is open.
pub fn main_chat(state: &Arc<DaemonState>) -> Option<String> {
    driver::find_main(state)
}

/// Starts the queue's driver and queues what an earlier run left behind. Called once from daemon
/// boot, inside the runtime.
pub fn install(state: Arc<DaemonState>, app_data: PathBuf) {
    driver::spawn(state);
    let store = crate::daemon::voice_upload::store::UploadStore::new(app_data.join("voice-notes").join("audio"));
    tokio::task::spawn_blocking(move || queue::rescan(&store));
}
