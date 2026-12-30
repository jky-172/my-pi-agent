// Reconstruct the sealed anonymous packets first, then verify the separately committed assistant assessments.
import assert from "node:assert/strict";
import { safeRead } from "../../../src/tools/project.ts";
import { hash } from "../projects.ts";
import { reviewed, verified } from "./audit.ts";
import { root } from "./regression.ts";

const seal = "638a9a849ae2d1464fedd2b414952d84c75460efc2176579891e5803f2105e08";
const review = "ef1c7137389c793334af1cbdeade81b134ee0d163bd6a72290b0d3b865cdae2e";
const checksumPin = "7e48c97f11aa2e17a07317969caa05416ed2c16c7edd4d57bd6abd0d2dedd1ac";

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
