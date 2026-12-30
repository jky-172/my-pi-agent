// Offline scoring only. Reopen both arms before the private label file, even on recovery.
import assert from "node:assert/strict";
import { createPublicKey, verify as verifySignature } from "node:crypto";
import { join } from "node:path";
import { type Evidence, gate, hash, type Totals, type VerifiedArchive } from "../../../src/evolution/validation.ts";
import { encode, filePin, read, verify } from "../archive.ts";
import type { Expected } from "../fixtures.ts";
import { judge } from "../judge.ts";
import { pair } from "./pair.ts";

export type Roots = { public: string; predictions: string; private: string };

export function implementation() {
	return Object.fromEntries(
		[
			"material.ts",
			"main.ts",
			"pair.ts",
			"custodian.ts",
			"../trial.ts",
			"../worker.ts",
			"../judge.ts",
			"../archive.ts",
			"../policy.ts",
			"../../npm-p0/week3/score.ts",
			"../../npm-p0/week3-closeout/seal.ts",
			"../../evaluation/claims.ts",
			"../../npm-p0/week4/pilot-static.ts",
			"../../../src/evolution/policy.ts",
			"../../../src/evolution/validation.ts",
			"../../../src/analysis/call-index.ts",
			"../../../src/analysis/package-api.ts",
		].map((path) => [path, filePin(import.meta.dirname, path)]),
	);
}

export function recompute(dir: string, roots: Roots) {
	const predictions = join(dir, "predictions");
	verify(predictions, roots.predictions);
	const { plan, baseline, candidate, usage } = pair(dir, roots.public);
	assert.deepEqual(plan.implementation, implementation(), "implementation_drift");
	const { inputs, version } = plan;
	assert.match(version, /^[a-f0-9]{64}$/);
	assert.equal(plan.labels, roots.private, "label_root_drift");
	const privateDir = join(dir, "private");
	verify(privateDir, roots.private);
	const labels = read<Record<string, Expected>>(privateDir, "labels.json");
	assert.deepEqual(Object.keys(labels).sort(), inputs.map((i) => i.client.snapshot).sort(), "label_roster_drift");
	const score = judge("callTop3", inputs, labels, baseline, candidate);
	assert(score.outcome !== "incomplete");
	const positives = score.metrics.base.callTop3.denominator;
	const { modelRequests, externalRuns, microCny, inputTokens, outputTokens } = usage;
	const tokens = inputTokens + outputTokens;
	assert(
		modelRequests === 0 &&
			externalRuns === 0 &&
			microCny === 0 &&
			inputTokens === 0 &&
			outputTokens === 0 &&
			tokens === 0,
		"unknown_cost",
	);
	assert.equal(positives, plan.positives, "positive_drift");
	assert.equal(inputs.length - positives, plan.controls, "control_drift");
	const totals: Totals = {
		archive: hash(encode([roots.public, roots.predictions, roots.private])),
		optimizer: "M0",
		parent: "P0",
		primary: "callTop3",
		repetitions: 1,
		complete: true,
		settled: true,
		modelRequests,
		externalRuns,
		microCny,
		tokens,
		wallMs: Math.ceil(usage.wallMs),
		permissionViolations: 0,
		wrongConfirmations: 0,
		positives,
		beforeHits: score.metrics.base.callTop3.numerator,
		afterHits: score.metrics.next.callTop3.numerator,
		lostTop3: score.degraded,
		newErrors: score.rows.reduce((n, row) => n + row.addedErrors.length, 0),
		lostHits: score.rows.reduce((n, row) => n + row.lostHits.length, 0),
		newFalseWarnings: score.rows.filter((row) => row.falseRisk).length,
		lostWarnings: score.rows.filter((row) => row.lostRisk).length,
		rows: score.rows.map(({ caseId }, i) => ({
			id: caseId,
			baseline: hash(encode(baseline.rows[i])),
			candidate: hash(encode(candidate.rows[i])),
		})),
	};
	const archive: VerifiedArchive = { kind: "synthetic-drill", version, plan: roots.public, totals };
	return { archive, usage, score, keys: plan.keys };
}

export function drillMessage(role: "owner" | "reviewer", body: string) {
	return Buffer.from(`personal-rsi/synthetic-drill/v1/${role}/${hash(body)}\n`);
}

// Only the test custodian has the temporary keys. Its receipts cannot satisfy independent validation.
export function custodian(dir: string, roots: Roots) {
	return {
		verifiedArchive(version: string) {
			const { archive, score, keys, usage } = recompute(dir, roots);
			assert.equal(archive.version, version, "version_drift");
			const { body, owner, reviewer } = read<Evidence>(dir, "receipt.json");
			const left = createPublicKey(keys.owner),
				right = createPublicKey(keys.reviewer);
			assert(!left.equals(right) && left.asymmetricKeyType === "ed25519" && right.asymmetricKeyType === "ed25519");
			assert(
				verifySignature(null, drillMessage("owner", body), left, Buffer.from(owner, "base64")),
				"owner_signature",
			);
			assert(
				verifySignature(null, drillMessage("reviewer", body), right, Buffer.from(reviewer, "base64")),
				"reviewer_signature",
			);
			assert.deepEqual(JSON.parse(body), archive, "signed_totals_drift");
			assert.deepEqual(read(dir, "score.json"), { score, usage }, "row_drift");
			assert.equal(gate(archive.totals), "validated", "drill_gate_blocked");
			assert.equal(score.outcome, "accepted");
			return archive;
		},
	};
}
