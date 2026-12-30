// Freeze whole Release bodies into bounded turns. The same partition is used to validate saved submissions.
import { arr, compile, str } from "@earendil-works/pi-schema";
import { usesLines } from "./candidate-payload.ts";
import { excerpts, type readNotes } from "./context.ts";
import { type LineCandidate, lineSchema, numberedRelease, parseLines, resolveLines } from "./line-evidence.ts";
import type { ModelSettings } from "./model.ts";
import { parseCandidate } from "./verification.ts";

type Note = ReturnType<typeof readNotes>[number];
type Whole = { ref: string; version: string; releaseId: number; firstLine: 1; untrustedText: string; truncated: false };
export type ReviewBatch = { releases: Whole[]; refs: string[]; omitted: number; truncated: boolean };

// Reserve a lookup turn and a submission per batch under the existing four-request ceiling.
// A single remaining slot can only submit. Leave room for the prompt, tools, schema and query summaries.
export function reviewBatches(notes: readonly Note[], maxAttempts: number) {
	const limit = Math.max(1, Math.floor(maxAttempts / 2));
	const groups: { chars: number; bytes: number; releases: Whole[] }[] = [];
	let omitted = notes.length;
	for (const { ref, version, release } of notes) {
		const raw = release.rawBody;
		if (!raw || raw.length > 8192 || !raw.trim()) continue;
		const note: Whole = {
			ref,
			version,
			releaseId: release.releaseId,
			firstLine: 1,
			untrustedText: raw,
			truncated: false,
		};
		// Count the escaped JSON inside the provider's message string, including quotes and backslashes.
		const bytes = Buffer.byteLength(JSON.stringify(JSON.stringify(numberedRelease(note)))) + 1;
		if (bytes > 20480) continue;
		let group = groups.find((g) => g.releases.length < 8 && g.chars + raw.length <= 8192 && g.bytes + bytes <= 20480);
		if (!group) {
			if (groups.length >= limit) continue;
			group = { chars: 0, bytes: 0, releases: [] };
			groups.push(group);
		}
		group.releases.push(note);
		group.chars += raw.length;
		group.bytes += bytes;
		omitted--;
	}
	return groups.map(
		({ releases }): ReviewBatch => ({ releases, refs: releases.map((n) => n.ref), omitted, truncated: omitted > 0 }),
	);
}

// This envelope contains the unedited terminal text of each batch, never a draft or tool transcript.
const submissions = compile(arr(str(), { maxItems: 2, minItems: 1 }));
const candidate = compile(lineSchema);
export function archivableReviews(raw: unknown): raw is string[] {
	if (!submissions.check(raw)) return false;
	try {
		return raw.every((text) => candidate.check(JSON.parse(text)));
	} catch {
		return false;
	}
}

/** Use the frozen context policy for both online validation and offline replay. */
export function parseReview(text: string, notes: Note[], config: ModelSettings) {
	if (config.promptVersion === "upgrade-5") {
		const batches = reviewBatches(notes, config.maxModelAttempts);
		return {
			parsed: parseReviews(text, batches),
			truncated: !batches.length || batches[0].truncated,
			groups: batches.map((b) => b.releases),
		};
	}
	const shown = excerpts(notes, config.promptVersion);
	return {
		parsed: usesLines(config) ? parseLines(text, shown.releases) : parseCandidate(text),
		truncated: shown.truncated,
		groups: [shown.releases],
	};
}

function parseReviews(text: string, batches: ReviewBatch[]): ReturnType<typeof parseLines> {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return { kind: "invalid", reason: "invalid_json" };
	}
	if (!submissions.check(raw) || raw.length > batches.length) return { kind: "invalid", reason: "invalid_schema" };
	const merged: LineCandidate = { reviewed: [], changes: [] };
	for (const [i, reply] of raw.entries()) {
		const result = parseLines(reply, batches[i].releases);
		if (result.kind === "invalid") return result;
		merged.reviewed.push(...result.lines.reviewed);
		merged.changes.push(...result.lines.changes);
	}
	if (raw.length !== batches.length) return { kind: "invalid", reason: "invalid_release_review" };
	// Enforce the original aggregate change ceiling and reject duplicates across batches too.
	return resolveLines(
		merged,
		batches.flatMap((b) => b.releases),
	);
}
