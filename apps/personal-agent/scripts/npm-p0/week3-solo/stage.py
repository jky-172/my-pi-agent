"""Stage pinned public inputs only. Never unpack a candidate on Windows or run package scripts."""
import base64
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256, sha512
import json
from pathlib import Path
import re
import subprocess
import sys
from threading import Lock
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
APP = HERE.parents[2]
DATA = APP / "experiments/npm-p0/week-3-closeout/w3c-1"
OUT = APP / ".artifacts/npm-p0/w3s-1"
BLOBS = OUT / "blobs"
ROOT = OUT / "sources"
WRITE = Lock()
sys.path.insert(0, str(HERE.parent / "week3"))
from screen_collect import LIMIT


def save(path, data):
    if path.exists():
        if path.read_bytes() != data:
            raise ValueError("changed " + path.name)
        return
    path.parent.mkdir(exist_ok=True, parents=True)
    with path.open("xb") as f:
        f.write(data)


def encode(obj):
    return (json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n").encode()


def blob(data):
    key = sha256(data).hexdigest()
    with WRITE:
        save(BLOBS / key, data)
    return key


def candidates():
    raw = (DATA / "handoff.json").read_bytes()
    if sha256(raw).hexdigest() != "24941a724009f46fc03529b53a42861163174c40222ddcf8f6e53d879ddb4c0b":
        raise ValueError("handoff drift")
    return json.loads(raw)["queue"]


def retrieve(url, size):
    for attempt in range(5):
        try:
            # Retrying into stdout can concatenate a partial response and a second ZIP.
            return subprocess.check_output(["curl", "-qfs", "--proto", "=https", "--max-filesize",
                                            str(size), "--max-time", "150", url])
        except subprocess.CalledProcessError as error:
            if attempt == 4 or error.returncode in (22, 63):
                raise


def archive(c, side):
    path = ROOT / (c["id"] + side + ".zip")
    sha = c["sha" if side == "A" else "upgrade"]
    expected = c["sourceDigest"] if side == "A" else target_digest(c["id"])
    if not path.exists():
        data = retrieve(f"https://codeload.github.com/{c['repo']}/zip/{sha}", LIMIT)
        if sha256(data).hexdigest() != expected:
            raise ValueError("download drift")
        save(path, data)
    key = sha256(path.read_bytes()).hexdigest()
    if key != expected:
        raise ValueError("archive drift")
    with ZipFile(path) as z:
        prefix = f"{c['repo'].split('/')[1]}-{sha}/"
        if z.comment != sha.encode() or sum(f.file_size for f in z.filelist) > 128 * 1024**2:
            raise ValueError("identity")
        lock = z.read(prefix + "package-lock.json")
        if blob(lock) != c["oldLock" if side == "A" else "targetLock"] or blob(z.read(prefix + c["check"])) != c["checkDigest"]:
            raise ValueError("materials")
        rows = json.loads(lock)["packages"]
        entry = rows["node_modules/" + c["package"]]
        if entry["version"] != c["from" if side == "A" else "to"] or entry["integrity"] != c["oldIntegrity" if side == "A" else "targetIntegrity"]:
            raise ValueError("lock")
        files = {n[len(prefix):]: sha256(z.read(n)).hexdigest() for n in z.namelist() if not n.endswith("/")}
        manifest = json.loads(z.read(prefix + "package.json"))
        for scope in ("dependencies", "devDependencies"):
            manifest.get(scope, {}).pop(c["package"], None)
        return key, rows, files, manifest


def target_digest(case):
    for path in DATA.glob("trees-*.jsonl"):
        for row in map(json.loads, path.read_bytes().splitlines()):
            if row["id"] == case and row.get("metadata"):
                return row["metadata"]["after"]["archive"]
    raise ValueError("missing archive pin")


def package(entry):
    url = entry["resolved"]
    if not re.fullmatch(r"https://registry\.npmjs\.org/[@\w./+-]+\.tgz", url, re.ASCII) or ".." in url:
        raise ValueError("registry")
    sri = entry["integrity"]
    cache = OUT / "packages" / sha256(sri.encode()).hexdigest()
    raw = cache.read_bytes() if cache.exists() else retrieve(url, 50000000)
    if "sha512-" + base64.b64encode(sha512(raw).digest()).decode() != sri:
        raise ValueError("package")
    save(cache, raw)
    return blob(raw)


def inspect(c):
    try:
        a, left, files, manifest = archive(c, "A")
        b, right, other, updated = archive(c, "B")
        diff = {n for n in files.keys() | other.keys() if files.get(n) != other.get(n)}
        if manifest != updated or diff - {"package.json", "package-lock.json"} or any(n.startswith("node_modules/") for n in files):
            raise ValueError("unexpected delta")
        blob((ROOT / (c["id"] + "A.zip")).read_bytes())
        dep = "node_modules/" + c["package"]
        row = dict(caseId=c["id"], a=a, b=b, oldPackage=package(left[dep]), newPackage=package(right[dep]),
                   compiler=[v.get("node_modules/typescript", {}).get("version") for v in (left, right)],
                   entries=[len(left)-1, len(right)-1], check=c["check"])
        save(OUT / "pairs" / (c["id"]+".json"), encode(row))
        return c["id"], "ok"
    except (ValueError, KeyError, subprocess.CalledProcessError) as exc:
        return c["id"], str(exc)


if __name__ == "__main__":
    if sys.argv[1:] != ["fetch"]:
        raise SystemExit("expected fetch")
    with ThreadPoolExecutor(5) as pool:
        for item in pool.map(inspect, candidates()):
            print(*item, flush=True)
