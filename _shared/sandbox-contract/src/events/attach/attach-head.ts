import { z } from "zod";
import { TranscriptRowSchema } from "../transcript.js";

// How a window joins a run (agent-events.ts AttachFrameSchema): which run, how long it has gone, and its rows so far.
export const AttachHeadSchema = z.object({
    kind: z.literal("attached").describe("The first frame, identifying the run you have joined and handing you its transcript so far."),
    run: z.string().describe("The run's id."),
    startedAt: z.number().describe("When it started, in milliseconds, so a window joining late can show how long it has been going."),
    seq: z.number().describe("How many frames the run has produced so far. A fact at or below this number is being replayed; a patch is never."),
    rows: z
        .array(TranscriptRowSchema)
        .describe("The turn's rows as they stand: what was asked, and everything the agent has said and done since. Draw these, then apply the patches that follow."),
    unsent: z
        .literal(true)
        .optional()
        .describe(
            "Nothing of the turn has left for its model provider yet: the sandbox is still preparing it. A `sent` fact says when it does. Stopping before then calls the turn back whole, and `rerouteTurn` can still move it to another model or account. Absent once it has left, and from sandboxes older than the field.",
        ),
});
