#!/usr/bin/env /home/christian/Opt/PythonEnvs/myVirtualEnv/bin/python3

import re
import sys
import time
import psutil
from pathlib import Path

BAT_PATH = Path("/sys/class/power_supply/BAT0")


def read_shell_value(path: Path) -> str:
    """Read a value while matching command substitution's trailing-newline behavior."""
    try:
        with path.open("r", encoding="utf-8", newline="") as file:
            return file.read().rstrip("\n")
    except (OSError, UnicodeError):
        return ""


def main() -> int:
    if not BAT_PATH.is_dir():
        sys.stdout.write(" BAT?")
        return 0

    status = read_shell_value(BAT_PATH / "status")
    capacity_raw = read_shell_value(BAT_PATH / "capacity")

    if re.fullmatch(r"[0-9]+", capacity_raw):
        capacity = int(capacity_raw, 10)
    else:
        capacity = 0

    icons = ["", "", "", "", ""]
    frame_index = (time.time_ns() // 1_000_000_000) % len(icons)

    if capacity <= 20:
        icon = ""
    elif capacity <= 40:
        icon = ""
    elif capacity <= 60:
        icon = ""
    elif capacity <= 80:
        icon = ""
    else:
        icon = ""

    if capacity >= 70:
        color = "#00ff00"
    elif capacity >= 30:
        color = "#ffcc00"
    else:
        color = "#ff3333"

    battery = psutil.sensors_battery()

    if status == "Charging":
        icon = icons[frame_index]
    elif status in ("Full", "Unknown") and battery.power_plugged:
        icon = ""
    elif status in ("Full", "Unknown"):
        icon = ""
    elif status not in ("Discharging", "Not charging"):
        sys.stdout.write(" ?%")
        return 0

    sys.stdout.write(
        f"%{{F{color}}}{icon}%{{F-}}  %{{F#ffffff}}{capacity}%%{{F-}}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

