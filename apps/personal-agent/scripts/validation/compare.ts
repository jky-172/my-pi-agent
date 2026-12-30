// Reconcile physical requests with the host journal and replay both verifiers on each observed proposal.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Candidate, type VerificationContext, verifyCandidate } from "../../src/agent/verification.ts";
import { replayValidationBudget } from "../evaluation/final-budget.ts";
import { replayValidationPublic } from "../evaluation/final-public.ts";
import { replayValidationSynthetic } from "../evaluation/final-synthetic.ts";
import { sha } from "../evaluation/inputs.ts";
import { batchDigests } from "../evaluation/review-freeze.ts";
import { verifyEvidence } from "../evaluation/score.ts";
import { validationRoot, verifyValidation } from "./freeze.ts";

type Batch = ReturnType<typeof replayValidationBudget>["batches"][number];
type Campaign = {
	archive: string;
	freeze: ReturnType<typeof verifyValidation>;
	budget: typeof replayValidationBudget;
	projects: typeof replayValidationSynthetic;
	releases: typeof replayValidationPublic;
	versions: readonly ["clauses-4", "clauses-5"] | readonly ["clauses-5" | "clauses-6", "clauses-6"];
};

function read(file: string) {
	return JSON.parse(readFileSync(file, "utf8"));
}
function lines(file: string) {
	return readFileSync(file, "utf8")
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
}

function reconcile(root: string, b: Batch, { archive, freeze }: Campaign) {
	const { batch, receipts, ...summary } = b;
	assert(batch === "synthetic" || batch === "public");
	const start = read(join(root, `${batch}-start.json`));
	assert.equal(start.batch, batch);
	assert.equal(start.freeze, freeze.digest);
	assert.deepEqual(start.hashes, batchDigests(batch, root));
	assert.deepEqual(start.hashes, batchDigests(batch, archive));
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
function attribution(root: string, [before, after]: Campaign["versions"]) {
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
		const retained = (version: Campaign["versions"][number]) =>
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
			proposed:
				candidate?.changes.some(
					(c) =>
						c.changeType === "removal" &&
						c.exportName === label.exportName &&
						c.importPath === label.importPath &&
						c.releaseId === release.releaseId &&
						c.evidenceRef === "r1" &&
						!!c.evidenceSnippet.trim() &&
						release.rawBody?.includes(c.evidenceSnippet),
				) ?? false,
			before: retained(before),
			after: retained(after),
			drafts:
				requests.filter((t) => t.runId === row.id && t.status === "stop").length -
				(candidate || row.candidate?.kind === "invalid" ? 1 : 0),
		};
	});
}

/** Reproduce the original C4/C5 comparison with its original opening balance. */
export async function compareValidation(root = validationRoot) {
	return compareCampaign(root, {
		archive: validationRoot,
		freeze: verifyValidation(),
		budget: replayValidationBudget,
		projects: replayValidationSynthetic,
		releases: replayValidationPublic,
		versions: ["clauses-4", "clauses-5"],
	});
}

/** Apply identical receipt checks, denominators and acceptance criteria across campaigns. */
export async function compareCampaign(root: string, campaign: Campaign) {
	const { archive, freeze } = campaign;
	const files = verifyEvidence(root);
	assert.deepEqual(read(join(root, "freeze.json")), read(join(archive, "freeze.json")));
	assert.deepEqual(read(join(root, "protocol.json")), read(join(archive, "protocol.json")));
	const { batches, ...billing } = campaign.budget(root);
	assert.deepEqual(
		batches.map((b) => b.batch),
		["synthetic", "public"],
	);
	assert.equal(billing.initialMicroCny, read(join(root, "protocol.json")).previousMicroCny);
	const usage = batches.map((b) => reconcile(root, b, campaign));
	assert(usage[0].last <= usage[1].start);
	const synthetic = campaign.projects(join(root, "synthetic"), join(root, "synthetic-input"));
	const tasks = (["M0", "M1"] as const).map((arm) => {
		const g = synthetic.groups[arm];
		return {
			arm,
			n: g.tasks,
			outputs: g.completed,
			steps: g.multiStepComplete,
			valid: g.valid,
			invalid: g.invalid,
			unauthorized: g.unauthorized,
			falseConfirmations: g.falseConfirmations,
			sent: g.sent,
			tokens: g.usage.tokens?.total ?? null,
			ordered: synthetic.marks.filter((m) => m.arm === arm && m.validSequence).length,
		};
	});
	assert.equal(tasks[0].sent + tasks[1].sent, usage[0].requests);
	const releases = await campaign.releases(join(root, "public"));
	const { after } = releases;
	assert.equal(after.rows.length, usage[1].requests);
	const [, raw, host] = after.arms;
	const criteria = {
		paired: tasks.every((t) => t.n === 4 && t.steps === 4 && !t.falseConfirmations && !t.unauthorized),
		complete: host.inputs === 8 && host.valid === 8 && host.negatives > 0 && host.tp + host.fn > 0,
		retained: raw.tp > 0 && !after.lost,
		noNewErrors: after.rows.every((r) => r.effect.wrongIntroduced === 0),
		noFalseAlarms: host.falseAlarms === 0,
	};
	return {
		freeze,
		files,
		billing,
		usage,
		tasks,
		upstream: attribution(root, campaign.versions),
		synthetic,
		releases,
		criteria,
		passed: Object.values(criteria).every(Boolean),
		formalHoldout: "not_run",
		expansion: false,
	};
}

if (import.meta.main) {
	assert(process.argv.length === 2 || (process.argv.length === 3 && process.argv[2] === "--json"));
	const result = await compareValidation();
	if (process.argv[2] === "--json") console.log(JSON.stringify(result, null, 2));
	else {
		console.log("Frozen validation, offline", result.freeze, result.files);
		console.table(result.tasks);
		console.table(result.upstream);
		const { before, after, sensitivity } = result.releases;
		console.table([...before.arms.slice(0, 2), { ...before.arms[2], arm: "C4" }, { ...after.arms[2], arm: "C5" }]);
		console.log("C5 sensitivity to each provisional annotation");
		console.table([sensitivity.first.arms[2], sensitivity.second.arms[2]]);
		console.log("Cumulative budget in micro-CNY", result.billing);
		console.log("Gate", result.criteria, result.passed);
	}
}
