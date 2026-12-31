import { opensTopic, topicStart } from "@intentic/sandbox-contract/events/topic";
import type { TranscriptRow, TurnNote } from "@intentic/sandbox-contract/events/transcript";

// WHAT A SESSION IS TOLD OF A CONVERSATION WHOSE PERSON STARTED A NEW TOPIC. Such a long-lived conversation
// (conversations/long-lived/) keeps every message, but no session is told of the ones above the topic again: not the one
// the topic opens, nor a later one seeded from the record because the budget ran out or the account changed. The mark is a
// row of the record (events/topic.ts), so a rewind past it takes the mark along.

/** The record from the last new topic on, its own first message included; all of it where none was started. */
export const sinceTopic = (rows: readonly TranscriptRow[]): readonly TranscriptRow[] => {
    const mark = rows.findLastIndex(opensTopic);
    return mark === -1 ? rows : rows.slice(topicStart(rows, mark));
};

/** The standing preferences the topic `rows` are of was opened with, which every later session of it is told again. */
export const preferencesIn = (rows: readonly TranscriptRow[]): TurnNote | undefined =>
    rows.findLast(opensTopic)?.notes?.find((note) => note.carries === "preferences");
