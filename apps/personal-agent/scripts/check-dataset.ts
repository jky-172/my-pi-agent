// Check annotations against their cited facts. No model, strategy execution or inference of labels.
import { readFileSync } from "node:fs";
import { gt, lte, valid } from "semver";
import { type EvalCase, fixtures, loadInput, manifestPath, manifestValidator } from "../src/dataset.ts";

type Input = ReturnType<typeof loadInput>;
type Problem = { kind: "structure" | "missing" | "leakage"; id: string; message: string };

export function checkDataset(raw: unknown, root = fixtures) {
	const problems: Problem[] = [];
	const ready: string[] = [];
	const pending: string[] = [];
	const stats = {
		planned: 0,
		prepared: 0,
		missing: 0,
		real: 0,
		synthetic: 0,
		holdoutPlan: 0,
		cases: { path_verified: 0, symbol_only: 0, insufficient: 0 },
		changes: { path_verified: 0, symbol_only: 0, insufficient: 0 },
		excluded: 0,
	};
	const result = { stats, ready, pending, problems };
	const parsed = manifestValidator.validate(raw);
	if (!parsed.ok) {
		for (const error of parsed.errors) problems.push({ kind: "structure", id: error.path, message: error.message });
		return result;
	}
	const { cases, datasetVersion, holdoutPlan } = parsed.value;
	stats.planned = cases.filter((row) => row.split === "dev").length;
	stats.holdoutPlan = holdoutPlan.real + holdoutPlan.synthetic;
	const ids = new Set<string>();
	const groups = new Map<string, string>();
	const refs = new Map<string, string>();
	for (const row of cases) {
		const id = row.caseId;
		if (ids.has(id)) problems.push({ kind: "structure", id, message: "Duplicate caseId" });
		ids.add(id);
		if (row.datasetVersion !== datasetVersion || !valid(datasetVersion))
			problems.push({ kind: "structure", id, message: "Dataset version mismatch" });
		for (const [key, index] of [
			[row.groupId.toLowerCase(), groups],
			...row.releaseSnapshotRefs.map((ref) => [ref, refs] as const),
		] as const) {
			if (index.has(key) && index.get(key) !== row.split)
				problems.push({ kind: "leakage", id, message: `Cross-split source ${key}` });
			index.set(key, row.split);
		}
		if (row.split === "holdout")
			problems.push({ kind: "leakage", id, message: "Holdout labels cannot enter the development manifest" });
	}
	// Identity errors make even the denominator ambiguous. Never open a holdout file.
	if (problems.length) return result;
	for (const row of cases) {
		try {
			const input = loadInput(row, root);
			checkEvidence(row, input);
		} catch (error) {
			const missing = error instanceof Error && "code" in error && error.code === "ENOENT";
			if (missing) stats.missing++;
			problems.push({
				kind: missing ? "missing" : "structure",
				id: row.caseId,
				message: error instanceof Error ? error.message : String(error),
			});
			continue;
		}
		stats.prepared++;
		stats[row.sourceType]++;
		if (row.annotationStatus === "pending") pending.push(row.caseId);
		else ready.push(row.caseId);
		const { changes, kind } = row.expectedOutcome;
		for (const level of new Set(changes.map((change) => change.evidenceLevel))) stats.cases[level]++;
		for (const change of changes) stats.changes[change.evidenceLevel]++;
		if (kind === "excluded") stats.excluded += changes.length;
	}
	return result;
}

function checkEvidence(row: EvalCase, input: Input) {
	const { installedVersion, targetVersion, project, releases, source } = input;
	if (!valid(installedVersion) || !valid(targetVersion) || !gt(targetVersion, installedVersion))
		throw new Error("Invalid upgrade interval");
	const byId = new Map(releases.map((r) => [r.releaseId, r]));
	if (
		byId.size !== releases.length ||
		releases.some((r) => !valid(r.tagName)) ||
		!releases.some((r) => valid(r.tagName) === valid(targetVersion))
	)
		throw new Error("Invalid, duplicate or missing target release");
	const outcome = row.expectedOutcome;
	const { location, changes } = outcome;
	const line = source.split(/\r\n?|\n/)[location.line - 1];
	if (location.file !== project.sourceFile || !line) throw new Error("Invalid source location");
	// The small fixtures use single-name import lines. This checks the citation, not a project index.
	if (location.kind === "named") {
		const { exportName, localName, importPath } = location;
		const binding = exportName === localName ? exportName : `${exportName} as ${localName}`;
		if (
			line !== `import { ${binding} } from "${importPath}";` ||
			!(importPath === row.packageName || importPath.startsWith(`${row.packageName}/`))
		)
			throw new Error("Named import or alias mismatch");
	} else if (line !== location.snippet || !line.startsWith("export {")) throw new Error("Invalid re-export");
	for (const [index, change] of changes.entries()) {
		const release = byId.get(change.releaseId);
		const { line, column, sectionLine } = change.sourceLocation;
		const lines = release?.rawBody?.split(/\r\n?|\n/);
		if (
			!release ||
			!lines?.[line - 1]?.startsWith(change.evidenceSnippet, column - 1) ||
			(sectionLine !== undefined && (sectionLine >= line || !lines[sectionLine - 1]?.startsWith("#")))
		)
			throw new Error("Invalid Release evidence");
		if (
			changes
				.slice(0, index)
				.some(
					(c) =>
						c.releaseId === change.releaseId &&
						c.sourceLocation.line === line &&
						c.sourceLocation.column === column,
				)
		)
			throw new Error("Duplicate evidence");
		const inRange = gt(release.tagName, installedVersion) && lte(release.tagName, targetVersion);
		if (inRange === (outcome.kind === "excluded")) throw new Error("Release interval conflicts with label");
		if (change.evidenceLevel !== "insufficient" && !change.evidenceSnippet.includes(`\`${change.exportName}\``))
			throw new Error("Export missing from snippet");
		if (change.evidenceLevel === "path_verified") {
			// This fixture set has one explicit removal form. Do not use the extractor to grade itself.
			if (
				change.changeType !== "removal" ||
				change.evidenceSnippet !== `Removed \`${change.exportName}\` from \`${change.importPath}\`.`
			)
				throw new Error("Unbound removal evidence");
		} else if (outcome.kind !== "uncertain") throw new Error("Weak evidence requires uncertain");
	}
	if (outcome.kind === "uncertain") {
		if (
			outcome.reason === "incomplete_scan"
				? location.kind !== "reexport"
				: !changes.some((c) => c.reason === outcome.reason)
		)
			throw new Error("Unsupported uncertainty reason");
		return;
	}
	if (project.sourceType === "real" && outcome.kind === "not_found")
		throw new Error("An excerpt cannot establish full coverage");
	// Confirm only the annotated witness. No search for additional uses or V1/V2 predictions.
	const witness = changes.find(
		(c) =>
			c.evidenceLevel === "path_verified" &&
			c.importPath === outcome.location.importPath &&
			c.exportName === outcome.location.exportName,
	);
	if (outcome.kind === "affected") {
		if (!witness || (witness.changeType !== "removal" && witness.changeType !== "breaking"))
			throw new Error("Missing high-impact witness");
		const subscribed = row.rule === "high-breaking-removal-v1" || witness.changeType === "breaking";
		if ((outcome.notification === "send") !== subscribed) throw new Error("Notification conflicts with subscription");
	} else if (outcome.kind === "not_found" && witness) throw new Error("Negative label contradicts cited import");
}

if (import.meta.main) {
	try {
		const raw: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
		const report = checkDataset(raw);
		console.dir(report, { depth: null });
		if (report.problems.length) process.exitCode = 1;
	} catch (error) {
		console.error("structure", error instanceof Error ? error.message : error);
		process.exitCode = 1;
	}
}
