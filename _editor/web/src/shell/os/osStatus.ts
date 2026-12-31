import { IntenticOsBarStatusSchema, type IntenticOsBarStatus, type IntenticOsPanel } from "@intentic/sandbox-contract/schemas/intentic-os";
import type { IconName } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { type ComputedRef, onScopeDispose, shallowRef, type ShallowRef } from "vue";
import { openDesktopLink } from "../../app/environments/desktop";
import { drawsOsBar } from "../../app/environments/osScreen";

// THE MACHINE'S STATE, FOR THE BAR OF INTENTIC OS'S SCREEN. The app starts with Intentic Browser there, whose strip is that
// bar (local/browser/strip/), and hands it this directory's end of it (OsBarEnd.vue): the signs, the clock and This computer.
// It pushes the state as the `intentic-os-status` event (its shell/status.rs), and takes a press back as an
// `intentic://shell` link.

// The event the app evaluates into the page (its shell/status.rs `PAGE_EVENT`).
const OS_STATUS_EVENT = `intentic-os-status`;

export type OsStatus = IntenticOsBarStatus;

/** The state an `intentic-os-status` event carries; nothing for an event of any other shape. Pure. */
export const osStatusOf = (event: Event): OsStatus | undefined =>
    event instanceof CustomEvent ? IntenticOsBarStatusSchema.safeParse(event.detail).data : undefined;

/** How full the battery is, 0 to 100, and whether it is on the charger, as the bar draws it (BatteryMark.vue). */
export interface BatteryCharge {
    readonly percent: number;
    readonly charging: boolean;
}

/** One thing the bar's corner says about this computer: a glyph, and the words a reader hears and sees on hover. */
export interface OsSign {
    readonly id: IntenticOsPanel;
    /** The battery is no glyph of the kit's but itself, as full as it is. */
    readonly icon: IconName | BatteryCharge;
    readonly label: string;
    /** Wants the reader: offline, a battery nearly empty, a connected device's too. */
    readonly warn?: boolean;
}

export interface OsSignWords {
    readonly update: string;
    readonly offline: string;
    readonly wired: string;
    readonly wifi: (name: string | null) => string;
    /** Null: switched off. Else what is connected, each with its battery where it says it. */
    readonly bluetooth: (connected: readonly { readonly name: string; readonly battery: number | null }[] | null) => string;
    readonly muted: string;
    readonly volume: (percent: number) => string;
    readonly brightness: (percent: number) => string;
    readonly battery: (percent: number) => string;
    readonly charging: (percent: number) => string;
    /** The ways this computer stops: dark, asleep, restarted, off. */
    readonly power: string;
}

// A battery this low is worth the reader's eye.
const BATTERY_LOW = 15;

// A screen as bright as it goes.
const FULL_BRIGHTNESS = 100;

/**
 * What the corner draws, left to right: a staged update, the network, Bluetooth, the sound, the brightness, the battery, and
 * last the power, on every machine, since restarting it must not take knowing where its settings are (2026-12-30, the owner,
 * at a PC: "I don't know how to restart it except power button"). A part the machine did not say (no battery, no adapter,
 * a read that failed) is left out rather than guessed, and so is one with nothing to say (2026-12-27, the owner): Bluetooth switched
 * off, the brightness at its full. System settings has both. The one whose panel is up (`open`) stays while it is, since the
 * panel hangs under it: a slider pushed to its end, or a switch turned off, must not take away the panel it is in. Pure.
 */
export const osSignsOf = (status: OsStatus | undefined, words: OsSignWords, open?: IntenticOsPanel): OsSign[] => {
    if (status === undefined) {
        return [];
    }
    const signs: OsSign[] = [];
    if (status.updateStaged) {
        signs.push({ id: `update`, icon: `arrow-circle-up`, label: words.update });
    }
    const { network, bluetooth, sound, brightness, power } = status;
    if (network !== null) {
        if (!network.connected) {
            signs.push({ id: `network`, icon: `wifi`, label: words.offline, warn: true });
        } else if (network.kind === `ethernet`) {
            signs.push({ id: `network`, icon: `plug`, label: words.wired });
        } else {
            signs.push({ id: `network`, icon: `wifi`, label: words.wifi(network.name) });
        }
    }
    if (bluetooth !== null && (bluetooth.enabled || open === `bluetooth`)) {
        const running = bluetooth.connected.some((device) => device.battery !== null && device.battery <= BATTERY_LOW);
        signs.push({
            id: `bluetooth`,
            icon: `bluetooth`,
            label: words.bluetooth(bluetooth.enabled ? bluetooth.connected : null),
            warn: running,
        });
    }
    if (sound !== null) {
        const silent = sound.muted || sound.volume === 0;
        signs.push({ id: `sound`, icon: silent ? `volume-off` : `volume-up`, label: sound.muted ? words.muted : words.volume(sound.volume) });
    }
    if (brightness !== null && (brightness < FULL_BRIGHTNESS || open === `brightness`)) {
        signs.push({ id: `brightness`, icon: `sun`, label: words.brightness(brightness) });
    }
    if (power !== null && power.battery && power.percent !== null) {
        const percent = Math.round(power.percent);
        const charging = power.charging === true;
        signs.push({
            id: `battery`,
            icon: { percent, charging },
            label: charging ? words.charging(percent) : words.battery(percent),
            warn: !charging && percent <= BATTERY_LOW,
        });
    }
    signs.push({ id: `power`, icon: `power`, label: words.power });
    return signs;
};

/**
 * The machine's state as the app last pushed it, for as long as the calling scope lives. Asks the app for it once on
 * mount (`status=hello`), since the page may load after the app's last push.
 */
export function useOsStatus(): Readonly<ShallowRef<OsStatus | undefined>> {
    const status = shallowRef<OsStatus>();
    if (drawsOsBar()) {
        const heard = (event: Event): void => {
            status.value = osStatusOf(event) ?? status.value;
        };
        window.addEventListener(OS_STATUS_EVENT, heard);
        onScopeDispose(() => window.removeEventListener(OS_STATUS_EVENT, heard));
        openDesktopLink(`intentic://shell?status=hello`);
    }
    return status;
}

/** The clock in the corner: the minute, moved on as each one turns (useNow's minute clock ticks on the turn), while the
 *  calling scope lives and the window is seen; the right minute again the moment it is. */
export const useMinuteClock = (): ComputedRef<number> => useNow(true, 60_000);
