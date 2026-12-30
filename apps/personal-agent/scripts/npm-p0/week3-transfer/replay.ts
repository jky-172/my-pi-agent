// Reconstruct sealed predictions before opening the owner's ballot. Keep the issue-time view available.
import assert from "node:assert/strict";
import { safeRead } from "../../../src/tools/project.ts";
import { hash } from "../projects.ts";
import { checkBlind, owner } from "./audit.ts";
import { exclusions } from "./exposure.ts";
import { root } from "./source.ts";

const seal = "63bc4870758a45d6dd5df7d2327ed79f0be3d757fcc7ae76f489f1cfe0c53d5a";
const exclude = "3dcb667313ee3f6c0aabb946b90a2984638ff5af4dd5725409dbbb61b8d390d1";

const ballot = "9f04b63985711dc3e18f12811b8d61fa4e17e8c9983cfd885977b7d108e24842";
const signedSeal = "56c9a8f12d2d9419c8e303322e101c997218e6e73811f3e85564dd13a1fd6921";

function verifyExclusions() {
	assert.equal(hash(exclusions()), exclude);
	assert.equal(hash(safeRead(root, "exclude.json")), exclude);
}

async function issued() {
	verifyExclusions();
	const { summary } = await checkBlind(seal);
	return {
		seal,
		sheet: summary.sheet,
		attempts: summary.ledger.attempts,
		estimatedMicroCny: summary.ledger.estimatedMicroCny,
		heldMicroCny: summary.ledger.heldMicroCny,
		failures: summary.failures.length,
		pendingAtIssue: summary.cards.length,
		independent: 0,
	};
}

export async function replay() {
	verifyExclusions();
	const { files, checksum, result } = await owner(seal, ballot);
	assert.equal(hash(checksum), signedSeal, "recomputed_seal");
	assert.equal(hash(safeRead(root, "checksums.json")), signedSeal, "signed_seal");
	for (const [name, body] of Object.entries(files)) assert.equal(hash(safeRead(root, name)), hash(body), name);
	return result;
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	if (args.length) {
		assert.deepEqual(args, ["pending"]);
		console.log(await issued());
	} else {
		const { metrics, independent, pending, synthetic } = await replay();
		console.log({ signedSeal, independent, pending, changed: metrics.all.changed });
		console.table(
			Object.entries(metrics).flatMap(([group, g]) =>
				g.results.map(({ version, alreadyRejected, eligible, combined }) => ({
					group,
					version,
					projects: g.projects,
					structuralRejects: alreadyRejected,
					supported: eligible.supported.total,
					falseBlocks: eligible.falseBlocks.numerator,
					conflicts: g.eligibleConflicts,
					missRate: eligible.missedConflicts.value,
					shown: combined.shown,
				})),
			),
		);
		console.table(
			synthetic.map(({ version, pairs, strictPairs, distinctClaims }) => ({
				version,
				pairs,
				strictPairs,
				distinctClaims,
			})),
		);
	}
}
