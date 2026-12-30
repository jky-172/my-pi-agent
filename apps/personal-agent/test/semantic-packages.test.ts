// Synthetic package files exercise the offline structural evidence boundary independently of Release proposals.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { openArtifact } from "../scripts/npm-p0/registry.ts";
import { packageEvidence } from "../scripts/npm-p0/semantic-packages.ts";

const root = "const score = require('./lib/calc'); module.exports = {score}";
const expression = "const score = x => { return x + 1 }; module.exports = score";
function fixture(version: string, entry = root, implementation = expression): ReturnType<typeof openArtifact> {
	return {
		ref: {
			name: "example",
			version,
			role: "locked",
			registry: "",
			tarball: "",
			integrity: "",
			sha256: "",
			metadataSha256: "",
			collectedAt: "",
		},
		files: new Map([
			["package.json", JSON.stringify({ name: "example", version, main: "main.js" })],
			["main.js", entry],
			["lib/calc.js", implementation],
		]),
	};
}
const old = fixture("1.0.0");
const target = "2.0.0";

test("body comparison ignores comments, spacing, semicolons and changes outside the body", () => {
	const fresh = fixture(
		target,
		root.replace("module.exports", "module /* root */ . exports"),
		"'use strict'; const score=(x)=>{ /* comment */ return x+1; }; module . exports=score",
	);
	const { comparisons } = packageEvidence(old, fresh, ["score", "Score", "score"]);
	assert.deepEqual(
		comparisons.map((c) => c.bodyChanged),
		[false, null],
	);
	assert.equal(comparisons[0].after?.body.file, "lib/calc.js");
	assert.equal(comparisons[0].before?.property.file, "main.js");
});

test("operators, literal values and automatic semicolon insertion can change the direct body", () => {
	for (const change of ["return x - 1", "return x + 2", "return\nx + 1"]) {
		const fresh = fixture(target, root, expression.replace("return x + 1", change));
		assert.equal(packageEvidence(old, fresh, ["score"]).comparisons[0].bodyChanged, true);
	}
	const first = fixture("1.0.0", root, expression.replace("return x + 1", "for (x;;) break"));
	const next = fixture(target, root, expression.replace("return x + 1", "for (;x;) break"));
	assert.equal(packageEvidence(first, next, ["score"]).comparisons[0].bodyChanged, true);
});

test("dynamic overwrites, duplicate keys, shadowed builtins and same-name private helpers are inconclusive", () => {
	for (const entry of [
		`${root}; module.exports.score = other`,
		`exports.score = replacement; ${root}`,
		`const require = () => fake; ${root}`,
		root.replace("{score}", "{score, score}"),
		root.replace("{score}", "{score, ...other}"),
		root.replace("{score}", "{score, [key]: replacement}"),
		root.replace("{score}", "{alternate: score}"),
		root.replace("'./lib/calc'", "path"),
		root.replace("'./lib/calc'", "'../lib/calc'"),
	]) {
		const row = packageEvidence(old, fixture(target, entry), ["score"]).comparisons[0];
		assert.equal(row.after, null, entry);
		assert.equal(row.bodyChanged, null, entry);
	}
	for (const body of [
		`${expression}; module.exports = other`,
		expression.replace("return", "module.exports = other; return"),
		expression.replace("= score", "= other"),
		expression.replace("= score", "= wrapper(score)"),
		`const score = () => 1; ${expression}`,
		"const score = ( ; module.exports = score",
	]) {
		assert.equal(packageEvidence(old, fixture(target, root, body), ["score"]).comparisons[0].bodyChanged, null, body);
	}
});

test("exports maps, nested scopes and missing implementation files cannot be bypassed by matching spellings", () => {
	const blocked = fixture(target);
	blocked.files.set("package.json", JSON.stringify({ main: "main.js", exports: { ".": null } }));
	const nested = fixture(target);
	nested.files.set("lib/package.json", JSON.stringify({ type: "module" }));
	const absent = fixture(target);
	absent.files.delete("lib/calc.js");
	for (const fresh of [blocked, nested, absent]) {
		assert.equal(packageEvidence(old, fresh, ["score"]).comparisons[0].bodyChanged, null);
	}
});

test("pair only distinct versions of one package opened against both locks", () => {
	assert.throws(() => packageEvidence(old, old, []), /same_version/);
	const fresh = fixture(target);
	fresh.ref.name = "different";
	assert.throws(() => packageEvidence(old, fresh, []), /different_packages/);
	const unlocked = fixture(target);
	unlocked.ref.role = "proposed";
	assert.throws(() => packageEvidence(old, unlocked, []), /unlocked_package/);
});
