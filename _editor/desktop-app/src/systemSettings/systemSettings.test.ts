import "@intentic/testing/dom";
import { IntenticOsSettingsSectionSchema } from "@intentic/sandbox-contract/schemas/intentic-os";
import { stubMediaQueries } from "../mediaQueries.testing";

stubMediaQueries();
const { askedSection, SECTIONS, sectionsHere } = await import("./systemSettings");

it(`opens at the section it is asked for, and leaves the reader where they are for none or one it does not know`, () => {
    expect([{ section: `clock` }, { section: null }, { section: `themes` }, {}, null, `clock`].map(askedSection)).toEqual([
        `clock`,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
    ]);
});

it(`lists every section the contract names once, but for those this computer has nothing for`, () => {
    expect(SECTIONS.flat().toSorted()).toEqual([...IntenticOsSettingsSectionSchema.options].toSorted());
    // The server edition: no screen, so nothing to lock, resize, type at, play on or hand a sandbox there.
    expect(sectionsHere(new Set([`bluetooth`, `screens`, `keyboard`, `screen lock`, `sandbox windows`, `games`, `printers`]))).toEqual([
        [`network`, `sound`, `clock`],
        [`sandboxes`, `drives`],
        [`usage`, `system`],
    ]);
    // A system from before a setting has all but that one.
    expect(sectionsHere(new Set([`printers`])).flat()).toEqual(SECTIONS.flat().filter((section) => section !== `printers`));
});
