// The Linux monitor samples Python and its descendants together. Pair each reading with live host RSS.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";

export const probe = {
	node: "v18.20.8",
	uid: 65534,
	network: "ENETUNREACH",
	write: "EROFS",
	child: "EPERM",
	credentials: "empty",
	hostFiles: "absent",
};

export function launch(mode: "stream" | "dev45" | "multi", runtime: string, limit: number) {
	const wsl = process.platform === "win32";
	assert(wsl || process.platform === "linux", "linux_required");
	assert(limit > 0, "budget_exceeded");
	const args = ["-B", "scripts/rsi/gepa-funsearch/meter.py", mode, runtime, String(Date.now() + Math.ceil(limit))];
	const job = spawn(wsl ? "wsl.exe" : "python3", wsl ? ["--exec", "python3", ...args] : args, {
		cwd: join(import.meta.dirname, "../../.."),
		windowsHide: true,
		timeout: Math.ceil(limit),
		env: wsl ? { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH } : { PATH: "/usr/bin:/bin" },
	});
	let samples = 0;
	let runtimeBytes = 0;
	let workerBytes = 0;
	let peak = { hostKiB: 0, linuxKiB: 0, totalKiB: 0 };
	const meter = createInterface({ input: job.stderr });
	meter.on("line", (line) => {
		// Report only the sandbox exit status. Its raw stderr may contain source.
		if (/^worker_exit -?\d+$/.test(line)) console.error(line);
		const disk = /^disk (\d+) (\d+)$/.exec(line);
		if (disk) {
			runtimeBytes = Number(disk[1]);
			workerBytes = Number(disk[2]);
			return;
		}
		const match = /^rss (\d+)$/.exec(line);
		if (!match) return;
		const linuxKiB = Number(match[1]);
		const hostKiB = Math.ceil(process.memoryUsage.rss() / 1024);
		const totalKiB = hostKiB + linuxKiB;
		if (totalKiB > peak.totalKiB) peak = { hostKiB, linuxKiB, totalKiB };
		samples++;
	});
	const closed = new Promise<number | null>((resolve) => {
		job.once("error", () => resolve(null));
		job.once("close", resolve);
		job.stdin.on("error", () => job.kill());
	});
	return {
		job,
		async finish() {
			assert.equal(await closed, 0, "isolation_failed");
			assert(samples > 0 && peak.linuxKiB > 0, "missing_memory_samples");
			return { samples, peak, runtimeBytes, workerBytes };
		},
	};
}
