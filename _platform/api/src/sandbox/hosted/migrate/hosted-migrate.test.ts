import { FREE_TIER, hostedTier, WORKSPACE_ROOT } from "@intentic/constants";
import type { PrismaClient } from "@intentic/prisma";
import type { Logger } from "pino";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { type Config, configSchema } from "../../../config.js";
import { installFakeFly } from "@intentic/testing/fly-fake";
import { fakeHostedAppLock, testIngressConfig } from "../../../testing.js";
import { ENV_PROJECT_DIR } from "../hosted-project.js";
import { HostedMigrationRefused, type MigratableMachine, migrateHosted, planMigration, type Sleep, sweepHostedMigrations } from "./hosted-migrate.js";

jest.doMock(`../hosted-app-lock.js`, () => ({ withHostedAppLock: fakeHostedAppLock }));

/* A migration is the one operation that can lose somebody's work, so the cases are about ordering: the snapshot comes before
 * anything else, and every failure leaves the machine as it was. */

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as unknown as Logger;
const noSleep: Sleep = async () => undefined;

const STANDARD = hostedTier(`standard`);
const MAX = hostedTier(`max`);

const config = (over: Record<string, unknown> = {}): Config =>
    configSchema.parse({
        database: { url: `postgres://test` },
        betterAuth: { secret: `test` },
        secrets: { key: `` },
        webOrigin: `https://app.test`,
        ingress: testIngressConfig,
        hosted: { flyApiToken: `fly`, flyOrg: `org`, region: `iad`, regionEu: `arn`, snapshotRetentionDays: 7, ...over },
    });

const machine = (over: Partial<MigratableMachine> = {}): MigratableMachine => ({
    id: `h1`,
    sandboxId: `s1`,
    appName: `intentic-sbx-abc`,
    machineId: `m1`,
    volumeId: `vol_1`,
    region: `iad`,
    tier: FREE_TIER.id,
    cpuKind: FREE_TIER.cpuKind,
    cpus: FREE_TIER.cpus,
    memoryMb: FREE_TIER.memoryMb,
    volumeGb: FREE_TIER.volumeGb,
    image: null,
    environmentHash: null,
    migratingId: null,
    buildingId: null,
    sandbox: { ownerId: `u1`, token: `t0k3n`, owner: { email: `owner@example.test` } },
    ...over,
});

interface MigrationRow {
    id: string;
    state: string;
    snapshotId: string | null;
    error: string | null;
    finishedAt: Date | null;
    [key: string]: unknown;
}

// Enough Prisma for one machine and its migrations: the row the lock lives on, the migration rows, the sandbox's
// `lastSeenAt`, which is the announce the verification waits for, and the meter's stretch on the row (`wokeAt`) with
// the minutes it charges (`charged`).
const BEFORE = new Date(`2026-09-20T09:00:00Z`);
const AFTER = new Date(`2026-09-20T10:00:00Z`);

const fakePrisma = (seed: { machine?: MigratableMachine; announces?: boolean; wokeAt?: Date | null } = {}) => {
    const row = seed.machine ?? machine();
    const state = { ...row, wokeAt: seed.wokeAt ?? null } as Record<string, unknown>;
    const migrations: MigrationRow[] = [];
    const charged: { minutes: number }[] = [];
    // The FIRST read is the mark the verification takes before the restart, so it always answers the old stamp; every
    // read after it is a poll, and answers the new one once the daemon is meant to have checked in.
    const announces = seed.announces !== false;
    let reads = 0;
    let next = 0;
    const prisma = {
        $transaction: async (work: unknown) =>
            Array.isArray(work) ? Promise.all(work as Promise<unknown>[]) : (work as (tx: unknown) => Promise<unknown>)(prisma),
        $queryRaw: async () => [],
        hostedMachine: {
            findUniqueOrThrow: async () => ({ ...state }),
            findUnique: async () => ({ ...state }),
            update: async ({ data }: { data: Record<string, unknown> }) => Object.assign(state, data),
        },
        hostedPlan: { findUnique: async () => null },
        hostedUsage: {
            upsert: async ({ create }: { create: { minutes: number } }) => {
                charged.push({ minutes: create.minutes });
                return create;
            },
        },
        hostedMigration: {
            create: async ({ data }: { data: Record<string, unknown> }) => {
                next += 1;
                const created: MigrationRow = {
                    id: `mig${next}`,
                    state: `planned`,
                    snapshotId: null,
                    error: null,
                    finishedAt: null,
                    ...data,
                };
                migrations.push(created);
                return created;
            },
            update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
                const found = migrations.find((entry) => entry.id === where.id);
                return Object.assign(found as MigrationRow, data);
            },
            findUniqueOrThrow: async ({ where }: { where: { id: string } }) => migrations.find((entry) => entry.id === where.id),
            findMany: async () => migrations,
        },
        sandbox: {
            findUnique: async () => {
                reads += 1;
                return { lastSeenAt: announces && reads > 1 ? AFTER : BEFORE };
            },
        },
    };
    return { prisma: prisma as unknown as PrismaClient, migrations, state, charged };
};

/** The id of the only snapshot the fake holds, which is the one the run under test just took. */
const takenSnapshot = (fly: ReturnType<typeof stubFly>): string => [...fly.snapshots.keys()][0] ?? ``;

/* Fly is the shared in-memory one (@intentic/testing/fly-fake), seeded with this machine's app, volume and machine
 * under the ids the row names. */
// What the seeded machine's config names, a tag, and the digest it resolved to when it last started (the fake's
// `image_ref` is `sha256:<machine id>`): a resize keeps that digest, never whatever the tag names today.
const RUNNING_TAG = `ghcr.io/intentic/sandbox:stable`;
const RUNNING = `ghcr.io/intentic/sandbox@sha256:m1`;

const stubFly = (snapshotNeverFinishes = false) => {
    const fly = installFakeFly((name, value) => stubGlobal(name, value), { faults: { snapshotNeverFinishes } });
    const seeded = machine();
    fly.apps.add(seeded.appName);
    fly.volumes.set(seeded.volumeId, {
        id: seeded.volumeId,
        app: seeded.appName,
        region: seeded.region,
        sizeGb: seeded.volumeGb,
        state: `created`,
        usedBytes: 2 * 1024 ** 3,
    });
    fly.machines.set(seeded.machineId, {
        id: seeded.machineId,
        app: seeded.appName,
        region: seeded.region,
        state: `started`,
        config: { image: RUNNING_TAG },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
    });
    return fly;
};

const seededMachine = (fly: ReturnType<typeof stubFly>) => {
    const held = fly.machines.get(`m1`);
    if (held === undefined) {
        throw new Error(`the fake holds no machine m1`);
    }
    return held;
};

const RESIZE = { tier: `standard` } as const;
const migrate = (prisma: PrismaClient, sleep = noSleep) => migrateHosted(prisma, config(), logger, machine(), RESIZE, `owner@example.test`, sleep);

afterEach(() => {
    unstubAllGlobals();
});

// Fly volumes grow and never shrink, which makes a downgrade a restart instead of a file-level copy.
it(`keeps the larger disk of the two, so going down a rung never asks for a smaller one`, () => {
    const big = machine({ tier: MAX.id, cpus: MAX.cpus, memoryMb: MAX.memoryMb, volumeGb: MAX.volumeGb });
    const down = planMigration(config(), big, { tier: FREE_TIER.id });
    expect(down.to.shape).toEqual({ cpuKind: FREE_TIER.cpuKind, cpus: FREE_TIER.cpus, memoryMb: FREE_TIER.memoryMb, volumeGb: MAX.volumeGb });
});

describe(`resizing where the machine stands`, () => {
    it(`snapshots, grows the disk, replaces the guest, waits to be told it is up, then records the new machine`, async () => {
        const fly = stubFly();
        const { prisma, migrations, state } = fakePrisma();
        const result = await migrate(prisma);

        expect(result.state).toBe(`done`);
        // The snapshot is taken before the disk or the guest is touched: it is the only thing that survives a rollback.
        expect(fly.indexOf(`POST`, `/snapshots`)).toBeLessThan(fly.indexOf(`PUT`, `/extend`));
        expect(fly.indexOf(`PUT`, `/extend`)).toBeLessThan(fly.indexOf(`POST`, `/machines/m1`));
        expect(fly.called(`PUT`, `/extend`)[0]?.body).toEqual({ size_gb: STANDARD.volumeGb });
        const replaced = fly.called(`POST`, `/machines/m1`)[0]?.body as {
            config: { guest: Record<string, unknown>; image: string };
        };
        expect(replaced.config.guest).toEqual({ cpu_kind: STANDARD.cpuKind, cpus: STANDARD.cpus, memory_mb: STANDARD.memoryMb });
        // The version it ran, pinned: a resize changes the guest, never which build reads the volume.
        expect(replaced.config.image).toBe(RUNNING);
        expect(state).toMatchObject({ tier: STANDARD.id, cpus: STANDARD.cpus, memoryMb: STANDARD.memoryMb, volumeGb: STANDARD.volumeGb });
        // The lock the row holds is released, and the migration remembers the disk it saved first.
        expect(state[`migratingId`]).toBeNull();
        expect(migrations[0]).toMatchObject({
            kind: `resize`,
            state: `done`,
            snapshotId: takenSnapshot(fly),
            fromTier: FREE_TIER.id,
            toTier: STANDARD.id,
        });
    });

    // Fly moved the machine since its row was written: the snapshot and the growth belong to the disk it mounts now.
    it(`snapshots, grows and keeps the disk the machine mounts, not the one its row still names`, async () => {
        const fly = stubFly();
        const [disk] = fly.volumes.values();
        fly.volumes.set(`vol_moved`, { ...disk!, id: `vol_moved` });
        seededMachine(fly).config = { image: RUNNING_TAG, mounts: [{ volume: `vol_moved`, path: `/data` }] };
        await migrate(fakePrisma().prisma);

        const touched = fly.calls.filter((call) => /\/volumes\/[^/]+\//u.test(call.path)).map((call) => /\/volumes\/([^/]+)/u.exec(call.path)?.[1]);
        expect(new Set(touched)).toEqual(new Set([`vol_moved`]));
        expect(fly.called(`PUT`, `/extend`)).toHaveLength(1);
        expect(seededMachine(fly).config).toMatchObject({ mounts: [{ volume: `vol_moved`, path: `/data` }] });
    });

    it(`puts the old guest back and says so when the sandbox never announces itself`, async () => {
        const fly = stubFly();
        const { prisma, migrations, state } = fakePrisma({ announces: false });
        await expect(migrate(prisma)).rejects.toThrow(/did not announce itself/u);

        // Two config replacements: the one that failed and the one that undid it, the second carrying the old guest.
        const replacements = fly.called(`POST`, `/machines/m1`);
        expect(replacements).toHaveLength(2);
        const undone = replacements[1] as { body: { config: { guest: Record<string, unknown>; image: string } } };
        expect(undone.body.config.image).toBe(RUNNING);
        expect(undone.body.config.guest).toEqual({
            cpu_kind: FREE_TIER.cpuKind,
            cpus: FREE_TIER.cpus,
            memory_mb: FREE_TIER.memoryMb,
        });
        expect(migrations[0]).toMatchObject({ state: `rolledBack`, snapshotId: takenSnapshot(fly) });
        expect(migrations[0]?.error).toMatch(/did not announce itself/u);
        // The machine row is exactly as it was, and free again for another attempt.
        expect(state).toMatchObject({ tier: FREE_TIER.id, cpus: FREE_TIER.cpus, migratingId: null });
    });

    // Nothing is spent before the snapshot exists, which is what makes this failure cost the owner nothing at all.
    it(`stops before touching a sleeping machine when the snapshot never finishes`, async () => {
        const fly = stubFly(true);
        seededMachine(fly).state = `stopped`;
        const { prisma, migrations, state } = fakePrisma();
        await expect(migrate(prisma)).rejects.toThrow(/pre-flight snapshot .+ was still not finished/u);
        expect(fly.called(`PUT`, `/extend`)).toEqual([]);
        expect(fly.called(`POST`, `/machines/m1`)).toEqual([]);
        // `failed`, not `rolledBack`: nothing was changed, so nothing was put back, started or metered.
        expect(seededMachine(fly).state).toBe(`stopped`);
        expect(state[`wokeAt`]).toBeNull();
        expect(migrations[0]?.state).toBe(`failed`);
    });

    /* FLY TAKES ONE SNAPSHOT OF A DISK AT A TIME, and an earlier one still being taken (the daily one, an operator's, or
     * the one a failed run asked for, which is how every press after the first failed on 2026-10-01) is waited out:
     * the run then takes its own, so the disk it saved is the disk as it was when this run began. */
    const pendingSnapshot = (fly: ReturnType<typeof stubFly>) => {
        const earlier = { id: `vs_earlier`, volumeId: machine().volumeId, status: `running`, createdAt: BEFORE.toISOString(), sizeBytes: 0 };
        fly.snapshots.set(earlier.id, earlier);
        return earlier;
    };

    it(`waits out a snapshot Fly is still taking of the disk, then takes its own before touching anything`, async () => {
        const fly = stubFly();
        const earlier = pendingSnapshot(fly);
        const { prisma, migrations } = fakePrisma();
        // Time passing is where Fly finishes the earlier one.
        const passes = async (): Promise<void> => {
            earlier.status = `created`;
        };
        const result = await migrate(prisma, passes);

        expect(result.state).toBe(`done`);
        // Refused once while the earlier one ran, taken once it had finished; both before the disk is grown.
        expect(fly.called(`POST`, `/snapshots`)).toHaveLength(2);
        expect(fly.calls.findLastIndex((call) => call.method === `POST` && call.path.endsWith(`/snapshots`))).toBeLessThan(
            fly.indexOf(`PUT`, `/extend`),
        );
        const own = [...fly.snapshots.keys()].filter((id) => id !== earlier.id);
        expect(own).toHaveLength(1);
        expect(migrations[0]).toMatchObject({ state: `done`, snapshotId: own[0] });
    });

    it(`changes nothing, and says why, when Fly is still taking the earlier snapshot ten minutes on`, async () => {
        const fly = stubFly();
        pendingSnapshot(fly);
        const { prisma, migrations } = fakePrisma();
        let slept = 0;
        const counted = async (ms: number): Promise<void> => {
            slept += ms;
        };
        await expect(migrate(prisma, counted)).rejects.toThrow(
            `Fly was still taking an earlier snapshot of this disk after 10 minutes, and takes one at a time`,
        );
        expect(slept).toBe(10 * 60_000);
        expect(fly.called(`PUT`, `/extend`)).toEqual([]);
        expect(fly.called(`POST`, `/machines/m1`)).toEqual([]);
        expect(migrations[0]?.state).toBe(`failed`);
    });
});

it(`keeps a project's folder through a resize`, async () => {
    const folder = `${WORKSPACE_ROOT}/my-app`;
    const fly = stubFly();
    seededMachine(fly).config = { image: RUNNING_TAG, env: { [ENV_PROJECT_DIR]: folder } };
    await migrate(fakePrisma().prisma);
    expect(seededMachine(fly).config).toMatchObject({ env: { [ENV_PROJECT_DIR]: folder } });
});

/* A MACHINE A MIGRATION STARTS IS METERED FROM ITS START, as a wake's is. A downgrade waits for its machine to sleep and
 * then starts it to prove the new shape comes up: that machine used to run unbilled until it stopped itself, and out of
 * sight of the meter's stop for spent hours or a suspension, which reads only machines with an open stretch. */
describe(`the meter on a machine a resize starts`, () => {
    it(`opens a stretch when the machine was asleep`, async () => {
        const fly = stubFly();
        seededMachine(fly).state = `stopped`;
        const { prisma, state } = fakePrisma();
        await migrate(prisma);
        expect(seededMachine(fly).state).toBe(`started`);
        expect(state[`wokeAt`]).toBeInstanceOf(Date);
    });

    it(`charges the stretch a running machine had and opens the next, so none of it is lost`, async () => {
        stubFly();
        const wokeAt = new Date(Date.now() - 30 * 60_000);
        const { prisma, state, charged } = fakePrisma({ wokeAt });
        await migrate(prisma);
        expect(charged).toEqual([{ minutes: 30 }]);
        expect(Number(state[`wokeAt`])).toBeGreaterThan(wokeAt.getTime());
    });
});

it.each([
    [`a second one while the first is running`, { migratingId: `mig0` }, RESIZE, `fly`, /already being changed/u],
    [`one while an environment build is running`, { buildingId: `b1` }, RESIZE, `fly`, /building its environment/u],
    [`a change to the machine it already is`, {}, { tier: FREE_TIER.id }, `fly`, /already on/u],
    [`any on a platform that runs no machines`, {}, RESIZE, ``, /does not run hosted machines/u],
])(`refuses %s before spending anything`, async (_, row, target, flyApiToken, message) => {
    const fly = stubFly();
    const { prisma } = fakePrisma({ machine: machine(row) });
    const refused = await migrateHosted(prisma, config({ flyApiToken }), logger, machine(), target, `x`, noSleep).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(HostedMigrationRefused);
    expect(refused).toMatchObject({ message: expect.stringMatching(message) });
    expect(fly.calls).toEqual([]);
});

it(`frees the machine a run that died left locked`, async () => {
    const { prisma, migrations, state } = fakePrisma({ machine: machine({ migratingId: `mig9` }) });
    const dead = { id: `mig9`, state: `verifying`, startedAt: BEFORE, machine: { id: `h1`, appName: `intentic-sbx-abc` } };
    migrations.push({ ...dead, snapshotId: null, error: null, finishedAt: null });
    expect(await sweepHostedMigrations(prisma, config(), logger)).toBe(1);
    expect(state[`migratingId`]).toBeNull();
    expect(migrations[0]).toMatchObject({ state: `failed`, finishedAt: expect.any(Date), error: expect.stringContaining(`verifying`) });
});
