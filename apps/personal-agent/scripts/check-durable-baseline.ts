// D-008 pins the Durable source tree while allowing unrelated application commits.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import durable from "@earendil-works/pi-durable/package.json" with { type: "json" };
import app from "../package.json" with { type: "json" };

const version = "1.8.0";
const expectedTree = "b20f3f2b9571f2aeadb931a5757940ab31f26b45";
const root = resolve(import.meta.dirname, "../../..");
const source = "packages/durable/src";
const entry = fileURLToPath(import.meta.resolve("@earendil-works/pi-durable"));
const commit = git("rev-parse", "HEAD");
const tree = git("rev-parse", `HEAD:${source}`);
const changes = git("status", "--porcelain", "--untracked-files=all", "--", source);

export const baseline = { node: process.version, commit, durable: durable.version, entry, tree };
console.log(baseline);
assert.equal(app.dependencies["@earendil-works/pi-durable"], version, "Personal Agent must pin Durable 1.8.0");
assert.equal(durable.version, version, "Installed Durable version differs from D-008");
assert.equal(
	entry,
	realpathSync(join(root, source, "index.ts")),
	"Run with --conditions=source using workspace Durable",
);
assert.equal(tree, expectedTree, "Committed Durable source differs from D-008");
assert.equal(changes, "", "Durable source has uncommitted changes");

function git(...args: string[]): string {
	return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}
