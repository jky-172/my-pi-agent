// A registered session needs the offline workbench's model and grants even before its first subscription.
import { createHmac, randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { defineDoc, type Harness } from "@earendil-works/pi-durable";

export type Registration = {
	projects: { projectId: string; ref: string }[];
	targets: { version: string; ref: string }[];
};

export const Workbench = defineDoc<Registration>({
	kind: "personal.offline-workbench",
	scope: "session",
	version: 1,
	initial: () => ({ projects: [], targets: [] }),
	checkpointWhen: () => false,
});

// Separate from the V1 registration so existing workbenches acquire a key without rebuilding snapshots.
const WorkbenchIdentity = defineDoc<{ key: string }>({
	kind: "personal.workbench-identity",
	scope: "session",
	version: 1,
	initial: () => ({ key: randomUUID() }),
	checkpointWhen: () => false,
});

/** Pin a page to this database, canonical directory and host-selected owner, even across restarts. */
export async function workbenchSession(harness: Harness, directory: string, ownerId: string) {
	const key = await harness.commit(async (tx) => (await tx.doc(WorkbenchIdentity)).key, context);
	// A copied database retains its key. Keep the directory and owner out of the public identifier.
	return createHmac("sha256", key).update(directory).update("\0").update(ownerId).digest("hex");
}
