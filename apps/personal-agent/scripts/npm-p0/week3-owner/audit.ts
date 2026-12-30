// Rebuild the blind packet from the sealed development batch before joining any owner decisions.
import assert from "node:assert/strict";
import { safeRead } from "../../../src/tools/project.ts";
import { storeOnce } from "../ab-session.ts";
import { hash } from "../projects.ts";
import { lines } from "../week3/static.ts";
import { replay as prior } from "../week3-consistency/replay.ts";
import { parseBallot } from "./ballot.ts";
import { folder, parent, questionnaire } from "./cards.ts";
import { compare, summarize } from "./stats.ts";

const planDigest = "ec65a1790ff6ebb7518423df8a37dc6e8e1443a9697cb0d057bb0ff240815032";
const ballotDigest = "db4fbd4c427cd9c21a29cf0c1c700afab51ae4e2dd078d81251d5d4ed731a3f4";

export async function replay(input: { kind: "pending" } | { kind: "signed"; reply: string }) {
	const { checksum, rows } = await prior();
	assert.equal(checksum, parent);
	const read = (name: string) => safeRead(folder, name);
	const { entries, plan } = questionnaire();
	const saved = read("plan.json");
	assert.equal(hash(saved), planDigest, "plan_changed");
	assert.deepEqual(JSON.parse(saved), plan);
	assert.equal(hash(read("review.html")), plan.html, "worksheet_changed");
	const byTicket = new Map(
		entries.map(({ file, ticket, packet, id, choice }) => {
			assert.equal(hash(read(file)), packet, "packet_changed");
			const row = rows.find((r) => r.id === id);
			assert(row && row.assessment === "review" && row.explanation === choice.explanation, "wrong_source_answer");
			return [ticket, row] as const;
		}),
	);
	const owner = input.kind === "pending" ? [] : parseBallot(input.reply, plan.sheet, plan.packets);
	const signed = owner.map((decision) => {
		const row = byTicket.get(decision.ticket);
		assert(row, "wrong_ticket");
		return { ...decision, id: row.id, accepted: row.accepted, verdicts: row.verdicts };
	});
	const summary = summarize([...byTicket.keys()], signed);
	const status = {
		kind: "w3-owner-1",
		scope: "development_only",
		state: input.kind,
		parent,
		planDigest,
		sheet: plan.sheet,
		priorResponses: rows.length,
		planned: summary.planned,
		signed: summary.signed,
		unsigned: summary.unsigned,
		independentDenominator: summary.independentDenominator,
		independentAccuracy: null,
		additionalRequests: 0,
		additionalMicroCny: 0,
	};
	const pending = { ...status, state: "pending", signed: 0, unsigned: status.planned };
	assert.deepEqual(JSON.parse(read("pending.json")), pending, "wrong_pending_snapshot");
	return { status, signed, summary, rows };
}

/** Preserve chat line breaks in the archive and remove only Markdown break markers for parsing. */
export function ballotText(raw: string) {
	assert.equal(hash(raw), ballotDigest, "ballot_changed");
	return raw.replace(/\\(?=\r?\n)/g, "");
}

/** Overlay the signed decisions only after verifying all prior predictions and the pending snapshot. */
export async function audit(mode: "archive" | "verify", expected?: string) {
	const read = (name: string) => safeRead(folder, name);
	if (mode === "verify") assert.equal(hash(read("checksums.json")), expected, "wrong_owner_seal");
	const { status, signed, summary, rows } = await replay({ kind: "signed", reply: ballotText(read("ballot.md")) });
	assert.equal(status.unsigned, 0);
	const byId = new Map(signed.map((s) => [s.id, s]));
	assert.equal(byId.size, signed.length, "duplicate_answer");
	const references = rows.map(
		({ id, caseId, stage, model, receipt, evidence, accepted, verdicts, assessment, explanation }) => {
			const decision = byId.get(id);
			assert.equal(!!decision, assessment === "review", "wrong_owner_scope");
			const source = decision
				? { kind: "owner" as const, ticket: decision.ticket, packet: decision.packet }
				: { kind: "developer" as const };
			return {
				id,
				caseId,
				stage,
				model,
				receipt,
				input: evidence.input,
				explanation,
				accepted,
				verdicts,
				priorAssessment: assessment,
				source,
				assessment: decision?.assessment ?? assessment,
			};
		},
	);
	const remaining = references.filter((r) => r.source.kind === "developer");
	assert.equal(remaining.length + signed.length, rows.length);
	const metrics = {
		...status,
		ballotDigest,
		owner: summary,
		developerOnly: compare(remaining),
		mixedDevelopment: compare(references),
	};
	const files = [
		"protocol.md",
		"plan.json",
		"review.html",
		"pending.json",
		"ballot.md",
		...signed.map((s) => `${s.ticket}.md`),
	];
	const save = (name: string, data: string) => {
		if (mode === "archive") storeOnce(folder, name, data);
		assert.equal(hash(read(name)), hash(data), name);
		files.push(name);
	};
	save("references.jsonl", lines(references));
	save("metrics.json", `${JSON.stringify(metrics, null, 2)}\n`);
	const code = ["audit.ts", "ballot.ts", "cards.ts", "sheet.ts", "stats.ts"];
	const manifest = {
		parent,
		planDigest,
		ballotDigest,
		code: Object.fromEntries(code.map((n) => [n, hash(safeRead(import.meta.dirname, n))])),
		files: Object.fromEntries(files.sort().map((n) => [n, hash(read(n))])),
	};
	const raw = `${JSON.stringify(manifest, null, 2)}\n`;
	if (mode === "archive") storeOnce(folder, "checksums.json", raw);
	assert.equal(hash(read("checksums.json")), hash(raw), "owner_manifest_changed");
	return { checksum: hash(raw), metrics, references };
}

if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), ["archive"]);
	const { checksum, metrics } = await audit("archive");
	console.log(checksum, metrics.signed, metrics.owner.assessments);
}
