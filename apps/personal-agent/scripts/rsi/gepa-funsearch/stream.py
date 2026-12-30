"""Stream a trusted worker into a fresh Linux sandbox. Only its stdin carries public cases."""
import hashlib
import os
from pathlib import Path
import resource
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "validation"))
from sandbox import LIBS, NODE, NODE_SHA, child_filter


def runtime(archive, binary):
    with open(archive, "rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != NODE_SHA:
            raise ValueError("runtime_drift")
        stream.seek(0)
        with tarfile.open(fileobj=stream, mode="r:xz") as tar:
            for entry in tar:
                if entry.name == NODE + "/bin/node" and entry.isfile():
                    with tar.extractfile(entry) as source, binary.open("xb") as out:
                        shutil.copyfileobj(source, out)
                    binary.chmod(0o555)
                    return
    raise ValueError("missing_runtime")


def receive(worker):
    # Read exactly the worker frame. The sandbox inherits the same fd starting at the policy line.
    with os.fdopen(0, "rb", buffering=0, closefd=False) as stream, worker.open("xb") as out:
        length, dataset = stream.readline(32).split()
        size = int(length)
        if dataset not in (b"dev45", b"human45", b"multi"):
            raise ValueError("unknown_dataset")
        if not 0 < size <= 16 * 1024**2:
            raise ValueError("worker_size")
        while size:
            block = stream.read(min(65536, size))
            if not block:
                raise EOFError("worker_truncated")
            out.write(block)
            size -= len(block)
    worker.chmod(0o444)
    return dataset


def sandbox_command(binary, worker, dataset, rules):
    child_filter(rules)
    cmd = ["/usr/bin/bwrap", "--unshare-all", "--unshare-user", "--disable-userns", "--die-with-parent",
           "--new-session", "--uid", "65534", "--gid", "65534", "--cap-drop", "ALL",
           "--clearenv", "--ro-bind", str(binary), "/node", "--ro-bind", str(worker), "/worker.cjs"]
    for lib in LIBS:
        cmd.extend(["--ro-bind", str(lib.resolve()), str(lib)])
    cmd.extend(["--remount-ro", "/", "--seccomp", str(rules.fileno()), "--", "/node"])
    if dataset == b"dev45":
        # Parallel collectors consume the same CPU allowance as the large-project checker.
        cmd.extend(["--expose-gc", "--single-threaded", "--no-parallel-scavenge",
                    "--no-parallel-marking", "--no-parallel-compaction", "--no-parallel-pointer-update",
                    "--max-old-space-size=344", "--max-semi-space-size=4"])
    elif dataset == b"human45":
        # One shared compiler per project. Keep a single V8 helper for compilation and collection.
        cmd.extend(["--expose-gc", "--v8-pool-size=1", "--max-old-space-size=344", "--max-semi-space-size=8"])
    else:
        # Short sessions share one deadline. Let V8 collect unreachable projects on demand.
        cmd.extend(["--max-old-space-size=256", "--max-semi-space-size=16"])
    cmd.append("/worker.cjs")
    return cmd


def restrict_process():
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_CPU, (300, 300))
    resource.setrlimit(resource.RLIMIT_AS, (2 * 1024**3, 2 * 1024**3))


def run(archive):
    with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryFile() as rules:
        binary = Path(tmp) / "node"
        worker = Path(tmp) / "worker.cjs"
        dataset = receive(worker)
        runtime(archive, binary)
        print("disk", binary.stat().st_size, worker.stat().st_size, file=sys.stderr, flush=True)
        cmd = sandbox_command(binary, worker, dataset, rules)
        restrict_process()
        result = subprocess.run(cmd, env={"PATH": "/usr/bin:/bin"},
                                pass_fds=(rules.fileno(),), timeout=300)
        if result.returncode:
            print("worker_exit", result.returncode, file=sys.stderr, flush=True)
            raise SystemExit(1)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))
    run(sys.argv[1])
