// Rebuild the online prediction before dispatch. No old proposal, release pages or ranking is used as input.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { rank, scanClient } from "../../src/analysis/call-index.ts";
import { compareApi } from "../../src/analysis/package-api.ts";
import { safeRead } from "../../src/tools/project.ts";
import { upstreams } from "../../src/tools/protocol.ts";
import { allowedProjects, type Prepared } from "./ab-plan.ts";
import { dir, retryRoot } from "./close-paired.ts";
import { publish } from "./inputs.ts";
import { closeGrant, hash, paid } from "./projects.ts";
import { replay } from "./recompute.ts";
import { type Artifact, collectArtifact, openArtifact } from "./registry.ts";
import { type Run, run } from "./session.ts";

const id = closeGrant.analysisId;
const retry = join(dir, "retry");
const live = join(retry, "live", id);
export const packageFiles = ["locked.json", "target.json"];

async function verifyLimited() {
	const first = join(dir, "live", id);
	assert.equal(
		hash(safeRead(first, "checksums.json")),
		"a81f1bdf3e35591445c10d54f7569e8d916a20a9cc073c37de73c727ce73ebc2",
	);
	const prior = await replay(dir, id, allowedProjects);
	assert(prior.status === "record_only" && prior.stop === "rate_limited");
	const saved: Run = JSON.parse(safeRead(first, "run.json"));
	assert(
		saved.journal?.preparation.length === closeGrant.previousTools &&
			!saved.journal.calls.length &&
			!saved.journal.attempts.length,
	);
	assert(!safeRead(first, "events.jsonl").includes("provider_send"));
}

// Only the registered public Release endpoint may use the host's GitHub credential.
const githubRead: typeof fetch = async (url, init) => {
	const upstream = upstreams.find((u) => u.packageName === paid.project.packageName);
	assert(upstream);
	const endpoint = `https://api.github.com/repos/${upstream.repository}/releases?per_page=100&page=`;
	const address = String(url);
	if (!address.startsWith(endpoint) || !/^[1-9]\d*$/.test(address.slice(endpoint.length))) return fetch(url, init);
	assert(init?.redirect === "error" && (!init.method || init.method === "GET") && !init.body);
	const headers = new Headers(init.headers);
	if (process.env.GITHUB_TOKEN) headers.set("Authorization", `Bearer ${process.env.GITHUB_TOKEN}`);
	return fetch(url, { ...init, headers });
};

export async function online(p: Prepared, start: boolean) {
	const { grant, task, from, to } = p.prediction;
	assert.equal(task, id);
	if (!existsSync(join(live, "checksums.json"))) {
		assert(!closeGrant.closed, "paid_task_closed");
		await verifyLimited();
		for (const [i, version] of [from, to].entries()) {
			const file = packageFiles[i];
			if (!existsSync(join(dir, file))) {
				assert(start, "missing_package");
				const artifact = await collectArtifact(grant.packageName, version, fetch);
				openArtifact(artifact, grant.packageName, version, i ? p.right.root : p.left.root);
				publish(dir, file, artifact);
			}
		}
		await run({
			root: retryRoot,
			archive: retry,
			id,
			allowed: allowedProjects,
			request: githubRead,
			start: start ? { mode: "live", projectId: grant.projectId } : undefined,
		});
	}
	return bindOnline(p);
}

export async function bindOnline(p: Prepared) {
	const { prediction, plan, left, right } = p;
	const { task, grant, from, to } = prediction;
	assert.equal(task, id);
	await verifyLimited();
	const reviewed = await replay(retry, id, allowedProjects, "audit");
	const data: Run = JSON.parse(safeRead(live, "run.json"));
	const {
		binding: { source, input },
		journal,
		dependency,
		range,
		proposal,
	} = data;
	assert.deepEqual(data.binding.grant, grant);
	assert(source && grant.kind === "project" && journal && dependency);
	assert.equal(input.agent?.maxToolCalls, 8 - closeGrant.previousTools);
	assert.deepEqual(source.files, plan.sides.A.files, "tree_conflict");
	assert.equal(source.sha256, plan.sides.A.archive);
	assert.equal(dependency.installedVersion, from);
	assert.equal(input.targetVersion, to);
	assert.equal(input.projectSnapshotRef, prediction.origin?.projectSnapshotRef);
	const events = safeRead(live, "events.jsonl")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
	assert(!events.some((e) => e.kind === "frozen_input" || e.origin === "archived_page"));
	assert(events.some((e) => e.kind === "source" && e.url === source.url && e.status === 200));
	const pages = events.filter((e) => e.kind === "page");
	assert(
		range &&
			pages.length &&
			pages.length === range.coverage.pagesFetched &&
			pages.every((p) => events.some((e) => e.kind === "github_get" && e.url === p.url)),
	);
	const price = events.find((e) => e.kind === "tariff");
	const last = events.at(-1);
	assert(last?.analysisId === id && last.taskId === data.taskId, "missing_terminal_event");
	const sends = events.filter((e) => e.kind === "provider_send");
	const responses = events.filter((e) => e.kind === "provider_response");
	assert(price && price.model === input.agent?.modelId && price.capMicroCny === 600000);
	assert(
		price.inputPerMillionCny === 0.8 &&
			price.outputPerMillionCny === 2.8 &&
			price.cachedInputPerMillionCny === 0.23 &&
			price.reserve === 149914,
		"tariff_conflict",
	);
	assert(
		sends.length <= 4 &&
			sends.every((s) => s.reserveMicroCny === price.reserve && Date.parse(price.at) <= Date.parse(s.at)),
	);
	assert(sends.length * price.reserve <= price.capMicroCny);
	const attempts = journal.attempts;
	const confirmed =
		attempts.length > 0 &&
		attempts.length === sends.length &&
		responses.length === sends.length &&
		responses.every((r) => r.status === 200) &&
		attempts.every((a) => a.delivery === "sent" && a.usage && a.httpStatus === 200);
	const inputTokens = attempts.reduce((s, a) => s + (a.usage?.input ?? 0), 0);
	const outputTokens = attempts.reduce((s, a) => s + (a.usage?.output ?? 0), 0);
	const cached = attempts.reduce((s, a) => s + (a.usage?.cachedInput ?? 0), 0);
	const api = packageFiles.map((file, i) => {
		const artifact: Artifact = JSON.parse(safeRead(dir, file));
		return openArtifact(artifact, grant.packageName, i ? to : from, i ? right.root : left.root);
	});
	const files = Object.entries(plan.sources)
		.map(([file, source]) => ({ file, source }))
		.sort((a, b) => (a.file < b.file ? -1 : 1));
	const scan = scanClient(grant.packageName, {
		files,
		manifest: plan.sides.A.manifest,
		snapshot: prediction.input,
		gaps: [],
	});
	const entries = scan.locations.flatMap(({ entry, mode }, i, all) => {
		if (mode === "unknown" || all.some((l, j) => j < i && l.entry === entry && l.mode === mode)) return [];
		return [compareApi(grant.packageName, entry, mode, api[0].files, api[1].files)];
	});
	assert(entries.length);
	const { ranked } = rank(scan, entries);
	prediction.api = { before: api[0].ref, after: api[1].ref, entries };
	prediction.ranked = ranked;
	prediction.gaps = scan.gaps;
	prediction.scanned = scan.scanned;
	prediction.status = ranked.length ? "located" : scan.gaps.length ? "insufficient" : "unmatched";
	prediction.origin = {
		id,
		grant,
		parentDigest: hash(safeRead(live, "checksums.json")),
		projectSnapshotRef: input.projectSnapshotRef,
		locked: from,
		entry: dependency.evidence.packageEntry,
		lockDigest: grant.lock,
	};
	prediction.release = {
		coverage: range.coverage,
		refs: range.releases.map(({ version, snapshotRef, releaseId }) => ({ version, snapshotRef, releaseId })),
	};
	return {
		id,
		taskId: data.taskId,
		source: source.sha256,
		pages: pages.map((e) => e.sha256),
		releases: range.releases.length,
		confirmed,
		review: reviewed.status,
		findings: reviewed.findings ?? [],
		proposal: proposal?.digest ?? null,
		changes: data.report?.analysis?.changes ?? null,
		impact: data.report?.impact ?? null,
		queries: journal.facts.queries.map((q) => q.query),
		previousTools: closeGrant.previousTools,
		tools: closeGrant.previousTools + journal.calls.length + journal.preparation.length,
		requests: sends.length,
		modelMs: attempts.reduce((s, a) => s + (a.durationMs ?? 0), 0),
		inputTokens,
		outputTokens,
		cached,
		estimatedCny: confirmed
			? ((inputTokens - cached) * price.inputPerMillionCny +
					cached * price.cachedInputPerMillionCny +
					outputTokens * price.outputPerMillionCny) /
				1e6
			: null,
		lastResponse: responses.at(-1)?.at ?? null,
		finishedAt: last.at,
	};
}
