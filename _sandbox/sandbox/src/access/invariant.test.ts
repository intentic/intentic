import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import type { Member } from "../auth/auth.js";
import { memoryAccessProfiles, memoryMembersStore, memoryRolesStore, memoryServicesStore } from "../harness/route-stores.testing.js";
import { checks } from "./invariant.js";

/* The roster names folders and the cards say where each works: two hand-editable files of one fact. */

const fail = (message: string): never => {
    throw new Error(message);
};

const run = async (name: string, members: Member[], roles: Role[] = []): Promise<void> => {
    const check = checks({
        accessProfiles: memoryAccessProfiles(),
        services: memoryServicesStore(),
        members: memoryMembersStore(members),
        roles: memoryRolesStore(roles),
        ownerEmail: async () => undefined,
    }).find((entry) => entry.name === name);
    expect(check).toMatchObject({ name });
    await check?.run({ moment: "sweep", fail });
};

// Fail-shut is the safe direction and therefore the silent one: that person's file tree simply empties, and nothing
// says why. The check is what turns it into a sentence. A grant naming no folder at all is the whole workspace.
test("an entry that is no folder is named, with whose it is", async () => {
    await expect(run("every-named-folder-is-one", [{ email: "fay@example.com", tier: "viewer", areas: ["support/"] }, { email: "vic@example.com", tier: "viewer" }])).resolves.toBeUndefined();
    await expect(run("every-named-folder-is-one", [{ email: "fay@example.com", tier: "viewer", areas: ["support"] }])).rejects.toThrow(/^fay@example.com → support: /);
});

// A guest reaches its assistants and nothing else. The grant route refuses folders holding none; this catches the
// card's starting folder being edited, or the card deleted, long after the grant was made.
test("a guest whose folders hold no assistant is named, since it can sign in and then talk to nobody", async () => {
    const members: Member[] = [{ email: "dee@example.com", tier: "guest", areas: ["support/"] }];
    await expect(run("every-guest-reaches-an-assistant", members, [{ id: "helper", capabilities: [], workspace: { startIn: "support" } }])).resolves.toBeUndefined();
    // Homed at the root, which no fence covers: the card exists and this guest still reaches none.
    await expect(run("every-guest-reaches-an-assistant", members, [{ id: "helper", capabilities: [] }])).rejects.toThrow(/^dee@example.com: /);
});

// The route refuses this shape; the file can still be edited around it, and a roster claiming a fence that enforces
// nothing is worse than one that claims none.
test("a maintainer row naming folders is named, since nothing at that tier enforces them", async () => {
    await expect(run("no-maintainer-is-fenced", [{ email: "mai@example.com", tier: "maintainer" }])).resolves.toBeUndefined();
    await expect(run("no-maintainer-is-fenced", [{ email: "mai@example.com", tier: "maintainer", areas: ["support/"] }])).rejects.toThrow(/^mai@example.com: /);
});
