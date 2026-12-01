#!/home/christian/Opt/PythonEnvs/myVirtualEnv/bin/python3
"""Show the five busiest commands, grouped across their processes.

CPU percentages are measured over each refresh interval and normalized to all
logical CPUs: 100% means the entire machine's CPU capacity is busy.
Requires psutil in the Python environment used to run this script.
"""

import argparse
from collections import defaultdict
import math
import sys
import time

import psutil


def snapshot():
    """Key by PID and creation time so reused PIDs cannot corrupt a sample."""
    processes = {}
    for process in psutil.process_iter():
        try:
            with process.oneshot():
                times = process.cpu_times()
                processes[(process.pid, process.create_time())] = (
                    process.name(), times.user + times.system
                )
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            continue
    return processes


def busiest_commands(previous, current, elapsed, cpu_count):
    usage = defaultdict(float)
    for identity, (name, cpu_time) in current.items():
        usage[name] += 0.0
        if identity in previous:
            delta = max(0.0, cpu_time - previous[identity][1])
            usage[name] += 100.0 * delta / (elapsed * cpu_count)
    return sorted(usage.items(), key=lambda item: (-item[1], item[0]))[:5]


def positive_interval(value):
    interval = float(value)
    if not math.isfinite(interval) or interval <= 0:
        raise argparse.ArgumentTypeError("interval must be a positive, finite number")
    return interval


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
    cpu_count = psutil.cpu_count(logical=True) or 1
    previous = snapshot()
    previous_time = time.monotonic()
    while True:
        time.sleep(args.interval)
        current = snapshot()
        current_time = time.monotonic()
        rows = busiest_commands(
            previous, current, current_time - previous_time, cpu_count
        )
        if sys.stdout.isatty() and not args.once:
            print("\033[2J\033[H", end="")
        print(f"CPU usage (% of total capacity, {cpu_count} logical CPUs)")
        print(f"{'COMMAND':<32} {'CPU %':>8}")
        for name, percent in rows:
            print(f"{name:<32} {percent:>8.2f}")
        print(flush=True)
        if args.once:
            return
        previous, previous_time = current, current_time


if __name__ == "__main__":
    try:
        main()
    except (KeyboardInterrupt, BrokenPipeError):
        pass
