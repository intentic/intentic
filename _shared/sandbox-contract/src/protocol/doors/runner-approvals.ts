import { z } from "zod";
import { AgentAccessSchema, EditScopeSchema, ManageRightSchema } from "../../schemas/members.js";
import { MemberTierSchema } from "../../schemas/shared.js";

// A person answers a runner's cards at the parent, which verifies who they are and sends the answer down with that
// identity. Nothing goes the other way: a runner's token sits on the machine its agents run on, so an answer taken from
// it would let an agent approve its own ask.

// The authorization-relevant fields of the parent's verified Caller. This is accepted only from the parent over the
// runner's authenticated, inverted socket; no runner-to-parent door accepts this shape.
export const RunnerCallerSchema = z.object({
    email: z.string().min(1),
    name: z.string().optional(),
    picture: z.string().optional(),
    tier: MemberTierSchema,
    agents: AgentAccessSchema.optional(),
    edits: z.union([z.literal("none"), EditScopeSchema]).optional(),
    lands: z.literal(true).optional(),
    areas: z.array(z.string().min(1)).optional(),
    assistants: z.array(z.string().min(1)).optional(),
    manages: z.array(ManageRightSchema).optional(),
});
export type RunnerCaller = z.infer<typeof RunnerCallerSchema>;

// `epoch` and `sequence` order reports without relying on wall clocks. A connection snapshot resets the epoch; a delayed
// report from an older epoch or sequence cannot repaint a newer one. `at` remains for older parents and is not used for aging.
export const RunnerEditorPresenceSchema = z.object({
    people: z.array(z.string()),
    quietMs: z.number().nonnegative(),
    at: z.number().nonnegative(),
    epoch: z.string().min(1).optional(),
    sequence: z.number().int().nonnegative().optional(),
    reset: z.literal(true).optional(),
});
export type RunnerEditorPresence = z.infer<typeof RunnerEditorPresenceSchema>;
