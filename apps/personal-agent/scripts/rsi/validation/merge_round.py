"""Append only missing review slots and verify all archives before preparing the blind worksheet."""
from collections import Counter
import csv
from io import StringIO
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from review_queue import TARGETS, group, render, scan
from supplement import FIRST, PIN, check, digest, exclusions, history, previous, records

BATCHES = [Path(".artifacts/rsi-round2"), Path(".artifacts/rsi-round2b")]


def inputs(folder, row):
    for key, name in [("parent", "parent.zip"), ("upgrade", "upgrade.zip"), ("registry", "registry.json")]:
        path = folder / name
        pin = row[key] if key == "registry" else row[key]["archive"]
        check(not path.is_symlink() and digest(path.read_bytes()) == pin, "evidence_drift")
        yield path


def read_batches(batches):
    first = previous(history(batches[0])[0])
    old = exclusions(first)
    pins = {"rsi-round1/desk/checksums.json": PIN}
    prior, seen, rows, complete, sources = set(), set(), [], [], {}
    for root, prefix in zip(batches, "ST", strict=True):
        plan, repos, packages = history(root)
        check(plan["first"] == PIN and plan["missing"] == {"negative":14, "positive":5, "boundary":0}, "plan_drift")
        prior.update(repos)
        paths = [root / "plan.json"]
        for i in range(0, len(plan["packages"]), 10):
            paths.extend([root / "search" / f"{i}.jsonl", root / "details" / f"{i}.json"])
            counts = Counter()
            for r in records(root, plan, i, old, repos, packages):
                folder = root / "evidence" / r["id"]
                r["id"] = prefix + r["id"][1:]
                rows.append(r)
                url = r["url"].lower()
                if url in seen:
                    r["blocked"] = "duplicate_pr"
                seen.add(url)
                if r.get("blocked"):
                    continue
                counts[r["package"]] += 1
                check(counts[r["package"]] <= plan["perPackage"], "over_limit")
                path = folder / "expanded.json"
                paths.append(path)
                capture = json.loads(path.read_bytes())
                check((capture["head"], capture["url"]) == (r["head"], r["url"]), "capture_drift")
                r.update(capture)
                if not r.get("blocked"):
                    list(inputs(folder, r))
                    sources[r["id"]] = folder
                    complete.append(r)
        pins.update({p.relative_to(root.parent).as_posix():digest(p.read_bytes()) for p in paths})
    check(len({r["id"] for r in rows}) == len(rows), "duplicate_id")
    groups = group(complete, prior)
    for members in groups.values():
        if not old.isdisjoint(exclusions(members)):
            for r in members:
                r["blocked"] = "first_group"
    for root in batches:
        pending = [r for r in complete if not r.get("blocked") and sources[r["id"]].parent.parent == root]
        # Folder numbers are local to the search stratum. Only the merged audit uses a global prefix.
        local = [dict(r, id=sources[r["id"]].name) for r in pending]
        scan(root / "evidence", local)
        for r, item in zip(pending, local, strict=True):
            for key in ("hint", "gaps", "notes", "evidence"):
                r[key] = item[key]
    return first, rows, pins, sources


def fill(first, rows):
    slots = {k:[] for k in TARGETS}
    for r in first:
        if r.get("slot"):
            slots[r["hint"]].append(r)
    for k, count in [("positive",25), ("negative",6), ("boundary",10)]:
        slots[k].sort(key=lambda r:int(r["slot"].split("-")[1]))
        check([r["slot"] for r in slots[k]] == [f"{k}-{i:02d}" for i in range(1,count+1)], "first_slots")
    used = set()
    for kind in ("negative", "positive"):
        offered = [r for r in rows if not r.get("blocked") and r["hint"] == kind]
        for r in sorted(offered, key=lambda x: ("需确认 CommonJS 范围" in x["notes"], len(x["notes"]), x["id"])):
            if r["group"] in used:
                r["blocked"] = "same_group"
            elif len(slots[kind]) >= TARGETS[kind]:
                r["blocked"] = "reserve"
            else:
                used.add(r["group"])
                slots[kind].append(r)
                r["slot"] = f"{kind}-{len(slots[kind]):02d}"
    for r in rows:
        if not r.get("blocked") and not r.get("slot"):
            r["blocked"] = "boundary_full" if r["hint"] == "boundary" else "no_import_hint"
    return slots


def assemble(batches):
    first, rows, pins, sources = read_batches(batches)
    slots = fill(first, rows)
    selected = [r for r in rows if r.get("slot")]
    combined = [r for r in first if r.get("slot")] + selected
    check(exclusions(first).isdisjoint(exclusions(selected)), "first_overlap")
    check(len({r["group"] for r in combined}) == len(combined), "reused_group")
    for r in first:
        if r.get("slot"):
            folder = FIRST / "evidence" / r["id"]
            list(inputs(folder, r))
            sources[r["id"]] = folder
    urls = {r["url"].lower() for r in rows}
    stats = dict(stage="manual_review_pending", formal="not_run", optimizer="M0", live="P0", humanConfirmed=0,
                 firstUnique=488, records=len(rows), unique=len(urls),
                 repeatedPRs=len(urls & {r["url"].lower() for r in first}),
                 archives=sum("group" in r for r in rows),
                 groups=len({r["group"] for r in rows if "group" in r}),
                 targets=TARGETS, added={k:sum(r["hint"]==k for r in selected) for k in TARGETS},
                 pending={k:len(v) for k,v in slots.items()}, missing={k:TARGETS[k]-len(v) for k,v in slots.items()},
                 newFlags=Counter(x for r in selected for x in r["notes"]),
                 allFlags=Counter(x for r in combined for x in r["notes"]),
                 unflaggedByKind=Counter(r["hint"] for r in combined if not r["notes"]),
                 newUnflagged=sum(not r["notes"] for r in selected),
                 totalUnflagged=sum(not r["notes"] for r in combined),
                 disposition=Counter(r.get("blocked","pending") for r in rows))
    return first + rows, slots, stats, pins, sources


def generate(out, data):
    rows, slots, stats, pins, sources = data
    paths = {key:f"../../{directory.parent.parent.name}/evidence/{directory.name}" for key,directory in sources.items()}
    render(out, rows, slots, stats, pins, caption="第二轮补采后", evidence_paths=paths)
    with (out/"blind.csv").open(encoding="utf-8-sig",newline="") as f:
        blind = list(csv.reader(f))[1:]
    check({r[0] for r in blind} == {r["id"] for r in rows if r.get("slot")} and
          len(blind) == sum(stats["pending"].values()) and all(not any(r[9:]) for r in blind), "blind_drift")


def blind_copy(data):
    # Never expose intake strata, screening notes or slot IDs to independent reviewers.
    rows, _, _, _, sources = data
    selected = sorted((r for r in rows if r.get("slot")), key=lambda r:digest(r["url"].encode()))
    with TemporaryDirectory() as tmp:
        desk = Path(tmp)/"desk"
        generate(desk, data)
        with (desk/"blind.csv").open(encoding="utf-8-sig", newline="") as f:
            contents = list(csv.reader(f))
    files = {}
    for i, (line, row) in enumerate(zip(contents[1:], selected, strict=True), 1):
        check(line[0] == row["id"], "blind_order")
        line[0] = f"B{i:03d}"
        line[7] = "evidence/" + line[0]
        line[8] = ""
        for file in inputs(sources[row["id"]], row):
            files[line[7]+"/"+file.name] = file
    sheet = StringIO(newline="")
    csv.writer(sheet).writerows(contents)
    return sheet.getvalue().encode("utf-8-sig"), files


def verify_copy(root, sheet, files):
    check((root / "blind.csv").read_bytes() == sheet, "sheet_drift")
    with ZipFile(root / "blind.zip") as z:
        check(len(z.namelist()) == 1 + len(files) and z.read("blind.csv") == sheet, "blind_zip")
        for name, file in files.items():
            check(z.read(name) == file.read_bytes(), "blind_evidence")


def bundle(root, data):
    sheet, files = blind_copy(data)
    with (root / "blind.csv").open("xb") as f:
        f.write(sheet)
    with ZipFile(root / "blind.zip", "x") as z:
        z.writestr("blind.csv", sheet)
        for name, file in files.items():
            z.write(file, name)
    verify_copy(root, sheet, files)


if __name__ == "__main__":
    root = BATCHES[0]
    desk = root / "desk"
    batch = assemble(BATCHES)
    if sys.argv[1:] == ["verify"]:
        with TemporaryDirectory() as tmp:
            other = Path(tmp)/"compare"
            generate(other, batch)
            for f in other.iterdir():
                check(f.read_bytes() == (desk / f.name).read_bytes(), "output_drift")
        verify_copy(root, *blind_copy(batch))
    elif sys.argv[1:] == ["bundle"]:
        bundle(root, batch)
    elif not sys.argv[1:]:
        generate(desk, batch)
    else:
        raise ValueError("usage")
    print(json.dumps(batch[2]))
