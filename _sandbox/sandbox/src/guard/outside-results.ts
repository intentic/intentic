import { cleanMcpResult, type McpOutputOptions } from "./mcp-output.js";
import type { HookCallback, HookCallbackMatcher, HookEvent, PostToolUseHookInput } from "@anthropic-ai/claude-agent-sdk";
import { classifyCommand } from "@intentic/sandbox-contract/policy/command-classes";
import { DeviceToolArgumentsSchema, DEVICES_SERVER, deviceToolProvenance } from "@intentic/sandbox-contract/policy/devices/device-tool-provenance";
import { CONTROL_MCP_SERVERS } from "@intentic/sandbox-contract/policy/reserved-servers";
import { JS_TOOL_NAME } from "../seams/js-tool-names.js";
import { wrapOutsideContent } from "@intentic/base/outside-text";
import { z } from "zod";
import type { InProcessServer } from "../agent/tools/turn-mounts.js";

// Wraps tool results that pull outside content into the turn mid-run, the counterpart to automations/scheduler.ts's
// turn-birth wrap. Runs on PostToolUse, which fires for every tool including ones not yet written, so the default is
// wrap and exceptions are named explicitly. Wraps only the fields that carry content, never the whole result object.

// The exceptions to wrap-by-default are the daemon's own control servers (contract reserved-servers.ts, the `control`
// subset): none carries content from outside this container, browser servers deliberately excluded. Pinned by the
// conformance test in outside-results.test.ts, which discovers every mounted server and checks it against that list.
// Within the outside `devices` server, the tools contract device-tool-provenance.ts names control are exceptions too.

// `mcp__<server>__<tool>`, the SDK's naming for an MCP tool; anything else is a native tool.
const MCP_TOOL = /^mcp__([^_](?:[^_]|_[^_])*)__/;

export const mcpServerOf = (toolName: string): string | undefined => MCP_TOOL.exec(toolName)?.[1];

// What this tool result should be wrapped as, the envelope's source label, or undefined to leave it alone. Pure, so the
// whole matrix is a table test.
export const outsideSourceOf = (toolName: string, toolInput: unknown): string | undefined => {
    if (toolName === "WebFetch") {
        return "web";
    }
    if (toolName === "WebSearch") {
        return "web-search";
    }
    if (toolName === "Bash") {
        const command = (toolInput as { command?: unknown } | null)?.command;
        if (typeof command !== "string") {
            return undefined;
        }
        // Same classifier the command gate runs before the command; loopback is excluded by the class itself.
        return classifyCommand(command, { locus: "sandbox" }).includes("network.outbound") ? "shell-fetch" : undefined;
    }
    // Same rule as Bash, checked before the server fallback since the `code` server is INTERNAL.
    if (toolName === JS_TOOL_NAME) {
        const code = (toolInput as { code?: unknown } | null)?.code;
        if (typeof code !== "string") {
            return undefined;
        }
        return classifyCommand(code, { locus: "sandbox" }).includes("network.outbound") ? "code-fetch" : undefined;
    }
    const server = mcpServerOf(toolName);
    if (server === undefined || CONTROL_MCP_SERVERS.has(server)) {
        return undefined;
    }
    // The one outside server narrowed per tool: a devices tool that answers only the computer's own state is not outside.
    if (server === DEVICES_SERVER) {
        const args = DeviceToolArgumentsSchema.safeParse(toolInput);
        return deviceToolProvenance(toolName.slice(`mcp__${server}__`.length), args.success ? args.data : undefined) === "control"
            ? undefined
            : server;
    }
    return server;
};

// Wraps a string field in place; anything that is not a non-empty string is left alone.
const sealed = (value: unknown, source: string): unknown =>
    typeof value === "string" && value !== "" ? wrapOutsideContent(value, { source }) : value;

// Applies the envelope to a tool result's content-bearing parts. Returns the same reference when nothing changed, the
// convention agent-redaction.ts maskDeep also uses.
export const sealResult = (toolName: string, result: unknown, source: string): unknown => {
    if (typeof result === "string") {
        // Some tools answer with a bare string; the whole of it is the content.
        return sealed(result, source);
    }
    if (result === null || typeof result !== "object") {
        return result;
    }
    const record = result as Record<string, unknown>;
    // MCP result shape `{ content: [{ type, text }] }`; only text parts are wrapped, not image data.
    if (Array.isArray(record["content"])) {
        const parts = record["content"] as unknown[];
        const wrapped = parts.map((part) => {
            if (part === null || typeof part !== "object") {
                return part;
            }
            const item = part as Record<string, unknown>;
            if (item["type"] !== "text" || typeof item["text"] !== "string") {
                return part;
            }
            const text = sealed(item["text"], source);
            return text === item["text"] ? part : { ...item, text };
        });
        return wrapped.some((part, index) => part !== parts[index]) ? { ...record, content: wrapped } : result;
    }
    // Native tools' content fields; Bash's stderr wraps alongside stdout, an error is still its words.
    const FIELDS: Readonly<Record<string, readonly string[]>> = {
        Bash: ["stdout", "stderr"],
        WebFetch: ["result"],
        WebSearch: ["results"],
    };
    const fields = FIELDS[toolName];
    if (fields === undefined) {
        return result;
    }
    const entries = fields.flatMap((field) => {
        if (!(field in record)) {
            return [];
        }
        // WebSearch answers with an array of hits and commentary strings; wrap the strings in it.
        const current = record[field];
        const next = Array.isArray(current) ? current.map((item) => sealed(item, source)) : sealed(current, source);
        const changed = Array.isArray(current) ? (next as unknown[]).some((item, index) => item !== current[index]) : next !== current;
        return changed ? [[field, next] as const] : [];
    });
    return entries.length === 0 ? result : { ...record, ...Object.fromEntries(entries) };
};

// A call the classifier cannot read counts as outside, labelled by its tool: the taint bit may only err toward set.
const classifiedSource = (toolName: string, toolInput: unknown): string | undefined => {
    try {
        return outsideSourceOf(toolName, toolInput);
    } catch {
        return toolName;
    }
};

// A call's input and its result as a PostToolUse hook hands them over, whatever tool made them: the classifier and the
// sealer read them field by field, and the door hands over the same two from an MCP call.
type ToolInput = PostToolUseHookInput["tool_input"];
type ToolResult = PostToolUseHookInput["tool_response"];

/**
 * One tool result as it enters the turn: wrapped where it carries outside content, the same reference where it does not.
 * `onWrapped` marks the turn's taint bit (guard/turn-taint.ts), fired when a result was actually rewritten, not merely
 * eligible, or when an eligible one could not be sealed. The one rule both the Claude loop's PostToolUse hook and the
 * daemon's MCP door (sealedDoor below) apply, so a server answers the same whichever runtime called it.
 */
export const sealOutside = (toolName: string, toolInput: ToolInput, result: ToolResult, onWrapped: (source: string) => void): ToolResult => {
    const source = classifiedSource(toolName, toolInput);
    if (source === undefined) {
        return result;
    }
    let wrapped: ToolResult;
    try {
        wrapped = sealResult(toolName, result, source);
    } catch {
        // An unexpected result shape is left unwrapped rather than failing its tool call, but its outside content still
        // entered the turn, so the taint bit is set all the same.
        onWrapped(source);
        return result;
    }
    if (wrapped !== result) {
        onWrapped(source);
    }
    return wrapped;
};

export const outsideResultHooks = (
    onWrapped: (source: string) => void,
    cleaning?: McpOutputOptions,
    redact?: HookCallback,
): Partial<Record<HookEvent, HookCallbackMatcher[]>> => ({
    PostToolUse: [
        {
            // No matcher: every tool, including ones nobody has written yet.
            hooks: [
                async (input, toolUseId, options) => {
                    if (input.hook_event_name !== "PostToolUse") {
                        return {};
                    }
                    // Compose result rewrites: independent SDK hooks each receive the original response.
                    const redacted = await redact?.(input, toolUseId, options);
                    const specific = redacted !== undefined && "hookSpecificOutput" in redacted ? redacted.hookSpecificOutput : undefined;
                    const response =
                        specific !== undefined && specific.hookEventName === "PostToolUse" && "updatedToolOutput" in specific
                            ? specific.updatedToolOutput
                            : input.tool_response;
                    const wrapped = sealOutside(input.tool_name, input.tool_input, cleanMcpResult(input.tool_name, response, cleaning), onWrapped);
                    if (wrapped === input.tool_response) {
                        return {};
                    }
                    return { hookSpecificOutput: { hookEventName: "PostToolUse" as const, updatedToolOutput: wrapped } };
                },
            ],
        },
    ],
});

// What a door call names: the tool, and the arguments its classification reads.
const CallParamsSchema = z.object({ name: z.string(), arguments: z.unknown().optional() });

/**
 * A daemon server served through the MCP door (runtimes/daemon-tools/sdk-door.ts), its tool results classified and sealed exactly
 * as the Claude loop's PostToolUse hook seals them, under the name the model calls it by (`mcp__<server>__<tool>`):
 * the conformance in outside-results.test.ts holds this path to the same provenance table.
 */
export const sealedDoor = (
    server: InProcessServer,
    serverName: string,
    onWrapped: (source: string) => void,
    cleaning?: McpOutputOptions,
): InProcessServer => ({
    handle: async (message, signal) => {
        const answer = await server.handle(message, signal);
        const call = message.method === "tools/call" ? CallParamsSchema.safeParse(message.params) : undefined;
        if (call?.success !== true || answer?.result === undefined) {
            return answer;
        }
        const tool = `mcp__${serverName}__${call.data.name}`;
        const result = sealOutside(tool, call.data.arguments, cleanMcpResult(tool, answer.result, cleaning), onWrapped);
        return result === answer.result ? answer : { ...answer, result };
    },
    close: server.close,
});
