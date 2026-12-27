import { appendFile, chmod, lstat, mkdir, open, readlink, rm, symlink, truncate, utimes } from "node:fs/promises";
import { dirname, join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { readTextIfExists } from "@intentic/base/fs";
import type { S2sCopyEntry } from "@intentic/sandbox-contract/schemas/s2s";
import { walkTree } from "../wire/tree-index.js";
import { onDiskBytes } from "./disk-room.js";
import type { FileToTake } from "./take-files.js";

// ONE TREE WHERE IT IS STAGED, on the volume it lands on, beside what it will replace and out of everyone's way. What is
// there says by itself how far a copy got: a file has the time its index names only once it is whole, so after a restart
// the index is laid over the folder and only what is missing is fetched. A file fetched in parts has its parts noted in a
// file beside it (`parts`).

// A file past this comes in parts of this size, several at once.
export const PART_BYTES = 64 * 1024 * 1024;

export type FileEntry = Extract<S2sCopyEntry, readonly ["f", ...unknown[]]>;

export interface StagedTree {
    // The files to fetch, a large one as its parts, in the index's order.
    readonly need: readonly FileToTake[];
    // What they take on the disk, and what of the tree is here already, in the file's own bytes.
    readonly room: number;
    readonly hereBytes: number;
}

const folderOf = (path: string): string => path.slice(0, Math.max(path.lastIndexOf("/"), 0));
const pathIn = (root: string, path: string): string => (path === "" ? root : join(root, path));

export interface PartsNote {
    readonly has: (file: FileToTake) => boolean;
    readonly add: (file: FileToTake) => Promise<void>;
}

const partKey = (tree: number, { path, size, mtime, from }: FileToTake): string => JSON.stringify([tree, path, size, mtime, from ?? 0]);

// Which run of the machine this is. What was written in it is there for every later process of it, on the disk or not yet.
const BOOT_ID = "/proc/sys/kernel/random/boot_id";
const ON_DISK = "disk";

/**
 * The parts of large files that are here, one line each; `tree` keeps two trees of an item apart. A part counts for as long
 * as the machine runs, and past that once it was brought to the disk, which goes on behind the copy: waiting for it would
 * hold a copy inside one machine to the pace of its disk.
 */
export const partsNote = async (path: string, tree: number, root: string): Promise<PartsNote> => {
    const boot = ((await readTextIfExists(BOOT_ID).catch(() => undefined)) ?? "").trim();
    const known = new Set(
        ((await readTextIfExists(path)) ?? "").split("\n").flatMap((line) => {
            const at = line.indexOf(" ");
            const when = line.slice(0, Math.max(at, 0));
            return when !== "" && (when === ON_DISK || when === boot) ? [line.slice(at + 1)] : [];
        }),
    );
    const write = async (when: string, files: readonly FileToTake[]): Promise<void> =>
        await appendFile(path, files.map((file) => `${when} ${partKey(tree, file)}\n`).join(""), { mode: 0o600 });
    let written: FileToTake[] = [];
    let syncing = false;
    const toDisk = async (): Promise<void> => {
        if (syncing) {
            return;
        }
        syncing = true;
        try {
            while (written.length > 0) {
                const now = written;
                written = [];
                for (const at of new Set(now.map((file) => pathIn(root, file.path)))) {
                    const handle = await open(at, "r");
                    await handle.datasync().finally(async () => await handle.close());
                }
                await write(ON_DISK, now);
            }
        } catch {
            // moved into place or put away meanwhile: nobody asks after its parts any more.
        } finally {
            syncing = false;
        }
    };
    return {
        has: (file) => known.has(partKey(tree, file)),
        add: async (file) => {
            known.add(partKey(tree, file));
            await write(boot === "" ? "now" : boot, [file]);
            written.push(file);
            void toDisk();
        },
    };
};

/** A file as what to fetch of it: itself, or its parts. */
export const partsOf = (n: number, [, path, mode, size, mtime]: FileEntry): FileToTake[] => {
    const file = { n, path, size, mtime, mode };
    return size <= PART_BYTES
        ? [file]
        : Array.from({ length: Math.ceil(size / PART_BYTES) }, (_, part) => ({
              ...file,
              from: part * PART_BYTES,
              length: Math.min(PART_BYTES, size - part * PART_BYTES),
          }));
};

// What an earlier try left that this index still wants, and everything else taken away.
const keptOf = async (root: string, entries: readonly S2sCopyEntry[], parts: PartsNote, signal: AbortSignal): Promise<ReadonlySet<string>> => {
    const wanted = new Map(entries.map((entry, n) => [entry[1], { entry, n }]));
    const kept = new Set<string>();
    const gone = new Set<string>();
    for await (const batch of walkTree({ from: root }, signal)) {
        for (const here of batch) {
            const path = here[1];
            if (path !== "" && gone.has(folderOf(path))) {
                gone.add(path);
                continue;
            }
            const want = wanted.get(path);
            const same =
                want !== undefined &&
                want.entry[0] === here[0] &&
                (here[0] !== "l" || here[2] === want.entry[2]) &&
                (here[0] !== "f" || (here[3] === want.entry[3] && here[4] === want.entry[4]));
            if (same) {
                kept.add(path);
                continue;
            }
            const started =
                want !== undefined &&
                want.entry[0] === "f" &&
                here[0] === "f" &&
                want.entry[3] > PART_BYTES &&
                partsOf(want.n, want.entry).some(parts.has);
            if (!started) {
                gone.add(path);
                await rm(pathIn(root, path), { recursive: true, force: true });
            }
        }
    }
    return kept;
};

/** Makes the tree's folders and says what is still to be fetched into them. */
export const prepareStage = async (root: string, entries: readonly S2sCopyEntry[], parts: PartsNote, signal: AbortSignal): Promise<StagedTree> => {
    await mkdir(dirname(root), { recursive: true, mode: 0o700 });
    const kept = (await lstat(root).catch(undefinedIfMissing)) === undefined ? new Set<string>() : await keptOf(root, entries, parts, signal);
    const need: FileToTake[] = [];
    let room = 0;
    let hereBytes = 0;
    for (const [n, entry] of entries.entries()) {
        const path = entry[1];
        if (entry[0] === "d" && !kept.has(path)) {
            signal.throwIfAborted();
            // Ours alone until it is whole; `finishStage` gives each folder its own mode.
            await mkdir(pathIn(root, path), { recursive: true, mode: 0o700 });
        }
        if (entry[0] === "f") {
            if (kept.has(path)) {
                hereBytes += entry[3];
                continue;
            }
            for (const file of partsOf(n, entry)) {
                const bytes = file.length ?? file.size;
                if (file.from !== undefined && parts.has(file)) {
                    hereBytes += bytes;
                } else {
                    need.push(file);
                    room += onDiskBytes(bytes);
                }
            }
        }
    }
    return { need, room, hereBytes };
};

/** A large file all of whose parts are here: from now on it counts as whole. */
export const wholeFile = async (root: string, { path, size, mtime }: FileToTake): Promise<void> => {
    const at = pathIn(root, path);
    await truncate(at, size);
    await utimes(at, mtime / 1000, mtime / 1000);
};

/** Its links, then its folders' own modes, the innermost first: a folder nobody may write to is closed last. */
export const finishStage = async (root: string, entries: readonly S2sCopyEntry[]): Promise<void> => {
    for (const entry of entries) {
        if (entry[0] === "l") {
            const at = pathIn(root, entry[1]);
            if ((await readlink(at).catch(() => undefined)) !== entry[2]) {
                await rm(at, { recursive: true, force: true });
                await symlink(entry[2], at);
            }
        }
    }
    for (const entry of entries.toReversed()) {
        if (entry[0] === "d" && entry[2] !== 0o700) {
            await chmod(pathIn(root, entry[1]), entry[2]);
        }
    }
};
