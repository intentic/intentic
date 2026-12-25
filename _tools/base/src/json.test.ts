import { type JsonValue, parseJsonOr, parseJsonWith, type SafeParser } from "./json.js";

// zod's result shape, without the dependency: whole numbers only.
const portSchema: SafeParser<number> = {
    safeParse: (value: JsonValue) => (Number.isInteger(value) ? { success: true, data: Number(value) } : { success: false }),
};

test("parses JSON, falsy values included, and answers the fallback only for text that is not JSON", () => {
    expect([`{"a":[1,null]}`, "0", "null", `""`, "false"].map((text) => parseJsonOr(text, "fallback"))).toEqual([{ a: [1, null] }, 0, null, "", false]);
    expect(["", "{", "undefined", `{"a":1}x`].map((text) => parseJsonOr(text, "fallback"))).toEqual(Array.from({ length: 4 }, () => "fallback"));
});

test("a schema reads the value, and refused or unreadable text is undefined", () => {
    expect(["8080", "0", `"8080"`, "null", "80 80"].map((text) => parseJsonWith(text, portSchema))).toEqual([8080, 0, undefined, undefined, undefined]);
});

test("rethrows what is not a SyntaxError", () => {
    // SAFETY: JSON.parse coerces its argument with ToString, which this object makes throw.
    const bug = { toString: () => { throw new TypeError("no text here"); } } as unknown as string;
    expect(() => parseJsonOr(bug, "fallback")).toThrow(TypeError);
});
