// Real-process checkpoint experiments. Only the experiment's temporary snapshots and children are mutable.
import assert from "node:assert/strict";
import { copyFile, cp, mkdtemp, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { demoRequest, freezeInput, snapshotPath } from "../src/analysis/snapshots.ts";
import { AnalysisRecords, type Phase } from "../src/analysis/task.ts";
import { fixtures } from "../src/dataset.ts";
import { withAgent } from "../src/runtime/startup.ts";
import { readRelease } from "../src/tools/fetch-release-range.ts";
import type { Message, Stored } from "./analysis-attempt.ts";
import { spawnExperiment } from "./experiment-child.ts";

const phases: Phase[] = [
	"read_dependency",
	"load_releases",
	"extract_changes",
	"find_usage",
	"assess_impact",
	"finalize",
];
// The expected next phase is independent of any checkpoint the application reports.
const points = {
	created: ["created", "", "read_dependency"],
	dependency: ["committed", "read_dependency", "load_releases"],
	released: ["committed", "load_releases", "extract_changes"],
	computed: ["computed", "extract_changes", "extract_changes"],
	extracted: ["committed", "extract_changes", "find_usage"],
	usage: ["phase_started", "find_usage", "find_usage"],
	draft: ["report_drafted", "finalize", "finalize"],
	reported: ["committed", "finalize", "terminal"],
} as const;
type Point = keyof typeof points;
type Attempt = {
	pid?: number;
	target?: Point;
	boundaryMatched?: boolean;
	message?: Message;
	exit?: { code: number | null; signal: NodeJS.Signals | null };
	timedOut: boolean;
	ms?: number;
};
export type Trial = {
	id: string;
	kind: "normal" | "recovery" | "expected_failure" | "concurrent" | "restart" | "checkpoint";
	faults: Point[];
	status: "pending" | "passed" | "failed";
	error?: string;
	attempts: Attempt[];
	phases: Phase[];
	reused: Phase[];
	lost: Phase[];
	tasks?: number;
	reports?: number;
	final?: Stored;
	changedInputImpact?: string;
	toolCounts?: ReturnType<typeof checkToolCounts>;
};

export function plan(pairs = 0) {
	const trials: Trial[] = [];
	function add(id: string, kind: Trial["kind"], ...faults: Point[]) {
		trials.push({ id, kind, faults, status: "pending", attempts: [], phases: [], reused: [], lost: [] });
	}
	add("A", "normal");
	add("B", "recovery", "created");
	add("C", "recovery", "computed");
	add("D", "recovery", "extracted");
	add("E", "recovery", "draft");
	add("F", "recovery", "reported");
	add("G", "recovery", "dependency", "extracted", "draft");
	add("H", "recovery", "extracted");
	add("H2", "expected_failure", "extracted");
	add("I", "concurrent");
	add("J", "recovery", "usage");
	add("K", "recovery", "released");
	for (let i = 1; i <= pairs; i++) {
		add(`A-${i}`, "restart", "extracted");
		add(`B-${i}`, "checkpoint", "extracted");
	}
	return trials;
}

export async function runTrial(trial: Trial) {
	try {
		const root = await mkdtemp(join(tmpdir(), "personal-analysis-"));
		try {
			await exercise(root, trial);
		} finally {
			await rm(root, { recursive: true, force: true, maxRetries: 3 });
		}
		trial.status = "passed";
	} catch (error) {
		trial.error = error instanceof Error ? error.stack : String(error);
		trial.status = "failed";
	}
}

async function exercise(root: string, trial: Trial) {
	const copySource = trial.id === "H" || trial.id === "K";
	const source = copySource ? join(root, "fixtures") : fixtures;
	if (copySource) await cp(fixtures, source, { recursive: true });
	const directory = join(root, "data");
	let first: Stored | undefined;
	let previous: Point | undefined;
	for (const target of [...trial.faults, undefined]) {
		const restart = trial.kind === "restart" && previous !== undefined;
		const path = restart ? join(root, "empty") : directory;
		const mode = trial.kind === "concurrent" ? "concurrent" : previous && !restart ? "resume" : "create";
		const { before, trace } = await runChild(trial, path, mode, source, target);
		first ??= before;
		assert.deepEqual(before.input, first.input);
		if (!restart) assert.equal(before.taskId, first.taskId);
		const next = previous && !restart ? points[previous][2] : "read_dependency";
		const index = next === "terminal" ? phases.length : phases.indexOf(next);
		checkSaved(trial, before, next);
		const failure = trial.kind === "expected_failure" && !target;
		const last = target ? points[target][1] : "finalize";
		const end = last === "" ? 0 : phases.indexOf(last) + 1;
		const expected = phases.slice(index, failure ? index + 1 : end);
		const incomplete = failure || (target && points[target][0] !== "committed");
		assert.deepEqual(
			trace.filter((t) => t.kind === "phase_started").map((t) => t.phase),
			expected,
		);
		assert.deepEqual(
			trace.filter((t) => t.kind === "committed").map((t) => t.phase),
			incomplete ? expected.slice(0, -1) : expected,
		);
		if (target) {
			previous = target;
			if (trial.id === "H") {
				await copyFile(
					join(source, "projects/project-a/src/index.ts"),
					join(source, "projects/project-b/src/index.ts"),
				);
			}
			if (trial.id === "H2") await unlink(snapshotPath(directory, first.input.projectSnapshotRef));
			// Prove recovery does not reopen the input source. The pinned release remains intact.
			if (trial.id === "K") await unlink(join(source, "releases/legacy-2.json"));
		} else {
			await verifyFinal(trial, path, first, source);
		}
	}
}

async function runChild(trial: Trial, path: string, mode: string, source: string, target?: Point) {
	const attempt: Attempt = { target, timedOut: false };
	trial.attempts.push(attempt);
	const started = performance.now();
	const args = [path, mode, source, ...(target ? points[target].slice(0, 2) : [])];
	const worker = spawnExperiment("analysis-attempt.ts", args, () => {
		attempt.timedOut = true;
	});
	const { child } = worker;
	attempt.pid = child.pid;
	child.on("message", (message: Message) => {
		attempt.ms = performance.now() - started;
		attempt.message = message;
		if (message.kind !== "boundary") return;
		const { trace, before } = message.observation;
		const last = trace.at(-1);
		attempt.boundaryMatched =
			target === "created"
				? before !== undefined && !trace.length
				: target !== undefined && last?.kind === points[target][0] && last.phase === points[target][1];
		child.kill("SIGKILL");
	});
	child.once("exit", (code, signal) => {
		attempt.exit = { code, signal };
	});
	try {
		await worker.closed;
	} finally {
		await worker.cleanup();
	}
	assert(!attempt.timedOut, "Child timeout");
	const msg = attempt.message;
	assert(msg, worker.stderr() || "No IPC response");
	const { before, trace, lifecycle, submissions } = msg.observation;
	trial.phases.push(...trace.filter((t) => t.kind === "phase_started").map((t) => t.phase));
	const opened = ["guard_acquiring", "guard_acquired", "storage_opened", "harness_ready"];
	assert.deepEqual(lifecycle, target ? opened : [...opened, "harness_closed", "guard_released"]);
	assert.equal(submissions, mode === "concurrent" ? 8 : mode === "create" ? 1 : 0);
	assert.equal(msg.kind, target ? "boundary" : "finished");
	assert.deepEqual(
		attempt.exit,
		target ? { code: null, signal: "SIGKILL" } : { code: 0, signal: null },
		worker.stderr(),
	);
	if (target) assert(attempt.boundaryMatched, `Expected boundary ${target}`);
	assert(before);
	assert(trace.every((t) => t.analysisId === before.input.analysisId && t.taskId === before.taskId));
	return { before, trace };
}

function checkSaved(trial: Trial, stored: Stored, phase: Phase | "terminal") {
	const { state, evidence, report } = stored;
	const expected = phases.slice(0, phase === "terminal" ? -1 : phases.indexOf(phase));
	const actual: Phase[] = evidence.map((e) => e.kind);
	for (const key of expected) if (!actual.includes(key) && !trial.lost.includes(key)) trial.lost.push(key);
	assert.deepEqual(actual, expected);
	if (phase === "terminal") {
		assert.equal(state.status, "terminal");
		assert.equal(state.outcome.status, "completed");
		assert(report);
	} else {
		assert.equal(state.status, "pending");
		assert.equal(state.checkpoint.phase, phase);
		assert.equal(report, undefined);
	}
}

// A fresh guarded open verifies the SQLite result after the last child has closed.
async function verifyFinal(trial: Trial, directory: string, first: Stored, source: string) {
	await withAgent(directory, async (agent) => {
		const tasks = await agent.harness.commit((tx) => tx.scanTasks({}, 10), context);
		trial.tasks = tasks.items.length;
		trial.reports = 0;
		for (const task of tasks.items) {
			const record = await agent.harness.snapshot(AnalysisRecords, String(task.id), context);
			if (record?.report) trial.reports++;
		}
		const { ownerId, analysisId } = first.input;
		const saved = await agent.lookupAnalysis(ownerId, analysisId);
		assert(saved);
		trial.final = saved;
		assert.equal(trial.tasks, 1);
		assert.equal(trial.reports, trial.kind === "expected_failure" ? 0 : 1);
		assert.equal(saved.taskId, tasks.items[0].id);
		if (trial.kind !== "restart") assert.equal(saved.taskId, first.taskId);
		assert.deepEqual(saved.input, first.input);
		assert.equal(saved.state.status, "terminal");
		const { outcome } = saved.state;
		if (trial.kind === "expected_failure") {
			assert.equal(outcome.status, "failed");
			assert.partialDeepStrictEqual(outcome.error.detail, {
				code: "snapshot_missing",
				phase: "find_usage",
				retryable: false,
			});
			assert.equal(saved.report, undefined);
			assert.deepEqual(
				saved.evidence.map((e) => e.kind),
				phases.slice(0, 3),
			);
		} else {
			checkSaved(trial, saved, "terminal");
			assert(saved.report);
			assert.equal(saved.report.impact.kind, "affected");
			assert.equal(saved.report.taskId, saved.taskId);
			assert.equal(saved.report.skillVersion, first.input.skillVersion);
			assert.equal(saved.report.projectSnapshotRef, first.input.projectSnapshotRef);
			assert.deepEqual(saved.report.releaseSnapshotRefs, first.input.releaseSnapshotRefs);
			assert.deepEqual(
				saved.report.evidenceRefs,
				saved.evidence.map((e) => `${saved.taskId}/${e.kind}`),
			);
			assert.partialDeepStrictEqual(outcome, { status: "completed", result: { reportId: saved.report.reportId } });
		}
		for (const run of trial.attempts) {
			const before = run.message?.observation.before;
			if (!before) continue;
			assert.deepEqual(before.evidence, saved.evidence.slice(0, before.evidence.length));
			if (before.report) assert.deepEqual(saved.report, before.report);
			if (before.state.status === "pending" && trial.kind !== "expected_failure") {
				for (const item of before.evidence) if (!trial.reused.includes(item.kind)) trial.reused.push(item.kind);
			}
		}
		if (trial.id === "F") {
			assert.deepEqual(await agent.submitAnalysis(first.input), {
				taskId: saved.taskId,
				reportId: saved.report?.reportId,
			});
			assert.equal((await agent.harness.commit((tx) => tx.scanTasks({}, 2), context)).items.length, 1);
		}
		if (trial.id === "H") {
			const input = freezeInput(agent.directory, demoRequest("changed"), source);
			assert.notEqual(input.projectSnapshotRef, first.input.projectSnapshotRef);
			const next = await agent.submitAnalysis(input);
			agent.harness.resume();
			await agent.harness.waitForTask(next.taskId, context);
			trial.changedInputImpact = (await agent.lookupAnalysis(ownerId, "changed"))?.report?.impact.kind;
			assert.equal(trial.changedInputImpact, "not_found");
		}
		if (trial.id === "K") {
			const prefix = trial.attempts[1].message?.observation.before;
			assert(prefix && saved.report);
			const release = prefix.evidence.find((e) => e.kind === "load_releases");
			assert(release);
			const refs = release.value.releases.map((r) => r.snapshotRef);
			assert.deepEqual(refs, saved.report.releaseSnapshotRefs);
			assert.equal(refs.length, 1);
			const { release: original } = readRelease(agent.directory, refs[0]);
			assert.equal(original.releaseId, release.value.releases[0].releaseId);
			assert.equal(original.rawBody, "Removed `parse` from `example-sdk/legacy`.");
			const extracted = saved.evidence.find((e) => e.kind === "extract_changes");
			assert(extracted);
			assert.equal(extracted.value[0].releaseId, original.releaseId);
			assert.equal(extracted.value[0].evidenceSnippet, original.rawBody);
			assert.deepEqual(trial.reused, ["read_dependency", "load_releases"]);
			trial.toolCounts = checkToolCounts(trial);
		}
	});
}

function checkToolCounts(trial: Trial) {
	function count(attempt: Attempt) {
		const calls = { read_dependency: 0, fetch_release_range: 0, find_symbol_usage: 0 };
		assert(attempt.message);
		for (const event of attempt.message.observation.trace) {
			if (event.kind !== "tool") continue;
			assert(event.tool);
			assert.equal(event.tool.kind, "ok");
			assert.equal(event.tool.evidenceCount, 1);
			assert.equal(event.tool.requests, 0);
			if (event.tool.toolName === "find_symbol_usage") assert.equal(event.tool.filesScanned, 1);
			calls[event.tool.toolName]++;
		}
		return calls;
	}
	const before = count(trial.attempts[0]);
	const after = count(trial.attempts[1]);
	assert.deepEqual(before, { read_dependency: 1, fetch_release_range: 1, find_symbol_usage: 0 });
	assert.deepEqual(after, { read_dependency: 0, fetch_release_range: 0, find_symbol_usage: 1 });
	return { before, after, repeated: after.read_dependency + after.fetch_release_range };
}

// Across independent runs only the collection times and session-local identifiers may differ.
export function compareAnalyses(baseline: Stored, recovered: Stored) {
	function facts(stored: Stored) {
		assert(stored.report);
		const { taskId, reportId, evidenceRefs, ...report } = stored.report;
		assert.equal(reportId, `report-${taskId}`);
		assert.deepEqual(
			evidenceRefs,
			stored.evidence.map((e) => `${taskId}/${e.kind}`),
		);
		const evidence = structuredClone(stored.evidence);
		for (const entry of evidence) {
			if (entry.kind === "read_dependency") entry.value.evidence.collectedAt = "";
			if (entry.kind === "find_usage") {
				for (const query of entry.value.queries) query.collectedAt = "";
			}
		}
		return { report, evidence, input: stored.input };
	}
	assert.deepEqual(facts(recovered), facts(baseline));
}

export async function runToolRecovery() {
	const trials = plan();
	const baseline = trials.find((t) => t.id === "A");
	const recovered = trials.find((t) => t.id === "K");
	assert(baseline && recovered);
	for (const trial of [baseline, recovered]) {
		await runTrial(trial);
		assert.equal(trial.status, "passed", trial.error);
	}
	assert(baseline.final && recovered.final?.report && recovered.toolCounts);
	compareAnalyses(baseline.final, recovered.final);
	const { releaseSnapshotRefs, evidenceRefs, impact } = recovered.final.report;
	return { ...recovered.toolCounts, releaseSnapshotRefs, evidenceRefs, sameReport: true, impact: impact.kind };
}
