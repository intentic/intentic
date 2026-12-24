import type { AgentPick } from "@intentic/sandbox-contract/schemas/agent-pick";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../../composition.js";
import { beginTurn } from "../../../../conversations/actor/conversation-actors.testing.js";
import { turnRunOf } from "../../../../conversations/actor/conversation-holdings.js";
import type { QueuedItem } from "../../../../conversations/actor/conversation-queue.js";
import type { HeldRecord } from "../../../../conversations/actor/conversation-state.js";
import { memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import { opt } from "../../../../opt.js";
import { createDomainEvents } from "../../../../seams/domain-events.js";
import type { ConversationTurn, RoutedTurn, TurnStarter } from "../../../../seams/turn-starter.js";
import { turnDoors } from "../turn-doors.js";

// The turn after a person's pick runs on it, whoever starts that turn and whichever door it comes by, for whatever it
// does not itself name, and spends it (`agent.pick`, standing-pick.ts). The doors, the routing and the conversation's
// record are the daemon's own; only the provider is not here.

const T0 = 1_700_000_000_000;
const ID = "c1";
const ON_A = { agent: "claude", harness: "native", account: "acct-a", model: "claude-sonnet-5-5" } as const;
const TO_B: AgentPick = { agent: "claude", harness: "native", account: "acct-b" };
const TO_CODEX: AgentPick = { agent: "codex", harness: "native", model: "gpt-6" };

// A conversation that ran one turn on acct-a in session `s-1`, and the turns its doors send after it, each begun and
// settled as the engine does it.
const onA = async () => {
    const fleet = memoryFleet();
    await fleet.agents.init();
    const { agents, conversations } = fleet;
    await beginTurn(conversations, { conversationId: ID, isolated: false, prompt: "earlier", profile: ON_A }, T0);
    conversations.send(ID, { kind: "frame", frame: { kind: "session", sessionId: "s-1", account: "acct-a" } }, T0);
    await conversations.send(ID, { kind: "settle" }, T0 + 1).settled;

    const ran: RoutedTurn[] = [];
    const services = unstubbed<Services>("services", {
        agents,
        conversations,
        events: createDomainEvents(() => {}),
        // Not a runner: a sandbox's own words start its own turns, never a parent's (runners/ownership/wake.ts).
        runnerParent: {},
        workspace: unstubbed<Services["workspace"]>("workspace", { root: "/nowhere/standing-pick" }),
        transcripts: unstubbed<Services["transcripts"]>("transcripts", {
            append: async () => {},
            count: async () => 0,
            page: async () => ({ rows: [], from: 0, more: false }),
        }),
        // A held turn goes again through the daemon's own door.
        turns: unstubbed<Services["turns"]>("turns", { start: (turn, options) => turns.start(turn, options) }),
        logger: unstubbed<Services["logger"]>("logger", { info: () => {}, warn: () => {} }),
    });
    const turns: TurnStarter = turnDoors(
        () => services,
        async function* (input) {
            const { agent, harness, model, effort, account } = input;
            ran.push(input as RoutedTurn);
            await beginTurn(
                conversations,
                { conversationId: ID, isolated: false, prompt: input.prompt, profile: { agent, harness, model, effort, account }, ...opt("pickSeen", input.pick?.at) },
                Date.now(),
            );
            await conversations.send(ID, { kind: "settle" }).settled;
            yield { kind: "done" };
        },
    );
    // A door answers once its run is claimed; the turn is routed and sent by the run itself.
    const over = async (): Promise<void> => turnRunOf(conversations, ID)?.waitUntilFinished();
    return { agents, conversations, turns, ran, over };
};
type Chat = Awaited<ReturnType<typeof onA>>;

const wake = (over: Partial<ConversationTurn> = {}): ConversationTurn => ({ conversationId: ID, prompt: "Watch fired", speaker: { kind: "sandbox", source: "watch" }, ...ON_A, ...over });
const queued = (id: string, voice: QueuedItem["voice"], turn: Partial<ConversationTurn>): QueuedItem => ({ id, voice, queuedAt: T0, revision: 1, turn: { conversationId: ID, prompt: id, messageId: id, ...turn } });
// A turn stopped part-way, which a press, or the ladder, sends again.
const stopped: HeldRecord = { input: { conversationId: ID, prompt: "earlier", ...ON_A }, reason: "stopped", ran: true, sessionId: "s-1" } as HeldRecord;

// Every way the next turn can start while naming nothing of its own: a door's copy of what an earlier turn ran on is not
// this turn naming it.
const STARTS: readonly [string, (chat: Chat) => Promise<unknown>][] = [
    ["a person's message", ({ turns }) => turns.say({ voice: "person", turn: { conversationId: ID, prompt: "and now?", messageId: "m-1" } })],
    [
        "a message that waited",
        async ({ conversations, turns }) => {
            await conversations.send(ID, { kind: "queue-joined", item: queued("m-1", "person", {}) }).settled;
            await turns.drain(ID);
        },
    ],
    ["a wake", ({ turns }) => turns.say({ voice: "sandbox", turn: wake() })],
    [
        "a wake that waited",
        async ({ conversations, turns }) => {
            await conversations.send(ID, { kind: "queue-joined", item: queued("w-1", "sandbox", ON_A) }).settled;
            await turns.drain(ID);
        },
    ],
    [
        "a held turn sent again with nobody saying where",
        ({ conversations, turns }) => {
            conversations.send(ID, { kind: "turn-held", held: stopped });
            return turns.resume(ID);
        },
    ],
    // It names what the cut turn ran on by its own copy, the account among it.
    ["a turn a restart cut, sent again at boot", ({ turns }) => turns.start(wake({ resume: "restart", sessionId: "s-1" }), { attempts: 1 })],
];

describe.each(STARTS)("%s after a pick", (_name, start) => {
    test("runs on the picked account as the person's own, in the session the conversation had, and spends the pick", async () => {
        const chat = await onA();
        await chat.agents.pick(ID, TO_B, T0 + 5);
        await start(chat);
        await chat.over();
        expect(chat.ran.map((turn) => [turn.agent, turn.account, turn.accountPicked, turn.model, turn.sessionId])).toEqual([["claude", "acct-b", true, ON_A.model, "s-1"]]);
        expect(chat.agents.get(ID)).not.toHaveProperty("picked");
        expect(chat.agents.entry(ID)?.profile).toMatchObject({ account: "acct-b", accountPin: { account: "acct-b" } });
    });

    test("runs on another provider with its model, taking neither the old account nor its session", async () => {
        const chat = await onA();
        await chat.agents.pick(ID, TO_CODEX, T0 + 5);
        await start(chat);
        await chat.over();
        expect(chat.ran.map((turn) => [turn.agent, turn.account, turn.accountPicked, turn.model, turn.sessionId])).toEqual([["codex", undefined, undefined, "gpt-6", undefined]]);
        expect(chat.agents.get(ID)).not.toHaveProperty("picked");
        expect(chat.agents.entry(ID)?.profile).toEqual({ provider: "codex", harness: "native", model: "gpt-6" });
    });

    test("runs as the last turn did where nothing is picked", async () => {
        const chat = await onA();
        await start(chat);
        await chat.over();
        expect(chat.ran.map((turn) => [turn.agent, turn.account ?? "acct-a", turn.sessionId])).toEqual([["claude", "acct-a", "s-1"]]);
        expect(chat.agents.entry(ID)?.profile).toMatchObject({ account: "acct-a" });
    });
});

test.each<[string, AgentPick, Partial<ConversationTurn>, (string | undefined)[]]>([
    ["another account", TO_B, { agent: "claude", harness: "native", account: "acct-c", accountPicked: true }, ["claude", "acct-c", ON_A.model]],
    ["another model", { ...TO_B, model: "claude-opus-5-5" }, { agent: "claude", harness: "native", model: "claude-haiku-5" }, ["claude", "acct-b", "claude-haiku-5"]],
    ["another provider", TO_B, { agent: "codex", harness: "native", model: "gpt-6" }, ["codex", undefined, "gpt-6"]],
])("a turn that names %s than the pick wins over it, and spends it all the same", async (_name, pick, named, runs) => {
    const { agents, turns, ran, over } = await onA();
    await agents.pick(ID, pick, T0 + 5);
    await turns.say({ voice: "person", turn: { conversationId: ID, prompt: "and now?", messageId: "m-1", ...named } });
    await over();
    expect(ran.map((turn) => [turn.agent, turn.account, turn.model])).toEqual([runs]);
    expect(agents.get(ID)).not.toHaveProperty("picked");
});

test("a held turn a press re-points goes where the press says, not where the pick did", async () => {
    const { agents, conversations, turns, ran, over } = await onA();
    await agents.pick(ID, TO_B, T0 + 5);
    conversations.send(ID, { kind: "turn-held", held: stopped });
    await turns.resume(ID, { agent: "claude", harness: "native", account: "acct-c", accountPicked: true });
    await over();
    expect(ran.map((turn) => [turn.agent, turn.account, turn.accountPicked])).toEqual([["claude", "acct-c", true]]);
    expect(agents.get(ID)).not.toHaveProperty("picked");
});

// The answer to a card kept across a restart finishes the turn the card belongs to, as it would have with no restart.
test("the turn an answered card starts goes on as itself, and leaves the pick for the next one", async () => {
    const { agents, turns, ran, over } = await onA();
    await agents.pick(ID, TO_CODEX, T0 + 5);
    await turns.start(wake({ resume: "answered", sessionId: "s-1" }));
    await over();
    expect(ran.map((turn) => [turn.agent, turn.account, turn.sessionId])).toEqual([["claude", "acct-a", "s-1"]]);
    expect(agents.get(ID)?.picked).toEqual(TO_CODEX);
});

test("a pick is one turn's: the turn after it runs on what that one left", async () => {
    const { agents, turns, ran, over } = await onA();
    await agents.pick(ID, TO_CODEX, T0 + 5);
    for (const messageId of ["m-1", "m-2"]) {
        await turns.say({ voice: "sandbox", turn: wake({ messageId }) });
        await over();
    }
    expect(ran.map((turn) => [turn.agent, turn.model, turn.pick === undefined])).toEqual([["codex", "gpt-6", false], ["codex", "gpt-6", true]]);
});
