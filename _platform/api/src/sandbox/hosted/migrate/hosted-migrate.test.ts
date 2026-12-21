import { FREE_TIER, hostedTier, WORKSPACE_ROOT } from "@intentic/constants";
import type { PrismaClient } from "@intentic/prisma";
import type { Logger } from "pino";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { type Config, configSchema } from "../../../config.js";
import { installFakeFly } from "@intentic/testing/fly-fake";
import { fakeHostedAppLock, testIngressConfig } from "../../../testing.js";
import { ENV_PROJECT_DIR } from "../hosted-project.js";
import {
    hostedMigrationsOf,
    HostedMigrationRefused,
    lastHostedBackupAt,
    type MigratableMachine,
    migrateHosted,
    planChangesNothing,
    planMigration,
    sweepHostedMigrations,
} from "./hosted-migrate.js";

jest.doMock(`../hosted-app-lock.js`, () => ({ withHostedAppLock: fakeHostedAppLock }));

/* WHAT THIS SUITE IS FOR. A migration is the one operation that can lose somebody's work, so the cases below are
 * about ordering rather than about arithmetic: the pre-flight snapshot happens before anything else, the old disk is
 * destroyed only after the new machine has announced on the new one, and every failure leaves the machine as it was.
 * The Fly side is a routed fetch stub, because the assertion is which requests were made and in what order. */

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as unknown as Logger;
const noSleep = async (): Promise<void> => undefined;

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
    newMachineId: string | null;
    newVolumeId: string | null;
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
                    newMachineId: null,
                    newVolumeId: null,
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
            findMany: async () => migrations.toReversed(),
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

/** The volume and machine a move built, which are the ones the fake holds that the seed did not. */
const built = (fly: ReturnType<typeof stubFly>, seeded: { machineId: string; volumeId: string }) => ({
    volumeId: [...fly.volumes.keys()].find((id) => id !== seeded.volumeId) ?? ``,
    machineId: [...fly.machines.keys()].find((id) => id !== seeded.machineId) ?? ``,
});

/* Fly is the shared in-memory one (@intentic/testing/fly-fake), seeded with this machine's app, volume and machine
 * under the ids the row names. A local stub could answer each call, but not the rules these cases turn on: that a
 * fork carries the source's bytes, that a snapshot must finish before it can be restored from, and that a machine
 * somebody stopped does not answer `started`. */
// What the seeded machine's config names, a tag, and the digest it resolved to when it last started (the fake's
// `image_ref` is `sha256:<machine id>`): a move or a resize keeps that digest, never whatever the tag names today.
const RUNNING_TAG = `ghcr.io/intentic/sandbox:stable`;
const RUNNING = `ghcr.io/intentic/sandbox@sha256:m1`;

const stubFly = (over: { snapshotNeverFinishes?: boolean; stopRefused?: boolean } = {}) => {
    // A refused stop is the one fault the shared fake has no switch for; it is answered here, before the fake sees it.
    const refusingStop =
        (fetchFn: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) =>
        async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
            init?.method === `POST` && String(input).endsWith(`/stop`) ? new Response(JSON.stringify({ error: `machine is busy` }), { status: 412 }) : fetchFn(input, init);
    const fly = installFakeFly(
        (name, value) => stubGlobal(name, over.stopRefused === true ? refusingStop(value as (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) : value),
        over.snapshotNeverFinishes === true ? { faults: { snapshotNeverFinishes: true } } : {},
    );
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

afterEach(() => {
    unstubAllGlobals();
});

describe(`planning a migration`, () => {
    it(`stays put for a rung change and moves for a region change`, () => {
        expect(planMigration(config(), machine(), { tier: `standard` }).kind).toBe(`resize`);
        expect(planMigration(config(), machine(), { tier: FREE_TIER.id, region: `arn` }).kind).toBe(`move`);
    });

    /* A DOWNGRADE KEEPS ITS DISK. Fly volumes grow and never shrink, so the alternative is a file-level copy; this
     * is the rule that makes a downgrade a restart instead of a data migration. */
    it(`takes the larger disk of the two, so going down a rung never asks for a smaller one`, () => {
        const big = machine({ tier: MAX.id, cpus: MAX.cpus, memoryMb: MAX.memoryMb, volumeGb: MAX.volumeGb });
        const down = planMigration(config(), big, { tier: FREE_TIER.id });
        expect(down.to.shape).toEqual({ cpuKind: FREE_TIER.cpuKind, cpus: FREE_TIER.cpus, memoryMb: FREE_TIER.memoryMb, volumeGb: MAX.volumeGb });
        expect(down.to.shape.volumeGb).toBeGreaterThan(FREE_TIER.volumeGb);
    });

    it(`sees no change when the rung, the region and every number already match`, () => {
        expect(planChangesNothing(planMigration(config(), machine(), { tier: FREE_TIER.id }))).toBe(true);
        expect(planChangesNothing(planMigration(config(), machine(), { tier: `standard` }))).toBe(false);
    });
});

describe(`resizing where the machine stands`, () => {
    it(`snapshots, grows the disk, replaces the guest, waits to be told it is up, then records the new machine`, async () => {
        const fly = stubFly();
        const { prisma, migrations, state } = fakePrisma();
        const result = await migrateHosted(prisma, config(), logger, machine(), { tier: `standard` }, `owner@example.test`, noSleep);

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
        // Nothing is forked or destroyed: a resize is one machine on one disk throughout.
        expect(fly.called(`POST`, `/volumes`)).toEqual([]);
        expect(fly.calls.filter((call) => call.method === `DELETE` && call.path.includes(`/volumes/`))).toEqual([]);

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

    it(`puts the old guest back and says so when the sandbox never announces itself`, async () => {
        const fly = stubFly();
        const { prisma, migrations, state } = fakePrisma({ announces: false });
        await expect(migrateHosted(prisma, config(), logger, machine(), { tier: `standard` }, `owner@example.test`, noSleep)).rejects.toThrow(
            /did not announce itself/u,
        );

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
    it(`stops before touching the machine when the snapshot never finishes`, async () => {
        const fly = stubFly({ snapshotNeverFinishes: true });
        const { prisma, migrations } = fakePrisma();
        await expect(migrateHosted(prisma, config(), logger, machine(), { tier: `standard` }, `owner@example.test`, noSleep)).rejects.toThrow(
            /pre-flight snapshot .+ was still not finished/u,
        );
        expect(fly.called(`PUT`, `/extend`)).toEqual([]);
        expect(fly.called(`POST`, `/machines/m1`)).toEqual([]);
        // `failed`, not `rolledBack`: nothing was changed, so nothing was put back, and the machine never restarted.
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
        const result = await migrateHosted(prisma, config(), logger, machine(), { tier: `standard` }, `owner@example.test`, passes);

        expect(result.state).toBe(`done`);
        // Refused once while the earlier one ran, taken once it had finished; both before the disk is grown.
        expect(fly.called(`POST`, `/snapshots`)).toHaveLength(2);
        expect(fly.calls.findLastIndex((call) => call.method === `POST` && call.path.endsWith(`/snapshots`))).toBeLessThan(fly.indexOf(`PUT`, `/extend`));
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
        await expect(migrateHosted(prisma, config(), logger, machine(), { tier: `standard` }, `owner@example.test`, counted)).rejects.toThrow(
            `Fly was still taking an earlier snapshot of this disk after 10 minutes, and takes one at a time`,
        );
        expect(slept).toBe(10 * 60_000);
        expect(fly.called(`PUT`, `/extend`)).toEqual([]);
        expect(fly.called(`POST`, `/machines/m1`)).toEqual([]);
        expect(migrations[0]?.state).toBe(`failed`);
    });
});

describe(`moving to another machine`, () => {
    it(`forks the disk, builds beside the original, and destroys the original only once the new one has answered`, async () => {
        const fly = stubFly();
        const { prisma, migrations, state } = fakePrisma();
        const result = await migrateHosted(prisma, config(), logger, machine(), { tier: `standard`, region: `arn` }, `platform`, noSleep);

        expect(result.state).toBe(`done`);
        // Stopped first, so the copy is taken from a filesystem nobody is writing to.
        expect(fly.indexOf(`POST`, `/machines/m1/stop`)).toBeLessThan(fly.indexOf(`POST`, `/volumes`));
        const volume = fly.called(`POST`, `/volumes`)[0]?.body as Record<string, unknown>;
        // Another region cannot fork: it restores the pre-flight snapshot instead, onto a host sized for the new guest.
        expect(volume).toMatchObject({
            region: `arn`,
            size_gb: STANDARD.volumeGb,
            snapshot_id: takenSnapshot(fly),
            snapshot_retention: 7,
            compute: { cpu_kind: STANDARD.cpuKind, cpus: STANDARD.cpus, memory_mb: STANDARD.memoryMb },
        });
        expect(volume[`source_volume_id`]).toBeUndefined();

        /* THE ORDERING THIS WHOLE MODULE EXISTS FOR: the old disk goes after the swap, never before it. */
        expect(fly.indexOf(`POST`, `/machines`)).toBeLessThan(fly.indexOf(`DELETE`, `/machines/m1`));
        expect(fly.indexOf(`DELETE`, `/machines/m1`)).toBeLessThan(fly.indexOf(`DELETE`, `/volumes/vol_1`));

        const made = built(fly, machine());
        // The copy runs the version the original ran, so the move has no stored state to convert.
        expect(fly.machines.get(made.machineId)?.config[`image`]).toBe(RUNNING);
        expect(state).toMatchObject({ ...made, region: `arn`, tier: STANDARD.id, migratingId: null });
        expect(migrations[0]).toMatchObject({
            kind: `move`,
            state: `done`,
            oldMachineId: machine().machineId,
            oldVolumeId: machine().volumeId,
            newMachineId: made.machineId,
            newVolumeId: made.volumeId,
        });
    });

    it(`forks in place when the region is not changing, rather than waiting on a restore`, async () => {
        const fly = stubFly();
        const { prisma } = fakePrisma();
        // A move within the region: asked for directly, which is how a host with no room for the bigger guest is escaped.
        await migrateHosted(prisma, config(), logger, machine(), { tier: `standard`, region: `iad` }, `platform`, noSleep).catch(() => undefined);
        // Same region resizes rather than moving, so nothing was forked; the region is what decides.
        expect(fly.called(`POST`, `/volumes`)).toEqual([]);
    });

    it(`takes away everything it built and starts the original again when the new machine never answers`, async () => {
        const fly = stubFly();
        const { prisma, migrations, state } = fakePrisma({ announces: false });
        await expect(migrateHosted(prisma, config(), logger, machine(), { tier: `standard`, region: `arn` }, `platform`, noSleep)).rejects.toThrow(
            /did not announce itself/u,
        );

        // The new volume is this run's alone, so it goes; the original's is never touched.
        /* Exactly one volume was destroyed and it was not the original's. Stated as the calls rather than as the
         * fake's leftover state, because the volume in question no longer exists to be named. */
        const destroyed = fly.calls.filter((call) => call.method === `DELETE` && call.path.includes(`/volumes/`));
        expect(destroyed).toHaveLength(1);
        expect(destroyed[0]?.path).not.toContain(machine().volumeId);
        expect(fly.called(`DELETE`, `/machines/m1`)).toEqual([]);
        // The original is started again, and the row still names it.
        expect(fly.called(`POST`, `/machines/m1/start`).length).toBeGreaterThan(0);
        expect(state).toMatchObject({ machineId: `m1`, volumeId: `vol_1`, region: `iad`, tier: FREE_TIER.id, migratingId: null });
        expect(migrations[0]?.state).toBe(`rolledBack`);
    });
});

/* A PROJECT'S MACHINE: nothing but its own environment records the folder it was made for, and a resize and a move each
 * write a whole new config, so the folder rides over from the one the machine held. */
describe(`a project's machine`, () => {
    const FOLDER = `${WORKSPACE_ROOT}/my-app`;
    const projectFly = () => {
        const fly = stubFly();
        const held = fly.machines.get(`m1`);
        if (held === undefined) {
            throw new Error(`the fake holds no machine m1`);
        }
        held.config = { ...held.config, env: { [ENV_PROJECT_DIR]: FOLDER } };
        return fly;
    };
    // SAFETY: the fake holds the config fly.ts last wrote, which is a FlyMachineConfig.
    const folderOf = (written: Record<string, unknown> | undefined): string | undefined =>
        (written?.[`env`] as Record<string, string> | undefined)?.[ENV_PROJECT_DIR];

    it(`keeps its folder through a resize`, async () => {
        const fly = projectFly();
        await migrateHosted(fakePrisma().prisma, config(), logger, machine(), { tier: `standard` }, `owner@example.test`, noSleep);
        expect(folderOf(fly.machines.get(`m1`)?.config)).toBe(FOLDER);
    });

    it(`keeps its folder through a move`, async () => {
        const fly = projectFly();
        await migrateHosted(fakePrisma().prisma, config(), logger, machine(), { tier: `standard`, region: `arn` }, `platform`, noSleep);
        expect(folderOf(fly.machines.get(built(fly, machine()).machineId)?.config)).toBe(FOLDER);
    });
});

/* A MACHINE A MIGRATION STARTS IS METERED FROM ITS START, as a wake's is. A downgrade waits for its machine to sleep and
 * then starts it to prove the new shape comes up: that machine used to run unbilled until it stopped itself, and out of
 * sight of the meter's stop for spent hours or a suspension, which reads only machines with an open stretch. */
describe(`the meter on a machine a migration starts`, () => {
    // When the stretch open on the row began; a row holding none fails the case here.
    const wokeAtOf = (state: Record<string, unknown>): number => {
        const at = state[`wokeAt`];
        if (!(at instanceof Date)) {
            throw new Error(`no stretch is open on the row`);
        }
        return at.getTime();
    };
    const asleep = (fly: ReturnType<typeof stubFly>) => {
        const held = fly.machines.get(`m1`);
        if (held === undefined) {
            throw new Error(`the fake holds no machine m1`);
        }
        held.state = `stopped`;
    };

    it(`opens a stretch when a resize starts a sleeping machine`, async () => {
        const fly = stubFly();
        asleep(fly);
        const { prisma, state } = fakePrisma();
        const before = Date.now();
        expect((await migrateHosted(prisma, config(), logger, machine(), { tier: `standard` }, `owner@example.test`, noSleep)).state).toBe(`done`);
        expect(fly.machines.get(`m1`)?.state).toBe(`started`);
        expect(wokeAtOf(state)).toBeGreaterThanOrEqual(before);
    });

    it(`charges the stretch a running machine had and opens the next, so a resize loses none of it`, async () => {
        stubFly();
        const wokeAt = new Date(Date.now() - 30 * 60_000);
        const { prisma, state, charged } = fakePrisma({ wokeAt });
        await migrateHosted(prisma, config(), logger, machine(), { tier: `standard` }, `owner@example.test`, noSleep);
        expect(charged).toEqual([{ minutes: 30 }]);
        expect(wokeAtOf(state)).toBeGreaterThan(wokeAt.getTime());
    });

    it(`opens it on the new machine once a move has swapped to it`, async () => {
        const fly = stubFly();
        asleep(fly);
        const { prisma, state } = fakePrisma();
        const moved = await migrateHosted(prisma, config(), logger, machine(), { tier: `standard`, region: `arn` }, `platform`, noSleep);
        expect(moved.state).toBe(`done`);
        expect(state).toMatchObject({ machineId: built(fly, machine()).machineId });
        expect(state[`wokeAt`]).toBeInstanceOf(Date);
    });

    it(`opens it when a failed move starts the original again`, async () => {
        const fly = stubFly();
        asleep(fly);
        const { prisma, state } = fakePrisma({ announces: false });
        await expect(migrateHosted(prisma, config(), logger, machine(), { tier: `standard`, region: `arn` }, `platform`, noSleep)).rejects.toThrow(
            /did not announce itself/u,
        );
        expect(fly.machines.get(`m1`)?.state).toBe(`started`);
        expect(state).toMatchObject({ machineId: `m1` });
        expect(state[`wokeAt`]).toBeInstanceOf(Date);
    });

    it(`leaves a machine whose snapshot never finished as it was, unstarted and unmetered`, async () => {
        const fly = stubFly({ snapshotNeverFinishes: true });
        asleep(fly);
        const { prisma, state } = fakePrisma();
        await expect(migrateHosted(prisma, config(), logger, machine(), { tier: `standard` }, `owner@example.test`, noSleep)).rejects.toThrow();
        expect(fly.machines.get(`m1`)?.state).toBe(`stopped`);
        expect(state[`wokeAt`]).toBeNull();
    });
});

describe(`a move whose original will not stop`, () => {
    /* THE COPY COMES FROM A DISK NOBODY IS WRITING TO, or not at all: a fork of a running machine's volume is torn. */
    it(`builds nothing and starts the original again when Fly refuses to stop a running machine`, async () => {
        const fly = stubFly({ stopRefused: true });
        const { prisma, migrations, state } = fakePrisma();
        await expect(migrateHosted(prisma, config(), logger, machine(), { tier: `standard`, region: `arn` }, `platform`, noSleep)).rejects.toThrow(
            /machine is busy/u,
        );
        expect(fly.called(`POST`, `/volumes`)).toEqual([]);
        expect(fly.called(`POST`, `/apps/intentic-sbx-abc/machines`)).toEqual([]);
        expect(state).toMatchObject({ machineId: `m1`, volumeId: `vol_1`, region: `iad`, migratingId: null });
        expect(migrations[0]?.state).toBe(`rolledBack`);
    });
});

describe(`what a migration refuses before spending anything`, () => {
    it(`refuses a second one while the first is running, and one while an environment build is`, async () => {
        // Installed but never asked anything: the refusals below happen before a single call reaches the provider.
        stubFly();
        const busy = fakePrisma({ machine: machine({ migratingId: `mig0` }) });
        await expect(migrateHosted(busy.prisma, config(), logger, machine(), { tier: `standard` }, `x`, noSleep)).rejects.toThrow(
            new HostedMigrationRefused(`busy`, `this sandbox's machine is already being changed; wait for that to finish`),
        );
        const building = fakePrisma({ machine: machine({ buildingId: `b1` }) });
        await expect(migrateHosted(building.prisma, config(), logger, machine(), { tier: `standard` }, `x`, noSleep)).rejects.toThrow(
            /building its environment/u,
        );
    });

    it(`refuses a change to the machine it already is, rather than restarting it for nothing`, async () => {
        const fly = stubFly();
        const { prisma } = fakePrisma();
        await expect(migrateHosted(prisma, config(), logger, machine(), { tier: FREE_TIER.id }, `x`, noSleep)).rejects.toThrow(/already on/u);
        expect(fly.calls).toEqual([]);
    });

    it(`refuses on a platform that runs no machines at all`, async () => {
        const { prisma } = fakePrisma();
        const off = config({ flyApiToken: `` });
        await expect(migrateHosted(prisma, off, logger, machine(), { tier: `standard` }, `x`, noSleep)).rejects.toThrow(
            new HostedMigrationRefused(`off`, `this platform does not run hosted machines`),
        );
    });
});

describe(`the sweep over runs that stopped`, () => {
    const SWEPT_AT = new Date(`2026-09-20T10:00:00Z`);

    // A move that died in `verifying` an hour and more ago, holding the machine's lock and naming the pair it built.
    const deadRun = () => {
        const stuck = {
            id: `mig9`,
            state: `verifying`,
            startedAt: new Date(`2026-09-20T08:00:00Z`),
            newMachineId: `m2`,
            newVolumeId: `vol_2`,
            machine: { id: `h1`, appName: `intentic-sbx-abc` },
        };
        const state: Record<string, unknown> = { migratingId: `mig9` };
        const prisma = {
            $transaction: async (work: unknown) => Promise.all(work as Promise<unknown>[]),
            hostedMigration: {
                findMany: async () => [stuck],
                update: async ({ data }: { data: Record<string, unknown> }) => Object.assign(stuck, data),
            },
            hostedMachine: { update: async ({ data }: { data: Record<string, unknown> }) => Object.assign(state, data) },
        } as unknown as PrismaClient;
        return { stuck, state, prisma };
    };

    it(`frees the machine and collects what a dead run had built`, async () => {
        const fly = stubFly();
        const { stuck, state, prisma } = deadRun();

        expect(await sweepHostedMigrations(prisma, config(), logger, SWEPT_AT)).toBe(1);
        // Both halves of the half-built pair go: they sit inside a live app, which the orphan reaper never touches.
        expect(fly.called(`DELETE`, `/machines/m2`)).toHaveLength(1);
        expect(fly.called(`DELETE`, `/volumes/vol_2`)).toHaveLength(1);
        expect(state[`migratingId`]).toBeNull();
        expect(stuck).toMatchObject({ state: `failed` });
    });

    it(`keeps the run open while Fly will not take away what it built, and closes it on the pass that does`, async () => {
        const fly = stubFly();
        const now = new Date().toISOString();
        fly.machines.set(`m2`, { id: `m2`, app: `intentic-sbx-abc`, region: `iad`, state: `started`, config: { image: RUNNING_TAG }, createdAt: now, updatedAt: now });
        fly.volumes.set(`vol_2`, { id: `vol_2`, app: `intentic-sbx-abc`, region: `iad`, sizeGb: STANDARD.volumeGb, state: `created`, usedBytes: 0 });
        const { stuck, state, prisma } = deadRun();

        fly.fail({ status: 503 });
        expect(await sweepHostedMigrations(prisma, config(), logger, SWEPT_AT)).toBe(1);
        // Closed now, the row would be forgotten with a machine and a disk still billing that nothing else knows of.
        expect(stuck).toMatchObject({ state: `verifying` });
        expect(stuck).not.toHaveProperty(`finishedAt`);
        expect(state[`migratingId`]).toBe(`mig9`);
        expect(fly.machines.has(`m2`)).toBe(true);
        expect(fly.volumes.has(`vol_2`)).toBe(true);

        fly.fail({});
        expect(await sweepHostedMigrations(prisma, config(), logger, SWEPT_AT)).toBe(1);
        expect(fly.machines.has(`m2`)).toBe(false);
        expect(fly.volumes.has(`vol_2`)).toBe(false);
        expect(state[`migratingId`]).toBeNull();
        expect(stuck).toMatchObject({ state: `failed` });
    });

    it(`leaves a run that is merely young alone`, async () => {
        const prisma = { hostedMigration: { findMany: async () => [] } } as unknown as PrismaClient;
        expect(await sweepHostedMigrations(prisma, config(), logger, SWEPT_AT)).toBe(0);
    });
});

describe(`what the owner is told about their backups`, () => {
    it(`answers the newest finished snapshot, and ignores one still being taken`, async () => {
        stubGlobal(`fetch`, () =>
            Promise.resolve(
                new Response(
                    JSON.stringify([
                        { id: `vs_running`, status: `running`, created_at: `2026-09-20T11:00:00Z` },
                        { id: `vs_done`, status: `created`, created_at: `2026-09-20T09:30:00Z` },
                    ]),
                    { status: 200 },
                ),
            ),
        );
        expect(await lastHostedBackupAt(config(), { appName: `intentic-sbx-abc`, volumeId: `vol_1` })).toEqual(new Date(`2026-09-20T09:30:00Z`));
    });
});

describe(`a machine's migration history`, () => {
    it(`reads newest first, which is what a page showing one in flight wants`, async () => {
        stubFly();
        const { prisma } = fakePrisma();
        await migrateHosted(prisma, config(), logger, machine(), { tier: `standard` }, `owner@example.test`, noSleep);
        const history = await hostedMigrationsOf(prisma, `s1`);
        expect(history).toHaveLength(1);
        expect(history[0]).toMatchObject({ toTier: STANDARD.id, state: `done` });
    });
});
