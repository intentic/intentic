import { oneLine } from "@intentic/base/one-line";
import { positionRowId } from "../ids/row-ids.js";
import type { TranscriptRow } from "../events/transcript.js";
import type { ShareTurn } from "../schemas/share.js";

// A CONVERSATION'S TURNS, as the Share dialog offers them to pick from: each opens at a prompt (or at the first row, when
// the record opens on the agent) and runs to the next prompt. Named by the id of the row it opens with, its position on a
// row recorded before rows had ids, so the list and the cut name each turn alike. Pure, and here rather than in the
// daemon so the demo's sandbox lists and cuts turns the same way; generic over the row, so rows typed elsewhere come back
// as they went in.
type TurnRow = Pick<TranscriptRow, "role" | "text" | "rowId" | "sentAt">;

export interface TranscriptTurn<Row extends TurnRow = TranscriptRow> {
    readonly id: string;
    readonly rows: readonly Row[];
}

export const transcriptTurns = <Row extends TurnRow>(rows: readonly Row[]): TranscriptTurn<Row>[] => {
    const turns: { id: string; rows: Row[] }[] = [];
    rows.forEach((row, position) => {
        const current = turns.at(-1);
        if (current === undefined || row.role === "user") {
            turns.push({ id: row.rowId ?? positionRowId(position), rows: [row] });
        } else {
            current.rows.push(row);
        }
    });
    return turns;
};

// The rows of the turns asked for, in the record's order; all of them when none are named. A turn the record no longer
// holds (a rewind since the dialog listed it) is skipped rather than failing the share.
export const pickTurns = <Row extends TurnRow>(rows: readonly Row[], turns: readonly string[] | undefined): Row[] => {
    if (turns === undefined) {
        return [...rows];
    }
    const wanted = new Set(turns);
    return transcriptTurns(rows).flatMap((turn) => (wanted.has(turn.id) ? turn.rows : []));
};

// One line of a turn's opening words: enough to recognise it in a list, never the whole prompt.
const OUTLINE_CHARS = 160;

export const turnOutline = (rows: readonly TurnRow[]): ShareTurn[] =>
    transcriptTurns(rows).map((turn) => {
        const [first] = turn.rows;
        return {
            id: turn.id,
            text: oneLine(first?.text ?? "", OUTLINE_CHARS),
            ...(first?.sentAt === undefined ? {} : { at: first.sentAt }),
            rows: turn.rows.length,
        };
    });
