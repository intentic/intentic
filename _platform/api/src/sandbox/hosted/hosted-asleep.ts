import { hostedTier } from "@intentic/constants";
import type { Prisma, PrismaClient } from "@intentic/prisma";
import type { Logger } from "pino";
import { problemsStanding } from "../../admin/operator-problems.js";
import type { Config } from "../../config.js";
import { decryptSecret } from "../../crypto.js";
import { DAY_MS, HOUR_MS, MINUTE_MS } from "../../durations.js";
import { JOB_HOSTED_ASLEEP, runExclusive } from "../../jobs-lock.js";
import { resolveHostedImage } from "./build/hosted-image.js";
import { getMachine, isFlyGone } from "./fly/fly.js";
import { HostedImageKept, HostedImageSilent, HostedMachineBusy } from "./gate/state-gate.js";
import { hostedEnabled, updateAsleepHosted } from "./hosted.js";

/* A SANDBOX IS UPDATED WHILE IT SLEEPS (2027-01-01). A cloud sandbox takes a release by itself once it is awake and quiet,
 * and a free one is awake only while somebody works in it, so it fell asleep on the version it had: of 54 machines, 25
 * different versions ran, some three weeks old, and a person who came back met bugs fixed long ago. Now every machine that
 * has slept an hour is moved onto today's image once a day, through the same gate as a restart: the new version's planner
 * reads the sandbox's disk, says whether its files convert and whether its owner lets updates in by themselves, and the
 * machine is left asleep on it, ON TRIAL. The next wake judges it and puts the old version back if it does not come up.
 *
 * It costs the owner no hours: none is counted for a start the platform makes for itself, and a machine whose last stretch is
 * still open is left until the meter has closed it, since the minutes of a look would be read into it. It costs the platform
 * a minute or so of the machine a day, most of that the image's download.
 *
 * What it leaves alone: a machine on an overlay of its own (a rebuild moves those), one that is being moved or built, one its
 * own alarm wakes within the quarter hour, and a suspended owner's. */

const ASLEEP_FOR_MS = HOUR_MS;
const LOOK_EVERY_MS = DAY_MS;
const ALARM_CLEAR_MS = 15 * MINUTE_MS;

const SELECTED = {
    id: true,
    sandboxId: true,
    appName: true,
    machineId: true,
    volumeId: true,
    region: true,
    tier: true,
    cpuKind: true,
    cpus: true,
    memoryMb: true,
    volumeGb: true,
    skippedDigest: true,
    asleepUpdateOpen: true,
    sandbox: { select: { token: true, owner: { select: { email: true } } } },
} as const satisfies Prisma.HostedMachineSelect;
type Sleeper = Prisma.HostedMachineGetPayload<{ select: typeof SELECTED }>;

// What the rows say may be looked at now; whether it sleeps is Fly's to say.
const dueAt = (now: Date): Prisma.HostedMachineWhereInput => ({
    image: null,
    buildingId: null,
    migratingId: null,
    strandedAt: null,
    wokeAt: null,
    OR: [{ asleepUpdateOpen: true }, { asleepUpdateAt: null }, { asleepUpdateAt: { lte: new Date(now.getTime() - LOOK_EVERY_MS) } }],
    sandbox: {
        removedAt: null,
        owner: { hostedSuspendedAt: null },
        OR: [{ scheduledWakeAt: null }, { scheduledWakeAt: { gt: new Date(now.getTime() + ALARM_CLEAR_MS) } }],
    },
});

const asleepLongEnough = async (config: Config, machine: Sleeper, now: Date): Promise<boolean> => {
    const { state, updatedAt } = await getMachine(config.hosted.flyApiToken, machine.appName, machine.machineId);
    return state === `stopped` && (updatedAt === undefined || now.getTime() - updatedAt.getTime() >= ASLEEP_FOR_MS);
};

/* A SLEEPER THAT CANNOT TAKE THE NEW VERSION, for the operators: its next look closes it, or says it again. The log named it
 * alone at first, and a deploy takes the log with it, so nobody could tell why three of the first 54 had stayed behind. */
const tellFault = (prisma: PrismaClient, appName: string, fault: string | undefined, now: Date): Promise<void> =>
    problemsStanding(
        prisma,
        `hosted-asleep:${appName}`,
        fault === undefined
            ? []
            : [{ key: `kept`, severity: `warning`, title: `A sleeping cloud sandbox cannot take the new version`, subject: `Sleeping sandbox`, state: `stuck on its old version`, detail: `${appName} stays on the version it had: ${fault}. It is asked again in a day.` }],
        now.getTime(),
    );

// `silent`: today's image cannot say whether its owner lets it in, which is so on every machine.
export type AsleepOutcome = "updated" | "current" | "kept" | "silent" | "awake" | "failed";

/* ONE MACHINE'S LOOK. The row says it is open before anything is touched and closed once it ends, so a look an API restart cut
 * short is taken up first by the next pass rather than left on the gate's probe until somebody wakes it. */
const lookAt = async (prisma: PrismaClient, config: Config, logger: Logger, machine: Sleeper, now: Date): Promise<AsleepOutcome> => {
    const resume = machine.asleepUpdateOpen;
    let outcome: AsleepOutcome;
    let fault: string | undefined;
    try {
        if (!resume && !(await asleepLongEnough(config, machine, now))) {
            return `awake`;
        }
        await prisma.hostedMachine.update({ where: { id: machine.id }, data: { asleepUpdateOpen: true } });
        outcome = await updateAsleepHosted(
            config,
            { sandboxId: machine.sandboxId, connectToken: decryptSecret(config, machine.sandbox.token), ownerEmail: machine.sandbox.owner.email.toLowerCase(), region: machine.region, tier: hostedTier(machine.tier).id },
            machine,
            { resume, logger, record: { prisma, hostedMachineId: machine.id, sandboxId: machine.sandboxId } },
        );
    } catch (error) {
        if (error instanceof HostedMachineBusy) {
            outcome = `awake`;
        } else if (error instanceof HostedImageSilent) {
            outcome = `silent`;
        } else if (error instanceof HostedImageKept) {
            logger.info({ app: machine.appName, reason: error.message }, `hosted asleep: the machine keeps its version`);
            outcome = `kept`;
            fault = error.fault;
        } else if (isFlyGone(error)) {
            // Nothing to come back to; the health watch says which row has no machine.
            outcome = `failed`;
        } else {
            // It may have stopped with the machine on the gate's probe, so the look stays open and the next pass ends it.
            logger.warn({ err: error, app: machine.appName }, `hosted asleep: looking at the machine failed; taken up again next pass`);
            return `failed`;
        }
    }
    // Somebody at it, or an image that cannot answer, is no look at all: the next pass, or the next image, asks again.
    const looked = outcome !== `awake` && outcome !== `silent`;
    await prisma.hostedMachine.update({ where: { id: machine.id }, data: { asleepUpdateOpen: false, ...(looked ? { asleepUpdateAt: now } : {}) } });
    if (looked) {
        await tellFault(prisma, machine.appName, fault, now);
    }
    return outcome;
};

// The image that could not answer, by the first machine it was asked on: the rest are spared two downloads each until
// `:stable` names another. Lost with the process, which costs one machine one more look.
let silentImage: string | undefined;

// Every machine that is due, one at a time: looks cut short first, then whoever was here last, who is likeliest to be back.
// Each is read again at its turn, since a pass over the fleet takes longer than people stay away.
export const sweepHostedAsleep = async (prisma: PrismaClient, config: Config, logger: Logger, clock: () => Date = () => new Date()): Promise<Readonly<Record<AsleepOutcome, number>>> => {
    const counts: Record<AsleepOutcome, number> = { updated: 0, current: 0, kept: 0, silent: 0, awake: 0, failed: 0 };
    const due = await prisma.hostedMachine.findMany({
        where: dueAt(clock()),
        select: { id: true, appName: true },
        orderBy: [{ asleepUpdateOpen: `desc` }, { sandbox: { personSeenAt: { sort: `desc`, nulls: `last` } } }],
    });
    for (const { id, appName } of due) {
        const now = clock();
        // sequential sweep, gentle on Fly
        const machine = await prisma.hostedMachine.findFirst({ where: { id, ...dueAt(now) }, select: SELECTED });
        const today = await resolveHostedImage(config, logger);
        if (machine === null || (silentImage === today && !machine.asleepUpdateOpen)) {
            continue;
        }
        const outcome = await lookAt(prisma, config, logger, machine, now).catch((error: unknown): AsleepOutcome => {
            logger.error({ err: error, app: appName }, `hosted asleep: the machine could not be looked at; asked again next pass`);
            return `failed`;
        });
        counts[outcome] += 1;
        if (outcome === `silent`) {
            silentImage = today;
            logger.info({ image: today }, `hosted asleep: today's image does not say whether it may go in unasked; waiting for the next one`);
        }
    }
    return counts;
};

// Boot wiring (main.ts): a pass holds the job's lock for as long as it takes, so a tick during one does nothing.
export const startHostedAsleepUpdates = (prisma: PrismaClient, config: Config, logger: Logger): void => {
    if (!hostedEnabled(config) || config.hosted.asleepUpdateMinutes === 0) {
        return;
    }
    const tick = (): void => {
        void runExclusive(config, JOB_HOSTED_ASLEEP, async () => {
            const counts = await sweepHostedAsleep(prisma, config, logger);
            if (counts.updated + counts.kept + counts.failed > 0) {
                logger.info({ ...counts }, `hosted asleep: looked at the machines that were due`);
            }
        }).catch((error: unknown) => logger.error({ err: error }, `hosted asleep: the pass failed`));
    };
    tick();
    // allow(product-polling): what is waited for is that a machine has slept an hour and a day has passed, and neither happens as an event here.
    setInterval(tick, config.hosted.asleepUpdateMinutes * MINUTE_MS);
};
