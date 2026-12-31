import { fnvDigest } from "@intentic/sandbox-contract/ids/conversation-ids";
import { InputParametersSchema } from "@intentic/sandbox-contract/protocol/doors/input-parameters";
import { AgentRunPickSchema } from "@intentic/sandbox-contract/schemas/agent";
import { z } from "zod";

/* THE WIRE BETWEEN THE TWO HALVES. The backend (src/server) reads the forges through the daemon and answers these shapes
   at /x/<id>/…; the view, the badge and the agent's tools read them. zod only, so the browser bundle never pulls the
   backend in. */

const HostSchema = z.enum([`github`, `gitlab`]);

// GitHub's three lists of security alerts, by the name each has in its address (`/security/<kind>`): `dependabot` is the
// known vulnerabilities in what the lockfiles name.
export const AlertKindSchema = z.enum([`malware`, `dependabot`, `code-scanning`]);
export type AlertKind = z.infer<typeof AlertKindSchema>;

// An alert kind is a batch of those alerts under one agent, or the ones waiting for the next batch (server/alerts.ts).
export const ItemKindSchema = z.enum([`issue`, `pull`, ...AlertKindSchema.options]);

// What an item asks of somebody, read off the forge (server/lanes.ts), before the agent on it is joined in:
// `fix`, an open issue an agent can work on; `checks`, a pull request whose checks fail and that only this board shows;
// `pipelines`, one whose failing run the Pipelines board shows with its own Fix (one fix control per breakage);
// `review`, a pull request whose review is asked of the connected account; `merge`, one green, mergeable and not a draft;
// `author`, one waiting on its author (a draft, changes asked for, conflicts); `others`, waiting on somebody else (an
// issue assigned to another person, checks still running, a review asked of other people); `closed`, closed from here
// a moment ago, kept a day so Reopen is one press away.
export const ItemLaneSchema = z.enum([`fix`, `checks`, `pipelines`, `review`, `merge`, `author`, `others`, `closed`]);
export type ItemLane = z.infer<typeof ItemLaneSchema>;

const ChecksSchema = z.enum([`success`, `failure`, `pending`, `none`]);

export const PullFactsSchema = z.object({
    draft: z.boolean(),
    head: z.string(),
    base: z.string(),
    headSha: z.string(),
    mergeable: z.enum([`mergeable`, `conflicting`, `unknown`]),
    mergeState: z.string().optional(),
    review: z.enum([`approved`, `changes-requested`, `required`, `none`]),
    reviewers: z.array(z.string()),
    checks: ChecksSchema,
    // The connected account is among the reviewers asked.
    reviewRequested: z.boolean(),
});
export type PullFacts = z.infer<typeof PullFactsSchema>;

// The agent on an item, as the contract's `fixStance` reads the latest attempt (its conversation, from the derived id).
const STANCES = [`working`, `needs-you`, `ready`, `landed`, `waiting`, `ended`] as const;
const StanceSchema = z.enum(STANCES);
export const ItemAgentSchema = z.object({
    conversationId: z.string(),
    attempt: z.number().int().positive(),
    stance: StanceSchema,
    label: z.string(),
    hint: z.string(),
    // The code those English words go by and what an ending's hint holds beside it, so a view says them in the reader's
    // language (the kit's `fixStanceWords`).
    said: z.string().optional(),
    failure: z.string().optional(),
    files: z.number().optional(),
});
export type ItemAgent = z.infer<typeof ItemAgentSchema>;

// The failing run the Pipelines board shows for a pull request's head, and its fix agent there, if any.
const PipelinesRunSchema = z.object({
    runId: z.number(),
    url: z.string(),
    agent: ItemAgentSchema.optional(),
});

// A commit in the repository that says it fixes an issue (`Fixes #N`), and whether its remote has it yet.
export const FixedBySchema = z.object({
    sha: z.string(),
    subject: z.string(),
    pushed: z.boolean(),
    // The commit's page on the forge, once it is pushed.
    url: z.string().optional(),
});
export type FixedBy = z.infer<typeof FixedBySchema>;

// The presses an item takes. `fix` starts or continues its agent (Fix with agent on an issue, Review with agent on a pull
// request); the rest are a maintainer's writes on the forge, each confirmed first.
export const ItemActionSchema = z.enum([`fix`, `merge`, `comment`, `close`, `reopen`]);
export type ItemAction = z.infer<typeof ItemActionSchema>;

// One open alert, as the daemon reads it (POST /forge/alerts).
export const AlertSchema = z.object({
    kind: AlertKindSchema,
    // Its number on its own list, which is not an issue's number.
    number: z.number().int().positive(),
    // The scanner's rule, or for a dependency the package.
    rule: z.string(),
    // What is wrong in a few plain words, where the scanner says it; a dependency goes by its package.
    title: z.string().optional(),
    severity: z.enum([`critical`, `high`, `medium`, `low`]),
    // Shown as text, never markup: a scanner quotes what it found.
    message: z.string(),
    path: z.string().optional(),
    line: z.number().optional(),
    // For a vulnerable package: the first version without it, and whether only development uses it.
    fixedIn: z.string().optional(),
    dev: z.boolean().optional(),
    url: z.string(),
});
export type Alert = z.infer<typeof AlertSchema>;

/** What an alert is called: its scanner's words for it, else its rule, which for a dependency is the package. */
export const alertName = (alert: Pick<Alert, `rule` | `title`>): string => alert.title ?? alert.rule;

export const ItemSchema = z.object({
    // `<repo>:<kind>:<number>`, stable across rounds: GitLab numbers issues and merge requests apart. A batch of alerts
    // is numbered by the newest alert it was cut with.
    id: z.string(),
    repo: z.string(),
    host: HostSchema,
    project: z.string(),
    kind: ItemKindSchema,
    number: z.number().int().positive(),
    // Shown as text, never markup: whoever opened it wrote it.
    title: z.string(),
    url: z.string(),
    author: z.string().optional(),
    // An app opened it, not a person; absent on GitLab, which does not say, and from a sandbox before 2026-12-31.
    bot: z.literal(true).optional(),
    association: z.string().optional(),
    // What it came in as (its author's account, the fork its branch is on, the repository), which the sandbox compares
    // with its blocks; absent on one kept from before 2026-12-24.
    parameters: InputParametersSchema.optional(),
    // The block that keeps agents off it (Automations ▸ Blocked), read with each look at the board.
    blocked: z.string().optional(),
    // Written by the connected account itself: its words are the owner's, everything else is somebody else's.
    own: z.boolean(),
    labels: z.array(z.string()),
    assignees: z.array(z.string()),
    createdAt: z.number(),
    updatedAt: z.number(),
    comments: z.number(),
    pull: PullFactsSchema.optional(),
    // The alerts of a batch still open, worst first; only on a batch.
    alerts: z.array(AlertSchema).optional(),
    // When the next batch is cut (ms), on the alerts that wait for it: they have no agent, and take none until then.
    batchAt: z.number().optional(),
    lane: ItemLaneSchema,
    pipelines: PipelinesRunSchema.optional(),
    fixedBy: FixedBySchema.optional(),
    agent: ItemAgentSchema.optional(),
    // When it was closed from here (ms), for an item kept so Reopen stays one press away.
    closedAt: z.number().optional(),
    actions: z.array(ItemActionSchema),
});
export type Item = z.infer<typeof ItemSchema>;

export const RepoStateSchema = z.object({
    repo: z.string(),
    host: HostSchema,
    project: z.string(),
    url: z.string(),
    // The connected account's login on that forge.
    login: z.string().optional(),
    // When the last round read it (ms), what it could not read, and whether more were open than one read lists.
    polledAt: z.number().optional(),
    problem: z.string().optional(),
    // Why its security alerts could not be read, while its issues and pull requests could.
    alertsProblem: z.string().optional(),
    // GitHub's lists switched off for it, which the connected account may switch on; none once the owner left them off.
    off: z.array(AlertKindSchema).optional(),
    truncated: z.boolean(),
});
export type RepoState = z.infer<typeof RepoStateSchema>;

/** The conversation id every attempt at an item derives from: two FNV digests of its id (repository, kind and number),
 *  so an item never needs a table to find its agent, and attempt 2 onward is `<base>_<n>` (the contract's fixAttemptId). */
export const fixBase = (itemId: string): string => `forge-${fnvDigest(itemId)}${fnvDigest(`forge:${itemId}`)}`;

/** How the forge itself writes an item's number: GitLab spells a merge request's with `!`, everything else is `#`. */
export const refOf = (item: Pick<Item, `host` | `kind` | `number`>): string => `${item.kind === `pull` && item.host === `gitlab` ? `!` : `#`}${item.number}`;

export const SnapshotSchema = z.object({
    repos: z.array(RepoStateSchema),
    items: z.array(ItemSchema),
});
export type Snapshot = z.infer<typeof SnapshotSchema>;

// What opens under a row: the item whole, read from the forge when it is opened and kept until it moves.
const CommentSchema = z.object({
    author: z.string().optional(),
    association: z.string().optional(),
    // The connected account wrote it.
    own: z.boolean(),
    body: z.string(),
    createdAt: z.number(),
    url: z.string().optional(),
});

const DiffStatSchema = z.object({
    files: z.number(),
    additions: z.number(),
    deletions: z.number(),
    changed: z.array(z.object({ path: z.string(), additions: z.number(), deletions: z.number(), status: z.string().optional(), was: z.string().optional() })),
    // The commits the changes run between, which each file's two sides are read at; absent when the forge would not say.
    from: z.string().optional(),
    to: z.string().optional(),
});
export type DiffStat = z.infer<typeof DiffStatSchema>;

export const DetailSchema = z.object({
    body: z.string(),
    comments: z.array(CommentSchema),
    diff: DiffStatSchema.optional(),
});
export type Detail = z.infer<typeof DetailSchema>;

// ---- presses ---------------------------------------------------------------------------------------------------------

export const FixRequestSchema = z.object({
    // A model the caret chose, as the run button hands it over: its fields are the turn's, spread onto POST /agent.
    pick: AgentRunPickSchema,
    // The verb the picker's bar was ended with over an attempt that already exists; absent is the plain press.
    mode: z.enum([`continue`, `start-over`]).optional(),
    // A spent allowance's reopen, as the button that was pressed said it would book the run.
    sendAt: z.number().optional(),
    sendAtReopen: z.boolean().optional(),
});
export type FixRequest = z.infer<typeof FixRequestSchema>;

export const FixResponseSchema = z.object({ conversationId: z.string() });
export type FixResponse = z.infer<typeof FixResponseSchema>;

// The words a write carries: a comment's, or the one posted before a close; a merge is held to the head the person saw.
export const WriteRequestSchema = z.object({
    body: z.string().max(65_536).optional(),
    sha: z.string().optional(),
});
export type WriteRequest = z.infer<typeof WriteRequestSchema>;

// Which repositories a press on GitHub's dependency alerts is about: the ones the person saw listed.
export const ScannersRequestSchema = z.object({ repos: z.array(z.string()).min(1) });
export type ScannersRequest = z.infer<typeof ScannersRequestSchema>;
// `on` has GitHub watch their dependencies; `leave` stops asking about them, for good.
export const ScannersVerbSchema = z.enum([`on`, `leave`]);
export type ScannersVerb = z.infer<typeof ScannersVerbSchema>;

export const routes = {
    snapshot: `/snapshot`,
    refresh: `/refresh`,
    scanners: (verb: ScannersVerb) => `/scanners/${verb}`,
    detail: (id: string) => `/items/${encodeURIComponent(id)}/detail`,
    // One file a pull request changes, before and after, by its path in the detail's `changed`.
    file: (id: string, path: string) => `/items/${encodeURIComponent(id)}/file?${new URLSearchParams({ path }).toString()}`,
    item: (id: string, verb: ItemAction) => `/items/${encodeURIComponent(id)}/${verb}`,
} as const;
