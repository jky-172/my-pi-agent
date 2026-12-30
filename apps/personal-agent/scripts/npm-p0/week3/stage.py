"""Read pinned ZIPs and stage registry data without executing project code."""
import base64
import concurrent.futures
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

ROOT = HERE.parents[2]
OUT = ROOT / 'experiments/npm-p0/week-3/evidence'
CACHE = ROOT / '.artifacts/npm-p0'
PINS = {
    'setup-node': ('uuid', '40337cb8f758cccdfe3475af609daa63f81c7e23', '10a0b97ffeba7c7ac684a526adfe3caca4dd7a1e',
                   'a66fb93c75d8dfab52cb9e119df697461fd127ec95424f71e0eb1bc6a84b34c5', 'dbafe47a4540309a6dedeb0836a63d3e4272092d9c290af1deb652020f28a515'),
    'stale': ('semver', '03af7c36d33f4905e618fac0a1bb7e6d05f0d41b', '77cf17d69443982e8709a512beb3c2810289e94a',
              'b81f9ad593da3a53ab06ed86c5fa1b53aa9765c173fcf350600d47b7987b14cc', '2d9a2c0d0fc3279365a21bea9bca87ffa08d0f688909d0b60933edf3e2207e2b'),
}


def dependencies():
    items = {}
    for name, (_, a, b, left, right) in PINS.items():
        for sha, expected in [(a, left), (b, right)]:
            path = CACHE / f'w3-{sha}.zip'
            if not path.exists():
                subprocess.run(['curl.exe', '-qfsS', '--max-time', '60', '--max-filesize', '50000000',
                                '-o', str(path), f'https://codeload.github.com/actions/{name}/zip/{sha}'], check=True)
            if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
                raise ValueError('zip')
            with ZipFile(path) as z:
                if z.comment != sha.encode():
                    raise ValueError('commit')
                lock = json.loads(z.read(f'{name}-{sha}/package-lock.json'))
                for k, entry in lock['packages'].items():
                    if k:
                        items[entry['integrity']] = entry['resolved']
    return items


def download(pair):
    sri, url = pair
    if not re.fullmatch(r'https://registry\.npmjs\.org/[@\w./+-]+\.tgz', url) or '..' in url:
        raise ValueError(url)
    algo, digest = sri.split('-', 1)
    expected = base64.b64decode(digest, validate=True)
    if algo == 'sha1':
        match = re.fullmatch(r'https://registry\.npmjs\.org/((?:@[\w.-]+/)?[\w.-]+)/-/[\w.-]+-(\d+\.\d+\.\d+)\.tgz', url)
        if not match:
            raise ValueError(url)
        registry = 'https://registry.npmjs.org/' + '/'.join(match.groups())
        meta = json.loads(subprocess.check_output(['curl.exe', '-qfsS', '--retry-all-errors', '--retry', '4', '--max-time', '20', registry]))
        dist = meta['dist']
        if dist['tarball'] != url or not dist['integrity'].startswith('sha512-'):
            raise ValueError(url)
        data = download((dist['integrity'], url))
        if hashlib.sha1(data).digest() != expected:
            raise ValueError(url)
        (CACHE / 'w3-deps' / expected.hex()).write_bytes(data)
        return data
    if algo != 'sha512' or len(expected) != 64:
        raise ValueError(url)
    dest = CACHE / 'w3-deps' / expected.hex()
    if dest.exists():
        data = dest.read_bytes()
    else:
        data = subprocess.check_output(['curl.exe', '-qfsS', '--retry-all-errors', '--retry', '4', '--max-time', '30', '--max-filesize', '50000000', url])
    if hashlib.sha512(data).digest() != expected:
        raise ValueError(url)
    if not dest.exists():
        dest.write_bytes(data)
    return data


if __name__ == '__main__':
    items = dependencies()
    print(len(items), {k.split('-')[0] for k in items}, flush=True)
    if sys.argv[1:] == ['stage']:
        (CACHE / 'w3-deps').mkdir(exist_ok=True)
        pending = json.loads((CACHE / 'w3-needed.json').read_bytes())
        with concurrent.futures.ThreadPoolExecutor(5) as workers:
            tasks = [workers.submit(download, (sri, items[sri])) for sri in pending]
            failures = [str(task.exception()) for task in tasks if task.exception()]
        print('verified', len(pending) - len(failures), 'failures', len(failures), failures[:4])
        sys.exit(int(bool(failures)))
