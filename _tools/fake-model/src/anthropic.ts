import type { FakeUsage, JsonValue, ResponsesRequest, SseFrame } from "./responses.js";

// The Anthropic Messages dialect, as the Claude Code CLI speaks it: the request a turn posts, read into the Responses
// shape every reader in responses.ts already takes, and the SSE frames that answer it with prose or a tool call.

interface AnthropicBlock {
    readonly type?: string;
    readonly text?: string;
    readonly id?: string;
    readonly name?: string;
    readonly input?: JsonValue;
    readonly tool_use_id?: string;
    readonly content?: string | readonly AnthropicBlock[];
}

interface AnthropicMessage {
    readonly role?: string;
    readonly content?: string | readonly AnthropicBlock[];
}

// A bare string is the one-text-block shorthand the API accepts for both `system` and a message's `content`.
const blocksOf = (content: string | readonly AnthropicBlock[] | undefined): readonly AnthropicBlock[] => {
    if (content === undefined) {
        return [];
    }
    // SAFETY: Array.isArray narrows a readonly array to any[]; the element type is the declared one.
    return Array.isArray(content) ? (content as readonly AnthropicBlock[]) : [{ type: "text", text: String(content) }];
};

const textOf = (content: string | readonly AnthropicBlock[] | undefined): string =>
    blocksOf(content)
        .filter((block) => block.type === "text")
        .map((block) => block.text ?? "")
        .join("\n");

// Every block of every message, in wire order: a message's text as one Responses message, a tool call as a
// `function_call`, and a tool's result as the `function_call_output` toolOutputs reads.
const inputOf = (messages: readonly AnthropicMessage[]): JsonValue[] =>
    messages.flatMap((message) => {
        const blocks = blocksOf(message.content);
        const texts = blocks.filter((block) => block.type === "text").map((block) => ({ type: "input_text", text: block.text ?? "" }));
        const items: JsonValue[] = texts.length === 0 ? [] : [{ type: "message", role: String(message.role), content: texts }];
        for (const block of blocks) {
            if (block.type === "tool_use") {
                items.push({ type: "function_call", call_id: String(block.id), name: String(block.name), arguments: JSON.stringify(block.input ?? {}) });
            } else if (block.type === "tool_result") {
                items.push({ type: "function_call_output", call_id: String(block.tool_use_id), output: textOf(block.content) });
            }
        }
        return items;
    });

// The body as a Responses request: `system` becomes `instructions` (its blocks joined), `messages` becomes `input`, and
// every other field (tools, thinking, output_config, metadata) is kept as it was sent, so a test reads the whole wire.
export const anthropicRequest = (body: { readonly [key: string]: JsonValue }): ResponsesRequest => {
    const { system, messages, ...rest } = body;
    // SAFETY: the Messages API's own two fields, read only for the block types named above; any other block is skipped.
    const said = { system: system as string | readonly AnthropicBlock[] | undefined, messages: messages as readonly AnthropicMessage[] | undefined };
    return { ...rest, instructions: textOf(said.system), input: inputOf(said.messages ?? []) };
};

// What one scripted reply carries in Anthropic terms: prose, or one tool call the CLI runs before asking again.
export type AnthropicReply = { readonly text: string } | { readonly tool: { readonly name: string; readonly input: JsonValue } };

// `pieces`: a prose reply as this many deltas rather than one, for a model that is still talking.
export const anthropicFrames = (reply: AnthropicReply, index: number, usage: FakeUsage, pieces: (text: string) => readonly string[] = (text) => [text]): readonly SseFrame[] => {
    const tokens = { input_tokens: usage.inputTokens ?? 1, output_tokens: usage.outputTokens ?? 1 };
    const block: readonly SseFrame[] =
        "text" in reply
            ? [
                  ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
                  ...pieces(reply.text).map((text): SseFrame => ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }]),
              ]
            : [
                  [
                      "content_block_start",
                      { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: `toolu_${index + 1}`, name: reply.tool.name, input: {} } },
                  ],
                  [
                      "content_block_delta",
                      { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(reply.tool.input) } },
                  ],
              ];
    return [
        [
            "message_start",
            {
                type: "message_start",
                message: { id: `msg_${index + 1}`, type: "message", role: "assistant", model: "fake-claude", content: [], stop_reason: null, stop_sequence: null, usage: tokens },
            },
        ],
        ...block,
        ["content_block_stop", { type: "content_block_stop", index: 0 }],
        [
            "message_delta",
            {
                type: "message_delta",
                delta: { stop_reason: "text" in reply ? "end_turn" : "tool_use", stop_sequence: null },
                usage: { output_tokens: tokens.output_tokens },
            },
        ],
        ["message_stop", { type: "message_stop" }],
    ];
};
