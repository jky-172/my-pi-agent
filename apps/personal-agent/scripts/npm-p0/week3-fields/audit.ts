// Seal predictions before collecting the ballot. Challenge edits and natural answers never share a denominator.
import assert from "node:assert/strict";
import { safeRead } from "../../../src/tools/project.ts";
import { storeOnce } from "../ab-session.ts";
import { hash } from "../projects.ts";
import { digest } from "../week3/cases.ts";
import { parseBallot } from "../week3-owner/ballot.ts";
import { verifyRank } from "../week3-repair/ranking.ts";
import { p } from "../week3-transfer/cases.ts";
import { batch } from "./batch.ts";
import { inspect } from "./decision.ts";
import { encode } from "./dispatch.ts";
import { root, score } from "./regression.ts";

export async function blind() {
	const { rows, html, summary } = await batch();
	const predictions = rows.map(({ item, request: _, ...row }) => {
		const { reason } = verifyRank(item, p, row.choice);
		const result = inspect({ item, p, choice: row.choice });
		return { ...row, caseId: item.info.caseId, reason, accepted: !reason.startsWith("unsupported"), result };
	});
	const code = Object.fromEntries(
		["batch.ts", "audit.ts"].map((file) => [file, hash(safeRead(import.meta.dirname, file))]),
	);
	const sealed = encode({
		...summary,
		code,
		predictions: digest(predictions),
		pending: rows.length,
		independent: 0,
		status: "awaiting_owner",
		eligibleMissRate: null,
	});
	return { summary, html, predictions, sealed };
}

export async function verified(seal: string) {
	const b = await blind();
	assert.equal(hash(b.sealed), seal, "prediction_seal");
	assert.equal(hash(safeRead(root, "sealed.json")), seal);
	assert.equal(hash(safeRead(root, "review.html")), b.summary.html);
	return b;
}

export function joinVotes(b: Awaited<ReturnType<typeof blind>>, raw: string) {
	const { summary, predictions } = b;
	const votes = parseBallot(raw.replace(/\\(?=\r?\n)/g, ""), summary.sheet, summary.cards);
	assert.equal(votes.length, predictions.length);
	const rows = predictions.map((row, i) => {
		const { ticket, packet, assessment } = votes[i];
		assert(row.ticket === ticket && row.packet === packet, "misbound_vote");
		return { ...row, assessment };
	});
	const originals = rows.filter((r) => r.source === "model");
	const controls = rows.filter((r) => r.source === "control");
	assert.equal(originals.length, summary.originals);
	assert.equal(controls.length, summary.controls);
	function metrics(group: typeof rows) {
		const conflicts = group.filter((r) => r.accepted && r.assessment === "conflict");
		return {
			answers: group.length,
			projects: new Set(group.map((r) => r.caseId)).size,
			eligibleConflicts: conflicts.length,
			affectedProjects: new Set(conflicts.map((r) => r.caseId)).size,
			changedFromClaims: group.filter((r) => r.result.fields !== r.result.claims).map((r) => r.ticket),
			changedFromScoped: group.filter((r) => r.result.fields !== r.result.scoped).map((r) => r.ticket),
			changedFromPrevious: group.filter((r) => r.result.fields !== r.result.previous).map((r) => r.ticket),
			results: score(group),
		};
	}
	return {
		rows,
		groups: {
			originals: metrics(originals),
			original: metrics(originals.filter((r) => r.arm === "original")),
			detail: metrics(originals.filter((r) => r.arm === "detail")),
			controls: metrics(controls),
		},
		controlDisagreements: controls.filter((r) => r.assessment !== r.expected).map((r) => r.ticket),
	};
}

export async function owner(seal: string, ballot: string) {
	const b = await verified(seal);
	const raw = safeRead(root, "ballot.md");
	assert.equal(hash(raw), ballot, "ballot_changed");
	const { rows, groups, controlDisagreements } = joinVotes(b, raw);
	const result = { seal, ballot, independent: 0, pending: 0, groups, controlDisagreements };
	const files = { "decisions.json": encode(rows), "metrics.json": encode(result) };
	const checksum = encode(Object.fromEntries(Object.entries(files).map(([name, data]) => [name, hash(data)])));
	return { files, checksum, result };
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	if (args.length === 1 && args[0] === "blind") {
		const { html, sealed, summary } = await blind();
		assert(summary.originals > 0);
		storeOnce(root, "sealed.json", sealed);
		storeOnce(root, "review.html", html);
		console.log(
			hash(sealed),
			summary.sheet,
			summary.originals,
			summary.controls,
			summary.failures.length,
			summary.ledger,
		);
	} else {
		assert(args.length === 3 && args[0] === "owner");
		const { files, checksum } = await owner(args[1], args[2]);
		for (const [name, data] of Object.entries(files)) storeOnce(root, name, data);
		storeOnce(root, "checksums.json", checksum);
		console.log(hash(checksum));
	}
}
