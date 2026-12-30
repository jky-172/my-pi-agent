// Strict one-to-one extraction scoring. Join the review only after the three arms finish.
import assert from "node:assert/strict";
import type { Candidate } from "../../src/agent/verification.ts";
import type { Change } from "../../src/extraction.ts";
import type { Sample, Study } from "./inputs.ts";

type Proposal = Candidate["changes"][number];
type Fact = Pick<Proposal, "changeType" | "exportName" | "importPath"> & { evidenceLevel: Change["evidenceLevel"] };
type Position = { releaseId: number; line: number; column: number };
export type Target = Position & Fact;
export type Review = { targets: Target[]; excluded: Position[]; pending: Position[]; complete: boolean };
export type Prediction = Fact & {
	releaseId: number;
	quote: string;
	ref?: string;
	source?: { line: number; column: number };
};

export function ruleClaim(c: Change): Prediction {
	return {
		releaseId: c.releaseId,
		quote: c.evidenceSnippet,
		source: c.sourceLocation,
		changeType: c.changeType,
		evidenceLevel: c.evidenceLevel,
		exportName: c.evidenceLevel === "insufficient" ? null : c.exportName,
		importPath: c.evidenceLevel === "path_verified" ? c.importPath : null,
	};
}
export function rawClaim(c: Proposal): Prediction {
	const { releaseId, evidenceSnippet: quote, evidenceRef: ref, changeType, exportName, importPath } = c;
	return {
		releaseId,
		quote,
		ref,
		changeType,
		exportName,
		importPath,
		evidenceLevel: importPath !== null ? "path_verified" : exportName !== null ? "symbol_only" : "insufficient",
	};
}

export function reviewFor(study: Study, s: Sample): Review {
	const targets: Target[] = [],
		excluded: Position[] = [],
		pending: Position[] = [];
	const { release } = s.evidence.releases[0];
	const { releaseId } = release;
	if (s.cohort === "development") {
		const row = study.rows[study.downstream.indexOf(s.id)];
		for (const c of row.expectedOutcome.changes) {
			if (c.releaseId !== releaseId) continue; // D06's removal is outside the requested interval.
			const { source, quote, ...fact } = ruleClaim(c);
			assert(source && release.rawBody?.includes(quote));
			targets.push({ ...fact, ...source });
		}
		if (s.id === "150") excluded.push({ releaseId, line: 1, column: 1 });
	} else if (s.cohort === "execa") {
		// The original review records level/name, not type. Document the supplemental convention separately.
		for (const item of study.prior.review.items) {
			const p = { releaseId: item.releaseId, line: item.line, column: item.column };
			if (item.decision === "include") {
				assert(item.evidenceLevel);
				targets.push({
					...p,
					evidenceLevel: item.evidenceLevel,
					exportName: item.exportName ?? null,
					importPath: null,
					changeType: item.exportName ? "behavior" : "other",
				});
			} else (item.decision === "pending" ? pending : excluded).push(p);
		}
	} else {
		switch (s.id) {
			case "urql":
				for (const [line, exportName] of [
					[3, "defaultExchanges"],
					[24, "getOperationName"],
				] as const) {
					targets.push({
						releaseId,
						line,
						column: 5,
						exportName,
						changeType: "removal",
						evidenceLevel: "path_verified",
						importPath: "@urql/core",
					});
				}
				targets.push({
					releaseId,
					line: 41,
					column: 5,
					exportName: "dedupExchange",
					changeType: "deprecation",
					evidenceLevel: "symbol_only",
					importPath: null,
				});
				break;
			case "rest-hooks":
				for (const exportName of [
					"NestedEntity",
					"schemas",
					"isEntity",
					"Entity",
					"Resource",
					"SimpleResource",
					"SchemaDetail",
					"SchemaList",
					"Method",
					"FlatEntity",
					"SimpleRecord",
				]) {
					targets.push({
						releaseId,
						line: 15,
						column: 3,
						exportName,
						changeType: "removal",
						evidenceLevel: "path_verified",
						importPath: "rest-hooks",
					});
				}
				break;
			case "clipboardy":
				targets.push({
					releaseId,
					line: 3,
					column: 3,
					exportName: null,
					changeType: "breaking",
					evidenceLevel: "insufficient",
					importPath: null,
				});
				break;
			case "octokit":
				excluded.push({ releaseId, line: 6, column: 3 });
				break;
			default:
				throw new Error("Unknown review");
		}
	}
	return {
		targets,
		excluded,
		pending,
		complete: s.cohort === "development" || s.id === "clipboardy" || s.id === "octokit",
	};
}

function position(sample: Sample, claim: Prediction): Position | "unlocated" | "ambiguous" {
	const item = sample.evidence.releases.find((r) => r.release.releaseId === claim.releaseId);
	if (!item || (claim.ref && claim.ref !== item.ref)) return "unlocated";
	const body = item.release.rawBody ?? "";
	const quote = claim.quote.trim().replace(/^(?:[-+*]|\d+\.)\s+/, "");
	if (!quote || !body.includes(claim.quote)) return "unlocated";
	const matches: Position[] = [];
	for (const [i, line] of body.split(/\r\n?|\n/).entries()) {
		const part = line.trim().replace(/^(?:[-+*]|\d+\.)\s+/, "");
		if (part !== quote) continue;
		const column = line.indexOf(quote) + 1;
		if (claim.source && (claim.source.line !== i + 1 || claim.source.column !== column)) continue;
		matches.push({ releaseId: claim.releaseId, line: i + 1, column });
	}
	return matches.length > 1 ? "ambiguous" : (matches[0] ?? "unlocated");
}
function same(a: Position, b: Position) {
	return a.releaseId === b.releaseId && a.line === b.line && a.column === b.column;
}
function fields(a: Fact, b: Fact) {
	return (
		a.changeType === b.changeType &&
		a.evidenceLevel === b.evidenceLevel &&
		a.exportName === b.exportName &&
		a.importPath === b.importPath
	);
}

export function classification(tp: number, fp: number, fn: number) {
	const div = (n: number, d: number) => (d ? n / d : null);
	return {
		tp,
		fp,
		fn,
		precision: div(tp, tp + fp),
		recall: div(tp, tp + fn),
		f1: div(2 * tp, 2 * tp + fp + fn),
		fnr: div(fn, tp + fn),
		fpr: null,
	};
}

export function scoreClaims(sample: Sample, review: Review, output: Prediction[]) {
	const hit = new Set<number>();
	const marks = output.map((claim, index) => {
		const p = position(sample, claim);
		if (typeof p === "string")
			return { index, result: p === "ambiguous" ? "unscored" : "fp", reason: p, target: null };
		if (review.pending.some((q) => same(q, p))) return { index, result: "unscored", reason: "pending", target: null };
		const at = review.targets.flatMap((t, i) => (same(t, p) ? [i] : []));
		if (!at.length) {
			const excluded = review.excluded.some((q) => same(q, p));
			return {
				index,
				result: excluded || review.complete ? "fp" : "unscored",
				reason: excluded ? "excluded" : review.complete ? "extra" : "unreviewed",
				target: null,
			};
		}
		const matching = at.filter((i) => fields(review.targets[i], claim));
		const target = matching.find((i) => !hit.has(i));
		if (target === undefined)
			return { index, result: "fp", reason: matching.length ? "duplicate" : "wrong_fields", target: null };
		hit.add(target);
		return { index, result: "tp", reason: "exact", target };
	});
	const missed = review.targets.flatMap((_, i) => (hit.has(i) ? [] : [i]));
	return {
		...classification(hit.size, marks.filter((m) => m.result === "fp").length, missed.length),
		marks,
		missed,
		unscored: marks.filter((m) => m.result === "unscored").length,
	};
}

type Scores = ReturnType<typeof scoreClaims>;
export function effects(a: Scores, b: Scores, c: Scores, raw: Prediction[], accepted: Prediction[]) {
	const kept = (t: number) => !c.missed.includes(t);
	const additions = a.missed.filter((t) => !b.missed.includes(t));
	const remaining = accepted.slice();
	let removed = 0;
	// Use a multiset: de-duplicating an extra proposal counts as eliminating that specific error.
	for (const result of ["tp", "fp"]) {
		for (const m of b.marks.filter((m) => m.result === result)) {
			const x = raw[m.index];
			const i = remaining.findIndex(
				(y) => x.releaseId === y.releaseId && fields(x, y) && x.quote.trim().replace(/^[-+*]\s+/, "") === y.quote,
			);
			if (i >= 0) remaining.splice(i, 1);
			else if (result === "fp") removed++;
		}
	}
	const lost = c.missed.filter((t) => !b.missed.includes(t));
	return {
		addedByModel: additions,
		retained: additions.filter(kept),
		lost,
		wrongRemoved: removed,
		wrongIntroduced: c.fp - (b.fp - removed),
		falseRejectionRate: b.tp ? lost.length / b.tp : null,
		eliminationRate: b.fp ? removed / b.fp : null,
	};
}
