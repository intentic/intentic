import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { peerMessagePrompt } from "@intentic/sandbox-contract/events/agent-words";
import { watchWakePrompt } from "@intentic/sandbox-contract/events/watch-wake";
import { clearTurnTaint, conversationTaintSource, createTurnTaint, publishTurnTaint } from "../../guard/turn-taint.js";
import { startTurnRun } from "../run/turn/turn-runs.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { SteeringQueue, steeringRelay, steerTurn } from "./agent-steering.js";
import { createDomainEvents } from "../../seams/domain-events.js";
import type { Steer } from "../../seams/turn-starter.js";

// Each conversation's live turn is lent to its actor; one fleet per test, so no registration leaks between them.
const actors = () => memoryFleet().conversations;
type Actors = ReturnType<typeof actors>;
const begin = (conversations: Actors, conversationId: string): void => {
    conversations.send(conversationId, { kind: "begin", turn: { conversationId, isolated: false, prompt: "go", profile: {} } });
};
const settle = (conversations: Actors, conversationId: string): void => {
    conversations.send(conversationId, { kind: "settle" });
};
// Whether a person has steered the conversation's live turn, the fact the gates read.
const watched = (conversations: Actors, conversationId: string): boolean => conversations.state(conversationId)?.steered === true;

const person = (text: string): Steer => ({ text, voice: "person" });

const drain = async (queue: AsyncIterable<string>): Promise<string[]> => {
    const out: string[] = [];
    for await (const text of queue) {
        out.push(text);
    }
    return out;
};
const parked = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

test("the queue yields in order, wakes a parked consumer, and takes nothing once closed", async () => {
    const queue = new SteeringQueue();
    queue.push("first");
    const drained = drain(queue);
    // The consumer is awaiting before this is pushed: the wake path, not the buffered path.
    await parked();
    queue.push("second");
    queue.close();
    expect(queue.push("late")).toBe(false);
    expect(await drained).toEqual(["first", "second"]);
    expect(queue.delivered).toBe(2);
});

// The relay exists for one shape: a plan turn is two runs with an approval pause between them, and both borrow the
// conversation's single queue.
test("a message typed during the pause waits for the next phase rather than reaching the closed one", async () => {
    const queue = new SteeringQueue();
    const lend = steeringRelay(queue);
    const first = lend();
    const planning = drain(first.steering);
    queue.push("during planning");
    await parked();
    first.close();
    expect(await planning).toEqual(["during planning"]);
    // Typed while the plan card is on screen: no phase is reading, so the relay holds it.
    queue.push("actually, skip the tests");
    await parked();

    const executing = drain(lend().steering);
    queue.close();
    expect(await executing).toEqual(["actually, skip the tests"]);
});

test("steer and stop reach the registered turn until it settles; a steer marks only the turn that took it as watched", () => {
    const conversations = actors();
    begin(conversations, "conv-1");
    let aborted = 0;
    conversations.registerTurn("conv-1", { abort: () => (aborted += 1), steering: new SteeringQueue() });
    expect(watched(conversations, "conv-1")).toBe(false);
    expect(steerTurn(conversations, "conv-1", person("go left"))).toBe(true);
    expect(watched(conversations, "conv-1")).toBe(true);
    expect(steerTurn(conversations, "conv-2", person("nobody home"))).toBe(false);
    expect(conversations.abort("conv-1")).toBe(true);
    expect(aborted).toBe(1);
    settle(conversations, "conv-1");
    expect(steerTurn(conversations, "conv-1", person("gone"))).toBe(false);
    expect(conversations.abort("conv-1")).toBe(false);
    // A wake hours later must not inherit an audience that typed once and left.
    begin(conversations, "conv-1");
    expect(watched(conversations, "conv-1")).toBe(false);
});

test("a turn with no queue, or one already closed, takes no steer and stays unwatched, and can still be stopped", () => {
    const conversations = actors();
    const closed = new SteeringQueue();
    closed.close();
    for (const [id, steering] of [["c-native", undefined], ["c-closed", closed]] as const) {
        conversations.registerTurn(id, { abort: () => {}, ...(steering === undefined ? {} : { steering }) });
        expect(steerTurn(conversations, id, person("too late"))).toBe(false);
        expect(watched(conversations, id)).toBe(false);
        expect(conversations.abort(id)).toBe(true);
    }
});

// A run held open on the conversation's actor until released, steered with `steer`: the rows it added, and its queue's.
const steerRun = (conversations: Actors, conversationId: string, steer: Parameters<typeof steerTurn>[2]) => {
    const held = Promise.withResolvers<void>();
    const run = startTurnRun(
        { conversations, events: createDomainEvents(() => {}) },
        async function* (): AsyncGenerator<AgentEvent> {
            await held.promise;
            yield { kind: "done" };
        },
        { prompt: "start", conversationId },
    );
    if (typeof run === "string") {
        throw new Error(`no run on ${conversationId}: ${run}`);
    }
    conversations.registerTurn(conversationId, { abort: () => {}, steering: new SteeringQueue() });
    const before = run.rows.length;
    expect(steerTurn(conversations, conversationId, steer)).toBe(true);
    held.resolve();
    return run.rows.slice(before);
};

test("a wake steered into a live turn is its notice row, and leaves it unattended: the sandbox is nobody at the composer", () => {
    const conversations = actors();
    const text = watchWakePrompt({ outcome: "met", id: "watch-k3f9", note: "CI run 316", elapsed: "4m", command: "gh run view 316", exitCode: 0, output: "completed" });
    expect(steerRun(conversations, "c-wake", { text, voice: "sandbox" })).toMatchObject([{ role: "notice", watchWake: { outcome: "met", note: "CI run 316" } }]);
    expect(watched(conversations, "c-wake")).toBe(false);
});

test("a peer's message steered in is drawn as the peer's, and taints the turn it lands in", () => {
    const conversations = actors();
    publishTurnTaint("c-peer", createTurnTaint());
    const text = peerMessagePrompt({ from: "sharp-shale-htw8", title: "Bun migration", message: "the sweep is done" });
    expect(steerRun(conversations, "c-peer", { text, voice: "agent", outside: "agent:sharp-shale-htw8" })).toMatchObject([
        { role: "notice", agentWords: { kind: "peer", from: "sharp-shale-htw8" } },
    ]);
    expect(conversationTaintSource("c-peer")).toBe("agent:sharp-shale-htw8");
    expect(watched(conversations, "c-peer")).toBe(false);
    clearTurnTaint("c-peer");
});

test("a person's steer is framed by the route that took it, so the registry adds no second row", () => {
    expect(steerRun(actors(), "c-person", person("try the other branch"))).toEqual([]);
});
