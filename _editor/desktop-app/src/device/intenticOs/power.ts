import type { IntenticOsLidClosed, IntenticOsPowerState } from "@intentic/sandbox-contract/schemas/intentic-os-power";
import type { PickerOption } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { formatWhen } from "@intentic/ui/format";
import { ref } from "vue";
import { osPowerRest, osPowerSet, osPowerSleep, osPowerState } from "../../osSettings";
import { readInto } from "./reading";
import { agreed } from "./system";

// WHEN THIS COMPUTER RESTS (src-tauri/src/os_settings/power.rs runs `ic os power`), as System settings' Power section
// (../../systemSettings/PowerPane.vue) shows and changes it, and the power's panel on the bar (../../systemPanel/PowerPanel.vue)
// does now. A dark screen stops nothing; asleep, everything on it stops, so that alone is asked about first.

export const power = ref<IntenticOsPowerState | undefined>(undefined);
export const powerChanging = ref(false);
export const powerError = ref<string | undefined>(undefined);
/** Why the screen did not go dark, or the computer not to sleep, in ic's words. */
export const restError = ref<{ readonly of: `rest` | `sleep`; readonly reason: string } | undefined>(undefined);

export const loadPower = async (): Promise<void> => {
    if (!powerChanging.value) {
        await readInto(`power`, osPowerState, power, powerError);
    }
};

const change = async (to: { readonly darkAfterMinutes?: number | null; readonly whenLidClosed?: IntenticOsLidClosed }): Promise<void> => {
    if (powerChanging.value) {
        return;
    }
    powerChanging.value = true;
    powerError.value = undefined;
    try {
        power.value = (await osPowerSet(to)) ?? power.value;
    } catch (error) {
        powerError.value = String(error);
    } finally {
        powerChanging.value = false;
    }
};

/** `null` for never. */
export const setDarkAfter = (minutes: number | null): Promise<void> => change({ darkAfterMinutes: minutes });
export const setLidClosed = (whenLidClosed: IntenticOsLidClosed): Promise<void> => change({ whenLidClosed });

const now = async (of: `rest` | `sleep`, make: () => Promise<void>): Promise<void> => {
    restError.value = undefined;
    try {
        await make();
    } catch (error) {
        restError.value = { of, reason: String(error) };
    }
};

export const restScreen = (): Promise<void> => now(`rest`, osPowerRest);
const sleepNow = (): Promise<void> => now(`sleep`, osPowerSleep);

/** The same, once the reader says yes to what it stops; whether they did. */
export const askToSleep = async (): Promise<boolean> => {
    await loadPower();
    const at = power.value?.nextWakeAt ?? undefined;
    const yes = await agreed({
        title: t(`desktop.os.confirm.sleepTitle`),
        body: at === undefined ? t(`desktop.os.confirm.sleep`) : t(`desktop.os.confirm.sleepUntil`, { time: formatWhen(at) }),
        ok: t(`desktop.os.power.sleep`),
    });
    if (yes) {
        await sleepNow();
    }
    return yes;
};

/** What never is among the waits, which are numbers. */
export const NEVER = `never`;
const WAITS: readonly number[] = [1, 2, 5, 10, 15, 30, 60];

/** How long the screen may wait: what every desktop offers, the one set now where it is none of them, and never. Pure. */
export const waitOptionsOf = (minutes: number | null, label: (minutes: number) => string, never: string): PickerOption[] => [
    ...(minutes === null || WAITS.includes(minutes) ? WAITS : [...WAITS, minutes].sort((one, other) => one - other)).map((each) => ({
        value: String(each),
        label: label(each),
    })),
    { value: NEVER, label: never },
];
