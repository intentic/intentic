import { z } from "zod";

/* THE BYTES EVERYTHING IS HASHED OVER, and the encodings hashes travel in. Canonical JSON is RFC 8785's ordering (keys
   sorted by UTF-16 code units at every depth, no whitespace, numbers and strings as JSON.stringify writes them), the same
   spelling `@intentic/sandbox-contract/s2s` signs, so a value hashed here and signed there is one byte string. Pure
   functions on Uint8Array with no Buffer and no node:crypto: Node, Bun and a browser run the same code. */

const JsonSchema = z.json();
export type Json = z.infer<typeof JsonSchema>;

const byKey = <T>([a]: readonly [string, T], [b]: readonly [string, T]): number => (a < b ? -1 : a > b ? 1 : 0);
const notJson = (): never => {
    throw new TypeError("canonical JSON: the value is not JSON (an undefined, a NaN or an infinity in it?)");
};
const PRIMITIVES: ReadonlySet<unknown> = new Set([String.prototype, Number.prototype, Boolean.prototype]);

// One pass that both checks the value is JSON (what z.json() accepts: plain objects, arrays, strings, finite numbers,
// booleans, null) and spells it, since checking with the schema first copied every value hashed.
const serialize = <T>(value: T): string => {
    if (value === null) {
        return "null";
    }
    if (value === undefined) {
        return notJson();
    }
    if (Array.isArray(value)) {
        return `[${Array.from(value, (item) => serialize(item)).join(",")}]`;
    }
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype === Object.prototype || prototype === null) {
        const members = Object.entries(value).toSorted(byKey);
        return `{${members.map(([key, member]) => `${JSON.stringify(key)}:${serialize(member)}`).join(",")}}`;
    }
    const text: string | undefined = PRIMITIVES.has(prototype) ? JSON.stringify(value) : undefined;
    // JSON.stringify writes NaN and the infinities as null.
    return text === undefined || text === "null" ? notJson() : text;
};

// One spelling per value. Throws on what JSON cannot carry exactly (undefined, even as a member: leave the key out; NaN;
// the infinities), since each would hash a value other than the one meant.
export const canonicalJson = <T>(value: T): string => serialize(value);

const encoder = new TextEncoder();
export const utf8 = (text: string): Uint8Array => encoder.encode(text);
export const canonicalBytes = <T>(value: T): Uint8Array => utf8(canonicalJson(value));

export const concatBytes = (...parts: readonly Uint8Array[]): Uint8Array => {
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of parts) {
        out.set(part, at);
        at += part.length;
    }
    return out;
};

export const sameBytes = (left: Uint8Array, right: Uint8Array): boolean => left.length === right.length && left.every((byte, at) => byte === right[at]);

const HEX_DIGITS = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, "0"));
export const toHex = (bytes: Uint8Array): string => {
    let out = "";
    for (const byte of bytes) {
        out += HEX_DIGITS[byte] ?? "";
    }
    return out;
};
// Lowercase hex of an even length, or undefined.
export const fromHex = (text: string): Uint8Array | undefined => {
    if (!/^(?:[0-9a-f]{2})*$/u.test(text)) {
        return undefined;
    }
    const out = new Uint8Array(text.length / 2);
    for (let at = 0; at < out.length; at++) {
        out[at] = Number.parseInt(text.slice(at * 2, at * 2 + 2), 16);
    }
    return out;
};

// Standard base64 with padding, the encoding a tlog checkpoint writes its root in.
// One byte at a time: spread into one call, a long body is more arguments than some engines take.
export const toBase64 = (bytes: Uint8Array): string => {
    let binary = "";
    for (const byte of bytes) {
        binary += String.fromCodePoint(byte);
    }
    return btoa(binary);
};
// Only the one canonical spelling of the bytes, or undefined.
export const fromBase64 = (text: string): Uint8Array | undefined => {
    if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(text) || text.length % 4 !== 0) {
        return undefined;
    }
    const bytes = Uint8Array.from(atob(text), (char) => char.codePointAt(0) ?? 0);
    return toBase64(bytes) === text ? bytes : undefined;
};

// Base64url without padding, the encoding s2s/2 writes keys and signatures in (RFC 4648 §5).
export const toBase64Url = (bytes: Uint8Array): string => toBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
// Only the one canonical spelling of the bytes, or undefined.
export const fromBase64Url = (text: string): Uint8Array | undefined => {
    if (!/^[A-Za-z0-9_-]*$/u.test(text) || text.length % 4 === 1) {
        return undefined;
    }
    const padded = `${text.replaceAll("-", "+").replaceAll("_", "/")}${"=".repeat((4 - (text.length % 4)) % 4)}`;
    const bytes = fromBase64(padded);
    return bytes !== undefined && toBase64Url(bytes) === text ? bytes : undefined;
};

export const HEX32 = /^[0-9a-f]{64}$/u;
