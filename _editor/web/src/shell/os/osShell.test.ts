import { OS_SIGN_CARD, type OsSignWords, type OsStatus, osSignsOf, osStatusOf, thisComputerLink } from "./osShell";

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

    it(`puts a staged update first, then the network, the sound and the battery`, () => {
        const signs = osSignsOf(
            {
                network: { connected: true, kind: `ethernet`, name: null, signal: null },
                sound: { volume: 0, muted: false, output: `Speakers` },
                power: { battery: true, percent: 54.4, charging: true },
                updateStaged: true,
            },
            words,
        );
        expect(signs.map((sign) => [sign.id, sign.icon, sign.label])).toEqual([
            [`update`, `arrow-circle-up`, `Update ready`],
            [`network`, `plug`, `Wired`],
            [`sound`, `volume-off`, `Sound 0%`],
            [`power`, `bolt`, `Charging 54%`],
        ]);
        expect(signs.at(-1)?.text).toBe(`54%`);
    });

    it(`wants the reader offline and with a battery nearly empty, not while it charges`, () => {
        const offline = osSignsOf({ ...quiet, network: { connected: false, kind: `none`, name: null, signal: null } }, words);
        expect(offline).toEqual([{ id: `network`, icon: `wifi`, label: `Offline`, warn: true }]);
        const low = osSignsOf({ ...quiet, power: { battery: true, percent: 9, charging: false } }, words);
        expect(low[0]).toMatchObject({ icon: `battery`, warn: true, label: `Battery 9%` });
        const charging = osSignsOf({ ...quiet, power: { battery: true, percent: 9, charging: true } }, words);
        expect(charging[0]).toMatchObject({ icon: `bolt`, warn: false });
    });

    it(`names the Wi-Fi network and leaves a desktop with no battery without one`, () => {
        const signs = osSignsOf(
            {
                ...quiet,
                network: { connected: true, kind: `wifi`, name: `Office`, signal: 60 },
                sound: { volume: 30, muted: true, output: null },
                power: { battery: false, percent: null, charging: null },
            },
            words,
        );
        expect(signs.map((sign) => sign.label)).toEqual([`Wi-Fi Office`, `Muted`]);
    });
});

describe(`a press on a sign`, () => {
    it(`opens This computer at the card where the sign is changed`, () => {
        expect(thisComputerLink(OS_SIGN_CARD.sound, true)).toBe(`intentic://shell?open=device&card=sound`);
        expect(thisComputerLink(OS_SIGN_CARD.network, true)).toBe(`intentic://shell?open=device&card=network`);
        expect(thisComputerLink(OS_SIGN_CARD.update, true)).toBe(`intentic://shell?open=device&card=system`);
    });

    it(`opens This computer bare for the battery, and for an app that refuses a card`, () => {
        expect(thisComputerLink(OS_SIGN_CARD.power, true)).toBe(`intentic://shell?open=device`);
        expect(thisComputerLink(OS_SIGN_CARD.sound, false)).toBe(`intentic://shell?open=device`);
    });
});
