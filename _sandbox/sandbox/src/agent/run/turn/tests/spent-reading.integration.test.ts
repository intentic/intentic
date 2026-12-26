import { rm } from "node:fs/promises";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { PLAN_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import type { AccountUsage, ProviderRefusal, UsageWindow } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../../composition.js";
import { memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import { collect } from "../../../../harness/route-client.testing.js";
import { realCheckout } from "../../../../harness/route-fakes.testing.js";
import { codexConnectedProxy, recordingTurnStores, services, withTranslator } from "../../../../harness/route-services.testing.js";
import type { ConversationTurn } from "../../../../seams/turn-starter.js";
import { FRESH_MS } from "../../../../usage/headroom.js";
import { claudeLimitRefusal, claudeReading } from "../../../providers/claude/claude-usage.testing.js";
import { streamAgent } from "../../stream-agent.js";
import { HELD_AT_THE_DOOR } from "../holds/spent-door.js";
import { HELD_ON_READING } from "../holds/spent-reading.js";

/* 2026-12-26: Send now on a chat whose Codex accounts all read 100% took 62 seconds to say so, 54 of them spent cutting
   and rebasing worktrees. Through the real stream (stream-agent.ts): which usage is read, whether a workspace is set up,
   whether the runtime starts, and what is held. No turn held here reaches the gateway its model is behind (`opened`), and
   Claude's seat check throws on any use, so nothing was asked of a model to hold it. */

const ADA = { actor: "ada@example.com", speaker: { kind: "person" as const, email: "ada@example.com" } };
const SECONDS = Math.floor(Date.now() / 1000);
const TONIGHT = SECONDS + 4 * 3_600;
const NEXT_MONTH = SECONDS + 25 * 86_400;
const AN_HOUR_AGO = Date.now() - 3_600_000;

const pool = (utilization: number, resetsAt: number): UsageWindow => ({ id: "plan:7d", periodSeconds: 604_800, utilization, resetsAt, gates: "all" });
const reading = (window: UsageWindow, over: Partial<AccountUsage> = {}): AccountUsage => ({
    measuredAt: Date.now(),
    groups: [{ id: PLAN_GROUP, gates: "all", windows: [window] }],
    ...over,
});

const roots: string[] = [];
// Each time a turn went for the gateway its provider's models are behind.
const opened: string[] = [];
afterEach(async () => {
    opened.length = 0;
    for (const root of roots.splice(0)) {
        await rm(root, { recursive: true, force: true });
    }
});

// One isolated conversation over a real checkout, its composes, its runtime's starts and its usage reads counted. `reads`
// is what a usage read does to the readings on file.
const conversation = async (id: string, extra: Parameters<typeof services>[0], reads: () => void = () => undefined) => {
    const { root, worktrees } = await realCheckout(id);
    roots.push(root);
    const counted = { composed: 0, ran: 0 };
    const refreshed: Parameters<Services["headroom"]["refresh"]>[0][] = [];
    async function* runtime(): AsyncGenerator<AgentEvent> {
        counted.ran += 1;
        yield { kind: "delta", text: "On it." };
        yield { kind: "done" };
    }
    const recorded = recordingTurnStores();
    const s: Services = services({
        ...recorded.overrides,
        ...memoryFleet(),
        git: { sync: async () => ({ status: "current" }) },
        config: withTranslator,
        agentWorktrees: {
            ...worktrees,
            ensure: async (...args) => {
                counted.composed += 1;
                return worktrees.ensure(...args);
            },
        },
        agent: runtime,
        codexAgent: runtime,
        ...extra,
        headroom: {
            ...recorded.overrides.headroom,
            refresh: async (options) => {
                // Every turn re-reads its provider as it settles; the read somebody is waiting for is the one counted.
                if (options?.watched === true) {
                    refreshed.push(options);
                    reads();
                }
            },
        } as Services["headroom"],
    });
    const send = (over: Partial<ConversationTurn> = {}, signal?: AbortSignal): Promise<AgentEvent[]> =>
        collect(
            streamAgent(s, { prompt: "Are u there?", conversationId: id, isolated: true, agent: "codex", model: "gpt-5.1", ...ADA, ...over }, signal),
        );
    return { send, counted, refreshed, writes: recorded.writes, held: () => s.conversations.state(id)?.resume.held };
};

// Codex accounts read as `usages` says when asked, so a usage read can move them.
const codex = (usages: () => readonly AccountUsage[], onFile: readonly ProviderRefusal[] = []): Parameters<typeof services>[0] => ({
    cliProxy: {
        ...codexConnectedProxy,
        accounts: async () => ({
            codex: usages().map((usage, index) => ({ name: `codex-${String(index)}.json`, label: `codex-${String(index)}`, usage })),
            grok: [],
            kimi: [],
            gemini: [],
        }),
    },
    translatorGateway: unstubbed<Services["translatorGateway"]>("translatorGateway", {
        attributedAt: () => undefined,
        throttledAt: () => undefined,
        benchedAt: () => undefined,
        baseUrlFor: async (provider) => {
            opened.push(provider);
            return "http://127.0.0.1:9";
        },
    }),
    ...(onFile.length === 0
        ? {}
        : {
              providerRefusals: {
                  ...recordingTurnStores().overrides.providerRefusals,
                  onFile: async () => ({ codex: onFile }),
              } as Services["providerRefusals"],
          }),
});

const errorOf = (frames: readonly AgentEvent[]) => frames.find((frame) => frame.kind === "error");
const statusOf = (frames: readonly AgentEvent[]) => frames.filter((frame) => frame.kind === "agent_status" && frame.key === "allowance");
const NOTHING_SET_UP = { composed: 0, ran: 0 };
const nothingAsked = (chat: { readonly counted: typeof NOTHING_SET_UP }): void => {
    expect(chat.counted).toStrictEqual(NOTHING_SET_UP);
    expect(opened).toStrictEqual([]);
};
const SENT = { composed: 1, ran: 1 };

describe("a person's turn on a provider whose accounts all read spent", () => {
    test("is held at once on readings taken within the last minute, for the soonest any account is back", async () => {
        const chat = await conversation(
            "read-fresh",
            codex(() => [reading(pool(100, NEXT_MONTH)), reading(pool(100, TONIGHT))]),
        );

        const frames = await chat.send();

        expect(chat.refreshed).toStrictEqual([]);
        expect(statusOf(frames)).toStrictEqual([]);
        nothingAsked(chat);
        expect(errorOf(frames)).toMatchObject({
            code: "rate_limit",
            message: expect.stringContaining(HELD_ON_READING),
            resetsAt: TONIGHT,
            held: { ran: false },
        });
        expect(chat.held()).toMatchObject({ reason: "limit", ran: false, turnedAway: true, reopensAt: TONIGHT, input: { prompt: "Are u there?" } });
        // Nothing refused it, so nothing is filed against the provider, and it leaves no snapshot.
        expect(chat.writes.providerRefusals).toStrictEqual([]);
        expect(chat.writes.snapshots).toStrictEqual([]);
    });

    test("is held on old readings once they are read again and still show it spent", async () => {
        let measuredAt = AN_HOUR_AGO;
        const chat = await conversation(
            "read-again",
            codex(() => [reading(pool(100, TONIGHT), { measuredAt })]),
            () => {
                measuredAt = Date.now();
            },
        );

        const frames = await chat.send();

        expect(chat.refreshed).toStrictEqual([{ scope: { providers: ["codex"] }, maxAgeMs: FRESH_MS, watched: true, withinMs: expect.any(Number) }]);
        // It says it is checking, then stops saying it.
        expect(statusOf(frames)).toStrictEqual([
            { kind: "agent_status", key: "allowance", text: expect.stringContaining("allowance is back") },
            { kind: "agent_status", key: "allowance", text: null },
        ]);
        nothingAsked(chat);
        expect(errorOf(frames)).toMatchObject({ code: "rate_limit", resetsAt: TONIGHT });
    });

    test("goes where reading them again shows room", async () => {
        let usage = reading(pool(100, NEXT_MONTH), { measuredAt: AN_HOUR_AGO });
        const chat = await conversation(
            "read-room",
            codex(() => [usage]),
            () => {
                usage = reading(pool(3, NEXT_MONTH));
            },
        );

        const frames = await chat.send();

        expect(chat.refreshed).toHaveLength(1);
        expect(chat.counted).toStrictEqual(SENT);
        expect(errorOf(frames)).toBeUndefined();
        expect(chat.held()).toBeUndefined();
    });

    // Old records alone never stop a person, and one account nobody could read may be the one that is back.
    test("goes where an account could not be read again", async () => {
        let first = AN_HOUR_AGO;
        const chat = await conversation(
            "read-failed",
            codex(() => [reading(pool(100, TONIGHT), { measuredAt: first }), reading(pool(100, TONIGHT), { measuredAt: AN_HOUR_AGO })]),
            () => {
                first = Date.now();
            },
        );

        await chat.send();

        expect(chat.refreshed).toHaveLength(1);
        expect(chat.counted).toStrictEqual(SENT);
    });

    // What a fresh reading cannot settle goes to the provider, and reading it again would settle nothing either.
    test.each<[string, AccountUsage, readonly ProviderRefusal[]]>([
        ["paid credits stand behind the plan", reading(pool(100, TONIGHT), { paidCredits: true }), []],
        [
            "it was refused for an allowance its reading does not show",
            reading(pool(20, NEXT_MONTH)),
            [
                {
                    kind: "limit",
                    account: "codex-0.json",
                    at: Date.now() - 60_000,
                    resetsAt: TONIGHT,
                    message: "Your workspace is out of credits",
                    unmetered: true,
                } as ProviderRefusal,
            ],
        ],
    ])("goes where %s", async (why, usage, onFile) => {
        const chat = await conversation(
            `read-silent-${String(why.length)}`,
            codex(() => [usage], onFile),
        );

        await chat.send();

        expect(chat.refreshed).toStrictEqual([]);
        expect(chat.counted).toStrictEqual(SENT);
    });

    test("stopped while the usage is read, runs nothing and sets nothing up", async () => {
        const stop = new AbortController();
        const chat = await conversation(
            "read-stopped",
            codex(() => [reading(pool(100, TONIGHT), { measuredAt: AN_HOUR_AGO })]),
            () => stop.abort(),
        );

        await expect(chat.send({}, stop.signal)).rejects.toThrow();
        nothingAsked(chat);
        expect(chat.held()).toBeUndefined();
    });

    // Its own words typed after it take the hold's place with the held ones ahead of them, as for any turn no model read.
    test("holds words typed after it together with it", async () => {
        const chat = await conversation(
            "read-typed",
            codex(() => [reading(pool(100, TONIGHT))]),
        );

        await chat.send();
        await chat.send({ prompt: "Hello?" });

        expect(chat.held()).toMatchObject({ reason: "limit", ran: false, input: { prompt: "Are u there?\n\nHello?" } });
        nothingAsked(chat);
    });
});

test("a provider with room on any account has nothing read first", async () => {
    const chat = await conversation(
        "read-none",
        codex(() => [reading(pool(100, NEXT_MONTH), { measuredAt: AN_HOUR_AGO }), reading(pool(40, TONIGHT), { measuredAt: AN_HOUR_AGO })]),
    );

    await chat.send();

    expect(chat.refreshed).toStrictEqual([]);
    expect(chat.counted).toStrictEqual(SENT);
});

test("a turn the sandbox started by itself is held on the records however old, nothing read and nothing set up", async () => {
    const chat = await conversation(
        "read-restart",
        codex(() => [reading(pool(100, TONIGHT), { measuredAt: AN_HOUR_AGO })]),
    );

    const frames = await chat.send({ resume: "restart" });

    expect(chat.refreshed).toStrictEqual([]);
    nothingAsked(chat);
    expect(errorOf(frames)).toMatchObject({ code: "rate_limit", message: expect.stringContaining(HELD_AT_THE_DOOR), resetsAt: TONIGHT });
});

// Claude rounds its percentages, so its records call an account spent only on a refusal, which a later reading answers.
describe("a person's turn on a Claude account refused for its allowance", () => {
    const claude = (utilization: number, measuredAt: number): Parameters<typeof services>[0] => ({
        accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", {
            read: async () => ({ default: { ...claudeReading({ five_hour: { utilization, resetsAt: TONIGHT } }), measuredAt } }),
        }),
        providerRefusals: {
            ...recordingTurnStores().overrides.providerRefusals,
            onFile: async () => ({ claude: [claudeLimitRefusal({ account: "default", resetsAt: TONIGHT, at: Date.now() - 600_000 })] }),
        } as Services["providerRefusals"],
        claudeSeatCheck: unstubbed<Services["claudeSeatCheck"]>("claudeSeatCheck", {}),
    });
    const onClaude = { agent: "claude", model: "opus", account: "default" } as const;

    test("is held where its account still reads full", async () => {
        const chat = await conversation("claude-full", claude(100, Date.now()));

        const frames = await chat.send(onClaude);

        nothingAsked(chat);
        expect(errorOf(frames)).toMatchObject({ code: "rate_limit", resetsAt: TONIGHT, held: { ran: false } });
    });

    test("goes where its account reads room since", async () => {
        const chat = await conversation("claude-room", claude(12, Date.now()));

        await chat.send(onClaude);

        expect(chat.counted).toStrictEqual(SENT);
    });

    test("picked by hand, has that account alone read", async () => {
        const chat = await conversation("claude-picked", claude(100, AN_HOUR_AGO));

        await chat.send({ ...onClaude, accountPicked: true });

        expect(chat.refreshed[0]).toMatchObject({ scope: { providers: ["claude"], account: "default" } });
    });
});
