// Minimal foreground service. Ctrl+C, Ctrl+Break or a line containing "stop" requests a clean shutdown.
import { createInterface } from "node:readline";
import { InstanceBusyError } from "../src/runtime/instance-guard.ts";
import { runService } from "../src/runtime/startup.ts";

const directory = process.argv[2];
if (!directory) throw new Error("请提供本地数据目录");
// In a Windows terminal let readline handle Ctrl+C before the console tears down the process group.
const input = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
const shutdown = new AbortController();
const stop = () => shutdown.abort();
const signals: NodeJS.Signals[] = process.platform === "win32" ? ["SIGINT", "SIGBREAK"] : ["SIGINT", "SIGTERM"];
for (const signal of signals) process.on(signal, stop);
input.on("SIGINT", stop);
input.on("line", (line) => {
	if (line.trim() === "stop") stop();
});

try {
	await runService(
		directory,
		async ({ harness }) => {
			console.log(`Personal Agent ready (PID ${process.pid}). 输入 stop 或按 Ctrl+C 关闭。`);
			// A pending promise alone cannot keep a foreground process alive after stdin closes.
			const keepAlive = setInterval(() => {}, 2 ** 30);
			try {
				const stopped = new Promise<void>((resolve) =>
					shutdown.signal.addEventListener("abort", () => resolve(), { once: true }),
				);
				const end = await Promise.race([stopped, harness.closed]);
				if (end?.kind === "failed") throw end.error;
			} finally {
				clearInterval(keepAlive);
				input.close();
			}
		},
		{ signal: shutdown.signal, observe: (event) => console.log(event) },
	);
} catch (error) {
	if (error !== shutdown.signal.reason || !shutdown.signal.aborted) {
		console.error(error instanceof InstanceBusyError ? error.message : error);
		process.exitCode = error instanceof InstanceBusyError ? 2 : 1;
	}
} finally {
	input.close();
	for (const signal of signals) process.off(signal, stop);
}

// The Windows console can keep a pending line read alive after readline.close().
if (process.platform === "win32" && process.stdin.isTTY) process.exit();
