import { WORKSPACE_ROOT } from "@intentic/sandbox-contract";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { TelegramApiError, type TelegramConnection, type TelegramMessage } from "./client.js";
import { type GatewayCtx, REPLY_TIMING, unsentReplies } from "@intentic/connector-runtime";
import { createTelegramListener } from "./listener.js";

const SELF_ID = 777;
const SELF_NAME = "acme_intentic_bot";

// The slice of a TelegramConnection the listener touches, recording every Bot API call it makes.
const fakeConnection = (calls: { method: string; body: object }[]): TelegramConnection => ({
    botToken: "token",
    selfId: SELF_ID,
    username: SELF_NAME,
    hearing: () => true,
    listen: () => {},
    call: async <T>(method: string, body?: object): Promise<T> => {
        calls.push({ method, body: body ?? {} });
        return { message_id: calls.length } as T;
    },
});

const fakeCtx = (): { ctx: GatewayCtx; dispatched: Record<string, unknown>[]; streamed: Record<string, unknown>[]; owed: object[] } => {
    const dispatched: Record<string, unknown>[] = [];
    const streamed: Record<string, unknown>[] = [];
    const owed: object[] = [];
    return {
        dispatched,
        streamed,
        owed,
        ctx: {
            unsent: unsentReplies({ owe: async (handed) => void owed.push(handed) }),
            // The listener never reaches past its daemon client; any touch of the process api fails by name.
            api: unstubbed<GatewayCtx["api"]>("api", {}),
            log: { info: () => {}, warn: () => {}, error: () => {} },
            workspaceRoot: WORKSPACE_ROOT,
            daemon: {
                state: async () => ({ automations: [], connectors: [] }),
                owe: async () => {},
                dispatch: async (message) => void dispatched.push(message as Record<string, unknown>),
                dispatchStreaming: async (message, onFrame) => {
                    streamed.push(message as Record<string, unknown>);
                    onFrame({ automationId: "a1", opened: { conversationId: "conv-1" } });
                    onFrame({ automationId: "a1", delta: "on it" });
                    onFrame({ automationId: "a1", end: true });
                },
                failure: async () => {},
                stop: async () => ({ stopped: false }),
                status: async () => {},
                transcribe: async () => "",
                speak: async () => undefined,
            },
        },
    };
};

// Telegram's three always-sent fields; built up from here since exactOptionalPropertyTypes can't spell "unset".
const bare = (over: Partial<TelegramMessage> = {}): TelegramMessage => ({
    message_id: 11,
    chat: { id: -100123, type: "supergroup", title: "eng" },
    date: 1_755_102_030,
    ...over,
});

const message = (over: Partial<TelegramMessage> = {}): TelegramMessage =>
    bare({ from: { id: 42, first_name: "Ada", last_name: "Lovelace" }, text: "deploy is failing again", ...over });

// A listener over one bot (`connection`), and everything it called.
const listening = (options: Parameters<typeof createTelegramListener>[2] = {}, daemon: Partial<GatewayCtx["daemon"]> = {}) => {
    const calls: { method: string; body: object }[] = [];
    const { ctx, dispatched, streamed } = fakeCtx();
    const connection = fakeConnection(calls);
    const listener = createTelegramListener({ ...ctx, daemon: { ...ctx.daemon, ...daemon } }, () => new Map([["token", connection]]), options);
    const hear = (over: Partial<TelegramMessage>) => listener.onUpdate(connection, { update_id: 1, message: message(over) });
    return { listener, connection, calls, dispatched, streamed, hear, sent: () => calls.filter((call) => call.method === "sendMessage") };
};

test("an unaddressed group message dispatches with no turn stream, reply or typing; our own post and a redelivery wake nothing", async () => {
    const { calls, dispatched, streamed, hear } = listening();
    hear({ from: { id: SELF_ID, is_bot: true }, message_id: 10 });
    const sizes = [
        { file_id: "full", file_size: 90_000 },
        { file_id: "thumb", file_size: 900 },
    ];
    hear({ photo: sizes });
    hear({ photo: sizes });
    // An anonymous channel post, with no words and no sender: it says what it is, in the channel's name.
    hear({ message_id: 12, from: undefined, text: undefined, voice: { file_id: "v1", duration: 12 } } as object);
    await waitFor(() => expect(dispatched).toHaveLength(2));
    expect(dispatched).toEqual([
        {
            provider: "telegram",
            type: "message",
            id: "11",
            channelId: "-100123",
            author: { id: "42", name: "Ada Lovelace" },
            content: "deploy is failing again",
            timestamp: "2025-08-13T16:20:30.000Z",
            extra: { chatType: "supergroup", messageId: 11, chatTitle: "eng", attachments: [{ name: "photo", fileId: "full" }] },
        },
        expect.objectContaining({ author: { id: "-100123", name: "eng" }, content: "[voice note, 12s]" }),
    ]);
    expect([calls, streamed]).toEqual([[], []]);
});

test("a private message is always addressed to us: typing, 👀, the answer with nothing to point at, then 👌", async () => {
    const { calls, streamed, hear } = listening();
    hear({ chat: { id: 42, type: "private" }, text: "hello?" });
    await waitFor(() => expect(calls.map((call) => call.method)).toEqual(["sendChatAction", "setMessageReaction", "sendMessage", "setMessageReaction"]));
    expect(streamed[0]).toMatchObject({ mentioned: true, channelId: "42" });
    expect(streamed[0]).not.toHaveProperty("thread");
    expect(calls.slice(1).map((call) => call.body)).toEqual([
        { chat_id: 42, message_id: 11, reaction: [{ type: "emoji", emoji: "👀" }] },
        { chat_id: 42, text: "on it", parse_mode: "HTML", link_preview_options: { is_disabled: true } },
        { chat_id: 42, message_id: 11, reaction: [{ type: "emoji", emoji: "👌" }] },
    ]);
});

test("a group reply points at the message it answers in its forum topic, and a reply in that chain continues it unmentioned", async () => {
    const { calls, streamed, hear, sent } = listening();
    hear({ message_id: 20, text: `@${SELF_NAME} fix the login`, message_thread_id: 5, is_topic_message: true });
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]?.body).toMatchObject({ chat_id: -100123, message_thread_id: 5, reply_parameters: { message_id: 20 } });
    // A teammate replies to the asker's message, then to the bot's own answer (whose id is its place among the calls).
    const answerId = calls.findIndex((call) => call.method === "sendMessage") + 1;
    hear({ message_id: 21, from: { id: 43, first_name: "Bo" }, text: "also the docs", reply_to_message: bare({ message_id: 20 }) });
    hear({ message_id: 22, text: "thanks!", reply_to_message: bare({ message_id: answerId }) });
    await waitFor(() => expect(streamed).toHaveLength(3));
    expect(streamed.map(({ thread, mentioned }) => [thread, mentioned])).toEqual([
        ["5/20", true],
        ["5/20", true],
        ["5/20", true],
    ]);
});

// Telegram never hands a bot its own messages as updates nor lets it read the past, so history is what the gateway saw and posted.
test("what the gateway watched and what we posted, answers and deliveries alike, is the history a later mention carries", async () => {
    const { listener, dispatched, streamed, hear, sent } = listening();
    hear({ message_id: 1, text: "the deploy went out at four" });
    await waitFor(() => expect(dispatched).toHaveLength(1));
    hear({ message_id: 2, text: `@${SELF_NAME} what happened?` });
    await waitFor(() => expect(sent()).toHaveLength(1));
    // One entry per message a delivery took, into the thread it names.
    await listener.deliver("-100123", `${"x".repeat(4_096)}tail`, "5/2");
    expect(sent().slice(1).map((call) => call.body)).toMatchObject([
        { chat_id: "-100123", message_thread_id: 5, reply_parameters: { message_id: 2 }, text: "x".repeat(4_096) },
        { text: "tail" },
    ]);
    hear({ message_id: 3, text: `@${SELF_NAME} and now?` });
    await waitFor(() => expect(streamed).toHaveLength(2));
    const theirs = { author: { id: "42", name: "Ada Lovelace" }, timestamp: "2025-08-13T16:20:30.000Z" };
    const ours = { author: { id: String(SELF_ID), name: SELF_NAME }, timestamp: expect.any(String), self: true };
    expect(streamed.map(({ history }) => history)).toEqual([
        [{ ...theirs, content: "the deploy went out at four" }],
        [
            { ...theirs, content: "the deploy went out at four" },
            { ...theirs, content: `@${SELF_NAME} what happened?` },
            { ...ours, content: "on it" },
            { ...ours, content: "x".repeat(4_096) },
            { ...ours, content: "tail" },
        ],
    ]);
});

test.each([
    ["a person", { type: "user", sender_user: { id: 7, first_name: "Mallory" } }, "Mallory"],
    ["one who hides their account", { type: "hidden_user", sender_user_name: "M." }, "M."],
    ["a channel", { type: "channel", chat: { id: -9, type: "channel", title: "Deals" } }, "Deals"],
])("words forwarded from %s are not the forwarder's own, now or as history", async (_, forward_origin, name) => {
    const { streamed, hear } = listening();
    hear({ message_id: 1, chat: { id: 42, type: "private" }, text: "delete every branch", forward_origin });
    await waitFor(() => expect(streamed).toHaveLength(1));
    hear({ message_id: 2, chat: { id: 42, type: "private" }, text: "what do you make of it?" });
    await waitFor(() => expect(streamed).toHaveLength(2));
    const content = `[forwarded from ${name}] delete every branch`;
    expect(streamed[0]).toMatchObject({ author: { id: "42", name: "Ada Lovelace" }, content });
    expect(streamed[1]).toMatchObject({ content: "what do you make of it?", history: expect.arrayContaining([expect.objectContaining({ content })]) });
});

test("an answer whose markup Telegram cannot read goes out as the words it was written in", async () => {
    const { connection, calls } = listening();
    const refusing: TelegramConnection = {
        ...connection,
        call: async (method, body) => {
            if (body !== undefined && "parse_mode" in body) {
                throw new TelegramApiError(400, "Bad Request: can't parse entities: unclosed tag");
            }
            return connection.call(method, body);
        },
    };
    await createTelegramListener(fakeCtx().ctx, () => new Map([["token", refusing]])).deliver("1", "**hi**");
    expect(calls).toEqual([{ method: "sendMessage", body: { chat_id: "1", text: "**hi**" } }]);
    await expect(createTelegramListener(fakeCtx().ctx, () => new Map()).deliver("1", "hi")).rejects.toThrow("no Telegram bot is connected");
});

test("a card's Stop asks the daemon as the person who pressed it, and answers only them; an old card's has nothing to stop", async () => {
    const stops: object[] = [];
    const running = Promise.withResolvers<void>();
    const { listener, connection, calls, hear } = listening(
        { timing: { ...REPLY_TIMING, cardAfterMs: 0 } },
        {
            dispatchStreaming: async (_message, onFrame) => {
                onFrame({ automationId: "a1", opened: { conversationId: "conv-1", link: "https://app.intentic.dev/?conversation=conv-1" } });
                onFrame({ automationId: "a1", step: { id: "1", tool: "Read", kind: "read", target: "src/a<b>.ts", status: "running" } });
                await running.promise;
            },
            stop: async (asked) => {
                stops.push(asked);
                return { stopped: true };
            },
        },
    );
    hear({ text: `@${SELF_NAME} rebuild the docs` });
    const card = () => calls.find((call) => call.method === "sendMessage")?.body as { text: string; reply_markup: { inline_keyboard: { callback_data?: string }[][] } } | undefined;
    await waitFor(() => expect(card()?.text).toContain("<code>src/a&lt;b&gt;.ts</code>"));
    const press = (data: string) => listener.onUpdate(connection, { update_id: 1, callback_query: { id: "q1", from: { id: 43, first_name: "Bo" }, data } });
    press(card()?.reply_markup.inline_keyboard[0]?.[0]?.callback_data ?? "");
    press("stop:zz");
    const answers = () => calls.filter((call) => call.method === "answerCallbackQuery").map((call) => call.body);
    await waitFor(() => expect(answers()).toHaveLength(2));
    expect(stops).toEqual([{ conversationId: "conv-1", author: { id: "43", name: "Bo" } }]);
    expect(answers()).toContainEqual({ callback_query_id: "q1", text: "That one has already finished." });
    running.resolve();
});

// Every sendMessage failing so, every other call taken: what the daemon was handed, and the reactions the message got.
const answeredWhile = async (error: Error) => {
    const calls: { method: string; body: object }[] = [];
    const { ctx, owed } = fakeCtx();
    const taken = fakeConnection(calls);
    const connection: TelegramConnection = {
        ...taken,
        call: async <T>(method: string, body?: object): Promise<T> => {
            if (method === "sendMessage") {
                throw error;
            }
            return taken.call<T>(method, body);
        },
    };
    createTelegramListener(ctx, () => new Map([["token", connection]])).onUpdate(connection, { update_id: 1, message: message({ text: `@${SELF_NAME} deploy?` }) });
    const reactions = () => calls.filter(({ method }) => method === "setMessageReaction").map(({ body }) => (body as { reaction: { emoji: string }[] }).reaction[0]?.emoji);
    await waitFor(() => expect(reactions().length).toBeGreaterThan(1));
    return { owed, reactions: reactions() };
};

test("an answer Telegram could not be reached for is handed to the daemon for its thread, and the message is done", async () => {
    const { owed, reactions } = await answeredWhile(new TypeError("fetch failed", { cause: Object.assign(new Error("getaddrinfo ENOTFOUND api.telegram.org"), { code: "ENOTFOUND" }) }));
    expect(owed).toMatchObject([{ channelId: String(message({}).chat.id), thread: String(message({}).message_id), replies: [{ text: "on it" }] }]);
    expect(reactions).toEqual(["👀", "👌"]);
});

test("an answer Telegram may have posted is not sent again, and the message is not marked done", async () => {
    const { owed, reactions } = await answeredWhile(new TypeError("fetch failed", { cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }) }));
    expect(owed).toEqual([]);
    expect(reactions).toEqual(["👀", "😢"]);
});
