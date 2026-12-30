"""Check four-round receipts and expose raw evidence for prediction-blind inspection."""
from hashlib import sha256, sha512
import base64
import json
import re
import sys
from zipfile import ZipFile

from execute import CHECKS, TREE_ONLY, command
from materials import ROOT, OUT, encode
from cache_inputs import selection


def read(path):
    return json.loads(path.read_bytes())


def check(condition, message):
    if not condition:
        raise ValueError(message)


def material(key):
    check(re.fullmatch("[a-f0-9]{64}", key), "reference")
    data = (OUT / "blobs" / key).read_bytes()
    check(sha256(data).hexdigest() == key, "blob drift")
    return data


def trace(row, report):
    check(report["caseId"] == row["id"] and material(report["pair"]) == encode(row), "pair drift")
    env = json.loads(material(report["environment"]))
    smoke = json.loads(env["isolation"])
    check(env["npm"].strip() == "10.8.2" and smoke["node"] == "v18.20.8" and
          smoke["network"] == "ENETUNREACH" and smoke["uid"] == 65534, "environment")
    commands = dict(install=CHECKS["install"], tree=TREE_ONLY, check=command(row))
    check(json.loads(material(report["commands"])) == commands, "command drift")
    journal = list(map(json.loads, material(report["runs"]).splitlines()))
    check(len(report["rounds"]) == 4, "four rounds")
    result = []
    for label, record in zip(("A1","B1","A2","B2"), report["rounds"]):
        check("install" in record, "missing installation")
        version = row["from" if label.startswith("A") else "to"]
        for phase, expected in commands.items():
            if phase not in record:
                break
            entry = record[phase]
            proof = json.loads(material(entry["log"]))
            check(proof["phase"] == phase and proof["exit"] == entry["exit"] and
                  sha256(proof["stdout"].encode()).hexdigest() == proof["sha256"], "log mismatch")
            audit = [item for item in journal if item["id"] == label and item["phase"] == phase]
            check(len(audit) == 1 and audit[0]["command"] == ["node", *expected] and
                  audit[0]["exit"] == proof["exit"] and audit[0]["sha256"] == proof["sha256"], "journal")
            if phase == "tree" and not proof["exit"]:
                installed = json.loads(proof["stdout"])["installed"]
                check(installed["node_modules/" + row["package"]] == record["version"] == version, "version")
            if proof["exit"]:
                break
        result.append((label, record.get("version"), proof))
    return result


def regression(row, trials):
    """Require the loader itself to name the selected package and the originating source."""
    site = row["metadata"]["before"]["matches"][0]
    check(len(trials) == 4, "round count")
    for i, (label, version, proof) in enumerate(trials):
        target = i % 2
        check(label == ("A1", "B1", "A2", "B2")[i], "order")
        check(version == row["to" if target else "from"], "installed version")
        check(proof["phase"] == "check" and proof["exit"] == target, "not a regression")
        check(proof["sha256"] == trials[i % 2][2]["sha256"], "unstable diagnostic")
        result = json.loads(proof["stdout"])
        check(result["loaded"] is (not target), "load result")
        check(result["filename"] == "/case/"+site["path"] and result["line"] == site["line"], "binding")
        check(result["entry"].startswith("/case/node_modules/"+row["package"]+"/"), "wrong entry")
        if row.get("mode") == "ts":
            check(result["compiler"] == row["metadata"]["before"]["compiler"] and
                  result["emitted"] == json.loads(trials[0][2]["stdout"])["emitted"], "emit drift")
            origin = result["output"]
            location = f'{origin}:{result["emittedLine"]}:{result["emittedColumn"]}'
        else:
            check(result["column"] == site["column"], "column")
            origin = result["filename"]
            location = f'{origin}:{site["line"]}:{site["column"]}'
        if target:
            check(result["code"] == "ERR_REQUIRE_ESM" and
                  result["message"].startswith(f'require() of ES Module {result["entry"]} from {origin} not supported.') and
                  ("    at " + location) in result["stack"].splitlines(), "unrelated diagnostic")


def verify(row):
    case = row["id"]
    for side, key in (("A", "before"), ("B", "after")):
        meta = row["metadata"][key]
        path = ROOT / (case + side + ".zip")
        check(sha256(path.read_bytes()).hexdigest() == meta["archive"], "archive drift")
        sri = base64.b64decode(meta["integrity"].removeprefix("sha512-"), validate=True)
        check(len(sri) == 64, "package integrity")
        check(sha512((OUT/"packages"/sri.hex()).read_bytes()).digest() == sri, "tarball drift")
        with ZipFile(path) as archive:
            prefix = archive.filelist[0].filename
            check(sha256(archive.read(prefix+"package-lock.json")).hexdigest() == meta["lock"], "lock")
            for site in meta["matches"]:
                check(sha256(archive.read(prefix + site["path"])).hexdigest() == site["digest"], "source")
    return trace(row, read(OUT / "runs" / (case + ".json")))


if __name__ == "__main__":
    for row in selection(sys.argv[1:]):
        case = row["id"]
        print(case, row["repo"], row["package"], row["from"], row["to"])
        for label, version, proof in verify(row):
            print(label, version, proof["phase"], proof["exit"], proof["sha256"][:12],
                  proof["stdout"][:450] if label.endswith("1") else "")
        src = read(OUT / "text" / (case + ".json"))
        print("skipped", len(src["gaps"]))
        paths = {site["path"] for site in row["metadata"]["before"]["matches"]}
        for f in src["files"]:
            if f["file"] in paths or row["package"] in f["source"]:
                for i, line in enumerate(f["source"].splitlines(), 1):
                    if re.search(r"mime|isStream|getPkg|figures|Configstore|urlJoin|" + re.escape(row["package"]), line, re.I):
                        print(f["file"], i, ascii(line[:160]))
