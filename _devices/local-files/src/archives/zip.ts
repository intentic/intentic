import { createWriteStream } from "node:fs";
import { type FileHandle, mkdir, open, utimes } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type Readable, Transform } from "node:stream";
import { finished, pipeline } from "node:stream/promises";
import { createInflateRaw } from "node:zlib";
import { mapPool } from "@intentic/base/async";
import { windowsHolds } from "@intentic/base/contained";
import { type ArchiveError, locked, tooLarge, unreadable } from "./trouble.js";

// A zip unpacked in this process: the one archive everybody has, on computers whose system has no tool for it (a Linux
// desktop without `unzip`). Read by its central directory, a member at a time off the disk, so its size costs no memory.
// Nothing in it is trusted: a name that leaves the folder is passed over, a link is never made, and what is written is
// counted as it is written, since the sizes an archive states are its own word.

const END = 0x06_05_4b_50;
const END_BYTES = 22;
const END64 = 0x06_06_4b_50;
const END64_LOCATOR = 0x07_06_4b_50;
const LOCATOR_BYTES = 20;
const CENTRAL = 0x02_01_4b_50;
const CENTRAL_BYTES = 46;
const LOCAL = 0x04_03_4b_50;
const LOCAL_BYTES = 30;
// The end record's comment is at most this long, so the record is this far from the file's end at the most.
const MAX_COMMENT = 0xff_ff;
const FULL_32 = 0xff_ff_ff_ff;
const FULL_16 = 0xff_ff;
// A central directory is held whole while it is read; past this it lists millions of files.
const MAX_DIRECTORY_BYTES = 256 * 1024 * 1024;
const MEMBERS_AT_ONCE = 8;

const STORED = 0;
const DEFLATED = 8;

interface Member {
    readonly name: string;
    readonly encrypted: boolean;
    readonly method: number;
    readonly packed: number;
    readonly offset: number;
    readonly link: boolean;
    readonly modified: Date;
}

const damaged = (what: string): ArchiveError => unreadable(`not a whole zip: ${what}`);

const readAt = async (file: FileHandle, offset: number, length: number): Promise<Buffer> => {
    const bytes = Buffer.alloc(length);
    const { bytesRead } = await file.read(bytes, 0, length, offset);
    if (bytesRead < length) {
        throw damaged(`it ends early`);
    }
    return bytes;
};

// What DOS calls the character of each byte from 128 on, which is what a zip's names are in when they are not UTF-8.
const CP437 = `ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ `;
const utf8 = new TextDecoder(`utf-8`, { fatal: true });

// Tools that write UTF-8 names do not all set the flag that says so, and no DOS name is UTF-8 by chance.
const nameOf = (bytes: Buffer): string => {
    try {
        return utf8.decode(bytes);
    } catch {
        return Array.from(bytes, (byte) => (byte < 128 ? String.fromCodePoint(byte) : (CP437[byte - 128] ?? `_`))).join(``);
    }
};

// Sizes and offsets past four gigabytes stand in an extra field, in this order, each only where its own place is full.
const wide = (extra: Buffer, narrow: { readonly unpacked: number; readonly packed: number; readonly offset: number }) => {
    let at = 0;
    while (at + 4 <= extra.length) {
        const [id, length] = [extra.readUInt16LE(at), extra.readUInt16LE(at + 2)];
        if (id === 1) {
            const field = extra.subarray(at + 4, at + 4 + length);
            let read = 0;
            const next = (value: number): number => {
                if (value !== FULL_32 || read + 8 > field.length) {
                    return value;
                }
                read += 8;
                return Number(field.readBigUInt64LE(read - 8));
            };
            next(narrow.unpacked);
            return { packed: next(narrow.packed), offset: next(narrow.offset) };
        }
        at += 4 + length;
    }
    return { packed: narrow.packed, offset: narrow.offset };
};

const modifiedAt = (date: number, time: number): Date =>
    new Date(1980 + (date >> 9), ((date >> 5) & 15) - 1, date & 31, time >> 11, (time >> 5) & 63, (time & 31) * 2);

// Where the central directory is, and how far everything in the file is from where it says: a zip behind a program (one
// that unpacks itself) counts from its own start.
const directoryOf = async (file: FileHandle, size: number): Promise<{ readonly bytes: Buffer; readonly shift: number }> => {
    const from = Math.max(0, size - END_BYTES - MAX_COMMENT);
    const tail = await readAt(file, from, size - from);
    let at = tail.length - END_BYTES;
    while (at >= 0 && tail.readUInt32LE(at) !== END) {
        at -= 1;
    }
    if (at < 0) {
        throw damaged(`no central directory`);
    }
    let [length, offset, end] = [tail.readUInt32LE(at + 12), tail.readUInt32LE(at + 16), from + at];
    if (length === FULL_32 || offset === FULL_32 || tail.readUInt16LE(at + 10) === FULL_16) {
        const locator = end >= LOCATOR_BYTES ? await readAt(file, end - LOCATOR_BYTES, LOCATOR_BYTES) : undefined;
        if (locator?.readUInt32LE(0) === END64_LOCATOR) {
            const wideEnd = Number(locator.readBigUInt64LE(8));
            const record = await readAt(file, wideEnd, 56);
            if (record.readUInt32LE(0) !== END64) {
                throw damaged(`no central directory`);
            }
            [length, offset, end] = [Number(record.readBigUInt64LE(40)), Number(record.readBigUInt64LE(48)), wideEnd];
        }
    }
    const start = end - length;
    if (start < 0 || length > MAX_DIRECTORY_BYTES) {
        throw damaged(`its central directory is out of place`);
    }
    return { bytes: await readAt(file, start, length), shift: Math.max(0, start - offset) };
};

const membersOf = async (file: FileHandle, size: number): Promise<Member[]> => {
    const { bytes, shift } = await directoryOf(file, size);
    const members: Member[] = [];
    let at = 0;
    while (at + CENTRAL_BYTES <= bytes.length && bytes.readUInt32LE(at) === CENTRAL) {
        const [named, extra, comment] = [bytes.readUInt16LE(at + 28), bytes.readUInt16LE(at + 30), bytes.readUInt16LE(at + 32)];
        const from = at + CENTRAL_BYTES;
        const { packed, offset } = wide(bytes.subarray(from + named, from + named + extra), {
            packed: bytes.readUInt32LE(at + 20),
            unpacked: bytes.readUInt32LE(at + 24),
            offset: bytes.readUInt32LE(at + 42),
        });
        members.push({
            name: nameOf(bytes.subarray(from, from + named)),
            encrypted: (bytes.readUInt16LE(at + 8) & 1) === 1,
            method: bytes.readUInt16LE(at + 10),
            packed,
            offset: offset + shift,
            link: ((bytes.readUInt32LE(at + 38) >>> 16) & 0o17_00_00) === 0o12_00_00,
            modified: modifiedAt(bytes.readUInt16LE(at + 14), bytes.readUInt16LE(at + 12)),
        });
        at = from + named + extra + comment;
    }
    return members;
};

// The member's path below the folder it is unpacked into; undefined for one that would leave it.
export const memberPath = (name: string, platform: NodeJS.Platform = process.platform): readonly string[] | undefined => {
    const segments = name.replaceAll(`\\`, `/`).split(`/`).filter((segment) => segment !== `` && segment !== `.`);
    if (segments.length === 0 || segments.includes(`..`) || name.includes(`\0`)) {
        return undefined;
    }
    // A name Windows cannot hold is a file all the same, under one it can.
    return platform === `win32`
        ? segments.map((segment) => (windowsHolds(segment) ? segment : `_${segment.replaceAll(/[<>:"|?*\u0000-\u001F]/g, `_`).replace(/[. ]+$/, ``)}`))
        : segments;
};

const packedBytes = async (file: FileHandle, member: Member): Promise<Readable> => {
    const header = await readAt(file, member.offset, LOCAL_BYTES);
    if (header.readUInt32LE(0) !== LOCAL) {
        throw damaged(`${member.name} is not where it is listed`);
    }
    const start = member.offset + LOCAL_BYTES + header.readUInt16LE(26) + header.readUInt16LE(28);
    return file.createReadStream({ start, end: start + member.packed - 1, autoClose: false });
};

/** Unpacks the zip at `abs` into `dir`, which exists; what it writes stays under `maxBytes`, and its files under `maxFiles`. */
export const unzipInto = async (abs: string, dir: string, limits: { readonly maxBytes: number; readonly maxFiles: number }): Promise<void> => {
    const file = await open(abs, `r`);
    try {
        const members = await membersOf(file, (await file.stat()).size);
        if (members.length > limits.maxFiles) {
            throw tooLarge();
        }
        let written = 0;
        const counted = (): Transform =>
            new Transform({
                transform(chunk: Uint8Array, _encoding, done) {
                    written += chunk.byteLength;
                    done(written > limits.maxBytes ? tooLarge() : undefined, chunk);
                },
            });
        const unpackOne = async (member: Member): Promise<void> => {
            const segments = member.link ? undefined : memberPath(member.name);
            if (segments === undefined) {
                return;
            }
            const target = join(dir, ...segments);
            if (/[\\/]$/.test(member.name)) {
                await mkdir(target, { recursive: true });
                return;
            }
            if (member.encrypted) {
                throw locked();
            }
            if (member.method !== STORED && member.method !== DEFLATED) {
                throw unreadable(`${member.name} is packed in a way (${member.method}) not read here`);
            }
            await mkdir(dirname(target), { recursive: true });
            const into = createWriteStream(target);
            if (member.packed === 0) {
                await finished(into.end());
            } else {
                const packed = await packedBytes(file, member);
                await (member.method === STORED ? pipeline(packed, counted(), into) : pipeline(packed, createInflateRaw(), counted(), into));
            }
            if (!Number.isNaN(member.modified.getTime())) {
                await utimes(target, member.modified, member.modified);
            }
        };
        // The first failure is the zip's, said once nothing writes any more: whoever asked takes the folder away again.
        let failure: unknown;
        await mapPool(members, MEMBERS_AT_ONCE, async (member) => {
            if (failure === undefined) {
                await unpackOne(member).catch((error: unknown) => (failure ??= error));
            }
        });
        if (failure !== undefined) {
            throw failure;
        }
    } finally {
        await file.close();
    }
};
