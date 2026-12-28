import { pollFor, sleep as pause } from "@intentic/base/async";
import { type HostedShape, type HostedTierId, hostedShapeLine, hostedTier } from "@intentic/constants";
import type { HostedMigration, PrismaClient } from "@intentic/prisma";
import type { Logger } from "pino";
import type { Config } from "../../../config.js";
import { decryptSecret } from "../../../crypto.js";
import { MINUTE_MS } from "../../../durations.js";
import {
    createVolumeSnapshot,
    extendVolume,
    FlyError,
    isFlyCapacity,
    isFlySnapshotPending,
    listVolumeSnapshots,
    stopMachine,
    updateMachine,
} from "../fly/fly.js";
import { HostedAtCapacity, AT_CAPACITY_MESSAGE, noteProviderAtCapacity, providerWords } from "../hosted-capacity.js";
import { withHostedAppLock } from "../hosted-app-lock.js";
import { hostedProjectOf } from "../hosted-project.js";
import { hostedEnabled, hostedMachineConfig, type HostedProvisionArgs, startAfterUpdate } from "../hosted.js";
import { hostedShapeFor, sameShape, shapeOfRow } from "../hosted-shape.js";
import { openHostedStretch } from "../hosted-usage.js";
import { heldBy } from "../gate/state-gate.js";

/* Resize in place (same app, volume, host and region), growing the disk first if needed. Snapshot before any change and
 * retain it through a rollback. Never shrink disks on a downgrade: a Fly volume grows and never shrinks. */

// planned → snapshotting → applying → verifying → done, or off to failed/rolledBack. Anything but the last three is
// a run still in flight, which is what the sweep and the `migratingId` lock read.
export type MigrationState = "planned" | "snapshotting" | "applying" | "verifying" | "done" | "failed" | "rolledBack";

/* WHY A MIGRATION WAS NOT STARTED, in the words the route and the card show. Every code means nothing was spent. */
export type MigrationRefusal = "off" | "no-machine" | "busy" | "nothing-to-do" | "unknown-tier" | "capacity";

export class HostedMigrationRefused extends Error {
    readonly code: MigrationRefusal;

    constructor(code: MigrationRefusal, message: string) {
        super(message);
        this.code = code;
    }
}

// A snapshot Fly has scheduled but not finished; polled until it is `created`, because restoring from one that is
// still `running` restores nothing. Generous, since a big disk takes minutes.
const SNAPSHOT_DEADLINE_MS = 10 * MINUTE_MS;
const SNAPSHOT_POLL_MS = 5_000;

// Announce after the restart; past this a real person would already have written in.
const ANNOUNCE_DEADLINE_MS = 12 * MINUTE_MS;
const ANNOUNCE_POLL_MS = 5_000;

// A run whose process died leaves a row in flight and the machine locked. The sweep frees both past this.
const STUCK_AFTER_MS = 45 * MINUTE_MS;

/** Where a machine is going: the rung, which implies the shape. */
export interface MigrationTarget {
    readonly tier: HostedTierId;
}

interface MigrationPlan {
    readonly from: { readonly tier: HostedTierId; readonly shape: HostedShape };
    readonly to: { readonly tier: HostedTierId; readonly shape: HostedShape };
}

/** The machine as this module needs it: its identity on Fly, its shape, and the sandbox it belongs to. */
export interface MigratableMachine {
    readonly id: string;
    readonly sandboxId: string;
    readonly appName: string;
    readonly machineId: string;
    readonly volumeId: string;
    readonly region: string;
    readonly tier: string;
    readonly cpuKind: string;
    readonly cpus: number;
    readonly memoryMb: number;
    readonly volumeGb: number;
    readonly image: string | null;
    readonly environmentHash: string | null;
    readonly migratingId: string | null;
    readonly buildingId: string | null;
    readonly sandbox: { readonly ownerId: string; readonly token: string; readonly owner: { readonly email: string } };
}

/** What changing this machine to that rung involves. The disk takes the larger of what it has and what the rung asks for,
 * because it cannot shrink. */
export const planMigration = (config: Config, machine: MigratableMachine, target: MigrationTarget): MigrationPlan => {
    const from = { tier: hostedTier(machine.tier).id, shape: shapeOfRow(machine) };
    const rung = hostedShapeFor(config, target.tier);
    return { from, to: { tier: target.tier, shape: { ...rung, volumeGb: Math.max(from.shape.volumeGb, rung.volumeGb) } } };
};

// Whether a plan would change anything at all; an unchanged machine is refused rather than restarted for nothing.
const planChangesNothing = (plan: MigrationPlan): boolean => plan.from.tier === plan.to.tier && sameShape(plan.from.shape, plan.to.shape);

// The machine's identity at `tier`, and its project folder, read off the config it holds (../hosted-project.ts).
const provisionArgsOf = async (config: Config, machine: MigratableMachine, tier: HostedTierId): Promise<HostedProvisionArgs> => ({
    sandboxId: machine.sandboxId,
    connectToken: decryptSecret(config, machine.sandbox.token),
    ownerEmail: machine.sandbox.owner.email,
    region: machine.region,
    tier,
    project: await hostedProjectOf(config, machine),
});

/** How a wait passes the time; the suites hand in one that does not, so a poll loop cannot outlive a test. */
export type Sleep = (ms: number) => Promise<void>;

// How many looks a wait of `deadlineMs` gets: one now and one after each poll, so the waits add up to the deadline and
// the last look lands on it. A count rather than the clock, so a stubbed sleep cannot spin forever.
const looksWithin = (deadlineMs: number, pollMs: number): number => Math.ceil(deadlineMs / pollMs) + 1;

/* ASKS FOR THE PRE-FLIGHT SNAPSHOT, after any snapshot of this disk Fly is still taking: Fly takes one at a time and
 * refuses the next until it finishes (fly.ts isFlySnapshotPending), whether it is the daily one, an operator's, or the
 * one an earlier run asked for before it failed. Waiting and then taking a new one, rather than adopting that one,
 * keeps the snapshot what this run says it is: the disk as it was when the run began. Bounded like the waits below. */
const takeSnapshot = async (config: Config, appName: string, volumeId: string, sleep: Sleep): Promise<string> => {
    const taken = await pollFor(
        async () => {
            try {
                return (await createVolumeSnapshot(config.hosted.flyApiToken, appName, volumeId)).id;
            } catch (error) {
                // Only Fly's "one at a time" is waited out; any other refusal is the run's failure.
                if (error instanceof FlyError && isFlySnapshotPending(error)) {
                    return undefined;
                }
                throw error;
            }
        },
        { intervalMs: SNAPSHOT_POLL_MS, until: Infinity, maxProbes: looksWithin(SNAPSHOT_DEADLINE_MS, SNAPSHOT_POLL_MS), wait: sleep },
    );
    if (taken.kind === `found`) {
        return taken.value;
    }
    throw new Error(`Fly was still taking an earlier snapshot of this disk after ${SNAPSHOT_DEADLINE_MS / MINUTE_MS} minutes, and takes one at a time`);
};

/* WAITS FOR THE SNAPSHOT TO EXIST, not merely to be scheduled: a restore from one still running restores nothing.
 * Bounded by a count of looks rather than the clock, so a stubbed sleep cannot spin forever. */
const awaitSnapshot = async (config: Config, appName: string, volumeId: string, snapshotId: string, sleep: Sleep): Promise<void> => {
    const finished = await pollFor(
        async () => {
            const snapshots = await listVolumeSnapshots(config.hosted.flyApiToken, appName, volumeId);
            return snapshots.find((snapshot) => snapshot.id === snapshotId)?.status === `created` ? true : undefined;
        },
        { intervalMs: SNAPSHOT_POLL_MS, until: Infinity, maxProbes: looksWithin(SNAPSHOT_DEADLINE_MS, SNAPSHOT_POLL_MS), wait: sleep },
    );
    if (finished.kind !== `found`) {
        throw new Error(`the pre-flight snapshot ${snapshotId} was still not finished after ${SNAPSHOT_DEADLINE_MS / MINUTE_MS} minutes`);
    }
};

/**
 * Waits for the daemon to say it is up, which is the one signal that proves both halves at once: the machine booted
 * AND the workspace volume it booted onto is the workspace. `mark` is what `lastSeenAt` read before the restart, so a
 * stale announce from before cannot be mistaken for this one.
 */
const awaitAnnounce = async (prisma: PrismaClient, sandboxId: string, mark: Date | null, sleep: Sleep): Promise<void> => {
    const announced = await pollFor(
        async () => {
            const row = await prisma.sandbox.findUnique({ where: { id: sandboxId }, select: { lastSeenAt: true } });
            const seen = row?.lastSeenAt ?? null;
            return seen !== null && seen.getTime() !== (mark?.getTime() ?? 0) ? true : undefined;
        },
        { intervalMs: ANNOUNCE_POLL_MS, until: Infinity, maxProbes: looksWithin(ANNOUNCE_DEADLINE_MS, ANNOUNCE_POLL_MS), wait: sleep },
    );
    if (announced.kind !== `found`) {
        throw new Error(`the sandbox did not announce itself within ${ANNOUNCE_DEADLINE_MS / MINUTE_MS} minutes of the machine being changed`);
    }
};

const setState = async (prisma: PrismaClient, id: string, state: MigrationState, data: Record<string, unknown> = {}): Promise<void> => {
    await prisma.hostedMigration.update({ where: { id }, data: { state, ...data } });
};

/* CLAIMS THE MACHINE AND WRITES THE ROW, atomically: `migratingId` is the lock, so two callers cannot both start one. */
const openMigration = async (
    prisma: PrismaClient,
    machine: MigratableMachine,
    plan: MigrationPlan,
    requestedBy: string,
): Promise<HostedMigration> =>
    prisma.$transaction(async (tx) => {
        const fresh = await tx.hostedMachine.findUniqueOrThrow({ where: { id: machine.id }, select: { migratingId: true, buildingId: true } });
        if (fresh.migratingId !== null) {
            throw new HostedMigrationRefused(`busy`, `this sandbox's machine is already being changed; wait for that to finish`);
        }
        if (fresh.buildingId !== null) {
            throw new HostedMigrationRefused(`busy`, `this sandbox is building its environment; wait for that to finish`);
        }
        const row = await tx.hostedMigration.create({
            data: {
                hostedMachineId: machine.id,
                sandboxId: machine.sandboxId,
                kind: `resize`,
                fromTier: plan.from.tier,
                toTier: plan.to.tier,
                fromCpuKind: plan.from.shape.cpuKind,
                fromCpus: plan.from.shape.cpus,
                fromMemoryMb: plan.from.shape.memoryMb,
                fromVolumeGb: plan.from.shape.volumeGb,
                toCpuKind: plan.to.shape.cpuKind,
                toCpus: plan.to.shape.cpus,
                toMemoryMb: plan.to.shape.memoryMb,
                toVolumeGb: plan.to.shape.volumeGb,
                requestedBy,
            },
        });
        await tx.hostedMachine.update({ where: { id: machine.id }, data: { migratingId: row.id } });
        return row;
    });

/* THE SHAPE AND RUNG THE MACHINE ROW NOW CARRIES. */
const commitMigration = async (prisma: PrismaClient, machineRowId: string, migrationId: string, plan: MigrationPlan): Promise<void> => {
    await prisma.$transaction([
        prisma.hostedMachine.update({ where: { id: machineRowId }, data: { tier: plan.to.tier, ...plan.to.shape, migratingId: null } }),
        prisma.hostedMigration.update({ where: { id: migrationId }, data: { state: `done`, finishedAt: new Date() } }),
    ]);
};

const closeFailed = async (prisma: PrismaClient, machineRowId: string, migrationId: string, state: MigrationState, error: unknown): Promise<void> => {
    await prisma.$transaction([
        prisma.hostedMachine.update({ where: { id: machineRowId }, data: { migratingId: null } }),
        prisma.hostedMigration.update({
            where: { id: migrationId },
            data: { state, finishedAt: new Date(), error: error instanceof Error ? error.message : `the migration failed` },
        }),
    ]);
};

/* A MACHINE THIS RUN STARTED IS METERED FROM ITS START, as a wake's is (hosted-changes.ts openStretchOrStop): the
 * stretch the row still holds is charged and a new one opened. A machine the run woke from sleep (a downgrade waits for
 * that) otherwise ran unbilled until it stopped itself, and out of the meter's sight, which stops only machines with an
 * open stretch for spent hours or a suspension (hosted-meter.ts). A row gone mid-run leaves nothing to bill, so the
 * machine is stopped again. */
const meterStart = async (prisma: PrismaClient, config: Config, logger: Logger, machine: MigratableMachine): Promise<void> => {
    let opened: boolean;
    try {
        opened = await openHostedStretch(prisma, { id: machine.id, sandboxId: machine.sandboxId, ownerId: machine.sandbox.ownerId });
    } catch (error) {
        // Never the run's failure: a resize that worked is not undone for its meter.
        logger.error(
            { err: error, app: machine.appName },
            `hosted migrate: the started machine's stretch could not be opened; it runs unmetered until it stops`,
        );
        return;
    }
    if (opened) {
        return;
    }
    await stopMachine(config.hosted.flyApiToken, machine.appName, machine.machineId).catch((error) =>
        logger.error({ err: error, app: machine.appName }, `hosted migrate: a machine started after its row was deleted could not be stopped`),
    );
};

// Puts `side` of the plan's guest on the machine, around the version and the project it holds, running and metered.
const replaceGuest = async (
    prisma: PrismaClient,
    config: Config,
    logger: Logger,
    machine: MigratableMachine,
    side: MigrationPlan["from" | "to"],
): Promise<void> => {
    const args = await provisionArgsOf(config, machine, side.tier);
    const overlay = { image: machine.image, environmentHash: machine.environmentHash };
    await updateMachine(
        config.hosted.flyApiToken,
        machine.appName,
        machine.machineId,
        hostedMachineConfig(config, args, machine.appName, machine.volumeId, overlay, undefined, side.shape),
    );
    await startAfterUpdate(config, machine);
    await meterStart(prisma, config, logger, machine);
};

/* GROWS THE DISK AND REPLACES THE GUEST, then starts and waits to be told it came up. Same volume throughout. */
const applyResize = async (
    prisma: PrismaClient,
    config: Config,
    logger: Logger,
    machine: MigratableMachine,
    plan: MigrationPlan,
    sleep: Sleep,
): Promise<void> => {
    if (plan.to.shape.volumeGb > plan.from.shape.volumeGb) {
        await extendVolume(config.hosted.flyApiToken, machine.appName, machine.volumeId, plan.to.shape.volumeGb);
    }
    const mark = (await prisma.sandbox.findUnique({ where: { id: machine.sandboxId }, select: { lastSeenAt: true } }))?.lastSeenAt ?? null;
    await replaceGuest(prisma, config, logger, machine, plan.to);
    await awaitAnnounce(prisma, machine.sandboxId, mark, sleep);
};

/**
 * Runs one migration start to finish, and undoes it on any failure. Throws
 * HostedMigrationRefused where nothing was spent, and the underlying error where something was and has been undone.
 */
export const migrateHosted = async (
    prisma: PrismaClient,
    config: Config,
    logger: Logger,
    machine: MigratableMachine,
    target: MigrationTarget,
    requestedBy: string,
    sleep: Sleep = pause,
): Promise<HostedMigration> => {
    if (!hostedEnabled(config)) {
        throw new HostedMigrationRefused(`off`, `this platform does not run hosted machines`);
    }
    const plan = planMigration(config, machine, target);
    if (planChangesNothing(plan)) {
        throw new HostedMigrationRefused(`nothing-to-do`, `this sandbox is already on ${hostedShapeLine(plan.to.shape)}`);
    }
    const row = await openMigration(prisma, machine, plan, requestedBy);
    const locked = await withHostedAppLock(config, machine.appName, true, async () => {
        // Whether anything about the machine has actually been changed yet. A run that fails while still taking its
        // snapshot has nothing to undo, and restarting the machine to "put it back" would be the only harm done.
        let applied = false;
        // The version a stock machine runs, pinned for everything below: a resize changes what the
        // sandbox runs on, never which version, so it has no stored state to convert (gate/state-gate.ts). An
        // overlay machine names its own image already. The disk is the one it mounts: the row's id is behind once Fly has
        // moved the machine (hosted-app-shape.ts), and a snapshot of the old one would guard nothing.
        let pinned = machine;
        try {
            const held = await heldBy(config, machine);
            pinned = { ...machine, image: machine.image ?? held.image, volumeId: held.volumeId ?? machine.volumeId };
            // Before anything: the disk as it is now, recoverable even after a rollback has put the machine back.
            await setState(prisma, row.id, `snapshotting`);
            const snapshotId = await takeSnapshot(config, machine.appName, pinned.volumeId, sleep);
            await awaitSnapshot(config, machine.appName, pinned.volumeId, snapshotId, sleep);
            await setState(prisma, row.id, `applying`, { snapshotId });

            applied = true;
            await applyResize(prisma, config, logger, pinned, plan, sleep);
            await setState(prisma, row.id, `verifying`);
            await commitMigration(prisma, machine.id, row.id, plan);
            logger.info({ app: machine.appName, from: plan.from.tier, to: plan.to.tier }, `hosted migrate: resized in place`);
            return prisma.hostedMigration.findUniqueOrThrow({ where: { id: row.id } });
        } catch (error) {
            if (isFlyCapacity(error)) {
                noteProviderAtCapacity(machine.region, providerWords(error));
            }
            const undone =
                applied &&
                // The disk keeps whatever size it was grown to: a smaller guest on a bigger disk is a working machine.
                (await replaceGuest(prisma, config, logger, pinned, plan.from).then(
                    () => true,
                    (failure: unknown) => {
                        logger.error({ err: failure, app: machine.appName }, `hosted migrate: putting the machine back failed; it needs a person`);
                        return false;
                    },
                ));
            // `rolledBack` means something was changed and put back; `failed` means nothing was changed at all.
            await closeFailed(prisma, machine.id, row.id, undone ? `rolledBack` : `failed`, error);
            logger.error({ err: error, app: machine.appName, undone }, `hosted migrate: failed`);
            throw isFlyCapacity(error) ? new HostedAtCapacity(AT_CAPACITY_MESSAGE) : error;
        }
    });
    // withHostedAppLock answers undefined only when asked not to wait; this call waits.
    return locked as HostedMigration;
};

/** Frees a machine a dead run left locked. Never finishes the work: this cannot know where it got to. */
export const sweepHostedMigrations = async (prisma: PrismaClient, config: Config, logger: Logger, now: Date = new Date()): Promise<number> => {
    if (!hostedEnabled(config)) {
        return 0;
    }
    const stuck = await prisma.hostedMigration.findMany({
        where: { state: { notIn: [`done`, `failed`, `rolledBack`] }, startedAt: { lt: new Date(now.getTime() - STUCK_AFTER_MS) } },
        include: { machine: { select: { id: true, appName: true } } },
    });
    for (const row of stuck) {
        logger.error(
            { migration: row.id, app: row.machine.appName, state: row.state, startedAt: row.startedAt },
            `hosted migrate: a run stopped without finishing; freeing the machine`,
        );
        await closeFailed(prisma, row.machine.id, row.id, `failed`, new Error(`the run stopped in "${row.state}" and was collected`));
    }
    return stuck.length;
};
