"""Stage just the locked tool tarballs and Node for the offline Jelly experiment."""
import base64
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from prefetch import cache
from prepare import digest

APP = HERE.parents[2]
DATA = APP / "experiments/npm-p0/week-3/jelly"
STAGE = Path("/var/tmp/npm-p0-jelly-dev-1")
PLAN = "ae1611b5daa2a71070d03a54fe7ea84f5f8132f7cc4ce7c517d36bd62202fdc2"
LOCK = "df7643ea09d7eded82e249c8c717f9c22fa4d10a65761ddf4f877ac05f8a3caf"
NODE = "node-v24.14.0-linux-x64"
NODE_SHA = "41cd79bb7877c81605a9e68ec4c91547774f46a40c67a17e34d7179ef11729df"


def private():
    os.umask(0o077)
    STAGE.mkdir(exist_ok=True)
    if STAGE.is_symlink() or STAGE.stat().st_uid != 0 or STAGE.stat().st_mode & 0o077:
        raise ValueError("unsafe stage")
    os.chdir(STAGE)
    os.umask(0o022)
    if digest(DATA / "plan.json") != PLAN or digest(DATA / "tool-lock.json") != LOCK:
        raise ValueError("study drift")
    return json.loads((DATA / "tool-lock.json").read_bytes())


def sources(lock):
    yield (Path("node.tar.xz"), "sha256", NODE_SHA,
           [f"https://npmmirror.com/mirrors/node/v24.14.0/{NODE}.tar.xz",
            f"https://nodejs.org/dist/v24.14.0/{NODE}.tar.xz"])
    seen = set()
    for path, pkg in lock["packages"].items():
        if not path or pkg["integrity"] in seen:
            continue
        sri, url = pkg["integrity"], pkg["resolved"]
        if (not sri.startswith("sha512-") or not re.fullmatch(
                r"https://registry\.npmjs\.org/[@\w./+-]+\.tgz", url) or ".." in url):
            raise ValueError("unsafe tarball")
        seen.add(sri)
        yield (cache(sri), "sha512", base64.b64decode(sri[7:], validate=True).hex(),
               [url.replace("registry.npmjs.org", "registry.npmmirror.com"), url])


def stage_one(item):
    path, algo, expected, urls = item
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=path.parent) as target:
            for url in urls:
                r = subprocess.run(["curl", "-qfsSL", "--proto", "=https", "--proto-redir", "=https",
                                    "--max-redirs", "3", "--max-filesize", "50000000", "--max-time", "90",
                                    "--retry", "1", "-o", target.name, url])
                if r.returncode == 0:
                    if hashlib.new(algo, Path(target.name).read_bytes()).hexdigest() != expected:
                        raise ValueError("digest mismatch: " + url)
                    path.hardlink_to(target.name)
                    path.chmod(0o644)
                    return url
        raise ValueError("download failed: " + urls[-1])
    if hashlib.new(algo, path.read_bytes()).hexdigest() != expected:
        raise ValueError("cached digest mismatch")
    return "cached"


if __name__ == "__main__":
    lock = private()
    with concurrent.futures.ThreadPoolExecutor(8) as pool:
        for source in pool.map(stage_one, sources(lock)):
            print(source, flush=True)
