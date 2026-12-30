// Predeclare the complete R1/R2 matrix, then run only owned workers against disposable offline copies.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cp } from "node:fs/promises";
import { cpus, release, totalmem } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { settings } from "../../src/agent/model.ts";
import { baseline } from "../check-durable-baseline.ts";
import { spawnExperiment } from "../experiment-child.ts";
import { isolated } from "../proactive-fixtures.ts";
import { cases, type Observation, type ProcessRecord, type Spec, summarize } from "./metrics.ts";
import { now, plan } from "./protocol.ts";

export async function collect(spec: Spec): Promise<Observation> {
	const row: Observation = { id: spec.id, attempts: [] };
	try {
		await isolated(async (root) => {
			const seed = join(root, "seed");
			await lifetime(seed, join(root, "start.json"), "start", spec, row);
			// Copy the whole closed directory, including the WAL, to both branches before starting either clock.
			for (const role of spec.order)
				await cp(seed, join(root, role), { recursive: true, errorOnExist: true, force: false });
			for (const role of spec.order) await lifetime(join(root, role), join(root, `${role}.json`), role, spec, row);
		});
	} catch (cause) {
		row.failure = cause instanceof Error ? cause.message : String(cause);
	}
	return row;
}

async function lifetime(directory: string, output: string, role: string, spec: Spec, row: Observation) {
	const args = [directory, output, role, JSON.stringify(spec)];
	const log: ProcessRecord = { role, timeout: false, hit: false, startedAt: new Date().toISOString(), start: now() };
	row.attempts.push(log);
	const worker = spawnExperiment("reliability/metrics-child.ts", args, () => {
		log.timeout = true;
	});
	const { child } = worker;
	log.pid = child.pid;
	child.on("message", (m: { pid: number; kind: string; point?: string }) => {
		if (!child.pid || m.pid !== child.pid || log.timeout) return;
		if (role === "start" && m.kind === "hit" && m.point === spec.point) log.hit = child.kill("SIGKILL");
		if (m.kind === "done") log.done = true;
	});
	child.once("exit", (code, signal) => {
		log.exit = now();
		log.code = code;
		log.signal = signal;
	});
	await worker.closed;
	if (worker.stderr()) log.stderr = worker.stderr();
	if (existsSync(output)) log.sample = JSON.parse(readFileSync(output, "utf8"));
	assert(!log.timeout && log.pid && log.sample?.pid === log.pid, log.stderr || "worker timeout or missing sample");
	if (role === "start") {
		assert(
			log.hit &&
				!log.done &&
				log.signal === "SIGKILL" &&
				log.code === null &&
				log.sample.boundary?.point === spec.point,
			"missed fault",
		);
	} else assert(log.done && !log.hit && log.code === 0 && log.signal === null, log.stderr || "incomplete recovery");
}

function environment() {
	const paths = execFileSync(
		"git",
		[
			"ls-files",
			"--cached",
			"--others",
			"--exclude-standard",
			"-z",
			"--",
			"src",
			"scripts/reliability",
			"scripts/proactive-fixtures.ts",
			"scripts/experiment-child.ts",
			"scripts/check-durable-baseline.ts",
			"experiments/reliability/plan.json",
			"fixtures",
			"package.json",
		],
		{ encoding: "utf8" },
	)
		.split("\0")
		.filter(Boolean)
		.sort();
	const files = Object.fromEntries(
		[...paths, "../../package-lock.json"].map((path) => [
			path,
			createHash("sha256").update(readFileSync(path)).digest("hex"),
		]),
	);
	const { node, commit, durable, tree } = baseline;
	return {
		node,
		commit,
		durable,
		tree,
		sqlite: process.versions.sqlite,
		platform: process.platform,
		os: release(),
		arch: process.arch,
		cpu: cpus()[0]?.model,
		threads: cpus().length,
		memoryBytes: totalmem(),
		files,
	};
}

if (import.meta.main) {
	const {
		values: { out },
	} = parseArgs({ options: { out: { type: "string" } } });
	const experimentId = randomUUID();
	const directory = out ?? join(".artifacts", "reliability", experimentId);
	mkdirSync(dirname(directory), { recursive: true });
	mkdirSync(directory);
	const manifest = {
		experimentId,
		startedAt: new Date().toISOString(),
		environment: environment(),
		model: settings("faux", "prepared", {}),
		fixture: plan.fixtures.B,
		epoch: plan.epoch,
		timeoutMsPerChild: plan.timeoutMsPerChild,
		cases,
	};
	writeFileSync(join(directory, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx" });
	console.log(directory);
	for (const spec of cases) {
		const row = await collect(spec);
		appendFileSync(join(directory, "observations.jsonl"), `${JSON.stringify(row)}\n`);
		console.log(spec.id, spec.order, row.failure ?? "recorded");
	}
	const result = summarize(directory);
	writeFileSync(join(directory, "pairs.json"), `${JSON.stringify(result, null, 2)}\n`, { flag: "wx" });
	console.log(result.summary);
	if (result.failures.length) {
		console.error(result.failures);
		process.exitCode = 1;
	}
}
