import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import type { PrismaClient } from "@intentic/prisma";
import type { Config } from "../../config.js";
import { fakeHostedAppLock, testIngressConfig } from "../../testing.js";
import { APP_SHAPE_DESTROYS_PER_PASS, sweepHostedAppShapes } from "./hosted-app-shape.js";
import { hostedInstanceId } from "./hosted.js";

jest.doMock(`./hosted-app-lock.js`, () => ({ withHostedAppLock: fakeHostedAppLock }));

// The daily hold of every person's app to its one machine and one disk (hosted-app-shape.ts): what it destroys, and
// everything it only reports.

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as never;

const config = {
    api: { url: `https://api.test` },
    ingress: testIngressConfig,
    hosted: { flyApiToken: `fly`, flyOrg: `intentic`, appPrefix: `intentic-sbx` },
} as unknown as Config;
const INSTANCE = hostedInstanceId(config);

const row = (appName: string, over: Record<string, unknown> = {}) => ({
    appName,
    machineId: `m-row`,
    volumeId: `vol-row`,
    migratingId: null,
    buildingId: null,
    ...over,
});
const corrected = jest.fn();
// `changed`: how many rows a correction finds as they were read.
const prismaWith = (rows: unknown[], changed = 1) =>
    ({
        hostedMachine: { findMany: jest.fn().mockResolvedValue(rows), updateMany: corrected.mockResolvedValue({ count: changed }) },
    }) as unknown as PrismaClient;

// A machine as Fly lists it: whose stamp, and how old.
const machine = (id: string, platform: string | undefined, ageMinutes = 120, volume = `vol-row`) => ({
    id,
    state: `started`,
    created_at: new Date(Date.now() - ageMinutes * 60_000).toISOString(),
    config: {
        metadata: platform === undefined ? {} : { intentic_role: `sandbox`, intentic_platform: platform },
        mounts: [{ volume, path: `/data` }],
    },
});

// Fly for these cases: each app's machines and volumes, and every DELETE recorded.
const stubApps = (apps: Record<string, { machines: unknown[]; volumes?: (string | { id: string; state: string })[] }>) => {
    const deleted: string[] = [];
    stubGlobal(`fetch`, (url: URL | string, init?: RequestInit) => {
        const target = String(url);
        if (init?.method === `DELETE`) {
            deleted.push(target.replace(`https://api.machines.dev/v1/apps/`, ``).replace(`?force=true`, ``));
            return Promise.resolve(new Response(`{}`));
        }
        const [, app, kind] = /\/apps\/([^/]+)\/(machines|volumes)$/.exec(target) ?? [];
        const held = apps[app ?? ``];
        if (held === undefined) {
            return Promise.resolve(new Response(`{"error":"not found"}`, { status: 404 }));
        }
        const body = kind === `machines` ? held.machines : (held.volumes ?? [`vol-row`]).map((volume) => (typeof volume === `string` ? { id: volume, state: `created` } : volume));
        return Promise.resolve(new Response(JSON.stringify(body)));
    });
    return deleted;
};

afterEach(() => {
    unstubAllGlobals();
    corrected.mockReset();
});

describe(`sweepHostedAppShapes`, () => {
    it(`destroys a machine of ours the row does not name, and leaves the row's machine and every volume`, async () => {
        const deleted = stubApps({
            "intentic-sbx-a": { machines: [machine(`m-row`, INSTANCE), machine(`m-stray`, INSTANCE)], volumes: [`vol-row`, `vol-old`] },
        });
        const report = await sweepHostedAppShapes(prismaWith([row(`intentic-sbx-a`)]), config, logger);
        expect(deleted).toEqual([`intentic-sbx-a/machines/m-stray`]);
        expect(report).toMatchObject({ apps: 1, destroyed: [`intentic-sbx-a/m-stray`], strayVolumes: [`intentic-sbx-a/vol-old`], waiting: 0 });
    });

    it.each<[string, unknown[], Record<string, unknown>, object]>([
        [
            `machines another deployment or nobody stamped`,
            [machine(`m-row`, INSTANCE), machine(`m-theirs`, `deadbeefcafe`), machine(`m-nobody`, undefined)],
            {},
            { foreignMachines: [`intentic-sbx-a/m-theirs`, `intentic-sbx-a/m-nobody`] },
        ],
        // A provision or an adoption may be making it right now.
        [`a machine made minutes ago`, [machine(`m-row`, INSTANCE), machine(`m-new`, INSTANCE, 2)], {}, {}],
        // The row may be the stale half: the health sweep's machine read settles that before anything here acts.
        [
            `an app whose row names a machine the provider does not list`,
            [machine(`m-other`, INSTANCE)],
            {},
            { rowMachineMissing: [`intentic-sbx-a`] },
        ],
        [`an app a move is changing`, [machine(`m-row`, INSTANCE), machine(`m-next`, INSTANCE)], { migratingId: `mig1` }, { waiting: 1 }],
    ])(`destroys nothing of %s`, async (_, machines, over, report) => {
        const deleted = stubApps({ "intentic-sbx-a": { machines } });
        expect(await sweepHostedAppShapes(prismaWith([row(`intentic-sbx-a`, over)]), config, logger)).toMatchObject({ destroyed: [], ...report });
        expect(deleted).toEqual([]);
    });

    // Fly moved the machine to another host: same machine, its files on a disk with a new id, the old one being deleted.
    describe(`a machine that mounts another disk than its row names`, () => {
        const moved = (state = `created`) => ({
            "intentic-sbx-a": {
                machines: [machine(`m-row`, INSTANCE, 120, `vol-moved`)],
                volumes: [
                    { id: `vol-row`, state: `pending_destroy` },
                    { id: `vol-moved`, state },
                ],
            },
        });

        it(`has its row corrected, and neither disk reported`, async () => {
            const deleted = stubApps(moved());
            const report = await sweepHostedAppShapes(prismaWith([row(`intentic-sbx-a`)]), config, logger);
            expect(corrected.mock.calls).toEqual([
                [{ where: { appName: `intentic-sbx-a`, machineId: `m-row`, volumeId: `vol-row` }, data: { volumeId: `vol-moved` } }],
            ]);
            expect(report).toMatchObject({ followedVolumes: [`intentic-sbx-a/vol-moved`], strayVolumes: [] });
            expect(deleted).toEqual([]);
        });

        it(`is not said to be corrected when the row changed meanwhile`, async () => {
            stubApps(moved());
            expect((await sweepHostedAppShapes(prismaWith([row(`intentic-sbx-a`)], 0), config, logger)).followedVolumes).toEqual([]);
        });

        it(`keeps its row when the disk it mounts is itself being destroyed`, async () => {
            stubApps(moved(`pending_destroy`));
            await sweepHostedAppShapes(prismaWith([row(`intentic-sbx-a`)]), config, logger);
            expect(corrected).not.toHaveBeenCalled();
        });
    });

    it(`destroys no more than its cap in one pass, and defers the rest`, async () => {
        const apps = Object.fromEntries(
            Array.from({ length: 12 }, (_, index) => [
                `intentic-sbx-k${index}z`,
                { machines: [machine(`m-row`, INSTANCE), machine(`m-stray`, INSTANCE)] },
            ]),
        );
        const deleted = stubApps(apps);
        const report = await sweepHostedAppShapes(prismaWith(Object.keys(apps).map((app) => row(app))), config, logger);
        expect(deleted).toHaveLength(APP_SHAPE_DESTROYS_PER_PASS);
        expect(report.deferred).toHaveLength(12 - APP_SHAPE_DESTROYS_PER_PASS);
    });

    it(`counts an app the provider will not list as waiting, and carries on with the rest`, async () => {
        const deleted = stubApps({ "intentic-sbx-b": { machines: [machine(`m-row`, INSTANCE), machine(`m-stray`, INSTANCE)] } });
        const report = await sweepHostedAppShapes(prismaWith([row(`intentic-sbx-a`), row(`intentic-sbx-b`)]), config, logger);
        expect(report.waiting).toBe(1);
        expect(deleted).toEqual([`intentic-sbx-b/machines/m-stray`]);
    });
});
