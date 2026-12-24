import { installFakeFly } from "@intentic/testing/fly-fake";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import type { PrismaClient } from "@intentic/prisma";
import type { Config } from "../../config.js";
import { fakeHostedAppLock } from "../../testing.js";
import { reapIdleHosted } from "./hosted-idle.js";
import { DAY_MS } from "../../durations.js";

jest.doMock(`./hosted-app-lock.js`, () => ({ withHostedAppLock: fakeHostedAppLock }));

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as never;

const config = (over: Record<string, unknown> = {}): Config =>
    ({
        webOrigin: `https://app.test`,
        // Unconfigured mail logs the link instead of sending, so tests exercise the real send path, no Resend stub.
        email: { apiKey: ``, from: `` },
        ingress: { url: `https://ingress.sbx.test`, signingKey: `k`, zone: `sbx.test` },
        hosted: { flyApiToken: `fly`, flyOrg: `intentic`, appPrefix: `intentic-sbx`, idleDays: 21, idleWarnDays: 14, ...over },
        hostedPlan: { compEmails: `` },
    }) as unknown as Config;

const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);

// One machine row as the sweep selects it.
const machine = (over: Record<string, unknown> = {}) => ({
    id: `h1`,
    sandboxId: `s1`,
    appName: `intentic-sbx-a`,
    machineId: `m1`,
    createdAt: daysAgo(60),
    idleWarnedAt: null,
    sandbox: { id: `s1`, name: `My sandbox`, personSeenAt: daysAgo(30), ownerId: `u1`, owner: { email: `owner@example.test` } },
    ...over,
});

const prismaWith = (rows: ReturnType<typeof machine>[], over: Record<string, Record<string, ReturnType<typeof jest.fn>>> = {}) => {
    const prisma = {
        // `findUnique` is the drop's locked read of the row, which still holds what the sweep selected.
        hostedMachine: {
            findMany: jest.fn().mockResolvedValue(rows),
            findUnique: jest.fn(async ({ where }: { where: { id: string } }) => rows.find((row) => row.id === where.id) ?? null),
            update: jest.fn().mockResolvedValue({}),
            delete: jest.fn().mockResolvedValue({}),
        },
        // Ending a machine writes two rows in one transaction (forgetHostedMachine); the stub runs it in place.
        sandbox: { update: jest.fn().mockResolvedValue({}) },
        $transaction: jest.fn((work: (tx: unknown) => Promise<unknown>) => work(prisma)),
        $queryRaw: jest.fn().mockResolvedValue([]),
        hostedPlan: { findUnique: jest.fn().mockResolvedValue(null) },
        ...over,
    };
    return prisma as unknown as PrismaClient;
};

/* The shared in-memory Fly, seeded with the one machine this sweep looks at. What these cases turn on is whether
 * the app was torn down, so the fake's own call log is the assertion and its state is the setup. */
const stubFly = (state: string) => {
    const fly = installFakeFly((name, value) => stubGlobal(name, value));
    const seeded = fly.seedSandbox(`intentic-sbx-a`);
    // The fake names its own machine; the row under test names `m1`, so this one answers to both.
    fly.machines.set(`m1`, { ...seeded.machine, id: `m1`, state });
    fly.machines.delete(seeded.machine.id);
    return fly;
};

afterEach(() => {
    unstubAllGlobals();
});

describe(`collecting the machines nobody came back to`, () => {
    it(`destroys a non-member's machine once it is past the deadline, and drops only its row`, async () => {
        const fly = stubFly(`stopped`);
        const prisma = prismaWith([machine({ idleWarnedAt: daysAgo(8) })]);
        expect(await reapIdleHosted(prisma, config(), logger)).toEqual({ warned: 0, destroyed: 1, dropped: 0 });
        expect(fly.calls.filter((entry) => entry.method === `DELETE`)).toHaveLength(1);
        expect(prisma.hostedMachine.delete).toHaveBeenCalledWith({ where: { id: `h1` } });
        // The address goes with the machine, since it was only ever the machine's.
        expect(prisma.sandbox.update).toHaveBeenCalledWith({ where: { id: `s1` }, data: { daemonUrl: null } });
    });

    /* THE MINUTES GO WITH THE ROW unless they are charged first. */
    it(`charges a machine's open awake stretch to its owner's month before dropping its row`, async () => {
        stubFly(`stopped`);
        const upsert = jest.fn().mockResolvedValue({});
        const wokeAt = daysAgo(30);
        const prisma = prismaWith([machine({ wokeAt, idleWarnedAt: daysAgo(8) })], {
            hostedUsage: { upsert },
        });
        expect(await reapIdleHosted(prisma, config(), logger)).toEqual({ warned: 0, destroyed: 1, dropped: 0 });
        // To the account's free hours: they outlive the row, which is what stops a collection wiping the month.
        expect(upsert).toHaveBeenCalledWith(
            expect.objectContaining({ where: { sandboxId_month_tier: { sandboxId: `s1`, month: wokeAt.toISOString().slice(0, 7), tier: `free` } } }),
        );
        const deleteCall = (prisma.hostedMachine.delete as ReturnType<typeof jest.fn>).mock.invocationCallOrder[0]!;
        expect(upsert.mock.invocationCallOrder[0]).toBeLessThan(deleteCall);
    });

    /* A provider-deleted machine must not leave a hosted row behind. */
    it(`drops the row of a machine Fly no longer has, whatever the clock says about it`, async () => {
        stubGlobal(`fetch`, () => Promise.resolve(new Response(JSON.stringify({ error: `machine not found` }), { status: 404 })));
        const prisma = prismaWith([machine({ sandbox: { ...machine().sandbox, personSeenAt: daysAgo(15) } })]);
        expect(await reapIdleHosted(prisma, config(), logger)).toEqual({ warned: 0, destroyed: 0, dropped: 1 });
        expect(prisma.hostedMachine.delete).toHaveBeenCalledWith({ where: { id: `h1` } });
        expect(prisma.sandbox.update).toHaveBeenCalledWith({ where: { id: `s1` }, data: { daemonUrl: null } });
    });

    const seen = (days: number | null, over: Record<string, unknown> = {}) => ({
        ...machine().sandbox,
        personSeenAt: days === null ? null : daysAgo(days),
        ...over,
    });
    const [NOTHING, WARNED, DESTROYED] = [
        { warned: 0, destroyed: 0, dropped: 0 },
        { warned: 1, destroyed: 0, dropped: 0 },
        { warned: 0, destroyed: 1, dropped: 0 },
    ];
    // Collected at 21 days, warned at 14: a notice has to have stood for the seven between.
    it.each<[string, Record<string, unknown>, object, string]>([
        [`leaves one inside its first two weeks alone`, { sandbox: seen(5) }, NOTHING, `stopped`],
        [`warns one two weeks unopened`, { sandbox: seen(15) }, WARNED, `stopped`],
        [`does not warn a second time while the first notice stands`, { idleWarnedAt: daysAgo(1), sandbox: seen(15) }, NOTHING, `stopped`],
        // Lowering idleDays puts a machine past the deadline the first time the sweep sees it: warned, not collected.
        [`warns one past the deadline that nobody was told about`, { sandbox: seen(40) }, WARNED, `stopped`],
        [`holds one past the deadline while its notice is younger than the notice period`, { idleWarnedAt: daysAgo(2) }, NOTHING, `stopped`],
        [`warns again when the person came back after the last notice`, { idleWarnedAt: daysAgo(25), sandbox: seen(22) }, WARNED, `stopped`],
        // An alarm boots the machine for a nightly cron: its daemon announces every night, and no person does.
        [
            `measures from the last person, not from the boots its own alarm made`,
            { sandbox: seen(15, { lastSeenAt: daysAgo(0) }) },
            WARNED,
            `stopped`,
        ],
        [
            `measures one never opened from when it was made`,
            { createdAt: daysAgo(40), idleWarnedAt: daysAgo(8), sandbox: seen(null) },
            DESTROYED,
            `stopped`,
        ],
        // Running is not a person, so the notice stands rather than being withdrawn and mailed again after every scheduled run.
        [`spares a running one, however stale its person stamp, its notice standing`, { idleWarnedAt: daysAgo(8) }, NOTHING, `started`],
    ])(`%s`, async (_, over, tally, state) => {
        const fly = stubFly(state);
        const prisma = prismaWith([machine(over)]);
        expect(await reapIdleHosted(prisma, config(), logger)).toEqual(tally as never);
        expect(fly.calls.filter((entry) => entry.method === `DELETE`)).toHaveLength(tally === DESTROYED ? 1 : 0);
        expect(prisma.hostedMachine.update).toHaveBeenCalledTimes(tally === WARNED ? 1 : 0);
    });

    it(`never touches a member's machine, nor any while the sweep is switched off`, async () => {
        const fly = stubFly(`stopped`);
        const due = [machine({ idleWarnedAt: daysAgo(8) })];
        const member = prismaWith(due, { hostedPlan: { findUnique: jest.fn().mockResolvedValue({ status: `active`, items: [] }) } });
        expect(await reapIdleHosted(member, config(), logger)).toEqual(NOTHING);
        expect(await reapIdleHosted(prismaWith(due), config({ idleDays: 0 }), logger)).toEqual(NOTHING);
        expect(fly.calls).toEqual([]);
    });

    /* A WAKE RACING THE COLLECTION (specs/HostedStretch.tla, NoDestroyWhileRunning). The sweep reads its candidates and
     * Fly's state, then tears the app down: a wake landing in between used to lose the machine its owner had just opened.
     * The teardown now holds the app's lock, which every start holds too, and reads everything that decided it again. */
    describe(`a wake racing the collection`, () => {
        const due = () => machine({ idleWarnedAt: daysAgo(8) });

        it(`keeps a machine a wake started after the sweep first read it stopped`, async () => {
            const fly = stubFly(`stopped`);
            const flyFetch = globalThis.fetch;
            let looks = 0;
            stubGlobal(`fetch`, async (input: RequestInfo | URL, init?: RequestInit) => {
                const answer = await flyFetch(input, init);
                const held = fly.machines.get(`m1`);
                // The owner's wake starts the machine right after the sweep's first look at it.
                if ((init?.method ?? `GET`) === `GET` && String(input).endsWith(`/machines/m1`) && ++looks === 1 && held !== undefined) {
                    fly.machines.set(`m1`, { ...held, state: `started` });
                }
                return answer;
            });
            const prisma = prismaWith([due()]);
            expect(await reapIdleHosted(prisma, config(), logger)).toEqual({ warned: 0, destroyed: 0, dropped: 0 });
            expect(fly.calls.filter((entry) => entry.method === `DELETE`)).toHaveLength(0);
            expect(prisma.hostedMachine.delete).not.toHaveBeenCalled();
        });

        it(`keeps a machine whose owner opened it after the sweep read its candidates`, async () => {
            const fly = stubFly(`stopped`);
            const stale = due();
            // The person's wake moved their stamp; its start has not reached the lock yet.
            const fresh = { ...stale, sandbox: { ...stale.sandbox, personSeenAt: new Date() } };
            const prisma = prismaWith([stale], {
                hostedMachine: {
                    findMany: jest.fn().mockResolvedValue([stale]),
                    findUnique: jest.fn().mockResolvedValue(fresh),
                    update: jest.fn().mockResolvedValue({}),
                    delete: jest.fn().mockResolvedValue({}),
                },
            });
            expect(await reapIdleHosted(prisma, config(), logger)).toEqual({ warned: 0, destroyed: 0, dropped: 0 });
            expect(fly.calls.filter((entry) => entry.method === `DELETE`)).toHaveLength(0);
            expect(prisma.hostedMachine.delete).not.toHaveBeenCalled();
        });

        it(`leaves the machine to tomorrow while a start or a change holds the app's lock`, async () => {
            const fly = stubFly(`stopped`);
            const prisma = prismaWith([due()]);
            const held = Promise.withResolvers<void>();
            const other = fakeHostedAppLock(config(), `intentic-sbx-a`, true, async () => held.promise);
            const tally = await reapIdleHosted(prisma, config(), logger);
            held.resolve();
            await other;
            expect(tally).toEqual({ warned: 0, destroyed: 0, dropped: 0 });
            expect(fly.calls.filter((entry) => entry.method === `DELETE`)).toHaveLength(0);
            expect(prisma.hostedMachine.delete).not.toHaveBeenCalled();
        });
    });

    it(`carries on past a machine that fails, and still collects the others`, async () => {
        let first = true;
        stubGlobal(`fetch`, (url: URL | string, init?: RequestInit) => {
            if (first) {
                first = false;
                return Promise.reject(new Error(`fly is having a day`));
            }
            return (init?.method ?? `GET`) === `DELETE`
                ? Promise.resolve(new Response(``, { status: 202 }))
                : Promise.resolve(new Response(JSON.stringify({ id: `m2`, state: `stopped` })));
        });
        const prisma = prismaWith([
            machine({ idleWarnedAt: daysAgo(8) }),
            machine({ id: `h2`, appName: `intentic-sbx-b`, idleWarnedAt: daysAgo(8) }),
        ]);
        expect(await reapIdleHosted(prisma, config(), logger)).toEqual({ warned: 0, destroyed: 1, dropped: 0 });
        expect(prisma.hostedMachine.delete).toHaveBeenCalledWith({ where: { id: `h2` } });
    });
});
