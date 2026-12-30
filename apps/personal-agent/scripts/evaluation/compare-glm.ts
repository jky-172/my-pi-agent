// Verify the frozen model comparison without importing a live transport or requesting inference.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { replayAgentEvaluation } from "./agent.ts";
import type { Run } from "./agent-runs.ts";
import { replayBfcl } from "./bfcl.ts";
import { glm } from "./budget.ts";
import { replayDiagnostic } from "./diagnostic.ts";
import { replayExtraction } from "./extraction.ts";
import { reconcileContinuation } from "./glm-ledger.ts";
import { archive, sha } from "./inputs.ts";
import { scoreCampaign, verifyEvidence } from "./score.ts";

const base = fileURLToPath(archive);
const trial = fileURLToPath(new URL("../../experiments/glm-53/", import.meta.url));
const final = join(trial, "continuation");

function json(dir: string, name: string) {
	return JSON.parse(readFileSync(join(dir, name), "utf8"));
}

function compareTasks() {
	const left = join(base, "agent-live");
	const right = join(trial, "agent-live");
	const old = replayAgentEvaluation(left);
	const current = replayAgentEvaluation(right);
	assert.equal(current.modelId, glm);
	assert.equal(current.paired.groups.M2, null);
	const q = json(left, "manifest.json");
	const g = json(right, "manifest.json");
	for (const key of ["promptHash", "lock", "durable", "versions", "repetitions", "provider"])
		assert.deepEqual(g[key], q[key]);
	for (const path of [
		"scripts/evaluation/agent-runs.ts",
		"scripts/evaluation/agent-score.ts",
		"src/agent/context.ts",
		"src/agent/analysis-agent.ts",
		"src/tools/agent-tools.ts",
	])
		assert.equal(g.sourceSha256[path], q.sourceSha256[path]);
	assert.deepEqual(
		[g.generation.temperature, g.generation.requestedThinking, g.generation.retries],
		[q.generation.temperature, q.generation.thinking, q.generation.retries],
	);
	const plan = json(left, "expected-runs.json");
	for (const row of plan.primary) {
		assert.equal(row.config.modelId, "Qwen/Qwen3-8B");
		row.config.modelId = glm;
	}
	assert.deepEqual(json(right, "expected-runs.json").primary, plan.primary);
	function hashes(dir: string) {
		return readFileSync(join(dir, "observations.jsonl"), "utf8")
			.trimEnd()
			.split("\n")
			.map((line): Omit<Run, "attempts"> => JSON.parse(line))
			.filter((r) => r.arm !== "M2")
			.map(({ id, projectHash, releaseHashes }) => ({ id, projectHash, releaseHashes }));
	}
	assert.deepEqual(hashes(left), hashes(right));
	const pairs = current.paired.marks.map((mark) => {
		const before = old.paired.marks.find((m) => m.id === mark.id);
		assert(before);
		return {
			id: mark.id,
			arm: mark.arm,
			qwen: before.strict,
			glm: mark.strict,
			before: before.reason,
			after: mark.reason,
		};
	});
	const arms = (["M0", "M1"] as const).map((arm) => {
		const rows = pairs.filter((p) => p.arm === arm);
		const wins = rows.filter((p) => p.glm && !p.qwen).length;
		const losses = rows.filter((p) => !p.glm && p.qwen).length;
		return {
			arm,
			wins,
			ties: rows.length - wins - losses,
			losses,
			qwen: old.paired.groups[arm],
			glm: current.paired.groups[arm],
		};
	});
	return { pairs, arms, prefetch: current.paired.primary };
}

function compareBfcl() {
	const dir = join(final, "bfcl");
	const before = replayBfcl(join(base, "bfcl"));
	const after = replayBfcl(dir);
	const ast = json(dir, "ast-crosscheck.json");
	assert.equal(ast.model, glm);
	assert.equal(ast.officialModelHandler, false);
	assert.equal(ast.baselinePlanSha256, sha(readFileSync(join(base, "bfcl/expected-runs.json"), "utf8")));
	assert.equal(ast.n, after.multiple.n);
	assert.equal(ast.custom, after.multiple.exact);
	for (const name of ["expected-runs.json", "observations.jsonl", "scores.json"])
		assert.equal(ast.input[name], sha(readFileSync(join(dir, name), "utf8")));
	assert.deepEqual(
		ast.rows.map((r: { id: string; custom: boolean }) => [r.id, r.custom]),
		after.scores.filter((r) => r.kind === "multiple").map((r) => [r.id, r.exact]),
	);
	assert.equal(ast.ast, ast.rows.filter((r: { ast: boolean }) => r.ast).length);
	const pairs = after.scores.map((s, i) => {
		const q = before.scores[i];
		assert.equal(q.id, s.id);
		return {
			id: s.id,
			qwen: q.kind === "multiple" ? q.exact : q.strict,
			glm: s.kind === "multiple" ? s.exact : s.strict,
		};
	});
	return {
		sent: after.attempts,
		completed: after.completed,
		multiple: after.multiple,
		irrelevance: after.irrelevance,
		archivedAst: ast.ast,
		changes: pairs.filter((p) => p.qwen !== p.glm),
	};
}

type Comparisons = Awaited<ReturnType<typeof replayDiagnostic>>["comparisons"];

function compareSchemas(qwen: Comparisons, current: Comparisons) {
	assert.deepEqual(
		qwen.map((r) => r.id),
		current.map((r) => r.id),
	);
	const complete = (r: Comparisons[number]) =>
		r.original.status === "completed" && r.diagnostic.status === "completed";
	const ids = current.filter((r, i) => complete(r) && complete(qwen[i])).map((r) => r.id);
	const cells = (["original", "diagnostic"] as const).flatMap((schema) =>
		[
			{ model: "Qwen/Qwen3-8B", rows: qwen },
			{ model: glm, rows: current },
		].map(({ model, rows }) => {
			const matches = rows.filter((r) => ids.includes(r.id)).map((r) => r[schema]);
			return {
				schema,
				model,
				inputs: matches.length,
				claims: matches.reduce((n, r) => n + r.claims, 0),
				singleCharacter: matches.reduce((n, r) => n + r.singleCharacter, 0),
				B: matches.reduce((n, r) => n + (r.B ?? 0), 0),
				C: matches.reduce((n, r) => n + (r.C ?? 0), 0),
			};
		}),
	);
	return { ids, cells };
}

export async function compareGlm() {
	const files = verifyEvidence(trial);
	const old = await scoreCampaign();
	const billing = await reconcileContinuation(trial);
	// The primary archive captures the first budget stop. Recheck it before accepting merged observations.
	await replayExtraction(join(trial, "extraction"));
	replayBfcl(join(trial, "bfcl"));
	const agent = compareTasks();
	const bfcl = compareBfcl();
	assert.equal(bfcl.sent, billing.batches[2].requests);
	for (const arm of agent.arms) {
		const ledger = billing.base.agentArms[arm.arm];
		assert.equal(arm.glm.sent, ledger.requests);
		assert.equal(arm.glm.usage.tokens?.total, ledger.knownTokens + (ledger.partialTokens ?? 0));
	}
	const path = "extraction/expected-runs.json";
	assert.deepEqual(json(base, path), json(final, path));
	const main = await replayExtraction(join(final, "extraction"));
	const diagnostic = await replayDiagnostic(final, glm);
	const original = await replayExtraction(join(base, "extraction"));
	assert.deepEqual(
		main.results.map((r) => r.A),
		original.results.map((r) => r.A),
	);
	assert.deepEqual(main.downstream[0].overall, old.paths.V2);
	assert.deepEqual(main.sealed, old.extraction.holdout);
	const matched = compareSchemas(old.extraction.diagnostic.comparisons, diagnostic.comparisons);
	const inputs = main.results.map((r) => ({
		id: r.id,
		status: r.status,
		targets: r.review.targets.length,
		claims: r.observation.B?.length ?? null,
		singleCharacter: r.observation.B?.filter((c) => c.evidenceSnippet.length === 1).length ?? null,
		B: r.B?.tp ?? null,
		C: r.C?.tp ?? null,
		effects: r.effects,
	}));
	const common = inputs
		.filter((r, i) => r.status === "completed" && original.results[i].status === "completed")
		.map((r) => r.id);
	const quotes = [original, main].map((study) => {
		const claims = study.results.filter((r) => common.includes(r.id)).flatMap((r) => r.observation.B ?? []);
		return { claims: claims.length, singleCharacter: claims.filter((c) => c.evidenceSnippet.length === 1).length };
	});
	return {
		files,
		billing,
		agent,
		bfcl,
		extraction: {
			inputs,
			common: { ids: common, qwen: quotes[0], glm: quotes[1] },
			groups: main.groups,
			downstream: main.downstream.map((r) => ({ arm: r.arm, score: r.overall })),
			holdout: main.sealed,
			diagnostic: { groups: diagnostic.groups, comparisons: diagnostic.comparisons, matched },
		},
		qwen: { bfcl: old.bfcl, groups: old.extraction.groups, diagnostic: old.extraction.diagnostic.groups },
	};
}

if (import.meta.main) {
	assert(
		process.argv.length === 2 || (process.argv.length === 3 && process.argv[2] === "--json"),
		"Usage: compare-glm.ts [--json]",
	);
	const result = await compareGlm();
	if (process.argv[2] === "--json") console.log(JSON.stringify(result, null, 2));
	else {
		const { files, billing, agent, bfcl, extraction, qwen } = result;
		console.log("Verified GLM archive files", files, "offline");
		console.log(
			"GLM requests",
			billing.requests,
			"complete usage",
			billing.knownRequests,
			"known tokens",
			billing.knownTokens,
		);
		console.log(
			"Owner-reported CNY for first 53",
			billing.userReportedMicroCny / 1e6,
			"additional estimate",
			billing.continuation.estimatedMicroCny / 1e6,
			"remaining holds",
			billing.continuation.heldMicroCny / 1e6,
		);
		console.table(
			agent.arms.map(({ arm, qwen, glm, wins, ties, losses }) => ({
				arm,
				tasks: glm.tasks,
				qwen: qwen.strict,
				glm: glm.strict,
				wins,
				ties,
				losses,
			})),
		);
		console.log("BFCL subset, custom scoring", qwen.bfcl.multiple, qwen.bfcl.irrelevance, "->", bfcl);
		console.log("Original schema, both parsed", extraction.common);
		for (const group of extraction.groups) {
			console.log(group.name);
			console.table(group.arms);
		}
		console.log("Schema comparison, all four responses parsed", extraction.diagnostic.matched.ids);
		console.table(extraction.diagnostic.matched.cells);
	}
}
