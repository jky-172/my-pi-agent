"""Unpack regular files only from a bounded GitHub ZIP with the expected commit comment."""
import hashlib
import io
import json
from pathlib import Path
import re
import stat
import sys
import zipfile


def unpack(root, repo, sha):
    files = {}
    total = 0
    prefix = repo.split("/")[1] + "-" + sha + "/"
    with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as archive:
        if archive.comment != sha.encode() or len(archive.filelist) > 20000:
            raise ValueError("archive identity or entry limit")
        for entry in archive.infolist():
            if not entry.filename.startswith(prefix):
                raise ValueError("unexpected prefix")
            name = entry.filename[len(prefix):]
            if entry.is_dir():
                continue
            total += entry.file_size
            # GitHub writes ordinary non-executable files with DOS metadata and no Unix mode.
            regular = stat.S_ISREG(entry.external_attr >> 16) or (
                entry.create_system == 0 and entry.external_attr == 0
            )
            if total > 128 * 1024 * 1024 or not regular:
                raise ValueError("unsupported size or file type")
            parts = name.split("/")
            if any(not p or re.search(r'[\\:\x00]|[. ]$', p) or
                   re.match(r'^(con|prn|aux|nul|com\d|lpt\d)(\.|$)', p, re.I)
                   for p in parts):
                raise ValueError("unsafe path")
            path = root.joinpath(*parts)
            path.parent.mkdir(parents=True, exist_ok=True)
            data = archive.read(entry)
            with path.open("xb") as out:
                out.write(data)
            files[name] = hashlib.sha256(data).hexdigest()
    return files


if __name__ == "__main__":
    print(json.dumps(unpack(Path(sys.argv[1]), sys.argv[2], sys.argv[3])))
