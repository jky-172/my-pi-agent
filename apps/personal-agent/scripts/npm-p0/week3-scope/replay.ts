// Read-only comparison against the first post-hoc baseline, with signed and synthetic data kept apart.
import assert from "node:assert/strict";
import { audit } from "./audit.ts";

export function replay() {
	return audit("verify", "e1d65807159812d803224804f458cb16f0fac33a9f05ffec04620eac0d5e8d8f");
}

if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), []);
	const { checksum, metrics, rows } = await replay();
	console.log(metrics.kind, checksum, metrics.scope, {
		independent: metrics.independent,
		requests: metrics.additionalRequests,
		microCny: metrics.additionalMicroCny,
	});
	console.table(
		rows.flatMap(({ source, caseId, stage, model, accepted, result }) =>
			source.kind === "owner"
				? [
						{
							ticket: source.ticket,
							caseId,
							stage,
							model,
							accepted,
							baseline: result.baseline,
							strict: result.strict,
							scoped: result.status,
							reason: result.notices[0]?.code,
						},
					]
				: [],
		),
	);
	console.table(
		Object.entries(metrics.groups).flatMap(([group, results]) =>
			results.map(({ version, text, eligible, combined, alreadyRejected }) => ({
				group,
				version,
				total: text.total,
				blocked: text.falseBlocks.numerator,
				supported: text.supported.total,
				missed: text.missedConflicts.numerator,
				conflicts: text.conflict.total,
				structural: alreadyRejected,
				eligibleMissRate: eligible.missedConflicts.value,
				shown: combined.shown,
			})),
		),
	);
	console.table(metrics.historical);
	console.table(metrics.targeted);
}
