import { asBuffer, type ByteRange, eachItem, eachMember, isListAt, isRecordAt, pieces, rootOf, valueEnd } from "./json-bytes.js";

// The tool definitions of an Anthropic Messages request, less the one line in each that only a validator reads. Every
// MCP tool built from a zod schema declares its JSON-Schema dialect at the root of its `input_schema`
// (`"$schema": "https://json-schema.org/draft/2020-12/schema"`, about 17 tokens), and every call of a turn sends every
// loaded tool's again. The model reads parameters, not dialects, so it goes.
//
// Only the root's: a `$schema` deeper in is either a nested schema's own (rare) or a parameter that happens to carry the
// name, and the second one must stay. The line is cut out of the request's own bytes (json-bytes.ts), so everything else
// goes as it came and two requests of one conversation still send the same bytes: the provider's cache holds.

const DIALECT = "$schema";
const NAMED = `"${DIALECT}"`;

// Where each tool's root dialect line sits in the request, in order; none for a body that is not a request.
const dialectLines = (bytes: Buffer): ByteRange[] => {
    const cuts: ByteRange[] = [];
    const root = rootOf(bytes);
    if (!isRecordAt(bytes, root)) {
        return cuts;
    }
    const schema = (at: number): number =>
        isRecordAt(bytes, at) ? eachMember(bytes, at, (_name, value) => valueEnd(bytes, value), { name: DIALECT, cuts }) : valueEnd(bytes, at);
    const tool = (at: number): number =>
        isRecordAt(bytes, at) ? eachMember(bytes, at, (name, value) => (name === "input_schema" ? schema(value) : valueEnd(bytes, value))) : valueEnd(bytes, at);
    eachMember(bytes, root, (name, value) => (name === "tools" && isListAt(bytes, value) ? eachItem(bytes, value, tool) : valueEnd(bytes, value)));
    return cuts;
};

/** The request with each tool's root dialect line cut out; the very bytes given when no tool carries one, or when they
 *  are not a request's JSON, which is the provider's to refuse. */
export const compactAnthropicTools = (body: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> => {
    const bytes = asBuffer(body);
    if (!bytes.includes(NAMED)) {
        return body;
    }
    try {
        const cuts = dialectLines(bytes);
        return cuts.length === 0 ? body : Buffer.concat(pieces(bytes, { from: 0, to: bytes.length }, cuts));
    } catch {
        // allow(silent-catch): bytes that are not JSON are not this module's to judge, and go exactly as they came.
        return body;
    }
};
