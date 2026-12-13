// Each case owns its temporary directory and every child it can terminate.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { TaskId } from "@earendil-works/pi-durable";
import { Events, Notifications, Reports } from "../src/reminder.ts";
import { withAgent } from "../src/runtime/startup.ts";
import { spawnExperiment } from "./experiment-child.ts";
import type { Message, Mode } from "./guard-child.ts";

export type Scenario = "A" | "B" | "C" | "D" | "E" | "F1" | "F2" | "F3" | "G";
type Observation =
	| Message
	| { kind: "kill_requested" | "timeout" | "cleanup" }
	| { kind: "process_exited"; code: number | null; signal: NodeJS.Signals | null };
type Entry = Observation & { seq: number; pid: number; directory: string; releaseId: string; ms: number };
export type Trial = {
	id: string;
	scenario: Scenario;
	started: string;
	status: "pending" | "passed" | "failed";
	error?: string;
	events: Entry[];
	checks: {
		directory: string;
		expected: string[];
		actual: string[];
		duplicates: number;
		missing: number;
		passed: boolean;
	}[];
};

export function plan(rounds: number): Trial[] {
	const scenarios: Scenario[] = ["A", "B", "C", ...Array<"D">(rounds).fill("D"), "E", "F1", "F2", "F3", "G"];
	return scenarios.map((scenario, i) => ({
		scenario,
		id: scenario === "D" ? `D-${i - 2}` : scenario,
		status: "pending",
		started: "",
		events: [],
		checks: [],
	}));
}

export async function runTrial(trial: Trial) {
	const origin = performance.now();
	trial.started = new Date().toISOString();
	const children: Participant[] = [];
	let root: string | undefined;
	try {
		root = await mkdtemp(join(tmpdir(), "personal-guard-"));
		const directory = join(root, "测试 数据");
		const launch = (name: string, mode: Mode = "write", data = directory) => {
			const child = participant(trial, origin, data, `${trial.id}-${name}`, mode);
			children.push(child);
			return child;
		};
		try {
			await exercise(trial, directory, launch);
			for (const child of children) assert(child.exited(), "Child still running");
		} finally {
			await Promise.all(children.map((child) => child.cleanup()));
		}
		assert(!trial.events.some((e) => e.kind === "timeout"), "Child timed out");
		trial.status = "passed";
	} catch (error) {
		trial.status = "failed";
		trial.error = error instanceof Error ? error.stack : String(error);
	} finally {
		if (root) {
			try {
				await rm(root, { recursive: true, force: true, maxRetries: 3 });
			} catch (error) {
				trial.status = "failed";
				trial.error = [trial.error, String(error)].filter(Boolean).join("\n");
			}
		}
	}
}

type Participant = ReturnType<typeof participant>;
const opening = ["process_started", "guard_acquiring", "guard_acquired"];
const running = [...opening, "storage_opened", "harness_ready", "business_committed"];

function participant(trial: Trial, origin: number, directory: string, releaseId: string, mode: Mode) {
	const { child, closed, stderr, cleanup } = spawnExperiment("guard-child.ts", [directory, releaseId, mode], () =>
		record({ kind: "timeout" }),
	);
	const ready = Promise.withResolvers<void>();
	const outcome = Promise.withResolvers<void>();
	const log: Observation[] = [];
	let exited = false;
	function record(message: Observation) {
		log.push(message);
		trial.events.push({
			seq: trial.events.length + 1,
			ms: performance.now() - origin,
			pid: child.pid ?? -1,
			directory,
			releaseId,
			...message,
		});
	}
	child.on("message", (message: Message) => {
		record(message);
		if (message.kind === "process_started") ready.resolve();
		if (message.kind === (mode === "block" ? "blocked" : "business_committed")) outcome.resolve();
	});
	child.once("exit", (code, signal) => {
		exited = true;
		record({ kind: "process_exited", code, signal });
	});
	closed.then(() => {
		ready.resolve();
		outcome.resolve();
	});

	function sequence(expected: string[]) {
		assert.deepEqual(
			log.map((e) => e.kind),
			expected,
			`${releaseId} ${stderr()}`,
		);
	}
	async function finish(expected: string[], code: number) {
		await closed;
		sequence([...expected, "process_exited"]);
		assert.deepEqual(log.at(-1), { kind: "process_exited", code, signal: null });
	}

	return {
		releaseId,
		exited: () => exited,
		ready: ready.promise,
		go() {
			sequence(["process_started"]);
			child.send("go");
			return outcome.promise;
		},
		accepted: () => log.some((e) => e.kind === "guard_acquired"),
		committed(previous: string[]) {
			assert(!exited, "Owner exited prematurely");
			sequence(mode === "block" ? [...running, "blocked"] : running);
			const commit = log.find((e) => e.kind === "business_committed");
			assert(commit);
			assert.deepEqual(commit.previous, previous);
			return { releaseId, taskId: commit.taskId };
		},
		async rejected() {
			await finish(["process_started", "guard_acquiring", "guard_rejected", "startup_failed"], 2);
			assert.match(log.find((e) => e.kind === "startup_failed")?.reason ?? "", /SQLITE_BUSY/);
		},
		async failed(expected: string[]) {
			await finish([...expected, "guard_released", "startup_failed"], 1);
			assert.equal(log.find((e) => e.kind === "startup_failed")?.reason, mode);
		},
		async stop() {
			child.send("stop");
			await finish([...running, "harness_closed", "guard_released"], 0);
		},
		async kill() {
			assert(!exited);
			record({ kind: "kill_requested" });
			assert(child.kill("SIGKILL"));
			await closed;
			sequence([...running, ...(mode === "block" ? ["blocked"] : []), "kill_requested", "process_exited"]);
			const end = log.at(-1);
			assert(end?.kind === "process_exited");
			assert.deepEqual(end, { kind: "process_exited", code: null, signal: "SIGKILL" });
		},
		async cleanup() {
			if (!exited && child.pid !== undefined) record({ kind: "cleanup" });
			await cleanup();
		},
	};
}

// No contender starts opening until every participant has loaded the application and reached the IPC barrier.
async function start(...participants: Participant[]) {
	await Promise.all(participants.map((p) => p.ready));
	await Promise.all(participants.map((p) => p.go()));
}

async function exercise(
	trial: Trial,
	directory: string,
	launch: (name: string, mode?: Mode, directory?: string) => Participant,
) {
	const { scenario } = trial;
	if (scenario === "F1" || scenario === "F2" || scenario === "F3") {
		const faults = { F1: "before-storage", F2: "during-open", F3: "before-service" } as const;
		const fault = launch("A", faults[scenario]);
		await start(fault);
		if (scenario === "F1") {
			await fault.failed(opening);
			assert(!existsSync(join(directory, "session.sqlite")));
		} else if (scenario === "F2") await fault.failed([...opening, "storage_opened", "storage_closed"]);
		else await fault.failed([...opening, "storage_opened", "harness_ready", "harness_closed"]);
		await verify(trial, directory, []);
		const retry = launch("B");
		await start(retry);
		const record = retry.committed([]);
		await retry.stop();
		return verify(trial, directory, [record]);
	}

	const a = launch("A", scenario === "G" ? "block" : "write");
	await start(a);
	const first = a.committed([]);
	if (scenario === "E") {
		const other = join(directory, "independent");
		const b = launch("B", "write", other);
		await start(b);
		const second = b.committed([]);
		assert(!a.exited());
		await Promise.all([a.stop(), b.stop()]);
		await verify(trial, other, [second]);
		return verify(trial, directory, [first]);
	}
	if (scenario === "B" || scenario === "G") {
		const duplicate = launch("B");
		await start(duplicate);
		await duplicate.rejected();
		assert(!a.exited());
		if (scenario === "B") {
			await a.stop();
			return verify(trial, directory, [first]);
		}
	}

	if (scenario === "A") await a.stop();
	else await a.kill();
	assert(existsSync(join(directory, "owner.sqlite")));
	const contenders = [launch(scenario === "G" ? "C" : "B")];
	if (scenario === "D") contenders.push(launch("C"));
	await start(...contenders);
	const winners = contenders.filter((p) => p.accepted());
	assert.equal(winners.length, 1, "Expected a single new owner");
	const winner = winners[0];
	for (const contender of contenders) if (contender !== winner) await contender.rejected();
	const next = winner.committed([first.releaseId]);
	await winner.stop();
	await verify(trial, directory, [first, next]);
}

type RecordId = { releaseId: string; taskId: TaskId };

// A fresh guarded open rules out cached reads and checks the complete content, including the old task IDs.
async function verify(trial: Trial, directory: string, records: RecordId[]) {
	await withAgent(directory, async ({ harness }) => {
		const events = (await harness.snapshot(Events, context))?.items ?? [];
		const reports = (await harness.snapshot(Reports, context))?.items ?? [];
		const notifications = (await harness.snapshot(Notifications, context))?.items ?? [];
		const tasks = (await harness.commit((tx) => tx.scanTasks({}, records.length + 1), context)).items;
		const expected = records.map((r) => r.releaseId);
		const actual = events.map((r) => r.releaseId);
		const ids = records.map((r) => r.taskId);
		const groups = [reports, notifications].map((rows) => rows.map((r) => r.taskId));
		const duplicates =
			actual.length - new Set(actual).size + groups.reduce((n, group) => n + group.length - new Set(group).size, 0);
		const missing =
			expected.filter((key) => !actual.includes(key)).length +
			groups.reduce((n, group) => n + ids.filter((id) => !group.includes(id)).length, 0);
		const check = { directory, expected, actual, duplicates, missing, passed: false };
		trial.checks.push(check);
		const evidence = "Removed parse from example-sdk/legacy.";
		assert.deepEqual(
			events,
			records.map((r) => ({ ...r, subscriptionId: "demo" })),
		);
		assert.deepEqual(
			reports,
			ids.map((taskId) => ({ taskId, evidence, impact: "high" })),
		);
		assert.deepEqual(
			notifications,
			records.map(({ taskId, releaseId }) => ({ taskId, message: `${releaseId}: ${evidence}` })),
		);
		assert.deepEqual(
			tasks.map(({ id, input, state }) => ({ id, input, state })),
			records.map(({ taskId, releaseId }) => ({
				id: taskId,
				input: { subscriptionId: "demo", releaseId },
				state: { status: "terminal", outcome: { status: "completed", result: null } },
			})),
		);
		check.passed = true;
	});
}
