import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { mapPool, sleep } from "@intentic/base/async";
import { plural } from "@intentic/base/format";
import { type S2sCopyEntry, S2sCopyIndexSchema, type S2sCopyPacked, S2sCopyPackedSchema } from "@intentic/sandbox-contract/schemas/s2s";
import type { z } from "zod";
import type { Slots } from "../slots.js";
import { CopyThreadError } from "../threads/copy-threads.js";
import { CopyRefusal } from "../wire/asks.js";
import { StreamBrokenError } from "../wire/frames.js";
import { indexReader } from "../wire/tree-index.js";
import { DiskFullError, type DiskRoom, onDiskBytes } from "./disk-room.js";
import type { CopyLink } from "./link.js";
import { finishStage, partsNote, partsOf, prepareStage, wholeFile } from "./stage.js";
import type { FileToTake, OddFile } from "./take-files.js";

/* ONE ITEM BROUGHT HERE: packed over there, its files fetched into its stage by several streams at once, small ones many to
 * a stream and large ones in parts. Run again after anything that stopped it, it packs the item anew and fetches what the
 * stage does not have. A file that changes over there while it is read is fetched again, and one that never holds still (a
 * log) is taken as one reading of it. */

export type Volume = "workspace" | "history";

export interface BroughtTree {
    readonly name: string;
    readonly onto: Volume;
}

export interface Brought {
    readonly document: unknown;
    readonly trees: readonly BroughtTree[];
}

export interface BringDeps {
    readonly link: CopyLink;
    // Shared by everything the daemon brings at once.
    readonly streams: Slots;
    readonly room: DiskRoom;
}

export interface BringInput {
    readonly job: string;
    readonly id: string;
    // This item's own folder on a volume; its stage is made below it.
    readonly folder: (volume: Volume) => string;
    readonly signal: AbortSignal;
    readonly onProgress: (progress: { readonly done: number; readonly total: number }) => void;
}

/** Where a tree of an item is staged. */
export const stagedAt = (folder: string, name: string): string => join(folder, "stage", encodeURIComponent(name));

// One stream's worth: large enough that opening it costs nothing beside it, small enough that one lost costs little.
const UNIT_BYTES = 64 * 1024 * 1024;
const UNIT_FILES = 4000;
export const STREAMS = 4;
// How often a file that changed meanwhile is fetched again before it is taken as it came.
const AGAIN_MAX = 4;
const AGAIN_MS = 500;
// Packing again after the source let go of the pack, and an answer that did not check out: a few times, not for ever.
const REPACK_MAX = 3;

interface Tree extends BroughtTree {
    readonly at: number;
    readonly root: string;
    // Undefined for a file that was gone when it was to be read: not in the copy, as it is not in the original.
    readonly entries: (S2sCopyEntry | undefined)[];
}

interface Unit {
    readonly tree: Tree;
    readonly files: readonly FileToTake[];
}

const NOT_UNDERSTOOD = "The other sandbox answered something this one does not understand. Update both.";

const readAs = <T>(schema: z.ZodType<T>, line: unknown): T => {
    const read = schema.safeParse(line);
    if (!read.success) {
        throw new CopyRefusal(NOT_UNDERSTOOD, "failed");
    }
    return read.data;
};

// Every unit, so many at once. The first that fails stops the rest, and nothing is still writing once this returns: what
// failed is tried again over the same files.
const eachUnit = async (units: readonly Unit[], signal: AbortSignal, task: (unit: Unit, signal: AbortSignal) => Promise<void>): Promise<void> => {
    const failed = new AbortController();
    const either = AbortSignal.any([signal, failed.signal]);
    let first: { readonly error: unknown } | undefined;
    await mapPool(units, STREAMS, async (unit) => {
        if (first !== undefined) {
            return;
        }
        try {
            await task(unit, either);
        } catch (error) {
            first ??= { error };
            failed.abort(new Error("another part of it failed"));
        }
    });
    signal.throwIfAborted();
    if (first !== undefined) {
        throw first.error;
    }
};

const packItem = async (
    link: CopyLink,
    { job, id, folder, signal }: BringInput,
): Promise<{ readonly packed: S2sCopyPacked; readonly trees: readonly Tree[] }> => {
    let packed: S2sCopyPacked | undefined;
    const readers: ReturnType<typeof indexReader>[] = [];
    for await (const line of link.lines({ ask: "pack", job, id }, signal)) {
        if (packed === undefined) {
            packed = readAs(S2sCopyPackedSchema, line);
            readers.push(...packed.trees.map(() => indexReader()));
        } else {
            const { tree, entries } = readAs(S2sCopyIndexSchema, line);
            readers[tree]?.add(entries);
        }
    }
    if (packed === undefined) {
        throw new CopyRefusal(NOT_UNDERSTOOD, "failed");
    }
    return {
        packed,
        trees: packed.trees.map((tree, at) => ({
            ...tree,
            at,
            root: stagedAt(folder(tree.onto), tree.name),
            entries: [...(readers[at]?.entries ?? [])],
        })),
    };
};

const unitsOf = (tree: Tree, files: readonly FileToTake[]): Unit[] => {
    const units: Unit[] = [];
    let unit: FileToTake[] = [];
    let bytes = 0;
    for (const file of files) {
        const size = file.length ?? file.size;
        if (unit.length > 0 && (bytes + size > UNIT_BYTES || unit.length >= UNIT_FILES)) {
            units.push({ tree, files: unit });
            unit = [];
            bytes = 0;
        }
        unit.push(file);
        bytes += size;
    }
    return unit.length === 0 ? units : [...units, { tree, files: unit }];
};

// By its place in the index: a file that went away leaves its number to nobody else.
const present = (tree: Tree): S2sCopyEntry[] => tree.entries.filter((entry) => entry !== undefined);

const sizeOf = (files: readonly FileToTake[]): number => files.reduce((sum, file) => sum + (file.length ?? file.size), 0);

const diskWords = (error: unknown): unknown => {
    if (!(error instanceof CopyThreadError) || error.how !== "disk") {
        return error;
    }
    return error.code === "ENOSPC" || error.code === "EDQUOT" ? new DiskFullError() : new Error("This sandbox could not write it to its disk.");
};

export const bringItem = async ({ link, streams, room }: BringDeps, input: BringInput): Promise<Brought> => {
    const { folder, signal } = input;
    for (let tries = 1; ; tries += 1) {
        const { packed, trees } = await packItem(link, input);
        try {
            await fetchTrees(packed.pack, trees);
            // Nothing is left to read over there; the pack goes by itself when nobody says so.
            await oneWord({ ask: "release", pack: packed.pack });
            return { document: packed.document, trees: packed.trees };
        } catch (error) {
            const again = (error instanceof CopyRefusal && error.code === "gone") || error instanceof StreamBrokenError;
            if (!again || tries >= REPACK_MAX) {
                throw error;
            }
            await sleep(AGAIN_MS * tries, { signal });
        }
    }

    async function oneWord(ask: Parameters<CopyLink["lines"]>[0]): Promise<void> {
        try {
            for await (const _ of link.lines(ask, signal)) {
                // the answer says nothing but that it was heard.
            }
        } catch {
            signal.throwIfAborted();
        }
    }

    async function fetchTrees(pack: string, trees: readonly Tree[]): Promise<void> {
        const total = trees.reduce((sum, { entries }) => sum + entries.reduce((bytes, entry) => bytes + (entry?.[0] === "f" ? entry[3] : 0), 0), 0);
        let done = 0;
        const moved = (bytes: number): void => {
            done += bytes;
            input.onProgress({ done: Math.min(done, total), total });
        };
        for (const volume of new Set(trees.map(({ onto }) => onto))) {
            await mkdir(folder(volume), { recursive: true, mode: 0o700 });
        }
        for (const tree of trees) {
            await fetchTree(pack, tree, moved);
        }
    }

    async function fetchTree(pack: string, tree: Tree, moved: (bytes: number) => void): Promise<void> {
        const parts = await partsNote(join(folder(tree.onto), "parts"), tree.at, tree.root);
        const staged = await prepareStage(tree.root, present(tree), parts, signal);
        moved(staged.hereBytes);
        const claim = await room.claim(folder(tree.onto), staged.room);
        // How often each file was found changed.
        const tried = new Map<number, number>();
        const restless = (n: number): boolean => (tried.get(n) ?? 0) >= AGAIN_MAX;
        try {
            let need = staged.need;
            while (need.length > 0) {
                const again = new Set<number>();
                await eachUnit(unitsOf(tree, need), signal, async (unit, either) => {
                    const odd = await streams.run(async () => await fetchUnit(pack, unit, either, moved, claim.landed), either);
                    await settle(unit, odd, again);
                });
                for (const n of again) {
                    tried.set(n, (tried.get(n) ?? 0) + 1);
                }
                need = [...again].flatMap((n) => {
                    const entry = tree.entries[n];
                    if (entry?.[0] !== "f") {
                        return [];
                    }
                    const [, path, mode, size, mtime] = entry;
                    return restless(n)
                        ? [{ n, path, mode, size, mtime }]
                        : partsOf(n, entry).filter((file) => file.from === undefined || !parts.has(file));
                });
                if (need.length > 0) {
                    // Whatever writes to it over there gets a moment to finish.
                    await sleep(AGAIN_MS, { signal });
                }
            }
            await finishStage(tree.root, present(tree));
        } finally {
            claim.release();
        }

        // What a stream said of its files: a part noted, a file that changed meanwhile fetched again, one that is gone left out.
        async function settle({ files }: Unit, odd: readonly OddFile[], again: Set<number>): Promise<void> {
            const strange = new Map(odd.map((file) => [file.n, file]));
            const unreadable = odd.filter(({ how }) => how === "unreadable").length;
            if (unreadable > 0) {
                throw new CopyRefusal(`The other sandbox could not read ${plural(unreadable, "file")} of it.`, "failed");
            }
            for (const file of files) {
                const said = strange.get(file.n);
                const entry = tree.entries[file.n];
                if (entry?.[0] !== "f") {
                    continue;
                }
                if (said === undefined) {
                    if (file.from !== undefined) {
                        await parts.add(file);
                        if (partsOf(file.n, entry).every(parts.has)) {
                            await wholeFile(tree.root, file);
                        }
                    }
                    continue;
                }
                if (said.how === "gone") {
                    tree.entries[file.n] = undefined;
                    continue;
                }
                tree.entries[file.n] = ["f", entry[1], entry[2], said.size, said.mtime];
                if (file.from === undefined && (said.how === "changed" || restless(file.n))) {
                    await wholeFile(tree.root, { ...file, size: said.size, mtime: said.mtime });
                } else {
                    again.add(file.n);
                }
            }
        }
    }

    async function fetchUnit(
        pack: string,
        { tree, files }: Unit,
        either: AbortSignal,
        moved: (bytes: number) => void,
        landed: (bytes: number) => void,
    ): Promise<readonly OddFile[]> {
        await room.check(folder(tree.onto));
        let told = 0;
        try {
            const odd = await link.take({ pack, tree: tree.at }, files, tree.root, either, ({ bytes }) => {
                moved(bytes - told);
                told = bytes;
            });
            moved(sizeOf(files) - told);
            told = sizeOf(files);
            landed(files.reduce((sum, file) => sum + onDiskBytes(file.length ?? file.size), 0));
            return odd;
        } catch (error) {
            // Fetched again, so not counted twice.
            moved(-told);
            throw diskWords(error);
        }
    }
};
