"""Build a local review page after the prediction-blind assessment, never a signed answer."""
from collections import Counter
from pathlib import Path
import sys
import re

from audit import PUBLIC, inspect, material, read
from stage import DATA, HERE, OUT, ROOT, candidates, encode, save, sha256

BOOK = OUT / "review"
BATCH = "w3s-1"
OUTCOMES = {"passed": "限定通过", "insufficient": "证据不足", "regression": "可复现回归", "pending": "待补材料"}


def file_hash(path):
    return sha256(path.read_bytes()).hexdigest()


def records():
    notes = read(OUT/"blind.json")
    if list(notes) != [c["id"] for c in candidates()]:
        raise ValueError("review scope")
    held = read(PUBLIC/"origins.json")["hold"]
    for c in candidates():
        case = c["id"]
        r = inspect(c)
        source = read(OUT/"text"/(case+".json"))
        sites = read(OUT/"sites"/(case+".json"))
        outcome, note = notes[case]
        trials = r["rounds"]
        if not note.strip() or outcome not in OUTCOMES:
            raise ValueError("assessment")
        if outcome in ("regression","passed"):
            if len(trials)!=4 or any(k!="check" for k,_,_ in trials):
                raise ValueError("no comparable checks")
            if outcome=="passed" and any(n for _,n,_ in trials):
                raise ValueError("failed check")
            if outcome=="regression" and (trials[0][1] or trials[2][1] or not trials[1][1] or
                                         trials[1]!=trials[3] or trials[1][2]==sha256(b"").hexdigest()):
                raise ValueError("unstable")
        if case in held and outcome!="pending":
            raise ValueError("held origin")
        if not trials:
            hint = "没有四轮回执。"
        elif any(k!="check" for k,_,_ in trials):
            hint = "未能完成四轮相同检查。"
        elif all(not n for _,n,_ in trials):
            hint = "四轮退出码均为零。核实是否触及升级包。"
        elif trials[0][1] or trials[2][1]:
            hint = "原锁已有失败。"
        else:
            hint = "对比目标侧两次诊断和直接绑定。"
        facts = r["facts"]
        pair = read(OUT/"pairs"/(case+".json"))
        if file_hash(ROOT/(case+"A.zip"))!=c["sourceDigest"] or file_hash(ROOT/(case+"B.zip"))!=pair["b"]:
            raise ValueError("source drift")
        for key in (c["oldLock"],c["targetLock"],c["sourceDigest"],c["checkDigest"],pair["oldPackage"],pair["newPackage"]):
            material(key)
        path=OUT/"runs"/(case+".json")
        evidence = dict(caseId=case, refs=r["refs"], runs=file_hash(path) if path.exists() else None,
                        assessment=notes[case],
                        facts=facts, source=sha256(encode(source)).hexdigest(), sites=sites)
        suggestion = f"AI 盲审建议 · {OUTCOMES[outcome]}\n{note}\n\n程序复查 · {hint}"
        if sites["gaps"]:
            suggestion += "\n另核构造器、间接引用或语法缺口\n" + "\n".join(sites["gaps"][:20])
        if case in held:
            suggestion += "\n同源暂停，不可选入。"
        yield dict(caseId=case, package=c["package"], **{"from":c["from"],"to":c["to"]}, facts=facts,
                   input=sha256(encode(pair)).hexdigest(), evidence=sha256(encode(evidence)).hexdigest(),
                   advice=suggestion, sites=sites["sites"], origin="ai", review="pending", suggestion=outcome)


def html(data):
    # No candidate text is interpreted as markup, including a literal closing script tag.
    text = (PUBLIC/"review.html").read_text(encoding="utf8")
    marker = 'id="local" type="application/json">null</script>'
    if text.count(marker)!=1:
        raise ValueError("missing page slot")
    payload=encode(data).decode().replace("<",r"\u003c")
    return text.replace(marker,marker.replace("null",payload)).encode()


def snapshot():
    items=list(records())
    files = {"review.local.html":html(dict(batch=BATCH,mode="preview",items=items)),
             "ai-pending.jsonl":b"".join(encode(row) for row in items)}
    pins = [PUBLIC/"protocol.md",PUBLIC/"origins.json",PUBLIC/"review.html",DATA/"handoff.json",
            *sorted(HERE.glob("*.py")),HERE/"locations.ts",HERE.parent/"isolate.py",HERE.parent/"case.py",
            HERE.parent/"source.py",HERE.parent/"prepare.py",HERE.parent/"prefetch.py",HERE.parent/"week3/screen_collect.py"]
    pins.extend(sorted((HERE.parent/"week3-closeout").glob("*.ts")))
    pins.extend([HERE.parents[2]/"src/analysis/frozen-program.ts",HERE.parents[4]/"package-lock.json"])
    manifest = dict(batch=BATCH,kind="ai_review_only",signed=0,formal=False,
                    files={k:sha256(v).hexdigest() for k,v in files.items()},
                    implementation={str(p.relative_to(HERE.parents[4]).as_posix()):file_hash(p) for p in pins},
                    blind=file_hash(OUT/"blind.json"),counts=dict(Counter(x["suggestion"] for x in items)))
    files["snapshot.json"]=encode(manifest)
    return files,manifest["counts"]


def handoff(folder):
    # Attach the same evidence to a new, validated formal input. A preview can never be signed.
    if HERE.parents[4] in folder.parents or folder==HERE.parents[4]:
        raise ValueError("use external owner storage")
    packets=read(folder/"packets.json")
    if len(packets)!=24 or not (folder/"plan.json").exists():
        raise ValueError("formal preparation required")
    known={row["caseId"]:row for row in records()}
    items=[]
    for p in packets:
        item=known[p["caseId"]]
        if p["caseId"] in read(PUBLIC/"origins.json")["hold"]:
            raise ValueError("origin hold")
        if not re.fullmatch("[a-f0-9]{64}",p["evidence"]):
            raise ValueError("invalid proof reference")
        raw=(folder/"blobs"/p["evidence"]).read_bytes()
        if sha256(raw).hexdigest()!=p["evidence"]:
            raise ValueError("changed proof")
        evidence=read(folder/"blobs"/p["evidence"])
        if evidence["input"]!=p["input"] or evidence["caseId"]!=p["caseId"]:
            raise ValueError("wrong evidence")
        items.append({**item,**p,"facts":"正式证据请按摘要打开原件。下列为初筛取证记录。\n"+item["facts"]})
    save(folder/"owner.html",html(dict(batch=BATCH,mode="formal",items=items)))


if __name__=="__main__":
    if len(sys.argv)==3 and sys.argv[1]=="owner":
        handoff(Path(sys.argv[2]).resolve(strict=True))
    elif sys.argv[1:]==["build"] or (len(sys.argv)==3 and sys.argv[1]=="verify"):
        data,counts=snapshot()
        root=sha256(data["snapshot.json"]).hexdigest()
        if sys.argv[1]=="build":
            for name,raw in data.items():
                save(BOOK/name,raw)
        elif sys.argv[2]!=root or any((BOOK/k).read_bytes()!=v for k,v in data.items()):
            raise ValueError("review drift")
        print(dict(root=root,counts=counts,human=0,formal=False))
    else:
        raise SystemExit("expected build, verify PIN or owner DIR")
