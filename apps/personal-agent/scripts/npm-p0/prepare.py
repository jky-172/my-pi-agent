"""Fetch only pinned public archives. No project or npm code runs during preparation."""
import base64
import concurrent.futures
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile

REPO = "harvard-lil/js-wacz"
REVISIONS = {
    "A": ("167febc84b6183c4c971e5aec743e79406a4f847", "f16aaba975126135c58c5dd556ae81215818fd9ad401940480bc6eec56b5b631"),
    "B": ("857cbdec952f14b9116c093b89aa62034ae6aa23", "bdeb012242e87f7b5ebd5c9068cdd547704a8909ce117555e55434e77ca77024"),
    "C": ("12fe776401cfc219a32d49573d1505acc4063708", "4294b4d7545e325ce90c6497917d2908eba707781f25c38ba007bee4f72113ba"),
}
NODE = "node-v18.20.8-linux-x64"
NODE_SHA = "5467ee62d6af1411d46b6a10e3fb5cacc92734dbcef465fea14e7b90993001c9"


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def fetch(url, path):
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        # Retrying a truncated HTTP response requires seekable output. Publish once.
        with tempfile.NamedTemporaryFile(dir=path.parent) as tmp:
            subprocess.run(["curl", "-qfsS", "--retry", "3", "--retry-all-errors", "--max-time", "90",
                            "--max-filesize", "50000000", "--output", tmp.name, url], check=True)
            path.hardlink_to(tmp.name)


def package(item):
    url, integrity = item
    if not re.fullmatch(r"https://registry\.npmjs\.org/[@\w./+-]+\.tgz", url) or ".." in url:
        raise ValueError(url)
    algo, value = integrity.split("-", 1)
    if algo != "sha512":
        raise ValueError(algo)
    raw = base64.b64decode(value, validate=True)
    # npm 10's pacote reads content by SRI even when the HTTP cache is empty.
    key = raw.hex()
    target = Path("cache/_cacache/content-v2", algo, key[:2], key[2:4], key[4:])
    fetch(url, target)
    if hashlib.new(algo, target.read_bytes()).digest() != raw:
        raise ValueError(f"integrity mismatch: {url}")


def source(side, dest):
    sha, expected = REVISIONS[side]
    archive = Path(f"{side}.tgz")
    fetch(f"https://codeload.github.com/{REPO}/tar.gz/{sha}", archive)
    if digest(archive) != expected:
        raise ValueError(f"{side} archive drift")
    with tarfile.open(archive) as tar:
        for entry in tar:
            if entry.isdir():
                continue
            if not entry.isfile() or not entry.name.startswith(f"js-wacz-{sha}/"):
                raise ValueError(entry.name)
            entry.name = entry.name.split("/", 1)[1]
            tar.extract(entry, dest, filter="data")


if __name__ == "__main__":
    if sys.argv[1:] != ["--prefetch"]:
        sys.exit("Use --prefetch in a private, empty Linux experiment directory")
    node = Path("node.tar.xz")
    fetch(f"https://nodejs.org/dist/v18.20.8/{NODE}.tar.xz", node)
    if digest(node) != NODE_SHA:
        sys.exit("Node archive mismatch")
    items = {}
    for side in "AB":
        with tempfile.TemporaryDirectory() as tmp:
            source(side, Path(tmp))
            lock = json.loads(Path(tmp, "package-lock.json").read_bytes())
            for name, info in lock["packages"].items():
                if name:
                    items[info["resolved"]] = info["integrity"]
    print(f"Checking {len(items)} tarballs...", flush=True)
    with concurrent.futures.ThreadPoolExecutor(10) as pool:
        list(pool.map(package, items.items()))
    print("All integrity values verified")
