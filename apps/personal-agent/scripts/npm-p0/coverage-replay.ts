// Seal a separate regression, never modifying the frozen C8–C10 comparisons or any release labels.
import assert from "node:assert/strict";
import { join } from "node:path";
import { safeRead } from "../../src/tools/project.ts";
import { storeOnce } from "./ab-session.ts";
import { dir } from "./close-paired.ts";
import { base } from "./inputs.ts";
import { grants, hash, retest } from "./projects.ts";
import { replay } from "./recompute.ts";
import { coverageHistory } from "./semantic-coverage.ts";
import { compareSemantics } from "./semantic-recheck.ts";
import { checksums } from "./static.ts";

/** Replay both fixed submissions with the original usage queries and preserve the no-proposal control. */
export async function setupComparison() {
	const baseline = safeRead(join(base, "semantic-recheck"), "comparison.json");
	const digest = hash(baseline);
	assert.equal(digest, "b69357fb19b9f19c2b870eb9e5d7b4bc25322ecf91b732eca7a0999195c9dcf2");
	const previous = await compareSemantics();
	assert.deepEqual(previous, JSON.parse(baseline), "setup_baseline_mismatch");
	const runs = [];
	for (const frozen of [previous.prior, previous.current]) {
		runs.push(await pairSetup(frozen, frozen.arms.c10, frozen.empty, "coverage"));
	}
	return {
		baseline: digest,
		grant: previous.grant,
		source: previous.current.notes,
		projectSnapshotRef: previous.current.projectSnapshotRef,
		runs,
	};
}

type Prior = Awaited<ReturnType<typeof compareSemantics>>["prior"];

/** Recheck the original submission and compare to its already replayed baseline, including the empty control. */
export async function pairSetup(
	frozen: Pick<Prior, "id" | "proposal" | "findings">,
	before: Prior["empty"],
	control: Prior["empty"],
	mode: "coverage" | "binding" | "disputes",
) {
	const archive = frozen.id === retest.analysisId ? join(base, retest.archive) : join(dir, "retry");
	const { status, findings, matrix, revised } = await replay(archive, frozen.id, grants, mode);
	assert(status === "matched" && matrix && revised && findings);
	assert.equal(matrix.proposal, frozen.proposal);
	assert.deepEqual(findings, frozen.findings);
	if (mode === "coverage") {
		assert.deepEqual(matrix.arms.c10, before);
		assert.deepEqual(matrix.empty, control);
	}
	const after = revised.arm;
	assert.equal(after.decisions.length, findings.length);
	assert.equal(revised.empty.decisions.length, 0);
	const counts = [before, after].map((arm) => ({
		version: arm.version,
		proposals: arm.decisions.length,
		accepted: arm.decisions.filter((d) => d.kind === "accepted").length,
		independent: arm.independent ? arm.changes.length : 0,
		pathVerified: arm.changes.filter((c) => c.evidenceLevel === "path_verified").length,
		locations: arm.usage.imports.length,
		impact: arm.impact.kind,
	}));
	return {
		id: frozen.id,
		proposal: frozen.proposal,
		originalReplay: status,
		findings,
		counts,
		before,
		after,
		empty: { before: control, after: revised.empty },
	};
}

async function main() {
	const [action, ...extra] = process.argv.slice(2);
	assert(!extra.length && (action === "seal" || action === "replay"), "expected_seal_or_replay");
	const out = join(base, "semantic-coverage");
	const { audit, rows, ...summary } = coverageHistory();
	const setup = await setupComparison();
	const files = { "summary.json": summary, "audit.json": audit, "rows.json": rows, "setup-go.json": setup };
	const inputs = ["review-first.json", "review-second.json", "first-pass.json"];
	const names = [...inputs, ...Object.keys(files)];
	if (action === "seal") {
		for (const [name, data] of Object.entries(files)) storeOnce(out, name, `${JSON.stringify(data, null, 2)}\n`);
		storeOnce(out, "checksums.json", `${JSON.stringify(checksums(out, names), null, 2)}\n`);
	}
	assert.deepEqual(checksums(out, names), JSON.parse(safeRead(out, "checksums.json")), "digest_mismatch");
	for (const [name, expected] of Object.entries(files))
		assert.deepEqual(JSON.parse(safeRead(out, name)), expected, name);
	console.log(
		JSON.stringify(
			{
				status: "matched",
				newRequests: summary.newRequests,
				overall: summary.overall,
				classification: summary.classification,
				setup: setup.runs.map(({ id, counts }) => ({ id, counts })),
			},
			null,
			2,
		),
	);
}
if (import.meta.main) await main();
