import { pino } from "pino";
import { SteeringQueue } from "../../checkpoints/agent-steering.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { turnCloser } from "./turn-close.js";

// The close's first step: a body that ended reads no more words, so what is said from here must not go into its queue,
// where nothing would ever read it. Refused there, the words wait in the conversation's queue for its next turn.
test("hushing the turn refuses words into its steering, so a person's or a wake's wait for the next turn", () => {
    const { conversations } = memoryFleet();
    const steering = new SteeringQueue();
    conversations.registerTurn("c", { abort: () => undefined, steering });
    expect(conversations.steer("c", "before the close")).toBe(true);

    turnCloser(
        { conversations, gateNeeds: { letGo: async () => {} }, scanPorts: async () => [], logger: pino({ level: "silent" }) },
        "c",
        steering,
    ).hush();

    expect(conversations.steer("c", "during the land")).toBe(false);
});

// 2026-12-21: a turn whose call a gate asked about was held live until somebody answered, so its work did not land and the
// sandbox did not update meanwhile. The ask is a need now: the close leaves it up and goes on.
describe("an ask still open as the turn closes", () => {
    const closing = (conversationId: string, signal?: AbortSignal) => {
        const { conversations } = memoryFleet();
        const letGo: string[] = [];
        const gateNeeds = { letGo: async (id: string) => void letGo.push(id) };
        return { close: turnCloser({ conversations, gateNeeds, scanPorts: async () => [], logger: pino({ level: "silent" }) }, conversationId, undefined, signal), letGo };
    };

    test("is left up by a turn that ended by itself, which awaits no wake and so may land", async () => {
        for (const failed of [false, true]) {
            const { close, letGo } = closing("c-ended");
            expect(await close.armWakes({ failed })).toBe("none");
            expect(letGo).toEqual([]);
        }
    });

    test("goes with a turn that was stopped", async () => {
        const stop = new AbortController();
        const { close, letGo } = closing("c-stopped", stop.signal);
        stop.abort();
        expect(await close.armWakes()).toBe("none");
        expect(letGo).toEqual(["c-stopped"]);
    });
});
