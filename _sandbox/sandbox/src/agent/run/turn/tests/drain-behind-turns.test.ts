import { waitFor } from "@intentic/testing/bun";
import { beginTurn } from "../../../../conversations/actor/conversation-actors.testing.js";
import { memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import { createDomainEvents } from "../../../../seams/domain-events.js";
import { drainBehindTurns } from "../turn-doors.js";

// Words a person queued behind a running turn go the moment it settles, drained on `run.settled`, which the settle's own
// roster goes out well ahead of: until their turn began the card read the ending they were about to answer, a failure's
// in Attention, and went back to Active a moment later.

const fleetDraining = async () => {
    const { agents, conversations } = memoryFleet();
    await agents.init();
    const events = createDomainEvents(() => {});
    const drains: string[] = [];
    let drained = (): void => {};
    const drain = (conversationId: string): Promise<void> => {
        drains.push(conversationId);
        return new Promise((resolve) => {
            drained = resolve;
        });
    };
    drainBehindTurns({ conversations, events, turns: { drain } });
    return { agents, conversations, events, drains, drained: () => drained() };
};

// A turn that fails with a person's words queued behind it, held by a stop or not, and each status its card then reads.
const failingWithWordsBehind = async (stopped: boolean) => {
    const fleet = await fleetDraining();
    const { agents, conversations } = fleet;
    await beginTurn(conversations, { conversationId: "c1", isolated: true, prompt: "Fix the login bug", profile: { agent: "claude", harness: "native" } }, 1_000);
    const words = { id: "m1", voice: "person", queuedAt: 1_050, turn: { conversationId: "c1", prompt: "and the logout one" } } as const;
    await conversations.send("c1", { kind: "queue-joined", item: words }).settled;
    if (stopped) {
        await conversations.send("c1", { kind: "stop", ending: "stopped" }).settled;
    }
    await conversations.send("c1", { kind: "frame", frame: { kind: "error", message: "Provider refused." } }).settled;
    const statuses: (string | undefined)[] = [];
    let opening = true;
    agents.subscribe((all) => {
        if (!opening) {
            statuses.push(all.find((agent) => agent.id === "c1")?.status);
        }
        opening = false;
    });
    await conversations.send("c1", { kind: "settle" }, 1_100).settled;
    return { ...fleet, statuses };
};

test("words waiting behind a turn are a turn on its way from the settle to the drain, never the failure they are about to answer", async () => {
    const { events, statuses, drains, drained } = await failingWithWordsBehind(false);
    expect(new Set(statuses)).toEqual(new Set(["resuming"]));
    events.publish("run.settled", { conversationId: "c1", run: "run-1", actor: "dev@example.com", speaker: undefined, failure: "Provider refused.", closing: "" });
    expect(drains).toEqual(["c1"]);
    // The drain found them held behind something: the card reads its ending again, told so.
    drained();
    await waitFor(() => expect(statuses.at(-1)).toBe("error"));
});

test("words behind a stop are nothing on its way: they wait for the person's own press", async () => {
    expect((await failingWithWordsBehind(true)).statuses).not.toContain("resuming");
});

// A rewind holds the conversation as a turn does, but no run ends with it: what was said meanwhile waited for the next
// message somebody sent.
test("words said during a rewind go once it is over", async () => {
    const { conversations, drains } = await fleetDraining();
    await conversations.withRewindLease("c1", async () => expect(drains).toEqual([]));
    expect(drains).toEqual(["c1"]);
});
