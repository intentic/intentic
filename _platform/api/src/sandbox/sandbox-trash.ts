import { hostedTier } from "@intentic/constants";
import type { HostedMachine, PrismaClient, SandboxTrash } from "@intentic/prisma";
import type { Logger } from "pino";
import type { Config } from "../config.js";
import { RECOVERY_WINDOW_MS } from "../durations.js";
import { isFlyGone, stopMachine, updateMachine } from "./hosted/fly/fly.js";
import { hostedProjectOf } from "./hosted/hosted-project.js";
import { hostedMachineConfig, withHostedSlot, type HostedProvisionArgs } from "./hosted/hosted.js";
import { shapeOfRow } from "./hosted/hosted-shape.js";
import { runningImageOf } from "./hosted/gate/state-gate.js";
import { dropHostedMachine } from "./hosted/hosted-usage.js";
import { lockHostedSandbox } from "./hosted/hosted-cleanup.js";
import { mintSandbox } from "./mint-sandbox.js";
import { hostedPlanEnabled } from "./hosted/plan/hosted-plan.js";
import { stripeGateway } from "./hosted/plan/hosted-plan-stripe.js";
import { decideRelease, nextSeatOf } from "./hosted/plan/plan-change.js";
import { carryOutPlanChange } from "./hosted/plan/plan-ledger.js";
import { purgeGoneShares } from "../share/share-lifecycle.js";

/* THE OWNER HAS NO SANDBOX IN THE TRASH BY THAT ID. */
export class TrashedSandboxGone extends Error {}

/* AN ORGANISATION HOLDS THE SANDBOX: it is not its owner's to delete, since one
 * restored from the trash comes back unbound, which would be a way out of every lock. An admin of the organisation
 * releases it first. */
export class SandboxHeldByOrganisation extends Error {
    constructor(organisation: string) {
        super(`${organisation} holds this sandbox; an admin of ${organisation} must release it before it can be deleted`);
        this.name = `SandboxHeldByOrganisation`;
    }
}

// Everything a restore needs to land on the same disk as the same machine; `flyImage` since the sandbox's `image` is its logo.
const machineSnapshot = (machine: HostedMachine) => ({
    appName: machine.appName,
    machineId: machine.machineId,
    volumeId: machine.volumeId,
    region: machine.region,
    flyImage: machine.image,
    baseImage: machine.baseImage,
    baseDigest: machine.baseDigest,
    environmentHash: machine.environmentHash,
    tier: machine.tier,
    cpuKind: machine.cpuKind,
    cpus: machine.cpus,
    memoryMb: machine.memoryMb,
    volumeGb: machine.volumeGb,
});

// The trash writes every provider column together, so a hosted row missing one is corruption, not an own-machine sandbox.
const trashedMachine = (row: SandboxTrash) => {
    const { appName, machineId, volumeId, region, tier, cpuKind, cpus, memoryMb, volumeGb } = row;
    if (
        appName === null ||
        machineId === null ||
        volumeId === null ||
        region === null ||
        tier === null ||
        cpuKind === null ||
        cpus === null ||
        memoryMb === null ||
        volumeGb === null
    ) {
        throw new Error(`trash row ${row.id} names a machine it did not record whole`);
    }
    return { appName, machineId, volumeId, region, tier: hostedTier(tier).id, shape: shapeOfRow({ cpuKind, cpus, memoryMb, volumeGb }) };
};

// Stopping is best-effort by design: a machine Fly no longer has is not an error, since the disk is what this
// protects and a machine that is already gone has nothing left to bill.
const stopForTrash = async (config: Config, logger: Logger, hosted: { appName: string; machineId: string }): Promise<void> => {
    await stopMachine(config.hosted.flyApiToken, hosted.appName, hosted.machineId).catch((error: unknown) => {
        if (!isFlyGone(error)) {
            logger.error({ err: error, app: hosted.appName }, `could not stop a deleted sandbox's machine; it is kept anyway`);
        }
    });
};

// Deletes a sandbox the way the route used to, except that the provider teardown is not scheduled: the machine is
// stopped so it stops costing anybody anything, and its app, volume and overlay are written down so a restore can
// come back onto the same disk.
export const trashSandbox = async (prisma: PrismaClient, config: Config, logger: Logger, sandboxId: string): Promise<{ readonly purgeAfter: Date }> => {
    const sandbox = await prisma.sandbox.findUniqueOrThrow({ where: { id: sandboxId }, include: { hosted: true } });
    const { hosted } = sandbox;
    const purgeAfter = new Date(Date.now() + RECOVERY_WINDOW_MS);
    await prisma.$transaction(async (tx) => {
        await lockHostedSandbox(tx, sandboxId);
        // Read under the row lock a bind takes too (org.routes.ts), so a bind that committed first is seen here, and one
        // still waiting finds the row gone.
        const held = await tx.sandbox.findUnique({ where: { id: sandboxId }, select: { orgId: true, org: { select: { name: true } } } });
        if (held !== null && held.orgId !== null) {
            throw new SandboxHeldByOrganisation(held.org?.name ?? `its organisation`);
        }
        if (hosted !== null) {
            await dropHostedMachine(tx, { ...hosted, ownerId: sandbox.ownerId });
        }
        await tx.sandboxTrash.create({
            data: {
                ownerId: sandbox.ownerId,
                name: sandbox.name,
                image: sandbox.image,
                color: sandbox.color,
                ...(hosted === null ? {} : machineSnapshot(hosted)),
                purgeAfter,
            },
        });
        // The app the dropped row named is now spoken for by the trash row above, which keeps the orphan reaper off it.
        await tx.sandbox.delete({ where: { id: sandboxId } });
    });
    // Its shared links went with the row; their ciphertext goes from the store now (share-lifecycle.ts).
    purgeGoneShares(prisma, config, logger);
    // Stopped once the row is gone, never before: a wake between a stop and the delete would restart it unbilled.
    if (hosted !== null) {
        await stopForTrash(config, logger, hosted);
        await endPlanOf(prisma, config, logger, sandbox.ownerId, hosted);
    }
    return { purgeAfter };
};

/* A DELETED SANDBOX'S PLAN ENDS WITH IT, at the renewal date: kept until then, since it was paid for, and billed no more
 * after. Best effort: a Stripe that would not answer leaves it as a plan no sandbox is on, which Billing shows the owner
 * with the same "end it" beside it. */
const endPlanOf = async (prisma: PrismaClient, config: Config, logger: Logger, ownerId: string, machine: HostedMachine): Promise<void> => {
    const tier = nextSeatOf(machine);
    if (tier === undefined || !hostedPlanEnabled(config)) {
        return;
    }
    await carryOutPlanChange(prisma, config, stripeGateway(config.hostedPlan), ownerId, undefined, (ledger) =>
        decideRelease(ledger.account, ledger.machines, tier),
    ).catch((error: Error) => logger.warn({ err: error, ownerId, tier }, `a deleted sandbox's plan could not be ended; Billing shows it as open`));
};

export interface TrashedSummary {
    readonly id: string;
    readonly name: string;
    readonly image: string | null;
    readonly deletedAt: Date;
    readonly purgeAfter: Date;
    /** Whether restoring brings a machine and its disk back, or only the sandbox's name and address. */
    readonly hosted: boolean;
}

export const listTrash = async (prisma: PrismaClient, ownerId: string): Promise<TrashedSummary[]> => {
    const rows = await prisma.sandboxTrash.findMany({
        where: { ownerId, purgeAfter: { gt: new Date() } },
        orderBy: { deletedAt: `desc` },
    });
    return rows.map((row) => ({
        id: row.id,
        name: row.name,
        image: row.image,
        deletedAt: row.deletedAt,
        purgeAfter: row.purgeAfter,
        hosted: row.appName !== null,
    }));
};

// Brings one back. The connect token died with the old row and is not recoverable, so a new sandbox identity is
// minted and pushed to the machine as a config replacement — which leaves a stopped machine stopped, so a restore
// costs no uptime and the ordinary wake path is what starts it.
export const restoreSandbox = async (prisma: PrismaClient, config: Config, ownerId: string, trashId: string) => {
    const row = await prisma.sandboxTrash.findUnique({ where: { id: trashId } });
    if (row === null || row.ownerId !== ownerId || row.purgeAfter <= new Date()) {
        throw new TrashedSandboxGone(`that sandbox is no longer recoverable`);
    }
    const { token, sandbox } = await mintSandbox(prisma, config, { name: row.name, ownerId });
    // Its logo and colour come back with it, so it is the sandbox its members knew by sight.
    if (row.image !== null || row.color !== null) {
        await prisma.sandbox.update({ where: { id: sandbox.id }, data: { image: row.image, color: row.color } });
    }
    if (row.appName === null) {
        await prisma.sandboxTrash.delete({ where: { id: trashId } });
        return { sandbox: { ...sandbox, image: row.image, color: row.color } };
    }
    try {
        const hosted = await reattachMachine(prisma, config, row, { sandboxId: sandbox.id, connectToken: token });
        await prisma.sandboxTrash.delete({ where: { id: trashId } });
        return { sandbox: { ...sandbox, hosted, image: row.image, color: row.color } };
    } catch (error) {
        // Refused by the owner's slots or by Fly: the row minted above has no machine, and a retry mints its own, so it
        // goes rather than staying in the owner's list. The trash still holds the app and its disk.
        await prisma.sandbox.deleteMany({ where: { id: sandbox.id } });
        throw error;
    }
};

// Puts the trashed machine under the identity just minted for it, stopped as it was.
const reattachMachine = async (
    prisma: PrismaClient,
    config: Config,
    row: SandboxTrash,
    identity: { readonly sandboxId: string; readonly connectToken: string },
): Promise<HostedMachine> => {
    const owner = await prisma.user.findUniqueOrThrow({ where: { id: row.ownerId }, select: { email: true } });
    // The machine as it was: the volume being reattached has a size of its own, and a new machine's shape would lie about it.
    const { shape, ...machine } = trashedMachine(row);
    const args: HostedProvisionArgs = {
        ...identity,
        ownerEmail: owner.email,
        region: machine.region,
        tier: machine.tier,
        // The folder a project's machine was made for, off the config the trashed machine still holds.
        project: await hostedProjectOf(config, machine),
    };
    // A stock machine comes back on the version it ran, pinned: a restore is not an update, so it has no stored
    // state to convert (gate/state-gate.ts). The next restart or wake heal moves it, under the gate. Read before the
    // row is written, so a machine Fly cannot describe fails the restore with no machine recorded.
    const stockImage = row.flyImage === null ? await runningImageOf(config, machine) : undefined;
    // Under the owner's slot count like any other machine row: a week in the trash is not a way past the plan.
    const hosted = await withHostedSlot(prisma, config, args, machine.appName, (tx) =>
        tx.hostedMachine.create({
            data: {
                sandboxId: identity.sandboxId,
                ...machine,
                image: row.flyImage,
                baseImage: row.baseImage,
                baseDigest: row.baseDigest,
                environmentHash: row.environmentHash,
                ...shape,
            },
        }),
    );
    await updateMachine(
        config.hosted.flyApiToken,
        machine.appName,
        machine.machineId,
        hostedMachineConfig(
            config,
            args,
            machine.appName,
            machine.volumeId,
            { image: row.flyImage, environmentHash: row.environmentHash },
            stockImage,
            shape,
        ),
    );
    return hosted;
};

// Hands every expired row's app to the cleanup queue and drops the row. Kept separate from the queue itself so the
// two windows stay legible: this one is the owner's week, the queue's is a teardown that should already have run.
export const sweepSandboxTrash = async (prisma: PrismaClient): Promise<{ purged: number }> => {
    const expired = await prisma.sandboxTrash.findMany({ where: { purgeAfter: { lte: new Date() } }, select: { id: true, appName: true } });
    for (const row of expired) {
        // one small write per expired row, once a day
        await prisma.$transaction(async (tx) => {
            if (row.appName !== null) {
                await tx.hostedCleanup.upsert({ where: { appName: row.appName }, create: { appName: row.appName }, update: {} });
            }
            await tx.sandboxTrash.delete({ where: { id: row.id } });
        });
    }
    return { purged: expired.length };
};
