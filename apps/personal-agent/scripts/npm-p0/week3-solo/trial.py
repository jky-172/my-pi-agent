"""Run an allowlisted probe in fresh Linux namespaces, never a package script on the host."""
from concurrent.futures import ThreadPoolExecutor
import contextlib
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time

from deps import HERE, OUT, ROOT, cache, candidates, dependencies, encode, private, save
from stage import blob
from case import CHECKS, ENV, ESM, TREE
from isolate import execute, runtime
from prepare import digest

TSC = ["node_modules/typescript/bin/tsc", "--noEmit", "--pretty", "false"]
TREE_ONLY = [*ESM, TREE.replace("import.meta.resolve('glob')", "'lock inventory'")]
PROBES = {
    "simple-git": 'import git from "simple-git"; assert.equal(typeof git,"function")',
    "csv-parse": 'const CSV=require("csv-parse/sync");assert.deepEqual(CSV.parse("a,b"),[["a","b"]])',
    "eslint-plugin-github": 'const plugin=require("eslint-plugin-github");assert.ok(plugin.configs.recommended)',
    "fast-check": 'import * as fc from "fast-check";fc.assert(fc.property(fc.integer(),n=>Number.isInteger(n)),{seed:1})',
    "@octokit/graphql": 'import octokit from "@octokit/graphql";assert.equal(typeof octokit.graphql.defaults,"function")',
    "@octokit/auth-app": 'import {createAppAuth} from "@octokit/auth-app";assert.equal(typeof createAppAuth,"function")',
    "rss-parser": 'const Parser=require("rss-parser");assert.equal(typeof new Parser().parseURL,"function")',
    "cross-env": 'const fs=require("node:fs");assert.ok(fs.existsSync("node_modules/.bin/cross-env"))',
    "eslint-plugin-security": 'assert.ok(require("eslint-plugin-security").rules)',
    "@google-cloud/pubsub": 'import {PubSub} from "@google-cloud/pubsub";assert.equal(typeof PubSub,"function")',
    "@sendgrid/mail": 'import sgMail from "@sendgrid/mail";assert.equal(typeof sgMail.send,"function")',
    "jimp": 'const Jimp=require("jimp");assert.equal(typeof Jimp.read,"function")',
}


def command(c, pair):
    a, b = pair["compiler"]
    if c["check"] == "tsconfig.json" and a and a == b:
        return TSC
    body = PROBES.get(c["package"])
    if c["id"] == "r1-47":
        body = 'const {createAppAuth}=require("@octokit/auth-app");assert.equal(typeof createAppAuth,"function")'
    if c["id"] == "r1-79":
        body = 'import Parser from "rss-parser";assert.equal(typeof new Parser().parseURL,"function")'
    if not body:
        return None
    return [*ESM, 'import assert from "node:assert/strict";import {createRequire} from "node:module";'
            'const require=createRequire("/case/package.json");' + body + ';console.log("checked")']


def run(root, c, pair, args, label):
    side = label[0]
    archive = ROOT / (c["id"] + side + ".zip")
    data = archive.read_bytes()
    if hashlib.sha256(data).hexdigest() != pair[side.lower()]:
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
        if files["package-lock.json"] != c["oldLock" if side == "A" else "targetLock"]:
            raise ValueError("lock drift")
        (dest / "node_modules").mkdir()
        (dest / "node_modules").chmod(0o777)
        results = {}
        for phase, cmd in [("install", CHECKS["install"]), ("tree", TREE_ONLY), ("check", args)]:
            result = execute(evidence, label, phase, cmd, dest, deadline=deadline)
            # Empty successful tsc output still needs a nonempty, addressable receipt.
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
    pair = json.loads((OUT / "pairs" / (case + ".json")).read_bytes())
    args = command(c, pair)
    if not args:
        return "no_probe"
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
        receipt = dict(caseId=case, pair=digest(OUT / "pairs" / (case+".json")), environment=blob(encode(env)),
                       commands=blob(encode(dict(install=CHECKS["install"], tree=TREE_ONLY, check=args))),
                       rounds=[run(root, c, pair, args, key) for key in ("A1", "B1", "A2", "B2")],
                       runs=blob((root/"evidence/runs.jsonl").read_bytes()))
        save(path, encode(receipt))
        return "done"


def main():
    private()
    if sys.argv[1:] == ["smoke"]:
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as temp:
            root = Path(temp)
            runtime(root)
            (root/"evidence/logs").mkdir(parents=True)
            for name, cmd in ENV.items():
                result = execute(root/"evidence", "env", name, cmd)
                result.check_returncode()
                print(result.stdout[:170])
        return
    if sys.argv[1:2] != ["run"]:
        raise SystemExit("expected smoke or run [registered IDs]")
    selected = set(sys.argv[2:])
    if selected - {c["id"] for c in candidates()}:
        raise SystemExit("unregistered ID")
    # The sandbox writes raw output to disk. Only report aggregate operational states here.
    counts = {}
    with contextlib.redirect_stdout(io.StringIO()), ThreadPoolExecutor(2) as pool:
        jobs = [pool.submit(trial, c) for c in candidates() if (not selected or c["id"] in selected)
                and (OUT/"pairs"/(c["id"]+".json")).exists()]
        for job in jobs:
            try:
                status = job.result()
            except (ValueError, KeyError, OSError, subprocess.SubprocessError) as e:
                status = type(e).__name__ + ":" + str(e)[:64]
            counts[status] = counts.get(status, 0) + 1
    print(counts)


if __name__ == "__main__":
    main()
