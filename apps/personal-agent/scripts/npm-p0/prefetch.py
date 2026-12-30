"""Stage audited public sources and content cache. No client is executed here."""
import base64
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
from zipfile import ZipFile

from prepare import NODE, NODE_SHA, REPO, REVISIONS, digest, fetch, package

ROOT = Path("/var/tmp/npm-p0-ab-v1")
ZIPS = {
    "setup-go": ("actions/setup-go", "0c52d547c9bc32b1aa3301fd7a9cb496313a4491",
                 "6bd2285fc55fc0ed9f9cc187a7d3a9d98563f05e1f8e6023b97519c2b6629205"),
    "checkoutA": ("actions/checkout", "9839dc14a02ddc6b6995e69eb3ecb98132fc8b6b",
                  "06115eb4822d9879c043e158cb80e0e2ae394195be6e58da3f661c29b02ca00b"),
    "checkoutB": ("actions/checkout", "85c632ae163a07f9f72eca23058919fb2e913ec0",
                  "88bd9cb6925cfd91281fee5e37bc9e146f4062d8e326699c48468640eb1226ab"),
}
TARGET = ("https://registry.npmjs.org/semver/-/semver-7.7.2.tgz",
          "sha512-RF0Fw+rO5AMf9MAyaRXI4AV0Ulj5lMHqVxxdSgiVbixSCXoEmmX/jk0CuJw4+3SqroYO9VoUh+HcuJivvtJemA==")


def private():
    os.umask(0o077)
    ROOT.mkdir(exist_ok=True)
    if ROOT.is_symlink() or ROOT.stat().st_uid != 0 or ROOT.stat().st_mode & 0o077:
        raise ValueError("unsafe root")
    os.chdir(ROOT)
    # The private ancestor limits access. Files mounted by Bubblewrap must be readable.
    os.umask(0o022)


def cache(sri):
    algo, value = sri.split("-", 1)
    raw = base64.b64decode(value, validate=True)
    if (algo, len(raw)) not in (("sha512", 64), ("sha1", 20)):
        raise ValueError("unsupported digest")
    key = raw.hex()
    return Path("cache/_cacache/content-v2", algo, key[:2], key[2:4], key[4:])


def check(item):
    url, sri = item
    path = cache(sri)
    # A v2 lock may only have legacy SRI. Also require registry SHA-512 before use.
    if sri.startswith("sha1-"):
        match = re.fullmatch(r"https://registry\.npmjs\.org/((?:@[\w.-]+/)?[\w.-]+)/-/[\w.-]+-(\d+\.\d+\.\d+)\.tgz", url)
        if not match or ".." in url:
            raise ValueError(url)
        meta = Path("metadata", hashlib.sha256(url.encode()).hexdigest())
        fetch("https://registry.npmjs.org/" + "/".join(match.groups()), meta)
        dist = json.loads(meta.read_bytes())["dist"]
        if dist["tarball"] != url:
            raise ValueError("tarball mismatch")
        package((url, dist["integrity"]))
        if not path.exists():
            path.parent.mkdir(parents=True, exist_ok=True)
            path.hardlink_to(cache(dist["integrity"]))
        if digest(path) != digest(cache(dist["integrity"])) or hashlib.sha1(path.read_bytes()).digest() != base64.b64decode(sri[5:]):
            raise ValueError("legacy mismatch")
    else:
        package(item)
    path.chmod(0o644)
    return path.stat().st_size


def entries(name):
    if name == "js-wacz":
        import tarfile
        for side in "AB":
            sha, expected = REVISIONS[side]
            path = Path(side + ".tgz")
            fetch(f"https://codeload.github.com/{REPO}/tar.gz/{sha}", path)
            if digest(path) != expected:
                raise ValueError("archive drift")
            with tarfile.open(path) as tar:
                yield json.load(tar.extractfile(f"js-wacz-{sha}/package-lock.json"))
    else:
        for key in (["setup-go"] if name == "setup-go" else ["checkoutA", "checkoutB"]):
            repo, sha, expected = ZIPS[key]
            path = Path(key + ".zip")
            fetch(f"https://codeload.github.com/{repo}/zip/{sha}", path)
            if digest(path) != expected:
                raise ValueError("archive drift")
            with ZipFile(path) as z:
                yield json.loads(z.read(f"{repo.split('/')[1]}-{sha}/package-lock.json"))


def stage(name):
    start = time.monotonic()
    if name not in ("js-wacz", "setup-go", "checkout"):
        raise ValueError("unknown client")
    node = Path("node.tar.xz")
    fetch(f"https://nodejs.org/dist/v18.20.8/{NODE}.tar.xz", node)
    if digest(node) != NODE_SHA:
        raise ValueError("Node mismatch")
    packages = {(v["resolved"], v["integrity"]) for lock in entries(name)
                for k, v in lock["packages"].items() if k}
    if name == "setup-go":
        packages.add(TARGET)
    missing = sum(not cache(sri).exists() for _, sri in packages)
    with concurrent.futures.ThreadPoolExecutor(10) as pool:
        size = sum(pool.map(check, sorted(packages)))
    report = dict(client=name, artifacts=len(packages), coldObjects=missing,
                  legacy=sum(s.startswith("sha1-") for _, s in packages),
                  bytes=size, ms=round((time.monotonic() - start) * 1000))
    with Path(name + ".staging").open("a") as f:
        print(json.dumps(report), file=f)
    print(report, flush=True)


if __name__ == "__main__":
    private()
    for client in sys.argv[1:]:
        stage(client)
