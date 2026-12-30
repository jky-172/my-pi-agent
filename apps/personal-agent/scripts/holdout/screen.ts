// Deterministic eligibility filters operate on metadata and unlabelled text only.
import { createHash } from "node:crypto";
import { join } from "node:path";
import { diverse } from "./diverse.ts";
import { reserves } from "./reserves.ts";
import { sources } from "./sources.ts";

export const root = join(import.meta.dirname, "../../experiments/flash-200");
export const cache = join(import.meta.dirname, "../../.artifacts/evaluation/flash-200-pool");
export type Source = { packageName: string; repository: string };
export type Entry = Source & {
	installedVersion: string;
	targetVersion: string;
	release: {
		releaseId: number;
		tagName: string;
		releaseUrl: string;
		rawBody: string;
		publishedAt: string;
		collectedAt: string;
		repository: string;
	};
	provenance: {
		publisher: string;
		license: string;
		previousTime: string;
		targetTime: string;
		gitHead: string | null;
		registry: string;
		source: string;
		bodyHash: string;
	};
};
export type Screened = Source & { outcome: string; eligible: Entry[] };

export function hash(text: string) {
	return createHash("sha256").update(text).digest("hex");
}

// Strip release boilerplate only to screen lengths and detect shared templates, never in model input.
export function content(body: string) {
	return body
		.split(/\r\n?|\n/)
		.map((line) =>
			line
				.replace(/\[([^\]]*)\]\(https?:\/\/[^\s)]+\)/gi, "$1")
				.replace(/https?:\/\/\S+|@[\w-]+|#\d+|\b[a-f\d]{7,40}\b/gi, " ")
				.replace(/^[\s#*+\-\d.]+/, "")
				.replace(/[^a-zA-Z\s]/g, " ")
				.replace(/\s+/g, " ")
				.trim()
				.toLowerCase(),
		)
		.filter(
			(s) =>
				!/^(?:changelog|full changelog|change log|what s changed|what s new|changes|features|patch changes|major changes|minor changes|new contributors|bug fixes|breaking changes|fixes|contributors|release notes|improvements|dependencies|other changes|maintenance|compare|see changelog|thanks|miscellaneous chores|documentation|chores|highlights)$/.test(
					s,
				) &&
				!s.includes("made their first contribution") &&
				/[a-z]{2,} [a-z]{2,}/.test(s),
		);
}

export function eligibleText(body: string) {
	if (
		Buffer.byteLength(body) > 1400 ||
		body.split(/\r\n?|\n/).some((l) => l.length > 1200) ||
		/~~~|\x60{3}|<!--|\b(?:CVE|GHSA|vulnerabilit\w*|security|exploit|XSS|attack|malicious|injection|password|secret|access token)\b|[\w.+-]+@[\w-]+\.[\w.-]+|[\u0080-\uffff]{5,}/i.test(
			body,
		)
	)
		return false;
	const lines = content(body);
	return (
		lines.length >= 1 &&
		lines.length <= 4 &&
		lines.some(
			(s) =>
				s.split(" ").length >= 3 &&
				!/^(?:(?:build|chore|fix) )?(?:deps?|dependabot|bump|update dependencies|release|publish|version|merge pull request|see (?:the )?(?:full |change)|full changelog|compare|for more|this release|sponsor)\b/.test(
					s,
				),
		)
	);
}

export function ordering(source: Source) {
	return hash(`flash-200/v1/${source.repository.toLowerCase()}`);
}

// The first two frames yielded 174 owners. Add a fixed batch ordered independently of the releases.
export const pool = [
	...sources,
	...reserves,
	...diverse.toSorted((a, b) => ordering(a).localeCompare(ordering(b))).slice(0, 80),
];
