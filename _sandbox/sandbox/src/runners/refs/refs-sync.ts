import { randomBytes } from "node:crypto";
import { REFERENCE_SHELF_CHUNK_BYTES, type ReferenceShelfEntry, type ReferenceShelfList } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { olderRunner } from "../live/runner-calls.js";
import type { RunnerClient } from "../runner-peer.js";
import { createReferenceShelfDoor, type ReferenceShelfDoor, referenceShelfNames, type ReferenceShelfWrite, takeReferenceGroup } from "./reference-shelf.js";

/* ONLY NEW TOP-LEVEL REFERENCE ENTRIES COME HOME. This is deliberately not a shelf merge: the parent may hold tens of
   gigabytes of reference history, and a conversation's work must never overwrite an existing checkout. The runner lists
   its shelf; for each top-level name absent at home, its files and portable internal links cross in bounded pieces. */

const transferFile = async (
    source: ReferenceShelfDoor,
    destination: ReferenceShelfDoor,
    entry: Extract<ReferenceShelfEntry, { readonly kind: "file" }>,
    path: string,
): Promise<void> => {
    const transferId = randomBytes(16).toString("hex");
    for (let offset = 0; ; ) {
        const answer = await source.readReferenceShelfFile({ path: entry.path, offset, length: REFERENCE_SHELF_CHUNK_BYTES });
        if (answer.size !== entry.size || (offset === 0 && answer.sha256 !== entry.sha256)) {
            throw new Error(`refs/${entry.path} changed while its manifest was being read`);
        }
        const bytes = Buffer.from(answer.bytesBase64, "base64");
        if (bytes.length > entry.size - offset || (bytes.length === 0 && offset < entry.size)) {
            throw new Error(`refs/${entry.path} returned an invalid piece while crossing from the runner`);
        }
        const at = offset;
        offset += bytes.length;
        const piece: ReferenceShelfWrite = { transferId, path, offset: at, bytesBase64: answer.bytesBase64 };
        await destination.writeReferenceShelfFile(offset === entry.size ? { ...piece, end: { size: entry.size, mode: entry.mode, sha256: entry.sha256, expected: null } } : piece);
        if (offset === entry.size) {
            return;
        }
    }
};

/** Copy one manifest entry to `path`, where nothing is yet. */
const copyReferenceShelfEntry = async (source: ReferenceShelfDoor, destination: ReferenceShelfDoor, entry: ReferenceShelfEntry, path: string): Promise<void> => {
    if (entry.kind === "symlink") {
        await destination.writeReferenceShelfLink({ path, target: entry.target, expected: null });
        return;
    }
    await transferFile(source, destination, entry, path);
};

// What a turn on the runner was handed from here (runners/files/bring.routes.ts), which is no reference of its own.
const BROUGHT = ".brought";

/**
 * Bring only top-level reference entries absent at home, each whole or not at all. Existing names and `.brought` entries
 * stay untouched. Answers what stayed on the runner because it cannot travel: too large, or a link out of the shelf.
 */
export const bringNewReferenceEntriesHome = async (workspaceRoot: string, remote: RunnerClient): Promise<readonly string[]> => {
    const except = new Set([...(await referenceShelfNames(workspaceRoot)), BROUGHT]);
    let listed: ReferenceShelfList;
    try {
        listed = await remote.listReferenceShelf({ except: [...except] });
    } catch (error) {
        // A runner older than the shelf's door gives no manifest. The old Move warning already says such a runner keeps
        // those files.
        if (olderRunner(error)) {
            return [];
        }
        throw error;
    }
    const local = createReferenceShelfDoor(workspaceRoot);
    const groups = new Map<string, ReferenceShelfEntry[]>();
    for (const entry of listed.entries) {
        const top = entry.path.split("/")[0] ?? entry.path;
        if (except.has(top)) {
            continue;
        }
        const group = groups.get(top) ?? [];
        group.push(entry);
        groups.set(top, group);
    }
    for (const [top, group] of groups) {
        await takeReferenceGroup(workspaceRoot, top, async (staged) => {
            for (const entry of group) {
                await copyReferenceShelfEntry(remote, local, entry, `${staged}${entry.path.slice(top.length)}`);
            }
        });
    }
    return listed.skipped;
};
