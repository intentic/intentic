import { z } from "zod";
import { AgentIdSchema } from "./agents.js";

// A LAND CONFLICT'S FIX PRESSED WHILE ITS CONVERSATION'S TURN RUNS, held by the sandbox. Steered into the middle of other
// work a rebase would derail both, so the press means "ask it once this turn ends". The editor used to hold that promise
// itself, and a reload, a second window or another device never saw it. The sandbox now keeps it: it asks the
// conversation the moment its turn ends, checks first that there is still a clash its agent can reach, and says how that
// went to every window, one that connects later included. Memory only: a restart forgets it.

// Where the queued fix stands. `waiting` for the turn to end, `asking` (reading the clash again, handing it over),
// `asked` while the turn it started runs; then how it ended without one: `withdrawn` (nothing is left to fix, or the
// conversation is gone), `refused` (no turn could fix what is left), or `failed` (the conversation took nothing).
export const QueuedFixStateSchema = z.enum(["waiting", "asking", "asked", "withdrawn", "refused", "failed"]);
export type QueuedFixState = z.infer<typeof QueuedFixStateSchema>;

// Why it ended without asking.
// resolved: the clash had stopped being in the way by the time the turn ended; the conversation is ready to land.
// gone: the conversation was discarded, or no longer works in a branch of its own.
// workspace: what still blocks is the person's own uncommitted edits, which no rebase reaches (`files` says how many).
// unreachable: the land could not reach the workspace's copy of `repos` at all.
export const QueuedFixWhySchema = z.enum(["resolved", "gone", "workspace", "unreachable"]);
export type QueuedFixWhy = z.infer<typeof QueuedFixWhySchema>;

export const QueuedFixSchema = z.object({
    id: z.string().describe("This queued fix, for taking it back or putting its outcome away."),
    agent: z.string().describe("The conversation it asks."),
    queuedAt: z.number().describe("When it was pressed, in milliseconds."),
    by: z.string().optional().describe("Who pressed it. Absent when the sandbox signs nobody in."),
    state: QueuedFixStateSchema.describe("Waiting for the turn to end, asking, asked, or how it ended without asking."),
    why: QueuedFixWhySchema.optional().describe("Why it ended without asking, for `withdrawn` and `refused`."),
    files: z.number().optional().describe("For `workspace`: how many blocked files the person's own edits hold."),
    repos: z.array(z.string()).optional().describe("For `unreachable`: the repositories the land could not reach."),
    reason: z.string().optional().describe("The sandbox's own words, for `failed`, or a re-check that did not go through."),
    settledAt: z.number().optional().describe("When it ended or was asked, in milliseconds."),
});
export type QueuedFix = z.infer<typeof QueuedFixSchema>;

export const QueuedFixesSchema = z.object({
    fixes: z.array(QueuedFixSchema).describe("Every queued fix still waiting or asked, and how the recent ones ended, oldest first."),
});
export type QueuedFixes = z.infer<typeof QueuedFixesSchema>;

export const QueuedFixDropSchema = AgentIdSchema.extend({
    fix: z.string().optional().describe("The queued fix's own id: only that one goes, so a fix pressed again since is kept. Absent for whichever stands."),
});
