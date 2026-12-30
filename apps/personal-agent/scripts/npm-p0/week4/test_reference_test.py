"""Verify that test discovery never promotes an empty fixture to evidence."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

from custodian import digest, test_reference as bind_reference


class TestReference(unittest.TestCase):
    def test_empty_mock(self):
        with TemporaryDirectory() as folder:
            a, b = (Path(folder) / name for name in ("a.zip", "b.zip"))
            fixture = "test/mocks/bad.js"

            def archive(path, content):
                with ZipFile(path, "w") as z:
                    z.writestr(path.stem+"/", b"")
                    z.writestr(path.stem+"/"+fixture, b"")
                    z.writestr(path.stem+"/test/mocks/example.test.js", b"mock")
                    z.writestr(path.stem+"/test/unit.spec.js", content)
                return digest(path.read_bytes())

            def candidate(content):
                return dict(check=fixture, checkDigest=digest(b""), sourceDigest=archive(a, content))

            original = candidate(b"test")
            expected = archive(b, b"test")
            updated = bind_reference(original, a, b, expected, digest)
            self.assertEqual(updated["check"], "test/unit.spec.js")
            self.assertEqual(updated["checkDigest"], digest(b"test"))
            self.assertEqual(original["check"], fixture)
            with self.assertRaises(ValueError):
                bind_reference(original, a, b, digest(b""), digest)
            with self.assertRaises(ValueError):
                bind_reference(original, a, b, archive(b, b"changed"), digest)
            with self.assertRaises(ValueError):
                bind_reference(candidate(b" "), a, b, archive(b, b" "), digest)


if __name__ == "__main__":
    unittest.main()
