// Regrade previously exposed material without joining it to the next blind campaign.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { storeOnce } from "../ab-session.ts";
import { hash } from "../projects.ts";
import { dir } from "../week3/cases.ts";
import { measure, type Rating } from "../week3-consistency/counts.ts";
import { corpus, folder } from "../week3-consistency/source.ts";
import { replay as scope } from "../week3-scope/replay.ts";
import { batch } from "../week3-transfer/batch.ts";
import { p } from "../week3-transfer/cases.ts";
import { encode } from "../week3-transfer/dispatch.ts";
import { replay as transfer } from "../week3-transfer/replay.ts";
import { root as prior } from "../week3-transfer/source.ts";
import { assess } from "./decision.ts";

export const root = join(dir, "claims");
export const versions = ["previous", "scoped", "claims"] as const;

export function score(
	rows: { id: string; accepted: boolean; assessment: Rating; result: ReturnType<typeof assess> }[],
) {
	return versions.map((version) => ({
		version,
		...measure(
			rows.map(({ id, accepted, assessment, result }) => ({ id, accepted, assessment, verdict: result[version] })),
		),
	}));
}

export async function regression() {
	const samples = corpus();
	const before = samples.map(assess);
	const recent = await batch();
	const predicted = recent.rows.map(({ item, choice }) => assess({ item, choice, p }));
	const old = await scope();
	const signed = await transfer();
	const initial = old.rows.map(({ id, accepted, assessment, result, source }, i) => {
		assert.equal(id, samples[i].id);
		assert.equal(before[i].scoped, result.status);
		assert.equal(before[i].previous, result.baseline);
		return { id, accepted, assessment, source: source.kind, result: before[i] };
	});
	type Record = {
		ticket: string;
		packet: string;
		assessment: Rating;
		result: { accepted: boolean; previous: string; scoped: string };
		control: { supported: { explanation: string }; conflict: { explanation: string } };
	};
	const records: Record[] = JSON.parse(safeRead(prior, "decisions.json"));
	const known = recent.rows.map(({ ticket, packet, item, choice }, i) => {
		const row = records[i],
			result = predicted[i];
		assert(
			row.ticket === ticket &&
				row.packet === packet &&
				result.previous === row.result.previous &&
				result.scoped === row.result.scoped,
		);
		const run = (explanation: string) => assess({ item, p, choice: { ...choice, explanation } });
		return {
			id: ticket,
			assessment: row.assessment,
			accepted: row.result.accepted,
			result,
			positive: run(row.control.supported.explanation),
			negative: run(row.control.conflict.explanation),
		};
	});
	const probes: { id: string; caseId: string; stage: string; support: string; conflict: string }[] = JSON.parse(
		safeRead(folder, "probes.json"),
	);
	const edits: { id: string; ticket: string; support: string; negative: string; expected: string }[] = JSON.parse(
		safeRead(dir, "scope/probes.json"),
	);
	function pair(i: number, id: string, support: string, negative: string, expected: string) {
		const ctx = samples[i];
		const run = (explanation: string) => assess({ ...ctx, choice: { ...ctx.choice, explanation } });
		return { id, positive: run(support), negative: run(negative), expected };
	}
	const historical = probes.map((t) =>
		pair(
			samples.findIndex((s) => s.caseId === t.caseId && s.stage === t.stage && s.model === "flash"),
			t.id,
			t.support,
			t.conflict,
			"conflict",
		),
	);
	const targeted = edits.map((t) =>
		pair(
			old.rows.findIndex((s) => s.source.kind === "owner" && s.source.ticket === t.ticket),
			t.id,
			t.support,
			t.negative,
			t.expected,
		),
	);
	function pairs(rows: ReturnType<typeof pair>[]) {
		return versions.map((version) => ({
			version,
			total: rows.length,
			failed: rows
				.filter((r) => r.positive[version] !== "consistent" || r.negative[version] !== r.expected)
				.map((r) => r.id),
			leaks: rows.filter((r) => r.negative[version] === "consistent").length,
		}));
	}
	const counts = score(known);
	assert.deepEqual(counts.slice(0, 2), signed.metrics.all.results);
	const summary = {
		initial: score(initial),
		owner: score(initial.filter((r) => r.source === "owner")),
		known: counts,
		historical: pairs(historical),
		targeted: pairs(targeted),
		locations: pairs(known.map((r) => ({ ...r, expected: "conflict" }))),
	};
	return { kind: "post-hoc", independent: 0, summary, initial, known, historical, targeted };
}

if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), ["archive"]);
	const data = await regression();
	mkdirSync(root, { recursive: true });
	storeOnce(root, "regression.json", encode(data));
	console.log(hash(encode(data)));
	for (const set of [data.summary.initial, data.summary.owner, data.summary.known])
		console.log(set.map((s) => [s.version, s.text.falseBlocks, s.text.missedConflicts]));
	console.log(data.summary.historical, data.summary.targeted, data.summary.locations);
}
