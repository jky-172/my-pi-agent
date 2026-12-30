// Amortize WSL startup and file preparation within one pilot. Never share a prediction process.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { hash } from "node:crypto";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Evaluate } from "./fitness.ts";
import { buildWorker, evaluateRule, parseReceipt } from "./isolate-rule.ts";
import { probe } from "./measure.ts";

/** Charge startup to the first rule and settle each new process before accepting another rule. */
export async function buildSeries(runtime: string) {
	const bytes = await buildWorker();
	const worker = hash("sha256", bytes);
	let session: ReturnType<typeof open> | undefined;
	let runtimeBytes = 0;
	let index = 0;
	const evaluate: Evaluate = async (rule, inputs, limitMs, accept) => {
		assert(inputs.length > 0 && limitMs > 0, "invalid_prediction");
		const start = performance.now();
		const expires = Date.now() + Math.ceil(limitMs);
		session ??= open(runtime, worker, expires);
		const { job, lines } = session;
		const timer = setTimeout(() => job.kill(), limitMs);
		let samples = 0;
		let peak = { hostKiB: 0, linuxKiB: 0, totalKiB: 0 };
		async function next() {
			for (;;) {
				const line = await lines.next();
				assert(!line.done, "missing_worker_receipt");
				const rss = /^rss (\d+)$/.exec(line.value);
				if (!rss) return line.value;
				const linuxKiB = Number(rss[1]);
				const hostKiB = Math.ceil(process.memoryUsage.rss() / 1024);
				assert(Number.isSafeInteger(linuxKiB) && linuxKiB > 0, "invalid_memory_sample");
				if (linuxKiB + hostKiB > peak.totalKiB) peak = { hostKiB, linuxKiB, totalKiB: linuxKiB + hostKiB };
				samples++;
			}
		}
		try {
			let prepared = start;
			if (index === 0) {
				job.stdin.write(`${bytes.length} multi\n`);
				job.stdin.write(bytes);
				const ready = /^ready (\d+) (\d+)$/.exec(await next());
				assert(ready && Number(ready[2]) === bytes.length, "worker_drift");
				runtimeBytes = Number(ready[1]);
				assert(Number.isSafeInteger(runtimeBytes) && runtimeBytes > 0, "invalid_runtime");
				prepared = performance.now();
			} else job.stdin.write(`${expires}\n`);
			const { count, usage, ready, sent } = await evaluateRule(rule, inputs, start + limitMs, accept, {
				write: (line) => job.stdin.write(line),
				end: () => job.stdin.write("\n"),
				async receive() {
					const line = await next();
					assert(line.startsWith("reply "), "missing_worker_receipt");
					return parseReceipt(line.slice(6));
				},
			});
			assert.equal(await next(), `done ${++index}`, "missing_settlement");
			assert(samples > 0, "missing_memory_samples");
			const finish = performance.now();
			const wallMs = finish - start;
			assert(wallMs <= limitMs, "budget_exceeded");
			const timing = {
				setupMs: prepared - start,
				probeMs: ready - prepared,
				rowsMs: sent - ready,
				settleMs: finish - sent,
			};
			return {
				count,
				isolation: probe,
				wallMs,
				...usage,
				samples,
				peak,
				runtimeBytes,
				workerBytes: bytes.length,
				timing,
			};
		} catch (error) {
			job.stdin.end();
			await session.closed;
			session = undefined;
			throw error;
		} finally {
			clearTimeout(timer);
		}
	};
	async function close() {
		if (!session) return;
		const { job, lines, closed } = session;
		const timer = setTimeout(() => job.kill(), 10_000);
		try {
			job.stdin.end();
			assert.equal(await closed, 0, "isolation_failed");
			assert((await lines.next()).done, "extra_receipt");
		} finally {
			clearTimeout(timer);
		}
	}
	return { worker, evaluate, close };
}

function open(runtime: string, worker: string, expires: number) {
	const wsl = process.platform === "win32";
	assert(wsl || process.platform === "linux", "linux_required");
	const args = ["-B", "scripts/rsi/gepa-funsearch/series.py", runtime, worker, String(expires)];
	const job = spawn(wsl ? "wsl.exe" : "python3", wsl ? ["--exec", "python3", ...args] : args, {
		cwd: join(import.meta.dirname, "../../.."),
		windowsHide: true,
		env: wsl ? { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH } : { PATH: "/usr/bin:/bin" },
	});
	// A worker traceback may contain source. Only protocol receipts reach the host.
	job.stderr.resume();
	const lines = createInterface({ input: job.stdout })[Symbol.asyncIterator]();
	const closed = new Promise<number | null>((resolve) => {
		job.once("error", () => resolve(null));
		job.once("close", resolve);
		job.stdin.on("error", () => job.kill());
	});
	return { job, lines, closed };
}
