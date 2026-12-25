import { area } from "./browser-testing.js";
import { handleMcpMessage } from "./mcp.js";

// A tool called as a paired sandbox calls it, and the smallest Chrome that call can run in.

export const SANDBOX = "https://sandbox-1.example.dev";

export const callTool = async (name: string, args: Record<string, unknown> = {}, from = SANDBOX) => {
    // SAFETY: a tools/call is always answered with a result envelope (peer-mcp-server.ts), a failure as isError.
    const { result } = (await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, from)) as {
        result: { content: { text: string }[]; isError: boolean; structuredContent?: unknown };
    };
    return { text: result.content.map((block) => block.text).join("\n"), isError: result.isError, structured: result.structuredContent };
};

export interface AgentTab {
    readonly id: number;
    readonly url?: string;
    readonly title?: string;
}

interface AgentPage {
    // The tabs of window 1, the agent's own (agent-window.ts), its front one first. Read on every call, so a test moves a
    // tab by answering differently.
    readonly tabs: () => readonly AgentTab[];
    // The origins Chrome holds a grant for; all of them when left out.
    readonly held?: () => readonly string[];
    // What an injected function answers; throwing is a frame that went away under it.
    readonly run?: (func: unknown, args: readonly unknown[], tabId: number) => unknown;
}

// Whatever a test's own tools need beside it (cookies, downloads) goes in `more`.
export const installAgentPage = ({ tabs, held, run }: AgentPage, more: object = {}): void => {
    const front = () => tabs().map((tab, at) => ({ ...tab, active: at === 0, windowId: 1, status: "complete" }));
    const none = async (): Promise<void> => undefined;
    Object.assign(globalThis, {
        chrome: {
            storage: { local: area(new Map()), session: area(new Map([["agentWindows", { [SANDBOX]: 1 }]])) },
            tabs: {
                query: async () => front(),
                get: async (id: number) => front().find((tab) => tab.id === id),
                update: none,
                reload: none,
                onUpdated: { addListener: () => undefined, removeListener: () => undefined },
            },
            windows: {
                get: async (id: number) => ({ id, focused: false, state: "normal", tabs: front() }),
                update: async (id: number) => ({ id, focused: false }),
            },
            permissions: {
                getAll: async () => ({ origins: held?.() ?? [] }),
                contains: async (request: { origins?: string[] }) => (request.origins ?? []).every((origin) => held?.().includes(origin) ?? true),
            },
            action: { setBadgeText: none, setBadgeBackgroundColor: none, setTitle: none, openPopup: none },
            scripting: {
                executeScript: async (injection: { target: { tabId: number }; func: unknown; args?: unknown[] }) => [
                    { frameId: 0, result: run?.(injection.func, injection.args ?? [], injection.target.tabId) },
                ],
            },
            runtime: { getManifest: () => ({ version: "0.1.0", name: "Intentic" }) },
            ...more,
        },
    });
};
