"""Public js-wacz checks, shared unchanged across revisions."""
from isolate import NPM, SMOKE

TREE = """
import fs from 'node:fs';
import assert from 'node:assert/strict';
const packages = JSON.parse(fs.readFileSync('package-lock.json')).packages;
const installed = {};
function scan(dir) {
  if (!fs.existsSync(dir)) return;
  for (const part of fs.readdirSync(dir)) {
    if (part.startsWith('.')) continue;
    const name = dir + '/' + part;
    if (part.startsWith('@')) { scan(name); continue; }
    const {version} = JSON.parse(fs.readFileSync(name + '/package.json'));
    assert.equal(version,packages[name].version,name);
    installed[name] = version;
    scan(name + '/node_modules');
  }
}
scan('node_modules');
const absent = Object.keys(packages).filter(k=>k && !installed[k]);
console.log(JSON.stringify({installed,absent,entry:import.meta.resolve('glob')}));
for (const k of absent) assert(packages[k].optional,k);
"""
LOAD = """
import { WACZ } from './index.js';
import assert from 'node:assert/strict';
assert.equal(typeof WACZ, 'function');
console.log('loaded WACZ');
"""
FIXTURES = """
const pattern = 'fixtures/*.warc.gz';
const expected = ['fixtures/lil-about.warc.gz','fixtures/lil-projects.warc.gz'];
"""
CALL = LOAD + FIXTURES + """
const value = new WACZ({input:pattern,output:'/tmp/probe.wacz'});
assert.deepEqual(value.WARCs.sort(),expected);
console.log('constructor matched', value.WARCs);
"""
PROBE = FIXTURES + """
import assert from 'node:assert/strict';
import glob from 'glob';
assert.deepEqual(glob.sync(pattern).sort(),expected);
console.log('default.sync matched');
"""
ESM = ["--input-type=module", "-e"]
ENV = {"isolation": [*ESM, SMOKE], "npm": [NPM, "--version"]}
CHECKS = {
    "install": [NPM, "ci", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", "--cache=/tmp/cache"],
    "tree": [*ESM, TREE],
    "load": [*ESM, LOAD],
    "call": [*ESM, CALL],
    "test": ["--test", "--test-name-pattern=^WACZ constructor accepts options.input ", "index.test.js"],
    "probe": [*ESM, PROBE],
}
