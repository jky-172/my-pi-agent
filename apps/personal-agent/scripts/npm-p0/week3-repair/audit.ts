// Rebuild choices and public checks before opening the scoring inventory. No model calls in either mode.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { verifyFlashTariff } from "../../evaluation/flash-budget.ts";
import { storeOnce } from "../ab-session.ts";
import { hash } from "../projects.ts";
import { dir, ids } from "../week3/cases.ts";
import { publicBatch } from "../week3/diagnostics.ts";
import { type Label, type Prediction, score } from "../week3/score.ts";
import { lines, staticBatch } from "../week3/static.ts";
import { folder as live } from "../week3-live/ledger.ts";
import { anchor, controls } from "./controls.ts";
import { costs } from "./costs.ts";
import { effects } from "./effects.ts";
import { checkPlan, folder, shared } from "./ledger.ts";
import { rankRequest } from "./ranking.ts";
import { explain, staticTrial } from "./trial.ts";

export async function audit(mode: "archive" | "verify", expected?: string) {
	const read = (name: string) => safeRead(folder, name);
	if (mode === "verify") assert.equal(hash(read("checksums.json")), expected, "wrong_archive");
	const cases = staticBatch("verify");
	checkPlan(cases, anchor);
	const { pricing, excerpts } = JSON.parse(read("tariff.json"));
	assert.deepEqual(
		{ ...verifyFlashTariff(excerpts.join("\n")), pricingHash: pricing.pricingHash },
		pricing,
		"tariff_changed",
	);
	const states = await Promise.all(cases.map((c) => staticTrial(c, "replay", anchor)));
	assert.equal(hash(read("static.jsonl")), hash(lines(states)), "static_changed");
	const pub = publicBatch(cases, "verify");
	const answers = await Promise.all(cases.map((c, i) => explain(c, states[i], pub[i].publication, "replay", anchor)));
	assert.equal(hash(read("predictions.jsonl")), hash(lines(answers)), "answers_changed");
	const bill = costs(
		answers.map((a, i) => ({
			caseId: a.caseId,
			entries: a.entries,
			tools: states[i].tools,
			control: states[i].control === states[i].final ? "shared" : "independent",
		})),
	);
	for (const [i, item] of cases.entries()) {
		const { main } = bill.rows[i];
		assert.equal(main.estimatedMicroCny + main.heldMicroCny, answers[i].row.microCny, "overlapping_branches");
		assert.equal(main.ms, answers[i].row.ms, "overlapping_time");
		const { queries } = states[i];
		const request = rankRequest(item, shared(item), "rerank", queries);
		assert.deepEqual(
			JSON.parse(request.prompt).lookups,
			queries.map((r) => ({
				query: r.query,
				ids: r.ids.map((id) => item.details.ranked.findIndex((s) => s.id === id) + 1),
			})),
		);
	}
	const files = answers.flatMap((a) =>
		a.entries.flatMap((e) => [`${a.caseId}-${e.slot}.json`, `${a.caseId}-${e.slot}.reserved.json`]),
	);
	const actual = readdirSync(folder).filter(
		(n) => n.endsWith(".reserved.json") || ids.some((id) => n.startsWith(`${id}-`)),
	);
	assert.deepEqual(actual.sort(), files.toSorted(), "unexpected_or_missing_send");
	const { previous, evidence } = await controls(cases);
	assert.deepEqual(JSON.parse(read("engineering.json")), evidence);
	const old: Prediction[] = safeRead(live, "arms.jsonl")
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
	const oldRows = [...old, ...cases.map((c) => c.rows[3])];
	const labels: Label[] = safeRead(dir, "labels.jsonl")
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
	const inputs = cases.map((c) => c.info);
	const rows = cases.flatMap(({ info, rows }, i) => {
		const { publication, rows: original } = pub[i];
		assert.equal(publication.log, answers[i].log);
		assert.equal(labels[i].caseId, info.caseId);
		assert.equal(labels[i].independent, false);
		// Reproduce the original public-only support projection and prove parity on all old scores below.
		if (publication.logs.every((l) => l.exit === 0 && l.error === null)) {
			labels[i].evidence.push({
				check: publication.check,
				decisions: ["passed"],
				sites: labels[i].sites.filter((s) => s.kind === "call"),
			});
		}
		const a = old.find((r) => r.caseId === info.caseId && r.group === "A");
		assert(a);
		assert.equal(previous.records[i].proposal.digest, states[i].proposal);
		return [
			{ ...a, ms: 0, microCny: 0, origin: "reused", requests: 0, requestsByStage: [] },
			rows[1],
			states[i].final.row,
			original[3],
			answers[i].row,
			rows[3],
		];
	});
	const prior = score(inputs, oldRows, labels);
	assert.deepEqual(prior.rows, previous.results.rows, "old_score_drift");
	assert.deepEqual(prior.groups, previous.results.groups, "old_group_drift");
	const { rows: results, groups, blind } = score(inputs, rows, labels);
	const pairs = effects(
		inputs,
		labels,
		oldRows,
		rows,
		states.map((s) => s.first.row),
		states.map((s) => s.control.row),
		states.map((s) => s.queries.length),
	);
	const review = blind.map((b) => {
		const r = results.find((r) => r.reviewId === b.id);
		assert(r);
		const i = cases.findIndex((c) => c.info.caseId === r.caseId);
		const answer = r.group === "E" ? answers[i].choice : r.group === "C" ? states[i].final.choice : null;
		return { ...b, explanation: answer?.explanation ?? null };
	});
	const comparison = states.map((t, i) => {
		const summary = (r: Prediction) => ({
			decision: r.decision,
			status: r.status,
			reason: r.reason,
			sites: r.sites.map((s) => `${s.kind} ${s.file}:${s.line}`),
		});
		return {
			caseId: t.caseId,
			proposal: t.proposal,
			static: previous.records[i].B,
			first: summary(t.first.row),
			control: summary(t.control.row),
			queries: t.queries,
			final: summary(t.final.row),
			direct: summary(pub[i].rows[3]),
			explain: summary(answers[i].row),
			raw: { first: t.first.choice, control: t.control.choice, final: t.final.choice, explain: answers[i].choice },
			issues: results.find((r) => r.group === "E" && r.caseId === t.caseId)?.issues,
			charges: bill.rows[i].charges,
		};
	});
	const save = (file: string, raw: string) => {
		if (mode === "archive") storeOnce(folder, file, raw);
		assert.equal(hash(read(file)), hash(raw), file);
		files.push(file);
	};
	save("arms.jsonl", lines(rows.filter((r) => r.group !== "R")));
	save("blind-review.jsonl", lines(review));
	for (const [key, value] of Object.entries({ costs: bill, pairs, comparison, results: { groups, rows: results } }))
		save(`${key}.json`, `${JSON.stringify(value, null, 2)}\n`);
	files.push("static.jsonl", "predictions.jsonl", "engineering.json", "plan.json", "protocol.md", "tariff.json");
	const code = ["audit.ts", "controls.ts", "costs.ts", "effects.ts", "../week3-live/ablation.ts"];
	const manifest = {
		anchor,
		previous: previous.digest,
		code: Object.fromEntries(code.map((n) => [n, hash(readFileSync(join(import.meta.dirname, n)))])),
		files: Object.fromEntries(files.sort().map((n) => [n, hash(read(n))])),
	};
	const raw = `${JSON.stringify(manifest, null, 2)}\n`;
	if (mode === "archive") storeOnce(folder, "checksums.json", raw);
	assert.equal(hash(read("checksums.json")), hash(raw), "manifest_drift");
	return { digest: hash(raw), comparison, groups, bill, pairs, evidence };
}
if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), ["archive"]);
	const r = await audit("archive");
	console.log(r.digest, r.pairs.coverage.primary, r.bill.all);
}
