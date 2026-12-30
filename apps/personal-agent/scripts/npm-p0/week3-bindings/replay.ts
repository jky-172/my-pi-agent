// Reconstruct the sealed anonymous packets first, then verify the separately committed assistant assessments.
import assert from "node:assert/strict";
import { safeRead } from "../../../src/tools/project.ts";
import { hash } from "../projects.ts";
import { reviewed, verified } from "./audit.ts";
import { root } from "./regression.ts";

const seal = "7ebeaece243216fa615616e31fd27f6d5366cd870372e3075ff39f798998fe0f";
const review = "c6cd9a41f6a84c933cf2a59d773604c5936c98ac8d613795c1b356b772f2b2c9";
const checksumPin = "5d7d99fc18a3eb038baa77afeb1967c083a4a011041b15f85dfe608d7c5de4ba";

export async function replay() {
	const { files, checksum, metrics } = await reviewed(seal, review);
	assert.equal(hash(checksum), checksumPin, "recomputed_results");
	assert.equal(hash(safeRead(root, "checksums.json")), checksumPin, "sealed_results");
	for (const [name, body] of Object.entries(files)) assert.equal(hash(safeRead(root, name)), hash(body), name);
	return metrics;
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	if (args.length) {
		assert.deepEqual(args, ["blind"]);
		const { summary } = await verified(seal);
		console.log({
			seal,
			sheet: summary.sheet,
			originals: summary.originals,
			failures: summary.failures,
			ledger: summary.ledger,
		});
	} else {
		const { results, strata, ...summary } = await replay();
		console.log({ checksumPin, ...summary });
		console.table(
			Object.entries(strata).map(([name, s]) => ({
				name,
				total: s[0].text.total,
				eligibleConflicts: s[0].eligible.conflict.total,
			})),
		);
		console.table(
			results.map(({ version, text, alreadyRejected, eligible, combined }) => ({
				version,
				structuralRejects: alreadyRejected,
				blocked: eligible.falseBlocks.numerator,
				supported: eligible.supported.total,
				textMisses: text.conflict.shown,
				allConflicts: text.conflict.total,
				eligibleMisses: eligible.conflict.shown,
				eligibleConflicts: eligible.conflict.total,
				missRate: eligible.missedConflicts.value,
				shown: combined.shown,
			})),
		);
	}
}
