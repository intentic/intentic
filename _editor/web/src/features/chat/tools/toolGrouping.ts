import type { TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import { delegates } from "./toolPresentation";

// Groups consecutive tool calls that do the same thing (30 edits to one file, a batch of reads) into one
// collapsed row with a count and aggregated stats, expandable to the individual cards. Rendering only: the
// transcript model stays flat. Collapses a run of 3+ with the same name and target; two is too few to justify
// the fold.

// The threshold below which consecutive same-type calls stay individual cards.
const GROUP_THRESHOLD = 3;

export interface ToolGroup {
    readonly kind: "group";
    readonly name: string;
    readonly category: TranscriptTool["category"];
    readonly target: string | undefined;
    readonly tools: readonly TranscriptTool[];
}

export type ToolEntry = TranscriptTool | ToolGroup;

// Calls that each started a subagent group as one kind of call, whichever door each came through (`Agent`, the spawn
// tool), since the card draws each as the subagent it started.
const groupKey = (tool: TranscriptTool): string => `${delegates(tool) ? `\0subagent` : tool.name}\0${tool.target ?? ""}`;

export const groupConsecutiveTools = (tools: readonly TranscriptTool[]): readonly ToolEntry[] => {
    if (tools.length < GROUP_THRESHOLD) {
        return tools;
    }
    const result: ToolEntry[] = [];
    let run: TranscriptTool[] = [];
    let runKey = ``;

    const flushRun = (): void => {
        if (run.length < GROUP_THRESHOLD) {
            result.push(...run);
        } else {
            result.push({
                kind: `group`,
                name: run[0]!.name,
                category: run[0]!.category,
                target: run[0]!.target,
                tools: run,
            });
        }
        run = [];
    };

    for (const tool of tools) {
        const key = groupKey(tool);
        if (key !== runKey) {
            flushRun();
            runKey = key;
        }
        run.push(tool);
    }
    flushRun();
    return result;
};
