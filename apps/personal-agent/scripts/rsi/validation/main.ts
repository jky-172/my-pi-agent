// No validation authority, reservations of official data, model access or publication commands.
import assert from "node:assert/strict";
import { prepare, synthetic } from "./private.ts";
import { replay, report } from "./report.ts";
import { predict } from "./run.ts";
import { screen } from "./screen.ts";

async function main([command, a, b, c, d, e, f]: string[]) {
	switch (command) {
		case "screen":
			return screen(a, b, c, d, e);
		case "prepare":
			return prepare(a, b, c, Number(d), Number(e), f);
		case "synthetic":
			return synthetic(a);
		case "predict":
			return predict(a, b, c);
		case "report":
			return report(a, b, c);
		case "replay":
			return replay(a, b, c, d);
		default:
			throw new Error("unknown_command");
	}
}
if (import.meta.main)
	try {
		console.log(JSON.stringify(await main(process.argv.slice(2))));
	} catch (error) {
		// Never print a failed deep comparison, source, private path or review to a public terminal.
		const reason =
			error instanceof assert.AssertionError && /^[a-z_]+$/.test(error.message)
				? error.message
				: "invalid_or_unavailable_material";
		console.error("not_run", reason);
		process.exitCode = 1;
	}
