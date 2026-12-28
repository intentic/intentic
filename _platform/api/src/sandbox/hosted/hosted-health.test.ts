import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import type { PrismaClient } from "@intentic/prisma";
import type { Config } from "../../config.js";
import { forgetHostedHealthAlert, sweepHostedHealth } from "./hosted-health.js";
import { forgetProviderCapacity, noteProviderAtCapacity } from "./hosted-capacity.js";
import { fakeHostedAppLock } from "../../testing.js";
import { hostedInstanceId } from "./hosted.js";
import { mailUnreadProblems, readProblems } from "../../admin/operator-problems.js";
import { operatorTables } from "../../admin/operator-problems.testing.js";

jest.doMock(`./hosted-app-lock.js`, () => ({ withHostedAppLock: fakeHostedAppLock }));

// Every other sweep here acts on the gap between the platform's rows and Fly, but never reported the gap itself. These
// tests pin what this watch has to say out loud.

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as never;

const config = (over: Record<string, unknown> = {}): Config =>
    ({
        webOrigin: `https://app.test`,
        api: { url: `https://api.test` },
        admin: { emails: `` },
        email: { apiKey: ``, from: `` },
        operator: { keyHash: `` },
        ingress: { url: `https://ingress.sbx.test`, signingKey: `k`, zone: `sbx.test` },
        hosted: {
            flyApiToken: `fly`,
            flyOrg: `intentic`,
            appPrefix: `intentic-sbx`,
            region: `iad`,
            regionEu: `arn`,
            poolSize: 1,
            healthMinutes: 15,
            ...over,
        },
    }) as unknown as Config;

// The edge's own /health, as a CURRENT build answers it: a `build` key is what says something has rolled it. Every stub
// below answers it, because the sweep asks on every pass and a stub that stayed silent would fail each fleet test for
// the edge's reason rather than its own.
const EDGE_URL = `https://ingress.sbx.test/health`;
const EDGE_OK = { status: `ok`, tunnels: 0, instance: `m1`, peers: 1, remote: 0, build: `turbo-abc` };

// The provider, the edge and the mail service: the org's app list, the edge's answer (a function may throw), what each URL
// ending in a given path answers, and every other read empty. `mails` collects the bodies sent.
const stubWorld = (world: { apps?: () => string[]; edge?: () => unknown; answers?: Record<string, () => Response> }) => {
    const calls: string[] = [];
    const mails: { subject: string; html: string }[] = [];
    stubGlobal(`fetch`, async (url: URL | string, init?: RequestInit) => {
        const target = String(url);
        calls.push(`${init?.method ?? `GET`} ${target}`);
        if (new URL(target).host === `api.resend.com`) {
            mails.push(JSON.parse(String(init?.body)));
            return new Response(JSON.stringify({ id: `sent` }));
        }
        if (target === EDGE_URL) {
            return new Response(JSON.stringify(world.edge === undefined ? EDGE_OK : world.edge()));
        }
        const answer = Object.entries(world.answers ?? {}).find(([path]) => target.endsWith(path))?.[1];
        const empty = /\/apps\/[^/]+\/(?:machines|volumes)$/.test(target) ? [] : { apps: (world.apps?.() ?? []).map((name) => ({ name })) };
        return answer?.() ?? new Response(JSON.stringify(empty));
    });
    return { calls, mails };
};
const answering =
    (body: unknown, status = 200) =>
    () =>
        new Response(JSON.stringify(body), { status });

// Whose stamp a Fly machine carries and how old it is; two hours by default, outside the reaper's grace window.
const flyMachine = (platform: string, ageMinutes = 120) => ({
    id: `m1`,
    state: `stopped`,
    created_at: new Date(Date.now() - ageMinutes * 60_000).toISOString(),
    config: { metadata: { intentic_role: `sandbox`, intentic_platform: platform } },
});

// What the daemons last said about their own addresses; zero of each is a platform nobody has booted on today.
type Reach = { reachable: number; unreachable: number };

// Counts mirror the same rows as the listings; pool count is asked twice (whole pool, then claimable).
// `stranded` is what the rows a failed rollback stamped answer (gate/state-gate.ts); none by default. `deleted` names the
// apps whose sandbox has a deletion record, which is what makes an app with no row litter rather than forgotten.
const prismaWith = (
    machines: unknown[],
    pooled: unknown[],
    reach: Reach = { reachable: 0, unreachable: 0 },
    stranded: unknown[] = [],
    deleted: string[] = [],
) => {
    const db = {
        ...operatorTables(),
        sandbox: {
            count: jest
                .fn()
                .mockImplementation((args: { where: { bootReport: { equals: string } } }) =>
                    Promise.resolve(args.where.bootReport.equals === `reachable` ? reach.reachable : reach.unreachable),
                ),
            // Which orphan apps a sandbox row still names: none here.
            findMany: jest.fn().mockResolvedValue([]),
            // A repair clears the dropped machine's address.
            update: jest.fn().mockResolvedValue({}),
        },
        sandboxTombstone: { findMany: jest.fn().mockResolvedValue(deleted.map((app) => ({ tunnelId: app.slice(`intentic-sbx-`.length) }))) },
        hostedMachine: {
            findMany: jest
                .fn()
                .mockImplementation((args?: { where?: Record<string, unknown> }) =>
                    Promise.resolve(args?.where?.[`strandedAt`] === undefined ? machines : stranded),
                ),
            count: jest.fn().mockResolvedValue(machines.length),
            // The repair's re-read under the app's lock, and the meter's read as the row is dropped: as listed, never awake.
            findUnique: jest
                .fn()
                .mockImplementation((args: { where: { id: string } }) =>
                    Promise.resolve((machines as { id?: string }[]).find((row) => row.id === args.where.id) ?? null),
                ),
            delete: jest.fn().mockResolvedValue({}),
        },
        $queryRaw: jest.fn().mockResolvedValue([]),
        $transaction: jest.fn((work: (tx: unknown) => Promise<unknown>) => work(db)),
        hostedPoolMachine: {
            findMany: jest.fn().mockResolvedValue(pooled),
            count: jest
                .fn()
                .mockImplementation((args?: { where?: Record<string, unknown> }) =>
                    Promise.resolve(
                        args?.where === undefined ? pooled.length : pooled.filter((row) => (row as { state?: string }).state === `ready`).length,
                    ),
                ),
        },
        hostedBuild: { count: jest.fn().mockResolvedValue(0) },
    };
    return db as unknown as PrismaClient & typeof db;
};

// A person's machine row, as the fleet join and the repair both read it.
const taken = (appName: string, over: Record<string, unknown> = {}) => ({
    id: `h-${appName}`,
    appName,
    machineId: `m-${appName}`,
    region: `iad`,
    wokeAt: null,
    sandboxId: `s1`,
    migratingId: null,
    buildingId: null,
    sandbox: { ownerId: `u1`, owner: { email: `o@test` } },
    ...over,
});
const warm = (appName: string, region = `iad`) => ({ appName, region, state: `ready` });

// One region and no pool target, so nothing but the case's own fault stands.
const QUIET = config({ poolSize: 0, regionEu: `` });
const mailing = (over: Config): Config => ({ ...over, admin: { emails: `ops@test` }, email: { apiKey: `k`, from: `i@test` } }) as never;

// A pass and the mail after it, on a platform whose operators have no sandbox reading.
const sweptAndMailed = async (prisma: PrismaClient, of: Config, now: () => number = Date.now) => {
    const health = await sweepHostedHealth(prisma, of, logger, now);
    await mailUnreadProblems({ prisma, config: of, logger }, now());
    return health;
};

afterEach(() => {
    unstubAllGlobals();
    forgetHostedHealthAlert();
    forgetProviderCapacity();
});

describe(`hosted health`, () => {
    it(`says nothing is wrong when every row has its machine and both pools are stocked, and counts stock per region`, async () => {
        stubWorld({ apps: () => [`intentic-sbx-a`, `intentic-sbx-pool-1`, `intentic-sbx-pool-2`] });
        const both = [warm(`intentic-sbx-pool-1`), warm(`intentic-sbx-pool-2`, `arn`)];
        expect(await sweepHostedHealth(prismaWith([taken(`intentic-sbx-a`)], both), config(), logger)).toMatchObject({
            healthy: true,
            missing: [],
            strangers: [],
        });
        // A region whose pool never fills is a cold boot for everybody placed there.
        expect(await sweepHostedHealth(prismaWith([taken(`intentic-sbx-a`)], both.slice(0, 1)), config(), logger)).toMatchObject({
            healthy: false,
            stock: [
                { region: `iad`, warm: 1, target: 1 },
                { region: `arn`, warm: 0, target: 1 },
            ],
        });
    });

    /* Whose an app with no row is, read off the provider's own stamp and the deletion records, never off a missing row.
     * Litter is the reaper's ordinary work and a forgotten app an operator's; only a stranger is a fault. */
    it(`tells another deployment's app from litter and from one no record explains, and faults only the first`, async () => {
        let apps = [`intentic-sbx-leftover`, `intentic-sbx-unexplained`, `intentic-sbx-someone-elses`];
        stubWorld({
            apps: () => apps,
            answers: {
                "/apps/intentic-sbx-someone-elses/machines": answering([flyMachine(`another-platform`)]),
                "/apps/intentic-sbx-unexplained/machines": answering([flyMachine(hostedInstanceId(config()))]),
            },
        });
        const sweep = () => sweepHostedHealth(prismaWith([], [], undefined, [], [`intentic-sbx-leftover`]), QUIET, logger);
        const harmless = { litter: [`intentic-sbx-leftover`], forgotten: [`intentic-sbx-unexplained`] };
        expect(await sweep()).toMatchObject({ ...harmless, strangers: [`intentic-sbx-someone-elses`], healthy: false });
        apps = apps.slice(0, 2);
        expect(await sweep()).toMatchObject({ ...harmless, strangers: [], healthy: true });
    });

    /* A MACHINE ON NEITHER VERSION. The gate stamped its row when the rollback failed; until the sandbox checks in after
     * that stamp, the sweep names it, mails it, and says what the gate was doing. */
    it(`names and mails a machine a failed rollback stranded, until it checks in again`, async () => {
        const { mails } = stubWorld({ apps: () => [`intentic-sbx-a`, `intentic-sbx-b`] });
        const strandedAt = new Date(Date.now() - 60_000);
        const detail = `putting the previous version back failed: boom`;
        const stranded = [
            { appName: `intentic-sbx-a`, strandedAt, strandedDetail: detail, sandbox: { lastSeenAt: new Date(strandedAt.getTime() - 60_000) } },
            // Checked in since: running again, whatever the stamp says.
            { appName: `intentic-sbx-b`, strandedAt, strandedDetail: detail, sandbox: { lastSeenAt: new Date() } },
        ];
        const prisma = prismaWith([taken(`intentic-sbx-a`), taken(`intentic-sbx-b`)], [], undefined, stranded);
        expect(await sweptAndMailed(prisma, mailing(QUIET))).toMatchObject({
            stranded: [{ appName: `intentic-sbx-a`, detail }],
            healthy: false,
        });
        expect(mails).toHaveLength(1);
        expect(mails[0]?.html).toContain(`intentic-sbx-a (${detail})`);
        expect(mails[0]?.html).not.toContain(`intentic-sbx-b`);
    });

    // One clock over every fault would leave a second kind that began within six hours of the first unsaid.
    it(`mails a new kind of fault at once, and one already mailed only after six hours`, async () => {
        let strangers: string[] = [];
        const { mails } = stubWorld({
            apps: () => [`intentic-sbx-a`, ...strangers],
            answers: { "/apps/intentic-sbx-someone-elses/machines": answering([flyMachine(`another-platform`)]) },
        });
        const stranded = [{ appName: `intentic-sbx-a`, strandedAt: new Date(), strandedDetail: `boom`, sandbox: { lastSeenAt: null } }];
        const start = Date.now();
        const prisma = prismaWith([taken(`intentic-sbx-a`)], [], undefined, stranded);
        const sweepAt = (minutes: number) => sweptAndMailed(prisma, mailing(QUIET), () => start + minutes * 60_000);
        const sentBy = async (minutes: number) => {
            await sweepAt(minutes);
            return mails.length;
        };
        expect([await sentBy(0), await sentBy(15)]).toEqual([1, 1]);
        strangers = [`intentic-sbx-someone-elses`];
        expect([await sentBy(30), await sentBy(45), await sentBy(30 + 6 * 60)]).toEqual([2, 2, 3]);
    });

    describe(`repairs`, () => {
        const gone = answering({ error: `not found` }, 404);

        it(`drops a row whose app the provider answers 404 for, keeps the sandbox, and mails the lost disk once`, async () => {
            const { mails } = stubWorld({ answers: { "/apps/intentic-sbx-a": gone } });
            const prisma = prismaWith([taken(`intentic-sbx-a`)], []);
            expect(await sweptAndMailed(prisma, mailing(QUIET))).toMatchObject({
                repaired: { appGone: [`intentic-sbx-a`] },
                missing: [],
                healthy: false,
            });
            expect(prisma.hostedMachine.delete).toHaveBeenCalledWith({ where: { id: `h-intentic-sbx-a` } });
            // The sandbox stays, with its dead address cleared so its owner is offered a new machine.
            expect(prisma.sandbox.update).toHaveBeenCalledWith({ where: { id: `s1` }, data: { daemonUrl: null } });
            expect(mails).toHaveLength(1);
            expect(mails[0]?.html).toContain(`intentic-sbx-a`);
        });

        // Invisible to the fleet check, which reads apps: only the machine's own 404 says it.
        it(`drops a row whose machine is gone inside an app that still stands, keeping the app for adoption`, async () => {
            const { calls } = stubWorld({
                apps: () => [`intentic-sbx-a`],
                answers: { "/apps/intentic-sbx-a/machines/m-intentic-sbx-a": gone, "/apps/intentic-sbx-a": answering({ name: `intentic-sbx-a` }) },
            });
            const prisma = prismaWith([taken(`intentic-sbx-a`)], []);
            // The disk is still there for the sandbox's next start: healthy, so nothing to mail.
            expect(await sweepHostedHealth(prisma, QUIET, logger)).toMatchObject({
                repaired: { appGone: [], machineGone: [`intentic-sbx-a`] },
                healthy: true,
            });
            expect(prisma.hostedMachine.delete).toHaveBeenCalledWith({ where: { id: `h-intentic-sbx-a` } });
            expect(calls.some((call) => call.startsWith(`DELETE`))).toBe(false);
        });

        const machineRead = (status: number) => ({
            "/apps/intentic-sbx-a/machines/m-intentic-sbx-a": answering({ id: `m`, state: `stopped` }, status),
        });
        it.each<[string, string[], Record<string, () => Response>, Record<string, unknown>, string[]]>([
            [`the listing merely left its app out`, [], { "/apps/intentic-sbx-a": answering({ name: `intentic-sbx-a` }) }, {}, [`intentic-sbx-a`]],
            [`the provider answers for its machine`, [`intentic-sbx-a`], machineRead(200), {}, []],
            [`the provider fails to answer`, [`intentic-sbx-a`], machineRead(500), {}, []],
            [`a build holds its machine`, [`intentic-sbx-a`], machineRead(404), { buildingId: `b1` }, []],
        ])(`keeps a row while %s`, async (_, apps, answers, row, missing) => {
            stubWorld({ apps: () => apps, answers });
            const prisma = prismaWith([taken(`intentic-sbx-a`, row)], []);
            expect(await sweepHostedHealth(prisma, QUIET, logger)).toMatchObject({ repaired: { appGone: [], machineGone: [] }, missing });
            expect(prisma.hostedMachine.delete).not.toHaveBeenCalled();
        });
    });

    it(`names the refusing region, quotes the provider, and does not call the lane down for one region's refusal`, async () => {
        const { mails } = stubWorld({ apps: () => [`intentic-sbx-a`] });
        noteProviderAtCapacity(`arn`, `insufficient capacity to create volume`);
        const health = await sweptAndMailed(prismaWith([taken(`intentic-sbx-a`)], []), mailing(config({ poolSize: 0 })));
        expect(health?.capacity).toMatchObject({ full: true, reason: `provider`, refusals: [{ region: `arn` }] });
        expect(mails).toHaveLength(1);
        expect(mails[0]?.html).toContain(`insufficient capacity to create volume`);
        expect(mails[0]?.html).toContain(`Only sign-ups placed in arn are refused`);
    });

    it(`warns once four in five of the machines it may hold are taken, and not that it is full`, async () => {
        const apps = Array.from({ length: 4 }, (_, index) => `intentic-sbx-${index}`);
        stubWorld({ apps: () => apps });
        const saidWith = async (maxMachines: number) => {
            const prisma = prismaWith(apps.map((app) => taken(app)), []);
            await sweepHostedHealth(prisma, config({ poolSize: 0, regionEu: ``, maxMachines }), logger);
            return (await readProblems(prisma, Date.now())).map((problem) => problem.title);
        };
        expect(await saidWith(6)).toEqual([]);
        expect(await saidWith(5)).toEqual([`The hosted lane is at 4 of 5 machines`]);
        expect(await saidWith(4)).toEqual([`The hosted lane is out of machines (4 of 4 machines)`]);
    });

    // An unreleased image names itself with an empty string: the key is there, so nothing about that edge is stale.
    it(`faults an edge with no build stamp, whose machines never rolled, and not one whose stamp is empty`, async () => {
        let edge: unknown = { status: `ok`, tunnels: 0 };
        stubWorld({ edge: () => edge });
        const sweep = () => sweepHostedHealth(prismaWith([], []), QUIET, logger);
        expect(await sweep()).toMatchObject({ edge: { stamped: false, reached: true }, healthy: false });
        edge = { ...EDGE_OK, build: `` };
        expect(await sweep()).toMatchObject({ edge: { stamped: true, build: undefined, fault: undefined }, healthy: true });
    });

    /* A DEPLOY RELAUNCHES THE EDGE FOR SECONDS. One tick landing in that gap is reported but not mailed; the next tick
     * missing it too is an outage, and mails. */
    it(`mails an unreachable edge only once a second tick in a row cannot reach it either`, async () => {
        let edgeUp = false;
        const { mails } = stubWorld({
            edge: () => {
                if (!edgeUp) {
                    throw new Error(`ECONNREFUSED`);
                }
                return EDGE_OK;
            },
        });
        const prisma = prismaWith([], []);
        const sweep = () => sweptAndMailed(prisma, mailing(QUIET));
        expect(await sweep()).toMatchObject({ edge: { reached: false }, healthy: false });
        // The edge came back: the miss is forgotten, so the next lone miss is a blip again.
        edgeUp = true;
        expect(await sweep()).toMatchObject({ healthy: true });
        edgeUp = false;
        await sweep();
        expect(mails).toHaveLength(0);
        await sweep();
        expect(mails).toHaveLength(1);
    });

    // One box failing on its own is its own fault, and one getting through proves the lane delivers.
    it.each([
        [0, 3, false],
        [0, 1, true],
        [1, 4, true],
    ])(`with %i sandboxes reaching their own address and %i not, calls the lane healthy: %s`, async (reachable, unreachable, healthy) => {
        stubWorld({ apps: () => [`intentic-sbx-a`] });
        const health = await sweepHostedHealth(prismaWith([taken(`intentic-sbx-a`)], [], { reachable, unreachable }), QUIET, logger);
        expect(health).toMatchObject({ lane: { reachable, unreachable }, healthy });
        expect(health?.lane.fault === undefined).toBe(healthy);
    });
});
