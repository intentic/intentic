import { z } from "zod";

// THE SCREEN'S REST AND THE MACHINE'S SLEEP on Intentic OS, one of its own settings (intentic-os.ts): what `ic os power`
// prints and is asked beside the battery, held to the same golden (golden/intentic-os.json).
//
// Resting only darkens the screen, and locks it where there is a PIN: everything on the machine goes on. Asleep the
// hardware stops, and with it every sandbox and agent on it, until a person or its own clock wakes it.

/** The longest the screen may be told to wait for somebody, in minutes. */
export const INTENTIC_OS_LONGEST_DARK_AFTER = 240;
const darkAfter = z.number().int().min(1).max(INTENTIC_OS_LONGEST_DARK_AFTER);

/** What closing the lid does: the screen goes dark and everything goes on, or the machine sleeps. */
export const IntenticOsLidClosedSchema = z.enum(["rest", "sleep"]);
export type IntenticOsLidClosed = z.infer<typeof IntenticOsLidClosedSchema>;

// `ic os power state --json` (2026-12-27).
export const IntenticOsPowerStateSchema = z.object({
    // Null while no screen session runs, as on the server edition.
    screen: z.enum(["on", "dark"]).nullable(),
    // The lock screen is up. It opens with the owner's PIN, which no answer here holds.
    locked: z.boolean(),
    // Minutes with nobody at the machine until the screen goes dark; null for never.
    darkAfterMinutes: darkAfter.nullable(),
    // Null for a machine without one.
    lid: z.enum(["open", "closed"]).nullable(),
    whenLidClosed: IntenticOsLidClosedSchema,
    onBattery: z.boolean(),
    // Whether the hardware can sleep and wake itself by its clock.
    canSleep: z.boolean(),
    // Somebody told it to sleep, at `since`, and nobody has come since. It is awake while this is read, so `holding` says
    // what it waits for: an update being written, something due now, work in a sandbox, or a moment after its clock woke it.
    // Null is about to sleep.
    sleeping: z.object({ since: z.number().int(), holding: z.enum(["update", "due", "work", "woken"]).nullable() }).nullable(),
    // When a sleep would end by itself, a little ahead of the next thing a sandbox on the machine has planned.
    nextWakeAt: z.number().int().nullable(),
});
export type IntenticOsPowerState = z.infer<typeof IntenticOsPowerStateSchema>;

/** The file `ic os power state` reads the screen's part of its answer from, in the session's runtime folder
 *  (`$XDG_RUNTIME_DIR`), which the process that darkens and locks the screen rewrites at every change. Read by whoever
 *  cannot wait for ic, which asks the battery and the sandboxes too: 150 ms on a laptop, before every click. */
export const INTENTIC_OS_SCREEN_STATE_FILE = "rest/state.json";
export const IntenticOsScreenStateSchema = IntenticOsPowerStateSchema.pick({ screen: true, locked: true });

/** A change to when the screen rests: at least one of the two. `null` minutes is never. */
export interface IntenticOsPowerChange {
    readonly darkAfterMinutes?: number | null;
    readonly whenLidClosed?: IntenticOsLidClosed;
}

export const icOsPowerStateArgs = (): string[] => ["os", "power", "state", "--json"];
export const icOsPowerRestArgs = (): string[] => ["os", "power", "rest"];
export const icOsPowerWakeArgs = (): string[] => ["os", "power", "wake"];
/** `whenQuiet`: not before the agents on the machine are done, the one that asks among them. */
export const icOsPowerSleepArgs = (whenQuiet: boolean): string[] => ["os", "power", "sleep", ...(whenQuiet ? ["--when-quiet"] : [])];
// Answers with the state after (`--json`).
export const icOsPowerSetArgs = (change: IntenticOsPowerChange): string[] => {
    const args = ["os", "power", "set"];
    if (change.darkAfterMinutes !== undefined) {
        args.push("--dark-after", change.darkAfterMinutes === null ? "never" : String(darkAfter.parse(change.darkAfterMinutes)));
    }
    if (change.whenLidClosed !== undefined) {
        args.push("--lid-closed", IntenticOsLidClosedSchema.parse(change.whenLidClosed));
    }
    if (args.length === 3) {
        throw new Error("a power change names when the screen goes dark, what the lid does, or both");
    }
    return [...args, "--json"];
};

// `ic os lock status --json` (2026-12-27): whether the screen has a PIN, and whether whoever sits at it is still to be asked for
// one. Whoever went without, or a machine whose policy says `"screenLock": false`, is not.
export const IntenticOsLockStatusSchema = z.object({ enabled: z.boolean(), ask: z.boolean() });
export type IntenticOsLockStatus = z.infer<typeof IntenticOsLockStatusSchema>;
