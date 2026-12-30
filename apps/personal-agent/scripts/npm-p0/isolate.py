"""Run one command per disposable Linux namespace. Never execute a fallback on the host."""
import json
import os
from pathlib import Path
import platform
import subprocess
import tarfile
import time

from prepare import digest, NODE, NODE_SHA

LIMITS = ["MemoryMax=768M", "MemorySwapMax=0", "TasksMax=96", "CPUQuota=100%",
          "RuntimeMaxSec=570", "TimeoutStopSec=5", "LimitFSIZE=67108864", "LimitCORE=0"]
LIBS = [Path("/lib64/ld-linux-x86-64.so.2")] + [
    Path("/lib/x86_64-linux-gnu", lib)
    for lib in ("libdl.so.2", "libstdc++.so.6", "libm.so.6", "libgcc_s.so.1", "libpthread.so.0", "libc.so.6")
]
NPM = "/runtime/lib/node_modules/npm/bin/npm-cli.js"
SMOKE = """
import fs from 'node:fs';
import net from 'node:net';
import assert from 'node:assert/strict';
const read = path => fs.readFileSync(path, 'utf8');
const blocked = ['/home','/root','/mnt','/run','/var/run/docker.sock','/etc','/sys'];
for (const path of blocked) assert(!fs.existsSync(path), path);
assert.equal(process.getuid(),65534);
assert.match(read('/proc/self/status'), /CapEff:\\s+0+\\n/);
assert.throws(()=>fs.writeFileSync('/runtime/x','x'), {code:'EROFS'});
const network = await new Promise(resolve => {
  const s = net.connect(443,'192.0.2.1');
  s.once('error',e=>resolve(e.code));
  s.once('connect',()=>{s.destroy();resolve('connected')});
});
assert.equal(network,'ENETUNREACH');
const limits = read('/proc/self/limits').split('\\n').filter(x=>x.includes('Max file size'));
assert.match(limits[0], /67108864/);
console.log(JSON.stringify({node:process.version,arch:process.arch,uid:process.getuid(),
  blocked, network, interfaces:read('/proc/net/dev'),limits,env:Object.keys(process.env)}));
"""


def runtime(root):
    archive = Path("node.tar.xz")
    if digest(archive) != NODE_SHA or (root / NODE).exists():
        raise ValueError("Use a fresh runtime directory and verify Node")
    with tarfile.open(archive) as tar:
        tar.extractall(root, filter="data")
    return dict(kernel=platform.release(), machine=platform.machine(),
                system=platform.freedesktop_os_release()["PRETTY_NAME"],
                nodeArchive=NODE, nodeSha256=NODE_SHA, limits=LIMITS,
                libraries={str(lib): digest(lib) for lib in LIBS},
                bwrap=subprocess.check_output(["bwrap", "--version"], text=True).strip())


def execute(out, label, phase, args, project=None, *, deadline=None):
    cmd = ["systemd-run", "--quiet", "--wait", "--pipe", "--collect"]
    remaining = 600 if deadline is None else min(600, int(deadline - time.monotonic()))
    if remaining < 12:
        raise TimeoutError("round_timeout")
    limits = LIMITS if deadline is None else [
        f"RuntimeMaxSec={min(570, remaining - 10)}" if rule.startswith("RuntimeMaxSec=") else rule for rule in LIMITS
    ]
    for limit in limits:
        cmd += ["-p", limit]
    cmd += ["bwrap", "--unshare-all", "--unshare-user", "--disable-userns", "--die-with-parent",
            "--new-session", "--uid", "65534", "--gid", "65534", "--cap-drop", "ALL", "--clearenv",
            "--hostname", "p0", "--proc", "/proc", "--dev", "/dev", "--size", "134217728",
            "--tmpfs", "/tmp", "--setenv", "HOME", "/tmp", "--setenv", "PATH", "/runtime/bin",
            "--setenv", "PWD", "/case", "--ro-bind", str(out.parent / NODE), "/runtime"]
    for lib in LIBS:
        cmd += ["--ro-bind", str(lib.resolve()), str(lib)]
    if project:
        cmd += ["--ro-bind", str(project), "/case", "--chdir", "/case"]
    if phase == "install":
        cmd += ["--bind", str(project / "node_modules"), "/case/node_modules",
                "--ro-bind", str(Path("cache/_cacache/content-v2").absolute()), "/tmp/cache/_cacache/content-v2"]
    cmd += ["--", "/runtime/bin/node", *args]
    start = time.monotonic()
    result = subprocess.run(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            timeout=remaining, env={"PATH": "/usr/bin:/bin"})
    elapsed = round((time.monotonic() - start) * 1000)
    name = f"logs/{label}-{phase}.txt"
    with (out / name).open("xb") as log:
        log.write(result.stdout)
    row = dict(id=label, phase=phase, command=["node", *args], elapsedMs=elapsed, exit=result.returncode,
               log=name, sha256=digest(out / name))
    with (out / "runs.jsonl").open("a") as stream:
        print(json.dumps(row), file=stream, flush=True)
        os.fsync(stream.fileno())
    print(label, phase, elapsed, result.returncode, flush=True)
    if result.returncode:
        print(result.stdout[:700].decode(errors="replace"), flush=True)
    return result
