"""Verify a round-four custody desk against its separately distributed evidence, offline."""
from collections import Counter
import csv
from datetime import datetime
import json
from pathlib import Path
import re
import sys
from zipfile import ZipFile

from collect import BUMP, check, digest, package
from review_queue import TARGETS, field

LABEL = {"positive": "正例", "negative": "普通反例", "boundary": "边界反例"}
PR_FIELDS = {"url", "title", "author", "created", "files", "commits", "repoId", "repo", "head", "package",
             "old", "new", "identity", "cutoff", "upstream"}


def sheet(path):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        return list(csv.reader(stream))


def checked_rows(rows, key):
    indexed = {row[key]: row for row in rows}
    check(len(indexed) == len(rows), "duplicate_id")
    return indexed


def validate_pins(root, manifest):
    for relative, pin in json.loads(manifest.read_bytes()).items():
        path = (root / relative).resolve()
        check(path.is_relative_to(root.resolve()) and digest(path.read_bytes()) == pin, "file_drift")


def verify_evidence(bundle, prefix, row):
    meta = json.loads(bundle.read(prefix + "pr.json"))
    check(set(meta) == PR_FIELDS and all(meta[k] == row[k] for k in PR_FIELDS - {"upstream", "cutoff"}), "pr")
    commit = row["identity"]["commit"]
    check(meta["upstream"] == row["window"]["upstream"] and meta["cutoff"] == commit["date"] ==
          row["window"]["cutoff"] and commit["sha"] == row["head"] == row["upgrade"]["sha"]
          and commit["parent"] == row["parent"]["sha"], "pr_pair")
    match = BUMP.fullmatch(meta["title"])
    check(match and match.groups() == (row["package"], row["old"], row["new"])
          and row["author"] == "dependabot[bot]" and row["commits"] == 1, "upgrade")
    check(any(load["mode"] == "require" and load["entry"] == row["package"] and not load.get("shadow")
              and load["file"].endswith((".js", ".cjs"))
              and any(hit["path"] == load["file"] and hit["line"] == load["line"]
                      for hit in row["parent"]["matches"]) for load in row["trace"]["loads"]), "commonjs")
    releases = json.loads(bundle.read(prefix + "releases.json"))
    check(releases == row["releases"] and not row["window"].get("gap")
          and any(r["version"] == row["new"] for r in releases), "release_window")
    old, new = (tuple(map(int, row[k].split("."))) for k in ("old", "new"))
    for release in releases:
        body = release["text"]
        check((None if body is None else digest(body.encode())) == release["body"]
              and old < tuple(map(int, release["version"].split("."))) <= new
              and datetime.fromisoformat(release["published"]) <= datetime.fromisoformat(commit["date"]), "release")
    for side, version in (("parent", row["old"]), ("upgrade", row["new"])):
        part = row[side]
        check(part["lockVersion"] in (2, 3) and part["licenses"] and part["matches"], "archive_gate")
        for ext, name in ((".zip", "archive"), (".json", "registry"), (".tgz", "tarball")):
            check(digest(bundle.read(prefix + side + ext)) == part[name], "archive_digest")
        registry = json.loads(bundle.read(prefix + side + ".json"))
        check(registry["name"] == row["package"] and registry["version"] == version
              and registry["dist"]["integrity"] == part["integrity"], "registry")
        package(bundle.read(prefix + side + ".tgz"), part["integrity"], row["package"], version)


def verify(folder):
    desk = folder / "desk"
    validate_pins(desk, desk / "checksums.json")
    validate_pins(folder, desk / "sources.json")
    stats = json.loads((desk / "summary.json").read_bytes())
    targets = sheet(desk / "targets.csv")[1:]
    check([(r[0], r[1]) for r in targets] == [(LABEL[k], str(i + 1)) for k, n in TARGETS.items()
                                              for i in range(n)], "denominators")
    for target in targets:
        check(len(target) == 10 and (target[3] or (target[2] == "缺额" and not any(target[3:]))), "slot")
    slots = checked_rows([r for r in targets if r[3]], 3)
    labels = checked_rows(json.loads((desk / "ai-reviewed.json").read_bytes()), "blind")
    audited = checked_rows([json.loads(line) for line in (desk / "audit.jsonl").read_bytes().splitlines()], "id")
    selected = [r for r in audited.values() if r.get("slot")]
    check({r["id"] for r in selected} == {v["original"] for v in labels.values()}, "selected")
    proofs = checked_rows(json.loads((folder / "prefix-proof.json").read_bytes()), "id")
    prefixes = checked_rows(sheet(desk / "prefixes.csv")[1:], 0)
    check(prefixes.keys() == proofs.keys() == {r["id"] for r in selected if r.get("previous")
                                             and not r["title"].lower().startswith("bump ")}
          and len(proofs) == stats["prefixes"], "prefix_count")
    for key, entry in proofs.items():
        row = audited[key]
        check(entry["ok"] and all(entry["proof"][k] == row[k] for k in ("url", "head", "title", "repoId"))
              and prefixes[key][1:] == [row["url"], row["title"], field(row["package"]), row["old"],
                                        row["new"], row["head"]], "prefix_proof")
    rechecked = checked_rows(sheet(desk / "rechecked.csv")[1:], 0)
    check(set(rechecked) == {p.stem for p in (folder / "recheck").glob("*.json")}
          and len(rechecked) == stats["rechecked"], "rechecked")
    for key, line in rechecked.items():
        row = audited[key]
        window = row["window"]
        check(line[1:8] == [row["url"], field(row["package"]), row["new"], LABEL[row["kind"]],
                             window["cutoff"], str(window["pages"]), str(len(row["releases"]))]
              and line[9] == ("、".join(row["reasons"]) or "入选") and line[10] == row["note"], "recheck_row")
    check(len({r["group"] for r in selected}) == len(selected) == len(slots), "group_reuse")
    for identity in ("package", "source", "repoId", "head"):
        check(len({r[identity] for r in selected}) == len(selected), "identity_reuse")
    history = {value for key, value in json.loads((folder / "prior.json").read_bytes()) if key == "url"}
    candidates = sheet(desk / "candidates.csv")[1:]
    seen = {r[1].lower() for r in candidates}
    check(len(history) == stats["prior"] and len(seen) == stats["unique"] and len(candidates) == stats["hits"]
          and len(seen & history) == stats["overlap"]
          and sorted(seen | history) == json.loads((desk / "history.json").read_bytes()), "history")
    new_urls = seen - history
    check(all(r["url"].lower() in (history if r.get("previous") or r["id"] in rechecked else new_urls)
              for r in selected), "historical_pr")
    counts = Counter(r["kind"] for r in selected)
    check(stats["prior"] == 10669 and stats["after"] == len(history | seen)
          and stats["optimizer"] == "M0" and stats["live"] == "P0" and stats["formal"] == "not_run"
          and stats["humanSigned"] == 0 and stats["targets"] == TARGETS
          and stats["pending"] == {k: counts[k] for k in TARGETS}
          and stats["missing"] == {k: n - counts[k] for k, n in TARGETS.items()}, "counts")
    original = sheet(folder / "blind.csv")
    reviewed = sheet(desk / "ai-reviewed.csv")
    blank = checked_rows(original[1:], 0)
    ai = checked_rows(reviewed[1:], 0)
    check(blank.keys() == labels.keys() == slots.keys() == ai.keys() and original[0] == reviewed[0], "alignment")
    expected = {"blind.csv"}
    with ZipFile(folder / "blind.zip") as bundle:
        check(bundle.read("blind.csv") == (folder / "blind.csv").read_bytes(), "worksheet")
        for key, line in blank.items():
            check(re.fullmatch(r"D[0-9]{3}", key) and len(line) == 19 and not any(line[8:]), "blind_fields")
            target, label = slots[key], labels[key]
            row = audited[label["original"]]
            prefix = "evidence/" + key
            check(line[1:8] == [field(row["package"]), row["old"], row["new"], row["repo"],
                                row["parent"]["sha"], row["head"], prefix], "identity")
            check(row["slot"] == int(target[1]) and not row["reasons"] and target[4] == row["id"]
                  and target[5] == row["url"] and target[6] == line[1] and len(ai[key]) == 19
                  and ai[key][:8] == line[:8], "routing")
            check(ai[key][14] == label["category"] == target[0] == LABEL[row["kind"]]
                  and label["basis"] == row["note"] == target[9] and label["basis"] in ai[key][13]
                  and label["trace"] == row["trace"] and label["identity"] == row["identity"]
                  and label["window"] == row["window"] and label["risk"] is None
                  and label["signature"] is None, "review")
            expected.update(prefix + "/" + name for name in ("pr.json", "releases.json", "parent.zip", "upgrade.zip",
                                                            "parent.json", "upgrade.json", "parent.tgz", "upgrade.tgz"))
            verify_evidence(bundle, prefix + "/", row)
        check(len(bundle.namelist()) == len(expected) and set(bundle.namelist()) == expected, "zip_contents")
    return {"slots": len(targets), "evidence": len(slots), "zipEntries": len(expected),
            "missing": stats["missing"], "blindSha256": digest((folder / "blind.zip").read_bytes())}


if __name__ == "__main__":
    print(json.dumps(verify(Path(sys.argv[1]))))
