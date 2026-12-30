// A new, synthetic-only batch. Only the client and package projections go to the static worker.
import { hash } from "../../../src/evolution/validation.ts";
import type { Expected } from "../fixtures.ts";
import type { Input } from "../policy.ts";

export function material() {
	const inputs: Input[] = [];
	const labels: Record<string, Expected> = {};
	function sample(name: string, file: string, source: string, exportName?: string) {
		const snapshot = hash(source);
		const pkg: Input["before"] = [
			["package.json", JSON.stringify({ exports: { ".": { import: "./read.mjs", require: "./read.cjs" } } })],
			["read.cjs", "exports.decode = x => x;"],
			["read.mjs", "export const decode = x => x;"],
		];
		inputs.push({
			name,
			client: { snapshot, files: [{ file, source }], gaps: [] },
			before: pkg,
			after: pkg,
			bodies: ["decode"],
		});
		labels[snapshot] = {
			risk: false,
			calls: exportName ? [{ file, line: 2, column: 1, kind: "call", entry: name, exportName, members: [] }] : [],
		};
	}
	sample(
		"w8-forward",
		"forward.cjs",
		'const { decode: unpack } = require("w8-forward");\nunpack(envelope.payload);',
		"decode",
	);
	sample("w8-stream", "stream.mjs", 'import { decode } from "w8-stream";\ndecode(chunk.bytes);', "decode");
	sample(
		"w8-mask",
		"mask.cjs",
		'const { decode } = require("w8-mask");\nclass Adapter { apply(decode) { return decode(this.payload); } }',
	);
	sample("w8-pass", "pass.cjs", 'const reader = require("w8-pass");\nqueue.push(reader.decode);');
	return { inputs, labels };
}
