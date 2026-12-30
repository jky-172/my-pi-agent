// Reconstruct the unchanged legacy experiments and keep the first challenge distinct from its retest.
import assert from "node:assert/strict";
import { audit } from "./audit.ts";

export function replay() {
	return audit("verify", "f87e256de0a10400aabcec6a1b1b125f03e69cb8c4419bfc9a529220e3630d34");
}

if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), []);
	const { checksum, initial, followUp, rows, report } = await replay();
	console.log("w3-consistency-1", checksum, report.kind, report.independent);
	console.table(
		rows.map(({ caseId, stage, model, assessment, accepted, verdicts, display }) => ({
			caseId,
			stage,
			model,
			assessment,
			accepted,
			...verdicts,
			shown: display.modelExplanation !== null,
		})),
	);
	console.table(
		report.scores.map(({ variant, text, eligible, combined, alreadyRejected }) => ({
			variant,
			reviewed: text.total,
			falseBlocks: text.falseBlocks.numerator,
			supported: text.supported.total,
			missed: text.missedConflicts.numerator,
			conflicts: text.conflict.total,
			pendingShown: text.review.shown,
			pending: text.review.total,
			alreadyRejected,
			eligible: eligible.total,
			eligibleConflicts: eligible.conflict.total,
			shown: combined.shown,
		})),
	);
	console.table(
		[initial, followUp].map(({ pairs, passed, supportedShown, directConflicts, leaked }, i) => ({
			synthetic: i ? "post_hoc_retest" : "first_attempt",
			pairs,
			passed,
			supportedShown,
			directConflicts,
			leaked,
		})),
	);
}
