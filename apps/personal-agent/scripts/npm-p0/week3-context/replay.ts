// Reconstruct the sealed anonymous packets first, then verify the separately committed assistant assessments.
import assert from "node:assert/strict";
import { safeRead } from "../../../src/tools/project.ts";
import { hash } from "../projects.ts";
import { reviewed, verified } from "./audit.ts";
import { root } from "./regression.ts";

const seal = "cb1a99068fe3bb58b7aaa545bad412c2efd6e1f35aebe5b9250e1ac393b38c29";
const review = "f4ff89a0c715c4ebacebd7fe5455d174f4599bc419defee06f082514e6f8f524";
const checksumPin = "858ab07f098f28028d6a621e0a278d2c52c6fdf6fd0e055cd28f65f3f64d2498";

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
		const { results, ...summary } = await replay();
		console.log({ checksumPin, ...summary });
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
