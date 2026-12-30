"""Build a private, provisional desk and a separate blind worksheet. No independent verdicts."""
from collections import Counter
import csv
from html import escape
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

from intake import candidates, check, digest, encode, history, save, source

TARGETS = {"positive": 30, "negative": 20, "boundary": 10}
NAMES = {"positive": "正例线索", "negative": "普通反例线索", "boundary": "边界反例线索"}


def scan(folder, rows):
    program = Path(__file__).with_name("hints.ts").resolve()
    for n in range(0, len(rows), 8):
        batch = rows[n:n+8]
        lines = []
        for r in batch:
            raw = (folder / r["id"] / "parent.zip").read_bytes()
            check(digest(raw) == r["parent"]["archive"], "parent_drift")
            files = source(raw)["files"]
            check(digest(encode(sorted(digest(f["source"].encode()) for f in files))) == r["source"], "file_drift")
            lines.append(encode(dict(name=r["package"], files=files)))
        raw = subprocess.check_output(["node", "--permission", "--allow-fs-read=*", str(program)],
                                      input=b"".join(lines), timeout=90)
        for row, hint in zip(batch, map(json.loads, raw.splitlines()), strict=True):
            row.update(hint)
            notes = []
            if not row["origin"]:
                notes.append("核实原仓库")
            if not row["parent"]["licenseFile"]:
                notes.append("缺根目录许可文件")
            if any(row[k]["lockVersion"] == 1 for k in ("parent", "upgrade")):
                notes.append("旧版锁")
            if row["module"] or not any(h["kind"] == "load" and h["mode"] == "require" for h in row["evidence"]):
                notes.append("需确认 CommonJS 范围")
            if row["gaps"]:
                notes.append("含跳过文件")
            row["notes"] = notes


def group(rows, prior):
    # Resolve connected groups before selecting a representative, including repository role reversal.
    roots = list(range(len(rows)))
    owners = {}

    def find(i):
        while roots[i] != i:
            roots[i] = roots[roots[i]]
            i = roots[i]
        return i

    for i, r in enumerate(rows):
        repos = {v.lower() for v in (r["repo"], r["origin"], r["upstream"]) if v}
        keys = [("repo", k) for k in repos] + [
            ("id", r["repoId"]), ("files", r["source"]), ("commit", r["head"]),
            ("commit", r["parent"]["sha"]), ("package", r["package"].lower()),
            ("migration", r["package"].lower(), r["old"], r["new"])]
        for k in keys:
            a, b = find(i), find(owners.setdefault(k, i))
            roots[max(a, b)] = min(a, b)
    groups = {}
    for i, r in enumerate(rows):
        groups.setdefault(find(i), []).append(r)
    for i, members in groups.items():
        exposed = any(v and v.lower() in prior for r in members for v in (r["repo"], r["origin"], r["upstream"]))
        for r in members:
            r["group"] = rows[i]["id"]
            if exposed:
                r["blocked"] = "prior_group"
    return groups


def allocate(rows):
    slots = {k: [] for k in TARGETS}
    used = set()
    # Prefer in-scope, complete archives. Stable PR search order breaks ties.
    for r in sorted(rows, key=lambda x: (len(x.get("notes", [])), x["id"])):
        if r.get("blocked"):
            continue
        k = r["hint"]
        if k not in slots:
            r["blocked"] = "no_import_hint"
        elif r["group"] in used:
            r["blocked"] = "same_group"
        elif len(slots[k]) == TARGETS[k]:
            r["blocked"] = "reserve"
        else:
            used.add(r["group"])
            slots[k].append(r)
            r["slot"] = k + "-" + str(len(slots[k])).zfill(2)
    return slots


def load_batch(root):
    plan, prior, _ = history(root)
    check(plan["denominators"] == TARGETS, "targets")
    indexes = range(0, len(plan["packages"]), 10)
    paths = [root / "plan.json", *sorted((root / "retry").glob("*.json"))]
    seen, seen_queries, rows = set(), [], []
    for i in indexes:
        path = root / "search" / f"{i}.jsonl"
        paths.append(path)
        for q in map(json.loads, path.read_bytes().splitlines()):
            check(q["query"] == plan["query"].replace("{package}", q["package"]), "query")
            seen_queries.append(q["index"])
            check(q["ok"], "search_gap")
        for section in ("metadata", "extra"):
            paths.append(root / section / f"{i}.json")
    check(seen_queries == list(range(len(plan["packages"]))) and all(p.is_file() for p in paths), "missing_batch")
    for section in ("metadata", "extra"):
        rows.extend(candidates(root, indexes, section))
    rows.sort(key=lambda r: r["id"])
    check(len({r["id"] for r in rows}) == len(rows), "duplicate_slot")
    complete = []
    for r in rows:
        url = r["url"].lower()
        if url in seen:
            r["blocked"] = "duplicate_pr"
        seen.add(url)
        if r.get("blocked"):
            continue
        folder = root / "evidence" / r["id"]
        capture = folder / "verified.json"
        paths.append(capture)
        item = json.loads(capture.read_bytes())
        extra = folder / "expanded.json"
        if extra.is_file():
            check(item.get("blocked") in ("curl_63", "zip_size"), "invalid_retry")
            paths.append(extra)
            item = json.loads(extra.read_bytes())
        check((item["url"], item["head"]) == (r["url"], r["head"]), "capture_drift")
        r.update(item)
        if not r.get("blocked"):
            check(digest((folder / "upgrade.zip").read_bytes()) == r["upgrade"]["archive"] and
                  digest((folder / "registry.json").read_bytes()) == r["registry"], "evidence_drift")
            complete.append(r)
    groups = group(complete, prior)
    scan(root / "evidence", [r for r in complete if not r.get("blocked")])
    slots = allocate(rows)
    selected = [r for r in rows if r.get("slot")]
    check(len({r["group"] for r in selected}) == len(selected), "group_reuse")
    summary = dict(stage="manual_review_pending", formal="not_run", optimizer="M0", live="P0",
                   searches=len(seen_queries), records=len(rows), unique=len(seen), archives=len(complete),
                   linkedGroups=len(groups), targets=TARGETS, pending={k: len(v) for k, v in slots.items()},
                   missing={k: TARGETS[k]-len(v) for k, v in slots.items()}, humanConfirmed=0,
                   flagged=Counter(note for r in selected for note in r["notes"]),
                   withoutFlags=Counter(r["hint"] for r in selected if not r["notes"]),
                   disposition=Counter(r.get("blocked", "pending") for r in rows))
    check(sum(summary["disposition"].values()) == len(rows), "denominator")
    return rows, slots, summary, {p.relative_to(root).as_posix(): digest(p.read_bytes()) for p in paths}


def field(value):
    text = str(value)
    return "'" + text if text.lstrip().startswith(("=", "+", "-", "@")) else text


def spreadsheet(path, rows):
    with path.open("x", newline="", encoding="utf-8-sig") as f:
        writer = csv.writer(f)
        for row in rows:
            writer.writerow(map(field, row))


def render(out, rows, slots, summary, pins, *, caption="首轮", evidence_paths=None):
    out.mkdir(mode=0o700)
    save(out / "audit.jsonl", b"".join(map(encode, rows)))
    save(out / "summary.json", encode(summary))
    save(out / "sources.json", encode(pins))
    blind = [["编号", "包", "旧版本", "新版本", "下游仓库", "父提交", "升级提交", "证据目录", "需核实",
              "身份与许可", "血缘与排重", "发布区间与包完整性", "扫描范围", "全部调用位置或无调用依据", "类别",
              "风险依据", "争议或排除理由", "复核人", "日期"]]
    for r in sorted((r for r in rows if r.get("slot")), key=lambda item: digest(item["url"].encode())):
        location = evidence_paths[r["id"]] if evidence_paths is not None else "../evidence/" + r["id"]
        blind.append([r["id"], r["package"], r["old"], r["new"], r["repo"], r["parent"]["sha"], r["head"],
                      location, "、".join(r["notes"]), *([""] * 10)])
    spreadsheet(out / "blind.csv", blind)
    spreadsheet(out / "candidates.csv", [["编号", "PR", "标题", "创建时间", "处理状态", "关联组", "槽位"]] +
                [[r["id"], r["url"], r["title"], r["created"], r.get("blocked", "pending"), r.get("group", ""),
                  r.get("slot", "")] for r in rows])
    desk = [["目标", "序号", "状态", "编号", "依赖升级", "下游仓库", "上游仓库", "PR", "父提交定位", "待核实"]]
    for k, count in TARGETS.items():
        for i in range(count):
            if i >= len(slots[k]):
                desk.append([NAMES[k], i+1, "缺额", *([""] * 7)])
                continue
            r = slots[k][i]
            loc = " / ".join(f'{h["file"]}:{h["line"]} ({h["kind"]})' for h in r["evidence"])
            desk.append([NAMES[k], i+1, "待复核", r["id"], f'{r["package"]} {r["old"]} → {r["new"]}',
                         r["repo"], r["upstream"], r["url"], loc, "、".join(r["notes"]) or "常规复核"])
    spreadsheet(out / "targets.csv", desk)
    html = [f'<!doctype html><html lang="zh"><meta charset="utf-8"><title>RSI {escape(caption)}候选复核</title>',
            '<style>body{font:15px/1.6 system-ui;color:#173243;margin:3%}table{border-collapse:collapse;width:100%}',
            'th,td{padding:9px;text-align:left;border-bottom:1px solid #dce3e7;overflow-wrap:anywhere}',
            'th{position:sticky;top:0;background:#123f4c;color:white}tr.empty{color:#687986;background:#fafafa}',
            'td:nth-child(1){min-width:6em}td:nth-child(3){min-width:4em}td:nth-child(9){max-width:22em}</style>',
            f'<h1>RSI {escape(caption)}候选复核 · 保管方用</h1>',
            ('<p>分类仅作分流，未签认。独立盲标请单独分发 blind.csv 和对应证据，不展示此页或候选分流表。</p>'
             if evidence_paths is None else
             '<p>分类仅作分流，未签认。独立复核只使用上一级目录的 blind.zip，不分发本目录的任何文件。</p>'),
            '<p>' + '　'.join(f'{NAMES[k]} {len(slots[k])}/{n}' for k, n in TARGETS.items()) +
            '　人工确认 0/60　正式验证未运行</p><table><thead><tr>']
    html.extend("<th>"+escape(c)+"</th>" for c in desk[0])
    html.append("</tr></thead><tbody>")
    for row in desk[1:]:
        html.append('<tr class="empty">' if row[2] == "缺额" else "<tr>")
        for j, c in enumerate(row):
            value = escape(str(c))
            if j == 7 and value:
                value = f'<a href="{value}" rel="noreferrer">PR</a>'
            html.append("<td>"+value+"</td>")
        html.append("</tr>")
    html.append("</tbody></table></html>")
    save(out / "review.html", "\n".join(html).encode())
    save(out / "checksums.json", encode({f.name: digest(f.read_bytes()) for f in sorted(out.iterdir())}))


if __name__ == "__main__":
    batch = load_batch(Path(sys.argv[1]))
    target = Path(sys.argv[2])
    if sys.argv[3:] == ["verify"]:
        with TemporaryDirectory() as tmp:
            expected = Path(tmp) / "replay"
            render(expected, *batch)
            for f in expected.iterdir():
                check(f.read_bytes() == (target / f.name).read_bytes(), "queue_drift")
    else:
        render(target, *batch)
    print(json.dumps(batch[2]))
