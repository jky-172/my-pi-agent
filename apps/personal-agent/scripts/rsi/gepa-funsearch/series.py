"""One GEPA drill owns the read-only files. Each rule still gets new pipes, bwrap, seccomp and Node."""
from contextlib import contextmanager
import hashlib
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import threading
import time

import meter
from stream import receive, restrict_process, runtime, sandbox_command


def emit(line):
    # Serialize RSS samples with the data stream so a late sample cannot settle the next rule.
    with output:
        sys.stdout.buffer.write(line)
        sys.stdout.buffer.flush()


@contextmanager
def measured(deadline):
    remaining = deadline / 1000 - time.time()
    if remaining <= 0:
        raise TimeoutError("budget_exceeded")
    signal.setitimer(signal.ITIMER_REAL, min(remaining, 300))
    stopped = threading.Event()

    def observe():
        while True:
            emit(b"rss %d\n" % meter.sample(os.getpid()))
            if stopped.wait(0.025):
                return

    monitor = threading.Thread(target=observe, daemon=True)
    monitor.start()
    try:
        yield
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        stopped.set()
        monitor.join()


def run_rule(binary, worker):
    with tempfile.TemporaryFile() as rules:
        cmd = sandbox_command(binary, worker, b"multi", rules)
        proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                env={"PATH": "/usr/bin:/bin"}, pass_fds=(rules.fileno(),),
                                start_new_session=True)
        try:
            # A blank frame closes only this sandbox's input. It never inherits the series pipe.
            while True:
                line = sys.stdin.buffer.readline()
                if not line:
                    raise EOFError("interrupted_rule")
                if line == b"\n":
                    proc.stdin.close()
                else:
                    proc.stdin.write(line)
                    proc.stdin.flush()
                receipt = proc.stdout.readline(4 * 1024 * 1024 + 1)
                if not receipt.endswith(b"\n"):
                    raise ValueError("invalid_receipt")
                emit(b"reply " + receipt)
                if line == b"\n":
                    break
            if proc.stdout.read(1) or proc.wait():
                raise ValueError("invalid_exit")
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()
            proc.stdin.close()
            proc.stdout.close()


def run(archive, digest, deadline):
    restrict_process()
    with tempfile.TemporaryDirectory(prefix="gepa-") as tmp:
        binary = Path(tmp) / "node"
        worker = Path(tmp) / "worker.cjs"
        index = 0
        while True:
            with measured(deadline):
                if index == 0:
                    if receive(worker) != b"multi":
                        raise ValueError("invalid_dataset")
                    with worker.open("rb") as source:
                        if hashlib.file_digest(source, "sha256").hexdigest() != digest:
                            raise ValueError("worker_drift")
                    runtime(archive, binary)
                    emit(b"ready %d %d\n" % (binary.stat().st_size, worker.stat().st_size))
                run_rule(binary, worker)
            index += 1
            emit(b"done %d\n" % index)
            line = sys.stdin.buffer.readline(32)
            if not line:
                return
            deadline = int(line)


def stop(*_):
    raise TimeoutError("interrupted")


if __name__ == "__main__":
    output = threading.Lock()
    meter.PAGE_KIB = os.sysconf("SC_PAGE_SIZE") // 1024
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGALRM, stop)
    run(sys.argv[1], sys.argv[2], int(sys.argv[3]))
