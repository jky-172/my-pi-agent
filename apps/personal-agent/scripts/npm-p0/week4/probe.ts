// Positive and negative filesystem controls in a disposable, credential-free Node process.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const blocked = ["custody", "labels", "preview", "report", "independent", "future-log"];
const groups = ["A", "B", "C", "R", "D", "E"] as const;

export function probe() {
	const root = mkdtempSync(join(tmpdir(), "w4-probe-"));
	try {
		for (const name of [...blocked, "allowed", "public-log"]) writeFileSync(join(root, name), "canary");
		return groups.map((group) => {
			const args = [
				"--permission",
				`--allow-fs-read=${import.meta.filename}`,
				`--allow-fs-read=${join(root, "allowed")}`,
			];
			if (group === "D" || group === "E") args.push(`--allow-fs-read=${join(root, "public-log")}`);
			const result = execFileSync(process.execPath, [...args, import.meta.filename, "child", group], {
				cwd: root,
				encoding: "utf8",
				env: {},
			});
			return { group, denied: JSON.parse(result) as string[] };
		});
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

if (import.meta.main) {
	if (process.argv[2] === "child") {
		const pub = process.argv[3] === "D" || process.argv[3] === "E";
		assert.equal(readFileSync("allowed", "utf8"), "canary");
		if (pub) assert.equal(readFileSync("public-log", "utf8"), "canary");
		const denied = pub ? blocked : [...blocked, "public-log"];
		for (const name of denied) assert.throws(() => readFileSync(name), { code: "ERR_ACCESS_DENIED" });
		console.log(JSON.stringify(denied));
	} else console.log(JSON.stringify({ mode: "synthetic", node: process.version, probes: probe() }));
}
