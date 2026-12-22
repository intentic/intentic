import { z } from "zod";
import { pinDefault, rename, retype } from "../evolution/conversions.js";
import { defineDocument } from "../evolution/documents.js";
import { absentKeys } from "../evolution/absent-keys.js";
import { type Defaults, describeUnpinned, freezeDefaults, unpinnedDefaults } from "./default-releases.js";
import type { Release } from "./shape-releases.js";

// The defaults record and the check read from it, on documents made up here: what a file that never wrote a key reads
// it as, how a release stamps a value, and that a default flipped without a conversion keeping the old one is named,
// with the fix, while one flipped with it passes.

const PATH = "example/settings.json";
const KEY = `workspace:${PATH}`;
const released = (strict: boolean): Defaults => ({ [KEY]: { strict: [{ value: strict, since: "v1.300.0" }] } });
const none = (_tag: string): Defaults | undefined => undefined;

describe("what a key reads as in a file that never wrote it", () => {
    test("the schema's default, nothing for an optional or required key, and only for a document that is one object", () => {
        const schema = z.object({ strict: z.boolean().default(true), limits: z.object({ max: z.number().default(3) }).default({ max: 3 }), note: z.string().optional(), id: z.string() });
        expect(absentKeys({ schema, history: [] })).toEqual({ strict: true, limits: { max: 3 }, note: undefined, id: undefined });
        expect(absentKeys({ schema: z.record(z.string(), z.boolean()), history: [] })).toBeUndefined();
        expect(absentKeys({ schema: z.union([z.object({ a: z.string() }), z.object({ b: z.string() })]), history: [] })).toBeUndefined();
    });

    test("a pinDefault answers before the schema, through a rename it feeds", () => {
        const schema = z.object({ strict: z.boolean().default(true), lenient: z.boolean().default(true) });
        expect(absentKeys({ schema, history: [pinDefault("strict", false), pinDefault("loose", false), rename("loose", "lenient")] })).toEqual({ strict: false, lenient: false });
    });

    test("a default made afresh on every read is no default", () => {
        let reads = 0;
        const schema = z.object({ id: z.number().default(() => (reads += 1)) });
        expect(absentKeys({ schema, history: [] })).toEqual({ id: undefined });
    });
});

describe("freezing the record", () => {
    const releases: Release[] = [{ tag: "v1.301.0", day: "2026-12-04" }];

    test("the record begins dated by the day, and a new value after it is unreleased, replacing another unreleased one", () => {
        const seeded = freezeDefaults({}, new Map([[KEY, { strict: true, note: undefined }]]), [], none, "2026-12-03");
        expect(seeded).toEqual({ [KEY]: { strict: [{ value: true, since: "2026-12-03" }] } });
        const flipped = freezeDefaults(seeded, new Map([[KEY, { strict: false }]]), [], none);
        expect(freezeDefaults(flipped, new Map([[KEY, { strict: "maybe" }]]), [], none)).toEqual({
            [KEY]: {
                strict: [
                    { value: true, since: "2026-12-03" },
                    { value: "maybe", since: "unreleased" },
                ],
            },
        });
        // Back to what shipped: nothing unreleased is left to stamp.
        expect(freezeDefaults(flipped, new Map([[KEY, { strict: true }]]), [], none)).toEqual(seeded);
    });

    test("a release whose record ends the key with the unreleased value stamps it; an earlier one does not", () => {
        const record: Defaults = { [KEY]: { strict: [{ value: false, since: "v1.299.0" }, { value: true, since: "v1.300.0" }, { value: false, since: "unreleased" }] } };
        const atRelease = (tag: string): Defaults | undefined => (tag === "v1.301.0" ? record : { [KEY]: { strict: [{ value: false, since: "v1.299.0" }] } });
        const older: Release = { tag: "v1.299.0", day: "2026-11-01" };
        expect(freezeDefaults(record, new Map([[KEY, { strict: false }]]), [older, ...releases], atRelease)[KEY]?.["strict"]?.at(-1)).toEqual({ value: false, since: "v1.301.0" });
        expect(freezeDefaults(record, new Map([[KEY, { strict: false }]]), [older], atRelease)[KEY]?.["strict"]?.at(-1)).toEqual({ value: false, since: "unreleased" });
    });

    test("a default taken away is recorded as none; a key that left the schema keeps only what shipped", () => {
        const record: Defaults = { [KEY]: { strict: [{ value: true, since: "v1.300.0" }], gone: [{ value: 1, since: "v1.300.0" }, { value: 2, since: "unreleased" }] } };
        expect(freezeDefaults(record, new Map([[KEY, { strict: undefined }]]), [], none)).toEqual({
            [KEY]: { gone: [{ value: 1, since: "v1.300.0" }], strict: [{ value: true, since: "v1.300.0" }, { since: "unreleased" }] },
        });
    });
});

describe("the check", () => {
    const flipped = defineDocument({ path: PATH, schema: z.object({ strict: z.boolean().default(true) }) });

    test("a default flipped from its released value with no conversion is named, with the old and new value and the fix", () => {
        const found = unpinnedDefaults([flipped], released(false));
        expect(found).toEqual([{ document: KEY, key: "strict", was: false, since: "v1.300.0", now: true }]);
        const message = found.map(describeUnpinned).join("\n");
        expect(message).toContain(`${KEY}: "strict" reads false → true`);
        expect(message).toContain('Add pinDefault("strict", false) to that document\'s `history`');
        expect(message).toContain("a sandbox that never wrote this file is not covered by one");
        expect(message).toContain("src/settings/earlier-defaults-step.ts");
    });

    test("the same flip with pinDefault keeping the old value passes, and one keeping another value is still named", () => {
        const pinned = defineDocument({ path: PATH, schema: z.object({ strict: z.boolean().default(true) }), history: [pinDefault("strict", false)] });
        expect(unpinnedDefaults([pinned], released(false))).toEqual([]);
        const misPinned = defineDocument({ path: PATH, schema: z.object({ strict: z.boolean().default(false) }), history: [pinDefault("strict", true)] });
        expect(unpinnedDefaults([misPinned], released(false)).map(({ was, now }) => [was, now])).toEqual([[false, true]]);
    });

    test("another conversion naming the key passes it, as does a key that left the schema or never shipped a value", () => {
        const retyped = defineDocument({
            path: PATH,
            schema: z.object({ strict: z.enum(["on", "off"]).default("on") }),
            history: [retype("strict", (value): value is boolean => typeof value === "boolean", (value) => (value ? "on" : "off"))],
        });
        expect(unpinnedDefaults([retyped], released(false))).toEqual([]);
        expect(unpinnedDefaults([defineDocument({ path: PATH, schema: z.object({ other: z.boolean().default(true) }) })], released(false))).toEqual([]);
        expect(unpinnedDefaults([flipped], { [KEY]: { strict: [{ value: false, since: "unreleased" }] } })).toEqual([]);
    });

    // Its file leaves out what nobody chose, which is whom a new default is for.
    test("a document of choices flips a default freely", () => {
        const choices = defineDocument({ path: PATH, schema: z.object({ strict: z.boolean().default(true) }), sparse: true });
        expect(unpinnedDefaults([choices], released(false))).toEqual([]);
    });

    test("a default taken away from a key still in the schema is named", () => {
        const optional = defineDocument({ path: PATH, schema: z.object({ strict: z.boolean().optional() }) });
        expect(unpinnedDefaults([optional], released(false)).map(describeUnpinned)[0]).toContain('"strict" reads false → nothing (no default)');
    });
});
