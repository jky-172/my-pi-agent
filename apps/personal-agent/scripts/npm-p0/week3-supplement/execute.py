"""Run an allowlisted probe in fresh Linux namespaces, never a package script on the host."""
from concurrent.futures import ThreadPoolExecutor
import contextlib
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
from threading import Lock
import tempfile
import time

from cache_inputs import OUT, ROOT, cache, dependencies, encode, private, save, selection
from materials import HERE
from case import CHECKS, ENV, ESM
from trial import TREE_ONLY
from isolate import execute, runtime

WRITE = Lock()


def blob(data):
    key = hashlib.sha256(data).hexdigest()
    with WRITE:
        save(OUT/"blobs"/key, data)
    return key


def command(c):
    site = c["metadata"]["before"]["matches"][0]
    location = {k: site[k] for k in ("path", "line", "column", "expression", "digest")}
    if c.get("mode") == "ts":
        # Use the declared build project's exclusions when it extends the root config.
        config = "tsconfig.build.json" if c["id"] == "s0333" else "tsconfig.json"
        params = json.dumps(dict(**location, package=c["package"], config=config,
                                 compiler=c["metadata"]["before"]["compiler"]))
        return [*ESM, (HERE / "compile.mjs.txt").read_text(encoding="utf8"), params]
    params = json.dumps(dict(**location, package=c["package"]))
    return [*ESM, (HERE / "replay.mjs.txt").read_text(encoding="utf8"), params]


def run(root, c, pair, args, label):
    side = label[0]
    archive = ROOT / (c["id"] + side + ".zip")
    data = archive.read_bytes()
    if hashlib.sha256(data).hexdigest() != pair["before" if side=="A" else "after"]["archive"]:
        raise ValueError("archive drift")
    sha = c["sha" if side == "A" else "upgrade"]
    evidence = root / "evidence"
    deadline = time.monotonic() + 600
    with tempfile.TemporaryDirectory(dir=root) as temp:
        dest = Path(temp) / "project"
        files = json.loads(subprocess.check_output(
            ["python3", "-I", str(HERE.parent / "source.py"), str(dest), c["repo"], sha], input=data))
        if any(name.startswith("node_modules/") or name.endswith(".npmrc") for name in files):
            raise ValueError("project configuration")
        if files["package-lock.json"] != pair["before" if side=="A" else "after"]["lock"]:
            raise ValueError("lock drift")
        (dest / "node_modules").mkdir()
        (dest / "node_modules").chmod(0o777)
        results = {}
        for phase, cmd in [("install", CHECKS["install"]), ("tree", TREE_ONLY), ("check", args)]:
            result = execute(evidence, label, phase, cmd, dest, deadline=deadline)
            # Keep even empty diagnostics as addressable receipts.
            results[phase] = dict(exit=result.returncode, log=blob(encode(dict(
                phase=phase, exit=result.returncode, stdout=result.stdout.decode(errors="replace"),
                sha256=hashlib.sha256(result.stdout).hexdigest()))))
            if not result.returncode and phase == "tree":
                version = json.loads(result.stdout)["installed"]["node_modules/" + c["package"]]
                if version != c["from" if side == "A" else "to"]:
                    raise ValueError("installed version")
                results["version"] = version
            if result.returncode:
                break
        return results


def trial(c):
    case = c["id"]
    path = OUT / "runs" / (case + ".json")
    if path.exists():
        return "recorded"
    pair = c["metadata"]
    args = command(c)
    try:
        files = dependencies(c)
    except ValueError:
        return "unsupported_source"
    for sri in files:
        target = cache(sri)
        if not target.exists():
            return "prefetch_gap"
        algo = sri.split("-")[0]
        if hashlib.new(algo, target.read_bytes()).hexdigest() != "".join(target.parts[-3:]):
            raise ValueError("cache drift")
    with tempfile.TemporaryDirectory(dir=Path.cwd()) as tmp:
        root = Path(tmp)
        (root / "evidence/logs").mkdir(parents=True)
        env = runtime(root)
        for phase, cmd in ENV.items():
            result = execute(root/"evidence", "env", phase, cmd)
            result.check_returncode()
            if phase == "npm" and result.stdout.strip() != b"10.8.2":
                raise ValueError("npm drift")
            env[phase] = result.stdout.decode()
        receipt = dict(caseId=case, pair=blob(encode(c)), environment=blob(encode(env)),
                       commands=blob(encode(dict(install=CHECKS["install"], tree=TREE_ONLY, check=args))),
                       rounds=[run(root, c, pair, args, key) for key in ("A1", "B1", "A2", "B2")],
                       runs=blob((root/"evidence/runs.jsonl").read_bytes()))
        save(path, encode(receipt))
        return "done"


def main():
    private()
    rows = selection(sys.argv[1:])
    with contextlib.redirect_stdout(io.StringIO()), ThreadPoolExecutor(2) as pool:
        jobs = [(row["id"], pool.submit(trial, row)) for row in rows]
        for case, job in jobs:
            print(case, job.result(), file=sys.__stdout__, flush=True)


if __name__ == "__main__":
    main()
