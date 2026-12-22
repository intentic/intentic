import {
    S2S_REACTIONS_MAX,
    type S2sContact,
    S2sContactSchema,
    S2sMessageSendOutcomeSchema,
    S2sPairingAnswerSchema,
    type S2sThreadMessage,
    S2sThreadMessageSchema,
    S2sThreadSchema,
    S2sThreadsListSchema,
    S2sTypingSchema,
} from "@intentic/sandbox-contract/schemas/s2s";
import type { Caller } from "../../auth/auth.js";
import { turnProof } from "../../seams/workload-stamp.js";
import { type S2sDaemon, s2sDaemon, until } from "../s2s.testing.js";

// WHAT CHANGES A MESSAGE AFTER IT WAS SENT, between two sandboxes over HTTP: reactions either side leaves and takes back,
// new words for a message one sent (delivered, still waiting, or tried and unanswered), who may make either change, what a
// sandbox from before them answers, and who is seen writing.

const OWNER_A = "owner@a.test";
const OWNER_B = "owner@b.test";
const ADA = "ada@acme.test";
const GUS = "gus@acme.test";
const VIC = "vic@b.test";

const roster = (owner: string) => ({
    [owner]: { email: owner, tier: "owner" } satisfies Caller,
    [ADA]: { email: ADA, tier: "collaborator", agents: "run" } satisfies Caller,
    [GUS]: { email: GUS, tier: "guest", agents: "chat" } satisfies Caller,
    [VIC]: { email: VIC, tier: "viewer" } satisfies Caller,
});

let open: S2sDaemon[] = [];
const daemon = async (name: string, owner: string): Promise<S2sDaemon> => {
    const made = await s2sDaemon(name, { roster: roster(owner), people: { "c-1": [owner] } });
    open.push(made);
    return made;
};
afterEach(async () => {
    await Promise.all(open.map((made) => made.close()));
    open = [];
});

const contactOf = (body: unknown): S2sContact => S2sContactSchema.parse(body);

// Two sandboxes that are each other's contact, and what each calls the other.
const pair = async () => {
    const a = await daemon("a", OWNER_A);
    const b = await daemon("b", OWNER_B);
    const aToB = contactOf((await a.http(OWNER_A, "POST", "/s2s/contacts", { address: b.host, grants: {} })).body).id;
    const asking = async () => (await b.s2s.contacts.list()).find((row) => row.address === a.host);
    await until("b files a's request", async () => (await asking()) !== undefined);
    const bToA = (await asking())?.id ?? "";
    await b.http(OWNER_B, "POST", `/s2s/contacts/${bToA}/accept`, { grants: {} });
    await until("a hears the accept", async () => (await a.s2s.contacts.get(aToB))?.state === "accepted");
    return { a, b, aToB, bToA };
};

// Every message this daemon holds, as `as` reads them.
const messagesOf = async (made: S2sDaemon, as: string): Promise<S2sThreadMessage[]> => {
    const { threads } = S2sThreadsListSchema.parse((await made.http(as, "GET", "/s2s/threads")).body);
    const read = await Promise.all(threads.map(async ({ id }) => S2sThreadSchema.parse((await made.http(as, "GET", `/s2s/threads/${id}`)).body)));
    return read.flatMap((thread) => thread.messages);
};
const messageOf = async (made: S2sDaemon, as: string, id: string): Promise<S2sThreadMessage | undefined> => (await messagesOf(made, as)).find((message) => message.id === id);

const send = async (from: S2sDaemon, as: string, to: string, text: string): Promise<string> => {
    const sent = S2sMessageSendOutcomeSchema.parse((await from.http(as, "POST", "/s2s/messages", { to, text })).body);
    if (sent.state !== "queued") {
        throw new Error(`not queued: ${JSON.stringify(sent)}`);
    }
    return sent.id;
};
const delivered = async (from: S2sDaemon, as: string, to: string, text: string): Promise<string> => {
    const id = await send(from, as, to, text);
    await until(`${text} is delivered`, async () => (await messageOf(from, as, id))?.delivery?.state === "sent");
    return id;
};
const react = async (made: S2sDaemon, as: string, id: string, emoji: string, on = true) => made.http(as, "POST", `/s2s/messages/${id}/reactions`, { emoji, on });
const edit = async (made: S2sDaemon, as: string | undefined, id: string, text: string) => made.http(as, "POST", `/s2s/messages/${id}/edit`, { text });
const emojisOf = (message: S2sThreadMessage | undefined, side: "ours" | "theirs") => message?.reactions?.[side]?.emojis;
const inbox = (url: string): boolean => url.includes("/s2s/inbox");

test("a reaction shows on both sides' copy of the message, whoever sent it, and goes when it is taken back", async () => {
    const { a, b, aToB } = await pair();
    const id = await delivered(a, OWNER_A, aToB, "The build is done.");
    b.heard.length = 0;

    const pressed = await react(b, OWNER_B, id, "🎉");
    expect(pressed.status).toBe(200);
    expect(emojisOf(S2sThreadMessageSchema.parse(pressed.body), "ours")).toEqual(["🎉"]);
    await react(b, OWNER_B, id, "👍");
    await until("a sees both", async () => emojisOf(await messageOf(a, OWNER_A, id), "theirs")?.join() === "🎉,👍");
    await until("b knows they got there", async () => (await messageOf(b, OWNER_B, id))?.reactions?.ours?.delivery?.state === "sent");

    // The sender's own reaction on what it sent stands beside theirs.
    await react(a, OWNER_A, id, "👍");
    await until("b sees a's", async () => emojisOf(await messageOf(b, OWNER_B, id), "theirs")?.join() === "👍");
    expect(emojisOf(await messageOf(b, OWNER_B, id), "ours")).toEqual(["🎉", "👍"]);

    await react(b, OWNER_B, id, "🎉", false);
    await react(b, OWNER_B, id, "👍", false);
    await until("a sees them gone", async () => emojisOf(await messageOf(a, OWNER_A, id), "theirs")?.length === 0);

    // None of it is news: nothing marked unread again, nothing told to an automation.
    expect(a.heard).toEqual([]);
    expect(b.heard).toEqual([]);
    expect((await messagesOf(a, OWNER_A)).length).toBe(1);
});

test("presses made while the contact sleeps leave one change waiting, which carries the last of them", async () => {
    const { a, b, aToB } = await pair();
    const id = await delivered(a, OWNER_A, aToB, "Shipping at five.");
    a.intercept = (url) => (inbox(url) ? new Response("asleep", { status: 503 }) : undefined);
    for (const [emoji, on] of [["👍", true], ["👍", false], ["🚀", true], ["👀", true]] as const) {
        expect((await react(a, OWNER_A, id, emoji, on)).status).toBe(200);
    }
    await until("the last was tried", async () => ((await messageOf(a, OWNER_A, id))?.reactions?.ours?.delivery?.attempts ?? 0) > 0);
    const waiting = async () => (await a.s2s.outbox.list()).filter((entry) => entry.payload.kind === "message.reactions").map((entry) => entry.payload);
    await until("the older ones are let go", async () => (await waiting()).length === 1);
    expect(await waiting()).toEqual([expect.objectContaining({ of: id, emojis: ["🚀", "👀"] })]);
    a.intercept = undefined;
    await a.s2s.outbox.kickContact(aToB);
    await until("b sees the last", async () => emojisOf(await messageOf(b, OWNER_B, id), "theirs")?.join() === "🚀,👀");
});

test("of two changes that arrive the other way round, the later one stands", async () => {
    const { a, b, aToB } = await pair();
    const id = await delivered(a, OWNER_A, aToB, "First words.");
    const row = await a.s2s.contacts.get(aToB);
    if (row === undefined) {
        throw new Error("no contact");
    }
    const at = Date.now();
    const tell = async (payload: Parameters<typeof a.s2s.outbox.enqueue>[0]["payload"]) => {
        await a.s2s.outbox.enqueue({ contact: row, payload });
        await until("it left", async () => (await a.s2s.outbox.list()).length === 0);
    };
    await tell({ kind: "message.reactions", of: id, emojis: ["🎉"], at: at + 2 });
    await tell({ kind: "message.reactions", of: id, emojis: ["👎"], at: at + 1 });
    await tell({ kind: "message.edit", of: id, text: "Last words.", at: at + 2 });
    await tell({ kind: "message.edit", of: id, text: "Older words.", at: at + 1 });
    expect(await messageOf(b, OWNER_B, id)).toMatchObject({ text: "Last words.", edited: { at: at + 2 }, reactions: { theirs: { emojis: ["🎉"] } } });
});

test("a contact changes only its own messages, and only in its own thread", async () => {
    const { a, b, aToB, bToA } = await pair();
    const ours = await delivered(b, OWNER_B, bToA, "B's own words.");
    const row = await a.s2s.contacts.get(aToB);
    if (row === undefined) {
        throw new Error("no contact");
    }
    await a.s2s.outbox.enqueue({ contact: row, payload: { kind: "message.edit", of: ours, text: "Words put in b's mouth.", at: Date.now() } });
    await until("it left", async () => (await a.s2s.outbox.list()).length === 0);
    expect((await messageOf(b, OWNER_B, ours))?.text).toBe("B's own words.");
    expect((await messageOf(b, OWNER_B, ours))?.edited).toBeUndefined();
});

test("an edit replaces the words over there and says so on both sides", async () => {
    const { a, b, aToB } = await pair();
    const id = await delivered(a, OWNER_A, aToB, "Meet at foru.");
    await until("b read it", async () => (await messagesOf(b, OWNER_B)).length === 1);
    const [thread] = S2sThreadsListSchema.parse((await b.http(OWNER_B, "GET", "/s2s/threads")).body).threads;
    await b.http(OWNER_B, "POST", `/s2s/threads/${thread?.id ?? ""}/read`);
    const edited = await edit(a, OWNER_A, id, "Meet at four.");
    expect(S2sThreadMessageSchema.parse(edited.body)).toMatchObject({ text: "Meet at four.", edited: { delivery: { state: "queued" } } });
    await until("b has the new words", async () => (await messageOf(b, OWNER_B, id))?.text === "Meet at four.");
    // Read once is read: a reworded message is not a new one.
    expect(await messageOf(b, OWNER_B, id)).toMatchObject({ read: true, edited: { at: expect.any(Number) } });
    await until("a knows they got there", async () => (await messageOf(a, OWNER_A, id))?.edited?.delivery?.state === "sent");
    // The same words again are no change.
    const at = (await messageOf(a, OWNER_A, id))?.edited?.at;
    expect((await edit(a, OWNER_A, id, "Meet at four.")).status).toBe(200);
    expect((await messageOf(a, OWNER_A, id))?.edited?.at).toBe(at);
});

test("a message edited while it still waits arrives with its last words, once", async () => {
    const { a, b, aToB } = await pair();
    a.intercept = (url) => (inbox(url) ? new Response("asleep", { status: 503 }) : undefined);
    const id = await send(a, OWNER_A, aToB, "Frist try.");
    await until("one attempt went out", async () => (await a.s2s.outbox.list())[0]?.attempts === 1);
    expect((await edit(a, OWNER_A, id, "First try.")).status).toBe(200);
    // The 503 may have come after the far side took it, so the edit goes too, after the message.
    expect((await a.s2s.outbox.list()).map((entry) => entry.payload.kind)).toEqual(["message", "message.edit"]);
    a.intercept = undefined;
    await a.s2s.outbox.kickContact(aToB);
    await until("both left", async () => {
        await a.s2s.outbox.kickContact(aToB);
        return (await a.s2s.outbox.list()).length === 0;
    });
    // The words were already the last ones when the edit came, so nothing over there says it was edited.
    expect((await messagesOf(b, OWNER_B)).map(({ id: held, text, edited }) => ({ held, text, edited }))).toEqual([{ held: id, text: "First try.", edited: undefined }]);
});

test("who may change what: one's own message for its words, a message of a contact one may use for a reaction", async () => {
    const { a, b, aToB, bToA } = await pair();
    const id = await delivered(a, OWNER_A, aToB, "Mine.");
    const theirs = await delivered(b, OWNER_B, bToA, "Theirs.");
    await until("a has it", async () => (await messageOf(a, OWNER_A, theirs)) !== undefined);
    const by = async (as: string | undefined, of: string, headers?: Record<string, string>) => (await a.http(as, "POST", `/s2s/messages/${of}/edit`, { text: "Changed." }, headers)).status;
    expect(await by(OWNER_A, theirs)).toBe(403);
    expect(await by(ADA, id)).toBe(404);
    expect(await by(undefined, id)).toBe(404);
    // An agent's turn speaks in messages of its own; it rewords nobody's, its own least of all.
    expect(await by(undefined, id, { "x-intentic-conversation": "c-1", "x-intentic-turn-proof": turnProof("c-1") })).toBe(403);
    expect((await react(a, VIC, id, "👍")).status).not.toBe(200);
    // None of those are words or a reaction.
    expect((await edit(a, OWNER_A, id, "  ")).status).toBe(400);
    expect((await react(a, OWNER_A, id, "ok")).status).toBe(400);
    expect((await a.http(OWNER_A, "POST", `/s2s/messages/${id}/edit`, {})).status).toBe(400);
    expect((await react(a, OWNER_A, "nope", "👍")).status).toBe(404);
    expect(await messageOf(a, OWNER_A, id)).toMatchObject({ text: "Mine." });
    expect((await messageOf(a, OWNER_A, id))?.reactions).toBeUndefined();
});

test("one side leaves only so many reactions on a message", async () => {
    const { a, aToB } = await pair();
    const id = await delivered(a, OWNER_A, aToB, "Everything at once.");
    const faces = Array.from({ length: S2S_REACTIONS_MAX + 1 }, (_, at) => String.fromCodePoint(0x1f600 + at));
    const statuses: number[] = [];
    for (const face of faces) {
        statuses.push((await react(a, OWNER_A, id, face)).status);
    }
    expect(statuses).toEqual([...Array.from({ length: S2S_REACTIONS_MAX }, () => 200), 409]);
    expect(emojisOf(await messageOf(a, OWNER_A, id), "ours")).toEqual(faces.slice(0, S2S_REACTIONS_MAX));
});

test("a sandbox from before changes refuses them, which the message says and its words keep", async () => {
    const { a, b, aToB } = await pair();
    const id = await delivered(a, OWNER_A, aToB, "Hello.");
    a.intercept = (url) => (inbox(url) ? Response.json({ error: "no such kind here", code: "unknown_kind" }, { status: 422 }) : undefined);
    await react(a, OWNER_A, id, "👍");
    await edit(a, OWNER_A, id, "Hello there.");
    const TOO_OLD = "its daemon is too old for this: updating that sandbox brings it";
    await until("both were refused", async () => {
        const held = await messageOf(a, OWNER_A, id);
        return held?.reactions?.ours?.delivery?.state === "undelivered" && held.edited?.delivery?.state === "undelivered";
    });
    expect(await messageOf(a, OWNER_A, id)).toMatchObject({
        text: "Hello there.",
        delivery: { state: "sent" },
        edited: { delivery: { reason: TOO_OLD } },
        reactions: { ours: { delivery: { reason: TOO_OLD } } },
    });
    // Once it is updated, saving the same words again sends them.
    a.intercept = undefined;
    expect((await edit(a, OWNER_A, id, "Hello there.")).status).toBe(200);
    await until("b has them", async () => (await messageOf(b, OWNER_B, id))?.text === "Hello there.");
});

test("a person's own thread takes changes from them alone, and only they see it written in", async () => {
    const a = await daemon("a", OWNER_A);
    const b = await daemon("b", OWNER_B);
    const document = await a.identity().document();
    const answer = S2sPairingAnswerSchema.parse((await b.http(ADA, "POST", "/s2s/pairings", { document, scope: "person", grants: {}, theirGrants: {} })).body);
    const adaAtA = contactOf((await a.http(ADA, "POST", "/s2s/contacts/paired", { answer, scope: "person", grants: {} })).body).id;
    const id = await delivered(a, ADA, adaAtA, "Just between us.");
    // The owner reads the thread and speaks in none of it.
    expect((await messageOf(a, OWNER_A, id))?.text).toBe("Just between us.");
    expect((await react(a, OWNER_A, id, "👍")).status).toBe(403);
    expect((await react(a, ADA, id, "👍")).status).toBe(200);
    await until("ada sees it at b", async () => emojisOf(await messageOf(b, ADA, id), "theirs")?.join() === "👍");

    expect((await a.http(ADA, "POST", `/s2s/contacts/${adaAtA}/typing`, { on: true })).status).toBe(200);
    expect((await a.http(OWNER_A, "POST", `/s2s/contacts/${adaAtA}/typing`, { on: true })).status).toBe(404);
    await until("b hears it", () => b.s2s.typing.writing().length === 1);
    const writing = async (as: string) => S2sTypingSchema.parse((await b.http(as, "GET", "/s2s/typing")).body).contacts;
    expect(await writing(ADA)).toEqual([answer.contact]);
    expect(await writing(VIC)).toEqual([]);
});

test("writing is seen at the contact until it stops or its message lands", async () => {
    const { a, b, aToB, bToA } = await pair();
    const writing = async () => S2sTypingSchema.parse((await b.http(OWNER_B, "GET", "/s2s/typing")).body).contacts;
    const type = async (on: boolean) => (await a.http(OWNER_A, "POST", `/s2s/contacts/${aToB}/typing`, { on })).status;
    expect(await writing()).toEqual([]);
    expect(await type(true)).toBe(200);
    await until("b sees it", async () => (await writing()).join() === bToA);
    expect(await type(false)).toBe(200);
    await until("b sees it stop", async () => (await writing()).length === 0);
    await type(true);
    await until("b sees it again", async () => (await writing()).length === 1);
    await delivered(a, OWNER_A, aToB, "There.");
    expect(await writing()).toEqual([]);
    expect((await a.http(OWNER_A, "POST", `/s2s/contacts/${aToB}/typing`, {})).status).toBe(400);
});
