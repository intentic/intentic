import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { killSteers } from "./memory-kill-steers.js";

/* 2026-11-17, the shinobi-society audit: a burst of memory kills reached one turn as one steer per kill. A conversation's
   kills in one window are said together, once the window after its first closes. */

const actors = memoryFleet().conversations;

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const listening = () => {
    const steered: { conversationId: string; text: string }[] = [];
    const conversations = {
        ...actors,
        steer: (conversationId: string, text: string) => {
            steered.push({ conversationId, text });
            return true;
        },
    };
    return { conversations, steered };
};

test("a conversation's kills in one window are said once, when the window closes; a kill after it opens the next",  () => {
    const { conversations, steered } = listening();
    const steers = killSteers(conversations);
    steers.add("conv-a", "sccache was killed");
    steers.add("conv-b", "python was killed");
    steers.add("conv-a", "rustc was killed");
    jest.advanceTimersByTime(3_999);
    expect(steered).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(steered).toEqual([
        { conversationId: "conv-a", text: "2 processes this conversation started were killed for memory:\n- sccache was killed\n- rustc was killed" },
        { conversationId: "conv-b", text: "python was killed" },
    ]);
    steers.add("conv-a", "cc1plus was killed");
    steers.flush();
    expect(steered.at(-1)).toEqual({ conversationId: "conv-a", text: "cc1plus was killed" });
    steers.flush();
    expect(steered).toHaveLength(3);
});
