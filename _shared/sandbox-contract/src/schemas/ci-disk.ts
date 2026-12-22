import { z } from "zod";

/* THE DISK OF A COMPUTER THAT RUNS CI (2026-12-22). omen's C: filled for the fourth time because nothing that could
   clean it ran while nobody was signed in, and nothing that could see it had a way to say so. One thing owns that disk
   now, the CI fleet service (_devices/machine src/ci-fleet/prune/), and it leaves a report after every pass. The
   machine's agent answers each heartbeat with that report beside its own reading of the drive (`CiDiskSchema`), so the
   sandbox hears three things a silent failure never said: no upkeep runs there at all (`report` absent), it stopped
   (`reportAgeMs`), or it ran and could not get the space back (`shortSince`). */

export const CiDiskReportSchema = z.object({
    // The fleet service that wrote it.
    version: z.string(),
    // When its last pass ended, ISO, by that computer's clock.
    at: z.string(),
    // The drive CI's work lands on, as the owner names it: `C:` for runners in a WSL distro, `/` on a Linux host.
    drive: z.string().min(1),
    freeBytes: z.number().int().nonnegative(),
    totalBytes: z.number().int().positive(),
    // Under this much free, a pass takes everything a job can fetch or build again.
    lineBytes: z.number().int().nonnegative(),
    // Under this much free, the keeper stops the runners (keeper/disk-hold.ts); 0 where that is switched off.
    holdBytes: z.number().int().nonnegative(),
    // The keeper holds the runners down for the disk now.
    held: z.boolean(),
    // Since when passes have ended with the drive still under the line, ISO; absent while it has room.
    shortSince: z.string().optional(),
    // Since when no pass has done all of its work, ISO, and what stopped the last one; absent while they do.
    failingSince: z.string().optional(),
    problem: z.string().max(400).optional(),
    // What the passes leave alone on this drive because it is not CI's, one short clause each.
    leftAlone: z.array(z.string().max(300)).max(10).default([]),
});
export type CiDiskReport = z.infer<typeof CiDiskReportSchema>;

// The heartbeat's `ciDisk`: present from a computer that hosts CI runners, whatever keeps their disk or does not.
export const CiDiskSchema = z.object({
    drive: z.string().min(1),
    // The agent's own reading of the drive, now: true even where nothing has reported for days.
    freeBytes: z.number().int().nonnegative(),
    totalBytes: z.number().int().positive(),
    // The fleet service's last report and its age by that computer's own clock; absent where none was ever written.
    report: CiDiskReportSchema.optional(),
    reportAgeMs: z.number().int().nonnegative().optional(),
});
export type CiDisk = z.infer<typeof CiDiskSchema>;

// A pass runs every quarter of an hour; a report this old says they stopped.
export const CI_DISK_STALE_MS = 2 * 60 * 60_000;

/* WHAT CAN BE WRONG WITH IT, worst last to be put right first. The daemon judges the heartbeat (its hosts/ci-disk/) and
   tells the owner once per kind:
   - `unkept`: runners work there and nothing keeps their disk;
   - `stopped`: what kept it has not reported for CI_DISK_STALE_MS while the computer answers;
   - `failing`: it runs and cannot do its work;
   - `short`: it does its work and the drive stays under its line;
   - `held`: the drive is so short that the runners there are held down. */
export const CiDiskTroubleKindSchema = z.enum(["unkept", "stopped", "failing", "short", "held"]);
export type CiDiskTroubleKind = z.infer<typeof CiDiskTroubleKindSchema>;
export const CiDiskTroubleSchema = z.object({
    kind: CiDiskTroubleKindSchema,
    // Since when, epoch ms by the daemon's clock.
    since: z.number(),
    drive: z.string(),
    freeBytes: z.number(),
    totalBytes: z.number(),
    problem: z.string().optional(),
});
export type CiDiskTrouble = z.infer<typeof CiDiskTroubleSchema>;
