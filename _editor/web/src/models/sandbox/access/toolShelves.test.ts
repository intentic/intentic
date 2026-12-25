import { postureOf, toolSlots, withPosture, withShelves } from "./toolShelves";

const lit = (tools: Parameters<typeof toolSlots>[0]): string[] =>
    toolSlots(tools)
        .filter((slot) => slot.on)
        .map((slot) => slot.key);

describe(`toolSlots`, () => {
    it(`keeps every shelf in its place whatever is withheld`, () => {
        expect(toolSlots({ files: `none`, shell: false, web: false }).map((slot) => slot.key)).toEqual(toolSlots(undefined).map((slot) => slot.key));
        expect(lit(undefined)).toEqual([`read`, `change`, `shell`, `code`, `web`, `browser`, `delegate`, `sandbox`]);
    });

    it(`draws files as reading and changing, so read-only is the one without the other`, () => {
        expect(lit({ files: `read` })).toContain(`read`);
        expect(lit({ files: `read` })).not.toContain(`change`);
        expect(lit({ files: `none` })).not.toContain(`read`);
        expect(lit({ files: `write` })).toContain(`change`);
    });
});

describe(`postures`, () => {
    it(`names a ceiling that is exactly one of the three, whatever its extensions`, () => {
        expect(postureOf(undefined)).toBe(`every`);
        expect(postureOf({ files: `write`, extensions: [] })).toBe(`every`);
        expect(postureOf({ shell: false, code: false })).toBe(`noCommands`);
        expect(postureOf({ files: `read`, shell: false, code: false })).toBe(`readOnly`);
    });

    it(`does not call a ceiling that still runs scripts read-only`, () => {
        expect(postureOf({ files: `read`, shell: false })).toBeUndefined();
        expect(postureOf({ web: false })).toBeUndefined();
    });

    it(`replaces every shelf and leaves the extensions as they were`, () => {
        expect(withPosture({ web: false, extensions: [`a.b`] }, `noCommands`)).toEqual({ shell: false, code: false, extensions: [`a.b`] });
        expect(withPosture({ files: `read`, shell: false }, `every`)).toBeUndefined();
    });
});

describe(`withShelves`, () => {
    it(`stores a shelf let go as nothing, and a ceiling that limits nothing as none`, () => {
        expect(withShelves({ files: `read`, shell: false }, { shell: undefined })).toEqual({ files: `read` });
        expect(withShelves({ files: `read` }, { files: `write` })).toBeUndefined();
        expect(withShelves(undefined, { extensions: [] })).toEqual({ extensions: [] });
    });
});
