import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { writeFileAtomicSync } from "@intentic/base/fs";
import { type JsonValue, parseJsonOr } from "@intentic/base/json";
import { cacheRoot, dropStale } from "../cache-root.js";
import { isObject } from "../json-object.js";

// The code generated for each component, by the hash of everything it is generated from, shared by every checkout on the
// machine: a check of `_editor/web` maps about 1,700 components, of which a change touches a few, and generating them all
// was half of what the check cost (18 of 36 CPU-seconds, 2026-12-26). Each run writes what it had to generate as one
// pack; past MAX_PACKS a run folds them into one that keeps what it used and what the newest packs hold.

const MAX_PACKS = 16;
// How many components a first run generates before it writes them down: one stopped halfway leaves the next the rest.
const BATCH = 300;
const PACK = ".pack";

export interface CachedCode {
    readonly text: string;
    readonly extension: string;
}

export interface CodeCache {
    readonly get: (fileName: string, content: string) => CachedCode | undefined;
    readonly put: (fileName: string, content: string, code: CachedCode) => void;
    /** Writes what `put` added and is not written yet, and folds the packs when there are many. */
    readonly close: () => void;
}

type Entries = Map<string, CachedCode>;

const isCode = (value: JsonValue | undefined): value is { text: string; extension: string } =>
    isObject(value) && typeof value["text"] === "string" && typeof value["extension"] === "string";

const readPack = (path: string): Entries => {
    try {
        const pack = parseJsonOr(zstdDecompressSync(readFileSync(path)).toString("utf8"), undefined);
        return new Map(isObject(pack) ? Object.entries(pack).flatMap(([key, value]) => (isCode(value) ? [[key, value] as const] : [])) : []);
    } catch {
        // folded into another by a run that finished meanwhile, or cut short: its components are generated again
        return new Map();
    }
};

const packsOf = (dir: string): string[] => {
    try {
        return readdirSync(dir)
            .filter((name) => name.endsWith(PACK))
            .map((name) => join(dir, name))
            .map((path) => ({ path, at: statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
            .toSorted((a, b) => a.at - b.at)
            .map(({ path }) => path);
    } catch {
        // no cache yet
        return [];
    }
};

export const openCodeCache = (identity: string, root = cacheRoot()): CodeCache => {
    const hash = (...parts: readonly string[]): string => {
        const sum = createHash("sha256");
        for (const part of parts) {
            sum.update(`${String(part.length)}:`).update(part);
        }
        return sum.digest("base64url");
    };
    const dir = join(root, "vue", hash(identity));
    dropStale(join(root, "vue"));
    const packs = packsOf(dir);
    const read = packs.map(readPack);
    const used: Entries = new Map();
    const added: Entries = new Map();
    const write = (entries: Entries): void => {
        try {
            mkdirSync(dir, { recursive: true });
            writeFileAtomicSync(join(dir, `${randomUUID()}${PACK}`), zstdCompressSync(JSON.stringify(Object.fromEntries(entries))));
        } catch {
            // a full disk or a read-only home: the next run generates them again
        }
    };
    const flush = (): void => {
        if (added.size > 0) {
            write(added);
            for (const [key, code] of added) {
                used.set(key, code);
            }
            added.clear();
        }
    };
    return {
        get: (fileName, content) => {
            const key = hash(fileName, content);
            const found = read.findLast((pack) => pack.has(key))?.get(key);
            if (found !== undefined) {
                used.set(key, found);
            }
            return found;
        },
        put: (fileName, content, code) => {
            added.set(hash(fileName, content), code);
            if (added.size >= BATCH) {
                flush();
            }
        },
        close: () => {
            flush();
            if (packs.length < MAX_PACKS) {
                return;
            }
            write(new Map([...read.slice(-MAX_PACKS / 2).flatMap((pack) => [...pack]), ...used]));
            for (const pack of packs) {
                rmSync(pack, { force: true });
            }
        },
    };
};
