import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AccessProfile } from "@intentic/sandbox-contract/schemas/access-profiles";
import type { OrgPolicy } from "@intentic/sandbox-contract/schemas/organisation";
import { pino } from "pino";
import { followOrgAccess } from "../../access/org-access.js";
import { createPrincipalChain } from "../../access/principal-chain.js";
import { createDomainEvents } from "../../seams/domain-events.js";
import { revisionOf } from "../../store/record-revision.js";
import { fileMembersStore } from "../auth.js";
import { createAuthConnections } from "../connections.js";
import { fileAccessProfiles } from "../principals/access-profiles-store.js";
import { createMediaTickets } from "../tokens/media-tickets.js";
import { createWsTickets } from "../tokens/ws-tickets.js";
import { profileGrant } from "./member-row.js";

// A person holding a shared access is read through it, as a bot and a role are: whoever changes it, here or on an
// organisation's console, changes what the person may do at once.

const FAY = "fay@example.com";
const WIDE: AccessProfile = { id: "clerk", agents: "run", credentials: { capabilities: ["github", "stripe"], secrets: [] }, tools: { shell: false } };

const setup = () => {
    const root = mkdtempSync(join(tmpdir(), "held-row-"));
    let policy: OrgPolicy | undefined = { orgId: "o", orgName: "Office", version: 1, sections: {}, profiles: [WIDE] };
    const profiles = fileAccessProfiles({ path: join(root, "profiles.json"), orgPolicy: { current: async () => policy } });
    const path = join(root, "members.json");
    return {
        path,
        profiles,
        members: fileMembersStore(path, profiles),
        orgSays: (held: AccessProfile[]): OrgPolicy => (policy = { orgId: "o", orgName: "Office", version: 2, sections: {}, profiles: held }),
    };
};

test("an organisation narrowing a shared access narrows the person, the bot and the turn alike", async () => {
    const { members, profiles, orgSays } = setup();
    await members.add(FAY, profileGrant(WIDE));
    const chain = createPrincipalChain({
        members,
        profiles,
        ownerEmail: async () => "ada@example.com",
        entry: () => undefined,
        services: { list: async () => [{ id: "bot", steward: "ada@example.com", profile: "clerk" }] },
    });
    orgSays([{ ...WIDE, agents: "off", credentials: { capabilities: ["github"], secrets: [] } }]);
    expect((await members.list())[0]).toMatchObject({ tier: "viewer", agents: "off", credentials: { capabilities: ["github"], secrets: [] }, profile: "clerk" });
    const held = await chain(undefined, { people: [FAY], services: ["bot"] });
    expect(held.kind === "limits" ? held.limits.filter((limit) => limit.credentials !== "all").map((limit) => limit.credentials) : held).toEqual([
        { capabilities: ["github"], secrets: [] },
        { capabilities: ["github"], secrets: [] },
    ]);
});

test("a shared access that is gone leaves its holder nothing, sign-in aside", async () => {
    const { members, orgSays } = setup();
    await members.add(FAY, { ...profileGrant(WIDE), emailSignIn: true, manages: ["people"] });
    orgSays([]);
    expect(await members.list()).toEqual([
        {
            email: FAY,
            tier: "viewer",
            areas: [],
            agents: "off",
            emailSignIn: true,
            credentials: { capabilities: [], secrets: [] },
            aiAccounts: [],
            profile: "clerk",
        },
    ]);
});

test("the file keeps the grant's answers for a build that reads no shared access, and a write is checked against what was read", async () => {
    const { path, members, orgSays } = setup();
    await members.add(FAY, profileGrant(WIDE));
    const read = revisionOf((await members.list())[0]);
    orgSays([{ ...WIDE, agents: "off" }]);
    expect(JSON.parse(readFileSync(path, "utf8")).members[0]).toMatchObject({ tier: "collaborator", tools: { shell: false }, profile: "clerk" });
    // The row it was made from no longer stands: the access behind it moved.
    await expect(members.add(FAY, { tier: "viewer", agents: "off" }, read)).rejects.toMatchObject({ name: "StaleRevision" });
    await members.add(FAY, { tier: "viewer", agents: "off", tools: "all" }, revisionOf((await members.list())[0]));
    expect((await members.list())[0]).not.toHaveProperty("tools");
});

test("an organisation's change closes what the holders' browsers hold, and nobody else's", async () => {
    const { members, orgSays } = setup();
    await members.add(FAY, profileGrant(WIDE));
    await members.add("vic@example.com", { tier: "viewer", agents: "off" });
    const connections = createAuthConnections();
    const closed: (string | undefined)[] = [];
    connections.onRevoke((email) => closed.push(email));
    const follow = followOrgAccess({
        members,
        auth: { connections } as never,
        wsTickets: createWsTickets(),
        mediaTickets: createMediaTickets(),
        events: createDomainEvents(() => undefined),
        logger: pino({ level: "silent" }),
    });
    await follow(orgSays([WIDE]));
    await follow(orgSays([WIDE]));
    expect(closed).toEqual([]);
    await follow(orgSays([{ ...WIDE, agents: "off" }]));
    expect(closed).toEqual([FAY]);
});
