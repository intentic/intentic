import { type OsSign, type OsSignWords, type OsStatus, osSignsOf, osStatusOf } from "./osStatus";

const words: OsSignWords = {
    update: `Update ready`,
    offline: `Offline`,
    wired: `Wired`,
    wifi: (name) => `Wi-Fi ${name ?? ``}`.trim(),
    bluetooth: (connected) =>
        connected === null ? `Bluetooth off` : [`Bluetooth`, ...connected.map(({ name, battery }) => `${name} ${battery}`)].join(` `),
    muted: `Muted`,
    volume: (percent) => `Sound ${percent}%`,
    brightness: (percent) => `Brightness ${percent}%`,
    battery: (percent) => `Battery ${percent}%`,
    charging: (percent) => `Charging ${percent}%`,
    power: `Power`,
};
const POWER: OsSign = { id: `power`, icon: `power`, label: `Power` };

const quiet: OsStatus = { network: null, bluetooth: null, sound: null, brightness: null, power: null, updateStaged: false };

describe(`osStatusOf`, () => {
    it(`reads what the app pushes, and nothing of any other shape`, () => {
        const status: OsStatus = {
            network: { connected: true, kind: `wifi`, name: `Home`, signal: 70 },
            bluetooth: null,
            sound: { volume: 40, muted: false, output: null },
            brightness: null,
            power: { battery: true, percent: 80, charging: false },
            updateStaged: true,
        };
        expect(osStatusOf(new CustomEvent(`intentic-os-status`, { detail: status }))).toEqual(status);
        expect(osStatusOf(new CustomEvent(`intentic-os-status`, { detail: { network: `up` } }))).toBeUndefined();
        expect(osStatusOf(new Event(`intentic-os-status`))).toBeUndefined();
    });
});

describe(`osSignsOf`, () => {
    it(`says nothing before the machine has, nor for a part it left out, and has its power last on every one`, () => {
        expect(osSignsOf(undefined, words)).toEqual([]);
        expect(osSignsOf(quiet, words)).toEqual([POWER]);
        // A PC on a cable, with no battery: the power stands where a laptop's battery would, beside it.
        const pc = osSignsOf(
            {
                ...quiet,
                network: { connected: true, kind: `ethernet`, name: null, signal: null },
                power: { battery: false, percent: null, charging: null },
            },
            words,
        );
        expect(pc.map((sign) => sign.id)).toEqual([`network`, `power`]);
        const laptop = osSignsOf({ ...quiet, power: { battery: true, percent: 80, charging: false } }, words);
        expect(laptop.map((sign) => sign.id)).toEqual([`battery`, `power`]);
    });

    it(`wants the reader offline and with a battery nearly empty, not while it charges`, () => {
        const offline = osSignsOf({ ...quiet, network: { connected: false, kind: `none`, name: null, signal: null } }, words);
        expect(offline).toEqual([{ id: `network`, icon: `wifi`, label: `Offline`, warn: true }, POWER]);
        const low = osSignsOf({ ...quiet, power: { battery: true, percent: 9, charging: false } }, words);
        expect(low[0]).toMatchObject({ id: `battery`, icon: { percent: 9, charging: false }, warn: true, label: `Battery 9%` });
        const charging = osSignsOf({ ...quiet, power: { battery: true, percent: 9, charging: true } }, words);
        expect(charging[0]).toMatchObject({ icon: { percent: 9, charging: true }, warn: false, label: `Charging 9%` });
    });

    it(`shows Bluetooth only while it is on, and warns when what is connected runs down`, () => {
        const of = (battery: number) =>
            osSignsOf({ ...quiet, bluetooth: { enabled: true, connected: [{ name: `Buds`, kind: `headphones`, battery }] } }, words)[0];
        expect(of(80)).toMatchObject({ id: `bluetooth`, label: `Bluetooth Buds 80`, warn: false });
        expect(of(10)).toMatchObject({ warn: true });
        expect(osSignsOf({ ...quiet, bluetooth: { enabled: true, connected: [] } }, words)).toHaveLength(2);
        expect(osSignsOf({ ...quiet, bluetooth: { enabled: false, connected: [] } }, words)).toEqual([POWER]);
    });

    it(`shows the brightness of a built-in screen between the sound and the battery`, () => {
        const signs = osSignsOf(
            {
                ...quiet,
                sound: { volume: 40, muted: false, output: null },
                brightness: 59,
                power: { battery: true, percent: 80, charging: false },
            },
            words,
        );
        expect(signs.map((sign) => sign.id)).toEqual([`sound`, `brightness`, `battery`, `power`]);
        expect(signs[1]).toMatchObject({ icon: `sun`, label: `Brightness 59%` });
    });

    it(`leaves out a screen at its brightest`, () => {
        expect(osSignsOf({ ...quiet, brightness: 99 }, words)).toHaveLength(2);
        expect(osSignsOf({ ...quiet, brightness: 100 }, words)).toEqual([POWER]);
    });

    it(`keeps the sign whose own panel is up, whatever is set in it`, () => {
        const rest: OsStatus = { ...quiet, bluetooth: { enabled: false, connected: [] }, brightness: 100 };
        expect(osSignsOf(rest, words, `bluetooth`)).toEqual([{ id: `bluetooth`, icon: `bluetooth`, label: `Bluetooth off`, warn: false }, POWER]);
        expect(osSignsOf(rest, words, `brightness`).map((sign) => sign.id)).toEqual([`brightness`, `power`]);
        expect(osSignsOf(rest, words, `sound`)).toEqual([POWER]);
    });
});
