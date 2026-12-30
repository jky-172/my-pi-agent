// The two offline arms share the same package-aware ranking and a mandatory sandbox probe.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { rank, scanClient } from "../../../src/analysis/call-index.ts";
import { compareApi, type Mode } from "../../../src/analysis/package-api.ts";
import { commonCalls } from "../../../src/evolution/static.ts";
import type { Input, Observation } from "../policy.ts";

async function probe() {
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

function observe({ name, client, before, after }: Input, action: "P0" | "commonJsCalls"): Observation {
	const scan = scanClient(name, client);
	const left = new Map(before),
		right = new Map(after);
	const deltas: ReturnType<typeof compareApi>[] = [];
	function add(entry: string, mode: Mode) {
		if (!deltas.some((d) => d.entry === entry && d.mode === mode))
			deltas.push(compareApi(name, entry, mode, left, right));
	}
	for (const site of scan.locations) if (site.mode !== "unknown") add(site.entry, site.mode);
	const gap = scan.gaps.includes("require");
	const calls = gap && action === "commonJsCalls" ? commonCalls(name, client).calls : [];
	for (const site of calls) add(site.entry, "require");
	return {
		sites: rank({ ...scan, locations: [...scan.locations, ...calls] }, deltas).ranked,
		applicable: gap ? ["commonJsCalls"] : [],
		risk: false,
	};
}

async function main() {
	const isolation = await probe();
	const { inputs, action }: { inputs: Input[]; action: "P0" | "commonJsCalls" } = JSON.parse(readFileSync(0, "utf8"));
	assert(action === "P0" || action === "commonJsCalls");
	const rows = inputs.map((input) => observe(input, action));
	const { userCPUTime, systemCPUTime, maxRSS } = process.resourceUsage();
	process.stdout.write(JSON.stringify({ isolation, rows, cpuUs: userCPUTime + systemCPUTime, peakKiB: maxRSS }));
}
void main();
