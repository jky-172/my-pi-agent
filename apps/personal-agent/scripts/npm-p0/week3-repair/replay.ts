// Read-only entry for the repaired protocol, the original third-week archives and all matched reranks.
import assert from "node:assert/strict";
import { audit } from "./audit.ts";

export const repairDigest = "0fe89cc8837e02480cc554ae205a57044177a54b88820df0cbecf3d45636046e";

export function replay() {
	return audit("verify", repairDigest);
}

if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), []);
	const { digest, bill, pairs, comparison, groups } = await replay();
	console.log("w3-repair-1", digest, pairs.coverage.primary);
	console.table(
		comparison.map((r, i) => ({
			id: r.caseId,
			first: r.first.status,
			control: r.control.status,
			queries: r.queries.length,
			C: r.final.reason,
			D: r.direct.decision,
			E: r.explain.reason,
			requests: bill.rows[i].requests,
			microCny: bill.rows[i].estimatedMicroCny,
		})),
	);
	console.table(
		groups.map(({ group, completed, failed, unsupported, notRun, impact }) => ({
			group,
			completed,
			failed,
			unsupported,
			notRun,
			independent: impact.coverage.denominator,
		})),
	);
	console.table(
		pairs.pairs.map(({ pair, planned, common, paired }) => ({
			pair,
			planned: planned.cases,
			common: common.cases,
			completed: paired.cases,
			eligible: common.eligible,
			wins: common.wins,
			ties: common.ties,
			losses: common.losses,
			net: common.net,
		})),
	);
	console.table(
		pairs.tools.rows.map(({ caseId, lookups, state, first, control, final }) => ({
			caseId,
			lookups,
			state,
			first,
			control,
			final,
		})),
	);
	console.table([...bill.stages, { slot: "all", ...bill.all }]);
}
