import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { TurnCapture } from "../decorators/vendor-events.js";

// One text or reasoning block of a message, as OpenCode's events name it.
interface BlockOf {
    readonly assistantMessageID: string;
    readonly ordinal: number;
}

/** A turn's text and reasoning as frames: streamed, its text accumulated into the capture instead while `holdText` is set. */
export const openCodeProse = (capture: TurnCapture, holdText: boolean) => {
    // What each block already streamed, so a block that ended with more than its deltas carried sends the rest.
    const streamed = new Map<string, number>();
    const nameOf = (kind: "delta" | "thinking", block: BlockOf): string => `${kind}:${block.assistantMessageID}:${String(block.ordinal)}`;
    const said = function* (kind: "delta" | "thinking", block: BlockOf, chunk: string): Generator<AgentEvent> {
        const name = nameOf(kind, block);
        streamed.set(name, (streamed.get(name) ?? 0) + chunk.length);
        if (kind === "delta" && holdText) {
            capture.planText = (capture.planText ?? "") + chunk;
        } else {
            yield { kind, text: chunk };
        }
    };
    const ended = function* (kind: "delta" | "thinking", block: BlockOf, whole: string): Generator<AgentEvent> {
        const before = streamed.get(nameOf(kind, block)) ?? 0;
        if (whole.length > before) {
            yield* said(kind, block, whole.slice(before));
        }
        // Said here, not left to whatever follows (acp-events' prose.ts): what follows can be the answer to a message said
        // meanwhile, more prose with nothing between them.
        if (kind === "delta" && !holdText) {
            yield { kind: "text_end" };
        }
    };
    return { said, ended };
};
