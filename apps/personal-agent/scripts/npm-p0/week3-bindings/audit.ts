// Commit to all predictions before a delegated assistant review. A review is never an owner signature.
import assert from "node:assert/strict";
import { safeRead } from "../../../src/tools/project.ts";
import { storeOnce } from "../ab-session.ts";
import { hash } from "../projects.ts";
import { digest } from "../week3/cases.ts";
import type { Rating } from "../week3-consistency/counts.ts";
import { verifyRank } from "../week3-repair/ranking.ts";
import { p } from "../week3-transfer/cases.ts";
import { batch } from "./batch.ts";
import { judge } from "./decision.ts";
import { encode } from "./dispatch.ts";
import { root, score } from "./regression.ts";

export async function blind() {
	const { rows, worksheet, summary } = await batch();
	const predictions = rows.map(({ item, request: _, ...row }) => {
		const { reason } = verifyRank(item, p, row.choice);
		const result = judge({ item, p, choice: row.choice });
		return {
			...row,
			upstream: item.info.packageName,
			risk: item.details.ranked.some((s) => s.risk),
			multiple: new Set(item.details.api.map((a) => a.entry)).size > 1,

			caseId: item.info.caseId,
			reason,
			accepted: !reason.startsWith("unsupported"),
			result,
		};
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
		status: "awaiting_assistant",
		eligibleMissRate: null,
	});
	return { summary, worksheet, predictions, sealed };
}

export async function verified(seal: string) {
	const b = await blind();
	assert.equal(hash(b.sealed), seal, "prediction_seal");
	assert.equal(hash(safeRead(root, "sealed.json")), seal);
	assert.equal(hash(safeRead(root, "blind.json")), b.summary.worksheet);
	return b;
}

const ratings = new Map<string, Rating>([
	["支持", "supported"],
	["冲突", "conflict"],
	["证据不足", "review"],
]);

export function joinReview(b: Awaited<ReturnType<typeof blind>>, raw: string) {
	const lines = raw.trimEnd().split(/\r?\n/);
	assert.equal(lines.shift(), `第三周助手开发复核\t${b.summary.sheet}`, "sheet");
	assert.equal(lines.length, b.predictions.length, "incomplete");
	const rows = b.predictions.map((row, i) => {
		const [ticket, answer, rationale, ...extra] = lines[i].split("\t");
		const assessment = ratings.get(answer);
		assert(
			ticket === row.ticket && ticket === b.summary.cards[i].ticket && row.packet === b.summary.cards[i].packet,
			"ticket",
		);
		assert(assessment && rationale?.trim() && !extra.length, "review_format");
		return { ...row, assessment, rationale };
	});
	const conflicts = rows.filter((r) => r.accepted && r.assessment === "conflict");
	const metrics = {
		source: "assistant_development_review",
		ownerVotes: 0,
		independent: 0,
		pending: 0,
		answers: rows.length,
		eligibleConflicts: conflicts.length,
		affectedProjects: new Set(conflicts.map((r) => r.caseId)).size,
		upstreams: new Set(rows.map((r) => r.upstream)).size,
		conflictUpstreams: new Set(conflicts.map((r) => r.upstream)).size,
		strata: {
			risk: score(rows.filter((r) => r.risk)),
			withoutRisk: score(rows.filter((r) => !r.risk)),
			multiple: score(rows.filter((r) => r.multiple)),
			mixed: score(rows.filter((r) => r.mixed)),
			unmixed: score(rows.filter((r) => !r.mixed)),
			namedRemoved: score(rows.filter((r) => r.matched.includes("named_removed"))),
			defaultUnavailable: score(rows.filter((r) => r.matched.includes("default_unavailable"))),
			subpathUnavailable: score(rows.filter((r) => r.matched.includes("subpath_unavailable"))),
		},
		changedFromEntries: rows.filter((r) => r.result.entries !== r.result.bindings).map((r) => r.ticket),
		results: score(rows),
	};
	return { rows, metrics };
}

export async function reviewed(seal: string, review: string) {
	const b = await verified(seal);
	const raw = safeRead(root, "review.tsv");
	assert.equal(hash(raw), review, "review_changed");
	const { rows, metrics } = joinReview(b, raw);
	const files = { "decisions.json": encode(rows), "metrics.json": encode({ seal, review, ...metrics }) };
	const checksum = encode(Object.fromEntries(Object.entries(files).map(([name, body]) => [name, hash(body)])));
	return { files, checksum, metrics };
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	if (args.length === 1 && args[0] === "blind") {
		const b = await blind();
		assert(b.summary.originals > 0);
		storeOnce(root, "sealed.json", b.sealed);
		storeOnce(root, "blind.json", b.worksheet);
		console.log(hash(b.sealed), b.summary.sheet, b.summary.originals, b.summary.failures.length, b.summary.ledger);
	} else {
		assert(args.length === 3 && args[0] === "review");
		const { files, checksum } = await reviewed(args[1], args[2]);
		for (const [name, body] of Object.entries(files)) storeOnce(root, name, body);
		storeOnce(root, "checksums.json", checksum);
		console.log(hash(checksum));
	}
}
