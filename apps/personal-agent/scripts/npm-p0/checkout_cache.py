"""Supply verified registry metadata in the disposable npm 10 cache without changing ci."""
import base64
import contextlib
import gzip
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time

from ab_inputs import encode, prepare
from case import CHECKS
import isolate
from prefetch import ROOT, cache, private
from prepare import digest

BASE = Path(__file__).resolve().parents[2] / "experiments/npm-p0"
ARCHIVE = BASE / "closeout/cache"
WORK = ROOT / "closeout-cache"
PLAN = BASE / "days-9-10/inputs/checkout.json"
PLAN_SHA = "cfd1b3d4fe1823c76d0c43fd1244732b634731158a8a7ff29ad6fa3465a2e922"
PEER = "@typescript-eslint/eslint-plugin"
URL = "https://registry.npmjs.org/" + PEER.replace("/", "%2f")
PACK_SHA = "75bc3b499bba6d8f5416d140d698d918f4f7a7b2e2c512005a44980100ac7d6f"
LIMIT = 32_000_000
# npm 10's Arborist requests full metadata while resolving a peer. The cache matches
# both URL and content negotiation. All index writes are confined to tmpfs.
SEED = """
const cp=require('node:child_process');
const cacache=require('/runtime/lib/node_modules/npm/node_modules/cacache');
const key=require('/runtime/lib/node_modules/npm/node_modules/make-fetch-happen/lib/cache/key.js');
const root='/tmp/cache/_cacache';
const {url,sri,size}=JSON.parse(process.argv[1]);
const accept='application/json';
const metadata={url,reqHeaders:{accept},resHeaders:{'content-type':accept},
                options:{compress:true},time:Date.now()};
(async()=>{
  await cacache.index.insert(root,key({url}),sri,{size,metadata});
  const entry=await cacache.get(root,key({url}));
  if(entry.data.length!==size)throw new Error('packument size mismatch');
  const r=cp.spawnSync(process.argv[2],process.argv.slice(3),{stdio:'inherit'});
  if(r.error)throw r.error;
  process.exitCode=r.status??1;
})();
"""


def frozen():
    if digest(PLAN) != PLAN_SHA:
        raise ValueError("input drift")
    return json.loads(PLAN.read_bytes())["sides"]


def descriptor(raw, sides):
    if len(raw) > LIMIT or hashlib.sha256(raw).hexdigest() != PACK_SHA:
        raise ValueError("packument drift")
    data = json.loads(raw)
    if data["name"] != PEER:
        raise ValueError("packument name")
    for side in sides.values():
        lock = json.loads(side["lock"])["packages"]["node_modules/" + PEER]
        version = lock["version"]
        item = data["versions"][version]
        dist = item["dist"]
        if (item["version"] != version or item["name"] != PEER or dist["tarball"] != lock["resolved"]
                or dist["integrity"] != lock["integrity"]):
            raise ValueError("locked peer mismatch")
    sri = "sha512-" + base64.b64encode(hashlib.sha512(raw).digest()).decode()
    spec = dict(url=URL, sri=sri, size=len(raw))
    return dict(plan=PLAN_SHA, package=PEER, url=URL, sha256=PACK_SHA, sri=sri, bytes=len(raw),
                archive="packument.json.gz", prefix=["node", "-e", SEED, encode(spec).decode()])


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        if path.read_bytes() != data:
            raise ValueError("snapshot conflict")
        return
    with path.open("xb") as stream:
        stream.write(data)


def archived():
    with gzip.open(ARCHIVE / "packument.json.gz", "rb") as stream:
        raw = stream.read(LIMIT + 1)
    seed = descriptor(raw, frozen())
    if seed != json.loads((ARCHIVE / "seed.json").read_bytes()):
        raise ValueError("seed mismatch")
    return raw, seed


def prefetch():
    WORK.mkdir(mode=0o700, exist_ok=True)
    gz = ARCHIVE / "packument.json.gz"
    sides = frozen()
    if not gz.exists():
        body = WORK / "full.json"
        if not body.exists():
            subprocess.run(["curl", "-qfsS", "--max-filesize", str(LIMIT), "--max-time", "90",
                            "--retry", "3", "--retry-all-errors", "--header", "Accept: application/json",
                            URL, "-o", body], check=True)
        raw = body.read_bytes()
        seed = descriptor(raw, sides)
        save(gz, gzip.compress(raw, compresslevel=6, mtime=0))
        save(ARCHIVE / "seed.json", json.dumps(seed, indent=2).encode() + b"\n")
    raw, seed = archived()
    # Build a separate mount to avoid modifying the original cache. Files are
    # linked read-only into the same namespace layout as isolate.execute.
    paths = set()
    for side in sides.values():
        for name, item in json.loads(side["lock"])["packages"].items():
            if name:
                paths.add(cache(item["integrity"]))
    for path in paths:
        src, dst = ROOT / path, WORK / path
        if not dst.exists():
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.hardlink_to(src)
        if not dst.samefile(src):
            raise ValueError("cache conflict")
    save(WORK / cache(seed["sri"]), raw)
    print("Mounted objects", len(paths), "metadata bytes", len(raw), "seed", digest(ARCHIVE / "seed.json"))


def execute(out, label, phase, args, project=None, *, deadline=None):
    if phase != "install":
        return isolate.execute(out, label, phase, args, project, deadline=deadline)
    if args != CHECKS["install"] or project is None:
        raise ValueError("unapproved install")
    side = frozen()[label[0]]
    for path in ("package-lock.json", "package.json"):
        if digest(project / path) != side["files"][path]:
            raise ValueError("project changed")
    _, seed = archived()
    if digest(WORK / cache(seed["sri"])) != PACK_SHA:
        raise ValueError("cache drift")
    with contextlib.chdir(WORK):
        return isolate.execute(out, label, phase, [*seed["prefix"][1:], "node", *args], project, deadline=deadline)


def diagnose():
    deadline = time.monotonic() + 600
    with tempfile.TemporaryDirectory(dir=WORK) as tmp:
        root = Path(tmp)
        plan = prepare(root, "checkout", deadline)
        if hashlib.sha256(encode(plan)).hexdigest() != PLAN_SHA:
            raise ValueError("plan mismatch")
        project = root / "B"
        (project / "node_modules").mkdir()
        (project / "node_modules").chmod(0o777)
        out = root / "evidence"
        result = execute(out, "B-diagnostic", "install", plan["commands"]["install"], project, deadline=deadline)
        if not result.returncode:
            execute(out, "B-diagnostic", "tree", plan["commands"]["tree"], project, deadline=deadline)
        rows = [json.loads(line) for line in (out / "runs.jsonl").read_text().splitlines()]
        for row in rows:
            row["text"] = (out / row["log"]).read_text()
        path = WORK / f"probe-{time.time_ns()}.json"
        save(path, json.dumps(rows, indent=2).encode() + b"\n")
        print(path.name, result.stdout[-1400:].decode(errors="replace"), flush=True)


if __name__ == "__main__":
    private()
    if sys.argv[1:] == ["prefetch"]:
        prefetch()
    elif sys.argv[1:] == ["diagnose"]:
        diagnose()
    else:
        raise SystemExit("Choose prefetch or diagnose")
