// Offline entry. Only the custodian supplies a private directory and externally verified public-key roster.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { model, plan } from "./plan.ts";
import { roster } from "./roster.ts";
import { batch } from "./screen.ts";
import {
	approval,
	type Context,
	deck,
	digest,
	message,
	preflight,
	prepare,
	seal,
	shortlist,
	signers,
	store,
	verifySeal,
} from "./seal.ts";

const id = "w3c-1";
const app = join(import.meta.dirname, "../../..");
const publicFiles = [
	"criteria.md",
	"protocol.md",
	"review.html",
	"handoff.json",
	"settings.template.json",
	"plan.draft.json",
	"budget.draft.json",
];

function inventory() {
	const files = ["package.json", "../../package-lock.json", "../../docs/annotation-spec.md", "docs/npm-p0-plan.md"];
	for (const folder of ["src", "scripts/npm-p0", "scripts/evaluation"]) {
		for (const entry of readdirSync(join(app, folder), { recursive: true, encoding: "utf8" })) {
			if (/\.(ts|py)$/.test(entry)) files.push(`${folder}/${entry.split(sep).join("/")}`);
		}
	}
	files.push(...publicFiles.map((name) => `experiments/npm-p0/week-3-closeout/${id}/${name}`));
	return Object.fromEntries(files.sort().map((file) => [file, digest(readFileSync(join(app, file)))]));
}

function publicDraft(result: ReturnType<typeof roster>) {
	const ids = result.handoff.slots.flatMap((slot) => (slot.candidate ? [slot.candidate.id] : []));
	return {
		"handoff.json": result,
		"settings.template.json": ids.map((caseId) => ({
			caseId,
			environment: null,
			commands: null,
			oldPackage: null,
			newPackage: null,
			releases: null,
		})),
		"plan.draft.json": plan(id, ids),
		"budget.draft.json": {
			batch: id,
			model,
			quotedAt: null,
			expires: null,
			maxInputTokens: null,
			inputMicroPerMillion: null,
			outputMicroPerMillion: null,
			capMicroCny: null,
		},
	};
}

function context(
	kind: "formal" | "solo",
): Context & { summary: ReturnType<typeof roster>["summary"]; slotLibraries: number } {
	const result = roster();
	for (const [file, expected] of Object.entries(publicDraft(result)))
		assert.deepEqual(JSON.parse(readFileSync(join(batch, file), "utf8")), expected, "public_drift");
	const implementation = inventory();
	if (kind === "solo") {
		for (const file of ["protocol.md", "review.html", "origins.json"]) {
			const path = `experiments/npm-p0/week-3-closeout/w3s-1/${file}`;
			implementation[path] = digest(readFileSync(join(app, path)));
		}
	}
	const excluded = new Set<string>(
		kind === "solo" ? JSON.parse(readFileSync(join(batch, "../w3s-1/origins.json"), "utf8")).hold : [],
	);
	const queue = result.queue.filter((c) => !excluded.has(c.id));
	return {
		batch: kind === "solo" ? "w3s-1" : id,
		kind,
		queue,
		groups: result.groups,
		implementation,
		summary: result.summary,
		slotLibraries: Object.keys(result.handoff.libraries).length,
	};
}

function main() {
	const args = process.argv.slice(2);
	const solo = args[0] === "solo";
	if (solo) args.shift();
	const [mode, folder, pin, root, ...rest] = args;
	assert(!rest.length, "extra_arguments");
	if (mode === "publish") {
		assert(!folder && !solo);
		for (const [file, data] of Object.entries(publicDraft(roster())))
			store(batch, file, `${JSON.stringify(data, null, 2)}\n`);
		return;
	}
	const ctx = context(solo ? "solo" : "formal");
	if (mode === "status" || (mode === "preflight" && !folder)) {
		const output = {
			batch: ctx.batch,
			mode: ctx.kind,
			queue: ctx.queue.length,
			...(solo
				? { selected: 0 }
				: {
						slots: ctx.summary.filled,
						reserve: ctx.summary.reserve,
						librariesInSlots: ctx.slotLibraries,
						draftCells: ctx.summary.filled * 5,
						draftRules: ctx.summary.filled,
					}),
			verifiedLabels: 0,
			verifiedSeals: 0,
			implementation: digest(JSON.stringify(ctx.implementation)),
			state: "public_only",
			required: [
				solo ? "owner_blind_ballots" : "custody",
				"signed_labels",
				"independent_evidence",
				"approved_budget",
				"owner_signature",
				"external_seal",
			],
		};
		console.log(output);
		if (mode === "preflight") process.exitCode = 1;
		return;
	}
	assert(folder, "private_directory_required");
	const dir = realpathSync(resolve(folder));
	const rel = relative(realpathSync(join(app, "../..")), dir);
	assert(rel.startsWith(`..${sep}`) || (resolve(rel) === dir && rel === dir), "use_separate_custody_directory");
	if (mode === "prepare" || mode === "deck" || mode === "shortlist") {
		assert(!pin);
		if (mode === "shortlist") shortlist(ctx, dir);
		else if (mode === "prepare") prepare(ctx, dir);
		else deck(ctx, dir);
		return;
	}
	assert(pin, "external_trust_digest_required");
	if (mode === "verify") {
		assert(root, "external_root_required");
		console.log(verifySeal(ctx, dir, pin, root));
		return;
	}
	assert(!root);
	if (mode === "seal") {
		console.log({ root: seal(ctx, dir, pin) });
		return;
	}
	if (mode === "request") {
		const { statement } = approval(ctx, dir, pin, Date.now());
		for (const role of signers(ctx)) store(dir, `${role}.txt`, message(role, statement).toString("utf8"));
		console.log({
			batch: ctx.batch,
			totals: statement.totals,
			libraries: statement.libraries,
			budget: statement.budget,
			inputs: statement.files["inputs.jsonl"],
			reserved: statement.reserved,
			statement: digest(`${JSON.stringify(statement, null, 2)}\n`),
		});
		return;
	}
	assert.equal(mode, "preflight");
	const required = [
		"inputs.jsonl",
		"groups.json",
		"plan.json",
		"budget.json",
		"proofs.json",
		"packets.json",
		"labels.jsonl",
		"custody.json",
		"trust.json",
		...signers(ctx).map((role) => `${role}.sig`),
	];
	const missing = required.filter((name) => !existsSync(join(dir, name)));
	if (missing.length) {
		console.error({ missing });
		process.exitCode = 1;
		return;
	}
	const result = preflight(ctx, dir, pin, Date.now());
	const { totals, libraries, reserved, budget } = result.statement;
	console.log({
		batch: ctx.batch,
		totals,
		libraries,
		reserved,
		budget,
		approved: digest(result.checksums),
		sealPresent: existsSync(join(dir, "freeze.json")),
	});
}

if (import.meta.main) {
	try {
		main();
	} catch (error) {
		// Avoid printing an assertion diff that could contain a private record.
		const reason = error instanceof Error ? error.message.split("\n")[0] : "failed";
		console.error(/^[a-z_]+$/.test(reason) ? reason : "invalid_or_missing_material");
		process.exitCode = 1;
	}
}
