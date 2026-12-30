// Reference public cases in the two sealed development archives without projecting another copy.
import assert from "node:assert/strict";
import { createHash, hash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, readSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";

export type InputRef = { snapshot: string; name: string; offset: number; length: number; sha256: string };

const sources = {
	dev45: {
		pin: "a26fe404a5b162b2c6fc0f07e3dc8b66b894bebb0ec3b394590ea14877308a4c",
		folder: "public",
		file: "plan.json",
		count: 45,
	},
	multi: {
		pin: "140df817da7f5f1e0dcce9defc1e688e9153f5ac38a36cefbf8ef6b51e8737e2",
		folder: "registration",
		file: "inputs.json",
		count: 16,
	},
};

/** Verify the public files against the original seal. Only the scorer opens the labels. */
export async function indexInputs(dataset: keyof typeof sources, archive: string) {
	const { pin, folder, file, count } = sources[dataset];
	const dir = join(archive, folder);
	const seal = join(dir, "seal.json");
	assert(lstatSync(seal).isFile(), "not_regular");
	const raw = readFileSync(seal);
	assert.equal(hash("sha256", raw), pin, "seal_drift");
	const { files }: { files: Record<string, string> } = JSON.parse(raw.toString("utf8"));
	const inventory = readdirSync(dir).filter((name) => name.endsWith(".json") && name !== "seal.json");
	assert.deepEqual(inventory.sort(), Object.keys(files).sort(), "missing_or_unregistered_archive_file");
	for (const [name, expected] of Object.entries(files)) {
		if (name === "labels.json" || name === file) continue;
		// The old multi plan includes review notes. Verify its bytes without decoding them.
		await verifyFile(join(dir, name), expected);
	}
	const path = join(dir, file);
	const cases = await scanInputs(path, dataset, files[file]);
	assert.equal(cases.length, count, "input_count");
	assert.equal(new Set(cases.map((ref) => ref.snapshot)).size, count, "duplicate_case");
	return { pin, path, cases };
}

/** Use the exact indentation committed by the archive pin, never character offsets in decoded source. */
export async function scanInputs(path: string, dataset: keyof typeof sources, expected: string) {
	const indent = dataset === "dev45" ? "    " : "  ";
	const cases: InputRef[] = [];
	let current: { offset: number; name: string; snapshot: string; digest: ReturnType<typeof createHash> } | undefined;
	await verifyFile(path, expected, (block, position) => {
		let from = 0;
		let next = block.indexOf(10);
		while (next >= 0) {
			const i = next;
			next = block.indexOf(10, i + 1);
			const end = next < 0 ? block.length : next;
			if (end - i > 256) continue;
			const line = block.toString("utf8", i + 1, end);
			if (line === `${indent}{`) {
				assert(!current, "nested_case");
				from = i + 1 + indent.length;
				current = { offset: position + from, name: "", snapshot: "", digest: createHash("sha256") };
			} else if (current && (line === `${indent}}` || line === `${indent}},`)) {
				const { offset, name, snapshot, digest } = current;
				assert(name && /^[a-f0-9]{64}$/.test(snapshot), "input_identity");
				const stop = i + 2 + indent.length;
				const sha256 = digest.update(block.subarray(from, stop)).digest("hex");
				cases.push({ name, snapshot, offset, length: position + stop - offset, sha256 });
				current = undefined;
			} else if (current && line.startsWith(`${indent}  "name": `)) {
				current.name = JSON.parse(line.slice(line.indexOf(":") + 1, -1));
			} else if (current && line.startsWith(`${indent}    "snapshot": `)) {
				current.snapshot = JSON.parse(line.slice(line.indexOf(":") + 1, -1));
			}
		}
		current?.digest.update(block.subarray(from));
	});
	assert(!current, "incomplete_input");
	return cases;
}

async function verifyFile(path: string, expected: string, visit?: (block: Buffer, position: number) => void) {
	assert(lstatSync(path).isFile(), "not_regular");
	const file = await open(path);
	const digest = createHash("sha256");
	const buffer = Buffer.allocUnsafe(256 * 1024);
	let carry = 0;
	let position = 0;
	try {
		for (;;) {
			const { bytesRead } = await file.read(buffer, carry, buffer.length - carry);
			if (!bytesRead) break;
			const data = buffer.subarray(0, carry + bytesRead);
			digest.update(data.subarray(carry));
			if (!visit) continue;
			// Retain a partial metadata line, including its leading LF. Source lines may span many blocks.
			const last = data.lastIndexOf(10);
			const stop = last >= 0 && data.length - last <= 256 ? last : data.length;
			visit(data.subarray(0, stop), position);
			position += stop;
			carry = data.copy(buffer, 0, stop);
		}
		assert.equal(digest.digest("hex"), expected, "archive_drift");
	} finally {
		await file.close();
	}
}

/** Return a verified view into caller-owned scratch space, valid until its next use. */
export function readInput(fd: number, ref: InputRef, buffer: Buffer) {
	assert(buffer.length >= ref.length, "input_buffer");
	let n = 0;
	while (n < ref.length) {
		const read = readSync(fd, buffer, n, ref.length - n, ref.offset + n);
		assert(read > 0, "truncated_input");
		n += read;
	}
	const input = buffer.subarray(0, n);
	assert.equal(hash("sha256", input), ref.sha256, "input_drift");
	return input;
}
