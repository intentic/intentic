import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import { readJsonIfExists, writeFileAtomic } from "@intentic/base/fs";
import { type CiDiskReport, CiDiskReportSchema } from "@intentic/sandbox-contract/schemas/ci-disk";
import type { FleetContext } from "../context.js";
import { diskBounds, driveName } from "../keeper/disk-hold.js";
import { CI_DISK_REPORT, DISK_HOLD_FLAG, WINDOWS_REPORT_DIR } from "../paths.js";
import type { DiskSpace } from "../sys.js";
import { onWindows } from "./trim.js";

/* WHAT EVERY PASS LEAVES BEHIND: how the drive stands, written after each one whether it went well or not
   (@intentic/sandbox-contract/schemas/ci-disk says who reads it and why). In the state folder, and in a WSL distro also in
   Windows' `C:\ProgramData\intentic-ci`, where the Windows side's agent reads it with nobody signed in and without
   starting the distro to ask. `shortSince` and `failingSince` carry over from the report before, so a standing condition
   keeps its beginning across passes and restarts of the service. */

const PROBLEM_MAX = 400;
const LEFT_ALONE_MAX = 10;

export interface DiskLines {
    // Under this much free a pass takes everything a job can fetch again.
    readonly line: number;
    // Under this much free the keeper stops the runners; 0 where that is off.
    readonly hold: number;
}

/** The upkeep's line and the keeper's hold on a drive of `totalBytes`. The line is never under what the hold lifts at,
 *  so a held fleet is always one whose upkeep is taking everything it may. */
export const diskLines = (totalBytes: number, config: FleetContext["config"]): DiskLines => {
    const { floor, release } = diskBounds(totalBytes, config.keeper.disk);
    const line = (totalBytes * config.prune.shortPercent) / 100;
    return config.keeper.disk.enabled ? { line: Math.round(Math.max(line, release)), hold: Math.round(floor) } : { line: Math.round(line), hold: 0 };
};

export interface PassOutcome {
    readonly drive: string;
    // The drive after the pass; undefined when it could not be read.
    readonly space: DiskSpace | undefined;
    // What kept the pass from doing all of its work.
    readonly problems: readonly string[];
    readonly leftAlone: readonly string[];
}

/** The report after a pass, over the one before it. Pure; undefined when the drive never read, which leaves the last
 *  report to go stale. */
const nextReport = (
    before: CiDiskReport | undefined,
    outcome: PassOutcome,
    at: { readonly now: number; readonly version: string; readonly held: boolean; readonly config: FleetContext["config"] },
): CiDiskReport | undefined => {
    const space = outcome.space;
    if (space === undefined || space.totalBytes <= 0) {
        return undefined;
    }
    const now = new Date(at.now).toISOString();
    const { line, hold } = diskLines(space.totalBytes, at.config);
    const report: CiDiskReport = {
        version: at.version,
        at: now,
        drive: driveName(outcome.drive),
        freeBytes: Math.round(space.freeBytes),
        totalBytes: Math.round(space.totalBytes),
        lineBytes: line,
        holdBytes: hold,
        held: at.held,
        leftAlone: outcome.leftAlone.slice(0, LEFT_ALONE_MAX).map((clause) => clause.slice(0, 300)),
    };
    if (space.freeBytes < line) {
        report.shortSince = before?.shortSince ?? now;
    }
    if (outcome.problems.length > 0) {
        report.failingSince = before?.failingSince ?? now;
        report.problem = outcome.problems.join("; ").slice(0, PROBLEM_MAX);
    }
    return report;
};

// `windowsDir` is where Windows' copy goes; a test points it at a temp folder.
export const writeDiskReport = async (context: FleetContext, outcome: PassOutcome, windowsDir: string = WINDOWS_REPORT_DIR): Promise<CiDiskReport | undefined> => {
    const own = join(context.config.stateDir, CI_DISK_REPORT);
    const before = await readJsonIfExists(own, CiDiskReportSchema);
    const report = nextReport(before, outcome, {
        now: context.sys.now(),
        version: context.status.read().version,
        held: (await context.sys.readText(DISK_HOLD_FLAG)) !== undefined,
        config: context.config,
    });
    if (report === undefined) {
        context.log(`prune: could not read the free space on ${outcome.drive}, so the last disk report stands`);
        return undefined;
    }
    const paths = (await onWindows(context.sys)) ? [own, join(windowsDir, CI_DISK_REPORT)] : [own];
    for (const path of paths) {
        try {
            await mkdir(dirname(path), { recursive: true });
            await writeFileAtomic(path, `${JSON.stringify(report, undefined, 2)}\n`, 0o644);
        } catch (error) {
            // Said and passed over: a report nobody can read goes stale, which its reader tells the owner of.
            context.log(`prune: could not write ${path}: ${errorMessage(error)}`);
        }
    }
    return report;
};
