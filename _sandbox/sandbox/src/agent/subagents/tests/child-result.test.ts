import { checkResult, type ResultSchema, resultSchemaFault, turnResult } from "../child-result.js";

// A child's structured result: which schemas a parent may name, how a value is held to one, and where a child that never
// called its tool is read for one.

const FINDINGS: ResultSchema = {
    type: "object",
    properties: {
        verdict: { type: "string", enum: ["real", "false-positive"] },
        line: { type: "integer", minimum: 1 },
        notes: { type: "array", items: { type: "string" }, maxItems: 3 },
    },
    required: ["verdict", "line"],
    additionalProperties: false,
};
const nested = (levels: number): ResultSchema => (levels === 0 ? { type: "string" } : { type: "array", items: nested(levels - 1) });

test("a schema of typed fields is taken", () => {
    expect(resultSchemaFault(FINDINGS)).toBeUndefined();
});

test.each([
    ["a regular expression", { type: "object", properties: { id: { type: "string", pattern: "^(a+)+$" } } }, "schema.properties.id.pattern: not a keyword"],
    ["a reference out of the document", { $ref: "#/definitions/x" }, "schema.$ref: not a keyword"],
    ["a schema for additional properties", { type: "object", additionalProperties: { type: "string" } }, "schema.additionalProperties: true or false"],
    ["more than ten levels", nested(11), "nested deeper than 10 levels"],
    ["one larger than a record", { type: "object", properties: Object.fromEntries(Array.from({ length: 800 }, (_, at) => [`field_${at}`, { type: "string", description: "x" }])) }, "keep it under 16000"],
] as const)("refuses %s, saying where", (_what, schema, fault) => {
    expect(resultSchemaFault(schema)).toContain(fault);
});

test("a value is held to the schema, every field off it named by its path", () => {
    expect(checkResult(FINDINGS, { verdict: "real", line: 12 })).toEqual({ value: { verdict: "real", line: 12 } });
    expect(checkResult(FINDINGS, { verdict: "maybe", line: 0 })).toEqual({ error: expect.stringMatching(/^verdict: .*; line: /u) });
    expect(checkResult(FINDINGS, { verdict: "real", line: 3, extra: true })).toEqual({ error: expect.stringContaining('"extra"') });
});

const REAL = { verdict: "real", line: 4 };
test.each([
    ["what its tool took, whatever its message says", { value: REAL }, '```json\n{"verdict": "false-positive", "line": 7}\n```', { value: REAL }],
    ["the last fenced JSON block", undefined, 'First:\n```json\n{"line": 1}\n```\nFinal:\n```json\n{"verdict": "real", "line": 4}\n```\n', { value: REAL }],
    ["the whole message where it is JSON alone", undefined, ' {"verdict": "real", "line": 4} ', { value: REAL }],
    ["nothing in prose", undefined, "I fixed it and the tests pass.", { error: expect.stringContaining("no JSON value") }],
    ["why JSON that does not match is none", undefined, '```json\n{"verdict": "real"}\n```', { error: expect.stringContaining("line: ") }],
])("a turn's result is %s", (_what, taken, closing, result) => {
    expect(turnResult(FINDINGS, taken, closing)).toEqual(result);
});
