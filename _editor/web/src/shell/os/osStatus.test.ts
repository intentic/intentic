import { type OsMark, osRecordingsOf, type OsSignWords, type OsStatus, osSignsOf, osStatusOf } from "./osStatus";

const words: OsSignWords = {
    update: `Update ready`,
    offline: `Offline`,
    wired: `Wired`,
    wifi: (name) => `Wi-Fi ${name ?? ``}`.trim(),
    bluetooth: (connected) => [`Bluetooth`, ...connected.map(({ name, battery }) => `${name} ${battery}`)].join(` `),
    muted: `Muted`,
    volume: (percent) => `Sound ${percent}%`,
    battery: (percent) => `Battery ${percent}%`,
    charging: (percent) => `Charging ${percent}%`,
    power: `Power`,
};
const POWER: OsMark = { id: `power`, icon: `power`, label: `Power` };

const quiet: OsStatus = { network: null, bluetooth: null, sound: null, brightness: null, power: null, updateStaged: false, recording: [] };

describe(`osStatusOf`, () => {
    it(`reads what the app pushes, and nothing of any other shape`, () => {
        const status: OsStatus = {
            network: { connected: true, kind: `wifi`, name: `Home`, signal: 70 },
            bluetooth: null,
            sound: { volume: 40, muted: false, output: null },
            brightness: null,
            power: { battery: true, percent: 80, charging: false },
            updateStaged: true,
            recording: [{ slug: `chat`, name: `Chat`, microphone: `open`, camera: null }],
        };
        expect(osStatusOf(new CustomEvent(`intentic-os-status`, { detail: status }))).toEqual(status);
        expect(osStatusOf(new CustomEvent(`intentic-os-status`, { detail: { network: `up` } }))).toBeUndefined();
        expect(osStatusOf(new Event(`intentic-os-status`))).toBeUndefined();
    });
});

describe(`osSignsOf`, () => {
    /** What the system's one sign draws. */
    const marksOf = (status: OsStatus): readonly OsMark[] => osSignsOf(status, words).find((sign) => sign.id === `system`)?.marks ?? [];
    const idsOf = (status: OsStatus): string[] => marksOf(status).map((mark) => mark.id);

    it(`says nothing before the machine has, and has the system's one sign on every machine after`, () => {
        expect(osSignsOf(undefined, words)).toEqual([]);
        // One that said nothing at all still has its power behind the sign.
        expect(osSignsOf(quiet, words)).toEqual([{ id: `system`, marks: [POWER] }]);
        const pc: OsStatus = {
            ...quiet,
            network: { connected: true, kind: `ethernet`, name: null, signal: null },
            sound: { volume: 40, muted: false, output: null },
            power: { battery: false, percent: null, charging: null },
        };
        expect(idsOf(pc)).toEqual([`network`, `sound`]);
        const laptop: OsStatus = { ...pc, brightness: 59, bluetooth: { enabled: true, connected: [] }, power: { battery: true, percent: 80, charging: false } };
        expect(idsOf(laptop)).toEqual([`network`, `sound`, `battery`]);
    });

    it(`keeps a waiting update's sign apart, before the system's`, () => {
        expect(osSignsOf({ ...quiet, updateStaged: true }, words).map((sign) => [sign.id, sign.marks[0]?.label])).toEqual([
            [`update`, `Update ready`],
            [`system`, `Power`],
        ]);
    });

    it(`wants the reader offline and with a battery nearly empty, not while it charges`, () => {
        expect(marksOf({ ...quiet, network: { connected: false, kind: `none`, name: null, signal: null } })).toEqual([
            { id: `network`, icon: `wifi`, label: `Offline`, warn: true },
        ]);
        expect(marksOf({ ...quiet, power: { battery: true, percent: 9, charging: false } })).toEqual([
            { id: `battery`, icon: { percent: 9, charging: false }, warn: true, label: `Battery 9%` },
        ]);
        expect(marksOf({ ...quiet, power: { battery: true, percent: 9, charging: true } })).toEqual([
            { id: `battery`, icon: { percent: 9, charging: true }, warn: false, label: `Charging 9%` },
        ]);
    });

    it(`says the sound is off, by its switch or its level`, () => {
        const of = (volume: number, muted: boolean) => marksOf({ ...quiet, sound: { volume, muted, output: null } })[0];
        expect([of(40, false)?.icon, of(0, false)?.icon, of(40, true)?.icon]).toEqual([`volume-up`, `volume-off`, `volume-off`]);
        expect(of(40, true)?.label).toBe(`Muted`);
    });

    it(`has Bluetooth on the bar only while what is connected runs down`, () => {
        const of = (battery: number | null) => marksOf({ ...quiet, bluetooth: { enabled: true, connected: [{ name: `Buds`, kind: `headphones`, battery }] } });
        expect([of(80), of(null)]).toEqual([[POWER], [POWER]]);
        expect(of(10)).toEqual([{ id: `bluetooth`, icon: `bluetooth`, label: `Bluetooth Buds 10`, warn: true }]);
    });
});

describe(`osRecordingsOf`, () => {
    const said = { hears: (name: string) => `${name} hears`, sees: (name: string) => `${name} sees`, hearsAndSees: (name: string) => `${name} does both` };

    it(`names each sandbox that hears or sees now, and none that only wants to`, () => {
        expect(osRecordingsOf(undefined, said)).toEqual([]);
        const status: OsStatus = {
            ...quiet,
            recording: [
                { slug: `chat`, name: `Chat`, microphone: `open`, camera: `asks` },
                { slug: `lab`, name: `lab`, microphone: `asks`, camera: null },
                { slug: `zoom`, name: `Zoom`, microphone: `open`, camera: `open` },
                { slug: `obs`, name: `OBS`, microphone: null, camera: `open` },
            ],
        };
        expect(osRecordingsOf(status, said)).toEqual([
            { slug: `chat`, name: `Chat`, icons: [`microphone`], label: `Chat hears` },
            { slug: `zoom`, name: `Zoom`, icons: [`microphone`, `video`], label: `Zoom does both` },
            { slug: `obs`, name: `OBS`, icons: [`video`], label: `OBS sees` },
        ]);
    });
});
