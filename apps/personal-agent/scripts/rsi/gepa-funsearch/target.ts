// One isolated control per process. The host waits for each receipt before sending more source.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { createInterface } from "node:readline";
import { predict, readControl } from "./predictor.ts";

async function main() {
	const isolation = await probe();
	const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
	let control: ReturnType<typeof readControl> | undefined;
	let count = 0;
	for await (const line of lines) {
		if (!control) {
			control = readControl(line);
			await send({ isolation });
			continue;
		}
		const row = predict(line, control);
		global.gc?.();
		await send({ index: count++, row, ...usage() });
	}
	assert(control, "missing_control");
	await send({ count, ...usage() });
}

async function send(receipt: unknown) {
	if (!process.stdout.write(`${JSON.stringify(receipt)}\n`)) await once(process.stdout, "drain");
}

function usage() {
	const { userCPUTime, systemCPUTime, maxRSS } = process.resourceUsage();
	return { cpuUs: userCPUTime + systemCPUTime, peakKiB: maxRSS };
}

// Match validation/target.ts, which is itself part of the sealed dev45 implementation.
async function probe() {
	assert.equal(process.version, "v18.20.8");
	assert.equal(process.getuid?.(), 65534);
	assert.deepEqual({ ...process.env }, { PWD: "/" });
	for (const path of ["/mnt", "/root", "/home", "/proc", "/etc", "/private", "/labels.json"])
		assert(!existsSync(path));
	assert.throws(() => writeFileSync("/probe", ""), { code: "EROFS" });
	assert.match(spawnSync("/node", ["--version"]).error?.message ?? "", /EPERM/);
	const network = await new Promise<string>((resolve, reject) => {
		const socket = connect(443, "192.0.2.1");
		socket.once("connect", () => {
			socket.destroy();
			reject(new Error("network_open"));
		});
		socket.once("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? ""));
		socket.setTimeout(2000, () => socket.destroy(new Error("timeout")));
	});
	assert.equal(network, "ENETUNREACH");
	return {
		node: process.version,
		uid: process.getuid?.(),
		network,
		write: "EROFS",
		child: "EPERM",
		credentials: "empty",
		hostFiles: "absent",
	} as const;
}

void main();
