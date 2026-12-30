// Reconcile physical requests with the host journal and replay both verifiers on each observed proposal.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Candidate, type VerificationContext, verifyCandidate } from "../../src/agent/verification.ts";
import { replayReviewBudget } from "./final-budget.ts";
import { finalArchive } from "./final-freeze.ts";
import { publicRegression, replayReviewPublic } from "./final-public.ts";
import { replayReviewSynthetic, replaySynthetic } from "./final-synthetic.ts";
import { sha } from "./inputs.ts";
import { batchDigests, reviewRoot, verifyReview } from "./review-freeze.ts";
import { verifyEvidence } from "./score.ts";

type Batch = ReturnType<typeof replayReviewBudget>["batches"][number];
function read(file: string) {
	return JSON.parse(readFileSync(file, "utf8"));
}
function lines(file: string) {
	return readFileSync(file, "utf8")
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
}

function reconcile(root: string, b: Batch, freeze: ReturnType<typeof verifyReview>) {
	const { batch, receipts, ...summary } = b;
	assert(batch === "synthetic" || batch === "public");
	const start = read(join(root, `${batch}-start.json`));
	assert.equal(start.batch, batch);
	assert.equal(start.freeze, freeze.digest);
	assert.deepEqual(start.hashes, batchDigests(batch, root));
	assert.deepEqual(start.hashes, batchDigests(batch));
	const checked = read(join(root, "ledger", batch, "reservation.json")).checkedAt;
	assert(freeze.frozenAt <= checked && checked <= start.preparedAt);
	const turns = lines(join(root, batch, "attempts.jsonl"));
	assert.equal(turns.length, receipts.length);
	let last = start.preparedAt;
	for (const [i, r] of receipts.entries()) {
		const t = turns[i];
		assert(last <= r.time);
		last = r.time;
		assert.equal(r.status, t.httpStatus ?? null);
		assert.equal(r.kind === "timeout", batch === "synthetic" ? t.status === "timeout" : t.reason === "timeout");
		if (r.kind === "settled") assert.deepEqual(r.usage, t.usage);
		if (batch === "synthetic") {
			assert.equal(r.id, t.runId);
			assert.equal(r.attempt, t.number);
			assert.equal(t.delivery, "sent");
			if (r.structured && r.attempt < 4) {
				const prior = turns[i - 1];
				assert.equal(prior.runId, t.runId);
				assert(t.injected.queries > 0 || prior.status === "stop");
			}
		} else {
			assert.equal(r.id, t.id);
			assert.equal(r.bodySha256, t.bodySha256);
		}
	}
	return {
		...summary,
		batch,
		start: start.preparedAt,
		last,
		timeouts: receipts.filter((r) => r.kind === "timeout").length,
		structured: receipts.filter((r) => r.structured).length,
		early: receipts.filter((r) => batch === "synthetic" && r.structured && r.attempt < 4).map((r) => r.id),
	};
}

type Fixture = {
	id: string;
	packageName: string;
	targetVersion: string;
	release: VerificationContext["releases"][number]["release"];
	lock: { packages: Record<string, { version: string }> };
};
type Label = { id: string; exportName: string; importPath: string | null };
function attribution(root: string) {
	const fixtures: Fixture[] = read(join(root, "synthetic-input/inputs.json"));
	const labels: Label[] = read(join(root, "synthetic-input/labels.json"));
	const requests = lines(join(root, "synthetic/attempts.jsonl"));
	const observations = lines(join(root, "synthetic/observations.jsonl"));
	// Isolate the upstream step. Missing usage queries in this projection cannot count as a host rejection.
	return observations.map((row) => {
		const fixture = fixtures.find((x) => x.id === row.caseId);
		const label = labels.find((x) => x.id === row.caseId);
		assert(fixture && label);
		const { packageName, targetVersion, release } = fixture;
		const ctx: VerificationContext = {
			packageName,
			targetVersion,
			installedVersion: fixture.lock.packages[`node_modules/${packageName}`].version,
			repository: release.repository,
			queries: [],
			releases: [{ ref: "r1", version: targetVersion, release, snapshotRef: sha(JSON.stringify(release)) }],
		};
		const candidate: Candidate | null = row.candidate?.kind === "ok" ? row.candidate.value : null;
		const retained = (version: "clauses-3" | "clauses-4") =>
			candidate
				? verifyCandidate(candidate, ctx, version).changes.some(
						(c) =>
							c.changeType === "removal" &&
							c.evidenceLevel !== "insufficient" &&
							c.exportName === label.exportName &&
							(c.evidenceLevel === "path_verified" ? c.importPath : null) === label.importPath,
					)
				: null;
		return {
			id: row.id,
			status: row.status,
			reason: row.reason,
			issues: row.verification.issues,
			parsed: candidate !== null,
			before: retained("clauses-3"),
			after: retained("clauses-4"),
			drafts:
				requests.filter((t) => t.runId === row.id && t.status === "stop").length -
				(candidate || row.candidate?.kind === "invalid" ? 1 : 0),
		};
	});
}

/** Verify the new independent sample, the old regression and the full cumulative cap offline. */
export async function compareReview(root = reviewRoot) {
	const freeze = verifyReview();
	const files = verifyEvidence(root);
	const { batches, ...billing } = replayReviewBudget(root);
	assert.deepEqual(
		batches.map((b) => b.batch),
		["synthetic", "public"],
	);
	const usage = batches.map((b) => reconcile(root, b, freeze));
	assert(usage[0].last <= usage[1].start);
	const synthetic = replayReviewSynthetic(join(root, "synthetic"), join(root, "synthetic-input"));
	assert.equal(synthetic.groups.M0.sent + synthetic.groups.M1.sent, usage[0].requests);
	const releases = await replayReviewPublic(join(root, "public"));
	assert.equal(releases.after.rows.length, usage[1].requests);
	const prior = await publicRegression();
	const previous = replaySynthetic(join(finalArchive, "synthetic"));
	const upstream = attribution(root);
	const tasks = [previous, synthetic].flatMap((set, i) =>
		(["M0", "M1"] as const).map((arm) => {
			const g = set.groups[arm];
			return {
				cohort: i ? "independent" : "historical",
				arm,
				n: g.tasks,
				outputs: g.completed,
				strict: g.strict,
				steps: g.multiStepComplete,
				valid: g.valid,
				invalid: g.invalid,
				unauthorized: g.unauthorized,
				sent: g.sent,
				tokens: g.usage.tokens?.total ?? null,
				ordered: set.marks.filter((m) => m.arm === arm && m.validSequence).length,
				schemaErrors: set.marks.filter((m) => m.arm === arm && m.reason === "invalid_schema").length,
			};
		}),
	);
	return {
		freeze,
		files,
		billing,
		usage,
		tasks,
		upstream,
		synthetic,
		releases,
		regression: { before: prior.before.arms, after: prior.after.arms },
		formalHoldout: "not_run",
	};
}

if (import.meta.main) {
	assert(process.argv.length === 2 || (process.argv.length === 3 && process.argv[2] === "--json"));
	const result = await compareReview();
	if (process.argv[2] === "--json") console.log(JSON.stringify(result, null, 2));
	else {
		console.log("Frozen review, offline", result.freeze, result.files);
		console.table(result.tasks);
		console.table(result.upstream);
		console.log("New public releases, provisional labels, paired on identical responses");
		console.table([...result.releases.before.arms, { ...result.releases.after.arms[2], arm: "C4" }]);
		console.log("Old public regression, C3 and C4");
		console.table([result.regression.before[2], result.regression.after[2]]);
		console.log("Cumulative budget in micro-CNY", result.billing);
	}
}
