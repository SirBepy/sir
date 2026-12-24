//! Silent failures made visible (pc-2003 step 7): a missing engine and recordings that failed for good.

use super::*;
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::daemon::state::DaemonState;
use crate::daemon::subchats::card_log::{self, Alert};
use crate::daemon::subchats::cards::CardAnswer;
use crate::daemon::subchats::TempDataDir;
use crate::daemon::voice_transcribe::problems as p;
use crate::types::Settings;

/// A daemon with one open No project main chat, `main-1`.
fn world(data: &TempDataDir) -> Arc<DaemonState> {
    let mut s = Settings::default();
    crate::settings::no_project::ensure(&mut s, data.path());
    let project = s.projects.remove(0);
    let id = project.id.clone();
    let st = DaemonState::new(new_session_map(), SettingsCache::new(Settings { projects: vec![project], ..Settings::default() }));
    st.registry.upsert_interactive("main-1", Path::new("."), &id, "2026-12-24T09:00:00Z");
    crate::sessions::chat_config::set_subchats_on("main-1", true);
    st
}

fn open_rows(alert: Alert) -> Vec<card_log::CardEntry> {
    card_log::read("main-1").into_iter().filter(|e| e.alert.as_deref() == Some(alert.slug()) && !e.retracted).collect()
}

#[tokio::test]
async fn a_missing_engine_leaves_one_quiet_feed_row_until_it_works_again() {
    let data = TempDataDir::new();
    let st = world(&data);
    p::engine_missing_in(&st, "no speech folder found");
    p::engine_missing_in(&st, "no speech folder found");
    let rows = open_rows(Alert::VoiceEngine);
    assert_eq!(rows.len(), 1, "a second blocked recording writes no second row: {rows:?}");
    assert!(rows[0].by_app && rows[0].text.contains("speech-to-text engine"), "{:?}", rows[0]);
    assert_eq!(Alert::VoiceEngine.feed_kind(), "app_problem");
    p::engine_back_in(&st);
    assert!(open_rows(Alert::VoiceEngine).is_empty(), "the row comes down when the engine answers");
}

#[tokio::test]
async fn a_recording_that_failed_three_times_gets_a_row_and_a_retry_card_that_requeues_it() {
    let data = TempDataDir::new();
    let st = world(&data);
    let f = fixture();
    let t = FakeTranscriber::new(vec![Err("gpu".into()), Err("gpu".into()), Err("gpu".into())]);
    let c = ctx(t, Some(f.vault.path().to_path_buf()));
    for _ in 0..2 {
        assert_eq!(process(&c, &f.received).await, Step::Retry);
    }
    assert_eq!(process(&c, &f.received).await, Step::Failed);
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    p::note_failed(&f.received);
    p::raise_failed(&st, &tx).await;
    let rows = open_rows(Alert::VoiceTranscribe);
    assert_eq!(rows.len(), 1);
    assert!(rows[0].text.contains("1 voice recording could not be transcribed after 3 tries") && rows[0].text.contains("gpu"), "{}", rows[0].text);
    let prompts = st.list_prompts().await;
    assert!(prompts.iter().any(|q| q["payload"]["card_kind"] == p::FAILED_CARD_KIND), "the Retry card is up: {prompts:?}");

    p::answered(CardAnswer::Picked(p::RETRY.into()), &tx);
    let receipt = receipt_of(&f.received.audio).unwrap();
    assert_eq!((receipt["transcription"].as_str(), receipt["attempts"].as_u64()), (Some("pending"), Some(0)), "{receipt}");
    assert_eq!(rx.try_recv().unwrap().recording_id, f.received.recording_id);
    assert!(p::failed().iter().all(|(r, _)| r.recording_id != f.received.recording_id));
}

#[tokio::test]
async fn leaving_failed_recordings_keeps_them_failed_and_acknowledged() {
    let data = TempDataDir::new();
    let _st = world(&data);
    let f = fixture();
    let t = FakeTranscriber::new(vec![Err("x".into()), Err("x".into()), Err("x".into())]);
    let c = ctx(t, Some(f.vault.path().to_path_buf()));
    while process(&c, &f.received).await != Step::Failed {}
    p::note_failed(&f.received);
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    p::answered(CardAnswer::Picked(p::LEAVE.into()), &tx);
    let receipt = receipt_of(&f.received.audio).unwrap();
    assert_eq!((receipt["transcription"].as_str(), receipt["failed_ack"].as_bool()), (Some("failed"), Some(true)), "{receipt}");
    assert!(rx.try_recv().is_err(), "nothing is queued again");
}
