// Run the predictor in a fresh Node process with stdin only and one readable bundle.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { predict, reorder } from "./pilot-static.ts";

assert(process.permission && !process.permission.has("child") && !process.permission.has("fs.write"));
assert.throws(() => readFileSync("labels.jsonl"), { code: "ERR_ACCESS_DENIED" });
assert.throws(() => readFileSync("observations.json"), { code: "ERR_ACCESS_DENIED" });
const input: Buffer[] = [];
process.stdin.on("data", (block: Buffer) => input.push(block));
process.stdin.on("end", () => {
	const rows: unknown[] = JSON.parse(Buffer.concat(input).toString("utf8"));
	assert.equal(rows.length, 24);
	const mode = process.argv[2];
	assert(mode === "static" || mode === "rules");
	for (const row of rows) {
		assert(row && typeof row === "object");
		assert.deepEqual(
			Object.keys(row).sort(),
			mode === "static" ? ["after", "before", "client", "name"] : ["bodies", "pool"],
		);
	}
	// The parent constructs these two projections from pinned archives.
	const output =
		mode === "static"
			? (rows as Parameters<typeof predict>[0][]).map(predict)
			: (rows as Parameters<typeof reorder>[0][]).map(reorder);
	process.stdout.write(JSON.stringify(output));
});
