import type { SchemeChoice } from "@intentic/ui";
import { type SkinChoice, systemScheme, THEME_ROW, type ThemeRow, themeRowLook, themeRowValue, wornSkin } from "./themeRow";

const rowFor = (scheme: SchemeChoice, skin: SkinChoice, os: "light" | "dark" = `light`): ThemeRow =>
    themeRowValue(scheme, skin, wornSkin(scheme === `system` ? os : scheme, skin));

describe(`what the row shows`, () => {
    it(`reads System only while BOTH halves are still the system's to move`, () => {
        expect(rowFor(`system`, `system`, `light`)).toBe(`system`);
        expect(rowFor(`system`, `system`, `dark`)).toBe(`system`);
    });

    it(`reads each pinned pair back as the look that made it`, () => {
        expect(rowFor(`light`, `none`)).toBe(`light`);
        expect(rowFor(`dark`, `none`)).toBe(`dark`);
        expect(rowFor(`dark`, `sanctum`)).toBe(`dark`);
        expect(rowFor(`dark`, `silver`)).toBe(`silver`);
        expect(rowFor(`dark`, `sanctum-sunset`)).toBe(`sunset`);
    });
});

describe(`what a press stores`, () => {
    it(`hands both halves back to the OS for System`, () => {
        expect(themeRowLook(`system`)).toEqual({ scheme: `system`, skin: `system` });
    });

    // The round trip is the whole contract: press a look, and the row must still read that look afterwards.
    it(`reads back every look it can store, under either OS`, () => {
        for (const row of THEME_ROW) {
            const { scheme, skin } = themeRowLook(row);
            expect(rowFor(scheme, skin, `light`)).toBe(row);
            expect(rowFor(scheme, skin, `dark`)).toBe(row);
        }
    });
});

describe(`System on Intentic OS`, () => {
    it(`is Sunset, and still reads as System in the row`, () => {
        const scheme = systemScheme(false, true);
        expect(scheme).toBe(`dark`);
        expect(wornSkin(scheme, `system`, true)).toBe(`sanctum-sunset`);
        expect(themeRowValue(`system`, `system`, wornSkin(scheme, `system`, true))).toBe(`system`);
    });
});
