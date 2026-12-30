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

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "week3-solo"))
from stage import LIMIT, encode, save

OUT = HERE.parents[2] / ".artifacts/npm-p0/w3s-2"
ROOT = OUT / "sources"


def retrieve(url, size):
    for attempt in range(3):
        try:
            return subprocess.check_output(["curl", "-qfs", "--proto", "=https", "--max-filesize",
                                            str(size), "--max-time", "45", url])
        except subprocess.CalledProcessError as error:
            if attempt == 2 or error.returncode in (22, 63):
                raise


def tree(repo, sha, package, path, mode):
    if not re.fullmatch(r"[\w-]+/[\w.-]+", repo, re.ASCII) or ".." in repo or not re.fullmatch(r"[a-f0-9]{40}", sha):
        raise ValueError("coordinate")
    if not path.exists():
        save(path, retrieve(f"https://codeload.github.com/{repo}/zip/{sha}", LIMIT))
    data = path.read_bytes()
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
                                      ("bsd 3-clause", "BSD-3-Clause"), ("bsd 2-clause license", "BSD-2-Clause"),
                                      ("isc license", "ISC")]:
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
    tests = sorted(f for f in files if re.search(r"(^|/)(__tests__|tests?|spec)/.*\.[cm]?[jt]sx?$|(^|[/.])(test|spec)\.[cm]?[jt]sx?$", f))
    check = "tsconfig.json" if "tsconfig.json" in files else None
    script = manifest.get("scripts", {}).get("test", "")
    if not check and script and "no test specified" not in script and tests:
        check = tests[0]
    side = dict(sha=sha, archive=sha256(data).hexdigest(), files=len(files), manifest=files["package.json"],
                lock=files["package-lock.json"], lockVersion=lock["lockfileVersion"], version=resolved.get("version"),
                integrity=resolved.get("integrity"), direct=key, spec=spec, check=check, checkDigest=files.get(check),
                declared=manifest.get("license"), licenses=licenses)
    if manifest.get("type") == "module":
        raise ValueError("module")
    matches = []
    pattern = re.compile(r"""\brequire\(\s*['"]""" + re.escape(package) + r"""['"]\s*\)""")
    with ZipFile(BytesIO(data)) as z:
        extensions = (".cjs", ".js")
        if mode == "ts":
            if check != "tsconfig.json" or not deps.get("node_modules/typescript", {}).get("version"):
                raise ValueError("compiler")
            config = z.read(prefix+check).decode("utf8")
            if not re.search(r'^\s*[^/\n]*"module"\s*:\s*"commonjs"', config, re.I|re.M):
                raise ValueError("module_config")
            side["compiler"] = deps["node_modules/typescript"]["version"]
            side["config"] = config
            pattern = re.compile(r"""\bfrom\s*['"]""" + re.escape(package) + r"""['"]""")
            extensions = (".ts",)
        for name in sorted(files):
            if not name.endswith(extensions) or name.endswith(".d.ts") or re.search(
                    r"(^|/)(__tests__|tests?|spec|examples?|fixtures?|vendor|dist|coverage|node_modules)/|[/.](test|spec|min)\.", name):
                continue
            if z.getinfo(prefix + name).file_size > 300000:
                continue
            for line, text in enumerate(z.read(prefix + name).decode("utf8", errors="replace").split("\n"), 1):
                for m in pattern.finditer(text):
                    matches.append(dict(path=name, line=line, column=m.start()+1, expression=m.group(),
                                        text=text[:240], digest=files[name]))
    if not matches:
        raise ValueError("no_direct_require")
    side.update(matches=matches, origin=manifest.get("repository"), engines=manifest.get("engines"))
    return side, manifest, files, deps


def inspect(row):
    package, old, target = row["package"], row["from"], row["to"]
    if not re.fullmatch(r"(?:@[\w.-]+/)?[\w.-]+", package, re.ASCII) or ".." in package or package.startswith("."):
        raise ValueError("package")
    mode = row.get("mode", "js")
    before, m1, a, left = tree(row["repo"], row["sha"], package, ROOT / (row["id"]+"A.zip"), mode)
    if not before["check"] or not before["licenses"]:
        raise ValueError("check_or_license")
    if before["version"] != old:
        raise ValueError("old_version")
    after, m2, b, right = tree(row["repo"], row["upgrade"], package, ROOT / (row["id"]+"B.zip"), mode)
    if mode == "ts" and before["compiler"] != after["compiler"]:
        raise ValueError("compiler_changed")
    changed = sorted(f for f in a.keys() | b.keys() if a.get(f) != b.get(f))
    if m1 != m2 or "package-lock.json" not in changed or set(changed) - {"package.json", "package-lock.json"}:
        raise ValueError("other_changes")
    registry = []
    for version in [old, target]:
        if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
            raise ValueError("version")
        path = OUT / "registry" / row["id"] / version
        if not path.exists():
            save(path, retrieve(f"https://registry.npmjs.org/{package}/{version}", 2 * 1024**2))
        data = path.read_bytes()
        npm = json.loads(data)
        registry.append(dict(name=npm["name"], version=npm["version"], integrity=npm["dist"]["integrity"],
                             repository=npm["repository"]["url"], license=npm.get("license"), digest=sha256(data).hexdigest()))
    delta = sorted(k for k in left.keys() | right.keys() if k and k != "node_modules/" + package and left.get(k) != right.get(k))
    for side, meta, version in zip((before, after), registry, (old, target)):
        if (meta["name"] != package or not meta["license"] or side["version"] != version or
                meta["version"] != version or meta["integrity"] != side["integrity"]):
            raise ValueError("registry")
    return dict(before=before, after=after, registry=registry, changed=changed, transitive=delta)


def collect(r):
    c = r.get("commit", {})
    if not r["accept"]:
        return dict(id=r["id"], reason="title")
    if (len(c.get("parents", [])) != 1 or c["commits"] != 1 or c["changed"] > 2
            or r["author"] != "dependabot[bot]" or c["author"] != r["author"] or c["upgrade"] != c["sha"]
            or not r["source"].startswith("https://github.com/"+c["repo"]+"/pull/")):
        return dict(id=r["id"], reason=r.get("error", "commit_scope"))
    if not re.fullmatch(r"s\d{4}", r["id"]) or not re.fullmatch(r"[\w-]+", r["pkg"]):
        raise ValueError("input")
    row = dict(id=r["id"], repo=c["repo"], package=r["pkg"], source=r["source"], to=r["after"],
               sha=c["parents"][0], upgrade=c["upgrade"], cutoff=c["date"], **{"from": r["v"]})
    if r.get("mode") == "ts":
        row["mode"] = "ts"
    try:
        return dict(**row, metadata=inspect(row))
    except subprocess.CalledProcessError as e:
        return dict(id=r["id"], reason="curl_"+str(e.returncode))
    except (ValueError, KeyError, TypeError, BadZipFile, AttributeError) as e:
        return dict(id=r["id"], reason=str(e)[:80] if type(e) is ValueError else type(e).__name__)


if __name__ == "__main__":
    from collections import Counter
    for arg in sys.argv[1:]:
        retry = arg.startswith("retry-")
        arg = arg.removeprefix("retry-")
        key = str(int(arg)) + ".jsonl"
        rows = list(map(json.loads, (OUT/"search"/key).read_bytes().splitlines()))
        if retry:
            old = map(json.loads, (OUT/"audit"/key).read_bytes().splitlines())
            ids = {r["id"] for r in old if r.get("reason") in ("check_or_license","curl_28","curl_35")}
            rows = [r for r in rows if r["id"] in ids]
            key = "retry-" + key
        with ThreadPoolExecutor(6) as pool:
            results = list(pool.map(collect, rows))
        print(Counter(row.get("reason", "pending") for row in results), flush=True)
        for row in results:
            if row.get("metadata"):
                print(row["id"], row["repo"], row["package"], row["metadata"]["before"]["matches"][0]["path"])
        save(OUT/"audit"/key, b"".join(map(encode, results)))
