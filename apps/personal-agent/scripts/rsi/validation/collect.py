"""Collect fixed public dependency PRs, or reopen local development caches without a network fallback."""
import argparse
import base64
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess
import sys
from tarfile import TarError
from zipfile import BadZipFile

P0 = Path(__file__).resolve().parents[2] / "npm-p0"
sys.path[:0] = [str(P0 / "week3-supplement"), str(P0 / "week4")]
from materials import OUT, ROOT, retrieve, tree, save, encode
from pilot import check, package, source

# Match one root upgrade only. Dependabot commit-message prefixes are part of the title.
BUMP = re.compile(
    r"(?:(?:build|chore)\(deps(?:-dev)?\): |upgrade: |\u2b06\ufe0f? )?"
    r"bump ((?:@[\w.-]+/)?[\w.-]+) from (\d+\.\d+\.\d+) to (\d+\.\d+\.\d+)",
    re.ASCII | re.I,
)


def digest(raw):
    return sha256(raw).hexdigest()


def repository(value):
    if isinstance(value, dict):
        value = value.get("url")
    match = re.fullmatch(r"(?:git\+)?(?:(?:https?|git|ssh)://(?:git@)?github\.com/|git@github\.com:|github:)?"
                         r"([\w-]+/[\w.-]+?)(?:\.git)?/?", value or "", re.ASCII | re.I)
    check(match and ".." not in value, "repository")
    return match[1].lower()


def public_pr(url, folder):
    match = re.fullmatch(r"https://github\.com/([\w-]+/[\w.-]+)/pull/([1-9]\d*)", url, re.ASCII)
    check(match and ".." not in url, "pr_url")
    repo, number = match.groups()
    api = f"https://api.github.com/repos/{repo}/pulls/{number}"
    raw = retrieve(api, 2_000_000)
    save(folder / "pr.json", raw)
    pr = json.loads(raw)
    check(pr["html_url"].lower() == url.lower() and pr["commits"] == 1 and pr["changed_files"] <= 2
          and pr["user"]["login"] == "dependabot[bot]", "pr_scope")
    bump = BUMP.fullmatch(pr["title"])
    check(bump, "title")
    raw = retrieve(api + "/commits", 2_000_000)
    save(folder / "commits.json", raw)
    commit, = json.loads(raw)
    parent, = commit["parents"]
    check(commit["sha"] == pr["head"]["sha"], "pr_drift")
    return dict(source=url, pkg=bump[1], v=bump[2], after=bump[3],
                commit=dict(repo=repo, parents=[parent["sha"]], upgrade=commit["sha"],
                            date=commit["commit"]["committer"]["date"]))


def releases(upstream, folder, cached):
    pages = []
    for n in range(1, 51):
        url = f"https://api.github.com/repos/{upstream}/releases?per_page=100&page={n}"
        if cached:
            path = OUT.parent / "w4-releases-1" / digest(upstream.encode()) / f"{n}.json"
            if not path.is_file():
                return pages, "not_cached"
            page = json.loads(path.read_bytes())
        else:
            raw = retrieve(url, 16_000_000)
            page = dict(url=url, raw=raw.decode(), sha256=digest(raw), at=datetime.now(timezone.utc).isoformat())
        check(page["url"] == url and digest(page["raw"].encode()) == page["sha256"], "release_page")
        save(folder / f"release-{n}.json", encode(page))
        pages.append(page)
        if len(json.loads(page["raw"])) < 100:
            return pages, None
    return pages, "page_limit"


def project(row, folder, cache_id):
    name, old, new, commit = row["pkg"], row["v"], row["after"], row["commit"]
    check(re.fullmatch(r"(?:@[\w.-]+/)?[\w.-]+", name, re.ASCII) and ".." not in name, "package")
    check(all(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", v) for v in [old, new])
          and tuple(map(int, old.split("."))) < tuple(map(int, new.split("."))), "versions")
    parent, = commit["parents"]
    sides, trees, manifests, packages, upstreams = [], [], [], [], []
    for side, sha, version in [("A", parent, old), ("B", commit["upgrade"], new)]:
        path = ROOT / (cache_id + side + ".zip") if cache_id else folder / (side + ".zip")
        if cache_id:
            check(path.is_file(), "uncached_source")
        info, manifest, files, _ = tree(commit["repo"], sha, name, path, row.get("mode", "js"))
        check(info["version"] == version and info["licenses"], "lock_or_license")
        raw = ((OUT / "registry" / cache_id / version).read_bytes() if cache_id else
               retrieve(f"https://registry.npmjs.org/{name}/{version}", 2_000_000))
        save(folder / (side + ".registry.json"), raw)
        data = json.loads(raw)
        sri = info["integrity"]
        check(data["name"] == name and data["version"] == version and data["license"] and
              data["dist"]["integrity"] == sri and sri.startswith("sha512-"), "registry")
        upstreams.append(repository(data["repository"]))
        url = f"https://registry.npmjs.org/{name}/-/{name.split('/')[-1]}-{version}.tgz"
        check(data["dist"]["tarball"] == url, "tarball_url")
        key = base64.b64decode(sri[7:], validate=True).hex()
        blob = (OUT / "packages" / key).read_bytes() if cache_id else retrieve(url, 50_000_000)
        packages.append(package(blob, sri, name, version))
        if not cache_id:
            save(folder / (side + ".tgz"), blob)
        sides.append({k: info[k] for k in ("archive", "lock", "manifest", "integrity", "licenses", "sha")})
        manifests.append(manifest)
        trees.append(files)
        if side == "A":
            client = source(path.read_bytes())
            check(client["snapshot"] == info["archive"] and not client["gaps"], "client_gap")
    changed = {k for k in trees[0].keys() | trees[1].keys() if trees[0].get(k) != trees[1].get(k)}
    check(manifests[0] == manifests[1] and "package-lock.json" in changed and
          changed <= {"package-lock.json", "package.json"} and upstreams[0] == upstreams[1], "other_changes")
    pages, gap = releases(upstreams[0], folder, cache_id)
    return dict(url=row["source"], repo=commit["repo"], origin=repository(manifests[0].get("repository")),
                upstream=upstreams[0], package=name, to=new, cutoff=commit["date"], sides=sides,
                pages=pages, gap=gap, client=client, before=packages[0], after=packages[1], **{"from": old})


def collect(folder, requests, mode):
    folder.mkdir(mode=0o700)
    history = {}
    if mode == "history":
        for file in sorted((OUT / "search").glob("*.jsonl")):
            for row in map(json.loads, file.read_bytes().splitlines()):
                history[row["id"]] = row
    records = []
    for i, request in enumerate(requests):
        target = folder / str(i)
        target.mkdir(mode=0o700)
        try:
            cached = request if mode == "history" else None
            if mode == "history":
                check(re.fullmatch(r"s[0-9]{4}", request), "history_id")
            row = history[request] if cached else public_pr(request, target)
            material = encode(project(row, target, cached))
            save(target / "material.json", material)
            records.append(dict(request=request, pin=digest(material)))
        except subprocess.CalledProcessError as e:
            records.append(dict(request=request, blocked="curl_" + str(e.returncode)))
        except (OSError, ValueError, KeyError, TypeError, AttributeError, BadZipFile, TarError) as e:
            records.append(dict(request=request, blocked=str(e)[:64] if type(e) is ValueError else type(e).__name__))
    save(folder / "index.json", encode(dict(mode=mode, records=records)))
    print(json.dumps(dict(requested=len(records), collected=sum("pin" in r for r in records),
                          index=digest((folder / "index.json").read_bytes()))))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=["history", "fetch"])
    parser.add_argument("folder", type=Path)
    parser.add_argument("requests", nargs="+")
    args = parser.parse_args()
    collect(args.folder, args.requests, args.mode)
