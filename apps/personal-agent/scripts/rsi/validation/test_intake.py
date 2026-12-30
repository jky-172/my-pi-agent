"""Check review preparation without contacting public services or opening any real answers."""
import csv
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile, ZipInfo

from intake import archive, digest, encode
from review_queue import allocate, group, render


def sample(i, hint):
    return dict(id=f"R{i:03d}", repo=f"r/{i}", repoId=i, source=digest(str(i).encode()), origin=None,
                head=f"h{i}", parent=dict(sha=f"p{i}"), upstream=f"u/{i}", url=f"https://github.com/r/{i}/pull/2",
                package=f"lib{i}", old="1.0.0", new="2.0.0", hint=hint, notes=[], title="=1+1",
                evidence=[dict(file="<unsafe>", line=1, kind="load")], created="2024-01-01")


class Intake(unittest.TestCase):
    def test_connected_exposure(self):
        a, b, c = [sample(i, "negative") for i in range(3)]
        b["source"] = a["source"]
        c["origin"] = b["upstream"]
        group([a, b, c], {a["repo"]})
        self.assertEqual(c["blocked"], "prior_group")
        self.assertFalse(allocate([a, b, c])["negative"])

    def test_no_backfill_or_double_count(self):
        rows = [sample(i, "positive") for i in range(32)]
        rows[1]["upstream"] = rows[0]["upstream"]
        group(rows, set())
        slots = allocate(rows)
        self.assertEqual(len(slots["positive"]), 30)
        self.assertFalse(slots["negative"])
        self.assertEqual(rows[1]["blocked"], "same_group")
        self.assertEqual(rows[-1]["blocked"], "reserve")

    def test_private_forms(self):
        rows = [sample(1, "boundary")]
        group(rows, set())
        with TemporaryDirectory() as tmp:
            out = Path(tmp)/"out"
            render(out, rows, allocate(rows), {}, {})
            with (out/"targets.csv").open(encoding="utf-8-sig") as f:
                data = list(csv.reader(f))
            self.assertEqual(len(data), 61)
            self.assertEqual(sum(r[2] == "缺额" for r in data), 59)
            self.assertNotIn("<unsafe>", (out/"review.html").read_text(encoding="utf8"))
            self.assertNotIn("boundary", (out/"blind.csv").read_text(encoding="utf8"))
            self.assertIn("'=1+1", (out/"candidates.csv").read_text(encoding="utf8"))

    def test_archive_shapes(self):
        for mode, reason in [(0, None), (0o120777 << 16, "zip_path")]:
            buf = BytesIO()
            with ZipFile(buf, "w") as z:
                z.comment = b"1"*40
                z.writestr("p/", b"")
                root = dict(dependencies=dict(demo="1.0.0"))
                lock = dict(lockfileVersion=3, packages={"":root,"node_modules/demo":dict(version="1.0.0", integrity="sri")})
                for key, obj in [("package.json", root), ("package-lock.json", lock)]:
                    entry = ZipInfo("p/"+key)
                    entry.create_system = 0
                    z.writestr(entry, encode(obj))
                    entry.external_attr = mode
            if reason:
                with self.assertRaisesRegex(ValueError, reason):
                    archive(buf.getvalue(), "demo", "1.0.0")
            else:
                self.assertEqual(archive(buf.getvalue(), "demo", "1.0.0")[0]["lockVersion"], 3)


if __name__ == "__main__":
    unittest.main()
