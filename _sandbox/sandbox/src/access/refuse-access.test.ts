import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import type { OrgPolicy } from "@intentic/sandbox-contract/schemas/organisation";
import type { MemberAccess } from "@intentic/sandbox-contract/schemas/members";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../composition.js";
import { memoryAccessProfiles, memoryMembersStore, memoryRolesStore } from "../harness/route-stores.testing.js";
import { type AccessAsked, refuseAccess } from "./refuse-access.js";

// What no access may say, asked of a person's own answers and of a shared one through the same door.

const ROLES: Role[] = [{ id: "helper", capabilities: [], workspace: { startIn: "support" } }];
const RUNS: MemberAccess = { see: undefined, edit: "all", agents: "run", manage: false };

const deps = (policy?: OrgPolicy) => ({
    roles: memoryRolesStore(ROLES),
    members: memoryMembersStore([{ email: "fay@example.com", tier: "viewer", areas: ["support/"] }]),
    accessProfiles: memoryAccessProfiles([{ id: "writers", agents: "off", edit: ["web/pages/"] }]),
    ...(policy === undefined ? {} : { orgPolicy: unstubbed<NonNullable<Services["orgPolicy"]>>("orgPolicy", { current: async () => policy }) }),
});

const ask = (access: Partial<MemberAccess>, over: Partial<AccessAsked> = {}, policy?: OrgPolicy) =>
    refuseAccess(deps(policy), { access: { ...RUNS, ...access }, assistants: undefined, by: "ada@example.com", ...over });

test.each([
    ["the whole workspace", {}],
    ["a folder", { see: ["support/"], edit: ["support/faq/"] }],
    ["a chat somebody answers", { agents: "chat", edit: "none", see: ["support/"] }],
    ["a home-only person kept to a folder no assistant works in", { agents: "home", edit: "none", see: ["marketing/"] }],
] satisfies [string, Partial<MemberAccess>][])("%s is given", async (_what, access) => {
    await expect(ask(access)).resolves.toBeUndefined();
});

test.each([
    ["an area of old", { see: ["support"], edit: "none" }, "access is given in folders now"],
    ["a folder outside the workspace", { see: ["../etc/"], edit: "none" }, "inside the workspace"],
    ["the sandbox's own configuration", { see: [".intentic/config/"], edit: "none" }, "configuration"],
    ["editing outside what is seen", { see: ["support/"], edit: ["web/"] }, "web"],
    ["a chat nobody answers", { agents: "chat", edit: "none", see: ["marketing/"] }, "nobody to talk to"],
] satisfies [string, Partial<MemberAccess>, string][])("%s is refused", async (_what, access, why) => {
    await expect(ask(access)).resolves.toContain(why);
});

test("a listed assistant has to exist and work in the folders", async () => {
    const chat = { agents: "chat", edit: "none", see: ["support/"] } as const;
    await expect(ask(chat, { assistants: ["helper"] })).resolves.toBeUndefined();
    await expect(ask(chat, { assistants: ["nobody"] })).resolves.toContain("nobody");
});

// The section an organisation holds is which folders are given out: what this sandbox already gives stays givable, to
// anyone and as a part of it, and only the organisation's own admins widen it.
test("an organisation holding the folders lets the ones already given be given again, and no other", async () => {
    const policy: OrgPolicy = { orgId: "org-1", orgName: "Urząd Gminy", version: 1, sections: { areas: "locked" }, admins: ["boss@gmina.test"] };
    await expect(ask({ see: ["support/"], edit: ["support/faq/"] }, {}, policy)).resolves.toBeUndefined();
    await expect(ask({ see: ["web/pages/"], edit: "none" }, {}, policy)).resolves.toBeUndefined();
    await expect(ask({}, {}, policy)).resolves.toBeUndefined();
    // Wider than what was given: the folder above it.
    await expect(ask({ see: ["web/"], edit: "none" }, {}, policy)).resolves.toContain("Urząd Gminy");
    await expect(ask({ see: ["web/"], edit: "none" }, { by: "boss@gmina.test" }, policy)).resolves.toBeUndefined();
});
