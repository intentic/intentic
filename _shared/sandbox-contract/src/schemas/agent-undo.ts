// What a conversation's landed work can be taken back out of the workspace as (contracts/agents-undo.contract.ts): its
// landed changes one update at a time, newest first, and what a press that takes some of them out answers.
import { z } from "zod";
import { LandConflictSchema } from "./agent-land.js";

export const LandedUpdateSchema = z.object({
    key: z.string().describe("Names this update to `undo`."),
    title: z.string().describe("What it changed: its commit's subject, or the conversation's own name where nothing is committed yet."),
    at: z.number().describe("When it reached the workspace, in milliseconds."),
    files: z.number().describe("How many files it touched."),
    repos: z.array(z.string()).describe("The repositories it reached."),
    committed: z.boolean().describe("Whether it is in the workspace's history. Undoing a commit adds one that reverses it; undoing what is not committed yet takes the edits out."),
    with: z
        .array(z.object({ id: z.string().describe("The conversation."), title: z.string().optional().describe("What it is called.") }))
        .optional()
        .describe("Other conversations whose work is in the same commit, and goes out with it. Absent when there are none."),
});
export type LandedUpdate = z.infer<typeof LandedUpdateSchema>;

export const LandedUpdatesSchema = z.object({
    updates: z.array(LandedUpdateSchema).describe("What it landed that is still in the workspace, newest first. Empty when nothing of it is there to undo."),
});
export type LandedUpdates = z.infer<typeof LandedUpdatesSchema>;

export const AgentUndoSchema = z.object({
    id: z.string().min(1).describe("Which conversation's landed work to take out."),
    // The keys rather than a count: a land that arrived while the reader looked at the list is never undone unseen.
    updates: z
        .array(z.string().min(1))
        .min(1)
        .describe("The updates to undo, by their keys: the newest first and every one after it down to the oldest to go, as listed. Refused when the list has changed since."),
});

export const AgentUndoResultSchema = z.object({
    undone: z.boolean().describe("Whether the updates were taken out. When not, nothing was changed."),
    conflicts: z
        .array(LandConflictSchema)
        .optional()
        .describe("The files that stopped it, grouped per repository: later work built on them, or your own uncommitted edits are in the way."),
});
export type AgentUndoResult = z.infer<typeof AgentUndoResultSchema>;
