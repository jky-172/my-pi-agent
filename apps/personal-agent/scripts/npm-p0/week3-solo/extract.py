"""Project bounded old-source snapshots and excerpts for offline use without extracting paths."""
import json
import re
import sys
from zipfile import ZipFile
from stage import OUT, ROOT, candidates, encode, save, sha256


def scan(c):
    raw = ROOT / (c["id"]+"A.zip")
    if sha256(raw.read_bytes()).hexdigest() != c["sourceDigest"]:
        raise ValueError("old source")
    files, gaps, lines = [], [], []
    total = 0
    with ZipFile(raw) as z:
        for f in z.filelist:
            path = f.filename.split("/", 1)[-1]
            if f.is_dir() or not re.search(r"\.([cm]?[tj]sx?|json|[y]?aml|yml|[cm]?ts|vue|sh|eslintrc)$", path) or path == "package-lock.json":
                continue
            if f.file_size > 512000 or total + f.file_size > 8000000 or re.search(r"(^|/)(dist|coverage|build|vendor|node_modules)/|\.min\.js$", path):
                gaps.append(path)
                continue
            data = z.read(f)
            total += len(data)
            try:
                source = data.decode()
            except UnicodeError:
                gaps.append(path)
                continue
            if path == "package.json":
                manifest = source
            if re.search(r"\.[cm]?[jt]sx?$", path) or path == "tsconfig.json":
                files.append(dict(file=path, source=source))
            terms = [c["package"]]
            if c["package"].startswith("@types/"):
                terms.append(c["package"].split("/")[-1])
            if c["package"].startswith("eslint-plugin-"):
                terms.append("plugin:github")
            for i, text in enumerate(source.splitlines()):
                if any(t in text for t in terms):
                    lines.append([path, i+1, text.strip()[:240]])
    result = dict(caseId=c["id"], package=c["package"], snapshot=c["sha"], files=files,
                  gaps=gaps, manifest=manifest, references=lines)
    save(OUT / "text" / (c["id"]+".json"), encode(result))
    return result


if __name__ == "__main__":
    for row in candidates():
        if (ROOT / (row["id"]+"A.zip")).is_file():
            data = scan(row)
            if not sys.argv[1:] or row["id"] in sys.argv[1:]:
                print(row["id"], len(data["files"]), len(data["gaps"]), len(data["references"]),
                      json.dumps([r for r in data["references"] if r[0] != "package.json"][:4], ensure_ascii=True))
