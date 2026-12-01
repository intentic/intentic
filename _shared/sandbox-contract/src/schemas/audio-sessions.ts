import { z } from "zod";
import { AudioSourceRefSchema, ListeningIdSchema, ListeningSessionSchema, TranscriptSegmentSchema } from "./audio.js";

/* WHAT IS ASKED OF LISTENING SESSIONS (2026-12-01; schemas/audio.ts says what a session and its transcript are). The
   editor lists and stops them, and the owner or a maintainer starts one and reads its transcript as it grows
   (contracts/audio.contract.ts); an agent does the same through its `audio` tools, which take these same inputs. */

const sessionId = () => ListeningIdSchema.describe("The session's id, as the session listing names it.");

export const ListeningIdInputSchema = z.object({ id: sessionId() });
export type ListeningIdInput = z.infer<typeof ListeningIdInputSchema>;

// Newest first: the sessions running now and the ones kept on record.
export const ListeningSessionsSchema = z.object({ sessions: z.array(ListeningSessionSchema) });
export type ListeningSessions = z.infer<typeof ListeningSessionsSchema>;

// The longest one read may wait for the next segment: short of any runtime's own wait on one tool call.
export const TRANSCRIPT_WAIT_MAX_SECONDS = 60;

// A read's fields as they stand, for the `audio` tools' `transcript`, which takes them as its arguments.
export const TranscriptReadArgs = {
    id: sessionId(),
    after: z
        .int()
        .nonnegative()
        .optional()
        .describe("Only the final segments after this one (a segment's `id`, the last one you read). Left out, from the start."),
    wait: z
        .int()
        .min(0)
        .max(TRANSCRIPT_WAIT_MAX_SECONDS)
        .optional()
        .describe(`With nothing new yet, wait up to this many seconds for the next final segment (at most ${TRANSCRIPT_WAIT_MAX_SECONDS}). Left out, answers at once.`),
    partial: z
        .boolean()
        .optional()
        .describe("Also answer the running guess at speech still going on (never written to the file), and wake a wait on a new guess too."),
};
export const TranscriptReadInputSchema = z.object(TranscriptReadArgs);
export type TranscriptReadInput = z.infer<typeof TranscriptReadInputSchema>;

export const TranscriptReadSchema = z.object({
    session: ListeningSessionSchema,
    // The final segments asked for, oldest first.
    segments: z.array(TranscriptSegmentSchema),
    // The running guess at the speech going on now, when asked for and there is one.
    partial: TranscriptSegmentSchema.optional(),
    // More final segments follow those answered: read again with `after` set to the last one's id.
    more: z.boolean(),
});
export type TranscriptRead = z.infer<typeof TranscriptReadSchema>;

// The longest the editor's read of a transcript may wait for the next words: well inside any request's own timer, so a
// read held open while nothing is said ends as an empty answer rather than a timeout.
export const TRANSCRIPT_QUERY_WAIT_MAX_SECONDS = 20;

// The editor's read of a transcript (`audio.transcript`): the agent's fields, spelled as a query string carries them.
export const TranscriptQuerySchema = z.object({
    id: sessionId(),
    after: z.coerce.number<number | string>().int().nonnegative().optional().describe("Only the final segments after this one (a segment's `id`, the last one you read). Left out, from the start."),
    wait: z.coerce
        .number<number | string>()
        .int()
        .min(0)
        .max(TRANSCRIPT_QUERY_WAIT_MAX_SECONDS)
        .optional()
        .describe(`With nothing new yet, wait up to this many seconds for the next words (at most ${TRANSCRIPT_QUERY_WAIT_MAX_SECONDS}). Left out, answers at once.`),
    partial: z.stringbool().optional().describe("Also answer the running guess at speech still going on, and end a wait on a new guess too."),
});
export type TranscriptQuery = z.input<typeof TranscriptQuerySchema>;

// A source a device stream is open for now, by any reader here (a session, `host-audio record`, a Pulse recorder): what
// shows "listening" on that computer.
export const AudioLiveSchema = z.object({
    ref: AudioSourceRefSchema,
    readers: z.int().nonnegative(),
    since: z.iso.datetime().optional(),
});
export type AudioLive = z.infer<typeof AudioLiveSchema>;

// What `audio.watch` sends: everything, first as it subscribes and again whenever a session or a stream changes.
export const AudioWatchFrameSchema = z.object({
    sessions: z.array(ListeningSessionSchema),
    live: z.array(AudioLiveSchema),
});
export type AudioWatchFrame = z.infer<typeof AudioWatchFrameSchema>;
