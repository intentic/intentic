// A tool's input schema as JSON.parse leaves it. The projection (grammar-safe-schema.ts) reads it only through the guards
// below and builds a new value instead of editing it, so what a server published is still there for a turn that takes it
// as it is.
export type Json = string | number | boolean | null | readonly Json[] | JsonObject;
export interface JsonObject {
    readonly [key: string]: Json;
}

export const isObject = (value: Json | undefined): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value);
export const isList = (value: Json | undefined): value is readonly Json[] => Array.isArray(value);
export const isText = (value: Json | undefined): value is string => typeof value === "string";
export const isFlag = (value: Json | undefined): value is boolean => typeof value === "boolean";
export const isNumber = (value: Json | undefined): value is number => typeof value === "number" && Number.isFinite(value);
// A count as llama.cpp reads one (`get<int>()` on a non-negative integer).
export const isCount = (value: Json | undefined): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;
// A value that cannot hold a schema.
export const isScalar = (value: Json | undefined): value is string | number | boolean | null =>
    value !== undefined && !isObject(value) && !isList(value);

export const same = (a: Json | undefined, b: Json | undefined): boolean => JSON.stringify(a) === JSON.stringify(b);

export const distinct = <T extends Json>(values: readonly T[]): T[] =>
    values.filter((value, index) => values.findIndex((other) => same(other, value)) === index);

// The fields that hold a value, as an object. Built from entries, so a key named like a prototype member (`__proto__`,
// `constructor`) is an ordinary key, as it is in the JSON it came from.
export const present = (fields: { readonly [key: string]: Json | undefined }): JsonObject =>
    Object.fromEntries(Object.entries(fields).flatMap(([key, value]) => (value === undefined ? [] : [[key, value] as const])));
