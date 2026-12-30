"""Run with python -B test/test_checkout_cache.py in apps/personal-agent. No network or client code."""
import base64
import gzip
import hashlib
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts/npm-p0"))
import checkout_cache as seed


class CheckoutCacheTests(unittest.TestCase):
    def test_diagnoses_preserve_both_outcomes_and_bind_commands_to_archive(self):
        cases = [
            (seed.ARCHIVE / "attempts", "ENOTCACHED", "105be23ef5dbafbf1da773c8c972594117dae0c7da7b8d5400c7a6da4c7f6c10"),
            (seed.ARCHIVE, "ERESOLVE", seed.PACK_SHA),
        ]
        for directory, error, expected in cases:
            with self.subTest(directory=directory):
                info = json.loads((directory / "seed.json").read_bytes())
                self.assertEqual(info["plan"], seed.PLAN_SHA)
                self.assertEqual(info["sha256"], expected)
                self.assertEqual(info["url"], seed.URL)
                with gzip.open(directory / "packument.json.gz", "rb") as stream:
                    raw = stream.read(seed.LIMIT + 1)
                self.assertEqual(hashlib.sha256(raw).hexdigest(), expected)
                self.assertEqual(len(raw), info["bytes"])
                self.assertEqual("sha512-" + base64.b64encode(hashlib.sha512(raw).digest()).decode(), info["sri"])
                spec = json.loads(info["prefix"][-1])
                self.assertEqual(spec, {"sri": info["sri"], "url": info["url"], "size": len(raw)})
                rows = json.loads((directory / "probe.json").read_bytes())
                for row in rows:
                    self.assertEqual(hashlib.sha256(row["text"].encode()).hexdigest(), row["sha256"])
                self.assertEqual([(r["phase"], r["exit"]) for r in rows],
                                 [("isolation", 0), ("npm", 0), ("install", 1)])
                self.assertEqual(json.loads(rows[0]["text"])["network"], "ENETUNREACH")
                self.assertEqual(rows[1]["text"].strip(), "10.8.2")
                self.assertEqual(rows[2]["command"], [*info["prefix"], "node", *seed.CHECKS["install"]])
                self.assertEqual([s for s in rows[2]["text"].splitlines() if s.startswith("npm error code ")],
                                 ["npm error code " + error])

    def test_peer_range_and_conflict_come_from_frozen_project(self):
        sides = seed.frozen()
        target = json.loads(seed.PLAN.read_bytes())["package"]
        root = json.loads(sides["B"]["manifest"])["devDependencies"][seed.PEER]
        packages = json.loads(sides["B"]["lock"])["packages"]
        locked = packages["node_modules/" + seed.PEER]["version"]
        plugin = packages["node_modules/" + target]
        required = plugin["peerDependencies"][seed.PEER]
        self.assertTrue(plugin["peerDependenciesMeta"][seed.PEER]["optional"])
        self.assertEqual((root, locked, required), ("^5.45.0", "5.45.0", "^6.0.0 || ^7.0.0"))
        original = json.loads(sides["A"]["lock"])["packages"]
        self.assertEqual(original["node_modules/" + seed.PEER]["version"], locked)
        self.assertEqual(original["node_modules/" + target]["peerDependencies"][seed.PEER], "^4.0.0 || ^5.0.0")
        output = json.loads((seed.ARCHIVE / "probe.json").read_bytes())[-1]["text"]
        self.assertIn(f"npm error Found: {seed.PEER}@{locked}", output)
        self.assertIn(f'npm error peerOptional {seed.PEER}@"{required}" from {target}@{plugin["version"]}', output)
        self.assertNotIn("ENOTCACHED", output)

    def test_locked_peer_and_original_metadata_are_bound(self):
        raw, info = seed.archived()
        self.assertEqual(hashlib.sha256(raw).hexdigest(), info["sha256"])
        self.assertEqual(json.loads(info["prefix"][-1])["sri"], info["sri"])
        self.assertEqual(info["url"], "https://registry.npmjs.org/@typescript-eslint%2feslint-plugin")
        self.assertEqual(info["bytes"], len(raw))
        with self.assertRaisesRegex(ValueError, "packument drift"):
            seed.descriptor(raw + b" ", seed.frozen())
        for side in ("A", "B"):
            sides = seed.frozen()
            lock = json.loads(sides[side]["lock"])
            lock["packages"]["node_modules/" + seed.PEER]["integrity"] = "sha512-abc"
            sides[side]["lock"] = json.dumps(lock)
            with self.assertRaisesRegex(ValueError, "locked peer mismatch"):
                seed.descriptor(raw, sides)

    def test_bootstrap_preserves_install_and_never_bypasses_permissions(self):
        raw, info = seed.archived()
        side = seed.frozen()["B"]
        original = seed.CHECKS["install"]
        with TemporaryDirectory() as tmp, patch.object(seed.isolate, "execute") as runner:
            work = Path(tmp)
            project = work / "B"
            seed.save(project / "package.json", side["manifest"].encode())
            seed.save(project / "package-lock.json", side["lock"].encode())
            cached = work / seed.cache(info["sri"])
            seed.save(cached, raw)
            before = Path.cwd()
            with patch.object(seed, "WORK", work):
                seed.execute(work, "B1", "install", original, project, deadline=123)
                self.assertEqual(Path.cwd(), before)
                runner.assert_called_once_with(work, "B1", "install",
                                               [*info["prefix"][1:], "node", *original], project, deadline=123)
                runner.reset_mock()
                for extra in ("--force", "--legacy-peer-deps", "--no-offline"):
                    with self.assertRaisesRegex(ValueError, "unapproved install"):
                        seed.execute(work, "B1", "install", [*original, extra], project)
                cached.write_bytes(b"corrupt")
                with self.assertRaisesRegex(ValueError, "cache drift"):
                    seed.execute(work, "B1", "install", original, project)
                (project / "package-lock.json").write_bytes(b"{}")
                with self.assertRaisesRegex(ValueError, "project changed"):
                    seed.execute(work, "B1", "install", original, project)
                runner.assert_not_called()
                lint = ["node_modules/eslint/bin/eslint.js", "src/**/*.ts", "--format", "json"]
                seed.execute(work, "B1", "lint", lint, project)
                runner.assert_called_once_with(work, "B1", "lint", lint, project, deadline=None)


if __name__ == "__main__":
    unittest.main()
