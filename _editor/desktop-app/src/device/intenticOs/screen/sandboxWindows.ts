import type { InjectionKey } from "vue";
import { osScreenAllow, osScreenDevice, osScreenStatus, type OsScreenDevice, type OsScreenStatus } from "../../../osSettings";

// SANDBOX WINDOWS, on This computer when it runs Intentic OS with a screen: which of this computer's sandboxes may open
// windows of their own on it. Every one is off until the owner turns it on here; ic's screen service (`ic os screen`)
// holds the rest (an amber frame and the sandbox's name on every such window, never fullscreen, closed when turned off).
// (2026-12-07) A sandbox the owner uses themselves, their everyday browser, can work like their own apps instead: its
// windows open ready to type into, may fill the screen and have no amber frame, and Ctrl+Alt+Delete always brings back
// the bar. Only the owner turns that on, here or at the machine; no agent's tool can.
// (2026-12-07) Under every sandbox, whether or not it may draw, two more: this computer's game controllers, and running
// whole virtual machines at full speed (`ic os devices`). They are separate from drawing, reach a running sandbox when it
// is next updated, and, like trust, only the owner grants them.
// (2026-12-08) The sandbox the reader keeps in Intentic OS's dock comes first and says so: its apps open on whatever
// Space is on screen. Until it may show windows and work like the owner's own apps, its row offers both in one press.

export interface ScreenActions {
    readonly status: () => Promise<OsScreenStatus | null>;
    /** `trusted` with `allowed` only: off, in the amber frame, or like the owner's own apps. */
    readonly allow: (slug: string, allowed: boolean, trusted: boolean) => Promise<OsScreenStatus | null>;
    /** Grant or withdraw one device, whatever the sandbox may draw. */
    readonly device: (slug: string, power: OsScreenDevice, on: boolean) => Promise<OsScreenStatus | null>;
}

/** The card's one seam: a preview or test supplies it without making a web page look like a Tauri window. */
export const SCREEN_ACTIONS: InjectionKey<ScreenActions> = Symbol(`sandbox windows`);
export const screenActions: ScreenActions = { status: osScreenStatus, allow: osScreenAllow, device: osScreenDevice };

/** One switch on the card: a sandbox by the name the app knows it by, else its slug. */
export interface WindowRow {
    readonly slug: string;
    readonly name: string;
    readonly allowed: boolean;
    /** Allowed, and its windows work like the owner's own apps. */
    readonly trusted: boolean;
    /** Allowed, running, and the screen service has its socket open: it can draw now. */
    readonly drawing: boolean;
    /** Granted this computer's game controllers, whether or not it may draw. */
    readonly controllers: boolean;
    /** Granted the processor's virtualization, to run whole virtual machines, whether or not it may draw. */
    readonly kvm: boolean;
    /** The sandbox in the dock: its apps open wherever the owner is. */
    readonly docked: boolean;
}

/** One of this computer's sandboxes as the app lists them: its slug, the name it knows it by, its platform id. */
export interface ListedSandbox {
    readonly slug: string;
    readonly name?: string | undefined;
    readonly platformId?: string | null | undefined;
}

/**
 * Every sandbox ic lists, named, the one in the dock first and the rest in name order. `docked` is the roster's platform
 * id, matched to a slug through this computer's list: a docked sandbox that does not run here marks no row. Pure.
 */
export const windowRowsOf = (status: OsScreenStatus, sandboxes: readonly ListedSandbox[], docked?: string): readonly WindowRow[] => {
    const names = new Map(sandboxes.map((sandbox) => [sandbox.slug, sandbox.name?.trim()]));
    const dockedSlug = docked === undefined ? undefined : sandboxes.find((sandbox) => sandbox.platformId === docked)?.slug;
    return status.sandboxes
        .map((row) => ({
            slug: row.slug,
            name: names.get(row.slug) || row.slug,
            allowed: row.allowed,
            trusted: row.allowed && row.trusted === true,
            drawing: row.allowed && row.socket,
            controllers: row.controllers === true,
            kvm: row.kvm === true,
            docked: row.slug === dockedSlug,
        }))
        .sort((one, other) => Number(other.docked) - Number(one.docked) || one.name.localeCompare(other.name));
};

/** Whether a row offers the one press that lets it show windows and work like the owner's own apps: the docked one,
 *  until it does both. Pure. */
export const offersNative = (row: WindowRow): boolean => row.docked && !row.trusted;
