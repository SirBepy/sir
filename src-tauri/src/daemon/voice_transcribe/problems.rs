//! The two silent failures of transcription made visible (pc-2003 step 7): a speech-to-text engine
//! that cannot start, and recordings that failed `MAX_ATTEMPTS` times. Both go to the Feed as a
//! quiet row in the No project main chat's card log (`card_log::raise_alert`), so they are there
//! with no window open. Failed recordings also get one Feed-only card (`raise_tiny_card`: no dot,
//! no sound, no push) with Retry, which puts them back on the worker's queue.
//!
//! The worker calls the wrappers at the top without a daemon in tests: with nothing installed
//! every wrapper is a no-op, so the transcription tests never need a daemon state. The `_in`
//! functions take the state and queue as arguments so this file's own tests build their own.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use serde_json::json;
use tokio::sync::mpsc::UnboundedSender;

use crate::daemon::state::DaemonState;
use crate::daemon::subchats::card_log::{self, Alert, AlertText};
use crate::daemon::subchats::cards::{raise_tiny_card, CardAnswer, CardOption, RaisedCard};
use crate::daemon::voice_upload::store::{receipt_of, update_receipt, Received, UploadStore};

/// Card kind of the Retry card; `card_log::alerts_for_card_kind` maps it to [`Alert::VoiceTranscribe`].
pub const FAILED_CARD_KIND: &str = "voice_transcribe_failed";
pub(super) const RETRY: &str = "Retry";
pub(super) const LEAVE: &str = "Leave them";

struct Wiring {
    state: Arc<DaemonState>,
    requeue: UnboundedSender<Received>,
}

static WIRING: OnceLock<Wiring> = OnceLock::new();

/// Recordings that failed for good and have not been retried or left: (recording, last error).
static FAILED: Mutex<Vec<(Received, String)>> = Mutex::new(Vec::new());
/// The Retry card is up; a further failure only refreshes the row.
static CARD_UP: AtomicBool = AtomicBool::new(false);
/// The engine row is open, so a second blocked recording does not write another.
static ENGINE_ROW: AtomicBool = AtomicBool::new(false);

pub(super) fn failed() -> std::sync::MutexGuard<'static, Vec<(Received, String)>> {
    FAILED.lock().unwrap_or_else(|p| p.into_inner())
}

fn last_error(r: &Received) -> String {
    receipt_of(&r.audio).and_then(|v| v["error"].as_str().map(str::to_string)).unwrap_or_default()
}

/// Wires the daemon in. Rows an earlier run left open are taken down first (the engine may be
/// fixed by now, and the failed ones come back from their receipts below), so a row never
/// outlives the problem it names.
pub(super) fn install(state: Arc<DaemonState>, requeue: UnboundedSender<Received>, store: &UploadStore) {
    card_log::settle_alerts_everywhere(&state, &[Alert::VoiceEngine, Alert::VoiceTranscribe]);
    let left: Vec<(Received, String)> = store
        .receipts_where(|r| r["transcription"] == "failed" && r["failed_ack"].as_bool() != Some(true))
        .into_iter()
        .map(|r| {
            let why = last_error(&r);
            (r, why)
        })
        .collect();
    let any = !left.is_empty();
    *failed() = left;
    if WIRING.set(Wiring { state: state.clone(), requeue: requeue.clone() }).is_err() {
        log::warn!("voice transcribe: problems were already wired");
        return;
    }
    if any {
        tokio::spawn(async move { raise_failed(&state, &requeue).await });
    }
}

/// What Joe reads: one plain line, never a path or the engine's own output at length.
fn plain(s: &str) -> String {
    let line = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let line: String = line.chars().filter(|c| !matches!(c, '`' | '<' | '>' | '[' | ']' | '*' | '|' | '#' | '!' | '\\')).collect();
    line.chars().take(160).collect()
}

/// The engine cannot start: recordings wait for it and nothing else says so.
pub(super) fn engine_missing(why: &str) {
    let Some(w) = WIRING.get() else { return };
    let (state, why) = (w.state.clone(), why.to_string());
    tokio::spawn(async move { engine_missing_in(&state, &why) });
}

pub(super) fn engine_missing_in(state: &Arc<DaemonState>, why: &str) {
    if ENGINE_ROW.swap(true, Ordering::AcqRel) {
        return;
    }
    let Some(main) = crate::daemon::voice_inbox::main_chat(state) else {
        // Tried again by the next blocked recording or the next start.
        ENGINE_ROW.store(false, Ordering::Release);
        log::warn!("voice transcribe: no No project chat to show the missing engine in");
        return;
    };
    let text = format!(
        "Voice recordings are uploaded but cannot be turned into text: the speech-to-text engine cannot start ({}). They wait and are read as soon as it works; nothing is lost.",
        plain(why)
    );
    let points = vec!["Set up the speech engine again (Settings, Voice) and they continue by themselves.".to_string()];
    card_log::raise_alert(state, &main, None, Alert::VoiceEngine, AlertText { verdict: "Voice notes cannot be read".into(), text, points });
}

/// The engine answers again: the row comes down.
pub(super) fn engine_back() {
    let Some(w) = WIRING.get() else { return };
    engine_back_in(&w.state);
}

pub(super) fn engine_back_in(state: &Arc<DaemonState>) {
    if ENGINE_ROW.swap(false, Ordering::AcqRel) {
        card_log::settle_alerts_everywhere(state, &[Alert::VoiceEngine]);
    }
}

/// A recording failed `MAX_ATTEMPTS` times and is left alone until Joe retries it.
pub(super) fn recording_failed(r: &Received) {
    let Some(w) = WIRING.get() else { return };
    note_failed(r);
    let (state, requeue) = (w.state.clone(), w.requeue.clone());
    tokio::spawn(async move { raise_failed(&state, &requeue).await });
}

pub(super) fn note_failed(r: &Received) {
    let why = last_error(r);
    let mut list = failed();
    list.retain(|(x, _)| x.recording_id != r.recording_id);
    list.push((r.clone(), why));
}

/// Writes (or refreshes) the row and puts the Retry card up once.
pub(super) async fn raise_failed(state: &Arc<DaemonState>, requeue: &UnboundedSender<Received>) {
    let (count, last) = {
        let list = failed();
        match list.last() {
            Some((_, why)) => (list.len(), why.clone()),
            None => return,
        }
    };
    let Some(main) = crate::daemon::voice_inbox::main_chat(state) else {
        log::warn!("voice transcribe: {count} recording(s) failed and no No project chat is open to show it");
        return;
    };
    let many = count != 1;
    let text = format!(
        "{count} voice recording{} could not be transcribed after {} tries and {} left alone. Last error: {}",
        if many { "s" } else { "" },
        super::job::MAX_ATTEMPTS,
        if many { "are" } else { "is" },
        plain(&last)
    );
    // A new failure changes the count, so the open row is replaced rather than kept.
    card_log::settle_alerts(state, &main, None, &[Alert::VoiceTranscribe]);
    card_log::raise_alert(state, &main, None, Alert::VoiceTranscribe, AlertText { verdict: "Voice notes failed to transcribe".into(), text: text.clone(), points: Vec::new() });
    if CARD_UP.swap(true, Ordering::AcqRel) {
        return;
    }
    let card = RaisedCard {
        kind: FAILED_CARD_KIND,
        display_session_id: main,
        sub_id: None,
        header: "Voice notes failed".into(),
        question: text,
        options: vec![
            CardOption::new(RETRY, "Try the failed recordings again"),
            CardOption::new(LEAVE, "Keep the audio and do nothing more with them"),
        ],
        domain: None,
    };
    match raise_tiny_card(state, card, json!({})).await {
        Ok(handle) => {
            let requeue = requeue.clone();
            handle.on_answer(move |answer| async move { answered(answer, &requeue) });
        }
        Err(e) => {
            CARD_UP.store(false, Ordering::Release);
            log::warn!("voice transcribe: the failed-recordings card could not be shown: {e}");
        }
    }
}

/// Retry puts every failed recording back as pending (attempts reset) on the worker's queue; Leave
/// marks them acknowledged so a restart does not raise them again. A withdrawn card changes
/// nothing: the recordings stay in the list and the next failure or start raises it again.
pub(super) fn answered(answer: CardAnswer, requeue: &UnboundedSender<Received>) {
    CARD_UP.store(false, Ordering::Release);
    let retry = match answer {
        CardAnswer::Picked(l) => l == RETRY,
        CardAnswer::Skipped => false,
        CardAnswer::Withdrawn => return,
    };
    let taken = std::mem::take(&mut *failed());
    let mut kept = Vec::new();
    for (r, why) in taken {
        let patch = if retry {
            json!({"transcription": "pending", "attempts": 0, "error": null, "blocked": null})
        } else {
            json!({"failed_ack": true})
        };
        // A receipt that could not be written is still failed on disk, so it stays in the list for the next card.
        if let Err(e) = update_receipt(&r.audio, &patch) {
            log::warn!("voice transcribe: could not update a receipt after the failed-recordings card: {e}");
            kept.push((r, why));
            continue;
        }
        if retry {
            let _ = requeue.send(r);
        }
    }
    if !kept.is_empty() {
        failed().extend(kept);
    }
}
