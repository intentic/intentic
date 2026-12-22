import type { IntenticOsClockStatus } from "@intentic/sandbox-contract/schemas/intentic-os-clock";
import type { PickerOption } from "@intentic/ui";
import { formatZoneOffset } from "@intentic/ui/format";
import { ref } from "vue";
import { osClockStatus, osTimeZones, osTimeZoneSet } from "../../osSettings";
import { readInto } from "./reading";

// THE CLOCK (src-tauri/src/os_settings.rs runs `ic os clock`), as System settings' Date and time section shows it
// (../../systemSettings/ClockPane.vue): the network sets it, and the time zone it is shown in is the reader's. A zone is
// said by its city, as everyone looks for theirs, with its part of the world and how far it is from GMT now.

export const clock = ref<IntenticOsClockStatus | undefined>(undefined);
export const timeZones = ref<readonly string[] | undefined>(undefined);
export const clockChanging = ref(false);
export const clockError = ref<string | undefined>(undefined);

export const loadClock = async (): Promise<void> => {
    if (!clockChanging.value) {
        await readInto(`clock`, osClockStatus, clock, clockError);
    }
};

/** Every zone the system knows, once per window: they do not change while it runs. */
export const loadTimeZones = async (): Promise<void> => {
    if (timeZones.value === undefined) {
        await readInto(`time zones`, async () => (await osTimeZones())?.zones ?? null, timeZones, clockError);
    }
};

export const setTimeZone = async (zone: string): Promise<void> => {
    if (clockChanging.value) {
        return;
    }
    clockChanging.value = true;
    clockError.value = undefined;
    try {
        await osTimeZoneSet(zone);
    } catch (error) {
        clockError.value = String(error);
    } finally {
        clockChanging.value = false;
    }
    await loadClock();
};

/** A zone's city: `Buenos Aires` of `America/Argentina/Buenos_Aires`, and a zone with no place in it as it is. Pure. */
export const cityOf = (zone: string): string => zone.slice(zone.lastIndexOf(`/`) + 1).replaceAll(`_`, ` `);

/** The part of the world a place is in, and the country or state where the database names one: `America, Argentina`. */
const regionOf = (zone: string): string => zone.split(`/`).slice(0, -1).join(`, `).replaceAll(`_`, ` `);

// The parts of the world the database names its places under. Its other names are older spellings of the same zones
// (`US/Pacific`, `Cuba`) and offsets written backwards (`Etc/GMT+5` is five hours behind), which nobody looks for.
const PLACES = /^(?:Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific)\//u;

/** The zones to pick from, by city: every place, UTC, and the zone in use whatever it is, listed or not. */
export const zoneOptionsOf = (zones: readonly string[], current: string, at: number): PickerOption[] =>
    [...new Set([...zones.filter((zone) => PLACES.test(zone) || (zone === `UTC` && cityOf(current) !== `UTC`)), current])]
        .map((zone) => {
            const where = [PLACES.test(zone) ? regionOf(zone) : undefined, formatZoneOffset(zone, at)]
                .filter((part) => part !== undefined)
                .join(`, `);
            return where === `` ? { value: zone, label: cityOf(zone) } : { value: zone, label: cityOf(zone), description: where };
        })
        .sort((one, other) => one.label.localeCompare(other.label));
