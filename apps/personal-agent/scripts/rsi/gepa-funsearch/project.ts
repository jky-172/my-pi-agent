// A single synchronous development prediction owns one compiler, released before package inspection.
import assert from "node:assert/strict";
import { frozenProgram as compile } from "../../../src/analysis/frozen-program.ts";

export { position } from "../../../src/analysis/frozen-program.ts";

type Sources = Parameters<typeof compile>[0];
let active: { files: Sources; frozen: ReturnType<typeof compile> } | undefined;

/** Used only by the development bundle's client index and CommonJS passes, never package resolution. */
export function frozenProgram(files: Sources) {
	if (!active) active = { files, frozen: compile(files) };
	else {
		const previous = active.files;
		assert(files.length === previous.length && files.every((file, i) => file === previous[i]), "scope_drift");
	}
	return active.frozen;
}

/** Scope the shared program to one synchronous project, including failed predictions. */
export function withProject<T>(scan: () => T) {
	assert(!active, "nested_project");
	try {
		return scan();
	} finally {
		active = undefined;
	}
}
