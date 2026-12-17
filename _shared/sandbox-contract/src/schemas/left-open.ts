import { z } from "zod";

// WHAT A TURN SAID IT LEFT UNDONE, read by the sandbox off the turn's own closing words (the daemon's
// conversations/left-open/), never asked of the agent: a closing's "Still open" or "Not done" part is the one account of
// that work, and a reader skimming a long reply files the card as finished with it. Unlike UnfinishedWorkSchema, which
// counts a checklist, these are the agent's own sentences, so each carries what kind of thing it is where a model on
// the `left-open` job sorted it; a check it only did not run is dropped there and never listed. Re-exported by
// agents.ts, whose summary carries it.
export const LeftOpenKindSchema = z.enum(["work", "owner", "rollout"]);
export type LeftOpenKind = z.infer<typeof LeftOpenKindSchema>;
export const LeftOpenItemSchema = z.object({
    id: z.string().describe("Names the item within its conversation, for setting it aside: stable for the same words."),
    text: z.string().describe("The item, one line, in the closing's own words or the sorting model's summary of them."),
    kind: LeftOpenKindSchema.optional().describe(
        "work: something it did not do, or a bug it found and left; owner: a decision or action only a person can take; rollout: done, but in effect only after an update, release or rebuild. Absent where no model sorted it.",
    ),
});
export type LeftOpenItem = z.infer<typeof LeftOpenItemSchema>;
export const LeftOpenSchema = z.object({
    at: z.number().describe("When the turn that said it ended, in milliseconds."),
    run: z.string().describe("The run whose closing said it."),
    items: z.array(LeftOpenItemSchema).min(1).describe("What is still open, in the order the closing gave it."),
});
export type LeftOpen = z.infer<typeof LeftOpenSchema>;
// A person's "not needed" on what a turn left open.
export const AgentSetAsideLeftOpenSchema = z.object({
    id: z.string().min(1).describe("Which conversation."),
    items: z
        .array(z.string().min(1))
        .optional()
        .describe("The items to set aside, by id; every item when absent."),
});
export type AgentSetAsideLeftOpen = z.infer<typeof AgentSetAsideLeftOpenSchema>;
// Whether what a turn left open owes a person a decision: anything but a rollout, which is news and happens by itself.
export const leftOpenCalls = (leftOpen: LeftOpen | undefined): boolean => leftOpen?.items.some((item) => item.kind !== "rollout") === true;
