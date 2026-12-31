import { lookName, resolveLook, THEME_ROW, themeRowLook } from "./themeRow";

it(`offers Sunset first, and no look that follows the system`, () => {
    expect(THEME_ROW).toEqual([`sunset`, `dark`, `light`, `silver`]);
});

describe(`the look two stored halves make`, () => {
    // The round trip is the whole contract: press a look, and the row must still read that look afterwards.
    it.each(THEME_ROW)(`reads %s back from what choosing it stores`, (row) => {
        const { scheme, skin } = themeRowLook(row);
        expect(resolveLook(scheme, skin)).toBe(row);
    });

    // Until 2026-11 every link from intentic.dev wrote System into the browser, which opened the sign-in page in the old dark
    // look long after Sunset became the default.
    it.each([
        [null, null],
        [`system`, `system`],
        [`system`, null],
        [null, `system`],
        [`system`, `none`],
        [null, `none`],
        [`sepia`, `neon`],
    ])(`takes %s and %s for nobody's choice`, (scheme, skin) => {
        expect(resolveLook(scheme, skin)).toBe(`sunset`);
    });

    it.each([
        [`light`, null, `light`],
        [`dark`, null, `dark`],
        [`dark`, `none`, `dark`],
        [`dark`, `system`, `dark`],
        [null, `sanctum`, `dark`],
        [`system`, `silver`, `silver`],
        // Halfway through a change from another window, or a scheme set by itself.
        [`light`, `sanctum-sunset`, `light`],
    ] as const)(`keeps the one half somebody chose of %s and %s`, (scheme, skin, row) => {
        expect(resolveLook(scheme, skin)).toBe(row);
    });
});

it(`knows the names older native builds say`, () => {
    expect([`sanctum`, `system`, `silver`, `neon`, undefined].map(lookName)).toEqual([`dark`, `sunset`, `silver`, undefined, undefined]);
});
