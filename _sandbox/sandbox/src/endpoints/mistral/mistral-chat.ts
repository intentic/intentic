import { createHash } from "node:crypto";
import { z } from "zod";

/* THE TRANSLATOR'S CHAT REQUEST, AS MISTRAL TAKES IT. CLIProxyAPI writes an OpenAI one, and Mistral validates every message
   strictly: a field it does not know refuses the whole request (422 `extra_forbidden`). Three things differ:
   - An earlier turn's thinking arrives as `reasoning_content`, which is refused. Mistral wants it back as one `thinking`
     part ahead of the message's text, and says leaving it out "significantly degrades output quality"
     (docs.mistral.ai/inference/conversations/reasoning). More than one is refused too.
   - `reasoning_effort` is refused by a model that takes none, and the translator sends one whatever the model.
   - A tool call's id is nine letters and digits; a conversation begun on another provider carries that one's. */

const ToolCallSchema = z.looseObject({ id: z.string().optional() });
const MessageSchema = z.looseObject({
    role: z.string(),
    // Absent from an answer that was a tool call alone, on a loop that speaks Responses to the translator (Muse Code).
    content: z.unknown().optional(),
    reasoning_content: z.unknown().optional(),
    tool_calls: z.array(ToolCallSchema).nullish(),
    tool_call_id: z.string().nullish(),
});
type Message = z.infer<typeof MessageSchema>;
export const MistralChatSchema = z.looseObject({ model: z.string(), messages: z.array(MessageSchema), reasoning_effort: z.unknown().optional() });
export type MistralChat = z.infer<typeof MistralChatSchema>;

const CALL_ID = /^[A-Za-z0-9]{9}$/;
// The same id gives the same nine characters every time, so a call and its result still name each other, and an unchanged
// history stays the same prefix to Mistral's cache.
const callId = (id: string): string => (CALL_ID.test(id) ? id : createHash("sha256").update(id).digest("hex").slice(0, 9));

const contentParts = (content: unknown): readonly unknown[] => {
    if (Array.isArray(content)) {
        return content;
    }
    return typeof content === "string" && content !== "" ? [{ type: "text", text: content }] : [];
};

// Undefined for a message that holds nothing once it is one Mistral takes, as an answer stopped before its first word does:
// an empty one is refused.
const assistant = ({ reasoning_content: thought, tool_calls: calls, ...message }: Message, thinks: boolean): Message | undefined => {
    const thinking = thinks && typeof thought === "string" && thought.trim() !== "" ? [{ type: "thinking", thinking: [{ type: "text", text: thought }] }] : [];
    const said = contentParts(message.content);
    if (thinking.length + said.length + (calls?.length ?? 0) === 0) {
        return undefined;
    }
    return {
        ...message,
        ...(thinking.length === 0 ? {} : { content: [...thinking, ...said] }),
        ...(calls === undefined || calls === null ? {} : { tool_calls: calls.map((call) => (call.id === undefined ? call : { ...call, id: callId(call.id) })) }),
    };
};

const messageOf = (message: Message, thinks: boolean): Message | undefined => {
    if (message.role === "assistant") {
        return assistant(message, thinks);
    }
    return typeof message.tool_call_id === "string" ? { ...message, tool_call_id: callId(message.tool_call_id) } : message;
};

/** The request as Mistral takes it, for a model that takes `levels` as its `reasoning_effort` (mistral-models.ts mistralLevels). */
export const toMistralChat = ({ reasoning_effort: effort, ...chat }: MistralChat, model: { readonly levels: readonly string[]; readonly reasons: boolean }): MistralChat => ({
    ...chat,
    ...(typeof effort === "string" && model.levels.includes(effort) ? { reasoning_effort: effort } : {}),
    messages: chat.messages.flatMap((message) => messageOf(message, model.reasons) ?? []),
});
