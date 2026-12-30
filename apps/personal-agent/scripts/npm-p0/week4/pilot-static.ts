// Offline pilot only. Neither input type carries review metadata, diagnostics or execution receipts.
import { type Client, rank, scanClient } from "../../../src/analysis/call-index.ts";
import { type ImportIndex, indexFile } from "../../../src/analysis/import-index.ts";
import { compareApi, type Mode } from "../../../src/analysis/package-api.ts";
import { commonCalls } from "../../../src/evolution/static.ts";

export { commonCalls, reorder } from "../../../src/evolution/static.ts";

type Source = {
	name: string;
	client: Client;
	before: [string, string][];
	after: [string, string][];
};

export function predict({ name, client, before, after }: Source) {
	const old: ImportIndex = { imports: [], gaps: [], filesScanned: 0, filesSkipped: 0, collectedAt: "" };
	for (const { file, source } of client.files)
		if (/\.[cm]?tsx?$/.test(file)) indexFile(file, source, client.snapshot, old);
	const start = performance.now();
	const left = new Map(before),
		right = new Map(after);
	const scan = scanClient(name, client);
	const deltas: ReturnType<typeof compareApi>[] = [];
	function add(entry: string, mode: Mode) {
		if (!deltas.some((d) => d.entry === entry && d.mode === mode))
			deltas.push(compareApi(name, entry, mode, left, right));
	}
	for (const l of scan.locations) if (l.mode !== "unknown") add(l.entry, l.mode);
	if (!deltas.length) add(name, "require");
	const B = rank(scan, deltas).ranked;
	const bTime = performance.now();
	const { calls, loads } = commonCalls(name, client);
	for (const l of scan.locations) if (l.group === "production" && l.mode === "require") loads.add(l.entry);
	for (const entry of loads) add(entry, "require");
	const transitions = deltas
		.filter(
			(d) =>
				loads.has(d.entry) && d.mode === "require" && d.before.format === "commonjs" && d.after.format === "esm",
		)
		.map((d) => d.entry);
	const X = rank({ ...scan, locations: [...scan.locations, ...calls] }, deltas).ranked;
	return {
		B,
		X,
		transitions,
		named: old.imports.some((i) => i.packageName === name),
		scanned: scan.scanned,
		gaps: scan.gaps,
		deltas: deltas.map((d) => ({
			entry: d.entry,
			mode: d.mode,
			before: d.before.format,
			after: d.after.format,
			changes: d.changes,
		})),
		ms: { B: bTime - start, X: performance.now() - bTime },
	};
}
