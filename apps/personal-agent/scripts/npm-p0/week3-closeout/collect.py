"""Project public npm metadata and two immutable repository trees, without extracting or running code."""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import stat
import subprocess
import sys
from zipfile import BadZipFile, ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "week3"))
from screen_collect import LIMIT, TITLE, fetch

ROOT = Path(__file__).resolve().parents[3] / "experiments/npm-p0"
BATCH = ROOT / "week-3-closeout/w3c-1"


def tree(repo, sha, package):
    if not re.fullmatch(r"[\w-]+/[\w.-]+", repo, re.ASCII) or ".." in repo or not re.fullmatch(r"[a-f0-9]{40}", sha):
        raise ValueError("coordinate")
    data = fetch(f"https://codeload.github.com/{repo}/zip/{sha}", LIMIT)
    prefix = f"{repo.split('/')[1]}-{sha}/"
    files, licenses = {}, {}
    with ZipFile(BytesIO(data)) as z:
        if z.comment != sha.encode() or len(z.filelist) > 20000 or sum(i.file_size for i in z.filelist) > 128 * 1024**2:
            raise ValueError("archive_format")
        for i in z.filelist:
            if not i.filename.startswith(prefix):
                raise ValueError("archive_prefix")
            if i.is_dir():
                continue
            name = i.filename[len(prefix):]
            if not stat.S_ISREG(i.external_attr >> 16) and (i.create_system != 0 or i.external_attr):
                raise ValueError("link_or_special")
            if "\\" in name or name in files or any(p in ("", ".", "..") for p in name.split("/")):
                raise ValueError("archive_path")
            content = z.read(i)
            if content.startswith(b"version https://git-lfs.github.com/spec/v1"):
                raise ValueError("lfs")
            files[name] = sha256(content).hexdigest()
            if re.fullmatch(r"(licen[cs]e|copying)(\.[\w]+)?", name, re.I):
                text = " ".join(content.decode("utf8", errors="replace").lower().split())
                for pattern, code in [("permission is hereby granted, free of charge", "MIT"),
                                      ("apache license version 2.0", "Apache-2.0"),
                                      ("bsd 3-clause", "BSD-3-Clause"), ("isc license", "ISC")]:
                    if pattern in text:
                        licenses[name] = [code, files[name]]
                        break
        if not {"package.json", "package-lock.json"} <= files.keys():
            raise ValueError("root_files")
        manifest = json.loads(z.read(prefix + "package.json"))
        lock = json.loads(z.read(prefix + "package-lock.json"))
    if "workspaces" in manifest or any(re.search(
            r"(^|/)(pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|npm-shrinkwrap\.json|\.npmrc|\.gitmodules)$|/package(-lock)?\.json$", f)
            for f in files):
        raise ValueError("multiple_roots_or_config")
    if lock.get("lockfileVersion") not in (2, 3):
        raise ValueError("lock_version")
    deps = lock["packages"]
    keys = [k for k in ("dependencies", "devDependencies") if package in manifest.get(k, {})]
    if len(keys) != 1 or package not in deps[""].get(keys[0], {}):
        raise ValueError("not_direct")
    key = keys[0]
    spec = manifest[key].pop(package)
    if deps[""][key][package] != spec:
        raise ValueError("spec_mismatch")
    resolved = deps.get("node_modules/" + package, {})
    tests = sorted(f for f in files if re.search(r"(^|/)(__tests__|tests?|spec)/.*\.[cm]?[jt]sx?$|[/.](test|spec)\.[cm]?[jt]sx?$", f))
    check = "tsconfig.json" if "tsconfig.json" in files else None
    script = manifest.get("scripts", {}).get("test", "")
    if not check and script and "no test specified" not in script and tests:
        check = tests[0]
    side = dict(sha=sha, archive=sha256(data).hexdigest(), files=len(files), manifest=files["package.json"],
                lock=files["package-lock.json"], lockVersion=lock["lockfileVersion"], version=resolved.get("version"),
                integrity=resolved.get("integrity"), direct=key, spec=spec, check=check, checkDigest=files.get(check),
                declared=manifest.get("license"), licenses=licenses)
    return side, manifest, files, deps


def inspect(row):
    package, old, target = row["package"], row["from"], row["to"]
    if not re.fullmatch(r"(?:@[\w.-]+/)?[\w.-]+", package, re.ASCII) or ".." in package or package.startswith("."):
        raise ValueError("package")
    before, m1, a, left = tree(row["repo"], row["sha"], package)
    if not before["check"] or not before["licenses"]:
        raise ValueError("check_or_license")
    if before["version"] != old:
        raise ValueError("old_version")
    after, m2, b, right = tree(row["repo"], row["upgrade"], package)
    changed = sorted(f for f in a.keys() | b.keys() if a.get(f) != b.get(f))
    if m1 != m2 or "package-lock.json" not in changed or set(changed) - {"package.json", "package-lock.json"}:
        raise ValueError("other_changes")
    registry = []
    for version in [old, target]:
        if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
            raise ValueError("version")
        data = fetch(f"https://registry.npmjs.org/{package}/{version}", 2 * 1024**2)
        npm = json.loads(data)
        registry.append(dict(name=npm["name"], version=npm["version"], integrity=npm["dist"]["integrity"],
                             repository=npm["repository"]["url"], license=npm.get("license"), digest=sha256(data).hexdigest()))
    delta = sorted(k for k in left.keys() | right.keys() if k and k != "node_modules/" + package and left.get(k) != right.get(k))
    return dict(before=before, after=after, registry=registry, changed=changed, transitive=delta)


def collect(row):
    errors = []
    for _ in range(3):
        try:
            return dict(id=row["id"], errors=errors, metadata=inspect(row))
        except subprocess.CalledProcessError as e:
            errors.append(f"curl_{e.returncode}")
            if e.returncode in (22, 63):
                break
        except (KeyError, ValueError, BadZipFile, TypeError, AttributeError) as e:
            errors.append(str(e) if type(e) is ValueError else type(e).__name__)
            break
    return dict(id=row["id"], errors=errors)


def sources(n):
    if n == 0:
        old = json.loads((ROOT / "week-3/screen/handoff-v2.json").read_text(encoding="utf8"))
        ids = {s["candidate"]["id"] for s in old["handoff"]["slots"] if s["candidate"]}
        yield from (r for r in old["candidates"] if r["id"] in ids)
        return
    for i, line in enumerate((BATCH / f"search-{n}.jsonl").read_text(encoding="utf8").splitlines()):
        r = json.loads(line)
        c = r.get("commit", {})
        match = TITLE.search(r["title"])
        if not match or len(c.get("parents", [])) != 1:
            continue
        name, old, target = match.groups()
        yield dict(id=f"r{n}-{i+1}", package=name, repo=c["repo"], sha=c["parents"][0],
                   upgrade=c["upgrade"], to=target, **{"from": old})


if __name__ == "__main__":
    for arg in sys.argv[1:]:
        if arg not in ("0", "1", "2", "retry-1", "retry-2", "retry-retry-2"):
            raise SystemExit("unknown registration round")
        rows = list(sources(int(arg[-1])))
        if arg.startswith("retry-"):
            previous = (BATCH / f"trees-{arg[6:]}.jsonl").read_text(encoding="utf8").splitlines()
            failed = {r["id"] for r in map(json.loads, previous) if not r.get("metadata") and r["errors"][-1] == "curl_35"}
            rows = [r for r in rows if r["id"] in failed]
        with (BATCH / f"trees-{arg}.jsonl").open("x", encoding="utf8", newline="\n") as out, ThreadPoolExecutor(4) as pool:
            for result in pool.map(collect, rows):
                print(json.dumps(result, separators=(",", ":")), file=out, flush=True)
                print(result["id"], result["errors"], "metadata" in result, flush=True)
