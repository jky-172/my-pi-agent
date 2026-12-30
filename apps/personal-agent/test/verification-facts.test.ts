// Vary one piece of upstream evidence at a time, without a model or a downstream import.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compile } from "@earendil-works/pi-schema";
import {
	type Candidate,
	evidenceClauses,
	type VerificationContext,
	verifyCandidate,
} from "../src/agent/verification.ts";
import { changeSchema } from "../src/extraction.ts";

const schema = compile(changeSchema);
const repository = "synthetic/loom";
const path = "@loom/mesh/binary";
const removed = "Version 2 drops the `unpack` export from `@loom/mesh/binary`.";
type Claim = Candidate["changes"][number];

function verify(rawBody: string, overrides: Partial<Claim> = {}) {
	const release = {
		repository,
		rawBody,
		releaseId: 42,
		tagName: "v2.0.0",
		releaseUrl: "https://example.invalid/synthetic/loom/releases/tag/v2.0.0",
		publishedAt: "2026-01-01T00:00:00Z",
		collectedAt: "2026-01-02T00:00:00Z",
	};
	const context: VerificationContext = {
		repository,
		packageName: "@loom/mesh",
		installedVersion: "1.0.0",
		targetVersion: "2.0.0",
		releases: [{ release, ref: "r1", version: "2.0.0", snapshotRef: "a".repeat(64) }],
		queries: [],
	};
	const claim: Claim = {
		releaseId: 42,
		evidenceRef: "r1",
		changeType: "removal",
		exportName: "unpack",
		importPath: path,
		evidenceSnippet: rawBody,
		...overrides,
	};
	const result = verifyCandidate({ reviewed: ["r1"], changes: [claim], locations: [] }, context, "clauses-5");
	for (const fact of result.changes) assert(schema.check(fact));
	return result;
}

test("active, passive and entry-first removals bind the same symbol and scoped path", () => {
	for (const evidenceSnippet of [
		removed,
		"We removed the deprecated function `unpack` from `@loom/mesh/binary`.",
		"The deprecated named export `unpack` has been dropped from `@loom/mesh/binary`.",
		"This release removes `unpack` from the public exports of `@loom/mesh/binary`.",
		"`@loom/mesh/binary` no longer exposes `unpack`.",
	]) {
		const body = `## Changes\r\n\r\n- ${evidenceSnippet}`;
		const result = verify(body, { evidenceSnippet });
		assert.deepEqual(result.issues, ["missing_usage_query"], body);
		assert.equal(result.changes.length, 1);
		assert.partialDeepStrictEqual(result.changes[0], {
			changeType: "removal",
			exportName: "unpack",
			importPath: path,
			evidenceLevel: "path_verified",
			sourceLocation: { line: 3, column: 3 },
			evidenceSnippet,
		});
	}
});

test("a completed removal survives an unrelated denial or a description of the old defect", () => {
	for (const note of ["We did not remove `pack`.", "It could return a corrupted frame."]) {
		const body = `${removed} ${note}`;
		for (const evidenceSnippet of [removed, body])
			assert.equal(verify(body, { evidenceSnippet }).changes[0]?.evidenceLevel, "path_verified", body);
	}
});

test("the release version constrains explicit subjects and a later roadmap does not rewrite the release", () => {
	for (const version of ["1", "3", "2.1", "2.0.1"])
		assert.deepEqual(verify(removed.replace("Version 2", `Version ${version}`)).changes, [], version);
	const evidenceSnippet = removed.replace("Version 2", "Version 2.0.0");
	const body = `## Changes\n- ${evidenceSnippet}\n## Future changes\n- Extend the encoder.`;
	assert.equal(verify(body, { evidenceSnippet }).changes[0]?.evidenceLevel, "path_verified");
});

test("a retained export contradicts removal only for the same entry point, including before lookup", () => {
	const claim = { evidenceSnippet: removed };
	const settings = { verifier: "clauses-5", version: "2.0.0" } as const;
	for (const entry of ["@loom/mesh", path]) {
		const body = `${removed}\n\`${entry}\` still exports \`unpack\`.`;
		const facts = evidenceClauses(body, 42, "@loom/mesh", settings);
		const expected = entry === path ? [] : [path];
		assert.deepEqual(
			facts.flatMap((f) => (f.evidenceLevel === "path_verified" ? [f.importPath] : [])),
			expected,
		);
		assert.deepEqual(
			verify(body, claim).changes,
			facts.filter((f) => f.evidenceLevel === "path_verified"),
		);
	}
});

test("a deprecated export can be removed now, but a migration hint supplies no path", () => {
	const evidenceSnippet = "The deprecated export `unpack` was removed.";
	const body = `${evidenceSnippet} Use \`@loom/mesh/binary\` instead.`;
	const result = verify(body, { evidenceSnippet, importPath: null });
	assert.equal(result.changes[0]?.evidenceLevel, "symbol_only");
	assert.equal(result.changes[0].changeType, "removal");
	const forged = verify(body, { evidenceSnippet });
	assert(forged.issues.includes("unsupported_import_path"));
	assert.equal(forged.changes[0]?.evidenceLevel, "symbol_only");
});

test("plans, conditions, deprecation and negation do not prove a completed removal", () => {
	for (const body of [
		"The named export `unpack` has been deprecated.",
		"The deprecated export `unpack` will be removed.",
		"We plan to drop the `unpack` export.",
		"The `unpack` export has not been dropped.",
		"We might remove `unpack`.",
		"If enabled, this release removes `unpack`.",
	]) {
		assert.deepEqual(verify(body, { importPath: null }).changes, [], body);
		const scoped = `${body.slice(0, -1)} from \`@loom/mesh/binary\`.`;
		assert.deepEqual(verify(scoped).changes, [], scoped);
	}
});

test("removing a parameter, property or option cannot establish removal of its owner or the field as an export", () => {
	for (const body of [
		"Version 2 drops the `strict` option from `unpack`.",
		"This release removes the `strict` parameter from `unpack` in `@loom/mesh/binary`.",
		"The `strict` property was removed from `@loom/mesh/binary`.",
	]) {
		for (const exportName of ["unpack", "strict"]) assert.deepEqual(verify(body, { exportName }).changes, [], body);
	}
});

test("a verbatim substring cannot escape a denial, an exception, an example or a withdrawal", () => {
	for (const body of [
		`## Planned changes\n- ${removed}`,
		`### Examples\n#### Changes\n- ${removed}`,
		`~~~md\n${removed}\n~~~`,
		`Suppose ${removed}`,
		`${removed}\n  only for tests`,
		`${removed} This change was reverted.`,
		`${removed}\nWe did not remove \`unpack\`.`,
		`${removed}\n\`unpack\` is still exported.`,
	])
		assert.deepEqual(verify(body, { evidenceSnippet: removed }).changes, [], body);
});

test("an explicit withdrawal after an explanation reverses the removal", () => {
	for (const reason of ["reverted", "withdrawn"]) {
		const body = `${removed} It could return a corrupted frame. This removal was ${reason}.`;
		assert.deepEqual(verify(body, { evidenceSnippet: removed }).changes, [], body);
	}
});

test("a plain text correction can deny a quoted export", () => {
	for (const note of ["We did not remove unpack.", "unpack was not removed."]) {
		const body = `${removed}\nCorrection: ${note}`;
		assert.deepEqual(verify(body, { evidenceSnippet: removed }).changes, []);
	}
});

test("a singular retraction does not veto another export and a collective retraction does", () => {
	const body = `${removed}\nWe removed \`pack\` from \`@loom/mesh\`.\n`;
	const kept = verify(`${body}This removal was reverted.`, { evidenceSnippet: removed });
	assert.equal(kept.changes[0]?.evidenceLevel, "path_verified");
	assert.deepEqual(kept.coverage.omitted, []);
	assert.deepEqual(verify(`${body}These removals were reverted.`, { evidenceSnippet: removed }).changes, []);
});

test("compose owner, tense and target modifiers independently and keep list coverage", () => {
	for (const subject of ["We have", "In v2.0, we", "This release"]) {
		for (const target of ["the old function", "the previously deprecated named export"]) {
			const verb = subject === "This release" ? "removes" : "removed";
			const clause = `${subject} ${verb} ${target} \`unpack\` from the public exports of \`@loom/mesh/binary\`.`;
			assert.equal(verify(clause).changes[0]?.evidenceLevel, "path_verified");
			assert.deepEqual(verify(clause.replace(verb, "planned to remove")).changes, []);
		}
	}
	const list = "Removed exports from `@loom/mesh/binary`: `pack`, `unpack`.";
	assert.equal(verify(list).changes[0]?.evidenceLevel, "path_verified");
	assert.deepEqual(verify(list).coverage.omitted, ["r1"]);
	assert.deepEqual(verify(`${list} This removal was withdrawn.`, { evidenceSnippet: list }).changes, []);
});

test("a different path, export, action or truncated citation cannot substitute for the original", () => {
	for (const fields of [
		{ importPath: "@loom/mesh" },
		{ exportName: "pack" },
		{ changeType: "deprecation" as const },
		{ evidenceSnippet: "drops the `unpack` export" },
		{ evidenceSnippet: "`unpack` export from `@loom/mesh/binary`." },
	])
		assert.deepEqual(verify(removed, fields).changes, []);
	for (const importPath of ["@loom/mesh-x/binary", "@loom/mesh/../binary", "@loom/mesh//binary"])
		assert.deepEqual(verify(removed.replace(path, importPath), { importPath }).changes, []);
});

test("a fix can describe a possible past behavior without proving an export removal or path", () => {
	const body = "Fix bug in `unpack` which could cause an empty frame to be returned for valid input.";
	const result = verify(body, { changeType: "behavior", importPath: null });
	assert.equal(result.changes[0]?.evidenceLevel, "symbol_only");
	assert.equal(result.changes[0].changeType, "behavior");
	assert.deepEqual(verify(body).changes, []);
	const forged = verify(body, { changeType: "behavior" });
	assert.equal(forged.changes[0]?.evidenceLevel, "symbol_only");
	assert(forged.issues.includes("unsupported_import_path"));
});

test("negation of a defect under repair does not deny the behavior fix", () => {
	const body = "Fix `unpack()` not returning the result when the stream closes.";
	const claim = { changeType: "behavior" as const, importPath: null };
	assert.equal(verify(body, claim).changes[0]?.evidenceLevel, "symbol_only");
	const denied = `${body}\nThe behavior of \`unpack()\` has not changed.`;
	assert.deepEqual(verify(denied, { ...claim, evidenceSnippet: body }).changes, []);
});
