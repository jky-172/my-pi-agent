// Synthetic checks replay old challenge contexts separately from post-signature edits.
import assert from "node:assert/strict";
import { safeRead } from "../../../src/tools/project.ts";
import { hash } from "../projects.ts";
import { challenge, type Samples } from "../week3-consistency/challenge.ts";
import { verifyText } from "../week3-consistency/evidence.ts";
import type { Verdict } from "../week3-consistency/guard.ts";
import { folder as consistency } from "../week3-consistency/source.ts";
import { decide } from "./decision.ts";

type Edit = { id: string; ticket: string; support: string; negative: string; expected: Exclude<Verdict, "consistent"> };
type Pair = Omit<Edit, "ticket"> & { context: string };
export const versions = ["baseline", "strict", "status"] as const;

export function controls(samples: Samples, tickets: Map<string, string>, folder: string) {
	const original = challenge(samples, verifyText);
	const probes: { id: string; support: string; conflict: string }[] = JSON.parse(safeRead(consistency, "probes.json"));
	const previous = original.rows.map(({ context, id }, i): Pair => {
		assert.equal(id, probes[i].id);
		return { context, id, support: probes[i].support, negative: probes[i].conflict, expected: "conflict" };
	});
	const raw = safeRead(folder, "probes.json");
	assert.equal(hash(raw), "c2883f07d0f5c13bac12886dd7b04b9871eb9fdd69fe3495aa41152f5f5ef961");
	const edits: Edit[] = JSON.parse(raw);
	assert.equal(edits.length, 12);
	assert.equal(new Set(edits.map((e) => e.id)).size, 12);
	assert.equal(new Set(edits.map((e) => e.ticket)).size, tickets.size);
	const targeted = edits.map(({ ticket, ...edit }) => {
		const context = tickets.get(ticket);
		assert(context);
		return { ...edit, context };
	});
	function compare(pairs: Pair[]) {
		const results = pairs.map(({ id, context, support, negative, expected }) => {
			const sample = samples.find((r) => r.id === context);
			assert(sample);
			const { item, p, choice, logs } = sample;
			const run = (explanation: string) => decide({ item, p, choice: { ...choice, explanation }, logs });
			return { id, context, expected, positive: run(support), negative: run(negative) };
		});
		const scores = versions.map((version) => ({
			version: version === "status" ? "scoped" : version,
			pairs: results.length,
			passed: results.filter((r) => r.positive[version] === "consistent" && r.negative[version] === r.expected)
				.length,
			positiveShown: results.filter((r) => r.positive[version] === "consistent").length,
			negativeShown: results.filter((r) => r.negative[version] === "consistent").length,
			negativeReview: results.filter((r) => r.negative[version] === "review").length,
			negativeConflict: results.filter((r) => r.negative[version] === "conflict").length,
			failed: results
				.filter((r) => r.positive[version] !== "consistent" || r.negative[version] !== r.expected)
				.map((r) => r.id),
		}));
		return { scores, results };
	}
	const historical = compare(previous);
	for (const [i, row] of historical.results.entries()) {
		assert.equal(row.positive.strict, original.rows[i].support.status);
		assert.equal(row.negative.strict, original.rows[i].conflict.status);
	}
	return { historical, targeted: compare(targeted) };
}
