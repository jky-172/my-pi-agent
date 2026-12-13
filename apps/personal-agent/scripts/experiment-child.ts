// One owned IPC child. Wait for the close event so all diagnostic output is available.
import { fork } from "node:child_process";
import { join } from "node:path";

export function spawnExperiment(script: string, args: string[], onTimeout: () => void) {
	const child = fork(join(import.meta.dirname, script), args, { execArgv: ["--conditions=source"], silent: true });
	let stderr = "";
	child.stderr?.on("data", (data) => {
		stderr += data;
	});
	child.stdout?.resume();
	child.on("error", (error) => {
		stderr += error.message;
	});
	const running = () => child.pid !== undefined && child.exitCode === null && child.signalCode === null;
	const watchdog = setTimeout(() => {
		if (running()) {
			onTimeout();
			child.kill("SIGKILL");
		}
	}, 30_000);
	const closed = new Promise<void>((resolve) => {
		child.once("close", () => {
			clearTimeout(watchdog);
			resolve();
		});
	});
	return {
		child,
		closed,
		stderr: () => stderr,
		async cleanup() {
			if (running()) child.kill("SIGKILL");
			await closed;
		},
	};
}
