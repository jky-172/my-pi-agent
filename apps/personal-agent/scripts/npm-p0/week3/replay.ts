// Read-only entry point. Pin the archive separately from the manifest and generated tables.
import assert from "node:assert/strict";
import { rebuild } from "./batch.ts";

export const rootDigest = "0138481d2b395a189d6f3022795e0b5de4f462be260e094c184dcea7e74c77f9";

if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), []);
	const out = rebuild("verify", rootDigest);
	console.log(out.digest, out.cells, "planned cells");
	console.table(
		out.summary.map(({ caseId, B, R, D, outcome }) => ({
			caseId,
			B: B.join(", "),
			R: R.join(", "),
			D: D.join(", "),
			outcome,
		})),
	);
	console.table(
		out.metrics.map(({ group, planned, completed, notRun, unsupported, impact, cost }) => ({
			group,
			planned,
			completed,
			notRun,
			unsupported,
			independent: impact.coverage.denominator,
			ms: cost.ms,
			microCny: cost.microCny,
		})),
	);
	console.table(
		out.pairs.map(({ pair, common, planned }) => ({
			pair,
			planned: planned.cases,
			common: common.cases,
			eligible: common.eligible,
			wins: common.wins,
			ties: common.ties,
			losses: common.losses,
			perNetHit: common.microCnyPerNetHit,
		})),
	);
	console.log(out.screen);
}
