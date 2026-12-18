import type { BetweenThingId } from "@intentic/site-content/between-sandboxes";
import type { DiagramGlyphName } from "../../../lib/diagram-glyphs";

/** What an agent carries between your sandboxes, each by the editor's glyph for it. */
export const THING_GLYPHS = {
    report: "issue",
    drop: "paperclip",
    read: "eye",
    task: "agents",
    runout: "credits",
} as const satisfies Record<BetweenThingId, DiagramGlyphName>;
