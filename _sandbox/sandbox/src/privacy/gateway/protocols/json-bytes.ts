/* JSON READ WHERE IT LIES: a walk over a request's UTF-8 bytes that finds where its members begin and end without
   decoding or parsing them. A Messages request is a conversation's whole history again, a megabyte at the median and
   five with a few screenshots, sent on every model call, and the gateway asks of it only where a handful of members sit:
   parsing it built the whole history as objects, twice a call, to read or drop a few dozen bytes.

   UTF-8 makes this safe: every byte of a character past ASCII is above 0x7F, so a quote, a brace or a backslash found
   here is one. The walk trusts the bytes to be JSON and throws where they stop making sense; a caller then leaves them as
   they came, for the provider to refuse. */

const QUOTE = 0x22;
const COMMA = 0x2c;
const COLON = 0x3a;
const OPEN_LIST = 0x5b;
const BACKSLASH = 0x5c;
const CLOSE_LIST = 0x5d;
const OPEN_RECORD = 0x7b;
const CLOSE_RECORD = 0x7d;

// How far a string is read byte by byte before the rest of it is searched for its quote: a call into the native search
// costs what about a hundred of these steps do, and pays for itself only on a long run (a base64 image).
const STEPPED = 256;

/** A range of the bytes, `from` included and `to` not. */
export interface ByteRange {
    readonly from: number;
    readonly to: number;
}

const broken = (at: number): Error => new Error(`not JSON at byte ${at}`);

const isSpace = (byte: number | undefined): boolean => byte === 0x20 || byte === 0x0a || byte === 0x0d || byte === 0x09;

const pastSpace = (bytes: Buffer, at: number): number => {
    let next = at;
    while (isSpace(bytes[next])) {
        next += 1;
    }
    return next;
};

// Where the string whose opening quote is at `at` ends, its closing quote included.
const stringEnd = (bytes: Buffer, at: number): number => {
    let next = at + 1;
    while (next < bytes.length) {
        const stepped = Math.min(bytes.length, next + STEPPED);
        while (next < stepped) {
            const byte = bytes[next];
            if (byte === QUOTE) {
                return next + 1;
            }
            next += byte === BACKSLASH ? 2 : 1;
        }
        const quote = bytes.indexOf(QUOTE, next);
        if (quote === -1) {
            break;
        }
        let escapes = quote;
        while (escapes > next && bytes[escapes - 1] === BACKSLASH) {
            escapes -= 1;
        }
        if ((quote - escapes) % 2 === 0) {
            return quote + 1;
        }
        next = quote + 1;
    }
    throw broken(at);
};

// Where the number or word starting at `at` ends: at whatever follows a value.
const wordEnd = (bytes: Buffer, at: number): number => {
    let next = at;
    while (next < bytes.length && bytes[next] !== COMMA && bytes[next] !== CLOSE_RECORD && bytes[next] !== CLOSE_LIST && !isSpace(bytes[next])) {
        next += 1;
    }
    if (next === at) {
        throw broken(at);
    }
    return next;
};

/** Where the value starting at `at` ends. */
export const valueEnd = (bytes: Buffer, at: number): number => {
    if (bytes[at] === QUOTE) {
        return stringEnd(bytes, at);
    }
    if (bytes[at] !== OPEN_RECORD && bytes[at] !== OPEN_LIST) {
        return wordEnd(bytes, at);
    }
    let depth = 0;
    let next = at;
    while (next < bytes.length) {
        const byte = bytes[next];
        if (byte === QUOTE) {
            next = stringEnd(bytes, next);
            continue;
        }
        next += 1;
        if (byte === OPEN_RECORD || byte === OPEN_LIST) {
            depth += 1;
        } else if (byte === CLOSE_RECORD || byte === CLOSE_LIST) {
            depth -= 1;
            if (depth === 0) {
                return next;
            }
        }
    }
    throw broken(at);
};

/** Where the request's own value starts. */
export const rootOf = (bytes: Buffer): number => pastSpace(bytes, 0);

export const isRecordAt = (bytes: Buffer, at: number): boolean => bytes[at] === OPEN_RECORD;

export const isListAt = (bytes: Buffer, at: number): boolean => bytes[at] === OPEN_LIST;

/** Whether the value at `at` is a string that starts with `prefix`, which holds nothing JSON escapes. */
export const isTextStarting = (bytes: Buffer, at: number, prefix: string): boolean =>
    bytes[at] === QUOTE && bytes.toString("latin1", at + 1, at + 1 + prefix.length) === prefix;

// What a walk over a record leaves out: the member of that name, its range (with the one comma that goes with it) put
// in `cuts`, in the order of the bytes.
export interface Dropped {
    readonly name: string;
    readonly cuts: ByteRange[];
}

/**
 * Walks the record at `at` and answers where it ends. `member` is told each member's name and where its value starts,
 * reads it and answers where it ends (`valueEnd` for one it has no use for).
 */
export const eachMember = (bytes: Buffer, at: number, member: (name: string, value: number) => number, dropped?: Dropped): number => {
    let next = pastSpace(bytes, at + 1);
    if (bytes[next] === CLOSE_RECORD) {
        return next + 1;
    }
    // Where the member before this one ended, and whether any so far stays: a dropped member takes the comma before it
    // when one stayed, and the one after it when it is the first.
    let previousEnd = next;
    let kept = false;
    for (;;) {
        const name = next;
        if (bytes[name] !== QUOTE) {
            throw broken(name);
        }
        const nameEnd = stringEnd(bytes, name);
        const colon = pastSpace(bytes, nameEnd);
        if (bytes[colon] !== COLON) {
            throw broken(colon);
        }
        const key = bytes.toString("utf8", name + 1, nameEnd - 1);
        const end = member(key, pastSpace(bytes, colon + 1));
        const separator = pastSpace(bytes, end);
        const last = bytes[separator] === CLOSE_RECORD;
        if (!last && bytes[separator] !== COMMA) {
            throw broken(separator);
        }
        next = last ? separator : pastSpace(bytes, separator + 1);
        if (dropped !== undefined && key === dropped.name) {
            dropped.cuts.push(kept ? { from: previousEnd, to: end } : { from: name, to: next });
        } else {
            kept = true;
        }
        previousEnd = end;
        if (last) {
            return separator + 1;
        }
    }
};

/** Walks the list at `at` as `eachMember` walks a record, and answers where it ends. */
export const eachItem = (bytes: Buffer, at: number, item: (value: number, index: number) => number): number => {
    let next = pastSpace(bytes, at + 1);
    if (bytes[next] === CLOSE_LIST) {
        return next + 1;
    }
    for (let index = 0; ; index += 1) {
        const separator = pastSpace(bytes, item(next, index));
        if (bytes[separator] === CLOSE_LIST) {
            return separator + 1;
        }
        if (bytes[separator] !== COMMA) {
            throw broken(separator);
        }
        next = pastSpace(bytes, separator + 1);
    }
};

/** What is left of `range` once `cuts` (inside it, in order) are taken out, piece by piece, over the same memory. */
export const pieces = (bytes: Buffer, range: ByteRange, cuts: readonly ByteRange[]): Buffer[] => {
    const left: Buffer[] = [];
    let from = range.from;
    for (const cut of cuts) {
        left.push(bytes.subarray(from, cut.from));
        from = cut.to;
    }
    left.push(bytes.subarray(from, range.to));
    return left;
};

/** The same memory as a Buffer, whose search and slices are native. */
export const asBuffer = (bytes: Uint8Array): Buffer => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
