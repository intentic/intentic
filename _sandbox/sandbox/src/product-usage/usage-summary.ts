import {
    DeclaredRouteSchema,
    type SandboxUsage,
    USAGE_CONNECTION_KINDS,
    USAGE_HARNESSES,
    USAGE_OTHER,
    USAGE_PROVIDERS,
    USAGE_RUN_OUTCOMES,
    USAGE_RUNTIMES,
    USAGE_TRIGGER_KINDS,
    type UsageApprovalKind,
    type UsageStarter,
    type UsageTurnOutcome,
} from "@intentic/api-contract/ingress";
import type { ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import type { Automation } from "@intentic/sandbox-contract/schemas/automations";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { UsageTurn } from "@intentic/sandbox-contract/schemas/providers/usage";
import { utcDayOf } from "@intentic/sandbox-contract/time/zone";
import type { FirstParty } from "./first-party.js";
import type { TallyDay } from "./usage-tally.js";

/* ONE DAY OF THE SANDBOX, AS THE PLATFORM HEARS IT (api-contract usage-schemas.ts). Pure: everything it reads is handed
   in (usage-report.ts reads it), so what can reach the summary is decided here and nowhere else. Every key it writes is
   a member of a closed set the contract lists, or a name `firstParty` vouches for; anything else becomes a number in an
   `other` count. Nothing from an automation, a conversation, a connection or a file is read but its kind and its day. */

export interface DayRecords {
    // The UTC day, YYYY-MM-DD.
    readonly day: string;
    readonly version: string;
    // What was counted as it happened that day (usage-tally.ts).
    readonly tally: TallyDay;
    // The turn ledger's rows for the day (usage-store.ts).
    readonly turns: readonly UsageTurn[];
    // Each skill's loads that day, by name (skill-uses.ts).
    readonly skillLoads: ReadonlyMap<string, number>;
    // The approvals queue, the automations manifest, the connections and the extensions as they stand now.
    readonly approvals: readonly ApprovalSummary[];
    readonly automations: readonly Automation[];
    readonly capabilities: readonly Pick<Capability, "kind">[];
    readonly extensions: readonly { readonly identity: string; readonly enabled: boolean }[];
    readonly firstParty: FirstParty;
    // Epoch ms the summary is made: what "switched on now" is judged against.
    readonly now: number;
}

type Counts = Record<string, number>;

const add = (counts: Counts, key: string, by = 1): void => {
    counts[key] = (counts[key] ?? 0) + by;
};

// A value of a closed set as itself, anything else as `other`.
const closed = (set: readonly string[], value: string | undefined): string => (value !== undefined && set.includes(value) ? value : USAGE_OTHER);

const starterOf = (actor: string | undefined): UsageStarter => {
    if (actor === undefined) {
        return "sandbox";
    }
    if (actor.startsWith("agent:")) {
        return "agent";
    }
    return actor.startsWith("token:") ? "program" : "person";
};

const turnsOf = (records: DayRecords): SandboxUsage["turns"] => {
    const turns: SandboxUsage["turns"] = { runtime: {}, harness: {}, provider: {}, outcome: {}, startedBy: {}, extension: {}, otherExtension: 0 };
    for (const turn of records.turns) {
        add(turns.runtime, closed(USAGE_RUNTIMES, turn.runtime));
        add(turns.harness, closed(USAGE_HARNESSES, turn.harness));
        add(turns.provider, closed(USAGE_PROVIDERS, turn.provider));
        add(turns.outcome, turn.outcome ?? ("unknown" satisfies UsageTurnOutcome));
        add(turns.startedBy, starterOf(turn.actor));
        if (turn.extension !== undefined) {
            if (records.firstParty.extensions.has(turn.extension)) {
                add(turns.extension, turn.extension);
            } else {
                turns.otherExtension += 1;
            }
        }
    }
    return turns;
};

const extensionsOf = (records: DayRecords): SandboxUsage["extensions"] => {
    const extensions: SandboxUsage["extensions"] = { calls: {}, otherCalls: 0, enabled: [], otherEnabled: 0 };
    for (const [identity, routes] of Object.entries(records.tally.extensionCalls)) {
        const named = records.firstParty.extensions.has(identity);
        for (const [route, calls] of Object.entries(routes)) {
            if (named && DeclaredRouteSchema.safeParse(route).success) {
                add((extensions.calls[identity] ??= {}), route, calls);
            } else {
                extensions.otherCalls += calls;
            }
        }
    }
    for (const extension of records.extensions.filter((each) => each.enabled)) {
        if (records.firstParty.extensions.has(extension.identity)) {
            extensions.enabled.push(extension.identity);
        } else {
            extensions.otherEnabled += 1;
        }
    }
    extensions.enabled.sort();
    return extensions;
};

const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/u;

const skillsOf = (records: DayRecords): SandboxUsage["skills"] => {
    const skills: SandboxUsage["skills"] = { loads: {}, otherLoads: 0 };
    for (const [name, loads] of records.skillLoads) {
        if (records.firstParty.skills.has(name) && SKILL_NAME.test(name)) {
            add(skills.loads, name, loads);
        } else {
            skills.otherLoads += loads;
        }
    }
    return skills;
};

const automationsOf = (records: DayRecords): SandboxUsage["automations"] => {
    const automations: SandboxUsage["automations"] = { runs: {}, enabled: {} };
    for (const kind of USAGE_TRIGGER_KINDS) {
        for (const outcome of USAGE_RUN_OUTCOMES) {
            const runs = records.tally.counts[`automations.runs.${kind}.${outcome}`] ?? 0;
            if (runs > 0) {
                add((automations.runs[kind] ??= {}), outcome, runs);
            }
        }
    }
    for (const automation of records.automations) {
        if (automation.enabled && (automation.expiresAt === undefined || automation.expiresAt > records.now)) {
            add(automations.enabled, closed(USAGE_TRIGGER_KINDS, automation.trigger.kind));
        }
    }
    return automations;
};

const byKind = (count: (kind: UsageApprovalKind) => number) => ({ post: count("post"), action: count("action") });

const approvalsOf = (records: DayRecords): SandboxUsage["approvals"] => {
    const onDay = (at: number | undefined): boolean => at !== undefined && utcDayOf(at) === records.day;
    const queued = (kind: UsageApprovalKind, test: (item: ApprovalSummary) => boolean): number =>
        records.approvals.filter((item) => item.kind === kind && test(item)).length;
    const tallied = (field: "filed" | "approved" | "rejected", kind: UsageApprovalKind): number => records.tally.counts[`approvals.${field}.${kind}`] ?? 0;
    return {
        // Still in the queue, or taken out of it since (counted on the day it was filed as it went).
        filed: byKind((kind) => queued(kind, (item) => onDay(item.createdAt)) + tallied("filed", kind)),
        approved: byKind((kind) => tallied("approved", kind)),
        rejected: byKind((kind) => tallied("rejected", kind)),
        done: byKind((kind) => queued(kind, (item) => item.status === "done" && onDay(item.finishedAt))),
        failed: byKind((kind) => queued(kind, (item) => item.status === "failed" && onDay(item.finishedAt ?? item.startedAt))),
        waiting: byKind((kind) => queued(kind, (item) => item.status === "proposed" || item.status === "blocked")),
    };
};

const connectionsOf = (records: DayRecords): SandboxUsage["connections"] => {
    const connections: Counts = {};
    for (const capability of records.capabilities) {
        add(connections, closed(USAGE_CONNECTION_KINDS, capability.kind));
    }
    return connections;
};

const sum = (counts: Readonly<Record<string, number>>): number => Object.values(counts).reduce((total, count) => total + count, 0);

// Whether anything was done that day; the state-when-sent fields alone say nothing about the day.
const anythingHappened = (summary: SandboxUsage): boolean =>
    sum(summary.turns.outcome) > 0 ||
    Object.keys(summary.extensions.calls).length > 0 ||
    summary.extensions.otherCalls > 0 ||
    sum(summary.skills.loads) + summary.skills.otherLoads > 0 ||
    Object.values(summary.automations.runs).some((runs) => sum(runs) > 0) ||
    (["filed", "approved", "rejected", "done", "failed"] as const).some((field) => summary.approvals[field].post + summary.approvals[field].action > 0) ||
    summary.hookSets.approved + summary.hookSets.dismissed > 0 ||
    summary.heldWakes.approved + summary.heldWakes.rejected + summary.heldWakes.countdown > 0;

/** The day as the platform hears it; undefined for a day on which nothing was done, which sends nothing. */
export const summarizeDay = (records: DayRecords): SandboxUsage | undefined => {
    const counted = (key: string): number => records.tally.counts[key] ?? 0;
    const summary: SandboxUsage = {
        day: records.day,
        version: records.version.slice(0, 80),
        turns: turnsOf(records),
        extensions: extensionsOf(records),
        skills: skillsOf(records),
        automations: automationsOf(records),
        approvals: approvalsOf(records),
        hookSets: { approved: counted("hookSets.approved"), dismissed: counted("hookSets.dismissed") },
        heldWakes: { approved: counted("heldWakes.approved"), rejected: counted("heldWakes.rejected"), countdown: counted("heldWakes.countdown") },
        connections: connectionsOf(records),
    };
    return anythingHappened(summary) ? summary : undefined;
};
