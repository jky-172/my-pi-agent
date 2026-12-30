// Synthetic search exercises. Only the input projection of each sample goes to the predictor.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { Expected } from "../fixtures.ts";
import { type Cell, judge } from "../judge.ts";
import type { Input, Observation } from "../policy.ts";

export type Sample = { input: Input; expected: Expected; category: "positive" | "ordinary" | "boundary" };

type Answer =
	| { category: "ordinary"; risk: boolean }
	| { category: "boundary" }
	| { category: "positive"; line: number; columns: number[]; exportName: string; members: string[] };

/** Both splits put controls first. Selection uses different packages, sources and call sites. */
export function samples(split: "practice" | "selection"): Sample[] {
	const rows: Sample[] = [];
	function add(file: string, snippet: string, answer: Answer) {
		const name = `example-${split}-${rows.length}`;
		const source = snippet.replaceAll('"pkg"', JSON.stringify(name));
		const snapshot = createHash("sha256").update(source).digest("hex");
		const risk = answer.category === "ordinary" && answer.risk;
		const input: Input = {
			name,
			client: { snapshot, files: [{ file, source }], gaps: [] },
			before: library,
			after: risk ? migrated : library,
			bodies: [],
		};
		const calls: Expected["calls"] = [];
		if (answer.category === "positive") {
			const { line, columns, exportName, members } = answer;
			for (const column of columns)
				calls.push({ file, line, column, kind: "call", entry: name, exportName, members });
		}
		rows.push({ input, category: answer.category, expected: { calls, risk } });
	}
	const boundary = { category: "boundary" } as const;
	if (split === "practice") {
		add("boot.cjs", 'require("pkg");', { category: "ordinary", risk: true });
		add("mask.js", 'var api = require("pkg");\nfunction run(api) { api.run(); }', boundary);
		add("write.js", 'var api = require("pkg");\napi = { run() {} };\napi.run();', boundary);
		add("queue.cjs", 'const jobs = [];\njobs.push(require("pkg").run);', boundary);
		add("panel.tsx", 'var Api = require("pkg");\nnew Api.Client();\nconst panel = <Api.View />;', boundary);
		// The second load sees the same cached object. Its method is now a local stand-in.
		// The extractor cannot trace writes through a helper's parameter back to the argument.
		add(
			"standin.cjs",
			'function patch(obj) { obj.run = () => 0; }\npatch(require("pkg"));\nrequire("pkg").run();',
			boundary,
		);
		add("existing.cjs", 'const { run } = require("pkg");\nrun();', {
			category: "positive",
			line: 2,
			columns: [1],
			exportName: "run",
			members: [],
		});
		add("batch.js", 'var api = require("pkg");\napi.run(); api.run();', {
			category: "positive",
			line: 2,
			columns: [1, 12],
			exportName: "*",
			members: ["run"],
		});
		add("alias.ts", 'const api = require("pkg");\nconst { run: start } = api;\nstart();', {
			category: "positive",
			line: 3,
			columns: [1],
			exportName: "run",
			members: [],
		});
		add("reader.mjs", 'import { data } from "pkg";\ndata.first;\ndata.second;\nimport { run } from "pkg";\nrun();', {
			category: "positive",
			line: 5,
			columns: [1],
			exportName: "run",
			members: [],
		});
	} else {
		add("config.cjs", 'const settings = require("pkg").data;\nsettings.first;', { category: "ordinary", risk: true });
		add("local.ts", 'function setup(require) { require("pkg").run(); }\nrequire("pkg");', boundary);
		add("reset.cjs", 'var { run } = require("pkg");\nrun = () => 0;\nrun();', boundary);
		add("render.tsx", 'const { View } = require("pkg");\nconst element = <View />;', boundary);
		add("client.cjs", 'var { Client } = require("pkg");\nnew Client();', boundary);
		add("handler.js", 'const api = require("pkg");\nconst register = fn => ({ fn });\nregister(api.run);', boundary);
		add("existing.js", 'const api = require("pkg");\nconst value = api.run();', {
			category: "positive",
			line: 2,
			columns: [15],
			exportName: "*",
			members: ["run"],
		});
		add("start.cjs", 'var { run: execute } = require("pkg");\nexecute();', {
			category: "positive",
			line: 2,
			columns: [1],
			exportName: "run",
			members: [],
		});
		add("worker.cjs", 'const processJob = require("pkg").run;\nprocessJob();', {
			category: "positive",
			line: 2,
			columns: [1],
			exportName: "*",
			members: ["run"],
		});
		add(
			"main.mjs",
			'import { Client } from "pkg";\nimport { View } from "pkg";\nimport { run as play } from "pkg";\nplay();',
			{
				category: "positive",
				line: 4,
				columns: [1],
				exportName: "run",
				members: [],
			},
		);
	}
	return rows;
}

const esm = "export const run = () => 1, data = { first: 1, second: 2 }, View = () => null, Client = class {};";
const library: Input["before"] = [
	["package.json", '{"exports":{"import":"./lib.mjs","require":"./lib.cjs"}}'],
	["lib.cjs", "module.exports = { run: () => 1, data: { first: 1, second: 2 }, View: () => null, Client: class {} };"],
	["lib.mjs", esm],
];
const migrated: Input["after"] = [
	["package.json", '{"exports":"./lib.mjs"}'],
	["lib.mjs", esm],
];

/** Use the shared strict scorer's row. Its aggregate verdict requires a whole group, not one case. */
export function scoreSample({ input, expected }: Sample, base: Observation, next: Observation) {
	const labels = { [input.client.snapshot]: expected };
	function cell(row: Observation): Cell {
		return { kind: "complete", rows: [row], wallMs: 0, cpuUs: 0, peakKiB: 0 };
	}
	const verdict = judge("callTop3", [input], labels, cell(base), cell(next));
	assert(verdict.outcome !== "incomplete");
	return verdict.rows[0];
}
