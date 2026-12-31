import { S2sContactSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { unstubbed } from "@intentic/testing";
import type { Caller } from "../../auth/auth.js";
import type { Services } from "../../composition.js";
import { createOutwardGate } from "../../guard/outbound-guard.js";
import { nobodyToAsk } from "../../guard/person-gate.testing.js";
import { guardrailsAt } from "../../guardrails/guardrails.testing.js";
import { services } from "../../harness/route-services.testing.js";
import { type S2sDaemon, s2sDaemon, until } from "../../s2s/s2s.testing.js";
import type { ContactSends } from "../contact-children.js";
import { contactWordsOf } from "../contact-words.js";

// An agent's `send` to a contact, two daemons over HTTP: the words arrive as the message `contacts send` would have sent,
// and what the agent is told is what became of them.

const OWNER = "owner@a.test";
const roster = (email: string) => ({ [email]: { email, tier: "owner" } satisfies Caller });

let open: S2sDaemon[] = [];
const daemon = async (name: string, owner: string): Promise<S2sDaemon> => {
    const made = await s2sDaemon(name, { roster: roster(owner) });
    open.push(made);
    return made;
};
afterEach(async () => {
    await Promise.all(open.map((made) => made.close()));
    open = [];
});

const paired = async () => {
    const [here, there] = [await daemon("a", OWNER), await daemon("ops", "owner@b.test")];
    const contact = S2sContactSchema.parse((await here.http(here.owner, "POST", "/s2s/contacts", { address: there.host, grants: {} })).body).id;
    const asking = async () => (await there.s2s.contacts.list()).find((row) => row.address === here.host);
    await until("the request is filed", async () => (await asking()) !== undefined);
    await there.http(there.owner, "POST", `/s2s/contacts/${(await asking())?.id ?? ""}/accept`, { grants: {} });
    await until("the accept is heard", async () => (await here.s2s.contacts.get(contact))?.state === "accepted");
    // SAFETY: only `usable` is asked of the contacts' sends here.
    const sends = { usable: async () => await here.s2s.contacts.list() } as Pick<ContactSends, "usable"> as ContactSends;
    const whole: Services = services({
        s2s: here.s2s,
        ownerEmail: async () => OWNER,
        // No task of a contact's runs here.
        contactTasks: unstubbed<Services["contactTasks"]>("contactTasks", { ownerOf: async () => undefined }),
        outwardGate: createOutwardGate({ asks: nobodyToAsk, guardrails: guardrailsAt() }),
    });
    return { here, there, words: contactWordsOf(() => whole, sends) };
};

test("words sent to a contact arrive as a message there, and a name no contact goes by sends nothing", async () => {
    const { here, there, words } = await paired();
    expect(await words("conv-1", "nobody-here", "hello")).toBeUndefined();
    const answered = await words("conv-1", "OPS", "The build is green again.");
    expect(answered).toMatchObject({ ok: true, note: expect.stringContaining("as a message to that sandbox: a reply is said into this conversation, and kept in thread") });
    const inbox = async () => JSON.stringify((await there.http(there.owner, "GET", "/s2s/threads")).body);
    await until("the message is there", async () => (await inbox()).includes("The build is green again."));
    expect(await words("conv-1", "ops", "x".repeat(100_000))).toMatchObject({ ok: false, message: expect.stringContaining("Nothing was sent") });
    // A chat over there is named after the contact's name, and one this sandbox may not reach is refused in that side's words.
    expect(await words("conv-1", "ops/tulip", "For you alone.")).toEqual({ ok: false, message: expect.stringContaining("no message reaches a chat here") });
    // A contact that is not answering keeps the words waiting, said as such, so they are not sent twice.
    here.intercept = () => new Response("waking", { status: 503 });
    expect(await words("conv-1", "ops", "And the docs.")).toMatchObject({ ok: true, note: expect.stringContaining("it is retried for a week by itself, so do not send it again") });
});
