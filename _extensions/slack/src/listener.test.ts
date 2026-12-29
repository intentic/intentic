import { WORKSPACE_ROOT } from "@intentic/sandbox-contract";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import type { SlackConnection } from "./client.js";
import { type GatewayCtx, type ListenerDispatchFrame, type ListenerStop, type ListenerStopAnswer, stopButtonId, unsentReplies } from "@intentic/connector-runtime";
import { STATUS_BLOCK_ID } from "./card.js";
import { ACK_DEADLINE_MS, createSlackListener, type SlackEnvelope, type SlackMessage } from "./listener.js";

const SELF = "U0BOT";

// The slice of a SlackConnection the listener touches. Everything not stubbed here would throw on use, which is
// the point: a test that starts needing more says so instead of silently passing.
const fakeConnection = (over: Record<string, unknown> = {}): SlackConnection =>
    ({
        id: "slack",
        selfUserId: SELF,
        web: {
            users: { info: async () => ({ user: { profile: { display_name: "Ada" } } }) },
            reactions: { add: async () => ({ ok: true }), remove: async () => ({ ok: true }) },
            conversations: { history: async () => ({ messages: [] }), replies: async () => ({ messages: [] }) },
            chat: { postMessage: async () => ({ ts: "9.9" }), update: async () => ({ ok: true }), postEphemeral: async () => ({ ok: true }) },
            assistant: { threads: { setStatus: async () => ({ ok: true }) } },
            ...over,
        },
    }) as unknown as SlackConnection;

// A quick answer: the turn opens, says "hi" and ends.
const QUICK_ANSWER: ListenerDispatchFrame[] = [
    { automationId: "a1", opened: { conversationId: "conv-1" } },
    { automationId: "a1", delta: "hi" },
    { automationId: "a1", end: true },
];

const fakeCtx = (
    frames: readonly ListenerDispatchFrame[] = QUICK_ANSWER,
    stopAnswer: ListenerStopAnswer = { stopped: true },
    // Holds each stream open after its frames until this settles: a turn still running.
    holding: Promise<void> = Promise.resolve(),
): { ctx: GatewayCtx; dispatched: object[]; streamed: object[]; stops: ListenerStop[] } => {
    const dispatched: object[] = [];
    const streamed: object[] = [];
    const stops: ListenerStop[] = [];
    return {
        dispatched,
        streamed,
        stops,
        ctx: {
            // The listener never reaches past its daemon client; any touch of the process api fails by name.
            api: unstubbed<GatewayCtx["api"]>("api", {}),
            unsent: unsentReplies({ owe: async () => {} }),
            log: { info: () => {}, warn: () => {}, error: () => {} },
            workspaceRoot: WORKSPACE_ROOT,
            daemon: {
                state: async () => ({ automations: [], connectors: [] }),
                owe: async () => {},
                dispatch: async (message) => void dispatched.push(message),
                dispatchStreaming: async (message, onFrame) => {
                    streamed.push(message);
                    for (const frame of frames) {
                        onFrame(frame);
                    }
                    await holding;
                },
                failure: async () => {},
                stop: async (stop) => {
                    stops.push(stop);
                    return stopAnswer;
                },
                status: async () => {},
                transcribe: async () => "",
                speak: async () => undefined,
            },
        },
    };
};

const envelope = (event: object): SlackEnvelope => ({ ack: async () => {}, type: "events_api", body: { event: event as never, team_id: "T1" } });

const messageEvent = (over: Partial<SlackMessage> = {}): SlackMessage => ({
    type: "message",
    channel: "C1",
    channel_type: "channel",
    user: "U1",
    text: "deploy is failing again",
    ts: "1755102030.001900",
    ...over,
});

// A connection that records what it posted and which reactions it put on or took off, in order.
const recordingConnection = (over: Record<string, unknown> = {}) => {
    const posted: Array<{ channel: string; thread_ts?: string; text: string; blocks?: Array<{ type: string; text?: unknown; block_id?: string }> }> = [];
    const reactions: string[] = [];
    const ephemeral: Array<{ channel: string; user: string; text: string; thread_ts?: string }> = [];
    const connection = fakeConnection({
        chat: {
            postMessage: async (args: (typeof posted)[number]) => {
                posted.push(args);
                return { ts: `9.${posted.length}` };
            },
            update: async () => ({ ok: true }),
            postEphemeral: async (args: (typeof ephemeral)[number]) => {
                ephemeral.push(args);
                return { ok: true };
            },
        },
        reactions: {
            add: async ({ name }: { name: string }) => void reactions.push(`+${name}`),
            remove: async ({ name }: { name: string }) => void reactions.push(`-${name}`),
        },
        ...over,
    });
    return { connection, posted, reactions, ephemeral };
};

// One listener over `connection`, handed `events` in order.
const listening = (ctx: GatewayCtx, connection: SlackConnection, ...events: object[]) => {
    const listener = createSlackListener(ctx, () => new Map([["app", connection]]));
    for (const event of events) {
        listener.onEvent(connection, envelope(event));
    }
    return listener;
};

test("a plain channel message dispatches unaddressed, on no thread and holding no reply stream", async () => {
    const { ctx, dispatched, streamed } = fakeCtx();
    listening(ctx, fakeConnection(), messageEvent());
    await waitFor(() => expect(dispatched).toHaveLength(1));
    expect(streamed).toEqual([]);
    expect(dispatched[0]).toEqual({
        provider: "slack",
        type: "message",
        id: "1755102030.001900",
        channelId: "C1",
        author: { id: "U1", name: "Ada" },
        content: "deploy is failing again",
        timestamp: "2025-08-13T16:20:30.001Z",
        extra: { threadTs: "1755102030.001900", teamId: "T1" },
    });
});

test("an @mention gets 👀 at once, its answer in its own thread as Markdown, and ✅ when the turn ends", async () => {
    const { ctx, streamed } = fakeCtx();
    const { connection, posted, reactions } = recordingConnection({
        // conversations.history is newest-first; the model reads oldest-first, its own posts flagged.
        conversations: { history: async () => ({ messages: [{ user: SELF, text: "second", ts: "2.0" }, { user: "U1", text: "first", ts: "1.0" }] }) },
    });
    listening(ctx, connection, messageEvent({ text: `<@${SELF}> help` }));
    await waitFor(() => expect(reactions).toEqual(["+eyes", "+white_check_mark", "-eyes"]));
    expect(streamed).toMatchObject([{ mentioned: true, thread: "1755102030.001900", history: [{ content: "first" }, { content: "second", self: true }] }]);
    expect(posted).toMatchObject([{ channel: "C1", thread_ts: "1755102030.001900", text: "hi", blocks: [{ type: "markdown", text: "hi" }] }]);
});

test("a follow-up in a thread being answered is heard without a mention, before anything was posted there", async () => {
    // The first turn opens and never ends inside this test, so nothing has been posted in the thread yet.
    const { ctx, streamed } = fakeCtx([{ automationId: "a1", opened: { conversationId: "conv-1" } }]);
    const { connection } = recordingConnection();
    const listener = listening(ctx, connection, messageEvent({ text: `<@${SELF}> fix the login redirect` }));
    await waitFor(() => expect(streamed).toHaveLength(1));
    listener.onEvent(connection, envelope(messageEvent({ ts: "1755102031.000100", thread_ts: "1755102030.001900", user: "U2", text: "also the docs" })));
    await waitFor(() => expect(streamed).toHaveLength(2));
    expect(streamed[1]).toMatchObject({ mentioned: true, thread: "1755102030.001900" });
});

test("after a restart our earlier posts in a thread say it is ours, a status card included, which the model's history leaves out", async () => {
    const { ctx, streamed } = fakeCtx();
    const card = { user: SELF, text: "✅ Done · 12s", ts: "1.1", blocks: [{ block_id: STATUS_BLOCK_ID }] };
    const { connection } = recordingConnection({ conversations: { replies: async () => ({ messages: [{ user: "U1", text: "look at this", ts: "1.0" }, card] }) } });
    listening(ctx, connection, messageEvent({ thread_ts: "1.0", text: "thanks, one more" }));
    await waitFor(() => expect(streamed).toHaveLength(1));
    expect(streamed[0]).toMatchObject({ mentioned: true, thread: "1.0", history: [{ author: { id: "U1" }, content: "look at this" }] });
});

test("Stop on a status card asks the daemon as the person who pressed it, and tells only them how it went", async () => {
    const { ctx, stops } = fakeCtx(QUICK_ANSWER, { stopped: false, reason: "Only the people this automation answers can stop it." });
    const { connection, ephemeral } = recordingConnection();
    listening(ctx, connection).onEvent(connection, {
        ack: async () => {},
        type: "interactive",
        body: {
            type: "block_actions",
            user: { id: "U7" },
            channel: { id: "C1" },
            message: { ts: "9.1", thread_ts: "1755102030.001900" },
            actions: [{ action_id: stopButtonId("conv-42") }],
        },
    });
    await waitFor(() => expect(ephemeral).toHaveLength(1));
    expect(stops).toEqual([{ conversationId: "conv-42", author: { id: "U7", name: "Ada" } }]);
    expect(ephemeral[0]).toEqual({ channel: "C1", user: "U7", thread_ts: "1755102030.001900", text: "Only the people this automation answers can stop it." });
});

test("our own posts, channel bookkeeping and a second delivery of one message wake nothing; a DM is always for us", async () => {
    const { ctx, dispatched, streamed } = fakeCtx();
    const bookkeeping = ["channel_join", "message_changed", "channel_topic", "message_deleted"].map((subtype) => messageEvent({ subtype, ts: `1${subtype.length}.0` }));
    // Slack's message + app_mention double delivery of one human message.
    listening(ctx, fakeConnection(), messageEvent({ user: SELF, ts: "1.0" }), ...bookkeeping, messageEvent(), { ...messageEvent(), type: "app_mention" }, messageEvent({ channel_type: "im", ts: "9.0" }));
    // The DM came last, so everything before it was already judged.
    await waitFor(() => expect(streamed).toHaveLength(1));
    expect(streamed[0]).toMatchObject({ id: "9.0", mentioned: true });
    expect(dispatched).toMatchObject([{ id: "1755102030.001900" }]);
});

test("a reaction dispatches with the message it points at as its content", async () => {
    const { ctx, dispatched } = fakeCtx();
    const connection = fakeConnection({ conversations: { history: async () => ({ messages: [{ user: "U1", text: "please handle this", ts: "5.0" }] }) } });
    listening(ctx, connection, { type: "reaction_added", user: "U2", reaction: "robot_face", item: { type: "message", channel: "C1", ts: "5.0" }, event_ts: "6.0" });
    await waitFor(() => expect(dispatched).toHaveLength(1));
    expect(dispatched[0]).toMatchObject({ type: "reaction_added", channelId: "C1", content: "please handle this", extra: { reaction: "robot_face", messageTs: "5.0" } });
});

test("a file reaches the agent by its id, one Slack sends with nothing else included, and words are said for a message that has none", async () => {
    const { ctx, streamed } = fakeCtx();
    const clip = { id: "F1", name: "audio_message.m4a", mimetype: "audio/mp4", url_private: "https://files.slack.com/files-pri/T1-F1/audio_message.m4a" };
    // What an event carries of a file from a Slack Connect channel.
    const unnamed = { id: "F2", mode: "file_access", file_access: "check_file_info", created: 0, timestamp: 0, user: "" };
    const direct = { channel_type: "im", subtype: "file_share" };
    listening(ctx, fakeConnection(), messageEvent({ ...direct, text: "", files: [clip, unnamed] }), messageEvent({ ...direct, ts: "1755102031.000100", text: "what does it say?", files: [clip] }));
    await waitFor(() => expect(streamed).toHaveLength(2));
    const opened = { name: "audio_message.m4a", id: "F1", mimeType: "audio/mp4", url: clip.url_private };
    expect(streamed).toMatchObject([
        { content: "[file: audio_message.m4a] [file: unnamed]", extra: { attachments: [opened, { id: "F2" }] } },
        { content: "what does it say?", extra: { attachments: [opened] } },
    ]);
});

test("a question asked below a file finds it in the thread's history, by its name and id", async () => {
    const { ctx, streamed } = fakeCtx();
    const files = [{ id: "F7", name: "q3.pdf", mimetype: "application/pdf" }];
    const earlier = [
        { user: "U1", text: "the numbers", ts: "1.0", files },
        { user: "U1", text: "", ts: "1.1", files },
    ];
    const { connection } = recordingConnection({ conversations: { replies: async () => ({ messages: earlier }) } });
    listening(ctx, connection, messageEvent({ thread_ts: "1.0", text: `<@${SELF}> sum these up` }));
    await waitFor(() => expect(streamed).toHaveLength(1));
    expect(streamed[0]).toMatchObject({ history: [{ content: "the numbers\n[file: q3.pdf, id F7]" }, { content: "[file: q3.pdf, id F7]" }] });
});

test("a reaction on a file brings the file along", async () => {
    const { ctx, dispatched } = fakeCtx();
    const connection = fakeConnection({ conversations: { history: async () => ({ messages: [{ user: "U1", text: "", ts: "5.0", files: [{ id: "F7", name: "q3.pdf" }] }] }) } });
    listening(ctx, connection, { type: "reaction_added", user: "U2", reaction: "inbox_tray", item: { type: "message", channel: "C1", ts: "5.0" }, event_ts: "6.0" });
    await waitFor(() => expect(dispatched).toHaveLength(1));
    expect(dispatched[0]).toMatchObject({ content: "[file: q3.pdf]", extra: { reaction: "inbox_tray", attachments: [{ name: "q3.pdf", id: "F7" }] } });
});

test("⏹️ on a request whose turn is running stops it as the person who reacted, and wakes no automation", async () => {
    // The turn opens and its stream stays open, so it is still running when the reaction lands.
    const running = Promise.withResolvers<void>();
    const { ctx, stops, streamed, dispatched } = fakeCtx([{ automationId: "a1", opened: { conversationId: "conv-7" } }], { stopped: true }, running.promise);
    const { connection, ephemeral } = recordingConnection();
    const listener = listening(ctx, connection, messageEvent({ text: `<@${SELF}> rebuild the docs` }));
    await waitFor(() => expect(streamed).toHaveLength(1));
    listener.onEvent(
        connection,
        envelope({ type: "reaction_added", user: "U2", reaction: "black_square_for_stop", item: { type: "message", channel: "C1", ts: "1755102030.001900" }, event_ts: "9.0" }),
    );
    await waitFor(() => expect(ephemeral).toEqual([{ channel: "C1", user: "U2", thread_ts: "1755102030.001900", text: "Stopping it now." }]));
    expect(stops).toEqual([{ conversationId: "conv-7", author: { id: "U2", name: "Ada" } }]);
    expect(dispatched).toEqual([]);
    running.resolve();
});

// Slack hears a message once its envelope is acked: an event is acked only once the gateway has kept what it carries
// (its spool, or the daemon's inbox), so a gateway that dies first is sent it again, and every other envelope at once.

// An envelope that records when it was acked.
const ackedEnvelope = (event: object, type = "events_api") => {
    let acks = 0;
    const received: SlackEnvelope = {
        ack: async () => {
            acks += 1;
        },
        type,
        // SAFETY: the listener narrows the event by its own `type`, as it does Slack's; the fixtures carry those shapes.
        body: { event: event as never, team_id: "T1" },
    };
    return { received, acks: () => acks };
};

test("a message is acked once the daemon client says it is kept, not before, and only once", async () => {
    const base = fakeCtx();
    const kept = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    let onKept: (() => void) | undefined;
    const ctx: GatewayCtx = {
        ...base.ctx,
        daemon: {
            ...base.ctx.daemon,
            dispatchStreaming: async (_message, _onFrame, options) => {
                onKept = options?.onKept;
                kept.resolve();
                await finished.promise;
            },
        },
    };
    const connection = fakeConnection();
    const { received, acks } = ackedEnvelope(messageEvent({ text: `<@${SELF}> help` }));
    listening(ctx, connection).onEvent(connection, received);
    await kept.promise;
    expect(acks()).toBe(0);
    onKept?.();
    expect(acks()).toBe(1);
    // The turn ending later acks nothing more.
    finished.resolve();
    await waitFor(() => expect(acks()).toBe(1));
});

test("an envelope nothing wakes on is acked as soon as it is handled", async () => {
    const connection = fakeConnection();
    const ours = ackedEnvelope(messageEvent({ user: SELF }));
    const unknown = ackedEnvelope({}, "hello");
    const listener = listening(fakeCtx().ctx, connection);
    listener.onEvent(connection, ours.received);
    listener.onEvent(connection, unknown.received);
    await waitFor(() => expect([ours.acks(), unknown.acks()]).toEqual([1, 1]));
});

test("an event whose keeping outlasts Slack's patience is acked by the deadline anyway", async () => {
    jest.useFakeTimers();
    try {
        const base = fakeCtx();
        const ctx: GatewayCtx = { ...base.ctx, daemon: { ...base.ctx.daemon, dispatch: () => new Promise<void>(() => {}) } };
        const connection = fakeConnection();
        const { received, acks } = ackedEnvelope(messageEvent());
        listening(ctx, connection).onEvent(connection, received);
        expect(acks()).toBe(0);
        jest.advanceTimersByTime(ACK_DEADLINE_MS);
        expect(acks()).toBe(1);
    } finally {
        jest.useRealTimers();
    }
});
