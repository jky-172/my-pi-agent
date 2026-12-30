"""Pin the two real commits of actions/setup-python #1042 and rebuild each isolated test directory."""
import base64
import hashlib
import json
from pathlib import Path
import sys
import tempfile

from ab_inputs import COVERAGE, encode
from case import CHECKS, ENV, ESM, TREE
from isolate import execute, runtime
from prefetch import cache, private
from prepare import digest

PROJECT = "setup-python"
PINS = {
    "A": ("6ca8e8598faa206f7140a65ba31b899bebe16f58", "80ace218619d5b95097555f2bf2f21387d3b04c2"),
    "B": ("0f1feabada4db307c8f9c3cf09de6b8eb62c2314", "5e4d25e47b7ff1a4f383093080f9c713a0471f3c"),
}
HERE = Path(__file__).resolve().parent
DATA = HERE.parents[1] / "experiments/npm-p0/acceptance/proof-setup-python/inputs/setup-python.json"
STAGING = HERE.parents[1] / ".artifacts/npm-p0"
PLAN = Path(PROJECT + ".plan")
PAIR = {"package.json", "package-lock.json"}


def commands():
    resolver = "createRequire('/case/src/utils.ts').resolve('semver')"
    tree = "import { createRequire } from 'node:module';\n" + TREE.replace("import.meta.resolve('glob')", resolver)
    wrapper = COVERAGE.replace("/case/src/installer.ts", "/case/src/utils.ts").replace(
        "counts:file.s", "counts:file.s,branches:file.branchMap,hits:file.b")
    return {
        "install": CHECKS["install"],
        "tree": [*ESM, tree],
        "test": ["-e", wrapper, "node_modules/jest/bin/jest.js", "--runInBand", "--runTestsByPath",
                 "__tests__/utils.test.ts", "-t", "^validateVersion ", "--coverage", "--coverageReporters=json",
                 "--coverageDirectory=/tmp/coverage", "--json", "--outputFile=/tmp/jest.json"],
        "typecheck": ["node_modules/typescript/bin/tsc", "--noEmit", "--pretty", "false"],
    }


def object_id(kind, data):
    return hashlib.sha1(f"{kind} {len(data)}\0".encode() + data).hexdigest()


def verify_tree(entries, expected):
    # Git sorts subdirectories as if their names ended in '/'. Verify even excluded subtrees.
    children = {"": []}
    trees = {"": expected}
    blobs = {}
    for item in entries:
        path = item["path"]
        if not path or path.startswith("/") or any(p in ("", ".", "..") for p in path.split("/")):
            raise ValueError("unsafe path")
        parent, _, name = path.rpartition("/")
        directory = item["type"] == "tree"
        if directory:
            trees[path] = item["sha"]
        else:
            blobs[path] = item
        record = (item["mode"].lstrip("0") + " " + name).encode() + b"\0" + bytes.fromhex(item["sha"])
        children.setdefault(parent, []).append((name + ("/" if directory else ""), record))
    if children.keys() != trees.keys():
        raise ValueError("disconnected tree")
    for path, rows in children.items():
        if object_id("tree", b"".join(row for _, row in sorted(rows))) != trees[path]:
            raise ValueError("Git tree mismatch: " + path)
    return blobs


def build(root, trees, common, packages):
    sides = {}
    previous = {}
    for side, (commit, tree) in PINS.items():
        blobs = verify_tree(trees[side], tree)
        if previous and {k for k in previous.keys() | blobs.keys() if previous.get(k) != blobs.get(k)} != PAIR:
            raise ValueError("additional Git changes")
        previous = blobs
        selected = {k for k, b in blobs.items() if b["mode"] == "100644" and not k.startswith("dist/")
                    and (k.endswith((".ts", ".js")) or k.startswith("__tests__/data/")
                         or k in {"tsconfig.json", "LICENSE", "action.yml"})}
        if selected != common.keys() or packages[side].keys() != PAIR:
            raise ValueError("source selection drift")
        dest = root / side
        files = {}
        for path, text in sorted((common | packages[side]).items()):
            data = text.encode()
            if object_id("blob", data) != blobs[path]["sha"] or len(data) != blobs[path]["size"]:
                raise ValueError("Git blob mismatch: " + path)
            target = dest / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
            files[path] = digest(target)
        sides[side] = dict(files=files, manifest=packages[side]["package.json"], lock=packages[side]["package-lock.json"],
                           sha=commit, archive=tree)
    sources = {k: v for k, v in sorted(common.items()) if k.endswith((".js", ".ts")) or k == "tsconfig.json"}
    fixtures = {k: v for k, v in sorted(common.items()) if k not in sources}
    scripts = {f: digest(HERE / f) for f in ("ab_inputs.py", "case.py", "isolate.py", "prepare.py", "python_case.py")}
    return dict(projectId=PROJECT, package="semver", fromFile="src/utils.ts", sides=sides, sources=sources,
                fixtures=fixtures, gitTrees=trees, scripts=scripts, env=runtime(root), smoke=ENV,
                generate=None, commands=commands(), timeout=600)


def rebuild(root, plan):
    packages = {side: {"package.json": data["manifest"], "package-lock.json": data["lock"]}
                for side, data in plan["sides"].items()}
    return build(root, plan["gitTrees"], plan["sources"] | plan["fixtures"], packages)


def prepare(root, name, deadline=None):
    if name != PROJECT:
        raise ValueError("project mismatch")
    plan = rebuild(root, json.loads(PLAN.read_bytes()))
    out = root / "evidence"
    (out / "logs").mkdir(parents=True)
    for phase, args in ENV.items():
        result = execute(out, "env", phase, args, deadline=deadline)
        result.check_returncode()
        if phase == "npm" and result.stdout.strip() != b"10.8.2":
            raise ValueError("npm drift")
    return plan


def freeze(root):
    # Initial capture from the GitHub recursive tree and base64 file responses, before any client execution.
    raw = json.loads((STAGING / "sp-complete.json").read_bytes())
    if raw["B"]["parent"] != [PINS["A"][0]]:
        raise ValueError("unexpected parent")
    packages = {}
    for side, pin in PINS.items():
        if (raw[side]["sha"], raw[side]["tree"]) != pin:
            raise ValueError("revision mismatch")
        packages[side] = {k: base64.b64decode(raw[side]["content"][k]).decode() for k in sorted(PAIR)}
    common = {k: base64.b64decode(v).decode() for k, v in raw["A"]["content"].items() if k not in PAIR}
    return build(root, {k: raw[k]["files"] for k in PINS}, common, packages)


def stage(plan):
    packages = {row["integrity"]: row["resolved"] for side in plan["sides"].values()
                for name, row in json.loads(side["lock"])["packages"].items() if name}
    imported = 0
    for sri, url in packages.items():
        if not sri.startswith("sha512-") or not url.startswith("https://registry.npmjs.org/"):
            raise ValueError("unsupported package")
        path = cache(sri)
        expected = base64.b64decode(sri[7:], validate=True)
        incoming = STAGING / "python-deps" / expected.hex()
        data = (path if path.exists() else incoming).read_bytes()
        if hashlib.sha512(data).digest() != expected:
            raise ValueError("integrity mismatch: " + url)
        if not path.exists():
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("xb") as stream:
                stream.write(data)
            imported += 1
    print("verified", len(packages), "imported", imported)


if __name__ == "__main__":
    private()
    with tempfile.TemporaryDirectory(dir=Path.cwd()) as tmp:
        if sys.argv[1:] == ["freeze"]:
            plan = freeze(Path(tmp))
            DATA.parent.mkdir(parents=True, exist_ok=True)
            with DATA.open("xb") as file:
                file.write(encode(plan))
        elif sys.argv[1:] == ["stage"]:
            plan = rebuild(Path(tmp), json.loads(DATA.read_bytes()))
            if encode(plan) != DATA.read_bytes():
                raise ValueError("environment or input drift")
            stage(plan)
            if not PLAN.exists():
                with PLAN.open("xb") as file:
                    file.write(encode(plan))
            if digest(PLAN) != digest(DATA):
                raise ValueError("sealed plan changed")
        else:
            raise ValueError("unknown command")
        print(digest(DATA), plan["sides"]["A"]["files"]["package.json"], len(plan["sources"]))
