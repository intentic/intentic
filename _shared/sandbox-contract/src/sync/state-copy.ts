import { z } from "zod";

/* THE STATE COPY (2026-12-26): this sandbox's own folder (`.intentic`: conversations, attached files, records, settings;
   what of it, BACKED_UP_STATE_PATHS in state/workspace-state.ts) copied one way into the folder a computer syncs /work
   to. Until then every such computer kept it by itself, whoever wanted it or not, and read the whole folder here every
   ten minutes however busy the disk was. Now a person turns it on for a sandbox (settings `stateCopy`), the sandbox says
   when a copy may be made (daemon hosts/sync/state-copy.ts: ten minutes after the last one, once its disk has been
   quiet), and a computer makes that one copy and leaves the folder alone until it is told of the next (machine
   sync/changes/state-copy.ts). Nothing reads the copy: it is there for a person to open. */

// How long after one copy the next is due, and how long a computer waits after one that failed.
export const STATE_COPY_EVERY_MS = 600_000;

// What the sandbox says on the change signal (SyncChangesSchema). `wanted` is the setting, absent while the sandbox
// cannot read it: a computer then keeps to what it was last told. `run` is the copy to make now, a number that only
// rises (the sandbox's clock when it came due), and it is there only while the sandbox's disk is quiet enough to make it.
export const SyncStateCopySchema = z.object({
    wanted: z.boolean().optional(),
    run: z.number().int().positive().optional(),
});
export type SyncStateCopy = z.infer<typeof SyncStateCopySchema>;

// What a device last heard, as one word it hands back with its next ask (`&copy=`), so the sandbox answers at once when
// it would say something else. A device from before the choice sends none, and is never woken by it.
export const syncStateCopyWord = (said: SyncStateCopy | undefined): string => {
    if (said?.wanted === undefined) {
        return "unsaid";
    }
    return said.wanted ? String(said.run ?? "on") : "off";
};

// How the copy stands on one computer, in its report (DevicePairingSchema).
export const DeviceStateCopySchema = z.object({
    // What the sandbox last told this computer; it keeps no copy running, nor makes one, while this is false.
    wanted: z.boolean(),
    // Set while a copy is being made.
    copying: z.boolean().optional(),
    // The last copy made in full: the sandbox's number for it, and when, by this computer's clock.
    run: z.number().int().positive().optional(),
    at: z.number().optional(),
    // Why the last try did not finish, in the computer's own words; gone with the next copy made.
    failure: z.string().optional(),
});
export type DeviceStateCopy = z.infer<typeof DeviceStateCopySchema>;

// What the sandbox itself knows (SyncStatusSchema): since when a copy that is due has been waiting for its disk.
export const StateCopyStatusSchema = z.object({ waitingSince: z.number().optional() });
export type StateCopyStatus = z.infer<typeof StateCopyStatusSchema>;
