// Reconcile paid archives against independently rebuilt binding IDs. Never use a historical verdict as a prediction.
import assert from "node:assert/strict";
import type { ReviewState } from "../../../src/agent/location-review.ts";
import { distinctSites, locationId, matchSymbol } from "../../../src/analysis/call-index.ts";
import { safeRead } from "../../../src/tools/project.ts";
import { base } from "../inputs.ts";
import { configuration, hash } from "../projects.ts";
import type { StaticCase } from "./static.ts";

const archives = [
	["js-wacz", "days-6-8/api-study-live-js-wacz.json"],
	["setup-go", "days-6-8/api-study-live-setup-go.json"],
	["setup-go", "tool-recovery/api-setup-go-review-2.json"],
] as const;

export function history(cases: StaticCase[]) {
	const archived: { source: string; origin: { grant: { projectId: string }; projectSnapshotRef: string } }[] =
		JSON.parse(safeRead(base, "days-6-8/inputs.json"));
	return archives.map(([id, file]) => {
		const c = cases.find((v) => v.info.caseId === id),
			prior = archived.find((v) => v.origin.grant.projectId === id);
		assert(c && prior);
		const raw = safeRead(base, file);
		const { state }: { state: ReviewState } = JSON.parse(raw);
		assert.deepEqual(state.config, configuration("live"));
		const scope = state.journal.facts.scope;
		assert(
			scope.projectId === id &&
				scope.projectSnapshotRef === prior.origin.projectSnapshotRef &&
				scope.packageName === c.info.packageName &&
				scope.targetVersion === c.info.to,
		);
		assert.equal(hash(safeRead(base, `days-6-8/snapshots/${prior.source}.json`)), prior.source);
		const pool = c.details.ranked.map((s) => ({
			...s,
			id: locationId(scope.packageName, `${prior.source}/${s.file}#L${s.line}C${s.column}`, s.kind),
		}));
		const attempts = state.journal.attempts.map((a) => {
			const u = a.usage;
			assert(u && a.delivery === "sent" && a.httpStatus === 200 && !u.cachedInput && u.total === u.input + u.output);
			assert.equal(a.injected.releases, 0, "old_review_had_release");
			return {
				request: a.number,
				ms: a.durationMs ?? null,
				input: u.input,
				output: u.output,
				microCny: Math.ceil((u.input * 8 + u.output * 28) / 10),
			};
		});
		assert.deepEqual(
			state.replies?.map((r) => JSON.parse(r.text).ids),
			[state.same, state.final].filter(Boolean),
		);
		for (const q of state.queries) {
			const { packageName, importPath, exportName } = q.query;
			assert.equal(scope.packageName, packageName);
			assert.deepEqual(
				q.ids,
				pool.filter((s) => (!importPath || s.entry === importPath) && matchSymbol(s, exportName)).map((s) => s.id),
				"query_mismatch",
			);
		}
		function resolve(ids: string[] | undefined) {
			if (!ids) return null;
			assert(ids.length === 3 && new Set(ids).size === 3);
			return ids.map((i) => {
				const s = pool.find((v) => v.id === i);
				assert(s, "unknown_historical_choice");
				return { file: s.file, line: s.line, column: s.column, kind: s.kind, symbol: s.members[0] ?? s.exportName };
			});
		}
		const original = resolve(pool.slice(0, 3).map((s) => s.id));
		const top = resolve(
			distinctSites(pool)
				.slice(0, 3)
				.map((s) => s.id),
		);
		const first = resolve(state.same),
			final = resolve(state.final);
		const changes = (earlier: typeof top, later: typeof top) => {
			if (!later || !earlier) return null;
			return {
				added: later.filter((a) => !earlier.some((b) => a.file === b.file && a.line === b.line)),
				lost: earlier.filter((a) => !later.some((b) => a.file === b.file && a.line === b.line)),
			};
		};
		const cost = (rows: typeof attempts) => ({
			requests: rows.length,
			input: rows.reduce((n, a) => n + a.input, 0),
			output: rows.reduce((n, a) => n + a.output, 0),
			requestMs: rows.reduce((n, a) => n + (a.ms ?? 0), 0),
			estimatedMicroCny: rows.reduce((n, a) => n + a.microCny, 0),
		});
		return {
			caseId: id,
			file,
			sha256: hash(raw),
			runId: state.runId,
			compatibleWithC: false,
			reason: "no_shared_proposal_separate_task_budget",
			pool: pool.length,
			original,
			top,
			first,
			final,
			stop: state.stop ?? null,
			firstDelta: changes(top, first),
			lookupDelta: changes(first, final),
			lookups: state.queries.length,
			addedToPool: state.queries.flatMap((q) => q.ids).filter((i) => !pool.some((s) => s.id === i)),
			attempts,
			elapsedMs: state.elapsedMs,
			total: cost(attempts),
			afterFirst: cost(attempts.slice(1)),
			incrementalReplayMicroCny: 0,
		};
	});
}
