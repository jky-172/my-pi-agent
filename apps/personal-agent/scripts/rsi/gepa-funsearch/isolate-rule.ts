// Build one trusted predictor, then give each proposed rule a fresh isolated process.
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { build } from "esbuild";
import { actions, type Input, type Observation } from "../policy.ts";
import { launch, probe } from "./measure.ts";
import type { Session } from "./receipts.ts";
import { type Rule, unpack } from "./rules.ts";

export type Usage = Omit<Session, "arm" | "start">;
type Accept = (row: Observation, index: number) => boolean;

/** Compile the same in-memory bundle for registration and execution. */
export async function buildWorker() {
	const bundle = await build({
		entryPoints: [join(import.meta.dirname, "target.ts")],
		bundle: true,
		write: false,
		minify: true,
		platform: "node",
		target: "node18",
		format: "cjs",
		logLevel: "error",
	});
	return bundle.outputFiles[0].contents;
}

/** A rejected example ends the stream but still requires a clean settlement. */
export async function buildPredictor(runtime: string) {
	const worker = await buildWorker();
	return {
		worker: hash("sha256", worker),
		async evaluate(rule: Rule, inputs: readonly Input[], limitMs: number, accept: Accept): Promise<Usage> {
			assert(inputs.length > 0, "missing_cases");
			const start = performance.now();
			const { job, finish } = launch("stream", runtime, limitMs);
			const lines = createInterface({ input: job.stdout })[Symbol.asyncIterator]();
			async function receive() {
				const line = await lines.next();
				assert(!line.done, "missing_worker_receipt");
				return parseReceipt(line.value);
			}
			try {
				job.stdin.write(`${worker.length} multi\n`);
				job.stdin.write(worker);
				const { count, usage } = await evaluateRule(rule, inputs, start + limitMs, accept, {
					write: (line) => job.stdin.write(line),
					end: () => job.stdin.end(),
					receive,
				});
				assert((await lines.next()).done, "extra_receipt");
				const measured = await finish();
				const wallMs = performance.now() - start;
				assert(wallMs <= limitMs, "budget_exceeded");
				assert(measured.workerBytes === worker.length && measured.runtimeBytes > 0, "missing_settlement");
				return { count, isolation: probe, wallMs, ...usage, ...measured };
			} finally {
				if (job.exitCode === null) job.kill();
			}
		},
	};
}

/** Both transports accept the same bounded worker receipts. */
export function parseReceipt(line: string) {
	assert(line.length <= 4 * 1024 * 1024, "oversized_receipt");
	const receipt: unknown = JSON.parse(line);
	assert(receipt && typeof receipt === "object", "invalid_worker_receipt");
	return receipt;
}

/** Run one rule through a fresh sandbox. Complete even an early rejection with a checked settlement. */
export async function evaluateRule(
	rule: Rule,
	inputs: readonly Input[],
	deadline: number,
	accept: Accept,
	{ write, end, receive }: { write: (line: string) => void; end: () => void; receive: () => Promise<object> },
) {
	write(`${JSON.stringify({ dataset: "multi", rule })}\n`);
	const header = await receive();
	assert("isolation" in header, "missing_probe");
	assert.deepEqual(header.isolation, probe, "isolation_failed");
	const ready = performance.now();
	let count = 0;
	let usage = { cpuUs: 0, peakKiB: 0 };
	for (const input of inputs) {
		assert(performance.now() < deadline, "budget_exceeded");
		const { name, client, before, after, bodies } = input;
		write(`${JSON.stringify({ name, client, before, after, bodies })}\n`);
		const receipt = await receive();
		assert("index" in receipt && "row" in receipt, "invalid_worker_receipt");
		assert.equal(receipt.index, count, "out_of_order");
		usage = readUsage(receipt, usage);
		validate(receipt.row, client);
		const row = unpack(receipt.row, "primary");
		if (!accept(row, count++)) break;
	}
	const sent = performance.now();
	end();
	const settled = await receive();
	assert("count" in settled && settled.count === count, "count_drift");
	usage = readUsage(settled, usage);
	return { count, usage, ready, sent };
}

function readUsage(receipt: object, previous: { cpuUs: number; peakKiB: number }) {
	assert("cpuUs" in receipt && "peakKiB" in receipt, "missing_usage");
	const { cpuUs, peakKiB } = receipt;
	assert(
		typeof cpuUs === "number" && Number.isSafeInteger(cpuUs) && cpuUs > 0 && cpuUs >= previous.cpuUs,
		"cpu_usage",
	);
	assert(
		typeof peakKiB === "number" && Number.isSafeInteger(peakKiB) && peakKiB > 0 && peakKiB >= previous.peakKiB,
		"peak_usage",
	);
	return { cpuUs, peakKiB };
}

function validate(row: unknown, client: Input["client"]): asserts row is Observation {
	assert(row && typeof row === "object" && "risk" in row && "applicable" in row && "sites" in row, "wire_row");
	assert.deepEqual(Object.keys(row).sort(), ["alternate", "applicable", "risk", "sites"], "unexpected_decision");
	assert(typeof row.risk === "boolean" && Array.isArray(row.applicable) && Array.isArray(row.sites), "wire_row");
	assert(row.applicable.every((a) => actions.includes(a)) && new Set(row.applicable).size === row.applicable.length);
	const ids = new Set<string>();
	for (const site of row.sites) {
		const raw: unknown = site;
		assert(raw && typeof raw === "object" && "snapshot" in raw && raw.snapshot === client.snapshot, "foreign_site");
		assert("id" in raw && typeof raw.id === "string" && !ids.has(raw.id), "duplicate_site");
		ids.add(raw.id);
		assert(
			"kind" in raw && (raw.kind === "import" || raw.kind === "member" || raw.kind === "call"),
			"non_static_site",
		);
		assert("file" in raw && client.files.some((item) => item.file === raw.file), "foreign_file");
		assert("line" in raw && typeof raw.line === "number" && Number.isSafeInteger(raw.line) && raw.line > 0);
		assert("column" in raw && typeof raw.column === "number" && Number.isSafeInteger(raw.column) && raw.column > 0);
		assert(
			"entry" in raw && typeof raw.entry === "string" && "exportName" in raw && typeof raw.exportName === "string",
		);
		assert(
			"members" in raw && Array.isArray(raw.members) && raw.members.every((s: unknown) => typeof s === "string"),
		);
	}
}
