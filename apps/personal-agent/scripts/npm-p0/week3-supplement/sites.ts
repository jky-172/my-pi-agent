// Keep lexical references separate from the actual CommonJS loader failure.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { locations } from "../week3-solo/locations.ts";

const root = join(import.meta.dirname, "../../../.artifacts/npm-p0/w3s-2");
const dir = join(root, "sites");
mkdirSync(dir, { recursive: true });
for (const id of process.argv.slice(2)) {
	assert.match(id, /^s\d{4}$/);
	const row: Parameters<typeof locations>[0] = JSON.parse(readFileSync(join(root, "text", `${id}.json`), "utf8"));
	assert.equal(row.caseId, id);
	const result = locations(row);
	const path = join(dir, `${id}.json`);
	if (existsSync(path)) assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), result);
	else writeFileSync(path, `${JSON.stringify(result)}\n`, { flag: "wx" });
	console.log(id, result.sites.length, result.gaps.length);
}
