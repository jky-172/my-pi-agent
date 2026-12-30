// Registry input is data only. Decode a bounded subset of npm tar in memory, never onto disk.
import assert from "node:assert/strict";
import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { compile, obj, str } from "@earendil-works/pi-schema";
import { packageNameSchema, stableVersion } from "../../src/tools/protocol.ts";
import { hash } from "./projects.ts";

const mib = 1024 * 1024;
const identity = compile(obj({ name: packageNameSchema, version: stableVersion }, { open: true }));
const dist = compile(obj({ dist: obj({ integrity: str(), tarball: str() }, { open: true }) }, { open: true }));
export type Artifact = { registry: string; metadata: string; body: string; sha256: string; collectedAt: string };
export type Lock = { integrity: string; resolved: string };

function urls(name: string, version: string) {
	assert(identity.check({ name, version }), "invalid_registry_identity");
	const base = "https://registry.npmjs.org/";
	return {
		registry: `${base}${name.replace("/", "%2f")}/${version}`,
		tarball: `${base}${name}/-/${name.split("/").at(-1)}-${version}.tgz`,
	};
}

async function download(url: string, limit: number, request: typeof fetch) {
	const response = await request(url, { redirect: "error", credentials: "omit", signal: AbortSignal.timeout(30000) });
	assert(response.ok && response.body && Number(response.headers.get("content-length")) <= limit, "registry_failed");
	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of response.body) {
		size += chunk.length;
		assert(size <= limit, "registry_limit");
		chunks.push(chunk);
	}
	return Buffer.concat(chunks);
}

export async function collectArtifact(name: string, version: string, request: typeof fetch): Promise<Artifact> {
	const { registry, tarball } = urls(name, version);
	const raw = await download(registry, mib, request);
	assert(isUtf8(raw));
	const metadata = raw.toString("utf8");
	verifyMetadata(metadata, name, version);
	const bytes = await download(tarball, 4 * mib, request);
	return {
		registry,
		metadata,
		body: bytes.toString("base64"),
		sha256: hash(bytes),
		collectedAt: new Date().toISOString(),
	};
}

function verifyMetadata(raw: string, name: string, version: string) {
	const data: unknown = JSON.parse(raw);
	assert(identity.check(data) && data.name === name && data.version === version, "registry_identity");
	assert(dist.check(data) && data.dist.tarball === urls(name, version).tarball, "tarball_origin");
	return data.dist;
}

export function openArtifact(a: Artifact, name: string, version: string, lock?: Lock) {
	assert.equal(a.registry, urls(name, version).registry);
	const { integrity, tarball } = verifyMetadata(a.metadata, name, version);
	if (lock) {
		assert.equal(lock.integrity, integrity, "lock_integrity");
		assert.equal(lock.resolved, tarball, "lock_origin");
	}
	const bytes = Buffer.from(a.body, "base64");
	assert.equal(bytes.toString("base64"), a.body);
	assert.equal(hash(bytes), a.sha256, "archive_digest");
	assert.equal(`sha512-${createHash("sha512").update(bytes).digest("base64")}`, integrity, "registry_integrity");
	// Some DefinitelyTyped archives use the unscoped package name as their sole tar root.
	const files = unpack(bytes, lock && name.startsWith("@types/") ? name.slice(7) : undefined);
	const manifest: unknown = JSON.parse(files.get("package.json") ?? "null");
	assert(identity.check(manifest) && manifest.name === name && manifest.version === version, "package_identity");
	return {
		files,
		ref: {
			name,
			version,
			role: lock ? "locked" : "proposed",
			registry: a.registry,
			tarball,
			integrity,
			sha256: a.sha256,
			metadataSha256: hash(a.metadata),
			collectedAt: a.collectedAt,
		},
	};
}

export function unpack(bytes: Buffer, typesName?: string) {
	assert(bytes.length <= 4 * mib, "archive_limit");
	const tar = gunzipSync(bytes, { maxOutputLength: 24 * mib });
	const files = new Map<string, string>();
	const seen = new Set<string>();
	let root = "package/";
	let offset = 0;
	while (offset + 512 <= tar.length) {
		const header = tar.subarray(offset, offset + 512);
		if (header.every((b) => b === 0)) {
			assert(offset + 1024 <= tar.length && tar.subarray(offset).every((b) => b === 0), "tar_end");
			return files;
		}
		function field(start: number, length: number) {
			const part = header.subarray(start, start + length);
			const nul = part.indexOf(0);
			assert(isUtf8(part) && (nul < 0 || part.subarray(nul).every((b) => b === 0 || b === 32)), "invalid_field");
			return part.toString("utf8", 0, nul < 0 ? length : nul);
		}
		function octal(start: number, length: number) {
			const value = field(start, length).trim();
			assert.match(value, /^[0-7]+$/);
			return Number.parseInt(value, 8);
		}
		const sum = header.reduce((s, b, i) => s + (i >= 148 && i < 156 ? 32 : b), 0);
		assert.equal(sum, octal(148, 8), "tar_checksum");
		const directory = typesName !== undefined && header[156] === 53;
		assert((directory || [0, 48].includes(header[156])) && !field(157, 100), "tar_type");
		// npm tar can store atime and ctime in the last 24 bytes of the ustar prefix.
		const times = typesName && header[475] === 0 && /^(?:[0-7]{11}\0){2}$/.test(header.toString("latin1", 476, 500));
		const prefix = field(345, times ? 130 : 155);
		const raw = (prefix ? `${prefix}/` : "") + field(0, 100);
		if (!offset && typesName && raw.startsWith(`${typesName}/`)) root = `${typesName}/`;
		const path = directory ? raw.replace(/\/$/, "") : raw;
		assert(
			(path.startsWith(root) || (directory && path === root.slice(0, -1))) &&
				path
					.split("/")
					.every(
						(p) =>
							p &&
							!/[\\:]|[. ]$/.test(p) &&
							[...p].every((c) => c.charCodeAt(0) >= 32) &&
							!/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p),
					),
			"tar_path",
		);
		const file = path.slice(root.length);
		assert(!seen.has(file.toLowerCase()) && seen.size < 4096, "duplicate_or_limit");
		seen.add(file.toLowerCase());
		const size = octal(124, 12);
		offset += 512;
		if (directory) {
			assert.equal(size, 0, "tar_directory_size");
			continue;
		}
		assert(size <= 4 * mib && offset + size <= tar.length, "tar_size");
		const content = tar.subarray(offset, offset + size);
		if (/\.(?:[cm]?js|json|d\.[cm]?ts)$/.test(file)) {
			assert(isUtf8(content), "package_encoding");
			files.set(file, content.toString("utf8"));
		}
		offset += Math.ceil(size / 512) * 512;
	}
	throw new Error("truncated_tar");
}
