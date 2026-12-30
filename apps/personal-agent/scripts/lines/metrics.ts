// Pair the two verified archives by task. A timed-out call is elapsed time, never a completed response or a zero-token bill.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Run } from "../evaluation/agent-runs.ts";
import type { ResponseRecord } from "../evaluation/extract-request.ts";
import type { replayGroundedBudget } from "../evaluation/final-budget.ts";

type Receipt = ReturnType<typeof replayGroundedBudget>["batches"][number]["receipts"][number];
type Attempt = Run["attempts"][number];
type Row = ReturnType<typeof measure>[number];
type Pair = { id: string; before: Row; after: Row };
type Measure = { [K in keyof Row]: Row[K] extends number | null ? K : never }[keyof Row];

/** Compare observed latency on the full schedule and on IDs completed by both versions. */
export function pairedMetrics(beforeRoot: string, afterRoot: string) {
	for (const [file, key] of [
		["synthetic/expected-runs.json", "frozen"],
		["public/plan.json", "data"],
	]) {
		const digests = (root: string) => JSON.parse(readFileSync(join(root, file), "utf8"))[key];
		const baseline = digests(beforeRoot);
		assert(baseline);
		assert.deepEqual(digests(afterRoot), baseline, "Unpaired inputs or labels");
	}
	function pair(batch: "synthetic" | "public") {
		const before = measure(beforeRoot, batch);
		const after = measure(afterRoot, batch);
		assert.equal(before.length, 8);
		assert.equal(new Set(before.map((r) => r.id)).size, 8);
		assert.deepEqual(
			after.map((r) => r.id),
			before.map((r) => r.id),
			"Unpaired task schedule",
		);
		return before.map((r, i) => ({ id: r.id, before: r, after: after[i] }));
	}
	const pairs = pair("synthetic");
	const releases = pair("public");
	return {
		synthetic: {
			pairs,
			groups: {
				all: summarize(pairs),
				M0: summarize(pairs.filter((p) => p.id.endsWith("-M0"))),
				M1: summarize(pairs.filter((p) => p.id.endsWith("-M1"))),
			},
		},
		public: { pairs: releases, group: summarize(releases) },
	};
}

function readLines<T>(root: string, file: string): T[] {
	return readFileSync(join(root, file), "utf8")
		.trimEnd()
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line));
}

function measure(root: string, batch: "synthetic" | "public") {
	const wire = readLines<Receipt | { kind: "reserved" }>(root, `ledger/${batch}/wire.jsonl`);
	const receipts = wire.filter((r) => r.kind !== "reserved");
	const attempts = batch === "synthetic" ? readLines<Attempt>(root, "synthetic/attempts.jsonl") : [];
	const tasks =
		batch === "synthetic"
			? readLines<Omit<Run, "attempts">>(root, "synthetic/observations.jsonl")
			: readLines<ResponseRecord>(root, "public/attempts.jsonl");
	return tasks.map(({ id, status, reason, durationMs }) => {
		const calls = receipts.filter((r) => r.id === id);
		const turns = attempts.filter((t) => t.runId === id);
		assert.equal(calls.length, batch === "synthetic" ? turns.length : 1);
		for (const [i, turn] of turns.entries()) assert.equal(calls[i].attempt, turn.number);
		const final = calls.find((r) => r.structured);
		if (final) assert.equal(final, calls.at(-1));
		if (batch === "public") assert(final);
		const last = final && turns.at(-1);
		// Sum only model calls after the last tool turn, including a draft when present. Host overhead stays in durationMs.
		const tool = turns.findLastIndex((t) => t.status === "toolUse");
		const tail = tool >= 0 && turns[tool + 1]?.injected.queries ? turns.slice(tool + 1) : [];
		const durations = tail.flatMap((t) => (t.durationMs === null ? [] : [t.durationMs]));
		const known = calls.flatMap((r) => (r.kind === "settled" ? [r.usage] : []));
		return {
			id,
			status,
			reason,
			durationMs,
			requests: calls.length,
			known: known.length,
			tokens: known.length === calls.length && known.length > 0 ? known.reduce((s, u) => s + u.total, 0) : null,
			timeouts: calls.filter((r) => r.kind === "timeout").length,
			drafts: turns.filter((t, i) => t.status === "stop" && !calls[i].structured).length,
			postQueryMs:
				durations.length > 0 && durations.length === tail.length ? durations.reduce((a, b) => a + b) : null,
			structured: final !== undefined,
			finalMs: batch === "public" ? durationMs : (last?.durationMs ?? null),
			firstResponseMs: last?.firstResponseMs ?? null,
			firstTextMs: last?.firstTextMs ?? null,
			afterResponseMs:
				last && last.durationMs !== null && last.firstResponseMs !== null
					? last.durationMs - last.firstResponseMs
					: null,
			finalInput: final?.usage?.input ?? null,
			finalOutput: final?.usage?.output ?? null,
			finalReasoning: final?.usage?.reasoning ?? null,
		};
	});
}

function median(values: number[]) {
	if (!values.length) return null;
	values.sort((a, b) => a - b);
	const i = Math.floor(values.length / 2);
	return values.length % 2 ? values[i] : (values[i - 1] + values[i]) / 2;
}

function summarize(pairs: Pair[]) {
	const completed = pairs.filter((p) => p.before.status === "completed" && p.after.status === "completed");
	function distribution(side: "before" | "after") {
		const rows = pairs.map((p) => p[side]);
		function observed(field: "durationMs" | "postQueryMs" | "finalMs") {
			const values = rows.map((r) => r[field]).filter((x) => x !== null);
			return { n: values.length, median: median(values) };
		}
		return {
			n: rows.length,
			completed: rows.filter((r) => r.status === "completed").length,
			requests: rows.reduce((n, r) => n + r.requests, 0),
			known: rows.reduce((n, r) => n + r.known, 0),
			timeouts: rows.reduce((n, r) => n + r.timeouts, 0),
			structured: rows.filter((r) => r.structured).length,
			drafts: rows.reduce((n, r) => n + r.drafts, 0),
			durationMs: observed("durationMs"),
			postQueryMs: observed("postQueryMs"),
			finalMs: observed("finalMs"),
		};
	}
	function matched(field: Measure) {
		const values = completed.flatMap((p) => {
			const before = p.before[field];
			const after = p.after[field];
			return before !== null && after !== null ? [{ before, after }] : [];
		});
		return {
			n: values.length,
			before: median(values.map((p) => p.before)),
			after: median(values.map((p) => p.after)),
			delta: median(values.map((p) => p.after - p.before)),
		};
	}
	return {
		before: distribution("before"),
		after: distribution("after"),
		matched: {
			n: completed.length,
			durationMs: matched("durationMs"),
			postQueryMs: matched("postQueryMs"),
			finalMs: matched("finalMs"),
			firstResponseMs: matched("firstResponseMs"),
			firstTextMs: matched("firstTextMs"),
			afterResponseMs: matched("afterResponseMs"),
			tokens: matched("tokens"),
			finalInput: matched("finalInput"),
			finalOutput: matched("finalOutput"),
			finalReasoning: matched("finalReasoning"),
		},
	};
}
