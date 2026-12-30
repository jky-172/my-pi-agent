// Verify the issued worksheet first, then bind the owner's table and explicit signature to the signed results.
import assert from "node:assert/strict";
import { safeRead } from "../../../src/tools/project.ts";
import { hash } from "../projects.ts";
import { owner, verified } from "./audit.ts";
import { root } from "./regression.ts";

const seal = "da823936c7900181d256f15425d13de9a197e90ea63d6be788a3a096e3bff6d7";

export async function issued() {
	const { summary } = await verified(seal);
	return {
		seal,
		sheet: summary.sheet,
		attempts: summary.ledger.attempts,
		estimatedMicroCny: summary.ledger.estimatedMicroCny,
		heldMicroCny: summary.ledger.heldMicroCny,
		failures: summary.failures.length,
		originals: summary.originals,
		controls: summary.controls,
		pendingAtIssue: summary.cards.length,
		independent: 0,
	};
}

const notesHash = "d8eecd45ba35ba590a65c249ab281059cfb529daf01c8ba2d35f1870be574dbd";
const ballotHash = "7428dd78dfeb5d4e3c2c2ee5ae170651e3118db8420ff0d6b96be07938e588f9";
const signedSeal = "0011b6e0924ce0b77c82e031267cce156f4d1c19e8d8c41833e2d63ca0c08190";

export async function replay() {
	const { files, checksum, result } = await owner(seal, ballotHash);
	assert.equal(hash(checksum), signedSeal, "recomputed_seal");
	assert.equal(hash(safeRead(root, "checksums.json")), signedSeal, "signed_seal");
	for (const [name, body] of Object.entries(files)) assert.equal(hash(safeRead(root, name)), hash(body), name);
	// The owner supplied reasons in a table, then explicitly confirmed this sheet in a second message.
	const notes = safeRead(root, "review-notes.md");
	assert.equal(hash(notes), notesHash, "owner_notes_changed");
	const votes = safeRead(root, "ballot.md").trimEnd().split(/\r?\n/).slice(1);
	const rows = notes.trimEnd().split(/\r?\n/).slice(2);
	assert.equal(rows.length, votes.length);
	for (const [i, line] of rows.entries()) {
		const fields = /^\|\s*(\d+)（([A-F0-9]{6})）\s*\|\s*(支持|冲突|证据不足)\s*\|\s*(.+?)\s*\|$/.exec(line);
		assert(fields && Number(fields[1]) === i + 1 && fields[4].trim(), "owner_table");
		assert.equal(votes[i], `${fields[2]} ${fields[3]}`, "owner_vote_mismatch");
	}
	return result;
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	if (args.length) {
		assert.deepEqual(args, ["pending"]);
		console.log(await issued());
	} else {
		const { independent, pending, groups, controlDisagreements } = await replay();
		console.log({
			signedSeal,
			independent,
			pending,
			controlDisagreements,
			changed: groups.originals.changedFromScoped,
		});
		console.table(
			Object.entries(groups).flatMap(([group, g]) =>
				g.results.map(({ version, text, alreadyRejected, eligible, combined }) => ({
					group,
					version,
					answers: g.answers,
					structuralRejects: alreadyRejected,
					blocked: eligible.falseBlocks.numerator,
					supported: eligible.supported.total,
					textMisses: text.conflict.shown,
					allConflicts: text.conflict.total,
					eligibleMisses: eligible.conflict.shown,
					eligibleConflicts: g.eligibleConflicts,
					missRate: eligible.missedConflicts.value,
					shown: combined.shown,
				})),
			),
		);
	}
}
