import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import { freshImport } from "@intentic/testing/bun";
import { sdk } from "../../../engines/claude-sdk.js";
import { devicesNoteOf, devicesOnDemand, heldServerNames, heldServersOf, REACH_SERVER, sessionHandle } from "./devices-on-demand.js";

const devices: McpServerConfig = { type: "http", url: "http://127.0.0.1:1/mcp/devices", headers: { Authorization: "Bearer t" } };
const chrome: McpServerConfig = { type: "http", url: "http://127.0.0.1:1/mcp/chrome" };
const reach = {
    ids: ["rog", "omen"],
    self: "rog",
    machines: [
        {
            id: "rog",
            environments: [
                { key: "native", home: "C:\\Users\\radar" },
                { key: "wsl:archlinux", distro: "archlinux", home: "/home/radar" },
            ],
        },
    ],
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

test("a turn with no devices is handed back as it was", async () => {
    expect((await devicesOnDemand({ chrome }, sessionHandle(undefined, undefined), undefined)).servers).toEqual({ chrome });
});

test("devices waits behind the loader, which adds it to the running session once, naming every in-process server again", async () => {
    const session = sessionHandle(undefined, "c1");
    const { servers } = await devicesOnDemand({ chrome, devices }, session, reach);
    expect(Object.keys(servers)).toEqual(["chrome", REACH_SERVER]);

    const calls: Record<string, McpServerConfig>[] = [];
    const running = {
        setMcpServers: async (next: Record<string, McpServerConfig>) => {
            calls.push(next);
            return { added: ["devices"], removed: [], errors: {} };
        },
    };
    // An in-process sibling, as `ui` is beside the loader in a real turn.
    const sibling = (await devicesOnDemand({ devices }, sessionHandle(undefined, undefined), reach)).servers[REACH_SERVER];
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
    const { servers } = await devicesOnDemand({ devices }, session, reach);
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

// The module as a restarted daemon loads it, an instance of its own holding nothing the one above learns.
const restarted = await freshImport<{ readonly devicesOnDemand: typeof devicesOnDemand }>("./devices-on-demand.js", import.meta.url);

// The loader asks the session running now, not a flag: a context prune restarts the turn in a CLI that has only the
// servers it was started with (prune/context-prune.ts), and one started without `devices` gets it added again.
test("the loader adds devices to a CLI restarted without them, and leaves alone one that started with them", async () => {
    const session = sessionHandle(undefined, undefined);
    const { servers } = await devicesOnDemand({ chrome, devices }, session, reach);
    const asked: string[] = [];
    const cli = (name: string) => ({
        setMcpServers: async () => {
            asked.push(name);
            return { added: ["devices"], removed: [], errors: {} };
        },
    });
    session.started(cli("first"), servers);
    await callDevices(servers);
    // What the session has now carries `devices`, which is what a restart is started with.
    expect(session.current()?.servers["devices"]).toBe(devices);

    session.started(cli("restarted bare"), servers);
    expect((await callDevices(servers)).isError).not.toBe(true);
    session.started(cli("restarted with them"), { ...servers, devices });
    await callDevices(servers);
    expect(asked).toEqual(["first", "restarted bare"]);
});

// plate-ryzc (2026-12-09) resumed a session with `devices` mounted, its tools/list timed out behind one silent computer,
// and the loader answered "loaded" without doing anything: ToolSearch found no device tool for the whole turn.
test("a mounted devices server that lists no tools is reconnected by the loader, and one that lists them is left alone", async () => {
    const session = sessionHandle(undefined, undefined);
    const { servers } = await devicesOnDemand({ chrome, devices }, session, reach);
    const tool = { name: "run_command" };
    let tools: { name: string }[] = [];
    const reconnected: string[] = [];
    const running = {
        setMcpServers: async () => ({ added: [], removed: [], errors: {} }),
        mcpServerStatus: async () => [{ name: "devices", status: "connected" as const, tools }],
        reconnectMcpServer: async (name: string) => {
            reconnected.push(name);
            tools = [tool];
        },
    };
    session.started(running, { ...servers, devices });
    const first = await callDevices(servers);
    expect(first.isError).not.toBe(true);
    expect(first.text).toContain("Connected computers:");
    expect(reconnected).toEqual(["devices"]);
    await callDevices(servers);
    expect(reconnected).toEqual(["devices"]);

    // A reconnect that still lists nothing is said, so the agent knows the tools are not there.
    tools = [];
    session.started({ ...running, reconnectMcpServer: async (name: string) => void reconnected.push(name) }, { ...servers, devices });
    const still = await callDevices(servers);
    expect(still).toEqual({ text: "The devices server is mounted but lists no tools (connected); call devices again.", isError: true });
});

// One turn of a conversation: its starting servers, and the loader called once its session runs, counting the loads.
const turnOf = async (load: typeof devicesOnDemand, history: string, id: string, resumed: boolean, errors: Record<string, string> = {}) => {
    const session = sessionHandle(undefined, id);
    const { servers } = await load({ chrome, devices }, session, reach, true, { path: devicesNoteOf(history, id), resumed });
    let sets = 0;
    session.started(
        {
            setMcpServers: async () => {
                sets += 1;
                return { added: ["devices"], removed: [], errors };
            },
        },
        servers,
    );
    const called = await callDevices(servers);
    return { started: Object.keys(servers), servers, called, sets };
};

// A later turn resumes the session that listed the tools, and one that started without them read to Claude Code as the
// server disconnecting, which agents told the owner as the computers dropping out (lamp-sywu, 2026-12-08). The note that
// keeps them is a file in the conversation's unit, so a daemon restart between turns keeps them too.
test("a session whose loader added devices starts its later turns with them, after a daemon restart too, and a new session drops them", async () => {
    const history = mkdtempSync(join(tmpdir(), "devices-note-"));
    for (const id of ["kept-1", "kept-2", "kept-3"]) {
        mkdirSync(dirname(devicesNoteOf(history, id) ?? ""), { recursive: true });
    }
    const noted = (id: string): boolean => existsSync(devicesNoteOf(history, id) ?? "");

    const first = await turnOf(devicesOnDemand, history, "kept-1", false);
    expect(first.started).toEqual(["chrome", REACH_SERVER]);
    expect(first.sets).toBe(1);
    expect(noted("kept-1")).toBe(true);

    // The next turn resumes that session: started with them, and its loader answers without loading again.
    const second = await turnOf(devicesOnDemand, history, "kept-1", true);
    expect(second.started).toEqual(["chrome", "devices", REACH_SERVER]);
    expect(second.servers["devices"]).toBe(devices);
    expect(second.called.isError).not.toBe(true);
    expect(second.called.text).toContain("Connected computers:");
    expect(second.sets).toBe(0);

    // A restart: the note is read off disk by a module instance that never saw the load.
    expect(restarted.devicesOnDemand).not.toBe(devicesOnDemand);
    const afterRestart = await turnOf(restarted.devicesOnDemand, history, "kept-1", true);
    expect(afterRestart.started).toEqual(["chrome", "devices", REACH_SERVER]);
    expect(afterRestart.sets).toBe(0);

    // A turn that starts a new session drops the note, and that session's next turn starts without them.
    expect((await turnOf(restarted.devicesOnDemand, history, "kept-1", false, { devices: "connection refused" })).started).toEqual([
        "chrome",
        REACH_SERVER,
    ]);
    expect(noted("kept-1")).toBe(false);
    expect((await turnOf(restarted.devicesOnDemand, history, "kept-1", true)).started).toEqual(["chrome", REACH_SERVER]);

    // Another conversation, and one whose load failed, still start without them.
    expect((await turnOf(devicesOnDemand, history, "kept-2", true)).started).toEqual(["chrome", REACH_SERVER]);
    expect((await turnOf(devicesOnDemand, history, "kept-3", false, { devices: "connection refused" })).called.isError).toBe(true);
    expect((await turnOf(devicesOnDemand, history, "kept-3", true)).started).toEqual(["chrome", REACH_SERVER]);
});

// The guidance only points at the loader (guidance-reach.ts devicesPointer) and each computer's skill line only names it,
// so what a turn needs to work on one arrives here, once, when it reaches for one.
test("the loader describes the computers and the tools it loads", async () => {
    const session = sessionHandle(undefined, undefined);
    const { servers } = await devicesOnDemand({ devices }, session, reach, false);
    session.started({ setMcpServers: async () => ({ added: ["devices"], removed: [], errors: {} }) }, servers);
    const { text } = await callDevices(servers);
    for (const fact of [
        "`devices copy <from> <to>`",
        "`devices exec <device> -- <command>`",
        "`gpu-run --on <device>`",
        "`rog` is ONE computer with 2 environments",
        "The same files have two names",
        "anything that restarts, updates, rebuilds or removes THIS sandbox ends your own turn mid-sentence and requires the owner's confirmation",
        "a skill of its own name",
    ]) {
        expect(text).toContain(fact);
    }
    // A turn with every schema loaded has no ToolSearch to be sent to.
    expect(text).not.toContain("ToolSearch");

    const description = registryOf(servers)["_registeredTools"]["devices"]?.description ?? "";
    expect(description).toContain("rog, omen");
    expect(description).toContain("tools for the rest");
    expect(description.length).toBeLessThan(400);
});

const camera: McpServerConfig = { type: "http", url: "http://127.0.0.1:1/mcp/camera" };
const chatgpt: McpServerConfig = { type: "http", url: "http://127.0.0.1:1/mcp/chatgpt" };
const held = [
    { name: "camera", config: camera, purpose: "see through the owner's cameras." },
    { name: "chatgpt", config: chatgpt, purpose: "ask ChatGPT." },
];
const callLoader = async (servers: Record<string, McpServerConfig>, name: string): Promise<string> => {
    // SAFETY: the handler answers a CallToolResult of text parts, as every loader does.
    const result = (await registryOf(servers)["_registeredTools"][name]?.handler({}, {})) as { content: { text: string }[] };
    return result.content.map((part) => part.text).join("\n");
};

// Every rarely used server waits the way `devices` does, behind a loader of its own name on the same `reach` server.
test("each held server waits behind a loader of its own name, and each load names the servers added before it again", async () => {
    const session = sessionHandle(undefined, undefined);
    const { servers } = await devicesOnDemand({ chrome, devices }, session, reach, true, undefined, held);
    expect(Object.keys(servers)).toEqual(["chrome", REACH_SERVER]);
    const registry = registryOf(servers)["_registeredTools"];
    expect(Object.keys(registry)).toEqual(["devices", "camera", "chatgpt"]);
    expect(registry["camera"]?.description).toBe("Loads the `mcp__camera__…` tools for the rest of this turn: see through the owner's cameras.");

    const calls: Record<string, McpServerConfig>[] = [];
    session.started(
        {
            setMcpServers: async (next: Record<string, McpServerConfig>) => {
                calls.push(next);
                return { added: [], removed: [], errors: {} };
            },
        },
        servers,
    );
    expect(await callLoader(servers, "camera")).toBe("The camera tools are loaded for the rest of this turn: ToolSearch `+mcp__camera__` brings their schemas.");
    await callLoader(servers, "chatgpt");
    await callLoader(servers, "camera");
    // setMcpServers replaces what an earlier call added too, so the second load keeps the first by naming it again.
    expect(calls.map((call) => Object.keys(call).toSorted())).toEqual([
        ["camera", REACH_SERVER],
        ["camera", "chatgpt", REACH_SERVER],
    ]);
    expect(session.current()?.added).toEqual(["camera", "chatgpt"]);
});

test("a held server its session loaded starts that session's later turns, beside its loader", async () => {
    const history = mkdtempSync(join(tmpdir(), "held-note-"));
    const note = devicesNoteOf(history, "held-1");
    mkdirSync(dirname(note ?? ""), { recursive: true });
    const turn = async (resumed: boolean) => {
        const session = sessionHandle(undefined, "held-1");
        const { servers } = await devicesOnDemand({ chrome }, session, undefined, true, { path: note, resumed }, held);
        session.started({ setMcpServers: async () => ({ added: [], removed: [], errors: {} }) }, servers);
        return servers;
    };
    await callLoader(await turn(false), "camera");
    expect(Object.keys(await turn(true))).toEqual(["chrome", "camera", REACH_SERVER]);
    expect(Object.keys(await turn(false))).toEqual(["chrome", REACH_SERVER]);
});

const inProcess = (name: string) => sdk().createSdkMcpServer({ name, tools: [] });

// The daemon's rarely used servers by name, an extension's by its manifest's `onDemand`; everything else starts mounted.
test("a turn's rarely used servers are held for their loaders, and the rest start as they were", () => {
    const tools = {
        remote: [
            { name: "browser", url: "http://127.0.0.1:1/mcp/browser", token: "t" },
            { name: "camera", url: "http://127.0.0.1:1/mcp/camera", token: "t" },
            { name: "chatgpt", url: "http://127.0.0.1:1/mcp/chatgpt", onDemand: "ask ChatGPT." },
        ],
        sdkServers: { ui: inProcess("ui"), desktop: inProcess("desktop") },
    };
    const starting = heldServersOf(tools);
    expect(Object.keys(starting.remote)).toEqual(["browser"]);
    expect(Object.keys(starting.sdk)).toEqual(["ui"]);
    expect(starting.held.map(({ name, purpose }) => [name, purpose.length > 0])).toEqual([
        ["camera", true],
        ["chatgpt", true],
        ["desktop", true],
    ]);
    expect(starting.held.find(({ name }) => name === "camera")?.config).toEqual({ type: "http", url: "http://127.0.0.1:1/mcp/camera", headers: { Authorization: "Bearer t" } });
    expect(heldServerNames(tools)).toEqual(["camera", "chatgpt", "desktop"]);
    expect(heldServersOf({}).held).toEqual([]);
});
