import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import type { Services } from "../../../composition.js";
import { withTextBoundaries } from "./text-boundaries.js";
import type { RoutedTurn } from "../../../seams/turn-starter.js";
import { withRuntimeSubagents } from "../../subagents/runtime-subagents.js";
import type { TurnSpec } from "../../providers/agent-request.js";
import { withPromptWait } from "./prompt-wait.js";

// A runtime's frames as the turn reads them (stream-agent.ts). The Claude Code loop files its own subagents from the
// SDK's task stream (agent.ts); every other runtime reports its own as frames, filed on their way through here, so a
// subagent Codex, Cursor or OpenCode starts is on the roster the same way. A turn with no conversation has nowhere to
// file one. Every runtime's prose blocks are closed here too, whether or not its loop said where each one ends. On a
// local server's timeouts (TurnSpec.timeouts) the chat says the model is reading its prompt while it does (prompt-wait.ts),
// laid on outside the runtime's own watchdogs.
export const runtimeFrames = (
    services: Pick<Services, "conversations">,
    input: RoutedTurn,
    frames: AsyncIterable<AgentEvent>,
    timeouts?: TurnSpec["timeouts"],
): AsyncIterable<AgentEvent> => {
    const filed =
        input.conversationId === undefined || capabilitiesOf(input.agent, input.harness).runtime === "claude-code"
            ? frames
            : withRuntimeSubagents(frames, { conversationId: input.conversationId, conversations: services.conversations, subagentsDir: undefined });
    return withTextBoundaries(timeouts === "local" ? withPromptWait(filed) : filed);
};
