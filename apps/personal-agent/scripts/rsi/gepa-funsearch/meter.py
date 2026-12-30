"""Measure one Linux sandbox process tree. Keep the sampling process outside the measurement."""
import os
from pathlib import Path
import signal
import subprocess
import sys
import time


def sample(pid):
    path = Path("/proc", str(pid))
    try:
        with (path / "statm").open() as mem:
            rss = int(mem.read().split()[1]) * PAGE_KIB
        children = (path / "task" / str(pid) / "children").read_text().split()
    except (FileNotFoundError, ProcessLookupError):
        return 0
    return rss + sum(sample(child) for child in children)


def measure(runner, archive, source, deadline):
    proc = subprocess.Popen([sys.executable, "-B", runner, archive], stdin=source, start_new_session=True)
    try:
        while proc.poll() is None:
            if time.time_ns() // 1_000_000 >= deadline:
                raise TimeoutError("budget_exceeded")
            print("rss", sample(proc.pid), file=sys.stderr, flush=True)
            time.sleep(0.025)
        return proc.returncode
    finally:
        if proc.poll() is None:
            os.killpg(proc.pid, signal.SIGTERM)
            try:
                proc.wait(timeout=1)
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid, signal.SIGKILL)
                proc.wait()


if __name__ == "__main__":

    PAGE_KIB = os.sysconf("SC_PAGE_SIZE") // 1024
    mode, archive, deadline = sys.argv[1:]
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))
    folder = Path(__file__).resolve().parent
    runner = folder / "stream.py"
    if mode in ("dev45", "multi"):
        runner = folder.parent / "validation" / "sandbox.py"
    elif mode != "stream":
        raise ValueError("unknown_runner")
    with (Path(".artifacts/rsi-multi/payload.bin").open("rb") if mode == "multi" else sys.stdin.buffer) as source:
        sys.exit(measure(runner, archive, source, int(deadline)))
