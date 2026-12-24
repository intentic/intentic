import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { pathExists } from "@intentic/base/fs";
import { commonDirOf, gitDirOf } from "./git-dir.js";

// EVERY REF UNDER A PREFIX, OFF THE FILES GIT KEEPS THEM IN (2026-12-22), where head-files.ts reads one named ref. The
// readers that want all of a repository's agent branches, or every tip it knows, asked `git for-each-ref` once per
// repository: 18,700 processes in a day for the rosters alone, for a dozen small files each. A ref's loose file wins
// over its line in packed-refs, as git has it. The loose files are read first: git writes packed-refs
// before it drops the loose file it packed, so a pack that runs between the two reads is seen whole.
//
// Unlike a single lookup, a listing says what is absent too. So anything it cannot read as git would (a reftable
// store, a loose file that is no plain sha and names a ref outside the listing) answers undefined whole, and the caller
// asks git.

const OBJECT_NAME = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SYMBOLIC = /^ref:\s*(refs\/\S+)$/;

export interface RefListing {
    // The sha a full ref name (`refs/heads/…`) under one of the listed prefixes names, or undefined where none does.
    readonly get: (name: string) => string | undefined;
    // Every ref under the prefixes with its sha, in no order.
    readonly entries: () => IterableIterator<readonly [string, string]>;
}

interface Packed {
    readonly identity: string;
    readonly refs: ReadonlyMap<string, string>;
}

// Repositories whose packed-refs are kept parsed, least recently read first out.
const PACKED_KEPT = 64;
const packedReads = new Map<string, Packed>();

const NO_REFS: ReadonlyMap<string, string> = new Map();

const NEWLINE = 0x0a;
const SPACE = 0x20;

// Each name and sha is read out of the bytes on its own: cut from the file's text, one that a caller keeps would hold all
// of it (see packedRef in head-files.ts).
const parsePacked = (packed: Buffer): ReadonlyMap<string, string> => {
    const refs = new Map<string, string>();
    let start = 0;
    while (start < packed.length) {
        const newline = packed.indexOf(NEWLINE, start);
        const end = newline === -1 ? packed.length : newline;
        // `#` heads the file and `^` is the commit an annotated tag above it peels to.
        const gap = packed.indexOf(SPACE, start);
        const sha = gap === -1 || gap > end ? "" : packed.toString("latin1", start, gap);
        if (OBJECT_NAME.test(sha)) {
            refs.set(packed.toString("utf8", gap + 1, end), sha);
        }
        start = end + 1;
    }
    return refs;
};

// packed-refs parsed once per file: git replaces it by rename, never in place. Its identity is taken before the read, so
// a file replaced in between is kept under the older identity and read again on the next ask.
const packedIn = async (commonDir: string): Promise<ReadonlyMap<string, string>> => {
    const path = join(commonDir, "packed-refs");
    const stats = await stat(path, { bigint: true }).catch(undefinedIfMissing);
    if (stats === undefined) {
        packedReads.delete(path);
        return NO_REFS;
    }
    const identity = `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}`;
    const held = packedReads.get(path);
    const kept = held?.identity === identity ? held : { identity, refs: parsePacked((await readFile(path).catch(undefinedIfMissing)) ?? Buffer.alloc(0)) };
    packedReads.delete(path);
    packedReads.set(path, kept);
    for (const oldest of packedReads.keys()) {
        if (packedReads.size <= PACKED_KEPT) {
            break;
        }
        packedReads.delete(oldest);
    }
    return kept.refs;
};

// The loose refs at or under `dir` (a ref name without its trailing slash), each file's text as it stands.
const looseUnder = async (commonDir: string, dir: string, found: Map<string, string>): Promise<void> => {
    const entries = (await readdir(join(commonDir, dir), { withFileTypes: true }).catch(undefinedIfMissing)) ?? [];
    await Promise.all(
        entries.map(async (entry) => {
            const name = `${dir}/${entry.name}`;
            if (entry.isDirectory()) {
                await looseUnder(commonDir, name, found);
            } else if (!entry.name.endsWith(".lock")) {
                // Gone since it was listed: packed meanwhile, which the read of packed-refs after this one sees, or deleted.
                const text = await readFile(join(commonDir, name), "utf8").catch(undefinedIfMissing);
                if (text !== undefined) {
                    found.set(name, text.trim());
                }
            }
        }),
    );
};

/** Every ref under `prefixes` (`refs/heads/agent/`, each ending in a slash) of the repository `checkout` belongs to, or
 *  undefined where git must say (see above). */
export const refsFromFiles = async (checkout: string, prefixes: readonly string[]): Promise<RefListing | undefined> => {
    const gitDir = await gitDirOf(checkout);
    if (gitDir === undefined) {
        return undefined;
    }
    const commonDir = await commonDirOf(gitDir);
    if (await pathExists(join(commonDir, "reftable"))) {
        return undefined;
    }
    const loose = new Map<string, string>();
    await Promise.all(prefixes.map((prefix) => looseUnder(commonDir, prefix.replace(/\/$/, ""), loose)));
    const packed = await packedIn(commonDir);
    for (const [name, text] of loose) {
        if (OBJECT_NAME.test(text)) {
            continue;
        }
        // One step, as `refs/remotes/origin/HEAD` takes: a chain, or a target this did not list, is git's to follow.
        const target = SYMBOLIC.exec(text)?.[1];
        const named = target === undefined ? undefined : (loose.get(target) ?? packed.get(target));
        if (target === undefined || !prefixes.some((prefix) => target.startsWith(prefix)) || (named !== undefined && !OBJECT_NAME.test(named))) {
            return undefined;
        }
        // A symbolic ref to a branch that is gone names nothing, and git lists it as nothing.
        if (named === undefined) {
            loose.delete(name);
        } else {
            loose.set(name, named);
        }
    }
    const listed = (name: string): boolean => prefixes.some((prefix) => name.startsWith(prefix));
    return {
        get: (name) => (listed(name) ? (loose.get(name) ?? packed.get(name)) : undefined),
        *entries() {
            yield* loose;
            for (const entry of packed) {
                if (!loose.has(entry[0]) && listed(entry[0])) {
                    yield entry;
                }
            }
        },
    };
};
