// Validate the custodian's evidence and human answers. Return counts only to the public preflight.
import assert from "node:assert/strict";
import type { Kind, Site } from "../week3/score.ts";

export type Packet = {
	caseId: string;
	package: string;
	from: string;
	to: string;
	input: string;
	evidence: string;
	publicLog: string | null;
};
export type Answer = {
	caseId: string;
	input: string;
	evidence: string;
	outcome: "regression" | "passed" | "insufficient";
	complete: Kind[];
	sites: (Site & { alias: string; scope: "production" | "test" | "config" })[];
	versions: string;
	scope: string;
	reason: string;
	counterevidence: string;
	reviewer: string;
	at: string;
	review: "signed" | "pending";
	dispute: "none" | "open" | "resolved";
	original: string;
	resolution: string;
};

export type Evidence = {
	caseId: string;
	input: string;
	kind: "independent_check" | "human_audit";
	basis: string;
	scope: string;
	artifacts: string[];
	rounds: { version: string; exit: number; tests: number; signature: string; log: string; tree: string }[];
};

/** Reject ill-shaped collections from private JSON files before iterating them as typed records. */
export function readEvidence(raw: Buffer): Evidence {
	const row = JSON.parse(raw.toString("utf8"));
	assert(Array.isArray(row?.artifacts) && Array.isArray(row.rounds), "invalid_evidence");
	return row;
}

export function readAnswer(row: unknown): Answer {
	assert(
		row &&
			typeof row === "object" &&
			"sites" in row &&
			"complete" in row &&
			Array.isArray(row.sites) &&
			Array.isArray(row.complete),
		"invalid_label",
	);
	for (const site of row.sites) assert(Array.isArray(site?.members), "site_members");
	return row as Answer;
}

const kinds = ["import", "member", "call", "config", "diagnostic"];

function required(...fields: string[]) {
	for (const value of fields) assert(value.trim().length, "missing_assertion");
}

function checkEvidence(record: Evidence, item: Packet, answer: Answer) {
	assert.equal(record.caseId, item.caseId, "evidence_case");
	assert.equal(record.input, item.input, "evidence_input");
	required(record.basis, record.scope);
	assert(record.artifacts.length > 0, "missing_independent_basis");
	assert(
		record.artifacts.every((hash) => hash !== item.publicLog),
		"shared_log",
	);
	assert(["independent_check", "human_audit"].includes(record.kind), "shared_only");
	if (record.kind === "human_audit") {
		assert.equal(record.rounds.length, 0, "unexpected_rounds");
		assert.notEqual(answer.outcome, "regression", "unreproduced");
		return;
	}
	assert.equal(record.rounds.length, 4, "four_rounds");
	for (const [index, round] of record.rounds.entries()) {
		assert.equal(round.version, index % 2 === 0 ? item.from : item.to, "installed_version");
		assert(
			Number.isSafeInteger(round.exit) && Number.isSafeInteger(round.tests) && round.tests >= 0,
			"invalid_round",
		);
		assert(record.artifacts.includes(round.log) && record.artifacts.includes(round.tree), "missing_log_or_tree");
		if (answer.outcome === "passed" || (answer.outcome === "regression" && index % 2 === 0))
			assert.equal(round.exit, 0, "failed_baseline_or_control");
		if (answer.outcome === "regression" && index % 2 === 1) {
			assert(round.exit > 0, "regression_not_observed");
			required(round.signature);
			assert.equal(round.signature, record.rounds[1].signature, "unstable_failure");
		}
	}
}

/** Reject pending, mismatched or unsupported ballots before counting complete call positives. */
export function review(
	packets: Packet[],
	answers: Answer[],
	reviewer: string,
	evidence: (hash: string) => Evidence,
	now: number,
) {
	assert.equal(answers.length, packets.length, "label_count");
	const totals = { regression: 0, passed: 0, insufficient: 0, completeCalls: 0 };
	const remaining = new Map(packets.map((p) => [p.caseId, p]));
	assert.equal(remaining.size, packets.length, "duplicate_packet");
	for (const a of answers) {
		const packet = remaining.get(a.caseId);
		assert(packet, "unexpected_label");
		remaining.delete(a.caseId);
		assert.equal(a.review, "signed", "pending");
		assert.equal(a.reviewer, reviewer, "wrong_reviewer");
		assert(Date.parse(a.at) <= now, "review_date");
		assert.equal(a.input, packet.input, "stale_input");
		assert.equal(a.evidence, packet.evidence, "stale_evidence");
		assert(a.dispute === "none" || a.dispute === "resolved", "unresolved");
		if (a.dispute === "resolved") required(a.original, a.resolution);
		required(a.versions, a.scope, a.reason, a.counterevidence);
		assert(["passed", "insufficient", "regression"].includes(a.outcome), "outcome");
		assert(
			a.complete.every((k) => kinds.includes(k)) && new Set(a.complete).size === a.complete.length,
			"completeness",
		);
		for (const s of a.sites) {
			assert(
				s.file && !/[\\:\0]/.test(s.file) && s.file.split("/").every((k) => k && k !== "." && k !== ".."),
				"path",
			);
			assert(
				Number.isSafeInteger(s.line) && s.line > 0 && Number.isSafeInteger(s.column) && s.column > 0,
				"coordinates",
			);
			assert(kinds.includes(s.kind) && ["production", "test", "config"].includes(s.scope), "site_role");
			assert(s.alias.trim() === s.alias, "site_alias");
			required(...s.members);
			if (s.kind !== "diagnostic") {
				assert(s.entry === packet.package || s.entry.startsWith(`${packet.package}/`), "entry");
				required(s.exportName);
			}
		}
		checkEvidence(evidence(a.evidence), packet, a);
		totals[a.outcome]++;
		if (a.complete.includes("call") && a.sites.some((s) => s.kind === "call")) totals.completeCalls++;
	}
	return totals;
}
