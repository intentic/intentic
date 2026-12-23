import { within } from "@intentic/base/async";
import type { NamedArtifact } from "@intentic/sandbox-contract/text/files/row-artifacts";
import type { TranscriptPatch, TranscriptRow } from "@intentic/sandbox-contract/events/transcript";

// A finished run onto its conversation's record: what it named and left in the artifacts folder looked up first, then its
// rows written, once.

/** The finished run, as its record needs it. */
export interface SettledRun {
    // Turned away before it ran: not written at all, since the conversation's queue holds its message for another press.
    readonly ranNothing: boolean;
    readonly rows: readonly TranscriptRow[];
    readonly steerRows: readonly number[];
    // Keeps what was found on its rows, and tells whoever still follows it (notedArtifacts).
    readonly noteArtifacts: (found: TurnArtifacts) => void;
}

/** A finished run's side of the artifacts folder. */
export interface TurnArtifacts {
    // What each row's words name, by position.
    readonly named: readonly (readonly NamedArtifact[])[];
    // The files it left there for a person to open, the last written last.
    readonly made: readonly string[];
}

export interface RecordPorts {
    // Where the durable transcript is written down (sessions/transcript-record.ts); `false` is a write that did not land.
    readonly transcript?: ((rows: readonly TranscriptRow[], steerRows: readonly number[]) => Promise<unknown>) | undefined;
    // The turn's artifacts (sessions/record/named-artifacts.ts). Asked as the turn ends, before it is recorded: only then
    // is every file written, and only the turn says which one a bare name means, or whose an unnamed one is.
    readonly artifacts?: { readonly [Part in keyof TurnArtifacts]: (rows: readonly TranscriptRow[]) => Promise<TurnArtifacts[Part]> } | undefined;
}

/**
 * Notes on each row the artifacts its words name, and on the turn's last answer the ones it left, and says which rows that
 * changed.
 */
export const notedArtifacts = (rows: readonly TranscriptRow[], { named, made }: TurnArtifacts): TranscriptPatch[] => {
    const closing = made.length === 0 ? -1 : rows.findLastIndex((row) => row.role === "assistant");
    return rows.flatMap((row, index): TranscriptPatch[] => {
        const artifacts = named[index] ?? [];
        if (artifacts.length === 0 && index !== closing) {
            return [];
        }
        if (artifacts.length > 0) {
            row.artifacts = [...artifacts];
        }
        if (index === closing) {
            row.made = [...made];
        }
        return [{ op: "replace", index, row: structuredClone(row) }];
    });
};

// How long the record waits for each to be looked up: a few reads of a folder, on a disk that answers.
const LOOK_MS = 3_000;

// Never costs the turn its record: a look that fails or takes too long leaves the names as written, and a reader's click
// looks for the file instead. Each is bounded on its own, so one that is slow does not lose the other.
const noteArtifacts = async (run: SettledRun, artifacts: NonNullable<RecordPorts["artifacts"]>): Promise<void> => {
    try {
        const [named, made] = await Promise.all([
            within(() => artifacts.named(run.rows), LOOK_MS, []),
            within(() => artifacts.made(run.rows), LOOK_MS, []),
        ]);
        run.noteArtifacts({ named, made });
    } catch {
        // allow(silent-catch): whoever looks logs its own failure (sessions/record/named-artifacts.ts); the record goes on.
    }
};

/**
 * True once the run's rows are on the record, or there was nothing to write; false for a write that did not land, which
 * keeps the run's log and its journal entry for whoever records it next.
 */
export const settleRecord = async (run: SettledRun, { transcript, artifacts }: RecordPorts): Promise<boolean> => {
    if (run.ranNothing) {
        return true;
    }
    if (artifacts !== undefined) {
        await noteArtifacts(run, artifacts);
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
