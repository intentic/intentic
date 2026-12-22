import { withoutDefaults } from "./choices.js";

const DEFAULTS = { mode: "on", tools: ["a", "b"], keep: { days: 30, size: { max: 3, min: 1 } }, pins: {}, limits: { open: 5 } };

describe("what a document of choices holds", () => {
    test("nothing where every value is its default, whatever order its keys stand in", () => {
        expect(withoutDefaults({ ...DEFAULTS, keep: { size: { min: 1, max: 3 }, days: 30 } }, DEFAULTS)).toEqual({});
    });

    test("only the changed field of a group, at any depth, and a key with no default as it stands", () => {
        expect(withoutDefaults({ ...DEFAULTS, tools: [], keep: { days: 30, size: { max: 9, min: 1 } }, pins: { x: { y: 1 } }, note: { days: 30 } }, DEFAULTS)).toEqual({
            tools: [],
            keep: { size: { max: 9 } },
            pins: { x: { y: 1 } },
            note: { days: 30 },
        });
    });

    test("a group whole where it lacks a key its default holds, which leaving it out would bring back", () => {
        expect(withoutDefaults({ limits: {}, keep: { days: 30 } }, DEFAULTS)).toEqual({ limits: {}, keep: { days: 30 } });
    });
});
