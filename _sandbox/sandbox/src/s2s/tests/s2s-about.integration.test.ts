import { S2sContactSchema, S2sContactsListSchema, S2sPairingAnswerSchema, type S2sContactAbout } from "@intentic/sandbox-contract/schemas/s2s";
import { type S2sDaemon, s2sDaemon, until } from "../s2s.testing.js";
import { fileToConnect } from "../contacts/to-connect.js";

const owner = "owner@example.test";
const other = "viewer@example.test";
const open: S2sDaemon[] = [];
const daemon = async (name: string, about: S2sContactAbout = { projects: [] }) => {
    const made = await s2sDaemon(name, {
        roster: { [owner]: { email: owner, tier: "owner" }, [other]: { email: other, tier: "viewer" } },
        about: async () => about,
    });
    open.push(made);
    return made;
};

afterEach(async () => {
    await Promise.all(open.splice(0).map((made) => made.close()));
});

const pair = async (a: S2sDaemon, b: S2sDaemon, control: boolean, person = owner) => {
    const scope = person === owner ? "sandbox" : "person";
    const document = await a.identity().document();
    const answer = S2sPairingAnswerSchema.parse((await b.http(person, "POST", "/s2s/pairings", { scope, document, grants: { task: { control } } })).body);
    const contact = S2sContactSchema.parse((await a.http(person, "POST", "/s2s/contacts/paired", { scope, answer })).body);
    return { here: contact.id, there: answer.contact };
};

test("only the directing contact learns the profile after pairing and when the projects change", async () => {
    const profile = { description: "Translation\nwork", projects: ["acme/editor", "acme/editor", "website"] };
    const b = await daemon("b", profile);
    const a = await daemon("a");
    const c = await daemon("c");
    const ordinary = await pair(c, b, false);
    const { here, there } = await pair(a, b, true);
    const read = async () => (await a.s2s.contacts.get(here))?.about;
    await until("the assistant hears what b is for", async () => (await read()) !== undefined);
    const contacts = S2sContactsListSchema.parse((await a.http(owner, "GET", "/s2s/contacts")).body);
    expect(contacts.contacts[0]?.about).toEqual({ description: "Translation work", projects: ["acme/editor", "website"] });
    expect(await b.identity().document()).not.toHaveProperty("about");
    expect((await b.s2s.contacts.get(there))?.about).toBeUndefined();
    await b.s2s.core.deps.announceAbout();
    const sent = b.sent.length;
    await b.s2s.core.deps.announceAbout();
    expect(b.sent).toHaveLength(sent);
    profile.description = "  ";
    profile.projects = ["catalogue"];
    await b.s2s.core.deps.announceAbout();
    await until("the claims changed", async () => (await read())?.projects[0] === "catalogue");
    expect(await read()).toEqual({ projects: ["catalogue"] });
    expect((await c.s2s.contacts.get(ordinary.here))?.about).toBeUndefined();
    expect(b.sent.some((url) => url.includes(c.host))).toBe(false);
    expect((await b.http(owner, "DELETE", `/s2s/contacts/${there}`)).status).toBe(200);
    await until("b removed the assistant", async () => (await read()) === undefined);
});

test("a new grant sends the profile, withdrawing it clears the profile and stops even a queued retry", async () => {
    const profile = { description: "Sales", projects: ["shop"] };
    const a = await daemon("a");
    const b = await daemon("b", profile);
    const { here, there } = await pair(a, b, false);
    const change = async (control: boolean) => {
        expect((await b.http(owner, "POST", `/s2s/contacts/${there}`, { grants: { task: { control } } })).status).toBe(200);
    };
    const read = async () => (await a.s2s.contacts.get(here))?.about;
    await change(true);
    await until("the new grant reached a", async () => (await read())?.description === "Sales");
    b.intercept = () => new Response("", { status: 503 });
    profile.description = "New name";
    await b.s2s.core.deps.announceAbout();
    await until("the new profile waits", async () => (await b.s2s.outbox.list()).some((entry) => entry.attempts > 0));
    b.intercept = undefined;
    await change(false);
    await until("control withdrawn", async () => (await read()) === undefined);
    const sent = b.sent.length;
    await b.s2s.outbox.kickContact(there);
    await b.s2s.core.deps.announceAbout();
    expect(b.sent).toHaveLength(sent);
    expect(await read()).toBeUndefined();
});

test("the inbox clamps the contact's own words", async () => {
    const a = await daemon("a");
    const b = await daemon("b");
    const { here, there } = await pair(a, b, true);
    const read = async () => (await a.s2s.contacts.get(here))?.about;
    await until("the first profile arrived", async () => (await read()) !== undefined);
    const about = {
        description: `a\u0000b\n${"x".repeat(900)}`,
        projects: ["\t", "a\u001bb", "a b", "z".repeat(200), ...Array.from({ length: 30 }, (_, i) => String(i))],
    };
    const row = await b.s2s.contacts.get(there);
    if (row === undefined) {
        throw new Error("no paired contact");
    }
    await b.s2s.outbox.enqueue({ contact: row, payload: { kind: "contact.update", about } });
    await until("a read the long profile", async () => (await read())?.projects.length === 20);
    const result = await read();
    expect(result?.description).toBe(`a b ${"x".repeat(596)}`);
    expect(result?.projects.slice(0, 2)).toEqual(["a b", "z".repeat(120)]);
});

test("the viewer sees only their own new sandboxes, newest first, until they pair", async () => {
    const a = await daemon("a");
    const b = await daemon("b");
    const pending = a.s2s.core.deps.toConnect;
    const before = a.changes;
    await pending.remember("b-sandbox", owner);
    await pending.remember("first", other);
    await pending.remember("b-sandbox", other.toUpperCase());
    expect(a.changes).toBeGreaterThan(before);
    const list = (email: string | undefined) => a.http(email, "GET", "/s2s/contacts/to-connect");
    expect(await list(other)).toEqual({ status: 200, body: { sandboxes: ["b-sandbox", "first"] } });
    expect((await list(undefined)).status).toBe(403);
    await pair(a, b, false, other);
    expect((await list(other)).body).toEqual({ sandboxes: ["first"] });
    expect((await list(owner)).body).toEqual({ sandboxes: ["b-sandbox"] });
    await pair(a, b, false);
    expect((await list(owner)).body).toEqual({ sandboxes: [] });
});

test("pending pairings survive a restart and expire after a week, or for everyone on fleet removal", async () => {
    const a = await daemon("a");
    let now = 0;
    const reopen = () => fileToConnect(a.root, () => now, () => undefined);
    await reopen().remember("older", owner);
    now += 1;
    await Promise.all([reopen().remember("next", owner), reopen().remember("next", other)]);
    now = 7 * 24 * 60 * 60 * 1000;
    expect(await reopen().list(owner)).toEqual(["next"]);
    await reopen().forget("next");
    expect(await reopen().list(owner)).toEqual([]);
    expect(await reopen().list(other)).toEqual([]);
});
