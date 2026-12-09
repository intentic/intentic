import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { unstubbed } from "@intentic/testing";
import type { ConversationActors } from "../../../conversations/actor/conversation-actors.js";
import { jsExecutionServer } from "../../../execution/js-tool.js";
import { uiServer } from "../../pages/ui-server.js";
import type { ChildSupervisor } from "../../subagents/children.js";
import { subagentWaitServer } from "../../subagents/waiting/subagent-wait.js";
import { workflowTools } from "../../subagents/workflows/script-run-tools.js";
import { watchServer } from "../../verification/watch-server.js";
import { alwaysLoadedOf, definitionChars, listedTools, type ListedTool } from "./sdk-server.testing.js";
import { type ToolLoading, toolLoadingOf } from "../../../engines/tool-loading.js";

// Which of the daemon's own servers' tools a Claude Code turn keeps in every request, read off what `tools/list` hands
// the CLI: the hot-set experiment's two arms (decide/experiments.ts toolHotSet), and what each loaded tool costs.

const signal = new AbortController().signal;

// The `subagents` server of a turn that may delegate (every supervision tool and the workflow tools) or may not.
const subagentsServer = (loading: ToolLoading, delegates: boolean): McpSdkServerConfigWithInstance => {
    const base = { conversationId: "parent", conversations: unstubbed<ConversationActors>("conversations", {}), signal, loading };
    if (!delegates) {
        return subagentWaitServer(base);
    }
    const workflows = workflowTools(unstubbed<Parameters<typeof workflowTools>[0]>("workflows", {}), signal);
    return subagentWaitServer({ ...base, children: unstubbed<ChildSupervisor>("children", {}), extraTools: workflows });
};

// The four servers as a delegating turn with the page tools on mounts them: every one of their 20 tools.
const daemonServers = (loading: ToolLoading, delegates = true) => ({
    subagents: subagentsServer(loading, delegates),
    ui: uiServer({
        ask: { cards: unstubbed("cards", {}), conversationId: "parent", signal, cwd: WORKSPACE_ROOT, push: () => undefined },
        pages: { workspaceRoot: WORKSPACE_ROOT, cwd: WORKSPACE_ROOT, push: () => undefined, cards: unstubbed("cards", {}), signal, mediaKey: "/tmp/key" },
        loading,
    }),
    code: jsExecutionServer(
        { plan: { cwd: WORKSPACE_ROOT, env: {}, readRoots: [WORKSPACE_ROOT], writeRoots: [WORKSPACE_ROOT], allowSpawn: true }, placement: undefined, signal },
        loading,
    ),
    watch: watchServer({
        conversations: unstubbed("conversations", {}),
        conversationId: "parent",
        cwd: WORKSPACE_ROOT,
        env: {},
        profile: { agent: "claude", harness: "native" },
        loading,
    }),
});

const listed = async (loading: ToolLoading, delegates = true): Promise<Readonly<Record<string, readonly ListedTool[]>>> =>
    Object.fromEntries(
        await Promise.all(Object.entries(daemonServers(loading, delegates)).map(async ([name, server]) => [name, await listedTools(server)] as const)),
    );

const alwaysLoaded = (servers: Readonly<Record<string, readonly ListedTool[]>>): Readonly<Record<string, readonly string[]>> =>
    Object.fromEntries(Object.entries(servers).map(([name, tools]) => [name, alwaysLoadedOf(tools)]));

// What the always-loaded tools of every server cost each request, in characters of JSON.
const loadedChars = (servers: Readonly<Record<string, readonly ListedTool[]>>): number =>
    Object.entries(servers).reduce(
        (sum, [name, tools]) => sum + tools.filter((tool) => alwaysLoadedOf([tool]).length > 0).reduce((chars, tool) => chars + definitionChars(name, tool), 0),
        0,
    );

test("only a conversation drawn into the hot set's arm gets the hot loading", () => {
    expect(toolLoadingOf(true)).toBe("hot");
    expect(toolLoadingOf(false)).toBe("all");
    expect(toolLoadingOf(undefined)).toBe("all");
});

// A turn on the lean harness profile is offered the core tools alone, whatever its hot-set arm would have been.
test("the lean profile's loading is core, and every other profile keeps its arm's", () => {
    expect(toolLoadingOf(true, "lean")).toBe("core");
    expect(toolLoadingOf(undefined, "lean")).toBe("core");
    expect(toolLoadingOf(true, "standard")).toBe("hot");
    expect(toolLoadingOf(undefined, "standard")).toBe("all");
    expect(toolLoadingOf(true, "strong")).toBe("hot");
});

// Withheld, not deferred: a core-tools turn has no tool search to find the rest behind, and no window for their schemas.
// Of the four servers it mounts these two: the JS backend and the watch are not mounted for it at all
// (decide/harness-profile.ts profileRole, harness-servers.ts watchServerFor).
test("core loading offers wait, stop and the question card, and nothing else of the daemon's servers", async () => {
    const { subagents, ui } = daemonServers("core");
    const servers = { subagents: await listedTools(subagents), ui: await listedTools(ui) };

    expect(Object.fromEntries(Object.entries(servers).map(([name, tools]) => [name, tools.map((tool) => tool.name)]))).toEqual({
        subagents: ["wait", "stop"],
        ui: ["ask"],
    });
    expect(alwaysLoaded(servers)).toEqual({ subagents: ["wait", "stop"], ui: ["ask"] });
    // A fraction of what even the hot arm keeps loaded.
    expect(loadedChars(servers)).toBeLessThan(loadedChars(await listed("hot")) / 2);
});

test("the control arm keeps every tool of the daemon's servers in every request", async () => {
    expect(alwaysLoaded(await listed("all"))).toEqual({
        subagents: [
            "providers",
            "spawn",
            "delegate",
            "send",
            "cancel",
            "answer",
            "merge",
            "settle",
            "wait",
            "workflow",
            "workflow_status",
            "workflow_stop",
            "keep",
            "stop",
        ],
        ui: ["show_page", "ask_page", "ask"],
        code: ["run"],
        watch: ["start", "stop"],
    });
});

test("the hot arm keeps spawn, merge, settle, wait, the question card and code.run, and defers every other tool", async () => {
    const servers = await listed("hot");
    expect(alwaysLoaded(servers)).toEqual({ subagents: ["spawn", "merge", "settle", "wait"], ui: ["ask"], code: ["run"], watch: [] });
    // Deferred, not withheld: every tool is still listed, for ToolSearch to load.
    expect(Object.values(servers).flat()).toHaveLength(20);
});

// A turn that may not delegate is offered no spawn, and still collects its background commands with wait.
test("the hot arm keeps wait loaded on a turn that may not delegate", async () => {
    expect(alwaysLoaded(await listed("hot", false))).toEqual({ subagents: ["wait"], ui: ["ask"], code: ["run"], watch: [] });
});

// The hot arm's point: a small part of the control's prefix. Measured 2026-11-30 on this fixture, after the four longest
// descriptions were cut: the control loads about 29.2K characters (37.6K before the cut), the hot arm about 9.3K, under a
// third. 2026-12-01: `merge` and `settle` joined the hot set, their words cut to about 300 characters each, since every
// multi-child orchestration loaded both through ToolSearch: the hot arm about 10.5K of the control's 29.0K.
// 2026-12-04: the control's own cold tools were cut to 26.8K while the hot arm held at 10.3K (spawn 4.6K, wait 2.5K), so the
// ratio crossed three eighths with nothing hot growing; the bound is two fifths, and the budgets below hold each hot tool.
test("the hot arm's always-loaded tools cost under two fifths of the control's", async () => {
    const all = loadedChars(await listed("all"));
    const hot = loadedChars(await listed("hot"));
    expect(hot * 5).toBeLessThan(all * 2);
});

// Each loaded tool's description is paid on every request of every turn. Budgets in characters of the tool's JSON as the
// Messages API is sent it, set a little above where the cut of 2026-11-30 left each one on this fixture (spawn 7,058 to
// 4,544 with `more` added and the child brief kept whole, wait 4,721 to 2,541, show_page 4,969 to 2,763, workflow 3,112 to
// 2,012), so a description grows back only on purpose. 2026-12-09: spawn to 5,350, on purpose: every optional field
// takes null as left out (each one's schema gains a null branch) and `quoteTask` was added (spawn-args.ts, ADEMark C1).
const BUDGETS = {
    "subagents.spawn": 5_350,
    "subagents.wait": 2_700,
    "subagents.workflow": 2_150,
    "ui.show_page": 2_900,
} as const satisfies Record<string, number>;

test("the four longest descriptions stay within their budgets", async () => {
    const servers = await listed("all");
    const over = Object.entries(BUDGETS).flatMap(([key, budget]) => {
        const [server = "", name] = key.split(".");
        const tool = servers[server]?.find((each) => each.name === name);
        const size = tool === undefined ? Number.POSITIVE_INFINITY : definitionChars(server, tool);
        return size > budget ? [`${key}: ${size} > ${budget}`] : [];
    });
    expect(over).toEqual([]);
});
