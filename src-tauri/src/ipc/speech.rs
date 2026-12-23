//! Settings page commands for spoken asks (docs/architecture/speech.md). Desktop only: the voice
//! plays on this PC's speakers, so no phone transport row exists for these.

use crate::state::AppState;
use crate::voice::speak::catalog::{options, resolve, VoiceOption};
use crate::voice::speak::{engine, quiet_for, quiet_until_ms, resume, QUIET_MINUTES};
use serde::Serialize;
use tauri::{AppHandle, Manager};

/// What the picker draws.
#[derive(Serialize, Clone, Debug, ts_rs::TS)]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub struct SpeechVoices {
    pub options: Vec<VoiceOption>,
    /// The `tts-sidecar/` folder was found, so the Pocket voices only lack their one-time setup.
    pub sidecar_found: bool,
    /// What to run to set Pocket up, shown with a Copy button when Pocket is not ready.
    pub setup_command: String,
}

#[derive(Serialize, Clone, Debug, PartialEq, ts_rs::TS)]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub struct SpeechStatus {
    /// Epoch ms the quiet time ends at; `None` when not quiet.
    pub quiet_until_ms: Option<f64>,
    pub speaking: bool,
}

fn status() -> SpeechStatus {
    SpeechStatus { quiet_until_ms: quiet_until_ms().map(|m| m as f64), speaking: engine::speaking() }
}

#[tauri::command]
pub async fn speech_voices() -> Result<SpeechVoices, String> {
    let app_data = crate::settings::paths::data_dir().map_err(|e| e.to_string())?;
    let dir = engine::sidecar_dir(&app_data);
    let setup_command = match &dir {
        Some(d) => format!("powershell -ExecutionPolicy Bypass -File \"{}\"", d.join("setup.ps1").display()),
        None => "powershell -ExecutionPolicy Bypass -File tts-sidecar/setup.ps1".to_string(),
    };
    Ok(SpeechVoices {
        options: options(engine::pocket_ready(&app_data), engine::piper_ready()),
        sidecar_found: dir.is_some(),
        setup_command,
    })
}

/// Reads one sample line in the voice, so Joe can hear it before choosing.
#[tauri::command]
pub async fn speech_preview(app: AppHandle, voice_id: String) -> Result<(), String> {
    resolve(&voice_id).ok_or("unknown voice")?;
    let app_data = crate::settings::paths::data_dir().map_err(|e| e.to_string())?;
    engine::stop();
    let generation = engine::generation();
    let wav = engine::render(&app_data, &voice_id, "A chat asks: should this ship? And two more.")
        .await;
    let wav = match wav {
        Ok(p) => p,
        Err(e) if engine::was_stopped(&e) => return Ok(()),
        Err(e) => return Err(format!("{e:#}")),
    };
    if engine::generation() != generation {
        let _ = std::fs::remove_file(&wav);
        return Ok(());
    }
    let handle = app.state::<AppState>().audio_stream.handle_arc();
    crate::voice::speak::runner::announce_speaking(&app, true);
    let played = {
        let wav = wav.clone();
        tauri::async_runtime::spawn_blocking(move || engine::play_blocking(&handle, &wav, generation)).await
    };
    crate::voice::speak::runner::announce_speaking(&app, false);
    let _ = std::fs::remove_file(&wav);
    played.map_err(|e| e.to_string())?.map_err(|e| format!("{e:#}"))
}

/// The Stop key and the Stop button: cuts the line being read now.
#[tauri::command]
pub async fn speech_stop() -> SpeechStatus {
    engine::stop();
    status()
}

/// Quiet for 30 minutes (`on` true) or back to speaking (`on` false).
#[tauri::command]
pub async fn speech_quiet(on: bool) -> SpeechStatus {
    if on {
        quiet_for(QUIET_MINUTES);
    } else {
        resume();
    }
    status()
}

#[tauri::command]
pub async fn speech_status() -> SpeechStatus {
    status()
}
