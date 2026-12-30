"""Rebuild the historical public sampling frame from read-only Week 9 source downloads."""

import csv
import hashlib
import json
import sys
import zipfile
from io import StringIO
from pathlib import Path

app = Path(__file__).resolve().parents[2]
folder = app / ".artifacts/evaluation/sources"
spec = json.loads((app / "experiments/week-9-10/sources.json").read_text("utf8"))
if not __debug__ or sys.argv[1:] != ["--public-metadata"]:
    raise SystemExit("Use exclude.ts --audit to check the sealed exclusion list.")

hashes = {}


def read(name):
    content = (folder / name).read_bytes()
    hashes[name] = hashlib.sha256(content).hexdigest()
    return content


# The full catalogs include projects that did not reach the manual eligibility screen.
tasks = json.loads(read("swe.raw"))
swe = spec["swe"]
assert hashes["swe.raw"] == swe["hash"]["sha256"]
assert len(tasks) == swe["counts"]["tasks"]
read("replication_package.zip")
paper = spec["tosem"]
assert hashes["replication_package.zip"] == paper["sha256"]
with zipfile.ZipFile(folder / "replication_package.zip") as z:
    evidence = z.read(paper["path"]).decode("utf-8-sig")
rows = list(csv.DictReader(StringIO(evidence)))
projects = sorted({row["project"] for row in rows})
assert len(rows) == paper["rows"] and len(projects) == paper["projects"]

# Only archived GitHub release fields are used. Neither labels nor model outputs are opened.
releases = []
for i in [0, 1, 3, 4, 5, 7, 9, 10, 12, 13, 14, 15, 16, 17, 18]:
    page = json.loads(read(f"api-{i}.json"))
    for item in page if isinstance(page, list) else [page]:
        url = item["url"]
        assert url.startswith("https://api.github.com/repos/") and url.endswith("/releases/" + str(item["id"]))
        releases.append({
            "repository": "/".join(url.split("/")[4:6]),
            "releaseId": item["id"],
            "rawBody": item["body"],
            "tagName": item["tag_name"],
        })
print(json.dumps({
    "hashes": hashes,
    "repositories": sorted({f"{t['owner']}/{t['name']}" for t in tasks}.union(projects)),
    "packages": sorted({t["package"] for t in tasks}),
    "releases": releases,
}, ensure_ascii=True))
