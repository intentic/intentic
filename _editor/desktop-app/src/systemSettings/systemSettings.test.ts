import "@intentic/testing/dom";
import { IntenticOsSettingsSectionSchema } from "@intentic/sandbox-contract/schemas/intentic-os";
import { askedSection, LOAD, SECTIONS, sectionsHere } from "./systemSettings";

// System settings' sections: the one an ask names, every section of the contract in the index with something to read, and
// the ones a computer has nothing for left out.

it(`opens at the section it is asked for, and leaves the reader where they are for none or one it does not know`, () => {
    expect(askedSection({ section: `clock` })).toBe(`clock`);
    expect([{ section: null }, { section: `themes` }, {}, null, `clock`].map(askedSection)).toEqual([
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
    ]);
});

it(`lists every section the contract names, once, and reads each`, () => {
    const listed = SECTIONS.flat();
    expect(listed.toSorted()).toEqual([...IntenticOsSettingsSectionSchema.options].toSorted());
    expect(Object.keys(LOAD).toSorted()).toEqual(listed.toSorted());
});

it(`leaves out what this computer has none of, and a block with nothing left in it`, () => {
    expect(sectionsHere(new Set())).toEqual(SECTIONS);
    // The server edition: no screen, so nothing to lock, resize, type at or hand a sandbox there.
    expect(sectionsHere(new Set([`screens`, `keyboard`, `screen lock`, `sandbox windows`]))).toEqual([[`network`, `sound`, `clock`], [`system`]]);
});
