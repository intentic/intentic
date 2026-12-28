import { z } from "zod";
import { AGENT_PRESSES } from "../protocol/route-meta.js";
import { GuardrailRuleSchema } from "./guardrails.js";

// What an agent may do of what a person does in the editor (protocol/route-meta.ts `AgentPress`), as its `manage` command
// lists it: read off the contract itself, so an action's words and inputs are its route's own.

export const ManageInputSchema = z.object({
    name: z.string().describe("The input's name, as `manage` takes it."),
    in: z.enum(["path", "query", "body"]).describe("Where the request carries it."),
    required: z.boolean().describe("Whether the action is refused without it."),
    schema: z.record(z.string(), z.unknown()).describe("What it takes, as JSON Schema."),
});
export type ManageInput = z.infer<typeof ManageInputSchema>;

export const ManageActionSchema = z.object({
    name: z.string().describe("Its name: `peers.addRunner`."),
    summary: z.string().describe("What it does, in a few words."),
    description: z.string().describe("The whole of what it does, and when it is refused."),
    press: z.enum(AGENT_PRESSES).describe("What it waits for: the guardrail for managing the sandbox (`managed`, `lasting`), or a person's yes each time (`card`)."),
    rule: GuardrailRuleSchema.describe("What happens if this conversation asks for it now: allow, it is done; queue or ask, a person is asked first; never, it is refused."),
    method: z.string(),
    path: z.string(),
    inputs: z.array(ManageInputSchema),
});
export type ManageAction = z.infer<typeof ManageActionSchema>;

export const ManageActionsSchema = z.object({
    actions: z.array(ManageActionSchema).describe("Every one, by name."),
});
export type ManageActions = z.infer<typeof ManageActionsSchema>;
