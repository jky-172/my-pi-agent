// Reproduce C11 before comparing the fixed proposals under C12. No model dispatch or re-annotation.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { safeRead } from "../../src/tools/project.ts";
import { storeOnce } from "./ab-session.ts";
import { pairSetup, setupComparison } from "./coverage-replay.ts";
import { base } from "./inputs.ts";
import { hash } from "./projects.ts";
import { coverageHistory, pairDelta, summarizePair } from "./semantic-coverage.ts";
import { frozenHistory, scoreVerified, verifyRecord } from "./semantic-history.ts";
import { checksums } from "./static.ts";

type Prior = ReturnType<typeof coverageHistory>;
type Cohort = ReturnType<typeof frozenHistory>["cohorts"][number];
type Row = ReturnType<typeof compare>["rows"][number];
type Arm = Row["c11"];
const previous = join(base, "semantic-coverage");
const baselineDigest = "bfc53f2a02abc186a29b5f622b5664f18031c35f8117ef736c2ab315ef655851";

/** Verify the entire historical archive and score the same C12 output against each original review. */
export function bindingHistory(source = frozenHistory()) {
	const prior = coverageHistory(source);
	const { rows: oldRows, audit: oldAudit, ...summary } = prior;
	checkBaseline({ "rows.json": oldRows, "audit.json": oldAudit, "summary.json": summary });
	const old = new Map(oldRows.map((r) => [r.id, r]));
	assert.equal(old.size, oldRows.length);
	const batches = source.cohorts.map((cohort) => compare(cohort, old));
	const rows = batches.flatMap((b) => b.rows);
	assert.deepEqual(
		rows.map((r) => r.id),
		oldRows.map((r) => r.id),
	);
	const overall = summarize(rows, prior.overall);
	// Audit selection depends exclusively on the frozen C11 failures and the previous review.
	const unresolved = oldAudit.filter((a) => a.category === "verifier" && !a.recovered);
	const audit = source.cohorts.flatMap((c, b) => batches[b].rows.flatMap((row, i) => inspect(c, i, row, unresolved)));
	assert.equal(audit.length, overall.c11.fp + unresolved.length);
	return {
		mode: "offline_paired_regression",
		labels: prior.labels,
		newRequests: 0,
		newCostMicroCny: 0,
		manifests: prior.manifests,
		baselineDigest,
		batches: batches.map((batch, i) => {
			const { archive, model, promptVersion } = prior.batches[i];
			return { archive, model, promptVersion, ...summarize(batch.rows, prior.batches[i]) };
		}),
		overall,
		sensitivity: {
			first: summarize(
				batches.flatMap((b) => b.first),
				prior.sensitivity.first,
			),
			second: summarize(
				batches.flatMap((b) => b.second),
				prior.sensitivity.second,
			),
		},
		audit,
		rows,
	};
}

function checkBaseline(files: Record<string, unknown>) {
	const manifest = safeRead(previous, "checksums.json");
	assert.equal(hash(manifest), baselineDigest, "c11_manifest_changed");
	const sums: Record<string, string> = JSON.parse(manifest);
	assert.deepEqual(checksums(previous, Object.keys(sums)), sums, "c11_digest_mismatch");
	for (const [name, result] of Object.entries(files)) {
		assert(sums[name]);
		assert.deepEqual(result, JSON.parse(safeRead(previous, name)), name);
	}
}

function compare(c: Cohort, old: Map<string, Prior["rows"][number]>) {
	const outputs = c.samples.map((s, i) => verifyRecord(s, c.records[i], "clauses-12"));
	const score = (labels: Cohort["rows"]) =>
		labels.map((baseline, i) => {
			const { id, repository, releaseId, status, reason, raw, rawScore, review, negative } = baseline;
			const saved = old.get(id);
			assert(saved && saved.releaseId === releaseId);
			const c11 = scoreVerified(c.samples[i], baseline, saved.c11);
			const c12 = scoreVerified(c.samples[i], baseline, outputs[i]);
			if (labels === c.rows) assert.deepEqual(c11, saved.c11);
			return {
				id,
				repository,
				releaseId,
				status,
				reason,
				raw,
				rawScore,
				review,
				negative,
				c11,
				c12,
				delta: pairDelta(c11, c12),
			};
		});
	return { rows: score(c.rows), first: score(c.first), second: score(c.second) };
}

function summarize(rows: Row[], baseline: Prior["overall"]) {
	const { before, after, delta, ...stats } = summarizePair(
		rows,
		baseline,
		(r) => r.c11,
		(r) => r.c12,
	);
	assert.deepEqual(before, baseline.c11);
	return { ...stats, c11: before, c12: after, delta };
}

// Decisions retain the original proposal index. Accepted predictions omit rejections and thus use a second index.
function outcomes(arm: Arm) {
	let accepted = 0;
	const result = arm.decisions.map((decision) => {
		if (decision.kind === "rejected") return { decision, prediction: null, mark: null };
		const index = accepted++;
		return { decision, prediction: arm.accepted[index], mark: arm.score.marks[index] };
	});
	assert.equal(accepted, arm.accepted.length);
	return result;
}

function inspect(cohort: Cohort, i: number, row: Row, unresolved: Prior["audit"]) {
	const { id, c11, c12, review } = row;
	const before = outcomes(c11);
	const after = outcomes(c12);
	const failures = before.flatMap((entry, proposalIndex) =>
		entry.mark?.result === "fp" ? [{ kind: "false_positive" as const, proposalIndex }] : [],
	);
	const misses = unresolved
		.filter((a) => a.id === id)
		.map(({ proposalIndex, index }) => ({ kind: "false_rejection" as const, proposalIndex, index }));
	if (!failures.length && !misses.length) return [];
	const { packageName, installedVersion, targetVersion, releases } = cohort.samples[i].evidence;
	const { release, snapshotRef } = releases[0];
	const candidate = cohort.records[i].candidate;
	assert(release.rawBody && candidate);
	const lines = release.rawBody.split(/\r\n?|\n/);
	return [...misses, ...failures].map((focus) => {
		const { kind, proposalIndex } = focus;
		const proposal = candidate.changes[proposalIndex];
		const line = lines.indexOf(proposal.evidenceSnippet) + 1;
		assert(line > 0 && line === lines.lastIndexOf(proposal.evidenceSnippet) + 1);
		const targets = review.targets.filter((t) => t.line === line);
		for (const target of targets) {
			assert(cohort.first[i].review.targets.some((t) => isDeepStrictEqual(t, target)));
			assert(cohort.second[i].review.targets.some((t) => isDeepStrictEqual(t, target)));
		}
		const prior = before[proposalIndex];
		const next = after[proposalIndex];
		if (focus.kind === "false_rejection") {
			assert.equal(row.rawScore.marks[proposalIndex].target, focus.index);
			assert(c11.vsRaw.lost.includes(focus.index));
			assert.equal(prior.decision.kind, "rejected");
		} else {
			assert.equal(prior.prediction?.source?.line, line);
			assert.equal(prior.prediction?.quote, proposal.evidenceSnippet.trim().replace(/^(?:[-+*]|\d+\.)\s+/, ""));
		}
		const resolved =
			focus.kind === "false_rejection"
				? next.mark?.target === focus.index && row.delta.gained.includes(focus.index)
				: next.decision.kind === "rejected" && prior.mark !== null && row.delta.removed.includes(prior.mark.index);
		return {
			id,
			kind,
			line,
			packageName,
			installedVersion,
			targetVersion,
			snapshotRef,
			release,
			first: cohort.reviewA[i],
			second: cohort.reviewB[i],
			review,
			targets,
			candidate,
			proposalIndex,
			proposal,
			before: prior,
			after: next,
			resolved,
			decisions: { c11: c11.decisions, c12: c12.decisions },
		};
	});
}

/** Reproduce both earlier setup runs before varying only the verifier for each submission and empty control. */
export async function bindingSetup() {
	const prior = await setupComparison();
	checkBaseline({ "setup-go.json": prior });
	const runs = [];
	for (const frozen of prior.runs) runs.push(await pairSetup(frozen, frozen.after, frozen.empty.after, "binding"));
	return { ...prior, baseline: hash(safeRead(previous, "setup-go.json")), runs };
}

async function main() {
	const [action, ...extra] = process.argv.slice(2);
	assert(
		!extra.length && (action === "preview" || action === "seal" || action === "replay"),
		"expected_preview_seal_or_replay",
	);
	const { audit, rows, ...summary } = bindingHistory();
	const setup = await bindingSetup();
	const out = join(base, "semantic-binding");
	const files = { "summary.json": summary, "audit.json": audit, "rows.json": rows, "setup-go.json": setup };
	const names = Object.keys(files);
	if (action === "seal") {
		mkdirSync(out, { recursive: true });
		for (const [name, data] of Object.entries(files)) storeOnce(out, name, `${JSON.stringify(data, null, 2)}\n`);
		storeOnce(out, "checksums.json", `${JSON.stringify(checksums(out, names), null, 2)}\n`);
	}
	if (action !== "preview") {
		assert.deepEqual(checksums(out, names), JSON.parse(safeRead(out, "checksums.json")), "digest_mismatch");
		for (const [name, expected] of Object.entries(files))
			assert.deepEqual(JSON.parse(safeRead(out, name)), expected, name);
	}
	console.log(
		JSON.stringify(
			{
				status: action === "preview" ? "preview" : "matched",
				newRequests: summary.newRequests,
				overall: summary.overall,
				readers: [summary.sensitivity.first.delta, summary.sensitivity.second.delta],
				audit: audit.map(({ id, line, kind, after, resolved }) => ({
					id,
					line,
					kind,
					decision: after.decision,
					resolved,
				})),
				regressions: rows
					.filter(({ delta: d }) => d.lost.length || d.introduced.length || d.newUnscored.length)
					.map(({ id, delta }) => ({ id, delta })),
				setup: setup.runs.map(({ id, counts }) => ({ id, counts })),
			},
			null,
			2,
		),
	);
}

if (import.meta.main) await main();
