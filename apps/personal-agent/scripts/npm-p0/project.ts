// Run from the repository root with Node's source condition. No user-supplied URL, path or provider.
import assert from "node:assert/strict";
import { join } from "node:path";
import { safeRead } from "../../src/tools/project.ts";
import { AnalysisError } from "../../src/tools/protocol.ts";
import { allowedProjects, authorize, buildPlans, freezePlans, archive as paired } from "./ab-plan.ts";
import { replayBatch } from "./ab-replay.ts";
import { report } from "./ab-result.ts";
import { drive, localWorker, validateLog } from "./ab-session.ts";
import { online } from "./close-online.ts";
import { executeTask, prepareTask } from "./close-paired.ts";
import { closeout } from "./close-replay.ts";
import { compareClients, retestReview } from "./comparison.ts";
import { collect } from "./inputs.ts";
import { requestReport } from "./project-report.ts";
import { grants, retest } from "./projects.ts";
import { proof } from "./proof.ts";
import { replay } from "./recompute.ts";
import { run } from "./session.ts";
import { seal } from "./static.ts";

const app = join(import.meta.dirname, "../..");
const root = join(app, ".artifacts/npm-p0");
const [command, id, projectId, mode, ...rest] = process.argv.slice(2);
const folder = id === retest.analysisId ? retest.archive : "days-3-5";
const archive = join(app, "experiments/npm-p0", folder);
try {
	assert(rest.length === 0 && id);
	if (id === "proof-v1" && command === "replay" && !projectId && !mode) {
		const results = [];
		for (const name of ["js-wacz", "setup-go", "setup-python"])
			results.push(await proof(root, `proof-${name}`, allowedProjects, command));
		console.log(JSON.stringify(results, null, 2));
	} else if (id.startsWith("proof-") && (command === "analyze" || command === "resume" || command === "replay")) {
		console.log(JSON.stringify(await proof(root, id, allowedProjects, command, projectId, mode), null, 2));
	} else if (id === "close-v1" && (command === "seal" || command === "replay") && !projectId && !mode) {
		console.log(JSON.stringify(await closeout(command), null, 2));
	} else if (id.startsWith("close-") || id === "flight-js-wacz") {
		const { grant } = authorize(id, allowedProjects);
		assert(id !== "flight-js-wacz" || command === "resume", "recovery_only");
		assert(
			command === "analyze"
				? projectId === grant.projectId && mode === "isolated"
				: command === "resume" && !projectId && !mode,
			"request_conflict",
		);
		const p = await prepareTask(id);
		if (grant.projectId === "setup-go") console.log(await online(p, command === "analyze"));
		const result = await executeTask(p, command === "analyze");
		console.log(JSON.stringify(result, null, 2));
		if (result.held) process.exitCode = 1;
	} else if (id === "ab-v1" && (command === "replay" || command === "seal") && !projectId && !mode) {
		console.log(
			JSON.stringify(await replayBatch(paired, allowedProjects, command === "seal" ? "seal" : "verify"), null, 2),
		);
	} else if (id.startsWith("ab-") && (command === "analyze" || command === "resume")) {
		const { grant } = authorize(id, allowedProjects);
		assert(
			command === "analyze" ? projectId === grant.projectId && mode === "isolated" : !projectId && !mode,
			"request_conflict",
		);
		const plans = await buildPlans(paired, allowedProjects);
		assert.deepEqual(
			JSON.parse(safeRead(paired, "manifest.json")),
			plans.map((p) => p.prediction),
			"prediction_changed",
		);
		const p = plans.find((item) => item.prediction.task === id);
		assert(p);
		const result = await drive({
			root,
			dir: paired,
			task: id,
			allowed: allowedProjects,
			endpoint: localWorker,
			start: command === "analyze",
			validate: (r) => validateLog(p, r),
			report: (rows) => report(p, rows),
		});
		console.log(JSON.stringify(result, null, 2));
		if (result.held) process.exitCode = 1;
	} else if (command === "freeze" && id === "ab-v1" && !projectId && !mode) {
		console.log(await freezePlans(paired, allowedProjects));
	} else if (
		command === "review-retest" &&
		!projectId &&
		!mode &&
		(id === "simulate" || id === "live" || id === "verify")
	) {
		const base = join(app, "experiments/npm-p0");
		console.log(
			JSON.stringify(
				await retestReview(root, join(base, "days-6-8"), join(base, "tool-recovery"), grants, id),
				null,
				2,
			),
		);
	} else if (
		command === "review-api" &&
		!mode &&
		(projectId === "verify" || projectId === "faux" || projectId === "live")
	) {
		assert.match(id, /^[a-z][a-z0-9-]{0,47}$/);
		console.log(
			JSON.stringify(
				await compareClients(root, join(app, "experiments/npm-p0", "days-6-8"), id, grants, projectId),
				null,
				2,
			),
		);
	} else if (command === "scan-api" && !projectId && !mode) {
		assert.match(id, /^[a-z][a-z0-9-]{0,47}$/);
		await seal(join(root, `api-${id}`), join(app, "experiments/npm-p0", "days-6-8"), id, grants);
	} else if (command === "collect-api" && !projectId && !mode) {
		assert.match(id, /^[a-z][a-z0-9-]{0,47}$/);
		await collect(join(root, `api-${id}`), grants, fetch);
	} else if ((command === "replay" || command === "compare") && !projectId && !mode) {
		const result =
			command === "compare"
				? await replay(archive, id, grants, "compare")
				: await requestReport(archive, id, grants, command);
		if (command === "compare") assert.equal(result.status, "compared", "comparison_requires_verified_archive");
		console.log(JSON.stringify(result, null, 2));
	} else {
		const options = { root, archive, id, allowed: grants, request: fetch };
		if (command === "analyze") assert(projectId && (mode === "faux" || mode === "live"));
		else assert(command === "resume" && !projectId && !mode);
		const result = await run({
			...options,
			start: mode === "faux" || mode === "live" ? { projectId, mode } : undefined,
		});
		await requestReport(archive, id, grants, command);
		console.log(
			JSON.stringify(
				{
					id,
					status: result.status,
					evidence: `experiments/npm-p0/${folder}/${result.binding.mode}/${id}/run.json`,
					delivery: `experiments/npm-p0/requests/${id}/report.md`,
					snapshot: result.binding.input.projectSnapshotRef,
					installedVersion: result.dependency?.installedVersion,
					releaseCount: result.range?.releases.length,
					attempts: result.journal?.attempts.length,
					queries: result.journal?.facts.queries.map((q) => q.query),
					info: result.info,
					diagnostic: result.diagnostic,
					stop: result.journal?.stop,
					report: result.report,
				},
				null,
				2,
			),
		);
		if (!result.report) process.exitCode = 1;
	}
} catch (error) {
	console.error(
		error instanceof AnalysisError
			? error.message
			: error instanceof assert.AssertionError
				? error.message.split("\n")[0]
				: error instanceof Error && /^[a-z_]+$/.test(error.message)
					? error.message
					: "project_command_failed",
	);
	process.exitCode = 1;
}
