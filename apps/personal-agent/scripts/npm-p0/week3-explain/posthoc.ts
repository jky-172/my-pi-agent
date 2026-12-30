// A development-only projection of already-seen model replies. Keep it out of the registered scores.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { publish } from "../inputs.ts";
import { hash } from "../projects.ts";
import { dir } from "../week3/cases.ts";
import { publicBatch } from "../week3/diagnostics.ts";
import { staticBatch } from "../week3/static.ts";
import { shared } from "../week3-repair/ledger.ts";
import type { run } from "./dispatch.ts";
import { folder } from "./inputs.ts";
import { refine } from "./refine.ts";
import { evidenceSummary } from "./summary.ts";

export function posthoc(checksum: string, mode: "archive" | "verify") {
	const manifest = safeRead(folder, "checksums.json");
	assert.equal(hash(manifest), checksum);
	const file = "predictions.jsonl";
	const data = safeRead(folder, file);
	assert.equal(hash(data), JSON.parse(manifest).files[file]);
	const records: Awaited<ReturnType<typeof run>>["records"] = data
		.trimEnd()
		.split("\n")
		.map((l) => JSON.parse(l));
	const cases = staticBatch("verify");
	const pub = publicBatch(cases, "verify");
	const rows = records.map(({ model, caseId, stage, accepted, choice, check, row, display }) => {
		const i = cases.findIndex((c) => c.info.caseId === caseId);
		const item = cases[i];
		const logs = stage === "public" ? pub[i].publication.logs : undefined;
		const review = choice ? refine(item, shared(item), choice, logs) : null;
		const summary = evidenceSummary(item, row, logs);
		return {
			caseId,
			model,
			stage,
			decision: row.decision,
			accepted,
			frozen: check?.status ?? null,
			previouslyShown: display?.explanation != null,
			review,
			summary,
		};
	});
	const output = join(dir, "explain-review");
	const name = "review.json";
	const result = {
		kind: "post_hoc_development_only",
		previous: checksum,
		source: Object.fromEntries(
			["refine.ts", "summary.ts", "posthoc.ts"].map((n) => [n, hash(readFileSync(join(import.meta.dirname, n)))]),
		),
		rows,
	};
	if (mode === "archive") publish(output, name, result);
	const raw = safeRead(output, name);
	assert.deepEqual(JSON.parse(raw), result, "review_changed");
	return { rows, checksum: hash(raw) };
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	assert(args.length === 2 && args[0] === "archive");
	console.log(posthoc(args[1], "archive").checksum);
}
