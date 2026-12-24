import { z } from "zod";
import type { AgentHarness, AgentProvider } from "./agent.js";
import { ResumeRoutingSchema } from "./providers/plan-limits.js";

// WHAT A PERSON PICKED FOR A CONVERSATION'S NEXT TURN: provider, loop, model, effort and account in one command
// (`agent.pick`), which the daemon always takes and keeps on the conversation until a turn begins. Before it, an account
// went by `switchAccount` (refused while a turn ran), waiting words by `queueReroute`, and a provider or model only with
// the next message, so every window kept its own list of picks the sandbox had not taken yet. (2026-12-23)
const { agent, harness, model, effort, account } = ResumeRoutingSchema.shape;
const picks = {
    agent: agent.describe("Which provider serves the conversation's next turn."),
    harness: harness.describe("Which agentic loop runs it."),
    model: model.describe("Which model. Left out: the conversation's own on the provider it already runs on, else the provider's default."),
    effort: effort.describe("How hard the model should think. Left out: the conversation's own on the same provider and model, else the model's default."),
    account: account.describe("Which of that provider's connected accounts pays for it. Left out: the account the conversation runs on, or, on another provider, whichever of its accounts can serve with the most room."),
};

// Named, never inferred: the card's schema then names this type inside every route that carries a card, as `press` does
// (agent-press.ts says why: TS7056).
export interface AgentPick {
    readonly agent: AgentProvider;
    readonly harness: AgentHarness;
    readonly model?: string | undefined;
    readonly effort?: string | undefined;
    readonly account?: string | undefined;
}
export const AgentPickSchema: z.ZodType<AgentPick> = z.object(picks).describe("What a person picked for the conversation's next turn.");

export const PickServingSchema = z.object({
    conversationId: z.string().min(1).describe("Which conversation the pick is for."),
    ...picks,
});
export type PickServing = z.infer<typeof PickServingSchema>;

export const ServingPickedSchema = z.object({
    picked: AgentPickSchema.describe("The pick as the sandbox now holds it."),
});
export type ServingPicked = z.infer<typeof ServingPickedSchema>;
