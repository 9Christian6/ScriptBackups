"""Timer clock and concurrent status regressions without a desktop session."""

import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from datetime import datetime, time as wall_time
from pathlib import Path
from unittest.mock import patch
from zoneinfo import ZoneInfo

from timer import SCRIPT_DIR, SPINNERS, TimerClock, TimerOutput, next_occurrence


class TimerClockTests(unittest.TestCase):
    def test_countdown_uses_elapsed_time_and_resumes_from_adjusted_value(self):
        clock = TimerClock(60, 100)
        self.assertEqual(clock.read(102.75), 57.25)
        clock.toggle_pause(103)
        self.assertEqual(clock.read(1040), 57)
        clock.adjust(10, 1040)
        clock.toggle_pause(1041)
        self.assertEqual(clock.read(1043), 65)

    def test_wall_clock_uses_the_next_real_occurrence(self):
        berlin = ZoneInfo("Europe/Berlin")
        cases = (
            (
                datetime(2026, 3, 29, 1, tzinfo=berlin),
                datetime(2026, 3, 30, 2, 30, tzinfo=berlin),
            ),
            (
                datetime(2026, 10, 25, 2, 45, tzinfo=berlin),
                datetime(2026, 10, 25, 2, 30, tzinfo=berlin, fold=1),
            ),
            (
                datetime(2026, 12, 11, 23, tzinfo=berlin),
                datetime(2026, 12, 12, 2, 30, tzinfo=berlin),
            ),
        )
        for now, expected in cases:
            with self.subTest(now=now):
                self.assertEqual(
                    next_occurrence(wall_time(2, 30), now), expected.timestamp()
                )

    def test_spinner_visits_every_frame_and_restarts_after_one_second(self):
        clock = TimerClock(10, 100)
        with patch("timer.TimerRegistry"):
            for spinner in SPINNERS:
                output = TimerOutput(spinner, show_terminal=False)
                with patch.object(output, "update_status") as update:
                    for frame in range(len(spinner) + 1):
                        now = 100 + (frame + 0.1) / len(spinner)
                        wake_at = output.render(clock.read(now), now, clock)
                        self.assertGreater(wake_at, now)
                        update.assert_called_with(
                            "0:00:10" if frame < len(spinner) else "0:00:09",
                            spinner[-frame % len(spinner)],
                        )


class ConcurrentTimerTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="timer-test-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        for name in ("timer.py", "timer_status.py"):
            shutil.copy2(SCRIPT_DIR / name, self.root / name)
        for name in ("polybar-msg", "notify-send", "tts.sh"):
            helper = self.root / name
            helper.write_text(
                '#!/bin/sh\nprintf "%s\\n" "$*" >> "$TIMER_TEST_LOG/${0##*/}.log"\n'
            )
            helper.chmod(0o755)
        self.environment = dict(
            os.environ,
            PATH=f"{self.root}:/usr/bin:/bin",
            XDG_RUNTIME_DIR=temporary.name,
            DISPLAY="",
            WINDOWID="",
            TIMER_TEST_LOG=temporary.name,
        )

    def read(self, name):
        path = self.root / name
        return path.read_text(encoding="utf-8") if path.exists() else ""

    def wait_for(self, condition):
        deadline = time.monotonic() + 5
        while not condition():
            if time.monotonic() >= deadline:
                self.fail(f"Timed out with displayed status {self.read('timeLeft')!r}")
            time.sleep(0.02)

    def launch(self, *args):
        process = subprocess.Popen(
            [sys.executable, self.root / "timer.py", *args], env=self.environment
        )

        def cleanup():
            if process.poll() is None:
                process.terminate()
            process.wait(timeout=5)

        self.addCleanup(cleanup)
        return process

    def test_expiring_timer_preserves_other_times_and_messages(self):
        long = self.launch("-m", "1", "--message", "Focus", "--no-ack")
        self.wait_for(lambda: "Focus" in self.read("timerMessage"))
        short = self.launch("-s", "2", "--message", "Tea", "--spinner", "1", "--no-ack")
        self.wait_for(lambda: "  |  " in self.read("timeLeft"))
        self.assertRegex(
            self.read("timeLeft"), r"^\S+ 0:\d\d:\d\d  \|  \S+ 0:00:0[12]\n$"
        )
        self.assertRegex(
            self.read("timerEndTime"), r"Focus \d\d:\d\d:\d\d\s+\|\s+Tea \d\d:\d\d:\d\d"
        )
        self.assertIn("Focus  |  Tea", self.read("timerMessage"))
        self.assertEqual(short.wait(timeout=5), 0)
        self.assertEqual(self.read("timerMessage"), "Focus\n")
        self.assertNotIn("  |  ", self.read("timeLeft"))
        sent = self.read("polybar-msg.log")
        self.assertNotIn("Focus", sent)
        self.assertNotIn("Tea", sent)
        short_frames = {
            entry.split()[0]
            for line in sent.splitlines()
            if "  |  " in line and (entry := line.split("  |  ")[1]).endswith("0:00:02")
        }
        self.assertEqual(short_frames, set(SPINNERS[1]))
        self.wait_for(lambda: "-- Tea" in self.read("notify-send.log"))
        long.terminate()
        self.assertEqual(long.wait(timeout=5), 128 + signal.SIGTERM)
        self.assertEqual(self.read("timeLeft"), "\n")
        self.assertEqual(self.read("timerMessage"), "\n")

    def test_running_timer_removes_abruptly_killed_peer(self):
        self.launch("-m", "1", "--message", "Still running")
        peer = self.launch("-m", "2", "--message", "Interrupted")
        self.wait_for(
            lambda: (
                "Still running" in self.read("timerMessage")
                and "Interrupted" in self.read("timerMessage")
            )
        )
        peer.kill()
        self.assertEqual(peer.wait(timeout=5), -signal.SIGKILL)
        self.wait_for(
            lambda: (
                "Still running" in self.read("timerMessage")
                and "Interrupted" not in self.read("timerMessage")
            )
        )

    def test_stop_all_includes_detached_timers(self):
        foreground = self.launch("-m", "1", "--message", "Foreground")
        launcher = self.launch("--silent", "-m", "1", "--message", "Detached")
        self.addCleanup(
            lambda: subprocess.run(
                [sys.executable, self.root / "timer.py", "--stop-all"],
                env=self.environment,
                check=True,
                timeout=5,
            )
        )
        self.assertEqual(launcher.wait(timeout=5), 0)
        self.wait_for(
            lambda: (
                "Foreground" in self.read("timerMessage")
                and "Detached" in self.read("timerMessage")
            )
        )
        stop = self.launch("--stop-all")
        self.assertEqual(stop.wait(timeout=5), 0)
        self.assertEqual(foreground.wait(timeout=5), 128 + signal.SIGTERM)
        self.wait_for(lambda: self.read("timeLeft") == "\n")
