"""Read only previously obtained public inputs. Never install or import a sampled project."""

from collections import Counter
import csv
import hashlib
from io import StringIO
import json
from pathlib import Path
import re
import sys
import zipfile

if not __debug__ or len(sys.argv) != 2:
    raise SystemExit("python -I -S -B verify-sources.py <public-input-directory>")

base = Path(__file__).parent
folder = Path(sys.argv[1])
sources = json.loads((base / "sources.json").read_text("utf8"))
swe, paper = sources["swe"], sources["tosem"]


def read_blob(spec):
    data = (folder / (spec["name"] + ".raw")).read_bytes()
    assert hashlib.sha256(data).hexdigest() == spec["sha256"]
    assert hashlib.sha1(f"blob {len(data)}\0".encode() + data).hexdigest() == spec["git"]
    return data.decode("utf8")


rows = json.loads(read_blob(swe["hash"]))
npm = [row for row in rows if row["pkgManager"] == "npm"]
assert all(row["versionTo"].startswith("^") for row in npm)
unique = {row["id"]: row for row in npm}
assert all(row == unique[row["id"]] for row in npm)
assert [k for k, n in Counter(row["id"] for row in npm).items() if n > 1] == [swe["duplicate"]["id"]]
repositories = {}
for task in sorted(npm, key=lambda row: row["id"]):
    key = (task["owner"], task["name"])
    if key not in repositories or task["id"] == swe["excerpts"][0]["taskId"]:
        repositories[key] = task
assert list(repositories.values())[:10] == [{k: v for k, v in row.items() if k != "status"} for row in swe["screen"]]
counts = dict(Counter(row["pkgManager"] for row in rows))
counts.update(tasks=len(rows), npmIds=len(unique), npmRepositories=len(repositories))
assert counts == swe["counts"]
for sample in swe["excerpts"]:
    text = read_blob(sample["hash"]).splitlines()
    start = sample["firstLine"] - 1
    excerpt = sample["source"].splitlines()
    assert text[start:start + len(excerpt)] == excerpt
    raw_lock = read_blob(sample["lockHash"])
    lock = json.loads(raw_lock)
    entry = "node_modules/" + unique[sample["taskId"]]["package"]
    assert entry in raw_lock.splitlines()[sample["lockLine"] - 1]
    assert lock["lockfileVersion"] == sample["lock"]["lockfileVersion"]
    assert lock["packages"][entry]["version"] == sample["lock"]["packages"][entry]["version"]

path = folder / "replication_package.zip"
assert hashlib.sha256(path.read_bytes()).hexdigest() == paper["sha256"]
assert hashlib.md5(path.read_bytes()).hexdigest() == paper["md5"]
with zipfile.ZipFile(path) as archive:
    content = archive.read(paper["path"]).decode("utf-8-sig")
changes = list(csv.DictReader(StringIO(content)))
assert len(changes) == paper["rows"]
assert len({r["project"] for r in changes}) == paper["projects"]
assert len({r["commit_id"] for r in changes}) == paper["distinctCommits"]
assert len({(r["project"], r["commit_id"]) for r in changes}) == paper["distinctProjectCommits"]
candidates = sorted(
    (r for r in changes
     if re.fullmatch("(remove|rename|move) (class|module|constant|package)", r["category"])
     and re.search("export|import", r["simplified_content"], re.I)),
    key=lambda r: (r["project"].lower(), r["commit_id"]),
)
assert len(candidates) == paper["candidates"]
for expected, row in zip(paper["screen"], candidates[:5], strict=True):
    assert all(row[key] == expected[key] for key in ("project", "commit_id", "category"))
for item, ref in zip(json.loads((base / "releases.json").read_text("utf8")), sources["releases"], strict=True):
    assert item["id"] == ref["id"]
    body = item["release"]["rawBody"]
    assert hashlib.sha256(body.encode()).hexdigest() == ref["sha256"]
    if ref["lineage"] == "TOSEM-derived":
        assert ref["sourceId"] in body.splitlines()[49]
    else:
        assert unique[ref["sourceId"]]["package"] == item["packageName"]
print(counts, "TOSEM rows", len(changes), "candidates", len(candidates), "releases", len(sources["releases"]))
