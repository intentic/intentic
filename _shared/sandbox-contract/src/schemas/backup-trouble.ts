import { z } from "zod";
import { type DeviceBackups, type DeviceLastBackup, DOUBT_NO_WORKSPACE } from "./device-backups.js";

/* WHAT IS WRONG WITH A SANDBOX'S BACKUPS (2026-12-31). The one daily backup used to be replaced by whatever came next, on
   the disk it was there to outlive, and nothing ever tried whether it would restore. The computer now keeps several, reads
   a part of them back and restores a sample every week, and says so on the sandbox's row (device-backups.ts,
   `DeviceBackupsSchema`). The daemon judges its own sandbox's row (its hosts/backup-care/) and tells the owner once per
   kind; a surface judges the same rows with the same function. */

/** A copy outside the computer older than this is said: it is a week of work a dead disk would take. */
export const OUTSIDE_COPY_STALE_MS = 7 * 24 * 60 * 60_000;

/* Worst last, to be put right first:
   - `outsideNone`: nobody has said where a copy outside the computer goes, nor that they want none, and git does not have
     all of the sandbox either. Shown, never sent;
   - `outsideOld`: the newest copy outside the computer is over seven days old, or none ever arrived in the place set;
   - `old`: daily backups are on, and the newest one is over seven days old;
   - `doubted`: the newest is far smaller than the one before it, or without the workspace or some files. The good ones
     before it are kept until its owner says it is right, or a good one follows;
   - `restoreFailed`: a sample of the newest did not restore, or its database did not open;
   - `damaged`: a part of the repository did not read back. */
export const BackupTroubleKindSchema = z.enum(["outsideNone", "outsideOld", "old", "doubted", "restoreFailed", "damaged"]);
export type BackupTroubleKind = z.infer<typeof BackupTroubleKindSchema>;
export const BackupTroubleSchema = z.object({
    kind: BackupTroubleKindSchema,
    // Since when, epoch ms: the check or the test that found it, or the newest copy there is for one that is too old.
    since: z.number(),
    // Whether it is the copy outside the computer that is damaged, rather than the one on it.
    outside: z.boolean().optional(),
    // Why the newest is doubted (device-backups.ts, `BackupGenerationSchema`).
    doubt: z.string().optional(),
    // In the computer's own words: what the check or the test found, or why the last copy did not go.
    said: z.string().optional(),
});
export type BackupTrouble = z.infer<typeof BackupTroubleSchema>;

export interface BackupStanding {
    readonly backups: DeviceBackups | undefined;
    readonly lastBackup?: DeviceLastBackup | null | undefined;
    // The computer's daily round is on (`DeviceFacts.sandboxBackups`).
    readonly daily?: boolean | undefined;
    // What of the sandbox git does not have (git/backup.ts `notOnGit`); undefined where the reader cannot know.
    readonly notOnGit?: readonly string[] | undefined;
}

const told = <T>(name: "said" | "doubt", value: T | undefined): Partial<Record<"said" | "doubt", T>> => (value === undefined ? {} : { [name]: value });

const damaged = ({ check, outsideCheck }: DeviceBackups): BackupTrouble | undefined => {
    const found = [
        { look: check, outside: false },
        { look: outsideCheck, outside: true },
    ].find(({ look }) => look?.result === "damaged");
    return found?.look === undefined ? undefined : { kind: "damaged", since: found.look.at, ...(found.outside ? { outside: true } : {}), ...told("said", found.look.said) };
};

const failedTest = ({ test }: DeviceBackups): BackupTrouble | undefined =>
    test?.result === "failed" ? { kind: "restoreFailed", since: test.at, ...told("said", test.said) } : undefined;

const doubted = ({ generations }: DeviceBackups): BackupTrouble | undefined => {
    const newest = generations?.[0];
    return newest?.doubt === undefined ? undefined : { kind: "doubted", since: newest.at, doubt: newest.doubt };
};

const outsideOf = ({ outside }: DeviceBackups, seen: number, now: number, onGit: boolean): BackupTrouble | undefined => {
    // Its owner wants no copy there, whatever they once put onto a drive by hand.
    if (outside?.place === null) {
        return undefined;
    }
    // Git is the copy outside (2026-12-31 to 2027-01-01 one was asked for all the same, at the price of a second disk's
    // room). A place its owner did set is still told of when nothing arrives in it.
    if (onGit && outside?.place === undefined) {
        return undefined;
    }
    if (outside === undefined) {
        return { kind: "outsideNone", since: seen };
    }
    // A place set and nothing in it yet is as old as this has been known.
    const at = outside.at ?? seen;
    return now - at < OUTSIDE_COPY_STALE_MS ? undefined : { kind: "outsideOld", since: at, ...told("said", outside.said) };
};

/** What is wrong with a sandbox's backups by what its computer says of them, the worst alone; undefined with nothing wrong
 *  and for an ic that says nothing of them. `seen` is since when a place without a copy, or no place at all, has been
 *  known; now, for a reader that keeps nothing. Pure. */
export const backupTroubleIn = ({ backups, lastBackup, daily, notOnGit }: BackupStanding, now: number, seen: number = now): BackupTrouble | undefined => {
    if (backups === undefined) {
        return undefined;
    }
    const newest = Math.max(lastBackup?.at ?? 0, backups.generations?.[0]?.at ?? 0);
    const late: BackupTrouble | undefined = daily === true && newest > 0 && now - newest >= OUTSIDE_COPY_STALE_MS ? { kind: "old", since: newest } : undefined;
    return damaged(backups) ?? failedTest(backups) ?? doubted(backups) ?? late ?? outsideOf(backups, seen, now, notOnGit?.length === 0);
};

/** Whether somebody has to do something about it: a copy outside is an offer until there is one that went stale, and a
 *  backup with less in it may be what its owner meant, unless the workspace is gone from it. Pure. */
export const backupTroubleOwed = (trouble: BackupTrouble): boolean => trouble.kind !== "outsideNone" && (trouble.kind !== "doubted" || trouble.doubt === DOUBT_NO_WORKSPACE);
