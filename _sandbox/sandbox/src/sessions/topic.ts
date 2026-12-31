import { sandboxNoticeOf } from "@intentic/sandbox-contract/events/sandbox-notice";
import type { TranscriptRow, TurnNote } from "@intentic/sandbox-contract/events/transcript";

// WHERE THE TOPIC A CONVERSATION IS ON BEGINS IN ITS RECORD. A person who starts a new topic in a long-lived conversation
// (conversations/long-lived/) keeps every message, but no session is told of the ones above it again: not the one the
// topic opens, nor a later one seeded from the record because the budget ran out or the account changed. The mark is the
// row that says the session started over (`freshStart`, why `topic`), so a rewind past it takes the mark along.

const opensTopic = (row: TranscriptRow): boolean => {
    const notice = sandboxNoticeOf(row);
    return notice?.code === "freshStart" && notice.params.why === "topic";
};

/** The record from the last new topic on, its own first message included; all of it where none was started. */
export const sinceTopic = (rows: readonly TranscriptRow[]): readonly TranscriptRow[] => {
    const mark = rows.findLastIndex(opensTopic);
    if (mark === -1) {
        return rows;
    }
    // The message that opened it stands above the row, in the same run.
    const { run } = rows[mark]!;
    let from = mark;
    while (from > 0 && (run === undefined ? rows[from - 1]!.role === "user" : rows[from - 1]!.run === run)) {
        from -= 1;
    }
    return rows.slice(from);
};

/** The standing preferences the topic `rows` are of was opened with, which every later session of it is told again. */
export const preferencesIn = (rows: readonly TranscriptRow[]): TurnNote | undefined =>
    rows.findLast(opensTopic)?.notes?.find((note) => note.carries === "preferences");
