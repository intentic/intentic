import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { cacheRoot, dropStale } from "./cache-root.js";

// What `bun check -i` worked out about a project, kept for its next check: one state per tsconfig path, shared by every
// checkout that sees its project at that path (each conversation's is at /work), since bun compares every file with what
// it recorded and checks again what differs and what that reaches. Each run works on a copy of its own and puts it back
// whole, so two at once never write one file and the last to finish is the one kept.

// What bun makes of the `--tsBuildInfoFile` it is given.
const SUFFIX = ".bun-check.tsbuildinfo";

export interface CheckState {
    readonly args: readonly string[];
    /** Puts the run's state in place for the next one. */
    readonly keep: () => void;
    /** Drops the kept state too: the run that started from it crashed. */
    readonly distrust: () => void;
    readonly discard: () => void;
}

export const openCheckState = (tsconfig: string, root = cacheRoot()): CheckState => {
    const dir = join(root, "state");
    const kept = join(dir, createHash("sha256").update(tsconfig).digest("base64url"));
    const own = `${kept}.${randomUUID()}`;
    dropStale(dir);
    try {
        mkdirSync(dir, { recursive: true });
        copyFileSync(kept + SUFFIX, own + SUFFIX);
    } catch {
        // nothing kept yet, or nowhere to keep it: this run starts from nothing
    }
    const discard = (): void => rmSync(own + SUFFIX, { force: true });
    return {
        args: ["-i", "--tsBuildInfoFile", own],
        keep: () => {
            try {
                renameSync(own + SUFFIX, kept + SUFFIX);
            } catch {
                // the run wrote none; the next one starts from what was kept before
            }
        },
        distrust: () => {
            rmSync(kept + SUFFIX, { force: true });
            discard();
        },
        discard,
    };
};
