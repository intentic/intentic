import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import type { Services } from "../../../../composition.js";
import { STARTED_WORK_NOTE_TITLE } from "../../../../conversations/home/home-rollover.js";
import { services as routeServices, recordingTurnStores } from "../../../../harness/route-services.testing.js";
import { collect } from "../../../../harness/route-client.testing.js";
import type { TurnInput } from "../../../../seams/turn-starter.js";
import { streamAgent } from "../../stream-agent.js";

/* A message may ask to be answered in a fresh session of its conversation (agent.ts `startFresh`), the composer's Start
   fresh: the chat, its card and its branch stay, and the model opens on the record instead of re-reading the session. */

const ROWS: TranscriptRow[] = [
    { role: "user", text: "Make the parser faster" },
    { role: "assistant", text: "Done: it is twice as fast. Left to do: the lexer." },
];
const CHAT = "asked-fresh";

// The turn as admission hands it over: a message that asked names no session (registry/routing.ts sessionFor).
const nextTurn = async (sent: Pick<TurnInput, "startFresh" | "sessionId">, { ran = true } = {}) => {
    const sessions: (string | undefined)[] = [];
    const prompts: string[] = [];
    const plain = routeServices({});
    const deps: Services = routeServices({
        ...recordingTurnStores().overrides,
        transcripts: { ...plain.transcripts, read: async () => (ran ? ROWS : []) },
        async *agent(request): AsyncGenerator<AgentEvent> {
            sessions.push(request.spec.sessionId);
            prompts.push(request.spec.prompt);
            yield { kind: "session", sessionId: request.spec.sessionId ?? "fresh" };
            yield { kind: "delta", text: "Done." };
            yield { kind: "usage", inputTokens: 10, outputTokens: 10, costUsd: 0, numTurns: 1, durationMs: 1 };
            yield { kind: "done" };
        },
    });
    if (ran) {
        await collect(streamAgent(deps, { conversationId: CHAT, prompt: "Make the parser faster", agent: "claude" }, undefined));
    }
    const frames = await collect(streamAgent(deps, { conversationId: CHAT, prompt: "Do the lexer", agent: "claude", ...sent }, undefined));
    const told = frames.flatMap((frame) => (frame.kind === "preamble" ? frame.notes : []));
    return { started: frames.find((frame) => frame.kind === "fresh_start"), told, session: sessions.at(-1), prompt: prompts.at(-1) ?? "", deps };
};

test("a message that asks is answered in a fresh session opened on the record, and the chat says so", async () => {
    const { started, session, prompt, deps } = await nextTurn({ startFresh: true });

    expect(started).toEqual({ kind: "fresh_start", why: "asked", summarized: false });
    expect(session).toBeUndefined();
    expect(prompt).toContain("Left to do: the lexer.");
    expect(prompt).toContain("Do the lexer");
    // An ordinary chat, which started no subagents: neither a home's policy nor a list of them.
    expect(prompt).not.toContain("How Your assistant works");
    expect(prompt).not.toContain(STARTED_WORK_NOTE_TITLE);
    // The conversation goes on in the session it opened.
    expect(deps.conversations.sessionIdOf(CHAT)).toBe("fresh");
});

test("the chat is told the messages the fresh session opened on, word for word as the prompt carries them", async () => {
    const { told, prompt } = await nextTurn({ startFresh: true });

    const carried = told.find((note) => note.carries === "messages");
    expect(carried?.text).toContain("Left to do: the lexer.");
    expect(prompt).toContain(`${carried?.text}\n\n---\n\nDo the lexer`);
    // Said once in the prompt: the chat's copy of it is never sent as a note of its own.
    expect(prompt.split("Left to do: the lexer.")).toHaveLength(2);
});

test("a message that does not ask resumes the session", async () => {
    const { started, told, session } = await nextTurn({ sessionId: "fresh" });
    expect(started).toBeUndefined();
    expect(told.some((note) => note.carries !== undefined)).toBe(false);
    expect(session).toBe("fresh");
});

test("the re-run of one that already opened its fresh session goes on in it, rather than in another", async () => {
    const { started, session } = await nextTurn({ startFresh: true, sessionId: "fresh" });
    expect(started).toBeUndefined();
    expect(session).toBe("fresh");
});

test("a conversation's first message has no session to leave, so nothing is said of one", async () => {
    const { started } = await nextTurn({ startFresh: true }, { ran: false });
    expect(started).toBeUndefined();
});
