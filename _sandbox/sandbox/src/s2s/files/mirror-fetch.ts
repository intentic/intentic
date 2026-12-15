import { createHash, randomUUID } from "node:crypto";
import { lstat, open, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "@intentic/base/fs";
import { S2S_FILES_BYTES_MAX, S2S_FILES_READS_MAX, type S2sFileEntry, type S2sFileReadAnswer } from "@intentic/sandbox-contract/schemas/s2s";
import type { CallResult } from "../calls/call-client.js";
import type { WrittenFile } from "./mirror-store.js";
import { writtenOf } from "./mirror-tree.js";
import { sha256Of } from "./files-write.js";

/* FETCHING A MIRROR'S FILES (2026-12-14), the mirroring side: the files a sync found missing or out of date, read from
 * the sharing sandbox (`files.read`) and written into the mirror only once their bytes hash to what its listing said.
 * Small files go many to a call, up to one answer's bytes; a larger one goes a part at a time into a staging file, hashed
 * as it comes, and moves into place whole. A file that changed over there since it was listed is left for the next sync
 * (`moved`); a sandbox that stops answering ends the fetch, keeping what was already written (`failed`). */

export interface FetchDeps {
    readonly read: (reads: readonly { readonly path: string; readonly offset?: number; readonly length?: number }[]) => Promise<CallResult<"files.read">>;
    // Where a listed path is written: its folders made real first (mirror-tree.ts realFolder).
    readonly place: (path: string) => Promise<string>;
    // An empty folder for staging large files, on the mirror's disk.
    readonly staging: string;
}

export interface Fetched {
    readonly written: Map<string, WrittenFile>;
    // Some file changed over there while it was fetched: a sync again catches it.
    moved: boolean;
    failed?: string;
}

type Step = "written" | "moved" | "partial";

const protocol = (why: string): Error => new Error(`the sharing sandbox answered a read wrongly: ${why}`);

// One small file's answer, written when it holds the whole file as listed.
const takeWhole = async (deps: FetchDeps, entry: S2sFileEntry, answer: S2sFileReadAnswer | undefined, fetched: Fetched): Promise<Step> => {
    if (answer === undefined) {
        return "partial";
    }
    if (answer.path !== entry.path) {
        throw protocol(`${answer.path} where ${entry.path} was asked`);
    }
    if (!answer.present || answer.sha256 !== entry.sha256) {
        return "moved";
    }
    const bytes = Buffer.from(answer.data, "base64");
    if (answer.offset !== 0 || bytes.length !== answer.size) {
        return "partial";
    }
    if (sha256Of(bytes) !== entry.sha256) {
        return "moved";
    }
    const abs = await deps.place(entry.path);
    await writeFileAtomic(abs, bytes);
    fetched.written.set(entry.path, writtenOf(entry.sha256, await lstat(abs)));
    return "written";
};

// The small files in batches of one answer's worth: those an answer could not hold whole are handed back.
const fetchSmall = async (deps: FetchDeps, entries: readonly S2sFileEntry[], fetched: Fetched): Promise<S2sFileEntry[]> => {
    const large: S2sFileEntry[] = [];
    let at = 0;
    while (at < entries.length && fetched.failed === undefined) {
        let bytes = 0;
        let end = at;
        while (end < entries.length && end - at < S2S_FILES_READS_MAX && (end === at || bytes + (entries[end]?.size ?? 0) <= S2S_FILES_BYTES_MAX)) {
            bytes += entries[end]?.size ?? 0;
            end += 1;
        }
        const batch = entries.slice(at, end);
        const answer = await deps.read(batch.map((entry) => ({ path: entry.path })));
        if (!answer.ok) {
            fetched.failed = answer.message;
            break;
        }
        for (const [index, entry] of batch.entries()) {
            const step = await takeWhole(deps, entry, answer.value.files[index], fetched);
            if (step === "moved") {
                fetched.moved = true;
            } else if (step === "partial") {
                large.push(entry);
            }
        }
        at = end;
    }
    return large;
};

// One part of a large file, appended to the staging file; answers how far it got, or why it stopped.
const takePart = (entry: S2sFileEntry, offset: number, answer: S2sFileReadAnswer | undefined): Buffer | "moved" => {
    if (answer === undefined || answer.path !== entry.path) {
        throw protocol(`no part of ${entry.path} at ${offset}`);
    }
    if (!answer.present || answer.sha256 !== entry.sha256 || answer.size !== entry.size) {
        return "moved";
    }
    const bytes = Buffer.from(answer.data, "base64");
    if (answer.offset !== offset || (bytes.length === 0 && offset < entry.size)) {
        throw protocol(`${entry.path} answered from ${answer.offset} with ${bytes.length} bytes where ${offset} was asked`);
    }
    return bytes;
};

// A large file a part at a time into staging, hashed as it comes, moved into place whole once it matches.
const fetchLarge = async (deps: FetchDeps, entry: S2sFileEntry, fetched: Fetched): Promise<void> => {
    const staged = join(deps.staging, randomUUID());
    const hash = createHash("sha256");
    const handle = await open(staged, "wx");
    try {
        let offset = 0;
        while (offset < entry.size) {
            const answer = await deps.read([{ path: entry.path, offset, length: S2S_FILES_BYTES_MAX }]);
            if (!answer.ok) {
                fetched.failed = answer.message;
                return;
            }
            const part = takePart(entry, offset, answer.value.files[0]);
            if (part === "moved") {
                fetched.moved = true;
                return;
            }
            await handle.write(part);
            hash.update(part);
            offset += part.length;
        }
        await handle.close();
        if (offset !== entry.size || hash.digest("hex") !== entry.sha256) {
            fetched.moved = true;
            return;
        }
        const abs = await deps.place(entry.path);
        await rename(staged, abs);
        fetched.written.set(entry.path, writtenOf(entry.sha256, await lstat(abs)));
    } finally {
        // allow(silent-catch): closed already on the way that finished; a second close has nothing left to report
        await handle.close().catch(() => undefined);
        await rm(staged, { force: true });
    }
};

/** Fetches `entries` into the mirror; answers what was written, and whether anything moved or the fetch failed. */
export const fetchFiles = async (deps: FetchDeps, entries: readonly S2sFileEntry[]): Promise<Fetched> => {
    const fetched: Fetched = { written: new Map(), moved: false };
    const small = entries.filter((entry) => entry.size <= S2S_FILES_BYTES_MAX);
    const large = [...entries.filter((entry) => entry.size > S2S_FILES_BYTES_MAX), ...(await fetchSmall(deps, small, fetched))];
    for (const entry of large) {
        if (fetched.failed !== undefined) {
            break;
        }
        await fetchLarge(deps, entry, fetched);
    }
    return fetched;
};
