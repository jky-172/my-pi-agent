// One independently queryable service per run. Never feed a controller crash back as a new job.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { safeRead } from "../../src/tools/project.ts";
import { allowedProjects, archive, authorize, buildPlans, type Job, jobs, type Prepared } from "./ab-plan.ts";
import { report } from "./ab-result.ts";
import { drive, type Endpoint, validateLog } from "./ab-session.ts";
import { base, publish } from "./inputs.ts";
import { closeGrant, hash } from "./projects.ts";
import { folder as pythonFolder, pythonPlan } from "./python-plan.ts";

export const dir = join(base, "closeout");
export const root = join(import.meta.dirname, "../../.artifacts/npm-p0/closeout");
export const retryRoot = join(root, "retry");
export type Active = { pid: number; startTicks: number; boot: string; at: number };
type Observation = Awaited<ReturnType<Endpoint>> & { active?: Active };
type Event =
	| { event: "accepted" | "start" | "finish"; at: number }
	| { event: "phase"; phase: string; at: number }
	| { event: "exit"; phase: string; code: number; at: number };
export type Audit = { runId: string; events: Event[] };

export async function prepareTask(task: string, allowed = allowedProjects) {
	if (task === "close-setup-python") return pythonPlan(allowed);
	const { grant } = authorize(task, allowed);
	assert(task === `close-${grant.projectId}` || task === "flight-js-wacz");
	const plans = await buildPlans(archive, allowed);
	assert.deepEqual(
		JSON.parse(safeRead(archive, "manifest.json")),
		plans.map((p) => p.prediction),
		"prediction_changed",
	);
	const p = plans.find((item) => item.prediction.grant.projectId === grant.projectId);
	assert(p);
	Object.assign(p.prediction, { task, jobs: jobs(task, allowed) });
	if (grant.projectId === "checkout") {
		const raw = safeRead(dir, "cache/seed.json");
		assert.equal(hash(raw), "74b834365a4e2f0dacd21b284755b92138210ca6b504c1dce976065286ac25e0", "seed_changed");
		const seed: { plan: string; sha256: string; prefix: string[] } = JSON.parse(raw);
		assert.equal(seed.plan, p.prediction.input);
		assert.equal(
			hash(gunzipSync(readFileSync(join(dir, "cache/packument.json.gz")), { maxOutputLength: 32000000 })),
			seed.sha256,
		);
		p.plan.commands.install = [...seed.prefix.slice(1), "node", ...p.plan.commands.install];
	}
	return p;
}

function call(op: "audit" | "query" | "submit", job: Job) {
	assert.deepEqual(
		job,
		jobs(job.task, allowedProjects).find((j) => j.label === job.label),
	);
	assert(job.task === `close-${job.projectId}` || job.task === "flight-js-wacz");
	const script = job.projectId === "checkout" ? "close_checkout" : "close_worker";
	const args = [
		"-d",
		"Ubuntu",
		"-u",
		"root",
		"--exec",
		"/usr/bin/python3",
		"-B",
		`scripts/npm-p0/${script}.py`,
		op,
		job.projectId,
		job.label,
		job.input,
		job.runId,
	];
	return execFileSync("wsl.exe", args, {
		cwd: join(import.meta.dirname, "../.."),
		encoding: "utf8",
		maxBuffer: 12 * 1024 * 1024,
		timeout: 30000,
		stdio: ["ignore", "pipe", "pipe"],
		env: { ...process.env, WSLENV: "" },
	});
}

export async function worker(op: "query" | "submit", job: Job): Promise<Observation> {
	try {
		return JSON.parse(call(op, job));
	} catch {
		return { kind: "unknown" };
	}
}

export async function executeTask(
	p: Prepared,
	start: boolean,
	endpoint: Endpoint = worker,
	onCommit?: Parameters<typeof drive>[0]["onCommit"],
) {
	const { task, jobs: batch } = p.prediction;
	const output = task === "close-setup-python" ? pythonFolder : dir;
	const name = `${task}-plan.json`;
	if (start) publish(output, name, p.prediction);
	assert.deepEqual(JSON.parse(safeRead(output, name)), p.prediction, "plan_changed");
	const result = await drive({
		root: task === closeGrant.analysisId ? retryRoot : root,
		dir: output,
		task,
		allowed: allowedProjects,
		endpoint,
		start,
		validate: (r) => validateLog(p, r),
		report: (rows) => report(p, rows),
		onCommit,
	});
	if (!result.held && !existsSync(join(output, `${task}-audit.json`))) {
		const ledger: Audit[] = batch.map((j) => JSON.parse(call("audit", j)));
		assert.deepEqual(
			ledger.map((r) => r.runId),
			batch.map((j) => j.runId),
		);
		publish(output, `${task}-audit.json`, ledger);
	}
	return result;
}
