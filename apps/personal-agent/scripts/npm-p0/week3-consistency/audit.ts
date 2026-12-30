// Replay every legacy score first. Developer assessments are joined only after all predictions have been computed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { storeOnce } from "../ab-session.ts";
import { hash } from "../projects.ts";
import { lines } from "../week3/static.ts";
import { models, stages } from "../week3-explain/inputs.ts";
import { replay as legacy } from "../week3-explain/replay.ts";
import { challenge, first, type Samples } from "./challenge.ts";
import { type Assessment, attach, measure } from "./counts.ts";
import { verifyText } from "./evidence.ts";
import { inspect } from "./guard.ts";
import { corpus, folder } from "./source.ts";

const anchor = "46c68251ded02df508cd842ed9dab4869061d89e55bf06c7f42f2db455fa752b";
const firstHash = "043f6ce0467e4d54913a716ef8f87091e0cb9cec1b03bef1a92d5b3417d2af81";
const variants = ["frozen", "previous", "candidate", "revised"] as const;
type History = Awaited<ReturnType<typeof legacy>>;

function evaluate(samples: Samples, history: History) {
	const predictions = samples.map(({ id, caseId, model, stage, item, p, choice, logs, evidence, record, frozen }) => {
		const context = { item, p, choice, logs };
		const initial = inspect(context);
		const revised = verifyText(context);
		const earlier = history.development.rows.find(
			(r) => r.model === model && r.stage === stage && r.caseId === caseId,
		);
		assert(earlier?.review && earlier.frozen === frozen && earlier.accepted === record.accepted);
		assert.deepEqual(initial.prior, earlier.review);
		// The prior archive returns a widened string. Narrow the reverified wire status at this boundary.
		const previous = earlier.review.status;
		assert(previous === "review" || previous === "conflict" || previous === "consistent");
		const verdicts = { frozen, previous, candidate: initial.status, revised: revised.status } as const;
		const show = record.accepted && revised.status === "consistent";
		const display = {
			id,
			caseId,
			model,
			stage,
			decision: record.row.decision,
			host: earlier.summary,
			modelExplanation: show ? choice.explanation : null,
			reason: record.accepted ? revised.status : "structural",
		};
		return {
			id,
			caseId,
			model,
			stage,
			receipt: record.receipt,
			accepted: record.accepted,
			structural: record.row.reason,
			raw: { decision: choice.decision, cause: choice.cause, check: choice.check, ids: choice.ids },
			explanation: choice.explanation,
			evidence,
			verdicts,
			firstCheck: record.check,
			candidate: initial.findings,
			revised,
			display,
		};
	});
	const notes: Assessment[] = safeRead(folder, "assessments.jsonl")
		.trimEnd()
		.split("\n")
		.map((l) => JSON.parse(l));
	const rows = attach(predictions, notes);
	const scores = variants.map((variant) => {
		const cells = rows.map(({ id, model, stage, assessment, accepted, verdicts }) => ({
			id,
			model,
			stage,
			assessment,
			accepted,
			verdict: verdicts[variant],
		}));
		return {
			variant,
			...measure(cells),
			byArm: models.flatMap((model) =>
				stages.map((stage) => ({
					model,
					stage,
					...measure(cells.filter((c) => c.stage === stage && c.model === model)),
				})),
			),
		};
	});
	const report = {
		kind: "development_review",
		reviewed: rows.length,
		independent: { signed: 0, total: 0, accuracy: null },
		additionalRequests: 0,
		additionalMicroCny: 0,
		scores,
	};
	return { rows, report };
}

export async function audit(mode: "archive" | "verify", expected?: string) {
	const read = (file: string) => safeRead(folder, file);
	if (mode === "verify") assert.equal(hash(read("checksums.json")), expected, "wrong_review_seal");
	assert.equal(hash(read("first.json")), firstHash, "challenge_changed");
	const history = await legacy();
	const samples = corpus();
	const initial = first(samples, anchor, "verify");
	const followUp = challenge(samples, verifyText);
	const { rows, report } = evaluate(samples, history);
	const files = ["protocol.md", "assessments.jsonl", "preflight.json", "plan.json", "probes.json", "first.json"];
	const save = (file: string, raw: string) => {
		if (mode === "archive") storeOnce(folder, file, raw);
		assert.equal(hash(read(file)), hash(raw), file);
		files.push(file);
	};
	save("reviews.jsonl", lines(rows));
	save("delivery.jsonl", lines(rows.map((r) => r.display)));
	save("metrics.json", `${JSON.stringify(report, null, 2)}\n`);
	save("retested.json", `${JSON.stringify(followUp, null, 2)}\n`);
	const code = ["audit.ts", "counts.ts", "evidence.ts"];
	const manifest = {
		anchor,
		firstHash,
		previous: history.checksum,
		posthoc: history.development.checksum,
		code: Object.fromEntries(code.map((n) => [n, hash(readFileSync(join(import.meta.dirname, n)))])),
		files: Object.fromEntries(files.sort().map((n) => [n, hash(read(n))])),
	};
	const raw = `${JSON.stringify(manifest, null, 2)}\n`;
	if (mode === "archive") storeOnce(folder, "checksums.json", raw);
	assert.equal(hash(read("checksums.json")), hash(raw), "review_manifest_changed");
	return { checksum: hash(raw), initial, followUp, rows, report };
}

if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), ["archive"]);
	const { checksum, initial, followUp, report } = await audit("archive");
	console.log(checksum, initial.passed, followUp.passed, report.reviewed);
}
