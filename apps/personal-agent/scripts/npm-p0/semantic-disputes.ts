// Replay archived proposals first. A second reading of disputed releases never changes the primary labels.
import assert from "node:assert/strict";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { arr, compile, int, obj, oneOf, str } from "@earendil-works/pi-schema";
import semver from "semver";
import { safeRead } from "../../src/tools/project.ts";
import { classification, type Review, scoreClaims } from "../evaluation/claims.ts";
import { agree, parseReview } from "../holdout/reviews.ts";
import type { Item } from "../holdout/select.ts";
import { storeOnce } from "./ab-session.ts";
import { pairSetup } from "./coverage-replay.ts";
import { base } from "./inputs.ts";
import { hash } from "./projects.ts";
import { bindingHistory, bindingSetup } from "./semantic-binding.ts";
import { pairDelta, summarizePair } from "./semantic-coverage.ts";
import { frozenHistory, scoreVerified, verifyRecord } from "./semantic-history.ts";
import { checksums } from "./static.ts";

type Cohort = ReturnType<typeof frozenHistory>["cohorts"][number];
type Original = ReturnType<typeof bindingHistory>["rows"][number];
type Entry = ReturnType<typeof compare>;
type Earlier = { id: string; index: number; category: string; reason: string };
const dir = join(base, "semantic-disputes");
const previous = join(base, "semantic-binding");
const digest = "6f2cd73c50c8918a13fd5013068a0dd2a7c3b2e7d880e9801e79512de922db00";
const inputs = ["reader-c.txt", "reader-d.txt", "findings.json", "first-pass.json"];
const findings = compile(
	arr(
		obj({
			id: str({ minLength: 1 }),
			index: int({ minimum: 0 }),
			line: int({ minimum: 1 }),
			column: int({ minimum: 1 }),
			releaseId: int({ minimum: 1 }),
			proposalIndex: int({ minimum: 0 }),
			category: oneOf(["annotation", "insufficient"]),
			finding: oneOf([
				"erratum",
				"external_effect",
				"export_identity",
				"observable_result",
				"compatibility",
				"public_removal",
				"delivery",
			]),
			reason: str({ pattern: "\\S" }),
			boundary: str({ pattern: "\\S" }),
		}),
	),
);

/** Authenticate C12, preserve the complete historical scoring cohort and compute an isolated sensitivity analysis. */
export async function disputeHistory() {
	const source = frozenHistory();
	const { rows: before, audit: oldAudit, ...prior } = bindingHistory(source);
	const setup = await bindingSetup();
	const manifest = safeRead(previous, "checksums.json");
	assert.equal(hash(manifest), digest);
	const saved = { "summary.json": prior, "audit.json": oldAudit, "rows.json": before, "setup-go.json": setup };
	assert.deepEqual(checksums(previous, Object.keys(saved)), JSON.parse(manifest));
	for (const [name, value] of Object.entries(saved))
		assert.deepEqual(value, JSON.parse(safeRead(previous, name)), name);

	const old = new Map(before.map((r) => [r.id, r]));
	const batches = source.cohorts.map((c) => {
		const samples: Item[] = JSON.parse(safeRead(join(base, "..", c.archive), "inputs.json"));
		assert.equal(samples.length, c.samples.length);
		return c.samples.map((s, i) => {
			const row = old.get(s.id);
			assert(row && row.id === samples[i].id);
			const output = verifyRecord(s, c.records[i], "clauses-13");
			return { c, i, row, item: samples[i], output };
		});
	});
	const records = batches.flat();
	const grouped = batches.map((batch) => batch.map((r) => compare(r, r.row.review)));
	const rows = grouped.flat();
	const overall = summarize(rows);
	const { c11: _old, delta: _earlier, ...archived } = prior.overall;
	const { c13: _new, delta: _current, ...replayed } = overall;
	assert.deepEqual(replayed, archived);
	const audit = reviewLosses(records, rows);
	// Newly lost matches need their own traces. They cannot join the already selected re-read sample.
	const regressions = rows.flatMap(({ id, review, delta, c12, c13 }, n) =>
		delta.lost.map((index) => {
			const { c, i, item } = records[n];
			const hit = c12.score.marks.find((m) => m.target === index && m.result === "tp");
			assert(hit);
			const accepted = c12.decisions.flatMap((d, j) => (d.kind === "accepted" ? [j] : []));
			const proposalIndex = accepted[hit.index];
			const proposal = c.records[i].candidate?.changes[proposalIndex];
			const target = review.targets[index];
			assert(proposal && target);
			assert.deepEqual(item.release, c.samples[i].evidence.releases[0].release);
			assert.equal(proposal.evidenceSnippet, item.release.rawBody.split(/\r\n?|\n/)[target.line - 1]);
			return {
				id,
				index,
				item,
				target,
				proposalIndex,
				proposal,
				first: c.reviewA[i],
				second: c.reviewB[i],
				before: c12.decisions[proposalIndex],
				after: c13.decisions[proposalIndex],
			};
		}),
	);
	const overlay = new Map(audit.map((a) => [a.id, a.reading.consensus]));
	const sensitivity = {
		first: summarize(records.map((r) => compare(r, r.c.first[r.i].review))),
		second: summarize(records.map((r) => compare(r, r.c.second[r.i].review))),
	};
	assert.deepEqual(sensitivity.first.c12, prior.sensitivity.first.c12);
	assert.deepEqual(sensitivity.second.c12, prior.sensitivity.second.c12);
	const scenario = records.map((r, i) => {
		const review = overlay.get(r.row.id);
		return review && !isDeepStrictEqual(review, r.row.review) ? compare(r, review) : rows[i];
	});
	const changed = scenario.filter((r, i) => r !== rows[i]);
	const runs = [];
	for (const frozen of setup.runs) runs.push(await pairSetup(frozen, frozen.after, frozen.empty.after, "disputes"));
	const summary = {
		mode: "offline_dispute_review",
		labels: prior.labels,
		ownerApproved: false,
		spec: "annotation-spec v0.2 draft",
		specSHA256: hash(safeRead(join(base, "../../../../docs"), "annotation-spec.md")),
		rubricSHA256: hash(safeRead(join(base, "../flash-200"), "rubric.md")),
		newRequests: 0,
		newCostMicroCny: 0,
		manifests: prior.manifests,
		baselineDigest: digest,
		overall,
		sensitivity,
		batches: grouped.map((entries, i) => ({
			archive: source.cohorts[i].archive,
			...summarize(entries),
		})),
		candidateOnly: {
			version: "reader-cd-v1",
			basis: "replace_only_reread_releases_unapproved",
			changed: changed.map((r) => r.id),
			...summarize(scenario),
		},
	};
	return {
		summary,
		rows,
		audit,
		regressions,
		changed,
		setup: { ...setup, baseline: hash(safeRead(previous, "setup-go.json")), runs },
	};
}

type Fixed = { c: Cohort; i: number; row: Original; item: Item; output: ReturnType<typeof verifyRecord> };

function compare({ c, i, row, output }: Fixed, review: Review) {
	const { id, repository, releaseId, status, reason, raw } = row;
	const sample = c.samples[i];
	const rawScore = scoreClaims(sample, review, raw);
	const baseline = { rawScore, raw, review };
	const { decisions, accepted, independentSymbols } = row.c12;
	const c12 = scoreVerified(sample, baseline, { decisions, accepted, independentSymbols });
	const c13 = scoreVerified(sample, baseline, output);
	if (review === row.review) {
		assert.deepEqual(rawScore, row.rawScore);
		assert.deepEqual(c12, row.c12);
	}
	const negative = review.complete && !review.targets.length && !review.pending.length;
	return {
		id,
		repository,
		releaseId,
		status,
		reason,
		negative,
		review,
		raw,
		rawScore,
		c12,
		c13,
		delta: pairDelta(c12, c13),
	};
}

function summarize(rows: Entry[]) {
	const sum = (key: "tp" | "fp" | "fn" | "unscored") => rows.reduce((n, r) => n + r.rawScore[key], 0);
	const failures = rows
		.filter((r) => r.status !== "completed")
		.map(({ id, status, reason }) => ({ id, status, reason }));
	const baseline = {
		inputs: rows.length,
		completed: rows.length - failures.length,
		failures,
		targets: rows.reduce((n, r) => n + r.review.targets.length, 0),
		negatives: rows.filter((r) => r.negative).length,
		pendingLines: rows.reduce((n, r) => n + r.review.pending.length, 0),
		raw: {
			proposals: rows.reduce((n, r) => n + r.raw.length, 0),
			...classification(sum("tp"), sum("fp"), sum("fn")),
			unscored: sum("unscored"),
			falseAlarms: rows.filter((r) => r.negative && r.rawScore.fp > 0).length,
		},
	};
	assert.equal(baseline.raw.tp + baseline.raw.fn, baseline.targets);
	assert.equal(baseline.raw.tp + baseline.raw.fp + baseline.raw.unscored, baseline.raw.proposals);
	const { before, after, ...other } = summarizePair(
		rows,
		baseline,
		(r) => r.c12,
		(r) => r.c13,
	);
	return { ...other, c12: before, c13: after };
}

// Select only the pre-existing losses, never by the output of the new verifier.
function reviewLosses(records: Fixed[], rows: Entry[]) {
	const historical: Earlier[] = JSON.parse(safeRead(join(base, "semantic-coverage"), "audit.json"));
	const losses = records.flatMap(({ c, i, row, item }, n) =>
		row.c12.vsRaw.lost.map((index) => {
			const target = row.review.targets[index];
			const mark = row.rawScore.marks.find((m) => m.result === "tp" && m.target === index);
			const candidate = c.records[i].candidate;
			assert(mark && candidate && target);
			const proposal = candidate.changes[mark.index];
			const snapshot = c.samples[i].evidence.releases[0];
			assert.deepEqual(item.release, snapshot.release);
			assert.equal(item.installedVersion, c.samples[i].evidence.installedVersion);
			assert.equal(item.targetVersion, snapshot.version);
			assert.equal(item.packageName, c.samples[i].evidence.packageName);
			assert.equal(item.repository, item.release.repository);
			assert.equal(item.release.releaseId, target.releaseId);
			assert(semver.lt(item.installedVersion, item.targetVersion));
			assert([item.targetVersion, `v${item.targetVersion}`].includes(item.release.tagName));
			assert.equal(item.provenance.bodyHash, hash(item.release.rawBody));
			const line = item.release.rawBody.split(/\r\n?|\n/)[target.line - 1];
			assert.equal(proposal.evidenceSnippet, line);
			assert.equal(line.indexOf(line.trim().replace(/^(?:[-*+]|\d+\.)\s+/, "")) + 1, target.column);
			assert.equal(proposal.releaseId, target.releaseId);
			assert.equal(proposal.evidenceRef, snapshot.ref);
			assert.equal(proposal.exportName, target.exportName);
			assert.equal(proposal.importPath, target.importPath);
			assert.equal(proposal.changeType, target.changeType);
			assert.equal(row.c12.decisions[mark.index].kind, "rejected");
			const first = c.reviewA[i],
				second = c.reviewB[i];
			assert.deepEqual(agree(parseReview(item, first), parseReview(item, second)), row.review);
			const old = historical.filter((h) => h.id === row.id && h.index === index);
			assert.equal(old.length, 1);
			return {
				id: row.id,
				index,
				item,
				snapshotRef: snapshot.snapshotRef,
				target,
				first,
				second,
				consensus: row.review,
				candidate,
				proposalIndex: mark.index,
				proposal,
				priorCategory: old[0].category,
				priorReason: old[0].reason,
				c12: row.c12.decisions[mark.index],
				c13: rows[n].c13.decisions[mark.index],
			};
		}),
	);
	const items = new Map(losses.map((l) => [l.id, l.item]));
	const readers = inputs.slice(0, 2).map((name) => readOpinions(items, safeRead(dir, name)));
	const notes = bindFindings(losses, JSON.parse(safeRead(dir, inputs[2])));
	return losses.map((loss, i) => {
		const [c, d] = readers.map((reader) => reader.get(loss.id));
		assert(c && d);
		const consensus = agree(c.review, d.review);
		const { target } = loss;
		const matches = consensus.targets.some((t) => isDeepStrictEqual(t, target));
		const pending = consensus.pending.some((t) => t.line === target.line);
		const excluded = !pending && !consensus.targets.some((t) => t.line === target.line);
		assert.equal(notes[i].finding === "erratum", excluded, "unconfirmed_erratum");
		return {
			...loss,
			reading: { c, d, consensus, matches, pending, excluded },
			finding: notes[i],
			ownerApproved: false,
		};
	});
}

/** Validate a complete unordered set of independent, release-level AI opinions using the original syntax. */
export function readOpinions(items: Map<string, Item>, text: string) {
	const result = new Map<string, { text: string; review: Review }>();
	for (const row of text.trim().split(/\r?\n/)) {
		const [id] = row.split(/\s+/);
		const item = items.get(id);
		assert(item && !result.has(id), "unknown_or_duplicate_release");
		result.set(id, { text: row, review: parseReview(item, row) });
	}
	assert.equal(result.size, items.size, "missing_release");
	return result;
}

type Loss = {
	id: string;
	index: number;
	proposalIndex: number;
	target: { releaseId: number; line: number; column: number };
	priorCategory: string;
};

/** Bind each opinion to a distinct proposal, release, coordinate and original target index. */
export function bindFindings(losses: Loss[], data: unknown) {
	assert(findings.check(data), "invalid_findings");
	const unused = new Set(data);
	const result = losses.map(({ id, index, proposalIndex, target, priorCategory }) => {
		const matches = data.filter((f) => f.id === id && f.index === index);
		assert.equal(matches.length, 1, "missing_or_duplicate_target");
		const [note] = matches;
		assert(unused.delete(note), "duplicate_loss");
		assert(
			note.releaseId === target.releaseId &&
				note.column === target.column &&
				note.line === target.line &&
				note.proposalIndex === proposalIndex &&
				note.category === priorCategory,
			"target_changed",
		);
		return note;
	});
	assert.equal(unused.size, 0, "unexpected_target");
	return result;
}

async function main() {
	const [action, ...extra] = process.argv.slice(2);
	assert(!extra.length && (action === "seal" || action === "replay" || action === "preview"));
	const { summary, rows, audit, regressions, changed, setup } = await disputeHistory();
	const files = {
		"summary.json": summary,
		"rows.json": rows,
		"audit.json": audit,
		"regressions.json": regressions,
		"candidate-delta.json": changed,
		"setup-go.json": setup,
	};
	const names = [...inputs, ...Object.keys(files)];
	if (action === "seal") {
		for (const [name, value] of Object.entries(files)) storeOnce(dir, name, `${JSON.stringify(value, null, 2)}\n`);
		storeOnce(dir, "checksums.json", `${JSON.stringify(checksums(dir, names), null, 2)}\n`);
	}
	if (action !== "preview") {
		assert.deepEqual(checksums(dir, names), JSON.parse(safeRead(dir, "checksums.json")), "digest_mismatch");
		for (const [name, value] of Object.entries(files)) assert.deepEqual(JSON.parse(safeRead(dir, name)), value, name);
	}
	console.log(
		JSON.stringify(
			{
				status: action === "preview" ? "preview" : "matched",
				newRequests: summary.newRequests,
				overall: summary.overall,
				candidateOnly: summary.candidateOnly,
				review: audit.map((a) => [a.id, a.finding.finding, a.reading.matches, a.c12.reason, a.c13.reason]),
				differences: rows
					.filter((r) => !isDeepStrictEqual(r.c12, r.c13))
					.map(({ id, delta, c12, c13 }) => ({
						id,
						delta,
						before: c12.decisions,
						after: c13.decisions,
					})),
				setup: setup.runs.map(({ id, counts }) => ({ id, counts })),
			},
			null,
			2,
		),
	);
}
if (import.meta.main) await main();
