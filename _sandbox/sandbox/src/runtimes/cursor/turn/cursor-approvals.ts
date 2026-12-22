import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { type Approval, type CallAsk, EACH_CALL, personOfTurn } from "../../../agent/person/person.js";
import type { AgentRequest } from "../../../agent/providers/agent-request.js";
import { z } from "zod";
import { opt } from "../../../opt.js";

// Which calls of a Cursor turn sent in `default` mode, the one posture that asks a person (agent/person/person.ts), are
// put to them: every one that changes something. Raised from the three places a call can be stopped on this runtime: the
// preToolUse hook for Cursor's own tools, beforeMCPExecution for an MCP server's, and the daemon's custom-tool handlers,
// which Cursor runs past every hook and never asks about itself (options.d.ts: custom tools "never require interactive
// approval").

export interface CursorOwner {
    // Resolves once a person answered, or at once where the turn asks nobody (the planning phase, a tool the person said not
    // to ask about again).
    readonly approve: (ask: CallAsk) => Promise<Approval>;
}

/**
 * The turn's owner, or undefined for a turn in any mode but `default`, which runs every call without asking. `asking`
 * says whether the phase now running asks: a plan's first phase is read-only by Cursor's own plan mode and asks nobody.
 */
export const cursorOwner = (
    request: Pick<AgentRequest, "policy" | "hooks" | "spec" | "signal">,
    push: (event: AgentEvent) => void,
    signal: AbortSignal,
    asking: () => boolean,
): CursorOwner | undefined => {
    if (request.policy.permissionMode !== "default") {
        return undefined;
    }
    const person = personOfTurn(request, { signal });
    return { approve: async (ask) => (asking() ? person.approve({ reason: EACH_CALL, ...ask }, { push }) : { allow: true, always: false }) };
};

// The fields of a built-in call's input a card shows; anything else is read as naming nothing.
export const AskFieldsSchema = z.object({
    command: z.string().min(1).optional().catch(undefined),
    file_path: z.string().min(1).optional().catch(undefined),
    url: z.string().min(1).optional().catch(undefined),
});

const shellAsk = (command: string | undefined): CallAsk => ({
    toolName: "Shell",
    displayName: "Run command",
    title: "Run this command?",
    ...opt("program", command === undefined ? undefined : { text: command, language: "bash" as const }),
});

// The card for a built-in call by the name Cursor's hooks give its executor; undefined for a call that only reads,
// which the Claude Code loop's manual posture does not ask about either.
export const builtInAsk = (tool: string, fields: z.infer<typeof AskFieldsSchema>): CallAsk | undefined => {
    switch (tool) {
        case "Shell":
            return shellAsk(fields.command);
        case "Write":
            return { toolName: "Write", displayName: "Edit file", title: "Edit this file?", ...opt("path", fields.file_path) };
        case "Delete":
            return { toolName: "Delete", displayName: "Delete file", title: "Delete this file?", ...opt("path", fields.file_path) };
        case "Fetch":
            return { toolName: "Fetch", displayName: "Fetch page", title: `Fetch ${fields.url ?? "this page"}?` };
        case "ComputerUse":
            return { toolName: tool, displayName: "Use the computer", title: "Let the agent use the screen?" };
        case "RecordScreen":
            return { toolName: tool, displayName: "Record the screen", title: "Let the agent record the screen?" };
        default:
            return undefined;
    }
};

// The card for an MCP server's tool.
export const mcpAsk = (server: string, tool: string): CallAsk => ({
    toolName: `mcp__${server}__${tool}`,
    displayName: `${server} · ${tool}`,
    title: `Call ${tool} on ${server}?`,
});
