import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Whose code a file is, by the directory it is under: what an error's stack and a paused thread's frames are read with.

export interface UnitPaths {
    readonly id: string;
    // Its directory as it was given and as Node resolved it, each ending in a slash.
    readonly under: readonly string[];
}

const withSlash = (dir: string): string => (dir.endsWith("/") ? dir : `${dir}/`);

export const pathsOf = (id: string, dir: string): UnitPaths => {
    let real = dir;
    try {
        real = realpathSync(dir);
    } catch {
        // gone meanwhile: what it was called is all there is to match
    }
    return { id, under: [...new Set([withSlash(dir), withSlash(real)])] };
};

/** The unit whose directory `text` names, the longest match first so one extension inside another keeps its own. */
export const ownerOfPath = (units: Iterable<UnitPaths>, text: string): string | undefined => {
    let best: { readonly id: string; readonly length: number } | undefined;
    for (const { id, under } of units) {
        for (const dir of under) {
            if (dir.length > (best?.length ?? 0) && text.includes(dir)) {
                best = { id, length: dir.length };
            }
        }
    }
    return best?.id;
};

/** The unit an error's stack leads to: the first of its frames under one's directory. Its message may name any path. */
export const ownerOfStack = (units: Iterable<UnitPaths>, stack: string): string | undefined => {
    const known = [...units];
    for (const line of stack.split("\n").filter((each) => /^\s+at /.test(each))) {
        const owner = ownerOfPath(known, line);
        if (owner !== undefined) {
            return owner;
        }
    }
    return undefined;
};

/** A script's URL as a path; a script with none (evaluated code) is none's. */
export const pathOfUrl = (url: string): string | undefined => {
    if (!url.startsWith("file:")) {
        return url.startsWith("/") ? url : undefined;
    }
    try {
        return fileURLToPath(url);
    } catch {
        return undefined;
    }
};
