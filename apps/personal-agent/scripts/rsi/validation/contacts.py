"""Build a partial development exclusion inventory from existing search metadata, never from labels."""
from hashlib import sha256
import json
from pathlib import Path
import re
import sys

BASE = Path("experiments/npm-p0")
W3 = BASE / "week-3"
CLOSE = BASE / "week-3-closeout"


def build(out, previous):
    sources, prs, refs, identities = {}, {}, [], []

    def load(path):
        raw = path.read_bytes()
        sources[path.as_posix()] = sha256(raw).hexdigest()
        return list(map(json.loads, raw.splitlines())) if path.suffix == ".jsonl" else json.loads(raw)

    def add(url, path):
        match = re.fullmatch("https://github.com/([^/]+/[^/]+)/pull/[0-9]+", url, re.I)
        if not match:
            raise ValueError("invalid PR coordinate")
        record = prs.setdefault(url.lower(), dict(url=url.lower(), repo=match[1].lower(), files=[]))
        if path.as_posix() not in record["files"]:
            record["files"].append(path.as_posix())

    titles = W3 / "search.json"
    for group in load(titles)["titles"].values():
        for url, *_ in group:
            add(url, titles)
    local = sorted(Path(".artifacts/npm-p0/w3s-2/search").glob("*.jsonl"))
    if len(local) != 14:
        raise ValueError("incomplete local search history")
    for path in [W3 / "screen/titles.jsonl", CLOSE / "w3c-1/search-1.jsonl",
                 CLOSE / "w3c-1/search-2.jsonl", *local]:
        for row in load(path):
            add(row["source"], path)
    for path in [BASE / "registration/candidates.jsonl", W3 / "inputs.jsonl", W3 / "screen/handoff-v2.json",
                 CLOSE / "w3c-1/handoff.json"]:
        data = load(path)
        for row in data if isinstance(data, list) else data.get("queue", data.get("candidates")):
            if row["source"].startswith("https://"):
                add(row["source"], path)
            refs.append(dict(file=path.as_posix(), packageName=row.get("packageName", row.get("package")),
                             **{key: row[key] for key in ("repo", "sha", "upgrade", "upstream", "from", "to",
                                                           "sourceDigest", "oldLock", "targetLock") if key in row}))
    for path in [W3 / "screen/identity.jsonl", CLOSE / "w3c-1/identity.jsonl",
                 CLOSE / "w3c-1/identity-2.jsonl", CLOSE / "w3c-1/redirect.json"]:
        data = load(path)
        for item in data if isinstance(data, list) else [data]:
            if "source" in item:
                add(item["source"], path)
            identities.append(dict(file=path.as_posix(), **{k: item[k] for k in
                              ("name", "id", "current", "fork", "source", "blob", "hash") if k in item}))
    origins = load(CLOSE / "w3s-1/origins.json")
    aliases = [*origins["otherAliases"].values(), "lowlighter/metrics"]
    if len(prs) < 2101 or len(refs) < 57:
        raise ValueError("incomplete development contacts")
    for folder in previous:
        path = folder / "index.json"
        batch = load(path)
        if batch["mode"] != "fetch":
            raise ValueError("expected previous PR batch")
        for i, record in enumerate(batch["records"]):
            add(record["request"], path)
            if "pin" not in record:
                continue
            file = folder / str(i) / "material.json"
            row = load(file)
            if sources[file.as_posix()] != record["pin"] or row["url"] != record["request"]:
                raise ValueError("development material drift")
            aliases.append(row["origin"])
            refs.append(dict(file=file.as_posix(), repo=row["repo"], upstream=row["upstream"],
                             packageName=row["package"], sha=row["sides"][0]["sha"],
                             sourceDigest=row["client"]["snapshot"]))
    result = dict(status="partial_development_contacts_only", sources=sources,
                  prs=list(prs.values()), refs=refs, identities=identities, aliases=aliases)
    out.mkdir(mode=0o700)
    raw = (json.dumps(result, ensure_ascii=False, indent=2) + "\n").encode()
    (out / "development-contacts.json").write_bytes(raw)
    print(json.dumps(dict(prs=len(prs), repositories=len({r["repo"] for r in prs.values()}),
                          sources=len(sources), pin=sha256(raw).hexdigest())))


if __name__ == "__main__":
    build(Path(sys.argv[1]), list(map(Path, sys.argv[2:])))
