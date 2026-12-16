import { automateFlow } from "@intentic/site-content/automate";
import type { FlowNode } from "../kit/kit";

// Keep the feature card and kit on the same labels, caption and glyphs.
const glyphs = ["branch", "command", "agents"] as const;
export const automateCard = {
    caption: automateFlow.caption,
    nodes: automateFlow.nodes.map((node, index): FlowNode => ({ ...node, glyph: glyphs[index] ?? "automations" })),
};
