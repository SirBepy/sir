"""Renders one line of text to a wav file with Kyutai Pocket TTS, then exits.

The app starts this once per spoken line (src-tauri/src/voice/speak/engine.rs) so the model's
roughly 1 GB of RAM is freed the moment the line is done. The text arrives on stdin, never as an
argument, so a title with quotes or a very long one cannot break a command line or show up in a
process list.

    python render.py --voice bill_boerst --out line.wav   (text on stdin)
"""

import argparse
import sys


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--voice", required=True, help="a Pocket predefined voice name, e.g. alba")
    parser.add_argument("--out", required=True, help="wav file to write")
    args = parser.parse_args()

    text = sys.stdin.read().strip()
    if not text:
        print("no text on stdin", file=sys.stderr)
        return 2

    # Imported late so --help and an empty-text error stay instant.
    import torch
    import scipy.io.wavfile

    # One thread: the line is short, and a render must never take the CPU from what Joe is doing.
    torch.set_num_threads(1)
    from pocket_tts import TTSModel

    model = TTSModel.load_model()
    state = model.get_state_for_audio_prompt(args.voice)
    audio = model.generate_audio(state, text)
    scipy.io.wavfile.write(args.out, model.sample_rate, audio.numpy())
    return 0


if __name__ == "__main__":
    sys.exit(main())
