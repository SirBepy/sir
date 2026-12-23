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

/// Pocket's two packages sit in the venv's site-packages (Windows `Lib`, Unix `lib/pythonX.Y`).
fn venv_has_pocket_install(venv: &Path) -> bool {
    let has = |site: &Path| site.join("torch").is_dir() && site.join("pocket_tts").is_dir();
    if cfg!(windows) {
        return has(&venv.join("Lib").join("site-packages"));
    }
    std::fs::read_dir(venv.join("lib")).map(|d| d.flatten().any(|e| has(&e.path().join("site-packages")))).unwrap_or(false)
}

/// One engine of the helper can run: the folder, its venv and the marker `setup.ps1 -Engine <name>`
/// writes last are there. Files only, so the Settings page can ask as often as it likes without
/// starting Python. Kokoro also needs its two model files.
fn sidecar_engine_ready(app_data: &Path, engine: Engine) -> bool {
    let Some(dir) = sidecar_dir(app_data) else { return false };
    let venv = dir.join(".venv");
    if !venv_python(&dir).exists() {
        return false;
    }
    // A venv made before engines had markers holds only Pocket's torch install and no marker at all, so
    // it still counts as Pocket, but only when torch and pocket_tts are really installed (a first setup
    // killed half way leaves a venv with neither); once any marker exists every engine needs its own.
    let any_marker = std::fs::read_dir(&venv)
        .map(|d| d.flatten().any(|e| e.file_name().to_string_lossy().starts_with("ready-")))
        .unwrap_or(false);
    let legacy_pocket = engine == Engine::Pocket && !any_marker && venv_has_pocket_install(&venv);
    if !legacy_pocket && !venv.join(format!("ready-{}.txt", engine.prefix())).exists() {
        return false;
    }
    engine != Engine::Kokoro
        || ["kokoro-v1.0.int8.onnx", "voices-v1.0.bin"].iter().all(|f| dir.join("models").join(f).exists())
}

pub fn pocket_ready(app_data: &Path) -> bool {
    sidecar_engine_ready(app_data, Engine::Pocket)
}

pub fn kokoro_ready(app_data: &Path) -> bool {
    sidecar_engine_ready(app_data, Engine::Kokoro)
}

pub fn piper_ready() -> bool {
    let s = crate::notifications::piper::status();
    s.installed && s.voices.iter().any(|v| v.installed)
}

/// Whether the engine behind a voice can render now.
pub fn ready(app_data: &Path, engine: Engine) -> bool {
    match engine {
        Engine::Pocket => pocket_ready(app_data),
        Engine::Kokoro => kokoro_ready(app_data),
        Engine::Piper => piper_ready(),
    }
}

async fn render_sidecar(app_data: &Path, engine: Engine, key: &str, text: &str) -> Result<PathBuf> {
    let label = engine.prefix();
    let dir = sidecar_dir(app_data).context("tts-sidecar folder not found")?;
    let python = venv_python(&dir);
    if !sidecar_engine_ready(app_data, engine) {
        bail!("{label} is not set up: run tts-sidecar/setup.ps1 -Engine {label}");
    }
    let out = std::env::temp_dir().join(format!("cc-speak-{}.wav", rand::random::<u64>()));
    let mut cmd = low_priority_command(&python);
    cmd.arg(dir.join("render.py"))
        .args(["--engine", label, "--voice", key, "--out"])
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
    let started_under = generation();
    let mut child = cmd.spawn().with_context(|| format!("start the {label} helper"))?;
    {
        use tokio::io::AsyncWriteExt;
        let mut stdin = child.stdin.take().context("helper stdin")?;
        stdin.write_all(text.as_bytes()).await?;
        stdin.shutdown().await?;
    }
    // Read stderr on its own task so a chatty helper never blocks on a full pipe while we wait.
    let stderr = child.stderr.take();
    let stderr_text = tokio::spawn(async move {
        use tokio::io::AsyncReadExt;
        let mut s = String::new();
        if let Some(mut e) = stderr {
            let _ = e.read_to_string(&mut s).await;
        }
        s
    });
    let deadline = tokio::time::Instant::now() + RENDER_LIMIT;
    let status = loop {
        tokio::select! {
            r = child.wait() => break r?,
            _ = tokio::time::sleep(Duration::from_millis(250)) => {
                // A stop or quiet ends the render now, so the next line is not queued behind a
                // render nobody will hear.
                if generation() != started_under {
                    let _ = child.kill().await;
                    let _ = std::fs::remove_file(&out);
                    return Err(Stopped.into());
                }
                if tokio::time::Instant::now() >= deadline {
                    let _ = child.kill().await;
                    let _ = std::fs::remove_file(&out);
                    bail!("{label} took longer than {} s", RENDER_LIMIT.as_secs());
                }
            }
        }
    };
    if !status.success() {
        let _ = std::fs::remove_file(&out);
        let text = stderr_text.await.unwrap_or_default();
        let tail: String = text.lines().rev().take(3).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" | ");
        bail!("{label} helper exited {status}: {tail}");
    }
    Ok(out)
}

/// A render that was ended on purpose by a stop; callers drop it without a word.
#[derive(Debug)]
pub struct Stopped;

impl std::fmt::Display for Stopped {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("stopped")
    }
}

impl std::error::Error for Stopped {}

pub fn was_stopped(e: &anyhow::Error) -> bool {
    e.downcast_ref::<Stopped>().is_some()
}

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
/// Process creation flags for the helper: no console window, below-normal priority.
#[cfg(windows)]
const HELPER_FLAGS: u32 = CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS;

/// The helper at below-normal priority so a render never competes with what Joe is doing.
fn low_priority_command(program: &Path) -> tokio::process::Command {
    #[cfg(windows)]
    {
        let mut cmd = tokio::process::Command::new(program);
        cmd.creation_flags(HELPER_FLAGS);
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
        Engine::Pocket | Engine::Kokoro => render_sidecar(app_data, engine, &key, text).await,
        Engine::Piper => {
            let status = crate::notifications::piper::status();
            let installed = status.voices.iter().find(|v| v.installed).context("no Piper voice is installed")?;
            crate::notifications::piper::synthesize(text, &installed.id).await
        }
    }
}

/// Plays a wav to the end or until `stop`. Blocking: call it from `spawn_blocking`.
/// `expected_generation` is the number read before the render started: a stop that landed since
/// then means this line is dropped instead of played late.
pub fn play_blocking(handle: &tauri_kit_audio::SharedHandle, wav: &Path, expected_generation: u64) -> Result<()> {
    use rodio::Sink;
    let flag = Arc::new(AtomicBool::new(false));
    {
        // The check and the publish share one lock, so a stop cannot land between them unseen.
        let mut slot = CURRENT_PLAYBACK.lock().unwrap();
        if generation() != expected_generation {
            return Ok(());
        }
        *slot = Some(Arc::clone(&flag));
    }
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
    // Clear only our own flag: another line may have taken the slot while this one finished.
    let mut slot = CURRENT_PLAYBACK.lock().unwrap();
    if slot.as_ref().is_some_and(|f| Arc::ptr_eq(f, &flag)) {
        *slot = None;
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The playback slot and the stop counter are process-wide, so the tests that touch them take turns.
    static STATE_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn stop_moves_the_generation_and_cuts_a_playing_line() {
        let _serial = STATE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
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
    fn an_engine_is_ready_only_with_its_venv_and_its_own_marker() {
        let app = tempfile::tempdir().unwrap();
        let repo = tempfile::tempdir().unwrap();
        std::fs::write(repo.path().join("render.py"), "").unwrap();
        std::fs::create_dir_all(app.path().join("voice")).unwrap();
        std::fs::write(app.path().join("voice").join("tts-sidecar-path.txt"), repo.path().display().to_string()).unwrap();
        assert!(!pocket_ready(app.path()));
        let py = venv_python(repo.path());
        std::fs::create_dir_all(py.parent().unwrap()).unwrap();
        std::fs::write(&py, "").unwrap();
        let venv = repo.path().join(".venv");
        assert!(!pocket_ready(app.path()), "a venv killed before torch and pocket_tts landed is not ready");
        let site = if cfg!(windows) { venv.join("Lib").join("site-packages") } else { venv.join("lib").join("python3.12").join("site-packages") };
        std::fs::create_dir_all(site.join("torch")).unwrap();
        std::fs::create_dir_all(site.join("pocket_tts")).unwrap();
        assert!(pocket_ready(app.path()), "a venv from before the markers is Pocket's, as it always was");
        assert!(!kokoro_ready(app.path()), "an old venv never counts as Kokoro");
        std::fs::write(venv.join("ready-kokoro.txt"), "ok").unwrap();
        assert!(!pocket_ready(app.path()), "once a marker exists, Pocket needs its own: a Kokoro-only venv has no torch");
        std::fs::write(venv.join("ready-pocket.txt"), "ok").unwrap();
        assert!(pocket_ready(app.path()));
    }

    #[test]
    fn kokoro_also_needs_its_two_model_files() {
        let app = tempfile::tempdir().unwrap();
        let repo = tempfile::tempdir().unwrap();
        std::fs::write(repo.path().join("render.py"), "").unwrap();
        std::fs::create_dir_all(app.path().join("voice")).unwrap();
        std::fs::write(app.path().join("voice").join("tts-sidecar-path.txt"), repo.path().display().to_string()).unwrap();
        let py = venv_python(repo.path());
        std::fs::create_dir_all(py.parent().unwrap()).unwrap();
        std::fs::write(&py, "").unwrap();
        std::fs::write(repo.path().join(".venv").join("ready-kokoro.txt"), "ok").unwrap();
        assert!(!kokoro_ready(app.path()));
        let models = repo.path().join("models");
        std::fs::create_dir_all(&models).unwrap();
        std::fs::write(models.join("kokoro-v1.0.int8.onnx"), "").unwrap();
        assert!(!kokoro_ready(app.path()));
        std::fs::write(models.join("voices-v1.0.bin"), "").unwrap();
        assert!(kokoro_ready(app.path()));
        assert!(!pocket_ready(app.path()));
    }

    #[test]
    fn the_helper_runs_below_normal_priority() {
        #[cfg(windows)]
        {
            assert_ne!(HELPER_FLAGS & BELOW_NORMAL_PRIORITY_CLASS, 0, "the helper starts below normal priority");
            assert_ne!(HELPER_FLAGS & CREATE_NO_WINDOW, 0, "the helper opens no console window");
        }
        #[cfg(not(windows))]
        {
            let cmd = low_priority_command(Path::new("python"));
            assert_eq!(cmd.as_std().get_program(), "nice");
        }
    }

    #[test]
    fn a_stop_that_landed_before_playback_drops_the_line() {
        let _serial = STATE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let handle: tauri_kit_audio::SharedHandle = Default::default();
        let old = generation();
        stop();
        // No audio device is needed: the generation check returns before the output is opened.
        assert!(play_blocking(&handle, Path::new("missing.wav"), old).is_ok());
        assert!(!speaking(), "a dropped line never publishes a playback flag");
    }

    #[test]
    fn a_line_that_fails_to_open_the_output_leaves_no_flag_behind() {
        let _serial = STATE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let handle: tauri_kit_audio::SharedHandle = Default::default();
        // The shared handle holds no device, so this line fails after publishing its flag.
        assert!(play_blocking(&handle, Path::new("missing.wav"), generation()).is_err());
        assert!(!speaking(), "the failed line cleared its own flag");
    }
}
