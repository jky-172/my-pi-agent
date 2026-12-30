// Faults use disposable SQLite sessions, a queryable fake executor and injected transports only.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
	appendFileSync,
	cpSync,
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { allowedProjects, archive, buildPlans, type Job, jobs, order } from "../scripts/npm-p0/ab-plan.ts";
import { replayBatch, verifyTask } from "../scripts/npm-p0/ab-replay.ts";
import { judge, type Observation, report } from "../scripts/npm-p0/ab-result.ts";
import { drive, type Endpoint, inspectTask, type Receipt, storeOnce } from "../scripts/npm-p0/ab-session.ts";
import { evidence } from "../scripts/npm-p0/comparison.ts";
import { base } from "../scripts/npm-p0/inputs.ts";
import { configuration, type Grant, hash } from "../scripts/npm-p0/projects.ts";
import { run } from "../scripts/npm-p0/session.ts";
import { verifyStatic } from "../scripts/npm-p0/static.ts";
import { reviewLocations, startReview } from "../src/agent/location-review.ts";
import { siliconFlow } from "../src/agent/model.ts";

const task = "ab-js-wacz";
const batch = jobs(task, allowedProjects);
const [action, workspace, injection] = process.argv.slice(2);
function temp(t: TestContext) {
	const root = mkdtempSync(join(tmpdir(), "ab-probe-"));
	t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }));
	t.mock.method(globalThis, "fetch", () => assert.fail("unexpected network"));
	return root;
}
function worker(root: string, point: string, stage: "child" | "resume") {
	const path = join(root, "events");
	function emit(e: string) {
		appendFileSync(path, `${e}\n`, { flush: true });
	}
	const endpoint: Endpoint = async (op, job) => {
		const file = join(root, job.runId);
		emit(`${op}:${job.label}`);
		if (op === "query") {
			if (!existsSync(file)) return { kind: "absent" };
			if (job.label === "B1" && point === "unknown") return { kind: "unknown" };
			if (job.label === "B1" && point === "running" && !existsSync(`${file}.seen`)) {
				writeFileSync(`${file}.seen`, "ok");
				return { kind: "running" };
			}
		} else {
			writeFileSync(file, "accepted", { flag: "wx", flush: true });
			emit(`start:${job.label}`);
			if (stage === "child" && job.label === "B1" && ["unknown", "running", "done", "revoked"].includes(point))
				process.exit(73);
		}
		return { kind: "done", receipt: { ...job, issue: "synthetic", rows: [], elapsedMs: 0, diskBytes: null } };
	};
	return {
		root,
		dir: root,
		task,
		allowed: allowedProjects,
		endpoint,
		start: stage === "child",
		validate: (r: Receipt) => assert.equal(r.issue, "synthetic"),
		report: (items: Receipt[]) => items.map((v) => v.label),
		onCommit: (event: string, job?: Job) => {
			emit(`${event}:${job?.label ?? task}`);
			if (
				stage === "child" &&
				((point === "before_settlement" && event === "received" && job?.label === "B2") ||
					(point === "before_report" && event === "settled") ||
					(point === "not_accepted" && event === "requested" && job?.label === "B1"))
			)
				process.exit(73);
		},
	};
}
if (action === "crash") {
	await drive(worker(workspace, injection, "child"));
	process.exit(74);
}

async function restart(t: TestContext, point: string) {
	const root = temp(t);
	const child = spawnSync(process.execPath, ["--conditions=source", import.meta.filename, "crash", root, point], {
		encoding: "utf8",
		timeout: 90000,
	});
	assert.equal(child.status, 73, child.stderr);
	const before = await inspectTask(root, task, allowedProjects);
	const events = () => readFileSync(join(root, "events"), "utf8").trim().split("\n");
	const count = () => events().filter((e) => e.startsWith("start:")).length;
	const startsBefore = count();
	const resume = worker(root, point, "resume");
	const start = performance.now();
	const blocked = point === "revoked" || point === "unknown";
	const file = join(root, `${task}.json`);
	const probes = [];
	for (let i = 0; i < 2; i++) {
		if (point === "revoked") {
			const length = events().length;
			await assert.rejects(drive({ ...resume, allowed: [] }), /grant_revoked/);
			await assert.rejects(inspectTask(root, task, []), /grant_revoked/);
			assert.equal(events().length, length);
			probes.push("denied");
		} else {
			const result = await drive(resume);
			if (point === "unknown") assert.equal(result.reason, "unknown");
			else assert.deepEqual(result.result, order);
			probes.push(result.reason ?? "completed");
		}
	}
	const ms = performance.now() - start;
	const after = await inspectTask(root, task, allowedProjects);
	const reports = readdirSync(root).filter((f) => f === `${task}.json`).length;
	const settlements = events().filter((e) => e.startsWith("settled:")).length;
	const starts = count();
	assert.equal(starts, blocked ? 2 : 4);
	assert.equal(reports, blocked ? 0 : 1);
	assert.equal(settlements, reports);
	assert.equal(after.settlement, blocked ? null : task);
	assert.equal(after.completed, blocked ? 1 : 4);
	for (const job of batch)
		assert.equal(
			events().filter((e) => e === `start:${job.label}`).length,
			blocked && ["A2", "B2"].includes(job.label) ? 0 : 1,
		);
	if (point === "running") assert.equal(events().filter((e) => e === "query:B1").length, 3);
	if (point === "before_settlement") assert.equal(before.completed, 4);
	if (point === "before_report") assert.equal(before.settlement, task);
	if (!blocked) {
		const stamp = statSync(file).mtimeMs;
		await drive(resume);
		assert.equal(statSync(file).mtimeMs, stamp);
	}
	return {
		point,
		mode: "sqlite+simulated_executor",
		before,
		startsBefore,
		after,
		probes,
		starts,
		settlements,
		reports,
		events: events(),
		ms,
	};
}
async function rateLimit(t: TestContext) {
	const root = temp(t);
	const manifest = JSON.stringify({ dependencies: { semver: "^1.0.0" } });
	const lock = JSON.stringify({ lockfileVersion: 3, packages: { "node_modules/semver": { version: "1.0.0" } } });
	const grant: Grant = {
		kind: "project",
		sha: "a".repeat(40),
		projectId: "trial",
		repo: "example/demo",
		packageName: "semver",
		targetVersion: "1.1.0",
		manifest: hash(manifest),
		lock: hash(lock),
	};
	const zip = execFileSync("python", ["-I", join(import.meta.dirname, "npm-p0-zip.py")], {
		input: JSON.stringify({
			commit: grant.sha,
			files: { "package.json": manifest, "package-lock.json": lock, "a.ts": "import { coerce } from 'semver'" },
		}),
	});
	const result = await run({
		root,
		archive: join(root, "out"),
		id: "limit",
		allowed: [grant],
		start: { projectId: "trial", mode: "faux" },
		request: async (url) =>
			String(url).includes("codeload") ? new Response(new Uint8Array(zip)) : Response.json([], { status: 429 }),
	});
	assert.equal(result.journal?.stop, "rate_limited");
	assert.equal(result.journal.attempts.length, 0);
	assert(!result.report);
	const independent = await buildPlans(archive, allowedProjects);
	assert(independent.some((p) => p.prediction.api));
	return {
		mode: "mock_http",
		runId: "limit",
		http: 429,
		stop: result.journal.stop,
		requests: result.journal.attempts.length,
		independentVerified: independent.map((p) => p.prediction.task),
	};
}
async function timeout(t: TestContext) {
	temp(t);
	const { results } = await verifyStatic(join(base, "days-6-8"), "study", allowedProjects);
	const a = results[0],
		input = evidence(a);
	const config = configuration("live");
	config.requestTimeoutMs = 300;
	let requests = 0,
		aborted = 0;
	const runtime = siliconFlow(config, "offline-placeholder", async (_url, init) => {
		requests++;
		return new Promise<Response>((_, reject) =>
			init?.signal?.addEventListener(
				"abort",
				() => {
					aborted++;
					reject(new Error("timed_out"));
				},
				{ once: true },
			),
		);
	});
	const state = startReview(a.ctx, "stalled", "synthetic", config);
	const checkpoints: string[] = [];
	for (let i = 0; i < 2; i++)
		await reviewLocations(input, state, a.ctx, runtime, async () => {
			checkpoints.push(state.journal.attempts[0].status);
		});
	assert.equal(requests, 1);
	assert.equal(aborted, 1);
	assert.equal(state.stop, "model_error");
	assert.equal(state.journal.attempts.length, 1);
	assert.equal(state.journal.attempts[0].settlement, "unknown");
	assert.equal(checkpoints[0], "reserved");
	assert(!state.final && a.locations.ranked.length);
	return {
		mode: "mock_transport",
		runId: state.runId,
		requests,
		aborted,
		stop: state.stop,
		checkpoints,
		settlement: state.journal.attempts[0].settlement,
		staticSites: a.locations.ranked.length,
	};
}
async function tamper(t: TestContext) {
	const root = temp(t);
	cpSync(archive, root, { recursive: true });
	const plans = await buildPlans(root, allowedProjects);
	const [first, second] = plans;
	const refs = first.prediction.jobs;
	const read = (name: string) => readFileSync(join(root, name), "utf8");
	const data: Receipt[] = refs.map((j) => JSON.parse(read(`${task}-${j.label}.json`)));
	assert.throws(() => report(second, data), /receipt_conflict/);
	assert.throws(() => verifyTask(root, first, []), /grant_revoked/);
	await assert.rejects(replayBatch(root, [], "verify"), /grant_revoked/);
	const changes = [];
	for (const [file, reason] of [
		["manifest.json", "prediction_changed"],
		[`${task}.json`, "report_mismatch"],
		["inputs/js-wacz.json", "input_digest"],
	] as const) {
		const original = read(file);
		const doc = JSON.parse(original);
		if (file === "manifest.json") doc[0].ranked[0].line++;
		else if (file.startsWith("inputs")) doc.sources["index.js"] += " changed";
		else doc.result.execution = { kind: "not_reproduced" };
		writeFileSync(join(root, file), JSON.stringify(doc));
		const sums = existsSync(join(root, "checksums.json")) ? JSON.parse(read("checksums.json")) : {};
		sums[file] = hash(read(file));
		writeFileSync(join(root, "checksums.json"), JSON.stringify(sums));
		await assert.rejects(replayBatch(root, allowedProjects, "verify"), new RegExp(reason));
		changes.push({ file, reason, rehash: sums[file] });
		writeFileSync(join(root, file), original);
	}
	return { mode: "tampered_copy", runId: task, changes, denied: ["replay", "read", "cross_project"] };
}
test("two stable related failures require attribution, clean controls and independent support", () => {
	const pass: Observation[] = order.map((label) => ({ label, state: "pass" }));
	const failed = pass.map(
		(v): Observation =>
			v.label.startsWith("A") ? v : { ...v, state: "failed", binding: "import", signature: "missing" },
	);
	assert.equal(judge([], 0).kind, "not_run");
	assert.equal(judge(pass, 0).kind, "not_reproduced");
	assert.equal(judge(failed, 1).attribution, "upgrade_only");
	assert.equal(
		judge(
			failed.map((r) => ({ ...r, probe: true })),
			1,
		).attribution,
		"package_entry",
	);
	for (const patch of [
		{ signature: "changed" },
		{ binding: "foreign" },
		{ state: "unverified", reason: "timeout" },
		{ state: "pass" },
	] as const)
		assert.equal(judge([...failed.slice(0, 3), { ...failed[3], ...patch }], 1).kind, "unverified");
	assert.equal(judge([{ ...failed[0], state: "unverified" }, ...failed.slice(1)], 0).kind, "unverified");
	assert.equal(judge(failed.slice(0, 3), 0).kind, "unverified");
	assert.throws(() => jobs("ab-../../bad", allowedProjects));
});
test("sealed clients preserve execution gaps and independent history", async (t) => {
	temp(t);
	const plans = await buildPlans(archive, allowedProjects);
	const actual = plans.map((p) => verifyTask(archive, p, allowedProjects).result);
	assert.deepEqual(
		actual.map((r) => r.execution.kind),
		["regression", "not_reproduced", "unverified"],
	);
	assert.deepEqual(
		actual[0].runs.map((r) => r.executed),
		[1, 0, 1, 0],
	);
	assert(actual[1].runs.every((r) => r.executed === 1));
	const data: Receipt[] = plans[0].prediction.jobs.map((j) =>
		JSON.parse(readFileSync(join(archive, `${task}-${j.label}.json`), "utf8")),
	);
	const row = data[1].rows.find((r) => r.phase === "tree");
	assert(row);
	const tree = JSON.parse(row.text);
	tree.installed["node_modules/glob"] = "8.1.0";
	row.text = JSON.stringify(tree);
	row.sha256 = hash(row.text);
	assert.equal(report(plans[0], data).execution.kind, "unverified");
});
test("real Durable restarts and controlled service and evidence faults", async (t) => {
	const restarts: Awaited<ReturnType<typeof restart>>[] = [];
	for (const point of [
		"not_accepted",
		"running",
		"done",
		"unknown",
		"revoked",
		"before_settlement",
		"before_report",
	]) {
		await t.test(point, async (sub) => {
			restarts.push(await restart(sub, point));
		});
	}
	const probes = { restarts, rate: await rateLimit(t), timeout: await timeout(t), corruption: await tamper(t) };
	assert.equal(restarts.length, 7);
	if (action === "record") storeOnce(archive, "recovery.json", `${JSON.stringify(probes, null, 2)}\n`);
});
