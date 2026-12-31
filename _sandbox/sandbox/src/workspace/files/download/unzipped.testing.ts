import { crc32, inflateRawSync } from "node:zlib";

// A ZIP read back the way every desktop unzipper reads it. Not part of the build.

export interface Unzipped {
    readonly name: string;
    readonly method: number;
    readonly mode: number;
    readonly bytes: Buffer;
}

/** What an archive holds, in the order its central directory lists it, each entry's bytes held to their checksum. */
export const unzip = (zip: Buffer): Unzipped[] => {
    const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    const count = zip.readUInt16LE(end + 10);
    let at = zip.readUInt32LE(end + 16);
    const out: Unzipped[] = [];
    for (let index = 0; index < count; index += 1) {
        expect(zip.readUInt32LE(at)).toBe(0x02014b50);
        const method = zip.readUInt16LE(at + 10);
        const crc = zip.readUInt32LE(at + 16);
        const compressed = zip.readUInt32LE(at + 20);
        const nameLength = zip.readUInt16LE(at + 28);
        const extraLength = zip.readUInt16LE(at + 30);
        const mode = zip.readUInt32LE(at + 38) >>> 16;
        const offset = zip.readUInt32LE(at + 42);
        const name = zip.subarray(at + 46, at + 46 + nameLength).toString("utf8");
        const dataAt = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
        const raw = zip.subarray(dataAt, dataAt + compressed);
        const bytes = method === 8 ? inflateRawSync(raw) : Buffer.from(raw);
        expect(crc32(bytes)).toBe(crc);
        out.push({ name, method, mode, bytes });
        at += 46 + nameLength + extraLength + zip.readUInt16LE(at + 32);
    }
    return out;
};
