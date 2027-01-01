/* D-BUS ON THE WIRE (2026-12-04): signatures, values marshalled by them, and whole messages, for dbus.ts's connection.
   Only what the Remote Desktop portal needs to be said and answered: every basic type, arrays, structs, dictionaries
   and variants. A message is written little-endian and read in whichever byte order its header names. */

export type DBusScalar = string | number | bigint | boolean;
// A dictionary reads as a Map whatever its key type; `ay` reads as a Buffer; a variant reads as the value it holds.
export type DBusValue = DBusScalar | Buffer | Variant | DBusValue[] | Map<DBusScalar, DBusValue>;

// A value whose D-Bus type the caller names, for a `v` slot: a JavaScript number alone could be any of eight types.
export class Variant {
    constructor(
        readonly signature: string,
        readonly value: DBusValue,
    ) {}
}

export class DBusError extends Error {
    constructor(
        readonly errorName: string,
        message: string,
    ) {
        super(message);
        this.name = "DBusError";
    }
}

const invalid = (message: string): DBusError => new DBusError("org.freedesktop.DBus.Error.InvalidArgs", message);

export const isText = (value: DBusValue | undefined): value is string => typeof value === "string";
export const isNumber = (value: DBusValue | undefined): value is number => typeof value === "number";
export const isList = (value: DBusValue | undefined): value is DBusValue[] => Array.isArray(value);
export const isDict = (value: DBusValue | undefined): value is Map<DBusScalar, DBusValue> => value instanceof Map;
const isBig = (value: DBusValue | undefined): value is bigint => typeof value === "bigint";
const isFlag = (value: DBusValue | undefined): value is boolean => typeof value === "boolean";

export interface TypeNode {
    readonly code: string;
    readonly children: readonly TypeNode[];
}

const BASIC = "ybnqiuxtdsoghv";

const parseOne = (signature: string, at: number): [TypeNode, number] => {
    const code = signature[at];
    if (code === undefined) {
        throw invalid(`Signature "${signature}" ends early.`);
    }
    if (code === "a") {
        const [child, next] = parseOne(signature, at + 1);
        return [{ code, children: [child] }, next];
    }
    if (code === "(" || code === "{") {
        const close = code === "(" ? ")" : "}";
        const children: TypeNode[] = [];
        let next = at + 1;
        while (signature[next] !== close) {
            const [child, after] = parseOne(signature, next);
            children.push(child);
            next = after;
        }
        if (children.length === 0 || (code === "{" && children.length !== 2)) {
            throw invalid(`Signature "${signature}" has a malformed container.`);
        }
        return [{ code, children }, next + 1];
    }
    if (BASIC.includes(code)) {
        return [{ code, children: [] }, at + 1];
    }
    throw invalid(`Signature "${signature}" has an unknown type "${code}".`);
};

// Cached signature ASTs: D-Bus calls reuse a small fixed set of signatures ("s", "o", "u", "g", "oa{sv}iu", ...).
const SIGNATURE_CACHE_LIMIT = 256;
const signatureCache = new Map<string, readonly TypeNode[]>();

// Every complete type in a signature, in order.
export const parseSignature = (signature: string): readonly TypeNode[] => {
    const cached = signatureCache.get(signature);
    if (cached !== undefined) {
        return cached;
    }
    const types: TypeNode[] = [];
    let at = 0;
    while (at < signature.length) {
        const [type, next] = parseOne(signature, at);
        types.push(type);
        at = next;
    }
    if (signatureCache.size >= SIGNATURE_CACHE_LIMIT) {
        signatureCache.clear();
    }
    signatureCache.set(signature, types);
    return types;
};

const toInteger = (value: DBusValue, code: string): number => {
    const number = isBig(value) ? Number(value) : isFlag(value) ? Number(value) : value;
    if (!isNumber(number) || !Number.isFinite(number)) {
        throw invalid(`A "${code}" needs a number.`);
    }
    return Math.trunc(number);
};

const toBig = (value: DBusValue, code: string): bigint => (isBig(value) ? value : BigInt(toInteger(value, code)));

const toFloat = (value: DBusValue): number => {
    if (!isNumber(value)) {
        throw invalid(`A "d" needs a number.`);
    }
    return value;
};

// The fixed-size types: their size, which is also their alignment, and how each is written and read.
interface FixedCodec {
    readonly size: number;
    readonly write: (buffer: Buffer, at: number, value: DBusValue) => void;
    readonly read: (buffer: Buffer, at: number, little: boolean) => DBusScalar;
}

const uint32 = (buffer: Buffer, at: number, little: boolean): number => (little ? buffer.readUInt32LE(at) : buffer.readUInt32BE(at));

const FIXED: ReadonlyMap<string, FixedCodec> = new Map<string, FixedCodec>([
    ["y", { size: 1, write: (b, at, v) => b.writeUInt8(toInteger(v, "y") & 0xff, at), read: (b, at) => b.readUInt8(at) }],
    ["b", { size: 4, write: (b, at, v) => b.writeUInt32LE(v === true ? 1 : 0, at), read: (b, at, little) => uint32(b, at, little) !== 0 }],
    ["n", { size: 2, write: (b, at, v) => b.writeInt16LE(toInteger(v, "n"), at), read: (b, at, little) => (little ? b.readInt16LE(at) : b.readInt16BE(at)) }],
    ["q", { size: 2, write: (b, at, v) => b.writeUInt16LE(toInteger(v, "q"), at), read: (b, at, little) => (little ? b.readUInt16LE(at) : b.readUInt16BE(at)) }],
    ["i", { size: 4, write: (b, at, v) => b.writeInt32LE(toInteger(v, "i"), at), read: (b, at, little) => (little ? b.readInt32LE(at) : b.readInt32BE(at)) }],
    ["u", { size: 4, write: (b, at, v) => b.writeUInt32LE(toInteger(v, "u"), at), read: uint32 }],
    ["h", { size: 4, write: (b, at, v) => b.writeUInt32LE(toInteger(v, "h"), at), read: uint32 }],
    ["x", { size: 8, write: (b, at, v) => b.writeBigInt64LE(toBig(v, "x"), at), read: (b, at, little) => (little ? b.readBigInt64LE(at) : b.readBigInt64BE(at)) }],
    ["t", { size: 8, write: (b, at, v) => b.writeBigUInt64LE(toBig(v, "t"), at), read: (b, at, little) => (little ? b.readBigUInt64LE(at) : b.readBigUInt64BE(at)) }],
    ["d", { size: 8, write: (b, at, v) => b.writeDoubleLE(toFloat(v), at), read: (b, at, little) => (little ? b.readDoubleLE(at) : b.readDoubleBE(at)) }],
]);

const alignment = (code: string): number => FIXED.get(code)?.size ?? (code === "(" || code === "{" ? 8 : code === "g" || code === "v" ? 1 : 4);

/* Writing. Offsets count from the start of the message, which is where D-Bus measures alignment; a body starts on a
   multiple of 8, so a body written on its own aligns the same. */
class Writer {
    #buffer = Buffer.allocUnsafe(256);
    #length = 0;

    get length(): number {
        return this.#length;
    }

    #room(bytes: number): void {
        if (this.#length + bytes <= this.#buffer.length) {
            return;
        }
        const grown = Buffer.allocUnsafe(Math.max(this.#buffer.length * 2, this.#length + bytes));
        this.#buffer.copy(grown, 0, 0, this.#length);
        this.#buffer = grown;
    }

    align(to: number): void {
        const pad = (to - (this.#length % to)) % to;
        if (pad === 0) {
            return;
        }
        this.#room(pad);
        this.#buffer.fill(0, this.#length, this.#length + pad);
        this.#length += pad;
    }

    fixed(code: string, value: DBusValue): void {
        const codec = FIXED.get(code);
        if (codec === undefined) {
            throw invalid(`"${code}" is not a fixed-size type.`);
        }
        this.align(codec.size);
        this.#room(codec.size);
        codec.write(this.#buffer, this.#length, value);
        this.#length += codec.size;
    }

    bytes4(b0: number, b1: number, b2: number, b3: number): void {
        this.#room(4);
        this.#buffer[this.#length] = b0;
        this.#buffer[this.#length + 1] = b1;
        this.#buffer[this.#length + 2] = b2;
        this.#buffer[this.#length + 3] = b3;
        this.#length += 4;
    }

    utf8NullTerminated(text: string, sizeCode: "y" | "u"): void {
        const byteLen = Buffer.byteLength(text, "utf8");
        this.fixed(sizeCode, byteLen);
        this.#room(byteLen + 1);
        if (byteLen > 0) {
            this.#buffer.write(text, this.#length, byteLen, "utf8");
        }
        this.#buffer[this.#length + byteLen] = 0;
        this.#length += byteLen + 1;
    }

    raw(bytes: Buffer): void {
        if (bytes.length === 0) {
            return;
        }
        this.#room(bytes.length);
        bytes.copy(this.#buffer, this.#length);
        this.#length += bytes.length;
    }

    patchUInt32(at: number, value: number): void {
        this.#buffer.writeUInt32LE(value, at);
    }

    result(): Buffer {
        return this.#buffer.subarray(0, this.#length);
    }
}

const writeString = (writer: Writer, value: DBusValue, code: string): void => {
    if (!isText(value)) {
        throw invalid(`A "${code}" needs a string.`);
    }
    writer.utf8NullTerminated(value, code === "g" ? "y" : "u");
};

const writeArray = (writer: Writer, element: TypeNode, value: DBusValue): void => {
    writer.fixed("u", 0);
    const lengthAt = writer.length - 4;
    writer.align(alignment(element.code));
    const start = writer.length;
    const [keyType, valueType] = element.children;
    if (element.code === "{" && keyType !== undefined && valueType !== undefined) {
        if (!isDict(value)) {
            throw invalid("A dictionary must be given as a Map.");
        }
        for (const [key, entry] of value) {
            writer.align(8);
            writeValue(writer, keyType, key);
            writeValue(writer, valueType, entry);
        }
    } else if (element.code === "y" && Buffer.isBuffer(value)) {
        writer.raw(value);
    } else if (isList(value)) {
        for (const item of value) {
            writeValue(writer, element, item);
        }
    } else {
        throw invalid("An array needs a list.");
    }
    writer.patchUInt32(lengthAt, writer.length - start);
};

const writeValue = (writer: Writer, type: TypeNode, value: DBusValue): void => {
    if (FIXED.has(type.code)) {
        writer.fixed(type.code, value);
        return;
    }
    switch (type.code) {
        case "s":
        case "o":
        case "g":
            return writeString(writer, value, type.code);
        case "v": {
            const [inner, ...rest] = value instanceof Variant ? parseSignature(value.signature) : [];
            if (!(value instanceof Variant) || inner === undefined || rest.length > 0) {
                throw invalid("A variant must be given as a Variant naming one complete type.");
            }
            writeString(writer, value.signature, "g");
            return writeValue(writer, inner, value.value);
        }
        case "(": {
            if (!isList(value) || value.length !== type.children.length) {
                throw invalid(`A struct needs a list of ${type.children.length} values.`);
            }
            writer.align(8);
            type.children.forEach((child, index) => writeValue(writer, child, value[index] ?? 0));
            return;
        }
        case "a":
            return writeArray(writer, type.children[0] ?? { code: "y", children: [] }, value);
        default:
            throw invalid(`Cannot write a "${type.code}".`);
    }
};

/* Reading, in either byte order: a message comes in its sender's, which on every machine this runs on is little-endian,
   but the header says, so it is read rather than assumed. */
class Reader {
    at: number;
    constructor(
        readonly buffer: Buffer,
        readonly little: boolean,
        at = 0,
    ) {
        this.at = at;
    }

    align(to: number): void {
        this.at += (to - (this.at % to)) % to;
    }

    fixed(code: string): DBusScalar {
        const codec = FIXED.get(code);
        if (codec === undefined) {
            throw invalid(`"${code}" is not a fixed-size type.`);
        }
        this.align(codec.size);
        if (this.at + codec.size > this.buffer.length) {
            throw invalid("The message ends inside a value.");
        }
        const value = codec.read(this.buffer, this.at, this.little);
        this.at += codec.size;
        return value;
    }

    count(code: string): number {
        const value = this.fixed(code);
        return isNumber(value) ? value : 0;
    }

    string(code: string): string {
        const length = this.count(code === "g" ? "y" : "u");
        const start = this.at;
        if (start + length + 1 > this.buffer.length) {
            throw invalid("The message ends inside a string.");
        }
        this.at = start + length + 1;
        return this.buffer.toString("utf8", start, start + length);
    }
}

const readArray = (reader: Reader, element: TypeNode): DBusValue => {
    const length = reader.count("u");
    reader.align(alignment(element.code));
    const end = reader.at + length;
    if (end > reader.buffer.length) {
        throw invalid("The message ends inside an array.");
    }
    if (element.code === "y") {
        reader.at = end;
        return Buffer.from(reader.buffer.subarray(end - length, end));
    }
    const [keyType, valueType] = element.children;
    if (element.code === "{" && keyType !== undefined && valueType !== undefined) {
        const entries = new Map<DBusScalar, DBusValue>();
        while (reader.at < end) {
            reader.align(8);
            const key = readValue(reader, keyType);
            entries.set(isText(key) || isNumber(key) || isBig(key) || isFlag(key) ? key : String(key), readValue(reader, valueType));
        }
        return entries;
    }
    const items: DBusValue[] = [];
    while (reader.at < end) {
        items.push(readValue(reader, element));
    }
    return items;
};

const readValue = (reader: Reader, type: TypeNode): DBusValue => {
    if (FIXED.has(type.code)) {
        return reader.fixed(type.code);
    }
    switch (type.code) {
        case "s":
        case "o":
        case "g":
            return reader.string(type.code);
        case "v": {
            const [inner] = parseSignature(reader.string("g"));
            return inner === undefined ? "" : readValue(reader, inner);
        }
        case "(":
            reader.align(8);
            return type.children.map((child) => readValue(reader, child));
        case "a":
            return readArray(reader, type.children[0] ?? { code: "y", children: [] });
        default:
            throw invalid(`Cannot read a "${type.code}".`);
    }
};

// The values of `body` laid out as `signature` says, on their own: the body of a message, and what a test reads back.
export const marshal = (signature: string, body: readonly DBusValue[]): Buffer => {
    const writer = new Writer();
    const types = parseSignature(signature);
    if (types.length !== body.length) {
        throw invalid(`Signature "${signature}" wants ${types.length} values, got ${body.length}.`);
    }
    types.forEach((type, index) => writeValue(writer, type, body[index] ?? 0));
    return writer.result();
};

export const unmarshal = (signature: string, bytes: Buffer, little = true): DBusValue[] => {
    const reader = new Reader(bytes, little);
    return parseSignature(signature).map((type) => readValue(reader, type));
};

export const MessageType = { call: 1, reply: 2, error: 3, signal: 4 } as const;
export const NO_REPLY_EXPECTED = 0x1;

export interface Message {
    readonly type: number;
    readonly flags: number;
    readonly serial: number;
    readonly path?: string | undefined;
    readonly interface?: string | undefined;
    readonly member?: string | undefined;
    readonly errorName?: string | undefined;
    readonly replySerial?: number | undefined;
    readonly destination?: string | undefined;
    readonly sender?: string | undefined;
    readonly signature: string;
    readonly body: readonly DBusValue[];
}

// Header field codes and the type each carries.
const FIELDS = [
    [1, "path", "o"],
    [2, "interface", "s"],
    [3, "member", "s"],
    [4, "errorName", "s"],
    [5, "replySerial", "u"],
    [6, "destination", "s"],
    [7, "sender", "s"],
    [8, "signature", "g"],
] as const;

const HEADER_FIELDS = parseOne("a(yv)", 0)[0];

export const encodeMessage = (message: Message): Buffer => {
    const body = message.signature === "" ? Buffer.alloc(0) : marshal(message.signature, message.body);
    const fields: DBusValue[] = [];
    for (const [code, key, signature] of FIELDS) {
        const value = message[key];
        if (value !== undefined && value !== "") {
            fields.push([code, new Variant(signature, value)]);
        }
    }
    const writer = new Writer();
    writer.bytes4(0x6c, message.type, message.flags, 1);
    writer.fixed("u", body.length);
    writer.fixed("u", message.serial);
    writeValue(writer, HEADER_FIELDS, fields);
    writer.align(8);
    writer.raw(body);
    return writer.result();
};

const headerOf = (fields: DBusValue): Map<number, DBusValue> => {
    const header = new Map<number, DBusValue>();
    for (const field of isList(fields) ? fields : []) {
        const [code, value] = isList(field) ? field : [];
        if (isNumber(code) && value !== undefined) {
            header.set(code, value);
        }
    }
    return header;
};

// One whole message off the front of `bytes`, and how many bytes it took; undefined while it has not all arrived.
export const decodeMessage = (bytes: Buffer): { message: Message; length: number } | undefined => {
    if (bytes.length < 16) {
        return undefined;
    }
    const little = bytes[0] === 0x6c;
    if (!little && bytes[0] !== 0x42) {
        throw invalid("The bus sent something that is not a D-Bus message.");
    }
    const bodyLength = uint32(bytes, 4, little);
    const headerEnd = Math.ceil((16 + uint32(bytes, 12, little)) / 8) * 8;
    const length = headerEnd + bodyLength;
    if (bytes.length < length) {
        return undefined;
    }
    const whole = bytes.subarray(0, length);
    const header = headerOf(readValue(new Reader(whole, little, 12), HEADER_FIELDS));
    const text = (code: number): string | undefined => {
        const value = header.get(code);
        return isText(value) ? value : undefined;
    };
    const signature = text(8) ?? "";
    const bodyReader = new Reader(whole, little, headerEnd);
    const replySerial = header.get(5);
    return {
        length,
        message: {
            type: bytes[1] ?? 0,
            flags: bytes[2] ?? 0,
            serial: uint32(bytes, 8, little),
            path: text(1),
            interface: text(2),
            member: text(3),
            errorName: text(4),
            replySerial: isNumber(replySerial) ? replySerial : undefined,
            destination: text(6),
            sender: text(7),
            signature,
            body: parseSignature(signature).map((type) => readValue(bodyReader, type)),
        },
    };
};
