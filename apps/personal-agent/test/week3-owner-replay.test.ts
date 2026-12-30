import assert from "node:assert/strict";
import { test } from "node:test";
import { audit, ballotText } from "../scripts/npm-p0/week3-owner/audit.ts";
import { folder } from "../scripts/npm-p0/week3-owner/cards.ts";
import { replay } from "../scripts/npm-p0/week3-owner/replay.ts";
import { safeRead } from "../src/tools/project.ts";

test("reject a changed decision even if the substitution would be valid on a new ballot", async () => {
	const raw = safeRead(folder, "ballot.md");
	assert.equal(ballotText(raw).trimEnd().split("\n").length, 9);
	assert.throws(() => ballotText(raw.replace("支持", "冲突")), /ballot_changed/);
	await assert.rejects(audit("verify", "0".repeat(64)), /wrong_owner_seal/);
});

test("replay the signed eight without attributing the other sixteen or any independent evidence to the owner", async () => {
	const { metrics, references } = await replay();
	assert.equal(metrics.scope, "development_only");
	assert.equal(metrics.state, "signed");
	assert.equal(metrics.priorResponses, 24);
	assert.equal(metrics.signed, 8);
	assert.equal(metrics.unsigned, 0);
	assert.equal(metrics.independentDenominator, 0);
	assert.equal(metrics.independentAccuracy, null);
	assert.equal(metrics.additionalRequests, 0);
	assert.equal(metrics.additionalMicroCny, 0);
	assert.deepEqual(metrics.owner.assessments, { supported: 8, conflict: 0, review: 0 });
	assert.equal(new Set(references.map((r) => r.id)).size, 24);
	const ownerTickets = new Set<string>();
	for (const row of references) {
		if (row.source.kind === "developer") {
			assert.equal(row.assessment, row.priorAssessment);
			assert.notEqual(row.assessment, "review");
			continue;
		}
		assert.equal(row.priorAssessment, "review");
		assert.equal(row.assessment, "supported");
		assert(row.accepted);
		assert.equal(row.verdicts.revised, "review");
		assert.equal(row.verdicts.candidate, row.source.ticket === "665D37" ? "conflict" : "review");
		assert.equal(row.verdicts.previous, row.source.ticket === "EFCE61" ? "review" : "consistent");
		ownerTickets.add(row.source.ticket);
	}
	assert.equal(ownerTickets.size, 8);
	const { versions } = metrics.owner;
	const mixed = metrics.mixedDevelopment;
	for (const [name, ownerBlocks, totalBlocks, misses, shown] of [
		["frozen", 0, 4, 2, 18],
		["previous", 1, 1, 0, 21],
		["candidate", 8, 8, 0, 14],
		["revised", 8, 8, 0, 14],
	] as const) {
		const owner = versions[name],
			other = metrics.developerOnly[name],
			all = mixed[name];
		assert.equal(owner.text.falseBlocks.numerator, ownerBlocks);
		assert.equal(owner.text.missedConflicts.value, null);
		assert.equal(other.text.total, 16);
		assert.equal(other.text.supported.total, 14);
		assert.equal(all.text.total, 24);
		assert.equal(all.text.falseBlocks.numerator, totalBlocks);
		assert.equal(all.text.falseBlocks.denominator, 22);
		assert.equal(all.text.missedConflicts.numerator, misses);
		assert.equal(all.text.missedConflicts.denominator, 2);
		assert.equal(all.alreadyRejected, 2);
		assert.equal(all.eligible.total, 22);
		assert.equal(all.eligible.missedConflicts.value, null);
		assert.equal(all.combined.shown, shown);
		assert.equal(all.combined.shown, owner.combined.shown + other.combined.shown);
	}
});
