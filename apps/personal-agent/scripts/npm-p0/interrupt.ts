// Destructive to its own child process only. Deliberately excluded from the CLI and default tests.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { allowedProjects, jobs } from "./ab-plan.ts";
import { inspectTask } from "./ab-session.ts";
import { dir, executeTask, prepareTask, root, worker } from "./close-paired.ts";
import { publish } from "./inputs.ts";
import { hash } from "./projects.ts";

const flight = process.argv[2] === "flight";
const task = flight ? "flight-js-wacz" : "close-js-wacz",
	trace = join(dir, flight ? "flight.jsonl" : "interruption.jsonl"),
	file = join(dir, `${task}.json`);
const log = (event: string, data: object = {}) =>
	appendFileSync(trace, `${JSON.stringify({ event, at: Date.now(), ...data })}\n`, { flush: true });
const mode = process.argv[flight ? 3 : 2];
if (mode === "interrupt" || mode === "resume") {
	const plan = await prepareTask(task);
	const result = await executeTask(
		plan,
		mode === "interrupt",
		async (op, job) => {
			const reply = await worker(op, job);
			log(op, { label: job.label, runId: job.runId, kind: reply.kind, active: reply.active ?? null });
			if (mode === "interrupt" && job.label === "B1" && op === "query" && reply.kind === "running" && reply.active)
				process.exit(73);
			return reply;
		},
		(event, j) => log(event, { runId: j?.runId ?? null }),
	);
	assert(!result.held, "execution_held");
} else {
	assert.equal(mode, undefined);
	assert(!existsSync(trace) && !existsSync(file) && !existsSync(join(root, task)), "already_started");
	function launch(stage: string) {
		const t = performance.now();
		const child = spawnSync(
			process.execPath,
			["--conditions=source", import.meta.filename, ...(flight ? ["flight"] : []), stage],
			{
				stdio: "inherit",
				timeout: 2600000,
			},
		);
		assert.equal(child.status, stage === "interrupt" ? 73 : 0);
		return { elapsedMs: Math.round(performance.now() - t), exit: child.status };
	}
	const first = launch("interrupt");
	const b1 = jobs(task, allowedProjects)[1];
	const reply = await worker("query", b1);
	log("after_exit", { ...first, kind: reply.kind, active: reply.active ?? null, runId: b1.runId });
	const before = await inspectTask(root, task, allowedProjects);
	log("durable", { ...before, report: existsSync(file) });
	const resumes = [];
	for (let i = 0; i < 2; i++) {
		const attempt = launch("resume");
		const state = await inspectTask(root, task, allowedProjects);
		const observation = { ...attempt, state, mtimeMs: statSync(file).mtimeMs, report: hash(readFileSync(file)) };
		log("resumed", observation);
		resumes.push(observation);
	}
	publish(dir, flight ? "flight.json" : "recovery.json", {
		task,
		first,
		before,
		resumes,
		trace: hash(readFileSync(trace)),
	});
	console.log({ first, survived: reply.active, before, resumes });
}
