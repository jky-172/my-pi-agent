"""Read-only triage of public Dependabot PRs. Never open private reviews, scoring code or a ledger."""
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
import json
from pathlib import Path
import re
import stat
import subprocess
import sys
import time
from zipfile import BadZipFile, ZipFile

from collect import check, digest, encode, repository, retrieve, save, source
from materials import LIMIT as ARCHIVE_LIMIT

COORD = re.compile(r"https://github\.com/([\w.-]+/[\w.-]+)/pull/([1-9][0-9]*)", re.ASCII)
TITLE = re.compile(r"\bbump ((?:@[\w.-]+/)?[\w.-]+) from (\d+\.\d+\.\d+) to (\d+\.\d+\.\d+)$", re.I | re.ASCII)
LIMIT = 6 * 1024**2


def history(root):
    path = Path(".artifacts/rsi-preparation/rebuilt/development-contacts.json")
    raw = path.read_bytes()
    plan = json.loads((root / "plan.json").read_bytes())
    check(digest(raw) == plan["history"], "contacts_drift")
    data = json.loads(raw)
    repos = {r["repo"].lower() for r in data["prs"]}
    repos.update(x.lower() for x in data["aliases"])
    repos.update(r[k].lower() for r in data["identities"] for k in ("name", "current") if r.get(k))
    repos.update(r[k].lower() for r in data["refs"] for k in ("repo", "upstream"))
    packages = {r["packageName"].lower() for r in data["refs"]}
    for file in Path(".artifacts/npm-p0/w3s-2/search").glob("*.jsonl"):
        check(digest(file.read_bytes()) == data["sources"][file.as_posix()], "search_drift")
        packages.update(r["pkg"].lower() for r in map(json.loads, file.read_bytes().splitlines()))
    return plan, repos, packages


def candidates(root, groups, section):
    plan, repos, packages = history(root)
    retries = {}
    for path in (root / "retry").glob("*.json"):
        item = json.loads(path.read_bytes())
        retries[item["source"]] = item
    for group in groups:
        path = root / section / f"{group}.json"
        if not path.exists():
            continue
        details = {r["source"]: r for r in json.loads(path.read_bytes())}
        for q in map(json.loads, (root / "search" / f"{group}.jsonl").read_bytes().splitlines()):
            check(plan["packages"][q["index"]] == q["package"] and len(q["prs"]) <= plan["limit"], "order")
            for n, pr in enumerate(q["prs"]):
                title = pr["title"]
                direct = title.lower().startswith("bump " + q["package"].lower() + " from ")
                if direct != (section == "metadata"):
                    continue
                key = f'R{1+q["index"]*plan["limit"]+n:03d}'
                item = dict(id=key, url=pr["source"], created=pr["created"], title=title)
                info = details.get(pr["source"], {})
                if not info.get("files") and pr["source"] in retries:
                    retry = retries[pr["source"]]
                    check(not info.get("sha") or info["sha"] == retry["sha"], "changed_head")
                    info = retry
                match = TITLE.search(title)
                coord = COORD.fullmatch(pr["source"])
                try:
                    check(pr["author"] == "dependabot[bot]" and coord and ".." not in coord[1], "source")
                    item["repo"] = coord[1].lower()
                    check(match and ".." not in match[1] and not match[1].startswith("@types/"), "title")
                    item.update(package=match[1], old=match[2], new=match[3])
                    check(tuple(map(int, match[2].split("."))) < tuple(map(int, match[3].split("."))), "version")
                    check(item["repo"] not in repos and match[1].lower() not in packages, "prior_contact")
                    check(info and not info.get("error"), "metadata_gap")
                    check(info["commits"] == 1 and info["changed"] in (1, 2), "commit_scope")
                    check(info.get("repoId") and (info.get("repo") or "").lower() == item["repo"]
                          and re.fullmatch("[0-9a-f]{40}", info.get("sha") or ""), "identity")
                    item.update(repoId=info["repoId"], head=info["sha"])
                    check(info.get("files") and len(info["files"]) == info["changed"], "files_gap")
                    check(set(info["files"]) in ({"package-lock.json"}, {"package.json", "package-lock.json"}), "root_lock")
                except ValueError as err:
                    item["blocked"] = str(err)
                yield item


def archive(raw, package, version):
    with ZipFile(BytesIO(raw)) as z:
        check(0 < len(z.filelist) <= 20000 and sum(f.file_size for f in z.filelist) <= 128 * 1024**2, "zip_limits")
        sha = z.comment.decode("ascii")
        check(re.fullmatch("[0-9a-f]{40}", sha), "zip_sha")
        prefix = z.filelist[0].filename
        check(prefix.endswith("/") and prefix.count("/") == 1, "zip_prefix")
        hashes = {}
        for f in z.filelist:
            check(f.filename.startswith(prefix), "zip_prefix")
            if f.is_dir():
                continue
            name = f.filename[len(prefix):]
            regular = stat.S_ISREG(f.external_attr >> 16) or (f.create_system == 0 and not f.external_attr)
            check(regular and "\\" not in name and name not in hashes and
                  all(k not in ("", ".", "..") for k in name.split("/")), "zip_path")
            data = z.read(f)
            check(not data.startswith(b"version https://git-lfs.github.com/spec/v1"), "lfs")
            hashes[name] = digest(data)
        manifest = json.loads(z.read(prefix + "package.json"))
        lock = json.loads(z.read(prefix + "package-lock.json"))
        keys = [k for k in ("dependencies", "devDependencies") if package in manifest.get(k, {})]
        check(len(keys) == 1, "not_direct")
        spec = manifest[keys[0]].pop(package)
        check("workspaces" not in manifest and not any(re.search(r"/package(-lock)?\.json$", f) for f in hashes), "multi_root")
        if lock.get("lockfileVersion") in (2, 3):
            check(lock["packages"][""][keys[0]][package] == spec, "lock_spec")
            dep = lock["packages"]["node_modules/" + package]
        else:
            check(lock.get("lockfileVersion") == 1, "lock_version")
            dep = lock["dependencies"][package]
        check(dep["version"] == version and dep.get("integrity"), "lock_version_mismatch")
        details = dict(sha=sha, archive=digest(raw), lock=hashes["package-lock.json"], integrity=dep["integrity"],
                       lockVersion=lock["lockfileVersion"], licenseFile=any(re.fullmatch(
                           r"(licen[cs]e|copying)(\.[\w]+)?", f, re.I) for f in hashes))
        return details, manifest, hashes


def capture(root, row, limit=LIMIT):
    folder = root / "evidence" / row["id"]
    path = folder / ("verified.json" if limit == LIMIT else "expanded.json")
    if path.exists():
        check(json.loads(path.read_bytes())["url"] == row["url"], "index_drift")
        return
    result = dict(url=row["url"], head=row["head"])
    try:
        name = row["package"]
        url = "https://codeload.github.com/" + row["repo"] + "/zip/" + row["head"]
        pair = []
        for side, suffix, ver in [("parent", "~1", row["old"]), ("upgrade", "", row["new"])]:
            dest = folder / (side + ".zip")
            raw = dest.read_bytes() if dest.exists() else retrieve(url + suffix, limit)
            check(len(raw) <= limit, "zip_size")
            details, manifest, files = archive(raw, name, ver)
            save(dest, raw)
            pair.append((manifest, files))
            result[side] = details
        check(result["upgrade"]["sha"] == row["head"] != result["parent"]["sha"], "sha_mismatch")
        (a, left), (b, right) = pair
        diff = {f for f in left.keys() | right.keys() if left.get(f) != right.get(f)}
        check(a == b and "package-lock.json" in diff and diff <= {"package.json", "package-lock.json"}, "changes")
        client = source((folder / "parent.zip").read_bytes())
        check(not client["gaps"] and client["files"], "source_gap")
        result["source"] = digest(encode(sorted(digest(f["source"].encode()) for f in client["files"])))
        try:
            result["origin"] = repository(a.get("repository"))
        except ValueError:
            result["origin"] = None
        result["module"] = a.get("type") == "module"
        item = folder / "registry.json"
        raw = item.read_bytes() if item.exists() else retrieve(f'https://registry.npmjs.org/{name}/{row["new"]}', 2_000_000)
        data = json.loads(raw)
        check(data["name"] == name and data["version"] == row["new"] and
              data["dist"]["integrity"] == result["upgrade"]["integrity"], "registry")
        save(item, raw)
        result.update(upstream=repository(data["repository"]), registry=digest(raw))
    except subprocess.CalledProcessError as err:
        result["blocked"] = "curl_" + str(err.returncode)
    except (ValueError, BadZipFile, KeyError, OSError, TypeError, AttributeError, IndexError) as err:
        result["blocked"] = str(err)[:64] if type(err) is ValueError else type(err).__name__
    save(path, encode(result))


def acquire(root, first, more):
    plan, _, _ = history(root)
    pending = [(section, i) for section, start in [("metadata", first), ("extra", more)]
               for i in range(start, len(plan["packages"]), 10)]
    end = time.monotonic() + 900
    while pending:
        ready = [(s, i) for s, i in pending if (root / s / f"{i}.json").is_file()]
        if not ready:
            check(time.monotonic() < end, "metadata_incomplete")
            time.sleep(5)
            continue
        rows = [row for s, i in ready for row in candidates(root, [i], s) if not row.get("blocked")]
        with ThreadPoolExecutor(5) as pool:
            list(pool.map(lambda item: capture(root, item), rows))
        print(len(ready), len(rows), Counter(json.loads((root / "evidence" / r["id"] / "verified.json").read_bytes())
                                            .get("blocked") for r in rows), flush=True)
        for item in ready:
            pending.remove(item)


def expand(root):
    # Retry the same coordinates at the original week-three size cap, before routing by hints.
    plan, _, _ = history(root)
    batch = []
    for section in ("metadata", "extra"):
        for row in candidates(root, range(0, len(plan["packages"]), 10), section):
            path = root / "evidence" / row["id"] / "verified.json"
            if path.is_file() and json.loads(path.read_bytes()).get("blocked") in ("curl_63", "zip_size"):
                batch.append(row)
    with ThreadPoolExecutor(3) as pool:
        list(pool.map(lambda item: capture(root, item, ARCHIVE_LIMIT), batch))
    print("expanded", len(batch))


if __name__ == "__main__":
    if sys.argv[2:] == ["expand"]:
        expand(Path(sys.argv[1]))
    else:
        acquire(Path(sys.argv[1]), *([int(i) for i in sys.argv[2:]] or [0, 0]))
