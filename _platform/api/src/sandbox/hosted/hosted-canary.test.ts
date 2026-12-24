import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import type { PrismaClient } from "@intentic/prisma";
import type { Config } from "../../config.js";
import { runHostedCanary } from "./hosted-canary.js";
import { forgetProviderCapacity, noteProviderAtCapacity } from "./hosted-capacity.js";
import { fakeHostedAppLock, testIngressConfig } from "../../testing.js";

jest.doMock(`./hosted-app-lock.js`, () => ({ withHostedAppLock: fakeHostedAppLock }));

// Catches a lane that's intact but broken: the health sweep only notices a machine going missing, not one that never
// checks in at all.

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as never;
const nap = () => Promise.resolve();

const config = (over: Record<string, unknown> = {}): Config =>
    ({
        webOrigin: `https://app.test`,
        api: { url: `https://api.test` },
        admin: { emails: `` },
        email: { apiKey: ``, from: `` },
        google: { clientId: `gcid` },
        identity: { signingKey: `` },
        betterAuth: { secret: `s` },
        secrets: { key: `` },
        ingress: { ...testIngressConfig },
        hosted: {
            flyApiToken: `fly`,
            flyOrg: `intentic`,
            appPrefix: `intentic-sbx`,
            image: `ghcr.io/intentic/sandbox:stable`,
            region: `iad`,
            regionEu: `arn`,
            cpus: 2,
            memoryMb: 4096,
            volumeGb: 10,
            idleStopMinutes: 20,
            perUser: 1,
            poolSize: 0,
            canaryMinutes: 60,
            canaryEmail: `canary@intentic.test`,
            ...over,
        },
        // No plan sold and nobody comped: the canary's machine is counted against the free plan alone.
        hostedPlan: { stripeSecretKey: ``, stripePrices: ``, compEmails: `` },
    }) as unknown as Config;

// lastSeenAt is written by the daemon's check-in; setting it in a fixture means a machine that came up.
const prismaWith = (lastSeenAt: Date | null, tunnelId = `abcdef012345`) => {
    const sandbox = { id: `canary-sbx`, name: `hosted canary`, token: `tok`, tunnelId, ownerId: `canary-user` };
    const prisma = {
        user: { findUnique: jest.fn().mockResolvedValue({ id: `canary-user` }), create: jest.fn().mockResolvedValue({ id: `canary-user` }) },
        sandbox: {
            findMany: jest.fn().mockResolvedValue([]),
            create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => Object.assign(sandbox, data)),
            findUnique: jest.fn(async () => ({ ...sandbox, lastSeenAt })),
            findUniqueOrThrow: jest.fn(async () => ({ ...sandbox, tunnelId })),
            update: jest.fn().mockResolvedValue(sandbox),
            delete: jest.fn().mockResolvedValue(sandbox),
        },
        // The row write runs under the owner's slot lock (hosted.ts withHostedSlot): the callback runs against
        // this same fake, the lock is a no-op, and `hostedMachine.count` below is the canary owner's use, none.
        $transaction: jest.fn((work: (tx: unknown) => Promise<unknown>) => work(prisma)),
        $executeRaw: jest.fn().mockResolvedValue(0),
        $queryRaw: jest.fn().mockResolvedValue([]),
        hostedCleanup: {
            create: jest.fn().mockResolvedValue({}),
            findUnique: jest.fn().mockResolvedValue({}),
            deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        // The slot count reads the owner's plan (hosted-plan.ts hostedSlotsOf): the canary's account has none.
        hostedPlan: { findUnique: jest.fn().mockResolvedValue(null) },
        // The counts are how the run asks whether the lane has any machines left before it spends one
        // (hosted-capacity.ts). An empty fleet with no stock: this platform's whole capacity is whatever the
        // case's own config and refusals say it is.
        hostedMachine: {
            create: jest.fn().mockResolvedValue({}),
            findUnique: jest.fn(async ({ where }: { where: { appName?: string } }) => (where.appName ? null : { appName: `intentic-sbx-canary` })),
            // The canary's owner has no other sandbox, so its free plan is there to take (hosted-plan.ts hostedSlotUse).
            findMany: jest.fn().mockResolvedValue([]),
            count: jest.fn().mockResolvedValue(0),
        },
        hostedPoolMachine: {
            findMany: jest.fn().mockResolvedValue([]),
            count: jest.fn().mockResolvedValue(0),
            deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        },
        hostedBuild: { count: jest.fn().mockResolvedValue(0) },
    };
    return prisma as unknown as PrismaClient;
};

const json = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status });

// What a daemon answers at /health once its boot chain has converged, or while it still runs.
const health = (ready: boolean) => ({ ok: true, boot: { ready, startedAt: 0, steps: [] } });

// Every provider surface one canary run touches: Fly's cold build, the sandbox's own address, then teardown.
const stubProviders = (over: { machine?: () => Response; health?: () => Response } = {}) => {
    const calls: { method: string; url: string }[] = [];
    stubGlobal(`fetch`, (url: URL | string, init?: RequestInit) => {
        const method = init?.method ?? `GET`;
        const target = String(url);
        calls.push({ method, url: target });
        // The sandbox's own address, asked as the browser asks it; ready unless a test overrides it.
        if (target.startsWith(`https://sandbox-`) && target.endsWith(`/health`)) {
            return Promise.resolve((over.health ?? (() => json(health(true))))());
        }
        if (method === `DELETE`) {
            return Promise.resolve(new Response(``, { status: 202 }));
        }
        if (target.endsWith(`/apps`)) {
            return Promise.resolve(json({ id: `a1` }));
        }
        if (target.includes(`/volumes`)) {
            return Promise.resolve(json({ id: `vol_1` }));
        }
        if (target.includes(`/machines`)) {
            return Promise.resolve((over.machine ?? (() => json({ id: `m1`, state: `created` })))());
        }
        return Promise.resolve(json({}));
    });
    return calls;
};

afterEach(() => {
    unstubAllGlobals();
    // Resets capacity memory (module-level, not fixture-level) so one test's refusal doesn't leak into the next.
    forgetProviderCapacity();
});

describe(`the provisioning canary`, () => {
    // A warm claim adopts the pool machine's identity (hosted.ts claimPoolMachine), so the address probed is the one the row
    // ends up with, not the one it was minted with.
    it(`passes when the machine it built checks in and answers at the row's address, and takes everything it made back down`, async () => {
        const calls = stubProviders();
        const adopted = `99887766aabb`;
        const prisma = prismaWith(new Date(), adopted);
        const result = await runHostedCanary(prisma, config(), logger, nap);
        expect(result).toMatchObject({ ok: true, reachableInMs: expect.any(Number) });
        expect(calls.some((entry) => entry.url.startsWith(`https://sandbox-${adopted}.`) && entry.url.endsWith(`/health`))).toBe(true);
        expect(prisma.sandbox.delete).toHaveBeenCalledWith({ where: { id: `canary-sbx` } });
        expect(calls.some((entry) => entry.method === `DELETE`)).toBe(true);
    });

    it.each<[string, Parameters<typeof stubProviders>[0], Date | null, string]>([
        [
            `checks in but never answers ready at its address`,
            { health: () => json(health(false)) },
            new Date(),
            `never answered ready at its public address`,
        ],
        [`never checks in`, {}, null, `12 minutes`],
        [
            `cannot be built`,
            { machine: () => json({ error: `the machine could not be created` }, 500) },
            new Date(),
            `the machine could not be created`,
        ],
    ])(`fails, says why and still cleans up when the machine %s`, async (_, providers, lastSeenAt, detail) => {
        stubProviders(providers);
        const prisma = prismaWith(lastSeenAt);
        const result = await runHostedCanary(prisma, config(), logger, nap);
        expect(result).toMatchObject({ ok: false, detail: expect.stringContaining(detail) });
        expect(prisma.sandbox.delete).toHaveBeenCalledWith({ where: { id: `canary-sbx` } });
    });

    it(`stands down entirely while the lane is full`, async () => {
        const fetchSpy = jest.fn();
        stubGlobal(`fetch`, fetchSpy);
        noteProviderAtCapacity(`iad`, `insufficient capacity`);
        const result = await runHostedCanary(prismaWith(new Date()), config(), logger, nap);
        expect(result).toMatchObject({ ok: true, detail: `skipped: the lane is at capacity` });
        expect(fetchSpy).not.toHaveBeenCalled();
    });
});
