import { createHash, randomUUID } from "node:crypto";
import { createReadStream, openAsBlob } from "node:fs";
import { appendFile, mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";

// THE WORKSPACE FILES A COMMAND SENDS, IN THE BACKEND'S OWN DIRECTORY (2026-12-24). The backend holds the sign-in and
// never touches the workspace, so `gw` hands over the bytes of each file its command names, a piece per call: a video
// goes to Drive without any process holding it whole. An upload waiting for the owner's yes keeps its file here.

// What a yes that comes later than this is told: the file is no longer kept, propose it again.
const KEEP_MS = 30 * 24 * 60 * 60_000;

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export interface StagedFiles {
    /** Adds bytes to a file, a new one when no id is given, and answers its id. */
    readonly append: (id: string | undefined, bytes: Uint8Array) => Promise<string>;
    readonly read: (id: string) => Promise<Buffer>;
    /** The file as a request's body, read from disk as it goes out. */
    readonly blob: (id: string) => Promise<Blob>;
    /** Its size and SHA-256, or undefined when it is no longer kept. */
    readonly seal: (id: string) => Promise<Seal | undefined>;
    readonly drop: (id: string) => Promise<void>;
    /** Forgets files no yes came for in time, and those of a command that never finished. */
    readonly sweep: (now?: number) => Promise<void>;
}

export interface Seal {
    readonly size: number;
    readonly sha256: string;
}

export const stagedFiles = (stateDir: string): StagedFiles => {
    const dir = join(stateDir, "staged");
    const pathOf = (id: string): string => {
        if (!ID.test(id)) {
            throw new Error("not a staged file's id");
        }
        return join(dir, id);
    };
    return {
        append: async (id, bytes) => {
            const file = id ?? randomUUID();
            const path = pathOf(file);
            if (id === undefined) {
                await mkdir(dir, { recursive: true, mode: 0o700 });
            } else {
                await stat(path);
            }
            await appendFile(path, bytes, { mode: 0o600 });
            return file;
        },
        read: (id) => readFile(pathOf(id)),
        blob: (id) => openAsBlob(pathOf(id)),
        seal: async (id) => {
            const found = await stat(pathOf(id)).catch(undefinedIfMissing);
            if (found === undefined) {
                return undefined;
            }
            const hash = createHash("sha256");
            for await (const piece of createReadStream(pathOf(id))) {
                hash.update(piece as Buffer);
            }
            return { size: found.size, sha256: hash.digest("hex") };
        },
        drop: (id) => rm(pathOf(id), { force: true }),
        sweep: async (now = Date.now()) => {
            for (const name of (await readdir(dir).catch(undefinedIfMissing)) ?? []) {
                const found = await stat(join(dir, name)).catch(undefinedIfMissing);
                if (found !== undefined && now - found.mtimeMs > KEEP_MS) {
                    await rm(join(dir, name), { force: true });
                }
            }
        },
    };
};
