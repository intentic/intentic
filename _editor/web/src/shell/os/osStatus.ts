import { type IntenticOsBarStatus, IntenticOsBarStatusSchema } from "@intentic/sandbox-contract/schemas/intentic-os";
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

/** One thing the bar says about this computer: a glyph, and the words a reader hears and sees on hover. */
export interface OsMark {
    readonly id: `update` | `network` | `bluetooth` | `sound` | `battery` | `power`;
    /** The battery is no glyph of the kit's but itself, as full as it is. */
    readonly icon: IconName | BatteryCharge;
    readonly label: string;
    /** Wants the reader: offline, a battery nearly empty, a connected device's too. */
    readonly warn?: boolean;
}

interface OsBatteryMark extends OsMark {
    readonly icon: BatteryCharge;
}

/** A sandbox on this computer that hears or sees whoever is at it now. Its press ends that. */
export interface OsRecording {
    readonly slug: string;
    readonly name: string;
    readonly icons: readonly IconName[];
    readonly label: string;
}

/** One press on the bar, and what it opens: several marks are one press. */
export interface OsSign {
    readonly id: `update` | `system`;
    readonly marks: readonly OsMark[];
}

export interface OsSignWords {
    readonly update: string;
    readonly offline: string;
    readonly wired: string;
    readonly wifi: (name: string | null) => string;
    /** What is connected, each with its battery where it says it. */
    readonly bluetooth: (connected: readonly { readonly name: string; readonly battery: number | null }[]) => string;
    readonly muted: string;
    readonly volume: (percent: number) => string;
    readonly battery: (percent: number) => string;
    readonly charging: (percent: number) => string;
    /** The ways this computer stops: dark, asleep, restarted, off. */
    readonly power: string;
}

// A battery this low is worth the reader's eye.
const BATTERY_LOW = 15;

/** The battery, on a machine that has one and says how full it is. Pure. */
export const batteryMarkOf = (
    power: OsStatus[`power`] | undefined,
    words: Pick<OsSignWords, `battery` | `charging`>,
): OsBatteryMark | undefined => {
    if (power === null || power === undefined || !power.battery || power.percent === null) {
        return undefined;
    }
    const percent = Math.round(power.percent);
    const charging = power.charging === true;
    return {
        id: `battery`,
        icon: { percent, charging },
        label: charging ? words.charging(percent) : words.battery(percent),
        warn: !charging && percent <= BATTERY_LOW,
    };
};

const networkMarkOf = (network: NonNullable<OsStatus[`network`]>, words: OsSignWords): OsMark => {
    if (!network.connected) {
        return { id: `network`, icon: `wifi`, label: words.offline, warn: true };
    }
    return network.kind === `ethernet`
        ? { id: `network`, icon: `plug`, label: words.wired }
        : { id: `network`, icon: `wifi`, label: words.wifi(network.name) };
};

export interface OsRecordingWords {
    readonly hears: (name: string) => string;
    readonly sees: (name: string) => string;
    readonly hearsAndSees: (name: string) => string;
}

/** The sandboxes that hear or see now. One that only wants to is asked about by the system itself. Pure. */
export const osRecordingsOf = (status: OsStatus | undefined, words: OsRecordingWords): OsRecording[] =>
    (status?.recording ?? []).flatMap(({ slug, name, microphone, camera }) => {
        const [hears, sees] = [microphone === `open`, camera === `open`];
        if (!hears && !sees) {
            return [];
        }
        const label = hears && sees ? words.hearsAndSees(name) : hears ? words.hears(name) : words.sees(name);
        return [{ slug, name, icons: [...(hears ? [`microphone` as const] : []), ...(sees ? [`video` as const] : [])], label }];
    });

/** The microphone and the camera taken back from a sandbox: its next app that wants one asks anew. */
export const stopRecording = (slug: string): void => openDesktopLink(`intentic://shell?${new URLSearchParams({ stop: slug }).toString()}`);

/**
 * What the corner draws: a staged update's sign while there is one, and the system's, one press for the network, the sound and
 * the battery (2026-12-31, the owner, of a bar with a sign for each: "make it less cluttered"; of three ways he picked this
 * one). Bluetooth, the brightness and the power are in the panel it opens, and Bluetooth is on the bar only while a connected
 * device is nearly empty. A part the machine did not say (no battery, a read that failed) is left out rather than guessed. The
 * sign is on every machine, as the power's glyph where there is nothing else to say: the way to restart it is in its panel
 * (2026-12-30, the owner, at a PC: "I don't know how to restart it except power button"). Pure.
 */
export const osSignsOf = (status: OsStatus | undefined, words: OsSignWords): OsSign[] => {
    if (status === undefined) {
        return [];
    }
    const { network, bluetooth, sound, power, updateStaged } = status;
    const marks: OsMark[] = [];
    if (network !== null) {
        marks.push(networkMarkOf(network, words));
    }
    if (bluetooth?.connected.some(({ battery }) => battery !== null && battery <= BATTERY_LOW) === true) {
        marks.push({ id: `bluetooth`, icon: `bluetooth`, label: words.bluetooth(bluetooth.connected), warn: true });
    }
    if (sound !== null) {
        const silent = sound.muted || sound.volume === 0;
        marks.push({ id: `sound`, icon: silent ? `volume-off` : `volume-up`, label: sound.muted ? words.muted : words.volume(sound.volume) });
    }
    const battery = batteryMarkOf(power, words);
    if (battery !== undefined) {
        marks.push(battery);
    }
    return [
        ...(updateStaged ? [{ id: `update`, marks: [{ id: `update`, icon: `arrow-circle-up`, label: words.update }] } as const] : []),
        { id: `system`, marks: marks.length > 0 ? marks : [{ id: `power`, icon: `power`, label: words.power }] },
    ];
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
