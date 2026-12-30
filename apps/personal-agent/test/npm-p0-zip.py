"""Small synthetic codeload response for the offline SQLite and archive tests."""
import io
import json
import sys
import zipfile

spec = json.load(sys.stdin)
buf = io.BytesIO()
with zipfile.ZipFile(buf, "w") as z:
    z.comment = spec["commit"].encode()
    for name, data in spec["files"].items():
        entry = zipfile.ZipInfo("demo-" + spec["commit"] + "/" + name)
        entry.external_attr = 0o100644 << 16
        z.writestr(entry, data)
sys.stdout.buffer.write(buf.getvalue())
