"""Collect a fixed supplement, excluding first-round contacts before any source routing."""
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import re
import sys
import time

from intake import ARCHIVE_LIMIT, COORD, TITLE, capture, check, digest, history

FIRST = Path(".artifacts/rsi-round1")
PIN = "21638e4d539d9bc44dbc38065d98a2abfa1e6ec8f82bfa4c7bc702cffd03d6d6"


def previous(plan):
    desk = FIRST / "desk"
    raw = (desk / "checksums.json").read_bytes()
    check(digest(raw) == plan["first"] == PIN, "first_drift")
    for name, pin in json.loads(raw).items():
        check(digest((desk / name).read_bytes()) == pin, "first_file_drift")
    rows = list(map(json.loads, (desk / "audit.jsonl").read_bytes().splitlines()))
    check(len(rows) == 494 and len({r["url"].lower() for r in rows}) == 488, "old_count")
    return rows


def exclusions(rows):
    keys = set()
    for r in rows:
        keys.add(("url", r["url"].lower()))
        for field in ("repo", "origin", "upstream"):
            if r.get(field):
                keys.add(("repo", r[field].lower()))
        for field in ("repoId", "source"):
            if r.get(field):
                keys.add((field, r[field]))
        if r.get("package"):
            keys.add(("package", r["package"].lower()))
        if r.get("head"):
            keys.add(("commit", r["head"]))
        for side in ("parent", "upgrade"):
            if r.get(side):
                keys.add(("commit", r[side]["sha"]))
                keys.add(("archive", r[side]["archive"]))
    return keys


def records(root, plan, batch, old, repos, packages):
    detail = {r["source"]: r for r in json.loads((root / "details" / f"{batch}.json").read_bytes())}
    queries = list(map(json.loads, (root / "search" / f"{batch}.jsonl").read_bytes().splitlines()))
    check([q["index"] for q in queries] == list(range(batch, min(batch+10, len(plan["packages"])))), "query_order")
    for q in queries:
        check(q["ok"] and plan["packages"][q["index"]] == q["package"] and len(q["prs"]) <= plan["limit"]
              and q["query"] == plan["query"].replace("{package}", q["package"]), "search_gap")
        for j, pr in enumerate(q["prs"]):
            item = dict(id=f'S{1+q["index"]*plan["limit"]+j:04d}', url=pr["source"],
                        title=pr["title"], created=pr["created"])
            try:
                coord, title = COORD.fullmatch(item["url"]), TITLE.search(item["title"])
                check(coord and ".." not in coord[1] and pr["author"] == "dependabot[bot]", "source")
                item["repo"] = repo = coord[1].lower()
                check(("url", item["url"].lower()) not in old, "first_pr")
                check(title and title[1].lower() == q["package"].lower() and ".." not in title[1], "title")
                item.update(package=title[1], old=title[2], new=title[3])
                check(tuple(map(int, title[2].split("."))) < tuple(map(int, title[3].split("."))), "version")
                check(not exclusions([item]).intersection(old), "first_contact")
                check(repo not in repos and title[1].lower() not in packages, "prior_contact")
                info = detail.get(item["url"])
                check(info, "detail_missing")
                if info.get("error"):
                    raise ValueError(info["error"])
                check(info["commits"] == 1 and info["changed"] in (1, 2), "commit_scope")
                check(info.get("repoId") and (info.get("repo") or "").lower() == repo
                      and re.fullmatch("[0-9a-f]{40}", info.get("sha") or ""), "identity")
                item.update(repoId=info["repoId"], head=info["sha"])
                check(not exclusions([item]).intersection(old), "first_commit")
                check(len(info["files"]) == info["changed"] and set(info["files"]) in
                      ({"package-lock.json"}, {"package-lock.json", "package.json"}), "root_lock")
            except ValueError as err:
                item["blocked"] = str(err)
            yield item


def collect(root):
    plan, repos, packages = history(root)
    old = exclusions(previous(plan))
    for batch in range(0, len(plan["packages"]), 10):
        end = time.monotonic()+600
        while not (root / "details" / f"{batch}.json").is_file():
            check(time.monotonic() < end, "awaiting_search")
            time.sleep(3)
        ready = [r for r in records(root, plan, batch, old, repos, packages) if "blocked" not in r]
        with ThreadPoolExecutor(4) as pool:
            list(pool.map(lambda item: capture(root, item, ARCHIVE_LIMIT), ready))
        print(batch, len(ready), Counter(json.loads((root / "evidence" / r["id"] / "expanded.json").read_bytes())
                                        .get("blocked") for r in ready), flush=True)


if __name__ == "__main__":
    collect(Path(sys.argv[1]))
