"""Unit tests for render.py's cache-first Pocket path. No model is loaded.

    tts-sidecar/.venv/Scripts/python.exe -m unittest tts-sidecar/test_render.py
"""

import os
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import render  # noqa: E402

from huggingface_hub.errors import LocalEntryNotFoundError  # noqa: E402


class CachedFirst(unittest.TestCase):
    def setUp(self):
        patcher = mock.patch.dict(os.environ, {}, clear=False)
        patcher.start()
        self.addCleanup(patcher.stop)
        os.environ.pop("HF_HUB_OFFLINE", None)

    def test_a_cached_voice_renders_offline_in_this_process(self):
        seen = {}

        def fake(voice, text, out):
            seen["offline"] = os.environ.get("HF_HUB_OFFLINE")

        with mock.patch.object(render, "render_pocket", side_effect=fake), mock.patch.object(render.subprocess, "run") as run:
            self.assertEqual(render.render_pocket_cached_first("alba", "hi", "x.wav"), 0)
        self.assertEqual(seen["offline"], "1")
        run.assert_not_called()

    def test_a_voice_not_cached_yet_is_rendered_online_in_a_fresh_process(self):
        miss = LocalEntryNotFoundError("not cached")
        with mock.patch.object(render, "render_pocket", side_effect=miss), mock.patch.object(render.subprocess, "run") as run:
            run.return_value.returncode = 0
            self.assertEqual(render.render_pocket_cached_first("anna", "the line", "x.wav"), 0)
        run.assert_called_once()
        cmd = run.call_args.args[0]
        self.assertIn("--online", cmd)
        self.assertEqual(cmd[cmd.index("--voice") + 1], "anna")
        self.assertEqual(run.call_args.kwargs["input"], "the line")
        self.assertNotIn("HF_HUB_OFFLINE", run.call_args.kwargs["env"])

    def test_the_online_process_exit_code_is_passed_on(self):
        miss = LocalEntryNotFoundError("not cached")
        with mock.patch.object(render, "render_pocket", side_effect=miss), mock.patch.object(render.subprocess, "run") as run:
            run.return_value.returncode = 3
            self.assertEqual(render.render_pocket_cached_first("anna", "hi", "x.wav"), 3)

    def test_any_other_failure_is_not_retried(self):
        with mock.patch.object(render, "render_pocket", side_effect=ValueError("bad voice")), mock.patch.object(render.subprocess, "run") as run:
            with self.assertRaises(ValueError):
                render.render_pocket_cached_first("nobody", "hi", "x.wav")
        run.assert_not_called()

    def test_an_offline_flag_set_by_the_caller_is_respected(self):
        os.environ["HF_HUB_OFFLINE"] = "0"
        miss = LocalEntryNotFoundError("not cached")
        with mock.patch.object(render, "render_pocket", side_effect=miss), mock.patch.object(render.subprocess, "run") as run:
            with self.assertRaises(LocalEntryNotFoundError):
                render.render_pocket_cached_first("anna", "hi", "x.wav")
        run.assert_not_called()
        self.assertEqual(os.environ["HF_HUB_OFFLINE"], "0")


if __name__ == "__main__":
    unittest.main()
