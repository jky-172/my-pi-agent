"""Detach one pinned trial from its caller. An orphaned admission is never resubmitted."""
import contextlib
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

from ab_inputs import ROOTS, prepare
from ab_worker import persist, trial
from isolate import execute
from prepare import NODE
from prefetch import private
from python_case import PROJECT, prepare as prepare_python

HERE = Path(__file__).resolve()


def record(directory, event, **data):
    with (directory / "events").open("a") as stream:
        print(json.dumps(dict(event=event, at=time.time_ns() // 1000000, **data)), file=stream, flush=True)
        os.fsync(stream.fileno())


def observe(directory, label):
    # Match a live Node by the device + inode of this trial's read-only bind, not by process name alone.
    for project in directory.glob("tmp*/" + label[0]):
        for entry in Path("/proc").glob("[0-9]*"):
            try:
                # npm replaces its comm with 'npm ci'. Verify the actual binary instead.
                if not (entry / "exe").samefile(project.parent / NODE / "bin/node"):
                    continue
                if not (entry / "root/case").samefile(project):
                    continue
                ticks = int((entry / "stat").read_text().rsplit(")", 1)[1].split()[19])
                return dict(pid=int(entry.name), startTicks=ticks, at=time.time_ns() // 1000000,
                            boot=Path("/proc/sys/kernel/random/boot_id").read_text().strip())
            except OSError:
                continue
    return None


def work(directory, request, executor):
    def phase(out, label, step, args, project, *, deadline):
        record(directory, "phase", phase=step)
        result = executor(out, label, step, args, project, deadline=deadline)
        record(directory, "exit", phase=step, code=result.returncode)
        return result

    persist(directory, "started", request)
    record(directory, "start", worker=os.getpid())
    with tempfile.TemporaryDirectory(dir=directory) as tmp, contextlib.redirect_stdout(io.StringIO()):
        builder = prepare_python if request[0] == PROJECT else prepare
        receipt = trial(Path(tmp), *request, execute_phase=phase, prepare_plan=builder)
    record(directory, "finish", rows=len(receipt["rows"]))
    persist(directory, "receipt", receipt)


def accept(op, name, label, digest, run_id, *, executor=execute, script=HERE):
    tasks = ["close-" + name]
    if name == "js-wacz":
        tasks.append("flight-js-wacz")
    if (op not in ("work", "query", "submit", "audit") or (name not in ROOTS and name != PROJECT)
            or label not in ("A1", "B1", "A2", "B2") or len(digest) != 64
            or all(hashlib.sha256(f"{task}/{digest}/{label}".encode()).hexdigest() != run_id for task in tasks)):
        raise ValueError("invalid job")
    if (name == "checkout") != (script != HERE):
        raise ValueError("cache policy mismatch")
    private()
    if hashlib.sha256(Path(name + ".plan").read_bytes()).hexdigest() != digest:
        raise ValueError("unsealed input")
    directory = Path.cwd() / "jobs" / run_id
    directory.mkdir(parents=True, exist_ok=True)
    request = [name, label, digest, run_id]
    unit = "npm-p0-" + run_id
    marker = directory / "accepted"
    receipt = directory / "receipt"
    with (directory / "guard").open("a") as guard:
        flags = fcntl.LOCK_EX if op == "work" else fcntl.LOCK_EX | fcntl.LOCK_NB
        try:
            fcntl.flock(guard, flags)
        except BlockingIOError:
            return dict(kind="running", active=observe(directory, label))
        if marker.exists():
            if json.loads(marker.read_bytes()) != request:
                return dict(kind="unknown")
            if receipt.exists():
                if op == "audit":
                    return dict(runId=run_id, events=[json.loads(line) for line in
                                                      (directory / "events").read_text().splitlines()])
                return dict(kind="done", receipt=json.loads(receipt.read_bytes()))
            if (directory / "started").exists():
                return dict(kind="unknown")
            if op == "work":
                work(directory, request, executor)
                return
            live = subprocess.run(["systemctl", "is-active", "--quiet", unit]).returncode == 0
            return dict(kind="running" if live else "unknown")
        if receipt.exists() or (directory / "started").exists() or op != "submit":
            return dict(kind="absent" if op == "query" and not receipt.exists()
                        and not (directory / "started").exists() else "unknown")
        persist(directory, "accepted", request)
        record(directory, "accepted")
        subprocess.run(["systemd-run", "--quiet", "--collect", "--service-type=exec", "--unit=" + unit,
                        "-p", "RuntimeMaxSec=630", "/usr/bin/python3", "-B", str(script), "work", *request],
                       env={"PATH": "/usr/bin:/bin"}, check=True)
        return dict(kind="running")


if __name__ == "__main__":
    print(json.dumps(accept(*sys.argv[1:])))
