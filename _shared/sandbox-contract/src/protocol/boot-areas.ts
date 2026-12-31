import { z } from "zod";

// THE PARTS OF THE SANDBOX THAT OPEN ON THEIR OWN WHILE THE DAEMON STARTS. One slow or stuck step of a boot holds only
// the areas that need it: with a git that hangs, a person still reads and edits files, opens a terminal and changes
// settings. Which steps an area waits for is declared beside each step (the daemon's bootstrap/boot-chain.ts), and a route
// names its area in its RouteMeta.
export const BOOT_AREAS = ["files", "terminals", "settings", "agents", "extensions", "automations"] as const;
export type BootArea = (typeof BOOT_AREAS)[number];

/** What a daemon says of one area. A string on the wire, so a word a later daemon adds never fails an older reader. */
export type BootAreaState = "opening" | "open" | "degraded";

/** A step of the boot that failed or ran out of time, and what it holds or left behind. */
export const BootStepFaultSchema = z.object({
    // The step's key in `steps`.
    step: z.string(),
    // The areas that waited for it.
    areas: z.array(z.string()),
    // For a person to read: what was being done, how it went, and why an area that stays closed does.
    why: z.string(),
});
export type BootStepFault = z.infer<typeof BootStepFaultSchema>;

/** The part of a boot's progress an area is read from. */
export interface AreaReading {
    readonly ready: boolean;
    readonly areas?: Readonly<Record<string, string>> | undefined;
}

/**
 * Where one area stands. A daemon from before the areas says only `ready`, which opened everything at once; one that
 * never said anything of its boot is taken to be up.
 */
export const bootAreaState = (boot: AreaReading | undefined, area: BootArea): BootAreaState => {
    if (boot === undefined) {
        return "open";
    }
    const said = boot.areas?.[area];
    if (said === "open" || said === "degraded") {
        return said;
    }
    return boot.ready ? "open" : "opening";
};

/** Whether calls of this area are answered: open, with or without a step that failed. */
export const bootAreaOpen = (boot: AreaReading | undefined, area: BootArea): boolean => bootAreaState(boot, area) !== "opening";
