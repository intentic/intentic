import type { IntenticOsPowerStatus } from "@intentic/sandbox-contract/schemas/intentic-os";

// THE BATTERY, as its panel says it (BatteryPanel.vue).

/** A battery this low is worth the reader's eye: the bar's sign turns amber at the same level (the web's shell/os/osStatus.ts). */
const BATTERY_LOW = 15;

export type BatteryState = `charging` | `full` | `onBattery` | `low` | `unknown`;

export interface Battery {
    readonly percent: number;
    readonly state: BatteryState;
}

/** The battery's level and what it is doing; nothing on a machine with none, or one whose level the kernel does not say.
 *  `charging` true at 100 is full: the kernel's `Full` reads as charging (the app's power.rs). Pure. */
export const batteryOf = (power: IntenticOsPowerStatus | null | undefined): Battery | undefined => {
    if (power === null || power === undefined || !power.battery || power.percent === null) {
        return undefined;
    }
    const percent = Math.round(power.percent);
    if (power.charging === true) {
        return { percent, state: percent >= 100 ? `full` : `charging` };
    }
    if (power.charging === false) {
        return { percent, state: percent <= BATTERY_LOW ? `low` : `onBattery` };
    }
    return { percent, state: `unknown` };
};
