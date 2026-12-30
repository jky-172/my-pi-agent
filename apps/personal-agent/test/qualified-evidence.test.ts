// Preserve the original proposal, the independently verified qualifier and the distinction between a name and an export.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compile } from "@earendil-works/pi-schema";
import { candidatePayload, verifierFor } from "../src/agent/candidate-payload.ts";
import { analysisPrompt } from "../src/agent/context.ts";
import { parseLines } from "../src/agent/line-evidence.ts";
import { flashModel, settings } from "../src/agent/model.ts";
import { type Candidate, type ClaimDecision, verifyCandidate } from "../src/agent/verification.ts";
import { assessImpact } from "../src/analysis/impact.ts";
import { changeSchema, evidenceText } from "../src/extraction.ts";

type Claim = Candidate["changes"][number];
const repository = "synthetic/transport";
const releaseId = 32;
const valid = compile(changeSchema);
const head = '- The protocol revision is now "binary", which is a breaking change, but should not affect clients';
const condition = "  as long as the supported engine version is used (8.5 or later)";

function claim(
	evidenceSnippet: string,
	changeType: Claim["changeType"] = "breaking",
	exportName: string | null = null,
): Claim {
	return { releaseId, evidenceSnippet, changeType, exportName, evidenceRef: "r1", importPath: null };
}

function check(rawBody: string, changes: Claim[], reviewed = ["r1"]) {
	const release = {
		repository,
		releaseId,
		rawBody,
		tagName: "v3.1.0",
		releaseUrl: "https://example.invalid/synthetic/transport/releases/tag/v3.1.0",
		publishedAt: "2025-08-10T00:00:00Z",
		collectedAt: "2025-08-20T00:00:00Z",
	};
	const context = {
		repository,
		packageName: "transport",
		installedVersion: "2.0.0",
		targetVersion: "3.1.0",
		releases: [{ ref: "r1", release, version: "3.1.0", snapshotRef: "e".repeat(64) }],
		queries: [],
	};
	const decisions: ClaimDecision[] = [];
	const original = structuredClone(changes);
	const candidate = { changes, reviewed, locations: [] };
	const result = verifyCandidate(candidate, context, "clauses-12", decisions);
	assert.deepEqual(verifyCandidate(candidate, context, "clauses-12"), result);
	assert.equal(decisions.length, changes.length);
	assert.deepEqual(changes, original);
	for (const change of result.changes) assert(valid.check(change));
	return { ...result, decisions };
}

test("adjacent runtime concession stays in the report and never counts as another break", () => {
	const rawBody = `### Breaking changes\r\n\r\n${head}\r\n${condition}\r\n\r\n## Other`;
	const qualification = { line: 4, column: 3, text: condition.trim() };
	const anchor = claim(head);
	const tail = claim(condition);
	for (const proposals of [[anchor], [tail, anchor], [anchor, tail], [anchor, { ...anchor }, tail]]) {
		const r = check(rawBody, proposals);
		assert.deepEqual(r.changes, [
			{
				releaseId,
				evidenceSnippet: head.slice(2),
				sourceLocation: { line: 3, column: 3 },
				qualification,
				changeType: "breaking",
				evidenceLevel: "insufficient",
				reason: "missing_export_name",
			},
		]);
		assert.equal(evidenceText(r.changes[0]), `${head.slice(2)}\n${condition.trim()}`);
		assert.equal(assessImpact(r.changes, r.usage).kind, "uncertain");
		assert.deepEqual(r.independentSymbols, []);
		assert.deepEqual(r.decisions[proposals.indexOf(anchor)], {
			kind: "accepted",
			basis: "qualified_breaking_change",
			reason: "missing_export_name",
			evidenceLevel: "insufficient",
			qualification,
		});
		if (proposals.includes(tail))
			assert.deepEqual(r.decisions[proposals.indexOf(tail)], { kind: "rejected", reason: "qualification_only" });
		if (proposals.length === 3) assert.deepEqual(r.decisions[1], { kind: "rejected", reason: "duplicate_change" });
	}
	assert.deepEqual(check(rawBody, [tail]).changes, []);
	assert.deepEqual(check(rawBody, []).changes, []);
});

test("other subjects, value transitions, version operators and physical line endings use the same evidence rule", () => {
	for (const [line, tail] of [
		[
			"* Output encoding changed from utf8 to ascii, which is a breaking change, though it does not impact users",
			"provided that you use Parser 3.2+",
		],
		[
			"1. The module now defaults to esm, which is a breaking change, but will not break consumers",
			"when running Engine v10 or newer.",
		],
		[
			"- Archive layout has changed to v7, which is a breaking change, but this should not affect applications",
			"if the required Node.js version is installed (20 or higher)",
		],
		[
			"- **Breaking change:** Transport framing now defaults to protobuf, although it should not affect users",
			"when using Decoder 4.1 or newer",
		],
	]) {
		for (const separator of ["\r", "\n", "\r\n"]) {
			const r = check(line + separator + tail, [claim(tail), claim(line)]);
			assert.equal(r.changes.length, 1, line);
			assert.equal(r.changes[0].sourceLocation.line, 1);
			assert.equal(r.decisions[0].kind, "rejected");
			assert.equal(evidenceText(r.changes[0]), `${line.replace(/^[-*1.]+ /, "")}\n${tail}`);
		}
	}
});

test("an action cannot import an adjacent qualifier across an exclusion, heading, sibling, fence or correction", () => {
	const pair = `${head}\n${condition}`;
	for (const rawBody of [
		head,
		condition,
		`${head}\n\n${condition}`,
		`${head}\n- ${condition.trim()}`,
		`${head}\n## Notes\n${condition}`,
		`${pair}\n${head}`,
		`${pair}\n${condition}`,
		`### Examples\n${pair}`,
		`## Internal\n### Breaking changes\n${pair}`,
		`~~~\n${pair}\n~~~`,
		`Imagine the following:\n${pair}`,
		`${pair}\n  only in tests`,
		`${pair}\n  - only for the test harness`,
		`${pair}\n- This statement is incorrect.`,
		`${pair}\n- That was an example.`,
		`${pair}\n- This was never released.`,
		`${pair}\n- This was reverted.`,
		`${pair}\n- Change of plans\n- The change was withdrawn.`,
		`${pair}\n- No breaking changes.`,
		`${pair}\n- Correction: applies to private code.`,
		`${head}\n    ${condition.trim()}`,
		`${head}\nif the next version is approved`,
		`${head}\nwhen running Engine v10 or newer only in tests`,
		`${head}\nif you use Parser 8.0 or later. This was cancelled.`,
	])
		assert.deepEqual(check(rawBody, [claim(head)]).changes, [], rawBody);
	assert.equal(check(`### Internal\n### Breaking changes\n${pair}`, [claim(head)]).changes.length, 1);
	for (const line of [
		head.replace("is now", "might become"),
		head.replace("a breaking", "not a breaking"),
		head.replace("is now", "will be"),
		head.replace("is now", "was previously"),
		head.replace("The protocol", "The proposed protocol"),
		head.replace("is now", "changed from binary to").replace('"binary"', "binary"),
		head.replace("The protocol revision", "The internal setting"),
		head.replace("revision", "revision?"),
		head.replace("The protocol", "The hypothetical protocol"),
		head.replace("The protocol", "Next release protocol"),
		head.replace("The protocol", "In version 0.9 protocol"),
	])
		assert.deepEqual(check(`${line}\n${condition}`, [claim(line)]).changes, [], line);
});

test("the original whole anchor, reviewed source, release and all identity fields remain mandatory", () => {
	const body = `${head}\n${condition}`;
	const c = claim(head);
	for (const p of [
		claim(head.slice(2)),
		claim(body),
		claim(head, "behavior"),
		claim(head, "breaking", "emit"),
		{ ...c, importPath: "transport" },
		{ ...c, releaseId: 9 },
		{ ...c, evidenceRef: "r2" },
	])
		assert.deepEqual(check(body, [p]).changes, []);
	assert.deepEqual(check(body, [c], []).changes, []);
	const projected = { ref: "r1", releaseId, untrustedText: body, truncated: true };
	const payload = {
		reviewed: ["r1"],
		changes: [{ line: 1, changeType: "breaking", exportName: null, importPath: null, evidenceRef: "r1" }],
	};
	assert.equal(parseLines(JSON.stringify(payload), [projected]).kind, "invalid");
});

test("missing acting subjects are diagnostic only, including a shared failure or a coordinated call list", () => {
	const examples: [string, string[]][] = [
		["- abcdef9: Fix `decode` losing frames while chunking. The `debug` option could not help.", ["decode"]],
		[
			"- Fixed empty records in `fetchOne()`, `fetchAll()` and `pick()` when `env.resolve` is missing.",
			["fetchOne", "fetchAll", "pick"],
		],
		[
			"- Fixed a crash with old engines. Reading a file, `Doc#parse()`, `readAll()` and the scheduler could hang because `Runtime` invoked `other()`.",
			["readAll"],
		],
		["- **ui/widget:** normalize render() output values before formatting", ["render"]],
		["- fix(codec): sort encode() keys before saving", ["encode"]],
		[
			"- Fixed invalid dates in `load()`, `save()`, and `replace()` when the clock is missing.",
			["load", "save", "replace"],
		],
	];
	for (const [line, subjects] of examples) {
		const result = check(`### Bug fixes\n${line}`, [claim(line, "behavior"), claim(line, "behavior", "other")]);
		assert.deepEqual(
			result.decisions,
			[
				{ kind: "rejected", reason: "missing_behavior_subject", subjects },
				{ kind: "rejected", reason: "unbound_behavior_subject", subjects },
			],
			line,
		);
		assert.deepEqual(result.changes, []);
		assert.deepEqual(result.usage.imports, []);
		assert.deepEqual(result.independentSymbols, []);
	}
});

test("a direct call omitted by the proposal can still have independent evidence from the original extractor", () => {
	const line = "- `streamRows()` now returns tokens on empty input.";
	const r = check(line, [claim(line, "behavior")]);
	assert.deepEqual(r.decisions, [{ kind: "rejected", reason: "missing_behavior_subject", subjects: ["streamRows"] }]);
	assert.deepEqual(r.changes, []);
	assert.deepEqual(r.independentSymbols, check(line, []).independentSymbols);
	assert.partialDeepStrictEqual(r.independentSymbols, [{ exportName: "streamRows", evidenceLevel: "symbol_only" }]);
});

test("mentioning a caller, instance, input, field or cause does not require the model to invent a name", () => {
	for (const line of [
		"- Fixed a crash when `handler()` returns an empty value.",
		"- Fixed the encoding error in `socket.flush()` when disconnected.",
		"- Fixed input handling after calling `waitFor()`.",
		"- Fix `theme` being ignored in nested panels.",
		"- Fixed `output` option when using `read()`.",
		"- Fixed `label` string conversion when parsing numbers.",
		"- Fixed a crash. The parser could fail because `lookup()` was missing.",
		"- Fixed a crash. Calling `reset()` could fail on shutdown.",
		"- Fixed a crash in the client. See [`example()`](https://example.invalid).",
	]) {
		const r = check(line, [claim(line, "behavior")]);
		assert.equal(r.changes.length, 1, line);
		assert.equal(r.changes[0].evidenceLevel, "insufficient");
	}
});

test("the correct named repair survives a missing or wrong subject, with no guessed entry", () => {
	const line = "- Fix `open` returning a stale key on reconnect.";
	const good = claim(line, "behavior", "open");
	const bad = claim(line, "behavior");
	for (const claims of [
		[good, bad],
		[bad, good],
		[{ ...good, exportName: "Open" }, good, { ...good, importPath: "transport" }],
	]) {
		const r = check(line, claims);
		assert.equal(r.changes.length, 1);
		assert.partialDeepStrictEqual(r.changes[0], { exportName: "open", evidenceLevel: "symbol_only" });
		assert.equal(assessImpact(r.changes, r.usage).kind, "uncertain");
	}
	const mixed = `${line} Fixed a crash when reading a blank record.`;
	const r = check(mixed, [claim(mixed, "behavior"), claim(mixed, "behavior", "open")]);
	assert.deepEqual(
		r.changes.map((c) => c.evidenceLevel),
		["insufficient", "symbol_only"],
	);
});

test("a coordinated repair keeps the exact named calls but excludes its input, cause and suggested path", () => {
	const line = "- Fixed invalid counts in `load()` and `save()` when `other()` returns a negative number.";
	const proposals = ["other", "save", "load", null].map((name) => claim(line, "behavior", name));
	for (const items of [proposals, proposals.toReversed()]) {
		const r = check(line, [...items, { ...proposals[1], importPath: "transport/files" }]);
		assert.deepEqual(r.changes.map((c) => (c.evidenceLevel === "symbol_only" ? c.exportName : null)).sort(), [
			"load",
			"save",
		]);
		assert.equal(r.usage.imports.length, 0);
	}
	const veto = "- `save()` has not changed.";
	assert.deepEqual(check(`${line}\n${veto}`, [proposals[1]]).changes, []);
	const incoming = "- Fixed a crash from `externalInput()` when parsing records.";
	assert.deepEqual(check(incoming, [claim(incoming, "behavior", "externalInput")]).changes, []);
});

test("the opt-in revision pins the verifier without changing proposal generation or the default", () => {
	const config = (schema?: string) =>
		settings("siliconflow", "prepared", {
			PA_MODEL_ID: flashModel,
			PA_PROMPT_VERSION: "upgrade-5",
			PA_FLASH_SCHEMA: schema,
		});
	const old = config("semantic-11"),
		current = config("semantic-12");
	assert.equal(verifierFor(config()), "clauses-9");
	assert.equal(verifierFor(old), "clauses-11");
	assert.equal(verifierFor(current), "clauses-12");
	assert.equal(
		analysisPrompt("upgrade-5", "lines", verifierFor(old)),
		analysisPrompt("upgrade-5", "lines", verifierFor(current)),
	);
	assert.deepEqual(candidatePayload(old, ["r1"])({}), candidatePayload(current, ["r1"])({}));
});
