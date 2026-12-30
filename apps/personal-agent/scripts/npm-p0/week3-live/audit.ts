// Reconstruct paid replies, ablations and costs. Only the scoring pass may open the old development labels.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { storeOnce } from "../ab-session.ts";
import { hash } from "../projects.ts";
import { digest, dir, ids } from "../week3/cases.ts";
import { publicBatch } from "../week3/diagnostics.ts";
import { rootDigest } from "../week3/replay.ts";
import { type Label, type Prediction, score } from "../week3/score.ts";
import { lines, staticBatch } from "../week3/static.ts";
import { ablation } from "./ablation.ts";
import { account, cap, checkGrant, type Entry, folder } from "./ledger.ts";
import { constrainedPair } from "./pair.ts";
import { judge } from "./ranking.ts";
import { grant, supplements } from "./supplement.ts";
import { reserveMicroCny } from "./transport.ts";
import { explanation, staticTrial } from "./trial.ts";

const extraGrant = "3629d562561f4f5a30fafa70caf7744b6ec963316dda8a6e5d3871fe9d78bed6";

export async function audit(mode: "archive" | "verify", root?: string) {
	if (mode === "verify") assert.equal(hash(safeRead(folder, "checksums.json")), root, "changed_live_archive");
	assert.equal(
		digest([hash(safeRead(folder, "supplement.md")), hash(readFileSync(join(import.meta.dirname, "supplement.ts")))]),
		extraGrant,
		"changed_supplement",
	);
	assert.equal(hash(safeRead(dir, "checksums.json")), rootDigest);
	const frozen = JSON.parse(safeRead(dir, "checksums.json"));
	const cases = staticBatch("verify");
	checkGrant(cases, grant);
	const states = await Promise.all(cases.map((c) => staticTrial(c, "replay")));
	assert.equal(hash(safeRead(folder, "static.jsonl")), hash(lines(states)), "static_drift");
	const pub = publicBatch(cases, "verify");
	const ends = await Promise.all(cases.map((item, i) => explanation(item, states[i], pub[i].publication, "replay")));
	assert.equal(hash(safeRead(folder, "predictions.jsonl")), hash(lines(ends)), "public_drift");
	const extra = await supplements(cases, states, "replay");
	assert.equal(
		hash(readFileSync(join(import.meta.dirname, "pair.ts"))),
		"a5b6b462c3ec30b008424853c3c54390ae958da0af004a7746bfc4105e3067fa",
	);
	const constrained = await constrainedPair("replay");
	if (constrained.observation) assert.equal(constrained.observation.log, pub[0].publication.log);
	const costs = cases.map(({ info }, i) => {
		const { caseId } = info;
		const primary = ends[i].entries;
		const additional = extra.publicRows[i].extra;
		const last = caseId === "js-wacz" ? constrained.additional : [];
		const total = account(
			[...primary, ...additional, ...last],
			states[i].c.tools + extra.ranked[i].queries.length + Number(last.length > 0),
		);
		const charges = (entries: Entry[], kind: "main" | "supplement" | "constrained") =>
			entries.map(({ phase, receipt: r }) => ({
				caseId,
				kind,
				phase,
				status: r.status,
				ms: r.ms,
				tokens: r.usage,
				microCny: r.microCny,
				confirmed: !!r.usage,
				file: `${kind === "supplement" ? "extra-" : ""}${caseId}-${phase}`,
			}));
		return {
			caseId,
			...total,
			charges: [...charges(primary, "main"), ...charges(additional, "supplement"), ...charges(last, "constrained")],
		};
	});
	const charges = costs.flatMap((c) => c.charges);
	const names = charges.flatMap((r) => [`${r.file}.json`, `${r.file}.reserved.json`]);
	const disk = readdirSync(folder).filter((f) => f.endsWith(".reserved.json"));
	assert.deepEqual(disk.sort(), names.filter((f) => f.endsWith(".reserved.json")).sort(), "extra_reservation");
	const byStage = (rows: typeof charges) => ({
		requests: rows.length,
		ms: rows.reduce((a, r) => a + r.ms, 0),
		input: rows.reduce((a, r) => a + (r.tokens?.input ?? 0), 0),
		cachedInput: rows.reduce((a, r) => a + (r.tokens?.cachedInput ?? 0), 0),
		output: rows.reduce((a, r) => a + (r.tokens?.output ?? 0), 0),
		reasoning: rows.reduce((a, r) => a + (r.tokens?.reasoning ?? 0), 0),
		confirmed: rows.filter((r) => r.confirmed).length,
		estimateMicroCny: rows.reduce((a, r) => a + (r.confirmed ? r.microCny : 0), 0),
		heldMicroCny: rows.filter((r) => !r.confirmed).length * reserveMicroCny,
	});
	const total = byStage(charges);
	assert(total.requests <= 24 && total.estimateMicroCny + total.heldMicroCny <= cap);
	const primary = charges.filter((r) => r.kind === "main");
	const bill = {
		cap,
		reserveMicroCny,
		total,
		primary: byStage(primary),
		supplement: byStage(charges.filter((r) => r.kind === "supplement")),
		constrained: byStage(charges.filter((r) => r.kind === "constrained")),
		stages: ["proposal", "first", "follow", "explain"].map((phase) => ({
			phase,
			...byStage(primary.filter((r) => r.phase === phase)),
		})),
		costs,
	};
	const inputs = cases.map((c) => c.info);
	const all = states.flatMap((s, i) => [s.a, cases[i].rows[1], s.c, pub[i].rows[3], ends[i].row, cases[i].rows[3]]);
	const first = states.map((s) => s.first);
	const sameWindow = states.map((s, i) => ({
		...cases[i].rows[3],
		sites: s.p.ruleSites,
		ms: null,
		inputDigest: digest({ input: cases[i].rows[3].inputDigest, refs: s.p.refs }),
	}));
	const archived = safeRead(dir, "labels.jsonl");
	assert.equal(hash(archived), frozen.outputs["labels.jsonl"]);
	const labels: Label[] = archived
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
	assert.deepEqual(
		labels.map((l) => l.caseId),
		ids,
	);
	// Public compiler success supports only that check. Never change independent outcome or the gold site inventory.
	for (const [i, { publication }] of pub.entries()) {
		assert.equal(ends[i].row.logDigest, publication.log);
		assert.equal(labels[i].independent, false);
		if (publication.logs.every((l) => l.exit === 0 && l.error === null)) {
			labels[i].evidence.push({
				check: publication.check,
				decisions: ["passed"],
				sites: labels[i].sites.filter((s) => s.kind === "call"),
			});
		}
	}
	const scored = score(inputs, all, labels);
	const pairs = ablation(
		inputs,
		labels,
		all,
		first,
		states.map((s) => s.queries.length),
	);
	const comparison = score(inputs, [...all.filter((r) => r.group === "B"), ...sameWindow], labels).pairs.find(
		(p) => p.pair === "R/B",
	);
	const records = cases.map((c, i) => {
		const state = states[i],
			end = ends[i],
			more = extra.ranked[i],
			publicExtra = extra.publicRows[i];
		const extraClaim = more.last && more.extra.length ? judge(c, state.p, more.last) : null;
		const known = (row: Prediction) =>
			scored.rows
				.find((r) => r.caseId === row.caseId && r.group === row.group)
				?.locations.filter((l) => l.kind === "call" || l.kind === "diagnostic")
				.map((l) => ({ kind: l.kind, complete: l.complete, knownTop: l.knownTop }));
		const brief = (row: Prediction) => ({
			status: row.status,
			decision: row.decision,
			reason: row.reason,
			sites: row.sites.slice(0, 4),
			known: known(row),
		});
		const describe = (sites: Prediction["sites"]) => sites.map((s) => `${s.kind} ${s.file}:${s.line}:${s.column}`);
		const calls = (sites: Prediction["sites"]) =>
			sites.filter(
				(s) =>
					s.kind === "call" &&
					labels[i].sites.some((g) => g.kind === "call" && s.file === g.file && s.line === g.line),
			);
		const changes = state.p.checked?.result.changes ?? [];
		const reply = state.entries.find((t) => t.phase === "proposal")?.receipt.text;
		return {
			caseId: c.info.caseId,
			tsNamed: c.info.tsNamed,
			proposal: {
				digest: state.p.checked?.proposal ?? null,
				reason: state.p.reason,
				shown: state.p.refs.length,
				omitted: state.p.omitted,
				proposed: reply ? (JSON.parse(reply).changes?.length ?? null) : null,
				verified: changes.filter((d) => d.evidenceLevel !== "insufficient"),
				issues: state.p.checked?.result.issues ?? [],
			},
			A: brief(state.a),
			B: describe(pairs.ranking[i].top),
			Cfirst: describe(state.first.sites),
			C: brief(state.c),
			D: brief(pub[i].rows[3]),
			E: brief(end.row),
			lookups: state.queries,
			raw: { first: state.initial, final: state.final, explain: end.choice },
			supplemental: {
				policy: more.source,
				repair: more.repair,
				requests: publicExtra.extra.length,
				queries: more.queries,
				first: more.extra.length && more.first ? describe(more.first.ids.map((n) => c.rows[1].sites[n - 1])) : null,
				final: extraClaim ? describe(extraClaim.sites) : null,
				knownCalls: extraClaim ? calls(extraClaim.sites) : null,
				explain: publicExtra.answer,
				check: publicExtra.verified,
			},
		};
	});
	const reviews = scored.blind.map((b) => {
		const r = scored.rows.find((r) => r.reviewId === b.id);
		assert(r);
		const i = cases.findIndex((c) => c.info.caseId === b.caseId);
		const comment = r.group === "E" ? ends[i].choice : r.group === "C" ? states[i].final : null;
		return { ...b, explanation: comment?.explanation ?? null };
	});
	const files: Record<string, string> = {};
	const save = (file: string, data: string) => {
		if (mode === "archive") storeOnce(folder, file, data);
		assert.equal(hash(safeRead(folder, file)), hash(data), file);
		files[file] = hash(data);
	};
	save("arms.jsonl", lines(all.filter((r) => r.group !== "R")));
	save("blind-review.jsonl", lines(reviews));
	const results = { rows: scored.rows, groups: scored.groups, comparison, sameWindow, constrained };
	for (const [name, value] of Object.entries({
		"results.json": results,
		"costs.json": bill,
		"pairs.json": pairs,
		"comparison.json": records,
	})) {
		save(name, `${JSON.stringify(value, null, 2)}\n`);
	}
	const sources = [
		"audit.ts",
		"pair.ts",
		"ablation.ts",
		"../week3/score.ts",
		"../../evaluation/claims.ts",
		"../../../src/tools/protocol.ts",
		"../../../src/analysis/execution.ts",
		"../../../src/analysis/call-index.ts",
	];
	const manifest = {
		grant,
		extraGrant,
		rootDigest,
		files,
		code: Object.fromEntries(sources.map((f) => [f, hash(readFileSync(join(import.meta.dirname, f)))])),
		archive: Object.fromEntries(
			[
				...names,
				"static.jsonl",
				"predictions.jsonl",
				"extra-static.jsonl",
				"extra-public.jsonl",
				"constrained-static.json",
				"constrained.json",
				"tariff.json",
				"protocol.md",
				"supplement.md",
				"plan.json",
			]
				.sort()
				.map((name) => [name, hash(safeRead(folder, name))]),
		),
	};
	const raw = `${JSON.stringify(manifest, null, 2)}\n`;
	if (mode === "archive") storeOnce(folder, "checksums.json", raw);
	assert.equal(hash(safeRead(folder, "checksums.json")), hash(raw), "receipt_drift");
	return { records, bill, pairs, results, digest: hash(raw) };
}

if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), ["archive"]);
	console.log((await audit("archive")).digest);
}
