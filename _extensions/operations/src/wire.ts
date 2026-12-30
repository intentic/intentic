import { AgentRunPickSchema } from "@intentic/sandbox-contract/schemas/agent";
import { fixCameToShape } from "@intentic/sandbox-contract/state/fix-closing";
import { z } from "zod";

/* THE WIRE BETWEEN THE TWO HALVES: what the backend (src/server) answers at /x/<id>/…, read by the view, the Inbox's rows
   and the agent's tools. zod only, so the browser bundle never pulls the backend in. */

export const SeveritySchema = z.enum([`danger`, `warning`]);

// The agent on a problem, as the contract's `fixStance` reads its latest attempt.
const ProblemAgentSchema = z.object({
    conversationId: z.string(),
    stance: z.enum([`working`, `needs-you`, `ready`, `landed`, `waiting`, `ended`]),
    label: z.string(),
    hint: z.string(),
    said: z.string().optional(),
    failure: z.string().optional(),
    files: z.number().optional(),
    ...fixCameToShape,
    // When its fix landed, while that is its last word.
    landedAt: z.number().optional(),
});
export type ProblemAgent = z.infer<typeof ProblemAgentSchema>;

export const ProblemSchema = z.object({
    // One occurrence: the same trouble coming back later is another.
    id: z.string(),
    // What found it: a check's name, or a feed's connection.
    where: z.string(),
    // `check`: gone once what is watched reads right; `feed`: once the feed stops listing it.
    from: z.enum([`check`, `feed`]),
    severity: SeveritySchema,
    title: z.string(),
    detail: z.string(),
    url: z.string().optional(),
    since: z.number(),
    // Put out of sight by the owner until it happens again.
    hidden: z.boolean(),
    agent: ProblemAgentSchema.optional(),
    // The step an agent left the last time this went wrong, while nobody has been on it this time.
    before: z.object({ conversationId: z.string(), step: z.string(), why: z.string().optional(), at: z.number() }).optional(),
});
export type Problem = z.infer<typeof ProblemSchema>;

export const WatchSchema = z.object({
    key: z.string(),
    kind: z.enum([`check`, `feed`]),
    name: z.string(),
    // The repository a check is declared in; a feed has none.
    repo: z.string().optional(),
    url: z.string(),
    // `failing`: wrong on its last read, and not yet for long enough to be a problem.
    state: z.enum([`ok`, `failing`, `problem`, `unread`]),
    readAt: z.number().optional(),
});
export type Watch = z.infer<typeof WatchSchema>;

export const SnapshotSchema = z.object({ problems: z.array(ProblemSchema), watches: z.array(WatchSchema) });
export type Snapshot = z.infer<typeof SnapshotSchema>;

// Look into it, as the run button presses it.
export const FixRequestSchema = z.object({
    pick: AgentRunPickSchema.optional(),
    mode: z.enum([`continue`, `start-over`]).optional(),
    sendAt: z.number().optional(),
    sendAtReopen: z.boolean().optional(),
    // The owner's yes to the step an agent left them, in the words they read: this agent takes it.
    step: z.string().optional(),
});
export type FixRequest = z.infer<typeof FixRequestSchema>;
export interface FixResponse {
    readonly conversationId: string;
}

export const routes = {
    snapshot: `/snapshot`,
    refresh: `/refresh`,
    problem: (id: string, verb: `fix` | `hide` | `show`): string => `/problems/${encodeURIComponent(id)}/${verb}`,
};
