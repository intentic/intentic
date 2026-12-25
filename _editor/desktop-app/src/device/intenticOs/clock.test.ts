import "@intentic/testing/dom";
import { freshImport } from "@intentic/testing/bun";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { zoneOptionsOf } from "./clock";
import { example, GOLDEN } from "./golden.testing";

const WINTER = Date.UTC(2026, 11, 22, 12);
const SUMMER = Date.UTC(2026, 5, 22, 12);
const zones = example(GOLDEN.timeZones).zones;

afterEach(() => clearMocks());

it(`offers each zone by city with its distance from GMT on the day, older spellings left out unless one is in use`, () => {
    const listed = [...zones, `US/Pacific`, `Etc/GMT+5`, `Cuba`];
    expect(zoneOptionsOf(listed, `Europe/Warsaw`, WINTER)).toEqual([
        { value: `Africa/Abidjan`, label: `Abidjan`, description: `Africa, GMT` },
        { value: `America/Argentina/Buenos_Aires`, label: `Buenos Aires`, description: `America, Argentina, GMT-3` },
        { value: `UTC`, label: `UTC`, description: `GMT` },
        { value: `Europe/Warsaw`, label: `Warsaw`, description: `Europe, GMT+1` },
    ]);
    expect(zoneOptionsOf([], `Europe/Warsaw`, SUMMER)[0]?.description).toBe(`Europe, GMT+2`);
    expect(zoneOptionsOf(listed, `US/Pacific`, WINTER)).toContainEqual({ value: `US/Pacific`, label: `Pacific`, description: `GMT-8` });
    // One the page does not know, and UTC under the system's other name for it, once.
    expect(zoneOptionsOf([], `Mars/Olympus`, WINTER)).toEqual([{ value: `Mars/Olympus`, label: `Olympus` }]);
    expect(zoneOptionsOf(zones, `Etc/UTC`, WINTER).filter((option) => option.label === `UTC`)).toEqual([{ value: `Etc/UTC`, label: `UTC`, description: `GMT` }]);
});

it(`sets a zone and reads the clock again, and says one ic refused`, async () => {
    let zone = `UTC`;
    mockIPC((command, args) => {
        if (command === `os_clock_status`) {
            return { timezone: zone, synced: true };
        }
        // SAFETY: the one command this mock sets with names its zone.
        const asked = (args as { zone: string }).zone;
        if (asked === `Europe/Nowhere`) {
            throw new Error(`there is no time zone Europe/Nowhere`);
        }
        zone = asked;
        return null;
    });
    const clock = await freshImport<typeof import("./clock")>("./clock", import.meta.url);
    await clock.loadClock();
    await clock.setTimeZone(`Europe/Warsaw`);
    expect([clock.clock.value?.timezone, clock.clockChanging.value]).toEqual([`Europe/Warsaw`, false]);
    await clock.setTimeZone(`Europe/Nowhere`);
    expect(clock.clockError.value).toContain(`Europe/Nowhere`);
    expect(clock.clock.value?.timezone).toBe(`Europe/Warsaw`);
});
