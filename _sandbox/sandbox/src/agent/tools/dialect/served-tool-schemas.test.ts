import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { packageRoot } from "@intentic/constants/node";
import { projectedOutsideSubset, type ServedTool } from "@intentic/sandbox-contract/protocol/tool-schemas/served-tools";
import { unstubbed } from "@intentic/testing";
import { z } from "zod";
import { createBlocksServer } from "../../../blocks/blocks-tools.js";
import { accountsServer } from "../../../browser/tools/accounts-tools.js";
import { secretsServer } from "../../../browser/tools/secrets-tools.js";
import { desktopRouter } from "../../../desktop/desktop-tools.js";
import { jsExecutionServer } from "../../../execution/js-tool.js";
import { createAudioServer } from "../../../hosts/audio/audio-tools.js";
import { createCameraServer } from "../../../hosts/camera/camera-tools.js";
import { createDiagnosticsServer } from "../../../logs/diagnostics-tools.js";
import { createPhonesServer } from "../../../phones/rules/phone-rules-tools.js";
import { doorReachOf } from "../../../runtimes/daemon-tools/door-reach.js";
import { gateServer } from "../../../runtimes/daemon-tools/policy-gate-server.js";
import { sdkServerDoor } from "../../../runtimes/daemon-tools/sdk-door.js";
import { createTurnRelay } from "../../../runtimes/daemon-tools/turn-relay.js";
import { contactMountsOf } from "../../../s2s/contacts/contact-mounts.js";
import type { ContactRow } from "../../../s2s/contacts/contacts-store.js";
import { terminalHelpServer } from "../../../terminal/terminal-help.js";
import { createDepsServer } from "../../../workspace/deps/deps-tools.js";
import { createImagesServer } from "../../run/images/images-tools.js";
import { uiServer } from "../../pages/ui-server.js";
import { devicesOnDemand, REACH_SERVER } from "../../run/harness/devices-on-demand.js";
import { ContextPruneTurn } from "../../run/harness/prune/context-prune.js";
import { subagentWaitServer } from "../../subagents/waiting/subagent-wait.js";
import { fanoutTools } from "../../subagents/workflows/script-run-tools.js";
import { watchServer } from "../../verification/watch-server.js";
import { listedTools } from "../loading/sdk-server.testing.js";
import type { AgentTool } from "../agent-tools.js";
import type { InProcessServer, TurnLease } from "../turn-mounts.js";

/* EVERY TOOL THE DAEMON BUILDS, HELD TO WHAT A LOCAL MODEL'S SERVER READS.

   A turn on a local model is listed its tools grammar-safe (listing-dialect.ts), and the projection that does it takes
   any schema into the subset llama.cpp reads, so no tool can fail a turn's request. This walks the tools themselves,
   as a turn handed everything is listed them: a tool whose projection left the subset would be listed as the open
   object, its arguments' names and types lost to the model, and that is caught here rather than in a turn.

   A file that builds a tool server and is not walked fails the last test: add it to BUILT. The browser router's tools
   are the one set not built here (their schemas are @playwright/mcp's, probed from a child process); the extensions
   and the device peers hold their own in their own suites, on the same check. */

const signal = new AbortController().signal;
const DAEMON_SRC = join(packageRoot(import.meta.url), "src");

// A dependency nothing reads while a server is built and listed: touching it fails the test by name.
const unread = <T extends object>(name: string, provided: NoInfer<Partial<T>> = {}): T => unstubbed<T>(name, provided);

const Effect = z.looseObject({ annotations: z.looseObject({ readOnlyHint: z.boolean(), destructiveHint: z.boolean() }) });
const Listing = z.object({
    result: z.object({ tools: z.array(z.looseObject({ name: z.string(), inputSchema: z.record(z.string(), z.unknown()).optional() })) }),
});

// A server that answers at the door, listed as the door lists it.
const doorListed = async (server: InProcessServer): Promise<readonly ServedTool[]> =>
    Listing.parse(await server.handle({ jsonrpc: "2.0", id: 1, method: "tools/list" })).result.tools;

const sdkListed = async (server: McpSdkServerConfigWithInstance): Promise<readonly ServedTool[]> => listedTools(server);

// What a turn's lease is asked to mount, kept for listing.
const mounted = async (
    mount: (lease: Pick<TurnLease, "open">) => Promise<readonly AgentTool[]> | readonly AgentTool[],
): Promise<readonly ServedTool[]> => {
    const servers: InProcessServer[] = [];
    await mount({
        open: ({ name, target }) => {
            if (target.kind === "daemon") {
                servers.push(target.server);
            }
            return { name, url: "", token: "" };
        },
    });
    return (await Promise.all(servers.map(doorListed))).flat();
};

const CONTACT = unread<ContactRow>("contact", {
    id: "contact-1",
    name: "Far",
    address: "far.example",
    scope: { kind: "sandbox" },
    document: unread("document", { name: "Far" }),
    theirGrants: unread("grants", { task: { approve: false, turnsPerHour: 1 }, records: true, operate: true, files: { folders: ["docs"], write: true } }),
});

// Every file under src that builds a tool server, with that server as a turn handed everything is listed it.
const BUILT = {
    "agent/run/images/images-tools.ts": () =>
        sdkListed(
            createImagesServer(
                unread("images", {
                    conversationId: "c",
                    view: { agentRoot: WORKSPACE_ROOT, tree: WORKSPACE_ROOT, root: WORKSPACE_ROOT },
                    signal,
                }),
            ),
        ),
    "agent/pages/ui-server.ts": () =>
        sdkListed(
            uiServer({
                ask: { cards: unread("cards"), conversationId: "c", signal, cwd: WORKSPACE_ROOT, push: () => undefined },
                pages: {
                    workspaceRoot: WORKSPACE_ROOT,
                    cwd: WORKSPACE_ROOT,
                    push: () => undefined,
                    cards: unread("cards"),
                    signal,
                    mediaKey: "/tmp/key",
                },
            }),
        ),
    "agent/run/harness/devices-on-demand.ts": async () => {
        const loader = (await devicesOnDemand({ devices: { type: "http", url: "http://127.0.0.1:1/mcp/devices" } }, unread("session"), undefined))[REACH_SERVER];
        return loader?.type === "sdk" && "instance" in loader ? sdkListed(loader) : [];
    },
    "blocks/blocks-tools.ts": () => sdkListed(createBlocksServer({ blocks: unread("blocks"), conversationId: "c" })),
    "agent/run/harness/prune/context-prune.ts": () =>
        sdkListed(new ContextPruneTurn({ sessionStore: WORKSPACE_ROOT, conversationId: undefined, conversations: unread("conversations"), signal }).server),
    "agent/subagents/waiting/subagent-wait.ts": () =>
        sdkListed(
            subagentWaitServer({
                conversationId: "c",
                conversations: unread("conversations"),
                signal,
                loading: "all",
                children: unread("children"),
                extraTools: fanoutTools(unread("workflows"), signal),
            }),
        ),
    "agent/verification/watch-server.ts": () =>
        sdkListed(
            watchServer({
                checks: true,
                conversations: unread("conversations"),
                conversationId: "c",
                cwd: WORKSPACE_ROOT,
                env: {},
                profile: { agent: "claude", harness: "native" },
            }),
        ),
    "browser/tools/accounts-tools.ts": () => sdkListed(accountsServer(unread("accounts", { accounts: [] }))(() => undefined, signal)),
    "browser/tools/secrets-tools.ts": () =>
        sdkListed(
            secretsServer({
                secrets: unread("secrets"),
                accounts: { site: "owner" },
                devices: ["laptop"],
                ownBrowsers: ["chrome"],
                desktop: unread("desktop"),
            }),
        ),
    "desktop/desktop-tools.ts": () => doorListed(desktopRouter()),
    "execution/js-tool.ts": () =>
        sdkListed(
            jsExecutionServer({
                plan: { cwd: WORKSPACE_ROOT, env: {}, readRoots: [], writeRoots: [], allowSpawn: true },
                placement: undefined,
                signal,
            }),
        ),
    "hosts/audio/audio-tools.ts": () => sdkListed(createAudioServer(unread("audio", { devices: ["laptop"], conversationId: "c" }))),
    "hosts/camera/camera-tools.ts": () => sdkListed(createCameraServer(unread("camera", { workspaceRoot: WORKSPACE_ROOT }))),
    "logs/diagnostics-tools.ts": () => sdkListed(createDiagnosticsServer(unread("diagnostics"))),
    "phones/rules/phone-rules-tools.ts": () =>
        sdkListed(createPhonesServer({ phoneRules: unread("phoneRules"), readers: unread("readers"), raise: unread("raise") })),
    "runtimes/daemon-tools/door-reach.ts": () =>
        mounted(async (lease) =>
            (
                await doorReachOf({
                    tools: [{ name: "devices", url: "http://127.0.0.1:1/mcp/devices", token: "" }],
                    daemonSealed: new Set(),
                    lease,
                    relay: createTurnRelay(),
                    note: { path: undefined, resumed: false },
                })
            ).tools,
        ),
    "runtimes/daemon-tools/policy-gate-server.ts": () => sdkListed(gateServer(unread("gate"))),
    "s2s/contacts/contact-mounts.ts": () =>
        mounted((lease) =>
            contactMountsOf(
                { usable: async () => [CONTACT], supervisorOf: () => undefined, door: sdkServerDoor, call: unread("call"), mirrors: { status: () => undefined, sync: unread("sync") } },
                [],
                lease,
                "c",
            ),
        ),
    "terminal/terminal-help.ts": () => sdkListed(terminalHelpServer(unread("terminal", { signal }))),
    "workspace/deps/deps-tools.ts": () => sdkListed(createDepsServer(unread("deps", { canInstall: true }))),
} satisfies Record<string, () => Promise<readonly ServedTool[]>>;

// Its effect too: without both hints the Claude Code binary runs a tool alone and counts it a destructive write. And one
// input shape the SDK's converter throws on (z.record, an intersection) empties the server's whole listing.
for (const [file, listed] of Object.entries(BUILT)) {
    test(`${file}: every tool it builds is listed, says what effect it has, and fits what llama.cpp reads for a local model`, async () => {
        const tools = await listed();
        expect(tools.length).toBeGreaterThan(0);
        expect(projectedOutsideSubset(tools)).toEqual([]);
        expect(tools.filter((tool) => !Effect.safeParse(tool).success).map((tool) => tool.name)).toEqual([]);
    });
}

const sourceFiles = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
            return sourceFiles(path);
        }
        return /(?<!\.test|\.testing|\.d)\.ts$/u.test(entry.name) ? [path] : [];
    });

// What builds a tool server in this daemon: the Agent SDK's in-process one, or the JSON-RPC one the peers share.
const BUILDS_A_SERVER = /\bcreateSdkMcpServer\(|\bcreateMcpServer</u;

test("every file that builds a tool server is walked above", () => {
    const building = sourceFiles(DAEMON_SRC)
        .filter((path) => BUILDS_A_SERVER.test(readFileSync(path, "utf8")))
        .map((path) => relative(DAEMON_SRC, path));
    expect(building.toSorted()).toEqual(Object.keys(BUILT).toSorted());
});
