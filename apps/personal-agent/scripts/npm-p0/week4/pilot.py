"""Non-formal only. Hash predictions before joining pending AI references. No network or client execution."""
import base64
from collections import Counter
from hashlib import sha256, sha512
from io import BytesIO
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
APP = HERE.parents[2]
ROOT = APP.parents[1]
BATCH = "w4-ai-pilot-1"
PREVIEW = "22cbd0e8eea283eb2b814067b89166ff4995aae4cc0a997852654b422db2e753"
INPUTS = "057b29b1d521730a496b7d04065297c4cb381776e23e37d69d20846d6b56a84d"
MAPPING = "2f63445e06318b915e3c7faf4b4a60fbca019dd5fdca52052a9a0f96dd05d2ff"
NODE = shutil.which("node")
# Windows Node requires SystemRoot even at startup. Do not inherit provider configuration.
ENV = {"SystemRoot": os.environ["SystemRoot"]}


def check(ok, reason):
    if not ok:
        raise ValueError(reason)


def digest(data):
    return sha256(data).hexdigest()


def encode(data):
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()


def pinned(path, expected):
    check(path.is_file() and not path.is_symlink(), "missing")
    raw = path.read_bytes()
    check(digest(raw) == expected, "drift")
    return raw


def write(path, data):
    with path.open("xb") as f:
        f.write(encode(data))


def blob(vault, key):
    check(re.fullmatch("[0-9a-f]{64}", key), "key")
    return pinned(vault/"blobs"/key, key)


def source(raw):
    with ZipFile(BytesIO(raw)) as z:
        check(len(z.filelist) <= 20000 and sum(f.file_size for f in z.filelist) <= 128*1024**2, "zip bound")
        prefix = z.filelist[0].filename
        files, gaps = [], []
        for path in sorted(z.namelist()):
            check(path.startswith(prefix), "prefix")
            file = path[len(prefix):]
            if file != "tsconfig.json" and not re.search(r"\.[cm]?[jt]sx?$", file):
                continue
            check("\\" not in file and all(k not in ("", ".", "..") for k in file.split("/")), "source path")
            try:
                files.append(dict(file=file, source=z.read(path).decode("utf8")))
            except UnicodeDecodeError:
                gaps.append("encoding:"+file)
        check(len(files) == len(set(r["file"] for r in files)), "duplicate")
        return dict(snapshot=digest(raw), files=files, gaps=gaps, manifest=z.read(prefix+"package.json").decode("utf8"))


def package(raw, integrity, name, version):
    check("sha512-"+base64.b64encode(sha512(raw).digest()).decode() == integrity, "package integrity")
    files, size = {}, 0
    # Match registry.ts for DefinitelyTyped archives. Never mix two roots.
    prefix = None
    with tarfile.open(fileobj=BytesIO(raw), mode="r|gz") as tar:
        for item in tar:
            size += item.size
            check(size <= 128*1024**2, "tar bound")
            if not item.isfile() or not re.search(r"\.(?:[cm]?js|json|d\.[cm]?ts)$", item.name):
                continue
            root, _, file = item.name.partition("/")
            # Two archives include both package/./dir and package/dir. Only coalesce byte-identical copies.
            file = file.removeprefix("./")
            if prefix is None:
                check(root=="package" or (name.startswith("@types/") and root==name[7:]), "package root")
                prefix = root
            check(root==prefix and "\\" not in file and
                  all(k not in ("", ".", "..") for k in file.split("/")), "tar path")
            raw_file = tar.extractfile(item).read()
            if file in files:
                check(files[file].encode("utf8")==raw_file, "conflicting tar entries")
            else:
                files[file] = raw_file.decode("utf8")
    manifest = json.loads(files["package.json"])
    check(manifest["name"]==name and manifest["version"]==version, "identity")
    return list(files.items())


def project(vault, item):
    name = item["package"]
    return dict(name=name, client=source(blob(vault,item["sourceDigest"])),
                before=package(blob(vault,item["oldPackage"]),item["oldIntegrity"],name,item["from"]),
                after=package(blob(vault,item["newPackage"]),item["targetIntegrity"],name,item["to"]))


def bundle():
    binary = ROOT/"node_modules"/"@esbuild"/"win32-x64"/"esbuild.exe"
    return subprocess.check_output([str(binary), "scripts/npm-p0/week4/pilot-worker.ts",
        "--bundle", "--platform=node", "--conditions=source", "--format=cjs", "--log-level=error"], cwd=APP)


def require_success(process, stage):
    if process.returncode:
        # Preserve failure types without copying source lines or paths into a public log.
        error = process.stderr.decode("utf8", errors="replace")
        reason = re.findall(r"ERR_[A-Z_]+|\b\w*Error\b|invalid_[a-z_]+|[A-Z]+_DENIED|worker.cjs:\d+|pilot-score.ts:\d+",error)
        raise ValueError((stage,process.returncode,reason[:12]))


def worker(code, mode, rows):
    with TemporaryDirectory() as tmp:
        path = Path(tmp)/"worker.cjs"
        path.write_bytes(code)
        command = [NODE, "--permission", "--allow-fs-read="+str(path), str(path), mode]
        output = subprocess.run(command, cwd=tmp, env=ENV, input=encode(rows), capture_output=True, timeout=240)
        require_success(output,mode)
        result = json.loads(output.stdout)
        check(len(result)==24, "missing predictions")
        return result


def inventory(code):
    files = [HERE/"pilot.py", HERE/"pilot-score.ts", HERE.parent/"week3/score.ts",
             HERE.parents[1]/"evaluation/claims.ts", ROOT/"package-lock.json"]
    return dict(batch=BATCH, formal=False, ownerSigned=False, reference=PREVIEW, inputs=INPUTS,
                worker=digest(code), node=subprocess.check_output([NODE,"-v"]).decode().strip(),
                python=sys.version, files={p.name:digest(p.read_bytes()) for p in files})


def predictions(vault, inputs, code):
    sources = [project(vault, item) for item in inputs]
    results = worker(code,"static",sources)
    rules = []
    for item, result in zip(inputs,results,strict=True):
        window = json.loads(blob(vault,item["releases"]))
        check(all(item[k]==window[k] for k in ("package","from","to","cutoff")), "window")
        rules.append(dict(pool=result["B"],bodies=[r["body"] or "" for r in window["releases"]]))
    orders = worker(code,"rules",rules)
    return [dict(caseId=i["caseId"], source=digest(encode(s)), ruleInput=digest(encode(r)), result=b, rule=o)
            for i,s,r,b,o in zip(inputs,sources,rules,results,orders,strict=True)]


def join_pending(vault, inputs, predictions):
    book = APP/".artifacts/npm-p0/w3s-2/review"
    manifest = json.loads(pinned(book/"ai-freeze.json",PREVIEW))
    check(manifest["signed"]==0 and not manifest["formal"], "wrong register")
    raw = pinned(book/"ai-pending.jsonl",manifest["files"]["ai-pending.jsonl"])
    labels = {p["caseId"]:p for p in map(json.loads,raw.splitlines())}
    mapping = json.loads(pinned(vault/"mapping.json",MAPPING))
    check(len(labels)==24 and {r["original"] for r in mapping}==set(labels), "mapping")
    rows = []
    for i,p,m in zip(inputs,predictions,mapping,strict=True):
        check(p["source"]==digest(encode(project(vault,i))), "source drift")
        window = json.loads(blob(vault,i["releases"]))
        rules = dict(pool=p["result"]["B"], bodies=[r["body"] or "" for r in window["releases"]])
        check(p["ruleInput"]==digest(encode(rules)), "rule drift")
        a = labels[m["original"]]
        check(i["caseId"]==p["caseId"]==m["caseId"] and all(i[k]==a[k] for k in ("from","to","package"))
              and i["repo"].lower()==a["repo"].lower(), "identity")
        language = "TS" if json.loads(blob(vault,i["commands"]))["check"][0]=="tsc" else "JS"
        rows.append({**p, "from":i["from"], "to":i["to"], "upstream":a["upstream"].lower(), "language":language,
                     "preview":{k:a[k] for k in ("sites","complete","origin","review","suggestion")}})
    scored = subprocess.run([NODE,"--conditions=source",str(HERE/"pilot-score.ts")],input=encode(rows),
                            env=ENV,capture_output=True,timeout=60)
    require_success(scored,"scoring")
    return json.loads(scored.stdout)


def rate(n,d):
    return round(n/d,5) if d else None


def metrics(rows, arm):
    cells = [r[arm] for r in rows]
    strict = [c["strict"] for c in cells if c["strict"]]
    tp,fp,fn = (sum(m[k] for m in strict) for k in ("tp","fp","fn"))
    eligible = [r for r in rows if r[arm]["hit"] is not None]
    libraries = {r["upstream"] for r in eligible}
    macro = [sum(r[arm]["hit"] for r in eligible if r["upstream"]==u) /
             sum(r["upstream"]==u for r in eligible) for u in sorted(libraries)]
    flags = {k:sum(r[arm]["flag"] for r in rows if r["outcome"]==k)
             for k in ("regression","passed","insufficient")}
    n = flags["regression"]+flags["passed"]
    misses = Counter("pool" if not r[arm]["known"] else "ranking" for r in eligible if not r[arm]["hit"])
    return dict(hits=sum(r[arm]["hit"] for r in eligible), eligible=len(eligible), macro=rate(sum(macro),len(macro)),
                upstreams=len(libraries), tp=tp,fp=fp,fn=fn, precision=rate(tp,tp+fp), recall=rate(tp,tp+fn),
                f1=rate(2*tp,2*tp+fp+fn), flags=flags, flagPrecision=rate(flags["regression"],n),
                flagRecall=rate(flags["regression"],sum(r["outcome"]=="regression" for r in rows)),
                abstain=len(rows)-sum(flags.values()), misses=dict(misses), ms=round(sum(c["ms"] for c in cells),2))


def summary(rows):
    def pair(arm):
        return dict(Counter("tie" if r["B"]["hit"]==r[arm]["hit"] else "win" if r[arm]["hit"] else "loss"
                            for r in rows if r["B"]["hit"] is not None))
    named = sum(r["named"] for r in rows)
    return dict(batch=BATCH,formal=False,reference="AI pending, no human sign-off",modelCalls=0,tokens=0,
                executedClientCode=False, humanSigned=0, cases=len(rows), libraries=len({r["upstream"] for r in rows}),
                counts=dict(Counter(r["outcome"] for r in rows)), rulesChanged=sum(r["changed"] for r in rows),
                notRun={"A":named,"C":24,"D":24,"E":24},unsupportedA=24-named,
                partialCalls=sum(r["calls"] for r in rows if r["B"]["strict"] is None),
                pairs={arm:pair(arm) for arm in ("R","X")},
                groups={lang:dict(n=len(group),**{a:metrics(group,a) for a in ("B","R","X")})
                        for lang in ("all","JS","TS") if (group:=[r for r in rows if lang=="all" or r["language"]==lang])})


def main(mode, vault, work, *pins):
    check(mode in ("capture","replay") and len(pins)==(0 if mode=="capture" else 1), "usage")
    check(ROOT not in work.parents and work!=ROOT and vault!=work and vault not in work.parents and
          work not in vault.parents, "private storage")
    inputs = list(map(json.loads,pinned(vault/"inputs.jsonl",INPUTS).splitlines()))
    check(len(inputs)==len({i["caseId"] for i in inputs})==24, "size")
    code = bundle()
    binding = inventory(code)
    record = work/"predictions.json"
    seal = work/"pilot-seal.json"
    if mode=="capture":
        check(not work.exists(),"use new destination")
        rows = predictions(vault,inputs,code)
        work.mkdir()
        write(record,rows)
        write(seal,dict(binding=binding,predictions=digest(record.read_bytes())))
        root = digest(seal.read_bytes())
        print("pilot pin",root,flush=True)
    else:
        root = pins[0]
    manifest = json.loads(pinned(seal,root))
    check(manifest["binding"]==binding, "version drift")
    rows = json.loads(pinned(record,manifest["predictions"]))
    scored = join_pending(vault,inputs,rows)
    report = dict(summary(scored), predictionPin=root)
    for name,value in (("paired-private.json",scored),("summary.json",report)):
        if mode=="capture":
            write(work/name,value)
        else:
            check(json.loads((work/name).read_bytes())==value, "replay drift")
    print(json.dumps(report,indent=2))


if __name__=="__main__":
    main(sys.argv[1],Path(sys.argv[2]).resolve(strict=True),Path(sys.argv[3]).resolve(),*sys.argv[4:])
