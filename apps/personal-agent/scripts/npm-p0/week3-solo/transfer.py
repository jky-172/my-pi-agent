"""Transfer checked receipts into external owner storage, without choosing or signing answers."""
import json
from pathlib import Path
import re
import sys

from audit import inspect, material, read
from casebook import PUBLIC, HERE, OUT, candidates, encode, save, sha256


def export(folder, selection):
    held = set(read(PUBLIC/"origins.json")["hold"])
    registered = {c["id"]:c for c in candidates() if c["id"] not in held}
    ids = [s["caseId"] for s in selection]
    if not ids or ids != [key for key in registered if key in ids]:
        raise ValueError("selection must be unique and in registration order")
    result=[]
    for s in selection:
        case=s["caseId"]
        c=registered[case]
        record = inspect(c)
        if len(record["rounds"]) != 4 or any(k!="check" for k,_,_ in record["rounds"]):
            raise ValueError("needs other independently audited evidence")
        pair=read(OUT/"pairs"/(case+".json"))
        run=read(OUT/"runs"/(case+".json"))
        # The owner supplies the release snapshot, never a placeholder for missing material.
        key=s["releases"]
        if not re.fullmatch("[0-9a-f]{64}",key):
            raise ValueError("release pin")
        release_file=folder/"blobs"/key
        if release_file.is_symlink() or sha256(release_file.read_bytes()).hexdigest()!=key:
            raise ValueError("release drift")
        archive=read(release_file)
        if (archive["package"],archive["from"],archive["to"],archive["cutoff"])!=(c["package"],c["from"],c["to"],c["cutoff"]):
            raise ValueError("release mismatch")
        if not isinstance(archive["releases"],list) or not archive["source"].strip():
            raise ValueError("release source")
        config=dict(caseId=case,environment=run["environment"],commands=run["commands"],
                    oldPackage=pair["oldPackage"],newPackage=pair["newPackage"],releases=key)
        refs = [c["sourceDigest"],c["oldLock"],c["targetLock"],c["checkDigest"],
                pair["oldPackage"],pair["newPackage"],*record["refs"]]
        for ref in set(refs):
            save(folder/"blobs"/ref,material(ref))
        result.append(config)
    save(folder/"settings.json",encode(result))


def proofs(folder, selection):
    filename = "inputs.jsonl" if (folder/"inputs.jsonl").exists() else "review-inputs.jsonl"
    lines=(folder/filename).read_bytes().splitlines()
    if not lines or len(lines)!=len(selection):
        raise ValueError("input count")
    items=[]
    queue={c["id"]:c for c in candidates()}
    for line,s in zip(lines,selection):
        case=s["caseId"]
        c=queue[case]
        row=json.loads(line)
        record=inspect(c)
        run=read(OUT/"runs"/(case+".json"))
        pair=read(OUT/"pairs"/(case+".json"))
        if any(row[k]!=v for k,v in dict(caseId=case,environment=run["environment"],commands=run["commands"],
                oldPackage=pair["oldPackage"],newPackage=pair["newPackage"],releases=s["releases"],
                sourceDigest=c["sourceDigest"],oldLock=c["oldLock"],targetLock=c["targetLock"]).items()):
            raise ValueError("input mismatch")
        probe=json.loads(material(run["commands"]))["check"][0]=="--input-type=module"
        rounds=[]
        for receipt in run["rounds"]:
            check=receipt["check"]
            log=json.loads(material(check["log"]))
            rounds.append(dict(version=receipt["version"],exit=check["exit"],
                               tests=int(probe and log["stdout"].strip()=="checked"),
                               signature=log["sha256"] if check["exit"] and log["stdout"].strip() else "",
                               log=check["log"],tree=receipt["tree"]["log"]))
        if not s["basis"].strip() or not s["scope"].strip():
            raise ValueError("owner must review scope")
        raw=encode(dict(caseId=case,input=sha256(line).hexdigest(),kind="independent_check",
                        basis=s["basis"],scope=s["scope"],artifacts=record["refs"],rounds=rounds))
        ref=sha256(raw).hexdigest()
        save(folder/"blobs"/ref,raw)
        items.append(dict(caseId=case,evidence=ref,publicLog=s["publicLog"]))
    save(folder/"proofs.json",encode(items))


if __name__=="__main__":
    if len(sys.argv)!=3 or sys.argv[1] not in ("export","proofs"):
        raise SystemExit("expected export or proofs and the external owner directory")
    owner=Path(sys.argv[2]).resolve(strict=True)
    if owner==HERE.parents[4] or HERE.parents[4] in owner.parents or (owner/"blobs").is_symlink():
        raise SystemExit("external storage required")
    action=export if sys.argv[1]=="export" else proofs
    action(owner, read(owner/"selection.json"))
