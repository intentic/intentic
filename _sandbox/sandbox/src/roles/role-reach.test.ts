import { FULL_ACCESS_ROLE, NO_ACCOUNTS_ROLE, type Role } from "@intentic/sandbox-contract/schemas/roles";
import type { ProvenCaller } from "../auth/auth.js";
import { memoryRolesStore } from "../harness/route-stores.testing.js";
import { assistantsRefusal, reachableRoles, refuseUnlessReachable } from "./role-reach.js";
import { OWNER_REACH } from "../auth/actor.js";

// Which roles a person's folders hand over. The rule itself is the contract's role-home test; what is pinned here is that
// it is asked of the folders an access names, and what each tier is refused.

const ROLES: readonly Role[] = [
    { id: "helper", capabilities: [], workspace: { startIn: "support" } },
    { id: "books", capabilities: [], workspace: { startIn: "finance" } },
    // Homed nowhere: an everywhere role, which only an unfenced caller reaches.
    { id: "anyone", capabilities: [] },
];

const services = (roles: readonly Role[] = ROLES) => ({
    roles: memoryRolesStore([...roles]),
});

const caller = (role: ProvenCaller["tier"], areas?: readonly string[]): ProvenCaller => ({
    email: "dee@example.com",
    tier: role,
    methods: ["google"],
    ...(areas === undefined ? {} : { areas }),
});

test.each([
    ["no fence", undefined, ["helper", "books", "anyone"]],
    ["one folder", ["support/"], ["helper"]],
    ["two folders", ["support/", "finance/"], ["helper", "books"]],
    ["a folder no role works in", ["marketing/"], []],
    // Fail-shut: an area of old, which is no folder, narrows its holder rather than releasing them.
    ["an entry that is no folder", ["support"], []],
])("a holder of %s reaches the roles homed there", async (_what, areas, expected) => {
    expect((await reachableRoles(services(), areas)).map((role) => role.id)).toEqual(expected);
});

describe("refuseUnlessReachable", () => {
    test("a caller may wear a role their folders reach, and not one they do not", async () => {
        await expect(refuseUnlessReachable(services(), caller("collaborator", ["support/"]), "helper")).resolves.toBeUndefined();
        await expect(refuseUnlessReachable(services(), caller("collaborator", ["support/"]), "books")).rejects.toThrow(
            /"books" does not work in the part of the workspace you hold; yours are: helper/,
        );
    });

    test("a guest names a role or is refused, and the refusal offers what it does hold", async () => {
        await expect(refuseUnlessReachable(services(), caller("guest", ["support/"]), "helper")).resolves.toBeUndefined();
        await expect(refuseUnlessReachable(services(), caller("guest", ["support/"]), undefined)).rejects.toThrow(
            /a guest speaks through one of its assistants: yours are: helper/,
        );
    });

    // A built-in lives nowhere, so no fence could hold it; a fenced collaborator wears it as they wear no role at all,
    // inside their own folders. A guest is handed neither: Full access is every account, No accounts the whole toolbox.
    test("anyone but a guest may wear a built-in, fenced or not", async () => {
        for (const builtIn of [FULL_ACCESS_ROLE, NO_ACCOUNTS_ROLE]) {
            await expect(refuseUnlessReachable(services(), caller("collaborator", ["support/"]), builtIn)).resolves.toBeUndefined();
            await expect(refuseUnlessReachable(services(), caller("owner"), builtIn)).resolves.toBeUndefined();
            await expect(refuseUnlessReachable(services(), caller("guest", ["support/"]), builtIn)).rejects.toThrow(
                /a guest speaks through one of its assistants: yours are: helper/,
            );
        }
    });

    test("an unfenced caller, and one naming no role at all, are asked nothing", async () => {
        await expect(refuseUnlessReachable(services(), caller("owner"), "books")).resolves.toBeUndefined();
        await expect(refuseUnlessReachable(services(), caller("collaborator"), undefined)).resolves.toBeUndefined();
        await expect(refuseUnlessReachable(services(), caller("collaborator", ["support/"]), undefined)).resolves.toBeUndefined();
        await expect(refuseUnlessReachable(services(), OWNER_REACH, "books")).resolves.toBeUndefined();
    });
});

describe("a chatting guest's own assistants", () => {
    const WITH_DESK: readonly Role[] = [...ROLES, { id: "desk", capabilities: [], workspace: { startIn: "support/desk" } }];

    test("narrow what the folders hold, and never add one outside them", async () => {
        const reached = await reachableRoles(services(WITH_DESK), ["support/"], ["desk", "books"]);
        expect(reached.map((role) => role.id)).toEqual(["desk"]);
    });

    test("are refused when one is unknown or works outside the folders", async () => {
        await expect(assistantsRefusal(services(WITH_DESK), ["support/"], ["desk"])).resolves.toBeUndefined();
        await expect(assistantsRefusal(services(WITH_DESK), ["support/"], ["nobody"])).resolves.toBe("no such assistant: nobody");
        await expect(assistantsRefusal(services(WITH_DESK), ["support/"], ["books"])).resolves.toBe(
            "books does not work in those folders: a guest's chat works inside the guest's own folders, so an assistant has to start in one of them",
        );
    });

    test("hold a guest to the ones listed when it names a role", async () => {
        const guest: ProvenCaller = { ...caller("guest", ["support/"]), assistants: ["desk"] };
        await expect(refuseUnlessReachable(services(WITH_DESK), guest, "desk")).resolves.toBeUndefined();
        await expect(refuseUnlessReachable(services(WITH_DESK), guest, "helper")).rejects.toThrow(/"helper" does not work in the part of the workspace you hold; yours are: desk/);
    });
});
