import { z } from "zod";
import { converterReadable } from "../peer-mcp-server.js";
import { grammarSafeListing, grammarSafeSchema, projectedSchema, REPETITION_KEPT } from "./grammar-safe-schema.js";
import { grammarUnsafe } from "./grammar-subset.js";
import { isObject, type Json, type JsonObject } from "./json.js";
import { ANY_TYPES } from "./schema-parts.js";
import { generatedSchema } from "./schema-fuzz.testing.js";

/* The projection of a tool's input schema into what llama.cpp's grammar converter reads. The generated schemas at the
   end hold that whatever comes out is inside the subset (grammar-subset.ts); the rows here hold that it still says what
   went in, a construct at a time, most of them as zod writes them, since zod is what nearly every tool here is built from. */

// Any object, and any value (an alternative per type), as the projection spells them.
const OPEN = { type: "object", additionalProperties: true };
const ANY = { anyOf: ANY_TYPES.map((type) => (type === "object" ? OPEN : { type })) };
const TEXT = { type: "string" };
const NUMBER = { type: "number" };

const whole = (schema: Json): JsonObject => {
    const projected = projectedSchema(schema);
    expect(grammarUnsafe(projected)).toEqual([]);
    return projected;
};

// One parameter of a tool, projected: the tool's schema is always an object, so a construct is tried as a property.
// Undefined is a parameter nothing satisfies, left out.
const parameter = (schema: Json): Json | undefined => {
    const properties = whole({ type: "object", properties: { value: schema } })["properties"];
    return isObject(properties) ? properties["value"] : undefined;
};

// A zod schema as a tool publishes it (peer-mcp-server.ts `tool`, the SDK's own tools/list).
const published = (schema: z.ZodType): Json => {
    const { $schema: _dialect, ...rest } = z.toJSONSchema(schema, { io: "input" });
    return JSON.parse(JSON.stringify(rest));
};

const wide = (count: number): JsonObject => ({
    type: "object",
    properties: Object.fromEntries(Array.from({ length: count }, (_, index) => [`p${index}`, TEXT])),
    required: ["p0"],
});

test.each<[string, Json, Json | undefined]>([
    // Boolean schemas and tuples: closed by length, the order said where the positions differ.
    [
        "a closed tuple of several schemas",
        published(z.tuple([z.string(), z.number()]).describe("A pair.")),
        { description: "A pair. Items by position: string, number.", type: "array", items: { anyOf: [TEXT, NUMBER] }, minItems: 2, maxItems: 2 },
    ],
    [
        "a draft-07 tuple, as the Claude Agent SDK lists one",
        { type: "array", items: [NUMBER, NUMBER], additionalItems: false, minItems: 2, maxItems: 2 },
        { type: "array", items: NUMBER, minItems: 2, maxItems: 2 },
    ],
    [
        "a tuple that goes on",
        published(z.tuple([z.string()], z.number())),
        { type: "array", items: { anyOf: [TEXT, NUMBER] }, minItems: 1, description: "Items by position: string, then any number of number." },
    ],
    [
        "positions with nothing said after them",
        { type: "array", prefixItems: [TEXT, { type: "integer" }] },
        { type: "array", description: "Items by position: string, integer, then anything.", items: ANY },
    ],
    ["true", true, ANY],
    ["items nothing satisfies", { type: "array", items: false, minItems: 1 }, { type: "array", maxItems: 0, items: ANY }],
    ["an empty additionalProperties", { type: "object", additionalProperties: {} }, OPEN],
    ["a closed object", { type: "object", additionalProperties: false }, { type: "object", additionalProperties: false }],

    // A type that is missing, unknown or a list.
    ["nothing said", { description: "Anything." }, { description: "Anything.", ...ANY }],
    ["a type the keywords imply", { items: TEXT }, { items: TEXT, type: "array" }],
    ["a type the listed values share", { enum: ["a", "b"] }, { enum: ["a", "b"], type: "string" }],
    ["listed values that share none", { enum: ["a", 1, null] }, { enum: ["a", 1, null] }],
    ["a type that does not take the listed values", { type: "string", enum: [1, 2] }, { type: "integer", enum: [1, 2] }],
    ["a type no reader knows", { type: ["string", "date"] }, TEXT],
    [
        "a list of types, each with the keywords it reads",
        { type: ["string", "integer", "null"], maxLength: 5, minimum: 0 },
        { anyOf: [{ type: "string", maxLength: 5 }, { type: "integer", minimum: 0 }, { type: "null" }] },
    ],
    ["a number and its integers", { type: ["integer", "number"], minimum: 0 }, { type: "number", minimum: 0 }],

    // What a model's own chat template trips on, which fails the request.
    ["a parameter that is only null (Hermes)", published(z.null()), { enum: [null] }],
    ["an object that names no properties, which the translator would close", { type: "object", description: "Free." }, { description: "Free.", ...OPEN }],
    ["an array that names no items (gpt-oss)", { type: ["array", "null"], maxItems: 3 }, { anyOf: [{ type: "array", maxItems: 3, items: ANY }, { type: "null" }] }],
    ["listed arrays", { type: "array", enum: [[1], [2]] }, { enum: [[1], [2]] }],

    // Unions and intersections.
    ["a union as zod writes it", published(z.union([z.object({ a: z.string() }), z.number()])), published(z.union([z.object({ a: z.string() }), z.number()]))],
    [
        "what stands beside the alternatives",
        { type: "string", maxLength: 5, anyOf: [{ format: "email" }, { format: "uri" }] },
        {
            type: "string",
            anyOf: [
                { type: "string", maxLength: 5, format: "email" },
                { type: "string", maxLength: 5, format: "uri" },
            ],
        },
    ],
    ["alternatives the siblings rule out", { type: "string", anyOf: [{ type: "string", minLength: 1 }, NUMBER] }, { type: "string", minLength: 1 }],
    ["no alternative", { anyOf: [] }, undefined],
    ["no listed value", { enum: [] }, undefined],
    [
        "allOf",
        {
            allOf: [
                { type: "object", properties: { a: TEXT }, required: ["a"] },
                { type: "object", properties: { b: NUMBER }, required: ["b"] },
            ],
        },
        { type: "object", properties: { a: TEXT, b: NUMBER }, required: ["a", "b"] },
    ],
    ["allOf nothing satisfies", { allOf: [TEXT, NUMBER] }, undefined],
    // The grammar's parser hangs on one.
    ["a minimum above the maximum", { allOf: [{ type: "string", minLength: 9 }, { maxLength: 3 }] }, { type: "string", maxLength: 3 }],

    // What no grammar says is dropped, or said in the description.
    ["not", { type: "string", not: { enum: ["x"] } }, TEXT],
    ["annotations", { type: "string", title: "Name", default: "x", "x-order": 2 }, { type: "string", title: "Name", default: "x", "x-order": 2 }],
    ["a default that holds $ref, which the old converter follows", { type: "object", default: { $ref: "#/nowhere" } }, OPEN],
    ["a pattern", { type: "string", description: "A slug.", pattern: "^[a-z]+$" }, { type: "string", description: "A slug. Must match the pattern ^[a-z]+$" }],
    ["a pattern too long to explain anything", { type: "string", pattern: `^${"a".repeat(200)}$` }, TEXT],
    ["a format and its own pattern", published(z.iso.datetime()), { type: "string", format: "date-time" }],
    ["a bound past what the grammar should carry", published(z.string().min(1).max(4096)), { type: "string", minLength: 1, description: "At most 4096 characters." }],
    ["a bound the grammar carries", { type: "string", maxLength: REPETITION_KEPT }, { type: "string", maxLength: REPETITION_KEPT }],
    ["a bound that is no count", { type: "string", minLength: -1, maxLength: 2.5 }, TEXT],
    ["zod's safe-integer bounds", published(z.int()), { type: "integer" }],
    ["a real bound", published(z.int().min(1).max(100)), { type: "integer", minimum: 1, maximum: 100 }],
    [
        "draft-04's boolean exclusivity",
        { type: "number", minimum: 0, exclusiveMinimum: true, maximum: 1, exclusiveMaximum: false },
        { type: "number", exclusiveMinimum: 0, maximum: 1 },
    ],

    // Objects.
    ["a record", published(z.record(z.string(), z.string())), { type: "object", additionalProperties: TEXT }],
    [
        "a record over listed keys",
        published(z.record(z.enum(["a", "b"]), z.number())),
        { type: "object", properties: { a: NUMBER, b: NUMBER }, required: ["a", "b"], additionalProperties: false },
    ],
    [
        "keys matched by a pattern, which leave it open",
        { type: "object", properties: { a: TEXT }, patternProperties: { "^x-": TEXT }, additionalProperties: false },
        { type: "object", properties: { a: TEXT }, additionalProperties: true },
    ],
    [
        "a property named $ref, which cannot be named",
        { type: "object", properties: { $ref: TEXT, a: TEXT }, required: ["$ref"], additionalProperties: false },
        { type: "object", properties: { a: TEXT }, required: [], additionalProperties: true },
    ],
    ["as many optional properties as one grammar chains", wide(257), wide(257)],
    ["more than that", wide(258), OPEN],

    // References.
    ["a schema that holds itself", published(z.json()), ANY],
    ["a reference that names nothing here", { $ref: "https://example.com/schema.json", description: "Elsewhere." }, { description: "Elsewhere.", ...ANY }],
])("%s", (_name, schema, expected) => {
    expect(parameter(schema)).toEqual(expected as Json);
});

test("a closed tuple keeps its length whether it comes as zod wrote it or as a peer's server already repaired it", () => {
    const point = published(z.object({ point: z.tuple([z.number(), z.number()]) }));
    const safe = { type: "object", properties: { point: { type: "array", items: NUMBER, minItems: 2, maxItems: 2 } }, required: ["point"] };
    expect(whole(point)).toEqual(safe);
    expect(whole(z.json().parse(converterReadable(point)))).toEqual(safe);
});

test("a parameter nothing satisfies is no longer required, and a name is required once", () => {
    const properties = { gone: false, never: { not: {} }, kept: TEXT };
    expect(whole({ type: "object", properties, required: ["gone", "never", "kept", "kept", 3] })).toEqual({
        type: "object",
        properties: { kept: TEXT },
        required: ["kept"],
    });
});

test("a reference is written out where it stands, and the definitions go", () => {
    const projected = whole({
        type: "object",
        properties: { from: { $ref: "#/$defs/Point", description: "Where it starts." }, to: { $ref: "#/$defs/Point" } },
        $defs: { Point: { type: "object", properties: { x: NUMBER }, description: "A point." } },
    });
    expect(projected).toEqual({
        type: "object",
        properties: {
            from: { description: "Where it starts.", type: "object", properties: { x: NUMBER } },
            to: { type: "object", properties: { x: NUMBER }, description: "A point." },
        },
    });
});

test("a key named like a prototype member is an ordinary key", () => {
    // Parsed, as a server's listing is: written as a literal, `__proto__` would set the prototype instead.
    const odd = '{"type":"object","properties":{"__proto__":{"type":"string"},"constructor":{"type":"number"}},"required":["__proto__"]}';
    expect(JSON.stringify(parameter(JSON.parse(odd)))).toBe(odd);
});

describe("a tool's arguments", () => {
    test("a union of objects over them is merged into the one object that admits each, and its forms are said", () => {
        const tool = published(
            z.discriminatedUnion("action", [
                z.object({ action: z.literal("add"), address: z.string() }),
                z.object({ action: z.literal("remove"), id: z.number() }),
            ]),
        );
        expect(whole(tool)).toEqual({
            description: 'One of 2 forms, by required keys: action="add", address | action="remove", id.',
            type: "object",
            properties: { action: { type: "string", enum: ["add", "remove"] }, address: TEXT, id: NUMBER },
            required: ["action"],
        });
    });

    test("anything that is not an object becomes the open object", () => {
        for (const schema of [TEXT, false, {}]) {
            expect(whole(schema)).toEqual(OPEN);
        }
        expect(grammarSafeSchema(undefined)).toEqual(OPEN);
    });

    test("a schema already inside the subset comes back as it was published, key for key", () => {
        const tool = published(
            z.object({
                path: z.string().describe("Absolute path."),
                mode: z.enum(["read", "write"]).default("read"),
                lines: z.array(z.int().min(1).max(5000)).max(100).optional(),
                options: z.strictObject({ deep: z.boolean().optional() }).optional(),
            }),
        );
        expect(JSON.stringify(grammarSafeSchema(tool))).toBe(JSON.stringify(tool));
    });
});

test("a tools/list result has every input schema projected and everything else as it came", () => {
    const move = { name: "move", description: "Move.", outputSchema: { type: "object", items: false } };
    const ping = { name: "ping", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } };
    const listing = {
        tools: [{ ...move, inputSchema: published(z.object({ to: z.tuple([z.number(), z.number()]) })) }, ping, { name: "bare" }],
        nextCursor: "c",
    };
    const to = { type: "array", items: NUMBER, minItems: 2, maxItems: 2 };
    expect(grammarSafeListing(listing)).toEqual({
        tools: [
            { ...move, inputSchema: { type: "object", properties: { to }, required: ["to"] } },
            // The builds of 2025-12 refuse a tool with no description, so its name stands in.
            { ...ping, description: "ping" },
            { name: "bare" },
        ],
        nextCursor: "c",
    });
    const called = { content: [{ type: "text", text: "done" }] };
    expect(grammarSafeListing(called)).toBe(called);
});

test("whatever it is given, what it returns is inside the subset, and projecting that again changes nothing", () => {
    // Schema-shaped noise: every keyword with right and wrong values, references that resolve, loop and dangle.
    const broken = Array.from({ length: 4000 }, (_, seed) => seed + 1).flatMap((seed) => {
        const once = projectedSchema(generatedSchema(seed));
        const moved = JSON.stringify(projectedSchema(once)) === JSON.stringify(once) ? [] : ["projecting it again changed it"];
        return [...grammarUnsafe(once), ...moved].map((finding) => `seed ${seed}: ${finding}`);
    });
    expect(broken).toEqual([]);
    const nested = Array.from({ length: 200 }).reduce<Json>((inner) => ({ type: "object", properties: { next: inner } }), TEXT);
    expect(JSON.stringify(whole(nested)).length).toBeLessThan(JSON.stringify(nested).length / 4);
});
