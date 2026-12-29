import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { encodeMcpSession } from "../../capabilities/mcp-oauth/mcp-session.js";
import type { ServiceOverrides } from "../../harness/route-services.testing.js";
import { connectionKind } from "./connection-kind.js";
import { carry, itemOf, LISTING, removeSandboxes, sandboxAt, stateOf, takeBack, type TestSandbox } from "./kinds.testing.js";

afterEach(removeSandboxes);

const FLY = (token: string): Capability => ({ id: "fly", kind: "cli", config: { provider: "fly", token, org: "shop" } });
const MCP = (token: string | undefined, url = "https://mcp.shop.test/mcp"): Capability => ({
    id: "shop-tools",
    kind: "mcp",
    config: { url, ...(token === undefined ? {} : { token }) },
});
const SESSION = encodeMcpSession({
    mcpOAuth: 1,
    issuer: "https://login.shop.test",
    server: "Shop",
    tokenEndpoint: "https://login.shop.test/token",
    clientId: "client",
    clientAuth: "none",
    redirectUri: "https://callback.test",
    resource: "https://mcp.shop.test/mcp",
    accessToken: "access-there",
    refreshToken: "refresh-there",
});

const quiet: ServiceOverrides = {
    probeAcpAgent: async () => {
        throw new Error("shop-agent: command not found");
    },
    endpointModels: { models: async () => ({ models: [], default: "" }), voices: async () => [], forget: async () => {} },
};

const holding = async (...entries: readonly Capability[]): Promise<TestSandbox> => {
    const sandbox = await sandboxAt(quiet);
    for (const entry of entries) {
        await sandbox.services.capabilities.upsert(entry);
    }
    return sandbox;
};

const everythingKept = async (dir: string): Promise<string> => {
    const files = (await readdir(dir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
    return (await Promise.all(files.map(async (entry) => await readFile(join(entry.parentPath, entry.name), "latin1")))).join("\n");
};

test("a connection arrives whole with its limits, taught to agents, and undoing takes all of it out", async () => {
    const [from, to] = [await holding(FLY("fly-token")), await holding()];
    await from.services.credentialGates.set({ subject: "fly", kind: "capability", approvers: ["ann@example.com"], scope: "use" });
    await from.services.secretHostGuards.set({ subject: "fly", kind: "capability", guard: true, hosts: ["api.machines.dev"] });
    await from.services.credentialPolicy.setRules("fly", [{ methods: ["DELETE"], action: "deny" }]);
    const [source, target] = [connectionKind(from.services), connectionKind(to.services)];
    const { placed, again } = await carry(source, { kind: target, at: to }, "connection:fly");
    expect(await again()).toEqual(placed);

    expect(await to.services.capabilities.get("fly")).toEqual(FLY("fly-token"));
    expect(await to.services.credentialPolicy.of("fly")).toEqual({ rules: [{ methods: ["DELETE"], action: "deny" }] });
    expect((await to.services.credentialGates.list())[0]).toMatchObject({ subject: "fly", approvers: ["ann@example.com"], scope: "use" });
    expect(await readFile(join(to.work, ".agents/skills/fly/SKILL.md"), "utf8")).toContain("Fly");
    expect(stateOf((await itemOf(source, "connection:fly"))!, await itemOf(target, "connection:fly"))).toBe("same");

    await takeBack(target, "connection:fly", placed);
    expect(await target.list(LISTING)).toEqual([]);
    expect(await to.services.credentialPolicy.of("fly")).toEqual({});
    expect(await to.services.credentialGates.list()).toEqual([]);
    expect(await to.services.secretHostGuards.list()).toEqual([]);
});

test("over a card that is here the stricter limits hold, and undoing brings its own key back, kept nowhere in clear", async () => {
    const [from, to] = [await holding(FLY("theirs")), await holding(FLY("ours-before"))];
    await from.services.credentialPolicy.setDelivery("fly", "raw");
    await from.services.secretHostGuards.set({ subject: "fly", kind: "capability", guard: true, hosts: ["*.shop.test", "api.machines.dev"] });
    await to.services.credentialPolicy.setRules("fly", [{ methods: ["POST"], action: "ask" }]);
    await to.services.secretHostGuards.set({ subject: "fly", kind: "capability", guard: true, hosts: ["api.machines.dev", "elsewhere.test"] });
    const [source, target] = [connectionKind(from.services), connectionKind(to.services)];
    const { placed } = await carry(source, { kind: target, at: to }, "connection:fly");

    expect(await to.services.capabilities.get("fly")).toEqual(FLY("theirs"));
    const policy = await to.services.credentialPolicy.of("fly");
    expect(policy.delivery).toBe(undefined);
    expect(policy.rules).toContainEqual({ methods: ["POST"], action: "ask" });
    expect((await to.services.secretHostGuards.list())[0]).toMatchObject({ guard: true, hosts: ["api.machines.dev"] });
    expect(JSON.stringify(placed)).not.toContain("ours-before");
    expect(await everythingKept(to.keeps)).not.toContain("ours-before");

    await takeBack(target, "connection:fly", placed);
    expect(await to.services.capabilities.get("fly")).toEqual(FLY("ours-before"));
    expect(await to.services.credentialPolicy.of("fly")).toEqual({ rules: [{ methods: ["POST"], action: "ask" }] });
});

test("without credentials the card arrives empty and says so, and one that is here on the same terms keeps its own key", async () => {
    const [from, to, other] = [await holding(FLY("theirs")), await holding(), await holding(FLY("ours"))];
    const source = connectionKind(from.services);
    const { packed, placed } = await carry(source, { kind: connectionKind(to.services), at: to }, "connection:fly", { credentials: false });
    expect(JSON.stringify(packed.document)).not.toContain("theirs");
    expect(placed.next).toEqual({ kind: "add-credential" });
    expect(await to.services.capabilities.get("fly")).toEqual({ id: "fly", kind: "cli", config: { provider: "fly", org: "shop" } });

    const kept = await carry(source, { kind: connectionKind(other.services), at: other }, "connection:fly", { credentials: false });
    expect(kept.placed.next).toBe(undefined);
    expect(await other.services.capabilities.get("fly")).toEqual(FLY("ours"));
});

// (2026-12-29) Extra headers and an address counted as the card's shape, so a key typed into either went with keys left out.
test("a key typed into an address or an extra header stays behind with the others", async () => {
    const gateway = (headers: string, password: string): Capability => ({
        id: "gw",
        kind: "endpoint",
        config: { baseUrl: `https://shop:${password}@llm.shop.test/v1`, protocol: "openai", headers },
    });
    const theirs = gateway("X-Title: Shop\nX-Auth: header-theirs", "address-theirs");
    const ours = gateway("X-Title: Shop\nX-Auth: header-ours", "address-ours");
    const [from, to, other] = [await holding(theirs), await holding(), await holding(ours)];
    const source = connectionKind(from.services);
    expect(await itemOf(source, "connection:gw")).toMatchObject({ credentials: true });
    const { packed, placed } = await carry(source, { kind: connectionKind(to.services), at: to }, "connection:gw", { credentials: false });
    expect(JSON.stringify(packed.document)).not.toContain("theirs");
    expect(placed.next).toEqual({ kind: "add-credential" });
    expect(await to.services.capabilities.get("gw")).toEqual({
        id: "gw",
        kind: "endpoint",
        config: { baseUrl: "https://llm.shop.test/v1", protocol: "openai", headers: "X-Title: Shop" },
    });

    const kept = await carry(source, { kind: connectionKind(other.services), at: other }, "connection:gw", { credentials: false });
    expect(kept.placed.next).toBe(undefined);
    expect(await other.services.capabilities.get("gw")).toEqual(ours);
    // With keys it goes whole.
    const whole = await carry(source, { kind: connectionKind(other.services), at: other }, "connection:gw");
    expect(whole.placed.next).toBe(undefined);
    expect(await other.services.capabilities.get("gw")).toEqual(theirs);
});

test("a sign-in its provider renews is made again here, and never sent to an address it was not made for", async () => {
    const [from, to] = [await holding(MCP(SESSION)), await holding(MCP("ours", "https://old.shop.test/mcp"))];
    const [source, target] = [connectionKind(from.services), connectionKind(to.services)];
    expect(await itemOf(source, "connection:shop-tools")).toMatchObject({ credentials: true, signInAgain: true });
    const { packed, placed } = await carry(source, { kind: target, at: to }, "connection:shop-tools");
    expect(JSON.stringify(packed.document)).not.toContain("refresh-there");
    expect(placed.next).toEqual({ kind: "sign-in" });
    expect(await to.services.capabilities.get("shop-tools")).toEqual(MCP(undefined));
    expect(stateOf((await itemOf(source, "connection:shop-tools"))!, await itemOf(target, "connection:shop-tools"))).toBe("same");
    await takeBack(target, "connection:shop-tools", placed);
    expect(await to.services.capabilities.get("shop-tools")).toEqual(MCP("ours", "https://old.shop.test/mcp"));
});

test("what belongs to one sandbox says so, a program that is not here yet leaves its card, and a name in use is left alone", async () => {
    const from = await holding(
        { id: "laptop", kind: "device", config: { platform: "linux", shell: "on" } } as Capability,
        { id: "sandboxes", kind: "fleet", config: { token: "t", tokenId: "7" } },
        { id: "shop-agent", kind: "agent", config: { command: "shop-agent" } },
        {
            id: "disk",
            kind: "netdisk",
            config: {
                provider: "smb",
                server: "nas",
                share: "docs",
                username: "u",
                password: "p",
                access: "read",
                version: "auto",
                via: "laptop",
                autoMount: "on",
            },
        },
        FLY("theirs"),
    );
    const to = await holding({ id: "fly", kind: "mcp", config: { url: "https://mcp.fly.test" } });
    const [source, target] = [connectionKind(from.services), connectionKind(to.services)];
    expect((await itemOf(source, "connection:laptop"))?.blocked).toContain("paired with one sandbox");
    expect((await itemOf(source, "connection:sandboxes"))?.blocked).toContain("made for the other sandbox alone");
    expect((await itemOf(source, "connection:shop-agent"))?.blocked).toBe(undefined);

    const agent = await carry(source, { kind: target, at: to }, "connection:shop-agent");
    expect(agent.placed.next).toMatchObject({ kind: "turn-on" });
    expect(await to.services.capabilities.get("shop-agent")).toMatchObject({ id: "shop-agent" });

    await expect(carry(source, { kind: target, at: to }, "connection:disk")).rejects.toThrow("Connect it here first");
    expect(await to.services.capabilities.get("disk")).toBe(undefined);
    await expect(carry(source, { kind: target, at: to }, "connection:fly")).rejects.toThrow('"fly" is already your');
    expect((await to.services.capabilities.get("fly"))?.kind).toBe("mcp");
});
