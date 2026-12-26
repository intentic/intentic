import { type OsSignWords, type OsStatus, osSignsOf, osStatusOf } from "./osStatus";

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
