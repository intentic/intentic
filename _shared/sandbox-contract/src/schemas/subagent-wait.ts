import { z } from "zod";

// WHAT A SPAWNED SUBAGENT THAT HAS NOT STARTED WAITS ON, as facts to draw. The roster's `summary` says the same in a
// paragraph for the parent agent, which plans by it; a person's screen printed that paragraph whole until 2026-12-22,
// six lines of allowance arithmetic nobody read. One kind per thing a start waits for, each with only the figures its
// drawing needs; a figure the daemon does not know (a start a restart brought back) is absent, never guessed.

/** One account that has no room for the child now: what is left of the window that decides it, and who spends it. */
export const SubagentWaitAccountSchema = z.object({
    name: z.string().describe("The account, by the name its owner gave it."),
    leftPercent: z.number().optional().describe("What is left of the allowance window that holds the child back. Absent when nothing has read it."),
    reopensAt: z.number().optional().describe("When that window reopens, in milliseconds."),
    running: z.number().describe("How many agents spend the account now."),
    most: z
        .number()
        .optional()
        .describe("The most agents it takes at once just now, where that is what holds the child back rather than how much is left."),
});
export type SubagentWaitAccount = z.infer<typeof SubagentWaitAccountSchema>;

// Where it stands among the subagents waiting for the same room, from 1; absent when it waits alone.
const place = z.object({ at: z.number(), of: z.number() }).optional().describe("Where it stands in line, when others wait for the same room.");

export const SubagentWaitSchema = z.discriminatedUnion("on", [
    z.object({
        on: z.literal("allowance"),
        accounts: z.array(SubagentWaitAccountSchema).describe("Each account it could run on, and why not now. Empty when all of them are spent."),
        at: z.number().optional().describe("When it tries again by itself, in milliseconds, where the whole provider is spent until then."),
    }),
    // Siblings it starts after: ones its parent named, or the first on a provider, which goes alone to show what one costs
    // or that anything answers there at all.
    z.object({
        on: z.literal("siblings"),
        ids: z.array(z.string()).describe("The subagents it starts after."),
        stuck: z.array(z.string()).optional().describe("Those of them that will not finish by themselves: they failed, or their work waits for the parent."),
    }),
    z.object({
        on: z.literal("seat"),
        running: z.number().optional().describe("How many of its parent's subagents run now."),
        most: z.number().optional().describe("The most of them that may run at once."),
    }),
    z.object({
        on: z.literal("memory"),
        freeBytes: z.number().optional().describe("Memory free when it began to wait."),
        needBytes: z.number().describe("Memory it needs to start."),
        place,
    }),
    z.object({ on: z.literal("disk"), place }),
    z.object({
        on: z.literal("owner"),
        sandbox: z.string().optional().describe("The sandbox whose owner has to allow it, when it was handed to another one."),
    }),
    // A follow-up behind the turn already running on it.
    z.object({ on: z.literal("turn") }),
    // The sandbox restarted during its turn, and the turn may yet resume.
    z.object({ on: z.literal("restart") }),
]);
export type SubagentWait = z.infer<typeof SubagentWaitSchema>;
