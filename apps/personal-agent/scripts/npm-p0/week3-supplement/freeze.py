"""Freeze a locally verifiable AI review cohort. No signature, formal seal or spending authority."""
from collections import Counter
from hashlib import sha256
import json
import subprocess
import sys

from materials import HERE, OUT, encode, save
from cache_inputs import selection
from evidence import check, read, regression, verify
from casebook import html, snapshot
from stage import DATA

BATCH = "w3s-2"
PUBLIC = DATA.parent / BATCH
BOOK = OUT / "review"
PRIOR = OUT.parent / "w3s-1"
PRIOR_ROOT = "c1e63a572903f6a41e9b5a40d15592d8106a5b2ee2801151c3c68d1f203a1563"
QUOTA = {"regression": 10, "passed": 10, "insufficient": 4}


def digest(raw):
    return sha256(raw).hexdigest()


def controls():
    old, _ = snapshot()
    check(digest(old["snapshot.json"]) == PRIOR_ROOT, "old review")
    for file, data in old.items():
        check((PRIOR/"review"/file).read_bytes() == data, "old files")
    origin = {r["id"]: r for r in read(DATA/"handoff.json")["queue"]}
    counts = Counter()
    for row in map(json.loads, old["ai-pending.jsonl"].splitlines()):
        label = row["suggestion"]
        if label not in ("passed", "insufficient") or counts[label] == QUOTA[label]:
            continue
        case = row["caseId"]
        counts[label] += 1
        source = origin[case]
        yield dict(**row, upstream=source["upstream"], repo=source["repo"].lower(), complete=[])


def additions():
    notes = read(OUT/"blind.json")
    ids = sorted(p.stem for p in (OUT/"runs").glob("*.json"))
    check(ids == sorted(notes), "review coverage")
    result = subprocess.check_output(["node", "--permission", "--allow-fs-read=*", "--conditions=source",
                                      str(HERE/"admit.ts"), *ids])
    groups = {r["id"]: r for r in json.loads(result)}
    rows = sorted(selection(ids), key=lambda c: (c.get("mode") == "ts", c["id"]))
    for row in rows:
        case = row["id"]
        group = groups[case]
        note = notes[case]
        runs = verify(row)
        regression(row, runs)
        check(note["assessment"] == "regression" and note["note"].strip(), "review")
        if group["developmentOnly"] or note["hold"]:
            continue
        src = read(OUT/"text"/(case+".json"))
        refs = read(OUT/"sites"/(case+".json"))
        check(src["snapshot"] == row["sha"] and src["caseId"] == case and src["package"] == row["package"], "source")
        complete = []
        if note["calls"]:
            calls = [r for r in refs["sites"] if r["kind"] == "call"]
            check(not src["gaps"] and len(calls) == note["calls"], "partial calls")
            keys = {(s["file"], s["line"], s["column"]) for s in calls}
            check(len(keys) == len(calls), "duplicate calls")
            statements = {f["file"]: f["source"].splitlines() for f in src["files"]}
            for s in calls:
                line = statements[s["file"]][s["line"]-1]
                check(s["entry"] == row["package"] and line[s["column"]-1:].startswith(s["alias"]), "call drift")
            complete = ["call"]
        receipt = (OUT/"runs"/(case+".json")).read_bytes()
        facts = [row["repo"], row["source"], "旧提交 " + row["sha"], "目标提交 " + row["upgrade"],
                 "Node 18.20.8 · npm 10.8.2 · 断网干净安装，只重放模块加载。"]
        for label, version, log in runs:
            facts.append(f'{label}  {version}  exit={log["exit"]}  {log["sha256"]}')
            if label.endswith("1"):
                facts.append(log["stdout"])
        facts.extend(f'{s["path"]}:{s["line"]}  {s["text"]}' for s in row["metadata"]["before"]["matches"])
        evidence = dict(receipt=digest(receipt), source=digest(encode(src)), refs=refs, assessment=note)
        advice = "AI 初审 · 可复现加载回归\n" + note["note"] + "\n只判定固定环境中的装载，未执行后续业务调用。"
        if complete:
            advice += f'\nAI 核对直接调用 {note["calls"]} 处，待所有者核准完整性。'
        yield dict(caseId=case, package=row["package"], to=row["to"], **{"from":row["from"]},
                   repo=group["repo"], upstream=group["upstream"], input=digest(encode(row)),
                   evidence=digest(encode(evidence)), facts="\n".join(facts), sites=refs["sites"],
                   advice=advice, review="pending", origin="ai", suggestion="regression", complete=complete)


def quotas(rows):
    check(len(rows) == len({r["caseId"] for r in rows}) == len({r["repo"] for r in rows}) == 24, "duplicate or missing")
    check(all(r["origin"] == "ai" and r["review"] == "pending" for r in rows), "unsigned only")
    counts = Counter(r["suggestion"] for r in rows)
    check(counts == QUOTA, "strata")
    libraries = Counter(r["upstream"].lower() for r in rows)
    check(len(libraries) >= 8 and max(libraries.values()) <= 3, "library limit")
    calls = sum("call" in r["complete"] and any(s["kind"] == "call" for s in r["sites"]) for r in rows)
    check(calls >= 8, "call limit")
    return dict(counts=dict(counts), libraries=len(libraries), maximum=max(libraries.values()), completeCalls=calls)


def audit(rows):
    entries = {}
    for file in sorted((OUT/"audit").glob("*.jsonl")):
        for item in map(json.loads, file.read_bytes().splitlines()):
            entries[item["id"]] = item
    selected = {r["caseId"] for r in rows}
    holds = read(OUT/"holds.json")
    notes = read(OUT/"blind.json")
    seen, result = set(), []
    for file in sorted((OUT/"search").glob("*.jsonl"), key=lambda f:int(f.stem)):
        for hit in map(json.loads, file.read_bytes().splitlines()):
            case = hit["id"]
            item = entries.pop(case)
            reason = item.get("reason")
            if hit["source"] in seen:
                reason = "duplicate_pr"
            elif not reason:
                check(hit["source"] == item["source"] and hit["commit"]["parents"] == [item["sha"]] and
                      hit["commit"]["upgrade"] == item["upgrade"], "source registration")
                if case in notes:
                    reason = "selected" if case in selected else "runtime_hold" if notes[case]["hold"] else "exposed_group"
                elif item["package"] == "array-move":
                    reason = "related_source"
                else:
                    reason = holds[case]
            check((case in selected) == (reason == "selected"), "unregistered selection")
            seen.add(hit["source"])
            result.append(dict(id=case, reason=reason))
    check(not entries, "extra records")
    return b"".join(map(encode,result))


def build():
    new = list(additions())
    rows = [*controls(), *new[:10]]
    totals = quotas(rows)
    page = html(dict(batch=BATCH, mode="preview", items=rows)).replace(b"'w3s-1'", b"'w3s-2'")
    files = {"review.local.html":page, "ai-pending.jsonl":b"".join(map(encode,rows)), "screen.jsonl":audit(rows)}
    paths = [OUT/"blind.json", OUT/"holds.json", OUT/"redirect.json", PUBLIC/"protocol.md", PUBLIC/"extension.md", PUBLIC/"typescript.md",
             *HERE.glob("*.py"), *HERE.glob("*.ts"), *HERE.glob("*.mjs.txt")]
    for folder in ("origins","search","audit","runs","sites","text"):
        paths.extend((OUT/folder).glob("*"))
    for row in selection(sorted(p.stem for p in (OUT/"runs").glob("*.json"))):
        for version, meta in zip((row["from"],row["to"]), row["metadata"]["registry"]):
            path = OUT/"registry"/row["id"]/version
            check(digest(path.read_bytes()) == meta["digest"], "registry drift")
            paths.append(path)
    pins = {p.relative_to(HERE.parents[2]).as_posix():digest(p.read_bytes()) for p in sorted(paths)}
    manifest = dict(batch=BATCH, kind="ai_cohort", prior=PRIOR_ROOT, signed=0, formal=False, paid=False,
                    **totals, pins=pins, files={name:digest(raw) for name,raw in files.items()})
    files["ai-freeze.json"] = encode(manifest)
    return files, totals


def main(args):
    check(args == ["freeze"] or (len(args)==2 and args[0] in ("verify","preflight")), "freeze | verify PIN | preflight PIN")
    files, totals = build()
    root = digest(files["ai-freeze.json"])
    if args == ["freeze"]:
        for name, raw in files.items():
            save(BOOK/name, raw)
    else:
        check(root == args[1] and all((BOOK/name).read_bytes() == raw for name,raw in files.items()), "freeze drift")
    print(dict(batch=BATCH, root=root, **totals, owner=0, formal=False))
    if args[0] == "preflight":
        raise SystemExit("AI review only: owner approval, release inputs, execution isolation and budget not verified")


if __name__ == "__main__":
    main(sys.argv[1:])
