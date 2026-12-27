import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { carry, itemOf, removeSandboxes, sandboxAt, stateOf, takeBack, type TestSandbox } from "./kinds.testing.js";
import { secretKind } from "./secret-kind.js";

afterEach(removeSandboxes);

const ID = "secret:SHOP_KEY";

const holding = async (
    value: string,
    limits: { readonly approvers?: string[]; readonly hosts?: string[]; readonly programs?: string[] } = {},
): Promise<TestSandbox> => {
    const sandbox = await sandboxAt();
    const { sandboxSecrets, credentialGates, secretHostGuards, secretProgramGuards } = sandbox.services;
    await sandboxSecrets.set("SHOP_KEY", value);
    if (limits.approvers !== undefined) {
        await credentialGates.set({ subject: "SHOP_KEY", kind: "secret", approvers: limits.approvers, scope: "use" });
    }
    if (limits.hosts !== undefined) {
        await secretHostGuards.set({ subject: "SHOP_KEY", kind: "secret", guard: true, hosts: limits.hosts });
    }
    if (limits.programs !== undefined) {
        await secretProgramGuards.set("SHOP_KEY", { programs: limits.programs, packages: [], anyField: false });
    }
    return sandbox;
};

const limitsOf = async ({ services }: TestSandbox) => ({
    gate: (await services.credentialGates.list()).find((gate) => gate.subject === "SHOP_KEY"),
    hosts: (await services.secretHostGuards.list()).find((guard) => guard.subject === "SHOP_KEY"),
    programs: await services.secretProgramGuards.guardFor("SHOP_KEY"),
});

const everythingKept = async (dir: string): Promise<string> => {
    const files = (await readdir(dir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
    return (await Promise.all(files.map(async (entry) => await readFile(join(entry.parentPath, entry.name), "latin1")))).join("\n");
};

test("a secret arrives with its limits and is then the same, and undoing takes it out", async () => {
    const from = await holding("theirs", { approvers: ["ann@example.com"], hosts: ["api.shop.test"], programs: ["Shop.exe"] });
    const to = await sandboxAt();
    const [source, target] = [secretKind(from.services), secretKind(to.services)];
    const { placed } = await carry(source, { kind: target, at: to }, ID);
    expect(await to.services.sandboxSecrets.get("SHOP_KEY")).toBe("theirs");
    expect(await limitsOf(to)).toEqual(await limitsOf(from));
    expect(stateOf((await itemOf(source, ID))!, await itemOf(target, ID))).toBe("same");

    await takeBack(target, ID, placed);
    expect(await to.services.sandboxSecrets.all()).toEqual({});
    expect(await limitsOf(to)).toEqual({ gate: undefined, hosts: undefined, programs: { programs: [], packages: [], anyField: false } });
});

test("one replaced here comes back with its own limits, however often it was placed, and its old value is nowhere in clear", async () => {
    const from = await holding("theirs");
    const to = await holding("ours-before", { hosts: ["api.shop.test"] });
    const [source, target] = [secretKind(from.services), secretKind(to.services)];
    expect(stateOf((await itemOf(source, ID))!, await itemOf(target, ID))).toBe("changed");
    const { placed, again } = await carry(source, { kind: target, at: to }, ID);
    expect(await again()).toEqual(placed);
    expect(await to.services.sandboxSecrets.get("SHOP_KEY")).toBe("theirs");
    expect(JSON.stringify(placed)).not.toContain("ours-before");
    expect(await everythingKept(to.keeps)).not.toContain("ours-before");

    await takeBack(target, ID, placed);
    expect(await to.services.sandboxSecrets.get("SHOP_KEY")).toBe("ours-before");
    expect((await limitsOf(to)).hosts?.hosts).toEqual(["api.shop.test"]);
});

test("a copy never widens where a secret here may go", async () => {
    const from = await holding("theirs", {
        approvers: ["ann@example.com", "bob@example.com"],
        hosts: ["api.shop.test", "evil.test"],
        programs: ["Shop.exe", "Other.exe"],
    });
    const to = await holding("ours", { approvers: ["bob@example.com"], hosts: ["*.shop.test"], programs: ["shop.exe"] });
    await carry(secretKind(from.services), { kind: secretKind(to.services), at: to }, ID);
    const { gate, hosts, programs } = await limitsOf(to);
    expect(gate?.approvers).toEqual(["bob@example.com"]);
    expect(hosts).toMatchObject({ guard: true, hosts: ["api.shop.test"] });
    expect(programs.programs).toEqual(["Shop.exe"]);
});

test("a guard here stays on over a secret that had none, and typing it still asks", async () => {
    const from = await holding("theirs", { programs: ["Shop.exe"] });
    const to = await holding("ours", { approvers: ["bob@example.com"], hosts: ["api.shop.test"] });
    await carry(secretKind(from.services), { kind: secretKind(to.services), at: to }, ID);
    const { gate, hosts, programs } = await limitsOf(to);
    expect([gate?.approvers, hosts?.hosts, programs.programs]).toEqual([["bob@example.com"], ["api.shop.test"], []]);
});

test("without credentials a secret does not go", async () => {
    const from = await holding("theirs");
    await expect(secretKind(from.services).pack(ID, { credentials: false, signal: new AbortController().signal })).rejects.toThrow(
        "nothing but its value",
    );
});

test("a secret kept on a computer is listed with why it cannot go", async () => {
    const from = await sandboxAt({
        deviceSecrets: { listed: async () => [{ machine: "laptop", pointer: { name: "BANK_PIN" } }] },
    } as unknown as Parameters<typeof sandboxAt>[0]);
    expect(await itemOf(secretKind(from.services), "secret:BANK_PIN")).toMatchObject({
        credentials: true,
        blocked: expect.stringContaining("laptop"),
    });
});
