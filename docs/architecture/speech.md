# Spoken asks

Read before editing `src-tauri/src/voice/speak/`, `src/shared/speech.ts`, `src/shared/speech-voices.ts`, `src/views/settings/subviews/speech/` or the Spoken asks voice list and sample clips.

The app reads Joe's asks aloud, one line at a time, in the attention queue's own order (plan.md slice S1b, `docs/design/jarvis-dashboard/plan.md`). Nothing is read until he picks a voice in Settings, Spoken asks.

## Where it lives

- `src-tauri/src/voice/speak/` runs in the GUI process, because that is where audio plays. The queue comes from the daemon's `attention_queue` (`docs/architecture/attention-queue.md`).
  - `plan.rs` is pure: what to say next, from the queue, what was already heard and the gates. No clock, no audio.
  - `engine.rs` renders a line to a wav and plays it, stoppable.
  - `runner.rs` polls every 10 s, calls `plan::decide`, then `engine`, and emits the `speech-notice` event.
  - `catalog.rs` resolves a stored voice id (`pocket:<key>`, `kokoro:<key>`, `piper:default`) to an engine and a key, and holds Joe's own verdicts (`VERDICTS`). It does not list voices: the picker's list is the hosted one (see "Hosted sample clips").
  - `mod.rs` holds the quiet time (in memory).
- `src-tauri/src/ipc/speech.rs`: `speech_voices`, `speech_preview`, `speech_stop`, `speech_quiet`, `speech_status`. Desktop only: no `TRANSPORT_TABLE` row, so a phone cannot call them.
- `Settings.speech.voice` (`types/speech.rs`): `None` never chosen, `"off"` chosen silence, else a catalog id (`pocket:bill_boerst`).
- Page side: `src/shared/speech.ts` (the fixed Pause Stop key, the stop square, the toast words; `speech-stop.css`), `src/shared/speech-voices.ts` (the hosted list: parse, filter, one-clip-at-a-time player), `src/views/settings/subviews/speech/` (the picker: voices only, no Quiet or Stop controls, Joe 2026-12-23).
- `tts-sidecar/`: `render.py` (`--engine pocket|kokoro`), `test_render.py` (its unit tests, no model loaded), `requirements.txt` (Pocket), `requirements-kokoro.txt`, `setup.ps1 -Engine pocket|kokoro`.
- `scripts/voice-samples/render_samples.py`: renders the sample clips and builds `voices.json` (see "Hosted sample clips").

## Hosted sample clips

The picker shows dozens of voices and plays a short clip of each with nothing downloaded. One file, `https://sirbepy.dev/sir-voices/voices.json` (`VOICE_LIST_URL`), lists them; each row's `clip` is a path to a small mp3 beside it.

- **The page sends nothing about Joe.** `fetchVoiceList` is a bare GET (`credentials: "omit"`, `referrerPolicy: "no-referrer"`, no query, no body, no header of ours, a 10 s timeout); a clip is fetched only when its Hear it button is pressed, as an anonymous (`crossOrigin`) media request, so no cookie goes with it. Both are still ordinary web requests: the host sees the app's IP and a browser `Origin`, and nothing else. Joe's own verdicts (suggested, liked, not for him) are NOT in the hosted file: they stay in `catalog.rs` `VERDICTS`, come back from `speech_voices` as `marks`, and are drawn over the hosted rows by id.
- **A clip must come from the list's own host over https** (`clipUrlFor`), so a list file can never point the app at another server. A row with a bad id (key over 40 characters, the limit `catalog.rs` resolves), no name or a foreign clip is dropped, never guessed at. A row's engine is its id's prefix, never a separate field. Clips are served with CORS headers (GitHub Pages does by default); without them the anonymous request would not play.
- **An engine the app cannot render stays listed but cannot be chosen** ("Needs a newer app", `LOCAL_ENGINES`), so a newer list works on an older app.
- **The choice is stored as the same `<engine>:<key>` id the app resolves**, so the hosted list needs no app catalog. Only the chosen voice's engine gets the one-time setup (`speech_voices` returns one `EngineSetup` row per engine: ready flag, command, download size).
- The Tauri CSP (`tauri.conf.json` and `src/index.html`) allows `https://sirbepy.dev` in `connect-src` and `media-src` and no other remote host. `media-src` also allows the loopback `http://127.0.0.1:*`, where the hook server streams a local video (`daemon/media_serve.rs`).
- **Rendering the clips** (`scripts/voice-samples/render_samples.py`, scratch venv under `.for_bepy/voice-samples/`, git-ignored): one voice at a time in a worker process per batch of 5, below-normal priority, one thread, CPU only, a pause between batches; the same sentence for every voice; mp3 (mono, 24 kHz, 48 kbps, loudness-normalised via ffmpeg). Output is `publish/sir-voices/voices.json` plus `clips/`, about 780 KB for 32 voices. The first render of a Pocket voice downloads that voice's embedding from Hugging Face, so a first pass can take minutes.
- **Publishing is Joe's decision** and is not done by any script here: the folder is copied to the site repo and pushed by hand.

### Licence per voice (checked 2026-12-23)

Only voices whose licence allows hosting a rendered sample are in the list; `voices.json` records `licence`, `licence_url` and `credit` per row and the picker shows them.

| Voices | Licence | Note |
|---|---|---|
| Pocket: bill_boerst, caro_davy, peter_yearsley, stuart_bell, marius, javert | CC0 | Voice donations / Voice Zero samples |
| Pocket: alba and the VCTK voices (anna, azelma, charles, eponine, eve, fantine, george, jane, mary, michael, paul, vera) | CC BY 4.0 | Credit shown in the list row |
| Kokoro English male: am_adam, am_echo, am_eric, am_fenrir, am_liam, am_michael, am_onyx, am_puck, am_santa, bm_daniel, bm_fable, bm_george, bm_lewis | Apache 2.0 (model) | The model card states no per-voice licence |

Left out on purpose: Pocket cosette (CC BY-NC) and jean (CC BY-NC) because NonCommercial does not clearly allow hosting; giovanni, lola, juergen, rafael, daan (licence unclear); Piper and Kokoro female voices (Joe rejected them). Pocket's weights are CC BY 4.0 with a use restriction (no presenting output as a genuine recording of a person, no impersonation); the clips are labelled as synthetic. Residual risk to know about: Kokoro's training data is described only as permissive and non-copyrighted audio including synthetic audio from closed TTS models, with no per-voice terms, so its clips rest on the Apache 2.0 licence of the model. Pocket voices have no stated gender; `voices.json` estimates it from pitch and says so (`gender_basis`).

## Rules

- **The voice never sorts.** The daemon's order is plan.md section 3. The voice reads the first item it has not read, ends with "and N more", and counts all of them as heard.
- **Heard is per item and `at_ms`.** An item is read again only when it changed, never because time passed. An item that left the queue is forgotten, so a re-ask is read.
- **The first poll after the app starts is the backlog Joe already knows about, unless a heard file exists.** With no file it is marked heard without a word; with one (`speech-heard.json`) only what changed while closed is read.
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
- Measured on Joe's PC on 2026-12-22 (CPU only, model already loaded): Pocket 3.7 to 4.1 s per line of about 8 s, peak about 990 MB RAM, model 219 MB; Piper 0.2 to 0.3 s, 250 to 310 MB.
- Measured through `render.py` itself on 2026-12-25 (one process per line, as the app runs it; every one of pocket-tts 4.0.1's 27 voices rendered): about 20 s per line from the cache (19.3 to 23.5 s), 13 to 16 s of CPU on one core, peak about 1015 MB. Most of a line is starting Python, torch and the model, not the render.
- **`render.py` renders Pocket from the Hugging Face cache first** (`HF_HUB_OFFLINE=1` for the first try): online, the hub checks every cached file with the server before using it, which cost about 30 s of a 50 s line (50.6 s online, 19.6 s offline, same voice). Only a file never downloaded (a voice's first render, or the model's) sends that one step online, in the same process (`go_online` sets `huggingface_hub.constants.HF_HUB_OFFLINE`, which the hub reads per request). Never a second process: Stop kills only the process the app started, and a grandchild was seen to outlive it. A caller that sets `HF_HUB_OFFLINE` to a non-empty value is obeyed either way. Tests: `tts-sidecar/test_render.py` (`tts-sidecar/.venv/Scripts/python.exe -m unittest tts-sidecar/test_render.py`).
- Stop kills only the process it started, the venv's `python.exe` launcher; the real interpreter under it dies with it (checked 2026-12-25 by killing the launcher mid-render: the child was gone 2 s later), but a process that interpreter starts does not (a test grandchild was still alive), so `render.py` starts none.
- Nothing runs while no voice is chosen or while "No spoken asks" is chosen.

## Setup

`tts-sidecar/setup.ps1 -Engine pocket|kokoro` makes `tts-sidecar/.venv` (Pocket: CPU torch, `pocket-tts==4.0.1`, `tokenizers<1`, `scipy`; Kokoro: `requirements-kokoro.txt`, plus the int8 model and voices file into `tts-sidecar/models/`, about 120 MB) and writes `<app data>/voice/tts-sidecar-path.txt` so an installed app finds the folder (same order as the STT sidecar: `CC_TTS_SIDECAR_DIR`, that file, then up from the exe and the working folder). Each engine leaves a `.venv/ready-<engine>.txt` marker; an engine is "ready" when the folder, the venv python and its marker exist (Kokoro also needs its two model files); a venv from before the markers, with none at all and `torch` plus `pocket_tts` installed, still counts as Pocket (`setup.ps1` also writes its marker the next time it runs, so setting up Kokoro on it never hides Pocket). Each pip call is checked and a model download lands as `.part` then is renamed, so a failed setup never writes a marker. pip and setuptools are upgraded first (a new venv's bundled setuptools 78.1.0 carried five advisories on 2026-12-25; the resolved Pocket tree had none after it). The picker checks files only and never starts Python. The two engines share one venv. Pocket's weights are fetched on the first render (the main Kyutai repo is gated; the library falls back to `kyutai/pocket-tts-without-voice-cloning`).

## Limits (UNVERIFIED unless stated)

- Verified 2026-12-25: every Pocket voice name renders through `render.py` on Joe's PC (27 of 27, `setup.ps1 -Engine pocket` run end to end first). Whether each one sounds right is Joe's listening call, not checked here.
- UNVERIFIED: real audio out of the speakers through the app, the Pause key and the stop square while a line plays, and anything on a Mac. Playback uses rodio on the shared output handle (`AudioStreamCtrl`).
- The Pause key and the stop square work while the app window is focused. A global OS shortcut needs a plugin; decided 2026-12-25 not to add one (Stop stays focused-window only).
- Hosted sample clips: Joe approved publishing (2026-12-23) and the folder sits in the site repo as `public/sir-voices/` (voices.json plus 32 clips), uncommitted, for him to push. Until it is live on sirbepy.dev the picker shows "Could not reach the voice list" with Try again (the pinned "No spoken asks" still works). CORS on the live host is UNVERIFIED. Todo pc-2026.
- UNVERIFIED: a live render of a Kokoro voice through the app (the `render.py --engine kokoro` path was run once by hand with `bm_george`, 209 KB wav, exit 0), `setup.ps1 -Engine kokoro` end to end, and the picker on a Mac.
- The voice reads every project and every kind (plan.md: until S5 the levels are hardcoded). Modes (S2: Sleep, Away, Hands-off) own "voice only if Hands-off"; gaming mode is not read here.
- Heard state is saved to `<app data>/voice/speech-heard.json` (`Heard::save`, temp file plus rename) whenever it changes. With a readable file the first poll after a start reads whatever changed while the app was closed; with none (first run, or a corrupt file) the first poll is counted as heard, as before. A debug build also keeps this file in step but never speaks.
- Kokoro is offered for its English male voices only (Joe rejected the female ones); they were not part of his earlier listening round, so none carries a verdict.
