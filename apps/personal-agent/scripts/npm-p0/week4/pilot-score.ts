// Post-seal comparison against pending AI hints. Never promote the hints to independent labels.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { type Label, type Prediction, type ScoreInput, score } from "../week3/score.ts";
import type { predict, reorder } from "./pilot-static.ts";

type Row = ScoreInput & {
	language: string;
	preview: Pick<Label, "sites" | "complete" | "review"> & { origin: string; suggestion: Label["outcome"] };
	result: ReturnType<typeof predict>;
	rule: ReturnType<typeof reorder>;
};

export function comparePilot(rows: Row[]) {
	const labels: Label[] = rows.map(({ caseId, preview: p }) => {
		assert(p.review === "pending" && p.origin === "ai", "untrusted_label");
		return {
			caseId,
			outcome: p.suggestion,
			sites: p.sites,
			complete: p.complete,
			review: p.review,
			independent: false,
			evidence: [],
		};
	});
	function predictions(arm: "B" | "R" | "X") {
		return rows.map(({ caseId, result, rule }): Prediction => {
			const byId = new Map(result.B.map((x) => [x.id, x]));
			assert.equal(new Set(rule.ids).size, result.B.length);
			assert.equal(rule.ids.length, result.B.length);
			const sites =
				arm === "R"
					? rule.ids.map((id) => {
							const l = byId.get(id);
							assert(l);
							return l;
						})
					: result[arm];
			const risk = sites.some((s) => s.risk) || (arm === "X" && result.transitions.length > 0);
			// X uses the static scoring contract in its own run, never in the registered B grid.
			return {
				caseId,
				group: arm === "R" ? "R" : "B",
				status: "completed",
				decision: risk ? "risk" : "unknown",
				reason: null,
				claims: [],
				sites,
				ms: result.ms.B + (arm === "R" ? rule.ms : arm === "X" ? result.ms.X : 0),
				microCny: 0,
			};
		});
	}
	const baseline = score(rows, [...predictions("B"), ...predictions("R")], labels);
	const extended = score(rows, predictions("X"), labels);
	return rows.map(({ caseId, upstream, language, result, rule }, i) => {
		function arm(report: typeof baseline, group: "B" | "R") {
			const r = report.rows.find((x) => x.caseId === caseId && x.group === group);
			assert(r);
			const calls = r.locations.find((l) => l.kind === "call");
			assert(calls);
			return {
				hit: calls.top3,
				strict: calls.strict,
				known: calls.known.length,
				top: calls.knownTop.length,
				flag: r.decision === "risk",
				ms: r.ms,
				lines: r.top,
			};
		}
		return {
			caseId,
			upstream,
			language,
			outcome: labels[i].outcome,
			gapKinds: [...new Set(result.gaps.map((g) => g.split(":")[0]))],
			named: result.named,
			transitions: result.transitions.length,
			changed: rule.ids.some((id, j) => id !== result.B[j].id),
			calls: labels[i].sites.filter((s) => s.kind === "call").length,
			B: arm(baseline, "B"),
			R: arm(baseline, "R"),
			X: arm(extended, "B"),
		};
	});
}

if (import.meta.main) {
	const rows: Row[] = JSON.parse(readFileSync(0, "utf8"));
	assert.equal(rows.length, 24);
	process.stdout.write(JSON.stringify(comparePilot(rows)));
}
