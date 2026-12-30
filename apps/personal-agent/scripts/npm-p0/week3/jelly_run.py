"""Run each locator under the same resource limits. Client files are read-only data."""
import hashlib
import json
from pathlib import Path
import shutil
import sys
import tarfile
import tempfile
import time

from jelly_stage import APP, DATA, NODE, NODE_SHA, PLAN, LOCK, STAGE, private, sources
from case import CHECKS, ENV
import isolate
from prepare import digest

PROBE = """process.on('exit', () => {
  console.log('METRICS ' + JSON.stringify({node:process.version, peakKiB:process.resourceUsage().maxRSS}));
});
"""
LOCAL = """import fs from 'node:fs';
import {scanClient} from './src/analysis/call-index.ts';
const [entry, member, snapshot, ...paths] = process.argv.slice(2);
const read = path => fs.readFileSync('/case/client/' + path, 'utf8');
const files = paths.map(file => ({file, source:read(file)}));
const scan = scanClient(entry, {files, snapshot, manifest:read('package.json'), gaps:[]});
const calls = scan.locations.filter(p => p.kind === 'call' && p.entry === entry &&
  (p.exportName === '*' || p.exportName === 'default') && p.members.length === 1 &&
  p.members[0] === member).map(({file, line, column}) => ({file, line, column}));
console.log('CALLS ' + JSON.stringify({calls, scanned:scan.scanned}));
"""


def prepare(root, lock, deadline):
    for path, algo, expected, _ in sources(lock):
        if hashlib.new(algo, path.read_bytes()).hexdigest() != expected:
            raise ValueError("cache drift")
    with tarfile.open("node.tar.xz") as tar:
        tar.extractall(root, filter="data")
    # Mount the verified Node 24 distribution at the path isolate.execute expects.
    (root / NODE).rename(root / isolate.NODE)
    out = root / "evidence"
    (out / "logs").mkdir(parents=True)
    for phase, args in ENV.items():
        isolate.execute(out, "env", phase, args, deadline=deadline).check_returncode()

    tools = root / "tools"
    (tools / "node_modules").mkdir(parents=True)
    (tools / "node_modules").chmod(0o777)
    (tools / "package.json").write_text(json.dumps(lock["packages"][""]))
    (tools / "package-lock.json").write_text(json.dumps(lock))
    isolate.execute(out, "env", "install", CHECKS["install"], tools, deadline=deadline).check_returncode()
    for location, pkg in lock["packages"].items():
        actual = json.loads((tools / location / "package.json").read_bytes())
        if location and actual["version"] != pkg["version"]:
            raise ValueError("tool tree drift")

    local = root / "local"
    schema = APP.parents[1] / "packages/schema"
    for file in [schema / "package.json", *(schema / "src").rglob("*.ts")]:
        dest = local / "schema" / file.relative_to(schema)
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(file, dest)
    for name in ["analysis/call-index.ts", "analysis/frozen-program.ts", "analysis/import-index.ts",
                 "tools/protocol.ts"]:
        dest = local / "src" / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(APP / "src" / name, dest)
    (local / "package.json").write_text('{"type":"module"}')
    (local / "run.mjs").write_text(LOCAL)
    for name in ["@earendil-works/pi-schema", "typescript"]:
        target = local / "node_modules" / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.symlink_to("/case/local/schema" if name.startswith("@") else "/case/tools/node_modules/typescript")
    return out, tools, local


def trial(root, out, tools, local, job, flags, deadline):
    label = job["projectId"]
    plan = APP / "experiments/npm-p0/days-9-10/inputs" / (label + ".json")
    if digest(plan) != job["input"]:
        raise ValueError("client drift")
    data = json.loads(plan.read_bytes())
    dest = root / label
    files = data["sources"]
    for file, source in {**files, "package.json": data["sides"]["A"]["manifest"]}.items():
        target = dest / "client" / file
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(source.encode())
        if digest(target) != data["sides"]["A"]["files"][file]:
            raise ValueError("source digest mismatch")
    (dest / "measure.cjs").write_text(PROBE)
    (dest / "patterns.json").write_text(json.dumps([{"id": label, "pattern": job["pattern"]}]))
    # Keep the tool dependencies outside the client module resolution ancestry.
    shutil.copytree(tools, dest / "tools", symlinks=True)
    shutil.copytree(local, dest / "local", symlinks=True)
    commands = {
        "local": ["--conditions=source", "local/run.mjs", job["entry"], job["member"], job["input"], *files],
        "jelly": ["tools/node_modules/@cs-au-dk/jelly/lib/main.js", *flags, "/case/client", "--patterns", "patterns.json"],
    }
    for phase, args in commands.items():
        isolate.execute(out, label, phase, ["--require", "/case/measure.cjs", *args], dest, deadline=deadline)


def run():
    lock = private()
    plan = json.loads((DATA / "plan.json").read_bytes())
    deadline = time.monotonic() + 600
    with tempfile.TemporaryDirectory(dir=STAGE) as tmp:
        root = Path(tmp)
        out, tools, local = prepare(root, lock, deadline)
        for job in plan["jobs"]:
            trial(root, out, tools, local, job, plan["flags"], deadline)
        rows = []
        for raw in (out / "runs.jsonl").read_text().splitlines():
            row = json.loads(raw)
            path = out / row["log"]
            if path.stat().st_size > 100000 or digest(path) != row["sha256"]:
                raise ValueError("invalid log")
            rows.append(dict(**row, text=path.read_text()))
        return dict(plan=PLAN, lock=LOCK, node=NODE_SHA, limits=isolate.LIMITS,
                    isolation=digest(Path(isolate.__file__)), runner=digest(Path(__file__)),
                    src={str(p.relative_to(local)): digest(p) for p in sorted(local.rglob("*.ts"))},
                    rows=rows)


if __name__ == "__main__":
    if sys.argv[1:] != ["run"] or (DATA / "receipts.json").exists():
        raise SystemExit("expected run in a fresh batch")
    receipt = run()
    with (DATA / "receipts.json").open("x") as f:
        json.dump(receipt, f, indent=2)
        f.write("\n")
