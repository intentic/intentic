import { within } from "@intentic/base/async";
import type { NamedArtifact, TranscriptPatch, TranscriptRow } from "@intentic/sandbox-contract/events/transcript";

// A finished run onto its conversation's record: what its words name looked up first, then its rows written, once.

/** The finished run, as its record needs it. */
export interface SettledRun {
    // Turned away before it ran: not written at all, since the conversation's queue holds its message for another press.
    readonly ranNothing: boolean;
    readonly rows: readonly TranscriptRow[];
    readonly steerRows: readonly number[];
    // Keeps what each row names, by position, and tells whoever still follows it (notedNames).
    readonly nameArtifacts: (named: readonly (readonly NamedArtifact[])[]) => void;
}

export interface RecordPorts {
    // Where the durable transcript is written down (sessions/transcript-record.ts); `false` is a write that did not land.
    readonly transcript?: ((rows: readonly TranscriptRow[], steerRows: readonly number[]) => Promise<unknown>) | undefined;
    // Which artifacts each row names, by position (sessions/record/named-artifacts.ts). Asked as the turn ends, before it is
    // recorded: only then is every file it names written, and only the turn says which one a bare name means.
    readonly named?: ((rows: readonly TranscriptRow[]) => Promise<readonly (readonly NamedArtifact[])[]>) | undefined;
}

/** Notes on each row the artifacts its words name, by position, and says which rows that changed. */
export const notedNames = (rows: readonly TranscriptRow[], named: readonly (readonly NamedArtifact[])[]): TranscriptPatch[] =>
    rows.flatMap((row, index): TranscriptPatch[] => {
        const artifacts = named[index] ?? [];
        if (artifacts.length === 0) {
            return [];
        }
        row.artifacts = [...artifacts];
        return [{ op: "replace", index, row: structuredClone(row) }];
    });

// How long the record waits for its names to be looked up: a few reads of a folder, on a disk that answers.
const NAMING_MS = 3_000;

// Never costs the turn its record: a look that fails or takes too long leaves the names as written, and a reader's click
// looks for the file instead.
const noteNames = async (run: SettledRun, named: NonNullable<RecordPorts["named"]>): Promise<void> => {
    try {
        run.nameArtifacts(await within(() => named(run.rows), NAMING_MS, []));
    } catch {
        // allow(silent-catch): whoever looks logs its own failure (sessions/record/named-artifacts.ts); the record goes on.
    }
};

/**
 * True once the run's rows are on the record, or there was nothing to write; false for a write that did not land, which
 * keeps the run's log and its journal entry for whoever records it next.
 */
export const settleRecord = async (run: SettledRun, { transcript, named }: RecordPorts): Promise<boolean> => {
    if (run.ranNothing) {
        return true;
    }
    if (named !== undefined) {
        await noteNames(run, named);
    }
    if (transcript === undefined) {
        return true;
    }
    try {
        return (await transcript(run.rows, run.steerRows)) !== false;
    } catch {
        // allow(silent-catch): a write that threw is one that did not land, which the answer carries on.
        return false;
    }
};
