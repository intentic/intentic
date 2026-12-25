import { WORKSPACE_ROOT } from "@intentic/constants";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import type { PrismaClient } from "@intentic/prisma";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { CLEAR_STATE_PLAN, installFakeFly } from "@intentic/testing/fly-fake";
import type { Config } from "../../../config.js";
import { checkingIn, fakeHostedAppLock, testIngressConfig } from "../../../testing.js";
import { BUILD_ENV, BUILD_PATHS } from "./hosted-build-script.js";
import { HostedBuildRefused, reconcileHostedBuilds, reportHostedBuild, requestHostedBuild, sweepHostedBuilds } from "./hosted-build.js";
import { rebuildOnMovedBase } from "./base-rebuild.js";
import { hostedInstanceId } from "../hosted.js";
import { forgetHostedImage } from "./hosted-image.js";
import { STATE_PROBE_ENV } from "../gate/state-gate.js";
import { ENV_PROJECT_DIR } from "../hosted-project.js";
import * as timersPromisesOriginal from "node:timers/promises";

// The state gate holds the app's lock around a swap; the in-process one stands in for Postgres's.
jest.doMock(`../hosted-app-lock.js`, () => ({ withHostedAppLock: fakeHostedAppLock }));

/* The settle between a machine's config update and its start (hosted.ts SETTLE_MS) is half a second of real time in production, polled up to sixty times. */
jest.doMock("node:timers/promises", () => ({
    ...timersPromisesOriginal,
    setTimeout: async () => undefined,
}));

/* THE BRAKES, PINNED. */

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as never;

const BASE = `ghcr.io/intentic/sandbox:stable`;
const config = (over?: Partial<Config[`hosted`]>): Config =>
    ({
        webOrigin: `https://app.test`,
        google: { clientId: `gcid` },
        identity: { signingKey: `` },
        betterAuth: { secret: `s` },
        api: { url: `https://api.test` },
        secrets: { key: `` },
        // Real signing key; machine config carries its public half, derived at compose.
        ingress: { ...testIngressConfig },
        hosted: {
            flyApiToken: `fly`,
            flyOrg: `intentic`,
            region: `iad`,
            regionEu: `arn`,
            appPrefix: `intentic-sbx`,
            image: BASE,
            cpus: 4,
            memoryMb: 4096,
            volumeGb: 10,
            perUser: 1,
            idleStopMinutes: 20,
            monthlyHours: 40,
            newAccountDays: 0,
            newAccountHours: 0,
            idleDays: 21,
            idleWarnDays: 14,
            poolSize: 1,
            builderImage: `docker.io/moby/buildkit:v0.20.2`,
            builderCpuKind: `shared`,
            builderCpus: 4,
            builderMemoryMb: 4096,
            buildTimeoutMinutes: 30,
            buildsPerDay: 5,
            buildConcurrency: 4,
            buildMinutesPerDay: 600,
            ...over,
        },
        hostedPlan: { compEmails: `` },
    }) as unknown as Config;

const OVERLAY = `# Composed by the intentic sandbox daemon: do not edit by hand.\n\nFROM ${BASE}\n\n# ---- custom (owner-approved) ----\nRUN apt-get install -y gnucobol\n`;
const HASH = sha256Hex(OVERLAY);
const DIGEST = `sha256:${`d`.repeat(64)}`;
// The digests `:stable` has named: the base an overlay was built on, and the release it names since.
const OLD_BASE = `sha256:${`1`.repeat(64)}`;
const NEW_BASE = `sha256:${`2`.repeat(64)}`;

const owner = { id: `u1`, email: `owner@example.com` };
const machineRow = (over: Record<string, unknown> = {}) => ({
    id: `h1`,
    sandboxId: `s1`,
    appName: `intentic-sbx-abc`,
    machineId: `m1`,
    volumeId: `vol_1`,
    region: `iad`,
    warm: false,
    wokeAt: null,
    idleWarnedAt: null,
    tier: `free`,
    cpuKind: `shared`,
    cpus: 4,
    memoryMb: 4096,
    volumeGb: 10,
    image: null,
    baseImage: null,
    baseDigest: null,
    environmentHash: null,
    buildingId: null,
    skippedDigest: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    sandbox: { token: `tok`, owner },
    ...over,
});
const buildRow = (over: Record<string, unknown> = {}) => ({
    id: `b1`,
    hostedMachineId: `h1`,
    hash: HASH,
    baseImage: BASE,
    baseDigest: null,
    content: OVERLAY,
    state: `building`,
    image: `registry.fly.io/intentic-sbx-abc:env`,
    digest: null,
    builderMachineId: `mb1`,
    builderInstanceId: `i1`,
    secretHash: sha256Hex(`s3cret`),
    tokenId: `lat-1`,
    requestedBy: owner.email,
    exitCode: null,
    log: null,
    error: null,
    minutes: null,
    // 2.5 minutes ago: rounds up to 3 regardless of clock drift before the assertion.
    createdAt: new Date(Date.now() - 150_000),
    updatedAt: new Date(),
    finishedAt: null,
    machine: machineRow(),
    ...over,
});

const request = (over: Partial<Parameters<typeof requestHostedBuild>[3]> = {}) => ({
    sandboxId: `s1`,
    ownerId: owner.id,
    ownerEmail: owner.email,
    hash: HASH,
    content: OVERLAY,
    requestedBy: owner.email,
    ...over,
});

// Every model the module touches, stubbed to a harmless default; each case overrides only what it's testing.
const fakePrisma = (overrides: Record<string, Record<string, ReturnType<typeof jest.fn>>> = {}) =>
    ({
        hostedPlan: { findUnique: jest.fn().mockResolvedValue(null), ...overrides[`hostedPlan`] },
        // The meter's read of the owner's month: nothing spent unless a case says so.
        hostedUsage: { groupBy: jest.fn().mockResolvedValue([]), upsert: jest.fn().mockResolvedValue({}), ...overrides[`hostedUsage`] },
        // The owner as the meter reads them: an account with no comp and no newcomer ramp to apply.
        user: { findUnique: jest.fn().mockResolvedValue(null), ...overrides[`user`] },
        hostedMachine: {
            findUnique: jest.fn().mockResolvedValue(machineRow()),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            update: jest.fn().mockResolvedValue({}),
            findMany: jest.fn().mockResolvedValue([]),
            ...overrides[`hostedMachine`],
        },
        hostedBuild: {
            count: jest.fn().mockResolvedValue(0),
            aggregate: jest.fn().mockResolvedValue({ _sum: { minutes: null } }),
            findFirst: jest.fn().mockResolvedValue(null),
            findUnique: jest.fn().mockResolvedValue(null),
            findMany: jest.fn().mockResolvedValue([]),
            create: jest.fn().mockImplementation(({ data }: { data: Record<string, unknown> }) =>
                Promise.resolve(
                    buildRow({
                        ...data,
                        createdAt: new Date(),
                        finishedAt: null,
                        exitCode: null,
                        log: null,
                        error: null,
                        minutes: null,
                        digest: null,
                    }),
                ),
            ),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            update: jest.fn().mockResolvedValue({}),
            deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
            ...overrides[`hostedBuild`],
        },
        // A swap's gate waits for the sandbox to check in after the start; this one does, every time.
        sandbox: { findUnique: checkingIn(), ...overrides[`sandbox`] },
    }) as unknown as PrismaClient;

// Fly's two APIs behind one fetch: the Machines REST client and the GraphQL token mint, recorded per call.
const stubFetch = (routes: { match: (method: string, url: string) => boolean; respond: (body: unknown) => Response }[]) => {
    const calls: { method: string; url: string; body?: unknown }[] = [];
    stubGlobal(`fetch`, (url: URL | string, init?: RequestInit): Promise<Response> => {
        const method = init?.method ?? `GET`;
        const body = typeof init?.body === `string` ? (JSON.parse(init.body) as unknown) : undefined;
        calls.push({ method, url: String(url), body });
        const route = routes.find((candidate) => candidate.match(method, String(url)));
        if (!route) {
            throw new Error(`unexpected fetch: ${method} ${String(url)}`);
        }
        return Promise.resolve(route.respond(body));
    });
    return calls;
};
const json = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status });

// The registry beside Fly, answering which digest `:stable` names now.
const registryRoute = (digest: string) => ({
    match: (method: string, url: string) => method === `HEAD` && url.includes(`/v2/intentic/sandbox/manifests/`),
    respond: () => new Response(null, { status: 200, headers: { "docker-content-digest": digest } }),
});

// New tokens come from Machines; only legacy token revocation uses GraphQL.
const tokenRoute = () => ({
    match: (_method: string, url: string) => url.endsWith(`/deploy_token`) || url === `https://api.fly.io/graphql`,
    respond: (body: unknown) => {
        if (`expiry` in (body as Record<string, unknown>)) {
            return json({ token: `fm2_deploy` });
        }
        return json({ data: { deleteLimitedAccessToken: { token: `x` } } });
    },
});

// The stock image the sandbox's machine was provisioned on, and that machine on the shared Fly fake, which models the
// state gate's probe (exec, stop, start) as the hand-written routes above cannot. GraphQL (legacy token revocation)
// is answered beside it.
const STOCK = `ghcr.io/intentic/sandbox@sha256:${`a`.repeat(64)}`;
const sandboxFly = (state: `started` | `stopped`) => {
    const graphql = tokenRoute();
    // Every legacy token revocation body sent.
    const sent: { query: string; variables?: unknown }[] = [];
    const fly = installFakeFly((name, value) => stubGlobal(name, value), {
        passThrough: (_input, init) => {
            const body = JSON.parse(String(init?.body ?? `{}`)) as { query: string; variables?: unknown };
            sent.push(body);
            return Promise.resolve(graphql.respond(body));
        },
    });
    fly.apps.add(`intentic-sbx-abc`);
    const at = new Date().toISOString();
    fly.machines.set(`m1`, {
        id: `m1`,
        app: `intentic-sbx-abc`,
        region: `iad`,
        state,
        config: { image: STOCK, env: {} },
        createdAt: at,
        updatedAt: at,
    });
    return Object.assign(fly, { graphql: sent });
};
// SAFETY: the fake holds the config fly.ts last wrote, which is a FlyMachineConfig.
const configOf = (fly: ReturnType<typeof sandboxFly>) => fly.machines.get(`m1`)?.config as { image: string; env: Record<string, string>; guest: unknown };

afterEach(() => {
    unstubAllGlobals();
    // The resolved-image memo: a case that answers a registry would otherwise hand its digest to the cases after it.
    forgetHostedImage();
});

describe(`requesting a build: every refusal spends nothing`, () => {
    // A refusal must leave no Fly calls, no guard taken, and no row written.
    const outcome = async (prisma: PrismaClient, cfg: Config, over: Partial<Parameters<typeof requestHostedBuild>[3]> = {}) => {
        const calls = stubFetch([]);
        const code = await requestHostedBuild(prisma, cfg, logger, request(over)).then(
            () => `started`,
            (error: unknown) => (error instanceof HostedBuildRefused ? error.code : `threw`),
        );
        return {
            code,
            fetches: calls.length,
            guards: (prisma.hostedMachine.updateMany as ReturnType<typeof jest.fn>).mock.calls.length,
            rows: (prisma.hostedBuild.create as ReturnType<typeof jest.fn>).mock.calls.length,
        };
    };
    const content = (text: string) => ({ content: text, hash: sha256Hex(text) });
    const running = (count: number, over: Record<string, ReturnType<typeof jest.fn>> = {}) =>
        fakePrisma({ hostedBuild: { count: jest.fn().mockResolvedValueOnce(0).mockResolvedValue(count), ...over } });
    it.each<[string, string, PrismaClient, Partial<Config[`hosted`]>, Parameters<typeof request>[0]]>([
        [`off`, `the operator set no daily allowance`, fakePrisma(), { buildsPerDay: 0 }, {}],
        [
            `no-machine`,
            `the platform runs no machine for it`,
            fakePrisma({ hostedMachine: { findUnique: jest.fn().mockResolvedValue(null) } }),
            {},
            {},
        ],
        [`mismatch`, `the content no longer hashes to what the owner reviewed`, fakePrisma(), {}, { content: `${OVERLAY}RUN echo smuggled\n` }],
        [`invalid`, `the overlay is off the official image`, fakePrisma(), {}, content(`FROM alpine:3.20\nRUN true\n`)],
        [`invalid`, `the overlay has more than RUN and ENV in it`, fakePrisma(), {}, content(`FROM ${BASE}\nCOPY . /work\n`)],
        [
            `busy`,
            `a build is in flight already`,
            fakePrisma({ hostedMachine: { findUnique: jest.fn().mockResolvedValue(machineRow({ buildingId: `b0` })) } }),
            {},
            {},
        ],
        [
            `daily`,
            `the owner's builds for the day are spent`,
            fakePrisma({ hostedBuild: { count: jest.fn().mockResolvedValue(5) } }),
            { buildConcurrency: 9 },
            {},
        ],
        [`busy`, `the platform builds as many as it may at once`, running(4), {}, {}],
        // 500 finished + 3 x 30 running + 30 for this one = 620 > 600.
        [
            `ceiling`,
            `the platform's minutes for the day are spent, counting builds still running`,
            running(3, { aggregate: jest.fn().mockResolvedValue({ _sum: { minutes: 500 } }) }),
            {},
            {},
        ],
        // Ten minutes of the free hours left, and a build that could take thirty.
        [
            `budget`,
            `the owner's remaining hours are under the timeout`,
            fakePrisma({
                hostedUsage: { groupBy: jest.fn().mockResolvedValue([{ sandboxId: `s1`, tier: `free`, _sum: { minutes: 40 * 60 - 10 } }]) },
                hostedMachine: { findMany: jest.fn().mockResolvedValue([machineRow()]) },
            }),
            {},
            {},
        ],
    ])(`refuses as %s when %s`, async (code, _, prisma, cfg, over) => {
        expect(await outcome(prisma, config(cfg), over)).toEqual({ code, fetches: 0, guards: 0, rows: 0 });
    });
});

describe(`requesting a build: the start`, () => {
    it(`wins the row's guard, mints an app-scoped token, and creates the builder with the pinned recipe`, async () => {
        const calls = stubFetch([
            tokenRoute(),
            {
                match: (method, url) => method === `POST` && url.endsWith(`/apps/intentic-sbx-abc/machines`),
                respond: () => json({ id: `mb1`, state: `created`, instance_id: `i1` }),
            },
        ]);
        const prisma = fakePrisma();
        const state = await requestHostedBuild(prisma, config({ image: `ghcr.io/intentic/sandbox:1.60.0` }), logger, request());
        expect(state.state).toBe(`building`);
        expect(state.hash).toBe(HASH);
        expect(prisma.hostedMachine.updateMany).toHaveBeenCalledWith({
            where: { id: `h1`, buildingId: null },
            data: { buildingId: expect.any(String) },
        });
        const mint = calls.find((call) => call.url.endsWith(`/apps/intentic-sbx-abc/deploy_token`));
        expect(mint).toMatchObject({ method: `POST`, body: { expiry: `45m` } });
        expect(calls.some((call) => call.url === `https://api.fly.io/graphql`)).toBe(false);
        const create = calls.find((call) => call.method === `POST` && call.url.endsWith(`/machines`))!.body as {
            config: {
                mounts: unknown[];
                files: { guest_path: string; raw_value: string }[];
                env: Record<string, string>;
                metadata: Record<string, string>;
            };
        };
        // The sandbox's own disk is never within the builder's reach.
        expect(create.config.mounts).toEqual([]);
        expect(create.config.metadata).toEqual({ intentic_role: `build`, intentic_sandbox: `s1`, intentic_platform: hostedInstanceId(config()) });
        const files = Object.fromEntries(
            create.config.files.map((file) => [file.guest_path, Buffer.from(file.raw_value, `base64`).toString(`utf8`)]),
        );
        // FROM is rewritten to the pinned image; everything else must stay byte-identical to what was approved.
        expect(files[BUILD_PATHS.dockerfile]).toBe(OVERLAY.replace(`FROM ${BASE}`, `FROM ghcr.io/intentic/sandbox:1.60.0`));
        expect(JSON.parse(files[BUILD_PATHS.dockerConfig]!)).toEqual({
            auths: { "registry.fly.io": { auth: Buffer.from(`x:fm2_deploy`).toString(`base64`) } },
        });
        expect(create.config.env[BUILD_ENV.image]).toBe(`registry.fly.io/intentic-sbx-abc:env`);
        expect(create.config.env[BUILD_ENV.reportUrl]).toMatch(/^https:\/\/api\.test\/sandbox\/hosted-build-report\/[0-9a-f-]+$/);
        const created = (prisma.hostedBuild.create as ReturnType<typeof jest.fn>).mock.calls[0]?.[0] as { data: Record<string, unknown> };
        expect(created.data).toMatchObject({
            state: `building`,
            hash: HASH,
            content: OVERLAY,
            baseImage: `ghcr.io/intentic/sandbox:1.60.0`,
            tokenId: null,
            builderMachineId: `mb1`,
        });
        expect(created.data[`secretHash`]).toBe(sha256Hex(create.config.env[BUILD_ENV.secret]!));
        expect(String(created.data[`secretHash`])).not.toBe(create.config.env[BUILD_ENV.secret]);
    });

    it(`releases the guard and destroys the builder when the start fails after the machine was made`, async () => {
        const calls = stubFetch([
            tokenRoute(),
            { match: (method, url) => method === `POST` && url.endsWith(`/machines`), respond: () => json({ id: `mb1`, state: `created` }) },
            { match: (method, url) => method === `DELETE` && url.includes(`/machines/mb1`), respond: () => json({ ok: true }) },
        ]);
        const prisma = fakePrisma({ hostedBuild: { create: jest.fn().mockRejectedValue(new Error(`db down`)) } });
        await expect(requestHostedBuild(prisma, config(), logger, request())).rejects.toThrow(`db down`);
        const releases = (prisma.hostedMachine.updateMany as ReturnType<typeof jest.fn>).mock.calls.map(
            (call) => call[0] as { data: { buildingId: string | null } },
        );
        expect(releases.at(-1)?.data.buildingId).toBeNull();
        expect(calls.some((call) => call.method === `DELETE`)).toBe(true);
    });

    it(`answers the standing build for a recipe the machine already runs on the base the platform's image names now`, async () => {
        const calls = stubFetch([registryRoute(OLD_BASE)]);
        const built = buildRow({ state: `built`, digest: DIGEST, finishedAt: new Date() });
        const prisma = fakePrisma({
            hostedMachine: {
                findUnique: jest.fn().mockResolvedValue(
                    machineRow({
                        environmentHash: HASH,
                        baseImage: BASE,
                        baseDigest: OLD_BASE,
                        image: `registry.fly.io/intentic-sbx-abc@${DIGEST}`,
                    }),
                ),
            },
            hostedBuild: { findFirst: jest.fn().mockResolvedValue(built) },
        });
        expect((await requestHostedBuild(prisma, config(), logger, request())).state).toBe(`built`);
        // The registry was asked which base `:stable` names; nothing was built, swapped or even asked of Fly.
        expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([`HEAD https://ghcr.io/v2/intentic/sandbox/manifests/stable`]);
    });

    /* `:stable` IS A MOVING TAG: the same string names a new release, so "already on the current base" is a digest
     * question. The same recipe on a moved base is built again, FROM the digest the tag names now, and that digest kept. */
    it(`builds the same recipe again when :stable names a new base under the same tag, pinned to that base`, async () => {
        const calls = stubFetch([
            registryRoute(NEW_BASE),
            tokenRoute(),
            {
                match: (method, url) => method === `POST` && url.endsWith(`/apps/intentic-sbx-abc/machines`),
                respond: () => json({ id: `mb1`, state: `created` }),
            },
        ]);
        const prisma = fakePrisma({
            hostedMachine: {
                findUnique: jest.fn().mockResolvedValue(
                    machineRow({
                        environmentHash: HASH,
                        baseImage: BASE,
                        baseDigest: OLD_BASE,
                        image: `registry.fly.io/intentic-sbx-abc@${DIGEST}`,
                    }),
                ),
            },
        });
        expect((await requestHostedBuild(prisma, config(), logger, request())).state).toBe(`building`);
        // SAFETY: the stubbed create is a jest.fn, and its first argument is the row the module wrote.
        const created = (prisma.hostedBuild.create as ReturnType<typeof jest.fn>).mock.calls[0]?.[0] as { data: Record<string, unknown> };
        expect(created.data).toMatchObject({ hash: HASH, baseImage: BASE, baseDigest: NEW_BASE });
        // SAFETY: the builder's create call carries the machine config fly.ts sent, files included.
        const builder = calls.find((call) => call.method === `POST` && call.url.endsWith(`/machines`))?.body as {
            config: { files: { guest_path: string; raw_value: string }[] };
        };
        const dockerfile = builder.config.files.find((file) => file.guest_path === BUILD_PATHS.dockerfile)?.raw_value ?? ``;
        expect(Buffer.from(dockerfile, `base64`).toString(`utf8`)).toBe(OVERLAY.replace(`FROM ${BASE}`, `FROM ${BASE}@${NEW_BASE}`));
    });

    // A build of this recipe on the base `:stable` named before is not this recipe on the base it names now.
    it(`does not reuse a build on a base the tag no longer names`, async () => {
        stubFetch([
            registryRoute(NEW_BASE),
            tokenRoute(),
            {
                match: (method, url) => method === `POST` && url.endsWith(`/apps/intentic-sbx-abc/machines`),
                respond: () => json({ id: `mb1`, state: `created` }),
            },
        ]);
        const stale = buildRow({ state: `built`, digest: DIGEST, baseDigest: OLD_BASE, finishedAt: new Date() });
        const prisma = fakePrisma({ hostedBuild: { findFirst: jest.fn().mockResolvedValue(stale) } });
        expect((await requestHostedBuild(prisma, config(), logger, request())).state).toBe(`building`);
        expect(prisma.hostedBuild.create).toHaveBeenCalledTimes(1);
    });

    it(`re-applies an image already built for this recipe and base instead of building it again`, async () => {
        const fly = sandboxFly(`stopped`);
        const built = buildRow({ state: `built`, digest: DIGEST, finishedAt: new Date() });
        const prisma = fakePrisma({ hostedBuild: { findFirst: jest.fn().mockResolvedValue(built) } });
        expect((await requestHostedBuild(prisma, config(), logger, request())).state).toBe(`built`);
        expect(fly.called(`POST`, `/apps/intentic-sbx-abc/machines`)).toEqual([]);
        const applied = configOf(fly);
        expect(applied.image).toBe(`registry.fly.io/intentic-sbx-abc@${DIGEST}`);
        expect(applied.env[`SANDBOX_ENVIRONMENT_HASH`]).toBe(HASH);
        expect(applied.env[`SANDBOX_BASE_IMAGE`]).toBe(BASE);
        // Asked first: the new image's planner ran over this volume before its config was applied.
        expect(fly.called(`POST`, `/machines/m1/exec`)).toHaveLength(1);
        // Stopped stays stopped: the probe ran and was stopped again, and nothing booted the daemon.
        expect(fly.machines.get(`m1`)?.state).toBe(`stopped`);
        expect(applied.env[STATE_PROBE_ENV]).toBeUndefined();
    });
});

// What the first verdict wrote on the build's row.
// SAFETY: the stubbed updateMany is a jest.fn, and its first argument is the write the module made.
const verdictOf = (prisma: PrismaClient) =>
    ((prisma.hostedBuild.updateMany as ReturnType<typeof jest.fn>).mock.calls[0]?.[0] as { data: Record<string, unknown> } | undefined)?.data;

describe(`the builder's report`, () => {
    const withBuild = (row: ReturnType<typeof buildRow>, over: Record<string, Record<string, ReturnType<typeof jest.fn>>> = {}) =>
        fakePrisma({ ...over, hostedBuild: { findUnique: jest.fn().mockResolvedValue(row), ...over[`hostedBuild`] } });

    it(`answers unknown, forbidden and stale without touching anything`, async () => {
        const calls = stubFetch([]);
        expect(await reportHostedBuild(fakePrisma(), config(), logger, `nope`, `s3cret`, { exitCode: 0, digest: DIGEST, log: `` })).toBe(`unknown`);
        expect(await reportHostedBuild(withBuild(buildRow()), config(), logger, `b1`, `wrong`, { exitCode: 0, digest: DIGEST, log: `` })).toBe(
            `forbidden`,
        );
        expect(
            await reportHostedBuild(withBuild(buildRow({ state: `built` })), config(), logger, `b1`, `s3cret`, {
                exitCode: 0,
                digest: DIGEST,
                log: ``,
            }),
        ).toBe(`stale`);
        expect(calls).toHaveLength(0);
    });

    it(`on success: records the verdict once, charges the minutes, destroys the builder, revokes a legacy token, boots the image`, async () => {
        const fly = sandboxFly(`stopped`);
        const prisma = withBuild(buildRow());
        expect(await reportHostedBuild(prisma, config(), logger, `b1`, `s3cret`, { exitCode: 0, digest: DIGEST, log: `#1 DONE\n` })).toBe(`done`);
        // The guard on the state is what records it once.
        expect(prisma.hostedBuild.updateMany).toHaveBeenCalledWith({
            where: { id: `b1`, state: `building` },
            data: expect.objectContaining({ state: `built`, exitCode: 0, digest: DIGEST, log: `#1 DONE\n`, minutes: 3 }),
        });
        // Build minutes are charged the same way a session stretch is, to the hours the sandbox spends (a free machine:
        // the account's free hours) and to the account beside it, so releasing the machine does not erase them.
        expect(prisma.hostedUsage.upsert).toHaveBeenCalledWith(
            expect.objectContaining({
                create: expect.objectContaining({ sandboxId: `s1`, ownerId: `u1`, tier: `free`, minutes: 3 }),
                update: { minutes: { increment: 3 } },
            }),
        );
        expect(fly.called(`DELETE`, `/machines/mb1`)).toHaveLength(1);
        expect(fly.called(`DELETE`, `/machines/mb1`)[0]?.url).toMatch(/\?force=true$/u);
        // The builder's deploy token is revoked by its id, and the row forgets it.
        const revoke = fly.graphql.find((body) => body.query.includes(`deleteLimitedAccessToken`));
        expect(revoke?.variables).toEqual({ input: { id: `lat-1` } });
        expect(prisma.hostedBuild.update).toHaveBeenCalledWith({ where: { id: `b1` }, data: { tokenId: null } });
        expect(prisma.hostedMachine.updateMany).toHaveBeenCalledWith({ where: { id: `h1`, buildingId: `b1` }, data: { buildingId: null } });
        const applied = configOf(fly);
        expect(applied.image).toBe(`registry.fly.io/intentic-sbx-abc@${DIGEST}`);
        expect(applied.env[`SANDBOX_ENVIRONMENT_HASH`]).toBe(HASH);
        // What the machine now holds, written by the gate in one update: the overlay's facts, the stock image it replaced as
        // the way back, and the overlay ON TRIAL, since nothing has started it yet; its next wake judges it. The switch also
        // resets the post-update probation: no watch started yet, no strikes counted against the new image.
        expect(prisma.hostedMachine.update).toHaveBeenCalledWith({
            where: { id: `h1` },
            data: {
                image: `registry.fly.io/intentic-sbx-abc@${DIGEST}`,
                baseImage: BASE,
                baseDigest: null,
                environmentHash: HASH,
                previousImage: STOCK,
                previousEnvironmentHash: null,
                unprovenImage: `registry.fly.io/intentic-sbx-abc@${DIGEST}`,
                skippedDigest: null,
                probationSince: null,
                probationStrikes: 0,
            },
        });
        expect(fly.machines.get(`m1`)?.state).toBe(`stopped`);
    });

    // Nothing but the machine's own environment records the folder a project's machine was made for, so it rides over from
    // the config the build's replaces; its size is its row's, whatever the plan gives today. A Machines deploy token expires by itself: nothing is revoked over GraphQL.
    it(`on a running machine, starts it again on the new image, a project's folder and its size kept`, async () => {
        const fly = sandboxFly(`started`);
        const held = fly.machines.get(`m1`);
        fly.machines.set(`m1`, { ...held!, config: { ...held!.config, env: { [ENV_PROJECT_DIR]: `${WORKSPACE_ROOT}/my-app` } } });
        const prisma = withBuild(buildRow({ tokenId: null, machine: machineRow({ cpus: 2, memoryMb: 8192 }) }));
        expect(await reportHostedBuild(prisma, config(), logger, `b1`, `s3cret`, { exitCode: 0, digest: DIGEST, log: `` })).toBe(`done`);
        expect(fly.graphql).toEqual([]);
        expect(configOf(fly).guest).toEqual({ cpu_kind: `shared`, cpus: 2, memory_mb: 8192 });
        expect([configOf(fly).image, configOf(fly).env[ENV_PROJECT_DIR]]).toEqual([
            `registry.fly.io/intentic-sbx-abc@${DIGEST}`,
            `${WORKSPACE_ROOT}/my-app`,
        ]);
        expect(fly.machines.get(`m1`)?.state).toBe(`started`);
    });

    // The state gate's refusal reaches the owner where every failed switch already does: the build's own error.
    it(`leaves the machine on its image and says why when the new one cannot convert this sandbox's state`, async () => {
        const fly = sandboxFly(`started`);
        fly.commands.answer = () => ({
            exit_code: 0,
            stdout: `${JSON.stringify({ ...CLEAR_STATE_PLAN, ok: false, failures: [{ document: `notes/theme.json`, detail: `theme: not a colour` }] })}\n`,
            stderr: ``,
        });
        const prisma = withBuild(buildRow());
        expect(await reportHostedBuild(prisma, config(), logger, `b1`, `s3cret`, { exitCode: 0, digest: DIGEST, log: `` })).toBe(`done`);
        expect(configOf(fly).image).toBe(STOCK);
        expect(fly.machines.get(`m1`)?.state).toBe(`started`);
        expect(prisma.hostedMachine.update).not.toHaveBeenCalled();
        expect(prisma.hostedBuild.update).toHaveBeenCalledWith({
            where: { id: `b1` },
            data: {
                error: `built, but the machine could not be switched to it: intentic 9.9.9 cannot convert this sandbox's stored state, so the update was stopped before it began and the sandbox stays on the version it had (notes/theme.json: theme: not a colour)`,
            },
        });
    });

    it.each([
        [`the build failed`, 100],
        [`the builder names no image it pushed`, 0],
    ])(`when %s: records the exit, the log and a reason, charges the minutes, and leaves the machine alone`, async (_, exitCode) => {
        const calls = stubFetch([tokenRoute(), { match: (method) => method === `DELETE`, respond: () => json({ ok: true }) }]);
        const prisma = withBuild(buildRow());
        const report = { exitCode, digest: undefined, log: `E: Unable to locate package gnucobol\n` };
        expect(await reportHostedBuild(prisma, config(), logger, `b1`, `s3cret`, report)).toBe(`done`);
        expect(verdictOf(prisma)).toMatchObject({
            state: `failed`,
            exitCode,
            error: expect.stringContaining(`without pushing an image`),
            log: report.log,
        });
        expect(prisma.hostedUsage.upsert).toHaveBeenCalledTimes(1);
        expect(calls.some((call) => call.method === `POST` && call.url.endsWith(`/machines/m1`))).toBe(false);
        expect(prisma.hostedMachine.update).not.toHaveBeenCalled();
    });
});

describe(`the reconcile`, () => {
    const building = (over: Record<string, unknown> = {}) =>
        fakePrisma({ hostedBuild: { findMany: jest.fn().mockResolvedValue([buildRow(over)]), findFirst: jest.fn().mockResolvedValue(null) } });
    const appMachines = (ids: string[]) => ({
        match: (method: string, url: string) => method === `GET` && url.endsWith(`/apps/intentic-sbx-abc/machines`),
        respond: () => json(ids.map((id) => ({ id, state: `started`, config: { metadata: {} } }))),
    });

    const oomKilled = { state: `stopped`, events: [{ type: `exit`, timestamp: 2, request: { exit_event: { exit_code: 137, oom_killed: true } } }] };
    // A builder that just stopped may have its report still on the way, and one nobody can read may be fine; past the
    // timeout neither holds, or the row would stay `building` and the owner's guard be held for good.
    it.each<[string, number, [object, number?], object | undefined]>([
        [
            `fails a build whose builder is gone from Fly`,
            2,
            [{ error: `not found` }, 404],
            { state: `failed`, error: `the builder disappeared before it reported` },
        ],
        [
            `reads the exit off a builder that stopped without reporting`,
            2,
            [oomKilled],
            { state: `failed`, exitCode: 137, error: `the builder ran out of memory` },
        ],
        [`leaves a builder that just stopped alone`, 0.5, [{ state: `stopped`, events: [] }], undefined],
        [`leaves a build alone while Fly cannot be asked`, 2, [{ error: `boom` }, 500], undefined],
        [`stops a builder past the timeout, charging no more than it`, 50, [{ state: `started`, events: [] }], { state: `failed`, minutes: 31 }],
        [`fails a build past its timeout even while Fly cannot be asked`, 50, [{ error: `boom` }, 500], { state: `failed`, minutes: 31 }],
    ])(`%s`, async (_, ageMinutes, [answer, status], verdict) => {
        const calls = stubFetch([
            tokenRoute(),
            appMachines([`m1`, `mb1`]),
            { match: (method, url) => method === `GET` && url.endsWith(`/machines/mb1`), respond: () => json({ id: `mb1`, ...answer }, status) },
            { match: (method) => method === `DELETE`, respond: () => json({ ok: true }) },
        ]);
        const prisma = building({ createdAt: new Date(Date.now() - ageMinutes * 60_000) });
        await reconcileHostedBuilds(prisma, config(), logger);
        expect(calls.some((call) => call.method === `DELETE` && call.url.endsWith(`/machines/mb1?force=true`))).toBe(verdict !== undefined);
        if (verdict === undefined) {
            expect(verdictOf(prisma)).toBeUndefined();
        } else {
            expect(verdictOf(prisma)).toMatchObject(verdict);
        }
    });

    // While a build's token is alive, its app should hold only the sandbox and this build's builder.
    it(`destroys a machine nobody made inside a building app`, async () => {
        const calls = stubFetch([
            appMachines([`m1`, `mb1`, `intruder`]),
            { match: (method, url) => method === `DELETE` && url.includes(`/machines/intruder`), respond: () => json({ ok: true }) },
            {
                match: (method, url) => method === `GET` && url.endsWith(`/machines/mb1`),
                respond: () => json({ id: `mb1`, state: `started`, events: [] }),
            },
        ]);
        await reconcileHostedBuilds(building(), config(), logger);
        expect(calls.some((call) => call.method === `DELETE` && call.url.endsWith(`/machines/intruder?force=true`))).toBe(true);
        expect(calls.some((call) => call.method === `DELETE` && call.url.includes(`/machines/mb1`))).toBe(false);
    });

    it(`opens a guard whose build is no longer building`, async () => {
        stubFetch([]);
        const prisma = fakePrisma({
            hostedBuild: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue(null) },
            hostedMachine: { findMany: jest.fn().mockResolvedValue([{ id: `h1`, buildingId: `b-old` }]) },
        });
        await reconcileHostedBuilds(prisma, config(), logger);
        expect(prisma.hostedMachine.updateMany).toHaveBeenCalledWith({ where: { id: `h1`, buildingId: `b-old` }, data: { buildingId: null } });
    });
});

/* `HOSTED_IMAGE` is `:stable`, whose string never changes while the release it names does: the overlay's base moved when the
 * digest did, and "Restart & update" rebuilds the approved recipe on the new one. */
describe(`a moved base image`, () => {
    const overlayRow = (over: Record<string, unknown>) =>
        machineRow({ image: `registry.fly.io/intentic-sbx-abc@${DIGEST}`, baseImage: BASE, baseDigest: OLD_BASE, environmentHash: HASH, ...over });
    const restart = async (row: ReturnType<typeof machineRow>, registry: string | undefined, over: Partial<Config[`hosted`]> = {}) => {
        stubFetch([
            ...(registry === undefined ? [] : [registryRoute(registry)]),
            tokenRoute(),
            { match: (method, url) => method === `POST` && url.endsWith(`/machines`), respond: () => json({ id: `mb2`, state: `created` }) },
        ]);
        const prisma = fakePrisma({
            hostedMachine: { findUnique: jest.fn().mockResolvedValue(row) },
            hostedBuild: { findFirst: jest.fn().mockResolvedValueOnce({ hash: HASH, content: OVERLAY }).mockResolvedValue(null) },
        });
        await rebuildOnMovedBase(prisma, config(over), logger, row, owner);
        // SAFETY: the stubbed create is a jest.fn, and its first argument is the row the module wrote.
        return (prisma.hostedBuild.create as ReturnType<typeof jest.fn>).mock.calls.map(([call]) => (call as { data: Record<string, unknown> }).data);
    };

    const NEXT = `ghcr.io/intentic/sandbox:1.61.0`;
    it.each<[string, Record<string, unknown>, string | undefined, Partial<Config[`hosted`]>, object]>([
        [`the platform's image is another tag`, { baseDigest: null }, undefined, { image: NEXT }, { baseImage: NEXT }],
        [`:stable names a new base under the same tag`, {}, NEW_BASE, {}, { baseImage: BASE, baseDigest: NEW_BASE }],
        // Built before digests were kept, it cannot say which base it is on: rebuilt once.
        [`its base digest was never kept`, { baseDigest: null }, NEW_BASE, {}, { baseDigest: NEW_BASE }],
    ])(`rebuilds the recipe when %s`, async (_, row, registry, over, built) => {
        expect(await restart(overlayRow(row), registry, over)).toEqual([expect.objectContaining({ requestedBy: `platform`, hash: HASH, ...built })]);
    });

    it.each<[string, ReturnType<typeof machineRow>, string | undefined]>([
        [`a stock machine`, machineRow(), NEW_BASE],
        [`one on the base :stable names`, overlayRow({}), OLD_BASE],
        // A restart must not silently undo the owner's rollback.
        [`one whose owner went back from the base :stable names`, overlayRow({ skippedDigest: NEW_BASE }), NEW_BASE],
        // Only the tag can say, and it has not changed.
        [`one whose base the registry cannot name`, overlayRow({}), undefined],
    ])(`builds nothing for %s`, async (_, row, registry) => {
        expect(await restart(row, registry)).toEqual([]);
    });
});

it(`drops old build rows but keeps the newest built one per machine`, async () => {
    const prisma = fakePrisma({
        hostedBuild: {
            findMany: jest.fn().mockResolvedValue([{ id: `keep-1` }, { id: `keep-2` }]),
            deleteMany: jest.fn().mockResolvedValue({ count: 7 }),
        },
    });
    expect(await sweepHostedBuilds(prisma, () => Date.parse(`2026-09-04T00:00:00Z`))).toBe(7);
    expect(prisma.hostedBuild.deleteMany).toHaveBeenCalledWith({
        where: { createdAt: { lt: new Date(`2026-08-05T00:00:00Z`) }, state: { not: `building` }, id: { notIn: [`keep-1`, `keep-2`] } },
    });
});
