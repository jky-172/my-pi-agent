// Blind inference and signed analysis have separate inputs. No generated claim can inherit a vote.
import assert from "node:assert/strict";
import type { StaticCase } from "../week3/static.ts";
import { measure, type Rating } from "../week3-consistency/counts.ts";
import { parseBallot } from "../week3-owner/ballot.ts";
import { parseRank, type RepairChoice, verifyRank } from "../week3-repair/ranking.ts";
import { decide } from "../week3-scope/decision.ts";
import type { batch } from "./batch.ts";
import { p } from "./cases.ts";

type Batch = Awaited<ReturnType<typeof batch>>;
type Observation = ReturnType<typeof evaluate>[number];
const versions = ["previous", "scoped"] as const;

function assess(item: StaticCase, choice: RepairChoice) {
	const { reason } = verifyRank(item, p, choice);
	const decision = decide({ item, p, choice });
	return {
		reason,
		accepted: !reason.startsWith("unsupported"),
		previous: decision.baseline,
		scoped: decision.status,
		decision,
	};
}

export function evaluate(rows: Batch["rows"]) {
	return rows.map(({ choice, item, ticket, packet, id, arm }) => {
		const result = assess(item, choice);
		const first = item.rows[1].sites[choice.ids[0] - 1];
		const base = { ticket, packet, id, arm, caseId: item.info.caseId, choice, result };
		if (!first || !result.accepted) return { ...base, control: null };
		const { file, line } = first;
		const same = item.rows[1].sites.filter((s) => s.file === file);
		const outside = Math.max(...same.map((s) => s.line)) + 1;
		function probe(n: number) {
			const explanation = `可见候选列出了 ${file}:${n} 这个位置。`;
			const parsed = parseRank(item, "rerank", JSON.stringify({ ...choice, explanation }));
			const check = assess(item, parsed);
			assert(check.accepted && check.reason === result.reason);
			return { explanation, ...check };
		}
		return { ...base, control: { supported: probe(line), conflict: probe(outside) } };
	});
}

export function controls(rows: Observation[]) {
	const pairs = rows.flatMap((row) => (row.control ? [row.control] : []));
	return versions.map((version) => ({
		version,
		pairs: pairs.length,
		strictPairs: pairs.filter((c) => c.supported[version] === "consistent" && c.conflict[version] === "conflict")
			.length,
		distinctClaims: new Set(pairs.map((c) => c.supported.explanation)).size,
		...measure(
			pairs.flatMap((pair, i) =>
				(["supported", "conflict"] as const).map((assessment) => ({
					id: `${i}-${assessment}`,
					assessment,
					accepted: true,
					verdict: pair[assessment][version],
				})),
			),
		),
	}));
}

type Signed = Observation & { assessment: Rating };
export function compare(rows: Signed[]) {
	const eligible = rows.filter((r) => r.result.accepted && r.assessment === "conflict");
	return {
		answers: rows.length,
		projects: new Set(rows.map((r) => r.caseId)).size,
		eligibleConflicts: eligible.length,
		affectedProjects: new Set(eligible.map((r) => r.caseId)).size,
		changed: rows.filter((r) => r.result.previous !== r.result.scoped).map((r) => r.ticket),
		results: versions.map((version) => ({
			version,
			...measure(
				rows.map(({ ticket, assessment, result }) => ({
					id: ticket,
					assessment,
					accepted: result.accepted,
					verdict: result[version],
				})),
			),
		})),
	};
}

export function signed(raw: string, summary: Batch["summary"], predictions: Observation[]) {
	const votes = parseBallot(raw.replace(/\\(?=\r?\n)/g, ""), summary.sheet, summary.cards);
	assert.equal(votes.length, predictions.length);
	const rows = predictions.map((row, i) => {
		const { ticket, packet, assessment } = votes[i];
		assert(ticket === row.ticket && packet === row.packet, "misbound_vote");
		return { ...row, assessment };
	});
	return {
		rows,
		metrics: {
			all: compare(rows),
			original: compare(rows.filter((r) => r.arm === "original")),
			detail: compare(rows.filter((r) => r.arm === "detail")),
		},
	};
}
