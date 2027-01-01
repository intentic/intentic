import type { CiDisk, CiDiskTrouble, CiDiskTroubleKind } from "@intentic/sandbox-contract/schemas/ci-disk";
import { CI_DISK_STALE_MS, CiDiskTroubleKindSchema } from "@intentic/sandbox-contract/schemas/ci-disk";
import { DevicePingSchema, HOST_NATIVE_ENVIRONMENT, type HostSummary, parseHostConnection } from "@intentic/sandbox-contract/schemas/hosts";
import type { Logger } from "pino";
import { opt } from "../../opt.js";

/* A COMPUTER WHOSE CI DISK IS NOT BEING KEPT (2026-12-22). omen's C: filled for the fourth time after thirteen days in
   which nothing cleaned it: the jobs that would have needed somebody signed in, the service that did not had been told to
   leave Docker alone, and the first word of it was every runner stopping. The computer's agent now says with every
   heartbeat how that disk stands and when its upkeep last reported (the contract's schemas/ci-disk.ts); this watch reads
   the last heartbeat the hub holds and tells the owner while there is still room:
   - a reading is judged by the computer's own clock (how long ago a report was, how long a drive has been short), so a
     computer whose clock is off is judged the same;
   - each kind of trouble is told once its grace is over, told again when it turns into a worse one, and once a day while
     it stands: the word that is read once and forgotten is how it came to a fourth time;
   - it clears by itself when a heartbeat says it is over. A computer that is offline is the away watch's
     (hosts/away/computer-away.ts), and what was told of it stays as it was. */

const MINUTE = 60_000;
export const CI_DISK_EVERY_MS = 5 * MINUTE;
const TOLD_AGAIN_MS = 24 * 60 * MINUTE;
// A heartbeat comes every 30 seconds: one older than this is a computer that stopped answering.
const FRESH_MS = 3 * MINUTE;
// An agent that has just started has not read its disk yet; one that says nothing for this long hosts no runners any more.
const SILENT_MS = 15 * MINUTE;

// How long each kind stands before the owner hears it. A pass runs every quarter of an hour, so half an hour of `short` is
// two passes that could not get the space back, and an hour of `failing` is four. `stopped` has waited its own two hours
// (CI_DISK_STALE_MS), and held runners are told at once.
const GRACE_MS: Readonly<Record<CiDiskTroubleKind, number>> = { unkept: 30 * MINUTE, stopped: 0, failing: 60 * MINUTE, short: 30 * MINUTE, held: 0 };

const rank = (kind: CiDiskTroubleKind): number => CiDiskTroubleKindSchema.options.indexOf(kind);

export interface CiDiskRecord extends CiDiskTrouble {
    readonly told?: { readonly at: number; readonly kind: CiDiskTroubleKind };
}

export interface CiDiskStore {
    readonly read: () => Promise<Readonly<Record<string, CiDiskRecord>>>;
    readonly write: (records: Readonly<Record<string, CiDiskRecord>>) => Promise<void>;
}

export type CiDiskNotice =
    | { readonly kind: "trouble"; readonly id: string; readonly trouble: CiDiskTrouble; readonly leftAlone: readonly string[] }
    | { readonly kind: "over"; readonly id: string; readonly freeBytes: number; readonly drive: string };

export interface CiDiskBeat {
    readonly id: string;
    readonly at: number;
    readonly disk: CiDisk | undefined;
}

export interface CiDiskWatchDeps {
    readonly store: CiDiskStore;
    readonly tell: (notice: CiDiskNotice) => Promise<void>;
    // Every computer's own connection holding a socket now, with its last answered heartbeat.
    readonly beats: () => readonly CiDiskBeat[];
    // Whether a computer is still enrolled: one that was revoked is forgotten without a word.
    readonly enrolled: (id: string) => Promise<boolean>;
    // The roster's answer moved: the editor reads it again.
    readonly changed: () => void;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly now: () => number;
}

export interface CiDiskWatch {
    // Reads what the last run kept; resolves once it has.
    readonly restore: () => Promise<void>;
    readonly round: () => Promise<void>;
    // What the roster says of a computer: present only once the owner was told.
    readonly trouble: (id: string) => CiDiskTrouble | undefined;
}

const agoOf = (disk: CiDisk, iso: string | undefined): number | undefined => {
    const at = iso === undefined ? Number.NaN : Date.parse(iso);
    const reported = Date.parse(disk.report?.at ?? "");
    return Number.isFinite(at) && Number.isFinite(reported) ? Math.max(0, reported - at) + (disk.reportAgeMs ?? 0) : undefined;
};

/** What is wrong with a computer's CI disk by one reading, and for how long already, by that computer's clock; undefined
 *  while it is kept and has room. Pure. */
export const troubleIn = (disk: CiDisk): { readonly kind: CiDiskTroubleKind; readonly forMs: number } | undefined => {
    const report = disk.report;
    if (report === undefined) {
        return { kind: "unkept", forMs: 0 };
    }
    const age = disk.reportAgeMs ?? Number.POSITIVE_INFINITY;
    if (age > CI_DISK_STALE_MS) {
        return { kind: "stopped", forMs: Number.isFinite(age) ? age : 0 };
    }
    const shortFor = agoOf(disk, report.shortSince);
    if (report.held) {
        return { kind: "held", forMs: shortFor ?? 0 };
    }
    if (shortFor !== undefined) {
        return { kind: "short", forMs: shortFor };
    }
    const failingFor = agoOf(disk, report.failingSince);
    return failingFor === undefined ? undefined : { kind: "failing", forMs: failingFor };
};

// The record a reading leaves: the same trouble keeps its beginning, and whatever was told of the computer stays with it.
const recordOf = (before: CiDiskRecord | undefined, disk: CiDisk, found: { readonly kind: CiDiskTroubleKind; readonly forMs: number }, now: number): CiDiskRecord => ({
    kind: found.kind,
    since: before?.kind === found.kind ? Math.min(before.since, now - found.forMs) : now - found.forMs,
    drive: disk.drive,
    freeBytes: disk.freeBytes,
    totalBytes: disk.totalBytes,
    ...opt("problem", disk.report?.problem),
    ...opt("told", before?.told),
});

/** Whether the owner is told now: its grace is over, and it is news, worse than what they were told, or a day old. Pure. */
const toTell = (record: CiDiskRecord, now: number): boolean => {
    if (now - record.since < GRACE_MS[record.kind]) {
        return false;
    }
    const told = record.told;
    return told === undefined || rank(record.kind) > rank(told.kind) || now - told.at >= TOLD_AGAIN_MS;
};

const sayable = ({ told: _told, ...trouble }: CiDiskRecord): CiDiskTrouble => trouble;

// One gigabyte: ignore sub-GB freeBytes jitter on live hosts so 5-minute rounds do not rewrite ci-disks.json or
// broadcast SSE invalidations when nothing meaningfully changed.
const FREE_BYTES_BUCKET = 1_000_000_000;

const recordSig = (record: CiDiskRecord): string =>
    `${record.kind}\0${record.since}\0${record.drive}\0${Math.floor(record.freeBytes / FREE_BYTES_BUCKET)}\0${record.totalBytes}\0${record.problem ?? ""}\0${record.told?.at ?? ""}\0${record.told?.kind ?? ""}`;

const mapSig = (entries: ReadonlyMap<string, CiDiskRecord>, onlyTold: boolean): string => {
    const parts: string[] = [];
    for (const [id, record] of entries) {
        if (!onlyTold || record.told !== undefined) {
            parts.push(`${id}=${recordSig(record)}`);
        }
    }
    return parts.join("\n");
};

export const createCiDiskWatch = (deps: CiDiskWatchDeps): CiDiskWatch => {
    const records = new Map<string, CiDiskRecord>();
    // Since when a connected computer with a record has said nothing of its disk.
    const silent = new Map<string, number>();

    const say = async (notice: CiDiskNotice): Promise<void> => {
        try {
            await deps.tell(notice);
        } catch (err) {
            deps.logger.warn({ err, id: notice.id }, "ci disk: could not tell the owner about a computer's CI disk");
        }
    };

    const over = async (id: string, disk: CiDisk | undefined): Promise<void> => {
        const before = records.get(id);
        records.delete(id);
        silent.delete(id);
        if (before?.told !== undefined) {
            deps.logger.info({ id, was: before.kind }, "ci disk: a computer's CI disk is kept again");
            await say({ kind: "over", id, freeBytes: (disk ?? before).freeBytes, drive: before.drive });
        }
    };

    const judge = async (id: string, disk: CiDisk | undefined, now: number): Promise<void> => {
        const before = records.get(id);
        if (disk === undefined) {
            const since = silent.get(id) ?? now;
            silent.set(id, since);
            if (before !== undefined && now - since >= SILENT_MS) {
                await over(id, undefined);
            }
            return;
        }
        silent.delete(id);
        const found = troubleIn(disk);
        if (found === undefined) {
            await over(id, disk);
            return;
        }
        const record = recordOf(before, disk, found, now);
        if (!toTell(record, now)) {
            records.set(id, record);
            return;
        }
        records.set(id, { ...record, told: { at: now, kind: record.kind } });
        deps.logger.warn({ id, ...sayable(record) }, "ci disk: a computer's CI disk is not being kept; telling the owner");
        await say({ kind: "trouble", id, trouble: sayable(record), leftAlone: disk.report?.leftAlone ?? [] });
    };

    return {
        restore: async () => {
            try {
                for (const [id, record] of Object.entries(await deps.store.read())) {
                    records.set(id, record);
                }
            } catch (err) {
                deps.logger.warn({ err }, "ci disk: could not read what was told of the computers' CI disks; each starts over");
            }
        },
        round: async () => {
            const beforeStore = mapSig(records, false);
            const beforeRoster = mapSig(records, true);
            const now = deps.now();
            const beats = deps.beats().filter((one) => now - one.at <= FRESH_MS);
            for (const beat of beats) {
                // one computer at a time: a word to the owner goes out before the next is judged
                await judge(beat.id, beat.disk, now);
            }
            const active = new Set(beats.map((beat) => beat.id));
            for (const id of records.keys()) {
                if (active.has(id)) {
                    continue;
                }
                // one at a time, and only for a computer that is away with something told of it
                if (!(await deps.enrolled(id))) {
                    records.delete(id);
                    silent.delete(id);
                }
            }
            if (mapSig(records, true) !== beforeRoster) {
                deps.changed();
            }
            if (mapSig(records, false) === beforeStore) {
                return;
            }
            try {
                await deps.store.write(Object.fromEntries(records));
            } catch (err) {
                deps.logger.warn({ err }, "ci disk: could not keep what was told of the computers' CI disks");
            }
        },
        trouble: (id) => {
            const record = records.get(id);
            return record?.told === undefined ? undefined : sayable(record);
        },
    };
};

/** The hub's last heartbeats as this watch reads them: each computer's own side, never a distro beside it. Pure. */
export const ciDiskBeats = (hub: { readonly connected: () => readonly string[]; readonly state: (id: string) => { readonly pinged?: { readonly at: number; readonly answer: unknown } } }): CiDiskBeat[] =>
    hub.connected().flatMap((id): CiDiskBeat[] => {
        const pinged = parseHostConnection(id).environment === HOST_NATIVE_ENVIRONMENT ? hub.state(id).pinged : undefined;
        return pinged === undefined ? [] : [{ id, at: pinged.at, disk: DevicePingSchema.safeParse(pinged.answer).data?.ciDisk }];
    });

// The roster as the editor reads it (GET /system/hosts), with what the owner was told of each computer's CI disk.
export const ciDiskOnRoster = (summaries: readonly HostSummary[], watch: Pick<CiDiskWatch, "trouble">): HostSummary[] =>
    summaries.map((summary) => ({ ...summary, ...opt("ciDisk", watch.trouble(summary.id)) }));
