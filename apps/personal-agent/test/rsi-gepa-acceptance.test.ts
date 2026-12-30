// End-to-end protocol exercises use only synthetic inputs and temporary archives.
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { read } from "../scripts/rsi/archive.ts";
import { rehearse, verifyAcceptance } from "../scripts/rsi/gepa-funsearch/acceptance.ts";
import { decideB } from "../scripts/rsi/gepa-funsearch/adjudicate.ts";
import type { Evaluate } from "../scripts/rsi/gepa-funsearch/fitness.ts";
import { checkRegistration, pinOf } from "../scripts/rsi/gepa-funsearch/registration.ts";
import { exampleRegistration } from "../scripts/rsi/gepa-funsearch/rehearsal.ts";
import { specimens } from "../scripts/rsi/gepa-funsearch/specimens.ts";
import { evaluate } from "./rsi-gepa-local.ts";

const worker = pinOf("local");
function folder(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "gepa-acceptance-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return join(dir, "run");
}

test("freeze the full candidate menu, strongest H, instruction, worker, and separate input and label pins", () => {
	const registration = exampleRegistration(specimens("pass"), worker, "pass");
	checkRegistration(registration);
	const { development, a, b } = registration;
	assert.throws(() => checkRegistration({ ...registration, version: "M0" }), /invalid_registration/);
	assert.throws(() => checkRegistration({ ...registration, requests: 1 }), /invalid_registration/);
	assert.throws(() => checkRegistration({ ...registration, worker: "" }), /invalid_registration/);
	assert.throws(() => checkRegistration({ ...registration, b: { ...b, labels: a.labels } }), /shared_material/);
	assert.throws(
		() => checkRegistration({ ...registration, inherited: ["order", "var", "var", "alias"] }),
		/instruction_edits/,
	);
	assert.throws(
		() =>
			checkRegistration({
				...registration,
				development: { ...development, candidates: development.candidates.slice(0, -1) },
			}),
		/missing_finalist/,
	);
	assert.throws(
		() =>
			checkRegistration({
				...registration,
				development: { ...development, candidates: development.candidates.slice(1) },
			}),
		/missing_human/,
	);
	development.selection[1].knownTop3 = 1;
	assert.throws(() => checkRegistration(registration), /human_selection_drift/);
});

test("absent authority stops before archive creation or worker startup", async (t) => {
	const dir = folder(t);
	const result = await rehearse(dir, "missing", async () => assert.fail("unexpected_build"));
	assert.equal(result.status, "not_run");
	assert(!existsSync(dir));
});

for (const scenario of ["small", "regression"] as const)
	test(`${scenario} stops after exactly two A executions without using any B case`, async (t) => {
		const dir = folder(t);
		let runs = 0;
		const monitor: Evaluate = (...args) => {
			runs++;
			assert(existsSync(join(dir, "manifest.json")));
			assert.deepEqual(
				args[1],
				specimens(scenario).a.map((s) => s.input),
			);
			return evaluate(...args);
		};
		const result = await rehearse(dir, scenario, async () => ({ worker, evaluate: monitor }));
		assert.equal(result.status, "sealed");
		assert.equal(result.b.status, "not_run");
		assert(!existsSync(join(dir, "b")));
		assert.equal(runs, 2);
		if (scenario === "small") {
			assert.equal(result.a.status, "insufficient");
			assert.equal(result.a.pairs.pValue, 0.0625);
			assert.equal(result.a.pairs.total, 6);
		} else {
			assert.equal(result.a.status, "regression");
			assert(result.a.pairs.meetsThreshold);
			assert.equal(result.a.comparison.next.boundaryErrors, 1);
			assert.equal(result.a.comparison.next.ordinaryErrors, 0);
			const safe = {
				...result.a.comparison,
				improved: true,
				regressed: false,
				addedErrors: 0,
				reasons: [],
				next: { ...result.a.comparison.next, errors: 0, boundaryErrors: 0 },
			};
			const outcome = { kind: "complete", initial: result.a.comparison, inherited: safe } as const;
			const veto = decideB(
				[{ groups: 6 }],
				Array.from({ length: 6 }, () => outcome),
			);
			assert(veto.pairs.meetsThreshold);
			assert.equal(veto.status, "regression");
			assert.equal(veto.initial.violations, 6);
		}
	});

test("A and B seal before scoring, preserve the two windows and support read-only recomputation", async (t) => {
	const dir = folder(t);
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected_network"));
	let runs = 0;
	const { b: groups } = specimens("pass");
	let closed = false;
	const checked: Evaluate = (rule, inputs, limit, accept) => {
		runs++;
		if (runs > 2) assert(existsSync(join(dir, "a", "seal.json")));
		const group = groups.findIndex((g) => g.evaluation[0].input.client.snapshot === inputs[0].client.snapshot);
		if (group >= 0) assert(existsSync(join(dir, "b", `practice-${group}.json`)));
		for (const input of inputs)
			assert.deepEqual(Object.keys(input).sort(), ["after", "before", "bodies", "client", "name"]);
		return evaluate(rule, inputs, limit, accept);
	};
	const build = async () => ({
		worker,
		evaluate: checked,
		close: async () => {
			closed = true;
		},
	});
	const result = await rehearse(dir, "pass", build);
	assert.equal(result.status, "sealed");
	const { a, b, pin } = result;
	assert.equal(result.scope, "synthetic");
	assert.equal(result.formal, "not_run");
	assert(closed);
	assert.equal(network.mock.callCount(), 0);
	assert.equal(a.status, "pass");
	assert.equal(a.pairs.total, 7);
	assert.equal(a.pairs.bothHit, 1);
	assert.equal(a.pairs.wins, 6);
	assert.equal(b.status, "pass");
	assert.equal(b.pairs.total, 6);
	assert.equal(b.pairs.wins, 6);
	assert.equal(b.initial.successes, 0);
	assert.equal(b.inherited.successes, 6);
	assert.deepEqual(
		b.directions.map((w) => w.net),
		[1, 1],
	);
	for (const { initial, inherited } of b.costs) {
		assert.equal(initial.firstGain, 1);
		assert.equal(inherited.firstGain, 1);
		assert.equal(initial.prediction.workers, 1);
		assert.equal(inherited.prediction.workers, 1);
	}
	assert.equal(
		runs,
		2 + b.costs.reduce((n, c) => n + 3 + c.initial.practice.workers + c.inherited.practice.workers, 0),
	);
	assert.doesNotMatch(JSON.stringify(result), /snapshot|@trial|require\(|\.cjs/);
	assert.deepEqual(verifyAcceptance(dir, pin), read(dir, "report.json"));
	await assert.rejects(rehearse(dir, "pass", build), /EEXIST/);
	assert.throws(() => verifyAcceptance(dir, worker), /seal_drift/);
	appendFileSync(join(dir, "b", "practice-0.json"), " ");
	assert.throws(() => verifyAcceptance(dir, pin), /archive_drift/);
	appendFileSync(join(dir, "a", "predictions.json"), " ");
	assert.throws(() => verifyAcceptance(dir, pin), /archive_drift: predictions/);
	appendFileSync(join(dir, "report.json"), " ");
	assert.throws(() => verifyAcceptance(dir, pin), /archive_drift: report/);
});

test("transfer ties preserve the A result and never support a learning claim", async (t) => {
	const result = await rehearse(folder(t), "transfer-tie", async () => ({ worker, evaluate }));
	assert.equal(result.status, "sealed");
	assert.equal(result.a.status, "pass");
	assert.equal(result.b.status, "insufficient");
	assert.equal(result.b.pairs.bothHit, 6);
	assert.equal(result.b.pairs.net, 0);
});

test("a missing or unsettled prediction preserves the full denominator without publishing a partial seal", async (t) => {
	for (const stop of [2, 3]) {
		const dir = folder(t);
		let runs = 0;
		const fail: Evaluate = async (...args) => {
			const usage = await evaluate(...args);
			if (++runs !== stop) return usage;
			return stop === 2 ? { ...usage, count: 0 } : { ...usage, workerBytes: 0 };
		};
		await assert.rejects(
			rehearse(dir, "pass", async () => ({ worker, evaluate: fail })),
			/incomplete_predictions|missing_settlement/,
		);
		assert.equal(runs, stop);
		const total = stop === 2 ? 7 : 6;
		assert.partialDeepStrictEqual(read(dir, "interrupted.json"), {
			stage: stop === 2 ? "a" : "b",
			status: "incomplete",
			pairs: { total, missing: total, lower: null },
		});
		assert.equal(existsSync(join(dir, "a", "seal.json")), stop === 3);
		assert(!existsSync(join(dir, "seal.json")));
		await assert.rejects(
			rehearse(dir, "pass", async () => ({ worker, evaluate })),
			/EEXIST/,
		);
	}
	const result = decideB([{ groups: 1 }], [{ kind: "missing" }]);
	assert.equal(result.status, "incomplete");
	assert.equal(result.directions[0].net, null);
	assert.throws(() => decideB([{ groups: 1 }], []), /window_quota/);
});

test("a manifest change during A blocks B and a worker may never add a confirmation", async (t) => {
	for (const outOfScope of [false, true]) {
		const dir = folder(t);
		let runs = 0;
		const hostile: Evaluate = async (rule, inputs, limit, accept) => {
			if (++runs === 1 && !outOfScope) appendFileSync(join(dir, "manifest.json"), " ");
			return evaluate(rule, inputs, limit, (row, i) =>
				accept(outOfScope ? Object.assign(row, { confirmation: true }) : row, i),
			);
		};
		await assert.rejects(
			rehearse(dir, "pass", async () => ({ worker, evaluate: hostile })),
			/manifest_drift|unexpected_decision/,
		);
		assert(!existsSync(join(dir, "b")));
		assert(!existsSync(join(dir, "seal.json")));
	}
});
