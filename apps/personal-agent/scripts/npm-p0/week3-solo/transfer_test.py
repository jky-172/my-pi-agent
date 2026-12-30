"""Test owner-side evidence conversion with synthetic material only."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import transfer
from stage import encode, sha256


class OwnerTest(unittest.TestCase):
    def test_roundtrip(self):
        with TemporaryDirectory() as home:
            root=Path(home)
            owner=root/"test-owner"
            for name in ("test-owner/blobs","runs","pairs"):
                (root/name).mkdir(parents=True)
            row={"id":"demo","from":"1.0.0","to":"2.0.0","package":"sample","cutoff":"2025-01-01",
                 "sourceDigest":"source","checkDigest":"check","oldLock":"a","targetLock":"b"}
            raw=encode({**row,"releases":[],"source":"fixture"})
            releases=sha256(raw).hexdigest()
            (owner/"blobs"/releases).write_bytes(raw)
            pick=dict(caseId="demo",releases=releases,scope="fixture",basis="test",publicLog=None)
            run=dict(environment="env",commands="cmd",rounds=[
                dict(version=v,tree=dict(log="tree"),check=dict(log="out",exit=0)) for v in ("1","2","1","2")])
            (root/"runs/demo.json").write_bytes(encode(run))
            (root/"pairs/demo.json").write_bytes(encode(dict(oldPackage="pkgA",newPackage="pkgB")))
            fixture={"out":encode(dict(stdout="checked",sha256="test")),"cmd":encode(dict(check=["--input-type=module"]))}
            with patch.multiple(transfer, OUT=root,candidates=lambda:[row],
                                material=lambda key:fixture.get(key,b"synthetic"),
                                inspect=lambda c:dict(rounds=[("check",0,"")]*4,refs=["tree","out"])):
                with self.assertRaises(ValueError):
                    transfer.export(owner,[pick,pick])
                transfer.export(owner,[pick])
                [settings]=json.loads((owner/"settings.json").read_bytes())
                line=encode(dict(**settings,sourceDigest="source",oldLock="a",targetLock="b"))
                (owner/"inputs.jsonl").write_bytes(line)
                with self.assertRaises(ValueError):
                    transfer.proofs(owner,[dict(pick,scope="")])
                transfer.proofs(owner,[pick])
                [proof]=json.loads((owner/"proofs.json").read_bytes())
                evidence=json.loads((owner/"blobs"/proof["evidence"]).read_bytes())
                self.assertEqual(evidence["input"],sha256(line.rstrip()).hexdigest())
                self.assertEqual([r["tests"] for r in evidence["rounds"]],[1]*4)
                self.assertFalse((owner/"labels.jsonl").exists())


if __name__=="__main__":
    unittest.main()
