import { holdsRequest, type TranscriptRow } from "../../events/transcript.js";

// Whether a just-retired prose bubble says exactly what the plan about to be drawn says, so the request can take its
// place instead of the same markdown appearing twice in a row.
export const restates = (row: TranscriptRow | undefined, text: string): boolean =>
    row?.role === "assistant" && !holdsRequest(row) && row.text.trim() !== "" && row.text.trim() === text.trim();

// Whether a bubble has any content: text, thinking, tools, todos, usage or a card; empty otherwise.
export const empty = (row: TranscriptRow): boolean =>
    row.text.length === 0 &&
    (row.thinking?.length ?? 0) === 0 &&
    (row.tools?.length ?? 0) === 0 &&
    (row.todos?.length ?? 0) === 0 &&
    row.usage === undefined &&
    !holdsRequest(row);
