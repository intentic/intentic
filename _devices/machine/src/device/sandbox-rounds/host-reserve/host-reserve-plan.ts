import { join } from "node:path";
import { sizeLabel } from "@intentic/base/format";
import { parseJsonWith } from "@intentic/base/json";
import { homeDir } from "@intentic/local-agent";
import {
    DEFAULT_RESERVE_MIN_GIB,
    DEFAULT_RESERVE_PERCENT,
    type HostReserve,
    type HostReserveRejection,
    HostReserveSchema,
    reserveBytesFor,
    roomBytesFor,
} from "@intentic/sandbox-contract/schemas/host-reserve";
import { z } from "zod";
import { lastJsonLine } from "../../tools/json-lines.js";
import type { MachineConfig } from "../../../environments/machine.js";

/* THE HOST RESERVE'S DECISIONS (2026-12-08), pure over ic's reading, the owner's setting and the clock, so every rule
   below is tested without timers or an ic (host-reserve.ts runs them every minute and does what they say). What the
   reserve is, and who reads the file this writes: _shared/sandbox-contract/src/schemas/host-reserve.ts. */

const GIB = 1024 ** 3;

// The folder ic keeps its disk hints in, which every sandbox and runner on Windows reads at /run/intentic/host: the
// reserve's file goes beside them, and so does the compaction request wsl-maintenance.ps1 reads.
export const hostHintDir = (): string => join(homeDir(), ".intentic", "host");
export const COMPACT_REQUEST_FILE = "compact-requested";

// While the drive is under the reserve, ic clears what is nobody's data and trims the engine's disk this often.
export const ACT_AGAIN_MS = 10 * 60_000;
// After a runner is rejected, the next one waits this long: the first gives back what it can (its offload trees, the
// checkouts handed back, its inner Docker's unused data), and two clearings and trims bring that back onto the drive.
export const SETTLE_MS = 20 * 60_000;
// A rejection lifts only once the drive has stayed at the reserve plus a margin this long, one runner per stretch.
export const LIFT_AFTER_MS = 30 * 60_000;
// The engine's virtual disk is asked to be compacted (wsl-maintenance.ps1's quiet-hours pass) only for this much it
// holds on the drive and does not use, and only when it is not sparse: a sparse one gives it back on a trim.
const COMPACT_REQUEST_MIN_BYTES = 20 * GIB;

/** The margin over the reserve the drive must keep before a rejection lifts: a quarter of the reserve, 10 GiB at least. Pure. */
export const liftMarginBytes = (reserveBytes: number): number => Math.max(10 * GIB, reserveBytes / 4);

/** The owner's reserve in GiB (`diskReserveGb` in machine.json), or undefined for the default; nonsense reads as unset. Pure. */
export const reserveGbOf = (config: MachineConfig): number | undefined => {
    const gb = config.diskReserveGb;
    return gb === undefined || !Number.isFinite(gb) || gb < 0 ? undefined : gb;
};

/** The config with the reserve set as asked; the default is stored as the key's absence, as every switch here is. Pure. */
export const withReserveGb = (config: MachineConfig, gb: number | undefined): MachineConfig => {
    const { diskReserveGb: _was, ...rest } = config;
    return gb === undefined ? rest : { ...rest, diskReserveGb: gb };
};

export interface ReserveSaid {
    readonly amount: string;
    // Whose figure it is: the default, or the owner's.
    readonly how: string;
}

/** The reserve in words, for the owner's report: how much, and whose figure it is. Pure. */
export const reserveSaid = (gb: number | undefined, driveTotalBytes: number | undefined): ReserveSaid => {
    const fallback = `${DEFAULT_RESERVE_PERCENT}% of the drive, ${DEFAULT_RESERVE_MIN_GIB} GB at least`;
    if (driveTotalBytes !== undefined) {
        return { amount: sizeLabel(reserveBytesFor(driveTotalBytes, gb)), how: gb === undefined ? `the default: ${fallback}` : "your setting" };
    }
    return gb === undefined ? { amount: fallback, how: "the default" } : { amount: `${gb} GB`, how: "your setting" };
};

export const LEVELS = ["ok", "low", "critical", "full"] as const;
export type DiskLevel = (typeof LEVELS)[number];
export const rank = (level: DiskLevel): number => LEVELS.indexOf(level);
export const worse = (a: DiskLevel, b: DiskLevel): DiskLevel => (rank(a) >= rank(b) ? a : b);

const OwnerSchema = z.object({ kind: z.string(), id: z.string() });

// What `ic engine disk --json` answers. `state` is ic's word (measured, notOurs, stopped, unreadable), read as a string so
// a new one is still said.
const DiskAnswerSchema = z.object({
    // Whose disk: "intentic" or "dockerDesktop" (since 2026-12-05 ic reads Docker Desktop's too); absent from an older ic.
    engine: z.string().optional(),
    state: z.string(),
    reason: z.string().optional(),
    // The worse of the engine's own disk's level and the drive's under it.
    level: z.enum(LEVELS).optional(),
    // The engine's own disk's level by the guest's df alone (ic since 2026-12-08): the drive is the reserve's.
    diskLevel: z.enum(LEVELS).optional(),
    totalBytes: z.number().optional(),
    availableBytes: z.number().optional(),
    diskTotalBytes: z.number().optional(),
    diskAvailableBytes: z.number().optional(),
    // The guest's free blocks, root's share included: its used blocks are diskTotalBytes less these.
    freeBytes: z.number().optional(),
    host: z
        .object({
            drive: z.string().optional(),
            freeBytes: z.number().optional(),
            totalBytes: z.number().optional(),
            backingPath: z.string().optional(),
            // What the VHDX takes on the drive: its allocated clusters.
            backingBytes: z.number().optional(),
            sparse: z.boolean().optional(),
        })
        .optional(),
    limitedBy: z.enum(["drive", "disk"]).optional(),
    consumers: z.array(z.object({ what: z.string(), bytes: z.number(), owner: OwnerSchema.optional() })).optional(),
    // Each owner's total over everything measured (ic since 2026-12-08); `consumers` is only the biggest dozen.
    owners: z.array(OwnerSchema.extend({ bytes: z.number() })).optional(),
    consumersAt: z.number().optional(),
    consumersUnread: z.string().optional(),
    relieved: z.array(z.object({ what: z.string(), bytes: z.number() })).default([]),
    failed: z.array(z.object({ what: z.string(), reason: z.string() })).default([]),
    trim: z.object({ ok: z.boolean(), said: z.string().optional(), reason: z.string().optional() }).optional(),
});
export type DiskAnswer = z.infer<typeof DiskAnswerSchema>;

/** ic's answer: its last line that reads as one. Pure. */
export const diskAnswer = (output: string): DiskAnswer | undefined => lastJsonLine(output, DiskAnswerSchema);

/** The drive under the engine's disk against the reserve: what the file says, and what the keeper decides on. */
export interface DriveReading {
    // `C:\`, as ic names it.
    readonly drive: string;
    readonly totalBytes: number;
    readonly freeBytes: number;
    readonly reserveBytes: number;
    // What the engine's VHDX holds on the drive and does not use: a write there takes nothing more from the drive.
    readonly slackBytes: number;
    readonly roomBytes: number;
    // Whether the VHDX is sparse (a trim gives its freed blocks back); undefined from an ic that does not say.
    readonly sparse: boolean | undefined;
}

// Allocated on the drive less used inside (df's Used: the total less the free blocks, root's share included). Pure.
const slackOf = (answer: DiskAnswer): number => {
    const backing = answer.host?.backingBytes;
    const total = answer.diskTotalBytes;
    const free = answer.freeBytes ?? answer.diskAvailableBytes;
    return backing === undefined || total === undefined || free === undefined ? 0 : Math.max(0, backing - (total - free));
};

/**
 * The drive's reading against the owner's reserve, or undefined where ic read no drive (a Linux or macOS host, or a
 * Windows one whose VHDX it did not find). The room is the contract's, and never more than the engine's own disk still
 * takes, where a guest that is nearly full is the tighter limit. Pure.
 */
export const driveReadingOf = (answer: DiskAnswer | undefined, reserveGb: number | undefined): DriveReading | undefined => {
    const host = answer?.host;
    if (answer?.state !== "measured" || host?.drive === undefined || host.freeBytes === undefined || host.totalBytes === undefined || host.totalBytes <= 0) {
        return undefined;
    }
    const reserveBytes = Math.floor(reserveBytesFor(host.totalBytes, reserveGb));
    const slackBytes = slackOf(answer);
    const room = roomBytesFor({ driveFreeBytes: host.freeBytes, reserveBytes, slackBytes });
    return {
        drive: host.drive,
        totalBytes: Math.floor(host.totalBytes),
        freeBytes: Math.floor(host.freeBytes),
        reserveBytes,
        slackBytes: Math.floor(slackBytes),
        roomBytes: Math.floor(answer.diskAvailableBytes === undefined ? room : Math.min(room, Math.max(0, answer.diskAvailableBytes))),
        sparse: host.sparse,
    };
};

export const reserveBroken = (drive: DriveReading): boolean => drive.freeBytes < drive.reserveBytes;

/** What one runner sandbox takes on the engine's disk, by ic's last measurement. */
export interface RunnerUse {
    // `runner-<name>`, as `ic sandbox list` and HOST_SANDBOX_SLUG name it.
    readonly slug: string;
    readonly bytes: number;
}

const RUNNER_PREFIX = "runner-";

/**
 * Every sandbox's and runner's footprint, heaviest first, or undefined while nothing was measured: what each one's share
 * of the engine's disk is judged by (sandbox-contract schemas/host-reserve.ts diskShareOf). Grouped by owner id: ic names a
 * runner's volumes and container as kind `runner` and, before 2026-12-08, its images as kind `sandbox`, under one id. Pure.
 */
export const sandboxesOf = (answer: DiskAnswer | undefined): readonly RunnerUse[] | undefined => {
    if (answer?.consumersAt === undefined) {
        return undefined;
    }
    const owned =
        answer.owners !== undefined && answer.owners.length > 0
            ? answer.owners
            : (answer.consumers ?? []).flatMap((consumer) => (consumer.owner === undefined ? [] : [{ ...consumer.owner, bytes: consumer.bytes }]));
    const totals = new Map<string, number>();
    for (const owner of owned) {
        if (owner.kind !== "compose" && owner.id !== "") {
            totals.set(owner.id, (totals.get(owner.id) ?? 0) + owner.bytes);
        }
    }
    return [...totals]
        .map(([slug, bytes]) => ({ slug, bytes: Math.floor(bytes) }))
        .toSorted((a, b) => b.bytes - a.bytes || a.slug.localeCompare(b.slug));
};

/** The runners among them: only `runner-` slugs, since the owner's own sandboxes are never a runner's to give back. Pure. */
export const runnersOf = (answer: DiskAnswer | undefined): readonly RunnerUse[] | undefined =>
    sandboxesOf(answer)?.filter(({ slug }) => slug.startsWith(RUNNER_PREFIX) && slug.length > RUNNER_PREFIX.length);

/** What the reserve's keeper remembers between rounds. `rejected` outlives a restart through the file it writes. */
export interface ReserveState {
    // In the order they were rejected: the last is lifted first.
    rejected: HostReserveRejection[];
    rejectedAt: number;
    // When ic last cleared and trimmed for the reserve.
    actedAt: number;
    // Since when the drive has had the reserve plus the margin free; undefined while it has not.
    roomySince: number | undefined;
    // Whether the drive was under the reserve at the last reading, as told.
    broken: boolean;
    // Said once per stretch under the reserve: nothing left to reject, nothing measured to choose by, a compaction asked.
    exhaustedTold: boolean;
    unmeasuredTold: boolean;
    compactAsked: boolean;
    runners: readonly RunnerUse[] | undefined;
    // Every sandbox on the engine's disk by the same measurement, and that disk's size at the last reading.
    sandboxes: readonly RunnerUse[] | undefined;
    diskTotalBytes: number | undefined;
    measuredAt: number | undefined;
}

export const newReserveState = (): ReserveState => ({
    rejected: [],
    rejectedAt: Number.NEGATIVE_INFINITY,
    actedAt: Number.NEGATIVE_INFINITY,
    roomySince: undefined,
    broken: false,
    exhaustedTold: false,
    unmeasuredTold: false,
    compactAsked: false,
    runners: undefined,
    sandboxes: undefined,
    diskTotalBytes: undefined,
    measuredAt: undefined,
});

/** The rejections a previous run left in its file; nothing from a file that is missing or not one. Pure. */
export const restoredRejections = (text: string | undefined): HostReserveRejection[] =>
    text === undefined ? [] : [...(parseJsonWith(text, HostReserveSchema)?.rejected ?? [])];

/** The runners a previous run's file shared the room among; none from a file that is missing or not one. Pure. */
export const restoredRunning = (text: string | undefined): readonly string[] =>
    text === undefined ? [] : (parseJsonWith(text, HostReserveSchema)?.allocation?.slugs ?? []);

/** The state with a previous run's rejections back, the settle clock running from the latest of them. Pure. */
export const withRestored = (state: ReserveState, rejected: readonly HostReserveRejection[]): ReserveState => ({
    ...state,
    rejected: [...rejected],
    rejectedAt: rejected.reduce((latest, rejection) => Math.max(latest, rejection.since), state.rejectedAt),
});

/** Whether to clear and trim now: the drive under the reserve, and the last time a while ago. Pure. */
export const actDue = (state: ReserveState, drive: DriveReading, now: number): boolean => reserveBroken(drive) && now - state.actedAt >= ACT_AGAIN_MS;

export type RejectStep =
    | { readonly kind: "reject"; readonly runner: RunnerUse }
    // The last rejection is still giving back what it can.
    | { readonly kind: "settling" }
    // Nothing measured to choose by yet.
    | { readonly kind: "unmeasured" }
    // Every runner measured here is rejected already.
    | { readonly kind: "exhausted" }
    | { readonly kind: "none" };

/**
 * After a clearing and trim: whom to reject, if the drive is still under the reserve and the last rejection has had its
 * settle window. The heaviest runner not rejected yet, by ic's last measurement. Pure.
 */
export const rejectStep = (state: ReserveState, drive: DriveReading, now: number): RejectStep => {
    if (!reserveBroken(drive)) {
        return { kind: "none" };
    }
    if (now - state.rejectedAt < SETTLE_MS) {
        return { kind: "settling" };
    }
    if (state.runners === undefined) {
        return { kind: "unmeasured" };
    }
    const next = state.runners.find((runner) => runner.bytes > 0 && !state.rejected.some((rejection) => rejection.slug === runner.slug));
    return next === undefined ? { kind: "exhausted" } : { kind: "reject", runner: next };
};

export interface LiftStep {
    readonly roomySince: number | undefined;
    readonly lift: HostReserveRejection | undefined;
}

/**
 * The lift clock: a rejection lifts once the drive has kept the reserve plus the margin free for LIFT_AFTER_MS, the last
 * rejected first and one per window, so a drive that hovers at the line never lets the runners back in and out. Pure.
 */
export const liftStep = (
    state: ReserveState,
    drive: DriveReading,
    now: number,
): LiftStep => {
    if (drive.freeBytes < drive.reserveBytes + liftMarginBytes(drive.reserveBytes)) {
        return { roomySince: undefined, lift: undefined };
    }
    const since = state.roomySince ?? now;
    const lift = state.rejected.at(-1);
    return lift === undefined || now - since < LIFT_AFTER_MS ? { roomySince: since, lift: undefined } : { roomySince: now, lift };
};

/** Whether the engine's disk should be compacted: a VHDX that is not sparse holding a lot unused. Pure. */
export const compactWanted = (drive: DriveReading): boolean =>
    reserveBroken(drive) && drive.sparse === false && drive.slackBytes >= COMPACT_REQUEST_MIN_BYTES;

/** The file every runner on this host reads, and every sandbox its share of the disk. Pure. */
export const reserveFileOf = (drive: DriveReading, state: ReserveState, now: number, running: readonly string[]): HostReserve => {
    // All environments share one engine. Volume measurements can be days old and omit a new runner.
    const rejected = new Set(state.rejected.map((entry) => entry.slug));
    const slugs = [...new Set(running)].filter((slug) => slug.startsWith(RUNNER_PREFIX) && slug.length > RUNNER_PREFIX.length && !rejected.has(slug));
    const file: HostReserve = {
        v: 1,
        at: now,
        drive: drive.drive,
        driveTotalBytes: drive.totalBytes,
        driveFreeBytes: drive.freeBytes,
        reserveBytes: drive.reserveBytes,
        allocation: { poolBytes: drive.roomBytes, slugs },
        roomBytes: slugs.length === 0 ? 0 : Math.floor(drive.roomBytes / slugs.length),
        rejected: state.rejected,
    };
    if (state.runners !== undefined) {
        file.runners = [...state.runners];
    }
    if (state.sandboxes !== undefined && state.diskTotalBytes !== undefined) {
        file.sandboxes = [...state.sandboxes];
        file.diskTotalBytes = Math.floor(state.diskTotalBytes);
    }
    if (state.measuredAt !== undefined) {
        file.measuredAt = state.measuredAt;
    }
    return file;
};

// ---- the words ------------------------------------------------------------------------------------------------------

// `C:\` as a person reads it.
const driveText = (drive: string): string => (drive.endsWith("\\") ? drive : `${drive}\\`);

/** The runner as a person reads it: `runner omen`. Pure. */
export const runnerName = (slug: string): string => `runner ${slug.startsWith(RUNNER_PREFIX) ? slug.slice(RUNNER_PREFIX.length) : slug}`;

/** The drive short of its reserve, as the start of a sentence. Pure. */
export const underText = (drive: DriveReading): string =>
    `${driveText(drive.drive)} has ${sizeLabel(drive.freeBytes)} free of ${sizeLabel(drive.totalBytes)}, under the ${sizeLabel(drive.reserveBytes)} kept for this computer's owner and CI`;

/** Why a runner was rejected, as its parent's people read it in the file. Pure. */
export const rejectionReason = (drive: DriveReading, runner: RunnerUse): string =>
    `${underText(drive)}; this runner takes the most of the rest (${sizeLabel(runner.bytes)})`;

export const rejectedText = (runner: RunnerUse): string =>
    `Rejected ${runnerName(runner.slug)} (${sizeLabel(runner.bytes)} on the engine's disk): it takes no new work and gives back what it can until the drive has room again.`;

export const exhaustedText = (drive: DriveReading, biggest: string): string =>
    `No runner is left to reject: every one measured here is rejected already, so what fills the drive is the owner's or CI's${biggest === "" ? "" : ` (biggest on the engine's disk: ${biggest})`}. The CI keeper stops CI's runners if it falls to half the reserve.`;

export const UNMEASURED_TEXT = "What each runner takes is being measured; the heaviest is rejected once it is known.";

export const backText = (drive: DriveReading, state: ReserveState): string =>
    `${driveText(drive.drive)} back over its reserve: ${sizeLabel(drive.freeBytes)} free, ${sizeLabel(drive.reserveBytes)} kept.${
        state.rejected.length === 0
            ? ""
            : ` ${state.rejected.map((rejection) => runnerName(rejection.slug)).join(", ")} stay rejected until ${sizeLabel(drive.reserveBytes + liftMarginBytes(drive.reserveBytes))} has stayed free for ${LIFT_AFTER_MS / 60_000} min.`
    }`;

export const liftedText = (drive: DriveReading, rejection: HostReserveRejection): string =>
    `lifted ${runnerName(rejection.slug)}'s rejection: ${driveText(drive.drive)} has had at least ${sizeLabel(drive.reserveBytes + liftMarginBytes(drive.reserveBytes))} free (the reserve and a margin) for ${LIFT_AFTER_MS / 60_000} min, and has ${sizeLabel(drive.freeBytes)} now.`;

export const compactText = (drive: DriveReading, engine: string | undefined): string =>
    `${engine === "dockerDesktop" ? "Docker Desktop's" : "The engine's"} virtual disk takes ${sizeLabel(drive.slackBytes)} more on ${driveText(drive.drive)} than it uses and is not sparse, so only a compaction gives it back: asked wsl-maintenance.ps1's next quiet-hours pass for one where it is installed (else Optimize-VHD, or ic engine compact for the intentic engine).`;

/** The request's text for wsl-maintenance.ps1: when, and why, one line. Pure. */
export const compactRequestOf = (drive: DriveReading, now: number): string =>
    `${new Date(now).toISOString()} host reserve: ${underText(drive)}; the engine's disk holds ${sizeLabel(drive.slackBytes)} it does not use\n`;
