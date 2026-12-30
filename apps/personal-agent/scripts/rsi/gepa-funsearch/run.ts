// Build once. Feed one public input to one isolated control only after the previous receipt is durable.
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import {
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { build, type Plugin } from "esbuild";
import { actions, type Observation } from "../policy.ts";
import { readInput } from "./inputs.ts";
import { launch, probe } from "./measure.ts";
import { humanPlan, type Plan, plan } from "./plan.ts";
import { lock, type Session, writer } from "./receipts.ts";
import { unpack } from "./rules.ts";

// The original scanners are pinned by other archives. Substitute only their compiler factory in this bundle.
const sharedProject: Plugin = {
	name: "shared-client-program",
	setup(builder) {
		const scanners = new Set(
			["analysis/call-index.ts", "evolution/static.ts"].map((path) =>
				join(import.meta.dirname, "../../../src", path),
			),
		);
		builder.onResolve({ filter: /\/frozen-program\.ts$/ }, ({ importer }) => {
			if (scanners.delete(importer)) return { path: join(import.meta.dirname, "project.ts") };
		});
		builder.onEnd(() => {
			assert(!scanners.size, "missing_client_scanner");
		});
	},
};

async function run(dataset: string, dir: string, runtime: string, mode: "archive" | "stress" | "human") {
	const started = performance.now();
	const bundle = await build({
		entryPoints: [join(import.meta.dirname, "target.ts")],
		bundle: true,
		write: false,
		minify: true,
		platform: "node",
		target: "node18",
		format: "cjs",
		logLevel: "error",
		plugins: mode === "human" ? [sharedProject] : [],
	});
	const worker = bundle.outputFiles[0].contents;
	const digest = hash("sha256", worker);
	const config =
		mode === "human" ? await humanPlan(dataset, digest) : await plan(dataset, mode === "stress" ? 2 : 1, digest);
	const { repeats } = config;
	const manifest = join(dir, "manifest.json");
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const unlock = lock(dir);
	try {
		if (existsSync(manifest)) assert.deepEqual(JSON.parse(readFileSync(manifest, "utf8")), config, "plan_drift");
		else {
			assert.deepEqual(readdirSync(dir), [".writer"], "not_empty");
			writeFileSync(manifest, JSON.stringify(config), { flag: "wx", flush: true });
		}
		const log = writer(dir, hash("sha256", readFileSync(manifest)));
		try {
			const count = config.cases.length * repeats;
			const input = openSync(config.path, "r");
			try {
				const buffer = Buffer.allocUnsafe(Math.max(...config.cases.map((c) => c.length)) + 1);
				for (let arm = log.state.sessions.length; arm < config.policies.length; arm++) {
					const start = log.state.lengths.length - arm * count;
					assert(start >= 0 && start < count, "invalid_progress");
					const elapsed = Date.now() - log.state.started;
					assert(elapsed >= 0 && elapsed < config.budget.wallMs, "budget_exceeded");
					const session = await predict(
						config,
						arm,
						start,
						runtime,
						worker,
						input,
						buffer,
						log,
						config.budget.wallMs - elapsed,
					);
					console.error(JSON.stringify(session));
				}
			} finally {
				closeSync(input);
			}
			const wallMs = Date.now() - log.state.started;
			assert(wallMs >= 0 && wallMs <= config.budget.wallMs, "budget_exceeded");
			const pin = log.seal(config.policies.length, count, config.budget.wallMs);
			const retainedBytes = ["manifest.json", "predictions.gz", "seal.json"].reduce(
				(n, f) => n + statSync(join(dir, f)).size,
				0,
			);
			return { dataset, repeats, pin, wallMs, totalMs: performance.now() - started, retainedBytes };
		} finally {
			log.close();
		}
	} finally {
		unlock();
	}
}

async function predict(
	config: Plan,
	arm: number,
	start: number,
	runtime: string,
	worker: Uint8Array,
	input: number,
	buffer: Buffer,
	log: ReturnType<typeof writer>,
	limit: number,
): Promise<Session> {
	const before = performance.now();
	const { job, finish } = launch("stream", runtime, limit);
	const lines = createInterface({ input: job.stdout })[Symbol.asyncIterator]();
	let acknowledgedCpuUs = 0;
	async function receive() {
		const line = await lines.next();
		assert(!line.done, `missing_worker_receipt arm=${arm} acknowledgedCpuUs=${acknowledgedCpuUs}`);
		assert(line.value.length <= 4 * 1024 * 1024, "oversized_receipt");
		const message: unknown = JSON.parse(line.value);
		assert(message && typeof message === "object", "invalid_worker_receipt");
		return message;
	}
	try {
		const profile = config.schema === 2 && config.dataset === "dev45" ? "human45" : config.dataset;
		job.stdin.write(`${worker.length} ${profile}\n`);
		job.stdin.write(worker);
		const control =
			config.schema === 2 ? { rule: config.policies[arm].primary.rule } : { policy: config.policies[arm] };
		job.stdin.write(`${JSON.stringify({ dataset: config.dataset, ...control })}\n`);
		const header = await receive();
		assert("isolation" in header, "missing_probe");
		const { isolation } = header;
		assert.deepEqual(isolation, probe, "isolation_failed");
		const count = config.cases.length * config.repeats - start;
		let last: Observation | undefined;
		for (let i = 0; i < count; i++) {
			const ref = config.cases[(start + i) % config.cases.length];
			const data = readInput(input, ref, buffer);
			// The frozen pretty printer escapes all in-string newlines.
			for (let pos = data.indexOf(10); pos !== -1; pos = data.indexOf(10, pos + 1)) data[pos] = 32;
			buffer[data.length] = 10;
			job.stdin.write(buffer.subarray(0, data.length + 1));
			const receipt = await receive();
			assert("index" in receipt && "row" in receipt, "invalid_worker_receipt");
			assert("cpuUs" in receipt && typeof receipt.cpuUs === "number" && receipt.cpuUs >= acknowledgedCpuUs);
			acknowledgedCpuUs = receipt.cpuUs;
			const { index, row } = receipt;
			assert.equal(index, i, "out_of_order");
			validateRow(row, ref.snapshot, config.schema);
			if (config.schema === 2) unpack(row, "primary");
			if (i === count - 1) last = row;
			else log.append(row);
		}
		job.stdin.end();
		const settled = await receive();
		assert("count" in settled && "cpuUs" in settled && "peakKiB" in settled, "missing_usage");
		assert.equal(settled.count, count, "count_drift");
		assert((await lines.next()).done, "extra_receipt");
		const measured = await finish();
		const wallMs = performance.now() - before;
		assert(wallMs <= limit, "budget_exceeded");
		const { cpuUs, peakKiB } = settled;
		assert(typeof cpuUs === "number" && typeof peakKiB === "number");
		assert(Number.isSafeInteger(cpuUs) && cpuUs > 0 && Number.isSafeInteger(peakKiB) && peakKiB > 0, "invalid_usage");
		assert(last && measured.workerBytes === worker.length && measured.runtimeBytes > 0, "missing_settlement");
		const session = { arm, start, count, isolation, wallMs, cpuUs, peakKiB, ...measured };
		log.append(last, session);
		return session;
	} finally {
		if (job.exitCode === null) job.kill();
	}
}

function validateRow(row: unknown, snapshot: string, schema: Plan["schema"]): asserts row is Observation {
	assert(row && typeof row === "object" && "risk" in row && "applicable" in row && "sites" in row, "wire_row");
	const fields = ["applicable", "risk", "sites"];
	if (schema === 2) fields.unshift("alternate");
	assert.deepEqual(Object.keys(row).sort(), fields, "unexpected_decision");
	assert(typeof row.risk === "boolean" && Array.isArray(row.applicable) && Array.isArray(row.sites), "wire_row");
	assert(row.applicable.every((a) => actions.includes(a)) && new Set(row.applicable).size === row.applicable.length);
	const ids = new Set<string>();
	for (const site of row.sites) {
		const raw: unknown = site;
		assert(raw && typeof raw === "object" && "snapshot" in raw && raw.snapshot === snapshot, "foreign_site");
		assert("id" in raw && typeof raw.id === "string" && !ids.has(raw.id), "duplicate_site");
		ids.add(raw.id);
		assert(
			"kind" in raw && (raw.kind === "import" || raw.kind === "member" || raw.kind === "call"),
			"non_static_site",
		);
	}
}

if (import.meta.main) {
	const [dataset, dir, runtime, mode = "archive", ...rest] = process.argv.slice(2);
	assert(
		dir && runtime && (mode === "archive" || mode === "stress" || mode === "human") && !rest.length,
		"run.ts dev45|multi DIR NODE_ARCHIVE [stress|human]",
	);
	console.log(JSON.stringify(await run(dataset, resolve(dir), runtime, mode)));
}
