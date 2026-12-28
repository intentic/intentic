import { z } from "zod";
import { AgentReplySchema } from "../../schemas/providers/plan-limits.js";
import { AgentAccessSchema, EditScopeSchema, ManageRightSchema } from "../../schemas/members.js";
import { MemberTierSchema } from "../../schemas/shared.js";

// Approval state belongs to the parent: a runner's need answer goes back without an asserted person, while a person's
// ordinary remote-card answer comes down with the identity the parent verified. The two directions are deliberately
// different doors, so a runner cannot promote its own word into a named approver's.

export const runnerNeedReplyUrl = (parentUrl: string): string => `${parentUrl.replace(/\/$/, "")}/system/runners/replies/need`;

export const RunnerNeedReplyRequestSchema = AgentReplySchema;
export const RunnerNeedReplyAnswerSchema = z.object({ applied: z.boolean(), refused: z.string().optional() });
export type RunnerNeedReplyAnswer = z.infer<typeof RunnerNeedReplyAnswerSchema>;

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

// `at` is the parent's report time, used only to reject an older report arriving late. The runner stamps its own receipt
// time before aging quietMs, so the two machines' clocks never have to agree.
export const RunnerEditorPresenceSchema = z.object({
    people: z.array(z.string()),
    quietMs: z.number().nonnegative(),
    at: z.number().nonnegative(),
});
export type RunnerEditorPresence = z.infer<typeof RunnerEditorPresenceSchema>;
