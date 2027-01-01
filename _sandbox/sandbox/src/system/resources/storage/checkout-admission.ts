import type { StatsFs } from "node:fs";
import { readFile, statfs } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { CheckoutSpaceRefused, gigabytes, type HistorySpace, hostDriveCritical } from "./checkout-space.js";
import { diskLedger, type DiskLedger } from "./disk-room/disk-ledger.js";
import { type DiskRoom, type DiskVerdict, driveKeptByHost, hostDiskDir, judgeWithLedger, readDiskRoom } from "./disk-room/disk-room.js";

const HOST_DISK_HINT_MAX_AGE_MS = 30 * 60_000;
const HOST_DISK_HINT_CACHE_MS = 3_000;
const HostEngineSchema = z.enum(["intentic", "dockerDesktop", "own"]);
const HostDiskHintSchema = z.object({
    v: z.literal(1),
    at: z.number().int().nonnegative(),
    engine: HostEngineSchema,
    drive: z.string().min(1),
    driveFreeBytes: z.number().int().nonnegative(),
    driveTotalBytes: z.number().int().nonnegative(),
    backingPath: z.string().min(1),
    backingBytes: z.number().int().nonnegative(),
});
type HostDiskHint = z.infer<typeof HostDiskHintSchema>;

interface CachedHostDiskHint {
    readonly until: number;
    readonly read: Promise<HostDiskHint | undefined>;
}

const hostDiskHints = new Map<string, CachedHostDiskHint>();

const readHostDiskHint = (engine: string, directory: string, now: number): Promise<HostDiskHint | undefined> => {
    const key = `${engine}\0${directory}`;
    const cached = hostDiskHints.get(key);
    if (cached !== undefined && now < cached.until) {
        return cached.read;
    }
    const read = readFile(join(directory, `disk-${engine}.json`), "utf8")
        .then((contents) => HostDiskHintSchema.safeParse(JSON.parse(contents)))
        .then((parsed) => {
            if (!parsed.success || parsed.data.engine !== engine || now - parsed.data.at > HOST_DISK_HINT_MAX_AGE_MS) {
                return undefined;
            }
            return parsed.data;
        })
        // host hints are optional; missing, unreadable, or malformed hints preserve the statfs reading.
        .catch(() => undefined);
    hostDiskHints.set(key, { until: now + HOST_DISK_HINT_CACHE_MS, read });
    return read;
};

// Pure clamp for the dense VHDX on its host drive: existing backing-file blocks can be reused before the file grows.
export const limitHistorySpaceByHostDisk = (space: HistorySpace, hint: HostDiskHint): HistorySpace => {
    const used = space.totalBytes - space.freeBytes;
    const hostRoom = hint.driveFreeBytes + Math.max(0, hint.backingBytes - used);
    const freeBytes = Math.min(space.freeBytes, hostRoom);
    if (hostRoom >= space.freeBytes) {
        return space;
    }
    return {
        freeBytes,
        totalBytes: used + freeBytes,
        limitedBy: { drive: hint.drive, driveFreeBytes: hint.driveFreeBytes },
        hostDriveTotalBytes: hint.driveTotalBytes,
    };
};

// Root's writes may fill the reserved blocks an unprivileged writer is kept out of (checkout-space.ts). Capped by the
// Windows drive under the engine where ic hints at it, except where that drive is the host's to keep (disk-room.ts).
export const readHistorySpace = async (
    root: string,
    privileged = process.geteuid?.() === 0,
    readVolume: (root: string) => Promise<StatsFs> = statfs,
): Promise<HistorySpace> => {
    const volume = await readVolume(root);
    const space: HistorySpace = {
        freeBytes: (privileged ? volume.bfree : volume.bavail) * volume.bsize,
        totalBytes: volume.blocks * volume.bsize,
    };
    const engine = process.env["HOST_ENGINE"];
    if (engine === undefined || !HostEngineSchema.safeParse(engine).success) {
        return space;
    }
    const hint = await readHostDiskHint(engine, hostDiskDir(), Date.now());
    // The drive is its host's to keep on a runner under a fresh reserve (disk-room.ts driveKeptByHost): the volume alone.
    return hint === undefined || (await driveKeptByHost()) ? space : limitHistorySpaceByHostDisk(space, hint);
};

// The floor is said once per conversation, as a low-memory hold is (resource-budget.ts): the next try for it goes ahead,
// since the person told knows what else this disk is about to hold. Never past a checkout that cannot fit at all, which
// would only fail half-written. A reading with room again forgets the warning (2026-10-30: before this, a short disk
// refused every press, and Send again could only be refused again). Only on a disk judged as its own: a runner's host
// reserve is the owner's figure, and a second press does not move it.
const warned = new Set<string>();

interface CheckoutAdmission {
    // This disk's own reading; readHistorySpace at the root by default.
    readonly read?: () => Promise<HistorySpace>;
    // Whose second press goes past the floor (above), and who is let in once a rejected runner's drive is back
    // (fitsRecovered); absent, nobody is.
    readonly owner?: string | undefined;
    // The conversation the checkout is for: on a runner its turn holds the promise until what it grew is measured.
    readonly job?: string | undefined;
    readonly ledger?: DiskLedger;
    // The rule the disk is judged by (disk-room.ts readDiskRoom); swapped in tests.
    readonly room?: (readOwn: () => Promise<HistorySpace>) => Promise<DiskRoom>;
}

/* A REJECTED RUNNER WHOSE DRIVE IS BACK (2027-01-01). Its host lifts a rejection only once the drive has kept a margin over
   the reserve for half an hour, one runner at a time, so that no runner goes in and out of work at the line. That wait is
   for work its parent would place there. A conversation that lives here had its checkout taken back while it was idle, and
   was refused every turn through the wait: almond-cwbk for over an hour after omen's drive was back over its reserve, in
   words that said it was short. So it has its checkout again once the drive is over the reserve and has this runner's
   room for it. An agent's own start (no owner) waits for the lift. */
const fitsRecovered = (room: DiskRoom & { readonly kind: "reserve" }, bytes: number, ledger: DiskLedger): boolean =>
    room.recoveredBytes !== undefined && bytes <= room.recoveredBytes - ledger.promised(room.at);

const reserveRefusal = (verdict: Exclude<DiskVerdict, { allowed: true }>, bytes: number): string =>
    verdict.code === "host-rejected"
        ? `This runner takes no new checkout while its machine wants its disk back: ${verdict.reason}`
        : `This runner has no room for this conversation's own copy of the workspace (about ${gigabytes(bytes)}): ${verdict.reason}.`;

// A first turn promises its estimate until its checkouts stand (on a runner, until its turn's growth is measured), in the
// one ledger every disk job promises in (disk-ledger.ts), so concurrent turns and offload trees cannot spend the same room.
export const reserveCheckoutSpace = async (root: string, bytes: number, admission: CheckoutAdmission = {}): Promise<() => void> => {
    const readOwn = admission.read ?? (() => readHistorySpace(root));
    const ledger = admission.ledger ?? diskLedger;
    const room = await (admission.room ?? ((own) => readDiskRoom(own)))(readOwn);
    const verdict = judgeWithLedger(room, bytes, ledger);
    const what = admission.job === undefined ? "a checkout" : `the checkout of ${admission.job}`;
    if (room.kind === "reserve") {
        if (!verdict.allowed && !(admission.owner !== undefined && fitsRecovered(room, bytes, ledger))) {
            throw new CheckoutSpaceRefused(verdict.code === "no-room" ? verdict.leftBytes : 0, bytes, undefined, reserveRefusal(verdict, bytes));
        }
        return ledger.promise(bytes, what, admission.job);
    }
    const { space } = room;
    const key = admission.owner === undefined ? undefined : `${root}\0${admission.owner}`;
    if (verdict.allowed) {
        if (key !== undefined) {
            warned.delete(key);
        }
    } else if (hostDriveCritical(space) || key === undefined || !warned.has(key) || space.freeBytes < bytes + ledger.promised(room.at)) {
        if (key !== undefined) {
            warned.add(key);
        }
        throw new CheckoutSpaceRefused(space.freeBytes, bytes, space.limitedBy);
    }
    return ledger.promise(bytes, what, admission.job);
};
