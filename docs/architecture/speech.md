# Spoken asks

The app reads Joe's asks aloud, one line at a time, in the attention queue's own order (plan.md slice S1b, `docs/design/jarvis-dashboard/plan.md`). Nothing is read until he picks a voice in Settings, Spoken asks.

## Where it lives

- `src-tauri/src/voice/speak/` runs in the GUI process, because that is where audio plays. The queue comes from the daemon's `attention_queue` (`docs/architecture/attention-queue.md`).
  - `plan.rs` is pure: what to say next, from the queue, what was already heard and the gates. No clock, no audio.
  - `engine.rs` renders a line to a wav and plays it, stoppable.
  - `runner.rs` polls every 10 s, calls `plan::decide`, then `engine`, and emits the `speech-notice` event.
  - `catalog.rs` is the list of voices the picker shows, with pros and cons.
  - `mod.rs` holds the quiet time (in memory).
- `src-tauri/src/ipc/speech.rs`: `speech_voices`, `speech_preview`, `speech_stop`, `speech_quiet`, `speech_status`. Desktop only: no `TRANSPORT_TABLE` row, so a phone cannot call them.
- `Settings.speech.voice` (`types/speech.rs`): `None` never chosen, `"off"` chosen silence, else a catalog id (`pocket:bill_boerst`).
- Page side: `src/shared/speech.ts` (the fixed Pause Stop key, the stop square, the toast words; `speech-stop.css`), `src/views/settings/subviews/speech/` (the picker: voices only, no Quiet or Stop controls, Joe 2026-12-23).
- `tts-sidecar/`: `render.py`, `requirements.txt`, `setup.ps1` for the Pocket voices.

## Rules

- **The voice never sorts.** The daemon's order is plan.md section 3. The voice reads the first item it has not read, ends with "and N more", and counts all of them as heard.
- **Heard is per item and `at_ms`.** An item is read again only when it changed, never because time passed. An item that left the queue is forgotten, so a re-ask is read.
- **The first poll after the app starts is the backlog Joe already knows about.** It is marked heard without a word.
- **A new item never interrupts a line being read.** The loop awaits the line before it polls again.
- **No voice chosen is a toast, never a silent fallback and never another voice.** One toast per app run per kind (`no_voice`, `not_ready`, `failed`); clicking it opens the picker. The item is marked heard so the toast does not repeat.
- **Gates hold a line back without marking it heard**: a debug build (it shares the PC with the installed app; `CC_SPEAK_IN_DEBUG=1` overrides), quiet time, a meeting (`AppState.meeting_active` and the "pause notifications in meetings" setting). It is read when the gate opens.
- **Quiet 30 minutes** also cuts the line being read. In memory only. It has no Settings row: the `speech_quiet` command waits for the modes popup (S2) to call it.
- **Stop** cuts the line and ends any render still running (a generation counter: the render's wait loop sees the new number within 250 ms and kills the helper; `play_blocking` takes the number read before the render and drops the line under the same lock that publishes its flag, so a stop between render and playback is never lost). A stopped render comes back as `engine::Stopped`, never as a failure toast.
- **A failed line is not retried** (it stays marked heard, so a broken helper is not started every 10 s). The "failed" toast is armed again after the next line that plays.
- **An empty queue is believed on its second poll in a row**, so a daemon that answers empty while it loads does not make everything read again.
- **The Stop key is fixed to Pause** (a key that types nothing, so it works inside a text box; no key picker). While a line is read the runner and the Settings preview emit `speech-speaking` and the page shows a small stop square bottom centre (toasts sit bottom right, the rail covers bottom left); it goes away when the line ends.

## Gentle on the PC

- One render at a time (`RENDER_LOCK`), across spoken lines and previews.
- Pocket runs as `tts-sidecar/render.py`, one process per line: below-normal priority (Windows `BELOW_NORMAL_PRIORITY_CLASS`, Unix `nice -n 10`), one torch thread, one OMP/MKL thread, no console window, a 180 s limit that kills the process. The model's RAM goes back the moment the line is done. The text goes over stdin, never argv.
- CPU torch only (`setup.ps1` installs from the CPU wheel index), so no GPU is touched.
- Measured on Joe's PC on 2026-12-22 (CPU only): Pocket 3.7 to 4.1 s per line of about 8 s, peak about 990 MB RAM, model 219 MB; Piper 0.2 to 0.3 s, 250 to 310 MB.
- Nothing runs while no voice is chosen or while "No spoken asks" is chosen.

## Setup

`tts-sidecar/setup.ps1` makes `tts-sidecar/.venv` (CPU torch, `pocket-tts==4.0.1`, `tokenizers<1`, `scipy`) and writes `<app data>/voice/tts-sidecar-path.txt` so an installed app finds the folder (same order as the STT sidecar: `CC_TTS_SIDECAR_DIR`, that file, then up from the exe and the working folder). A voice is "ready" when the folder and its venv exist; the picker checks files only and never starts Python. Pocket's weights are fetched on the first render (the main Kyutai repo is gated; the library falls back to `kyutai/pocket-tts-without-voice-cloning`).

## Limits (UNVERIFIED unless stated)

- UNVERIFIED: a live Pocket render through `render.py` on Joe's PC (time to load the model each line, that the string names in the catalog resolve in `get_state_for_audio_prompt`). The numbers above are from the earlier listening round, not from this code path.
- UNVERIFIED: real audio out of the speakers, and anything on a Mac. Playback uses rodio on the shared output handle (`AudioStreamCtrl`).
- The Pause key and the stop square work while the app window is focused. A global OS shortcut needs a plugin the app does not have; not added.
- Hosted sample clips (Joe, 2026-12-23: yes, host clips of many voices on his site so people hear them without installing a model) are not built; todo pc-2026.
- The voice reads every project and every kind (plan.md: until S5 the levels are hardcoded). Modes (S2: Sleep, Away, Hands-off) own "voice only if Hands-off"; gaming mode is not read here.
- Heard state is in memory: a restart marks the backlog heard instead of reading it.
- Kokoro is not offered (Joe rejected the female voices; a male Kokoro voice was not part of the listening round).
