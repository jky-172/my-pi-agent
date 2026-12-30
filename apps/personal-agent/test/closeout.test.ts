// Real frozen inputs, read-only. No model, WSL or dependency installation.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { allowedProjects, authorize, jobs } from "../scripts/npm-p0/ab-plan.ts";
import type { Receipt } from "../scripts/npm-p0/ab-session.ts";
import { bindOnline } from "../scripts/npm-p0/close-online.ts";
import { type Audit, dir, prepareTask } from "../scripts/npm-p0/close-paired.ts";
import { verifyLedger, verifyRestart } from "../scripts/npm-p0/close-replay.ts";
import { closeGrant, hash } from "../scripts/npm-p0/projects.ts";
import type { Run } from "../scripts/npm-p0/session.ts";
import { buildContext, readNotes } from "../src/agent/context.ts";
import { reviewBatches } from "../src/agent/release-review.ts";
import { safeRead } from "../src/tools/project.ts";

test("closed grant, no historical IDs or alternate scopes", () => {
	assert(closeGrant.closed);
	assert.throws(() => authorize("close-checkout", []), /grant_revoked/);
	assert.throws(() => authorize("close-other", allowedProjects), /unknown_task/);
	const ids = ["ab-js-wacz", "close-js-wacz", "flight-js-wacz"].flatMap((id) =>
		jobs(id, allowedProjects).map((j) => j.runId),
	);
	assert.equal(new Set(ids).size, 12);
});

test("rate-limit retry shares the budget and binds the new release pages, project and both packages", async () => {
	const p = await prepareTask(closeGrant.analysisId);
	const audit = await bindOnline(p);
	assert(audit.confirmed && audit.review === "matched");
	assert.equal(audit.tools, 8);
	assert.equal(audit.requests, 4);
	assert.equal(audit.releases, 7);
	assert(audit.estimatedCny !== null && audit.estimatedCny > 0 && audit.estimatedCny <= 0.6);
	assert.equal(audit.findings.length, 9);
	assert.equal(audit.findings.filter((c) => c.decision.kind === "accepted").length, 0);
	assert.equal(p.prediction.origin?.id, closeGrant.analysisId);
	assert.deepEqual(p.prediction, JSON.parse(safeRead(dir, `${audit.id}-plan.json`)));
	p.plan.sides.A.files["package.json"] = "changed";
	await assert.rejects(bindOnline(p), /tree_conflict/);
});

test("line review never offers another lookup when a shared tool budget is spent", () => {
	const path = join(dir, "retry/live", closeGrant.analysisId);
	const data: Run = JSON.parse(safeRead(path, "run.json"));
	const { range, journal } = data;
	assert(range && journal);
	const batch = reviewBatches(readNotes(path, range), 4)[0];
	const project = (left: number) =>
		buildContext(
			path,
			journal.facts,
			2,
			[{ role: "user", content: "", timestamp: 1 }],
			"upgrade-5",
			"lines",
			batch,
			left,
		);
	const limited = project(1);
	assert(!limited.submit);
	assert.match(String(limited.messages[0].content), /最多发起 1 次/);
	assert(project(0).submit);
});

test("real interrupted B1 rejects a duplicated start, wrong exit, mismatched PID and second report", async () => {
	const task = "flight-js-wacz",
		p = await prepareTask(task),
		batch = p.prediction.jobs;
	const ledger: Audit[] = JSON.parse(safeRead(dir, `${task}-audit.json`));
	const rows: Receipt[] = batch.map((j) => JSON.parse(safeRead(dir, `${task}-${j.label}.json`)));
	verifyLedger(p, rows, ledger);
	const duplicate = structuredClone(ledger);
	duplicate[1].events.splice(1, 0, duplicate[1].events[1]);
	assert.throws(() => verifyLedger(p, rows, duplicate), /extra_or_missing_start/);
	const wrong = structuredClone(ledger);
	const exit = wrong[1].events.find((e) => e.event === "exit");
	assert(exit?.event === "exit");
	exit.code++;
	assert.throws(() => verifyLedger(p, rows, wrong), /execution_mismatch/);
	const trace = safeRead(dir, "flight.jsonl"),
		digest = hash(safeRead(dir, `${task}.json`));
	const record: Parameters<typeof verifyRestart>[3] = JSON.parse(safeRead(dir, "flight.json"));
	const result = verifyRestart(batch, ledger, trace, record, digest);
	assert.deepEqual(result.starts, [2, 4]);
	assert.deepEqual(result.completed, [1, 4, 4]);
	assert.equal(result.afterExit, "running");
	const forgery = trace.replace(/("event":"after_exit".*?"pid":)\d+/, (_, prefix) => `${prefix}1`);
	assert.throws(
		() => verifyRestart(batch, ledger, forgery, { ...record, trace: hash(forgery) }, digest),
		/process_changed/,
	);
	record.resumes[1].mtimeMs++;
	assert.throws(() => verifyRestart(batch, ledger, trace, record, digest));
});

test("new checkout receipts preserve the exact ci flags and distinguish the peer failure from a cache miss", async () => {
	const p = await prepareTask("close-checkout");
	const seed = JSON.parse(safeRead(dir, "cache/seed.json"));
	const cmd = ["node", ...p.plan.commands.install];
	assert.deepEqual(cmd.slice(0, seed.prefix.length), seed.prefix);
	assert.deepEqual(cmd.slice(seed.prefix.length), [
		"node",
		"/runtime/lib/node_modules/npm/bin/npm-cli.js",
		"ci",
		"--offline",
		"--ignore-scripts",
		"--no-audit",
		"--no-fund",
		"--cache=/tmp/cache",
	]);
	for (const j of p.prediction.jobs.filter((j) => j.label.startsWith("B"))) {
		const r: Receipt = JSON.parse(safeRead(dir, `${j.task}-${j.label}.json`));
		const install = r.rows.at(-1);
		assert(install && install.phase === "install" && install.exit === 1);
		assert.deepEqual(install.command, cmd);
		assert.match(install.text, /^npm error code ERESOLVE$/m);
		assert.doesNotMatch(install.text, /ENOTCACHED/);
	}
});
