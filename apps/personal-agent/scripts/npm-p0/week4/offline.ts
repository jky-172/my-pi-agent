// Scoring workstation only. Do not open owner ballots until the submitted prediction archive matches both pins.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { digest } from "../week3/cases.ts";
import type { Label } from "../week3/score.ts";
import type { Budget, Input } from "../week3-closeout/plan.ts";
import type { Answer, Evidence } from "../week3-closeout/review.ts";
import { digest as hash, store } from "../week3-closeout/seal.ts";
import { type Frozen, reopen, type Trial } from "./archive.ts";
import { external, verified } from "./custody.ts";
import { batch } from "./identity.ts";
import { evaluate } from "./metrics.ts";

function lines<T>(dir: string, name: string): T[] {
	return readFileSync(join(dir, name), "utf8")
		.trimEnd()
		.split(/\r?\n/)
		.map((s) => JSON.parse(s));
}

export function independent(evidence: Evidence, logs: Trial["execution"]["logs"], read: (ref: string) => Buffer) {
	if (evidence.artifacts.includes(digest(logs))) return false;
	const signatures = new Set(logs.filter((l) => l.text.trim()).map((l) => hash(l.text)));
	// A container digest alone misses the same stdout wrapped in a different receipt.
	for (const r of evidence.rounds) {
		const raw = read(r.log);
		assert.equal(hash(raw), r.log, "private_log");
		const item = JSON.parse(raw.toString());
		assert.equal(hash(item.stdout), item.sha256, "private_text");
		if (signatures.has(item.sha256)) return false;
	}
	return true;
}

function main() {
	const [path, pin, root, folder, staticPin, predictionPin] = process.argv.slice(2);
	assert(pin && root && staticPin && predictionPin, "external_pins");
	const dir = external(path),
		archive = external(folder);
	assert.notEqual(dir, archive, "separate_storage");
	const f: Frozen = JSON.parse(readFileSync(join(archive, "plan.json"), "utf8"));
	assert(f.batch === batch && f.root === root, "wrong_batch");
	const trials = reopen(f, archive, staticPin, predictionPin);
	const ctx = verified(dir, pin, root);
	const budget: Budget = JSON.parse(readFileSync(join(dir, "budget.json"), "utf8"));
	assert.deepEqual(f.budget, budget, "budget");
	const inputs = lines<Input>(dir, "inputs.jsonl");
	const ballots = lines<Answer>(dir, "labels.jsonl");
	const review: { caseId: string; language: string }[] = JSON.parse(readFileSync(join(dir, "review.json"), "utf8"));
	const read = (key: string) => {
		assert.match(key, /^[a-f0-9]{64}$/);
		return readFileSync(join(dir, "blobs", key));
	};
	const start = JSON.parse(readFileSync(join(dir, "freeze.json"), "utf8")).at;
	const labels = trials.map(({ task, execution, static: s }, i): Label => {
		const r = inputs[i];
		assert.deepEqual(
			task,
			{
				caseId: r.caseId,
				input: digest(r),
				sha: r.sha,
				upstream: ctx.queue[i].upstream,
				language: review[i].language,
				source: r.sourceDigest,
				from: r.from,
				to: r.to,
				releases: r.releases,
				packages: digest([r.oldPackage, r.newPackage]),
			},
			"task_projection",
		);
		const a = ballots.find((b) => b.caseId === task.caseId);
		assert(a);
		const raw = read(a.evidence);
		assert.equal(hash(raw), a.evidence, "evidence");
		const proof: Evidence = JSON.parse(raw.toString());
		const supported = independent(proof, execution.logs, read);
		const check = digest(execution.logs);
		const signed = a.sites.filter((v) => v.kind === "diagnostic" || v.kind === "call");
		const diagnostic = signed.filter((v) => v.kind === "diagnostic");
		const basis: Label["evidence"] =
			a.outcome === "regression"
				? [{ check, sites: diagnostic, decisions: ["regression"] }]
				: a.outcome === "passed"
					? [{ check, sites: signed.filter((v) => v.kind === "call"), decisions: ["passed"] }]
					: [];
		assert(
			[...s.attempts, ...execution.attempts].every((e) => e.at >= start && e.at <= Date.now()),
			"before_seal",
		);
		return {
			caseId: a.caseId,
			sites: a.sites,
			complete: a.complete,
			outcome: a.outcome,
			review: "signed",
			independent: supported,
			evidence: basis,
		};
	});
	const report = evaluate(
		f.tasks,
		trials.flatMap((t) => [...t.static.cells, ...t.execution.cells]),
		labels,
		trials.map((t) => t.static.first),
		trials.map((t) => t.static.lookups.length),
	);
	const { blind, ...metrics } = report;
	store(dir, "blind-review.json", JSON.stringify(blind));
	store(dir, "private-results.json", JSON.stringify({ batch, root, staticPin, predictionPin, metrics }));
	console.log({ batch, cases: trials.length, execution: report.execution, pending: blind.length });
}

if (import.meta.main) {
	try {
		main();
	} catch {
		console.error("拒绝评分。请核对封存、原始回执和输出目录。");
		process.exitCode = 1;
	}
}
