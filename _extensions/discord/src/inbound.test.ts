import { type IncomingMessage, routeOf, threadNameOf } from "./inbound.js";

const ours = { botIds: new Set(["111"]), joined: (id: string) => id === "joined" };

const heard = (over: Partial<IncomingMessage>): IncomingMessage => ({
    id: "m1",
    channelId: "c1",
    content: "<@111> fix the login",
    authorName: "alice",
    mentionsUs: true,
    channel: { kind: "threadable" },
    ...over,
});

const thread = (id: string, ownerId: string) => heard({ channelId: id, mentionsUs: false, channel: { kind: "thread", parentId: "c1", ownerId } });

test.each([
    [
        "a mention in a channel opens a thread carrying the message's id",
        heard({}),
        { addressed: true, channelId: "c1", thread: "m1", room: "c1", opens: { parentId: "c1", messageId: "m1", name: "fix the login" } },
    ],
    ["a channel message that does not mention us is not for us", heard({ mentionsUs: false }), { addressed: false, channelId: "c1", room: "c1" }],
    ["a thread we opened needs no mention, and filters by its channel", thread("t1", "111"), { addressed: true, channelId: "c1", thread: "t1", room: "t1" }],
    ["so does one we answered in", thread("joined", "someone"), { addressed: true, channelId: "c1", thread: "joined", room: "joined" }],
    ["but not anyone else's", thread("t2", "someone"), { addressed: false, channelId: "c1", thread: "t2", room: "t2" }],
    ["a direct message is always for us", heard({ mentionsUs: false, channel: { kind: "dm" } }), { addressed: true, channelId: "c1", room: "c1" }],
    ["a mention where no thread can open is answered where it was said", heard({ channel: { kind: "other" } }), { addressed: true, channelId: "c1", room: "c1" }],
])("%s", (_, message, route) => {
    expect(routeOf(message, ours)).toEqual(route);
});

test("a thread's name is the message's first readable line, cut at a word, or the asker when nothing readable is left", () => {
    expect(threadNameOf("<@123> **fix** the `build`\nmore detail", "alice")).toBe("fix the build");
    expect(threadNameOf("<@123> <:party:999>", "alice")).toBe("Request from alice");
    expect(threadNameOf(`<@1> ${"word ".repeat(40)}`, "alice")).toBe(`${"word ".repeat(16).trim()}…`);
});
