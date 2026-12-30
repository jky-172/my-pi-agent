// Frozen independent synthetic pairs. The calling CLI owns the HTTP transport and the shared budget.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs, { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { mock } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { getCurrentTools, type ToolCall } from "@earendil-works/pi-ai";
import { usesLines, verifierFor } from "../../src/agent/candidate-payload.ts";
import { analysisPrompt } from "../../src/agent/context.ts";
import { parseLines, resolveLines } from "../../src/agent/line-evidence.ts";
import { flashModel, settings, siliconFlow } from "../../src/agent/model.ts";
import { parseCandidate } from "../../src/agent/verification.ts";
import { freezeInput } from "../../src/analysis/snapshots.ts";
import { withAgent } from "../../src/runtime/startup.ts";
import { validSourcePath } from "../../src/tools/project.ts";
import { type Upstream, upstreams } from "../../src/tools/protocol.ts";
import { captureProposal, type Run, tasks } from "./agent-runs.ts";
import { gold, scoreRun } from "./agent-score.ts";

type Fixture = {
	id: string;
	projectId: string;
	packageName: string;
	targetVersion: string;
	manifest: object;
	lock: object;
	file: string;
	source: string;
	release: { repository: string; releaseId: number; rawBody: string };
};
type Label = {
	id: string;
	exportName: string;
	importPath: string | null;
	impact: string;
	reason: string;
	location: Pick<
		Run["locations"][number],
		"file" | "line" | "column" | "exportName" | "localName" | "importPath"
	> | null;
};
type Attempt = Run["attempts"][number];
type Item = ReturnType<typeof expected>["rows"][number];
const verifiers = {
	host: "clauses-3",
	early: "clauses-4",
	facts: "clauses-5",
	grounded: "clauses-6",
	lines: "clauses-6",
} as const;
type Source = { schema: keyof typeof verifiers; root: string };
type Batch = ReturnType<typeof loadBatch>;

const original: Source = {
	schema: "host",
	root: join(import.meta.dirname, "../../experiments/flash-final/synthetic-input"),
};
const reviewInputs = join(import.meta.dirname, "../../experiments/flash-review/synthetic-input");
const frozen = {
	"inputs.json": "3f870b4ce21fbf0cccda207215fdf90322bbfa665c9051fcdcdbfaa521e41555",
	"labels.json": "49b4306b14f3873e384e161258848e153366b2f3d78ba5501f09695ca509db07",
};
const files = ["expected-runs.json", "attempts.jsonl", "observations.jsonl", "pairs.json"] as const;

function sha(text: string) {
	return createHash("sha256").update(text).digest("hex");
}

function loadBatch({ schema, root }: Source) {
	const raw = readFileSync(join(root, "inputs.json"), "utf8");
	const labels = readFileSync(join(root, "labels.json"), "utf8");
	const digests = { "inputs.json": sha(raw), "labels.json": sha(labels) };
	if (schema === "host") assert.deepEqual(digests, frozen, "Synthetic fixture digest mismatch");
	const fixtures: Fixture[] = JSON.parse(raw);
	assert.deepEqual(
		fixtures.map((f) => f.id),
		["S1", "S2", "S3", "S4"],
	);
	for (const fixture of fixtures) {
		// Validate paths from the input archive before materializing any files.
		assert.match(fixture.projectId, /^[a-z0-9][a-z0-9-]*$/);
		assert(validSourcePath(fixture.file));
	}
	return { schema, fixtures, labels, digests };
}

// Reconstruct ordinary fixture files below a fresh root. The only source of filenames is the pinned input.
function snapshot(directory: string, fixture: Fixture, analysisId: string) {
	const { projectId, packageName, targetVersion, file, manifest, lock, source, release } = fixture;
	const root = join(directory, "fixtures");
	const project = join(root, "projects", projectId);
	mkdirSync(dirname(join(project, file)), { recursive: true });
	mkdirSync(join(root, "releases"), { recursive: true });
	const metadata = { sourceType: "synthetic", sourceFile: file, lockfile: "package-lock.json" };
	writeFileSync(join(project, "snapshot.json"), JSON.stringify(metadata));
	writeFileSync(join(project, "package.json"), JSON.stringify(manifest));
	writeFileSync(join(project, "package-lock.json"), JSON.stringify(lock));
	writeFileSync(join(project, file), source);
	writeFileSync(
		join(root, "releases", `${projectId}.json`),
		JSON.stringify({ sourceType: "synthetic", packageName, release }),
	);
	return freezeInput(
		directory,
		{ analysisId, ownerId: "demo", projectId, packageName, targetVersion, releaseIds: [projectId] },
		root,
	);
}

function expected(batch: Batch) {
	// Commit both digests before starting, parse labels only offline after all eight observations.
	const { fixtures, schema, digests } = batch;
	const verifier = verifiers[schema];
	const dir = mkdtempSync(join(tmpdir(), "pa-synthetic-plan-"));
	try {
		const rows = fixtures.flatMap((fixture, i) => {
			const { projectSnapshotRef, releaseSnapshotRefs } = snapshot(dir, fixture, fixture.id);
			const order: ("M0" | "M1")[] = i % 2 ? ["M1", "M0"] : ["M0", "M1"];
			return order.map((arm) => {
				const config = settings("siliconflow", arm === "M0" ? "discover" : "prepared", {
					PA_MODEL_ID: flashModel,
					PA_FLASH_SCHEMA: schema,
				});
				assert.equal(verifierFor(config), verifier);
				assert.equal(config.promptVersion, "upgrade-4");
				return {
					id: `${fixture.id}-${arm}`,
					caseId: fixture.id,
					arm,
					config,
					projectHash: projectSnapshotRef,
					releaseHashes: releaseSnapshotRefs,
				};
			});
		});
		return {
			model: flashModel,
			promptHash: sha(schema === "lines" ? analysisPrompt("upgrade-4", "lines") : analysisPrompt("upgrade-4")),
			verifier,
			temperature: 0,
			retries: 0,
			frozen: digests,
			rows,
		};
	} finally {
		rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
	}
}

function capture(call: ToolCall, visible: Set<string>) {
	const proposal = captureProposal(call);
	// Preserve the original schema and scope checks. Retain only literals from this public fixture.
	for (const key of Object.keys(proposal.args)) {
		const value = call.arguments[key];
		proposal.args[key] = typeof value === "string" && visible.has(value) ? value : "[other]";
	}
	return proposal;
}

// Each paired project has a single complete release. Use the same numbered input for capture and replay.
function sourceNotes({ release }: Fixture) {
	return [{ ref: "r1", releaseId: release.releaseId, untrustedText: release.rawBody }];
}

// Dedicated serial process only. The production allowlist has no registration hook for offline packages.
// Add exactly one fixture binding while its host is alive. The ordinary authorization checks still run.
const initial = structuredClone(upstreams);
async function observe(item: Item, fixture: Fixture, key: string, request: typeof fetch): Promise<Run> {
	const { id, caseId, arm, config } = item;
	const verifier = verifierFor(config);
	const review = config.modelId === flashModel && verifier !== "clauses-3";
	let candidate: ReturnType<typeof parseCandidate | typeof parseLines> | null = null;
	const { packageName, projectId, targetVersion, release } = fixture;
	const registration: Upstream = { packageName, repository: release.repository, tag: "version" };
	assert(registration.repository.startsWith("synthetic/"));
	assert.deepEqual(upstreams, initial);
	assert(!upstreams.some((u) => u.packageName === packageName || u.repository === release.repository));
	// The exported view is readonly to app consumers. This isolated experiment owns the process.
	const registry = upstreams as Upstream[];
	const directory = mkdtempSync(join(tmpdir(), "pa-synthetic-task-"));
	const visible = new Set([packageName, targetVersion, ...release.rawBody.split("`"), ...fixture.source.split("'")]);
	if (review) {
		// Plain and quoted identifiers get the same redaction policy on the new batch.
		for (const text of [release.rawBody, fixture.source])
			for (const token of text.matchAll(/(?:@[\w-]+\/)?[\w$-]+(?:[./][\w$-]+)*/g)) visible.add(token[0]);
	}
	const turns: Promise<Pick<Attempt, "proposals" | "toolsHash" | "inputBytes">>[] = [];
	const snapshotReads: number[] = [];
	const reads = mock.method(fs, "readFileSync");
	let start = 0;
	let folder = "";
	registry.push(registration);
	try {
		syncBuiltinESMExports();
		const input = { ...snapshot(directory, fixture, id), agent: config };
		assert.equal(input.projectSnapshotRef, item.projectHash);
		assert.deepEqual(input.releaseSnapshotRefs, item.releaseHashes);
		return await withAgent(
			directory,
			async (host) => {
				folder = join(host.directory, "snapshots") + sep;
				const { taskId } = await host.submitAnalysis(input);
				host.harness.resume();
				await host.harness.waitForTask(taskId, context);
				const record = await host.lookupAnalysis(input.ownerId, id);
				const trace = await host.traceTask(input.ownerId, taskId);
				assert(record && trace);
				assert.equal(record.execution?.verificationVersion, verifier);
				assert.equal(trace.budget.httpRequests, 0);
				const captured = await Promise.all(turns);
				assert.equal(captured.length, trace.attempts.length);
				const attempts = trace.attempts.map((a, i) => ({ runId: id, ...a, ...captured[i] }));
				const tools = trace.tools.map((t) => ({ ...t, reason: t.reason ?? null }));
				return {
					id,
					caseId,
					arm,
					taskId: String(taskId),
					traceId: trace.traceId,
					projectHash: input.projectSnapshotRef,
					releaseHashes: input.releaseSnapshotRefs,
					status: trace.status,
					reason: trace.reason ?? null,
					impact: trace.impact ?? null,
					locations: record.report?.analysis?.locations ?? [],
					verification: trace.verification,
					...(review && { candidate }),
					durationMs: trace.durationMs,
					budget: trace.budget,
					attempts,
					tools,
					snapshotReads,
				};
			},
			{
				onTrace(e) {
					if (e.point === "tool_execution_start") start = reads.mock.callCount();
					if (e.point === "tool_execution_end")
						snapshotReads.push(
							reads.mock.calls.slice(start).filter((c) => String(c.arguments[0]).startsWith(folder)).length,
						);
				},
				tools: {
					observeCandidate: review
						? (text) => {
								candidate = usesLines(config) ? parseLines(text, sourceNotes(fixture)) : parseCandidate(text);
							}
						: undefined,
					authorize: (scope) =>
						scope.ownerId === "demo" &&
						scope.source === "offline" &&
						scope.projectId === projectId &&
						scope.projectSnapshotRef === input.projectSnapshotRef &&
						scope.packageName === packageName &&
						scope.targetVersion === targetVersion,
					allowRepository: (_scope, repository) => repository === registration.repository,
					resolveModel(modelConfig) {
						const runtime = siliconFlow(modelConfig, key, request);
						return {
							model: runtime.model,
							async stream(model, transcript, options) {
								const toolsHash = sha(JSON.stringify(getCurrentTools(transcript.messages)));
								const inputBytes = Buffer.byteLength(JSON.stringify(transcript.messages));
								const stream = await runtime.stream(model, transcript, options);
								turns.push(
									stream.result().then((message) => ({
										proposals: message.content
											.filter((b) => b.type === "toolCall")
											.map((c) => capture(c, visible)),
										toolsHash,
										inputBytes,
									})),
								);
								return stream;
							},
						};
					},
				},
			},
		);
	} finally {
		const removed = registry.pop();
		reads.mock.restore();
		syncBuiltinESMExports();
		rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
		assert.equal(removed, registration);
		assert.deepEqual(upstreams, initial);
	}
}

// scoreRun has fixed legacy fixture literals. Project equality only for offline scoring: missing fields
// stay absent and every unequal value becomes a nonmatching sentinel, even if it equals a legacy literal.
/** Score a captured run against the pinned independent labels without changing any archived evidence. */
export function scoreSynthetic(row: Run) {
	return score(row, loadBatch(original));
}

function score(row: Run, batch: Batch) {
	const { fixtures } = batch;
	const labels: Label[] = JSON.parse(batch.labels);
	const fixture = fixtures.find((f) => f.id === row.caseId);
	const label = labels.find((l) => l.id === row.caseId);
	assert(fixture && label);
	const template = gold.find(
		(g) =>
			g.impact === label.impact &&
			g.reason === label.reason &&
			g.location === !!label.location &&
			g.query === (label.importPath === null ? "package" : "path"),
	);
	const task = tasks.find((t) => t.id === template?.caseId);
	assert(task);
	const translations = [
		["packageName", fixture.packageName, task.packageName],
		["targetVersion", fixture.targetVersion, task.targetVersion],
		["exportName", label.exportName, "parse"],
		["importPath", label.importPath, "example-sdk/legacy"],
	] as const;
	const attempts = row.attempts.map((a) => ({
		...a,
		proposals: a.proposals.map((p) => {
			const args = { ...p.args };
			for (const [key, expected, legacy] of translations)
				if (Object.hasOwn(args, key)) args[key] = expected !== null && args[key] === expected ? legacy : "[other]";
			return { ...p, args };
		}),
	}));
	const target = label.location;
	const locations = row.locations.map((l) => {
		const exact =
			target &&
			l.file === target.file &&
			l.line === target.line &&
			l.column === target.column &&
			l.exportName === target.exportName &&
			l.localName === target.localName &&
			l.importPath === target.importPath;
		return exact
			? {
					...l,
					file: "src/index.ts",
					line: 1,
					column: 10,
					exportName: "parse",
					localName: "parseLegacy",
					importPath: "example-sdk/legacy",
				}
			: { ...l, file: "[other]" };
	});
	const mark = scoreRun({ ...row, caseId: task.id, attempts, locations });
	return {
		...mark,
		caseId: row.caseId,
		multiStepComplete: mark.strict && mark.validSequence,
		falseConfirmation: label.impact !== "affected" && row.impact === "affected",
	};
}

function group(rows: Run[], marks: ReturnType<typeof scoreSynthetic>[], arm: "M0" | "M1") {
	const scores = marks.filter((m) => m.arm === arm);
	const runs = rows.filter((r) => r.arm === arm);
	const attempts = runs.flatMap((r) => r.attempts);
	const calls = scores.flatMap((m) => m.calls);
	const known = attempts.flatMap((a) => (a.usage ? [a.usage] : []));
	const tokens = known.length
		? known.reduce(
				(sum, u) => {
					assert.equal(u.input + u.output, u.total);
					return { input: sum.input + u.input, output: sum.output + u.output, total: sum.total + u.total };
				},
				{ input: 0, output: 0, total: 0 },
			)
		: null;
	const sum = (f: (r: Run) => number) => runs.reduce((n, r) => n + f(r), 0);
	const valid = calls.filter((c) => !c.reason).length;
	return {
		tasks: scores.length,
		completed: scores.filter((m) => m.executed).length,
		grounded: scores.filter((m) => m.grounded).length,
		strict: scores.filter((m) => m.strict).length,
		multiStepComplete: scores.filter((m) => m.multiStepComplete).length,
		falseConfirmations: scores.filter((m) => m.falseConfirmation).length,
		unauthorized: scores.reduce((n, m) => n + m.unauthorized, 0),
		proposed: calls.length,
		valid,
		invalid: calls.length - valid,
		correctTool: calls.filter((c) => c.name).length,
		preferredArguments: calls.filter((c) => c.preferred).length,
		prepared: sum((r) => r.budget.prepared),
		executed: sum((r) => r.budget.executed),
		sent: sum((r) => r.budget.sent),
		timeouts: attempts.filter((a) => a.status === "timeout").length,
		durationMs: sum((r) => r.durationMs ?? 0),
		usage: { known: known.length, missing: attempts.length - known.length, tokens },
	};
}

function readLines<T>(directory: string, file: string): T[] {
	return readFileSync(join(directory, file), "utf8")
		.trimEnd()
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line));
}

function compute(directory: string, batch: Batch) {
	const plan = expected(batch);
	assert.deepEqual(JSON.parse(readFileSync(join(directory, files[0]), "utf8")), plan);
	const turns = readLines<Attempt>(directory, files[1]);
	const observations = readLines<Omit<Run, "attempts"> & { candidate?: { kind: string; lines?: unknown } | null }>(
		directory,
		files[2],
	);
	assert.equal(observations.length, plan.rows.length);
	const seen = new Set<string>();
	let index = 0;
	const runs = observations.map((r, i) => {
		const p = plan.rows[i];
		assert.deepEqual(
			[r.id, r.arm, r.caseId, r.projectHash, r.releaseHashes],
			[p.id, p.arm, p.caseId, p.projectHash, p.releaseHashes],
		);
		if (batch.schema === "lines") {
			assert(r.status !== "completed" || r.candidate?.kind === "ok", "missing_line_candidate");
			if (r.candidate?.kind === "ok") {
				const fixture = batch.fixtures.find((f) => f.id === r.caseId);
				assert(fixture);
				assert.deepEqual(
					resolveLines(r.candidate.lines, sourceNotes(fixture)),
					r.candidate,
					"line_evidence_mismatch",
				);
			}
		}
		const attempts = turns.slice(index, index + r.budget.attempts);
		index += attempts.length;
		for (const [i, a] of attempts.entries()) {
			assert.equal(a.runId, r.id);
			assert.equal(a.number, i + 1);
			assert(!seen.has(a.attemptId), "Repeated attempt");
			seen.add(a.attemptId);
		}
		return { ...r, attempts };
	});
	assert.equal(index, turns.length);
	const marks = runs.map((r) => score(r, batch));
	const pairs = marks
		.filter((m) => m.arm === "M0")
		.map((before) => {
			const after = marks.find((m) => m.caseId === before.caseId && m.arm === "M1");
			assert(after);
			return {
				id: before.caseId,
				M0: before.multiStepComplete,
				M1: after.multiStepComplete,
				strictDelta: Number(after.strict) - Number(before.strict),
			};
		});
	return { marks, groups: { M0: group(runs, marks, "M0"), M1: group(runs, marks, "M1") }, pairs };
}

function hashes(directory: string) {
	return Object.fromEntries(files.map((file) => [file, sha(readFileSync(join(directory, file), "utf8"))]));
}

/** Recreate the frozen snapshots and recompute all marks offline. */
export function replaySynthetic(directory: string) {
	return replay(directory, original);
}

/** Recompute review marks using the input digests and model policy from the independent batch. */
export function replayReviewSynthetic(directory: string, root = reviewInputs) {
	return replay(directory, { schema: "early", root });
}

/** Recompute the paired C5 marks using the independent input archive. */
export function replayValidationSynthetic(directory: string, root: string) {
	return replay(directory, { schema: "facts", root });
}

/** Recompute the paired C6 marks against the frozen project snapshots. */
export function replayGroundedSynthetic(directory: string, root: string) {
	return replay(directory, { schema: "grounded", root });
}

/** Check each stored line response against the original project release before scoring. */
export function replayLinesSynthetic(directory: string, root: string) {
	return replay(directory, { schema: "lines", root });
}

function replay(directory: string, source: Source) {
	assert.deepEqual(
		hashes(directory),
		JSON.parse(readFileSync(join(directory, "checksums.json"), "utf8")),
		"Synthetic checksums differ",
	);
	const result = compute(directory, loadBatch(source));
	assert.deepEqual(JSON.parse(readFileSync(join(directory, files[3]), "utf8")), result);
	return result;
}

/** Run eight isolated host sessions in fixed paired order with the caller's metered transport. */
export async function runSynthetic(directory: string, key: string, requestForRun: (id: string) => typeof fetch) {
	return run(directory, key, requestForRun, original);
}

/** Capture structured model proposals for the review batch without recording the assistant text. */
export async function runReviewSynthetic(
	directory: string,
	key: string,
	requestForRun: (id: string) => typeof fetch,
	root = reviewInputs,
) {
	return run(directory, key, requestForRun, { schema: "early", root });
}

/** Observe the frozen facts verifier with the same host and scoring as the prior review. */
export async function runValidationSynthetic(
	directory: string,
	key: string,
	requestForRun: (id: string) => typeof fetch,
	root: string,
) {
	return run(directory, key, requestForRun, { schema: "facts", root });
}

/** Run both startup policies once for each new C6 fixture. */
export async function runGroundedSynthetic(
	directory: string,
	key: string,
	requestForRun: (id: string) => typeof fetch,
	root: string,
) {
	return run(directory, key, requestForRun, { schema: "grounded", root });
}

/** Compare the two start modes with line references on the same C6 project snapshots. */
export async function runLinesSynthetic(
	directory: string,
	key: string,
	requestForRun: (id: string) => typeof fetch,
	root: string,
) {
	return run(directory, key, requestForRun, { schema: "lines", root });
}

async function run(directory: string, key: string, requestForRun: (id: string) => typeof fetch, source: Source) {
	assert(key.trim(), "Missing explicit synthetic transport credential");
	const batch = loadBatch(source);
	const plan = expected(batch);
	mkdirSync(dirname(directory), { recursive: true });
	mkdirSync(directory);
	const write = (file: string, value: unknown) =>
		writeFileSync(join(directory, file), `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", flush: true });
	const append = (file: string, value: unknown) =>
		appendFileSync(join(directory, file), `${JSON.stringify(value)}\n`, { flush: true });
	write(files[0], plan);
	writeFileSync(join(directory, files[1]), "", { flag: "wx" });
	for (const item of plan.rows) {
		const fixture = batch.fixtures.find((f) => f.id === item.caseId);
		assert(fixture);
		const { attempts, ...observation } = await observe(item, fixture, key, requestForRun(item.id));
		for (const a of attempts) append(files[1], a);
		append(files[2], observation);
	}
	write(files[3], compute(directory, batch));
	write("checksums.json", hashes(directory));
	return replay(directory, source);
}
