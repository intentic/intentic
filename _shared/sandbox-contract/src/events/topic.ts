import type { TranscriptRow } from "./transcript.js";

// WHERE THE TOPIC A CONVERSATION IS ON BEGINS IN ITS RECORD. The mark is the row that says its person started a new one
// (`freshStart`, why `topic`), which stands BELOW what opened it: the daemon writes it as the fresh session opens, after
// the message, or the subagent's report, that set the turn off. So where the topic begins is read here, once, for the
// daemon that seeds a session from there (sessions/topic.ts) and the editor that fades what stands above it.

export type TopicRow = Pick<TranscriptRow, "role" | "run" | "noticeCode">;

/** Whether a row marks a new topic. */
export const opensTopic = (row: TopicRow): boolean => row.noticeCode?.code === "freshStart" && row.noticeCode.params?.["why"] === "topic";

/** The row the topic marked at `mark` begins at: the first of its run, or, where rows name no run, the words said just above it. */
export const topicStart = (rows: readonly TopicRow[], mark: number): number => {
    const run = rows[mark]?.run;
    let from = mark;
    while (from > 0 && (run === undefined ? rows[from - 1]!.role === "user" : rows[from - 1]!.run === run)) {
        from -= 1;
    }
    return from;
};
