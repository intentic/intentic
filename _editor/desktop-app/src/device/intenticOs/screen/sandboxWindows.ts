import type { IntenticOsLeave } from "@intentic/sandbox-contract/schemas/intentic-os";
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
// (2027-01-01) And the microphone and the camera, which a sandbox is asked about on a card of its own the first time an app
// in it wants them (../../../recording/): here is where that answer is seen and changed, which holds at once.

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
    /** The owner's word on the microphone, and on the camera: not asked yet until an app in it wants one. */
    readonly microphone: IntenticOsLeave;
    readonly camera: IntenticOsLeave;
    /** It runs in a virtual machine of its own, which neither its windows nor these two get out of. */
    readonly microvm: boolean;
    /** The one this computer came with. */
    readonly own: boolean;
}

/** One of this computer's sandboxes as the app lists them: its slug, and the name it knows it by. */
export interface ListedSandbox {
    readonly slug: string;
    readonly name?: string | undefined;
}

/** Every sandbox ic lists, named, in name order. Pure. */
export const windowRowsOf = (status: OsScreenStatus, sandboxes: readonly ListedSandbox[]): readonly WindowRow[] => {
    const names = new Map(sandboxes.map((sandbox) => [sandbox.slug, sandbox.name?.trim()]));
    return status.sandboxes
        .map((row) => ({
            slug: row.slug,
            name: names.get(row.slug) || row.slug,
            allowed: row.allowed,
            trusted: row.allowed && row.trusted,
            controllers: row.controllers,
            kvm: row.kvm,
            microphone: row.microphone,
            camera: row.camera,
            microvm: row.microvm,
            own: row.own,
        }))
        .sort((one, other) => one.name.localeCompare(other.name));
};
