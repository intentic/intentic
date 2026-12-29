import { randomBytes } from "node:crypto";
import { join } from "node:path";

/* WHERE A JAIL KEEPS ITS OWN FILES, AND WHO MAY STILL NEED THEM. Each sandbox (turn-sandbox.ts) has one dir under its
   conversation's overlays, seen at the same path inside and out: its temp dir, its tmux socket, its terminal logs. The dir
   itself is a mount point inside the sandbox, which nothing in there can move or replace; everything below it is the
   agent's to write, a link in place of the temp dir included, so a reader outside opens the dir by its name and walks down
   from there without following any (agent/tools/jobs/run-files.ts). */

const NAME = /^sandbox-[0-9a-f]{8}$/u;

/** A fresh sandbox's dir under its conversation's overlays. */
export const newSandboxDir = (overlays: string): string => join(overlays, `sandbox-${randomBytes(4).toString("hex")}`);

export interface SandboxPath {
    readonly sandbox: string;
    // The names from the sandbox's dir down to the path, none for the dir itself.
    readonly below: readonly string[];
}

/** A path inside a sandbox's dir, split where the agent's own files begin; undefined for a path in none. */
export const sandboxPathOf = (path: string): SandboxPath | undefined => {
    const parts = path.split("/");
    const at = parts.findIndex((part) => NAME.test(part));
    return at < 0 ? undefined : { sandbox: parts.slice(0, at + 1).join("/"), below: parts.slice(at + 1).filter((part) => part !== "") };
};

// Who still reads what is in a sandbox's dir, by the dir: how many, and who waits for the last to let go.
const HELD = new Map<string, { holders: number; readonly waiting: (() => void)[] }>();

/**
 * Keeps a sandbox's dir on disk after the sandbox itself ended, until the answered release: a background job's code and
 * output are read there by what its end wakes, which can come after the last process in the sandbox went.
 */
export const holdSandboxDir = (dir: string): (() => void) => {
    const held = HELD.get(dir) ?? { holders: 0, waiting: [] };
    held.holders += 1;
    HELD.set(dir, held);
    let released = false;
    return () => {
        if (released) {
            return;
        }
        released = true;
        held.holders -= 1;
        if (held.holders === 0) {
            HELD.delete(dir);
            for (const go of held.waiting) {
                go();
            }
        }
    };
};

/** Resolves once nobody holds a sandbox's dir, for the teardown that then takes it. */
export const sandboxDirReleased = (dir: string): Promise<void> => {
    const held = HELD.get(dir);
    return held === undefined ? Promise.resolve() : new Promise((resolve) => held.waiting.push(resolve));
};
