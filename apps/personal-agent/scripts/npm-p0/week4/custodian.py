"""Read pinned originals only in custody. Never print the mapping or per-case material."""
import base64
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess
import sys
from urllib.parse import quote
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "week3-supplement"))
from freeze import build, PRIOR, OUT, selection, digest, read, check, encode
from stage import candidates, target_digest
from audit import material
from evidence import material as supplement

PIN = "22cbd0e8eea283eb2b814067b89166ff4995aae4cc0a997852654b422db2e753"
CACHE = OUT.parent / "w4-releases-1"


def originals():
    files, _ = build()
    check(digest(files["ai-freeze.json"]) == PIN and all(
        (OUT / "review" / name).read_bytes() == raw for name, raw in files.items()), "preview")
    return list(map(json.loads, files["ai-pending.jsonl"].splitlines()))


def retain(path, raw):
    check(not path.is_symlink(), "link")
    if path.exists():
        check(path.read_bytes() == raw, "changed file")
    else:
        with path.open("xb") as out:
            out.write(raw)


def pages(repo, fetch):
    # Public repository coordinates only. No credentials, case IDs or downstream queries.
    check(re.fullmatch(r"[\w-]+/[\w.-]+", repo, re.ASCII) and ".." not in repo, "repository")
    folder = CACHE / sha256(repo.encode()).hexdigest()
    check(not CACHE.is_symlink() and not folder.is_symlink(), "cache")
    if fetch:
        folder.mkdir(parents=True, exist_ok=True)
    result = []
    for n in range(1, 51):
        path = folder / f"{n}.json"
        url = f"https://api.github.com/repos/{repo}/releases?per_page=100&page={n}"
        if not path.exists() and fetch:
            try:
                response = subprocess.check_output(["curl", "-qs", "--proto", "=https", "--max-time", "25", "-w", "\n%{http_code}",
                                               "--max-filesize", "16000000", url], stderr=subprocess.DEVNULL)
                raw, status = response.rsplit(b"\n", 1)
                if status != b"200":
                    reason = "http_" + status.decode("ascii")
                    retain(folder / f"{n}.gap", reason.encode())
                    return result, reason
                check(isinstance(json.loads(raw), list), "response")
                retain(path, encode(dict(url=url, at=datetime.now(timezone.utc).isoformat(),
                                         raw=raw.decode("utf8"), sha256=digest(raw))))
            except subprocess.CalledProcessError as error:
                return result, "curl_" + str(error.returncode)
        if not path.exists():
            failure = folder / f"{n}.gap"
            if failure.exists():
                reason = failure.read_text(encoding="ascii")
                check(re.fullmatch(r"http_[0-9]{3}", reason), "reason")
                return result, reason
            return result, "not_cached"
        page = read(path)
        check(page["url"] == url and digest(page["raw"].encode()) == page["sha256"], "page")
        entries = json.loads(page["raw"])
        check(isinstance(entries, list) and len(entries) <= 100, "page length")
        result.append(page)
        if len(entries) < 100:
            return result, None
    return result, "page_limit"


def targeted(row, fetch):
    # A deep page may be unavailable even when a target tag is addressable.
    repo = row["upstream"].lower()
    folder = CACHE / sha256(repo.encode()).hexdigest()
    target = row["to"]
    matches = []
    for tag in [target, "v"+target, row["package"]+"@"+target]:
        url = "https://api.github.com/repos/"+repo+"/releases/tags/"+quote(tag, safe="")
        path = folder / (digest(url.encode()) + ".tag")
        if fetch and not path.exists():
            try:
                raw = subprocess.check_output(["curl", "-qfs", "--proto", "=https", "--max-time", "20",
                                               "--max-filesize", "16000000", url], stderr=subprocess.DEVNULL)
                check(json.loads(raw)["tag_name"] == tag, "tag")
                retain(path, encode(dict(url=url, at=datetime.now(timezone.utc).isoformat(),
                                         raw=raw.decode(), sha256=digest(raw))))
            except subprocess.CalledProcessError:
                continue
        if path.exists():
            data = read(path)
            check(data["url"] == url and digest(data["raw"].encode()) == data["sha256"], "tag drift")
            matches.append(data)
    return matches


def collect(rows):
    from collections import Counter
    repos = sorted({r["upstream"].lower() for r in rows})
    counts = Counter()
    for repo in repos:
        data, reason = pages(repo, True)
        counts["pages"] += len(data)
        counts[reason or "complete"] += 1
        if reason:
            for row in rows:
                if row["upstream"].lower() == repo:
                    counts["tagSnapshots"] += len(targeted(row, True))
    print(dict(libraries=len(repos), **counts))


def test_reference(c, old_path, new_path, expected, put):
    """The legacy filename scan could pick an empty mock. Bind a real test file, never a test result."""
    check(digest(old_path.read_bytes()) == c["sourceDigest"] and digest(new_path.read_bytes()) == expected, "archives")
    with ZipFile(old_path) as old, ZipFile(new_path) as new:
        a, b = old.filelist[0].filename, new.filelist[0].filename
        check(old.read(a+c["check"]) == new.read(b+c["check"]) == b"", "empty reference")
        paths = sorted(name[len(a):] for name in old.namelist() if name.startswith(a))
        for path in paths:
            if not re.fullmatch(r"(?:tests?|__tests__)/(?:[\w.-]+/)*[\w.-]+\.(?:test|spec)\.[cm]?[jt]sx?", path):
                continue
            if re.search(r"/(?:mocks?|fixtures?)/", path) or not old.read(a+path).strip():
                continue
            raw = old.read(a+path)
            check(raw == new.read(b+path), "changed test")
            return dict(c, check=path, checkDigest=put(raw))
    raise ValueError("missing test reference")


def load(row, prior, extra, put):
    key = row["caseId"]
    if key in prior:
        c = prior[key]
        pair = read(PRIOR / "pairs" / (key + ".json"))
        for ref in [c["oldLock"], c["targetLock"], c["sourceDigest"], c["checkDigest"],
                    pair["oldPackage"], pair["newPackage"]]:
            check(put(material(ref)) == ref, "control blob")
        check(c["repo"].lower() == row["repo"].lower() and c["upstream"].lower() == row["upstream"].lower(), "identity")
        if c["checkDigest"] == digest(b""):
            folder = PRIOR / "sources"
            c = test_reference(c, folder/(key+"A.zip"), folder/(key+"B.zip"), target_digest(key), put)
        return c, PRIOR, material
    raw = extra[key]
    check(digest(encode(raw)) == row["input"], "pair")
    m = raw["metadata"]
    a, b = m["before"], m["after"]
    for side, meta in [("A", a), ("B", b)]:
        path = OUT / "sources" / (key + side + ".zip")
        if side == "A":
            check(put(path.read_bytes()) == meta["archive"], "source")
        with ZipFile(path) as z:
            prefix = z.filelist[0].filename
            check(put(z.read(prefix+"package-lock.json")) == meta["lock"], "lock")
            check(put(z.read(prefix+meta["check"])) == a["checkDigest"], "check")
        sri = base64.b64decode(meta["integrity"][7:], validate=True)
        put((OUT / "packages" / sri.hex()).read_bytes())
    c = {k:raw[k] for k in ("package", "from", "to", "sha", "upgrade", "cutoff", "source")}
    c.update(id=key, repo=row["repo"], upstream=row["upstream"], exposure="metadata",
             license=next(iter(a["licenses"].values()))[0], check=a["check"], checkDigest=a["checkDigest"],
             sourceDigest=a["archive"], oldLock=a["lock"], targetLock=b["lock"],
             oldIntegrity=a["integrity"], targetIntegrity=b["integrity"], transitive=len(m["transitive"]))
    return c, OUT, supplement


def bind(rows, folder, mode):
    # Internal pipes are consumed by custody.ts only. The public CLI emits counts.
    prior = {c["id"]:c for c in candidates()}
    extra = {c["id"]:c for c in selection([r["caseId"] for r in rows if r["caseId"] not in prior])}
    check(folder.resolve() == folder and HERE.parents[4] not in [folder, *folder.parents], "external storage")
    blobs = folder / "blobs"
    check(not blobs.is_symlink(), "blobs")
    if mode == "stage":
        blobs.mkdir(exist_ok=True)

    def put(raw):
        ref = digest(raw)
        if mode == "stage":
            retain(blobs / ref, raw)
        elif mode == "verify":
            check((blobs / ref).read_bytes() == raw, "blob")
        return ref

    result = []
    for row in rows:
        key = row["caseId"]
        c, root, get = load(row, prior, extra, put)
        packages = []
        for side in ("old", "target"):
            sri = c[side+"Integrity"]
            path = sha256(sri.encode()).hexdigest() if root == PRIOR else base64.b64decode(sri[7:]).hex()
            packages.append(put((root / "packages" / path).read_bytes()))
        rounds, refs = [], []
        path = root / "runs" / (key + ".json")
        if path.exists():
            run = read(path)
            refs = [put(path.read_bytes()), run["commands"], run["environment"], run["runs"]]
            for ref in refs[1:]:
                put(get(ref))
            for receipt in run["rounds"]:
                for phase in ("install", "tree", "check"):
                    if phase in receipt:
                        refs.append(put(get(receipt[phase]["log"])))
                if "check" in receipt:
                    log = receipt["check"]
                    rounds.append(dict(version=receipt["version"], exit=log["exit"], log=log["log"],
                                       signature=json.loads(get(log["log"]))["sha256"], tree=receipt["tree"]["log"]))
        data, reason = pages(row["upstream"].lower(), False)
        tags = targeted(row, False) if reason else []
        result.append(dict(candidate=c, preview=row, packages=packages, refs=refs, rounds=rounds,
                           pages=[put(encode(p)) for p in data+tags], gap=reason, archive=data, tags=tags))
    sys.stdout.buffer.write(encode(result))


if __name__ == "__main__":
    try:
        items = originals()
        if sys.argv[1:] == ["fetch"]:
            collect(items)
        elif len(sys.argv) == 3 and sys.argv[1] in ("stage", "verify", "inspect") and not sys.stdout.isatty():
            bind(items, Path(sys.argv[2]), sys.argv[1])
        else:
            raise ValueError("mode")
    except Exception:
        raise SystemExit("custody material unavailable or invalid")
