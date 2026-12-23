import type { AgentEvent } from "../events/agent-events.js";
import type { TranscriptTool } from "../events/transcript.js";

// A tool call's card as the fold (transcript-fold.ts) builds and reads it.

// Where a tool card lives: its row, and the parent card it nests under when it's a helper's own call.
export interface CardPlace {
    readonly tool: TranscriptTool;
    readonly row: number;
    readonly parent?: string;
}

// A card's own fields: what a `tool` patch carries, so a delegation's growing subtree never rides one.
export const ownFields = ({ children: _children, thinking: _thinking, ...own }: TranscriptTool): TranscriptTool => own;

// Everything a card's result said, as one string: what a subagent waiting for its card is looked for in.
export const resultWords = (tool: TranscriptTool): string =>
    (tool.content ?? [])
        .filter((entry) => entry.type === "text")
        .map((entry) => entry.text)
        .join("\n");

// Whether a call's status is final: the moment it turns so is when its result arrived.
export const ended = (status: TranscriptTool["status"]): boolean => status === "completed" || status === "failed" || status === "interrupted";

// `at` is the fold's clock reading as the call is seen, absent for a fold without one; a call that arrives already
// finished started and ended in that same moment, as far as anyone here can tell.
export const cardOf = (event: Extract<AgentEvent, { kind: "tool_call" }>, at: number | undefined): TranscriptTool => ({
    id: event.id,
    name: event.name,
    category: event.category,
    status: event.status,
    ...(event.target !== undefined ? { target: event.target } : {}),
    ...(event.description !== undefined ? { description: event.description } : {}),
    ...(event.locations !== undefined ? { locations: event.locations } : {}),
    ...(event.content !== undefined ? { content: event.content } : {}),
    ...(event.input !== undefined ? { input: event.input } : {}),
    ...(event.server !== undefined ? { server: event.server } : {}),
    ...(at !== undefined ? { startedAt: at, ...(ended(event.status) ? { endedAt: at } : {}) } : {}),
});
