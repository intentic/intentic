import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AccessProfile } from "@intentic/sandbox-contract/schemas/access-profiles";
import { type Role, STARTING_ROLE } from "@intentic/sandbox-contract/schemas/roles";
import { writeRolePrompt } from "../../roles/role-kit.js";
import { carry, itemOf, LISTING, removeSandboxes, sandboxAt, stateOf, takeBack, type TestSandbox } from "./kinds.testing.js";
import { roleKind } from "./role-kind.js";

afterEach(removeSandboxes);

const ID = "role:writer";
const MODEL = { provider: "claude", model: "claude-haiku-4-5" } as const;

const holding = async (role: Partial<Role> | undefined, prompt?: string, limits: readonly AccessProfile[] = []): Promise<TestSandbox> => {
    const sandbox = await sandboxAt({ providerAccounts: async () => [], members: { list: async () => [] } as never });
    if (role !== undefined) {
        await sandbox.services.roles.upsert({ id: "writer", label: "Writer", capabilities: [], ...role });
    }
    if (prompt !== undefined) {
        await writeRolePrompt(sandbox.work, "writer", "Writer", prompt);
    }
    for (const limit of limits) {
        await sandbox.services.accessProfiles.upsert(limit);
    }
    return sandbox;
};
const promptOf = async ({ work }: TestSandbox) =>
    await readFile(join(work, ".intentic/config/roles/writer/PROMPT.md"), "utf8").catch(() => undefined);
const profilesOf = async ({ services }: TestSandbox) =>
    (await services.accessProfiles.list()).map(({ id, roles, credentials }) => ({ id, roles, credentials }));

test("a role arrives with its prompt, its models and its limits, and undoing leaves nothing of it", async () => {
    const from = await holding({ brief: "Writes" }, "Write plainly.", [
        { id: "small", credentials: { capabilities: ["blog"], secrets: [] }, roles: ["writer", "someone-else"] },
    ]);
    await from.services.sandboxSettings.patch(() => ({
        modelSetups: [{ id: "setup-1", name: "Quick", pins: [{ ...MODEL, account: "there" }] }],
        roleSetups: { "role-writer": "setup-1" },
    }));
    const to = await holding(undefined);
    const [source, target] = [roleKind(from.services), roleKind(to.services)];
    const { packed, placed, again } = await carry(source, { kind: target, at: to }, ID);
    expect(await again()).toEqual(placed);
    expect(JSON.stringify(packed.document)).not.toContain('"there"');
    expect(await promptOf(to)).toBe("Write plainly.\n");
    expect(await profilesOf(to)).toEqual([{ id: "small", roles: ["writer"], credentials: { capabilities: ["blog"], secrets: [] } }]);
    const { modelSetups, roleSetups } = await to.services.sandboxSettings.get();
    expect(modelSetups.find((setup) => setup.id === roleSetups?.["role-writer"])?.pins).toEqual([MODEL]);
    expect(stateOf((await itemOf(source, ID))!, await itemOf(target, ID))).toBe("same");

    await takeBack(target, ID, placed);
    // Only the role every sandbox starts with.
    expect((await target.list(LISTING)).map(({ id }) => id)).toEqual([`role:${STARTING_ROLE.id}`]);
    expect(await promptOf(to)).toBe(undefined);
    expect(await profilesOf(to)).toEqual([]);
    expect((await to.services.sandboxSettings.get()).roleSetups?.["role-writer"]).toBe(undefined);
});

test("over a role that is here its own limits stay beside the ones that came, and undoing brings all of it back", async () => {
    const from = await holding({ brief: "Theirs" }, "Theirs.", [{ id: "small", areas: ["blog/"], roles: ["writer"] }]);
    const to = await holding({ brief: "Ours" }, "Ours.", [
        { id: "small", areas: ["shop/"], roles: ["cashier"] },
        { id: "strict", tools: { shell: false }, roles: ["writer"] },
    ]);
    await to.services.sandboxSettings.patch(() => ({ roleSetups: { "role-writer": "high" } }));
    const before = await to.services.accessProfiles.list();
    const [source, target] = [roleKind(from.services), roleKind(to.services)];
    const { placed, again } = await carry(source, { kind: target, at: to }, ID);
    await again();
    expect((await to.services.roles.get("writer"))?.brief).toBe("Theirs");
    expect(
        (await to.services.accessProfiles.list())
            .filter((profile) => profile.roles?.includes("writer") === true)
            .map(({ id, areas, tools }) => ({ id, areas, tools })),
    ).toEqual([
        { id: "strict", areas: undefined, tools: { shell: false } },
        { id: "writer-small", areas: ["blog/"], tools: undefined },
    ]);
    expect((await to.services.sandboxSettings.get()).roleSetups?.["role-writer"]).toBe(undefined);

    await takeBack(target, ID, placed);
    expect((await to.services.roles.get("writer"))?.brief).toBe("Ours");
    expect(await promptOf(to)).toBe("Ours.\n");
    expect(await to.services.accessProfiles.list()).toEqual(before);
    expect((await to.services.sandboxSettings.get()).roleSetups?.["role-writer"]).toBe("high");
});

test("a role that speaks through a connection not here says which, and one kept to an account here is kept to nobody", async () => {
    const claude = { id: "there", label: "Ann", email: "ann@example.com", connectedAt: 1 };
    const from = await sandboxAt({ providerAccounts: async (provider) => (provider === "claude" ? [claude] : []) });
    await from.services.roles.upsert({ id: "writer", capabilities: ["blog"] });
    await from.services.accessProfiles.upsert({ id: "one", aiAccounts: ["claude:there"], roles: ["writer"] });
    const to = await holding(undefined);
    const known = await sandboxAt({ providerAccounts: async (provider) => (provider === "claude" ? [{ ...claude, id: "here" }] : []) });
    const source = roleKind(from.services);
    const { placed } = await carry(source, { kind: roleKind(to.services), at: to }, ID);
    expect(placed.next).toEqual({ kind: "add-credential", note: "It speaks through blog, not connected here yet." });
    expect((await to.services.accessProfiles.get("one"))?.aiAccounts).toEqual(["ai-account:claude:ann@example.com"]);
    await carry(source, { kind: roleKind(known.services), at: known }, ID);
    expect((await known.services.accessProfiles.get("one"))?.aiAccounts).toEqual(["claude:here"]);
    expect(stateOf((await itemOf(source, ID))!, await itemOf(roleKind(known.services), ID))).toBe("same");
});
