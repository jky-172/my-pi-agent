// Synthetic GEPA development projects. Only practice observations may guide proposals.
import { hash } from "node:crypto";
import type { Input } from "../policy.ts";
import type { Sample } from "./practice.ts";

type Split = "practice" | "selection" | "evaluation";
type Fixture =
	| [file: string, source: string, category: "ordinary" | "boundary"]
	| [file: string, source: string, category: "positive", exportName: string, ...members: string[]];

/** Materialize just one split. The source markers are host labels and never enter public inputs. */
export function development(batch: 1 | 2, split: Split): Sample[] {
	return projects[batch][split].map((fixture) => {
		const [file, template, category] = fixture;
		const name = `@synthetic/${file.slice(0, file.lastIndexOf("."))}`;
		const entry = template.includes('"pkg/io"') ? `${name}/io` : name;
		const calls: Sample["expected"]["calls"] = [];
		const lines = template.replaceAll('"pkg', `"${name}`).split("\n");
		if (fixture[2] === "positive") {
			const [, , , exportName, ...members] = fixture;
			for (const [i, line] of lines.entries()) {
				const [start, ...targets] = line.split("/*call*/");
				lines[i] = start;
				for (const target of targets) {
					const column = lines[i].length + 1;
					calls.push({ file, line: i + 1, column, kind: "call", entry, exportName, members });
					lines[i] += target;
				}
			}
		}
		const source = lines.join("\n");
		const snapshot = hash("sha256", source);
		const risk = category === "ordinary";
		const input: Input = {
			name,
			client: { snapshot, files: [{ file, source }], gaps: [] },
			before: dual,
			after: risk ? esmOnly : dual,
			bodies: [],
		};
		return { input, category, expected: { calls, risk } };
	});
}

const route = { import: "./index.mjs", require: "./index.cjs" };
const esm =
	"export const read = x => x, write = x => x, codec = { read, write }, defaults = { size: 8, width: 2 }, Reader = class {};";
const dual: Input["before"] = [
	["package.json", JSON.stringify({ exports: { ".": route, "./io": route } })],
	["index.mjs", esm],
	[
		"index.cjs",
		"const read = x => x, write = x => x; module.exports = { read, write, codec: { read, write }, defaults: { size: 8, width: 2 }, Reader: class {} };",
	],
];
const esmOnly: Input["after"] = [
	["package.json", '{"exports":{".":"./index.mjs","./io":"./index.mjs"}}'],
	["index.mjs", esm],
];

// The first batch includes legitimate direct calls and replacements through function arguments.
// The second has no such replacement, so the full human combination is eligible.
const projects: Record<1 | 2, Record<Split, Fixture[]>> = {
	1: {
		practice: [
			["layout.cjs", 'const { defaults } = require("pkg");\nmodule.exports = defaults.width;', "ordinary"],
			[
				"router.js",
				'var io = require("pkg");\nconst defaultRead = io.read;\nconst use = io => io.read(1);\nuse({ read: () => 0 });',
				"boundary",
			],
			[
				"storage.cjs",
				'function install(lib) { lib.read = () => null; }\nconst cache = require("pkg");\ninstall(cache);\nrequire("pkg").read(3);',
				"boundary",
			],
			["binary.cjs", 'const io = require("pkg");\n[2, 7].map(x => /*call*/io.write(x));', "positive", "*", "write"],
			[
				"upload.js",
				'var { write: send } = require("pkg/io");\n/*call*/send(1); /*call*/send(2);',
				"positive",
				"write",
			],
			[
				"importer.ts",
				'const parse = require("pkg").codec.read;\nconst result = /*call*/parse(4);',
				"positive",
				"*",
				"codec",
				"read",
			],
			["preview.cjs", 'const view = /*call*/require("pkg").read(6);', "positive", "*", "read"],
			[
				"outline.mjs",
				'import { defaults, read } from "pkg";\nconst w = defaults.width;\nconst s = defaults.size;\nexport const output = /*call*/read(w+s);',
				"positive",
				"read",
			],
		],
		selection: [
			["options.cjs", 'module.exports = require("pkg/io").defaults;', "ordinary"],
			["stream.ts", 'var { Reader } = require("pkg");\nconst input = new Reader();', "boundary"],
			[
				"console.cjs",
				'const silence = io => Object.defineProperty(io, "write", { value: () => false });\nsilence(require("pkg/io"));\nrequire("pkg/io").write(7);',
				"boundary",
			],
			[
				"entries.mjs",
				'import { write as save } from "pkg";\nfor (const n of [5,8]) /*call*/save(n);',
				"positive",
				"write",
			],
			[
				"queue.cjs",
				'var handler = require("pkg");\nconst read = () => /*call*/handler.codec.read(1);\nread();',
				"positive",
				"*",
				"codec",
				"read",
			],
			[
				"printer.cjs",
				'const printer = require("pkg/io");\nconst { write: print } = printer;\n/*call*/print("text");',
				"positive",
				"write",
			],
			["exporter.js", 'if (true) { /*call*/require("pkg")["write"](5); }', "positive", "*", "write"],
			[
				"filters.mjs",
				'import * as lib from "pkg";\nexport const get = lib.read;\nconst fallback = lib.defaults;\nexport const value = /*call*/lib.write(fallback.width);',
				"positive",
				"*",
				"write",
			],
		],
		evaluation: [
			["toolbar.js", 'const toolbar = { defaults: require("pkg").defaults };', "ordinary"],
			["archive.cjs", 'const sinks = new Set();\nsinks.add(require("pkg/io").write);', "boundary"],
			[
				"backup.js",
				'function configure(codec) { Object.assign(codec, { read: () => 1 }); }\nconfigure(require("pkg").codec);\nconst value = require("pkg").codec.read(2);',
				"boundary",
			],
			[
				"report.cjs",
				'const { codec } = require("pkg/io");\nmodule.exports = /*call*/codec.write(9);',
				"positive",
				"codec",
				"write",
			],
			[
				"tape.js",
				'var { read } = require("pkg");\nconst pair = [/*call*/read(2), /*call*/read(3)];',
				"positive",
				"read",
			],
			[
				"editor.ts",
				'const lib = require("pkg");\nconst emit = lib.write;\n[1, 4].forEach(v => /*call*/emit(v));',
				"positive",
				"*",
				"write",
			],
			[
				"restore.cjs",
				'function restore(value) {\n  return /*call*/require("pkg/io").codec.read(value);\n}',
				"positive",
				"*",
				"codec",
				"read",
			],
			[
				"template.mjs",
				'import { defaults as d } from "pkg/io";\nimport { write } from "pkg/io";\nconst width = d.width;\nconst show = () => /*call*/write(width);',
				"positive",
				"write",
			],
		],
	},
	2: {
		practice: [
			["grid.cjs", 'const step = require("pkg").defaults.size;', "ordinary"],
			["decoder.js", 'var stream = require("pkg/io");\nstream = { read: () => null };\nstream.read();', "boundary"],
			[
				"files.cjs",
				'const io = require("pkg");\nconst { write: save } = io;\nmodule.exports = { save };',
				"boundary",
			],
			[
				"session.cjs",
				'const { read: decode } = require("pkg");\nif (/*call*/decode(1)) console.log("ok");',
				"positive",
				"read",
			],
			[
				"images.js",
				'var images = require("pkg/io");\n[1, 2].map(i => /*call*/images["read"](i));',
				"positive",
				"*",
				"read",
			],
			[
				"table.ts",
				'const { codec } = require("pkg");\nconst dump = codec.write;\nconst data = /*call*/dump(12);',
				"positive",
				"codec",
				"write",
			],
			["batch.cjs", 'for (const row of [3, 4]) /*call*/require("pkg/io").write(row);', "positive", "*", "write"],
			[
				"render.mjs",
				'import { codec, defaults } from "pkg";\nconst a = defaults.width;\nconst b = defaults.size;\n/*call*/codec.read(a+b);',
				"positive",
				"codec",
				"read",
			],
		],
		selection: [
			["columns.js", 'const { width } = require("pkg/io").defaults;\nconst columns = [width];', "ordinary"],
			["window.tsx", 'const UI = require("pkg");\nconst view = <UI.Reader />;', "boundary"],
			["buffers.cjs", 'var { write } = require("pkg");\n({ write } = { write: () => 0 });\nwrite(2);', "boundary"],
			[
				"output.mjs",
				'import * as io from "pkg/io";\nexport const flush = v => /*call*/io.write(v);',
				"positive",
				"*",
				"write",
			],
			[
				"metrics.js",
				'var { codec: tools } = require("pkg");\n/*call*/tools.read(2); /*call*/tools.read(4);',
				"positive",
				"codec",
				"read",
			],
			[
				"compress.cjs",
				'const { write } = require("pkg/io").codec;\nfunction compress(x) { return /*call*/write(x); }',
				"positive",
				"*",
				"codec",
				"write",
			],
			["rows.cjs", 'const rows = [/*call*/require("pkg").codec.read("a")];', "positive", "*", "codec", "read"],
			[
				"dimensions.mjs",
				'import { defaults } from "pkg";\nexport const h = defaults.size;\nimport { read as readSize } from "pkg";\nconst size = /*call*/readSize(h);',
				"positive",
				"read",
			],
		],
		evaluation: [
			["types.cjs", 'const types = [require("pkg").Reader];', "ordinary"],
			[
				"history.js",
				'const undo = { read: () => 0 };\nconst read = require("pkg").read;\n[undo].forEach(({ read }) => read());',
				"boundary",
			],
			[
				"memory.ts",
				'function init(require) { return require("pkg/io").read(1); }\nconst bytes = require("pkg/io").defaults.size;',
				"boundary",
			],
			[
				"clipboard.ts",
				'const { write } = require("pkg/io");\nconst copy = value => { /*call*/write(value); };',
				"positive",
				"write",
			],
			[
				"cache.js",
				'var io = require("pkg");\nfunction cache(x) { return /*call*/io.write(x); }',
				"positive",
				"*",
				"write",
			],
			[
				"convert.cjs",
				'const lib = require("pkg/io");\nconst reader = lib.codec;\nmodule.exports = x => /*call*/reader.read(x);',
				"positive",
				"*",
				"codec",
				"read",
			],
			["chunks.cjs", 'const next = x => /*call*/require("pkg")["read"](x);', "positive", "*", "read"],
			[
				"matrix.mjs",
				'import * as matrix from "pkg/io";\nconst scale = matrix.defaults;\nconst lib = matrix.codec;\nexport default /*call*/matrix.write(scale.size);',
				"positive",
				"*",
				"write",
			],
		],
	},
};
