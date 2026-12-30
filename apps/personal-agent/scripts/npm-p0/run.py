"""Create a new evidence directory per experiment. Seal AB before opening the reference."""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile

from case import CHECKS, ENV
from isolate import execute, runtime
from prepare import digest, fetch, REPO, REVISIONS, source


def save(path, value):
    with path.open("x") as f:
        json.dump(value, f, indent=2, ensure_ascii=False)
        f.write("\n")


def snapshot(side, root):
    sha, archive = REVISIONS[side]
    url = f"https://api.github.com/repos/{REPO}/commits/{sha}"
    receipt = Path(sha[:7] + ".json")
    fetch(url, receipt)
    data = json.loads(receipt.read_bytes())
    if data["sha"] != sha:
        raise ValueError(url)
    folder = root / side
    source(side, folder)
    files = {p.relative_to(folder).as_posix(): digest(p) for p in sorted(folder.rglob("*")) if p.is_file()}
    pkg = json.loads((folder / "package.json").read_bytes())
    lock = json.loads((folder / "package-lock.json").read_bytes())
    packages = lock["packages"]
    version = packages["node_modules/glob"]["version"]
    if version != ("8.1.0" if side == "A" else "10.3.3") or pkg["dependencies"] != packages[""]["dependencies"]:
        raise ValueError("unexpected upgrade")
    return dict(sha=sha, parents=[p["sha"] for p in data["parents"]], api=url, tree=data["commit"]["tree"]["sha"],
                commitTime=data["commit"]["committer"]["date"], archiveSha256=archive, files=files,
                license=pkg["license"], declared=pkg["dependencies"]["glob"], version=version,
                integrity=packages["node_modules/glob"]["integrity"], lockfileVersion=lock["lockfileVersion"],
                locked={k: v["version"] for k, v in packages.items() if k},
                changes=[dict(path=f["filename"], added=f["additions"], deleted=f["deletions"],
                              patch=f.get("patch") if f["filename"] != "package-lock.json" else None)
                         for f in data["files"]] if side != "A" else [])


def compare(before, after, allowed):
    files = before["files"].keys() | after["files"].keys()
    actual = {f for f in files if before["files"].get(f) != after["files"].get(f)}
    if (after["parents"] != [before["sha"]] or actual != allowed
            or actual != {f["path"] for f in after["changes"]}):
        raise ValueError("unexpected parent or files")


def trial(out, label):
    with tempfile.TemporaryDirectory(dir=out.parent) as tmp:
        project = Path(tmp)
        project.chmod(0o755)
        origin = out.parent / label[0]
        for item in ("index.js", "index.test.js", "constants.js", "package.json", "package-lock.json",
                     "utils/assertions.js", "fixtures/lil-about.warc.gz", "fixtures/lil-projects.warc.gz"):
            (project / item).parent.mkdir(exist_ok=True)
            shutil.copyfile(origin / item, project / item)
        modules = project / "node_modules"
        modules.mkdir()
        # Namespace IDs need not equal host IDs. Only this empty mount is writable
        # during ci, beneath the host's mode-0700 trial directory.
        modules.chmod(0o777)
        for phase, args in CHECKS.items():
            result = execute(out, label, phase, args, project)
            if phase in ("install", "tree") and result.returncode:
                break


def checkpoint(out, name):
    paths = sorted((out / "logs").iterdir())
    rows = (out / "runs.jsonl").read_bytes()
    save(out / name, dict(at=datetime.now(timezone.utc).isoformat(), records=rows.count(b"\n"),
                          journalSha256=digest(out / "runs.jsonl"), planSha256=digest(out / "plan.json"),
                          logs={p.name: digest(p) for p in paths}))


def main():
    if sys.argv[1:] != ["--run"] or os.getuid() != 0:
        sys.exit("Run as Linux root with --run inside the prepared private directory")
    root = Path(tempfile.mkdtemp(prefix="trial-", dir=Path.cwd()))
    out = root / "evidence"
    (out / "logs").mkdir(parents=True)
    print(out, flush=True)
    environment = runtime(root)
    for phase, args in ENV.items():
        execute(out, "env", phase, args).check_returncode()
    ab = {side: snapshot(side, root) for side in "AB"}
    compare(ab["A"], ab["B"], {"package.json", "package-lock.json"})
    scripts = {f.name: digest(f) for f in sorted(Path(__file__).parent.glob("*.py"))}
    save(out / "plan.json", dict(at=datetime.now(timezone.utc).isoformat(), scripts=scripts,
                                 environment=environment, inputs=ab, commands={**ENV, **CHECKS},
                                 primary="load", order=["A1", "B1", "A2", "B2"]))
    trial(out, "A1")
    trial(out, "B1")
    checkpoint(out, "day1.json")
    trial(out, "A2")
    trial(out, "B2")
    checkpoint(out, "ab.json")
    reference = snapshot("C", root)
    compare(ab["B"], reference, {"index.js", "index.test.js"})
    save(out / "reference.json", reference)
    trial(out, "C1")
    save(out / "manifest.json", dict(repo=REPO, source=f"https://github.com/{REPO}/pull/41",
                                     scope="development-only", package="glob", target="10.3.3",
                                     completedAt=datetime.now(timezone.utc).isoformat(),
                                     snapshots={"A": ab["A"]["sha"], "B": ab["B"]["sha"], "C": reference["sha"]},
                                     inputs="plan.json", reference="reference.json", journal="runs.jsonl"))
    save(out / "checksums.json", {p.relative_to(out).as_posix(): digest(p)
                                 for p in sorted(out.rglob("*")) if p.is_file()})


if __name__ == "__main__":
    main()
