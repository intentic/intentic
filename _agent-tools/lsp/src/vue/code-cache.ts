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
//
// Binary pack format (`IVC1` + [uint32 keyLen][uint8 extLen][uint32 textLen][key][ext][text]... under zstd) avoids
// JSON-parsing 30+ MB of escaped code strings on startup and decodes each entry's UTF-8 text lazily on hit.

const MAX_PACKS = 16;
// How many components a first run generates before it writes them down: one stopped halfway leaves the next the rest.
const BATCH = 300;
const PACK = ".pack";
const MAGIC = Buffer.from("IVC1");
const HEADER_BYTES = 9;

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

interface RawEntry {
    readonly extension: string;
    readonly textBuf: Buffer;
}

type Entries = Map<string, RawEntry>;

const isCode = (value: JsonValue | undefined): value is { text: string; extension: string } =>
    isObject(value) && typeof value["text"] === "string" && typeof value["extension"] === "string";

const encodePack = (entries: Entries): Buffer => {
    const chunks: Buffer[] = [MAGIC];
    for (const [key, { extension, textBuf }] of entries) {
        const keyBuf = Buffer.from(key, "utf8");
        const extBuf = Buffer.from(extension, "utf8");
        const header = Buffer.allocUnsafe(HEADER_BYTES);
        header.writeUInt32LE(keyBuf.length, 0);
        header.writeUInt8(extBuf.length, 4);
        header.writeUInt32LE(textBuf.length, 5);
        chunks.push(header, keyBuf, extBuf, textBuf);
    }
    return zstdCompressSync(Buffer.concat(chunks));
};

const readBinaryPack = (raw: Buffer, target: Entries, recent?: Entries): void => {
    let offset = MAGIC.length;
    while (offset + HEADER_BYTES <= raw.length) {
        const keyLen = raw.readUInt32LE(offset);
        const extLen = raw.readUInt8(offset + 4);
        const textLen = raw.readUInt32LE(offset + 5);
        offset += HEADER_BYTES;
        if (offset + keyLen + extLen + textLen > raw.length) {
            break;
        }
        const key = raw.toString("utf8", offset, offset + keyLen);
        offset += keyLen;
        const extension = raw.toString("utf8", offset, offset + extLen);
        offset += extLen;
        const textBuf = raw.subarray(offset, offset + textLen);
        offset += textLen;
        const entry: RawEntry = { extension, textBuf };
        target.set(key, entry);
        recent?.set(key, entry);
    }
};

const readLegacyPack = (raw: Buffer, target: Entries, recent?: Entries): void => {
    const pack = parseJsonOr(raw.toString("utf8"), undefined);
    if (!isObject(pack)) {
        return;
    }
    for (const [key, value] of Object.entries(pack)) {
        if (!isCode(value)) {
            continue;
        }
        const entry: RawEntry = { extension: value.extension, textBuf: Buffer.from(value.text, "utf8") };
        target.set(key, entry);
        recent?.set(key, entry);
    }
};

const readPackInto = (path: string, target: Entries, recent?: Entries): void => {
    try {
        const raw = zstdDecompressSync(readFileSync(path));
        if (raw.length >= MAGIC.length && raw.subarray(0, MAGIC.length).equals(MAGIC)) {
            readBinaryPack(raw, target, recent);
        } else if (raw[0] === 0x7b) {
            // Legacy JSON packs still on disk: read seamlessly and fold into binary on the next compaction.
            readLegacyPack(raw, target, recent);
        }
    } catch {
        // folded into another by a run that finished meanwhile, or cut short: its components are generated again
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
    const index: Entries = new Map();
    const compacting = packs.length >= MAX_PACKS;
    const recent: Entries | undefined = compacting ? new Map() : undefined;
    const recentFrom = packs.length - MAX_PACKS / 2;
    for (const [i, pack] of packs.entries()) {
        readPackInto(pack, index, i >= recentFrom ? recent : undefined);
    }
    const used: Entries = new Map();
    const added: Entries = new Map();
    const write = (entries: Entries): void => {
        try {
            mkdirSync(dir, { recursive: true });
            writeFileAtomicSync(join(dir, `${randomUUID()}${PACK}`), encodePack(entries));
        } catch {
            // a full disk or a read-only home: the next run generates them again
        }
    };
    const flush = (): void => {
        if (added.size > 0) {
            write(added);
            for (const [key, entry] of added) {
                used.set(key, entry);
            }
            added.clear();
        }
    };
    return {
        get: (fileName, content) => {
            const key = hash(fileName, content);
            const found = index.get(key);
            if (found === undefined) {
                return undefined;
            }
            used.set(key, found);
            return { text: found.textBuf.toString("utf8"), extension: found.extension };
        },
        put: (fileName, content, code) => {
            const key = hash(fileName, content);
            const entry: RawEntry = { extension: code.extension, textBuf: Buffer.from(code.text, "utf8") };
            index.set(key, entry);
            added.set(key, entry);
            if (added.size >= BATCH) {
                flush();
            }
        },
        close: () => {
            flush();
            if (!compacting) {
                return;
            }
            write(new Map([...(recent ?? []), ...used]));
            for (const pack of packs) {
                rmSync(pack, { force: true });
            }
        },
    };
};
