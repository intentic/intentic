import { GOOGLE_REQUIRED_REASON, type HostedOffer } from "@intentic/api-contract";
import { generateKeyPairSync } from "node:crypto";
import { FREE_TIER, type HostedTier, PAID_TIERS, WORKSPACE_ROOT } from "@intentic/constants";
import { FLY_VOLUME_PATH } from "@intentic/sandbox-run/fly";
import { Prisma } from "@intentic/prisma";
import { call } from "@orpc/server";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import type { OrpcContext } from "../../context.js";
import type { Config } from "../../config.js";
import { heldBy } from "../../org/org-holders.js";
import { sandboxRoutes } from "../sandbox.routes.js";
import { hostOwnerId, mintReachabilityGrant, verifyReachabilityGrant } from "@intentic/sandbox-contract/ingress-contract";
import { publicKeyPemOf } from "@intentic/sandbox-contract/owner-ticket";
import { sandboxIdFromToken, sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import {
    hostedInstanceId,
    HostedAppNotOurs,
    provisionHosted,
    reapHostedOrphans,
    refreshHosted,
    rollbackHosted,
    startAfterUpdate,
    wakeHosted,
    type HostedProvisionArgs,
} from "./hosted.js";
import { HostedAlreadyProvisioned } from "./hosted-cleanup.js";
import { ENV_PROJECT_DIR } from "./hosted-project.js";
import { machineRefusal } from "../hosted-refusals.js";
import { hostedShapeFor } from "./hosted-shape.js";
import { AT_CAPACITY_MESSAGE, forgetProviderCapacity, HostedAtCapacity } from "./hosted-capacity.js";
import { forgetHostedImage } from "./build/hosted-image.js";
import { HostedMachineBusy, STATE_PROBE_ENV } from "./gate/state-gate.js";
import { CLEAR_STATE_PLAN, type FakeFly, type FakeFlyCall, type FakeFlyMachine, installFakeFly } from "@intentic/testing/fly-fake";
import { checkingIn, fakeGateRecord, fakeHostedAppLock, healthAnswer, machineAnswers, testIngressConfig } from "../../testing.js";
import { identityKeyPqOf, ingressKeyPqOf } from "../../token-signing/hybrid-keys.js";
import { DAEMON_HEALTH_COMMAND } from "./gate/daemon-health.js";
import { RECOVERY_WINDOW_MS } from "../../durations.js";
import * as timersPromisesOriginal from "node:timers/promises";

jest.doMock(`./hosted-app-lock.js`, () => ({ withHostedAppLock: fakeHostedAppLock }));

/* The settle between a machine's config update and its start (hosted.ts SETTLE_MS) is half a second of real time in production, polled up to sixty times.
 * So does the fake app lock's bounded wait: firing at once, a held lock times out. */
const pause = jest.fn(async (): Promise<undefined> => undefined);
jest.doMock("node:timers/promises", () => ({
    ...timersPromisesOriginal,
    setTimeout: pause,
}));

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as never;

// Enabled hosted config fixture; each case overrides only the fields it's testing.
const config = (over?: Record<string, unknown>): Config =>
    ({
        webOrigin: `https://app.test`,
        google: { clientId: `gcid` },
        // No identity key configured: the machine's env carries the one derived from the session secret.
        identity: { signingKey: `` },
        betterAuth: { secret: `s` },
        api: { url: `https://api.test`, trustedIpHeader: `` },
        secrets: { key: `` },
        intenticCloudflare: { apiToken: `cf`, zone: `sbx.test`, reapDryRun: true },
        ingress: { ...testIngressConfig },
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
            // The newcomer ramp and the same-source caps off: this suite's arithmetic is the month's and the slots'.
            newAccountDays: 0,
            newAccountHours: 0,
            provisionsPerIpPerDay: 0,
            provisionsPerDomainPerDay: 0,
            idleDays: 21,
            idleWarnDays: 14,
            poolSize: 1,
            // No ceiling by default; capacity tests set this to the number under test.
            maxMachines: 0,
        },
        hostedPlan: { compEmails: ``, stripeSecretKey: ``, stripePrices: `` },
        ...over,
    }) as unknown as Config;

// The cheapest rung on sale, for the one case that needs this platform to be selling something at all.
const ENTRY = PAID_TIERS[0] as HostedTier;
const PAID = ENTRY;

/* Every model the hosted routes touch, stubbed to the harmless answer, with the case's own overrides on top. */
const fakePrisma = (overrides: Record<string, Record<string, ReturnType<typeof jest.fn>>>) => {
    const prisma = {
        hostedPlan: { findUnique: jest.fn().mockResolvedValue(null) },
        // Nothing spent this month unless a test says so: the meter's one read groups the month by machine and hours.
        hostedUsage: {
            upsert: jest.fn().mockResolvedValue({}),
            groupBy: jest.fn().mockResolvedValue([]),
        },
        // In good standing, and the provision ledger accepts every row.
        user: { findUnique: jest.fn().mockResolvedValue({ hostedSuspendedAt: null, hostedSuspendedReason: null }) },
        hostedProvision: { create: jest.fn().mockResolvedValue({}), findMany: jest.fn().mockResolvedValue([]) },
        // A Google account linked, so the free lane is open (free-lane.ts), unless a test is about one without.
        account: { count: jest.fn().mockResolvedValue(1) },
        /* Two shapes. */
        $transaction: jest.fn((work: Promise<unknown>[] | ((tx: unknown) => Promise<unknown>)) =>
            typeof work === `function` ? work(prisma) : Promise.all(work),
        ),
        $executeRaw: jest.fn().mockResolvedValue(0),
        $queryRaw: jest.fn().mockResolvedValue([]),
        ...overrides,
        hostedCleanup: {
            findUnique: jest.fn().mockResolvedValue({}),
            create: jest.fn().mockResolvedValue({}),
            deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
            upsert: jest.fn().mockResolvedValue({}),
            findMany: jest.fn().mockResolvedValue([]),
            ...overrides[`hostedCleanup`],
        },
        // The reaper reads this for apps held back from a deleted sandbox; empty unless a test is about one.
        sandboxTrash: {
            findMany: jest.fn().mockResolvedValue([]),
            ...overrides[`sandboxTrash`],
        },
        // The deletion records the reaper destroys on: none unless a test says which sandboxes were deleted.
        sandboxTombstone: {
            findMany: jest.fn().mockResolvedValue([]),
            ...overrides[`sandboxTombstone`],
        },
        // Empty pool by default so tests not about the pool exercise the cold path.
        hostedPoolMachine: {
            findMany: jest.fn().mockResolvedValue([]),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            delete: jest.fn().mockResolvedValue({}),
            deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
            ...overrides[`hostedPoolMachine`],
        },
        // `findMany` is the hour meter's live read (an owner's open stretches) and the owner's plans at the row write
        // (hosted-plan.ts hostedSlotUse): none unless a test says so.
        hostedMachine: {
            update: jest.fn().mockResolvedValue({}),
            findUnique: jest.fn().mockResolvedValue(null),
            findMany: jest.fn().mockResolvedValue([]),
            count: jest.fn().mockResolvedValue(0),
            ...overrides[`hostedMachine`],
        },
        // The claim adopts the pool machine's identity onto the sandbox row inside the hand-off transaction, and
        // the slot write reads the row's owner first.
        sandbox: {
            update: jest.fn().mockResolvedValue({}),
            findUnique: jest.fn().mockResolvedValue({ tokenDigest: sha256Hex(`t0k3n`) }),
            findUniqueOrThrow: jest.fn().mockResolvedValue({ ownerId: `u1` }),
            // The reaper's "does this app's sandbox still exist" read: none unless a test says so.
            findMany: jest.fn().mockResolvedValue([]),
            ...overrides[`sandbox`],
        },
    };
    return prisma as unknown as OrpcContext[`prisma`];
};

// `respond` receives the URL so a route can answer per app; the orphan sweep asks each app about its own machines.
const stubFetch = (routes: { match: (method: string, url: string) => boolean; respond: (url: string) => Response }[]) => {
    const calls: { method: string; url: string; body?: unknown }[] = [];
    stubGlobal(`fetch`, (url: URL | string, init?: RequestInit): Promise<Response> => {
        const method = init?.method ?? `GET`;
        calls.push({ method, url: String(url), ...(typeof init?.body === `string` ? { body: JSON.parse(init.body) } : {}) });
        const route = routes.find((candidate) => candidate.match(method, String(url)));
        if (!route) {
            throw new Error(`unexpected fetch: ${method} ${String(url)}`);
        }
        return Promise.resolve(route.respond(String(url)));
    });
    return calls;
};

const json = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status });

// Fake Fly machine mirroring three real behaviours, each read off a live fleet's machine events: while replacing,
// reads return `replacing` and starts get 412; the replacement then leaves a NEW VM record that reads `created` before
// it settles; and an update leaves a stopped machine stopped until something starts it. `replacingFor` and `createdFor`
// set how many reads report each. The `created` window is the one this fake used to skip, which is exactly the window
// production kept losing machines in.
const settlingMachine = (id: string, options: { replacingFor?: number; createdFor?: number } = {}) => {
    let replacing = options.replacingFor ?? 0;
    let created = options.createdFor ?? 1;
    let started = false;
    return {
        read: () => {
            if (replacing > 0) {
                replacing -= 1;
                return json({ id, state: `replacing` });
            }
            if (!started && created > 0) {
                created -= 1;
                return json({ id, state: `created` });
            }
            return json({ id, state: started ? `started` : `stopped` });
        },
        start: () => {
            if (replacing > 0) {
                return json({ error: `failed_precondition: machine getting replaced, refusing to start` }, 412);
            }
            started = true;
            return json({ ok: true });
        },
        get started() {
            return started;
        },
    };
};

// This deployment's stamp, derived from its own API URL.
const INSTANCE = hostedInstanceId(config());
// Fly machine as the orphan sweep reads it: whose it is, and when it was made.
const flyMachine = (over: { platform?: string; ageMinutes?: number; role?: string } = {}) => ({
    id: `m1`,
    state: `stopped`,
    created_at: new Date(Date.now() - (over.ageMinutes ?? 120) * 60_000).toISOString(),
    config: { metadata: over.platform === undefined ? {} : { intentic_role: over.role ?? `warm`, intentic_platform: over.platform } },
});

// One provider answer: a method and the end of its URL, and the body (or a function making the whole response).
const on = (method: string, tail: string, answer: unknown, status = 200) => ({
    match: (asked: string, url: string) => asked === method && url.endsWith(tail),
    // SAFETY: a function given here answers a Response; anything else is the body of one.
    respond: () => (typeof answer === `function` ? (answer as () => Response)() : json(answer, status)),
});
// A cold build that works: the app, its volume, its machine.
const coldBuild = () => [
    on(`POST`, `/apps`, { id: `a1` }),
    on(`POST`, `/volumes`, { id: `vol_1` }),
    on(`POST`, `/machines`, { id: `m1`, state: `created` }),
];
const deletes = { match: (method: string) => method === `DELETE`, respond: () => new Response(``, { status: 202 }) };
const lostRace = () =>
    new Prisma.PrismaClientKnownRequestError(`Unique constraint failed on the fields: (sandboxId)`, { code: `P2002`, clientVersion: `test` });

afterEach(() => {
    unstubAllGlobals();
    // Module-level memory of a capacity refusal and of the resolved image, either of which would answer a later case.
    forgetProviderCapacity();
    forgetHostedImage();
});

// Which deployment a machine belongs to: the reaper destroys by this stamp.
it(`tells deployments apart by API address and database, never by the database's password, unless one is handed over`, () => {
    const idOf = (url: string, over: Record<string, unknown> = {}) => hostedInstanceId(config({ database: { url }, ...over }));
    const production = idOf(`postgresql://app:one@db:5432/intentic`);
    expect(idOf(`postgresql://app:two@db:5432/intentic`)).toBe(production);
    // A copy of the same env file pointed at its own database, and the same database name behind another address.
    expect(idOf(`postgresql://app:one@localhost:5440/app`)).not.toBe(production);
    expect(idOf(`postgresql://app:one@db:5432/intentic`, { api: { url: `https://api.staging.test` } })).not.toBe(production);
    expect(idOf(`postgresql://app:one@db:5432/intentic`, { hosted: { ...config().hosted, instanceId: `handed-over` } })).toBe(`handed-over`);
});

/* A shape is spread straight into machine rows, so it has to be the four columns and nothing else: a whole rung
 * type-checks as a shape and fails at the write on `name`, `priceUsd` and the rest. */
it(`answers a rung's shape as the four row columns, the free rung's with the operator's own numbers`, () => {
    const { cpuKind, cpus, memoryMb, volumeGb } = PAID;
    expect(hostedShapeFor(config(), PAID.id)).toEqual({ cpuKind, cpus, memoryMb, volumeGb });
    const deployment = config({ hosted: { ...config().hosted, cpus: 4, memoryMb: 8192, volumeGb: 30 } });
    expect(hostedShapeFor(deployment, FREE_TIER.id)).toEqual({ cpuKind: FREE_TIER.cpuKind, cpus: 4, memoryMb: 8192, volumeGb: 30 });
});

describe(`provisionHosted`, () => {
    const args = {
        sandboxId: `s1`,
        connectToken: `t0k3n`,
        ownerEmail: `owner@example.com`,
        // In production this comes from the caller's country; region.test.ts covers the pick.
        region: `iad`,
        // The rung an arrival with no plan lands on, and the only one warm stock can serve.
        tier: FREE_TIER.id,
    };

    // Hostname a machine answers under, derived from its connect token.
    const hostnameOf = (token: string): string => `sandbox-${sandboxIdFromToken(token)}.sbx.test`;

    // The route counts slots before the build; two provisions at once both pass that, and only the locked write sees it.
    it(`refuses the row when the owner's last slot went to another machine during the build, and takes the app back down`, async () => {
        const create = jest.fn();
        const calls = stubFetch([...coldBuild(), deletes]);
        const findMany = jest.fn().mockResolvedValue([{ tier: FREE_TIER.id, paid: false, planTo: null }]);
        const refused = await provisionHosted(fakePrisma({ hostedMachine: { create, findMany } }), config(), logger, args).catch(
            (error: unknown) => error,
        );
        expect(machineRefusal(refused, `unsaid`)).toMatchObject({
            code: `BAD_REQUEST`,
            message: expect.stringContaining(`already have a hosted sandbox`),
        });
        expect(create).not.toHaveBeenCalled();
        expect(calls.some((asked) => asked.method === `DELETE` && asked.url.includes(`/apps/intentic-sbx-`))).toBe(true);
    });

    it(`creates app → volume → machine and stamps the row; the env is the contract's vocabulary`, async () => {
        const created = jest.fn().mockResolvedValue({});
        const calls = stubFetch(coldBuild());
        const result = await provisionHosted(fakePrisma({ hostedMachine: { create: created } }) as never, config(), logger, args);
        expect(result).toEqual({ appName: `intentic-sbx-${sandboxIdFromToken(`t0k3n`)}`, region: `iad`, warm: false });
        const machine = calls.find((entry) => entry.url.includes(`/machines`))?.body as {
            config: {
                env: Record<string, string>;
                mounts: { volume: string; path: string }[];
                metadata: Record<string, string>;
            };
        };
        expect(machine.config.mounts).toEqual([{ volume: `vol_1`, path: `/data` }]);
        // Platform stamp lets this deployment's reaper distinguish its own machines from others sharing the org.
        // The owner rides with it so the Fly console can answer "whose machine is this?" without a database.
        expect(machine.config.metadata).toEqual({
            intentic_role: `sandbox`,
            intentic_sandbox: `s1`,
            intentic_platform: INSTANCE,
            intentic_owner: `owner@example.com`,
        });
        expect(machine.config.env[`CONNECT_TOKEN`]).toBe(`t0k3n`);
        expect(machine.config.env[`SANDBOX_PUBLIC_URL`]).toBe(`https://${hostnameOf(`t0k3n`)}`);
        // Hosted machines dial the edge's tunnel like every sandbox, presenting a grant for their own id.
        expect(verifyReachabilityGrant(publicKeyPemOf(testIngressConfig.signingKey), machine.config.env[`SANDBOX_GRANT`] ?? ``)?.sandboxId).toBe(
            sandboxIdFromToken(`t0k3n`),
        );
        expect(machine.config.env[`INGRESS_URL`]).toBe(testIngressConfig.url);
        // Both hybrid keys' public halves (hybrid-keys.ts), so a daemon new enough verifies ot2, pa2 and sp2 from its first boot.
        expect([machine.config.env[`PLATFORM_PUBLIC_KEY_PQ`], machine.config.env[`PLATFORM_IDENTITY_KEY_PQ`]]).toEqual([
            ingressKeyPqOf(config()),
            identityKeyPqOf(config()),
        ]);
        // No front door: the edge terminates TLS itself, so the tunnel is the only way in and no Fly proxy routes here.
        expect(machine.config).not.toHaveProperty(`services`);
        expect(machine.config).not.toHaveProperty(`checks`);
        expect(machine.config.env[`OWNER_EMAIL`]).toBe(`owner@example.com`);
        expect(machine.config.env[`IDLE_STOP_MINUTES`]).toBe(`20`);
        expect(machine.config.env[`SANDBOX_VM`]).toBe(`1`);
        // `wokeAt` opens the hour meter's first stretch at provisioning, not at first connection.
        expect(created).toHaveBeenCalledWith({
            data: {
                sandboxId: `s1`,
                appName: result.appName,
                machineId: `m1`,
                volumeId: `vol_1`,
                region: `iad`,
                warm: false,
                wokeAt: expect.any(Date),
                // The row states the machine it made, rather than leaving a reader to look the rung up later. Read
                // from the same place the provisioner reads it, since this deployment overrides the free rung's CPUs.
                tier: FREE_TIER.id,
                ...hostedShapeFor(config(), FREE_TIER.id),
            },
        });
    });

    // A retry has to start clean, so whatever fails after the app exists takes the app with it.
    it.each([
        [`the provider fails`, on(`POST`, `/volumes`, { error: `internal error` }, 500), Error],
        [
            `the provider has no machines left`,
            on(`POST`, `/machines`, { error: `failed to launch VM: You have reached the maximum number of machines for this app` }, 422),
            HostedAtCapacity,
        ],
    ])(`deletes the app again when %s`, async (_, failing, refusal) => {
        const calls = stubFetch([failing, ...coldBuild(), deletes]);
        await expect(provisionHosted(fakePrisma({ hostedMachine: { create: jest.fn() } }) as never, config(), logger, args)).rejects.toBeInstanceOf(
            refusal,
        );
        expect(calls.some((entry) => entry.method === `DELETE`)).toBe(true);
    });

    // The provider has no app named for this sandbox yet: the ordinary case, and the only one the warm pool is asked in
    // (hosted.ts heldAppOf). A case that does not answer this read gets a cold build, never a claim.
    const OWN_APP = `intentic-sbx-${sandboxIdFromToken(`t0k3n`)}`;
    const noOwnApp = on(`GET`, `/apps/${OWN_APP}`, { error: `Could not find App "${OWN_APP}"` }, 404);

    // Pool machine named after a token minted when it was built; secrets.key is empty in these fixtures, so the stored
    // token is the plaintext one.
    const POOL_TOKEN = `p00l-t0k3n`;
    const POOL_APP = `intentic-sbx-${sandboxIdFromToken(POOL_TOKEN)}`;
    const SECOND_TOKEN = `p00l-t0k3n-2`;
    const SECOND_APP = `intentic-sbx-${sandboxIdFromToken(SECOND_TOKEN)}`;
    // What the registry reports for the configured tag in these tests, and the pinned name that follows from it.
    const POOL_DIGEST = `sha256:a2efc11a3e6b517557ad0b46cbae6f2b6270b632d93e09cb8b816c7ad8487125`;
    const PINNED_IMAGE = `ghcr.io/intentic/sandbox@${POOL_DIGEST}`;
    const poolRow = {
        id: `p1`,
        appName: POOL_APP,
        machineId: `m7`,
        volumeId: `vol_7`,
        region: `iad`,
        image: `ghcr.io/intentic/sandbox:stable`,
        state: `ready`,
        token: POOL_TOKEN,
        createdAt: new Date(),
        updatedAt: new Date(),
    };
    const secondRow = { ...poolRow, id: `p2`, appName: SECOND_APP, machineId: `m8`, volumeId: `vol_8`, token: SECOND_TOKEN };
    // The configured tag, resolved by the registry to POOL_DIGEST.
    const registry = {
        match: (_method: string, url: string) => url.includes(`/v2/intentic/sandbox/manifests/`),
        respond: () => new Response(null, { status: 200, headers: { "docker-content-digest": POOL_DIGEST } }),
    };
    // A warm machine on the provider: branded, then started once it settles.
    const warm = (machine: ReturnType<typeof settlingMachine>, id: string) => [
        on(`POST`, `/machines/${id}`, { id, state: `replacing` }),
        on(`POST`, `/machines/${id}/start`, machine.start),
        on(`GET`, `/machines/${id}`, machine.read),
    ];
    const stocked = (rows: unknown[], over: Record<string, ReturnType<typeof jest.fn>> = {}, onClaim?: () => void) => {
        const pool = {
            findMany: jest.fn().mockResolvedValue(rows),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            delete: jest.fn().mockResolvedValue({}),
        };
        const created = jest.fn().mockResolvedValue({});
        const adopt = jest.fn().mockResolvedValue({});
        const prisma = fakePrisma({ hostedMachine: { create: created, ...over }, hostedPoolMachine: pool, sandbox: { update: adopt } });
        return { pool, created, adopt, provision: () => provisionHosted(prisma as never, config(), logger, args, onClaim) };
    };

    // The next one is built from the moment this one is taken, not once its owner has it: that is some fifteen seconds sooner.
    it(`says a warm machine is taken before it is handed over, and says nothing of a cold build`, async () => {
        const calls = stubFetch([noOwnApp, ...warm(settlingMachine(`m7`), `m7`)]);
        const taken = jest.fn(() => expect(calls.some((entry) => entry.url.endsWith(`/machines/m7`))).toBe(false));
        await stocked([poolRow], {}, taken).provision();
        expect(taken).toHaveBeenCalledTimes(1);

        stubFetch([noOwnApp, ...coldBuild()]);
        const built = jest.fn();
        expect((await stocked([], {}, built).provision()).warm).toBe(false);
        expect(built).not.toHaveBeenCalled();
    });

    // A host without the image downloads it while the machine reads `replacing`: a minute measured, past the half minute a
    // settled machine is given, and the start that follows is still its own.
    it(`waits out a download far longer than a settling machine is given`, async () => {
        const machine = settlingMachine(`m7`, { replacingFor: 200 });
        stubFetch([noOwnApp, ...warm(machine, `m7`)]);
        expect((await stocked([poolRow]).provision()).warm).toBe(true);
        expect(machine.started).toBe(true);
    });

    it(`claims a warm machine when one is waiting: brands it, waits out the replacement, starts it, and opens the meter`, async () => {
        const machine = settlingMachine(`m7`, { replacingFor: 2 });
        const calls = stubFetch([noOwnApp, ...warm(machine, `m7`)]);
        const { pool, created, adopt, provision } = stocked([poolRow]);
        expect(await provision()).toEqual({ appName: POOL_APP, region: `iad`, warm: true });
        // Only stock in the owner's region: the residency promise beats the fast path.
        expect(pool.findMany).toHaveBeenCalledWith({ where: { region: `iad`, state: `ready` }, orderBy: { createdAt: `asc` } });
        // Guarded update (state: `ready`) is what stops two claimers taking the same machine.
        expect(pool.updateMany).toHaveBeenCalledWith({ where: { id: `p1`, state: `ready` }, data: { state: `claimed` } });
        // Identity is written before the machine can run the sandbox; the prewarm flag is cleared here too.
        const update = calls.find((entry) => entry.url.endsWith(`/machines/m7`))?.body as {
            config: { env: Record<string, string>; init?: unknown; mounts: { volume: string; path: string }[]; metadata: Record<string, string> };
            skip_launch?: boolean;
        };
        // Stamp flips with the identity in the same call; it's the only way to tell this machine left the pool.
        // Warm stock carries no owner, so gaining one is also the moment the machine stops being nobody's.
        expect(update.config.metadata).toEqual({
            intentic_role: `sandbox`,
            intentic_sandbox: `s1`,
            intentic_platform: INSTANCE,
            intentic_owner: `owner@example.com`,
        });
        // App was named for its build-time token, and its daemon's tunnel grant names the id that token carries: this
        // machine's identity must become the sandbox it now serves.
        expect(update.config.env[`CONNECT_TOKEN`]).toBe(POOL_TOKEN);
        expect(update.config.env[`OWNER_EMAIL`]).toBe(`owner@example.com`);
        expect(update.config.env[`SANDBOX_PUBLIC_URL`]).toBe(`https://${hostnameOf(POOL_TOKEN)}`);
        // Row is updated in the same transaction as the hand-off: token, digest and id together.
        expect(adopt).toHaveBeenCalledWith({
            where: { id: `s1` },
            data: { token: POOL_TOKEN, tokenDigest: sha256Hex(POOL_TOKEN), tunnelId: sandboxIdFromToken(POOL_TOKEN) },
        });
        expect(update.config.init).toBeUndefined();
        expect(update.config.mounts).toEqual([{ volume: `vol_7`, path: `/data` }]);
        // The branding call is the launch itself; holding it back with skip_launch and starting separately races Fly's
        // `replacing` state.
        expect(update.skip_launch).toBeUndefined();
        expect(calls.some((entry) => entry.url.endsWith(`/machines/m7/start`))).toBe(true);
        // An update leaves a stopped machine stopped; the claim must confirm the start landed, not just that it was
        // requested.
        expect(machine.started).toBe(true);
        // User's clock starts at claim, not at the pool's earlier no-op boot.
        expect(created).toHaveBeenCalledWith({
            data: {
                sandboxId: `s1`,
                appName: POOL_APP,
                machineId: `m7`,
                volumeId: `vol_7`,
                region: `iad`,
                warm: true,
                wokeAt: expect.any(Date),
                // The row states the machine it made, rather than leaving a reader to look the rung up later. Read
                // from the same place the provisioner reads it, since this deployment overrides the free rung's CPUs.
                tier: FREE_TIER.id,
                ...hostedShapeFor(config(), FREE_TIER.id),
            },
        });
        expect(pool.delete).toHaveBeenCalledWith({ where: { id: `p1` } });
    });

    it(`falls back to a cold build when the claim stumbles: the reader is owed a machine, not a pool hit`, async () => {
        stubFetch([noOwnApp, on(`POST`, `/machines/m7`, { error: `host unavailable` }, 500), ...coldBuild()]);
        const { pool, provision } = stocked([poolRow]);
        expect(await provision()).toEqual({ appName: OWN_APP, region: `iad`, warm: false });
        // The won row stays `claimed`: a half-branded machine already carries this sandbox's tokens, so reconcile collects it.
        expect(pool.delete).not.toHaveBeenCalled();
    });

    /* THE CLAIM MUST NOT CHANGE WHAT THE MACHINE IS HOLDING: it boots the digest already pulled onto it, not the tag. So one
     * the tag no longer names starts as fast, and stands in while today's is built (hosted-pool.ts), behind any on today's. */
    it(`boots the digest the warm machine holds, today's first and a superseded one rather than building cold`, async () => {
        const superseded = `ghcr.io/intentic/sandbox@sha256:${`0`.repeat(64)}`;
        const calls = stubFetch([noOwnApp, registry, ...warm(settlingMachine(`m7`), `m7`), ...warm(settlingMachine(`m8`), `m8`)]);
        const branded = (machine: string) =>
            calls.filter((entry) => entry.method === `POST` && entry.url.endsWith(`/machines/${machine}`)).map((entry) => (entry.body as { config: { image: string } }).config.image);

        const both = stocked([{ ...poolRow, image: superseded }, { ...secondRow, image: PINNED_IMAGE }]);
        expect(await both.provision()).toEqual({ appName: SECOND_APP, region: `iad`, warm: true });
        expect({ old: branded(`m7`), today: branded(`m8`) }).toEqual({ old: [], today: [PINNED_IMAGE] });

        expect((await stocked([{ ...poolRow, image: superseded }]).provision()).warm).toBe(true);
        expect(branded(`m7`)).toEqual([superseded]);
    });

    // Candidates are tried oldest-first, so the most likely-dead row is tried before any healthy one.
    it(`tries the next warm machine when the first one is gone: one dead row must not cost a cold build`, async () => {
        stubFetch([noOwnApp, on(`POST`, `/machines/m7`, { error: `machine not found` }, 404), ...warm(settlingMachine(`m8`), `m8`)]);
        const { pool, created, provision } = stocked([poolRow, secondRow]);
        expect(await provision()).toEqual({ appName: SECOND_APP, region: `iad`, warm: true });
        expect(created).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ machineId: `m8` }) }));
        // The dead row stays `claimed` for reconcile; only the claimed p2 row is removed here.
        expect(pool.delete.mock.calls).toEqual([[{ where: { id: `p2` } }]]);
    });

    // A duplicate write on `sandboxId` means the sandbox already has a machine, not that the warm machine is bad;
    // treating it as the latter would strand every ready machine in the region.
    it(`abandons the claim when the sandbox was provisioned concurrently, instead of burning the region's stock`, async () => {
        const calls = stubFetch([noOwnApp, ...warm(settlingMachine(`m7`), `m7`)]);
        const { pool, provision } = stocked([poolRow, secondRow], {
            create: jest.fn().mockRejectedValue(lostRace()),
            // The winner's row exists by the time the write is refused: the concurrent provision, not an appName collision.
            findUnique: jest.fn().mockResolvedValueOnce(null).mockResolvedValue({ id: `hm1` }),
        });
        await expect(provision()).rejects.toBeInstanceOf(HostedAlreadyProvisioned);
        expect(pool.updateMany.mock.calls).toEqual([[{ where: { id: `p1`, state: `ready` }, data: { state: `claimed` } }]]);
        expect(calls.some((entry) => entry.url.includes(`/machines/m8`) || entry.url.endsWith(`/apps`))).toBe(false);
    });

    /* FLY LOST THE MACHINE, NOT THE DISK. The platform dropped the row (`forgetHostedMachine`), and the next provision
     * computes the same app name from the same token: the app and its volume are this sandbox's, and it takes them
     * back rather than failing at createApp, or claiming warm stock and rotating its token away from its own disk. */
    describe(`this sandbox's own app, still on the provider`, () => {
        const ownApp = on(`GET`, `/apps/${OWN_APP}`, { name: OWN_APP });
        const ownMachines = (machines: unknown[]) => on(`GET`, `/apps/${OWN_APP}/machines`, machines);
        const ownVolumes = on(`GET`, `/apps/${OWN_APP}/volumes`, [
            { id: `vol_old`, created_at: `2026-09-01T00:00:00Z`, region: `arn`, size_gb: 20 },
            { id: `vol_new`, created_at: `2026-09-20T00:00:00Z`, region: `arn`, size_gb: 20 },
        ]);
        const newMachine = on(`POST`, `/apps/${OWN_APP}/machines`, { id: `m9`, state: `created` });
        const anyCreate = (calls: { method: string; url: string }[]) =>
            calls.filter((entry) => entry.method === `POST` && (entry.url.endsWith(`/apps`) || entry.url.endsWith(`/volumes`)));

        it(`makes a new machine on the newest volume, in the volume's region and at its size, and asks the pool nothing`, async () => {
            const created = jest.fn().mockResolvedValue({});
            const claim = jest.fn().mockResolvedValue({ count: 1 });
            const calls = stubFetch([ownApp, ownMachines([]), ownVolumes, newMachine]);
            const cleanup = jest.fn().mockResolvedValue({});
            const prisma = fakePrisma({
                hostedMachine: { create: created },
                hostedPoolMachine: { findMany: jest.fn().mockResolvedValue([poolRow]), updateMany: claim },
                hostedCleanup: { create: cleanup },
            });
            expect(await provisionHosted(prisma as never, config(), logger, args)).toEqual({ appName: OWN_APP, region: `arn`, warm: false });
            expect(anyCreate(calls)).toEqual([]);
            const made = calls.find((entry) => entry.method === `POST` && entry.url.endsWith(`/machines`))?.body as {
                region: string;
                config: { mounts: { volume: string; path: string }[] };
            };
            expect(made.region).toBe(`arn`);
            expect(made.config.mounts).toEqual([{ volume: `vol_new`, path: FLY_VOLUME_PATH }]);
            expect(created).toHaveBeenCalledWith({
                data: expect.objectContaining({
                    sandboxId: `s1`,
                    appName: OWN_APP,
                    machineId: `m9`,
                    volumeId: `vol_new`,
                    region: `arn`,
                    volumeGb: 20,
                }),
            });
            // Warm stock would rotate the token away from this disk; the cleanup record would delete it on a failure.
            expect(claim).not.toHaveBeenCalled();
            expect(cleanup).not.toHaveBeenCalled();
            expect(calls.some((entry) => entry.method === `DELETE`)).toBe(false);
        });

        it(`re-configures a machine of its own it finds there, onto the volume that machine mounts, and starts it`, async () => {
            const created = jest.fn().mockResolvedValue({});
            const mine = {
                id: `m5`,
                state: `stopped`,
                created_at: `2026-09-20T00:00:00Z`,
                config: { metadata: { intentic_role: `sandbox`, intentic_platform: INSTANCE } },
            };
            const calls = stubFetch([
                ownApp,
                ownMachines([mine]),
                ownVolumes,
                on(`GET`, `/machines/m5`, {
                    id: `m5`,
                    state: `started`,
                    config: { image: `ghcr.io/intentic/sandbox:old`, mounts: [{ volume: `vol_old`, path: `/data` }] },
                }),
                on(`POST`, `/machines/m5`, { id: `m5`, state: `stopped` }),
            ]);
            await provisionHosted(fakePrisma({ hostedMachine: { create: created } }) as never, config(), logger, args);
            const update = calls.find((entry) => entry.method === `POST` && entry.url.endsWith(`/machines/m5`))?.body as {
                config: { mounts: { volume: string; path: string }[]; env: Record<string, string> };
            };
            expect(update.config.mounts).toEqual([{ volume: `vol_old`, path: FLY_VOLUME_PATH }]);
            expect(update.config.env[`CONNECT_TOKEN`]).toBe(`t0k3n`);
            expect(calls.some((entry) => entry.method === `POST` && entry.url.endsWith(`/apps/${OWN_APP}/machines`))).toBe(false);
            expect(created).toHaveBeenCalledWith({ data: expect.objectContaining({ machineId: `m5`, volumeId: `vol_old` }) });
        });

        it(`never adopts an app holding a machine another deployment stamped, and touches nothing in it`, async () => {
            const calls = stubFetch([ownApp, ownMachines([flyMachine({ platform: `deadbeefcafe`, role: `sandbox` })]), ownVolumes]);
            await expect(
                provisionHosted(fakePrisma({ hostedMachine: { create: jest.fn() } }) as never, config(), logger, args),
            ).rejects.toBeInstanceOf(HostedAppNotOurs);
            expect(calls.filter((entry) => entry.method !== `GET`)).toEqual([]);
        });

        it(`builds to order without the warm pool when the provider cannot say whether the app is there`, async () => {
            const claim = jest.fn().mockResolvedValue({ count: 1 });
            const calls = stubFetch([on(`GET`, `/apps/${OWN_APP}`, { error: `internal error` }, 500), ...coldBuild()]);
            const prisma = fakePrisma({
                hostedMachine: { create: jest.fn().mockResolvedValue({}) },
                hostedPoolMachine: { findMany: jest.fn().mockResolvedValue([poolRow]), updateMany: claim },
            });
            expect((await provisionHosted(prisma as never, config(), logger, args)).warm).toBe(false);
            expect(claim).not.toHaveBeenCalled();
            expect(calls.some((entry) => entry.method === `POST` && entry.url.endsWith(`/apps`))).toBe(true);
        });

        it(`takes back down only the machine it made when the adoption fails, never the app or its disk`, async () => {
            const calls = stubFetch([ownApp, ownMachines([]), ownVolumes, newMachine, deletes]);
            const failing = fakePrisma({ hostedMachine: { create: jest.fn().mockRejectedValue(new Error(`database went away`)) } });
            await expect(provisionHosted(failing as never, config(), logger, args)).rejects.toThrow(/database went away/);
            expect(calls.filter((entry) => entry.method === `DELETE`).map((entry) => entry.url)).toEqual([
                `https://api.machines.dev/v1/apps/${OWN_APP}/machines/m9?force=true`,
            ]);
        });
    });
});

// The point of confirming: a machine that never runs must fail the claim rather than be handed over.
it(`gives up on a machine that never runs, instead of handing over one that is merely created`, async () => {
    stubFetch([on(`POST`, `/start`, { ok: true }), on(`GET`, `/machines/m1`, { id: `m1`, state: `created` })]);
    await expect(startAfterUpdate(config(), { appName: `intentic-sbx-a`, machineId: `m1` })).rejects.toThrow(/did not start/);
});

// A hosted machine's row as the wake reads it: the free rung's guest, stock image, no overlay.
const GUEST = { cpuKind: `shared`, cpus: 2, memoryMb: 4096, volumeGb: 10 };
const WAKE_TARGET = {
    appName: `intentic-sbx-a`,
    machineId: `m1`,
    volumeId: `vol1`,
    ...GUEST,
    image: null,
    environmentHash: null,
};
const WAKE_TOKEN = `t0k3n`;
const wakeArgs = (): HostedProvisionArgs => ({
    sandboxId: `s1`,
    connectToken: WAKE_TOKEN,
    ownerEmail: `owner@example.com`,
    region: `iad`,
    tier: FREE_TIER.id,
});
// The digest the machine was provisioned on, and the one `stable` resolves to today.
const PINNED = `ghcr.io/intentic/sandbox@sha256:${`a`.repeat(64)}`;
const STABLE_DIGEST = `sha256:${`b`.repeat(64)}`;
// The environment a hosted machine was given before 71dbfb7145: everything but the tunnel's pair.
const PRE_TUNNEL_ENV = {
    GOOGLE_CLIENT_ID: `gcid`,
    CONNECT_TOKEN: WAKE_TOKEN,
    OWNER_EMAIL: `owner@example.com`,
    WEB_ORIGIN: `https://app.test`,
    SANDBOX_PUBLIC_URL: `https://sandbox-${sandboxIdFromToken(WAKE_TOKEN)}.sbx.test`,
    PLATFORM_URL: `https://api.test`,
    IDLE_STOP_MINUTES: `20`,
};
const currentTunnelEnv = () => ({
    ...PRE_TUNNEL_ENV,
    INGRESS_URL: testIngressConfig.url,
    SANDBOX_GRANT: mintReachabilityGrant(testIngressConfig.signingKey, sandboxIdFromToken(WAKE_TOKEN) ?? ``, Date.now()),
});

// A hosted machine on the shared Fly fake, configured with `env` on the digest it was provisioned on; the registry answers
// today's `stable` beside it. The fake models what the state gate does around a config change: the probe's exec, its
// stop, the start after.
const configuredFly = (env: Record<string, string>, state = `stopped`, beside: (url: string) => Response | undefined = () => undefined) => {
    const fly = installFakeFly((name, value) => stubGlobal(name, value), {
        passThrough: (input) => {
            const url = input instanceof Request ? input.url : String(input);
            const answer = url.includes(`/v2/intentic/sandbox/manifests/`)
                ? new Response(null, { status: 200, headers: { "docker-content-digest": STABLE_DIGEST } })
                : beside(url);
            return answer === undefined ? Promise.reject(new Error(`unexpected fetch: ${url}`)) : Promise.resolve(answer);
        },
    });
    fly.apps.add(`intentic-sbx-a`);
    const at = new Date().toISOString();
    fly.machines.set(`m1`, { id: `m1`, app: `intentic-sbx-a`, region: `iad`, state, config: { image: PINNED, env }, createdAt: at, updatedAt: at });
    return fly;
};
// Every config replacement, the probe's included.
const updatesIn = (fly: FakeFly): FakeFlyCall[] => fly.called(`POST`, `/machines/m1`);
// What was run inside the machine, in order: the state planner in a probe, and the new daemon's /health once it ran.
const execsIn = (fly: FakeFly): string[] =>
    fly.called(`POST`, `/machines/m1/exec`).map((exec) => (JSON.stringify(exec.body).includes(DAEMON_HEALTH_COMMAND[0]) ? `health` : `planner`));
// The config the machine ends on: the last one written.
// SAFETY: the fake holds the config fly.ts last wrote, which is a FlyMachineConfig.
const finalConfigOf = (fly: FakeFly) =>
    fly.machines.get(`m1`)?.config as { image: string; env: Record<string, string>; guest: Record<string, unknown>; mounts: unknown[] };
const runningIn = (fly: FakeFly): boolean => fly.machines.get(`m1`)?.state === `started`;
const machineIn = (fly: FakeFly): FakeFlyMachine => {
    const machine = fly.machines.get(`m1`);
    if (machine === undefined) {
        throw new Error(`the fake holds no machine m1`);
    }
    return machine;
};
// The row a restart reads: a stock machine on the free rung.
const RESTART_ROW = {
    ...GUEST,
    id: `h1`,
    sandboxId: `s1`,
    appName: `intentic-sbx-a`,
    machineId: `m1`,
    volumeId: `vol_1`,
    region: `iad`,
    wokeAt: null,
    tier: `free`,
};

describe(`wakeHosted`, () => {
    it(`treats "already running" as success, the browser's daemon probe is the real verdict`, async () => {
        stubFetch([on(`POST`, `/start`, { error: `machine is started` }, 422), on(`GET`, `/machines/m1`, { id: `m1`, state: `started` })]);
        await expect(wakeHosted(config(), WAKE_TARGET)).resolves.toBe(false);
    });

    /* A PLAIN START HOLDS THE APP'S LOCK TOO. The idle sweep collects under it (hosted-idle.ts): a start that skipped it
     * could land between the sweep reading the machine stopped and tearing it down, and the owner lost the machine
     * they had just opened. A holder that keeps the lock past the wake's wait gets busy, and the browser asks again. */
    it(`answers busy, and starts nothing, while the app's lock stays held`, async () => {
        const fly = configuredFly(currentTunnelEnv());
        const held = Promise.withResolvers<void>();
        const other = fakeHostedAppLock(config(), WAKE_TARGET.appName, true, async () => held.promise);
        const whileHeld = await Promise.all([
            wakeHosted(config(), WAKE_TARGET, wakeArgs).catch((error: unknown) => error),
            wakeHosted(config(), WAKE_TARGET).catch((error: unknown) => error),
        ]);
        held.resolve();
        await other;
        expect(whileHeld.map((outcome) => outcome instanceof HostedMachineBusy)).toEqual([true, true]);
        expect(fly.called(`POST`, `/machines/m1/start`)).toEqual([]);
        await expect(wakeHosted(config(), WAKE_TARGET, wakeArgs)).resolves.toBe(false);
        expect(fly.called(`POST`, `/machines/m1/start`)).toHaveLength(1);
        // Its tunnel environment is current, so no config was written either.
        expect(updatesIn(fly)).toEqual([]);
    });

    /* The sweeps that read an app under its lock (health, probation, shape, the meter) hold it for moments. A person's
     * wake waits such a holder out and starts the machine, rather than sending them to the browser's minute-long retry. */
    it(`waits out a brief holder of the app's lock, then starts the machine`, async () => {
        const fly = configuredFly(currentTunnelEnv());
        const held = Promise.withResolvers<void>();
        const other = fakeHostedAppLock(config(), WAKE_TARGET.appName, true, async () => held.promise);
        // The wake's wait never runs out here: only the holder letting go can end it. Its timer starting is the sign the
        // wake is waiting on the lock, so the holder lets go only then.
        const waiting = Promise.withResolvers<void>();
        pause.mockImplementationOnce(() => {
            waiting.resolve();
            return new Promise<undefined>(() => {});
        });
        const wake = wakeHosted(config(), WAKE_TARGET, wakeArgs);
        await Promise.race([waiting.promise, wake.catch(() => undefined)]);
        expect(fly.called(`POST`, `/machines/m1/start`)).toEqual([]);
        held.resolve();
        await other;
        await expect(wake).resolves.toBe(false);
        expect(fly.called(`POST`, `/machines/m1/start`)).toHaveLength(1);
    });

    // The row's guest and volume stay; the image is today's stock digest, since one this old predates netd.
    it(`re-applies the config of a machine missing the tunnel's pair, onto today's stock digest`, async () => {
        const fly = configuredFly(PRE_TUNNEL_ENV);
        await expect(wakeHosted(config(), WAKE_TARGET, wakeArgs)).resolves.toBe(true);
        expect(finalConfigOf(fly)).toMatchObject({
            image: `ghcr.io/intentic/sandbox@${STABLE_DIGEST}`,
            guest: { cpu_kind: `shared`, cpus: 2, memory_mb: 4096 },
            mounts: [{ volume: `vol1`, path: FLY_VOLUME_PATH }],
        });
        const { env } = finalConfigOf(fly);
        expect(env[`INGRESS_URL`]).toBe(testIngressConfig.url);
        expect(verifyReachabilityGrant(publicKeyPemOf(testIngressConfig.signingKey), env[`SANDBOX_GRANT`] ?? ``)?.sandboxId).toBe(
            sandboxIdFromToken(WAKE_TOKEN),
        );
        expect(env[STATE_PROBE_ENV]).toBeUndefined();
        // A new digest is an image change: its planner was asked first, in a probe, and the machine runs the real config
        // once its daemon has said it came up.
        expect(execsIn(fly)).toEqual([`planner`, `health`]);
        expect(runningIn(fly)).toBe(true);
    });

    // Stale is as bad as missing: an edge that moved, or a grant signed by a key the edge no longer holds.
    // A running machine nobody can reach is restarted with the tunnel too.
    it.each<[string, () => Record<string, string>, string]>([
        [`no tunnel, though it runs`, () => PRE_TUNNEL_ENV, `started`],
        [`an edge address that moved`, () => ({ ...currentTunnelEnv(), INGRESS_URL: `https://old-ingress.sbx.test` }), `stopped`],
        [
            `a grant another key signed`,
            () => ({
                ...currentTunnelEnv(),
                SANDBOX_GRANT: mintReachabilityGrant(
                    generateKeyPairSync(`ed25519`).privateKey.export({ type: `pkcs8`, format: `pem` }).toString(),
                    sandboxIdFromToken(WAKE_TOKEN) ?? ``,
                    Date.now(),
                ),
            }),
            `stopped`,
        ],
        [
            `a grant for another sandbox`,
            () => ({ ...currentTunnelEnv(), SANDBOX_GRANT: mintReachabilityGrant(testIngressConfig.signingKey, `0123456789ab`, Date.now()) }),
            `stopped`,
        ],
    ])(`re-applies the config of a machine with %s`, async (_, env, state) => {
        const fly = configuredFly(env(), state);
        await expect(wakeHosted(config(), WAKE_TARGET, wakeArgs)).resolves.toBe(true);
        const { env: healed } = finalConfigOf(fly);
        expect(healed[`INGRESS_URL`]).toBe(testIngressConfig.url);
        expect(verifyReachabilityGrant(publicKeyPemOf(testIngressConfig.signingKey), healed[`SANDBOX_GRANT`] ?? ``)?.sandboxId).toBe(
            sandboxIdFromToken(WAKE_TOKEN),
        );
        expect(healed[STATE_PROBE_ENV]).toBeUndefined();
        expect(runningIn(fly)).toBe(true);
    });

    // An overlay is the owner's environment, built on a base only a rebuild moves; the heal gives it the tunnel as it is.
    it(`keeps an overlay machine on its overlay`, async () => {
        const overlay = `registry.fly.io/intentic-sbx-a@sha256:${`c`.repeat(64)}`;
        const fly = configuredFly(PRE_TUNNEL_ENV);
        machineIn(fly).config = { image: overlay, env: PRE_TUNNEL_ENV };
        await expect(wakeHosted(config(), { ...WAKE_TARGET, image: overlay, environmentHash: `h1` }, wakeArgs)).resolves.toBe(true);
        expect(finalConfigOf(fly).image).toBe(overlay);
        // Its own digest again converts nothing, so nothing was asked.
        expect(fly.called(`POST`, `/machines/m1/exec`)).toEqual([]);
        expect(updatesIn(fly)).toHaveLength(1);
    });

    // Mid-transition, a replacement would only earn a 412: the plain start answers, and the next wake asks again.
    it(`leaves a machine mid-transition to the plain start`, async () => {
        const fly = configuredFly(PRE_TUNNEL_ENV, `replacing`);
        await expect(wakeHosted(config(), WAKE_TARGET, wakeArgs)).resolves.toBe(false);
        expect(updatesIn(fly)).toHaveLength(0);
    });

    /* THE WAKE IS NEVER WHAT STRANDS A MACHINE. Today's digest cannot convert this sandbox's state: the tunnel is healed
     * on the digest the machine already runs, and the wake answers as a woken machine. */
    it(`heals the tunnel on the version the machine runs when today's digest cannot convert its state`, async () => {
        const fly = configuredFly(PRE_TUNNEL_ENV);
        fly.commands.answer = () => ({
            exit_code: 0,
            stdout: JSON.stringify({ ...CLEAR_STATE_PLAN, ok: false, failures: [{ document: `a.json`, detail: `no` }] }),
            stderr: ``,
        });
        await expect(wakeHosted(config(), WAKE_TARGET, wakeArgs)).resolves.toBe(true);
        expect(finalConfigOf(fly).image).toBe(PINNED);
        expect(finalConfigOf(fly).env[`INGRESS_URL`]).toBe(testIngressConfig.url);
        expect(finalConfigOf(fly).env[STATE_PROBE_ENV]).toBeUndefined();
        expect(runningIn(fly)).toBe(true);
    });

    /* A MACHINE KEEPS ITS PROJECT'S FOLDER AND ITS OWN SIZE through every config written over it, the state gate's probe
     * included: nothing but the machine's own environment records the folder (hosted-project.ts), and a size changes only
     * by a resize, never because the plan's did. */
    const FOLDER = `${WORKSPACE_ROOT}/my-app`;
    it(`keeps a project's folder and the machine's size through a heal, a restart and a way back, their probes included`, async () => {
        const fly = configuredFly({ ...PRE_TUNNEL_ENV, [ENV_PROJECT_DIR]: FOLDER });
        const target = { ...WAKE_TARGET, cpus: 4, memoryMb: 8192 };
        await wakeHosted(config(), target, wakeArgs);
        await refreshHosted(config(), wakeArgs(), target);
        const { record, row } = fakeGateRecord({ previousImage: PINNED });
        await rollbackHosted(config(), wakeArgs(), { ...target, ...row }, logger, record);
        expect(execsIn(fly).filter((exec) => exec === `planner`)).toHaveLength(2);
        // SAFETY: fly.ts sends every config replacement as `{ config }`, a FlyMachineConfig.
        const written = updatesIn(fly).map((update) => (update.body as { config: { env: Record<string, string>; guest: unknown } }).config);
        expect(new Set(written.map((sent) => sent.env[ENV_PROJECT_DIR]))).toEqual(new Set([FOLDER]));
        expect(new Set(written.map((sent) => JSON.stringify(sent.guest)))).toEqual(new Set([`{"cpu_kind":"shared","cpus":4,"memory_mb":8192}`]));
    });

    // A gate that died mid-probe left a config that only sleeps, the folder beside its marker: the wake applies the real one.
    it(`re-applies the config of a machine a dead gate left on its probe`, async () => {
        const fly = configuredFly({ ...currentTunnelEnv(), [STATE_PROBE_ENV]: PINNED, [ENV_PROJECT_DIR]: FOLDER });
        await expect(wakeHosted(config(), WAKE_TARGET, wakeArgs)).resolves.toBe(true);
        expect(finalConfigOf(fly).image).toBe(`ghcr.io/intentic/sandbox@${STABLE_DIGEST}`);
        expect([finalConfigOf(fly).env[STATE_PROBE_ENV], finalConfigOf(fly).env[ENV_PROJECT_DIR]]).toEqual([undefined, FOLDER]);
        expect(runningIn(fly)).toBe(true);
    });

    // A probe caught starting or stopping is a gate at work: never started as if it were the sandbox.
    it(`answers busy for a probe caught mid-transition, and starts nothing`, async () => {
        const fly = configuredFly({ [STATE_PROBE_ENV]: PINNED }, `replacing`);
        await expect(wakeHosted(config(), WAKE_TARGET, wakeArgs)).rejects.toBeInstanceOf(HostedMachineBusy);
        expect(fly.called(`POST`, `/machines/m1/start`)).toEqual([]);
        expect(updatesIn(fly)).toHaveLength(0);
    });

    /* A REBUILD APPLIED WHILE THE MACHINE SLEPT IS ON TRIAL, and the wake is its first start: judged like any image
     * change's, and a version that does not come up goes back to the one before it, which is still a woken machine. */
    it(`goes back from an image on trial to the version before it, freshly configured and running, when its daemon does not come up`, async () => {
        const overlay = `registry.fly.io/intentic-sbx-a@sha256:${`c`.repeat(64)}`;
        const fly = configuredFly(currentTunnelEnv());
        machineIn(fly).config = { image: overlay, env: currentTunnelEnv() };
        fly.commands.answer = machineAnswers({ health: () => healthAnswer({ state: { journal: `failed` } }) });
        const { record, row, prisma } = fakeGateRecord({ image: overlay, environmentHash: `h1`, unprovenImage: overlay, previousImage: PINNED });
        await expect(
            wakeHosted(config(), { ...WAKE_TARGET, image: overlay, environmentHash: `h1`, unprovenImage: overlay }, wakeArgs, logger, record),
        ).resolves.toBe(false);
        // The stock image it ran before the rebuild, in the config a stock machine gets: no overlay recipe named.
        expect(finalConfigOf(fly).image).toBe(PINNED);
        expect(finalConfigOf(fly).env[`SANDBOX_ENVIRONMENT_HASH`]).toBeUndefined();
        expect(finalConfigOf(fly).env[`INGRESS_URL`]).toBe(testIngressConfig.url);
        expect(runningIn(fly)).toBe(true);
        expect(row).toMatchObject({ image: null, environmentHash: null, unprovenImage: null, previousImage: null });
        // The rebuild that made the image says why it was not kept, where the owner reads a build's fate.
        expect(prisma.hostedBuild.updateMany).toHaveBeenCalledWith({
            where: { hostedMachineId: `h1`, digest: `sha256:${`c`.repeat(64)}` },
            data: {
                error: `built, but the machine could not be switched to it: the new version did not come up, so the sandbox was put back on the version it had: it could not convert this sandbox's stored files, and put them back as they were`,
            },
        });
    });
});

/* THE OWNER'S WAY BACK: the image kept before the last change, through the same gate, and pressed again, forward. */
describe(`rollbackHosted`, () => {
    const TODAY = `ghcr.io/intentic/sandbox@${STABLE_DIGEST}`;

    it(`goes back to the kept image, skips the digest it left, and pressed again goes forward`, async () => {
        const fly = configuredFly(currentTunnelEnv());
        machineIn(fly).config = { image: TODAY, env: currentTunnelEnv() };
        const { record, row } = fakeGateRecord({ previousImage: PINNED });
        await rollbackHosted(config(), wakeArgs(), { ...WAKE_TARGET, ...row }, logger, record);
        expect(finalConfigOf(fly).image).toBe(PINNED);
        expect(execsIn(fly)).toEqual([`planner`, `health`]);
        expect(row).toMatchObject({ previousImage: TODAY, skippedDigest: STABLE_DIGEST, unprovenImage: null });

        await rollbackHosted(config(), wakeArgs(), { ...WAKE_TARGET, ...row }, logger, record);
        expect(finalConfigOf(fly).image).toBe(TODAY);
        // Going forward leaves the old digest skipped, which `:stable` does not name: a skip that changes nothing.
        expect(row).toMatchObject({ previousImage: PINNED, skippedDigest: `sha256:${`a`.repeat(64)}` });
    });

    // The probation watch's way back (hosted-probation.ts): the version it puts back is not handed a probation of its own.
    it(`puts no probation on the version it goes back to when asked, and ends the one standing`, async () => {
        const fly = configuredFly(currentTunnelEnv());
        machineIn(fly).config = { image: TODAY, env: currentTunnelEnv() };
        const { record, row } = fakeGateRecord({ previousImage: PINNED, probationSince: new Date(0), probationStrikes: 2 });
        await rollbackHosted(config(), wakeArgs(), { ...WAKE_TARGET, ...row }, logger, record, { probation: false });
        expect(finalConfigOf(fly).image).toBe(PINNED);
        expect(row).toMatchObject({ previousImage: TODAY, probationSince: null, probationStrikes: 0 });
    });
});

/* A Fly org is shared by every deployment holding its credential, and an app name alone proves no owner, so reaping keys
 * off this platform's own stamp and this database's own records, never off an unexplained app under the prefix. */
describe(`reapHostedOrphans`, () => {
    interface FlyApp {
        readonly name: string;
        readonly machines?: unknown[];
        // The age of its one volume, or none.
        readonly volumeAge?: number;
    }
    const ours = (over: { ageMinutes?: number; role?: string } = {}) => [flyMachine({ platform: INSTANCE, role: `sandbox`, ...over })];
    const reap = async (
        apps: readonly FlyApp[],
        records: { deleted?: readonly string[]; rows?: readonly string[]; trashed?: readonly string[]; live?: readonly string[] },
    ) => {
        const named = (names: readonly string[] = []) => ({ findMany: jest.fn().mockResolvedValue(names.map((appName) => ({ appName }))) });
        // The tunnel id an app is named for: its name past the prefix.
        const tunnels = (names: readonly string[] = []) => ({
            findMany: jest.fn().mockResolvedValue(names.map((name) => ({ tunnelId: name.slice(`intentic-sbx-`.length) }))),
        });
        const calls = stubFetch([
            {
                match: (method, url) => method === `GET` && url.includes(`/apps?org_slug=`),
                respond: () => json({ apps: apps.map(({ name }) => ({ name })) }),
            },
            ...apps.flatMap(({ name, machines = [], volumeAge }) => [
                on(`GET`, `/apps/${name}/machines`, machines),
                on(
                    `GET`,
                    `/apps/${name}/volumes`,
                    volumeAge === undefined ? [] : [{ id: `vol_1`, created_at: new Date(Date.now() - volumeAge * 60_000).toISOString() }],
                ),
            ]),
            deletes,
        ]);
        const prisma = fakePrisma({
            hostedMachine: named(records.rows),
            hostedPoolMachine: named([`intentic-sbx-pool-warm1`]),
            sandboxTrash: named(records.trashed),
            sandboxTombstone: tunnels(records.deleted),
            sandbox: tunnels(records.live),
        });
        const report = await reapHostedOrphans(prisma, config(), logger);
        const deleted = calls.filter((entry) => entry.method === `DELETE`).map((entry) => new URL(entry.url).pathname.split(`/`).at(-1));
        expect(deleted.toSorted()).toEqual(report.destroyed.toSorted());
        return { report, calls };
    };

    const APP = `intentic-sbx-abc`;
    it.each<[string, Omit<FlyApp, "name">, Parameters<typeof reap>[1], object]>([
        [`destroys a deleted sandbox's app`, { machines: ours() }, { deleted: [APP] }, { destroyed: [APP], forgotten: [] }],
        [`destroys a deleted sandbox's app holding only a builder`, { machines: ours({ role: `build` }) }, { deleted: [APP] }, { destroyed: [APP] }],
        [`destroys a deleted sandbox's app that lost its machine`, { volumeAge: 120 }, { deleted: [APP] }, { destroyed: [APP] }],
        // Warm stock carries no person's work (a claim re-stamps its machine first), so its stamp is evidence enough.
        [`destroys warm stock nobody claimed, with no record needed`, { machines: ours({ role: `warm` }) }, {}, { destroyed: [APP] }],
        // No machine and no volume holds nobody's disk.
        [`destroys an app holding neither machine nor volume, with no record needed`, {}, {}, { destroyed: [APP], forgotten: [] }],
        [
            `leaves another deployment's app`,
            { machines: [flyMachine({ platform: `deadbeefcafe`, role: `sandbox` })] },
            { deleted: [APP] },
            { destroyed: [], skipped: { theirs: 1 } },
        ],
        [`leaves an app nobody stamped`, { machines: [flyMachine()] }, { deleted: [APP] }, { destroyed: [], skipped: { unknown: 1 } }],
        // Absence is not deletion: a platform restored from an older backup has no record of any sandbox made since.
        [
            `leaves an app no deletion record names, and reports it`,
            { machines: ours() },
            {},
            { destroyed: [], forgotten: [APP], skipped: { forgotten: 1 } },
        ],
        // Exactly what Fly losing a machine leaves of a sandbox nobody deleted: its disk.
        [`leaves a volume no deletion record names, and reports it`, { volumeAge: 120 }, {}, { destroyed: [], forgotten: [APP] }],
        [`leaves the volume of a sandbox that still exists`, { volumeAge: 120 }, { live: [APP] }, { destroyed: [], skipped: { live: 1 } }],
        [`leaves a deleted sandbox's app inside its recovery window`, { machines: ours() }, { deleted: [APP], trashed: [APP] }, { destroyed: [] }],
        // A provision in flight owns Fly resources before its row exists.
        [`leaves an app whose machine is minutes old`, { machines: ours({ ageMinutes: 2 }) }, { deleted: [APP] }, { destroyed: [] }],
        [`leaves an app whose volume is minutes old`, { volumeAge: 2 }, { deleted: [APP] }, { destroyed: [] }],
    ])(`%s`, async (_, app, records, expected) => {
        expect((await reap([{ name: APP, ...app }], records)).report).toMatchObject(expected);
    });

    it(`leaves machines a row or the warm pool holds, and never even asks about an app outside its prefix`, async () => {
        const held = [`intentic-sbx-live`, `intentic-sbx-pool-warm1`];
        const { report, calls } = await reap(
            [...held, `unrelated-app`].map((name) => ({ name, machines: ours() })),
            { rows: [`intentic-sbx-live`], deleted: held },
        );
        expect(report.destroyed).toEqual([]);
        expect(calls.some((entry) => entry.url.includes(`unrelated-app`))).toBe(false);
    });

    // A wrong database (a copy with its own deletions, an unrun migration) can still read as "destroy everything", and a
    // share of the fleet that large is more likely that than litter.
    it(`refuses the whole pass when it would destroy an implausible share of the fleet`, async () => {
        const all = Array.from({ length: 8 }, (_, index) => `intentic-sbx-k${index}z`);
        const { report } = await reap(
            all.map((name) => ({ name, machines: ours() })),
            { deleted: all },
        );
        expect(report.destroyed).toEqual([]);
        expect(report.refused).toHaveLength(8);
    });

    // A backlog past the cap has to shrink pass by pass, not refuse every pass.
    it(`destroys the oldest collectable apps up to its cap and defers the rest to the next pass`, async () => {
        // Forty apps, thirty-four of them rows: a cap of four (a tenth of the fleet), and six collectable, well under the
        // quarter that would read as a wrong database. k0z is the newest and k5z the oldest.
        const known = Array.from({ length: 34 }, (_, index) => `intentic-sbx-row${index}z`);
        const gone = Array.from({ length: 6 }, (_, index) => `intentic-sbx-k${index}z`);
        const { report } = await reap(
            [...known.map((name) => ({ name })), ...gone.map((name, index) => ({ name, machines: ours({ ageMinutes: 120 + index * 60 }) }))],
            { rows: known, deleted: gone },
        );
        expect(report.destroyed).toEqual([`intentic-sbx-k5z`, `intentic-sbx-k4z`, `intentic-sbx-k3z`, `intentic-sbx-k2z`]);
        expect(report.deferred).toEqual([`intentic-sbx-k1z`, `intentic-sbx-k0z`]);
    });
});

describe(`sandbox routes: the hosted lane's gates`, () => {
    const user = { id: `u1`, email: `owner@example.com`, name: `Owner`, image: null, emailVerified: true };
    const routeContext = (over?: Partial<OrpcContext>): OrpcContext =>
        ({ prisma: fakePrisma({}), config: config(), user, logger, headers: new Headers(), ...over }) as OrpcContext;
    const hostedConfig = (over: Record<string, unknown>): Config => config({ hosted: { ...config().hosted, ...over } });

    /* What the offer card says before anything is spent. hostedMachine.count answers two questions: no `where` is the whole
     * fleet (the ceiling), a `where` one owner's allowance; `fleet` answers only the first. */
    const fleet = (machines: number, stock: number) => ({
        hostedMachine: {
            count: jest.fn().mockImplementation((query?: { where?: unknown }) => Promise.resolve(query?.where === undefined ? machines : 0)),
        },
        hostedPoolMachine: { count: jest.fn().mockResolvedValue(stock) },
        hostedBuild: { count: jest.fn().mockResolvedValue(0) },
    });
    const OFFERED = { enabled: true, startJourney: true, unopenedDays: 21, projects: true, remaining: 1, hours: { allowance: 40, remaining: 40 } };
    const { hours: _hours, ...UNMETERED } = OFFERED;
    const { unopenedDays: _days, ...SUBSCRIBED } = OFFERED;
    it.each<[string, Config, Parameters<typeof fakePrisma>[0], HostedOffer]>([
        [`nothing where the lane is off`, hostedConfig({ flyApiToken: `` }), {}, { enabled: false, remaining: 0, projects: true }],
        [`one machine and its hours to a new account`, config(), {}, OFFERED],
        [`no hours where the platform meters none`, hostedConfig({ monthlyHours: 0 }), {}, UNMETERED],
        // The machine on offer is still a free one, so its hours are the free plan's whatever the account subscribes to.
        [
            `a subscriber the free plan's hours, and that they are on the plan`,
            config({ hostedPlan: { ...config().hostedPlan, stripeSecretKey: `sk`, stripePrices: `${PAID.id}=price_${PAID.id}` } }),
            { hostedPlan: { findUnique: jest.fn().mockResolvedValue({ status: `active`, items: [] }) } },
            { ...SUBSCRIBED, plan: true },
        ],
        [
            `a full lane once the fleet is at its ceiling with no stock left`,
            hostedConfig({ maxMachines: 100 }),
            fleet(100, 0),
            { ...OFFERED, full: true },
        ],
        // Claiming warm stock creates nothing new, so it is a machine to give even at the ceiling.
        [`a machine while there is warm stock to claim`, hostedConfig({ maxMachines: 100 }), fleet(98, 2), OFFERED],
    ])(`hostedOffer states %s`, async (_, platform, rows, offer) => {
        const context = routeContext({ config: platform, prisma: fakePrisma(rows) });
        expect(await call(sandboxRoutes.hostedOffer, undefined, { context })).toEqual(offer);
    });

    // The sandbox a wake reads, on a machine of the free rung.
    const wakeRow = (hosted: Record<string, unknown> = {}) => ({
        id: `s1`,
        removedAt: null,
        ownerId: `u1`,
        hosted: { id: `h1`, sandboxId: `s1`, appName: `intentic-sbx-a`, machineId: `m1`, wokeAt: null, tier: `free`, ...hosted },
    });
    const wake = (prisma: OrpcContext["prisma"], over: Partial<OrpcContext> = {}) =>
        call(sandboxRoutes.wake, { sandboxId: `s1` }, { context: routeContext({ prisma, ...over }) });

    /* A PAID SLOT'S HOURS ARE ITS MACHINE'S. The account's free hours, spent, refuse a free machine's wake; a machine
     * standing on a held Standard slot spends its own month instead, and wakes. The same machine with the slot gone
     * (a plan that stopped paying) spends the free hours again, and is refused with them. */
    it(`wakes a machine on a paid plan past the free hours, and refuses it once the plan stops paying`, async () => {
        const calls = stubFetch([on(`POST`, `/start`, { ok: true })]);
        const spent = (tier: string, plan: { status: string; items: { tier: string; quantity: number }[] }) =>
            fakePrisma({
                sandbox: { findFirst: jest.fn().mockResolvedValue(wakeRow({ tier })) },
                // The forty free hours, spent on this machine before it moved up a rung.
                hostedUsage: {
                    groupBy: jest.fn().mockResolvedValue([{ sandboxId: `s1`, tier: FREE_TIER.id, _sum: { minutes: FREE_TIER.monthlyHours * 60 } }]),
                },
                hostedPlan: { findUnique: jest.fn().mockResolvedValue(plan) },
                // The account's one machine as the meter reads it, and the row the wake opens its stretch on.
                hostedMachine: {
                    findMany: jest
                        .fn()
                        .mockResolvedValue([{ sandboxId: `s1`, tier, wokeAt: null, paid: tier !== FREE_TIER.id, planTo: null, planAt: null }]),
                    findUnique: jest.fn().mockResolvedValue({ wokeAt: null }),
                },
            });
        const slot = { status: `active`, items: [{ tier: PAID.id, quantity: 1 }] };
        // PAYMENT_REQUIRED specifically, so the editor can offer the plan without parsing the message.
        await expect(wake(spent(FREE_TIER.id, slot))).rejects.toMatchObject({
            code: `PAYMENT_REQUIRED`,
            message: expect.stringMatching(/free hosted hours of this sandbox's owner are used up/u),
        });
        await expect(wake(spent(PAID.id, { ...slot, status: `past_due` }))).rejects.toMatchObject({ code: `PAYMENT_REQUIRED` });
        expect(calls).toEqual([]);
        expect(await wake(spent(PAID.id, slot))).toEqual({ ok: true, asleep: true });
    });

    // Baseline sandbox row: ordinary creation, tunnel already claimed.
    const ownedRow = {
        id: `s1`,
        name: `mine`,
        image: null,
        ownerId: `u1`,
        token: `t0k3n`,
        tunnelId: `abcdef012345`,
        daemonUrl: null,
        lastSeenAt: null,
        setupCodeClaimedAt: null,
        setupReport: null,
        bootReport: null,
        announceRefusal: null,
        removedAt: null,
        removedBy: null,
    };

    const provision = (prisma: OrpcContext["prisma"], input: object = {}, over: Partial<OrpcContext> = {}) =>
        call(sandboxRoutes.hostedProvision, { sandboxId: `s1`, token: `t0k3n`, ...input }, { context: routeContext({ prisma, ...over }) });

    it(`hostedProvision refuses over-quota before touching any provider`, async () => {
        const fetchSpy = stubFetch([]);
        const prisma = fakePrisma({
            sandbox: { findFirst: jest.fn().mockResolvedValue(ownedRow) },
            // The account's one free sandbox, already made.
            hostedMachine: {
                findUnique: jest.fn().mockResolvedValue(null),
                findMany: jest.fn().mockResolvedValue([{ tier: FREE_TIER.id, paid: false, planTo: null }]),
                count: jest.fn().mockResolvedValue(1),
            },
        });
        await expect(provision(prisma)).rejects.toMatchObject({ code: `BAD_REQUEST` });
        expect(fetchSpy).toHaveLength(0);
    });

    // Refused at the door, before anything is read or made: which folder names may reach a machine is the contract's call.
    it(`hostedProvision refuses a project folder ic would refuse, before reading anything`, async () => {
        const fetchSpy = stubFetch([]);
        const findFirst = jest.fn().mockResolvedValue(ownedRow);
        const prisma = fakePrisma({ sandbox: { findFirst } });
        await expect(provision(prisma, { project: `public` })).rejects.toMatchObject({ code: `BAD_REQUEST` });
        expect({ fetched: fetchSpy.length, read: findFirst.mock.calls.length }).toEqual({ fetched: 0, read: 0 });
    });

    /* A PROJECT'S MACHINE is built to order, never claimed from warm stock, which had its first boot with no folder; and it
     * boots with the folder the editor named. */
    it(`hostedProvision builds a project's machine to order, booting with its folder`, async () => {
        const calls = stubFetch(coldBuild());
        const stock = jest.fn().mockResolvedValue([]);
        const create = jest.fn().mockResolvedValue({});
        const prisma = fakePrisma({
            sandbox: {
                findFirst: jest.fn().mockResolvedValue(ownedRow),
                findUniqueOrThrow: jest.fn().mockResolvedValue({ ...ownedRow, hosted: { region: `iad`, warm: false } }),
            },
            hostedMachine: { findUnique: jest.fn().mockResolvedValue(null), count: jest.fn().mockResolvedValue(0), create },
            hostedPoolMachine: { findMany: stock },
        });
        await provision(prisma, { project: `my-app` });
        expect(stock).not.toHaveBeenCalled();
        expect(calls.find((entry) => entry.method === `POST` && entry.url.includes(`/machines`))?.body).toMatchObject({
            config: { env: { [ENV_PROJECT_DIR]: `${WORKSPACE_ROOT}/my-app` } },
        });
        expect(create.mock.calls[0]?.[0]).toMatchObject({ data: { sandboxId: `s1`, warm: false } });
    });

    // The free rung is a free lane (free-lane.ts): an account that signs in only by email reaches it once Google is
    // linked, and can otherwise arrive straight onto a paid slot it bought.
    describe(`an account that signs in only by email`, () => {
        const emailOnly = (plan: { status: string; items: { tier: string; quantity: number }[] } | null, google = false) =>
            fakePrisma({
                account: { count: jest.fn().mockResolvedValue(google ? 1 : 0) },
                hostedPlan: { findUnique: jest.fn().mockResolvedValue(plan) },
                sandbox: {
                    findFirst: jest.fn().mockResolvedValue(ownedRow),
                    findUniqueOrThrow: jest.fn().mockResolvedValue({ ...ownedRow, hosted: { region: `iad`, warm: false } }),
                },
                hostedMachine: {
                    findUnique: jest.fn().mockResolvedValue(null),
                    count: jest.fn().mockResolvedValue(0),
                    create: jest.fn().mockResolvedValue({}),
                },
                hostedPoolMachine: { findMany: jest.fn().mockResolvedValue([]) },
            });

        const PAID_SLOT = { status: `active`, items: [{ tier: PAID.id, quantity: 1 }] };
        const offerOf = (prisma: OrpcContext["prisma"], tier?: HostedTier["id"]) =>
            call(sandboxRoutes.hostedOffer, tier === undefined ? undefined : { tier }, { context: routeContext({ prisma }) });

        // An explicit free choice stays free even beside a paid allocation, so it needs Google too.
        it.each([
            [`with no plan`, null, undefined],
            [`choosing the free rung beside a paid slot`, PAID_SLOT, FREE_TIER.id],
        ])(`is refused a free machine %s before any provider is asked, and told it needs Google`, async (_, plan, tier) => {
            const calls = stubFetch([]);
            expect(await offerOf(emailOnly(plan), tier)).toMatchObject({ remaining: 0, needsGoogle: true });
            await expect(provision(emailOnly(plan), { tier })).rejects.toMatchObject({ code: `FORBIDDEN`, data: { reason: GOOGLE_REQUIRED_REASON } });
            expect(calls).toEqual([]);
        });

        it(`refuses a requested paid tier with no allocation before touching the provider`, async () => {
            const calls = stubFetch([]);
            const prisma = emailOnly(null, true);
            expect(await offerOf(prisma, PAID.id)).toMatchObject({
                remaining: 0,
                hours: { allowance: PAID.monthlyHours, remaining: PAID.monthlyHours },
            });
            await expect(provision(prisma, { tier: PAID.id })).rejects.toMatchObject({ code: `BAD_REQUEST` });
            expect(calls).toEqual([]);
        });

        it.each([
            [false, undefined],
            [true, PAID.id],
        ])(`uses a paid allocation with Google linked %s and requested tier %s`, async (google, tier) => {
            const calls = stubFetch(coldBuild());
            const prisma = emailOnly(PAID_SLOT, google);
            expect(await offerOf(prisma, tier)).toMatchObject({
                remaining: 1,
                hours: { allowance: PAID.monthlyHours, remaining: PAID.monthlyHours },
            });
            await provision(prisma, { tier });
            expect(calls.find((entry) => entry.method === `POST` && entry.url.endsWith(`/machines`))?.body).toMatchObject({
                config: { guest: { cpus: PAID.cpus, memory_mb: PAID.memoryMb } },
            });
        });
    });

    // Not a gateway error: the editor can't tell a retryable fault from a capacity refusal it should treat differently.
    it(`hostedProvision answers a full fleet as unavailable, in words a person can act on`, async () => {
        const calls = stubFetch([]);
        const full = fakePrisma({ ...fleet(100, 0), sandbox: { findFirst: jest.fn().mockResolvedValue(ownedRow) } });
        await expect(provision(full, {}, { config: hostedConfig({ maxMachines: 100 }) })).rejects.toMatchObject({
            code: `SERVICE_UNAVAILABLE`,
            message: AT_CAPACITY_MESSAGE,
        });
        // The one call is the read of whether this sandbox's own app is still there (hosted.ts heldAppOf); nothing is made.
        expect(calls.map((entry) => entry.method)).toEqual([`GET`]);
    });

    it(`hostedProvision answers with the sandbox it already hosts, without creating anything`, async () => {
        const calls = stubFetch([]);
        const prisma = fakePrisma({
            sandbox: {
                findFirst: jest.fn().mockResolvedValue(ownedRow),
                // The platform kept the image it ran before, so the summary says it can go back.
                findUniqueOrThrow: jest.fn().mockResolvedValue({ ...ownedRow, hosted: { region: `iad`, warm: true, previousImage: PINNED } }),
            },
            hostedMachine: { findUnique: jest.fn().mockResolvedValue({ appName: `intentic-sbx-pool-abc123`, machineId: `m1` }) },
        });
        expect((await provision(prisma)).hosted).toEqual({ state: `unknown`, region: `iad`, warm: true, canRollBack: true });
        expect(calls).toEqual([]);
    });

    it(`hostedProvision answers with the winner's machine when a concurrent provision beat it, and takes its own app down`, async () => {
        const calls = stubFetch([...coldBuild(), deletes]);
        const prisma = fakePrisma({
            sandbox: {
                findFirst: jest.fn().mockResolvedValue(ownedRow),
                findUniqueOrThrow: jest.fn().mockResolvedValue({ ...ownedRow, hosted: { region: `iad`, warm: true } }),
            },
            hostedMachine: {
                // Null for the route's own pre-flight read, then the winner's row once the write is refused.
                findUnique: jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValue({ id: `hm1` }),
                create: jest.fn().mockRejectedValue(lostRace()),
            },
        });
        expect((await provision(prisma)).hosted).toEqual({ state: `unknown`, region: `iad`, warm: true, canRollBack: false });
        expect(calls.some((entry) => entry.method === `DELETE` && entry.url.includes(`/apps/intentic-sbx-`))).toBe(true);
    });

    // Releasing a machine destroys the volume under it, so the teardown is dated rather than queued for now: the disk
    // outlives the machine by the recovery window.
    it(`hostedRelease drops the machine and dates its teardown past the recovery window, asking the provider nothing`, async () => {
        const calls = stubFetch([]);
        const machineDelete = jest.fn().mockResolvedValue({});
        const upsert = jest.fn().mockResolvedValue({});
        const prisma = fakePrisma({
            sandbox: {
                findFirst: jest.fn().mockResolvedValue(ownedRow),
                findUniqueOrThrow: jest
                    .fn()
                    .mockResolvedValueOnce({ ...ownedRow, hosted: { id: `h1`, appName: `intentic-sbx-a`, wokeAt: null } })
                    .mockResolvedValue({ ...ownedRow, hosted: null }),
            },
            hostedCleanup: { upsert },
            hostedMachine: { findUnique: jest.fn().mockResolvedValue({ appName: `intentic-sbx-a` }), delete: machineDelete },
        });
        const before = Date.now();
        expect((await call(sandboxRoutes.hostedRelease, { sandboxId: `s1` }, { context: routeContext({ prisma }) })).hosted).toBeNull();
        expect(calls).toEqual([]);
        expect(machineDelete.mock.calls).toEqual([[{ where: { id: `h1` } }]]);
        expect(upsert).toHaveBeenCalledTimes(1);
        const [[queued]] = upsert.mock.calls as [[{ where: unknown; create: { deleteAfter: Date }; update: { deleteAfter: Date } }]];
        expect(queued.where).toEqual({ appName: `intentic-sbx-a` });
        expect(queued.update.deleteAfter).toEqual(queued.create.deleteAfter);
        expect(queued.create.deleteAfter.getTime()).toBeGreaterThanOrEqual(before + RECOVERY_WINDOW_MS);
        expect(queued.create.deleteAfter.getTime()).toBeLessThanOrEqual(Date.now() + RECOVERY_WINDOW_MS);
    });

    // The rows a restart or a way back reads, the machine row as `hosted`.
    const changing = (hosted: Record<string, unknown> = {}, over: Record<string, ReturnType<typeof jest.fn>> = {}) => {
        const update = jest.fn().mockResolvedValue({});
        const prisma = fakePrisma({
            sandbox: { findFirst: jest.fn().mockResolvedValue(ownedRow), findUnique: checkingIn({ tokenDigest: sha256Hex(`t0k3n`) }) },
            hostedMachine: { findUnique: jest.fn().mockResolvedValue({ ...RESTART_ROW, ...hosted }), update, ...over },
        });
        return { prisma, update };
    };
    const restart = (prisma: OrpcContext["prisma"]) => call(sandboxRoutes.hostedRestart, { sandboxId: `s1` }, { context: routeContext({ prisma }) });
    const rollback = (prisma: OrpcContext["prisma"]) =>
        call(sandboxRoutes.hostedRollback, { sandboxId: `s1` }, { context: routeContext({ prisma }) });
    // The meter's stretch, opened once the machine runs.
    const METERED = expect.objectContaining({ where: { id: `h1` }, data: expect.objectContaining({ wokeAt: expect.any(Date) }) });

    it(`hostedRestart refreshes the current image onto the existing volume, and meters the run once it is up`, async () => {
        const fly = configuredFly(currentTunnelEnv(), `started`);
        // A digest the owner once went back from no longer holds a restart back once `:stable` names another.
        const { prisma, update } = changing({ skippedDigest: `sha256:${`9`.repeat(64)}` });
        expect(await restart(prisma)).toEqual({ ok: true });
        // Today's stock digest, on the same volume, with this sandbox's identity; the planner was asked first, and the new
        // daemon once it ran.
        const applied = finalConfigOf(fly);
        expect(applied.image).toBe(`ghcr.io/intentic/sandbox@${STABLE_DIGEST}`);
        expect(applied.mounts).toEqual([{ volume: `vol_1`, path: `/data` }]);
        expect(applied.env[`CONNECT_TOKEN`]).toBe(`t0k3n`);
        expect(applied.env[`OWNER_EMAIL`]).toBe(`owner@example.com`);
        expect(execsIn(fly)).toEqual([`planner`, `health`]);
        // The digest it ran before is the way back the owner's rollback takes.
        expect(update).toHaveBeenCalledWith({
            where: { id: `h1` },
            data: {
                previousImage: PINNED,
                previousEnvironmentHash: null,
                unprovenImage: null,
                skippedDigest: null,
                image: null,
                environmentHash: null,
                baseImage: null,
                baseDigest: null,
                // The new image is on probation from the moment its daemon was seen to come up (hosted-probation.ts).
                probationSince: expect.any(Date),
                probationStrikes: 0,
            },
        });
        // Restart replaces the config too, so it must observe the machine running rather than merely asking it to.
        const lastUpdate = fly.calls.findLastIndex((entry) => entry.method === `POST` && entry.path.endsWith(`/machines/m1`));
        expect(fly.calls.findLastIndex((entry) => entry.path.endsWith(`/machines/m1/start`))).toBeGreaterThan(lastUpdate);
        expect(runningIn(fly)).toBe(true);
        expect(update).toHaveBeenCalledWith(METERED);
    });

    /* THE STATE GATE'S REFUSAL, where the owner reads it. Today's digest cannot convert this sandbox's stored state, so
     * the restart keeps the version the machine ran (with the fresh config around it), runs it, meters it, and answers
     * the conflict in the refusal's own words. */
    it(`hostedRestart keeps the machine's version and says why when today's digest cannot convert its state`, async () => {
        const fly = configuredFly(currentTunnelEnv(), `started`);
        fly.commands.answer = () => ({
            exit_code: 0,
            stdout: `${JSON.stringify({ ...CLEAR_STATE_PLAN, ok: false, failures: [{ document: `notes/theme.json`, detail: `theme: not a colour` }] })}\n`,
            stderr: ``,
        });
        const { prisma, update } = changing();
        const refused = await restart(prisma).catch((error: unknown) => error);
        expect(refused).toMatchObject({
            code: `CONFLICT`,
            message: `intentic 9.9.9 cannot convert this sandbox's stored state, so the update was stopped before it began and the sandbox stays on the version it had (notes/theme.json: theme: not a colour)`,
        });
        expect(finalConfigOf(fly).image).toBe(PINNED);
        expect(finalConfigOf(fly).env[STATE_PROBE_ENV]).toBeUndefined();
        expect(runningIn(fly)).toBe(true);
        expect(update).toHaveBeenCalledWith(METERED);
    });

    /* A RESTART MUST NOT SILENTLY UNDO A ROLLBACK. The owner went back from today's `:stable`; while `:stable` still
     * names it, a restart keeps the version the machine runs. */
    it(`hostedRestart keeps the version the owner went back to while :stable still names the one they left`, async () => {
        const fly = configuredFly(currentTunnelEnv(), `started`);
        expect(await restart(changing({ skippedDigest: STABLE_DIGEST }).prisma)).toEqual({ ok: true });
        expect(finalConfigOf(fly).image).toBe(PINNED);
        expect(runningIn(fly)).toBe(true);
    });

    // The platform's own act: it needs nothing of the daemon, and says so before it stops anything.
    it(`hostedRollback answers CONFLICT when no earlier image is kept, and stops nothing`, async () => {
        const calls = stubFetch([]);
        await expect(rollback(changing({ previousImage: null }).prisma)).rejects.toMatchObject({ code: `CONFLICT` });
        expect(calls).toEqual([]);
    });

    it(`hostedRollback goes back to the image kept before the last change, and meters the run`, async () => {
        const fly = configuredFly(currentTunnelEnv(), `started`);
        machineIn(fly).config = { image: `ghcr.io/intentic/sandbox@${STABLE_DIGEST}`, env: currentTunnelEnv() };
        const { prisma, update } = changing({ image: null, previousImage: PINNED });
        expect(await rollback(prisma)).toEqual({ ok: true });
        expect(finalConfigOf(fly).image).toBe(PINNED);
        expect(finalConfigOf(fly).env[`OWNER_EMAIL`]).toBe(`owner@example.com`);
        expect(runningIn(fly)).toBe(true);
        // The digest it left is the way forward, and skipped by restarts while `:stable` still names it.
        const left = { previousImage: `ghcr.io/intentic/sandbox@${STABLE_DIGEST}`, skippedDigest: STABLE_DIGEST };
        expect(update).toHaveBeenCalledWith({ where: { id: `h1` }, data: expect.objectContaining(left) });
        expect(update).toHaveBeenCalledWith(METERED);
    });

    // The machine is gone and the app, with its volume, is not: the replacement adopts the disk (hosted.ts adoptHostedApp).
    it(`hostedRestart adopts the sandbox's own app and its disk when only the machine is gone`, async () => {
        const own = `intentic-sbx-${sandboxIdFromToken(`t0k3n`)}`;
        const created = jest.fn().mockResolvedValue({});
        // The dead row until the rebuild deletes it: `sandboxId` is unique, so the replacement can't be written beside it.
        let row: Record<string, unknown> | null = { ...RESTART_ROW, appName: own };
        const rowDelete = jest.fn(async () => {
            row = null;
            return {};
        });
        const gone = { error: `machine not found` };
        const calls = stubFetch([
            on(`POST`, `/machines/m1/stop`, gone, 404),
            on(`GET`, `/machines/m1`, gone, 404),
            on(`POST`, `/machines/m1`, gone, 404),
            on(`GET`, `/apps/${own}`, { name: own }),
            on(`GET`, `/apps/${own}/machines`, []),
            on(`GET`, `/apps/${own}/volumes`, [{ id: `vol_1`, region: `iad`, size_gb: 10 }]),
            on(`POST`, `/apps/${own}/machines`, { id: `m2`, state: `created` }),
        ]);
        const { prisma } = changing({}, { findUnique: jest.fn(async () => row), create: created, delete: rowDelete });
        expect(await restart(prisma)).toEqual({ ok: true });
        expect(rowDelete).toHaveBeenCalledWith({ where: { id: `h1` } });
        expect(created).toHaveBeenCalledWith({ data: expect.objectContaining({ machineId: `m2`, volumeId: `vol_1`, appName: own }) });
        expect(calls.some((entry) => entry.method === `DELETE`)).toBe(false);
    });

    it(`hostedRestart destroys nothing when the provider merely refuses`, async () => {
        const rowDelete = jest.fn();
        stubFetch([
            on(`POST`, `/machines/m1/stop`, { ok: true }),
            on(`GET`, `/machines/m1`, { id: `m1`, state: `stopped` }),
            on(`POST`, `/machines/m1`, { error: `host unavailable` }, 500),
        ]);
        await expect(restart(changing({}, { delete: rowDelete }).prisma)).rejects.toMatchObject({ code: `BAD_GATEWAY` });
        expect(rowDelete).not.toHaveBeenCalled();
    });

    // Distinguish from `unknown`, which means keep waiting; `gone` must only mean actually destroyed.
    it(`hostedStatus answers gone when the provider says there is no such machine`, async () => {
        stubFetch([on(`GET`, `/machines/m1`, { error: `app not found` }, 404)]);
        expect(await call(sandboxRoutes.hostedStatus, { sandboxId: `s1` }, { context: routeContext({ prisma: changing().prisma }) })).toEqual({
            machine: `gone`,
        });
    });

    it(`wake drops the row and the sandbox's dead address when the provider has no such machine`, async () => {
        stubFetch([{ match: () => true, respond: () => json({ error: `machine not found` }, 404) }]);
        const update = jest.fn().mockResolvedValue({});
        const remove = jest.fn().mockResolvedValue({});
        const prisma = fakePrisma({
            sandbox: { findFirst: jest.fn().mockResolvedValue(wakeRow()), update },
            hostedMachine: { findUnique: jest.fn().mockResolvedValue({ wokeAt: null }), delete: remove },
        });
        await expect(wake(prisma)).rejects.toMatchObject({ code: `NOT_FOUND` });
        // The row goes so the offer stops counting a machine that no longer exists against the owner's allowance, and the
        // address so the browser offers setup instead of reconnecting forever.
        expect(remove).toHaveBeenCalledWith({ where: { id: `h1` } });
        expect(update).toHaveBeenCalledWith({ where: { id: `s1` }, data: { daemonUrl: null } });
    });

    // A refusal is not evidence of anything; treating it as "gone" would reset every hosted sandbox on one bad minute.
    it(`wake keeps the row when the provider merely refuses`, async () => {
        stubFetch([{ match: () => true, respond: () => json({ error: `host unavailable` }, 500) }]);
        const remove = jest.fn();
        const prisma = fakePrisma({ sandbox: { findFirst: jest.fn().mockResolvedValue(wakeRow()) }, hostedMachine: { delete: remove } });
        await expect(wake(prisma)).rejects.toMatchObject({ code: `BAD_GATEWAY` });
        expect(remove).not.toHaveBeenCalled();
    });

    /* Woken by a member, on a machine configured before hosted machines dialled the edge (71dbfb7145): the wake hands it
     * the tunnel, whose grant names the id the edge reads off the machine's own address, and keeps the owner's identity. */
    it(`wake starts the machine for an accepted member's hosted sandbox, giving an old one the tunnel, and meters it`, async () => {
        const fly = configuredFly(PRE_TUNNEL_ENV);
        const findFirst = jest
            .fn()
            .mockResolvedValue({ ...wakeRow({ region: `iad`, ...WAKE_TARGET }), token: WAKE_TOKEN, owner: { email: `Owner@Example.com` } });
        const update = jest.fn().mockResolvedValue({});
        const prisma = fakePrisma({
            sandbox: { findFirst, findUnique: checkingIn({ tokenDigest: sha256Hex(WAKE_TOKEN) }) },
            hostedMachine: { findUnique: jest.fn().mockResolvedValue({ wokeAt: null }), update },
        });
        const member = { ...user, id: `u2`, email: `Member@example.com` };
        expect(await wake(prisma, { user: member })).toEqual({ ok: true, asleep: true });
        expect(findFirst.mock.calls[0]?.[0]?.where?.OR).toEqual([
            heldBy(member),
            { members: { some: { email: `member@example.com`, acceptedAt: { not: null } } } },
        ]);
        const { env } = finalConfigOf(fly);
        expect(env[`OWNER_EMAIL`]).toBe(`owner@example.com`);
        const grant = verifyReachabilityGrant(publicKeyPemOf(testIngressConfig.signingKey), env[`SANDBOX_GRANT`] ?? ``);
        expect(grant?.sandboxId).toBe(hostOwnerId(new URL(env[`SANDBOX_PUBLIC_URL`] ?? ``).host));
        expect(runningIn(fly)).toBe(true);
        expect(update).toHaveBeenCalledWith(METERED);
    });

    // A trash, a release or the idle sweep deleted the row between this wake's read and its start (specs/HostedStretch.tla).
    it(`wake stops the machine it started when the row went meanwhile`, async () => {
        const calls = stubFetch([on(`POST`, `/machines/m1/start`, { ok: true }), on(`POST`, `/machines/m1/stop`, { ok: true })]);
        // What the stretch's row lock finds: no row.
        const prisma = fakePrisma({
            sandbox: { findFirst: jest.fn().mockResolvedValue(wakeRow()) },
            hostedMachine: { findUnique: jest.fn().mockResolvedValue(null) },
        });
        await expect(wake(prisma)).rejects.toMatchObject({ code: `NOT_FOUND` });
        expect(calls.filter((entry) => entry.method === `POST`).map((entry) => entry.url.split(`/`).pop())).toEqual([`start`, `stop`]);
    });
});
