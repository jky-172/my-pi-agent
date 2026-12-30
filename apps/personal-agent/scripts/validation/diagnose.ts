// Post-hoc only. Inspect what the host located in each frozen text before it saw a model citation.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { evidenceClauses } from "../../src/agent/verification.ts";
import { ruleClaim } from "../evaluation/claims.ts";
import { validationRoot, verifyValidation } from "./freeze.ts";

type Input = {
	id: string;
	packageName: string;
	targetVersion: string;
	release: { releaseId: number; rawBody: string };
};

/** Show both parsers' obligations, without sending a request or loading predictions into either parser. */
export function diagnose() {
	verifyValidation();
	return ["synthetic-input", "public"].flatMap((cohort) => {
		const inputs: Input[] = JSON.parse(readFileSync(join(validationRoot, cohort, "inputs.json"), "utf8"));
		return inputs.map(({ id, packageName, targetVersion, release }) => {
			const { rawBody, releaseId } = release;
			const locate = (verifier: "clauses-4" | "clauses-5") =>
				evidenceClauses(rawBody, releaseId, packageName, { verifier, version: targetVersion }).map(ruleClaim);
			return { id, packageName, c4: locate("clauses-4"), c5: locate("clauses-5") };
		});
	});
}

if (import.meta.main) {
	assert.equal(process.argv.length, 2);
	console.log(JSON.stringify(diagnose(), null, 2));
}
