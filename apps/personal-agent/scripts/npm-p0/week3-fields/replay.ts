// Verify the issued worksheet first, then bind the owner's table and explicit signature to the signed results.
import assert from "node:assert/strict";
import { safeRead } from "../../../src/tools/project.ts";
import { hash } from "../projects.ts";
import { owner, verified } from "./audit.ts";
import { root } from "./regression.ts";

const seal = "197e239a3065ef8ad397b88b1a24fbd29f1eb314309e320a1c37a08599967867";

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

const notesHash = "3761b81ccba9318a3b89fe313d167aba5c4f7bf458135f7cb93efb8e01b3e438";
const ballotHash = "1823ff49de2b95d324ddd2a2c6dfec9ce3d89f72d65ed54a4b4fdb641c27b746";
const signedSeal = "a995745958d1e1462ba42afc508aa3fb41cb52185a5a9fccd63bfaaf8ba904f4";

export async function replay() {
	const { files, checksum, result } = await owner(seal, ballotHash);
	assert.equal(hash(checksum), signedSeal, "recomputed_seal");
	assert.equal(hash(safeRead(root, "checksums.json")), signedSeal, "signed_seal");
	for (const [name, body] of Object.entries(files)) assert.equal(hash(safeRead(root, name)), hash(body), name);
	// The owner supplied reasons in a table, then explicitly confirmed this sheet in a second message.
	const notes = safeRead(root, "review-notes.tsv");
	assert.equal(hash(notes), notesHash, "owner_notes_changed");
	const votes = safeRead(root, "ballot.md").trimEnd().split(/\r?\n/).slice(1);
	const rows = notes.trimEnd().split(/\r?\n/).slice(1);
	assert.equal(rows.length, votes.length);
	for (const [i, line] of rows.entries()) {
		const fields = /^(\d+)（([A-F0-9]{6})）\t(支持|冲突|证据不足)\t(.+)$/.exec(line);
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
			changed: groups.originals.changedFromClaims,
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
