import { lstat, readdir, readlink } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import type { S2sCopyEntry } from "@intentic/sandbox-contract/schemas/s2s";
import type { PackedTree } from "../../kind.js";
import { CopyRefusal } from "./asks.js";
import { wholeMs } from "./records.js";

// WHAT IS IN A TREE, as the source lists it and the target checks it: folders before what is in them, files by size and
// time, links by where they point. The target writes nothing the list did not name, and takes no name that leads out.

// Entries told apart in one batch, and how many of a folder's files are looked at side by side.
const BATCH = 2000;
const SIDE_BY_SIDE = 64;
const PATH_MAX = 4096;

const mode = (value: number): number => value & 0o777;

const entryOf = async (path: string, rel: string): Promise<S2sCopyEntry | undefined> => {
    const stat = await lstat(path).catch(undefinedIfMissing);
    if (stat === undefined) {
        return undefined;
    }
    if (stat.isFile()) {
        return ["f", rel, mode(stat.mode), stat.size, wholeMs(stat.mtimeMs)];
    }
    if (stat.isDirectory()) {
        return ["d", rel, mode(stat.mode)];
    }
    if (stat.isSymbolicLink()) {
        const to = await readlink(path).catch(undefinedIfMissing);
        return to === undefined ? undefined : ["l", rel, to];
    }
    // A socket, a pipe or a device: what made it makes it again.
    return undefined;
};

const spread = async <T, R>(items: readonly T[], task: (item: T) => Promise<R>): Promise<R[]> => {
    const results: R[] = [];
    for (let at = 0; at < items.length; at += SIDE_BY_SIDE) {
        results.push(...(await Promise.all(items.slice(at, at + SIDE_BY_SIDE).map(task))));
    }
    return results;
};

/** Everything of a packed tree, in batches as it is found. A folder that goes away meanwhile is left out with what was in it. */
export async function* walkTree(tree: Pick<PackedTree, "from" | "skip">, signal: AbortSignal): AsyncGenerator<S2sCopyEntry[], void> {
    const root = await entryOf(tree.from, "");
    if (root === undefined) {
        return;
    }
    let batch: S2sCopyEntry[] = [root];
    // Breadth first, so each folder is told before anything inside it.
    let folders = root[0] === "d" ? [""] : [];
    while (folders.length > 0) {
        const below: string[] = [];
        for (const folder of folders) {
            signal.throwIfAborted();
            const here = join(tree.from, folder);
            const names = (await readdir(here, { withFileTypes: true }).catch(undefinedIfMissing)) ?? [];
            const kept: string[] = [];
            for (const name of names) {
                const skipped = tree.skip?.(folder === "" ? name.name : `${folder}/${name.name}`, name.isDirectory());
                if (skipped !== true && (skipped === false || skipped === undefined || !(await skipped))) {
                    kept.push(name.name);
                }
            }
            kept.sort();
            for (const entry of await spread(kept, async (name) => entryOf(join(here, name), folder === "" ? name : `${folder}/${name}`))) {
                if (entry === undefined) {
                    continue;
                }
                batch.push(entry);
                if (entry[0] === "d") {
                    below.push(entry[1]);
                }
            }
            if (batch.length >= BATCH) {
                yield batch;
                batch = [];
            }
        }
        folders = below;
    }
    yield batch;
}

const isPlainName = (part: string): boolean => part !== "" && part !== "." && part !== "..";

/**
 * Takes an index as it arrives and refuses a path that is not plainly below a folder it named before: nothing absolute,
 * nothing that climbs, nothing beneath a link or a file. The words are for a log; a sandbox of this build sends none.
 */
export const indexReader = (): { readonly add: (entries: readonly S2sCopyEntry[]) => void; readonly entries: readonly S2sCopyEntry[] } => {
    const entries: S2sCopyEntry[] = [];
    const folders = new Set<string>();
    const seen = new Set<string>();
    const refuse = (): never => {
        throw new CopyRefusal("The other sandbox sent a list of files this one does not accept.", "failed");
    };
    return {
        entries,
        add: (batch) => {
            for (const entry of batch) {
                const path = entry[1];
                if (path.length > PATH_MAX || path.includes("\0") || seen.has(path)) {
                    refuse();
                }
                if (path === "") {
                    // The tree itself, which is always told first.
                    if (entries.length > 0) {
                        refuse();
                    }
                } else {
                    const at = path.lastIndexOf("/");
                    // Its folder was told and checked before, so only the last part is new here.
                    if (!folders.has(at === -1 ? "" : path.slice(0, at)) || !isPlainName(path.slice(at + 1))) {
                        refuse();
                    }
                }
                if (entry[0] === "l" && entry[2].includes("\0")) {
                    refuse();
                }
                seen.add(path);
                if (entry[0] === "d") {
                    folders.add(path);
                }
                entries.push(entry);
            }
        },
    };
};
