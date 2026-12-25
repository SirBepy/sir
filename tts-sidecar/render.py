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
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent

# Pocket's model and voices come from the Hugging Face cache first. Online, the hub asks the server
# whether every cached file changed before using it, which cost about 30 s of a 50 s line on Joe's
# PC (2026-12-25: 50.6 s online, 19.6 s offline, same voice). Only a file never downloaded (a
# voice's first render) sends a step online, in this same process: a second process would outlive
# a Stop, which kills only the process the app started.


def wants_cache_first() -> bool:
    """False when whoever started us set HF_HUB_OFFLINE; an empty value is unset to the hub too."""
    return not os.environ.get("HF_HUB_OFFLINE")


def missing_from_cache(e: BaseException) -> bool:
    """Whether an offline step failed only because a file was never downloaded.

    The whole cause chain is checked, so a library that wraps the hub's error still falls back.
    """
    try:
        from huggingface_hub.errors import LocalEntryNotFoundError, OfflineModeIsEnabled
    except ImportError:
        return False
    seen = set()
    cur: BaseException | None = e
    while cur is not None and id(cur) not in seen:
        if isinstance(cur, (LocalEntryNotFoundError, OfflineModeIsEnabled)):
            return True
        seen.add(id(cur))
        cur = cur.__cause__ or cur.__context__
    return False


def go_online() -> None:
    """Lets the hub reach the server for the rest of this process (it reads this flag per request)."""
    from huggingface_hub import constants

    os.environ.pop("HF_HUB_OFFLINE", None)
    constants.HF_HUB_OFFLINE = False


def from_cache_first(step, cache_first: bool):
    """Runs a step from the cache, and once more online when only a missing file stopped it."""
    try:
        return step()
    except Exception as e:
        if not cache_first or not missing_from_cache(e):
            raise
    go_online()
    return step()


def render_pocket(voice: str, text: str, out: str) -> None:
    cache_first = wants_cache_first()
    if cache_first:
        # Set before the imports below, which read it when huggingface_hub loads.
        os.environ["HF_HUB_OFFLINE"] = "1"
    # Imported late so --help and an empty-text error stay instant.
    import torch
    import scipy.io.wavfile

    # One thread: the line is short, and a render must never take the CPU from what Joe is doing.
    torch.set_num_threads(1)
    from pocket_tts import TTSModel

    model = from_cache_first(TTSModel.load_model, cache_first)
    state = from_cache_first(lambda: model.get_state_for_audio_prompt(voice), cache_first)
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
    args = parser.parse_args()

    text = sys.stdin.read().strip()
    if not text:
        print("no text on stdin", file=sys.stderr)
        return 2

    if args.engine == "kokoro":
        render_kokoro(args.voice, text, args.out)
    else:
        render_pocket(args.voice, text, args.out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
