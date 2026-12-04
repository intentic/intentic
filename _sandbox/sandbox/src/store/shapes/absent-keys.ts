import type { JsonValue } from "@intentic/base/json";
import { convertDocument } from "@intentic/sandbox-contract/documents";
import { z } from "zod";
import type { DocumentSpec } from "../evolution/documents.js";

// What a stored unit (the file, or one entry or record value of it) that never wrote a top-level key reads that key
// as: the document's conversions run over an empty unit first, so a `pinDefault` (and a rename it feeds) answers before
// the schema's own default does. The defaults record (default-releases.ts) freezes these by release, so a changed
// `.default(…)` that would silently change what every file that never wrote the key means fails a test until a
// conversion keeps the old value. Only a document whose schema is one object has keys to read; a union, a record or a
// list answers undefined.

// One own property per top-level key of the schema: the JSON value it reads as, with object keys sorted, or undefined
// when it reads as absent (an optional key with no default, or a required one).
export type AbsentKeys = Readonly<Record<string, JsonValue | undefined>>;

type JsonObject = { readonly [key: string]: JsonValue };

const isJsonObject = (value: JsonValue): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value);

// A JSON value with every object's keys sorted, so two spellings of one default compare equal and record alike.
export const canonical = (value: JsonValue): JsonValue => {
    if (Array.isArray(value)) {
        return value.map(canonical);
    }
    if (isJsonObject(value)) {
        return Object.fromEntries(
            Object.keys(value)
                .toSorted()
                .map((key) => [key, canonical(value[key] ?? null)]),
        );
    }
    return value;
};

export const sameValue = (a: JsonValue | undefined, b: JsonValue | undefined): boolean =>
    a === undefined || b === undefined ? a === b : JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

const JsonUnit = z.record(z.string(), z.json());

// The empty unit after the document's conversions: an empty one when a conversion throws on it, since no file that
// fails to convert reads at all.
const convertedEmpty = (history: DocumentSpec["history"]): Readonly<Record<string, JsonValue>> => {
    try {
        return JsonUnit.safeParse(convertDocument(history, "object", {}).value).data ?? {};
    } catch {
        // allow(silent-catch): a conversion that cannot read an empty unit pins nothing, and the schema's defaults answer
        return {};
    }
};

// What one property reads `raw` as, as a file would hold it: undefined for nothing, or for a value JSON cannot spell
// (a function, a bigint), which no file could have held either.
const readAs = (property: z.ZodType, raw: JsonValue | undefined): JsonValue | undefined => {
    const parsed = property.safeParse(raw);
    if (!parsed.success) {
        return raw === undefined ? undefined : canonical(raw);
    }
    try {
        const text = parsed.data === undefined ? undefined : JSON.stringify(parsed.data);
        const json = text === undefined ? undefined : z.json().safeParse(JSON.parse(text)).data;
        return json === undefined ? undefined : canonical(json);
    } catch {
        // allow(silent-catch): a value JSON cannot spell (a bigint, a cycle) is none a file could have held
        return undefined;
    }
};

export const absentKeys = (spec: Pick<DocumentSpec, "schema" | "history">): AbsentKeys | undefined => {
    if (!(spec.schema instanceof z.ZodObject)) {
        return undefined;
    }
    const converted = convertedEmpty(spec.history);
    return Object.fromEntries(
        Object.entries(spec.schema.shape).map(([key, property]) => {
            const value = readAs(property, converted[key]);
            // A default computed afresh on every read (a timestamp, an id) is no constant a file could have relied on.
            return [key, sameValue(value, readAs(property, converted[key])) ? value : undefined];
        }),
    );
};
