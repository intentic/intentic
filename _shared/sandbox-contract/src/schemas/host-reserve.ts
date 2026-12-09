import { z } from "zod";

/* THE HOST'S RESERVE (2026-12-08). A computer that lends itself as a runner keeps a share of its drive free for its
   owner and its CI, by one setting per machine (`diskReserveGb` in the machine agent's config; absent is
   defaultReserveBytes). Runner sandboxes may use what is free above it and never more:
   - the machine agent on the host (_devices/machine device/sandbox-rounds/host-reserve/host-reserve.ts) reads the drive and the
     engine's disk every minute, writes this file, and when the drive's free space falls under the reserve it chooses
     runners to give their disk back, heaviest first, and lists them in `rejected` until the drive has room again;
   - every runner on the host reads it (bound read-only at /run/intentic/host, HOST_RESERVE_FILE), admits a job only
     when that job's expected growth fits in `roomBytes` minus what it has already promised, gives back everything it
     can when it finds itself in `rejected`, and tells its parent it is not accepting, so the parent stops placing work
     there until it is lifted.
   Written atomically next to ic's disk hints (`~/.intentic/host/`). A file older than HOST_RESERVE_STALE_MS, or none,
   is no promise of room: the runner falls back to its own reading of its disk. */

export const HOST_RESERVE_FILE = "reserve.json";

// Written every minute; one this old says the host's agent stopped writing it.
export const HOST_RESERVE_STALE_MS = 10 * 60_000;

const GIB = 1024 ** 3;

// The reserve a machine keeps when its owner set none: a tenth of the drive, never under 50 GiB.
export const DEFAULT_RESERVE_PERCENT = 10;
export const DEFAULT_RESERVE_MIN_GIB = 50;

/** The reserve for a drive of `totalBytes`: the owner's figure when set, else the default share. Pure. */
export const reserveBytesFor = (totalBytes: number, reserveGib: number | undefined): number =>
    reserveGib !== undefined ? Math.max(0, reserveGib) * GIB : Math.max((totalBytes * DEFAULT_RESERVE_PERCENT) / 100, DEFAULT_RESERVE_MIN_GIB * GIB);

/**
 * What runners may still add: the drive's free space above the reserve, plus the room the engine's virtual disk already
 * holds on the drive and does not use (a write there takes nothing more from the drive). Never negative. Pure.
 */
export const roomBytesFor = (input: { readonly driveFreeBytes: number; readonly reserveBytes: number; readonly slackBytes: number }): number =>
    Math.max(0, input.driveFreeBytes - input.reserveBytes + Math.max(0, input.slackBytes));

export const HostReserveRejectionSchema = z.object({
    // The runner sandbox's slug on the host (`runner-<name>`, as `ic sandbox list` names it).
    slug: z.string().min(1),
    since: z.number().int().nonnegative(),
    // One sentence for the parent's people: why this machine stopped taking its work.
    reason: z.string().min(1),
});
export type HostReserveRejection = z.infer<typeof HostReserveRejectionSchema>;

export const HostReserveRunnerSchema = z.object({
    slug: z.string().min(1),
    // What its volumes, images and container take on the engine's disk, by the host's last measurement.
    bytes: z.number().int().nonnegative(),
});

export const HostReserveSchema = z.object({
    v: z.literal(1),
    at: z.number().int().nonnegative(),
    drive: z.string().min(1),
    driveTotalBytes: z.number().int().nonnegative(),
    driveFreeBytes: z.number().int().nonnegative(),
    reserveBytes: z.number().int().nonnegative(),
    // roomBytesFor's answer at `at`.
    roomBytes: z.number().int().nonnegative(),
    // Runners told to take no new work and give back what they can, until the host lifts it.
    rejected: z.array(HostReserveRejectionSchema),
    // Each runner's footprint by the last measurement, heaviest first; absent while none was measured.
    runners: z.array(HostReserveRunnerSchema).optional(),
    measuredAt: z.number().int().nonnegative().optional(),
});
export type HostReserve = z.infer<typeof HostReserveSchema>;

/** Whether `slug` is told to take no new work, and why. Pure. */
export const rejectionOf = (reserve: HostReserve, slug: string): HostReserveRejection | undefined =>
    reserve.rejected.find((rejection) => rejection.slug === slug);
