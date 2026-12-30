"""Resolve only verified lock entries for the selected dossiers, without running project code."""
from concurrent.futures import ThreadPoolExecutor
import base64
import hashlib
import json
import re
import sys
from zipfile import ZipFile

from materials import OUT, ROOT, encode, save
from deps import cache, get, private


def selection(ids):
    if not ids or any(not re.fullmatch("s[0-9]{4}", case) for case in ids):
        raise ValueError("expected registered IDs")
    rows = {}
    for file in (OUT / "audit").glob("*.jsonl"):
        for row in map(json.loads, file.read_bytes().splitlines()):
            if row["id"] in ids and row.get("metadata"):
                rows[row["id"]] = row
    if len(rows) != len(ids):
        raise ValueError("missing or duplicate ID")
    return [rows[key] for key in ids]


def dependencies(c):
    files = {}
    for side, key in (("A", "before"), ("B", "after")):
        path = ROOT / (c["id"] + side + ".zip")
        if hashlib.sha256(path.read_bytes()).hexdigest() != c["metadata"][key]["archive"]:
            raise ValueError("source drift")
        with ZipFile(path) as z:
            data = json.loads(z.read(c["repo"].split("/")[1]+"-"+z.comment.decode()+"/package-lock.json"))
            for name, dep in data["packages"].items():
                if not name or dep.get("inBundle"):
                    continue
                url = dep.get("resolved", "")
                # A v2 lock may omit resolved. Only try the canonical registry path
                # when there is a pinned integrity value, without changing the lock.
                if not url and dep.get("integrity"):
                    pkg = dep.get("name", name.split("node_modules/")[-1])
                    version = dep["version"]
                    if not re.fullmatch(r"(?:@[\w.-]+/)?[\w.-]+", pkg) or not re.fullmatch(r"\d+\.\d+\.\d+", version):
                        raise ValueError("unsupported_coordinate")
                    url = f"https://registry.npmjs.org/{pkg}/-/{pkg.split('/')[-1]}-{version}.tgz"
                if not re.fullmatch(r"https://registry\.npmjs\.org/[@\w./+-]+\.tgz", url, re.ASCII) or ".." in url:
                    raise ValueError("unsupported_source")
                sri = dep.get("integrity", "")
                cache(sri)
                files[sri] = url
    return files


def stage(entries, pinned):
    private()
    missing = 0
    for sri in entries:
        target = cache(sri)
        algo, value = sri.split("-", 1)
        expected = base64.b64decode(value, validate=True)
        if not target.is_file():
            source = OUT / "deps" / expected.hex()
            if not source.is_file():
                missing += 1
                continue
            save(target, source.read_bytes())
        if hashlib.new(algo, target.read_bytes()).digest() != expected:
            raise ValueError("cache drift")
        if entries[sri] in pinned:
            save(OUT / "packages" / expected.hex(), target.read_bytes())
    print("missing", missing)


def download(item):
    sri, url = item
    if not re.fullmatch(r"https://registry\.npmjs\.org/[@\w./+-]+\.tgz", url, re.ASCII) or ".." in url:
        raise ValueError("bad source")
    cache(sri)
    algo, encoded = sri.split("-",1)
    value = base64.b64decode(encoded, validate=True)
    file = OUT / "deps" / value.hex()
    if file.exists():
        return 0
    expected = value
    if algo == "sha1":
        match = re.fullmatch(r"https://registry\.npmjs\.org/((?:@[\w.-]+/)?[\w.-]+)/-/[\w.-]+-(\d+\.\d+\.\d+(?:-[\w.-]+)?)\.tgz", url)
        if not match:
            raise ValueError("legacy URL")
        meta = json.loads(get("/" + "/".join(match.groups()), 2000000))["dist"]
        if meta["tarball"] != url or not meta["integrity"].startswith("sha512-"):
            raise ValueError("legacy")
        expected = base64.b64decode(meta["integrity"][7:], validate=True)
    data = get(url.removeprefix("https://registry.npmjs.org"), 50000000)
    if hashlib.sha512(data).digest() != expected or hashlib.new(algo, data).digest() != value:
        raise ValueError("digest")
    save(file, data)
    return len(data)


if __name__ == "__main__":
    entries = {}
    pinned = set()
    for row in selection(sys.argv[2:]):
        try:
            deps = dependencies(row)
        except ValueError as e:
            print(row["id"], str(e)[:60])
            continue
        entries.update(deps)
        for side in ("before","after"):
            pinned.add(deps[row["metadata"][side]["integrity"]])
        print(row["id"], len(deps))
    if sys.argv[1] == "stage":
        stage(entries, pinned)
        keys = [sri for sri in entries if not cache(sri).is_file()]
        if keys:
            (OUT / "requests").mkdir(exist_ok=True)
            (OUT / "requests" / (sys.argv[2] + ".json")).write_bytes(encode(keys))
    elif sys.argv[1] == "fetch":
        requested = json.loads((OUT / "requests" / (sys.argv[2] + ".json")).read_bytes())
        with ThreadPoolExecutor(16) as pool:
            jobs = [pool.submit(download, (key, entries[key])) for key in requested]
            failed = 0
            for job in jobs:
                try:
                    job.result()
                except (KeyError, ValueError, OSError) as error:
                    failed += 1
                    if failed < 5:
                        print(str(error)[:90])
            print(len(jobs), "failed", failed)
    else:
        raise SystemExit("stage | fetch")
