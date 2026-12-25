import { z } from "zod";
import { AiAccountKeySchema } from "./members.js";

/* THE AI ACCOUNTS ONE CONVERSATION KEEPS OFF, and everything it starts keeps off with it (2026-12-25). An owner who wanted
   a night's campaign off one account had nowhere to say it but the prompt, so the agent wrote a guard of its own: when the
   other account ran out, the sandbox moved four subagents 94 minutes in onto the very account it had been told to leave
   alone, and the guard cancelled all four. This only narrows what the people the conversation works for may use (Access),
   and it is a preference, not a limit: a person who picks one of these accounts by hand runs on it. */
export const avoidAccountsOverride = z
    .array(AiAccountKeySchema)
    .optional()
    .describe(
        "The AI accounts this conversation keeps off, as `provider:account`, or a provider alone for every account of it. What it starts keeps off them too. Absent means none of its own.",
    );

/** POST /agents/{id}/avoid-account: put one account on the conversation's list, or take it off. */
export const AgentAvoidAccountSchema = z.object({
    id: z.string().min(1).describe("Which conversation."),
    account: AiAccountKeySchema.describe("Which account, as `provider:account`, or a provider alone for every account of it."),
    avoid: z.boolean().describe("Whether its turns, and those of what it starts, keep off that account from the next one."),
});
export type AgentAvoidAccount = z.infer<typeof AgentAvoidAccountSchema>;
