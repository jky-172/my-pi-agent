"""Build a repeatable plan from verified archives, before dispatch. No client commands."""
import contextlib
import io
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

from case import CHECKS, ENV, ESM, TREE
from isolate import execute, runtime
from prefetch import private, TARGET, ZIPS
from prepare import digest, REVISIONS, source

HERE = Path(__file__).resolve().parent
ROOTS = {
    "js-wacz": ("glob", "index.js"),
    "setup-go": ("semver", "src/installer.ts"),
    "checkout": ("eslint-plugin-jest", ".eslintrc.json"),
}
# Only the root resolution changes. Keep the original compatible manifest range.
GENERATE = """
const lock = require('./package-lock.json');
const item = lock.packages['node_modules/semver'];
if (item.version !== '7.5.4' || lock.packages[''].dependencies.semver !== '^7.5.4') throw Error('scope');
delete item.dependencies;
Object.assign(item, {version:'7.7.2',resolved:process.argv[1],integrity:process.argv[2]});
console.log(JSON.stringify(lock,null,2));
"""
JEST = ["node_modules/jest/bin/jest.js", "--runInBand", "--runTestsByPath", "__tests__/setup-go.test.ts",
        "-t", "converts prerelease versions", "--coverage", "--coverageReporters=json",
        "--coverageDirectory=/tmp/coverage", "--json", "--outputFile=/tmp/jest.json"]
# Keep the native result and statement spans from the same invocation in one namespace.
COVERAGE = """
const fs=require('node:fs'), cp=require('node:child_process');
const r=cp.spawnSync(process.execPath,process.argv.slice(1),{stdio:'inherit'});
if(fs.existsSync('/tmp/jest.json')){
  const j=JSON.parse(fs.readFileSync('/tmp/jest.json'));
  const c='/tmp/coverage/coverage-final.json';
  const file=fs.existsSync(c) && JSON.parse(fs.readFileSync(c))['/case/src/installer.ts'];
  console.log('RESULT '+JSON.stringify({
    results:j.testResults.map(t=>({name:t.name,tests:t.assertionResults.map(a=>[a.fullName,a.status])})),
    coverage:file && {file:file.path,spans:file.statementMap,counts:file.s}
  }));
}
process.exitCode=r.status ?? 1;
"""


def commands(name):
    if name == "js-wacz":
        return CHECKS
    package, file = ROOTS[name]
    resolver = f"createRequire('/case/{file}').resolve('{package}')"
    tree = "import { createRequire } from 'node:module';\n" + TREE.replace("import.meta.resolve('glob')", resolver)
    tests = ({"test": ["-e", COVERAGE, *JEST]} if name == "setup-go"
             else {"lint": ["node_modules/eslint/bin/eslint.js", "src/**/*.ts", "--format", "json"]})
    return {"install": CHECKS["install"], "tree": [*ESM, tree], **tests}


def extract(key, dest):
    if key in ("A", "B"):
        if digest(Path(key + ".tgz")) != REVISIONS[key][1]:
            raise ValueError("source drift")
        source(key, dest)
        return
    repo, sha, expected = ZIPS[key]
    archive = Path(key + ".zip")
    if digest(archive) != expected:
        raise ValueError("zip drift")
    with archive.open("rb") as stream:
        subprocess.run(["python3", "-I", str(HERE / "source.py"), str(dest), repo, sha],
                       stdin=stream, stdout=subprocess.DEVNULL, check=True)


def prepare(root, name, deadline=None):
    package, file = ROOTS[name]
    out = root / "evidence"
    (out / "logs").mkdir(parents=True)
    environment = runtime(root)
    for phase, args in ENV.items():
        result = execute(out, "env", phase, args, deadline=deadline)
        result.check_returncode()
        if phase == "npm" and result.stdout.strip() != b"10.8.2":
            raise ValueError("npm drift")
    generate = None
    sides = {}
    for side in "AB":
        dest = root / side
        key = side if name == "js-wacz" else "checkout" + side if name == "checkout" else name
        if name == "setup-go" and side == "B":
            shutil.copytree(root / "A", dest)
            generate = ["-e", GENERATE, *TARGET]
            result = execute(out, "env", "generate", generate, dest, deadline=deadline)
            result.check_returncode()
            (dest / "package-lock.json").write_bytes(result.stdout)
        else:
            extract(key, dest)
        files = {p.relative_to(dest).as_posix(): digest(p) for p in sorted(dest.rglob("*")) if p.is_file()}
        if any(p.endswith("/package.json") or p.endswith(".npmrc") for p in files):
            raise ValueError("unsupported project")
        sides[side] = dict(files=files, manifest=(dest / "package.json").read_bytes().decode(),
                           lock=(dest / "package-lock.json").read_bytes().decode(),
                           sha=REVISIONS[key][0] if key in ("A", "B") else ZIPS[key][1],
                           archive=REVISIONS[key][1] if key in ("A", "B") else ZIPS[key][2])
    changed = [k for k in sides["A"]["files"].keys() | sides["B"]["files"].keys()
               if sides["A"]["files"].get(k) != sides["B"]["files"].get(k)]
    if not set(changed) <= {"package.json", "package-lock.json"}:
        raise ValueError("business source changed")
    sources = {f: (root / "A" / f).read_bytes().decode() for f in sides["A"]["files"]
               if not f.startswith(("dist/", "build/", "coverage/"))
               and (re.search(r"\.[cm]?[jt]sx?$", f) or f in ("tsconfig.json", ".eslintrc.json"))}
    scripts = {f: digest(HERE / f) for f in ("ab_inputs.py", "case.py", "isolate.py", "prepare.py", "source.py", "prefetch.py")}
    return dict(projectId=name, package=package, fromFile=file, sides=sides, sources=sources, scripts=scripts,
                env=environment, smoke=ENV, generate=generate, commands=commands(name), timeout=600)


def encode(plan):
    return json.dumps(plan, separators=(",", ":")).encode()


if __name__ == "__main__":
    private()
    for name in sys.argv[1:]:
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as tmp, contextlib.redirect_stdout(io.StringIO()):
            plan = prepare(Path(tmp), name)
        data = encode(plan)
        Path(name + ".plan").write_bytes(data)
        print(name, len(data), digest(Path(name + ".plan")), flush=True)
        for key, s in plan["sides"].items():
            pkgs = json.loads(s["lock"])["packages"]
            print(key, s["files"]["package-lock.json"], len(pkgs), pkgs["node_modules/"+plan["package"]])
