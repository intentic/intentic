import { claimRun, freeRun, type LiveRun } from "../../../../conversations/actor/conversation-holdings.js";
import { memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import { conversationBusy } from "../turn-liveness.js";

test("a conversation with nothing in flight is not busy", () => {
    expect(conversationBusy(memoryFleet().conversations, "c-idle")).toBe(false);
});

test("a claimed run keeps its conversation busy until it has unwound", () => {
    const { conversations } = memoryFleet();
    const run = { id: "run-1", expired: () => false } as unknown as LiveRun;
    expect(claimRun(conversations, "c-turn", run)).toBe("claimed");
    expect(conversationBusy(conversations, "c-turn")).toBe(true);
    freeRun(conversations, "c-turn", run);
    expect(conversationBusy(conversations, "c-turn")).toBe(false);
});

// A watched conversation's processes are what its watch waits on; reclaiming them strands the watch.
test("a conversation parked on an armed watch is busy, and stops being so once the watch is gone", () => {
    const { conversations } = memoryFleet();
    conversations.send("c-watch", {
        kind: "watches-shown",
        watches: [{ id: "watch-k3f9", note: "final sweep", intervalSeconds: 120, deadlineAt: Date.now() + 60_000 }],
    });
    expect(conversationBusy(conversations, "c-watch")).toBe(true);
    conversations.send("c-watch", { kind: "watches-shown", watches: [] });
    expect(conversationBusy(conversations, "c-watch")).toBe(false);
});
