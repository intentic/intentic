import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { opt } from "./opt.js";

/* EVERY PROSE BLOCK CLOSED, WHICHEVER LOOP WROTE IT.

   `text_end` closes the block of `delta` frames a turn was writing (agent-events.ts): the chat retires its bubble there,
   a parent reads a child's report from the last block, and a turn that narrates between tool calls is several blocks,
   not one. Claude Code, Codex, Pi and Muse say where each block ends; ACP agents, Cursor and OpenCode stream deltas and
   move on. A block still open is closed by what the model does instead: a call, a thought, a plan, a question, a
   checklist or a subagent, each within its own subagent's thread. A loop that closed its own block is never closed
   twice, and the end of the turn needs no boundary of its own: every reader takes the block a turn ended in as its last. */

// What a model does instead of writing more of the same block.
const ENDS_PROSE: ReadonlySet<AgentEvent["kind"]> = new Set(["tool_call", "thinking", "plan", "question", "todos", "subagent"]);

const threadOf = (frame: AgentEvent): string => ("parentToolUseId" in frame ? (frame.parentToolUseId ?? "") : "");

/** One turn's reading: each frame in order answers the `text_end` owed before it, when it ends a block left open. */
export const proseBlocks = (): ((frame: AgentEvent) => AgentEvent | undefined) => {
    const open = new Set<string>();
    return (frame) => {
        const thread = threadOf(frame);
        if (frame.kind === "delta") {
            open.add(thread);
        } else if (frame.kind === "text_end") {
            open.delete(thread);
        } else if (ENDS_PROSE.has(frame.kind) && open.delete(thread)) {
            return { kind: "text_end", ...opt("parentToolUseId", thread === "" ? undefined : thread) };
        }
        return undefined;
    };
};

/**
 * One turn's messages told apart by the id their chunks carry, where an agent gives one: answers the `text_end` owed
 * before a chunk of another message. The next message can answer words the person said meanwhile with more prose and
 * nothing between the two, which would otherwise read on as the sentence before them.
 */
export const messageBlocks = (): ((update: SessionUpdate) => AgentEvent | undefined) => {
    let saying: string | undefined;
    return (update) => {
        if (update.sessionUpdate !== "agent_message_chunk" || update.messageId == null || update.messageId === saying) {
            return undefined;
        }
        const another = saying !== undefined;
        saying = update.messageId;
        return another ? { kind: "text_end" } : undefined;
    };
};
