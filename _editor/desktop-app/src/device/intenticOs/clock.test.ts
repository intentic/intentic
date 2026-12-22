import "@intentic/testing/dom";
import { freshImport } from "@intentic/testing/bun";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { cityOf, zoneOptionsOf } from "./clock";
import { example, GOLDEN } from "./golden.testing";

// The clock as System settings shows it: a zone by its city with how far it is from GMT on the day, the ones nobody looks
// for left out, and a zone picked and read back. The app is Tauri's own IPC mock.

const WINTER = Date.UTC(2026, 11, 22, 12);
const SUMMER = Date.UTC(2026, 5, 22, 12);
const zones = example(GOLDEN.timeZones).zones;

afterEach(() => clearMocks());

describe(`a time zone`, () => {
    it(`is named by its city`, () => {
        expect(zones.map(cityOf)).toEqual([`Abidjan`, `Buenos Aires`, `Warsaw`, `UTC`]);
    });

    it(`says how far it is from GMT on the day it is asked about, and nothing of one the page does not know`, () => {
        const warsaw = (at: number): string | undefined => zoneOptionsOf([], `Europe/Warsaw`, at)[0]?.description;
        expect([warsaw(WINTER), warsaw(SUMMER)]).toEqual([`Europe, GMT+1`, `Europe, GMT+2`]);
        expect(zoneOptionsOf([], `Mars/Olympus`, WINTER)).toEqual([{ value: `Mars/Olympus`, label: `Olympus` }]);
    });

    it(`is offered by city, with where it is, older spellings left out unless one is in use`, () => {
        const listed = [...zones, `US/Pacific`, `Etc/GMT+5`, `Cuba`];
        expect(zoneOptionsOf(listed, `Europe/Warsaw`, WINTER)).toEqual([
            { value: `Africa/Abidjan`, label: `Abidjan`, description: `Africa, GMT` },
            { value: `America/Argentina/Buenos_Aires`, label: `Buenos Aires`, description: `America, Argentina, GMT-3` },
            { value: `UTC`, label: `UTC`, description: `GMT` },
            { value: `Europe/Warsaw`, label: `Warsaw`, description: `Europe, GMT+1` },
        ]);
        expect(zoneOptionsOf(listed, `US/Pacific`, WINTER)).toContainEqual({ value: `US/Pacific`, label: `Pacific`, description: `GMT-8` });
    });

    it(`is offered while it is in use though the system lists it under another name, and UTC only once`, () => {
        const options = zoneOptionsOf(zones, `Etc/UTC`, WINTER);
        expect(options.filter((option) => option.label === `UTC`)).toEqual([{ value: `Etc/UTC`, label: `UTC`, description: `GMT` }]);
    });
});

it(`sets a zone and reads the clock again, and says one ic refused`, async () => {
    let zone = `UTC`;
    let refuse = false;
    mockIPC((command, args) => {
        switch (command) {
            case `os_clock_status`:
                return { timezone: zone, synced: true };
            case `os_time_zones`:
                return example(GOLDEN.timeZones);
            case `os_time_zone_set`:
                if (refuse) {
                    throw new Error(`there is no time zone Europe/Nowhere`);
                }
                // SAFETY: the one command this mock sets with names its zone.
                zone = (args as { zone: string }).zone;
                return null;
            default:
                return null;
        }
    });
    const clock = await freshImport<typeof import("./clock")>("./clock", import.meta.url);
    await clock.loadClock();
    await clock.loadTimeZones();
    expect(clock.clock.value?.timezone).toBe(`UTC`);
    expect(clock.timeZones.value).toEqual(zones);

    await clock.setTimeZone(`Europe/Warsaw`);
    expect(clock.clock.value?.timezone).toBe(`Europe/Warsaw`);
    expect(clock.clockChanging.value).toBe(false);

    refuse = true;
    await clock.setTimeZone(`Europe/Nowhere`);
    expect(clock.clockError.value).toContain(`Europe/Nowhere`);
    expect(clock.clock.value?.timezone).toBe(`Europe/Warsaw`);
});
