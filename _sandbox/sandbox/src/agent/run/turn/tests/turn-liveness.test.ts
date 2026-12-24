import { claimRun, freeRun, type LiveRun } from "../../../../conversations/actor/conversation-holdings.js";
import { memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import { conversationBusy } from "../turn-liveness.js";

// A conversation that is not busy has its processes reclaimed: under a run still unwinding that cuts it short, and under
// an armed watch it strands the watch, which waits on them.
test("a conversation is busy while a run unwinds or a watch is armed, and no longer", () => {
    const { conversations } = memoryFleet();
    const busy = () => conversationBusy(conversations, "c");
    expect(busy()).toBe(false);

    const run = { id: "run-1", expired: () => false } as unknown as LiveRun;
    claimRun(conversations, "c", run);
    expect(busy()).toBe(true);
    freeRun(conversations, "c", run);
    expect(busy()).toBe(false);

    conversations.send("c", { kind: "watches-shown", watches: [{ id: "watch-k3f9", note: "final sweep", intervalSeconds: 120, deadlineAt: Date.now() + 60_000 }] });
    expect(busy()).toBe(true);
    conversations.send("c", { kind: "watches-shown", watches: [] });
    expect(busy()).toBe(false);
});
