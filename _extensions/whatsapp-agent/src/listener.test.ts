import { WORKSPACE_ROOT } from "@intentic/sandbox-contract";
import { type GatewayCtx, type ListenerMessage, unsentReplies } from "@intentic/connector-runtime";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import type { AgentApi, InboundMessage, UpdatesPage } from "./api.js";
import type { AgentConnection } from "./client.js";
import { attachmentsOf, contentOf, createAgentListener, NO_CREATOR } from "./listener.js";

const NOW = Date.UTC(2026, 11, 8, 12);
const SECONDS = String(NOW / 1_000);

interface Call {
    readonly method: string;
    readonly args: readonly unknown[];
}

// The slice of an AgentConnection the listener touches, recording every API call it makes.
const fakeConnection = (calls: Call[], over: { creator?: string | undefined; answersFrom?: number } = {}): AgentConnection => {
    const record = (method: string) => async (...args: unknown[]) => {
        calls.push({ method, args });
        return `wamid.out-${calls.length}`;
    };
    const api = unstubbed<AgentApi>("api", {
        sendText: record("sendText"),
        markRead: async (...args: unknown[]) => void (await record("markRead")(...args)),
    });
    return {
        slotId: "whatsapp-agent",
        api,
        agentId: () => "42",
        creator: () => ("creator" in over ? over.creator : "user:509"),
        creatorName: () => "Alex",
        heardAt: () => NOW,
        answersFrom: () => over.answersFrom ?? 0,
        alive: () => true,
        listen: () => {},
        close: () => {},
        forget: async () => {},
    };
};

const fakeCtx = (frames: Array<Record<string, unknown>> = [{ delta: "**Done**: deployed" }]) => {
    const streamed: ListenerMessage[] = [];
    const ctx: GatewayCtx = {
        api: unstubbed<GatewayCtx["api"]>("api", {}),
        unsent: unsentReplies({ owe: async () => {} }),
        log: { info: () => {}, warn: () => {}, error: () => {} },
        workspaceRoot: WORKSPACE_ROOT,
        daemon: {
            state: async () => ({ automations: [], connectors: [] }),
            owe: async () => {},
            dispatch: async () => {},
            dispatchStreaming: async (message, onFrame) => {
                streamed.push(message);
                for (const frame of frames) {
                    onFrame({ automationId: "a1", ...frame });
                }
                onFrame({ automationId: "a1", end: true });
            },
            failure: async () => {},
            stop: async () => ({ stopped: false }),
            status: async () => {},
            transcribe: async () => "",
            speak: async () => undefined,
        },
    };
    return { ctx, streamed };
};

const message = (over: Partial<InboundMessage> = {}): InboundMessage => ({ from: "user:509", id: "wamid.IN", timestamp: SECONDS, type: "text", text: { body: "deploy please" }, ...over });

const pageOf = (messages: InboundMessage[]): UpdatesPage => ({ agentId: "42", messages, names: new Map([["user:509", "Alex"]]), unreadable: 0, nextOffset: "9" });

test("a file with no words says what it is, and its id is what download takes", () => {
    const voice = message({ type: "audio", text: undefined, audio: { id: "m-voice", mime_type: "audio/ogg", voice: true } });
    expect(contentOf(voice)).toBe("[voice note]");
    expect(attachmentsOf(voice)).toEqual([{ name: "voice note", id: "m-voice", mimeType: "audio/ogg" }]);
    const doc = message({ type: "document", text: undefined, document: { id: "m-doc", filename: "invoice.pdf" } });
    expect(contentOf(doc)).toBe("[file: invoice.pdf]");
    expect(contentOf(message({ type: "image", text: undefined, image: { id: "m-img", caption: "look at this" } }))).toBe("look at this");
});

test("the owner's message is dispatched addressed to us, on the card's channel, and the answer goes back whole in WhatsApp's marks", async () => {
    const calls: Call[] = [];
    const connection = fakeConnection(calls);
    const { ctx, streamed } = fakeCtx();
    const listener = createAgentListener(ctx, () => new Map([[connection.slotId, connection]]));
    listener.onPage(connection, pageOf([message()]));
    await waitFor(() => expect(calls.some(({ method }) => method === "sendText")).toBe(true));
    expect(streamed[0]).toMatchObject({
        provider: "whatsapp-agent",
        channelId: "whatsapp-agent",
        id: "wamid.IN",
        author: { id: "user:509", name: "Alex" },
        content: "deploy please",
        mentioned: true,
        // Only the owner writes to their own agent: nobody to block.
        parameters: [{ name: "whatsapp-agent.sender", value: "user:509", trusted: expect.any(String) }],
        extra: { agentId: "42", messageId: "wamid.IN" },
    });
    // Read and typing at once; the answer to whoever wrote, `**bold**` made WhatsApp's `*bold*`.
    expect(calls[0]).toEqual({ method: "markRead", args: ["wamid.IN", true] });
    expect(calls.find(({ method }) => method === "sendText")?.args).toEqual(["user:509", "*Done*: deployed"]);
});

test("what came before is the next message's history, our answer marked as ours, and a quote names what it quoted", async () => {
    const calls: Call[] = [];
    const connection = fakeConnection(calls);
    const { ctx, streamed } = fakeCtx([{ delta: "on it" }]);
    const listener = createAgentListener(ctx, () => new Map([[connection.slotId, connection]]));
    listener.onPage(connection, pageOf([message()]));
    await waitFor(() => expect(calls.filter(({ method }) => method === "sendText")).toHaveLength(1));
    listener.onPage(connection, pageOf([message({ id: "wamid.NEXT", text: { body: "and the docs" }, context: { id: "wamid.out-2", from: "agent:42" } })]));
    await waitFor(() => expect(streamed).toHaveLength(2));
    expect(streamed[1]?.history).toEqual([
        { author: { id: "user:509", name: "Alex" }, content: "deploy please", timestamp: new Date(NOW).toISOString() },
        expect.objectContaining({ author: { id: "42", name: "you" }, content: "on it", self: true }),
    ]);
    expect(streamed[1]?.extra).toMatchObject({ replyTo: { id: "wamid.out-2", author: "you", text: "on it" } });
});

test("a message older than the gateway answers is kept as context, never dispatched; a reaction is neither", async () => {
    const calls: Call[] = [];
    const connection = fakeConnection(calls, { answersFrom: NOW + 1 });
    const { ctx, streamed } = fakeCtx();
    const listener = createAgentListener(ctx, () => new Map([[connection.slotId, connection]]));
    listener.onPage(connection, pageOf([message(), message({ id: "wamid.R", type: "reaction", text: undefined, reaction: { message_id: "wamid.IN", emoji: "👍" } })]));
    await Promise.resolve();
    expect(streamed).toEqual([]);
    expect(calls).toEqual([]);
});

test("a delivery between turns goes to the owner through the card it names; one that never heard from them refuses, saying why", async () => {
    const calls: Call[] = [];
    const connection = fakeConnection(calls);
    const listener = createAgentListener(fakeCtx().ctx, () => new Map([[connection.slotId, connection]]));
    await listener.deliver("whatsapp-agent", "the build passed");
    expect(calls).toEqual([{ method: "sendText", args: ["user:509", "the build passed"] }]);

    const silent = fakeConnection([], { creator: undefined });
    const unheard = createAgentListener(fakeCtx().ctx, () => new Map([[silent.slotId, silent]]));
    await expect(unheard.deliver("whatsapp-agent", "hello?")).rejects.toThrow(NO_CREATOR);
    await expect(createAgentListener(fakeCtx().ctx, () => new Map()).deliver("whatsapp-agent", "hi")).rejects.toThrow("No WhatsApp agent is connected.");
});
