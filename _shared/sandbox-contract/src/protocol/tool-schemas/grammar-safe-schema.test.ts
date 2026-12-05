import { z } from "zod";
import { converterReadable } from "../peer-mcp-server.js";
import { grammarSafeListing, grammarSafeSchema, projectedSchema, REPETITION_KEPT } from "./grammar-safe-schema.js";
import { grammarUnsafe } from "./grammar-subset.js";
import { isObject, type Json, type JsonObject } from "./json.js";
import { ANY_TYPES } from "./schema-parts.js";
import { generatedSchema } from "./schema-fuzz.testing.js";

/* The projection of a tool's input schema into what llama.cpp's grammar converter reads, one construct at a time: what
   each becomes, and that what it becomes is inside the subset (grammar-subset.ts). The constructs are the ones the
   converter refuses or misreads, most of them as zod writes them, since zod is what nearly every tool here is built
   from. */

// Any object, and any value (an alternative per type), as the projection spells them.
const OPEN = { type: "object", additionalProperties: true };
const ANY = { anyOf: ANY_TYPES.map((type) => (type === "object" ? OPEN : { type })) };

// One parameter of a tool, projected: the tool's schema is always an object, so a construct is tried as a property.
const parameter = (schema: Json, required = false): Json | undefined => {
    const projected = projectedSchema({ type: "object", properties: { value: schema }, ...(required ? { required: ["value"] } : undefined) });
    expect(grammarUnsafe(projected)).toEqual([]);
    const properties = projected["properties"];
    return isObject(properties) ? properties["value"] : undefined;
};

const whole = (schema: Json): JsonObject => {
    const projected = projectedSchema(schema);
    expect(grammarUnsafe(projected)).toEqual([]);
    return projected;
};

// A zod schema as a tool publishes it (peer-mcp-server.ts `tool`, the SDK's own tools/list).
const published = (schema: z.ZodType): Json => {
    const { $schema: _dialect, ...rest } = z.toJSONSchema(schema, { io: "input" });
    return JSON.parse(JSON.stringify(rest));
};

describe("boolean subschemas", () => {
    test("a closed tuple is closed by its length: of one schema throughout, the array of it, with nothing lost", () => {
        const point = published(z.object({ point: z.tuple([z.number(), z.number()]) }));
        expect(grammarUnsafe(point)).toContain("#/properties/point/items: a schema must be an object, not false");
        const safe = {
            type: "object",
            properties: { point: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 } },
            required: ["point"],
        };
        expect(whole(point)).toEqual(safe);
        // What a peer's own server already repaired (peer-mcp-server.ts) comes to the same at the door.
        expect(whole(z.json().parse(converterReadable(point)))).toEqual(safe);
    });

    test("a closed tuple of several schemas holds any of them, and its order is said", () => {
        expect(parameter(published(z.tuple([z.string(), z.number()]).describe("A pair.")))).toEqual({
            description: "A pair. Items by position: string, number.",
            type: "array",
            items: { anyOf: [{ type: "string" }, { type: "number" }] },
            minItems: 2,
            maxItems: 2,
        });
    });

    test("a draft-07 tuple closed by additionalItems, as the Claude Agent SDK lists one, is closed by its length too", () => {
        expect(
            parameter({ type: "array", items: [{ type: "number" }, { type: "number" }], additionalItems: false, minItems: 2, maxItems: 2 }),
        ).toEqual({
            type: "array",
            items: { type: "number" },
            minItems: 2,
            maxItems: 2,
        });
        expect(parameter({ type: "array", items: [{ type: "string" }, { type: "number" }], additionalItems: false })).toEqual({
            type: "array",
            items: { anyOf: [{ type: "string" }, { type: "number" }] },
            maxItems: 2,
            description: "Items by position: string, number.",
        });
    });

    test("`true` is any value, spelled as an alternative per type", () => {
        expect(parameter(true)).toEqual(ANY);
    });

    test("a parameter nothing satisfies is left out, and is no longer required", () => {
        const projected = whole({
            type: "object",
            properties: { gone: false, never: { not: {} }, kept: { type: "string" } },
            required: ["gone", "never", "kept"],
        });
        expect(projected).toEqual({ type: "object", properties: { kept: { type: "string" } }, required: ["kept"] });
    });

    test("items nothing satisfies leave the empty array", () => {
        expect(parameter({ type: "array", items: false, minItems: 1 })).toEqual({ type: "array", maxItems: 0, items: ANY });
    });

    test("an empty schema where one is read means any value, never the old converter's object", () => {
        expect(parameter({ type: "object", additionalProperties: {} })).toEqual({ type: "object", additionalProperties: true });
        expect(parameter({ type: "array", items: {} })).toEqual({ type: "array", items: ANY });
        expect(parameter({ type: "object", additionalProperties: false })).toEqual({ type: "object", additionalProperties: false });
    });
});

describe("tuples that go on", () => {
    test("a rest schema is read in place of the positions, so the array takes any of them and the order is said", () => {
        expect(parameter(published(z.tuple([z.string()], z.number())))).toEqual({
            type: "array",
            items: { anyOf: [{ type: "string" }, { type: "number" }] },
            minItems: 1,
            description: "Items by position: string, then any number of number.",
        });
    });

    test("positions with nothing said after them leave an array of anything, and are said", () => {
        const open = { type: "array", prefixItems: [{ type: "string" }, { type: "integer" }] };
        const said = { type: "array", description: "Items by position: string, integer, then anything.", items: ANY };
        expect(parameter(open)).toEqual(said);
        expect(parameter({ ...open, items: true })).toEqual(said);
    });

    test("positions and a rest of one schema are the array of it", () => {
        expect(parameter(published(z.tuple([z.string(), z.string()], z.string())))).toEqual({
            type: "array",
            items: { type: "string" },
            minItems: 2,
        });
    });
});

describe("a missing type", () => {
    test("is an alternative per type when nothing implies one", () => {
        expect(parameter({})).toEqual(ANY);
        expect(parameter({ description: "Anything." })).toEqual({ description: "Anything.", ...ANY });
        expect(parameter(published(z.unknown().describe("whatever")))).toEqual({ description: "whatever", ...ANY });
    });

    test("is read off the keywords, as llama.cpp reads it", () => {
        expect(parameter({ properties: { a: { type: "string" } } })).toEqual({ properties: { a: { type: "string" } }, type: "object" });
        expect(parameter({ items: { type: "string" } })).toEqual({ items: { type: "string" }, type: "array" });
        expect(parameter({ minLength: 1 })).toEqual({ minLength: 1, type: "string" });
    });

    test("is filled from the listed values where they share one", () => {
        expect(parameter({ enum: ["a", "b"] })).toEqual({ enum: ["a", "b"], type: "string" });
        expect(parameter({ enum: ["a", 1, null] })).toEqual({ enum: ["a", 1, null] });
        expect(parameter({ const: 3 })).toEqual({ const: 3, type: "integer" });
    });

    test("is filled from the alternatives where they share one", () => {
        const objects = {
            anyOf: [
                { type: "object", properties: { a: { type: "string" } } },
                { type: "object", properties: { b: { type: "number" } } },
            ],
        };
        expect(parameter(objects)).toEqual({ type: "object", ...objects });
        const mixed = { description: "Maybe.", anyOf: [{ type: "string" }, { type: "null" }] };
        expect(parameter(mixed)).toEqual(mixed);
    });

    test("a type no reader knows is dropped for what the keywords imply", () => {
        expect(parameter({ type: "date", description: "When." })).toEqual({ description: "When.", ...ANY });
        expect(parameter({ type: ["string", "date"] })).toEqual({ type: "string" });
    });
});

describe("a list of types", () => {
    test("is an alternative per type: one chat template cannot be rendered for a list", () => {
        expect(parameter(published(z.string().nullable().describe("Maybe.")))).toEqual({
            description: "Maybe.",
            anyOf: [{ type: "string" }, { type: "null" }],
        });
    });

    test("each alternative takes the keywords its type reads", () => {
        expect(parameter({ type: ["string", "integer", "null"], maxLength: 5, minimum: 0 })).toEqual({
            anyOf: [{ type: "string", maxLength: 5 }, { type: "integer", minimum: 0 }, { type: "null" }],
        });
    });

    test("a list of one, or of a number and its integers, is one type", () => {
        expect(parameter({ type: ["string"] })).toEqual({ type: "string" });
        expect(parameter({ type: ["integer", "number"], minimum: 0 })).toEqual({ type: "number", minimum: 0 });
    });
});

describe("what a chat template walks", () => {
    // llama.cpp renders the model's own template over the tools, and fails the request where the template trips.
    test("a parameter that is only null lists the value: Hermes's template loops over a type it does not know", () => {
        expect(parameter({ type: "null", description: "Nothing." })).toEqual({ enum: [null], description: "Nothing." });
        expect(parameter(published(z.null()))).toEqual({ enum: [null] });
        expect(parameter({ type: "object", additionalProperties: { type: "null" } })).toEqual({
            type: "object",
            additionalProperties: { enum: [null] },
        });
        expect(parameter({ const: null })).toEqual({ const: null });
    });

    test("an object that names no properties says it takes any: the translator writes `properties: {}` into it, which llama.cpp reads as closed", () => {
        expect(parameter({ type: "object", description: "Free-form." })).toEqual({
            type: "object",
            description: "Free-form.",
            additionalProperties: true,
        });
        expect(parameter({ type: "object", properties: {} })).toEqual({ type: "object", properties: {} });
        expect(parameter({ anyOf: [{ type: "string" }, { type: "object" }] })).toEqual({ anyOf: [{ type: "string" }, OPEN] });
    });

    test("an array always names its items: the gpt-oss template reads a missing `items` as a method", () => {
        expect(parameter({ type: "array" })).toEqual({ type: "array", items: ANY });
        expect(parameter({ type: ["array", "null"], maxItems: 3 })).toEqual({
            anyOf: [{ type: "array", maxItems: 3, items: ANY }, { type: "null" }],
        });
        expect(parameter({ type: "array", items: { type: "array" } })).toEqual({ type: "array", items: { type: "array", items: ANY } });
    });

    test("listed arrays and a union of arrays carry no `type` beside them, which would be an array with no items", () => {
        expect(parameter({ type: "array", enum: [[1], [2]] })).toEqual({ enum: [[1], [2]] });
        const lists = {
            anyOf: [
                { type: "array", items: { type: "string" } },
                { type: "array", items: { type: "number" }, maxItems: 2 },
            ],
        };
        expect(parameter(lists)).toEqual(lists);
    });
});

describe("enum and const", () => {
    test("a list of no values is a parameter nothing satisfies", () => {
        expect(parameter({ enum: [] })).toBeUndefined();
    });

    test("a declared type that does not take the values gives way to theirs", () => {
        expect(parameter({ type: "string", enum: [1, 2] })).toEqual({ type: "integer", enum: [1, 2] });
        expect(parameter({ type: "number", enum: [1, 2] })).toEqual({ type: "number", enum: [1, 2] });
    });

    test("a value that holds $ref cannot be listed", () => {
        expect(parameter({ description: "A pointer.", enum: [{ $ref: "#/a" }] })).toEqual({ description: "A pointer.", ...ANY });
    });
});

describe("anyOf and oneOf", () => {
    test("what stands beside the alternatives is written into each, since it is dropped there", () => {
        expect(parameter({ type: "string", maxLength: 5, anyOf: [{ format: "email" }, { format: "uri" }] })).toEqual({
            type: "string",
            anyOf: [
                { type: "string", maxLength: 5, format: "email" },
                { type: "string", maxLength: 5, format: "uri" },
            ],
        });
    });

    test("alternatives the siblings rule out go, one left stands alone, and none is a parameter nothing satisfies", () => {
        expect(parameter({ type: "string", anyOf: [{ type: "string", minLength: 1 }, { type: "number" }] })).toEqual({
            type: "string",
            minLength: 1,
        });
        expect(parameter({ anyOf: [] })).toBeUndefined();
        expect(parameter({ oneOf: [{ type: "string" }, {}] })).toEqual(ANY);
    });

    test("a union as zod writes it stays as it is", () => {
        const union = published(z.union([z.object({ a: z.string() }), z.array(z.number())]));
        expect(parameter(union)).toEqual(union);
    });
});

describe("allOf", () => {
    test("is written out as the one schema its parts make", () => {
        expect(
            parameter({
                allOf: [
                    { type: "object", properties: { a: { type: "string" } }, required: ["a"] },
                    { type: "object", properties: { b: { type: "number" } }, required: ["b"] },
                ],
            }),
        ).toEqual({ type: "object", properties: { a: { type: "string" }, b: { type: "number" } }, required: ["a", "b"] });
        expect(parameter({ description: "Short.", allOf: [{ type: "string", minLength: 2 }, { maxLength: 5 }] })).toEqual({
            description: "Short.",
            type: "string",
            minLength: 2,
            maxLength: 5,
        });
    });

    test("parts nothing satisfies together are a parameter nothing satisfies", () => {
        expect(parameter({ allOf: [{ type: "string" }, { type: "number" }] })).toBeUndefined();
    });

    test("a minimum above the maximum never reaches the grammar, whose parser hangs on one", () => {
        expect(parameter({ allOf: [{ type: "string", minLength: 9 }, { maxLength: 3 }] })).toEqual({ type: "string", maxLength: 3 });
        expect(parameter({ type: "array", minItems: 5, maxItems: 2 })).toEqual({ type: "array", maxItems: 2, items: ANY });
    });
});

describe("not, if and the keywords no grammar says", () => {
    test("are dropped, and the rest of the schema stands", () => {
        expect(parameter({ type: "string", not: { enum: ["x"] } })).toEqual({ type: "string" });
        const conditional: Json = JSON.parse(
            '{"type":"object","if":{"required":["a"]},"then":{"required":["b"]},"else":false,"dependentSchemas":{"a":{}}}',
        );
        expect(parameter(conditional)).toEqual(OPEN);
        expect(parameter({ type: "array", contains: { type: "string" }, unevaluatedItems: false })).toEqual({ type: "array", items: ANY });
    });

    test("a keyword that cannot hold a schema rides along", () => {
        const noted = { type: "string", title: "Name", default: "x", examples: ["y"], readOnly: true, "x-order": 2 };
        expect(parameter(noted)).toEqual(noted);
    });

    test("a default that holds $ref does not: the old converter reads it as a reference", () => {
        expect(parameter({ type: "object", default: { $ref: "#/nowhere" }, examples: [{ a: { $ref: 1 } }] })).toEqual(OPEN);
    });
});

describe("$ref and $defs", () => {
    test("a reference is written out where it stands, and the definitions go", () => {
        const projected = whole({
            type: "object",
            properties: { from: { $ref: "#/$defs/Point", description: "Where it starts." }, to: { $ref: "#/$defs/Point" } },
            $defs: { Point: { type: "object", properties: { x: { type: "number" } }, description: "A point." } },
        });
        expect(projected).toEqual({
            type: "object",
            properties: {
                from: { description: "Where it starts.", type: "object", properties: { x: { type: "number" } } },
                to: { type: "object", properties: { x: { type: "number" } }, description: "A point." },
            },
        });
    });

    test("a schema that holds itself is written one level deep, then takes anything", () => {
        expect(parameter(published(z.json()))).toEqual(ANY);
        const tree = whole({ type: "object", properties: { name: { type: "string" }, children: { type: "array", items: { $ref: "#" } } } });
        expect(tree).toEqual({ type: "object", properties: { name: { type: "string" }, children: { type: "array", items: ANY } } });
    });

    test("a reference that names nothing here takes anything", () => {
        expect(parameter({ $ref: "https://example.com/schema.json", description: "Elsewhere." })).toEqual({ description: "Elsewhere.", ...ANY });
        expect(parameter({ $ref: "#/$defs/missing" })).toEqual(ANY);
    });

    test("a property named $ref cannot be named, so the object stays open for it", () => {
        expect(
            parameter({
                type: "object",
                properties: { $ref: { type: "string" }, a: { type: "string" } },
                required: ["$ref"],
                additionalProperties: false,
            }),
        ).toEqual({
            type: "object",
            properties: { a: { type: "string" } },
            required: [],
            additionalProperties: true,
        });
    });
});

describe("pattern and format", () => {
    test("a pattern moves into the description", () => {
        expect(
            parameter(
                published(
                    z
                        .string()
                        .regex(/^[a-z0-9-]+$/u)
                        .describe("A slug."),
                ),
            ),
        ).toEqual({
            type: "string",
            description: "A slug. Must match the pattern ^[a-z0-9-]+$",
        });
    });

    test("a format's own pattern goes, and the format says it", () => {
        expect(parameter(published(z.iso.datetime()))).toEqual({ type: "string", format: "date-time" });
        expect(parameter(published(z.uuid()))).toEqual({ type: "string", format: "uuid" });
    });

    test("a pattern too long to explain anything is dropped", () => {
        expect(parameter({ type: "string", pattern: `^${"a".repeat(200)}$` })).toEqual({ type: "string" });
    });

    test("a format that is not a string is dropped wherever it stands", () => {
        expect(parameter({ type: "string", format: 5 })).toEqual({ type: "string" });
        expect(parameter({ enum: ["a"], format: null })).toEqual({ enum: ["a"], type: "string" });
    });
});

describe("lengths and counts", () => {
    test("a bound past what the grammar should carry moves into the description", () => {
        expect(parameter(published(z.string().min(1).max(4096)))).toEqual({ type: "string", minLength: 1, description: "At most 4096 characters." });
        expect(parameter({ type: "array", items: { type: "string" }, minItems: 3000, maxItems: 5000 })).toEqual({
            type: "array",
            items: { type: "string" },
            description: "At least 3000 items. At most 5000 items.",
        });
    });

    test("a bound the grammar carries stays", () => {
        const bounded = { type: "string", minLength: 1, maxLength: REPETITION_KEPT };
        expect(parameter(bounded)).toEqual(bounded);
    });

    test("a bound that is no count is dropped", () => {
        expect(parameter({ type: "string", minLength: -1, maxLength: 2.5 })).toEqual({ type: "string" });
        expect(parameter({ type: "array", maxItems: "3" })).toEqual({ type: "array", items: ANY });
    });
});

describe("numbers", () => {
    test("zod's safe-integer bounds say nothing and go; a real bound stays", () => {
        expect(parameter(published(z.int()))).toEqual({ type: "integer" });
        expect(parameter(published(z.int().min(1).max(100)))).toEqual({ type: "integer", minimum: 1, maximum: 100 });
        expect(parameter(published(z.number().int().positive()))).toEqual({ type: "integer", exclusiveMinimum: 0 });
    });

    test("draft-04's boolean exclusivity becomes the bound itself", () => {
        expect(parameter({ type: "number", minimum: 0, exclusiveMinimum: true, maximum: 1, exclusiveMaximum: false })).toEqual({
            type: "number",
            exclusiveMinimum: 0,
            maximum: 1,
        });
    });

    test("a bound that is not a number is dropped", () => {
        expect(parameter({ type: "number", minimum: "1" })).toEqual({ type: "number" });
    });
});

describe("objects", () => {
    test("a record's key schema is not read, and goes", () => {
        expect(parameter(published(z.record(z.string(), z.string())))).toEqual({ type: "object", additionalProperties: { type: "string" } });
    });

    test("a record over listed keys names them as properties", () => {
        expect(parameter(published(z.record(z.enum(["a", "b"]), z.number())))).toEqual({
            type: "object",
            properties: { a: { type: "number" }, b: { type: "number" } },
            required: ["a", "b"],
            additionalProperties: false,
        });
    });

    test("keys matched by a pattern leave the object open", () => {
        expect(
            parameter({
                type: "object",
                properties: { a: { type: "string" } },
                patternProperties: { "^x-": { type: "string" } },
                additionalProperties: false,
            }),
        ).toEqual({
            type: "object",
            properties: { a: { type: "string" } },
            additionalProperties: true,
        });
    });

    test("more optional properties than one grammar chains leave any object", () => {
        const wide = (count: number): Json => ({
            type: "object",
            properties: Object.fromEntries(Array.from({ length: count }, (_, index) => [`p${index}`, { type: "string" }])),
            required: ["p0"],
        });
        expect(parameter(wide(257))).toEqual(wide(257));
        expect(parameter(wide(258))).toEqual(OPEN);
    });

    test("an open object keeps its names only while llama.cpp can write `any key but these`", () => {
        const long = { type: "object", properties: { ["x".repeat(129)]: { type: "string" } } };
        expect(parameter({ ...long, additionalProperties: true })).toEqual(long);
        expect(parameter({ ...long, additionalProperties: false })).toEqual({ ...long, additionalProperties: false });
        const many = {
            type: "object",
            properties: Object.fromEntries(Array.from({ length: 34 }, (_, index) => [`${index}`.padStart(30, "p"), { type: "string" }])),
        };
        expect(parameter({ ...many, additionalProperties: { type: "string" } })).toEqual(many);
    });

    test("a key named like a prototype member is an ordinary key", () => {
        // Parsed, as a server's listing is: written as a literal, `__proto__` would set the prototype instead.
        const odd = '{"type":"object","properties":{"__proto__":{"type":"string"},"constructor":{"type":"number"}},"required":["__proto__"]}';
        expect(JSON.stringify(parameter(JSON.parse(odd)))).toBe(odd);
    });

    test("`required` is the names it lists, once each", () => {
        expect(parameter({ type: "object", properties: { a: { type: "string" } }, required: ["a", "a", 3] })).toEqual({
            type: "object",
            properties: { a: { type: "string" } },
            required: ["a"],
        });
    });
});

describe("depth", () => {
    test("a schema nested past the limit takes anything from there down", () => {
        const nested = Array.from({ length: 200 }).reduce<Json>((inner) => ({ type: "object", properties: { next: inner } }), { type: "string" });
        const projected = whole(nested);
        expect(JSON.stringify(projected).length).toBeLessThan(JSON.stringify(nested).length / 4);
    });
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
            properties: { action: { type: "string", enum: ["add", "remove"] }, address: { type: "string" }, id: { type: "number" } },
            required: ["action"],
        });
    });

    test("anything that is not an object becomes the open object", () => {
        expect(whole({ type: "string", description: "Not arguments." })).toEqual({ description: "Not arguments.", ...OPEN });
        expect(whole(false)).toEqual(OPEN);
        expect(whole({})).toEqual(OPEN);
        expect(grammarSafeSchema(undefined)).toEqual(OPEN);
    });

    test("a schema already inside the subset comes back as it was published, key for key", () => {
        const tool = published(
            z.object({
                path: z.string().describe("Absolute path."),
                mode: z.enum(["read", "write"]).default("read"),
                lines: z.array(z.int().min(1).max(5000)).max(100).optional(),
                count: z.number().optional(),
                options: z.strictObject({ deep: z.boolean().optional() }).optional(),
            }),
        );
        expect(grammarUnsafe(tool)).toEqual([]);
        expect(JSON.stringify(grammarSafeSchema(tool))).toBe(JSON.stringify(tool));
    });
});

describe("a tools/list result", () => {
    test("has every tool's input schema projected and everything else as it came", () => {
        const listing = {
            tools: [
                {
                    name: "move",
                    description: "Move.",
                    inputSchema: published(z.object({ to: z.tuple([z.number(), z.number()]) })),
                    outputSchema: { type: "object", items: false },
                },
                { name: "ping", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
                { name: "bare" },
            ],
            nextCursor: "c",
        };
        expect(grammarSafeListing(listing)).toEqual({
            tools: [
                {
                    name: "move",
                    description: "Move.",
                    inputSchema: {
                        type: "object",
                        properties: { to: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 } },
                        required: ["to"],
                    },
                    outputSchema: { type: "object", items: false },
                },
                // The builds of 2025-12 refuse a tool with no description, so its name stands in.
                { name: "ping", description: "ping", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
                { name: "bare" },
            ],
            nextCursor: "c",
        });
    });

    test("a result that lists no tools is returned as it came", () => {
        const called = { content: [{ type: "text", text: "done" }] };
        expect(grammarSafeListing(called)).toBe(called);
    });
});

describe("whatever it is given", () => {
    // Schema-shaped noise: every keyword with right and wrong values, references that resolve, loop and dangle.
    const seeds = Array.from({ length: 4000 }, (_, index) => index + 1);

    test("what it returns is inside the subset", () => {
        const outside = seeds.flatMap((seed) => {
            const found = grammarUnsafe(projectedSchema(generatedSchema(seed)));
            return found.length === 0 ? [] : [`seed ${seed}: ${found[0]}`];
        });
        expect(outside).toEqual([]);
    });

    test("projecting it again changes nothing", () => {
        const moved = seeds.filter((seed) => {
            const once = projectedSchema(generatedSchema(seed));
            return JSON.stringify(projectedSchema(once)) !== JSON.stringify(once);
        });
        expect(moved).toEqual([]);
    });
});
