// Replay all earlier campaigns and development controls separately from the new blind batch.
import assert from "node:assert/strict";
import { hash } from "../projects.ts";
import { encode } from "./dispatch.ts";
import { regression } from "./regression.ts";
import { frozen } from "./source.ts";

export async function history() {
	const plan = frozen();
	const data = await regression();
	assert.equal(hash(encode(data)), plan.regression, "regression_drift");
	return data.summary;
}

if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), []);
	const result = await history();
	for (const [group, rows] of Object.entries({
		initial: result.initial,
		entries: result.entries,
		context: result.context,
		owner: result.owner,
		known: result.known,
		originals: result.originals,
		controls: result.controls,
		fields: result.fields,
		editsLatest: result.editsLatest,
	})) {
		console.table(
			rows.map(({ version, text, eligible }) => ({
				group,
				version,
				blocked: text.falseBlocks.numerator,
				supported: text.falseBlocks.denominator,
				textMisses: text.conflict.shown,
				eligibleMisses: eligible.conflict.shown,
				eligibleConflicts: eligible.conflict.total,
				eligibleMissRate: eligible.missedConflicts.value,
			})),
		);
	}
	for (const pairs of [result.historical, result.targeted, result.locations]) console.table(pairs);
}
