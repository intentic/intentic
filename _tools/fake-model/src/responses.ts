// OpenAI Responses wire as Codex actually speaks it (read off the CLI, not docs): request `input` array, SSE event
// names, and the usage block response.completed needs or the CLI reports zero spend. Codex publishes no direct shell
// tool; it's a JS-input `exec` tool reaching `tools.exec_command({cmd: string})`, and cmd must be a string, not an
// array.

export type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };

/** One SSE frame: the `event:` name and the object that rides its `data:` line. */
export type SseFrame = readonly [string, JsonValue];

// Token block response.completed carries; Codex requires the two detail objects too, or it can't parse it, so they're
// always written.
export interface FakeUsage {
    readonly inputTokens?: number;
    readonly outputTokens?: number;
}

const usageBlock = (usage: FakeUsage): JsonValue => {
    const input = usage.inputTokens ?? 1;
    const output = usage.outputTokens ?? 1;
    return {
        input_tokens: input,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens: output,
        output_tokens_details: { reasoning_tokens: 0 },
        total_tokens: input + output,
    };
};

// Minimal valid stream: Codex reads the item whole from response.output_item.done rather than assembling deltas.
// `pieces`: a message said in this many deltas ahead of it, for a model that is still talking; Codex takes a delta only of
// an item it was told of.
export const responseFrames = (id: string, item: JsonValue, usage: FakeUsage = {}, pieces: readonly string[] = []): readonly SseFrame[] => [
    ["response.created", { type: "response.created", response: { id } }],
    ...(pieces.length === 0 ? [] : [["response.output_item.added", { type: "response.output_item.added", item: { ...(item as object), status: "in_progress", content: [] } }] as SseFrame]),
    ...pieces.map((delta): SseFrame => ["response.output_text.delta", { type: "response.output_text.delta", delta }]),
    ["response.output_item.done", { type: "response.output_item.done", item }],
    ["response.completed", { type: "response.completed", response: { id, usage: usageBlock(usage) } }],
];

/** output_text, not text: the other spelling parses and renders as nothing. */
export const assistantMessage = (id: string, text: string): JsonValue => ({
    type: "message",
    id,
    status: "completed",
    role: "assistant",
    content: [{ type: "output_text", text }],
});

// Two shapes, same binary: `codex app-server --stdio` (this daemon) uses a flat `exec_command(cmd: string)` tool;
// `codex exec` instead offers an `exec` tool taking JS that calls `tools.exec_command({cmd})`.
// `codex exec`'s form. JSON.stringify guards a quote in `command` from closing the script's string literal. `text(r)`
// is what returns the result to the model; otherwise the isolate discards it.
export const execScriptCall = (callId: string, command: string): JsonValue =>
    customToolCall(callId, "exec", `const r = await tools.exec_command({cmd: ${JSON.stringify(command)}}); text(r);`);

/** A plain function tool call (`request_user_input` and the collaboration tools take this form, not `exec`'s). */
// A tool offered inside a namespace (an MCP server's, as `mcp__server`) is called by its own name under that namespace.
export const functionCall = (callId: string, name: string, args: JsonValue, namespace?: string): JsonValue => ({
    type: "function_call",
    id: `fc_${callId}`,
    call_id: callId,
    name,
    ...(namespace === undefined ? {} : { namespace }),
    arguments: JSON.stringify(args),
});

// A freeform tool's call (`apply_patch` on a model whose catalog entry offers it as `custom`): raw text, not JSON.
export const customToolCall = (callId: string, name: string, input: string): JsonValue => ({
    type: "custom_tool_call",
    id: `ctc_${callId}`,
    call_id: callId,
    name,
    input,
});

// Three reader vocabularies over a request body, not assertions: a suite states its own expectation. What moves between
// CLI releases is the SHAPE these encapsulate.

export interface ResponsesRequest {
    readonly model?: string;
    readonly input: readonly JsonValue[];
    readonly [key: string]: JsonValue | undefined;
}

const textOf = (content: unknown): string => {
    if (!Array.isArray(content)) {
        return "";
    }
    return content.map((block) => (typeof block === "object" && block !== null ? String((block as Record<string, unknown>)["text"] ?? "") : "")).join(" ");
};

/** The objects of a wire list; anything else in it, or no list at all, is left out. */
const recordsOf = (list: unknown): readonly Record<string, unknown>[] =>
    Array.isArray(list) ? list.filter((item) => typeof item === "object" && item !== null && !Array.isArray(item)) : [];

const messagesOf = (request: ResponsesRequest, role: string): readonly string[] =>
    recordsOf(request.input)
        .filter((item) => item["type"] === "message" && item["role"] === role)
        .map((item) => textOf(item["content"]));

// Developer messages in wire order; an appended `developer_instructions` lands at the head of the first one, ahead of
// Codex's skills block.
export const developerMessages = (request: ResponsesRequest): readonly string[] => messagesOf(request, "developer");

// Top-level `instructions` field; empty string when absent is a statement about the surface, not the prompt.
export const baseInstructions = (request: ResponsesRequest): string => {
    const value = request["instructions"];
    return typeof value === "string" ? value : "";
};

// The base prompt is top-level `instructions` or the first developer message. Since Codex 0.164 a resumed
// namespaced model keeps that first message and appends a replacement block instead; the last replacement wins.
export const systemInstructions = (request: ResponsesRequest): string => {
    const developers = developerMessages(request);
    for (const message of developers.toReversed()) {
        const replacement = /^<model_instructions>\nThe following instructions replace the previous base instructions:\n\n([\s\S]*)\n<\/model_instructions>$/u.exec(message);
        if (replacement !== null) {
            return replacement[1] ?? "";
        }
    }
    const top = baseInstructions(request);
    return top !== "" ? top : (developers[0] ?? "");
};

/** Last message is the turn's prompt; the one before it is Codex's environment context. */
export const userMessages = (request: ResponsesRequest): readonly string[] => messagesOf(request, "user");

// Reads tools from both surfaces the binary uses: the flat top-level `tools` field, and `additional_tools`' namespaced
// entries (reported as `namespace.name`). Reading only one under-reports what's offered.
export const toolNames = (request: ResponsesRequest): readonly string[] =>
    [
        ...recordsOf(request["tools"]),
        ...recordsOf(request.input).flatMap((item) => (item["type"] === "additional_tools" ? recordsOf(item["tools"]) : [])),
    ].flatMap((tool) =>
        tool["type"] === "namespace"
            ? recordsOf(tool["tools"]).map((nested) => `${String(tool["name"])}.${String(nested["name"])}`)
            : // web_search and friends carry a type but no name.
              [String(tool["name"] ?? tool["type"])],
    );

// Same tool is bare `request_user_input` on one surface, namespaced on the other; matching only one spelling silently
// inverts on half the catalog. Matches either form.
export const hasTool = (request: ResponsesRequest, name: string): boolean =>
    toolNames(request).some((offered) => offered === name || offered.endsWith(`.${name}`));

// Outputs the CLI sent back for tool calls, keyed by call id: the only proof a command actually ran, not just was
// reported as run.
export const toolOutputs = (request: ResponsesRequest): ReadonlyMap<string, string> =>
    new Map(
        recordsOf(request.input)
            .filter((item) => item["type"] === "custom_tool_call_output" || item["type"] === "function_call_output")
            .map((item): [string, string] => [String(item["call_id"]), typeof item["output"] === "string" ? item["output"] : textOf(item["output"])]),
    );
