// Synthetic chronological split. Decisions consume only signals available at the cutoff.
import assert from "node:assert/strict";
import { rank, scanClient } from "../../../src/analysis/call-index.ts";
import { enable, fixedOrder, type Policy, p0 } from "../../../src/evolution/policy.ts";
import {
	batchSize,
	exclusion,
	lifetimeMs,
	type Scope,
	type Signal,
	scopeKey,
} from "../../../src/evolution/registry.ts";
import { reportRanking } from "../../../src/evolution/replay.ts";
import { hash } from "../../../src/evolution/validation.ts";
import type { Expected } from "../fixtures.ts";
import type { Input } from "../policy.ts";

type History = { session: string; scope: Scope; signal: Signal };
export type Window = { session: string; scope: Scope; cutoff: number; history: History[] };
export type Future = { at: number; releaseId: number; input: Input };

export function select(window: Window) {
	const ids = new Set<string>();
	const snapshots = new Set<string>(),
		releases = new Set<number>(),
		reports = new Set<string>();
	const key = scopeKey(window.scope);
	for (const { scope, session, signal } of window.history) {
		if (
			session !== window.session ||
			scopeKey(scope) !== key ||
			signal.createdAt >= window.cutoff ||
			exclusion({ generation: 1, enabled: true }, signal, window.cutoff)
		)
			continue;
		if (snapshots.has(signal.snapshot) || releases.has(signal.releaseId) || reports.has(signal.reportId)) continue;
		snapshots.add(signal.snapshot);
		releases.add(signal.releaseId);
		reports.add(signal.reportId);
		if (signal.gap === "require" && (signal.feedbackType === "evidence" || signal.feedbackType === "false_negative"))
			ids.add(signal.id);
	}
	// One eligible action in this study. No development labels, learned order or access to future cases.
	const [action] = fixedOrder(ids.size >= batchSize ? ["commonJsCalls"] : []);
	return { ids: [...ids], policy: action ? enable(p0, action) : p0 };
}

export function projection(window: Window, future: Future[]) {
	const history = window.history.filter(
		(row) => row.session === window.session && scopeKey(row.scope) === scopeKey(window.scope),
	);
	const snapshots = new Set(history.map((row) => row.signal.snapshot)),
		releases = new Set(history.map((row) => row.signal.releaseId));
	return future.map(({ at, releaseId, input }) => {
		assert(at >= window.cutoff && input.name === window.scope.packageName, "window_scope");
		assert(!snapshots.has(input.client.snapshot) && !releases.has(releaseId), "window_leak");
		snapshots.add(input.client.snapshot);
		releases.add(releaseId);
		assert(input.before.length && input.after.length, "missing_package_pair");
		return input;
	});
}

// Run once before sealing. A report-only ordering never participates in the package-aware score.
export function reportOrder({ name, client, bodies }: Input, policy: Policy) {
	const scan = scanClient(name, client);
	const pool = rank(scan, []).ranked;
	const sites = policy.commonJsCalls ? reportRanking({ name, client, bodies, scan, pool }, "commonJsCalls") : pool;
	return sites.map(({ file, line, column, kind }) => ({ file, line, column, kind }));
}

export function syntheticWindow(): Window {
	const session = "w9-local";
	const scope = { ownerId: "w9-owner", projectId: "w9-stream", packageName: "w9-codec" };
	const cutoff = Date.UTC(2026, 1, 1);
	const history: History[] = [1, 2].map((releaseId) => {
		const createdAt = cutoff - releaseId * 86400000;
		return {
			session,
			scope,
			signal: {
				id: `signal-${releaseId}`,
				reportId: `early-${releaseId}`,
				releaseId,
				snapshot: hash(`synthetic-prior-${releaseId}`),
				skillVersion: "static",
				extractorVersion: "static",
				ruleVersion: null,
				feedbackType: "evidence",
				gap: "require",
				replayMissingAtCapture: false,
				createdAt,
				expiresAt: createdAt + lifetimeMs,
				generation: 1,
				revoked: false,
				batch: null,
			},
		};
	});
	return { session, scope, cutoff, history };
}

export function futureCases() {
	const future: Future[] = [],
		labels: Record<string, Expected> = {};
	const name = "w9-codec";
	function sample(file: string, source: string, call?: { line: number; exportName: string }) {
		const snapshot = hash(source);
		const pkg = (version: number): Input["before"] => [
			[
				"package.json",
				JSON.stringify({
					version: `${version}.0.0`,
					exports: { ".": { import: "./lib.mjs", require: "./lib.cjs" } },
				}),
			],
			["lib.cjs", "exports.read = x => x;"],
			[
				"lib.mjs",
				version === 2 ? "export const stable = 1; export const retire = x => x;" : "export const stable = 1;",
			],
		];
		future.push({
			at: Date.UTC(2026, 1, 2 + future.length),
			releaseId: 10 + future.length,
			input: {
				name,
				client: { snapshot, files: [{ file, source }], gaps: [] },
				before: pkg(future.length + 1),
				after: pkg(future.length + 2),
				bodies: [future.length === 1 ? "retire removed" : "codec update"],
			},
		});
		labels[snapshot] = {
			calls: call
				? [
						{
							file,
							line: call.line,
							column: 1,
							kind: "call",
							entry: name,
							exportName: call.exportName,
							members: [],
						},
					]
				: [],
			risk: false,
		};
	}
	sample(
		"decode.cjs",
		'const { read: consume } = require("w9-codec");\nconst next = stream.shift();\nconsume(next);',
		{ line: 3, exportName: "read" },
	);
	sample("old.mjs", 'import { stable } from "w9-codec";\nimport { retire } from "w9-codec";\nretire(stable);', {
		line: 3,
		exportName: "retire",
	});
	sample("mask.cjs", 'const {read} = require("w9-codec");\nconst map = (read, row) => read(row);');
	sample("register.cjs", 'const codec = require("w9-codec");\nregisterHandler(codec.read);');
	return { future, labels };
}
