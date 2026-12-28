import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { chmod, type FileHandle, lstat, mkdir, open, readdir, readlink, realpath, rm, rmdir, symlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { isInside } from "@intentic/base/contained";
import { undefinedIfMissing } from "@intentic/base/errors";
import { renameOver, stagingOf, writeAll } from "@intentic/base/fs";
import {
    REFERENCE_SHELF_CHUNK_BYTES,
    REFERENCE_SHELF_FILE_MAX_BYTES,
    REFERENCE_SHELF_MAX_ENTRIES,
    REFERENCE_SHELF_TOTAL_MAX_BYTES,
    type ReferenceShelfEntry,
    type ReferenceShelfList,
} from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { withRegularFile } from "../../store/plain-files/regular-file.js";
import { opt } from "../../opt.js";
import { resolveRealWithin, resolveWithin } from "../../workspace/files/workspace-files-paths.js";

/* THE REFERENCE SHELF BEHIND A SMALL, CONTENT-ONLY DOOR. Repository discovery deliberately excludes /work/refs, so the
   git mirror cannot carry it. These doors list regular files (and portable, internal links) and move bytes in bounded
   pieces. Every read is through a no-follow descriptor rooted at the shelf; every write is staged beside its target,
   checked against the listing the parent merged, and renamed only after its whole digest matches. */

export interface ReferenceShelfRead {
    readonly path: string;
    readonly offset: number;
    readonly length: number;
}

export interface ReferenceShelfPiece {
    readonly bytesBase64: string;
    readonly size: number;
    readonly sha256?: string | undefined;
}

export interface ReferenceShelfWrite {
    readonly transferId: string;
    readonly path: string;
    readonly offset: number;
    readonly bytesBase64: string;
    readonly end?: { readonly size: number; readonly mode: number; readonly sha256: string; readonly expected: ReferenceShelfEntry | null } | undefined;
}

export interface ReferenceShelfDoor {
    readonly listReferenceShelf: () => Promise<ReferenceShelfList>;
    readonly readReferenceShelfFile: (input: ReferenceShelfRead) => Promise<ReferenceShelfPiece>;
    readonly writeReferenceShelfFile: (input: ReferenceShelfWrite) => Promise<{ readonly ok: true }>;
    readonly writeReferenceShelfLink: (input: { readonly path: string; readonly target: string; readonly expected: ReferenceShelfEntry | null }) => Promise<{ readonly ok: true }>;
    readonly removeReferenceShelfEntries: (input: { entries: ReferenceShelfEntry[] }) => Promise<{ readonly ok: true }>;
}

const shelfOf = (workspaceRoot: string): string => join(workspaceRoot, "refs");
const UPLOAD_PREFIX = ".intentic-reference-upload-";
const MAX_ACTIVE_UPLOADS = 32;
const MAX_TREE_DEPTH = 64;
const MAX_DIRECTORIES = 100_000;

const referenceShelfEntryEquals = (a: ReferenceShelfEntry | undefined, b: ReferenceShelfEntry | undefined): boolean => {
    if (a?.kind !== b?.kind) {
        return false;
    }
    if (a === undefined || b === undefined) {
        return a === b;
    }
    return a.kind === "file" && b.kind === "file" ? a.path === b.path && a.size === b.size && a.mode === b.mode && a.sha256 === b.sha256 : a.kind === "symlink" && b.kind === "symlink" && a.path === b.path && a.target === b.target;
};

const pathAt = (root: string, path: string): string => {
    const target = resolveWithin(root, path);
    if (target === undefined || path.includes("\\") || path.includes("\0") || path.split("/").some((part) => part === "" || part === "." || part === "..")) {
        throw new Error(`reference shelf path is not a normalized relative path: ${path}`);
    }
    return target;
};

// Links are data, never traversal instructions. Only a relative target that resolves inside the shelf can travel.
const portableLink = (root: string, path: string, target: string): boolean => {
    if (target === "" || target.startsWith("/") || target.includes("\0")) {
        return false;
    }
    try {
        return isInside(resolve(root), resolve(dirname(pathAt(root, path)), target));
    } catch {
        return false;
    }
};

const rootDirectory = async (root: string, create = false): Promise<string | undefined> => {
    if (create) {
        await mkdir(root, { recursive: true });
    }
    const info = await lstat(root).catch(undefinedIfMissing);
    if (info === undefined) {
        return undefined;
    }
    if (!info.isDirectory()) {
        throw new Error("the workspace's refs entry is not a real directory; its link or file is not followed");
    }
    return await realpath(root);
};

const digest = async (handle: FileHandle): Promise<string> => {
    const hash = createHash("sha256");
    for await (const piece of handle.createReadStream({ autoClose: false })) {
        hash.update(piece);
    }
    return hash.digest("hex");
};

const fileEntry = async (realRoot: string, real: string, path: string): Promise<ReferenceShelfEntry | undefined> =>
    await withRegularFile(real, { follow: false, roots: [realRoot] }, async (handle, info) => {
        if (info.size > REFERENCE_SHELF_FILE_MAX_BYTES) {
            throw new Error(`refs/${path} is over ${REFERENCE_SHELF_FILE_MAX_BYTES / 1024 / 1024} MiB; the reference shelf sync is bounded`);
        }
        return { kind: "file", path, size: info.size, mode: info.mode & 0o111 ? 0o755 : 0o644, sha256: await digest(handle) };
    });

interface ListedEntry {
    readonly entry?: ReferenceShelfEntry | undefined;
    // A directory, socket, device or unsafe link: present, but not a transportable entry.
    readonly other?: boolean;
}

const listedAt = async (root: string, realRoot: string, path: string): Promise<ListedEntry> => {
    const contained = await resolveRealWithin(root, path, { entry: true });
    if (contained === undefined) {
        return { other: true };
    }
    const info = await lstat(contained.real).catch(undefinedIfMissing);
    if (info === undefined) {
        return {};
    }
    if (info.isSymbolicLink()) {
        const target = await readlink(contained.real);
        return portableLink(root, path, target) ? { entry: { kind: "symlink", path, target } } : { other: true };
    }
    if (info.isFile()) {
        const entry = await fileEntry(realRoot, contained.real, path);
        return entry === undefined ? { other: true } : { entry };
    }
    // Keep this lexical check meaningful even when a path was swapped between resolution and lstat.
    if (info.isDirectory() && isInside(realRoot, contained.real)) {
        return { other: true };
    }
    return { other: true };
};

const scanReferenceShelf = async (workspaceRoot: string): Promise<ReferenceShelfList> => {
    const root = shelfOf(workspaceRoot);
    const realRoot = await rootDirectory(root);
    if (realRoot === undefined) {
        return { entries: [], skipped: [] };
    }
    const entries: ReferenceShelfEntry[] = [];
    const skipped: string[] = [];
    let total = 0;
    let directories = 0;
    const walk = async (rel: string, depth: number): Promise<void> => {
        directories += 1;
        if (directories > MAX_DIRECTORIES || depth > MAX_TREE_DEPTH) {
            throw new Error("the reference shelf's directory tree is too large or deep; the sync is bounded");
        }
        const children = await readdir(join(root, rel), { withFileTypes: true });
        for (const child of children) {
            const path = rel === "" ? child.name : `${rel}/${child.name}`;
            if (child.name.startsWith(UPLOAD_PREFIX)) {
                continue;
            }
            if (entries.length + skipped.length >= REFERENCE_SHELF_MAX_ENTRIES) {
                throw new Error(`the reference shelf has over ${REFERENCE_SHELF_MAX_ENTRIES} entries; the sync is bounded`);
            }
            if (child.isDirectory()) {
                await walk(path, depth + 1);
                continue;
            }
            const listed = await listedAt(root, realRoot, path);
            if (listed.entry === undefined) {
                skipped.push(path);
                continue;
            }
            if (listed.entry.kind === "file") {
                total += listed.entry.size;
                if (total > REFERENCE_SHELF_TOTAL_MAX_BYTES) {
                    throw new Error("the reference shelf is over 4 GiB; the sync is bounded");
                }
            }
            entries.push(listed.entry);
        }
    };
    await walk("", 0);
    entries.sort((a, b) => a.path.localeCompare(b.path));
    skipped.sort();
    return { entries, skipped };
};

const readReferenceShelfFile = async (workspaceRoot: string, input: ReferenceShelfRead): Promise<ReferenceShelfPiece> => {
    const root = shelfOf(workspaceRoot);
    const realRoot = await rootDirectory(root);
    if (realRoot === undefined) {
        throw new Error(`this runner holds no refs/${input.path}`);
    }
    const contained = await resolveRealWithin(root, input.path);
    const answer = contained === undefined ? undefined : await withRegularFile(contained.real, { follow: false, roots: [realRoot] }, async (handle, info) => {
        if (info.size > REFERENCE_SHELF_FILE_MAX_BYTES) {
            throw new Error(`refs/${input.path} is too large to serve`);
        }
        if (input.offset > info.size || input.length <= 0) {
            throw new Error(`invalid read range for refs/${input.path}`);
        }
        const want = Math.min(input.length, REFERENCE_SHELF_CHUNK_BYTES, info.size - input.offset);
        const bytes = Buffer.alloc(want);
        const { bytesRead } = want === 0 ? { bytesRead: 0 } : await handle.read(bytes, 0, want, input.offset);
        return { bytesBase64: bytes.subarray(0, bytesRead).toString("base64"), size: info.size, ...opt("sha256", input.offset === 0 ? await digest(handle) : undefined) };
    });
    if (answer === undefined) {
        throw new Error(`this runner holds no regular file at refs/${input.path}`);
    }
    return answer;
};

// Makes the target's parent without following a shelf-root link or an ancestor that resolves outside. The final entry
// itself is deliberately not followed: replacing a link replaces the link, never whatever it names.
const writeTarget = async (root: string, path: string): Promise<{ readonly realRoot: string; readonly target: string }> => {
    const realRoot = await rootDirectory(root, true);
    if (realRoot === undefined) {
        throw new Error("the reference shelf root could not be made");
    }
    const target = pathAt(root, path);
    let existing = dirname(target);
    while ((await lstat(existing).catch(undefinedIfMissing)) === undefined) {
        const parent = dirname(existing);
        if (parent === existing) {
            throw new Error(`no existing parent for refs/${path}`);
        }
        existing = parent;
    }
    const real = await realpath(existing);
    if (!isInside(realRoot, real)) {
        throw new Error(`refs/${path} resolves outside the reference shelf`);
    }
    await mkdir(dirname(target), { recursive: true });
    const contained = await resolveRealWithin(root, path, { entry: true });
    if (contained === undefined) {
        throw new Error(`refs/${path} resolves outside the reference shelf`);
    }
    return { realRoot, target: contained.real };
};

const expectedHere = async (root: string, realRoot: string, path: string, expected: ReferenceShelfEntry | null): Promise<void> => {
    const current = await listedAt(root, realRoot, path);
    if (current.other === true || !referenceShelfEntryEquals(current.entry, expected ?? undefined)) {
        throw new Error(`reference shelf collision at refs/${path}: the destination changed after it was listed`);
    }
};

const removeEmptyParents = async (root: string, target: string): Promise<void> => {
    const realRoot = await rootDirectory(root);
    if (realRoot === undefined) {
        return;
    }
    for (let dir = dirname(target); dir !== realRoot && isInside(realRoot, dir); dir = dirname(dir)) {
        try {
            await rmdir(dir);
        } catch {
            // Not empty (including unrelated work), already gone, or a mount point: leave it alone.
            return;
        }
    }
};

const removeReferenceShelfEntries = async (workspaceRoot: string, entries: readonly ReferenceShelfEntry[]): Promise<void> => {
    const root = shelfOf(workspaceRoot);
    const realRoot = await rootDirectory(root);
    if (realRoot === undefined) {
        if (entries.length > 0) {
            throw new Error("the reference shelf changed after it was listed");
        }
        return;
    }
    for (const expected of entries) {
        await expectedHere(root, realRoot, expected.path, expected);
        const contained = await resolveRealWithin(root, expected.path, { entry: true });
        if (contained === undefined) {
            throw new Error(`refs/${expected.path} resolves outside the reference shelf`);
        }
        await rm(contained.real);
        await removeEmptyParents(root, contained.real);
    }
};

const writeReferenceShelfLink = async (
    workspaceRoot: string,
    input: { readonly path: string; readonly target: string; readonly expected: ReferenceShelfEntry | null },
): Promise<{ readonly ok: true }> => {
    const root = shelfOf(workspaceRoot);
    if (!portableLink(root, input.path, input.target)) {
        throw new Error(`reference shelf link escapes the shelf: refs/${input.path}`);
    }
    const { realRoot, target } = await writeTarget(root, input.path);
    const part = join(dirname(target), `${UPLOAD_PREFIX}${randomBytes(12).toString("hex")}`);
    try {
        await symlink(input.target, part);
        await expectedHere(root, realRoot, input.path, input.expected);
        await renameOver(part, target);
    } finally {
        await rm(part, { force: true });
    }
    return { ok: true };
};

interface Upload {
    readonly root: string;
    readonly realRoot: string;
    readonly path: string;
    readonly target: string;
    readonly part: string;
    readonly handle: FileHandle;
    next: number;
}

const uploads = new Map<string, Upload>();
const uploadKey = (root: string, id: string): string => `${resolve(root)}\0${id}`;

const startUpload = async (root: string, input: ReferenceShelfWrite): Promise<Upload> => {
    if (uploads.size >= MAX_ACTIVE_UPLOADS) {
        throw new Error("too many reference shelf uploads are open");
    }
    const { realRoot, target } = await writeTarget(root, input.path);
    // A staging file is unique per transfer; stagingOf supplies the random suffix, the prefix keeps crash residue out
    // of subsequent shelf listings.
    const staged = stagingOf(join(dirname(target), `${UPLOAD_PREFIX}${input.transferId}`));
    const part = join(dirname(staged), basename(staged));
    const handle = await open(part, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    return { root, realRoot, path: input.path, target, part, handle, next: 0 };
};

const finishUpload = async (upload: Upload, end: NonNullable<ReferenceShelfWrite["end"]>): Promise<void> => {
    if (upload.next !== end.size) {
        throw new Error(`reference shelf upload for refs/${upload.path} has ${upload.next} bytes, expected ${end.size}`);
    }
    await upload.handle.close();
    const actual = await withRegularFile(upload.part, { follow: false, roots: [dirname(upload.part)] }, async (handle) => await digest(handle));
    if (actual !== end.sha256) {
        throw new Error(`reference shelf upload for refs/${upload.path} failed its whole-file digest check`);
    }
    await chmod(upload.part, end.mode & 0o777);
    await expectedHere(upload.root, upload.realRoot, upload.path, end.expected);
    await renameOver(upload.part, upload.target);
};

const writeReferenceShelfFile = async (workspaceRoot: string, input: ReferenceShelfWrite): Promise<{ readonly ok: true }> => {
    const root = shelfOf(workspaceRoot);
    const key = uploadKey(root, input.transferId);
    let upload: Upload;
    if (input.offset === 0) {
        if (uploads.has(key)) {
            throw new Error(`reference shelf transfer ${input.transferId} is already open`);
        }
        upload = await startUpload(root, input);
        uploads.set(key, upload);
    } else {
        const found = uploads.get(key);
        if (found === undefined || found.path !== input.path || found.next !== input.offset) {
            throw new Error(`reference shelf transfer ${input.transferId} is missing or out of order`);
        }
        upload = found;
    }
    let completed = false;
    try {
        const bytes = Buffer.from(input.bytesBase64, "base64");
        if (bytes.length > REFERENCE_SHELF_CHUNK_BYTES || upload.next + bytes.length > REFERENCE_SHELF_FILE_MAX_BYTES || (input.end !== undefined && upload.next + bytes.length !== input.end.size)) {
            throw new Error(`invalid piece for refs/${input.path}`);
        }
        await writeAll(upload.handle, bytes);
        upload.next += bytes.length;
        if (input.end !== undefined) {
            await finishUpload(upload, input.end);
        }
        completed = true;
    } finally {
        if (input.end !== undefined || !completed) {
            uploads.delete(key);
            await upload.handle.close().catch(() => undefined);
            await rm(upload.part, { force: true });
        }
    }
    return { ok: true };
};

/** Whether a top-level reference entry already exists locally, without scanning the rest of the shelf. */
export const referenceShelfEntryExists = async (workspaceRoot: string, path: string): Promise<boolean> => {
    const contained = await resolveRealWithin(shelfOf(workspaceRoot), path, { entry: true });
    return contained !== undefined && (await lstat(contained.real).catch(undefinedIfMissing)) !== undefined;
};

export const createReferenceShelfDoor = (workspaceRoot: string): ReferenceShelfDoor => ({
    listReferenceShelf: async () => await scanReferenceShelf(workspaceRoot),
    readReferenceShelfFile: async (input) => await readReferenceShelfFile(workspaceRoot, input),
    writeReferenceShelfFile: async (input) => await writeReferenceShelfFile(workspaceRoot, input),
    writeReferenceShelfLink: async (input) => await writeReferenceShelfLink(workspaceRoot, input),
    removeReferenceShelfEntries: async ({ entries }) => {
        await removeReferenceShelfEntries(workspaceRoot, entries);
        return { ok: true };
    },
});
