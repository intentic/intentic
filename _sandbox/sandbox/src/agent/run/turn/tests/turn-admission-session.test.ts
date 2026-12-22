import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../../composition.js";
import type { QueuedItem } from "../../../../conversations/actor/conversation-queue.js";
import { createDomainEvents } from "../../../../seams/domain-events.js";
import type { TurnInput } from "../../../../seams/turn-starter.js";
import { beginTurn } from "../../../../conversations/actor/conversation-actors.testing.js";
import { turnRunOf } from "../../../../conversations/actor/conversation-holdings.js";
import { memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import { turnDoors } from "../turn-doors.js";

// Which session a wake continues, decided by the conversation's admission and nobody else: a watch armed on one routing
// reports to a conversation that has moved to another, and the session it continues is the one minted on the routing the
// conversation has when the wake goes out, whichever way the wake goes out (at once, or when the queue lets it).

// A conversation that last ran on Codex and holds that session.
const onCodex = async () => {
    const fleet = memoryFleet();
    await fleet.agents.init();
    await beginTurn(
        fleet.conversations,
        { conversationId: "c1", isolated: false, prompt: "earlier", profile: { agent: "codex", harness: "native", model: "gpt-5.6" } },
        1,
    );
    fleet.conversations.send("c1", { kind: "frame", frame: { kind: "session", sessionId: "sess-codex" } });
    await fleet.conversations.send("c1", { kind: "settle" }, 2).settled;
    return fleet;
};

const doorsOver = (fleet: Awaited<ReturnType<typeof onCodex>>, signIns: Partial<Pick<Services, "providerAccounts" | "cliProxy">> = {}) => {
    const seen: TurnInput[] = [];
    const services = unstubbed<Services>("services", {
        ...signIns,
        agents: fleet.agents,
        conversations: fleet.conversations,
        events: createDomainEvents(() => {}),
        // Not a runner: a sandbox's own words start its own turns, never a parent's (runners/ownership/wake.ts).
        runnerParent: {},
        workspace: unstubbed<Services["workspace"]>("workspace", { root: "/nowhere/admission-sessions" }),
        transcripts: unstubbed<Services["transcripts"]>("transcripts", {
            append: async () => {},
            count: async () => 0,
            // Read for a message that names itself, to see whether it was taken before (message-receipts.ts).
            page: async () => ({ rows: [], from: 0, more: false }),
        }),
        logger: unstubbed<Services["logger"]>("logger", { info: () => {}, warn: () => {} }),
    });
    const turns = turnDoors(
        () => services,
        async function* (input) {
            seen.push(input);
            yield { kind: "done" };
        },
    );
    // A door answers once its run is claimed; the turn is routed and sent by the run itself.
    const sent = async (conversationId: string): Promise<void> => turnRunOf(fleet.conversations, conversationId)?.waitUntilFinished();
    return { turns, seen, sent };
};

// What the watch captured when it was armed: a routing and a session the conversation has left behind.
const STALE = { conversationId: "c1", prompt: "Watch fired: …", agent: "claude", harness: "native", model: "opus", sessionId: "sess-stale" } as const;

test("a wake that goes out at once continues the conversation's session on the routing the conversation has now", async () => {
    const { turns, seen, sent } = doorsOver(await onCodex());
    expect(await turns.say({ voice: "sandbox", turn: STALE })).toMatchObject({ delivered: "started" });
    await sent("c1");
    expect(seen.map((turn) => [turn.agent, turn.model, turn.sessionId])).toEqual([["codex", "gpt-5.6", "sess-codex"]]);
});

test("a wake the queue lets out later continues the same session on the same routing", async () => {
    const fleet = await onCodex();
    const { turns, seen, sent } = doorsOver(fleet);
    const waiting: QueuedItem = { id: "w1", voice: "sandbox", queuedAt: 0, revision: 1, turn: { ...STALE, messageId: "w1" } };
    await fleet.conversations.send("c1", { kind: "queue-joined", item: waiting }).settled;
    await turns.drain("c1");
    await sent("c1");
    expect(seen.map((turn) => [turn.agent, turn.model, turn.sessionId])).toEqual([["codex", "gpt-5.6", "sess-codex"]]);
});

test("a wake into a conversation not on record keeps the session it names", async () => {
    const { turns, seen, sent } = doorsOver(await onCodex());
    await turns.say({ voice: "sandbox", turn: { ...STALE, conversationId: "c2" } });
    await sent("c2");
    expect(seen.map((turn) => [turn.conversationId, turn.agent, turn.sessionId])).toEqual([["c2", "claude", "sess-stale"]]);
});

// The composer's Start fresh (`startFresh`): said by the person on one message, and the only thing that leaves a session
// the conversation could still resume.
const words = (id: string, over: { readonly startFresh?: true } = {}): QueuedItem => ({
    id,
    voice: "person",
    queuedAt: 0,
    revision: 1,
    turn: { conversationId: "c1", prompt: id, agent: "codex", harness: "native", model: "gpt-5.6", messageId: id, ...over },
});

test("a person's message that asks for a fresh session starts without the one its conversation holds", async () => {
    const { turns, seen, sent } = doorsOver(await onCodex());
    const { turn } = words("m1", { startFresh: true });
    expect(await turns.say({ voice: "person", turn })).toMatchObject({ delivered: "started" });
    await sent("c1");
    expect(seen.map((ran) => [ran.sessionId, ran.startFresh])).toEqual([[undefined, true]]);
});

test("messages that wait and go as one turn start fresh where any of them asked", async () => {
    const fleet = await onCodex();
    const { turns, seen, sent } = doorsOver(fleet);
    await fleet.conversations.send("c1", { kind: "queue-joined", item: words("m1", { startFresh: true }) }).settled;
    await fleet.conversations.send("c1", { kind: "queue-joined", item: words("m2") }).settled;
    await turns.drain("c1");
    await sent("c1");
    expect(seen.map((ran) => [ran.prompt, ran.sessionId, ran.startFresh])).toEqual([["m1\n\nm2", undefined, true]]);
});

// Grok signs in per loop (signed-in-loop.ts): with Grok Build alone signed in, its turns run there though every window and
// wake says `native`, and the session they continue is Grok Build's.
const GROK_BUILD_ONLY: Partial<Pick<Services, "providerAccounts" | "cliProxy">> = {
    providerAccounts: async () => [{ id: "g1", label: "Grok Build", connectedAt: 0, variant: "grok-build" }],
    cliProxy: unstubbed<Services["cliProxy"]>("cliProxy", { accounts: async () => ({ codex: [], gemini: [], grok: [], kimi: [] }) }),
};
const grokSays = (id: string) =>
    ({ voice: "person", turn: { conversationId: "c1", prompt: id, agent: "grok", harness: "native", model: "grok-4.7", messageId: id } }) as const;

test("a chat whose provider is signed in for another of its loops runs there, and goes on in that loop's session", async () => {
    const fleet = memoryFleet();
    await fleet.agents.init();
    await beginTurn(fleet.conversations, { conversationId: "c1", isolated: false, prompt: "earlier", profile: { agent: "grok", harness: "vendor", model: "grok-4.7", account: "g1" } }, 1);
    fleet.conversations.send("c1", { kind: "frame", frame: { kind: "session", sessionId: "sess-grok-build", account: "g1" } });
    await fleet.conversations.send("c1", { kind: "settle" }, 2).settled;
    const { turns, seen, sent } = doorsOver(fleet, GROK_BUILD_ONLY);
    await turns.say(grokSays("m1"));
    await sent("c1");
    expect(seen.map((turn) => [turn.agent, turn.harness, turn.sessionId])).toEqual([["grok", "vendor", "sess-grok-build"]]);
});

test("a session minted on a loop since signed out is not carried onto the one signed in", async () => {
    const fleet = memoryFleet();
    await fleet.agents.init();
    await beginTurn(fleet.conversations, { conversationId: "c1", isolated: false, prompt: "earlier", profile: { agent: "grok", harness: "native", model: "grok-4.7" } }, 1);
    fleet.conversations.send("c1", { kind: "frame", frame: { kind: "session", sessionId: "sess-opencode" } });
    await fleet.conversations.send("c1", { kind: "settle" }, 2).settled;
    const { turns, seen, sent } = doorsOver(fleet, GROK_BUILD_ONLY);
    await turns.say(grokSays("m1"));
    await sent("c1");
    expect(seen.map((turn) => [turn.agent, turn.harness, turn.sessionId])).toEqual([["grok", "vendor", undefined]]);
});
