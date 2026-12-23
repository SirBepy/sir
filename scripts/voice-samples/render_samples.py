"""Renders one short sample clip per licence-cleared voice and writes the list file the Settings
picker reads (docs/architecture/speech.md, "Hosted sample clips").

Run it from a throwaway venv that has pocket-tts, torch (CPU), kokoro-onnx, soundfile, numpy and
psutil, never from the app's own tts-sidecar venv:

    python render_samples.py --out .for_bepy/voice-samples/publish/sir-voices --models .for_bepy/voice-samples/models

It is gentle on purpose (global lesson local-gpu-runs-gentle-limits): voices render one at a time,
in worker processes of a few voices each so the model's RAM goes back between batches, at
below-normal priority, one torch / onnx thread, CPU only, with a pause between batches. The mp3
step runs ffmpeg at the same priority.

The voices below are the ones whose licence allows hosting a rendered sample (checked 2026-12-23
against the sources named in LICENCES). Pocket's Expresso and EARS voices (cosette, jean) are CC BY-NC
and four more (giovanni, lola, juergen, rafael) have no stated licence, so they are left out.
Joe's own listening verdicts are never written here: this file is public.
"""

from __future__ import annotations

import argparse
import json
import os
import statistics
import subprocess
import sys
import time
from pathlib import Path

SAMPLE_TEXT = "A chat asks: should this ship? And two more are waiting."
SAMPLE_WORDS = len(SAMPLE_TEXT.replace(":", "").replace("?", "").replace(".", "").split())

POCKET_URL = "https://huggingface.co/kyutai/tts-voices"
LICENCES = {
    "CC0-1.0": "https://creativecommons.org/publicdomain/zero/1.0/",
    "CC-BY-4.0": "https://creativecommons.org/licenses/by/4.0/",
    "Apache-2.0": "https://www.apache.org/licenses/LICENSE-2.0",
}
POCKET_CREDIT = "Rendered with Kyutai Pocket TTS (CC BY 4.0)."
VOICE_ZERO = ("CC0-1.0", "Voice Zero sample (CC0), a public-domain reader. " + POCKET_CREDIT)
DONATION = ("CC0-1.0", "Unmute Voice Donation Project (CC0). " + POCKET_CREDIT)
VCTK = ("CC-BY-4.0", "CSTR VCTK Corpus, University of Edinburgh (CC BY 4.0). " + POCKET_CREDIT)
KOKORO = ("Apache-2.0", "Kokoro-82M by hexgrad (Apache 2.0).")

# (engine, key, display name, accent, (licence, credit))
VOICES: list[tuple[str, str, str, str | None, tuple[str, str]]] = [
    ("pocket", "bill_boerst", "Bill Boerst", None, VOICE_ZERO),
    ("pocket", "caro_davy", "Caro Davy", None, VOICE_ZERO),
    ("pocket", "peter_yearsley", "Peter Yearsley", None, VOICE_ZERO),
    ("pocket", "stuart_bell", "Stuart Bell", None, VOICE_ZERO),
    ("pocket", "marius", "Marius", None, DONATION),
    ("pocket", "javert", "Javert", None, DONATION),
    ("pocket", "alba", "Alba", None, ("CC-BY-4.0", "Alba MacKenna (CC BY 4.0). " + POCKET_CREDIT)),
    ("pocket", "anna", "Anna", None, VCTK),
    ("pocket", "azelma", "Azelma", None, VCTK),
    ("pocket", "charles", "Charles", None, VCTK),
    ("pocket", "eponine", "Eponine", None, VCTK),
    ("pocket", "eve", "Eve", None, VCTK),
    ("pocket", "fantine", "Fantine", None, VCTK),
    ("pocket", "george", "George", None, VCTK),
    ("pocket", "jane", "Jane", None, VCTK),
    ("pocket", "mary", "Mary", None, VCTK),
    ("pocket", "michael", "Michael", None, VCTK),
    ("pocket", "paul", "Paul", None, VCTK),
    ("pocket", "vera", "Vera", None, VCTK),
    ("kokoro", "am_adam", "Adam", "American", KOKORO),
    ("kokoro", "am_echo", "Echo", "American", KOKORO),
    ("kokoro", "am_eric", "Eric", "American", KOKORO),
    ("kokoro", "am_fenrir", "Fenrir", "American", KOKORO),
    ("kokoro", "am_liam", "Liam", "American", KOKORO),
    ("kokoro", "am_michael", "Michael", "American", KOKORO),
    ("kokoro", "am_onyx", "Onyx", "American", KOKORO),
    ("kokoro", "am_puck", "Puck", "American", KOKORO),
    ("kokoro", "am_santa", "Santa", "American", KOKORO),
    ("kokoro", "bm_daniel", "Daniel", "British", KOKORO),
    ("kokoro", "bm_fable", "Fable", "British", KOKORO),
    ("kokoro", "bm_george", "George", "British", KOKORO),
    ("kokoro", "bm_lewis", "Lewis", "British", KOKORO),
]


def clip_id(engine: str, key: str) -> str:
    return f"{engine}-{key}"


def below_normal() -> None:
    """Drops this process to below-normal priority so a render never competes with the PC's user."""
    try:
        import psutil

        p = psutil.Process()
        p.nice(psutil.BELOW_NORMAL_PRIORITY_CLASS if os.name == "nt" else 10)
    except Exception:
        pass


def worker(args: argparse.Namespace) -> int:
    """Renders the named voices of one engine to raw wav files and writes their timings."""
    below_normal()
    import numpy as np
    import psutil
    import scipy.io.wavfile

    raw = Path(args.out) / "raw"
    raw.mkdir(parents=True, exist_ok=True)
    keys = args.voices.split(",")
    proc = psutil.Process()
    peak = 0
    if args.engine == "pocket":
        import torch

        torch.set_num_threads(1)
        from pocket_tts import TTSModel

        model = TTSModel.load_model()
        sample_rate = model.sample_rate

        def render(key: str):
            state = model.get_state_for_audio_prompt(key)
            return model.generate_audio(state, SAMPLE_TEXT).numpy()
    else:
        import onnxruntime as ort
        from kokoro_onnx import Kokoro

        so = ort.SessionOptions()
        so.intra_op_num_threads = 1
        so.inter_op_num_threads = 1
        session = ort.InferenceSession(
            str(Path(args.models) / "kokoro-v1.0.int8.onnx"), sess_options=so, providers=["CPUExecutionProvider"]
        )
        kokoro = Kokoro.from_session(session, str(Path(args.models) / "voices-v1.0.bin"))
        sample_rate = 24000

        def render(key: str):
            lang = "en-gb" if key.startswith("b") else "en-us"
            samples, _sr = kokoro.create(SAMPLE_TEXT, voice=key, speed=1.0, lang=lang)
            return samples

    for key in keys:
        started = time.perf_counter()
        audio = render(key)
        seconds = time.perf_counter() - started
        peak = max(peak, proc.memory_info().rss)
        scipy.io.wavfile.write(raw / f"{clip_id(args.engine, key)}.wav", sample_rate, np.asarray(audio, dtype=np.float32))
        (raw / f"{clip_id(args.engine, key)}.json").write_text(
            json.dumps({"render_seconds": round(seconds, 2), "peak_rss_mb": round(peak / 1e6)}), encoding="utf-8"
        )
        print(f"{args.engine}:{key} rendered in {seconds:.1f}s, rss {peak / 1e6:.0f} MB", flush=True)
        time.sleep(1.0)
    return 0


def pitch_and_extent(wav: Path) -> tuple[float, float]:
    """Median fundamental frequency in Hz over the voiced frames, and the seconds from the first to
    the last frame that carries speech (the clip's own silence is not pace)."""
    import numpy as np
    import scipy.io.wavfile

    sr, x = scipy.io.wavfile.read(wav)
    x = x.astype(np.float64)
    if x.ndim > 1:
        x = x.mean(axis=1)
    frame, hop = int(0.04 * sr), int(0.01 * sr)
    energies = [float(np.sqrt(np.mean(x[i : i + frame] ** 2))) for i in range(0, len(x) - frame, hop)]
    gate = max(energies) * 0.08
    live = [i for i, e in enumerate(energies) if e > gate]
    extent = (live[-1] - live[0]) * hop / sr if live else len(x) / sr
    lo, hi = int(sr / 400), int(sr / 60)
    f0s = []
    for i in live:
        seg = x[i * hop : i * hop + frame]
        seg = seg - seg.mean()
        ac = np.correlate(seg, seg, mode="full")[len(seg) - 1 :]
        if ac[0] <= 0:
            continue
        lag = lo + int(np.argmax(ac[lo:hi]))
        if ac[lag] / ac[0] > 0.45:
            f0s.append(sr / lag)
    return (statistics.median(f0s) if f0s else 0.0), extent


def to_mp3(wav: Path, mp3: Path) -> None:
    flags = 0x00004000 if os.name == "nt" else 0  # BELOW_NORMAL_PRIORITY_CLASS
    cmd = [
        "ffmpeg", "-y", "-loglevel", "error", "-i", str(wav), "-ac", "1",
        "-af", "loudnorm=I=-20:TP=-2:LRA=7", "-ar", "24000", "-codec:a", "libmp3lame", "-b:a", "48k", str(mp3),
    ]
    subprocess.run(cmd, check=True, creationflags=flags)


def pitch_word(f0: float) -> str:
    if f0 <= 0:
        return "A voice"
    if f0 < 110:
        return "A deep voice"
    if f0 < 140:
        return "A low voice"
    if f0 < 175:
        return "A mid-range voice"
    if f0 < 215:
        return "A fairly high voice"
    return "A high voice"


def build(args: argparse.Namespace) -> int:
    out = Path(args.out)
    raw = out / "raw"
    clips = out / "clips"
    clips.mkdir(parents=True, exist_ok=True)
    measured = {}
    for engine, key, *_ in VOICES:
        cid = clip_id(engine, key)
        wav = raw / f"{cid}.wav"
        if not wav.exists():
            print(f"missing {cid}", file=sys.stderr)
            return 2
        f0, extent = pitch_and_extent(wav)
        timing = json.loads((raw / f"{cid}.json").read_text(encoding="utf-8"))
        measured[cid] = {"f0": f0, "extent": extent, **timing}
    paces = [SAMPLE_WORDS / m["extent"] for m in measured.values() if m["extent"] > 0]
    pace_mid = statistics.median(paces)
    engine_cost = {}
    for engine in ("pocket", "kokoro"):
        rows = [measured[clip_id(e, k)] for e, k, *_ in VOICES if e == engine]
        engine_cost[engine] = (
            statistics.median(r["render_seconds"] for r in rows),
            max(r["peak_rss_mb"] for r in rows),
        )

    voices = []
    for engine, key, name, accent, (licence, credit) in VOICES:
        cid = clip_id(engine, key)
        m = measured[cid]
        mp3 = clips / f"{cid}.mp3"
        to_mp3(raw / f"{cid}.wav", mp3)
        f0 = m["f0"]
        if engine == "kokoro":
            gender, basis = "male", "Kokoro's voice list (VOICES.md)"
        else:
            # Pocket does not say; the pitch decides, and a voice near the boundary stays unlabelled.
            gender = "male" if 0 < f0 < 150 else "female" if f0 > 175 else "unknown"
            basis = "estimated from the clip's pitch"
        pace = SAMPLE_WORDS / m["extent"] if m["extent"] > 0 else pace_mid
        sound = pitch_word(f0)
        if accent:
            sound += f", {accent} English"
        # No Hz figure: a pitch tracker can be an octave off, and the word only needs the band.
        sound += "."
        render_s, rss = engine_cost[engine]
        pros = []
        if licence == "CC0-1.0":
            pros.append("The voice sample is public domain (CC0)")
        pros.append("Runs on this PC, nothing is sent anywhere")
        cons = []
        if engine == "pocket":
            cons.append(f"About {render_s:.0f} s to render a line and about {rss / 1000:.1f} GB of RAM while it does, then nothing stays loaded")
            cons.append("One-time setup: a Python helper, a few hundred MB")
        else:
            cons.append(f"About {render_s:.0f} s to render a line and about {rss / 1000:.1f} GB of RAM while it does, then nothing stays loaded")
            cons.append("One-time setup: a Python helper and a 90 MB model file")
        if pace >= pace_mid * 1.12:
            cons.append("Reads fast in this clip")
        elif pace <= pace_mid * 0.88:
            pros.append("Reads at an unhurried pace in this clip")
        voices.append({
            "id": f"{engine}:{key}",
            "name": name,
            "engine": engine,
            "gender": gender,
            "gender_basis": basis,
            "accent": accent,
            "sound": sound,
            "pros": pros,
            "cons": cons,
            "licence": licence,
            "licence_url": LICENCES[licence],
            "credit": credit,
            "clip": f"clips/{cid}.mp3",
            "bytes": mp3.stat().st_size,
            "seconds": round(m["extent"], 1),
        })
    listing = {
        "version": 1,
        "sample_text": SAMPLE_TEXT,
        "note": "Every clip is synthetic speech rendered for this picker. Licences were checked per voice on 2026-12-23.",
        "voices": voices,
    }
    (out / "voices.json").write_text(json.dumps(listing, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    total = sum(v["bytes"] for v in voices)
    print(f"wrote {len(voices)} voices, {total / 1000:.0f} KB of clips")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--models", required=True)
    ap.add_argument("--batch", type=int, default=5)
    ap.add_argument("--worker", action="store_true")
    ap.add_argument("--engine")
    ap.add_argument("--voices")
    ap.add_argument("--only", help="comma-separated ids to render (default: all)")
    ap.add_argument("--build-only", action="store_true", help="skip rendering, rebuild the list and mp3s")
    args = ap.parse_args()
    if args.worker:
        return worker(args)
    below_normal()
    if not args.build_only:
        only = set(args.only.split(",")) if args.only else None
        for engine in ("pocket", "kokoro"):
            keys = [k for e, k, *_ in VOICES if e == engine and (only is None or f"{e}:{k}" in only)]
            for i in range(0, len(keys), args.batch):
                batch = keys[i : i + args.batch]
                env = dict(os.environ, OMP_NUM_THREADS="1", MKL_NUM_THREADS="1", TOKENIZERS_PARALLELISM="false", PYTHONUTF8="1", HF_HUB_DISABLE_TELEMETRY="1")
                flags = 0x00004000 if os.name == "nt" else 0
                cmd = [sys.executable, __file__, "--worker", "--engine", engine, "--voices", ",".join(batch), "--out", args.out, "--models", args.models]
                subprocess.run(cmd, check=True, env=env, creationflags=flags)
                time.sleep(5)
    return build(args)


if __name__ == "__main__":
    sys.exit(main())
