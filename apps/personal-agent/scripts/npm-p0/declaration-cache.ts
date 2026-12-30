// Import a fixed set of unchanged tarballs from the isolated npm cache. Replay never accesses WSL.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { safeRead } from "../../src/tools/project.ts";
import { allowedProjects, type Entry, type Prepared } from "./ab-plan.ts";
import { prepareTask } from "./close-paired.ts";
import { publish } from "./inputs.ts";
import { closeGrant, hash } from "./projects.ts";
import { folder as pythonFolder, pythonPlan } from "./python-plan.ts";
import { unpack } from "./registry.ts";
import { acceptance } from "./supplements.ts";

const folder = join(acceptance, "declarations");
const names = [
	"@actions/cache",
	"@actions/core",
	"@actions/exec",
	"@actions/glob",
	"@actions/http-client",
	"@actions/io",
	"@actions/tool-cache",
	"@types/node",
	"undici-types",
	"undici",
];
const limit = 1024 * 1024;
const companion = "@types/semver";
// The other five setup-python declaration dependencies have identical SRI to the existing archive.
const pythonLocal = [
	companion,
	"@actions/cache",
	"@actions/core",
	"@actions/http-client",
	"@types/node",
	"undici",
	"@iarna/toml",
];
const pythonDir = join(pythonFolder, "declarations");

/** Verify both locks and reconstruct only the package and declaration files visible to TypeScript. */
export function readDeclarations(p: Prepared) {
	assert.equal(p.prediction.task, closeGrant.analysisId, "wrong_declaration_task");
	return readSet(p, names);
}

/** Bind setup-python's companion separately so it cannot mask the target package's own declarations. */
export function readPythonDeclarations(p: Prepared) {
	assert.equal(p.prediction.task, "close-setup-python", "wrong_declaration_task");
	const { lock, bytes, inputs } = read(p, companion);
	assert.equal(lock.version, "7.5.8", "wrong_companion");
	return {
		cache: readSet(p, [...names, "@iarna/toml"]),
		declarations: inputs,
		files: pythonLocal.map((name) => `declarations/${binding(p, name).file}`),
		companion: { name: companion, version: lock.version, integrity: lock.integrity, sha256: hash(bytes) },
	};
}

function read(p: Prepared, name: string) {
	const { lock, file, dir } = binding(p, name);
	const record = safeRead(dir, file);
	const body: unknown = JSON.parse(record);
	assert(typeof body === "string" && body.length <= 4 * Math.ceil(limit / 3), "declaration_size");
	const bytes = Buffer.from(body, "base64");
	assert.equal(bytes.toString("base64"), body, "invalid_body");
	return { lock, record, bytes, inputs: decode(name, lock, bytes) };
}

function readSet(p: Prepared, required: string[]) {
	const packages = new Map<string, ReadonlyMap<string, string>>();
	const digest = createHash("sha256");
	let size = 0;
	for (const name of required) {
		const { record, inputs } = read(p, name);
		for (const source of inputs.values()) size += Buffer.byteLength(source);
		assert(size <= 8 * limit, "declaration_limit");
		packages.set(name, inputs);
		digest.update(name).update("\0").update(hash(record));
	}
	return { packages, sha256: digest.digest("hex") };
}

function binding(p: Prepared, name: string) {
	const dir = p.prediction.task === "close-setup-python" && pythonLocal.includes(name) ? pythonDir : folder;
	const key = `node_modules/${name}`;
	const lock = p.left.tree[key];
	assert.deepEqual(lock, p.right.tree[key], "declaration_lock_changed");
	assert.match(lock.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
	assert.equal(lock.resolved, `https://registry.npmjs.org/${name}/-/${name.split("/").at(-1)}-${lock.version}.tgz`);
	return { lock, file: `${name.replace("/", "-")}.json`, dir };
}

function decode(name: string, lock: Entry, bytes: Buffer) {
	assert(bytes.length <= limit, "declaration_size");
	assert.equal(`sha512-${createHash("sha512").update(bytes).digest("base64")}`, lock.integrity, "declaration_sri");
	const files = unpack(bytes, name.startsWith("@types/") ? name.slice(7) : undefined);
	const pkg: unknown = JSON.parse(files.get("package.json") ?? "null");
	assert(pkg && typeof pkg === "object" && "name" in pkg && "version" in pkg);
	assert.equal(pkg.name, name, "declaration_name");
	assert.equal(pkg.version, lock.version, "declaration_version");
	const result = new Map<string, string>();
	for (const [file, source] of files) {
		if (/\.d\.[cm]?ts$|(^|\/)package\.json$/.test(file)) result.set(file, source);
	}
	return result;
}

if (import.meta.main) {
	const python = process.argv[2] === "collect-python";
	assert.deepEqual(process.argv.slice(2), [python ? "collect-python" : "collect"]);
	const p = python ? pythonPlan(allowedProjects) : await prepareTask(closeGrant.analysisId);
	for (const name of python ? pythonLocal : names) {
		const { lock, file, dir } = binding(p, name);
		const key = Buffer.from(lock.integrity.slice(7), "base64").toString("hex");
		const path = `/var/tmp/npm-p0-ab-v1/cache/_cacache/content-v2/sha512/${key.slice(0, 2)}/${key.slice(2, 4)}/${key.slice(4)}`;
		const bytes = execFileSync(
			"wsl.exe",
			["-d", "Ubuntu", "-u", "root", "--exec", "/usr/bin/head", "-c", String(limit + 1), "--", path],
			{
				stdio: ["ignore", "pipe", "pipe"],
				env: { ...process.env, WSLENV: "" },
				timeout: 30000,
				maxBuffer: limit + 1,
			},
		);
		const files = decode(name, lock, bytes);
		publish(dir, file, bytes.toString("base64"));
		console.log(name, lock.version, bytes.length, files.size);
	}
	console.log(python ? readPythonDeclarations(p).cache.sha256 : readDeclarations(p).sha256);
}
