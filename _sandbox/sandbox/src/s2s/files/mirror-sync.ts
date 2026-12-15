import { mkdir, rm, rmdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { S2S_MIRROR_BYTES_MAX, type S2sFileEntry, type S2sFilesList, type S2sMirrorStatus } from "@intentic/sandbox-contract/schemas/s2s";
import { opt } from "../../opt.js";
import type { CallContact } from "../calls/call-client.js";
import type { ContactRow } from "../contacts/contacts-store.js";
import { sha256OfFile } from "./files-listing.js";
import { fetchFiles } from "./mirror-fetch.js";
import type { MirrorRecord, WrittenFile } from "./mirror-store.js";
import { dropFile, MIRRORS_DIR, mirroredPath, mirrorsHome, mirrorsHomeIsReal, nestedPath, pruneFolders, realFolder, sameAsWritten, STAGING_DIR, walkMirror, writtenOf } from "./mirror-tree.js";

/* ONE MIRROR'S SYNC (2026-12-14), the mirroring side: makes `refs/mirrors/<dir>/` hold what the sharing sandbox lists,
 * and nothing else. The listing is the truth; this side's record (mirror-store.ts) says only which files this side wrote
 * and with what, so every file in the folder is one of:
 * - as listed: kept, never fetched again;
 * - this side's, unchanged since it wrote it, but listed with other bytes or not listed at all: replaced, or removed;
 * - anything else (changed here, never written by this side, a link): moved to the trash, and counted as `reverted`,
 *   since a mirror is read-only and its changes go to the sharing sandbox by `change_files`.
 * Then whatever is missing is fetched (mirror-fetch.ts). A 403 means that sandbox no longer lets this one read: the
 * mirror is emptied the same way (its own files removed, anything else to the trash) and the record says `refused`.
 * Any other failure leaves the mirror as it was. */

export interface MirrorSyncDeps {
    readonly root: string;
    readonly call: CallContact;
    readonly trash: (abs: string, rel: string) => Promise<string | undefined>;
    readonly now: () => number;
}

export interface SyncAsk {
    readonly row: ContactRow;
    // The mirror's folder name under refs/mirrors.
    readonly dir: string;
    readonly held: MirrorRecord | undefined;
}

// What a sync came to: the record to keep, and whether something moved over there meanwhile, so another sync is due.
export interface Synced {
    readonly record: MirrorRecord;
    readonly again: boolean;
}

const mirrorRel = (dir: string): string => `${MIRRORS_DIR}/${dir}`;

// The record's totals as the status shows them.
const totals = (files: Readonly<Record<string, WrittenFile>>): Pick<S2sMirrorStatus, "files" | "bytes"> => {
    const all = Object.values(files);
    return { files: all.length, bytes: all.reduce((sum, file) => sum + file.size, 0) };
};

/**
 * The record of a mirror that stays as it was, with why it was not synced. It carries the grant it was tried under, so
 * the mirrors weigh it as tried (mirrors.ts) rather than trying it again at every move of the contacts.
 */
export const stalled = (row: ContactRow, held: MirrorRecord | undefined, state: S2sMirrorStatus["state"], error: string): MirrorRecord => {
    const files = held?.files ?? {};
    return {
        contact: row.id,
        ...opt("grant", row.theirGrants?.files),
        files,
        status: { state, ...opt("dir", held?.status.dir), ...totals(files), ...opt("syncedAt", held?.status.syncedAt), error: error.slice(0, 500) },
    };
};

// A listing this side can mirror as it is, or why not: each path canonical, none under another, within the byte cap.
const unusable = (list: S2sFilesList): { readonly state: "too-large" | "failed"; readonly error: string } | undefined => {
    if (list.truncated) {
        return { state: "too-large", error: "it shares more files than one listing carries" };
    }
    const bytes = list.files.reduce((sum, file) => sum + file.size, 0);
    if (bytes > S2S_MIRROR_BYTES_MAX) {
        return { state: "too-large", error: `it shares ${bytes} bytes, more than a mirror holds (${S2S_MIRROR_BYTES_MAX})` };
    }
    const paths = new Set(list.files.map((file) => file.path));
    if (paths.size !== list.files.length) {
        return { state: "failed", error: "it listed a file twice" };
    }
    const odd = list.files.find((file) => !mirroredPath(file.path))?.path ?? nestedPath(paths);
    return odd === undefined ? undefined : { state: "failed", error: `it listed a path a mirror cannot hold: ${odd}` };
};

// What the folder holds against what should be in it, after its strays are moved aside.
interface Converged {
    // Files as listed, and this side's own still awaiting their new bytes: what the record keeps either way.
    readonly files: Map<string, WrittenFile>;
    readonly fetch: S2sFileEntry[];
    readonly dirs: readonly string[];
}

// Moves aside what does not belong, counting it.
interface Aside {
    readonly put: (path: string) => Promise<void>;
    readonly count: () => number;
}

const asideIn = (deps: MirrorSyncDeps, rel: string): Aside => {
    let reverted = 0;
    return {
        // "" is the mirror's folder itself, when it is not one (a link where it should be).
        put: async (path) => {
            await deps.trash(join(deps.root, rel, path), path === "" ? rel : `${rel}/${path}`);
            reverted += 1;
        },
        count: () => reverted,
    };
};

// Brings the folder to `want` as far as it can without fetching, and answers what is left to fetch.
const converge = async (deps: MirrorSyncDeps, rel: string, want: ReadonlyMap<string, S2sFileEntry>, known: Readonly<Record<string, WrittenFile>>, aside: Aside): Promise<Converged> => {
    const abs = join(deps.root, rel);
    const tree = await walkMirror(abs);
    const blocking = tree.dirs.filter((dir) => want.has(dir) && !tree.dirs.some((outer) => outer !== dir && dir.startsWith(`${outer}/`) && want.has(outer)));
    for (const path of [...tree.odd, ...blocking]) {
        await aside.put(path);
    }
    const files = new Map<string, WrittenFile>();
    for (const [path, stats] of tree.files) {
        if (blocking.some((dir) => path.startsWith(`${dir}/`))) {
            continue;
        }
        const wanted = want.get(path);
        const written = known[path];
        const sha256 = sameAsWritten(written, stats) ? written.sha256 : await sha256OfFile(join(abs, path));
        if (wanted?.sha256 === sha256 || (wanted !== undefined && written?.sha256 === sha256)) {
            // As listed; or this side's own, which its fetch replaces in one rename.
            files.set(path, writtenOf(sha256, stats));
        } else if (written?.sha256 === sha256) {
            await dropFile(join(abs, path));
        } else {
            await aside.put(path);
        }
    }
    const fetch = [...want.values()].filter((entry) => files.get(entry.path)?.sha256 !== entry.sha256);
    return { files, fetch, dirs: tree.dirs };
};

// A fresh staging folder for this contact's large files, inside no mirror.
const stagingFor = async (root: string, contact: string): Promise<string> => {
    // A real folder, so clearing this contact's part never follows a link out of the workspace.
    await realFolder(root, STAGING_DIR, async (path) => {
        throw new Error(`${path} is not a folder here, so no large file is fetched`);
    });
    const staging = join(root, STAGING_DIR, encodeURIComponent(contact));
    await rm(staging, { recursive: true, force: true });
    await mkdir(staging, { recursive: true });
    return staging;
};

// Fills the converged folder with what it lacks.
const fill = async (deps: MirrorSyncDeps, ask: SyncAsk, rel: string, converged: Converged, aside: Aside) => {
    const abs = join(deps.root, rel);
    const staging = await stagingFor(deps.root, ask.row.id);
    try {
        return await fetchFiles(
            {
                read: (reads) => deps.call(ask.row, "files.read", { reads: [...reads] }),
                place: async (path) => {
                    const folder = dirname(path);
                    await realFolder(abs, folder === "." ? "" : folder, aside.put);
                    return join(abs, path);
                },
                staging,
            },
            converged.fetch,
        );
    } finally {
        await rm(staging, { recursive: true, force: true });
    }
};

const statusOf = (record: Pick<MirrorRecord, "files">, base: Omit<S2sMirrorStatus, "files" | "bytes">, reverted: number): S2sMirrorStatus => ({
    ...base,
    ...totals(record.files),
    ...opt("reverted", reverted > 0 ? reverted : undefined),
});

// Makes the folder hold the listing.
const mirrorList = async (deps: MirrorSyncDeps, ask: SyncAsk, list: S2sFilesList, asked: number): Promise<Synced> => {
    const rel = mirrorRel(ask.dir);
    await mirrorsHome(deps.root);
    const aside = asideIn(deps, rel);
    await realFolder(join(deps.root, MIRRORS_DIR), ask.dir, async () => aside.put(""));
    const want = new Map(list.files.map((entry) => [entry.path, entry]));
    const converged = await converge(deps, rel, want, ask.held?.files ?? {}, aside);
    const fetched = await fill(deps, ask, rel, converged, aside);
    await pruneFolders(join(deps.root, rel), converged.dirs);
    const files = Object.fromEntries([...converged.files, ...fetched.written]);
    const grant = ask.row.theirGrants?.files;
    const base: Omit<S2sMirrorStatus, "files" | "bytes"> =
        fetched.failed !== undefined
            ? { state: "unreachable", dir: rel, ...opt("syncedAt", ask.held?.status.syncedAt), error: fetched.failed.slice(0, 500) }
            : fetched.moved
              ? { state: "syncing", dir: rel, ...opt("syncedAt", ask.held?.status.syncedAt) }
              : { state: "synced", dir: rel, syncedAt: asked };
    return { record: { contact: ask.row.id, ...opt("grant", grant), files, status: statusOf({ files }, base, aside.count()) }, again: fetched.moved };
};

/**
 * Empties a mirror: this side's own unchanged files removed, anything else moved to the trash, then its folders. Answers
 * how many went to the trash.
 */
export const clearMirror = async (deps: MirrorSyncDeps, dir: string, known: Readonly<Record<string, WrittenFile>>): Promise<number> => {
    // Through a link where refs/mirrors should be, the walk would reach outside the workspace: nothing there is a mirror.
    if (!(await mirrorsHomeIsReal(deps.root))) {
        return 0;
    }
    const rel = mirrorRel(dir);
    const aside = asideIn(deps, rel);
    const converged = await converge(deps, rel, new Map(), known, aside);
    await pruneFolders(join(deps.root, rel), converged.dirs);
    // allow(silent-catch): a folder still holding what could not be moved (or already gone) is left as it is
    await rmdir(join(deps.root, rel)).catch(() => undefined);
    return aside.count();
};

/** Syncs one contact's mirror with what it shares now; never throws for what the contact answers. */
export const syncMirror = async (deps: MirrorSyncDeps, ask: SyncAsk): Promise<Synced> => {
    const asked = deps.now();
    const listed = await deps.call(ask.row, "files.list", {});
    if (!listed.ok && listed.status === 403) {
        const reverted = await clearMirror(deps, ask.dir, ask.held?.files ?? {});
        const status = statusOf({ files: {} }, { state: "refused", error: listed.message.slice(0, 500) }, reverted);
        return { record: { contact: ask.row.id, ...opt("grant", ask.row.theirGrants?.files), files: {}, status }, again: false };
    }
    if (!listed.ok) {
        return { record: stalled(ask.row, ask.held, "unreachable", listed.message), again: false };
    }
    const problem = unusable(listed.value);
    if (problem !== undefined) {
        return { record: stalled(ask.row, ask.held, problem.state, problem.error), again: false };
    }
    return mirrorList(deps, ask, listed.value, asked);
};
