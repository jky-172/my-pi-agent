"""Rebuild a private, prediction-free case book from content-addressed evidence."""
from collections import Counter
import json
import re
import sys
from stage import OUT, DATA, BLOBS, candidates, sha256

PUBLIC = DATA.parent / "w3s-1"


def read(path):
    return json.loads(path.read_bytes())


def material(key):
    if not re.fullmatch("[a-f0-9]{64}", key):
        raise ValueError("invalid digest")
    data = (BLOBS / key).read_bytes()
    if sha256(data).hexdigest() != key:
        raise ValueError("blob drift")
    return data


def inspect(c):
    case = c["id"]
    pair_file = OUT / "pairs" / (case+".json")
    pair = read(pair_file)
    data = read(OUT / "text" / (case+".json"))
    if pair["caseId"] != case or pair["a"] != c["sourceDigest"] or data["snapshot"] != c["sha"]:
        raise ValueError("case drift")
    path = OUT / "runs" / (case+".json")
    locks = [json.loads(material(c[k]))["packages"] for k in ("oldLock","targetLock")]
    gaps = [sum(1 for name, dep in lock.items() if name and not dep.get("inBundle") and
                (not dep.get("resolved") or not dep.get("integrity"))) for lock in locks]
    facts = [f"{c['repo']}   {c['sha']}", f"升级提交 {c['upgrade']}",
             f"传递变化 {c['transitive']} 条。登记入口 {c['check']}。",
             f"两侧锁缺下载地址或完整性记录 {gaps[0]} / {gaps[1]} 条。",
             f"源码投影 {len(data['files'])} 文件，跳过 {len(data['gaps'])} 个生成物或超限文件。"]
    rounds, refs, logs = [], [], []
    if path.exists():
        run = read(path)
        if run["caseId"] != case or run["pair"] != sha256(pair_file.read_bytes()).hexdigest() or len(run["rounds"]) != 4:
            raise ValueError("receipt drift")
        refs = [run["environment"],run["commands"],run["runs"]]
        env = json.loads(material(run["environment"]))
        args = json.loads(material(run["commands"]))["check"]
        rows = [json.loads(line) for line in material(run["runs"]).splitlines()]
        commands = json.loads(material(run["commands"]))
        if json.loads(env["isolation"])["network"] != "ENETUNREACH":
            raise ValueError("isolation")
        facts.extend(["Node " + env["nodeArchive"] + " · npm " + env["npm"].strip(), " ".join(args)])
        for i, (label, receipt) in enumerate(zip(("A1","B1","A2","B2"),run["rounds"])):
            for key in ("install","tree","check"):
                ref = receipt[key]["log"]
                refs.append(ref)
                item = json.loads(material(ref))
                [row] = [r for r in rows if r["id"]==label and r["phase"]==key]
                if row["command"] != ["node", *commands[key]]:
                    raise ValueError("check command drift")
                if item["phase"]!=key or item["exit"]!=row["exit"] or receipt[key]["exit"]!=row["exit"] or item["sha256"]!=row["sha256"]:
                    raise ValueError("receipt mismatch")
                if sha256(item["stdout"].encode()).hexdigest() != item["sha256"]:
                    raise ValueError("non-UTF8 or altered log")
                if item["exit"]:
                    break
                if key=="tree":
                    installed = json.loads(item["stdout"])["installed"]
                    actual = installed["node_modules/"+c["package"]]
                    if actual!=receipt["version"] or actual!=c["to" if i%2 else "from"]:
                        raise ValueError("tree mismatch")
            outcome = f"{label} {receipt.get('version','未核实')} {key} exit={item['exit']}"
            if item["exit"]:
                text = item["stdout"].strip()
                excerpt = text[text.index("npm error code"):] if "npm error code" in text else text
                excerpt = excerpt[:400] or "无诊断输出，无法确认失败原因。"
                if excerpt not in logs:
                    logs.append(excerpt)
                outcome += " #" + str(logs.index(excerpt)+1)
            facts.append(outcome)
            rounds.append((key,item["exit"],item["sha256"]))
        facts.extend(f"#{i+1} {log}" for i,log in enumerate(logs))
    else:
        facts.append("未取得完整执行回执。")
    facts.append("旧源码检索片段（含配置和注释，仅供查证）")
    facts.extend(f"{file}:{line}  {text}" for file,line,text in data["references"][:100])
    return dict(caseId=case, package=c["package"], **{"from":c["from"],"to":c["to"]},
                facts="\n".join(facts), rounds=rounds, refs=refs, gaps=gaps)


if __name__ == "__main__":
    records = [inspect(c) for c in candidates()]
    if sys.argv[1:] == ["raw"]:
        for r in records:
            if r["rounds"]:
                print(r["caseId"],[(k,n,h[:6]) for k,n,h in r["rounds"]])
                for line in r["facts"].splitlines():
                    if line.startswith("#"):
                        print(line[:175])
    else:
        print(Counter(len(r["rounds"]) for r in records))
