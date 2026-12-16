import { z } from "zod";
import { AutomationSchema } from "./automations.js";
import { RevisionSchema, STALE_WRITE } from "./revisions.js";

// A save of the whole automation (schemas/revisions.ts): the automation, and the revision of it the save was made from.
export const AutomationWriteSchema = AutomationSchema.extend({
    revision: RevisionSchema.optional().describe(
        "The revision of the automation this save was made from (`automations.list`). When it has moved since (another window's edit, the sandbox switching it off), nothing is written and the refusal carries it as it now stands. Leave it out to write it whatever it holds, as a save always did.",
    ),
});
export type AutomationWrite = z.infer<typeof AutomationWriteSchema>;
// What a save made from an automation that has moved since is refused with (409): the automation now, or none once it was
// removed.
export const AutomationConflictSchema = z.object({
    reason: z.literal(STALE_WRITE),
    current: AutomationSchema.extend({ revision: RevisionSchema })
        .optional()
        .describe("The automation as it is stored now, at its revision: make the change to it and save again. Absent when it has been removed since."),
});
export type AutomationConflict = z.infer<typeof AutomationConflictSchema>;
