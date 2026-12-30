"""Negative checks use synthetic rows and never need credentials, repositories or a paid provider."""
from copy import deepcopy
import json
import unittest
from unittest.mock import patch
from freeze import main, quotas
from evidence import regression


def records():
    return [dict(caseId=str(i), repo=f"org/project-{i}", upstream=f"library/{i//3}", origin="ai", review="pending",
                 suggestion="regression" if i < 10 else "passed" if i < 20 else "insufficient",
                 complete=["call"] if i < 8 else [], sites=[dict(kind="call"), dict(kind="import")]) for i in range(24)]


class Gate(unittest.TestCase):
    def test_quota(self):
        counts = quotas(records())
        self.assertEqual(counts["completeCalls"], 8)
        self.assertEqual(counts["libraries"], 8)

    def test_denials(self):
        for edit in [dict(review="signed"), dict(suggestion="passed"), dict(repo="org/project-1"),
                     dict(upstream="library/3"), dict(caseId="1"), dict(complete=[]), dict(sites=[dict(kind="import")])]:
            rows = records()
            rows[0].update(edit)
            with self.subTest(edit=edit), self.assertRaises(ValueError):
                quotas(rows)

    def test_replay(self):
        site = dict(path="index.js", line=4, column=3)
        row = {"metadata":{"before":{"matches":[site]}}, "from":"1", "to":"2", "package":"dep"}
        path, entry = "/case/index.js", "/case/node_modules/dep/index.js"
        good = dict(filename=path, line=4, column=3, loaded=True, entry=entry)
        bad = dict(good, loaded=False, code="ERR_REQUIRE_ESM", stack="    at /case/index.js:4:3",
                   message=f"require() of ES Module {entry} from {path} not supported.")
        trials = [(label, str(1+i%2), dict(phase="check", exit=i%2, sha256=str(i%2),
                   stdout=json.dumps(bad if i%2 else good))) for i,label in enumerate(("A1","B1","A2","B2"))]
        regression(row, trials)
        for edit in [dict(exit=0), dict(phase="install"), dict(sha256="drift"),
                     dict(stdout=json.dumps(dict(bad, code="MODULE_NOT_FOUND"))),
                     dict(stdout=json.dumps(dict(bad, stack="    at /case/wrong.js:4:3")))]:
            changed = deepcopy(trials)
            changed[-1][2].update(edit)
            with self.subTest(edit=edit), self.assertRaises(ValueError):
                regression(row, changed)

    def test_external_pin(self):
        with patch("freeze.build", return_value=({"ai-freeze.json":b"sample"},{})), self.assertRaises(ValueError):
            main(["verify", "wrong"])


if __name__ == "__main__":
    unittest.main()
