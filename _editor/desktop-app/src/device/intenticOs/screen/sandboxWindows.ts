import { ref } from "vue";
import { sandboxList } from "../../../desktop";
import { osScreenAllow, osScreenDevice, osScreenStatus, type OsScreenDevice, type OsScreenStatus } from "../../../osSettings";
import { readInto } from "../reading";

// SANDBOX WINDOWS (src-tauri/src/shell/screen.rs runs `ic os screen`), as System settings' section of that name changes
// them (../../../systemSettings/WindowsPane.vue): which of this computer's sandboxes may open windows of their own on its
// screen. Every one may until the owner turns it off here (2026-12-22; before that none could until it was turned on);
// ic's screen service holds the rest (an amber frame and the sandbox's name on every such window, never fullscreen,
// closed when turned off).
// (2026-12-07) A sandbox the owner uses themselves, their everyday browser, can work like their own apps instead: its
// windows open ready to type into, may fill the screen and have no amber frame, and Ctrl+Alt+Delete always brings back
// the bar. Only the owner turns that on, here or at the machine; no agent's tool can.
// (2026-12-07) Under every sandbox, whether or not it may draw, two more: this computer's game controllers, and running
// whole virtual machines at full speed (`ic os devices`). They are separate from drawing, reach a running sandbox when it
// is next updated, and, like trust, only the owner grants them.
// (2026-12-08) The sandbox the reader keeps in Intentic OS's dock comes first and says so: its apps open on whatever
// Space is on screen. Until it works like the owner's own apps, its row offers that in one press (and showing windows
// with it, where that was turned off).

export const screenStatus = ref<OsScreenStatus | undefined>(undefined);
/** The sandbox whose switch is being changed: one at a time, and its switches hold still meanwhile. */
export const screenChanging = ref<string | undefined>(undefined);
export const screenError = ref<string | undefined>(undefined);
/** This computer's sandboxes as the app lists them: the names the rows are read by. */
export const listed = ref<readonly ListedSandbox[]>([]);

const loadNames = async (): Promise<void> => {
    try {
        listed.value = await sandboxList();
    } catch (error) {
        // Docker down: each row falls back to its slug, or to the name read before.
        console.error(`[system settings] this computer's sandboxes could not be listed:`, error);
    }
};

export const loadScreen = async (): Promise<void> => {
    await Promise.all([
        screenChanging.value === undefined ? readInto(`sandbox windows`, osScreenStatus, screenStatus, screenError) : undefined,
        loadNames(),
    ]);
};

const change = async (slug: string, make: () => Promise<OsScreenStatus | null>): Promise<void> => {
    if (screenChanging.value !== undefined) {
        return;
    }
    screenChanging.value = slug;
    screenError.value = undefined;
    try {
        screenStatus.value = (await make()) ?? undefined;
    } catch (error) {
        screenError.value = String(error);
    } finally {
        screenChanging.value = undefined;
    }
};

/** Off, in the amber frame, or like the owner's own apps: turning a sandbox off takes its trust with it. */
export const allowWindows = (slug: string, allowed: boolean, trusted = false): Promise<void> =>
    change(slug, () => osScreenAllow(slug, allowed, allowed && trusted));

/** A device grant, apart from drawing. */
export const grantDevice = (slug: string, power: OsScreenDevice, on: boolean): Promise<void> => change(slug, () => osScreenDevice(slug, power, on));

/** One row: a sandbox by the name the app knows it by, else its slug. */
export interface WindowRow {
    readonly slug: string;
    readonly name: string;
    readonly allowed: boolean;
    /** Allowed, and its windows work like the owner's own apps. */
    readonly trusted: boolean;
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
            controllers: row.controllers === true,
            kvm: row.kvm === true,
            docked: row.slug === dockedSlug,
        }))
        .sort((one, other) => Number(other.docked) - Number(one.docked) || one.name.localeCompare(other.name));
};

/** Whether a row offers the one press that lets it show windows and work like the owner's own apps: the docked one,
 *  until it does both. Pure. */
export const offersNative = (row: WindowRow): boolean => row.docked && !row.trusted;
