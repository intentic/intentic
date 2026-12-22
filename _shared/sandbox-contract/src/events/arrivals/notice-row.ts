import type { TranscriptRow } from "../transcript.js";

/** A row the record holds as a prompt, read as the notice it is: it keeps its place, its run, its moment and what it can
 *  be rewound to, and lets go of who typed it and what it was composed for. */
export const readAsNotice = (row: TranscriptRow, notice: TranscriptRow): TranscriptRow => {
    const { sentAt, speaker: _speaker, errand: _errand, ...kept } = row;
    const read: TranscriptRow = { ...kept, ...notice };
    if (sentAt !== undefined) {
        read.openedAt = sentAt;
    }
    return read;
};
