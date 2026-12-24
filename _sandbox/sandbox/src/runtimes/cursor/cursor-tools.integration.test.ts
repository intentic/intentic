import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { AgentTurnSchema } from "@intentic/sandbox-contract/schemas/agent";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import type { SDKCustomTool } from "@cursor/sdk";
import { pino } from "pino";
import type { TurnContext } from "../../agent/providers/adapter.js";
import type { TurnTools } from "../../agent/providers/agent-request.js";
import type { ChildSupervisor } from "../../agent/subagents/children.js";
import { mountedServers } from "../../agent/tools/agent-tools.js";
import { createTurnMounts } from "../../agent/tools/turn-mounts.js";
import { parkedCards } from "../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import type { CommandGuard } from "../../guard/command-guard.js";
import { createTurnTaint } from "../../guard/turn-taint.js";
import { opt } from "../../opt.js";
import { turnRole } from "../../roles/roles.js";
import { type DaemonServersDeps, daemonServersFor } from "../daemon-tools/daemon-servers.js";
import { memoryBlocks } from "../../blocks/blocks-slice.testing.js";
import { CURSOR_MCP_CALL_CEILING_MS, cursorCustomTools } from "./cursor-tools.js";
import type { CursorOwner } from "./turn/cursor-approvals.js";

/* The daemon's own servers as a Cursor turn is served them: the real ones, built for a turn whose MCP client gives up
   after a minute, and called through the custom tools generated from their listings. */

const ROOT = mkdtempSync(join(tmpdir(), "cursor-tools-"));
const conversations = memoryFleet().conversations;
const cards = parkedCards(conversations);

const deps = unstubbed<DaemonServersDeps>("deps", {
    conversations: unstubbed<DaemonServersDeps["conversations"]>("conversations", { holdings: conversations.holdings }),
    config: unstubbed<DaemonServersDeps["config"]>("config", { historyRoot: ROOT }),
    usage: unstubbed<DaemonServersDeps["usage"]>("usage", { turns: async () => [] }),
    dependencies: unstubbed<DaemonServersDeps["dependencies"]>("dependencies", {}),
    agents: unstubbed<DaemonServersDeps["agents"]>("agents", { entry: () => undefined }),
    logger: pino({ level: "silent" }),
    blocks: memoryBlocks(),
    // Not a runner: its children are its own.
    runnerParent: {},
});

const servedTo = (over: { readonly children?: ChildSupervisor; readonly jsExecution?: TurnTools["jsExecution"] } = {}) => {
    const lease = createTurnMounts({ baseUrl: () => "http://127.0.0.1:8787/mcp" }).lease("conv-1");
    const context: TurnContext = {
        base: {
            execution: unstubbed("execution", {}),
            spec: { prompt: "do the thing", cwd: ROOT, conversationId: "conv-1" },
            policy: {},
            tools: { ...opt("jsExecution", over.jsExecution) },
            hooks: { cards },
            signal: new AbortController().signal,
        },
        attachmentPaths: [],
        localCwd: ROOT,
        effectiveCwd: ROOT,
        cliEnv: {},
        steering: undefined,
        ...opt("children", over.children),
    };
    const built = daemonServersFor(deps, {
        input: AgentTurnSchema.parse({ prompt: "do the thing", conversationId: "conv-1" }),
        context,
        role: turnRole({ roles: [], actsAs: undefined, unattended: false }),
        granted: [],
        settings: SandboxSettingsSchema.parse({}),
        mounted: { browser: { servers: [], accounts: {}, ports: {}, passkeys: {} }, desktop: false, lease },
        clientCeilingMs: CURSOR_MCP_CALL_CEILING_MS,
    });
    return { built, lease };
};

const called = async (tools: Record<string, SDKCustomTool>, name: string, args: Parameters<SDKCustomTool["execute"]>[0]): Promise<string> => {
    const answer = await tools[name]?.execute(args, {});
    // SAFETY: what a generated tool answers, its parts all text here.
    return (answer as { content: { text: string }[] }).content.map((part) => part.text).join("\n");
};

const CHILDREN = (over: Partial<ChildSupervisor> = {}): ChildSupervisor => unstubbed<ChildSupervisor>("children", over);

// An owner who answers every call the same way, recording what they were asked.
const ownerSaying = (allow: boolean) => {
    const asked: string[] = [];
    const owner: CursorOwner = {
        approve: async ({ toolName }) => {
            asked.push(toolName);
            return allow ? { allow: true, always: false } : { allow: false, reason: "Not now." };
        },
    };
    return { asked, owner };
};

test("a server whose calls outlast Cursor's MCP client is the loop's to serve, every other is mounted, and both count as mounted", () => {
    const { built, lease } = servedTo();
    const names = built.inProcess.map((server) => server.name);
    expect(names).toEqual(expect.arrayContaining(["ui", "subagents", "deps"]));
    expect(built.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(["watch", "diagnostics"]));
    expect(built.tools.filter((tool) => names.includes(tool.name))).toEqual([]);
    // What the guidance reads: a Cursor turn used to be told of no question tool, no pages and no subagents.
    expect([...mountedServers({ remote: built.tools, inProcess: built.inProcess })]).toEqual(expect.arrayContaining(["ui", "subagents", "watch"]));
    lease.release();
});

test("each tool carries its server's own words, schema and hints under the name every runtime knows it by", async () => {
    const { built, lease } = servedTo({ children: CHILDREN() });
    const tools = await cursorCustomTools(built.inProcess);
    expect(Object.keys(tools)).toEqual(expect.arrayContaining(["mcp__ui__ask", "mcp__ui__show_page", "mcp__subagents__spawn", "mcp__subagents__wait", "mcp__deps__install"]));
    const spawn = tools["mcp__subagents__spawn"];
    // Hand-declared, it had no `harness`, no `retryOf`, no `more`, and named six providers.
    expect(Object.keys((spawn?.inputSchema?.["properties"] ?? {}) as object)).toEqual(expect.arrayContaining(["prompt", "harness", "retryOf", "more", "after"]));
    expect(spawn?.description).not.toBe("");
    expect(tools["mcp__subagents__wait"]?.annotations?.readOnlyHint).toBe(true);
    lease.release();
});

test("a question raised by a tool lands in the turn's stream, and its answer is the tool's", async () => {
    const { built, lease } = servedTo();
    const pushed: AgentEvent[] = [];
    built.relay.attach({ push: (event) => void pushed.push(event) });
    const tools = await cursorCustomTools(built.inProcess);
    const question = { question: "Which store?", header: "Store", multiSelect: false, options: [{ label: "Postgres", description: "" }, { label: "SQLite", description: "" }] };
    const answer = called(tools, "mcp__ui__ask", { questions: [question] });
    while (pushed.length === 0) {
        await new Promise((resolve) => setImmediate(resolve));
    }
    const card = pushed[0];
    cards.resolve({ kind: "question", requestId: card?.kind === "question" ? card.requestId : "", answers: { "Which store?": ["Postgres"] } });
    expect(await answer).toContain("Store: Postgres");
    lease.release();
});

test("a call its server refuses comes back in the server's words, as an error", async () => {
    const { built, lease } = servedTo({ children: CHILDREN() });
    const tools = await cursorCustomTools(built.inProcess);
    expect(await tools["mcp__subagents__spawn"]?.execute({}, {})).toMatchObject({ isError: true, content: [{ type: "text", text: expect.stringContaining("prompt") }] });
    lease.release();
    // Past the turn's end the server is closed, and says so.
    await expect(called(tools, "mcp__subagents__spawn", { prompt: "port it" })).rejects.toThrow("closed");
});

describe("in default mode", () => {
    test("a call that changes something is put to the owner first; one that reads, or itself asks them, is not", async () => {
        const cancelled: string[] = [];
        const { built, lease } = servedTo({
            children: CHILDREN({
                providers: async () => [],
                cancel: async (child) => {
                    cancelled.push(child);
                    return { ok: true };
                },
            }),
        });
        const no = ownerSaying(false);
        const refusing = await cursorCustomTools(built.inProcess, no.owner);
        expect(await refusing["mcp__subagents__cancel"]?.execute({ child: "sub-a" }, {})).toBe("Not now.");
        expect(cancelled).toEqual([]);
        await refusing["mcp__subagents__providers"]?.execute({}, {});
        expect(no.asked).toEqual(["mcp__subagents__cancel"]);
        const yes = ownerSaying(true);
        await (await cursorCustomTools(built.inProcess, yes.owner))["mcp__subagents__cancel"]?.execute({ child: "sub-a" }, {});
        expect(cancelled).toEqual(["sub-a"]);
        lease.release();
    });

    // The rules read the script first and may put up a card of their own; asking beside it would ask twice.
    test("a script is put to the owner once the rules let it through, and only where they put up no card", async () => {
        const { built, lease } = servedTo({ jsExecution: { cwd: ROOT, readRoots: [], writeRoots: [], allowSpawn: false, env: {} } });
        const gateThat = (cardsIt: boolean): CommandGuard => ({
            enforcing: true,
            async *consult() {
                if (cardsIt) {
                    yield { kind: "permission", requestId: "p-1", toolName: "Bash" };
                }
                return { allow: true };
            },
        });
        const { asked, owner } = ownerSaying(false);
        const tools = await cursorCustomTools(built.inProcess, owner);
        const attach = (cardsIt: boolean) => built.relay.attach({ push: () => {}, guard: { gate: gateThat(cardsIt), taint: createTurnTaint() }, approve: owner.approve });
        const detach = attach(false);
        expect(await called(tools, "mcp__code__run", { code: "console.log(1)" })).toBe("Not now.");
        expect(asked).toEqual(["mcp__code__run"]);
        detach();
        attach(true);
        expect(await called(tools, "mcp__code__run", { code: "console.log(1)" })).toContain("1");
        expect(asked).toHaveLength(1);
        lease.release();
    });
});
