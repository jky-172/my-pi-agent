// Exercise the line-to-snapshot boundary independently of paid inference.
import assert from "node:assert/strict";
import { test } from "node:test";
import { numberedRelease, parseLines, requireLines, resolveLines } from "../src/agent/line-evidence.ts";
import { verifyCandidate } from "../src/agent/verification.ts";

const statement = "We removed the named export `lower` from `temper/units`. It mixed two incompatible scales.";
const raw = `## Compatibility\r\n\r\n- ${statement}  \n`;
const note = { ref: "r1", version: "3.0.0", releaseId: 391, untrustedText: raw };
const claim = { evidenceRef: "r1", line: 3, changeType: "removal", exportName: "lower", importPath: "temper/units" };
const reply = { reviewed: ["r1"], changes: [claim] };

test("line schema has no free-form quotation, release ID, tool or location channel", () => {
	const payload = requireLines({ model: "m", tools: [{}], tool_choice: "auto" });
	assert.equal(payload.response_format.json_schema.name, "release_lines");
	assert.doesNotMatch(JSON.stringify(payload), /evidenceSnippet|releaseId|locations|tools|tool_choice/);
	const shown = numberedRelease(note);
	assert.deepEqual(shown.lines, [
		[1, "## Compatibility"],
		[2, ""],
		[3, `- ${statement}  `],
		[4, ""],
	]);
	const result = parseLines(JSON.stringify(reply), [note]);
	assert.equal(result.kind, "ok");
	assert.deepEqual(result.lines, reply);
	assert.deepEqual(result.value.locations, []);
	assert.equal(result.value.changes[0].releaseId, note.releaseId);
	assert.equal(result.value.changes[0].evidenceSnippet, `- ${statement}  `);
});

test("bind by release and physical line, preserving links, Unicode, blank lines and copied punctuation", () => {
	const line = "* Fix `increment` for π ([#31](https://example.invalid/31))   ";
	const second = { ref: "r2", releaseId: 444, firstLine: 8, untrustedText: `Start\r\r${line}` };
	const record = { ...claim, evidenceRef: "r2", line: 10 };
	const result = resolveLines({ reviewed: ["r1", "r2"], changes: [record] }, [note, second]);
	assert.equal(result.kind, "ok");
	assert.equal(result.value.changes[0].evidenceSnippet, line);
	assert.equal(result.value.changes[0].releaseId, 444);
	assert.deepEqual(numberedRelease(second).lines[2], [10, line]);
});

test("reject fabricated locations, schema drift, hidden references, bad indices and ambiguous evidence", () => {
	for (const extra of [
		{ line: 3.5 },
		{ line: "3" },
		{ line: 2 },
		{ line: 0 },
		{ line: -1 },
		{ line: 40 },
		{ releaseId: 391 },
		{ evidenceSnippet: statement },
		{ evidenceRef: "r2" },
		{ changeType: "rewrite" },
	])
		assert.equal(resolveLines({ ...reply, changes: [{ ...claim, ...extra }] }, [note]).kind, "invalid");
	for (const meta of [{ locations: [] }, { reviewed: [] }, { reviewed: ["r1", "r1"] }, { reviewed: ["r1", "r2"] }])
		assert.equal(resolveLines({ ...reply, ...meta }, [note]).kind, "invalid");
	for (const untrustedText of [null, `\n\n${"x".repeat(1201)}`, `${raw}* ${statement}`, `${raw}Text. ${statement}`])
		assert.equal(resolveLines(reply, [{ ...note, untrustedText }]).kind, "invalid");
	assert.equal(resolveLines(reply, [note, note]).kind, "invalid");
	assert.equal(resolveLines(reply, [{ ...note, truncated: true }]).kind, "invalid");
	assert.equal(parseLines("x".repeat(32769), [note]).kind, "invalid");
	assert.equal(parseLines("not JSON", [note]).kind, "invalid");
});

test("a complete line passes through the original whole-document and tool-evidence checks", () => {
	function verify(body: string) {
		const result = resolveLines(reply, [{ ...note, untrustedText: body }]);
		assert.equal(result.kind, "ok");
		const repository = "synthetic/temper";
		return verifyCandidate(
			result.value,
			{
				packageName: "temper",
				installedVersion: "2.0.0",
				targetVersion: note.version,
				repository,
				queries: [],
				releases: [
					{
						ref: "r1",
						version: note.version,
						snapshotRef: "b".repeat(64),
						release: {
							releaseId: note.releaseId,
							repository,
							tagName: "v3.0.0",
							releaseUrl: "https://example.invalid/synthetic/temper/releases/tag/v3.0.0",
							rawBody: body,
							publishedAt: "2026-06-01T00:00:00Z",
							collectedAt: "2026-06-02T00:00:00Z",
						},
					},
				],
			},
			"clauses-6",
		);
	}
	const accepted = verify(raw);
	assert.equal(accepted.changes[0]?.evidenceLevel, "path_verified");
	assert.deepEqual(accepted.issues, ["missing_usage_query"]);
	assert.equal(accepted.usage.complete, false);
	for (const text of [
		`${raw}This removal was reverted.`,
		raw.replace("Compatibility", "Future plans"),
		raw.replace("We removed", "We never removed"),
		raw.replace("temper/units", "temper/other"),
	])
		assert.deepEqual(verify(text).changes, []);
});
