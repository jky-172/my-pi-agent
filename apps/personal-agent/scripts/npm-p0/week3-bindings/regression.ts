// Regrade previously exposed material without joining it to the next blind campaign.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { storeOnce } from "../ab-session.ts";
import { hash } from "../projects.ts";
import { dir } from "../week3/cases.ts";
import { batch as latest } from "../week3-claims/batch.ts";
import { replay as confirm } from "../week3-claims/replay.ts";
import { root as last } from "../week3-claims/source.ts";
import { measure, type Rating } from "../week3-consistency/counts.ts";
import { corpus, folder } from "../week3-consistency/source.ts";
import { batch as contextBatch } from "../week3-context/batch.ts";
import { replay as contextResults } from "../week3-context/replay.ts";
import { root as priorContext } from "../week3-context/source.ts";
import { batch as entriesBatch } from "../week3-entries/batch.ts";
import { replay as entriesResults } from "../week3-entries/replay.ts";
import { root as priorEntries } from "../week3-entries/source.ts";
import { batch as fieldsBatch } from "../week3-fields/batch.ts";
import { replay as signedFields } from "../week3-fields/replay.ts";
import { root as priorFields } from "../week3-fields/source.ts";
import { replay as scope } from "../week3-scope/replay.ts";
import { batch } from "../week3-transfer/batch.ts";
import { p } from "../week3-transfer/cases.ts";
import { encode } from "../week3-transfer/dispatch.ts";
import { replay as transfer } from "../week3-transfer/replay.ts";
import { root as prior } from "../week3-transfer/source.ts";
import { judge as assess } from "./decision.ts";

export const root = join(dir, "bindings");
export const versions = ["previous", "scoped", "claims", "fields", "context", "entries", "bindings"] as const;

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
	const campaign = await latest();
	const predictions = campaign.rows.map(({ item, choice }) => assess({ item, p, choice }));
	const confirmed = await confirm();
	const votes: {
		ticket: string;
		packet: string;
		accepted: boolean;
		assessment: Rating;
		result: { claims: string };
	}[] = JSON.parse(safeRead(last, "decisions.json"));
	const reviewed = campaign.rows.map(({ ticket, packet, source }, i) => {
		const vote = votes[i],
			result = predictions[i];
		assert(vote.ticket === ticket && vote.packet === packet && result.claims === vote.result.claims);
		return { id: ticket, source, accepted: vote.accepted, assessment: vote.assessment, result };
	});
	const originals = score(reviewed.filter((r) => r.source === "model")),
		controls = score(reviewed.filter((r) => r.source === "control"));
	assert.deepEqual(originals.slice(0, 3), confirmed.groups.originals.results);
	assert.deepEqual(controls.slice(0, 3), confirmed.groups.controls.results);
	const current = await fieldsBatch();
	const outputs = current.rows.map(({ item, choice }) => assess({ item, choice, p }));
	const pinned = await signedFields();
	const decisions: {
		ticket: string;
		packet: string;
		assessment: Rating;
		accepted: boolean;
		result: { fields: string };
	}[] = JSON.parse(safeRead(priorFields, "decisions.json"));
	const latestRows = current.rows.map(({ ticket, packet, source }, i) => {
		const r = decisions[i],
			result = outputs[i];
		assert(r.ticket === ticket && r.packet === packet && result.fields === r.result.fields);
		return { id: ticket, source, assessment: r.assessment, accepted: r.accepted, result };
	});
	const fields = score(latestRows.filter((r) => r.source === "model")),
		editsLatest = score(latestRows.filter((r) => r.source === "control"));
	assert.deepEqual(fields.slice(0, 4), pinned.groups.originals.results);
	assert.deepEqual(editsLatest.slice(0, 4), pinned.groups.controls.results);
	const recentBatch = await contextBatch();
	const predictionsContext = recentBatch.rows.map(({ item, choice }) => assess({ item, choice, p }));
	const sealedContext = await contextResults();
	const ratings: {
		ticket: string;
		packet: string;
		assessment: Rating;
		accepted: boolean;
		result: { context: string };
	}[] = JSON.parse(safeRead(priorContext, "decisions.json"));
	const contextual = recentBatch.rows.map(({ ticket, packet }, i) => {
		const r = ratings[i],
			result = predictionsContext[i];
		assert(r.ticket === ticket && r.packet === packet && result.context === r.result.context);
		return { id: ticket, assessment: r.assessment, accepted: r.accepted, result };
	});
	const context = score(contextual);
	assert.deepEqual(context.slice(0, 5), sealedContext.results);
	const lastBatch = await entriesBatch();
	const predictedEntries = lastBatch.rows.map(({ item, choice }) => assess({ item, choice, p }));
	const sealedEntries = await entriesResults();
	const marks: {
		ticket: string;
		packet: string;
		assessment: Rating;
		accepted: boolean;
		result: { entries: string };
	}[] = JSON.parse(safeRead(priorEntries, "decisions.json"));
	const entryRows = lastBatch.rows.map(({ ticket, packet }, i) => {
		const r = marks[i],
			result = predictedEntries[i];
		assert(r.ticket === ticket && r.packet === packet && result.entries === r.result.entries);
		return { id: ticket, assessment: r.assessment, accepted: r.accepted, result };
	});
	const entries = score(entryRows);
	assert.deepEqual(entries.slice(0, 6), sealedEntries.results);
	const summary = {
		entries,
		context,
		fields,
		editsLatest,
		originals,
		controls,
		initial: score(initial),
		owner: score(initial.filter((r) => r.source === "owner")),
		known: counts,
		historical: pairs(historical),
		targeted: pairs(targeted),
		locations: pairs(known.map((r) => ({ ...r, expected: "conflict" }))),
	};
	return {
		kind: "post-hoc",
		independent: 0,
		summary,
		entryRows,
		contextual,
		latestRows,
		reviewed,
		initial,
		known,
		historical,
		targeted,
	};
}

if (import.meta.main) {
	const mode = process.argv[2];
	assert(mode === "check" || mode === "archive");
	const data = await regression();
	mkdirSync(root, { recursive: true });
	if (mode === "archive") storeOnce(root, "regression.json", encode(data));
	console.log(hash(encode(data)));
	for (const set of [
		data.summary.initial,
		data.summary.owner,
		data.summary.known,
		data.summary.originals,
		data.summary.controls,
		data.summary.fields,
		data.summary.editsLatest,
		data.summary.context,
		data.summary.entries,
	])
		console.log(set.map((s) => [s.version, s.text.falseBlocks.numerator, s.text.missedConflicts.numerator]));
	console.log(
		[...data.initial, ...data.known, ...data.reviewed, ...data.latestRows, ...data.contextual]
			.filter((r) => r.result.entries !== r.result.bindings)
			.map((r) => [r.id, r.result.bindings, r.result.findings]),
	);
	console.log(data.summary.historical, data.summary.targeted, data.summary.locations);
}
