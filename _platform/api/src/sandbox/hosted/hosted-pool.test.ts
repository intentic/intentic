import { sandboxIdFromToken } from "@intentic/sandbox-contract/tunnel-ids";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import type { Config } from "../../config.js";
import { fakeHostedAppLock } from "../../testing.js";
import { forgetProviderCapacity, noteProviderAtCapacity } from "./hosted-capacity.js";
import { kickHostedPool, reconcileHostedPool } from "./hosted-pool.js";
import { hostedInstanceId } from "./hosted.js";

jest.doMock("./hosted-app-lock.js", () => ({ withHostedAppLock: fakeHostedAppLock }));
// The pauses between two looks pass at once, and the pool's job lock is the test's to hold.
jest.doMock("node:timers/promises", () => ({ setTimeout: async () => undefined }));
let lockHeld = false;
jest.doMock("../../jobs-lock.js", () => ({
    JOB_HOSTED_POOL: 2,
    runExclusive: async (_config: unknown, _key: number, fn: () => Promise<void>) => {
        if (!lockHeld) {
            await fn();
        }
    },
}));

// Pins the pool's promises: warm machines never boot the sandbox, stock converges on the target per region, a drifted
// image is rebuilt, and switching the pool off empties it rather than stranding it behind the reaper.

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as never;

const config = (over?: Partial<Config[`hosted`]>): Config =>
    ({
        webOrigin: `https://app.test`,
        google: { clientId: `gcid` },
        identity: { signingKey: `` },
        betterAuth: { secret: `s` },
        api: { url: `https://api.test` },
        secrets: { key: `` },
        ingress: { url: `https://ingress.sbx.test`, signingKey: `k`, zone: `sbx.test` },
        hosted: {
            flyApiToken: `fly`,
            flyOrg: `intentic`,
            region: `iad`,
            regionEu: `arn`,
            appPrefix: `intentic-sbx`,
            image: `ghcr.io/intentic/sandbox:stable`,
            cpus: 2,
            memoryMb: 4096,
            volumeGb: 10,
            perUser: 1,
            idleStopMinutes: 20,
            monthlyHours: 40,
            idleDays: 21,
            idleWarnDays: 14,
            poolSize: 1,
            // The schema's own default: no ceiling, so the refill's room is unlimited unless a case says otherwise.
            maxMachines: 0,
            ...over,
        },
    }) as unknown as Config;

// Fresh stamps by default; named as the build names it (secrets.key empty, so the token is plaintext).
const POOL_TOKEN = `p00l-t0k3n`;
const poolRow = (over?: Record<string, unknown>) => ({
    id: `p1`,
    appName: `intentic-sbx-${sandboxIdFromToken(POOL_TOKEN)}`,
    machineId: `m1`,
    volumeId: `vol_1`,
    region: `iad`,
    image: `ghcr.io/intentic/sandbox:stable`,
    state: `ready`,
    token: POOL_TOKEN,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
});

// Counts exist for the refill's room-left check (hosted-capacity.ts); only read on a platform with a ceiling.
const fakePrisma = (overrides?: Record<string, Record<string, ReturnType<typeof jest.fn>>>) => {
    const fake = {
        hostedPoolMachine: {
            findMany: jest.fn().mockResolvedValue([]),
            count: jest.fn().mockResolvedValue(0),
            create: jest.fn().mockResolvedValue({}),
            update: jest.fn().mockResolvedValue({}),
            delete: jest.fn().mockResolvedValue({}),
            deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
            ...overrides?.[`hostedPoolMachine`],
        },
        hostedMachine: { findUnique: jest.fn().mockResolvedValue(null), count: jest.fn().mockResolvedValue(0), ...overrides?.[`hostedMachine`] },
        hostedBuild: { count: jest.fn().mockResolvedValue(0), ...overrides?.[`hostedBuild`] },
        hostedCleanup: {
            findUnique: jest.fn().mockResolvedValue({}),
            create: jest.fn().mockResolvedValue({}),
            deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
            ...overrides?.[`hostedCleanup`],
        },
        $transaction: jest.fn((work: Promise<unknown>[] | ((tx: unknown) => Promise<unknown>)) =>
            typeof work === `function` ? work(fake) : Promise.all(work),
        ),
    };
    return fake as never;
};

const stubFetch = (routes: { match: (method: string, url: string) => boolean; respond: () => Response }[]) => {
    const calls: { method: string; url: string; body?: unknown }[] = [];
    stubGlobal(`fetch`, (url: URL | string, init?: RequestInit): Promise<Response> => {
        const method = init?.method ?? `GET`;
        calls.push({ method, url: String(url), ...(typeof init?.body === `string` ? { body: JSON.parse(init.body) } : {}) });
        const route = routes.find((candidate) => candidate.match(method, String(url)));
        if (!route) {
            throw new Error(`unexpected fetch: ${method} ${String(url)}`);
        }
        return Promise.resolve(route.respond());
    });
    return calls;
};

const json = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status });

const builderRoutes = [
    { match: (method: string, url: string) => method === `POST` && url.endsWith(`/apps`), respond: () => json({ id: `a1` }) },
    { match: (method: string, url: string) => method === `POST` && url.includes(`/volumes`), respond: () => json({ id: `vol_9` }) },
    { match: (method: string, url: string) => method === `POST` && url.includes(`/machines`), respond: () => json({ id: `m9`, state: `created` }) },
    { match: (method: string) => method === `DELETE`, respond: () => new Response(``, { status: 202 }) },
];

afterEach(() => {
    unstubAllGlobals();
});

// Lets every promise already under way run on.
const settled = async (): Promise<void> => {
    for (let turn = 0; turn < 200; turn += 1) {
        await Promise.resolve();
    }
};
const until = async (holds: () => boolean): Promise<void> => {
    for (let turn = 0; turn < 50 && !holds(); turn += 1) {
        await settled();
    }
    expect(holds()).toBe(true);
};

// One region, so a pass builds one machine at most; the pool's rows, what a read of its machine answers, and what follows.
const ONE_REGION = config({ regionEu: `` });
const SUPERSEDED = `ghcr.io/intentic/sandbox:old`;
const stale = () => new Date(Date.now() - 60 * 60 * 1000);
const pass = async (rows: unknown[], over: { machine?: () => Response; adopted?: boolean; config?: Config; counted?: Record<string, Record<string, ReturnType<typeof jest.fn>>> } = {}) => {
    const { machine } = over;
    const calls = stubFetch([
        ...(machine === undefined
            ? []
            : [{ match: (method: string, url: string) => method === `GET` && url.includes(`/machines/`), respond: machine }]),
        ...builderRoutes,
    ]);
    const update = jest.fn().mockResolvedValue({});
    const del = jest.fn().mockResolvedValue({});
    const prisma = fakePrisma({
        ...over.counted,
        hostedPoolMachine: { findMany: jest.fn().mockResolvedValue(rows), update, delete: del, ...over.counted?.[`hostedPoolMachine`] },
        ...(over.adopted === true ? { hostedMachine: { findUnique: jest.fn().mockResolvedValue({ id: `h1` }) } } : {}),
    });
    const building = await reconcileHostedPool(prisma, over.config ?? ONE_REGION, logger);
    return {
        update,
        building,
        // Rows dropped, apps destroyed, machines built.
        dropped: del.mock.calls.map(([query]) => (query as { where: { id: string } }).where.id),
        destroyed: calls.filter((entry) => entry.method === `DELETE`).map((entry) => new URL(entry.url).pathname.split(`/`).at(-1)),
        built: calls.filter((entry) => entry.method === `POST` && entry.url.endsWith(`/machines`)).length,
    };
};

describe(`reconcileHostedPool`, () => {
    it(`builds toward the target in BOTH regions, and the warm boot is the daemon's prewarm over the real image`, async () => {
        const create = jest.fn().mockResolvedValue({});
        const calls = stubFetch(builderRoutes);
        await reconcileHostedPool(fakePrisma({ hostedPoolMachine: { create } }), config(), logger);
        const machines = calls.filter((entry) => entry.method === `POST` && entry.url.includes(`/machines`));
        expect(machines).toHaveLength(2);
        const regions = machines.map((entry) => (entry.body as { region: string }).region).toSorted();
        expect(regions).toEqual([`arn`, `iad`]);
        // Prewarm mode: the sandbox boots its own entrypoint (no exec override) with no identity at all.
        const posted = machines[0]?.body as {
            config: { image: string; init?: unknown; env: Record<string, string>; metadata: Record<string, string> };
        };
        expect(posted.config.image).toBe(`ghcr.io/intentic/sandbox:stable`);
        expect(posted.config.init).toBeUndefined();
        expect(posted.config.env[`SANDBOX_PREWARM`]).toBe(`1`);
        expect(posted.config.env[`SANDBOX_VM`]).toBe(`1`);
        // The app stays named `pool` for life and stamped from birth, so no other deployment reads this stock as
        // litter.
        expect(posted.config.metadata).toEqual({ intentic_role: `warm`, intentic_platform: hostedInstanceId(config()) });
        expect(posted.config.env[`CONNECT_TOKEN`]).toBeUndefined();
        expect(posted.config.env[`OWNER_EMAIL`]).toBeUndefined();
        expect(create).toHaveBeenCalledTimes(2);
        expect(create.mock.calls[0]?.[0]).toMatchObject({ data: { state: `building`, image: `ghcr.io/intentic/sandbox:stable` } });
    });

    it(`builds only as many as the ceiling the provider allows leaves room for`, async () => {
        const create = jest.fn().mockResolvedValue({});
        stubFetch(builderRoutes);
        const prisma = fakePrisma({
            hostedPoolMachine: { create, count: jest.fn().mockResolvedValue(4) },
            hostedMachine: { count: jest.fn().mockResolvedValue(95) },
        });
        await reconcileHostedPool(prisma, config({ maxMachines: 100 }), logger);
        expect(create).toHaveBeenCalledTimes(1);
    });

    // Every hosted app is `<prefix>-<id>` for the id its token carries (the reaper and the fleet read that); a pool app
    // named otherwise couldn't serve a later claim.
    it(`names each warm app after a connect token it mints, and keeps that token in the row, not the machine`, async () => {
        const create = jest.fn().mockResolvedValue({});
        const calls = stubFetch(builderRoutes);
        await reconcileHostedPool(fakePrisma({ hostedPoolMachine: { create } }), config({ regionEu: `` }), logger);
        const app = calls.find((entry) => entry.method === `POST` && entry.url.endsWith(`/apps`))?.body as { app_name: string };
        const row = create.mock.calls[0]?.[0] as { data: { appName: string; token: string } };
        expect(row.data.token).not.toBe(``);
        expect(row.data.appName).toBe(`intentic-sbx-${sandboxIdFromToken(row.data.token)}`);
        expect(app.app_name).toBe(row.data.appName);
        const machine = calls.find((entry) => entry.method === `POST` && entry.url.includes(`/machines`))?.body as {
            config: { env: Record<string, string> };
        };
        expect(machine.config.env[`CONNECT_TOKEN`]).toBeUndefined();
    });

    // Tearing down a late-noticed build would pay for the same pull twice.
    it(`banks a build once its prewarm boot is observed stopped, however late it is noticed`, async () => {
        const row = poolRow({ state: `building`, createdAt: stale() });
        const { update, building: _building, ...done } = await pass([row], { machine: () => json({ id: `m1`, state: `stopped` }) });
        expect(update).toHaveBeenCalledWith({ where: { id: `p1` }, data: { state: `ready` } });
        expect(done).toEqual({ dropped: [], destroyed: [], built: 0 });
    });

    // The freed slot is refilled in the same pass.
    it.each([
        // Claims take the oldest row first, so a phantom `ready` row would be handed out before any live machine.
        [`Fly no longer has`, poolRow(), () => json({ error: `machine not found` }, 404)],
        [`still building on a superseded image`, poolRow({ state: `building`, image: SUPERSEDED }), undefined],
    ])(`replaces standing stock %s`, async (_, row, machine) => {
        expect(await pass([row], { machine })).toMatchObject({ dropped: [`p1`], destroyed: [row.appName], built: 1 });
    });

    /* 2027-01-01: every release destroyed the stock before building its replacement, and with several a day the people who
     * arrived in between waited 80 to 200 seconds for a machine built to order. */
    describe(`stock on a superseded image`, () => {
        const asleep = () => json({ id: `m1`, state: `stopped` });
        const old = poolRow({ id: `old`, appName: `intentic-sbx-old`, image: SUPERSEDED });
        const next = (over: Record<string, unknown> = {}) => poolRow({ id: `new`, appName: `intentic-sbx-new`, ...over });

        it(`stands while its replacement is made and boots, and goes once that one is ready`, async () => {
            expect(await pass([old], { machine: asleep })).toMatchObject({ dropped: [], destroyed: [], built: 1 });
            const booting = () => json({ id: `m1`, state: `started` });
            expect(await pass([old, next({ state: `building` })], { machine: booting })).toMatchObject({ dropped: [], destroyed: [], built: 0 });
            expect(await pass([old, next({ state: `building` })], { machine: asleep })).toMatchObject({ dropped: [`old`], destroyed: [`intentic-sbx-old`], built: 0 });
        });

        it(`gives its room to its replacement at our own ceiling, and keeps it when the provider has none to give`, async () => {
            const counted = { hostedPoolMachine: { count: jest.fn().mockResolvedValue(1) }, hostedMachine: { count: jest.fn().mockResolvedValue(99) } };
            expect(await pass([old], { machine: asleep, config: config({ regionEu: ``, maxMachines: 100 }), counted })).toMatchObject({
                dropped: [`old`],
                built: 1,
            });
            noteProviderAtCapacity(`iad`, `no machines`);
            expect(await pass([old], { machine: asleep, counted })).toMatchObject({ dropped: [], destroyed: [], built: 0 });
            forgetProviderCapacity();
        });

        it(`is looked at like any stock: one the provider lost goes at once`, async () => {
            expect(await pass([old], { machine: () => json({ error: `machine not found` }, 404) })).toMatchObject({ dropped: [`old`], built: 1 });
        });
    });

    it(`answers the machines still building, which the next pass waits on`, async () => {
        expect((await pass([])).building).toMatchObject([{ machineId: `m9` }]);
        expect((await pass([poolRow({ state: `building` })], { machine: () => json({ id: `m1`, state: `started` }) })).building).toMatchObject([{ machineId: `m1` }]);
        expect((await pass([poolRow()], { machine: () => json({ id: `m1`, state: `stopped` }) })).building).toEqual([]);
    });

    // The registry being unreachable this tick (the stock image resolves to the bare tag) is not a push: a machine pinned
    // to a digest stays stock, rather than the whole pool being destroyed and rebuilt on every failed lookup.
    it.each([
        [`when Fly cannot be asked`, poolRow(), () => json({ error: `internal` }, 500)],
        [`while a machine is mid-transition`, poolRow(), () => json({ id: `m1`, state: `started` })],
        [
            `pinned to a digest when the tag cannot be resolved`,
            poolRow({ image: `ghcr.io/intentic/sandbox@sha256:${`a`.repeat(64)}` }),
            () => json({ id: `m1`, state: `stopped` }),
        ],
    ])(`keeps standing stock %s`, async (_, row, machine) => {
        expect(await pass([row], { machine })).toMatchObject({ dropped: [], destroyed: [], built: 0 });
    });

    it(`drains the whole pool when it is switched off: nothing in it is ever somebody's`, async () => {
        const rows = [poolRow(), poolRow({ id: `p2`, appName: `intentic-sbx-pool-two` })];
        expect(await pass(rows, { config: config({ poolSize: 0 }) })).toMatchObject({
            dropped: [`p1`, `p2`],
            destroyed: rows.map((row) => row.appName),
            built: 0,
        });
    });

    // A crashed claim's app may already carry a sandbox's tokens and its owner's disk, so adopted or not decides whether
    // only the row goes or the machine with it; a drain of the pool included.
    it.each([
        [`drops the row and keeps the machine a sandbox adopted`, { adopted: true }, []],
        [`drops the row and keeps the machine a sandbox adopted, the pool switched off`, { adopted: true, config: config({ poolSize: 0 }) }, []],
        [`destroys the machine nobody adopted`, {}, [poolRow().appName]],
    ])(`collects a crashed claim: %s`, async (_, over, destroyed) => {
        expect(await pass([poolRow({ state: `claimed`, updatedAt: stale() })], over)).toMatchObject({ dropped: [`p1`], destroyed });
    });

    it(`leaves a fresh claim alone: it is a hand-off in flight, not stock and not garbage`, async () => {
        // Not counted as stock either, so its slot is rebuilt.
        expect(await pass([poolRow({ state: `claimed` })])).toMatchObject({ dropped: [], destroyed: [], built: 1 });
    });

    it(`cleans up via cleanupApp when a warm build fails mid-flight`, async () => {
        const cleanupCreate = jest.fn().mockResolvedValue({});
        const cleanupDeleteMany = jest.fn().mockResolvedValue({ count: 1 });
        const calls = stubFetch([
            { match: (method, url) => method === `POST` && url.endsWith(`/apps`), respond: () => json({ name: `app` }) },
            { match: (method, url) => method === `POST` && url.includes(`/volumes`), respond: () => json({ error: `failed` }, 500) },
            { match: (method, url) => method === `DELETE` && url.includes(`/apps/`), respond: () => json({}) },
            { match: (method, url) => method === `GET` && url.includes(`/apps/`), respond: () => json({ error: `not found` }, 404) },
        ]);
        const prisma = fakePrisma({
            hostedCleanup: {
                create: cleanupCreate,
                findUnique: jest.fn().mockResolvedValue({ appName: `app` }),
                deleteMany: cleanupDeleteMany,
            },
        });
        await reconcileHostedPool(prisma, config({ regionEu: `` }), logger);
        expect(cleanupCreate).toHaveBeenCalledTimes(1);
        expect(calls.some((entry) => entry.method === `DELETE` && entry.url.includes(`/apps/`))).toBe(true);
        expect(cleanupDeleteMany).toHaveBeenCalledTimes(1);
    });
});

/* 2027-01-01: a claimed machine's replacement was finished in one to two minutes and then stood unclaimable for three to four
 * more, until the five-minute tick looked. */
describe(`kickHostedPool`, () => {
    // One region whose stock was just taken. Fly answers the wait on the machine being built when the test lets it.
    const emptied = () => {
        const rows: Record<string, unknown>[] = [];
        const machine = { state: `created` };
        const waits: ((answer: Response) => void)[] = [];
        const ready = jest.fn();
        const made = jest.fn();
        stubGlobal(`fetch`, (url: URL | string, init?: RequestInit): Promise<Response> => {
            const path = String(url);
            if (path.includes(`/wait?`)) {
                return new Promise((resolve) => waits.push(resolve));
            }
            const route = builderRoutes.find((candidate) => candidate.match(init?.method ?? `GET`, path));
            return Promise.resolve(route === undefined ? json({ id: `m9`, ...machine }) : route.respond());
        });
        const prisma = fakePrisma({
            hostedPoolMachine: {
                findMany: jest.fn(async () => [...rows]),
                create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
                    made();
                    rows.push({ id: `p9`, createdAt: new Date(), updatedAt: new Date(), ...data });
                }),
                update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
                    Object.assign(rows[0] ?? {}, data);
                    ready();
                }),
            },
        });
        return { machine, waits, ready, made, kick: () => kickHostedPool(prisma, ONE_REGION, logger) };
    };

    it(`makes the replacement claimable as soon as Fly says it has stopped, asking again for one that takes over a minute`, async () => {
        const { machine, waits, ready, kick } = emptied();
        kick();
        await until(() => waits.length === 1);
        // Still pulling its image after Fly's longest wait.
        waits[0]?.(json({ error: `deadline_exceeded` }, 408));
        await until(() => waits.length === 2);
        expect(ready).not.toHaveBeenCalled();
        machine.state = `stopped`;
        waits[1]?.(json({ ok: true }));
        await until(() => ready.mock.calls.length === 1);
        expect(waits).toHaveLength(2);
    });

    it(`is asked again when another pass was at work, which may not have seen the claim`, async () => {
        jest.useFakeTimers();
        try {
            const { made, kick } = emptied();
            lockHeld = true;
            kick();
            await settled();
            lockHeld = false;
            expect(made).not.toHaveBeenCalled();
            jest.advanceTimersByTime(3_000);
            await settled();
            expect(made).toHaveBeenCalledTimes(1);
        } finally {
            lockHeld = false;
            jest.useRealTimers();
        }
    });
});
