import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../../composition.js";
import { createHoldingsIndex, type LiveRun, RUNS, type Share } from "../../../../conversations/actor/conversation-holdings.js";
import type { PersistedAgent,StoredProfile } from "../../../../conversations/registry/agents-store.js";
import { conversationAfter, conversationEntry } from "../../../../conversations/registry/agents-store.testing.js";
import { switchedFrame, switchFrames, type TurnSwitch, turnSwitchOf, withSwitchTold } from "../turn-switch.js";

// A turn says it switched only where the conversation's own record, before and after its begin, proves it did: never on
// a first turn, never for effort or thinking, and never for an account or model only one side names.

const CLAUDE: StoredProfile = { provider: "claude", harness: "native", account: "home", model: "claude-opus-5-5" };
// Two turns in, on a session the last one minted.
const before = (profile: StoredProfile = CLAUDE) => conversationAfter(2, { profile, sessionId: "s1" });
const after = (profile: StoredProfile) => conversationEntry({ profile });
const ON_SESSION = { sessionId: "s1" };

const CODEX: StoredProfile = { provider: "codex", harness: "native", model: "gpt-5-codex" };
const KIMI: StoredProfile = { provider: "kimi", harness: "native", account: "k1" };
const WORK = { ...CLAUDE, account: "work" };
const SONNET = { ...CLAUDE, model: "claude-sonnet-5" };

test.each<[string, PersistedAgent | undefined, StoredProfile, Parameters<typeof turnSwitchOf>[2], [TurnSwitch["segment"], fresh: boolean] | undefined]>([
    ["another provider is the provider's switch, whatever else moved with it", before(), CODEX, {}, ["provider", true]],
    ["another provider is fresh though the turn names the old session", before(), CODEX, ON_SESSION, ["provider", true]],
    ["another account opens a fresh session", before(), WORK, {}, ["account", true]],
    // Picked while the turn before ran, an account takes that turn's session along (routing.ts carriedByPick).
    ["another account that goes on in the recorded session is not fresh", before(), WORK, ON_SESSION, ["account", false]],
    ["another account in a session of some other name is", before(), WORK, { sessionId: "s-other" }, ["account", true]],
    ["another loop on the same account opens a fresh session", before(KIMI), { ...KIMI, harness: "opencode" }, {}, ["loop", true]],
    // Two names for one runtime are one loop (routing.ts sameLoop): Claude's native loop is Claude Code.
    ["another name for the same loop is none", before(), { ...CLAUDE, harness: "claude-code" }, ON_SESSION, undefined],
    ["another model goes on in the same session", before(), SONNET, ON_SESSION, ["model", false]],
    ["another model where the last turn minted no session is fresh", conversationAfter(2, { profile: CLAUDE }), SONNET, ON_SESSION, ["model", true]],
    ["another model on a turn resuming none is fresh", before(), SONNET, {}, ["model", true]],
    ["a first turn has nothing to switch from", undefined, CODEX, {}, undefined],
    // A booked first message writes the record before any turn ran.
    ["a first turn that was booked has nothing to switch from either", conversationEntry({ profile: CLAUDE }), CODEX, {}, undefined],
    ["effort, thinking and speed are no switch", before(), { ...CLAUDE, effort: "high", thinking: true, fast: true }, ON_SESSION, undefined],
    ["an account only one side names is not said to have changed", before({ ...CLAUDE, account: undefined }), CLAUDE, {}, undefined],
    ["nor is a model only one side names", before({ ...CLAUDE, model: undefined }), CLAUDE, ON_SESSION, undefined],
    // A re-run's own row says it went on another account; any other switch it makes is still told.
    ["a re-run moved to another account is not told twice", before(), WORK, { resume: "switched" }, undefined],
    ["nor one that carried its session there", before(), WORK, { resume: "carried", sessionId: "s1" }, undefined],
    ["a re-run moved to another provider is told", before(), CODEX, { resume: "switched" }, ["provider", true]],
])("%s", (_, previous, now, asked, told) => {
    expect(turnSwitchOf(previous, after(now), asked)).toEqual(told === undefined ? undefined : { segment: told[0], profile: now, fresh: told[1] });
});

const logger = unstubbed<Services["logger"]>("logger", { warn: () => {} });
const claudeAccounts = (accounts: readonly { readonly id: string; readonly label: string }[]) => ({
    claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", {
        list: async () => accounts.map((account) => ({ ...account, connectedAt: 0 })),
    }),
    claudeSeats: unstubbed<Services["claudeSeats"]>("claudeSeats", { read: async () => ({}) }),
    accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", { read: async () => ({}) }),
});
// A label that cannot be read, or an account long gone, never costs the turn its row: it goes without the name.
test("an account the sandbox has no name for, or whose rows cannot be read, goes unnamed", async () => {
    const change: TurnSwitch = { segment: "account", profile: WORK, fresh: true };
    const broken = unstubbed<Services>("services", {
        logger,
        ...claudeAccounts([]),
        claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", { list: async () => { throw new Error("unreadable"); } }),
    });
    for (const services of [unstubbed<Services>("services", { logger, ...claudeAccounts([]) }), broken]) {
        const frame = await switchedFrame(services, change);
        expect(frame).toMatchObject({ kind: "switched", segment: "account" });
        expect(frame).not.toHaveProperty("account");
    }
});

const frames = async (services: Parameters<typeof switchFrames>[0]) => {
    const told = [];
    for await (const frame of switchFrames(services, "c1", before(), ON_SESSION)) {
        told.push(frame);
    }
    return told;
};

test("a turn tells its switch once, and a runner's mirror leaves it to the parent that dispatched the turn", async () => {
    const agents = unstubbed<Services["agents"]>("agents", { entry: () => after(SONNET) });
    const local = unstubbed<Services>("services", { logger, agents, runnerParent: {}, ...claudeAccounts([{ id: "home", label: "Home" }]) });
    expect(await frames(local)).toEqual([
        { kind: "switched", segment: "model", provider: "claude", model: "claude-sonnet-5", account: "Home", loop: "Claude Code", fresh: false },
    ]);
    const mirror = unstubbed<Services>("services", { logger, agents, runnerParent: { current: unstubbed("parent", {}) } });
    expect(await frames(mirror)).toEqual([]);
});

// A run the door turned away is never written, its switch row with it, though its begin rewrote the record: the next
// turn is measured against the record from before it, so the switch is told where it lands and never invented.
test("a run the door turned away leaves the record from before it as what the next turn is measured against", async () => {
    // One conversation's share, as its actor would lend it.
    const share: Share = new Map();
    const { holdings } = createHoldingsIndex(() => share);
    let current = after(SONNET);
    const services = unstubbed<Services>("services", {
        logger,
        agents: unstubbed<Services["agents"]>("agents", { entry: () => current }),
        conversations: unstubbed<Services["conversations"]>("conversations", { holdings }),
        runnerParent: {},
        ...claudeAccounts([]),
    });
    // The turn's own placed frames, its run left turned away or written as the turn ends.
    async function* placed(ranNothing: boolean): AsyncGenerator<AgentEvent> {
        yield { kind: "done" };
        holdings(RUNS).hold("c1", "c1", unstubbed<LiveRun>("run", { done: false, ranNothing, expired: () => false }));
    }
    const turn = async (previous: PersistedAgent | undefined, ranNothing: boolean): Promise<readonly string[]> => {
        const kinds: string[] = [];
        for await (const frame of withSwitchTold(services, "c1", previous, ON_SESSION, placed(ranNothing))) {
            kinds.push(frame.kind === "switched" ? `switched to ${frame.model}` : frame.kind);
        }
        return kinds;
    };
    const onSonnet = conversationAfter(3, { profile: SONNET, sessionId: "s1" });

    // Opus to Sonnet, turned away; sent again on Sonnet, it is told again, where the record will keep it.
    expect(await turn(before(), true)).toEqual(["switched to claude-sonnet-5", "done"]);
    expect(await turn(onSonnet, false)).toEqual(["switched to claude-sonnet-5", "done"]);
    // Written now, so the next turn is measured from the record as it is.
    expect(await turn(onSonnet, false)).toEqual(["done"]);

    // Opus to Sonnet, turned away, then back to Opus: the record never left Opus, so nothing is said.
    expect(await turn(before(), true)).toEqual(["switched to claude-sonnet-5", "done"]);
    current = after(CLAUDE);
    expect(await turn(onSonnet, false)).toEqual(["done"]);

    // A first message on Sonnet, turned away, then sent on Opus: nothing was on the record to switch from.
    expect(await turn(undefined, true)).toEqual(["done"]);
    expect(await turn(onSonnet, false)).toEqual(["done"]);
});
