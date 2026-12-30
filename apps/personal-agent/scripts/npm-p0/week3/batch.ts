// Seal and replay the development study. The scoring side opens only after the static and public seals verify.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { safeRead } from "../../../src/tools/project.ts";
import { glmReserve } from "../../evaluation/budget.ts";
import { storeOnce } from "../ab-session.ts";
import { base } from "../inputs.ts";
import { hash } from "../projects.ts";
import { answers } from "./answers.ts";
import { dir, ids } from "./cases.ts";
import { publicBatch } from "./diagnostics.ts";
import { history } from "./history.ts";
import { replayJelly } from "./jelly.ts";
import { budget, prompts, type RecordRow, verifyBudget } from "./protocol.ts";
import { type Label, type ScoreInput, score } from "./score.ts";
import { verifyScreen } from "./screen.ts";
import { lines, type StaticCase, staticBatch } from "./static.ts";

const app = join(import.meta.dirname, "../../..");
const groups = ["A", "B", "C", "D", "E"];
const version = "w3-dev-1";
function readRows<T>(name: string): T[] {
	return safeRead(dir, name)
		.trimEnd()
		.split("\n")
		.map((v) => JSON.parse(v));
}

export function verifyPlan(rows: RecordRow[], expected: RecordRow[]) {
	assert.equal(rows.length, ids.length * groups.length, "plan_size");
	return ids.map((id, i) => {
		const start = i * groups.length;
		const unit = rows.slice(start, start + groups.length);
		for (const [j, row] of unit.entries()) {
			assert(row.caseId === id && row.group === groups[j], "wrong_cell");
			assert.equal(row.phase, j < 3 ? "static" : "public", "phase_error");
			assert.equal(row.microCny, row.usage.microCny, "charge_mismatch");
		}
		const usage = verifyBudget(
			unit.map((r) => r.usage),
			budget.authorizedMicroCny,
		);
		assert.deepEqual(unit, expected.slice(start, start + groups.length), "changed_prediction");
		return { caseId: id, ...usage };
	});
}

function selection(cases: StaticCase[]) {
	const raw: {
		titles: Record<string, [string, string, string][]>;
		selected: { repo: string; n: number; parent: string[]; sha: string; files: string[] }[];
	} = JSON.parse(safeRead(dir, "search.json"));
	const reviewed = Object.entries(raw.titles).flatMap(([query, items]) =>
		items.map(([url, title]) => {
			const chosen = raw.selected.find((s) => url === `https://github.com/${s.repo}/pull/${s.n}`);
			if (chosen) {
				const c = cases.find((s) => s.info.repo === chosen.repo);
				assert(
					c &&
						chosen.parent.length === 1 &&
						chosen.parent[0] === c.info.sha &&
						chosen.sha === c.task.plan.sides.B.sha,
				);
				assert.deepEqual(chosen.files, ["package-lock.json", "package.json"]);
				return { url, reason: "selected", caseId: c.info.caseId };
			}
			const reason = /workflows?|actions\/(?:upload|download)-artifact|Node.js version/i.test(title)
				? "workflow"
				: query.startsWith("actions/")
					? "reserved_toolkit_or_non_npm"
					: title.includes("github.com/google/uuid")
						? "go_module"
						: title.includes("@types/")
							? "multi_dependency"
							: url.includes("/toolkit/")
								? "workspace"
								: cases.some((c) => url.startsWith(`https://github.com/${c.info.repo}/`))
									? "existing_client"
									: "slots_filled";
			return { url, reason, caseId: null };
		}),
	);
	assert.equal(reviewed.filter((r) => r.caseId).length, 2);
	return { found: reviewed.length, distinct: new Set(reviewed.map((r) => r.url)).size, reviewed };
}

function inventory(cases: StaticCase[]) {
	const local = (folder: string) =>
		readdirSync(join(app, folder), { withFileTypes: true })
			.filter((f) => f.isFile() && /\.(ts|py)$/.test(f.name))
			.map((f) => `${folder}/${f.name}`);
	const code = [
		...local("scripts/npm-p0/week3").filter((f) => !f.endsWith("/replay.ts")),
		...[
			"ab-plan.ts",
			"ab-session.ts",
			"inputs.ts",
			"projects.ts",
			"registry.ts",
			"ab_inputs.py",
			"ab_worker.py",
			"case.py",
			"isolate.py",
			"prefetch.py",
			"prepare.py",
			"python_case.py",
			"source.py",
		].map((f) => `scripts/npm-p0/${f}`),
		...local("src/agent"),
		...local("src/analysis"),
		"scripts/evaluation/budget.ts",
		"scripts/evaluation/claims.ts",
		"src/tools/project.ts",
		"package.json",
		"../../package-lock.json",
	];
	const frozen = [
		"protocol.md",
		"selection.md",
		"search.json",
		"inputs.jsonl",
		"timings.json",
		"static.jsonl",
		"static-seal.json",
		"static-evidence.jsonl",
		"prediction-seal.json",
		"public.jsonl",
		"predictions.jsonl",
		"rule-predictions.jsonl",
		"scoring/locations.jsonl",
	];
	for (const folder of ["evidence", "screen", "jelly"]) {
		for (const file of readdirSync(join(dir, folder), { recursive: true, withFileTypes: true })) {
			if (file.isFile())
				frozen.push(
					join(file.parentPath, file.name)
						.slice(dir.length + 1)
						.replaceAll("\\", "/"),
				);
		}
	}
	const prior = cases
		.flatMap(({ info }) => [info.source, info.oldPackage, info.newPackage])
		.filter((f) => !f.startsWith("week-3/"));
	const checks = (root: string, files: string[]) =>
		Object.fromEntries(files.sort().map((f) => [f, hash(readFileSync(join(root, f)))]));
	return {
		version,
		ids,
		groups,
		budget,
		prompts,
		host: { node: process.version, typescript: ts.version },
		code: checks(app, code),
		prior: checks(base, prior),
		files: checks(dir, frozen),
	};
}

export function rebuild(mode: "archive" | "verify", root?: string) {
	if (mode === "verify") assert.equal(hash(safeRead(dir, "checksums.json")), root, "changed_archive");
	const cases = staticBatch("verify");
	const items = publicBatch(cases, "verify");
	assert.equal(
		hash(safeRead(dir, "prediction-seal.json")),
		"7d3b6f14b9073d5eb6a952cc915b1e5bfbf438904624e26661de1ea13320e923",
		"unsealed_public_batch",
	);
	const rows = readRows<RecordRow>("predictions.jsonl");
	const totals = verifyPlan(
		rows,
		items.flatMap((i) => i.rows),
	);
	const rules = readRows<RecordRow>("rule-predictions.jsonl");
	assert.deepEqual(
		rules,
		items.map((i) => i.R),
	);
	const manifest = inventory(cases);
	const outputs: Record<string, string> = {};
	function save(name: string, data: string) {
		if (mode === "archive") storeOnce(dir, name, data);
		outputs[name] = hash(data);
		assert.equal(hash(safeRead(dir, name)), outputs[name], `changed:${name}`);
	}
	const trace = history(cases);
	const prior = trace.map(({ runId, total, afterFirst, lookups, elapsedMs }) => ({
		runId,
		total,
		afterFirst,
		lookups,
		elapsedMs,
	}));
	const screen = verifyScreen();
	const jelly = replayJelly();
	const pending = rows
		.filter((r) => r.status === "not_run")
		.map(({ caseId, group, reason, inputDigest }) => ({ caseId, group, reason, inputDigest }));
	const perRequest = Math.ceil(glmReserve / 10);
	const perTask = budget.requests * perRequest;
	const costs = {
		budget,
		totals,
		pending,
		prior,
		newLiveRequests: 0,
		replayMicroCny: 0,
		sharedProposals: 0,
		reuseMicroCny: 0,
		referenceOnlyMicroCny: { perRequest, perTask, sixTasks: ids.length * perTask, formal24: 24 * perTask },
		timing: items.map(({ publication: p }, i) => ({ ...cases[i].timing, rounds: p.rounds })),
	};
	const labels = answers(cases.map((c) => c.task));
	save("labels.jsonl", lines(labels));
	const {
		rows: scored,
		groups: metrics,
		pairs,
		blind,
	} = score(readRows<ScoreInput>("inputs.jsonl"), [...rows, ...rules], readRows<Label>("labels.jsonl"));
	const planned = scored.filter((r) => r.group !== "R");
	const controls = scored.filter((r) => r.group === "R");
	const results = { version, rows: planned, controls, groups: metrics, screen, jelly };
	const summary = cases.map(({ info, details }, i) => {
		const one = planned.filter((r) => r.caseId === info.caseId);
		const B = one[1],
			D = one[3],
			R = controls[i];
		const sites = (r: typeof B) => r.top.map(({ kind, file, line, column }) => `${kind} ${file}:${line}:${column}`);
		return {
			caseId: info.caseId,
			from: info.from,
			to: info.to,
			known: info.knownAnswer,
			tsNamed: info.tsNamed,
			scanned: details.scanned,
			pool: details.ranked.length,
			releaseCount: details.releases.length,
			mentions: details.mentions.length,
			ruleMoves: details.ruleOrder.filter((id, j) => id !== details.ranked[j].id).length,
			delta: info.delta.length,
			arms: one.map((r) => ({ group: r.group, status: r.status, reason: r.reason, decision: r.decision })),
			B: sites(B),
			R: sites(R),
			D: sites(D),
			outcome: labels[i].outcome,
			independent: labels[i].independent,
		};
	});
	save("blind-review.jsonl", lines(blind));
	for (const [name, data] of Object.entries({
		"results.json": results,
		"pairs.json": pairs,
		"history.json": trace,
		"comparison.json": summary,
		"costs.json": costs,
		"selection.json": selection(cases),
	}))
		save(name, `${JSON.stringify(data, null, 2)}\n`);
	const raw = `${JSON.stringify({ ...manifest, outputs }, null, 2)}\n`;
	if (mode === "archive") storeOnce(dir, "checksums.json", raw);
	assert.equal(hash(safeRead(dir, "checksums.json")), hash(raw), "manifest_drift");
	return { digest: hash(raw), cells: planned.length, summary, metrics, pairs, screen, jelly };
}
if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), ["archive"]);
	console.log(rebuild("archive").digest);
}
