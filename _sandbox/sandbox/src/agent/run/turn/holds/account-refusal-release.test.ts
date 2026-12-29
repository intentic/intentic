import type { AccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../../composition.js";
import { memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import { holdOf, waitingOf } from "../../../../conversations/actor/conversation-queue.js";
import { claudeReading } from "../../../providers/claude/claude-usage.testing.js";
import type { SeatRefusal } from "../../../providers/claude/claude-seats.js";
import { memorySeats } from "../../../providers/claude/claude-seats.testing.js";
import { opt } from "../../../../opt.js";
import { releaseAccountHolds } from "./account-refusal-release.js";

// The shinobi-society audit (2026-11-17): a Claude account whose organisation turned Claude Code off refused the turn at
// the door, its words went back to the queue held for a press, and the conversation sat for hours beside a second
// account that could have served it. The resume pass now lets them go when the provider can serve them.

const CONVERSATION = "quiet-heron-abcd";
const SEAT_OFF = { home: { at: 0, reason: "Your organization has disabled Claude Code." } };
// SAFETY: the rule reads only an account's id and label; the rest of a stored row is the store's own business.
const TWO = [
    { id: "home", label: "home" },
    { id: "spare", label: "spare" },
] as OauthAccount[];
const HOME_READS = { home: claudeReading({ five_hour: { utilization: 30 } }) };

type Drained = Parameters<Services["turns"]["drain"]>;
// The words the refusal held, let go as the queue is drained.
const GONE: Drained[] = [[CONVERSATION, { ids: ["m-1"] }]];

const setup = (params: {
    readonly accounts?: readonly OauthAccount[];
    readonly usage?: Record<string, AccountUsage>;
    readonly code?: string;
    // The accounts marked switched off; `home` unless a test lifts it, as an answered turn or a press to measure does.
    readonly seats?: Record<string, SeatRefusal>;
    readonly turn?: { readonly account?: string; readonly accountPicked?: true };
    // Who sent the words, kept beside their turn as the queue keeps it (queued-message.ts queuedMessageOf).
    readonly speaker?: { readonly kind: "person"; readonly email: string };
}) => {
    const { conversations } = memoryFleet();
    const drained: Drained[] = [];
    const services = unstubbed<Services>("services", {
        conversations,
        agents: unstubbed<Services["agents"]>("agents", {
            entry: (id: string) =>
                id === CONVERSATION
                    ? unstubbed<NonNullable<ReturnType<Services["agents"]["entry"]>>>("entry", {
                          ending: { kind: "failed", code: params.code ?? "claude-not-entitled", failure: "refused" },
                          profile: unstubbed("profile", { provider: "claude", harness: "claude-code", account: "home" }),
                      })
                    : undefined,
        }),
        turns: unstubbed<Services["turns"]>("turns", {
            drain: async (...call) => {
                drained.push(call);
            },
        }),
        claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", { list: async () => [...(params.accounts ?? TWO)] }),
        claudeSeats: memorySeats({ ...(params.seats ?? SEAT_OFF) }),
        accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", { read: async () => params.usage ?? {} }),
        providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", { onFile: async () => ({}), offPlan: async () => [], flapping: async () => new Set<string>() }),
        providerAccounts: async () => [],
        cliProxy: unstubbed<Services["cliProxy"]>("cliProxy", {}),
        logger: unstubbed<Services["logger"]>("logger", { info: () => {} }),
    });
    conversations.send(CONVERSATION, {
        kind: "queue-returned",
        items: [
            {
                id: "m-1",
                voice: "person",
                queuedAt: 1,
                ...opt("speaker", params.speaker),
                turn: { conversationId: CONVERSATION, prompt: "carry on", agent: "claude", harness: "claude-code", ...params.turn },
            },
        ],
    });
    const held = (): boolean => holdOf(conversations.queued(CONVERSATION)) === "refused" && waitingOf(conversations.queued(CONVERSATION)).length > 0;
    return { services, drained, held };
};

const OWNER = { kind: "person", email: "owner@example.com" } as const;

test("the words go again by themselves once another account of the provider can take them", async () => {
    const { services, drained, held } = setup({ usage: { spare: claudeReading({ five_hour: { utilization: 30 } }) } });
    expect(held()).toBe(true);
    await releaseAccountHolds(services);
    expect(drained).toEqual(GONE);
});

test("an account with no fresh reading takes them when every account with one is refused", async () => {
    const { services, drained } = setup({});
    await releaseAccountHolds(services);
    expect(drained).toEqual(GONE);
});

test("they go again on the same account once its mark is lifted and it reads room", async () => {
    const { services, drained } = setup({ accounts: TWO.slice(0, 1), seats: {}, usage: HOME_READS });
    await releaseAccountHolds(services);
    expect(drained).toEqual(GONE);
});

// No mark is not proof: only an account read with room is one the words are sent to unasked.
test("they wait for a press on an account whose mark is gone but which nothing has read", async () => {
    const { services, drained, held } = setup({ accounts: TWO.slice(0, 1), seats: {} });
    await releaseAccountHolds(services);
    expect(drained).toEqual([]);
    expect(held()).toBe(true);
});

test("with nowhere to serve them, a pick of the refused account, or another refusal, they wait for a press", async () => {
    const nowhere = setup({ usage: { spare: claudeReading({ five_hour: { utilization: 100 } }) } });
    await releaseAccountHolds(nowhere.services);
    expect(nowhere.drained).toEqual([]);
    expect(nowhere.held()).toBe(true);

    // The sender stands beside the turn, as the queue keeps a person's words: read off the turn alone, the pick was
    // nobody's, and the words went again each pass, moved nowhere, into the same refusal (2026-12-17).
    const picked = setup({ turn: { account: "home", accountPicked: true }, speaker: OWNER });
    await releaseAccountHolds(picked.services);
    expect(picked.drained).toEqual([]);
    expect(picked.held()).toBe(true);

    const other = setup({ code: "account-not-allowed" });
    await releaseAccountHolds(other.services);
    expect(other.drained).toEqual([]);
});

test("words on an account the person picked go again once that account serves again, never moved to another", async () => {
    const { services, drained } = setup({ accounts: TWO.slice(0, 1), seats: {}, usage: HOME_READS, turn: { account: "home", accountPicked: true }, speaker: OWNER });
    await releaseAccountHolds(services);
    expect(drained).toEqual(GONE);
});
