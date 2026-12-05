import type { Json, JsonObject } from "./json.js";

// Schema-shaped noise for the projection's suites: every keyword it reads, each with the values a schema should carry
// there and the ones it should not (a boolean, a number, the wrong container), references that resolve, loop and
// dangle, and names a careless walker trips on. One seed is one schema, the same on every run.

const random = (seed: number): (() => number) => {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let mixed = state;
        mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
        mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
        return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
    };
};

const TYPES: readonly Json[] = ["string", "number", "integer", "boolean", "object", "array", "null", "date", 7];
const NAMES = ["a", "b", "kind", "$ref", "__proto__", "constructor", "x".repeat(140), "items", "type", "enum"];
const REFS: readonly Json[] = [
    "#",
    "#/$defs/A",
    "#/$defs/B",
    "#/properties/a",
    "#/missing",
    "https://example.com/s.json",
    "#/$defs/A/properties/a",
    5,
];
const PATTERNS = [String.raw`^\d+$`, "abc", "^(?=x)", "^[a-z]{1,3}$", "(", `^${"a".repeat(200)}$`];
const SCALARS: readonly Json[] = ["x", "y", 0, 1, -3, 2.5, true, false, null, 4096, 9007199254740991, -9007199254740991, "", 1e300];
const COUNTS: readonly Json[] = [0, 1, 2, 5, 300, 4096, 100000, -1, 2.5, "3", null, true];
const BOUNDS: readonly Json[] = [0, 1, -5, 10, 2.5, 9007199254740991, -9007199254740991, true, false, "1", 1e300, 2147483647];
const FORMATS: readonly Json[] = ["date-time", "email", "uuid", "uri", "made-up", 5, null];
const NOT_SCHEMAS: readonly Json[] = [true, false, null, 3, "string", []];

/** The schema-shaped value of one seed. */
export const generatedSchema = (seed: number): Json => {
    const next = random(seed);
    const pick = <T extends Json>(from: readonly T[]): T => {
        const picked = from[Math.floor(next() * from.length)];
        if (picked === undefined) {
            throw new Error("nothing to pick from");
        }
        return picked;
    };
    const chance = (odds: number): boolean => next() < odds;
    const some = <T>(most: number, make: () => T): T[] => Array.from({ length: Math.floor(next() * (most + 1)) }, make);

    const value = (depth: number): Json => {
        if (depth <= 0 || chance(0.6)) {
            return pick(SCALARS);
        }
        return chance(0.5) ? [value(depth - 1), value(depth - 1)] : { [pick(NAMES)]: value(depth - 1) };
    };

    const node = (depth: number): Json => {
        if (chance(0.06)) {
            return pick(NOT_SCHEMAS);
        }
        if (depth <= 0) {
            return chance(0.5) ? {} : { type: pick(TYPES) };
        }
        const below = (): Json => node(depth - 1);
        const fields: [string, Json][] = [];
        const add = (odds: number, key: string, make: () => Json): void => {
            if (chance(odds)) {
                fields.push([key, make()]);
            }
        };
        add(0.75, "type", () => (chance(0.2) ? some(3, () => pick(TYPES)) : pick(TYPES)));
        add(0.4, "description", () => (chance(0.9) ? "A thing." : 5));
        add(0.3, "properties", () => (chance(0.05) ? pick(SCALARS) : Object.fromEntries(some(3, () => [pick(NAMES), below()] as const))));
        add(0.2, "required", () => (chance(0.1) ? pick(SCALARS) : [pick(NAMES), pick(NAMES), chance(0.1) ? 3 : pick(NAMES)]));
        add(0.2, "additionalProperties", () => (chance(0.5) ? chance(0.5) : below()));
        add(0.08, "propertyNames", () => (chance(0.5) ? { enum: ["k1", "k2", chance(0.2) ? 3 : "k3"] } : { pattern: "^x" }));
        add(0.05, "patternProperties", () => ({ "^x": below() }));
        add(0.25, "items", () => (chance(0.15) ? chance(0.5) : chance(0.15) ? some(3, below) : below()));
        add(0.15, "prefixItems", () => (chance(0.05) ? pick(SCALARS) : some(3, below)));
        add(0.05, "additionalItems", () => (chance(0.5) ? chance(0.5) : below()));
        for (const key of ["minItems", "maxItems", "minLength", "maxLength"]) {
            add(0.12, key, () => pick(COUNTS));
        }
        for (const key of ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"]) {
            add(0.1, key, () => pick(BOUNDS));
        }
        add(0.1, "pattern", () => (chance(0.9) ? pick(PATTERNS) : 5));
        add(0.1, "format", () => pick(FORMATS));
        add(0.12, "enum", () => (chance(0.1) ? pick(SCALARS) : some(3, () => value(2))));
        add(0.06, "const", () => value(2));
        add(0.12, "anyOf", () => (chance(0.05) ? pick(SCALARS) : some(3, below)));
        add(0.08, "oneOf", () => (chance(0.05) ? pick(SCALARS) : some(3, below)));
        add(0.08, "allOf", () => (chance(0.05) ? pick(SCALARS) : some(3, below)));
        add(0.05, "not", () => (chance(0.5) ? {} : below()));
        add(0.03, "if", below);
        add(0.03, "else", below);
        add(0.1, "$ref", () => pick(REFS));
        add(0.06, "$defs", () => ({ A: below(), B: below() }));
        add(0.08, "default", () => value(3));
        add(0.04, "examples", () => [value(2)]);
        add(0.04, "title", () => "T");
        add(0.03, "nullable", () => true);
        add(0.03, "x-thing", () => value(3));
        add(0.03, "$schema", () => "https://json-schema.org/draft/2020-12/schema");
        add(0.03, "readOnly", () => true);
        const built: JsonObject = Object.fromEntries(fields);
        return built;
    };
    return node(5);
};
