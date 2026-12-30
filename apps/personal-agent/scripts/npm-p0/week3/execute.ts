// Dispatch only the fixed offline builds through the Durable request, receipt and settlement journal.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { driveBatch, type Endpoint, validateLog } from "../ab-session.ts";
import { hash } from "../projects.ts";
import { dir, grants, taskFor } from "./cases.ts";
import { staticBatch } from "./static.ts";

const output = join(dir, "evidence/runs");
const root = join(import.meta.dirname, "../../../.artifacts/npm-p0/week-3");
const endpoint: Endpoint = async (op, job) => {
	const args = [
		"-d",
		"Ubuntu",
		"-u",
		"root",
		"--exec",
		"/usr/bin/python3",
		"-B",
		"scripts/npm-p0/week3/worker.py",
		op,
		job.projectId,
		job.label,
		job.input,
		job.runId,
	];
	try {
		return JSON.parse(
			execFileSync("wsl.exe", args, {
				cwd: join(import.meta.dirname, "../../.."),
				encoding: "utf8",
				maxBuffer: 12 * 1024 * 1024,
				timeout: 630000,
				env: { ...process.env, WSLENV: "" },
			}),
		);
	} catch {
		return { kind: "unknown" };
	}
};
assert.deepEqual(process.argv.slice(2), ["dispatch"]);
const cases = staticBatch("verify");
mkdirSync(output, { recursive: true });
for (const id of ["setup-node", "stale", "setup-python", "setup-go", "checkout"] as const) {
	const item = cases.find((c) => c.info.caseId === id);
	assert(item);
	const { plan, jobs } = item.task;
	const guard = () => {
		assert.equal(
			hash(safeRead(dir, "static-seal.json")),
			"8aa3bc80d7994553fd108356906c636b84c31e928829fb94b5f7c39064c58b71",
		);
		assert.deepEqual(taskFor(id, grants).jobs, jobs);
	};
	const result = await driveBatch(
		{
			root,
			dir: output,
			task: jobs[0].task,
			endpoint,
			start: true,
			validate: (r) => validateLog({ plan, prediction: { input: item.info.execution } }, r),
			report: (rows) => rows.map((r) => ({ label: r.label, issue: r.issue, elapsedMs: r.elapsedMs })),
			onCommit: (event, job) => console.log(id, event, job?.label ?? ""),
		},
		jobs,
		guard,
	);
	console.log(result);
}
