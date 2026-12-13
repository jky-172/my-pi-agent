// Sampling protocol fixed before inspection. This repository is development data only.
import { readFile } from "node:fs/promises";
import { arr, compile, int, lit, nullable, obj, type Static, str } from "@earendil-works/pi-schema";

export const repository = "sindresorhus/execa";
export const cutoff = "2026-12-12T00:00:00Z";
export const sampleSize = 5;
export const experiment = new URL("../experiments/releases/", import.meta.url);

export const releaseFields = {
	releaseId: int({ minimum: 1 }),
	tagName: str({ minLength: 1 }),
	publishedAt: str(),
	rawBody: nullable(str()),
	collectedAt: str(),
};

const release = obj({
	...releaseFields,
	repository: lit(repository),
	releaseUrl: str({ pattern: "^https://github[.]com/sindresorhus/execa/releases/tag/" }),
});
export type Release = Static<typeof release>;

const snapshot = compile(
	obj({
		cutoff: lit(cutoff),
		collectedAt: str(),
		pages: int({ minimum: 1 }),
		releases: arr(release, { maxItems: sampleSize }),
	}),
);

export async function readSnapshot() {
	const data: unknown = JSON.parse(await readFile(new URL("snapshot.json", experiment), "utf8"));
	const parsed = snapshot.validate(data);
	if (!parsed.ok) throw new Error("Invalid Release snapshot");
	return parsed.value;
}
