"""Linux-only runner. No fallback if the pinned Node binary, namespaces or syscall filter are unavailable."""
import ctypes as c
import errno
import hashlib
import io
import json
import os
from pathlib import Path
import resource
import subprocess
import sys
import tarfile
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "npm-p0"))
from isolate import LIBS
from prepare import NODE, NODE_SHA


class Comparison(c.Structure):
    _fields_ = [("arg", c.c_uint), ("op", c.c_int), ("mask", c.c_uint64), ("value", c.c_uint64)]


def child_filter(stream):
    # Permit V8 threads, never new processes. glibc falls back from clone3 to clone.
    lib = c.CDLL("libseccomp.so.2")
    lib.seccomp_init.restype = c.c_void_p
    ctx = c.c_void_p(lib.seccomp_init(c.c_uint(0x7fff0000)))  # SCMP_ACT_ALLOW
    if not ctx:
        raise RuntimeError("seccomp_init")
    try:
        for name in [b"fork", b"vfork", b"clone3", b"clone"]:
            number = lib.seccomp_syscall_resolve_name(name)
            action = 0x50000 | (errno.ENOSYS if name == b"clone3" else errno.EPERM)
            args = [c.byref(Comparison(0, 7, 0x10000, 0))] if name == b"clone" else [None]
            if number < 0 or lib.seccomp_rule_add_array(ctx, action, number, int(name == b"clone"), *args):
                raise RuntimeError("seccomp_rule")
        if lib.seccomp_export_bpf(ctx, stream.fileno()):
            raise RuntimeError("seccomp_export")
        stream.seek(0)
    finally:
        lib.seccomp_release(ctx)


def run(archive):
    raw = Path(archive).read_bytes()
    if hashlib.sha256(raw).hexdigest() != NODE_SHA:
        raise ValueError("runtime_drift")
    request = json.load(sys.stdin)
    with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryFile() as rules:
        child_filter(rules)
        binary = Path(tmp) / "node"
        with tarfile.open(fileobj=io.BytesIO(raw), mode="r:xz") as tar:
            binary.write_bytes(tar.extractfile(NODE + "/bin/node").read())
        binary.chmod(0o555)
        worker = Path(tmp) / "worker.cjs"
        worker.write_text(request["worker"], encoding="utf8")
        worker.chmod(0o444)
        cmd = ["/usr/bin/bwrap", "--unshare-all", "--unshare-user", "--disable-userns", "--die-with-parent",
               "--new-session", "--uid", "65534", "--gid", "65534", "--cap-drop", "ALL",
               "--clearenv", "--ro-bind", str(binary), "/node", "--ro-bind", str(worker), "/worker.cjs"]
        for lib in LIBS:
            cmd.extend(["--ro-bind", str(lib.resolve()), str(lib)])
        cmd.extend(["--remount-ro", "/", "--seccomp", str(rules.fileno()),
                    "--", "/node", "--max-old-space-size=512", "/worker.cjs"])
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        resource.setrlimit(resource.RLIMIT_CPU, (300, 300))
        resource.setrlimit(resource.RLIMIT_AS, (2 * 1024**3, 2 * 1024**3))
        subprocess.run(cmd, input=json.dumps(request["payload"]).encode(), check=True,
                       env={"PATH": "/usr/bin:/bin"}, pass_fds=(rules.fileno(),), timeout=300)


if __name__ == "__main__":
    run(sys.argv[1])
