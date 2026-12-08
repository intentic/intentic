import type { McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import { devicesOnDemand, REACH_SERVER, sessionHandle } from "./devices-on-demand.js";

const devices: McpServerConfig = { type: "http", url: "http://127.0.0.1:1/mcp/devices", headers: { Authorization: "Bearer t" } };
const chrome: McpServerConfig = { type: "http", url: "http://127.0.0.1:1/mcp/chrome" };
const reach = {
    ids: ["rog", "omen"],
    self: "rog",
    machines: [{ id: "rog", environments: [{ key: "native", home: "C:\\Users\\radar" }, { key: "wsl:archlinux", distro: "archlinux", home: "/home/radar" }] }],
};

// The loader through the SDK server's own registry; `_registeredTools` is private to McpServer, hence the cast.
type Registered = { handler: (a: unknown, e: unknown) => Promise<unknown>; description: string };
const registryOf = (servers: Record<string, McpServerConfig>): { _registeredTools: Record<string, Registered> } =>
    // SAFETY: devicesOnDemand mounts the loader as an SDK server, whose live McpServer files each tool under its name.
    (servers[REACH_SERVER] as unknown as { instance: { _registeredTools: Record<string, Registered> } }).instance;

const callDevices = async (servers: Record<string, McpServerConfig>): Promise<{ text: string; isError: boolean | undefined }> => {
    const registry = registryOf(servers);
    // SAFETY: the handler answers a CallToolResult of text parts, as every tool here does.
    const result = (await registry["_registeredTools"]["devices"]?.handler({}, {})) as { content: { text: string }[]; isError?: boolean };
    return { text: result.content.map((part) => part.text).join("\n"), isError: result.isError };
};

test("a turn with no devices is handed back as it was", () => {
    expect(devicesOnDemand({ chrome }, sessionHandle(undefined, undefined), undefined).servers).toEqual({ chrome });
});

test("devices waits behind the loader, which adds it to the running session once, naming every in-process server again", async () => {
    const session = sessionHandle(undefined, "c1");
    const { servers } = devicesOnDemand({ chrome, devices }, session, reach);
    expect(Object.keys(servers)).toEqual(["chrome", REACH_SERVER]);

    const calls: Record<string, McpServerConfig>[] = [];
    const running = {
        setMcpServers: async (next: Record<string, McpServerConfig>) => {
            calls.push(next);
            return { added: ["devices"], removed: [], errors: {} };
        },
    };
    // An in-process sibling, as `ui` is beside the loader in a real turn.
    const sibling = devicesOnDemand({ devices }, sessionHandle(undefined, undefined), reach).servers[REACH_SERVER];
    session.started(running, sibling === undefined ? servers : { ...servers, ui: sibling });

    const first = await callDevices(servers);
    expect(first.text).toContain("- rog (environments native, wsl:archlinux), the computer this sandbox runs on\n- omen");
    expect(first.text).toContain("ToolSearch (`+mcp__devices__`)");
    await callDevices(servers);
    expect(calls).toHaveLength(1);
    // setMcpServers drops every in-process server a call leaves out, so the loader and its siblings ride along; an HTTP
    // server the session started with stays without being named.
    expect(Object.keys(calls[0] ?? {}).toSorted()).toEqual(["devices", "reach", "ui"]);
    expect(calls[0]?.["devices"]).toBe(devices);
});

test("a server that does not connect is said as the tool's error, and the next call tries again", async () => {
    const session = sessionHandle(undefined, undefined);
    const { servers } = devicesOnDemand({ devices }, session, reach);
    let attempts = 0;
    session.started(
        {
            setMcpServers: async () => {
                attempts += 1;
                return { added: [], removed: [], errors: attempts === 1 ? { devices: "connection refused" } : {} };
            },
        },
        servers,
    );
    expect(await callDevices(servers)).toEqual({ text: "The devices server did not connect: connection refused", isError: true });
    expect((await callDevices(servers)).isError).not.toBe(true);
    expect(attempts).toBe(2);
});

// A later turn resumes the session that listed the tools, and one that started without them read to Claude Code as the
// server disconnecting, which agents told the owner as the computers dropping out (lamp-sywu, 2026-12-08).
test("a conversation that loaded devices starts its next turns with them, and the loader answers without loading again", async () => {
    const first = sessionHandle(undefined, "kept-1");
    const turn1 = devicesOnDemand({ chrome, devices }, first, reach).servers;
    expect(Object.keys(turn1)).toEqual(["chrome", REACH_SERVER]);
    first.started({ setMcpServers: async () => ({ added: ["devices"], removed: [], errors: {} }) }, turn1);
    await callDevices(turn1);

    let sets = 0;
    const second = sessionHandle(undefined, "kept-1");
    const turn2 = devicesOnDemand({ chrome, devices }, second, reach).servers;
    expect(Object.keys(turn2)).toEqual(["chrome", "devices", REACH_SERVER]);
    expect(turn2["devices"]).toBe(devices);
    second.started(
        {
            setMcpServers: async () => {
                sets += 1;
                return { added: [], removed: [], errors: {} };
            },
        },
        turn2,
    );
    const again = await callDevices(turn2);
    expect(again.isError).not.toBe(true);
    expect(again.text).toContain("Connected computers:");
    expect(sets).toBe(0);

    // Another conversation, and one whose load failed, still start without them.
    expect(Object.keys(devicesOnDemand({ devices }, sessionHandle(undefined, "kept-2"), reach).servers)).toEqual([REACH_SERVER]);
    const refused = sessionHandle(undefined, "kept-3");
    const refusedTurn = devicesOnDemand({ devices }, refused, reach).servers;
    refused.started({ setMcpServers: async () => ({ added: [], removed: [], errors: { devices: "connection refused" } }) }, refusedTurn);
    await callDevices(refusedTurn);
    expect(Object.keys(devicesOnDemand({ devices }, sessionHandle(undefined, "kept-3"), reach).servers)).toEqual([REACH_SERVER]);
});

// The guidance only points at the loader (guidance-reach.ts devicesPointer) and each computer's skill line only names it,
// so what a turn needs to work on one arrives here, once, when it reaches for one.
test("the loader's answer carries how to work on the computers, and its description says when to call it", async () => {
    const session = sessionHandle(undefined, undefined);
    const { servers } = devicesOnDemand({ devices }, session, reach, false);
    session.started({ setMcpServers: async () => ({ added: ["devices"], removed: [], errors: {} }) }, servers);
    const { text } = await callDevices(servers);
    for (const fact of [
        "`devices copy <from> <to>`",
        "`devices exec <device> -- <command>`",
        "`gpu-run --on <device>`",
        "`rog` is ONE computer with 2 environments",
        "The same files have two names",
        "anything that restarts, updates, rebuilds or removes THIS sandbox ends your own turn mid-sentence, so say so and get a yes first",
        "a skill of its own name",
        '"my machine"',
    ]) {
        expect(text).toContain(fact);
    }
    // A turn with every schema loaded has no ToolSearch to be sent to.
    expect(text).not.toContain("ToolSearch");

    const description = registryOf(servers)["_registeredTools"]["devices"]?.description ?? "";
    expect(description).toContain("rog, omen");
    expect(description).toContain("before your first action on one");
    expect(description.length).toBeLessThan(400);
});
