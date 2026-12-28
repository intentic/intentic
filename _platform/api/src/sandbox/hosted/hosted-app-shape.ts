import type { PrismaClient } from "@intentic/prisma";
import type { Logger } from "pino";
import type { Config } from "../../config.js";
import { destroyMachine, FLY_META_PLATFORM, type FlyVolumeSummary, listMachines, listVolumes } from "./fly/fly.js";
import { withHostedAppLock } from "./hosted-app-lock.js";
import { hostedEnabled, hostedInstanceId } from "./hosted.js";

/* Daily, reconcile each HostedMachine app with its row: remove platform-stamped stray machines past grace, capped per pass.
 * Report unknown/foreign machines and all extra volumes without deleting them; a disk remains someone's data until proven otherwise.
 * A row whose machine mounts another disk is corrected to that disk: Fly moves a machine to another host by itself, and its volume gets
 * a new id there. The one it left is Fly's to delete, so a disk already being destroyed is not reported.
 * Skip builds, migrations and held locks; a missing row-named machine is reported for hosted-health to resolve before any cleanup. */

// A machine this young may be one a provision or an adoption is making right now, under its own lock.
const SHAPE_GRACE_MS = 30 * 60 * 1000;
// The destruction cap: a verdict gone wrong costs one pass's worth of machines, never a fleet's.
export const APP_SHAPE_DESTROYS_PER_PASS = 10;

/* WHAT ONE PASS FOUND, for the retention sweep's log line and the admin digest. Entries name `<app>/<machine or volume
 * id>`. A type, not an interface, so it is the plain record a sweep step logs. */
export type HostedShapeReport = {
    readonly apps: number;
    readonly destroyed: readonly string[];
    readonly deferred: readonly string[];
    readonly foreignMachines: readonly string[];
    readonly strayVolumes: readonly string[];
    // Rows corrected to the disk their machine mounts.
    readonly followedVolumes: readonly string[];
    readonly rowMachineMissing: readonly string[];
    // Apps left for the next pass: mid-change, locked, or not answered.
    readonly waiting: number;
};

interface ShapeRow {
    readonly appName: string;
    readonly machineId: string;
    readonly volumeId: string;
    readonly migratingId: string | null;
    readonly buildingId: string | null;
}

interface ShapeTally {
    readonly destroyed: string[];
    readonly deferred: string[];
    readonly foreignMachines: string[];
    readonly strayVolumes: string[];
    readonly followedVolumes: string[];
    readonly rowMachineMissing: string[];
}

/* THE DISK THIS ROW'S MACHINE HAS, and the row corrected when it names another. Only a disk the app holds and Fly is keeping is
 * followed. The write names what was read, so a row changed meanwhile is left for the next pass. */
const followDisk = async (
    prisma: PrismaClient,
    logger: Logger,
    row: ShapeRow,
    mounted: string | undefined,
    volumes: readonly FlyVolumeSummary[],
    tally: ShapeTally,
): Promise<string> => {
    if (mounted === undefined || mounted === row.volumeId || !volumes.some((volume) => volume.id === mounted && volume.dying !== true)) {
        return row.volumeId;
    }
    const { count } = await prisma.hostedMachine.updateMany({
        where: { appName: row.appName, machineId: row.machineId, volumeId: row.volumeId },
        data: { volumeId: mounted },
    });
    if (count > 0) {
        logger.info(
            { app: row.appName, machine: row.machineId, from: row.volumeId, to: mounted },
            `hosted app shape: the machine mounts another disk than its row named; the row follows it`,
        );
        tally.followedVolumes.push(`${row.appName}/${mounted}`);
    }
    return mounted;
};

// One app against its row, under the app's lock. Answers false when Fly would not list it.
const holdToShape = async (prisma: PrismaClient, config: Config, logger: Logger, row: ShapeRow, tally: ShapeTally, now: number): Promise<boolean> => {
    const { flyApiToken } = config.hosted;
    const [machines, volumes] = await Promise.all([listMachines(flyApiToken, row.appName), listVolumes(flyApiToken, row.appName)]);
    const instance = hostedInstanceId(config);
    const mounted = machines.find((machine) => machine.id === row.machineId)?.volumeId;
    const disk = await followDisk(prisma, logger, row, mounted, volumes, tally);
    tally.strayVolumes.push(...volumes.filter((volume) => volume.id !== disk && volume.dying !== true).map((volume) => `${row.appName}/${volume.id}`));
    const others = machines.filter((machine) => machine.id !== row.machineId);
    tally.foreignMachines.push(
        ...others.filter((machine) => machine.metadata[FLY_META_PLATFORM] !== instance).map((machine) => `${row.appName}/${machine.id}`),
    );
    if (!machines.some((machine) => machine.id === row.machineId)) {
        tally.rowMachineMissing.push(row.appName);
        return true;
    }
    const strays = others.filter(
        (machine) =>
            machine.metadata[FLY_META_PLATFORM] === instance &&
            machine.createdAt !== undefined &&
            now - machine.createdAt.getTime() >= SHAPE_GRACE_MS,
    );
    for (const stray of strays) {
        const name = `${row.appName}/${stray.id}`;
        if (tally.destroyed.length >= APP_SHAPE_DESTROYS_PER_PASS) {
            tally.deferred.push(name);
            continue;
        }
        logger.warn(
            { app: row.appName, machine: stray.id, state: stray.state },
            `hosted app shape: a machine of ours that its sandbox's row does not name; destroying it, its volume stays`,
        );
        // one at a time, and there is normally none
        await destroyMachine(flyApiToken, row.appName, stray.id, { force: true });
        tally.destroyed.push(name);
    }
    return true;
};

export const sweepHostedAppShapes = async (
    prisma: PrismaClient,
    config: Config,
    logger: Logger,
    now: () => number = Date.now,
): Promise<HostedShapeReport> => {
    const tally: ShapeTally = { destroyed: [], deferred: [], foreignMachines: [], strayVolumes: [], followedVolumes: [], rowMachineMissing: [] };
    if (!hostedEnabled(config)) {
        return { apps: 0, waiting: 0, ...tally };
    }
    const rows: ShapeRow[] = await prisma.hostedMachine.findMany({
        select: { appName: true, machineId: true, volumeId: true, migratingId: true, buildingId: true },
        orderBy: { appName: `asc` },
    });
    let waiting = 0;
    for (const row of rows) {
        if (row.migratingId !== null || row.buildingId !== null) {
            waiting += 1;
            continue;
        }
        // one app at a time, gentle on the provider
        const held = await withHostedAppLock(config, row.appName, false, () => holdToShape(prisma, config, logger, row, tally, now())).catch(
            (error: unknown) => {
                logger.warn(
                    { err: error, app: row.appName },
                    `hosted app shape: this app could not be read or held to its shape; asked again tomorrow`,
                );
                return false;
            },
        );
        if (held !== true) {
            waiting += 1;
        }
    }
    if (tally.deferred.length > 0) {
        logger.warn(
            { cap: APP_SHAPE_DESTROYS_PER_PASS, deferred: tally.deferred },
            `hosted app shape: more stray machines than one pass destroys; the rest go tomorrow`,
        );
    }
    if (tally.foreignMachines.length > 0 || tally.strayVolumes.length > 0) {
        logger.warn(
            { foreignMachines: tally.foreignMachines, strayVolumes: tally.strayVolumes },
            `hosted app shape: machines this platform did not make, or volumes no row names, in sandboxes' apps; left for an operator`,
        );
    }
    return { apps: rows.length, waiting, ...tally };
};
