"""Print only old-side uses and the original project's test and runtime declarations."""
from zipfile import ZipFile
import re
import sys
import json

from materials import ROOT, OUT, save, encode


def inspect(row):
    case, name = row["id"], row["pkg"]
    with ZipFile(ROOT / (case + "A.zip")) as z:
        prefix = z.filelist[0].filename
        manifest = json.loads(z.read(prefix+"package.json"))
        print(case, row["commit"]["repo"], name, row["after"], manifest.get("repository"),
              manifest.get("license"), manifest.get("engines"), manifest.get("main"), manifest.get("bin"),
              str(manifest.get("scripts", {}).get("test"))[:100])
        files, gaps = [], []
        for entry in sorted(z.filelist, key=lambda i: i.filename):
            path = entry.filename[len(prefix):]
            if not re.search(r"\.[cm]?[tj]sx?$", path):
                continue
            if entry.file_size > 512000 or re.search(r"(^|/)(dist|coverage|vendor|node_modules)/|\.min\.js$", path):
                gaps.append(path)
                continue
            text = z.read(entry).decode("utf8", errors="replace")
            files.append(dict(file=path, source=text))
            if name not in text:
                continue
            for i, line in enumerate(text.splitlines(), 1):
                if name in line and ("require" in line or "import" in line):
                    print(path, i, ascii(line[:150]))
        save(OUT/"text"/(case+".json"), encode(dict(caseId=case, package=name, snapshot=row["commit"]["parents"][0],
                                                   files=files, gaps=gaps)))


if __name__ == "__main__":
    for file in sorted((OUT / "search").glob("*.jsonl")):
        for row in map(json.loads, file.read_bytes().splitlines()):
            if (ROOT / (row["id"] + "B.zip")).exists() and (not sys.argv[1:] or row["id"] in sys.argv[1:]):
                inspect(row)
