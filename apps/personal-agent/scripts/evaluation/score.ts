// Verify the published campaign without a working tree, model credentials, browser or network.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compile, int, obj, oneOf, str } from "@earendil-works/pi-schema";
import { readRecoveryHistory } from "../reliability/history.ts";
import { readMetrics } from "../reliability/metrics.ts";
import { replayAgentEvaluation } from "./agent.ts";
import { replayBfcl } from "./bfcl.ts";
import { type Batch, campaignLimit, ceilings } from "./budget.ts";
import { replayDiagnostic } from "./diagnostic.ts";
import { replayExtraction } from "./extraction.ts";
import { archive } from "./inputs.ts";
import { replayPaths } from "./paths.ts";

const usage = obj(
	{ input: int({ minimum: 0 }), output: int({ minimum: 0, maximum: 2048 }), total: int({ minimum: 1 }) },
	{ open: true },
);
const actual = compile(
	obj({ sequence: int(), id: str(), attempt: int(), kind: oneOf(["settled"]), usage, status: int() }, { open: true }),
);
const batchNames = ["agent", "extraction", "bfcl", "diagnostic"] as const;

function lines(file: string) {
	return readFileSync(file, "utf8")
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
}

// Every completed external request has exactly one durable reservation and one application observation.
export function reconcile(directory: string, batch: Batch) {
	const dir = join(directory, "ledger", batch);
	const plan = JSON.parse(readFileSync(join(dir, "reservation.json"), "utf8"));
	assert.deepEqual(
		[
			plan.batch,
			plan.model,
			plan.requests,
			plan.outputCap,
			plan.capCny,
			plan.inputPerMillionCny,
			plan.outputPerMillionCny,
			plan.maximumCny,
		],
		[batch, "Qwen/Qwen3-8B", ceilings[batch], 2048, 10, 0, 0, 0],
	);
	const entries = lines(join(dir, "wire.jsonl"));
	const attempts = lines(
		join(
			directory,
			batch === "agent" ? "agent-live" : batch,
			batch === "bfcl" ? "observations.jsonl" : "attempts.jsonl",
		),
	);
	const expected =
		batch === "bfcl" ? JSON.parse(readFileSync(join(directory, "bfcl", "expected-runs.json"), "utf8")).rows : null;
	const requests = entries.length / 2;
	assert(Number.isInteger(requests) && requests <= attempts.length);
	if (batch === "agent") assert(attempts.length <= ceilings.agent);
	else assert.equal(attempts.length, ceilings[batch]);
	const notSent: string[] = [];
	const unknownUsage: string[] = [];
	const counts = new Map<string, number>();
	let input = 0,
		output = 0;
	for (const [i, row] of attempts.entries()) {
		const before = entries[i * 2],
			after: unknown = entries[i * 2 + 1];
		const id = batch === "agent" ? row.runId : row.id;
		const attempt = (counts.get(id) ?? 0) + 1;
		counts.set(id, attempt);
		assert(attempt <= (batch === "agent" ? 4 : 1));
		if (i >= requests) {
			// The budget wrapper stops before fetch after an interrupted stream.
			assert.equal(unknownUsage.length, 1, "Missing reservation without a terminal transport error");
			assert.deepEqual(
				[row.status, row.reason, row.httpStatus, row.usage, row.candidate],
				["failed", "model_error", null, null, null],
			);
			notSent.push(id);
			continue;
		}
		assert.deepEqual([before.id, before.attempt, before.sequence, before.kind], [id, attempt, i + 1, "reserved"]);
		assert.match(before.bodySha256, /^[0-9a-f]{64}$/);
		if (batch === "diagnostic" && i + 1 === requests && row.reason === "timeout") {
			assert.deepEqual(after, { id, attempt, sequence: i + 1, kind: "unknown", usage: null });
			assert.deepEqual([row.status, row.httpStatus, row.candidate], ["failed", 200, null]);
			// A partial usage value in the application stream is not an independent settlement.
			unknownUsage.push(id);
			continue;
		}
		assert(actual.check(after), "Unsettled wire attempt");
		assert.deepEqual([after.id, after.attempt, after.sequence, after.status], [id, attempt, i + 1, 200]);
		assert.equal(entries[i * 2 + 1].mismatch, false);
		if (batch === "agent") assert.equal(row.number, attempt);
		if (batch === "bfcl") assert.equal(before.bodySha256, expected[i].bodySha256);
		const u = after.usage;
		assert.deepEqual(u, batch === "bfcl" ? row.output.usage : row.usage);
		assert.equal(u.input + u.output, u.total);
		input += u.input;
		output += u.output;
	}
	return {
		batch,
		requests,
		knownRequests: requests - unknownUsage.length,
		notSent,
		unknownUsage,
		input,
		output,
		knownTokens: input + output,
		tariffCny: 0,
	};
}

export function verifyEvidence(directory: string) {
	const hashes: Record<string, string> = JSON.parse(readFileSync(join(directory, "checksums.json"), "utf8"));
	const files = readdirSync(directory, { recursive: true, encoding: "utf8" })
		.map((name) => name.replaceAll("\\", "/"))
		.filter((name) => name !== "checksums.json" && /\.(jsonl?|png)$/.test(name))
		.sort();
	assert.deepEqual(Object.keys(hashes).sort(), files, "Missing or unexpected evidence");
	for (const name of files) {
		const digest = hashes[name];
		const data = readFileSync(join(directory, name));
		assert.equal(createHash("sha256").update(data).digest("hex"), digest, `Archive drift: ${name}`);
	}
	return files.length;
}

export async function scoreCampaign() {
	const directory = fileURLToPath(archive);
	const files = verifyEvidence(directory);
	const paths = await replayPaths(join(directory, "paths"));
	const faux = replayAgentEvaluation(join(directory, "agent"));
	const live = replayAgentEvaluation(join(directory, "agent-live"));
	assert(faux.provider === "faux" && live.provider === "siliconflow");
	const bfcl = replayBfcl(join(directory, "bfcl"));
	const extraction = await replayExtraction(join(directory, "extraction"));
	const diagnostic = await replayDiagnostic(directory);
	const ast = JSON.parse(readFileSync(join(directory, "bfcl", "ast-crosscheck.json"), "utf8"));
	assert.equal(ast.n, bfcl.multiple.n);
	assert.equal(ast.custom, bfcl.multiple.exact);
	assert.deepEqual(
		ast.input,
		Object.fromEntries(
			["expected-runs.json", "observations.jsonl", "scores.json"].map((file) => [
				file,
				createHash("sha256")
					.update(readFileSync(join(directory, "bfcl", file)))
					.digest("hex"),
			]),
		),
	);
	assert.deepEqual(
		ast.rows.map((row: { id: string }) => row.id),
		bfcl.scores.filter((s) => s.kind === "multiple").map((s) => s.id),
	);
	assert.equal(ast.ast, ast.rows.filter((row: { ast: boolean }) => row.ast).length);
	assert.deepEqual(extraction.downstream[0].overall, paths.V2, "Path scorer disagreement");
	const history = readRecoveryHistory();
	const supplement = readMetrics(join(directory, "recovery/supplement"));
	assert.deepEqual(supplement.failures, []);
	const batches = batchNames.map((batch) => reconcile(directory, batch));
	const knownTokens = batches.reduce((n, b) => n + b.knownTokens, 0);
	const knownRequests = batches.reduce((n, b) => n + b.knownRequests, 0);
	const requests = batches.reduce((n, b) => n + b.requests, 0);
	assert(requests <= campaignLimit);
	const groups = live.paired.groups;
	assert.equal(groups.M0.sent + groups.M1.sent + (groups.M2?.sent ?? 0), batches[0].requests);
	assert.equal(bfcl.providerUsage.total, batches[2].knownTokens);
	const comparisons = diagnostic.comparisons.map((row) => ({
		...row,
		transport: batches[3].notSent.includes(row.id)
			? "not_run"
			: batches[3].unknownUsage.includes(row.id)
				? "interrupted"
				: "settled",
	}));
	const coverage = diagnostic.groups.map(({ name }) => {
		const rows = diagnostic.results.filter((r) => r.cohort === name);
		const valid = rows.filter((r) => r.B !== null);
		return {
			name,
			planned: rows.length,
			sent: rows.filter((r) => !batches[3].notSent.includes(r.id)).length,
			parsed: valid.length,
			targetsWithOutput: valid.reduce((n, r) => n + r.review.targets.length, 0),
			plannedTargets: rows.reduce((n, r) => n + r.review.targets.length, 0),
		};
	});
	const { week7, week8, r0, f03 } = history;
	return {
		provenance: { files, apiRequestsDuringReplay: 0 },
		billing: { batches, knownTokens, knownRequests, requests, tariffCny: 0, billedCny: null },
		agent: { groups, governance: faux.governance, primary: live.paired.primary.difference, m2: live.m2 },
		bfcl: { multiple: bfcl.multiple, irrelevance: bfcl.irrelevance, protocol: bfcl.label, archivedAst: ast.ast },
		paths: { pairs: paths.validPairs, hostAgrees: paths.hostAgrees, V1: paths.V1, V2: paths.V2 },
		extraction: {
			groups: extraction.groups,
			diagnostic: { groups: diagnostic.groups, comparisons, coverage },
			downstream: extraction.downstream.map((r) => ({ arm: r.arm, score: r.overall })),
			holdout: extraction.sealed,
		},
		recovery: { week7, week8, r0, f03, ...supplement.summary },
	};
}
if (import.meta.main) {
	const result = await scoreCampaign();
	if (process.argv[2] === "--json") console.log(JSON.stringify(result, null, 2));
	else {
		assert.equal(process.argv.length, 2, "Usage: score.ts [--json]");
		const { billing, agent, bfcl, paths, extraction, recovery } = result;
		console.log("Verified files", result.provenance.files, "offline");
		console.table(billing.batches);
		console.log(
			"Qwen requests",
			billing.requests,
			"confirmed usage for",
			billing.knownRequests,
			"known tokens",
			billing.knownTokens,
		);
		console.log(
			"Strict completion (M0, M1)",
			agent.groups.M0.strict,
			agent.groups.M1.strict,
			"of",
			agent.groups.M1.tasks,
		);
		console.log(bfcl.protocol, bfcl.multiple, bfcl.irrelevance, "archived AST", bfcl.archivedAst);
		console.log("Paths", paths.pairs, "pairs, V2 host agreement", paths.hostAgrees);
		for (const group of extraction.groups) {
			console.log(group.name);
			console.table(group.arms);
		}
		console.log("Post-hoc schema diagnostic. Recall includes all planned targets.");
		console.table(extraction.diagnostic.coverage);
		for (const group of extraction.diagnostic.groups) {
			console.log(group.name);
			console.table(group.arms);
		}
		console.log("Recovery", recovery.r0.passed, "of", recovery.r0.planned, recovery.R1, recovery.R2);
	}
}
