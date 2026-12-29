import { z } from "zod";
import { IntenticOsUsageSchema } from "./intentic-os-usage.js";

// WHAT A PC HANDS ITS SANDBOX of `ic os telemetry show`, and what the sandbox answers (2026-12-28). The machine agent on
// Intentic OS asks the sandbox how far it already has this PC's figures (GET), reads what came since from the system, and
// posts it, on the link's own token. The sandbox keeps the figures and is the only one that says how far they go, so a PC
// that was reinstalled, or an agent that restarted, sends nothing twice. The daemon's side is hosts/os-usage/.

/* Only a PC whose own setting is `send` hands anything over, so an answer with another one is not a report. The names of the
   sandboxes and the browser's own account of its pages stay on the PC: a report that carries them is read without them. */
export const OsUsageReportSchema = IntenticOsUsageSchema.omit({ names: true, tabs: true }).extend({ telemetry: z.literal("send") });
export type OsUsageReport = z.infer<typeof OsUsageReportSchema>;

/** How far a sandbox has a PC's figures: the end of the last step it kept, milliseconds since 1970. Missing when it has none. */
export const OsUsageHeldSchema = z.object({ until: z.number().int().nonnegative().optional() });
export type OsUsageHeld = z.infer<typeof OsUsageHeldSchema>;

/** The answer to a report. One that starts before what is already held is not taken, and `until` says where to go on from. */
export const OsUsageTakenSchema = OsUsageHeldSchema.extend({ taken: z.boolean() });
export type OsUsageTaken = z.infer<typeof OsUsageTakenSchema>;

/** The length of the steps a PC sends. */
export const OS_USAGE_STEP_MS = 5 * 60_000;
/** How far back a PC looks for a sandbox that has nothing of it yet: what its system keeps. */
export const OS_USAGE_LOOKBACK_MS = 14 * 24 * 60 * 60_000;
