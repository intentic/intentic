import { S2sContactSchema, S2sFollowSchema, S2sFollowsSchema, type S2sGrantsInput, S2sMessageSendOutcomeSchema, S2sThreadSchema } from "@intentic/sandbox-contract/schemas/s2s";
import type { Caller } from "../../auth/auth.js";
import { turnProof } from "../../seams/workload-stamp.js";
import type { ChatDoors } from "../chats/chat-doors.js";
import { type S2sDaemon, s2sDaemon, until } from "../s2s.testing.js";

// CHATS OF TWO SANDBOXES TALKING, over HTTP: a chat that wrote to a contact hears its answers and a chat can be written to by
// name; others follow a contact or one of its threads, set by their own turns or by a person, and each hears a message once;
// the message says who had it. A person's own words are answered to that person, and no chat starts for them.

const OWNER = "owner@acme.test";
const VIC = "vic@acme.test";
const roster = { [OWNER]: { email: OWNER, tier: "owner" }, [VIC]: { email: VIC, tier: "viewer" } } satisfies Record<string, Caller>;

let open: S2sDaemon[] = [];
afterEach(async () => {
    await Promise.all(open.map((made) => made.close()));
    open = [];
});

interface Told {
    readonly chat: string;
    readonly text: string;
}

// A sandbox whose chats take what is said into them and remember it; `held` lists those that are no longer there.
const daemon = async (name: string, chats: readonly string[]) => {
    const told: Told[] = [];
    const here = new Set(chats);
    const doors: ChatDoors = {
        refusal: async (_contact, chat, _as, wrote) => ((await wrote()) ? undefined : `${chat} is none of them`),
        mayHear: async (_contact, chat) => chat !== "strangers",
        shownTo: (_person, chat) => here.has(chat),
        standing: (chat) => (here.has(chat) ? "open" : "gone"),
        say: async (_contact, chat, text) => {
            told.push({ chat, text });
            return { how: "started" };
        },
    };
    const made = await s2sDaemon(name, { roster, chats: doors });
    open.push(made);
    return { ...made, http: made.http, s2s: made.s2s, told, here };
};
type Side = Awaited<ReturnType<typeof daemon>>;

const as = (chat: string) => ({ "x-intentic-conversation": chat, "x-intentic-turn-proof": turnProof(chat) });

// A asks B, B's owner accepts: each side's contact id for the other.
const met = async (a: Side, b: Side, grants: S2sGrantsInput = {}): Promise<{ readonly b: string; readonly a: string }> => {
    const added = S2sContactSchema.parse((await a.http(OWNER, "POST", "/s2s/contacts", { address: b.host, grants })).body);
    await until("b files the request", async () => (await b.s2s.contacts.list()).length === 1);
    const [request] = await b.s2s.contacts.list();
    await b.http(OWNER, "POST", `/s2s/contacts/${request?.id ?? ""}/accept`, { grants: {} });
    await until("a hears the accept", async () => (await a.s2s.contacts.get(added.id))?.state === "accepted");
    return { b: added.id, a: request?.id ?? "" };
};

const send = async (from: Side, chat: string | undefined, body: object) => {
    const answer = await from.http(chat === undefined ? OWNER : undefined, "POST", "/s2s/messages", body, chat === undefined ? {} : as(chat));
    expect(answer.status).toBe(200);
    return S2sMessageSendOutcomeSchema.parse(answer.body);
};

// The one thread a side holds, as its owner reads it.
const threadOn = async (side: Side) => {
    const [thread] = await side.s2s.threads.list();
    return S2sThreadSchema.parse((await side.http(OWNER, "GET", `/s2s/threads/${thread?.id ?? ""}`)).body);
};

test("an answer is said into the chat that asked, on both sides, and each message says which chat sent it and which heard it", async () => {
    const [a, b] = await Promise.all([daemon("a", ["alpaca"]), daemon("b", ["tulip"])]);
    const contact = await met(a, b);
    await send(a, "alpaca", { to: contact.b, text: "Which build is live?" });
    await until("b files the question", async () => (await b.s2s.threads.list()).length === 1);
    expect(b.told).toEqual([]);

    const { thread } = await threadOn(b);
    await send(b, "tulip", { to: contact.a, thread: thread.id, text: "The one from noon." });
    await until("the chat that asked hears it", () => a.told.length === 1);
    expect(a.told[0]).toEqual({ chat: "alpaca", text: expect.stringContaining("It answers what this conversation wrote in that thread. Its conversation `tulip` over there sent it.") });
    await until("the message says so", async () => (await threadOn(a)).messages.at(-1)?.heardBy !== undefined);
    expect((await threadOn(a)).messages.at(-1)).toMatchObject({ text: "The one from noon.", fromChat: "tulip", heardBy: [{ chat: "alpaca", why: "answers", how: "started" }] });

    await send(a, "alpaca", { to: contact.b, thread: (await threadOn(a)).thread.id, text: "Thanks." });
    await until("the chat that answered hears the next", () => b.told.length === 1);
    expect(b.told[0]?.chat).toBe("tulip");
});

test("a chat is written to by name, in a thread of its own, and one that never wrote is refused in words", async () => {
    const [a, b] = await Promise.all([daemon("a", ["alpaca"]), daemon("b", ["tulip"])]);
    const contact = await met(a, b);
    await send(b, "tulip", { to: contact.a, text: "I am the one on the build." });
    await until("a files it", async () => (await a.s2s.threads.list()).length === 1);

    await send(a, "alpaca", { to: contact.b, chat: "tulip", text: "A new thing for you." });
    await until("that chat hears it", () => b.told.length === 1);
    expect(b.told[0]).toEqual({ chat: "tulip", text: expect.stringContaining("It was sent to this conversation by name. Its conversation `alpaca` over there sent it.") });

    const refused = await send(a, "alpaca", { to: contact.b, chat: "moon", text: "And you?" });
    expect(refused).toMatchObject({ state: "queued", first: { state: "undelivered", reason: expect.stringContaining("moon is none of them") } });
    expect(b.told).toHaveLength(1);
});

test("chats that follow a contact hear every message of its once, told what each follows it for and who else was", async () => {
    const [a, b] = await Promise.all([daemon("a", ["alpaca", "moon", "fern"]), daemon("b", ["tulip"])]);
    const contact = await met(a, b);
    // A turn follows with its own chat alone; a person, with any they are shown.
    const mine = await a.http(undefined, "POST", "/s2s/follows", { contact: contact.b, ask: "Keep the changelog." }, as("moon"));
    expect(mine.status).toBe(200);
    expect(S2sFollowSchema.parse(mine.body)).toMatchObject({ chat: "moon", ask: "Keep the changelog.", by: { kind: "conversation", id: "moon" } });
    expect((await a.http(undefined, "POST", "/s2s/follows", { contact: contact.b, chat: "fern" }, as("moon"))).status).toBe(403);
    expect((await a.http(OWNER, "POST", "/s2s/follows", { contact: contact.b, chat: "fern" })).status).toBe(200);
    expect((await a.http(OWNER, "POST", "/s2s/follows", { contact: contact.b, chat: "nowhere" })).status).toBe(404);
    // Whoever may not read the contact neither sets one nor is shown one.
    expect((await a.http(VIC, "POST", "/s2s/follows", { contact: contact.b, chat: "fern" })).status).toBe(404);
    expect(S2sFollowsSchema.parse((await a.http(VIC, "GET", "/s2s/follows")).body).follows).toEqual([]);

    await send(b, "tulip", { to: contact.a, text: "Out at noon." });
    await until("both hear it", () => a.told.length === 2);
    const heard = new Map(a.told.map(({ chat, text }) => [chat, text]));
    expect(heard.get("moon")).toContain('This conversation follows that sandbox\'s messages, set up with "Keep the changelog.". It also goes to `fern` here.');
    expect(heard.get("fern")).toContain("This conversation follows that sandbox's messages. It also goes to `moon` here.");
    await until("the message says who", async () => (await threadOn(a)).messages.at(-1)?.heardBy?.length === 2);

    // Set again with other words, it is the same follow; ended, that chat hears no more; a chat gone ends its own.
    const again = S2sFollowSchema.parse((await a.http(undefined, "POST", "/s2s/follows", { contact: contact.b, ask: "Only the dates." }, as("moon"))).body);
    expect(again.id).toBe(S2sFollowSchema.parse(mine.body).id);
    expect((await a.http(undefined, "DELETE", `/s2s/follows/${again.id}`, undefined, as("fern"))).status).toBe(403);
    expect((await a.http(undefined, "DELETE", `/s2s/follows/${again.id}`, undefined, as("moon"))).status).toBe(200);
    a.here.delete("fern");
    await send(b, "tulip", { to: contact.a, text: "Out again." });
    await until("a files it", async () => (await a.s2s.threads.list()).length === 2);
    await until("the gone chat's follow ends", async () => (await a.s2s.follows.list()).length === 0);
    expect(a.told).toHaveLength(2);
});

test("a follow ends with its contact, and none is set over a contact whose messages reach no chat", async () => {
    const [a, b] = await Promise.all([daemon("a", ["alpaca"]), daemon("b", ["tulip"])]);
    const contact = await met(a, b);
    expect((await a.http(OWNER, "POST", "/s2s/follows", { contact: contact.b, chat: "alpaca" })).status).toBe(200);
    expect((await a.http(OWNER, "POST", `/s2s/contacts/${contact.b}`, { grants: { chats: "off" } })).status).toBe(200);
    expect((await a.http(OWNER, "POST", "/s2s/follows", { contact: contact.b, chat: "alpaca" })).status).toBe(409);
    await send(b, "tulip", { to: contact.a, text: "Out at noon." });
    await until("a files it", async () => a.heard.some((event) => event.event === "message"));
    expect(a.told).toEqual([]);
    expect((await a.http(OWNER, "DELETE", `/s2s/contacts/${contact.b}`)).status).toBe(200);
    expect(await a.s2s.follows.list()).toEqual([]);
});

test("an answer to a person's own words starts no chat", async () => {
    const [a, b] = await Promise.all([daemon("a", ["alpaca"]), daemon("b", ["tulip"])]);
    const contact = await met(a, b);
    await send(a, undefined, { to: contact.b, text: "Which build is live?" });
    await until("b files the question", async () => (await b.s2s.threads.list()).length === 1);
    await send(b, "tulip", { to: contact.a, thread: (await threadOn(b)).thread.id, text: "The one from noon." });
    await until("a files the answer", async () => a.heard.some((event) => event.event === "message"));
    expect(a.told).toEqual([]);
    expect((await threadOn(a)).messages.at(-1)?.heardBy).toBeUndefined();
});
