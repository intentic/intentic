import { type FileHandle, mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { keyedLock } from "@intentic/base/async";
import { undefinedIfMissing } from "@intentic/base/errors";
import { S2S_MESSAGE_BYTES_MAX, S2S_PART_BYTES } from "@intentic/sandbox-contract/schemas/s2s";
import { leavesRoom } from "../../store/disk-room.js";
import { type AtRestSealer, loadAtRestSealer } from "../../store/encryption/at-rest.js";

/* A MESSAGE'S LARGE FILES (2026-12-28): those that do not fit in the message, kept beside the message store rather than in
 * it, since a row holding gigabytes is read whole to give one byte. Each is `s2s-large/<contact>/<message>/<file>`, a run of
 * sealed parts of S2S_PART_BYTES in records of one length, so any part is read or written without the others. A file being
 * sent goes in before its message is filed, one arriving before its message does; what no message ever came for is swept.
 *
 * A record is the sealed part's length, the sealed part and nothing up to the record's end. The file's length is always a
 * whole number of records past a part that landed, so one cut off mid-write is simply not there. */

// Spelled where it is joined, as every /history path is, so the state table's coverage test sees it built.
const s2sLargeDir = (historyRoot: string): string => join(historyRoot, "s2s-large");

const LENGTH_BYTES = 4;
// What sealing adds to a part, at most (store/encryption/at-rest.ts).
const SEAL_ROOM = 64;
const RECORD_BYTES = LENGTH_BYTES + S2S_PART_BYTES + SEAL_ROOM;
// How long a file whose message never came is kept: past the week its sender tries for.
const UNCLAIMED_MS = 8 * 24 * 60 * 60_000;

/** One large file: whose thread, which message and which of its large files. */
export interface LargeFile {
    readonly contact: string;
    readonly message: string;
    readonly file: number;
    readonly size: number;
}

export type PutPart = { readonly held: number } | { readonly refused: 400 | 413; readonly error: string };

export interface LargeFiles {
    /** How much of it is here, from its start. */
    readonly held: (file: LargeFile) => Promise<number>;
    /** One part at `at`, taken only where the file ends so far; answers how much is held after. */
    readonly put: (file: LargeFile, at: number, bytes: Uint8Array) => Promise<PutPart>;
    /** The whole of a stream as this file; answers its length. */
    readonly take: (file: Omit<LargeFile, "size">, body: AsyncIterable<Uint8Array>, told?: (bytes: number) => void) => Promise<number>;
    /** The part that starts at `at`; undefined once the file is gone. */
    readonly part: (file: LargeFile, at: number) => Promise<Buffer | undefined>;
    /** Whether all of it is here, and nothing more. */
    readonly whole: (file: LargeFile) => Promise<boolean>;
    readonly remove: (contact: string, message: string) => Promise<void>;
    /** Removes what no message came for: `filed` says which messages stand. */
    readonly sweep: (filed: (message: string) => boolean, now: number) => Promise<void>;
}

const SAFE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/u;

const partsOf = (size: number): number => Math.ceil(size / S2S_PART_BYTES);
const lengthAt = (size: number, index: number): number => Math.min(S2S_PART_BYTES, size - index * S2S_PART_BYTES);
const purposeOf = ({ contact, message, file }: Omit<LargeFile, "size">, index: number): string => `s2s-large:${contact}/${message}/${file}/${index}`;

const readRecord = async (handle: FileHandle, index: number): Promise<Buffer | undefined> => {
    const record = Buffer.alloc(RECORD_BYTES);
    const { bytesRead } = await handle.read(record, 0, RECORD_BYTES, index * RECORD_BYTES);
    return bytesRead < RECORD_BYTES ? undefined : record.subarray(LENGTH_BYTES, LENGTH_BYTES + record.readUInt32BE(0));
};

const writeRecord = async (handle: FileHandle, index: number, sealed: Uint8Array): Promise<void> => {
    const head = Buffer.alloc(LENGTH_BYTES);
    head.writeUInt32BE(sealed.byteLength);
    await handle.write(Buffer.concat([head, sealed]), 0, LENGTH_BYTES + sealed.byteLength, index * RECORD_BYTES);
    // Said to be here only once it is: the file's length is what counts its parts.
    await handle.truncate((index + 1) * RECORD_BYTES);
};

const recordsIn = async (path: string): Promise<number> => Math.floor(((await stat(path).catch(undefinedIfMissing))?.size ?? 0) / RECORD_BYTES);

/** A stream cut into this store's parts, whatever sizes it comes in. */
async function* inParts(body: AsyncIterable<Uint8Array>): AsyncGenerator<Buffer> {
    let pending: Buffer[] = [];
    let held = 0;
    for await (const piece of body) {
        pending.push(Buffer.from(piece));
        held += piece.byteLength;
        while (held >= S2S_PART_BYTES) {
            const whole = Buffer.concat(pending);
            yield whole.subarray(0, S2S_PART_BYTES);
            pending = [whole.subarray(S2S_PART_BYTES)];
            held = whole.byteLength - S2S_PART_BYTES;
        }
    }
    if (held > 0) {
        yield Buffer.concat(pending);
    }
}

export const largeFilesIn = (historyRoot: string, sealer: () => Promise<AtRestSealer> = loadAtRestSealer): LargeFiles => {
    const root = s2sLargeDir(historyRoot);
    const serialize = keyedLock<string>();
    const folderOf = (contact: string, message: string): string => {
        if (!SAFE.test(contact) || !SAFE.test(message)) {
            throw new Error("s2s: a contact's or a message's id is no folder's name");
        }
        return join(root, contact, message);
    };
    const pathOf = ({ contact, message, file }: Omit<LargeFile, "size">): string => join(folderOf(contact, message), String(file));
    const held = async (file: LargeFile): Promise<number> => Math.min(file.size, (await recordsIn(pathOf(file))) * S2S_PART_BYTES);

    const append = async (file: Omit<LargeFile, "size">, index: number, bytes: Uint8Array): Promise<void> => {
        const path = pathOf(file);
        await mkdir(folderOf(file.contact, file.message), { recursive: true });
        const handle = await open(path, index === 0 ? "w" : "r+", 0o600);
        try {
            await writeRecord(handle, index, (await sealer()).sealBytes(bytes, purposeOf(file, index)));
        } finally {
            await handle.close();
        }
    };

    const part: LargeFiles["part"] = async (file, at) => {
        const index = Math.floor(at / S2S_PART_BYTES);
        const handle = await open(pathOf(file), "r").catch(undefinedIfMissing);
        if (handle === undefined) {
            return undefined;
        }
        try {
            const record = await readRecord(handle, index);
            return record === undefined ? undefined : (await sealer()).openBytes(record, purposeOf(file, index));
        } finally {
            await handle.close();
        }
    };

    return {
        held,
        put: async (file, at, bytes) =>
            serialize(pathOf(file), async () => {
                const here = await held(file);
                if (at !== here || here === file.size) {
                    return { held: here };
                }
                const index = at / S2S_PART_BYTES;
                if (bytes.byteLength !== lengthAt(file.size, index)) {
                    return { refused: 400, error: `a part is ${S2S_PART_BYTES} bytes, or what is left of its file` };
                }
                if (index === 0) {
                    await mkdir(root, { recursive: true });
                    if (!(await leavesRoom(root, file.size))) {
                        return { refused: 413, error: "there is not enough free disk space for this file there" };
                    }
                }
                await append(file, index, bytes);
                return { held: at + bytes.byteLength };
            }),
        take: async (file, body, told) => {
            let index = 0;
            let size = 0;
            for await (const bytes of inParts(body)) {
                await append(file, index, bytes);
                index += 1;
                size += bytes.byteLength;
                told?.(size);
            }
            return size;
        },
        part,
        whole: async (file) => {
            const parts = partsOf(file.size);
            if (parts === 0 || (await recordsIn(pathOf(file))) !== parts) {
                return false;
            }
            return (await part(file, (parts - 1) * S2S_PART_BYTES))?.byteLength === lengthAt(file.size, parts - 1);
        },
        remove: async (contact, message) => {
            await rm(folderOf(contact, message), { recursive: true, force: true });
        },
        sweep: async (filed, now) => {
            for (const contact of await readdir(root).catch(() => [] as string[])) {
                for (const message of await readdir(join(root, contact)).catch(() => [] as string[])) {
                    const at = join(root, contact, message);
                    const touched = (await stat(at).catch(undefinedIfMissing))?.mtimeMs ?? now;
                    if (!filed(message) && now - touched > UNCLAIMED_MS) {
                        await rm(at, { recursive: true, force: true });
                    }
                }
            }
        },
    };
};

/** A large file's bytes from `start` up to and with `end`, a part at a time; ends in an error where one is gone. */
export async function* largeBytes(files: Pick<LargeFiles, "part">, file: LargeFile, start = 0, end = file.size - 1): AsyncGenerator<Buffer> {
    for (let at = start; at <= end; ) {
        const from = at % S2S_PART_BYTES;
        const part = await files.part(file, at);
        if (part === undefined || part.byteLength <= from) {
            throw new Error("a message's file is not all here any more");
        }
        const bytes = part.subarray(from, Math.min(part.byteLength, from + (end - at) + 1));
        yield bytes;
        at += bytes.byteLength;
    }
}

/** Which of a message's files go ahead of it: from the largest down, until what is left fits in the message. */
export const goingAhead = <T extends { readonly size: number }>(files: readonly T[]): ReadonlySet<T> => {
    const ahead = new Set<T>();
    let riding = files.reduce((sum, file) => sum + file.size, 0);
    for (const file of files.toSorted((a, b) => b.size - a.size)) {
        if (riding <= S2S_MESSAGE_BYTES_MAX) {
            break;
        }
        ahead.add(file);
        riding -= file.size;
    }
    return ahead;
};

/**
 * Seals under the current at-rest key every large file that is not, as the message store is (s2s-db.ts resealS2sDb): each
 * written again whole beside itself and moved into its place. Answers how many it sealed again.
 */
export const resealLargeFiles = async (historyRoot: string): Promise<number> => {
    const sealer = await loadAtRestSealer();
    if (sealer.keyId === undefined) {
        return 0;
    }
    const root = s2sLargeDir(historyRoot);
    let sealed = 0;
    for (const entry of await readdir(root, { recursive: true, withFileTypes: true }).catch(() => [])) {
        const [, contact, message] = /([^/]+)\/([^/]+)$/u.exec(entry.parentPath) ?? [];
        if (!entry.isFile() || contact === undefined || message === undefined || !/^\d+$/u.test(entry.name)) {
            continue;
        }
        const file = { contact, message, file: Number(entry.name) };
        const path = join(entry.parentPath, entry.name);
        sealed += (await resealOne(sealer, file, path)) ? 1 : 0;
    }
    return sealed;
};

const resealOne = async (sealer: AtRestSealer, file: Omit<LargeFile, "size">, path: string): Promise<boolean> => {
    const from = await open(path, "r");
    const beside = `${path}.sealing`;
    try {
        const first = await readRecord(from, 0);
        if (first === undefined || sealer.keyIdOfBytes(first) === sealer.keyId) {
            return false;
        }
        const to = await open(beside, "w", 0o600);
        try {
            for (let index = 0, record: Buffer | undefined = first; record !== undefined; index += 1, record = await readRecord(from, index)) {
                await writeRecord(to, index, sealer.sealBytes(sealer.openBytes(record, purposeOf(file, index)), purposeOf(file, index)));
            }
        } finally {
            await to.close();
        }
        await rename(beside, path);
        return true;
    } finally {
        await from.close();
        await rm(beside, { force: true });
    }
};
