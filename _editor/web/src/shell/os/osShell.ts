import {
    IntenticOsNetworkStatusSchema,
    IntenticOsPowerStatusSchema,
    IntenticOsSoundStatusSchema,
} from "@intentic/sandbox-contract/schemas/intentic-os";
import type { IconName } from "@intentic/ui";
import { onScopeDispose, shallowRef, type ShallowRef } from "vue";
import { z } from "zod";
import { desktopApp, openDesktopLink } from "../../app/environments/desktop";

// INTENTIC OS'S OWN SCREEN, DRAWN BY THE EDITOR (docs/architecture/os.md "The screen"). On a machine running Intentic OS
// the desktop app is the whole screen, and the page draws what an operating system shows around its windows, in one
// thin bar across the top of the screen (OsBar.vue): the desktop, This computer and the sandboxes on the left, the day in
// the middle, this computer's state and the account on the right; the rail under it holds the own apps of the place gone
// into, and the desktop has none (features/home/osDesktop.ts). The app says so on the window (`osShell`), pushes the
// machine's state as the `intentic-os-status` event (its shell/status.rs), and takes the presses back as
// `intentic://shell` links, which only navigate: to the desktop's Space, to a sandbox's, to This computer.

/** Whether this page is Intentic OS's screen. False in a browser, in the app on Windows, and in an app from before. */
export const osShell = (): boolean => desktopApp()?.osShell === true;

// The event the app evaluates into the page (its shell/status.rs `PAGE_EVENT`).
const OS_STATUS_EVENT = `intentic-os-status`;

const OsStatusSchema = z.object({
    network: IntenticOsNetworkStatusSchema.nullable(),
    sound: IntenticOsSoundStatusSchema.nullable(),
    power: IntenticOsPowerStatusSchema.nullable(),
    updateStaged: z.boolean(),
});
export type OsStatus = z.infer<typeof OsStatusSchema>;

/** The state an `intentic-os-status` event carries; nothing for a detail of any other shape. Pure. */
export const osStatusOf = (event: Event): OsStatus | undefined => {
    if (!(event instanceof CustomEvent)) {
        return undefined;
    }
    const read = OsStatusSchema.safeParse(event.detail);
    return read.success ? read.data : undefined;
};

/** One thing the bar's corner says about this computer: a glyph, and the words a reader hears and sees on hover. */
export interface OsSign {
    readonly id: `update` | `network` | `sound` | `power`;
    readonly icon: IconName;
    /** Drawn beside the glyph: only the battery's level, the one number worth reading at a glance. */
    readonly text?: string;
    readonly label: string;
    /** Wants the reader: offline, a battery nearly empty. */
    readonly warn?: boolean;
}

export interface OsSignWords {
    readonly update: string;
    readonly offline: string;
    readonly wired: string;
    readonly wifi: (name: string | null) => string;
    readonly muted: string;
    readonly volume: (percent: number) => string;
    readonly battery: (percent: number) => string;
    readonly charging: (percent: number) => string;
}

// A battery this low is worth the reader's eye.
const BATTERY_LOW = 15;

/**
 * What the corner draws, left to right: a staged update, the network, the sound, the battery. A part the machine did not
 * say (an older ic, no battery) is left out rather than guessed. Pure.
 */
export const osSignsOf = (status: OsStatus | undefined, words: OsSignWords): OsSign[] => {
    if (status === undefined) {
        return [];
    }
    const signs: OsSign[] = [];
    if (status.updateStaged) {
        signs.push({ id: `update`, icon: `arrow-circle-up`, label: words.update });
    }
    const { network, sound, power } = status;
    if (network !== null) {
        if (!network.connected) {
            signs.push({ id: `network`, icon: `wifi`, label: words.offline, warn: true });
        } else if (network.kind === `ethernet`) {
            signs.push({ id: `network`, icon: `plug`, label: words.wired });
        } else {
            signs.push({ id: `network`, icon: `wifi`, label: words.wifi(network.name) });
        }
    }
    if (sound !== null) {
        const silent = sound.muted || sound.volume === 0;
        signs.push({ id: `sound`, icon: silent ? `volume-off` : `volume-up`, label: sound.muted ? words.muted : words.volume(sound.volume) });
    }
    if (power !== null && power.battery && power.percent !== null) {
        const percent = Math.round(power.percent);
        const charging = power.charging === true;
        signs.push({
            id: `power`,
            icon: charging ? `bolt` : `battery`,
            text: `${percent}%`,
            label: charging ? words.charging(percent) : words.battery(percent),
            warn: !charging && percent <= BATTERY_LOW,
        });
    }
    return signs;
};

/**
 * The machine's state as the app last pushed it, for as long as the calling scope lives. Asks the app for it once on
 * mount (`status=hello`), since the page may load after the app's last push.
 */
export function useOsStatus(): Readonly<ShallowRef<OsStatus | undefined>> {
    const status = shallowRef<OsStatus | undefined>(undefined);
    if (!osShell()) {
        return status;
    }
    const heard = (event: Event): void => {
        const next = osStatusOf(event);
        if (next !== undefined) {
            status.value = next;
        }
    };
    window.addEventListener(OS_STATUS_EVENT, heard);
    onScopeDispose(() => window.removeEventListener(OS_STATUS_EVENT, heard));
    openDesktopLink(`intentic://shell?status=hello`);
    return status;
}

/** The clock in the corner: the minute, moved on as each one turns, while the calling scope lives. */
export function useMinuteClock(): Readonly<ShallowRef<number>> {
    const now = shallowRef(Date.now());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = (): void => {
        now.value = Date.now();
        // To the next minute's turn, so the clock never shows a minute that has gone.
        timer = setTimeout(tick, 60_000 - (now.value % 60_000) + 50);
    };
    tick();
    onScopeDispose(() => clearTimeout(timer));
    return now;
}

/* THE PRESSES, as the app takes them (its setup_link.rs `shell_target`): each only moves the screen. */

/** Whether the app shows the desktop on a press (`osDesktop`): one from before refuses the link, so the bar draws none. */
export const opensDesktop = (): boolean => desktopApp()?.osDesktop === true;

/** The desktop's Space: the bar over the wallpaper and nothing else, as Super+D shows it. */
export const openDesktopSpace = (): void => openDesktopLink(`intentic://shell?open=desktop`);

/** A sandbox's Space, the sandbox open in it, as Super+1–9 does. */
export const openSandboxSpace = (id: string): void => openDesktopLink(`intentic://shell?${new URLSearchParams({ open: `sandbox`, id }).toString()}`);

/** One of This device's cards a sign opens, by the word the app's link names it with (setup_link.rs `DeviceCard`). */
export type OsCard = `system` | `network` | `sound`;

/** The card each sign opens: the update This system, where it is restarted into; the battery has no card of its own. */
export const OS_SIGN_CARD: Readonly<Record<OsSign[`id`], OsCard | undefined>> = { update: `system`, network: `network`, sound: `sound`, power: undefined };

/** The link to This computer, at `card` when given and the app opens one (`osCards`); bare for an app from before. Pure. */
export const thisComputerLink = (card: OsCard | undefined, opensCards: boolean): string =>
    card === undefined || !opensCards ? `intentic://shell?open=device` : `intentic://shell?${new URLSearchParams({ open: `device`, card }).toString()}`;

/** This computer: its settings, its sandboxes, its drives; at the card for `card` (the sound sign's Sound) when given. */
export const openThisComputerSpace = (card?: OsCard): void => openDesktopLink(thisComputerLink(card, desktopApp()?.osCards === true));
