"""Exercise the public transport boundary with synthetic archives and no network."""
import base64
from hashlib import sha512
from io import BytesIO
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile, ZipInfo

import collect
import materials


def fixture():
    url = "https://github.com/local/fixture/pull/7"
    api = "https://api.github.com/repos/local/fixture/pulls/7"
    old, new = "1" * 40, "2" * 40
    blobs = {
        api: collect.encode(dict(html_url=url, commits=1, changed_files=2, user=dict(login="dependabot[bot]"),
                                 title="Bump demo from 1.0.0 to 2.0.0", head=dict(sha=new))),
        api + "/commits": collect.encode([dict(sha=new, parents=[dict(sha=old)],
                                                commit=dict(committer=dict(date="2024-03-01T00:00:00Z")))]),
        "https://api.github.com/repos/lib/demo/releases?per_page=100&page=1": collect.encode([]),
    }
    for sha, version in [(old, "1.0.0"), (new, "2.0.0")]:
        package = dict(name="demo", version=version, repository="lib/demo", license="MIT")
        stream = BytesIO()
        with tarfile.open(fileobj=stream, mode="w:gz") as archive:
            item = tarfile.TarInfo("package/package.json")
            data = collect.encode(package)
            item.size = len(data)
            archive.addfile(item, BytesIO(data))
        raw = stream.getvalue()
        sri = "sha512-" + base64.b64encode(sha512(raw).digest()).decode()
        tar = f"https://registry.npmjs.org/demo/-/demo-{version}.tgz"
        blobs[tar] = raw
        blobs["https://registry.npmjs.org/demo/" + version] = collect.encode(
            dict(**package, dist=dict(integrity=sri, tarball=tar)))
        manifest = dict(repository="local/fixture", dependencies=dict(demo=version))
        lock = dict(lockfileVersion=3, packages={"": manifest, "node_modules/demo": dict(version=version, integrity=sri)})
        stream = BytesIO()
        with ZipFile(stream, "w") as archive:
            archive.comment = sha.encode()
            archive.writestr("fixture-" + sha + "/", b"")
            for name, raw in [("package.json", collect.encode(manifest)), ("package-lock.json", collect.encode(lock)),
                              ("LICENSE", b"Permission is hereby granted, free of charge"),
                              ("app.cjs", b"const lib = require('demo'); lib();")]:
                entry = ZipInfo("fixture-" + sha + "/" + name)
                entry.external_attr = 0o100644 << 16
                archive.writestr(entry, raw)
        blobs[f"https://codeload.github.com/local/fixture/zip/{sha}"] = stream.getvalue()
    return url, blobs


class Collector(unittest.TestCase):
    def run_batch(self, url, blobs):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / "batch"

            def retrieve(key, limit):
                self.assertLess(len(blobs[key]), limit)
                return blobs[key]

            with patch.object(collect, "retrieve", retrieve), patch.object(materials, "retrieve", retrieve):
                collect.collect(folder, [url], "fetch")
            row, = json.loads((folder / "index.json").read_bytes())["records"]
            if "pin" in row:
                raw = (folder / "0/material.json").read_bytes()
                self.assertEqual(row["pin"], collect.digest(raw))
                self.assertEqual(json.loads(raw)["upstream"], "lib/demo")
            return row

    def test_immutable_pair(self):
        self.assertIn("pin", self.run_batch(*fixture()))

    def test_dependabot_prefixes(self):
        for prefix in ("build(deps): ", "chore(deps): ", "upgrade: ", "\u2b06\ufe0f ", "chore(deps-dev): "):
            with self.subTest(prefix=prefix):
                url, blobs = fixture()
                api = next(iter(blobs))
                pr = json.loads(blobs[api])
                pr["title"] = prefix + pr["title"].lower()
                blobs[api] = collect.encode(pr)
                self.assertIn("pin", self.run_batch(url, blobs))
        self.assertEqual(collect.BUMP.fullmatch("build(deps): Bump @org/demo from 1.0.0 to 2.0.0").groups(),
                         ("@org/demo", "1.0.0", "2.0.0"))

    def test_ambiguous_titles_and_untrusted_author(self):
        for title in ("Revert: Bump demo from 1.0.0 to 2.0.0", "Bump demo from 1.0.0 to 2.0.0 in /app",
                      "chore(deps): bump a from 1.0.0 to 2.0.0 and bump demo from 1.0.0 to 2.0.0",
                      "upgrade: Bump demo from 1.0.0 to 2.0.0\n"):
            with self.subTest(title=title):
                self.assertIsNone(collect.BUMP.fullmatch(title))
        url, blobs = fixture()
        api = next(iter(blobs))
        pr = json.loads(blobs[api])
        pr["title"] = "build(deps): " + pr["title"]
        pr["user"]["login"] = "someone"
        blobs[api] = collect.encode(pr)
        self.assertEqual(self.run_batch(url, blobs)["blocked"], "pr_scope")

    def test_substituted_package(self):
        url, blobs = fixture()
        blobs["https://registry.npmjs.org/demo/-/demo-2.0.0.tgz"] = b"wrong"
        self.assertEqual(self.run_batch(url, blobs)["blocked"], "package integrity")

    def test_reject_url_before_transport(self):
        self.assertEqual(self.run_batch("https://example.invalid/pull/1", {})["blocked"], "pr_url")


if __name__ == "__main__":
    unittest.main()
