// Custodian verifies the grant at each handoff. Only projected cells leave the trusted host.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { digest } from "../week3/cases.ts";
import type { Input } from "../week3-closeout/plan.ts";
import { preflight, store } from "../week3-closeout/seal.ts";
import { type Frozen, type Static, sealPredictions, staticSeal } from "./archive.ts";
import { external, verified } from "./custody.ts";
import { batch } from "./identity.ts";

function main() {
	const [mode, path, pin, root, output, anchor] = process.argv.slice(2);
	const dir = external(path),
		archive = external(output);
	assert.notEqual(dir, archive);
	const ctx = verified(dir, pin, root);
	const { statement } = preflight(ctx, dir, pin, Date.now());
	const rows: Input[] = readFileSync(join(dir, "inputs.jsonl"), "utf8")
		.trimEnd()
		.split(/\r?\n/)
		.map((l) => JSON.parse(l));
	const review: { language: "JS" | "TS" }[] = JSON.parse(readFileSync(join(dir, "review.json"), "utf8"));
	const f: Frozen = {
		batch,
		root,
		budget: statement.budget,
		tasks: rows.map((r, i) => ({
			caseId: r.caseId,
			input: digest(r),
			sha: r.sha,
			upstream: ctx.queue[i].upstream,
			language: review[i].language,
			source: r.sourceDigest,
			from: r.from,
			to: r.to,
			releases: r.releases,
			packages: digest([r.oldPackage, r.newPackage]),
		})),
	};
	if (mode === "plan") {
		store(archive, "plan.json", JSON.stringify(f));
		return;
	}
	const open = (name: string) => JSON.parse(readFileSync(join(archive, name), "utf8"));
	assert.deepEqual(open("plan.json"), f);
	const data: Static[] = open("submitted-static.json");
	const start = JSON.parse(readFileSync(join(dir, "freeze.json"), "utf8")).at;
	assert(data.every((r) => r.attempts.every((a) => a.at >= start && a.at <= Date.now())));
	if (mode === "static") {
		console.log({ batch, staticPin: staticSeal(f, archive, data, "write") });
		return;
	}
	assert(mode === "public" && anchor);
	const result = sealPredictions(f, archive, data, anchor, () => open("submitted-public.json"), "write");
	console.log({ batch, predictionPin: result.root });
}
if (import.meta.main) {
	try {
		main();
	} catch {
		console.error("handoff_refused");
		process.exitCode = 1;
	}
}
