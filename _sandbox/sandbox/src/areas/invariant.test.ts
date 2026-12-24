import type { Area } from "@intentic/sandbox-contract/schemas/areas";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import type { Member } from "../auth/auth.js";
import { memoryMembersStore, memoryAreasStore, memoryRolesStore } from "../harness/route-stores.testing.js";
import { checks } from "./invariant.js";

/* The roster names area ids, the manifest says what each holds, and the cards say where each works: three tracked,
   hand-editable files of one fact. */

const fail = (message: string): never => {
    throw new Error(message);
};

const run = async (index: number, areas: Area[], members: Member[], roles: Role[] = []): Promise<void> => {
    const check = checks({ areas: memoryAreasStore(areas), members: memoryMembersStore(members), roles: memoryRolesStore(roles) })[index];
    await check?.run({ moment: "sweep", fail });
};

const SUPPORT: Area[] = [{ id: "support", folders: ["support"] }];

// Fail-shut is the safe direction and therefore the silent one: that person's file tree simply empties, and nothing
// says why. The check is what turns it into a sentence. A grant naming no area at all is the whole workspace, not an orphan.
test("a grant naming an area that has been deleted is named, with whose grant it is", async () => {
    const members: Member[] = [
        { email: "fay@example.com", tier: "viewer", areas: ["support"] },
        { email: "vic@example.com", tier: "viewer" },
    ];
    await expect(run(0, SUPPORT, members)).resolves.toBeUndefined();
    await expect(run(0, [], members)).rejects.toThrow(/^fay@example.com → support: /);
});

// A guest reaches its assistants and nothing else. The grant route refuses a fence holding none; this catches the
// card's starting folder being edited, or the card deleted, long after the grant was made.
test("a guest whose areas hold no assistant is named, since it can sign in and then talk to nobody", async () => {
    const members: Member[] = [{ email: "dee@example.com", tier: "guest", areas: ["support"] }];
    await expect(run(1, SUPPORT, members, [{ id: "helper", capabilities: [], workspace: { startIn: "support" } }])).resolves.toBeUndefined();
    // Homed at the root, which no fence covers: the card exists and this guest still reaches none.
    await expect(run(1, SUPPORT, members, [{ id: "helper", capabilities: [] }])).rejects.toThrow(/^dee@example.com: /);
});

// The route refuses this shape; the file can still be edited around it, and a roster claiming a fence that enforces
// nothing is worse than one that claims none.
test("a maintainer row carrying areas is named, since nothing at that tier enforces them", async () => {
    await expect(run(2, [], [{ email: "mai@example.com", tier: "maintainer" }])).resolves.toBeUndefined();
    await expect(run(2, [], [{ email: "mai@example.com", tier: "maintainer", areas: ["support"] }])).rejects.toThrow(/^mai@example.com: /);
});
