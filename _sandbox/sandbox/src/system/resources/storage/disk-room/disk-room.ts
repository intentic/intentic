import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type RunnerDiskRefusal, runnerSlug } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import {
    HOST_RESERVE_FILE,
    HOST_RESERVE_STALE_MS,
    type HostReserve,
    type HostReserveRejection,
    HostReserveSchema,
    rejectionOf,
} from "@intentic/sandbox-contract/schemas/host-reserve";
import { opt } from "../../../../opt.js";
import { checkoutSpace, GIB, gigabytes, type HistorySpace, hostDriveCritical } from "../checkout-space.js";
import { diskLedger, type DiskLedger } from "./disk-ledger.js";

/* WHOSE DISK THIS IS DECIDES WHAT A JOB MAY TAKE OF IT (2026-12-08), and this is the one place that says which rule
   applies. A computer that lends itself as a runner keeps a reserve of its drive for its owner and its CI, by one setting
   on that machine; its machine agent writes what runners there may still add (`roomBytes`) every minute, and names the
   runners it wants its disk back from (`rejected`), into the folder ic binds read-only at /run/intentic/host
   (schemas/host-reserve.ts). So:
   - a RUNNER on a host that writes a fresh reserve (`reserve`) admits a job only where its expected growth fits that
     room less what it already promised (disk-ledger.ts), and nothing at all while its host names it rejected. Nothing
     else about the drive is its business: the reserve is the owner's own figure for what his machine keeps, so its own
     volume is read without the drive's cap (`driveKeptByHost`), and what the disk-pressure watch would free on that
     drive's behalf its host's rejection frees instead (runners/reclaim/runner-reclaim.ts);
   - ANY OTHER DISK (`own`) keeps today's rules (checkout-space.ts): a floor of the volume, and under 5% of a Windows drive
     under the engine nothing checks out; the disk-pressure watch reaps and warns by that drive too. That is the owner's own sandbox, which is the "user" space a reserve keeps
     room for and never limits, and a runner whose host writes no reserve (a Linux box, an agent older than it), or one
     gone stale, which promises nothing. */

const HOST_DISK_DIR = "/run/intentic/host";
// Where ic's hints about the host's disk are bound in a container (checkout-admission.ts reads its disk-<engine>.json there).
export const hostDiskDir = (): string => process.env["INTENTIC_HOST_DISK_DIR"] ?? HOST_DISK_DIR;

// Read at most this often: every admission and every `describe` asks, and the host writes once a minute.
const RESERVE_CACHE_MS = 3_000;

// Below this much room a runner refuses disk work outright (`no-room`): less than one agent's checkout and build, the
// figure its parent places sessions by (fleet-advice.ts).
export const MIN_JOB_BYTES = 5 * GIB;

interface CachedReserve {
    readonly key: string;
    readonly until: number;
    readonly read: Promise<HostReserve | undefined>;
}
let cachedReserve: CachedReserve | undefined;

/** The host's reserve as its machine agent last wrote it; undefined when it wrote none, or none fresher than HOST_RESERVE_STALE_MS. */
export const readHostReserve = (now: number = Date.now(), directory: string = hostDiskDir()): Promise<HostReserve | undefined> => {
    if (cachedReserve !== undefined && cachedReserve.key === directory && now < cachedReserve.until) {
        return cachedReserve.read;
    }
    const read = readFile(join(directory, HOST_RESERVE_FILE), "utf8")
        .then((contents) => HostReserveSchema.safeParse(JSON.parse(contents)))
        .then((parsed) => (parsed.success && now - parsed.data.at <= HOST_RESERVE_STALE_MS ? parsed.data : undefined))
        // no file, an unreadable one or a malformed one is no promise of room, which undefined says.
        .catch(() => undefined);
    cachedReserve = { key: directory, until: now + RESERVE_CACHE_MS, read };
    return read;
};

/* WHO THIS DAEMON LENDS ITS DISK AS. Set once runner mode knows its identity (runners/runner-mode.ts); a daemon that never
   sets it is nobody's runner, and its disk is its own. */
let lentAs: string | undefined;
export const lendDiskAs = (slug: string | undefined): void => {
    lentAs = slug;
};
export const lentDiskSlug = (): string | undefined => lentAs;

/* THE ONE DECISION: whether this daemon's disk is its host's to keep. Only a daemon that lends its disk, on a host that
   wrote a fresh reserve; everything below that judges a job, reports the room, reclaims for the host or reads the drive
   under the engine asks it here. */
const keptReserve = async (now: number, slug: string | undefined = lentAs): Promise<HostReserve | undefined> =>
    slug === undefined ? undefined : await readHostReserve(now);

/**
 * Whether the drive under this daemon's engine is its host's to keep now: a runner whose host writes a fresh reserve.
 * There the host's machine agent watches that drive and asks runners for their disk back (`rejected`), so whatever reads
 * this daemon's own volume (checkout-admission.ts readHistorySpace, the disk-pressure watch through it) reads the volume
 * alone, without ic's drive cap: one owner per disk, not two keepers reaping at once on one low C:.
 */
export const driveKeptByHost = async (now: number = Date.now()): Promise<boolean> => (await keptReserve(now)) !== undefined;

/** Whether this daemon's host wants its disk back now, and why; undefined for a daemon that lends no disk, or a host that keeps no fresh reserve. */
export const hostRejection = async (now: number = Date.now()): Promise<HostReserveRejection | undefined> => {
    const slug = lentAs;
    const reserve = await keptReserve(now, slug);
    return slug === undefined || reserve === undefined ? undefined : rejectionOf(reserve, slug);
};

/** The runner's slug on its host: what ic named its container (HOST_SANDBOX_SLUG), else `runner-<id>` as ic names one. */
export const runnerSlugOf = (runnerId: string, env: NodeJS.ProcessEnv = process.env): string => {
    const named = env["HOST_SANDBOX_SLUG"]?.trim() ?? "";
    return named === "" ? runnerSlug(runnerId) : named;
};

// What a rejected runner may add once its host's drive is back over the reserve, which the host lets it do only later
// (machine host-reserve-plan.ts liftStep): its share of the pool counted among the runners it was left out of. Undefined
// while the drive is under.
const recoveredBytesOf = (reserve: HostReserve): number | undefined => {
    if (reserve.driveFreeBytes < reserve.reserveBytes) {
        return undefined;
    }
    return reserve.allocation === undefined ? reserve.roomBytes : Math.floor(reserve.allocation.poolBytes / (reserve.allocation.slugs.length + 1));
};

export type DiskRoom =
    | {
          readonly kind: "reserve";
          // What runners on the host may still add, by the host's reading at `at`.
          readonly roomBytes: number;
          readonly reserveBytes: number;
          readonly drive: string;
          readonly at: number;
          // Set while the host wants this runner's disk back.
          readonly rejection?: HostReserveRejection;
          // Set beside it once the drive is back over the reserve: this runner's room, for who already lives here
          // (checkout-admission.ts fitsRecovered).
          readonly recoveredBytes?: number;
      }
    | { readonly kind: "own"; readonly space: HistorySpace; readonly at: number };

/** The rule this disk is judged by now: the host's reserve on a runner whose host writes one, else its own reading. */
export const readDiskRoom = async (readOwn: () => Promise<HistorySpace>, now: number = Date.now(), slug: string | undefined = lentAs): Promise<DiskRoom> => {
    const reserve = await keptReserve(now, slug);
    if (slug !== undefined && reserve !== undefined) {
        const rejection = rejectionOf(reserve, slug);
        return {
            kind: "reserve",
            // A runner started since the last roster waits for its own allocation.
            roomBytes: reserve.allocation === undefined || reserve.allocation.slugs.includes(slug) ? reserve.roomBytes : 0,
            reserveBytes: reserve.reserveBytes,
            drive: reserve.drive,
            at: reserve.at,
            ...opt("rejection", rejection),
            ...opt("recoveredBytes", rejection === undefined ? undefined : recoveredBytesOf(reserve)),
        };
    }
    return { kind: "own", space: await readOwn(), at: now };
};

export type DiskVerdict =
    | { readonly allowed: true }
    | { readonly allowed: false; readonly code: "host-rejected"; readonly reason: string }
    // `leftBytes`: what the room comes to once everything already promised is taken off it.
    | { readonly allowed: false; readonly code: "no-room"; readonly reason: string; readonly leftBytes: number };

// The room in words, for the sentence a refusal ends with.
const roomInWords = (room: DiskRoom & { readonly kind: "reserve" }, leftBytes: number): string =>
    `${room.drive} keeps ${gigabytes(room.reserveBytes)} free for its owner and CI, and this runner may add ${gigabytes(leftBytes)} more`;

const ownInWords = (space: HistorySpace, floorBytes: number): string => {
    const drive = space.limitedBy === undefined ? "" : ` (Windows drive ${space.limitedBy.drive} under it has ${gigabytes(space.limitedBy.driveFreeBytes)} free)`;
    return hostDriveCritical(space)
        ? `its disk has ${gigabytes(space.freeBytes)} free${drive}, under a twentieth of what it can hold`
        : `its disk has ${gigabytes(space.freeBytes)} free${drive}, keeping ${gigabytes(floorBytes)} free`;
};

/** Whether a job growing `bytes` may start, with `promisedBytes` already promised against this room. Pure. */
export const judgeDisk = (room: DiskRoom, promisedBytes: number, bytes: number): DiskVerdict => {
    if (room.kind === "reserve") {
        if (room.rejection !== undefined) {
            return { allowed: false, code: "host-rejected", reason: room.rejection.reason };
        }
        const leftBytes = Math.max(0, room.roomBytes - promisedBytes);
        return bytes <= leftBytes ? { allowed: true } : { allowed: false, code: "no-room", reason: roomInWords(room, leftBytes), leftBytes };
    }
    const left = { ...room.space, freeBytes: Math.max(0, room.space.freeBytes - promisedBytes) };
    const verdict = checkoutSpace(left, bytes);
    return verdict.allowed ? { allowed: true } : { allowed: false, code: "no-room", reason: ownInWords(left, verdict.floorBytes), leftBytes: left.freeBytes };
};

/** Judges against `ledger`'s promises not yet in the room's reading. */
export const judgeWithLedger = (room: DiskRoom, bytes: number, ledger: DiskLedger = diskLedger): DiskVerdict =>
    judgeDisk(room, ledger.promised(room.at), bytes);

export interface DiskFacts {
    readonly freeBytes: number;
    readonly refusal?: RunnerDiskRefusal;
}

/**
 * What a machine tells whoever places work on it (RunnerFacts `freeDiskMb`, `diskRefusal`): under a reserve the room less
 * its promises, refused while its host rejects it or less than MIN_JOB_BYTES is left; on its own disk what is free less
 * its promises, refused under the floor a checkout keeps. Pure.
 */
export const diskFactsOf = (room: DiskRoom, promisedBytes: number): DiskFacts => {
    if (room.kind === "reserve") {
        const freeBytes = Math.max(0, room.roomBytes - promisedBytes);
        if (room.rejection !== undefined) {
            return { freeBytes, refusal: { code: "host-rejected", reason: room.rejection.reason } };
        }
        return freeBytes < MIN_JOB_BYTES ? { freeBytes, refusal: { code: "no-room", reason: roomInWords(room, freeBytes) } } : { freeBytes };
    }
    const verdict = judgeDisk(room, promisedBytes, 0);
    const freeBytes = Math.max(0, room.space.freeBytes - promisedBytes);
    return verdict.allowed || verdict.code !== "no-room" ? { freeBytes } : { freeBytes, refusal: { code: "no-room", reason: verdict.reason } };
};
