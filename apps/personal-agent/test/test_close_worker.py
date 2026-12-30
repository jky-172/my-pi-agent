"""Check orphan and duplicate decisions against a private temporary ledger, without dispatching a service."""
import contextlib
import hashlib
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts/npm-p0"))
import close_worker as worker


class ServiceTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(contextlib.chdir(root))
        self.enterContext(patch.object(worker, "private"))
        self.dispatch = self.enterContext(patch.object(worker.subprocess, "run"))
        Path("js-wacz.plan").write_bytes(b"test-plan")
        digest = hashlib.sha256(b"test-plan").hexdigest()
        run_id = hashlib.sha256(f"close-js-wacz/{digest}/B1".encode()).hexdigest()
        self.args = ["js-wacz", "B1", digest, run_id]
        self.directory = root / "jobs" / run_id

    def test_missing_and_orphaned_admission(self):
        self.assertEqual(worker.accept("query", *self.args)["kind"], "absent")
        self.assertEqual(worker.accept("submit", *self.args)["kind"], "running")
        self.assertEqual(self.dispatch.call_args.args[0][0], "systemd-run")
        self.dispatch.return_value.returncode = 3
        for op in ["query", "submit"]:
            self.assertEqual(worker.accept(op, *self.args)["kind"], "unknown")
            self.assertEqual(self.dispatch.call_args.args[0][0], "systemctl")

    def test_dead_service_never_restarts(self):
        worker.accept("submit", *self.args)
        worker.persist(self.directory, "started", self.args)
        for op in ["query", "submit", "work"]:
            self.assertEqual(worker.accept(op, *self.args)["kind"], "unknown")
        self.dispatch.assert_called_once()

    def test_receipt_survives_duplicate_requests(self):
        worker.accept("submit", *self.args)
        with patch.object(worker, "trial", return_value={"rows": []}) as trial:
            worker.accept("work", *self.args)
            for op in ["query", "submit", "work"]:
                self.assertEqual(worker.accept(op, *self.args), {"kind": "done", "receipt": {"rows": []}})
            trial.assert_called_once()
        self.dispatch.assert_called_once()

    def test_wrong_id_or_input_refused_before_service(self):
        with self.assertRaisesRegex(ValueError, "invalid job"):
            worker.accept("submit", *self.args[:-1], "0" * 64)
        Path("js-wacz.plan").write_bytes(b"other")
        with self.assertRaisesRegex(ValueError, "unsealed input"):
            worker.accept("submit", *self.args)
        self.dispatch.assert_not_called()


if __name__ == "__main__":
    unittest.main()
