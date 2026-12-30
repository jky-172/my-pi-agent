"""Single-host executor. A durable start marker without a receipt never permits a retry."""
import contextlib
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

from ab_inputs import encode, prepare, ROOTS
from isolate import execute
from prefetch import private


def persist(directory, name, data):
    with tempfile.NamedTemporaryFile(dir=directory) as out:
        out.write(encode(data))
        out.flush()
        os.fsync(out.fileno())
        (directory / name).hardlink_to(out.name)
        fd = os.open(directory, os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


def trial(root, name, label, digest, run_id, execute_phase=execute, prepare_plan=prepare):
    started = time.monotonic()
    deadline = started + 600
    out = root / "evidence"
    issue = None
    size = None
    try:
        plan = prepare_plan(root, name, deadline)
        if hashlib.sha256(encode(plan)).hexdigest() != digest:
            raise ValueError("plan drift")
        project = root / label[0]
        modules = project / "node_modules"
        modules.mkdir()
        modules.chmod(0o777)
        for phase, args in plan["commands"].items():
            result = execute_phase(out, label, phase, args, project, deadline=deadline)
            if result.returncode and phase in ("install", "tree"):
                break
        size = int(subprocess.check_output(["du", "-sb", project]).split()[0])
    except (subprocess.TimeoutExpired, TimeoutError):
        issue = "timeout"
    except (ValueError, OSError, subprocess.CalledProcessError) as exc:
        issue = type(exc).__name__
    rows = []
    if (out / "runs.jsonl").exists():
        for line in (out / "runs.jsonl").read_text().splitlines():
            row = json.loads(line)
            log = (out / row["log"]).read_bytes()
            if row["phase"] == "generate":
                # Same bytes are already in the sealed B lock.
                log = b""
            if len(log) > 800000 or re.search(rb"Bearer |gh[pousr]_|/mnt/|/home/|/root/|/var/tmp/|AUTH_TOKEN=", log):
                issue = "unsafe_log"
                break
            rows.append(dict(**row, text=log.decode()))
    return dict(runId=run_id, input=digest, projectId=name, label=label, issue=issue, rows=rows,
                diskBytes=size, elapsedMs=round((time.monotonic() - started) * 1000))


def accept(op, name, label, digest, run_id):
    if (op not in ("query", "submit") or name not in ROOTS or label not in ("A1", "A2", "B1", "B2")
            or not re.fullmatch("[a-f0-9]{64}", digest) or not re.fullmatch("[a-f0-9]{64}", run_id)):
        raise ValueError("invalid job")
    if hashlib.sha256(f"ab-{name}/{digest}/{label}".encode()).hexdigest() != run_id:
        raise ValueError("invalid run identity")
    private()
    directory = Path.cwd() / "jobs" / run_id
    directory.mkdir(parents=True, exist_ok=True)
    request = [name, label, digest, run_id]
    with (directory / "guard").open("a") as guard:
        try:
            fcntl.flock(guard, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return dict(kind="running")
        marker = directory / "started"
        result = directory / "receipt"
        if marker.exists():
            if json.loads(marker.read_bytes()) != request or not result.exists():
                return dict(kind="unknown")
            return dict(kind="done", receipt=json.loads(result.read_bytes()))
        if result.exists():
            return dict(kind="unknown")
        if op == "query":
            return dict(kind="absent")
        persist(directory, "started", request)
        with tempfile.TemporaryDirectory(dir=directory) as tmp, contextlib.redirect_stdout(io.StringIO()):
            data = trial(Path(tmp), name, label, digest, run_id)
        persist(directory, "receipt", data)
        return dict(kind="done", receipt=data)


if __name__ == "__main__":
    print(json.dumps(accept(*sys.argv[1:])))
