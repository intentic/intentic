import type { ScreenApp } from "@intentic/sandbox-contract/schemas/screen-apps";
import { desktopRosterLink } from "../../app/environments/desktopRoster";
import { dockedSandbox, dockSandbox, justDocked, undockSandbox } from "../../models/home/dockedSandbox";
import { ADD_BROWSER_BRIEF, dockAppsOf, dockBrowserOf, dockPlaceOf, dockViewsOf, overDock, streamedPage } from "./osDock";
import { opensCard, thisComputerLink } from "./osShell";

/* The dock's own rules: where its sandbox runs, the order of its apps, where a carried sandbox lands, the pick kept, and
   what the app is told. */

const app = (id: string, name: string): ScreenApp => ({ id, name, note: null, icon: null, drivable: false });

describe(`dockPlaceOf`, () => {
    it(`is here once this browser has reached it on this computer, elsewhere when the platform runs it or the probe found it nowhere here`, () => {
        expect(dockPlaceOf({ hosted: null, tier: `owner` }, true, false)).toBe(`here`);
        expect(dockPlaceOf({ hosted: null, tier: `maintainer` }, true, true)).toBe(`here`);
        // SAFETY: dockPlaceOf reads only whether the platform's hosted record is there, never what it holds.
        expect(dockPlaceOf({ hosted: {} as never, tier: `owner` }, false, false)).toBe(`elsewhere`);
        expect(dockPlaceOf({ hosted: null, tier: `owner` }, false, true)).toBe(`elsewhere`);
    });

    it(`is still being found out for one of the reader's own not reached yet and not probed`, () => {
        expect(dockPlaceOf({ hosted: null, tier: `owner` }, false, false)).toBe(`finding`);
    });

    it(`is not the reader's below maintainer, wherever it runs: its apps are its owner's to start`, () => {
        expect(dockPlaceOf({ hosted: null, tier: `writer` }, true, false)).toBe(`notYours`);
        expect(dockPlaceOf({ hosted: null, tier: `guest` }, false, false)).toBe(`notYours`);
    });
});

describe(`dockBrowserOf`, () => {
    it(`offers the live picture of one on another computer, in an app that opens its Browsers page`, () => {
        expect(dockBrowserOf(`elsewhere`, undefined, true)).toBe(`streamed`);
        expect(dockBrowserOf(`elsewhere`, undefined, false)).toBeUndefined();
    });

    it(`offers to add one to a sandbox here that said it has none, and nothing before it says or from a daemon from before`, () => {
        expect(dockBrowserOf(`here`, null, true)).toBe(`add`);
        expect(dockBrowserOf(`here`, null, false)).toBe(`add`);
        expect(dockBrowserOf(`here`, `_browser`, true)).toBeUndefined();
        expect(dockBrowserOf(`here`, undefined, true)).toBeUndefined();
    });

    it(`offers nothing while it is found out, or for one shared below maintainer, whose browser is its owner's`, () => {
        for (const place of [`finding`, `notYours`, undefined] as const) {
            expect({ place, offer: dockBrowserOf(place, null, true) }).toEqual({ place, offer: undefined });
        }
    });
});

describe(`streamedPage`, () => {
    it(`opens the window a tab opened in, and the view's own pick for none or a name the app would refuse`, () => {
        expect(streamedPage(`browser-own`)).toBe(`browsers/browser-own`);
        expect(streamedPage(undefined)).toBe(`browsers`);
        expect(streamedPage(`rog~browser-own`)).toBe(`browsers`);
        expect(streamedPage(`../x`)).toBe(`browsers`);
    });
});

describe(`ADD_BROWSER_BRIEF`, () => {
    it(`asks for the image's browser pack, which its owner approves, and no browser installed another way`, () => {
        expect(ADD_BROWSER_BRIEF).toContain(`environment propose browser --pack`);
        expect(ADD_BROWSER_BRIEF).toContain(`Do not install a browser any other way`);
    });
});

describe(`dockViewsOf`, () => {
    const agents = { id: `agents`, to: `/s/box/agents`, label: `Agents`, icon: `robot` as const };
    const tiles = [
        agents,
        { id: `devices`, to: `/s/box/devices`, label: `Devices` },
        { id: `komodo`, to: `/s/box/ext/komodo/main`, label: `Komodo`, icon: `server` as const },
        { id: `devices`, to: `/devices`, label: `Devices again` },
    ];

    it(`draws every tile its rail kept, in order and once each, a press into its page`, () => {
        expect(dockViewsOf(tiles, true, agents)).toEqual([
            { key: `agents`, id: `agents`, label: `Agents`, icon: `robot`, spot: `agents` },
            { key: `devices`, id: `devices`, label: `Devices`, spot: { page: `devices` } },
            { key: `ext/komodo/main`, id: `komodo`, label: `Komodo`, icon: `server`, spot: { page: `ext/komodo/main` } },
        ]);
    });

    it(`draws only the tiles an app from before can open: its agents and its apps' pages`, () => {
        expect(dockViewsOf(tiles, false, agents).map((view) => view.key)).toEqual([`agents`, `ext/komodo/main`]);
    });

    it(`draws its agents for a sandbox whose rail was never drawn in this browser`, () => {
        expect(dockViewsOf([], true, agents).map((view) => view.key)).toEqual([`agents`]);
    });
});

describe(`dockAppsOf`, () => {
    it(`lists every app by name, keyed by its sandbox`, () => {
        const home = { id: `home`, name: `Home`, image: null };
        expect(
            dockAppsOf(home, [app(`vesktop`, `Vesktop`), app(`_browser`, `Chromium`), app(`calc`, `Calculator`)]).map((entry) => entry.key),
        ).toEqual([`home/calc`, `home/_browser`, `home/vesktop`]);
    });
});

describe(`overDock`, () => {
    const rect = { left: 500, top: 700, right: 700, bottom: 750 };
    it(`lands on the dock and a little around it, so a thrown pointer need not hit its edge`, () => {
        expect(overDock(600, 720, rect)).toBe(true);
        expect(overDock(480, 690, rect)).toBe(true);
        expect(overDock(600, 790, rect, 32)).toBe(false);
        expect(overDock(400, 720, rect)).toBe(false);
    });

    it(`lands nowhere while no dock is drawn`, () => {
        expect(overDock(600, 720, undefined)).toBe(false);
    });
});

describe(`the docked sandbox`, () => {
    afterEach(() => undockSandbox());

    it(`is kept on this browser, marked as just docked until the dock has offered its setup, and taken off whole`, () => {
        dockSandbox(`box-a`);
        expect([dockedSandbox.value, justDocked.value]).toEqual([`box-a`, `box-a`]);
        dockSandbox(`box-b`);
        expect(dockedSandbox.value).toBe(`box-b`);
        undockSandbox();
        expect([dockedSandbox.value, justDocked.value]).toEqual([undefined, undefined]);
    });
});

describe(`what the app is told`, () => {
    const rows = [{ id: `box-a`, name: `Home`, place: `device`, shared: false }];

    it(`names the docked sandbox on the roster, and nothing when none is docked or the id is out of shape`, () => {
        expect(new URL(desktopRosterLink(rows, undefined, `box-a`)).searchParams.get(`docked`)).toBe(`box-a`);
        expect(new URL(desktopRosterLink(rows)).searchParams.has(`docked`)).toBe(false);
        expect(new URL(desktopRosterLink(rows, undefined, `../etc`)).searchParams.has(`docked`)).toBe(false);
    });

    it(`opens This computer at Sandbox windows only in an app that knows the card, since one that does not refuses the link`, () => {
        expect(opensCard(`screen`, { osCards: true, osDock: true })).toBe(true);
        expect(opensCard(`screen`, { osCards: true })).toBe(false);
        expect(opensCard(`sound`, { osCards: true })).toBe(true);
        expect(opensCard(`sound`, undefined)).toBe(false);
        expect(thisComputerLink(`screen`, true)).toBe(`intentic://shell?open=device&card=screen`);
    });
});
