import type { AgentPick } from "@intentic/sandbox-contract/schemas/agent-pick";
import type { AccountUsage, ProviderRefusal } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import { beginTurn } from "../../../conversations/actor/conversation-actors.testing.js";
import type { QueuedItem } from "../../../conversations/actor/conversation-queue.js";
import { sendableAt } from "../../../conversations/actor/limit-booking.js";
import { services } from "../../../harness/route-services.testing.js";
import { claudeLimitRefusal, claudeReading } from "../claude/claude-usage.testing.js";
import { pickServing, switchAccount } from "./switch-account.js";

// `agent.pick`: whatever the conversation is doing, a person's pick is taken, stands until a turn begins, and their
// waiting words follow it. What the next turn makes of it is standing-pick-turns.test.ts's.

const ID = "conv-pick";
const T0 = 1_700_000_000_000;
const ON_A = { agent: "claude", harness: "native", account: "acct-a", model: "claude-sonnet-5-5" } as const;
const TO_B: AgentPick = { agent: "claude", harness: "native", account: "acct-b" };
const TO_CODEX: AgentPick = { agent: "codex", harness: "native", model: "gpt-6", effort: "high", account: "codex-1.json" };

// SAFETY: the ownership check and the verdict read only an account's id; the rest of a stored row is the store's own.
const CLAUDES = [{ id: "acct-a", label: "a" }, { id: "acct-b", label: "b" }] as OauthAccount[];
const sandbox = (over: { readonly usage?: Record<string, AccountUsage>; readonly refusals?: readonly ProviderRefusal[]; readonly list?: () => Promise<OauthAccount[]> } = {}) => {
    const retested: string[] = [];
    const deps = services({
        claudeStore: { list: over.list ?? (async () => [...CLAUDES]) },
        accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", { read: async () => over.usage ?? {} }),
        claudeSeats: unstubbed<Services["claudeSeats"]>("claudeSeats", { read: async () => ({}) }),
        providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", { onFile: async () => ({ claude: over.refusals ?? [] }) }),
        cliProxy: { accounts: async () => ({ codex: [{ name: "codex-1.json", label: "me" }], gemini: [], grok: [], kimi: [] }) },
        claudeSeatCheck: unstubbed<Services["claudeSeatCheck"]>("claudeSeatCheck", {
            recheck: async (id) => {
                retested.push(id);
                return true;
            },
        }),
    });
    return { deps, retested };
};

// One turn on acct-a, its session `s-1`: running until `settled`.
const running = async (deps: Services): Promise<void> => {
    const { agent, harness, account, model } = ON_A;
    await beginTurn(deps.conversations, { conversationId: ID, prompt: "go", isolated: false, profile: { agent, harness, account, model } }, T0);
    deps.conversations.send(ID, { kind: "frame", frame: { kind: "session", sessionId: "s-1", account } }, T0);
};
const settled = async (deps: Services): Promise<void> => void (await deps.conversations.send(ID, { kind: "settle" }, T0 + 1).settled);
const idle = async (deps: Services): Promise<void> => {
    await running(deps);
    await settled(deps);
};
// The turn its allowance refused, held for the reopen its refusal named.
const FAR = T0 / 1000 + 90_000;
const heldBySpent = async (deps: Services): Promise<void> => {
    await running(deps);
    const input = { conversationId: ID, prompt: "go", ...ON_A };
    deps.conversations.send(ID, { kind: "turn-held", held: { input, reason: "limit", ran: true, reopensAt: FAR } }, T0);
    await settled(deps);
};

const words = (id: string, voice: QueuedItem["voice"]): QueuedItem => ({ id, voice, queuedAt: T0, revision: 1, turn: { conversationId: ID, prompt: id, messageId: id, ...ON_A } });
const waits = async (deps: Services): Promise<void> => {
    await deps.conversations.send(ID, { kind: "queue-joined", item: words("mine", "person") }, T0).settled;
    await deps.conversations.send(ID, { kind: "queue-joined", item: words("watch", "sandbox") }, T0).settled;
};
const waiting = (deps: Services, id: string): Partial<QueuedItem["turn"]> => {
    const { conversationId: _c, prompt: _p, messageId: _m, ...serves } = deps.conversations.queued(ID).items.find((item) => item.id === id)?.turn ?? { conversationId: "", prompt: "" };
    return serves;
};

describe("a pick is taken whatever the conversation is doing", () => {
    const moved = { account: "acct-b", accountPin: { account: "acct-b", at: T0 + 5 } };
    const stays = { account: "acct-a" };
    test.each<[string, (deps: Services) => Promise<void>, AgentPick, { readonly account: string }]>([
        ["idle, an account of its provider moves it there at once", idle, TO_B, moved],
        ["idle, another provider leaves its record as the last turn left it", idle, TO_CODEX, stays],
        ["idle, a model alone leaves its account", idle, { agent: "claude", harness: "native", model: "claude-opus-5-5" }, stays],
        ["running, an account of its provider is only recorded", running, TO_B, stays],
        ["running, another provider is only recorded", running, TO_CODEX, stays],
        ["held by a spent allowance, an account of its provider moves it", heldBySpent, TO_B, moved],
        ["held by a spent allowance, another provider leaves its record", heldBySpent, TO_CODEX, stays],
    ])("%s", async (_name, arrange, pick, profile) => {
        const { deps } = sandbox();
        await arrange(deps);
        await waits(deps);
        expect(await pickServing(deps, { conversationId: ID, ...pick }, T0 + 5)).toEqual({ kind: "picked", picked: pick });

        expect(deps.agents.get(ID)?.picked).toEqual(pick);
        expect(deps.agents.entry(ID)?.profile).toMatchObject(profile);
        // The session goes with every one of them: a pick never retires it, and another provider's turn opens its own.
        expect(deps.agents.entry(ID)?.sessionId).toBe("s-1");
        // The person's words go where they picked, an account among it as their own; the sandbox's own take the
        // conversation's routing when they go (turn-admission.ts onCurrentRouting).
        const own = pick.agent === "claude" ? { model: ON_A.model } : {};
        expect(waiting(deps, "mine")).toEqual({ ...own, ...pick, ...(pick.account === undefined ? {} : { accountPicked: true }) });
        expect(waiting(deps, "watch")).toEqual(ON_A);
    });

    // The run is on its way and has read what it runs on, or reads the pick itself; either way nothing under it is moved.
    test("a run that has not begun yet is not moved under", async () => {
        const { deps } = sandbox();
        await idle(deps);
        expect(deps.conversations.send(ID, { kind: "claim", run: "run-1" }, T0 + 2).reply).toBe("claimed");
        await pickServing(deps, { conversationId: ID, ...TO_B }, T0 + 5);
        expect([deps.agents.get(ID)?.picked, deps.agents.entry(ID)?.profile.account]).toEqual([TO_B, "acct-a"]);
    });

    test("the running turn's session frame and its settling leave the pick standing", async () => {
        const { deps } = sandbox();
        await running(deps);
        await pickServing(deps, { conversationId: ID, ...TO_B }, T0 + 5);
        deps.conversations.send(ID, { kind: "frame", frame: { kind: "session", sessionId: "s-1", account: "acct-a" } }, T0 + 6);
        await settled(deps);
        expect(deps.agents.entry(ID)?.profile.account).toBe("acct-a");
        expect(deps.agents.get(ID)?.picked).toEqual(TO_B);
    });
});

describe("a pick while a spent allowance holds the turn", () => {
    const REOPEN_B = T0 / 1000 + 3_600;
    const spentB = {
        usage: { "acct-b": claudeReading({ five_hour: { utilization: 100, resetsAt: REOPEN_B } }, T0) },
        refusals: [claudeLimitRefusal({ account: "acct-b", resetsAt: REOPEN_B, at: T0 - 60_000, model: ON_A.model })],
    };

    test.each<[string, Parameters<typeof sandbox>[0], AgentPick, unknown]>([
        ["an account with room is due now", { usage: { "acct-b": claudeReading({ five_hour: { utilization: 20 } }, T0) } }, TO_B, { onto: { account: "acct-b", carry: true }, reading: { at: T0 + 5 } }],
        ["an account spent too waits for its own reopen", spentB, TO_B, { onto: { account: "acct-b", carry: true }, reading: { at: sendableAt(REOPEN_B), reopensAt: REOPEN_B } }],
        // Where it goes, not when: the hold is read as before, and sent again on the pick (pickedRouting).
        ["another provider leaves the hold as it was", {}, TO_CODEX, { reopensAt: FAR }],
    ])("%s", async (_name, over, pick, hold) => {
        const { deps } = sandbox(over);
        await heldBySpent(deps);
        await pickServing(deps, { conversationId: ID, ...pick }, T0 + 5);
        const held = deps.conversations.state(ID)?.resume.held;
        expect(held).toMatchObject(hold as object);
        expect(held).toMatchObject({ reason: "limit", fired: false });
        if (pick.agent !== "claude") {
            expect(held).not.toHaveProperty("onto");
        }
    });

    // Refused at the door on a provider its message named, before it began: the record still says the last one's, and an
    // account of that one pays nothing of what is held.
    test("a turn held on another provider than the record's is not pointed at the record's account", async () => {
        const { deps } = sandbox();
        await idle(deps);
        const input = { conversationId: ID, prompt: "on codex", agent: "codex", harness: "native", model: "gpt-6" } as const;
        deps.conversations.send(ID, { kind: "turn-held", held: { input, reason: "limit", ran: false, reopensAt: FAR } }, T0 + 2);
        await pickServing(deps, { conversationId: ID, ...TO_B }, T0 + 5);
        expect(deps.conversations.state(ID)?.resume.held).not.toHaveProperty("onto");
        expect(deps.agents.entry(ID)?.profile.account).toBe("acct-b");
    });
});

test.each<[string, string, AgentPick, unknown]>([
    ["a conversation it does not have", "nobody", TO_B, { kind: "unknown" }],
    ["an account another provider lists", ID, { ...TO_CODEX, account: "acct-b" }, { kind: "elsewhere", owner: "claude", runsOn: "codex" }],
    ["a Claude pick naming a Codex account", ID, { ...TO_B, account: "codex-1.json" }, { kind: "elsewhere", owner: "codex", runsOn: "claude" }],
])("refuses %s, and writes nothing", async (_name, conversationId, pick, refusal) => {
    const { deps } = sandbox();
    await idle(deps);
    await waits(deps);
    expect(await pickServing(deps, { conversationId, ...pick }, T0 + 5)).toEqual(refusal as never);
    expect(deps.agents.get(ID)).not.toHaveProperty("picked");
    expect([waiting(deps, "mine"), deps.agents.entry(ID)?.profile.account]).toEqual([ON_A, "acct-a"]);
});

// The refusal answers only an account proved to be another provider's (switch-account.ts ownerElsewhere).
test("takes an account no provider lists yet", async () => {
    const { deps } = sandbox();
    await idle(deps);
    expect(await pickServing(deps, { conversationId: ID, ...TO_B, account: "acct-new" }, T0 + 5)).toMatchObject({ kind: "picked" });
    expect(deps.agents.entry(ID)?.profile.account).toBe("acct-new");
});

// The first pick's accounts come back last: unserialised, it would be written over the one the person made after it.
test("two quick picks leave the later one standing, however their reads come back", async () => {
    let slow: (() => void) | undefined;
    let asked = 0;
    const { deps } = sandbox({
        list: async () => {
            asked += 1;
            if (asked === 1) {
                await new Promise<void>((resolve) => (slow = resolve));
            }
            return [...CLAUDES];
        },
    });
    await idle(deps);
    const first = pickServing(deps, { conversationId: ID, ...TO_B }, T0 + 5);
    const second = pickServing(deps, { conversationId: ID, ...TO_CODEX }, T0 + 6);
    await new Promise((resolve) => setImmediate(resolve));
    slow?.();
    await Promise.all([first, second]);
    expect(deps.agents.get(ID)?.picked).toEqual(TO_CODEX);
});

test("a picked account's seat is tested again only where the conversation moves onto it", async () => {
    const atRest = sandbox();
    await idle(atRest.deps);
    await pickServing(atRest.deps, { conversationId: ID, ...TO_B });
    const busy = sandbox();
    await running(busy.deps);
    await pickServing(busy.deps, { conversationId: ID, ...TO_B });
    expect([atRest.retested, busy.retested]).toEqual([["acct-b"], []]);
});

// An older editor's door on a conversation a newer one picked on: the person's newest word, whichever door it came by.
test("switchAccount after a pick moves the pick too, or takes back one of another provider", async () => {
    for (const [pick, left] of [[{ ...TO_B, model: "claude-opus-5-5" }, { ...TO_B, model: "claude-opus-5-5", account: "acct-a" }], [TO_CODEX, undefined]] as const) {
        const { deps } = sandbox();
        await idle(deps);
        await pickServing(deps, { conversationId: ID, ...pick }, T0 + 5);
        expect(await switchAccount(deps, { conversationId: ID, account: "acct-a" }, T0 + 6)).toEqual({ kind: "moved" });
        expect([deps.agents.entry(ID)?.profile.account, deps.agents.get(ID)?.picked]).toEqual(["acct-a", left]);
    }
});
