"""Exercise only constructed review rows. Never open real samples or signatures."""
import csv
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

from merge_round import blind_copy, bundle, fill, verify_copy
from review_queue import digest, group
from supplement import exclusions
from test_intake import sample


def earlier():
    old = []
    for k, n in (("negative", 6), ("positive", 25), ("boundary", 10)):
        for i in range(n):
            r = sample(len(old)+1, k)
            r.update(slot=f"{k}-{i+1:02d}", group=r["id"])
            old.append(r)
    return old


class Supplement(unittest.TestCase):
    def test_standalone_copy_has_no_routing_and_detects_edits(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            row = sample(1, "negative")
            row.update(slot="negative-01", group="R001", notes=["private_hint"])
            row["parent"]["archive"] = digest(b"p")
            row["upgrade"] = {"archive":digest(b"u")}
            row["registry"] = digest(b"r")
            for name, value in [("parent.zip", b"p"), ("upgrade.zip", b"u"), ("registry.json", b"r")]:
                (root / name).write_bytes(value)
            data = ([row], {"negative":[row],"positive":[],"boundary":[]},
                    {"pending":{"negative":1}}, {}, {row["id"]:root})
            bundle(root, data)
            with ZipFile(root/"blind.zip") as z:
                self.assertEqual(len(z.namelist()), 4)
                sheet = z.read("blind.csv").decode("utf-8-sig")
                self.assertNotIn("private_hint", sheet)
                self.assertNotIn(row["id"], sheet)
                self.assertNotIn("negative", sheet)
                line = list(csv.reader(sheet.splitlines()))[1]
                self.assertEqual((line[0], line[7]), ("B001", "evidence/B001"))
                self.assertFalse(any(line[8:]))
            (root/"blind.csv").write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "sheet_drift"):
                verify_copy(root, *blind_copy(data))
            (root/"upgrade.zip").write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "evidence_drift"):
                blind_copy(data)

    def test_fixed_first_round_and_protected_quotas(self):
        first = earlier()
        original = {r["id"]:r["slot"] for r in first}
        extra = [sample(100+i, "positive") for i in range(9)]
        extra += [sample(200, "boundary"), sample(201, "negative")]
        group(extra, set())
        slots = fill(first, extra)
        self.assertEqual({r["id"]:r["slot"] for r in first}, original)
        self.assertEqual([len(slots[k]) for k in ("positive", "negative", "boundary")], [30, 7, 10])
        self.assertEqual(extra[-1]["slot"], "negative-07")
        self.assertEqual(extra[-2]["blocked"], "boundary_full")
        first.pop()
        with self.assertRaisesRegex(ValueError, "first_slots"):
            fill(first, [])

    def test_prior_keys_cover_rejected_contacts_and_reversed_roles(self):
        seen = sample(1, "negative")
        current = sample(2, "positive")
        seen["parent"]["archive"] = "old_archive"
        current["parent"]["archive"] = "new_archive"
        seen["blocked"] = "prior_group"
        keys = exclusions([seen])
        self.assertTrue(keys.isdisjoint(exclusions([current])))
        for old, new in [("url","url"), ("repo","upstream"), ("upstream","origin"),
                         ("repoId","repoId"), ("source","source"), ("head","head"), ("package","package")]:
            self.assertFalse(keys.isdisjoint(exclusions([{**current, new:seen[old]}])))
        self.assertIn(("commit",seen["parent"]["sha"]), keys)
        self.assertIn(("archive", "old_archive"), keys)

    def test_connected_set_fills_one_slot_and_prefers_commonjs(self):
        a, b, c = [sample(200+i, k) for i, k in enumerate(("negative","positive","negative"))]
        b["origin"] = a["repo"]
        c["source"] = b["source"]
        a["notes"] = ["需确认 CommonJS 范围"]
        group([a,b,c],set())
        slots = fill(earlier(),[a,b,c])
        self.assertEqual(slots["negative"][-1], c)
        self.assertEqual(a["blocked"], "same_group")
        self.assertEqual(b["blocked"], "same_group")


if __name__ == "__main__":
    unittest.main()
