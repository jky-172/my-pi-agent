// Check the handoff between frozen inputs, the cited shortlist and offline publication.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { allowedProjects, authorize } from "../scripts/npm-p0/ab-plan.ts";
import { rankReview, reviewCost, reviewSource } from "../scripts/npm-p0/cited-review.ts";
import { bindOnline } from "../scripts/npm-p0/close-online.ts";
import { prepareTask } from "../scripts/npm-p0/close-paired.ts";
import { base } from "../scripts/npm-p0/inputs.ts";
import { deliver, requestReport } from "../scripts/npm-p0/project-report.ts";
import { configuration, hash } from "../scripts/npm-p0/projects.ts";
import { proof } from "../scripts/npm-p0/proof.ts";
import { acceptance } from "../scripts/npm-p0/supplements.ts";
import { evidenceView, explainLocations } from "../src/agent/location-evidence.ts";
import { startReview } from "../src/agent/location-review.ts";

test("projected setup-go prompt contains real release lines and no execution results or paths", async () => {
	const p = await prepareTask("close-setup-go");
	await bindOnline(p);
	const { input, ctx } = reviewSource(p);
	const ordinary = explainLocations(input, ctx);
	assert.equal(ordinary.kind, "static");
	assert.equal(ordinary.sites.length, 3);
	const view = evidenceView(input, startReview(ctx, "preview", "unused", configuration("live")), Date.now());
	assert(
		view.lines.some((l) => l.source.version === "7.6.0" && l.source.line === 5 && l.source.text.includes("coerce")),
	);
	assert(view.prompt.includes("coerce"));
	assert.doesNotMatch(
		view.prompt,
		/ESLint|statementHits|installer\.ts|not_reproduced|testResults|close-setup-go|ground_truth|Bearer |[A-Za-z]:\\\\/,
	);
	assert.equal(view.canQuery, false);
	assert(!view.injected.truncated);
	assert(Buffer.byteLength(view.prompt) < 16384);
	const review = await rankReview(p, "unused", join(acceptance, "proof-setup-go"), allowedProjects, "replay");
	assert(review?.receipt?.success);
	assert.equal(review.receipt.cost.confirmed, true);
	assert.equal(review.receipt.cost.requests, 4);
	assert.equal(review.receipt.cost.tools, 4);
	assert.equal(review.receipt.cost.estimatedCny, 0.0176684);
	assert.deepEqual(
		review.choice.sites.map((s) => [s.line, s.release?.version]),
		[
			[478, "7.7.0"],
			[399, "7.6.0"],
			[352, undefined],
		],
	);
	await assert.rejects(
		rankReview(p, "unused", join(acceptance, "packages"), allowedProjects, "analyze"),
		/paid_task_closed/,
	);
});

test("model receipt rejects changed price, extra requests, incomplete responses and invalid usage", () => {
	const { state, wire }: { state: Parameters<typeof reviewCost>[0]; wire: Parameters<typeof reviewCost>[1] } =
		JSON.parse(readFileSync(join(acceptance, "proof-setup-go", "proof-setup-go.json"), "utf8"));
	const send = wire.find((e) => e.kind === "provider_send");
	assert(send);
	assert.throws(() => reviewCost(state, [...wire, send]), /request_cap/);
	assert.throws(
		() =>
			reviewCost(
				state,
				wire.filter((e) => e !== wire.at(-1)),
			),
		/response_mismatch/,
	);
	assert.throws(
		() =>
			reviewCost(
				state,
				wire.map((e) => (e.kind === "tariff" ? { ...e, outputPerMillionCny: 0 } : e)),
			),
		/tariff_conflict/,
	);
	const usage = state.journal.attempts[0].usage;
	assert(usage);
	usage.cachedInput = usage.input + 1;
	assert.throws(() => reviewCost(state, wire), /invalid_usage/);
});

test("delivery verifies reconstructed contents even after a checksum rewrite and never overwrites a sealed report", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "npm-p0-delivery-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const render = (action: Parameters<typeof deliver>[1]) =>
		deliver(dir, action, "# task", { line: 9 }, [{ kind: "result" }]);
	const digest = render("analyze");
	const report = join(dir, "report.md");
	const first = statSync(report).mtimeMs;
	assert.equal(render("resume"), digest);
	assert.equal(render("replay"), digest);
	assert.equal(statSync(report).mtimeMs, first);
	const checksums = join(dir, "checksums.json");
	const table = JSON.parse(readFileSync(checksums, "utf8"));
	assert.deepEqual(Object.keys(table), ["report.md", "evidence.json", "trace.jsonl"]);
	const forged = '{"line":10}\n';
	writeFileSync(join(dir, "evidence.json"), forged);
	table["evidence.json"] = hash(forged);
	writeFileSync(checksums, JSON.stringify(table));
	assert.throws(() => render("replay"), /report_mismatch/);
	assert.throws(() => render("resume"), /report_mismatch/);
});

test("normal project requests link only matching static evidence and D09 keeps its abstention", async (t) => {
	const output = mkdtempSync(join(tmpdir(), "npm-p0-project-"));
	t.after(() => rmSync(output, { recursive: true, force: true }));
	const archive = join(base, "days-3-5");
	for (const id of ["js-public", "pi-offline"]) {
		for (const action of ["analyze", "resume", "replay"] as const)
			await requestReport(archive, id, allowedProjects, action, output);
		const facts = JSON.parse(readFileSync(join(output, id, "evidence.json"), "utf8"));
		assert.equal(facts.execution, "not_run");
		if (id === "pi-offline") {
			assert.equal(facts.report.impact.kind, "uncertain");
			assert.equal(facts.report.impact.reason, "missing_change");
			assert.equal(facts.locations, null);
			assert.equal(facts.packageDiff, "not_run");
		} else {
			assert.equal(facts.locations.top[1].line, 222);
			assert.equal(facts.packageDiff.entries[0].changes[0].kind, "default_unavailable");
		}
	}
});

test("proof permissions and fixed policies apply before publication and replay", async () => {
	for (const operation of ["analyze", "resume", "replay"] as const)
		await assert.rejects(proof("unused", "proof-setup-go", [], operation), /grant_revoked/);
	await assert.rejects(
		proof("unused", "proof-js-wacz", allowedProjects, "analyze", "js-wacz", "review"),
		/request_conflict/,
	);
	await assert.rejects(
		proof("unused", "proof-setup-go", allowedProjects, "analyze", "checkout", "review"),
		/request_conflict/,
	);
	await assert.rejects(proof("unused", "proof-../checkout", allowedProjects, "replay"), /unknown_task/);
});

test("three primary projects and the separate checkout example retain their own results", async () => {
	const rows = [];
	for (const name of ["js-wacz", "setup-go", "setup-python", "checkout"]) {
		const { execution, receipt } = await proof("unused", `proof-${name}`, allowedProjects, "replay");
		rows.push([execution, receipt?.requests ?? 0]);
	}
	assert.deepEqual(rows, [
		["regression", 0],
		["not_reproduced", 4],
		["not_reproduced", 0],
		["unverified", 0],
	]);
});

test("setup-python authorizes only its fixed task and sealed analysis never repeats the trial", async (t) => {
	const id = "proof-setup-python";
	const grant = allowedProjects.filter((g) => g.projectId === "setup-python");
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected network access"));
	assert.throws(() => authorize("ab-setup-python", grant), /unknown_task/);
	for (const command of ["analyze", "resume", "replay"] as const) {
		await assert.rejects(proof("unused", id, [], command), /grant_revoked/);
		await assert.rejects(
			proof(
				"unused",
				id,
				grant.map((g) => ({ ...g, targetVersion: "7.7.2" })),
				command,
			),
			/grant_revoked/,
		);
	}
	await assert.rejects(proof("unused", id, grant, "analyze", "setup-python", "review"), /request_conflict/);
	await assert.rejects(proof("unused", id, grant, "resume", "checkout"), /request_conflict/);
	const path = join(acceptance, id, "checksums.json");
	const stamp = statSync(path).mtimeMs;
	const expected = hash(readFileSync(path));
	for (const action of ["analyze", "resume", "replay"] as const) {
		const result =
			action === "analyze"
				? await proof("unused", id, grant, action, "setup-python", "static")
				: await proof("unused", id, grant, action);
		assert.equal(result.sums, expected);
		assert.equal(result.execution, "not_reproduced");
		assert.equal(statSync(path).mtimeMs, stamp);
	}
	assert.equal(network.mock.callCount(), 0);
});
