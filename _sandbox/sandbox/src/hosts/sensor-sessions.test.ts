import { profileOf } from "@intentic/sandbox-contract/schemas/agent";
import { fakeTurns } from "../seams/turn-starter.testing.js";
import { sessionWatchFrames, wakeConversation } from "./sensor-sessions.js";

test("a watch sends a frame as it starts and one per change, and lets go when the caller does", async () => {
    const listeners = new Set<() => void>();
    let sessions: string[] = [];
    const watched = {
        list: async () => sessions,
        live: () => sessions.map(() => "rog:output"),
        subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
    const caller = new AbortController();
    const frames = sessionWatchFrames(watched, caller.signal);
    expect((await frames.next()).value).toEqual({ sessions: [], live: [] });
    const next = frames.next();
    sessions = ["listen-a1"];
    for (const listener of listeners) {
        listener();
    }
    expect((await next).value).toEqual({ sessions: ["listen-a1"], live: ["rog:output"] });
    const last = frames.next();
    caller.abort();
    expect(await last).toEqual({ done: true, value: undefined });
    expect(listeners.size).toBe(0);
});

test("a wake continues its conversation as outside content under its message id; one archived or gone is not woken, and says why", async () => {
    const ask = { conversationId: "keen-otter-a1b2", prompt: "heard it", outside: "audio:rog:mic", messageId: "listen-a-wake-3" };
    const profile = profileOf({ agent: "claude", model: "claude-opus-5-5" });
    const doors = fakeTurns();
    expect(await wakeConversation({ profileOf: () => profile, turns: doors.turns }, "listening", ask)).toContain("continued the conversation keen-otter-a1b2");
    expect(doors.started).toMatchObject([{ conversationId: ask.conversationId, prompt: ask.prompt, messageId: ask.messageId, outsideWake: ask.outside }]);
    const archived = fakeTurns({ archived: true });
    expect(await wakeConversation({ profileOf: () => profile, turns: archived.turns }, "watching", ask)).toContain("took nothing");
    expect(await wakeConversation({ profileOf: () => undefined, turns: archived.turns }, "watching", ask)).toContain("no longer exists");
    expect(archived.started).toEqual([]);
});
