//! The loop that speaks: every few seconds it reads the daemon's attention queue, asks `plan` what
//! to say, renders and plays it, and tells the page when it cannot (no voice chosen, engine not set
//! up, a render that failed). It never falls back to another voice or stays silent without a word.

use super::catalog::resolve;
use super::plan::{decide, Action, Gates, Heard, Notice, QueueItem};
use super::{engine, quiet_until_ms};
use crate::state::AppState;
use serde_json::json;
use std::collections::HashSet;
use std::sync::atomic::Ordering;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

const POLL: Duration = Duration::from_secs(10);

/// Event the page turns into a toast (`src/shared/notification-listeners.ts`).
pub const NOTICE_EVENT: &str = "speech-notice";

/// Event the page uses to show or hide the stop square (`src/shared/speech.ts`).
pub const SPEAKING_EVENT: &str = "speech-speaking";

/// A debug build shares the PC with the installed app, which already speaks; `CC_SPEAK_IN_DEBUG=1`
/// lets a developer test it anyway.
fn debug_gate() -> bool {
    cfg!(debug_assertions) && std::env::var("CC_SPEAK_IN_DEBUG").map_or(true, |v| v != "1")
}

pub fn spawn(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let heard_path = heard_path();
        // A saved file means what Joe already heard is known across the restart, so an ask that
        // arrived while the app was closed is read. With no file (first run, or one that cannot be
        // read) the first poll is the backlog he already knows about.
        let saved = heard_path.as_deref().and_then(Heard::load);
        let mut seeded = saved.is_some();
        let mut heard = saved.unwrap_or_default();
        let mut told: HashSet<&'static str> = HashSet::new();
        let mut empty_polls = 0u32;
        loop {
            tokio::time::sleep(POLL).await;
            let Some(queue) = read_queue(&app).await else { continue };
            let before = heard.clone();
            let first = !seeded;
            // An empty list is believed only on its second poll in a row: the daemon can answer
            // empty for a moment while it loads, and forgetting everything then would read it all again.
            empty_polls = if queue.is_empty() { empty_polls + 1 } else { 0 };
            if !queue.is_empty() || empty_polls >= 2 {
                heard.retain_in(&queue);
            }
            if !seeded {
                heard.mark(&queue);
                seeded = true;
            } else {
                tick(&app, &queue, &mut heard, &mut told).await;
            }
            // The first poll is saved even when it marked nothing, so a restart finds a file and reads what arrives while closed.
            if first || heard != before {
                if let Some(p) = &heard_path {
                    if let Err(e) = heard.save(p) {
                        log::warn!("spoken ask: could not save what was heard: {e}");
                    }
                }
            }
        }
    });
}

fn heard_path() -> Option<std::path::PathBuf> {
    Some(crate::settings::paths::data_dir().ok()?.join("voice").join("speech-heard.json"))
}

async fn read_queue(app: &AppHandle) -> Option<Vec<QueueItem>> {
    let state = app.state::<AppState>();
    let client = state.client().await?;
    let value = client.call("attention_queue", json!({})).await.ok()?;
    parse_queue(&value)
}

pub(crate) fn parse_queue(value: &serde_json::Value) -> Option<Vec<QueueItem>> {
    serde_json::from_value(value.get("items")?.clone()).ok()
}

async fn tick(app: &AppHandle, queue: &[QueueItem], heard: &mut Heard, told: &mut HashSet<&'static str>) {
    let (voice, meeting_pause, names) = {
        let state = app.state::<AppState>();
        let s = state.settings.lock().unwrap();
        let names: Vec<(String, String)> = s.projects.iter().map(|p| (p.id.clone(), p.name.clone())).collect();
        (s.speech.voice.clone(), s.pause_notifications_in_meeting(), names)
    };
    let meeting = meeting_pause && app.state::<AppState>().meeting_active.load(Ordering::Relaxed);
    let gates = Gates { debug_build: debug_gate(), quiet: quiet_until_ms().is_some(), meeting };
    let name_of = |id: &str| names.iter().find(|(i, _)| i == id).map(|(_, n)| n.clone()).unwrap_or_default();
    let plan = decide(voice.as_deref(), gates, queue, heard, name_of);
    heard.mark(&plan.mark);
    match plan.action {
        Action::Nothing => {}
        Action::Notice(Notice::NoVoice) => notify(app, told, "no_voice", ""),
        Action::Speak { voice, text } => speak(app, told, &voice, &text).await,
    }
}

/// Tells the page a line starts or stops being read, so it shows the stop square only meanwhile.
pub fn announce_speaking(app: &AppHandle, on: bool) {
    let _ = app.emit(SPEAKING_EVENT, json!({"on": on}));
}

fn notify(app: &AppHandle, told: &mut HashSet<&'static str>, kind: &'static str, detail: &str) {
    // Once per app run per kind: a toast on every poll would be noise, and a failure that keeps
    // happening is in the log.
    if told.insert(kind) {
        let _ = app.emit(NOTICE_EVENT, json!({"kind": kind, "detail": detail}));
    }
}

async fn speak(app: &AppHandle, told: &mut HashSet<&'static str>, voice: &str, text: &str) {
    let Ok(app_data) = crate::settings::paths::data_dir() else { return };
    let Some(resolved) = resolve(voice) else {
        notify(app, told, "not_ready", "That voice is not in the list any more");
        return;
    };
    if !engine::ready(&app_data, resolved.engine) {
        notify(app, told, "not_ready", &resolved.name);
        return;
    }
    let generation = engine::generation();
    let wav = match engine::render(&app_data, voice, text).await {
        Ok(p) => p,
        Err(e) if engine::was_stopped(&e) => return,
        Err(e) => {
            log::warn!("spoken ask: render failed: {e:#}");
            notify(app, told, "failed", &e.to_string());
            return;
        }
    };
    // A stop (or quiet) pressed while it rendered drops the line instead of playing it late.
    if engine::generation() != generation {
        let _ = std::fs::remove_file(&wav);
        return;
    }
    let handle = app.state::<AppState>().audio_stream.handle_arc();
    announce_speaking(app, true);
    let played = {
        let wav = wav.clone();
        tauri::async_runtime::spawn_blocking(move || engine::play_blocking(&handle, &wav, generation)).await
    };
    announce_speaking(app, false);
    let _ = std::fs::remove_file(&wav);
    match played {
        Ok(Ok(())) => {
            // A later failure is news again once a line has gone through.
            told.remove("failed");
        }
        Ok(Err(e)) => {
            log::warn!("spoken ask: playback failed: {e:#}");
            notify(app, told, "failed", &e.to_string());
        }
        Err(e) => log::warn!("spoken ask: playback task: {e}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_queue_is_read_from_the_daemons_items_in_their_order() {
        let v = json!({"items": [
            {"id": "a/q", "chat_id": "a", "project_id": "p1", "topic": "q", "kind": "question", "at_ms": 5, "age_ms": 1, "title": "Ship?", "text": "x", "rank": 1},
            {"id": "b/d", "project_id": "p2", "kind": "draft", "at_ms": 2, "title": "Draft"}
        ], "no_order_set": true, "generated_ms": 9, "gaps": []});
        let items = parse_queue(&v).unwrap();
        assert_eq!(items.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(), ["a/q", "b/d"]);
        assert_eq!(items[0].title, "Ship?");
    }

    #[test]
    fn a_reply_without_items_is_no_queue_not_an_empty_one() {
        assert_eq!(parse_queue(&json!({"error": "x"})), None);
    }
}
