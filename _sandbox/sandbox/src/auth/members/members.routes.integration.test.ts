import { WORKSPACE_ROOT } from "@intentic/constants";
import { createApp } from "../../app.js";
import { MemberConflictSchema, MembersRosterSchema } from "@intentic/sandbox-contract/schemas/members";
import { clientFor, postJson, proven } from "../../harness/route-client.testing.js";
import { services } from "../../harness/route-services.testing.js";
import { memoryAreasStore } from "../../harness/route-stores.testing.js";
import { fileMembersStore } from "../auth.js";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Granting a guest over /members: the grant names areas, and the daemon refuses one it could never honour — an
// unfenced guest, an area nobody wrote, and a fence no assistant works in.

const ownerApp = async () => {
    const members = fileMembersStore(join(await mkdtemp(join(tmpdir(), "members-")), "members.json"));
    const app = createApp(
        services({
            auth: { authorize: async () => proven(`ada@example.com`, `owner`), authorizeOwner: async () => undefined },
            ownerEmail: async () => `ada@example.com`,
            members,
            areas: memoryAreasStore([
                { id: `support`, folders: [`support`] },
                { id: `finance`, folders: [`finance`] },
            ]),
        }),
    );
    // One card, homed in the support folder: what makes `support` an area a guest can be fenced to, and `finance` one
    // it cannot.
    await clientFor(app, { bearer: `owner` }).roles.save({ id: `support`, capabilities: [], workspace: { startIn: `support` } });
    return { app, members };
};

test("a guest grant names at least one area, and the areas it names exist", async () => {
    const { app, members } = await ownerApp();
    expect((await postJson(app, "/members", { email: "dee@example.com", tier: "guest" })).status).toBe(400);
    expect((await postJson(app, "/members", { email: "dee@example.com", tier: "guest", areas: [] })).status).toBe(400);
    const missing = await postJson(app, "/members", { email: "dee@example.com", tier: "guest", areas: ["support", "sales"] });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ message: "no such area: sales" });
    expect(await members.list()).toEqual([]);

    const granted = await postJson(app, "/members", { email: "Dee@Example.com", tier: "guest", areas: ["support"] });
    expect(granted.status).toBe(200);
    expect(await granted.json()).toEqual({ members: [{ email: "dee@example.com", tier: "guest", areas: ["support"], revision: expect.any(String) }] });
});

// A guest reaches its assistants and nothing else, so a fence holding none is a sign-in to a chat that answers
// nothing. Every other tier has business in an area no card works in.
test("a guest fenced to areas no assistant works in is refused; another tier there is not", async () => {
    const { app, members } = await ownerApp();
    const stranded = await postJson(app, "/members", { email: "dee@example.com", tier: "guest", areas: ["finance"] });
    expect(stranded.status).toBe(400);
    expect(await stranded.json()).toMatchObject({ message: expect.stringContaining("no assistant works in those areas") });
    expect(await members.list()).toEqual([]);

    expect((await postJson(app, "/members", { email: "fay@example.com", tier: "viewer", areas: ["finance"] })).status).toBe(200);
});

// The role a home-only person's assistant wears: one card of the sandbox's, whatever areas it works in.
test("a home-only person's assistant is given one role this sandbox has", async () => {
    const { app, members } = await ownerApp();
    const grant = (assistants: string[] | "all") => postJson(app, "/members", { email: "bo@example.org", tier: "guest", agents: "home", areas: ["finance"], assistants });
    expect((await grant(["support"])).status).toBe(200);
    expect(await members.list()).toEqual([{ email: "bo@example.org", tier: "guest", agents: "home", areas: ["finance"], assistants: ["support"] }]);
    const unknown = await grant(["gone"]);
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toMatchObject({ message: "no such role: gone" });
    expect((await grant(["support", "other"])).status).toBe(400);

    // A re-grade that does not mention it keeps it; one to another way of working does not carry it over.
    expect((await postJson(app, "/members", { email: "bo@example.org", tier: "guest", agents: "home" })).status).toBe(200);
    expect((await members.list())[0]?.assistants).toEqual(["support"]);
    expect((await postJson(app, "/members", { email: "bo@example.org", tier: "guest", agents: "chat", areas: ["support"] })).status).toBe(200);
    expect((await members.list())[0]?.assistants).toBeUndefined();
});

// Home only: a guest whose one conversation is its own home, which needs no area or card to talk to; and the one tier
// whose answer to landing is its own, refused anywhere else so no agent ever holds more than its person.
test("a home-only grant needs no area, carries its answer to landing, and that answer is refused on anyone else", async () => {
    const { app, members } = await ownerApp();
    const granted = await postJson(app, "/members", { email: "Bo@Example.org", tier: "guest", agents: "home", lands: true });
    expect(granted.status).toBe(200);
    expect(await granted.json()).toEqual({ members: [{ email: "bo@example.org", tier: "guest", agents: "home", lands: true, revision: expect.any(String) }] });
    // Fenced to an area no card works in is no stranding here: their home is who they talk to.
    expect((await postJson(app, "/members", { email: "bo@example.org", tier: "guest", agents: "home", areas: ["finance"] })).status).toBe(200);
    expect(await members.list()).toEqual([{ email: "bo@example.org", tier: "guest", agents: "home", areas: ["finance"] }]);

    const elsewhere = await postJson(app, "/members", { email: "cy@example.org", tier: "collaborator", agents: "run", lands: true });
    expect(elsewhere.status).toBe(400);
    expect(await elsewhere.json()).toMatchObject({ message: expect.stringContaining("home-only") });
});

// Whether the platform's identity assertion opens the sandbox for a person is the owner's call per member, carried on
// the grant; a re-grade from an editor that predates it keeps what the row said.
test("a grant carries a member's email sign-in, a re-grade without it keeps it, and the owner can take it back", async () => {
    const { app } = await ownerApp();
    const allowed = await postJson(app, "/members", { email: "Bo@Example.org", tier: "viewer", emailSignIn: true });
    expect(await allowed.json()).toEqual({ members: [{ email: "bo@example.org", tier: "viewer", emailSignIn: true, revision: expect.any(String) }] });
    const regraded = await postJson(app, "/members", { email: "bo@example.org", tier: "collaborator" });
    expect(await regraded.json()).toEqual({ members: [{ email: "bo@example.org", tier: "collaborator", emailSignIn: true, revision: expect.any(String) }] });
    const withdrawn = await postJson(app, "/members", { email: "bo@example.org", tier: "collaborator", emailSignIn: false });
    expect(await withdrawn.json()).toEqual({ members: [{ email: "bo@example.org", tier: "collaborator", revision: expect.any(String) }] });
    expect((await postJson(app, "/members", { email: "bo@example.org", tier: "viewer", emailSignIn: "yes" })).status).toBe(400);
});

const FILM = join(WORKSPACE_ROOT, "film.mp4");

// A media or download ticket lives for hours; a person removed from the roster must not keep fetching with one.
test("removing a member drops the media tickets they minted, and nobody else's", async () => {
    const path = join(await mkdtemp(join(tmpdir(), "members-")), "members.json");
    const members = fileMembersStore(path);
    await members.add("dee@example.com", { tier: "viewer" });
    const owned = services({
        auth: { authorize: async () => proven(`ada@example.com`, `owner`), authorizeOwner: async () => undefined },
        ownerEmail: async () => `ada@example.com`,
        members,
    });
    const dee = owned.mediaTickets.mint(FILM, undefined, "dee@example.com").ticket;
    const ada = owned.mediaTickets.mint(FILM, undefined, "ada@example.com").ticket;

    const removed = await createApp(owned).request("/members", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "dee@example.com" }),
    });
    expect(removed.status).toBe(200);
    expect(owned.mediaTickets.valid(dee, FILM)).toBe(false);
    expect(owned.mediaTickets.valid(ada, FILM)).toBe(true);
});

// A roster this build cannot read is refused rather than replaced: the grant answers as this sandbox's fault to fix,
// and the file stays as it was.
test("a grant over a roster that cannot be read answers 503 and leaves the file as it was", async () => {
    const path = join(await mkdtemp(join(tmpdir(), "members-")), "members.json");
    await writeFile(path, "{ this is not json", "utf8");
    const unreadable = createApp(
        services({
            auth: { authorize: async () => proven(`ada@example.com`, `owner`), authorizeOwner: async () => undefined },
            ownerEmail: async () => `ada@example.com`,
            members: fileMembersStore(path),
        }),
    );
    const granted = await postJson(unreadable, "/members", { email: "fay@example.com", tier: "viewer" });
    expect(granted.status).toBe(503);
    expect(await granted.json()).toMatchObject({ message: expect.stringContaining("members.json could not be read by this build") });
    expect(await readFile(path, "utf8")).toBe("{ this is not json");
});

// What a person's conversations may spend rides on the grant: `all` lifts a reach, a list sets one, and a re-grade that
// never mentions it keeps it, so an editor that predates the field can never widen it. A maintainer may be held to one
// too: managing the sandbox and spending all of it are separate answers.
test("a grant sets, keeps and lifts what a person's conversations may spend, a maintainer's included", async () => {
    const { app, members } = await ownerApp();
    const reach = { capabilities: ["github"], secrets: ["DATABASE_URL"] };
    expect((await postJson(app, "/members", { email: "bob@example.com", tier: "collaborator", credentials: reach })).status).toBe(200);
    expect((await postJson(app, "/members", { email: "bob@example.com", tier: "viewer" })).status).toBe(200);
    expect(await members.list()).toEqual([{ email: "bob@example.com", tier: "viewer", credentials: reach }]);

    expect((await postJson(app, "/members", { email: "bob@example.com", tier: "maintainer", credentials: reach })).status).toBe(200);
    expect(await members.list()).toEqual([{ email: "bob@example.com", tier: "maintainer", credentials: reach }]);

    // Graded up to maintainer without naming a reach, the row keeps it: silence never widens what they spend.
    expect((await postJson(app, "/members", { email: "bob@example.com", tier: "collaborator", credentials: reach })).status).toBe(200);
    expect((await postJson(app, "/members", { email: "bob@example.com", tier: "maintainer" })).status).toBe(200);
    expect(await members.list()).toEqual([{ email: "bob@example.com", tier: "maintainer", credentials: reach }]);

    expect((await postJson(app, "/members", { email: "bob@example.com", tier: "maintainer", credentials: "all" })).status).toBe(200);
    expect(await members.list()).toEqual([{ email: "bob@example.com", tier: "maintainer" }]);
    expect((await postJson(app, "/members", { email: "bob@example.com", tier: "collaborator", credentials: reach })).status).toBe(200);
    expect((await postJson(app, "/members", { email: "bob@example.com", tier: "collaborator", credentials: "all" })).status).toBe(200);
    expect(await members.list()).toEqual([{ email: "bob@example.com", tier: "collaborator" }]);
});

// A maintainer still runs every tool and holds its authority as a person, never through a shared profile.
test("a maintainer is refused a tool ceiling and a profile", async () => {
    const { app, members } = await ownerApp();
    const tools = await postJson(app, "/members", { email: "bob@example.com", tier: "maintainer", tools: { shell: false } });
    expect(tools.status).toBe(400);
    expect(await tools.json()).toMatchObject({ message: expect.stringContaining("its tools cannot be limited") });
    const profiled = await postJson(app, "/members", { email: "bob@example.com", tier: "maintainer", profile: "interns" });
    expect(profiled.status).toBe(400);
    expect(await profiled.json()).toMatchObject({ message: expect.stringContaining("never through shared access") });
    expect(await members.list()).toEqual([]);
});

// Which AI accounts a person's conversations run on rides on the grant the same way: `all` lifts the list, a list sets
// it, a re-grade that never mentions it keeps it, and a maintainer may hold one, so someone can manage the sandbox (add
// providers included) while paying only with the accounts they were given. The person's own editor is told it.
test("a grant sets, keeps and lifts the AI accounts a person runs on, a maintainer's included, and tells them", async () => {
    const { app, members } = await ownerApp();
    const accounts = ["claude:work", "endpoint/my-endpoint"];
    expect((await postJson(app, "/members", { email: "bob@example.com", tier: "collaborator", aiAccounts: accounts })).status).toBe(200);
    expect((await postJson(app, "/members", { email: "bob@example.com", tier: "viewer" })).status).toBe(200);
    expect(await members.list()).toEqual([{ email: "bob@example.com", tier: "viewer", aiAccounts: accounts }]);

    const self = createApp(
        services({
            auth: { authorize: async () => ({ ...proven(`bob@example.com`, `viewer`), agents: `off`, edits: `none` }), authorizeOwner: async () => undefined },
            ownerEmail: async () => `ada@example.com`,
            members,
        }),
    );
    expect(await (await self.request("/members/self", { headers: { authorization: "Bearer bob" } })).json()).toMatchObject({ aiAccounts: accounts });

    expect((await postJson(app, "/members", { email: "bob@example.com", tier: "maintainer", aiAccounts: ["claude:work"] })).status).toBe(200);
    expect(await members.list()).toEqual([{ email: "bob@example.com", tier: "maintainer", aiAccounts: ["claude:work"] }]);
    const managing = createApp(
        services({
            auth: { authorize: async () => proven(`bob@example.com`, `maintainer`), authorizeOwner: async () => undefined },
            ownerEmail: async () => `ada@example.com`,
            members,
        }),
    );
    expect(await (await managing.request("/members/self", { headers: { authorization: "Bearer bob" } })).json()).toMatchObject({
        tier: "maintainer",
        aiAccounts: ["claude:work"],
    });

    expect((await postJson(app, "/members", { email: "bob@example.com", tier: "collaborator", aiAccounts: "all" })).status).toBe(200);
    expect(await members.list()).toEqual([{ email: "bob@example.com", tier: "collaborator" }]);
});

// Access is three answers, and the role a grant names must be the tier they make: a person who sees the whole workspace
// and edits one area of it, with agents off, is a writer; the same answers named as anything else are refused.
test("a grant carries agents and edit areas, and its role must be the tier they make", async () => {
    const { app, members } = await ownerApp();
    const editor = { email: "eli@example.com", tier: "writer", agents: "off", edit: ["support"] };
    expect((await postJson(app, "/members", editor)).status).toBe(200);
    expect(await members.list()).toEqual([{ email: "eli@example.com", tier: "writer", agents: "off", edit: ["support"] }]);

    const misnamed = await postJson(app, "/members", { ...editor, tier: "collaborator" });
    expect(misnamed.status).toBe(400);
    expect(await misnamed.json()).toMatchObject({ message: "the tier does not match the access granted, which makes a writer" });

    // Editing reaches only where they can see, and every area named for editing exists.
    const unseen = await postJson(app, "/members", { ...editor, areas: ["finance"] });
    expect(unseen.status).toBe(400);
    expect(await unseen.json()).toMatchObject({ message: expect.stringContaining("support is not among their areas") });
    expect((await postJson(app, "/members", { ...editor, edit: ["sales"] })).status).toBe(400);
    expect((await postJson(app, "/members", { ...editor, areas: ["support"], edit: "all" })).status).toBe(400);
});

// The editor asks what its own grant allows; the answer is the request's own identity, never the roster's raw row.
test("GET /members/self answers the caller's own access", async () => {
    const owned = await ownerApp();
    expect(await (await owned.app.request("/members/self", { headers: { authorization: "Bearer owner" } })).json()).toEqual({
        tier: "owner",
        agents: "run",
        edit: "all",
        lands: true,
        manages: ["people", "secrets", "privacy", "ownAccounts"],
    });
    const members = fileMembersStore(join(await mkdtemp(join(tmpdir(), "members-")), "members.json"));
    const app = createApp(
        services({
            auth: {
                authorize: async () => ({ ...proven(`eli@example.com`, `writer`), agents: `off`, edits: [`support`] }),
                authorizeOwner: async () => undefined,
            },
            ownerEmail: async () => `ada@example.com`,
            members,
        }),
    );
    expect(await (await app.request("/members/self", { headers: { authorization: "Bearer eli" } })).json()).toEqual({
        tier: "writer",
        agents: "off",
        edit: ["support"],
    });
    // A home-only member is told whether their home's work lands by itself, which is whether they may land it.
    const homeOnly = createApp(
        services({
            auth: {
                authorize: async () => ({ ...proven(`bo@example.com`, `guest`), agents: `home`, edits: `none`, lands: true }),
                authorizeOwner: async () => undefined,
            },
            ownerEmail: async () => `ada@example.com`,
            members,
        }),
    );
    expect(await (await homeOnly.request("/members/self", { headers: { authorization: "Bearer bo" } })).json()).toEqual({
        tier: "guest",
        agents: "home",
        edit: "none",
        lands: true,
    });
});

// People & access below Full access: anyone else's access but never Full access, never a Full access person's, never
// the holder's own, and only the rights the holder has. Full access changes anyone's, their own included.
test("someone given People & access manages the roster within its bounds, and Full access without them", async () => {
    const members = fileMembersStore(join(await mkdtemp(join(tmpdir(), "members-")), "members.json"));
    await members.add("lee@example.com", { tier: "collaborator", agents: "run", manages: ["people"] });
    await members.add("max@example.com", { tier: "maintainer" });
    const as = (caller: ReturnType<typeof proven>) =>
        createApp(services({ auth: { authorize: async () => caller, authorizeOwner: async () => undefined }, ownerEmail: async () => `ada@example.com`, members }));
    const lead = as({ ...proven(`lee@example.com`, `collaborator`), manages: [`people`] });
    expect((await lead.request("/members", { headers: { authorization: "Bearer lee" } })).status).toBe(200);
    expect((await postJson(lead, "/members", { email: "new@example.com", tier: "viewer", agents: "off" })).status).toBe(200);
    expect((await postJson(lead, "/members", { email: "new@example.com", tier: "maintainer" })).status).toBe(403);
    expect((await postJson(lead, "/members", { email: "max@example.com", tier: "viewer", agents: "off" })).status).toBe(403);
    expect((await postJson(lead, "/members", { email: "lee@example.com", tier: "writer", agents: "run", edit: "all" })).status).toBe(403);
    expect((await postJson(lead, "/members", { email: "new@example.com", tier: "viewer", agents: "off", manages: ["secrets"] })).status).toBe(403);
    expect((await postJson(lead, "/members", { email: "new@example.com", tier: "viewer", agents: "off", manages: ["people"] })).status).toBe(200);
    const plain = as(proven(`cy@example.com`, `collaborator`));
    expect((await plain.request("/members", { headers: { authorization: "Bearer cy" } })).status).toBe(403);
    const full = as(proven(`max@example.com`, `maintainer`));
    expect((await postJson(full, "/members", { email: "max@example.com", tier: "collaborator", agents: "run", manages: ["secrets"] })).status).toBe(200);
    expect((await members.list()).find((member) => member.email === "max@example.com")).toMatchObject({ tier: "collaborator", manages: ["secrets"] });
    expect((await members.list()).find((member) => member.email === "new@example.com")).toMatchObject({ tier: "viewer", manages: ["people"] });
});

// A person's access is granted whole from the row the Access screen read (sandbox-contract schemas/revisions.ts): a grant
// names the revision the roster gave, and a row another manager or a second window changed since is answered 409 with
// how it now stands, nothing written. A grant naming none is taken as every grant before revisions was.
describe("a grant made from the revision the roster gave", () => {
    const rowOf = async (app: Awaited<ReturnType<typeof ownerApp>>["app"], email: string) =>
        MembersRosterSchema.parse(await (await app.request("/members")).json()).members.find((member) => member.email === email);

    test("is written, and its answer carries the row at the revision the roster then reads", async () => {
        const { app } = await ownerApp();
        await postJson(app, "/members", { email: "bo@example.org", tier: "viewer" });
        const read = await rowOf(app, "bo@example.org");
        const granted = await postJson(app, "/members", { email: "bo@example.org", tier: "viewer", emailSignIn: true, revision: read?.revision });
        expect(granted.status).toBe(200);
        const answered = MembersRosterSchema.parse(await granted.json()).members[0];
        expect(answered).toEqual({ email: "bo@example.org", tier: "viewer", emailSignIn: true, revision: (await rowOf(app, "bo@example.org"))?.revision });
        expect(answered?.revision).not.toBe(read?.revision);
    });

    test("is refused with the row as it stands once somebody else changed it, and writes nothing", async () => {
        const { app, members } = await ownerApp();
        await postJson(app, "/members", { email: "bo@example.org", tier: "viewer" });
        const read = await rowOf(app, "bo@example.org");
        await postJson(app, "/members", { email: "bo@example.org", tier: "viewer", areas: ["support"] });
        const stale = await postJson(app, "/members", { email: "bo@example.org", tier: "viewer", emailSignIn: true, revision: read?.revision });
        expect(stale.status).toBe(409);
        const now = await rowOf(app, "bo@example.org");
        expect(MemberConflictSchema.parse((await stale.json()).data)).toEqual({ reason: "stale", current: { email: "bo@example.org", tier: "viewer", areas: ["support"], revision: now?.revision ?? "" } });
        expect(await members.list()).toEqual([{ email: "bo@example.org", tier: "viewer", areas: ["support"] }]);
    });

    test("is refused, not granted back, once the person was removed since", async () => {
        const { app, members } = await ownerApp();
        await postJson(app, "/members", { email: "bo@example.org", tier: "viewer" });
        const read = await rowOf(app, "bo@example.org");
        await members.remove("bo@example.org");
        const stale = await postJson(app, "/members", { email: "bo@example.org", tier: "viewer", revision: read?.revision });
        expect(stale.status).toBe(409);
        expect(MemberConflictSchema.parse((await stale.json()).data).current).toBeUndefined();
        expect(await members.list()).toEqual([]);
    });

    test("naming none writes over whatever the row holds, as a grant always did", async () => {
        const { app, members } = await ownerApp();
        await postJson(app, "/members", { email: "bo@example.org", tier: "viewer", areas: ["support"] });
        expect((await postJson(app, "/members", { email: "bo@example.org", tier: "viewer" })).status).toBe(200);
        expect(await members.list()).toEqual([{ email: "bo@example.org", tier: "viewer" }]);
    });
});

// The agent that looks after a managed phone works here for whoever carries it, so their access does not go while the
// phone is still held.
test("somebody whose phone is managed from here cannot give up their access until it is let go", async () => {
    const members = fileMembersStore(join(await mkdtemp(join(tmpdir(), "members-")), "members.json"));
    await members.add("sam@example.com", { tier: "guest", agents: "home" });
    const held = { management: "accepted" };
    const phone = { phone: "pixel", manager: "Pat", config: { managed: true, user: "sam@example.com" }, held };
    const app = createApp(
        services({
            auth: { authorize: async () => proven("sam@example.com", "guest"), authorizeOwner: async () => undefined },
            ownerEmail: async () => "ada@example.com",
            members,
            phoneRules: { list: async ({ email }: { readonly email?: string }) => (email === "sam@example.com" ? [phone] : []) } as never,
        }),
    );
    const leave = () => app.request("/members/self", { method: "DELETE", headers: { authorization: "Bearer sam" } });
    const refused = await leave();
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ message: expect.stringContaining("managed from this sandbox by Pat") });
    expect(await members.list()).toHaveLength(1);

    held.management = "none";
    expect((await leave()).status).toBe(200);
    expect(await members.list()).toEqual([]);
});
