import { CborLink, type CborValue, decodeCbor, encodeCbor, isCborList, isCborMap } from "./cbor.js";
import { blockMatches, cidLength, cidString, parseCidString, readVarint } from "./cid.js";

/* A CARv1 FILE, as a PDS serves a record's proof (`com.atproto.sync.getRecord`): a varint-length DAG-CBOR header
   `{ version: 1, roots }`, then varint-length sections of CID + block. Bounded (1 MB, 512 blocks: one record's proof is
   a few kilobytes), and every block's bytes are hashed against its CID before anything reads it. */

export const CAR_MAX_BYTES = 1024 * 1024;
const CAR_MAX_BLOCKS = 512;

// Blocks by their CID's string form (`b…`), each already checked against it.
export type BlockMap = ReadonlyMap<string, Uint8Array>;
export interface Car {
    readonly roots: readonly Uint8Array[];
    readonly blocks: BlockMap;
}
export interface CarLimits {
    readonly bytes: number;
    readonly blocks: number;
}

const rootsOf = (header: Uint8Array): Uint8Array[] => {
    const value = decodeCbor(header);
    if (!isCborMap(value) || value.get(`version`) !== 1 || value.size !== 2) {
        throw new Error(`the CAR header is not { version: 1, roots }`);
    }
    const roots = value.get(`roots`);
    const links = isCborList(roots) ? roots.filter((root) => root instanceof CborLink) : [];
    if (links.length === 0 || !isCborList(roots) || links.length !== roots.length) {
        throw new Error(`the CAR header's roots are not a list of CIDs`);
    }
    return links.map((root) => root.bytes);
};

export const readCar = (bytes: Uint8Array, limits: CarLimits = { bytes: CAR_MAX_BYTES, blocks: CAR_MAX_BLOCKS }): Car => {
    if (bytes.length > limits.bytes) {
        throw new Error(`the CAR is larger than ${Math.round(limits.bytes / 1024)} KB`);
    }
    const header = readVarint(bytes, 0);
    if (header.next + header.value > bytes.length) {
        throw new Error(`the CAR header runs past the end`);
    }
    const roots = rootsOf(bytes.subarray(header.next, header.next + header.value));
    const blocks = new Map<string, Uint8Array>();
    let offset = header.next + header.value;
    let count = 0;
    while (offset < bytes.length) {
        const section = readVarint(bytes, offset);
        const end = section.next + section.value;
        if (section.value === 0 || end > bytes.length) {
            throw new Error(`a CAR section runs past the end`);
        }
        if (++count > limits.blocks) {
            throw new Error(`the CAR holds more than ${limits.blocks} blocks`);
        }
        const length = cidLength(bytes.subarray(section.next, end));
        const cid = bytes.slice(section.next, section.next + length);
        const block = bytes.slice(section.next + length, end);
        if (!blockMatches(cid, block)) {
            throw new Error(`a CAR block does not hash to its CID (${cidString(cid)})`);
        }
        blocks.set(cidString(cid), block);
        offset = end;
    }
    return { roots, blocks };
};

const varint = (value: number): number[] => {
    const out: number[] = [];
    let rest = value;
    while (rest >= 0x80) {
        out.push((rest & 0x7f) | 0x80);
        rest = Math.floor(rest / 128);
    }
    out.push(rest);
    return out;
};

// A CARv1 with one root and these blocks (by their CID's string form), in order: what a proof keeps of what a PDS sent.
export const writeCar = (root: Uint8Array, blocks: Iterable<readonly [string, Uint8Array]>): Uint8Array => {
    const header = encodeCbor(new Map<string, CborValue>([[`roots`, [new CborLink(root)]], [`version`, 1]]));
    const parts: Uint8Array[] = [new Uint8Array([...varint(header.length), ...header])];
    for (const [cid, block] of blocks) {
        const bytes = parseCidString(cid);
        parts.push(new Uint8Array(varint(bytes.length + block.length)), bytes, block);
    }
    return new Uint8Array(Buffer.concat(parts));
};
