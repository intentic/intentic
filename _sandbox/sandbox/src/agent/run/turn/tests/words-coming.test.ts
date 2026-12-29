import { laneOf } from "@intentic/sandbox-contract/models/agent-lanes";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import type { Services } from "../../../../composition.js";
import { beginTurn } from "../../../../conversations/actor/conversation-actors.testing.js";
import { claimRun, freeRun, type LiveRun } from "../../../../conversations/actor/conversation-holdings.js";
import { noPresences } from "../../../../conversations/land/tests/landed-presence.testing.js";
import { createFleet } from "../../../../conversations/registry/agents-registry.js";
import { fleetStoreOver } from "../../../../conversations/registry/agents-registry.testing.js";
import type { ConversationsDb } from "../../../../store/conversations-db.js";
import { openConversationsDb } from "../../../../store/conversations-db.js";
import { IN_MEMORY } from "@intentic/base/sqlite";
import { createDomainEvents } from "../../../../seams/domain-events.js";
import { drainBehindTurns, turnDoors } from "../turn-doors.js";

// An auto-land that clashed hands the conflict back to the agent by itself. On 2026-12-28 a conversation on a runner did so:
// the words took a round trip to the runner, whose turn had ended and took none of them, and for the 2.1 s until they
// opened the next turn the card stood in Attention under "Have agent resolve conflict", then flew back to Active.

const database = (): ConversationsDb => openConversationsDb(IN_MEMORY);

// A conversation on a runner whose turn is running, its land clashed; the runner's answer to the words is the suite's to give.
const clashedOnRunner = async () => {
    const { agents, conversations } = createFleet(
        fleetStoreOver(database()),
        { of: () => "conflict", causesOf: () => [], refresh: async () => false, forget: () => {} },
        noPresences(),
    );
    await agents.init();
    const run = { id: "run-1", rows: [], expired: () => false } as unknown as LiveRun;
    claimRun(conversations, "c1", run);
    await beginTurn(conversations, { conversationId: "c1", isolated: true, runner: "omen", prompt: "Fix the login bug", profile: { agent: "claude", harness: "native" } }, 1_000);
    const asked = Promise.withResolvers<void>();
    const answered = Promise.withResolvers<{ readonly applied: boolean }>();
    const steer = () => {
        asked.resolve();
        return answered.promise;
    };
    const events = createDomainEvents(() => {});
    const services = unstubbed<Services>("services", {
        agents,
        conversations,
        events,
        runnerParent: {},
        runnerHub: unstubbed<Services["runnerHub"]>("runnerHub", { client: () => unstubbed("client", { steer }) }),
        workspace: unstubbed<Services["workspace"]>("workspace", { root: "/nowhere/words-coming" }),
        logger: unstubbed<Services["logger"]>("logger", { info: () => {}, warn: () => {} }),
    });
    const doors = turnDoors(
        () => services,
        async function* () {
            yield { kind: "done" };
        },
    );
    const drained = Promise.withResolvers<void>();
    drainBehindTurns({ conversations, events, turns: { drain: () => drained.promise } });
    const cards: AgentSummary[] = [];
    let opening = true;
    agents.subscribe((all) => {
        const card = all.find((agent) => agent.id === "c1");
        if (!opening && card !== undefined) {
            cards.push(card);
        }
        opening = false;
    });
    return { conversations, events, doors, run, cards, asked: asked.promise, answered, drained };
};

const settle = async ({ conversations }: Awaited<ReturnType<typeof clashedOnRunner>>): Promise<void> => {
    await conversations.send("c1", { kind: "settle" }, 1_100).settled;
};

test("a clash handed back to its agent keeps the card in Active until the turn that resolves it", async () => {
    const fleet = await clashedOnRunner();
    const { conversations, events, doors, run, cards, asked, answered, drained } = fleet;
    const said = doors.say({ voice: "sandbox", turn: { conversationId: "c1", prompt: "Resolve the conflict" } });
    // On their way to the runner as the turn there ends.
    await asked;
    await settle(fleet);
    expect(conversations.queued("c1").items).toEqual([]);
    // The runner's turn was over: the words join the queue while the ended turn still unwinds.
    answered.resolve({ applied: false });
    expect(await said).toEqual({ delivered: "queued" });
    // Any card's change goes out whole, so a roster can fall anywhere in between.
    await conversations.send("c1", { kind: "watches-shown", watches: [] }).settled;
    freeRun(conversations, "c1", run);
    events.publish("run.settled", { conversationId: "c1", run: "run-1", actor: "dev@example.com", speaker: undefined, failure: undefined, closing: "" });
    await conversations.send("c1", { kind: "watches-shown", watches: [] }).settled;
    await beginTurn(conversations, { conversationId: "c1", isolated: true, prompt: "Resolve the conflict", profile: { agent: "claude", harness: "native" } }, 2_000);
    drained.resolve();

    expect(cards.at(-1)?.status).toBe("running");
    expect(new Set(cards.map((card) => card.status))).toEqual(new Set(["resuming", "running"]));
    expect(new Set(cards.map((card) => laneOf(card)))).toEqual(new Set(["active"]));
});

test("a clash nobody hands back is the reader's at once", async () => {
    const fleet = await clashedOnRunner();
    await settle(fleet);
    expect(fleet.cards.at(-1)?.status).toBe("conflict");
    expect(laneOf(fleet.cards.at(-1)!)).toBe("attention");
});

test("the sandbox's words behind a Stop are nothing on their way: the card reads stopped throughout", async () => {
    const fleet = await clashedOnRunner();
    const { conversations, doors, cards, asked, answered } = fleet;
    const said = doors.say({ voice: "sandbox", turn: { conversationId: "c1", prompt: "Resolve the conflict" } });
    await asked;
    await conversations.send("c1", { kind: "queue-joined", item: { id: "m1", voice: "person", queuedAt: 1_050, turn: { conversationId: "c1", prompt: "and the logout one" } } }).settled;
    // As the door says it of a message that has to wait (turn-admission.ts).
    await conversations.send("c1", { kind: "queue-told" }).settled;
    await conversations.send("c1", { kind: "stop", ending: "stopped" }).settled;
    await settle(fleet);
    answered.resolve({ applied: false });
    await said;
    expect(new Set(cards.map((card) => card.status))).toEqual(new Set(["running", "stopping", "stopped"]));
});

test("a send booked for later puts no turn on its way", async () => {
    const fleet = await clashedOnRunner();
    const { doors, cards } = fleet;
    await settle(fleet);
    freeRun(fleet.conversations, "c1", fleet.run);
    const booked = doors.say({ voice: "person", turn: { conversationId: "c1", prompt: "tomorrow", messageId: "m2", sendAt: Date.now() + 60_000 } }).catch(() => undefined);
    await fleet.conversations.send("c1", { kind: "watches-shown", watches: [] }).settled;
    expect(cards.map((card) => card.status)).not.toContain("resuming");
    await waitFor(() => expect(cards.length).toBeGreaterThan(0));
    await booked;
});
