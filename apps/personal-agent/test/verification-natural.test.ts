// Frozen previous failures are regression inputs. Test guards with separate counterexamples.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compile } from "@earendil-works/pi-schema";
import {
	type Candidate,
	evidenceClauses,
	type VerificationContext,
	verifyCandidate,
} from "../src/agent/verification.ts";
import { assessImpact } from "../src/analysis/impact.ts";
import { changeSchema } from "../src/extraction.ts";

type Proposal = Candidate["changes"][number];
const schema = compile(changeSchema);
const base: Proposal = {
	releaseId: 12,
	evidenceRef: "r1",
	changeType: "removal",
	exportName: "render",
	importPath: "paper/old",
	evidenceSnippet: "We removed `render` from `paper/old`.",
};
function context(rawBody: string): VerificationContext {
	const repository = "synthetic/paper";
	return {
		packageName: "paper",
		installedVersion: "1.0.0",
		targetVersion: "2.0.0",
		repository,
		queries: [],
		releases: [
			{
				ref: "r1",
				version: "2.0.0",
				snapshotRef: "a".repeat(64),
				release: {
					repository,
					releaseId: 12,
					rawBody,
					tagName: "v2.0.0",
					releaseUrl: "https://example.invalid/synthetic/paper/releases/tag/v2.0.0",
					publishedAt: "2026-01-01T00:00:00Z",
					collectedAt: "2026-01-02T00:00:00Z",
				},
			},
		],
	};
}

function verify(body: string, ...changes: Proposal[]) {
	const checked = verifyCandidate({ reviewed: ["r1"], changes, locations: [] }, context(body), "clauses-4");
	for (const change of checked.changes) assert(schema.check(change));
	return checked;
}

test("regression: archived labels supply independent upstream facts, not downstream paths", () => {
	const read = (name: string) =>
		JSON.parse(readFileSync(new URL(`../experiments/flash-final/synthetic-input/${name}`, import.meta.url), "utf8"));
	const fixtures: { id: string; packageName: string; release: { releaseId: number; rawBody: string } }[] =
		read("inputs.json");
	const labels: { id: string; exportName: string; importPath: string | null }[] = read("labels.json");
	assert.equal(fixtures.length, 4);
	for (const [i, item] of fixtures.entries()) {
		const { id, exportName, importPath } = labels[i];
		assert.equal(id, item.id);
		const facts = evidenceClauses(item.release.rawBody, item.release.releaseId, item.packageName);
		assert.equal(facts.length, 1, id);
		const fact = facts[0];
		assert.equal(fact.changeType, "removal");
		assert(fact.evidenceLevel !== "insufficient");
		assert.equal(fact.exportName, exportName);
		assert.equal(fact.evidenceLevel === "path_verified" ? fact.importPath : null, importPath);
	}
});

test("regression: reverify exactly the archived eight proposals while retaining the original verifier", () => {
	const read = (name: string) =>
		readFileSync(new URL(`../experiments/flash-final/public/${name}`, import.meta.url), "utf8");
	const inputs: {
		id: string;
		packageName: string;
		installedVersion: string;
		targetVersion: string;
		repository: string;
		release: VerificationContext["releases"][number]["release"];
	}[] = JSON.parse(read("inputs.json"));
	const attempts: { id: string; candidate: Candidate }[] = read("attempts.jsonl")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
	const accepted = inputs.map(({ id, packageName, installedVersion, targetVersion, repository, release }, i) => {
		const ctx: VerificationContext = {
			packageName,
			installedVersion,
			targetVersion,
			repository,
			queries: [],
			releases: [{ ref: "r1", version: targetVersion, snapshotRef: "a".repeat(64), release }],
		};
		assert.equal(attempts[i].id, id);
		const check = (version: "clauses-3" | "clauses-4") => verifyCandidate(attempts[i].candidate, ctx, version);
		const current = check("clauses-4");
		for (const c of current.changes) assert.equal(c.evidenceLevel, "insufficient");
		return [check("clauses-3").changes.length, current.changes.length];
	});
	// Neither reviewer signed off the default-header type. Do not score that item here.
	assert.deepEqual(
		accepted.filter((_, i) => inputs[i].id !== "P03"),
		[
			[1, 2],
			[1, 1],
			[0, 1],
			[0, 1],
			[0, 0],
			[0, 0],
			[0, 0],
		],
	);
});

test("a complete sentence and its enclosing line reference the same source fact", () => {
	for (const sentence of [
		base.evidenceSnippet,
		"The `render` export was dropped from `paper/old`.",
		"`paper/old` no longer exports `render`.",
		"This release removes the `render` function from 'paper/old'.",
	]) {
		const quote = `${sentence} The output format is unchanged.`;
		const body = `### Breaking changes\r\n\r\n-   ${quote}`;
		const short = { ...base, evidenceSnippet: sentence },
			full = { ...base, evidenceSnippet: quote };
		for (const proposal of [short, full]) {
			const result = verify(body, proposal);
			assert.deepEqual(result.issues, ["missing_usage_query"], quote);
			assert.equal(result.changes.length, 1);
			assert.deepEqual(result.changes[0].sourceLocation, { line: 3, column: 5 });
			assert.equal(result.changes[0].evidenceSnippet, quote);
			assert.equal(result.changes[0].evidenceLevel, "path_verified");
		}
		assert(verify(body, short, full).issues.includes("duplicate_change"));
		assert.deepEqual(verify(body, { ...base, evidenceSnippet: "`render`" }).changes, []);
	}
});

test("a second export in the same line is an independent coverage obligation", () => {
	const second = {
		...base,
		evidenceSnippet: "`paper/new` no longer exposes `paint`.",
		exportName: "paint",
		importPath: "paper/new",
	};
	const body = `${base.evidenceSnippet} ${second.evidenceSnippet}`;
	assert(verify(body, base).issues.includes("omitted_change"));
	const all = verify(body, second, base);
	assert.equal(all.changes.length, 2);
	assert.equal(all.changes[0].sourceLocation.column, base.evidenceSnippet.length + 2);
	assert.equal(all.coverage.outcome, "candidates");
	assert.deepEqual(verify(body, { ...base, importPath: "paper/new" }).changes, []);
});

test("a missing path remains uncertain and cannot be borrowed from a migration example", () => {
	const evidenceSnippet = "We removed the `render` function.";
	const result = verify(`${evidenceSnippet} Use \`paper/new\` instead.`, { ...base, evidenceSnippet });
	assert(result.issues.includes("unsupported_import_path"));
	assert.equal(result.changes[0].evidenceLevel, "symbol_only");
	assert.equal(assessImpact(result.changes, result.usage).reason, "missing_import_path");
});

test("natural wording does not hide adjacent previously recognized deprecations", () => {
	const deprecated = {
		...base,
		changeType: "deprecation" as const,
		exportName: "paint",
		importPath: null,
		evidenceSnippet: "Deprecated `paint`.",
	};
	for (const evidenceSnippet of [base.evidenceSnippet, "Removed `render` from `paper/old`."]) {
		const body = `${evidenceSnippet} ${deprecated.evidenceSnippet}`;
		const first = { ...base, evidenceSnippet };
		assert.deepEqual(verify(body, first).coverage.omitted, ["r1"]);
		const both = verify(body, first, deprecated);
		assert.equal(both.coverage.outcome, "candidates");
		assert.equal(both.changes.length, 2);
	}
});

test("a model-supplied path, alias, release id or removal type cannot override source evidence", () => {
	for (const fields of [
		{ importPath: "paper" },
		{ importPath: "paper/new" },
		{ importPath: null },
		{ exportName: "draw" },
		{ changeType: "rename" as const },
		{ releaseId: 30 },
		{ evidenceRef: "r2" },
	]) {
		assert.deepEqual(verify(base.evidenceSnippet, { ...base, ...fields }).changes, []);
	}
	for (const importPath of [
		"paper-extra/old",
		"paper/../new",
		"paper//old",
		"other/old",
		"paper/./old",
		"paper/old#render",
	]) {
		const evidenceSnippet = base.evidenceSnippet.replace("paper/old", importPath);
		assert.deepEqual(verify(evidenceSnippet, { ...base, evidenceSnippet, importPath }).changes, []);
	}
});

test("scope, negations, withdrawals and duplicate mentions override positive substrings", () => {
	const q = base.evidenceSnippet;
	for (const body of [
		`## Future changes\n- ${q}`,
		`### Examples\n- ${q}`,
		`## Documentation\n### Breaking\n- ${q}`,
		`Examples:\n${q}`,
		`    ${q}`,
		`\`\`\`md\n- ${q}\n\`\`\``,
		`<!--\n${q}\n-->`,
		`<pre>\n${q}\n</pre>`,
		`Suppose we changed this. ${q}`,
		`For example, suppose we changed this.\n${q}`,
		`In a future release\n\n${q}`,
		`${q}\nThis change only applies in tests.`,
		`This was an example. ${q}`,
		`If this goes ahead. ${q}`,
		`Did not remove the export. ${q}`,
		`${q}\n\`render\` is still exported.`,
		`${q}\nNo exports were removed.`,
		`${q} Actually this change was reverted.`,
		`${q} This is only for testing.`,
		`${q} Except in release builds.`,
		`${q}\n  only from examples`,
		`${q}\n  in a future version`,
		`${q}\n${q}`,
	]) {
		assert.deepEqual(verify(body, base).changes, [], body);
		assert.deepEqual(
			evidenceClauses(body, 12, "paper").filter((c) => c.evidenceLevel === "path_verified"),
			[],
			body,
		);
	}
});

test("runtime, module format and concrete behavior never constitute an export or bind a path", () => {
	for (const [changeType, evidenceSnippet] of [
		["breaking", "Dropped support for Node.js 16."],
		["breaking", "Drop CommonJS support."],
		["breaking", "This library is now ESM-only."],
		["behavior", "Return the default value when a callback returns undefined."],
	] as const) {
		const change = { ...base, evidenceSnippet, changeType, exportName: null, importPath: null };
		const result = verify(evidenceSnippet, change);
		assert.equal(result.changes[0]?.evidenceLevel, "insufficient", evidenceSnippet);
		assert.equal(assessImpact(result.changes, result.usage).kind, "uncertain");
		assert.deepEqual(verify(evidenceSnippet, { ...change, exportName: "render" }).changes, []);
		assert.deepEqual(verify(evidenceSnippet, { ...change, importPath: "paper" }).changes, []);
	}
	for (const text of [
		"Support for Node.js 18 added.",
		"Improve rendering speed.",
		"Added a fallback option.",
		"We might drop CommonJS support.",
		"Do not drop Node.js 18 support.",
		"Drop Node.js 18 support only for testing.",
	]) {
		assert.deepEqual(evidenceClauses(text, 12, "paper"), [], text);
	}
});
