// Use archived receipts and rehashed, in-memory corruptions. No client processes run here.
import assert from "node:assert/strict";
import { test } from "node:test";
import { allowedProjects, archive, buildPlans, type Prepared } from "../scripts/npm-p0/ab-plan.ts";
import { report } from "../scripts/npm-p0/ab-result.ts";
import type { Receipt } from "../scripts/npm-p0/ab-session.ts";
import { checkRuns } from "../scripts/npm-p0/close-checks.ts";
import { hash } from "../scripts/npm-p0/projects.ts";
import { safeRead } from "../src/tools/project.ts";

const plans = await buildPlans(archive, allowedProjects);

function archived(check: Prepared["prediction"]["check"]) {
	const p = plans.find((v) => v.prediction.check === check);
	assert(p);
	const data: Receipt[] = p.prediction.jobs.map((j) => JSON.parse(safeRead(archive, `${j.task}-${j.label}.json`)));
	return { p, data };
}

function rewrite(receipt: Receipt, phase: string, update: (text: string) => string) {
	const row = receipt.rows.find((r) => r.phase === phase);
	assert(row);
	row.text = update(row.text);
	assert.notEqual(hash(row.text), row.sha256);
	row.sha256 = hash(row.text);
}

test("four original Jest receipts tie statement hits to the asserted function and distinguish unbound hints", () => {
	const { p, data } = archived("jest");
	const result = checkRuns(p, data);
	assert.equal(result.execution.kind, "not_reproduced");
	assert(result.unboundHints.includes("inc"));
	assert(!result.unboundHints.includes("prerelease"));
	for (const run of result.runs) {
		assert(run.kind === "jest");
		assert.equal(run.fullName, "setup-go converts prerelease versions");
		assert.equal(run.skipped, 48);
		assert.deepEqual(
			run.calls.filter((v) => v.owner === "makeSemver").map((v) => [v.member, v.statementHits]),
			[
				["coerce", 2],
				["valid", 2],
			],
		);
		assert.equal(run.calls.find((c) => c.member === "prerelease")?.statementHits, 0);
	}
});

test("a passing suffix in a different suite is insufficient", () => {
	const { p, data } = archived("jest");
	rewrite(data[1], "test", (text) =>
		text.replace("setup-go converts prerelease versions", "other converts prerelease versions"),
	);
	assert.equal(report(p, data).execution.kind, "not_reproduced");
	assert.throws(() => checkRuns(p, data), /jest_selection/);
});

test("one unrelated positive count cannot stand in for another asserted statement", () => {
	const { p, data } = archived("jest");
	const first = checkRuns(p, data).runs[0];
	assert(first.kind === "jest");
	const coerce = first.calls.find((c) => c.member === "coerce");
	assert(coerce);
	rewrite(data[0], "test", (text) =>
		text.replace(/^RESULT (.+)$/m, (_, raw: string) => {
			const item = JSON.parse(raw);
			item.coverage.counts[coerce.statement] = 0;
			return `RESULT ${JSON.stringify(item)}`;
		}),
	);
	assert.equal(report(p, data).execution.kind, "not_reproduced");
	assert.throws(() => checkRuns(p, data), /asserted_path_uncovered/);
});

test("a blocked installation is distinct from lint errors in the baseline", () => {
	const { p, data } = archived("lint");
	const result = checkRuns(p, data);
	assert.equal(result.execution.kind, "unverified");
	for (const run of result.runs) {
		if (run.label.startsWith("A")) {
			assert(run.kind === "lint");
			assert.equal(run.checkedFiles, 17);
			assert.equal(run.errors, 104);
			assert.equal(run.exit, 1);
		} else {
			assert(run.kind === "install");
			assert.equal(run.code, "ENOTCACHED");
			assert.match(run.diagnostic ?? "", /only-if-cached/);
		}
	}
	rewrite(data[0], "lint", (text) => text.replace('"/case/src/fs-helper.ts"', '"/case/src/foreign.ts"'));
	assert.throws(() => checkRuns(p, data), /lint_scope/);
});

test("a file-level TAP load error is not a test, unrelated failures cannot corroborate an import", () => {
	const { p, data } = archived("esm");
	const result = checkRuns(p, data);
	assert.equal(result.execution.kind, "regression");
	for (const run of result.runs) {
		if (run.label.startsWith("A")) {
			assert(run.kind === "esm");
			assert.equal(run.executed, 1);
			assert.equal(run.skipped, 19);
		} else {
			assert(run.kind === "load");
			assert.equal(run.executed, 0);
			assert(run.probe);
		}
	}
	rewrite(data[3], "call", (text) => text.replace("import glob", "import fake"));
	assert.throws(() => checkRuns(p, data), /load_diagnostic/);
});

test("missing or cross-project receipts fail before projection", () => {
	const { p, data } = archived("esm");
	assert.throws(() => checkRuns(p, data.slice(1)), /round_order/);
	assert.throws(() => checkRuns(p, archived("jest").data), /receipt_conflict/);
});

test("a forged probe and a different TAP test are rejected even with matching totals", () => {
	const { p, data } = archived("esm");
	rewrite(data[1], "probe", (text) => text.replace("import glob", "import fake"));
	assert.throws(() => checkRuns(p, data), /probe_source/);
	rewrite(data[0], "test", (text) =>
		text.replace(/^ok (\d+) - (.+)if it is either a string or array\.$/m, "ok $1 - $2elsewhere"),
	);
	assert.throws(() => checkRuns(p, data), /tap_cases/);
});
