import type { HeldAnswer } from "../held-asks.js";
import { createHeldCards, type HeldOutcome } from "../held-cards.js";
import { createQueuedAsks, queuedWords } from "./queued-asks.js";

// A call the owner's guardrails queue, driven by hand: the card is answered when the test says, and the close holds for
// it the way agent/run/placement/turn-close.ts does.

const APPROVED: HeldAnswer<string> = { answer: "go", outcome: { decision: "approved" } };
const told = (outcome: HeldOutcome): string | undefined => (outcome.decision === "approved" ? "make the same call again" : undefined);

const harness = (graceMs = 5) => {
    const wakes: string[] = [];
    const held = createHeldCards(async (_conversationId, prompt) => void wakes.push(prompt));
    const asks = createQueuedAsks<string>(graceMs);
    let raised = 0;
    const card = Promise.withResolvers<HeldAnswer<string>>();
    const toHold = {
        raise: async () => {
            raised += 1;
            return await card.promise;
        },
        told,
        held,
    };
    const call = { conversationId: "c", key: "rm -rf build", queued: () => "queued for the owner" };
    return { wakes, held, asks, card, toHold, call, raisedCount: () => raised };
};

test("answers at once that it is queued, keeps the card up for the close, and the same call again answers queued with no second card", async () => {
    const h = harness();
    expect(await h.asks.queue(h.call, h.toHold)).toBe("queued for the owner");
    expect(h.held.open("c")).toHaveLength(1);
    expect(await h.asks.queue(h.call, h.toHold)).toBe("queued for the owner");
    expect(h.raisedCount()).toBe(1);
});

test("the owner's later yes wakes the conversation at the close, and the same call collects it once", async () => {
    const h = harness();
    expect(await h.asks.queue(h.call, h.toHold)).toBe("queued for the owner");
    const holding = h.held.hold("c", undefined);
    h.card.resolve(APPROVED);
    await holding;
    expect(h.wakes).toEqual(["make the same call again\n\nThen continue the task."]);
    expect(await h.asks.reattach(h.call)).toBe("go");
    // Used once: after that there is nothing kept for it.
    expect(h.asks.reattach(h.call)).toBeUndefined();
});

test("an answer the sandbox gives by itself within the grace, a standing yes, is the call's own", async () => {
    const h = harness(60_000);
    const queuing = h.asks.queue(h.call, h.toHold);
    h.card.resolve(APPROVED);
    expect(await queuing).toBe("go");
    expect(h.held.open("c")).toEqual([]);
});

test("words the agent reads: queued, nothing ran, not to retry or go around it, and to carry on", () => {
    expect(
        queuedWords({
            because: "this turn took in outside content (a fetched web page)",
            waiting: 'running this on "rog"',
            notYet: "Nothing has run",
            another: "run a different command to do the same thing",
        }),
    ).toBe(
        'Queued for the owner: this turn took in outside content (a fetched web page), so running this on "rog" waits for their yes. ' +
            "Nothing has run. A card waits for them with no time limit; if they allow it, you are told to make this exact call again, and it goes " +
            "through then. Do not retry it now, and do not run a different command to do the same thing. Nothing is broken and nothing refused " +
            "it, so do not report it as refused or blocked: carry on with the rest of your work, and say in your summary what waits for the owner.",
    );
});
