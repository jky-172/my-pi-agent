// Re-evaluate the same messages before joining references. Nothing is dispatched or written to earlier batches.
import assert from "node:assert/strict";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { storeOnce } from "../ab-session.ts";
import { hash } from "../projects.ts";
import { dir } from "../week3/cases.ts";
import { lines } from "../week3/static.ts";
import { measure } from "../week3-consistency/counts.ts";
import { corpus } from "../week3-consistency/source.ts";
import { replay as signed } from "../week3-owner/replay.ts";
import { controls, versions } from "./controls.ts";
import { decide } from "./decision.ts";

const folder = join(dir, "scope");
export async function audit(mode: "verify" | "archive", expected?: string) {
	const read = (name: string) => safeRead(folder, name);
	if (mode === "verify") assert.equal(hash(read("checksums.json")), expected, "wrong_scope_seal");
	assert.equal(hash(read("protocol.md")), "ef404db98453fe146265b7af4571d78a5cdba0e02f83d140a66764f42e24e7e3");
	const samples = corpus();
	const predictions = samples.map(({ item, p, choice, logs }) => decide({ item, p, choice, logs }));
	const owner = await signed();
	const tickets = new Map<string, string>();
	const rows = samples.map((s, i) => {
		const { id, caseId, stage, model, choice, record } = s;
		const { accepted, source, assessment, verdicts, explanation, input } = owner.references[i];
		assert.equal(id, owner.references[i].id);
		assert.equal(input, record.inputDigest);
		assert.equal(explanation, choice.explanation);
		assert.equal(accepted, record.accepted);
		if (source.kind === "owner") tickets.set(source.ticket, id);
		const result = predictions[i];
		assert.equal(result.baseline, verdicts.previous);
		assert.equal(result.strict, verdicts.revised);
		const shown = accepted && result.status === "consistent";
		const display = {
			decision: record.row.decision,
			explanation: shown ? explanation : null,
			limits: shown ? result.notices.map((n) => n.limit) : [],
		};
		return {
			id,
			caseId,
			stage,
			model,
			input,
			receipt: record.receipt,
			accepted,
			source,
			assessment,
			result,
			display,
		};
	});
	assert.equal(tickets.size, 8);
	function score(group: typeof rows) {
		return versions.map((version) => ({
			version: version === "status" ? "scoped" : version,
			...measure(
				group.map(({ id, assessment, accepted, result }) => ({
					id,
					assessment,
					accepted,
					verdict: result[version],
				})),
			),
		}));
	}
	const groups = {
		owner: score(rows.filter((r) => r.source.kind === "owner")),
		developerOnly: score(rows.filter((r) => r.source.kind === "developer")),
		mixedDevelopment: score(rows),
	};
	const prior = owner.metrics;
	for (const [name, results] of Object.entries(groups)) {
		const reference =
			name === "owner"
				? prior.owner.versions
				: name === "developerOnly"
					? prior.developerOnly
					: prior.mixedDevelopment;
		for (const { version, ...data } of results)
			if (version !== "scoped")
				assert.deepEqual(data, version === "baseline" ? reference.previous : reference.revised);
	}
	const probes = controls(samples, tickets, folder);
	const metrics = {
		kind: "w3-scope-1",
		scope: "post_hoc_development",
		parent: owner.checksum,
		baseline: "previous",
		strict: "revised",
		additionalRequests: 0,
		additionalMicroCny: 0,
		independent: { total: 0, accuracy: null },
		groups,
		historical: probes.historical.scores,
		targeted: probes.targeted.scores,
	};
	const files = ["protocol.md", "probes.json"];
	function save(name: string, data: string) {
		if (mode === "archive") storeOnce(folder, name, data);
		assert.equal(hash(read(name)), hash(data), name);
		files.push(name);
	}
	save("decisions.jsonl", lines(rows));
	save("historical.jsonl", lines(probes.historical.results));
	save("targeted.jsonl", lines(probes.targeted.results));
	save("metrics.json", `${JSON.stringify(metrics, null, 2)}\n`);
	const manifest = {
		parent: owner.checksum,
		code: Object.fromEntries(
			["audit.ts", "controls.ts", "decision.ts"].map((n) => [n, hash(safeRead(import.meta.dirname, n))]),
		),
		files: Object.fromEntries(files.map((n) => [n, hash(read(n))])),
	};
	const raw = `${JSON.stringify(manifest, null, 2)}\n`;
	if (mode === "archive") storeOnce(folder, "checksums.json", raw);
	assert.equal(hash(read("checksums.json")), hash(raw), "scope_manifest_changed");
	return { checksum: hash(raw), metrics, rows };
}

if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), ["archive"]);
	const { checksum, metrics } = await audit("archive");
	console.log(checksum);
	console.table(metrics.historical);
	console.table(metrics.targeted);
}
