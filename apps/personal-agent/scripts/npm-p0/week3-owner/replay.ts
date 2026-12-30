// Verify the owner ballot separately from the immutable pre-signature snapshot.
import assert from "node:assert/strict";
import { audit, replay as reconstruct } from "./audit.ts";

export function replay() {
	return audit("verify", "edeec43e2514f63e203a3e921286bf9c4116eb4107b5fcd174aa49d4a2df170e");
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	if (args.length) {
		assert.deepEqual(args, ["pending"]);
		const { status } = await reconstruct({ kind: "pending" });
		console.log(JSON.stringify(status, null, 2));
	} else {
		const { checksum, metrics, references } = await replay();
		console.log(metrics.kind, checksum, metrics.scope, {
			signed: metrics.signed,
			unsigned: metrics.unsigned,
			independent: metrics.independentDenominator,
			accuracy: metrics.independentAccuracy,
			requests: metrics.additionalRequests,
			microCny: metrics.additionalMicroCny,
		});
		console.table(
			references.flatMap(({ caseId, model, stage, source, assessment, accepted, verdicts }) =>
				source.kind === "owner"
					? [{ ticket: source.ticket, caseId, model, stage, assessment, accepted, ...verdicts }]
					: [],
			),
		);
		const groups = {
			owner: metrics.owner.versions,
			developerOnly: metrics.developerOnly,
			mixedDevelopment: metrics.mixedDevelopment,
		};
		console.table(
			Object.entries(groups).flatMap(([group, versions]) =>
				Object.entries(versions).map(([variant, { text, eligible, combined, alreadyRejected }]) => ({
					group,
					variant,
					total: text.total,
					blocked: text.falseBlocks.numerator,
					supported: text.falseBlocks.denominator,
					missed: text.missedConflicts.numerator,
					conflicts: text.missedConflicts.denominator,
					structural: alreadyRejected,
					eligibleMissRate: eligible.missedConflicts.value,
					shown: combined.shown,
				})),
			),
		);
	}
}
