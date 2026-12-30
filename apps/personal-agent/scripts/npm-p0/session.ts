// One guarded Durable session per client ID. Only published snapshots and public projections leave it.
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { compile } from "@earendil-works/pi-schema";
import { verifierFor } from "../../src/agent/candidate-payload.ts";
import { lineSchema } from "../../src/agent/line-evidence.ts";
import { scriptedModel } from "../../src/agent/model.ts";
import { archivableReviews } from "../../src/agent/release-review.ts";
import { candidateSchema } from "../../src/agent/verification.ts";
import { taskContext } from "../../src/analysis/execution.ts";
import { canReadAnalysis } from "../../src/analysis/report.ts";
import { sameInput, verifySnapshots } from "../../src/analysis/snapshots.ts";
import { load, save } from "../../src/analysis/store.ts";
import type { AnalysisTrace, ToolPolicy } from "../../src/analysis/task.ts";
import { requireManualSession, withAgent } from "../../src/runtime/startup.ts";
import { createUsageSearch } from "../../src/tools/find-symbol-usage.ts";
import { safeRead } from "../../src/tools/project.ts";
import { toolNames } from "../../src/tools/protocol.ts";
import {
	acquire,
	type Binding,
	checkBinding,
	closeGrant,
	configuration,
	type Grant,
	hash,
	type Mode,
	paid,
	permissions,
	projectMode,
	provenance,
	retest,
} from "./projects.ts";
import { replay } from "./recompute.ts";
import { emptyReview, liveRuntime, type Page, releasePages } from "./transport.ts";

export type Options = {
	root: string;
	archive: string;
	allowed: Grant[];
	id: string;
	start?: { projectId: string; mode: Mode };
	request: typeof fetch;
	onTrace?: (e: AnalysisTrace) => void;
};
function json(path: string, value: unknown) {
	writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", flush: true });
}
export async function run({ root, archive, allowed, id, start, request, onTrace }: Options) {
	assert.match(id, /^[a-z][a-z0-9-]{0,47}$/);
	const dir = join(root, id === closeGrant.analysisId ? id : `task-${id}`);
	const file = join(dir, "binding.json");
	const mode = projectMode(id);
	const out = join(archive, mode, id);
	if (start) {
		assert.equal(mode, start.mode, "model_conflict");
		const grant = allowed.find((g) => g.projectId === start.projectId);
		assert(grant, "scope_denied");
		if (mode === "live") assert.deepEqual(grant, paid.project);
	}
	if (id === paid.analysisId) assert(existsSync(file), "original_run_closed");
	if (!existsSync(file)) assert(start && !existsSync(out), "missing_binding");
	else checkBinding(JSON.parse(safeRead(dir, "binding.json")), id, allowed);
	const tools: ToolPolicy = { authorize: () => false };
	const events = join(dir, "events.jsonl");
	function log(e: object) {
		appendFileSync(events, `${JSON.stringify({ at: new Date().toISOString(), ...e })}\n`, { flush: true });
	}
	return withAgent(
		dir,
		async (host) => {
			await requireManualSession(host.harness);
			const frozen = id === retest.analysisId ? await frozenInputs(allowed) : undefined;
			let binding: Binding;
			if (existsSync(file)) {
				binding = JSON.parse(safeRead(dir, "binding.json"));
				if (start) assert.equal(binding.grant.projectId, start.projectId, "request_conflict");
			} else {
				const grant = allowed.find((g) => g.projectId === start?.projectId);
				assert(grant && !existsSync(out) && !(await host.lookupAnalysis("demo", id)), "missing_binding");
				if (frozen) {
					binding = frozen.binding;
					assert.equal(
						save(dir, load(frozen.dir, binding.input.projectSnapshotRef)),
						binding.input.projectSnapshotRef,
					);
					log({
						kind: "frozen_input",
						baseline: paid.analysisId,
						checksums: retest.baselineDigest,
						pageDigest: frozen.page.sha256,
					});
				} else binding = await acquire(dir, grant, id, mode, request, log);
				provenance(dir, binding);
				json(file, binding);
			}
			checkBinding(binding, id, allowed);
			if (frozen) assert.deepEqual(binding, frozen.binding);
			const { input } = binding;
			const info = provenance(dir, binding);
			Object.assign(tools, permissions(input));
			const before = await host.lookupAnalysis("demo", id);
			if (before) {
				assert(sameInput(before.input, input) && canReadAnalysis(dir, tools, input, before), "request_conflict");
				assert.equal(before.execution?.verificationVersion, verifierFor(input.agent));
				assert.deepEqual(before.execution?.allowedTools, toolNames);
				verifySnapshots(dir, input, before.evidence.find((e) => e.kind === "load_releases")?.value);
			} else {
				assert(start && !existsSync(out), "missing_task");
				verifySnapshots(dir, input);
			}
			const proposal = join(dir, "proposal.json");
			if (before?.state.status !== "terminal") {
				if (id === closeGrant.analysisId)
					assert(
						!closeGrant.closed && input.agent?.maxToolCalls === 8 - closeGrant.previousTools,
						"paid_task_closed",
					);
				assert(!existsSync(out), "task_already_archived");
				assert(input.agent);
				const priorSends =
					mode === "live" && existsSync(events)
						? safeRead(dir, "events.jsonl")
								.trim()
								.split("\n")
								.filter((line) => JSON.parse(line).kind === "provider_send").length
						: 0;
				const runtime =
					mode === "live" ? await liveRuntime(log, input.agent, priorSends) : scriptedModel([emptyReview]);
				tools.resolveModel = (config, selected) => {
					assert(sameInput(input, selected));
					assert.deepEqual(config, input.agent);
					return runtime;
				};
				tools.githubRequest = frozen
					? async (url, init) => {
							init?.signal?.throwIfAborted();
							assert.equal(String(url), frozen.page.url);
							log({
								...frozen.page,
								at: new Date().toISOString(),
								origin: "archived_page",
								baseline: paid.analysisId,
							});
							return Response.json(frozen.page.items);
						}
					: releasePages(request, log);
				tools.observeCandidate = (text) => {
					const digest = hash(text);
					let value: unknown;
					try {
						value = JSON.parse(text);
					} catch {
						/* Only the digest survives malformed responses. */
					}
					const valid =
						input.agent?.promptVersion === "upgrade-5"
							? archivableReviews(value)
							: (mode === "live" ? compile(lineSchema) : compile(candidateSchema)).check(value);
					writeFileSync(
						proposal,
						JSON.stringify({
							digest,
							...(valid && !/Bearer |sk-[\w-]{12}|[a-z]:\\\\|\/(?:home|Users)\//i.test(text) && { text }),
						}),
						{ flush: true },
					);
				};
				const { taskId } = await host.submitAnalysis(input);
				host.harness.resume();
				await host.harness.waitForTask(taskId, context);
			}
			const record = await host.lookupAnalysis("demo", id);
			assert(record && record.state.status === "terminal" && canReadAnalysis(dir, tools, input, record));
			const { taskId, report, journal, execution, state, restarts } = record;
			const range = record.evidence.find((e) => e.kind === "load_releases")?.value;
			const dependency = record.evidence.find((e) => e.kind === "read_dependency")?.value;
			verifySnapshots(dir, input, range);
			const index = await createUsageSearch(taskContext(dir, input, tools)).getIndex();
			assert(index.kind === "ok");
			const diagnostic = {
				filesScanned: index.index.filesScanned,
				gaps: index.index.gaps.filter((g) => !g.importPath || g.importPath === input.packageName),
			};
			const result = {
				binding,
				info,
				diagnostic,
				taskId: Number(taskId),
				status: state.outcome.status,
				restarts,
				execution,
				journal,
				dependency,
				range,
				report,
				proposal: existsSync(proposal)
					? (JSON.parse(safeRead(dir, "proposal.json")) as { digest: string; text?: string })
					: null,
			};
			if (!existsSync(join(out, "checksums.json"))) {
				mkdirSync(out, { recursive: true });
				const digests: Record<string, string> = {};
				for (const ref of new Set([
					input.projectSnapshotRef,
					...input.releaseSnapshotRefs,
					...(range?.releases.map((r) => r.snapshotRef) ?? []),
				])) {
					assert.equal(save(out, load(dir, ref)), ref);
					digests[`snapshots/${ref}.json`] = ref;
				}
				json(join(out, "run.json"), result);
				writeFileSync(join(out, "events.jsonl"), readFileSync(events), { flag: "wx" });
				for (const name of ["run.json", "events.jsonl"]) digests[name] = hash(safeRead(out, name));
				json(join(out, "checksums.json"), digests);
			}
			return result;
		},
		{
			tools,
			onTrace: (e) => {
				log(e);
				onTrace?.(e);
			},
		},
	);
}
export type Run = Awaited<ReturnType<typeof run>>;

// Only public upstream inputs are reused. Re-run both business reads and start with an empty journal.
async function frozenInputs(allowed: Grant[]): Promise<{ dir: string; binding: Binding; page: Page }> {
	const base = join(import.meta.dirname, "../../experiments/npm-p0/days-3-5");
	const dir = join(base, "live", paid.analysisId);
	assert.equal(hash(safeRead(dir, "checksums.json")), retest.baselineDigest, "baseline_changed");
	await replay(base, paid.analysisId, allowed);
	const prior: { binding: Binding } = JSON.parse(safeRead(dir, "run.json"));
	const input = { ...prior.binding.input, analysisId: retest.analysisId, agent: configuration("live", "retest") };
	const pages: Page[] = safeRead(dir, "events.jsonl")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line))
		.filter((e) => e.kind === "page");
	assert(pages.length === 1 && !pages[0].next && pages[0].status === 200, "baseline_page_incomplete");
	return { dir, binding: { ...prior.binding, input }, page: pages[0] };
}
