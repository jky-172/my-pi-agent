// An independent, synthetic response for the verifier only. Never loaded by a model or extractor.
import type { Candidate, VerificationContext } from "../src/agent/verification.ts";

export function simulatedCandidate({ releases }: VerificationContext): Candidate {
	const changes: Candidate["changes"] = [];
	for (const [index, lines] of [
		[1, [5, 6, 7, 16]],
		[3, [5, 7, 8, 9, 10, 11]],
	] as const) {
		const { ref, release } = releases[index];
		for (const line of lines) {
			const evidenceSnippet = release.rawBody?.split(/\r\n?|\n/)[line - 1].replace(/^- /, "");
			if (!evidenceSnippet) throw new Error("Missing simulation quote");
			changes.push({
				releaseId: release.releaseId,
				evidenceRef: ref,
				evidenceSnippet,
				changeType: "behavior",
				exportName: index === 1 && line === 7 ? "$" : index === 1 && line === 16 ? "execaNode" : null,
				importPath: null,
			});
		}
	}
	return { reviewed: releases.map((r) => r.ref), changes, locations: [] };
}
