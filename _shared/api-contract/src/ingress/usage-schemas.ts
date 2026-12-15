import { AGENT_RUNTIMES } from "@intentic/sandbox-contract/models/agent-runtimes";
import { NATIVE_PROVIDERS } from "@intentic/sandbox-contract/models/provider-specs";
import { AgentHarnessSchema } from "@intentic/sandbox-contract/schemas/agent";
import type { ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import type { AutomationRun, Trigger } from "@intentic/sandbox-contract/schemas/automations";
import { CapabilityKindSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import type { UsageTurn } from "@intentic/sandbox-contract/schemas/providers/usage";
import { CivilDaySchema } from "@intentic/sandbox-contract/time/zone";
import { z } from "zod";

/* A SANDBOX'S DAY, IN COUNTS (`POST /sandbox/usage`, 2026-12-15). Once a day a sandbox whose owner left `productAnalytics`
   on tells its platform how much of each part of the product was used the UTC day before: turns by the loop that ran them,
   calls to each first-party extension's declared routes, loads of the skills Intentic ships, automation runs by trigger,
   the approvals queue's items by kind and outcome. The platform forwards it to its product analytics as one event, with
   nobody's address or name in it (api usage/).

   EVERY KEY IS A NAME INTENTIC DEFINES. A count is keyed by a member of one of the closed sets below (a runtime, a
   trigger kind, an approval's kind), by a first-party extension's id and the routes its own manifest declares, or by a
   skill the image or a first-party extension ships. Anything a workspace or its owner named (their own extension, skill,
   automation, connection) is only ever a number in an `other` count. The daemon holds that rule (product-usage/); the
   schema here bounds the shape. Its keys are slugs rather than the sets themselves, so a sandbox newer than its platform,
   which knows a runtime the platform does not, is still heard. */

// A day's count of one thing.
const CountSchema = z.number().int().nonnegative().max(100_000_000);

// A member of one of the closed sets, or `other`: a lowercase slug.
const UsageKeySchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/u);
const MAX_KEYS = 64;
const countsBy = (key: z.ZodString) =>
    z.record(key, CountSchema).refine((counts) => Object.keys(counts).length <= MAX_KEYS, { message: `at most ${MAX_KEYS} keys` });
const UsageCountsSchema = countsBy(UsageKeySchema);

// Intentic publishes every first-party extension as `intentic.<name>`; the daemon names one only when it is baked into
// the image or installed, unmodified, from Intentic's own repositories.
export const FirstPartyExtensionIdSchema = z.string().regex(/^intentic\.[a-z0-9][a-z0-9-]{0,63}$/u);
// A route a first-party extension's manifest declares (`permissions.sandbox`), as it declares it: `POST /approvals/*`.
export const DeclaredRouteSchema = z.string().regex(/^(GET|POST|PUT|PATCH|DELETE) \/[A-Za-z0-9._~*{}:/-]{0,200}$/u);
// A skill's folder name, the shape every skill name has.
const SkillKeySchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/u);
const MAX_EXTENSIONS = 100;
const MAX_SKILLS = 200;

/* The closed sets, as values: what the daemon keys its counts by, and checks its summary against. A set copied from a
   contract type is checked against it both ways: `satisfies` refuses a member the type lacks, and `everyOf` fails to
   compile when the type grows one the set misses. */
type MissingFrom<Union, Set extends readonly unknown[]> = Exclude<Union, Set[number]>;
const everyOf = <Union>() => <const Set extends readonly Union[]>(set: Set & ([MissingFrom<Union, Set>] extends [never] ? unknown : never)): Set => set;

// Each closed set and the `other` its outsiders are counted under.
export const USAGE_OTHER = "other";
export const USAGE_RUNTIMES = [...AGENT_RUNTIMES, USAGE_OTHER] as const;
export type UsageRuntime = (typeof USAGE_RUNTIMES)[number];
export const USAGE_HARNESSES = [...AgentHarnessSchema.options, USAGE_OTHER] as const;
export type UsageHarness = (typeof USAGE_HARNESSES)[number];
// The model providers Intentic itself lists; an ACP agent or an endpoint the owner added and named is `other`.
export const USAGE_PROVIDERS: readonly string[] = [...NATIVE_PROVIDERS, USAGE_OTHER];
// How a turn ended, and `unknown` for a ledger row from before outcomes were recorded.
const TURN_OUTCOMES = everyOf<NonNullable<UsageTurn["outcome"]>>()(["ok", "error", "cancelled"]);
export const USAGE_TURN_OUTCOMES = [...TURN_OUTCOMES, "unknown"] as const;
export type UsageTurnOutcome = (typeof USAGE_TURN_OUTCOMES)[number];
// Who started a turn: a person signed in, a program's control token, a parent conversation, or nobody (a wake the
// sandbox made itself: an automation, a resume).
export const USAGE_STARTERS = ["person", "program", "agent", "sandbox"] as const;
export type UsageStarter = (typeof USAGE_STARTERS)[number];
export const USAGE_TRIGGER_KINDS = everyOf<Trigger["kind"]>()(["schedule", "once", "event", "listener", "workspace"]);
export type UsageTriggerKind = (typeof USAGE_TRIGGER_KINDS)[number];
export const USAGE_RUN_OUTCOMES = everyOf<AutomationRun["outcome"]>()(["completed", "skipped", "error", "interrupted", "carried"]);
export type UsageRunOutcome = (typeof USAGE_RUN_OUTCOMES)[number];
export const USAGE_APPROVAL_KINDS = everyOf<ApprovalSummary["kind"]>()(["post", "action"]);
export type UsageApprovalKind = (typeof USAGE_APPROVAL_KINDS)[number];
export const USAGE_CONNECTION_KINDS = CapabilityKindSchema.options;

// The approvals queue's items of one kind.
const ByApprovalKindSchema = z.strictObject({ post: CountSchema, action: CountSchema });

export const SandboxUsageSchema = z.strictObject({
    // The UTC day the counts cover.
    day: CivilDaySchema,
    // The daemon's version (semver), as its announce names it.
    version: z.string().max(80),
    // Agent turns that ended that day.
    turns: z.strictObject({
        runtime: UsageCountsSchema,
        harness: UsageCountsSchema,
        provider: UsageCountsSchema,
        outcome: UsageCountsSchema,
        startedBy: UsageCountsSchema,
        // The turns spent for a first-party extension (one that opened the conversation or declares the job), by its id;
        // those spent for any other extension, summed.
        extension: countsBy(FirstPartyExtensionIdSchema),
        otherExtension: CountSchema,
    }),
    extensions: z.strictObject({
        // Calls each first-party extension's interface made to the sandbox routes its manifest declares.
        calls: z
            .record(FirstPartyExtensionIdSchema, countsBy(DeclaredRouteSchema))
            .refine((calls) => Object.keys(calls).length <= MAX_EXTENSIONS, { message: `at most ${MAX_EXTENSIONS} extensions` }),
        // The same calls to every other extension's routes, summed.
        otherCalls: CountSchema,
        // State when sent: the first-party extensions switched on, and how many others are.
        enabled: z.array(FirstPartyExtensionIdSchema).max(MAX_EXTENSIONS),
        otherEnabled: CountSchema,
    }),
    skills: z.strictObject({
        // Turns that loaded each skill the image or a first-party extension ships, by its name.
        loads: z
            .record(SkillKeySchema, CountSchema)
            .refine((loads) => Object.keys(loads).length <= MAX_SKILLS, { message: `at most ${MAX_SKILLS} skills` }),
        // Loads of every other skill (the owner's own, a connection's, a role's, an outside extension's), summed.
        otherLoads: CountSchema,
    }),
    automations: z.strictObject({
        // Runs recorded that day, by the automation's trigger kind, then by how the run ended.
        runs: z.record(UsageKeySchema, UsageCountsSchema).refine((runs) => Object.keys(runs).length <= MAX_KEYS),
        // State when sent: the automations switched on, by trigger kind.
        enabled: UsageCountsSchema,
    }),
    // The approvals queue, by item kind: items filed that day, the owner's approvals and rejections, the approved items
    // carried out or failed, and (state when sent) the items waiting for an answer.
    approvals: z.strictObject({
        filed: ByApprovalKindSchema,
        approved: ByApprovalKindSchema,
        rejected: ByApprovalKindSchema,
        done: ByApprovalKindSchema,
        failed: ByApprovalKindSchema,
        waiting: ByApprovalKindSchema,
    }),
    // Hook sets a turn found that the owner let run or dismissed.
    hookSets: z.strictObject({ approved: CountSchema, dismissed: CountSchema }),
    // Held automation wakes: let out by the owner, turned down, or released when their countdown ran out.
    heldWakes: z.strictObject({ approved: CountSchema, rejected: CountSchema, countdown: CountSchema }),
    // State when sent: the connections configured, by kind.
    connections: UsageCountsSchema,
});
export type SandboxUsage = z.infer<typeof SandboxUsageSchema>;
