/* DAG-CBOR, as much as an ATProto repository needs: a strict decoder (definite lengths, shortest integer heads, text map
   keys in canonical order and never twice, tag 42 for a CID and no other tag, float64 and no other float, no undefined,
   no NaN or infinity, nothing after the value) and the canonical encoder that writes the same bytes back, so a commit
   can be re-encoded without its `sig` and the signature checked over exactly what was signed. A map decodes to a `Map`
   so its keys keep their wire order and no key reaches an object's prototype.
   2026-12-01: a float64 holding a whole number re-encodes as an integer; ATProto records carry no floats, so such a
   value fails the signature check rather than verifying. */

// A CID link (tag 42), as the binary CID without the leading 0x00 multibase byte.
export class CborLink {
    readonly bytes: Uint8Array;
    constructor(bytes: Uint8Array) {
        this.bytes = bytes;
    }
}
export type CborMap = ReadonlyMap<string, CborValue>;
export type CborValue = null | boolean | number | bigint | string | Uint8Array | CborLink | readonly CborValue[] | CborMap;

const MAX_DEPTH = 64;
const CID_TAG = 42;
const utf8 = new TextDecoder(`utf-8`, { fatal: true, ignoreBOM: true });
const textOf = (bytes: Uint8Array): string => {
    try {
        return utf8.decode(bytes);
    } catch {
        throw new Error(`DAG-CBOR text is not valid UTF-8`);
    }
};
const utf8Encoder = new TextEncoder();

export const isCborText = (value: CborValue | undefined): value is string => typeof value === `string`;
// A whole number that fits a JS number: what an ATProto integer field holds.
export const isCborInteger = (value: CborValue | undefined): value is number => typeof value === `number` && Number.isSafeInteger(value);
const isNumber = (value: CborValue): value is number => typeof value === `number`;
export const isCborBigint = (value: CborValue | undefined): value is bigint => typeof value === `bigint`;
const isBoolean = (value: CborValue): value is boolean => value === true || value === false;
export const isCborMap = (value: CborValue | undefined): value is CborMap => value instanceof Map;
export const isCborList = (value: CborValue | undefined): value is readonly CborValue[] => Array.isArray(value);

// The order DAG-CBOR keeps map keys in: shorter encoded key first, then bytewise.
export const compareKeys = (left: Uint8Array, right: Uint8Array): number => {
    if (left.length !== right.length) {
        return left.length - right.length;
    }
    for (let at = 0; at < left.length; at++) {
        const difference = (left[at] ?? 0) - (right[at] ?? 0);
        if (difference !== 0) {
            return difference;
        }
    }
    return 0;
};

interface Head {
    readonly major: number;
    readonly argument: number | bigint;
}

class Decoder {
    private at = 0;
    private readonly view: DataView;
    constructor(private readonly bytes: Uint8Array) {
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }

    done(): boolean {
        return this.at === this.bytes.length;
    }

    private need(count: number): void {
        if (count > this.bytes.length - this.at) {
            throw new Error(`DAG-CBOR ends early`);
        }
    }

    private take(count: number): Uint8Array {
        this.need(count);
        const slice = this.bytes.slice(this.at, this.at + count);
        this.at += count;
        return slice;
    }

    private argument(info: number): number | bigint {
        if (info < 24) {
            return info;
        }
        const width = [1, 2, 4, 8][info - 24];
        if (width === undefined) {
            throw new Error(info === 31 ? `DAG-CBOR forbids indefinite lengths` : `reserved CBOR head`);
        }
        this.need(width);
        const offset = this.at;
        this.at += width;
        const value = width === 1 ? this.view.getUint8(offset) : width === 2 ? this.view.getUint16(offset) : width === 4 ? this.view.getUint32(offset) : this.view.getBigUint64(offset);
        const floor = width === 1 ? 24 : width === 2 ? 0x100 : width === 4 ? 0x10000 : 0x100000000;
        if (Number(value) < floor) {
            throw new Error(`DAG-CBOR needs the shortest integer head`);
        }
        return isCborBigint(value) && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value;
    }

    private head(): Head {
        this.need(1);
        const byte = this.view.getUint8(this.at++);
        return { major: byte >> 5, argument: byte & 31 };
    }

    // A length that fits what is left: each item takes at least one byte, so a count beyond that is a lie.
    private length(argument: number | bigint, per: number): number {
        if (isCborBigint(argument) || argument * per > this.bytes.length - this.at) {
            throw new Error(`DAG-CBOR length runs past the end`);
        }
        return argument;
    }

    item(depth: number): CborValue {
        if (depth > MAX_DEPTH) {
            throw new Error(`DAG-CBOR nests too deep`);
        }
        const { major, argument: info } = this.head();
        if (major === 7) {
            return this.simple(Number(info));
        }
        const argument = this.argument(Number(info));
        switch (major) {
            case 0:
                return argument;
            case 1:
                return this.negative(BigInt(argument));
            case 2:
                return this.take(this.length(argument, 1));
            case 3:
                return textOf(this.take(this.length(argument, 1)));
            case 4:
                return Array.from({ length: this.length(argument, 1) }, () => this.item(depth + 1));
            case 5:
                return this.map(this.length(argument, 2), depth);
            default:
                return this.tag(argument, depth);
        }
    }

    private negative(argument: bigint): number | bigint {
        const value = -1n - argument;
        return value >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(value) : value;
    }

    private simple(info: number): CborValue {
        if (info === 20 || info === 21) {
            return info === 21;
        }
        if (info === 22) {
            return null;
        }
        if (info !== 27) {
            throw new Error(info === 23 ? `DAG-CBOR forbids undefined` : `DAG-CBOR allows only float64, true, false and null`);
        }
        this.need(8);
        const value = this.view.getFloat64(this.at);
        this.at += 8;
        if (!Number.isFinite(value)) {
            throw new Error(`DAG-CBOR forbids NaN and infinity`);
        }
        return value;
    }

    private map(count: number, depth: number): CborMap {
        const map = new Map<string, CborValue>();
        let previous: Uint8Array | undefined;
        for (let index = 0; index < count; index++) {
            const { major, argument } = this.head();
            if (major !== 3) {
                throw new Error(`DAG-CBOR map keys are text`);
            }
            const raw = this.take(this.length(this.argument(Number(argument)), 1));
            if (previous !== undefined && compareKeys(previous, raw) >= 0) {
                throw new Error(`DAG-CBOR map keys out of canonical order, or repeated`);
            }
            previous = raw;
            map.set(textOf(raw), this.item(depth + 1));
        }
        return map;
    }

    private tag(argument: number | bigint, depth: number): CborLink {
        if (argument !== CID_TAG) {
            throw new Error(`DAG-CBOR allows only tag 42`);
        }
        const content = this.item(depth + 1);
        if (!(content instanceof Uint8Array) || content.length < 2 || content[0] !== 0) {
            throw new Error(`a CID link is a byte string starting with 0x00`);
        }
        return new CborLink(content.slice(1));
    }
}

// One DAG-CBOR value; throws on anything DAG-CBOR forbids, and on bytes left after it.
export const decodeCbor = (bytes: Uint8Array): CborValue => {
    const decoder = new Decoder(bytes);
    const value = decoder.item(0);
    if (!decoder.done()) {
        throw new Error(`bytes left after the DAG-CBOR value`);
    }
    return value;
};

class Encoder {
    private readonly chunks: Uint8Array[] = [];

    bytes(): Uint8Array {
        return new Uint8Array(Buffer.concat(this.chunks));
    }

    private head(major: number, argument: number | bigint): void {
        const value = BigInt(argument);
        if (value < 0n || value > 0xffffffffffffffffn) {
            throw new Error(`integer out of the 64-bit range`);
        }
        const top = major << 5;
        if (value < 24n) {
            this.chunks.push(new Uint8Array([top | Number(value)]));
            return;
        }
        const width = value < 0x100n ? 1 : value < 0x10000n ? 2 : value < 0x100000000n ? 4 : 8;
        const out = new Uint8Array(1 + width);
        const view = new DataView(out.buffer);
        out[0] = top | (width === 1 ? 24 : width === 2 ? 25 : width === 4 ? 26 : 27);
        if (width === 8) {
            view.setBigUint64(1, value);
        } else if (width === 4) {
            view.setUint32(1, Number(value));
        } else if (width === 2) {
            view.setUint16(1, Number(value));
        } else {
            view.setUint8(1, Number(value));
        }
        this.chunks.push(out);
    }

    private raw(major: number, data: Uint8Array): void {
        this.head(major, data.length);
        this.chunks.push(data);
    }

    private number(value: number): void {
        if (Number.isSafeInteger(value)) {
            this.head(value < 0 ? 1 : 0, value < 0 ? -1 - value : value);
            return;
        }
        if (!Number.isFinite(value) || Number.isInteger(value)) {
            throw new Error(`DAG-CBOR holds no NaN, infinity or unsafe integer as a number (use a bigint)`);
        }
        const out = new Uint8Array(9);
        out[0] = 0xfb;
        new DataView(out.buffer).setFloat64(1, value);
        this.chunks.push(out);
    }

    item(value: CborValue, depth: number): void {
        if (depth > MAX_DEPTH) {
            throw new Error(`DAG-CBOR nests too deep`);
        }
        if (isCborMap(value)) {
            this.map(value, depth);
        } else if (isCborList(value)) {
            this.list(value, depth);
        } else {
            this.scalar(value);
        }
    }

    private scalar(value: Exclude<CborValue, CborMap | readonly CborValue[]>): void {
        if (value === null || isBoolean(value)) {
            this.chunks.push(new Uint8Array([value === null ? 0xf6 : value ? 0xf5 : 0xf4]));
        } else if (isNumber(value)) {
            this.number(value);
        } else if (isCborBigint(value)) {
            this.head(value < 0n ? 1 : 0, value < 0n ? -1n - value : value);
        } else if (isCborText(value)) {
            this.raw(3, utf8Encoder.encode(value));
        } else if (value instanceof Uint8Array) {
            this.raw(2, value);
        } else {
            this.head(6, CID_TAG);
            this.raw(2, new Uint8Array([0, ...value.bytes]));
        }
    }

    private list(values: readonly CborValue[], depth: number): void {
        this.head(4, values.length);
        for (const entry of values) {
            this.item(entry, depth + 1);
        }
    }

    private map(map: CborMap, depth: number): void {
        const entries = [...map].map(([key, value]) => ({ key: utf8Encoder.encode(key), value })).sort((left, right) => compareKeys(left.key, right.key));
        this.head(5, entries.length);
        for (const { key, value } of entries) {
            this.raw(3, key);
            this.item(value, depth + 1);
        }
    }
}

// The canonical DAG-CBOR bytes of a value: map keys sorted, shortest heads, so equal values encode to equal bytes.
export const encodeCbor = (value: CborValue): Uint8Array => {
    const encoder = new Encoder();
    encoder.item(value, 0);
    return encoder.bytes();
};
