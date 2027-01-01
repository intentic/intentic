import { readRow } from "@intentic/sandbox-contract/events/arrivals/read-row";
import type { SharePayload, TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { type ChatMessage, fromSandbox, saysAnything } from "@intentic/web/models/conversations/transcript/transcript";

// A SHARED COPY AS ROWS THE CHAT'S OWN COMPONENTS DRAW. A copy taken now says what each of its rows is; one taken before
// that carries a prompt the sandbox wrote as if a person had typed it, and at "messages only" every notice besides. Those
// links stay open for months, so what they hold is read here.

// What the sandbox says of a process it lost to memory (the daemon's memory-kills.ts), told to the agent as a prompt and
// read by no reader of rows, since a record says who spoke.
const KILLED_FOR_MEMORY = /^(?:Background job "|A process this conversation started).+ was killed for memory by /u;

// A prompt of an older copy, which did not say who spoke: read as the sandbox's wherever its wording is one the sandbox
// composes (a job's news, another agent's words), and left a person's otherwise.
const read = (row: TranscriptRow): TranscriptRow => {
    if (row.role !== `user` || row.speaker !== undefined) {
        return readRow(row);
    }
    const composed = readRow({ ...row, speaker: { kind: `sandbox` } });
    return composed.role !== `user` || KILLED_FOR_MEMORY.test(row.text) ? composed : readRow(row);
};

// Something a reader would see. A bubble whose work was left out of the copy holds nothing, and would still take its place.
const holdsSomething = (row: TranscriptRow): boolean =>
    row.role === `notice` ||
    saysAnything(row) ||
    (row.attachments?.length ?? 0) > 0 ||
    row.page !== undefined ||
    row.review !== undefined ||
    // What its turn took, which the turn's receipt adds up (noticeLayout.ts).
    row.usage !== undefined;

/** The rows of a shared conversation, each under its place in the copy. */
export const recordOf = ({ messages, detail, read: done }: SharePayload): readonly ChatMessage[] =>
    messages
        .map((row, id): ChatMessage => ({ ...(done === true ? row : read(row)), id }))
        // "Messages only" is what people said and what the agent answered; another sandbox's words are its prompt.
        .filter((row) => holdsSomething(row) && (detail === `everything` || row.role !== `notice` || fromSandbox(row)));
