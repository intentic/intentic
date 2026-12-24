import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { unstubbed } from "@intentic/testing";
import type { ConversationActors } from "../../../conversations/actor/conversation-actors.js";
import { jsExecutionServer } from "../../../execution/js-tool.js";
import { uiServer } from "../../pages/ui-server.js";
import type { ChildSupervisor } from "../../subagents/children.js";
import { subagentWaitServer } from "../../subagents/waiting/subagent-wait.js";
import { fanoutTools } from "../../subagents/workflows/script-run-tools.js";
import { watchServer } from "../../verification/watch-server.js";
import { alwaysLoadedOf, definitionChars, listedTools, type ListedTool } from "./sdk-server.testing.js";
import { type ToolLoading, toolLoadingOf } from "../../../engines/tool-loading.js";

// Which of the daemon's own servers' tools a Claude Code turn keeps in every request, read off what `tools/list` hands
// the CLI: the hot-set experiment's two arms (decide/experiments.ts toolHotSet), and what each loaded tool costs.

const signal = new AbortController().signal;

// The `subagents` server of a turn that may delegate (every supervision tool and the fan-out tools) or may not.
const subagentsServer = (loading: ToolLoading, delegates: boolean): McpSdkServerConfigWithInstance => {
    const base = { conversationId: "parent", conversations: unstubbed<ConversationActors>("conversations", {}), signal, loading };
    if (!delegates) {
        return subagentWaitServer(base);
    }
    const workflows = fanoutTools(unstubbed<Parameters<typeof fanoutTools>[0]>("workflows", {}), signal);
    return subagentWaitServer({ ...base, children: unstubbed<ChildSupervisor>("children", {}), extraTools: workflows });
};

// The four servers as a delegating turn with the page tools on mounts them: every one of their 20 tools.
const daemonServers = (loading: ToolLoading, delegates = true) => ({
    subagents: subagentsServer(loading, delegates),
    ui: uiServer({
        ask: { cards: unstubbed("cards", {}), conversationId: "parent", signal, cwd: WORKSPACE_ROOT, push: () => undefined },
        pages: {
            workspaceRoot: WORKSPACE_ROOT,
            cwd: WORKSPACE_ROOT,
            push: () => undefined,
            cards: unstubbed("cards", {}),
            signal,
            mediaKey: "/tmp/key",
        },
        loading,
    }),
    code: jsExecutionServer(
        {
            plan: { cwd: WORKSPACE_ROOT, env: {}, readRoots: [WORKSPACE_ROOT], writeRoots: [WORKSPACE_ROOT], allowSpawn: true },
            placement: undefined,
            signal,
        },
        loading,
    ),
    watch: watchServer({
        checks: true,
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
        await Promise.all(
            Object.entries(daemonServers(loading, delegates)).map(async ([name, server]) => [name, await listedTools(server)] as const),
        ),
    );

const alwaysLoaded = (servers: Readonly<Record<string, readonly ListedTool[]>>): Readonly<Record<string, readonly string[]>> =>
    Object.fromEntries(Object.entries(servers).map(([name, tools]) => [name, alwaysLoadedOf(tools)]));

// What the always-loaded tools of every server cost each request, in characters of JSON.
const loadedChars = (servers: Readonly<Record<string, readonly ListedTool[]>>): number =>
    Object.entries(servers).reduce(
        (sum, [name, tools]) =>
            sum + tools.filter((tool) => alwaysLoadedOf([tool]).length > 0).reduce((chars, tool) => chars + definitionChars(name, tool), 0),
        0,
    );

// A turn on the lean harness profile is offered the core tools alone, whatever its hot-set arm would have been.
test.each([
    [true, undefined, "hot"],
    [undefined, undefined, "all"],
    [true, "strong", "hot"],
    [true, "lean", "core"],
    [undefined, "lean", "core"],
] as const)("hot-set arm %p on the %p profile loads %p", (hot, profile, loading) => {
    expect(toolLoadingOf(hot, profile)).toBe(loading);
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

test("the hot arm keeps spawn, merge, settle, wait, the question card and code.run, and defers every other tool", async () => {
    const servers = await listed("hot");
    expect(alwaysLoaded(servers)).toEqual({ subagents: ["spawn", "merge", "settle", "wait"], ui: ["ask"], code: ["run"], watch: [] });
    // Deferred, not withheld: every tool is still listed, for ToolSearch to load.
    expect(Object.values(servers).flat()).toHaveLength(Object.values(await listed("all")).flat().length);
    // Paid on every request of every turn: 9,586 characters on 2026-12-15, and grown past this only on purpose.
    expect(loadedChars(servers)).toBeLessThan(10_100);
    // A turn that may not delegate is offered no spawn, and still collects its background commands with wait.
    expect(alwaysLoaded(await listed("hot", false))).toEqual({ subagents: ["wait"], ui: ["ask"], code: ["run"], watch: [] });
});
