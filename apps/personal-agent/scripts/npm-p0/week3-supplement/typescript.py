"""Rescreen the previously registered non-JS rows under the TypeScript addendum."""
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import json
from materials import OUT, collect, encode, save


def project():
    observed = {}
    for path in sorted((OUT/"audit").glob("*.jsonl")):
        # The addendum opened after the original JS round and the initial window retries.
        # Later network retries stay in the JS audit only.
        if path.name == "typescript.jsonl" or (path.stem.startswith("retry-") and int(path.stem[6:]) > 32):
            continue
        for row in map(json.loads, path.read_bytes().splitlines()):
            observed[row["id"]] = row
    for file in sorted((OUT/"search").glob("*.jsonl")):
        for row in map(json.loads, file.read_bytes().splitlines()):
            if observed[row["id"]].get("reason") != "no_direct_require":
                continue
            if row["pkg"] in ("quick-lru","escape-string-regexp","is-stream","mime","change-case"):
                continue
            yield dict(**row, mode="ts")


if __name__ == "__main__":
    with ThreadPoolExecutor(6) as pool:
        results = list(pool.map(collect, sorted(project(), key=lambda r:r["id"])))
    save(OUT/"audit/typescript.jsonl", b"".join(map(encode, results)))
    print(Counter(r.get("reason", "pending") for r in results))
    for r in results:
        if r.get("metadata"):
            m = r["metadata"]["before"]
            print(r["id"],r["repo"],r["package"],m["compiler"],m["engines"],m["matches"][0]["text"])
