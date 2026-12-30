"""New development batch using the existing offline sandbox, lock check and receipt writer."""
import base64
import contextlib
import fcntl
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile

from stage import CACHE, dependencies, HERE, OUT, PINS
from ab_inputs import encode, prepare as original
from ab_worker import persist, trial
from case import CHECKS, ENV, ESM, TREE
from isolate import execute, runtime
from prefetch import cache, private
from prepare import digest
from python_case import prepare as python_plan


def stage():
    missing = []
    for sri in dependencies():
        target = cache(sri)
        algo, digest64 = sri.split('-', 1)
        expected = base64.b64decode(digest64, validate=True)
        source = target if target.is_file() else CACHE / 'w3-deps' / expected.hex()
        if not source.is_file():
            missing.append(sri)
            continue
        data = source.read_bytes()
        if hashlib.new(algo, data).digest() != expected:
            raise ValueError(sri)
        if not target.exists():
            target.parent.mkdir(parents=True, exist_ok=True)
            with target.open('xb') as stream:
                stream.write(data)
    (CACHE / 'w3-needed.json').write_bytes(encode(missing))
    print('missing', len(missing))


CLIENTS = ('setup-node', 'stale', 'setup-python', 'setup-go', 'checkout')
TSC = ['node_modules/typescript/bin/tsc', '--noEmit', '--pretty', 'false']


def prepare(root, name, deadline=None):
    if name == 'setup-python':
        return python_plan(root, name, deadline)
    if name in ('setup-go', 'checkout'):
        plan = original(root, name, deadline)
        plan['commands']['typecheck'] = TSC
        return plan
    package, a, b, left, right = PINS[name]
    sides = {}
    for key, sha, expected in [('A', a, left), ('B', b, right)]:
        archive = CACHE / f'w3-{sha}.zip'
        dest = root / key
        data = archive.read_bytes()
        if hashlib.sha256(data).hexdigest() != expected:
            raise ValueError('zip drift')
        files = json.loads(subprocess.check_output(
            ['python3', '-I', str(HERE.parent / 'source.py'), str(dest), 'actions/' + name, sha], input=data))
        if any(f.endswith('.npmrc') or (f.endswith('/package.json') and f != '__tests__/data/package.json')
               or f.startswith('node_modules/') for f in files):
            raise ValueError('unsupported project')
        manifest = (dest / 'package.json').read_bytes().decode()
        if 'workspaces' in json.loads(manifest) or 'MIT' not in (dest / 'LICENSE').read_text():
            raise ValueError('workspace or license')
        sides[key] = dict(sha=sha, archive=expected, files=files, manifest=manifest,
                          lock=(dest / 'package-lock.json').read_bytes().decode())
    if {k for k in sides['A']['files'].keys() | sides['B']['files'].keys()
            if sides['A']['files'].get(k) != sides['B']['files'].get(k)} != {'package.json', 'package-lock.json'}:
        raise ValueError('unexpected delta')
    sources = {f: (root / 'A' / f).read_bytes().decode() for f in sorted(sides['A']['files'])
               if not f.startswith(('dist/', 'build/', 'coverage/')) and (f.endswith(('.js', '.ts')) or f == 'tsconfig.json')}
    entry = 'src/distributions/base-distribution.ts' if name == 'setup-node' else 'src/main.ts'
    resolver = f"createRequire('/case/{entry}').resolve('{package}')"
    tree = "import { createRequire } from 'node:module';\n" + TREE.replace("import.meta.resolve('glob')", resolver)
    commands = dict(install=CHECKS['install'], tree=[*ESM, tree], typecheck=TSC)
    env = runtime(root)
    out = root / 'evidence'
    (out / 'logs').mkdir(parents=True)
    for phase, args in ENV.items():
        result = execute(out, 'env', phase, args, deadline=deadline)
        result.check_returncode()
        if phase == 'npm' and result.stdout.strip() != b'10.8.2':
            raise ValueError('npm drift')
    return dict(projectId=name, package=package, fromFile=entry, sides=sides, sources=sources,
                license=(root / 'A/LICENSE').read_text(), env=env, smoke=ENV, commands=commands,
                generate=None, timeout=600)


def freeze(name):
    with tempfile.TemporaryDirectory(dir=Path.cwd()) as tmp, contextlib.redirect_stdout(io.StringIO()):
        data = encode(prepare(Path(tmp), name))
    pinned = Path('w3-' + name + '.plan')
    if not pinned.exists():
        with pinned.open('xb') as stream:
            stream.write(data)
    if data != pinned.read_bytes():
        raise ValueError('plan drift')
    plan = json.loads(data)
    if name in PINS:
        dest = OUT / 'inputs' / (name + '.json')
        dest.parent.mkdir(parents=True, exist_ok=True)
        if not dest.exists():
            with dest.open('xb') as stream:
                stream.write(data)
        if dest.read_bytes() != data:
            raise ValueError('archive drift')
    print(name, digest(pinned), plan['sides']['A']['files']['package.json'],
          plan['sides']['A']['files']['package-lock.json'], flush=True)


def accept(op, name, label, ref, run_id):
    if (op not in ('query', 'submit') or name not in CLIENTS or label not in ('A1', 'A2', 'B1', 'B2')
            or ref != digest(Path('w3-' + name + '.plan'))
            or run_id != hashlib.sha256(f'w3-{name}/{ref}/{label}'.encode()).hexdigest()):
        raise ValueError('unauthorized')
    directory = Path.cwd() / 'jobs' / run_id
    directory.mkdir(parents=True, exist_ok=True)
    with (directory / 'guard').open('a') as guard:
        try:
            fcntl.flock(guard, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return dict(kind='running')
        request = [name, label, ref, run_id]
        started, result = directory / 'started', directory / 'receipt'
        if started.exists():
            if json.loads(started.read_bytes()) != request or not result.exists():
                return dict(kind='unknown')
            return dict(kind='done', receipt=json.loads(result.read_bytes()))
        if result.exists() or op == 'query':
            return dict(kind='unknown' if result.exists() else 'absent')
        persist(directory, 'started', request)
        with tempfile.TemporaryDirectory(dir=directory) as tmp, contextlib.redirect_stdout(io.StringIO()):
            receipt = trial(Path(tmp), *request, prepare_plan=prepare)
        persist(directory, 'receipt', receipt)
        return dict(kind='done', receipt=receipt)


if __name__ == '__main__':
    private()
    if sys.argv[1:] == ['stage']:
        stage()
    elif sys.argv[1:] == ['freeze']:
        for client in CLIENTS:
            freeze(client)
    else:
        print(json.dumps(accept(*sys.argv[1:])))
