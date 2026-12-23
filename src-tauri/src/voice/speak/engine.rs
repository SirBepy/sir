//! Turns a line into a wav file and plays it, gently: one render at a time, the render at low
//! priority with one thread, and no model left in memory afterwards (global lesson
//! `local-gpu-runs-gentle-limits`).
//!
//! Pocket runs as `tts-sidecar/render.py` in its own venv, one short process per line. The model
//! needs about 1 GB of RAM while it renders (measured 2026-12-22), so a resident worker would hold
//! that all day for a line every few minutes; a process per line gives it back at once, at the
//! price of loading the model each time (UNVERIFIED how long that takes on Joe's PC: docs/architecture/speech.md).

use super::catalog::{resolve, Engine, ResolvedVoice};
use anyhow::{bail, Context, Result};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// A line that takes longer than this to render is given up on (the process is killed with it).
const RENDER_LIMIT: Duration = Duration::from_secs(180);

/// One render at a time, across spoken lines and previews, so two lines never load the model together.
static RENDER_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Counts stops; a render that started under an older number drops its result.
static STOP_GENERATION: AtomicU64 = AtomicU64::new(0);

/// The playback in progress, so `stop` can cut it mid-word.
static CURRENT_PLAYBACK: Mutex<Option<Arc<AtomicBool>>> = Mutex::new(None);

pub fn generation() -> u64 {
    STOP_GENERATION.load(Ordering::SeqCst)
}

/// Silences the line being read now and any line still rendering.
pub fn stop() {
    STOP_GENERATION.fetch_add(1, Ordering::SeqCst);
    if let Some(flag) = CURRENT_PLAYBACK.lock().unwrap().as_ref() {
        flag.store(true, Ordering::SeqCst);
    }
}

pub fn speaking() -> bool {
    CURRENT_PLAYBACK.lock().unwrap().is_some()
}

/// Where `tts-sidecar/` is: `CC_TTS_SIDECAR_DIR`, a path recorded in `<app data>/voice/tts-sidecar-path.txt`
/// (so an installed app can point at the repo without bundling the venv), then up from the exe and the
/// working folder. The same order the STT sidecar uses.
pub fn sidecar_dir(app_data: &Path) -> Option<PathBuf> {
    let has = |d: &Path| d.join("render.py").exists();
    if let Ok(p) = std::env::var("CC_TTS_SIDECAR_DIR") {
        let d = PathBuf::from(p.trim());
        if has(&d) {
            return Some(d);
        }
    }
    if let Ok(text) = std::fs::read_to_string(app_data.join("voice").join("tts-sidecar-path.txt")) {
        let d = PathBuf::from(text.trim());
        if has(&d) {
            return Some(d);
        }
    }
    let walk = |start: PathBuf| -> Option<PathBuf> {
        start.ancestors().map(|a| a.join("tts-sidecar")).find(|d| has(d))
    };
    if let Some(d) = std::env::current_exe().ok().and_then(|e| e.parent().map(|p| p.to_path_buf())).and_then(walk) {
        return Some(d);
    }
    std::env::current_dir().ok().and_then(walk)
}

fn venv_python(dir: &Path) -> PathBuf {
    dir.join(".venv").join(if cfg!(windows) { "Scripts/python.exe" } else { "bin/python" })
}

/// Pocket can run: the helper folder and its venv are there. A file check only, so the Settings
/// page can ask as often as it likes without starting Python.
pub fn pocket_ready(app_data: &Path) -> bool {
    sidecar_dir(app_data).is_some_and(|d| venv_python(&d).exists())
}

pub fn piper_ready() -> bool {
    let s = crate::notifications::piper::status();
    s.installed && s.voices.iter().any(|v| v.installed)
}

async fn render_pocket(app_data: &Path, key: &str, text: &str) -> Result<PathBuf> {
    let dir = sidecar_dir(app_data).context("tts-sidecar folder not found")?;
    let python = venv_python(&dir);
    if !python.exists() {
        bail!("Pocket is not set up: run tts-sidecar/setup.ps1");
    }
    let out = std::env::temp_dir().join(format!("cc-speak-{}.wav", rand::random::<u64>()));
    let mut cmd = low_priority_command(&python);
    cmd.arg(dir.join("render.py"))
        .args(["--voice", key, "--out"])
        .arg(&out)
        .current_dir(&dir)
        .env("OMP_NUM_THREADS", "1")
        .env("MKL_NUM_THREADS", "1")
        .env("TOKENIZERS_PARALLELISM", "false")
        .env("PYTHONUTF8", "1")
        .env("HF_HUB_DISABLE_TELEMETRY", "1")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    let mut child = cmd.spawn().context("start the Pocket helper")?;
    {
        use tokio::io::AsyncWriteExt;
        let mut stdin = child.stdin.take().context("helper stdin")?;
        stdin.write_all(text.as_bytes()).await?;
        stdin.shutdown().await?;
    }
    let result = tokio::time::timeout(RENDER_LIMIT, child.wait_with_output()).await;
    let output = match result {
        Ok(o) => o?,
        Err(_) => {
            let _ = std::fs::remove_file(&out);
            bail!("Pocket took longer than {} s", RENDER_LIMIT.as_secs());
        }
    };
    if !output.status.success() {
        let _ = std::fs::remove_file(&out);
        let tail: String = String::from_utf8_lossy(&output.stderr).lines().rev().take(3).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" | ");
        bail!("Pocket helper exited {}: {tail}", output.status);
    }
    Ok(out)
}

/// The helper at below-normal priority so a render never competes with what Joe is doing.
fn low_priority_command(program: &Path) -> tokio::process::Command {
    #[cfg(windows)]
    {
        let mut cmd = tokio::process::Command::new(program);
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
        cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
        cmd
    }
    #[cfg(not(windows))]
    {
        let mut cmd = tokio::process::Command::new("nice");
        cmd.args(["-n", "10"]).arg(program);
        cmd
    }
}

/// Renders `text` in the stored voice `id` to a wav file the caller deletes after playing.
pub async fn render(app_data: &Path, id: &str, text: &str) -> Result<PathBuf> {
    let ResolvedVoice { engine, key, .. } = resolve(id).with_context(|| format!("unknown voice {id}"))?;
    let _one_at_a_time = RENDER_LOCK.lock().await;
    match engine {
        Engine::Pocket => render_pocket(app_data, &key, text).await,
        Engine::Piper => {
            let status = crate::notifications::piper::status();
            let installed = status.voices.iter().find(|v| v.installed).context("no Piper voice is installed")?;
            crate::notifications::piper::synthesize(text, &installed.id).await
        }
    }
}

/// Plays a wav to the end or until `stop`. Blocking: call it from `spawn_blocking`.
pub fn play_blocking(handle: &tauri_kit_audio::SharedHandle, wav: &Path) -> Result<()> {
    use rodio::Sink;
    let flag = Arc::new(AtomicBool::new(false));
    *CURRENT_PLAYBACK.lock().unwrap() = Some(Arc::clone(&flag));
    let result = (|| -> Result<()> {
        let h = handle.lock().unwrap().clone().context("no audio output device")?;
        let sink = Sink::try_new(&h).context("open the audio output")?;
        sink.append(tauri_kit_audio::load_source(wav).context("decode the wav")?);
        while !sink.empty() {
            if flag.load(Ordering::SeqCst) {
                sink.stop();
                break;
            }
            std::thread::sleep(Duration::from_millis(40));
        }
        Ok(())
    })();
    *CURRENT_PLAYBACK.lock().unwrap() = None;
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stop_moves_the_generation_and_cuts_a_playing_line() {
        let before = generation();
        let flag = Arc::new(AtomicBool::new(false));
        *CURRENT_PLAYBACK.lock().unwrap() = Some(Arc::clone(&flag));
        assert!(speaking());
        stop();
        assert!(flag.load(Ordering::SeqCst), "the playing line is told to stop");
        assert!(generation() > before, "a render still running sees the new number and drops its file");
        *CURRENT_PLAYBACK.lock().unwrap() = None;
        assert!(!speaking());
    }

    #[test]
    fn the_sidecar_is_found_through_the_recorded_path_file() {
        let app = tempfile::tempdir().unwrap();
        let repo = tempfile::tempdir().unwrap();
        std::fs::write(repo.path().join("render.py"), "").unwrap();
        std::fs::create_dir_all(app.path().join("voice")).unwrap();
        std::fs::write(app.path().join("voice").join("tts-sidecar-path.txt"), format!("{}\n", repo.path().display())).unwrap();
        assert_eq!(sidecar_dir(app.path()), Some(repo.path().to_path_buf()));
    }

    #[test]
    fn pocket_is_ready_only_with_its_venv() {
        let app = tempfile::tempdir().unwrap();
        let repo = tempfile::tempdir().unwrap();
        std::fs::write(repo.path().join("render.py"), "").unwrap();
        std::fs::create_dir_all(app.path().join("voice")).unwrap();
        std::fs::write(app.path().join("voice").join("tts-sidecar-path.txt"), repo.path().display().to_string()).unwrap();
        assert!(!pocket_ready(app.path()));
        let py = venv_python(repo.path());
        std::fs::create_dir_all(py.parent().unwrap()).unwrap();
        std::fs::write(&py, "").unwrap();
        assert!(pocket_ready(app.path()));
    }

    #[test]
    fn the_helper_runs_below_normal_priority() {
        let cmd = low_priority_command(Path::new("python"));
        #[cfg(windows)]
        {
            let _ = cmd;
        }
        #[cfg(not(windows))]
        assert_eq!(cmd.as_std().get_program(), "nice");
    }
}
