import { HARNESS_PROFILE_SETTINGS, type HarnessProfile } from "@intentic/sandbox-contract/models/harness/harness-profile";
import type { ClaudeSdk } from "./claude-sdk.js";

// Which of the daemon's own servers' tools ride every request of a Claude Code turn, and which wait behind its
// ToolSearch. `all` is how every one of them was mounted until 2026-11-30: the whole server always loaded, 20 tools and
// about 38.5K characters of schema on every request. `hot` keeps only the tools a turn reaches for unprompted and
// defers the rest; the CLI lists a deferred tool's name to the model by itself, and the guidance names each in full, so
// a deferred tool is one ToolSearch away. Which one a conversation gets is the hot-set experiment's arm
// (decide/experiments.ts toolHotSet). Other runtimes read neither flag.

// `core` is neither: a turn on the lean harness profile (contract models/harness/harness-profile.ts, `tools: "core"`) is offered
// only the tools it cannot work without, and the rest are not offered at all, since such a turn has no tool search to
// find them behind and no window to carry their schemas. Every runtime's door reads this one, since it withholds tools
// rather than flagging them.

export type ToolLoading = "all" | "hot" | "core";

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

// What a core-tools turn is offered of each server: `wait`, because a command that outruns its call comes back naming
// it, and `stop` beside it to end one; `result`, the door a spawned child hands its parent's schema back through,
// which is offered only to such a child anyway; and the question card. Nothing that starts or lands another agent's
// work, draws a page, or wakes the conversation later. The JS backend and the watch are named for the type alone: such
// a turn mounts neither (decide/harness-profile.ts profileRole, harness-servers.ts watchServerFor), and a server left
// with no tool answers `tools/list` with an error. A role that grants the JS backend gets it whole: its loading is
// asked by the hot set alone (claude-code-runner.ts).
const CORE = {
    subagents: ["wait", "stop", "result"],
    ui: ["ask"],
    code: [],
    watch: [],
} as const satisfies Record<LoadedServer, readonly string[]>;

export const toolLoadingOf = (hotSet: boolean | undefined, profile?: HarnessProfile): ToolLoading => {
    if (HARNESS_PROFILE_SETTINGS[profile ?? "strong"].tools === "core") {
        return "core";
    }
    return hotSet === true ? "hot" : "all";
};

const alwaysLoaded = (tool: ServerTool): ServerTool => ({ ...tool, [META]: { ...tool[META], [ALWAYS_LOAD]: true } });

// The server flag for `all`, the per-tool flag on the hot ones alone for `hot`, the core ones alone for `core`. Spread into the server's own
// createSdkMcpServer call, so each server still defines its tools in its own module.
export const loadedTools = (server: LoadedServer, tools: readonly ServerTool[], loading: ToolLoading = "all"): LoadedTools => {
    if (loading === "all") {
        return { alwaysLoad: true, tools: [...tools] };
    }
    if (loading === "core") {
        const core: ReadonlySet<string> = new Set(CORE[server]);
        return { alwaysLoad: true, tools: tools.filter((tool) => core.has(tool.name)) };
    }
    const hot: ReadonlySet<string> = new Set(HOT[server]);
    return { tools: tools.map((tool) => (hot.has(tool.name) ? alwaysLoaded(tool) : tool)) };
};
