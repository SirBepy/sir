"""Renders one line of text to a wav file with Kyutai Pocket TTS or Kokoro, then exits.

The app starts this once per spoken line (src-tauri/src/voice/speak/engine.rs) so the model's RAM
(about 1 GB for Pocket) is freed the moment the line is done. The text arrives on stdin, never as an
argument, so a title with quotes or a very long one cannot break a command line or show up in a
process list.

    python render.py --voice bill_boerst --out line.wav                    (Pocket, text on stdin)
    python render.py --engine kokoro --voice am_adam --out line.wav        (Kokoro, text on stdin)
"""

import argparse
import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent


def missing_from_cache(e: BaseException) -> bool:
    """Whether an offline render failed only because a file was never downloaded."""
    try:
        from huggingface_hub.errors import LocalEntryNotFoundError
    except ImportError:
        return False
    return isinstance(e, LocalEntryNotFoundError)


def render_pocket_cached_first(voice: str, text: str, out: str) -> int:
    """Renders offline from the Hugging Face cache, and goes online only for a file not cached yet.

    Online, the hub asks the server whether every cached file changed before using it, which cost
    about 30 s of a 50 s line on Joe's PC (2026-12-25: 50.6 s online, 19.6 s offline, same voice).
    The offline flag is read when huggingface_hub is imported, so the online try is a fresh process.
    """
    if os.environ.get("HF_HUB_OFFLINE") is not None:
        # Whoever started us already chose; respect it either way.
        render_pocket(voice, text, out)
        return 0
    os.environ["HF_HUB_OFFLINE"] = "1"
    try:
        render_pocket(voice, text, out)
        return 0
    except Exception as e:
        if not missing_from_cache(e):
            raise
    env = {k: v for k, v in os.environ.items() if k != "HF_HUB_OFFLINE"}
    cmd = [sys.executable, str(Path(__file__).resolve()), "--engine", "pocket", "--voice", voice, "--out", out, "--online"]
    return subprocess.run(cmd, input=text, text=True, env=env).returncode


def render_pocket(voice: str, text: str, out: str) -> None:
    # Imported late so --help and an empty-text error stay instant.
    import torch
    import scipy.io.wavfile

    # One thread: the line is short, and a render must never take the CPU from what Joe is doing.
    torch.set_num_threads(1)
    from pocket_tts import TTSModel

    model = TTSModel.load_model()
    state = model.get_state_for_audio_prompt(voice)
    audio = model.generate_audio(state, text)
    scipy.io.wavfile.write(out, model.sample_rate, audio.numpy())


def render_kokoro(voice: str, text: str, out: str) -> None:
    import numpy as np
    import onnxruntime as ort
    import scipy.io.wavfile
    from kokoro_onnx import Kokoro

    # One thread and CPU only, for the same reason as Pocket.
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.inter_op_num_threads = 1
    session = ort.InferenceSession(
        str(HERE / "models" / "kokoro-v1.0.int8.onnx"), sess_options=options, providers=["CPUExecutionProvider"]
    )
    kokoro = Kokoro.from_session(session, str(HERE / "models" / "voices-v1.0.bin"))
    lang = "en-gb" if voice.startswith("b") else "en-us"
    samples, rate = kokoro.create(text, voice=voice, speed=1.0, lang=lang)
    scipy.io.wavfile.write(out, rate, np.asarray(samples, dtype=np.float32))


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--engine", choices=["pocket", "kokoro"], default="pocket")
    parser.add_argument("--voice", required=True, help="the engine's voice name, e.g. alba or am_adam")
    parser.add_argument("--out", required=True, help="wav file to write")
    parser.add_argument("--online", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()

    text = sys.stdin.read().strip()
    if not text:
        print("no text on stdin", file=sys.stderr)
        return 2

    if args.engine == "kokoro":
        render_kokoro(args.voice, text, args.out)
        return 0
    if args.online:
        render_pocket(args.voice, text, args.out)
        return 0
    return render_pocket_cached_first(args.voice, text, args.out)


if __name__ == "__main__":
    sys.exit(main())
