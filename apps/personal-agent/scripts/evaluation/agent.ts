// Offline execution and read-only replay. Only the budgeted parent entry point can supply a live transport.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { arch, cpus, platform, release, totalmem } from "node:os";
import { dirname, join } from "node:path";
import { analysisPrompt } from "../../src/agent/context.ts";
import { settings } from "../../src/agent/model.ts";
import { versions } from "../../src/analysis/snapshots.ts";
import { type Governance, observeGovernance, probePlan, scoreGovernance } from "./agent-governance.ts";
import { type EvaluationModel, historical, report, type Summary } from "./agent-report.ts";
import { type Provider, type Run, runCase, schedule } from "./agent-runs.ts";
import { gold, scorePairs, scoreRun } from "./agent-score.ts";

function digest(data: Buffer | string) {
	return createHash("sha256").update(data).digest("hex");
}

function expected(provider: Provider["kind"], permitM2: boolean, modelId?: EvaluationModel) {
	// The original schedule is pinned by the week 9 provenance check. Only rebind the selected model.
	const plan = schedule(true, provider).map((row) => ({
		...row,
		config:
			modelId === undefined
				? row.config
				: settings(provider, row.config.start, { PA_MODEL_ID: modelId, PA_GLM_POLICY: "baseline" }),
	}));
	return {
		provider,
		permitM2,
		primary: plan.filter((p) => p.arm !== "M2"),
		conditional: plan.filter((p) => p.arm === "M2"),
		trigger: "successful_host_prefetch_requested_again_in_M1",
		gold,
		governance:
			provider === "faux"
				? { probes: probePlan, contests: 10, recovery: "H", batch: "batch", permissions: ["A", "B", "C", "E"] }
				: null,
	};
}

function environment() {
	const app = join(import.meta.dirname, "../..");
	const git = (ref: string) => execFileSync("git", ["rev-parse", ref], { cwd: app, encoding: "utf8" }).trim();
	const sources = ["agent", "agent-governance", "agent-report", "agent-runs", "agent-score"].map(
		(f) => `scripts/evaluation/${f}.ts`,
	);
	sources.push(
		"src/agent/model.ts",
		"src/agent/context.ts",
		"src/agent/analysis-agent.ts",
		"src/agent/faux.ts",
		"src/tools/agent-tools.ts",
	);
	return {
		commit: git("HEAD"),
		durable: git("HEAD:packages/durable/src"),
		lock: digest(readFileSync(join(app, "../../package-lock.json"))),
		sourceSha256: Object.fromEntries(sources.map((f) => [f, digest(readFileSync(join(app, f)))])),
		os: [platform(), release(), arch()].join(" "),
		cpu: cpus()[0]?.model,
		memory: totalmem(),
		node: process.version,
		sqlite: process.versions.sqlite,
		versions,
		promptHash: digest(analysisPrompt("upgrade-4")),
		releaseOrder: "one frozen release per task",
		repetitions: 1,
		startedAt: new Date().toISOString(),
	};
}

function write(directory: string, name: string, value: unknown) {
	writeFileSync(join(directory, name), `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", flush: true });
}
function read<T>(directory: string, name: string): T {
	return JSON.parse(readFileSync(join(directory, name), "utf8"));
}
function jsonLines<T>(directory: string, name: string): T[] {
	return readFileSync(join(directory, name), "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line));
}

function m2Decision(rows: Run[], permitM2: boolean): Summary["m2"] {
	if (!rows.some((r) => r.arm === "M1" && scoreRun(r).prefetchRepeats > 0)) return "no_prefetch_repeats";
	return permitM2 ? "triggered" : "not_authorized";
}

function compute(directory: string, provider: Provider["kind"], permitM2: boolean, modelId?: EvaluationModel): Summary {
	assert.deepEqual(read(directory, "expected-runs.json"), expected(provider, permitM2, modelId));
	const attempts = jsonLines<Run["attempts"][number]>(directory, "attempts.jsonl");
	const observations = jsonLines<Omit<Run, "attempts">>(directory, "observations.jsonl");
	const rows = observations.map((r) => ({ ...r, attempts: attempts.filter((a) => a.runId === r.id) }));
	assert.equal(
		attempts.length,
		rows.reduce((n, r) => n + r.attempts.length, 0),
	);
	const m2 = m2Decision(rows, permitM2);
	assert.equal(
		rows.some((r) => r.arm === "M2"),
		m2 === "triggered",
	);
	const paired = scorePairs(rows);
	const governance = provider === "faux" ? scoreGovernance(read<Governance>(directory, "governance.json")) : null;
	// The original archive recorded model IDs only in the task plan.
	return { provider, ...(modelId === undefined ? {} : { modelId }), m2, historical: historical(), paired, governance };
}

function checksums(directory: string, provider: Provider["kind"]) {
	const names = ["expected-runs.json", "observations.jsonl", "attempts.jsonl", "pairs.json", "report.md"];
	if (provider === "faux") names.push("governance.json");
	return Object.fromEntries(names.map((n) => [n, digest(readFileSync(join(directory, n)))]));
}

type Archive = {
	provider: Provider["kind"];
	modelId?: EvaluationModel;
	permitM2: boolean;
	files: Record<string, string>;
	sourceSha256: Record<string, string>;
	reassessment?: {
		manifestSha256: string;
		originalScorer: string;
		currentScorer: string;
		rescoredAt: string;
	};
};

const scorerPath = "scripts/evaluation/agent-score.ts";
const rawFiles = ["expected-runs.json", "observations.jsonl", "attempts.jsonl"];

// Require equality for every existing field, including failures and per-proposal error classifications.
function originalScores({ paired, ...common }: Summary) {
	type Group = Summary["paired"]["groups"]["M0"];
	const group = ({ multiStepComplete: _multi, batchedTurns: _batches, ...original }: Group) => original;
	const compare = ({ acceptance: _gate, both, ...original }: Summary["paired"]["primary"]) => ({
		...original,
		both: { left: group(both.left), right: group(both.right) },
	});
	const { M0, M1, M2 } = paired.groups;
	return {
		...common,
		paired: {
			marks: paired.marks.map(({ validSequence: _sequence, ...original }) => original),
			groups: { M0: group(M0), M1: group(M1), M2: M2 ? group(M2) : null },
			primary: compare(paired.primary),
			exploratory: paired.exploratory ? compare(paired.exploratory) : null,
		},
	};
}

function verifyProvenance(directory: string, manifest: Archive, summary: Summary) {
	const revision = manifest.reassessment;
	if (!revision) return;
	const source = join(directory, "provenance");
	const original = read<Archive>(source, "manifest.json");
	assert.equal(digest(readFileSync(join(source, "manifest.json"))), revision.manifestSha256);
	assert.equal(original.sourceSha256[scorerPath], revision.originalScorer);
	assert.equal(manifest.sourceSha256[scorerPath], revision.currentScorer);
	for (const file of rawFiles) assert.equal(manifest.files[file], original.files[file]);
	for (const file of ["pairs.json", "report.md"])
		assert.equal(digest(readFileSync(join(source, file))), original.files[file]);
	assert.deepEqual(read(source, "pairs.json"), originalScores(summary));
}

function revisedReport(summary: Summary) {
	const warning =
		summary.paired.primary.both.left.tasks === 0
			? "双方均严格成功的配对为 0。部分任务提前失败，不能把请求或 Token 总量下降解释为完成同等任务的效率改善。"
			: "";
	return (
		report(summary) +
		[
			"",
			"## 同批离线复算",
			"",
			"本次推理启动后，评分器增加有效多步、批内多提议轮数及质量门槛。复算未发出任何新请求。保留 provenance 下的首版清单、评分及报告，原计划、观察和请求逐件核对 SHA-256。逐字段核对首版分数无变化。评分器摘要见 manifest.json 的 reassessment。",
			warning,
			"",
		].join("\n")
	);
}

export function rescoreAgentLive(source: string, directory: string) {
	const original = read<Archive>(source, "manifest.json");
	assert.equal(original.provider, "siliconflow");
	assert(!original.reassessment);
	assert.deepEqual(checksums(source, original.provider), original.files);
	const summary = compute(source, original.provider, original.permitM2);
	assert.deepEqual(read(source, "pairs.json"), originalScores(summary));
	const { sourceSha256 } = environment();
	assert.equal(
		sourceSha256["scripts/evaluation/agent-runs.ts"],
		original.sourceSha256["scripts/evaluation/agent-runs.ts"],
	);
	mkdirSync(dirname(directory), { recursive: true });
	mkdirSync(directory);
	const provenance = join(directory, "provenance");
	mkdirSync(provenance);
	for (const file of [...rawFiles, "pairs.json", "report.md", "manifest.json"]) {
		const bytes = readFileSync(join(source, file));
		const target = join(rawFiles.includes(file) ? directory : provenance, file);
		writeFileSync(target, bytes, { flag: "wx", flush: true });
		assert(readFileSync(target).equals(bytes));
	}
	write(directory, "pairs.json", summary);
	writeFileSync(join(directory, "report.md"), revisedReport(summary), { flag: "wx", flush: true });
	write(directory, "manifest.json", {
		...original,
		sourceSha256,
		files: checksums(directory, original.provider),
		reassessment: {
			manifestSha256: digest(readFileSync(join(source, "manifest.json"))),
			originalScorer: original.sourceSha256[scorerPath],
			currentScorer: sourceSha256[scorerPath],
			rescoredAt: new Date().toISOString(),
		},
	});
	return replayAgentEvaluation(directory);
}

export function replayAgentEvaluation(directory: string) {
	const manifest = read<Archive>(directory, "manifest.json");
	const { provider, permitM2, modelId } = manifest;
	assert(provider === "faux" || provider === "siliconflow");
	if (modelId !== undefined) {
		assert.equal(provider, "siliconflow");
		assert(modelId === "Qwen/Qwen3-8B" || modelId === "zai-org/GLM-5.3");
	}
	assert.equal(typeof permitM2, "boolean");
	assert.deepEqual(checksums(directory, provider), manifest.files, "agent archive checksum mismatch");
	const summary = compute(directory, provider, permitM2, modelId);
	assert.deepEqual(read(directory, "pairs.json"), summary);
	verifyProvenance(directory, manifest, summary);
	assert.equal(
		readFileSync(join(directory, "report.md"), "utf8"),
		manifest.reassessment ? revisedReport(summary) : report(summary),
	);
	return summary;
}

async function evaluate(directory: string, provider: Provider, permitM2: boolean, modelId?: EvaluationModel) {
	const meta = environment();
	const plan = expected(provider.kind, permitM2, modelId);
	mkdirSync(dirname(directory), { recursive: true });
	mkdirSync(directory);
	write(directory, "expected-runs.json", plan);
	const observations = join(directory, "observations.jsonl");
	const attempts = join(directory, "attempts.jsonl");
	writeFileSync(observations, "", { flag: "wx" });
	writeFileSync(attempts, "", { flag: "wx" });
	const rows: Run[] = [];
	for (const item of [...plan.primary, ...plan.conditional]) {
		if (item.arm === "M2" && m2Decision(rows, permitM2) !== "triggered") break;
		const row = await runCase(item, provider);
		rows.push(row);
		const { attempts: turns, ...observation } = row;
		for (const turn of turns) appendFileSync(attempts, `${JSON.stringify(turn)}\n`, { flush: true });
		appendFileSync(observations, `${JSON.stringify(observation)}\n`, { flush: true });
	}
	if (provider.kind === "faux") write(directory, "governance.json", await observeGovernance());
	const summary = compute(directory, provider.kind, permitM2, modelId);
	write(directory, "pairs.json", summary);
	writeFileSync(join(directory, "report.md"), report(summary), { flag: "wx", flush: true });
	write(directory, "manifest.json", {
		...meta,
		provider: provider.kind,
		modelId,
		permitM2,
		generation: provider.kind === "faux" ? null : { temperature: 0, requestedThinking: false, retries: 0 },
		finishedAt: new Date().toISOString(),
		files: checksums(directory, provider.kind),
	});
	return replayAgentEvaluation(directory);
}

export function runAgentEvaluation(directory: string) {
	return evaluate(directory, { kind: "faux" }, true);
}

export function runAgentLive(
	directory: string,
	key: string,
	requestForRun: (runId: string) => typeof fetch,
	permitM2 = false,
	modelId: EvaluationModel = "Qwen/Qwen3-8B",
) {
	return evaluate(directory, { kind: "siliconflow", key, requestForRun }, permitM2, modelId);
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	let summary: Summary;
	if (args.length === 2 && args[0] === "--dir") summary = replayAgentEvaluation(args[1]);
	else if (args.length === 4 && args[0] === "--rescore" && args[2] === "--out")
		summary = rescoreAgentLive(args[1], args[3]);
	else if (args.length === 4 && args[0] === "--provider" && args[1] === "faux" && args[2] === "--out")
		summary = await runAgentEvaluation(args[3]);
	else
		throw new Error(
			"Usage: agent.ts --provider faux --out <new-directory> | --dir <archive> | --rescore <first-live-archive> --out <new-directory>",
		);
	const { provider, modelId, m2, paired, governance } = summary;
	console.log(JSON.stringify({ provider, modelId, m2, groups: paired.groups, governance }, null, 2));
}
