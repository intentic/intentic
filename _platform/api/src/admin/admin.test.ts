import { FREE_TIER, type HostedTier, PAID_TIERS } from "@intentic/constants";
import type { PrismaClient } from "@intentic/prisma";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { pino } from "pino";
import { type Config, configSchema } from "../config.js";
import type { OrpcContext } from "../context.js";
import { requireAdmin } from "../guards.js";
import { adminAttention } from "./admin-attention.js";
import { adminCosts } from "./admin-costs.js";
import { operatorTables } from "./operator-problems.testing.js";
import { sendAdminDigest } from "./admin-digest.js";
import { adminFunnel } from "./admin-funnel.js";
import { rollupAdminDaily } from "./admin-rollup.js";
import { adminUsers } from "./admin-users.js";
import { adminRoutes } from "./admin.routes.js";

// The admin surface's security story is one guard and one gate on every mutation. Reads are pinned on arithmetic that
// would drift silently.

const NOW = new Date(`2026-08-25T10:30:00Z`);
const ADMIN = `radarsu@gmail.com`;
const ENTRY = PAID_TIERS[0] as HostedTier;
const logger = pino({ level: `silent` });

const configWith = (admin: { emails?: string; mutations?: string; signIn?: `google` | `any` } = {}, over: object = {}): Config =>
    configSchema.parse({
        database: { url: `postgres://test` },
        betterAuth: { secret: `admin-test-secret` },
        webOrigin: `https://app.test`,
        admin: { emails: ADMIN, ...admin },
        ...over,
    });

// SAFETY: a stand-in holding only the delegates its case reads; any other call throws and fails the test.
const prismaOf = (delegates: object): PrismaClient => delegates as never;

afterEach(() => unstubAllGlobals());

describe(`requireAdmin`, () => {
    it.each<[string, { listed: string; email?: string; confirmed?: boolean; google?: number; signIn?: `google` | `any` }, string]>([
        [`no session`, { listed: ADMIN }, `UNAUTHORIZED`],
        [`an empty allowlist`, { listed: ``, email: ADMIN }, `FORBIDDEN`],
        [`a stray empty entry`, { listed: `,,`, email: `` }, `FORBIDDEN`],
        [`an address not on the list`, { listed: ADMIN, email: `visitor@example.com` }, `FORBIDDEN`],
        // An inbox alone must not open a panel that reads every account.
        [`a listed address never confirmed`, { listed: ADMIN, email: ADMIN, confirmed: false }, `FORBIDDEN`],
        [`a listed address with no Google account`, { listed: ADMIN, email: ADMIN, google: 0 }, `FORBIDDEN`],
        [`a listed address, however it is spelled`, { listed: ` Ops@Example.COM , radarsu@gmail.com `, email: `RADARSU@gmail.com` }, `admitted`],
        [`a listed address with no Google account, where any sign-in will do`, { listed: ADMIN, email: ADMIN, google: 0, signIn: `any` }, `admitted`],
    ])(`%s`, async (_who, { listed, email, confirmed = true, google = 1, signIn = `google` }, answer) => {
        // SAFETY: the guard reads the user, the admin config and the account count, and nothing else.
        const context = {
            user: email === undefined ? null : { id: `u1`, email, name: `x`, image: null, emailVerified: confirmed },
            config: configWith({ emails: listed, signIn }),
            prisma: prismaOf({ account: { count: async () => google } }),
        } as OrpcContext;
        expect(await requireAdmin(context).then(() => `admitted`, (error: { code: string }) => error.code)).toBe(answer);
    });
});

describe(`every admin mutation`, () => {
    const target = { id: `u2`, email: `victim@example.com` };
    const ask = async (path: string, body: object, options: { as?: string; mutations?: boolean; account?: { id: string; email: string } } = {}): Promise<number> => {
        // Only the account a confirmation names is ever read: any further call is a refusal that let something through.
        const context = {
            prisma: prismaOf({ user: { findUnique: async () => options.account ?? target } }),
            config: configWith({ mutations: String(options.mutations ?? true), signIn: `any` }),
            user: { id: `u1`, email: options.as ?? ADMIN, name: `x`, image: null, emailVerified: true },
            logger,
        } as OrpcContext;
        const request = new Request(`http://api.test/rpc/admin${path}`, { method: `POST`, headers: { "content-type": `application/json` }, body: JSON.stringify(body) });
        const { response } = await new OpenAPIHandler({ admin: adminRoutes }).handle(request, { context, prefix: `/rpc` });
        return response?.status ?? 0;
    };

    it.each([
        [`/machine/stop`, { sandboxId: `sb1`, confirm: `sb1` }, { confirm: `sb2` }],
        [`/user/delete`, { userId: `u2`, confirmEmail: target.email }, { confirmEmail: `wrong@example.com` }],
        [`/user/suspend`, { userId: `u2`, reason: `mining`, confirmEmail: target.email }, { confirmEmail: `wrong@example.com` }],
        [`/user/unsuspend`, { userId: `u2`, confirmEmail: target.email }, { confirmEmail: `wrong@example.com` }],
        [`/directory/hide`, { sandboxId: `sb1`, reason: `impersonates`, confirm: `sb1` }, { confirm: `sb2` }],
        [`/directory/unhide`, { sandboxId: `sb1`, confirm: `sb1` }, { confirm: `sb2` }],
        [`/share/hold`, { shareId: `a`.repeat(22), reason: `abuse`, confirm: `a`.repeat(22) }, { confirm: `b` }],
        [`/share/release`, { shareId: `a`.repeat(22), confirm: `a`.repeat(22) }, { confirm: `b` }],
    ])(`%s refuses a non-admin, a deployment with mutations off, and a confirmation that names something else`, async (path, body, mistyped) => {
        expect([
            await ask(path, body, { as: `visitor@example.com` }),
            await ask(path, body, { mutations: false }),
            await ask(path, { ...body, ...mistyped }),
        ]).toEqual([403, 403, 400]);
    });

    it.each([`/user/delete`, `/user/suspend`])(`%s refuses the signed-in admin's own account`, async (path) => {
        expect(await ask(path, { userId: `u1`, reason: `x`, confirmEmail: ADMIN }, { account: { id: `u1`, email: ADMIN } })).toBe(400);
    });
});

describe(`adminFunnel`, () => {
    const config = configWith({ emails: `owner@intentic.test` }, { hosted: { canaryEmail: `canary@intentic.test`, appPrefix: `sbx` }, telemetry: { internalAccounts: `@qa.test` } });
    const RECENT = new Date(`2026-08-24T12:00:00Z`);
    const OLD = new Date(`2026-08-01T12:00:00Z`);
    // Before the activation window's 30 days.
    const LONG_AGO = new Date(`2026-06-01T12:00:00Z`);
    const hoursAfter = (at: Date, hours: number): Date => new Date(at.getTime() + hours * 3_600_000);
    const NEVER = { setupCodeClaimedAt: null, lastSeenAt: null, firstAnnouncedAt: null, firstTurnAt: null, hosted: null };
    const account = (email: string, createdAt: Date, sandboxes: Partial<Record<keyof typeof NEVER, unknown> & { tunnelId: string }>[] = [], apps: string[] = []) => ({
        id: email,
        email,
        createdAt,
        sandboxes: sandboxes.map((sandbox, index) => ({ id: `${email}-${index}`, tunnelId: `${email}-tn${index}`, ...NEVER, ...sandbox })),
        hostedProvisions: apps.map((appName) => ({ appName })),
    });
    const funnelOf = (...accounts: ReturnType<typeof account>[]) => adminFunnel(prismaOf({ user: { findMany: async () => accounts } }), config, () => NOW);

    it(`counts each stage as distinct accounts, each a superset of the next, the team's own left out`, async () => {
        const used = { lastSeenAt: RECENT, firstAnnouncedAt: LONG_AGO, firstTurnAt: LONG_AGO };
        const funnel = await funnelOf(
            account(`none@x.test`, OLD),
            account(`made@x.test`, OLD, [{}, {}]),
            account(`claimed@x.test`, OLD, [{ setupCodeClaimedAt: OLD }]),
            account(`hostedonly@x.test`, OLD, [{ hosted: { id: `m1` } }]),
            account(`gone@x.test`, LONG_AGO, [{ ...used, lastSeenAt: OLD }]),
            account(`active@x.test`, LONG_AGO, [used, { lastSeenAt: OLD }]),
            // Up all week and never a person's finished turn: connected, but neither activated nor active.
            account(`idle@x.test`, LONG_AGO, [{ ...used, firstTurnAt: null }]),
            // Activated on one sandbox gone quiet, another up all week unused: active asks both of the same sandbox.
            account(`split@x.test`, LONG_AGO, [{ ...used, lastSeenAt: OLD }, { ...used, firstTurnAt: null }]),
            // A first turn on a sandbox that never announced: the stage must not outgrow connected.
            account(`odd@x.test`, OLD, [{ firstTurnAt: OLD }]),
            account(`Owner@Intentic.test`, RECENT, [used]),
            account(`canary@intentic.test`, RECENT, [{ hosted: { id: `m2` } }]),
            account(`bot@qa.test`, RECENT, [{ lastSeenAt: OLD }]),
        );
        expect(funnel.funnel).toEqual({ accounts: 9, withSandbox: 8, setupEngaged: 6, connected: 4, firstTurn: 3, activeLast7: 1 });
        expect(funnel.unfiltered).toEqual({ accounts: 12, withSandbox: 11, setupEngaged: 9, connected: 6, firstTurn: 4, activeLast7: 2 });
        expect(funnel.internalAccounts).toBe(3);
        // Nobody activated in the window: null, never zero hours.
        expect(funnel.activation).toBeNull();
        expect(funnel.signupSeries).toHaveLength(30);
        expect(funnel.signupSeries.reduce((sum, day) => sum + day.count, 0)).toBe(5);
    });

    it(`splits the lanes, a collected hosted sandbox still hosted, and one of each counted in both`, async () => {
        const funnel = await funnelOf(
            account(`h@x.test`, OLD, [{ hosted: { id: `m1` }, lastSeenAt: RECENT, firstTurnAt: OLD }]),
            // The machine row is gone, its provision names the app by the sandbox's tunnel id.
            account(`collected@x.test`, OLD, [{ tunnelId: `tn-c`, lastSeenAt: OLD, firstTurnAt: OLD }], [`sbx-tn-c`]),
            account(`own@x.test`, OLD, [{ lastSeenAt: RECENT }]),
            account(`both@x.test`, OLD, [{ hosted: { id: `m2` }, lastSeenAt: OLD }, { lastSeenAt: RECENT, firstTurnAt: RECENT }], [`sbx-other`]),
        );
        expect(funnel.lanes).toEqual({
            hosted: { connected: 3, firstTurn: 2, activeLast7: 1 },
            ownMachine: { connected: 2, firstTurn: 1, activeLast7: 1 },
        });
    });

    it(`medians the time to connect by when it happened, and to a first turn by when the account signed up`, async () => {
        const timed = (createdAt: Date, ...hours: number[]) => hours.map((after) => ({ lastSeenAt: RECENT, firstAnnouncedAt: hoursAfter(createdAt, after), firstTurnAt: hoursAfter(createdAt, after + 1) }));
        const funnel = await funnelOf(
            // The earliest of each account's sandboxes counts.
            account(`alice@x.test`, OLD, timed(OLD, 2, 48)),
            account(`bob@x.test`, OLD, timed(OLD, 10)),
            // Connected before the window and used in it: neither a first connect nor a first turn that took months.
            account(`carol@x.test`, LONG_AGO, [{ firstAnnouncedAt: LONG_AGO }, { firstAnnouncedAt: RECENT, firstTurnAt: RECENT }]),
        );
        expect([funnel.activation, funnel.toFirstTurn]).toEqual([
            { medianHours: 6, count: 2 },
            { medianHours: 7, count: 2 },
        ]);
    });
});

const QUIET = { sandbox: [], hostedPlan: [], hostedPoolMachine: [], hostedStrike: [], hostedMachine: [], user: [] };

it(`ages event-shaped rows off the attention feed, so a row nothing can ever clear stops nagging every morning`, async () => {
    const inside = new Date(`2026-08-25T08:00:00Z`);
    // Claimed, announced or refused weeks ago: only a daemon that boots again would clear these, and it never will.
    const dead = new Date(`2026-07-10T10:30:00Z`);
    // Filters like the database would, so the window is proved rather than just passed along.
    const findMany = async ({ where }: { where: Record<string, { gt?: Date } | null> }) => {
        const [field, bound] = Object.entries(where).find(([, filter]) => filter?.gt instanceof Date) ?? [``, null];
        return [inside, dead]
            .filter((at) => bound?.gt !== undefined && at > bound.gt)
            .map((at) => ({ id: `sb`, name: `box`, owner: { email: `alice@example.com` }, bootReport: null, setupReport: null, announceRefusal: {}, [field]: at }));
    };
    const quiet = Object.fromEntries(Object.entries(QUIET).map(([table, rows]) => [table, { findMany: async () => rows }]));
    const attention = await adminAttention(prismaOf({ ...quiet, sandbox: { findMany } }), () => NOW);
    expect(attention.items.map((item) => [item.kind, item.at])).toEqual([
        [`unreachable-sandbox`, inside.toISOString()],
        [`announce-refusal`, inside.toISOString()],
        [`stuck-setup`, inside.toISOString()],
    ]);
});

describe(`sendAdminDigest`, () => {
    const digest = async (latchWins: boolean, findings: Parameters<typeof sendAdminDigest>[4], readAt?: Date) => {
        const sent: { to: string; html: string }[] = [];
        stubGlobal(`fetch`, async (_url: unknown, init: RequestInit) => {
            sent.push(JSON.parse(String(init.body)));
            return Response.json({});
        });
        const quiet = Object.fromEntries(Object.entries(QUIET).map(([table, rows]) => [table, { findMany: async () => rows }]));
        const prisma = prismaOf({ ...quiet, ...operatorTables([], readAt === undefined ? [] : [{ id: `feed`, readAt }]), adminDailyStat: { updateMany: async () => ({ count: latchWins ? 1 : 0 }) } });
        const config = configWith({ emails: `${ADMIN}, ops@example.com` }, { email: { apiKey: `k`, from: `x@y.test` } });
        await sendAdminDigest(prisma, config, logger, `2026-08-24`, findings);
        return sent;
    };

    it(`mails every admin once a day what the sweeps found, a name somebody typed as text, and nobody on a quiet day`, async () => {
        const found = [{ severity: `warning` as const, title: `Setup stuck for “<a href=x>box</a>”` }];
        const sent = await digest(true, found);
        expect(sent.map((mail) => mail.to)).toEqual([ADMIN, `ops@example.com`]);
        expect(sent[0]?.html).toContain(`&lt;a href=x&gt;box`);
        expect(await digest(false, found)).toEqual([]);
        expect(await digest(true, [])).toEqual([]);
        // The operators' sandbox reads the same from the problem list.
        expect(await digest(true, found, new Date())).toEqual([]);
    });
});

it(`adds up a month's hosted cost per rung, and one owner's minutes across sandboxes`, async () => {
    const machine = (sandboxId: string, tier: HostedTier) => ({ sandboxId, tier: tier.id, volumeGb: 10, wokeAt: null, idleWarnedAt: null });
    const usage = new Map<string, unknown[]>([
        [`ownerId`, [{ ownerId: `u1`, _sum: { minutes: 420 } }, { ownerId: `gone`, _sum: { minutes: 60 } }]],
        [`sandboxId`, [{ sandboxId: `s1`, _sum: { minutes: 180 } }, { sandboxId: `s2`, _sum: { minutes: 240 } }, { sandboxId: null, _sum: { minutes: 60 } }]],
    ]);
    const prisma = prismaOf({
        hostedMachine: { findMany: async () => [machine(`s1`, FREE_TIER), machine(`s2`, ENTRY), machine(`s3`, ENTRY)] },
        hostedUsage: { aggregate: async () => ({ _sum: { minutes: 480 } }), groupBy: async ({ by }: { by: [string] }) => usage.get(by[0]) },
        hostedPoolMachine: { findMany: async () => [] },
        user: { findMany: async () => [{ id: `u1`, email: `heavy@example.com` }] },
    });
    const { hosted } = await adminCosts(prisma, configWith());
    expect(hosted.topOwners).toEqual([{ email: `heavy@example.com`, minutes: 420 }]);
    const byTier = new Map(hosted.byTier.map((row) => [row.tier, row]));
    expect(byTier.get(ENTRY.id)).toMatchObject({ machines: 2, minutes: 240, priceUsd: ENTRY.priceUsd * 2 });
    expect(byTier.get(FREE_TIER.id)).toMatchObject({ machines: 1, minutes: 180, priceUsd: 0 });
});

it(`pages accounts by one row past the limit, the cursor naming the last row shown`, async () => {
    const all = [`a`, `b`, `c`, `d`].map((id) => ({ id, email: `${id}@x.test`, name: id, image: null, createdAt: NOW, hostedPlan: null, hostedSuspendedAt: null, _count: { sandboxes: 0 } }));
    const findMany = async ({ take, cursor, skip = 0 }: { take: number; cursor?: { id: string }; skip?: number }) => {
        const start = cursor === undefined ? 0 : all.findIndex((row) => row.id === cursor.id) + skip;
        return all.slice(start, start + take);
    };
    const prisma = prismaOf({ user: { findMany, count: async () => all.length } });
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
        const page = await adminUsers(prisma, { limit: 2, ...(cursor === undefined ? {} : { cursor }) });
        seen.push(...page.users.map((user) => user.id));
        cursor = page.nextCursor;
    } while (cursor !== undefined);
    expect(seen).toEqual([`a`, `b`, `c`, `d`]);
});

it(`rolls up exactly yesterday's UTC day`, async () => {
    const counted: unknown[] = [];
    const count = async (args?: { where?: { createdAt?: unknown } }) => {
        counted.push(args?.where?.createdAt);
        return 4;
    };
    const upserts: { where: { day: string } }[] = [];
    const adminDailyStat = { findUnique: async () => null, upsert: async (args: { where: { day: string } }) => void upserts.push(args) };
    const prisma = prismaOf({ user: { count }, sandbox: { count }, hostedPlan: { count }, hostedMachine: { count }, adminDailyStat });
    expect(await rollupAdminDaily(prisma, () => NOW)).toEqual({ day: `2026-08-24`, created: true });
    expect(counted).toContainEqual({ gte: new Date(`2026-08-24T00:00:00Z`), lt: new Date(`2026-08-25T00:00:00Z`) });
    expect(upserts[0]?.where.day).toBe(`2026-08-24`);
});
