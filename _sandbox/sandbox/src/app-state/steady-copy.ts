import { rm } from "node:fs/promises";
import { join } from "node:path";
import { mapPool } from "@intentic/base/async";
import { errnoCode } from "@intentic/base/errors";
import type { AppStateRootSpec } from "./app-state-roots.js";
import { type TreeEntry, walkRoot } from "./app-state-tree.js";
import { planRestore } from "./restore-plan.js";
import { putEntry } from "./snapshot-store.js";

/* A COPY OF WHAT A RUNNING APP HAS OPEN (2026-12-27), without closing it. An app writes its databases while they are
 * copied, so one pass can hold half of a change. The copy is therefore gone over again, by the rule a snapshot calls a
 * file unchanged, until a whole pass finds nothing that moved: then every file in it stood as it is at one moment. The
 * first pass takes the time, the ones after it a walk and the few files that changed. */

// An app that never holds still (one that logs every moment) is taken as the last pass found it: each of its files whole,
// which is what it finds after a power cut too.
const PASSES = 8;
const COPIES_AT_ONCE = 16;

// Gone between the walk and the copy: the next pass sees that it is.
const gone = (error: unknown): undefined => {
    if (errnoCode(error) !== "ENOENT") {
        throw error;
    }
    return undefined;
};

/** Makes `to` hold what the root holds, and answers whether a whole pass found it still. */
export const steadyCopy = async (from: AppStateRootSpec, to: string, signal: AbortSignal): Promise<boolean> => {
    const put = async (entry: TreeEntry): Promise<void> => {
        signal.throwIfAborted();
        await putEntry(join(from.path, entry.path), join(to, entry.path), entry).catch(gone);
    };
    for (let pass = 0; pass < PASSES; pass += 1) {
        const plan = planRestore(await walkRoot(from), await walkRoot({ id: from.id, path: to, about: from.about }));
        if (plan.remove.length + plan.create.length + plan.settle.length === 0) {
            return true;
        }
        for (const entry of plan.remove) {
            await rm(join(to, entry.path), { recursive: true, force: true });
        }
        for (const folder of [...plan.create.filter((entry) => entry.kind === "dir"), ...plan.settle]) {
            await put(folder);
        }
        await mapPool(
            plan.create.filter((entry) => entry.kind !== "dir"),
            COPIES_AT_ONCE,
            put,
        );
    }
    return false;
};
