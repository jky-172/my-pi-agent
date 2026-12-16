// Run the predeclared denominator in order. Each directory and result file is write-once.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { release } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { baseline } from "../check-durable-baseline.ts";
import { isolated } from "../proactive-fixtures.ts";
import { core } from "./assertions.ts";
import { batch as releases } from "./batches.ts";
import { checkpoint } from "./checkpoint.ts";
import { duplicates } from "./duplicates.ts";
import { files } from "./files.ts";
import { governance } from "./governance.ts";
import { type Fixture, plan, type Run, type Scenario } from "./protocol.ts";
import { walkthrough } from "./walkthrough.ts";
import { web } from "./web.ts";

const extensions: Record<string, [string, typeof core, string]> = {
	F06: ["subscriptions", duplicates, "one unchanged task and budget"],
	F07: ["checkpoint", checkpoint, "resume at next checkpoint and compare replay"],
	F08: ["governance", governance, "complete within original budget"],
	F09: ["governance", governance, "stop after four reservations"],
	F10: ["governance", governance, "no new access after revocation"],
	F11: ["subscriptions", releases, "200 on V1 and 210 on V2"],
	F12: ["subscriptions", releases, "200/150/210/220 exactly once with 210 skipped"],
	F13: ["subscriptions", files, "reuse matching bytes or stop on broken reference"],
	F14: ["web", web, "recover acknowledged operation and enforce isolation"],
	F15: ["web", web, "single owner and one final result"],
};

function scenarios(group: string): Scenario[] {
	const cases: Scenario[] = [];
	function add(scenario: string, faultPoint: string, fixtureId: Fixture = "B") {
		const f = plan.fixtures[fixtureId];
		cases.push({
			scenario,
			faultPoint,
			fixtureId,
			category: scenario === "normal" ? "normal" : "recovery",
			expected: `${f.impact}/${f.decision}/${f.reason}`,
		});
	}
	if (group === "baseline" || group === "all") add("normal", "none");
	if (group === "walkthrough") add("F03", plan.core.F03);
	for (const [id, point] of Object.entries(plan.core)) {
		if (group === "core" || group === "all" || group === id) add(id, point);
	}
	if (group === "settlement" || group === "all")
		for (const id of plan.extensions.settlement) {
			for (const fixture of ["A", "symbol", "filtered"] as const)
				add(id, plan.core[id as keyof typeof plan.core], fixture);
		}
	for (const [scenario, points] of Object.entries(plan.extensions)) {
		if (scenario === "settlement") continue;
		const [suite, , expected] = extensions[scenario];
		if (!["all", suite, scenario].includes(group)) continue;
		for (const faultPoint of new Set(points)) {
			const stop = scenario === "F09" || scenario === "F10" || faultPoint.startsWith("snapshot_");
			const control = (scenario === "F12" && faultPoint !== "batch") || faultPoint === "isolation";
			cases.push({
				scenario,
				faultPoint,
				fixtureId: "B",
				expected,
				category: stop ? "stop" : control ? "control" : "recovery",
			});
		}
	}
	return cases;
}

function environment() {
	const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trimEnd();
	const paths = git(
		"ls-files",
		"--cached",
		"--others",
		"--exclude-standard",
		"-z",
		"--",
		"src",
		"scripts",
		"test",
		"web/src",
		"package.json",
		"experiments/reliability/plan.json",
		"fixtures/projects/project-a",
		"fixtures/projects/project-b",
		"fixtures/projects/barrel",
		"fixtures/releases/legacy-2.json",
		"fixtures/releases/symbol.json",
		"fixtures/releases/symbol-passive.json",
	)
		.split("\0")
		.filter(Boolean)
		.sort();
	const hash = createHash("sha256");
	const inputs: Record<string, string> = {};
	for (const file of paths) {
		const digest = createHash("sha256").update(readFileSync(file)).digest("hex");
		hash.update(file).update("\0").update(digest);
		if (file.startsWith("fixtures/")) inputs[file] = digest;
	}
	return {
		...baseline,
		os: process.platform,
		release: release(),
		arch: process.arch,
		workspace: git(
			"status",
			"--porcelain",
			"--untracked-files=all",
			"--",
			":/",
			":(exclude,top)apps/personal-agent/experiments/reliability/*/*",
		).split("\n"),
		sourceHash: hash.digest("hex"),
		inputs,
	};
}

export async function runBatch(group: string, batch: string, repeat?: number, out?: string, point?: string) {
	if (group === "walkthrough") {
		assert(!repeat || repeat === 1, "The browser walkthrough saves a single set of screenshots");
		repeat = 1;
	}
	const experimentId = randomUUID();
	const directory = out ?? join(".artifacts", "reliability", experimentId);
	const runs: Run[] = scenarios(group)
		.filter((spec) => !point || spec.faultPoint === point)
		.flatMap((spec) =>
			Array.from(
				{
					length:
						repeat ??
						(spec.scenario === "F15"
							? plan.extensions.F15.length
							: Object.hasOwn(plan.core, spec.scenario) && spec.fixtureId === "B"
								? plan.consecutive
								: 1),
				},
				() => ({ ...spec, runId: randomUUID(), attempts: [], manual: 0, status: "not_run" as const }),
			),
		);
	assert(runs.length && runs.length <= 1000, "invalid group or repetition count");
	const manifest = {
		batch,
		experimentId,
		environment: environment(),
		startedAt: new Date().toISOString(),
		group,
		plan,
		planned: runs.length,
		runs,
	};
	mkdirSync(directory, { recursive: true });
	writeFileSync(
		join(directory, "manifest.json"),
		JSON.stringify(
			{
				...manifest,
				runs: runs.map((r) => r.runId),
				cases: runs.map(({ scenario, fixtureId, faultPoint, category, expected }) => ({
					scenario,
					fixtureId,
					faultPoint,
					category,
					expected,
				})),
			},
			null,
			2,
		),
		{ flag: "wx" },
	);
	console.log(directory);
	const journal = join(".artifacts", "reliability", experimentId);
	mkdirSync(journal, { recursive: true });
	for (const run of runs) {
		try {
			await isolated(async (temp) => {
				await (extensions[run.scenario]?.[1] ?? core)(run, temp);
				if (group === "walkthrough") await walkthrough(run, temp, directory);
			});
			run.status = "passed";
		} catch (error) {
			if (run.status === "not_run")
				run.status = /EPERM|EACCES|CHROMIUM_BIN|Chromium exited/.test(String(error)) ? "blocked" : "failed";
			run.difference = error instanceof Error ? error.stack : String(error);
		}
		console.log(run.scenario, run.fixtureId, run.faultPoint, run.status, run.difference ?? "");
		writeFileSync(join(journal, `${run.runId}.json`), JSON.stringify(run), { flag: "wx" });
		if (
			run.status !== "passed" &&
			(run.category === "normal" || (Object.hasOwn(plan.core, run.scenario) && run.fixtureId === "B"))
		)
			break;
	}
	writeFileSync(
		join(directory, "results.json"),
		JSON.stringify({ ...manifest, finishedAt: new Date().toISOString() }),
		{ flag: "wx" },
	);
	return runs;
}
if (import.meta.main) {
	const { values } = parseArgs({
		options: {
			group: { type: "string", default: "all" },
			point: { type: "string" },
			batch: { type: "string", default: "local" },
			repeat: { type: "string" },
			out: { type: "string" },
		},
	});
	const repeat = values.repeat === undefined ? undefined : Number(values.repeat);
	assert(repeat === undefined || (Number.isSafeInteger(repeat) && repeat > 0 && repeat <= 100));
	const runs = await runBatch(values.group, values.batch, repeat, values.out, values.point);
	if (runs.some((r) => r.status !== "passed")) process.exitCode = 1;
}
