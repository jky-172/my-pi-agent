// Verify prediction seals before consulting any labels, historical rankings or structural outcomes.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { storeOnce } from "../ab-session.ts";
import { hash } from "../projects.ts";
import { digest, dir, ids } from "../week3/cases.ts";
import { type Label, type Prediction, score } from "../week3/score.ts";
import { lines } from "../week3/static.ts";
import { folder as repair, shared } from "../week3-repair/ledger.ts";
import { replay as original } from "../week3-repair/replay.ts";
import { costs } from "./costs.ts";
import { deliver } from "./delivery.ts";
import { run } from "./dispatch.ts";
import { effects } from "./effects.ts";
import { folder, models, stages } from "./inputs.ts";

export const anchor = "62800719414b745b5f5ce6b0215c4d91a116a5da6e79f7c490da7e790852645f";
type Run = Awaited<ReturnType<typeof run>>;

export async function audit(mode: "archive" | "verify", expected?: string) {
	const read = (name: string) => safeRead(folder, name);
	if (mode === "verify") assert.equal(hash(read("checksums.json")), expected, "wrong_archive");
	const trial = await run("verify", anchor);
	const { ledger, records } = trial;
	const files = [...ledger.files, ...records.flatMap((r) => (r.receipt ? [r.receipt] : []))];
	const actual = readdirSync(folder).filter(
		(n) => n.endsWith(".reserved.json") || ids.some((id) => n.startsWith(`${id}-`)),
	);
	assert.deepEqual(actual.sort(), files.toSorted(), "unplanned_receipts");
	const prior = await original();
	const bill = costs(ledger);
	const comparison = effects(
		ids,
		records.map(({ caseId, stage, model, inputDigest, row, accepted, check }) => ({
			caseId,
			model,
			stage,
			inputDigest,
			status: row.status,
			decision: row.decision,
			accepted,
			verdict: check?.status ?? null,
			reason: row.reason,
		})),
	);
	for (const cell of comparison.rows) {
		const r = records.find((r) => r.caseId === cell.caseId && r.model === cell.model && r.stage === cell.stage);
		assert(r && cell.after === (r.display?.explanation != null), "delivery_mismatch");
	}
	const { results, blind } = rescore(trial, prior);
	const paired = pairedLocations(results);
	const engineering = historical(trial, prior);
	const save = (file: string, raw: string) => {
		if (mode === "archive") storeOnce(folder, file, raw);
		assert.equal(hash(read(file)), hash(raw), file);
		files.push(file);
	};
	save("blind-review.jsonl", lines(blind));
	save(
		"delivery.jsonl",
		lines(
			records.map(({ model, caseId, stage, display, row }) => ({
				model,
				caseId,
				stage,
				status: row.status,
				display,
			})),
		),
	);
	for (const [name, value] of Object.entries({ results, paired, engineering, effects: comparison, costs: bill })) {
		save(`${name}.json`, `${JSON.stringify(value, null, 2)}\n`);
	}
	files.push("static.jsonl", "predictions.jsonl", "plan.json", "protocol.md", "tariff.json");
	const manifest = {
		anchor,
		previous: prior.digest,
		code: Object.fromEntries(
			["audit.ts", "costs.ts"].map((n) => [n, hash(readFileSync(join(import.meta.dirname, n)))]),
		),
		files: Object.fromEntries(files.sort().map((n) => [n, hash(read(n))])),
	};
	const raw = `${JSON.stringify(manifest, null, 2)}\n`;
	if (mode === "archive") storeOnce(folder, "checksums.json", raw);
	assert.equal(hash(read("checksums.json")), hash(raw), "manifest_drift");
	return { checksum: hash(raw), bill, comparison, results, paired, engineering, blind };
}

// Compare already-scored positions, never reclassify a partial case as a complete positive.
function pairedLocations([flash, glm]: ReturnType<typeof rescore>["results"]) {
	assert(flash.model === "flash" && glm.model === "glm");
	return (
		[
			["C", "call"],
			["E", "call"],
			["E", "diagnostic"],
		] as const
	).map(([group, kind]) => {
		const rows = ids.map((caseId) => {
			const observation = (m: typeof flash) => {
				const row = m.rows.find((r) => r.group === group && r.caseId === caseId);
				const match = row?.locations.find((l) => l.kind === kind);
				assert(row && match);
				return {
					status: row.status,
					decision: row.decision,
					top3: match.top3,
					known: match.knownTop,
					complete: match.complete,
				};
			};
			const base = observation(flash),
				next = observation(glm);
			assert(base.complete === next.complete && (base.top3 === null) === (next.top3 === null));
			const changed = (a: typeof base, b: typeof base) =>
				a.known.filter((s) => !b.known.some((t) => s.file === t.file && s.line === t.line));
			return {
				caseId,
				flash: base,
				glm: next,
				delta: base.top3 === null ? null : Number(next.top3) - Number(base.top3),
				gained: changed(next, base),
				lost: changed(base, next),
			};
		});
		const summarize = (groupRows: typeof rows) => ({
			cases: groupRows.length,
			eligible: groupRows.filter((r) => r.delta !== null).length,
			wins: groupRows.filter((r) => r.delta === 1).length,
			ties: groupRows.filter((r) => r.delta === 0).length,
			losses: groupRows.filter((r) => r.delta === -1).length,
			partialGained: groupRows.filter((r) => !r.flash.complete).flatMap((r) => r.gained).length,
			partialLost: groupRows.filter((r) => !r.flash.complete).flatMap((r) => r.lost).length,
		});
		return {
			group,
			kind,
			rows,
			planned: summarize(rows),
			completed: summarize(rows.filter((r) => r.flash.status === "completed" && r.glm.status === "completed")),
		};
	});
}

function rescore({ cases, pub, records }: Run, prior: Awaited<ReturnType<typeof original>>) {
	const labels: Label[] = safeRead(dir, "labels.jsonl")
		.trimEnd()
		.split("\n")
		.map((l) => JSON.parse(l));
	const old: Prediction[] = safeRead(repair, "arms.jsonl")
		.trimEnd()
		.split("\n")
		.map((l) => JSON.parse(l));
	const inputs = cases.map((c) => c.info);
	for (const [i, { publication }] of pub.entries()) {
		const label = labels[i];
		assert(label.caseId === inputs[i].caseId && !label.independent);
		if (publication.logs.every((l) => l.exit === 0 && l.error === null)) {
			label.evidence.push({
				check: publication.check,
				decisions: ["passed"],
				sites: label.sites.filter((s) => s.kind === "call"),
			});
		}
	}
	const all = [...old, ...cases.map((c) => c.rows[3])];
	const previous = score(inputs, all, labels);
	const archive = JSON.parse(safeRead(repair, "results.json"));
	assert.deepEqual(previous.rows, archive.rows, "row_drift");
	assert.deepEqual(previous.groups, prior.groups, "score_drift");
	const fixed = all.filter((p) => p.group !== "C" && p.group !== "E");
	const results = models.map((model) => {
		const answers = records.filter((r) => r.model === model);
		const { groups, rows, pairs, blind } = score(inputs, [...fixed, ...answers.map((a) => a.row)], labels);
		const projected = answers.map((a) => {
			const row = rows.find((r) => r.caseId === a.caseId && r.group === a.row.group);
			assert(row);
			const id = digest([anchor, a.model, a.caseId, a.stage]).slice(0, 20);
			const review = blind.find((b) => b.id === row.reviewId);
			assert.equal(!!review, !!a.choice);
			return {
				id,
				caseId: a.caseId,
				stage: a.stage,
				decision: row.decision,
				top: row.top,
				known: row.locations.flatMap((l) => l.knownTop),
				issues: row.issues,
				review: review ? { ...review, id, explanation: a.choice?.explanation } : null,
			};
		});
		return { model, groups, rows, pairs, projected };
	});
	const blind = results
		.flatMap((r) => r.projected.flatMap((p) => (p.review ? [p.review] : [])))
		.sort((a, b) => a.id.localeCompare(b.id));
	assert.equal(new Set(blind.map((b) => b.id)).size, blind.length);
	return { results, blind };
}

function historical({ cases, pub }: Run, prior: Awaited<ReturnType<typeof original>>) {
	return cases.flatMap((item, i) =>
		stages.map((stage) => {
			const previous = prior.comparison[i];
			assert.equal(previous.caseId, item.info.caseId);
			const choice = stage === "static" ? previous.raw.final : previous.raw.explain;
			assert(choice);
			const { accepted, check, display, verified } = deliver(
				item,
				shared(item),
				choice,
				stage === "static" ? undefined : pub[i].publication.logs,
			);
			const before = stage === "static" ? previous.final : previous.explain;
			assert.equal(verified.decision, before.decision);
			assert.equal(verified.reason, before.reason);
			return {
				caseId: item.info.caseId,
				stage,
				decision: verified.decision,
				before: accepted,
				after: display.explanation !== null,
				original: choice.explanation,
				check,
			};
		}),
	);
}
if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), ["archive"]);
	const result = await audit("archive");
	console.log(result.checksum, result.bill.all);
}
