import {
    focusedOwnerOf,
    focusOf,
    OS_SIGN_CARD,
    osPanelLink,
    type OsSignWords,
    type OsStatus,
    osSignsOf,
    osStatusOf,
    sandboxSpotQuery,
    thisComputerLink,
} from "./osShell";

const words: OsSignWords = {
    update: `Update ready`,
    offline: `Offline`,
    wired: `Wired`,
    wifi: (name) => `Wi-Fi ${name ?? ``}`.trim(),
    muted: `Muted`,
    volume: (percent) => `Sound ${percent}%`,
    battery: (percent) => `Battery ${percent}%`,
    charging: (percent) => `Charging ${percent}%`,
};

const quiet: OsStatus = { network: null, sound: null, power: null, updateStaged: false };

describe(`osStatusOf`, () => {
    it(`reads what the app pushes, and nothing of any other shape`, () => {
        const status: OsStatus = {
            network: { connected: true, kind: `wifi`, name: `Home`, signal: 70 },
            sound: { volume: 40, muted: false, output: null },
            power: { battery: true, percent: 80, charging: false },
            updateStaged: true,
        };
        expect(osStatusOf(new CustomEvent(`intentic-os-status`, { detail: status }))).toEqual(status);
        expect(osStatusOf(new CustomEvent(`intentic-os-status`, { detail: { network: `up` } }))).toBeUndefined();
        expect(osStatusOf(new Event(`intentic-os-status`))).toBeUndefined();
    });
});

describe(`osSignsOf`, () => {
    it(`says nothing before the machine has, nor for a part it left out`, () => {
        expect(osSignsOf(undefined, words)).toEqual([]);
        expect(osSignsOf(quiet, words)).toEqual([]);
    });

    it(`wants the reader offline and with a battery nearly empty, not while it charges`, () => {
        const offline = osSignsOf({ ...quiet, network: { connected: false, kind: `none`, name: null, signal: null } }, words);
        expect(offline).toEqual([{ id: `network`, icon: `wifi`, label: `Offline`, warn: true }]);
        const low = osSignsOf({ ...quiet, power: { battery: true, percent: 9, charging: false } }, words);
        expect(low[0]).toMatchObject({ icon: `battery`, warn: true, label: `Battery 9%` });
        const charging = osSignsOf({ ...quiet, power: { battery: true, percent: 9, charging: true } }, words);
        expect(charging[0]).toMatchObject({ icon: `bolt`, warn: false });
    });
});

describe(`a press on a sign`, () => {
    it(`opens its panel under it, told where the sign stands in whole pixels`, () => {
        expect(osPanelLink(`sound`, { x: 1771.5, y: 30.2, width: 1920 })).toBe(`intentic://shell?panel=sound&x=1772&y=30&w=1920`);
        expect(osPanelLink(`network`, { x: 1740, y: 30, width: 1280.4 })).toBe(`intentic://shell?panel=network&x=1740&y=30&w=1280`);
    });

    it(`opens This computer at the card where the sign is changed, in an app that opens no panel`, () => {
        expect(thisComputerLink(OS_SIGN_CARD.sound, true)).toBe(`intentic://shell?open=device&card=sound`);
        expect(thisComputerLink(OS_SIGN_CARD.network, true)).toBe(`intentic://shell?open=device&card=network`);
        expect(thisComputerLink(OS_SIGN_CARD.update, true)).toBe(`intentic://shell?open=device&card=system`);
    });
});

describe(`whose window has the keyboard`, () => {
    it(`reads the owner the app names, none when it names none, and nothing of any other shape`, () => {
        const home = { slug: `home`, id: `box-a`, trusted: true };
        expect(focusOf(new CustomEvent(`intentic-os-focus`, { detail: { sandbox: home } }))).toEqual(home);
        expect(focusOf(new CustomEvent(`intentic-os-focus`, { detail: { sandbox: null } }))).toBeNull();
        expect(focusOf(new CustomEvent(`intentic-os-focus`, { detail: { sandbox: { slug: `../x`, id: null, trusted: true } } }))).toBeUndefined();
        expect(focusOf(new CustomEvent(`intentic-os-focus`, { detail: { sandbox: `home` } }))).toBeUndefined();
        expect(focusOf(new Event(`intentic-os-focus`))).toBeUndefined();
    });

    it(`names it as the account does, else by its slug here, and draws nothing for the system's own window`, () => {
        const boxes = [{ id: `box-a`, name: `Personal`, image: `logo.png` }];
        expect(focusedOwnerOf({ slug: `home`, id: `box-a`, trusted: true }, boxes)).toEqual({ name: `Personal`, image: `logo.png`, trusted: true });
        expect(focusedOwnerOf({ slug: `lab`, id: null, trusted: false }, boxes)).toEqual({ name: `lab`, image: null, trusted: false });
        expect(focusedOwnerOf({ slug: `old`, id: `box-gone`, trusted: false }, boxes)).toEqual({ name: `old`, image: null, trusted: false });
        expect(focusedOwnerOf(null, boxes)).toBeUndefined();
    });
});

describe(`where in a sandbox a press goes`, () => {
    it(`asks an app that opens pages for any page, and for the agents the way every app takes them`, () => {
        expect(sandboxSpotQuery(`agents`, true)).toEqual({ at: `agents` });
        expect(sandboxSpotQuery({ page: `agents` }, true)).toEqual({ at: `agents` });
        expect(sandboxSpotQuery({ page: `board` }, true)).toEqual({ page: `board` });
        expect(sandboxSpotQuery({ page: `ext/komodo/main` }, true)).toEqual({ page: `ext/komodo/main` });
    });

    it(`asks an app from before only for the agents and an app's page, which it takes`, () => {
        expect(sandboxSpotQuery(`agents`, false)).toEqual({ at: `agents` });
        expect(sandboxSpotQuery({ page: `ext/komodo` }, false)).toEqual({ app: `komodo` });
        expect(sandboxSpotQuery({ page: `ext/komodo/main.v2` }, false)).toEqual({ app: `komodo`, view: `main.v2` });
        expect(sandboxSpotQuery({ page: `board` }, false)).toBeUndefined();
        expect(sandboxSpotQuery({ page: `ext/Komodo` }, false)).toBeUndefined();
        expect(sandboxSpotQuery({ page: `ext/komodo/a/b` }, false)).toBeUndefined();
    });
});
