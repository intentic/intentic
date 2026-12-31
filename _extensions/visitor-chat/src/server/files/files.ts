import { createHash, randomBytes } from "node:crypto";
import { appendFile, copyFile, mkdir, open, readdir, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { ExtensionServerApi } from "@intentic/extension-api";
import { FILE_BYTES_MAX, FILES_MAX } from "../../limits.js";
import type { Refusal } from "../../widget-wire.js";
import { type VisitorFile, VISITORS_DIR } from "../../wire.js";

/* THE FILES OF VISITORS' CHATS (2026-12-31). A file is put down in parts and out of sight first, in this extension's cache,
   which the sandbox's watcher does not read: a film arriving in fifty parts is not fifty changes for every open browser to
   hear of. The message that carries it moves it beside its conversation, under `.intentic/records/visitor-chats/files/`, in the
   same breath as the message is written. What no message ever carries is let go within hours.

   A stranger is at the other end, so what may be put down is counted three ways: by conversation, by network and in all.
   What is kept is bounded too, the oldest files going first, their messages staying to say what was there. */

const MB = 1024 * 1024;
const GB = 1024 * MB;

// What one conversation, and one network whatever conversations it opens, may put down in a day.
const THREAD_DAY_MAX = 300 * MB;
const NETWORK_DAY_MAX = 750 * MB;
// Put down and on no message yet: at once in one conversation, and by everybody.
const STAGED_PER_THREAD = FILES_MAX * 2;
const STAGED_BYTES_MAX = 1 * GB;
const STAGED_FOR_MS = 2 * 60 * 60 * 1000;
// Kept in all. Past it the oldest go.
const KEPT_BYTES_MAX = 2 * GB;
// What the disk keeps for the sandbox itself, whatever a visitor would like to send.
const DISK_FLOOR = 2 * GB;

/** Where the kept files are, workspace-relative, as an agent asked about one is told. */
export const FILES_DIR = `${VISITORS_DIR}/files`;

interface Staged {
    readonly thread: string;
    readonly file: VisitorFile;
    readonly at: number;
    received: number;
    writing: boolean;
}

export interface Refused {
    readonly status: number;
    readonly refusal: Refusal;
}
const refused = (status: number, refusal: Refusal): Refused => ({ status, refusal });
export const isRefused = (answer: object): answer is Refused => `refusal` in answer;

export interface NewFile {
    readonly name: string;
    readonly type: string;
    readonly size: number;
    readonly width?: number | undefined;
    readonly height?: number | undefined;
}

export interface FilesStore {
    /** Room for one file on `thread`, before any of its bytes. `network` is who asks, unset for the owner's own people. */
    readonly begin: (thread: string, file: NewFile, network: string | undefined) => Promise<Refused | { readonly id: string }>;
    /** The next part of a file; one out of turn is told where the file stands. */
    readonly append: (id: string, offset: number, bytes: Uint8Array) => Promise<Refused | { readonly offset: number }>;
    /** Files put down whole for `thread`, kept from now on; undefined when any of them is not there. */
    readonly claim: (thread: string, ids: readonly string[]) => Promise<readonly VisitorFile[] | undefined>;
    /** One kept file as its download, undefined when its bytes are gone. */
    readonly serve: (thread: string, file: VisitorFile, request: Request) => Promise<Response | undefined>;
    /** The start and the end of a file of text, for an agent to read with the message; undefined for any other file. */
    readonly excerpt: (thread: string, file: VisitorFile, max: number) => Promise<string | undefined>;
    /** One file's bytes let go. */
    readonly drop: (thread: string, file: VisitorFile) => Promise<void>;
    readonly removeAll: (thread: string) => Promise<void>;
    /** Whether more is kept than there is room for. */
    readonly over: (kept: number) => number;
    /** What a stopped backend left behind, and folders of conversations no longer kept. */
    readonly sweep: (threads: readonly string[]) => Promise<void>;
}

// A visitor names their own conversation, so its folder is named by a hash of it, as its file is (visitors/store.ts).
const folderOf = (thread: string): string => createHash(`sha256`).update(thread).digest(`hex`).slice(0, 40);

const extensionOf = (name: string): string => /\.([a-z0-9]{1,8})$/i.exec(name)?.[1]?.toLowerCase() ?? `bin`;
const diskNameOf = ({ id, name }: Pick<VisitorFile, `id` | `name`>): string => `${id}.${extensionOf(name)}`;

/** Where a kept file is, workspace-relative. */
export const pathOf = (thread: string, file: Pick<VisitorFile, `id` | `name`>): string => `${FILES_DIR}/${folderOf(thread)}/${diskNameOf(file)}`;

/** The part of a file a player asks for; undefined for the whole of it. Safari plays nothing it cannot ask for in parts. */
const rangeOf = (header: string | null, size: number): { readonly start: number; readonly end: number } | undefined => {
    const [, from = ``, to = ``] = /^bytes=(\d*)-(\d*)$/u.exec(header ?? ``) ?? [];
    if (from === `` && to === ``) {
        return undefined;
    }
    const start = from === `` ? Math.max(0, size - Number(to)) : Number(from);
    const end = from === `` || to === `` ? size - 1 : Math.min(size - 1, Number(to));
    return start <= end ? { start, end } : undefined;
};

// A name as it is shown and saved under: the last part of any path, with nothing in it that moves the text around it.
const nameOf = (name: string): string =>
    name
        .split(/[\\/]/u)
        .at(-1)
        ?.replaceAll(/[\p{Cc}\p{Cf}]/gu, ``)
        .trim()
        .slice(0, 200) || `file`;
const typeOf = (type: string): string => (/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(type) ? type.toLowerCase() : `application/octet-stream`);

// Served from the sandbox's own address, so only what a browser draws or plays keeps its type, and none of it ever as a page.
const PLAYED = /^(?:image\/(?:png|jpeg|gif|webp|avif|bmp)|video\/[a-z0-9.+-]+|audio\/[a-z0-9.+-]+)$/;

const TEXT_TYPE = /^(?:text\/|application\/(?:json|xml|yaml|x-ndjson|javascript|x-sh|sql|toml))/;
const TEXT_NAME = /\.(?:txt|log|md|csv|tsv|json|ndjson|jsonl|ya?ml|toml|ini|conf|env|xml|html?|css|s?css|[cm]?[jt]sx?|vue|py|rb|go|rs|java|kt|swift|c|h|cc|cpp|cs|php|sh|bash|zsh|ps1|sql|diff|patch|out|err|trace|stack)$/i;
const readsAsText = ({ name, type }: Pick<VisitorFile, `name` | `type`>): boolean => TEXT_TYPE.test(type) || TEXT_NAME.test(name);

// Bytes counted by whoever put them down, for one UTC day, in memory: a restart forgets, as the daily message count does.
const dayBudget = (max: number) => {
    let utcDay = ``;
    let spent = new Map<string, number>();
    return (who: string, bytes: number, now: number): boolean => {
        const utcToday = new Date(now).toISOString().slice(0, 10);
        if (utcToday !== utcDay) {
            utcDay = utcToday;
            spent = new Map();
        }
        const next = (spent.get(who) ?? 0) + bytes;
        if (next > max) {
            return false;
        }
        spent.set(who, next);
        return true;
    };
};

export const filesStore = (api: Pick<ExtensionServerApi, `workspaceRoot` | `cacheDir` | `log`>, now: () => number): FilesStore => {
    const staging = join(api.cacheDir, `uploads`);
    const staged = new Map<string, Staged>();
    const byThread = dayBudget(THREAD_DAY_MAX);
    const byNetwork = dayBudget(NETWORK_DAY_MAX);
    const stagedAt = (id: string): string => join(staging, id);
    const keptAt = (thread: string, file: Pick<VisitorFile, `id` | `name`>): string => join(api.workspaceRoot, pathOf(thread, file));

    const letGo = async (id: string): Promise<void> => {
        staged.delete(id);
        await rm(stagedAt(id), { force: true });
    };
    const letGoStale = async (): Promise<void> => {
        for (const [id, each] of staged) {
            if (!each.writing && now() - each.at > STAGED_FOR_MS) {
                await letGo(id).catch((error: Error) => api.log(`a file no message took could not be removed: ${error.message}`));
            }
        }
    };
    const roomOnDisk = async (size: number): Promise<boolean> => {
        const disk = await statfs(api.workspaceRoot).catch(() => undefined);
        // A disk that will not say how full it is has its own way of refusing.
        return disk === undefined || disk.bavail * disk.bsize - size > DISK_FLOOR;
    };

    return {
        begin: async (thread, file, network) => {
            if (file.size > FILE_BYTES_MAX) {
                return refused(413, { error: `a file may be up to ${FILE_BYTES_MAX / MB} MB`, code: `large` });
            }
            await letGoStale();
            const waiting = [...staged.values()];
            if (waiting.filter((each) => each.thread === thread).length >= STAGED_PER_THREAD) {
                return refused(429, { error: `send the files you have added first`, code: `slow`, retryAfter: 30 });
            }
            if (waiting.reduce((sum, each) => sum + each.file.size, file.size) > STAGED_BYTES_MAX) {
                return refused(429, { error: `too many files are arriving at once`, code: `busy`, retryAfter: 60 });
            }
            if (!(await roomOnDisk(file.size))) {
                return refused(507, { error: `this chat cannot take files right now`, code: `full` });
            }
            if (network !== undefined && (!byThread(thread, file.size, now()) || !byNetwork(network, file.size, now()))) {
                return refused(429, { error: `this chat has taken as many files as it can today`, code: `today` });
            }
            const id = randomBytes(16).toString(`hex`);
            const { width, height } = file;
            const about: VisitorFile = { id, name: nameOf(file.name), type: typeOf(file.type), size: file.size, ...(width === undefined || height === undefined ? {} : { width, height }) };
            await mkdir(staging, { recursive: true });
            await writeFile(stagedAt(id), new Uint8Array());
            staged.set(id, { thread, file: about, at: now(), received: 0, writing: false });
            return { id };
        },
        append: async (id, offset, bytes) => {
            const each = staged.get(id);
            if (each === undefined) {
                return refused(404, { error: `this file is not on its way any more`, code: `gone` });
            }
            // One part at a time: a second one racing the first is the first sent again.
            if (each.writing) {
                return refused(429, { error: `the part before this one is still being written`, code: `slow`, retryAfter: 1 });
            }
            if (offset !== each.received) {
                return refused(409, { error: `the file continues at ${each.received}`, code: `resume`, offset: each.received });
            }
            if (each.received + bytes.byteLength > each.file.size) {
                await letGo(id);
                return refused(413, { error: `the file is larger than it said`, code: `large` });
            }
            each.writing = true;
            try {
                await appendFile(stagedAt(id), bytes);
                each.received += bytes.byteLength;
                return { offset: each.received };
            } finally {
                each.writing = false;
            }
        },
        claim: async (thread, ids) => {
            const wanted = ids.map((id) => staged.get(id));
            if (!wanted.every((each): each is Staged => each !== undefined && each.thread === thread && !each.writing && each.received === each.file.size)) {
                return undefined;
            }
            for (const { file } of wanted) {
                const to = keptAt(thread, file);
                await mkdir(join(to, `..`), { recursive: true });
                // The cache may be on another disk than the workspace, where a rename cannot go.
                await rename(stagedAt(file.id), to).catch(async () => {
                    await copyFile(stagedAt(file.id), to);
                    await rm(stagedAt(file.id), { force: true });
                });
                staged.delete(file.id);
            }
            return wanted.map(({ file }) => file);
        },
        serve: async (thread, file, request) => {
            const path = keptAt(thread, file);
            const there = await stat(path).catch(() => undefined);
            if (there === undefined) {
                return undefined;
            }
            const asked = rangeOf(request.headers.get(`range`), there.size);
            const { start, end } = asked ?? { start: 0, end: there.size - 1 };
            // SAFETY: node's own web stream of bytes, which its types keep apart from the DOM's.
            const body = Readable.toWeb(createReadStream(path, asked)) as unknown as ReadableStream<Uint8Array>;
            return new Response(body, {
                status: asked === undefined ? 200 : 206,
                headers: {
                    "accept-ranges": `bytes`,
                    ...(asked === undefined ? {} : { "content-range": `bytes ${start}-${end}/${there.size}` }),
                    "content-type": PLAYED.test(file.type) ? file.type : `application/octet-stream`,
                    "content-length": String(end - start + 1),
                    "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
                    "content-security-policy": `default-src 'none'; sandbox`,
                    "x-content-type-options": `nosniff`,
                    // The id is the file's alone and its bytes never change.
                    "cache-control": `private, max-age=31536000, immutable`,
                },
            });
        },
        excerpt: async (thread, file, max) => {
            if (!readsAsText(file) || file.size === 0) {
                return undefined;
            }
            const handle = await open(keptAt(thread, file), `r`).catch(() => undefined);
            if (handle === undefined) {
                return undefined;
            }
            try {
                const read = async (at: number, length: number): Promise<string> => {
                    const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, at);
                    return buffer.toString(`utf8`, 0, bytesRead);
                };
                // A log says what happened at its end and where it was run at its start.
                const text = file.size <= max ? await read(0, file.size) : `${await read(0, Math.floor(max / 4))}\n[… ${file.size - max} bytes left out …]\n${await read(file.size - Math.floor((max * 3) / 4), Math.floor((max * 3) / 4))}`;
                // Named as text and it is not.
                return text.includes(`\u0000`) ? undefined : text;
            } finally {
                await handle.close();
            }
        },
        drop: (thread, file) => rm(keptAt(thread, file), { force: true }),
        removeAll: async (thread) => {
            for (const [id, each] of staged) {
                if (each.thread === thread) {
                    await letGo(id);
                }
            }
            await rm(join(api.workspaceRoot, FILES_DIR, folderOf(thread)), { recursive: true, force: true });
        },
        over: (kept) => Math.max(0, kept - KEPT_BYTES_MAX),
        sweep: async (threads) => {
            await rm(staging, { recursive: true, force: true });
            const kept = new Set(threads.map(folderOf));
            // no visitor has sent a file yet
            const folders = await readdir(join(api.workspaceRoot, FILES_DIR)).catch((): string[] => []);
            for (const folder of folders.filter((each) => !kept.has(each))) {
                await rm(join(api.workspaceRoot, FILES_DIR, folder), { recursive: true, force: true });
            }
        },
    };
};
