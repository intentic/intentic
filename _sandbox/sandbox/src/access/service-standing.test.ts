import type { AccessProfile } from "@intentic/sandbox-contract/schemas/access-profiles";
import type { Service } from "@intentic/sandbox-contract/schemas/services";
import type { Member } from "../auth/auth.js";
import { memoryAccessProfiles, memoryMembersStore, memoryServicesStore } from "../harness/route-stores.testing.js";
import { serviceStanding } from "./service-standing.js";

// A service may run while its steward, its record and its profile all stand; its run is born inside the steward's folders
// held under the profile's.

const OWNER = "ada@example.com";

const roster: Member[] = [
    { email: "bob@example.com", tier: "collaborator", areas: ["site/", "docs/"] },
    { email: "vic@example.com", tier: "viewer" },
];
const profiles: AccessProfile[] = [{ id: "site-only", areas: ["site/", "shop/"] }];
const OWNERS: Service = { id: "owners", steward: OWNER, profile: "site-only" };
const BOBS: Service = { id: "bobs", steward: "bob@example.com", profile: "site-only" };
const BOB_PLAIN: Service = { id: "bob-plain", steward: "bob@example.com" };
const services: Service[] = [
    OWNERS,
    BOBS,
    BOB_PLAIN,
    { id: "viewers", steward: "vic@example.com" },
    { id: "orphan", label: "Orphan", steward: "gone@example.com" },
    { id: "lost", label: "Lost", steward: OWNER, profile: "deleted" },
];

const deps = {
    services: memoryServicesStore(services),
    accessProfiles: memoryAccessProfiles(profiles),
    members: memoryMembersStore(roster),
    ownerEmail: async () => OWNER,
};

test("the owner's service runs inside its profile's folders", async () => {
    await expect(serviceStanding(deps, "owners")).resolves.toEqual({ ok: true, service: OWNERS, areas: ["site/", "shop/"] });
});

test("a member's service runs inside the folders both the member and the profile hold, or the member's alone", async () => {
    await expect(serviceStanding(deps, "bobs")).resolves.toEqual({ ok: true, service: BOBS, areas: ["site/"] });
    await expect(serviceStanding(deps, "bob-plain")).resolves.toEqual({ ok: true, service: BOB_PLAIN, areas: ["site/", "docs/"] });
});

test.each([
    ["a service that is gone", "ghost", `the bot "ghost", which this sandbox no longer has`],
    ["a steward who left", "orphan", "gone@example.com, who no longer has access"],
    ["a steward who does not run agents", "viewers", "vic@example.com, who does not run agents here"],
    ["a profile that is gone", "lost", `whose shared access "deleted" no longer exists`],
])("%s is refused with why", async (_what, id, reason) => {
    await expect(serviceStanding(deps, id)).resolves.toEqual({ ok: false, reason: expect.stringContaining(reason) });
});
