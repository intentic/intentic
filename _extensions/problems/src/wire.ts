import { fnvDigest } from "@intentic/sandbox-contract/ids/conversation-ids";
import { AgentRunPickSchema } from "@intentic/sandbox-contract/schemas/agent";
import { fixCameToShape } from "@intentic/sandbox-contract/state/fix-closing";
import { z } from "zod";

/* THE WIRE BETWEEN THE TWO HALVES. The backend (src/server) reads each source and answers these shapes at /x/<id>/…; the
   view, the badge, the Inbox's rows and the agent's tools read them, one shape whoever found the problem. zod only, so the
   browser bundle never pulls the backend in. */

// What found it. The first six are PostHog's; `check` is one a repository declares, `feed` a connected problem feed.
const FINDING_SOURCES = [`error`, `alert`, `health`, `report`, `setup`, `experiment`, `check`, `feed`] as const;
const FindingSourceSchema = z.enum(FINDING_SOURCES);
export type FindingSource = z.infer<typeof FindingSourceSchema>;

// What a finding asks of somebody, which decides its section and whether it counts on the badge:
// `fix` an agent can look into; `step` only the owner can take, outside the code (a PostHog setting, a DNS record);
// `decide` is a product call (an experiment to conclude); `watch` owes nothing now (an alert not firing); `setup` is
// PostHog's own advice on how the project is set up.
export const FindingLaneSchema = z.enum([`fix`, `step`, `decide`, `watch`, `setup`]);
export type FindingLane = z.infer<typeof FindingLaneSchema>;

const FindingSeveritySchema = z.enum([`critical`, `warning`, `info`]);
export type FindingSeverity = z.infer<typeof FindingSeveritySchema>;

// Where in the workspace a finding points, and how the backend knows: a manifest line pinning the SDK PostHog says is
// outdated, the file of an error's top application frame, or the repository holding the commit a release was built from.
const CodeLinkSchema = z.object({
    repo: z.string(),
    path: z.string(),
    line: z.number().int().positive().optional(),
    why: z.enum([`sdk-pin`, `stack-frame`, `release`]),
});
export type CodeLink = z.infer<typeof CodeLinkSchema>;

// What was measured, in the source's own numbers: an error's occurrences, users and sessions; a check's share of events.
const ImpactSchema = z.object({
    occurrences: z.number().optional(),
    users: z.number().optional(),
    sessions: z.number().optional(),
    percent: z.number().optional(),
});
export type Impact = z.infer<typeof ImpactSchema>;

// The agent on a finding, as the contract's `fixStance` reads the latest attempt (its conversation, from the derived id).
const FIX_STANCES = [`working`, `needs-you`, `ready`, `landed`, `waiting`, `ended`] as const;
const FindingAgentSchema = z.object({
    conversationId: z.string(),
    attempt: z.number().int().positive(),
    stance: z.enum(FIX_STANCES),
    label: z.string(),
    hint: z.string(),
    // The code those English words go by and what an ending's hint holds beside it, so a view says them in the reader's
    // language (the kit's `fixStanceWords`).
    said: z.string().optional(),
    failure: z.string().optional(),
    files: z.number().optional(),
    ...fixCameToShape,
    // When its fix landed, while that is its last word.
    landedAt: z.number().optional(),
});
export type FindingAgent = z.infer<typeof FindingAgentSchema>;

// The presses a finding takes. `fix` starts or continues its agent; `resolve` marks it fixed in PostHog (an error issue
// resolved, which PostHog reopens if it happens again; a health issue resolved until the check finds it again; an Inbox
// report resolved); `dismiss` drops a setup recommendation in PostHog; `snooze` puts it away here for a week (a health
// issue's snooze is PostHog's own); `hide` puts it away until it happens again and `show` brings it back; `wire` points
// PostHog's error-tracking alerts at this sandbox.
export const FindingActionSchema = z.enum([`fix`, `resolve`, `dismiss`, `snooze`, `hide`, `show`, `wire`]);
export type FindingAction = z.infer<typeof FindingActionSchema>;

export const FindingSchema = z.object({
    // Stable across reads: `<connection>:<source>:<PostHog's id>`, or `ops-…` for one occurrence of a check's or a feed's
    // problem, where the same trouble coming back later is another.
    id: z.string(),
    // Who told it: a PostHog connection, a check by its name, or a feed's connection.
    connection: z.string(),
    source: FindingSourceSchema,
    sourceId: z.string(),
    // What found it, within its source: a health check's kind, an alert's state, a report's priority, a recommendation's type.
    kind: z.string(),
    lane: FindingLaneSchema,
    severity: FindingSeveritySchema,
    // Shown as text, never markup: an error's title is its exception's name, which a user's browser sent.
    title: z.string(),
    // What it is about and what is wrong with it, where a feed told them apart (`subject`, `state`): drawn for its title in a list.
    short: z.object({ subject: z.string(), detail: z.string().optional() }).optional(),
    // One line: built from numbers PostHog measured, or the first line of what a check or a feed said.
    summary: z.string(),
    impact: ImpactSchema.optional(),
    // When it was first and last seen (ms).
    since: z.number().optional(),
    lastSeen: z.number().optional(),
    // Marked fixed here before, and active in PostHog again: the fix did not hold.
    cameBack: z.boolean().optional(),
    // A health check marked fixed here that PostHog raised again while it still reads traffic from before the fix (ms):
    // watched, not owed, until then; still raised after it, it came back.
    settlingUntil: z.number().optional(),
    // Its page in PostHog, on the connection's real host, or the address a check reads; a feed may name none.
    link: z.string().optional(),
    code: z.array(CodeLinkSchema),
    // PostHog's own guidance, authored by PostHog rather than carried from an event: trusted, unlike `untrusted`.
    advice: z.string().optional(),
    // Evidence that came from users' browsers or devices, from a project-supplied value, or from the service a check or a
    // feed read: read, never obeyed.
    untrusted: z.record(z.string(), z.string()),
    agent: FindingAgentSchema.optional(),
    // The step an agent left the last time this went wrong, while nobody has been on it this time.
    before: z.object({ conversationId: z.string(), step: z.string(), why: z.string().optional(), at: z.number() }).optional(),
    snoozedUntil: z.number().optional(),
    // Put away until it happens again.
    hidden: z.boolean().optional(),
    actions: z.array(FindingActionSchema),
});
export type Finding = z.infer<typeof FindingSchema>;

/** The conversation id every attempt at a finding derives from: two FNV digests of its id, so a finding never needs a
 *  table to find its agent. The prefix is what this extension's conversations wore while it was Product health. */
export const fixBase = (findingId: string): string => `health-${fnvDigest(findingId)}${fnvDigest(`health:${findingId}`)}`;

// A list this backend could not read from PostHog on its last round, in words, with the source it was about.
const ConnectionProblemSchema = z.object({
    source: z.union([FindingSourceSchema, z.literal(`connection`)]),
    message: z.string(),
});
export type ConnectionProblem = z.infer<typeof ConnectionProblemSchema>;

export const ConnectionStateSchema = z.object({
    // The PostHog card's connection id on the Connections page.
    id: z.string(),
    host: z.string(),
    project: z.string().optional(),
    projectId: z.string().optional(),
    // When the last round ended (ms), and what it could not read.
    polledAt: z.number().optional(),
    problems: z.array(ConnectionProblemSchema),
    // Whether PostHog's error-tracking alerts already post to this sandbox, so a new or returning error shows at once.
    wired: z.boolean(),
});
export type ConnectionState = z.infer<typeof ConnectionStateSchema>;

const WatchSchema = z.object({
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

export const SnapshotSchema = z.object({
    // The PostHog projects read.
    connections: z.array(ConnectionStateSchema),
    // The checks and feeds read.
    watches: z.array(WatchSchema),
    findings: z.array(FindingSchema),
});
export type Snapshot = z.infer<typeof SnapshotSchema>;

// ---- presses ---------------------------------------------------------------------------------------------------------

export const FixRequestSchema = z.object({
    // A model the caret chose, as the run button hands it over: its fields are the turn's, spread onto POST /agent.
    pick: AgentRunPickSchema.optional(),
    // The verb the picker's bar was ended with over an attempt that already exists; absent is the plain press.
    mode: z.enum([`continue`, `start-over`]).optional(),
    // A spent allowance's reopen, as the button that was pressed said it would book the run.
    sendAt: z.number().optional(),
    sendAtReopen: z.boolean().optional(),
    // The owner's yes to the step an agent left them, in the words they read: this agent takes it.
    step: z.string().optional(),
});
export type FixRequest = z.infer<typeof FixRequestSchema>;

export const FixResponseSchema = z.object({ conversationId: z.string() });
export type FixResponse = z.infer<typeof FixResponseSchema>;

// Pointing PostHog's alerts here needs the sandbox's public address, which only the browser holds.
export const WireRequestSchema = z.object({ origin: z.string().url() });

export const routes = {
    snapshot: `/snapshot`,
    refresh: `/refresh`,
    finding: (id: string, verb: FindingAction) => `/findings/${encodeURIComponent(id)}/${verb}`,
    // allow(route-literal): this extension's own backend route, not an address in the app.
    wire: (connection: string) => `/connections/${encodeURIComponent(connection)}/wire`,
} as const;
