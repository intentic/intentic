// findings: what the sandbox will put an agent on by itself, and when
import { z } from "zod";
import { ConversationIdSchema } from "./agent.js";
import { ClockTimeSchema } from "./when-away.js";

/* A FINDING is a problem an extension came upon that nobody has to look at now: an issue, a vulnerable package, an error in
   production. An agent on each the moment it appears runs all day and in ones, so they wait for the night and start
   together. What cannot wait (a failed pipeline, malware, an outage) is said to be urgent by whoever found it and starts
   at once, whatever this says. */

export const FindingsStartSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("nightly"), at: ClockTimeSchema.describe("When they start, on the sandbox's clock.") }),
    z.object({ kind: z.literal("at-once") }),
]);
export type FindingsStart = z.infer<typeof FindingsStartSchema>;

export const FINDINGS_START_DEFAULT: FindingsStart = { kind: "nightly", at: "02:00" };

export const WaitingFindingSchema = z.object({
    id: ConversationIdSchema.describe("The conversation its agent will run in."),
    title: z.string(),
    url: z.string().optional(),
    since: z.number().describe("When it appeared or last moved, in milliseconds."),
    source: z.string().describe("The extension that found it."),
    left: z.boolean().describe("Left out: no agent starts on it by itself. It stays where it was found."),
});
export type WaitingFinding = z.infer<typeof WaitingFindingSchema>;

export const FindingsSchema = z.object({
    start: FindingsStartSchema,
    nextAt: z.number().optional().describe("When the next batch starts, in milliseconds."),
    waiting: z.array(WaitingFindingSchema).describe("What it starts on, the newest first."),
});
export type Findings = z.infer<typeof FindingsSchema>;

export const FindingLeaveSchema = z.object({ id: ConversationIdSchema, left: z.boolean() });
