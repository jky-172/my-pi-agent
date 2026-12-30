// Recompute the paired Flash experiment and reconcile every attempt with one transport receipt.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { flashModel } from "../../src/agent/model.ts";
import { replayFlashAgent } from "./flash-agent.ts";
import { replayFlashBudget } from "./flash-budget.ts";
import { verifyTimings } from "./flash-deadline.ts";
import { replayFlashDiagnostic } from "./flash-diagnostic.ts";
import { replayFlashExtraction, replayPreviousHost } from "./flash-extraction.ts";
import { replayFlashHost } from "./flash-host.ts";
import { reconcileContinuation } from "./glm-ledger.ts";
import { verifyEvidence } from "./score.ts";

const archive = join(import.meta.dirname, "../../experiments/glm-53-flash");
const previous = join(import.meta.dirname, "../../experiments/glm-53");
const policies = ["baseline", "optimized"] as const;
type Batch = ReturnType<typeof replayFlashBudget>["batches"][number];

function reconcile(root: string, batch: Batch) {
	const rows = readFileSync(join(root, batch.batch, "attempts.jsonl"), "utf8")
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
	assert.equal(batch.requests, rows.length, "Missing application observation or transport receipt");
	for (const [i, r] of batch.receipts.entries()) {
		const row = rows[i];
		const agent = batch.batch === "agent";
		assert.equal(r.id, `${row.variant}-${agent ? row.runId : row.id}`, "Receipt out of order");
		assert.equal(r.attempt, agent ? row.number : 1);
		if (agent) assert.equal(row.delivery, "sent");
		else assert.equal(r.bodySha256, row.bodySha256, "Wire body mismatch");
		assert.equal(row.httpStatus ?? null, r.status);
		assert.equal(r.kind === "timeout", agent ? row.status === "timeout" : row.reason === "timeout");
		if (r.kind === "settled") assert.deepEqual(row.usage, r.usage, "Usage mismatch");
		else assert(agent ? row.status !== "stop" : row.status === "failed");
	}
	return policies
		.filter((variant) => batch.batch !== "diagnostic" || variant === "optimized")
		.map((variant) => {
			const receipts = batch.receipts.filter((r) => r.id.startsWith(`${variant}-`));
			const full = receipts.flatMap((r) => (r.kind === "settled" ? [r.usage] : []));
			const partial = batch.receipts.flatMap((r, i) =>
				r.kind !== "settled" && rows[i].variant === variant ? [rows[i].usage?.total ?? 0] : [],
			);
			return {
				batch: batch.batch,
				variant,
				requests: receipts.length,
				known: full.length,
				timeouts: receipts.filter((r) => r.kind === "timeout").length,
				tokens: full.reduce((n, u) => n + u.total, 0),
				reasoning: full.reduce((n, u) => n + (u.reasoning ?? 0), 0),
				over1024: full.filter((u) => (u.reasoning ?? 0) > 1024).length,
				partialTokens: partial.reduce((a, b) => a + b, 0),
				estimatedMicroCny: receipts.reduce((n, r) => n + (r.kind === "settled" ? r.microCny : 0), 0),
				heldMicroCny: receipts.reduce((n, r) => n + (r.kind === "settled" ? 0 : r.microCny), 0),
			};
		});
}

function median(times: (number | null)[]) {
	const sorted = times.flatMap((t) => (t === null ? [] : [t])).sort((a, b) => a - b);
	assert(sorted.length > 0 && sorted.length === times.length);
	const i = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2;
}

function compareTasks(agent: ReturnType<typeof replayFlashAgent>) {
	return (["M0", "M1"] as const).map((arm) => {
		const pairs = agent.pairs.filter((r) => r.id.endsWith(arm));
		const wins = pairs.filter((p) => !p.baseline.strict && p.optimized.strict).length;
		const losses = pairs.filter((p) => p.baseline.strict && !p.optimized.strict).length;
		const results = policies.map((variant) => {
			const group = agent[variant].groups[arm];
			const {
				tasks,
				strict,
				completed,
				multiStepComplete,
				valid,
				invalid,
				proposed,
				correctTool,
				preferredArguments,
				unauthorized,
				sent,
				durationMs,
			} = group;
			return {
				arm,
				variant,
				tasks,
				strict,
				completed,
				multiStepComplete,
				valid,
				invalid,
				proposed,
				correctTool,
				preferredArguments,
				unauthorized,
				sent,
				durationMs,
				medianMs: median(pairs.map((p) => p[variant].durationMs)),
				timeouts: pairs.reduce((n, p) => n + p[variant].timeouts, 0),
			};
		});
		return { arm, wins, ties: pairs.length - wins - losses, losses, results };
	});
}

/** Read-only. An archive with changed inputs, scores, reservation order or missing attempts fails verification. */
export async function compareFlash(root = archive) {
	const files = verifyEvidence(root);
	verifyEvidence(previous);
	const prior = await reconcileContinuation(previous);
	const { batches, ...billing } = replayFlashBudget(root);
	assert.equal(billing.initialMicroCny, prior.budgetUsedMicroCny);
	assert.deepEqual(
		batches.map((b) => b.batch),
		["agent", "extraction", "diagnostic"],
	);
	const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
	assert.equal(manifest.model, flashModel);
	assert.equal(manifest.previousMicroCny, billing.initialMicroCny);
	const usage = batches.flatMap((batch) => reconcile(root, batch));
	const timers = verifyTimings(JSON.parse(readFileSync(join(root, "deadlines.json"), "utf8")));
	const agent = replayFlashAgent(join(root, "agent"));
	const extraction = await replayFlashExtraction(join(root, "extraction"));
	const regression = await replayPreviousHost();
	const diagnostic = await replayFlashDiagnostic(join(root, "diagnostic"));
	const host = await replayFlashHost(root);
	assert.deepEqual(host, JSON.parse(readFileSync(join(root, "posthoc-host.json"), "utf8")), "Post-hoc verifier drift");
	const summary = policies.flatMap((variant) => {
		const { legacy, revised } = extraction[variant];
		const rows = legacy.rows;
		const group = agent[variant].groups;
		const [tasks, claims] = usage.filter((u) => u.variant === variant);
		assert.equal(group.M0.sent + group.M1.sent, tasks.requests);
		assert.equal(rows.length, claims.requests);
		assert.equal(legacy.hits, revised.hits);
		return [legacy, revised].map((result) => ({
			variant,
			version: result.version,
			inputs: rows.length,
			parsed: rows.filter((r) => r.status === "completed").length,
			timeouts: rows.filter((r) => r.reason === "timeout").length,
			medianMs: median(rows.map((r) => r.durationMs)),
			rawTP: result.hits,
			lost: result.lost,
			falseRejectionRate: result.falseRejectionRate,
			checkedTP: result.rows.reduce((n, r) => n + (r.checked?.tp ?? 0), 0),
			checkedFP: result.rows.reduce((n, r) => n + (r.checked?.fp ?? 0), 0),
		}));
	});
	return {
		files,
		model: flashModel,
		timers,
		billing,
		usage,
		agent: { arms: compareTasks(agent), pairs: agent.pairs },
		extraction: { summary, ...extraction },
		diagnostic,
		host,
		regression,
	};
}

if (import.meta.main) {
	assert(
		process.argv.length === 2 || (process.argv.length === 3 && process.argv[2] === "--json"),
		"Usage: compare-flash.ts [--json]",
	);
	const result = await compareFlash();
	if (process.argv[2] === "--json") console.log(JSON.stringify(result, null, 2));
	else {
		console.log("Offline replay", result.model, result.files, "evidence files");
		console.table(result.agent.arms.flatMap((a) => a.results));
		console.table(result.extraction.summary);
		console.table(
			[result.diagnostic.original, result.diagnostic.diagnostic].map(
				({ planned, parsed, claims, singleCharacter, legacy, revised }, i) => ({
					schema: i === 0 ? "original" : "diagnostic",
					planned,
					parsed,
					claims,
					singleCharacter,
					rawTP: legacy.hits,
					beforeLost: legacy.lost,
					afterLost: revised.lost,
				}),
			),
		);
		console.table(
			result.regression.map(({ batch, hits, beforeLost, afterLost }) => ({ batch, hits, beforeLost, afterLost })),
		);
		console.log("Post-hoc verifier comparison on the same nine diagnostic responses");
		console.table(
			result.host.diagnostic.map(({ version, hits, lost, checked }) => ({ version, hits, lost, ...checked })),
		);
		console.table(result.usage);
		console.log("Budget, micro-CNY (provider bill unknown)", result.billing);
	}
}
