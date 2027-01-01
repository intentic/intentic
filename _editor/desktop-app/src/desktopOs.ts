import {
    IntenticOsBarStatusSchema,
    type IntenticOsBarStatus,
    type IntenticOsChannel,
    type IntenticOsGraphicsDriver,
    type IntenticOsStatus,
    type IntenticOsUpdateCheck,
} from "@intentic/sandbox-contract/schemas/intentic-os";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/* INTENTIC OS (src-tauri/src/os.rs runs the OS's own `ic os`): the system this computer runs, when it is Intentic OS,
   and the changes System settings makes to it. The answers are ic's JSON (the contract's intentic-os schema). */

/** A change to the OS, as every window hears it named. */
export type OsVerb = `update` | `rollback` | `channel` | `graphics` | `displaylink` | `reboot` | `recovery` | `shutdown`;

/** How a change ended (os.rs `RunEnd`). */
export interface OsRunEnd {
    readonly verb: OsVerb;
    /** It was to take this computer down: a restart into what it staged or queued, a plain one, a shutdown. */
    readonly apply: boolean;
    /** `done`: ic did it. `failed`: it stopped. `notOs`: ic says this is not Intentic OS. `busy`: another change, or other
     *  work of the app's on this computer, was running, and this one never started. */
    readonly outcome: `done` | `failed` | `notOs` | `busy`;
    readonly code: number | null;
    /** It ran past the app's hour and was stopped. */
    readonly timedOut: boolean;
    /** Why it stopped, in ic's words. */
    readonly reason: string | null;
    readonly log: string | null;
    /** ic ran, so its lines and its end reached every window; false for one refused before it began. */
    readonly ran: boolean;
}

/** One moment of a change, as every window hears it: it began, a line it printed, how it ended. */
export type OsRunEvent =
    | { readonly kind: `started`; readonly verb: OsVerb; readonly apply: boolean; readonly channel: IntenticOsChannel | null }
    | { readonly kind: `line`; readonly verb: OsVerb; readonly stream: `stdout` | `stderr`; readonly text: string }
    | ({ readonly kind: `exit` } & OsRunEnd);

// Null on a computer that is not Intentic OS, which has no card for it; rejects with ic's words when it did not answer.
export const osStatus = async (): Promise<IntenticOsStatus | null> => (await invoke<IntenticOsStatus | null>(`os_status`)) ?? null;
/** Whether a newer image is out on this computer's channel. Downloads nothing. */
export const osUpdateCheck = (): Promise<IntenticOsUpdateCheck> => invoke(`os_update_check`);
// Minutes long, and every ending is an answer; each rejects only when it never ran.
export const osUpdate = (apply: boolean): Promise<OsRunEnd> => invoke(`os_update`, { apply });
export const osRollback = (apply: boolean): Promise<OsRunEnd> => invoke(`os_rollback`, { apply });
export const osReboot = (): Promise<OsRunEnd> => invoke(`os_reboot`);
/** Restart into the menu that repairs this computer, before anything on it starts. */
export const osRebootToRecovery = (): Promise<OsRunEnd> => invoke(`os_reboot_to_recovery`);
/** Put the disk's recovery key on this computer's own screen, beside the session, and answer once it is gone from there. It
 *  never passes through the app. */
export const osShowRecoveryKey = (): Promise<void> => invoke(`os_show_recovery_key`);
export const osShutdown = (): Promise<OsRunEnd> => invoke(`os_shutdown`);
export const osChannel = (channel: IntenticOsChannel): Promise<OsRunEnd> => invoke(`os_channel`, { channel });
/** Which driver an older NVIDIA card has from the next start on. */
export const osGraphics = (driver: IntenticOsGraphicsDriver): Promise<OsRunEnd> => invoke(`os_graphics`, { driver });
/** Whether this computer has Synaptics' program for the screens on a DisplayLink dock: `true` accepts its agreement. */
export const osDisplaylink = (accept: boolean): Promise<OsRunEnd> => invoke(`os_displaylink`, { accept });
export const onOsRun = (handler: (event: OsRunEvent) => void): Promise<UnlistenFn> =>
    listen<OsRunEvent>(`desktop://os-run`, (event) => handler(event.payload));

/** The DOM event the app hands a page of its own the system's reading by, each time it changes (shell/status.rs `PAGE_EVENT`). */
export const OS_STATUS_EVENT = `intentic-os-status`;

/** The reading such an event carries; nothing for any other event. Pure. */
export const osStatusOf = (event: Event): IntenticOsBarStatus | undefined => {
    if (!(event instanceof CustomEvent)) {
        return undefined;
    }
    const read = IntenticOsBarStatusSchema.safeParse(event.detail);
    return read.success ? read.data : undefined;
};
