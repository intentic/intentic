import { WORKSPACE_ROOT } from "@intentic/constants";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { allowanceGroups, PLAN_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import type { PromptFingerprint } from "@intentic/sandbox-contract/schemas/keep-warm";
import type { AccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { UsageTurn } from "@intentic/sandbox-contract/schemas/providers/usage";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { pino } from "pino";
import type { Services } from "../../../../composition.js";
import { beginTurn } from "../../../../conversations/actor/conversation-actors.testing.js";
import { ROSTER } from "../../../../conversations/actor/subagent-roster.js";
import { services } from "../../../../harness/route-services.testing.js";
import { KEEP_WARM_PROMPT } from "../../../../runtimes/claude/claude-warm.js";
import type { RoutedTurn } from "../../../../seams/turn-starter.js";
import { fakeTurns } from "../../../../seams/turn-starter.testing.js";
import { memoryWatchJournal } from "../../../../store/journals/watch-journal.js";
import { assertAgentExecution, type AgentExecutionLease } from "../../../../workload/agent-execution.js";
import { rootExecution } from "../../../../workload/agent-execution.testing.js";
import type { AgentRequest, TurnHooks } from "../../../providers/agent-request.js";
import { openSpawnedChild, settleSpawnedChild } from "../../../subagents/subagents.js";
import { armWatcher, cancelWatchersFor, startWatcherRuntime, type WatcherRuntime } from "../../../verification/watchers.js";
import type { HarnessRequest } from "../../harness/claude-code-runner.js";
import { armKeepWarm, autoKeepWarm, dropKeepWarm, stopKeepWarm, tendKeepWarm } from "../cache-keepwarm.js";
import { KEEPABLE, keepableOf, noteKeepable, releaseColdRequest } from "../keepable-request.js";

// Only the runtime is fake: the actor, registry, reducer and provider module a refresh reports into are the real ones.
// Every refresh re-reads a whole conversation on somebody's allowance, so what is pinned is when one is sent, what it
// sends, and when a hold stops.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// Twenty past eleven at night where the CLI runs, so every hold here is refreshed past midnight: a new date ends none of them.
const T0 = new Date(2026, 8, 23, 23, 20).getTime();
const ID = "c1";
// Past the first refresh falling due, fifty minutes into an hour's entry.
const DUE = T0 + 51 * MINUTE;
// An hour's entry, nine refreshes fifty minutes apart: past that a re-read costs more than a cold resume.
const FURTHEST = T0 + HOUR + 9 * 50 * MINUTE;
const PRINT: PromptFingerprint = { hash: "h1", parts: { version: "1.0.0", model: "claude-opus-5-5", system: "s1", tools: "t1" } };
const INPUT: RoutedTurn = { prompt: "the last turn's words", conversationId: ID, agent: "claude", harness: "native" };
const CARDS: TurnHooks["cards"] = unstubbed<TurnHooks["cards"]>("cards", {});
const usedTo = (utilization: number): AccountUsage => ({
    measuredAt: T0,
    groups: allowanceGroups([{ group: { id: PLAN_GROUP, gates: "all" }, periodSeconds: 18_000, utilization }]),
});

const leases: AgentExecutionLease[] = [];
beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(T0);
});
afterEach(() => {
    jest.useRealTimers();
    leases.splice(0).forEach((lease) => lease.release());
});

// The request the last turn sent, with everything a refresh must not send again (its words, notes, attachments,
// conversation, and a hook that rebases the tree) and every field that shapes its prompt or its cost.
const SHAPING = { ownCheckout: true, stablePrompt: true, guidanceOnDemand: true, declaredWindow: 200_000, sessionStore: "/store" } as const;
const lastRequest = (credential: AgentRequest["credential"] = { kind: "claude-oauth", token: "stale-token" }): AgentRequest => {
    const lease = rootExecution({ localCwd: WORKSPACE_ROOT });
    leases.push(lease);
    return {
        execution: lease.context,
        spec: {
            prompt: INPUT.prompt,
            notes: [{ title: "Open in the editor", text: "a.ts" }],
            attachments: [`${WORKSPACE_ROOT}/shot.png`],
            cwd: WORKSPACE_ROOT,
            conversationId: ID,
            model: "claude-opus-5-5",
            effort: "high",
            systemAppend: "the delegation note",
            ...SHAPING,
        },
        policy: { permissionMode: "bypassPermissions" },
        tools: { diagnostics: true },
        hooks: { cards: CARDS, resync: async () => undefined },
        credential,
        signal: new AbortController().signal,
    };
};

// What a refresh's stream says, with no reading of its own instant, so its clock is the one the hold was tended at.
const refreshed = ({ read = 198_000, written = 2_000, print = PRINT }: { read?: number; written?: number; print?: PromptFingerprint } = {}): AgentEvent[] => [
    { kind: "init", model: "claude-opus-5-5", prompt: print },
    { kind: "prompt_cache", readTokens: read, writtenTokens: written },
    { kind: "usage", inputTokens: 5, outputTokens: 3, cacheReadTokens: read, cacheCreationTokens: written, costUsd: 0.05, numTurns: 1 },
    { kind: "done" },
];

interface Told {
    readonly frames?: readonly AgentEvent[];
    readonly usage?: AccountUsage;
    readonly seatRefusal?: string;
    // The stream stops where its own signal says it was cut off, unless its request lands anyway: the real CLI sends and
    // finishes a request it was stopped just before (e2e/keep-warm-wire.e2e.test.ts).
    readonly landsAnyway?: boolean;
    readonly tokens?: number;
    readonly request?: AgentRequest;
}

// A conversation idle since T0 on a subscription turn whose cache lives an hour, with that turn's request left to keep.
const idle = async ({ frames = refreshed(), usage, seatRefusal, landsAnyway = false, tokens = 200_000, request = lastRequest() }: Told = {}) => {
    const sent: HarnessRequest[] = [];
    const rows: Omit<UsageTurn, "at" | "day">[] = [];
    const deps = services({
        async *agent(asked) {
            assertAgentExecution(asked.execution, asked.spec);
            sent.push(asked);
            for (const frame of frames) {
                if (asked.signal.aborted && !landsAnyway) {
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
            read: async () => (seatRefusal === undefined ? {} : { acct: { at: 0, reason: seatRefusal } }),
        }),
        providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", { onFile: async () => ({}) }),
        accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", { read: async () => (usage === undefined ? {} : { acct: usage }) }),
        usage: { record: async (row) => void rows.push(row) },
    });
    const { conversations } = deps;
    const profile = { agent: "claude", harness: "native", account: "acct" } as const;
    await beginTurn(conversations, { conversationId: ID, prompt: "go", isolated: false, profile }, T0 - MINUTE);
    conversations.send(ID, { kind: "frame", frame: { kind: "session", sessionId: "s-1", account: "acct" } }, T0);
    conversations.send(ID, { kind: "frame", frame: { kind: "context_usage", tokens, contextWindow: 1_000_000, cachedAt: T0, cacheTtlMs: HOUR } }, T0);
    await conversations.send(ID, { kind: "settle" }, T0).settled;
    const settled = { input: INPUT, request, account: "acct", sessionId: "s-1", fingerprint: PRINT, spawned: false };
    const keep = (sessionId = "s-1"): void => noteKeepable(deps, ID, keepableOf(deps, { ...settled, sessionId }), T0);
    keep();
    return {
        deps,
        conversations,
        sent,
        rows,
        settled,
        keep,
        hold: () => conversations.state(ID)?.keepWarm,
        // Whether the last turn's request, its whole tool set with it, is still held.
        requestHeld: () => conversations.holdings(KEEPABLE).get(ID) !== undefined,
        arm: (until: number, now = T0 + MINUTE) => armKeepWarm(deps, ID, until, now),
        tend: (now = DUE) => tendKeepWarm(deps, ID, now),
        after: (failure?: string) => autoKeepWarm(deps, { conversationId: ID, failure }, T0 + MINUTE),
    };
};
const armed = async (told: Told = {}) => {
    const chat = await idle(told);
    chat.arm(T0 + 4 * HOUR);
    return chat;
};

describe("a hold a person presses for", () => {
    test("is refused where no turn left a request to replay, its cache has already expired, or the time asked for has passed", async () => {
        const container = await idle({ request: lastRequest({ kind: "container" }) });
        expect(container.arm(T0 + 4 * HOUR)).toEqual({ refused: expect.stringContaining("Nothing to keep warm") });
        const cold = await idle();
        expect(cold.arm(T0 + 4 * HOUR, T0 + HOUR + MINUTE)).toEqual({ refused: expect.stringContaining("already cold") });
        expect((await idle()).arm(T0)).toEqual({ refused: expect.stringContaining("already passed") });
    });

    test("reaches no further than refreshing is worth, counting what it already spent, and the card says how far", async () => {
        const { deps, conversations, hold, arm } = await idle();
        const reach = () => deps.agents.get(ID)?.promptCache?.keepableUntil;
        expect(reach()).toBe(FURTHEST);
        expect(arm(T0 + 12 * HOUR)).toEqual({ ok: true });
        expect(hold()?.until).toBe(FURTHEST);
        const last = T0 + 150 * MINUTE;
        for (const at of [T0 + 50 * MINUTE, T0 + 100 * MINUTE, last]) {
            conversations.send(ID, { kind: "keep-warm-refreshed", at, ttlMs: HOUR, readTokens: 1 });
        }
        arm(T0 + 20 * HOUR, last + MINUTE);
        expect(hold()?.until).toBe(last + HOUR + 6 * 50 * MINUTE);
        expect(reach()).toBe(last + HOUR + 6 * 50 * MINUTE);
    });

    test("leaves a spawned child's turn, or a runtime that cannot keep a cache, with nothing to keep", async () => {
        const { deps, settled } = await idle();
        expect(keepableOf(deps, settled)).toMatchObject({ provider: "claude", account: "acct", sessionId: "s-1", fingerprint: PRINT });
        expect(keepableOf(deps, { ...settled, spawned: true })).toBeUndefined();
        expect(keepableOf(deps, { ...settled, input: { ...INPUT, agent: "codex" } })).toBeUndefined();
    });
});

describe("a hold's own clock", () => {
    const until = (at: number): void => void jest.advanceTimersByTime(at - Date.now());

    test("refreshes each time one falls due, ends with the time asked for, and lets the request go once the cache is cold", async () => {
        const { sent, hold, arm, requestHeld } = await idle();
        arm(T0 + 2 * HOUR);
        until(T0 + 50 * MINUTE - 1);
        expect(sent).toHaveLength(0);
        for (const refreshes of [1, 2]) {
            until(T0 + refreshes * 50 * MINUTE);
            await waitFor(() => expect(hold()?.refreshes).toBe(refreshes));
        }
        until(T0 + 2 * HOUR);
        await waitFor(() => expect(hold()?.ended).toEqual({ at: T0 + 2 * HOUR, reason: "elapsed" }));
        expect(requestHeld()).toBe(true);
        until(T0 + 160 * MINUTE);
        await waitFor(() => expect(requestHeld()).toBe(false));
        expect(sent).toHaveLength(2);
    });

    // The request carries the turn's whole tool set, so what no refresh can use any more is not kept.
    test("with no hold, lets the request go as the cache goes cold, which the card and a press then say", async () => {
        const { deps, arm, requestHeld } = await idle();
        until(T0 + HOUR);
        await waitFor(() => expect(requestHeld()).toBe(false));
        expect(deps.agents.get(ID)?.promptCache?.keepableUntil).toBe(FURTHEST);
        expect(arm(T0 + 4 * HOUR, T0 + HOUR)).toEqual({ refused: expect.stringContaining("already cold") });
    });

    test("keeps the request past a cache that expired under a hold, until that hold has said why it ended", async () => {
        const { deps, hold, tend, requestHeld } = await armed();
        const late = T0 + HOUR + MINUTE;
        releaseColdRequest(deps, ID, late);
        expect(requestHeld()).toBe(true);
        await tend(late);
        expect(hold()?.ended?.reason).toBe("cold");
        releaseColdRequest(deps, ID, late);
        expect(requestHeld()).toBe(false);
    });

    test("stops with a stop press, and with the daemon", async () => {
        const stopped = await armed();
        dropKeepWarm(stopped.deps, ID);
        expect(stopped.hold()).toBeUndefined();
        const down = await armed();
        stopKeepWarm(down.deps);
        // One left standing, armed last, so its refresh going out says theirs had their chance.
        const standing = await armed();
        until(T0 + 50 * MINUTE);
        await waitFor(() => expect(standing.hold()?.refreshes).toBe(1));
        expect([stopped.sent, down.sent, down.requestHeld()]).toEqual([[], [], true]);
    });
});

describe("a refresh", () => {
    // Each field that shapes the system prompt or reads the session's spend is the turn's own: one left out ends every
    // hold at its first refresh (`stablePrompt`, to 2026-12-22) or bills the session again (`sessionStore`).
    test("is built from the last turn's prefix alone, on the account's current token, and restarts the clock", async () => {
        const { conversations, sent, rows, hold, tend } = await armed();
        await tend();
        const [request] = sent;
        expect(request?.policy).toEqual({ permissionMode: "bypassPermissions", keepWarm: true });
        expect(request?.tools).toEqual({ diagnostics: true });
        expect(request?.spec).toEqual({
            prompt: KEEP_WARM_PROMPT,
            cwd: WORKSPACE_ROOT,
            model: "claude-opus-5-5",
            effort: "high",
            systemAppend: "the delegation note",
            sessionId: "s-1",
            steering: expect.anything(),
            ...SHAPING,
        });
        // Only the card seam the permission gate needs: nothing the turn did (a rebase, its notes) runs again.
        expect(request?.hooks).toEqual({ cards: CARDS });
        // Through the gateway, which sends the account's current token in place of this one (current-credential.ts).
        expect(request?.credential).toEqual({ kind: "claude-oauth", token: "fresh-acct", relay: expect.stringContaining("/privacy/gateway/") });
        expect(() => assertAgentExecution(request!.execution, request!.spec)).toThrow("Agent execution context is not registered or has been released.");
        expect(hold()).toEqual({ since: T0 + MINUTE, until: T0 + 4 * HOUR, refreshes: 1, readTokens: 198_000 });
        expect(conversations.state(ID)?.turn.promptCache).toEqual({ at: DUE, ttlMs: HOUR });
        expect(rows).toEqual([expect.objectContaining({ purpose: "keep-warm", conversationId: ID, account: "acct", cacheReadTokens: 198_000, outcome: "ok" })]);
    });

    const moved = (part: string): PromptFingerprint => ({ hash: "h2", parts: { ...PRINT.parts, [part]: "moved" } });
    // The CLI resumes a session on the system prompt it was saved with, so the cache's own numbers say whether a part that
    // moved cost anything; a stream cut before its request landed has no numbers to say it with.
    test.each<[string, Told, { refreshes: number; ended?: object }, number]>([
        ["goes on where a keyed part moved but the request read the cache all the same", { frames: refreshed({ print: moved("system") }), landsAnyway: true }, { refreshes: 1 }, 1],
        ["goes on where only the tool list moved", { frames: refreshed({ print: moved("tools") }) }, { refreshes: 1 }, 1],
        ["ends where a keyed part moved and the context was written again", { frames: refreshed({ print: moved("version"), read: 0, written: 200_000 }), landsAnyway: true }, { refreshes: 0, ended: { reason: "changed", detail: "version" } }, 1],
        ["stops before its request lands where a keyed part moved", { frames: refreshed({ print: moved("version") }) }, { refreshes: 0, ended: { reason: "changed", detail: "version" } }, 1],
        ["ends where the context was written again", { frames: refreshed({ read: 0, written: 200_000 }) }, { refreshes: 0, ended: { reason: "cold", detail: "a refresh wrote 200000 tokens again" } }, 1],
        ["ends where nothing reached the provider", { frames: [{ kind: "done" }] }, { refreshes: 0, ended: { reason: "failed" } }, 1],
        ["ends where the provider refuses it for the account's limit", { frames: [{ kind: "error", code: "rate_limit", message: "limit hit" }, { kind: "done" }] }, { refreshes: 0, ended: { reason: "allowance", detail: "limit hit" } }, 1],
        ["is not sent once the account is past its reserve", { usage: usedTo(90) }, { refreshes: 0, ended: { reason: "allowance", detail: "90%" } }, 0],
        ["is not sent once the account is spent", { usage: usedTo(100) }, { refreshes: 0, ended: { reason: "allowance", detail: "100%" } }, 0],
        ["is not sent on an account that can serve no turn", { seatRefusal: "Claude Code is disabled." }, { refreshes: 0, ended: { reason: "failed", detail: "Claude Code is disabled." } }, 0],
    ])("%s", async (_, told, stands, requests) => {
        const { sent, hold, tend } = await armed(told);
        await tend();
        expect(hold()).toMatchObject(stands);
        expect(hold()?.ended === undefined).toBe(stands.ended === undefined);
        expect(sent).toHaveLength(requests);
    });

    test("is not sent for a conversation that moved to another session, nor for one about to run a turn", async () => {
        const elsewhere = await armed();
        elsewhere.keep("s-2");
        await elsewhere.tend();
        expect(elsewhere.hold()?.ended).toMatchObject({ reason: "changed", detail: "the conversation moved to another session" });

        const busy = await armed();
        const turn = { conversationId: ID, prompt: "next", messageId: "m-1" };
        busy.conversations.send(ID, { kind: "queue-joined", item: { id: "m-1", voice: "person", queuedAt: DUE, turn } });
        await busy.tend();
        expect(busy.hold()).toMatchObject({ refreshes: 0 });
        expect(busy.hold()?.ended).toBeUndefined();
        expect([...elsewhere.sent, ...busy.sent]).toEqual([]);
    });
});

const NOTHING_COMING = { at: DUE, reason: "elapsed", detail: "nothing is about to wake it any more" } as const;

describe("a hold for subagents at work", () => {
    const spawn = (deps: Services, id = "kid"): void => openSpawnedChild({ conversationId: ID, conversations: deps.conversations, subagentsDir: undefined }, { id });
    const kidEnds = (deps: Services, id = "kid"): void => settleSpawnedChild(deps.conversations, id, { status: "completed", report: "done" });
    const working = async (told: Told = {}, failure?: string) => {
        const chat = await idle(told);
        spawn(chat.deps);
        chat.after(failure);
        return chat;
    };

    test("arms as the turn settles, and refreshes while one is still at work", async () => {
        const { sent, hold, tend } = await working();
        // No end of its own: as far as refreshing is worth.
        expect(hold()).toEqual({ since: T0 + MINUTE, until: FURTHEST, refreshes: 0 });
        await tend();
        expect(sent).toHaveLength(1);
        expect(hold()?.refreshes).toBe(1);
    });

    // Such a turn was kept warm four hours until 2026-12-28, unless its work had landed: one with nothing to land was too.
    test("is not armed where nothing is coming, though a person asked for the turn and allowance is left", async () => {
        const { deps, hold } = await idle({ usage: usedTo(20) });
        const settled = { conversationId: ID, speaker: { kind: "person", email: "me@example.com" }, failure: undefined } as const;
        await autoKeepWarm(deps, settled, T0 + MINUTE);
        expect(hold()).toBeUndefined();
    });

    test("is not armed after a failed turn, nor for a conversation too small to be worth it", async () => {
        expect((await working({}, "boom")).hold()).toBeUndefined();
        expect((await working({ tokens: 50_000 })).hold()).toBeUndefined();
    });

    test("is not armed for a subagent that is paused or waiting on a person, or one already done", async () => {
        const { deps, hold, after } = await idle();
        ["paused", "blocked", "done"].forEach((id) => spawn(deps, id));
        deps.conversations.holdings(ROSTER).get("paused")!.status = "paused";
        deps.conversations.holdings(ROSTER).get("blocked")!.status = "blocked";
        kidEnds(deps, "done");
        after();
        expect(hold()).toBeUndefined();
    });

    test("once none is at work, costs nothing before a refresh is due, and ends instead of spending it", async () => {
        const { deps, sent, rows, hold, tend } = await working();
        kidEnds(deps);
        await tend(T0 + 30 * MINUTE);
        expect(hold()?.ended).toBeUndefined();
        await tend();
        expect(hold()?.ended).toEqual(NOTHING_COMING);
        expect([...sent, ...rows]).toEqual([]);
    });

    test("runs to the end a person moved it to by hand, whatever the subagents do", async () => {
        const { deps, hold, arm, tend } = await working();
        arm(T0 + 2 * HOUR, T0 + 2 * MINUTE);
        kidEnds(deps);
        await tend();
        expect(hold()).toMatchObject({ until: T0 + 2 * HOUR, refreshes: 1 });
    });
});

describe("a hold for a watch", () => {
    let stopWatching = (): void => undefined;
    afterEach(() => stopWatching());

    // A settled turn that armed a watch giving up `timeoutMs` after T0.
    const watching = async (timeoutMs: number) => {
        const chat = await idle();
        stopWatching = startWatcherRuntime(
            unstubbed<WatcherRuntime>("watcher runtime", {
                logger: pino({ level: "silent" }),
                runCheck: async () => ({ exitCode: 1, output: "still waiting" }),
                turns: fakeTurns().turns,
                journal: memoryWatchJournal(),
                conversations: chat.conversations,
                disarmed: () => undefined,
            }),
        );
        await armWatcher({ conversationId: ID, command: "ci-status", note: "CI", intervalSeconds: 1_800, timeoutSeconds: timeoutMs / 1_000, cwd: WORKSPACE_ROOT, env: {}, profile: {} });
        chat.after();
        return chat;
    };

    test("holds to its deadline, and ends instead of spending the refresh once it is stopped", async () => {
        const { sent, hold, tend } = await watching(2 * HOUR);
        expect(hold()).toEqual({ since: T0 + MINUTE, until: T0 + 2 * HOUR + 5 * MINUTE, refreshes: 0 });
        await tend();
        expect(hold()?.refreshes).toBe(1);
        await cancelWatchersFor(ID);
        await tend(DUE + 51 * MINUTE);
        expect(hold()?.ended).toEqual({ ...NOTHING_COMING, at: DUE + 51 * MINUTE });
        expect(sent).toHaveLength(1);
    });

    test.each([
        // Seventeen hours of refreshes cost more than the cold resume does.
        ["a hold cannot reach", 17 * HOUR],
        ["ends before the cache does", 30 * MINUTE],
    ])("is not started for one that %s", async (_, timeoutMs) => {
        expect((await watching(timeoutMs)).hold()).toBeUndefined();
    });
});
