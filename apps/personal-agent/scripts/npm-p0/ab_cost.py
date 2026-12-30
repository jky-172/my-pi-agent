"""Independent prefetch timings in fresh directories. Never run a client or model."""
import json
import os
from pathlib import Path
import shutil
import tempfile

from prefetch import ROOT, private, stage

if __name__ == "__main__":
    private()
    results = []
    for name in ("js-wacz", "setup-go", "checkout"):
        with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
            os.chdir(tmp)
            # Same verified toolchain in both phases. Client sources and package caches start empty.
            shutil.copyfile(ROOT / "node.tar.xz", "node.tar.xz")
            stage(name)
            stage(name)
            cold, warm = [json.loads(line) for line in Path(name + ".staging").read_text().splitlines()]
            results.append(dict(name=name, cold=cold, warm=warm, metadata=len(list(Path("metadata").glob("*"))),
                                archives=len(list(Path().glob("*.zip"))) + len(list(Path().glob("*.tgz")))))
            os.chdir(ROOT)
    (ROOT / "prefetch.json").write_text(json.dumps(results, indent=2) + "\n")
