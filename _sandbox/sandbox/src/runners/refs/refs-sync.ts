import { randomBytes } from "node:crypto";
import { REFERENCE_SHELF_CHUNK_BYTES, type ReferenceShelfEntry } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { RunnerClient } from "../runner-peer.js";
import { createReferenceShelfDoor, referenceShelfEntryExists, type ReferenceShelfDoor, type ReferenceShelfWrite } from "./reference-shelf.js";

/* ONLY NEW TOP-LEVEL REFERENCE ENTRIES COME HOME. This is deliberately not a shelf merge: the parent may hold tens of
   gigabytes of reference history, and a conversation's work must never overwrite an existing checkout. The runner lists
   its shelf; for each top-level name absent at home, its files and portable internal links cross in bounded pieces. */

const transferFile = async (
    source: ReferenceShelfDoor,
    destination: ReferenceShelfDoor,
    entry: Extract<ReferenceShelfEntry, { readonly kind: "file" }>,
    expected: ReferenceShelfEntry | null,
): Promise<void> => {
    const transferId = randomBytes(16).toString("hex");
    for (let offset = 0; ; ) {
        const answer = await source.readReferenceShelfFile({ path: entry.path, offset, length: REFERENCE_SHELF_CHUNK_BYTES });
        if (answer.size !== entry.size || (offset === 0 && answer.sha256 !== entry.sha256)) {
            throw new Error(`refs/${entry.path} changed while its manifest was being read`);
        }
        const bytes = Buffer.from(answer.bytesBase64, "base64");
        if (bytes.length > entry.size - offset || (bytes.length === 0 && offset < entry.size)) {
            throw new Error(`refs/${entry.path} returned an invalid piece while crossing to the runner`);
        }
        const at = offset;
        offset += bytes.length;
        const piece: ReferenceShelfWrite = { transferId, path: entry.path, offset: at, bytesBase64: answer.bytesBase64 };
        await destination.writeReferenceShelfFile(offset === entry.size ? { ...piece, end: { size: entry.size, mode: entry.mode, sha256: entry.sha256, expected } } : piece);
        if (offset === entry.size) {
            return;
        }
    }
};

/** Copy one manifest entry without replacing a different version already at the destination. */
const copyReferenceShelfEntry = async (
    source: ReferenceShelfDoor,
    destination: ReferenceShelfDoor,
    entry: ReferenceShelfEntry,
    expected: ReferenceShelfEntry | null,
): Promise<void> => {
    if (entry.kind === "symlink") {
        await destination.writeReferenceShelfLink({ path: entry.path, target: entry.target, expected });
        return;
    }
    await transferFile(source, destination, entry, expected);
};

/** Bring only top-level reference entries absent at home. Existing names and `.brought` entries stay untouched. */
export const bringNewReferenceEntriesHome = async (
    workspaceRoot: string,
    remote: RunnerClient,
): Promise<void> => {
    if (remote.listReferenceShelf === undefined) {
        // A pre-reference door gives no manifest. The old Move warning already says such a runner keeps those files.
        return;
    }
    const { entries } = await remote.listReferenceShelf();
    const local = createReferenceShelfDoor(workspaceRoot);
    const groups = new Map<string, ReferenceShelfEntry[]>();
    for (const entry of entries) {
        const top = entry.path.split("/")[0] ?? entry.path;
        if (top === ".brought" || (await referenceShelfEntryExists(workspaceRoot, top))) {
            continue;
        }
        groups.set(top, [...(groups.get(top) ?? []), entry]);
    }
    for (const group of groups.values()) {
        for (const entry of group) {
            await copyReferenceShelfEntry(remote, local, entry, null);
        }
    }
};
