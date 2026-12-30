// Exercise the archived setup-python declaration comparison without WSL or network access.
import assert from "node:assert/strict";
import { test } from "node:test";
import { allowedProjects } from "../scripts/npm-p0/ab-plan.ts";
import { prepareTask } from "../scripts/npm-p0/close-paired.ts";
import { readDeclarations, readPythonDeclarations } from "../scripts/npm-p0/declaration-cache.ts";
import { pythonPlan } from "../scripts/npm-p0/python-plan.ts";
import { pythonTypes } from "../scripts/npm-p0/python-types.ts";
import { pythonUpstream } from "../scripts/npm-p0/python-upstream.ts";

test("the setup-python tsconfig compares production calls with an unchanged semver declaration package", () => {
	const p = pythonPlan(allowedProjects);
	const { before, after } = pythonUpstream(p.left.root, p.right.root);
	const { types, files, companion } = pythonTypes(p, before.files, after.files);
	assert.equal(companion.version, "7.5.8");
	assert.equal(companion.integrity, p.left.tree["node_modules/@types/semver"].integrity);
	assert.equal(files.length, 7);
	assert.equal(types.before?.resolvedCalls, 25);
	assert.equal(types.after?.resolvedCalls, 25);
	assert.equal(types.status, "unknown");
	assert.deepEqual(types.gaps, [
		"after:declaration:TS2344",
		"after:declaration:TS2430",
		"before:declaration:TS2344",
		"before:declaration:TS2430",
	]);
	assert(types.comparison?.sharedDeclarationErrors.every((e) => e.file.startsWith("node_modules/@types/node/")));
	assert.equal(types.comparison?.sharedDeclarationErrors.length, 3);
	for (const file of files) {
		const name = file.slice("declarations/".length, -5).replace(/^(@\w+)-/, "$1/");
		assert(
			types.before?.declarations.some((d) => d.startsWith(`${name}/`)),
			name,
		);
	}
	assert.equal(types.comparison?.pairedCalls.length, 25);
	assert.equal(types.comparison?.signatureChanges, 0);
	assert.deepEqual(types.comparison?.addedDiagnostics, []);
});

test("both the companion and the reused declarations must agree with both locks", () => {
	const p = pythonPlan(allowedProjects);
	assert.throws(() => readDeclarations(p), /wrong_declaration_task/);
	for (const name of ["@types/semver", "@actions/exec"]) {
		const lock = p.right.tree[`node_modules/${name}`];
		const saved = lock.integrity;
		lock.integrity = p.right.root.integrity;
		assert.throws(() => readPythonDeclarations(p), /declaration_lock_changed/);
		lock.integrity = saved;
	}
});

test("the setup-go declaration cache keeps its historical digest", async () => {
	const p = await prepareTask("close-setup-go");
	assert.throws(() => readPythonDeclarations(p), /wrong_declaration_task/);
	assert.equal(readDeclarations(p).sha256, "2643a408bda338ebf1e0bfa4ead78e05cac488be9f7c13993c17522b8fd935d2");
});
