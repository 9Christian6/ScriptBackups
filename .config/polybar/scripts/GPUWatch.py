#!/home/christian/Opt/PythonEnvs/myVirtualEnv/bin/python3
"""Show the five busiest commands on NVIDIA GPU 0 using nvidia-smi.

GPU % is the sum of reported streaming multiprocessor utilization for
each command's processes. A dash indicates missing readings. VRAM is
the sum of reported framebuffer memory use in MiB.
"""

import argparse
import math
from pathlib import Path
import subprocess
import sys
import time


def positive_interval(value):
    interval = float(value)
    if not math.isfinite(interval) or interval <= 0:
        raise argparse.ArgumentTypeError("interval must be a positive, finite number")
    return interval


def command_name(pid, reported_name):
    # pmon truncates command lines. Use the same process names as CPUWatch.
    try:
        return Path(f"/proc/{pid}/comm").read_text(errors="replace").strip()
    except OSError:
        return reported_name


def busiest_commands(output):
    lines = output.splitlines()
    for line in lines:
        if line.startswith("# gpu"):
            columns = line[1:].split()
            pid_column, gpu_column, vram_column = (
                columns.index(field) for field in ("pid", "sm", "fb")
            )
            break
    else:
        raise ValueError("nvidia-smi did not report process statistics")

    commands = {}
    for line in lines:
        if not line.strip() or line.startswith("#"):
            continue
        fields = line.split(maxsplit=len(columns) - 1)
        pid = fields[pid_column]
        if not pid.isdecimal():
            continue
        name = command_name(pid, fields[-1])
        gpu, vram = commands.get(name, (None, None))
        if fields[gpu_column] != "-":
            gpu = (gpu or 0) + int(fields[gpu_column])
        if fields[vram_column] != "-":
            vram = (vram or 0) + int(fields[vram_column])
        commands[name] = (gpu, vram)

    # Use VRAM to rank commands without a utilization reading.
    return sorted(
        commands.items(),
        key=lambda item: (-(item[1][0] or 0), -(item[1][1] or 0), item[0]),
    )[:5]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "-i", "--interval", type=positive_interval, default=1.0,
        help="seconds between updates (default: 1)",
    )
    parser.add_argument(
        "--once", action="store_true", help="print one sample and exit",
    )
    args = parser.parse_args()

    while True:
        try:
            sample = subprocess.run(
                ["nvidia-smi", "pmon", "-i", "0", "-s", "um", "-c", "1"],
                capture_output=True, text=True, timeout=5,
            )
            if sample.returncode:
                raise ValueError(
                    sample.stderr.strip() or sample.stdout.strip()
                    or f"nvidia-smi exited with status {sample.returncode}"
                )
            rows = busiest_commands(sample.stdout)
        except (OSError, ValueError, subprocess.TimeoutExpired) as error:
            print(f"GPUWatch: {error}", file=sys.stderr)
            return 1

        if sys.stdout.isatty() and not args.once:
            print("\033[2J\033[H", end="")
        print(f"{'COMMAND':<32} {'GPU %':>8} {'VRAM MiB':>10}")
        for name, (gpu, vram) in rows:
            gpu_display = str(gpu) if gpu is not None else "-"
            vram_display = str(vram) if vram is not None else "-"
            print(f"{name:<32} {gpu_display:>8} {vram_display:>10}")
        print(flush=True)
        if args.once:
            return 0
        time.sleep(args.interval)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (KeyboardInterrupt, BrokenPipeError):
        pass
