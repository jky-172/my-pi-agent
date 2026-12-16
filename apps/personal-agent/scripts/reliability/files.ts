// Only touch the extra Release file produced by this subscription in the runner's isolated directory.
import assert from "node:assert/strict";
import { readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { load, save, snapshotPath } from "../../src/analysis/store.ts";
import { checkFrozen, checkSingle } from "./assertions.ts";
import { attempt, recoveryTimes } from "./process.ts";
import type { Run, Sample } from "./protocol.ts";

export function newRelease(directory: string, original: string[]) {
	const added = readdirSync(join(directory, "snapshots")).filter((file) => !original.includes(file));
	assert.equal(added.length, 1);
	return added[0].replace(/\.json$/, "");
}

export function verifyReuse(directory: string, sample: Sample) {
	const ref = sample.before?.orphans[0];
	assert(ref);
	const path = snapshotPath(directory, ref);
	const old = statSync(path, { bigint: true });
	const content = load(directory, ref);
	assert.equal(save(directory, content), ref);
	const current = statSync(path, { bigint: true });
	assert.equal(current.ino, old.ino);
	assert.equal(current.mtimeNs, old.mtimeNs);
	sample.extra = { sameBytesReused: ref };
}

export async function files(run: Run, directory: string) {
	const fault = run.faultPoint;
	const first = await attempt(run, directory, "start", fault);
	const ref = first.extra?.ref;
	assert(typeof ref === "string");
	const path = snapshotPath(directory, ref);
	if (fault === "snapshot_missing") unlinkSync(path);
	if (fault === "snapshot_invalid") writeFileSync(path, "{}");
	const second = await attempt(run, directory, "recover");
	const { before, after } = second;
	assert(before && after);
	checkFrozen(before, after);
	const [task] = after.tasks;
	assert.equal(after.tasks.length, 1);
	assert.equal(after.events.length, 1);
	assert.equal(after.events[0].taskId, task.taskId);
	if (fault === "unreferenced") {
		assert.deepEqual(before.tasks, []);
		assert.deepEqual(before.events, []);
		assert.deepEqual(before.schedule, first.before?.schedule);
		assert.deepEqual(before.orphans, [ref]);
		assert.equal(second.extra?.sameBytesReused, ref);
		checkSingle(run, after);
		assert.equal(after.orphans.includes(ref), task.input.releaseSnapshotRefs[0] !== ref);
	} else {
		assert.equal(task.taskId, first.boundary?.taskId);
		assert.equal(before.tasks[0].checkpoint, "agent_analysis");
		assert.deepEqual(task.input.releaseSnapshotRefs, [ref]);
		assert.deepEqual(before.missing, fault === "snapshot_missing" ? [ref] : []);
		assert.deepEqual(after.missing, before.missing);
		assert.equal(task.status, "failed");
		assert.partialDeepStrictEqual(task.error, { detail: { code: fault } });
		assert.deepEqual(task.evidence, ["read_dependency", "load_releases"]);
		assert.equal(task.report, undefined);
		assert.equal(task.decision, undefined);
		assert.deepEqual(after.inbox, []);
		assert.equal(first.requests + second.requests, 0);
	}
	run.details = {
		timing: recoveryTimes(run.attempts[0], run.attempts[1]),
		original: ref,
		referenced: task.input.releaseSnapshotRefs[0],
	};
}
