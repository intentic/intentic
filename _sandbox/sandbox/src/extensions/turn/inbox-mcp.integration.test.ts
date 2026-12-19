import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { z } from "zod";
import { createTurnMounts, type MountTarget, type RpcMessage } from "../../agent/tools/turn-mounts.js";
import type { MountCall, MountEndpoints } from "../../agent/tools/turn-mounts.routes.js";
import type { ExtensionHost } from "../../capabilities/extension-inventory/installed-extensions.js";
import { readWorkspaceFile } from "../../workspace/files/workspace-files.js";
import { cardToolsIn } from "../backend/card-tools.routes.js";
import { extensionMcpToolsOf } from "../backend/extension-mcp.js";
import { createInboxEndpoint } from "./inbox-mcp.js";

// (2026-12-19) The extensions whose findings join the inbox mount no server of their own: one `inbox` server lists every
// source's findings through each one's own list tool and routes a brief by the source named; the turn's shell still
// reaches each by its name.

const extensionsDir = (manifests: Readonly<Record<string, Readonly<Record<string, unknown>>>>): string => {
    const root = mkdtempSync(join(tmpdir(), "inbox-mcp-"));
    for (const [name, manifest] of Object.entries(manifests)) {
        mkdirSync(join(root, name), { recursive: true });
        writeFileSync(
            join(root, name, "intentic-extension.json"),
            JSON.stringify({ publisher: "test", name, version: "1.0.0", engines: { intentic: "^2.0.0" }, server: "server.js", ...manifest }),
        );
    }
    return root;
};

const hostFor = (manifests: Readonly<Record<string, Readonly<Record<string, unknown>>>>, capabilities: Capability[] = []) =>
    ({
        workspace: { root: mkdtempSync(join(tmpdir(), "inbox-mcp-ws-")) },
        files: { read: readWorkspaceFile },
        capabilities: { list: async () => capabilities },
        config: { extensionsDir: extensionsDir(manifests), historyRoot: mkdtempSync(join(tmpdir(), "inbox-mcp-history-")) },
    }) satisfies ExtensionHost;

const healthCard = {
    id: "posthog",
    kind: "cli",
    catalog: { name: "PostHog", icon: "plug", description: "health", category: "business" },
    fields: [{ key: "token", label: "Token", secret: true }],
    env: { POSTHOG_TOKEN: "${token}" },
    skill: "SKILL.md",
};

const MANIFESTS = {
    forge: { contributes: { tools: { inbox: { list: "items", brief: "item_brief" } } } },
    health: { contributes: { capabilities: [healthCard], tools: { needs: ["posthog"], inbox: { list: "findings", brief: "finding_brief" } } } },
    ci: { contributes: { tools: { inbox: { list: "findings" } } } },
    notes: { contributes: { tools: {} } },
};

test("findings sources mount as one inbox server, each only where the turn holds what it needs", async () => {
    const host = hostFor(MANIFESTS);
    const mounts = createTurnMounts({ baseUrl: () => "http://127.0.0.1:8787/mcp" });
    const tools = await extensionMcpToolsOf(host, [], mounts.lease("conv-a"), undefined);
    expect(tools.map((tool) => tool.name).toSorted()).toEqual(["inbox", "notes"]);
    const inbox = tools.find((tool) => tool.name === "inbox");
    const resolved = mounts.resolve(inbox?.token ?? "", "inbox");
    expect("target" in resolved && resolved.target).toEqual({
        kind: "inbox",
        sources: [
            { extension: "test.ci", name: "ci", list: "findings" },
            { extension: "test.forge", name: "forge", list: "items", brief: "item_brief" },
        ],
    });
    // A PostHog card brings product health's findings into the same server, not a server of its own.
    const card: Capability = { id: "ph", kind: "cli", config: { provider: "posthog", token: "t" } };
    const held = await extensionMcpToolsOf(hostFor(MANIFESTS, [card]), [card], mounts.lease("conv-b"), undefined);
    const heldInbox = held.find((tool) => tool.name === "inbox");
    const sources = mounts.resolve(heldInbox?.token ?? "", "inbox");
    expect("target" in sources && sources.target.kind === "inbox" && sources.target.sources.map((source) => source.name).toSorted()).toEqual(["ci", "forge", "health"]);
    // A role whose shelf grants none of them gets no inbox at all.
    expect((await extensionMcpToolsOf(host, [], mounts.lease("conv-c"), ["test.notes"])).map((tool) => tool.name)).toEqual(["notes"]);
});

test("the shell still reaches a source by its own name through the turn's inbox", () => {
    const inbox: MountTarget = { kind: "inbox", sources: [{ extension: "intentic.pipelines", name: "pipelines", list: "findings" }] };
    const mounted = new Map<string, MountTarget>([["inbox", inbox]]);
    expect(cardToolsIn(mounted, "pipelines")).toEqual({ kind: "tools", extension: "intentic.pipelines" });
    expect(cardToolsIn(mounted, "forge-inbox")).toBeUndefined();
});

// What the endpoint answered, read the way a client reads it.
const Listing = z.object({ tools: z.array(z.object({ name: z.string(), inputSchema: z.object({ properties: z.object({ source: z.object({ enum: z.array(z.string()) }) }) }) })) });
const Texts = z.object({ content: z.array(z.object({ text: z.string() })), isError: z.boolean().optional() });
const CallParams = z.object({ name: z.string(), arguments: z.record(z.string(), z.unknown()) });

describe("the inbox endpoint", () => {
    const target = {
        kind: "inbox" as const,
        sources: [
            { extension: "test.forge", name: "forge", list: "items", brief: "item_brief" },
            { extension: "test.ci", name: "ci", list: "findings" },
        ],
    };
    const call: MountCall = { name: "inbox", conversationId: "conv-a", signal: new AbortController().signal };
    const asked: { extension: string; message: RpcMessage }[] = [];
    const tools: MountEndpoints["tools"] = async (to, message) => {
        asked.push({ extension: to.extension, message });
        const params = CallParams.parse(message.params);
        if (to.extension === "test.ci") {
            return { jsonrpc: "2.0", id: message.id ?? null, error: { code: -32000, message: "ci answered 503" } };
        }
        return { jsonrpc: "2.0", id: message.id ?? null, result: { content: [{ type: "text", text: `${params.name} ${JSON.stringify(params.arguments)}` }] } };
    };
    const inbox = createInboxEndpoint(tools);
    const send = (method: string, params: Record<string, unknown> = {}) => inbox(target, { jsonrpc: "2.0", id: 7, method, params }, call);

    beforeEach(() => {
        asked.length = 0;
    });

    test("lists two tools, `source` naming what this turn holds", async () => {
        const answer = Listing.parse((await send("tools/list"))?.result);
        expect(answer.tools.map((tool) => tool.name)).toEqual(["findings", "brief"]);
        expect(answer.tools[0]?.inputSchema.properties.source.enum).toEqual(["forge", "ci"]);
        expect(answer.tools[1]?.inputSchema.properties.source.enum).toEqual(["forge"]);
    });

    test("findings asks every source's list tool with the filter, and says which could not be read", async () => {
        const answer = Texts.parse((await send("tools/call", { name: "findings", arguments: { owed: true, where: "web" } }))?.result);
        expect(asked.map((entry) => [entry.extension, CallParams.parse(entry.message.params).name])).toEqual([
            ["test.forge", "items"],
            ["test.ci", "findings"],
        ]);
        expect(answer.content[0]?.text).toBe(`## forge\nitems {"owed":true,"where":"web"}\n\n## ci\nCould not read it: ci answered 503`);
    });

    test("findings narrows to one source, and refuses one it does not hold", async () => {
        await send("tools/call", { name: "findings", arguments: { source: "forge" } });
        expect(asked.map((entry) => entry.extension)).toEqual(["test.forge"]);
        const refused = Texts.parse((await send("tools/call", { name: "findings", arguments: { source: "posthog" } }))?.result);
        expect(refused.isError).toBe(true);
        expect(refused.content[0]?.text).toContain("Sources: forge, ci");
    });

    test("brief asks the named source's brief tool with the id", async () => {
        const answer = Texts.parse((await send("tools/call", { name: "brief", arguments: { source: "forge", id: "web:issue:12" } }))?.result);
        expect(answer.content[0]?.text).toBe(`item_brief {"id":"web:issue:12"}`);
        const refused = Texts.parse((await send("tools/call", { name: "brief", arguments: { source: "ci", id: "x" } }))?.result);
        expect(refused.isError).toBe(true);
    });
});
