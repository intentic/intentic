import type { Dirent } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { mapPool, unlessAborted, within } from "@intentic/base/async";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { FIND_HITS_MAX, FIND_MS, type FindFiles, type FoundFile, type FoundFiles } from "@intentic/sandbox-contract/schemas/computer-files";
import { type Fence, fenceOf } from "../../policy.js";
import { entryAt, isHiddenName, placeUnder } from "./entries.js";
import { placesIn } from "./places.js";

/* A FILE FOUND BY ITS NAME (schemas/computer-files.ts), under every folder this device allows. The walk goes outwards a
   level at a time, from the usual places first, so what a person keeps where people keep things is met before the time
   is up. It follows no link, so it neither leaves the allowed folders nor walks one twice; it never opens a protected
   place, and it passes by what nobody files anything in: hidden folders, caches, dependencies, a repository's insides. */

const FOLDERS_AT_ONCE = 24;
// Matches kept to rank before the walk stops: a query of one letter matches half the disk.
const MATCHED_MAX = 4000;

const PASSED_BY: ReadonlySet<string> = new Set([
    "node_modules",
    "bower_components",
    "__pycache__",
    "site-packages",
    "cache",
    "caches",
    "code cache",
    "gpucache",
    "lost+found",
    "$recycle.bin",
    "system volume information",
]);
// Kernel and device trees, reached only where the owner allows the whole of `/`.
const NOT_FILES: ReadonlySet<string> = new Set(process.platform === "linux" ? ["/proc", "/sys", "/dev", "/run"] : []);
// A folder that says itself it holds what a program can make again: the cache directory standard's mark, a Python venv's.
const REMADE: ReadonlySet<string> = new Set(["CACHEDIR.TAG", "pyvenv.cfg"]);

const isAscii = (text: string): boolean => {
    for (let i = 0; i < text.length; i += 1) {
        if (text.charCodeAt(i) >= 128) {
            return false;
        }
    }
    return true;
};

/** A name or a query as they are compared: without case, accents or the ways one letter can be written. */
const folded = (text: string): string =>
    isAscii(text) ? text.toLowerCase() : text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("ł", "l").replaceAll("ß", "ss");

interface NameQuery {
    readonly words: readonly string[];
    readonly phrase: string;
}

const nameQuery = (query: string): NameQuery => {
    const words = folded(query)
        .split(/\s+/)
        .filter((word) => word !== "");
    return { words, phrase: words.join(" ") };
};

/** How well a name answers, 0 where a word is missing: the whole name, how it starts, each word where a word starts, anywhere. */
const nameMatch = (name: string, { words, phrase }: NameQuery): number => {
    if (words.length === 0) {
        return 0;
    }
    const text = folded(name);
    if (!words.every((word) => text.includes(word))) {
        return 0;
    }
    if (text === phrase || text.replace(/\.[^.]+$/, "") === phrase) {
        return 4;
    }
    if (text.startsWith(phrase)) {
        return 3;
    }
    const parts = text.split(/[^\p{L}\p{N}]+/u);
    return words.every((word) => parts.some((part) => part.startsWith(word))) ? 2 : 1;
};

export interface FindLimits {
    readonly ms?: number;
    readonly hits?: number;
    readonly matched?: number;
    // The caller stopped listening, a newer search most likely.
    readonly signal?: AbortSignal | undefined;
}

type Ranked = FoundFile & { readonly rank: number };

// Whether a link in a listing is a folder after all: a OneDrive folder on Windows is told apart from a link only by a look.
const isCloudFolder = async (path: string): Promise<boolean> =>
    // allow(silent-catch): gone since the listing, so not a folder to walk
    process.platform === "win32" &&
    (await lstat(path).then(
        (info) => info.isDirectory(),
        () => false,
    ));

const walks = (path: string, name: string, fence: Fence): boolean =>
    !NOT_FILES.has(path) && !isHiddenName(name, false) && !PASSED_BY.has(name.toLowerCase()) && fence.allows(path);

export const findFiles = async (
    { query }: FindFiles,
    scopes: DeviceScopes,
    { ms = FIND_MS, hits = FIND_HITS_MAX, matched = MATCHED_MAX, signal }: FindLimits = {},
): Promise<FoundFiles> => {
    const asked = nameQuery(query);
    if (asked.words.length === 0) {
        return { hits: [] };
    }
    const fence = await fenceOf(scopes);
    const starts = (await placesIn(fence)).map((place) => place.path);
    const startsSet = new Set(starts);
    const found: Ranked[] = [];
    let over = false;
    const isWindows = process.platform === "win32";

    const visit = async (folder: string, next: string[]): Promise<void> => {
        if (over) {
            return;
        }
        // a folder this account may not read is passed by, as the computer's own search does
        const listed: Dirent[] = await readdir(folder, { withFileTypes: true }).catch(() => []);
        if (!startsSet.has(folder) && listed.some((entry) => REMADE.has(entry.name))) {
            return;
        }
        let folderPlace: string | undefined;
        for (const entry of listed) {
            let path: string | undefined;
            const pathOf = (): string => (path ??= join(folder, entry.name));
            const isFolder = entry.isDirectory() || (isWindows && entry.isSymbolicLink() && (await isCloudFolder(pathOf())));
            if (isFolder) {
                if (isHiddenName(entry.name, false) || PASSED_BY.has(entry.name.toLowerCase()) || !walks(pathOf(), entry.name, fence)) {
                    continue;
                }
                // One of the starts is walked as itself.
                if (!startsSet.has(pathOf())) {
                    next.push(pathOf());
                }
            }
            const rank = nameMatch(entry.name, asked);
            if (rank === 0) {
                continue;
            }
            const hit = await entryAt(pathOf(), fence);
            if (over) {
                return;
            }
            if (hit !== undefined && hit.closed !== true && hit.kind !== "other") {
                folderPlace ??= placeUnder(folder, fence);
                found.push({ ...hit, folder: folderPlace, folderPath: folder, rank });
                over = found.length >= matched;
            }
        }
    };

    const walk = async (level: readonly string[]): Promise<void> => {
        const next: string[] = [];
        await mapPool(level, FOLDERS_AT_ONCE, async (folder) => await visit(folder, next));
        if (next.length > 0 && !over) {
            await walk(next);
        }
    };

    // A folder on a drive that stopped answering is never waited out: the answer is what was found by then.
    const outOfTime = await within(
        unlessAborted(
            walk(starts).then(() => false),
            signal,
            true,
        ),
        ms,
        true,
    );
    const many = over || found.length > hits;
    over = true;
    const best = found.toSorted((a, b) => b.rank - a.rank || (b.modifiedAt ?? 0) - (a.modifiedAt ?? 0)).slice(0, hits);
    return {
        hits: best.map(({ rank: _rank, ...hit }) => hit),
        ...(outOfTime ? { stopped: "time" as const } : many ? { stopped: "many" as const } : {}),
    };
};
