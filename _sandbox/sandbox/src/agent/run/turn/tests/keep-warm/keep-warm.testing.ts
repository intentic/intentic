import { WORKSPACE_ROOT } from "@intentic/constants";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { allowanceGroups, PLAN_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import type { PromptFingerprint } from "@intentic/sandbox-contract/schemas/keep-warm";
import type { UsageTurn } from "@intentic/sandbox-contract/schemas/providers/usage";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../../../composition.js";
import { beginTurn } from "../../../../../conversations/actor/conversation-actors.testing.js";
import { nextPromptDayAt } from "../../../../../conversations/actor/conversation-state.js";
import { services } from "../../../../../harness/route-services.testing.js";
import type { RoutedTurn } from "../../../../../seams/turn-starter.js";
import { assertAgentExecution, type AgentExecutionLease } from "../../../../../workload/agent-execution.js";
import { rootExecution } from "../../../../../workload/agent-execution.testing.js";
import type { AgentRequest, TurnHooks } from "../../../../providers/agent-request.js";
import type { HarnessRequest } from "../../../harness/claude-code-runner.js";
import { keepableOf, noteKeepable } from "../../keepable-request.js";

// Only the runtime is fake: the actor, registry, reducer and provider module a refresh reports into are the real ones.

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
// Ten in the morning where the CLI runs: far enough from midnight that only the midnight case meets it.
export const T0 = nextPromptDayAt(Date.UTC(2026, 8, 23, 12)) + 10 * 60 * 60_000;
export const ID = "c1";

export const PRINT: PromptFingerprint = { hash: "h1", parts: { version: "1.0.0", model: "claude-opus-5-5", system: "s1", day: "2026-09-24", tools: "t1" } };

export const INPUT: RoutedTurn = { prompt: "the last turn's words", conversationId: ID, agent: "claude", harness: "native" };

export const CARDS: TurnHooks["cards"] = unstubbed<TurnHooks["cards"]>("cards", {});

// The request the last turn sent, with everything a refresh must not send again: its notes, attachments, conversation,
// and a hook that rebases the tree.
const requestLeases: AgentExecutionLease[] = [];
/** Lets go of every request's execution a test made; each suite's `afterEach`. */
export const releaseRequests = (): void => { for (const lease of requestLeases.splice(0)) { lease.release(); } };
const requestExecution = () => {
    const lease = rootExecution({ localCwd: WORKSPACE_ROOT });
    requestLeases.push(lease);
    return lease.context;
};
export const lastRequest = (credential: AgentRequest["credential"] = { kind: "claude-oauth", token: "stale-token" }): AgentRequest => ({
    execution: requestExecution(),
    spec: {
        prompt: "the last turn's words",
        notes: [{ title: "Open in the editor", text: "a.ts" }],
        attachments: [`${WORKSPACE_ROOT}/shot.png`],
        cwd: WORKSPACE_ROOT,
        conversationId: ID,
        model: "claude-opus-5-5",
        effort: "high",
        systemAppend: "the delegation note",
    },
    policy: { permissionMode: "bypassPermissions" },
    tools: { diagnostics: true },
    hooks: { cards: CARDS, resync: async () => undefined },
    credential,
    signal: new AbortController().signal,
});

// Files what the last turn left to keep, as the settle does.
export const keep = (deps: Services, over: { readonly sessionId?: string; readonly request?: AgentRequest } = {}): void =>
    noteKeepable(
        deps,
        ID,
        keepableOf(deps, {
            input: INPUT,
            request: over.request ?? lastRequest(),
            account: "acct",
            sessionId: over.sessionId ?? "s-1",
            fingerprint: PRINT,
            spawned: false,
        }),
        T0,
    );

export interface Harness {
    readonly deps: Services;
    readonly sent: HarnessRequest[];
    readonly rows: Omit<UsageTurn, "at" | "day">[];
}

// The frames a refresh hears, stopping where its own signal says it was cut off, unless its request `landsAnyway`: the
// real CLI sends and finishes a request it was stopped just before (e2e/keep-warm-wire.e2e.test.ts).
export const harness = (
    frames: readonly AgentEvent[],
    opts: { usage?: AccountUsage; seatRefusal?: string; landsAnyway?: boolean } = {},
): Harness => {
    const sent: HarnessRequest[] = [];
    const rows: Omit<UsageTurn, "at" | "day">[] = [];
    const deps = services({
        async *agent(request) {
            assertAgentExecution(request.execution, request.spec);
            sent.push(request);
            for (const frame of frames) {
                if (request.signal.aborted && opts.landsAnyway !== true) {
                    return;
                }
                yield frame;
            }
        },
        claudeStore: {
            read: async (id: string) => ({ id, label: id, connectedAt: 0, accessToken: `fresh-${id}` }),
            list: async () => [{ id: "acct", label: "acct", connectedAt: 0 }],
        },
        claudeSeats: unstubbed<Services["claudeSeats"]>("claudeSeats", {
            read: async () => (opts.seatRefusal === undefined ? {} : { acct: { at: 0, reason: opts.seatRefusal } }),
        }),
        providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", { onFile: async () => ({}) }),
        accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", {
            read: async () => (opts.usage === undefined ? {} : { acct: opts.usage }),
        }),
        usage: {
            record: async (row) => {
                rows.push(row);
            },
        },
    });
    return { deps, sent, rows };
};

// An account with most of its allowance free: spare to spend on a hold nobody asked for (KEEP_WARM_AUTO_ROOM_PERCENT).
export const ROOMY: AccountUsage = {
    measuredAt: T0,
    groups: allowanceGroups([{ group: { id: PLAN_GROUP, gates: "all" }, periodSeconds: 18_000, utilization: 20 }]),
};

// Opens, binds and settles one turn whose last request touched the cache at `cachedAt`.
export const settled = async (deps: Services, cachedAt: number = T0): Promise<void> => {
    await beginTurn(
        deps.conversations,
        { conversationId: ID, prompt: "go", isolated: false, profile: { agent: "claude", harness: "native", account: "acct" } },
        cachedAt - MINUTE,
    );
    deps.conversations.send(ID, { kind: "frame", frame: { kind: "session", sessionId: "s-1", account: "acct" } }, cachedAt);
    deps.conversations.send(
        ID,
        { kind: "frame", frame: { kind: "context_usage", tokens: 200_000, contextWindow: 1_000_000, cachedAt, cacheTtlMs: HOUR } },
        cachedAt,
    );
    await deps.conversations.send(ID, { kind: "settle" }, cachedAt).settled;
};

export const refreshed = (at: number, read = 198_000, written = 2_000): AgentEvent[] => [
    { kind: "init", model: "claude-opus-5-5", prompt: PRINT },
    { kind: "prompt_cache", readTokens: read, writtenTokens: written },
    { kind: "usage", inputTokens: 5, outputTokens: 3, cacheReadTokens: read, cacheCreationTokens: written, costUsd: 0.05, numTurns: 1 },
    { kind: "context_usage", tokens: read + written, contextWindow: 1_000_000, cachedAt: at },
    { kind: "done" },
];

export const hold = (deps: Services) => deps.conversations.state(ID)?.keepWarm;

export const PERSON = { kind: "person", email: "me@example.com" } as const;

// The same services over a registry that reads this conversation's work as landed.
export const landedIn = (deps: Services): Services => ({ ...deps, agents: { ...deps.agents, standingOf: () => "landed" } });
