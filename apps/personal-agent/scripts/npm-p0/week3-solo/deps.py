"""Match lock integrity values against the Linux cache and stage only missing public npm tarballs."""
import base64
from concurrent.futures import ThreadPoolExecutor
import hashlib
import http.client
import json
from pathlib import Path
import re
import sys
from threading import local
from zipfile import ZipFile

from stage import HERE, OUT, ROOT, candidates, encode, save

sys.path.insert(0, str(HERE.parent))
from prefetch import cache, private

def dependencies(c):
    files = {}
    for side in "AB":
        with ZipFile(ROOT / (c["id"] + side + ".zip")) as z:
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


def stage():
    private()
    pending = {}
    available = {p.name for p in (OUT / "deps").glob("*")}
    for c in candidates():
        case = c["id"]
        if not (OUT / "pairs" / (case + ".json")).exists():
            continue
        try:
            entries = dependencies(c)
        except ValueError as e:
            print(case, str(e))
            continue
        missing = 0
        for sri, url in entries.items():
            target = cache(sri)
            algo, value = sri.split("-",1)
            expected = base64.b64decode(value, validate=True)
            if not target.is_file():
                source = OUT / "deps" / expected.hex()
                if source.name not in available:
                    pending[sri] = url
                    missing += 1
                    continue
                data = source.read_bytes()
                if hashlib.new(algo, data).digest() != expected:
                    raise ValueError("cache drift")
                save(target, data)
        print(case, len(entries), missing, flush=True)
    (OUT / "needed.json").write_bytes(encode(pending))
    print("missing", len(pending))


client = local()


def get(path, limit):
    for n in range(4):
        try:
            if not getattr(client, "conn", None):
                client.conn = http.client.HTTPSConnection("registry.npmjs.org", timeout=15)
            client.conn.request("GET", path)
            res = client.conn.getresponse()
            data = res.read(limit+1)
            if res.status != 200 or len(data) > limit:
                raise ValueError("registry response")
            return data
        except (OSError, http.client.HTTPException):
            client.conn.close()
            client.conn = None
            if n == 3:
                raise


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
        match = re.fullmatch(r"https://registry\.npmjs\.org/((?:@[\w.-]+/)?[\w.-]+)/-/[\w.-]+-(\d+\.\d+\.\d+)\.tgz", url)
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
    if sys.argv[1:] == ["stage"]:
        stage()
    elif sys.argv[1:] in (["fetch"], ["backfill"]):
        allowed = {}
        for c in candidates():
            if (OUT / "pairs" / (c["id"]+".json")).exists():
                try:
                    allowed.update(dependencies(c))
                except ValueError:
                    continue
        items = json.loads((OUT / "needed.json").read_bytes())
        pending = [(key, allowed[key]) for key in items if key in allowed]
        if sys.argv[1] == "backfill":
            pending.reverse()
        print(len(pending), flush=True)
        with ThreadPoolExecutor(16) as pool:
            failed = size = 0
            jobs = [pool.submit(download, item) for item in pending]
            for n, job in enumerate(jobs):
                try:
                    size += job.result()
                except Exception as e:
                    failed += 1
                    if failed < 4:
                        print(type(e).__name__, str(e)[:80], flush=True)
                if n == 15 and failed == 16:
                    for task in jobs:
                        task.cancel()
                    raise SystemExit("registry unavailable")
                if n % 500 == 0:
                    print(n, size, failed, flush=True)
        print("end", len(pending), size, failed)
    else:
        raise SystemExit("expected stage (WSL) or fetch (Windows)")
