"""Re-fetch only pinned public archives and package metadata for the registration audit."""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import stat
import subprocess
import sys
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[3] / "experiments/npm-p0/week-3/screen"
LIMIT = 20 * 1024 * 1024
TITLE = re.compile(r"\bbump ((?:@[\w.-]+/)?[\w.-]+) from (\d+\.\d+\.\d+) to (\d+\.\d+\.\d+)$", re.I | re.ASCII)


def fetch(url, size):
    result = subprocess.run(
        ["curl", "-q", "--proto", "=https", "--max-filesize", str(size), "--max-time", "40",
         "--silent", "--fail", "--retry", "1", url], stdout=subprocess.PIPE, check=True)
    if len(result.stdout) > size:
        raise ValueError("byte_limit")
    return result.stdout


def inspect(source, sha, package):
    """Hash the tree without writing or executing files. Read only root metadata."""
    repo = source["repo"]
    if not re.fullmatch(r"[\w-]+/[\w.-]+", repo, re.ASCII) or ".." in repo or not re.fullmatch("[0-9a-f]{40}", sha):
        raise ValueError("coordinate")
    blob = fetch(f"https://codeload.github.com/{repo}/zip/{sha}", LIMIT)
    prefix = f"{repo.split('/')[1]}-{sha}/"
    files = {}
    with ZipFile(BytesIO(blob)) as z:
        if z.comment != sha.encode() or len(z.filelist) > 20000:
            raise ValueError("archive_format")
        total = 0
        for entry in z.infolist():
            if not entry.filename.startswith(prefix):
                raise ValueError("archive_prefix")
            name = entry.filename[len(prefix):]
            if entry.is_dir():
                continue
            total += entry.file_size
            regular = stat.S_ISREG(entry.external_attr >> 16) or (
                entry.create_system == 0 and entry.external_attr == 0)
            if not regular or total > 128 * 1024 * 1024:
                raise ValueError("archive_unsupported")
            if name in files or "\\" in name or any(p in ("", ".", "..") for p in name.split("/")):
                raise ValueError("archive_name")
            content = z.read(entry)
            if content.startswith(b"version https://git-lfs.github.com/spec/v1"):
                raise ValueError("lfs")
            files[name] = sha256(content).hexdigest()
        manifest = json.loads(z.read(prefix + "package.json")) if "package.json" in files else {}
        lock = json.loads(z.read(prefix + "package-lock.json")) if "package-lock.json" in files else {}

    lock_packages = lock.get("packages", {})
    resolved = lock_packages.get("node_modules/" + package, {})
    direct = {}
    for key in ["dependencies", "devDependencies"]:
        if package in manifest.get(key, {}):
            direct[key] = [manifest[key][package], lock_packages.get("", {}).get(key, {}).get(package)]
            # Compare all other declarations and all other manifest fields unchanged.
            del manifest[key][package]
    data = dict(sha=sha, archive=sha256(blob).hexdigest(), files=len(files), direct=direct,
                manifest=files.get("package.json"), lock=files.get("package-lock.json"),
                workspaces="workspaces" in manifest, lockVersion=lock.get("lockfileVersion"),
                rootVersion=resolved.get("version"), integrity=resolved.get("integrity"),
                mixed=sorted(n for n in files if re.search(
                    r"(^|/)(?:pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|npm-shrinkwrap\.json|\.npmrc|\.gitmodules)$|/package(?:-lock)?\.json$", n)),
                license=manifest.get("license"),
                licenses={n: files[n] for n in files if re.fullmatch(r"(license|licence|copying)(\.[\w]+)?", n, re.I)},
                tsconfig=files.get("tsconfig.json"),
                tests=sorted(n for n in files if re.search(r"(?:^|/)(?:__tests__|tests?|spec)/.*\.[cm]?[jt]sx?$|(?:^|[/.])(?:test|spec)\.[cm]?[jt]sx?$", n))[:5],
                checks={k: v for k, v in manifest.get("scripts", {}).items() if k in ("test", "check", "lint", "typecheck")})
    return data, files, manifest


def lookup(row):
    package, old, target = TITLE.search(row["title"]).groups()
    if ".." in package or package.startswith("."):
        raise ValueError("package")
    data = {}
    try:
        meta = fetch(f"https://registry.npmjs.org/{package}/{target}", 2 * 1024 * 1024)
        npm = json.loads(meta)
        data["registry"] = dict(package=npm["name"], version=npm["version"], license=npm.get("license"),
                                repository=npm.get("repository"), integrity=npm["dist"].get("integrity"),
                                sha256=sha256(meta).hexdigest())
        pr = row["commit"]
        before, old_files, m1 = inspect(pr, pr["parents"][0], package)
        data["before"] = before
        if not before["manifest"] or not before["lock"] or before["mixed"] or before["workspaces"] or before["rootVersion"] != old:
            return data
        after, new_files, m2 = inspect(pr, pr["upgrade"], package)
        data["after"] = after
        data["changes"] = sorted(f for f in old_files.keys() | new_files.keys() if old_files.get(f) != new_files.get(f))
        data["otherManifestChanges"] = m1 != m2
    except subprocess.CalledProcessError as error:
        data["error"] = f"curl_{error.returncode}"
    except ValueError as error:
        data["error"] = str(error)[:70]
    return data


def collect(row):
    if "commit" not in row or len(row["commit"].get("parents", [])) != 1:
        return None
    result = lookup(row)
    print(row["source"], result.get("error", "ok"), flush=True)
    return result


if __name__ == "__main__":
    if sys.argv[1:] not in (["--fetch"], ["--retry"]):
        raise SystemExit("Use --fetch to request the pinned public sources or --retry for TLS failures")
    rows = [json.loads(line) for line in (ROOT / "titles.jsonl").read_text(encoding="utf-8").splitlines()]
    output = ROOT / "metadata.jsonl"
    if sys.argv[1] == "--retry":
        failures = [json.loads(line) for line in output.read_text(encoding="utf-8").splitlines()]
        retry = {r["source"] for r in failures if r.get("error") == "curl_35"}
        rows = [r for r in rows if r["source"] in retry]
        output = ROOT / "retry.jsonl"
    with output.open("x", encoding="utf-8", newline="\n") as f, ThreadPoolExecutor(3) as pool:
        for row, result in zip(rows, pool.map(collect, rows)):
            if result is not None:
                print(json.dumps(dict(source=row["source"], **result), separators=(",", ":")), file=f, flush=True)
