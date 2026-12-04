import { OS_DESKTOP_PATH, onDesktop, osDesktopShown, osHomeShown } from "./osDesktop";

const home = (query: Record<string, string> = {}, sandbox?: string) => {
    const params: Record<string, string> = sandbox === undefined ? {} : { sandbox };
    return { name: `home`, params, query };
};

describe(`osDesktopShown`, () => {
    it(`is Home marked as the desktop, on Intentic OS's screen alone`, () => {
        expect(osDesktopShown({ os: true, route: home({ desktop: `1` }), noSandbox: false, elsewhere: false })).toBe(true);
        expect(osDesktopShown({ os: false, route: home({ desktop: `1` }), noSandbox: false, elsewhere: false })).toBe(false);
        // Home with a sandbox to open is that sandbox's, rail and all.
        expect(osDesktopShown({ os: true, route: home(), noSandbox: false, elsewhere: false })).toBe(false);
    });

    it(`is Home with no sandbox to open, as it was before there were any`, () => {
        expect(osDesktopShown({ os: true, route: home(), noSandbox: true, elsewhere: false })).toBe(true);
        expect(osDesktopShown({ os: false, route: home(), noSandbox: true, elsewhere: false })).toBe(false);
    });

    it(`leaves the desktop for a page Home stands in for, and anything off Home`, () => {
        expect(osDesktopShown({ os: true, route: home({ desktop: `1` }), noSandbox: true, elsewhere: true })).toBe(false);
        expect(osDesktopShown({ os: true, route: { name: `agents`, params: {}, query: { desktop: `1` } }, noSandbox: true, elsewhere: false })).toBe(false);
    });

    it(`keeps the desktop under a dialog asked over it`, () => {
        expect(osDesktopShown({ os: true, route: home({ desktop: `1`, add: `sandbox` }), noSandbox: false, elsewhere: false })).toBe(true);
    });
});

describe(`osHomeShown`, () => {
    it(`is a sandbox's Space with nothing opened when Home of a sandbox is marked as the desktop`, () => {
        expect(osHomeShown({ os: true, route: home({ desktop: `1` }, `my-box-ab12`), noSandbox: false, elsewhere: false })).toBe(`space`);
        expect(osHomeShown({ os: true, route: home({ desktop: `1` }), noSandbox: false, elsewhere: false })).toBe(`desktop`);
        // An optional parameter left out reads as empty: still the desktop.
        expect(osHomeShown({ os: true, route: home({ desktop: `1` }, ``), noSandbox: false, elsewhere: false })).toBe(`desktop`);
    });

    it(`is neither for Home of a sandbox unmarked, or off Intentic OS's screen`, () => {
        expect(osHomeShown({ os: true, route: home({}, `my-box-ab12`), noSandbox: false, elsewhere: false })).toBeUndefined();
        expect(osHomeShown({ os: false, route: home({ desktop: `1` }, `my-box-ab12`), noSandbox: false, elsewhere: false })).toBeUndefined();
        expect(osHomeShown({ os: true, route: home({ desktop: `1` }, `my-box-ab12`), noSandbox: false, elsewhere: true })).toBeUndefined();
    });
});

describe(`the desktop's address`, () => {
    it(`is the one the app shows in the desktop's Space (its shell/spaces.rs DESKTOP_PATH)`, () => {
        expect(OS_DESKTOP_PATH).toBe(`/home?desktop=1`);
    });

    it(`carries an ask on Home over to the desktop, its own query kept`, () => {
        expect(onDesktop(`/home?add=sandbox`)).toEqual({ path: `/home`, query: { add: `sandbox`, desktop: `1` } });
    });
});
