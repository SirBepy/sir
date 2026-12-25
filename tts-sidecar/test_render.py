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

from huggingface_hub import constants  # noqa: E402
from huggingface_hub.errors import LocalEntryNotFoundError, OfflineModeIsEnabled  # noqa: E402


def wrapped_miss() -> RuntimeError:
    try:
        try:
            raise LocalEntryNotFoundError("not cached")
        except LocalEntryNotFoundError as inner:
            raise RuntimeError("voice prompt failed") from inner
    except RuntimeError as e:
        return e


class CacheFirst(unittest.TestCase):
    def setUp(self):
        patcher = mock.patch.dict(os.environ, {}, clear=False)
        patcher.start()
        self.addCleanup(patcher.stop)
        flag = constants.HF_HUB_OFFLINE
        self.addCleanup(setattr, constants, "HF_HUB_OFFLINE", flag)

    def test_a_cached_step_runs_once_and_stays_offline(self):
        step = mock.Mock(return_value="state")
        with mock.patch.object(render, "go_online") as online:
            self.assertEqual(render.from_cache_first(step, True), "state")
        step.assert_called_once()
        online.assert_not_called()

    def test_a_file_not_cached_yet_sends_only_that_step_online_in_this_process(self):
        for miss in (LocalEntryNotFoundError("not cached"), OfflineModeIsEnabled("offline"), wrapped_miss()):
            step = mock.Mock(side_effect=[miss, "state"])
            with mock.patch.object(render, "go_online") as online:
                self.assertEqual(render.from_cache_first(step, True), "state", repr(miss))
            self.assertEqual(step.call_count, 2)
            online.assert_called_once()

    def test_any_other_failure_is_not_retried(self):
        step = mock.Mock(side_effect=ValueError("bad voice"))
        with mock.patch.object(render, "go_online") as online:
            with self.assertRaises(ValueError):
                render.from_cache_first(step, True)
        step.assert_called_once()
        online.assert_not_called()

    def test_a_caller_who_chose_the_offline_flag_gets_no_retry(self):
        step = mock.Mock(side_effect=LocalEntryNotFoundError("not cached"))
        with mock.patch.object(render, "go_online") as online:
            with self.assertRaises(LocalEntryNotFoundError):
                render.from_cache_first(step, False)
        online.assert_not_called()

    def test_cache_first_unless_the_caller_set_the_flag(self):
        os.environ.pop("HF_HUB_OFFLINE", None)
        self.assertTrue(render.wants_cache_first())
        os.environ["HF_HUB_OFFLINE"] = ""
        self.assertTrue(render.wants_cache_first())
        for v in ("0", "1"):
            os.environ["HF_HUB_OFFLINE"] = v
            self.assertFalse(render.wants_cache_first(), v)

    def test_going_online_lifts_the_hubs_own_offline_check(self):
        os.environ["HF_HUB_OFFLINE"] = "1"
        constants.HF_HUB_OFFLINE = True
        self.assertTrue(constants.is_offline_mode())
        render.go_online()
        self.assertFalse(constants.is_offline_mode())
        self.assertNotIn("HF_HUB_OFFLINE", os.environ)


if __name__ == "__main__":
    unittest.main()
