"""Regression checks using a hidden, isolated Xephyr desktop (no sound).

Run with the same Python environment as timer.py. Requires access to the host
X11 display to create an unmapped parent window; all key injection and focus
changes happen inside the nested server.
"""

import os
import select
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from types import SimpleNamespace
from pathlib import Path
from unittest import mock

from Xlib import X, XK, display
from Xlib.ext import xtest


class TimerAcknowledgementTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.host = display.Display()
        cls.addClassCleanup(cls.host.close)
        cls.parent = cls.host.screen().root.create_window(
            0, 0, 640, 480, 0, X.CopyFromParent,
        )
        cls.addClassCleanup(cls.parent.destroy)
        cls.host.sync()
        cls.log = tempfile.TemporaryFile()
        cls.addClassCleanup(cls.log.close)
        cls.server = subprocess.Popen(
            ["Xephyr", "-displayfd", "1", "-parent", str(cls.parent.id),
             "-screen", "640x480", "-ac", "-noreset", "-nolisten", "tcp",
             "-no-host-grab"],
            stdout=subprocess.PIPE, stderr=cls.log,
        )
        cls.addClassCleanup(cls.stop_server)
        if not select.select([cls.server.stdout], [], [], 10)[0]:
            raise RuntimeError("Xephyr did not start within 10 seconds")
        number = cls.server.stdout.readline().decode().strip()
        if not number:
            cls.log.seek(0)
            raise RuntimeError(cls.log.read().decode())
        cls.environment = mock.patch.dict(os.environ, {"DISPLAY": f":{number}"})
        cls.environment.start()
        cls.addClassCleanup(cls.environment.stop)
        global timer
        import timer

    @classmethod
    def stop_server(cls):
        cls.server.terminate()
        try:
            cls.server.wait(timeout=5)
        except subprocess.TimeoutExpired:
            cls.server.kill()
            cls.server.wait()
        cls.server.stdout.close()

    def setUp(self):
        self.app = display.Display()
        self.addCleanup(self.app.close)
        self.window = self.app.screen().root.create_window(
            0, 0, 100, 100, 0, X.CopyFromParent,
            event_mask=X.KeyPressMask | X.KeyReleaseMask,
        )
        self.addCleanup(self.window.destroy)
        self.window.map()
        self.window.set_input_focus(X.RevertToParent, X.CurrentTime)
        self.app.sync()

    def key(self, name, event_type):
        code = self.app.keysym_to_keycode(XK.string_to_keysym(name))
        xtest.fake_input(self.app, event_type, code)
        self.app.sync()
        return code

    def tap(self, name):
        code = self.key(name, X.KeyPress)
        self.key(name, X.KeyRelease)
        return code

    def events(self):
        self.app.sync()
        events = []
        while self.app.pending_events():
            event = self.app.next_event()
            if event.type in (X.KeyPress, X.KeyRelease):
                events.append((event.type, event.detail))
        return events

    def assert_normal_escape(self):
        code = self.tap("Escape")
        self.assertEqual(self.events(), [(X.KeyPress, code), (X.KeyRelease, code)])

    def test_escape_reaches_focused_app_when_idle(self):
        self.assert_normal_escape()

    def test_alert_consumes_escape_but_allows_other_keys_and_keeps_focus(self):
        with timer.EscapeAcknowledgement() as acknowledgement:
            code = self.tap("a")
            self.assertEqual(self.events(), [(X.KeyPress, code), (X.KeyRelease, code)])
            self.tap("Escape")
            self.assertTrue(acknowledgement.wait(0.5))
            self.assertEqual(self.events(), [])
            self.assertEqual(self.app.get_input_focus().focus.id, self.window.id)
        self.assert_normal_escape()

    def test_escape_with_modifiers_and_lock_keys(self):
        for modifier in ("Shift_L", "Control_L", "Alt_L", "Super_L", "Caps_Lock", "Num_Lock"):
            with self.subTest(modifier=modifier):
                with timer.EscapeAcknowledgement() as acknowledgement:
                    self.key(modifier, X.KeyPress)
                    self.tap("Escape")
                    self.assertTrue(acknowledgement.wait(0.5))
                    self.key(modifier, X.KeyRelease)
                    escape = self.app.keysym_to_keycode(XK.string_to_keysym("Escape"))
                    self.assertFalse(any(code == escape for _, code in self.events()))
                if modifier in ("Caps_Lock", "Num_Lock"):
                    self.tap(modifier)
                    self.events()

    def test_held_escape_and_autorepeat_are_consumed_until_release(self):
        with timer.EscapeAcknowledgement() as acknowledgement:
            self.key("Escape", X.KeyPress)
            self.assertFalse(acknowledgement.wait(0.8))
            self.assertEqual(self.events(), [])
            self.key("Escape", X.KeyRelease)
            self.assertTrue(acknowledgement.wait(0.5))
            self.assertEqual(self.events(), [])
        self.assert_normal_escape()

    def test_exception_releases_grab(self):
        with self.assertRaisesRegex(ValueError, "test interruption"):
            with timer.EscapeAcknowledgement():
                raise ValueError("test interruption")
        self.assert_normal_escape()

    def test_conflicting_grab_is_reported(self):
        root = self.app.screen().root
        code = self.app.keysym_to_keycode(XK.string_to_keysym("Escape"))
        root.grab_key(code, X.AnyModifier, False, X.GrabModeAsync, X.GrabModeAsync)
        self.app.sync()
        try:
            with self.assertRaisesRegex(RuntimeError, "Cannot reserve Escape"):
                with timer.EscapeAcknowledgement():
                    self.fail("Conflicting grab should fail")
        finally:
            root.ungrab_key(code, X.AnyModifier)
            self.app.sync()
        self.assert_normal_escape()

    def test_acknowledgement_stops_playback_process(self):
        real_popen = subprocess.Popen
        processes = []

        def silent_playback(*args, **kwargs):
            process = real_popen(["sleep", "30"], **kwargs)
            processes.append(process)
            self.tap("Escape")
            return process

        with timer.EscapeAcknowledgement() as acknowledgement:
            with mock.patch.object(timer.subprocess, "Popen", side_effect=silent_playback):
                started = time.monotonic()
                timer.play_alert_until_ack(
                    "test", "unused.wav", acknowledgement, lambda: False
                )
            self.assertTrue(acknowledgement.acknowledged)
            self.assertIsNotNone(processes[0].poll())
            self.assertLess(time.monotonic() - started, 2)
        self.assertEqual(self.events(), [])
        self.assert_normal_escape()

    def test_acknowledgement_ends_repetition_and_releases_grab(self):
        def acknowledge(message, path, acknowledgement, interrupted):
            self.tap("Escape")
            self.assertTrue(acknowledgement.wait(0.5))
            return True

        with mock.patch.object(timer, "create_tts_file", return_value=("unused.wav", 30)):
            with mock.patch.object(timer, "play_alert_until_ack", side_effect=acknowledge) as play:
                timer.repeat_alert_until_ack("test", 1, lambda: False)
        play.assert_called_once()
        self.assertEqual(self.events(), [])
        self.assert_normal_escape()

    def test_no_ack_mode_does_not_grab_escape(self):
        args = SimpleNamespace(no_ack=True)
        with (
            mock.patch.object(timer, "notify") as notify,
            mock.patch.object(timer, "EscapeAcknowledgement") as grab,
        ):
            timer.alert("test", args, mock.Mock(), lambda: False)
        notify.assert_called_once_with("test")
        grab.assert_not_called()
        self.assert_normal_escape()

    def test_two_finished_timers_take_turns_receiving_escape(self):
        if not shutil.which("pico2wave"):
            self.skipTest("pico2wave is required to exercise the alert queue")
        temp = tempfile.TemporaryDirectory(prefix="timer-alert-test-")
        self.addCleanup(temp.cleanup)
        directory = Path(temp.name)
        for name in ("timer.py", "timer_status.py"):
            shutil.copy2(timer.SCRIPT_DIR / name, directory / name)
        playback = directory / "timerMessage.sh"
        playback.write_text(
            '#!/bin/sh\nprintf "%s\\n" "$1" > "$TIMER_TEST_ROOT/playing"\nexec sleep 30\n'
        )
        playback.chmod(0o755)
        ipc = directory / "polybar-msg"
        ipc.write_text("#!/bin/sh\nexit 0\n")
        ipc.chmod(0o755)
        env = dict(
            os.environ, XDG_RUNTIME_DIR=temp.name, WINDOWID="",
            PATH=f"{temp.name}:{os.environ['PATH']}", TIMER_TEST_ROOT=temp.name,
        )

        def wait_for(condition):
            deadline = time.monotonic() + 5
            while not condition():
                if time.monotonic() >= deadline:
                    self.fail("Timed out waiting for the timer alert")
                time.sleep(0.02)

        def read(name):
            path = directory / name
            return path.read_text() if path.exists() else ""

        def launch(message):
            process = subprocess.Popen(
                [sys.executable, directory / "timer.py", "-s", "1", "--message", message],
                env=env,
            )

            def cleanup():
                if process.poll() is None:
                    process.terminate()
                process.wait(timeout=5)

            self.addCleanup(cleanup)
            return process

        first = launch("First")
        wait_for(lambda: read("playing") == "First\n")
        second = launch("Second")
        wait_for(lambda: read("timeLeft").count("0:00:00") == 2)
        self.assertEqual(read("timerMessage"), "First  |  Second\n")
        self.assertEqual(read("playing"), "First\n")
        self.tap("Escape")
        self.assertEqual(first.wait(timeout=5), 0)
        wait_for(lambda: read("playing") == "Second\n")
        self.tap("Escape")
        self.assertEqual(second.wait(timeout=5), 0)
        self.assertEqual(read("timeLeft"), "\n")
        self.assertEqual(self.events(), [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
