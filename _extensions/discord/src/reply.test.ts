import { type ListenerDispatchFrame, type Logger, REPLY_TIMING, runRegistry, unsentReplies } from "@intentic/connector-runtime";
import { waitFor } from "@intentic/testing/bun";
import type { RequestData, RouteLike } from "discord.js";
import type { DiscordRest, MessageBody } from "./discord-rest.js";
import { routeOf } from "./inbound.js";
import { createMessageReply } from "./reply.js";

// What a reply looks like in Discord, against a recording fake of its REST; when each thing happens is the shared chat
// reply's (connector-runtime/chat-reply.test.ts).

const fakeDiscord = (threadsRefused = false) => {
    const calls: { readonly line: string; readonly body: MessageBody }[] = [];
    let posted = 0;
    const record = (method: string) => async (route: RouteLike, data?: RequestData) => {
        const line = `${method} ${decodeURIComponent(route)}`;
        // SAFETY: every body a reply sends is a plain message object.
        calls.push({ line, body: (data?.body ?? {}) as MessageBody });
        if (line.endsWith("/threads")) {
            if (threadsRefused) {
                throw new Error("Missing Permissions");
            }
            // Discord gives a thread started from a message that message's id.
            return { id: route.split("/")[4] };
        }
        posted += 1;
        return { id: `p${posted}` };
    };
    // SAFETY: a reply reads only the id of what it created.
    const rest = { get: record("GET"), post: record("POST"), patch: record("PATCH"), put: record("PUT"), delete: record("DELETE") } as DiscordRest;
    return { rest, calls, lines: () => calls.map(({ line }) => line).filter((line) => !line.endsWith("/typing")) };
};

const mention = routeOf(
    { id: "m1", channelId: "c1", content: "<@bot> fix the login redirect", authorName: "alice", mentionsUs: true, channel: { kind: "threadable" } },
    { botIds: new Set(["bot"]), joined: () => false },
);
const quiet: Logger = { info: () => {}, warn: () => {}, error: () => {} };

const replyTo = (discord: ReturnType<typeof fakeDiscord>, joined: string[] = []) => {
    const reply = createMessageReply(
        { rest: discord.rest, unsent: unsentReplies({ owe: async () => {} }), log: quiet, detail: "steps", registry: runRegistry(), joined: (id) => joined.push(id), timing: { ...REPLY_TIMING, cardAfterMs: 0, editEveryMs: 0 } },
        { messageId: "m1", channelId: "c1", authorId: "u1", route: mention },
    );
    return { settle: reply.settle, frame: (over: Partial<ListenerDispatchFrame>) => reply.frame({ automationId: "a", ...over }) };
};

test("a mention opens a thread with the asker in it, and the card, its edits and the reply all land there, pinging nobody", async () => {
    const discord = fakeDiscord();
    const joined: string[] = [];
    const reply = replyTo(discord, joined);
    reply.frame({ opened: { conversationId: "conv-1", link: "https://app.intentic.dev/?conversation=conv-1" } });
    reply.frame({ step: { id: "t1", tool: "Read", kind: "read", target: "src/`auth`.ts", status: "running" } });
    await waitFor(() => expect(discord.lines()).toContain("POST /channels/m1/messages"));
    reply.frame({ delta: "Fixed @everyone." });
    reply.frame({ end: true });
    await reply.settle();

    const lines = discord.lines();
    expect(lines.indexOf("POST /channels/c1/messages/m1/threads")).toBeLessThan(lines.indexOf("POST /channels/m1/messages"));
    expect(lines).toContain("PUT /channels/m1/thread-members/u1");
    expect(lines.some((line) => line.startsWith("PATCH /channels/m1/messages/"))).toBe(true);
    expect(lines).not.toContain("POST /channels/c1/messages");
    expect(joined).toEqual(["m1"]);
    const [card, answer] = discord.calls.filter(({ line }) => line === "POST /channels/m1/messages").map(({ body }) => body);
    // A backtick in what a step touched cannot close the inline code around it.
    expect(card).toMatchObject({ embeds: [{ description: expect.stringContaining("`src/ˋauthˋ.ts`") }] });
    expect(answer).toEqual({ content: "Fixed @everyone.", allowed_mentions: { parse: [] } });
    expect(lines.filter((line) => line.includes("/reactions/"))).toEqual([
        "PUT /channels/c1/messages/m1/reactions/👀/@me",
        "PUT /channels/c1/messages/m1/reactions/✅/@me",
        "DELETE /channels/c1/messages/m1/reactions/👀/@me",
    ]);
});

test("a message nothing answered opens no thread", async () => {
    const discord = fakeDiscord();
    await replyTo(discord).settle();
    expect(discord.lines()).toEqual(["PUT /channels/c1/messages/m1/reactions/👀/@me", "DELETE /channels/c1/messages/m1/reactions/👀/@me"]);
});

test("where no thread can be opened, the answer goes into the channel, quoting the message it answers", async () => {
    const discord = fakeDiscord(true);
    const reply = replyTo(discord);
    reply.frame({ delta: "Done." });
    reply.frame({ end: true });
    await reply.settle();
    const post = discord.calls.find(({ line }) => line === "POST /channels/c1/messages");
    expect(post?.body).toMatchObject({ content: "Done.", message_reference: { message_id: "m1" } });
});
