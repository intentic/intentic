import { z } from "zod";

// Who an automation's fire goes to (schemas/automations.ts), in a module of its own so automations.ts stays under its size.

// What an assistant answers, word for word, to a turn nobody typed when there is nothing worth telling its person: their
// devices are sent nothing. The conversation keeps it, so a silence is there to be read too.
export const NOTHING_TO_SAY = "Nothing to say.";

// What a passing check sets off. `agent` (the default) is a new agent with the prompt, as every automation always did;
// `conversation` continues one that already exists, the way a watch wakes the conversation that armed it, so a plan
// made weeks ago resumes where it stopped; `notify` runs no model at all, and only tells the owner what the check saw.
// (2026-11-26) `extension` runs no model either: it hands the fire to a handler an extension's backend registered
// (`api.automations.onFire`) and its manifest declares (`permissions.fires`), through a backend-host door no person's,
// panel's or agent's token reaches. Only that extension saves one naming itself; a fire made while its backend is down
// is kept and handed over once it is back. An older daemon skips such an entry and keeps it in the file.
export const AutomationTargetSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("agent").describe("A new agent, told the prompt and what the check saw.") }),
    z.object({
        kind: z.literal("conversation").describe("An existing conversation, continued with what the check saw and the prompt."),
        conversationId: z.string().min(1).describe("Which conversation."),
    }),
    // Named by the person rather than by their conversation's id, so it can be saved before they ever opened it: the fire
    // opens their assistant ("Your assistant", their home conversation) when it is not there yet.
    z.object({
        kind: z
            .literal("assistant")
            .describe(`One person's own assistant, told what happened and the prompt. What it answers reaches their devices; exactly "${NOTHING_TO_SAY}" sends nothing.`),
        member: z.string().min(1).max(320).describe("Whose, by address."),
    }),
    z.object({ kind: z.literal("notify").describe("No agent: a notification to the owner with what the check saw.") }),
    z.object({
        kind: z.literal("extension").describe("No agent: an extension's own code, woken through a handler its backend registered."),
        extension: z.string().min(1).describe("The extension, as publisher.name."),
        handler: z.string().min(1).describe("Which of its handlers, as its manifest's `permissions.fires` names them."),
    }),
]);
export type AutomationTarget = z.infer<typeof AutomationTargetSchema>;
