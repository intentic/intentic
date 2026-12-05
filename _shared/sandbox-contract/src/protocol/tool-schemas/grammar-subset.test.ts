import { grammarUnsafe, LLAMACPP_REPETITION_THRESHOLD, NAME_LIMIT, namesStayOpen } from "./grammar-subset.js";
import type { Json } from "./json.js";

/* The check that mirrors what llama.cpp's grammar converter takes (the header of grammar-subset.ts cites its source):
   each construct a build refuses or misreads is found, and a schema written in the subset is not. Each row was run
   against the converter itself, four builds of it, and failed or was misread in at least one. */

const tool = (value: Json): Json => ({ type: "object", properties: { value } });

const REFUSED: readonly (readonly [string, Json, string])[] = [
    [
        "a closed tuple's `items: false`",
        tool({ type: "array", prefixItems: [{ type: "number" }], items: false }),
        "a schema must be an object, not false",
    ],
    ["a boolean property", tool(true), "a schema must be an object, not true"],
    ["a schema that names no type", tool({ description: "Anything." }), "a schema must name its type"],
    ["an empty schema, which the old converter reads as an object", tool({}), "a schema must name its type"],
    ["a type no reader knows", tool({ type: "date" }), "type must be one of"],
    ["an empty type list", tool({ type: [] }), "type must be one of"],
    ["a list of types, which the Hermes tool template is not rendered for", tool({ type: ["string", "null"] }), "type must be one of"],
    ["an empty enum", tool({ enum: [] }), "enum must not be empty"],
    ["an empty anyOf", tool({ anyOf: [] }), "anyOf must not be empty"],
    ["a keyword beside anyOf", tool({ maxLength: 3, anyOf: [{ type: "string" }] }), "maxLength beside anyOf would be dropped"],
    ["a $ref", tool({ $ref: "#/$defs/a" }), "$ref is not in the subset"],
    ["a property named $ref", { type: "object", properties: { $ref: { type: "string" } } }, "a property named $ref is read as a reference"],
    ["a default that holds $ref", tool({ type: "object", default: { $ref: "#/a" } }), "default holds a schema or a $ref"],
    ["$defs", { type: "object", $defs: { a: { type: "string" } } }, "$defs holds a schema or a $ref"],
    ["allOf", tool({ allOf: [{ type: "string" }] }), "allOf is not in the subset"],
    ["not", tool({ type: "string", not: { enum: ["x"] } }), "not holds a schema or a $ref"],
    ["a pattern", tool({ type: "string", pattern: String.raw`^\d+$` }), "pattern is not in the subset"],
    ["a format that is not a string", tool({ type: "string", format: 5 }), "format must be a string"],
    [
        "a length past the grammar's repetition threshold",
        tool({ type: "string", maxLength: 4096 }),
        `maxLength must be an integer from 0 to ${LLAMACPP_REPETITION_THRESHOLD}`,
    ],
    ["a count that is no integer", tool({ type: "array", maxItems: 2.5 }), "maxItems must be an integer"],
    ["a minimum above its maximum", tool({ type: "array", minItems: 5, maxItems: 2 }), "minItems is above maxItems"],
    ["a bound that is no number", tool({ type: "number", exclusiveMinimum: true }), "exclusiveMinimum must be a number"],
    ["zod's safe-integer bound", tool({ type: "integer", maximum: 9007199254740991 }), "maximum is past the int32 range"],
    [
        "a tuple's positions",
        tool({ type: "array", prefixItems: [{ type: "string" }], items: { type: "number" } }),
        "prefixItems is not in the subset",
    ],
    [
        "an object that names no properties, which the translator closes",
        tool({ type: "object" }),
        "an object that names no properties says additionalProperties",
    ],
    ["an array with no items, which the gpt-oss template is not rendered for", tool({ type: "array" }), "an array names its items, as one schema"],
    [
        "a list under items, which the GigaChat template is not rendered for",
        tool({ type: "array", items: [{ type: "string" }] }),
        "items must be one schema",
    ],
    [
        "a union of arrays that says so beside it",
        tool({ type: "array", anyOf: [{ type: "array", items: { type: "string" } }] }),
        "an array names its items",
    ],
    ["a parameter of type null, which the Hermes template is not rendered for", tool({ type: "null" }), "type null stands only on an alternative"],
    [
        "a long name on an open object",
        tool({ type: "object", properties: { ["x".repeat(NAME_LIMIT + 1)]: { type: "string" } }, additionalProperties: true }),
        "beside open additionalProperties",
    ],
    [
        "more optional properties than one grammar chains",
        tool({ type: "object", properties: Object.fromEntries(Array.from({ length: 257 }, (_, index) => [`p${index}`, { type: "string" }])) }),
        "optional properties",
    ],
    [
        "a union over the arguments",
        { type: "object", oneOf: [{ type: "object" }, { type: "object", properties: {} }] },
        "a tool's arguments are one object of properties",
    ],
    ["arguments that are not an object", { type: "string" }, "a tool's arguments are one object of properties"],
];

for (const [name, schema, finding] of REFUSED) {
    test(`finds ${name}`, () => {
        expect(grammarUnsafe(schema).join("\n")).toContain(finding);
    });
}

test("finds nesting past the limit", () => {
    const nested = Array.from({ length: 40 }).reduce<Json>((inner) => ({ type: "object", properties: { next: inner } }), { type: "string" });
    expect(grammarUnsafe(nested).join("\n")).toContain("nested more than 32 levels");
});

test("a schema written in the subset has nothing found", () => {
    const schema: Json = {
        type: "object",
        description: "Every form the subset holds.",
        properties: {
            text: { type: "string", minLength: 1, maxLength: 256, format: "date-time", description: "When.", default: "now" },
            count: { type: "integer", minimum: 0, exclusiveMaximum: 100 },
            ratio: { anyOf: [{ type: "number", maximum: 1e300 }, { type: "null" }] },
            mode: { type: "string", enum: ["a", "b"] },
            fixed: { type: "string", const: "only" },
            mixed: { enum: ["a", 1, null] },
            point: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 },
            nothing: { enum: [null] },
            tags: { type: "array", items: { type: "string" }, maxItems: 20 },
            either: { anyOf: [{ type: "string" }, { type: "object", properties: { a: { type: "boolean" } }, additionalProperties: false }] },
            env: { type: "object", additionalProperties: { type: "string" } },
            anything: {
                anyOf: [
                    { type: "string" },
                    { type: "number" },
                    { type: "boolean" },
                    { type: "object", additionalProperties: true },
                    { type: "array" },
                    { type: "null" },
                ],
            },
        },
        required: ["text", "count"],
        additionalProperties: false,
    };
    expect(grammarUnsafe(schema)).toEqual([]);
});

test("an open object keeps its names up to what `any key but these` can be written for", () => {
    // Measured on the converter: 33 names of 30 bytes convert and 34 do not; the limit here stops short of both.
    expect(namesStayOpen(Array.from({ length: 30 }, (_, index) => `${index}`.padStart(30, "p")))).toBe(true);
    expect(namesStayOpen(Array.from({ length: 34 }, (_, index) => `${index}`.padStart(30, "p")))).toBe(false);
    expect(namesStayOpen(["ż".repeat(NAME_LIMIT / 2)])).toBe(true);
    expect(namesStayOpen(["ż".repeat(NAME_LIMIT / 2 + 1)])).toBe(false);
});
