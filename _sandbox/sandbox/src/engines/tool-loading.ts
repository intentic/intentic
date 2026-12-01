import type { ClaudeSdk } from "./claude-sdk.js";

// Which of the daemon's own servers' tools ride every request of a Claude Code turn, and which wait behind its
// ToolSearch. `all` is how every one of them was mounted until 2026-11-30: the whole server always loaded, 20 tools and
// about 38.5K characters of schema on every request. `hot` keeps only the tools a turn reaches for unprompted and
// defers the rest; the CLI lists a deferred tool's name to the model by itself, and the guidance names each in full, so
// a deferred tool is one ToolSearch away. Which one a conversation gets is the hot-set experiment's arm
// (decide/experiments.ts toolHotSet). Other runtimes read neither flag.

export type ToolLoading = "all" | "hot";

// One tool as an SDK server takes it.
type ServerTool = NonNullable<Parameters<ClaudeSdk["createSdkMcpServer"]>[0]["tools"]>[number];

// What a server's createSdkMcpServer call takes for its tools under one loading.
export interface LoadedTools {
    readonly alwaysLoad?: true;
    readonly tools: ServerTool[];
}

// The per-tool flag the CLI reads (verified against Claude Code 2.1.332: a tool is always loaded when its server is,
// or when its own `_meta` says so). The SDK's server-wide `alwaysLoad` is only this, stamped on every tool.
const ALWAYS_LOAD = "anthropic/alwaysLoad";
const META = "_meta";

// The hot set, by server: `spawn` where the turn may delegate, and `wait` on every turn, since a turn that may not still
// collects its background commands with it and the note a long command comes back with calls it "the `wait` tool", a
// name ToolSearch's `select:` does not answer to (agent-terminals.ts overrunNote). `merge` and `settle` beside `spawn`,
// since every multi-child orchestration reaches for them as held work comes back, and a lead loaded both through
// ToolSearch in every one (2026-12-01, ADEMark C1); a turn that may not delegate is offered neither. `ask` because the
// built-in AskUserQuestion is routed onto it (claude-code-runner.ts toolAliases), so the model's trained call site must
// find it loaded; `code.run` because a mode the model must go looking for gets replaced by its shell habit.
const HOT = {
    subagents: ["spawn", "merge", "settle", "wait"],
    ui: ["ask"],
    code: ["run"],
    watch: [],
} as const satisfies Record<string, readonly string[]>;

// The daemon's own servers whose loading the hot set decides.
export type LoadedServer = keyof typeof HOT;

export const toolLoadingOf = (hotSet: boolean | undefined): ToolLoading => (hotSet === true ? "hot" : "all");

const alwaysLoaded = (tool: ServerTool): ServerTool => ({ ...tool, [META]: { ...tool[META], [ALWAYS_LOAD]: true } });

// The server flag for `all`, the per-tool flag on the hot ones alone for `hot`. Spread into the server's own
// createSdkMcpServer call, so each server still defines its tools in its own module.
export const loadedTools = (server: LoadedServer, tools: readonly ServerTool[], loading: ToolLoading = "all"): LoadedTools => {
    if (loading === "all") {
        return { alwaysLoad: true, tools: [...tools] };
    }
    const hot: ReadonlySet<string> = new Set(HOT[server]);
    return { tools: tools.map((tool) => (hot.has(tool.name) ? alwaysLoaded(tool) : tool)) };
};
