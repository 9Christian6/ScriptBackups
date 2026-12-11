"""Publish the active timers as one snapshot for Polybar."""

import fcntl
import hashlib
import json
import os
import shutil
import signal
import stat
import subprocess
import tempfile
import time
from contextlib import contextmanager, suppress
from dataclasses import asdict, dataclass
from pathlib import Path

SEPARATOR = "  |  "


def polybar_text(value):
    # Polybar interprets %{...} as formatting and mouse actions.
    return " ".join(value.split()).replace("%{", "% {")


def process_start(pid):
    try:
        # The command name may contain spaces and parentheses.
        fields = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
    except (FileNotFoundError, ProcessLookupError):
        return None
    return fields[19] if fields[0] != "Z" else None


def write_if_changed(path, text):
    try:
        if path.read_text(encoding="utf-8") == text:
            return
        mode = stat.S_IMODE(path.stat().st_mode)
    except FileNotFoundError:
        mode = 0o644
    with tempfile.NamedTemporaryFile(
        mode="w",
        encoding="utf-8",
        prefix=f".{path.name}-",
        dir=path.parent,
        delete=False,
    ) as file:
        temporary = Path(file.name)
        try:
            file.write(text)
            file.close()
            temporary.chmod(mode)
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


@dataclass
class TimerStatus:
    pid: int
    process_start: str
    started: int
    window_id: str
    clock: str = ""
    message: str = ""
    target: str = ""
    spinner: str = ""

    @property
    def title(self):
        return polybar_text(self.message) or f"Timer {self.pid}"


class TimerRegistry:
    def __init__(self, output_dir):
        self.output_dir = output_dir
        scope = hashlib.sha256(os.fsencode(output_dir.resolve())).hexdigest()[:16]
        runtime = os.environ.get("XDG_RUNTIME_DIR") or tempfile.gettempdir()
        self.directory = Path(runtime) / f"timers-{os.getuid()}-{scope}"
        self.directory.mkdir(mode=0o700, exist_ok=True)
        directory_stat = self.directory.lstat()
        if (
            not stat.S_ISDIR(directory_stat.st_mode)
            or directory_stat.st_uid != os.getuid()
            or stat.S_IMODE(directory_stat.st_mode) != 0o700
        ):
            raise PermissionError(
                f"Timer status directory must be private: {self.directory}"
            )
        self.state_path = self.directory / "active.json"
        self.polybar = shutil.which("polybar-msg")
        self.last_status = self.directory / "polybar.txt"
        self.last_send = 0.0
        pid = os.getpid()
        self.entry = TimerStatus(
            pid, process_start(pid), time.monotonic_ns(), os.environ.get("WINDOWID", "")
        )
        self.key = str(pid)

    def active(self):
        try:
            records = json.loads(self.state_path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            records = {}
        return {
            key: TimerStatus(**record)
            for key, record in records.items()
            if record["process_start"] is not None
            and process_start(record["pid"]) == record["process_start"]
        }

    def frontmost(self):
        same_window = [
            entry
            for entry in self.active().values()
            if entry.window_id == self.entry.window_id
        ]
        return (
            not same_window
            or max(same_window, key=lambda entry: entry.started).pid == self.entry.pid
        )

    def stop_all(self):
        for entry in self.active().values():
            with suppress(ProcessLookupError):
                fd = os.pidfd_open(entry.pid)
                try:
                    if process_start(entry.pid) == entry.process_start:
                        signal.pidfd_send_signal(fd, signal.SIGTERM)
                finally:
                    os.close(fd)

    def publish(self, *, remove=False):
        with (self.directory / "state.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            records = self.active()
            if remove:
                records.pop(self.key, None)
            else:
                records[self.key] = self.entry
            write_if_changed(
                self.state_path,
                json.dumps({key: asdict(entry) for key, entry in records.items()}),
            )
            entries = sorted(records.values(), key=lambda entry: entry.started)
            display = SEPARATOR.join(
                f"{entry.spinner} {entry.clock}" for entry in entries
            )
            messages = SEPARATOR.join(entry.title for entry in entries)
            targets = SEPARATOR.join(
                f"{entry.title} {entry.target}" for entry in entries if entry.target
            )
            write_if_changed(self.output_dir / "timeLeft", display + "\n")
            write_if_changed(self.output_dir / "timerMessage", messages + "\n")
            write_if_changed(self.output_dir / "timerEndTime", targets + "\n")
            self.send(display)

    def send(self, display):
        if not self.polybar:
            return
        try:
            previous = self.last_status.read_text(encoding="utf-8")
        except FileNotFoundError:
            previous = None
        now = time.monotonic()
        # Occasionally refresh unchanged output so a newly started bar gets the snapshot.
        if display == previous and now - self.last_send < 3:
            return
        try:
            result = subprocess.run(
                [self.polybar, "action", f"#timerIPC.send.{display}"],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=0.25,
                check=False,
            )
        except FileNotFoundError:
            self.polybar = None
        except subprocess.TimeoutExpired:
            return
        else:
            if result.returncode == 0 and display != previous:
                write_if_changed(self.last_status, display)
            self.last_send = now

    @contextmanager
    def alert_slot(self, interrupted):
        with (self.directory / "alert.lock").open("a") as lock:
            while not interrupted():
                try:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    time.sleep(0.1)
                else:
                    yield True
                    return
            yield False
