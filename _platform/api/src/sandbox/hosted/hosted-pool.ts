import { setTimeout as delay } from "node:timers/promises";
import { FREE_TIER } from "@intentic/constants";
import type { PrismaClient } from "@intentic/prisma";
import { sandboxIdFromToken } from "@intentic/sandbox-contract/tunnel-ids";
import { flyMachineConfig } from "@intentic/sandbox-run/fly";
import type { Logger } from "pino";
import type { Config } from "../../config.js";
import { encryptSecret } from "../../crypto.js";
import { JOB_HOSTED_POOL, runExclusive } from "../../jobs-lock.js";
import { mintConnectToken } from "../mint-sandbox.js";
import { createApp, createMachine, createVolume, deleteApp, flyWarmRole, FlyError, getMachine, isFlyCapacity, waitStopped } from "./fly/fly.js";
import { withHostedAppLock } from "./hosted-app-lock.js";
import { cleanupApp } from "./hosted-cleanup.js";
import { hostedCapacity, noteProviderAtCapacity, providerWords } from "./hosted-capacity.js";
import { digestIn, resolveHostedImage } from "./build/hosted-image.js";
import { hostedEnabled, hostedInstanceId } from "./hosted.js";
import { hostedShapeFor, volumeOptions } from "./hosted-shape.js";

// The warm pool's whole lifecycle except the claim (hosted.ts, since a claim's product is a HostedMachine). A pool
// machine's one boot is the daemon's prewarm (`SANDBOX_PREWARM=1`): real image, real entrypoint, no identity, so
// the image is on the host and the volume holds a converged workspace before it stops. Identity lives in the row only (a connect token
// minted at build; its digest names the app), and a later claim adopts it. Reconcile: builds to target per region,
// verifies standing stock still exists on Fly (a row is a claim, not proof), replaces stock on a superseded image, collects
// crashed claims, drains everything when off.
//
// STOCK ON A SUPERSEDED IMAGE STANDS IN UNTIL ITS REPLACEMENT IS READY. (2027-01-01) Every release destroyed the whole
// stock first and only then began to build, and several releases go out a day, so whoever arrived in those minutes waited
// 80 to 200 seconds for a machine built to order, where a warm one takes ten. A machine one release old is a better first
// minute than none: the claim takes one when nothing newer is ready (hosted.ts), and it updates itself like any sandbox.

// The one env var beyond the run contract's own: the daemon's prewarm switch; a clean exit stops the machine.
const PREWARM_ENV: readonly (readonly [string, string])[] = [[`SANDBOX_PREWARM`, `1`]];

// A build stuck `building` this long (pull + prewarm boot normally take minutes) is torn down and rebuilt.
const BUILD_TIMEOUT_MS = 30 * 60 * 1000;
// A `claimed` row this old crashed between winning the row and committing the hand-off.
const CLAIM_TIMEOUT_MS = 15 * 60 * 1000;
const TICK_MS = 5 * 60 * 1000;
// How soon a pass that found another one at work asks again: what it was asked for may be news to that one.
const BUSY_RETRY_MS = 3_000;
// The least between a look at a machine still building and the next, and the wait where Fly will not say.
const LOOK_AGAIN_MS = 2_000;
const UNSAID_MS = 15_000;

// A machine as Fly is asked about it.
export interface PoolMachineRef {
    readonly appName: string;
    readonly machineId: string;
}

// Builds one pool machine: app, volume, then a machine whose boot is the prewarm, stamped `building`. The reconcile
// flips it `ready` once Fly reports the boot stopped; a failed build deletes the app.
const buildPoolMachine = async (prisma: PrismaClient, config: Config, logger: Logger, region: string, image: string): Promise<PoolMachineRef> => {
    const { flyApiToken, flyOrg } = config.hosted;
    // Stock is the free rung's shape and nothing else: a paid arrival is built to order (hosted.ts's claim guard).
    const { volumeGb, ...guest } = hostedShapeFor(config, FREE_TIER.id);
    // Identity first, since the app is named after it; same derivation as a built-to-order app's.
    const token = mintConnectToken();
    const appName = `${config.hosted.appPrefix}-${sandboxIdFromToken(token) ?? ``}`;
    let built = ``;
    await withHostedAppLock(config, appName, true, async () => {
        await prisma.hostedCleanup.create({ data: { appName } });
        try {
            await createApp(flyApiToken, flyOrg, appName);
            const { volumeId } = await createVolume(flyApiToken, appName, region, volumeGb, volumeOptions(config, { ...guest, volumeGb }));
            // Stamped as warm from birth (so no other deployment reads it as litter) and named like an owned app; nothing
            // routes to it.
            const warm = {
                ...flyMachineConfig({ name: appName, image, baseImage: image, guest, volumeId, env: PREWARM_ENV }),
                metadata: flyWarmRole(hostedInstanceId(config)),
            };
            const { machineId } = await createMachine(flyApiToken, appName, { name: appName, region, config: warm });
            await prisma.$transaction([
                prisma.hostedPoolMachine.create({
                    data: { appName, machineId, volumeId, region, image, state: `building`, token: encryptSecret(config, token) },
                }),
                prisma.hostedCleanup.deleteMany({ where: { appName } }),
            ]);
            built = machineId;
            logger.info({ app: appName, region }, `hosted pool: building a warm machine`);
        } catch (error) {
            await cleanupApp(prisma, config, appName).catch((cleanupError: unknown) =>
                logger.warn({ err: cleanupError, app: appName }, `hosted pool: cleanup after failed build failed; durable retry pending`),
            );
            throw error;
        }
    });
    return { appName, machineId: built };
};

// Tears down row and app together, app first: a row with no app is harmless (read as gone next tick), while an app with
// no row is reaper food anyway.
const destroyPoolMachine = async (prisma: PrismaClient, config: Config, row: { id: string; appName: string }): Promise<void> => {
    await deleteApp(config.hosted.flyApiToken, row.appName);
    await prisma.hostedPoolMachine.delete({ where: { id: row.id } });
};

// What Fly says about a standing pool row: a `ready` row used to be trusted forever, so a vanished machine stayed in
// the pool as stock that doesn't exist (and, being oldest, was handed out first). Three verdicts:
// - warm: claimable now (a suspended machine starts just as fast)
// - dead: Fly says it doesn't exist, or failed/destroyed; the slot is worth more empty
// - wait: no verdict yet (mid-transition or unreachable); never spent as gone
type PoolHealth = "warm" | "dead" | "wait";

const WARM_STATES = new Set([`stopped`, `suspended`]);
const DEAD_STATES = new Set([`failed`, `destroyed`]);

const poolMachineHealth = async (config: Config, row: { appName: string; machineId: string }): Promise<PoolHealth> => {
    try {
        const { state } = await getMachine(config.hosted.flyApiToken, row.appName, row.machineId);
        return WARM_STATES.has(state) ? `warm` : DEAD_STATES.has(state) ? `dead` : `wait`;
    } catch (error) {
        // A 404 covers both halves of gone (machine or whole app); any other failure is the provider, not the machine.
        return error instanceof FlyError && error.status === 404 ? `dead` : `wait`;
    }
};

// Restocks to target per region, in whatever room is left after teardowns above freed slots. Stops at the ceiling:
// stock is an accelerator, not worth taking the last machine an arrival needs.
const refillStock = async (
    prisma: PrismaClient,
    config: Config,
    logger: Logger,
    { live, standIns }: { readonly live: Map<string, { id: string; appName: string }[]>; readonly standIns: Map<string, { id: string; appName: string }[]> },
    target: number,
    // The digest the pool is being stocked against, resolved once per tick by the caller.
    image: string,
): Promise<PoolMachineRef[]> => {
    const capacity = await hostedCapacity(prisma, config);
    let { headroom } = capacity;
    // At our own ceiling a replacement takes the room of the machine it replaces, which then goes first; a provider with
    // no machine to give would only cost the one that stands.
    let trades = capacity.reason !== `provider`;
    const started: PoolMachineRef[] = [];
    // Both regions hold their own stock (residency); one knob sizes both, deduped for a single-region setup.
    for (const region of new Set([config.hosted.region, config.hosted.regionEu].filter((entry) => entry !== ``))) {
        const stock = live.get(region) ?? [];
        for (const surplus of stock.slice(target)) {
            await destroyPoolMachine(prisma, config, surplus).catch((error: unknown) =>
                logger.error({ err: error, app: surplus.appName }, `hosted pool: shrinking failed; retried next tick`),
            );
        }
        const older = [...(standIns.get(region) ?? [])];
        for (let missing = stock.length; missing < target; missing += 1) {
            const given = headroom <= 0 && trades ? older.shift() : undefined;
            if (given !== undefined) {
                headroom += await destroyPoolMachine(prisma, config, given).then(
                    () => 1,
                    (error: unknown) => {
                        logger.error({ err: error, app: given.appName }, `hosted pool: replacing a machine on a superseded image failed`);
                        return 0;
                    },
                );
            }
            if (headroom <= 0) {
                logger.warn(
                    { region, want: target, have: stock.length },
                    `hosted pool: no room on the provider for warm stock; what is left is being kept for people`,
                );
                break;
            }
            headroom -= 1;
            // A capacity refusal ends the whole tick: the allowance is the org's, so every region meets the same wall.
            const refusal = await buildPoolMachine(prisma, config, logger, region, image).then(
                (machine) => {
                    started.push(machine);
                    return undefined;
                },
                (error: unknown) => {
                    logger.error({ err: error, region }, `hosted pool: build failed; retried next tick`);
                    return isFlyCapacity(error) ? providerWords(error) : undefined;
                },
            );
            if (refusal !== undefined) {
                noteProviderAtCapacity(region, refusal);
                headroom = 0;
                trades = false;
            }
        }
    }
    return started;
};

// A tag that could not be resolved this tick says nothing about a machine pinned to a digest: tag and digest never
// compare equal, so reading that as drift destroyed the whole stock on every failed registry lookup.
const drifted = (held: string, stock: string): boolean =>
    held !== stock && !(digestIn(stock) === undefined && digestIn(held) !== undefined);

const byRegion = <T extends { readonly region: string }>(rows: readonly T[]): Map<string, T[]> => Map.groupBy(rows, (row) => row.region);

// One reconcile pass, sequential and per-row: the pool is small, Fly is rate-limited, and a half-succeeded tick
// converges on the next one. Answers the machines it left building.
export const reconcileHostedPool = async (prisma: PrismaClient, config: Config, logger: Logger): Promise<readonly PoolMachineRef[]> => {
    const all = await prisma.hostedPoolMachine.findMany({ orderBy: { createdAt: `asc` } });
    const now = Date.now();
    // Claimed rows come first: a fresh one is untouched; a stale one is dropped if adopted, destroyed whole if not.
    const rows: typeof all = [];
    for (const row of all) {
        if (row.state !== `claimed`) {
            rows.push(row);
            continue;
        }
        if (now - row.updatedAt.getTime() <= CLAIM_TIMEOUT_MS) {
            continue;
        }
        const adopted = await prisma.hostedMachine.findUnique({ where: { appName: row.appName } });
        await (adopted !== null ? prisma.hostedPoolMachine.delete({ where: { id: row.id } }) : destroyPoolMachine(prisma, config, row)).catch(
            (error: unknown) => logger.error({ err: error, app: row.appName }, `hosted pool: collecting a crashed claim failed`),
        );
    }
    // Off, or the lane is: drain everything left after the claim pass, since none of the stock is ever somebody's.
    const target = hostedEnabled(config) ? config.hosted.poolSize : 0;
    if (target === 0) {
        for (const row of rows) {
            // sequential teardown, gentle on the API
            await destroyPoolMachine(prisma, config, row).catch((error: unknown) =>
                logger.error({ err: error, app: row.appName }, `hosted pool: drain failed; retried next tick`),
            );
        }
        return [];
    }
    /* THE DIGEST THE TAG NAMES RIGHT NOW, which is what makes the drift check below a real one. It used. */
    const stockImage = await resolveHostedImage(config, logger);
    const live: typeof all = [];
    const standIns: typeof all = [];
    const ready: typeof all = [];
    for (const row of rows) {
        const superseded = drifted(row.image, stockImage);
        // One still building on an image nobody is stocked against would only be replaced once it is done.
        if (superseded && row.state === `building`) {
            await destroyPoolMachine(prisma, config, row).catch((error: unknown) =>
                logger.error({ err: error, app: row.appName }, `hosted pool: replacing a drifted machine failed`),
            );
            continue;
        }
        // one small read per standing row, every pass
        const health = await poolMachineHealth(config, row);
        // Only a `building` row can be stuck this way; a `ready` one waits on nothing, so its age says nothing. Checked
        // after the health: a pulled rootfs is the point, so a late finish banks it rather than paying twice.
        const stuck = health !== `warm` && row.state === `building` && now - row.createdAt.getTime() > BUILD_TIMEOUT_MS;
        if (health === `dead` || stuck) {
            await destroyPoolMachine(prisma, config, row).catch((error: unknown) =>
                logger.error({ err: error, app: row.appName, state: row.state }, `hosted pool: replacing a machine that is gone failed`),
            );
            continue;
        }
        if (superseded) {
            standIns.push(row);
            continue;
        }
        live.push(row);
        if (health !== `warm`) {
            continue;
        }
        if (row.state === `building`) {
            await prisma.hostedPoolMachine.update({ where: { id: row.id }, data: { state: `ready` } });
            logger.info({ app: row.appName, region: row.region }, `hosted pool: machine ready`);
        }
        ready.push(row);
    }
    // A region's stand-ins go once as many machines on today's image are ready as it should hold.
    const readyIn = byRegion(ready);
    const standing: typeof all = [];
    for (const row of standIns) {
        if ((readyIn.get(row.region)?.length ?? 0) < target) {
            standing.push(row);
            continue;
        }
        await destroyPoolMachine(prisma, config, row).catch((error: unknown) =>
            logger.error({ err: error, app: row.appName }, `hosted pool: replacing a drifted machine failed`),
        );
    }
    const started = await refillStock(prisma, config, logger, { live: byRegion(live), standIns: byRegion(standing) }, target, stockImage);
    return [...live.filter((row) => !ready.includes(row)), ...started];
};

/* THE PASSES BETWEEN THE TICKS. A claim asks for one the moment it takes a machine, so the replacement is building while the
 * taker's own is still handed over. (2027-01-01) That replacement then stood finished for three to four minutes until the
 * next tick saw it: Fly's log of two had them stopped 50 and 109 seconds after they were begun, and claimable after 294 and
 * 298. So Fly is asked to say when a building machine has stopped, and the pass that makes it claimable follows at once. */
// The watch over what is building: one a process, each pass's replacing the last one's.
let watch = 0;
// A pass owed because another one was at work.
let owed: ReturnType<typeof setTimeout> | undefined;

const oneStopped = async (config: Config, building: readonly PoolMachineRef[]): Promise<void> => {
    const stopped = building.map((machine) =>
        // What Fly will not say, the pass after a pause reads for itself.
        waitStopped(config.hosted.flyApiToken, machine.appName, machine.machineId).catch(() => delay(UNSAID_MS, undefined, { ref: false })),
    );
    await Promise.all([Promise.race(stopped), delay(LOOK_AGAIN_MS, undefined, { ref: false })]);
};

// One locked, error-swallowed reconcile: the interval's tick, a claim's, or the one a machine that finished building asks
// for. Fire-and-forget.
export const kickHostedPool = (prisma: PrismaClient, config: Config, logger: Logger): void => {
    const again = (): void => kickHostedPool(prisma, config, logger);
    const pass = async (): Promise<void> => {
        let building: readonly PoolMachineRef[] | undefined;
        await runExclusive(config, JOB_HOSTED_POOL, async () => {
            building = await reconcileHostedPool(prisma, config, logger);
        });
        if (building === undefined) {
            clearTimeout(owed);
            owed = setTimeout(again, BUSY_RETRY_MS);
            owed.unref();
            return;
        }
        watch += 1;
        const mine = watch;
        if (building.length > 0) {
            await oneStopped(config, building);
            if (mine === watch) {
                again();
            }
        }
    };
    void pass().catch((error: unknown) => logger.error({ err: error }, `hosted pool reconcile failed`));
};

// Boot wiring (main.ts): reconciles now and every five minutes, one replica at a time, even with the pool off - that's
// what drains it instead of stranding it.
export const startHostedPool = (prisma: PrismaClient, config: Config, logger: Logger): void => {
    kickHostedPool(prisma, config, logger);
    setInterval(() => kickHostedPool(prisma, config, logger), TICK_MS);
};
