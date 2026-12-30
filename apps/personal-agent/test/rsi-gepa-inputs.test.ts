// Exercise the frozen byte ranges without depending on private labels or local datasets.
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { indexInputs, readInput, scanInputs } from "../scripts/rsi/gepa-funsearch/inputs.ts";

for (const dataset of ["dev45", "multi"] as const) {
	test(`${dataset} references preserve multi-byte source, escaped delimiters and split metadata`, async (t) => {
		const dir = mkdtempSync(join(tmpdir(), "rsi-inputs-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		const path = join(dir, "inputs.json");
		const inputs = ["first", "second"].map((name) => {
			const client = { snapshot: hash("sha256", name), files: [{ source: '源\n    },\n    {\n"name": "wrong"' }] };
			const fields = dataset === "dev45" ? { name, client } : { client, name };
			return { ...fields, before: [], after: [], bodies: [""] };
		});
		const encode = () => `${JSON.stringify(dataset === "dev45" ? { inputs, plan: {} } : inputs, null, 2)}\n`;
		const nameAt = Buffer.byteLength(encode().split('"name": "second"')[0]);
		inputs[0].bodies = ["a".repeat(3 * 256 * 1024 - nameAt - 4)];
		const raw = encode();
		writeFileSync(path, raw);
		const refs = await scanInputs(path, dataset, hash("sha256", raw));
		assert.equal(refs.length, 2);
		const buf = Buffer.allocUnsafe(Math.max(...refs.map((ref) => ref.length)));
		const fd = openSync(path, "r");
		try {
			for (const [i, ref] of refs.entries()) {
				assert.equal(ref.name, inputs[i].name);
				assert.equal(ref.snapshot, inputs[i].client.snapshot);
				const bytes = readInput(fd, ref, buf);
				assert.equal(bytes[0], 123);
				assert.equal(bytes.at(-1), 125);
				assert.deepEqual(JSON.parse(bytes.toString("utf8")), inputs[i]);
			}
			assert.throws(() => readInput(fd, { ...refs[0], offset: refs[0].offset + 1 }, buf), /input_drift/);
			assert.throws(() => readInput(fd, { ...refs[0], offset: Buffer.byteLength(raw) }, buf), /truncated_input/);
		} finally {
			closeSync(fd);
		}
		await assert.rejects(scanInputs(path, dataset, hash("sha256", "other")), /archive_drift/);
	});

	const archive = join(import.meta.dirname, "../.artifacts", dataset === "dev45" ? "rsi-dev45/run" : "rsi-multi");
	test(`${dataset} published registration has readable cases`, { skip: !existsSync(archive) }, async () => {
		const { path, cases } = await indexInputs(dataset, archive);
		assert.equal(cases.length, dataset === "dev45" ? 45 : 16);
		const fd = openSync(path, "r");
		try {
			const buf = Buffer.allocUnsafe(Math.max(...cases.map((ref) => ref.length)));
			for (const ref of cases) readInput(fd, ref, buf);
		} finally {
			closeSync(fd);
		}
	});
}

test("a locally substituted input seal cannot select a different archive", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "rsi-inputs-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	mkdirSync(join(dir, "public"));
	writeFileSync(join(dir, "public", "seal.json"), "{}");
	await assert.rejects(indexInputs("dev45", dir), /seal_drift/);
});
