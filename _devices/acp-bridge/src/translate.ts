import { basename, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { SessionUpdate, ToolCallContent as AcpToolCallContent, ToolCallLocation as AcpToolCallLocation } from "@agentclientprotocol/sdk/unstable";
import { WORKSPACE_ROOT } from "@intentic/constants";
import type { AttachFrame } from "@intentic/sandbox-contract/events/agent-events";
import type { ToolCallContent, ToolCallLocation } from "@intentic/sandbox-contract/events/requests";
import type { TranscriptTool } from "@intentic/sandbox-contract/events/transcript";

// Attach stream to ACP session/update, the mechanical reverse of acp-events.ts; a tool's first sighting is `tool_call`,
// every later one `tool_call_update`.
// Paths: workspace-root-relative joins onto the session cwd, a stray sandbox-absolute /work path is stripped first;
// anything else passes through unchanged.
// Drops terminal/browser facts, init, usage/rate-limit, and commands (no ACP slot); cards, errors and the session fact
// are handled in bridge.ts.

export const editorPath = (path: string, cwd: string): string => {
    if (isAbsolute(path)) {
        if (path === WORKSPACE_ROOT) {
            return cwd;
        }
        return path.startsWith(`${WORKSPACE_ROOT}/`) ? join(cwd, path.slice(WORKSPACE_ROOT.length + 1)) : path;
    }
    return join(cwd, path);
};

const mapLocations = (locations: readonly ToolCallLocation[], cwd: string): AcpToolCallLocation[] =>
    locations.map((location) => ({ path: editorPath(location.path, cwd), ...(location.line === undefined ? {} : { line: location.line }) }));

const mapContentEntry = (entry: ToolCallContent, cwd: string): AcpToolCallContent => {
    if (entry.type === "text") {
        return { type: "content", content: { type: "text", text: entry.text } };
    }
    if (entry.type === "image") {
        // ACP's image block wants base64; a resource_link instead points the editor at the synced mirror copy. A URL made
        // from the path, not `file://` before it: a Windows path has a drive and backslashes, which make no URL that way.
        const path = editorPath(entry.path, cwd);
        return { type: "content", content: { type: "resource_link", uri: pathToFileURL(path).href, name: basename(path) } };
    }
    return {
        type: "diff",
        path: editorPath(entry.path, cwd),
        ...(entry.oldText !== undefined ? { oldText: entry.oldText } : {}),
        newText: entry.newText,
    };
};

const toolCall = (tool: TranscriptTool, cwd: string, first: boolean): SessionUpdate => {
    const shared = {
        toolCallId: tool.id,
        status: tool.status === "interrupted" ? ("failed" as const) : tool.status,
        ...(tool.locations === undefined ? {} : { locations: mapLocations(tool.locations, cwd) }),
        ...(tool.content === undefined ? {} : { content: tool.content.map((entry) => mapContentEntry(entry, cwd)) }),
    };
    return first
        ? { sessionUpdate: "tool_call", title: tool.target === undefined ? tool.name : `${tool.name}: ${tool.target}`, kind: tool.category, ...shared }
        : { sessionUpdate: "tool_call_update", ...shared };
};

/** One session's translator: attach frames in, ACP updates out, tracking which tool calls it has announced. */
export const createTranslator = (cwd: string): ((frame: AttachFrame) => SessionUpdate[]) => {
    const announced = new Set<string>();
    return (frame) => {
        if (frame.kind === "fact") {
            return frame.fact.kind === "context_usage" ? [{ sessionUpdate: "usage_update", used: frame.fact.tokens, size: frame.fact.contextWindow }] : [];
        }
        if (frame.kind !== "patch") {
            return [];
        }
        const { patch } = frame;
        switch (patch.op) {
            case "text":
                return [{ sessionUpdate: "agent_message_chunk", content: { type: "text", text: patch.text } }];
            case "thinking":
                return [{ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: patch.text } }];
            // One card per patch: a helper's nested calls arrive as patches of their own, never inside their parent's.
            case "tool": {
                const first = !announced.has(patch.tool.id);
                announced.add(patch.tool.id);
                return [toolCall(patch.tool, cwd, first)];
            }
            // A helper's reasoning has no place in ACP's updates, which carry only the session's own thought.
            case "toolThinking":
                return [];
            case "append":
                // A notice becomes one line; prose and cards arrive through their own patches instead.
                return patch.row.role === "notice" ? [{ sessionUpdate: "agent_message_chunk", content: { type: "text", text: patch.row.text } }] : [];
            case "replace":
                // Todos are ACP's plan checklist, reversed from acp-events.ts; priority is synthesized, unlike the
                // checklist.
                return patch.row.todos === undefined
                    ? []
                    : [{ sessionUpdate: "plan", entries: patch.row.todos.map((item) => ({ content: item.content, priority: "medium", status: item.status })) }];
            case "drop":
                return [];
        }
    };
};
