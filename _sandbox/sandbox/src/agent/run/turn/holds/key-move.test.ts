import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { AccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../../composition.js";
import { holdOf, waitingOf } from "../../../../conversations/actor/conversation-queue.js";
import type { HeldRecord } from "../../../../conversations/actor/conversation-state.js";
import { memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import type { StandingPick } from "../../../../conversations/registry/pick/standing-pick.js";
import { claudeReading } from "../../../providers/claude/claude-usage.testing.js";
import { memorySeats } from "../../../providers/claude/claude-seat-check.testing.js";
import { keyMoveFor, movedOffKey, releaseKeyHolds } from "./key-move.js";

// 2026-12-19: a chat's Anthropic key ran out of credit at 15:31, and the sandbox sent two subagent reports to the same key
// (15:48, 16:06), each refused, while Opus 5.5 was ready on the owner's Claude sign-ins. A turn on a conversation its key
// refused now goes on that sign-in, with the same model, where an account has room for it.

const CONVERSATION = "clover-9dnb";
const KEY = "endpoint/anthropic";
const OPUS = "claude-opus-5-5";
// SAFETY: the rule reads only an account's id and label; the rest of a stored row is the store's own business.
const TWO = [
    { id: "home", label: "home" },
    { id: "spare", label: "spare" },
] as OauthAccount[];
const ROOM = { home: claudeReading({ five_hour: { utilization: 40 } }), spare: claudeReading({ five_hour: { utilization: 60 } }) };
const SPENT = { home: claudeReading({ five_hour: { utilization: 100 } }), spare: claudeReading({ five_hour: { utilization: 100 } }) };

const endpoint = (baseUrl: string): Capability => unstubbed<Capability>("capability", { id: "anthropic", kind: "endpoint", config: unstubbed("config", { baseUrl }) });

const setup = (params: {
    readonly code?: string;
    readonly usage?: Record<string, AccountUsage>;
    readonly models?: readonly string[];
    readonly baseUrl?: string;
    readonly profile?: string;
    readonly pick?: StandingPick;
}) => {
    const { conversations } = memoryFleet();
    const drained: string[] = [];
    const services = unstubbed<Services>("services", {
        conversations,
        agents: unstubbed<Services["agents"]>("agents", {
            entry: (id: string) =>
                id === CONVERSATION
                    ? unstubbed<NonNullable<ReturnType<Services["agents"]["entry"]>>>("entry", {
                          ending: { kind: "failed", code: params.code ?? "key-refused", failure: "The API key this chat runs on has no credit left." },
                          profile: unstubbed("profile", { provider: params.profile ?? KEY, harness: "native", model: OPUS }),
                          pick: params.pick,
                      })
                    : undefined,
        }),
        turns: unstubbed<Services["turns"]>("turns", {
            drain: async (id: string) => {
                drained.push(id);
            },
        }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [endpoint(params.baseUrl ?? "https://api.anthropic.com")] }),
        providerCatalogs: unstubbed<Services["providerCatalogs"]>("providerCatalogs", {
            claude: unstubbed<Services["providerCatalogs"]["claude"]>("claude", {
                models: async () => ({ models: (params.models ?? [OPUS, "claude-sonnet-5-5"]).map((id) => ({ id, label: id })), default: OPUS }),
            }),
        }),
        accountReach: async () => ({ kind: "all" }),
        claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", { list: async () => [...TWO] }),
        claudeSeats: memorySeats({}),
        accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", { read: async () => params.usage ?? ROOM }),
        providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", { onFile: async () => ({}), flapping: async () => new Set<string>() }),
        providerAccounts: async () => [],
        cliProxy: unstubbed<Services["cliProxy"]>("cliProxy", {}),
        logger: unstubbed<Services["logger"]>("logger", { info: () => {}, warn: () => {} }),
    });
    return { services, conversations, drained };
};

const turnOnKey = { conversationId: CONVERSATION, prompt: "the report is in", agent: KEY, harness: "native", model: OPUS } as const;

describe("keyMoveFor", () => {
    test("a turn on the key its conversation was refused on goes to the sign-in the key is filed under, same model", async () => {
        const { services } = setup({});
        expect(await keyMoveFor(services, turnOnKey)).toEqual({ from: KEY, agent: "claude", harness: "native", model: OPUS });
    });

    test("the sign-in's own spelling of the same release is the model it runs", async () => {
        const { services } = setup({ models: ["claude-opus-5-5-20261201"] });
        expect((await keyMoveFor(services, turnOnKey))?.model).toBe("claude-opus-5-5-20261201");
    });

    test("it stays where it was routed unless every condition holds", async () => {
        // The last turn ended on something other than the key's refusal.
        expect(await keyMoveFor(setup({ code: "model-unavailable" }).services, turnOnKey)).toBeUndefined();
        // A person picked the key again after the conversation moved off it: theirs to make.
        expect(await keyMoveFor(setup({ profile: "claude" }).services, turnOnKey)).toBeUndefined();
        // A person's pick stands for the next turn: the turn goes there, not where the sandbox would move it.
        expect(await keyMoveFor(setup({ pick: { provider: KEY, harness: "native", at: 1 } }).services, turnOnKey)).toBeUndefined();
        // The sign-in does not list the model.
        expect(await keyMoveFor(setup({ models: ["claude-sonnet-5-5"] }).services, turnOnKey)).toBeUndefined();
        // Every account of the sign-in is spent.
        expect(await keyMoveFor(setup({ usage: SPENT }).services, turnOnKey)).toBeUndefined();
        // A key to no vendor's API (a gateway, a self-hosted server) is filed under no sign-in.
        expect(await keyMoveFor(setup({ baseUrl: "https://llm.internal.example/v1" }).services, turnOnKey)).toBeUndefined();
    });

    test("the moved turn names no account and no session: placement picks the account, the record seeds a fresh session", () => {
        const moved = movedOffKey({ ...turnOnKey, account: "key", accountPicked: true, sessionId: "s-key", resumeAt: "u-1" }, {
            from: KEY,
            agent: "claude",
            harness: "native",
            model: OPUS,
        });
        expect(moved).toEqual({ conversationId: CONVERSATION, prompt: "the report is in", agent: "claude", harness: "native", model: OPUS });
    });
});

describe("releaseKeyHolds", () => {
    test("a person's words the key handed back go on the sign-in, named there so they cannot go back to the key", async () => {
        const { services, conversations, drained } = setup({});
        conversations.send(CONVERSATION, {
            kind: "queue-returned",
            items: [{ id: "m-1", voice: "person", queuedAt: 1, turn: { ...turnOnKey, prompt: "carry on" } }],
        });
        expect(holdOf(conversations.queued(CONVERSATION))).toBe("refused");
        await releaseKeyHolds(services, Date.now(), async () => {});
        expect(drained).toEqual([CONVERSATION]);
        expect(holdOf(conversations.queued(CONVERSATION))).toBeUndefined();
        expect(waitingOf(conversations.queued(CONVERSATION))[0]?.turn).toMatchObject({ agent: "claude", harness: "native", model: OPUS });
    });

    test("a turn the sandbox kept at the door is sent again on the sign-in", async () => {
        const { services, conversations } = setup({});
        conversations.send(CONVERSATION, { kind: "turn-held", held: { input: turnOnKey, reason: "door", ran: false, run: "run-refused" } });
        const sent: { readonly held: HeldRecord; readonly agent: string; readonly model: string }[] = [];
        await releaseKeyHolds(services, Date.now(), async (held, routing) => {
            sent.push({ held, agent: routing.agent, model: routing.model });
        });
        expect(sent).toEqual([{ held: expect.objectContaining({ reason: "door", run: "run-refused" }), agent: "claude", model: OPUS }]);
    });

    test("with nowhere on the sign-in to send them, both wait for a press as before", async () => {
        const { services, conversations, drained } = setup({ usage: SPENT });
        conversations.send(CONVERSATION, {
            kind: "queue-returned",
            items: [{ id: "m-1", voice: "person", queuedAt: 1, turn: { ...turnOnKey, prompt: "carry on" } }],
        });
        const sent: HeldRecord[] = [];
        await releaseKeyHolds(services, Date.now(), async (held) => {
            sent.push(held);
        });
        expect(drained).toEqual([]);
        expect(sent).toEqual([]);
        expect(holdOf(conversations.queued(CONVERSATION))).toBe("refused");
    });
});
