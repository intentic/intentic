import { formatTxtRecord, type TxtAnswer, txtRecordName } from "@intentic/sandbox-contract/s2s";
import { type S2sContact, S2sContactSchema, S2sMessageSendOutcomeSchema } from "@intentic/sandbox-contract/schemas/s2s";
import type { Caller } from "../../auth/auth.js";
import { type S2sDaemon, type S2sDaemonOptions, s2sDaemon, until } from "../s2s.testing.js";

// A CONTACT IS ITS KEY, WHEREVER IT IS: sandboxes over HTTP, one of which moves to another address with the same volumes
// while the other knows it as a contact. It is followed by its first message from there, by the word it sends at boot, by
// the record of its own domain or the platform's directory when it says nothing; with its key rotated at the same time,
// and under another sandbox id. And what an address may not do: whoever answers next where a contact was, or holds its
// domain next, takes over nothing, and does not keep the contact itself from being heard.

const OWNER_A = "owner@a.test";
const OWNER_B = "owner@b.test";
const OWNER_C = "owner@c.test";
const DOMAIN = "b-team.example";

const rosterOf = (owner: string) => ({ [owner]: { email: owner, tier: "owner" } satisfies Caller });

let open: S2sDaemon[] = [];
const daemon = async (name: string, owner: string, options: Partial<S2sDaemonOptions> = {}): Promise<S2sDaemon> => {
    const made = await s2sDaemon(name, { roster: rosterOf(owner), ...options });
    open.push(made);
    return made;
};

afterEach(async () => {
    await Promise.all(open.map((made) => made.close()));
    open = [];
});

const contactOf = (body: unknown): S2sContact => S2sContactSchema.parse(body);

// A asks B at an address, B's owner accepts: answers each side's contact id for the other.
const handshake = async (a: S2sDaemon, b: S2sDaemon, address = b.host) => {
    const aToB = contactOf((await a.http(a.owner, "POST", "/s2s/contacts", { address })).body).id;
    await until("b files a's request", async () => (await b.s2s.contacts.list()).length === 1);
    const bToA = (await b.s2s.contacts.list())[0]?.id ?? "";
    expect((await b.http(b.owner, "POST", `/s2s/contacts/${bToA}/accept`, { grants: { records: true } })).status).toBe(200);
    await until("a hears the accept", async () => (await a.s2s.contacts.get(aToB))?.state === "accepted");
    await until("nothing waits", async () => [...(await a.s2s.outbox.list()), ...(await b.s2s.outbox.list())].length === 0);
    return { aToB, bToA };
};

const send = async (from: S2sDaemon, to: string, text: string): Promise<void> => {
    expect(S2sMessageSendOutcomeSchema.parse((await from.http(from.owner, "POST", "/s2s/messages", { to, text })).body).state).toBe("queued");
};

const received = async (made: S2sDaemon) =>
    (await made.s2s.threads.list()).flatMap((thread) => thread.messages.filter((message) => message.direction === "in").map((message) => [thread.contact, message.text]));

const fingerprintOf = async (made: S2sDaemon) => (await made.identity().document()).fingerprint;

// One internet's TXT records, both daemons' resolvers reading it.
const dnsOf = () => {
    const records = new Map<string, string>();
    const publish = async (domain: string, made: S2sDaemon): Promise<void> => {
        records.set(txtRecordName(domain), formatTxtRecord({ fingerprint: await fingerprintOf(made), host: made.host }));
        await made.identity().claimDomain(domain);
        await made.identity().checkDomain(domain);
        expect((await made.identity().document()).domains).toEqual([domain]);
    };
    const txt = async (name: string): Promise<TxtAnswer> => {
        const value = records.get(name);
        return value === undefined ? { kind: "missing" } : { kind: "records", records: [[value]] };
    };
    return { publish, txt };
};

// A second attempt at what waits, as the backoff makes half a minute later: what a contact is looked for after.
const again = async (made: S2sDaemon, contact: string): Promise<void> => {
    await until("the first attempt fails", async () => (await made.s2s.outbox.list()).every((entry) => entry.attempts > 0));
    await made.s2s.outbox.kickContact(contact);
};

test("a contact that moved is followed by its first message from there, and what is sent to it goes there", async () => {
    const a = await daemon("a", OWNER_A);
    const b = await daemon("b", OWNER_B);
    const { aToB, bToA } = await handshake(a, b);
    const before = b.host;
    await b.move();
    expect(b.host).not.toBe(before);

    await send(b, bToA, "From the new place.");
    await until("a takes it", async () => (await received(a)).length === 1);
    expect(await received(a)).toEqual([[aToB, "From the new place."]]);
    expect(await a.s2s.contacts.list()).toEqual([
        expect.objectContaining({
            id: aToB,
            address: b.host,
            state: "accepted",
            document: await b.identity().document(),
            notices: [{ kind: "moved", at: expect.any(Number), from: before, to: b.host, seen: false }],
        }),
    ]);
    await send(a, aToB, "Found you.");
    await until("b takes the answer", async () => (await received(b)).length === 1);
    expect(await received(b)).toEqual([[bToA, "Found you."]]);
});

test("a contact is told of a move at the next boot, once, before anything else is sent, and what waited for it goes", async () => {
    const a = await daemon("a", OWNER_A);
    const b = await daemon("b", OWNER_B);
    const { aToB } = await handshake(a, b);
    // Nothing moved: nobody is told anything.
    b.sent.length = 0;
    await b.s2s.announceMove();
    expect(b.sent).toEqual([]);

    await b.move();
    await send(a, aToB, "Are you there?");
    await until("a's first attempt meets nobody", async () => (await a.s2s.outbox.list())[0]?.attempts === 1);
    await b.s2s.announceMove();
    await until("a follows it", async () => (await a.s2s.contacts.get(aToB))?.address === b.host);
    await until("what waited lands", async () => (await received(b)).length === 1);

    await until("b knows a was told", async () => (await b.s2s.contacts.list())[0]?.toldHost === b.host);
    b.sent.length = 0;
    await b.s2s.announceMove();
    expect(b.sent).toEqual([]);
});

test("a contact that moved, rotated its key and was given another sandbox id at once is still the same contact", async () => {
    const a = await daemon("a", OWNER_A);
    const b = await daemon("b", OWNER_B);
    const { aToB, bToA } = await handshake(a, b);
    const [place, key] = [b.host, await fingerprintOf(b)];
    await b.move("b-relinked");
    await b.identity().rotate();
    const next = await fingerprintOf(b);
    await until("a follows both", async () => (await a.s2s.contacts.get(aToB))?.document.fingerprint === next);
    expect(await a.s2s.contacts.list()).toEqual([
        expect.objectContaining({
            id: aToB,
            address: b.host,
            state: "accepted",
            document: expect.objectContaining({ sandbox: "b-relinked", fingerprint: next }),
            notices: [
                { kind: "rotated", at: expect.any(Number), from: key, to: next, seen: false },
                { kind: "moved", at: expect.any(Number), from: place, to: b.host, seen: false },
            ],
        }),
    ]);
    await send(a, aToB, "Still you.");
    await until("b takes it", async () => (await received(b)).length === 1);
    expect(await received(b)).toEqual([[bToA, "Still you."]]);
});

test("a contact that moved without a word is found by its own domain, for a message and for a call", async () => {
    const dns = dnsOf();
    const a = await daemon("a", OWNER_A, { txt: dns.txt });
    const b = await daemon("b", OWNER_B, { txt: dns.txt });
    await dns.publish(DOMAIN, b);
    const { aToB } = await handshake(a, b, DOMAIN);
    await b.move();
    await dns.publish(DOMAIN, b);

    await send(a, aToB, "By your domain.");
    await again(a, aToB);
    await until("it lands", async () => (await received(b)).length === 1);
    // Its address here was the domain all along: where that leads is not news.
    expect(await a.s2s.contacts.get(aToB)).toMatchObject({ address: DOMAIN, document: { host: b.host }, notices: [] });

    b.s2s.calls.door.serve({ "records.diagnostics": async () => ({ status: 200, body: { text: "no restarts" } }) });
    const fresh = await daemon("fresh", OWNER_C, { txt: dns.txt });
    const freshToB = contactOf((await fresh.http(OWNER_C, "POST", "/s2s/contacts", { address: DOMAIN })).body).id;
    await until("b files the second request", async () => (await b.s2s.contacts.list()).length === 2);
    const asked = (await b.s2s.contacts.list()).find((row) => row.state === "pending-in");
    expect((await b.http(OWNER_B, "POST", `/s2s/contacts/${asked?.id ?? ""}/accept`, { grants: { records: true } })).status).toBe(200);
    await until("it is accepted", async () => (await fresh.s2s.contacts.get(freshToB))?.state === "accepted");
    await b.move();
    await dns.publish(DOMAIN, b);
    const row = await fresh.s2s.contacts.get(freshToB);
    if (row === undefined) {
        throw new Error("no contact");
    }
    expect(await fresh.s2s.calls.client.call(row, "records.diagnostics", { query: "restarts" })).toEqual({ ok: true, value: { text: "no restarts" } });
    expect((await fresh.s2s.contacts.get(freshToB))?.document.host).toBe(b.host);
});

test("a contact that moved without a word and has no domain is found by its key in the platform's directory", async () => {
    const asked: string[] = [];
    let listed: string[] = [];
    const a = await daemon("a", OWNER_A, {
        listedAt: async (fingerprint) => {
            asked.push(fingerprint);
            return listed;
        },
    });
    const b = await daemon("b", OWNER_B);
    const c = await daemon("c", OWNER_C);
    const { aToB } = await handshake(a, b);
    await b.move();
    // The directory is believed no further than what answers there: the first address it names is another sandbox's.
    listed = [c.host, b.host];
    await send(a, aToB, "By your key.");
    await again(a, aToB);
    await until("it lands", async () => (await received(b)).length === 1);
    expect(asked).toEqual([await fingerprintOf(b)]);
    expect(await a.s2s.contacts.get(aToB)).toMatchObject({ address: b.host, state: "accepted" });
    expect(await received(c)).toEqual([]);
});

test("whoever answers next where a contact was takes over nothing: it is held for a person, and freed once the contact itself is heard", async () => {
    const a = await daemon("a", OWNER_A);
    const b = await daemon("b", OWNER_B);
    const { aToB, bToA } = await handshake(a, b);
    const [place, key] = [b.host, await fingerprintOf(b)];
    await b.move();
    const c = await daemon("c", OWNER_C, { port: Number(place.split(":")[1]) });
    expect(c.host).toBe(place);

    await send(a, aToB, "For b alone.");
    await until("a holds it", async () => (await a.s2s.contacts.get(aToB))?.state === "key-changed");
    expect(await a.s2s.contacts.get(aToB)).toMatchObject({ document: { fingerprint: key }, pending: { fingerprint: await fingerprintOf(c) } });
    // Adding what is at that address now is a question for a person too, never a quiet swap.
    expect(await a.http(OWNER_A, "POST", "/s2s/contacts", { address: place })).toMatchObject({ status: 409 });

    await send(b, bToA, "It is me, over here.");
    await until("a hears b, and b gets what waited", async () => (await received(a)).length === 1 && (await received(b)).length === 1);
    expect(await received(b)).toEqual([[bToA, "For b alone."]]);
    expect(await a.s2s.contacts.get(aToB)).toMatchObject({ address: b.host, state: "accepted", document: { fingerprint: key } });
    expect((await a.s2s.contacts.get(aToB))?.pending).toBeUndefined();
    expect([await received(c), await c.s2s.contacts.list()]).toEqual([[], []]);
});

test("a domain vouches for no key: whoever holds a contact's domain next is held for a person, not taken for it", async () => {
    const dns = dnsOf();
    const a = await daemon("a", OWNER_A, { txt: dns.txt });
    const b = await daemon("b", OWNER_B, { txt: dns.txt });
    const c = await daemon("c", OWNER_C, { txt: dns.txt });
    await dns.publish(DOMAIN, b);
    const { aToB } = await handshake(a, b, DOMAIN);
    const key = await fingerprintOf(b);
    await dns.publish(DOMAIN, c);

    // The domain is c's now, and b still answers where it was: nothing changes between a and b.
    await send(a, aToB, "To b.");
    await until("b takes it", async () => (await received(b)).length === 1);
    // b gone quiet, the domain leads to c: under the old rule c now held b's key's place and all it was granted.
    await b.move();
    await send(a, aToB, "To b again.");
    await again(a, aToB);
    await until("a holds it", async () => (await a.s2s.contacts.get(aToB))?.state === "key-changed");
    expect(await a.s2s.contacts.get(aToB)).toMatchObject({ document: { fingerprint: key }, pending: { fingerprint: await fingerprintOf(c) } });
    expect(await received(c)).toEqual([]);
});

test("adding an address a contact moved to finds that contact, instead of making a second one", async () => {
    const a = await daemon("a", OWNER_A);
    const b = await daemon("b", OWNER_B);
    const { aToB } = await handshake(a, b);
    await b.move();
    expect(await a.http(OWNER_A, "POST", "/s2s/contacts", { address: b.host })).toMatchObject({ status: 409, body: { message: `${b.host} is already a contact here (accepted)` } });
    expect((await a.s2s.contacts.list()).map((row) => [row.id, row.address])).toEqual([[aToB, b.host]]);
});
