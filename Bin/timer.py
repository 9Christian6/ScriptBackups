#!/home/christian/Opt/PythonEnvs/myVirtualEnv/bin/python3.12
"""Countdowns, a stopwatch, and Pomodoro timers for the i3 desktop."""

import argparse
import math
import os
import re
import select
import shutil
import signal
import subprocess
import sys
import tempfile
import termios
import time
import tty
import unicodedata
import wave
from contextlib import closing, contextmanager, suppress
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from queue import Empty, SimpleQueue

from Xlib import X, XK, display, error

from timer_status import TimerRegistry

SCRIPT_DIR = Path(__file__).absolute().parent
TICK_INTERVAL = 0.1
DEFAULT_MESSAGE = "Countdown finished"
SHORTCUTS = frozenset("qsp+-l")
SPINNERS = (
    "🕛🕚🕘🕖🕔🕓🕒🕑🕐",
    ("\\", "-", "/", "|"),
    "⠏⠇⠧⠦⠴⠼⠸⠹⠙⠋",
    (
        "( ●    )",
        "(  ●   )",
        "(   ●  )",
        "(    ● )",
        "(     ●)",
        "(    ● )",
        "(   ●  )",
        "(  ●   )",
        "( ●    )",
        "(●     )",
    ),
    ("▰▰▰▰▰▰▰", "▰▰▰▰▰▰▱", "▰▰▰▰▰▱▱", "▰▰▰▰▱▱▱", "▰▰▰▱▱▱▱", "▰▰▱▱▱▱▱", "▰▱▱▱▱▱▱"),
)
ANSI_ESCAPE = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")


def parse_clock_time(value):
    for fmt in ("%H:%M", "%H:%M:%S"):
        with suppress(ValueError):
            return datetime.strptime(value, fmt).time()
    raise argparse.ArgumentTypeError("use HH:MM[:SS] for the target time")


def next_occurrence(clock_time, now):
    """Return the next actual instant at the requested local clock time."""
    day = now.date()
    while True:
        candidates = set()
        for fold in (0, 1):
            local = datetime.combine(day, clock_time, now.tzinfo).replace(fold=fold)
            utc = local.astimezone(timezone.utc)
            if utc.astimezone(now.tzinfo).replace(tzinfo=None) == local.replace(
                tzinfo=None
            ):
                candidates.add(utc.timestamp())
        upcoming = [stamp for stamp in candidates if stamp > now.timestamp()]
        if upcoming:
            return min(upcoming)
        day += timedelta(days=1)


def parse_args(argv):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument(
        "-s", "--seconds", type=int, default=0, help="Number of seconds"
    )
    parser.add_argument(
        "-m", "--minutes", type=int, default=0, help="Number of minutes"
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("-r", "--run", action="store_true", help="Count up indefinitely")
    mode.add_argument(
        "-t", "--time", type=parse_clock_time, help="Count until HH:MM[:SS]"
    )
    mode.add_argument("--pomodoro", action="store_true", help="Enable Pomodoro mode")
    mode.add_argument("--stop-all", action="store_true", help="Stop all active timers")
    parser.add_argument(
        "--message", default="", help="Message displayed when the timer finishes"
    )
    parser.add_argument(
        "--silent", action="store_true", help="Run the timer in the background"
    )
    parser.add_argument(
        "--polybar", action="store_true", help="Show the timer only in Polybar"
    )
    parser.add_argument(
        "--pomodoro-length", type=int, default=20, help="Pomodoro length (min)"
    )
    parser.add_argument(
        "--short-break", type=int, default=5, help="Short break length (min)"
    )
    parser.add_argument(
        "--long-break", type=int, default=15, help="Long break length (min)"
    )
    parser.add_argument(
        "--cycles", type=int, default=4, help="Pomodoros before a long break"
    )
    parser.add_argument(
        "--spinner", type=int, default=0, help="Spinner index (0–4, default 0)"
    )
    parser.add_argument(
        "--no-ack", action="store_true", help="Play the completion alert once"
    )
    parser.add_argument(
        "--ack-interval",
        type=float,
        default=1.0,
        help="Pause between repeated alerts (seconds, default 1)",
    )
    if not argv:
        parser.print_help()
        parser.exit(1)
    args = parser.parse_args(argv)
    args.duration = args.minutes * 60 + args.seconds
    if not math.isfinite(args.ack_interval) or args.ack_interval < 0:
        parser.error("--ack-interval must be a finite, nonnegative number")
    args.ack_interval = max(0.5, args.ack_interval)
    if (
        args.pomodoro
        and min(args.pomodoro_length, args.short_break, args.long_break, args.cycles)
        <= 0
    ):
        parser.error("Pomodoro lengths and cycles must be positive")
    if args.run and args.duration < 0:
        parser.error("a stopwatch cannot start at a negative time")
    if args.time is not None:
        from tzlocal import get_localzone

        now = datetime.now(get_localzone())
        args.target = next_occurrence(args.time, now) + args.duration
        args.duration = args.target - now.timestamp()
    else:
        args.target = None
    if not (args.pomodoro or args.run or args.stop_all) and args.duration <= 0:
        parser.error("specify a positive duration or a future target time")
    if not 0 <= args.spinner < len(SPINNERS):
        args.spinner = 0
    return args


@dataclass
class TimerClock:
    """Track a running or paused value against a monotonic timestamp."""

    value: float
    updated_at: float
    count_up: bool = False
    paused: bool = False

    def read(self, now):
        if self.paused:
            return self.value
        elapsed = now - self.updated_at
        return max(0, self.value + elapsed if self.count_up else self.value - elapsed)

    def toggle_pause(self, now):
        self.value = self.read(now)
        self.updated_at = now
        self.paused = not self.paused

    def adjust(self, seconds, now):
        self.value = max(0, self.read(now) + seconds)
        self.updated_at = now


def visible_width(text):
    return sum(
        2 if unicodedata.east_asian_width(char) in "WF" else 1
        for char in ANSI_ESCAPE.sub("", text)
        if char.isprintable() and not unicodedata.combining(char)
    )


class TimerOutput:
    def __init__(self, spinner, show_terminal):
        self.spinner = spinner
        self.terminal = show_terminal and sys.stdout.isatty()
        self.registry = TimerRegistry(SCRIPT_DIR)
        self.last_update = 0.0
        self.left_prompt = os.environ.get("LEFT_PROMPT_LINE", "").replace('"', "")
        self.right_prompt = os.environ.get("RIGHT_PROMPT_LINE", "").replace('"', "")

    def __enter__(self):
        if self.terminal:
            print("\033[?25l", end="", flush=True)
        return self

    def __exit__(self, *_):
        try:
            self.registry.publish(remove=True)
        finally:
            if self.terminal:
                print("\r\033[2K\033[?25h", end="", flush=True)

    def start_stage(self, message, target):
        self.registry.entry.message = message
        self.registry.entry.clock = ""
        self.set_target(target)

    def set_target(self, timestamp):
        self.registry.entry.target = (
            datetime.fromtimestamp(timestamp).strftime("%H:%M:%S")
            if timestamp is not None
            else ""
        )
        self.last_update = 0.0

    def update_status(self, label, frame):
        now = time.monotonic()
        entry = self.registry.entry
        if (
            entry.clock != label
            or entry.spinner != frame
            or now - self.last_update >= 1
        ):
            entry.clock = label
            entry.spinner = frame
            self.registry.publish()
            self.last_update = now

    def render(self, remaining, now, clock):
        seconds = int(remaining) if clock.count_up else math.ceil(remaining)
        label = str(timedelta(seconds=seconds))
        frame_count = len(self.spinner)
        frame_number = int((now - clock.updated_at) * frame_count)
        index = frame_number if clock.count_up else -frame_number
        frame = self.spinner[0 if clock.paused else index % frame_count]
        if self.terminal:
            terminal_label = f"{label} (paused)" if clock.paused else label
            left = self.left_prompt + terminal_label
            right = frame + self.right_prompt
            width = shutil.get_terminal_size().columns - 1
            padding = width - visible_width(left) - visible_width(right)
            line = f"{left}{' ' * padding}{right}" if padding >= 1 else terminal_label
            print(f"\r\033[2K{line}", end="", flush=True)
        self.update_status(label, frame)
        next_poll = now + TICK_INTERVAL
        if clock.paused:
            return next_poll
        next_frame = clock.updated_at + (frame_number + 1) / frame_count
        return min(next_poll, next_frame)

    def clear_line(self):
        if self.terminal:
            print("\r\033[2K", end="", flush=True)

    def info(self, message):
        if self.terminal:
            self.clear_line()
            print(message, flush=True)


@contextmanager
def terminal_input():
    fd = sys.stdin.fileno() if sys.stdin.isatty() else None
    foreground = False
    with suppress(OSError):
        foreground = fd is not None and os.tcgetpgrp(fd) == os.getpgrp()
    if not foreground:
        yield None
        return
    settings = termios.tcgetattr(fd)
    try:
        # Keep terminal signals enabled, including Ctrl-C.
        tty.setcbreak(fd)
        yield fd
    finally:
        termios.tcsetattr(fd, termios.TCSAFLUSH, settings)


@contextmanager
def desktop_shortcuts(enabled, registry):
    """Observe shortcuts only when i3 reports that this terminal is focused."""
    commands = SimpleQueue()
    listener = None
    try:
        if enabled and os.environ.get("DISPLAY") and os.environ.get("WINDOWID"):
            window_id = int(os.environ["WINDOWID"])
            import i3ipc
            from pynput import keyboard

            with closing(display.Display()) as x11:
                if not x11.has_extension("RECORD"):
                    raise RuntimeError("the X11 RECORD extension is unavailable")
            i3 = i3ipc.Connection(auto_reconnect=True)

            def on_press(key):
                char = getattr(key, "char", None)
                if char not in SHORTCUTS:
                    return
                try:
                    focused = i3.get_tree().find_focused()
                except (OSError, RuntimeError):
                    return
                if focused and focused.window == window_id and registry.frontmost():
                    commands.put(char)

            listener = keyboard.Listener(on_press=on_press)
            listener.start()
    except Exception as exc:
        print(f"Desktop timer shortcuts unavailable: {exc}", file=sys.stderr)
    try:
        yield commands
    finally:
        if listener is not None and listener.is_alive():
            listener.stop()
            listener.join(timeout=0.5)


class Controls:
    def __init__(self, fd, desktop_commands):
        self.fd = fd
        self.desktop_commands = desktop_commands

    def pending(self):
        if self.fd is not None and select.select([self.fd], [], [], 0)[0]:
            data = os.read(self.fd, 4096)
            # Discard terminal control sequences such as cursor keys.
            for char in ANSI_ESCAPE.sub("", data.decode(errors="ignore")):
                if char in SHORTCUTS:
                    yield char
        while True:
            try:
                command = self.desktop_commands.get_nowait()
            except Empty:
                return
            yield command


class EscapeAcknowledgement:
    """Temporarily route Escape to the timer instead of the focused X11 client."""

    def __enter__(self):
        self.acknowledged = False
        self.display = display.Display()
        try:
            self.root = self.display.screen().root
            self.keycode = self.display.keysym_to_keycode(XK.string_to_keysym("Escape"))
            if not self.keycode:
                raise RuntimeError("No Escape key is available in the X11 keymap")
            grab_error = error.CatchError()
            self.root.grab_key(
                self.keycode,
                X.AnyModifier,
                False,
                X.GrabModeAsync,
                X.GrabModeAsync,
                onerror=grab_error,
            )
            # GrabKey errors arrive asynchronously.
            self.display.sync()
            if grab_error.get_error() is not None:
                raise RuntimeError("Cannot reserve Escape for timer acknowledgement")
        except BaseException:
            self.display.close()
            raise
        return self

    def wait(self, timeout):
        deadline = time.monotonic() + timeout
        while not self.acknowledged:
            while self.display.pending_events():
                event = self.display.next_event()
                if event.type == X.KeyRelease and event.detail == self.keycode:
                    # Ignore synthetic releases while Escape is physically held.
                    keymap = self.display.query_keymap()
                    if not keymap[self.keycode // 8] & (1 << (self.keycode % 8)):
                        self.acknowledged = True
                        break
            remaining = deadline - time.monotonic()
            if self.acknowledged or remaining <= 0:
                break
            select.select([self.display], [], [], remaining)
        return self.acknowledged

    def __exit__(self, *_):
        try:
            self.root.ungrab_key(self.keycode, X.AnyModifier)
            self.display.ungrab_keyboard(X.CurrentTime)
            self.display.sync()
        finally:
            self.display.close()


def notify(message):
    for command in (
        ["notify-send", "--", message],
        [SCRIPT_DIR / "tts.sh", "--in-place", message],
    ):
        try:
            subprocess.Popen(command, stdin=subprocess.DEVNULL)
        except OSError as exc:
            print(f"Timer alert failed: {exc}", file=sys.stderr)


def create_tts_file(message, directory):
    path = Path(directory) / "speech.wav"
    subprocess.run(
        ["pico2wave", f"--wave={path}", "--lang=de-DE", "--", message],
        stdin=subprocess.DEVNULL,
        check=True,
        timeout=15,
    )
    with wave.open(str(path), "rb") as audio:
        return path, audio.getnframes() / audio.getframerate()


def play_alert_until_ack(message, path, acknowledgement, interrupted):
    # The helper and its audio player share a process group.
    process = subprocess.Popen(
        [SCRIPT_DIR / "timerMessage.sh", message, "--wave", path],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        start_new_session=True,
    )
    try:
        while process.poll() is None:
            if acknowledgement.wait(0.05) or interrupted():
                return True
        if process.returncode:
            raise subprocess.CalledProcessError(process.returncode, process.args)
        return False
    finally:
        if process.poll() is None:
            with suppress(ProcessLookupError):
                os.killpg(process.pid, signal.SIGTERM)
            try:
                process.wait(timeout=1)
            except subprocess.TimeoutExpired:
                with suppress(ProcessLookupError):
                    os.killpg(process.pid, signal.SIGKILL)
                process.wait()


def repeat_alert_until_ack(message, interval, interrupted):
    with (
        EscapeAcknowledgement() as acknowledgement,
        tempfile.TemporaryDirectory(prefix="timer-tts-") as directory,
    ):
        path, duration = create_tts_file(message, directory)
        while not acknowledgement.wait(0) and not interrupted():
            speech_ends = time.monotonic() + duration
            if play_alert_until_ack(message, path, acknowledgement, interrupted):
                return
            deadline = max(speech_ends, time.monotonic()) + interval
            while (remaining := deadline - time.monotonic()) > 0:
                if acknowledgement.wait(min(TICK_INTERVAL, remaining)) or interrupted():
                    return


def alert(message, args, output, interrupted):
    if not args.no_ack:
        try:
            output.info("Press Esc to acknowledge the alert.")
            repeat_alert_until_ack(message, args.ack_interval, interrupted)
            return
        except (
            OSError,
            RuntimeError,
            error.DisplayError,
            subprocess.SubprocessError,
            wave.Error,
            EOFError,
        ) as exc:
            print(f"Unable to repeat timer alert: {exc}", file=sys.stderr)
    notify(message)


class Timer:
    def __init__(self, args, output, controls):
        self.args = args
        self.output = output
        self.controls = controls
        self.clock = None

    def commands(self):
        for command in self.controls.pending():
            if command == "q":
                raise KeyboardInterrupt
            if command == "l":
                self.output.clear_line()
            else:
                yield command

    def skip_alert(self):
        return "s" in list(self.commands())

    def finish(self, message):
        message = message.strip() or DEFAULT_MESSAGE
        if self.args.no_ack:
            alert(message, self.args, self.output, self.skip_alert)
            return

        def interrupted():
            self.output.update_status("0:00:00", self.output.spinner[0])
            return self.skip_alert()

        with self.output.registry.alert_slot(interrupted) as acquired:
            if acquired:
                alert(message, self.args, self.output, interrupted)

    def stage(self, duration, message, *, count_up=False, target=None):
        wall_now = time.time()
        if target is not None:
            duration = max(0, target - wall_now)
        clock = self.clock = TimerClock(duration, time.monotonic(), count_up)
        finish_at = None if count_up else wall_now + duration
        self.output.start_stage(message, target if target is not None else finish_at)
        while True:
            now = time.monotonic()
            refresh_target = False
            for command in self.commands():
                if command == "s":
                    if not count_up:
                        return
                    clock.adjust(-clock.read(now), now)
                elif command == "p":
                    clock.toggle_pause(now)
                    refresh_target = True
                else:
                    clock.adjust(10 if command == "+" else -10, now)
                    refresh_target = True
            remaining = clock.read(now)
            if refresh_target and not count_up:
                self.output.set_target(
                    None if clock.paused else time.time() + remaining
                )
            wake_at = self.output.render(remaining, now, clock)
            if not count_up and remaining <= 0:
                self.finish(message)
                return
            if not (count_up or clock.paused):
                wake_at = min(wake_at, now + remaining)
            time.sleep(max(0, wake_at - time.monotonic()))

    def run(self):
        if not self.args.pomodoro:
            self.stage(
                self.args.duration,
                self.args.message,
                count_up=self.args.run,
                target=self.args.target,
            )
            return

        round_number = 1
        while True:
            message = f"Pomodoro #{round_number}"
            self.output.info(f"Starting {message}")
            self.stage(self.args.pomodoro_length * 60, message)
            if round_number % self.args.cycles == 0:
                self.output.info("Taking a long break.")
                self.stage(self.args.long_break * 60, "Long break")
            else:
                self.output.info("Taking a short break.")
                self.stage(self.args.short_break * 60, "Short break.")
            round_number += 1


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    args = parse_args(argv)
    try:
        if args.stop_all:
            TimerRegistry(SCRIPT_DIR).stop_all()
            return 0
        if args.silent:
            subprocess.Popen(
                [
                    sys.executable,
                    str(Path(__file__).absolute()),
                    *(arg for arg in argv if arg != "--silent"),
                ],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
            )
            return 0
        with (
            TimerOutput(SPINNERS[args.spinner], not args.polybar) as output,
            terminal_input() as fd,
            desktop_shortcuts(fd is None, output.registry) as commands,
        ):
            timer = Timer(args, output, Controls(fd, commands))
            try:
                timer.run()
            except KeyboardInterrupt:
                if args.pomodoro:
                    output.info("Pomodoro session ended.")
                elif timer.clock is not None:
                    value = timer.clock.read(time.monotonic())
                    output.info(
                        f"Counting interrupted at {timedelta(seconds=int(value))}!"
                    )
    except (OSError, OverflowError) as exc:
        print(f"Timer failed: {exc}", file=sys.stderr)
        return 1
    return 0


def terminate(signum, _frame):
    raise SystemExit(128 + signum)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, terminate)
    sys.exit(main())
