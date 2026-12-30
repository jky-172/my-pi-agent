// Evaluate the unchanged setup-python sources against both locked semver archives.
import { comparePackageTypes } from "../../src/analysis/package-types.ts";
import type { Prepared } from "./ab-plan.ts";
import { readPythonDeclarations } from "./declaration-cache.ts";

export function pythonTypes(p: Prepared, before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>) {
	const { cache, declarations, companion, files } = readPythonDeclarations(p);
	const client = {
		files: Object.entries(p.plan.sources).map(([file, source]) => ({ file, source })),
		manifest: p.plan.sides.A.manifest,
		snapshot: p.prediction.input,
		gaps: p.prediction.gaps,
	};
	const types = comparePackageTypes(p.plan.package, client, before, after, declarations, cache);
	return { types, files, companion };
}
