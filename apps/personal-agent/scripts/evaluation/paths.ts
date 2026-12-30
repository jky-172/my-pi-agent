// Development-only paired strategy runner and read-only verification.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, release, totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { arr, compile, int, lit, nullable, obj, oneOf, type Static, str, union } from "@earendil-works/pi-schema";
import { namedImport } from "../../src/analysis/import-index.ts";
import { versions } from "../../src/analysis/snapshots.ts";
import { type EvalCase, manifestPath, manifestValidator } from "../../src/dataset.ts";
import { extractChanges } from "../../src/extraction.ts";
import { withAgent } from "../../src/runtime/startup.ts";
import { isolated } from "../proactive-fixtures.ts";
import {
	loadPathCases,
	type PathInput,
	type PathPrediction,
	type PathStrategy,
	predictPath,
	preparePathInput,
} from "./path-match.ts";
import { referencePath } from "./path-reference.ts";
import { type PathResult, scorePaths, uniqueUpgrades } from "./path-score.ts";

export {
	loadPathCases,
	preparePathInput,
	predictPath,
	type PathPrediction,
	type PathInput,
	type PathStrategy,
	scorePaths,
	type PathResult,
};

const strategies = ["V1", "V2"] as const;
const prediction = obj({
	projectSnapshotRef: str(),
	impact: oneOf(["affected", "not_found", "uncertain"]),
	reason: str(),
	locations: arr(namedImport),
	candidates: arr(namedImport),
	notification: oneOf(["send", "skip", "review"]),
});
const identity = { caseId: str(), strategy: oneOf(strategies), runId: str() };
const observed = union([
	obj({
		...identity,
		status: lit("completed"),
		inputHash: str(),
		prediction,
		reference: nullable(prediction),
		outside: arr(int()),
		levels: arr(oneOf(["path_verified", "symbol_only", "insufficient"])),
	}),
	obj({ ...identity, status: oneOf(["failed", "replay_missing"]), reason: str() }),
]);
const observation = compile(observed);
type Observation = Static<typeof observed>;
type Prepared = ReturnType<typeof prepare>;

const app = resolve(import.meta.dirname, "../..");
// User confirmation covers only the original v0.2 manifest.
const confirmedManifest = "7f1bcf7685af62d09dc934166e7bd298eed8a599a0abf75bd2045f27d48060ef";
const archive = [
	"manifest.json",
	"expected-runs.json",
	"inputs.jsonl",
	"observations.jsonl",
	"switch.json",
	"pairs.json",
	"report.md",
];

function hash(text: string) {
	return createHash("sha256").update(text).digest("hex");
}

function sourceDigests() {
	const files = [
		"../../package-lock.json",
		"src/dataset.ts",
		"src/analysis/import-index.ts",
		"src/analysis/impact.ts",
		"src/inbox/decision.ts",
		"src/extraction.ts",
		"src/analysis/task.ts",
		"src/tools/project.ts",
		"src/tools/find-symbol-usage.ts",
		"src/tools/fetch-release-range.ts",
		"scripts/check-dataset.ts",
		...["path-match", "path-reference", "path-score", "paths"].map((name) => `scripts/evaluation/${name}.ts`),
	];
	return Object.fromEntries(files.map((file) => [file, hash(readFileSync(join(app, file), "utf8"))]));
}

function prepare(row: EvalCase) {
	try {
		const input = preparePathInput(row);
		const changes = input.releases.flatMap((r) => extractChanges(r, input.packageName));
		const data = { input, changes };
		return { kind: "ready" as const, ...data, inputHash: hash(JSON.stringify(data)) };
	} catch (error) {
		if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "snapshot_missing"))
			return { kind: "replay_missing" as const };
		throw error;
	}
}

function plan(rows: EvalCase[]) {
	return rows.flatMap(({ caseId }) =>
		strategies.map((strategy) => ({ caseId, strategy, runId: `${caseId}-${strategy}` })),
	);
}

// This is a manifest rehearsal. V1 is never registered as a production skill.
function rehearse(a: Observation, b: Observation, item?: Prepared) {
	if (a.status !== "completed" || b.status !== "completed") return { status: "not_run" };
	assert.equal(a.caseId, "D01");
	assert.equal(b.caseId, "D01");
	const predictions = { V1: a.prediction, V2: b.prediction };
	const queue = new Map<string, PathStrategy>();
	let active: PathStrategy = "V1";
	function admit(event: string) {
		if (!queue.has(event)) queue.set(event, active);
	}
	function complete(event: string) {
		const pinned = queue.get(event);
		assert(pinned);
		const prediction = item?.kind === "ready" ? predictPath(item.input, item.changes, pinned) : predictions[pinned];
		assert.deepEqual(prediction, predictions[pinned]);
		const { impact, notification } = prediction;
		return { event, pinned, active, impact, notification };
	}
	admit("E1");
	active = "V2";
	admit("E2");
	admit("E1");
	const first = complete("E1");
	active = "V1";
	admit("E3");
	admit("E2");
	const events = [first, complete("E2"), complete("E3")];
	assert.deepEqual(
		events.map((e) => e.pinned),
		["V1", "V2", "V1"],
	);
	assert.equal(queue.size, 3);
	return {
		status: "completed",
		scope: "manifest_only",
		inputHash: a.inputHash,
		activeSequence: ["V1", "V2", "V1"],
		events,
	};
}

function jsonLines(rows: unknown[]) {
	return `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`;
}

function checksums(directory: string) {
	return Object.fromEntries(archive.map((file) => [file, hash(readFileSync(join(directory, file), "utf8"))]));
}

export async function runPaths(directory: string) {
	const rows = loadPathCases();
	const manifestHash = hash(readFileSync(manifestPath, "utf8"));
	assert.equal(manifestHash, confirmedManifest, "Development labels changed since confirmation");
	const prepared = rows.map(prepare);
	const runs = plan(rows);
	const inputs = jsonLines(prepared);
	mkdirSync(dirname(resolve(directory)), { recursive: true });
	mkdirSync(directory);
	const write = (file: string, data: string) => writeFileSync(join(directory, file), data, { flag: "wx" });
	const save = (file: string, data: unknown) => write(file, `${JSON.stringify(data, null, 2)}\n`);
	const git = (ref: string) => execFileSync("git", ["rev-parse", ref], { cwd: app, encoding: "utf8" }).trim();
	save("manifest.json", {
		protocol: "dev-paths-1",
		batchId: randomUUID(),
		startedAt: new Date().toISOString(),
		commit: git("HEAD"),
		durableTree: git("HEAD:packages/durable/src"),
		sourceDigests: sourceDigests(),
		environment: {
			node: process.version,
			os: process.platform,
			release: release(),
			architecture: process.arch,
			sqlite: process.versions.sqlite,
			cpu: cpus()[0]?.model,
			memoryBytes: totalmem(),
		},
		split: "dev",
		datasetVersion: rows[0].datasetVersion,
		annotationSpec: "0.2",
		manifestHash,
		inputsHash: hash(inputs),
		versions,
		review: { ownerConfirmed: "2026-12-15", session: ["D01", "D02", "D06", "D09"], independentReview: false },
		strategies,
		planned: runs.length,
		holdout: { plannedPairs: 4, real: 3, synthetic: 1, status: "not_run" },
		model: null,
		modelRequests: 0,
		delivery: false,
		productionSwitch: false,
	});
	save("expected-runs.json", runs);
	write("inputs.jsonl", inputs);
	const observations: Observation[] = [];
	await isolated((dir) =>
		withAgent(dir, async (host) => {
			for (const [i, row] of rows.entries()) {
				const item = prepared[i];
				for (const run of runs.filter((r) => r.caseId === row.caseId)) {
					if (item.kind === "replay_missing") {
						observations.push({ ...run, status: item.kind, reason: "missing_fixture" });
						continue;
					}
					const { input, inputHash, changes } = item;
					try {
						const result = predictPath(input, changes, run.strategy);
						const reference =
							run.strategy === "V2"
								? await referencePath(host, row.caseId, row.releaseSnapshotRefs, input)
								: null;
						observations.push({
							...run,
							status: "completed",
							inputHash,
							prediction: result,
							reference,
							outside: input.outside,
							levels: changes.map((c) => c.evidenceLevel),
						});
					} catch (error) {
						observations.push({
							...run,
							status: "failed",
							reason: error instanceof Error ? error.name : "reference_error",
						});
					}
				}
			}
		}),
	);
	write("observations.jsonl", jsonLines(observations));
	save("switch.json", rehearse(observations[0], observations[1], prepared[0]));
	const result = summarize(rows, observations);
	save("pairs.json", result);
	write("report.md", render(result));
	save("checksums.json", checksums(directory));
	return result;
}

function summarize(rows: EvalCase[], observations: Observation[]) {
	assert.deepEqual(
		observations.map(({ caseId, strategy, runId }) => ({ caseId, strategy, runId })),
		plan(rows),
		"Run plan mismatch",
	);
	const v1 = new Map<string, PathResult>(),
		v2 = new Map<string, PathResult>();
	const distinct = uniqueUpgrades(rows);
	const wins = { V1: 0, V2: 0, tied: 0, incomplete: 0 };
	const pairs = rows.map((row, i) => {
		const a = observations[2 * i],
			b = observations[2 * i + 1];
		for (const trial of [a, b]) {
			const scores = trial.strategy === "V1" ? v1 : v2;
			if (trial.status !== "replay_missing")
				scores.set(row.caseId, trial.status === "completed" ? trial.prediction : "failed");
		}
		const { kind, notification } = row.expectedOutcome;
		const base = {
			caseId: row.caseId,
			truth: kind,
			expectedNotification: notification,
			uniqueUpgrade: distinct.includes(row),
		};
		if (a.status !== "completed" || b.status !== "completed") {
			if (base.uniqueUpgrade && kind !== "excluded") wins.incomplete++;
			return { ...base, status: "incomplete" as const };
		}
		assert.equal(a.inputHash, b.inputHash, "Mismatched paired input");
		assert.equal(a.reference, null);
		assert(b.reference);
		const V1 = a.prediction,
			V2 = b.prediction;
		if (base.uniqueUpgrade && kind !== "excluded") {
			if (V1.impact === V2.impact || (V1.impact !== kind && V2.impact !== kind)) wins.tied++;
			else if (V1.impact === kind) wins.V1++;
			else wins.V2++;
		}
		const reason = kind === "uncertain" ? row.expectedOutcome.reason : null;
		return {
			...base,
			status: "completed" as const,
			V1: V1.impact,
			V2: V2.impact,
			suggestionV1: V1.notification,
			suggestionV2: V2.notification,
			expectedReason: reason,
			reason: V2.reason,
			reasonMatches: reason ? reason === V2.reason : null,
			expectedLevels: row.expectedOutcome.changes.map((c) => c.evidenceLevel),
			observedLevels: b.levels,
			excluded:
				kind === "excluded" ? row.expectedOutcome.changes.every((c) => b.outside.includes(c.releaseId)) : null,
			hostAgrees: isDeepStrictEqual(V2, b.reference),
		};
	});
	const groups = [...new Set(rows.map((r) => r.groupId))].map((repository) => {
		const group = rows.filter((r) => r.groupId === repository);
		return { repository, sourceType: group[0].sourceType, V1: scorePaths(group, v1), V2: scorePaths(group, v2) };
	});
	return {
		V1: scorePaths(rows, v1),
		V2: scorePaths(rows, v2),
		groups,
		pairs,
		wins,
		validPairs: pairs.filter((p) => p.status === "completed").length,
		hostAgrees: pairs.filter((p) => p.status === "completed" && p.hostAgrees).length,
	};
}

export async function replayPaths(directory: string) {
	const read = (file: string) => readFileSync(join(directory, file), "utf8");
	assert.deepEqual(checksums(directory), JSON.parse(read("checksums.json")), "Path archive digest mismatch");
	const manifest: unknown = JSON.parse(read("manifest.json"));
	const verified = compile(
		obj(
			{ protocol: lit("dev-paths-1"), split: lit("dev"), manifestHash: str(), inputsHash: str(), planned: lit(20) },
			{ open: true },
		),
	);
	assert(verified.check(manifest));
	assert.equal(manifest.manifestHash, confirmedManifest);
	const labels = readFileSync(manifestPath, "utf8");
	assert.equal(hash(labels), manifest.manifestHash, "Label drift");
	assert.equal(hash(read("inputs.jsonl")), manifest.inputsHash, "Input drift");
	const data: unknown = JSON.parse(labels);
	assert(manifestValidator.check(data) && data.cases.length === 10 && data.cases.every((r) => r.split === "dev"));
	assert.deepEqual(plan(data.cases), JSON.parse(read("expected-runs.json")));
	const observations = read("observations.jsonl")
		.trimEnd()
		.split("\n")
		.map((line) => {
			const raw: unknown = JSON.parse(line);
			assert(observation.check(raw), "Invalid path observation");
			return raw;
		});
	const result = summarize(data.cases, observations);
	assert.deepEqual(
		rehearse(observations[0], observations[1]),
		JSON.parse(read("switch.json")),
		"Switch rehearsal drift",
	);
	assert.deepEqual(result, JSON.parse(read("pairs.json")), "Path score drift");
	assert.equal(render(result), read("report.md"), "Path report drift");
	return result;
}

function render(result: ReturnType<typeof summarize>) {
	const lines = [
		"# 依赖升级路径匹配开发集对照",
		"",
		"D01–D10 原始开发清单含 9 例合成、1 例真实节选。2026-12-15 所有者在会话中确认 D01、D02、D06、D09，原档及历史状态未改。没有独立双标。4 对留出均为 not_run，不做策略切换。",
		"",
		`完整配对 ${result.validPairs}/10，V2 与当前宿主判定、位置和提醒建议一致 ${result.hostAgrees}/10。模型请求 0，未发送提醒。独立的 switch.json 仅演练实验清单的入队版本固定与回退。`,
		"",
		"| 样例 | 预期影响 / 建议 | V1 包名 | V2 完整入口 | V2 原因 |",
		"|---|---|---|---|---|",
	];
	for (const p of result.pairs)
		lines.push(
			p.status === "completed"
				? `| ${p.caseId} | ${p.truth} / ${p.expectedNotification} | ${p.V1} / ${p.suggestionV1} | ${p.V2} / ${p.suggestionV2} | ${p.reason} |`
				: `| ${p.caseId} | ${p.truth} / ${p.expectedNotification} | 未完成 | 未完成 | 见 observations.jsonl |`,
		);
	lines.push(
		"",
		"D03 与 D10 仅偏好不同，影响与位置计一次，提醒分别计。D06 的区间排除与最终建议分开核对。D09 的原标注原因是 missing_export_name，原文缺符号时不从项目补全。",
		"",
		"| 策略 | TP / FP / FN | Precision | Recall | F1 | 误报率 | 漏报率 | 确定覆盖 | 待核实 | 行位置集合完全命中 | 建议正确 |",
		"|---|---|---|---|---|---|---|---|---|---|---|",
	);
	for (const key of strategies) {
		const score = result[key];
		if (score.status === "not_run") continue;
		const m = score.impact;
		const metrics = [m.precision, m.recall, m.f1, m.fpr, m.fnr, m.coverage, m.review, score.locations.exact].map(
			({ numerator, denominator }) => (denominator ? `${numerator}/${denominator}` : "N/A"),
		);
		lines.push(
			`| ${key} | ${m.tp} / ${m.fp} / ${m.fn} | ${metrics.join(" | ")} | ${score.notifications.correct}/${score.plan.cases} |`,
		);
	}
	lines.push(
		"",
		"明确影响只有 2 正 2 负，均来自同一合成发布。待核实率在排除 D06 和偏好重复项后的 8 例中计算。列号可见，但原标签只支持行级评分。负例中的错误定位也计位置误报。见 [分仓库混淆表和逐例判定](pairs.json)、[完整观测](observations.jsonl)及[证据输入](inputs.jsonl)。不能外推到真实项目。",
		"",
	);
	return lines.join("\n");
}

if (import.meta.main) {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: { out: { type: "string" }, dir: { type: "string" }, split: { type: "string", default: "dev" } },
	});
	assert(values.split === "dev" && positionals.length <= 1, "Only development inputs are allowed");
	const mode = positionals[0] ?? "run";
	assert(
		(mode === "run" && values.out && !values.dir) || (mode === "replay" && values.dir && !values.out),
		"Use run --out <new-dir> or replay --dir <dir>",
	);
	const directory = values.out ?? values.dir;
	assert(directory);
	const result = mode === "run" ? await runPaths(directory) : await replayPaths(directory);
	console.log(render(result));
	if (result.validPairs !== 10 || result.hostAgrees !== 10) process.exitCode = 1;
}
