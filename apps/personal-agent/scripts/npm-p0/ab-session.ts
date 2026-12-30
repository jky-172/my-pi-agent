// Durable owns the request and settlement. Only the executor can say whether a job started.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { defineDocFamily } from "@earendil-works/pi-durable";
import { requireManualSession, withAgent } from "../../src/runtime/startup.ts";
import { safeRead } from "../../src/tools/project.ts";
import { authorize, type Job, jobs, type Prepared } from "./ab-plan.ts";
import { type Grant, hash } from "./projects.ts";

type Row = {
	id: string;
	phase: string;
	command: string[];
	elapsedMs: number;
	exit: number;
	log: string;
	sha256: string;
	text: string;
};
export type Receipt = Pick<Job, "runId" | "input" | "projectId" | "label"> & {
	rows: Row[];
	elapsedMs: number;
	diskBytes: number | null;
	issue: string | null;
};
type Response = { kind: "absent" | "unknown" | "running" } | { kind: "done"; receipt: Receipt };
export type Endpoint = (op: "query" | "submit", job: Job) => Promise<Response>;
type State = { requests: Job[]; receipts: string[]; settled?: { task: string; receipts: string[] } };
const journal = defineDocFamily<State, null>({
	kind: "personal.paired-check",
	scope: "session",
	version: 1,
	family: true,
	initial: () => ({ requests: [], receipts: [] }),
	checkpointWhen: () => false,
});

export async function localWorker(op: "query" | "submit", job: Job): Promise<Response> {
	const args = [
		"-d",
		"Ubuntu",
		"-u",
		"root",
		"--exec",
		"/usr/bin/python3",
		"-B",
		"scripts/npm-p0/ab_worker.py",
		op,
		job.projectId,
		job.label,
		job.input,
		job.runId,
	];
	try {
		const raw = execFileSync("wsl.exe", args, {
			cwd: join(import.meta.dirname, "../.."),
			encoding: "utf8",
			maxBuffer: 12 * 1024 * 1024,
			timeout: 630000,
			stdio: ["ignore", "pipe", "pipe"],
		});
		return JSON.parse(raw);
	} catch {
		return { kind: "unknown" };
	}
}

export function storeOnce(dir: string, name: string, data: string) {
	const path = join(dir, name);
	if (existsSync(path)) {
		assert.equal(hash(safeRead(dir, name)), hash(data), "publication_conflict");
		return;
	}
	const temp = join(dir, randomUUID());
	writeFileSync(temp, data, { flag: "wx", flush: true });
	renameSync(temp, path);
}

export function bindReceipt(job: Job, r: Receipt) {
	for (const key of ["input", "label", "projectId", "runId"] as const)
		assert.equal(r[key], job[key], "receipt_conflict");
}

export async function inspectTask(root: string, task: string, allowed: Grant[]) {
	const batch = jobs(task, allowed);
	return withAgent(join(root, task), async (host) => {
		await requireManualSession(host.harness);
		authorize(task, allowed);
		const s = await host.harness.snapshot(journal, task, context);
		assert(s, "missing_task");
		assert.deepEqual(s.requests, batch.slice(0, s.requests.length), "binding_conflict");
		return {
			requests: s.requests.map((j) => j.runId),
			completed: s.receipts.length,
			settlement: s.settled?.task ?? null,
		};
	});
}

type Dispatch = {
	root: string;
	dir: string;
	task: string;
	endpoint: Endpoint;
	start: boolean;
	validate: (r: Receipt) => void;
	report: (receipts: Receipt[]) => unknown;
	onCommit?: (event: "requested" | "received" | "settled", job?: Job) => void;
};

export async function drive(options: Dispatch & { allowed: Grant[] }) {
	const { task, allowed } = options;
	return driveBatch(options, jobs(task, allowed), () => authorize(task, allowed));
}

/** The owning batch rechecks its pinned inputs at every dispatch and checkpoint. */
export async function driveBatch(options: Dispatch, batch: Job[], guard: () => void) {
	const { root, dir, task, endpoint } = options;
	assert(batch.length && batch.every((j) => j.task === task), "batch_conflict");
	const workspace = join(root, task);
	return withAgent(workspace, async (host) => {
		await requireManualSession(host.harness);
		guard();
		const saved = await host.harness.snapshot(journal, task, context);
		assert(saved || options.start, "missing_task");
		const state: State = saved ? structuredClone(saved) : { requests: [], receipts: [] };
		assert.deepEqual(state.requests, batch.slice(0, state.requests.length), "binding_conflict");
		assert(state.receipts.length <= state.requests.length && state.requests.length <= state.receipts.length + 1);
		const persist = async () => {
			guard();
			await host.harness.commit(async (tx) => {
				const doc = await tx.doc(journal, task, null);
				guard();
				Object.assign(doc, structuredClone(state));
			}, context);
		};
		const all: Receipt[] = [];
		for (const [i, job] of batch.entries()) {
			guard();
			const name = `${task}-${job.label}.json`;
			if (!state.requests[i]) {
				state.requests.push(job);
				await persist();
				options.onCommit?.("requested", job);
			}
			const read = () => {
				guard();
				return safeRead(dir, name);
			};
			if (!state.receipts[i]) {
				guard();
				let reply = await endpoint("query", job);
				if (reply.kind === "absent" && !existsSync(join(dir, name))) {
					guard();
					reply = await endpoint("submit", job);
				}
				const limit = Date.now() + 600000;
				while (reply.kind === "running" && Date.now() < limit) {
					await pause(500);
					guard();
					reply = await endpoint("query", job);
				}
				guard();
				if (reply.kind !== "done") return { task, held: job.runId, reason: reply.kind, completed: i };
				bindReceipt(job, reply.receipt);
				options.validate(reply.receipt);
				const data = `${JSON.stringify(reply.receipt)}\n`;
				storeOnce(dir, name, data);
				state.receipts.push(hash(data));
				await persist();
				options.onCommit?.("received", job);
			}
			const data = read();
			assert.equal(hash(data), state.receipts[i], "receipt_digest");
			const r: Receipt = JSON.parse(data);
			bindReceipt(job, r);
			options.validate(r);
			all.push(r);
		}
		guard();
		const settlement = { task, receipts: state.receipts.slice() };
		if (!state.settled) {
			state.settled = settlement;
			await persist();
			options.onCommit?.("settled");
		} else assert.deepEqual(state.settled, settlement, "settlement_conflict");
		guard();
		const result = options.report(all);
		guard();
		storeOnce(dir, `${task}.json`, `${JSON.stringify({ settlement, result }, null, 2)}\n`);
		return { task, settlement, result };
	});
}

export function validateLog(
	{ plan, prediction }: { plan: Prepared["plan"]; prediction: { input: string } },
	r: Receipt,
) {
	const commands: Record<string, string[]> = {
		...plan.smoke,
		...(plan.generate ? { generate: plan.generate } : {}),
		...plan.commands,
	};
	const names = Object.keys(commands);
	assert(r.rows.length <= names.length);
	for (const [i, row] of r.rows.entries()) {
		assert.equal(row.phase, names[i], "phase_order");
		assert.deepEqual(row.command, ["node", ...commands[row.phase]], "command_conflict");
		assert.equal(row.id, Object.hasOwn(plan.commands, row.phase) ? r.label : "env");
		assert.equal(row.log, `logs/${row.id}-${row.phase}.txt`);
		assert.equal(row.sha256, hash(row.phase === "generate" ? plan.sides.B.lock : row.text), "log_digest");
		assert(Number.isInteger(row.exit) && Number.isInteger(row.elapsedMs) && row.elapsedMs >= 0);
		if (row.phase === "isolation") {
			const env = JSON.parse(row.text);
			assert(
				row.exit === 0 &&
					env.uid === 65534 &&
					env.network === "ENETUNREACH" &&
					env.node === "v18.20.8" &&
					env.arch === "x64",
			);
		}
		if (row.phase === "npm") assert(row.exit === 0 && row.text.trim() === "10.8.2");
	}
	assert.equal(prediction.input, r.input);
	assert(Number.isInteger(r.elapsedMs) && r.elapsedMs >= 0);
	if (!r.issue && r.rows.length !== names.length) {
		const last = r.rows.at(-1);
		assert(last && ["install", "tree"].includes(last.phase) && last.exit !== 0, "truncated_receipt");
	}
}
