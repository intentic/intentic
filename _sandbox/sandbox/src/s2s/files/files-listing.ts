import { createHash } from "node:crypto";
import { createReadStream, type Stats } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { mapPool } from "@intentic/base/async";
import { undefinedIfMissing } from "@intentic/base/errors";
import { S2S_FILES_LIST_MAX, type S2sFileEntry } from "@intentic/sandbox-contract/schemas/s2s";
import { listFiles } from "@intentic/text-search";
import { landsInside } from "./files-reach.js";

/* THE FILES A CONTACT MAY READ, listed with what each holds (2026-12-14): the walk this sandbox's own search box walks
 * (@intentic/text-search listFiles: ignored folders, the reference shelf and the sandbox's own state left out), over the
 * contact's folders only, then each path kept when it is a regular file whose folder really lies inside them (a
 * symlinked folder leading elsewhere is walked by name but dropped here). A symlink itself is never shared.
 *
 * Each file is hashed once per version: the hash is kept beside the stat that produced it (device, inode, size, both
 * times), and a file whose stat moved is hashed again. A file that changed while it was hashed is hashed but not kept. */

const HASH_KEPT_MAX = 200_000;
const HASHING_AT_ONCE = 8;

export const sha256OfFile = (abs: string): Promise<string> =>
    new Promise((resolve, reject) => {
        const hash = createHash("sha256");
        createReadStream(abs)
            .on("data", (chunk) => hash.update(chunk))
            .on("error", reject)
            .on("end", () => resolve(hash.digest("hex")));
    });

const sameVersion = (left: Stats, right: Stats): boolean =>
    left.dev === right.dev && left.ino === right.ino && left.size === right.size && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;

export interface FileHashes {
    // The file's SHA-256 for the version `stats` describes, hashed now unless that version was hashed before.
    readonly of: (abs: string, stats: Stats) => Promise<string>;
}

export const fileHashes = (): FileHashes => {
    const kept = new Map<string, { readonly stats: Stats; readonly sha256: string }>();
    return {
        of: async (abs, stats) => {
            const held = kept.get(abs);
            if (held !== undefined && sameVersion(held.stats, stats)) {
                return held.sha256;
            }
            const sha256 = await sha256OfFile(abs);
            const after = await lstat(abs).catch(undefinedIfMissing);
            if (after !== undefined && sameVersion(after, stats)) {
                if (kept.size >= HASH_KEPT_MAX) {
                    kept.clear();
                }
                kept.set(abs, { stats: after, sha256 });
            }
            return sha256;
        },
    };
};

export interface SharedListing {
    readonly files: readonly S2sFileEntry[];
    readonly truncated: boolean;
}

export interface ListingDeps {
    readonly root: string;
    readonly rgPath: string | undefined;
    readonly hashes: FileHashes;
}

/** Every file under `folders` the contact may read, by path, with its size and hash. */
export const listShared = async (deps: ListingDeps, folders: readonly string[], signal?: AbortSignal): Promise<SharedListing> => {
    if (folders.length === 0) {
        return { files: [], truncated: false };
    }
    // One past the cap, so a folder holding exactly the cap is not called truncated.
    const listed = await listFiles({ root: deps.root, paths: folders, rgPath: deps.rgPath, signal }, S2S_FILES_LIST_MAX + 1);
    const truncated = listed.paths.length > S2S_FILES_LIST_MAX;
    const realRoot = await realpath(deps.root);
    // Where each folder really is, root-relative, asked once per folder; undefined when it is gone.
    const realFolders = new Map<string, Promise<string | undefined>>();
    const insideReally = async (path: string): Promise<boolean> => {
        const folder = dirname(path);
        let real = realFolders.get(folder);
        if (real === undefined) {
            real = realpath(join(deps.root, folder)).then(
                (found) => relative(realRoot, found),
                () => undefined,
            );
            realFolders.set(folder, real);
        }
        const realFolder = await real;
        return realFolder !== undefined && landsInside(join(realFolder, basename(path)), folders);
    };
    const found = new Map<string, S2sFileEntry>();
    await mapPool(listed.paths.slice(0, S2S_FILES_LIST_MAX), HASHING_AT_ONCE, async (path) => {
        const abs = join(deps.root, path);
        const stats = await lstat(abs).catch(undefinedIfMissing);
        if (stats === undefined || !stats.isFile() || !(await insideReally(path))) {
            return;
        }
        // allow(silent-catch): a file gone or unreadable between the walk and its hash is left out of this listing; the next one has it.
        const sha256 = await deps.hashes.of(abs, stats).catch(() => undefined);
        if (sha256 !== undefined) {
            found.set(path, { path, size: stats.size, sha256 });
        }
    });
    return { files: [...found.values()].toSorted((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0)), truncated };
};
