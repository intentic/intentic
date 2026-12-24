import { WORKSPACE_ROOT } from "@intentic/constants";
import { installFakeFly } from "@intentic/testing/fly-fake";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import type { Config } from "../config.js";
import { RECOVERY_WINDOW_MS } from "../durations.js";
import { testIngressConfig } from "../testing.js";
import { HostedSlotsExhausted } from "./hosted/hosted.js";
import { ENV_PROJECT_DIR } from "./hosted/hosted-project.js";
import { listTrash, restoreSandbox, sweepSandboxTrash, TrashedSandboxGone } from "./sandbox-trash.js";

const config = () =>
    ({
        webOrigin: `https://app.test`,
        api: { url: `https://api.test`, trustedIpHeader: `` },
        ingress: { ...testIngressConfig },
        secrets: { key: `` },
        google: { clientId: `gcid` },
        identity: { signingKey: `` },
        betterAuth: { secret: `s` },
        hosted: {
            flyApiToken: `fly`,
            flyOrg: `intentic`,
            region: `iad`,
            appPrefix: `intentic-sbx`,
            image: `registry/base:1`,
            cpus: 2,
            memoryMb: 4096,
            volumeGb: 10,
            perUser: 1,
            idleStopMinutes: 20,
            monthlyHours: 40,
        },
        // No plan sold and nobody comped: a restored machine is counted against the free plan alone.
        hostedPlan: { stripeSecretKey: ``, stripePrices: ``, compEmails: `` },
    }) as unknown as Config;

const trashRow = {
    id: `t1`,
    ownerId: `u1`,
    name: `dev`,
    image: null,
    color: null,
    appName: `intentic-sbx-a`,
    machineId: `m1`,
    volumeId: `vol1`,
    region: `iad`,
    flyImage: `registry/overlay:1`,
    baseImage: `registry/base:1`,
    baseDigest: `sha256:${`1`.repeat(64)}`,
    environmentHash: `abc123`,
    tier: `free`,
    cpuKind: `shared`,
    cpus: 2,
    memoryMb: 4096,
    volumeGb: 10,
    deletedAt: new Date(),
    purgeAfter: new Date(Date.now() + RECOVERY_WINDOW_MS),
};

const fakePrisma = (overrides: Record<string, Record<string, ReturnType<typeof jest.fn>>>) => {
    // The slot write asserts the row still carries the token it was handed, so the fake answers with the digest the
    // mint just wrote rather than a transcribed one.
    let mintedDigest = ``;
    const created = overrides[`sandbox`]?.[`create`] ?? jest.fn().mockResolvedValue({ id: `s2`, name: `dev`, image: null, hosted: null });
    const prisma = {
        ...overrides,
        $transaction: jest.fn((work: (tx: unknown) => Promise<unknown>) => work(prisma)),
        $queryRaw: jest.fn().mockResolvedValue([]),
        $executeRaw: jest.fn().mockResolvedValue(0),
        sandbox: {
            update: jest.fn().mockResolvedValue({}),
            findUniqueOrThrow: jest.fn().mockResolvedValue({ ownerId: `u1` }),
            ...overrides[`sandbox`],
            create: jest.fn(async (args: { data: { tokenDigest: string } }) => {
                mintedDigest = args.data.tokenDigest;
                return (created as (input: unknown) => Promise<unknown>)(args);
            }),
            findUnique: jest.fn(() => Promise.resolve({ tokenDigest: mintedDigest })),
        },
        user: { findUniqueOrThrow: jest.fn().mockResolvedValue({ email: `owner@example.com` }), ...overrides[`user`] },
        hostedMachine: {
            create: jest.fn().mockResolvedValue({ region: `iad`, warm: false }),
            count: jest.fn().mockResolvedValue(0),
            // The owner's other sandboxes as their plans read them: none, so a restored machine has its plan to take.
            findMany: jest.fn().mockResolvedValue([]),
            ...overrides[`hostedMachine`],
        },
        hostedPlan: { findUnique: jest.fn().mockResolvedValue(null), ...overrides[`hostedPlan`] },
        hostedCleanup: {
            upsert: jest.fn().mockResolvedValue({}),
            deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
            ...overrides[`hostedCleanup`],
        },
        sandboxTrash: {
            findUnique: jest.fn().mockResolvedValue(trashRow),
            findMany: jest.fn().mockResolvedValue([]),
            delete: jest.fn().mockResolvedValue({}),
            ...overrides[`sandboxTrash`],
        },
    };
    return prisma as never;
};

afterEach(() => {
    unstubAllGlobals();
});

/* The shared in-memory Fly, holding the machine a trashed sandbox left behind. A restore must land on THAT machine
 * and that volume, so the fake is seeded with them under the ids the trash row names. */
const stubFly = () => {
    const fly = installFakeFly((name, value) => stubGlobal(name, value));
    const seeded = fly.seedSandbox(`intentic-sbx-a`);
    fly.machines.set(`m1`, { ...seeded.machine, id: `m1`, state: `stopped` });
    fly.machines.delete(seeded.machine.id);
    fly.volumes.set(`vol1`, { ...seeded.volume, id: `vol1` });
    fly.volumes.delete(seeded.volume.id);
    return fly;
};

const ownMachine = { ...trashRow, appName: null, machineId: null, volumeId: null, region: null };

it(`lists a trashed machine as one to restore, and an own-machine sandbox as none`, async () => {
    const prisma = fakePrisma({ sandboxTrash: { findMany: jest.fn().mockResolvedValue([trashRow, { ...ownMachine, id: `t2` }]) } });
    expect((await listTrash(prisma, `u1`)).map(({ id, hosted }) => [id, hosted])).toEqual([
        [`t1`, true],
        [`t2`, false],
    ]);
});

describe(`restoreSandbox`, () => {
    // What a restore came to: the machine row it wrote, whether the trash let go, and which minted sandboxes it took back.
    const restoring = (row: object, hostedMachine: Record<string, ReturnType<typeof jest.fn>> = {}) => {
        const create = jest.fn().mockResolvedValue({ region: `iad`, warm: false });
        const drop = jest.fn().mockResolvedValue({});
        const takeBack = jest.fn().mockResolvedValue({ count: 1 });
        const prisma = fakePrisma({
            sandbox: { deleteMany: takeBack },
            hostedMachine: { create, ...hostedMachine },
            sandboxTrash: { findUnique: jest.fn().mockResolvedValue(row), delete: drop },
        });
        return { restored: () => restoreSandbox(prisma, config(), `u1`, `t1`), create, drop, takeBack };
    };

    it.each([
        [`past its window, whose disk may already be gone`, { purgeAfter: new Date(Date.now() - 1000) }],
        [`of another account: a trash id is not a capability`, { ownerId: `u2` }],
    ])(`refuses a row %s`, async (_what, over) => {
        await expect(restoring({ ...trashRow, ...over }).restored()).rejects.toBeInstanceOf(TrashedSandboxGone);
    });

    it(`reattaches the preserved machine and pushes the new identity onto it without starting it`, async () => {
        const fly = stubFly();
        // Nothing but the machine's own environment records the folder a project's machine was made for.
        const kept = fly.machines.get(`m1`)!;
        kept.config = { ...kept.config, env: { [ENV_PROJECT_DIR]: `${WORKSPACE_ROOT}/my-app` } };
        const { restored, create, drop, takeBack } = restoring(trashRow);
        await restored();

        // The same app, machine and volume: a restore that provisioned new ones would come back on an empty disk. The
        // overlay and the base digest it was built on come back too: a base forgotten here would read as moved, and cost
        // the owner a rebuild on their next restart.
        const [[row]] = create.mock.calls as [[{ data: Record<string, unknown> }]];
        expect(row.data).toMatchObject({
            appName: `intentic-sbx-a`,
            machineId: `m1`,
            volumeId: `vol1`,
            region: `iad`,
            image: `registry/overlay:1`,
            environmentHash: `abc123`,
            baseDigest: `sha256:${`1`.repeat(64)}`,
        });
        // A config replacement carries the new connect token; a start would cost uptime the owner did not ask for.
        expect(fly.called(`POST`, `/machines/m1`)).toHaveLength(1);
        expect(fly.called(`POST`, `/machines/m1/start`)).toEqual([]);
        expect(fly.machines.get(`m1`)?.config).toMatchObject({ env: { [ENV_PROJECT_DIR]: `${WORKSPACE_ROOT}/my-app` } });
        expect(drop).toHaveBeenCalledWith({ where: { id: `t1` } });
        expect(takeBack).not.toHaveBeenCalled();
    });

    /* A RESTORE IS NOT AN UPDATE. A stock machine comes back on the digest it last ran (the fake reports
     * `sha256:<machine id>`), never on whatever the configured tag names today: the version that wrote its stored
     * state is the one that reads it again, and a later restart moves it under the state gate. */
    it(`brings a stock machine back on the digest it ran, not on today's tag`, async () => {
        const fly = stubFly();
        await restoring({ ...trashRow, flyImage: null, environmentHash: null }).restored();
        expect(fly.machines.get(`m1`)?.config[`image`]).toBe(`registry.test/sandbox@sha256:m1`);
    });

    it(`takes its new sandbox back and keeps the trash when the owner's slots are taken`, async () => {
        const fly = stubFly();
        const { restored, create, drop, takeBack } = restoring(trashRow, {
            findMany: jest.fn().mockResolvedValue([{ id: `h9`, sandboxId: `s9`, tier: `free`, sandbox: { id: `s9`, name: `other` } }]),
        });
        await expect(restored()).rejects.toBeInstanceOf(HostedSlotsExhausted);
        expect(create).not.toHaveBeenCalled();
        expect(takeBack).toHaveBeenCalledWith({ where: { id: `s2` } });
        expect(drop).not.toHaveBeenCalled();
        expect(fly.called(`POST`, `/machines/m1`)).toEqual([]);
    });

    it(`brings back an own-machine sandbox as a name and a setup to re-run, touching no provider`, async () => {
        const fly = stubFly();
        const { restored, drop } = restoring(ownMachine);
        await restored();
        expect(fly.calls).toHaveLength(0);
        expect(drop).toHaveBeenCalledWith({ where: { id: `t1` } });
    });
});

it(`hands an expired row's app to the teardown queue, queues nothing for one without a machine, and drops both`, async () => {
    const upsert = jest.fn().mockResolvedValue({});
    const drop = jest.fn().mockResolvedValue({});
    const findMany = jest.fn().mockResolvedValue([
        { id: `t1`, appName: `intentic-sbx-a` },
        { id: `t2`, appName: null },
    ]);
    expect(await sweepSandboxTrash(fakePrisma({ hostedCleanup: { upsert }, sandboxTrash: { findMany, delete: drop } }))).toEqual({ purged: 2 });
    // No `deleteAfter`: this teardown is already overdue, unlike a release's, which starts its own window.
    expect(upsert.mock.calls).toEqual([[{ where: { appName: `intentic-sbx-a` }, create: { appName: `intentic-sbx-a` }, update: {} }]]);
    expect(drop.mock.calls).toEqual([[{ where: { id: `t1` } }], [{ where: { id: `t2` } }]]);
});
