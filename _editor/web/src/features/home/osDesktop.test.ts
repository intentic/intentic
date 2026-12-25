import { osHomeShown } from "./osDesktop";

// What Home is on Intentic OS's screen: the desktop, a sandbox's Space with nothing opened in it, or neither.
const marked = { desktop: `1` };
it.each<[string, Record<string, string>, Record<string, string>, ReturnType<typeof osHomeShown>]>([
    [`marked as the desktop`, {}, marked, `desktop`],
    [`marked, under a dialog asked over it`, {}, { ...marked, add: `sandbox` }, `desktop`],
    [`marked, a sandbox named`, { sandbox: `my-box` }, marked, `space`],
    [`marked, the optional sandbox left empty`, { sandbox: `` }, marked, `desktop`],
    [`unmarked`, { sandbox: `my-box` }, {}, undefined],
])(`reads Home %s`, (_name, params, query, shown) => {
    const route = { name: `home`, params, query };
    expect(osHomeShown({ os: true, route, noSandbox: false, elsewhere: false })).toBe(shown);
    expect(osHomeShown({ os: false, route, noSandbox: false, elsewhere: false })).toBeUndefined();
    expect(osHomeShown({ os: true, route, noSandbox: true, elsewhere: false })).toBe(`desktop`);
    expect(osHomeShown({ os: true, route, noSandbox: false, elsewhere: true })).toBeUndefined();
    expect(osHomeShown({ os: true, route: { ...route, name: `agents` }, noSandbox: true, elsewhere: false })).toBeUndefined();
});
