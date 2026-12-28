import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { opt } from "../opt.js";
import { statePath } from "../state-paths.js";
import { leavesRoom } from "../store/disk-room.js";
import { arriving, landDownload, NAME_TAKEN, safeFileName } from "../workspace/downloads/landing.js";
import { MAX_UPLOAD_BYTES, UploadTooLargeError, writeWorkspaceFileStream } from "../workspace/files/workspace-files-upload.js";

/* A FILE OF THE PERSON'S, SENT HERE (2026-12-27): "Send to…" on a download in Intentic Browser, or on a file of another
 * sandbox of theirs (sends/). It lands where everything that arrives here does (workspace/downloads/landing.ts).
 *
 * It comes in parts, since the way to a sandbox may refuse a request as long as a film: each part says which file it is
 * of and where in it it goes. They are put together out of the workspace's sight, so nothing there is ever half a file. */

/** One part of a file, as its request names it. */
export interface SentPart {
    // The browser's own name for this sending, a UUID.
    readonly upload: string;
    readonly offset: number;
    // How long the whole file is.
    readonly total: number;
    // What the file is called there.
    readonly name: string;
    // The sandbox that sends it, as it calls itself; absent from a browser.
    readonly sender?: string | undefined;
}

export type SentTaken =
    // `path`, in the workspace, once the last part is in.
    | { readonly ok: true; readonly path?: string }
    | { readonly ok: false; readonly status: 409 | 413; readonly message: string };

// How long a sending that stopped half-way is kept.
const LEFT_BEHIND_MS = 24 * 60 * 60_000;

const UPLOAD = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

const wholeNumber = (text: string | undefined): number | undefined => (text !== undefined && /^\d{1,15}$/u.test(text) ? Number(text) : undefined);

/** The part a request's address names; undefined for one that names none. Pure. */
export const sentPartOf = (query: { readonly [K in "upload" | "offset" | "total"]: string | undefined }): Omit<SentPart, "name" | "sender"> | undefined => {
    const offset = wholeNumber(query.offset);
    const total = wholeNumber(query.total);
    return query.upload !== undefined && UPLOAD.test(query.upload) && offset !== undefined && total !== undefined && offset <= total
        ? { upload: query.upload, offset, total }
        : undefined;
};

const sizeOf = async (path: string): Promise<number | undefined> => (await stat(path).catch(() => undefined))?.size;

const sweep = async (dir: string, now: number): Promise<void> => {
    for (const name of await readdir(dir)) {
        const path = join(dir, name);
        // one another sending just finished is gone already.
        const left = await stat(path).catch(() => undefined);
        if (left !== undefined && now - left.mtimeMs > LEFT_BEHIND_MS) {
            await rm(path, { force: true });
        }
    }
};

const startAgain = (message: string): SentTaken => ({ ok: false, status: 409, message });

export const takeSentPart = async (root: string, part: SentPart, body: ReadableStream<Uint8Array> | null, now = Date.now()): Promise<SentTaken> => {
    const taken = await takePart(root, part, body, now);
    if (!taken.ok || taken.path !== undefined) {
        arriving.over(part.upload);
    }
    return taken;
};

const takePart = async (root: string, { upload, offset, total, name, sender }: SentPart, body: ReadableStream<Uint8Array> | null, now: number): Promise<SentTaken> => {
    if (total > MAX_UPLOAD_BYTES) {
        return { ok: false, status: 413, message: "That file is larger than this sandbox takes." };
    }
    const dir = statePath(root, ".intentic/local/browser/", "sent.incoming");
    const file = join(dir, upload);
    await mkdir(dir, { recursive: true });
    if (offset === 0) {
        await sweep(dir, now);
        await rm(file, { force: true });
        if (!(await leavesRoom(dir, total))) {
            return { ok: false, status: 413, message: "There is not enough free disk space in that sandbox." };
        }
    // One sent again may be here in part already, and is the same bytes.
    } else if (((await sizeOf(file)) ?? 0) < offset) {
        return startAgain("Part of that file did not arrive. Send it again.");
    }
    const from = { kind: "sandbox" as const, ...opt("name", sender) };
    const coming = { id: upload, name: safeFileName(name), at: now, size: total, from };
    arriving.heard({ ...coming, received: offset }, now);
    try {
        await writeWorkspaceFileStream(file, body ?? new Blob([]).stream(), total, offset);
    } catch (error) {
        if (error instanceof UploadTooLargeError) {
            await rm(file, { force: true });
            return startAgain("More of that file arrived than there is of it. Send it again.");
        }
        throw error;
    }
    const received = (await sizeOf(file)) ?? 0;
    if (received !== total) {
        arriving.heard({ ...coming, received });
        return { ok: true };
    }
    const path = await landDownload(root, { file, name, size: total, from });
    return path === undefined ? { ok: false, status: 409, message: NAME_TAKEN } : { ok: true, path };
};
