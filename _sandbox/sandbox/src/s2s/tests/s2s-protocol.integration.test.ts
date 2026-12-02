import { join } from "node:path";
import { keySetV1For, sealEnvelopeV1, seededRandom, signIdentityV1 } from "@intentic/sandbox-contract/protocol/s2s/s2s.testing";
import { uuidv7 } from "@intentic/sandbox-contract/s2s";
import { S2sContactSchema, S2sPairingAnswerSchema, type S2sPayload } from "@intentic/sandbox-contract/schemas/s2s";
import type { Caller } from "../../auth/auth.js";
import type { ContactRow } from "../contacts/contacts-store.js";
import { openIdentityKeys, storedOf } from "../identity/identity-keys.js";
import { retryable } from "../messages/outbox-rules.js";
import { type S2sDaemon, s2sDaemon, until } from "../s2s.testing.js";

// THE MOVE ONTO S2S/2 BETWEEN TWO SANDBOXES (messages.md, "Identity"; 2026-12-01), each its real identity, contacts,
// inbox and outbox on a port: an s2s/1 envelope is refused at the door in words naming the update; a contact still pinned
// under the s2s/1 key a sandbox moved away from is followed onto its s2s/2 key by that key's vouch before anything is
// sealed to it; and one whose address still serves an s2s/1 document waits, saying it needs an update.

const OWNER_A = "owner@a.test";
const OWNER_B = "owner@b.test";
const roster = (owner: string) => ({ [owner]: { email: owner, tier: "owner" } satisfies Caller });

let open: S2sDaemon[] = [];
afterEach(async () => {
    await Promise.all(open.map((made) => made.close()));
    open = [];
});

const daemon = async (name: string, owner: string): Promise<S2sDaemon> => {
    const made = await s2sDaemon(name, { roster: roster(owner) });
    open.push(made);
    return made;
};

// b files a as a contact by its owner's pairing, and a files b: answers b's row for a.
const paired = async (a: S2sDaemon, b: S2sDaemon): Promise<ContactRow> => {
    const answered = await b.http(b.owner, "POST", "/s2s/pairings", { document: await a.identity().document(), scope: "sandbox", grants: {} });
    expect(answered.status).toBe(200);
    const answer = S2sPairingAnswerSchema.parse(answered.body);
    S2sContactSchema.parse((await a.http(a.owner, "POST", "/s2s/contacts/paired", { answer, scope: "sandbox", grants: {} })).body);
    const row = await b.s2s.contacts.get(answer.contact);
    if (row === undefined) {
        throw new Error("b filed no contact for a");
    }
    return row;
};

// b's row for a pinned to the s2s/1 document a served before the move, signed by the key it held then.
const pinnedBefore = async (b: S2sDaemon, row: ContactRow, oldKeys: ReturnType<typeof keySetV1For>): Promise<ContactRow> => {
    const before = signIdentityV1({ sandbox: row.document.sandbox, name: row.document.name, host: row.document.host, domains: [], issuedAt: Date.now() - 60_000 }, oldKeys);
    return (await b.s2s.contacts.change(row.id, (held) => ({ ...held, document: before }))) ?? row;
};

const hello: S2sPayload = { kind: "message", text: "after the move", attachments: [] };

// Answered 503, which a sender on s2s/1 retries for its week (outbox-rules.ts `retryable`, unchanged since it shipped),
// so its message waits for its update, after which it is sealed under s2s/2 and goes; a 400 had it let go at once.
test("an s2s/1 envelope is refused at the door, in words naming the update its sender needs, as an answer it retries", async () => {
    const b = await daemon("b", OWNER_B);
    const { envelope } = sealEnvelopeV1({
        addressing: { id: uuidv7(Date.now(), seededRandom("id")), from: "old-a.example", to: b.host, kind: "message", hops: 0, sentAt: Date.now() },
        payload: hello,
        sender: keySetV1For("old a"),
        recipient: keySetV1For("old b").public,
        random: seededRandom("seal"),
    });
    const answer = await b.http(undefined, "POST", "/s2s/inbox", envelope);
    expect(answer).toEqual({
        status: 503,
        body: {
            code: "version",
            error: "this sandbox speaks s2s/2 and no longer takes s2s/1 envelopes: the sending sandbox needs an update, after which it delivers this by itself",
        },
    });
    expect(retryable(answer.status)).toBe(true);
});

test("a contact pinned under the s2s/1 key a sandbox moved away from is followed onto its s2s/2 key, and the message goes", async () => {
    const a = await daemon("a", OWNER_A);
    const b = await daemon("b", OWNER_B);
    // a held an s2s/1 key before the update; its first need moves it onto s2s/2, the old key vouching.
    const oldA = keySetV1For("a before the move");
    await openIdentityKeys(join(a.root, "auth", "sandbox-identity-0.json")).update(() => ({ current: storedOf(oldA, Date.now() - 60_000), previous: [] }));
    const moved = await a.identity().document();
    expect(moved.prev).toMatchObject({ by: "key", fingerprint: oldA.fingerprint });

    const row = await pinnedBefore(b, await paired(a, b), oldA);
    expect(row.document.v).toBe(1);
    expect("id" in (await b.s2s.outbox.enqueue({ contact: row, payload: hello }))).toBe(true);

    await until("b's message to a is delivered", async () => (await b.s2s.outbox.list()).length === 0);
    const followed = await b.s2s.contacts.get(row.id);
    expect(followed?.document).toEqual(moved);
    expect(followed?.notices.at(-1)).toMatchObject({ kind: "rotated", from: oldA.fingerprint, to: moved.fingerprint });
});

test("a contact whose address still serves an s2s/1 document waits, saying it needs an update", async () => {
    const a = await daemon("a", OWNER_A);
    const b = await daemon("b", OWNER_B);
    const oldA = keySetV1For("a still on s2s/1");
    const row = await pinnedBefore(b, await paired(a, b), oldA);
    const stillOld = row.document;
    // a's address answers as a daemon that never updated would.
    b.intercept = (url) => (url.endsWith("/s2s/identity") ? Response.json(stillOld) : undefined);

    const queued = await b.s2s.outbox.enqueue({ contact: row, payload: hello });
    expect("id" in queued).toBe(true);
    await until("the entry is held", async () => (await b.s2s.outbox.list())[0]?.lastError !== undefined);
    const [held] = await b.s2s.outbox.list();
    expect(held).toMatchObject({
        state: "waiting",
        attempts: 0,
        lastError: `${stillOld.host} speaks only s2s/1, which this sandbox no longer sends under: that sandbox needs an update before the two can talk`,
    });
    expect(b.sent.some((url) => url.endsWith("/s2s/inbox"))).toBe(false);
    expect((await b.s2s.contacts.get(row.id))?.document.v).toBe(1);
});
