// Verify the four setup-python receipts and rehashed in-memory mutations without invoking the runner.
import assert from "node:assert/strict";
import { test } from "node:test";
import { allowedProjects } from "../scripts/npm-p0/ab-plan.ts";
import type { Receipt } from "../scripts/npm-p0/ab-session.ts";
import { hash } from "../scripts/npm-p0/projects.ts";
import { pythonChecks } from "../scripts/npm-p0/python-checks.ts";
import { folder, pythonPlan } from "../scripts/npm-p0/python-plan.ts";
import { safeRead } from "../src/tools/project.ts";

const original = pythonPlan(allowedProjects);

function archived() {
	const plan = structuredClone(original);
	const data: Receipt[] = plan.prediction.jobs.map((j) => JSON.parse(safeRead(folder, `${j.task}-${j.label}.json`)));
	return { plan, data };
}

function rewrite(r: Receipt, phase: string, update: (text: string) => string) {
	const row = r.rows.find((v) => v.phase === phase);
	assert(row);
	row.text = update(row.text);
	assert.notEqual(row.sha256, hash(row.text));
	row.sha256 = hash(row.text);
	return row;
}

test("a timed-out executor retains the static selection and proves no assertions or compiler verdict", () => {
	const interrupted = original.prediction.jobs.map((j) => ({
		...j,
		issue: "timeout",
		rows: [],
		elapsedMs: 600001,
		diskBytes: null,
	}));
	const result = pythonChecks(original, interrupted);
	assert.equal(result.execution.kind, "unverified");
	assert.equal(result.selection.assertion.line, 50);
	assert.equal(result.selection.call.column, 47);
	assert.equal(result.typecheck.status, "unknown");
	assert(result.runs.every((r) => r.executed === 0 && !r.branchHits && !r.typecheck));
});

test("setup-python's table is bound to the asserted call and both branches of the return statement", () => {
	const { plan, data } = archived();
	const { selection, runs, execution, typecheck } = pythonChecks(plan, data);
	assert.equal(execution.kind, "not_reproduced");
	assert.deepEqual(selection.assertion, { file: "__tests__/utils.test.ts", line: 50, column: 5 });
	assert.deepEqual(selection.call, { file: "src/utils.ts", line: 68, column: 47 });
	assert.equal(selection.cases.length, 10);
	assert.deepEqual(selection.cases[5], {
		fullName: "validateVersion nightly -> true",
		input: "nightly",
		expected: true,
		line: 44,
	});
	assert.deepEqual(
		selection.cases.filter((c) => !c.expected).map((c) => c.input),
		["v7.3.b", "3.b"],
	);
	for (const run of runs) {
		assert.equal(run.state, "pass");
		assert.equal(run.executed, 10);
		assert.equal(run.skipped, 25);
		assert.equal(run.statementHits, 10);
		assert.deepEqual(run.branchHits, [10, 9]);
		assert.deepEqual(run.typecheck, { exit: 0, diagnostics: [] });
		assert.match(run.site, /\/src\/utils\.ts#L68C47$/);
	}
	assert.equal(typecheck.compiler, "5.4.2");
	assert.equal(typecheck.status, "compared");
	assert.deepEqual(typecheck.baseline, []);
	assert.deepEqual(typecheck.addedDiagnostics, []);
});

test("the exact input/expected pairs and skipped entries matter even when totals agree", () => {
	for (const [before, after] of [
		["validateVersion nightly -> true", "validateVersion nightly -> false"],
		["validatePythonVersionFormatForPyPy 3.6 -> true", "other pending"],
	]) {
		const { plan, data } = archived();
		rewrite(data[1], "test", (text) => text.replaceAll(before, after));
		assert.throws(() => pythonChecks(plan, data), /jest_selection/);
	}
});

test("a forged right operand, wrong branch hits, and a different statement are rejected", () => {
	for (const field of ["position", "count", "statement"]) {
		const { plan, data } = archived();
		rewrite(data[0], "test", (text) =>
			text.replace(/^RESULT (.+)$/m, (_, raw: string) => {
				const result = JSON.parse(raw);
				const c = result.coverage;
				const branch = Object.keys(c.branches).find((k) => c.branches[k].locations[0].start.line === 68);
				const statement = Object.keys(c.spans).find((k) => c.spans[k].start.line === 68);
				assert(branch && statement);
				if (field === "position") c.branches[branch].locations[1].start.line = 258;
				else if (field === "count") c.hits[branch][1]++;
				else c.counts[statement]--;
				return `RESULT ${JSON.stringify(result)}`;
			}),
		);
		assert.throws(() => pythonChecks(plan, data), /branch_binding|branch_hits|statement_hits/);
	}
});

test("source binding, command scope and receipt identities survive recomputation", () => {
	const { plan, data } = archived();
	assert.throws(() => pythonChecks(plan, data.slice(1)), /round_order/);
	const changed = structuredClone(data);
	changed[1].runId = changed[0].runId;
	assert.throws(() => pythonChecks(plan, changed), /receipt_conflict/);
	const command = structuredClone(plan);
	command.plan.commands.test[7] = "validate";
	assert.throws(() => pythonChecks(command, data), /jest_command/);
	const path = "__tests__/utils.test.ts";
	plan.plan.sources[path] = plan.plan.sources[path].replace(
		"expect(validateVersion(input))",
		"expect(Boolean(input))",
	);
	for (const side of Object.values(plan.plan.sides)) side.files[path] = hash(plan.plan.sources[path]);
	assert.throws(() => pythonChecks(plan, data), /assertion_changed/);
});

test("a mismatched installed version prevents runtime and compiler claims", () => {
	const { plan, data } = archived();
	rewrite(data[1], "tree", (text) => {
		const result = JSON.parse(text);
		result.installed["node_modules/semver"] = "0.0.0";
		return JSON.stringify(result);
	});
	const result = pythonChecks(plan, data);
	assert.equal(result.execution.kind, "unverified");
	assert.equal(result.typecheck.status, "unknown");
	assert.equal(result.typecheck.addedDiagnostics, null);
});

test("compiler baseline and repeatable new diagnostics remain independent of business assertions", () => {
	const { plan, data } = archived();
	const baseline = "src/a.ts(1,2): error TS2322: baseline\n  continued\n";
	const added = "src/b.ts(3,4): error TS2345: added\n";
	for (const r of data) {
		rewrite(r, "typecheck", () => baseline + (r.label.startsWith("B") ? added : "")).exit = 2;
	}
	const result = pythonChecks(plan, data);
	assert.equal(result.execution.kind, "not_reproduced");
	assert.deepEqual(result.typecheck.baseline, [
		{ location: "src/a.ts(1,2)", code: 2322, message: "baseline\n  continued" },
	]);
	assert.deepEqual(result.typecheck.addedDiagnostics, [{ location: "src/b.ts(3,4)", code: 2345, message: "added" }]);
	rewrite(data[3], "typecheck", () => baseline);
	const unstable = pythonChecks(plan, data);
	assert.equal(unstable.typecheck.status, "unknown");
	assert.equal(unstable.typecheck.addedDiagnostics, null);
});
