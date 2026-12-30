// Stores write-once predictions and verifies a sealed archive before replay.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { digest, store } from "../npm-p0/week3-closeout/seal.ts";

export function encode(value: unknown) {
	return `${JSON.stringify(value, null, 2)}\n`;
}

export function put(dir: string, name: string, value: unknown) {
	const destination = join(dir, name);
	assert(!existsSync(destination), "archive_file_exists");
	const temp = `.${randomUUID()}.tmp`;
	store(dir, temp, encode(value));
	try {
		// The archive writer holds the lock while publishing flushed receipts.
		renameSync(join(dir, temp), destination);
	} finally {
		if (existsSync(join(dir, temp))) unlinkSync(join(dir, temp));
	}
}

function bytes(dir: string, name: string) {
	assert(lstatSync(join(dir, name)).isFile(), "not_regular");
	return readFileSync(join(dir, name));
}

export function read<T>(dir: string, name: string): T {
	return JSON.parse(bytes(dir, name).toString("utf8"));
}

export function filePin(dir: string, name: string) {
	return digest(bytes(dir, name));
}

export function loadOrPut<T>(dir: string, name: string, value: T) {
	if (existsSync(join(dir, name))) {
		assert.equal(filePin(dir, name), digest(encode(value)), `registration_drift: ${name}`);
	} else put(dir, name, value);
}

function inventory(dir: string) {
	return readdirSync(dir)
		.filter((name) => name.endsWith(".json") && name !== "seal.json")
		.sort();
}

export function seal(dir: string) {
	const files = Object.fromEntries(inventory(dir).map((name) => [name, filePin(dir, name)]));
	put(dir, "seal.json", { files });
	return filePin(dir, "seal.json");
}

export function verify(dir: string, pin: string) {
	assert.match(pin, /^[a-f0-9]{64}$/);
	assert.equal(filePin(dir, "seal.json"), pin, "seal_drift");
	const { files } = read<{ files: Record<string, string> }>(dir, "seal.json");
	assert.deepEqual(inventory(dir), Object.keys(files).sort(), "missing_or_unregistered_archive_file");
	for (const [name, expected] of Object.entries(files)) {
		assert.equal(filePin(dir, name), expected, `archive_drift: ${name}`);
	}
}
