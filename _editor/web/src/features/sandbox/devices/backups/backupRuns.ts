import type { SandboxBackupLine } from "@intentic/sandbox-contract/schemas/device-backups";
import type { NoticeModel } from "@intentic/ui";
import { rpcKey } from "../../../../lib/queryKeys";
import { queryClient } from "../../../../lib/queryPersistence";
import { acquireStreamSlot } from "../../../../lib/streamBudget";
import { type BackupRun, foldRunLine } from "../../../../models/sandbox/devices/backups/deviceBackups";
import type { OperationReport, OperationView } from "../../../../workbench/operations/operations";

// What every backup and restore pressed from a computer's page goes by (useDeviceBackups.ts, useGenerations.ts): the
// sandboxes it is of, its stream read to the end, and the computers read again after it.

/** A sandbox to back up or restore, by its slug and the name the reader knows it by. */
export interface RunEntry {
    readonly slug: string;
    readonly name: string;
    /** Which of a drive's backups of it, by its snapshot; the newest where none was picked. */
    readonly snapshot?: string | undefined;
}

export type BackupRunView = OperationView<BackupRun, NoticeModel, BackupRun>;

export const refreshDevices = (): Promise<void> => queryClient.invalidateQueries({ queryKey: rpcKey(`system.devices`) });

/** The route's own refusal, said on an `error` line, as opposed to a stream that was lost. */
export class RunRefused extends Error {}

/** One stream to its end, each line folded into the run and reported; an `error` line is the route's refusal. */
export const follow = async (lines: AsyncIterable<SandboxBackupLine>, report: OperationReport<BackupRun>, run: { current: BackupRun }): Promise<void> => {
    for await (const line of lines) {
        run.current = foldRunLine(run.current, line);
        report.progress(run.current);
        if (line.kind === `error`) {
            throw new RunRefused(line.message);
        }
    }
};

/** Several sandboxes backed up as one stream, which the computer runs one after another. */
export const backUpAll = async (open: () => Promise<AsyncIterable<SandboxBackupLine>>, report: OperationReport<BackupRun>, started: BackupRun): Promise<BackupRun> => {
    const run = { current: started };
    const slot = await acquireStreamSlot(`attach`);
    try {
        await follow(await open(), report, run);
    } finally {
        slot?.();
        // Each sandbox's newest backup is on its row: read again, whatever became of the run.
        void refreshDevices();
    }
    return run.current;
};
