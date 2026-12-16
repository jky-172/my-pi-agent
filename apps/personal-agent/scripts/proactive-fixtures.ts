// Isolated local host for the week-four experiments. No key, network, dataset manifest or live project.
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { fauxAssistantMessage as answer, fauxToolCall as call, type FauxResponseFactory } from "@earendil-works/pi-ai";
import { scriptedModel, settings } from "../src/agent/model.ts";
import { freezeDemoProject } from "../src/analysis/snapshots.ts";
import type { GithubRelease } from "../src/connectors/github-releases.ts";
import { fixtures, releaseValidator } from "../src/dataset.ts";
import type { Agent, withAgent } from "../src/runtime/startup.ts";
import { SubscriptionEvents } from "../src/scheduler/scheduler.ts";
import { parsePersonalIntent } from "../src/subscriptions/intent.ts";
import type { Rule, Subscription } from "../src/subscriptions/subscription.ts";
import { safeRead } from "../src/tools/project.ts";

export type HostOptions = NonNullable<Parameters<typeof withAgent>[2]>;
export const onlyBreaking: Rule = { minimumImpact: "high", changeTypes: ["breaking"] };
export const request =
	"帮我持续关注这个项目的 example-sdk，以后只有新版移除了我正在使用的 API 时才提醒我，并告诉我需要修改哪一行代码。";

export function published(at: number, name = "legacy-2"): GithubRelease {
	const input: unknown = JSON.parse(safeRead(fixtures, `releases/${name}.json`));
	assert(releaseValidator.check(input) && input.sourceType === "synthetic");
	const { releaseId, tagName, releaseUrl, rawBody } = input.release;
	return {
		id: releaseId,
		tag_name: tagName,
		html_url: releaseUrl,
		body: rawBody,
		draft: false,
		prerelease: false,
		published_at: new Date(at).toISOString(),
	};
}

// A second, independently identifiable event affecting the same named import.
export function breaking(at: number): GithubRelease {
	const first = published(at);
	return {
		...first,
		id: 210,
		tag_name: "v2.1.0",
		html_url: first.html_url.replace("v2.0.0", "v2.1.0"),
		body: "Breaking: `parse` in `example-sdk/legacy`.",
	};
}

export async function isolated<T>(run: (directory: string) => Promise<T>) {
	const directory = realpathSync.native(mkdtempSync(join(tmpdir(), "pa-proactive-")));
	try {
		return await run(directory);
	} finally {
		rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
	}
}

export function localHost(model?: "match" | "omit" | "truncate" | "exhaust") {
	const clock = { now: Date.UTC(2026, 0, 1) };
	const items: GithubRelease[] = [];
	const calls = { http: 0, model: 0 };
	const options: HostOptions = {
		scheduler: {
			now: () => clock.now,
			offlineRequest: async () => {
				calls.http++;
				return Response.json(items);
			},
			...(model && { model: settings("faux", "prepared", {}) }),
		},
		tools: {
			authorize: (s) =>
				s.source === "offline" &&
				["demo", "second"].includes(s.ownerId) &&
				["project-a", "project-b", "barrel"].includes(s.projectId) &&
				s.packageName === "example-sdk",
			resolveModel(config) {
				assert.equal(config.provider, "faux");
				let turn = 0;
				const respond: FauxResponseFactory = () => {
					calls.model++;
					turn++;
					const symbol = { exportName: "parse", importPath: "example-sdk/legacy" };
					if (model === "exhaust" || (turn === 1 && (model === "match" || model === "omit")))
						return answer(call("find_symbol_usage", { packageName: "example-sdk", ...symbol }), {
							stopReason: "toolUse",
						});
					const release = items.find((item) => item.id === 200);
					assert(release?.body);
					return answer(
						JSON.stringify({
							reviewed: ["r1"],
							changes: [
								{
									...symbol,
									evidenceRef: "r1",
									releaseId: release.id,
									changeType: "removal",
									evidenceSnippet: release.body,
								},
							],
							locations: [],
						}),
						{ stopReason: model === "truncate" ? "length" : "stop" },
					);
				};
				return scriptedModel(Array.from({ length: config.maxModelAttempts + 1 }, () => respond));
			},
		},
	};
	return { clock, items, calls, options };
}

export async function subscribe(host: Agent, projectId = "project-b", ownerId = "demo", text = request) {
	const intent = parsePersonalIntent(text, { projectId });
	assert.equal(intent.kind, "subscribe");
	if (text === request) assert.deepEqual(intent.rule, { minimumImpact: "high", changeTypes: ["removal"] });
	const change = await host.subscriptions.propose(ownerId, {
		kind: "create",
		projectId: intent.projectId,
		packageName: intent.packageName,
		source: "offline",
		projectSnapshotRef: freezeDemoProject(host.directory, projectId),
		intervalMs: 100,
		rule: intent.rule,
	});
	assert.equal(change.before, null);
	assert.equal(
		(await host.subscriptions.list(ownerId)).some((s) => s.projectId === projectId),
		false,
	);
	const sub = await host.subscriptions.confirm(ownerId, change.operationId);
	assert.deepEqual(sub.rule, change.after.rule);
	assert.equal(sub.ruleOperationId, change.operationId);
	return sub;
}

export async function mappings(host: Agent, sub: Subscription) {
	const events = await host.harness.snapshot(SubscriptionEvents, sub.subscriptionId, context);
	return events?.items ?? [];
}

export async function finish(host: Agent, sub: Subscription) {
	const tasks = await mappings(host, sub);
	host.harness.resume();
	const rows = [];
	for (const { taskId, analysisId, releaseId } of tasks) {
		await host.harness.waitForTask(taskId, context);
		const trace = await host.traceAnalysis(sub.ownerId, analysisId);
		assert(trace && trace.taskId === taskId);
		assert.equal(trace.subscriptionId, sub.subscriptionId);
		assert.equal(trace.releaseId, releaseId);
		assert.equal(trace.extractorVersion, "rules-2");
		rows.push({
			releaseId,
			analysisId,
			taskId,
			subscriptionId: sub.subscriptionId,
			ruleVersion: trace.ruleVersion,
			skillVersion: trace.skillVersion,
			extractorVersion: trace.extractorVersion,
			provider: trace.config.provider,
			promptVersion: trace.config.promptVersion,
			status: trace.status,
			impact: trace.impact,
			reason: trace.reason,
			decision: trace.decision,
			reportId: trace.reportId,
			tools: trace.config.provider === "rules" ? trace.observedRuleTools : trace.budget.executed,
			modelAttempts: trace.budget.attempts,
			remaining: trace.budget.remaining,
			coverage: trace.verification.candidateCoverage,
		});
	}
	return rows;
}
