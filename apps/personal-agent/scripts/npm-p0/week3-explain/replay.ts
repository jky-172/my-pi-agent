// Reconstruct the four week-three archives in read-only mode. Never open the paid dispatch path.
import assert from "node:assert/strict";
import { audit } from "./audit.ts";
import { posthoc } from "./posthoc.ts";

export const explainDigest = "f5d3ec6ab36eec2e15bcb2f2997a2a9463247ae6bf31a834f86674dfcc53f938";

export async function replay() {
	const sealed = await audit("verify", explainDigest);
	const development = posthoc(sealed.checksum, "verify");
	assert.equal(
		development.checksum,
		"e682b312b2e0587eb0a7e4774860af1491803a839acad7f4ef4a92bf9e74ea22",
		"posthoc_drift",
	);
	return { ...sealed, development };
}

if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), []);
	const { checksum, bill, comparison, results, paired, engineering, development } = await replay();
	console.log("w3-explain-1", checksum);
	console.table(
		comparison.groups.map(
			({ model, stage, planned, attempted, completed, rejected, before, after, conflicts, review }) => ({
				model,
				stage,
				planned,
				attempted,
				completed,
				rejected,
				before,
				after,
				conflicts,
				review,
			}),
		),
	);
	console.table(
		comparison.pairs.map(({ pair, fixed, planned, common, completed, accepted }) => ({
			pair,
			fixed,
			planned: planned.cases,
			common: common.cases,
			completed: completed.cases,
			accepted: accepted.cases,
			beforeNet: planned.before.net,
			afterNet: planned.after.net,
			interaction: planned.interaction,
		})),
	);
	console.table(paired.map(({ group, kind, planned }) => ({ group, kind, ...planned })));
	console.table(
		results.flatMap(({ model, groups }) =>
			groups
				.filter((g) => g.group !== "R")
				.map(({ group, completed, unsupported, top3, impact, explanations }) => {
					const target = group === "A" ? "import" : group === "D" ? "diagnostic" : "call";
					const rate = top3.find((r) => r.kind === target)?.rate;
					return {
						model,
						group,
						completed,
						unsupported,
						target,
						hits: rate?.numerator,
						eligible: rate?.denominator,
						independent: impact.coverage.denominator,
						referenceOK: explanations.withoutIssues,
					};
				}),
		),
	);
	console.table(
		engineering
			.filter((r) => r.before !== r.after)
			.map(({ caseId, stage, before, after, check }) => ({ caseId, stage, before, after, verdict: check.status })),
	);
	console.table([
		...bill.byModel.map(({ stages, ...total }) => ({ ...total, stages: stages.length })),
		{ model: "all", ...bill.all },
	]);
	console.log("Post-hoc development checks only", development.checksum);
	console.table(
		development.rows
			.filter((r) => r.frozen !== r.review?.status)
			.map(({ caseId, model, stage, frozen, review, summary }) => ({
				caseId,
				model,
				stage,
				frozen,
				postHoc: review?.status,
				host: summary.status,
			})),
	);
}
